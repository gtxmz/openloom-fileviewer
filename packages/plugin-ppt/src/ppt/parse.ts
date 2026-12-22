import { OpenLoomFileViewerError, sniffImageMime, type CfbReader, type ParseContext } from "@open-loom.com/fileviewer-core";
import type {
  SlideAsset,
  SlideDeckDoc,
  SlideElement,
  SlideImage,
  SlidePage,
  SlideShape,
  SlideTextBody,
  SlideTransform
} from "../model";
import { childRecords, i32, u16, u32, readRec, type Rec } from "./records";
import {
  RT_COLOR_SCHEME,
  RT_FONT_COLLECTION,
  RT_OUTLINE_TEXT_REF,
  RT_STYLE_TEXT_PROP,
  RT_TEXT_BYTES,
  RT_TEXT_CHARS,
  RT_TEXT_HEADER,
  RT_TEXT_RULER,
  RT_TX_MASTER_STYLE,
  buildTextBody,
  parseColorScheme,
  parseFontEntities,
  parseMasterStyle,
  parseStyleTextProp,
  parseTextRuler,
  type PptDocStyles,
  type PptOutlineText,
  type PptStyleSheet,
  type PptTextStyleInput
} from "./style";
import {
  OPID,
  parseFopt,
  parseFoptFull,
  readShapeStyle,
  readTextboxProps,
  resolvePresetShape,
  type PptFopt
} from "./shapes";

/* ───────────────────────── 记录类型常量 ───────────────────────── */

const RT_DOCUMENT = 1000;
const RT_DOCUMENT_ATOM = 1001;
const RT_SLIDE = 1006;
const RT_SLIDE_PERSIST_ATOM = 1011;
/** SSSlideInfoAtom：位于 Slide 容器内，effectTransitionFlags 的 bit2 表示隐藏页 */
const RT_SS_SLIDE_INFO_ATOM = 1017;
const SLIDE_INFO_HIDDEN_BIT = 1 << 2;
const RT_PPDRAWING = 1036;
const RT_SLIDE_LIST_WITH_TEXT = 4080;
const RT_PERSIST_DIR = 6001;
const RT_FSPGR = 0xf009;

const ES_SPGR = 0xf003;
const ES_SP = 0xf004;
const ES_FSP = 0xf00a;
const ES_FOPT = 0xf00b;
const ES_CLIENT_TEXTBOX = 0xf00d;
const ES_CLIENT_ANCHOR = 0xf010;
const ES_BSTORE_CONTAINER = 0xf001;
const ES_BSE = 0xf007;

/* ───────────────────────── BLIP（图片） ───────────────────────── */

/**
 * MS-ODRAW OfficeArtBlip 类型码：
 * 0xF01A = EMF、0xF01B = WMF、0xF01C = PICT、0xF01D = JPEG、0xF01E = PNG、0xF01F = DIB、
 * 0xF029 = TIFF、0xF02A = JPEG(CMYK)；0xF018 / 0xF019 为保留位（无有效负载，按未知处理）。
 */
const BLIP_EMF = 0xf01a;
const BLIP_WMF = 0xf01b;
const BLIP_PICT = 0xf01c;
const BLIP_JPEG = 0xf01d;
const BLIP_PNG = 0xf01e;
const BLIP_DIB = 0xf01f;
const BLIP_TIFF = 0xf029;
const BLIP_JPEG_CMYK = 0xf02a;
const BLIP_TYPES = new Set([0xf018, 0xf019, BLIP_EMF, BLIP_WMF, BLIP_PICT, BLIP_JPEG, BLIP_PNG, BLIP_DIB, BLIP_TIFF, BLIP_JPEG_CMYK]);

type BlipEntry = SlideAsset | "vector" | "unknown";
interface BlipStore {
  list: BlipEntry[];
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const TIFF_LE_SIG = [0x49, 0x49, 0x2a, 0x00];
const TIFF_BE_SIG = [0x4d, 0x4d, 0x00, 0x2a];
const BMP_HEADER_SIZES = new Set([12, 40, 52, 56, 64, 108, 124]);

function readU16Abs(bytes: Uint8Array, off: number): number {
  if (off < 0 || off + 2 > bytes.length) return 0;
  return bytes[off] | (bytes[off + 1] << 8);
}

function readU32Abs(bytes: Uint8Array, off: number): number {
  if (off < 0 || off + 4 > bytes.length) return 0;
  return (bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24)) >>> 0;
}

function matchesAt(bytes: Uint8Array, i: number, sig: number[]): boolean {
  if (i < 0 || i + sig.length > bytes.length) return false;
  for (let k = 0; k < sig.length; k++) if (bytes[i + k] !== sig[k]) return false;
  return true;
}

