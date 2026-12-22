import {
  OpenLoomFileViewerError,
  type DetectHint,
  type ParseContext
} from "@open-loom.com/fileviewer-core";
import { unzlibSync } from "fflate";
import type { FontDoc, FontFormat } from "./model";

/** 扩展名别名表：键为小写扩展名（不带点） */
const EXT_MAP: Record<string, FontFormat> = {
  ttf: "ttf",
  otf: "otf",
  woff: "woff"
};

export const FONT_EXTENSIONS = Object.keys(EXT_MAP);
/** 插件的 formats 来源 */
export const PLUGIN_FORMATS = FONT_EXTENSIONS;

/** 模型最多保留的覆盖码点数 */
const MAX_MODEL_CODEPOINTS = 5000;
const MAX_UNICODE = 0x10ffff;
const CJK_START = 0x4e00;
const CJK_END = 0x9fff;
/** format 12 单个分组逐码点收集的长度上限，超过走快速估算 */
const MAX_SLOW_RANGE = 50000;

function corrupt(message: string): OpenLoomFileViewerError {
  return new OpenLoomFileViewerError("CORRUPT", message);
}

function ascii(data: Uint8Array, offset: number, len: number): string {
  if (offset < 0 || offset + len > data.length) return "";
  let s = "";
  for (let i = 0; i < len; i++) s += String.fromCharCode(data[offset + i]);
  return s;
}

function u16(data: Uint8Array, offset: number): number {
  return ((data[offset] << 8) | data[offset + 1]) >>> 0;
}

function i16(data: Uint8Array, offset: number): number {
  const v = u16(data, offset);
  return v >= 0x8000 ? v - 0x10000 : v;
}

function u32(data: Uint8Array, offset: number): number {
  return ((data[offset] * 0x1000000) + ((data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3])) >>> 0;
}

/** 通过魔数识别字体格式；不是字体返回 null。容错不抛错 */
function sniffFont(data: Uint8Array): FontFormat | null {
  if (!data || data.length < 4) return null;
  // WOFF: "wOFF"
  if (data[0] === 0x77 && data[1] === 0x4f && data[2] === 0x46 && data[3] === 0x46) return "woff";
  const tag = ascii(data, 0, 4);
  if (tag === "OTTO") return "otf";
  if (tag === "true" || tag === "ttcf") return "ttf";
  if (data[0] === 0 && data[1] === 1 && data[2] === 0 && data[3] === 0) return "ttf";
  return null;
}

function sniffByExt(ext: string | undefined): FontFormat | null {
  if (!ext) return null;
  return EXT_MAP[ext.toLowerCase()] || null;
}

/** 插件 detect：魔数命中返回 100，扩展名兜底返回 1，否则 0；绝不抛错 */
export function detectFont(buf: ArrayBuffer, hint?: DetectHint): number {
  try {
    const data = new Uint8Array(buf);
    if (sniffFont(data)) return 100;
    if (sniffByExt(hint && hint.ext)) return 1;
    return 0;
  } catch {
    return 0;
  }
}

interface ParsedTables {
  format: FontFormat;
  tables: Map<string, Uint8Array>;
}

/** 解析 SFNT 表目录（base 为字体起始偏移，支持 TTC 中的首字体） */
function readSfntTables(data: Uint8Array, base: number, ctx: ParseContext): ParsedTables {
  if (base < 0 || base + 12 > data.length) throw corrupt("字体文件头不完整");
  const version = u32(data, base);
  let format: FontFormat;
  if (version === 0x4f54544f /* OTTO */) format = "otf";
  else if (version === 0x00010000 || version === 0x74727565 /* true */) format = "ttf";
  else throw corrupt("无法识别的 SFNT 字体版本");
  const numTables = u16(data, base + 4);
  if (numTables === 0) throw corrupt("SFNT 表目录为空");
  if (base + 12 + numTables * 16 > data.length) throw corrupt("SFNT 表目录越界");
  const tables = new Map<string, Uint8Array>();
  for (let i = 0; i < numTables; i++) {
    const rec = base + 12 + i * 16;
    const tag = ascii(data, rec, 4);
    const offset = u32(data, rec + 8);
    const length = u32(data, rec + 12);
    if (offset + length > data.length) throw corrupt(`字体表 ${tag} 数据越界`);
    if (!tables.has(tag)) tables.set(tag, data.subarray(offset, offset + length));
    if ((i & 0x3f) === 0) ctx.throwIfAborted();
  }
  return { format, tables };
}

