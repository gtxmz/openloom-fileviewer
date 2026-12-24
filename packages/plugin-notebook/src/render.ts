import {
  MARKDOWN_RENDER_MAX_CHARS,
  createJsxScanState,
  renderMarkdownToElement,
  tokenizeTextLine,
  type JsxScanState,
  type RenderHost,
  type Renderer,
  type TextLanguage
} from "@open-loom.com/fileviewer-core";
import type { NotebookCell, NotebookDoc, NotebookOutput } from "./model";

const STYLE_ID = "openloom-fileviewer-notebook-style";
/** 单个输出文本的展示上限（字符） */
const MAX_OUTPUT_TEXT_CHARS = 200_000;
/** 代码单元格单行最大展示字符数 */
const MAX_CODE_LINE_CHARS = 2000;
/** 代码单元格最大展示行数 */
const MAX_CODE_LINES = 5000;
/** raw 单元格最大展示字符数 */
const MAX_RAW_CHARS = 400_000;

const STYLE_TEXT = `
.openloom-fileviewer-notebook { position:relative; display:flex; flex-direction:column; width:100%; height:100%; min-height:0; background:#e9edf2; color:#1c2430; font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; }
.openloom-fileviewer-notebook-toolbar { flex:0 0 auto; display:flex; flex-wrap:wrap; align-items:center; gap:4px 10px; min-width:0; padding:8px 14px; background:#fff; border-bottom:1px solid #dfe3ea; font-size:12px; line-height:1.4; }
.openloom-fileviewer-notebook-badge { display:inline-flex; align-items:center; height:20px; padding:0 8px; border-radius:10px; background:#eaf1ff; color:#1a6dff; font-size:11px; font-weight:600; white-space:nowrap; }
.openloom-fileviewer-notebook-info { display:flex; flex-wrap:wrap; gap:0 12px; min-width:0; color:#667085; font-size:12px; }
.openloom-fileviewer-notebook-info-item { display:inline-flex; align-items:baseline; min-width:0; max-width:100%; white-space:nowrap; }
.openloom-fileviewer-notebook-toolbar button, .openloom-fileviewer-notebook-toolbar select { height:28px; padding:0 10px; box-sizing:border-box; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; line-height:1; cursor:pointer; }
.openloom-fileviewer-notebook-toolbar button:hover, .openloom-fileviewer-notebook-toolbar select:hover { border-color:#1a6dff; color:#1a6dff; background:#eaf1ff; }
.openloom-fileviewer-notebook-body { flex:1 1 auto; min-height:0; overflow:auto; padding:16px; box-sizing:border-box; -webkit-overflow-scrolling:touch; touch-action:pan-x pan-y; }
.openloom-fileviewer-notebook-cells { display:flex; flex-direction:column; gap:12px; width:100%; max-width:1080px; margin:0 auto; }
.openloom-fileviewer-notebook-cell { position:relative; box-sizing:border-box; background:#fff; border:1px solid #dfe3ea; border-radius:8px; box-shadow:0 1px 2px rgba(16,24,40,0.05); overflow:hidden; }
.openloom-fileviewer-notebook-cell.is-markdown { padding:14px 18px; }
.openloom-fileviewer-notebook-cell.is-code { padding:10px 0; }
.openloom-fileviewer-notebook-cell.is-raw { padding:10px 14px; }
.openloom-fileviewer-notebook-placeholder { padding:6px 0; color:#98a2b3; font-size:12px; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md { box-sizing:border-box; width:100%; padding:0; font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; font-size:14px; line-height:1.7; color:#1f2328; word-wrap:break-word; overflow-wrap:break-word; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md>*:first-child { margin-top:0; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md>*:last-child { margin-bottom:0; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md h1,
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md h2,
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md h3,
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md h4,
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md h5,
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md h6 { margin:1.2em 0 .6em; font-weight:600; line-height:1.3; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md h1 { font-size:1.7em; padding-bottom:.3em; border-bottom:1px solid #d8dee4; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md h2 { font-size:1.4em; padding-bottom:.25em; border-bottom:1px solid #d8dee4; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md h3 { font-size:1.2em; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md h4 { font-size:1.05em; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md h5 { font-size:.95em; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md h6 { font-size:.9em; color:#57606a; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md p { margin:0 0 12px; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md a { color:#0969da; text-decoration:none; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md a:hover { text-decoration:underline; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md strong { font-weight:600; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md em { font-style:italic; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md code { padding:.15em .4em; border-radius:4px; background:rgba(175,184,193,.22); font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace; font-size:.9em; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md pre { position:relative; margin:0 0 14px; padding:12px 14px; border:1px solid #e5e8ec; border-radius:6px; background:#f6f8fa; overflow:auto; line-height:1.55; font-size:12.5px; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md pre code { display:inline-block; min-width:100%; padding:0; border-radius:0; background:transparent; font-size:inherit; line-height:inherit; white-space:pre; box-sizing:border-box; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md-code-head { position:absolute; top:6px; right:8px; display:flex; align-items:center; gap:6px; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md-code-lang { font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; font-size:11px; line-height:16px; color:#8c959f; user-select:none; -webkit-user-select:none; pointer-events:none; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md-copy { display:inline-flex; align-items:center; justify-content:center; width:20px; height:20px; padding:0; border:1px solid #d0d7de; border-radius:4px; background:#fff; color:#57606a; cursor:pointer; user-select:none; -webkit-user-select:none; appearance:none; -webkit-appearance:none; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md-copy svg { display:block; width:12px; height:12px; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md-copy:hover { border-color:#1a6dff; color:#1a6dff; background:#eaf1ff; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md-copy:focus-visible { outline:2px solid #9ec1ff; outline-offset:1px; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md-copy.is-copied { border-color:#1a9d5a; color:#1a9d5a; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md-copy.is-failed { border-color:#cf222e; color:#cf222e; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md blockquote { margin:0 0 14px; padding:4px 14px; border-left:4px solid #d0d7de; border-radius:0 4px 4px 0; background:#f8fafc; color:#57606a; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md ul,
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md ol { margin:0 0 12px; padding-left:2em; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md li { margin:.25em 0; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md hr { margin:20px 0; border:0; border-top:1px solid #d8dee4; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md table { border-collapse:collapse; font-size:13px; line-height:1.55; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md th,
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md td { padding:6px 10px; border:1px solid #d0d7de; text-align:left; vertical-align:top; }
.openloom-fileviewer-notebook-markdown .openloom-fileviewer-md th { background:#f6f8fa; font-weight:600; }
.openloom-fileviewer-notebook-code-row { display:flex; align-items:flex-start; gap:10px; min-width:0; }
.openloom-fileviewer-notebook-prompt { flex:0 0 auto; width:74px; padding:0 0 0 12px; box-sizing:border-box; text-align:right; color:#8250df; font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace; font-size:12px; line-height:1.6; white-space:nowrap; user-select:none; -webkit-user-select:none; }
.openloom-fileviewer-notebook-source { flex:1 1 auto; min-width:0; margin:0; padding:0 14px 0 0; box-sizing:border-box; background:transparent; color:#1f2328; font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace; font-size:13px; line-height:1.6; white-space:pre; overflow-x:auto; }
.openloom-fileviewer-notebook-code-line { display:block; min-height:1.6em; white-space:pre; }
.openloom-fileviewer-notebook-tok-comment { color:#6e7781; font-style:italic; }
.openloom-fileviewer-notebook-tok-string { color:#0a5f38; }
.openloom-fileviewer-notebook-tok-number { color:#0550ae; }
.openloom-fileviewer-notebook-tok-keyword { color:#8250df; }
.openloom-fileviewer-notebook-tok-literal { color:#953800; }
.openloom-fileviewer-notebook-tok-punct { color:#57606a; }
.openloom-fileviewer-notebook-tok-section { color:#8250df; font-weight:600; }
.openloom-fileviewer-notebook-tok-key { color:#0550ae; }
.openloom-fileviewer-notebook-tok-meta { color:#6e7781; }
.openloom-fileviewer-notebook-tok-tag { color:#116329; }
.openloom-fileviewer-notebook-tok-attr { color:#953800; }
.openloom-fileviewer-notebook-tok-heading { color:#0550ae; font-weight:700; }
.openloom-fileviewer-notebook-tok-link { color:#0969da; text-decoration:underline; }
.openloom-fileviewer-notebook-tok-level-error { color:#b42318; font-weight:700; background:#fee4e2; border-radius:3px; padding:0 2px; }
.openloom-fileviewer-notebook-tok-level-warn { color:#b54708; font-weight:700; background:#fef0c7; border-radius:3px; padding:0 2px; }
.openloom-fileviewer-notebook-tok-level-info { color:#175cd3; }
.openloom-fileviewer-notebook-tok-level-debug { color:#667085; }
.openloom-fileviewer-notebook-raw { margin:0; color:#1f2328; font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace; font-size:12.5px; line-height:1.6; white-space:pre-wrap; word-break:break-word; overflow-wrap:anywhere; }
.openloom-fileviewer-notebook-outputs { display:flex; flex-direction:column; gap:8px; margin:8px 12px 2px 84px; }
.openloom-fileviewer-notebook-output { min-width:0; box-sizing:border-box; padding:8px 12px; border:1px solid #e5e8ec; border-radius:6px; background:#f6f8fa; }
.openloom-fileviewer-notebook-output.is-image { padding:8px; background:#fff; }
.openloom-fileviewer-notebook-output-pre { margin:0; color:#1f2328; font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace; font-size:12.5px; line-height:1.6; white-space:pre-wrap; word-break:break-word; overflow-wrap:anywhere; }
.openloom-fileviewer-notebook-output.is-stderr { border-color:#fecdca; background:#fef3f2; }
.openloom-fileviewer-notebook-output.is-stderr .openloom-fileviewer-notebook-output-pre { color:#b42318; }
.openloom-fileviewer-notebook-output.is-error { border-color:#fecdca; background:#fef3f2; }
.openloom-fileviewer-notebook-output.is-error .openloom-fileviewer-notebook-output-pre { color:#b42318; }
.openloom-fileviewer-notebook-output-image { display:block; max-width:100%; height:auto; margin:0 auto; }
.openloom-fileviewer-notebook-output-placeholder { color:#98a2b3; font-size:12px; }
.openloom-fileviewer-notebook-truncated { margin-top:4px; color:#8c959f; font-size:11px; font-style:italic; }
.openloom-fileviewer-notebook-empty { display:flex; align-items:center; justify-content:center; min-height:160px; color:#98a2b3; font-size:13px; text-align:center; }
@media (max-width: 640px) {
  .openloom-fileviewer-notebook-toolbar { padding:6px 10px; font-size:13px; }
  .openloom-fileviewer-notebook-toolbar button, .openloom-fileviewer-notebook-toolbar select { height:30px; font-size:13px; }
  .openloom-fileviewer-notebook-body { padding:8px; }
  .openloom-fileviewer-notebook-cell.is-markdown { padding:10px 12px; }
  .openloom-fileviewer-notebook-prompt { width:56px; padding-left:8px; font-size:11px; }
  .openloom-fileviewer-notebook-source { padding-right:10px; font-size:12px; }
  .openloom-fileviewer-notebook-outputs { margin:8px 8px 2px 8px; }
  .openloom-fileviewer-notebook-output { padding:8px 10px; }
}
@media (pointer: coarse) {
  .openloom-fileviewer-notebook-toolbar button, .openloom-fileviewer-notebook-toolbar select { min-height:32px; }
}
`;

