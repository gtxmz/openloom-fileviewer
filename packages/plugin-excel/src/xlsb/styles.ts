import type {
  SheetBorderSide,
  SheetBorders,
  SheetDxfStyle,
  SheetFill,
  SheetFillStop,
  SheetFont,
  SheetRichRun,
  SheetStyle
} from "../model";
import { XLS_BORDER_STYLES, XLS_FILL_PATTERNS } from "../xls/records";
import { builtinFormat } from "../numfmt";
import type { ParsedStyles } from "../xlsx/parse";
import {
  Biff12Reader,
  parseBrtColor,
  parseXFPropColor,
  readF64,
  readRichStr,
  readU16,
  readU32,
  readU8,
  readXLWideString,
  type ColorCtx,
  type RawRichRun
} from "./records";

// 样式表记录号（MS-XLSB 2.3 Record Enumeration）
const REC_FMT = 0x2c;
const REC_FONT = 0x2b;
const REC_FILL = 0x2d;
const REC_BORDER = 0x2e;
const REC_XF = 0x2f;
const REC_DXF = 0x1fb;
const REC_BEGIN_FMTS = 0x267;
const REC_END_FMTS = 0x268;
const REC_BEGIN_FONTS = 0x263;
const REC_END_FONTS = 0x264;
const REC_BEGIN_FILLS = 0x25b;
const REC_END_FILLS = 0x25c;
const REC_BEGIN_BORDERS = 0x265;
const REC_END_BORDERS = 0x266;
const REC_BEGIN_CELL_STYLE_XFS = 0x272;
const REC_END_CELL_STYLE_XFS = 0x273;
const REC_BEGIN_CELL_XFS = 0x269;
const REC_END_CELL_XFS = 0x26a;
const REC_BEGIN_DXFS = 0x1f9;
const REC_END_DXFS = 0x1fa;

type Section = "none" | "fmts" | "fonts" | "fills" | "borders" | "cellStyleXFs" | "cellXFs" | "dxfs";

interface RawXf {
  parent: number;
  fmt: number;
  font: number;
  fill: number;
  border: number;
  flags: number;
  alignH?: SheetStyle["alignH"];
  alignV?: SheetStyle["alignV"];
  wrap: boolean;
  rotation?: number;
  indent: number;
}

const GROUP_FMT = 0x01;
const GROUP_FONT = 0x02;
const GROUP_ALIGN = 0x04;
const GROUP_BORDER = 0x08;
const GROUP_FILL = 0x10;

function parseFontRecord(b: Uint8Array, colorCtx: ColorCtx): SheetFont {
  const font: SheetFont = {};
  if (b.length < 21) return font;
  const dyHeight = readU16(b, 0);
  if (dyHeight > 0) font.sizePt = dyHeight / 20;
  const grbit = readU16(b, 2);
  const bls = readU16(b, 4);
  const uls = readU8(b, 8);
  if (bls >= 600) font.bold = true;
  if (grbit & 0x02) font.italic = true;
  if (grbit & 0x08) font.strike = true;
  if (uls !== 0) font.underline = true;
  const color = parseBrtColor(b, 12, colorCtx);
  if (color) font.color = color;
  const name = readXLWideString(b, 21);
  if (name.text) font.name = name.text;
  return font;
}

function parseFillRecord(b: Uint8Array, colorCtx: ColorCtx): string | SheetFill | undefined {
  if (b.length < 20) return undefined;
  const fls = readU32(b, 0);
  if (fls === 0) return undefined;
  if (fls === 0x28) {
    if (b.length < 68) return undefined;
    const gradientType = readU32(b, 20) === 1 ? "path" : "linear";
    const degree = readF64(b, 24);
    const count = readU32(b, 64);
    const stops: SheetFillStop[] = [];
    let pos = 68;
    for (let i = 0; i < count && pos + 16 <= b.length; i++, pos += 16) {
      const color = parseBrtColor(b, pos, colorCtx);
      const stopPos = readF64(b, pos + 8);
      if (color) stops.push({ pos: stopPos, color });
    }
    if (stops.length === 0) return undefined;
    if (stops.length === 1) return stops[0].color;
    return { kind: "gradient", gradientType, degree, stops };
  }
  const fore = parseBrtColor(b, 4, colorCtx);
  const back = parseBrtColor(b, 12, colorCtx);
  if (fls === 1) return fore ?? back;
  if (fls >= XLS_FILL_PATTERNS.length) return undefined;
  const pattern = XLS_FILL_PATTERNS[fls];
  if (pattern === "none" || pattern === "gray125" || pattern === "gray0625") return undefined;
  return { kind: "pattern", pattern, fg: fore ?? "#000000", bg: back ?? "#ffffff" };
}

