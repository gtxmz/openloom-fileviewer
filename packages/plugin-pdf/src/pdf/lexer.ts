/** PDF 词法与值类型：对象解析与内容流解释器共用 */

export interface PdfName {
  k: "name";
  n: string;
}
export interface PdfString {
  k: "str";
  b: Uint8Array;
  hex: boolean;
}
export interface PdfRef {
  k: "ref";
  num: number;
  gen: number;
}
export interface PdfDict {
  k: "dict";
  map: Map<string, PdfValue>;
}
export interface PdfStream {
  k: "stream";
  dict: PdfDict;
  /** 尚未解码的流数据（已按 /Length 或 endstream 定位） */
  raw: Uint8Array;
}
export type PdfValue = null | boolean | number | PdfName | PdfString | PdfRef | PdfDict | PdfStream | PdfValue[];
/** 兼容别名 */
export type PdfArray = PdfValue[];

export function isName(v: PdfValue | undefined): v is PdfName {
  return typeof v === "object" && v !== null && !Array.isArray(v) && (v as PdfName).k === "name";
}
export function isString(v: PdfValue | undefined): v is PdfString {
  return typeof v === "object" && v !== null && !Array.isArray(v) && (v as PdfString).k === "str";
}
export function isRef(v: PdfValue | undefined): v is PdfRef {
  return typeof v === "object" && v !== null && !Array.isArray(v) && (v as PdfRef).k === "ref";
}
export function isDict(v: PdfValue | undefined): v is PdfDict {
  return typeof v === "object" && v !== null && !Array.isArray(v) && (v as PdfDict).k === "dict";
}
export function isStream(v: PdfValue | undefined): v is PdfStream {
  return typeof v === "object" && v !== null && !Array.isArray(v) && (v as PdfStream).k === "stream";
}
export function isArray(v: PdfValue | undefined): v is PdfValue[] {
  return Array.isArray(v);
}
export function isNum(v: PdfValue | undefined): v is number {
  return typeof v === "number" && isFinite(v);
}

export function makeDict(entries?: Record<string, PdfValue> | Map<string, PdfValue>): PdfDict {
  const map = entries instanceof Map ? entries : new Map(Object.entries(entries ?? {}));
  return { k: "dict", map };
}
export function makeName(n: string): PdfName {
  return { k: "name", n };
}

export function dictGet(dict: PdfDict | undefined | null, key: string): PdfValue | undefined {
  return dict ? dict.map.get(key) : undefined;
}

export function decodePdfStringBytes(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

export type PdfToken =
  | { t: "num"; v: number }
  | { t: "name"; v: string }
  | { t: "str"; v: Uint8Array; hex: boolean }
  | { t: "kw"; v: string }
  | { t: "arrOpen" }
  | { t: "arrClose" }
  | { t: "dictOpen" }
  | { t: "dictClose" }
  | { t: "eof" };

const CH_WS = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const CH_DELIM = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]);

function hexVal(c: number): number {
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  if (c >= 0x41 && c <= 0x46) return c - 0x41 + 10;
  if (c >= 0x61 && c <= 0x66) return c - 0x61 + 10;
  return -1;
}

/** PDF 词法分析器：支持对象语法、内容流操作符与内联图像读取 */
export class PdfLexer {
  readonly data: Uint8Array;
  pos: number;
  readonly end: number;
  /** 最近一次 next() 所读 token 的起始位置（不含前导空白） */
  tokenStart = 0;

  constructor(data: Uint8Array, pos = 0, end = data.length) {
    this.data = data;
    this.pos = Math.max(0, Math.min(pos, end));
    this.end = Math.min(end, data.length);
  }

  skipWs(): void {
    const d = this.data;
    const end = this.end;
    let p = this.pos;
    while (p < end) {
      const c = d[p];
      if (CH_WS.has(c)) {
        p++;
      } else if (c === 0x25) {
        // 注释 % ... 行尾
        p++;
        while (p < end && d[p] !== 0x0a && d[p] !== 0x0d) p++;
      } else {
        break;
      }
    }
    this.pos = p;
  }

