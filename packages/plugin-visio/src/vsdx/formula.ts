/**
 * ShapeSheet 公式求值器（无 DOM，Worker 可用）。
 * 支持数字（含单位后缀）、字符串、单元格/跨表引用（Sheet.N!Cell / ThePage!Cell / TheDoc!Cell）、
 * 算术/比较/连接运算符与常用函数；不支持或无法求值的表达式返回 undefined，由调用方回退缓存值 V。
 */

export type FormulaValue = number | string | boolean;

export interface FormulaEnv {
  /** 限定引用：sheet 形如 "Sheet.5" / "ThePage" / "TheDoc"，cell 为单元格名（可含 Section.Cell） */
  ref(sheet: string, cell: string): FormulaValue | undefined;
  /** 当前工作表内的未限定引用 */
  local(name: string): FormulaValue | undefined;
}

interface Token {
  t: "num" | "str" | "ident" | "op" | "punc" | "end";
  v: string;
  n?: number;
  pos: number;
}

const UNIT_FACTORS: Record<string, number> = {
  "": 1,
  dl: 1,
  dt: 1,
  da: 1,
  rad: 1,
  in: 1,
  inch: 1,
  inches: 1,
  ft: 12,
  yd: 36,
  mm: 1 / 25.4,
  cm: 1 / 2.54,
  m: 39.37007874015748,
  pt: 1 / 72,
  pca: 1 / 6,
  px: 1 / 96,
  deg: Math.PI / 180,
  degree: Math.PI / 180,
  degrees: Math.PI / 180,
  per: 1,
  percent: 1,
  dl2: 1
};

function tokenize(src: string): Token[] | null {
  const out: Token[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i++;
      continue;
    }
    // 字符串
    if (ch === '"') {
      let j = i + 1;
      let val = "";
      let closed = false;
      while (j < n) {
        if (src[j] === '"') {
          if (src[j + 1] === '"') {
            val += '"';
            j += 2;
            continue;
          }
          closed = true;
          j++;
          break;
        }
        val += src[j];
        j++;
      }
      if (!closed) return null;
      out.push({ t: "str", v: val, pos: i });
      i = j;
      continue;
    }
    // 数字（允许尾随单位字母）
    if ((ch >= "0" && ch <= "9") || (ch === "." && i + 1 < n && src[i + 1] >= "0" && src[i + 1] <= "9")) {
      let j = i;
      while (j < n && src[j] >= "0" && src[j] <= "9") j++;
      if (src[j] === ".") {
        j++;
        while (j < n && src[j] >= "0" && src[j] <= "9") j++;
      }
      if (src[j] === "e" || src[j] === "E") {
        let k = j + 1;
        if (src[k] === "+" || src[k] === "-") k++;
        if (src[k] >= "0" && src[k] <= "9") {
          j = k;
          while (j < n && src[j] >= "0" && src[j] <= "9") j++;
        }
      }
      const numPart = src.slice(i, j);
      let k = j;
      while (k < n && /[A-Za-z]/.test(src[k])) k++;
      const unit = src.slice(j, k).toLowerCase();
      const factor = UNIT_FACTORS[unit];
      const value = parseFloat(numPart);
      if (!isFinite(value)) return null;
      out.push({ t: "num", v: src.slice(i, k), n: value * (factor === undefined ? 1 : factor), pos: i });
      i = k;
      continue;
    }
    // 标识符（允许点号，如 Sheet.5 / Controls.TextPosition.Y）
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$.]/.test(src[j])) j++;
      out.push({ t: "ident", v: src.slice(i, j), pos: i });
      i = j;
      continue;
    }
    // 多字符运算符
    const two = src.slice(i, i + 2);
    if (two === "<>" || two === "<=" || two === ">=") {
      out.push({ t: "op", v: two, pos: i });
      i += 2;
      continue;
    }
    if (ch === "=" || ch === "<" || ch === ">" || ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "^" || ch === "&" || ch === "%") {
      out.push({ t: "op", v: ch, pos: i });
      i++;
      continue;
    }
    if (ch === "(" || ch === ")" || ch === "," || ch === "!") {
      out.push({ t: "punc", v: ch, pos: i });
      i++;
      continue;
    }
    return null;
  }
  out.push({ t: "end", v: "", pos: n });
  return out;
}

const INVALID_MARK = Symbol("invalid");
type EvalValue = FormulaValue | typeof INVALID_MARK | undefined;

const OLE_EPOCH_UTC = Date.UTC(1899, 11, 30);
const DAY_MS = 86400000;
const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December"
];
const MONTH_NAMES_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function pad2(v: number): string {
  return v < 10 ? "0" + v : String(v);
}

function buildOleDate(y: number, mo: number, d: number, hh: number, mi: number, ss: number): number | undefined {
  const ms = Date.UTC(y, mo - 1, d);
  if (!isFinite(ms)) return undefined;
  const days = Math.floor((ms - OLE_EPOCH_UTC) / DAY_MS);
  return days + (hh * 3600 + mi * 60 + ss) / 86400;
}