/** 解析 WOFF 表目录并按需解压表数据（compLength < origLength 时 zlib 解压） */
function readWoffTables(data: Uint8Array, ctx: ParseContext): ParsedTables {
  if (data.length < 44) throw corrupt("WOFF 文件头不完整");
  const flavor = u32(data, 4);
  const numTables = u16(data, 12);
  if (numTables === 0) throw corrupt("WOFF 表目录为空");
  if (44 + numTables * 20 > data.length) throw corrupt("WOFF 表目录越界");
  const format: FontFormat = flavor === 0x4f54544f /* OTTO */ ? "otf" : "ttf";
  const tables = new Map<string, Uint8Array>();
  let totalInflated = 0;
  for (let i = 0; i < numTables; i++) {
    if ((i & 0x3f) === 0) ctx.throwIfAborted();
    const rec = 44 + i * 20;
    const tag = ascii(data, rec, 4);
    const offset = u32(data, rec + 4);
    const compLength = u32(data, rec + 8);
    const origLength = u32(data, rec + 12);
    if (offset + compLength > data.length) throw corrupt(`WOFF 表 ${tag} 数据越界`);
    if (origLength > ctx.limits.maxZipEntryBytes) {
      throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", `WOFF 表 ${tag} 解压尺寸超过上限`);
    }
    totalInflated += origLength;
    if (totalInflated > ctx.limits.maxZipTotalBytes) {
      throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", "WOFF 表累计解压尺寸超过上限");
    }
    let bytes: Uint8Array;
    if (compLength < origLength) {
      try {
        bytes = unzlibSync(data.subarray(offset, offset + compLength));
      } catch (err) {
        throw corrupt(`WOFF 表 ${tag} 解压失败：${err instanceof Error ? err.message : String(err)}`);
      }
    } else {
      bytes = data.subarray(offset, offset + compLength);
    }
    if (!tables.has(tag)) tables.set(tag, bytes);
  }
  return { format, tables };
}

/** TTC 集合返回首字体偏移，普通 SFNT 返回 0 */
function locateSfntBase(data: Uint8Array): number {
  if (data.length >= 4 && ascii(data, 0, 4) === "ttcf") {
    if (data.length < 16) throw corrupt("TTC 文件头不完整");
    const numFonts = u32(data, 8);
    if (numFonts === 0) throw corrupt("TTC 集合不含字体");
    const offset = u32(data, 12);
    if (offset >= data.length) throw corrupt("TTC 字体偏移越界");
    return offset;
  }
  return 0;
}

function decodeUtf16Be(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
  }
  if (bytes.length % 2 === 1) out += String.fromCharCode(bytes[bytes.length - 1]);
  return out;
}

/** Mac Roman 回退：按单字节 Latin-1 近似解码（保留可读 ASCII） */
function decodeMacRoman(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 0) continue;
    out += String.fromCharCode(b);
  }
  return out;
}

const NAME_COPYRIGHT = 0;
const NAME_FAMILY = 1;
const NAME_SUBFAMILY = 2;
const NAME_FULL_NAME = 4;
const NAME_VERSION = 5;
const NAME_DESIGNER = 9;
const NAME_LICENSE = 13;
const WANTED_NAME_IDS = [NAME_COPYRIGHT, NAME_FAMILY, NAME_SUBFAMILY, NAME_FULL_NAME, NAME_VERSION, NAME_DESIGNER, NAME_LICENSE];

/** 解析 name 表：优先 Windows Unicode (platform 3) / English (0x409)，回退 Mac Roman (platform 1) */
function parseNameTable(table: Uint8Array): Record<number, string> {
  const out: Record<number, string> = {};
  if (table.length < 6) return out;
  const count = u16(table, 2);
  const stringOffset = u16(table, 4);
  const best: Record<number, { score: number; value: string }> = {};
  for (let i = 0; i < count; i++) {
    const rec = 6 + i * 12;
    if (rec + 12 > table.length) break;
    const platformID = u16(table, rec);
    const encodingID = u16(table, rec + 2);
    const languageID = u16(table, rec + 4);
    const nameID = u16(table, rec + 6);
    if (WANTED_NAME_IDS.indexOf(nameID) < 0) continue;
    const len = u16(table, rec + 8);
    const off = u16(table, rec + 10);
    const start = stringOffset + off;
    if (start + len > table.length) continue;
    const raw = table.subarray(start, start + len);
    let score: number;
    let value: string;
    if (platformID === 3) {
      score = languageID === 0x409 ? (encodingID === 1 || encodingID === 10 ? 0 : 1) : 2;
      value = decodeUtf16Be(raw);
    } else if (platformID === 0) {
      score = 5;
      value = decodeUtf16Be(raw);
    } else if (platformID === 1) {
      score = languageID === 0 ? 3 : 4;
      value = decodeMacRoman(raw);
    } else {
      continue;
    }
    value = value.replace(/\u0000/g, "").trim();
    if (!value) continue;
    const cur = best[nameID];
    if (!cur || score < cur.score) best[nameID] = { score, value };
  }
  for (const id of WANTED_NAME_IDS) {
    if (best[id]) out[id] = best[id].value;
  }
  return out;
}

