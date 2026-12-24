import { EXT_LANGUAGE_MAP, type TextLanguage } from "./language";
import { advanceVueBlock, createJsxScanState, createVueBlockState, tokenizeTextLine, type JsxScanState } from "./syntax";
import { openExternalLinkConfirm, safeExternalUrl } from "../render/linkConfirm";

/** Markdown 渲染视图允许渲染的最大字符数，超出时仅渲染前部并提示切换原文查看完整内容 */
export const MARKDOWN_RENDER_MAX_CHARS = 200_000;

const CODE_LINE_HIGHLIGHT_MAX_CHARS = 2000;
const SVG_NS = "http://www.w3.org/2000/svg";

export interface MarkdownRenderResult {
  root: HTMLElement;
  truncated: boolean;
  totalChars: number;
  renderedChars: number;
}

const FENCE_ALIASES: Record<string, TextLanguage> = {
  python3: "python",
  py3: "python",
  node: "javascript",
  javascript: "javascript",
  typescript: "typescript",
  jsx: "jsx",
  tsx: "tsx",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  ksh: "shell",
  console: "shell",
  ps1: "powershell",
  pwsh: "powershell",
  bat: "batch",
  cmd: "batch",
  "c++": "cpp",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  csharp: "csharp",
  cs: "csharp",
  golang: "go",
  rs: "rust",
  kt: "kotlin",
  rb: "ruby",
  yml: "yaml",
  jsonc: "json",
  json5: "json",
  markup: "markup",
  vue: "vue",
  svg: "markup",
  html: "markup",
  xml: "markup",
  scss: "css",
  less: "css",
  toml: "ini",
  cfg: "ini",
  properties: "ini",
  docker: "dockerfile",
  make: "makefile",
  cmake: "cmake",
  tf: "terraform",
  hcl: "terraform",
  proto: "protobuf",
  graphql: "graphql",
  gql: "graphql",
  nix: "nix",
  zig: "zig",
  sol: "solidity",
  asm: "asm",
  text: "plain",
  plaintext: "plain"
};

function resolveFenceLanguage(info: string): TextLanguage | null {
  const first = info.trim().split(/\s+/)[0];
  if (!first) return null;
  const key = first.toLowerCase();
  if (FENCE_ALIASES[key]) return FENCE_ALIASES[key];
  if (EXT_LANGUAGE_MAP[key]) return EXT_LANGUAGE_MAP[key];
  return null;
}

function isBlank(line: string): boolean {
  return line.trim().length === 0;
}

function leadingSpaces(line: string): number {
  let n = 0;
  while (n < line.length) {
    const ch = line.charAt(n);
    if (ch === " ") n++;
    else if (ch === "\t") n += 4;
    else break;
  }
  return n;
}

function sliceSpaces(line: string, count: number): string {
  let n = 0;
  let i = 0;
  while (i < line.length && n < count) {
    const ch = line.charAt(i);
    if (ch === " ") {
      n++;
      i++;
    } else if (ch === "\t") {
      n += 4;
      i++;
    } else {
      break;
    }
  }
  return line.slice(i);
}

function dedentLines(lines: string[]): string[] {
  let min = Number.MAX_SAFE_INTEGER;
  for (let i = 0; i < lines.length; i++) {
    if (isBlank(lines[i])) continue;
    const indent = leadingSpaces(lines[i]);
    if (indent < min) min = indent;
  }
  if (min === Number.MAX_SAFE_INTEGER || min <= 0) return lines.slice();
  return lines.map(line => (isBlank(line) ? "" : sliceSpaces(line, min)));
}

interface FenceInfo {
  char: string;
  length: number;
  info: string;
}

