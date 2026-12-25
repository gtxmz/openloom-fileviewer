/** Visio 预览渲染器：工具栏缩放、Canvas 绘制路径/图片/富文本、底部页签切换页面（类似 Excel 工作表标签） */
import {
  attachCtrlWheelZoom,
  attachPinchZoom,
  createLoadingIndicator,
  createScaledCanvas,
  decodeBmp,
  decodeTiff,
  isMobileViewport,
  measureText,
  openImageLightbox,
  OpenLoomFileViewerError,
  pointInQuad,
  rasterToCanvas,
  renderMetafileToCanvas,
  renderPictToCanvas,
  shouldDefaultFit,
  syncZoomSelect,
  zoomAroundContent,
  type ImageLightboxSource,
  type RenderHost,
  type Renderer,
  type TextMetricsStyle
} from "@open-loom.com/fileviewer-core";
import type {
  VisioCommand,
  VisioDoc,
  VisioFill,
  VisioMatrix,
  VisioPage,
  VisioParagraph,
  VisioPathCmd,
  VisioShadow,
  VisioStroke,
  VisioTextRun
} from "./model";

const STYLE_ID = "openloom-fileviewer-visio-style";
const MAX_CANVAS_PIXELS = 24_000_000;
/** 桌面端画布像素上限：大型 Visio 图纸（如 90×80 英寸）在 100% 缩放时可达数千万像素，需保留 1x 清晰度 */
const MAX_CANVAS_PIXELS_DESKTOP = 96_000_000;
/** 浏览器画布单边上限，超出会被截断或分配失败 */
const MAX_CANVAS_EDGE = 16384;
const BG_COLOR = "#e9edf2";
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 4;

type Ctx = CanvasRenderingContext2D;