function parseBorderRecord(b: Uint8Array, colorCtx: ColorCtx): SheetBorders {
  const out: SheetBorders = {};
  const sides: Array<[keyof SheetBorders, number]> = [
    ["top", 1],
    ["bottom", 11],
    ["left", 21],
    ["right", 31]
  ];
  for (const [key, off] of sides) {
    if (off + 10 > b.length) continue;
    const dg = readU8(b, off);
    const style = XLS_BORDER_STYLES[dg];
    if (!style || style === "none") continue;
    const side: SheetBorderSide = { style };
    const color = parseBrtColor(b, off + 2, colorCtx);
    if (color) side.color = color;
    out[key] = side;
  }
  return out;
}

function parseXfRecord(b: Uint8Array): RawXf {
  const xf: RawXf = {
    parent: b.length >= 2 ? readU16(b, 0) : 0xffff,
    fmt: readU16(b, 2),
    font: readU16(b, 4),
    fill: readU16(b, 6),
    border: readU16(b, 8),
    flags: readU16(b, 14),
    wrap: false,
    indent: 0
  };
  if (b.length < 16) return xf;
  const trot = readU8(b, 10);
  if (trot > 0 && trot < 254) {
    const rotation = trot > 90 ? trot - 180 : trot;
    if (rotation !== 0) xf.rotation = rotation;
  }
  const indent = readU8(b, 11);
  if (indent > 0) xf.indent = indent;
  const flags2 = readU8(b, 12);
  const alc = flags2 & 0x07;
  if (alc === 1) xf.alignH = "left";
  else if (alc === 2 || alc === 6) xf.alignH = "center";
  else if (alc === 3) xf.alignH = "right";
  else if (alc === 5 || alc === 7) xf.alignH = "justify";
  const alcv = (flags2 >> 3) & 0x07;
  if (alcv === 0) xf.alignV = "top";
  else if (alcv === 1 || alcv === 3 || alcv === 4) xf.alignV = "middle";
  if (flags2 & 0x40) xf.wrap = true;
  return xf;
}

function parseDxfBorderSide(b: Uint8Array, off: number, size: number, colorCtx: ColorCtx): SheetBorderSide | undefined {
  if (size < 10) return undefined;
  const dg = readU16(b, off + 8);
  const style = XLS_BORDER_STYLES[dg];
  if (!style || style === "none") return undefined;
  const side: SheetBorderSide = { style };
  const color = parseXFPropColor(b, off, colorCtx);
  if (color) side.color = color;
  return side;
}

