/** Baseline TIFF 解码（无压缩 / PackBits / LZW），输出 RGBA 栅格 */
import type { DecodedRaster } from "./bitmap";

/** 像素总量上限 */
const MAX_PIXELS = 64 * 1024 * 1024;

/** 只需关心的 IFD 标签 */
const WANTED_TAGS = new Set([256, 257, 258, 259, 262, 273, 277, 278, 279, 284, 317, 320, 338]);

function typeSize(type: number): number {
  switch (type) {
    case 1:
    case 2:
    case 6:
    case 7:
      return 1;
    case 3:
    case 8:
      return 2;
    case 4:
    case 9:
    case 11:
      return 4;
    case 5:
    case 10:
    case 12:
      return 8;
    default:
      return 0;
  }
}

/** 读取 IFD 条目的数值数组（count*size <= 4 时内联在条目内，否则按偏移读取） */
function readEntryValues(
  data: Uint8Array,
  view: DataView,
  little: boolean,
  type: number,
  count: number,
  fieldOffset: number
): number[] | null {
  const size = typeSize(type);
  if (size === 0 || count <= 0 || count > 1 << 22) return null;
  const total = size * count;
  let base = fieldOffset;
  if (total > 4) {
    base = view.getUint32(fieldOffset, little);
    if (base + total > data.length) return null;
  } else if (fieldOffset + total > data.length) {
    return null;
  }
  const vals: number[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const o = base + i * size;
    switch (type) {
      case 1:
      case 6:
      case 7:
        vals[i] = data[o];
        break;
      case 3:
        vals[i] = view.getUint16(o, little);
        break;
      case 8:
        vals[i] = view.getInt16(o, little);
        break;
      case 4:
        vals[i] = view.getUint32(o, little);
        break;
      case 9:
        vals[i] = view.getInt32(o, little);
        break;
      default:
        return null;
    }
  }
  return vals;
}

/** PackBits 解压，输出上限 maxOut 字节 */
function unpackPackBits(src: Uint8Array, maxOut: number): Uint8Array {
  const out = new Uint8Array(maxOut);
  let o = 0;
  let p = 0;
  while (p < src.length && o < maxOut) {
    const n = src[p++];
    if (n < 128) {
      const cnt = n + 1;
      for (let i = 0; i < cnt && p < src.length && o < maxOut; i++) out[o++] = src[p++];
    } else if (n > 128) {
      const cnt = 257 - n;
      if (p >= src.length) break;
      const v = src[p++];
      for (let i = 0; i < cnt && o < maxOut; i++) out[o++] = v;
    }
    // n === 128 为空操作
  }
  return out.subarray(0, o);
}

/**
 * TIFF LZW 解压：MSB-first 位流；Clear=256、EOI=257、首个可分配码=258；
 * 码长 9→10→11→12（early change：nextCode 达到 511/1023/2047 时加长）。
 */
