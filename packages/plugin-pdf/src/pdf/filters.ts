/** PDF 流过滤器：Flate / LZW / ASCIIHex / ASCII85 / RunLength + Predictor 解码 */
import { decompressSync, inflateSync } from "fflate";
import { isDict, isName, isArray, isNum, type PdfDict, type PdfValue } from "./lexer";

export type ImageCodec = "jpeg" | "jpx" | "ccitt" | "jbig2";

export interface DecodedStream {
  data: Uint8Array;
  /** 若链路中遇到图像编码过滤器（DCT/JPX/CCITT/JBIG2），剩余数据保持编码状态并在此标记 */
  imageCodec?: ImageCodec;
}

type Resolver = (v: PdfValue | undefined) => PdfValue;

const FILTER_NAMES: Record<string, string> = {
  Fl: "FlateDecode",
  AHx: "ASCIIHexDecode",
  A85: "ASCII85Decode",
  RL: "RunLengthDecode",
  LZW: "LZWDecode",
  DCT: "DCTDecode",
  CCF: "CCITTFaxDecode"
};

function normalizeFilterName(n: string): string {
  return FILTER_NAMES[n] ?? n;
}

export function flateDecode(data: Uint8Array): Uint8Array | null {
  if (data.length === 0) return new Uint8Array(0);
  try {
    return decompressSync(data);
  } catch {
    /* fallthrough */
  }
  try {
    return inflateSync(data);
  } catch {
    /* fallthrough */
  }
  // 某些生成器输出的 zlib 头不标准：跳过 2 字节头尝试裸 deflate
  if (data.length > 2) {
    try {
      return inflateSync(data.subarray(2));
    } catch {
      /* ignore */
    }
  }
  return null;
}

function asciiHexDecode(data: Uint8Array): Uint8Array | null {
  const out: number[] = [];
  let hi = -1;
  for (let i = 0; i < data.length; i++) {
    const c = data[i];
    if (c === 0x3e) break;
    let v = -1;
    if (c >= 0x30 && c <= 0x39) v = c - 0x30;
    else if (c >= 0x41 && c <= 0x46) v = c - 0x41 + 10;
    else if (c >= 0x61 && c <= 0x66) v = c - 0x61 + 10;
    else continue;
    if (hi < 0) hi = v;
    else {
      out.push((hi << 4) | v);
      hi = -1;
    }
  }
  if (hi >= 0) out.push(hi << 4);
  return new Uint8Array(out);
}

