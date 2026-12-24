/**
 * 文档分页 DOM 渲染器：排版结果 → 每页固定尺寸容器 + 绝对定位文本/图片/矩形/线条/文本框
 *
 * 特性：连续滚动、页面虚拟化（IntersectionObserver 按需填充，无 IO 时全量渲染）、
 * 文字为真实 DOM 文本可选中复制、缩放（默认按视口与内容动态判断适应窗口或 100%，可选适应窗口 / 75%~150%）、
 * 图片按格式分派：EMF/WMF 经 renderMetafileToCanvas、TIFF 经 decodeTiff+rasterToCanvas 栅格化为 canvas，
 * 其余位图/SVG 经 host.assets.resolve 转 URL（外链图片直接 src），失败或占位时显示虚线占位框；
 * 支持按页尺寸、层叠 z-index、文本框嵌套内容与表格对角线。
 */
import {
  attachCtrlWheelZoom,
  attachPinchZoom,
  cssFontFamily,
  createLoadingIndicator,
  createPageBadge,
  createPagePrewarm,
  decodeTiff,
  getScrollContentSize,
  isMobileViewport,
  openExternalLinkConfirm,
  openImageLightbox,
  paintChartSvg,
  rasterToCanvas,
  renderMetafileToCanvas,
  safeExternalUrl,
  shouldDefaultFit,
  syncZoomSelect,
  wrapText,
  zoomAroundContent,
  type ImageLightboxSource,
  type LoadingIndicator,
  type PagePrewarm,
  type RenderHost,
  type Renderer
} from "@open-loom.com/fileviewer-core";
import {
  layoutDocument,
  type LayoutImageItem,
  type LayoutItem,
  type LayoutLineItem,
  type LayoutRectItem,
  type LayoutTextBoxItem,
  type PageLayout,
  type WordLayoutResult
} from "./layout";
import type { DocDocument } from "./model";

const STYLE_ID = "openloom-fileviewer-word-style";