function unpackLzw(src: Uint8Array, maxOut: number): Uint8Array | null {
  const out = new Uint8Array(maxOut);
  let outLen = 0;
  let bitPos = 0;
  const totalBits = src.length * 8;
  const prefix = new Int16Array(4096);
  const suffix = new Uint8Array(4096);
  const stack = new Uint8Array(4096);
  let codeSize = 9;
  let nextCode = 258;

  const resetDict = (): void => {
    for (let i = 0; i < 258; i++) {
      prefix[i] = -1;
      suffix[i] = i & 0xff;
    }
    codeSize = 9;
    nextCode = 258;
  };
  resetDict();

  const readCode = (): number => {
    if (bitPos + codeSize > totalBits) return -1;
    let v = 0;
    let pos = bitPos;
    for (let i = 0; i < codeSize; i++) {
      const byte = src[pos >> 3];
      const bit = (byte >> (7 - (pos & 7))) & 1;
      v = (v << 1) | bit;
      pos++;
    }
    bitPos = pos;
    return v;
  };

  const firstChar = (code: number): number => {
    let c = code;
    let guard = 0;
    while (prefix[c] >= 0 && guard++ < 4096) c = prefix[c];
    return suffix[c];
  };

  /** 把码对应的字节串按正序写入输出（输出满则提前返回 true，视为正常结束） */
  const emit = (code: number): boolean => {
    let sp = 0;
    let c = code;
    while (c >= 0) {
      if (sp >= 4096) return false;
      stack[sp++] = suffix[c];
      c = prefix[c];
    }
    for (let i = sp - 1; i >= 0; i--) {
      if (outLen >= maxOut) return true;
      out[outLen++] = stack[i];
    }
    return true;
  };

  let oldCode = -1;
  for (;;) {
    const code = readCode();
    if (code < 0) break;
    if (code === 256) {
      resetDict();
      oldCode = -1;
      continue;
    }
    if (code === 257) break;
    if (oldCode === -1) {
      if (code >= 256) return null;
      if (!emit(code)) return null;
      oldCode = code;
      continue;
    }
    let first: number;
    if (code < nextCode) {
      first = firstChar(code);
      if (!emit(code)) return null;
    } else if (code === nextCode && nextCode < 4096) {
      // KwKwK 特例：待输出串 = 上一串 + 上一串首字符
      first = firstChar(oldCode);
      if (!emit(oldCode)) return null;
      if (outLen < maxOut) out[outLen++] = first;
    } else {
      return null;
    }
    if (nextCode < 4096) {
      prefix[nextCode] = oldCode;
      suffix[nextCode] = first;
      nextCode++;
      if (nextCode === 511) codeSize = 10;
      else if (nextCode === 1023) codeSize = 11;
      else if (nextCode === 2047) codeSize = 12;
    }
    oldCode = code;
  }
  return out.subarray(0, outLen);
}

