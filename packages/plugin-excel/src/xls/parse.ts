import { OpenLoomFileViewerError, type CfbReader, type ParseContext } from "@open-loom.com/fileviewer-core";
import { builtinFormat, formatCellValue } from "../numfmt";
import { charsToPx, defaultDigitWidthPx } from "../colwidth";
import type {
  SheetCell,
  SheetCfRule,
  SheetChart,
  SheetComment,
  SheetConditionalFormatting,
  SheetData,
  SheetDataValidation,
  SheetDxfStyle,
  SheetFont,
  SheetImage,
  SheetMerge,
  SheetRichRun,
  SheetStyle,
  WorkbookDoc
} from "../model";
import {
  decodeRpn,
  parseCfHeader,
  parseCfRule,
  parseDvRecord,
  parseEscherBlips,
  parseEscherDrawing,
  parseEscherShapeAnchors,
  parseNoteRecord,
  parseObjRecord,
  parseTxoText,
  parseXfRecord,
  xlsIcvColor,
  type RpnDecodeOptions,
  type XlsBlip,
  type XlsDrawingMetrics,
  type XlsNote,
  type XlsRect,
  type XlsXf
} from "./records";
import {
  parseBiffCharts,
  parseExternSheets,
  type BiffChartRecord,
  type XlsChartArea,
  type XlsChartContext,
  type XlsExternSheet
} from "./chart";
import { fillChartRefData } from "../chartRef";
import { shiftFormulaRefs } from "../xlsx/parse";
import { evaluateWorkbookFormulas } from "../formula";

const CODEPAGE_LABELS: Record<number, string> = {
  874: "windows-874",
  932: "shift_jis",
  936: "gbk",
  949: "euc-kr",
  950: "big5",
  1250: "windows-1250",
  1251: "windows-1251",
  1252: "windows-1252",
  1253: "windows-1253",
  1254: "windows-1254",
  1255: "windows-1255",
  1256: "windows-1256",
  1257: "windows-1257",
  1258: "windows-1258",
  10000: "macintosh",
  65001: "utf-8"
};

/** BIFF 默认调色板（color index 8..63 与默认系统索引色一致） */
const DEFAULT_PALETTE = [
  "000000", "FFFFFF", "FF0000", "00FF00", "0000FF", "FFFF00", "FF00FF", "00FFFF",
  "000000", "FFFFFF", "FF0000", "00FF00", "0000FF", "FFFF00", "FF00FF", "00FFFF",
  "800000", "008000", "000080", "808000", "800080", "008080", "C0C0C0", "808080",
  "9999FF", "993366", "FFFFCC", "CCFFFF", "660066", "FF8080", "0066CC", "CCCCFF",
  "000080", "FF00FF", "FFFF00", "00FFFF", "800080", "800000", "008080", "0000FF",
  "00CCFF", "CCFFFF", "CCFFCC", "FFFF99", "99CCFF", "FF99CC", "CC99FF", "FFCC99",
  "3366FF", "33CCCC", "99CC00", "FFCC00", "FF9900", "FF6600", "666699", "969696",
  "003366", "339966", "003300", "333300", "993300", "993366", "333399", "333333"
];

const ERROR_CODES: Record<number, string> = {
  0x00: "#NULL!",
  0x07: "#DIV/0!",
  0x0f: "#VALUE!",
  0x17: "#REF!",
  0x1d: "#NAME?",
  0x24: "#NUM!",
  0x2a: "#N/A"
};

function readU16(b: Uint8Array, off: number): number {
  return ((b[off] | (b[off + 1] << 8)) & 0xffff) >>> 0;
}

function readU32(b: Uint8Array, off: number): number {
  return ((b[off] | (b[off + 1] << 8) | (b[off + 2] << 16) | (b[off + 3] << 24)) >>> 0);
}

function readF64(b: Uint8Array, off: number): number {
  if (off + 8 > b.length) return NaN;
  return new DataView(b.buffer, b.byteOffset + off, 8).getFloat64(0, true);
}

function decodeLatin1(data: Uint8Array, start: number, end: number): string {
  let out = "";
  const CHUNK = 4096;
  for (let i = start; i < end; i += CHUNK) {
    const part = data.subarray(i, Math.min(end, i + CHUNK));
    out += String.fromCharCode(...Array.from(part));
  }
  return out;
}

function decodeUtf16Le(data: Uint8Array, start: number, end: number): string {
  let out = "";
  const CHUNK = 4096;
  for (let i = start; i + 1 < end; i += CHUNK * 2) {
    const stop = Math.min(end - 1, i + CHUNK * 2);
    const codes: number[] = [];
    for (let k = i; k + 1 < stop + 1 && k + 1 < end; k += 2) {
      codes.push(data[k] | (data[k + 1] << 8));
    }
    out += String.fromCharCode(...codes);
  }
  return out;
}

function decodeCodepage(bytes: Uint8Array, codepage: number): string {
  const label = CODEPAGE_LABELS[codepage] ?? "windows-1252";
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    try {
      return new TextDecoder("windows-1252").decode(bytes);
    } catch {
      return decodeLatin1(bytes, 0, bytes.length);
    }
  }
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

/** 读取单记录内的 XLUnicodeString（BIFF8） */
function readXLUnicodeString(
  data: Uint8Array,
  off: number
): { text: string; next: number; runs?: { ich: number; ifnt: number }[] } {
  if (off + 3 > data.length) return { text: "", next: data.length };
  const cch = readU16(data, off);
  const flags = data[off + 2];
  const high = (flags & 0x01) !== 0;
  const rich = (flags & 0x08) !== 0;
  const ext = (flags & 0x04) !== 0;
  let p = off + 3;
  let cRun = 0;
  let cbExt = 0;
  if (rich) {
    if (p + 2 > data.length) return { text: "", next: data.length };
    cRun = readU16(data, p);
    p += 2;
  }
  if (ext) {
    if (p + 4 > data.length) return { text: "", next: data.length };
    cbExt = readU32(data, p);
    p += 4;
  }
  let text: string;
  if (high) {
    const end = Math.min(data.length, p + cch * 2);
    text = decodeUtf16Le(data, p, end);
    p = end;
  } else {
    const end = Math.min(data.length, p + cch);
    text = decodeLatin1(data, p, end);
    p = end;
  }
  const runs: { ich: number; ifnt: number }[] = [];
  for (let i = 0; i < cRun; i++) {
    if (p + 4 > data.length) break;
    runs.push({ ich: readU16(data, p), ifnt: readU16(data, p + 2) });
    p += 4;
  }
  p += cbExt;
  return { text, next: Math.min(p, data.length), runs: runs.length > 0 ? runs : undefined };
}

