/** 位图解码（BMP / 裸 DIB）与离屏绘制工具 */

/** 解码后的位图栅格（RGBA，4 字节/像素） */
export interface DecodedRaster {
  width: number;
  height: number;
  /** RGBA 4 字节/像素 */
  data: Uint8ClampedArray;
}

/** 像素总量上限（防止损坏数据导致超大内存分配） */
const MAX_PIXELS = 64 * 1024 * 1024;

/** 行字节数（按 4 字节对齐） */
function alignedRowBytes(width: number, bpp: number): number {
  return ((width * bpp + 31) >> 5) << 2;
}

function readU16(data: Uint8Array, o: number): number {
  return data[o] | (data[o + 1] << 8);
}

function readI16(data: Uint8Array, o: number): number {
  const v = data[o] | (data[o + 1] << 8);
  return v & 0x8000 ? v - 0x10000 : v;
}

function readU32(data: Uint8Array, o: number): number {
  return (data[o] | (data[o + 1] << 8) | (data[o + 2] << 16) | (data[o + 3] << 24)) >>> 0;
}

function readI32(data: Uint8Array, o: number): number {
  return readU32(data, o) | 0;
}

interface DibMask {
  r: number;
  g: number;
  b: number;
  a: number;
}

interface DibLayout {
  width: number;
  height: number;
  topDown: boolean;
  bpp: number;
  compression: number;
  paletteOffset: number;
  paletteCount: number;
  paletteEntrySize: number;
  bitsOffset: number;
  masks: DibMask | null;
}

/** 解析 DIB 头（BITMAPINFOHEADER 及变体），计算出调色板与像素数据的位置 */
function parseDib(data: Uint8Array, dibStart: number, explicitBits?: number): DibLayout | null {
  if (dibStart < 0 || dibStart + 4 > data.length) return null;
  const headerSize = readU32(data, dibStart);
  if (headerSize !== 12 && (headerSize < 40 || headerSize > 2048)) return null;
  let width = 0;
  let rawHeight = 0;
  let bpp = 0;
  let compression = 0;
  let clrUsed = 0;
  let paletteOffset = 0;
  let paletteEntrySize = 4;
  let palBits = 0;
  if (headerSize === 12) {
    // BITMAPCOREHEADER（OS/2 风格）
    if (dibStart + 12 > data.length) return null;
    width = readU16(data, dibStart + 4);
    rawHeight = readU16(data, dibStart + 6);
    bpp = readU16(data, dibStart + 10);
    paletteOffset = 12;
    paletteEntrySize = 3;
  } else {
    if (dibStart + 40 > data.length) return null;
    width = readI32(data, dibStart + 4);
    rawHeight = readI32(data, dibStart + 8);
    bpp = readU16(data, dibStart + 14);
    compression = readU32(data, dibStart + 16);
    clrUsed = readU32(data, dibStart + 32);
    paletteOffset = headerSize;
  }
  if (width <= 0 || rawHeight === 0) return null;
  if (bpp !== 1 && bpp !== 4 && bpp !== 8 && bpp !== 16 && bpp !== 24 && bpp !== 32) return null;
  if (compression !== 0 && compression !== 1 && compression !== 3 && compression !== 6) return null;
  if (compression !== 0 && headerSize === 12) return null;
  const height = Math.abs(rawHeight);
  if (width * height > MAX_PIXELS) return null;

  // 位域掩码：位于 40 字节头之后（紧跟头部），或位于 V4/V5 头部内部
  let masks: DibMask | null = null;
  if (compression === 3 || compression === 6) {
    const maskBytes = compression === 6 ? 16 : 12;
    const masksEnd = 40 + maskBytes;
    if (dibStart + masksEnd > data.length) return null;
    masks = {
      r: readU32(data, dibStart + 40),
      g: readU32(data, dibStart + 44),
      b: readU32(data, dibStart + 48),
      a: compression === 6 ? readU32(data, dibStart + 52) : 0
    };
    // 头部够长（V4/V5）时掩码已在头内，调色板从头之后开始；否则调色板在掩码之后
    paletteOffset = headerSize >= masksEnd ? headerSize : masksEnd;
  }

  if (bpp <= 8) palBits = 1 << bpp;
  let paletteCount = 0;
  if (palBits > 0) paletteCount = clrUsed > 0 && clrUsed <= palBits ? clrUsed : palBits;
  // 高位深但声明了调色板条目时，调色板同样占据头后空间（像素偏移需跳过）
  const extraPaletteBytes = palBits === 0 && clrUsed > 0 ? Math.min(clrUsed, 256) * paletteEntrySize : 0;

  const autoBits = dibStart + paletteOffset + paletteCount * paletteEntrySize + extraPaletteBytes;
  const bitsOffset = explicitBits !== undefined ? explicitBits : autoBits;
  if (bitsOffset < 0 || bitsOffset > data.length) return null;

  return {
    width,
    height,
    topDown: rawHeight < 0,
    bpp,
    compression,
    paletteOffset,
    paletteCount,
    paletteEntrySize,
    bitsOffset,
    masks
  };
}

