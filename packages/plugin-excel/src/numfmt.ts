/**
 * Excel 数字格式引擎（numFmt）：
 * - 内置格式表（ECMA-376 内置 numFmtId）
 * - 日期/时间序列号换算（1900 / 1904 日期系统，含 1900 年闰年 bug 偏移）
 * - 多段格式（正;负;零;文本）、百分比、千分位、科学计数、尾部逗号缩放
 * - 字面量、引号、转义、颜色/条件段（忽略）、会计格式下划线/星号占位
 */

/** ECMA-376 内置 numFmtId → 格式串（常用项） */
const BUILTIN_FORMATS: Record<number, string> = {
  0: "General",
  1: "0",
  2: "0.00",
  3: "#,##0",
  4: "#,##0.00",
  9: "0%",
  10: "0.00%",
  11: "0.00E+00",
  12: "# ?/?",
  13: "# ??/??",
  14: "mm-dd-yy",
  15: "d-mmm-yy",
  16: "d-mmm",
  17: "mmm-yy",
  18: "h:mm AM/PM",
  19: "h:mm:ss AM/PM",
  20: "h:mm",
  21: "h:mm:ss",
  22: "m/d/yy h:mm",
  37: "#,##0 ;(#,##0)",
  38: "#,##0 ;[Red](#,##0)",
  39: "#,##0.00;(#,##0.00)",
  40: "#,##0.00;[Red](#,##0.00)",
  41: '_(* #,##0_);_(* (#,##0);_(* "-"_);_(@_)',
  42: '_("$"* #,##0_);_("$"* (#,##0);_("$"* "-"_);_(@_)',
  43: "_(* #,##0.00_);_(* (#,##0.00);_(* \"-\"??_);_(@_)",
  44: '_("$"* #,##0.00_);_("$"* (#,##0.00);_("$"* "-"??_);_(@_)',
  45: "mm:ss",
  46: "[h]:mm:ss",
  47: "mmss.0",
  48: "##0.0E+0",
  49: "@"
};

export function builtinFormat(id: number): string | undefined {
  return BUILTIN_FORMATS[id];
}

export interface NumberFormatContext {
  date1904?: boolean;
}

/** 通用格式（General） */
export function formatGeneral(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  if (value === 0) return "0";
  const abs = Math.abs(value);
  if (abs >= 1e11 || abs < 1e-10) {
    const exp = value.toExponential(5).replace(/e([+-])(\d)$/, "E$10$2");
    return exp.toUpperCase();
  }
  // 最多 10 位有效数字，去掉尾随 0
  const s = parseFloat(value.toPrecision(10)).toString();
  return s;
}

