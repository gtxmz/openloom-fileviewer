import {
  OpenLoomFileViewerError,
  type ParseContext,
  type ZipArchive
} from "@open-loom.com/fileviewer-core";
import { fillChartRefData } from "../chartRef";
import { charsToPx, defaultDigitWidthPx } from "../colwidth";
import { evaluateWorkbookFormulas } from "../formula";
import { formatCellValue } from "../numfmt";
import type {
  SheetCell,
  SheetCfRule,
  SheetComment,
  SheetConditionalFormatting,
  SheetData,
  SheetDataValidation,
  SheetDefinedName,
  SheetDvType,
  SheetFreeze,
  SheetMerge,
  WorkbookDoc
} from "../model";
import { encodeColName } from "../xlsx/refs";
import {
  findZipEntry,
  parseSheetRels,
  parseThemeColors,
  type ParsedStyles,
  type SheetRel
} from "../xlsx/parse";
import {
  Biff12Reader,
  SharedFormulaIndex,
  decodeRk,
  decodeXlsbFormula,
  parseBrtColor,
  parseSharedFormula,
  quoteExternalSheetName,
  quoteSheetName,
  readF64,
  readI32,
  readRichStr,
  readU16,
  readU32,
  readXLNullableWideString,
  readXLWideString,
  sharedFormulaAnchorRow,
  xlsbErrorText,
  type ColorCtx,
  type SharedFormulaRecord,
  type XlsbFormulaCtx
} from "./records";
import { parseSstBin, parseStylesBin, richRunsFromBiff, type XlsbSstEntry } from "./styles";

// 记录号（MS-XLSB 2.3 Record Enumeration）
const REC_ROW_HDR = 0x0000;
const REC_END_SHEET_DATA = 0x0092;
const REC_WS_FMT_INFO = 0x01e5;
const REC_COL_INFO = 0x003c;
const REC_PANE = 0x0097;
const REC_MERGE_CELL = 0x00b0;
const REC_SHR_FMLA = 0x01ab;
const REC_ARR_FMLA = 0x01aa;
const REC_DVAL = 0x0040;

const REC_WB_PROP = 0x0099;
const REC_BUNDLE_SH = 0x009c;
const REC_NAME = 0x0027;
const REC_SUP_BOOK_SRC = 0x0163;
const REC_SUP_SELF = 0x0165;
const REC_SUP_SAME = 0x0166;
const REC_SUP_ADDIN = 0x029b;
const REC_EXTERN_SHEET = 0x016a;
const REC_SUP_TABS = 0x0167;

const REC_CF_BEGIN = 0x01cd;
const REC_CF_END = 0x01ce;
const REC_CF_RULE_BEGIN = 0x01cf;
const REC_CF_RULE_END = 0x01d0;
const REC_CF_ICON_SET_BEGIN = 0x01d1;
const REC_CF_DATABAR_BEGIN = 0x01d3;
const REC_CF_CFVO = 0x01d7;
const REC_CF_COLOR = 0x0234;

const REC_COMMENT_AUTHOR = 0x0278;
const REC_COMMENT_BEGIN = 0x027b;
const REC_COMMENT_END = 0x027c;
const REC_COMMENT_TEXT = 0x027d;

const CF_OPERATORS = [
  "between",
  "notBetween",
  "equal",
  "notEqual",
  "greaterThan",
  "lessThan",
  "greaterThanOrEqual",
  "lessThanOrEqual"
];
const CF_TEXT_OPS = ["containsText", "notContainsText", "beginsWith", "endsWith"];
const CF_TIME_PERIODS = [
  "today",
  "yesterday",
  "last7Days",
  "thisWeek",
  "lastWeek",
  "lastMonth",
  "tomorrow",
  "nextWeek",
  "nextMonth",
  "thisMonth"
];
const ICON_SET_NAMES = [
  "3Arrows",
  "3ArrowsGray",
  "3Flags",
  "3TrafficLights1",
  "3TrafficLights2",
  "3Signs",
  "3Symbols",
  "3Symbols2",
  "4Arrows",
  "4ArrowsGray",
  "4RedToBlack",
  "4Rating",
  "4TrafficLights",
  "5Arrows",
  "5ArrowsGray",
  "5Rating",
  "5Quarters"
];
const DV_TYPES: SheetDvType[] = ["none", "whole", "decimal", "list", "date", "time", "textLength", "custom"];

interface RawBundle {
  name: string;
  path: string;
  kind: "worksheet" | "macrosheet" | "chartsheet" | "dialogsheet" | "unknown";
}

interface SupportingBook {
  /** 外部工作簿编号（1 基）；0 表示 addin */
  ordinal: number;
  names: string[];
}

interface RawDefinedName {
  name: string;
  itab: number;
  hidden: boolean;
  rgce: Uint8Array;
}

interface WorkbookScan {
  date1904: boolean;
  bundles: RawBundle[];
  definedNames: SheetDefinedName[];
  externSheets: string[];
  names: string[];
}

function rangeToRef(r1: number, c1: number, r2: number, c2: number): string {
  const a = `${encodeColName(c1)}${r1 + 1}`;
  if (r1 === r2 && c1 === c2) return a;
  return `${a}:${encodeColName(c2)}${r2 + 1}`;
}