/** EMF：偏移 40 处为 " EMF" 签名（0x464D4520），回退 40 字节得 EMR_HEADER 起点；nBytes（偏移 48 u32）有效时截断到完整长度 */
function findEmfInPayload(bytes: Uint8Array, from: number, to: number): { data: Uint8Array; mime: string } | null {
  for (let i = from; i + 4 <= to; i++) {
    if (bytes[i] !== 0x20 || bytes[i + 1] !== 0x45 || bytes[i + 2] !== 0x4d || bytes[i + 3] !== 0x46) continue;
    const start = i - 40;
    if (start < from || start + 88 > to) continue;
    // 校验 EMR_HEADER：iType = 1（EMR_HEADER），nSize ≥ 88
    if (readU32Abs(bytes, start) !== 1) continue;
    const headerSize = readU32Abs(bytes, start + 4);
    if (headerSize < 88) continue;
    const nBytes = readU32Abs(bytes, start + 48);
    let end = to;
    if (nBytes >= headerSize && start + nBytes <= to) end = start + nBytes;
    return { data: bytes.slice(start, end), mime: "image/x-emf" };
  }
  return null;
}

/** WMF：placeable 头魔数 0x9AC6CDD7（小端 D7 CD C6 9A）或标准头（type∈{1,2} + 头长 9 word + version∈{0x0100,0x0300,0x0400}） */
function findWmfInPayload(bytes: Uint8Array, from: number, to: number): { data: Uint8Array; mime: string } | null {
  for (let i = from; i + 6 <= to; i++) {
    if (bytes[i] === 0xd7 && bytes[i + 1] === 0xcd && bytes[i + 2] === 0xc6 && bytes[i + 3] === 0x9a) {
      return { data: bytes.slice(i, to), mime: "image/x-wmf" };
    }
    if ((bytes[i] === 1 || bytes[i] === 2) && bytes[i + 1] === 0 && bytes[i + 2] === 9 && bytes[i + 3] === 0) {
      const ver = readU16Abs(bytes, i + 4);
      if (ver === 0x0100 || ver === 0x0300 || ver === 0x0400) {
        return { data: bytes.slice(i, to), mime: "image/x-wmf" };
      }
    }
  }
  return null;
}

/**
 * 裸 DIB（BITMAPINFOHEADER 起）包装 14 字节 BMP 文件头，转为浏览器可解码的 image/bmp。
 * 这样旧版 ppt 的 0xF01F 资源统一以 image/bmp 形式入 assets，无需渲染侧单独处理裸 DIB。
 */
function wrapDibAsBmp(dib: Uint8Array): Uint8Array | null {
  if (dib.length < 40) return null;
  const biSize = readU32Abs(dib, 0);
  if (biSize < 40 || biSize > dib.length) return null;
  const bitCount = readU16Abs(dib, 14);
  const clrUsed = readU32Abs(dib, 32);
  let paletteCount = clrUsed;
  if (paletteCount === 0 && bitCount <= 8) paletteCount = 1 << bitCount;
  const offBits = 14 + biSize + paletteCount * 4;
  const out = new Uint8Array(14 + dib.length);
  out[0] = 0x42;
  out[1] = 0x4d;
  const dv = new DataView(out.buffer);
  dv.setUint32(2, out.length, true); // bfSize
  dv.setUint16(6, 0, true); // bfReserved1
  dv.setUint16(8, 0, true); // bfReserved2
  dv.setUint32(10, offBits, true); // bfOffBits
  out.set(dib, 14);
  return out;
}

/** DIB：优先识别已带 BM 头的 BMP，其次扫描 BITMAPINFOHEADER（28 00 00 00）并包装 BMP 头 */
function findDibInPayload(bytes: Uint8Array, from: number, to: number): { data: Uint8Array; mime: string } | null {
  for (let i = from; i + 18 <= to; i++) {
    if (bytes[i] === 0x42 && bytes[i + 1] === 0x4d) {
      const headSize = readU32Abs(bytes, i + 14);
      if (BMP_HEADER_SIZES.has(headSize)) return { data: bytes.slice(i, to), mime: "image/bmp" };
    }
    if (bytes[i] === 0x28 && bytes[i + 1] === 0 && bytes[i + 2] === 0 && bytes[i + 3] === 0) {
      const biSize = readU32Abs(bytes, i);
      if (biSize !== 40) continue;
      const width = readU32Abs(bytes, i + 4) | 0;
      const height = readU32Abs(bytes, i + 8) | 0;
      const bitCount = readU16Abs(bytes, i + 14);
      if (width <= 0 || height === 0 || ![1, 4, 8, 16, 24, 32].includes(bitCount)) continue;
      const wrapped = wrapDibAsBmp(bytes.slice(i, to));
      if (wrapped) return { data: wrapped, mime: "image/bmp" };
    }
  }
  return null;
}