function ascii85Decode(data: Uint8Array): Uint8Array | null {
  const out: number[] = [];
  const group: number[] = [];
  const flush = (count: number): void => {
    if (count === 0) return;
    // 不足 5 个时补 'u'（84），输出 count-1 字节
    let v = 0;
    for (let i = 0; i < 5; i++) v = v * 85 + (i < count ? group[i] : 84);
    const bytes = [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
    for (let i = 0; i < count - 1; i++) out.push(bytes[i]);
  };
  for (let i = 0; i < data.length; i++) {
    const c = data[i];
    if (c === 0x7e && data[i + 1] === 0x3e) break; // ~>
    if (c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09 || c === 0x00 || c === 0x0c) continue;
    if (c === 0x7a && group.length === 0) {
      // z 表示 4 个零字节
      out.push(0, 0, 0, 0);
      continue;
    }
    if (c < 0x21 || c > 0x75) continue;
    group.push(c - 33);
    if (group.length === 5) {
      flush(5);
      group.length = 0;
    }
  }
  if (group.length > 0) flush(group.length);
  return new Uint8Array(out);
}

function runLengthDecode(data: Uint8Array): Uint8Array | null {
  const out: number[] = [];
  let i = 0;
  while (i < data.length) {
    const len = data[i++];
    if (len === 128) break;
    if (len < 128) {
      const n = len + 1;
      for (let k = 0; k < n && i < data.length; k++) out.push(data[i++]);
    } else {
      if (i >= data.length) break;
      const b = data[i++];
      const n = 257 - len;
      for (let k = 0; k < n; k++) out.push(b);
    }
  }
  return new Uint8Array(out);
}

/** PDF LZWDecode（8 位清晰码；EarlyChange 默认 1） */
function lzwDecode(data: Uint8Array, earlyChange: number): Uint8Array | null {
  const out: number[] = [];
  let table: Uint8Array[] = [];
  const reset = (): void => {
    table = [];
    for (let i = 0; i < 256; i++) table.push(new Uint8Array([i]));
    table.push(new Uint8Array(0)); // 256 clear
    table.push(new Uint8Array(0)); // 257 EOD
  };
  reset();
  let bits = 9;
  let next = 258;
  let prev: Uint8Array | null = null;
  let bitPos = 0;
  const totalBits = data.length * 8;
  const readCode = (): number => {
    if (bitPos + bits > totalBits) return -1;
    let v = 0;
    for (let i = 0; i < bits; i++) {
      const bp = bitPos + i;
      const byte = data[bp >> 3];
      const bit = (byte >>> (7 - (bp & 7))) & 1;
      v = (v << 1) | bit;
    }
    bitPos += bits;
    return v;
  };
  for (let guard = 0; guard < 4000000; guard++) {
    if (out.length > 256 * 1024 * 1024) return null;
    const code = readCode();
    if (code < 0 || code === 257) break;
    if (code === 256) {
      reset();
      bits = 9;
      next = 258;
      prev = null;
      continue;
    }
    let entry: Uint8Array | null = null;
    if (code < table.length && code < next) entry = table[code];
    else if (code === next && prev) {
      entry = new Uint8Array(prev.length + 1);
      entry.set(prev, 0);
      entry[prev.length] = prev[0];
    }
    if (!entry) return null;
    for (let i = 0; i < entry.length; i++) out.push(entry[i]);
    if (prev) {
      if (next < 4096) {
        const ne = new Uint8Array(prev.length + 1);
        ne.set(prev, 0);
        ne[prev.length] = entry[0];
        table[next] = ne;
        next++;
        if (bits < 12 && next === (1 << bits) - earlyChange) bits++;
      }
    }
    prev = entry;
  }
  return new Uint8Array(out);
}

function applyPredictor(data: Uint8Array, parms: PdfDict | null): Uint8Array | null {
  if (!parms) return data;
  const predictor = isNum(parms.map.get("Predictor")) ? (parms.map.get("Predictor") as number) : 1;
  if (predictor <= 1) return data;
  const colors = isNum(parms.map.get("Colors")) ? (parms.map.get("Colors") as number) : 1;
  const bpc = isNum(parms.map.get("BitsPerComponent")) ? (parms.map.get("BitsPerComponent") as number) : 8;
  const columns = isNum(parms.map.get("Columns")) ? (parms.map.get("Columns") as number) : 1;
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  const rowBytes = Math.ceil((colors * columns * bpc) / 8);
  if (!(rowBytes > 0)) return data;
  if (predictor === 2) {
    const rows = Math.floor(data.length / rowBytes);
    const out = new Uint8Array(rows * rowBytes);
    for (let r = 0; r < rows; r++) {
      const src = r * rowBytes;
      const dst = r * rowBytes;
      for (let i = 0; i < rowBytes; i++) {
        const left = i >= bpp ? out[dst + i - bpp] : 0;
        out[dst + i] = (data[src + i] + left) & 0xff;
      }
    }
    return out;
  }
  // PNG 预测器（10..15）：每行 1 字节过滤类型 + rowBytes
  const stride = rowBytes + 1;
  const rows = Math.floor(data.length / stride);
  const out = new Uint8Array(rows * rowBytes);
  let prevRow = new Uint8Array(rowBytes);
  for (let r = 0; r < rows; r++) {
    const ftype = data[r * stride];
    const src = r * stride + 1;
    const dst = r * rowBytes;
    const cur = out.subarray(dst, dst + rowBytes);
    for (let i = 0; i < rowBytes; i++) {
      const raw = data[src + i];
      const left = i >= bpp ? cur[i - bpp] : 0;
      const up = prevRow[i];
      const upLeft = i >= bpp ? prevRow[i - bpp] : 0;
      let val: number;
      switch (ftype) {
        case 1:
          val = raw + left;
          break;
        case 2:
          val = raw + up;
          break;
        case 3:
          val = raw + ((left + up) >> 1);
          break;
        case 4: {
          const p = left + up - upLeft;
          const pa = Math.abs(p - left);
          const pb = Math.abs(p - up);
          const pc = Math.abs(p - upLeft);
          const pred = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
          val = raw + pred;
          break;
        }
        default:
          val = raw;
      }
      cur[i] = val & 0xff;
    }
    prevRow = cur;
  }
  return out;
}

/** 解码带过滤器链的流数据；返回 null 表示过滤器不支持或数据损坏 */
export function decodeStreamData(
  raw: Uint8Array,
  filterVal: PdfValue,
  parmsVal: PdfValue,
  resolve: Resolver
): DecodedStream | null {
  const names: string[] = [];
  if (filterVal == null) return { data: raw };
  if (isName(filterVal)) names.push(normalizeFilterName(filterVal.n));
  else if (isArray(filterVal)) {
    for (const f of filterVal) {
      const rf = resolve(f);
      if (isName(rf)) names.push(normalizeFilterName(rf.n));
    }
  }
  if (names.length === 0) return { data: raw };
  const parmsList: PdfValue[] = [];
  const resolvedParms = resolve(parmsVal);
  if (isArray(resolvedParms)) {
    for (const p of resolvedParms) parmsList.push(resolve(p));
  } else if (resolvedParms != null) {
    parmsList.push(resolvedParms);
  }
  let data = raw;
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    const parmsRaw = resolve(parmsList[i]);
    const parms = isDict(parmsRaw) ? parmsRaw : null;
    if (name === "FlateDecode") {
      const dec = flateDecode(data);
      if (!dec) return null;
      const pred = applyPredictor(dec, parms);
      if (!pred) return null;
      data = pred;
    } else if (name === "LZWDecode") {
      const early = parms && isNum(parms.map.get("EarlyChange")) ? (parms.map.get("EarlyChange") as number) : 1;
      const dec = lzwDecode(data, early);
      if (!dec) return null;
      const pred = applyPredictor(dec, parms);
      if (!pred) return null;
      data = pred;
    } else if (name === "ASCIIHexDecode") {
      const dec = asciiHexDecode(data);
      if (!dec) return null;
      data = dec;
    } else if (name === "ASCII85Decode") {
      const dec = ascii85Decode(data);
      if (!dec) return null;
      data = dec;
    } else if (name === "RunLengthDecode") {
      const dec = runLengthDecode(data);
      if (!dec) return null;
      data = dec;
    } else if (name === "DCTDecode") {
      return { data, imageCodec: "jpeg" };
    } else if (name === "JPXDecode") {
      return { data, imageCodec: "jpx" };
    } else if (name === "CCITTFaxDecode") {
      return { data, imageCodec: "ccitt" };
    } else if (name === "JBIG2Decode") {
      return { data, imageCodec: "jbig2" };
    } else if (name === "Crypt") {
      // 未加密文档中出现的 Identity Crypt 直接跳过
      continue;
    } else {
      return null;
    }
  }
  return { data };
}
