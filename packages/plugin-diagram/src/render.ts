import {
  createScaledCanvas,
  type RenderHost,
  type Renderer
} from "@open-loom.com/fileviewer-core";
import type { DiagramDoc, DiagramItem, DiagramPage, LineItem, RectItem, TextItem } from "./model";

const STYLE_ID = "openloom-fileviewer-diagram-style";
const PADDING = 40;
const MAX_EDGE = 8192;
const MAX_PIXELS = 32_000_000;
const ZOOM_MIN = 0.1;
const ZOOM_MAX = 8;
const ZOOM_STEP = 1.25;
const RECT_FONT = 13;
const RECT_MAX_LINES = 2;
const TEXT_DEFAULT_SIZE = 16;
const MAX_TEXT_LINES = 30;
const FONT_STACK = `"Segoe UI", "Microsoft YaHei", system-ui, sans-serif`;
const DEFAULT_LINE_COLOR = "#475569";
const DEFAULT_RECT_FILL = "#ffffff";
const DEFAULT_RECT_STROKE = "#334155";
const DEFAULT_TEXT_COLOR = "#1f2937";
const EMPTY_TEXT = "该页面没有可显示的内容";

function clearChildren(target: Element): void {
  while (target.firstChild) target.removeChild(target.firstChild);
}

