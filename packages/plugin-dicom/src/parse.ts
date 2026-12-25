/**
 * DICOM 医疗数位影像解析：读取标签元数据，并解码像素数据为可渲染模型。
 * 支持未压缩（Explicit/Implicit VR Little Endian、Explicit VR Big Endian、Deflated）、
 * RLE Lossless 与封装 JPEG Baseline 8-bit；其余压缩传输语法解析元数据并告警降级。
 * 纯数据处理，不触碰 DOM。
 */
import { inflateSync, unzlibSync } from "fflate";
import { OpenLoomFileViewerError, type DetectHint, type ParseContext } from "@open-loom.com/fileviewer-core";
import type { DicomDoc, DicomPixelSource, DicomTag } from "./model";

const EXTENSIONS = ["dcm", "dicom"];
export const PLUGIN_FORMATS: readonly string[] = EXTENSIONS;

const MAX_FRAMES = 256;
const MAX_DIM = 16384;
const MAX_PIXELS = 4096 * 4096;
const MAX_PIXEL_BYTES = 256 * 1024 * 1024;
const MAX_TAGS = 300;
const MAX_RAW_TAGS = 500;

const TS_IMPLICIT_LE = "1.2.840.10008.1.2";
const TS_EXPLICIT_LE = "1.2.840.10008.1.2.1";
const TS_EXPLICIT_BE = "1.2.840.10008.1.2.2";
const TS_DEFLATED = "1.2.840.10008.1.2.1.99";
const TS_RLE = "1.2.840.10008.1.2.5";
const TS_JPEG_BASELINE = "1.2.840.10008.1.2.4.50";

const TS_NAMES: Record<string, string> = {
  [TS_IMPLICIT_LE]: "Implicit VR Little Endian",
  [TS_EXPLICIT_LE]: "Explicit VR Little Endian",
  [TS_EXPLICIT_BE]: "Explicit VR Big Endian",
  [TS_DEFLATED]: "Deflated Explicit VR Little Endian",
  [TS_RLE]: "RLE Lossless",
  [TS_JPEG_BASELINE]: "JPEG Baseline (Process 1)",
  "1.2.840.10008.1.2.4.51": "JPEG Extended (Process 2 & 4)",
  "1.2.840.10008.1.2.4.57": "JPEG Lossless (Process 14)",
  "1.2.840.10008.1.2.4.70": "JPEG Lossless (Process 14, SV1)",
  "1.2.840.10008.1.2.4.80": "JPEG-LS Lossless",
  "1.2.840.10008.1.2.4.81": "JPEG-LS Lossy",
  "1.2.840.10008.1.2.4.90": "JPEG 2000 Lossless",
  "1.2.840.10008.1.2.4.91": "JPEG 2000 Lossy",
  "1.2.840.10008.1.2.4.100": "MPEG2 Main Profile",
  "1.2.840.10008.1.2.4.201": "High-Throughput JPEG 2000 Lossless",
  "1.2.840.10008.1.2.4.203": "High-Throughput JPEG 2000 Lossy"
};

const LONG_VRS: Record<string, boolean> = {
  OB: true,
  OD: true,
  OF: true,
  OL: true,
  OW: true,
  SQ: true,
  UC: true,
  UN: true,
  UR: true,
  UT: true
};

const BINARY_VRS: Record<string, boolean> = {
  OB: true,
  OD: true,
  OF: true,
  OL: true,
  OW: true,
  SQ: true,
  UN: true
};

interface TagDef {
  vr: string;
  name: string;
}

