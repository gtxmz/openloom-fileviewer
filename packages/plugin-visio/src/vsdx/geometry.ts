/** Visio Geometry 节解析：把 Shapesheet 路径行转换为本地坐标（英寸，y 向上）路径命令 */
import type { VisioPathCmd } from "../model";
import type { RawCell, RawRow, RawSection, SheetRuntime } from "./sheet";

export interface GeometrySectionResult {
  cmds: VisioPathCmd[];
  noFill: boolean;
  noLine: boolean;
  noShow: boolean;
  /** 使用近似处理的非标准行类型 */
  approximations: string[];
}

const EPS = 1e-9;

function cellNum(cell: RawCell | undefined, fallback: number): number {
  if (!cell) return fallback;
  const v = cell.v;
  if (v === undefined) return fallback;
  const t = v.trim();
  if (!t) return fallback;
  const u = t.toUpperCase();
  if (u === "INH" || u === "THEMED" || u === "NO FORMULA") return fallback;
  const n = parseFloat(t);
  return isFinite(n) ? n : fallback;
}

function cellBool(cell: RawCell | undefined, fallback: boolean): boolean {
  if (!cell) return fallback;
  const v = cell.v;
  if (v === undefined) return fallback;
  const t = v.trim().toUpperCase();
  if (!t) return fallback;
  if (t === "TRUE" || t === "1" || t === "-1") return true;
  if (t === "FALSE" || t === "0") return false;
  return fallback;
}

function normAngle(a: number): number {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x <= -Math.PI) x += Math.PI * 2;
  return x;
}

function appendCircularArc(
  out: VisioPathCmd[],
  cx: number,
  cy: number,
  r: number,
  a0: number,
  sweep: number
): void {
  if (r <= 0 || Math.abs(sweep) < EPS) return;
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-6));
  const dt = sweep / n;
  const k = (4 / 3) * Math.tan(dt / 4);
  for (let i = 0; i < n; i++) {
    const t0 = a0 + dt * i;
    const t1 = t0 + dt;
    const c0 = Math.cos(t0);
    const s0 = Math.sin(t0);
    const c1 = Math.cos(t1);
    const s1 = Math.sin(t1);
    const p0x = cx + r * c0;
    const p0y = cy + r * s0;
    const p3x = cx + r * c1;
    const p3y = cy + r * s1;
    const d0x = -r * s0;
    const d0y = r * c0;
    const d1x = -r * s1;
    const d1y = r * c1;
    out.push({
      c: "C",
      x1: p0x + k * d0x,
      y1: p0y + k * d0y,
      x2: p3x - k * d1x,
      y2: p3y - k * d1y,
      x: p3x,
      y: p3y
    });
  }
}

function appendArcTo(
  out: VisioPathCmd[],
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  sag: number
): void {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const L = Math.hypot(dx, dy);
  if (L < EPS || Math.abs(sag) < EPS) {
    out.push({ c: "L", x: x1, y: y1 });
    return;
  }
  const mx = (x0 + x1) / 2;
  const my = (y0 + y1) / 2;
  const nx = -dy / L;
  const ny = dx / L;
  const s = Math.abs(sag);
  const R = (L * L / 4 + s * s) / (2 * s);
  const sign = sag > 0 ? 1 : -1;
  const cX = mx - nx * sign * (R - s);
  const cY = my - ny * sign * (R - s);
  const a0 = Math.atan2(y0 - cY, x0 - cX);
  const a1 = Math.atan2(y1 - cY, x1 - cX);
  const apexAngle = Math.atan2(my + ny * sag - cY, mx + nx * sag - cX);
  const dApex = normAngle(apexAngle - a0);
  const s1 = normAngle(a1 - a0);
  const candidates = [s1, s1 > 0 ? s1 - Math.PI * 2 : s1 + Math.PI * 2];
  let sweep = s1;
  if (Math.abs(dApex) > EPS) {
    for (const cand of candidates) {
      if (Math.sign(cand) === Math.sign(dApex) && Math.abs(dApex) <= Math.abs(cand) + 1e-7) {
        sweep = cand;
        break;
      }
    }
  }
  appendCircularArc(out, cX, cY, R, a0, sweep);
}

