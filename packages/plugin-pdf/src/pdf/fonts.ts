/** PDF 字体：标准 14 字体度量、简单字体编码 / Differences / ToUnicode、Type0/CID 宽度与中文字体近似 */
import { isArray, isDict, isName, isNum, isRef, isStream, type PdfDict, type PdfValue } from "./lexer";
import { CMapTable, parseCMap } from "./cmap";
import type { PdfDocumentReader } from "./objects";
import type { PdfFontDesc } from "../model";

export interface DecodedGlyph {
  text: string;
  /** 字宽（em 小数：1 表示 1em） */
  width: number;
  /** 简单字体单字节空格（受字间距 Tw 影响） */
  isSpace: boolean;
}

export interface PdfFontRuntime {
  desc: PdfFontDesc;
  decode(bytes: Uint8Array): DecodedGlyph[];
}

type WarnFn = (code: string, message: string) => void;

const SPACE = 0x20;

/* ───────────── 标准字体宽度表（码位 32..126，单位 1/1000 em） ───────────── */

const HELVETICA_WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584
];
const HELVETICA_BOLD_WIDTHS = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
  611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584
];
const TIMES_WIDTHS = [
  250, 333, 408, 500, 500, 833, 778, 180, 333, 333, 500, 564, 250, 333, 250, 278,
  500, 500, 500, 500, 500, 500, 500, 500, 500, 500, 278, 278, 564, 564, 564, 444,
  921, 722, 667, 667, 722, 611, 556, 722, 722, 333, 389, 722, 611, 889, 722, 722,
  556, 722, 667, 556, 611, 722, 722, 944, 722, 722, 611, 333, 278, 333, 469, 500,
  333, 444, 500, 444, 500, 444, 333, 500, 500, 278, 278, 500, 278, 778, 500, 500,
  500, 500, 333, 389, 278, 500, 500, 722, 500, 500, 444, 480, 200, 480, 541
];
const TIMES_BOLD_WIDTHS = [
  250, 333, 555, 500, 500, 1000, 833, 278, 333, 333, 500, 570, 250, 333, 250, 278,
  500, 500, 500, 500, 500, 500, 500, 500, 500, 500, 333, 333, 570, 570, 570, 500,
  930, 722, 667, 722, 722, 667, 611, 778, 778, 389, 500, 778, 667, 944, 722, 778,
  611, 778, 722, 556, 667, 722, 722, 1000, 722, 722, 667, 333, 278, 333, 581, 500,
  333, 500, 556, 444, 556, 444, 333, 500, 556, 278, 333, 556, 278, 833, 556, 500,
  556, 556, 444, 389, 333, 556, 500, 722, 500, 500, 444, 394, 220, 394, 520
];

type StdKind = "helvetica" | "helveticaBold" | "times" | "timesBold" | "courier";

function standardKind(baseFont: string): StdKind {
  const n = baseFont.toLowerCase();
  if (n.includes("courier") || n.includes("mono")) return "courier";
  if (n.includes("times")) return n.includes("bold") || n.includes("black") || n.includes("heavy") ? "timesBold" : "times";
  if (n.includes("helvetica") || n.includes("arial") || n.includes("sans")) {
    return n.includes("bold") || n.includes("black") || n.includes("heavy") ? "helveticaBold" : "helvetica";
  }
  return n.includes("serif") ? "times" : "helvetica";
}

function standardWidth(kind: StdKind, code: number): number {
  if (kind === "courier") return 600;
  if (code < 32 || code > 126) return kind === "helveticaBold" || kind === "timesBold" ? 556 : 500;
  const idx = code - 32;
  switch (kind) {
    case "helvetica":
      return HELVETICA_WIDTHS[idx];
    case "helveticaBold":
      return HELVETICA_BOLD_WIDTHS[idx];
    case "times":
      return TIMES_WIDTHS[idx];
    case "timesBold":
      return TIMES_BOLD_WIDTHS[idx];
    default:
      return 600;
  }
}