/** 跨 CONTINUE 记录的分块读取器（SST 用） */
class ChunkReader {
  private readonly chunks: Uint8Array[];
  private ci = 0;
  private pos = 0;

  constructor(chunks: Uint8Array[]) {
    this.chunks = chunks;
  }

  private normalize(): void {
    while (this.ci < this.chunks.length && this.pos >= this.chunks[this.ci].length) {
      this.ci++;
      this.pos = 0;
    }
  }

  eof(): boolean {
    this.normalize();
    return this.ci >= this.chunks.length;
  }

  u8(): number {
    this.normalize();
    if (this.ci >= this.chunks.length) return 0;
    return this.chunks[this.ci][this.pos++];
  }

  u16(): number {
    const lo = this.u8();
    const hi = this.u8();
    return (lo | (hi << 8)) >>> 0;
  }

  u32(): number {
    const a = this.u16();
    const b = this.u16();
    return (a | (b << 16)) >>> 0;
  }

  skip(n: number): void {
    let remaining = n;
    while (remaining > 0) {
      this.normalize();
      if (this.ci >= this.chunks.length) return;
      const avail = this.chunks[this.ci].length - this.pos;
      const take = Math.min(avail, remaining);
      this.pos += take;
      remaining -= take;
    }
  }

  /** 读取字符数据：跨块时下一块首字节为 grbit（重新声明压缩/非压缩） */
  private readChars(cch: number, highByte: boolean): string {
    let out = "";
    let remaining = cch;
    let high = highByte;
    while (remaining > 0) {
      if (this.ci >= this.chunks.length) break;
      const chunk = this.chunks[this.ci];
      if (this.pos >= chunk.length) {
        this.ci++;
        this.pos = 0;
        if (this.ci >= this.chunks.length) break;
        const flag = this.chunks[this.ci][this.pos++];
        high = (flag & 0x01) !== 0;
        continue;
      }
      const avail = chunk.length - this.pos;
      if (high) {
        const can = Math.min(remaining, Math.floor(avail / 2));
        if (can <= 0) {
          this.pos = chunk.length;
          continue;
        }
        const end = this.pos + can * 2;
        out += decodeUtf16Le(chunk, this.pos, end);
        this.pos = end;
        remaining -= can;
      } else {
        const can = Math.min(remaining, avail);
        out += decodeLatin1(chunk, this.pos, this.pos + can);
        this.pos += can;
        remaining -= can;
      }
    }
    return out;
  }

  /** SST 条目：XLUnicodeRichExtendedString（含 FormatRun 富文本段） */
  readRichString(): SstEntry {
    const cch = this.u16();
    const flags = this.u8();
    const high = (flags & 0x01) !== 0;
    const rich = (flags & 0x08) !== 0;
    const ext = (flags & 0x04) !== 0;
    let cRun = 0;
    let cbExt = 0;
    if (rich) cRun = this.u16();
    if (ext) cbExt = this.u32();
    const text = this.readChars(cch, high);
    const runs: { ich: number; ifnt: number }[] = [];
    for (let i = 0; i < cRun; i++) {
      const ich = this.u16();
      const ifnt = this.u16();
      runs.push({ ich, ifnt });
    }
    if (cbExt > 0) this.skip(cbExt);
    return { text, runs };
  }
}

interface SstEntry {
  text: string;
  /** FormatRun 列表：ich = 该段在文本中的起始字符下标，ifnt = 字体引用值（需经 xlsFontAt 换算） */
  runs: { ich: number; ifnt: number }[];
}

function parseSst(chunks: Uint8Array[]): SstEntry[] {
  const rd = new ChunkReader(chunks);
  rd.u32(); // 总引用数
  const unique = rd.u32();
  const out: SstEntry[] = [];
  for (let i = 0; i < unique && !rd.eof(); i++) {
    out.push(rd.readRichString());
  }
  return out;
}

interface XlsFont {
  name?: string;
  sizePt?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  color?: string;
}

/**
 * BIFF8 字体引用换算：FONT 列表中索引 4 被省略（0..3 为零基索引，第 5 个及以后按一基编号），
 * 因此引用值 >= 4 时需减 1 才能落到实际的 FONT 记录上（XF 的 fontId 与 SST FormatRun 的 ifnt 同规则）。
 */
function xlsFontAt(fonts: XlsFont[], ref: number): XlsFont | undefined {
  if (ref < 0) return undefined;
  return fonts[ref <= 3 ? ref : ref - 1];
}

/** 将 SST 富文本 FormatRun 切段并映射为模型层 SheetRichRun（至少一段带样式信息时才保留） */
function richRunsFromXls(
  fonts: XlsFont[],
  text: string,
  rawRuns: { ich: number; ifnt: number }[] | undefined
): SheetRichRun[] | undefined {
  if (!rawRuns || rawRuns.length === 0 || text.length === 0) return undefined;
  const sorted = rawRuns.length > 1 ? [...rawRuns].sort((a, b) => a.ich - b.ich) : rawRuns;
  const out: SheetRichRun[] = [];
  let styled = false;
  let cursor = 0;
  for (let i = 0; i < sorted.length; i++) {
    const start = Math.max(cursor, Math.min(sorted[i].ich, text.length));
    const end = i + 1 < sorted.length ? Math.max(start, Math.min(sorted[i + 1].ich, text.length)) : text.length;
    // FormatRun 只标注「从 ich 起的后续段」的字体：首个 run 之前的文本沿用单元格字体
    if (start > cursor) {
      out.push({ t: text.slice(cursor, start) });
      cursor = start;
    }
    if (end <= start) continue;
    cursor = end;
    const font = xlsFontAt(fonts, sorted[i].ifnt);
    const run: SheetRichRun = { t: text.slice(start, end) };
    if (font) {
      if (font.color) {
        run.color = font.color;
        styled = true;
      }
      if (font.bold) {
        run.bold = true;
        styled = true;
      }
      if (font.italic) {
        run.italic = true;
        styled = true;
      }
      if (font.underline) {
        run.underline = true;
        styled = true;
      }
      if (font.name) {
        run.font = font.name;
        styled = true;
      }
      if (font.sizePt) {
        run.sizePt = font.sizePt;
        styled = true;
      }
    }
    out.push(run);
  }
  if (cursor < text.length) out.push({ t: text.slice(cursor) });
  return styled && out.length > 0 ? out : undefined;
}