/** 解析 ISO 日期字符串（YYYY-MM-DD / M/D/YYYY 及可选的本地时间部分）为 OLE 日期序列号 */
export function parseDateLikeNumber(input: string): number | undefined {
  const s = input.trim();
  if (!s) return undefined;
  const iso = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?/.exec(s);
  if (iso) {
    const mo = parseInt(iso[2], 10);
    const d = parseInt(iso[3], 10);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return undefined;
    return buildOleDate(
      parseInt(iso[1], 10),
      mo,
      d,
      parseInt(iso[4] ?? "0", 10),
      parseInt(iso[5] ?? "0", 10),
      parseInt(iso[6] ?? "0", 10) + parseFloat("0." + (iso[7] ?? "0"))
    );
  }
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?/.exec(s);
  if (us) {
    const mo = parseInt(us[1], 10);
    const d = parseInt(us[2], 10);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return undefined;
    return buildOleDate(
      parseInt(us[3], 10),
      mo,
      d,
      parseInt(us[4] ?? "0", 10),
      parseInt(us[5] ?? "0", 10),
      parseInt(us[6] ?? "0", 10) + parseFloat("0." + (us[7] ?? "0"))
    );
  }
  return undefined;
}

function nowOle(): number {
  const d = new Date();
  const days = Math.floor(
    (Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - OLE_EPOCH_UTC) / DAY_MS
  );
  const secs = d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() + d.getMilliseconds() / 1000;
  return days + secs / 86400;
}

/** 判断 Visio 格式掩码是否为日期/时间掩码（如 {{yyyy年M月}}、{{M/d}}） */
export function isDateFormatMask(fmt: string): boolean {
  if (!fmt) return false;
  if (/^general$/i.test(fmt.trim())) return false;
  const stripped = fmt
    .replace(/"[^"]*"/g, "")
    .replace(/'[^']*'/g, "")
    .replace(/\\./g, "")
    .replace(/\{\{|\}\}/g, "");
  return /[yMdhnHs]/.test(stripped);
}

