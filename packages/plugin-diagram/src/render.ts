import {
  attachCtrlWheelZoom,
  attachPinchZoom,
  createPageBadge,
  createPagePrewarm,
  createScaledCanvas,
  zoomAroundContent,
  type PagePrewarm,
  type RenderHost,
  type Renderer
} from "@open-loom.com/fileviewer-core";
import type {
  DiamondItem,
  DiagramDoc,
  DiagramItem,
  DiagramPage,
  EllipseItem,
  LineItem,
  RectItem,
  SymbolItem,
  TextItem
} from "./model";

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
.openloom-fileviewer-diagram-scroll { position:relative; flex:1 1 auto; min-height:0; overflow:auto; padding:16px; box-sizing:border-box; -webkit-overflow-scrolling:touch; overscroll-behavior:contain; touch-action:pan-x pan-y; }
.openloom-fileviewer-diagram-stage { display:block; margin:0 auto 16px; }
.openloom-fileviewer-diagram-stage:last-child { margin-bottom:0; }
.openloom-fileviewer-diagram-stage canvas { display:block; margin:0 auto; box-shadow:0 1px 3px rgba(16,24,40,0.12); }
.openloom-fileviewer-diagram-empty { display:flex; align-items:center; justify-content:center; width:100%; min-height:160px; color:#98a2b3; font-size:13px; box-sizing:border-box; }
@media (max-width: 640px) {
  .openloom-fileviewer-diagram-toolbar { padding:6px 8px; gap:6px; }
  .openloom-fileviewer-diagram-page-name { max-width:140px; }
  .openloom-fileviewer-diagram-select { height:30px; flex:1 1 120px; max-width:none; }
  .openloom-fileviewer-diagram-zoom-controls { margin-left:0; width:100%; }
  .openloom-fileviewer-diagram-btn { height:30px; }
  .openloom-fileviewer-diagram-scroll { padding:8px; }
  .openloom-fileviewer-diagram-stage { margin-bottom:8px; }
}
@media (pointer: coarse) {
  .openloom-fileviewer-diagram-btn { min-height:32px; }
  .openloom-fileviewer-diagram-select { min-height:32px; }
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

/** 线形（open）箭头：两条不闭合的翅膀线 */
function drawOpenArrowHead(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color: string,
  lineWidth: number
): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (len < 0.0001) return;
  const angle = Math.atan2(dy, dx);
  const headLen = Math.min(11, Math.max(7, len * 0.25));
  const halfAngle = Math.PI / 6;
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(x2 - headLen * Math.cos(angle - halfAngle), y2 - headLen * Math.sin(angle - halfAngle));
  ctx.lineTo(x2, y2);
  ctx.lineTo(x2 - headLen * Math.cos(angle + halfAngle), y2 - headLen * Math.sin(angle + halfAngle));
  ctx.stroke();
}

function drawLineItem(ctx: CanvasRenderingContext2D, item: LineItem): void {
  const pts = Array.isArray(item.points) ? item.points : [];
  if (pts.length < 4) return;
  const color = item.color || DEFAULT_LINE_COLOR;
  const lineWidth = finiteOr(item.width, 1.5);
  const width = lineWidth > 0 ? lineWidth : 1.5;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = width;
  ctx.setLineDash(item.dash ? [6, 4] : []);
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
  if (!started) {
    ctx.restore();
    return;
  }
  ctx.stroke();
  if (item.arrow && count >= 2) {
    if (item.arrowStyle === "open") {
      drawOpenArrowHead(ctx, prevX, prevY, lastX, lastY, color, width);
    } else {
      drawArrowHead(ctx, prevX, prevY, lastX, lastY, color);
    }
  }
  ctx.restore();
}

function traceRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  if (rr <= 0.01) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

function drawRectItem(ctx: CanvasRenderingContext2D, item: RectItem): void {
  const x = finiteOr(item.x, 0);
  const y = finiteOr(item.y, 0);
  const w = finiteOr(item.w, 0);
  const h = finiteOr(item.h, 0);
  if (w <= 0 || h <= 0) return;
  const strokeWidth = finiteOr(item.strokeWidth, 1.2);
  ctx.save();
  ctx.fillStyle = item.fill || DEFAULT_RECT_FILL;
  ctx.strokeStyle = item.stroke || DEFAULT_RECT_STROKE;
  ctx.lineWidth = strokeWidth > 0 ? strokeWidth : 1.2;
  ctx.setLineDash(item.dash ? [6, 4] : []);
  traceRoundRect(ctx, x, y, w, h, finiteOr(item.rx, 0));
  if (!item.noFill) ctx.fill();
  ctx.stroke();
  ctx.restore();
  const text = typeof item.text === "string" ? item.text : "";
  if (!text || w < 24 || h < RECT_FONT + 4) return;
  const fontSize = RECT_FONT;
  ctx.save();
  ctx.font = `${fontSize}px ${FONT_STACK}`;
  ctx.fillStyle = DEFAULT_TEXT_COLOR;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const maxWidth = Math.max(16, w - 16);
  const lines = wrapCanvasText(ctx, text, maxWidth, RECT_MAX_LINES);
  if (lines.length > 0) {
    const lineHeight = fontSize * 1.3;
    const totalH = lines.length * lineHeight;
    const startY = y + h / 2 - totalH / 2 + lineHeight / 2;
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], x + w / 2, startY + i * lineHeight);
    }
  }
  ctx.restore();
}