function solve3(m: number[][], b: number[]): [number, number, number] | undefined {
  const a = [
    [m[0][0], m[0][1], m[0][2], b[0]],
    [m[1][0], m[1][1], m[1][2], b[1]],
    [m[2][0], m[2][1], m[2][2], b[2]]
  ];
  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let r = col + 1; r < 3; r++) {
      if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    }
    if (Math.abs(a[pivot][col]) < 1e-12) return undefined;
    if (pivot !== col) {
      const tmp = a[col];
      a[col] = a[pivot];
      a[pivot] = tmp;
    }
    const pv = a[col][col];
    for (let c = col; c < 4; c++) a[col][c] /= pv;
    for (let r = 0; r < 3; r++) {
      if (r === col) continue;
      const f = a[r][col];
      if (Math.abs(f) < 1e-15) continue;
      for (let c = col; c < 4; c++) a[r][c] -= f * a[col][c];
    }
  }
  return [a[0][3], a[1][3], a[2][3]];
}

function appendEllipticalArcTo(
  out: VisioPathCmd[],
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  ax: number,
  ay: number,
  angle: number,
  ratioRaw: number
): boolean {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const toUV = (x: number, y: number): [number, number] => [x * cos + y * sin, -x * sin + y * cos];
  const toXY = (u: number, v: number): [number, number] => [u * cos - v * sin, u * sin + v * cos];
  let ratio = ratioRaw;
  if (!isFinite(ratio) || ratio <= 0) ratio = 1;
  // Visio 的 D 可能表示长轴/短轴（>=1），统一转换为 v/u 比例
  if (ratio > 1.0001) ratio = 1 / ratio;
  const invR2 = 1 / (ratio * ratio);

  const pts: Array<[number, number]> = [
    toUV(x0, y0),
    toUV(ax, ay),
    toUV(x1, y1)
  ];
  const mat: number[][] = [];
  const rhs: number[] = [];
  for (const [u, v] of pts) {
    mat.push([-2 * u, -2 * v, 1]);
    rhs.push(-(u * u + (v * v) * invR2));
  }
  const sol = solve3(mat, rhs);
  if (!sol) return false;
  const cx = sol[0];
  const q = sol[1]; // cy / ratio^2
  const K = sol[2];
  const cy = q * ratio * ratio;
  const S = cx * cx + cy * cy * invR2 - K;
  if (!isFinite(S) || S <= 1e-12) return false;
  const a = Math.sqrt(S);
  const b = a * ratio;
  if (!isFinite(a) || !isFinite(b) || a < 1e-9 || b < 1e-9) return false;

  const theta = (p: [number, number]): number => Math.atan2((p[1] - cy) / b, (p[0] - cx) / a);
  const th0 = theta(pts[0]);
  const thm = theta(pts[1]);
  const th1 = theta(pts[2]);
  const dMid = normAngle(thm - th0);
  const s1 = normAngle(th1 - th0);
  const candidates = [s1, s1 > 0 ? s1 - Math.PI * 2 : s1 + Math.PI * 2];
  let sweep = s1;
  if (Math.abs(dMid) > EPS) {
    for (const cand of candidates) {
      if (Math.sign(cand) === Math.sign(dMid) && Math.abs(dMid) <= Math.abs(cand) + 1e-7) {
        sweep = cand;
        break;
      }
    }
  }

  const segs = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-6));
  const dt = sweep / segs;
  const k = (4 / 3) * Math.tan(dt / 4);
  for (let i = 0; i < segs; i++) {
    const t0 = th0 + dt * i;
    const t1 = t0 + dt;
    const evalP = (t: number): [number, number] => [cx + a * Math.cos(t), cy + b * Math.sin(t)];
    const evalD = (t: number): [number, number] => [-a * Math.sin(t), b * Math.cos(t)];
    const [u0, v0] = evalP(t0);
    const [u3, v3] = evalP(t1);
    const [du0, dv0] = evalD(t0);
    const [du1, dv1] = evalD(t1);
    const p0 = toXY(u0, v0);
    const p3 = toXY(u3, v3);
    const d0 = toXY(du0, dv0);
    const d1 = toXY(du1, dv1);
    out.push({
      c: "C",
      x1: p0[0] + k * d0[0],
      y1: p0[1] + k * d0[1],
      x2: p3[0] - k * d1[0],
      y2: p3[1] - k * d1[1],
      x: p3[0],
      y: p3[1]
    });
  }
  return true;
}