/** 从调色板条目展开成 RGBA 数组（每项 4 字节） */
function readPalette(data: Uint8Array, dibStart: number, layout: DibLayout): Uint8Array | null {
  const { paletteCount, paletteEntrySize, paletteOffset } = layout;
  if (paletteCount <= 0) return null;
  const base = dibStart + paletteOffset;
  if (base + paletteCount * paletteEntrySize > data.length) return null;
  const palette = new Uint8Array(paletteCount * 4);
  for (let i = 0; i < paletteCount; i++) {
    const o = base + i * paletteEntrySize;
    palette[i * 4] = data[o + 2];
    palette[i * 4 + 1] = data[o + 1];
    palette[i * 4 + 2] = data[o];
    palette[i * 4 + 3] = 255;
  }
  return palette;
}

function writePixel(out: Uint8ClampedArray, o: number, r: number, g: number, b: number, a: number): void {
  out[o] = r;
  out[o + 1] = g;
  out[o + 2] = b;
  out[o + 3] = a;
}

interface MaskExtract {
  shift: number;
  max: number;
}

function maskInfo(mask: number): MaskExtract {
  if (!mask) return { shift: 0, max: 0 };
  let shift = 0;
  let m = mask;
  while ((m & 1) === 0 && shift < 32) {
    m >>>= 1;
    shift++;
  }
  return { shift, max: m };
}

function extractMask(value: number, info: MaskExtract): number {
  if (info.max <= 0) return 0;
  const v = (value >>> info.shift) & info.max;
  return Math.round((v * 255) / info.max);
}