  private readLiteralString(): Uint8Array {
    const d = this.data;
    const end = this.end;
    let p = this.pos;
    const out: number[] = [];
    let depth = 1;
    while (p < end) {
      const c = d[p++];
      if (c === 0x5c) {
        // 反斜杠转义
        if (p >= end) break;
        const e = d[p++];
        if (e === 0x6e) out.push(0x0a);
        else if (e === 0x72) out.push(0x0d);
        else if (e === 0x74) out.push(0x09);
        else if (e === 0x62) out.push(0x08);
        else if (e === 0x66) out.push(0x0c);
        else if (e === 0x28 || e === 0x29 || e === 0x5c) out.push(e);
        else if (e === 0x0d) {
          if (p < end && d[p] === 0x0a) p++;
        } else if (e === 0x0a) {
          /* 续行 */
        } else if (e >= 0x30 && e <= 0x37) {
          let v = e - 0x30;
          for (let k = 0; k < 2 && p < end; k++) {
            const o = d[p];
            if (o < 0x30 || o > 0x37) break;
            v = (v << 3) | (o - 0x30);
            p++;
          }
          out.push(v & 0xff);
        } else {
          out.push(e);
        }
      } else if (c === 0x28) {
        depth++;
        out.push(c);
      } else if (c === 0x29) {
        depth--;
        if (depth === 0) break;
        out.push(c);
      } else {
        out.push(c);
      }
    }
    this.pos = p;
    return new Uint8Array(out);
  }

  private readHexString(): Uint8Array {
    const d = this.data;
    const end = this.end;
    let p = this.pos;
    const out: number[] = [];
    let hi = -1;
    while (p < end) {
      const c = d[p++];
      if (c === 0x3e) break;
      const v = hexVal(c);
      if (v < 0) continue;
      if (hi < 0) hi = v;
      else {
        out.push((hi << 4) | v);
        hi = -1;
      }
    }
    if (hi >= 0) out.push(hi << 4);
    this.pos = p;
    return new Uint8Array(out);
  }

  next(): PdfToken {
    this.skipWs();
    const d = this.data;
    const end = this.end;
    const start = this.pos;
    this.tokenStart = start;
    if (start >= end) return { t: "eof" };
    const c = d[start];
    if (c === 0x5b) {
      this.pos = start + 1;
      return { t: "arrOpen" };
    }
    if (c === 0x5d) {
      this.pos = start + 1;
      return { t: "arrClose" };
    }
    if (c === 0x3c) {
      if (start + 1 < end && d[start + 1] === 0x3c) {
        this.pos = start + 2;
        return { t: "dictOpen" };
      }
      this.pos = start + 1;
      return { t: "str", v: this.readHexString(), hex: true };
    }
    if (c === 0x3e) {
      if (start + 1 < end && d[start + 1] === 0x3e) {
        this.pos = start + 2;
        return { t: "dictClose" };
      }
      this.pos = start + 1;
      return { t: "kw", v: ">" };
    }
    if (c === 0x28) {
      this.pos = start + 1;
      return { t: "str", v: this.readLiteralString(), hex: false };
    }
    if (c === 0x29) {
      this.pos = start + 1;
      return { t: "kw", v: ")" };
    }
    if (c === 0x2f) {
      // 名称：/ 后常规字符，#xx 转义
      let p = start + 1;
      const bytes: number[] = [];
      while (p < end) {
        const ch = d[p];
        if (CH_WS.has(ch) || CH_DELIM.has(ch)) break;
        if (ch === 0x23 && p + 2 < end) {
          const h1 = hexVal(d[p + 1]);
          const h2 = hexVal(d[p + 2]);
          if (h1 >= 0 && h2 >= 0) {
            bytes.push((h1 << 4) | h2);
            p += 3;
            continue;
          }
        }
        bytes.push(ch);
        p++;
      }
      this.pos = p;
      let s = "";
      for (const b of bytes) s += String.fromCharCode(b);
      return { t: "name", v: s };
    }
    if (c === 0x7b) {
      this.pos = start + 1;
      return { t: "kw", v: "{" };
    }
    if (c === 0x7d) {
      this.pos = start + 1;
      return { t: "kw", v: "}" };
    }
    // 常规 token：数字或关键字
    let p = start;
    while (p < end) {
      const ch = d[p];
      if (CH_WS.has(ch) || CH_DELIM.has(ch)) break;
      p++;
    }
    if (p === start) p = start + 1;
    this.pos = p;
    let s = "";
    for (let i = start; i < p; i++) s += String.fromCharCode(d[i]);
    // 数字判定
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(s)) {
      return { t: "num", v: parseFloat(s) };
    }
    return { t: "kw", v: s };
  }

  /** 在内容流中遇到 BI 操作符后读取内联图像：直到 ID 的数据字典 + 原始字节（扫描 EI 结束） */
  readInlineImage(): { dict: PdfDict; data: Uint8Array } | null {
    const map = new Map<string, PdfValue>();
    const abbr: Record<string, string> = {
      BPC: "BitsPerComponent",
      CS: "ColorSpace",
      D: "Decode",
      DP: "DecodeParms",
      F: "Filter",
      H: "Height",
      IM: "ImageMask",
      I: "Interpolate",
      W: "Width"
    };
    const parser = new PdfObjectParser(this);
    for (let guard = 0; guard < 64; guard++) {
      const t = this.next();
      if (t.t === "kw" && t.v === "ID") {
        // ID 后紧跟单个空白
        if (this.pos < this.end && CH_WS.has(this.data[this.pos])) this.pos++;
        const dataStart = this.pos;
        // 扫描 "EI"，要求前后均为空白/边界（启发式：标准做法）
        const d = this.data;
        const end = this.end;
        let p = dataStart;
        let dataEnd = end;
        while (p + 1 < end) {
          if (d[p] === 0x45 && d[p + 1] === 0x49) {
            const prevOk = p > dataStart && CH_WS.has(d[p - 1]);
            const nextOk = p + 2 >= end || CH_WS.has(d[p + 2]);
            if (prevOk && nextOk) {
              dataEnd = p - 1;
              this.pos = p + 2;
              break;
            }
          }
          p++;
        }
        if (dataEnd === end) this.pos = end;
        return { dict: makeDict(map), data: d.subarray(dataStart, Math.max(dataStart, dataEnd)) };
      }
      if (t.t === "eof") return null;
      if (t.t === "name") {
        const key = abbr[t.v] ?? t.v;
        const val = parser.parseValue();
        map.set(key, val);
      }
    }
    return null;
  }
}

