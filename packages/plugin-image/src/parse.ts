import {
  OpenLoomFileViewerError,
  parseMetafile,
  parsePict,
  sniffImageMime,
  type DetectHint,
  type ParseContext
} from "@open-loom.com/fileviewer-core";
import type { ImageDoc, ImageFormat } from "./model";
import { parsePsdSize } from "./psd";
import { parseTgaSize } from "./tga";

interface Sniffed {
  format: ImageFormat;
  mime: string;
}

const EXT_MAP: Record<string, Sniffed> = {
  png: { format: "png", mime: "image/png" },
  jpg: { format: "jpeg", mime: "image/jpeg" },
  jpeg: { format: "jpeg", mime: "image/jpeg" },
  jpe: { format: "jpeg", mime: "image/jpeg" },
  jfif: { format: "jpeg", mime: "image/jpeg" },
  gif: { format: "gif", mime: "image/gif" },
  bmp: { format: "bmp", mime: "image/bmp" },
  webp: { format: "webp", mime: "image/webp" },
  svg: { format: "svg", mime: "image/svg+xml" },
  ico: { format: "ico", mime: "image/x-icon" },
  cur: { format: "cur", mime: "image/x-icon" },
  tif: { format: "tiff", mime: "image/tiff" },
  tiff: { format: "tiff", mime: "image/tiff" },
  emf: { format: "emf", mime: "image/x-emf" },
  wmf: { format: "wmf", mime: "image/x-wmf" },
  pict: { format: "pict", mime: "image/x-pict" },
  pct: { format: "pict", mime: "image/x-pict" },
  avif: { format: "avif", mime: "image/avif" },
  psd: { format: "psd", mime: "image/vnd.adobe.photoshop" },
  tga: { format: "tga", mime: "image/x-tga" }
};

export const IMAGE_EXTENSIONS = Object.keys(EXT_MAP);
export const PLUGIN_FORMATS = IMAGE_EXTENSIONS;

const MIME_TO_SNIFFED: Record<string, Sniffed> = {
  "image/png": { format: "png", mime: "image/png" },
  "image/jpeg": { format: "jpeg", mime: "image/jpeg" },
  "image/gif": { format: "gif", mime: "image/gif" },
  "image/bmp": { format: "bmp", mime: "image/bmp" },
  "image/webp": { format: "webp", mime: "image/webp" },
  "image/tiff": { format: "tiff", mime: "image/tiff" },
  "image/svg+xml": { format: "svg", mime: "image/svg+xml" },
  "image/x-emf": { format: "emf", mime: "image/x-emf" },
  "image/x-wmf": { format: "wmf", mime: "image/x-wmf" },
  "image/x-pict": { format: "pict", mime: "image/x-pict" }
};

function ascii(data: Uint8Array, offset: number, len: number): string {
  if (offset < 0 || offset + len > data.length) return "";
  let s = "";
  for (let i = 0; i < len; i++) s += String.fromCharCode(data[offset + i]);
  return s;
}

function sniffMagic(data: Uint8Array): Sniffed | null {
  if (!data || data.length < 4) return null;
  const mime = sniffImageMime(data);
  if (mime && MIME_TO_SNIFFED[mime]) return MIME_TO_SNIFFED[mime];
  // ICO / CUR：ICONDIR { reserved=0, type=1/2, count>0 }
  if (data.length >= 6 && data[0] === 0 && data[1] === 0 && (data[2] === 1 || data[2] === 2) && data[3] === 0) {
    const count = data[4] | (data[5] << 8);
    if (count > 0 && data.length >= 6 + count * 16) {
      return data[2] === 1 ? { format: "ico", mime: "image/x-icon" } : { format: "cur", mime: "image/x-icon" };
    }
  }
  // PSD / PSB：8BPS 魔数 + 版本 1/2
  if (data.length >= 26 && ascii(data, 0, 4) === "8BPS") {
    const version = readU16BE(data, 4);
    if (version === 1 || version === 2) return { format: "psd", mime: "image/vnd.adobe.photoshop" };
  }
  // AVIF：ISO BMFF ftyp box，主品牌为 avif / avis
  if (data.length >= 12 && ascii(data, 4, 4) === "ftyp") {
    const brand = ascii(data, 8, 4);
    if (brand === "avif" || brand === "avis") return { format: "avif", mime: "image/avif" };
  }
  return null;
}