function parseDxfRecord(b: Uint8Array, colorCtx: ColorCtx): SheetDxfStyle {
  const st: SheetDxfStyle = {};
  if (b.length < 6) return st;
  const cprops = readU16(b, 4);
  let pos = 6;
  let fillPattern: number | undefined;
  let fg: string | undefined;
  let bg: string | undefined;
  for (let i = 0; i < cprops && pos + 4 <= b.length; i++) {
    const propType = readU16(b, pos);
    const cb = readU16(b, pos + 2);
    if (cb < 4 || pos + cb > b.length) break;
    const off = pos + 4;
    const size = cb - 4;
    pos += cb;
    switch (propType) {
      case 0x00:
        if (size >= 1) fillPattern = readU8(b, off);
        break;
      case 0x01:
        fg = parseXFPropColor(b, off, colorCtx) ?? fg;
        break;
      case 0x02:
        bg = parseXFPropColor(b, off, colorCtx) ?? bg;
        break;
      case 0x05: {
        const color = parseXFPropColor(b, off, colorCtx);
        if (color) st.fontColor = color;
        break;
      }
      case 0x06:
      case 0x07:
      case 0x08:
      case 0x09: {
        const key: keyof SheetBorders = propType === 0x06 ? "top" : propType === 0x07 ? "bottom" : propType === 0x08 ? "left" : "right";
        const side = parseDxfBorderSide(b, off, size, colorCtx);
        if (side) {
          if (!st.border) st.border = {};
          st.border[key] = side;
        }
        break;
      }
      case 0x19: {
        const v = size >= 2 ? readU16(b, off) : readU8(b, off);
        if (v >= 600 || (size < 2 && v !== 0)) st.bold = true;
        break;
      }
      case 0x1a: {
        const v = size >= 2 ? readU16(b, off) : readU8(b, off);
        if (v !== 0) st.underline = true;
        break;
      }
      case 0x1c:
        if (readU8(b, off) !== 0) st.italic = true;
        break;
      case 0x1d:
        if (readU8(b, off) !== 0) st.strike = true;
        break;
      default:
        break;
    }
  }
  if (fillPattern === 1) {
    const color = fg ?? bg;
    if (color) st.fill = color;
  } else if (fillPattern !== undefined && fillPattern >= 2 && fillPattern < XLS_FILL_PATTERNS.length) {
    const pattern = XLS_FILL_PATTERNS[fillPattern];
    if (pattern !== "gray125" && pattern !== "gray0625") {
      const color = fg ?? bg;
      if (color) st.fill = color;
    }
  } else if (fillPattern === undefined) {
    const color = fg ?? bg;
    if (color) st.fill = color;
  }
  return st;
}

/** 解析 xl/styles.bin：返回按 cellXFs 顺序的样式/数字格式表与差分样式表 */
export function parseStylesBin(data: Uint8Array, colorCtx: ColorCtx): ParsedStyles {
  const reader = new Biff12Reader(data);
  const customFormats = new Map<number, string>();
  const fonts: SheetFont[] = [];
  const fills: (string | SheetFill | undefined)[] = [];
  const borders: SheetBorders[] = [];
  const cellStyleXFs: RawXf[] = [];
  const cellXFs: RawXf[] = [];
  const dxfs: SheetDxfStyle[] = [];
  let section: Section = "none";

  while (reader.next()) {
    const type = reader.type;
    const b = reader.payload;
    switch (type) {
      case REC_BEGIN_FMTS:
        section = "fmts";
        break;
      case REC_END_FMTS:
        section = "none";
        break;
      case REC_BEGIN_FONTS:
        section = "fonts";
        break;
      case REC_END_FONTS:
        section = "none";
        break;
      case REC_BEGIN_FILLS:
        section = "fills";
        break;
      case REC_END_FILLS:
        section = "none";
        break;
      case REC_BEGIN_BORDERS:
        section = "borders";
        break;
      case REC_END_BORDERS:
        section = "none";
        break;
      case REC_BEGIN_CELL_STYLE_XFS:
        section = "cellStyleXFs";
        break;
      case REC_END_CELL_STYLE_XFS:
        section = "none";
        break;
      case REC_BEGIN_CELL_XFS:
        section = "cellXFs";
        break;
      case REC_END_CELL_XFS:
        section = "none";
        break;
      case REC_BEGIN_DXFS:
        section = "dxfs";
        break;
      case REC_END_DXFS:
        section = "none";
        break;
      case REC_FMT: {
        if (section !== "fmts" || b.length < 6) break;
        const ifmt = readU16(b, 0);
        const code = readXLWideString(b, 2).text;
        if (code) customFormats.set(ifmt, code);
        break;
      }
      case REC_FONT:
        if (section === "fonts") fonts.push(parseFontRecord(b, colorCtx));
        break;
      case REC_FILL:
        if (section === "fills") fills.push(parseFillRecord(b, colorCtx));
        break;
      case REC_BORDER:
        if (section === "borders") borders.push(parseBorderRecord(b, colorCtx));
        break;
      case REC_XF:
        if (section === "cellStyleXFs") cellStyleXFs.push(parseXfRecord(b));
        else if (section === "cellXFs") cellXFs.push(parseXfRecord(b));
        break;
      case REC_DXF:
        if (section === "dxfs") dxfs.push(parseDxfRecord(b, colorCtx));
        break;
      default:
        break;
    }
  }

  const styles: SheetStyle[] = [];
  const formats: (string | undefined)[] = [];
  for (const xf of cellXFs) {
    const parent = xf.parent !== 0xffff ? cellStyleXFs[xf.parent] : undefined;
    const pickId = (groupBit: number, self: number, parentValue: number | undefined): number => {
      if (xf.flags & groupBit) return self;
      if (parent && (parent.flags & groupBit) === 0 && parentValue !== undefined) return parentValue;
      return self;
    };
    const fontId = pickId(GROUP_FONT, xf.font, parent?.font);
    const fillId = pickId(GROUP_FILL, xf.fill, parent?.fill);
    const borderId = pickId(GROUP_BORDER, xf.border, parent?.border);
    const fmtId = pickId(GROUP_FMT, xf.fmt, parent?.fmt);

    const st: SheetStyle = {};
    const font = fonts[fontId];
    if (font && Object.keys(font).length > 0) st.font = font;
    const fill = fills[fillId];
    if (fill !== undefined) st.fill = fill;
    const border = borders[borderId];
    if (border && Object.keys(border).length > 0) st.border = border;
    const useParentAlign = (xf.flags & GROUP_ALIGN) === 0 && parent !== undefined && (parent.flags & GROUP_ALIGN) === 0;
    const align = useParentAlign && parent ? parent : xf;
    if (align.alignH) st.alignH = align.alignH;
    if (align.alignV) st.alignV = align.alignV;
    if (align.wrap) st.wrap = true;
    if (align.rotation) st.rotation = align.rotation;
    if (align.indent > 0) st.indent = align.indent;

    let fmt: string | undefined;
    if (fmtId > 0) fmt = customFormats.get(fmtId) ?? builtinFormat(fmtId);
    styles.push(st);
    formats.push(fmt);
  }
  if (styles.length === 0) {
    styles.push({});
    formats.push(undefined);
  }
  const out: ParsedStyles = { styles, formats, dxfs, fonts };
  const defaultFont = fonts[0];
  if (defaultFont && Object.keys(defaultFont).length > 0) out.defaultFont = defaultFont;
  return out;
}