/** 常用标签字典（键为 "GGGG,EEEE"）：决定中文/英文名称，并在隐式 VR 时提供默认 VR */
const TAG_DICT: Record<string, TagDef> = {
  "0002,0000": { vr: "UL", name: "文件元信息组长度" },
  "0002,0001": { vr: "OB", name: "文件元信息版本" },
  "0002,0002": { vr: "UI", name: "媒体存储 SOP 类 UID" },
  "0002,0003": { vr: "UI", name: "媒体存储 SOP 实例 UID" },
  "0002,0010": { vr: "UI", name: "传输语法 UID" },
  "0002,0012": { vr: "UI", name: "实现类 UID" },
  "0002,0013": { vr: "SH", name: "实现版本名称" },
  "0008,0005": { vr: "CS", name: "特定字符集" },
  "0008,0008": { vr: "CS", name: "图像类型" },
  "0008,0016": { vr: "UI", name: "SOP 类 UID" },
  "0008,0018": { vr: "UI", name: "SOP 实例 UID" },
  "0008,0020": { vr: "DA", name: "检查日期" },
  "0008,0030": { vr: "TM", name: "检查时间" },
  "0008,0050": { vr: "SH", name: "准入号" },
  "0008,0060": { vr: "CS", name: "模态" },
  "0008,0070": { vr: "LO", name: "制造商" },
  "0008,0080": { vr: "LO", name: "机构名称" },
  "0008,0090": { vr: "PN", name: "转诊医师" },
  "0008,1030": { vr: "LO", name: "检查描述" },
  "0008,103E": { vr: "LO", name: "序列描述" },
  "0010,0010": { vr: "PN", name: "患者姓名" },
  "0010,0020": { vr: "LO", name: "患者 ID" },
  "0010,0030": { vr: "DA", name: "出生日期" },
  "0010,0040": { vr: "CS", name: "性别" },
  "0010,1010": { vr: "AS", name: "年龄" },
  "0018,0015": { vr: "CS", name: "身体部位" },
  "0018,0050": { vr: "DS", name: "层厚" },
  "0018,0060": { vr: "DS", name: "KVP" },
  "0018,1030": { vr: "LO", name: "检查协议" },
  "0020,000D": { vr: "UI", name: "检查实例 UID" },
  "0020,000E": { vr: "UI", name: "序列实例 UID" },
  "0020,0010": { vr: "SH", name: "检查号" },
  "0020,0011": { vr: "IS", name: "序列号" },
  "0020,0013": { vr: "IS", name: "实例号" },
  "0020,0032": { vr: "DS", name: "图像位置" },
  "0020,0037": { vr: "DS", name: "图像方向" },
  "0020,0052": { vr: "UI", name: "坐标系 UID" },
  "0028,0002": { vr: "US", name: "每像素采样数" },
  "0028,0004": { vr: "CS", name: "光度解释" },
  "0028,0006": { vr: "US", name: "平面配置" },
  "0028,0008": { vr: "IS", name: "帧数" },
  "0028,0010": { vr: "US", name: "行数" },
  "0028,0011": { vr: "US", name: "列数" },
  "0028,0030": { vr: "DS", name: "像素间距" },
  "0028,0100": { vr: "US", name: "位分配" },
  "0028,0101": { vr: "US", name: "存储位" },
  "0028,0102": { vr: "US", name: "最高位" },
  "0028,0103": { vr: "US", name: "像素表示" },
  "0028,1050": { vr: "DS", name: "窗位" },
  "0028,1051": { vr: "DS", name: "窗宽" },
  "0028,1052": { vr: "DS", name: "重缩放截距" },
  "0028,1053": { vr: "DS", name: "重缩放斜率" },
  "0028,1054": { vr: "LO", name: "重缩放类型" },
  "0028,1055": { vr: "LO", name: "窗值说明" },
  "0028,0301": { vr: "CS", name: "内嵌注释" },
  "7FE0,0010": { vr: "OW", name: "像素数据" }
};

function corrupt(message: string): OpenLoomFileViewerError {
  return new OpenLoomFileViewerError("CORRUPT", message);
}

function hex4(n: number): string {
  return ("000" + (n & 0xffff).toString(16).toUpperCase()).slice(-4);
}

function hexTag(group: number, element: number): string {
  return hex4(group) + "," + hex4(element);
}

function hasDicomMagic(data: Uint8Array): boolean {
  return (
    data.length >= 132 &&
    data[128] === 0x44 &&
    data[129] === 0x49 &&
    data[130] === 0x43 &&
    data[131] === 0x4d
  );
}

/**
 * 识别 DICOM：128 字节前导码后紧跟 "DICM" 魔数返回 100；扩展名兜底返回 1；否则 0。
 * 容错：任何异常都返回 0，不向上抛出。
 */
export function detectDicom(buf: ArrayBuffer | Uint8Array, hint?: DetectHint): number {
  try {
    const data = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    if (hasDicomMagic(data)) return 100;
    const ext = (hint?.ext ?? "").toLowerCase();
    if (EXTENSIONS.indexOf(ext) >= 0) return 1;
    return 0;
  } catch {
    return 0;
  }
}

function decoderName(charset: string): string {
  const up = charset.toUpperCase();
  if (up.indexOf("UTF-8") >= 0 || up.indexOf("ISO_IR 192") >= 0) return "utf-8";
  if (up.indexOf("GB18030") >= 0 || up.indexOf("GBK") >= 0 || up.indexOf("GB2312") >= 0) return "gb18030";
  if (up.indexOf("ISO_IR 100") >= 0 || up.indexOf("ISO 8859-1") >= 0) return "iso-8859-1";
  if (up.indexOf("ISO_IR 13") >= 0) return "shift_jis";
  return "utf-8";
}