interface HeadInfo {
  unitsPerEm: number;
  fontRevision: string;
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
}

function formatFixed16_16(raw: number): string {
  const v = raw / 65536;
  const s = v.toFixed(3);
  const trimmed = s.replace(/\.?0+$/, "");
  return trimmed || "0";
}

function parseHead(table: Uint8Array): HeadInfo {
  if (table.length < 54) throw corrupt("head 表不完整");
  const unitsPerEm = u16(table, 18);
  if (!(unitsPerEm > 0)) throw corrupt("head 表 unitsPerEm 无效");
  return {
    unitsPerEm,
    fontRevision: formatFixed16_16(u32(table, 4)),
    xMin: i16(table, 36),
    yMin: i16(table, 38),
    xMax: i16(table, 40),
    yMax: i16(table, 42)
  };
}

function parseMaxp(table: Uint8Array): number {
  if (table.length < 6) throw corrupt("maxp 表不完整");
  return u16(table, 4);
}

function weightLabelFor(weight: number): string | undefined {
  if (!isFinite(weight) || weight <= 0) return undefined;
  if (weight < 150) return "Thin";
  if (weight < 250) return "ExtraLight";
  if (weight < 350) return "Light";
  if (weight < 450) return "Regular";
  if (weight < 550) return "Medium";
  if (weight < 650) return "SemiBold";
  if (weight < 750) return "Bold";
  if (weight < 850) return "ExtraBold";
  return "Black";
}

interface Os2Info {
  weightClass?: number;
  weightLabel?: string;
  ascender?: number;
  descender?: number;
}

function parseOs2(table: Uint8Array | undefined): Os2Info {
  const out: Os2Info = {};
  if (!table || table.length < 6) return out;
  const weightClass = u16(table, 4);
  if (weightClass > 0) {
    out.weightClass = weightClass;
    out.weightLabel = weightLabelFor(weightClass);
  }
  if (table.length >= 72) {
    out.ascender = i16(table, 68);
    out.descender = i16(table, 70);
  }
  return out;
}

interface CmapAccumulator {
  collected: number[];
  mappedCount: number;
  truncated: boolean;
  hasCjk: boolean;
}

interface CmapInfo {
  codepoints: number[];
  codepointCount: number;
  truncated: boolean;
  hasCjk: boolean;
}

function createAccumulator(): CmapAccumulator {
  return { collected: [], mappedCount: 0, truncated: false, hasCjk: false };
}

function addCodepoint(acc: CmapAccumulator, cp: number): void {
  if (cp < 0 || cp > MAX_UNICODE) return;
  if (cp >= CJK_START && cp <= CJK_END) acc.hasCjk = true;
  if (acc.mappedCount <= MAX_UNICODE) acc.mappedCount++;
  if (acc.collected.length < MAX_MODEL_CODEPOINTS) acc.collected.push(cp);
  else acc.truncated = true;
}

function addEstimatedCount(acc: CmapAccumulator, count: number): void {
  if (!(count > 0)) return;
  acc.mappedCount = Math.min(MAX_UNICODE + 1, acc.mappedCount + count);
}

function finalizeCmap(acc: CmapAccumulator): CmapInfo {
  const seen: Record<number, boolean> = {};
  const uniq: number[] = [];
  for (let i = 0; i < acc.collected.length; i++) {
    const cp = acc.collected[i];
    if (!seen[cp]) {
      seen[cp] = true;
      uniq.push(cp);
    }
  }
  uniq.sort((a, b) => a - b);
  const codepoints = acc.truncated ? uniq.slice(0, MAX_MODEL_CODEPOINTS) : uniq;
  const codepointCount = acc.truncated ? Math.max(acc.mappedCount, codepoints.length) : uniq.length;
  return { codepoints, codepointCount, truncated: acc.truncated, hasCjk: acc.hasCjk };
}