function appendEllipse(
  out: VisioPathCmd[],
  cx: number,
  cy: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): void {
  if (Math.hypot(ax, ay) < EPS && Math.hypot(bx, by) < EPS) return;
  const dt = Math.PI / 2;
  const k = (4 / 3) * Math.tan(dt / 4);
  const P = (t: number): [number, number] => [
    cx + ax * Math.cos(t) + bx * Math.sin(t),
    cy + ay * Math.cos(t) + by * Math.sin(t)
  ];
  const D = (t: number): [number, number] => [
    -ax * Math.sin(t) + bx * Math.cos(t),
    -ay * Math.sin(t) + by * Math.cos(t)
  ];
  const start = P(0);
  out.push({ c: "M", x: start[0], y: start[1] });
  for (let i = 0; i < 4; i++) {
    const t0 = i * dt;
    const t1 = t0 + dt;
    const p0 = P(t0);
    const p3 = P(t1);
    const d0 = D(t0);
    const d1 = D(t1);
    out.push({
      c: "C",
      x1: p0[0] + k * d0[0],
      y1: p0[1] + k * d0[1],
      x2: p3[0] - k * d1[0],
      y2: p3[1] - k * d1[1],
      x: p3[0],
      y: p3[1]
    });
  }
  out.push({ c: "Z" });
}

interface RowState {
  X: number;
  Y: number;
  A: number;
  B: number;
  C: number;
  D: number;
  curX: number;
  curY: number;
}

function rowValues(row: RawRow, state: RowState): RowState {
  const next: RowState = { ...state };
  const keys: Array<keyof RowState> = ["X", "Y", "A", "B", "C", "D"];
  for (const k of keys) {
    const cell = row.cells[k];
    if (cell) {
      const raw = cell.v;
      if (raw !== undefined) {
        const t = raw.trim();
        const up = t.toUpperCase();
        if (t && up !== "INH" && up !== "THEMED" && up !== "NO FORMULA") {
          const n = parseFloat(t);
          if (isFinite(n)) next[k] = n;
        }
      }
    }
  }
  return next;
}

/** 解析 PolylineTo 的 A 单元格：POLYLINE(dx1,dy1,...) 或直接逗号/空格分隔的相对偏移对 */
export function parsePolylineA(raw: string): Array<[number, number]> {
  let s = raw.trim();
  if (!s) return [];
  const fn = /^POLYLINE\s*\((.*)\)\s*$/i.exec(s);
  if (fn) s = fn[1];
  const nums = s.match(/-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/g);
  if (!nums || nums.length < 2) return [];
  const pts: Array<[number, number]> = [];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    pts.push([parseFloat(nums[i]), parseFloat(nums[i + 1])]);
  }
  return pts;
}

export interface NurbsCurve {
  degree: number;
  knots: number[];
  /** 控制点：权重 + 本地坐标（英寸，y 向上） */
  points: Array<{ x: number; y: number; w: number }>;
}

/**
 * 解析 NURBSTo 的 E 单元格公式 NURBS(knot1, ..., knotK, degree, w1, x1, y1, ...)。
 * 自动枚举可能的次数以从参数总数反推节点数与控制点数；失败返回 undefined。
 */
export function parseNurbsFormula(raw: string): NurbsCurve | undefined {
  let s = raw.trim();
  if (!s) return undefined;
  const fn = /^NURBS\s*\((.*)\)\s*$/i.exec(s);
  if (fn) s = fn[1];
  const nums = s.match(/-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/g);
  if (!nums) return undefined;
  const arr = nums.map(n => parseFloat(n));
  const total = arr.length;
  for (let degree = 1; degree <= 3; degree++) {
    const rem = total - degree - 2;
    if (rem < 0 || rem % 4 !== 0) continue;
    const count = rem / 4; // 控制点数
    if (count < 2) continue;
    const knotCount = count + degree + 1;
    if (knotCount + 1 + count * 3 !== total) continue;
    const knots = arr.slice(0, knotCount);
    let monotonic = true;
    for (let i = 1; i < knots.length; i++) {
      if (knots[i] < knots[i - 1] - 1e-12) {
        monotonic = false;
        break;
      }
    }
    if (!monotonic) continue;
    const points: Array<{ x: number; y: number; w: number }> = [];
    let idx = knotCount + 1;
    let valid = true;
    for (let i = 0; i < count; i++) {
      const w = arr[idx];
      const x = arr[idx + 1];
      const y = arr[idx + 2];
      idx += 3;
      if (!isFinite(w) || !isFinite(x) || !isFinite(y) || w <= 0) {
        valid = false;
        break;
      }
      points.push({ x, y, w });
    }
    if (!valid) continue;
    return { degree, knots, points };
  }
  return undefined;
}

