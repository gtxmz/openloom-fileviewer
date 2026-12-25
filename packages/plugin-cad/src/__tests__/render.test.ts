import { describe, expect, it } from "vitest";
import { classifyStrokeCell, computeInitialBounds, computeSavedViewLayout, strokeGridSize, visibleCellRange } from "../render";
import type { CadDoc, CadShape } from "../model";

function boxShape(b: [number, number, number, number]): CadShape {
  return {
    layer: 0,
    color: 0xffffff,
    fill: false,
    cmds: [
      { c: "M", x: b[0], y: b[1] },
      { c: "L", x: b[2], y: b[1] },
      { c: "L", x: b[2], y: b[3] },
      { c: "L", x: b[0], y: b[3] },
      { c: "Z" }
    ],
    bbox: b
  };
}

function docOf(boxes: [number, number, number, number][], rawBounds?: [number, number, number, number]): CadDoc {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const b of boxes) {
    x0 = Math.min(x0, b[0]);
    y0 = Math.min(y0, b[1]);
    x1 = Math.max(x1, b[2]);
    y1 = Math.max(y1, b[3]);
  }
  return {
    format: "dwg",
    layers: [{ name: "0", color: 0xffffff, visible: true, lineWeight: 0 }],
    shapes: boxes.map(boxShape),
    texts: [],
    bounds: rawBounds ?? [x0, y0, x1, y1],
    entityCount: boxes.length
  };
}

describe("初始适应包围盒", () => {
  it("正常图纸返回原包围盒", () => {
    const boxes: [number, number, number, number][] = [];
    for (let i = 0; i < 24; i++) boxes.push([i * 4, (i % 6) * 4, i * 4 + 3, (i % 6) * 4 + 3]);
    boxes.push([0, 20, 10, 34]);
    const doc = docOf(boxes);
    expect(computeInitialBounds(doc)).toEqual(doc.bounds);
  });

  it("样本过少时原样返回", () => {
    const boxes: [number, number, number, number][] = [];
    for (let i = 0; i < 15; i++) boxes.push([i, 0, i + 1, 1]);
    boxes.push([100000, 100000, 100001, 100001]);
    const doc = docOf(boxes);
    expect(computeInitialBounds(doc)).toEqual(doc.bounds);
  });

  it("极少数远端离群图元撑大包围盒时收缩到主体", () => {
    const boxes: [number, number, number, number][] = [];
    for (let i = 0; i < 240; i++) {
      const x = 10 + (i % 20) * 4;
      const y = 10 + Math.floor(i / 20) * 4;
      boxes.push([x, y, x + 1, y + 1]);
    }
    boxes.push([99998, 99998, 100000, 100000]);
    boxes.push([99999, -50000, 100000, -49999]);
    const doc = docOf(boxes);
    const fit = computeInitialBounds(doc);
    expect(fit).not.toEqual(doc.bounds);
    expect(fit[0]).toBeGreaterThan(0);
    expect(fit[1]).toBeGreaterThan(0);
    expect(fit[2]).toBeLessThan(200);
    expect(fit[3]).toBeLessThan(200);
  });
});

describe("保存视口的初始布局", () => {
  const bounds: [number, number, number, number] = [0, 0, 100, 100];
  // 与渲染器一致的适应窗口比例：min((1000-32)/100, (800-32)/100)
  const baseScale = Math.min((1000 - 32) / 100, (800 - 32) / 100);

  it("视口高度映射渲染视口高度，视口中心对准视口中央", () => {
    const layout = computeSavedViewLayout({ centerX: 50, centerY: 50, height: 50 }, bounds, 1000, 800, baseScale);
    expect(layout).not.toBeNull();
    if (!layout) return;
    expect(baseScale * layout.zoom).toBeCloseTo(800 / 50, 5);
    expect(layout.panX).toBeCloseTo(316, 5);
    expect(layout.panY).toBeCloseTo(416, 5);
  });

  it("保存视口与图纸不相交或数据非法时回退", () => {
    expect(computeSavedViewLayout({ centerX: 10000, centerY: 10000, height: 50 }, bounds, 1000, 800, baseScale)).toBeNull();
    expect(computeSavedViewLayout({ centerX: 50, centerY: 50, height: 0 }, bounds, 1000, 800, baseScale)).toBeNull();
    expect(computeSavedViewLayout({ centerX: NaN, centerY: 50, height: 50 }, bounds, 1000, 800, baseScale)).toBeNull();
    expect(computeSavedViewLayout({ centerX: 50, centerY: 50, height: 50 }, bounds, 0, 800, baseScale)).toBeNull();
  });

  it("极小保存缩放受最小缩放限制且平移不越界", () => {
    const layout = computeSavedViewLayout({ centerX: 50, centerY: 50, height: 100000 }, bounds, 1000, 800, baseScale);
    expect(layout).not.toBeNull();
    if (!layout) return;
    expect(layout.zoom).toBe(0.1);
    expect(layout.panX).toBe(0);
    expect(layout.panY).toBe(0);
  });
});

describe("描边网格工具", () => {
  it("按图元数量自适应网格数", () => {
    expect(strokeGridSize(0)).toBe(1);
    expect(strokeGridSize(800)).toBe(1);
    expect(strokeGridSize(3200)).toBe(2);
    expect(strokeGridSize(1e7)).toBe(32);
  });

  it("单格内图元归类到网格，跨格或越界归入逐图元", () => {
    expect(classifyStrokeCell([1, 1, 4, 4], 0, 0, 10, 10, 4)).toBe(0);
    expect(classifyStrokeCell([11, 21, 19, 29], 0, 0, 10, 10, 4)).toBe(2 * 4 + 1);
    expect(classifyStrokeCell([9, 1, 11, 4], 0, 0, 10, 10, 4)).toBe(-1);
    expect(classifyStrokeCell([-5, 1, -1, 4], 0, 0, 10, 10, 4)).toBe(-1);
    expect(classifyStrokeCell([NaN, 0, 1, 1], 0, 0, 10, 10, 4)).toBe(-1);
  });

  it("计算视口覆盖的网格范围并处理完全不相交", () => {
    expect(visibleCellRange(0, 100, 0, 100, 0, 0, 10, 10, 4)).toEqual({ ix0: 0, ix1: 3, iy0: 0, iy1: 3 });
    expect(visibleCellRange(12, 18, 22, 28, 0, 0, 10, 10, 4)).toEqual({ ix0: 1, ix1: 1, iy0: 2, iy1: 2 });
    expect(visibleCellRange(200, 300, 0, 100, 0, 0, 10, 10, 4)).toBeNull();
  });
});
