import { describe, expect, it } from "vitest";
import { decodeBmp, rasterToCanvas } from "./bitmap";
import { decodeTiff } from "./tiff";
import type { DecodedRaster } from "./bitmap";

/** 小端字节写入器（手工构造样本） */
class Bytes {
  private buf: number[] = [];
  get length(): number {
    return this.buf.length;
  }
  u8(v: number): this {
    this.buf.push(v & 0xff);
    return this;
  }
  u16(v: number): this {
    const u = v & 0xffff;
    this.buf.push(u & 0xff, (u >>> 8) & 0xff);
    return this;
  }
  u32(v: number): this {
    const u = v >>> 0;
    this.buf.push(u & 0xff, (u >>> 8) & 0xff, (u >>> 16) & 0xff, (u >>> 24) & 0xff);
    return this;
  }
  i32(v: number): this {
    return this.u32(v >>> 0);
  }
  raw(arr: ArrayLike<number>): this {
    for (let i = 0; i < arr.length; i++) this.buf.push(arr[i] & 0xff);
    return this;
  }
  bytes(): Uint8Array {
    return new Uint8Array(this.buf);
  }
}

function pixelAt(r: DecodedRaster, x: number, y: number): number[] {
  const o = (y * r.width + x) * 4;
  return [r.data[o], r.data[o + 1], r.data[o + 2], r.data[o + 3]];
}

interface BmpSpec {
  width: number;
  height: number;
  bpp: number;
  compression?: number;
  /** 调色板项 [r, g, b] */
  palette?: number[][];
  /** 原始像素字节（bottom-up 文件顺序） */
  pixels: number[];
}

/** 构造带 BITMAPFILEHEADER 的 BMP */
function buildBmp(spec: BmpSpec): Uint8Array {
  const palette = spec.palette ?? [];
  const offBits = 14 + 40 + palette.length * 4;
  const b = new Bytes();
  b.raw([0x42, 0x4d]); // "BM"
  b.u32(offBits + spec.pixels.length); // bfSize
  b.u32(0); // bfReserved
  b.u32(offBits); // bfOffBits
  // BITMAPINFOHEADER（40 字节）
  b.u32(40);
  b.i32(spec.width);
  b.i32(spec.height);
  b.u16(1); // biPlanes
  b.u16(spec.bpp);
  b.u32(spec.compression ?? 0);
  b.u32(0); // biSizeImage
  b.i32(0); // biXPelsPerMeter
  b.i32(0); // biYPelsPerMeter
  b.u32(palette.length); // biClrUsed
  b.u32(0); // biClrImportant
  for (const c of palette) {
    b.u8(c[2]).u8(c[1]).u8(c[0]).u8(0); // RGBQUAD：B, G, R, 0
  }
  b.raw(spec.pixels);
  return b.bytes();
}

