/** 图元文件绘制：把 MetafileCommand 状态机回放到 Canvas 2D 上下文 */
import type {
  MetafileCommand,
  MetafileInfo,
  MetafileRect,
  MetafileTransform,
  RenderMetafileOptions
} from "./types";
import { ETO_CLIPPED, ETO_OPAQUE } from "./types";
import { decodeBase64, colorRefToCss, round2 } from "./util";
import { isEmf, parseEmf } from "./emf";
import { isWmf, parseWmf } from "./wmf";
import { decodeDib, rasterToCanvas } from "../render/bitmap";

interface PenDef {
  style: number;
  width: number;
  color: number;
}

interface BrushDef {
  style: number;
  color: number;
}

interface FontDef {
  height: number;
  weight: number;
  italic: boolean;
  underline: boolean;
  strikeOut: boolean;
  charset: number;
  faceName: string;
}

interface PaintState {
  pen: PenDef;
  brush: BrushDef;
  font: FontDef;
  textColor: number;
  bkColor: number;
  bkMode: number;
  textAlign: number;
  polyFillMode: number;
  world: MetafileTransform;
  windowOrg: { x: number; y: number };
  windowExt: { cx: number; cy: number };
  viewportOrg: { x: number; y: number };
  viewportExt: { cx: number; cy: number };
  mapMode: number;
  windowExtSet: boolean;
  viewportOrgSet: boolean;
  viewportExtSet: boolean;
  curX: number;
  curY: number;
}

/** GDI 默认 DC 状态（BLACK_PEN / WHITE_BRUSH / 12px 常规字体 / OPAQUE 背景模式） */
function createState(): PaintState {
  return {
    pen: { style: 0, width: 1, color: 0x000000 },
    brush: { style: 0, color: 0xffffff },
    font: { height: -12, weight: 400, italic: false, underline: false, strikeOut: false, charset: 0, faceName: "Arial" },
    textColor: 0x000000,
    bkColor: 0xffffff,
    bkMode: 2,
    textAlign: 0,
    polyFillMode: 1,
    world: { m11: 1, m12: 0, m21: 0, m22: 1, dx: 0, dy: 0 },
    windowOrg: { x: 0, y: 0 },
    windowExt: { cx: 1, cy: 1 },
    viewportOrg: { x: 0, y: 0 },
    viewportExt: { cx: 1, cy: 1 },
    mapMode: 1,
    windowExtSet: false,
    viewportOrgSet: false,
    viewportExtSet: false,
    curX: 0,
    curY: 0
  };
}

function cloneState(s: PaintState): PaintState {
  return {
    pen: { ...s.pen },
    brush: { ...s.brush },
    font: { ...s.font },
    textColor: s.textColor,
    bkColor: s.bkColor,
    bkMode: s.bkMode,
    textAlign: s.textAlign,
    polyFillMode: s.polyFillMode,
    world: { ...s.world },
    windowOrg: { ...s.windowOrg },
    windowExt: { ...s.windowExt },
    viewportOrg: { ...s.viewportOrg },
    viewportExt: { ...s.viewportExt },
    mapMode: s.mapMode,
    windowExtSet: s.windowExtSet,
    viewportOrgSet: s.viewportOrgSet,
    viewportExtSet: s.viewportExtSet,
    curX: s.curX,
    curY: s.curY
  };
}

/** 映射模式对应的物理换算系数（逻辑单位 → px，按 96dpi 近似；负值表示 y 轴向上） */
function mapModeFactor(mode: number): { mx: number; my: number } {
  switch (mode) {
    case 2: // MM_LOMETRIC（0.1mm）
      return { mx: (0.1 * 96) / 25.4, my: -(0.1 * 96) / 25.4 };
    case 3: // MM_HIMETRIC（0.01mm）
      return { mx: (0.01 * 96) / 25.4, my: -(0.01 * 96) / 25.4 };
    case 4: // MM_LOENGLISH（0.01inch）
      return { mx: 0.01 * 96, my: -0.01 * 96 };
    case 5: // MM_HIENGLISH（0.001inch）
      return { mx: 0.001 * 96, my: -0.001 * 96 };
    case 6: // MM_TWIPS（1/1440inch）
      return { mx: 96 / 1440, my: -96 / 1440 };
    default: // MM_TEXT(1) / MM_ISOTROPIC(7) / MM_ANISOTROPIC(8)
      return { mx: 1, my: 1 };
  }
}

/** 矩阵组合：结果变换先应用 right，再应用 left（变换定义 x' = m11*x + m21*y + dx，y' = m12*x + m22*y + dy） */
function multiplyXform(left: MetafileTransform, right: MetafileTransform): MetafileTransform {
  return {
    m11: left.m11 * right.m11 + left.m21 * right.m12,
    m12: left.m12 * right.m11 + left.m22 * right.m12,
    m21: left.m11 * right.m21 + left.m21 * right.m22,
    m22: left.m12 * right.m21 + left.m22 * right.m22,
    dx: left.m11 * right.dx + left.m21 * right.dy + left.dx,
    dy: left.m12 * right.dx + left.m22 * right.dy + left.dy
  };
}

/** 坐标映射器：把记录中的逻辑坐标（经 world 变换、map mode、window/viewport 映射）换算到图元逻辑尺寸空间 */
function createMapper(bounds: MetafileRect, devScaleX: number, devScaleY: number, isWmf: boolean) {
  const bx = bounds.left;
  const by = bounds.top;
  const boundsW = bounds.right - bounds.left;
  const boundsH = bounds.bottom - bounds.top;
  const page = (state: PaintState): { sx: number; sy: number; mx: number; my: number; ox: number; oy: number } => {
    const f = mapModeFactor(state.mapMode);
    let sx = 1;
    let sy = 1;
    let ox = state.viewportOrg.x;
    let oy = state.viewportOrg.y;
    if (isWmf && state.windowExtSet && (state.mapMode === 1 || state.mapMode === 7 || state.mapMode === 8)) {
      // WMF 的 SETWINDOWORG/EXT 在默认 MM_TEXT 或各向异性模式下定义逻辑窗口到内容边界（placeable bbox）的映射；
      // 未显式设置视口时以 bbox 为默认视口（只给 WINDOWEXT 不给 VIEWPORTEXT 的导出文件据此铺满画布），负 windowExt 据此翻转坐标轴。
      const vpCx = state.viewportExtSet ? state.viewportExt.cx : boundsW;
      const vpCy = state.viewportExtSet ? state.viewportExt.cy : boundsH;
      if (!state.viewportOrgSet) {
        ox = bx;
        oy = by;
      }
      sx = state.windowExt.cx !== 0 && vpCx !== 0 ? vpCx / state.windowExt.cx : state.windowExt.cx < 0 ? -1 : 1;
      sy = state.windowExt.cy !== 0 && vpCy !== 0 ? vpCy / state.windowExt.cy : state.windowExt.cy < 0 ? -1 : 1;
    } else if (state.mapMode === 7 || state.mapMode === 8) {
      // 只有各向异性/各向同性映射模式才使用 window/viewport 范围的比例（MM_TEXT 与物理映射模式下 GDI 忽略窗口范围）
      if (state.windowExt.cx !== 0 && state.viewportExt.cx !== 0) sx = state.viewportExt.cx / state.windowExt.cx;
      else if (state.windowExt.cx < 0) sx = -1;
      if (state.windowExt.cy !== 0 && state.viewportExt.cy !== 0) sy = state.viewportExt.cy / state.windowExt.cy;
      else if (state.windowExt.cy < 0) sy = -1;
    }
    return { sx, sy, mx: f.mx, my: f.my, ox, oy };
  };
  return {
    map(state: PaintState, x: number, y: number): [number, number] {
      const w = state.world;
      const xw = w.m11 * x + w.m21 * y + w.dx;
      const yw = w.m12 * x + w.m22 * y + w.dy;
      const p = page(state);
      const xp = (xw - state.windowOrg.x) * p.mx * p.sx + p.ox;
      const yp = (yw - state.windowOrg.y) * p.my * p.sy + p.oy;
      return [(xp - bx) * devScaleX, (yp - by) * devScaleY];
    },
    scale(state: PaintState): { x: number; y: number } {
      const p = page(state);
      const w = state.world;
      const fx = Math.abs(p.mx * p.sx * devScaleX);
      const fy = Math.abs(p.my * p.sy * devScaleY);
      return { x: fx * Math.hypot(w.m11, w.m12), y: fy * Math.hypot(w.m21, w.m22) };
    }
  };
}

