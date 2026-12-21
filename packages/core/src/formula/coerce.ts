// 公式引擎共享工具：类型转换、比较、数组广播、日期序列与数字格式化
import {
  FormulaError,
  FormulaHost,
  FormulaMatrix,
  FormulaScalar,
  FormulaValue,
  formulaError,
  isFormulaError,
  isFormulaMatrix
} from "./types";

export const MAX_ROW_EXCEL = 1048576;
export const MAX_COL_EXCEL = 16384;
export const MS_PER_DAY = 86400000;

// 1900 日期系统：
//   序列 1  = 1900-01-01
//   序列 59 = 1900-02-28
//   序列 60 = 虚构的 1900-02-29（Excel 闰年 bug）
//   序列 61 = 1900-03-01
// 因此 1900-03-01 之前与之后的换算基准相差一天。
const EPOCH_1900_EARLY = Date.UTC(1899, 11, 31); // 1899-12-31
const EPOCH_1900_LATE = Date.UTC(1899, 11, 30); // 1899-12-30
const EPOCH_1904 = Date.UTC(1904, 0, 1); // 1904-01-01 = 序列 0
const MS_1900_MAR1 = Date.UTC(1900, 2, 1);

/** 用 setUTCFullYear 构造 UTC 日期：避免 Date.UTC 把 0..99 年映射到 1900+，并允许月/日进位 */
export function makeUtcDate(
  year: number,
  monthIndex: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0
): Date {
  const dt = new Date(0);
  dt.setUTCFullYear(year, monthIndex, day);
  dt.setUTCHours(hour, minute, second, 0);
  return dt;
}

/** UTC 时刻（含时间小数）转 Excel 序列号；date1904=true 时 1904-01-01 = 0 */
export function dateToSerial(date: Date, date1904: boolean): number {
  const t = date.getTime();
  if (date1904) return (t - EPOCH_1904) / MS_PER_DAY;
  if (t >= MS_1900_MAR1) return (t - EPOCH_1900_LATE) / MS_PER_DAY;
  return (t - EPOCH_1900_EARLY) / MS_PER_DAY;
}

export interface DateParts {
  year: number;
  /** 1 基月份 */
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** 0=周日 .. 6=周六 */
  weekday: number;
}

/** 序列号拆分为纯 UTC 的年月日时分秒与星期 */
export function serialToParts(serial: number, date1904: boolean): DateParts {
  const days = Math.floor(serial);
  const frac = serial - days;
  const secs = Math.round(frac * 86400);
  if (!date1904 && days === 60) {
    // 虚构的 1900-02-29：Excel 中按周三（1900-02-28 的星期）处理
    return {
      year: 1900,
      month: 2,
      day: 29,
      hour: Math.floor(secs / 3600) % 24,
      minute: Math.floor(secs / 60) % 60,
      second: secs % 60,
      weekday: 3
    };
  }
  let baseMs: number;
  if (date1904) baseMs = EPOCH_1904 + days * MS_PER_DAY;
  else if (days >= 61) baseMs = EPOCH_1900_LATE + days * MS_PER_DAY;
  else baseMs = EPOCH_1900_EARLY + days * MS_PER_DAY;
  const dt = new Date(baseMs + secs * 1000);
  return {
    year: dt.getUTCFullYear(),
    month: dt.getUTCMonth() + 1,
    day: dt.getUTCDate(),
    hour: dt.getUTCHours(),
    minute: dt.getUTCMinutes(),
    second: dt.getUTCSeconds(),
    weekday: dt.getUTCDay()
  };
}

/** 年月日（月为 0 基索引）转序列号 */
export function partsToSerial(
  year: number,
  monthIndex: number,
  day: number,
  date1904: boolean,
  hour = 0,
  minute = 0,
  second = 0
): number {
  return dateToSerial(makeUtcDate(year, monthIndex, day, hour, minute, second), date1904);
}

/** 指定年月的天数（month1 为 1 基月份） */
export function daysInMonth(year: number, month1: number): number {
  return makeUtcDate(year, month1, 0).getUTCDate();
}