/** 解码 DIB 核心逻辑；dibStart 为 DIB 头在 data 中的起点，bitsOffset 为像素数据绝对偏移（缺省自动计算） */
function decodeDibInternal(data: Uint8Array, dibStart: number, explicitBits?: number): DecodedRaster | null {
  const layout = parseDib(data, dibStart, explicitBits);
  if (!layout) return null;
  const { width, height, topDown, bpp, compression, paletteCount, bitsOffset, masks } = layout;
  const out = new Uint8ClampedArray(width * height * 4);
  const palette = readPalette(data, dibStart, layout);

  // BI_RLE8 压缩流
  if (compression === 1) {
    if (bpp !== 8 || !palette) return null;
    const put = (px: number, py: number, idx: number): void => {
      if (px < 0 || px >= width || py < 0 || py >= height) return;
      const row = topDown ? py : height - 1 - py;
      const o = (row * width + px) * 4;
      const ci = (idx < paletteCount ? idx : 0) * 4;
      writePixel(out, o, palette[ci], palette[ci + 1], palette[ci + 2], 255);
    };
    let x = 0;
    let y = 0;
    let p = bitsOffset;
    while (p + 1 < data.length && y < height) {
      const count = data[p++];
      const val = data[p++];
      if (count > 0) {
        for (let i = 0; i < count && x < width; i++) put(x++, y, val);
      } else if (val === 0) {
        x = 0;
        y++;
      } else if (val === 1) {
        break;
      } else if (val === 2) {
        if (p + 1 >= data.length) break;
        x += data[p++];
        y += data[p++];
      } else {
        // 绝对模式：连续 val 个未压缩索引，字对齐
        for (let i = 0; i < val; i++) {
          if (p >= data.length) break;
          const idx = data[p++];
          if (x < width) put(x++, y, idx);
        }
        if (val & 1) p++;
      }
    }
    return { width, height, data: out };
  }

  if (compression !== 0 && compression !== 3 && compression !== 6) return null;
  if (bpp <= 8 && !palette) return null;
  const stride = alignedRowBytes(width, bpp);
  if (bitsOffset + stride * height > data.length) return null;

  const rInfo = masks ? maskInfo(masks.r) : null;
  const gInfo = masks ? maskInfo(masks.g) : null;
  const bInfo = masks ? maskInfo(masks.b) : null;
  const aInfo = masks && masks.a ? maskInfo(masks.a) : null;

  for (let y = 0; y < height; y++) {
    const srcRow = topDown ? y : height - 1 - y;
    const rowStart = bitsOffset + srcRow * stride;
    const dstRow = y * width * 4;
    if (bpp === 24) {
      for (let x = 0; x < width; x++) {
        const s = rowStart + x * 3;
        const o = dstRow + x * 4;
        out[o] = data[s + 2];
        out[o + 1] = data[s + 1];
        out[o + 2] = data[s];
        out[o + 3] = 255;
      }
    } else if (bpp === 32) {
      if (rInfo && gInfo && bInfo) {
        for (let x = 0; x < width; x++) {
          const s = rowStart + x * 4;
          const o = dstRow + x * 4;
          const v = readU32(data, s);
          const a = aInfo ? extractMask(v, aInfo) : 255;
          writePixel(out, o, extractMask(v, rInfo), extractMask(v, gInfo), extractMask(v, bInfo), a);
        }
      } else {
        for (let x = 0; x < width; x++) {
          const s = rowStart + x * 4;
          const o = dstRow + x * 4;
          out[o] = data[s + 2];
          out[o + 1] = data[s + 1];
          out[o + 2] = data[s];
          out[o + 3] = 255;
        }
      }
    } else if (bpp === 16) {
      const r = rInfo ?? maskInfo(0x7c00);
      const g = gInfo ?? maskInfo(0x03e0);
      const b = bInfo ?? maskInfo(0x001f);
      for (let x = 0; x < width; x++) {
        const s = rowStart + x * 2;
        const v = data[s] | (data[s + 1] << 8);
        const o = dstRow + x * 4;
        const a = aInfo ? extractMask(v, aInfo) : 255;
        writePixel(out, o, extractMask(v, r), extractMask(v, g), extractMask(v, b), a);
      }
    } else if (bpp === 8) {
      const pal = palette as Uint8Array;
      for (let x = 0; x < width; x++) {
        const idx = data[rowStart + x];
        const ci = (idx < paletteCount ? idx : 0) * 4;
        const o = dstRow + x * 4;
        writePixel(out, o, pal[ci], pal[ci + 1], pal[ci + 2], 255);
      }
    } else if (bpp === 4) {
      const pal = palette as Uint8Array;
      for (let x = 0; x < width; x++) {
        const byte = data[rowStart + (x >> 1)];
        const idx = x & 1 ? byte & 0x0f : byte >> 4;
        const ci = (idx < paletteCount ? idx : 0) * 4;
        const o = dstRow + x * 4;
        writePixel(out, o, pal[ci], pal[ci + 1], pal[ci + 2], 255);
      }
    } else {
      // 1 bpp
      const pal = palette as Uint8Array;
      for (let x = 0; x < width; x++) {
        const byte = data[rowStart + (x >> 3)];
        const idx = (byte >> (7 - (x & 7))) & 1;
        const ci = (idx < paletteCount ? idx : 0) * 4;
        const o = dstRow + x * 4;
        writePixel(out, o, pal[ci], pal[ci + 1], pal[ci + 2], 255);
      }
    }
  }
  return { width, height, data: out };
}