function findPngInPayload(bytes: Uint8Array, from: number, to: number): { data: Uint8Array; mime: string } | null {
  for (let i = from; i + 8 <= to; i++) {
    if (matchesAt(bytes, i, PNG_SIG)) return { data: bytes.slice(i, to), mime: "image/png" };
  }
  return null;
}

function findJpegInPayload(bytes: Uint8Array, from: number, to: number): { data: Uint8Array; mime: string } | null {
  for (let i = from; i + 3 <= to; i++) {
    if (bytes[i] === 0xff && bytes[i + 1] === 0xd8 && bytes[i + 2] === 0xff) {
      const data = bytes.slice(i, to);
      const mime = sniffImageMime(data) ?? "image/jpeg";
      return { data, mime };
    }
  }
  return null;
}

function findTiffInPayload(bytes: Uint8Array, from: number, to: number): { data: Uint8Array; mime: string } | null {
  for (let i = from; i + 4 <= to; i++) {
    if (matchesAt(bytes, i, TIFF_LE_SIG) || matchesAt(bytes, i, TIFF_BE_SIG)) {
      return { data: bytes.slice(i, to), mime: "image/tiff" };
    }
  }
  return null;
}

/**
 * PICT（Mac QuickDraw 图元文件）：识别 PICT v2 头中的 VersionOp 0x0011 + 0x02FF 标记（大端 00 11 02 FF）。
 * 该标记位于 512 字节文件头偏移 10 处（前 2 字节未用 + 8 字节 frame 矩形）；命中的话回退 10 字节作为 PICT 数据起点，
 * 从而自动跳过 OfficeArtMetafileHeader（34 字节）或旧格式 tag 前缀。未命中按损坏处理返回 null。
 */
function findPictInPayload(bytes: Uint8Array, from: number, to: number): { data: Uint8Array; mime: string } | null {
  for (let i = from; i + 4 <= to; i++) {
    if (bytes[i] === 0x00 && bytes[i + 1] === 0x11 && bytes[i + 2] === 0x02 && bytes[i + 3] === 0xff) {
      const start = i - 10 >= from ? i - 10 : i;
      return { data: bytes.slice(start, to), mime: "image/x-pict" };
    }
  }
  return null;
}

/** 通用光栅兜底：类型码与负载不一致时按魔数识别（PNG / JPEG / BMP / DIB / TIFF） */
function findRasterFallback(bytes: Uint8Array, from: number, to: number): { data: Uint8Array; mime: string } | null {
  return (
    findPngInPayload(bytes, from, to) ??
    findJpegInPayload(bytes, from, to) ??
    findDibInPayload(bytes, from, to) ??
    findTiffInPayload(bytes, from, to)
  );
}

/** 按 BLIP 类型码解码记录体（16 字节 UID 之后为图片负载；旧格式可能多 1 字节 tag 或 34 字节 metafileHeader 前缀） */
function decodeBlipRecord(bytes: Uint8Array, r: Rec): BlipEntry {
  const from = r.dataStart + 16;
  const to = r.dataEnd;
  if (to <= from) return "unknown";
  let found: { data: Uint8Array; mime: string } | null = null;
  switch (r.type) {
    case BLIP_PICT:
      found = findPictInPayload(bytes, from, to);
      break;
    case BLIP_EMF:
      found = findEmfInPayload(bytes, from, to);
      break;
    case BLIP_WMF:
      found = findWmfInPayload(bytes, from, to);
      break;
    case BLIP_PNG:
      found = findPngInPayload(bytes, from, to);
      break;
    case BLIP_JPEG:
    case BLIP_JPEG_CMYK:
      found = findJpegInPayload(bytes, from, to);
      break;
    case BLIP_DIB:
      found = findDibInPayload(bytes, from, to);
      break;
    case BLIP_TIFF:
      found = findTiffInPayload(bytes, from, to);
      break;
    default:
      found = null;
      break;
  }
  if (!found) found = findRasterFallback(bytes, from, to);
  return found ?? "unknown";
}

