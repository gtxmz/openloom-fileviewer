/**
 * DrawingML 路径与 2D 仿射变换原语。
 * 路径命令统一为 M / L / C / Q / Z；圆弧（arcTo）在解析阶段转为三次贝塞尔（C）。
 * 所有坐标单位为 px；角度单位为度（顺时针为正，与 Canvas 一致）。
 */

export type PathCmd =
  | { c: "M"; x: number; y: number }
  | { c: "L"; x: number; y: number }
  | { c: "C"; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
  | { c: "Q"; x1: number; y1: number; x: number; y: number }
  | { c: "Z" };

export interface Matrix {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export interface Bounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

/* ───────────────────────── 矩阵 ───────────────────────── */

export function identityMatrix(): Matrix {
  return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
}

/** 组合矩阵：先应用 m2，再应用 m1 */
export function multiplyMatrix(m1: Matrix, m2: Matrix): Matrix {
  return {
    a: m1.a * m2.a + m1.c * m2.b,
    b: m1.b * m2.a + m1.d * m2.b,
    c: m1.a * m2.c + m1.c * m2.d,
    d: m1.b * m2.c + m1.d * m2.d,
    e: m1.a * m2.e + m1.c * m2.f + m1.e,
    f: m1.b * m2.e + m1.d * m2.f + m1.f
  };
}

export function translateMatrix(tx: number, ty: number): Matrix {
  return { a: 1, b: 0, c: 0, d: 1, e: tx, f: ty };
}

export function scaleMatrix(sx: number, sy: number = sx): Matrix {
  return { a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 };
}

/** 旋转矩阵（度，顺时针为正） */
export function rotateMatrix(deg: number): Matrix {
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 };
}

export function flipMatrix(flipH: boolean, flipV: boolean): Matrix {
  return scaleMatrix(flipH ? -1 : 1, flipV ? -1 : 1);
}

/** 围绕 (cx, cy) 旋转（度） */
export function rotateAboutMatrix(deg: number, cx: number, cy: number): Matrix {
  return multiplyMatrix(multiplyMatrix(translateMatrix(cx, cy), rotateMatrix(deg)), translateMatrix(-cx, -cy));
}

export function transformPoint(m: Matrix, x: number, y: number): [number, number] {
  return [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f];
}

/** 仿射变换整条路径（C/Q 的控制点按仿射映射保持曲线形状精确） */
export function transformPath(cmds: readonly PathCmd[], m: Matrix): PathCmd[] {
  const out: PathCmd[] = [];
  for (const cmd of cmds) {
    switch (cmd.c) {
      case "M":
      case "L": {
        const [x, y] = transformPoint(m, cmd.x, cmd.y);
        out.push({ c: cmd.c, x, y });
        break;
      }
      case "C": {
        const [x1, y1] = transformPoint(m, cmd.x1, cmd.y1);
        const [x2, y2] = transformPoint(m, cmd.x2, cmd.y2);
        const [x, y] = transformPoint(m, cmd.x, cmd.y);
        out.push({ c: "C", x1, y1, x2, y2, x, y });
        break;
      }
      case "Q": {
        const [x1, y1] = transformPoint(m, cmd.x1, cmd.y1);
        const [x, y] = transformPoint(m, cmd.x, cmd.y);
        out.push({ c: "Q", x1, y1, x, y });
        break;
      }
      case "Z":
        out.push({ c: "Z" });
        break;
    }
  }
  return out;
}

/* ───────────────────────── 圆弧转贝塞尔 ───────────────────────── */

export interface ArcResult {
  cmds: PathCmd[];
  endX: number;
  endY: number;
}

/**
 * DrawingML arcTo 转三次贝塞尔。
 * 当前点位于椭圆角度 stAng（1/60000 度）对应的位置，椭圆中心由当前点反推；
 * 沿 swAng 方向扫过弧段，返回 C 命令序列与终点。
 */
export function arcToBeziers(startX: number, startY: number, wR: number, hR: number, stAng: number, swAng: number): ArcResult {
  const rx = Math.abs(wR);
  const ry = Math.abs(hR);
  const a0 = stAng * (Math.PI / 10800000);
  const sweep = swAng * (Math.PI / 10800000);
  const cx = startX - rx * Math.cos(a0);
  const cy = startY - ry * Math.sin(a0);
  const cmds: PathCmd[] = [];
  if (rx === 0 || ry === 0 || sweep === 0) {
    const a1 = a0 + sweep;
    return { cmds, endX: cx + rx * Math.cos(a1), endY: cy + ry * Math.sin(a1) };
  }
  const segments = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
  const delta = sweep / segments;
  const k = (4 / 3) * Math.tan(delta / 4);
  let theta = a0;
  for (let i = 0; i < segments; i++) {
    const theta2 = theta + delta;
    const cos1 = Math.cos(theta);
    const sin1 = Math.sin(theta);
    const cos2 = Math.cos(theta2);
    const sin2 = Math.sin(theta2);
    const p1x = cx + rx * cos1;
    const p1y = cy + ry * sin1;
    const p2x = cx + rx * cos2;
    const p2y = cy + ry * sin2;
    cmds.push({
      c: "C",
      x1: p1x - k * rx * sin1,
      y1: p1y + k * ry * cos1,
      x2: p2x + k * rx * sin2,
      y2: p2y - k * ry * cos2,
      x: p2x,
      y: p2y
    });
    theta = theta2;
  }
  const last = cmds[cmds.length - 1];
  const end = last && last.c === "C" ? { endX: last.x, endY: last.y } : { endX: cx + rx * Math.cos(a0 + sweep), endY: cy + ry * Math.sin(a0 + sweep) };
  return { cmds, ...end };
}

/** 生成整圆/椭圆（由四段三次贝塞尔组成，顺时针） */
export function ellipseCmds(cx: number, cy: number, rx: number, ry: number): PathCmd[] {
  const k = 0.5522847498307936;
  const kx = rx * k;
  const ky = ry * k;
  const cmds: PathCmd[] = [
    { c: "M", x: cx, y: cy - ry },
    { c: "C", x1: cx + kx, y1: cy - ry, x2: cx + rx, y2: cy - ky, x: cx + rx, y: cy },
    { c: "C", x1: cx + rx, y1: cy + ky, x2: cx + kx, y2: cy + ry, x: cx, y: cy + ry },
    { c: "C", x1: cx - kx, y1: cy + ry, x2: cx - rx, y2: cy + ky, x: cx - rx, y: cy },
    { c: "C", x1: cx - rx, y1: cy - ky, x2: cx - kx, y2: cy - ry, x: cx, y: cy - ry },
    { c: "Z" }
  ];
  return cmds;
}

/* ───────────────────────── 包围盒 ───────────────────────── */

function cubicExtrema(p0: number, p1: number, p2: number, p3: number): number[] {
  // 导数：3[(p1-p0)(1-t)² + 2(p2-p1)(1-t)t + (p3-p2)t²] = 0
  const a = -p0 + 3 * p1 - 3 * p2 + p3;
  const b = 2 * (p0 - 2 * p1 + p2);
  const c = p1 - p0;
  const roots: number[] = [];
  if (Math.abs(a) < 1e-12) {
    if (Math.abs(b) > 1e-12) roots.push(-c / b);
  } else {
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const sq = Math.sqrt(disc);
      roots.push((-b + sq) / (2 * a), (-b - sq) / (2 * a));
    }
  }
  return roots.filter(t => t > 0 && t < 1);
}

