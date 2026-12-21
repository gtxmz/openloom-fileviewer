/**
 * MS-PPT 文本样式解析：
 * - StyleTextPropAtom (4001)：按文本长度切分的段落样式段与字符样式段
 * - TxMasterStyleAtom (4003)：母版各级缺省文字样式
 * - TextRulerAtom (4006)：各级左缩进 / 首行缩进
 * - ColorSchemeAtom (2032)：配色方案（文本默认色）
 * - FontCollection (2005) / FontEntityAtom (4023)：字体索引表
 *
 * 说明：POI RecordTypes 实测的编号为 StyleTextPropAtom=4001、TextRulerAtom=4006、
 * 方案文档中把二者编号写反，本实现以 MS-PPT 规范 / POI 实际编号为准。
 */

import type { SlideParagraph, SlideRun, SlideTextBody } from "../model";
import { childRecords, colorRefToCss, i16, i32, u16, u32, type Rec } from "./records";

export const RT_OUTLINE_TEXT_REF = 3998;
export const RT_TEXT_HEADER = 3999;
export const RT_TEXT_CHARS = 4000;
export const RT_STYLE_TEXT_PROP = 4001;
export const RT_TX_MASTER_STYLE = 4003;
export const RT_TEXT_RULER = 4006;
export const RT_TEXT_BYTES = 4008;
export const RT_COLOR_SCHEME = 2032;
export const RT_FONT_COLLECTION = 2005;
export const RT_FONT_ENTITY = 4023;

/* ───────────────────────── 样式结构 ───────────────────────── */

export interface PptCharStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  shadow?: boolean;
  emboss?: boolean;
  sizePt?: number;
  color?: string;
  font?: string;
  /** 上标/下标：基线偏移百分比 */
  baseline?: number;
}

export interface PptParaStyle {
  align?: "left" | "center" | "right" | "justify";
  level?: number;
  bullet?: boolean;
  bulletChar?: string;
  lineSpacing?: number;
  lineSpacingPt?: number;
  spaceBeforePt?: number;
  spaceAfterPt?: number;
  marginLeftPx?: number;
  indentPx?: number;
}

export interface PptStyleSegment<T> {
  len: number;
  style: T;
}

export interface PptStyleSheet {
  paragraphs: PptStyleSegment<PptParaStyle>[];
  chars: PptStyleSegment<PptCharStyle>[];
}

export interface PptRulerLevel {
  marginLeftPx?: number;
  indentPx?: number;
}

export interface PptRuler {
  levels: PptRulerLevel[];
}

export interface PptOutlineText {
  textType: number;
  raw: string;
}

/** 整份文档共享的文字样式资源（字体表、配色、母版样式、大纲文本） */
export interface PptDocStyles {
  fonts: string[];
  schemeColors: string[];
  masterStyles: Map<number, PptStyleSheet>;
  outlineTexts: Map<number, PptOutlineText[]>;
}

/* ───────────────────────── 属性表定义 ───────────────────────── */

interface PropDef {
  mask: number;
  size: number;
  key: string;
}

/** 段落属性顺序（MS-PPT TextPFException 与 POI paragraphTextPropTypes 一致） */
const PARA_DEFS: PropDef[] = [
  { mask: 0x000f, size: 2, key: "paraFlags" },
  { mask: 0x0080, size: 2, key: "bulletChar" },
  { mask: 0x0010, size: 2, key: "bulletFont" },
  { mask: 0x0040, size: 2, key: "bulletSize" },
  { mask: 0x0020, size: 4, key: "bulletColor" },
  { mask: 0x0800, size: 2, key: "align" },
  { mask: 0x1000, size: 2, key: "lineSpacing" },
  { mask: 0x2000, size: 2, key: "spaceBefore" },
  { mask: 0x4000, size: 2, key: "spaceAfter" },
  { mask: 0x0100, size: 2, key: "textOffset" },
  { mask: 0x0400, size: 2, key: "bulletOffset" },
  { mask: 0x8000, size: 2, key: "defaultTabSize" },
  { mask: 0x100000, size: -1, key: "tabStops" },
  { mask: 0x10000, size: 2, key: "fontAlign" },
  { mask: 0xe0000, size: 2, key: "wrapFlags" },
  { mask: 0x200000, size: 2, key: "textDirection" },
  { mask: 0x800000, size: 0, key: "bulletBlip" },
  { mask: 0x1000000, size: 0, key: "bulletScheme" },
  { mask: 0x2000000, size: 0, key: "hasBulletScheme" }
];