/** 读取外部链接工作簿的工作表名（xl/externalLinks/externalLinkN.bin 的首个 BrtSupTabs） */
function readExternalSheetNames(zip: ZipArchive, rels: Map<string, SheetRel>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [id, rel] of rels) {
    if (!(/\/externalLink$/i.test(rel.type) || /\/externalLinks\//i.test(rel.target))) continue;
    const actual = findZipEntry(zip, rel.target);
    if (!actual) continue;
    try {
      const data = zip.read(actual);
      const reader = new Biff12Reader(data);
      while (reader.next()) {
        if (reader.type !== REC_SUP_TABS) continue;
        const b = reader.payload;
        if (b.length < 4) break;
        const count = readU32(b, 0);
        const names: string[] = [];
        let pos = 4;
        for (let i = 0; i < count && pos < b.length; i++) {
          const s = readXLWideString(b, pos);
          if (s.next <= pos) break;
          names.push(s.text);
          pos = s.next;
        }
        out.set(id, names);
        break;
      }
    } catch {
      /* 外部链接损坏忽略 */
    }
  }
  return out;
}

function scanWorkbook(
  data: Uint8Array,
  rels: Map<string, SheetRel>,
  externalNames: Map<string, string[]>
): WorkbookScan {
  let date1904 = false;
  const bundles: RawBundle[] = [];
  const rawNames: RawDefinedName[] = [];
  const supportingBooks: Array<SupportingBook | null> = [];
  let externalCount = 0;
  let xti: Array<{ book: number; first: number }> = [];

  const reader = new Biff12Reader(data);
  while (reader.next()) {
    const type = reader.type;
    const b = reader.payload;
    switch (type) {
      case REC_WB_PROP:
        if (b.length >= 1 && (b[0] & 0x01) !== 0) date1904 = true;
        break;
      case REC_BUNDLE_SH: {
        if (b.length < 12) break;
        const rel = readXLNullableWideString(b, 8);
        const nameRes = readXLWideString(b, rel.next);
        const relId = rel.text;
        const target = (relId ? rels.get(relId)?.target : undefined) ?? `xl/worksheets/sheet${bundles.length + 1}.bin`;
        const lower = `/${target.toLowerCase()}/`;
        let kind: RawBundle["kind"] = "unknown";
        if (lower.includes("/chartsheets/")) kind = "chartsheet";
        else if (lower.includes("/dialogsheets/")) kind = "dialogsheet";
        else if (lower.includes("/macrosheets/")) kind = "macrosheet";
        else if (lower.includes("/worksheets/")) kind = "worksheet";
        bundles.push({ name: nameRes.text || `Sheet${bundles.length + 1}`, path: target, kind });
        break;
      }
      case REC_SUP_BOOK_SRC: {
        const relId = readXLWideString(b, 0).text;
        supportingBooks.push({ ordinal: ++externalCount, names: externalNames.get(relId) ?? [] });
        break;
      }
      case REC_SUP_SELF:
      case REC_SUP_SAME:
        supportingBooks.push(null);
        break;
      case REC_SUP_ADDIN:
        supportingBooks.push({ ordinal: 0, names: [] });
        break;
      case REC_EXTERN_SHEET: {
        if (b.length < 4) break;
        const cxti = readU32(b, 0);
        const max = Math.min(cxti, Math.floor((b.length - 4) / 12));
        const list: Array<{ book: number; first: number }> = [];
        for (let i = 0; i < max; i++) {
          const off = 4 + i * 12;
          list.push({ book: readU32(b, off), first: readI32(b, off + 4) });
        }
        xti = list;
        break;
      }
      case REC_NAME: {
        if (b.length < 13) break;
        const flags = readU32(b, 0);
        const itab = readU32(b, 5);
        const nameRes = readXLWideString(b, 9);
        const cceOff = nameRes.next;
        if (!nameRes.text || cceOff + 4 > b.length) break;
        const cce = readU32(b, cceOff);
        const start = cceOff + 4;
        if (start + cce > b.length) break;
        rawNames.push({ name: nameRes.text, itab, hidden: (flags & 0x01) !== 0, rgce: b.subarray(start, start + cce) });
        break;
      }
      default:
        break;
    }
  }

  const bundleNames = bundles.map(x => x.name);
  const externSheets = xti.map(x => {
    if (x.first === -2) return "#ThisWorkbook";
    if (x.first === -1) return "#InvalidWorkSheet";
    const sup = supportingBooks[x.book];
    if (sup) {
      if (sup.ordinal > 0) {
        const nm = sup.names[x.first];
        return nm !== undefined ? quoteExternalSheetName(sup.ordinal, nm) : "#Unknown";
      }
      return "#Unknown";
    }
    if (x.first >= 0 && x.first < bundleNames.length) return quoteSheetName(bundleNames[x.first]);
    return "#Unknown";
  });

  const names = rawNames.map(n => n.name);
  const definedNames: SheetDefinedName[] = [];
  for (const n of rawNames) {
    const formula = decodeXlsbFormula(n.rgce, {
      externSheets,
      names,
      anchor: { row: 0, col: 0 }
    });
    if (!formula) continue;
    const def: SheetDefinedName = { name: n.name, formula };
    if (n.itab !== 0xffffffff) def.localSheetId = n.itab;
    if (n.hidden) def.hidden = true;
    definedNames.push(def);
  }

  return { date1904, bundles, definedNames, externSheets, names };
}

/** 解析单个范围集合 UncheckedSqRfX（crfx + rgrfx） */
function readSqRfX(b: Uint8Array, off: number): { ranges: SheetMerge[]; next: number } {
  const ranges: SheetMerge[] = [];
  if (off + 4 > b.length) return { ranges, next: b.length };
  const crfx = readI32(b, off);
  if (crfx <= 0) return { ranges, next: off + 4 };
  const max = Math.min(crfx, Math.floor((b.length - off - 4) / 16));
  let pos = off + 4;
  for (let i = 0; i < max; i++, pos += 16) {
    const rw1 = readU32(b, pos);
    const rw2 = readU32(b, pos + 4);
    const c1 = readU32(b, pos + 8);
    const c2 = readU32(b, pos + 12);
    if (rw1 > 0xfffff || rw2 > 0xfffff || c1 > 0x3fff || c2 > 0x3fff) continue;
    ranges.push({
      r1: Math.min(rw1, rw2),
      r2: Math.max(rw1, rw2),
      c1: Math.min(c1, c2),
      c2: Math.max(c1, c2)
    });
  }
  return { ranges, next: pos };
}

/** CFParsedFormula / DVParsedFormula / CFVOParsedFormula：cce + rgce + cb + rgcb */
function readParsedFormulaAt(
  b: Uint8Array,
  off: number,
  ctx: XlsbFormulaCtx
): { formula?: string; next: number } {
  if (off + 4 > b.length) return { next: b.length };
  const cce = readU32(b, off);
  const rgEnd = off + 4 + cce;
  if (rgEnd > b.length) return { next: b.length };
  let next = rgEnd;
  if (next + 4 <= b.length) {
    const cb = readU32(b, next);
    const after = next + 4 + cb;
    next = after <= b.length ? after : b.length;
  } else {
    next = b.length;
  }
  if (cce === 0) return { next };
  const formula = decodeXlsbFormula(b.subarray(off + 4, rgEnd), ctx);
  return { formula, next };
}

/** 单元格公式记录内的 cce + rgce */
function readCellFormula(b: Uint8Array, cceOff: number): Uint8Array | undefined {
  if (cceOff + 4 > b.length) return undefined;
  const cce = readU32(b, cceOff);
  const start = cceOff + 4;
  if (cce === 0 || start + cce > b.length) return undefined;
  return b.subarray(start, start + cce);
}

function parseCfvo(b: Uint8Array, ctx: XlsbFormulaCtx): { type: string; val?: string } | null {
  if (b.length < 24) return null;
  const iType = readU32(b, 0);
  const numParam = readF64(b, 4);
  if (iType === 2) return { type: "min" };
  if (iType === 3) return { type: "max" };
  const cbFmla = readU32(b, 20);
  let formula: string | undefined;
  if (cbFmla > 0 || iType === 7) {
    let cce = readU32(b, 24);
    if (cce === 0 || 28 + cce > b.length) cce = cbFmla;
    if (cce > 0 && 28 + cce <= b.length) {
      const f = decodeXlsbFormula(b.subarray(28, 28 + cce), ctx);
      if (f) formula = f;
    }
  }
  if (formula !== undefined && (cbFmla > 0 || iType === 7)) return { type: "formula", val: formula };
  const val = String(numParam);
  switch (iType) {
    case 1:
      return { type: "num", val };
    case 4:
      return { type: "percent", val };
    case 5:
      return { type: "percentile", val };
    case 7:
      return formula !== undefined ? { type: "formula", val: formula } : null;
    default:
      return null;
  }
}

interface ParsedRuleBegin {
  rule: SheetCfRule | null;
  mode: "none" | "colorScale" | "dataBar" | "iconSet";
}

function parseCfRuleBegin(b: Uint8Array, formulaCtx: XlsbFormulaCtx): ParsedRuleBegin {
  if (b.length < 30) return { rule: null, mode: "none" };
  const iType = readU32(b, 0);
  const iTemplate = readU32(b, 4);
  const dxfId = readU32(b, 8);
  const iPri = readI32(b, 12);
  const iParam = readU32(b, 16);
  const flags = readU16(b, 28);
  const cb1 = b.length >= 34 ? readU32(b, 30) : 0;
  const cb2 = b.length >= 38 ? readU32(b, 34) : 0;

  let strParam: string | null = null;
  let f1: string | undefined;
  let f2: string | undefined;
  if (b.length >= 46) {
    const str = readXLNullableWideString(b, 42);
    strParam = str.text;
    let pos = str.next;
    if (cb1 !== 0) {
      const r = readParsedFormulaAt(b, pos, formulaCtx);
      if (r.formula) f1 = r.formula;
      pos = r.next;
    }
    if (cb2 !== 0) {
      const r = readParsedFormulaAt(b, pos, formulaCtx);
      if (r.formula) f2 = r.formula;
    }
  }

  if (iType === 3) {
    const rule: SheetCfRule = { type: "colorScale", priority: iPri };
    if (flags & 0x02) rule.stopIfTrue = true;
    return { rule, mode: "colorScale" };
  }
  if (iType === 4) {
    const rule: SheetCfRule = { type: "dataBar", priority: iPri };
    if (flags & 0x02) rule.stopIfTrue = true;
    return { rule, mode: "dataBar" };
  }
  if (iType === 6) {
    const rule: SheetCfRule = { type: "iconSet", priority: iPri };
    if (flags & 0x02) rule.stopIfTrue = true;
    return { rule, mode: "iconSet" };
  }

  let rule: SheetCfRule | null = null;
  if (iType === 1) {
    const op = CF_OPERATORS[iParam];
    rule = { type: "cellIs", priority: iPri };
    if (op) rule.operator = op;
    const fs: string[] = [];
    if (f1 !== undefined) fs.push(f1);
    if (f2 !== undefined) fs.push(f2);
    if (fs.length > 0) rule.formulas = fs;
  } else if (iType === 2) {
    switch (iTemplate) {
      case 0:
      case 1: {
        rule = { type: "expression", priority: iPri };
        if (f1 !== undefined) rule.formulas = [f1];
        break;
      }
      case 7:
        rule = { type: "uniqueValues", priority: iPri };
        break;
      case 8: {
        const t = CF_TEXT_OPS[iParam] ?? "containsText";
        rule = { type: t as SheetCfRule["type"], priority: iPri };
        if (strParam) rule.text = strParam;
        if (f1 !== undefined) rule.formulas = [f1];
        break;
      }
      case 9:
        rule = { type: "containsBlanks", priority: iPri };
        if (f1 !== undefined) rule.formulas = [f1];
        break;
      case 10:
        rule = { type: "notContainsBlanks", priority: iPri };
        if (f1 !== undefined) rule.formulas = [f1];
        break;
      case 11:
        rule = { type: "containsErrors", priority: iPri };
        if (f1 !== undefined) rule.formulas = [f1];
        break;
      case 12:
        rule = { type: "notContainsErrors", priority: iPri };
        if (f1 !== undefined) rule.formulas = [f1];
        break;
      case 25:
      case 26: {
        rule = { type: "aboveAverage", priority: iPri, aboveAverage: iTemplate === 25 };
        if (iParam > 0) rule.stdDev = iParam;
        break;
      }
      case 27:
        rule = { type: "duplicateValues", priority: iPri };
        break;
      case 29:
      case 30:
        rule = { type: "aboveAverage", priority: iPri, aboveAverage: iTemplate === 29, equalAverage: true };
        break;
      default:
        if (iTemplate >= 15 && iTemplate <= 24) {
          rule = { type: "timePeriod", priority: iPri };
          const tp = CF_TIME_PERIODS[iParam];
          if (tp) rule.timePeriod = tp;
          if (f1 !== undefined) rule.formulas = [f1];
        }
        break;
    }
  } else if (iType === 5) {
    rule = { type: "top10", priority: iPri, rank: iParam > 0 ? iParam : 10 };
    if (flags & 0x08) rule.bottom = true;
    if (flags & 0x10) rule.percent = true;
  }
  if (!rule) return { rule: null, mode: "none" };
  if (flags & 0x02) rule.stopIfTrue = true;
  if (dxfId !== 0xffffffff) rule.dxfId = dxfId;
  return { rule, mode: "none" };
}

function parseDValRecord(b: Uint8Array, formulaCtx: XlsbFormulaCtx): SheetDataValidation | null {
  if (b.length < 4) return null;
  const valType = b[0] & 0x0f;
  const fAllowBlank = (b[1] & 0x01) !== 0;
  const fSuppressCombo = (b[1] & 0x02) !== 0;
  const fShowInputMsg = (b[2] & 0x04) !== 0;
  const typOperator = (b[2] >> 4) & 0x0f;
  const { ranges, next } = readSqRfX(b, 4);
  if (ranges.length === 0) return null;

  let pos = next;
  const errorTitle = readXLNullableWideString(b, pos);
  pos = errorTitle.next;
  const errorText = readXLNullableWideString(b, pos);
  pos = errorText.next;
  const promptTitle = readXLNullableWideString(b, pos);
  pos = promptTitle.next;
  const prompt = readXLNullableWideString(b, pos);
  pos = prompt.next;
  const f1 = readParsedFormulaAt(b, pos, formulaCtx);
  const f2 = readParsedFormulaAt(b, f1.next, formulaCtx);

  const type: SheetDvType = DV_TYPES[valType] ?? "none";
  const dv: SheetDataValidation = { ranges, type };
  if (
    (type === "whole" || type === "decimal" || type === "date" || type === "time" || type === "textLength") &&
    typOperator < CF_OPERATORS.length
  ) {
    dv.operator = CF_OPERATORS[typOperator];
  }
  const formula1 = f1.formula && f1.formula !== "" ? f1.formula : undefined;
  const formula2 = f2.formula && f2.formula !== "" ? f2.formula : undefined;
  if (type === "list") {
    if (formula1 !== undefined) {
      const t = formula1.trim();
      if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
        const inner = t.slice(1, -1).replace(/""/g, '"');
        dv.listItems = inner.split(",").map(s => s.trim());
      } else {
        dv.listRef = formula1;
      }
    }
  } else if (formula1 !== undefined) {
    dv.formula1 = formula1;
  }
  if (formula2 !== undefined) dv.formula2 = formula2;
  if (fAllowBlank) dv.allowBlank = true;
  if (fSuppressCombo) dv.showDropDown = true;
  dv.showInputMessage = fShowInputMsg;
  if (promptTitle.text) dv.promptTitle = promptTitle.text;
  if (prompt.text) dv.prompt = prompt.text;
  const error = errorText.text || errorTitle.text;
  if (error) dv.error = error;
  return dv;
}