function cubicAt(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const mt = 1 - t;
  return mt * mt * mt * p0 + 3 * mt * mt * t * p1 + 3 * mt * t * t * p2 + t * t * t * p3;
}

function quadAt(p0: number, p1: number, p2: number, t: number): number {
  const mt = 1 - t;
  return mt * mt * p0 + 2 * mt * t * p1 + t * t * p2;
}

/** 路径包围盒（含曲线精确极值） */
export function pathBounds(cmds: readonly PathCmd[]): Bounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  const add = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  for (const cmd of cmds) {
    switch (cmd.c) {
      case "M":
        cx = sx = cmd.x;
        cy = sy = cmd.y;
        add(cx, cy);
        break;
      case "L":
        add(cx, cy);
        cx = cmd.x;
        cy = cmd.y;
        add(cx, cy);
        break;
      case "Q": {
        add(cx, cy);
        add(cmd.x, cmd.y);
        for (const t of [0.25, 0.5, 0.75]) add(quadAt(cx, cmd.x1, cmd.x, t), quadAt(cy, cmd.y1, cmd.y, t));
        // 精确极值
        const qx = (cx - cmd.x1) / (cx - 2 * cmd.x1 + cmd.x);
        const qy = (cy - cmd.y1) / (cy - 2 * cmd.y1 + cmd.y);
        if (qx > 0 && qx < 1) add(quadAt(cx, cmd.x1, cmd.x, qx), cy);
        if (qy > 0 && qy < 1) add(cx, quadAt(cy, cmd.y1, cmd.y, qy));
        cx = cmd.x;
        cy = cmd.y;
        break;
      }
      case "C": {
        add(cx, cy);
        add(cmd.x, cmd.y);
        // 对两轴分别求导取极值点，并计算极值点处的完整二维坐标
        for (const t of cubicExtrema(cx, cmd.x1, cmd.x2, cmd.x)) add(cubicAt(cx, cmd.x1, cmd.x2, cmd.x, t), cubicAt(cy, cmd.y1, cmd.y2, cmd.y, t));
        for (const t of cubicExtrema(cy, cmd.y1, cmd.y2, cmd.y)) add(cubicAt(cx, cmd.x1, cmd.x2, cmd.x, t), cubicAt(cy, cmd.y1, cmd.y2, cmd.y, t));
        cx = cmd.x;
        cy = cmd.y;
        break;
      }
      case "Z":
        cx = sx;
        cy = sy;
        break;
    }
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, w: 0, h: 0 };
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/* ───────────────────────── Canvas / SVG 输出 ───────────────────────── */