/** 解析 cmap format 12（u32 分组）；结构损坏返回 false 供上层回退 */
function parseCmapFormat12(table: Uint8Array, offset: number, acc: CmapAccumulator, ctx: ParseContext): boolean {
  if (offset + 16 > table.length) return false;
  const length = u32(table, offset + 4);
  const nGroups = u32(table, offset + 12);
  const end = length > 0 ? Math.min(table.length, offset + length) : table.length;
  if (offset + 16 + nGroups * 12 > end) return false;
  for (let g = 0; g < nGroups; g++) {
    if ((g & 0xff) === 0) ctx.throwIfAborted();
    const rec = offset + 16 + g * 12;
    const startCp = u32(table, rec);
    const endCp = u32(table, rec + 4);
    const startGid = u32(table, rec + 8);
    if (endCp < startCp) continue;
    const clampedEnd = Math.min(endCp, MAX_UNICODE);
    if (clampedEnd < startCp) continue;
    const rangeLen = clampedEnd - startCp + 1;
    const firstNonZeroCp = startGid === 0 ? startCp + 1 : startCp;
    const validCount = clampedEnd >= firstNonZeroCp ? clampedEnd - firstNonZeroCp + 1 : 0;
    if (validCount <= 0) continue;
    if (!acc.truncated && rangeLen <= MAX_SLOW_RANGE) {
      let cp = firstNonZeroCp;
      for (; cp <= clampedEnd; cp++) {
        if (acc.truncated) break;
        const gid = startGid + (cp - startCp);
        if (gid === 0) continue;
        addCodepoint(acc, cp);
      }
      if (cp <= clampedEnd) {
        // 循环因截断提前退出：从 cp 起的剩余码点 gid 均非零，直接估算计数
        addEstimatedCount(acc, clampedEnd - cp + 1);
        if (cp <= CJK_END && clampedEnd >= CJK_START) acc.hasCjk = true;
      }
    } else {
      if (!acc.truncated) {
        // 超大范围但尚未截断：只收集剩余模型容量，其余估算
        const room = MAX_MODEL_CODEPOINTS - acc.collected.length;
        const take = Math.min(room, validCount);
        for (let k = 0; k < take; k++) {
          if (acc.truncated) break;
          addCodepoint(acc, firstNonZeroCp + k);
        }
        const remain = validCount - take;
        if (remain > 0) {
          acc.truncated = true;
          addEstimatedCount(acc, remain);
        }
      } else {
        addEstimatedCount(acc, validCount);
      }
      if (firstNonZeroCp <= CJK_END && clampedEnd >= CJK_START) acc.hasCjk = true;
    }
  }
  return true;
}

/** 解析 cmap format 4（u16 分段）；仅当映射到 glyph != 0 时计入覆盖 */
function parseCmapFormat4(table: Uint8Array, offset: number, acc: CmapAccumulator, ctx: ParseContext): boolean {
  if (offset + 14 > table.length) return false;
  const length = u16(table, offset + 2);
  const segCount = u16(table, offset + 6) >> 1;
  if (segCount === 0) return true;
  const endArr = offset + 14;
  const startArr = endArr + segCount * 2 + 2; // 跳过 reservedPad
  const deltaArr = startArr + segCount * 2;
  const rangeArr = deltaArr + segCount * 2;
  const end = length > 0 ? Math.min(table.length, offset + length) : table.length;
  if (rangeArr + segCount * 2 > end) return false;
  for (let i = 0; i < segCount; i++) {
    if ((i & 0x3f) === 0) ctx.throwIfAborted();
    const endCode = u16(table, endArr + i * 2);
    const startCode = u16(table, startArr + i * 2);
    const idDelta = u16(table, deltaArr + i * 2);
    const idRangeOffset = u16(table, rangeArr + i * 2);
    if (startCode > endCode) continue;
    if (startCode === 0xffff && endCode === 0xffff) continue; // 哨兵段
    for (let cp = startCode; cp <= endCode; cp++) {
      let gid: number;
      if (idRangeOffset === 0) {
        gid = (cp + idDelta) & 0xffff;
      } else {
        const glyphAddr = rangeArr + i * 2 + idRangeOffset + (cp - startCode) * 2;
        if (glyphAddr + 2 > end) break;
        const glyph = u16(table, glyphAddr);
        if (glyph === 0) continue;
        gid = (glyph + idDelta) & 0xffff;
      }
      if (gid !== 0) addCodepoint(acc, cp);
    }
  }
  return true;
}

