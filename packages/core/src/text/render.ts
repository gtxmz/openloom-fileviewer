import { clearElement } from "../render/dom";
import type { Renderer, RenderHost } from "../plugin";
import { TEXT_LANGUAGE_LABELS, type TextLanguage } from "./language";
import type { TextEncoding } from "./detect";
import { renderMarkdownToElement } from "./markdown";
import { getTextLine, type TextDoc } from "./parse";
import { decodeJsxState, tokenizeTextLine, vueBlockLanguage, type JsxScanState } from "./syntax";

export const TEXT_LINE_HEIGHT = 21;
export const TEXT_OVERSCAN = 8;
export const TEXT_VIRTUAL_LINE_THRESHOLD = 2000;
export const TEXT_VIRTUAL_CHAR_THRESHOLD = 200_000;
export const TEXT_MAX_LINE_RENDER_CHARS = 2000;

const MAX_SCROLL_HEIGHT = 15_000_000;
const FALLBACK_VIEWPORT_HEIGHT = 420;
const STYLE_ID = "openloom-fileviewer-text-style";
const SVG_NS = "http://www.w3.org/2000/svg";

const ENCODING_LABELS: Record<TextEncoding, string> = {
  "utf-8": "UTF-8",
  "utf-16le": "UTF-16 LE",
  "utf-16be": "UTF-16 BE",
  gbk: "GBK"
};