function ensureStyle(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.openloom-fileviewer-diagram { position:relative; display:flex; flex-direction:column; width:100%; height:100%; min-height:0; background:#eef1f5; color:#1c2430; font-family:${FONT_STACK}; font-size:13px; line-height:1.4; box-sizing:border-box; overflow:hidden; }
.openloom-fileviewer-diagram-toolbar { flex:0 0 auto; display:flex; align-items:center; flex-wrap:wrap; gap:8px; padding:8px 12px; background:#fff; border-bottom:1px solid #dfe3ea; box-sizing:border-box; }
.openloom-fileviewer-diagram-format { display:inline-block; padding:2px 8px; border-radius:4px; background:#e8f0ff; color:#1a4fbf; font-size:11px; font-weight:600; letter-spacing:0.04em; white-space:nowrap; }
.openloom-fileviewer-diagram-page-name { font-weight:600; color:#1c2430; max-width:220px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.openloom-fileviewer-diagram-select { height:30px; max-width:220px; padding:0 8px; border:1px solid #d0d5dd; border-radius:6px; background:#fff; color:#1c2430; font-size:13px; box-sizing:border-box; }
.openloom-fileviewer-diagram-select:focus { outline:none; border-color:#1a6dff; box-shadow:0 0 0 2px rgba(26,109,255,0.15); }
.openloom-fileviewer-diagram-zoom-controls { display:flex; align-items:center; gap:4px; margin-left:auto; flex-wrap:wrap; }
.openloom-fileviewer-diagram-btn { height:30px; padding:0 10px; border:1px solid #d0d5dd; border-radius:6px; background:#fff; color:#1c2430; font-size:12px; font-family:inherit; cursor:pointer; box-sizing:border-box; white-space:nowrap; }
.openloom-fileviewer-diagram-btn:hover { background:#f2f4f7; }
.openloom-fileviewer-diagram-btn:active { background:#e4e7ec; }
.openloom-fileviewer-diagram-zoom { min-width:44px; text-align:center; color:#475467; font-size:12px; font-variant-numeric:tabular-nums; }
.openloom-fileviewer-diagram-scroll { flex:1 1 auto; min-height:0; overflow:auto; padding:16px; box-sizing:border-box; -webkit-overflow-scrolling:touch; overscroll-behavior:none; }
.openloom-fileviewer-diagram-stage { display:inline-block; vertical-align:top; }
.openloom-fileviewer-diagram-stage canvas { box-shadow:0 1px 3px rgba(16,24,40,0.12); }
.openloom-fileviewer-diagram-empty { display:flex; align-items:center; justify-content:center; width:100%; min-height:160px; color:#98a2b3; font-size:13px; box-sizing:border-box; }
@media (max-width: 640px) {
  .openloom-fileviewer-diagram-toolbar { padding:6px 8px; gap:6px; }
  .openloom-fileviewer-diagram-page-name { max-width:140px; }
  .openloom-fileviewer-diagram-select { height:34px; flex:1 1 120px; max-width:none; }
  .openloom-fileviewer-diagram-zoom-controls { margin-left:0; width:100%; }
  .openloom-fileviewer-diagram-btn { height:34px; }
  .openloom-fileviewer-diagram-scroll { padding:8px; }
}
@media (pointer: coarse) {
  .openloom-fileviewer-diagram-btn { min-height:40px; }
  .openloom-fileviewer-diagram-select { min-height:40px; }
}
`;
  document.head.appendChild(style);
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === "number" && isFinite(v) ? v : fallback;
}

function clampZoom(z: number): number {
  if (!isFinite(z) || z <= 0) return 1;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
}

/** 文本宽度测量：优先 measureText，失败时按字符数估算 */
function measureWidth(ctx: CanvasRenderingContext2D, text: string): number {
  try {
    const m = ctx.measureText(text);
    if (m && typeof m.width === "number" && isFinite(m.width)) return m.width;
  } catch {
    /* ignore */
  }
  return text.length * 7;
}

/** 按宽度换行并限制最大行数，超出时在末行追加省略号 */
function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const paragraphs = text.replace(/\r\n?/g, "\n").split("\n");
  const lines: string[] = [];
  let overflow = false;
  for (let p = 0; p < paragraphs.length; p++) {
    if (lines.length >= maxLines) {
      overflow = true;
      break;
    }
    const para = paragraphs[p];
    if (para === "") {
      lines.push("");
      continue;
    }
    const chars = Array.from(para);
    let current = "";
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      const candidate = current + ch;
      if (current !== "" && measureWidth(ctx, candidate) > maxWidth) {
        lines.push(current);
        if (lines.length >= maxLines) {
          overflow = true;
          break;
        }
        current = ch;
      } else {
        current = candidate;
      }
    }
    if (overflow) break;
    if (current !== "") lines.push(current);
  }
  const result = lines.slice(0, maxLines);
  if (overflow && result.length > 0) {
    result[result.length - 1] = result[result.length - 1] + "…";
  }
  return result;
}

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color: string
): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (len < 0.0001) return;
  const angle = Math.atan2(dy, dx);
  const headLen = Math.min(12, Math.max(6, len * 0.25));
  const halfWidth = headLen * 0.45;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const bx = x2 - headLen * cos;
  const by = y2 - headLen * sin;
  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(bx + halfWidth * sin, by - halfWidth * cos);
  ctx.lineTo(bx - halfWidth * sin, by + halfWidth * cos);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function drawLineItem(ctx: CanvasRenderingContext2D, item: LineItem): void {
  const pts = Array.isArray(item.points) ? item.points : [];
  if (pts.length < 4) return;
  const color = item.color || DEFAULT_LINE_COLOR;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  let started = false;
  let lastX = 0;
  let lastY = 0;
  let prevX = 0;
  let prevY = 0;
  let count = 0;
  for (let i = 0; i + 1 < pts.length; i += 2) {
    const x = finiteOr(pts[i], 0);
    const y = finiteOr(pts[i + 1], 0);
    prevX = lastX;
    prevY = lastY;
    lastX = x;
    lastY = y;
    if (!started) {
      ctx.moveTo(x, y);
      started = true;
    } else {
      ctx.lineTo(x, y);
    }
    count++;
  }
  if (!started) return;
  ctx.stroke();
  if (item.arrow && count >= 2) {
    drawArrowHead(ctx, prevX, prevY, lastX, lastY, color);
  }
}

function drawRectItem(ctx: CanvasRenderingContext2D, item: RectItem): void {
  const x = finiteOr(item.x, 0);
  const y = finiteOr(item.y, 0);
  const w = finiteOr(item.w, 0);
  const h = finiteOr(item.h, 0);
  if (w <= 0 || h <= 0) return;
  ctx.fillStyle = item.fill || DEFAULT_RECT_FILL;
  ctx.strokeStyle = item.stroke || DEFAULT_RECT_STROKE;
  ctx.lineWidth = 1.2;
  ctx.fillRect(x, y, w, h);
  ctx.strokeRect(x, y, w, h);
  const text = typeof item.text === "string" ? item.text : "";
  if (!text || w < 24 || h < RECT_FONT + 4) return;
  const fontSize = RECT_FONT;
  ctx.font = `${fontSize}px ${FONT_STACK}`;
  ctx.fillStyle = DEFAULT_TEXT_COLOR;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const maxWidth = Math.max(16, w - 16);
  const lines = wrapCanvasText(ctx, text, maxWidth, RECT_MAX_LINES);
  if (lines.length === 0) return;
  const lineHeight = fontSize * 1.3;
  const totalH = lines.length * lineHeight;
  const startY = y + h / 2 - totalH / 2 + lineHeight / 2;
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i], x + w / 2, startY + i * lineHeight);
  }
}

function drawTextItem(ctx: CanvasRenderingContext2D, item: TextItem): void {
  const text = typeof item.text === "string" ? item.text : "";
  if (!text) return;
  const x = finiteOr(item.x, 0);
  const y = finiteOr(item.y, 0);
  const size = finiteOr(item.size, TEXT_DEFAULT_SIZE) > 0 ? finiteOr(item.size, TEXT_DEFAULT_SIZE) : TEXT_DEFAULT_SIZE;
  ctx.font = `${size}px ${FONT_STACK}`;
  ctx.fillStyle = item.color || DEFAULT_TEXT_COLOR;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const maxLines = Math.min(lines.length, MAX_TEXT_LINES);
  const lineHeight = size * 1.35;
  for (let i = 0; i < maxLines; i++) {
    ctx.fillText(lines[i], x, y + i * lineHeight);
  }
}

interface PageMetrics {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  /** 降级缩放后的逻辑画布尺寸（zoom = 1 时） */
  baseW: number;
  baseH: number;
  /** 内容坐标 → 逻辑画布的降级比例 */
  degrade: number;
}

export function createDiagramRenderer(doc: DiagramDoc, host: RenderHost): Renderer {
  ensureStyle();
  let destroyed = host.signal.aborted;
  let cleaned = false;
  let renderWarned = false;

  const pages: DiagramPage[] =
    Array.isArray(doc.pages) && doc.pages.length > 0
      ? doc.pages
      : [{ name: "第 1 页", items: [] }];
  let currentPage = 0;
  let zoom = 1;

  const root = document.createElement("div");
  root.className = "openloom-fileviewer-diagram";

  // —— 工具栏 ——
  const toolbar = document.createElement("div");
  toolbar.className = "openloom-fileviewer-diagram-toolbar";

  const formatBadge = document.createElement("span");
  formatBadge.className = "openloom-fileviewer-diagram-format";
  formatBadge.textContent = String(doc.format || "").toUpperCase();
  toolbar.appendChild(formatBadge);

  let pageSelect: HTMLSelectElement | null = null;
  if (pages.length > 1) {
    const select = document.createElement("select");
    select.className = "openloom-fileviewer-diagram-select";
    select.setAttribute("aria-label", "选择页面");
    for (let i = 0; i < pages.length; i++) {
      const option = document.createElement("option");
      option.value = String(i);
      option.textContent = pages[i].name || `第 ${i + 1} 页`;
      select.appendChild(option);
    }
    select.value = "0";
    pageSelect = select;
    toolbar.appendChild(select);
  } else {
    const pageName = document.createElement("span");
    pageName.className = "openloom-fileviewer-diagram-page-name";
    pageName.textContent = pages[0].name || "第 1 页";
    toolbar.appendChild(pageName);
  }

  const zoomControls = document.createElement("div");
  zoomControls.className = "openloom-fileviewer-diagram-zoom-controls";

  const btnOut = document.createElement("button");
  btnOut.type = "button";
  btnOut.className = "openloom-fileviewer-diagram-btn openloom-fileviewer-diagram-zoom-out";
  btnOut.textContent = "缩小";

  const zoomLabel = document.createElement("span");
  zoomLabel.className = "openloom-fileviewer-diagram-zoom";
  zoomLabel.textContent = "100%";

  const btnIn = document.createElement("button");
  btnIn.type = "button";
  btnIn.className = "openloom-fileviewer-diagram-btn openloom-fileviewer-diagram-zoom-in";
  btnIn.textContent = "放大";

  const btnReset = document.createElement("button");
  btnReset.type = "button";
  btnReset.className = "openloom-fileviewer-diagram-btn openloom-fileviewer-diagram-zoom-reset";
  btnReset.textContent = "100%";

  const btnFit = document.createElement("button");
  btnFit.type = "button";
  btnFit.className = "openloom-fileviewer-diagram-btn openloom-fileviewer-diagram-zoom-fit";
  btnFit.textContent = "适应窗口";

  zoomControls.append(btnOut, zoomLabel, btnIn, btnReset, btnFit);
  toolbar.appendChild(zoomControls);

  // —— 画布区域 ——
  const scroll = document.createElement("div");
  scroll.className = "openloom-fileviewer-diagram-scroll";
  const stage = document.createElement("div");
  stage.className = "openloom-fileviewer-diagram-stage";
  scroll.appendChild(stage);

  root.append(toolbar, scroll);
  host.container.appendChild(root);

  function warnRender(message: string): void {
    if (renderWarned) return;
    renderWarned = true;
    host.warn("diagram.render", message);
  }

  function showPlaceholder(text: string): void {
    clearChildren(stage);
    const empty = document.createElement("div");
    empty.className = "openloom-fileviewer-diagram-empty";
    empty.textContent = text;
    stage.appendChild(empty);
  }

  function updateZoomLabel(): void {
    zoomLabel.textContent = Math.round(zoom * 100) + "%";
  }

  /** 计算包围盒与降级比例；空页返回 null */
  function computeMetrics(items: DiagramItem[]): PageMetrics | null {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const include = (x: number, y: number): void => {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    };
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item) continue;
      if (item.kind === "rect" || item.kind === "text") {
        const x = finiteOr(item.x, 0);
        const y = finiteOr(item.y, 0);
        const w = Math.max(0, finiteOr(item.w, 0));
        const h = Math.max(0, finiteOr(item.h, 0));
        include(x, y);
        include(x + w, y + h);
      } else if (item.kind === "line") {
        const pts = Array.isArray(item.points) ? item.points : [];
        for (let pi = 0; pi + 1 < pts.length; pi += 2) {
          include(finiteOr(pts[pi], 0), finiteOr(pts[pi + 1], 0));
        }
      }
    }
    if (!isFinite(minX) || !isFinite(minY) || !isFinite(maxX) || !isFinite(maxY)) return null;
    const rawW = Math.max(1, maxX - minX) + PADDING * 2;
    const rawH = Math.max(1, maxY - minY) + PADDING * 2;
    let degrade = Math.min(1, MAX_EDGE / Math.max(rawW, rawH), Math.sqrt(MAX_PIXELS / (rawW * rawH)));
    if (!isFinite(degrade) || degrade <= 0) degrade = 1 / Math.max(rawW, rawH, 1);
    if (degrade < 0.999) warnRender("图表尺寸过大，已按比例降级渲染");
    return {
      minX,
      minY,
      maxX,
      maxY,
      baseW: rawW * degrade,
      baseH: rawH * degrade,
      degrade
    };
  }

  function drawPage(): void {
    if (destroyed) return;
    clearChildren(stage);
    const page = pages[currentPage] || { name: "", items: [] };
    const items = Array.isArray(page.items) ? page.items : [];
    const metrics = computeMetrics(items);
    if (!metrics) {
      showPlaceholder(EMPTY_TEXT);
      return;
    }

    const cssW = Math.max(1, metrics.baseW * zoom);
    const cssH = Math.max(1, metrics.baseH * zoom);
    const dpr = typeof window !== "undefined" && window.devicePixelRatio ? window.devicePixelRatio : 1;
    const baseline = Math.min(Math.max(dpr, 1), 2);
    let backing = Math.min(
      baseline,
      MAX_EDGE / Math.max(cssW, cssH),
      Math.sqrt(MAX_PIXELS / (cssW * cssH))
    );
    if (!isFinite(backing) || backing <= 0) backing = 0.01;
    if (backing < baseline - 0.001) warnRender("画布像素尺寸超出限制，已降级缩放");

    let canvas: HTMLCanvasElement;
    let ctx: CanvasRenderingContext2D;
    try {
      const scaled = createScaledCanvas(cssW, cssH, { scale: backing });
      canvas = scaled.canvas;
      ctx = scaled.ctx;
    } catch {
      warnRender("当前环境无法创建画布，图表无法绘制");
      showPlaceholder("当前环境不支持画布绘制");
      return;
    }

    // 白色背景
    ctx.save();
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, cssW, cssH);
    ctx.restore();

    // 内容绘制：坐标系经过降级比例与缩放变换，并平移到包围盒左上角
    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.scale(metrics.degrade * zoom, metrics.degrade * zoom);
    ctx.translate(PADDING - metrics.minX, PADDING - metrics.minY);

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item && item.kind === "line") drawLineItem(ctx, item);
    }
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item && item.kind === "rect") drawRectItem(ctx, item);
    }
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item && item.kind === "text") drawTextItem(ctx, item);
    }
    ctx.restore();

    stage.appendChild(canvas);
  }

  function fitToWindow(): void {
    zoom = 1;
    const page = pages[currentPage] || { name: "", items: [] };
    const items = Array.isArray(page.items) ? page.items : [];
    const metrics = computeMetrics(items);
    if (metrics) {
      const vw = scroll.clientWidth;
      const vh = scroll.clientHeight;
      if (vw > 0 && vh > 0) {
        const z = Math.min((vw - 32) / Math.max(1, metrics.baseW), (vh - 32) / Math.max(1, metrics.baseH));
        if (isFinite(z) && z > 0) zoom = clampZoom(z);
      }
    }
    updateZoomLabel();
    drawPage();
  }

  const listeners: Array<{ el: EventTarget; type: string; fn: EventListener }> = [];
  function addListener(el: EventTarget, type: string, fn: EventListener): void {
    el.addEventListener(type, fn);
    listeners.push({ el, type, fn });
  }

  const onZoomOut: EventListener = (): void => {
    if (destroyed) return;
    zoom = clampZoom(zoom / ZOOM_STEP);
    updateZoomLabel();
    drawPage();
  };
  const onZoomIn: EventListener = (): void => {
    if (destroyed) return;
    zoom = clampZoom(zoom * ZOOM_STEP);
    updateZoomLabel();
    drawPage();
  };
  const onZoomReset: EventListener = (): void => {
    if (destroyed) return;
    zoom = 1;
    updateZoomLabel();
    drawPage();
  };
  const onZoomFit: EventListener = (): void => {
    if (destroyed) return;
    fitToWindow();
  };

  addListener(btnOut, "click", onZoomOut);
  addListener(btnIn, "click", onZoomIn);
  addListener(btnReset, "click", onZoomReset);
  addListener(btnFit, "click", onZoomFit);

  if (pageSelect) {
    const onPageChange: EventListener = (): void => {
      if (destroyed) return;
      const idx = parseInt(pageSelect ? pageSelect.value : "0", 10);
      if (isFinite(idx) && idx >= 0 && idx < pages.length) {
        currentPage = idx;
        drawPage();
      }
    };
    addListener(pageSelect, "change", onPageChange);
  }

  let onHostAbort: () => void = () => {};

  function cleanup(): void {
    if (cleaned) return;
    cleaned = true;
    destroyed = true;
    host.signal.removeEventListener("abort", onHostAbort);
    for (let i = 0; i < listeners.length; i++) {
      const l = listeners[i];
      l.el.removeEventListener(l.type, l.fn);
    }
    listeners.length = 0;
    clearChildren(stage);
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
    cleanup();
  }

  if (!destroyed) drawPage();

  return {
    render(): void {
      if (destroyed) return;
      updateZoomLabel();
      drawPage();
    },
    resize(): void {
      // 画布按缩放倍率固定尺寸，容器变化由滚动条处理，无需重绘
    },
    destroy(): void {
      cleanup();
    }
  };
}