/** 按 Visio 日期掩码格式化 OLE 日期序列号；非日期格式返回 undefined */
export function formatDateValue(serial: number, fmt: string): string | undefined {
  if (!isFinite(serial) || !fmt) return undefined;
  const totalSec = Math.round(serial * 86400);
  const days = Math.floor(totalSec / 86400);
  const rem = totalSec - days * 86400;
  const dt = new Date(OLE_EPOCH_UTC + days * DAY_MS);
  const year = dt.getUTCFullYear();
  const month = dt.getUTCMonth() + 1;
  const day = dt.getUTCDate();
  const weekday = dt.getUTCDay();
  const hour = Math.floor(rem / 3600);
  const minute = Math.floor((rem % 3600) / 60);
  const second = rem % 60;
  const hasDatePart = /[yYdD]/.test(fmt);
  let out = "";
  let i = 0;
  let sawHour = false;
  while (i < fmt.length) {
    const ch = fmt[i];
    if (ch === "\\" && i + 1 < fmt.length) {
      out += fmt[i + 1];
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const end = fmt.indexOf(ch, i + 1);
      if (end < 0) {
        i++;
        continue;
      }
      out += fmt.slice(i + 1, end);
      i = end + 1;
      continue;
    }
    if (ch === "{" || ch === "}") {
      i++;
      continue;
    }
    if (/[A-Za-z]/.test(ch)) {
      let j = i + 1;
      while (j < fmt.length && fmt[j] === ch) j++;
      const n = j - i;
      const lc = ch.toLowerCase();
      if (lc === "y") {
        out += n <= 2 ? pad2(year % 100) : String(year).padStart(4, "0");
      } else if (lc === "m") {
        if (sawHour && !hasDatePart) {
          out += n >= 2 ? pad2(minute) : String(minute);
        } else if (n >= 4) out += MONTH_NAMES[month - 1];
        else if (n === 3) out += MONTH_NAMES_SHORT[month - 1];
        else if (n === 2) out += pad2(month);
        else out += String(month);
      } else if (lc === "d") {
        if (n >= 4) out += DAY_NAMES[weekday];
        else if (n === 3) out += DAY_NAMES[weekday].slice(0, 3);
        else if (n === 2) out += pad2(day);
        else out += String(day);
      } else if (lc === "h") {
        sawHour = true;
        out += n >= 2 ? pad2(hour) : String(hour);
      } else if (lc === "n") {
        out += n >= 2 ? pad2(minute) : String(minute);
      } else if (lc === "s") {
        out += n >= 2 ? pad2(second) : String(second);
      } else {
        out += fmt.slice(i, j);
      }
      i = j;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function toNum(v: EvalValue): number | undefined {
  if (typeof v === "number") return isFinite(v) ? v : undefined;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "string") {
    const s = v.trim();
    if (!s) return undefined;
    const num = Number(s);
    if (isFinite(num)) return num;
    return parseDateLikeNumber(s);
  }
  return undefined;
}

function truthy(v: EvalValue): boolean | undefined {
  if (v === undefined || v === INVALID_MARK) return undefined;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (typeof v === "string") {
    const s = v.trim().toUpperCase();
    if (s === "TRUE") return true;
    if (s === "FALSE") return false;
    const num = Number(v);
    if (isFinite(num)) return num !== 0;
    return s.length > 0;
  }
  return undefined;
}

function numOrInvalid(v: number | undefined): EvalValue {
  return v === undefined || !isFinite(v) ? INVALID_MARK : v;
}

/** TEXT/FORMAT 的常用数字格式：小数位、千分位、百分号 */
function formatNumberText(n: number, fmt: string): FormulaValue | undefined {
  const f = fmt.trim();
  if (!f) return String(n);
  if (/[ymdhs]/i.test(f.replace(/"[^"]*"/g, "")) && !/[0#]/.test(f)) return undefined;
  const pct = f.indexOf("%") >= 0;
  let v = pct ? n * 100 : n;
  const useComma = f.indexOf(",") >= 0;
  const dotIdx = f.indexOf(".");
  let dec = 0;
  if (dotIdx >= 0) {
    for (let i = dotIdx + 1; i < f.length; i++) {
      if (f[i] === "0" || f[i] === "#") dec++;
      else break;
    }
  }
  const neg = v < 0;
  v = Math.abs(v);
  const fixed = v.toFixed(Math.max(0, Math.min(10, dec)));
  const parts = fixed.split(".");
  let intPart = parts[0] || "0";
  if (useComma) intPart = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  let out = (neg ? "-" : "") + intPart + (parts[1] && dec > 0 ? "." + parts[1] : "");
  if (pct) out += "%";
  return out;
}

class Parser {
  private pos = 0;
  private guard = 0;

  constructor(
    private tokens: Token[],
    private env: FormulaEnv
  ) {}

  private peek(): Token {
    return this.tokens[this.pos];
  }

  private next(): Token {
    return this.tokens[this.pos++];
  }

  parse(): EvalValue {
    const v = this.parseComparison();
    if (this.peek().t !== "end") return INVALID_MARK;
    return v;
  }

  private parseComparison(): EvalValue {
    let left = this.parseConcat();
    for (;;) {
      const tok = this.peek();
      if (tok.t === "op" && (tok.v === "=" || tok.v === "<>" || tok.v === "<" || tok.v === ">" || tok.v === "<=" || tok.v === ">=")) {
        this.next();
        const right = this.parseConcat();
        left = this.compare(tok.v, left, right);
      } else break;
    }
    return left;
  }

  private compare(op: string, a: EvalValue, b: EvalValue): EvalValue {
    if (a === INVALID_MARK || b === INVALID_MARK) return INVALID_MARK;
    if (a === undefined || b === undefined) return undefined;
    if (typeof a === "string" || typeof b === "string") {
      if (op === "=") return String(a).toLowerCase() === String(b).toLowerCase();
      if (op === "<>") return String(a).toLowerCase() !== String(b).toLowerCase();
    }
    const na = toNum(a);
    const nb = toNum(b);
    if (na === undefined || nb === undefined) {
      if (op === "=") return a === b;
      if (op === "<>") return a !== b;
      return INVALID_MARK;
    }
    switch (op) {
      case "=":
        return Math.abs(na - nb) < 1e-12;
      case "<>":
        return Math.abs(na - nb) >= 1e-12;
      case "<":
        return na < nb;
      case ">":
        return na > nb;
      case "<=":
        return na <= nb;
      case ">=":
        return na >= nb;
    }
    return INVALID_MARK;
  }

  private parseConcat(): EvalValue {
    let left = this.parseAdd();
    while (this.peek().t === "op" && this.peek().v === "&") {
      this.next();
      const right = this.parseAdd();
      if (left === INVALID_MARK || right === INVALID_MARK) {
        left = INVALID_MARK;
        continue;
      }
      if (left === undefined || right === undefined) {
        left = undefined;
        continue;
      }
      left = `${String(left)}${String(right)}`;
    }
    return left;
  }

  private parseAdd(): EvalValue {
    let left = this.parseMul();
    for (;;) {
      const tok = this.peek();
      if (tok.t === "op" && (tok.v === "+" || tok.v === "-")) {
        this.next();
        const right = this.parseMul();
        left = this.arithmetic(tok.v, left, right);
      } else break;
    }
    return left;
  }

  private parseMul(): EvalValue {
    let left = this.parsePowUnary();
    for (;;) {
      const tok = this.peek();
      if (tok.t === "op" && (tok.v === "*" || tok.v === "/")) {
        this.next();
        const right = this.parsePowUnary();
        left = this.arithmetic(tok.v, left, right);
      } else break;
    }
    return left;
  }

  private parsePowUnary(): EvalValue {
    // 一元与幂：-x^2 按 -(x^2)
    let left = this.parseUnary();
    if (this.peek().t === "op" && this.peek().v === "^") {
      this.next();
      const right = this.parsePowUnary();
      const na = toNum(left);
      const nb = toNum(right);
      if (na === undefined || nb === undefined) return left === INVALID_MARK || right === INVALID_MARK ? INVALID_MARK : undefined;
      left = numOrInvalid(Math.pow(na, nb));
    }
    return left;
  }

  private parseUnary(): EvalValue {
    const tok = this.peek();
    if (tok.t === "op" && (tok.v === "-" || tok.v === "+")) {
      this.next();
      const v = this.parseUnary();
      const n = toNum(v);
      if (n === undefined) return v === INVALID_MARK ? INVALID_MARK : undefined;
      return tok.v === "-" ? -n : n;
    }
    let v = this.parsePrimary();
    while (this.peek().t === "op" && this.peek().v === "%") {
      this.next();
      const n = toNum(v);
      v = n === undefined ? (v === INVALID_MARK ? INVALID_MARK : undefined) : n / 100;
    }
    return v;
  }

  private arithmetic(op: string, a: EvalValue, b: EvalValue): EvalValue {
    const na = toNum(a);
    const nb = toNum(b);
    if (na === undefined || nb === undefined) {
      return a === INVALID_MARK || b === INVALID_MARK ? INVALID_MARK : undefined;
    }
    switch (op) {
      case "+":
        return numOrInvalid(na + nb);
      case "-":
        return numOrInvalid(na - nb);
      case "*":
        return numOrInvalid(na * nb);
      case "/":
        return nb === 0 ? INVALID_MARK : numOrInvalid(na / nb);
    }
    return INVALID_MARK;
  }

  private parsePrimary(): EvalValue {
    const tok = this.peek();
    if (tok.t === "num") {
      this.next();
      return tok.n as number;
    }
    if (tok.t === "str") {
      this.next();
      return tok.v;
    }
    if (tok.t === "punc" && tok.v === "(") {
      this.next();
      const v = this.parseComparison();
      if (!(this.peek().t === "punc" && this.peek().v === ")")) return INVALID_MARK;
      this.next();
      return v;
    }
    if (tok.t === "ident") {
      this.next();
      const upper = tok.v.toUpperCase();
      // 函数调用
      if (this.peek().t === "punc" && this.peek().v === "(") {
        this.next();
        const args: EvalValue[] = [];
        if (!(this.peek().t === "punc" && this.peek().v === ")")) {
          for (;;) {
            args.push(this.parseComparison());
            if (this.peek().t === "punc" && this.peek().v === ",") {
              this.next();
              continue;
            }
            break;
          }
        }
        if (!(this.peek().t === "punc" && this.peek().v === ")")) return INVALID_MARK;
        this.next();
        return this.callFunction(upper, args);
      }
      // 限定引用
      if (this.peek().t === "punc" && this.peek().v === "!") {
        this.next();
        const cellTok = this.peek();
        if (cellTok.t !== "ident" && cellTok.t !== "num") return INVALID_MARK;
        this.next();
        return this.env.ref(tok.v, cellTok.v);
      }
      if (upper === "TRUE") return true;
      if (upper === "FALSE") return false;
      return this.env.local(tok.v);
    }
    return INVALID_MARK;
  }

  private argNum(args: EvalValue[], i: number): number | undefined {
    return i < args.length ? toNum(args[i]) : undefined;
  }

  private strOf(v: EvalValue): string {
    if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
    if (v === undefined || v === INVALID_MARK) return "";
    return String(v);
  }

  private callFunction(name: string, args: EvalValue[]): EvalValue {
    if (this.guard++ > 256) return INVALID_MARK;
    try {
      // 透传/防护类
      if (name === "GUARD" || name === "THEMEGUARD" || name === "ABS" && args.length === 0) {
        return name === "GUARD" || name === "THEMEGUARD" ? (args.length > 0 ? args[0] : INVALID_MARK) : INVALID_MARK;
      }
      if (name === "IF") {
        const cond = truthy(args[0]);
        if (cond === undefined) return args[0] === INVALID_MARK ? INVALID_MARK : undefined;
        const chosen = cond ? args[1] : args[2];
        return chosen === undefined ? undefined : chosen;
      }
      if (name === "AND") {
        let result = true;
        for (const a of args) {
          const t = truthy(a);
          if (t === undefined) return a === INVALID_MARK ? INVALID_MARK : undefined;
          if (!t) result = false;
        }
        return result;
      }
      if (name === "OR") {
        let result = false;
        let known = false;
        for (const a of args) {
          const t = truthy(a);
          if (t === true) {
            result = true;
            known = true;
          } else if (t === false) {
            known = true;
          }
        }
        if (result) return true;
        return known ? false : INVALID_MARK;
      }
      if (name === "NOT") {
        const t = truthy(args[0]);
        return t === undefined ? INVALID_MARK : !t;
      }
      if (name === "TRUE") return true;
      if (name === "FALSE") return false;
      if (name === "PI") return Math.PI;
      if (name === "NOW") return nowOle();
      if (name === "TODAY") return Math.floor(nowOle());
      if (name === "DATEVALUE") {
        const a = args[0];
        if (a === undefined || a === INVALID_MARK) return INVALID_MARK;
        if (typeof a === "number") return isFinite(a) ? Math.floor(a) : INVALID_MARK;
        if (typeof a === "string") {
          const n = parseDateLikeNumber(a);
          return n === undefined ? INVALID_MARK : Math.floor(n);
        }
        return INVALID_MARK;
      }
      if (name === "DATE") {
        const y = this.argNum(args, 0);
        const mo = this.argNum(args, 1);
        const d = this.argNum(args, 2);
        if (y === undefined || mo === undefined || d === undefined) return INVALID_MARK;
        const v = buildOleDate(y, mo, d, 0, 0, 0);
        return v === undefined ? INVALID_MARK : v;
      }
      if (name === "MIN") {
        let best: number | undefined;
        for (const a of args) {
          const n = toNum(a);
          if (n === undefined) return INVALID_MARK;
          if (best === undefined || n < best) best = n;
        }
        return best === undefined ? INVALID_MARK : best;
      }
      if (name === "MAX") {
        let best: number | undefined;
        for (const a of args) {
          const n = toNum(a);
          if (n === undefined) return INVALID_MARK;
          if (best === undefined || n > best) best = n;
        }
        return best === undefined ? INVALID_MARK : best;
      }
      if (name === "SUM") {
        let sum = 0;
        for (const a of args) {
          const n = toNum(a);
          if (n === undefined) return INVALID_MARK;
          sum += n;
        }
        return sum;
      }
      if (name === "PRODUCT") {
        let p = 1;
        for (const a of args) {
          const n = toNum(a);
          if (n === undefined) return INVALID_MARK;
          p *= n;
        }
        return p;
      }
      if (name === "ABS") {
        const n = this.argNum(args, 0);
        return n === undefined ? INVALID_MARK : Math.abs(n);
      }
      if (name === "SIGN") {
        const n = this.argNum(args, 0);
        return n === undefined ? INVALID_MARK : Math.sign(n);
      }
      if (name === "SQRT") {
        const n = this.argNum(args, 0);
        return n === undefined || n < 0 ? INVALID_MARK : Math.sqrt(n);
      }
      if (name === "POWER") {
        const a = this.argNum(args, 0);
        const b = this.argNum(args, 1);
        return a === undefined || b === undefined ? INVALID_MARK : numOrInvalid(Math.pow(a, b));
      }
      if (name === "MOD" || name === "MODULUS") {
        const a = this.argNum(args, 0);
        const b = this.argNum(args, 1);
        if (a === undefined || b === undefined || b === 0) return INVALID_MARK;
        return a - b * Math.floor(a / b);
      }
      if (name === "INT") {
        const n = this.argNum(args, 0);
        return n === undefined ? INVALID_MARK : Math.floor(n);
      }
      if (name === "ROUND") {
        const n = this.argNum(args, 0);
        const d = this.argNum(args, 1) ?? 0;
        if (n === undefined) return INVALID_MARK;
        const f = Math.pow(10, Math.trunc(d));
        return Math.round(n * f) / f;
      }
      if (name === "TRUNC") {
        const n = this.argNum(args, 0);
        const d = this.argNum(args, 1) ?? 0;
        if (n === undefined) return INVALID_MARK;
        const f = Math.pow(10, Math.trunc(d));
        return Math.trunc(n * f) / f;
      }
      if (name === "SIN" || name === "COS" || name === "TAN" || name === "ASIN" || name === "ACOS" || name === "ATAN") {
        const n = this.argNum(args, 0);
        if (n === undefined) return INVALID_MARK;
        switch (name) {
          case "SIN":
            return Math.sin(n);
          case "COS":
            return Math.cos(n);
          case "TAN":
            return Math.tan(n);
          case "ASIN":
            return Math.asin(n);
          case "ACOS":
            return Math.acos(n);
          default:
            return Math.atan(n);
        }
      }
      if (name === "ATAN2") {
        // Visio 写法为 ATAN2(y, x)（如组 Angle = ATAN2(EndY-BeginY, EndX-BeginX)）
        const y = this.argNum(args, 0);
        const x = this.argNum(args, 1);
        return x === undefined || y === undefined ? INVALID_MARK : Math.atan2(y, x);
      }
      if (name === "DEG") {
        const n = this.argNum(args, 0);
        return n === undefined ? INVALID_MARK : (n * 180) / Math.PI;
      }
      if (name === "RAD") {
        const n = this.argNum(args, 0);
        return n === undefined ? INVALID_MARK : (n * Math.PI) / 180;
      }
      if (name === "LN") {
        const n = this.argNum(args, 0);
        return n === undefined || n <= 0 ? INVALID_MARK : Math.log(n);
      }
      if (name === "LOG10" || name === "LOG") {
        const n = this.argNum(args, 0);
        const b = name === "LOG" ? this.argNum(args, 1) : 10;
        if (n === undefined || n <= 0 || b === undefined || b <= 0 || b === 1) return INVALID_MARK;
        return Math.log(n) / Math.log(b);
      }
      if (name === "EXP") {
        const n = this.argNum(args, 0);
        return n === undefined ? INVALID_MARK : Math.exp(n);
      }
      if (name === "BITAND" || name === "BITOR" || name === "BITXOR") {
        const a = this.argNum(args, 0);
        const b = this.argNum(args, 1);
        if (a === undefined || b === undefined) return INVALID_MARK;
        const ia = Math.trunc(a);
        const ib = Math.trunc(b);
        return name === "BITAND" ? ia & ib : name === "BITOR" ? ia | ib : ia ^ ib;
      }
      if (name === "STRSAME") {
        if (args.length < 2) return INVALID_MARK;
        if (args[0] === undefined || args[1] === undefined) return INVALID_MARK;
        const a = String(args[0]);
        const b = String(args[1]);
        return args.length > 2 && truthy(args[2]) ? a.toLowerCase() === b.toLowerCase() : a === b;
      }
      if (name === "ISNULL" || name === "ISEMPTY") {
        return args[0] === undefined || args[0] === "";
      }
      // ---- 错误与类型判断 ----
      if (name === "IFERROR") {
        const first = args[0];
        if (first === INVALID_MARK || first === undefined) {
          return args.length > 1 && args[1] !== undefined ? args[1] : INVALID_MARK;
        }
        return first;
      }
      if (name === "ISERROR" || name === "ISERR") {
        return args[0] === INVALID_MARK;
      }
      if (name === "ISNUMBER") {
        return typeof args[0] === "number" && isFinite(args[0]);
      }
      if (name === "ISTEXT") {
        return typeof args[0] === "string";
      }
      if (name === "ISLOGICAL") {
        return typeof args[0] === "boolean";
      }
      // ---- 数学补充 ----
      if (name === "ROUNDUP" || name === "ROUNDDOWN") {
        const n = this.argNum(args, 0);
        const d = Math.trunc(this.argNum(args, 1) ?? 0);
        if (n === undefined) return INVALID_MARK;
        const f = Math.pow(10, d);
        const v = n * f;
        const r =
          name === "ROUNDUP"
            ? v < 0
              ? -Math.ceil(-v - 1e-9)
              : Math.ceil(v - 1e-9)
            : v < 0
              ? -Math.floor(-v + 1e-9)
              : Math.floor(v + 1e-9);
        return numOrInvalid(r / f);
      }
      if (name === "EVEN" || name === "ODD") {
        const n = this.argNum(args, 0);
        if (n === undefined) return INVALID_MARK;
        const sign = n < 0 ? -1 : 1;
        let v = Math.ceil(Math.abs(n) - 1e-12);
        if (name === "EVEN") {
          if (v % 2 !== 0) v++;
        } else if (v % 2 === 0) v++;
        return sign * v;
      }
      if (name === "FLOOR" || name === "CEILING") {
        const n = this.argNum(args, 0);
        if (n === undefined) return INVALID_MARK;
        const sigRaw = this.argNum(args, 1);
        const sig = sigRaw === undefined || sigRaw === 0 ? 1 : Math.abs(sigRaw);
        return name === "FLOOR"
          ? numOrInvalid(Math.floor(n / sig + 1e-12) * sig)
          : numOrInvalid(Math.ceil(n / sig - 1e-12) * sig);
      }
      if (name === "FACT") {
        const n = this.argNum(args, 0);
        if (n === undefined || n < 0) return INVALID_MARK;
        const m = Math.floor(n);
        if (m > 170) return INVALID_MARK;
        let r = 1;
        for (let i = 2; i <= m; i++) r *= i;
        return r;
      }
      if (name === "GCD" || name === "LCM") {
        const nums: number[] = [];
        for (const a of args) {
          const n = toNum(a);
          if (n === undefined) return INVALID_MARK;
          nums.push(Math.abs(Math.trunc(n)));
        }
        if (nums.length === 0) return INVALID_MARK;
        const gcd2 = (x: number, y: number): number => {
          let a = x;
          let b = y;
          while (b !== 0) {
            const t = a % b;
            a = b;
            b = t;
          }
          return a;
        };
        if (name === "GCD") {
          let g = nums[0];
          for (let i = 1; i < nums.length; i++) g = gcd2(g, nums[i]);
          return g;
        }
        let l = nums[0];
        for (let i = 1; i < nums.length; i++) {
          const g = gcd2(l, nums[i]);
          l = g === 0 ? 0 : (l / g) * nums[i];
        }
        return numOrInvalid(l);
      }
      if (name === "COMBIN" || name === "PERMUT") {
        const n = Math.trunc(this.argNum(args, 0) ?? NaN);
        const k = Math.trunc(this.argNum(args, 1) ?? NaN);
        if (!isFinite(n) || !isFinite(k) || n < 0 || k < 0 || k > n) return INVALID_MARK;
        let r = 1;
        for (let i = 1; i <= k; i++) r *= (n - k + i) / i;
        if (name === "PERMUT") {
          for (let i = 1; i <= k; i++) r *= i;
        }
        return numOrInvalid(Math.round(r));
      }
      if (name === "COT" || name === "SEC" || name === "CSC" || name === "SINH" || name === "COSH" || name === "TANH" || name === "ASINH" || name === "ACOSH" || name === "ATANH") {
        const n = this.argNum(args, 0);
        if (n === undefined) return INVALID_MARK;
        switch (name) {
          case "COT":
            return Math.tan(n) === 0 ? INVALID_MARK : numOrInvalid(1 / Math.tan(n));
          case "SEC":
            return Math.cos(n) === 0 ? INVALID_MARK : numOrInvalid(1 / Math.cos(n));
          case "CSC":
            return Math.sin(n) === 0 ? INVALID_MARK : numOrInvalid(1 / Math.sin(n));
          case "SINH":
            return numOrInvalid(Math.sinh(n));
          case "COSH":
            return numOrInvalid(Math.cosh(n));
          case "TANH":
            return numOrInvalid(Math.tanh(n));
          case "ASINH":
            return numOrInvalid(Math.asinh(n));
          case "ACOSH":
            return n < 1 ? INVALID_MARK : numOrInvalid(Math.acosh(n));
          default:
            return n <= -1 || n >= 1 ? INVALID_MARK : numOrInvalid(Math.atanh(n));
        }
      }
      if (name === "AVERAGE" || name === "MEDIAN" || name === "COUNT" || name === "SUMSQ" || name === "MAX" || name === "MIN") {
        const nums: number[] = [];
        for (const a of args) {
          const n = toNum(a);
          if (n === undefined) return INVALID_MARK;
          nums.push(n);
        }
        if (nums.length === 0) return INVALID_MARK;
        if (name === "COUNT") return nums.length;
        if (name === "SUMSQ") {
          let s = 0;
          for (const n of nums) s += n * n;
          return numOrInvalid(s);
        }
        if (name === "AVERAGE" || name === "MEDIAN") {
          if (name === "MEDIAN") {
            const sorted = nums.slice().sort((x, y) => x - y);
            const mid = Math.floor(sorted.length / 2);
            return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
          }
          let s = 0;
          for (const n of nums) s += n;
          return numOrInvalid(s / nums.length);
        }
      }
      if (name === "BITNOT") {
        const n = this.argNum(args, 0);
        return n === undefined ? INVALID_MARK : ~Math.trunc(n);
      }
      if (name === "RGB") {
        const r = this.argNum(args, 0);
        const g = this.argNum(args, 1);
        const b = this.argNum(args, 2);
        if (r === undefined || g === undefined || b === undefined) return INVALID_MARK;
        const toHex = (v: number): string => {
          const x = Math.max(0, Math.min(255, Math.round(v)));
          return (x < 16 ? "0" : "") + x.toString(16).toUpperCase();
        };
        return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
      }
      // ---- 文本函数 ----
      if (name === "CONCATENATE" || name === "STRCAT") {
        let out = "";
        for (const a of args) {
          if (a === INVALID_MARK || a === undefined) return INVALID_MARK;
          out += this.strOf(a);
        }
        return out;
      }
      if (name === "LEFT" || name === "RIGHT") {
        const s = args[0] === undefined || args[0] === INVALID_MARK ? undefined : this.strOf(args[0]);
        if (s === undefined) return INVALID_MARK;
        const nRaw = args.length > 1 ? this.argNum(args, 1) : 1;
        if (nRaw === undefined || nRaw < 0) return INVALID_MARK;
        const n = Math.floor(nRaw);
        return name === "LEFT" ? s.slice(0, n) : s.slice(Math.max(0, s.length - n));
      }
      if (name === "MID") {
        const s = args[0] === undefined || args[0] === INVALID_MARK ? undefined : this.strOf(args[0]);
        const start = this.argNum(args, 1);
        const len = this.argNum(args, 2);
        if (s === undefined || start === undefined || len === undefined || start < 1 || len < 0) return INVALID_MARK;
        return s.slice(Math.floor(start) - 1, Math.floor(start) - 1 + Math.floor(len));
      }
      if (name === "LEN") {
        if (args[0] === undefined || args[0] === INVALID_MARK) return INVALID_MARK;
        return this.strOf(args[0]).length;
      }
      if (name === "LOWER" || name === "UPPER" || name === "TRIM" || name === "PROPER" || name === "CLEAN") {
        if (args[0] === undefined || args[0] === INVALID_MARK) return INVALID_MARK;
        const s = this.strOf(args[0]);
        if (name === "LOWER") return s.toLowerCase();
        if (name === "UPPER") return s.toUpperCase();
        if (name === "TRIM") return s.replace(/\s+/g, " ").replace(/^\s+|\s+$/g, "");
        if (name === "CLEAN") return s.replace(/[\u0000-\u001f]/g, "");
        return s
          .toLowerCase()
          .replace(/(^|[^a-zA-Z0-9])([a-z])/g, (_m, p1: string, p2: string) => p1 + p2.toUpperCase());
      }
      if (name === "FIND" || name === "SEARCH") {
        const find = args[0] === undefined || args[0] === INVALID_MARK ? undefined : this.strOf(args[0]);
        const within = args[1] === undefined || args[1] === INVALID_MARK ? undefined : this.strOf(args[1]);
        if (find === undefined || within === undefined) return INVALID_MARK;
        const startRaw = args.length > 2 ? this.argNum(args, 2) : 1;
        if (startRaw === undefined) return INVALID_MARK;
        const start = Math.max(0, Math.floor(startRaw) - 1);
        const hay = name === "SEARCH" ? within.toLowerCase() : within;
        const needle = name === "SEARCH" ? find.toLowerCase() : find;
        const idx = hay.indexOf(needle, start);
        return idx < 0 ? INVALID_MARK : idx + 1;
      }
      if (name === "SUBSTITUTE") {
        const s = args[0] === undefined || args[0] === INVALID_MARK ? undefined : this.strOf(args[0]);
        const oldS = args[1] === undefined || args[1] === INVALID_MARK ? undefined : this.strOf(args[1]);
        const newS = args[2] === undefined || args[2] === INVALID_MARK ? undefined : this.strOf(args[2]);
        if (s === undefined || oldS === undefined || newS === undefined) return INVALID_MARK;
        if (oldS === "") return s;
        if (args.length > 3) {
          const inst = this.argNum(args, 3);
          if (inst === undefined || inst < 1) return INVALID_MARK;
          let count = 0;
          let from = 0;
          for (;;) {
            const idx = s.indexOf(oldS, from);
            if (idx < 0) return s;
            count++;
            if (count === Math.floor(inst)) {
              return s.slice(0, idx) + newS + s.slice(idx + oldS.length);
            }
            from = idx + oldS.length;
          }
        }
        return s.split(oldS).join(newS);
      }
      if (name === "REPLACE") {
        const s = args[0] === undefined || args[0] === INVALID_MARK ? undefined : this.strOf(args[0]);
        const start = this.argNum(args, 1);
        const len = this.argNum(args, 2);
        const repl = args[3] === undefined || args[3] === INVALID_MARK ? undefined : this.strOf(args[3]);
        if (s === undefined || start === undefined || len === undefined || repl === undefined || start < 1 || len < 0) {
          return INVALID_MARK;
        }
        const st = Math.floor(start) - 1;
        return s.slice(0, st) + repl + s.slice(st + Math.floor(len));
      }
      if (name === "STR") {
        const n = this.argNum(args, 0);
        if (n === undefined) return INVALID_MARK;
        return this.strOf(n);
      }
      if (name === "VALUE") {
        if (args[0] === undefined || args[0] === INVALID_MARK) return INVALID_MARK;
        const n = toNum(args[0]);
        return n === undefined ? INVALID_MARK : n;
      }
      if (name === "EXACT") {
        if (args[0] === undefined || args[1] === undefined || args[0] === INVALID_MARK || args[1] === INVALID_MARK) {
          return INVALID_MARK;
        }
        return this.strOf(args[0]) === this.strOf(args[1]);
      }
      if (name === "REPT" || name === "SPACE") {
        if (name === "SPACE") {
          const n = this.argNum(args, 0);
          if (n === undefined || n < 0) return INVALID_MARK;
          return " ".repeat(Math.min(4096, Math.floor(n)));
        }
        const s = args[0] === undefined || args[0] === INVALID_MARK ? undefined : this.strOf(args[0]);
        const n = this.argNum(args, 1);
        if (s === undefined || n === undefined || n < 0) return INVALID_MARK;
        return s.repeat(Math.min(256, Math.floor(n)));
      }
      if (name === "CHAR") {
        const n = this.argNum(args, 0);
        if (n === undefined || n < 0 || n > 0x10ffff) return INVALID_MARK;
        try {
          return String.fromCodePoint(Math.floor(n));
        } catch {
          return INVALID_MARK;
        }
      }
      if (name === "CODE") {
        if (args[0] === undefined || args[0] === INVALID_MARK) return INVALID_MARK;
        const s = this.strOf(args[0]);
        return s.length > 0 ? (s.codePointAt(0) ?? 0) : INVALID_MARK;
      }
      if (name === "FIXED") {
        const n = this.argNum(args, 0);
        if (n === undefined) return INVALID_MARK;
        const dec = Math.trunc(this.argNum(args, 1) ?? 2);
        const noCommas = args.length > 2 ? truthy(args[2]) : false;
        const neg = n < 0;
        const fixed = Math.abs(n).toFixed(Math.max(0, Math.min(10, dec)));
        const parts = fixed.split(".");
        let intPart = parts[0];
        if (!noCommas) intPart = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
        return (neg ? "-" : "") + intPart + (parts[1] ? "." + parts[1] : "");
      }
      if (name === "TEXT" || name === "FORMAT") {
        const n = this.argNum(args, 0);
        const fmt = args[1] === undefined || args[1] === INVALID_MARK ? undefined : this.strOf(args[1]);
        if (n === undefined || fmt === undefined) return INVALID_MARK;
        if (isDateFormatMask(fmt)) {
          const formattedDate = formatDateValue(n, fmt);
          return formattedDate === undefined ? INVALID_MARK : formattedDate;
        }
        const formatted = formatNumberText(n, fmt);
        return formatted === undefined ? INVALID_MARK : formatted;
      }
      // ---- 引用/几何辅助 ----
      if (name === "SETATREF" || name === "SETATREFEXPR" || name === "GETVAL") {
        return args.length > 0 ? args[0] : INVALID_MARK;
      }
      if (name === "POLYLINE" || name === "NURBS") {
        const parts: string[] = [];
        for (const a of args) {
          if (a === INVALID_MARK || a === undefined) return INVALID_MARK;
          parts.push(String(a));
        }
        return (name === "POLYLINE" ? "" : "") + parts.join(",");
      }
      // 未实现函数（TEXTWIDTH / TEXTHEIGHT / THEMEVAL / _WALKGLUE 等）→ 无法求值
      return INVALID_MARK;
    } finally {
      this.guard--;
    }
  }
}

/** 求值 ShapeSheet 公式；失败或含有无法解析的引用返回 undefined */
export function evalFormula(expr: string, env: FormulaEnv): FormulaValue | undefined {
  if (!expr) return undefined;
  const trimmed = expr.trim();
  if (!trimmed) return undefined;
  const upper = trimmed.toUpperCase();
  if (upper === "INH" || upper === "NO FORMULA" || upper === "THEMED") return undefined;
  const tokens = tokenize(trimmed);
  if (!tokens) return undefined;
  try {
    const parser = new Parser(tokens, env);
    const value = parser.parse();
    if (value === INVALID_MARK || value === undefined) return undefined;
    if (typeof value === "number" && !isFinite(value)) return undefined;
    return value;
  } catch {
    return undefined;
  }
}