function matchFence(line: string): FenceInfo | null {
  const m = /^\s{0,3}(`{3,}|~{3,})\s*(.*)$/.exec(line);
  if (!m) return null;
  const marker = m[1];
  return { char: marker.charAt(0), length: marker.length, info: m[2] || "" };
}

function isFenceClose(line: string, fence: FenceInfo): boolean {
  const trimmed = line.trim();
  if (trimmed.length < fence.length) return false;
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed.charAt(i) !== fence.char) return false;
  }
  return true;
}

function matchHeading(line: string): { level: number; text: string } | null {
  const m = /^\s{0,3}(#{1,6})(?:\s+(.*?)\s*|\s*)$/.exec(line);
  if (!m) return null;
  let text = m[2] || "";
  text = text.replace(/(?:^|\s+)#+\s*$/, "").trim();
  return { level: m[1].length, text };
}

function isHr(line: string): boolean {
  return /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line);
}

function matchQuote(line: string): string | null {
  const m = /^\s{0,3}>\s?(.*)$/.exec(line);
  return m ? m[1] : null;
}

interface ListMarker {
  ordered: boolean;
  indent: number;
  start: number;
  content: string;
}

function matchListItem(line: string): ListMarker | null {
  const ul = /^(\s*)([-+*])(\s+)(.*)$/.exec(line);
  if (ul) {
    return { ordered: false, indent: ul[1].length, start: 1, content: ul[4] };
  }
  const ol = /^(\s*)(\d{1,9})([.)])(\s+)(.*)$/.exec(line);
  if (ol) {
    return { ordered: true, indent: ol[1].length, start: parseInt(ol[2], 10), content: ol[5] };
  }
  return null;
}

function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.charAt(0) === "|") s = s.slice(1);
  if (s.length > 0 && s.charAt(s.length - 1) === "|") {
    let backslashes = 0;
    let k = s.length - 2;
    while (k >= 0 && s.charAt(k) === "\\") {
      backslashes++;
      k--;
    }
    if (backslashes % 2 === 0) s = s.slice(0, -1);
  }
  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s.charAt(i);
    if (ch === "\\" && i + 1 < s.length && s.charAt(i + 1) === "|") {
      current += "|";
      i++;
      continue;
    }
    if (ch === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

type TableAlign = "left" | "center" | "right" | null;

function parseDelimiterRow(line: string): TableAlign[] | null {
  if (line.indexOf("-") < 0) return null;
  const cells = splitTableRow(line);
  if (!cells.length) return null;
  const aligns: TableAlign[] = [];
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i].trim();
    if (!/^:?-{1,}:?$/.test(cell)) return null;
    const left = cell.charAt(0) === ":";
    const right = cell.charAt(cell.length - 1) === ":";
    aligns.push(left && right ? "center" : right ? "right" : left ? "left" : null);
  }
  return aligns;
}

function isTableStart(lines: string[], index: number): boolean {
  if (index + 1 >= lines.length) return false;
  const header = lines[index];
  if (header.indexOf("|") < 0) return false;
  return parseDelimiterRow(lines[index + 1]) !== null;
}

function isIndentedCode(line: string): boolean {
  return /^(?: {4}|\t)/.test(line);
}

function isBlockStart(lines: string[], index: number): boolean {
  const line = lines[index];
  if (isBlank(line)) return true;
  if (matchFence(line)) return true;
  if (matchHeading(line)) return true;
  if (isHr(line)) return true;
  if (matchQuote(line) !== null) return true;
  if (matchListItem(line)) return true;
  if (isTableStart(lines, index)) return true;
  if (isIndentedCode(line)) return true;
  return false;
}

/** 过滤危险协议，仅允许 http / https / mailto 与相对地址 */
function safeUrl(raw: string): string | null {
  const url = raw.trim();
  if (!url) return null;
  // 含换行/控制字符的地址可能与浏览器解析结果不一致，直接拒绝
  if (/[\u0000-\u001F\u007F]/.test(url)) return null;
  const proto = /^([a-z][a-z0-9+.-]*):/i.exec(url);
  if (proto) {
    const scheme = proto[1].toLowerCase();
    if (scheme !== "http" && scheme !== "https" && scheme !== "mailto") return null;
  }
  return url;
}

interface LinkInfo {
  labelEnd: number;
  url: string;
  title: string;
  end: number;
}

function parseLinkDestination(inner: string): { url: string; title: string } | null {
  if (!inner) return { url: "", title: "" };
  let url = "";
  let rest = "";
  if (inner.charAt(0) === "<") {
    const close = inner.indexOf(">");
    if (close < 0) return null;
    url = inner.slice(1, close);
    rest = inner.slice(close + 1).trim();
  } else {
    const sp = /\s/.exec(inner);
    if (sp && sp.index >= 0) {
      url = inner.slice(0, sp.index);
      rest = inner.slice(sp.index + 1).trim();
    } else {
      url = inner;
    }
  }
  let title = "";
  if (rest) {
    const first = rest.charAt(0);
    const last = rest.charAt(rest.length - 1);
    if (
      rest.length >= 2 &&
      ((first === '"' && last === '"') || (first === "'" && last === "'") || (first === "(" && last === ")"))
    ) {
      title = rest.slice(1, -1);
    } else {
      return null;
    }
  }
  url = url.replace(/\\([\\()])/g, "$1");
  return { url: url.trim(), title };
}

function parseLinkAt(source: string, start: number): LinkInfo | null {
  if (source.charAt(start) !== "[") return null;
  let depth = 1;
  let i = start + 1;
  while (i < source.length && depth > 0) {
    const ch = source.charAt(i);
    if (ch === "\\" && i + 1 < source.length) {
      i += 2;
      continue;
    }
    if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) break;
    }
    i++;
  }
  if (depth !== 0) return null;
  const labelEnd = i;
  if (source.charAt(labelEnd + 1) !== "(") return null;
  let j = labelEnd + 2;
  let parenDepth = 1;
  while (j < source.length && parenDepth > 0) {
    const ch = source.charAt(j);
    if (ch === "\\" && j + 1 < source.length) {
      j += 2;
      continue;
    }
    if (ch === "(") parenDepth++;
    else if (ch === ")") {
      parenDepth--;
      if (parenDepth === 0) break;
    }
    j++;
  }
  if (parenDepth !== 0) return null;
  const inner = source.slice(labelEnd + 2, j).trim();
  const parsed = parseLinkDestination(inner);
  if (!parsed) return null;
  return { labelEnd, url: parsed.url, title: parsed.title, end: j + 1 };
}

interface EmphasisMatch {
  run: number;
  closeStart: number;
  end: number;
}

function matchEmphasis(source: string, start: number): EmphasisMatch | null {
  const ch = source.charAt(start);
  let run = 1;
  while (start + run < source.length && source.charAt(start + run) === ch) run++;
  if (ch === "~") {
    if (run !== 2) return null;
  } else if (run > 3) {
    return null;
  }
  const contentStart = start + run;
  if (contentStart >= source.length) return null;
  if (/\s/.test(source.charAt(contentStart))) return null;
  if (ch === "_" && start > 0 && /[A-Za-z0-9]/.test(source.charAt(start - 1))) return null;
  let i = contentStart;
  while (i < source.length) {
    const c = source.charAt(i);
    if (c === "\\" && i + 1 < source.length) {
      i += 2;
      continue;
    }
    if (c === ch) {
      let closeRun = 1;
      while (i + closeRun < source.length && source.charAt(i + closeRun) === ch) closeRun++;
      if (closeRun === run && i > contentStart) {
        const prev = source.charAt(i - 1);
        const after = i + closeRun < source.length ? source.charAt(i + closeRun) : "";
        const prevOk = !/\s/.test(prev);
        const boundaryOk = ch !== "_" || !after || !/[A-Za-z0-9]/.test(after);
        if (prevOk && boundaryOk) {
          return { run, closeStart: i, end: i + closeRun };
        }
      }
      i += closeRun;
      continue;
    }
    i++;
  }
  return null;
}

function appendImage(parent: HTMLElement, alt: string, url: string): void {
  const placeholder = document.createElement("span");
  placeholder.className = "openloom-fileviewer-md-image";
  const tag = document.createElement("span");
  tag.className = "openloom-fileviewer-md-image-tag";
  tag.textContent = "图片";
  placeholder.appendChild(tag);
  const label = document.createElement("span");
  label.className = "openloom-fileviewer-md-image-alt";
  label.textContent = alt || "未命名";
  placeholder.appendChild(label);
  const safe = safeUrl(url);
  if (safe !== null) {
    const link = document.createElement("a");
    link.setAttribute("href", safe);
    link.setAttribute("rel", "noopener noreferrer");
    link.textContent = safe;
    placeholder.appendChild(link);
  }
  parent.appendChild(placeholder);
}

function appendLink(parent: HTMLElement, label: string, url: string): void {
  const safe = safeUrl(url);
  if (safe === null) {
    appendInline(parent, label);
    return;
  }
  const link = document.createElement("a");
  link.setAttribute("href", safe);
  link.setAttribute("rel", "noopener noreferrer");
  appendInline(link, label);
  parent.appendChild(link);
}

function appendEmphasis(parent: HTMLElement, source: string, match: EmphasisMatch, start: number, run: number): void {
  const ch = source.charAt(start);
  const inner = source.slice(start + run, match.closeStart);
  const wrap = (tag: "strong" | "em" | "del"): HTMLElement => {
    const el = document.createElement(tag);
    appendInline(el, inner);
    return el;
  };
  if (ch === "~") {
    parent.appendChild(wrap("del"));
    return;
  }
  if (run === 3) {
    const strong = document.createElement("strong");
    const em = wrap("em");
    strong.appendChild(em);
    parent.appendChild(strong);
    return;
  }
  if (run === 2) {
    parent.appendChild(wrap("strong"));
    return;
  }
  parent.appendChild(wrap("em"));
}

function appendInline(parent: HTMLElement, source: string): void {
  let i = 0;
  const len = source.length;
  let buffer = "";
  const flush = (): void => {
    if (buffer) {
      parent.appendChild(document.createTextNode(buffer));
      buffer = "";
    }
  };
  while (i < len) {
    const ch = source.charAt(i);

    if (ch === "\\" && i + 1 < len) {
      const next = source.charAt(i + 1);
      if (next === "\n") {
        flush();
        parent.appendChild(document.createElement("br"));
        i += 2;
        continue;
      }
      if ("\\`*_{}[]()#+-.!|~>\"'".indexOf(next) >= 0) {
        buffer += next;
        i += 2;
        continue;
      }
    }

    if (ch === "\n") {
      if (/ {2,}$/.test(buffer)) {
        buffer = buffer.replace(/ +$/, "");
        flush();
        parent.appendChild(document.createElement("br"));
      } else {
        buffer += " ";
      }
      i++;
      continue;
    }

    if (ch === "`") {
      let run = 1;
      while (i + run < len && source.charAt(i + run) === "`") run++;
      const fence = source.slice(i, i + run);
      const close = source.indexOf(fence, i + run);
      if (close >= 0) {
        let code = source.slice(i + run, close);
        if (
          code.length >= 2 &&
          code.charAt(0) === " " &&
          code.charAt(code.length - 1) === " " &&
          code.replace(/ /g, "").length > 0
        ) {
          code = code.slice(1, -1);
        }
        flush();
        const codeEl = document.createElement("code");
        codeEl.textContent = code;
        parent.appendChild(codeEl);
        i = close + run;
        continue;
      }
      buffer += fence;
      i += run;
      continue;
    }

    if (ch === "!" && source.charAt(i + 1) === "[") {
      const link = parseLinkAt(source, i + 1);
      if (link) {
        flush();
        const alt = source.slice(i + 2, link.labelEnd);
        appendImage(parent, alt, link.url);
        i = link.end;
        continue;
      }
    }

    if (ch === "[") {
      const link = parseLinkAt(source, i);
      if (link) {
        flush();
        const label = source.slice(i + 1, link.labelEnd);
        appendLink(parent, label, link.url);
        i = link.end;
        continue;
      }
    }

    if (ch === "<") {
      const close = source.indexOf(">", i + 1);
      if (close > i) {
        const inner = source.slice(i + 1, close);
        if (/^https?:\/\/[^\s<>]+$/i.test(inner) || /^mailto:[^\s<>]+$/i.test(inner)) {
          flush();
          const link = document.createElement("a");
          link.setAttribute("href", inner);
          link.setAttribute("rel", "noopener noreferrer");
          link.textContent = inner;
          parent.appendChild(link);
          i = close + 1;
          continue;
        }
      }
    }

    if (ch === "*" || ch === "_" || ch === "~") {
      const match = matchEmphasis(source, i);
      if (match) {
        flush();
        appendEmphasis(parent, source, match, i, match.run);
        i = match.end;
        continue;
      }
    }

    buffer += ch;
    i++;
  }
  flush();
}

