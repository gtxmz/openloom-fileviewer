/** Visio 插件内部使用的最小 2D 仿射矩阵与路径变换工具 */
import type { VisioMatrix, VisioPathCmd } from "../model";

export type Mat = { a: number; b: number; c: number; d: number; e: number; f: number };

export const IDENTITY: Mat = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

export function mul(m1: Mat, m2: Mat): Mat {
  return {
    a: m1.a * m2.a + m1.c * m2.b,
    b: m1.b * m2.a + m1.d * m2.b,
    c: m1.a * m2.c + m1.c * m2.d,
    d: m1.b * m2.c + m1.d * m2.d,
    e: m1.a * m2.e + m1.c * m2.f + m1.e,
    f: m1.b * m2.e + m1.d * m2.f + m1.f
  };
}

export function mulAll(...ms: Mat[]): Mat {
  let out = IDENTITY;
  for (const m of ms) out = mul(out, m);
  return out;
}

export function translate(tx: number, ty: number): Mat {
  return { a: 1, b: 0, c: 0, d: 1, e: tx, f: ty };
}

export function scale(sx: number, sy: number = sx): Mat {
  return { a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 };
}

/** Visio 角度（弧度，y 向上坐标系中顺时针为正） */
export function rotateCw(rad: number): Mat {
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return { a: cos, b: -sin, c: sin, d: cos, e: 0, f: 0 };
}

/** 页面坐标（英寸，y 向上）→ 页面像素坐标（y 向下） */
export function pageToPx(pageHeightIn: number): Mat {
  return { a: 96, b: 0, c: 0, d: -96, e: 0, f: pageHeightIn * 96 };
}

export function applyPoint(m: Mat, x: number, y: number): [number, number] {
  return [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f];
}

export function toTuple(m: Mat): VisioMatrix {
  return [m.a, m.b, m.c, m.d, m.e, m.f];
}

export function isFiniteMat(m: Mat): boolean {
  return (
    isFinite(m.a) && isFinite(m.b) && isFinite(m.c) && isFinite(m.d) && isFinite(m.e) && isFinite(m.f)
  );
}

/** 将路径命令从局部坐标变换到页面像素坐标 */
export function transformCmds(cmds: VisioPathCmd[], m: Mat): VisioPathCmd[] {
  const out: VisioPathCmd[] = [];
  for (const cmd of cmds) {
    switch (cmd.c) {
      case "M":
      case "L": {
        const [x, y] = applyPoint(m, cmd.x, cmd.y);
        out.push({ c: cmd.c, x, y });
        break;
      }
      case "Q": {
        const [x1, y1] = applyPoint(m, cmd.x1, cmd.y1);
        const [x, y] = applyPoint(m, cmd.x, cmd.y);
        out.push({ c: "Q", x1, y1, x, y });
        break;
      }
      case "C": {
        const [x1, y1] = applyPoint(m, cmd.x1, cmd.y1);
        const [x2, y2] = applyPoint(m, cmd.x2, cmd.y2);
        const [x, y] = applyPoint(m, cmd.x, cmd.y);
        out.push({ c: "C", x1, y1, x2, y2, x, y });
        break;
      }
      case "Z":
        out.push({ c: "Z" });
        break;
    }
  }
  return out;
}