/* ───────────── 字形名 → Unicode ───────────── */

const GLYPH_NAMES: Record<string, string> = {
  space: " ",
  exclam: "!",
  quotedbl: '"',
  numbersign: "#",
  dollar: "$",
  percent: "%",
  ampersand: "&",
  quotesingle: "'",
  parenleft: "(",
  parenright: ")",
  asterisk: "*",
  plus: "+",
  comma: ",",
  hyphen: "-",
  period: ".",
  slash: "/",
  zero: "0",
  one: "1",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
  colon: ":",
  semicolon: ";",
  less: "<",
  equal: "=",
  greater: ">",
  question: "?",
  at: "@",
  bracketleft: "[",
  backslash: "\\",
  bracketright: "]",
  asciicircum: "^",
  underscore: "_",
  grave: "`",
  braceleft: "{",
  bar: "|",
  braceright: "}",
  asciitilde: "~",
  nbspace: "\u00a0",
  nonbreakingspace: "\u00a0",
  exclamdown: "\u00a1",
  cent: "\u00a2",
  sterling: "\u00a3",
  currency: "\u00a4",
  yen: "\u00a5",
  brokenbar: "\u00a6",
  section: "\u00a7",
  dieresis: "\u00a8",
  copyright: "\u00a9",
  ordfeminine: "\u00aa",
  guillemotleft: "\u00ab",
  logicalnot: "\u00ac",
  sfthyphen: "\u00ad",
  softhyphen: "\u00ad",
  registered: "\u00ae",
  macron: "\u00af",
  degree: "\u00b0",
  plusminus: "\u00b1",
  twosuperior: "\u00b2",
  threesuperior: "\u00b3",
  acute: "\u00b4",
  mu: "\u00b5",
  paragraph: "\u00b6",
  periodcentered: "\u00b7",
  cedilla: "\u00b8",
  onesuperior: "\u00b9",
  ordmasculine: "\u00ba",
  guillemotright: "\u00bb",
  onequarter: "\u00bc",
  onehalf: "\u00bd",
  threequarters: "\u00be",
  questiondown: "\u00bf",
  multiply: "\u00d7",
  divide: "\u00f7",
  Euro: "\u20ac",
  euro: "\u20ac",
  quotesinglbase: "\u201a",
  florin: "\u0192",
  quotedblbase: "\u201e",
  ellipsis: "\u2026",
  dagger: "\u2020",
  daggerdbl: "\u2021",
  circumflex: "\u02c6",
  perthousand: "\u2030",
  guilsinglleft: "\u2039",
  guilsinglright: "\u203a",
  quoteleft: "\u2018",
  quoteright: "\u2019",
  quotedblleft: "\u201c",
  quotedblright: "\u201d",
  quotedblreversed: "\u201f",
  quotereversed: "\u201b",
  bullet: "\u2022",
  endash: "\u2013",
  emdash: "\u2014",
  tilde: "\u02dc",
  trademark: "\u2122",
  minus: "\u2212",
  fraction: "\u2044",
  fi: "fi",
  fl: "fl",
  ff: "ff",
  ffi: "ffi",
  ffl: "ffl",
  dotlessi: "\u0131",
  breve: "\u02d8",
  dotaccent: "\u02d9",
  ring: "\u02da",
  ogonek: "\u02db",
  caron: "\u02c7",
  hungarumlaut: "\u02dd",
  Lslash: "\u0141",
  lslash: "\u0142",
  OE: "\u0152",
  oe: "\u0153",
  Scaron: "\u0160",
  scaron: "\u0161",
  Zcaron: "\u017d",
  zcaron: "\u017e",
  Ydieresis: "\u0178",
  germandbls: "\u00df",
  periodscentered: "\u00b7",
  arrowleft: "\u2190",
  arrowup: "\u2191",
  arrowright: "\u2192",
  arrowdown: "\u2193",
  arrowboth: "\u2194",
  arrowdblleft: "\u21d0",
  arrowdblright: "\u21d2",
  arrowdblboth: "\u21d4",
  checkmark: "\u2713",
  lozenge: "\u25ca",
  notequal: "\u2260",
  lessequal: "\u2264",
  greaterequal: "\u2265",
  infinity: "\u221e",
  integral: "\u222b",
  summation: "\u2211",
  product: "\u220f",
  radical: "\u221a",
  approxequal: "\u2248",
  partialdiff: "\u2202",
  proportional: "\u221d",
  angle: "\u2220",
  therefore: "\u2234",
  similarequal: "\u2243",
  arrowdblup: "\u21d1",
  arrowdbldown: "\u21d3",
  spade: "\u2660",
  club: "\u2663",
  heart: "\u2665",
  diamond: "\u2666",
  filledbox: "\u25a0",
  square: "\u25a1",
  circle: "\u25cb",
  triangle: "\u25b3"
};
const LATIN_ACCENTED: Record<string, number> = {
  Agrave: 0xc0, Aacute: 0xc1, Acircumflex: 0xc2, Atilde: 0xc3, Adieresis: 0xc4, Aring: 0xc5, AE: 0xc6, Ccedilla: 0xc7,
  Egrave: 0xc8, Eacute: 0xc9, Ecircumflex: 0xca, Edieresis: 0xcb, Igrave: 0xcc, Iacute: 0xcd, Icircumflex: 0xce, Idieresis: 0xcf,
  Eth: 0xd0, Ntilde: 0xd1, Ograve: 0xd2, Oacute: 0xd3, Ocircumflex: 0xd4, Otilde: 0xd5, Odieresis: 0xd6, Oslash: 0xd8,
  Ugrave: 0xd9, Uacute: 0xda, Ucircumflex: 0xdb, Udieresis: 0xdc, Yacute: 0xdd, Thorn: 0xde,
  agrave: 0xe0, aacute: 0xe1, acircumflex: 0xe2, atilde: 0xe3, adieresis: 0xe4, aring: 0xe5, ae: 0xe6, ccedilla: 0xe7,
  egrave: 0xe8, eacute: 0xe9, ecircumflex: 0xea, edieresis: 0xeb, igrave: 0xec, iacute: 0xed, icircumflex: 0xee, idieresis: 0xef,
  eth: 0xf0, ntilde: 0xf1, ograve: 0xf2, oacute: 0xf3, ocircumflex: 0xf4, otilde: 0xf5, odieresis: 0xf6, oslash: 0xf8,
  ugrave: 0xf9, uacute: 0xfa, ucircumflex: 0xfb, udieresis: 0xfc, yacute: 0xfd, thorn: 0xfe, ydieresis: 0xff
};