function collectBlips(bytes: Uint8Array): BlipStore {
  const list: BlipEntry[] = [];
  const seen = new Set<number>();
  const handleBlip = (r: Rec) => {
    if (seen.has(r.dataStart)) return;
    seen.add(r.dataStart);
    list.push(decodeBlipRecord(bytes, r));
  };
  const walkBlips = (parent: Rec, depth: number) => {
    if (depth > 40) return;
    for (const r of childRecords(bytes, parent)) {
      if (BLIP_TYPES.has(r.type)) handleBlip(r);
      else if (r.type === ES_BSE) {
        // OfficeArtBSE(0xF007)：36 字节固定头（+ 可选名称）后紧随内嵌 BLIP 记录
        const blipStart = r.dataStart + 36;
        if (blipStart + 8 <= r.dataEnd) {
          const br = readRec(bytes, blipStart, r.dataEnd);
          if (br && BLIP_TYPES.has(br.type)) handleBlip(br);
        }
      } else if (r.ver === 0xf) walkBlips(r, depth + 1);
    }
  };
  // 优先按 OfficeArtBStoreContainer（0xF001）出现顺序枚举 BLIP（pib 为 1-based 全局索引）
  const bstores: Rec[] = [];
  const findStores = (parent: Rec, depth: number) => {
    if (depth > 40) return;
    for (const r of childRecords(bytes, parent)) {
      if (r.type === ES_BSTORE_CONTAINER) bstores.push(r);
      else if (r.ver === 0xf) findStores(r, depth + 1);
    }
  };
  const root: Rec = { ver: 0xf, inst: 0, type: 0, dataStart: 0, dataEnd: bytes.length };
  findStores(root, 0);
  if (bstores.length > 0) {
    for (const b of bstores) walkBlips(b, 0);
  } else {
    walkBlips(root, 0);
  }
  return { list };
}

/* ───────────────────────── 文本 ───────────────────────── */

function decodeBytesText(bytes: Uint8Array, from: number, to: number): string {
  // TextBytesAtom 为单字节 ANSI 文本（旧文件常见 Windows-1252 / GBK）；优先尝试 UTF-8 严格解码，失败用 windows-1252
  const slice = bytes.subarray(from, to);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(slice);
  } catch {
    try {
      return new TextDecoder("windows-1252").decode(slice);
    } catch {
      let s = "";
      for (let i = 0; i < slice.length; i++) s += String.fromCharCode(slice[i]);
      return s;
    }
  }
}

function decodeUtf16(bytes: Uint8Array, from: number, to: number): string {
  let s = "";
  for (let i = from; i + 1 < to; i += 2) s += String.fromCharCode(bytes[i] | (bytes[i + 1] << 8));
  return s;
}

interface PptTextEnv {
  doc: PptDocStyles;
  outlineTexts?: PptOutlineText[];
}

function parseTextbox(bytes: Uint8Array, rec: Rec, tenv?: PptTextEnv): SlideTextBody | undefined {
  let raw = "";
  let textType = 4;
  let styleRec: Rec | undefined;
  let rulerRec: Rec | undefined;
  let outlineRef: number | undefined;
  for (const r of childRecords(bytes, rec)) {
    if (r.type === RT_TEXT_HEADER) {
      textType = r.dataEnd - r.dataStart >= 4 ? u32(bytes, r.dataStart) : 0;
    } else if (r.type === RT_TEXT_CHARS) {
      raw = decodeUtf16(bytes, r.dataStart, r.dataEnd);
    } else if (r.type === RT_TEXT_BYTES) {
      raw = decodeBytesText(bytes, r.dataStart, r.dataEnd);
    } else if (r.type === RT_STYLE_TEXT_PROP) {
      styleRec = r;
    } else if (r.type === RT_TEXT_RULER) {
      rulerRec = r;
    } else if (r.type === RT_OUTLINE_TEXT_REF && r.dataEnd - r.dataStart >= 4) {
      outlineRef = u32(bytes, r.dataStart);
    }
  }
  // 文本不在幻灯片本体而在 SlideListWithText 中时通过 OutlineTextRefAtom 引用
  if (!raw && outlineRef !== undefined && tenv?.outlineTexts) {
    const ot = tenv.outlineTexts[outlineRef];
    if (ot) {
      textType = ot.textType;
      raw = ot.raw;
    }
  }
  if (!raw) return undefined;

  const fonts = tenv?.doc.fonts ?? [];
  const schemeColors = tenv?.doc.schemeColors ?? [];
  let sheet: PptStyleSheet | undefined;
  if (styleRec) {
    try {
      sheet = parseStyleTextProp(bytes, styleRec, raw.length + 1, fonts);
    } catch {
      sheet = undefined;
    }
  }
  let ruler;
  if (rulerRec) {
    try {
      ruler = parseTextRuler(bytes, rulerRec);
    } catch {
      ruler = undefined;
    }
  }
  const master = tenv?.doc.masterStyles.get(textType);
  const input: PptTextStyleInput = { raw, textType, fonts, schemeColors };
  if (sheet) input.sheet = sheet;
  if (master) input.master = master;
  if (ruler) input.ruler = ruler;
  try {
    return buildTextBody(input);
  } catch {
    return buildTextBody({ raw, textType });
  }
}

/* ───────────────────────── 形状树 ───────────────────────── */

interface SpEnv {
  bytes: Uint8Array;
  assets: Record<string, SlideAsset>;
  assetCounter: { n: number };
  blips: BlipStore;
  warned: Set<string>;
  warn: ParseContext["warn"];
  doc: PptDocStyles;
  outlineTexts?: PptOutlineText[];
}

