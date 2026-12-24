import { describe, expect, it } from "vitest";
import { pathBounds } from "@open-loom.com/fileviewer-core";
import { polylineCmds } from "../geometry";

function bounds(verts: { x: number; y: number; bulge?: number }[], closed = false): [number, number, number, number] {
  const b = pathBounds(polylineCmds(verts, closed));
  return [b.x, b.y, b.x + b.w, b.y + b.h];
}

describe("凸度多段线圆弧", () => {
  it("负凸度（顺时针）与正凸度（逆时针）位于弦的相反侧", () => {
    const neg = bounds([
      { x: 0, y: 0, bulge: -0.5 },
      { x: 10, y: 0 }
    ]);
    expect(neg[0]).toBeCloseTo(0, 6);
    expect(neg[2]).toBeCloseTo(10, 6);
    expect(neg[1]).toBeCloseTo(0, 3);
    expect(neg[3]).toBeCloseTo(2.5, 3);

    const pos = bounds([
      { x: 0, y: 0, bulge: 0.5 },
      { x: 10, y: 0 }
    ]);
    expect(pos[0]).toBeCloseTo(0, 6);
    expect(pos[2]).toBeCloseTo(10, 6);
    expect(pos[1]).toBeCloseTo(-2.5, 3);
    expect(pos[3]).toBeCloseTo(0, 3);
  });

  it("极小负凸度只产生贴近弦的平缓弧，不绕成大圆", () => {
    const b = bounds([
      { x: 0, y: 0, bulge: -0.000004179 },
      { x: 10, y: 0 }
    ]);
    expect(b[0]).toBeCloseTo(0, 6);
    expect(b[2]).toBeCloseTo(10, 6);
    expect(b[1]).toBeGreaterThanOrEqual(-1e-6);
    expect(b[3]).toBeGreaterThanOrEqual(0);
    expect(b[3]).toBeLessThan(0.01);
  });

  it("闭合多段线末段负凸度方向正确", () => {
    const b = bounds(
      [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 10, bulge: -0.41421356237309503 }
      ],
      true
    );
    expect(b[0]).toBeCloseTo(0, 6);
    expect(b[1]).toBeCloseTo(0, 6);
    expect(b[2]).toBeCloseTo(10, 6);
    expect(b[3]).toBeGreaterThanOrEqual(10);
    expect(b[3]).toBeLessThan(10.01);
  });
});