export function glyphNameToUnicode(name: string): string {
  if (!name) return "";
  const direct = GLYPH_NAMES[name];
  if (direct !== undefined) return direct;
  const acc = LATIN_ACCENTED[name];
  if (acc !== undefined) return String.fromCharCode(acc);
  if (name.length === 1) return name;
  let m = /^uni([0-9A-Fa-f]{4,})$/.exec(name);
  if (m) {
    const hex = m[1];
    let s = "";
    for (let i = 0; i + 4 <= hex.length; i += 4) s += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
    return s;
  }
  m = /^u([0-9A-Fa-f]{4,6})$/.exec(name);
  if (m) {
    const cp = parseInt(m[1], 16);
    if (cp <= 0x10ffff) return String.fromCodePoint(cp);
  }
  // 名称带后缀（如 a.sc、one.oldstyle）：取基础名
  const dot = name.indexOf(".");
  if (dot > 0) return glyphNameToUnicode(name.slice(0, dot));
  return "";
}

/* ───────────── 编码表 ───────────── */

const WIN_ANSI_HIGH: Record<number, number> = {
  0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e, 0x85: 0x2026, 0x86: 0x2020, 0x87: 0x2021,
  0x88: 0x02c6, 0x89: 0x2030, 0x8a: 0x0160, 0x8b: 0x2039, 0x8c: 0x0152, 0x8e: 0x017d,
  0x91: 0x2018, 0x92: 0x2019, 0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014,
  0x98: 0x02dc, 0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a, 0x9c: 0x0153, 0x9e: 0x017e, 0x9f: 0x0178
};