function appendCodeLines(codeEl: HTMLElement, lines: string[], language: TextLanguage | null): void {
  const vueState = language === "vue" ? createVueBlockState() : null;
  let jsxState: JsxScanState | null =
    language === "jsx" || language === "tsx" ? createJsxScanState() : null;
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) codeEl.appendChild(document.createTextNode("\n"));
    const line = lines[i];
    const lineLanguage = vueState ? advanceVueBlock(line, vueState) : language;
    if (!lineLanguage || lineLanguage === "plain" || line.length === 0 || line.length > CODE_LINE_HIGHLIGHT_MAX_CHARS) {
      codeEl.appendChild(document.createTextNode(line));
      continue;
    }
    const tokens = tokenizeTextLine(line, lineLanguage, jsxState ?? undefined);
    let pos = 0;
    for (let j = 0; j < tokens.length; j++) {
      const token = tokens[j];
      const start = Math.max(token.start, pos);
      if (start >= line.length) break;
      if (start > pos) codeEl.appendChild(document.createTextNode(line.slice(pos, start)));
      const end = Math.min(token.end, line.length);
      if (end > start) {
        const span = document.createElement("span");
        span.className = `openloom-fileviewer-text-token tok-${token.type}`;
        span.textContent = line.slice(start, end);
        codeEl.appendChild(span);
      }
      pos = Math.max(pos, end);
    }
    if (pos < line.length) codeEl.appendChild(document.createTextNode(line.slice(pos)));
  }
}

