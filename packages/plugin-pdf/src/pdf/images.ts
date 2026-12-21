/** PDF 图像 XObject 解码：JPEG 直通、原始位图（Gray/RGB/CMYK/Indexed）/ 1 位模板 / 软蒙版 */
import { isArray, isDict, isName, isNum, isStream, type PdfDict, type PdfStream, type PdfValue } from "./lexer";
import type { PdfDocumentReader } from "./objects";
import type { PdfImageAsset } from "../model";

type WarnFn = (code: string, message: string) => void;

export interface ImageDecodeState {
  totalPixels: number;
}

const MAX_DIM = 16384;
const MAX_IMAGE_PIXELS = 32_000_000;
const MAX_TOTAL_PIXELS = 64_000_000;

interface ColorSpaceInfo {
  kind: "gray" | "rgb" | "cmyk" | "indexed" | "tint" | "unknown";
  comps: number;
  baseKind?: "gray" | "rgb" | "cmyk";
  lookup?: Uint8Array;
  hival?: number;
}

function numOf(doc: PdfDocumentReader, v: PdfValue | undefined, fallback: number): number {
  const r = doc.resolve(v);
  return isNum(r) ? r : fallback;
}

function parseColorSpace(doc: PdfDocumentReader, v: PdfValue | undefined, depth = 0): ColorSpaceInfo {
  if (depth > 6) return { kind: "unknown", comps: 1 };
  const r = doc.resolve(v);
  if (isName(r)) {
    const n = r.n;
    if (n === "DeviceGray" || n === "CalGray" || n === "G") return { kind: "gray", comps: 1 };
    if (n === "DeviceRGB" || n === "CalRGB" || n === "RGB") return { kind: "rgb", comps: 3 };
    if (n === "DeviceCMYK" || n === "CMYK") return { kind: "cmyk", comps: 4 };
    return { kind: "unknown", comps: 1 };
  }
  if (isArray(r) && r.length > 0) {
    const head = doc.resolve(r[0]);
    if (!isName(head)) return { kind: "unknown", comps: 1 };
    const fam = head.n;
    if (fam === "ICCBased") {
      const stm = doc.resolve(r[1]);
      const d = isStream(stm) ? stm.dict : isDict(stm) ? stm : null;
      const n = d ? numOf(doc, d.map.get("N"), 0) : 0;
      if (n === 1) return { kind: "gray", comps: 1 };
      if (n === 3) return { kind: "rgb", comps: 3 };
      if (n === 4) return { kind: "cmyk", comps: 4 };
      const alt = d ? parseColorSpace(doc, d.map.get("Alternate"), depth + 1) : null;
      if (alt && alt.kind !== "unknown") return alt;
      return { kind: "unknown", comps: Math.max(1, n || 3) };
    }
    if (fam === "Indexed" || fam === "I") {
      const base = parseColorSpace(doc, r[1], depth + 1);
      const hival = Math.max(0, Math.floor(numOf(doc, r[2], 0)));
      const lookupVal = doc.resolve(r[3]);
      let lookup: Uint8Array | undefined;
      if (isStream(lookupVal)) {
        const dec = doc.decodeStream(lookupVal);
        lookup = dec?.data;
      } else if (lookupVal && typeof lookupVal === "object" && (lookupVal as { k?: string }).k === "str") {
        lookup = (lookupVal as { b: Uint8Array }).b;
      }
      const baseKind = base.kind === "gray" || base.kind === "rgb" || base.kind === "cmyk" ? base.kind : "rgb";
      return { kind: "indexed", comps: 1, baseKind, lookup, hival };
    }
    if (fam === "CalGray") return { kind: "gray", comps: 1 };
    if (fam === "CalRGB" || fam === "Lab") return { kind: "rgb", comps: 3 };
    if (fam === "Separation" || fam === "DeviceN") {
      const names = fam === "Separation" ? 1 : isArray(r[1]) ? r[1].length : 1;
      return { kind: "tint", comps: Math.max(1, names) };
    }
    if (fam === "Pattern") return { kind: "unknown", comps: 1 };
    if (fam === "DeviceGray") return { kind: "gray", comps: 1 };
    if (fam === "DeviceRGB") return { kind: "rgb", comps: 3 };
    if (fam === "DeviceCMYK") return { kind: "cmyk", comps: 4 };
  }
  return { kind: "unknown", comps: 1 };
}