function decodeTiffInternal(data: Uint8Array): DecodedRaster | null {
  if (data.length < 8) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let little: boolean;
  if (data[0] === 0x49 && data[1] === 0x49) little = true;
  else if (data[0] === 0x4d && data[1] === 0x4d) little = false;
  else return null;
  if (view.getUint16(2, little) !== 42) return null;
  const ifdOffset = view.getUint32(4, little);
  if (ifdOffset + 2 > data.length) return null;
  const entryCount = view.getUint16(ifdOffset, little);
  if (entryCount === 0 || ifdOffset + 2 + entryCount * 12 > data.length) return null;

  const tags = new Map<number, number[]>();
  for (let i = 0; i < entryCount; i++) {
    const e = ifdOffset + 2 + i * 12;
    const tag = view.getUint16(e, little);
    if (!WANTED_TAGS.has(tag)) continue;
    const type = view.getUint16(e + 2, little);
    const count = view.getUint32(e + 4, little);
    const vals = readEntryValues(data, view, little, type, count, e + 8);
    if (vals) tags.set(tag, vals);
  }

  const first = (tag: number, def?: number): number | null => {
    const v = tags.get(tag);
    if (!v || v.length === 0) return def !== undefined ? def : null;
    return v[0];
  };

  const width = first(256, 0) as number;
  const height = first(257, 0) as number;
  if (!(width > 0) || !(height > 0)) return null;
  if (width * height > MAX_PIXELS) return null;

  const compression = first(259, 1) as number;
  if (compression !== 1 && compression !== 5 && compression !== 32773) return null;
  const photometric = first(262, 1) as number;
  const spp = first(277, 1) as number;
  const planar = first(284, 1) as number;
  const predictor = first(317, 1) as number;
  if (planar !== 1) return null;
  if (spp !== 1 && spp !== 2 && spp !== 3 && spp !== 4) return null;
  if (predictor !== 1 && predictor !== 2) return null;

  const bitsPerSample = tags.get(258);
  if (!bitsPerSample || bitsPerSample.length === 0) return null;
  for (const b of bitsPerSample) if (b !== 8) return null;

  const offsets = tags.get(273);
  if (!offsets || offsets.length === 0) return null;
  let counts = tags.get(279);
  if (!counts || counts.length === 0) {
    if (offsets.length !== 1) return null;
    const rest = data.length - offsets[0];
    if (!(rest > 0)) return null;
    counts = [rest];
  }
  if (counts.length !== offsets.length) return null;

  const rowBytes = width * spp;
  const totalRaw = rowBytes * height;
  if (totalRaw > MAX_PIXELS * 4) return null;

  const raw = new Uint8Array(totalRaw);
  const rowsPerStrip = Math.max(1, first(278, height) as number);
  let filled = 0;
  let rowsLeft = height;
  for (let i = 0; i < offsets.length && filled < totalRaw && rowsLeft > 0; i++) {
    const off = offsets[i];
    const cnt = counts[i];
    if (off < 0 || cnt < 0 || off + cnt > data.length) return null;
    const rowsThis = Math.min(rowsPerStrip, rowsLeft);
    const maxOut = Math.min(totalRaw - filled, rowsThis * rowBytes);
    const src = data.subarray(off, off + cnt);
    let piece: Uint8Array | null;
    if (compression === 1) piece = src;
    else if (compression === 32773) piece = unpackPackBits(src, maxOut);
    else piece = unpackLzw(src, maxOut);
    if (!piece) return null;
    const n = Math.min(piece.length, totalRaw - filled);
    raw.set(piece.subarray(0, n), filled);
    filled += n;
    rowsLeft -= rowsThis;
  }

  if (predictor === 2) {
    // 水平差分逆运算（按行、按样本数跨度累加）
    for (let y = 0; y < height; y++) {
      const base = y * rowBytes;
      for (let i = spp; i < rowBytes; i++) raw[base + i] = (raw[base + i] + raw[base + i - spp]) & 0xff;
    }
  }

  const out = new Uint8ClampedArray(width * height * 4);
  if (photometric === 0 || photometric === 1) {
    const invert = photometric === 0;
    for (let p = 0; p < width * height; p++) {
      const base = p * spp;
      let g = raw[base];
      if (invert) g = 255 - g;
      let a = 255;
      if (spp === 2) a = raw[base + 1];
      else if (spp === 4) a = raw[base + 3];
      const o = p * 4;
      out[o] = g;
      out[o + 1] = g;
      out[o + 2] = g;
      out[o + 3] = a;
    }
  } else if (photometric === 2) {
    if (spp !== 3 && spp !== 4) return null;
    const extra = tags.get(338);
    const assoc = !!extra && extra.length > 0 && extra[0] === 1;
    for (let p = 0; p < width * height; p++) {
      const base = p * spp;
      let r = raw[base];
      let g = raw[base + 1];
      let b = raw[base + 2];
      const a = spp === 4 ? raw[base + 3] : 255;
      if (spp === 4 && assoc && a > 0 && a < 255) {
        r = Math.min(255, Math.round((r * 255) / a));
        g = Math.min(255, Math.round((g * 255) / a));
        b = Math.min(255, Math.round((b * 255) / a));
      }
      const o = p * 4;
      out[o] = r;
      out[o + 1] = g;
      out[o + 2] = b;
      out[o + 3] = a;
    }
  } else if (photometric === 3) {
    // 调色板（ColorMap 每通道 256 项 u16）
    const cm = tags.get(320);
    if (!cm || spp !== 1 || cm.length < 3 * 256) return null;
    for (let p = 0; p < width * height; p++) {
      const idx = raw[p];
      const o = p * 4;
      out[o] = cm[idx] >> 8;
      out[o + 1] = cm[256 + idx] >> 8;
      out[o + 2] = cm[512 + idx] >> 8;
      out[o + 3] = 255;
    }
  } else {
    return null;
  }
  return { width, height, data: out };
}

/**
 * 解码 baseline TIFF（II/MM，magic 42）：无压缩(1) / PackBits(32773) / LZW(5)，
 * Photometric 0(WhiteIsZero) / 1(BlackIsZero) / 2(RGB) / 3(调色板)，BitsPerSample 8，
 * SamplesPerPixel 1..4，PlanarConfiguration 1（chunky），支持单 strip 或多 strip 顺序拼接。
 * 损坏或不支持的数据返回 null。
 */
export function decodeTiff(data: Uint8Array): DecodedRaster | null {
  if (!data || data.length < 8) return null;
  try {
    return decodeTiffInternal(data);
  } catch {
    return null;
  }
}