/** 清空子节点（不依赖 Element.replaceChildren，兼容 Safari 13 及更老内核） */
function clearChildren(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

/** 替换为单个子节点 */
function setChildren(el: Element, node: Node): void {
  clearChildren(el);
  el.appendChild(node);
}

function ensureStyle(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.openloom-fileviewer-word { position:relative; display:flex; flex-direction:column; width:100%; height:100%; min-height:0; background:#e9edf2; font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; }
.openloom-fileviewer-word-toolbar { flex:0 0 auto; display:flex; align-items:center; flex-wrap:wrap; padding:3px 12px 3px 8px; background:#fff; border-bottom:1px solid #dfe3ea; font-size:12px; line-height:1.2; color:#1c2430; -webkit-user-select:none; user-select:none; }
.openloom-fileviewer-word-toolbar > * { margin:3px 8px 3px 0; }
.openloom-fileviewer-word-toolbar select { height:28px; padding:0 4px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; }
.openloom-fileviewer-word-toolbar button { height:28px; padding:0 12px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; cursor:pointer; -webkit-appearance:none; appearance:none; }
.openloom-fileviewer-word-toolbar button:hover:not(:disabled) { border-color:#1a6dff; color:#1a6dff; background:#eaf1ff; }
.openloom-fileviewer-word-toolbar button:disabled { opacity:0.45; cursor:default; }
.openloom-fileviewer-word-toolbar input { width:52px; height:28px; padding:0 6px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; box-sizing:border-box; }
.openloom-fileviewer-word-toolbar input:focus { outline:none; border-color:#1a6dff; }
.openloom-fileviewer-word-toolbar input:disabled { opacity:0.45; cursor:default; }
.openloom-fileviewer-word-count { min-width:52px; color:#667085; }
.openloom-fileviewer-word-page-indicator { min-width:64px; color:#667085; }
.openloom-fileviewer-word-hint { margin-left:auto; color:#98a2b3; font-size:11px; }
.openloom-fileviewer-word-scroll { position:relative; flex:1 1 auto; min-height:0; overflow:auto; padding:16px; box-sizing:border-box; -webkit-overflow-scrolling:touch; overscroll-behavior-x:none; touch-action:pan-x pan-y; }
.openloom-fileviewer-word-page-wrap { position:relative; margin:0 auto; background:#fff; box-shadow:0 1px 3px rgba(16,24,40,0.12), 0 6px 18px rgba(16,24,40,0.10); overflow:hidden; }
.openloom-fileviewer-word-page { position:absolute; left:0; top:0; transform-origin:top left; background:#fff; overflow:hidden; tab-size:12; -moz-tab-size:12; }
/* 禁用 Windows ClearType 亚像素抗锯齿：带 filter 的合成层内文字改用灰度抗锯齿，消除字形边缘彩边。仅挂在已填充页面上，避免空页额外建层 */
.openloom-fileviewer-word-page-filled { filter:opacity(0.999); }
/* 光标：上下两个相向箭头夹一条横线（Word 隐藏空白光标），不支持 SVG 光标的环境回退为 ns-resize */
.openloom-fileviewer-word-gap { position:relative; display:flex; align-items:center; justify-content:center; height:16px; cursor:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'%3E%3Cpath d='M2.5 12H21.5' stroke='%23000' stroke-width='1.2'/%3E%3Cpath d='M10.5 1.5H13.5V6H17L12 10.5L7 6H10.5Z' fill='%23fff' stroke='%23000' stroke-width='1' stroke-linejoin='round'/%3E%3Cpath d='M10.5 22.5H13.5V18H17L12 13.5L7 18H10.5Z' fill='%23fff' stroke='%23000' stroke-width='1' stroke-linejoin='round'/%3E%3C/svg%3E") 12 12, ns-resize; -webkit-user-select:none; user-select:none; }
.openloom-fileviewer-word-gap::after { content:""; position:absolute; left:0; right:0; top:50%; height:1px; margin-top:-0.5px; background:transparent; pointer-events:none; }
.openloom-fileviewer-word-gap-hint { position:absolute; left:50%; top:50%; transform:translate(-50%,-50%); padding:3px 8px; border-radius:4px; background:rgba(16,24,40,0.82); color:#fff; font-size:11px; line-height:1.2; white-space:nowrap; opacity:0; pointer-events:none; transition:opacity 0.12s; }
.openloom-fileviewer-word-gap:hover .openloom-fileviewer-word-gap-hint, .openloom-fileviewer-word-gap:focus-visible .openloom-fileviewer-word-gap-hint { opacity:1; }
.openloom-fileviewer-word-gap:focus { outline:none; }
.openloom-fileviewer-word-gap:focus-visible { outline:2px solid #1a6dff; outline-offset:-2px; }
.openloom-fileviewer-word-hide-gap .openloom-fileviewer-word-gap { height:4px; }
.openloom-fileviewer-word-hide-gap .openloom-fileviewer-word-gap::after { background:#c9d2de; }
.openloom-fileviewer-word-text { margin:0; padding:0; overflow:visible; }
.openloom-fileviewer-word-text a { color:inherit; text-decoration:inherit; }
.openloom-fileviewer-word-image { position:absolute; }
.openloom-fileviewer-word-image img { display:block; width:100%; height:100%; object-fit:contain; user-select:none; -webkit-user-drag:none; }
.openloom-fileviewer-word-image canvas { display:block; width:100%; height:100%; object-fit:contain; }
.openloom-fileviewer-word-image svg { display:block; width:100%; height:100%; }
.openloom-fileviewer-word-placeholder { display:flex; align-items:center; justify-content:center; width:100%; height:100%; box-sizing:border-box; border:1px dashed #98a2b3; background:#f2f4f7; color:#667085; font-size:11px; text-align:center; overflow:hidden; word-break:break-all; padding:2px 4px; }
.openloom-fileviewer-word-rect { position:absolute; pointer-events:none; }
.openloom-fileviewer-word-line { position:absolute; transform-origin:0 50%; pointer-events:none; }
.openloom-fileviewer-word-textbox { position:absolute; box-sizing:border-box; overflow:hidden; }
@media (max-width: 640px) {
  .openloom-fileviewer-word-toolbar { padding:2px 8px 2px 4px; font-size:13px; }
  .openloom-fileviewer-word-toolbar > * { margin:3px 6px 3px 0; }
  .openloom-fileviewer-word-toolbar select { height:30px; font-size:13px; }
  .openloom-fileviewer-word-toolbar button { height:30px; padding:0 10px; font-size:13px; }
  .openloom-fileviewer-word-toolbar input { height:30px; width:44px; font-size:13px; }
  .openloom-fileviewer-word-scroll { padding:8px; }
  .openloom-fileviewer-word-gap { height:8px; }
  .openloom-fileviewer-word-hint { display:none; }
}
@media (pointer: coarse) {
  .openloom-fileviewer-word-toolbar select { min-height:32px; }
  .openloom-fileviewer-word-toolbar button { min-height:32px; }
  .openloom-fileviewer-word-toolbar input { min-height:32px; }
}
`;
  document.head.appendChild(style);
}

function cssPx(n: number): string {
  return `${Math.round(n * 100) / 100}px`;
}

function appendRect(surface: HTMLElement, it: LayoutRectItem): void {
  const d = document.createElement("div");
  d.className = "openloom-fileviewer-word-rect";
  let css = `left:${cssPx(it.x)};top:${cssPx(it.y)};width:${cssPx(Math.max(0, it.w))};height:${cssPx(Math.max(0, it.h))};background:${it.fill};`;
  if (it.z !== undefined) css += `z-index:${it.z};`;
  d.style.cssText = css;
  surface.appendChild(d);
}

function appendLine(surface: HTMLElement, it: LayoutLineItem): void {
  const dx = it.x2 - it.x1;
  const dy = it.y2 - it.y1;
  const len = Math.hypot(dx, dy);
  const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
  const d = document.createElement("div");
  d.className = "openloom-fileviewer-word-line";
  let css =
    `left:${cssPx(it.x1)};top:${cssPx(it.y1 - it.width / 2)};width:${cssPx(Math.max(0.5, len))};height:${cssPx(Math.max(0.5, it.width))};` +
    `background:${it.color};transform:rotate(${deg}deg);`;
  if (it.z !== undefined) css += `z-index:${it.z};`;
  d.style.cssText = css;
  surface.appendChild(d);
}

function makePlaceholder(text: string): HTMLDivElement {
  const d = document.createElement("div");
  d.className = "openloom-fileviewer-word-placeholder";
  d.textContent = text;
  return d;
}

function renderTextBox(surface: HTMLElement, it: LayoutTextBoxItem, doc: DocDocument, host: RenderHost): void {
  const box = document.createElement("div");
  box.className = "openloom-fileviewer-word-textbox";
  let css = `left:${cssPx(it.x)};top:${cssPx(it.y)};width:${cssPx(Math.max(1, it.w))};height:${cssPx(Math.max(1, it.h))};`;
  if (it.fill) css += `background:${it.fill};`;
  if (it.line && it.line.widthPx > 0) css += `border:${cssPx(it.line.widthPx)} solid ${it.line.color};`;
  if (it.z !== undefined) css += `z-index:${it.z};`;
  box.style.cssText = css;
  for (const b of it.bg) appendRect(box, b);
  renderItemsInto(box, it.items, doc, host);
  surface.appendChild(box);
}

function makeCanvasElement(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D | null } {
  const dpr = typeof window !== "undefined" ? Math.max(1, Math.min(2, window.devicePixelRatio || 1)) : 1;
  const cw = Math.max(1, w);
  const ch = Math.max(1, h);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(cw * dpr));
  canvas.height = Math.max(1, Math.round(ch * dpr));
  canvas.style.cssText = "display:block;width:100%;height:100%;";
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext("2d");
  } catch {
    ctx = null;
  }
  if (!ctx) return { canvas, ctx: null };
  ctx.scale(dpr, dpr);
  return { canvas, ctx };
}

/** 内嵌图表：由 core 输出矢量 SVG（任意放大/缩放保持清晰） */
function makeChartSvg(chart: NonNullable<LayoutImageItem["chart"]>, w: number, h: number): Element | null {
  try {
    const svg = paintChartSvg(chart.spec, Math.max(1, w), Math.max(1, h));
    if (!svg || typeof DOMParser === "undefined") return null;
    const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
    const root = parsed.documentElement;
    if (!root || root.nodeName.toLowerCase() !== "svg") return null;
    return document.importNode(root, true);
  } catch {
    return null;
  }
}

/** 内嵌 SmartArt：在 canvas 上绘制形状与居中文本 */
function makeDiagramCanvas(dgm: NonNullable<LayoutImageItem["diagram"]>, w: number, h: number): HTMLCanvasElement | null {
  const { canvas, ctx } = makeCanvasElement(Math.max(1, w), Math.max(1, h));
  if (!ctx) return null;
  const family = cssFontFamily();
  for (const s of dgm.shapes) {
    ctx.save();
    if (s.fill) {
      ctx.fillStyle = s.fill;
      ctx.fillRect(s.x, s.y, s.w, s.h);
    }
    if (s.stroke) {
      ctx.strokeStyle = s.stroke;
      ctx.lineWidth = 1;
      ctx.strokeRect(s.x + 0.5, s.y + 0.5, Math.max(0, s.w - 1), Math.max(0, s.h - 1));
    }
    if (s.text) {
      const size = s.fontSizePx ?? Math.max(9, Math.min(14, Math.min(s.w, s.h) * 0.3));
      ctx.fillStyle = s.textColor ?? "#1f2d3d";
      ctx.font = `${size}px ${family}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const lines = wrapText(s.text, Math.max(8, s.w - 6), { fontFamily: family, fontSizePx: size });
      const lh = size * 1.25;
      const startY = s.y + s.h / 2 - ((Math.min(lines.length, 4) - 1) * lh) / 2;
      lines.slice(0, 4).forEach((ln, i) => ctx.fillText(ln.text, s.x + s.w / 2, startY + i * lh));
    }
    ctx.restore();
  }
  return canvas;
}

/** 把栅格化 canvas 按容器 100% 缩放铺入图片 wrapper（保持纵横比） */
function fitCanvas(cv: HTMLCanvasElement): HTMLCanvasElement {
  cv.style.width = "100%";
  cv.style.height = "100%";
  cv.style.objectFit = "contain";
  cv.style.display = "block";
  return cv;
}

/** EMF/WMF 元文件：按布局逻辑尺寸渲染为 canvas；无 2d 上下文或失败返回 null */
function renderMetafileAsset(data: Uint8Array, it: LayoutImageItem, host: RenderHost): HTMLCanvasElement | null {
  try {
    return renderMetafileToCanvas(data, Math.max(1, it.w), Math.max(1, it.h), {
      onWarn: (code, message) => host.warn(code, message)
    });
  } catch {
    return null;
  }
}

/** TIFF：解码为 RGBA 光栅后绘制到 canvas；解码或绘制失败返回 null */
function renderTiffAsset(data: Uint8Array, it: LayoutImageItem): HTMLCanvasElement | null {
  try {
    const raster = decodeTiff(data);
    if (!raster) return null;
    return rasterToCanvas(raster, Math.max(1, it.w), Math.max(1, it.h));
  } catch {
    return null;
  }
}

/** 给图片 wrapper 绑定双击放大灯箱；返回解除函数（加载失败替换占位后调用） */
function attachImageZoom(wrap: HTMLElement, source: ImageLightboxSource): () => void {
  const opener = (e: MouseEvent): void => {
    e.stopPropagation();
    openImageLightbox({ source, title: "图片预览" });
  };
  wrap.style.cursor = "zoom-in";
  wrap.addEventListener("dblclick", opener);
  return () => {
    wrap.removeEventListener("dblclick", opener);
    wrap.style.cursor = "";
  };
}

/** 绘制图片项（wrap 已带定位样式）；稀疏延迟资产首次绘制时展示占位并异步加载后重绘该节点 */
function renderImageNode(wrap: HTMLElement, it: LayoutImageItem, doc: DocDocument, host: RenderHost): void {
  if (it.chart) {
    const svg = makeChartSvg(it.chart, it.w, it.h);
    if (svg) wrap.appendChild(svg);
    else setChildren(wrap, makePlaceholder(it.chart.spec.title ? `[图表] ${it.chart.spec.title}` : "[图表]"));
    return;
  }
  if (it.diagram) {
    const cv = makeDiagramCanvas(it.diagram, it.w, it.h);
    if (cv) wrap.appendChild(cv);
    else setChildren(wrap, makePlaceholder(it.diagram.label ? `[SmartArt] ${it.diagram.label}` : "[SmartArt]"));
    return;
  }
  const asset = it.asset ? doc.assets[it.asset] : undefined;
  if (asset && !asset.data) {
    if (asset.lazy && typeof host.assets.load === "function") {
      const lazyRef = asset.lazy;
      setChildren(wrap, makePlaceholder(it.label ?? "[图片加载中…]"));
      host.assets
        .load(lazyRef)
        .then(bytes => {
          if (host.signal.aborted) return;
          asset.data = bytes;
          if (!asset.mime) asset.mime = lazyRef.mime ?? "";
          clearChildren(wrap);
          wrap.style.cursor = "";
          renderImageNode(wrap, it, doc, host);
        })
        .catch(() => {
          setChildren(wrap, makePlaceholder("[图片加载失败]"));
        });
      return;
    }
    setChildren(wrap, makePlaceholder("[图片加载失败]"));
    return;
  }
  const data = asset?.data;
  const mime = (asset?.mime ?? "").toLowerCase();
  if (asset && data && (mime === "image/x-emf" || mime === "image/x-wmf")) {
    // EMF/WMF 元文件：core 元文件渲染器栅格化到 canvas
    const cv = renderMetafileAsset(data, it, host);
    if (cv) {
      wrap.appendChild(fitCanvas(cv));
      attachImageZoom(wrap, { data, mime: asset.mime });
    } else {
      setChildren(wrap, makePlaceholder("[图片加载失败]"));
    }
    return;
  }
  if (asset && data && mime === "image/tiff") {
    // TIFF：浏览器不原生支持，解码光栅后画到 canvas
    const cv = renderTiffAsset(data, it);
    if (cv) {
      wrap.appendChild(fitCanvas(cv));
      attachImageZoom(wrap, { data, mime: asset.mime });
    } else {
      setChildren(wrap, makePlaceholder("[图片加载失败]"));
    }
    return;
  }
  const url = asset && data ? host.assets.resolve(data, asset.mime) : null;
  if (url && asset && data) {
    const img = document.createElement("img");
    img.src = url;
    img.alt = it.label ?? "";
    img.draggable = false;
    const detach = attachImageZoom(wrap, { data, mime: asset.mime });
    img.addEventListener("error", () => {
      detach();
      setChildren(wrap, makePlaceholder("[图片加载失败]"));
    });
    wrap.appendChild(img);
  } else if (it.externalSrc) {
    const img = document.createElement("img");
    img.src = it.externalSrc;
    img.alt = it.label ?? "";
    img.draggable = false;
    const externalSrc = it.externalSrc;
    const detach = attachImageZoom(wrap, externalSrc);
    img.addEventListener("error", () => {
      detach();
      setChildren(wrap, makePlaceholder("[外链图片加载失败]"));
      host.warn("word.image", "外链图片加载失败", { src: externalSrc });
    });
    wrap.appendChild(img);
  } else if (it.asset) {
    setChildren(wrap, makePlaceholder("[图片加载失败]"));
  } else {
    setChildren(wrap, makePlaceholder(it.label ?? "[图片暂不支持预览]"));
  }
}

function renderItemsInto(surface: HTMLElement, items: LayoutItem[], doc: DocDocument, host: RenderHost): void {
  for (const it of items) {
    if (it.kind === "rect") {
      appendRect(surface, it);
    } else if (it.kind === "line") {
      appendLine(surface, it);
    } else if (it.kind === "textbox") {
      renderTextBox(surface, it, doc, host);
    } else if (it.kind === "text") {
      const d = document.createElement("div");
      d.className = "openloom-fileviewer-word-text";
      let css =
        `position:absolute;left:${cssPx(it.x)};top:${cssPx(it.y)};height:${cssPx(it.h)};line-height:${cssPx(it.h)};` +
        `font-size:${cssPx(it.sizePx)};font-family:${it.fontFamily};color:${it.color};white-space:pre;`;
      if (it.bold) css += "font-weight:700;";
      if (it.italic) css += "font-style:italic;";
      if (it.scaleX !== undefined && it.scaleX !== 1) {
        css += `transform:scaleX(${it.scaleX});transform-origin:left top;`;
        // 字符间距在 scaleX 变换前生效，需按缩放比例反算，保证视觉间距与排版宽度一致
        if (it.letterSpacingPx) css += `letter-spacing:${cssPx(it.letterSpacingPx / it.scaleX)};`;
      } else if (it.letterSpacingPx) {
        css += `letter-spacing:${cssPx(it.letterSpacingPx)};`;
      }
      const deco: string[] = [];
      if (it.underline) deco.push("underline");
      if (it.strike) deco.push("line-through");
      if (deco.length) css += `text-decoration:${deco.join(" ")};`;
      if (it.highlight) css += `background:${it.highlight};`;
      if (it.z !== undefined) css += `z-index:${it.z};`;
      d.style.cssText = css;

      const linkUrl = it.link ? safeExternalUrl(it.link) : null;
      let inner: HTMLElement;
      if (linkUrl) {
        const a = document.createElement("a");
        a.href = linkUrl;
        a.rel = "noopener noreferrer";
        a.addEventListener("click", e => {
          e.preventDefault();
          e.stopPropagation();
          openExternalLinkConfirm({ url: linkUrl });
        });
        inner = a;
      } else {
        inner = document.createElement("span");
      }
      if (it.baseline === "super" || it.baseline === "sub") {
        inner.style.cssText = `font-size:0.7em;vertical-align:${it.baseline === "super" ? "super" : "sub"};line-height:0;`;
      }
      inner.textContent = it.text;
      d.appendChild(inner);
      surface.appendChild(d);
    } else {
      // image
      const wrap = document.createElement("div");
      wrap.className = "openloom-fileviewer-word-image";
      let css = `left:${cssPx(it.x)};top:${cssPx(it.y)};width:${cssPx(Math.max(1, it.w))};height:${cssPx(Math.max(1, it.h))};`;
      if (it.z !== undefined) css += `z-index:${it.z};`;
      wrap.style.cssText = css;
      renderImageNode(wrap, it, doc, host);
      surface.appendChild(wrap);
    }
  }
}

function renderPageInto(page: PageLayout, surface: HTMLElement, doc: DocDocument, host: RenderHost): void {
  for (const bg of page.bg) appendRect(surface, bg);
  renderItemsInto(surface, page.items, doc, host);
}

export function createWordRenderer(doc: DocDocument, host: RenderHost): Renderer {
  ensureStyle();
  let destroyed = false;
  let layout: WordLayoutResult | null = null;
  let zoomMode: "fit" | number = 1;
  let zoomInitialized = false;
  const pageEls: { wrap: HTMLDivElement; surface: HTMLDivElement; filled: boolean }[] = [];
  const gapEls: { el: HTMLDivElement; hint: HTMLSpanElement }[] = [];
  let hideWhitespace = false;
  const pageLoadings = new Map<number, LoadingIndicator>();
  let currentPageIndex = 0;
  let io: IntersectionObserver | null = null;
  let ro: ResizeObserver | null = null;
  let pinching = false;
  let prewarm: PagePrewarm | null = null;

  const root = document.createElement("div");
  root.className = "openloom-fileviewer-word";

  const toolbar = document.createElement("div");
  toolbar.className = "openloom-fileviewer-word-toolbar";
  const countLabel = document.createElement("span");
  countLabel.className = "openloom-fileviewer-word-count";
  const pageLabel = document.createElement("span");
  pageLabel.className = "openloom-fileviewer-word-page-indicator";
  const gotoInput = document.createElement("input");
  gotoInput.type = "text";
  gotoInput.inputMode = "numeric";
  gotoInput.className = "openloom-fileviewer-word-goto-input";
  gotoInput.placeholder = "页码";
  gotoInput.setAttribute("aria-label", "跳转到页码");
  const gotoBtn = document.createElement("button");
  gotoBtn.type = "button";
  gotoBtn.className = "openloom-fileviewer-word-goto-btn";
  gotoBtn.textContent = "跳转";
  const zoomSelect = document.createElement("select");
  for (const [label, value] of [
    ["适应窗口", "fit"],
    ["75%", "0.75"],
    ["100%", "1"],
    ["125%", "1.25"],
    ["150%", "1.5"]
  ] as const) {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = label;
    zoomSelect.appendChild(opt);
  }
  zoomSelect.value = "1";
  const hint = document.createElement("span");
  hint.className = "openloom-fileviewer-word-hint";
  hint.textContent = "文字可选中复制 · 双击图片放大";
  toolbar.append(countLabel, pageLabel, gotoInput, gotoBtn, zoomSelect, hint);

  const scroll = document.createElement("div");
  scroll.className = "openloom-fileviewer-word-scroll";
  root.append(toolbar, scroll);
  host.container.appendChild(root);
  const pageBadge = createPageBadge(root);

  // 防止 Android Chrome 等浏览器在文档区横向滑动（含放大后滚到边缘继续滑）触发「右滑返回上一页」：
  // 横向主导且已到对应边缘（或无横向滚动空间）时拦截浏览器默认手势，不影响纵向滚动。
  let touchStartX = 0;
  let touchStartY = 0;
  const onTouchStart = (e: TouchEvent): void => {
    if (!e.touches || e.touches.length !== 1) return;
    touchStartX = e.touches[0].clientX;
    touchStartY = e.touches[0].clientY;
  };
  const onTouchMove = (e: TouchEvent): void => {
    if (!e.touches || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - touchStartX;
    const dy = t.clientY - touchStartY;
    if (Math.abs(dx) <= 8 || Math.abs(dx) <= Math.abs(dy) * 1.2) return;
    const maxLeft = scroll.scrollWidth - scroll.clientWidth;
    const atLeftEdge = scroll.scrollLeft <= 0;
    const atRightEdge = scroll.scrollLeft >= maxLeft - 1;
    const overscrolling = (dx > 0 && atLeftEdge) || (dx < 0 && atRightEdge);
    if ((maxLeft <= 1 || overscrolling) && e.cancelable) e.preventDefault();
  };
  scroll.addEventListener("touchstart", onTouchStart, { passive: true });
  scroll.addEventListener("touchmove", onTouchMove, { passive: false });

  const PINCH_MIN_ZOOM = 0.2;
  const PINCH_MAX_ZOOM = 4;

  /** 取锚点附近（或包含锚点）的页面容器，用于捏合缩放时定位锚点所属页面 */
  function pageWrapAt(clientX: number, clientY: number): HTMLElement {
    if (pageEls.length === 0) return scroll;
    let best = pageEls[0].wrap;
    let bestDist = Infinity;
    for (const p of pageEls) {
      const r = p.wrap.getBoundingClientRect();
      if (!(r.width > 0) || !(r.height > 0)) continue;
      const dx = clientX < r.left ? r.left - clientX : clientX > r.right ? clientX - r.right : 0;
      const dy = clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0;
      const d = dx * dx + dy * dy;
      if (d === 0) return p.wrap;
      if (d < bestDist) {
        bestDist = d;
        best = p.wrap;
      }
    }
    return best;
  }

  const detachPinch = attachPinchZoom({
    target: scroll,
    enabled: () => !destroyed && !!layout && layout.pages.length > 0,
    getZoom: () => currentZoom(),
    minZoom: PINCH_MIN_ZOOM,
    maxZoom: PINCH_MAX_ZOOM,
    onStart: () => {
      pinching = true;
      prewarm?.notify();
    },
    onZoom: (next, info) => {
      if (!layout || destroyed) return;
      const wrap = pageWrapAt(info.clientX, info.clientY);
      zoomAroundContent(scroll, wrap, info.clientX, info.clientY, () => {
        zoomInitialized = true;
        zoomMode = Math.min(PINCH_MAX_ZOOM, Math.max(PINCH_MIN_ZOOM, next));
        applyZoom();
        syncZoomSelect(zoomSelect, zoomMode);
      });
    },
    onEnd: () => {
      pinching = false;
      prewarm?.notify();
    }
  });

  const detachWheelZoom = attachCtrlWheelZoom({
    target: scroll,
    enabled: () => !destroyed && !!layout && layout.pages.length > 0,
    getZoom: () => currentZoom(),
    minZoom: PINCH_MIN_ZOOM,
    maxZoom: PINCH_MAX_ZOOM,
    onZoom: info => {
      if (!layout || destroyed) return;
      const wrap = pageWrapAt(info.clientX, info.clientY);
      zoomAroundContent(scroll, wrap, info.clientX, info.clientY, () => {
        zoomInitialized = true;
        zoomMode = info.zoom;
        applyZoom();
        syncZoomSelect(zoomSelect, zoomMode);
      });
    }
  });

  function pageSize(i: number): { w: number; h: number } {
    const p = layout?.pages[i];
    return {
      w: p?.widthPx ?? layout?.pageWidthPx ?? 0,
      h: p?.heightPx ?? layout?.pageHeightPx ?? 0
    };
  }

  /** 页面纵向可见范围：默认整页，隐藏空白时裁到正文区（去掉上/下页边距与页眉页脚） */
  function pageVisibleRange(i: number): { top: number; bottom: number; w: number; h: number } {
    const { w, h } = pageSize(i);
    const page = layout?.pages[i];
    const topRaw = page?.contentTopPx;
    const bottomRaw = page?.contentBottomPx;
    let top = typeof topRaw === "number" && isFinite(topRaw) ? Math.max(0, Math.min(h, topRaw)) : 0;
    let bottom = typeof bottomRaw === "number" && isFinite(bottomRaw) ? Math.max(0, Math.min(h, bottomRaw)) : h;
    if (!(bottom > top)) {
      top = 0;
      bottom = h;
    }
    return { top, bottom, w, h };
  }

  function setWhitespaceHidden(hidden: boolean): void {
    if (hideWhitespace === hidden) return;
    hideWhitespace = hidden;
    if (hidden) scroll.classList.add("openloom-fileviewer-word-hide-gap");
    else scroll.classList.remove("openloom-fileviewer-word-hide-gap");
    for (const g of gapEls) {
      g.el.setAttribute("aria-label", hidden ? "双击显示页间空白" : "双击隐藏页间空白");
      g.hint.textContent = hidden ? "双击显示空白" : "双击隐藏空白";
    }
    applyZoom();
  }

  function currentZoom(): number {
    if (!layout) return 1;
    if (zoomMode !== "fit") return zoomMode;
    const viewport = getScrollContentSize(scroll);
    let maxW = 1;
    let maxH = 1;
    for (let i = 0; i < layout.pages.length; i++) {
      const { w, h } = pageSize(i);
      maxW = Math.max(maxW, w);
      maxH = Math.max(maxH, h);
    }
    const zw = viewport.width > 0 ? viewport.width / maxW : Infinity;
    const zh = viewport.height > 0 ? viewport.height / maxH : Infinity;
    const z = Math.min(zw, zh);
    return isFinite(z) && z > 0 ? Math.min(2, Math.max(0.2, z)) : 1;
  }

  function initDefaultZoom(): void {
    if (zoomInitialized || !layout || layout.pages.length === 0) return;
    let maxW = 0;
    let maxH = 0;
    for (let i = 0; i < layout.pages.length; i++) {
      const { w, h } = pageSize(i);
      maxW = Math.max(maxW, w);
      maxH = Math.max(maxH, h);
    }
    if (!(maxW > 0) || !(maxH > 0)) return;
    const viewport = getScrollContentSize(scroll);
    if (!isMobileViewport() && !(viewport.width > 0 && viewport.height > 0)) return;
    zoomInitialized = true;
    zoomMode = shouldDefaultFit({ width: maxW, height: maxH }, viewport) ? "fit" : 1;
    zoomSelect.value = zoomMode === "fit" ? "fit" : "1";
  }

  function applyZoom(): void {
    if (!layout) return;
    const z = currentZoom();
    pageEls.forEach((p, i) => {
      const { top, bottom, w, h } = pageVisibleRange(i);
      const visibleH = hideWhitespace ? bottom - top : h;
      p.wrap.style.width = cssPx(w * z);
      p.wrap.style.height = cssPx(visibleH * z);
      p.surface.style.width = cssPx(w);
      p.surface.style.height = cssPx(h);
      p.surface.style.transform =
        hideWhitespace && top > 0 ? `translateY(${cssPx(-top * z)}) scale(${z})` : `scale(${z})`;
    });
  }

  function fillPage(index: number): void {
    const p = pageEls[index];
    if (!p || p.filled || !layout) return;
    const page = layout.pages[index];
    if (!page) return;
    p.filled = true;
    clearPageLoading(index);
    p.surface.classList.add("openloom-fileviewer-word-page-filled");
    renderPageInto(page, p.surface, doc, host);
  }

  function showPageLoading(index: number): void {
    if (pageLoadings.has(index)) return;
    const p = pageEls[index];
    if (!p || p.filled) return;
    const indicator = createLoadingIndicator({ variant: "page", label: "正在渲染页面…" });
    p.wrap.appendChild(indicator.element);
    pageLoadings.set(index, indicator);
  }

  function clearPageLoading(index: number): void {
    const indicator = pageLoadings.get(index);
    if (!indicator) return;
    indicator.destroy();
    pageLoadings.delete(index);
  }

  function clearAllPageLoadings(): void {
    for (const indicator of pageLoadings.values()) indicator.destroy();
    pageLoadings.clear();
  }

  function schedulePageFill(index: number): void {
    if (typeof requestAnimationFrame !== "function") {
      fillPage(index);
      return;
    }
    // 先让加载占位绘制一帧再填充；页面渲染耗时长时用户能看到加载提示
    requestAnimationFrame(() => {
      if (destroyed) return;
      requestAnimationFrame(() => {
        if (!destroyed) fillPage(index);
      });
    });
  }

  function updateToolbar(): void {
    const total = layout?.pages.length ?? 0;
    countLabel.textContent = `共 ${total} 页`;
    pageLabel.textContent = total > 0 ? `第 ${Math.min(total, currentPageIndex + 1)} / ${total} 页` : "无页面";
    pageBadge.update(currentPageIndex, total);
    const canJump = total > 1;
    gotoInput.disabled = !canJump;
    gotoBtn.disabled = !canJump;
  }

  function updateCurrentPageFromScroll(): void {
    if (!layout || pageEls.length === 0) return;
    let hasGeometry = false;
    for (const p of pageEls) {
      if (p.wrap.offsetTop !== 0 || p.wrap.offsetHeight !== 0) {
        hasGeometry = true;
        break;
      }
    }
    if (!hasGeometry) return;
    const probe = scroll.scrollTop + Math.max(1, scroll.clientHeight * 0.35);
    let idx = 0;
    for (let i = 0; i < pageEls.length; i++) {
      if (pageEls[i].wrap.offsetTop <= probe) idx = i;
      else break;
    }
    if (idx !== currentPageIndex) {
      currentPageIndex = idx;
      updateToolbar();
    }
    prewarm?.notify();
  }

  function goToPage(index: number): void {
    const total = layout?.pages.length ?? 0;
    if (total === 0) return;
    const next = Math.max(0, Math.min(total - 1, Math.trunc(index)));
    currentPageIndex = next;
    updateToolbar();
    const wrap = pageEls[next]?.wrap;
    if (wrap) {
      const paddingTop =
        typeof getComputedStyle === "function" ? parseFloat(getComputedStyle(scroll).paddingTop) || 0 : 0;
      scroll.scrollTop = Math.max(0, wrap.offsetTop - paddingTop);
    }
    prewarm?.notify();
  }

  function commitGoto(): void {
    const raw = gotoInput.value.trim();
    const total = layout?.pages.length ?? 0;
    if (!raw || total === 0) return;
    const n = Number(raw);
    if (!isFinite(n)) {
      gotoInput.value = "";
      return;
    }
    goToPage(Math.round(n) - 1);
    gotoInput.value = "";
  }

  gotoInput.addEventListener("keydown", e => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitGoto();
    }
  });
  gotoBtn.addEventListener("click", commitGoto);
  scroll.addEventListener("scroll", updateCurrentPageFromScroll, { passive: true });

  function createGap(): { el: HTMLDivElement; hint: HTMLSpanElement } {
    const el = document.createElement("div");
    el.className = "openloom-fileviewer-word-gap";
    el.setAttribute("role", "button");
    el.setAttribute("tabindex", "0");
    el.setAttribute("aria-label", "双击隐藏页间空白");
    const hint = document.createElement("span");
    hint.className = "openloom-fileviewer-word-gap-hint";
    hint.textContent = "双击隐藏空白";
    el.appendChild(hint);
    el.addEventListener("dblclick", () => setWhitespaceHidden(!hideWhitespace));
    el.addEventListener("keydown", e => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        setWhitespaceHidden(!hideWhitespace);
      }
    });
    return { el, hint };
  }

  function build(): void {
    if (!layout || destroyed) return;
    if (prewarm) {
      prewarm.destroy();
      prewarm = null;
    }
    if (io) {
      io.disconnect();
      io = null;
    }
    clearAllPageLoadings();
    clearChildren(scroll);
    pageEls.length = 0;
    gapEls.length = 0;
    hideWhitespace = false;
    scroll.classList.remove("openloom-fileviewer-word-hide-gap");
    currentPageIndex = 0;
    updateToolbar();

    const supportsIO = typeof IntersectionObserver !== "undefined";
    if (supportsIO) {
      io = new IntersectionObserver(
        entries => {
          if (destroyed) return;
          for (const e of entries) {
            if (!e.isIntersecting) continue;
            const idx = Number((e.target as HTMLElement).dataset.page ?? "-1");
            const p = pageEls[idx];
            if (!p) continue;
            io?.unobserve(e.target);
            if (p.filled) continue;
            // 仅对进入视口（含预取范围）的页面显示加载占位并按帧填充
            showPageLoading(idx);
            schedulePageFill(idx);
          }
          prewarm?.notify();
        },
        { root: scroll, rootMargin: "600px 0px 600px 0px" }
      );
    }

    const pages = layout.pages;
    pages.forEach((_, i) => {
      const wrap = document.createElement("div");
      wrap.className = "openloom-fileviewer-word-page-wrap";
      wrap.dataset.page = String(i);
      const surface = document.createElement("div");
      surface.className = "openloom-fileviewer-word-page";
      wrap.appendChild(surface);
      scroll.appendChild(wrap);
      pageEls.push({ wrap, surface, filled: false });
      if (i < pages.length - 1) {
        const gap = createGap();
        scroll.appendChild(gap.el);
        gapEls.push(gap);
      }
      if (supportsIO && io) io.observe(wrap);
      else fillPage(i);
    });
    initDefaultZoom();
    applyZoom();
    // 首屏页面在 IO 回调前先填上（避免一帧空白）
    fillPage(0);
    if (supportsIO) {
      prewarm = createPagePrewarm({
        scroll,
        count: () => pageEls.length,
        elementAt: i => pageEls[i]?.wrap,
        isFilled: i => !!pageEls[i]?.filled,
        render: i => fillPage(i),
        paused: () => pinching
      });
      prewarm.notify();
    }
  }

  zoomSelect.addEventListener("change", () => {
    const v = zoomSelect.value;
    if (v !== "fit" && !isFinite(parseFloat(v))) {
      syncZoomSelect(zoomSelect, zoomMode);
      return;
    }
    zoomInitialized = true;
    zoomMode = v === "fit" ? "fit" : parseFloat(v);
    applyZoom();
    syncZoomSelect(zoomSelect, zoomMode);
  });

  const onResize = (): void => {
    if (!zoomInitialized) initDefaultZoom();
    if (zoomMode === "fit") applyZoom();
  };
  if (typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(onResize);
    ro.observe(scroll);
  } else if (typeof window !== "undefined") {
    window.addEventListener("resize", onResize);
  }

  return {
    render() {
      if (destroyed) return;
      if (!layout) layout = layoutDocument(doc);
      build();
    },
    resize() {
      if (!zoomInitialized) initDefaultZoom();
      applyZoom();
    },
    destroy() {
      destroyed = true;
      clearAllPageLoadings();
      if (prewarm) {
        prewarm.destroy();
        prewarm = null;
      }
      if (io) {
        io.disconnect();
        io = null;
      }
      if (ro) {
        ro.disconnect();
        ro = null;
      }
      if (typeof window !== "undefined") window.removeEventListener("resize", onResize);
      scroll.removeEventListener("touchstart", onTouchStart);
      scroll.removeEventListener("touchmove", onTouchMove);
      detachPinch();
      detachWheelZoom();
      scroll.removeEventListener("scroll", updateCurrentPageFromScroll);
      pageBadge.destroy();
      root.remove();
    }
  };
}