// ---------------------------------------------------------------------------
// 数值文本解析
// ---------------------------------------------------------------------------

const NUMERIC_TEXT_RE = /^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)$/;
const SCI_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/**
 * Excel 数值文本解析：支持首尾空白、正负号、千分位逗号、小数、科学计数、尾随百分号。
 * 无法解析时返回 #VALUE!。
 */
export function parseNumericText(text: string): number | FormulaError {
  let s = text.trim();
  if (s === "") return formulaError("#VALUE!");
  let percentCount = 0;
  while (s.endsWith("%")) {
    percentCount++;
    s = s.slice(0, -1).replace(/\s+$/, "");
  }
  if (s === "") return formulaError("#VALUE!");
  if (!NUMERIC_TEXT_RE.test(s) && !SCI_RE.test(s)) return formulaError("#VALUE!");
  // 千分位与科学计数不能混用
  if (s.includes(",") && /[eE]/.test(s)) return formulaError("#VALUE!");
  const n = Number(s.replace(/,/g, ""));
  if (!Number.isFinite(n)) return formulaError("#VALUE!");
  return percentCount > 0 ? n / Math.pow(100, percentCount) : n;
}

// ---------------------------------------------------------------------------
// 标量转换
// ---------------------------------------------------------------------------

/** 通用数值转换（算术语义）：布尔 TRUE=1/FALSE=0，空=0，数字文本转数值，其余 #VALUE! */
export function toNumber(v: FormulaValue): number | FormulaError {
  if (isFormulaError(v)) return v;
  if (isFormulaMatrix(v)) return formulaError("#VALUE!");
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v === null) return 0;
  return parseNumericText(v);
}

/** 通用文本转换（& 拼接语义）：空→""，布尔→"TRUE"/"FALSE"，数字按通用格式 */
export function toStringValue(v: FormulaValue): string | FormulaError {
  if (isFormulaError(v)) return v;
  if (isFormulaMatrix(v)) return formulaError("#VALUE!");
  if (typeof v === "string") return v;
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (v === null) return "";
  return formatGeneral(v);
}

/** 通用布尔转换（逻辑函数语义）：空→FALSE，数字非 0→TRUE，文本 TRUE/FALSE 或数字文本 */
export function toBoolValue(v: FormulaValue): boolean | FormulaError {
  if (isFormulaError(v)) return v;
  if (isFormulaMatrix(v)) return formulaError("#VALUE!");
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (v === null) return false;
  const trimmed = v.trim();
  const upper = trimmed.toUpperCase();
  if (upper === "TRUE") return true;
  if (upper === "FALSE") return false;
  const n = parseNumericText(trimmed);
  if (isFormulaError(n)) return formulaError("#VALUE!");
  return n !== 0;
}

/** 数字转通用文本（15 位有效精度，去掉浮点尾差） */
export function formatGeneral(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  if (n === 0) return "0";
  const rounded = Number(n.toPrecision(15));
  if (Object.is(rounded, -0)) return "0";
  return String(rounded);
}

function typeRank(v: FormulaScalar): number {
  if (typeof v === "number") return 0;
  if (typeof v === "string") return 1;
  return 2; // boolean
}

function zeroOf(v: FormulaScalar): number | string | boolean {
  if (typeof v === "number") return 0;
  if (typeof v === "boolean") return false;
  if (typeof v === "string") return "";
  return 0;
}

/**
 * 标量比较（Excel 排序：数字 < 文本 < 布尔；文本不区分大小写）。
 * 空值与数字按 0、与文本按 ""、与布尔按 FALSE 比较；空与空相等。
 * 返回 -1 / 0 / 1，或传播错误值。
 */