function clearChildren(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function scrollPadding(el: HTMLElement): { x: number; y: number } {
  if (typeof getComputedStyle === "function") {
    try {
      const cs = getComputedStyle(el);
      const l = parseFloat(cs.paddingLeft);
      const r = parseFloat(cs.paddingRight);
      const t = parseFloat(cs.paddingTop);
      const b = parseFloat(cs.paddingBottom);
      const x = (isNaN(l) ? 0 : l) + (isNaN(r) ? 0 : r);
      const y = (isNaN(t) ? 0 : t) + (isNaN(b) ? 0 : b);
      if (x > 0 || y > 0) return { x: x > 0 ? x : 32, y: y > 0 ? y : 32 };
    } catch {
      /* ignore */
    }
  }
  return { x: 32, y: 32 };
}

function ensureStyle(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.openloom-fileviewer-visio { position:relative; display:flex; flex-direction:column; width:100%; height:100%; min-height:0; background:#e9edf2; font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; }
.openloom-fileviewer-visio-toolbar { flex:0 0 auto; display:flex; align-items:center; flex-wrap:wrap; padding:3px 12px 3px 8px; background:#fff; border-bottom:1px solid #dfe3ea; font-size:12px; line-height:1.2; color:#1c2430; -webkit-user-select:none; user-select:none; }
.openloom-fileviewer-visio-toolbar > * { margin:3px 8px 3px 0; }
.openloom-fileviewer-visio-toolbar button { height:28px; padding:0 12px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; cursor:pointer; -webkit-appearance:none; appearance:none; }
.openloom-fileviewer-visio-toolbar button:hover:not(:disabled) { border-color:#1a6dff; color:#1a6dff; background:#eaf1ff; }
.openloom-fileviewer-visio-toolbar button:disabled { opacity:0.45; cursor:default; }
.openloom-fileviewer-visio-toolbar select { height:28px; padding:0 4px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; }
.openloom-fileviewer-visio-scroll { position:relative; flex:1 1 auto; min-height:0; overflow:auto; padding:16px; box-sizing:border-box; -webkit-overflow-scrolling:touch; overscroll-behavior:contain; touch-action:pan-x pan-y; }
.openloom-fileviewer-visio-holder { position:relative; margin:0 auto; background:#fff; box-shadow:0 1px 3px rgba(16,24,40,0.12), 0 6px 18px rgba(16,24,40,0.10); }
.openloom-fileviewer-visio-holder canvas { display:block; }
.openloom-fileviewer-visio-tabs { flex:0 0 auto; display:flex; align-items:stretch; height:38px; border-top:1px solid #dfe3ea; background:#f3f4f6; overflow-x:auto; overflow-y:hidden; -webkit-overflow-scrolling:touch; touch-action:pan-x; }
.openloom-fileviewer-visio-tab { display:flex; align-items:center; flex:0 0 auto; padding:0 16px; border-right:1px solid #dfe3ea; background:transparent; color:#3c4450; font-size:12px; line-height:1.2; white-space:nowrap; cursor:pointer; -webkit-user-select:none; user-select:none; box-sizing:border-box; }
.openloom-fileviewer-visio-tab:hover { background:#e9edf2; }
.openloom-fileviewer-visio-tab.is-active { color:#1a6dff; background:#ffffff; box-shadow:inset 0 -2px 0 #1a6dff; font-weight:600; }
.openloom-fileviewer-visio-empty { display:flex; align-items:center; justify-content:center; height:100%; color:#667085; font-size:13px; }
.openloom-fileviewer-visio-hint { margin-left:auto; color:#98a2b3; font-size:11px; }
.openloom-fileviewer-visio-notice-wrap { align-items:center; justify-content:center; padding:24px; box-sizing:border-box; }
.openloom-fileviewer-visio-notice { max-width:480px; padding:24px 28px; border-radius:8px; background:#fff; border:1px solid #dfe3ea; box-shadow:0 1px 3px rgba(16,24,40,0.12), 0 6px 18px rgba(16,24,40,0.10); color:#344054; font-size:14px; line-height:1.6; text-align:center; }
@media (max-width: 640px) {
  .openloom-fileviewer-visio-toolbar { padding:2px 8px 2px 4px; font-size:13px; }
  .openloom-fileviewer-visio-toolbar > * { margin:3px 6px 3px 0; }
  .openloom-fileviewer-visio-toolbar button { height:30px; padding:0 10px; font-size:13px; }
  .openloom-fileviewer-visio-toolbar select { height:30px; font-size:13px; }
  .openloom-fileviewer-visio-scroll { padding:8px; }
  .openloom-fileviewer-visio-tabs { height:44px; }
  .openloom-fileviewer-visio-tab { padding:0 16px; font-size:13px; }
  .openloom-fileviewer-visio-hint { display:none; }
}
@media (pointer: coarse) {
  .openloom-fileviewer-visio-toolbar button { min-height:32px; }
  .openloom-fileviewer-visio-toolbar select { min-height:32px; }
}
`;
  document.head.appendChild(style);
}

// ---------------------------------------------------------------- 矩阵与路径工具

function transformPoint(m: VisioMatrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function mulMat(m: VisioMatrix, n: VisioMatrix): VisioMatrix {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5]
  ];
}

function buildPath(ctx: Ctx, cmds: VisioPathCmd[]): void {
  ctx.beginPath();
  for (const c of cmds) {
    switch (c.c) {
      case "M":
        ctx.moveTo(c.x, c.y);
        break;
      case "L":
        ctx.lineTo(c.x, c.y);
        break;
      case "C":
        ctx.bezierCurveTo(c.x1, c.y1, c.x2, c.y2, c.x, c.y);
        break;
      case "Q":
        ctx.quadraticCurveTo(c.x1, c.y1, c.x, c.y);
        break;
      case "Z":
        ctx.closePath();
        break;
    }
  }
}

function pathBounds(cmds: VisioPathCmd[]): [number, number, number, number] | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const add = (x: number, y: number): void => {
    if (!isFinite(x) || !isFinite(y)) return;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  for (const c of cmds) {
    if (c.c === "M" || c.c === "L") add(c.x, c.y);
    else if (c.c === "C") {
      add(c.x1, c.y1);
      add(c.x2, c.y2);
      add(c.x, c.y);
    } else if (c.c === "Q") {
      add(c.x1, c.y1);
      add(c.x, c.y);
    }
  }
  if (!(maxX >= minX) || !(maxY >= minY)) return null;
  return [minX, minY, maxX, maxY];
}

function fillStyleFor(ctx: Ctx, fill: VisioFill, bounds: [number, number, number, number] | null): string | CanvasGradient | null {
  if (fill.kind === "solid") return fill.color;
  const stops = fill.stops ? fill.stops.slice() : [];
  if (stops.length === 0) return null;
  stops.sort((a, b) => a.pos - b.pos);
  const b = bounds ?? [0, 0, 1, 1];
  const cx = (b[0] + b[2]) / 2;
  const cy = (b[1] + b[3]) / 2;
  const bw = Math.max(0.5, b[2] - b[0]);
  const bh = Math.max(0.5, b[3] - b[1]);
  try {
    let grad: CanvasGradient;
    if (fill.kind === "linear") {
      const rad = ((fill.angle ?? 0) * Math.PI) / 180;
      const dx = Math.cos(rad);
      const dy = Math.sin(rad);
      const half = Math.max(0.5, (Math.abs(dx) * bw + Math.abs(dy) * bh) / 2);
      grad = ctx.createLinearGradient(cx - dx * half, cy - dy * half, cx + dx * half, cy + dy * half);
    } else {
      const r = Math.max(bw, bh) / 2;
      grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(0.5, r));
    }
    for (const s of stops) {
      grad.addColorStop(Math.max(0, Math.min(1, s.pos)), s.color);
    }
    return grad;
  } catch {
    return stops[0].color;
  }
}

function applyShadow(ctx: Ctx, shadow: VisioShadow | undefined, zoom: number): void {
  if (!shadow) return;
  ctx.shadowColor = shadow.color;
  ctx.shadowOffsetX = shadow.offsetX * zoom;
  ctx.shadowOffsetY = shadow.offsetY * zoom;
  ctx.shadowBlur = Math.max(0, shadow.blur ?? 0) * zoom;
}

function clearShadow(ctx: Ctx): void {
  ctx.shadowColor = "transparent";
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
  ctx.shadowBlur = 0;
}

function applyStroke(ctx: Ctx, stroke: VisioStroke): void {
  ctx.strokeStyle = stroke.color;
  ctx.lineWidth = Math.max(0.01, stroke.width);
  ctx.lineCap = stroke.cap === "round" ? "round" : stroke.cap === "square" ? "square" : "butt";
  ctx.lineJoin = stroke.join === "round" ? "round" : stroke.join === "bevel" ? "bevel" : "miter";
  try {
    if (stroke.dash && stroke.dash.length > 0) ctx.setLineDash(stroke.dash);
    else ctx.setLineDash([]);
  } catch {
    /* ignore */
  }
  ctx.stroke();
  try {
    ctx.setLineDash([]);
  } catch {
    /* ignore */
  }
}

interface Vec {
  x: number;
  y: number;
}

function unitDir(dx: number, dy: number): { dx: number; dy: number } | null {
  const len = Math.sqrt(dx * dx + dy * dy);
  if (!(len > 1e-9) || !isFinite(len)) return null;
  return { dx: dx / len, dy: dy / len };
}

interface PathEnds {
  start: Vec | null;
  startDir: { dx: number; dy: number } | null;
  end: Vec | null;
  endDir: { dx: number; dy: number } | null;
}

/** 从路径命令序列提取首末端点及切向，用于绘制箭头 */
function pathEnds(cmds: VisioPathCmd[]): PathEnds {
  let start: Vec | null = null;
  let startDir: { dx: number; dy: number } | null = null;
  let prev: Vec | null = null;
  let end: Vec | null = null;
  let endDir: { dx: number; dy: number } | null = null;
  for (const c of cmds) {
    if (c.c === "M") {
      prev = { x: c.x, y: c.y };
      if (!start) start = { x: c.x, y: c.y };
      end = { x: c.x, y: c.y };
      continue;
    }
    if (c.c === "Z") continue;
    const nx = c.x;
    const ny = c.y;
    if (prev) {
      let d = unitDir(nx - prev.x, ny - prev.y);
      if (!d && c.c === "C") d = unitDir(c.x1 - prev.x, c.y1 - prev.y);
      if (!d && c.c === "Q") d = unitDir(c.x1 - prev.x, c.y1 - prev.y);
      if (!d) d = unitDir(nx - prev.x, ny - prev.y);
      if (start && !startDir && d) startDir = d;
      if (d) endDir = d;
    }
    prev = { x: nx, y: ny };
    end = { x: nx, y: ny };
    if (start && !startDir) startDir = unitDir(nx - start.x, ny - start.y);
  }
  return { start, startDir, end, endDir };
}

function arrowHeadSize(stroke: VisioStroke, sizeIndex: number | undefined): number {
  const base = Math.max(8, (stroke.width || 1) * 3.4);
  const s = typeof sizeIndex === "number" && sizeIndex > 0 ? sizeIndex : 2;
  return base * Math.max(0.4, Math.min(2.4, 0.6 + s * 0.35));
}

type ArrowKind =
  | "triangle"
  | "triangle-open"
  | "stealth"
  | "open"
  | "diamond"
  | "diamond-open"
  | "oval"
  | "oval-open"
  | "square"
  | "double"
  | "bar";

/**
 * Visio BeginArrow/EndArrow 编号（0 无，1-45 为线条对话框中的箭头样式索引）到绘制类别的映射。
 * 微软文档未公开完整索引表，这里按常见取值归类并对其余编号回退为开放 V 形。
 */
function arrowKindOf(kind: number): ArrowKind {
  if (kind === 4 || (kind >= 10 && kind <= 13) || (kind >= 17 && kind <= 19)) return kind === 10 ? "diamond" : "triangle";
  if (kind === 5 || (kind >= 14 && kind <= 16)) return "stealth";
  if (kind === 7) return "diamond-open";
  if (kind >= 1 && kind <= 3) return "triangle-open";
  if (kind === 6 || kind === 8 || kind === 9) return "open";
  if (kind >= 20 && kind <= 22) return "oval";
  if (kind >= 23 && kind <= 25) return "double";
  if (kind >= 26 && kind <= 28) return "square";
  if (kind >= 29 && kind <= 31) return "oval-open";
  if (kind >= 32 && kind <= 34) return "double";
  if (kind >= 35 && kind <= 37) return "diamond";
  if (kind >= 38 && kind <= 40) return "stealth";
  if (kind === 41) return "bar";
  if (kind >= 42 && kind <= 45) return "triangle";
  return "open";
}

function fillAndStroke(ctx: Ctx, fill: boolean, color: string, lineWidth: number): void {
  if (fill) {
    ctx.fillStyle = color;
    ctx.fill();
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke();
}

function drawArrowHead(
  ctx: Ctx,
  tip: Vec,
  dir: { dx: number; dy: number },
  size: number,
  kind: number,
  color: string
): void {
  const len = Math.max(3, size);
  const half = len * 0.4;
  const px = -dir.dy;
  const py = dir.dx;
  const back = (d: number): Vec => ({ x: tip.x - dir.dx * d, y: tip.y - dir.dy * d });
  const side = (p: Vec, s: number): Vec => ({ x: p.x + px * s, y: p.y + py * s });
  const bx = tip.x - dir.dx * len;
  const by = tip.y - dir.dy * len;
  const p1 = { x: bx + px * half, y: by + py * half };
  const p2 = { x: bx - px * half, y: by - py * half };
  const lineW = Math.max(0.75, len * 0.18);
  const category = arrowKindOf(kind);
  ctx.beginPath();
  switch (category) {
    case "triangle": {
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(0.5, len * 0.1);
      ctx.lineJoin = "miter";
      ctx.stroke();
      break;
    }
    case "triangle-open": {
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.closePath();
      fillAndStroke(ctx, false, color, lineW);
      break;
    }
    case "stealth": {
      // 尾部内凹的实心箭头
      const mid = back(len * 0.72);
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.lineTo(mid.x, mid.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(0.5, len * 0.1);
      ctx.lineJoin = "miter";
      ctx.stroke();
      break;
    }
    case "open": {
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(tip.x, tip.y);
      ctx.lineTo(p2.x, p2.y);
      fillAndStroke(ctx, false, color, lineW);
      break;
    }
    case "diamond": {
      const midX = tip.x - dir.dx * len * 0.5;
      const midY = tip.y - dir.dy * len * 0.5;
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(midX + px * half * 0.7, midY + py * half * 0.7);
      ctx.lineTo(bx, by);
      ctx.lineTo(midX - px * half * 0.7, midY - py * half * 0.7);
      ctx.closePath();
      fillAndStroke(ctx, true, color, lineW);
      break;
    }
    case "diamond-open": {
      const midX = tip.x - dir.dx * len * 0.5;
      const midY = tip.y - dir.dy * len * 0.5;
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(midX + px * half * 0.7, midY + py * half * 0.7);
      ctx.lineTo(bx, by);
      ctx.lineTo(midX - px * half * 0.7, midY - py * half * 0.7);
      ctx.closePath();
      fillAndStroke(ctx, false, color, lineW);
      break;
    }
    case "oval": {
      const c = back(len * 0.45);
      const rx = len * 0.34;
      const ry = half * 0.8;
      drawEllipsePath(ctx, c, dir, rx, ry);
      fillAndStroke(ctx, true, color, lineW);
      break;
    }
    case "oval-open": {
      const c = back(len * 0.45);
      const rx = len * 0.34;
      const ry = half * 0.8;
      drawEllipsePath(ctx, c, dir, rx, ry);
      fillAndStroke(ctx, false, color, lineW);
      break;
    }
    case "square": {
      // 沿箭头方向的旋转方块
      const c = back(len * 0.45);
      const r = half * 0.9;
      const a = side(c, r);
      const b = { x: c.x - dir.dx * r + px * r, y: c.y - dir.dy * r + py * r };
      const d = { x: c.x + dir.dx * r + px * r, y: c.y + dir.dy * r + py * r };
      const e = side({ x: c.x - dir.dx * r, y: c.y - dir.dy * r }, -r);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.lineTo(e.x, e.y);
      ctx.lineTo(d.x, d.y);
      ctx.closePath();
      fillAndStroke(ctx, true, color, lineW);
      break;
    }
    case "double": {
      // 双层开放 V 形
      for (let k = 0; k < 2; k++) {
        const d = len * (0.78 + k * 0.22);
        const t2 = { x: tip.x - dir.dx * k * len * 0.16, y: tip.y - dir.dy * k * len * 0.16 };
        const b2 = { x: t2.x - dir.dx * d, y: t2.y - dir.dy * d };
        ctx.moveTo(b2.x + px * half, b2.y + py * half);
        ctx.lineTo(t2.x, t2.y);
        ctx.lineTo(b2.x - px * half, b2.y - py * half);
      }
      fillAndStroke(ctx, false, color, lineW * 0.85);
      break;
    }
    case "bar": {
      const c = back(len * 0.2);
      const a = side(c, half * 0.9);
      const b = side(c, -half * 0.9);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      fillAndStroke(ctx, false, color, Math.max(1, lineW));
      break;
    }
  }
}

function drawEllipsePath(ctx: Ctx, c: Vec, dir: { dx: number; dy: number }, rx: number, ry: number): void {
  const steps = 16;
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * Math.PI * 2;
    const cx = Math.cos(t) * rx;
    const cy = Math.sin(t) * ry;
    const x = c.x + dir.dx * cx - dir.dy * cy;
    const y = c.y + dir.dy * cx + dir.dx * cy;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function drawArrows(ctx: Ctx, ends: PathEnds, stroke: VisioStroke): void {
  const beginKind = stroke.beginArrow ?? 0;
  const endKind = stroke.endArrow ?? 0;
  if (beginKind > 0 && ends.start && ends.startDir) {
    const size = arrowHeadSize(stroke, stroke.beginArrowSize);
    // 起点箭头方向指向路径外侧（与起始切线相反）
    drawArrowHead(
      ctx,
      ends.start,
      { dx: -ends.startDir.dx, dy: -ends.startDir.dy },
      size,
      beginKind,
      stroke.color
    );
  }
  if (endKind > 0 && ends.end && ends.endDir) {
    const size = arrowHeadSize(stroke, stroke.endArrowSize);
    drawArrowHead(ctx, ends.end, ends.endDir, size, endKind, stroke.color);
  }
}

// ---------------------------------------------------------------- 富文本排版与绘制

interface TextToken {
  text: string;
  run: VisioTextRun;
  width: number;
  isBreak: boolean;
  isSpace: boolean;
}

function runFontSize(run: VisioTextRun): number {
  return run.baseline === "super" || run.baseline === "sub" ? run.fontSize * 0.65 : run.fontSize;
}

function measureRun(run: VisioTextRun, text: string): number {
  const style: TextMetricsStyle = {
    fontFamily: run.fontFamily || "sans-serif",
    fontSizePx: Math.max(0.01, runFontSize(run)),
    bold: run.bold,
    italic: run.italic
  };
  return measureText(text, style);
}

function fontStringForRun(run: VisioTextRun): string {
  const fs = Math.max(0.01, runFontSize(run));
  return `${run.italic ? "italic " : ""}${run.bold ? "bold " : ""}${fs}px ${run.fontFamily || "sans-serif"}`;
}

function tokenizeRun(run: VisioTextRun, text: string, out: TextToken[]): void {
  const s = text.replace(/\r\n?/g, "\n");
  let i = 0;
  while (i < s.length) {
    const cp = s.codePointAt(i);
    if (cp === undefined) break;
    const ch = String.fromCodePoint(cp);
    const step = cp > 0xffff ? 2 : 1;
    if (ch === "\n") {
      out.push({ text: "", run, width: 0, isBreak: true, isSpace: false });
      i += step;
      continue;
    }
    if (/\s/.test(ch)) {
      let j = i;
      let t = "";
      while (j < s.length) {
        const c2 = s.codePointAt(j);
        if (c2 === undefined) break;
        const ch2 = String.fromCodePoint(c2);
        if (ch2 === "\n" || !/\s/.test(ch2)) break;
        t += ch2;
        j += c2 > 0xffff ? 2 : 1;
      }
      out.push({ text: t, run, width: measureRun(run, t), isBreak: false, isSpace: true });
      i = j;
      continue;
    }
    if (cp >= 0x2e80) {
      out.push({ text: ch, run, width: measureRun(run, ch), isBreak: false, isSpace: false });
      i += step;
      continue;
    }
    let j = i;
    let t = "";
    while (j < s.length) {
      const c2 = s.codePointAt(j);
      if (c2 === undefined) break;
      const ch2 = String.fromCodePoint(c2);
      if (ch2 === "\n" || /\s/.test(ch2) || c2 >= 0x2e80) break;
      t += ch2;
      j += c2 > 0xffff ? 2 : 1;
    }
    out.push({ text: t, run, width: measureRun(run, t), isBreak: false, isSpace: false });
    i = j;
  }
}

function tokenizeParagraph(p: VisioParagraph): TextToken[] {
  const out: TextToken[] = [];
  for (const run of p.runs) tokenizeRun(run, run.text ?? "", out);
  if (p.bullet && p.runs.length > 0) {
    const run = p.runs[0];
    out.unshift({ text: "• ", run, width: measureRun(run, "• "), isBreak: false, isSpace: false });
  }
  return out;
}

interface RawFrag {
  text: string;
  run: VisioTextRun;
  relX: number;
  width: number;
}

interface LayoutLine {
  frags: RawFrag[];
  width: number;
  height: number;
  baseX: number;
  avail: number;
  align: VisioParagraph["align"];
  spaceBefore: number;
  spaceAfter: number;
  isLast: boolean;
}

function layoutText(cmd: Extract<VisioCommand, { op: "text" }>): LayoutLine[] {
  const { paragraphs, width, height, margins } = cmd;
  const contentW = Math.max(1, width - margins.left - margins.right);
  const lines: LayoutLine[] = [];
  for (const p of paragraphs) {
    const tokens = tokenizeParagraph(p);
    const lineHeightFactor = Math.max(0.5, p.lineHeight || 1.2);
    const rightPad = Math.max(0, p.indRight);
    const indentFor = (first: boolean): number =>
      Math.max(0, Math.min(contentW - 4, p.indLeft + (first ? p.indFirst : 0)));
    let firstLine = true;
    let lineIndent = indentFor(true);
    let cur: RawFrag[] = [];
    let curW = 0;
    let curSize = 0;
    const paraLines: LayoutLine[] = [];
    const pushLine = (): void => {
      const size = curSize > 0 ? curSize : 12;
      paraLines.push({
        frags: cur,
        width: curW,
        height: size * lineHeightFactor,
        baseX: margins.left + lineIndent,
        avail: Math.max(4, contentW - lineIndent - rightPad),
        align: p.align,
        spaceBefore: 0,
        spaceAfter: 0,
        isLast: false
      });
      cur = [];
      curW = 0;
      curSize = 0;
      firstLine = false;
      lineIndent = indentFor(false);
    };
    for (const tk of tokens) {
      if (tk.isBreak) {
        pushLine();
        continue;
      }
      if (tk.isSpace && cur.length === 0) continue;
      const avail = Math.max(4, contentW - lineIndent - rightPad);
      if (!tk.isSpace && cur.length > 0 && curW + tk.width > avail + 0.01) {
        pushLine();
        if (tk.isSpace) continue;
      }
      const prevFrag = cur.length > 0 ? cur[cur.length - 1] : null;
      if (prevFrag && prevFrag.run === tk.run) {
        prevFrag.text += tk.text;
        prevFrag.width += tk.width;
      } else {
        cur.push({ text: tk.text, run: tk.run, relX: curW, width: tk.width });
      }
      curW += tk.width;
      const sz = runFontSize(tk.run);
      if (sz > curSize) curSize = sz;
    }
    if (cur.length > 0 || paraLines.length === 0) pushLine();
    if (paraLines.length > 0) {
      paraLines[0].spaceBefore = Math.max(0, p.spaceBefore || 0);
      paraLines[paraLines.length - 1].spaceAfter = Math.max(0, p.spaceAfter || 0);
      paraLines[paraLines.length - 1].isLast = true;
    }
    for (const pl of paraLines) lines.push(pl);
  }
  return lines;
}

function drawTextCommand(ctx: Ctx, cmd: Extract<VisioCommand, { op: "text" }>): void {
  if (!(cmd.width > 0) || !(cmd.height > 0)) return;
  const lines = layoutText(cmd);
  if (lines.length === 0) return;
  let total = 0;
  for (const l of lines) total += l.spaceBefore + l.height + l.spaceAfter;
  const innerH = cmd.height - cmd.margins.top - cmd.margins.bottom;
  let y = cmd.margins.top;
  if (cmd.verticalAlign === "middle") y += (innerH - total) / 2;
  else if (cmd.verticalAlign === "bottom") y += innerH - total;

  const m = cmd.matrix;
  ctx.save();
  try {
    ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
    // 与 Visio 一致：文本不裁剪到文本框内，超出部分照常显示（如标题文本框高度小于字号时）
    if (cmd.background) {
      // Visio 的 TextBkgnd 只填充文字实际占据的区域（紧贴文字宽高与对齐位置），
      // 不填满整个文本框；否则窄文本会在文本框宽度方向遮住经过的连线或相邻图形。
      let bgLeft = cmd.width;
      let bgRight = 0;
      for (const line of lines) {
        if (!(line.width > 0)) continue;
        let off = 0;
        if (line.align === "center") off = Math.max(0, (line.avail - line.width) / 2);
        else if (line.align === "right") off = Math.max(0, line.avail - line.width);
        let advance = line.width;
        if (line.align === "justify" && !line.isLast) advance = Math.max(advance, line.avail);
        const left = line.baseX + off;
        if (left < bgLeft) bgLeft = left;
        if (left + advance > bgRight) bgRight = left + advance;
      }
      if (bgRight <= bgLeft) {
        bgLeft = 0;
        bgRight = cmd.width;
      }
      ctx.fillStyle = cmd.background;
      ctx.fillRect(bgLeft, y, bgRight - bgLeft, total);
    }
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    for (const line of lines) {
      y += line.spaceBefore;
      const lineTop = y;
      const cy = lineTop + line.height / 2;
      let drawX = line.baseX;
      let gapExtra = 0;
      if (line.align === "center") {
        drawX = line.baseX + Math.max(0, (line.avail - line.width) / 2);
      } else if (line.align === "right") {
        drawX = line.baseX + Math.max(0, line.avail - line.width);
      } else if (line.align === "justify" && !line.isLast && line.frags.length > 1) {
        const extra = line.avail - line.width;
        if (extra > 0) gapExtra = extra / (line.frags.length - 1);
      }
      for (let i = 0; i < line.frags.length; i++) {
        const frag = line.frags[i];
        const run = frag.run;
        const fx = drawX + frag.relX + gapExtra * i;
        let fy = cy;
        if (run.baseline === "super") fy -= run.fontSize * 0.3;
        else if (run.baseline === "sub") fy += run.fontSize * 0.22;
        ctx.font = fontStringForRun(run);
        ctx.fillStyle = run.color || "#000000";
        try {
          ctx.fillText(frag.text, fx, fy);
        } catch {
          /* ignore */
        }
        const fs = runFontSize(run);
        if (run.underline) {
          ctx.fillRect(fx, fy + fs * 0.5, frag.width, Math.max(0.5, fs * 0.06));
        }
        if (run.strike) {
          ctx.fillRect(fx, fy, frag.width, Math.max(0.5, fs * 0.06));
        }
      }
      y += line.height;
      y += line.spaceAfter;
    }
  } catch {
    /* ignore */
  }
  ctx.restore();
}

// ---------------------------------------------------------------- 图片解析

type ImageEntry = { state: "ready"; source: CanvasImageSource } | { state: "loading" } | { state: "error" };

interface VisioImageHit {
  asset: string;
  /** 变换后图片四角（页面容器 CSS 像素坐标，顺序：左上、右上、右下、左下） */
  points: [number, number][];
}

interface DrawEnv {
  host: RenderHost;
  imageEntries: Map<string, ImageEntry>;
  warnOnce: (code: string, message: string) => void;
  isDestroyed: () => boolean;
  resolveImage: (assetId: string) => CanvasImageSource | null;
  zoom: number;
  imageHits: VisioImageHit[];
}

function drawCommands(ctx: Ctx, commands: VisioCommand[], env: DrawEnv): void {
  for (const cmd of commands) {
    if (env.isDestroyed()) break;
    if (cmd.op === "path") {
      if (!cmd.fill && !cmd.stroke) continue;
      const bounds = pathBounds(cmd.cmds);
      const fillStyle = cmd.fill ? fillStyleFor(ctx, cmd.fill, bounds) : null;
      const rule = cmd.fillRule === "evenodd" ? "evenodd" : "nonzero";
      ctx.save();
      try {
        buildPath(ctx, cmd.cmds);
        if (cmd.shadow) applyShadow(ctx, cmd.shadow, env.zoom);
        if (fillStyle) {
          ctx.fillStyle = fillStyle;
          ctx.fill(rule);
        }
        if (cmd.stroke) {
          if (!fillStyle && cmd.shadow) {
            // 仅描边的形状：阴影跟随描边
            applyStroke(ctx, cmd.stroke);
            clearShadow(ctx);
            buildPath(ctx, cmd.cmds);
          }
          applyStroke(ctx, cmd.stroke);
          const ends = pathEnds(cmd.cmds);
          const closed =
            cmd.cmds.some(k => k.c === "Z") ||
            (!!ends.start &&
              !!ends.end &&
              Math.hypot(ends.end.x - ends.start.x, ends.end.y - ends.start.y) < 0.5);
          if (!closed && ((cmd.stroke.beginArrow ?? 0) > 0 || (cmd.stroke.endArrow ?? 0) > 0)) {
            drawArrows(ctx, ends, cmd.stroke);
          }
        }
        clearShadow(ctx);
      } catch {
        /* ignore */
      }
      ctx.restore();
    } else if (cmd.op === "image") {
      const source = env.resolveImage(cmd.asset);
      if (!source) continue;
      ctx.save();
      try {
        if (typeof cmd.opacity === "number" && cmd.opacity < 1) {
          ctx.globalAlpha = Math.max(0, cmd.opacity);
        }
        const m = cmd.matrix;
        ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
        ctx.drawImage(source, 0, 0, cmd.width, cmd.height);
        const total = mulMat([env.zoom, 0, 0, env.zoom, 0, 0], m);
        env.imageHits.push({
          asset: cmd.asset,
          points: [
            transformPoint(total, 0, 0),
            transformPoint(total, cmd.width, 0),
            transformPoint(total, cmd.width, cmd.height),
            transformPoint(total, 0, cmd.height)
          ]
        });
      } catch {
        /* ignore */
      }
      ctx.restore();
    } else if (cmd.op === "text") {
      drawTextCommand(ctx, cmd);
    }
  }
}

// ---------------------------------------------------------------- 渲染器

export function createVisioRenderer(doc: VisioDoc, host: RenderHost): Renderer {
  ensureStyle();

  if (doc.notice) {
    let destroyed = false;
    const wrap = document.createElement("div");
    wrap.className = "openloom-fileviewer-visio openloom-fileviewer-visio-notice-wrap";
    const card = document.createElement("div");
    card.className = "openloom-fileviewer-visio-notice";
    card.textContent = doc.notice;
    wrap.appendChild(card);
    return {
      render() {
        if (destroyed) return;
        host.container.appendChild(wrap);
      },
      destroy() {
        destroyed = true;
        if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
      }
    };
  }

  let destroyed = false;
  let current = 0;
  let zoomMode: "fit" | number = 1;
  let zoomInitialized = false;
  /** 文件初始视口中心（页面坐标 px），等待滚动容器有尺寸后应用一次 */
  let pendingView: { x: number; y: number } | null = null;
  let frameHandle: number | null = null;
  let ro: ResizeObserver | null = null;
  let pinching = false;

  /** 单页显示容器（类似 Visio/Excel 的页面标签切换，只渲染当前页） */
  let holder: HTMLDivElement | null = null;
  let canvas: HTMLCanvasElement | null = null;
  let imageHits: VisioImageHit[] = [];
  let renderedZoom = 0;
  let renderedOnce = false;
  /** 当前页是否仍有异步图片尚未加载完成 */
  let imagePending = false;

  let tabsEl: HTMLDivElement | null = null;
  const tabEls: HTMLDivElement[] = [];

  const root = document.createElement("div");
  root.className = "openloom-fileviewer-visio";
  root.style.cssText = `position:relative;display:flex;flex-direction:column;width:100%;height:100%;min-height:0;background:${BG_COLOR};`;

  const toolbar = document.createElement("div");
  toolbar.className = "openloom-fileviewer-visio-toolbar";

  const zoomSelect = document.createElement("select");
  zoomSelect.setAttribute("aria-label", "缩放比例");
  for (const [label, value] of [
    ["适应窗口", "fit"],
    ["50%", "0.5"],
    ["75%", "0.75"],
    ["100%", "1"],
    ["125%", "1.25"],
    ["150%", "1.5"],
    ["200%", "2"],
    ["300%", "3"]
  ] as const) {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = label;
    zoomSelect.appendChild(opt);
  }
  zoomSelect.value = "1";

  const hint = document.createElement("span");
  hint.className = "openloom-fileviewer-visio-hint";
  hint.textContent = "← → 切换页面 · 双击图片放大";

  toolbar.append(zoomSelect, hint);

  const pageLoading = createLoadingIndicator({ variant: "floating", label: "正在渲染页面…" });

  const scroll = document.createElement("div");
  scroll.className = "openloom-fileviewer-visio-scroll";
  scroll.style.cssText = "flex:1 1 auto;min-height:0;overflow:auto;box-sizing:border-box;";

  const pages = doc.pages;
  const tabsBar = document.createElement("div");
  tabsBar.className = "openloom-fileviewer-visio-tabs";
  tabsEl = tabsBar;

  root.append(toolbar, scroll);
  if (pages.length > 0) root.appendChild(tabsBar);
  host.container.appendChild(root);

  if (current >= pages.length) current = 0;

  const warned = new Set<string>();
  const warnOnce = (code: string, message: string): void => {
    const k = `${code}|${message}`;
    if (warned.has(k)) return;
    warned.add(k);
    host.warn(code, message);
  };

  const imageEntries = new Map<string, ImageEntry>();
  const pendingImgs: HTMLImageElement[] = [];
  /** 本次页面渲染是否遇到仍在加载中的图片 */
  let renderHadPending = false;

  function setPageLoading(show: boolean): void {
    if (show) {
      if (pageLoading.element.parentNode !== root) root.appendChild(pageLoading.element);
    } else if (pageLoading.element.parentNode) {
      pageLoading.element.parentNode.removeChild(pageLoading.element);
    }
  }

  function refreshPageLoading(): void {
    setPageLoading(imagePending);
  }

  function resolveImage(assetId: string): CanvasImageSource | null {
    const existing = imageEntries.get(assetId);
    if (existing) {
      if (existing.state === "loading") renderHadPending = true;
      return existing.state === "ready" ? existing.source : null;
    }
    const asset = doc.images[assetId];
    if (!asset) {
      imageEntries.set(assetId, { state: "error" });
      warnOnce("visio.image", "嵌入图片资源缺失，已跳过");
      return null;
    }
    const mime = (asset.mime || "").toLowerCase();
    try {
      if (mime === "image/x-emf" || mime === "image/x-wmf") {
        const canvas = renderMetafileToCanvas(asset.data, 0, 0, {
          onWarn: (code, message) => warnOnce(code, message)
        });
        if (canvas) {
          imageEntries.set(assetId, { state: "ready", source: canvas });
          return canvas;
        }
        imageEntries.set(assetId, { state: "error" });
        warnOnce("visio.image", "图元文件解析失败，已跳过");
        return null;
      }
      if (mime === "image/x-pict") {
        const canvas = renderPictToCanvas(asset.data, 0, 0, {
          onWarn: (code, message) => warnOnce(code, message)
        });
        if (canvas) {
          imageEntries.set(assetId, { state: "ready", source: canvas });
          return canvas;
        }
        imageEntries.set(assetId, { state: "error" });
        warnOnce("visio.image", "PICT 图元文件解析失败，已跳过");
        return null;
      }
      if (mime === "image/tiff") {
        const raster = decodeTiff(asset.data);
        const canvas = raster ? rasterToCanvas(raster) : null;
        if (canvas) {
          imageEntries.set(assetId, { state: "ready", source: canvas });
          return canvas;
        }
        imageEntries.set(assetId, { state: "error" });
        warnOnce("visio.image", "TIFF 图片解码失败，已跳过");
        return null;
      }
      if (mime === "image/bmp") {
        const raster = decodeBmp(asset.data);
        const canvas = raster ? rasterToCanvas(raster) : null;
        if (canvas) {
          imageEntries.set(assetId, { state: "ready", source: canvas });
          return canvas;
        }
        imageEntries.set(assetId, { state: "error" });
        warnOnce("visio.image", "BMP 图片解码失败，已跳过");
        return null;
      }
    } catch {
      imageEntries.set(assetId, { state: "error" });
      warnOnce("visio.image", "嵌入图片解码失败，已跳过");
      return null;
    }

    // PNG/JPEG/GIF/WebP/SVG 等：异步通过 img 解码
    imageEntries.set(assetId, { state: "loading" });
    renderHadPending = true;
    const url = host.assets.resolve(asset.data, asset.mime || "image/png");
    if (!url) {
      imageEntries.set(assetId, { state: "error" });
      warnOnce("visio.image", "当前环境无法创建图像地址，嵌入图片已跳过");
      return null;
    }
    const img = document.createElement("img");
    img.alt = "";
    img.decoding = "async";
    pendingImgs.push(img);
    img.onload = () => {
      const idx = pendingImgs.indexOf(img);
      if (idx >= 0) pendingImgs.splice(idx, 1);
      if (destroyed || host.signal.aborted) return;
      imageEntries.set(assetId, { state: "ready", source: img });
      scheduleRepaint();
    };
    img.onerror = () => {
      const idx = pendingImgs.indexOf(img);
      if (idx >= 0) pendingImgs.splice(idx, 1);
      if (destroyed) return;
      imageEntries.set(assetId, { state: "error" });
      warnOnce("visio.image", "嵌入图片解码失败，已跳过");
      scheduleRepaint();
    };
    img.src = url;
    return null;
  }

  function updateTabs(): void {
    if (!tabsEl) return;
    for (let i = 0; i < tabEls.length; i++) {
      const tab = tabEls[i];
      const active = i === current;
      if (active) tab.classList.add("is-active");
      else tab.classList.remove("is-active");
      tab.setAttribute("aria-selected", active ? "true" : "false");
      tab.tabIndex = active ? 0 : -1;
    }
    const activeTab = tabEls[current];
    if (activeTab && tabsEl.clientWidth > 0) {
      const left = activeTab.offsetLeft;
      const right = left + activeTab.offsetWidth;
      if (left < tabsEl.scrollLeft) tabsEl.scrollLeft = left;
      else if (right > tabsEl.scrollLeft + tabsEl.clientWidth) tabsEl.scrollLeft = right - tabsEl.clientWidth;
    }
  }

  function canvasScaleFor(w: number, h: number): number {
    const dpr =
      typeof window !== "undefined" && window.devicePixelRatio ? Math.min(Math.max(window.devicePixelRatio, 1), 2) : 1;
    const pixels = w * h;
    if (!(pixels > 0)) return dpr;
    const maxPixels = isMobileViewport() ? MAX_CANVAS_PIXELS : MAX_CANVAS_PIXELS_DESKTOP;
    const cap = Math.min(Math.sqrt(maxPixels / pixels), MAX_CANVAS_EDGE / Math.max(w, h));
    return Math.max(0.5, Math.min(dpr, cap));
  }

  function pageBaseSize(page: VisioPage): { w: number; h: number } {
    return { w: Math.max(1, page.width), h: Math.max(1, page.height) };
  }

  function availableSpace(): { w: number; h: number } {
    const pad = scrollPadding(scroll);
    return {
      w: scroll.clientWidth > 0 ? scroll.clientWidth - pad.x : 0,
      h: scroll.clientHeight > 0 ? scroll.clientHeight - pad.y : 0
    };
  }

  function currentZoom(): number {
    if (pages.length === 0) return 1;
    if (zoomMode !== "fit") return zoomMode;
    const avail = availableSpace();
    const s = pageBaseSize(pages[Math.max(0, Math.min(pages.length - 1, current))]);
    const zw = avail.w > 0 ? avail.w / s.w : Infinity;
    const zh = avail.h > 0 ? avail.h / s.h : Infinity;
    const z = Math.min(zw, zh);
    return isFinite(z) && z > 0 ? Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z)) : 1;
  }

  function initDefaultZoom(): void {
    if (zoomInitialized || pages.length === 0) return;
    const avail = availableSpace();
    if (!isMobileViewport() && !(avail.w > 0 && avail.h > 0)) return;
    const s = pageBaseSize(pages[Math.max(0, Math.min(pages.length - 1, current))]);
    zoomInitialized = true;
    zoomMode = shouldDefaultFit(
      { width: s.w, height: s.h },
      { width: avail.w, height: avail.h }
    )
      ? "fit"
      : 1;
    syncZoomSelect(zoomSelect, zoomMode);
  }

  /** 按文件保存的视口中心定位滚动位置；容器尚无布局尺寸时保留到下次 resize */
  function applyPendingView(): void {
    if (!pendingView || !holder) return;
    const avail = availableSpace();
    if (!(avail.w > 0 && avail.h > 0)) return;
    const z = currentZoom();
    const left = holder.offsetLeft + pendingView.x * z - scroll.clientWidth / 2;
    const top = holder.offsetTop + pendingView.y * z - scroll.clientHeight / 2;
    pendingView = null;
    scroll.scrollLeft = Math.max(0, left);
    scroll.scrollTop = Math.max(0, top);
  }

  /** 仅更新页面容器与画布的 CSS 尺寸（捏合过程中手势即时生效，不重绘像素） */
  function applyZoom(): void {
    if (pages.length === 0) return;
    const page = pages[Math.max(0, Math.min(pages.length - 1, current))];
    if (!page) return;
    const z = currentZoom();
    const base = pageBaseSize(page);
    const cssW = Math.max(1, Math.round(base.w * z));
    const cssH = Math.max(1, Math.round(base.h * z));
    if (holder) {
      holder.style.width = `${cssW}px`;
      holder.style.height = `${cssH}px`;
    }
    if (canvas) {
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
    }
  }

  /** 只渲染当前页（类似 Visio/Excel 的页面标签，一次只显示一页） */
  function renderCurrentPage(): void {
    const page = pages[current];
    if (!page || destroyed) return;
    if (!holder) {
      holder = document.createElement("div");
      holder.className = "openloom-fileviewer-visio-holder";
      scroll.appendChild(holder);
    }
    const z = currentZoom();
    const base = pageBaseSize(page);
    const cssW = Math.max(1, Math.round(base.w * z));
    const cssH = Math.max(1, Math.round(base.h * z));
    holder.style.width = `${cssW}px`;
    holder.style.height = `${cssH}px`;
    let ctx: CanvasRenderingContext2D | null = null;
    if (!canvas) {
      clearChildren(holder);
      const created = createScaledCanvas(cssW, cssH, { scale: canvasScaleFor(cssW, cssH) });
      canvas = created.canvas;
      ctx = created.ctx;
      holder.appendChild(canvas);
    } else {
      const scale = canvasScaleFor(cssW, cssH);
      canvas.width = Math.max(1, Math.round(cssW * scale));
      canvas.height = Math.max(1, Math.round(cssH * scale));
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      ctx = canvas.getContext("2d");
      if (!ctx) throw new OpenLoomFileViewerError("PARSE_FAILED", "当前环境不支持 Canvas 2D 渲染");
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
    }
    const hits: VisioImageHit[] = [];
    imageHits = hits;
    renderedOnce = true;
    renderedZoom = z;
    renderHadPending = false;
    ctx.save();
    try {
      ctx.scale(z, z);
      ctx.fillStyle = page.background || "#ffffff";
      ctx.fillRect(0, 0, page.width, page.height);
      drawCommands(ctx, page.commands, {
        host,
        imageEntries,
        warnOnce,
        isDestroyed: () => destroyed,
        resolveImage,
        zoom: z,
        imageHits: hits
      });
    } catch {
      warnOnce("visio.render", "页面渲染失败，已显示空白页");
    }
    ctx.restore();
    imagePending = renderHadPending;
    refreshPageLoading();
  }

  function repaintStale(): void {
    if (destroyed || pinching || pages.length === 0) return;
    const z = currentZoom();
    if (!renderedOnce || Math.abs(renderedZoom - z) > 1e-6 || imagePending) renderCurrentPage();
    refreshPageLoading();
  }

  function scheduleRepaint(): void {
    if (destroyed || pinching) return;
    if (frameHandle !== null) return;
    if (typeof requestAnimationFrame === "function") {
      frameHandle = requestAnimationFrame(() => {
        frameHandle = null;
        repaintStale();
      });
    } else {
      repaintStale();
    }
  }

  function go(delta: number): void {
    if (pages.length === 0) return;
    goTo(current + delta);
  }

  function goTo(index: number): void {
    if (pages.length === 0) return;
    const next = Math.max(0, Math.min(pages.length - 1, Math.trunc(index)));
    if (next === current && renderedOnce) {
      updateTabs();
      return;
    }
    current = next;
    pendingView = null;
    updateTabs();
    scroll.scrollTop = 0;
    scroll.scrollLeft = 0;
    renderedOnce = false;
    renderCurrentPage();
  }

  function openImageAt(hit: VisioImageHit, pageIndex: number): void {
    const entry = imageEntries.get(hit.asset);
    const asset = doc.images[hit.asset];
    let source: ImageLightboxSource | null = null;
    if (entry && entry.state === "ready") {
      source = entry.source;
    } else if (asset) {
      source = { data: asset.data, mime: asset.mime, width: asset.width, height: asset.height };
    }
    if (!source) return;
    const pageText = pages.length > 1 ? ` · 第 ${pageIndex + 1} 页` : "";
    openImageLightbox({ source, title: `图片预览${pageText}` });
  }

  const onScrollDblClick = (e: MouseEvent): void => {
    if (destroyed || pages.length === 0 || !holder) return;
    const target = e.target as Element | null;
    if (!target || typeof target.closest !== "function") return;
    if (!target.closest(".openloom-fileviewer-visio-holder")) return;
    if (imageHits.length === 0) return;
    const rect = holder.getBoundingClientRect();
    if (!(rect.width > 0) || !(rect.height > 0)) return;
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    for (let i = imageHits.length - 1; i >= 0; i--) {
      if (pointInQuad(imageHits[i].points, x, y)) {
        openImageAt(imageHits[i], current);
        return;
      }
    }
  };
  scroll.addEventListener("dblclick", onScrollDblClick);

  zoomSelect.addEventListener("change", () => {
    const v = zoomSelect.value;
    if (v !== "fit" && !isFinite(parseFloat(v))) {
      syncZoomSelect(zoomSelect, zoomMode);
      return;
    }
    zoomInitialized = true;
    pendingView = null;
    zoomMode = v === "fit" ? "fit" : parseFloat(v);
    applyZoom();
    syncZoomSelect(zoomSelect, zoomMode);
    repaintStale();
  });

  // 防 Android Chrome 等浏览器在文档区横向滑到边缘继续滑时触发「右滑返回上一页」；不影响纵向滚动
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

  /** 缩放锚点容器：单页模式下即当前页 holder */
  function pageHolderAt(): HTMLElement {
    return holder || scroll;
  }

  const detachPinch = attachPinchZoom({
    target: scroll,
    enabled: () => !destroyed && pages.length > 0,
    getZoom: () => currentZoom(),
    minZoom: MIN_ZOOM,
    maxZoom: MAX_ZOOM,
    onStart: () => {
      pinching = true;
    },
    onZoom: (next, info) => {
      if (destroyed || pages.length === 0) return;
      const anchor = pageHolderAt();
      zoomAroundContent(scroll, anchor, info.clientX, info.clientY, () => {
        zoomInitialized = true;
        pendingView = null;
        zoomMode = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
        applyZoom();
        syncZoomSelect(zoomSelect, zoomMode);
      });
    },
    onEnd: () => {
      pinching = false;
      if (destroyed) return;
      repaintStale();
    }
  });

  const detachWheelZoom = attachCtrlWheelZoom({
    target: scroll,
    enabled: () => !destroyed && pages.length > 0,
    getZoom: () => currentZoom(),
    minZoom: MIN_ZOOM,
    maxZoom: MAX_ZOOM,
    onZoom: info => {
      if (destroyed || pages.length === 0) return;
      const anchor = pageHolderAt();
      zoomAroundContent(scroll, anchor, info.clientX, info.clientY, () => {
        zoomInitialized = true;
        pendingView = null;
        zoomMode = info.zoom;
        applyZoom();
        syncZoomSelect(zoomSelect, zoomMode);
      });
      repaintStale();
    }
  });

  const onKeyDown = (e: KeyboardEvent): void => {
    if (destroyed) return;
    const target = e.target as HTMLElement | null;
    if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
    if (e.key === "ArrowLeft" || e.key === "PageUp") go(-1);
    else if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") go(1);
  };
  if (typeof window !== "undefined") window.addEventListener("keydown", onKeyDown);

  const onResize = (): void => {
    if (destroyed || pinching) return;
    if (!zoomInitialized) initDefaultZoom();
    applyZoom();
    repaintStale();
    applyPendingView();
  };
  if (typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(onResize);
    ro.observe(scroll);
  } else if (typeof window !== "undefined") {
    window.addEventListener("resize", onResize);
  }

  function build(): void {
    if (destroyed) return;
    if (frameHandle !== null && frameHandle >= 0 && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(frameHandle);
    }
    frameHandle = null;
    clearChildren(scroll);
    holder = null;
    canvas = null;
    imageHits = [];
    renderedOnce = false;
    renderedZoom = 0;
    imagePending = false;
    clearChildren(tabsBar);
    tabEls.length = 0;
    current = 0;
    zoomMode = 1;
    zoomInitialized = false;
    pendingView = null;
    if (pages.length === 0) {
      const emptyHolder = document.createElement("div");
      emptyHolder.className = "openloom-fileviewer-visio-holder openloom-fileviewer-visio-holder-empty";
      emptyHolder.style.cssText =
        "margin:0 auto;padding:48px 32px;background:#fff;box-shadow:0 1px 3px rgba(16,24,40,0.12), 0 6px 18px rgba(16,24,40,0.10);";
      const empty = document.createElement("div");
      empty.className = "openloom-fileviewer-visio-empty";
      empty.textContent = "没有可显示的页面";
      emptyHolder.appendChild(empty);
      scroll.appendChild(emptyHolder);
      setPageLoading(false);
      return;
    }
    pages.forEach((page, i) => {
      const tab = document.createElement("div");
      tab.className = "openloom-fileviewer-visio-tab";
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-label", page.name || `Page-${i + 1}`);
      tab.textContent = page.name || `Page-${i + 1}`;
      tab.addEventListener("click", () => {
        if (!destroyed) goTo(i);
      });
      tabEls.push(tab);
      tabsBar.appendChild(tab);
    });
    const initial = doc.initialView;
    if (initial) {
      current = Math.max(0, Math.min(pages.length - 1, Math.trunc(initial.pageIndex) || 0));
      if (initial.zoom !== undefined && Number.isFinite(initial.zoom) && initial.zoom > 0) {
        zoomMode = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, initial.zoom));
        zoomInitialized = true;
        syncZoomSelect(zoomSelect, zoomMode);
      }
      if (
        initial.centerX !== undefined &&
        initial.centerY !== undefined &&
        Number.isFinite(initial.centerX) &&
        Number.isFinite(initial.centerY)
      ) {
        pendingView = { x: initial.centerX, y: initial.centerY };
      }
    }
    updateTabs();
    initDefaultZoom();
    applyZoom();
    renderCurrentPage();
    refreshPageLoading();
    applyPendingView();
  }

  function cleanup(): void {
    if (ro) {
      ro.disconnect();
      ro = null;
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
    }
    scroll.removeEventListener("touchstart", onTouchStart);
    scroll.removeEventListener("touchmove", onTouchMove);
    scroll.removeEventListener("dblclick", onScrollDblClick);
    detachPinch();
    detachWheelZoom();
    if (frameHandle !== null && frameHandle >= 0 && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(frameHandle);
    }
    frameHandle = null;
    for (const img of pendingImgs) {
      img.onload = null;
      img.onerror = null;
      img.src = "";
    }
    pendingImgs.length = 0;
    imageEntries.clear();
    imageHits = [];
    tabEls.length = 0;
    tabsEl = null;
    holder = null;
    canvas = null;
    pageLoading.destroy();
  }

  return {
    render() {
      build();
    },
    resize() {
      if (destroyed) return;
      if (!zoomInitialized) initDefaultZoom();
      applyZoom();
      repaintStale();
      applyPendingView();
    },
    destroy() {
      destroyed = true;
      cleanup();
      root.remove();
    }
  };
}
