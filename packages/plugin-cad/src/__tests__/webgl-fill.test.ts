import { describe, expect, it } from "vitest";
import type { PathCmd } from "@open-loom.com/fileviewer-core";
import type { CadShape } from "../model";
import { buildFillVertices, collectFillRings, triangulateEvenOdd } from "../webgl-fill";

function rectRing(x0: number, y0: number, x1: number, y1: number): number[] {
  return [x0, y0, x1, y0, x1, y1, x0, y1];
}

function triangleArea(tris: Float64Array): number {
  let area = 0;
  for (let i = 0; i + 5 < tris.length; i += 6) {
    const ax = tris[i], ay = tris[i + 1];
    const bx = tris[i + 2], by = tris[i + 3];
    const cx = tris[i + 4], cy = tris[i + 5];
    area += Math.abs((ax - cx) * (by - cy) - (bx - cx) * (ay - cy)) / 2;
  }
  return area;
}

function rectShape(x0 = 0, y0 = 0, x1 = 10, y1 = 10): CadShape {
  const cmds: PathCmd[] = [
    { c: "M", x: x0, y: y0 },
    { c: "L", x: x1, y: y0 },
    { c: "L", x: x1, y: y1 },
    { c: "L", x: x0, y: y1 },
    { c: "Z" }
  ];
  return { layer: 0, color: 0xffffff, fill: true, cmds, bbox: [x0, y0, x1, y1] };
}

describe("填充路径离散为闭合环", () => {
  it("矩形路径换成相对参考点的单环并去掉闭合重复点", () => {
    const cmds: PathCmd[] = [
      { c: "M", x: 10, y: 20 },
      { c: "L", x: 20, y: 20 },
      { c: "L", x: 20, y: 30 },
      { c: "L", x: 10, y: 30 },
      { c: "Z" }
    ];
    const rings = collectFillRings(cmds, 10, 20);
    expect(rings).toHaveLength(1);
    expect(rings[0]).toEqual([0, 0, 10, 0, 10, 10, 0, 10]);
  });

  it("多个子路径生成多个环并丢弃退化点集", () => {
    const cmds: PathCmd[] = [
      { c: "M", x: 0, y: 0 },
      { c: "M", x: 1, y: 1 },
      { c: "L", x: 2, y: 1 },
      { c: "L", x: 2, y: 2 },
      { c: "L", x: 1, y: 2 }
    ];
    const rings = collectFillRings(cmds, 0, 0);
    expect(rings).toHaveLength(1);
    expect(rings[0]).toEqual([1, 1, 2, 1, 2, 2, 1, 2]);
  });

  it("曲线按容差离散为多点环", () => {
    const cmds: PathCmd[] = [
      { c: "M", x: 0, y: 0 },
      { c: "C", x1: 0, y1: 10, x2: 10, y2: 10, x: 10, y: 0 },
      { c: "Z" }
    ];
    const rings = collectFillRings(cmds, 0, 0, 0.1);
    expect(rings).toHaveLength(1);
    expect(rings[0].length / 2).toBeGreaterThanOrEqual(6);
  });
});

describe("偶数环绕扫描线三角化", () => {
  it("矩形分解为两个三角形且面积守恒", () => {
    const tris = triangulateEvenOdd([rectRing(0, 0, 10, 10)]);
    expect(triangleArea(tris)).toBeCloseTo(100, 6);
  });

  it("外环与内环形成孔洞，扣减面积", () => {
    const tris = triangulateEvenOdd([rectRing(0, 0, 10, 10), rectRing(3, 3, 7, 7)]);
    expect(triangleArea(tris)).toBeCloseTo(84, 6);
  });

  it("凹多边形（L 形）正确保持面积", () => {
    const lShape = [0, 0, 10, 0, 10, 4, 4, 4, 4,10, 0, 10];
    const tris = triangulateEvenOdd([lShape]);
    expect(triangleArea(tris)).toBeCloseTo(64, 6);
  });

  it("空环与退化环返回空三角形", () => {
    expect(triangulateEvenOdd([]).length).toBe(0);
    expect(triangulateEvenOdd([[0, 0, 1, 0]]).length).toBe(0);
    expect(triangulateEvenOdd([[0, 0, 1, 0, 2, 0]]).length).toBe(0);
  });
});

describe("填充顶点构建", () => {
  it("输出相对中心坐标与 RGBA，pattern 使用半透明", () => {
    const { data, vertexCount } = buildFillVertices(
      [
        { color: 0xff0000, shapes: [rectShape(0, 0, 10, 10)] },
        { color: 0x00ff00, pattern: true, shapes: [rectShape(0, 0, 10, 10)] }
      ],
      [0, 0, 10, 10],
      0.25
    );
    expect(vertexCount).toBe(12);
    expect(data.length).toBe(vertexCount * 6);
    // 第一组：红、alpha 1，坐标相对 ref(5,5)
    const xs = new Set<number>();
    for (let i = 0; i < vertexCount; i++) xs.add(data[i * 6]);
    expect(xs.has(-5)).toBe(true);
    expect(xs.has(5)).toBe(true);
    expect(data[2]).toBeCloseTo(1, 6);
    expect(data[3]).toBeCloseTo(0, 6);
    expect(data[4]).toBeCloseTo(0, 6);
    expect(data[5]).toBeCloseTo(1, 6);
    // 第二组：绿、alpha 0.22
    const last = (vertexCount - 1) * 6;
    expect(data[last + 2]).toBeCloseTo(0, 6);
    expect(data[last + 3]).toBeCloseTo(1, 6);
    expect(data[last + 5]).toBeCloseTo(0.22, 6);
  });

  it("非填充图元被忽略", () => {
    const shape = rectShape();
    shape.fill = false;
    const { vertexCount } = buildFillVertices([{ color: 0xffffff, shapes: [shape] }], [0, 0, 10, 10], 0.25);
    expect(vertexCount).toBe(0);
  });
});