function buildEncodingTable(base: string | undefined, differences: Map<number, string>): string[] {
  const table: string[] = new Array(256).fill("");
  const isMac = base === "MacRomanEncoding";
  for (let code = 0; code < 256; code++) {
    if (code >= 32 && code <= 126) {
      table[code] = String.fromCharCode(code);
      continue;
    }
    if (code >= 160) {
      table[code] = String.fromCharCode(code);
      continue;
    }
    if (code < 32) continue;
    if (isMac) {
      // MacRoman 高半区（0x80..0x9F）常见 ASCII 近似占位，避免误输出控制符
      table[code] = "";
    } else {
      const hi = WIN_ANSI_HIGH[code];
      table[code] = hi ? String.fromCharCode(hi) : "";
    }
  }
  if (base === "StandardEncoding") {
    // StandardEncoding 与 WinAnsi 的主要差异
    table[0x27] = "\u2019";
    table[0x60] = "\u2018";
    table[0xa4] = "\u2044";
    table[0xb4] = "\u00d7";
    table[0xc1] = "\u0060".charAt(0) === "\u0060" ? "\u2018" : "\u2018";
  }
  for (const [code, name] of differences) {
    table[code] = glyphNameToUnicode(name);
  }
  return table;
}

/* ───────────── 字体构建 ───────────── */

function resolveName(doc: PdfDocumentReader, v: PdfValue | undefined): string {
  const r = doc.resolve(v);
  return isName(r) ? r.n : "";
}

function stripSubset(name: string): string {
  return name.replace(/^[A-Z]{6}\+/, "");
}

function fontDims(doc: PdfDocumentReader, dict: PdfDict, baseFont: string): { family: string; bold: boolean; italic: boolean } {
  const fd = doc.dictOf(dict.map.get("FontDescriptor"));
  let bold = false;
  let italic = false;
  const flagsRaw = fd ? doc.resolve(fd.map.get("Flags")) : null;
  const flags = isNum(flagsRaw) ? Math.floor(flagsRaw) : 0;
  if (flags & 64) italic = true;
  if (flags & 262144) bold = true;
  if (fd) {
    const angle = doc.resolve(fd.map.get("ItalicAngle"));
    if (isNum(angle) && Math.abs(angle) > 0.5) italic = true;
  }
  const n = baseFont.toLowerCase();
  if (/bold|black|heavy|semibold|demibold|extrabold|ultrabold/.test(n)) bold = true;
  if (/italic|oblique/.test(n)) italic = true;
  const fixed = (flags & 1) !== 0;
  const serif = (flags & 2) !== 0;
  let family: string;
  if (/simsun|song|nsimsun|fangsong|stsong|songti|mingliu|ming|serif|宋/.test(n)) {
    family = '"Times New Roman", Times, "SimSun", "Songti SC", "Noto Serif CJK SC", serif';
  } else if (/kai|楷/.test(n)) {
    family = '"KaiTi", "Kaiti SC", "STKaiti", "Times New Roman", serif';
  } else if (/hei|yahei|simhei|黑|pingfang|hiragino|noto sans cjk|msyh/.test(n)) {
    family = '"Microsoft YaHei", "SimHei", "PingFang SC", "Noto Sans CJK SC", Arial, sans-serif';
  } else if (/courier|mono|consol/.test(n) || fixed) {
    family = '"Courier New", Courier, Consolas, monospace';
  } else if (/times/.test(n) || serif) {
    family = '"Times New Roman", Times, "SimSun", "Songti SC", serif';
  } else if (/helvetica|arial|verdana|tahoma|calibri|segoe/.test(n)) {
    family = 'Arial, Helvetica, "Microsoft YaHei", "PingFang SC", sans-serif';
  } else {
    family = 'Arial, Helvetica, "Microsoft YaHei", "PingFang SC", sans-serif';
  }
  return { family, bold, italic };
}