function parseAnchor(bytes: Uint8Array, rec: Rec): { x: number; y: number; w: number; h: number } | null {
  if (rec.dataEnd - rec.dataStart < 8) return null;
  const top = readI16(bytes, rec.dataStart);
  const left = readI16(bytes, rec.dataStart + 2);
  const right = readI16(bytes, rec.dataStart + 4);
  const bottom = readI16(bytes, rec.dataStart + 6);
  // 主单位为 1/576 英寸，1 px = 1/96 英寸 → 除以 6
  const x = Math.min(left, right) / 6;
  const y = Math.min(top, bottom) / 6;
  const w = Math.abs(right - left) / 6;
  const h = Math.abs(bottom - top) / 6;
  return { x, y, w, h };
}

function readI16(bytes: Uint8Array, off: number): number {
  const v = bytes[off] | (bytes[off + 1] << 8);
  return v >= 0x8000 ? v - 0x10000 : v;
}

function mulTransform(p: SlideTransform, l: SlideTransform): SlideTransform {
  return {
    a: p.a * l.a + p.c * l.b,
    b: p.b * l.a + p.d * l.b,
    c: p.a * l.c + p.c * l.d,
    d: p.b * l.c + p.d * l.d,
    e: p.a * l.e + p.c * l.f + p.e,
    f: p.b * l.e + p.d * l.f + p.f
  };
}

/** 根据分组 ClientAnchor 与 FSPGR 子坐标矩形构造「子坐标 → 页面 px」矩阵 */
function buildGroupTransform(bytes: Uint8Array, anchor: { x: number; y: number; w: number; h: number }, fspgr: Rec): SlideTransform | undefined {
  if (fspgr.dataEnd - fspgr.dataStart < 16) return undefined;
  const x1 = i32(bytes, fspgr.dataStart) / 6;
  const y1 = i32(bytes, fspgr.dataStart + 4) / 6;
  const x2 = i32(bytes, fspgr.dataStart + 8) / 6;
  const y2 = i32(bytes, fspgr.dataStart + 12) / 6;
  const cw = x2 - x1;
  const ch = y2 - y1;
  if (cw <= 0 || ch <= 0 || anchor.w <= 0 || anchor.h <= 0) return undefined;
  const sx = anchor.w / cw;
  const sy = anchor.h / ch;
  return { a: sx, b: 0, c: 0, d: sy, e: anchor.x - x1 * sx, f: anchor.y - y1 * sy };
}

function parseGroupChildren(spgr: Rec, env: SpEnv, parent: SlideTransform | undefined, out: SlideElement[]): void {
  const { bytes } = env;
  const kids = childRecords(bytes, spgr);
  let anchor: { x: number; y: number; w: number; h: number } | null = null;
  let fspgr: Rec | undefined;
  for (const k of kids) {
    if (k.type === ES_CLIENT_ANCHOR) anchor = parseAnchor(bytes, k);
    else if (k.type === RT_FSPGR) fspgr = k;
  }
  const local = anchor && fspgr ? buildGroupTransform(bytes, anchor, fspgr) : undefined;
  const matrix = parent && local ? mulTransform(parent, local) : local ?? parent;
  for (const k of kids) {
    if (k.type === ES_SP) {
      const els = parseSpContainer(k, env);
      if (matrix) for (const el of els) el.groupTransform = matrix;
      out.push(...els);
    } else if (k.type === ES_SPGR) {
      parseGroupChildren(k, env, matrix, out);
    }
  }
}

