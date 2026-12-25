/** CAD 图纸渲染器：工具栏缩放、拖动平移、视口裁剪、按样式合批绘制、文字系统字体近似 */
import {
  attachCtrlWheelZoom,
  attachPinchZoom,
  paintPath,
  syncZoomSelect,
  type PathCmd,
  type RenderHost,
  type Renderer
} from "@open-loom.com/fileviewer-core";
import { rgbToCss } from "./aci";
import type { CadDoc, CadShape, CadText, CadView } from "./model";
import { createGlLayer, type GlSceneLayer } from "./webgl";
import { CAD_FONT_FAMILY } from "./webgl-text";

const STYLE_ID = "openloom-fileviewer-cad-style";
// CAD 模型空间默认黑底，ACI 7（黑白自适应）按白线显示
const BG_COLOR = "#000000";
const PAD = 16;
const MIN_ZOOM = 0.1;
const MAX_ZOOM = Number.POSITIVE_INFINITY;

type Ctx = CanvasRenderingContext2D;

function viewDpr(): number {
  if (typeof window === "undefined" || !window.devicePixelRatio) return 1;
  return Math.min(Math.max(window.devicePixelRatio, 1), 2);
}

function ensureStyle(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.openloom-fileviewer-cad { position:relative; display:flex; flex-direction:column; width:100%; height:100%; min-height:0; background:#000; font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; }
.openloom-fileviewer-cad-toolbar { flex:0 0 auto; display:flex; align-items:center; flex-wrap:wrap; padding:3px 12px 3px 8px; background:#fff; border-bottom:1px solid #dfe3ea; font-size:12px; line-height:1.2; color:#1c2430; -webkit-user-select:none; user-select:none; }
.openloom-fileviewer-cad-toolbar > * { margin:3px 8px 3px 0; }
.openloom-fileviewer-cad-toolbar select { height:28px; padding:0 4px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; }
.openloom-fileviewer-cad-toolbar button { height:28px; padding:0 12px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; cursor:pointer; }
.openloom-fileviewer-cad-toolbar button:hover:not(:disabled) { border-color:#1a6dff; color:#1a6dff; background:#eaf1ff; }
.openloom-fileviewer-cad-hint { margin-left:auto; color:#98a2b3; font-size:11px; }
.openloom-fileviewer-cad-notice { flex:0 0 auto; padding:4px 12px; background:#fff8e6; border-bottom:1px solid #f0e0b0; color:#8a6d1a; font-size:12px; line-height:1.5; }
.openloom-fileviewer-cad-stage { position:relative; flex:1 1 auto; min-height:0; overflow:hidden; background:#000; }
.openloom-fileviewer-cad-scroll { position:absolute; inset:0; overflow:auto; -webkit-overflow-scrolling:touch; overscroll-behavior:contain; touch-action:pan-x pan-y; cursor:grab; }
.openloom-fileviewer-cad-scroll.direct { overflow:hidden; touch-action:none; }
.openloom-fileviewer-cad-scroll.dragging { cursor:grabbing; }
.openloom-fileviewer-cad-spacer { width:1px; height:1px; }
.openloom-fileviewer-cad-canvas { position:absolute; left:0; top:0; pointer-events:none; display:block; }
.openloom-fileviewer-cad-empty { position:absolute; inset:0; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:12px; color:#b8c0cc; font-size:13px; background:#000; }
.openloom-fileviewer-cad-empty img { max-width:90%; max-height:75%; object-fit:contain; box-shadow:0 1px 3px rgba(16,24,40,0.12), 0 6px 18px rgba(16,24,40,0.10); }
@media (max-width: 640px) {
  .openloom-fileviewer-cad-toolbar { padding:2px 8px 2px 4px; font-size:13px; }
  .openloom-fileviewer-cad-toolbar > * { margin:3px 6px 3px 0; }
  .openloom-fileviewer-cad-toolbar select { height:30px; font-size:13px; }
  .openloom-fileviewer-cad-hint { display:none; }
}
`;
  document.head.appendChild(style);
}

function lwToPx(lineWeight?: number): number {
  if (!lineWeight || lineWeight <= 0) return 1;
  if (lineWeight >= 150) return 3;
  if (lineWeight >= 70) return 2;
  if (lineWeight >= 35) return 1.5;
  return 1.15;
}

function drawCmds(ctx: Ctx, cmds: CadShape["cmds"]): void {
  paintPath(ctx, cmds);
}

interface StrokeGroup {
  color: number;
  css: string;
  lwPx: number;
  dash: number[] | null;
  shapes: CadShape[];
  /** 按世界网格分块合并的 Path2D 缓存（Path2D 可用时） */
  cells: (StrokeCell | null)[];
  /** 跨网格或越出网格范围的大图元，逐图元缓存 */
  big: BigStrokeItem[];
}

interface StrokeCell {
  shapes: CadShape[];
  path: Path2D | null;
}

interface BigStrokeItem {
  shape: CadShape;
  path: Path2D | null;
}

interface FillGroup {
  color: number;
  css: string;
  pattern: boolean;
  shapes: CadShape[];
  paths: (Path2D | null)[];
}

function appendCmdsToPath(path: Path2D, cmds: readonly PathCmd[]): void {
  for (const cmd of cmds) {
    switch (cmd.c) {
      case "M":
        path.moveTo(cmd.x, cmd.y);
        break;
      case "L":
        path.lineTo(cmd.x, cmd.y);
        break;
      case "C":
        path.bezierCurveTo(cmd.x1, cmd.y1, cmd.x2, cmd.y2, cmd.x, cmd.y);
        break;
      case "Q":
        path.quadraticCurveTo(cmd.x1, cmd.y1, cmd.x, cmd.y);
        break;
      case "Z":
        path.closePath();
        break;
    }
  }
}

function buildShapePath(cmds: readonly PathCmd[]): Path2D {
  const path = new Path2D();
  appendCmdsToPath(path, cmds);
  return path;
}

/** 描边网格分块数：按图元数量自适应，目标每块约 800 个图元 */
export function strokeGridSize(shapeCount: number): number {
  return Math.max(1, Math.min(32, Math.round(Math.sqrt(Math.max(0, shapeCount) / 800))));
}

/**
 * 图元归属的网格单元索引；bbox 跨网格、越出网格范围或非有限时返回 -1（归入逐图元绘制）。
 */
export function classifyStrokeCell(
  bbox: readonly [number, number, number, number],
  minX: number,
  minY: number,
  cellW: number,
  cellH: number,
  gridN: number
): number {
  if (!bbox.every(Number.isFinite)) return -1;
  const ix0 = Math.floor((bbox[0] - minX) / cellW);
  const ix1 = Math.floor((bbox[2] - minX) / cellW);
  const iy0 = Math.floor((bbox[1] - minY) / cellH);
  const iy1 = Math.floor((bbox[3] - minY) / cellH);
  if (ix0 !== ix1 || iy0 !== iy1) return -1;
  if (ix0 < 0 || ix0 >= gridN || iy0 < 0 || iy0 >= gridN) return -1;
  return iy0 * gridN + ix0;
}

/** 视口世界范围覆盖的网格索引范围；与网格无交集时返回 null */
export function visibleCellRange(
  visL: number,
  visR: number,
  visB: number,
  visT: number,
  minX: number,
  minY: number,
  cellW: number,
  cellH: number,
  gridN: number
): { ix0: number; ix1: number; iy0: number; iy1: number } | null {
  if (visR < minX || visL > minX + cellW * gridN || visT < minY || visB > minY + cellH * gridN) return null;
  const ix0 = Math.max(0, Math.min(gridN - 1, Math.floor((visL - minX) / cellW)));
  const ix1 = Math.max(0, Math.min(gridN - 1, Math.floor((visR - minX) / cellW)));
  const iy0 = Math.max(0, Math.min(gridN - 1, Math.floor((visB - minY) / cellH)));
  const iy1 = Math.max(0, Math.min(gridN - 1, Math.floor((visT - minY) / cellH)));
  if (ix0 > ix1 || iy0 > iy1) return null;
  return { ix0, ix1, iy0, iy1 };
}

function drawShapeText(ctx: Ctx, t: CadText, sx: number, sy: number, scale: number): void {
  const h = t.height * scale;
  if (!(h >= 2)) return;
  const lines = t.text.split("\n");
  ctx.save();
  ctx.translate(sx, sy);
  if (t.rotation) ctx.rotate(-t.rotation);
  const wf = t.widthFactor && t.widthFactor > 0 ? t.widthFactor : 1;
  if (wf !== 1) ctx.scale(wf, 1);
  ctx.font = `${h}px ${CAD_FONT_FAMILY}`;
  ctx.fillStyle = rgbToCss(t.color);
  ctx.textAlign = t.align;
  if (lines.length === 1) {
    ctx.textBaseline = t.valign === "top" ? "top" : t.valign === "middle" ? "middle" : t.valign === "bottom" ? "bottom" : "alphabetic";
    ctx.fillText(lines[0], 0, 0);
  } else {
    const lineH = h * 1.35;
    const totalH = lines.length * lineH;
    const top = t.valign === "top" ? 0 : t.valign === "middle" ? -totalH / 2 : -totalH;
    ctx.textBaseline = "alphabetic";
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], 0, top + i * lineH + h * 0.82);
    }
  }
  ctx.restore();
}

/**
 * 初始视图包围盒：若完整包围盒被极少数远端离群图元撑大（线性超主体 10 倍或面积超 25 倍），
 * 则以图元包围盒中心的分位数核心区为准，仅纳入中心落在扩展盒内的图元。
 * 正常带远端标题栏的图纸不会触发收缩。
 */
export function computeInitialBounds(doc: CadDoc): [number, number, number, number] {
  const raw = doc.bounds;
  const boxes: [number, number, number, number][] = [];
  for (const s of doc.shapes) {
    if (s.bbox.every(Number.isFinite)) boxes.push(s.bbox);
  }
  for (const t of doc.texts) {
    if (t.bbox.every(Number.isFinite)) boxes.push(t.bbox);
  }
  if (boxes.length < 16) return raw;
  const cxs = boxes.map((b) => (b[0] + b[2]) / 2).sort((a, b) => a - b);
  const cys = boxes.map((b) => (b[1] + b[3]) / 2).sort((a, b) => a - b);
  const quantile = (arr: number[], p: number): number => arr[Math.min(arr.length - 1, Math.max(0, Math.floor(p * arr.length)))];
  const rx0 = quantile(cxs, 0.01);
  const rx1 = quantile(cxs, 0.99);
  const ry0 = quantile(cys, 0.01);
  const ry1 = quantile(cys, 0.99);
  if (![rx0, rx1, ry0, ry1].every(Number.isFinite)) return raw;
  const pad = Math.max(rx1 - rx0, ry1 - ry0, 1);
  const lx0 = rx0 - pad;
  const lx1 = rx1 + pad;
  const ly0 = ry0 - pad;
  const ly1 = ry1 + pad;
  let fx0 = Infinity;
  let fy0 = Infinity;
  let fx1 = -Infinity;
  let fy1 = -Infinity;
  for (const b of boxes) {
    const cx = (b[0] + b[2]) / 2;
    const cy = (b[1] + b[3]) / 2;
    if (cx < lx0 || cx > lx1 || cy < ly0 || cy > ly1) continue;
    if (b[0] < fx0) fx0 = b[0];
    if (b[1] < fy0) fy0 = b[1];
    if (b[2] > fx1) fx1 = b[2];
    if (b[3] > fy1) fy1 = b[3];
  }
  if (![fx0, fy0, fx1, fy1].every(Number.isFinite) || fx0 >= fx1 || fy0 >= fy1) return raw;
  const fullW = raw[2] - raw[0];
  const fullH = raw[3] - raw[1];
  const fitW = fx1 - fx0;
  const fitH = fy1 - fy0;
  if (!(fullW > 0) || !(fullH > 0) || !(fitW > 0) || !(fitH > 0)) return raw;
  const linearRatio = Math.max(fullW / fitW, fullH / fitH);
  const areaRatio = (fullW * fullH) / (fitW * fitH);
  if (linearRatio <= 10 && areaRatio <= 25) return raw;
  return [fx0, fy0, fx1, fy1];
}

export interface SavedViewLayout {
  zoom: number;
  panX: number;
  panY: number;
}

/**
 * 按文件保存的视口换算初始缩放与平移：视口高度映射到渲染视口高度，视口中心对准视口中央。
 * 保存视口与图纸区域不相交或数据非法时返回 null，由调用方回退适应窗口。
 */
export function computeSavedViewLayout(
  view: CadView,
  bounds: readonly [number, number, number, number],
  vw: number,
  vh: number,
  baseScale: number
): SavedViewLayout | null {
  if (!(vw > 0) || !(vh > 0) || !(baseScale > 0)) return null;
  if (![view.centerX, view.centerY, view.height].every(Number.isFinite) || !(view.height > 0)) return null;
  const [minX, minY, maxX, maxY] = bounds;
  const halfW = (view.height * vw) / vh / 2;
  const halfH = view.height / 2;
  if (
    view.centerX + halfW < minX ||
    view.centerX - halfW > maxX ||
    view.centerY + halfH < minY ||
    view.centerY - halfH > maxY
  ) {
    return null;
  }
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, vh / view.height / baseScale));
  const s = baseScale * zoom;
  const cw = PAD * 2 + (maxX - minX) * s;
  const ch = PAD * 2 + (maxY - minY) * s;
  const ox = cw < vw ? (vw - cw) / 2 : 0;
  const oy = ch < vh ? (vh - ch) / 2 : 0;
  const clampPan = (v: number, content: number, size: number): number => Math.min(Math.max(v, 0), Math.max(0, content - size));
  return {
    zoom,
    panX: clampPan(PAD + ox + (view.centerX - minX) * s - vw / 2, cw, vw),
    panY: clampPan(PAD + oy + (maxY - view.centerY) * s - vh / 2, ch, vh)
  };
}

export function createCadRenderer(doc: CadDoc, host: RenderHost): Renderer {
  ensureStyle();
  let destroyed = false;

  const [bx0, by0, bx1, by1] = computeInitialBounds(doc);
  let minX = bx0;
  let maxX = bx1;
  let minY = by0;
  let maxY = by1;
  if (![minX, maxX, minY, maxY].every(Number.isFinite) || minX >= maxX || minY >= maxY) {
    if (!Number.isFinite(minX) || !Number.isFinite(maxX) || minX >= maxX) {
      minX = 0;
      maxX = 1;
    }
    if (!Number.isFinite(minY) || !Number.isFinite(maxY) || minY >= maxY) {
      minY = 0;
      maxY = 1;
    }
  }
  const worldW = maxX - minX;
  const worldH = maxY - minY;
  const layerVisible = doc.layers.map(l => l.visible);

  const root = document.createElement("div");
  root.className = "openloom-fileviewer-cad";

  const hasGraphics = doc.shapes.length > 0 || doc.texts.length > 0;
  if (!hasGraphics) {
    const empty = document.createElement("div");
    empty.className = "openloom-fileviewer-cad-empty";
    const noticeMsg = doc.notices && doc.notices.length > 0 ? doc.notices.map(n => n.message).join("；") : "图纸中没有可显示的图元";
    if (doc.preview) {
      const url = host.assets.resolve(doc.preview.data, doc.preview.mime);
      if (url) {
        const img = document.createElement("img");
        img.alt = "图纸预览缩略图";
        img.src = url;
        empty.appendChild(img);
      }
    }
    const msg = document.createElement("div");
    msg.textContent = doc.preview ? `${noticeMsg}（已显示内嵌预览缩略图）` : noticeMsg;
    empty.appendChild(msg);
    root.appendChild(empty);
    return {
      render() {
        if (destroyed) return;
        host.container.appendChild(root);
      },
      destroy() {
        destroyed = true;
        if (root.parentNode) root.parentNode.removeChild(root);
      }
    };
  }

  const toolbar = document.createElement("div");
  toolbar.className = "openloom-fileviewer-cad-toolbar";

  const zoomSelect = document.createElement("select");
  zoomSelect.setAttribute("aria-label", "缩放比例");
  for (const [label, value] of [
    ["适应窗口", "fit"],
    ["50%", "0.5"],
    ["100%", "1"],
    ["200%", "2"],
    ["400%", "4"],
    ["800%", "8"]
  ] as const) {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = label;
    zoomSelect.appendChild(opt);
  }
  zoomSelect.value = "fit";

  const hint = document.createElement("span");
  hint.className = "openloom-fileviewer-cad-hint";
  hint.textContent = `拖动平移 · 滚轮缩放 · ${doc.entityCount} 个实体`;

  const stage = document.createElement("div");
  stage.className = "openloom-fileviewer-cad-stage";
  const scroll = document.createElement("div");
  scroll.className = "openloom-fileviewer-cad-scroll";
  const spacer = document.createElement("div");
  spacer.className = "openloom-fileviewer-cad-spacer";
  const canvas = document.createElement("canvas");
  canvas.className = "openloom-fileviewer-cad-canvas";
  scroll.appendChild(spacer);
  stage.append(scroll);

  // 多行文字绘制顺序与工具栏
  toolbar.append(zoomSelect, hint);
  root.append(toolbar);
  if (doc.notices && doc.notices.length > 0) {
    const notice = document.createElement("div");
    notice.className = "openloom-fileviewer-cad-notice";
    notice.textContent = doc.notices.map(n => n.message).join("；");
    root.appendChild(notice);
  }
  root.appendChild(stage);

  // 预分组描边/填充样式，降低每帧状态切换
  const canUsePath2D = typeof Path2D === "function";
  const gridN = strokeGridSize(doc.shapes.length);
  const cellW = worldW / gridN;
  const cellH = worldH / gridN;
  const strokeGroups: StrokeGroup[] = [];
  const strokeGroupIndex = new Map<string, number>();
  const fillGroups: FillGroup[] = [];
  const fillGroupIndex = new Map<string, number>();
  for (const shape of doc.shapes) {
    if (shape.fill) {
      const key = `${shape.color}|${shape.pattern ? 1 : 0}`;
      let gi = fillGroupIndex.get(key);
      if (gi === undefined) {
        gi = fillGroups.length;
        fillGroupIndex.set(key, gi);
        fillGroups.push({ color: shape.color, css: rgbToCss(shape.color), pattern: !!shape.pattern, shapes: [], paths: [] });
      }
      fillGroups[gi].shapes.push(shape);
      fillGroups[gi].paths.push(null);
    } else {
      const lwPx = lwToPx(shape.lineWeight);
      const dashKey = shape.dash ? shape.dash.join(",") : "";
      const key = `${shape.color}|${lwPx}|${dashKey}`;
      let gi = strokeGroupIndex.get(key);
      if (gi === undefined) {
        gi = strokeGroups.length;
        strokeGroupIndex.set(key, gi);
        strokeGroups.push({
          color: shape.color,
          css: rgbToCss(shape.color),
          lwPx,
          dash: shape.dash ?? null,
          shapes: [],
          cells: new Array<StrokeCell | null>(gridN * gridN).fill(null),
          big: []
        });
      }
      strokeGroups[gi].shapes.push(shape);
    }
  }
  if (canUsePath2D) {
    for (const g of strokeGroups) {
      for (const shape of g.shapes) {
        if (!layerVisible[shape.layer]) continue;
        const cellIdx = classifyStrokeCell(shape.bbox, minX, minY, cellW, cellH, gridN);
        if (cellIdx < 0) {
          g.big.push({ shape, path: null });
          continue;
        }
        let cell = g.cells[cellIdx];
        if (!cell) {
          cell = { shapes: [], path: null };
          g.cells[cellIdx] = cell;
        }
        cell.shapes.push(shape);
      }
    }
  }

  // 尝试启用 WebGL 场景层：填充/描边/文字全部常驻 GPU，平移缩放只更新视图 uniform；失败则回退 Canvas2D
  let glLayer: GlSceneLayer | null = null;
  try {
    const strokeInputs = strokeGroups.map((g) => ({
      color: g.color,
      lwPx: g.lwPx,
      dash: g.dash,
      shapes: g.shapes.filter((s) => layerVisible[s.layer])
    }));
    const fillInputs = fillGroups.map((g) => ({
      color: g.color,
      pattern: g.pattern,
      shapes: g.shapes.filter((s) => layerVisible[s.layer])
    }));
    const visibleTexts = doc.texts.filter((t) => layerVisible[t.layer]);
    glLayer = createGlLayer({ strokes: strokeInputs, fills: fillInputs, texts: visibleTexts }, [minX, minY, maxX, maxY]);
  } catch {
    glLayer = null;
  }
  if (glLayer) {
    stage.appendChild(glLayer.canvas);
    scroll.classList.add("direct");
  } else {
    stage.appendChild(canvas);
  }

  let zoomMode: "fit" | number = "fit";
  let zoom = 1;
  let baseScale = 1;
  // WebGL 直连模式的平移量（CSS px，等价于原生滚动的 scrollLeft/scrollTop），不依赖 DOM 滚动
  let panX = 0;
  let panY = 0;

  const viewport = (): { w: number; h: number } => ({
    w: scroll.clientWidth > 0 ? scroll.clientWidth : 0,
    h: scroll.clientHeight > 0 ? scroll.clientHeight : 0
  });

  function computeBaseScale(): void {
    const { w, h } = viewport();
    if (!(w > 0) || !(h > 0)) return;
    const s = Math.min((w - PAD * 2) / worldW, (h - PAD * 2) / worldH);
    baseScale = s > 1e-9 ? s : 1e-9;
  }

  function contentSize(): { w: number; h: number; s: number } {
    const s = baseScale * zoom;
    return { w: PAD * 2 + worldW * s, h: PAD * 2 + worldH * s, s };
  }

  function centerOffsets(cw: number, ch: number, vw: number, vh: number): { ox: number; oy: number } {
    return { ox: cw < vw ? (vw - cw) / 2 : 0, oy: ch < vh ? (vh - ch) / 2 : 0 };
  }

  function updateSpacer(): void {
    if (glLayer) return;
    const { w: vw, h: vh } = viewport();
    const { w, h } = contentSize();
    spacer.style.width = `${Math.max(w, vw, 1)}px`;
    spacer.style.height = `${Math.max(h, vh, 1)}px`;
  }

  function getPanX(): number {
    return glLayer ? panX : scroll.scrollLeft;
  }

  function getPanY(): number {
    return glLayer ? panY : scroll.scrollTop;
  }

  function setPan(x: number, y: number): void {
    if (!glLayer) {
      scroll.scrollLeft = x;
      scroll.scrollTop = y;
      return;
    }
    const { w: vw, h: vh } = viewport();
    const { w: cw, h: ch } = contentSize();
    panX = Math.min(Math.max(x, 0), Math.max(0, cw - vw));
    panY = Math.min(Math.max(y, 0), Math.max(0, ch - vh));
  }

  let savedViewApplied = !doc.view;
  /** 首次获得有效视口尺寸时按文件保存的视口定位；应用过后（含判定不可信）不再重复 */
  function applySavedView(): boolean {
    if (savedViewApplied || !doc.view) return false;
    const { w: vw, h: vh } = viewport();
    if (!(vw > 0) || !(vh > 0)) return false;
    computeBaseScale();
    const layout = computeSavedViewLayout(doc.view, [minX, minY, maxX, maxY], vw, vh, baseScale);
    savedViewApplied = true;
    if (!layout) return false;
    zoom = layout.zoom;
    zoomMode = layout.zoom;
    updateSpacer();
    setPan(layout.panX, layout.panY);
    syncZoomSelect(zoomSelect, zoom);
    return true;
  }

  let rafHandle: number | null = null;
  // 高刷新率屏幕上限制连续重绘节奏，避免每帧重绘整场景把 GPU 打满
  const MIN_DRAW_INTERVAL = 9;
  let lastDrawAt = -Infinity;
  const nowMs = (): number =>
    typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
  const scheduleDraw = (): void => {
    if (destroyed) return;
    if (rafHandle !== null) return;
    if (typeof requestAnimationFrame === "function") {
      rafHandle = requestAnimationFrame(() => {
        rafHandle = null;
        if (nowMs() - lastDrawAt < MIN_DRAW_INTERVAL) {
          scheduleDraw();
          return;
        }
        draw();
      });
    } else {
      rafHandle = setTimeout(() => {
        rafHandle = null;
        draw();
      }, 16) as unknown as number;
    }
  };

  interface ViewFrame {
    s: number;
    sl: number;
    st: number;
    ox: number;
    oy: number;
    vw: number;
    vh: number;
    /** 缓存四周额外缓冲宽度（屏幕 CSS px），平移在缓冲内无需重绘 */
    bx: number;
    by: number;
  }

  // 完整渲染写入带四周缓冲的离屏画布，缩放/平移时直接从中裁剪显示
  const previewCanvas = document.createElement("canvas");
  const previewCtx = previewCanvas.getContext("2d");
  let frameState: ViewFrame | null = null;
  let settleTimer: ReturnType<typeof setTimeout> | null = null;

  function prepareCanvas(): { ctx: Ctx; vw: number; vh: number; dpr: number } | null {
    const { w: vw, h: vh } = viewport();
    if (!(vw > 0) || !(vh > 0)) return null;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const dpr = viewDpr();
    const pw = Math.max(1, Math.round(vw * dpr));
    const ph = Math.max(1, Math.round(vh * dpr));
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
      canvas.style.width = `${vw}px`;
      canvas.style.height = `${vh}px`;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, vw, vh, dpr };
  }

  function frameBuffer(vw: number, vh: number, cw: number, ch: number): { bx: number; by: number } {
    const maxX = Math.max(0, cw - vw);
    const maxY = Math.max(0, ch - vh);
    return {
      bx: maxX > 0 ? Math.min(Math.round(vw * 0.25), 512, Math.round(maxX)) : 0,
      by: maxY > 0 ? Math.min(Math.round(vh * 0.25), 512, Math.round(maxY)) : 0
    };
  }

  function hasZoomPreview(): boolean {
    return !destroyed && !!previewCtx && !!frameState && frameState.s > 0 && frameState.vw > 0 && frameState.vh > 0;
  }

  function drawZoomPreview(): boolean {
    if (!hasZoomPreview() || !frameState) return false;
    const prep = prepareCanvas();
    if (!prep) return false;
    const { ctx, vw, vh } = prep;
    const { w: cw, h: ch, s } = contentSize();
    const { ox, oy } = centerOffsets(cw, ch, vw, vh);
    const sl = scroll.scrollLeft;
    const st = scroll.scrollTop;
    ctx.fillStyle = BG_COLOR;
    ctx.fillRect(0, 0, vw, vh);

    const fs = frameState;
    const cacheW = fs.vw + fs.bx * 2;
    const cacheH = fs.vh + fs.by * 2;
    const oldBaseX = PAD - fs.sl + fs.ox + fs.bx;
    const oldBaseY = PAD - fs.st + fs.oy + fs.by;
    // 新视口可见世界范围
    const wx0 = minX + (sl - PAD - ox) / s;
    const wx1 = minX + (sl + vw - PAD - ox) / s;
    const wyT = maxY - (st - PAD - oy) / s;
    const wyB = maxY - (st + vh - PAD - oy) / s;
    // 旧缓存位图覆盖的世界范围
    const ox0 = minX + (0 - oldBaseX) / fs.s;
    const ox1 = minX + (cacheW - oldBaseX) / fs.s;
    const oyT = maxY + oldBaseY / fs.s;
    const oyB = maxY - (cacheH - oldBaseY) / fs.s;
    const x0 = Math.max(wx0, ox0);
    const x1 = Math.min(wx1, ox1);
    const yT = Math.min(wyT, oyT);
    const yB = Math.max(wyB, oyB);
    if (!(x1 > x0) || !(yT > yB)) return true;

    const scalePX = previewCanvas.width / cacheW;
    const scalePY = previewCanvas.height / cacheH;
    let sx = (oldBaseX + (x0 - minX) * fs.s) * scalePX;
    let sy = (oldBaseY + (maxY - yT) * fs.s) * scalePY;
    let sx2 = (oldBaseX + (x1 - minX) * fs.s) * scalePX;
    let sy2 = (oldBaseY + (maxY - yB) * fs.s) * scalePY;
    sx = Math.max(0, Math.floor(sx) - 1);
    sy = Math.max(0, Math.floor(sy) - 1);
    sx2 = Math.min(previewCanvas.width, Math.ceil(sx2) + 1);
    sy2 = Math.min(previewCanvas.height, Math.ceil(sy2) + 1);
    if (!(sx2 > sx) || !(sy2 > sy)) return true;
    const srcWorldX0 = minX + (sx / scalePX - oldBaseX) / fs.s;
    const srcWorldYT = maxY - (sy / scalePY - oldBaseY) / fs.s;
    const destX = PAD - sl + ox + (srcWorldX0 - minX) * s;
    const destY = PAD - st + oy + (maxY - srcWorldYT) * s;
    const destW = ((sx2 - sx) / scalePX) * (s / fs.s);
    const destH = ((sy2 - sy) / scalePY) * (s / fs.s);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(previewCanvas, sx, sy, sx2 - sx, sy2 - sy, destX, destY, destW, destH);
    return true;
  }

  let zoomPreviewRaf: number | null = null;
  function scheduleZoomPreview(): void {
    if (destroyed || zoomPreviewRaf !== null) return;
    const run = (): void => {
      zoomPreviewRaf = null;
      if (destroyed || settleTimer === null) return;
      if (!drawZoomPreview()) scheduleDraw();
    };
    if (typeof requestAnimationFrame === "function") {
      zoomPreviewRaf = requestAnimationFrame(run);
    } else {
      zoomPreviewRaf = setTimeout(run, 16) as unknown as number;
    }
  }

  function scheduleSettleDraw(): void {
    if (settleTimer !== null) clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      settleTimer = null;
      draw();
    }, 140);
  }

  function drawFills(ctx2d: Ctx, isVisible: (bbox: [number, number, number, number]) => boolean): void {
    for (const g of fillGroups) {
      ctx2d.fillStyle = g.css;
      if (g.pattern) ctx2d.globalAlpha = 0.22;
      if (canUsePath2D) {
        for (let i = 0; i < g.shapes.length; i++) {
          const shape = g.shapes[i];
          if (!layerVisible[shape.layer] || !isVisible(shape.bbox)) continue;
          let path = g.paths[i];
          if (!path) {
            path = buildShapePath(shape.cmds);
            g.paths[i] = path;
          }
          ctx2d.fill(path, "evenodd");
        }
      } else {
        for (const shape of g.shapes) {
          if (!layerVisible[shape.layer] || !isVisible(shape.bbox)) continue;
          ctx2d.beginPath();
          drawCmds(ctx2d, shape.cmds);
          ctx2d.fill("evenodd");
        }
      }
      ctx2d.globalAlpha = 1;
    }
  }

  function drawTexts(
    ctx2d: Ctx,
    s: number,
    originX: number,
    originY: number,
    isVisible: (bbox: [number, number, number, number]) => boolean
  ): void {
    const screenX = (x: number): number => originX + (x - minX) * s;
    const screenY = (y: number): number => originY + (maxY - y) * s;
    for (const t of doc.texts) {
      if (!layerVisible[t.layer]) continue;
      if (!isVisible(t.bbox)) continue;
      drawShapeText(ctx2d, t, screenX(t.x), screenY(t.y), s);
    }
  }

  function renderScene(ctx: Ctx, view: ViewFrame): void {
    const { s, sl, st, ox, oy, vw, vh, bx, by } = view;
    const cacheW = vw + bx * 2;
    const cacheH = vh + by * 2;
    ctx.fillStyle = BG_COLOR;
    ctx.fillRect(0, 0, cacheW, cacheH);

    // 可见世界范围（含四周缓冲区域）
    const visL = minX + (sl - bx - PAD - ox) / s;
    const visR = minX + (sl + vw + bx - PAD - ox) / s;
    const visT = maxY - (st - by - PAD - oy) / s;
    const visB = maxY - (st + vh + by - PAD - oy) / s;
    const slack = 4 / s;
    const visible = (bbox: [number, number, number, number]): boolean =>
      bbox[2] >= visL - slack && bbox[0] <= visR + slack && bbox[3] >= visB - slack && bbox[1] <= visT + slack;

    ctx.save();
    ctx.translate(PAD - sl + ox + bx, PAD - st + oy + by);
    ctx.scale(s, -s);
    ctx.translate(-minX, -maxY);

    drawFills(ctx, visible);

    const cellRange = canUsePath2D
      ? visibleCellRange(visL - slack, visR + slack, visB - slack, visT + slack, minX, minY, cellW, cellH, gridN)
      : null;

    // 描边
    for (const g of strokeGroups) {
      ctx.strokeStyle = g.css;
      ctx.lineWidth = g.lwPx / s;
      ctx.setLineDash(g.dash ?? []);
      ctx.lineJoin = "miter";
      ctx.lineCap = "butt";
      if (canUsePath2D) {
        if (cellRange) {
          for (let iy = cellRange.iy0; iy <= cellRange.iy1; iy++) {
            for (let ix = cellRange.ix0; ix <= cellRange.ix1; ix++) {
              const cell = g.cells[iy * gridN + ix];
              if (!cell) continue;
              let path = cell.path;
              if (!path) {
                path = new Path2D();
                for (const shape of cell.shapes) appendCmdsToPath(path, shape.cmds);
                cell.path = path;
              }
              ctx.stroke(path);
            }
          }
        }
        for (const item of g.big) {
          if (!layerVisible[item.shape.layer] || !visible(item.shape.bbox)) continue;
          const path = item.path ?? (item.path = buildShapePath(item.shape.cmds));
          ctx.stroke(path);
        }
      } else {
        ctx.beginPath();
        let any = false;
        for (const shape of g.shapes) {
          if (!layerVisible[shape.layer] || !visible(shape.bbox)) continue;
          drawCmds(ctx, shape.cmds);
          any = true;
        }
        if (any) ctx.stroke();
      }
    }
    ctx.setLineDash([]);

    ctx.restore();

    // 文字按屏幕坐标与屏幕字高绘制（避免以世界单位大字号光栅化），过小字高直接跳过
    drawTexts(ctx, s, PAD - sl + ox + bx, PAD - st + oy + by, visible);
  }

  /** WebGL 场景层路径：每帧视口实时渲染，几何常驻 GPU，缩放/平移仅更新视图 uniform */
  function drawGl(): void {
    if (!glLayer) return;
    const { w: vw, h: vh } = viewport();
    if (!(vw > 0) || !(vh > 0)) return;
    const { w: cw, h: ch, s } = contentSize();
    const { ox, oy } = centerOffsets(cw, ch, vw, vh);
    glLayer.render({
      originX: PAD - panX + ox,
      originY: PAD - panY + oy,
      scale: s,
      vw,
      vh,
      dpr: viewDpr()
    });
  }

  function draw(): void {
    if (destroyed) return;
    lastDrawAt = nowMs();
    if (glLayer) {
      drawGl();
      return;
    }
    const prep = prepareCanvas();
    if (!prep) return;
    const { ctx, vw, vh, dpr } = prep;
    const { w: cw, h: ch, s } = contentSize();
    const { ox, oy } = centerOffsets(cw, ch, vw, vh);
    const { bx, by } = frameBuffer(vw, vh, cw, ch);
    const view: ViewFrame = { s, sl: scroll.scrollLeft, st: scroll.scrollTop, ox, oy, vw, vh, bx, by };
    if (!previewCtx) {
      renderScene(ctx, { ...view, bx: 0, by: 0 });
      frameState = null;
      return;
    }
    const cacheW = vw + bx * 2;
    const cacheH = vh + by * 2;
    const cwPx = Math.max(1, Math.round(cacheW * dpr));
    const chPx = Math.max(1, Math.round(cacheH * dpr));
    if (previewCanvas.width !== cwPx || previewCanvas.height !== chPx) {
      previewCanvas.width = cwPx;
      previewCanvas.height = chPx;
    }
    previewCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    renderScene(previewCtx, view);
    ctx.fillStyle = BG_COLOR;
    ctx.fillRect(0, 0, vw, vh);
    const rx = previewCanvas.width / cacheW;
    const ry = previewCanvas.height / cacheH;
    ctx.drawImage(previewCanvas, bx * rx, by * ry, vw * rx, vh * ry, 0, 0, vw, vh);
    frameState = view;
  }

  // 平移：视图仍在缓存缓冲范围内时直接裁剪位图显示，无需重绘
  function drawPanPreview(): boolean {
    if (destroyed || !previewCtx || !frameState) return false;
    const { w: cw, h: ch, s } = contentSize();
    if (Math.abs(s - frameState.s) > 1e-9) return false;
    const prep = prepareCanvas();
    if (!prep) return false;
    const { ctx, vw, vh } = prep;
    if (frameState.vw !== vw || frameState.vh !== vh) return false;
    const { ox, oy } = centerOffsets(cw, ch, vw, vh);
    if (frameState.ox !== ox || frameState.oy !== oy) return false;
    const dx = frameState.sl - scroll.scrollLeft;
    const dy = frameState.st - scroll.scrollTop;
    if (Math.abs(dx) > frameState.bx || Math.abs(dy) > frameState.by) return false;
    const cacheW = frameState.vw + frameState.bx * 2;
    const cacheH = frameState.vh + frameState.by * 2;
    const rx = previewCanvas.width / cacheW;
    const ry = previewCanvas.height / cacheH;
    ctx.fillStyle = BG_COLOR;
    ctx.fillRect(0, 0, vw, vh);
    ctx.drawImage(previewCanvas, (frameState.bx - dx) * rx, (frameState.by - dy) * ry, vw * rx, vh * ry, 0, 0, vw, vh);
    return true;
  }

  function relayout(keepCenter: boolean): void {
    if (applySavedView()) {
      draw();
      return;
    }
    let worldCenterX = (minX + maxX) / 2;
    let worldCenterY = (minY + maxY) / 2;
    const oldS = baseScale * zoom;
    const { w: vw, h: vh } = viewport();
    if (keepCenter && vw > 0 && vh > 0) {
      const old = contentSize();
      const { ox, oy } = centerOffsets(old.w, old.h, vw, vh);
      worldCenterX = minX + (getPanX() + vw / 2 - PAD - ox) / oldS;
      worldCenterY = maxY - (getPanY() + vh / 2 - PAD - oy) / oldS;
    }
    if (zoomMode === "fit") zoom = 1;
    computeBaseScale();
    updateSpacer();
    if (keepCenter && vw > 0 && vh > 0) {
      const now = contentSize();
      const { ox, oy } = centerOffsets(now.w, now.h, vw, vh);
      setPan(
        Math.max(0, PAD + ox + (worldCenterX - minX) * now.s - vw / 2),
        Math.max(0, PAD + oy + (maxY - worldCenterY) * now.s - vh / 2)
      );
    }
    draw();
  }

  function applyZoom(targetZoom: number, anchor?: { clientX: number; clientY: number }): void {
    const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, targetZoom));
    if (Math.abs(clamped - zoom) < 1e-6) return;
    const { w: vw, h: vh } = viewport();
    let worldX = (minX + maxX) / 2;
    let worldY = (minY + maxY) / 2;
    let ax = vw / 2;
    let ay = vh / 2;
    if (vw > 0 && vh > 0) {
      const old = contentSize();
      const { ox, oy } = centerOffsets(old.w, old.h, vw, vh);
      if (anchor) {
        const rect = stage.getBoundingClientRect();
        ax = anchor.clientX - rect.left;
        ay = anchor.clientY - rect.top;
      }
      worldX = minX + (getPanX() + ax - PAD - ox) / old.s;
      worldY = maxY - (getPanY() + ay - PAD - oy) / old.s;
    }
    zoom = clamped;
    zoomMode = clamped;
    updateSpacer();
    if (vw > 0 && vh > 0) {
      const now = contentSize();
      const { ox, oy } = centerOffsets(now.w, now.h, vw, vh);
      setPan(
        Math.max(0, PAD + ox + (worldX - minX) * now.s - ax),
        Math.max(0, PAD + oy + (maxY - worldY) * now.s - ay)
      );
    }
    syncZoomSelect(zoomSelect, zoom);
    if (glLayer) {
      scheduleDraw();
      return;
    }
    if (hasZoomPreview()) {
      scheduleSettleDraw();
      scheduleZoomPreview();
    } else {
      scheduleDraw();
    }
  }

  const onZoomSelect = (): void => {
    const v = zoomSelect.value;
    if (v === "fit") {
      zoomMode = "fit";
      zoom = 1;
      relayout(true);
      syncZoomSelect(zoomSelect, "fit");
    } else {
      const n = parseFloat(v);
      if (Number.isFinite(n)) applyZoom(n);
    }
  };

  // 滚轮直接缩放（无需 Ctrl）
  const detachWheel = attachCtrlWheelZoom({
    target: scroll,
    requireCtrl: false,
    getZoom: () => zoomMode === "fit" ? 1 : zoom,
    minZoom: MIN_ZOOM,
    maxZoom: MAX_ZOOM,
    step: 0.5,
    stepMode: "multiplicative",
    onZoom: info => applyZoom(info.zoom, { clientX: info.clientX, clientY: info.clientY })
  });

  // 双指捏合（移动端）
  const detachPinch = attachPinchZoom({
    target: scroll,
    getZoom: () => (zoomMode === "fit" ? 1 : zoom),
    minZoom: MIN_ZOOM,
    maxZoom: MAX_ZOOM,
    onZoom: (z, info) => applyZoom(z, { clientX: info.clientX, clientY: info.clientY })
  });

  // 鼠标/单指拖拽平移（GL 直连模式下直接更新平移量，不经过原生滚动）
  let drag: { pointerId: number; x: number; y: number; px: number; py: number } | null = null;
  const activePointers = new Set<number>();
  const onPointerDown = (e: PointerEvent): void => {
    activePointers.add(e.pointerId);
    if (activePointers.size > 1) {
      endDrag(e);
      return;
    }
    if (!glLayer && e.pointerType === "touch") return;
    if (!glLayer && e.button !== 0) return;
    if (glLayer && e.pointerType === "mouse" && e.button !== 0) return;
    drag = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, px: getPanX(), py: getPanY() };
    scroll.classList.add("dragging");
    try {
      scroll.setPointerCapture(e.pointerId);
    } catch {
      /* 忽略不支持指针捕获的环境 */
    }
  };
  const onPointerMove = (e: PointerEvent): void => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const prevX = getPanX();
    const prevY = getPanY();
    setPan(drag.px - (e.clientX - drag.x), drag.py - (e.clientY - drag.y));
    if (glLayer && (panX !== prevX || panY !== prevY)) scheduleDraw();
  };
  const endDrag = (e: PointerEvent): void => {
    activePointers.delete(e.pointerId);
    if (!drag || e.pointerId !== drag.pointerId) return;
    drag = null;
    scroll.classList.remove("dragging");
  };

  const onScroll = (): void => {
    if (glLayer) {
      scheduleDraw();
      return;
    }
    // 缩放交互引发的滚动先维持位图预览，防抖结束后再高清重绘
    if (settleTimer !== null) return;
    if (drawPanPreview()) return;
    scheduleDraw();
  };
  scroll.addEventListener("scroll", onScroll, { passive: true });
  scroll.addEventListener("pointerdown", onPointerDown);
  scroll.addEventListener("pointermove", onPointerMove);
  scroll.addEventListener("pointerup", endDrag);
  scroll.addEventListener("pointercancel", endDrag);
  zoomSelect.addEventListener("change", onZoomSelect);

  let ro: ResizeObserver | null = null;
  if (typeof ResizeObserver === "function") {
    ro = new ResizeObserver(() => {
      if (destroyed) return;
      relayout(true);
    });
    ro.observe(stage);
  }
  const onWindowResize = (): void => {
    relayout(true);
  };
  window.addEventListener("resize", onWindowResize);

  return {
    render(): void {
      if (destroyed) return;
      host.container.appendChild(root);
      if (!applySavedView()) {
        computeBaseScale();
        updateSpacer();
        syncZoomSelect(zoomSelect, zoomMode === "fit" ? "fit" : zoom);
      }
      scheduleDraw();
    },
    resize(): void {
      relayout(true);
    },
    destroy(): void {
      destroyed = true;
      if (rafHandle !== null) {
        if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafHandle);
        rafHandle = null;
      }
      if (settleTimer !== null) {
        clearTimeout(settleTimer);
        settleTimer = null;
      }
      if (zoomPreviewRaf !== null) {
        if (typeof requestAnimationFrame === "function") cancelAnimationFrame(zoomPreviewRaf);
        else clearTimeout(zoomPreviewRaf);
        zoomPreviewRaf = null;
      }
      detachWheel();
      detachPinch();
      scroll.removeEventListener("scroll", onScroll);
      scroll.removeEventListener("pointerdown", onPointerDown);
      scroll.removeEventListener("pointermove", onPointerMove);
      scroll.removeEventListener("pointerup", endDrag);
      scroll.removeEventListener("pointercancel", endDrag);
      zoomSelect.removeEventListener("change", onZoomSelect);
      window.removeEventListener("resize", onWindowResize);
      if (ro) ro.disconnect();
      if (glLayer) {
        glLayer.destroy();
        glLayer = null;
      }
      if (root.parentNode) root.parentNode.removeChild(root);
    }
  };
}