function sniffByExt(ext: string | undefined): Sniffed | null {
  if (!ext) return null;
  return EXT_MAP[ext.toLowerCase()] ?? null;
}

function sniffImage(data: Uint8Array, ext?: string): Sniffed | null {
  return sniffMagic(data) ?? sniffByExt(ext);
}

/** 插件 detect：魔数命中返回 100，扩展名仅作兜底返回 1 */
export function detectImage(buf: ArrayBuffer, hint?: DetectHint): number {
  const data = new Uint8Array(buf);
  if (sniffMagic(data)) return 100;
  if (sniffByExt(hint?.ext)) return 1;
  return 0;
}

function corrupt(format: string, detail?: string): OpenLoomFileViewerError {
  return new OpenLoomFileViewerError("CORRUPT", detail ?? `图片解码失败：无法解析 ${format.toUpperCase()} 文件头`);
}

function readU16BE(d: Uint8Array, o: number): number {
  return (d[o] << 8) | d[o + 1];
}
function readU32BE(d: Uint8Array, o: number): number {
  return ((d[o] << 24) | (d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3]) >>> 0;
}
function readU16LE(d: Uint8Array, o: number): number {
  return d[o] | (d[o + 1] << 8);
}
function readU32LE(d: Uint8Array, o: number): number {
  return (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24)) >>> 0;
}
function readI32LE(d: Uint8Array, o: number): number {
  return readU32LE(d, o) | 0;
}

function parsePngSize(d: Uint8Array): [number, number] {
  if (d.length < 24 || ascii(d, 12, 4) !== "IHDR") throw corrupt("png");
  const w = readU32BE(d, 16);
  const h = readU32BE(d, 20);
  if (!(w > 0) || !(h > 0)) throw corrupt("png");
  return [w, h];
}

function parseGifSize(d: Uint8Array): [number, number] {
  if (d.length < 10) throw corrupt("gif");
  const w = readU16LE(d, 6);
  const h = readU16LE(d, 8);
  if (!(w > 0) || !(h > 0)) throw corrupt("gif");
  return [w, h];
}

function parseJpegSize(d: Uint8Array): [number, number] {
  let pos = 2;
  const len = d.length;
  while (pos + 4 <= len) {
    if (d[pos] !== 0xff) {
      pos++;
      continue;
    }
    let m = pos + 1;
    while (m < len && d[m] === 0xff) m++;
    if (m >= len) break;
    const marker = d[m];
    // 无长度字段的独立标记
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      pos = m + 1;
      continue;
    }
    if (m + 2 >= len) break;
    const segLen = readU16BE(d, m + 1);
    if (segLen < 2) break;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      if (m + 7 >= len) break;
      const h = readU16BE(d, m + 4);
      const w = readU16BE(d, m + 6);
      if (w > 0 && h > 0) return [w, h];
      break;
    }
    if (marker === 0xda) break;
    pos = m + 1 + segLen;
  }
  throw corrupt("jpeg");
}

function parseBmpSize(d: Uint8Array): [number, number] {
  if (d.length < 26) throw corrupt("bmp");
  const headerSize = readU32LE(d, 14);
  if (headerSize === 12) {
    const w = readU16LE(d, 18);
    const h = readU16LE(d, 20);
    if (!(w > 0) || !(h > 0)) throw corrupt("bmp");
    return [w, h];
  }
  if (headerSize < 40) throw corrupt("bmp");
  const w = Math.abs(readI32LE(d, 18));
  const h = Math.abs(readI32LE(d, 22));
  if (!(w > 0) || !(h > 0)) throw corrupt("bmp");
  return [w, h];
}

