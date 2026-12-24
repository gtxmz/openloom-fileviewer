/**
 * CAD 填充几何：路径离散为闭合环，偶数环绕扫描线（梯形分解）三角化。
 * 输出相对 bounds 中心的三角形顶点（带颜色），供 WebGL 常驻 VBO 批量绘制；
 * 支持多环（孔洞）、凹多边形、自相交与曲线；pattern 填充以 alpha 0.22 近似。
 */
import type { PathCmd } from "@open-loom.com/fileviewer-core";
import type { CadShape } from "./model";

export const MAX_CURVE_DEPTH = 8;
export const DEFAULT_CURVE_TOLERANCE = 0.25;

export function normalizeDash(dash: readonly number[] | null): number[] | null {
  if (!dash || dash.length < 2) return null;
  let sum = 0;
  for (const d of dash) {
    if (!Number.isFinite(d) || d <= 0) return null;
    sum += d;
  }
  if (!(sum > 1e-9)) return null;
  return dash.length % 2 === 0 ? [...dash] : [...dash, ...dash];
}

export function flattenCubic(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
  tol: number,
  depth: number,
  emitSegment: (x0: number, y0: number, x1: number, y1: number) => void
): void {
  const ex = dx - ax;
  const ey = dy - ay;
  const len = Math.hypot(ex, ey);
  let d1: number;
  let d2: number;
  if (len < 1e-9) {
    d1 = Math.hypot(bx - ax, by - ay);
    d2 = Math.hypot(cx - ax, cy - ay);
  } else {
    d1 = Math.abs((bx - ax) * ey - (by - ay) * ex) / len;
    d2 = Math.abs((cx - ax) * ey - (cy - ay) * ex) / len;
  }
  if (depth >= MAX_CURVE_DEPTH || Math.max(d1, d2) <= tol) {
    emitSegment(ax, ay, dx, dy);
    return;
  }
  const abx = (ax + bx) / 2;
  const aby = (ay + by) / 2;
  const bcx = (bx + cx) / 2;
  const bcy = (by + cy) / 2;
  const cdx = (cx + dx) / 2;
  const cdy = (cy + dy) / 2;
  const abcx = (abx + bcx) / 2;
  const abcy = (aby + bcy) / 2;
  const bcdx = (bcx + cdx) / 2;
  const bcdy = (bcy + cdy) / 2;
  const mx = (abcx + bcdx) / 2;
  const my = (abcy + bcdy) / 2;
  flattenCubic(ax, ay, abx, aby, abcx, abcy, mx, my, tol, depth + 1, emitSegment);
  flattenCubic(mx, my, bcdx, bcdy, cdx, cdy, dx, dy, tol, depth + 1, emitSegment);
}

export function flattenQuad(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  tol: number,
  depth: number,
  emitSegment: (x0: number, y0: number, x1: number, y1: number) => void
): void {
  const ex = cx - ax;
  const ey = cy - ay;
  const len = Math.hypot(ex, ey);
  const dist = len < 1e-9 ? Math.hypot(bx - ax, by - ay) : Math.abs((bx - ax) * ey - (by - ay) * ex) / len;
  if (depth >= MAX_CURVE_DEPTH || dist <= tol) {
    emitSegment(ax, ay, cx, cy);
    return;
  }
  const abx = (ax + bx) / 2;
  const aby = (ay + by) / 2;
  const bcx = (bx + cx) / 2;
  const bcy = (by + cy) / 2;
  const mx = (abx + bcx) / 2;
  const my = (aby + bcy) / 2;
  flattenQuad(ax, ay, abx, aby, mx, my, tol, depth + 1, emitSegment);
  flattenQuad(mx, my, bcx, bcy, cx, cy, tol, depth + 1, emitSegment);
}

/**
 * 把路径指令离散为多边形环。坐标为相对 refX/refY 的扁平数组 [x0,y0,x1,y1,...]，
 * 不重复首尾点；未闭合子路径由三角化阶段隐式闭合。退化/含非有限坐标的环被丢弃。
 */
export function collectFillRings(
  cmds: readonly PathCmd[],
  refX: number,
  refY: number,
  curveTol = DEFAULT_CURVE_TOLERANCE
): number[][] {
  const rings: number[][] = [];
  let cur: number[] | null = null;
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let hasSub = false;

  const begin = (x: number, y: number): void => {
    cur = [x - refX, y - refY];
    rings.push(cur);
    cx = sx = x;
    cy = sy = y;
    hasSub = true;
  };
  const lineTo = (x: number, y: number): void => {
    if (!cur) return;
    cur.push(x - refX, y - refY);
    cx = x;
    cy = y;
  };
  const ensureSub = (fallbackX: number, fallbackY: number): void => {
    if (!hasSub) begin(fallbackX, fallbackY);
    else if (!cur) begin(sx, sy);
  };
  const trimClosedRing = (): void => {
    if (!cur) return;
    const n = cur.length;
    if (n >= 4 && cur[n - 2] === cur[0] && cur[n - 1] === cur[1]) cur.length = n - 2;
  };

  for (const cmd of cmds) {
    switch (cmd.c) {
      case "M":
        begin(cmd.x, cmd.y);
        break;
      case "L":
        ensureSub(cmd.x, cmd.y);
        lineTo(cmd.x, cmd.y);
        break;
      case "C":
        ensureSub(cmd.x1, cmd.y1);
        flattenCubic(cx, cy, cmd.x1, cmd.y1, cmd.x2, cmd.y2, cmd.x, cmd.y, curveTol, 0, (_x0, _y0, x1, y1) => {
          lineTo(x1, y1);
        });
        break;
      case "Q":
        ensureSub(cmd.x1, cmd.y1);
        flattenQuad(cx, cy, cmd.x1, cmd.y1, cmd.x, cmd.y, curveTol, 0, (_x0, _y0, x1, y1) => {
          lineTo(x1, y1);
        });
        break;
      case "Z":
        trimClosedRing();
        cur = null;
        cx = sx;
        cy = sy;
        break;
    }
  }

  const valid: number[][] = [];
  for (const ring of rings) {
    if (ring.length < 6) continue;
    let ok = true;
    for (let i = 0; i < ring.length; i++) {
      if (!Number.isFinite(ring[i])) {
        ok = false;
        break;
      }
    }
    if (ok) valid.push(ring);
  }
  return valid;
}