function decodeNumbers(doc: PdfDocumentReader, v: PdfValue | undefined): number[] | null {
  const r = doc.resolve(v);
  if (!isArray(r)) return null;
  const out: number[] = [];
  for (const item of r) {
    const n = doc.resolve(item);
    if (!isNum(n)) return null;
    out.push(n);
  }
  return out;
}

/** 读取图像流为原始像素数据（无图像编码）；失败返回 null */
function readRawPixels(doc: PdfDocumentReader, stream: PdfStream): { data: Uint8Array; width: number; height: number; dict: PdfDict } | null {
  const width = Math.floor(numOf(doc, stream.dict.map.get("Width"), 0));
  const height = Math.floor(numOf(doc, stream.dict.map.get("Height"), 0));
  if (!(width > 0) || !(height > 0)) return null;
  const dec = doc.decodeStream(stream);
  if (!dec || dec.imageCodec) return null;
  return { data: dec.data, width, height, dict: stream.dict };
}

/** 解码软蒙版（灰度 alpha）为目标尺寸的字节数组 */
function decodeSoftMask(doc: PdfDocumentReader, maskVal: PdfValue | undefined, w: number, h: number): Uint8Array | null {
  const r = doc.resolve(maskVal);
  if (!isStream(r)) return null;
  const raw = readRawPixels(doc, r);
  if (!raw) return null;
  const sw = raw.width;
  const sh = raw.height;
  const bpc = Math.floor(numOf(doc, raw.dict.map.get("BitsPerComponent"), 8));
  if (bpc !== 8 && bpc !== 16 && bpc !== 1 && bpc !== 2 && bpc !== 4) return null;
  const decode = decodeNumbers(doc, raw.dict.map.get("Decode"));
  const invert = decode && decode.length >= 2 && decode[0] > decode[1];
  const rowBytes = Math.ceil((sw * bpc) / 8);
  const alpha = new Uint8Array(w * h).fill(255);
  const sampleAt = (x: number, y: number): number => {
    const sy = Math.min(sh - 1, Math.max(0, Math.round((y * sh) / h)));
    const sx = Math.min(sw - 1, Math.max(0, Math.round((x * sw) / w)));
    if (bpc === 8) {
      const idx = sy * rowBytes + sx;
      return idx < raw.data.length ? raw.data[idx] : 0;
    }
    if (bpc === 16) {
      const idx = sy * rowBytes + sx * 2;
      return idx + 1 < raw.data.length ? raw.data[idx] : 0;
    }
    const bitPos = sx * bpc;
    const byteIdx = sy * rowBytes + (bitPos >> 3);
    if (byteIdx >= raw.data.length) return 0;
    const shift = 8 - bpc - (bitPos & 7);
    const v = (raw.data[byteIdx] >> shift) & ((1 << bpc) - 1);
    return Math.round((v * 255) / ((1 << bpc) - 1));
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let a = sampleAt(x, y);
      if (invert) a = 255 - a;
      alpha[y * w + x] = a;
    }
  }
  return alpha;
}