/** 对象解析器：从词法流构造 PdfValue（识别 `N G R` 间接引用） */
export class PdfObjectParser {
  readonly lex: PdfLexer;

  constructor(lex: PdfLexer) {
    this.lex = lex;
  }

  parseValue(depth = 0): PdfValue {
    if (depth > 100) return null;
    const tok = this.lex.next();
    switch (tok.t) {
      case "num": {
        if (Number.isInteger(tok.v)) {
          const t2 = this.lex.next();
          const t2Start = this.lex.tokenStart;
          if (t2.t === "num" && Number.isInteger(t2.v)) {
            const t3 = this.lex.next();
            if (t3.t === "kw" && t3.v === "R") {
              return { k: "ref", num: tok.v, gen: t2.v };
            }
            this.lex.pos = t2Start;
            return tok.v;
          }
          this.lex.pos = t2Start;
          return tok.v;
        }
        return tok.v;
      }
      case "name":
        return { k: "name", n: tok.v };
      case "str":
        return { k: "str", b: tok.v, hex: tok.hex };
      case "arrOpen": {
        const arr: PdfValue[] = [];
        for (let guard = 0; guard < 100000; guard++) {
          const t = this.lex.next();
          if (t.t === "arrClose" || t.t === "eof") break;
          this.lex.pos = this.lex.tokenStart;
          arr.push(this.parseValue(depth + 1));
        }
        return arr;
      }
      case "dictOpen": {
        const map = new Map<string, PdfValue>();
        for (let guard = 0; guard < 100000; guard++) {
          const t = this.lex.next();
          if (t.t === "dictClose" || t.t === "eof") break;
          if (t.t !== "name") continue;
          const val = this.parseValue(depth + 1);
          map.set(t.v, val);
        }
        return { k: "dict", map };
      }
      case "kw":
        if (tok.v === "true") return true;
        if (tok.v === "false") return false;
        if (tok.v === "null") return null;
        // 未知关键字当作 null（避免调用方拿到未定义行为）
        return null;
      case "arrClose":
      case "dictClose":
      case "eof":
      default:
        return null;
    }
  }
}