interface Edge {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * 偶数环绕填充三角化（扫描线梯形分解）：
 * 在每个相邻顶点 y 区间取中线求所有边交点，按 x 排序后 (0,1)(2,3)... 配对，
 * 天然支持多环（孔洞）、凹多边形与自相交；相邻梯形在区间边界用同一插值公式，避免裂缝。
 * 返回三角形顶点扁平数组 [x0,y0,x1,y1,x2,y2,...]（与输入环同坐标系）。
 */
export function triangulateEvenOdd(rings: readonly (readonly number[])[]): Float64Array {
  const edges: Edge[] = [];
  const ysSet = new Set<number>();
  for (const ring of rings) {
    const n = ring.length >> 1;
    if (n < 3) continue;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      let x0 = ring[i * 2];
      let y0 = ring[i * 2 + 1];
      let x1 = ring[j * 2];
      let y1 = ring[j * 2 + 1];
      if (!(Number.isFinite(x0) && Number.isFinite(y0) && Number.isFinite(x1) && Number.isFinite(y1))) continue;
      if (y0 === y1) continue;
      if (y0 > y1) {
        const tx = x0;
        x0 = x1;
        x1 = tx;
        const ty = y0;
        y0 = y1;
        y1 = ty;
      }
      edges.push({ x0, y0, x1, y1 });
      ysSet.add(y0);
      ysSet.add(y1);
    }
  }
  if (edges.length < 2) return new Float64Array(0);
  const ys = Array.from(ysSet).sort((a, b) => a - b);
  edges.sort((a, b) => a.y0 - b.y0);

  const out: number[] = [];
  let ei = 0;
  let active: Edge[] = [];
  for (let s = 0; s + 1 < ys.length; s++) {
    const yA = ys[s];
    const yB = ys[s + 1];
    if (!(yB > yA)) continue;
    while (ei < edges.length && edges[ei].y0 <= yA) {
      active.push(edges[ei]);
      ei++;
    }
    active = active.filter((e) => e.y1 > yA);
    if (active.length < 2) continue;
    const ym = (yA + yB) / 2;
    const cross: { e: Edge; x: number }[] = [];
    for (const e of active) {
      const k = (ym - e.y0) / (e.y1 - e.y0);
      if (k > 0 && k < 1) cross.push({ e, x: e.x0 + (e.x1 - e.x0) * k });
    }
    if (cross.length < 2) continue;
    cross.sort((a, b) => a.x - b.x);
    for (let i = 0; i + 1 < cross.length; i += 2) {
      const le = cross[i].e;
      const re = cross[i + 1].e;
      const klA = (yA - le.y0) / (le.y1 - le.y0);
      const klB = (yB - le.y0) / (le.y1 - le.y0);
      const krA = (yA - re.y0) / (re.y1 - re.y0);
      const krB = (yB - re.y0) / (re.y1 - re.y0);
      const xlA = le.x0 + (le.x1 - le.x0) * klA;
      const xlB = le.x0 + (le.x1 - le.x0) * klB;
      const xrA = re.x0 + (re.x1 - re.x0) * krA;
      const xrB = re.x0 + (re.x1 - re.x0) * krB;
      const wTop = xrA - xlA;
      const wBot = xrB - xlB;
      const eps = 1e-12 * Math.max(1, Math.abs(xlA), Math.abs(xrA), Math.abs(xlB), Math.abs(xrB), Math.abs(yA), Math.abs(yB));
      if (wTop > eps) out.push(xlA, yA, xrA, yA, xrB, yB);
      if (wBot > eps) out.push(xlA, yA, xrB, yB, xlB, yB);
    }
  }
  return Float64Array.from(out);
}

export interface FillGroupInput {
  color: number;
  pattern?: boolean;
  shapes: readonly CadShape[];
}

/** 构建填充顶点：交错格式 x,y,r,g,b,a（相对 bounds 中心的世界坐标） */
export function buildFillVertices(
  groups: readonly FillGroupInput[],
  bounds: readonly [number, number, number, number],
  curveTol: number
): { data: Float32Array; vertexCount: number } {
  const refX = (bounds[0] + bounds[2]) / 2;
  const refY = (bounds[1] + bounds[3]) / 2;
  const out: number[] = [];
  for (const g of groups) {
    const r = ((g.color >> 16) & 255) / 255;
    const gg = ((g.color >> 8) & 255) / 255;
    const b = (g.color & 255) / 255;
    const a = g.pattern ? 0.22 : 1;
    for (const shape of g.shapes) {
      if (!shape.fill) continue;
      const rings = collectFillRings(shape.cmds, refX, refY, curveTol);
      if (rings.length === 0) continue;
      const tris = triangulateEvenOdd(rings);
      for (let i = 0; i + 1 < tris.length; i += 2) {
        out.push(tris[i], tris[i + 1], r, gg, b, a);
      }
    }
  }
  return { data: Float32Array.from(out), vertexCount: out.length / 6 };
}