function drawEllipseItem(ctx: CanvasRenderingContext2D, item: EllipseItem): void {
  const x = finiteOr(item.x, 0);
  const y = finiteOr(item.y, 0);
  const w = finiteOr(item.w, 0);
  const h = finiteOr(item.h, 0);
  if (w <= 0 || h <= 0) return;
  const strokeWidth = finiteOr(item.strokeWidth, 1.2);
  ctx.save();
  ctx.fillStyle = item.fill || DEFAULT_RECT_FILL;
  ctx.strokeStyle = item.stroke || DEFAULT_RECT_STROKE;
  ctx.lineWidth = strokeWidth > 0 ? strokeWidth : 1.2;
  ctx.setLineDash(item.dash ? [5, 4] : []);
  ctx.beginPath();
  ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawDiamondItem(ctx: CanvasRenderingContext2D, item: DiamondItem): void {
  const x = finiteOr(item.x, 0);
  const y = finiteOr(item.y, 0);
  const w = finiteOr(item.w, 0);
  const h = finiteOr(item.h, 0);
  if (w <= 0 || h <= 0) return;
  const strokeWidth = finiteOr(item.strokeWidth, 1.2);
  ctx.save();
  ctx.fillStyle = item.fill || DEFAULT_RECT_FILL;
  ctx.strokeStyle = item.stroke || DEFAULT_RECT_STROKE;
  ctx.lineWidth = strokeWidth > 0 ? strokeWidth : 1.2;
  ctx.setLineDash(item.dash ? [6, 4] : []);
  ctx.beginPath();
  ctx.moveTo(x + w / 2, y);
  ctx.lineTo(x + w, y + h / 2);
  ctx.lineTo(x + w / 2, y + h);
  ctx.lineTo(x, y + h / 2);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/** 绘制 BPMN 等流程图的图形标记（以 cx,cy 为中心、size 为外接框边长） */
function drawSymbolItem(ctx: CanvasRenderingContext2D, item: SymbolItem): void {
  const s = Math.max(4, finiteOr(item.size, 16));
  const cx = finiteOr(item.cx, 0);
  const cy = finiteOr(item.cy, 0);
  const color = item.color || DEFAULT_RECT_STROKE;
  const r = s / 2;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = Math.max(1.2, s * 0.09);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.setLineDash([]);
  switch (item.symbol) {
    case "timer":
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.92, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, -r * 0.55);
      ctx.moveTo(0, 0);
      ctx.lineTo(r * 0.4, 0);
      ctx.stroke();
      break;
    case "message": {
      const w = s;
      const h = s * 0.68;
      ctx.beginPath();
      ctx.rect(-w / 2, -h / 2, w, h);
      ctx.moveTo(-w / 2, -h / 2);
      ctx.lineTo(0, h * 0.08);
      ctx.lineTo(w / 2, -h / 2);
      ctx.stroke();
      break;
    }
    case "signal":
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.9);
      ctx.lineTo(r, r * 0.75);
      ctx.lineTo(-r, r * 0.75);
      ctx.closePath();
      ctx.stroke();
      break;
    case "error":
      ctx.beginPath();
      ctx.moveTo(r * 0.2, -r);
      ctx.lineTo(-r * 0.45, r * 0.1);
      ctx.lineTo(0, r * 0.1);
      ctx.lineTo(-r * 0.2, r);
      ctx.lineTo(r * 0.45, -r * 0.1);
      ctx.lineTo(0, -r * 0.1);
      ctx.closePath();
      ctx.fill();
      break;
    case "terminate":
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.8, 0, Math.PI * 2);
      ctx.fill();
      break;
    case "compensation":
      ctx.beginPath();
      ctx.moveTo(-r * 0.9, 0);
      ctx.lineTo(-r * 0.15, -r * 0.6);
      ctx.lineTo(-r * 0.15, r * 0.6);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(r * 0.05, 0);
      ctx.lineTo(r * 0.8, -r * 0.6);
      ctx.lineTo(r * 0.8, r * 0.6);
      ctx.closePath();
      ctx.fill();
      break;
    case "conditional": {
      const w = s;
      const h = s * 0.72;
      ctx.beginPath();
      ctx.moveTo(-w / 2, -h / 2);
      ctx.lineTo(w / 2, -h / 2);
      ctx.lineTo(w / 2, h / 2);
      ctx.quadraticCurveTo(w * 0.15, h / 2 - h * 0.4, 0, h / 2);
      ctx.quadraticCurveTo(-w * 0.15, h / 2 + h * 0.4, -w / 2, h / 2);
      ctx.closePath();
      ctx.stroke();
      break;
    }
    case "link":
      ctx.beginPath();
      ctx.moveTo(-r, 0);
      ctx.lineTo(r * 0.9, 0);
      ctx.moveTo(r * 0.3, -r * 0.55);
      ctx.lineTo(r * 0.9, 0);
      ctx.lineTo(r * 0.3, r * 0.55);
      ctx.stroke();
      break;
    case "escalation":
      ctx.beginPath();
      ctx.moveTo(0, -r);
      ctx.lineTo(r * 0.9, r * 0.75);
      ctx.lineTo(-r * 0.9, r * 0.75);
      ctx.closePath();
      ctx.fill();
      break;
    case "cancel":
      ctx.beginPath();
      ctx.moveTo(-r * 0.65, -r * 0.65);
      ctx.lineTo(r * 0.65, r * 0.65);
      ctx.moveTo(r * 0.65, -r * 0.65);
      ctx.lineTo(-r * 0.65, r * 0.65);
      ctx.stroke();
      break;
    case "parallel":
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.8);
      ctx.lineTo(0, r * 0.8);
      ctx.moveTo(-r * 0.8, 0);
      ctx.lineTo(r * 0.8, 0);
      ctx.stroke();
      break;
    case "exclusive":
      ctx.beginPath();
      ctx.moveTo(-r * 0.6, -r * 0.6);
      ctx.lineTo(r * 0.6, r * 0.6);
      ctx.moveTo(r * 0.6, -r * 0.6);
      ctx.lineTo(-r * 0.6, r * 0.6);
      ctx.stroke();
      break;
    case "inclusive":
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.82, 0, Math.PI * 2);
      ctx.stroke();
      break;
    case "eventBased":
      ctx.beginPath();
      ctx.moveTo(0, -r);
      ctx.lineTo(r, 0);
      ctx.lineTo(0, r);
      ctx.lineTo(-r, 0);
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.4, 0, Math.PI * 2);
      ctx.stroke();
      break;
    case "complex":
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        const a = (Math.PI * i) / 4;
        const dx = Math.cos(a) * r * 0.9;
        const dy = Math.sin(a) * r * 0.9;
        ctx.moveTo(-dx, -dy);
        ctx.lineTo(dx, dy);
      }
      ctx.stroke();
      break;
    case "user":
      ctx.beginPath();
      ctx.arc(0, -r * 0.38, r * 0.3, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-r * 0.68, r * 0.72);
      ctx.quadraticCurveTo(-r * 0.68, r * 0.08, 0, r * 0.08);
      ctx.quadraticCurveTo(r * 0.68, r * 0.08, r * 0.68, r * 0.72);
      ctx.stroke();
      break;
    case "service":
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (Math.PI * i) / 4;
        ctx.moveTo(Math.cos(a) * r * 0.62, Math.sin(a) * r * 0.62);
        ctx.lineTo(Math.cos(a) * r * 0.95, Math.sin(a) * r * 0.95);
      }
      ctx.stroke();
      break;
    case "script": {
      const w = s * 0.8;
      const h = s;
      ctx.beginPath();
      ctx.rect(-w / 2, -h / 2, w, h);
      ctx.moveTo(-w * 0.28, -h * 0.15);
      ctx.lineTo(w * 0.28, -h * 0.15);
      ctx.moveTo(-w * 0.28, h * 0.18);
      ctx.lineTo(w * 0.28, h * 0.18);
      ctx.stroke();
      break;
    }
    case "send": {
      const w = s;
      const h = s * 0.68;
      ctx.beginPath();
      ctx.rect(-w / 2, -h / 2, w, h);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-w / 2, -h / 2);
      ctx.lineTo(0, h * 0.08);
      ctx.lineTo(w / 2, -h / 2);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case "receive": {
      const w = s;
      const h = s * 0.68;
      ctx.beginPath();
      ctx.rect(-w / 2, -h / 2, w, h);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(w * 0.22, 0);
      ctx.lineTo(-w * 0.16, 0);
      ctx.moveTo(-w * 0.02, -h * 0.22);
      ctx.lineTo(-w * 0.18, 0);
      ctx.lineTo(-w * 0.02, h * 0.22);
      ctx.stroke();
      break;
    }
    case "manual":
      ctx.beginPath();
      ctx.moveTo(-r * 0.6, r * 0.8);
      ctx.lineTo(-r * 0.6, -r * 0.1);
      ctx.quadraticCurveTo(-r * 0.6, -r * 0.6, -r * 0.15, -r * 0.6);
      ctx.lineTo(r * 0.15, -r * 0.6);
      ctx.quadraticCurveTo(r * 0.6, -r * 0.6, r * 0.6, r * 0.8);
      ctx.stroke();
      break;
    case "businessRule": {
      const w = s;
      const h = s * 0.8;
      ctx.beginPath();
      ctx.rect(-w / 2, -h / 2, w, h);
      ctx.moveTo(-w / 2, -h / 6);
      ctx.lineTo(w / 2, -h / 6);
      ctx.moveTo(-w / 2, h / 6);
      ctx.lineTo(w / 2, h / 6);
      ctx.moveTo(-w / 6, -h / 2);
      ctx.lineTo(-w / 6, h / 2);
      ctx.moveTo(w / 6, -h / 2);
      ctx.lineTo(w / 6, h / 2);
      ctx.stroke();
      break;
    }
    case "subProcess": {
      const w = s * 1.1;
      const h = s * 0.75;
      ctx.beginPath();
      ctx.rect(-w / 2, -h / 2, w, h);
      ctx.moveTo(0, -h * 0.22);
      ctx.lineTo(0, h * 0.22);
      ctx.moveTo(-w * 0.25, 0);
      ctx.lineTo(w * 0.25, 0);
      ctx.stroke();
      break;
    }
    default:
      break;
  }
  ctx.restore();
}