function fallbackCopyText(text: string): boolean {
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.top = "-1000px";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = typeof document.execCommand === "function" && document.execCommand("copy");
  } catch {
    ok = false;
  }
  document.body.removeChild(textarea);
  return ok;
}

function createCopyIcon(kind: "copy" | "done" | "fail"): Element {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const add = (tag: string, attrs: Record<string, string>): void => {
    const el = document.createElementNS(SVG_NS, tag);
    for (const key in attrs) el.setAttribute(key, attrs[key]);
    svg.appendChild(el);
  };
  if (kind === "copy") {
    add("rect", { x: "9", y: "9", width: "13", height: "13", rx: "2" });
    add("path", { d: "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" });
  } else if (kind === "done") {
    add("polyline", { points: "20 6 9 17 4 12" });
  } else {
    add("line", { x1: "18", y1: "6", x2: "6", y2: "18" });
    add("line", { x1: "6", y1: "6", x2: "18", y2: "18" });
  }
  return svg;
}

function createCopyButton(text: string): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "openloom-fileviewer-md-copy";
  let timer: ReturnType<typeof setTimeout> | null = null;
  const applyState = (kind: "copy" | "done" | "fail"): void => {
    btn.replaceChildren(createCopyIcon(kind));
    btn.classList.toggle("is-copied", kind === "done");
    btn.classList.toggle("is-failed", kind === "fail");
    const label = kind === "copy" ? "复制代码" : kind === "done" ? "已复制" : "复制失败";
    btn.setAttribute("aria-label", label);
    btn.title = label;
  };
  applyState("copy");
  const showResult = (ok: boolean): void => {
    applyState(ok ? "done" : "fail");
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      applyState("copy");
    }, 1500);
  };
  btn.addEventListener("click", () => {
    const nav = typeof navigator !== "undefined" ? navigator : null;
    if (nav && nav.clipboard && typeof nav.clipboard.writeText === "function") {
      nav.clipboard.writeText(text).then(
        () => showResult(true),
        () => showResult(fallbackCopyText(text))
      );
      return;
    }
    showResult(fallbackCopyText(text));
  });
  return btn;
}