/** 解码普通（非图像编码）图像为 RGBA */
function decodeRawImage(
  doc: PdfDocumentReader,
  stream: PdfStream,
  w: number,
  h: number,
  warn: WarnFn
): Uint8Array | null {
  const raw = readRawPixels(doc, stream);
  if (!raw) return null;
  const dict = raw.dict;
  const data = raw.data;
  const isMaskRaw = doc.resolve(dict.map.get("ImageMask"));
  const isMask = isMaskRaw === true;
  const bpc = isMask ? 1 : Math.floor(numOf(doc, dict.map.get("BitsPerComponent"), 8));
  if (![1, 2, 4, 8, 16].includes(bpc)) {
    warn("pdf.image", `不支持 ${bpc} 位图像，已跳过`);
    return null;
  }
  const cs = isMask ? { kind: "gray" as const, comps: 1 } : parseColorSpace(doc, dict.map.get("ColorSpace"));
  if (cs.kind === "unknown") {
    warn("pdf.image", "图像颜色空间不受支持，已按灰度近似");
  }
  const comps = cs.kind === "unknown" ? 1 : cs.comps;
  const decode = decodeNumbers(doc, dict.map.get("Decode"));
  const rowBytes = Math.ceil((w * comps * bpc) / 8);
  const needed = rowBytes * h;

  const sampleAt = (row: number, col: number, comp: number): number => {
    const bitPos = (col * comps + comp) * bpc;
    const bytePos = row * rowBytes + (bitPos >> 3);
    if (bytePos < 0 || bytePos >= data.length) return 0;
    if (bpc === 8) return data[bytePos];
    if (bpc === 16) {
      const hi = data[bytePos];
      const lo = bytePos + 1 < data.length ? data[bytePos + 1] : 0;
      return (hi << 8) | lo;
    }
    const bitInByte = bitPos & 7;
    const shift = 8 - bpc - bitInByte;
    // 跨字节时逐位读取
    if (shift >= 0) return (data[bytePos] >> shift) & ((1 << bpc) - 1);
    let v = 0;
    let remaining = bpc;
    let byteIdx = bytePos;
    let offset = bitInByte;
    while (remaining > 0) {
      const avail = 8 - offset;
      const take = Math.min(avail, remaining);
      const b = byteIdx < data.length ? data[byteIdx] : 0;
      const part = (b >> (avail - take)) & ((1 << take) - 1);
      v = (v << take) | part;
      remaining -= take;
      byteIdx++;
      offset = 0;
    }
    return v;
  };

  const maxVal = bpc === 16 ? 65535 : (1 << bpc) - 1;
  const applyDecode = (v: number, comp: number): number => {
    if (!decode || decode.length < (comp + 1) * 2) return v / maxVal;
    const dmin = decode[comp * 2];
    const dmax = decode[comp * 2 + 1];
    return dmin + (v / maxVal) * (dmax - dmin);
  };

  if (data.length < needed && data.length < needed * 0.75) {
    warn("pdf.image", "图像数据不完整，已尽可能按缺失像素透明显示");
  }

  const rgba = new Uint8Array(w * h * 4);
  const baseComps = cs.kind === "indexed" ? (cs.baseKind === "gray" ? 1 : cs.baseKind === "cmyk" ? 4 : 3) : 0;
  const lookup = cs.lookup ?? new Uint8Array(0);
  const hival = cs.hival ?? 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const out = (y * w + x) * 4;
      if (isMask) {
        const v = sampleAt(y, x, 0);
        const a = applyDecode(v, 0);
        // PDF 模板图像：样本 1（按 Decode 映射后 > 0.5）涂黑，0 透明
        if (a > 0.5) {
          rgba[out] = 0;
          rgba[out + 1] = 0;
          rgba[out + 2] = 0;
          rgba[out + 3] = 255;
        }
        continue;
      }
      if (cs.kind === "gray" || cs.kind === "unknown") {
        const g = Math.round(Math.max(0, Math.min(1, applyDecode(sampleAt(y, x, 0), 0))) * 255);
        rgba[out] = g;
        rgba[out + 1] = g;
        rgba[out + 2] = g;
        rgba[out + 3] = 255;
      } else if (cs.kind === "rgb") {
        const r = Math.round(Math.max(0, Math.min(1, applyDecode(sampleAt(y, x, 0), 0))) * 255);
        const g = Math.round(Math.max(0, Math.min(1, applyDecode(sampleAt(y, x, 1), 1))) * 255);
        const b = Math.round(Math.max(0, Math.min(1, applyDecode(sampleAt(y, x, 2), 2))) * 255);
        rgba[out] = r;
        rgba[out + 1] = g;
        rgba[out + 2] = b;
        rgba[out + 3] = 255;
      } else if (cs.kind === "cmyk") {
        const c = Math.max(0, Math.min(1, applyDecode(sampleAt(y, x, 0), 0)));
        const m = Math.max(0, Math.min(1, applyDecode(sampleAt(y, x, 1), 1)));
        const yv = Math.max(0, Math.min(1, applyDecode(sampleAt(y, x, 2), 2)));
        const k = Math.max(0, Math.min(1, applyDecode(sampleAt(y, x, 3), 3)));
        rgba[out] = Math.round(255 * (1 - c) * (1 - k));
        rgba[out + 1] = Math.round(255 * (1 - m) * (1 - k));
        rgba[out + 2] = Math.round(255 * (1 - yv) * (1 - k));
        rgba[out + 3] = 255;
      } else if (cs.kind === "indexed") {
        let idx = sampleAt(y, x, 0);
        if (decode && decode.length >= 2) idx = Math.round(decode[0] + (idx / maxVal) * (decode[1] - decode[0]));
        idx = Math.max(0, Math.min(hival, idx));
        const base = idx * baseComps;
        const get = (k: number): number => (base + k < lookup.length ? lookup[base + k] : 0);
        if (cs.baseKind === "gray") {
          const g = get(0);
          rgba[out] = g;
          rgba[out + 1] = g;
          rgba[out + 2] = g;
        } else if (cs.baseKind === "cmyk") {
          const c = get(0) / 255;
          const m = get(1) / 255;
          const yv = get(2) / 255;
          const k = get(3) / 255;
          rgba[out] = Math.round(255 * (1 - c) * (1 - k));
          rgba[out + 1] = Math.round(255 * (1 - m) * (1 - k));
          rgba[out + 2] = Math.round(255 * (1 - yv) * (1 - k));
        } else {
          rgba[out] = get(0);
          rgba[out + 1] = get(1);
          rgba[out + 2] = get(2);
        }
        rgba[out + 3] = 255;
      } else {
        // tint（Separation / DeviceN）：取首个分量近似为白底油墨浓度
        const tint = Math.max(0, Math.min(1, applyDecode(sampleAt(y, x, 0), 0)));
        const g = Math.round(255 * (1 - tint));
        rgba[out] = g;
        rgba[out + 1] = g;
        rgba[out + 2] = g;
        rgba[out + 3] = 255;
      }
    }
  }

  // 软蒙版
  const smask = decodeSoftMask(doc, dict.map.get("SMask"), w, h);
  if (smask) {
    for (let i = 0; i < w * h; i++) rgba[i * 4 + 3] = smask[i];
  }
  return rgba;
}