const TEXT_STYLE = [
  ".openloom-fileviewer-text{display:flex;flex-direction:column;width:100%;height:100%;min-height:0;background:#ffffff;color:#1f2328;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,'Liberation Mono',monospace;}",
  ".openloom-fileviewer-text-bar{flex:0 0 auto;display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;padding:6px 12px;border-bottom:1px solid #e5e8ec;background:#f7f8fa;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:12px;line-height:18px;color:#57606a;}",
  ".openloom-fileviewer-text-badge{padding:1px 8px;border-radius:10px;background:#e8eefc;color:#1a56c4;font-weight:600;}",
  ".openloom-fileviewer-text-meta{white-space:nowrap;}",
  ".openloom-fileviewer-text-toggle{display:inline-flex;align-items:center;justify-content:center;gap:4px;height:26px;margin-left:auto;padding:0 10px;border:1px solid #d5dbe3;border-radius:5px;background:#ffffff;color:#1f2328;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:12px;line-height:1;white-space:nowrap;cursor:pointer;appearance:none;-webkit-appearance:none;}",
  ".openloom-fileviewer-text-toggle:hover{border-color:#1a6dff;color:#1a6dff;background:#eaf1ff;}",
  ".openloom-fileviewer-text-toggle:focus-visible{outline:2px solid #9ec1ff;outline-offset:1px;}",
  ".openloom-fileviewer-text-toggle svg{display:block;width:16px;height:16px;flex:0 0 auto;}",
  ".openloom-fileviewer-text-banner{flex:0 0 auto;padding:6px 12px;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:12px;line-height:18px;border-bottom:1px solid transparent;}",
  ".openloom-fileviewer-text-banner.is-warn{background:#fff8e6;color:#7a4a00;border-bottom-color:#f3d58a;}",
  ".openloom-fileviewer-text-banner.is-error{background:#fdecea;color:#912018;border-bottom-color:#f5c2c0;}",
  ".openloom-fileviewer-text-body{position:relative;flex:1 1 auto;min-height:0;display:flex;flex-direction:column;}",
  ".openloom-fileviewer-text-scroll{position:relative;flex:1 1 auto;min-height:0;overflow:auto;outline:none;font-size:13px;line-height:21px;white-space:normal;touch-action:pan-x pan-y;}",
  ".openloom-fileviewer-text-scroll:focus{outline:1px solid #9ec1ff;outline-offset:-1px;}",
  ".openloom-fileviewer-text-sizer{position:relative;width:100%;}",
  ".openloom-fileviewer-text-window{position:absolute;top:0;left:0;width:100%;will-change:transform;}",
  ".openloom-fileviewer-text-line{display:flex;align-items:flex-start;height:21px;line-height:21px;box-sizing:border-box;width:max-content;min-width:100%;white-space:pre;}",
  ".openloom-fileviewer-text-line-no{flex:0 0 auto;box-sizing:border-box;text-align:right;padding:0 10px 0 12px;color:#8c959f;background:#fbfbfc;border-right:1px solid #eef0f3;user-select:none;-webkit-user-select:none;font-variant-numeric:tabular-nums;}",
  ".openloom-fileviewer-text-code{flex:0 0 auto;white-space:pre;padding:0 16px 0 12px;}",
  ".openloom-fileviewer-text-line.is-level-warn{background:#fff7e6;box-shadow:inset 3px 0 0 #f59e0b;}",
  ".openloom-fileviewer-text-line.is-level-warn .openloom-fileviewer-text-code{color:#7a4a00;}",
  ".openloom-fileviewer-text-line.is-level-warn .openloom-fileviewer-text-line-no{background:#ffefd0;color:#a15c00;border-right-color:#f3d58a;}",
  ".openloom-fileviewer-text-line.is-level-error{background:#fdeceb;box-shadow:inset 3px 0 0 #dc2626;}",
  ".openloom-fileviewer-text-line.is-level-error .openloom-fileviewer-text-code{color:#912018;}",
  ".openloom-fileviewer-text-line.is-level-error .openloom-fileviewer-text-line-no{background:#fbd5d2;color:#b42318;border-right-color:#f5c2c0;}",
  ".openloom-fileviewer-text-token.tok-comment{color:#6e7781;font-style:italic;}",
  ".openloom-fileviewer-text-token.tok-string{color:#0a5f38;}",
  ".openloom-fileviewer-text-token.tok-number{color:#0550ae;}",
  ".openloom-fileviewer-text-token.tok-keyword{color:#8250df;}",
  ".openloom-fileviewer-text-token.tok-literal{color:#953800;}",
  ".openloom-fileviewer-text-token.tok-punct{color:#57606a;}",
  ".openloom-fileviewer-text-token.tok-section{color:#8250df;font-weight:600;}",
  ".openloom-fileviewer-text-token.tok-key{color:#0550ae;}",
  ".openloom-fileviewer-text-token.tok-meta{color:#6e7781;}",
  ".openloom-fileviewer-text-token.tok-tag{color:#116329;}",
  ".openloom-fileviewer-text-token.tok-attr{color:#953800;}",
  ".openloom-fileviewer-text-token.tok-heading{color:#0550ae;font-weight:700;}",
  ".openloom-fileviewer-text-token.tok-link{color:#0969da;text-decoration:underline;}",
  ".openloom-fileviewer-text-token.tok-level-error{color:#b42318;font-weight:700;background:#fee4e2;border-radius:3px;padding:0 2px;}",
  ".openloom-fileviewer-text-token.tok-level-warn{color:#b54708;font-weight:700;background:#fef0c7;border-radius:3px;padding:0 2px;}",
  ".openloom-fileviewer-text-token.tok-level-info{color:#175cd3;}",
  ".openloom-fileviewer-text-token.tok-level-debug{color:#667085;}",
  ".openloom-fileviewer-text-truncated{color:#8c959f;font-style:italic;}",
  ".openloom-fileviewer-text-empty{flex:1 1 auto;display:flex;align-items:center;justify-content:center;color:#8c959f;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:13px;}",
  ".openloom-fileviewer-md-scroll{position:relative;flex:1 1 auto;min-height:0;overflow:auto;background:#ffffff;touch-action:pan-x pan-y;}",
  ".openloom-fileviewer-md{box-sizing:border-box;width:100%;max-width:960px;margin:0 auto;padding:20px 28px 36px;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:14px;line-height:1.7;color:#1f2328;word-wrap:break-word;overflow-wrap:break-word;}",
  ".openloom-fileviewer-md>*:first-child{margin-top:0;}",
  ".openloom-fileviewer-md h1,.openloom-fileviewer-md h2,.openloom-fileviewer-md h3,.openloom-fileviewer-md h4,.openloom-fileviewer-md h5,.openloom-fileviewer-md h6{margin:1.3em 0 .6em;font-weight:600;line-height:1.3;}",
  ".openloom-fileviewer-md h1{font-size:1.8em;padding-bottom:.3em;border-bottom:1px solid #d8dee4;}",
  ".openloom-fileviewer-md h2{font-size:1.45em;padding-bottom:.25em;border-bottom:1px solid #d8dee4;}",
  ".openloom-fileviewer-md h3{font-size:1.2em;}",
  ".openloom-fileviewer-md h4{font-size:1.05em;}",
  ".openloom-fileviewer-md h5{font-size:.95em;}",
  ".openloom-fileviewer-md h6{font-size:.9em;color:#57606a;}",
  ".openloom-fileviewer-md p{margin:0 0 12px;}",
  ".openloom-fileviewer-md a{color:#0969da;text-decoration:none;}",
  ".openloom-fileviewer-md a:hover{text-decoration:underline;}",
  ".openloom-fileviewer-md strong{font-weight:600;}",
  ".openloom-fileviewer-md em{font-style:italic;}",
  ".openloom-fileviewer-md del{color:#6e7781;text-decoration:line-through;}",
  ".openloom-fileviewer-md code{padding:.15em .4em;border-radius:4px;background:rgba(175,184,193,.22);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,'Liberation Mono',monospace;font-size:.9em;}",
  ".openloom-fileviewer-md pre{position:relative;margin:0 0 14px;padding:12px 14px;border:1px solid #e5e8ec;border-radius:6px;background:#f6f8fa;overflow:auto;line-height:1.55;font-size:12.5px;}",
  ".openloom-fileviewer-md pre code{display:inline-block;min-width:100%;padding:0;border-radius:0;background:transparent;font-size:inherit;line-height:inherit;white-space:pre;box-sizing:border-box;}",
  ".openloom-fileviewer-md-code-head{position:absolute;top:6px;right:8px;display:flex;align-items:center;gap:6px;}",
  ".openloom-fileviewer-md-code-lang{font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:11px;line-height:16px;color:#8c959f;user-select:none;-webkit-user-select:none;pointer-events:none;}",
  ".openloom-fileviewer-md-copy{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;padding:0;border:1px solid #d0d7de;border-radius:4px;background:#ffffff;color:#57606a;cursor:pointer;user-select:none;-webkit-user-select:none;appearance:none;-webkit-appearance:none;}",
  ".openloom-fileviewer-md-copy svg{display:block;width:12px;height:12px;}",
  ".openloom-fileviewer-md-copy:hover{border-color:#1a6dff;color:#1a6dff;background:#eaf1ff;}",
  ".openloom-fileviewer-md-copy:focus-visible{outline:2px solid #9ec1ff;outline-offset:1px;}",
  ".openloom-fileviewer-md-copy.is-copied{border-color:#1a9d5a;color:#1a9d5a;}",
  ".openloom-fileviewer-md-copy.is-failed{border-color:#cf222e;color:#cf222e;}",
  ".openloom-fileviewer-md blockquote{margin:0 0 14px;padding:4px 14px;border-left:4px solid #d0d7de;border-radius:0 4px 4px 0;background:#f8fafc;color:#57606a;}",
  ".openloom-fileviewer-md blockquote>*:last-child{margin-bottom:0;}",
  ".openloom-fileviewer-md ul,.openloom-fileviewer-md ol{margin:0 0 12px;padding-left:2em;}",
  ".openloom-fileviewer-md li{margin:.25em 0;}",
  ".openloom-fileviewer-md li>ul,.openloom-fileviewer-md li>ol{margin:.25em 0 0;}",
  ".openloom-fileviewer-md li>p{margin:0 0 6px;}",
  ".openloom-fileviewer-md li>p:last-child{margin-bottom:0;}",
  ".openloom-fileviewer-md li.openloom-fileviewer-md-task-item{list-style:none;margin-left:-1.5em;}",
  ".openloom-fileviewer-md-task{margin:0 6px 0 0;vertical-align:-1px;}",
  ".openloom-fileviewer-md hr{margin:20px 0;border:0;border-top:1px solid #d8dee4;}",
  ".openloom-fileviewer-md-table-wrap{margin:0 0 14px;overflow-x:auto;}",
  ".openloom-fileviewer-md table{border-collapse:collapse;font-size:13px;line-height:1.55;}",
  ".openloom-fileviewer-md th,.openloom-fileviewer-md td{padding:6px 10px;border:1px solid #d0d7de;text-align:left;vertical-align:top;}",
  ".openloom-fileviewer-md th{background:#f6f8fa;font-weight:600;}",
  ".openloom-fileviewer-md tbody tr:nth-child(2n){background:#fbfcfd;}",
  ".openloom-fileviewer-md-image{display:inline-flex;align-items:center;gap:6px;max-width:100%;padding:2px 8px;border:1px solid #d0d7de;border-radius:4px;background:#f6f8fa;color:#57606a;font-size:12px;line-height:1.6;vertical-align:middle;}",
  ".openloom-fileviewer-md-image-tag{flex:0 0 auto;padding:0 5px;border-radius:3px;background:#e7ebf0;color:#57606a;font-size:11px;}",
  ".openloom-fileviewer-md-image-alt{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
  ".openloom-fileviewer-md-image a{color:#0969da;text-decoration:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
  ".openloom-fileviewer-md-image a:hover{text-decoration:underline;}",
  "@media (max-width:640px){.openloom-fileviewer-text-bar{padding:4px 8px;gap:4px 8px;}.openloom-fileviewer-text-code{padding:0 12px 0 8px;}.openloom-fileviewer-text-line-no{padding:0 8px 0 8px;}.openloom-fileviewer-text-toggle{height:30px;}.openloom-fileviewer-md{padding:14px 16px 28px;}.openloom-fileviewer-md pre{padding:10px 12px;}}",
  "@media (pointer:coarse){.openloom-fileviewer-text-toggle{min-height:32px;}}"
].join("");

function ensureTextStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = TEXT_STYLE;
  const head = document.head || document.documentElement;
  if (head) head.appendChild(style);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function appendHighlighted(
  parent: HTMLElement,
  lineText: string,
  language: TextLanguage,
  jsxState?: JsxScanState
): void {
  const clipped = lineText.length > TEXT_MAX_LINE_RENDER_CHARS;
  const renderText = clipped ? lineText.slice(0, TEXT_MAX_LINE_RENDER_CHARS) : lineText;
  const tokens = tokenizeTextLine(renderText, language, jsxState);
  if (!tokens.length) {
    if (renderText.length > 0) parent.appendChild(document.createTextNode(renderText));
  } else {
    let pos = 0;
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      const start = Math.max(token.start, pos);
      if (start >= renderText.length) break;
      if (start > pos) parent.appendChild(document.createTextNode(renderText.slice(pos, start)));
      const end = Math.min(token.end, renderText.length);
      if (end > start) {
        const s = document.createElement("span");
        s.className = `openloom-fileviewer-text-token tok-${token.type}`;
        s.textContent = renderText.slice(start, end);
        parent.appendChild(s);
      }
      pos = Math.max(pos, end);
    }
    if (pos < renderText.length) parent.appendChild(document.createTextNode(renderText.slice(pos)));
  }
  if (clipped) {
    const marker = document.createElement("span");
    marker.className = "openloom-fileviewer-text-truncated";
    marker.textContent = `… [该行过长，已截断，共 ${lineText.length} 字符]`;
    parent.appendChild(marker);
  }
}