function readToUnicode(doc: PdfDocumentReader, fontDict: PdfDict): CMapTable | null {
  const tu = doc.resolve(fontDict.map.get("ToUnicode"));
  if (!isStream(tu) && !isDict(tu)) return null;
  const dec = doc.decodeStream(tu);
  if (!dec) return null;
  try {
    return parseCMap(dec.data);
  } catch {
    return null;
  }
}

function readDifferences(doc: PdfDocumentReader, encDict: PdfDict): Map<number, string> {
  const out = new Map<number, string>();
  const diff = doc.resolve(encDict.map.get("Differences"));
  if (!isArray(diff)) return out;
  let code = 0;
  for (const item of diff) {
    const r = doc.resolve(item);
    if (isNum(r)) code = Math.floor(r);
    else if (isName(r)) {
      out.set(code & 0xff, r.n);
      code++;
    }
  }
  return out;
}

/** 构建简单字体（Type1 / TrueType / Type3 / MMType1） */
function buildSimpleFont(doc: PdfDocumentReader, fontDict: PdfDict, baseFont: string, warn: WarnFn): PdfFontRuntime {
  const subtype = resolveName(doc, fontDict.map.get("Subtype"));
  if (subtype === "Type3") warn("pdf.font", `PDF 使用了 Type3 字体 ${baseFont || "(未命名)"}，字形按度量与系统字体近似显示`);
  const desc = fontDims(doc, fontDict, baseFont);
  const toUnicode = readToUnicode(doc, fontDict);

  const encRaw = doc.resolve(fontDict.map.get("Encoding"));
  let baseEnc: string | undefined;
  let differences = new Map<number, string>();
  if (isName(encRaw)) baseEnc = encRaw.n;
  else if (isDict(encRaw)) {
    const bn = doc.resolve(encRaw.map.get("BaseEncoding"));
    if (isName(bn)) baseEnc = bn.n;
    differences = readDifferences(doc, encRaw);
  }
  const encTable = buildEncodingTable(baseEnc, differences);

  const firstRaw = doc.resolve(fontDict.map.get("FirstChar"));
  const widthsRaw = doc.resolve(fontDict.map.get("Widths"));
  let widths: number[] | null = null;
  let firstChar = isNum(firstRaw) ? Math.floor(firstRaw) : 0;
  if (isArray(widthsRaw)) {
    widths = [];
    for (const w of widthsRaw) {
      const rw = doc.resolve(w);
      widths.push(isNum(rw) ? rw / 1000 : 0.5);
    }
    if (!isNum(firstRaw)) firstChar = 0;
  }
  const fd = doc.dictOf(fontDict.map.get("FontDescriptor"));
  const missingRaw = fd ? doc.resolve(fd.map.get("MissingWidth")) : null;
  const missing = isNum(missingRaw) && missingRaw > 0 ? missingRaw / 1000 : null;
  const stdKind = standardKind(baseFont);

  const widthOf = (code: number): number => {
    if (widths) {
      const idx = code - firstChar;
      if (idx >= 0 && idx < widths.length) {
        const w = widths[idx];
        if (w > 0) return w;
      }
    }
    if (missing !== null) return missing;
    return standardWidth(stdKind, code) / 1000;
  };

  // 复合字形名（如 f_i）拆开
  const fallbackTable = (code: number): string => {
    const v = encTable[code];
    if (v) return v;
    const nm = differences.get(code);
    if (nm) {
      const parts = nm.split("_").map(glyphNameToUnicode);
      const joined = parts.join("");
      if (joined) return joined;
    }
    return "";
  };

  // 标记：缺失 ToUnicode 且非标准编码时给出一次告警（在首次遇到无法映射的码位时）
  let warnedMap = false;
  return {
    desc,
    decode(bytes: Uint8Array): DecodedGlyph[] {
      const out: DecodedGlyph[] = [];
      for (let i = 0; i < bytes.length; i++) {
        const code = bytes[i];
        let text = "";
        if (toUnicode) {
          const m = toUnicode.lookupUnicode(code, 1);
          if (m !== null) text = m;
          else text = fallbackTable(code);
        } else {
          text = fallbackTable(code);
          if (!text && code >= 32 && code < 127) text = String.fromCharCode(code);
        }
        if (!text && !warnedMap && subtype !== "Type3" && code >= 32) {
          warnedMap = true;
          warn("pdf.font", `字体 ${baseFont || "(未命名)"} 中部分字形未能映射为 Unicode，已按系统字体近似或留空`);
        }
        const w = widthOf(code);
        // 复合字形（ToUnicode 映射出多字符）保持整段 advance
        out.push({ text, width: w > 0 ? w : 0.5, isSpace: code === SPACE });
      }
      return out;
    }
  };
}

