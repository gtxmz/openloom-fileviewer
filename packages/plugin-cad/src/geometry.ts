/**
 * CAD 二维几何构造：圆弧/椭圆弧转三次贝塞尔、凸度（bulge）多段线、样条求值。
 * 坐标保持 CAD 世界坐标（y 轴向上、角度逆时针），由渲染器统一翻转 y 轴。
 */
import { pathBounds, transformPath, type Matrix, type PathCmd } from "@open-loom.com/fileviewer-core";

export interface Point2 {
  x: number;
  y: number;
}

/** 椭圆弧（参数区间）转三次贝塞尔：P(t) = C + M·cos t + m·sin t，t1 > t0 为逆时针 */
export function ellipseArcCmds(
  cx: number,
  cy: number,
  majorX: number,
  majorY: number,
  minorX: number,
  minorY: number,
  t0: number,
  t1: number
): PathCmd[] {
  let sweep = t1 - t0;
  if (Math.abs(sweep) < 1e-9) return [];
  if (sweep < 0) sweep += Math.PI * 2;
  const segs = Math.max(1, Math.ceil(sweep / (Math.PI / 2)));
  const delta = sweep / segs;
  const k = (4 / 3) * Math.tan(delta / 4);
  const cmds: PathCmd[] = [];
  const px = (t: number): number => cx + majorX * Math.cos(t) + minorX * Math.sin(t);
  const py = (t: number): number => cy + majorY * Math.cos(t) + minorY * Math.sin(t);
  const dx = (t: number): number => -majorX * Math.sin(t) + minorX * Math.cos(t);
  const dy = (t: number): number => -majorY * Math.sin(t) + minorY * Math.cos(t);
  cmds.push({ c: "M", x: px(t0), y: py(t0) });
  let t = t0;
  for (let i = 0; i < segs; i++) {
    const t2 = t + delta;
    cmds.push({
      c: "C",
      x1: px(t) + k * dx(t),
      y1: py(t) + k * dy(t),
      x2: px(t2) - k * dx(t2),
      y2: py(t2) - k * dy(t2),
      x: px(t2),
      y: py(t2)
    });
    t = t2;
  }
  return cmds;
}

/** 整圆（四段贝塞尔，逆时针） */
export function circleCmds(cx: number, cy: number, r: number): PathCmd[] {
  const cmds = ellipseArcCmds(cx, cy, r, 0, 0, r, 0, Math.PI * 2);
  cmds.push({ c: "Z" });
  return cmds;
}

/** 凸度多段线单段弧：从 p1 到 p2，bulge = tan(包含角/4)，正值为逆时针 */
export function bulgeSegmentCmds(
  p1: Point2,
  p2: Point2,
  bulge: number,
  out: PathCmd[]
): void {
  if (!Number.isFinite(bulge) || Math.abs(bulge) < 1e-9) {
    out.push({ c: "L", x: p2.x, y: p2.y });
    return;
  }
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const chord = Math.hypot(dx, dy);
  if (chord < 1e-12) {
    out.push({ c: "L", x: p2.x, y: p2.y });
    return;
  }
  const theta = 4 * Math.atan(bulge);
  const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
  // 圆心在弦中垂线上：h = r * cos(theta/2)，顺时针（theta<0）时偏移方向取反
  const h = r * Math.cos(theta / 2) * (theta < 0 ? -1 : 1);
  const nx = -dy / chord;
  const ny = dx / chord;
  const mx = (p1.x + p2.x) / 2;
  const my = (p1.y + p2.y) / 2;
  const cx = mx + nx * h;
  const cy = my + ny * h;
  const a0 = Math.atan2(p1.y - cy, p1.x - cx);
  if (theta > 0) {
    const arc = ellipseArcCmds(cx, cy, r, 0, 0, r, a0, a0 + theta);
    for (let i = 1; i < arc.length; i++) out.push(arc[i]);
  } else {
    // 顺时针弧：按逆时针从终点绕回起点生成同一条弧，再反转各三次贝塞尔段
    const arc = ellipseArcCmds(cx, cy, r, 0, 0, r, a0 + theta, a0);
    for (let i = arc.length - 1; i >= 1; i--) {
      const seg = arc[i];
      const prev = arc[i - 1];
      if (seg.c !== "C" || prev.c === "Z") continue;
      out.push({ c: "C", x1: seg.x2, y1: seg.y2, x2: seg.x1, y2: seg.y1, x: prev.x, y: prev.y });
    }
  }
}