function createLineElement(doc: TextDoc, index: number, lineNoWidth: string): HTMLElement {
  const row = document.createElement("div");
  row.className = "openloom-fileviewer-text-line";
  row.setAttribute("data-line", String(index + 1));
  const level = index < doc.lineLevels.length ? doc.lineLevels[index] : 0;
  if (level === 4) row.className += " is-level-warn";
  else if (level === 5) row.className += " is-level-error";

  const no = document.createElement("span");
  no.className = "openloom-fileviewer-text-line-no";
  no.style.width = lineNoWidth;
  no.textContent = String(index + 1);

  const code = document.createElement("span");
  code.className = "openloom-fileviewer-text-code";
  const lineText = getTextLine(doc.text, doc.lineStarts, index);
  if (lineText.length > 0) {
    let lineLanguage: TextLanguage = doc.language;
    let jsxState: JsxScanState | undefined;
    if (doc.lineModes && index < doc.lineModes.length) {
      const mode = doc.lineModes[index];
      if (doc.language === "vue") lineLanguage = vueBlockLanguage(mode);
      else if (doc.language === "jsx" || doc.language === "tsx") jsxState = decodeJsxState(mode);
    }
    appendHighlighted(code, lineText, lineLanguage, jsxState);
  }

  row.appendChild(no);
  row.appendChild(code);
  return row;
}