/* ───────────── Type0 / CID 字体 ───────────── */

type CompositeMode = "identity" | "ucs2" | "utf16" | "embedded" | "legacy";

interface CompositeEncoding {
  mode: CompositeMode;
  charset?: string;
  cmap?: CMapTable;
}

function detectCompositeEncoding(encVal: PdfValue): CompositeEncoding {
  if (!isName(encVal)) return { mode: "identity" };
  const n = encVal.n;
  if (n === "Identity-H" || n === "Identity-V") return { mode: "identity" };
  if (/^Uni.*-UCS2-[HV]$/i.test(n)) return { mode: "ucs2" };
  if (/^Uni.*-UTF16-[HV]$/i.test(n)) return { mode: "utf16" };
  const lower = n.toLowerCase();
  if (lower.includes("gbk") || lower.includes("gb-euc") || lower.includes("gbpc-euc") || lower.includes("gb18030")) {
    return { mode: "legacy", charset: "gbk" };
  }
  if (lower.includes("b5") || lower.includes("big5") || lower.includes("eten")) return { mode: "legacy", charset: "big5" };
  if (lower.includes("rksj") || lower.includes("shift_jis") || lower.includes("sjis")) return { mode: "legacy", charset: "shift_jis" };
  if (lower.includes("ksc") || lower.includes("euc-kr") || lower.includes("korean")) return { mode: "legacy", charset: "euc-kr" };
  return { mode: "identity" };
}