export interface XlsbSstEntry {
  text: string;
  runs: RawRichRun[];
}

/** 解析 xl/sharedStrings.bin 的 BrtSSTItem 序列（按记录顺序即下标） */
export function parseSstBin(data: Uint8Array): XlsbSstEntry[] {
  const out: XlsbSstEntry[] = [];
  const reader = new Biff12Reader(data);
  while (reader.next()) {
    if (reader.type !== 0x13) continue;
    const rich = readRichStr(reader.payload, 0);
    out.push(rich ? { text: rich.text, runs: rich.runs } : { text: "", runs: [] });
  }
  return out;
}

/** 将 BrtSSTItem 的 StrRun 切段并映射为模型层 SheetRichRun（至少一段带样式信息时才保留） */
export function richRunsFromBiff(
  fonts: SheetFont[],
  text: string,
  rawRuns: RawRichRun[] | undefined
): SheetRichRun[] | undefined {
  if (!rawRuns || rawRuns.length === 0 || text.length === 0) return undefined;
  const sorted = rawRuns.length > 1 ? [...rawRuns].sort((a, b) => a.ich - b.ich) : rawRuns;
  const out: SheetRichRun[] = [];
  let styled = false;
  let cursor = 0;
  for (let i = 0; i < sorted.length; i++) {
    const start = Math.max(cursor, Math.min(sorted[i].ich, text.length));
    const end = i + 1 < sorted.length ? Math.max(start, Math.min(sorted[i + 1].ich, text.length)) : text.length;
    if (start > cursor) {
      out.push({ t: text.slice(cursor, start) });
      cursor = start;
    }
    if (end <= start) continue;
    cursor = end;
    const font = fonts[sorted[i].ifnt];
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
      if (font.strike) {
        run.strike = true;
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