/** 把路径命令写入 Canvas 当前路径（不调用 beginPath/fill/stroke） */
export function paintPath(ctx: CanvasRenderingContext2D, cmds: readonly PathCmd[]): void {
  for (const cmd of cmds) {
    switch (cmd.c) {
      case "M":
        ctx.moveTo(cmd.x, cmd.y);
        break;
      case "L":
        ctx.lineTo(cmd.x, cmd.y);
        break;
      case "C":
        if (typeof ctx.bezierCurveTo === "function") ctx.bezierCurveTo(cmd.x1, cmd.y1, cmd.x2, cmd.y2, cmd.x, cmd.y);
        else ctx.lineTo(cmd.x, cmd.y);
        break;
      case "Q":
        if (typeof ctx.quadraticCurveTo === "function") ctx.quadraticCurveTo(cmd.x1, cmd.y1, cmd.x, cmd.y);
        else ctx.lineTo(cmd.x, cmd.y);
        break;
      case "Z":
        if (typeof ctx.closePath === "function") ctx.closePath();
        break;
    }
  }
}

const fmt = (n: number): string => {
  const r = Math.round(n * 1000) / 1000;
  return Object.is(r, -0) ? "0" : String(r);
};

/** 路径转 SVG path d 字符串 */
export function pathToSvg(cmds: readonly PathCmd[]): string {
  const parts: string[] = [];
  for (const cmd of cmds) {
    switch (cmd.c) {
      case "M":
        parts.push(`M${fmt(cmd.x)} ${fmt(cmd.y)}`);
        break;
      case "L":
        parts.push(`L${fmt(cmd.x)} ${fmt(cmd.y)}`);
        break;
      case "C":
        parts.push(`C${fmt(cmd.x1)} ${fmt(cmd.y1)} ${fmt(cmd.x2)} ${fmt(cmd.y2)} ${fmt(cmd.x)} ${fmt(cmd.y)}`);
        break;
      case "Q":
        parts.push(`Q${fmt(cmd.x1)} ${fmt(cmd.y1)} ${fmt(cmd.x)} ${fmt(cmd.y)}`);
        break;
      case "Z":
        parts.push("Z");
        break;
    }
  }
  return parts.join(" ");
}

/** 由命令序列构造闭合矩形（顺时针） */
export function rectCmds(x: number, y: number, w: number, h: number): PathCmd[] {
  return [
    { c: "M", x, y },
    { c: "L", x: x + w, y },
    { c: "L", x: x + w, y: y + h },
    { c: "L", x, y: y + h },
    { c: "Z" }
  ];
}

/** 由点列构造闭合多边形 */
export function polygonCmds(points: readonly (readonly [number, number])[]): PathCmd[] {
  if (points.length === 0) return [];
  const cmds: PathCmd[] = [{ c: "M", x: points[0][0], y: points[0][1] }];
  for (let i = 1; i < points.length; i++) cmds.push({ c: "L", x: points[i][0], y: points[i][1] });
  cmds.push({ c: "Z" });
  return cmds;
}