function parseSpContainer(rec: Rec, env: SpEnv): SlideElement[] {
  const { bytes } = env;
  const out: SlideElement[] = [];
  let spid = 0;
  let fspFlipH = false;
  let fspFlipV = false;
  let fspShapeType: number | undefined;
  let foptRec: Rec | undefined;
  let anchor: { x: number; y: number; w: number; h: number } | null = null;
  let textRec: Rec | undefined;
  const groups: Rec[] = [];
  for (const r of childRecords(bytes, rec)) {
    if (r.type === ES_FSP) {
      const d = r.dataEnd - r.dataStart;
      if (d >= 4) spid = u32(bytes, r.dataStart);
      if (d >= 8) {
        const flags = u32(bytes, r.dataStart + 4);
        fspFlipH = (flags & 0x40) !== 0;
        fspFlipV = (flags & 0x80) !== 0;
        // OfficeArtFSP：flags 含 HASSHAPETYPE(0x800) 时，spid+flags 之后附带 u16 shapeType（MSOSPT）
        if ((flags & 0x800) !== 0 && d >= 10) fspShapeType = u16(bytes, r.dataStart + 8);
      }
    } else if (r.type === ES_FOPT) {
      foptRec = r;
    } else if (r.type === ES_CLIENT_ANCHOR) {
      anchor = parseAnchor(bytes, r);
    } else if (r.type === ES_CLIENT_TEXTBOX) {
      textRec = r;
    } else if (r.type === ES_SPGR) {
      groups.push(r);
    } else if (r.type === ES_SP && r.dataEnd - r.dataStart > 8) {
      out.push(...parseSpContainer(r, env));
    }
  }
  for (const g of groups) {
    for (const r of childRecords(bytes, g)) {
      if (r.type === ES_SP) out.push(...parseSpContainer(r, env));
    }
  }
  if (!anchor || anchor.w <= 0 || anchor.h <= 0) return out;

  const fopt: PptFopt = foptRec ? parseFoptFull(bytes, foptRec) : { simple: new Map<number, number>(), complex: new Map<number, Uint8Array>() };
  const id = `sp${spid || ++env.assetCounter.n}`;

  // 图片
  const pib = fopt.simple.get(OPID.PIB);
  if (pib !== undefined && pib > 0) {
    const entry = env.blips.list[pib - 1];
    if (entry && typeof entry === "object") {
      const key = `img${env.assetCounter.n++}`;
      env.assets[key] = entry;
      const img: SlideImage = { kind: "image", id, x: anchor.x, y: anchor.y, w: anchor.w, h: anchor.h, asset: key };
      const st = readShapeStyle(fopt);
      if (st.rotation) img.rotation = st.rotation;
      if (fspFlipH) img.flipH = true;
      if (fspFlipV) img.flipV = true;
      out.push(img);
      return out;
    }
    // "unknown" / undefined：损坏或类型未知 → 每 deck 告警一次 slide.image 并占位
    if (entry === "unknown" || entry === undefined) {
      if (!env.warned.has("slide.image")) {
        env.warned.add("slide.image");
        env.warn("slide.image", "存在损坏或格式未知的图片数据，已按占位框展示");
      }
    }
    // 其余异常情况（无有效负载的未知条目等）以占位框展示且不告警
    out.push({ kind: "placeholder", id, x: anchor.x, y: anchor.y, w: anchor.w, h: anchor.h, label: "[图片暂不支持预览]" });
    return out;
  }

  // 文本
  let text: SlideTextBody | undefined;
  if (textRec) {
    const tenv: PptTextEnv = { doc: env.doc };
    if (env.outlineTexts) tenv.outlineTexts = env.outlineTexts;
    text = parseTextbox(bytes, textRec, tenv);
    if (text) {
      const tp = readTextboxProps(fopt);
      if (tp.anchor) text.anchor = tp.anchor;
      if (tp.wrap !== undefined) text.wrap = tp.wrap;
      if (tp.insets) text.insets = tp.insets;
    }
  }

  const style = readShapeStyle(fopt);
  const { fill, gradient, line } = style;
  if (!text && !fill && !gradient && !line) return out;
  const shape: SlideShape = {
    kind: "shape",
    id,
    x: anchor.x,
    y: anchor.y,
    w: anchor.w,
    h: anchor.h,
    preset: resolvePresetShape(fspShapeType)
  };
  if (style.rotation) shape.rotation = style.rotation;
  if (fspFlipH) shape.flipH = true;
  if (fspFlipV) shape.flipV = true;
  if (fill) shape.fill = fill;
  if (gradient) shape.gradient = gradient;
  if (line) shape.line = line;
  if (text) shape.text = text;
  out.push(shape);
  return out;
}

/* ───────────────────────── 幻灯片与文档 ───────────────────────── */

interface PresStream {
  bytes: Uint8Array;
  slidesByPersist: Map<number, number>;
  slideOffsetsInOrder: number[];
  slidePersistIds: (number | undefined)[];
  slideSize: { w: number; h: number };
  topDocs: Rec[];
  docStyles: PptDocStyles;
}

function collectDocStyles(bytes: Uint8Array, topDocs: Rec[]): PptDocStyles {
  const fonts: string[] = [];
  let schemeColors: string[] = [];
  const masterRecs: Rec[] = [];
  let fontCollection: Rec | undefined;
  const walk = (r: Rec, depth: number) => {
    if (depth > 48) return;
    if (r.type === RT_FONT_COLLECTION) {
      if (!fontCollection) fontCollection = r;
    } else if (r.type === RT_COLOR_SCHEME) {
      if (schemeColors.length === 0) {
        const sc = parseColorScheme(bytes, r);
        if (sc.length > 0) schemeColors = sc;
      }
    } else if (r.type === RT_TX_MASTER_STYLE) {
      masterRecs.push(r);
    }
    if (r.ver === 0xf) for (const c of childRecords(bytes, r)) walk(c, depth + 1);
  };
  for (const d of topDocs) walk(d, 0);
  if (fontCollection) {
    try {
      parseFontEntities(bytes, fontCollection, fonts);
    } catch {
      /* 忽略字体表异常 */
    }
  }
  const masterStyles = new Map<number, PptStyleSheet>();
  for (const r of masterRecs) {
    if (masterStyles.has(r.inst)) continue;
    try {
      masterStyles.set(r.inst, parseMasterStyle(bytes, r, r.inst, fonts));
    } catch {
      /* 忽略母版样式异常 */
    }
  }
  return { fonts, schemeColors, masterStyles, outlineTexts: new Map() };
}

