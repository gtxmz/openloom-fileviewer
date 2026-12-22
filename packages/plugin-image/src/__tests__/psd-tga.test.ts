import { describe, expect, it } from "vitest";
import { decodePsd, parsePsdSize } from "../psd";
import { decodeTga, parseTgaSize } from "../tga";

function psdRaw(): Uint8Array {
  const out = new Uint8Array(46);
  out.set([0x38, 0x42, 0x50, 0x53], 0);
  const dv = new DataView(out.buffer);
  dv.setUint16(4, 1);
  dv.setUint16(12, 3);
  dv.setUint32(14, 1);
  dv.setUint32(18, 2);
  dv.setUint16(22, 8);
  dv.setUint16(24, 3);
  dv.setUint32(26, 0);
  dv.setUint32(30, 0);
  dv.setUint32(34, 0);
  dv.setUint16(38, 0);
  // R plane [255, 0]，G plane [0, 255]，B plane [10, 20]
  out.set([255, 0, 0, 255, 10, 20], 40);
  return out;
}

function psdRle(): Uint8Array {
  const out = new Uint8Array(46);
  out.set([0x38, 0x42, 0x50, 0x53], 0);
  const dv = new DataView(out.buffer);
  dv.setUint16(4, 1);
  dv.setUint16(12, 3);
  dv.setUint32(14, 1);
  dv.setUint32(18, 2);
  dv.setUint16(22, 8);
  dv.setUint16(24, 3);
  dv.setUint32(26, 0);
  dv.setUint32(30, 0);
  dv.setUint32(34, 0);
  dv.setUint16(38, 1);
  // 3 行（3 通道 × 1 行），每行 2 字节字面量
  dv.setUint16(40, 3, false);
  dv.setUint16(42, 3, false);
  dv.setUint16(44, 3, false);
  const full = new Uint8Array(55);
  full.set(out, 0);
  // 每行 PackBits：头 1 表示 2 字节字面量
  full.set([1, 255, 0, 1, 0, 255, 1, 10, 20], 46);
  return full;
}

function tga24(): Uint8Array {
  const out = new Uint8Array(18 + 6);
  const dv = new DataView(out.buffer);
  out[2] = 2;
  dv.setUint16(12, 2, true);
  dv.setUint16(14, 1, true);
  out[16] = 24;
  out[17] = 0x20;
  // BGR：像素 0 (B=10,G=20,R=30)，像素 1 (B=40,G=50,R=60)
  out.set([10, 20, 30, 40, 50, 60], 18);
  return out;
}

function tgaRle(): Uint8Array {
  const out = new Uint8Array(18 + 4);
  const dv = new DataView(out.buffer);
  out[2] = 10;
  dv.setUint16(12, 2, true);
  dv.setUint16(14, 1, true);
  out[16] = 24;
  out[17] = 0x20;
  out[18] = 0x81;
  out.set([5, 6, 7], 19);
  return out;
}

describe("PSD 解码", () => {
  it("parsePsdSize 读取尺寸", () => {
    expect(parsePsdSize(psdRaw())).toEqual([2, 1]);
  });

  it("未压缩 RGB 8 位合成图解码", () => {
    const r = decodePsd(psdRaw());
    expect(r).not.toBeNull();
    expect(r!.width).toBe(2);
    expect(r!.height).toBe(1);
    expect(Array.from(r!.data)).toEqual([255, 0, 10, 255, 0, 255, 20, 255]);
  });

  it("RLE（PackBits）压缩解码", () => {
    const r = decodePsd(psdRle());
    expect(r).not.toBeNull();
    expect(Array.from(r!.data)).toEqual([255, 0, 10, 255, 0, 255, 20, 255]);
  });

  it("不支持的 ZIP 压缩与损坏数据返回 null", () => {
    const zip = psdRaw();
    zip[39] = 2;
    expect(decodePsd(zip)).toBeNull();
    expect(decodePsd(new Uint8Array(10))).toBeNull();
    expect(parsePsdSize(new Uint8Array(10))).toBeNull();
  });
});

describe("TGA 解码", () => {
  it("parseTgaSize 读取尺寸", () => {
    expect(parseTgaSize(tga24())).toEqual([2, 1]);
  });

  it("未压缩 24 位 true-color 解码并转 RGB", () => {
    const r = decodeTga(tga24());
    expect(r).not.toBeNull();
    expect(r!.width).toBe(2);
    expect(r!.height).toBe(1);
    expect(Array.from(r!.data)).toEqual([30, 20, 10, 255, 60, 50, 40, 255]);
  });

  it("RLE 压缩 24 位解码", () => {
    const r = decodeTga(tgaRle());
    expect(r).not.toBeNull();
    expect(Array.from(r!.data)).toEqual([7, 6, 5, 255, 7, 6, 5, 255]);
  });

  it("损坏或截断数据返回 null", () => {
    expect(decodeTga(new Uint8Array(10))).toBeNull();
    expect(parseTgaSize(new Uint8Array(10))).toBeNull();
    expect(decodeTga(new Uint8Array(18))).toBeNull();
  });
});