function parseCommentsBin(data: Uint8Array): SheetComment[] {
  const out: SheetComment[] = [];
  const authors: string[] = [];
  let pending: { r: number; c: number; iauthor: number; text: string } | null = null;
  const flush = () => {
    if (!pending) return;
    out.push({
      r: pending.r,
      c: pending.c,
      author: authors[pending.iauthor] ?? "",
      text: pending.text
    });
    pending = null;
  };
  const reader = new Biff12Reader(data);
  while (reader.next()) {
    const b = reader.payload;
    switch (reader.type) {
      case REC_COMMENT_AUTHOR:
        authors.push(readXLWideString(b, 0).text);
        break;
      case REC_COMMENT_BEGIN:
        flush();
        if (b.length >= 20) {
          pending = { r: readU32(b, 4), c: readU32(b, 12), iauthor: readI32(b, 0), text: "" };
        }
        break;
      case REC_COMMENT_TEXT: {
        const rich = readRichStr(b, 0);
        if (pending && rich) pending.text += rich.text;
        break;
      }
      case REC_COMMENT_END:
        flush();
        break;
      default:
        break;
    }
  }
  flush();
  return out;
}

interface SheetParseContext {
  sst: XlsbSstEntry[];
  styles: ParsedStyles;
  date1904: boolean;
  externSheets: string[];
  names: string[];
}