/** 字符属性顺序（MS-PPT TextCFException 与 POI characterTextPropTypes 一致） */
const CHAR_DEFS: PropDef[] = [
  { mask: 0x100000, size: 0, key: "pp10ext" },
  { mask: 0x1000000, size: 0, key: "newAsianFont" },
  { mask: 0x2000000, size: 0, key: "csFont" },
  { mask: 0x4000000, size: 0, key: "pp11ext" },
  { mask: 0xffff, size: 2, key: "charFlags" },
  { mask: 0x10000, size: 2, key: "fontIndex" },
  { mask: 0x200000, size: 2, key: "asianFont" },
  { mask: 0x400000, size: 2, key: "ansiFont" },
  { mask: 0x800000, size: 2, key: "symbolFont" },
  { mask: 0x20000, size: 2, key: "fontSize" },
  { mask: 0x40000, size: 4, key: "fontColor" },
  { mask: 0x80000, size: 2, key: "superscript" }
];

const s16 = (v: number): number => (v >= 0x8000 ? v - 0x10000 : v);

function applyParaProps(bytes: Uint8Array, start: number, end: number, flags: number, out: PptParaStyle): number {
  let pos = start;
  for (const d of PARA_DEFS) {
    if (d.size === 0) continue;
    if ((flags & d.mask) === 0) continue;
    if (d.size < 0) {
      if (pos + 2 > end) return end;
      const count = u16(bytes, pos);
      pos += 2 + count * 4;
      if (pos > end) return end;
      continue;
    }
    if (pos + d.size > end) return end;
    const v = d.size === 2 ? u16(bytes, pos) : u32(bytes, pos);
    pos += d.size;
    switch (d.key) {
      case "paraFlags":
        if ((flags & 0x1) !== 0) out.bullet = (v & 0x1) !== 0;
        else if ((v & 0x1) !== 0) out.bullet = true;
        break;
      case "bulletChar":
        if (v !== 0) {
          out.bulletChar = String.fromCodePoint(v);
          if (out.bullet === undefined) out.bullet = true;
        }
        break;
      case "align": {
        if (v <= 2) out.align = v === 0 ? "left" : v === 1 ? "center" : "right";
        else if (v === 3 || v === 4) out.align = "justify";
        break;
      }
      case "lineSpacing": {
        const sv = s16(v);
        if (sv < 0) out.lineSpacingPt = -sv / 100;
        else if (sv > 0) out.lineSpacing = Math.max(0.5, Math.min(4, sv / 1000));
        break;
      }
      case "spaceBefore": {
        const sv = s16(v);
        if (sv > 0) out.spaceBeforePt = sv / 8;
        break;
      }
      case "spaceAfter": {
        const sv = s16(v);
        if (sv > 0) out.spaceAfterPt = sv / 8;
        break;
      }
      case "textOffset": {
        const sv = s16(v);
        if (sv >= 0) out.marginLeftPx = sv / 6;
        break;
      }
      case "bulletOffset": {
        const sv = s16(v);
        if (sv !== 0) out.indentPx = sv / 6;
        break;
      }
      default:
        break;
    }
  }
  return pos;
}

function applyCharProps(bytes: Uint8Array, start: number, end: number, flags: number, out: PptCharStyle, fonts: string[]): number {
  let pos = start;
  for (const d of CHAR_DEFS) {
    if (d.size === 0) continue;
    if ((flags & d.mask) === 0) continue;
    if (pos + d.size > end) return end;
    const v = d.size === 2 ? u16(bytes, pos) : u32(bytes, pos);
    pos += d.size;
    switch (d.key) {
      case "charFlags":
        if (flags & 0x0001) out.bold = (v & 0x0001) !== 0;
        if (flags & 0x0002) out.italic = (v & 0x0002) !== 0;
        if (flags & 0x0004) out.underline = (v & 0x0004) !== 0;
        if (flags & 0x0010) out.shadow = (v & 0x0010) !== 0;
        if (flags & 0x0100) out.strike = (v & 0x0100) !== 0;
        if (flags & 0x0200) out.emboss = (v & 0x0200) !== 0;
        break;
      case "fontIndex": {
        const f = fonts[v];
        if (f) out.font = f;
        break;
      }
      case "asianFont":
      case "ansiFont":
      case "symbolFont": {
        const f = fonts[v];
        if (f && out.font === undefined) out.font = f;
        break;
      }
      case "fontSize":
        if (v > 0) out.sizePt = v / 100;
        break;
      case "fontColor":
        out.color = colorRefToCss(v);
        break;
      case "superscript": {
        const sv = s16(v);
        if (sv !== 0) out.baseline = sv / 1000;
        break;
      }
      default:
        break;
    }
  }
  return pos;
}