function drawTextItem(ctx: CanvasRenderingContext2D, item: TextItem): void {
  const text = typeof item.text === "string" ? item.text : "";
  if (!text) return;
  const x = finiteOr(item.x, 0);
  const y = finiteOr(item.y, 0);
  const w = Math.max(0, finiteOr(item.w, 0));
  const h = Math.max(0, finiteOr(item.h, 0));
  const rawSize = finiteOr(item.size, TEXT_DEFAULT_SIZE);
  const size = rawSize > 0 ? rawSize : TEXT_DEFAULT_SIZE;
  const lineHeight = size * 1.35;
  ctx.save();
  ctx.font = `${item.bold ? "600 " : ""}${size}px ${FONT_STACK}`;
  ctx.fillStyle = item.color || DEFAULT_TEXT_COLOR;
  ctx.textBaseline = "top";
  ctx.textAlign = item.align === "center" ? "center" : "left";
  let maxLines = MAX_TEXT_LINES;
  if (item.wrap && w > 0 && h > 0) {
    maxLines = Math.min(maxLines, Math.max(1, Math.floor(h / lineHeight)));
  }
  let lines: string[];
  if (item.wrap && w > 0) {
    lines = wrapCanvasText(ctx, text, w, maxLines);
  } else {
    const raw = text.replace(/\r\n?/g, "\n").split("\n");
    lines = raw.length > maxLines ? raw.slice(0, maxLines) : raw;
  }
  const anchorX = item.align === "center" ? x + w / 2 : x;
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i], anchorX, y + i * lineHeight);
  }
  ctx.restore();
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