/** de Boor 算法求 NURBS 曲线上参数 u 处的点 */
export function evalNurbs(curve: NurbsCurve, u: number): [number, number] | undefined {
  const { degree: p, knots, points } = curve;
  const n = points.length;
  if (n === 0) return undefined;
  // 齐次坐标
  const hx: number[] = [];
  const hy: number[] = [];
  const hw: number[] = [];
  for (const pt of points) {
    hx.push(pt.x * pt.w);
    hy.push(pt.y * pt.w);
    hw.push(pt.w);
  }
  const uMin = knots[p];
  const uMax = knots[n];
  let t = u;
  if (!isFinite(t)) t = uMin;
  if (t < uMin) t = uMin;
  if (t > uMax) t = uMax;
  if (t === uMax) t = uMax - 1e-12;
  // 查找节点区间
  let k = p;
  for (let i = p; i < n; i++) {
    if (t >= knots[i] && t < knots[i + 1]) {
      k = i;
      break;
    }
    k = i;
  }
  if (k < p) k = p;
  if (k > n - 1) k = n - 1;
  const dx: number[] = [];
  const dy: number[] = [];
  const dw: number[] = [];
  for (let j = 0; j <= p; j++) {
    const idx = k - p + j;
    dx.push(hx[idx]);
    dy.push(hy[idx]);
    dw.push(hw[idx]);
  }
  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const i = k - p + j;
      const denom = knots[i + p - r + 1] - knots[i];
      const alpha = denom === 0 ? 0 : (t - knots[i]) / denom;
      dx[j] = (1 - alpha) * dx[j - 1] + alpha * dx[j];
      dy[j] = (1 - alpha) * dy[j - 1] + alpha * dy[j];
      dw[j] = (1 - alpha) * dw[j - 1] + alpha * dw[j];
    }
  }
  const w = dw[p];
  if (!isFinite(w) || Math.abs(w) < 1e-12) return undefined;
  return [dx[p] / w, dy[p] / w];
}

/** 将 NURBS 曲线采样为折线点（不含重复首点） */
export function sampleNurbs(curve: NurbsCurve, segments = 32): Array<[number, number]> {
  const { degree: p, knots, points } = curve;
  const n = points.length;
  const u0 = knots[p];
  const u1 = knots[n];
  if (!(u1 > u0)) return [];
  const out: Array<[number, number]> = [];
  const steps = Math.max(4, Math.min(256, segments));
  for (let i = 0; i <= steps; i++) {
    const u = u0 + ((u1 - u0) * i) / steps;
    const pt = evalNurbs(curve, u);
    if (pt) out.push(pt);
  }
  return out;
}

/** 由经过点（含起点）生成 Catmull-Rom 样条的贝塞尔控制点 */
function splineToBezier(points: Array<[number, number]>, startTangent?: [number, number]): VisioPathCmd[] {
  const out: VisioPathCmd[] = [];
  const n = points.length;
  if (n < 2) return out;
  const get = (i: number): [number, number] => {
    if (i < 0) {
      return [points[0][0] * 2 - points[1][0], points[0][1] * 2 - points[1][1]];
    }
    if (i >= n) {
      return [points[n - 1][0] * 2 - points[n - 2][0], points[n - 1][1] * 2 - points[n - 2][1]];
    }
    return points[i];
  };
  for (let i = 0; i < n - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const prev = get(i - 1);
    const next = get(i + 2);
    let c1x = p0[0] + (p1[0] - prev[0]) / 6;
    let c1y = p0[1] + (p1[1] - prev[1]) / 6;
    if (i === 0 && startTangent) {
      c1x = p0[0] + startTangent[0];
      c1y = p0[1] + startTangent[1];
    }
    const c2x = p1[0] - (next[0] - p0[0]) / 6;
    const c2y = p1[1] - (next[1] - p0[1]) / 6;
    out.push({ c: "C", x1: c1x, y1: c1y, x2: c2x, y2: c2y, x: p1[0], y: p1[1] });
  }
  return out;
}