interface RasterCanvasEntry {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
}

type TextCommand = Extract<MetafileCommand, { type: "text" }>;
type DibCommand = Extract<MetafileCommand, { type: "dibBits" }>;
type ArcLikeCommand = Extract<MetafileCommand, { type: "arc" | "chord" | "pie" }>;

/** 路径记录期间累积的子路径操作（坐标已映射到图元逻辑尺寸空间；FillPath/StrokePath 时统一回放） */
type PathOp =
  | { op: "moveTo"; x: number; y: number }
  | { op: "lineTo"; x: number; y: number }
  | { op: "quadraticCurveTo"; c1x: number; c1y: number; x: number; y: number }
  | { op: "bezierCurveTo"; c1x: number; c1y: number; c2x: number; c2y: number; x: number; y: number }
  | { op: "closePath" }
  | { op: "ellipse"; cx: number; cy: number; rx: number; ry: number; a0: number; a1: number; ccw: boolean };

/**
 * 把解析后的图元文件绘制到 ctx 的 (x, y, w, h) 区域。
 * 内部对 ctx 成对 save/restore，不破坏调用方的状态栈；坐标换算全部在 JS 中完成，只使用常规 Canvas 2D 方法。
 */
export function paintMetafile(
  ctx: CanvasRenderingContext2D,
  mf: MetafileInfo,
  x: number,
  y: number,
  w: number,
  h: number
): void {
  if (!mf || !(mf.width > 0) || !(mf.height > 0)) return;
  if (!(w > 0) || !(h > 0)) return;
  const bounds: MetafileRect =
    mf.bounds && mf.bounds.right > mf.bounds.left && mf.bounds.bottom > mf.bounds.top
      ? mf.bounds
      : { left: 0, top: 0, right: mf.width, bottom: mf.height };
  const devScaleX = mf.width / (bounds.right - bounds.left);
  const devScaleY = mf.height / (bounds.bottom - bounds.top);
  const mapper = createMapper(bounds, devScaleX, devScaleY, mf.kind === "wmf");

  let state = createState();
  const stateStack: PaintState[] = [];
  const objectTable = new Map<number, { kind: "pen" | "brush" | "font"; value: PenDef | BrushDef | FontDef }>();
  const dibCache = new Map<string | Uint8Array, RasterCanvasEntry | null>();
  let depth = 0;
  // 路径括号状态：BeginPath 后图形记录累积到 pendingPath，EndPath 后由 FillPath/StrokePath 一次性绘制
  let pathRecording = false;
  let pendingPath: PathOp[] = [];

  /** 用户逻辑坐标 → 图元逻辑尺寸坐标 */
  const pt = (px: number, py: number): [number, number] => mapper.map(state, px, py);

  const tracePolygon = (points: Array<[number, number]>, close: boolean): void => {
    ctx.beginPath();
    if (points.length === 0) return;
    ctx.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i < points.length; i++) ctx.lineTo(points[i][0], points[i][1]);
    if (close) ctx.closePath();
  };

  const rectCorners = (left: number, top: number, right: number, bottom: number): Array<[number, number]> => [
    pt(left, top),
    pt(right, top),
    pt(right, bottom),
    pt(left, bottom)
  ];

  /** 描边当前路径（按当前画笔的颜色、线宽与虚线样式） */
  const strokeOnly = (): void => {
    const pen = state.pen;
    if (!pen || (pen.style & 0x0f) === 5) return; // PS_NULL 不描边
    const sc = mapper.scale(state);
    const avg = (sc.x + sc.y) / 2;
    const lw = Math.max(0.5, pen.width > 0 ? pen.width * avg : 1);
    ctx.strokeStyle = colorRefToCss(pen.color);
    ctx.lineWidth = lw;
    const style = pen.style & 0x0f;
    if (typeof ctx.setLineDash === "function") {
      if (style >= 1 && style <= 4) {
        const u = Math.max(1, lw);
        let dash: number[];
        if (style === 1) dash = [u * 4, u * 2];
        else if (style === 2) dash = [u, u * 2];
        else if (style === 3) dash = [u * 4, u * 2, u, u * 2];
        else dash = [u * 4, u * 2, u, u * 2, u, u * 2];
        ctx.setLineDash(dash);
      } else {
        ctx.setLineDash([]);
      }
    }
    ctx.lineJoin = "round";
    ctx.stroke();
  };

  const fillEnabled = (): boolean => {
    const b = state.brush;
    return !!b && (b.style & 0x0f) !== 1; // BS_NULL / BS_HOLLOW 不填充
  };

  /** 填充当前路径（偶数-奇数 / 非零环绕由 SETPOLYFILLMODE 决定）再描边 */
  const fillAndStroke = (): void => {
    if (fillEnabled()) {
      ctx.fillStyle = colorRefToCss(state.brush.color);
      const rule: CanvasFillRule = state.polyFillMode === 2 ? "nonzero" : "evenodd";
      ctx.fill(rule);
    }
    strokeOnly();
  };

  const drawRoundRect = (left: number, top: number, right: number, bottom: number, cornerW: number, cornerH: number): void => {
    const l = Math.min(left, right);
    const r = Math.max(left, right);
    const t = Math.min(top, bottom);
    const b = Math.max(top, bottom);
    const cw = Math.min(Math.abs(cornerW), (r - l) / 2);
    const ch = Math.min(Math.abs(cornerH), (b - t) / 2);
    const wd = state.world;
    const axisAligned = wd.m12 === 0 && wd.m21 === 0;
    if (!axisAligned || !(cw > 0) || !(ch > 0)) {
      tracePolygon(rectCorners(l, t, r, b), true);
    } else {
      ctx.beginPath();
      ctx.moveTo(...pt(l, t + ch));
      ctx.lineTo(...pt(l + cw, t));
      ctx.lineTo(...pt(r - cw, t));
      ctx.quadraticCurveTo(...pt(r, t), ...pt(r, t + ch));
      ctx.lineTo(...pt(r, b - ch));
      ctx.quadraticCurveTo(...pt(r, b), ...pt(r - cw, b));
      ctx.lineTo(...pt(l + cw, b));
      ctx.quadraticCurveTo(...pt(l, b), ...pt(l, b - ch));
      ctx.lineTo(...pt(l, t + ch));
      ctx.closePath();
    }
    fillAndStroke();
  };

  /** 计算逻辑尺寸空间中的椭圆参数（中心、半径与起止参数角） */
  const ellipseParams = (
    left: number,
    top: number,
    right: number,
    bottom: number,
    startX?: number,
    startY?: number,
    endX?: number,
    endY?: number
  ): { cx: number; cy: number; rx: number; ry: number; a0: number; a1: number } | null => {
    const l = Math.min(left, right);
    const r = Math.max(left, right);
    const t = Math.min(top, bottom);
    const b = Math.max(top, bottom);
    if (!(r - l > 0) || !(b - t > 0)) return null;
    const [cx, cy] = pt((l + r) / 2, (t + b) / 2);
    const corners = rectCorners(l, t, r, b);
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const c of corners) {
      if (c[0] < minX) minX = c[0];
      if (c[0] > maxX) maxX = c[0];
      if (c[1] < minY) minY = c[1];
      if (c[1] > maxY) maxY = c[1];
    }
    const rx = (maxX - minX) / 2;
    const ry = (maxY - minY) / 2;
    if (!(rx > 0) || !(ry > 0)) return null;
    let a0 = 0;
    let a1 = Math.PI * 2;
    if (startX !== undefined && startY !== undefined && endX !== undefined && endY !== undefined) {
      const s = pt(startX, startY);
      const e = pt(endX, endY);
      a0 = Math.atan2((s[1] - cy) / ry, (s[0] - cx) / rx);
      a1 = Math.atan2((e[1] - cy) / ry, (e[0] - cx) / rx);
    }
    return { cx, cy, rx, ry, a0, a1 };
  };

  const drawArcLike = (kind: "arc" | "chord" | "pie", cmd: ArcLikeCommand): void => {
    const e = ellipseParams(cmd.left, cmd.top, cmd.right, cmd.bottom, cmd.startX, cmd.startY, cmd.endX, cmd.endY);
    if (!e) return;
    ctx.beginPath();
    if (kind === "pie") ctx.moveTo(e.cx, e.cy);
    // GDI 默认逆时针方向（AD_COUNTERCLOCKWISE）对应 Canvas 的 anticlockwise=true
    ctx.ellipse(e.cx, e.cy, e.rx, e.ry, 0, e.a0, e.a1, true);
    if (kind !== "arc") ctx.closePath();
    if (kind === "arc") strokeOnly();
    else fillAndStroke();
  };

  /** 逻辑坐标矩形 → 图元逻辑尺寸空间矩形（取映射后的轴对齐包围盒） */
  const mapRect = (r: MetafileRect): { x: number; y: number; w: number; h: number } | null => {
    const l = Math.min(r.left, r.right);
    const rr = Math.max(r.left, r.right);
    const t = Math.min(r.top, r.bottom);
    const b = Math.max(r.top, r.bottom);
    const p0 = pt(l, t);
    const p1 = pt(rr, b);
    const x = Math.min(p0[0], p1[0]);
    const y = Math.min(p0[1], p1[1]);
    const w = Math.abs(p1[0] - p0[0]);
    const h = Math.abs(p1[1] - p0[1]);
    return w > 0 && h > 0 ? { x, y, w, h } : null;
  };

  /** 多个 COLORREF 颜色的平均色（用于渐变降级与三角形近似） */
  const avgColorCss = (cols: number[]): string => {
    if (cols.length === 0) return "rgb(0, 0, 0)";
    let r = 0;
    let g = 0;
    let b = 0;
    for (const c of cols) {
      r += c & 0xff;
      g += (c >>> 8) & 0xff;
      b += (c >>> 16) & 0xff;
    }
    const n = cols.length;
    return `rgb(${Math.round(r / n)}, ${Math.round(g / n)}, ${Math.round(b / n)})`;
  };

  /** 路径记录期间：确保子路径有起点（从当前点开始新子路径） */
  const ensureSubpathStart = (): void => {
    const last = pendingPath[pendingPath.length - 1];
    if (!last || last.op === "closePath") {
      const p = pt(state.curX, state.curY);
      pendingPath.push({ op: "moveTo", x: p[0], y: p[1] });
    }
  };

  /**
   * 路径记录期间（BeginPath 之后）把图形命令累积为 pendingPath 操作而不直接绘制。
   * 返回 true 表示该命令已被路径记录消费。
   */
  const recordShape = (cmd: MetafileCommand): boolean => {
    switch (cmd.type) {
      case "moveTo": {
        const p = pt(cmd.x, cmd.y);
        pendingPath.push({ op: "moveTo", x: p[0], y: p[1] });
        state.curX = cmd.x;
        state.curY = cmd.y;
        return true;
      }
      case "lineTo": {
        ensureSubpathStart();
        const p = pt(cmd.x, cmd.y);
        pendingPath.push({ op: "lineTo", x: p[0], y: p[1] });
        state.curX = cmd.x;
        state.curY = cmd.y;
        return true;
      }
      case "polyline":
      case "polygon": {
        if (cmd.points.length < 2) return true;
        const p0 = pt(cmd.points[0].x, cmd.points[0].y);
        pendingPath.push({ op: "moveTo", x: p0[0], y: p0[1] });
        for (let i = 1; i < cmd.points.length; i++) {
          const q = pt(cmd.points[i].x, cmd.points[i].y);
          pendingPath.push({ op: "lineTo", x: q[0], y: q[1] });
        }
        if (cmd.type === "polygon") pendingPath.push({ op: "closePath" });
        const last = cmd.points[cmd.points.length - 1];
        state.curX = last.x;
        state.curY = last.y;
        return true;
      }
      case "polyBezier": {
        const pts = cmd.points;
        if (pts.length < 4 || (pts.length - 1) % 3 !== 0) return true;
        const p0 = pt(pts[0].x, pts[0].y);
        pendingPath.push({ op: "moveTo", x: p0[0], y: p0[1] });
        for (let i = 1; i + 2 < pts.length; i += 3) {
          const c1 = pt(pts[i].x, pts[i].y);
          const c2 = pt(pts[i + 1].x, pts[i + 1].y);
          const e = pt(pts[i + 2].x, pts[i + 2].y);
          pendingPath.push({ op: "bezierCurveTo", c1x: c1[0], c1y: c1[1], c2x: c2[0], c2y: c2[1], x: e[0], y: e[1] });
        }
        const last = pts[pts.length - 1];
        state.curX = last.x;
        state.curY = last.y;
        return true;
      }
      case "polyBezierTo": {
        const pts = cmd.points;
        if (pts.length < 3 || pts.length % 3 !== 0) return true;
        ensureSubpathStart();
        for (let i = 0; i + 2 < pts.length; i += 3) {
          const c1 = pt(pts[i].x, pts[i].y);
          const c2 = pt(pts[i + 1].x, pts[i + 1].y);
          const e = pt(pts[i + 2].x, pts[i + 2].y);
          pendingPath.push({ op: "bezierCurveTo", c1x: c1[0], c1y: c1[1], c2x: c2[0], c2y: c2[1], x: e[0], y: e[1] });
        }
        const last = pts[pts.length - 1];
        state.curX = last.x;
        state.curY = last.y;
        return true;
      }
      case "polyLineTo": {
        const pts = cmd.points;
        if (pts.length === 0) return true;
        ensureSubpathStart();
        for (const p of pts) {
          const q = pt(p.x, p.y);
          pendingPath.push({ op: "lineTo", x: q[0], y: q[1] });
        }
        const last = pts[pts.length - 1];
        state.curX = last.x;
        state.curY = last.y;
        return true;
      }
      case "rectangle": {
        const l = Math.min(cmd.left, cmd.right);
        const r = Math.max(cmd.left, cmd.right);
        const t = Math.min(cmd.top, cmd.bottom);
        const b = Math.max(cmd.top, cmd.bottom);
        const c = [pt(l, t), pt(r, t), pt(r, b), pt(l, b)];
        pendingPath.push({ op: "moveTo", x: c[0][0], y: c[0][1] });
        for (let i = 1; i < 4; i++) pendingPath.push({ op: "lineTo", x: c[i][0], y: c[i][1] });
        pendingPath.push({ op: "closePath" });
        state.curX = cmd.left;
        state.curY = cmd.top;
        return true;
      }
      case "roundRect": {
        const l = Math.min(cmd.left, cmd.right);
        const r = Math.max(cmd.left, cmd.right);
        const t = Math.min(cmd.top, cmd.bottom);
        const b = Math.max(cmd.top, cmd.bottom);
        const cw = Math.min(Math.abs(cmd.cornerW), (r - l) / 2);
        const ch = Math.min(Math.abs(cmd.cornerH), (b - t) / 2);
        const wd = state.world;
        const axisAligned = wd.m12 === 0 && wd.m21 === 0;
        if (!axisAligned || !(cw > 0) || !(ch > 0)) {
          const c = rectCorners(l, t, r, b);
          pendingPath.push({ op: "moveTo", x: c[0][0], y: c[0][1] });
          for (let i = 1; i < 4; i++) pendingPath.push({ op: "lineTo", x: c[i][0], y: c[i][1] });
        } else {
          let p = pt(l, t + ch);
          pendingPath.push({ op: "moveTo", x: p[0], y: p[1] });
          p = pt(l + cw, t);
          pendingPath.push({ op: "lineTo", x: p[0], y: p[1] });
          p = pt(r - cw, t);
          pendingPath.push({ op: "lineTo", x: p[0], y: p[1] });
          let c1 = pt(r, t);
          let e = pt(r, t + ch);
          pendingPath.push({ op: "quadraticCurveTo", c1x: c1[0], c1y: c1[1], x: e[0], y: e[1] });
          p = pt(r, b - ch);
          pendingPath.push({ op: "lineTo", x: p[0], y: p[1] });
          c1 = pt(r, b);
          e = pt(r - cw, b);
          pendingPath.push({ op: "quadraticCurveTo", c1x: c1[0], c1y: c1[1], x: e[0], y: e[1] });
          p = pt(l + cw, b);
          pendingPath.push({ op: "lineTo", x: p[0], y: p[1] });
          c1 = pt(l, b);
          e = pt(l, b - ch);
          pendingPath.push({ op: "quadraticCurveTo", c1x: c1[0], c1y: c1[1], x: e[0], y: e[1] });
          p = pt(l, t + ch);
          pendingPath.push({ op: "lineTo", x: p[0], y: p[1] });
        }
        pendingPath.push({ op: "closePath" });
        return true;
      }
      case "ellipse": {
        const e = ellipseParams(cmd.left, cmd.top, cmd.right, cmd.bottom);
        if (e) pendingPath.push({ op: "ellipse", cx: e.cx, cy: e.cy, rx: e.rx, ry: e.ry, a0: 0, a1: Math.PI * 2, ccw: false });
        return true;
      }
      case "arc":
      case "chord":
      case "pie": {
        const e = ellipseParams(cmd.left, cmd.top, cmd.right, cmd.bottom, cmd.startX, cmd.startY, cmd.endX, cmd.endY);
        if (e) {
          if (cmd.type === "pie") {
            pendingPath.push({ op: "moveTo", x: e.cx, y: e.cy });
          } else {
            // 弧起点（映射空间参数角）作为子路径起点，避免椭圆与上一子路径自动连线
            pendingPath.push({ op: "moveTo", x: e.cx + e.rx * Math.cos(e.a0), y: e.cy + e.ry * Math.sin(e.a0) });
          }
          pendingPath.push({ op: "ellipse", cx: e.cx, cy: e.cy, rx: e.rx, ry: e.ry, a0: e.a0, a1: e.a1, ccw: true });
          if (cmd.type !== "arc") pendingPath.push({ op: "closePath" });
        }
        return true;
      }
      default:
        return false;
    }
  };

  /** 把 pendingPath 回放到 ctx 当前路径（调用方随后 fill/stroke） */
  const tracePendingPath = (): void => {
    ctx.beginPath();
    for (const op of pendingPath) {
      switch (op.op) {
        case "moveTo":
          ctx.moveTo(op.x, op.y);
          break;
        case "lineTo":
          ctx.lineTo(op.x, op.y);
          break;
        case "quadraticCurveTo":
          ctx.quadraticCurveTo(op.c1x, op.c1y, op.x, op.y);
          break;
        case "bezierCurveTo":
          ctx.bezierCurveTo(op.c1x, op.c1y, op.c2x, op.c2y, op.x, op.y);
          break;
        case "closePath":
          ctx.closePath();
          break;
        case "ellipse":
          ctx.ellipse(op.cx, op.cy, op.rx, op.ry, 0, op.a0, op.a1, op.ccw);
          break;
      }
    }
  };

  /** 解析区域命令引用的画刷（对象表下标；缺省或无效时回退当前画刷） */
  const resolveRegionBrush = (index: number | undefined): BrushDef | null => {
    if (index !== undefined) {
      const obj = objectTable.get(index);
      return obj && obj.kind === "brush" ? (obj.value as BrushDef) : null;
    }
    return state.brush;
  };

  /** 区域填充：按矩形列表逐块 fillRect（用指定/当前画刷） */
  const fillRegionRects = (rects: MetafileRect[], brush: BrushDef | null): void => {
    if (!brush) return;
    if ((brush.style & 0x0f) === 1) return; // BS_NULL / BS_HOLLOW 不填充
    ctx.fillStyle = colorRefToCss(brush.color);
    for (const r of rects) {
      const m = mapRect(r);
      if (m) ctx.fillRect(m.x, m.y, m.w, m.h);
    }
  };

  /** 区域描边：按矩形列表逐块 strokeRect（线宽取 width/height 的较大者映射值） */
  const frameRegionRects = (rects: MetafileRect[], brush: BrushDef | null, bw: number, bh: number): void => {
    if (!brush) return;
    if ((brush.style & 0x0f) === 1) return;
    if (typeof ctx.strokeRect !== "function") return;
    const sc = mapper.scale(state);
    const avg = (sc.x + sc.y) / 2;
    const unit = Math.max(Math.abs(bw), Math.abs(bh)) > 0 ? Math.max(Math.abs(bw), Math.abs(bh)) : 1;
    ctx.strokeStyle = colorRefToCss(brush.color);
    ctx.lineWidth = Math.max(0.5, unit * avg);
    for (const r of rects) {
      const m = mapRect(r);
      if (m) ctx.strokeRect(m.x, m.y, m.w, m.h);
    }
  };

  /** 区域反色：difference 混合模式叠加白色矩形（近似 GDI InvertRgn） */
  const invertRegionRects = (rects: MetafileRect[]): void => {
    const prevOp = ctx.globalCompositeOperation;
    ctx.save();
    try {
      ctx.globalCompositeOperation = "difference";
      ctx.fillStyle = "#ffffff";
      for (const r of rects) {
        const m = mapRect(r);
        if (m) ctx.fillRect(m.x, m.y, m.w, m.h);
      }
    } finally {
      ctx.restore();
      ctx.globalCompositeOperation = prevOp ?? "source-over";
    }
  };

  /** 渐变填充（EMR_GRADIENTFILL）：矩形模式用 CanvasGradient（无 createLinearGradient 时降级为平均色），三角形模式用三顶点平均色 */
  const drawGradientFill = (cmd: Extract<MetafileCommand, { type: "gradientFill" }>): void => {
    const verts = cmd.vertices;
    if (!verts || verts.length === 0) return;
    const canGradient = typeof ctx.createLinearGradient === "function";
    const makeGradient = (x0: number, y0: number, x1: number, y1: number, stops: Array<{ t: number; color: string }>): CanvasGradient | null => {
      if (!canGradient) return null;
      try {
        const g = ctx.createLinearGradient(x0, y0, x1, y1);
        for (const s of stops) g.addColorStop(Math.max(0, Math.min(1, s.t)), s.color);
        return g;
      } catch {
        return null;
      }
    };
    if (cmd.mode === 0 || cmd.mode === 1) {
      const rectList = cmd.rects;
      if (rectList && rectList.length > 0) {
        for (const gr of rectList) {
          const v0 = verts[gr.upperLeft];
          const v1 = verts[gr.lowerRight];
          if (!v0 || !v1) continue;
          const l = Math.min(v0.x, v1.x);
          const r = Math.max(v0.x, v1.x);
          const t = Math.min(v0.y, v1.y);
          const b = Math.max(v0.y, v1.y);
          const p0 = pt(l, t);
          const p1 = pt(r, b);
          const x = Math.min(p0[0], p1[0]);
          const y = Math.min(p0[1], p1[1]);
          const w = Math.abs(p1[0] - p0[0]);
          const h = Math.abs(p1[1] - p0[1]);
          if (!(w > 0) || !(h > 0)) continue;
          const c0 = colorRefToCss(v0.color);
          const c1 = colorRefToCss(v1.color);
          const grad =
            cmd.mode === 0
              ? makeGradient(x, y, x + w, y, [
                  { t: 0, color: c0 },
                  { t: 1, color: c1 }
                ])
              : makeGradient(x, y, x, y + h, [
                  { t: 0, color: c0 },
                  { t: 1, color: c1 }
                ]);
          ctx.fillStyle = grad ?? avgColorCss([v0.color, v1.color]);
          ctx.fillRect(x, y, w, h);
        }
        return;
      }
      // 无矩形列表：以 bounds（或顶点包围盒）为填充区，按顶点位置生成多 stop 线性渐变近似
      if (verts.length < 2) return;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const v of verts) {
        if (v.x < minX) minX = v.x;
        if (v.x > maxX) maxX = v.x;
        if (v.y < minY) minY = v.y;
        if (v.y > maxY) maxY = v.y;
      }
      const bd = cmd.bounds;
      if (bd && bd.right > bd.left && bd.bottom > bd.top) {
        minX = bd.left;
        minY = bd.top;
        maxX = bd.right;
        maxY = bd.bottom;
      }
      const p0 = pt(minX, minY);
      const p1 = pt(maxX, maxY);
      const x = Math.min(p0[0], p1[0]);
      const y = Math.min(p0[1], p1[1]);
      const w = Math.abs(p1[0] - p0[0]);
      const h = Math.abs(p1[1] - p0[1]);
      if (!(w > 0) || !(h > 0)) return;
      const sorted = verts.slice().sort((a, b) => (cmd.mode === 0 ? a.x - b.x : a.y - b.y));
      const span = cmd.mode === 0 ? maxX - minX : maxY - minY;
      const lastIdx = Math.max(1, sorted.length - 1);
      const stops = sorted.map((v, i) => ({
        t: span > 0 ? (cmd.mode === 0 ? (v.x - minX) / span : (v.y - minY) / span) : i / lastIdx,
        color: colorRefToCss(v.color)
      }));
      const grad =
        cmd.mode === 0
          ? makeGradient(x, y, x + w, y, stops)
          : makeGradient(x, y, x, y + h, stops);
      ctx.fillStyle = grad ?? avgColorCss(sorted.map((v) => v.color));
      ctx.fillRect(x, y, w, h);
      return;
    }
    if (cmd.mode === 2 && cmd.triangles && cmd.triangles.length > 0) {
      for (const tri of cmd.triangles) {
        const va = verts[tri.v1];
        const vb = verts[tri.v2];
        const vc = verts[tri.v3];
        if (!va || !vb || !vc) continue;
        const pa = pt(va.x, va.y);
        const pb = pt(vb.x, vb.y);
        const pc = pt(vc.x, vc.y);
        ctx.beginPath();
        ctx.moveTo(pa[0], pa[1]);
        ctx.lineTo(pb[0], pb[1]);
        ctx.lineTo(pc[0], pc[1]);
        ctx.closePath();
        ctx.fillStyle = avgColorCss([va.color, vb.color, vc.color]);
        ctx.fill();
      }
    }
  };

  /** 字体族：去掉引号，附加通用回退；东亚字符集追加中文回退字体 */
  const cssFamily = (faceName: string, charset: number): string => {
    const cleaned = (faceName || "").replace(/["'\\]/g, "").trim();
    const cjk = charset === 134 || charset === 136 || charset === 128 || charset === 129;
    const tail = cjk
      ? ", 'Microsoft YaHei', 'PingFang SC', 'Noto Sans CJK SC', sans-serif"
      : ", Arial, Helvetica, sans-serif";
    return cleaned ? `"${cleaned}"${tail}` : `Arial${tail}`;
  };

  /** 粗略测量文本宽度（有 measureText 用真实值，否则按字符宽度估算） */
  const measureWidth = (text: string, px: number): number => {
    if (typeof ctx.measureText === "function") {
      try {
        const m = ctx.measureText(text);
        if (m && typeof m.width === "number" && m.width > 0) return m.width;
      } catch {
        /* 测量失败时回退估算 */
      }
    }
    let total = 0;
    for (let i = 0; i < text.length; i++) total += text.charCodeAt(i) >= 0x1100 ? px : px * 0.55;
    return total;
  };

  const drawText = (cmd: TextCommand): void => {
    const text = cmd.text;
    if (!text) return;
    const font = state.font;
    const sc = mapper.scale(state);
    let px = font.height < 0 ? -font.height : font.height * 0.75;
    if (!(px > 0)) px = 12;
    px = px * Math.abs(sc.y);
    if (!(px > 0)) px = 12;
    px = Math.min(Math.max(px, 1), 2000);
    ctx.font = `${font.italic ? "italic " : ""}${font.weight >= 600 ? "bold " : ""}${round2(px)}px ${cssFamily(font.faceName, font.charset)}`;
    ctx.textBaseline = "alphabetic";
    const align = state.textAlign;
    const ha = align & 0x06; // TA_CENTER(6) / TA_RIGHT(2) / TA_LEFT(0)
    const textAlign: CanvasTextAlign = ha === 6 ? "center" : (ha & 2) !== 0 ? "right" : "left";
    ctx.textAlign = textAlign;
    const [tx, ty] = pt(cmd.x, cmd.y);
    const va = align & 0x18; // TA_BASELINE(24) / TA_BOTTOM(8) / TA_TOP(0)
    let baselineY = ty;
    if (va !== 0x18) {
      if ((va & 8) !== 0) baselineY = ty - px * 0.2; // 底边对齐：基线 = 底边 - 下沉
      else baselineY = ty + px * 0.8; // 顶边对齐（默认）：基线 = 顶边 + 上升
    }
    const fg = colorRefToCss(state.textColor);
    ctx.fillStyle = fg;
    // 背景：不透明模式（bkMode==OPAQUE）时用 bkColor 填充文本区域/ETO_OPAQUE 矩形
    if (state.bkMode === 2) {
      let bx: number;
      let by: number;
      let bw: number;
      let bh: number;
      if ((cmd.options & ETO_OPAQUE) !== 0 && cmd.rect) {
        const l = Math.min(cmd.rect.left, cmd.rect.right);
        const r = Math.max(cmd.rect.left, cmd.rect.right);
        const t = Math.min(cmd.rect.top, cmd.rect.bottom);
        const b = Math.max(cmd.rect.top, cmd.rect.bottom);
        const p0 = pt(l, t);
        const p1 = pt(r, b);
        bx = Math.min(p0[0], p1[0]);
        by = Math.min(p0[1], p1[1]);
        bw = Math.abs(p1[0] - p0[0]);
        bh = Math.abs(p1[1] - p0[1]);
      } else {
        bw = measureWidth(text, px);
        bh = px;
        by = baselineY - px * 0.8;
        bx = textAlign === "center" ? tx - bw / 2 : textAlign === "right" ? tx - bw : tx;
      }
      if (bw > 0 && bh > 0) {
        ctx.fillStyle = colorRefToCss(state.bkColor);
        ctx.fillRect(bx, by, bw, bh);
        ctx.fillStyle = fg;
      }
    }
    // ETO_CLIPPED：把文字裁剪到矩形内
    let clipped = false;
    if ((cmd.options & ETO_CLIPPED) !== 0 && cmd.rect && typeof ctx.clip === "function") {
      const l = Math.min(cmd.rect.left, cmd.rect.right);
      const r = Math.max(cmd.rect.left, cmd.rect.right);
      const t = Math.min(cmd.rect.top, cmd.rect.bottom);
      const b = Math.max(cmd.rect.top, cmd.rect.bottom);
      const p0 = pt(l, t);
      const p1 = pt(r, b);
      const cw = Math.abs(p1[0] - p0[0]);
      const ch = Math.abs(p1[1] - p0[1]);
      if (cw > 0 && ch > 0) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(Math.min(p0[0], p1[0]), Math.min(p0[1], p1[1]), cw, ch);
        ctx.clip();
        clipped = true;
      }
    }
    ctx.fillText(text, tx, baselineY);
    if (clipped) ctx.restore();
  };

  const drawDib = (cmd: DibCommand): void => {
    if (typeof ctx.drawImage !== "function") return;
    const dibKey = cmd.dib;
    let entry = dibCache.get(dibKey);
    if (entry === undefined) {
      entry = null;
      try {
        const bytes = typeof dibKey === "string" ? decodeBase64(dibKey) : dibKey;
        const raster = bytes ? decodeDib(bytes) : null;
        if (raster) {
          const canvas = rasterToCanvas(raster);
          if (canvas) entry = { canvas, width: raster.width, height: raster.height };
        }
      } catch {
        entry = null;
      }
      dibCache.set(dibKey, entry);
      // 简单容量控制：超出时淘汰最早插入的缓存
      if (dibCache.size > 32) {
        const firstKey = dibCache.keys().next().value;
        if (firstKey !== undefined && firstKey !== dibKey) dibCache.delete(firstKey);
      }
    }
    if (!entry) return; // 无 canvas 环境或 DIB 解码失败：跳过
    const p0 = pt(cmd.x, cmd.y);
    const p1 = pt(cmd.x + cmd.width, cmd.y + cmd.height);
    const left = Math.min(p0[0], p1[0]);
    const top = Math.min(p0[1], p1[1]);
    const dw = Math.abs(p1[0] - p0[0]);
    const dh = Math.abs(p1[1] - p0[1]);
    if (!(dw > 0) || !(dh > 0)) return;
    // ALPHABLEND：常量透明度通过 globalAlpha 叠加，绘制后恢复原值
    const useAlpha = typeof cmd.alpha === "number" && cmd.alpha >= 0 && cmd.alpha < 255;
    const prevAlpha = typeof ctx.globalAlpha === "number" && ctx.globalAlpha > 0 ? ctx.globalAlpha : 1;
    if (useAlpha) {
      ctx.save();
      ctx.globalAlpha = prevAlpha * ((cmd.alpha as number) / 255);
    }
    try {
      const canvas = entry.canvas;
      const kx = canvas.width / entry.width;
      const ky = canvas.height / entry.height;
      if (cmd.src) {
        const sx = Math.max(0, Math.min(cmd.src.left, entry.width));
        const sy = Math.max(0, Math.min(cmd.src.top, entry.height));
        const sw = Math.max(0, Math.min(cmd.src.right - cmd.src.left, entry.width - sx));
        const sh = Math.max(0, Math.min(cmd.src.bottom - cmd.src.top, entry.height - sy));
        if (sw > 0 && sh > 0) {
          ctx.drawImage(canvas, sx * kx, sy * ky, sw * kx, sh * ky, left, top, dw, dh);
          return;
        }
      }
      ctx.drawImage(canvas, 0, 0, canvas.width, canvas.height, left, top, dw, dh);
    } catch {
      /* 忽略单次绘制失败 */
    } finally {
      if (useAlpha) {
        ctx.restore();
        ctx.globalAlpha = prevAlpha;
      }
    }
  };

  ctx.save();
  ctx.translate(x, y);
  ctx.scale(w / mf.width, h / mf.height);
  try {
    for (const cmd of mf.commands) {
      // 路径记录期间：图形命令累积到 pendingPath 而不直接绘制（文本/位图/状态命令照常处理）
      if (pathRecording && recordShape(cmd)) continue;
      switch (cmd.type) {
        case "save":
          stateStack.push(cloneState(state));
          ctx.save();
          depth++;
          break;
        case "restore": {
          // RestoreDC：负值相对当前层级，正值从栈底计数的绝对层级，0 恢复到初始状态
          let pop = 0;
          if (cmd.offset < 0) pop = Math.min(-cmd.offset, depth);
          else if (cmd.offset === 0) pop = depth;
          else if (cmd.offset <= depth) pop = depth - cmd.offset + 1;
          for (let i = 0; i < pop; i++) {
            const prev = stateStack.pop();
            if (prev) state = prev;
            ctx.restore();
            depth--;
          }
          break;
        }
        case "setWindowOrg":
          state.windowOrg = { x: cmd.x, y: cmd.y };
          break;
        case "setWindowExt":
          state.windowExt = { cx: cmd.cx, cy: cmd.cy };
          state.windowExtSet = true;
          break;
        case "setViewportOrg":
          state.viewportOrg = { x: cmd.x, y: cmd.y };
          state.viewportOrgSet = true;
          break;
        case "setViewportExt":
          state.viewportExt = { cx: cmd.cx, cy: cmd.cy };
          state.viewportExtSet = true;
          break;
        case "setMapMode":
          state.mapMode = cmd.mode;
          break;
        case "setWorldTransform":
          state.world = { m11: cmd.m11, m12: cmd.m12, m21: cmd.m21, m22: cmd.m22, dx: cmd.dx, dy: cmd.dy };
          break;
        case "modifyWorldTransform": {
          const m: MetafileTransform = {
            m11: cmd.m11,
            m12: cmd.m12,
            m21: cmd.m21,
            m22: cmd.m22,
            dx: cmd.dx,
            dy: cmd.dy
          };
          if (cmd.mode === 1) state.world = { m11: 1, m12: 0, m21: 0, m22: 1, dx: 0, dy: 0 }; // MWT_IDENTITY
          else if (cmd.mode === 2) state.world = multiplyXform(m, state.world); // MWT_LEFTMULTIPLY
          else if (cmd.mode === 3) state.world = multiplyXform(state.world, m); // MWT_RIGHTMULTIPLY
          else if (cmd.mode === 4) state.world = m; // MWT_SET
          break;
        }
        case "intersectClipRect": {
          if (typeof ctx.clip !== "function") break;
          const corners = rectCorners(
            Math.min(cmd.left, cmd.right),
            Math.min(cmd.top, cmd.bottom),
            Math.max(cmd.left, cmd.right),
            Math.max(cmd.top, cmd.bottom)
          );
          const xs = corners.map((c) => c[0]);
          const ys = corners.map((c) => c[1]);
          const l = Math.min(...xs);
          const t = Math.min(...ys);
          const cw = Math.max(...xs) - l;
          const ch = Math.max(...ys) - t;
          if (!(cw > 0) || !(ch > 0)) break;
          ctx.beginPath();
          ctx.rect(l, t, cw, ch);
          ctx.clip();
          break;
        }
        case "excludeClipRect": {
          if (typeof ctx.clip !== "function") break;
          const corners = rectCorners(
            Math.min(cmd.left, cmd.right),
            Math.min(cmd.top, cmd.bottom),
            Math.max(cmd.left, cmd.right),
            Math.max(cmd.top, cmd.bottom)
          );
          const xs = corners.map((c) => c[0]);
          const ys = corners.map((c) => c[1]);
          const l = Math.min(...xs);
          const t = Math.min(...ys);
          const cw = Math.max(...xs) - l;
          const ch = Math.max(...ys) - t;
          ctx.beginPath();
          ctx.rect(0, 0, mf.width, mf.height);
          if (cw > 0 && ch > 0) ctx.rect(l, t, cw, ch);
          ctx.clip("evenodd");
          break;
        }
        case "extSelectClipRgn": {
          if (cmd.rects.length === 0 || typeof ctx.clip !== "function") break;
          ctx.beginPath();
          let hasRect = false;
          for (const r of cmd.rects) {
            const l = Math.min(r.left, r.right);
            const rr = Math.max(r.left, r.right);
            const t = Math.min(r.top, r.bottom);
            const b = Math.max(r.top, r.bottom);
            const p0 = pt(l, t);
            const p1 = pt(rr, b);
            const cw = Math.abs(p1[0] - p0[0]);
            const ch = Math.abs(p1[1] - p0[1]);
            if (cw > 0 && ch > 0) {
              ctx.rect(Math.min(p0[0], p1[0]), Math.min(p0[1], p1[1]), cw, ch);
              hasRect = true;
            }
          }
          if (hasRect) ctx.clip();
          break;
        }
        case "setTextColor":
          state.textColor = cmd.color;
          break;
        case "setBkColor":
          state.bkColor = cmd.color;
          break;
        case "setBkMode":
          state.bkMode = cmd.mode;
          break;
        case "setTextAlign":
          state.textAlign = cmd.align;
          break;
        case "setPolyFillMode":
          state.polyFillMode = cmd.mode;
          break;

        // ---- 路径括号 ----
        case "beginPath":
          pathRecording = true;
          pendingPath = [];
          break;
        case "endPath":
          pathRecording = false;
          break;
        case "closeFigure":
          if (pathRecording && pendingPath.length > 0) pendingPath.push({ op: "closePath" });
          break;
        case "abortPath":
          pathRecording = false;
          pendingPath = [];
          break;
        case "fillPath":
        case "strokePath":
        case "strokeAndFillPath": {
          pathRecording = false;
          if (pendingPath.length > 0) {
            tracePendingPath();
            if (cmd.type === "fillPath") {
              if (fillEnabled()) {
                ctx.fillStyle = colorRefToCss(state.brush.color);
                ctx.fill(state.polyFillMode === 2 ? "nonzero" : "evenodd");
              }
            } else if (cmd.type === "strokePath") {
              strokeOnly();
            } else {
              fillAndStroke();
            }
          }
          pendingPath = [];
          break;
        }

        // ---- 区域绘制 ----
        case "fillRgn":
          fillRegionRects(cmd.rects, resolveRegionBrush(cmd.index));
          break;
        case "frameRgn":
          frameRegionRects(cmd.rects, resolveRegionBrush(cmd.index), cmd.width ?? 1, cmd.height ?? 1);
          break;
        case "invertRgn":
          invertRegionRects(cmd.rects);
          break;
        case "paintRgn":
          fillRegionRects(cmd.rects, state.brush);
          break;

        // ---- 渐变填充 ----
        case "gradientFill":
          drawGradientFill(cmd);
          break;

        // ---- 对象表 ----
        case "createPen":
          objectTable.set(cmd.index, { kind: "pen", value: { style: cmd.style, width: cmd.width, color: cmd.color } });
          break;
        case "createBrush":
          objectTable.set(cmd.index, { kind: "brush", value: { style: cmd.style, color: cmd.color } });
          break;
        case "createFont":
          objectTable.set(cmd.index, {
            kind: "font",
            value: {
              height: cmd.height,
              weight: cmd.weight,
              italic: cmd.italic,
              underline: cmd.underline,
              strikeOut: cmd.strikeOut,
              charset: cmd.charset,
              faceName: cmd.faceName
            }
          });
          break;
        case "selectObject": {
          const obj = objectTable.get(cmd.index);
          if (obj) {
            if (obj.kind === "pen") state.pen = { ...(obj.value as PenDef) };
            else if (obj.kind === "brush") state.brush = { ...(obj.value as BrushDef) };
            else state.font = { ...(obj.value as FontDef) };
          }
          break;
        }
        case "deleteObject":
          objectTable.delete(cmd.index);
          break;

        // ---- 图形 ----
        case "moveTo":
          state.curX = cmd.x;
          state.curY = cmd.y;
          break;
        case "lineTo": {
          const a = pt(state.curX, state.curY);
          const b = pt(cmd.x, cmd.y);
          state.curX = cmd.x;
          state.curY = cmd.y;
          ctx.beginPath();
          ctx.moveTo(a[0], a[1]);
          ctx.lineTo(b[0], b[1]);
          strokeOnly();
          break;
        }
        case "polyline":
        case "polygon": {
          if (cmd.points.length < 2) break;
          const mapped = cmd.points.map((p) => pt(p.x, p.y));
          tracePolygon(mapped, cmd.type === "polygon");
          if (cmd.type === "polygon") fillAndStroke();
          else strokeOnly();
          break;
        }
        case "polyBezier": {
          const pts = cmd.points;
          if (pts.length < 4 || (pts.length - 1) % 3 !== 0) break;
          ctx.beginPath();
          const p0 = pt(pts[0].x, pts[0].y);
          ctx.moveTo(p0[0], p0[1]);
          for (let i = 1; i + 2 < pts.length; i += 3) {
            const c1 = pt(pts[i].x, pts[i].y);
            const c2 = pt(pts[i + 1].x, pts[i + 1].y);
            const e = pt(pts[i + 2].x, pts[i + 2].y);
            ctx.bezierCurveTo(c1[0], c1[1], c2[0], c2[1], e[0], e[1]);
          }
          strokeOnly();
          break;
        }
        case "polyBezierTo": {
          const pts = cmd.points;
          if (pts.length < 3 || pts.length % 3 !== 0) break;
          ctx.beginPath();
          const start = pt(state.curX, state.curY);
          ctx.moveTo(start[0], start[1]);
          for (let i = 0; i + 2 < pts.length; i += 3) {
            const c1 = pt(pts[i].x, pts[i].y);
            const c2 = pt(pts[i + 1].x, pts[i + 1].y);
            const e = pt(pts[i + 2].x, pts[i + 2].y);
            ctx.bezierCurveTo(c1[0], c1[1], c2[0], c2[1], e[0], e[1]);
          }
          strokeOnly();
          const last = pts[pts.length - 1];
          state.curX = last.x;
          state.curY = last.y;
          break;
        }
        case "polyLineTo": {
          const pts = cmd.points;
          if (pts.length === 0) break;
          ctx.beginPath();
          const start = pt(state.curX, state.curY);
          ctx.moveTo(start[0], start[1]);
          for (const p of pts) {
            const q = pt(p.x, p.y);
            ctx.lineTo(q[0], q[1]);
          }
          strokeOnly();
          const last = pts[pts.length - 1];
          state.curX = last.x;
          state.curY = last.y;
          break;
        }
        case "rectangle":
          tracePolygon(rectCorners(cmd.left, cmd.top, cmd.right, cmd.bottom), true);
          fillAndStroke();
          state.curX = cmd.left;
          state.curY = cmd.top;
          break;
        case "roundRect":
          drawRoundRect(cmd.left, cmd.top, cmd.right, cmd.bottom, cmd.cornerW, cmd.cornerH);
          break;
        case "ellipse": {
          const e = ellipseParams(cmd.left, cmd.top, cmd.right, cmd.bottom);
          if (!e) break;
          ctx.beginPath();
          ctx.ellipse(e.cx, e.cy, e.rx, e.ry, 0, 0, Math.PI * 2);
          fillAndStroke();
          break;
        }
        case "arc":
        case "chord":
        case "pie":
          drawArcLike(cmd.type, cmd);
          break;
        case "text":
          drawText(cmd);
          break;
        case "dibBits":
          drawDib(cmd);
          break;
        default:
          break;
      }
    }
  } finally {
    while (depth > 0) {
      stateStack.pop();
      ctx.restore();
      depth--;
    }
    ctx.restore();
  }
}