interface PendingFormula {
  cell: SheetCell;
  row: number;
  col: number;
  rgce: Uint8Array;
}

function parseWorksheetBin(
  zip: ZipArchive,
  path: string,
  name: string,
  opts: SheetParseContext,
  ctx: ParseContext,
  colorCtx: ColorCtx
): SheetData {
  const { sst, styles, date1904, externSheets, names } = opts;
  const mdw = defaultDigitWidthPx(styles.defaultFont);

  let defColWidthChars = 8.43;
  let defColWidthExplicit = false;
  let defRowHeightPx = 20;

  const colWidths: Record<number, number> = {};
  const hiddenCols: number[] = [];
  const rowHeights: Record<number, number> = {};
  const autoRows: number[] = [];
  const hiddenRows: number[] = [];
  let freeze: SheetFreeze | undefined;
  const merges: SheetMerge[] = [];
  const rows: Record<number, Record<number, SheetCell>> = {};
  let maxRow = -1;
  let maxCol = -1;

  let curRow: number | undefined;
  let lastCol = -1;
  const pendingFormulas: PendingFormula[] = [];
  const sharedRecords: Array<{ kind: "shared" | "array"; rec: SharedFormulaRecord }> = [];
  const dataValidations: SheetDataValidation[] = [];

  const formulaCtx: XlsbFormulaCtx = { externSheets, names, anchor: { row: 0, col: 0 } };
  const decodeAt = (rgce: Uint8Array, row: number, col: number): string | undefined => {
    formulaCtx.anchor.row = row;
    formulaCtx.anchor.col = col;
    return decodeXlsbFormula(rgce, formulaCtx);
  };

  // 条件格式状态
  const cfs: SheetConditionalFormatting[] = [];
  let cfCurrent: SheetConditionalFormatting | null = null;
  let cfRule: SheetCfRule | null = null;
  let cfMode: "none" | "colorScale" | "dataBar" | "iconSet" = "none";
  let cfIconSet: string | null = null;
  let cfIconShowValue = true;
  let cfCfvos: { type: string; val?: string }[] = [];
  let cfColors: string[] = [];

  const finishCfRule = () => {
    if (cfRule && cfCurrent) {
      if (cfMode === "colorScale") {
        if (cfCfvos.length > 0) cfRule.cfvo = cfCfvos;
        if (cfColors.length > 0) cfRule.colors = cfColors;
        cfCurrent.rules.push(cfRule);
      } else if (cfMode === "dataBar") {
        if (cfCfvos.length > 0) cfRule.cfvo = cfCfvos;
        cfCurrent.rules.push(cfRule);
      } else if (cfMode === "iconSet") {
        if (cfIconSet !== null) {
          cfRule.iconSet = cfIconSet;
          cfRule.showValue = cfIconShowValue;
          if (cfCfvos.length > 0) cfRule.cfvo = cfCfvos;
          cfCurrent.rules.push(cfRule);
        }
      } else {
        cfCurrent.rules.push(cfRule);
      }
    }
    cfRule = null;
    cfMode = "none";
    cfCfvos = [];
    cfColors = [];
    cfIconSet = null;
  };
  const finishCfGroup = () => {
    finishCfRule();
    if (cfCurrent && cfCurrent.ranges.length > 0 && cfCurrent.rules.length > 0) cfs.push(cfCurrent);
    cfCurrent = null;
  };

  const reader = new Biff12Reader(zip.read(path));
  let recordIndex = 0;
  while (reader.next()) {
    recordIndex++;
    if ((recordIndex & 0x3ff) === 0) ctx.throwIfAborted();
    const type = reader.type;
    const b = reader.payload;

    if (type === REC_END_SHEET_DATA) {
      // 工作表数据区结束；后续为视图/CF/DV 等记录
    }

    // 单元格记录：BrtCell* / BrtFmla*（0x01..0x0B）与 Short 变体（0x0C..0x12）
    if (type >= 0x0001 && type <= 0x0012) {
      const isShort = type >= 0x000c;
      const kind = isShort ? type - 0x000b : type;
      let col: number;
      let style = 0;
      let valOff: number;
      if (isShort) {
        col = lastCol < 0 ? 0 : lastCol + 1;
        valOff = 4;
        if (b.length >= 3) style = b[0] | (b[1] << 8) | (b[2] << 16);
      } else {
        if (b.length < 4) continue;
        col = readU32(b, 0);
        valOff = 8;
        if (b.length >= 7) style = b[4] | (b[5] << 8) | (b[6] << 16);
      }
      lastCol = col;
      if (curRow === undefined) continue;
      const row = curRow;
      const fmt = styles.formats[style];

      let cell: SheetCell | null = null;
      let rgce: Uint8Array | undefined;

      switch (kind) {
        case 1: {
          // BrtCellBlank
          if (style > 0) cell = { v: "", s: style };
          break;
        }
        case 2: {
          // BrtCellRk
          if (b.length < valOff + 4) break;
          const num = decodeRk(readU32(b, valOff));
          cell = { v: formatCellValue(num, fmt, { date1904 }), type: "n", raw: num };
          break;
        }
        case 3: {
          // BrtCellError
          if (b.length < valOff + 1) break;
          cell = { v: xlsbErrorText(b[valOff]), type: "e" };
          break;
        }
        case 4: {
          // BrtCellBool
          if (b.length < valOff + 1) break;
          cell = { v: b[valOff] !== 0 ? "TRUE" : "FALSE", type: "b" };
          break;
        }
        case 5: {
          // BrtCellReal
          if (b.length < valOff + 8) break;
          const num = readF64(b, valOff);
          cell = { v: formatCellValue(num, fmt, { date1904 }), type: "n", raw: num };
          break;
        }
        case 6: {
          // BrtCellSt
          if (b.length < valOff) break;
          const text = readXLWideString(b, valOff).text;
          const v = formatCellValue(text, fmt, { date1904 });
          if (v === "" && style === 0) break;
          cell = { v, type: "s" };
          break;
        }
        case 7: {
          // BrtCellIsst
          if (b.length < valOff + 4) break;
          const idx = readU32(b, valOff);
          const entry = idx < sst.length ? sst[idx] : undefined;
          const text = entry?.text ?? "";
          const v = formatCellValue(text, fmt, { date1904 });
          if (v === "" && style === 0) break;
          cell = { v, type: "s" };
          if (entry && entry.runs.length > 0 && v === text) {
            const runs = richRunsFromBiff(styles.fonts ?? [], text, entry.runs);
            if (runs) cell.runs = runs;
          }
          break;
        }
        case 8: {
          // BrtFmlaString
          if (isShort || b.length < 12) break;
          const s = readXLWideString(b, valOff);
          const v = formatCellValue(s.text, fmt, { date1904 });
          rgce = readCellFormula(b, s.next + 2);
          if (v === "" && style === 0 && !rgce) break;
          cell = { v, type: "str" };
          break;
        }
        case 9: {
          // BrtFmlaNum
          if (isShort || b.length < valOff + 8) break;
          const num = readF64(b, valOff);
          rgce = readCellFormula(b, 18);
          cell = { v: formatCellValue(num, fmt, { date1904 }), type: "n", raw: num };
          break;
        }
        case 10: {
          // BrtFmlaBool
          if (isShort || b.length < valOff + 1) break;
          rgce = readCellFormula(b, 11);
          cell = { v: b[valOff] !== 0 ? "TRUE" : "FALSE", type: "b" };
          break;
        }
        case 11: {
          // BrtFmlaError
          if (isShort || b.length < valOff + 1) break;
          rgce = readCellFormula(b, 11);
          cell = { v: xlsbErrorText(b[valOff]), type: "e" };
          break;
        }
        default:
          break;
      }
      if (!cell) continue;
      if (style > 0) cell.s = style;
      if (!rows[row]) rows[row] = {};
      rows[row][col] = cell;
      if (row > maxRow) maxRow = row;
      if (col > maxCol) maxCol = col;
      if (rgce) pendingFormulas.push({ cell, row, col, rgce });
      continue;
    }

    switch (type) {
      case REC_WS_FMT_INFO: {
        if (b.length < 10) break;
        const dxGCol = readU32(b, 0);
        const cchDefColWidth = readU16(b, 4);
        const miyDefRwHeight = readU16(b, 6);
        const flags = readU16(b, 8);
        if (dxGCol !== 0xffffffff && dxGCol > 0) {
          defColWidthChars = dxGCol / 256;
          defColWidthExplicit = true;
        } else if (dxGCol === 0xffffffff && cchDefColWidth > 0) {
          defColWidthChars = cchDefColWidth;
          defColWidthExplicit = true;
        }
        if (flags & 0x01) {
          const h = Math.max(1, Math.round(miyDefRwHeight / 15));
          if (h > 0) defRowHeightPx = h;
        }
        break;
      }
      case REC_COL_INFO: {
        if (b.length < 18) break;
        const colFirst = readU32(b, 0);
        const colLast = Math.min(readU32(b, 4), 16383);
        const coldx = readU32(b, 8);
        const flags = readU16(b, 16);
        const hidden = (flags & 0x01) !== 0;
        const wpx = coldx > 0 ? charsToPx(coldx / 256, mdw) : 0;
        if (colFirst > colLast) break;
        for (let c = colFirst; c <= colLast; c++) {
          if (wpx > 0) colWidths[c] = wpx;
          if (hidden) hiddenCols.push(c);
        }
        break;
      }
      case REC_PANE: {
        if (b.length < 29) break;
        const flags = b[28];
        if ((flags & 0x03) === 0) break;
        const xs = Math.round(readF64(b, 0));
        const ys = Math.round(readF64(b, 8));
        if (xs > 0 || ys > 0) freeze = { rows: Math.max(0, xs), cols: Math.max(0, ys) };
        break;
      }
      case REC_ROW_HDR: {
        lastCol = -1;
        if (b.length < 4) {
          curRow = undefined;
          break;
        }
        const row = readU32(b, 0);
        if (row > 0xfffff) {
          curRow = undefined;
          break;
        }
        curRow = row;
        if (b.length < 12) break;
        const miyRw = readU16(b, 8);
        const bits = b[11];
        const hidden = (bits & 0x10) !== 0;
        const custom = (bits & 0x20) !== 0;
        if (hidden) hiddenRows.push(row);
        if (custom) {
          if (miyRw > 0) rowHeights[row] = Math.max(1, Math.round(miyRw / 15));
        } else {
          autoRows.push(row);
        }
        break;
      }
      case REC_MERGE_CELL: {
        if (b.length < 16) break;
        const rw1 = readU32(b, 0);
        const rw2 = readU32(b, 4);
        const c1 = readU32(b, 8);
        const c2 = readU32(b, 12);
        if (rw1 > 0xfffff || rw2 > 0xfffff || c1 > 0x3fff || c2 > 0x3fff) break;
        const m: SheetMerge = {
          r1: Math.min(rw1, rw2),
          r2: Math.max(rw1, rw2),
          c1: Math.min(c1, c2),
          c2: Math.max(c1, c2)
        };
        merges.push(m);
        if (m.r2 > maxRow) maxRow = m.r2;
        if (m.c2 > maxCol) maxCol = m.c2;
        break;
      }
      case REC_SHR_FMLA:
      case REC_ARR_FMLA: {
        const rec = parseSharedFormula(b, type === REC_ARR_FMLA ? 17 : 16);
        if (rec) sharedRecords.push({ kind: type === REC_ARR_FMLA ? "array" : "shared", rec });
        break;
      }
      case REC_DVAL: {
        const dv = parseDValRecord(b, formulaCtx);
        if (dv) dataValidations.push(dv);
        break;
      }
      case REC_CF_BEGIN: {
        finishCfGroup();
        const { ranges } = readSqRfX(b, 8);
        cfCurrent = { ranges, rules: [] };
        break;
      }
      case REC_CF_END: {
        finishCfGroup();
        break;
      }
      case REC_CF_RULE_BEGIN: {
        finishCfRule();
        if (!cfCurrent) break;
        const parsed = parseCfRuleBegin(b, formulaCtx);
        cfRule = parsed.rule;
        cfMode = parsed.mode;
        cfCfvos = [];
        cfColors = [];
        cfIconSet = null;
        cfIconShowValue = true;
        break;
      }
      case REC_CF_RULE_END: {
        finishCfRule();
        break;
      }
      case REC_CF_ICON_SET_BEGIN: {
        if (cfMode === "iconSet" && b.length >= 6) {
          const iSet = readU32(b, 0);
          const flags = readU16(b, 4);
          cfIconSet = iSet < ICON_SET_NAMES.length ? ICON_SET_NAMES[iSet] : null;
          cfIconShowValue = (flags & 0x02) === 0;
        }
        break;
      }
      case REC_CF_DATABAR_BEGIN: {
        if (cfMode === "dataBar" && cfRule && b.length >= 3) cfRule.showValue = b[2] !== 0;
        break;
      }
      case REC_CF_CFVO: {
        if (cfMode === "none") break;
        const v = parseCfvo(b, formulaCtx);
        if (v) cfCfvos.push(v);
        break;
      }
      case REC_CF_COLOR: {
        if (cfMode === "colorScale") {
          const color = parseBrtColor(b, 0, colorCtx);
          if (color) cfColors.push(color);
        } else if (cfMode === "dataBar" && cfRule) {
          const color = parseBrtColor(b, 0, colorCtx);
          if (color) cfRule.barColor = color;
        }
        break;
      }
      default:
        break;
    }
  }
  finishCfGroup();

  // 共享/数组/普通公式
  if (pendingFormulas.length > 0) {
    const shrIndex = new SharedFormulaIndex(sharedRecords.map(e => e.rec.range));
    for (const item of pendingFormulas) {
      const anchorRow = sharedFormulaAnchorRow(item.rgce);
      if (anchorRow !== undefined) {
        const idx = shrIndex.find(item.row, item.col);
        if (idx === undefined) continue;
        const entry = sharedRecords[idx];
        const { r1, c1, r2, c2 } = entry.rec.range;
        const f = decodeAt(entry.rec.rgce, item.row, item.col);
        if (entry.kind === "array") {
          item.cell.fType = "array";
          if (r1 === r2 && c1 === c2) {
            if (item.row === r1 && item.col === c1 && f) item.cell.f = f;
          } else {
            if (f) item.cell.fRef = rangeToRef(r1, c1, r2, c2);
            if (item.row === r1 && item.col === c1 && f) item.cell.f = f;
          }
        } else {
          if (f) {
            item.cell.f = f;
            item.cell.fType = "shared";
            if (item.row === r1 && item.col === c1) item.cell.fRef = rangeToRef(r1, c1, r2, c2);
          }
        }
        continue;
      }
      const f = decodeAt(item.rgce, item.row, item.col);
      if (f) item.cell.f = f;
    }
  }

  // 显式声明的默认列宽按默认字体 MDW 换算；未声明时沿用 Excel 缺省 8.43 字符 × MDW + 5px 内边距
  const defaultColW = (defColWidthExplicit ? charsToPx(defColWidthChars, mdw) : Math.round(8.43 * mdw + 5)) || 64;
  const defaultRowH = defRowHeightPx;

  // 批注
  let comments: SheetComment[] = [];
  const rels = parseSheetRels(zip, path);
  for (const rel of rels.values()) {
    if (!/\/comments$/i.test(rel.type)) continue;
    const actual = findZipEntry(zip, rel.target);
    if (!actual) continue;
    try {
      comments = comments.concat(parseCommentsBin(zip.read(actual)));
    } catch {
      /* 批注损坏忽略 */
    }
  }

  const sheet: SheetData = {
    name,
    rows,
    defaultColWidthPx: defaultColW,
    defaultRowHeightPx: defaultRowH,
    maxRow: Math.max(0, maxRow),
    maxCol: Math.max(0, maxCol)
  };
  if (Object.keys(rowHeights).length > 0) sheet.rowHeights = rowHeights;
  if (autoRows.length > 0) sheet.autoRows = autoRows;
  if (Object.keys(colWidths).length > 0) sheet.colWidths = colWidths;
  if (hiddenRows.length > 0) sheet.hiddenRows = hiddenRows;
  if (hiddenCols.length > 0) sheet.hiddenCols = hiddenCols;
  if (merges.length > 0) sheet.merges = merges;
  if (freeze) sheet.freeze = freeze;
  if (comments.length > 0) sheet.comments = comments;
  if (cfs.length > 0) sheet.conditionalFormats = cfs;
  if (dataValidations.length > 0) sheet.dataValidations = dataValidations;
  return sheet;
}