interface PageEl {
  holder: HTMLDivElement;
  canvas: HTMLCanvasElement | null;
  filled: boolean;
  renderedZoom: number;
}

export function createDiagramRenderer(doc: DiagramDoc, host: RenderHost): Renderer {
  ensureStyle();
  let destroyed = host.signal.aborted;
  let cleaned = false;
  let built = false;
  let renderWarned = false;
  let pinching = false;
  let io: IntersectionObserver | null = null;
  let prewarm: PagePrewarm | null = null;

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

  root.append(toolbar, scroll);
  if (!destroyed) host.container.appendChild(root);
  const pageBadge = createPageBadge(root);

  const pageEls: PageEl[] = [];

  function warnRender(message: string): void {
    if (renderWarned) return;
    renderWarned = true;
    host.warn("diagram.render", message);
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
      if (item.kind === "rect" || item.kind === "text" || item.kind === "ellipse" || item.kind === "diamond") {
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
      } else if (item.kind === "symbol") {
        const cx = finiteOr(item.cx, 0);
        const cy = finiteOr(item.cy, 0);
        const half = Math.max(0, finiteOr(item.size, 16)) / 2;
        include(cx - half, cy - half);
        include(cx + half, cy + half);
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

  const pageMetrics: Array<PageMetrics | null> = pages.map(p =>
    computeMetrics(Array.isArray(p && p.items) ? p.items : [])
  );

  function syncToolbar(): void {
    pageBadge.update(currentPage, pages.length);
    if (pageSelect) pageSelect.value = String(currentPage);
  }

  function applyZoom(): void {
    for (let i = 0; i < pageEls.length; i++) {
      const pe = pageEls[i];
      const metrics = pageMetrics[i];
      if (!pe || !metrics || !pe.canvas) continue;
      const cssW = Math.max(1, metrics.baseW * zoom);
      const cssH = Math.max(1, metrics.baseH * zoom);
      pe.canvas.style.width = `${cssW}px`;
      pe.canvas.style.height = `${cssH}px`;
    }
  }

  function renderPage(index: number): void {
    if (destroyed) return;
    const pe = pageEls[index];
    const page = pages[index];
    const metrics = pageMetrics[index];
    if (!pe || !page) return;
    if (!metrics) {
      clearChildren(pe.holder);
      pe.canvas = null;
      const empty = document.createElement("div");
      empty.className = "openloom-fileviewer-diagram-empty";
      empty.textContent = EMPTY_TEXT;
      pe.holder.appendChild(empty);
      pe.filled = true;
      pe.renderedZoom = zoom;
      return;
    }
    const items = Array.isArray(page.items) ? page.items : [];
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
      clearChildren(pe.holder);
      pe.canvas = null;
      const empty = document.createElement("div");
      empty.className = "openloom-fileviewer-diagram-empty";
      empty.textContent = "当前环境不支持画布绘制";
      pe.holder.appendChild(empty);
      pe.filled = true;
      pe.renderedZoom = zoom;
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

    // 分趟绘制：背景层形状 → 连线 → 常规形状 → 符号标记 → 文本
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item) continue;
      if (item.kind === "rect" || item.kind === "ellipse" || item.kind === "diamond") {
        if (!item.behind) continue;
        if (item.kind === "rect") drawRectItem(ctx, item);
        else if (item.kind === "ellipse") drawEllipseItem(ctx, item);
        else drawDiamondItem(ctx, item);
      }
    }
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item && item.kind === "line") drawLineItem(ctx, item);
    }
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item) continue;
      if (item.kind === "rect" || item.kind === "ellipse" || item.kind === "diamond") {
        if (item.behind) continue;
        if (item.kind === "rect") drawRectItem(ctx, item);
        else if (item.kind === "ellipse") drawEllipseItem(ctx, item);
        else drawDiamondItem(ctx, item);
      }
    }
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item && item.kind === "symbol") drawSymbolItem(ctx, item);
    }
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item && item.kind === "text") drawTextItem(ctx, item);
    }
    ctx.restore();

    clearChildren(pe.holder);
    pe.canvas = canvas;
    pe.holder.appendChild(canvas);
    pe.filled = true;
    pe.renderedZoom = zoom;
  }

  function repaintStale(force = false): void {
    if (destroyed || pinching) return;
    for (let i = 0; i < pageEls.length; i++) {
      const pe = pageEls[i];
      if (!pe || !pe.filled || !pageMetrics[i]) continue;
      if (force || Math.abs(pe.renderedZoom - zoom) > 1e-6) renderPage(i);
    }
  }

  function goTo(index: number): void {
    const next = Math.max(0, Math.min(pages.length - 1, Math.trunc(index)));
    if (next === currentPage) {
      syncToolbar();
      return;
    }
    currentPage = next;
    syncToolbar();
    const pe = pageEls[next];
    if (pe) {
      if (!pe.filled) renderPage(next);
      let padTop = 0;
      if (typeof getComputedStyle === "function") {
        try {
          const v = parseFloat(getComputedStyle(scroll).paddingTop);
          if (!isNaN(v)) padTop = v;
        } catch {
          /* ignore */
        }
      }
      scroll.scrollTop = Math.max(0, pe.holder.offsetTop - padTop);
      scroll.scrollLeft = 0;
    }
    prewarm?.notify();
  }

  function updateCurrentPageFromScroll(): void {
    if (destroyed || pages.length <= 1) return;
    let hasGeometry = false;
    for (const pe of pageEls) {
      if (pe.holder.offsetTop > 0 || pe.holder.offsetHeight > 0) {
        hasGeometry = true;
        break;
      }
    }
    if (!hasGeometry) return;
    const probe = scroll.scrollTop + Math.max(1, scroll.clientHeight * 0.35);
    let found = 0;
    for (let i = 0; i < pageEls.length; i++) {
      if (pageEls[i].holder.offsetTop <= probe) found = i;
      else break;
    }
    if (found !== currentPage) {
      currentPage = found;
      syncToolbar();
    }
    prewarm?.notify();
  }

  function pageHolderAt(clientX: number, clientY: number): HTMLElement | null {
    for (const pe of pageEls) {
      const rect = pe.holder.getBoundingClientRect();
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
        return pe.holder;
      }
    }
    return null;
  }

  function fitToWindow(): void {
    zoom = 1;
    const metrics = pageMetrics[currentPage];
    if (metrics) {
      const vw = scroll.clientWidth;
      const vh = scroll.clientHeight;
      if (vw > 0 && vh > 0) {
        const z = Math.min((vw - 32) / Math.max(1, metrics.baseW), (vh - 32) / Math.max(1, metrics.baseH));
        if (isFinite(z) && z > 0) zoom = clampZoom(z);
      }
    }
    updateZoomLabel();
    applyZoom();
    repaintStale();
  }

  const listeners: Array<{ el: EventTarget; type: string; fn: EventListener }> = [];
  function addListener(el: EventTarget, type: string, fn: EventListener, opts?: AddEventListenerOptions): void {
    el.addEventListener(type, fn, opts);
    listeners.push({ el, type, fn });
  }

  const onZoomOut: EventListener = (): void => {
    if (destroyed) return;
    zoom = clampZoom(zoom / ZOOM_STEP);
    updateZoomLabel();
    applyZoom();
    repaintStale();
  };
  const onZoomIn: EventListener = (): void => {
    if (destroyed) return;
    zoom = clampZoom(zoom * ZOOM_STEP);
    updateZoomLabel();
    applyZoom();
    repaintStale();
  };
  const onZoomReset: EventListener = (): void => {
    if (destroyed) return;
    zoom = 1;
    updateZoomLabel();
    applyZoom();
    repaintStale();
  };
  const onZoomFit: EventListener = (): void => {
    if (destroyed) return;
    fitToWindow();
  };
  const onScroll: EventListener = (): void => {
    updateCurrentPageFromScroll();
  };

  let touchStartX = 0;
  let touchStartY = 0;
  let touchTracking = false;
  const onTouchStart: EventListener = (e: Event): void => {
    const te = e as TouchEvent;
    if (te.touches.length !== 1) {
      touchTracking = false;
      return;
    }
    touchTracking = true;
    touchStartX = te.touches[0].clientX;
    touchStartY = te.touches[0].clientY;
  };
  const onTouchMove: EventListener = (e: Event): void => {
    const te = e as TouchEvent;
    if (!touchTracking || te.touches.length !== 1) return;
    const dx = te.touches[0].clientX - touchStartX;
    const dy = te.touches[0].clientY - touchStartY;
    if (Math.abs(dx) < 6 || Math.abs(dx) <= Math.abs(dy)) return;
    const maxLeft = Math.max(0, scroll.scrollWidth - scroll.clientWidth);
    if ((dx > 0 && scroll.scrollLeft <= 1) || (dx < 0 && scroll.scrollLeft >= maxLeft - 1)) {
      te.preventDefault();
      touchTracking = false;
    }
  };

  addListener(btnOut, "click", onZoomOut);
  addListener(btnIn, "click", onZoomIn);
  addListener(btnReset, "click", onZoomReset);
  addListener(btnFit, "click", onZoomFit);
  addListener(scroll, "scroll", onScroll, { passive: true } as AddEventListenerOptions);
  addListener(scroll, "touchstart", onTouchStart, { passive: true } as AddEventListenerOptions);
  addListener(scroll, "touchmove", onTouchMove, { passive: false } as AddEventListenerOptions);

  const detachPinch = attachPinchZoom({
    target: scroll,
    enabled: () => !destroyed,
    getZoom: () => zoom,
    minZoom: ZOOM_MIN,
    maxZoom: ZOOM_MAX,
    onStart: () => {
      pinching = true;
      prewarm?.notify();
    },
    onZoom: (next, info) => {
      if (destroyed) return;
      const anchor = pageHolderAt(info.clientX, info.clientY) || scroll;
      zoomAroundContent(scroll, anchor, info.clientX, info.clientY, () => {
        zoom = clampZoom(next);
        updateZoomLabel();
        applyZoom();
      });
    },
    onEnd: () => {
      pinching = false;
      if (destroyed) return;
      applyZoom();
      repaintStale();
      prewarm?.notify();
    }
  });

  const detachWheelZoom = attachCtrlWheelZoom({
    target: scroll,
    enabled: () => !destroyed,
    getZoom: () => zoom,
    minZoom: ZOOM_MIN,
    maxZoom: ZOOM_MAX,
    onZoom: info => {
      if (destroyed) return;
      const anchor = pageHolderAt(info.clientX, info.clientY) || scroll;
      zoomAroundContent(scroll, anchor, info.clientX, info.clientY, () => {
        zoom = clampZoom(info.zoom);
        updateZoomLabel();
        applyZoom();
      });
      repaintStale();
    }
  });

  if (pageSelect) {
    const select = pageSelect;
    const onPageChange: EventListener = (): void => {
      if (destroyed) return;
      const idx = parseInt(select.value, 10);
      if (isFinite(idx) && idx >= 0 && idx < pages.length) {
        goTo(idx);
      }
    };
    addListener(select, "change", onPageChange);
  }

  function build(): void {
    if (destroyed) return;
    if (prewarm) {
      prewarm.destroy();
      prewarm = null;
    }
    if (io) {
      io.disconnect();
      io = null;
    }
    clearChildren(scroll);
    pageEls.length = 0;
    currentPage = 0;
    built = true;
    const supportsIO = typeof IntersectionObserver !== "undefined";
    if (supportsIO) {
      io = new IntersectionObserver(
        entries => {
          if (destroyed) return;
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const idx = Number((entry.target as HTMLElement).dataset.page);
            const pe = pageEls[idx];
            if (!pe) continue;
            if (!pe.filled) renderPage(idx);
            else if (!pinching && pageMetrics[idx] && Math.abs(pe.renderedZoom - zoom) > 1e-6) renderPage(idx);
          }
          prewarm?.notify();
        },
        { root: scroll, rootMargin: "600px 0px 600px 0px" }
      );
    }
    for (let i = 0; i < pages.length; i++) {
      const holder = document.createElement("div");
      holder.className = "openloom-fileviewer-diagram-stage";
      holder.dataset.page = String(i);
      scroll.appendChild(holder);
      pageEls.push({ holder, canvas: null, filled: false, renderedZoom: 0 });
    }
    updateZoomLabel();
    syncToolbar();
    if (supportsIO && io) {
      for (const pe of pageEls) io.observe(pe.holder);
      renderPage(0);
      prewarm = createPagePrewarm({
        scroll,
        count: () => pageEls.length,
        elementAt: i => pageEls[i]?.holder,
        isFilled: i => !!pageEls[i]?.filled,
        render: i => renderPage(i),
        paused: () => pinching
      });
      prewarm.notify();
    } else {
      for (let i = 0; i < pages.length; i++) renderPage(i);
    }
  }

  let onHostAbort: () => void = () => {};

  function cleanup(): void {
    if (cleaned) return;
    cleaned = true;
    destroyed = true;
    pinching = false;
    if (prewarm) {
      prewarm.destroy();
      prewarm = null;
    }
    detachPinch();
    detachWheelZoom();
    host.signal.removeEventListener("abort", onHostAbort);
    if (io) {
      io.disconnect();
      io = null;
    }
    for (let i = 0; i < listeners.length; i++) {
      const l = listeners[i];
      l.el.removeEventListener(l.type, l.fn);
    }
    listeners.length = 0;
    clearChildren(scroll);
    pageEls.length = 0;
    pageBadge.destroy();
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

  return {
    render(): void {
      if (destroyed) return;
      build();
    },
    resize(): void {
      // 画布按缩放倍率固定尺寸，容器变化由滚动条处理，无需重绘
    },
    destroy(): void {
      cleanup();
    }
  };
}
