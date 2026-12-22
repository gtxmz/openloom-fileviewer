import type { RenderHost, Renderer } from "@open-loom.com/fileviewer-core";
import type { FontDoc, FontFormat } from "./model";

const STYLE_ID = "openloom-fileviewer-font-style";
const FACE_FAMILY = "OpenLoomPreviewFont";
const DEFAULT_SAMPLE = "永 OpenLoom Font 1234567890";
const MAX_GRID_CHARS = 256;
const FONT_STACK = `"${FACE_FAMILY}", "Segoe UI", "Microsoft YaHei", system-ui, sans-serif`;

function clearChildren(target: Element): void {
  while (target.firstChild) target.removeChild(target.firstChild);
}

function ensureStyle(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.openloom-fileviewer-font { position:relative; display:flex; flex-direction:column; width:100%; height:100%; min-height:0; background:#e9edf2; color:#1c2430; font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; font-size:13px; line-height:1.4; box-sizing:border-box; overflow:hidden; }
.openloom-fileviewer-font-body { flex:1 1 auto; min-height:0; overflow:auto; padding:16px; box-sizing:border-box; -webkit-overflow-scrolling:touch; overscroll-behavior-x:none; touch-action:pan-x pan-y; }
.openloom-fileviewer-font-section { max-width:960px; margin:0 auto 14px; padding:14px 16px; background:#fff; border:1px solid #dfe3ea; border-radius:8px; box-shadow:0 1px 2px rgba(16,24,40,0.05); box-sizing:border-box; }
.openloom-fileviewer-font-heading { margin:0 0 10px; font-size:12px; font-weight:600; letter-spacing:0.03em; color:#667085; text-transform:uppercase; }
.openloom-fileviewer-font-title { margin:0 0 12px; font-size:20px; font-weight:600; color:#101828; word-break:break-word; }
.openloom-fileviewer-font-table { display:table; width:100%; border-collapse:collapse; }
.openloom-fileviewer-font-row { display:table-row; }
.openloom-fileviewer-font-row > * { display:table-cell; padding:6px 8px; border-top:1px solid #eef1f5; vertical-align:top; font-size:13px; }
.openloom-fileviewer-font-row:first-child > * { border-top:0; }
.openloom-fileviewer-font-key { width:120px; color:#667085; white-space:nowrap; }
.openloom-fileviewer-font-value { color:#1c2430; word-break:break-word; }
.openloom-fileviewer-font-preview-row { display:flex; align-items:center; flex-wrap:wrap; }
.openloom-fileviewer-font-preview-label { flex:0 0 auto; margin-right:8px; color:#667085; }
.openloom-fileviewer-font-input { flex:1 1 220px; min-width:0; height:32px; padding:0 10px; border:1px solid #d0d5dd; border-radius:6px; background:#fff; color:#1c2430; font-size:13px; box-sizing:border-box; -webkit-appearance:none; appearance:none; }
.openloom-fileviewer-font-input:focus { outline:none; border-color:#1a6dff; box-shadow:0 0 0 2px rgba(26,109,255,0.15); }
/* 32px 对齐 8px 像素网格字体（如 Press Start 2P），在 100%/125%/150%/175%/200% 缩放下均为整数设备像素 */
.openloom-fileviewer-font-sample { margin-top:12px; padding:14px 12px; min-height:56px; border:1px dashed #d0d5dd; border-radius:6px; background:#f8fafc; color:#101828; font-size:32px; line-height:1.5; word-break:break-word; box-sizing:border-box; }
.openloom-fileviewer-font-note { margin-top:8px; font-size:12px; color:#b54708; }
.openloom-fileviewer-font-note:empty { display:none; }
.openloom-fileviewer-font-cells { display:grid; grid-template-columns:repeat(auto-fill, minmax(64px, 1fr)); gap:6px; }
.openloom-fileviewer-font-cell { display:flex; flex-direction:column; align-items:center; justify-content:center; min-width:0; padding:6px 4px; border:1px solid #e6eaf0; border-radius:6px; background:#fff; box-sizing:border-box; }
.openloom-fileviewer-font-char { font-family:${FONT_STACK}; font-size:32px; line-height:1.25; color:#101828; max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.openloom-fileviewer-font-hex { margin-top:2px; font-size:10px; color:#98a2b3; font-family:ui-monospace,Consolas,"Courier New",monospace; }
.openloom-fileviewer-font-empty { padding:14px 4px; color:#98a2b3; font-size:13px; }
@media (max-width: 640px) {
  .openloom-fileviewer-font-body { padding:8px; }
  .openloom-fileviewer-font-section { padding:10px 10px; margin-bottom:10px; }
  .openloom-fileviewer-font-title { font-size:17px; }
  .openloom-fileviewer-font-input { height:32px; font-size:13px; }
  .openloom-fileviewer-font-sample { font-size:32px; }
  .openloom-fileviewer-font-cells { grid-template-columns:repeat(auto-fill, minmax(56px, 1fr)); gap:4px; }
  .openloom-fileviewer-font-key { width:92px; }
}
@media (pointer: coarse) {
  .openloom-fileviewer-font-input { min-height:32px; }
}
`;
  document.head.appendChild(style);
}

function mimeFor(format: FontFormat): string {
  if (format === "ttf") return "font/ttf";
  if (format === "otf") return "font/otf";
  return "font/woff";
}

function codePointToChar(cp: number): string {
  if (cp < 0 || cp > 0x10ffff) return "";
  if (cp <= 0xffff) return String.fromCharCode(cp);
  const v = cp - 0x10000;
  return String.fromCharCode(0xd800 + (v >> 10), 0xdc00 + (v & 0x3ff));
}

function isDisplayableCodePoint(cp: number): boolean {
  if (!isFinite(cp) || cp < 0 || cp > 0x10ffff) return false;
  if (cp < 0x20) return false;
  if (cp >= 0x7f && cp <= 0x9f) return false;
  if (cp >= 0xd800 && cp <= 0xdfff) return false;
  return true;
}

function hexCodePoint(cp: number): string {
  const raw = cp.toString(16).toUpperCase();
  return "U+" + (raw.length >= 4 ? raw : ("0000" + raw).slice(-4));
}

export function createFontRenderer(doc: FontDoc, host: RenderHost): Renderer {
  ensureStyle();
  let destroyed = host.signal.aborted;
  let cleaned = false;
  let loadedFace: FontFace | null = null;

  const root = document.createElement("div");
  root.className = "openloom-fileviewer-font";

  const body = document.createElement("div");
  body.className = "openloom-fileviewer-font-body";

  // —— 元数据卡片 ——
  const metaSection = document.createElement("div");
  metaSection.className = "openloom-fileviewer-font-section openloom-fileviewer-font-meta";

  const title = document.createElement("div");
  title.className = "openloom-fileviewer-font-title";
  const titleParts: string[] = [];
  if (doc.family) titleParts.push(doc.family);
  if (doc.subfamily) titleParts.push(doc.subfamily);
  const displayName = titleParts.join(" ") || doc.fullName || "未知字体";
  title.textContent = displayName;

  const table = document.createElement("div");
  table.className = "openloom-fileviewer-font-table";
  const metaHeading = document.createElement("div");
  metaHeading.className = "openloom-fileviewer-font-heading";
  metaHeading.textContent = "字体信息";
  metaSection.append(metaHeading, title, table);

  function addMetaRow(key: string, value: string): void {
    const row = document.createElement("div");
    row.className = "openloom-fileviewer-font-row";
    const keyEl = document.createElement("div");
    keyEl.className = "openloom-fileviewer-font-key";
    keyEl.textContent = key;
    const valueEl = document.createElement("div");
    valueEl.className = "openloom-fileviewer-font-value";
    valueEl.textContent = value;
    row.append(keyEl, valueEl);
    table.appendChild(row);
  }

  const coverageParts: string[] = [String(doc.codepointCount)];
  if (doc.truncated) coverageParts.push("（字符表仅列前 5000 个）");
  if (doc.hasCjk) coverageParts.push(" · 含中文");

  const weightParts: string[] = [];
  if (doc.weightLabel) weightParts.push(doc.weightLabel);
  if (doc.weightClass) weightParts.push(String(doc.weightClass));

  addMetaRow("格式", doc.format.toUpperCase());
  addMetaRow("字体名称", doc.family || doc.fullName || "—");
  addMetaRow("样式", doc.subfamily || "—");
  if (doc.fullName) addMetaRow("完整名称", doc.fullName);
  addMetaRow("版本", doc.version || doc.fontRevision || "—");
  addMetaRow("字重", weightParts.join(" ") || "—");
  addMetaRow("unitsPerEm", String(doc.unitsPerEm));
  addMetaRow("字形数", String(doc.numGlyphs));
  addMetaRow("覆盖码点", coverageParts.join(""));
  if (doc.copyright) addMetaRow("版权", doc.copyright);
  if (doc.designer) addMetaRow("设计者", doc.designer);
  if (doc.license) addMetaRow("授权", doc.license);

  // —— 预览区 ——
  const previewSection = document.createElement("div");
  previewSection.className = "openloom-fileviewer-font-section openloom-fileviewer-font-preview";
  const previewHeading = document.createElement("div");
  previewHeading.className = "openloom-fileviewer-font-heading";
  previewHeading.textContent = "文本预览";

  const previewRow = document.createElement("div");
  previewRow.className = "openloom-fileviewer-font-preview-row";
  const previewLabel = document.createElement("span");
  previewLabel.className = "openloom-fileviewer-font-preview-label";
  previewLabel.textContent = "预览文本";
  const input = document.createElement("input");
  input.type = "text";
  input.className = "openloom-fileviewer-font-input";
  input.setAttribute("aria-label", "预览文本");
  input.value = DEFAULT_SAMPLE;
  previewRow.append(previewLabel, input);

  const sample = document.createElement("div");
  sample.className = "openloom-fileviewer-font-sample";
  sample.textContent = DEFAULT_SAMPLE;
  sample.style.fontFamily = FONT_STACK;

  const note = document.createElement("div");
  note.className = "openloom-fileviewer-font-note";

  previewSection.append(previewHeading, previewRow, sample, note);

  const onInput = (): void => {
    if (destroyed) return;
    sample.textContent = input.value;
  };
  input.addEventListener("input", onInput);

  // —— 字符表网格 ——
  const gridSection = document.createElement("div");
  gridSection.className = "openloom-fileviewer-font-section openloom-fileviewer-font-grid";
  const gridHeading = document.createElement("div");
  gridHeading.className = "openloom-fileviewer-font-heading";
  gridHeading.textContent = "字符表（最多显示前 256 个字符）";
  const cells = document.createElement("div");
  cells.className = "openloom-fileviewer-font-cells";
  gridSection.append(gridHeading, cells);

  let visibleCount = 0;
  const gridFragment = document.createDocumentFragment();
  for (let i = 0; i < doc.codepoints.length && visibleCount < MAX_GRID_CHARS; i++) {
    const cp = doc.codepoints[i];
    if (!isDisplayableCodePoint(cp)) continue;
    const cell = document.createElement("div");
    cell.className = "openloom-fileviewer-font-cell";
    const charEl = document.createElement("span");
    charEl.className = "openloom-fileviewer-font-char";
    charEl.style.fontFamily = FONT_STACK;
    charEl.textContent = codePointToChar(cp);
    const hexEl = document.createElement("span");
    hexEl.className = "openloom-fileviewer-font-hex";
    hexEl.textContent = hexCodePoint(cp);
    cell.append(charEl, hexEl);
    gridFragment.appendChild(cell);
    visibleCount++;
  }
  if (visibleCount === 0) {
    const empty = document.createElement("div");
    empty.className = "openloom-fileviewer-font-empty";
    empty.textContent = "该字体没有可预览的 Unicode 字符";
    cells.appendChild(empty);
  } else {
    cells.appendChild(gridFragment);
  }

  body.append(metaSection, previewSection, gridSection);
  root.appendChild(body);
  host.container.appendChild(root);

  // —— 字体加载（FontFace API）——
  function showNote(text: string): void {
    note.textContent = text;
  }

  function setupFont(): void {
    const url = host.assets.resolve(doc.data, mimeFor(doc.format));
    if (!url) {
      host.warn("font.load", "当前环境无法创建字体地址，预览使用系统字体");
      showNote("字体资源不可用，已使用系统字体预览");
      return;
    }
    const fonts: FontFaceSet | undefined = typeof document !== "undefined" ? document.fonts : undefined;
    if (typeof FontFace === "undefined" || !fonts || typeof fonts.add !== "function") {
      host.warn("font.load", "当前环境不支持 FontFace API，预览使用系统字体");
      showNote("当前环境不支持加载自定义字体，已使用系统字体预览");
      return;
    }
    const safeUrl = url.replace(/["\\\r\n]/g, "");
    let face: FontFace;
    try {
      face = new FontFace(FACE_FAMILY, `url("${safeUrl}")`);
    } catch (err) {
      host.warn("font.load", `字体描述创建失败：${err instanceof Error ? err.message : String(err)}`);
      showNote("字体加载失败，已使用系统字体预览");
      return;
    }
    let loading: Promise<FontFace>;
    try {
      loading = face.load();
    } catch (err) {
      loading = Promise.reject(err);
    }
    loading.then(loaded => {
      if (destroyed || cleaned || host.signal.aborted) return;
      try {
        fonts.add(loaded);
        loadedFace = loaded;
        showNote("");
      } catch (err) {
        host.warn("font.load", `字体注册失败：${err instanceof Error ? err.message : String(err)}`);
        showNote("字体加载失败，已使用系统字体预览");
      }
    }).catch(() => {
      if (destroyed || cleaned || host.signal.aborted) return;
      host.warn("font.load", "字体加载失败，预览使用系统字体");
      showNote("字体加载失败，已使用系统字体预览");
    });
  }

  let onHostAbort: () => void = () => {};

  function cleanup(): void {
    if (cleaned) return;
    cleaned = true;
    destroyed = true;
    host.signal.removeEventListener("abort", onHostAbort);
    input.removeEventListener("input", onInput);
    if (loadedFace) {
      try {
        const fonts: FontFaceSet | undefined = typeof document !== "undefined" ? document.fonts : undefined;
        if (fonts && typeof fonts.delete === "function") fonts.delete(loadedFace);
      } catch {
        /* ignore */
      }
      loadedFace = null;
    }
    clearChildren(body);
    clearChildren(root);
    root.remove();
  }

  onHostAbort = (): void => {
    cleanup();
  };
  if (!host.signal.aborted) {
    host.signal.addEventListener("abort", onHostAbort, { once: true });
  } else {
    destroyed = true;
  }

  if (!destroyed) setupFont();

  return {
    render(): void {
      if (destroyed) return;
    },
    resize(): void {
      // 布局完全由 CSS 响应式处理，无需额外重排
    },
    destroy(): void {
      cleanup();
    }
  };
}