const LANGUAGE_ALIASES: Record<string, TextLanguage> = {
  python: "python",
  python2: "python",
  python3: "python",
  ipython: "python",
  py: "python",
  r: "r",
  ir: "r",
  shell: "shell",
  bash: "shell",
  sh: "shell",
  zsh: "shell",
  ksh: "shell",
  javascript: "javascript",
  node: "javascript",
  nodejs: "javascript",
  js: "javascript",
  typescript: "typescript",
  ts: "typescript",
  jsx: "jsx",
  tsx: "tsx",
  java: "java",
  kotlin: "kotlin",
  scala: "scala",
  groovy: "groovy",
  c: "c",
  cpp: "cpp",
  "c++": "cpp",
  csharp: "csharp",
  "c#": "csharp",
  go: "go",
  golang: "go",
  rust: "rust",
  ruby: "ruby",
  php: "php",
  perl: "perl",
  lua: "lua",
  swift: "swift",
  dart: "dart",
  powershell: "powershell",
  pwsh: "powershell",
  batch: "batch",
  vb: "vb",
  sql: "sql",
  css: "css",
  html: "markup",
  xml: "markup",
  markup: "markup",
  vue: "vue",
  yaml: "yaml",
  yml: "yaml",
  json: "json",
  ini: "ini",
  toml: "ini",
  markdown: "markdown",
  md: "markdown",
  dockerfile: "dockerfile",
  makefile: "makefile"
};

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function clearChildren(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function ensureStyle(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = STYLE_TEXT;
  document.head.appendChild(style);
}

function resolveNotebookLanguage(language: string | undefined): TextLanguage {
  if (!language) return "plain";
  const key = language.trim().toLowerCase();
  if (!key) return "plain";
  if (hasOwn(LANGUAGE_ALIASES, key)) return LANGUAGE_ALIASES[key];
  return "plain";
}

function formatLimit(num: number): string {
  return num.toLocaleString("en-US");
}

interface TextRenderResult {
  shown: number;
  total: number;
}

/** 输出区大文本：超限截断并返回展示字符数 */
function fitOutputText(text: string): TextRenderResult {
  const total = text.length;
  if (total <= MAX_OUTPUT_TEXT_CHARS) return { shown: total, total };
  let cut = MAX_OUTPUT_TEXT_CHARS;
  const code = text.charCodeAt(cut - 1);
  if (code >= 0xd800 && code <= 0xdbff) cut--;
  return { shown: cut, total };
}

/** 逐行高亮代码：每行一个块级 span，行内 token 用带颜色的 span */
function appendHighlightedLine(
  pre: HTMLElement,
  rawLine: string,
  language: TextLanguage,
  jsxState?: JsxScanState
): void {
  const lineEl = document.createElement("span");
  lineEl.className = "openloom-fileviewer-notebook-code-line";
  let line = rawLine;
  let clipped = false;
  if (line.length > MAX_CODE_LINE_CHARS) {
    let cut = MAX_CODE_LINE_CHARS;
    const code = line.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) cut--;
    line = line.slice(0, cut);
    clipped = true;
  }
  if (line.length === 0) {
    // 空行保留占位字符宽度，避免行高塌陷
    lineEl.appendChild(document.createTextNode(" "));
  } else {
    const tokens = tokenizeTextLine(line, language, jsxState);
    let pos = 0;
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      const start = Math.max(pos, Math.min(tok.start, line.length));
      const end = Math.max(start, Math.min(tok.end, line.length));
      if (start > pos) {
        lineEl.appendChild(document.createTextNode(line.slice(pos, start)));
      }
      if (end > start) {
        const span = document.createElement("span");
        span.className = `openloom-fileviewer-notebook-tok-${tok.type}`;
        span.textContent = line.slice(start, end);
        lineEl.appendChild(span);
        pos = end;
      }
    }
    if (pos < line.length) {
      lineEl.appendChild(document.createTextNode(line.slice(pos)));
    }
  }
  if (clipped) {
    const mark = document.createElement("span");
    mark.className = "openloom-fileviewer-notebook-truncated";
    mark.textContent = " …（本行过长已截断）";
    lineEl.appendChild(mark);
  }
  pre.appendChild(lineEl);
}