function parseFontRecord(data: Uint8Array, biff8: boolean, codepage: number, palette: string[]): XlsFont {
  const font: XlsFont = {};
  if (data.length < 14) return font;
  const dyHeight = readU16(data, 0);
  const grbit = readU16(data, 2);
  const icv = readU16(data, 4);
  const bls = readU16(data, 6);
  const uls = data[10];
  if (dyHeight > 0) font.sizePt = dyHeight / 20;
  font.bold = bls >= 600 || (grbit & 0x01) !== 0;
  font.italic = (grbit & 0x02) !== 0;
  font.underline = uls > 0;
  if (icv !== 0x7fff) {
    const color = xlsIcvColor(icv, palette);
    if (color) font.color = color;
  }
  const nameOff = biff8 ? 14 : 13;
  if (nameOff < data.length) {
    const cch = data[nameOff];
    if (cch > 0) {
      if (biff8) {
        const flags = data[nameOff + 1] ?? 0;
        const start = nameOff + 2;
        if ((flags & 0x01) !== 0) font.name = decodeUtf16Le(data, start, Math.min(data.length, start + cch * 2));
        else font.name = decodeLatin1(data, start, Math.min(data.length, start + cch));
      } else {
        font.name = decodeCodepage(data.subarray(nameOff + 1, Math.min(data.length, nameOff + 1 + cch)), codepage);
      }
    }
  }
  return font;
}

/** 单元格 XF 若引用样式 XF 父级且未显式设置某组属性，则从父样式继承该组 */
function resolveXf(xf: XlsXf, xfs: XlsXf[]): XlsXf {
  if (xf.isStyle) return xf;
  const parent = xfs[xf.parentIdx];
  if (!parent || !parent.isStyle) return xf;
  const out: XlsXf = { ...xf };
  if (!xf.applyNum) out.numFmtId = parent.numFmtId;
  if (!xf.applyFont) out.fontId = parent.fontId;
  if (!xf.applyAlc) {
    out.alignH = parent.alignH;
    out.alignV = parent.alignV;
    out.wrap = parent.wrap;
    out.rotation = parent.rotation;
    out.indent = parent.indent;
  }
  if (!xf.applyBdr) out.border = parent.border;
  if (!xf.applyPat) out.fill = parent.fill;
  return out;
}

function decodeRk(rk: number): number {
  const isDiv100 = (rk & 1) !== 0;
  const isInt = (rk & 2) !== 0;
  let v: number;
  if (isInt) {
    v = rk >> 2;
  } else {
    const buf = new ArrayBuffer(8);
    const dv = new DataView(buf);
    dv.setUint32(0, 0, true);
    dv.setUint32(4, (rk & 0xfffffffc) >>> 0, true);
    v = dv.getFloat64(0, true);
  }
  return isDiv100 ? v / 100 : v;
}

interface ParsedXlsStyles {
  styles: SheetStyle[];
  formats: (string | undefined)[];
  /** 工作簿默认字体（FONT 记录 0，决定列宽换算的 MDW） */
  defaultFont?: SheetFont;
}

interface BoundSheet {
  name: string;
  offset: number;
  type: number;
  visible: number;
}