export interface PolyVertex extends Point2 {
  bulge?: number;
}

/** 多段线（顶点带凸度）转路径命令 */
export function polylineCmds(vertices: readonly PolyVertex[], closed: boolean): PathCmd[] {
  if (vertices.length === 0) return [];
  const out: PathCmd[] = [{ c: "M", x: vertices[0].x, y: vertices[0].y }];
  for (let i = 0; i + 1 < vertices.length; i++) {
    bulgeSegmentCmds(vertices[i], vertices[i + 1], vertices[i].bulge ?? 0, out);
  }
  if (closed && vertices.length > 2) {
    bulgeSegmentCmds(vertices[vertices.length - 1], vertices[0], vertices[vertices.length - 1].bulge ?? 0, out);
    out.push({ c: "Z" });
  }
  return out;
}

/** 矩形四角点（SOLID/TRACE 顺序：10,11,13,12）转闭合填充路径 */
export function quadFillCmds(p0: Point2, p1: Point2, p2: Point2, p3: Point2, hasFourth: boolean): PathCmd[] {
  const pts = hasFourth ? [p0, p1, p3, p2] : [p0, p1, p2];
  const cmds: PathCmd[] = [
    { c: "M", x: pts[0].x, y: pts[0].y },
    { c: "L", x: pts[1].x, y: pts[1].y },
    { c: "L", x: pts[2].x, y: pts[2].y },
    { c: "Z" }
  ];
  return cmds;
}

/** 折线（无凸度）转路径命令 */
export function lineStripCmds(points: readonly Point2[], closed: boolean): PathCmd[] {
  return polylineCmds(points, closed);
}

/* ───────────────────────── 样条（B-spline / NURBS） ───────────────────────── */

export interface SplineData {
  degree: number;
  knots: number[];
  controlPoints: Point2[];
  weights: number[];
  closed: boolean;
  rational: boolean;
  periodic: boolean;
  fitPoints: Point2[];
}

/** de Boor 求值：在第 span 段（knots[span] <= t < knots[span+1]）计算 B 样条曲线点 */
function deBoor(degree: number, knots: readonly number[], cps: readonly Point2[], ws: readonly number[], t: number): Point2 {
  const n = cps.length;
  let span = degree;
  while (span < n - 1 && knots[span + 1] <= t) span++;
  if (span > n - 1) span = n - 1;
  const d: { x: number; y: number; w: number }[] = [];
  for (let j = 0; j <= degree; j++) {
    const idx = Math.min(Math.max(span - degree + j, 0), n - 1);
    const w = ws[idx] ?? 1;
    d.push({ x: cps[idx].x * w, y: cps[idx].y * w, w });
  }
  for (let r = 1; r <= degree; r++) {
    for (let j = degree; j >= r; j--) {
      const i = span - degree + j;
      const denom = knots[i + degree - r + 1] - knots[i];
      const alpha = Math.abs(denom) < 1e-12 ? 0 : (t - knots[i]) / denom;
      d[j] = {
        x: d[j - 1].x * (1 - alpha) + d[j].x * alpha,
        y: d[j - 1].y * (1 - alpha) + d[j].y * alpha,
        w: d[j - 1].w * (1 - alpha) + d[j].w * alpha
      };
    }
  }
  const last = d[degree];
  const w = Math.abs(last.w) < 1e-12 ? 1 : last.w;
  return { x: last.x / w, y: last.y / w };
}