function rowCellText(row: RawRow, name: string): string | undefined {
  const c = row.cells[name];
  if (!c || c.v === undefined) return undefined;
  const t = c.v.trim();
  if (!t) return undefined;
  const u = t.toUpperCase();
  if (u === "INH" || u === "THEMED" || u === "NO FORMULA") return undefined;
  return t;
}

export function buildGeometrySections(rt: SheetRuntime): GeometrySectionResult[] {
  const results: GeometrySectionResult[] = [];
  const width = rt.num("Width", 0);
  const height = rt.num("Height", 0);
  const sections = rt.ownSections("Geometry");
  for (const sec of sections) {
    results.push(buildGeometrySection(sec, width, height));
  }
  return results;
}

function buildGeometrySection(sec: RawSection, width: number, height: number): GeometrySectionResult {
  const out: VisioPathCmd[] = [];
  const approximations: string[] = [];
  const noFill = cellBool(sec.cells.NoFill, false);
  const noLine = cellBool(sec.cells.NoLine, false);
  const noShow = cellBool(sec.cells.NoShow, false);
  let state: RowState = { X: 0, Y: 0, A: 0, B: 0, C: 0, D: 0, curX: 0, curY: 0 };
  let warned = new Set<string>();
  let spline: { points: Array<[number, number]>; tangent?: [number, number] } | null = null;
  const flushSpline = (): void => {
    if (!spline) return;
    const cur = spline;
    spline = null;
    if (cur.points.length < 2) return;
    const cmds = splineToBezier(cur.points, cur.tangent);
    for (const c of cmds) out.push(c);
    const last = cur.points[cur.points.length - 1];
    state.curX = last[0];
    state.curY = last[1];
  };
  const isSplineRow = (t: string): boolean => t === "SplineStart" || t === "SplineKnot" || t === "RelSplineKnot";

  for (const row of sec.rows) {
    if (row.del) continue;
    const type = (row.t ?? row.name ?? "").trim();
    if (!type) continue;
    if (spline && !isSplineRow(type)) flushSpline();
    const st = rowValues(row, state);
    state = st;

    switch (type) {
      case "MoveTo": {
        out.push({ c: "M", x: st.X, y: st.Y });
        state.curX = st.X;
        state.curY = st.Y;
        break;
      }
      case "LineTo": {
        out.push({ c: "L", x: st.X, y: st.Y });
        state.curX = st.X;
        state.curY = st.Y;
        break;
      }
      case "RelMoveTo": {
        const x = st.X * width;
        const y = st.Y * height;
        out.push({ c: "M", x, y });
        state.curX = x;
        state.curY = y;
        break;
      }
      case "RelLineTo": {
        const x = st.X * width;
        const y = st.Y * height;
        out.push({ c: "L", x, y });
        state.curX = x;
        state.curY = y;
        break;
      }
      case "ArcTo": {
        appendArcTo(out, state.curX, state.curY, st.X, st.Y, st.A);
        state.curX = st.X;
        state.curY = st.Y;
        break;
      }
      case "EllipticalArcTo": {
        const ok = appendEllipticalArcTo(
          out,
          state.curX,
          state.curY,
          st.X,
          st.Y,
          st.A,
          st.B,
          st.C,
          st.D
        );
        if (!ok) {
          out.push({ c: "L", x: st.X, y: st.Y });
          if (!warned.has(type)) {
            warned.add(type);
            approximations.push(type);
          }
        }
        state.curX = st.X;
        state.curY = st.Y;
        break;
      }
      case "Ellipse": {
        appendEllipse(out, st.X, st.Y, st.A, st.B, st.C, st.D);
        state.curX = st.X + st.A;
        state.curY = st.Y + st.B;
        break;
      }
      case "CubBezTo": {
        out.push({
          c: "C",
          x1: st.A,
          y1: st.B,
          x2: st.C,
          y2: st.D,
          x: st.X,
          y: st.Y
        });
        state.curX = st.X;
        state.curY = st.Y;
        break;
      }
      case "QuadBezTo": {
        out.push({ c: "Q", x1: st.A, y1: st.B, x: st.X, y: st.Y });
        state.curX = st.X;
        state.curY = st.Y;
        break;
      }
      case "RelCubBezTo": {
        out.push({
          c: "C",
          x1: st.A * width,
          y1: st.B * height,
          x2: st.C * width,
          y2: st.D * height,
          x: st.X * width,
          y: st.Y * height
        });
        state.curX = st.X * width;
        state.curY = st.Y * height;
        break;
      }
      case "RelQuadBezTo": {
        out.push({
          c: "Q",
          x1: st.A * width,
          y1: st.B * height,
          x: st.X * width,
          y: st.Y * height
        });
        state.curX = st.X * width;
        state.curY = st.Y * height;
        break;
      }
      case "PolylineTo": {
        const aRaw = rowCellText(row, "A");
        const pairs = aRaw ? parsePolylineA(aRaw) : [];
        let px = state.curX;
        let py = state.curY;
        for (const [dx, dy] of pairs) {
          px += dx;
          py += dy;
          out.push({ c: "L", x: px, y: py });
        }
        out.push({ c: "L", x: st.X, y: st.Y });
        state.curX = st.X;
        state.curY = st.Y;
        break;
      }
      case "NURBSTo": {
        const eRaw = rowCellText(row, "E");
        const nurbs = eRaw ? parseNurbsFormula(eRaw) : undefined;
        if (nurbs) {
          const sampled = sampleNurbs(nurbs, Math.max(24, nurbs.points.length * 8));
          let skipFirst = true;
          for (const pt of sampled) {
            if (skipFirst && Math.hypot(pt[0] - state.curX, pt[1] - state.curY) < 1e-5) {
              skipFirst = false;
              continue;
            }
            skipFirst = false;
            out.push({ c: "L", x: pt[0], y: pt[1] });
          }
        } else {
          const hasCtrl = Math.hypot(st.A, st.B) > EPS || Math.hypot(st.C, st.D) > EPS;
          if (hasCtrl) {
            out.push({ c: "C", x1: st.A, y1: st.B, x2: st.C, y2: st.D, x: st.X, y: st.Y });
          } else {
            out.push({ c: "L", x: st.X, y: st.Y });
            if (!warned.has(type)) {
              warned.add(type);
              approximations.push(type);
            }
          }
        }
        state.curX = st.X;
        state.curY = st.Y;
        break;
      }
      case "SplineStart": {
        flushSpline();
        const start: [number, number] = [st.X, st.Y];
        let tangent: [number, number] | undefined;
        if (st.B > EPS) {
          tangent = [(Math.cos(st.A) * st.B) / 3, (Math.sin(st.A) * st.B) / 3];
        }
        spline = { points: [start], tangent };
        state.curX = st.X;
        state.curY = st.Y;
        break;
      }
      case "SplineKnot": {
        if (!spline) spline = { points: [[state.curX, state.curY]] };
        spline.points.push([st.X, st.Y]);
        state.curX = st.X;
        state.curY = st.Y;
        break;
      }
      case "RelSplineKnot": {
        if (!spline) spline = { points: [[state.curX, state.curY]] };
        const x = state.curX + st.X * width;
        const y = state.curY + st.Y * height;
        spline.points.push([x, y]);
        state.curX = x;
        state.curY = y;
        break;
      }
      case "SplineEnd": {
        flushSpline();
        break;
      }
      case "InfiniteLine":
      case "Connection":
        break;
      default: {
        // 未知行类型：尝试按直线近似（有坐标时）
        if (row.cells.X || row.cells.Y) {
          out.push({ c: "L", x: st.X, y: st.Y });
          state.curX = st.X;
          state.curY = st.Y;
        }
        if (!warned.has(type)) {
          warned.add(type);
          approximations.push(type);
        }
        break;
      }
    }
  }
  flushSpline();

  return { cmds: out, noFill, noLine, noShow, approximations };
}