function parseXlsSheet(
  stream: Uint8Array,
  start: number,
  name: string,
  sst: SstEntry[],
  fonts: XlsFont[],
  parsedStyles: ParsedXlsStyles,
  date1904: boolean,
  biff8: boolean,
  codepage: number,
  ctx: ParseContext,
  blips: (XlsBlip | undefined)[],
  dxfs: SheetDxfStyle[],
  palette: string[],
  chartCtx: XlsChartContext
): SheetData {
  const rows: Record<number, Record<number, SheetCell>> = {};
  const rowHeights: Record<number, number> = {};
  const colWidths: Record<number, number> = {};
  const hiddenRows: number[] = [];
  const hiddenCols: number[] = [];
  const merges: SheetMerge[] = [];
  const images: SheetImage[] = [];
  const charts: SheetChart[] = [];
  const chartSubstreams: BiffChartRecord[][] = [];
  const notes: XlsNote[] = [];
  const comments: SheetComment[] = [];
  const conditionalFormats: SheetConditionalFormatting[] = [];
  const dataValidations: SheetDataValidation[] = [];
  const txoTexts: { objectId?: number; text: string }[] = [];
  const drawingStreams: Uint8Array[][] = [];
  let pendingCommentObjId: number | undefined;
  let cfCurrent: SheetConditionalFormatting | null = null;
  let cfRemaining = 0;
  let cfPriority = 0;
  let freezeFlag = false;
  let freezeNoSplit = false;
  let paneX = 0;
  let paneY = 0;
  let paneTopRow = 0;
  let paneLeftCol = 0;
  let maxRow = -1;
  let maxCol = -1;
  let defRowTwips = 300;
  let defColChars = 8.43;
  let defColExplicit = false;
  // rgce 解码选项：跨表引用由 ixti 经 EXTERNSHEET 映射到表名
  const rpnOpts: RpnDecodeOptions = {
    sheetNameOf: (ixti: number) => {
      const ext = chartCtx.externSheets[ixti];
      if (!ext) return undefined;
      return chartCtx.sheetNames[ext.firstSheet];
    },
    biff5: !biff8,
    decodeByteString: (bytes: Uint8Array) => decodeCodepage(bytes, codepage)
  };
  const sharedSlots: Array<{ r: number; c: number; base: { row: number; col: number } }> = [];
  const mdw = defaultDigitWidthPx(parsedStyles.defaultFont);

  const putCell = (r: number, c: number, cell: SheetCell): void => {
    if (r < 0 || c < 0) return;
    if (!rows[r]) rows[r] = {};
    rows[r][c] = cell;
    if (r > maxRow) maxRow = r;
    if (c > maxCol) maxCol = c;
  };
  const styleIndexOf = (xfIdx: number): number => (xfIdx < parsedStyles.styles.length ? xfIdx : 0);
  const fmtOf = (xfIdx: number): string | undefined =>
    xfIdx < parsedStyles.formats.length ? parsedStyles.formats[xfIdx] : parsedStyles.formats[0];
  const numberCell = (r: number, c: number, xfIdx: number, value: number): void => {
    const fmt = fmtOf(xfIdx);
    const cell: SheetCell = { v: formatCellValue(value, fmt, { date1904 }), type: "n", raw: value };
    const s = styleIndexOf(xfIdx);
    if (s > 0) cell.s = s;
    putCell(r, c, cell);
  };
  const stringCell = (
    r: number,
    c: number,
    xfIdx: number,
    text: string,
    rawRuns?: { ich: number; ifnt: number }[]
  ): void => {
    const fmt = fmtOf(xfIdx);
    const v = formatCellValue(text, fmt, { date1904 });
    const cell: SheetCell = { v, type: "s" };
    const s = styleIndexOf(xfIdx);
    if (s > 0) cell.s = s;
    // 富文本片段：仅当格式化未改变文本时保留（与原文本下标对齐）
    if (v === text) {
      const runs = richRunsFromXls(fonts, text, rawRuns);
      if (runs) cell.runs = runs;
    }
    putCell(r, c, cell);
  };

  let pos = start;
  let bofSeen = false;
  let pendingFormulaCell: SheetCell | null = null;
  let pendingFormulaRC: { r: number; c: number } | null = null;
  let guard = 0;

  while (pos + 4 <= stream.length) {
    if ((++guard & 0x7ff) === 0) ctx.throwIfAborted();
    const id = readU16(stream, pos);
    const len = readU16(stream, pos + 2);
    const dataStart = pos + 4;
    const dataEnd = Math.min(dataStart + len, stream.length);
    const data = stream.subarray(dataStart, dataEnd);
    pos = dataStart + len;

    if (!bofSeen) {
      if (id !== 0x0809) throw new OpenLoomFileViewerError("CORRUPT", `工作表 ${name} 子流缺少 BOF 记录`);
      bofSeen = true;
      continue;
    }
    if (id === 0x000a) break; // EOF
    switch (id) {
      case 0x0203: {
        // NUMBER
        if (data.length < 14) break;
        numberCell(readU16(data, 0), readU16(data, 2), readU16(data, 4), readF64(data, 6));
        break;
      }
      case 0x027e: {
        // RK
        if (data.length < 10) break;
        numberCell(readU16(data, 0), readU16(data, 2), readU16(data, 4), decodeRk(readU32(data, 6)));
        break;
      }
      case 0x00bd: {
        // MULRK
        if (data.length < 12) break;
        const r = readU16(data, 0);
        const colFirst = readU16(data, 2);
        const n = Math.floor((data.length - 6) / 6);
        for (let i = 0; i < n; i++) {
          const off = 4 + i * 6;
          if (off + 6 > data.length - 2) break;
          const xf = readU16(data, off);
          const rk = readU32(data, off + 2);
          numberCell(r, colFirst + i, xf, decodeRk(rk));
        }
        break;
      }
      case 0x0201: {
        // BLANK：带样式空单元格（支撑填充/边框显示）
        if (data.length < 6) break;
        const r = readU16(data, 0);
        const c = readU16(data, 2);
        const s = styleIndexOf(readU16(data, 4));
        if (s > 0) putCell(r, c, { v: "", s });
        break;
      }
      case 0x00be: {
        // MULBLANK
        if (data.length < 8) break;
        const r = readU16(data, 0);
        const colFirst = readU16(data, 2);
        const n = Math.floor((data.length - 6) / 2);
        for (let i = 0; i < n; i++) {
          const off = 4 + i * 2;
          if (off + 2 > data.length - 2) break;
          const s = styleIndexOf(readU16(data, off));
          if (s > 0) putCell(r, colFirst + i, { v: "", s });
        }
        break;
      }
      case 0x00fd: {
        // LABELSST
        if (data.length < 10) break;
        const r = readU16(data, 0);
        const c = readU16(data, 2);
        const xf = readU16(data, 4);
        const isst = readU32(data, 6);
        const entry = sst[isst];
        stringCell(r, c, xf, entry?.text ?? "", entry?.runs);
        break;
      }
      case 0x0204: // LABEL
      case 0x00d6: {
        // RSTRING
        if (data.length < 8) break;
        const r = readU16(data, 0);
        const c = readU16(data, 2);
        const xf = readU16(data, 4);
        let text: string;
        let rawRuns: { ich: number; ifnt: number }[] | undefined;
        if (biff8) {
          const str = readXLUnicodeString(data, 6);
          text = str.text;
          rawRuns = str.runs;
        } else {
          const cch = readU16(data, 6);
          text = decodeCodepage(data.subarray(8, Math.min(data.length, 8 + cch)), codepage);
        }
        stringCell(r, c, xf, text, rawRuns);
        break;
      }
      case 0x0205: {
        // BOOLERR
        if (data.length < 8) break;
        const r = readU16(data, 0);
        const c = readU16(data, 2);
        const xf = readU16(data, 4);
        const val = data[6];
        const isErr = data[7];
        let text: string;
        if (isErr) text = ERROR_CODES[val] ?? "#ERROR!";
        else text = val ? "TRUE" : "FALSE";
        const cell: SheetCell = { v: text, type: isErr ? "e" : "b" };
        const s = styleIndexOf(xf);
        if (s > 0) cell.s = s;
        putCell(r, c, cell);
        break;
      }
      case 0x0006: {
        // FORMULA：解析缓存结果 + rgce 公式（ptgExp 共享公式从格挂起）
        if (data.length < 20) break;
        const r = readU16(data, 0);
        const c = readU16(data, 2);
        const xf = readU16(data, 4);
        let formulaText: string | undefined;
        if (data.length >= 22) {
          const cce = readU16(data, 20);
          if (cce > 0 && 22 + cce <= data.length) {
            const decoded = decodeRpn(data.subarray(22, 22 + cce), rpnOpts);
            if (decoded.shared) sharedSlots.push({ r, c, base: decoded.shared });
            else formulaText = decoded.formula;
          }
        }
        const res = data.subarray(6, 14);
        let cell: SheetCell | undefined;
        if (res[6] === 0xff && res[7] === 0xff) {
          const kind = res[2] | (res[3] << 8);
          if (kind === 0) {
            // 字符串结果：值在随后的 STRING 记录
            cell = { v: "", type: "str" };
            pendingFormulaCell = cell;
            pendingFormulaRC = { r, c };
          } else if (kind === 1) {
            cell = { v: res[0] ? "TRUE" : "FALSE", type: "b" };
          } else if (kind === 2) {
            cell = { v: ERROR_CODES[res[0]] ?? "#ERROR!", type: "e" };
          }
          // kind === 3：空串，忽略
        } else {
          const value = readF64(res, 0);
          const fmt = fmtOf(xf);
          cell = { v: formatCellValue(value, fmt, { date1904 }), type: "n", raw: value };
        }
        if (cell) {
          if (formulaText) cell.f = formulaText;
          const s = styleIndexOf(xf);
          if (s > 0) cell.s = s;
          putCell(r, c, cell);
        }
        break;
      }
      case 0x0207: {
        // STRING（FORMULA 字符串结果）
        if (pendingFormulaCell) {
          let text: string;
          if (biff8) text = readXLUnicodeString(data, 0).text;
          else {
            const cch = readU16(data, 0);
            text = decodeCodepage(data.subarray(2, Math.min(data.length, 2 + cch)), codepage);
          }
          pendingFormulaCell.v = text;
          if (pendingFormulaRC) {
            const { r, c } = pendingFormulaRC;
            if (rows[r]) rows[r][c] = pendingFormulaCell;
          }
        }
        pendingFormulaCell = null;
        pendingFormulaRC = null;
        break;
      }
      case 0x00e5: {
        // MERGEDCELLS
        if (data.length < 2) break;
        const cnt = readU16(data, 0);
        for (let i = 0; i < cnt; i++) {
          const off = 2 + i * 8;
          if (off + 8 > data.length) break;
          const r1 = readU16(data, off);
          const r2 = readU16(data, off + 2);
          const c1 = readU16(data, off + 4);
          const c2 = readU16(data, off + 6);
          merges.push({
            r1: Math.min(r1, r2),
            c1: Math.min(c1, c2),
            r2: Math.max(r1, r2),
            c2: Math.max(c1, c2)
          });
          if (Math.max(r1, r2) > maxRow) maxRow = Math.max(r1, r2);
          if (Math.max(c1, c2) > maxCol) maxCol = Math.max(c1, c2);
        }
        break;
      }
      case 0x0208: {
        // ROW
        if (data.length < 14) break;
        const r = readU16(data, 0);
        const height = readU16(data, 6);
        const grbit = readU16(data, 12);
        if (height > 0) rowHeights[r] = Math.max(1, Math.round(height / 15));
        if ((grbit & 0x20) !== 0) hiddenRows.push(r);
        break;
      }
      case 0x007d: {
        // COLINFO
        if (data.length < 10) break;
        const c1 = readU16(data, 0);
        const c2 = Math.min(readU16(data, 2), 255);
        const width = readU16(data, 4);
        const grbit = readU16(data, 8);
        const wpx = width > 0 ? charsToPx(width / 256, mdw) : 0;
        const hidden = (grbit & 0x01) !== 0;
        for (let cc = c1; cc <= c2; cc++) {
          if (wpx > 0) colWidths[cc] = wpx;
          if (hidden) hiddenCols.push(cc);
        }
        break;
      }
      case 0x0055: {
        // DEFCOLWIDTH
        if (data.length < 2) break;
        const w = readU16(data, 0);
        if (w > 0) {
          defColChars = w;
          defColExplicit = true;
        }
        break;
      }
      case 0x0099: {
        // STANDARDWIDTH
        if (data.length < 2) break;
        const w = readU16(data, 0);
        if (w > 0) {
          defColChars = w / 256;
          defColExplicit = true;
        }
        break;
      }
      case 0x0225: {
        // DEFAULTROWHEIGHT
        if (data.length < 4) break;
        const h = readU16(data, 2);
        if (h > 0) defRowTwips = h;
        break;
      }
      case 0x023e: {
        // WINDOW2：冻结窗格标志
        if (data.length < 2) break;
        const grbit = readU16(data, 0);
        freezeFlag = (grbit & 0x0008) !== 0;
        freezeNoSplit = (grbit & 0x0100) !== 0;
        break;
      }
      case 0x0041: {
        // PANE：x/y 为分界（列/行数），topRow/leftColumn 为右下窗格首行/首列
        if (data.length < 4) break;
        paneX = readU16(data, 0);
        paneY = readU16(data, 2);
        if (data.length >= 8) {
          paneTopRow = readU16(data, 4);
          paneLeftCol = readU16(data, 6);
        }
        break;
      }
      case 0x001c: {
        // NOTE：批注位置与作者
        const note = parseNoteRecord(data, biff8, codepage);
        if (note) notes.push(note);
        break;
      }
      case 0x005d: {
        // OBJ：对象类型（0x19=批注，8=图片）
        const obj = parseObjRecord(data);
        pendingCommentObjId = obj && obj.objectType === 0x19 ? obj.objectId : undefined;
        break;
      }
      case 0x01b6: {
        // TXO：批注文本对象，正文在其后的 CONTINUE 记录中
        const conts: Uint8Array[] = [];
        while (pos + 4 <= stream.length && readU16(stream, pos) === 0x003c) {
          const nlen = readU16(stream, pos + 2);
          conts.push(stream.subarray(pos + 4, Math.min(pos + 4 + nlen, stream.length)));
          pos += 4 + nlen;
        }
        const text = parseTxoText(data, conts, {
          biff8,
          decodeByteString: (bytes: Uint8Array) => decodeCodepage(bytes, codepage)
        });
        if (pendingCommentObjId !== undefined) {
          txoTexts.push({ objectId: pendingCommentObjId, text });
          pendingCommentObjId = undefined;
        }
        break;
      }
      case 0x01b0: {
        // CONDFMT / CFHeader（Excel 5.0/95 无此记录，BIFF5 忽略）
        if (!biff8) break;
        const header = parseCfHeader(data);
        if (header && header.ranges.length > 0 && header.numRules > 0) {
          cfCurrent = { ranges: header.ranges, rules: [] };
          cfRemaining = header.numRules;
          conditionalFormats.push(cfCurrent);
        } else {
          cfCurrent = null;
          cfRemaining = 0;
        }
        break;
      }
      case 0x01b1: {
        // CF 规则（BIFF5 无此记录）
        if (!biff8) break;
        if (cfRemaining > 0 && cfCurrent) {
          cfRemaining--;
          const parsed = parseCfRule(data, palette, rpnOpts);
          if (parsed) {
            const rule: SheetCfRule = { ...parsed.rule, priority: ++cfPriority };
            if (parsed.dxf) {
              rule.dxfId = dxfs.length;
              dxfs.push(parsed.dxf);
            }
            cfCurrent.rules.push(rule);
          }
        }
        break;
      }
      case 0x01be: {
        // DV 数据验证（Excel 5.0/95 无此记录，BIFF5 忽略）
        if (!biff8) break;
        const dv = parseDvRecord(data, rpnOpts);
        if (dv) dataValidations.push(dv);
        break;
      }
      case 0x0809: {
        // 工作表内嵌图表子流：BOF（dt=0x0020）起至 EOF，收集图表记录
        if (data.length >= 4 && readU16(data, 2) === 0x0020) {
          const recs: BiffChartRecord[] = [];
          while (pos + 4 <= stream.length) {
            const cid = readU16(stream, pos);
            const clen = readU16(stream, pos + 2);
            const cstart = pos + 4;
            const cend = Math.min(cstart + clen, stream.length);
            const cdata = stream.subarray(cstart, cend);
            pos = cstart + clen;
            if (cid === 0x000a) break;
            recs.push({ sid: cid, data: cdata });
          }
          chartSubstreams.push(recs);
        }
        break;
      }
      case 0x00ec: {
        // MSODRAWING + CONTINUE：工作表绘图层
        const chunks: Uint8Array[] = [data];
        while (pos + 4 <= stream.length && readU16(stream, pos) === 0x003c) {
          const nlen = readU16(stream, pos + 2);
          chunks.push(stream.subarray(pos + 4, Math.min(pos + 4 + nlen, stream.length)));
          pos += 4 + nlen;
        }
        drawingStreams.push(chunks);
        break;
      }
      case 0x002f: {
        // FILEPASS
        throw new OpenLoomFileViewerError("ENCRYPTED", "工作簿已加密，暂不支持预览");
      }
      default:
        break;
    }
  }

  // 共享公式：ptgExp 从格按主格公式平移相对引用后回填
  for (const slot of sharedSlots) {
    const master = rows[slot.base.row]?.[slot.base.col];
    if (!master || master.f === undefined) continue;
    const target = rows[slot.r]?.[slot.c];
    if (!target) continue;
    target.fType = "shared";
    target.f = shiftFormulaRefs(master.f, slot.r - slot.base.row, slot.c - slot.base.col);
  }

  // 显式声明的默认列宽按默认字体 MDW 换算；未声明时沿用 Excel 缺省 8.43 字符 × MDW + 5px 内边距
  const defaultColWidthPx = (defColExplicit ? charsToPx(defColChars, mdw) : Math.round(defColChars * mdw + 5)) || 64;
  const defaultRowHeightPx = Math.max(1, Math.round(defRowTwips / 15)) || 20;

  // 批注：NOTE 定位 + OBJ/TXO 文本（先按 shapeId 匹配对象 ID，匹配不到按记录顺序兜底）
  if (notes.length > 0) {
    const usedTxo = new Set<number>();
    for (const n of notes) {
      let idx = txoTexts.findIndex((t, i) => !usedTxo.has(i) && t.objectId === n.shapeId);
      if (idx < 0) idx = txoTexts.findIndex((_, i) => !usedTxo.has(i));
      let text = "";
      if (idx >= 0) {
        usedTxo.add(idx);
        text = txoTexts[idx].text;
      }
      comments.push({ r: n.row, c: n.col, author: n.author, text });
    }
  }

  // 绘图层：Escher SpContainer 中 FOPT pib + ClientAnchor → SheetImage；无 pib 形状的锚点作为内嵌图表候选
  const chartAnchors: XlsRect[] = [];
  if (drawingStreams.length > 0) {
    const metrics: XlsDrawingMetrics = {
      colX(c: number): number {
        let x = 0;
        const lim = Math.min(c, 16384);
        for (let i = 0; i < lim; i++) x += colWidths[i] ?? defaultColWidthPx;
        return x;
      },
      colW(c: number): number {
        return colWidths[c] ?? defaultColWidthPx;
      },
      rowY(r: number): number {
        let y = 0;
        const lim = Math.min(r, 1048576);
        for (let i = 0; i < lim; i++) y += rowHeights[i] ?? defaultRowHeightPx;
        return y;
      },
      rowH(r: number): number {
        return rowHeights[r] ?? defaultRowHeightPx;
      }
    };
    for (const chunks of drawingStreams) {
      const buf = concatBytes(chunks);
      if (blips.length > 1) {
        for (const img of parseEscherDrawing(buf, blips, metrics)) images.push(img);
      }
      for (const rect of parseEscherShapeAnchors(buf, metrics)) chartAnchors.push(rect);
    }
  }

  // 内嵌图表：图表子流 → ChartSpec，位置优先取绘图锚点，其次 ChartRecord，最后默认矩形
  if (chartSubstreams.length > 0) {
    const reported = new Set<string>();
    let chartIndex = 0;
    for (const recs of chartSubstreams) {
      for (const parsed of parseBiffCharts(recs, chartCtx)) {
        for (const issue of parsed.spec.issues ?? []) {
          if (reported.has(issue.code)) continue;
          reported.add(issue.code);
          ctx.warn(issue.code, issue.message);
        }
        const rect = chartAnchors[chartIndex] ?? pickChartRect(parsed.rect);
        chartIndex++;
        charts.push({ x: rect.x, y: rect.y, w: rect.w, h: rect.h, spec: parsed.spec, anchor: "twoCell" });
      }
    }
  }

  const sheet: SheetData = {
    name,
    rows,
    defaultColWidthPx,
    defaultRowHeightPx,
    maxRow: Math.max(0, maxRow),
    maxCol: Math.max(0, maxCol)
  };
  if (Object.keys(rowHeights).length > 0) sheet.rowHeights = rowHeights;
  if (Object.keys(colWidths).length > 0) sheet.colWidths = colWidths;
  if (hiddenRows.length > 0) sheet.hiddenRows = hiddenRows;
  if (hiddenCols.length > 0) sheet.hiddenCols = hiddenCols;
  if (merges.length > 0) sheet.merges = merges;
  if (freezeFlag && freezeNoSplit) {
    const rowsFrozen = paneTopRow > 0 ? paneTopRow : paneY <= 1024 ? paneY : 0;
    const colsFrozen = paneLeftCol > 0 ? paneLeftCol : paneX <= 1024 ? paneX : 0;
    if (rowsFrozen > 0 || colsFrozen > 0) sheet.freeze = { rows: rowsFrozen, cols: colsFrozen };
  }
  if (images.length > 0) sheet.images = images;
  if (charts.length > 0) sheet.charts = charts;
  if (comments.length > 0) sheet.comments = comments;
  const cfWithRules = conditionalFormats.filter(c => c.rules.length > 0);
  if (cfWithRules.length > 0) sheet.conditionalFormats = cfWithRules;
  if (dataValidations.length > 0) sheet.dataValidations = dataValidations;
  return sheet;
}