/* ───────────────────────── StyleTextPropAtom ───────────────────────── */

/**
 * 解析 StyleTextPropAtom：先段落样式区（每段：len i32、缩进增量 i16、属性存在位 i32、按位读取属性），
 * 再字符样式区（每段：len i32、属性存在位 i32、按位读取属性）。
 */
export function parseStyleTextProp(
  bytes: Uint8Array,
  rec: Pick<Rec, "dataStart" | "dataEnd">,
  textLen: number,
  fonts: string[] = []
): PptStyleSheet {
  const sheet: PptStyleSheet = { paragraphs: [], chars: [] };
  const end = rec.dataEnd;
  let pos = rec.dataStart;
  const limit = Math.max(1, textLen);

  let handled = 0;
  let indentLevel = -1;
  while (pos + 10 <= end && handled < limit) {
    let len = i32(bytes, pos);
    pos += 4;
    if (len < 0) len = 0;
    if (len > limit - handled) len = limit - handled;
    indentLevel += i16(bytes, pos);
    pos += 2;
    const flags = u32(bytes, pos);
    pos += 4;
    const style: PptParaStyle = {};
    if (indentLevel >= 0) style.level = indentLevel;
    pos = applyParaProps(bytes, pos, end, flags, style);
    sheet.paragraphs.push({ len, style });
    handled += len;
  }

  handled = 0;
  while (pos + 8 <= end && handled < limit) {
    let len = i32(bytes, pos);
    pos += 4;
    if (len < 0) len = 0;
    if (len > limit - handled) len = limit - handled;
    const flags = u32(bytes, pos);
    pos += 4;
    const style: PptCharStyle = {};
    pos = applyCharProps(bytes, pos, end, flags, style, fonts);
    sheet.chars.push({ len, style });
    handled += len;
  }

  return sheet;
}

/* ───────────────────────── TxMasterStyleAtom ───────────────────────── */

/**
 * 解析母版文本样式（TxMasterStyleAtom）：levels 个「段落属性 + 字符属性」级别定义。
 * 返回的 paragraphs/chars 以级别顺序排列（忽略 len）。
 */
export function parseMasterStyle(
  bytes: Uint8Array,
  rec: Pick<Rec, "dataStart" | "dataEnd">,
  textType: number,
  fonts: string[] = []
): PptStyleSheet {
  const sheet: PptStyleSheet = { paragraphs: [], chars: [] };
  const end = rec.dataEnd;
  let pos = rec.dataStart;
  if (pos + 2 > end) return sheet;
  const levels = Math.min(u16(bytes, pos), 16);
  pos += 2;
  // TextPlaceholder.CENTER_BODY 及以上类型（5 及更大）每级前面带 2 字节 indentLevel
  const hasIndentLevel = textType >= 6;
  for (let i = 0; i < levels; i++) {
    if (hasIndentLevel) {
      if (pos + 2 > end) break;
      pos += 2;
    }
    if (pos + 4 > end) break;
    const pflags = u32(bytes, pos);
    pos += 4;
    const pstyle: PptParaStyle = {};
    pos = applyParaProps(bytes, pos, end, pflags, pstyle);
    if (pos + 4 > end) break;
    const cflags = u32(bytes, pos);
    pos += 4;
    const cstyle: PptCharStyle = {};
    pos = applyCharProps(bytes, pos, end, cflags, cstyle, fonts);
    sheet.paragraphs.push({ len: 1, style: pstyle });
    sheet.chars.push({ len: 1, style: cstyle });
  }
  return sheet;
}

/* ───────────────────────── TextRulerAtom ───────────────────────── */