function parseWebpSize(d: Uint8Array): [number, number] {
  if (d.length < 30 || ascii(d, 0, 4) !== "RIFF" || ascii(d, 8, 4) !== "WEBP") throw corrupt("webp");
  const fourcc = ascii(d, 12, 4);
  if (fourcc === "VP8 ") {
    if (d[23] !== 0x9d || d[24] !== 0x01 || d[25] !== 0x2a) throw corrupt("webp");
    const w = readU16LE(d, 26) & 0x3fff;
    const h = readU16LE(d, 28) & 0x3fff;
    if (!(w > 0) || !(h > 0)) throw corrupt("webp");
    return [w, h];
  }
  if (fourcc === "VP8L") {
    if (d[20] !== 0x2f) throw corrupt("webp");
    const bits = readU32LE(d, 21);
    const w = (bits & 0x3fff) + 1;
    const h = ((bits >>> 14) & 0x3fff) + 1;
    return [w, h];
  }
  if (fourcc === "VP8X") {
    const w = (d[24] | (d[25] << 8) | (d[26] << 16)) + 1;
    const h = (d[27] | (d[28] << 8) | (d[29] << 16)) + 1;
    if (!(w > 0) || !(h > 0)) throw corrupt("webp");
    return [w, h];
  }
  throw corrupt("webp");
}

function parseTiffSize(d: Uint8Array): [number, number] {
  if (d.length < 8) throw corrupt("tiff");
  const le = d[0] === 0x49 && d[1] === 0x49;
  const be = d[0] === 0x4d && d[1] === 0x4d;
  if (!le && !be) throw corrupt("tiff");
  const u16 = (o: number): number => (le ? d[o] | (d[o + 1] << 8) : (d[o] << 8) | d[o + 1]);
  const u32 = (o: number): number => (le ? readU32LE(d, o) : readU32BE(d, o));
  const magic = u16(2);
  if (magic !== 42 && magic !== 43) throw corrupt("tiff");
  if (magic === 43) {
    // BigTIFF：IFD 偏移为 8 字节，先只支持首 IFD 扫描尺寸
    if (d.length < 16) throw corrupt("tiff");
    const lo = u32(8);
    if (lo === 0 || lo + 8 > d.length) throw corrupt("tiff");
    const count = u32(lo);
    let pos = lo + 8;
    let w = 0;
    let h = 0;
    for (let i = 0; i < count && pos + 20 <= d.length; i++, pos += 20) {
      const tag = u16(pos);
      const type = u16(pos + 2);
      const val = type === 3 ? u16(pos + 12) : u32(pos + 12);
      if (tag === 256) w = val;
      if (tag === 257) h = val;
    }
    return [w || 1, h || 1];
  }
  const ifd = u32(4);
  if (ifd === 0 || ifd + 2 > d.length) throw corrupt("tiff");
  const count = u16(ifd);
  let pos = ifd + 2;
  let w = 0;
  let h = 0;
  for (let i = 0; i < count && pos + 12 <= d.length; i++, pos += 12) {
    const tag = u16(pos);
    const type = u16(pos + 2);
    const val = type === 3 ? u16(pos + 8) : u32(pos + 8);
    if (tag === 256) w = val;
    if (tag === 257) h = val;
  }
  if (!(w > 0) || !(h > 0)) throw corrupt("tiff");
  return [w, h];
}

function parseIcoSize(d: Uint8Array): [number, number] {
  if (d.length < 22) throw corrupt("ico");
  const count = readU16LE(d, 4);
  if (count < 1) throw corrupt("ico");
  // 取第一个图标目录项；0 表示 256
  const w = d[6] === 0 ? 256 : d[6];
  const h = d[7] === 0 ? 256 : d[7];
  if (d.length < 6 + count * 16) throw corrupt("ico");
  return [w, h];
}