function decodeStr(bytes: Uint8Array, charset: string): string {
  try {
    return new TextDecoder(decoderName(charset)).decode(bytes);
  } catch {
    try {
      return new TextDecoder("utf-8").decode(bytes);
    } catch {
      return "";
    }
  }
}

/** 按 VR 将元素值格式化为显示字符串（数值型按字节序读取，二进制型输出占位） */
function formatValue(vr: string, bytes: Uint8Array, charset: string, bigEndian: boolean): string {
  if (BINARY_VRS[vr]) return `（二进制 ${bytes.length} 字节）`;
  const le = !bigEndian;
  if (vr === "US" || vr === "SS" || vr === "UL" || vr === "SL" || vr === "FL" || vr === "FD") {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const size = vr === "US" || vr === "SS" ? 2 : vr === "FD" ? 8 : 4;
    const out: string[] = [];
    for (let off = 0; off + size <= bytes.length; off += size) {
      if (vr === "US") out.push(String(dv.getUint16(off, le)));
      else if (vr === "SS") out.push(String(dv.getInt16(off, le)));
      else if (vr === "UL") out.push(String(dv.getUint32(off, le)));
      else if (vr === "SL") out.push(String(dv.getInt32(off, le)));
      else if (vr === "FL") {
        const f = dv.getFloat32(off, le);
        out.push(String(Math.round(f * 1e6) / 1e6));
      } else out.push(String(dv.getFloat64(off, le)));
    }
    return out.join("\\");
  }
  if (vr === "AT") {
    const out: string[] = [];
    for (let off = 0; off + 4 <= bytes.length; off += 4) {
      const g = bigEndian ? (bytes[off] << 8) | bytes[off + 1] : bytes[off] | (bytes[off + 1] << 8);
      const e = bigEndian ? (bytes[off + 2] << 8) | bytes[off + 3] : bytes[off + 2] | (bytes[off + 3] << 8);
      out.push(hexTag(g, e));
    }
    return out.join("\\");
  }
  let end = bytes.length;
  while (end > 0 && (bytes[end - 1] === 0 || bytes[end - 1] === 0x20)) end--;
  return decodeStr(bytes.subarray(0, end), charset).trim();
}

interface ElemHeader {
  group: number;
  element: number;
  vr: string;
  length: number;
  valuePos: number;
  undefinedLength: boolean;
}

/** 读取元素头；数据不足返回 null */
function readHeader(
  dv: DataView,
  data: Uint8Array,
  pos: number,
  explicit: boolean,
  bigEndian: boolean
): ElemHeader | null {
  if (pos + 8 > data.length) return null;
  const le = !bigEndian;
  const group = dv.getUint16(pos, le);
  const element = dv.getUint16(pos + 2, le);
  if (explicit) {
    const vr = String.fromCharCode(data[pos + 4], data[pos + 5]);
    if (vr.charCodeAt(0) >= 65 && vr.charCodeAt(0) <= 90 && vr.charCodeAt(1) >= 65 && vr.charCodeAt(1) <= 90) {
      if (LONG_VRS[vr]) {
        if (pos + 12 > data.length) return null;
        const length = dv.getUint32(pos + 8, le);
        return { group, element, vr, length, valuePos: pos + 12, undefinedLength: length === 0xffffffff };
      }
      const length = dv.getUint16(pos + 6, le);
      return { group, element, vr, length, valuePos: pos + 8, undefinedLength: false };
    }
  }
  const length = dv.getUint32(pos + 4, le);
  const key = hexTag(group, element);
  const vr = TAG_DICT[key]?.vr ?? "UN";
  return { group, element, vr, length, valuePos: pos + 8, undefinedLength: length === 0xffffffff };
}

/**
 * 跳过未定义长度的序列或 item 内容，返回终止定界符之后的偏移。
 * stopElement 为 0xE0DD 表示序列（内部按 item 遍历），0xE00D 表示未定义长度 item（内部按元素遍历）；
 * 两者必须区分，否则未定义长度 item 会吞掉序列定界符，使外层序列跳过落到后续数据上。
 */