/** 解析图元文件（EMF 优先，其次 WMF）；异常与无法识别时返回 null */
function parseMetafileSafe(data: Uint8Array): MetafileInfo | null {
  if (!data || data.length === 0) return null;
  try {
    if (isEmf(data)) return parseEmf(data);
    if (isWmf(data)) return parseWmf(data);
  } catch {
    return null;
  }
  return null;
}

/** DPR 上限（与 createScaledCanvas 保持一致） */
const METAFILE_DPR_CAP = 2;

/**
 * 解析并渲染图元文件（EMF/WMF）到一张带 DPR 的离屏 canvas。
 * 无 document 或无 2d 上下文的环境返回 null；unknownRecords > 0 时触发一次 metafile.record 告警。
 */
export function renderMetafileToCanvas(
  data: Uint8Array,
  width: number,
  height: number,
  opts?: RenderMetafileOptions
): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  const mf = parseMetafileSafe(data);
  if (!mf) return null;
  if (mf.unknownRecords > 0 && opts && typeof opts.onWarn === "function") {
    opts.onWarn("metafile.record", `图元文件中有 ${mf.unknownRecords} 条记录未能识别，已跳过`);
  }
  const scale = opts && typeof opts.scale === "number" && opts.scale > 0 ? opts.scale : 1;
  const cssW = width > 0 ? width : mf.width;
  const cssH = height > 0 ? height : mf.height;
  if (!(cssW > 0) || !(cssH > 0)) return null;
  let dpr = 1;
  if (typeof window !== "undefined" && typeof window.devicePixelRatio === "number" && window.devicePixelRatio > 0) {
    dpr = Math.min(window.devicePixelRatio, METAFILE_DPR_CAP);
  }
  const pixelRatio = dpr * scale;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(cssW * pixelRatio));
    canvas.height = Math.max(1, Math.round(cssH * pixelRatio));
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    canvas.style.display = "block";
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.save();
    ctx.scale(pixelRatio, pixelRatio);
    try {
      paintMetafile(ctx, mf, 0, 0, cssW, cssH);
    } finally {
      ctx.restore();
    }
    return canvas;
  } catch {
    return null;
  }
}