function createCodeHead(lang: string, codeText: string): HTMLElement {
  const head = document.createElement("div");
  head.className = "openloom-fileviewer-md-code-head";
  if (lang) {
    const langEl = document.createElement("span");
    langEl.className = "openloom-fileviewer-md-code-lang";
    langEl.textContent = lang;
    head.appendChild(langEl);
  }
  head.appendChild(createCopyButton(codeText));
  return head;
}

function parseCodeFence(parent: HTMLElement, lines: string[], startIndex: number, fence: FenceInfo): number {
  const body: string[] = [];
  let i = startIndex + 1;
  const baseIndent = leadingSpaces(lines[startIndex]);
  while (i < lines.length) {
    if (isFenceClose(lines[i], fence)) {
      i++;
      break;
    }
    let line = lines[i];
    if (baseIndent > 0) line = sliceSpaces(line, baseIndent);
    body.push(line);
    i++;
  }
  const pre = document.createElement("pre");
  pre.className = "openloom-fileviewer-md-pre";
  const language = resolveFenceLanguage(fence.info);
  pre.appendChild(createCodeHead(fence.info.trim().split(/\s+/)[0] || "", body.join("\n")));
  const code = document.createElement("code");
  appendCodeLines(code, body, language);
  pre.appendChild(code);
  parent.appendChild(pre);
  return i;
}