export function compareScalars(a: FormulaScalar, b: FormulaScalar): number | FormulaError {
  if (isFormulaError(a)) return a;
  if (isFormulaError(b)) return b;
  if (a === null && b === null) return 0;
  let left: number | string | boolean | null = a;
  let right: number | string | boolean | null = b;
  if (left === null) left = zeroOf(right);
  else if (right === null) right = zeroOf(left);
  const ra = typeRank(left);
  const rb = typeRank(right);
  if (ra !== rb) return ra < rb ? -1 : 1;
  if (typeof left === "number" && typeof right === "number") {
    return left < right ? -1 : left > right ? 1 : 0;
  }
  if (typeof left === "string" && typeof right === "string") {
    const x = left.toUpperCase();
    const y = right.toUpperCase();
    return x < y ? -1 : x > y ? 1 : 0;
  }
  const ba = left as boolean;
  const bb = right as boolean;
  return ba === bb ? 0 : ba ? 1 : -1;
}

// ---------------------------------------------------------------------------
// 矩阵与广播
// ---------------------------------------------------------------------------

export function scalarMatrix(v: FormulaScalar): FormulaMatrix {
  return { matrix: true, rows: [[v]] };
}

/** 把值统一视作矩阵：矩阵原样返回，标量包装为 1x1 */
export function asMatrix(v: FormulaValue): FormulaMatrix {
  return isFormulaMatrix(v) ? v : scalarMatrix(v);
}

/** 行优先展平矩阵 */
export function flattenMatrix(m: FormulaMatrix): FormulaScalar[] {
  const out: FormulaScalar[] = [];
  for (const row of m.rows) {
    for (const cell of row) out.push(cell);
  }
  return out;
}

/**
 * 二元逐元素运算并按 Excel 规则广播：
 * 行数相等或其中一个为 1；列数相等或其中一个为 1；否则返回 #N/A。
 * 两侧均为标量时直接调用 fn。
 */
export function broadcast(
  a: FormulaValue,
  b: FormulaValue,
  fn: (x: FormulaScalar, y: FormulaScalar) => FormulaScalar
): FormulaValue {
  if (!isFormulaMatrix(a) && !isFormulaMatrix(b)) return fn(a, b);
  const ma = asMatrix(a);
  const mb = asMatrix(b);
  const ra = ma.rows.length;
  const rb = mb.rows.length;
  const ca = ra > 0 ? ma.rows[0].length : 0;
  const cb = rb > 0 ? mb.rows[0].length : 0;
  let rows: number;
  if (ra === rb) rows = ra;
  else if (ra === 1) rows = rb;
  else if (rb === 1) rows = ra;
  else return formulaError("#N/A");
  let cols: number;
  if (ca === cb) cols = ca;
  else if (ca === 1) cols = cb;
  else if (cb === 1) cols = ca;
  else return formulaError("#N/A");
  const out: FormulaScalar[][] = [];
  for (let i = 0; i < rows; i++) {
    const row: FormulaScalar[] = [];
    for (let j = 0; j < cols; j++) {
      const x = ma.rows[ra === 1 ? 0 : i][ca === 1 ? 0 : j];
      const y = mb.rows[rb === 1 ? 0 : i][cb === 1 ? 0 : j];
      row.push(fn(x, y));
    }
    out.push(row);
  }
  return { matrix: true, rows: out };
}

/** 一元逐元素运算；矩阵返回矩阵，标量返回标量（不保留 ref） */
export function mapUnary(v: FormulaValue, fn: (x: FormulaScalar) => FormulaScalar): FormulaValue {
  if (!isFormulaMatrix(v)) return fn(v);
  return { matrix: true, rows: v.rows.map(row => row.map(cell => fn(cell))) };
}

// ---------------------------------------------------------------------------
// 表名解析
// ---------------------------------------------------------------------------

/** 解析表名：未指定用当前表；指定时对 host.sheetNames() 大小写不敏感匹配，未知表返回 #REF! */
export function resolveSheetName(
  host: FormulaHost,
  name: string | undefined,
  currentSheet: string
): string | FormulaError {
  if (name === undefined) return currentSheet;
  let names: string[] = [];
  try {
    names = host.sheetNames() ?? [];
  } catch {
    names = [];
  }
  const lower = name.toLowerCase();
  const found = names.find(s => s.toLowerCase() === lower);
  if (found !== undefined) return found;
  // 未登记但恰好等于当前表（大小写不敏感）时按字面接受，便于测试宿主极简实现
  if (currentSheet.toLowerCase() === lower) return currentSheet;
  return formulaError("#REF!");
}