/** 解码图像 XObject 并登记为资源；失败或暂不支持返回 null（已给出告警） */
export function decodeImageXObject(
  stream: PdfStream,
  doc: PdfDocumentReader,
  warn: WarnFn,
  state: ImageDecodeState,
  register: (asset: PdfImageAsset) => string
): string | null {
  const dict = stream.dict;
  const w = Math.floor(numOf(doc, dict.map.get("Width"), 0));
  const h = Math.floor(numOf(doc, dict.map.get("Height"), 0));
  if (!(w > 0) || !(h > 0)) {
    warn("pdf.image", "图像缺少有效尺寸，已跳过");
    return null;
  }
  if (w > MAX_DIM || h > MAX_DIM || w * h > MAX_IMAGE_PIXELS) {
    warn("pdf.image", `图像尺寸过大（${w}×${h}），已跳过`);
    return null;
  }
  if (state.totalPixels + w * h > MAX_TOTAL_PIXELS) {
    warn("pdf.image", "文档内图像总量超过预览上限，后续图像已跳过");
    return null;
  }
  state.totalPixels += w * h;

  const dec = doc.decodeStream(stream);
  if (!dec) {
    warn("pdf.image", "图像流解码失败（不支持的压缩方式或数据损坏），已跳过");
    return null;
  }
  if (dec.imageCodec === "jpeg") {
    const smaskRaw = doc.resolve(dict.map.get("SMask"));
    let smask: Uint8Array | undefined;
    if (isStream(smaskRaw)) {
      const m = decodeSoftMask(doc, smaskRaw, w, h);
      if (m) smask = m;
    }
    const asset: PdfImageAsset = { kind: "jpeg", data: dec.data, width: w, height: h };
    if (smask) asset.smask = smask;
    return register(asset);
  }
  if (dec.imageCodec) {
    const label =
      dec.imageCodec === "jpx" ? "JPEG 2000" : dec.imageCodec === "ccitt" ? "CCITT 传真" : "JBIG2";
    warn("pdf.image", `图像使用了暂不支持的编码（${label}），已跳过`);
    return null;
  }
  const rgba = decodeRawImage(doc, stream, w, h, warn);
  if (!rgba) {
    warn("pdf.image", "图像数据解码失败，已跳过");
    return null;
  }
  return register({ kind: "raw", width: w, height: h, rgba });
}
