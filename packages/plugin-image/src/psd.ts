import { unzlibSync } from "fflate";
import type { DecodedRaster } from "@open-loom.com/fileviewer-core";

const MAX_PIXELS = 64 * 1024 * 1024;
/** ZIP 压缩合成图解压后的字节上限（防止异常输入放大占用内存） */
const MAX_ZIP_BYTES = 512 * 1024 * 1024;

interface PsdHeader {
  version: number;
  channels: number;
  height: number;
  width: number;
  depth: number;
  colorMode: number;
}

function u16(d: Uint8Array, o: number): number {
  return (d[o] << 8) | d[o + 1];
}

function u32(d: Uint8Array, o: number): number {
  return ((d[o] << 24) | (d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3]) >>> 0;
}

function isSig(d: Uint8Array, o: number): boolean {
  return o + 4 <= d.length && d[o] === 0x38 && d[o + 1] === 0x42 && d[o + 2] === 0x50 && d[o + 3] === 0x53;
}

function parseHeader(d: Uint8Array): PsdHeader | null {
  if (!d || d.length < 26 || !isSig(d, 0)) return null;
  const version = u16(d, 4);
  if (version !== 1 && version !== 2) return null;
  const channels = u16(d, 12);
  const height = u32(d, 14);
  const width = u32(d, 18);
  const depth = u16(d, 22);
  const colorMode = u16(d, 24);
  if (!(width > 0) || !(height > 0)) return null;
  if (depth !== 1 && depth !== 8 && depth !== 16 && depth !== 32) return null;
  if (channels < 1 || channels > 56) return null;
  return { version, channels, height, width, depth, colorMode };
}

export function parsePsdSize(d: Uint8Array): [number, number] | null {
  const h = parseHeader(d);
  if (!h) return null;
  return [h.width, h.height];
}

/** PackBits（RLE）解压一行：把 src 解压到 dst 的 [0, count) */
function unpackBits(d: Uint8Array, srcStart: number, srcLen: number, dst: Uint8Array, dstLen: number): void {
  let i = srcStart;
  const end = Math.min(d.length, srcStart + srcLen);
  let o = 0;
  while (i < end && o < dstLen) {
    const n = d[i++];
    if (n < 128) {
      const cnt = n + 1;
      for (let k = 0; k < cnt && i < end && o < dstLen; k++) dst[o++] = d[i++];
    } else if (n > 128) {
      const cnt = 257 - n;
      if (i >= end) break;
      const v = d[i++];
      for (let k = 0; k < cnt && o < dstLen; k++) dst[o++] = v;
    }
  }
}