function createToggleIcon(kind: "code" | "eye"): Element {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  if (kind === "code") {
    const left = document.createElementNS(SVG_NS, "polyline");
    left.setAttribute("points", "8 6 2 12 8 18");
    svg.appendChild(left);
    const right = document.createElementNS(SVG_NS, "polyline");
    right.setAttribute("points", "16 6 22 12 16 18");
    svg.appendChild(right);
  } else {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", "M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z");
    svg.appendChild(path);
    const pupil = document.createElementNS(SVG_NS, "circle");
    pupil.setAttribute("cx", "12");
    pupil.setAttribute("cy", "12");
    pupil.setAttribute("r", "3");
    svg.appendChild(pupil);
  }
  return svg;
}

type TextViewMode = "rendered" | "raw";

export function createTextRenderer(doc: TextDoc, host: RenderHost): Renderer {
  const isMarkdown = doc.language === "markdown" && doc.lineCount > 0;
  let destroyed = false;
  let root: HTMLElement | null = null;
  let bodyEl: HTMLElement | null = null;
  let scrollEl: HTMLElement | null = null;
  let windowEl: HTMLElement | null = null;
  let mdScrollEl: HTMLElement | null = null;
  let mdNoticeEl: HTMLElement | null = null;
  let toggleBtn: HTMLButtonElement | null = null;
  let viewMode: TextViewMode = isMarkdown ? "rendered" : "raw";
  const scrollTops: Record<TextViewMode, number> = { rendered: 0, raw: 0 };
  let virtual = false;
  let heightScale = 1;
  let rafId: number | null = null;
  let timeoutId: number | null = null;
  let scheduled = false;
  let resizeObserver: ResizeObserver | null = null;
  const lineNoWidth = `${Math.max(46, Math.max(1, String(Math.max(1, doc.lineCount)).length) * 8 + 28)}px`;

  const computeRange = (): { start: number; end: number } => {
    const viewport = scrollEl && scrollEl.clientHeight ? scrollEl.clientHeight : FALLBACK_VIEWPORT_HEIGHT;
    const scrollTop = scrollEl ? Math.max(0, scrollEl.scrollTop) : 0;
    const topLine = Math.floor((scrollTop * heightScale) / TEXT_LINE_HEIGHT);
    const visibleLines = Math.ceil((viewport * heightScale) / TEXT_LINE_HEIGHT) + 1;
    const start = Math.max(0, topLine - TEXT_OVERSCAN);
    const end = Math.min(doc.lineCount, topLine + visibleLines + TEXT_OVERSCAN);
    return { start, end };
  };

  const renderWindow = (): void => {
    if (destroyed || !windowEl) return;
    if (scrollEl && scrollEl.style.display === "none") return;
    const range = computeRange();
    clearElement(windowEl);
    const frag = document.createDocumentFragment();
    for (let i = range.start; i < range.end; i++) {
      frag.appendChild(createLineElement(doc, i, lineNoWidth));
    }
    windowEl.appendChild(frag);
    const offset = (range.start * TEXT_LINE_HEIGHT) / heightScale;
    windowEl.style.transform = `translateY(${offset}px)`;
  };

  const scheduleWindowUpdate = (): void => {
    if (destroyed || !virtual || scheduled) return;
    if (scrollEl && scrollEl.style.display === "none") return;
    scheduled = true;
    const run = (): void => {
      scheduled = false;
      rafId = null;
      timeoutId = null;
      if (!destroyed) renderWindow();
    };
    if (typeof requestAnimationFrame === "function") {
      rafId = requestAnimationFrame(run);
    } else {
      timeoutId = setTimeout(run, 16) as unknown as number;
    }
  };

  const onWindowResize = (): void => {
    scheduleWindowUpdate();
  };

  const updateToggle = (): void => {
    if (!toggleBtn) return;
    const toRaw = viewMode === "rendered";
    clearElement(toggleBtn);
    toggleBtn.appendChild(createToggleIcon(toRaw ? "code" : "eye"));
    const label = document.createElement("span");
    label.textContent = toRaw ? "原文" : "渲染";
    toggleBtn.appendChild(label);
    toggleBtn.setAttribute("aria-label", toRaw ? "查看原文" : "查看渲染");
  };

  const ensureRawView = (): void => {
    if (scrollEl || !bodyEl) return;
    const scroll = document.createElement("div");
    scroll.className = "openloom-fileviewer-text-scroll";
    scroll.setAttribute("tabindex", "0");
    scroll.setAttribute("role", "region");
    scroll.setAttribute("aria-label", "文本内容");
    if (isMarkdown) scroll.style.display = "none";
    scrollEl = scroll;

    const sizer = document.createElement("div");
    sizer.className = "openloom-fileviewer-text-sizer";
    const totalHeight = doc.lineCount * TEXT_LINE_HEIGHT;
    heightScale = totalHeight > MAX_SCROLL_HEIGHT ? totalHeight / MAX_SCROLL_HEIGHT : 1;
    sizer.style.height = `${Math.min(totalHeight, MAX_SCROLL_HEIGHT)}px`;
    scroll.appendChild(sizer);

    virtual = doc.lineCount > TEXT_VIRTUAL_LINE_THRESHOLD || doc.text.length > TEXT_VIRTUAL_CHAR_THRESHOLD;
    if (virtual) {
      windowEl = document.createElement("div");
      windowEl.className = "openloom-fileviewer-text-window";
      sizer.appendChild(windowEl);
      scroll.addEventListener("scroll", scheduleWindowUpdate, { passive: true });
    } else {
      const frag = document.createDocumentFragment();
      for (let i = 0; i < doc.lineCount; i++) {
        frag.appendChild(createLineElement(doc, i, lineNoWidth));
      }
      sizer.appendChild(frag);
    }
    bodyEl.appendChild(scroll);

    if (virtual) {
      if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
        window.addEventListener("resize", onWindowResize);
      }
      if (typeof ResizeObserver !== "undefined") {
        resizeObserver = new ResizeObserver(() => scheduleWindowUpdate());
        resizeObserver.observe(scroll);
      }
    }
  };

  const ensureMarkdownView = (): void => {
    if (mdScrollEl || !bodyEl) return;
    const scroll = document.createElement("div");
    scroll.className = "openloom-fileviewer-md-scroll";
    scroll.setAttribute("role", "region");
    scroll.setAttribute("aria-label", "Markdown 渲染内容");
    const result = renderMarkdownToElement(doc.text);
    scroll.appendChild(result.root);
    mdScrollEl = scroll;
    bodyEl.appendChild(scroll);
    if (result.truncated) {
      const notice = document.createElement("div");
      notice.className = "openloom-fileviewer-text-banner is-warn";
      notice.textContent = `Markdown 文档较大，渲染视图仅展示前 ${result.renderedChars} 个字符（共 ${result.totalChars} 个字符），切换“原文”可查看完整内容`;
      mdNoticeEl = notice;
      if (root && root.contains(bodyEl)) root.insertBefore(notice, bodyEl);
      else if (root) root.appendChild(notice);
    }
  };

  const setView = (next: TextViewMode): void => {
    if (destroyed || !isMarkdown || next === viewMode) return;
    const currentScroll = viewMode === "rendered" ? mdScrollEl : scrollEl;
    if (currentScroll) scrollTops[viewMode] = currentScroll.scrollTop;
    viewMode = next;
    if (viewMode === "raw") ensureRawView();
    if (mdScrollEl) mdScrollEl.style.display = viewMode === "rendered" ? "" : "none";
    if (scrollEl) scrollEl.style.display = viewMode === "raw" ? "" : "none";
    if (mdNoticeEl) mdNoticeEl.style.display = viewMode === "rendered" ? "" : "none";
    const target = viewMode === "rendered" ? mdScrollEl : scrollEl;
    if (target) target.scrollTop = scrollTops[viewMode];
    if (viewMode === "raw" && virtual) renderWindow();
    updateToggle();
  };

  const buildBar = (): HTMLElement => {
    const bar = document.createElement("div");
    bar.className = "openloom-fileviewer-text-bar";
    const badge = document.createElement("span");
    badge.className = "openloom-fileviewer-text-badge";
    badge.textContent = TEXT_LANGUAGE_LABELS[doc.language] ?? doc.language;
    bar.appendChild(badge);
    const addMeta = (text: string): void => {
      const m = document.createElement("span");
      m.className = "openloom-fileviewer-text-meta";
      m.textContent = text;
      bar.appendChild(m);
    };
    addMeta(ENCODING_LABELS[doc.encoding] ?? doc.encoding);
    addMeta(`${doc.lineCount} 行`);
    addMeta(
      doc.truncated
        ? `${formatBytes(doc.previewBytes)} / ${formatBytes(doc.totalBytes)}`
        : formatBytes(doc.totalBytes)
    );
    if (doc.prettified) addMeta("已美化");
    if (doc.truncated) addMeta("已截断");
    if (isMarkdown) {
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "openloom-fileviewer-text-toggle";
      toggle.addEventListener("click", () => {
        setView(viewMode === "rendered" ? "raw" : "rendered");
      });
      toggleBtn = toggle;
      bar.appendChild(toggle);
      updateToggle();
    }
    return bar;
  };

  const buildBanner = (text: string, kind: "warn" | "error"): HTMLElement => {
    const banner = document.createElement("div");
    banner.className = `openloom-fileviewer-text-banner is-${kind}`;
    banner.textContent = text;
    return banner;
  };

  const render = (): void => {
    if (destroyed || root) return;
    if (host.signal && host.signal.aborted) return;
    ensureTextStyle();

    root = document.createElement("div");
    root.className = "openloom-fileviewer-text";
    root.appendChild(buildBar());

    if (doc.truncated) {
      root.appendChild(
        buildBanner(
          `文本过大，已截断展示：仅显示前 ${formatBytes(doc.previewBytes)}（文件共 ${formatBytes(doc.totalBytes)}）`,
          "warn"
        )
      );
    }
    if (doc.jsonError) {
      root.appendChild(buildBanner(`JSON 解析失败，已按原始文本展示：${doc.jsonError}`, "warn"));
    } else if (doc.language === "json" && !doc.prettified && !doc.truncated && doc.text.trim().length > 0) {
      root.appendChild(buildBanner("JSON 内容过大，已跳过美化并按原文展示", "warn"));
    }

    if (doc.lineCount === 0) {
      const empty = document.createElement("div");
      empty.className = "openloom-fileviewer-text-empty";
      empty.textContent = "空文件";
      root.appendChild(empty);
      host.container.appendChild(root);
      return;
    }

    bodyEl = document.createElement("div");
    bodyEl.className = "openloom-fileviewer-text-body";
    root.appendChild(bodyEl);

    if (isMarkdown) {
      ensureMarkdownView();
    } else {
      ensureRawView();
    }
    host.container.appendChild(root);

    if (!isMarkdown && virtual) renderWindow();
  };

  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    if (rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
    if (scrollEl) {
      scrollEl.removeEventListener("scroll", scheduleWindowUpdate);
    }
    if (virtual && typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("resize", onWindowResize);
    }
    if (resizeObserver) {
      try {
        resizeObserver.disconnect();
      } catch {
        /* ignore */
      }
      resizeObserver = null;
    }
    scrollEl = null;
    windowEl = null;
    mdScrollEl = null;
    mdNoticeEl = null;
    toggleBtn = null;
    bodyEl = null;
    if (root) {
      try {
        if (root.parentNode) root.parentNode.removeChild(root);
      } catch {
        /* ignore */
      }
      root = null;
    }
  };

  const resize = (): void => {
    if (!destroyed && virtual) renderWindow();
  };

  return { render, destroy, resize };
}