function parsePresStream(bytes: Uint8Array, ctx: ParseContext): PresStream {
  const slidesByPersist = new Map<number, number>();
  const topDocs: Rec[] = [];
  const slidesFound: number[] = [];
  // SlideListWithText（slides 组）里的 persistIdRef 顺序 + 大纲文本
  const slidePersistOrder: number[] = [];
  const outlineTexts = new Map<number, PptOutlineText[]>();

  const visit = (rec: Rec, depth: number) => {
    if (depth > 48) return;
    if (rec.type === RT_SLIDE) slidesFound.push(rec.dataStart - 8);
    if (rec.type === RT_PERSIST_DIR) {
      const base = rec.inst * 0x100000;
      let idx = 0;
      for (let p = rec.dataStart; p + 4 <= rec.dataEnd; p += 4, idx++) {
        slidesByPersist.set(base + idx + 1, u32(bytes, p));
      }
      return;
    }
    if (rec.type === RT_SLIDE_LIST_WITH_TEXT && rec.inst === 0) {
      let curPid: number | undefined;
      let curText: PptOutlineText | undefined;
      const flush = () => {
        if (curPid !== undefined && curText && curText.raw) {
          const arr = outlineTexts.get(curPid) ?? [];
          arr.push(curText);
          outlineTexts.set(curPid, arr);
        }
        curText = undefined;
      };
      for (const c of childRecords(bytes, rec)) {
        if (c.type === RT_SLIDE_PERSIST_ATOM && c.dataEnd - c.dataStart >= 4) {
          flush();
          const pid = u32(bytes, c.dataStart);
          curPid = pid;
          slidePersistOrder.push(pid);
        } else if (c.type === RT_TEXT_HEADER) {
          flush();
          curText = { textType: c.dataEnd - c.dataStart >= 4 ? u32(bytes, c.dataStart) : 0, raw: "" };
        } else if (c.type === RT_TEXT_CHARS && curText) {
          curText.raw = decodeUtf16(bytes, c.dataStart, c.dataEnd);
        } else if (c.type === RT_TEXT_BYTES && curText) {
          curText.raw = decodeBytesText(bytes, c.dataStart, c.dataEnd);
        }
      }
      flush();
      return;
    }
    if (rec.ver === 0xf) {
      for (const c of childRecords(bytes, rec)) visit(c, depth + 1);
    }
  };

  // 顶层顺序扫描（PowerPoint Document 流由一组顶级记录构成）
  let pos = 0;
  while (pos + 8 <= bytes.length) {
    const r = readRec(bytes, pos, bytes.length);
    if (!r) break;
    topDocs.push(r);
    visit(r, 0);
    const next = r.dataEnd;
    if (next <= pos) break;
    pos = next;
  }

  // 文档尺寸
  let w = 720;
  let h = 540;
  for (const d of topDocs) {
    if (d.type !== RT_DOCUMENT) continue;
    const walkDoc = (rec: Rec, depth: number) => {
      if (depth > 30) return;
      if (rec.type === RT_DOCUMENT_ATOM && rec.dataEnd - rec.dataStart >= 8) {
        const cx = u32(bytes, rec.dataStart);
        const cy = u32(bytes, rec.dataStart + 4);
        if (cx > 0 && cy > 0) {
          w = cx / 6;
          h = cy / 6;
        }
        return;
      }
      if (rec.ver === 0xf) for (const c of childRecords(bytes, rec)) walkDoc(c, depth + 1);
    };
    walkDoc(d, 0);
  }

  // 通过持久目录定位幻灯片，按 SlidePersistAtom 顺序排列
  const ordered: number[] = [];
  const orderedPids: (number | undefined)[] = [];
  const seen = new Set<number>();
  for (const pid of slidePersistOrder) {
    const off = slidesByPersist.get(pid);
    if (off === undefined || off + 8 > bytes.length) continue;
    const r = readRec(bytes, off, bytes.length);
    if (r && r.type === RT_SLIDE && !seen.has(off)) {
      seen.add(off);
      ordered.push(off);
      orderedPids.push(pid);
    }
  }
  if (ordered.length === 0) {
    for (const off of slidesFound) {
      if (!seen.has(off)) {
        seen.add(off);
        ordered.push(off);
        orderedPids.push(undefined);
      }
    }
  }

  const docStyles = collectDocStyles(bytes, topDocs);
  docStyles.outlineTexts = outlineTexts;
  void ctx;
  return {
    bytes,
    slidesByPersist,
    slideOffsetsInOrder: ordered,
    slidePersistIds: orderedPids,
    slideSize: { w, h },
    topDocs,
    docStyles
  };
}