/**
 * 解码裸 DIB（BITMAPINFOHEADER 开头，Office BLIP / EMF STRETCHDIBITS 常用）。
 * bitsOffset 为像素数据的绝对字节偏移（缺省时按头部与调色板自动推算）；解码失败返回 null。
 */
export function decodeDib(data: Uint8Array, bitsOffset?: number): DecodedRaster | null {
  if (!data || data.length < 12) return null;
  try {
    return decodeDibInternal(data, 0, bitsOffset);
  } catch {
    return null;
  }
}

/**
 * 解码 BMP（含 BITMAPFILEHEADER "BM"）或裸 DIB（BITMAPINFOHEADER 开头）。
 * 支持 1/4/8/16/24/32 bpp、BI_RGB 与 BI_BITFIELDS/BI_ALPHABITFIELDS、BI_RLE8；损坏返回 null。
 */
export function decodeBmp(data: Uint8Array): DecodedRaster | null {
  if (!data || data.length < 12) return null;
  try {
    if (data[0] === 0x42 && data[1] === 0x4d) {
      if (data.length < 14) return null;
      const offBits = readU32(data, 10);
      if (offBits >= 14 && offBits <= data.length) {
        const r = decodeDibInternal(data, 14, offBits);
        if (r) return r;
      }
      // 文件头中的像素偏移不可信时回退为按 DIB 头自动推算
      return decodeDibInternal(data, 14, undefined);
    }
    return decodeDibInternal(data, 0, undefined);
  } catch {
    return null;
  }
}

/**
 * 把 DecodedRaster 绘制到一个带 DPR 的离屏 canvas 并返回它（主线程用）。
 * 无 document 或无 2d 上下文时返回 null；width/height 缺省用位图尺寸。
 */
export function rasterToCanvas(raster: DecodedRaster, width?: number, height?: number): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  if (!raster) return null;
  const sw = raster.width;
  const sh = raster.height;
  if (!(sw > 0) || !(sh > 0)) return null;
  const needed = sw * sh * 4;
  if (!raster.data || raster.data.length < needed) return null;
  const dw = width !== undefined && width > 0 ? width : sw;
  const dh = height !== undefined && height > 0 ? height : sh;
  let dpr = 1;
  if (typeof window !== "undefined" && typeof window.devicePixelRatio === "number" && window.devicePixelRatio > 0) {
    dpr = Math.min(window.devicePixelRatio, 2);
  }
  try {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(dw * dpr));
    canvas.height = Math.max(1, Math.round(dh * dpr));
    canvas.style.width = `${dw}px`;
    canvas.style.height = `${dh}px`;
    canvas.style.display = "block";
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    // 先把原始像素写入同尺寸临时画布，再缩放绘制到目标画布
    const tmp = document.createElement("canvas");
    tmp.width = sw;
    tmp.height = sh;
    const tmpCtx = tmp.getContext("2d");
    if (!tmpCtx || typeof tmpCtx.createImageData !== "function" || typeof tmpCtx.putImageData !== "function") return null;
    const image = tmpCtx.createImageData(sw, sh);
    image.data.set(raster.data.subarray(0, needed));
    tmpCtx.putImageData(image, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(tmp, 0, 0, sw, sh, 0, 0, canvas.width, canvas.height);
    return canvas;
  } catch {
    return null;
  }
}