export function decodePsd(d: Uint8Array): DecodedRaster | null {
  const h = parseHeader(d);
  if (!h) return null;
  if (h.depth !== 8 && h.depth !== 16) return null;
  if (h.colorMode !== 1 && h.colorMode !== 3 && h.colorMode !== 4) return null;
  const total = h.width * h.height;
  if (total > MAX_PIXELS) return null;

  let pos = 26;
  // Color Mode Data
  if (pos + 4 > d.length) return null;
  pos += 4 + u32(d, pos);
  if (pos > d.length) return null;
  // Image Resources
  if (pos + 4 > d.length) return null;
  pos += 4 + u32(d, pos);
  if (pos > d.length) return null;
  // Layer and Mask Information（PSB 为 8 字节长度）
  if (pos + 4 > d.length) return null;
  if (h.version === 2) {
    if (pos + 8 > d.length) return null;
    const hi = u32(d, pos);
    if (hi !== 0) return null;
    pos += 8 + u32(d, pos + 4);
  } else {
    pos += 4 + u32(d, pos);
  }
  if (pos > d.length) return null;

  const compression = u16(d, pos);
  pos += 2;
  const sampleBytes = h.depth / 8;
  const channels = h.colorMode === 3 || h.colorMode === 4 ? Math.min(h.channels, 4) : Math.min(h.channels, 2);
  const planes: Uint8Array[] = [];

  if (compression === 0) {
    for (let c = 0; c < channels; c++) {
      const plane = new Uint8Array(total);
      for (let i = 0; i < total; i++) {
        const at = pos + (c * total + i) * sampleBytes;
        if (at + sampleBytes > d.length) return null;
        plane[i] = d[at];
      }
      planes.push(plane);
    }
  } else if (compression === 1) {
    const countBytes = h.version === 2 ? 4 : 2;
    const rowCount = h.channels * h.height;
    if (pos + rowCount * countBytes > d.length) return null;
    const counts: number[] = [];
    for (let i = 0; i < rowCount; i++) {
      counts.push(countBytes === 4 ? u32(d, pos + i * 4) : u16(d, pos + i * 2));
    }
    pos += rowCount * countBytes;
    const rowBuf = new Uint8Array(h.width * sampleBytes);
    for (let c = 0; c < channels; c++) {
      const plane = new Uint8Array(total);
      for (let row = 0; row < h.height; row++) {
        const len = counts[c * h.height + row];
        if (len === undefined || pos + len > d.length) return null;
        unpackBits(d, pos, len, rowBuf, rowBuf.length);
        pos += len;
        for (let x = 0; x < h.width; x++) plane[row * h.width + x] = rowBuf[x * sampleBytes];
      }
      planes.push(plane);
    }
  } else if (compression === 2 || compression === 3) {
    // ZIP 压缩（2 无预测 / 3 带预测）：所有通道的行数据为一个 zlib 流，
    // 带预测时每行首字节为预测器（0 原始 / 1 行内差分 / 2 行间差分 / 3 行内+行间）
    const rowBytes = h.width * sampleBytes;
    const rowStride = compression === 3 ? rowBytes + 1 : rowBytes;
    const expected = h.channels * h.height * rowStride;
    if (expected > MAX_ZIP_BYTES || pos >= d.length) return null;
    let inflated: Uint8Array;
    try {
      inflated = unzlibSync(d.subarray(pos));
    } catch {
      return null;
    }
    if (inflated.length < expected) return null;
    let ip = 0;
    for (let c = 0; c < h.channels; c++) {
      const plane = c < channels ? new Uint8Array(total) : null;
      if (compression === 3) {
        const prevRow = new Uint8Array(rowBytes);
        const curRow = new Uint8Array(rowBytes);
        for (let row = 0; row < h.height; row++) {
          const pred = inflated[ip++];
          if (ip + rowBytes > inflated.length) return null;
          for (let b = 0; b < rowBytes; b++) {
            let v = inflated[ip + b];
            const left = b >= sampleBytes ? curRow[b - sampleBytes] : 0;
            const up = prevRow[b];
            const upLeft = b >= sampleBytes ? prevRow[b - sampleBytes] : 0;
            if (pred === 1) v = (v + left) & 0xff;
            else if (pred === 2) v = (v + up) & 0xff;
            else if (pred === 3) v = (v + left + up - upLeft) & 0xff;
            curRow[b] = v;
          }
          ip += rowBytes;
          if (plane) {
            for (let x = 0; x < h.width; x++) plane[row * h.width + x] = curRow[x * sampleBytes];
          }
          prevRow.set(curRow);
        }
      } else {
        if (ip + rowBytes * h.height > inflated.length) return null;
        if (plane) {
          for (let row = 0; row < h.height; row++) {
            const base = ip + row * rowBytes;
            for (let x = 0; x < h.width; x++) plane[row * h.width + x] = inflated[base + x * sampleBytes];
          }
        }
        ip += rowBytes * h.height;
      }
      if (plane) planes.push(plane);
    }
  } else {
    return null;
  }

  const data = new Uint8ClampedArray(total * 4);
  for (let i = 0; i < total; i++) {
    const at = i * 4;
    if (h.colorMode === 3) {
      const r = planes[0]?.[i] ?? 0;
      const g = planes[1]?.[i] ?? 0;
      const b = planes[2]?.[i] ?? 0;
      const a = planes[3] ? planes[3][i] : 255;
      data[at] = r;
      data[at + 1] = g;
      data[at + 2] = b;
      data[at + 3] = a;
    } else if (h.colorMode === 1) {
      const g = planes[0]?.[i] ?? 0;
      data[at] = g;
      data[at + 1] = g;
      data[at + 2] = g;
      data[at + 3] = planes[1] ? planes[1][i] : 255;
    } else {
      // CMYK 近似转 RGB
      const c = planes[0]?.[i] ?? 0;
      const m = planes[1]?.[i] ?? 0;
      const y = planes[2]?.[i] ?? 0;
      const k = planes[3]?.[i] ?? 0;
      data[at] = ((255 - c) * (255 - k)) / 255;
      data[at + 1] = ((255 - m) * (255 - k)) / 255;
      data[at + 2] = ((255 - y) * (255 - k)) / 255;
      data[at + 3] = 255;
    }
  }
  return { width: h.width, height: h.height, data };
}