function buildType0Font(doc: PdfDocumentReader, fontDict: PdfDict, baseFont: string, warn: WarnFn): PdfFontRuntime {
  const descRaw = doc.resolve(fontDict.map.get("DescendantFonts"));
  const descendants = isArray(descRaw) ? descRaw : [];
  const cidDict = descendants.length > 0 ? doc.dictOf(descendants[0]) : null;
  const cidBaseFont = cidDict ? stripSubset(resolveName(doc, cidDict.map.get("BaseFont"))) : baseFont;
  const dims = fontDims(doc, cidDict ?? fontDict, cidBaseFont || baseFont);
  // 中文字体族：Type0 默认使用带 CJK 回退的字体栈
  const n = (cidBaseFont || baseFont).toLowerCase();
  let family = dims.family;
  if (/simsun|song|nsimsun|stsong|songti|ming/.test(n)) {
    family = '"SimSun", "Songti SC", "Noto Serif CJK SC", "Times New Roman", serif';
  } else if (/kai/.test(n)) {
    family = '"KaiTi", "Kaiti SC", "STKaiti", serif';
  } else if (/hei|yahei|simhei|pingfang/.test(n)) {
    family = '"Microsoft YaHei", "SimHei", "PingFang SC", "Noto Sans CJK SC", Arial, sans-serif';
  } else {
    family = '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "SimSun", Arial, sans-serif';
  }
  const desc: PdfFontDesc = { family, bold: dims.bold, italic: dims.italic };

  // 编码
  const encVal = doc.resolve(fontDict.map.get("Encoding"));
  let encoding: CompositeEncoding;
  if (isStream(encVal)) {
    const dec = doc.decodeStream(encVal);
    encoding = { mode: "embedded", cmap: dec ? parseCMap(dec.data) : new CMapTable() };
  } else {
    encoding = detectCompositeEncoding(encVal);
  }
  if (isName(encVal) && encVal.n.endsWith("-V")) {
    warn("pdf.font", `字体 ${cidBaseFont || baseFont || "(未命名)"} 使用垂直排版编码（${encVal.n}），已近似按水平排版显示`);
  }
  const toUnicode = readToUnicode(doc, fontDict);

  // 宽度
  const widths = new Map<number, number>();
  const widthRanges: { lo: number; hi: number; w: number }[] = [];
  let defaultWidth = 1;
  if (cidDict) {
    const dwRaw = doc.resolve(cidDict.map.get("DW"));
    if (isNum(dwRaw) && dwRaw > 0) defaultWidth = dwRaw / 1000;
    const wArr = doc.resolve(cidDict.map.get("W"));
    if (isArray(wArr)) {
      let i = 0;
      while (i < wArr.length) {
        const c1 = doc.resolve(wArr[i++]);
        if (!isNum(c1)) continue;
        const next = i < wArr.length ? doc.resolve(wArr[i]) : null;
        if (isArray(next)) {
          i++;
          for (let k = 0; k < next.length; k++) {
            const w = doc.resolve(next[k]);
            if (isNum(w)) widths.set(Math.floor(c1) + k, w / 1000);
          }
        } else if (isNum(next) && i + 1 < wArr.length) {
          const c2 = next;
          const w = doc.resolve(wArr[i + 1]);
          i += 2;
          if (isNum(w)) {
            const wv = w / 1000;
            const lo = Math.floor(c1);
            const hi = Math.floor(c2);
            if (hi >= lo && hi - lo <= 65535) widthRanges.push({ lo, hi, w: wv });
          }
        } else {
          break;
        }
      }
    }
  }
  const widthForCid = (cid: number): number => {
    const v = widths.get(cid);
    if (v !== undefined) return v;
    for (const r of widthRanges) if (cid >= r.lo && cid <= r.hi) return r.w;
    return defaultWidth;
  };
  const heuristicWidth = (cp: number): number => {
    if (cp >= 0x2e80) return 1;
    if (cp === 32) return defaultWidth > 0 && defaultWidth < 0.9 ? defaultWidth : 0.5;
    return 0.5;
  };

  let decoder: TextDecoder | null = null;
  if (encoding.mode === "legacy" && encoding.charset && typeof TextDecoder !== "undefined") {
    try {
      decoder = new TextDecoder(encoding.charset);
    } catch {
      decoder = null;
    }
  }
  let warnedMissing = false;
  const missingWarn = (): void => {
    if (warnedMissing) return;
    warnedMissing = true;
    warn("pdf.font", `复合字体 ${cidBaseFont || baseFont || "(未命名)"} 缺少 ToUnicode 映射，部分文字无法还原，已留空但保留排版占位`);
  };

  return {
    desc,
    decode(bytes: Uint8Array): DecodedGlyph[] {
      const out: DecodedGlyph[] = [];
      let i = 0;
      const len = bytes.length;
      while (i < len) {
        let codeLen = 2;
        let code = 0;
        let cid = 0;
        let text: string | null = null;
        let widthEm = 0.5;
        const mode = encoding.mode;

        if (mode === "identity") {
          codeLen = Math.min(2, len - i);
          code = codeLen === 2 ? (bytes[i] << 8) | bytes[i + 1] : bytes[i];
          cid = code;
          if (codeLen === 2 && toUnicode) text = toUnicode.lookupUnicode(code, 2);
          if (text === null) {
            missingWarn();
            text = "";
          }
          widthEm = widthForCid(cid);
        } else if (mode === "embedded" && encoding.cmap) {
          const m = encoding.cmap.matchCode(bytes, i);
          codeLen = m > 0 ? Math.min(m, len - i) : Math.min(2, len - i);
          for (let k = 0; k < codeLen; k++) code = code * 256 + bytes[i + k];
          cid = encoding.cmap.lookupCid(code, codeLen) ?? code;
          if (toUnicode) text = toUnicode.lookupUnicode(code, codeLen);
          if (text === null) {
            missingWarn();
            text = "";
          }
          widthEm = widthForCid(cid);
        } else if (mode === "ucs2") {
          codeLen = Math.min(2, len - i);
          code = codeLen === 2 ? (bytes[i] << 8) | bytes[i + 1] : bytes[i];
          if (toUnicode) text = toUnicode.lookupUnicode(code, 2);
          if (text === null) text = code > 0 ? String.fromCharCode(code) : "";
          widthEm = widths.has(code) ? widthForCid(code) : heuristicWidth(code);
        } else if (mode === "utf16") {
          code = (bytes[i] << 8) | (i + 1 < len ? bytes[i + 1] : 0);
          let cp = code;
          codeLen = i + 1 < len ? 2 : 1;
          if (code >= 0xd800 && code <= 0xdbff && i + 3 < len) {
            const lo = (bytes[i + 2] << 8) | bytes[i + 3];
            if (lo >= 0xdc00 && lo <= 0xdfff) {
              cp = 0x10000 + ((code - 0xd800) << 10) + (lo - 0xdc00);
              codeLen = 4;
            }
          }
          if (toUnicode) text = toUnicode.lookupUnicode(code, 2);
          if (text === null) text = cp > 0 ? String.fromCodePoint(cp) : "";
          widthEm = widths.has(code) ? widthForCid(code) : heuristicWidth(cp);
        } else {
          // legacy（GBK / Big5 / Shift_JIS / EUC-KR）
          const b0 = bytes[i];
          const cs = encoding.charset ?? "";
          if (cs === "shift_jis") codeLen = b0 >= 0x81 && b0 <= 0x9f || b0 >= 0xe0 && b0 <= 0xfc ? 2 : 1;
          else if (cs === "euc-kr") codeLen = b0 >= 0xa1 ? 2 : 1;
          else codeLen = b0 >= 0x81 ? 2 : 1;
          codeLen = Math.min(codeLen, len - i);
          for (let k = 0; k < codeLen; k++) code = code * 256 + bytes[i + k];
          if (toUnicode) text = toUnicode.lookupUnicode(code, codeLen);
          if (text === null) {
            if (decoder) {
              try {
                text = decoder.decode(bytes.subarray(i, i + codeLen));
              } catch {
                text = "";
              }
            } else {
              missingWarn();
              text = "";
            }
          }
          widthEm = codeLen === 1 && code < 0x80 ? heuristicWidth(code) : 1;
        }
        if (codeLen <= 0) codeLen = 1;
        const isSpace = (mode === "legacy" || mode === "utf16") && code === 0x20 && codeLen === 1;
        out.push({ text: text ?? "", width: widthEm > 0 ? widthEm : defaultWidth, isSpace });
        i += codeLen;
      }
      return out;
    }
  };
}

/** 构建字体运行时（按字体字典缓存由调用方负责） */
export function buildPdfFont(fontValue: PdfValue, doc: PdfDocumentReader, warn: WarnFn): PdfFontRuntime | null {
  const fontDict = doc.dictOf(fontValue);
  if (!fontDict) return null;
  const subtype = resolveName(doc, fontDict.map.get("Subtype"));
  const baseFont = stripSubset(resolveName(doc, fontDict.map.get("BaseFont")));
  if (subtype === "Type0") return buildType0Font(doc, fontDict, baseFont, warn);
  return buildSimpleFont(doc, fontDict, baseFont, warn);
}

// 供测试导出
export const __fontInternals = { parseCMap, glyphNameToUnicode, standardWidth, standardKind };
