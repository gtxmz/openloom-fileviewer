import { describe, expect, it } from "vitest";
import { SDF_SPREAD, alphaToSdf } from "../webgl-text";

function solidAlpha(w: number, h: number, inside: (x: number, y: number) => boolean): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      out[y * w + x] = inside(x, y) ? 255 : 0;
    }
  }
  return out;
}

describe("字形 SDF 生成", () => {
  it("全空与全实心分别映射到下界与上界", () => {
    const w = 16;
    const h = 16;
    const empty = alphaToSdf(solidAlpha(w, h, () => false), w, h);
    const solid = alphaToSdf(solidAlpha(w, h, () => true), w, h);
    expect(Math.max(...empty)).toBe(0);
    expect(Math.min(...solid)).toBe(255);
  });

  it("边界两侧对称过渡且向内部单调递增直至饱和", () => {
    const w = 32;
    const h = 32;
    const sdf = alphaToSdf(solidAlpha(w, h, (x, y) => x >= 8 && x < 24 && y >= 8 && y < 24), w, h);
    const at = (x: number, y: number): number => sdf[y * w + x];
    expect(at(0, 0)).toBe(0);
    expect(at(5, 16)).toBeLessThan(at(7, 16));
    expect(at(7, 16)).toBeLessThan(128);
    expect(at(8, 16)).toBeGreaterThan(128);
    expect(at(8, 16)).toBeLessThan(at(10, 16));
    expect(at(16, 16)).toBe(255);
  });

  it("距离值精确对应欧氏距离（单像素种子）", () => {
    const w = 8;
    const h = 8;
    const sdf = alphaToSdf(solidAlpha(w, h, (x, y) => x === 0 && y === 0), w, h);
    // 像素 (3,4) 到种子 (0,0) 中心距离恰为 5 -> sd = -(5 - 0.5) = -4.5
    const expected = Math.round((0.5 - 4.5 / (2 * SDF_SPREAD)) * 255);
    expect(sdf[4 * w + 3]).toBe(expected);
  });

  it("超过 spread 范围的远处保持 0", () => {
    const w = 40;
    const h = 40;
    const sdf = alphaToSdf(solidAlpha(w, h, (x, y) => x >= 18 && x < 22 && y >= 18 && y < 22), w, h);
    expect(sdf[0]).toBe(0);
    expect(sdf[39 * w + 39]).toBe(0);
  });
});