function skipUndefinedSequence(
  dv: DataView,
  data: Uint8Array,
  pos: number,
  explicit: boolean,
  bigEndian: boolean,
  stopElement = 0xe0dd
): number {
  let cur = pos;
  const le = !bigEndian;
  while (cur + 8 <= data.length) {
    const g = dv.getUint16(cur, le);
    const e = dv.getUint16(cur + 2, le);
    if (g === 0xfffe && e === stopElement) return cur + 8;
    if (stopElement === 0xe0dd && g === 0xfffe && e === 0xe000) {
      const len = dv.getUint32(cur + 4, le);
      if (len === 0xffffffff) {
        cur = skipUndefinedSequence(dv, data, cur + 8, explicit, bigEndian, 0xe00d);
      } else {
        cur = cur + 8 + len;
      }
      continue;
    }
    const hdr = readHeader(dv, data, cur, explicit, bigEndian);
    if (!hdr) break;
    if (hdr.undefinedLength) {
      cur = skipUndefinedSequence(dv, data, hdr.valuePos, explicit, bigEndian);
    } else {
      cur = hdr.valuePos + hdr.length;
    }
    if (cur <= pos) break;
  }
  return data.length;
}

interface Encapsulated {
  /** Basic Offset Table 中的帧偏移（相对第一个片段 item 起始） */
  bot: number[];
  fragments: Uint8Array[];
  /** 每个片段 item 相对第一个片段 item 起始的字节偏移 */
  starts: number[];
  nextPos: number;
}

/** 读取封装像素数据（未定义长度）直到 SequenceDelimitationItem */
function readEncapsulated(dv: DataView, data: Uint8Array, pos: number): Encapsulated {
  const bot: number[] = [];
  const fragments: Uint8Array[] = [];
  const starts: number[] = [];
  let cur = pos;
  let first = true;
  let rel = 0;
  while (cur + 8 <= data.length) {
    const g = dv.getUint16(cur, true);
    const e = dv.getUint16(cur + 2, true);
    const len = dv.getUint32(cur + 4, true);
    if (g === 0xfffe && e === 0xe0dd) return { bot, fragments, starts, nextPos: cur + 8 };
    if (g !== 0xfffe || e !== 0xe000 || len === 0xffffffff) break;
    const start = cur + 8;
    const end = Math.min(data.length, start + len);
    if (first) {
      first = false;
      for (let i = 0; i + 3 < len; i += 4) bot.push(dv.getUint32(start + i, true));
      rel = 0;
    } else {
      fragments.push(data.subarray(start, end));
      starts.push(rel);
      rel += 8 + len;
    }
    cur = start + len;
  }
  return { bot, fragments, starts, nextPos: Math.min(data.length, cur) };
}

function concatFragments(fragments: Uint8Array[], from: number, to: number): Uint8Array {
  let total = 0;
  for (let i = from; i < to; i++) total += fragments[i].length;
  const out = new Uint8Array(total);
  let off = 0;
  for (let i = from; i < to; i++) {
    out.set(fragments[i], off);
    off += fragments[i].length;
  }
  return out;
}

/** 将封装片段组织为每帧字节流；无法对齐时返回 null */
function splitEncapsulatedFrames(enc: Encapsulated, totalFrames: number): Uint8Array[] | null {
  const { bot, fragments, starts } = enc;
  if (fragments.length === 0) return null;
  if (bot.length === totalFrames && totalFrames > 1) {
    const idxs: number[] = [];
    for (let i = 0; i < bot.length; i++) {
      let found = -1;
      for (let j = 0; j < starts.length; j++) {
        if (starts[j] === bot[i]) {
          found = j;
          break;
        }
      }
      if (found < 0) {
        idxs.length = 0;
        break;
      }
      idxs.push(found);
    }
    if (idxs.length === totalFrames && idxs[0] === 0) {
      const out: Uint8Array[] = [];
      for (let f = 0; f < idxs.length; f++) {
        const to = f + 1 < idxs.length ? idxs[f + 1] : fragments.length;
        out.push(concatFragments(fragments, idxs[f], to));
      }
      return out;
    }
  }
  if (fragments.length === totalFrames) return fragments.slice();
  if (totalFrames === 1 || fragments.length === 1) return [concatFragments(fragments, 0, fragments.length)];
  if (fragments.length > totalFrames && fragments.length % totalFrames === 0) {
    const per = fragments.length / totalFrames;
    const out: Uint8Array[] = [];
    for (let f = 0; f < totalFrames; f++) out.push(concatFragments(fragments, f * per, (f + 1) * per));
    return out;
  }
  return null;
}