/** 把格式串按顶层 `;` 分段（忽略引号/转义内的分号） */
export function splitSections(fmt: string): string[] {
  const sections: string[] = [];
  let cur = "";
  let inQuote = false;
  for (let i = 0; i < fmt.length; i++) {
    const ch = fmt[i];
    if (inQuote) {
      cur += ch;
      if (ch === '"') inQuote = false;
      continue;
    }
    if (ch === "\\" ) {
      cur += ch + (fmt[i + 1] ?? "");
      i++;
      continue;
    }
    if (ch === '"') {
      inQuote = true;
      cur += ch;
      continue;
    }
    if (ch === ";") {
      sections.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  sections.push(cur);
  return sections;
}

/** 去掉引号/转义/颜色条件段/占位符后判断是否日期格式 */
export function isDateFormat(fmt: string): boolean {
  if (!fmt) return false;
  const cleaned = stripForDateCheck(fmt);
  if (/AM\/PM|A\/P/i.test(cleaned)) return true;
  if (/\[(h+|m+|s+)\]/i.test(cleaned)) return true;
  if (/[0#?]/.test(cleaned)) {
    // 含数字占位符：通常是数字格式；只有小数秒形式（如 mm:ss.0）才按时间处理
    return /[hs]+\W*[0#?]/i.test(cleaned) && !/[eE]/.test(cleaned);
  }
  return /[ymdhs]/i.test(cleaned);
}

function stripForDateCheck(fmt: string): string {
  let out = "";
  let i = 0;
  while (i < fmt.length) {
    const ch = fmt[i];
    if (ch === '"') {
      const end = fmt.indexOf('"', i + 1);
      i = end === -1 ? fmt.length : end + 1;
      continue;
    }
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "_" || ch === "*") {
      i += 2;
      continue;
    }
    if (ch === "[") {
      const end = fmt.indexOf("]", i + 1);
      i = end === -1 ? fmt.length : end + 1;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** 清洗格式段：去掉颜色/条件/区域段，解引号与转义，处理 `_x`、`*x`，并保留 `[h]`/`[m]`/`[s]` 经过时间标记 */
function cleanSection(section: string): string {
  let out = "";
  let i = 0;
  while (i < section.length) {
    const ch = section[i];
    if (ch === '"') {
      const end = section.indexOf('"', i + 1);
      if (end === -1) {
        out += section.slice(i + 1);
        break;
      }
      out += section.slice(i + 1, end);
      i = end + 1;
      continue;
    }
    if (ch === "\\") {
      out += section[i + 1] ?? "";
      i += 2;
      continue;
    }
    if (ch === "_") {
      // 与下一个字符等宽的空白，近似输出一个空格
      out += " ";
      i += 2;
      continue;
    }
    if (ch === "*") {
      // 填充到列宽，忽略
      i += 2;
      continue;
    }
    if (ch === "[") {
      const end = section.indexOf("]", i + 1);
      if (end === -1) break;
      const inner = section.slice(i + 1, end);
      if (/^(h+|m+|s+)$/i.test(inner)) {
        out += "[" + inner.toLowerCase() + "]";
      }
      // 颜色名 / 条件 / 区域设置 [$-409] / DBNum 等：忽略
      i = end + 1;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_ABBR = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_FULL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function pad(n: number, len: number): string {
  return String(n).padStart(len, "0");
}

interface DateParts {
  year: number;
  month: number;
  day: number;
  weekday: number;
  hours: number;
  minutes: number;
  seconds: number;
  totalHours: number;
  totalMinutes: number;
  totalSeconds: number;
}

function serialToParts(serial: number, date1904: boolean): DateParts {
  let days = Math.floor(serial);
  const frac = serial - days;
  let seconds = Math.round(frac * 86400);
  if (seconds >= 86400) {
    seconds -= 86400;
    days += 1;
  }
  const totalHours = Math.floor(seconds / 3600) + days * 24;
  const totalMinutes = Math.floor(seconds / 60) + days * 1440;
  const totalSeconds = seconds + days * 86400;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  let year = 1900;
  let month = 1;
  let day = 1;
  let weekday = 0;
  if (date1904) {
    const d = new Date(Date.UTC(1904, 0, 1) + days * 86400000);
    year = d.getUTCFullYear();
    month = d.getUTCMonth() + 1;
    day = d.getUTCDate();
    weekday = d.getUTCDay();
  } else if (days === 60) {
    // Excel 1900 闰年 bug：序列 60 显示为 1900-02-29
    year = 1900;
    month = 2;
    day = 29;
    weekday = 3;
  } else {
    const adj = days >= 60 ? days - 1 : days;
    const d = new Date(Date.UTC(1899, 11, 31) + adj * 86400000);
    year = d.getUTCFullYear();
    month = d.getUTCMonth() + 1;
    day = d.getUTCDate();
    weekday = d.getUTCDay();
  }
  return { year, month, day, weekday, hours, minutes, seconds: secs, totalHours, totalMinutes, totalSeconds };
}

type DateToken =
  | { t: "y" | "m" | "d" | "h" | "s"; len: number }
  | { t: "ampm"; text: string }
  | { t: "elapsed"; unit: "h" | "m" | "s"; len: number }
  | { t: "lit"; text: string };

function tokenizeDate(section: string): DateToken[] {
  const tokens: DateToken[] = [];
  let i = 0;
  const pushLit = (text: string): void => {
    const last = tokens[tokens.length - 1];
    if (last && last.t === "lit") last.text += text;
    else tokens.push({ t: "lit", text });
  };
  while (i < section.length) {
    const rest = section.slice(i);
    const lower = rest.toLowerCase();
    // AM/PM 与 A/P
    if (lower.startsWith("am/pm")) {
      tokens.push({ t: "ampm", text: rest.slice(0, 5) });
      i += 5;
      continue;
    }
    if (lower.startsWith("a/p")) {
      tokens.push({ t: "ampm", text: rest.slice(0, 3) });
      i += 3;
      continue;
    }
    // 经过时间 [h] [m] [s]
    if (section[i] === "[") {
      const end = section.indexOf("]", i + 1);
      const inner = section.slice(i + 1, end);
      tokens.push({ t: "elapsed", unit: inner[0].toLowerCase() as "h" | "m" | "s", len: inner.length });
      i = end + 1;
      continue;
    }
    const ch = section[i];
    const lc = ch.toLowerCase();
    if (lc === "y" || lc === "m" || lc === "d" || lc === "h" || lc === "s") {
      let j = i;
      while (j < section.length && section[j].toLowerCase() === lc) j++;
      tokens.push({ t: lc as "y" | "m" | "d" | "h" | "s", len: j - i });
      i = j;
      continue;
    }
    // 普通字符（含 月/日 等本地化字符）作为字面量
    pushLit(ch);
    i++;
  }
  return tokens;
}

function resolveMinuteTokens(tokens: DateToken[]): boolean[] {
  // 返回每个 token 是否为"分钟"（仅对 m 有意义）
  const isMin: boolean[] = new Array(tokens.length).fill(false);
  for (let i = 0; i < tokens.length; i++) {
    const tk = tokens[i];
    if (tk.t !== "m") continue;
    // 向前找最近的非字面量 token
    let prev: DateToken | undefined;
    for (let j = i - 1; j >= 0; j--) {
      const tj = tokens[j];
      if (tj.t === "lit") continue;
      prev = tj;
      break;
    }
    let next: DateToken | undefined;
    for (let j = i + 1; j < tokens.length; j++) {
      const tj = tokens[j];
      if (tj.t === "lit") continue;
      next = tj;
      break;
    }
    if (
      (prev && (prev.t === "h" || (prev.t === "elapsed" && prev.unit === "h"))) ||
      (next && (next.t === "s" || next.t === "ampm"))
    ) {
      isMin[i] = true;
    }
  }
  return isMin;
}

/** 把序列号按日期格式串格式化 */
export function formatExcelDate(serial: number, fmt: string, date1904 = false): string {
  const section = cleanSection(fmt.split(";")[0]);
  const p = serialToParts(serial, date1904);
  const tokens = tokenizeDate(section);
  const minuteFlags = resolveMinuteTokens(tokens);
  const hasAmPm = tokens.some(tk => tk.t === "ampm");
  let out = "";
  for (let i = 0; i < tokens.length; i++) {
    const tk = tokens[i];
    switch (tk.t) {
      case "lit":
        out += tk.text;
        break;
      case "ampm": {
        const isAm = p.hours < 12;
        const upper = tk.text === tk.text.toUpperCase();
        const text = tk.text.length === 3 ? (isAm ? "A" : "P") : isAm ? "AM" : "PM";
        out += upper ? text : text.toLowerCase();
        break;
      }
      case "elapsed": {
        if (tk.unit === "h") out += pad(Math.floor(p.totalHours), tk.len);
        else if (tk.unit === "m") out += pad(p.totalMinutes, tk.len);
        else out += pad(p.totalSeconds, tk.len);
        break;
      }
      case "y":
        out += tk.len <= 2 ? pad(p.year % 100, 2) : pad(p.year, 4);
        break;
      case "m": {
        if (minuteFlags[i]) {
          out += tk.len >= 2 ? pad(p.minutes, 2) : String(p.minutes);
        } else if (tk.len === 1) out += String(p.month);
        else if (tk.len === 2) out += pad(p.month, 2);
        else if (tk.len === 3) out += MONTH_ABBR[p.month - 1];
        else out += MONTH_FULL[p.month - 1];
        break;
      }
      case "d":
        if (tk.len === 1) out += String(p.day);
        else if (tk.len === 2) out += pad(p.day, 2);
        else if (tk.len === 3) out += DAY_ABBR[p.weekday];
        else out += DAY_FULL[p.weekday];
        break;
      case "h": {
        const h = hasAmPm ? p.hours % 12 || 12 : p.hours;
        out += tk.len >= 2 ? pad(h, 2) : String(h);
        break;
      }
      case "s":
        out += tk.len >= 2 ? pad(p.seconds, 2) : String(p.seconds);
        break;
    }
  }
  return out;
}

const MONTH_FULL = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"
];

interface NumericPattern {
  prefix: string;
  suffix: string;
  /** 数字主体串（含 0#?.,%E+ 等） */
  body: string;
}

function isDigitPlaceholder(ch: string): boolean {
  return ch === "0" || ch === "#" || ch === "?";
}

function splitNumericPattern(section: string): NumericPattern {
  // 找到第一个数字占位符位置
  let start = -1;
  for (let i = 0; i < section.length; i++) {
    if (isDigitPlaceholder(section[i])) {
      start = i;
      break;
    }
  }
  if (start === -1) return { prefix: section, suffix: "", body: "" };
  // 从 start 向后找到最后一个占位符或指数符号相关占位符的位置
  let end = start;
  for (let i = start; i < section.length; i++) {
    const ch = section[i];
    if (isDigitPlaceholder(ch)) end = i + 1;
    // 小数点与逗号属于数字主体的一部分
  }
  // 紧跟末尾占位符的逗号是缩放标记（每逗号 /1000），并入主体
  while (end < section.length && section[end] === ",") end++;
  // 处理 E+00：末尾占位符已经覆盖；若 body 以 "." 结尾则去掉
  const body = section.slice(start, end);
  const prefix = section.slice(0, start);
  const suffix = section.slice(end);
  return { prefix, suffix, body };
}

function formatFixed(value: number, dec: number, minDec: number, grouping: boolean): string {
  let s = value.toFixed(dec);
  if (minDec < dec) {
    // 去掉可选小数位的尾随 0（保留至少 minDec 位）
    const dot = s.indexOf(".");
    if (dot !== -1) {
      let frac = s.slice(dot + 1);
      while (frac.length > minDec && frac.endsWith("0")) frac = frac.slice(0, -1);
      s = s.slice(0, dot) + (frac.length > 0 ? "." + frac : "");
    }
  }
  if (grouping) {
    const neg = s.startsWith("-");
    const unsigned = neg ? s.slice(1) : s;
    const dot = unsigned.indexOf(".");
    const intPart = dot === -1 ? unsigned : unsigned.slice(0, dot);
    const rest = dot === -1 ? "" : unsigned.slice(dot);
    const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    s = (neg ? "-" : "") + grouped + rest;
  }
  return s;
}

function formatScientific(value: number, body: string): string {
  // 形如 0.00E+00 / ##0.0E+0
  const m = body.match(/^([0#?.,]+)[Ee]([+-])([0#?]+)/);
  if (!m) return String(value);
  const mantissaPat = m[1];
  const expSign = m[2];
  const expPat = m[3];
  const dotIdx = mantissaPat.indexOf(".");
  const dec = dotIdx === -1 ? 0 : mantissaPat.slice(dotIdx + 1).replace(/[^0#?]/g, "").length;
  const minDec = dotIdx === -1 ? 0 : (mantissaPat.slice(dotIdx + 1).match(/0/g) ?? []).length;
  const expDigits = expPat.length;
  const abs = Math.abs(value);
  let exp = 0;
  let mant = abs;
  if (abs !== 0) {
    exp = Math.floor(Math.log10(abs));
    mant = abs / Math.pow(10, exp);
    // 处理进位后 mantissa 达到 10 的情况
    if (parseFloat(mant.toFixed(dec)) >= 10) {
      mant /= 10;
      exp += 1;
    }
  }
  let mantStr = formatFixed(mant, dec, minDec, false);
  const sign = exp < 0 ? "-" : expSign === "-" ? "" : "+";
  const expStr = sign + pad(Math.abs(exp), expDigits);
  const negSign = value < 0 ? "-" : "";
  return `${negSign}${mantStr}E${expStr}`;
}

/** 数字按单个已清洗格式段格式化（不含多段选择逻辑） */
function formatNumberSection(value: number, section: string, date1904: boolean): string {
  if (isDateFormat(section)) return formatExcelDate(value, section, date1904);
  const { prefix, suffix, body } = splitNumericPattern(section);
  if (!body) return prefix + suffix;

  // 百分比：body 或 suffix 中含 %
  let percent = false;
  let percentInBody = false;
  if (body.includes("%")) {
    percent = true;
    percentInBody = true;
  }
  if (suffix.includes("%")) percent = true;
  let v = percent ? value * 100 : value;

  // 科学计数
  if (/[Ee][+-]/.test(body)) {
    const sci = formatScientific(v, body);
    let result = prefix + sci + suffix;
    if (percent && !percentInBody && !suffix.includes("%")) result = prefix + sci + "%" + suffix;
    return result;
  }

  // 尾部逗号缩放：格式串数字主体末尾每个逗号表示除以 1000
  let cleanBody = body.replace(/%/g, "");
  let scale = 0;
  while (cleanBody.endsWith(",")) {
    scale++;
    cleanBody = cleanBody.slice(0, -1);
  }
  if (scale > 0) v = v / Math.pow(1000, scale);
  // 取小数部分与整数部分
  const dot = cleanBody.indexOf(".");
  const intPat = dot === -1 ? cleanBody : cleanBody.slice(0, dot);
  const fracPat = dot === -1 ? "" : cleanBody.slice(dot + 1);
  const grouping = intPat.includes(",");

  const dec = fracPat.replace(/[^0#?]/g, "").length;
  const minDec = (fracPat.match(/0/g) ?? []).length;
  // 整数最少位：占位符 '0' 的个数（对 "??" 等不补位）
  const intMinZeros = (intPat.match(/0/g) ?? []).length;

  let s = formatFixed(Math.abs(v), dec, minDec, grouping);
  // 整数占位符不含 '0' 时，去掉整数部分的 0（如 "#.00" → ".50"）
  if (intMinZeros === 0 && s.startsWith("0.")) s = s.slice(1);
  // 整数补前导 0
  if (intMinZeros > 1) {
    const parts = s.split(".");
    let intPart = parts[0];
    while (intPart.length < intMinZeros) intPart = "0" + intPart;
    s = intPart + (parts.length > 1 ? "." + parts[1] : "");
  }
  const hasPercent = percent;
  let out = prefix + s + suffix;
  if (hasPercent && !percentInBody && !suffix.includes("%")) out += "%";
  return out;
}

/**
 * 核心入口：把单元格原始值按格式串格式化为显示文本
 */
export function formatCellValue(
  raw: number | string | boolean | undefined | null,
  fmt: string | number | undefined | null,
  ctx: NumberFormatContext = {}
): string {
  if (raw === undefined || raw === null) return "";
  if (typeof raw === "boolean") return raw ? "TRUE" : "FALSE";
  let fmtStr: string | undefined;
  if (typeof fmt === "number") fmtStr = builtinFormat(fmt);
  else fmtStr = fmt ?? undefined;

  if (typeof raw === "string") {
    if (!fmtStr || fmtStr === "General") return raw;
    const sections = splitSections(fmtStr);
    const textSection = sections.length >= 4 ? sections[3] : sections.length >= 1 && sections[0].includes("@") ? sections[0] : undefined;
    if (!textSection) return raw;
    const cleaned = cleanSection(textSection);
    return cleaned.includes("@") ? cleaned.replace(/@/g, raw) : cleaned + raw;
  }

  if (!fmtStr || fmtStr === "General" || fmtStr === "@" || fmtStr.trim() === "") return formatGeneral(raw);
  if (!Number.isFinite(raw)) return String(raw);

  const sections = splitSections(fmtStr);
  let section: string | undefined;
  let useAbs = false;
  let addMinus = false;
  if (raw > 0) {
    section = sections[0];
  } else if (raw < 0) {
    if (sections.length >= 2 && sections[1].trim() !== "") {
      section = sections[1];
      useAbs = true;
      // 第二段若本身没有负号/括号/颜色提示，负号也不补（Excel 语义：第二段完全自定义）
    } else {
      section = sections[0];
      addMinus = true;
    }
  } else {
    section = sections.length >= 3 && sections[2].trim() !== "" ? sections[2] : sections[0];
  }
  if (section === undefined) section = sections[0] ?? "General";
  const cleaned = cleanSection(section);
  if (cleaned === "General" || cleaned.trim() === "") return (addMinus ? "-" : "") + formatGeneral(useAbs ? Math.abs(raw) : raw);

  let result = formatNumberSection(useAbs ? Math.abs(raw) : raw, cleaned, ctx.date1904 ?? false);
  if (addMinus && !result.startsWith("-")) result = "-" + result;
  return result;
}