function parseHeading(parent: HTMLElement, level: number, text: string): void {
  const tag = `h${Math.min(6, Math.max(1, level))}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
  const el = document.createElement(tag);
  appendInline(el, text);
  parent.appendChild(el);
}

function parseQuote(parent: HTMLElement, lines: string[], startIndex: number): number {
  const quoteLines: string[] = [];
  let i = startIndex;
  while (i < lines.length) {
    const content = matchQuote(lines[i]);
    if (content === null) break;
    quoteLines.push(content);
    i++;
  }
  const blockquote = document.createElement("blockquote");
  parseBlocks(blockquote, quoteLines);
  parent.appendChild(blockquote);
  return i;
}

function parseList(parent: HTMLElement, lines: string[], startIndex: number): number {
  const first = matchListItem(lines[startIndex]);
  if (!first) return startIndex + 1;
  const baseIndent = first.indent;
  const ordered = first.ordered;
  const list = document.createElement(ordered ? "ol" : "ul");
  if (ordered && first.start !== 1) list.setAttribute("start", String(first.start));
  let i = startIndex;

  while (i < lines.length) {
    const marker = matchListItem(lines[i]);
    if (!marker || marker.ordered !== ordered || marker.indent !== baseIndent) break;

    const subLines: string[] = [];
    i++;
    while (i < lines.length) {
      const line = lines[i];
      if (isBlank(line)) {
        // 空行后若还有更深缩进内容或同层列表项，属于宽松列表继续收集；否则结束
        let look = i + 1;
        while (look < lines.length && isBlank(lines[look])) look++;
        if (look >= lines.length) {
          i = look;
          break;
        }
        const lookIndent = leadingSpaces(lines[look]);
        const lookMarker = matchListItem(lines[look]);
        const continues =
          lookIndent > baseIndent || (lookMarker !== null && lookMarker.indent === baseIndent && lookMarker.ordered === ordered);
        if (continues) {
          subLines.push("");
          i++;
          continue;
        }
        break;
      }
      const nextMarker = matchListItem(line);
      if (nextMarker && nextMarker.indent === baseIndent) break;
      const indent = leadingSpaces(line);
      if (indent > baseIndent) {
        subLines.push(line);
        i++;
        continue;
      }
      if (!isBlockStart(lines, i)) {
        // 懒续行（无缩进的普通文本行）仍属于当前列表项
        subLines.push(line);
        i++;
        continue;
      }
      break;
    }

    let firstText = marker.content;
    let taskChecked: boolean | null = null;
    const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(firstText);
    if (taskMatch) {
      taskChecked = taskMatch[1].toLowerCase() === "x";
      firstText = taskMatch[2];
    }
    const dedented = subLines.length ? dedentLines(subLines) : [];
    let continuationEnd = 0;
    if (dedented.length && !isBlockStart(dedented, 0)) {
      // 合并开头连续的普通续行到首行段落，避免列表项被拆成多段
      while (continuationEnd < dedented.length) {
        const line = dedented[continuationEnd];
        if (isBlank(line) || isBlockStart(dedented, continuationEnd)) break;
        firstText += "\n" + line.trim();
        continuationEnd++;
      }
    }

    const li = document.createElement("li");
    if (taskChecked !== null) {
      li.className = "openloom-fileviewer-md-task-item";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "openloom-fileviewer-md-task";
      checkbox.disabled = true;
      checkbox.checked = taskChecked;
      checkbox.setAttribute("aria-label", taskChecked ? "已完成" : "未完成");
      li.appendChild(checkbox);
    }
    appendInline(li, firstText);
    if (continuationEnd < dedented.length) {
      parseBlocks(li, dedented.slice(continuationEnd));
    }
    list.appendChild(li);
  }

  parent.appendChild(list);
  return i;
}

function appendTableCell(row: HTMLElement, tag: "th" | "td", content: string, align: TableAlign): void {
  const cell = document.createElement(tag);
  if (align) cell.style.textAlign = align;
  appendInline(cell, content);
  row.appendChild(cell);
}

function parseTable(parent: HTMLElement, lines: string[], startIndex: number): number {
  const headerCells = splitTableRow(lines[startIndex]);
  const aligns = parseDelimiterRow(lines[startIndex + 1]) || [];
  const columnCount = Math.max(headerCells.length, aligns.length);
  const wrapper = document.createElement("div");
  wrapper.className = "openloom-fileviewer-md-table-wrap";
  const table = document.createElement("table");
  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  for (let c = 0; c < columnCount; c++) {
    appendTableCell(headRow, "th", headerCells[c] || "", aligns[c] || null);
  }
  thead.appendChild(headRow);
  table.appendChild(thead);
  const tbody = document.createElement("tbody");
  let i = startIndex + 2;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line) || line.indexOf("|") < 0) break;
    if (isBlockStart(lines, i)) break;
    const cells = splitTableRow(line);
    const row = document.createElement("tr");
    for (let c = 0; c < columnCount; c++) {
      appendTableCell(row, "td", cells[c] || "", aligns[c] || null);
    }
    tbody.appendChild(row);
    i++;
  }
  table.appendChild(tbody);
  wrapper.appendChild(table);
  parent.appendChild(wrapper);
  return i;
}

function parseIndentedCode(parent: HTMLElement, lines: string[], startIndex: number): number {
  const body: string[] = [];
  let i = startIndex;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) {
      body.push("");
      i++;
      continue;
    }
    if (!isIndentedCode(line)) break;
    body.push(sliceSpaces(line, 4));
    i++;
  }
  while (body.length && body[body.length - 1] === "") body.pop();
  const codeText = body.join("\n");
  const pre = document.createElement("pre");
  pre.className = "openloom-fileviewer-md-pre";
  pre.appendChild(createCodeHead("", codeText));
  const code = document.createElement("code");
  code.textContent = codeText;
  pre.appendChild(code);
  parent.appendChild(pre);
  return i;
}

function parseBlocks(parent: HTMLElement, lines: string[]): void {
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) {
      i++;
      continue;
    }

    const fence = matchFence(line);
    if (fence) {
      i = parseCodeFence(parent, lines, i, fence);
      continue;
    }

    const heading = matchHeading(line);
    if (heading) {
      parseHeading(parent, heading.level, heading.text);
      i++;
      continue;
    }

    if (i + 1 < lines.length && !isBlockStart(lines, i)) {
      const underline = /^\s{0,3}(=+|-+)\s*$/.exec(lines[i + 1]);
      if (underline) {
        parseHeading(parent, underline[1].charAt(0) === "=" ? 1 : 2, line.trim());
        i += 2;
        continue;
      }
    }

    if (isHr(line)) {
      parent.appendChild(document.createElement("hr"));
      i++;
      continue;
    }

    if (matchQuote(line) !== null) {
      i = parseQuote(parent, lines, i);
      continue;
    }

    if (matchListItem(line)) {
      i = parseList(parent, lines, i);
      continue;
    }

    if (isTableStart(lines, i)) {
      i = parseTable(parent, lines, i);
      continue;
    }

    if (isIndentedCode(line)) {
      i = parseIndentedCode(parent, lines, i);
      continue;
    }

    const paragraph: string[] = [line];
    i++;
    while (i < lines.length && !isBlank(lines[i]) && !isBlockStart(lines, i)) {
      paragraph.push(lines[i]);
      i++;
    }
    const p = document.createElement("p");
    appendInline(p, paragraph.join("\n"));
    parent.appendChild(p);
  }
}

/** 将 Markdown 文本渲染为安全 DOM（全部走 textContent / DOM API，不解析 HTML，不自动加载远程图片） */
export function renderMarkdownToElement(
  text: string,
  maxChars: number = MARKDOWN_RENDER_MAX_CHARS
): MarkdownRenderResult {
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : MARKDOWN_RENDER_MAX_CHARS;
  let source = text;
  let truncated = false;
  if (source.length > limit) {
    truncated = true;
    let cut = limit;
    // 截断点靠近行尾时回退到完整行；单行超长时直接按字符上限截断，避免整段丢失
    const lastNewline = source.lastIndexOf("\n", cut);
    if (lastNewline > 0 && cut - lastNewline <= Math.min(4096, Math.floor(cut / 2))) {
      cut = lastNewline;
    }
    const code = source.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff && cut > 0) cut--;
    source = source.slice(0, cut);
  }
  const root = document.createElement("article");
  root.className = "openloom-fileviewer-md";
  parseBlocks(root, source.split("\n"));
  // 外部链接统一走自绘确认框，确认后再新窗口打开
  root.addEventListener("click", e => {
    const target = e.target as Element | null;
    const anchor = target && typeof target.closest === "function" ? target.closest("a") : null;
    if (!anchor) return;
    const url = safeExternalUrl(anchor.getAttribute("href"));
    if (!url) return;
    e.preventDefault();
    e.stopPropagation();
    openExternalLinkConfirm({ url });
  });
  return {
    root,
    truncated,
    totalChars: text.length,
    renderedChars: source.length
  };
}