/** PackBits 解压：返回写入 out 的字节数 */
function packBits(src: Uint8Array, offset: number, end: number, out: Uint8Array): number {
  let p = offset;
  let o = 0;
  while (p < end && o < out.length) {
    const n = src[p++];
    if (n < 128) {
      const count = n + 1;
      for (let i = 0; i < count && p < end && o < out.length; i++) out[o++] = src[p++];
    } else if (n > 128) {
      const count = 257 - n;
      if (p >= end) break;
      const v = src[p++];
      for (let i = 0; i < count && o < out.length; i++) out[o++] = v;
    }
  }
  return o;
}

/** 解码单帧 RLE Lossless 数据为交错小端原始样点 */
function decodeRleFrame(
  compressed: Uint8Array,
  npix: number,
  samples: number,
  bps: 1 | 2
): Uint8Array | null {
  if (compressed.length < 64) return null;
  const dv = new DataView(compressed.buffer, compressed.byteOffset, compressed.byteLength);
  const numSegments = dv.getUint32(0, true);
  const expected = samples * bps;
  if (numSegments < expected || numSegments > 15) return null;
  const segs: Uint8Array[] = [];
  for (let s = 0; s < numSegments; s++) {
    const off = dv.getUint32(4 + s * 4, true);
    const end = s + 1 < numSegments ? dv.getUint32(4 + (s + 1) * 4, true) : compressed.length;
    if (off < 64 || off > end || end > compressed.length) return null;
    const plane = new Uint8Array(npix);
    if (packBits(compressed, off, end, plane) < npix) return null;
    segs.push(plane);
  }
  const out = new Uint8Array(npix * samples * bps);
  for (let i = 0; i < npix; i++) {
    for (let s = 0; s < samples; s++) {
      const dst = (i * samples + s) * bps;
      if (bps === 1) {
        out[dst] = segs[s][i];
      } else {
        out[dst] = segs[s * 2 + 1][i];
        out[dst + 1] = segs[s * 2][i];
      }
    }
  }
  return out;
}

/** 未压缩像素转换：统一为按帧交错、小端字节序 */
function decodeUncompressed(
  src: Uint8Array,
  bigEndian: boolean,
  width: number,
  height: number,
  samples: number,
  bps: 1 | 2,
  planar: boolean,
  frames: number
): Uint8Array {
  const framePixels = width * height;
  const frameBytes = framePixels * samples * bps;
  const out = new Uint8Array(frames * frameBytes);
  for (let f = 0; f < frames; f++) {
    const base = f * frameBytes;
    if (planar && samples > 1) {
      const planeBytes = framePixels * bps;
      for (let s = 0; s < samples; s++) {
        for (let i = 0; i < framePixels; i++) {
          const dst = base + (i * samples + s) * bps;
          const srcOff = base + s * planeBytes + i * bps;
          if (bps === 2) {
            out[dst] = src[srcOff + (bigEndian ? 1 : 0)];
            out[dst + 1] = src[srcOff + (bigEndian ? 0 : 1)];
          } else {
            out[dst] = src[srcOff];
          }
        }
      }
    } else if (bigEndian && bps === 2) {
      for (let i = 0; i < frameBytes; i += 2) {
        out[base + i] = src[base + i + 1];
        out[base + i + 1] = src[base + i];
      }
    } else {
      out.set(src.subarray(base, base + frameBytes), base);
    }
  }
  return out;
}

interface RawTag {
  key: string;
  vr: string;
  bigEndian: boolean;
  /** 文本类标签保留原始字节，待确定字符集后统一解码 */
  bytes?: Uint8Array;
  /** 已确定显示文本（二进制占位等） */
  text?: string;
}

function pushRawTag(
  list: RawTag[],
  key: string,
  vr: string,
  bigEndian: boolean,
  payload: { bytes?: Uint8Array; text?: string }
): void {
  if (!payload.text && payload.bytes && !BINARY_VRS[vr] && payload.bytes.length > 65536) {
    payload = { text: `（文本过长 ${payload.bytes.length} 字节）` };
  }
  if (list.length < MAX_RAW_TAGS) {
    const tag: RawTag = { key, vr, bigEndian };
    if (payload.text !== undefined) tag.text = payload.text;
    if (payload.bytes !== undefined) tag.bytes = payload.bytes;
    list.push(tag);
  }
}

function intOf(values: Map<string, string>, key: string, fallback: number): number {
  const raw = values.get(key);
  if (raw === undefined) return fallback;
  const n = parseInt(raw.split("\\")[0].trim(), 10);
  return Number.isFinite(n) ? n : fallback;
}