/** Catmull-Rom 样条（仅提供拟合点时降级使用） */
function catmullRom(points: readonly Point2[], closed: boolean, samplesPerSeg: number): PathCmd[] {
  const n = points.length;
  if (n === 0) return [];
  const out: PathCmd[] = [{ c: "M", x: points[0].x, y: points[0].y }];
  if (n === 1) return out;
  if (n === 2) {
    out.push({ c: "L", x: points[1].x, y: points[1].y });
    return out;
  }
  const at = (i: number): Point2 => {
    if (closed) return points[((i % n) + n) % n];
    if (i < 0) return { x: 2 * points[0].x - points[1].x, y: 2 * points[0].y - points[1].y };
    if (i >= n) return { x: 2 * points[n - 1].x - points[n - 2].x, y: 2 * points[n - 1].y - points[n - 2].y };
    return points[i];
  };
  const segCount = closed ? n : n - 1;
  for (let i = 0; i < segCount; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    for (let s = 1; s <= samplesPerSeg; s++) {
      const t = s / samplesPerSeg;
      const t2 = t * t;
      const t3 = t2 * t;
      const x = 0.5 * (2 * p1.x + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3);
      const y = 0.5 * (2 * p1.y + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3);
      out.push({ c: "L", x, y });
    }
  }
  if (closed) out.push({ c: "Z" });
  return out;
}

/** 样条转折线路径命令（解析阶段离散化到足够平滑） */
export function splineCmds(spline: SplineData): PathCmd[] {
  const { degree, knots, controlPoints, weights } = spline;
  const cpCount = controlPoints.length;
  if (cpCount === 0) {
    if (spline.fitPoints.length === 0) return [];
    return catmullRom(spline.fitPoints, spline.closed, 10);
  }
  const useFitOnly = knots.length < cpCount + degree + 1;
  if (useFitOnly) {
    const pts = spline.fitPoints.length > 1 ? spline.fitPoints : controlPoints;
    return catmullRom(pts, spline.closed, 10);
  }
  const start = knots[degree];
  const end = knots[cpCount];
  if (!(end > start)) {
    return catmullRom(spline.fitPoints.length > 1 ? spline.fitPoints : controlPoints, spline.closed, 10);
  }
  const samples = Math.min(2000, Math.max(24, cpCount * 12));
  const out: PathCmd[] = [];
  for (let i = 0; i <= samples; i++) {
    const t = start + ((end - start) * i) / samples;
    const p = deBoor(degree, knots, controlPoints, weights, Math.min(t, end - 1e-12));
    if (i === 0) out.push({ c: "M", x: p.x, y: p.y });
    else out.push({ c: "L", x: p.x, y: p.y });
  }
  if (spline.closed) out.push({ c: "Z" });
  return out;
}

/* ───────────────────────── 变换与包围盒 ───────────────────────── */

/** 对路径应用 2D 仿射矩阵（复用 core 的 transformPath；Matrix 布局 a b c d e f） */
export { transformPath, pathBounds };

export function unionBounds(
  a: [number, number, number, number],
  b: [number, number, number, number]
): [number, number, number, number] {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}

export function emptyBounds(): [number, number, number, number] {
  return [Infinity, Infinity, -Infinity, -Infinity];
}

export function cmdsBBox(cmds: readonly PathCmd[]): [number, number, number, number] {
  const b = pathBounds(cmds);
  return [b.x, b.y, b.x + b.w, b.y + b.h];
}

/** 组合仿射矩阵（与 core Matrix 一致：x' = a*x + c*y + e，y' = b*x + d*y + f） */
export function multiply(m1: Matrix, m2: Matrix): Matrix {
  return {
    a: m1.a * m2.a + m1.c * m2.b,
    b: m1.b * m2.a + m1.d * m2.b,
    c: m1.a * m2.c + m1.c * m2.d,
    d: m1.b * m2.c + m1.d * m2.d,
    e: m1.a * m2.e + m1.c * m2.f + m1.e,
    f: m1.b * m2.e + m1.d * m2.f + m1.f
  };
}

export function identity(): Matrix {
  return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
}

export function translate(tx: number, ty: number): Matrix {
  return { a: 1, b: 0, c: 0, d: 1, e: tx, f: ty };
}

export function rotate(rad: number): Matrix {
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 };
}

export function scale(sx: number, sy: number): Matrix {
  return { a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 };
}

export function applyPoint(m: Matrix, x: number, y: number): Point2 {
  return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
}