describe("decodeBmp", () => {
  it("2×2 24bpp BMP：行 4 字节对齐、bottom-up 行序、BGR→RGBA", () => {
    // 文件第一行 = 图像底行（y=1）：蓝、白；文件第二行 = 图像顶行（y=0）：红、绿
    const bmp = buildBmp({
      width: 2,
      height: 2,
      bpp: 24,
      pixels: [
        255, 0, 0, 255, 255, 255, 0, 0, // 底行：BGR 蓝(255,0,0) + 白 + 2 字节对齐填充
        0, 0, 255, 0, 255, 0, 0, 0 // 顶行：BGR 红(0,0,255) + 绿 + 填充
      ]
    });
    const r = decodeBmp(bmp);
    expect(r).not.toBeNull();
    if (!r) return;
    expect(r.width).toBe(2);
    expect(r.height).toBe(2);
    expect(pixelAt(r, 0, 0)).toEqual([255, 0, 0, 255]); // 顶左：红
    expect(pixelAt(r, 1, 0)).toEqual([0, 255, 0, 255]); // 顶右：绿
    expect(pixelAt(r, 0, 1)).toEqual([0, 0, 255, 255]); // 底左：蓝
    expect(pixelAt(r, 1, 1)).toEqual([255, 255, 255, 255]); // 底右：白
  });

  it("2×2 8bpp 调色板 BMP：索引查表展开为 RGBA", () => {
    // 调色板：0 黑、1 红、2 绿、3 蓝
    const bmp = buildBmp({
      width: 2,
      height: 2,
      bpp: 8,
      palette: [
        [0, 0, 0],
        [255, 0, 0],
        [0, 255, 0],
        [0, 0, 255]
      ],
      pixels: [
        2, 3, 0, 0, // 底行（y=1）：绿、蓝 + 2 字节填充
        1, 0, 0, 0 // 顶行（y=0）：红、黑 + 填充
      ]
    });
    const r = decodeBmp(bmp);
    expect(r).not.toBeNull();
    if (!r) return;
    expect(r.width).toBe(2);
    expect(r.height).toBe(2);
    expect(pixelAt(r, 0, 0)).toEqual([255, 0, 0, 255]); // 顶左：红
    expect(pixelAt(r, 1, 0)).toEqual([0, 0, 0, 255]); // 顶右：黑
    expect(pixelAt(r, 0, 1)).toEqual([0, 255, 0, 255]); // 底左：绿
    expect(pixelAt(r, 1, 1)).toEqual([0, 0, 255, 255]); // 底右：蓝
  });

  it("裸 32bpp DIB（BI_BITFIELDS）+ 顶部向下的负高度", () => {
    // 裸 DIB：BITMAPINFOHEADER(40) + RGBA 掩码(12) + 1 像素 0x80112233；高度 -1 表示 top-down
    const b = new Bytes();
    b.u32(40).i32(1).i32(-1).u16(1).u16(32).u32(3).u32(0).i32(0).i32(0).u32(0).u32(0);
    b.u32(0x00ff0000).u32(0x0000ff00).u32(0x000000ff); // R / G / B 掩码
    b.raw([0x33, 0x22, 0x11, 0x80]); // LE u32 = 0x80112233
    const r = decodeBmp(b.bytes());
    expect(r).not.toBeNull();
    if (!r) return;
    expect(r.width).toBe(1);
    expect(r.height).toBe(1);
    // 掩码提取：R=0x11、G=0x22、B=0x33；BI_BITFIELDS 无 alpha 掩码 → 不透明
    expect(pixelAt(r, 0, 0)).toEqual([0x11, 0x22, 0x33, 255]);
  });

  it("裸 32bpp BI_RGB DIB：按 BGRX 读取像素", () => {
    const b = new Bytes();
    b.u32(40).i32(1).i32(1).u16(1).u16(32).u32(0).u32(0).i32(0).i32(0).u32(0).u32(0);
    b.raw([10, 20, 30, 40]); // B=10, G=20, R=30, 保留=40
    const r = decodeBmp(b.bytes());
    expect(r).not.toBeNull();
    if (!r) return;
    expect(pixelAt(r, 0, 0)).toEqual([30, 20, 10, 255]);
  });

  it("损坏或不支持的 BMP 返回 null", () => {
    expect(decodeBmp(new Uint8Array(0))).toBeNull();
    expect(decodeBmp(new Uint8Array([0x42, 0x4d]))).toBeNull();
    // 截断文件：像素数据不足
    const full = buildBmp({ width: 2, height: 2, bpp: 24, pixels: new Array(16).fill(0x80) });
    expect(decodeBmp(full.slice(0, 60))).toBeNull();
    // 非法位深（3 bpp）
    const bad = new Bytes();
    bad.raw([0x42, 0x4d]).u32(54).u32(0).u32(54);
    bad.u32(40).i32(1).i32(1).u16(1).u16(3).u32(0).u32(0).i32(0).i32(0).u32(0).u32(0);
    expect(decodeBmp(bad.bytes())).toBeNull();
  });
});

/** TIFF IFD 标签描述（type 3=SHORT、4=LONG） */
interface TiffTagSpec {
  tag: number;
  type: number;
  values: number[];
}