function floatOf(values: Map<string, string>, key: string, fallback: number): number {
  const raw = values.get(key);
  if (raw === undefined) return fallback;
  const n = parseFloat(raw.split("\\")[0].trim());
  return Number.isFinite(n) ? n : fallback;
}

function optionalFloatOf(values: Map<string, string>, key: string): number | undefined {
  const raw = values.get(key);
  if (raw === undefined) return undefined;
  const n = parseFloat(raw.split("\\")[0].trim());
  return Number.isFinite(n) ? n : undefined;
}

/** 解析 DICOM 字节为统一模型（Worker 可执行） */
export function parseDicom(buf: ArrayBuffer | Uint8Array, ctx: ParseContext): DicomDoc {
  const data = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (!hasDicomMagic(data)) throw corrupt("不是有效的 DICOM 文件（缺少 DICM 标识）");
  ctx.throwIfAborted();
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);

  const tagsRaw: RawTag[] = [];
  let transferSyntax = TS_EXPLICIT_LE;

  // —— 文件元信息（group 0002）：始终 Explicit VR Little Endian ——
  let pos = 132;
  while (pos + 8 <= data.length) {
    const hdr = readHeader(dv, data, pos, true, false);
    if (!hdr || hdr.group !== 0x0002 || hdr.undefinedLength) break;
    const end = hdr.valuePos + hdr.length;
    if (end > data.length) break;
    const bytes = data.subarray(hdr.valuePos, end);
    pos = end;
    const key = hexTag(hdr.group, hdr.element);
    if (key === "0002,0010") {
      const uid = formatValue(hdr.vr, bytes, "", false).trim();
      if (uid) transferSyntax = uid;
      pushRawTag(tagsRaw, key, hdr.vr, false, { bytes });
    } else {
      pushRawTag(tagsRaw, key, hdr.vr, false, { bytes });
    }
  }
  ctx.progress(0.15, "读取 DICOM 元信息");

  // —— 数据集：Deflated 时先解压 ——
  let dataset = data;
  let basePos = pos;
  if (transferSyntax === TS_DEFLATED) {
    try {
      dataset = unzlibSync(data.subarray(pos));
    } catch {
      try {
        dataset = inflateSync(data.subarray(pos));
      } catch {
        throw corrupt("DICOM 数据集解压失败");
      }
    }
    basePos = 0;
  }
  const explicit = transferSyntax !== TS_IMPLICIT_LE;
  const bigEndian = transferSyntax === TS_EXPLICIT_BE;
  const dv2 = new DataView(dataset.buffer, dataset.byteOffset, dataset.byteLength);

  let pixelData: Uint8Array | null = null;
  let encapsulated: Encapsulated | null = null;
  let truncated = false;
  let cur = basePos;
  while (cur + 8 <= dataset.length) {
    ctx.throwIfAborted();
    const hdr = readHeader(dv2, dataset, cur, explicit, bigEndian);
    if (!hdr) break;
    if (hdr.group === 0xfffe) {
      if (hdr.undefinedLength) break;
      cur = hdr.valuePos + hdr.length;
      continue;
    }
    const key = hexTag(hdr.group, hdr.element);
    if (hdr.undefinedLength) {
      if (hdr.group === 0x7fe0 && hdr.element === 0x0010) {
        const enc = readEncapsulated(dv2, dataset, hdr.valuePos);
        encapsulated = enc;
        cur = enc.nextPos;
        pushRawTag(tagsRaw, key, hdr.vr, bigEndian, {
          text: `（封装像素数据，${enc.fragments.length} 个片段）`
        });
        continue;
      }
      cur = skipUndefinedSequence(dv2, dataset, hdr.valuePos, explicit, bigEndian);
      pushRawTag(tagsRaw, key, hdr.vr, bigEndian, { text: "（序列，已跳过）" });
      continue;
    }
    const end = hdr.valuePos + hdr.length;
    if (end > dataset.length) {
      truncated = true;
      if (key === "7FE0,0010") pixelData = dataset.subarray(hdr.valuePos, dataset.length);
      pushRawTag(tagsRaw, key, hdr.vr, bigEndian, { text: "（数据越界，已截断）" });
      break;
    }
    const bytes = dataset.subarray(hdr.valuePos, end);
    cur = end;
    if (key === "7FE0,0010") {
      pixelData = bytes;
      pushRawTag(tagsRaw, key, hdr.vr, bigEndian, { text: `（像素数据 ${bytes.length} 字节）` });
      continue;
    }
    pushRawTag(tagsRaw, key, hdr.vr, bigEndian, { bytes });
  }
  ctx.progress(0.55, "解析 DICOM 标签");

  // —— 字符集确定后统一格式化标签 ——
  let charset = "";
  for (let i = 0; i < tagsRaw.length; i++) {
    const rt = tagsRaw[i];
    if (rt.key === "0008,0005" && rt.bytes) {
      charset = formatValue(rt.vr, rt.bytes, "", rt.bigEndian);
      break;
    }
  }
  const tags: DicomTag[] = [];
  const values = new Map<string, string>();
  let tagsTruncated = false;
  for (let i = 0; i < tagsRaw.length; i++) {
    if (tags.length >= MAX_TAGS) {
      tagsTruncated = true;
      break;
    }
    const rt = tagsRaw[i];
    const value =
      rt.text !== undefined
        ? rt.text
        : formatValue(rt.vr, rt.bytes ?? new Uint8Array(0), charset, rt.bigEndian);
    values.set(rt.key, value);
    const def = TAG_DICT[rt.key];
    tags.push({ tag: rt.key, name: def ? def.name : "", vr: rt.vr, value });
  }
  if (tagsTruncated) ctx.warn("dicom.limit", `DICOM 元数据标签超过 ${MAX_TAGS} 条，已截断显示`);
  if (truncated) ctx.warn("dicom.corrupt", "DICOM 数据元素长度越界，已截断解析");

  // —— 结构化字段 ——
  const width = intOf(values, "0028,0011", 0);
  const height = intOf(values, "0028,0010", 0);
  const samples = Math.max(1, Math.min(4, intOf(values, "0028,0002", 1)));
  const bitsAllocated = intOf(values, "0028,0100", 16);
  const bitsStoredRaw = intOf(values, "0028,0101", bitsAllocated);
  const bitsStored = Math.max(1, Math.min(bitsAllocated, bitsStoredRaw));
  const pixelRepresentation: 0 | 1 = intOf(values, "0028,0103", 0) === 1 ? 1 : 0;
  const planar = intOf(values, "0028,0006", 0) === 1;
  const totalFrames = Math.max(1, intOf(values, "0028,0008", 1));
  const photometric = (values.get("0028,0004") ?? "").trim().toUpperCase() || "MONOCHROME2";
  const rescaleIntercept = floatOf(values, "0028,1052", 0);
  const slopeRaw = floatOf(values, "0028,1053", 1);
  const rescaleSlope = slopeRaw === 0 ? 1 : slopeRaw;
  const pixelSpacing = (values.get("0028,0030") ?? "").trim() || undefined;
  const tagWc = optionalFloatOf(values, "0028,1050");
  const tagWw = optionalFloatOf(values, "0028,1051");
  const windowCenter = tagWc !== undefined && tagWw !== undefined && tagWw > 0 ? tagWc : undefined;
  const windowWidth = tagWc !== undefined && tagWw !== undefined && tagWw > 0 ? tagWw : undefined;

  // —— 像素解码 ——
  let source: DicomPixelSource | null = null;
  const bitsOk = bitsAllocated === 8 || bitsAllocated === 16;
  const bps: 1 | 2 = bitsAllocated === 8 ? 1 : 2;
  const frameBytes = width * height * samples * bps;
  const supportedSyntax =
    transferSyntax === TS_RLE ||
    transferSyntax === TS_JPEG_BASELINE ||
    transferSyntax === TS_EXPLICIT_LE ||
    transferSyntax === TS_IMPLICIT_LE ||
    transferSyntax === TS_EXPLICIT_BE ||
    transferSyntax === TS_DEFLATED;

  if (!supportedSyntax) {
    ctx.warn(
      "dicom.transfer",
      `暂不支持该传输语法（${TS_NAMES[transferSyntax] ?? transferSyntax}），仅显示元数据`
    );
  } else if (!pixelData && !encapsulated) {
    ctx.warn("dicom.pixel", "DICOM 文件不含像素数据，仅显示元数据");
  } else if (width <= 0 || height <= 0) {
    ctx.warn("dicom.pixel", "DICOM 文件缺少图像尺寸信息，无法还原像素");
  } else if (width > MAX_DIM || height > MAX_DIM || width * height > MAX_PIXELS) {
    ctx.warn("dicom.limit", "DICOM 图像尺寸超出上限，仅显示元数据");
  } else if (!bitsOk && transferSyntax !== TS_JPEG_BASELINE) {
    ctx.warn("dicom.pixel", `暂不支持 ${bitsAllocated} 位像素，仅显示元数据`);
  } else if (transferSyntax === TS_RLE) {
    if (!encapsulated) {
      ctx.warn("dicom.pixel", "RLE 像素数据缺少封装片段，已跳过像素渲染");
    } else {
      const chunks = splitEncapsulatedFrames(encapsulated, totalFrames);
      if (!chunks) {
        ctx.warn("dicom.pixel", "无法从封装片段还原帧结构，已跳过像素渲染");
      } else {
        const keep = Math.min(totalFrames, MAX_FRAMES, chunks.length);
        if (totalFrames > MAX_FRAMES) {
          ctx.warn("dicom.limit", `DICOM 帧数超过 ${MAX_FRAMES}，仅显示前 ${MAX_FRAMES} 帧`);
        }
        if (keep * frameBytes > MAX_PIXEL_BYTES) {
          ctx.warn("dicom.limit", "DICOM 像素数据体积超出上限，仅显示元数据");
        } else {
          const out = new Uint8Array(keep * frameBytes);
          let ok = true;
          for (let f = 0; f < keep; f++) {
            ctx.throwIfAborted();
            const decoded = decodeRleFrame(chunks[f], width * height, samples, bps);
            if (!decoded || decoded.length !== frameBytes) {
              ok = false;
              break;
            }
            out.set(decoded, f * frameBytes);
          }
          if (ok) source = { kind: "raw", data: out, bytesPerSample: bps };
          else ctx.warn("dicom.pixel", "RLE 像素解码失败，仅显示元数据");
        }
      }
    }
  } else if (transferSyntax === TS_JPEG_BASELINE) {
    if (!encapsulated) {
      ctx.warn("dicom.pixel", "JPEG 像素数据缺少封装片段，已跳过像素渲染");
    } else {
      const chunks = splitEncapsulatedFrames(encapsulated, totalFrames);
      if (!chunks) {
        ctx.warn("dicom.pixel", "无法从封装片段还原帧结构，已跳过像素渲染");
      } else {
        const keep = Math.min(totalFrames, MAX_FRAMES, chunks.length);
        if (totalFrames > MAX_FRAMES) {
          ctx.warn("dicom.limit", `DICOM 帧数超过 ${MAX_FRAMES}，仅显示前 ${MAX_FRAMES} 帧`);
        }
        source = { kind: "jpeg", frames: chunks.slice(0, keep) };
      }
    }
  } else if (!pixelData) {
    ctx.warn("dicom.pixel", "DICOM 文件不含像素数据，仅显示元数据");
  } else {
    const available = width * height > 0 ? Math.floor(pixelData.length / frameBytes) : 0;
    if (available < 1) {
      ctx.warn("dicom.pixel", "像素数据长度不足以构成一帧，已跳过像素渲染");
    } else {
      const effectiveFrames = Math.min(totalFrames, available);
      if (effectiveFrames < totalFrames) {
        ctx.warn("dicom.pixel", `像素数据仅够 ${effectiveFrames} 帧（声明 ${totalFrames} 帧）`);
      }
      const keep = Math.min(effectiveFrames, MAX_FRAMES);
      if (effectiveFrames > MAX_FRAMES) {
        ctx.warn("dicom.limit", `DICOM 帧数超过 ${MAX_FRAMES}，仅显示前 ${MAX_FRAMES} 帧`);
      }
      if (keep * frameBytes > MAX_PIXEL_BYTES) {
        ctx.warn("dicom.limit", "DICOM 像素数据体积超出上限，仅显示元数据");
      } else {
        const out = decodeUncompressed(
          pixelData,
          bigEndian,
          width,
          height,
          samples,
          bps,
          planar,
          keep
        );
        source = { kind: "raw", data: out, bytesPerSample: bps };
      }
    }
  }
  ctx.progress(0.9, "像素解码完成");

  let frames = 0;
  if (source) {
    if (source.kind === "jpeg") {
      frames = source.frames.length;
    } else {
      const perFrame = width * height * samples * source.bytesPerSample;
      frames = perFrame > 0 ? Math.floor(source.data.length / perFrame) : 0;
    }
  }

  return {
    format: "dicom",
    width,
    height,
    frames,
    totalFrames,
    samplesPerPixel: samples,
    photometric,
    bitsAllocated,
    bitsStored,
    pixelRepresentation,
    transferSyntax,
    transferSyntaxName: TS_NAMES[transferSyntax] ?? transferSyntax,
    windowCenter,
    windowWidth,
    rescaleIntercept,
    rescaleSlope,
    pixelSpacing,
    source,
    tags
  };
}