function appendTruncatedNotice(parent: HTMLElement, text: string): void {
  const notice = document.createElement("div");
  notice.className = "openloom-fileviewer-notebook-truncated";
  notice.textContent = text;
  parent.appendChild(notice);
}

export function createNotebookRenderer(doc: NotebookDoc, host: RenderHost): Renderer {
  ensureStyle();
  let destroyed = false;
  let cleaned = false;

  const root = document.createElement("div");
  root.className = "openloom-fileviewer-notebook";

  const toolbar = document.createElement("div");
  toolbar.className = "openloom-fileviewer-notebook-toolbar";

  const badge = document.createElement("span");
  badge.className = "openloom-fileviewer-notebook-badge";
  const languageLabel = doc.language && doc.language.trim().length > 0 ? doc.language.trim() : "未知语言";
  badge.textContent = languageLabel;
  toolbar.appendChild(badge);

  const info = document.createElement("div");
  info.className = "openloom-fileviewer-notebook-info";
  const addInfo = (text: string): void => {
    const item = document.createElement("span");
    item.className = "openloom-fileviewer-notebook-info-item";
    item.textContent = text;
    info.appendChild(item);
  };
  if (doc.kernelName && doc.kernelName.trim().length > 0) {
    addInfo(`内核：${doc.kernelName.trim()}`);
  }
  addInfo(`${doc.cellCount} 个单元格`);
  if (doc.nbformat > 0) addInfo(`nbformat ${doc.nbformat}`);
  toolbar.appendChild(info);

  const body = document.createElement("div");
  body.className = "openloom-fileviewer-notebook-body";

  root.appendChild(toolbar);
  root.appendChild(body);
  host.container.appendChild(root);

  function cleanup(): void {
    if (cleaned) return;
    cleaned = true;
    clearChildren(body);
    clearChildren(toolbar);
    clearChildren(info);
    if (root.parentNode) root.parentNode.removeChild(root);
  }

  const onHostAbort = (): void => {
    destroyed = true;
    cleanup();
  };
  if (host.signal.aborted) {
    destroyed = true;
  } else {
    host.signal.addEventListener("abort", onHostAbort, { once: true });
  }

  const codeLanguage = resolveNotebookLanguage(doc.language);

  function buildMarkdownCell(cell: NotebookCell): HTMLElement {
    const cellEl = document.createElement("div");
    cellEl.className = "openloom-fileviewer-notebook-cell is-markdown";
    if (!cell.source || cell.source.trim().length === 0) {
      const placeholder = document.createElement("div");
      placeholder.className = "openloom-fileviewer-notebook-placeholder";
      placeholder.textContent = "（空 Markdown 单元格）";
      cellEl.appendChild(placeholder);
      return cellEl;
    }
    const wrap = document.createElement("div");
    wrap.className = "openloom-fileviewer-notebook-markdown";
    const result = renderMarkdownToElement(cell.source, MARKDOWN_RENDER_MAX_CHARS);
    wrap.appendChild(result.root);
    cellEl.appendChild(wrap);
    if (result.truncated) {
      appendTruncatedNotice(
        cellEl,
        `Markdown 内容过长，仅渲染前 ${formatLimit(result.renderedChars)} / ${formatLimit(result.totalChars)} 字符`
      );
    }
    return cellEl;
  }

  function buildCodeCell(cell: NotebookCell): HTMLElement {
    const cellEl = document.createElement("div");
    cellEl.className = "openloom-fileviewer-notebook-cell is-code";

    const row = document.createElement("div");
    row.className = "openloom-fileviewer-notebook-code-row";

    const prompt = document.createElement("span");
    prompt.className = "openloom-fileviewer-notebook-prompt";
    const countText =
      typeof cell.executionCount === "number" && isFinite(cell.executionCount)
        ? String(cell.executionCount)
        : " ";
    prompt.textContent = `In [${countText}]:`;
    row.appendChild(prompt);

    const sourcePre = document.createElement("pre");
    sourcePre.className = "openloom-fileviewer-notebook-source";
    const lines = cell.source.length > 0 ? cell.source.split("\n") : [""];
    const shownLines = Math.min(lines.length, MAX_CODE_LINES);
    const jsxState = codeLanguage === "jsx" || codeLanguage === "tsx" ? createJsxScanState() : undefined;
    for (let i = 0; i < shownLines; i++) {
      appendHighlightedLine(sourcePre, lines[i], codeLanguage, jsxState);
    }
    row.appendChild(sourcePre);
    cellEl.appendChild(row);

    if (lines.length > MAX_CODE_LINES) {
      appendTruncatedNotice(
        cellEl,
        `代码过长，仅显示前 ${formatLimit(MAX_CODE_LINES)} / ${formatLimit(lines.length)} 行`
      );
    }

    if (cell.outputs.length > 0) {
      const outputsEl = document.createElement("div");
      outputsEl.className = "openloom-fileviewer-notebook-outputs";
      for (let i = 0; i < cell.outputs.length; i++) {
        const out = cell.outputs[i];
        if (!out) continue;
        const outEl = renderOutput(out);
        if (outEl) outputsEl.appendChild(outEl);
      }
      if (outputsEl.firstChild) cellEl.appendChild(outputsEl);
    }
    return cellEl;
  }

  function buildRawCell(cell: NotebookCell): HTMLElement {
    const cellEl = document.createElement("div");
    cellEl.className = "openloom-fileviewer-notebook-cell is-raw";
    if (!cell.source || cell.source.length === 0) {
      const placeholder = document.createElement("div");
      placeholder.className = "openloom-fileviewer-notebook-placeholder";
      placeholder.textContent = "（空原始单元格）";
      cellEl.appendChild(placeholder);
      return cellEl;
    }
    const pre = document.createElement("pre");
    pre.className = "openloom-fileviewer-notebook-raw";
    if (cell.source.length > MAX_RAW_CHARS) {
      pre.textContent = cell.source.slice(0, MAX_RAW_CHARS);
      cellEl.appendChild(pre);
      appendTruncatedNotice(
        cellEl,
        `原始内容过长，仅显示前 ${formatLimit(MAX_RAW_CHARS)} / ${formatLimit(cell.source.length)} 字符`
      );
    } else {
      pre.textContent = cell.source;
      cellEl.appendChild(pre);
    }
    return cellEl;
  }

  function renderOutput(out: NotebookOutput): HTMLElement | null {
    if (out.kind === "image") {
      const outEl = document.createElement("div");
      outEl.className = "openloom-fileviewer-notebook-output is-image";
      const data = out.data;
      if (!data || data.length === 0) {
        host.warn("notebook.asset", "图片输出缺少数据，无法显示");
        const placeholder = document.createElement("div");
        placeholder.className = "openloom-fileviewer-notebook-output-placeholder";
        placeholder.textContent = "（图片输出为空，无法显示）";
        outEl.appendChild(placeholder);
        return outEl;
      }
      const mime = out.mime || "image/png";
      const url = host.assets.resolve(data, mime);
      if (!url) {
        host.warn("notebook.asset", `无法为图片输出生成地址：${mime}`);
        const placeholder = document.createElement("div");
        placeholder.className = "openloom-fileviewer-notebook-output-placeholder";
        placeholder.textContent = "（图片输出无法显示）";
        outEl.appendChild(placeholder);
        return outEl;
      }
      const img = document.createElement("img");
      img.className = "openloom-fileviewer-notebook-output-image";
      img.setAttribute("src", url);
      img.setAttribute("alt", "输出图片");
      outEl.appendChild(img);
      return outEl;
    }
    const outEl = document.createElement("div");
    if (out.kind === "stream") {
      outEl.className = `openloom-fileviewer-notebook-output ${out.name === "stderr" ? "is-stderr" : "is-stdout"}`;
    } else if (out.kind === "error") {
      outEl.className = "openloom-fileviewer-notebook-output is-error";
    } else {
      outEl.className = "openloom-fileviewer-notebook-output is-text";
    }
    const text = typeof out.text === "string" ? out.text : "";
    if (text.length === 0) {
      const placeholder = document.createElement("div");
      placeholder.className = "openloom-fileviewer-notebook-output-placeholder";
      placeholder.textContent = out.kind === "error" ? "（无错误详情）" : "（空输出）";
      outEl.appendChild(placeholder);
      return outEl;
    }
    const fitted = fitOutputText(text);
    const pre = document.createElement("pre");
    pre.className = "openloom-fileviewer-notebook-output-pre";
    pre.textContent = text.slice(0, fitted.shown);
    outEl.appendChild(pre);
    if (fitted.shown < fitted.total) {
      appendTruncatedNotice(
        outEl,
        `输出过长，仅显示前 ${formatLimit(fitted.shown)} / ${formatLimit(fitted.total)} 字符`
      );
    }
    return outEl;
  }

  function renderAll(): void {
    if (doc.cells.length === 0) {
      const empty = document.createElement("div");
      empty.className = "openloom-fileviewer-notebook-empty";
      empty.textContent = "（空笔记本，没有单元格）";
      body.appendChild(empty);
      return;
    }
    const cellsEl = document.createElement("div");
    cellsEl.className = "openloom-fileviewer-notebook-cells";
    for (let i = 0; i < doc.cells.length; i++) {
      const cell = doc.cells[i];
      if (!cell) continue;
      let cellEl: HTMLElement;
      if (cell.cellType === "markdown") cellEl = buildMarkdownCell(cell);
      else if (cell.cellType === "code") cellEl = buildCodeCell(cell);
      else cellEl = buildRawCell(cell);
      cellsEl.appendChild(cellEl);
    }
    body.appendChild(cellsEl);
  }

  return {
    render(): void | Promise<void> {
      if (destroyed) return;
      clearChildren(body);
      renderAll();
    },
    destroy(): void {
      host.signal.removeEventListener("abort", onHostAbort);
      destroyed = true;
      cleanup();
    }
  };
}