/** 构造小端（II）TIFF：固定标签 + 附加标签 + 若干 strip */
function buildLittleTiff(
  width: number,
  height: number,
  spp: number,
  photometric: number,
  compression: number,
  strips: Uint8Array[],
  extraTags: TiffTagSpec[] = []
): Uint8Array {
  const tags: { tag: number; type: number; count: number; values: number[] }[] = [
    { tag: 256, type: 4, count: 1, values: [width] },
    { tag: 257, type: 4, count: 1, values: [height] },
    { tag: 258, type: 3, count: spp, values: new Array(spp).fill(8) },
    { tag: 259, type: 3, count: 1, values: [compression] },
    { tag: 262, type: 3, count: 1, values: [photometric] },
    { tag: 273, type: 4, count: strips.length, values: [] },
    { tag: 277, type: 3, count: 1, values: [spp] },
    { tag: 278, type: 4, count: 1, values: [height] },
    { tag: 279, type: 4, count: strips.length, values: strips.map((s) => s.length) },
    { tag: 284, type: 3, count: 1, values: [1] },
    ...extraTags.map((t) => ({ tag: t.tag, type: t.type, count: t.values.length, values: t.values.slice() }))
  ];
  tags.sort((a, b) => a.tag - b.tag);
  const ifdOffset = 8;
  const ifdSize = 2 + tags.length * 12 + 4;
  let extraOffset = ifdOffset + ifdSize;
  const sizeOf = (type: number): number => (type === 3 ? 2 : 4);
  const extOffsets = new Map<number, number>();
  for (const t of tags) {
    const bytes = sizeOf(t.type) * t.count;
    if (bytes > 4) {
      extOffsets.set(t.tag, extraOffset);
      extraOffset += bytes + (bytes & 1);
    }
  }
  const stripOffsets: number[] = [];
  for (const s of strips) {
    stripOffsets.push(extraOffset);
    extraOffset += s.length + (s.length & 1);
  }
  for (const t of tags) if (t.tag === 273) t.values = stripOffsets;

  const out = new Uint8Array(extraOffset);
  const dv = new DataView(out.buffer);
  out[0] = 0x49;
  out[1] = 0x49; // "II"
  dv.setUint16(2, 42, true);
  dv.setUint32(4, ifdOffset, true);
  dv.setUint16(ifdOffset, tags.length, true);
  tags.forEach((t, i) => {
    const e = ifdOffset + 2 + i * 12;
    dv.setUint16(e, t.tag, true);
    dv.setUint16(e + 2, t.type, true);
    dv.setUint32(e + 4, t.count, true);
    const bytes = sizeOf(t.type) * t.count;
    if (bytes <= 4) {
      if (t.type === 3) dv.setUint16(e + 8, t.values[0] ?? 0, true);
      else dv.setUint32(e + 8, (t.values[0] ?? 0) >>> 0, true);
    } else {
      dv.setUint32(e + 8, extOffsets.get(t.tag) as number, true);
    }
  });
  dv.setUint32(ifdOffset + 2 + tags.length * 12, 0, true);
  for (const t of tags) {
    const bytes = sizeOf(t.type) * t.count;
    if (bytes > 4) {
      const off = extOffsets.get(t.tag) as number;
      for (let i = 0; i < t.count; i++) {
        if (t.type === 3) dv.setUint16(off + i * 2, t.values[i], true);
        else dv.setUint32(off + i * 4, t.values[i] >>> 0, true);
      }
    }
  }
  strips.forEach((s, i) => out.set(s, stripOffsets[i]));
  return out;
}

/** 构造大端（MM）1×1 灰度无压缩 TIFF */
function buildBigEndianGrayTiff(value: number): Uint8Array {
  const tags: Array<[number, number, number, number]> = [
    // [tag, type, count, value]
    [256, 4, 1, 1],
    [257, 4, 1, 1],
    [258, 3, 1, 8],
    [259, 3, 1, 1],
    [262, 3, 1, 1],
    [273, 4, 1, 8 + 2 + 8 * 12 + 4],
    [277, 3, 1, 1],
    [279, 4, 1, 1]
  ];
  const pixelOffset = 8 + 2 + tags.length * 12 + 4;
  const out = new Uint8Array(pixelOffset + 1);
  const dv = new DataView(out.buffer);
  out[0] = 0x4d;
  out[1] = 0x4d; // "MM"
  dv.setUint16(2, 42, false);
  dv.setUint32(4, 8, false);
  dv.setUint16(8, tags.length, false);
  tags.forEach(([tag, type, count, value], i) => {
    const e = 8 + 2 + i * 12;
    dv.setUint16(e, tag, false);
    dv.setUint16(e + 2, type, false);
    dv.setUint32(e + 4, count, false);
    if (type === 3) dv.setUint16(e + 8, value, false);
    else dv.setUint32(e + 8, value, false);
  });
  dv.setUint32(8 + 2 + tags.length * 12, 0, false);
  out[out.length - 1] = value;
  return out;
}