/** 解析 TextRulerAtom：mask 头 + 可选制表位 + 各级 leftMargin / indent（主单位为 /6 → px） */
export function parseTextRuler(bytes: Uint8Array, rec: Pick<Rec, "dataStart" | "dataEnd">): PptRuler {
  const levels: PptRulerLevel[] = [{}, {}, {}, {}, {}];
  const end = rec.dataEnd;
  let pos = rec.dataStart;
  if (pos + 4 > end) return { levels };
  const mask = u32(bytes, pos);
  pos += 4;
  if (mask & 0x2) pos += 2; // numLevels
  if (mask & 0x1) pos += 2; // defaultTabSize
  if (mask & 0x4) {
    if (pos + 2 > end) return { levels };
    const count = u16(bytes, pos);
    pos += 2 + count * 4;
  }
  if (pos > end) return { levels };
  for (let i = 0; i < 5; i++) {
    if (mask & (0x8 << i)) {
      if (pos + 2 > end) return { levels };
      levels[i].marginLeftPx = i16(bytes, pos) / 6;
      pos += 2;
    }
    if (mask & (0x100 << i)) {
      if (pos + 2 > end) return { levels };
      levels[i].indentPx = i16(bytes, pos) / 6;
      pos += 2;
    }
  }
  return { levels };
}

/* ───────────────────────── 字体表 / 配色 ───────────────────────── */

/** 解析 FontCollection 下的 FontEntityAtom 字体名（索引即出现顺序） */
export function parseFontEntities(bytes: Uint8Array, rec: Pick<Rec, "dataStart" | "dataEnd">, out: string[]): void {
  for (const r of childRecords(bytes, { ver: 0xf, inst: 0, type: RT_FONT_COLLECTION, dataStart: rec.dataStart, dataEnd: rec.dataEnd })) {
    if (r.type !== RT_FONT_ENTITY || r.dataEnd - r.dataStart < 2) continue;
    let name = "";
    const max = Math.min(r.dataEnd, r.dataStart + 64);
    for (let p = r.dataStart; p + 1 < max; p += 2) {
      const code = u16(bytes, p);
      if (code === 0) break;
      name += String.fromCharCode(code);
    }
    out.push(name.trim() || `Font${out.length}`);
  }
}

/** 解析 ColorSchemeAtom：8 个小端颜色引用 */
export function parseColorScheme(bytes: Uint8Array, rec: Pick<Rec, "dataStart" | "dataEnd">): string[] {
  if (rec.dataEnd - rec.dataStart < 32) return [];
  const colors: string[] = [];
  for (let i = 0; i < 8; i++) colors.push(colorRefToCss(u32(bytes, rec.dataStart + i * 4)));
  return colors;
}

/* ───────────────────────── 文本装配 ───────────────────────── */

function styleAt<T>(segs: PptStyleSegment<T>[] | undefined, offset: number): T | undefined {
  if (!segs || segs.length === 0) return undefined;
  let acc = 0;
  for (const s of segs) {
    if (s.len > 0 && offset >= acc && offset < acc + s.len) return s.style;
    acc += s.len;
  }
  for (let i = segs.length - 1; i >= 0; i--) if (segs[i].len > 0) return segs[i].style;
  return segs[segs.length - 1]?.style;
}

export interface PptTextStyleInput {
  raw: string;
  textType: number;
  sheet?: PptStyleSheet;
  master?: PptStyleSheet;
  ruler?: PptRuler;
  fonts?: string[];
  schemeColors?: string[];
}

function buildRuns(
  spanStart: number,
  text: string,
  input: PptTextStyleInput,
  isTitle: boolean,
  fallbackSize: number,
  defaultColor: string,
  level: number
): SlideRun[] {
  const a0 = spanStart;
  const b0 = spanStart + text.length;
  const chars = input.sheet?.chars ?? [];
  const pieces: { a: number; b: number; st?: PptCharStyle }[] = [];

  if (b0 > a0) {
    let acc = 0;
    for (const s of chars) {
      const s0 = acc;
      const s1 = acc + s.len;
      acc = s1;
      if (s.len <= 0) continue;
      const a = Math.max(s0, a0);
      const b = Math.min(s1, b0);
      if (b > a) pieces.push({ a, b, st: s.style });
      if (s1 >= b0) break;
    }
  }

  // 补齐未被字符样式段覆盖的区间
  const filled: { a: number; b: number; st?: PptCharStyle }[] = [];
  let cursor = a0;
  for (const p of pieces) {
    if (p.a > cursor) filled.push({ a: cursor, b: p.a });
    filled.push(p);
    cursor = p.b;
  }
  if (cursor < b0) filled.push({ a: cursor, b: b0 });

  const mLvl = Math.min(level, 8);
  const mChar = input.master?.chars[mLvl]?.style ?? (mLvl > 0 ? input.master?.chars[0]?.style : undefined);

  const runs: SlideRun[] = [];
  for (const p of filled) {
    const t = text.slice(p.a - a0, p.b - a0);
    if (!t) continue;
    const st = p.st;
    const run: SlideRun = { text: t };
    run.sizePt = st?.sizePt ?? mChar?.sizePt ?? fallbackSize;
    const bold = st?.bold ?? mChar?.bold ?? (isTitle ? true : undefined);
    if (bold !== undefined) run.bold = bold;
    if (st?.italic ?? mChar?.italic) run.italic = true;
    if (st?.underline ?? mChar?.underline) run.underline = true;
    if (st?.strike ?? mChar?.strike) run.strike = true;
    if (st?.shadow ?? mChar?.shadow) run.shadow = true;
    if (st?.emboss ?? mChar?.emboss) run.emboss = true;
    const font = st?.font ?? mChar?.font;
    if (font) run.font = font;
    run.color = st?.color ?? mChar?.color ?? defaultColor;
    const baseline = st?.baseline ?? mChar?.baseline;
    if (baseline) run.baseline = baseline;
    runs.push(run);
  }
  if (runs.length === 0) {
    const run: SlideRun = { text: "", sizePt: fallbackSize, color: defaultColor };
    if (isTitle) run.bold = true;
    runs.push(run);
  }
  return runs;
}