/** 内嵌图表锚点兜底：ChartRecord 的位置/尺寸像像素尺寸时采用，否则用默认矩形 */
function pickChartRect(rect: XlsChartArea | undefined): XlsRect {
  if (
    rect &&
    rect.x >= 0 &&
    rect.y >= 0 &&
    rect.w >= 20 &&
    rect.h >= 20 &&
    rect.w <= 4000 &&
    rect.h <= 4000
  ) {
    return rect;
  }
  return { x: 0, y: 0, w: 360, h: 240 };
}

/** 解析图表工作表（BOUNDSHEET.dt=2）：图表子流记录 → 整页 ChartSpec */
function parseXlsChartSheet(
  stream: Uint8Array,
  start: number,
  name: string,
  ctx: ParseContext,
  chartCtx: XlsChartContext
): SheetData {
  const records: BiffChartRecord[] = [];
  let pos = start;
  let bofSeen = false;
  let guard = 0;
  while (pos + 4 <= stream.length) {
    if ((++guard & 0x7ff) === 0) ctx.throwIfAborted();
    const id = readU16(stream, pos);
    const len = readU16(stream, pos + 2);
    const dataStart = pos + 4;
    const dataEnd = Math.min(dataStart + len, stream.length);
    const data = stream.subarray(dataStart, dataEnd);
    pos = dataStart + len;
    if (!bofSeen) {
      if (id !== 0x0809) break;
      bofSeen = true;
      continue;
    }
    if (id === 0x000a) break; // EOF
    records.push({ sid: id, data });
  }
  const sheet: SheetData = {
    name,
    rows: {},
    defaultColWidthPx: 64,
    defaultRowHeightPx: 20,
    maxRow: 0,
    maxCol: 0
  };
  const first = parseBiffCharts(records, chartCtx)[0];
  if (!first) {
    ctx.warn("chart.data", `图表工作表 ${name} 中没有可解析的图表定义`);
    return sheet;
  }
  for (const issue of first.spec.issues ?? []) ctx.warn(issue.code, issue.message);
  sheet.chartSheet = first.spec;
  return sheet;
}