/** 把 LZW 码序列按 MSB-first 打包成字节流（本测试只用到 9 位码） */
function packCodesMsb(codes: number[], codeSize: number): Uint8Array {
  const bits: number[] = [];
  for (const c of codes) {
    for (let i = codeSize - 1; i >= 0; i--) bits.push((c >> i) & 1);
  }
  const out = new Uint8Array(Math.ceil(bits.length / 8));
  for (let i = 0; i < bits.length; i++) {
    if (bits[i]) out[i >> 3] |= 1 << (7 - (i & 7));
  }
  return out;
}

describe("decodeTiff", () => {
  it("无压缩 RGB 2×2 TIFF（小端 II）", () => {
    const raw = new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0]);
    const tiff = buildLittleTiff(2, 2, 3, 2, 1, [raw]);
    const r = decodeTiff(tiff);
    expect(r).not.toBeNull();
    if (!r) return;
    expect(r.width).toBe(2);
    expect(r.height).toBe(2);
    expect(pixelAt(r, 0, 0)).toEqual([255, 0, 0, 255]);
    expect(pixelAt(r, 1, 0)).toEqual([0, 255, 0, 255]);
    expect(pixelAt(r, 0, 1)).toEqual([0, 0, 255, 255]);
    expect(pixelAt(r, 1, 1)).toEqual([255, 255, 0, 255]);
  });

  it("WhiteIsZero 灰度（Photometric=0）反相", () => {
    const tiff = buildLittleTiff(2, 1, 1, 0, 1, [new Uint8Array([0, 128])]);
    const r = decodeTiff(tiff);
    expect(r).not.toBeNull();
    if (!r) return;
    expect(pixelAt(r, 0, 0)).toEqual([255, 255, 255, 255]); // 0 → 白
    expect(pixelAt(r, 1, 0)).toEqual([127, 127, 127, 255]); // 255-128=127
  });

  it("PackBits 压缩 RGB 2×2（literal run + repeat run）", () => {
    // 第一行 literal：控制字节 5 + 6 字节 RGB；第二行 repeat：控制字节 251(0xFB=257-6) + 0x07
    const packed = new Uint8Array([5, 255, 0, 0, 0, 255, 0, 251, 7]);
    const tiff = buildLittleTiff(2, 2, 3, 2, 32773, [packed]);
    const r = decodeTiff(tiff);
    expect(r).not.toBeNull();
    if (!r) return;
    expect(pixelAt(r, 0, 0)).toEqual([255, 0, 0, 255]);
    expect(pixelAt(r, 1, 0)).toEqual([0, 255, 0, 255]);
    expect(pixelAt(r, 0, 1)).toEqual([7, 7, 7, 255]);
    expect(pixelAt(r, 1, 1)).toEqual([7, 7, 7, 255]);
  });

  it("LZW 压缩灰度 3×1（Clear + 字面码 + EOI）", () => {
    const lzw = packCodesMsb([256, 10, 20, 30, 40, 257], 9);
    const tiff = buildLittleTiff(4, 1, 1, 1, 5, [lzw]);
    const r = decodeTiff(tiff);
    expect(r).not.toBeNull();
    if (!r) return;
    expect(r.width).toBe(4);
    expect(r.height).toBe(1);
    expect(pixelAt(r, 0, 0)).toEqual([10, 10, 10, 255]);
    expect(pixelAt(r, 1, 0)).toEqual([20, 20, 20, 255]);
    expect(pixelAt(r, 2, 0)).toEqual([30, 30, 30, 255]);
    expect(pixelAt(r, 3, 0)).toEqual([40, 40, 40, 255]);
  });

  it("LZW 压缩灰度 3×1（KwKwK 特例：码等于 nextCode）", () => {
    // 数据 [10, 10, 10] 编码：Clear, 10, 258(KwKwK), EOI
    const lzw = packCodesMsb([256, 10, 258, 257], 9);
    const tiff = buildLittleTiff(3, 1, 1, 1, 5, [lzw]);
    const r = decodeTiff(tiff);
    expect(r).not.toBeNull();
    if (!r) return;
    expect(pixelAt(r, 0, 0)).toEqual([10, 10, 10, 255]);
    expect(pixelAt(r, 1, 0)).toEqual([10, 10, 10, 255]);
    expect(pixelAt(r, 2, 0)).toEqual([10, 10, 10, 255]);
  });

  it("大端（MM）1×1 灰度 TIFF", () => {
    const r = decodeTiff(buildBigEndianGrayTiff(0x7f));
    expect(r).not.toBeNull();
    if (!r) return;
    expect(r.width).toBe(1);
    expect(r.height).toBe(1);
    expect(pixelAt(r, 0, 0)).toEqual([0x7f, 0x7f, 0x7f, 255]);
  });

  it("多 strip 顺序拼接（无压缩 RGB，每 strip 1 行）", () => {
    const row0 = new Uint8Array([1, 2, 3, 4, 5, 6]);
    const row1 = new Uint8Array([7, 8, 9, 10, 11, 12]);
    // RowsPerStrip 写死为 height（2）时会按单 strip 处理；这里改用两个 strip 的 RowsPerStrip=1 通过额外标签覆盖
    const tiff = (() => {
      const base = buildLittleTiff(2, 2, 3, 2, 1, [row0, row1]);
      // buildLittleTiff 的 tag 278 默认值为 height；改为 1（先找到 IFD 中 tag 278 的条目）
      const dv = new DataView(base.buffer);
      const count = dv.getUint16(8, true);
      for (let i = 0; i < count; i++) {
        const e = 8 + 2 + i * 12;
        if (dv.getUint16(e, true) === 278) dv.setUint32(e + 8, 1, true);
      }
      return base;
    })();
    const r = decodeTiff(tiff);
    expect(r).not.toBeNull();
    if (!r) return;
    expect(pixelAt(r, 0, 0)).toEqual([1, 2, 3, 255]);
    expect(pixelAt(r, 1, 0)).toEqual([4, 5, 6, 255]);
    expect(pixelAt(r, 0, 1)).toEqual([7, 8, 9, 255]);
    expect(pixelAt(r, 1, 1)).toEqual([10, 11, 12, 255]);
  });

  it("损坏或不支持的数据返回 null", () => {
    expect(decodeTiff(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(decodeTiff(new Uint8Array([0x49, 0x49, 0x2a, 0x00, 0, 0, 0, 0]))).toBeNull();
    // 非法压缩方式（6=JPEG）
    const jpegTiff = buildLittleTiff(1, 1, 3, 2, 6, [new Uint8Array([1, 2, 3])]);
    expect(decodeTiff(jpegTiff)).toBeNull();
    // BitsPerSample 非 8（16 位）
    const sixteen = buildLittleTiff(1, 1, 3, 2, 1, [new Uint8Array(6)], []);
    {
      const dv = new DataView(sixteen.buffer);
      const count = dv.getUint16(8, true);
      for (let i = 0; i < count; i++) {
        const e = 8 + 2 + i * 12;
        if (dv.getUint16(e, true) === 258) {
          // 把外部 BitsPerSample 数组 [8,8,8] 改成 [16,8,8]
          const off = dv.getUint32(e + 8, true);
          dv.setUint16(off, 16, true);
        }
      }
    }
    expect(decodeTiff(sixteen)).toBeNull();
  });
});

describe("rasterToCanvas", () => {
  it("无真实 canvas 的 node 环境返回 null", () => {
    const raster: DecodedRaster = { width: 1, height: 1, data: new Uint8ClampedArray([1, 2, 3, 255]) };
    expect(rasterToCanvas(raster)).toBeNull();
  });
});