function parseSlideAt(ps: PresStream, offset: number, persistId: number | undefined, env: SpEnv, ctx: ParseContext): SlidePage {
  const { bytes } = ps;
  const slideRec = readRec(bytes, offset, bytes.length);
  if (!slideRec) throw new OpenLoomFileViewerError("CORRUPT", "幻灯片记录越界");
  env.outlineTexts = persistId !== undefined ? ps.docStyles.outlineTexts.get(persistId) : undefined;
  const elements: SlideElement[] = [];
  const visit = (rec: Rec, depth: number) => {
    if (depth > 30) return;
    if (rec.type === RT_PPDRAWING) {
      // PPDrawing 下的 OfficeArt 容器
      const walkDrawing = (r: Rec, d: number, parent: SlideTransform | undefined) => {
        if (d > 20) return;
        if (r.type === ES_SPGR) {
          parseGroupChildren(r, env, parent, elements);
          return;
        }
        if (r.type === ES_SP) {
          const els = parseSpContainer(r, env);
          if (parent) for (const el of els) el.groupTransform = parent;
          elements.push(...els);
          return;
        }
        if (r.ver === 0xf) for (const c of childRecords(bytes, r)) walkDrawing(c, d + 1, parent);
      };
      walkDrawing(rec, 0, undefined);
      return;
    }
    if (rec.ver === 0xf) for (const c of childRecords(bytes, rec)) visit(c, depth + 1);
  };
  visit(slideRec, 0);
  let hidden = false;
  if (slideRec.ver === 0xf) {
    for (const child of childRecords(bytes, slideRec)) {
      if (child.type !== RT_SS_SLIDE_INFO_ATOM) continue;
      // payload：slideTime(4) + soundIdRef(4) + effectDirection(1) + effectType(1) + flags(2) + speed(1) + unused(3)
      if (child.dataEnd - child.dataStart >= 12) {
        const flags = u16(bytes, child.dataStart + 10);
        if ((flags & SLIDE_INFO_HIDDEN_BIT) !== 0) hidden = true;
      }
    }
  }
  void ctx;
  const page: SlidePage = {
    width: ps.slideSize.w,
    height: ps.slideSize.h,
    background: "#FFFFFF",
    elements
  };
  if (hidden) page.hidden = true;
  return page;
}

export function parsePpt(cfb: CfbReader, ctx: ParseContext): SlideDeckDoc {
  ctx.throwIfAborted();
  ctx.progress(0, "读取演示文稿");
  if (cfb.has("EncryptedSummary") || cfb.has("EncryptionInfo")) {
    throw new OpenLoomFileViewerError("ENCRYPTED", "该 ppt 文件已加密，暂不支持预览");
  }
  if (!cfb.has("PowerPoint Document")) {
    throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "不是受支持的 PowerPoint 97-2003 文档（缺少 PowerPoint Document 流）");
  }
  const bytes = cfb.bytes("PowerPoint Document");
  const ps = parsePresStream(bytes, ctx);
  const blips = collectBlips(bytes);
  const assets: Record<string, SlideAsset> = {};
  const env: SpEnv = {
    bytes,
    assets,
    assetCounter: { n: 0 },
    blips,
    warned: new Set(),
    warn: (code, message, detail) => ctx.warn(code, message, detail),
    doc: ps.docStyles
  };

  const pages: SlidePage[] = [];
  const total = ps.slideOffsetsInOrder.length;
  for (let i = 0; i < total; i++) {
    ctx.throwIfAborted();
    ctx.progress(total > 0 ? i / total : undefined, `解析幻灯片 ${i + 1}/${total}`);
    try {
      pages.push(parseSlideAt(ps, ps.slideOffsetsInOrder[i], ps.slidePersistIds[i], env, ctx));
    } catch (err) {
      if (err instanceof OpenLoomFileViewerError) throw err;
      ctx.warn("slide.page_failed", `第 ${i + 1} 页解析失败：${String((err as { message?: string })?.message ?? err)}`);
      pages.push({ width: ps.slideSize.w, height: ps.slideSize.h, elements: [] });
    }
  }
  ctx.progress(1, "幻灯片解析完成");
  return {
    format: "ppt",
    width: ps.slideSize.w,
    height: ps.slideSize.h,
    pages,
    assets
  };
}

export const pptInternals = { parseFopt, parseTextbox, collectBlips, parsePresStream };
