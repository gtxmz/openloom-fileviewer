import { describe, expect, it } from "vitest";
import type { PathCmd } from "@open-loom.com/fileviewer-core";
import { flattenShapeSegments, visibleTileRange } from "../webgl";

function collect(
  cmds: PathCmd[],
  dash: number[] | null = null,
  refX = 0,
  refY = 0,
  curveTol?: number
): number[][] {
  const out: number[][] = [];
  flattenShapeSegments(cmds, dash, refX, refY, (x0, y0, x1, y1) => out.push([x0, y0, x1, y1]), curveTol);
  return out;
}

describe("WebGL 描边线段离散", () => {
  it("闭合折线生成闭合边并换算为相对坐标", () => {
    const segs = collect(
      [
        { c: "M", x: 10, y: 20 },
        { c: "L", x: 20, y: 20 },
        { c: "L", x: 20, y: 25 },
        { c: "Z" }
      ],
      null,
      10,
      20
    );
    expect(segs).toEqual([
      [0, 0, 10, 0],
      [10, 0, 10, 5],
      [10, 5, 0, 0]
    ]);
  });

  it("按世界单位虚线模式切分线段", () => {
    const segs = collect([
      { c: "M", x: 0, y: 0 },
      { c: "L", x: 10, y: 0 }
    ], [4, 2]);
    expect(segs).toHaveLength(2);
    expect(segs[0][0]).toBeCloseTo(0);
    expect(segs[0][2]).toBeCloseTo(4);
    expect(segs[1][0]).toBeCloseTo(6);
    expect(segs[1][2]).toBeCloseTo(10);
  });

  it("三次贝塞尔离散为多段且端点吻合", () => {
    const segs = collect([
      { c: "M", x: 0, y: 0 },
      { c: "C", x1: 0, y1: 10, x2: 10, y2: 10, x: 10, y: 0 }
    ]);
    expect(segs.length).toBeGreaterThanOrEqual(8);
    expect(segs[0][0]).toBeCloseTo(0);
    expect(segs[0][1]).toBeCloseTo(0);
    const last = segs[segs.length - 1];
    expect(last[2]).toBeCloseTo(10);
    expect(last[3]).toBeCloseTo(0);
  });

  it("曲线细分随容差自适应：容差越小段数越多", () => {
    const cmds: PathCmd[] = [
      { c: "M", x: 0, y: 0 },
      { c: "C", x1: 0, y1: 10, x2: 10, y2: 10, x: 10, y: 0 }
    ];
    const coarse = collect(cmds, null, 0, 0, 2);
    const normal = collect(cmds);
    const fine = collect(cmds, null, 0, 0, 0.01);
    expect(coarse.length).toBeLessThan(normal.length);
    expect(normal.length).toBeGreaterThanOrEqual(8);
    expect(fine.length).toBeGreaterThan(normal.length);
  });

  it("每个子路径重置虚线相位", () => {
    const segs = collect(
      [
        { c: "M", x: 0, y: 0 },
        { c: "L", x: 3, y: 0 },
        { c: "M", x: 0, y: 10 },
        { c: "L", x: 3, y: 10 }
      ],
      [4, 2]
    );
    expect(segs).toHaveLength(2);
    expect(segs[0][2]).toBeCloseTo(3);
    expect(segs[1][2]).toBeCloseTo(3);
  });

  it("线型相对路径过小时整条路径回退为实线", () => {
    const segs = collect(
      [
        { c: "M", x: 0, y: 0 },
        { c: "L", x: 100, y: 0 }
      ],
      [0.0003, 0.0001, 0.0001, 0.001]
    );
    expect(segs).toEqual([[0, 0, 100, 0]]);
  });
});

describe("WebGL 描边网格可见范围", () => {
  const bounds: [number, number, number, number] = [0, 0, 100, 100];

  it("视口覆盖完整图纸时返回全部网格", () => {
    const range = visibleTileRange(
      { originX: 0, originY: 0, scale: 1, vw: 100, vh: 100, dpr: 1 },
      bounds,
      10,
      0
    );
    expect(range).toEqual({ ix0: 0, ix1: 9, iy0: 0, iy1: 9 });
  });

  it("放大后只返回视口覆盖的局部网格", () => {
    // scale=2 时屏幕覆盖世界 x[0,50]、y[50,100]，含 4px 边距后落在 x[0,52]、y[48,100]
    const range = visibleTileRange(
      { originX: 0, originY: 0, scale: 2, vw: 100, vh: 100, dpr: 1 },
      bounds,
      10,
      4
    );
    expect(range).toEqual({ ix0: 0, ix1: 5, iy0: 4, iy1: 9 });
  });

  it("视口移出图纸范围时返回 null", () => {
    const range = visibleTileRange(
      { originX: -1000, originY: 0, scale: 1, vw: 100, vh: 100, dpr: 1 },
      bounds,
      10
    );
    expect(range).toBeNull();
  });
});