/** 解析 xlsb（BIFF12 二进制工作簿） */
export function parseXlsb(zip: ZipArchive, ctx: ParseContext): WorkbookDoc {
  ctx.throwIfAborted();
  const wbPath = findZipEntry(zip, "xl/workbook.bin");
  if (!wbPath) {
    throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "不是有效的 xlsb 工作簿（缺少 xl/workbook.bin）");
  }
  const rels = parseSheetRels(zip, wbPath);
  const externalNames = readExternalSheetNames(zip, rels);
  const wb = scanWorkbook(zip.read(wbPath), rels, externalNames);

  const themeColors = parseThemeColors(zip);
  const colorCtx: ColorCtx = { themeColors };

  let styles: ParsedStyles = { styles: [{}], formats: [undefined], dxfs: [] };
  const stylesPath = findZipEntry(zip, "xl/styles.bin");
  if (stylesPath) {
    try {
      styles = parseStylesBin(zip.read(stylesPath), colorCtx);
    } catch {
      ctx.warn("xlsb.styles", "样式表解析异常，部分样式可能缺失");
    }
  }

  let sst: XlsbSstEntry[] = [];
  const sstPath = findZipEntry(zip, "xl/sharedStrings.bin");
  if (sstPath) {
    try {
      sst = parseSstBin(zip.read(sstPath));
    } catch {
      ctx.warn("xlsb.sst", "共享字符串表解析异常，部分文本可能缺失");
    }
  }

  const readable = wb.bundles.filter(b => b.kind !== "chartsheet" && b.kind !== "dialogsheet");
  const sheets: SheetData[] = [];
  const sheetOpts: SheetParseContext = {
    sst,
    styles,
    date1904: wb.date1904,
    externSheets: wb.externSheets,
    names: wb.names
  };
  for (let i = 0; i < readable.length; i++) {
    ctx.throwIfAborted();
    const bundle = readable[i];
    const actual = findZipEntry(zip, bundle.path);
    if (!actual) {
      ctx.warn("sheet.missing", `缺少工作表数据文件：${bundle.name}`);
      continue;
    }
    sheets.push(parseWorksheetBin(zip, actual, bundle.name, sheetOpts, ctx, colorCtx));
    ctx.progress((i + 1) / Math.max(1, readable.length), `解析工作表 ${bundle.name}`);
  }
  if (sheets.length === 0) throw new OpenLoomFileViewerError("CORRUPT", "工作簿中没有可读取的工作表");

  const doc: WorkbookDoc = { format: "xlsb", sheets, styles: styles.styles, formats: styles.formats };
  if (styles.dxfs.length > 0) doc.dxfs = styles.dxfs;
  doc.date1904 = wb.date1904;
  if (wb.definedNames.length > 0) doc.definedNames = wb.definedNames;
  evaluateWorkbookFormulas(doc, (code, message) => ctx.warn(code, message));
  fillChartRefData(sheets);
  return doc;
}
