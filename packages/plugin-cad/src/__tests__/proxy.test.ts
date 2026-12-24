import { describe, expect, it } from "vitest";
import { decodeProxyGraphics } from "../proxy";

class Buf {
  bytes: number[] = [];

  u32(v: number): this {
    const x = v >>> 0;
    this.bytes.push(x & 0xff, (x >>> 8) & 0xff, (x >>> 16) & 0xff, (x >>> 24) & 0xff);
    return this;
  }

  f64(v: number): this {
    const dv = new DataView(new ArrayBuffer(8));
    dv.setFloat64(0, v, true);
    for (let i = 0; i < 8; i++) this.bytes.push(dv.getUint8(i));
    return this;
  }

  pt(x: number, y: number, z = 0): this {
    return this.f64(x).f64(y).f64(z);
  }

  cstr(s: string): this {
    for (let i = 0; i < s.length; i++) this.bytes.push(s.charCodeAt(i) & 0xff);
    this.bytes.push(0);
    while (this.bytes.length % 4 !== 0) this.bytes.push(0);
    return this;
  }

  wstr(s: string): this {
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      this.bytes.push(c & 0xff, (c >>> 8) & 0xff);
    }
    this.bytes.push(0, 0);
    while (this.bytes.length % 4 !== 0) this.bytes.push(0);
    return this;
  }
}

function proxy(records: { type: number; payload: Buf }[]): Uint8Array {
  const total = 8 + records.reduce((s, r) => s + 8 + r.payload.bytes.length, 0);
  const out: number[] = [];
  const pushU32 = (v: number): void => {
    const x = v >>> 0;
    out.push(x & 0xff, (x >>> 8) & 0xff, (x >>> 16) & 0xff, (x >>> 24) & 0xff);
  };
  pushU32(total);
  pushU32(records.length);
  for (const r of records) {
    pushU32(8 + r.payload.bytes.length);
    pushU32(r.type);
    out.push(...r.payload.bytes);
  }
  return Uint8Array.from(out);
}

describe("代理图形解码", () => {
  it("解码图元、变换栈、颜色与填充状态", () => {
    const mat = new Buf();
    for (const v of [1, 0, 0, 5, 0, 1, 0, 7, 0, 0, 1, 0, 0, 0, 0, 1]) mat.f64(v);
    const data = proxy([
      { type: 14, payload: new Buf().u32(1) },
      { type: 6, payload: new Buf().u32(2).pt(0, 0).pt(10, 0) },
      { type: 22, payload: new Buf().u32((0xc2 << 24) | 0xff8000) },
      { type: 29, payload: mat },
      { type: 7, payload: new Buf().u32(3).pt(0, 0).pt(2, 0).pt(2, 1) },
      { type: 20, payload: new Buf().u32(1) },
      { type: 7, payload: new Buf().u32(3).pt(0, 0).pt(1, 0).pt(1, 1) },
      { type: 36, payload: new Buf().pt(1, 2).pt(0, 0, 1).pt(0, 1).f64(2.5).f64(0.8).f64(0).wstr("标注") },
      { type: 31, payload: new Buf() },
      { type: 2, payload: new Buf().pt(5, 5).f64(2).pt(0, 0, 1) }
    ]);
    const res = decodeProxyGraphics(data, 38);
    expect(res).not.toBeNull();
    if (!res) return;
    expect(res.skipped).toBe(0);
    expect(res.shapes).toHaveLength(4);

    const line = res.shapes[0];
    expect(line.fill).toBe(false);
    expect(line.color).toBe(1);
    expect(line.trueColor).toBeNull();
    expect(line.cmds).toEqual([
      { c: "M", x: 0, y: 0 },
      { c: "L", x: 10, y: 0 }
    ]);

    const poly = res.shapes[1];
    expect(poly.fill).toBe(false);
    expect(poly.color).toBeNull();
    expect(poly.trueColor).toBe(0xff8000);
    expect(poly.cmds[0]).toEqual({ c: "M", x: 5, y: 7 });
    expect(poly.cmds[1]).toEqual({ c: "L", x: 7, y: 7 });
    expect(poly.cmds[2]).toEqual({ c: "L", x: 7, y: 8 });
    expect(poly.cmds[3]).toEqual({ c: "L", x: 5, y: 7 });
    expect(poly.cmds[4]).toEqual({ c: "Z" });
    expect(poly.cmds).toHaveLength(5);

    const filled = res.shapes[2];
    expect(filled.fill).toBe(true);
    expect(filled.cmds[0]).toEqual({ c: "M", x: 5, y: 7 });
    expect(filled.cmds[1]).toEqual({ c: "L", x: 6, y: 7 });

    const circle = res.shapes[3];
    expect(circle.fill).toBe(false);
    const first = circle.cmds[0];
    expect(first.c).toBe("M");
    if (first.c === "M") expect(Math.hypot(first.x - 5, first.y - 5)).toBeCloseTo(2, 5);
    expect(circle.cmds[circle.cmds.length - 1]).toEqual({ c: "Z" });

    expect(res.texts).toHaveLength(1);
    const text = res.texts[0];
    expect(text.text).toBe("标注");
    expect(text.x).toBeCloseTo(6);
    expect(text.y).toBeCloseTo(9);
    expect(text.height).toBeCloseTo(2.5);
    expect(text.rotation).toBeCloseTo(Math.PI / 2);
    expect(text.widthFactor).toBeCloseTo(0.8);
    expect(text.trueColor).toBe(0xff8000);
  });

  it("识别列主序变换、FillOff 与未知记录", () => {
    const mat = new Buf();
    for (const v of [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 100, 200, 0, 1]) mat.f64(v);
    const data = proxy([
      { type: 29, payload: mat },
      { type: 20, payload: new Buf().u32(1) },
      { type: 21, payload: new Buf() },
      { type: 7, payload: new Buf().u32(3).pt(0, 0).pt(2, 0).pt(2, 1) },
      { type: 999, payload: new Buf().u32(7) },
      { type: 31, payload: new Buf() }
    ]);
    const res = decodeProxyGraphics(data, 38);
    expect(res).not.toBeNull();
    if (!res) return;
    expect(res.shapes).toHaveLength(1);
    expect(res.shapes[0].fill).toBe(false);
    expect(res.shapes[0].cmds[0]).toEqual({ c: "M", x: 100, y: 200 });
    expect(res.shapes[0].cmds[1]).toEqual({ c: "L", x: 102, y: 200 });
    expect(res.skipped).toBe(1);
    expect(res.types["999"]).toBe(1);
  });

  it("非法头部返回 null", () => {
    expect(decodeProxyGraphics(null, 38)).toBeNull();
    expect(decodeProxyGraphics(new Uint8Array(0), 38)).toBeNull();
    expect(decodeProxyGraphics(Uint8Array.from([1, 0, 0, 0, 1, 0, 0, 0]), 38)).toBeNull();
  });
});