function parseSvgSize(d: Uint8Array): [number, number] {
  const text = new TextDecoder("utf-8").decode(d.subarray(0, Math.min(d.length, 64 * 1024)));
  const m = /<svg\b([^>]*)>/i.exec(text);
  if (!m) throw corrupt("svg");
  const attrs = m[1];
  const attr = (name: string): string | null => {
    const re = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i");
    const r = re.exec(attrs);
    if (!r) return null;
    return r[2] !== undefined ? r[2] : r[3];
  };
  const toPx = (raw: string | null): number => {
    if (!raw) return 0;
    const t = raw.trim();
    const mm = /^([0-9]*\.?[0-9]+)\s*(px|pt|pc|mm|cm|in|em)?$/i.exec(t);
    if (!mm) return 0;
    const v = parseFloat(mm[1]);
    const unit = (mm[2] ?? "px").toLowerCase();
    const k = unit === "pt" ? 96 / 72 : unit === "pc" ? 16 : unit === "mm" ? 96 / 25.4 : unit === "cm" ? 96 / 2.54 : unit === "in" ? 96 : unit === "em" ? 16 : 1;
    const out = v * k;
    return out > 0 ? Math.round(out) : 0;
  };
  let w = toPx(attr("width"));
  let h = toPx(attr("height"));
  if (!(w > 0) || !(h > 0)) {
    const vb = attr("viewBox") ?? attr("viewbox");
    if (vb) {
      const parts = vb.trim().split(/[\s,]+/).map(Number);
      if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
        if (!(w > 0)) w = Math.round(parts[2]);
        if (!(h > 0)) h = Math.round(parts[3]);
      }
    }
  }
  if (!(w > 0)) w = 300;
  if (!(h > 0)) h = 150;
  return [w, h];
}

function parseAvifSize(d: Uint8Array): [number, number] {
  // 在文件头附近查找 ispe box（版本+标志 4 字节后为 width/height 各 4 字节大端）
  const limit = Math.min(d.length - 20, 64 * 1024);
  for (let i = 4; i <= limit; i++) {
    if (d[i] === 0x69 && d[i + 1] === 0x73 && d[i + 2] === 0x70 && d[i + 3] === 0x65) {
      const w = readU32BE(d, i + 8);
      const h = readU32BE(d, i + 12);
      if (w > 0 && h > 0 && w < 100000 && h < 100000) return [w, h];
    }
  }
  return [0, 0];
}

function measureImage(data: Uint8Array, format: ImageFormat): [number, number] {
  switch (format) {
    case "png":
      return parsePngSize(data);
    case "jpeg":
      return parseJpegSize(data);
    case "gif":
      return parseGifSize(data);
    case "bmp":
      return parseBmpSize(data);
    case "webp":
      return parseWebpSize(data);
    case "tiff":
      return parseTiffSize(data);
    case "svg":
      return parseSvgSize(data);
    case "ico":
    case "cur":
      return parseIcoSize(data);
    case "avif":
      return parseAvifSize(data);
    case "emf":
    case "wmf": {
      const mf = parseMetafile(data);
      if (!mf || !(mf.width > 0) || !(mf.height > 0)) throw corrupt(format, `图片解码失败：无法解析 ${format.toUpperCase()} 文件头`);
      return [mf.width, mf.height];
    }
    case "pict": {
      const info = parsePict(data);
      if (!info || !(info.width > 0) || !(info.height > 0)) throw corrupt("pict", "图片解码失败：无法解析 PICT 文件头");
      return [Math.ceil(info.width), Math.ceil(info.height)];
    }
    case "psd": {
      const size = parsePsdSize(data);
      if (!size) throw corrupt("psd", "图片解码失败：无法解析 PSD 文件头");
      return size;
    }
    case "tga": {
      const size = parseTgaSize(data);
      if (!size) throw corrupt("tga", "图片解码失败：无法解析 TGA 文件头");
      return size;
    }
  }
}

/** 解析单个图片文件：识别格式、校验文件头并读取固有尺寸 */
export function parseImage(buf: ArrayBuffer, ctx?: ParseContext): ImageDoc {
  const data = new Uint8Array(buf);
  const sniffed = sniffImage(data, ctx?.format);
  if (!sniffed) {
    throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "不支持的图片格式（支持 PNG / JPEG / GIF / BMP / WebP / SVG / ICO / TIFF / EMF / WMF / PICT / AVIF / PSD / TGA）");
  }
  if (data.length < 4) throw corrupt(sniffed.format, "图片数据为空或不完整");
  ctx?.progress(0.2, "识别图片格式");
  const [width, height] = measureImage(data, sniffed.format);
  ctx?.progress(1, "解析图片完成");
  return {
    format: sniffed.format,
    mime: sniffed.mime,
    width,
    height,
    data
  };
}