// ---------------------------------------------------------------------------
// 舍入与数字格式化
// ---------------------------------------------------------------------------

/** 四舍五入（远离零，Excel ROUND 语义）；用 15 位精度预处理规避二进制浮点尾差 */
export function roundHalfAway(value: number, digits: number): number {
  if (!Number.isFinite(value)) return value;
  const factor = Math.pow(10, digits);
  if (!Number.isFinite(factor) || factor === 0) return value;
  const scaled = Number((Math.abs(value) * factor).toPrecision(15));
  const r = Math.round(scaled) / factor;
  return value < 0 ? -r : r;
}

/** 远离零向上进位（Excel ROUNDUP） */
export function roundUpAway(value: number, digits: number): number {
  if (!Number.isFinite(value)) return value;
  const factor = Math.pow(10, digits);
  if (!Number.isFinite(factor) || factor === 0) return value;
  const scaled = Number((Math.abs(value) * factor).toPrecision(15));
  const r = Math.ceil(scaled) / factor;
  return value < 0 ? -r : r;
}

/** 向零截断（Excel ROUNDDOWN / TRUNC） */
export function roundDownToward(value: number, digits: number): number {
  if (!Number.isFinite(value)) return value;
  const factor = Math.pow(10, digits);
  if (!Number.isFinite(factor) || factor === 0) return value;
  const scaled = Number((Math.abs(value) * factor).toPrecision(15));
  const r = Math.floor(scaled) / factor;
  return value < 0 ? -r : r;
}

function decimalsOf(section: string): number {
  const dot = section.indexOf(".");
  if (dot < 0) return 0;
  let count = 0;
  for (let i = dot + 1; i < section.length; i++) {
    const ch = section[i];
    if (ch === "0" || ch === "#" || ch === "?") count++;
    else break;
  }
  return count;
}

/**
 * TEXT 数字格式：支持 0、0.00、#,##0、#,##0.00、0%、0.0%、0.00E+00 及合理组合。
 * 无法识别时回退为通用数值文本。
 */
export function formatNumberText(value: number, fmt: string): string {
  const section = fmt.split(";")[0] ?? fmt;
  const percent = section.includes("%");

  // 科学计数格式，如 0.00E+00
  const sciMatch = /[eE][+-]0+/.exec(section);
  if (sciMatch) {
    const expDigits = /0+/.exec(sciMatch[0])![0].length;
    const mantFmt = section.slice(0, sciMatch.index);
    const decimals = decimalsOf(mantFmt);
    const scaled = percent ? value * 100 : value;
    const sign = scaled < 0 ? "-" : "";
    const abs = Math.abs(scaled);
    if (abs === 0) {
      const mant = (0).toFixed(decimals);
      return `${sign}${mant}${sciMatch[0][0].toUpperCase()}+${"0".repeat(expDigits)}${percent ? "%" : ""}`;
    }
    let exp = Math.floor(Math.log10(abs));
    let mantissa = abs / Math.pow(10, exp);
    const roundedMant = Number(mantissa.toFixed(decimals));
    if (roundedMant >= 10) {
      mantissa = roundedMant / 10;
      exp += 1;
    } else {
      mantissa = roundedMant;
    }
    const expSign = exp < 0 ? "-" : "+";
    const expStr = String(Math.abs(exp)).padStart(expDigits, "0");
    return `${sign}${mantissa.toFixed(decimals)}${sciMatch[0][0].toUpperCase()}${expSign}${expStr}${percent ? "%" : ""}`;
  }

  const decimals = decimalsOf(section);
  const hasThousands = /,#|,#[0#?#]?|[0#]#,|\d,/.test(section) || /,[0#]/.test(section);
  const scaled = percent ? value * 100 : value;
  const sign = scaled < 0 ? "-" : "";
  const fixed = Math.abs(roundHalfAway(scaled, decimals)).toFixed(decimals);
  const dotIdx = fixed.indexOf(".");
  let intPart = dotIdx >= 0 ? fixed.slice(0, dotIdx) : fixed;
  const fracPart = dotIdx >= 0 ? fixed.slice(dotIdx + 1) : undefined;

  const intSection = section.split(".")[0].replace(/%/g, "");
  const minIntDigits = (intSection.match(/0/g) ?? []).length;
  if (intPart === "0" && minIntDigits === 0 && fracPart !== undefined) intPart = "";
  else intPart = intPart.padStart(minIntDigits, "0");
  if (hasThousands && intPart !== "") {
    intPart = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }
  let result = fracPart !== undefined ? `${intPart}.${fracPart}` : intPart;
  if (result === "" || result === "-") result = "0";
  if (percent) result += "%";
  return sign + result;
}