/** 解析 cmap 表：优先选择 format 12 子表，否则 format 4；没有可用子表返回 null */
function parseCmap(table: Uint8Array, ctx: ParseContext): CmapInfo | null {
  if (table.length < 4) return null;
  const numTables = u16(table, 2);
  const candidates: { format: number; offset: number; score: number }[] = [];
  for (let i = 0; i < numTables; i++) {
    const rec = 4 + i * 8;
    if (rec + 8 > table.length) break;
    const platformID = u16(table, rec);
    const encodingID = u16(table, rec + 2);
    const offset = u32(table, rec + 4);
    if (offset + 2 > table.length) continue;
    const subFormat = u16(table, offset);
    let score = -1;
    if (subFormat === 12) {
      if (platformID === 3 && encodingID === 10) score = 0;
      else if (platformID === 0) score = 1;
      else score = 5;
    } else if (subFormat === 4) {
      if (platformID === 3 && encodingID === 1) score = 10;
      else if (platformID === 0) score = 11;
      else score = 15;
    }
    if (score >= 0) candidates.push({ format: subFormat, offset, score });
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.score - b.score);
  for (let i = 0; i < candidates.length; i++) {
    const sub = candidates[i];
    const acc = createAccumulator();
    let ok = false;
    try {
      ok = sub.format === 12
        ? parseCmapFormat12(table, sub.offset, acc, ctx)
        : parseCmapFormat4(table, sub.offset, acc, ctx);
    } catch (err) {
      if (err instanceof OpenLoomFileViewerError) throw err;
      ok = false;
    }
    if (ok) return finalizeCmap(acc);
  }
  return null;
}

export function parseFont(buf: ArrayBuffer, ctx: ParseContext): FontDoc {
  ctx.throwIfAborted();
  const data = new Uint8Array(buf);
  const sniffed = sniffFont(data);
  if (!sniffed) {
    throw corrupt("不是有效的字体文件（文件头无法识别）");
  }

  let format: FontFormat;
  let tables: Map<string, Uint8Array>;
  if (sniffed === "woff") {
    // WOFF 容器内的 flavor 决定底层轮廓类型，但对模型而言格式标识保持 woff
    const parsedWoff = readWoffTables(data, ctx);
    format = "woff";
    tables = parsedWoff.tables;
  } else {
    const base = locateSfntBase(data);
    const parsedSfnt = readSfntTables(data, base, ctx);
    format = parsedSfnt.format;
    tables = parsedSfnt.tables;
  }

  ctx.progress(0.3, "读取字体表");
  ctx.throwIfAborted();

  const head = tables.get("head");
  if (!head) throw corrupt("字体缺少 head 表");
  const maxp = tables.get("maxp");
  if (!maxp) throw corrupt("字体缺少 maxp 表");
  const headInfo = parseHead(head);
  const numGlyphs = parseMaxp(maxp);

  ctx.progress(0.55, "解析字体名称");
  ctx.throwIfAborted();
  const nameTable = tables.get("name");
  let names: Record<number, string> = {};
  if (nameTable) names = parseNameTable(nameTable);
  else ctx.warn("font.name", "字体缺少 name 表，名称信息不可用");

  const os2 = parseOs2(tables.get("OS/2"));

  ctx.progress(0.75, "解析字符映射");
  ctx.throwIfAborted();
  const cmapTable = tables.get("cmap");
  let cmap: CmapInfo = { codepoints: [], codepointCount: 0, truncated: false, hasCjk: false };
  if (cmapTable) {
    const parsedCmap = parseCmap(cmapTable, ctx);
    if (parsedCmap) cmap = parsedCmap;
    else ctx.warn("font.cmap", "cmap 表没有可用的 Unicode 子表，字符覆盖信息不可用");
  } else {
    ctx.warn("font.cmap", "字体缺少 cmap 表，字符覆盖信息不可用");
  }

  ctx.throwIfAborted();
  ctx.progress(1, "解析完成");

  const family = names[NAME_FAMILY] || "";
  const subfamily = names[NAME_SUBFAMILY] || "";
  const fullName = names[NAME_FULL_NAME] || [family, subfamily].filter(Boolean).join(" ");

  const doc: FontDoc = {
    format,
    family,
    subfamily,
    fullName,
    version: names[NAME_VERSION] || "",
    copyright: names[NAME_COPYRIGHT],
    designer: names[NAME_DESIGNER],
    license: names[NAME_LICENSE],
    weightClass: os2.weightClass,
    weightLabel: os2.weightLabel,
    unitsPerEm: headInfo.unitsPerEm,
    numGlyphs,
    codepoints: cmap.codepoints,
    codepointCount: cmap.codepointCount,
    truncated: cmap.truncated,
    hasCjk: cmap.hasCjk,
    fontRevision: headInfo.fontRevision,
    xMin: headInfo.xMin,
    yMin: headInfo.yMin,
    xMax: headInfo.xMax,
    yMax: headInfo.yMax,
    ascender: os2.ascender,
    descender: os2.descender,
    data
  };
  return doc;
}