/** 将 PPT 原始文本（\r 分段、\x0b 段内换行）按样式装配为 SlideTextBody */
export function buildTextBody(input: PptTextStyleInput): SlideTextBody | undefined {
  const { raw, textType } = input;
  if (!raw) return undefined;
  const isTitle = textType === 0 || textType === 5;
  const fallbackSize = isTitle ? 32 : 18;
  const defaultColor = input.schemeColors?.[1] ?? "#000000";

  const spans: { start: number; text: string }[] = [];
  let pStart = 0;
  for (let i = 0; i <= raw.length; i++) {
    if (i === raw.length || raw.charCodeAt(i) === 0x0d) {
      spans.push({ start: pStart, text: raw.slice(pStart, i).replace(/\u000b/g, "\n") });
      pStart = i + 1;
    }
  }
  while (spans.length > 1 && spans[spans.length - 1].text === "") spans.pop();
  if (spans.length === 0) return undefined;

  const paragraphs: SlideParagraph[] = [];
  for (const span of spans) {
    const pStyle = styleAt(input.sheet?.paragraphs, span.start);
    const level = pStyle?.level ?? 0;
    const mLvl = Math.min(level, 8);
    const mPara = input.master?.paragraphs[mLvl]?.style ?? (mLvl > 0 ? input.master?.paragraphs[0]?.style : undefined);

    const para: SlideParagraph = { runs: [] };
    const align = pStyle?.align ?? mPara?.align ?? (isTitle ? "center" : undefined);
    if (align) para.align = align;
    if (level > 0) para.level = level;

    const bullet = pStyle?.bullet ?? (pStyle?.bulletChar ? true : undefined) ?? mPara?.bullet;
    if (bullet) {
      para.bullet = true;
      const bc = pStyle?.bulletChar ?? mPara?.bulletChar;
      if (bc) para.bulletChar = bc;
    }

    const lsPt = pStyle?.lineSpacingPt ?? mPara?.lineSpacingPt;
    if (lsPt !== undefined) para.lineSpacingPt = lsPt;
    const ls = pStyle?.lineSpacing ?? mPara?.lineSpacing;
    if (ls !== undefined) para.lineSpacing = ls;
    const sb = pStyle?.spaceBeforePt ?? mPara?.spaceBeforePt;
    if (sb !== undefined) para.spaceBeforePt = sb;
    const sa = pStyle?.spaceAfterPt ?? mPara?.spaceAfterPt;
    if (sa !== undefined) para.spaceAfterPt = sa;

    const rLvl = input.ruler?.levels[Math.min(level, 4)];
    const ml = pStyle?.marginLeftPx ?? rLvl?.marginLeftPx ?? mPara?.marginLeftPx;
    if (ml !== undefined) para.marginLeftPx = ml;
    const ind = pStyle?.indentPx ?? rLvl?.indentPx ?? mPara?.indentPx;
    if (ind !== undefined) para.indentPx = ind;

    para.runs = buildRuns(span.start, span.text, input, isTitle, fallbackSize, defaultColor, level);
    paragraphs.push(para);
  }

  return { paragraphs, anchor: "top", wrap: true, defaultSizePt: fallbackSize };
}