/** 解析 xls（BIFF8 / BIFF5）工作簿 */
export function parseXls(cfb: CfbReader, ctx: ParseContext): WorkbookDoc {
  const stream = cfb.bytes(cfb.has("Workbook") ? "Workbook" : "Book");
  if (stream.length < 8) throw new OpenLoomFileViewerError("CORRUPT", "xls 工作簿流为空");

  let biff8 = cfb.has("Workbook");
  let codepage = 1252;
  let date1904 = false;
  const palette = [...DEFAULT_PALETTE];
  const boundSheets: BoundSheet[] = [];
  const formats = new Map<number, string>();
  const xfs: XlsXf[] = [];
  const fonts: XlsFont[] = [];
  const drawingGroupChunks: Uint8Array[] = [];
  const externSheetChunks: Uint8Array[][] = [];
  let sst: SstEntry[] = [];

  let pos = 0;
  let seenBof = false;
  let guard = 0;
  while (pos + 4 <= stream.length) {
    if ((++guard & 0x7ff) === 0) ctx.throwIfAborted();
    const id = readU16(stream, pos);
    const len = readU16(stream, pos + 2);
    const dataStart = pos + 4;
    const dataEnd = Math.min(dataStart + len, stream.length);
    const data = stream.subarray(dataStart, dataEnd);
    pos = dataStart + len;

    if (!seenBof) {
      if (id !== 0x0809) throw new OpenLoomFileViewerError("CORRUPT", "不是有效的 Excel 二进制工作簿（缺少 BOF 记录）");
      seenBof = true;
      if (data.length >= 4) {
        const vers = readU16(data, 0);
        biff8 = vers >= 0x0600;
        const dt = readU16(data, 2);
        if (dt !== 0x0005) throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "暂不支持该 BIFF 子流类型");
      }
      continue;
    }
    if (id === 0x000a) break; // 全局子流结束（EOF）

    switch (id) {
      case 0x0042:
        // CODEPAGE
        if (data.length >= 2) codepage = readU16(data, 0);
        break;
      case 0x0022:
        // DATEMODE
        if (data.length >= 2) date1904 = readU16(data, 0) === 1;
        break;
      case 0x0085: {
        // BOUNDSHEET
        if (data.length < 7) break;
        const offset = readU32(data, 0);
        const hsState = data[4] & 0x03;
        const type = data[5];
        const cch = data[6];
        let name: string;
        if (biff8) {
          const flags = data[7] ?? 0;
          const start = 8;
          if ((flags & 0x01) !== 0) name = decodeUtf16Le(data, start, Math.min(data.length, start + cch * 2));
          else name = decodeLatin1(data, start, Math.min(data.length, start + cch));
        } else {
          name = decodeCodepage(data.subarray(7, Math.min(data.length, 7 + cch)), codepage);
        }
        boundSheets.push({ name: name || `Sheet${boundSheets.length + 1}`, offset, type, visible: hsState });
        break;
      }
      case 0x041e: {
        // FORMAT
        if (data.length < 4) break;
        const ifmt = readU16(data, 0);
        let code: string;
        if (biff8) code = readXLUnicodeString(data, 2).text;
        else {
          const cch = readU16(data, 2);
          const end = cch > 0 && 4 + cch <= data.length ? 4 + cch : data.length;
          code = decodeCodepage(data.subarray(4, end), codepage);
        }
        if (code) formats.set(ifmt, code);
        break;
      }
      case 0x00e0:
        // XF（样式 XF / 单元格 XF 统一记录，后续按父链继承）
        xfs.push(parseXfRecord(data, biff8, palette));
        break;
      case 0x0031:
        // FONT
        fonts.push(parseFontRecord(data, biff8, codepage, palette));
        break;
      case 0x0092: {
        // PALETTE
        if (data.length < 2) break;
        const ccv = readU16(data, 0);
        for (let i = 0; i < ccv; i++) {
          const off = 2 + i * 4;
          if (off + 4 > data.length) break;
          const hex = (n: number): string => n.toString(16).padStart(2, "0").toUpperCase();
          palette[8 + i] = hex(data[off + 2]) + hex(data[off + 1]) + hex(data[off]);
        }
        break;
      }
      case 0x00fc: {
        // SST + CONTINUE
        const chunks: Uint8Array[] = [data];
        while (pos + 4 <= stream.length) {
          const nid = readU16(stream, pos);
          const nlen = readU16(stream, pos + 2);
          if (nid !== 0x003c) break;
          chunks.push(stream.subarray(pos + 4, Math.min(pos + 4 + nlen, stream.length)));
          pos += 4 + nlen;
        }
        try {
          sst = parseSst(chunks);
        } catch {
          ctx.warn("xls.sst", "共享字符串表解析异常，部分文本可能缺失");
          sst = [];
        }
        break;
      }
      case 0x0017: {
        // EXTERNSHEET + CONTINUE：图表数据引用公式的 ixti → 工作表映射
        const chunks: Uint8Array[] = [data];
        while (pos + 4 <= stream.length) {
          const nid = readU16(stream, pos);
          const nlen = readU16(stream, pos + 2);
          if (nid !== 0x003c) break;
          chunks.push(stream.subarray(pos + 4, Math.min(pos + 4 + nlen, stream.length)));
          pos += 4 + nlen;
        }
        externSheetChunks.push(chunks);
        break;
      }
      case 0x00eb: {
        // MSODRAWINGGROUP + CONTINUE：全局图片BLIP仓库
        drawingGroupChunks.push(data);
        while (pos + 4 <= stream.length) {
          const nid = readU16(stream, pos);
          const nlen = readU16(stream, pos + 2);
          if (nid !== 0x003c) break;
          drawingGroupChunks.push(stream.subarray(pos + 4, Math.min(pos + 4 + nlen, stream.length)));
          pos += 4 + nlen;
        }
        break;
      }
      case 0x002f:
        // FILEPASS
        throw new OpenLoomFileViewerError("ENCRYPTED", "工作簿已加密，暂不支持预览");
      default:
        break;
    }
  }

  if (!seenBof) throw new OpenLoomFileViewerError("CORRUPT", "xls 工作簿流中没有 BOF 记录");

  // 构建样式表（按 XF 记录顺序，单元格 XF 继承样式 XF 父级）
  const resolvedXfs = xfs.map(x => resolveXf(x, xfs));
  const styles: SheetStyle[] = resolvedXfs.map(xf => {
    const st: SheetStyle = {};
    const font = xlsFontAt(fonts, xf.fontId);
    if (font) {
      const f: SheetFont = {};
      if (font.name) f.name = font.name;
      if (font.sizePt) f.sizePt = font.sizePt;
      if (font.bold) f.bold = true;
      if (font.italic) f.italic = true;
      if (font.underline) f.underline = true;
      if (font.color) f.color = font.color;
      if (Object.keys(f).length > 0) st.font = f;
    }
    if (xf.fill !== undefined) st.fill = xf.fill;
    if (xf.border) st.border = xf.border;
    if (xf.alignH) st.alignH = xf.alignH;
    if (xf.alignV) st.alignV = xf.alignV;
    if (xf.wrap) st.wrap = true;
    if (xf.rotation) st.rotation = xf.rotation;
    if (xf.indent) st.indent = xf.indent;
    return st;
  });
  if (styles.length === 0) {
    styles.push({});
  }
  const styleFormats: (string | undefined)[] = resolvedXfs.map(
    xf => formats.get(xf.numFmtId) ?? builtinFormat(xf.numFmtId)
  );
  if (styleFormats.length === 0) styleFormats.push(undefined);
  const parsedStyles: ParsedXlsStyles = { styles, formats: styleFormats, defaultFont: fonts[0] };

  const blips = drawingGroupChunks.length > 0 ? parseEscherBlips(concatBytes(drawingGroupChunks)) : [undefined];
  const dxfs: SheetDxfStyle[] = [];

  const sheets: SheetData[] = [];
  const externSheets: XlsExternSheet[] = [];
  for (const chunks of externSheetChunks) externSheets.push(...parseExternSheets(concatBytes(chunks)));
  const chartCtx: XlsChartContext = { externSheets, sheetNames: boundSheets.map(b => b.name) };
  // 数据工作表（type=0）与宏表（type=1）按单元格网格展示；图表工作表（type=2）按整页图表展示
  for (let i = 0; i < boundSheets.length; i++) {
    ctx.throwIfAborted();
    const bs = boundSheets[i];
    if (bs.offset >= stream.length) {
      ctx.warn("sheet.missing", `工作表 ${bs.name} 偏移非法，已跳过`);
      continue;
    }
    if (bs.type === 0x02) {
      sheets.push(parseXlsChartSheet(stream, bs.offset, bs.name, ctx, chartCtx));
    } else if (bs.type === 0x00 || bs.type === 0x01) {
      sheets.push(
        parseXlsSheet(
          stream,
          bs.offset,
          bs.name,
          sst,
          fonts,
          parsedStyles,
          date1904,
          biff8,
          codepage,
          ctx,
          blips,
          dxfs,
          palette,
          chartCtx
        )
      );
    } else {
      // 未知工作表类型：跳过（不告警）
      continue;
    }
    ctx.progress((i + 1) / Math.max(1, boundSheets.length), `解析工作表 ${bs.name}`);
  }
  if (sheets.length === 0) throw new OpenLoomFileViewerError("CORRUPT", "工作簿中没有可读取的工作表");
  const doc: WorkbookDoc = { format: "xls", sheets, styles, formats: styleFormats, date1904 };
  if (dxfs.length > 0) doc.dxfs = dxfs;
  // 公式求值（显示结果、数字格式套用、缓存兜底）需先于图表引用回填
  evaluateWorkbookFormulas(doc, (code, message) => ctx.warn(code, message));
  fillChartRefData(sheets);
  return doc;
}