/** 判断格式串是否属于日期/时间样式（含 y/m/d/h/s 且不含 0 # ? 数字占位符） */
export function isDateStyleFormat(fmt: string): boolean {
  if (/[0#?]/.test(fmt)) return false;
  return /[yYmMdDhHsS]/.test(fmt);
}

/** TEXT 日期格式：支持 yyyy-mm-dd、yyyy/m/d、yyyy年m月d日、hh:mm:ss、mm-dd 及合理组合 */
export function formatSerialDate(serial: number, fmt: string, date1904: boolean): string {
  const p = serialToParts(serial, date1904);
  interface Piece {
    kind: "lit" | "field";
    text: string;
    letter?: string;
    count?: number;
  }
  const pieces: Piece[] = [];
  let i = 0;
  const pad = (n: number, width: number) => String(n).padStart(width, "0");
  while (i < fmt.length) {
    const ch = fmt[i];
    if (/[yYmMdDhHsS]/.test(ch)) {
      let j = i;
      while (j < fmt.length && fmt[j].toLowerCase() === ch.toLowerCase()) j++;
      pieces.push({ kind: "field", text: fmt.slice(i, j), letter: ch.toLowerCase(), count: j - i });
      i = j;
    } else if (ch === "\\" && i + 1 < fmt.length) {
      pieces.push({ kind: "lit", text: fmt[i + 1] });
      i += 2;
    } else if (ch === '"') {
      let j = i + 1;
      let lit = "";
      while (j < fmt.length && fmt[j] !== '"') lit += fmt[j++];
      pieces.push({ kind: "lit", text: lit });
      i = j + 1;
    } else {
      pieces.push({ kind: "lit", text: ch });
      i++;
    }
  }
  let out = "";
  for (let k = 0; k < pieces.length; k++) {
    const piece = pieces[k];
    if (piece.kind === "lit") {
      out += piece.text;
      continue;
    }
    const letter = piece.letter!;
    const count = piece.count!;
    if (letter === "y") {
      out += count <= 2 ? pad(p.year % 100, 2) : pad(p.year, 4);
    } else if (letter === "m") {
      let prevField: string | undefined;
      for (let t = k - 1; t >= 0; t--) {
        if (pieces[t].kind === "field") {
          prevField = pieces[t].letter;
          break;
        }
      }
      let nextField: string | undefined;
      for (let t = k + 1; t < pieces.length; t++) {
        if (pieces[t].kind === "field") {
          nextField = pieces[t].letter;
          break;
        }
      }
      const isMinute = (prevField === "h" || nextField === "s") && count <= 2;
      if (isMinute) out += count >= 2 ? pad(p.minute, 2) : String(p.minute);
      else out += count >= 2 ? pad(p.month, 2) : String(p.month);
    } else if (letter === "d") {
      out += count >= 2 ? pad(p.day, 2) : String(p.day);
    } else if (letter === "h") {
      out += count >= 2 ? pad(p.hour, 2) : String(p.hour);
    } else if (letter === "s") {
      out += count >= 2 ? pad(p.second, 2) : String(p.second);
    }
  }
  return out;
}
