import { applyTintShade, hexToRgb, rgbToCss, type Rgb } from "@open-loom.com/fileviewer-core";
import { INDEXED_COLORS } from "../xlsx/parse";
import { XLSB_FUNC_ARGC, XLSB_FUNC_NAMES } from "./funcs";

/** BIFF12（xlsb）记录流与基础值解码 */

const EMPTY = new Uint8Array(0);

/**
 * BIFF12 记录流读取器：记录类型为 1~2 字节变长，长度为 1~4 字节 base-128 小端。
 * 游标遇到截断时安全结束，不抛错。
 */
export class Biff12Reader {
  type = 0;
  payload: Uint8Array = EMPTY;
  private pos = 0;
  private readonly data: Uint8Array;

  constructor(data: Uint8Array) {
    this.data = data;
  }

  next(): boolean {
    const d = this.data;
    let p = this.pos;
    if (p >= d.length) return false;
    let b = d[p++];
    let type: number;
    if (b & 0x80) {
      if (p >= d.length) {
        this.pos = d.length;
        return false;
      }
      const b2 = d[p++];
      type = (b & 0x7f) + ((b2 & 0x7f) << 7);
    } else {
      type = b;
    }
    if (p >= d.length) {
      this.pos = d.length;
      return false;
    }
    b = d[p++];
    let len = b & 0x7f;
    if (b & 0x80) {
      for (let i = 1; i <= 3; i++) {
        if (p >= d.length) {
          this.pos = d.length;
          return false;
        }
        b = d[p++];
        len += (b & 0x7f) << (7 * i);
        if ((b & 0x80) === 0) break;
      }
    }
    const end = Math.min(d.length, p + len);
    this.type = type;
    this.payload = d.subarray(p, end);
    this.pos = end;
    return true;
  }
}

export function readU8(b: Uint8Array, off: number): number {
  return off >= 0 && off < b.length ? b[off] : 0;
}

export function readU16(b: Uint8Array, off: number): number {
  if (off < 0 || off + 1 >= b.length) return 0;
  return b[off] | (b[off + 1] << 8);
}

export function readI16(b: Uint8Array, off: number): number {
  const v = readU16(b, off);
  return v & 0x8000 ? v - 0x10000 : v;
}

export function readU32(b: Uint8Array, off: number): number {
  if (off < 0 || off + 3 >= b.length) return 0;
  return (b[off] | (b[off + 1] << 8) | (b[off + 2] << 16)) + b[off + 3] * 0x1000000;
}

export function readI32(b: Uint8Array, off: number): number {
  return readU32(b, off) | 0;
}

export function readF64(b: Uint8Array, off: number): number {
  if (off < 0 || off + 8 > b.length) return 0;
  return new DataView(b.buffer, b.byteOffset + off, 8).getFloat64(0, true);
}

function decodeUtf16le(b: Uint8Array, start: number, count: number): string {
  if (count <= 0) return "";
  let out = "";
  let i = 0;
  while (i + 4096 <= count) {
    const codes: number[] = new Array(4096);
    for (let j = 0; j < 4096; j++, i++) codes[j] = b[start + i * 2] | (b[start + i * 2 + 1] << 8);
    out += String.fromCharCode.apply(null, codes);
  }
  if (i < count) {
    const codes: number[] = new Array(count - i);
    for (let j = 0; i < count; i++, j++) codes[j] = b[start + i * 2] | (b[start + i * 2 + 1] << 8);
    out += String.fromCharCode.apply(null, codes);
  }
  return out;
}

export interface ReadString {
  text: string;
  next: number;
}

/** XLWideString：u32 字符数 + UTF-16LE；截断时读取可用部分 */
export function readXLWideString(b: Uint8Array, off: number): ReadString {
  if (off < 0 || off + 4 > b.length) return { text: "", next: Math.min(b.length, Math.max(0, off + 4)) };
  const cch = readU32(b, off);
  const start = off + 4;
  if (cch === 0 || start >= b.length) return { text: "", next: Math.min(b.length, start) };
  const available = Math.floor((b.length - start) / 2);
  const count = Math.min(cch, available);
  return { text: decodeUtf16le(b, start, count), next: start + count * 2 };
}

/** XLNullableWideString：cch=0xFFFFFFFF 表示 NULL */
export function readXLNullableWideString(b: Uint8Array, off: number): { text: string | null; next: number } {
  if (off + 4 <= b.length && readU32(b, off) === 0xffffffff) return { text: null, next: off + 4 };
  const r = readXLWideString(b, off);
  return { text: r.text, next: r.next };
}

/** LPWideString：u16 字符数 + UTF-16LE（XFProp 字体名） */
export function readLPWideString(b: Uint8Array, off: number): ReadString {
  if (off < 0 || off + 2 > b.length) return { text: "", next: Math.min(b.length, Math.max(0, off + 2)) };
  const cch = readU16(b, off);
  const start = off + 2;
  const available = Math.floor((b.length - start) / 2);
  const count = Math.min(cch, Math.max(0, available));
  return { text: decodeUtf16le(b, start, count), next: start + count * 2 };
}

export interface RawRichRun {
  ich: number;
  ifnt: number;
}

/** RichStr：flags(1) + XLWideString + 可选 StrRun 数组 + 可选拼音信息（忽略） */
export function readRichStr(b: Uint8Array, off: number): { text: string; runs: RawRichRun[] } | undefined {
  if (off < 0 || off >= b.length) return undefined;
  const flags = b[off];
  const s = readXLWideString(b, off + 1);
  const runs: RawRichRun[] = [];
  if (flags & 0x01) {
    const count = readU32(b, s.next);
    let p = s.next + 4;
    for (let i = 0; i < count && p + 4 <= b.length; i++, p += 4) {
      runs.push({ ich: readU16(b, p), ifnt: readU16(b, p + 2) });
    }
  }
  return { text: s.text, runs };
}

/** 解码 RK 数值（30 位整数或高 30 位浮点，bit0 表示除以 100） */
export function decodeRk(rk: number): number {
  let v: number;
  if (rk & 2) {
    v = rk >> 2;
  } else {
    const buf = new ArrayBuffer(8);
    const dv = new DataView(buf);
    dv.setUint32(4, (rk & 0xfffffffc) >>> 0, true);
    v = dv.getFloat64(0, true);
  }
  return rk & 1 ? v / 100 : v;
}

const XLSB_ERROR_TEXT: Record<number, string> = {
  0x00: "#NULL!",
  0x07: "#DIV/0!",
  0x0f: "#VALUE!",
  0x17: "#REF!",
  0x1d: "#NAME?",
  0x24: "#NUM!",
  0x2a: "#N/A",
  0x2b: "#GETTING_DATA"
};

export function xlsbErrorText(code: number): string {
  return XLSB_ERROR_TEXT[code] ?? "#VALUE!";
}

// ─── 颜色 ───

export interface ColorCtx {
  themeColors?: (Rgb | null)[];
}

/** BIFF12 主题色下标 → 统一主题顺序（lt1, dk1, lt2, dk2, accent1..6, hlink, folHlink） */
const XLSB_THEME_MAP = [1, 0, 3, 2, 4, 5, 6, 7, 8, 9, 10, 11];

function applyTint(rgb: Rgb, rawTint: number): Rgb {
  if (!rawTint) return rgb;
  if (rawTint > 0) return applyTintShade(rgb, rawTint / 32767, null);
  return applyTintShade(rgb, null, 1 + rawTint / 32768);
}

function colorByIndex(colorType: number, icv: number, rgb: Rgb | null, ctx: ColorCtx): Rgb | null {
  switch (colorType) {
    case 1: {
      if (icv < 64) {
        const hex = INDEXED_COLORS[icv];
        return hex ? hexToRgb(hex) : null;
      }
      if (icv === 0x40) return { r: 0, g: 0, b: 0 };
      if (icv === 0x41) return { r: 255, g: 255, b: 255 };
      return null;
    }
    case 2:
      return rgb;
    case 3: {
      const idx = XLSB_THEME_MAP[icv];
      if (idx === undefined || !ctx.themeColors) return null;
      return ctx.themeColors[idx] ?? null;
    }
    default:
      return null;
  }
}

/** BrtColor 结构（8 字节）→ CSS 颜色 */
export function parseBrtColor(b: Uint8Array, off: number, ctx: ColorCtx): string | undefined {
  if (off < 0 || off + 8 > b.length) return undefined;
  const colorType = (b[off] >> 1) & 0x7f;
  const icv = b[off + 1];
  const tint = readI16(b, off + 2);
  const rgb: Rgb = { r: b[off + 4], g: b[off + 5], b: b[off + 6] };
  const resolved = colorByIndex(colorType, icv, rgb, ctx);
  if (!resolved) return undefined;
  return rgbToCss(applyTint(resolved, tint));
}

/** XFPropColor（DXF 内的颜色属性，8 字节）→ CSS 颜色 */
export function parseXFPropColor(b: Uint8Array, off: number, ctx: ColorCtx): string | undefined {
  if (off < 0 || off + 8 > b.length) return undefined;
  const colorType = (b[off] >> 1) & 0x7f;
  if (colorType === 4) return undefined; // not set
  const icv = b[off + 1];
  const tintRaw = readI16(b, off + 2);
  const rgb: Rgb = { r: b[off + 4], g: b[off + 5], b: b[off + 6] };
  const resolved = colorByIndex(colorType, icv, rgb, ctx);
  if (!resolved) return undefined;
  const tint = tintRaw === -32768 ? 0 : tintRaw;
  return rgbToCss(applyTint(resolved, tint));
}

// ─── 公式解码 ───

const ROW_RELATIVE = 0x8000;
const COL_RELATIVE = 0x4000;
const COLUMN_MASK = 0x3fff;

const BINARY_OPS: Record<number, string> = {
  0x03: "+",
  0x04: "-",
  0x05: "*",
  0x06: "/",
  0x07: "^",
  0x08: "&",
  0x09: "<",
  0x0a: "<=",
  0x0b: "=",
  0x0c: ">=",
  0x0d: ">",
  0x0e: "<>",
  0x0f: " ",
  0x10: ",",
  0x11: ":"
};

function formatColumn(col: number): string {
  let n = col + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function pushCellRef(row: number, colField: number): string {
  let out = "";
  if ((colField & COL_RELATIVE) === 0) out += "$";
  out += formatColumn(colField & COLUMN_MASK);
  if ((colField & ROW_RELATIVE) === 0) out += "$";
  return out + String(row + 1);
}

function resolveRefN(rawRow: number, colField: number, anchor: { row: number; col: number }): { row: number; colField: number } {
  const flags = colField & (ROW_RELATIVE | COL_RELATIVE);
  const raw = rawRow >>> 0;
  const row = (flags & ROW_RELATIVE) !== 0 ? (raw + anchor.row) >>> 0 : raw;
  let col: number;
  if ((flags & COL_RELATIVE) !== 0) {
    let delta = colField & COLUMN_MASK;
    if (delta & 0x2000) delta -= 0x4000;
    col = (anchor.col + delta) >>> 0;
  } else {
    col = colField & COLUMN_MASK;
  }
  return { row: row & 0xfffff, colField: ((col & COLUMN_MASK) | flags) & 0xffff };
}

/** 判断工作表名在公式中是否需要引号（对齐 Excel 规则） */
export function sheetNameNeedsQuotes(name: string): boolean {
  const ROW_MAX = 1048576;
  const COL_MAX = 16384;
  if (name.length === 0) return true;
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i);
    const ok =
      (c >= 48 && c <= 57) ||
      (c >= 65 && c <= 90) ||
      (c >= 97 && c <= 122) ||
      c === 95 ||
      c === 46 ||
      c >= 0x00a0;
    if (!ok) return true;
  }
  const first = name.charCodeAt(0);
  if ((first >= 48 && first <= 57) || first === 46) return true;
  if (/^(true|false)$/i.test(name)) return true;
  let digitPos = -1;
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i);
    if (c >= 48 && c <= 57) {
      digitPos = i;
      break;
    }
  }
  if (digitPos < 0) return /^(r|c|rc)$/i.test(name);
  const letters = name.slice(0, digitPos);
  let digits = 0;
  while (digitPos + digits < name.length) {
    const c = name.charCodeAt(digitPos + digits);
    if (c < 48 || c > 57) break;
    digits++;
  }
  const value = Number(name.slice(digitPos, digitPos + digits)) || 0;
  if (!/^[A-Za-z]+$/.test(letters)) return false;
  const upper = letters.toUpperCase();
  if (upper.length <= 3 && digitPos + digits === name.length) {
    let col = 0;
    for (let i = 0; i < upper.length; i++) col = col * 26 + (upper.charCodeAt(i) - 64);
    if (value >= 1 && value <= ROW_MAX && col <= COL_MAX) return true;
  }
  if (upper === "R") return value >= 1 && value <= ROW_MAX;
  if (upper === "C" || upper === "RC") return value >= 1 && value <= COL_MAX;
  return false;
}

export function quoteSheetName(name: string): string {
  return sheetNameNeedsQuotes(name) ? `'${name.replace(/'/g, "''")}'` : name;
}

export function quoteExternalSheetName(book: number, name: string): string {
  return sheetNameNeedsQuotes(name) ? `'[${book}]${name.replace(/'/g, "''")}'` : `[${book}]${name}`;
}

export interface XlsbFormulaCtx {
  /** 已按 Excel 规则加好引号的表名（不含 `!`），下标为 ixti */
  externSheets: string[];
  /** 定义名称表（0 基；PtgName 的 iname 为 1 基） */
  names: string[];
  anchor: { row: number; col: number };
}

/** 解码 BIFF12 rgce 令牌流为不带 `=` 的 A1 公式；不支持或损坏时返回 undefined */
export function decodeXlsbFormula(rgce: Uint8Array, ctx: XlsbFormulaCtx): string | undefined {
  if (rgce.length === 0) return "";
  const stack: string[] = [];
  const pop = (): string | undefined => stack.pop();
  const pushCall = (name: string, argc: number): boolean => {
    if (argc < 0 || stack.length < argc) return false;
    const args = argc === 0 ? [] : stack.splice(stack.length - argc, argc);
    stack.push(`${name}(${args.join(",")})`);
    return true;
  };
  let pos = 0;
  const len = rgce.length;
  while (pos < len) {
    const ptg = rgce[pos++];
    const op = BINARY_OPS[ptg];
    if (op !== undefined) {
      const b = pop();
      const a = pop();
      if (a === undefined || b === undefined) return undefined;
      stack.push(`(${a}${op}${b})`);
      continue;
    }
    switch (ptg) {
      case 0x01: {
        // PtgExp（共享/数组公式从格在外部解析，这里作为空占位）
        if (pos + 4 > len) return undefined;
        pos += 4;
        stack.push("");
        break;
      }
      case 0x12: {
        const a = pop();
        if (a === undefined) return undefined;
        stack.push("+" + a);
        break;
      }
      case 0x13: {
        const a = pop();
        if (a === undefined) return undefined;
        stack.push("-" + a);
        break;
      }
      case 0x14: {
        const a = pop();
        if (a === undefined) return undefined;
        stack.push(a + "%");
        break;
      }
      case 0x15: {
        const a = pop();
        if (a === undefined) return undefined;
        stack.push(`(${a})`);
        break;
      }
      case 0x16:
        // PtgMissArg
        stack.push("");
        break;
      case 0x17: {
        // PtgStr
        if (pos + 2 > len) return undefined;
        const cch = readU16(rgce, pos);
        pos += 2;
        if (pos + cch * 2 > len) return undefined;
        let text = "";
        for (let i = 0; i < cch; i++) text += String.fromCharCode(rgce[pos + i * 2] | (rgce[pos + i * 2 + 1] << 8));
        pos += cch * 2;
        stack.push('"' + text.replace(/"/g, '""') + '"');
        break;
      }
      case 0x18: {
        // PtgExtraLong：PtgList / PtgSxName
        if (pos >= len) return undefined;
        const eptg = rgce[pos++];
        if (eptg === 0x19) {
          if (pos + 12 > len) return undefined;
          pos += 12;
        } else if (eptg === 0x1d) {
          if (pos + 4 > len) return undefined;
          pos += 4;
        } else {
          return undefined;
        }
        stack.push("");
        break;
      }
      case 0x19: {
        // PtgAttr
        if (pos >= len) return undefined;
        const eptg = rgce[pos++];
        if (eptg === 0x04) {
          if (pos + 10 > len) return undefined;
          pos += 10;
        } else if (eptg === 0x10) {
          if (pos + 2 > len) return undefined;
          pos += 2;
          const top = pop();
          if (top === undefined) return undefined;
          stack.push(`SUM(${top})`);
        } else if (
          eptg === 0x01 ||
          eptg === 0x02 ||
          eptg === 0x08 ||
          eptg === 0x20 ||
          eptg === 0x21 ||
          eptg === 0x40 ||
          eptg === 0x41 ||
          eptg === 0x80
        ) {
          if (pos + 2 > len) return undefined;
          pos += 2;
        } else {
          return undefined;
        }
        break;
      }
      case 0x1c: {
        // PtgErr
        if (pos + 1 > len) return undefined;
        stack.push(xlsbErrorText(rgce[pos++]));
        break;
      }
      case 0x1d: {
        // PtgBool
        if (pos + 1 > len) return undefined;
        stack.push(rgce[pos++] ? "TRUE" : "FALSE");
        break;
      }
      case 0x1e: {
        // PtgInt
        if (pos + 2 > len) return undefined;
        stack.push(String(readU16(rgce, pos)));
        pos += 2;
        break;
      }
      case 0x1f: {
        // PtgNum
        if (pos + 8 > len) return undefined;
        stack.push(String(readF64(rgce, pos)));
        pos += 8;
        break;
      }
      case 0x20:
      case 0x40:
      case 0x60: {
        // PtgArray：数组常量（不支持内容解码，压入空占位）
        if (pos + 14 > len) return undefined;
        pos += 14;
        stack.push("");
        break;
      }
      case 0x21:
      case 0x41:
      case 0x61: {
        // PtgFunc：固定参数
        if (pos + 2 > len) return undefined;
        const iftab = readU16(rgce, pos);
        pos += 2;
        const fn = XLSB_FUNC_NAMES[iftab];
        const argc = XLSB_FUNC_ARGC[iftab];
        if (!fn || argc === undefined || argc >= 254) return undefined;
        if (!pushCall(fn, argc)) return undefined;
        break;
      }
      case 0x22:
      case 0x42:
      case 0x62: {
        // PtgFuncVar：argc(1) + iftab(2)
        if (pos + 3 > len) return undefined;
        const argc = rgce[pos];
        const iftab = readU16(rgce, pos + 1);
        pos += 3;
        const fn = XLSB_FUNC_NAMES[iftab];
        if (!fn) return undefined;
        if (!pushCall(fn, argc)) return undefined;
        break;
      }
      case 0x23:
      case 0x43:
      case 0x63: {
        // PtgName：1 基定义名称索引
        if (pos + 4 > len) return undefined;
        const iname = readU32(rgce, pos);
        pos += 4;
        stack.push(ctx.names[iname - 1] ?? "");
        break;
      }
      case 0x24:
      case 0x44:
      case 0x64: {
        // PtgRef
        if (pos + 6 > len) return undefined;
        stack.push(pushCellRef(readU32(rgce, pos), readU16(rgce, pos + 4)));
        pos += 6;
        break;
      }
      case 0x25:
      case 0x45:
      case 0x65: {
        // PtgArea
        if (pos + 12 > len) return undefined;
        const a = pushCellRef(readU32(rgce, pos), readU16(rgce, pos + 8));
        const b = pushCellRef(readU32(rgce, pos + 4), readU16(rgce, pos + 10));
        pos += 12;
        stack.push(`${a}:${b}`);
        break;
      }
      case 0x26:
      case 0x27:
      case 0x28:
      case 0x46:
      case 0x47:
      case 0x48:
      case 0x66:
      case 0x67:
      case 0x68: {
        // PtgMemArea / PtgMemErr / PtgMemNoMem：4 字节保留 + cce(2) + 子表达式
        if (pos + 4 > len) return undefined;
        pos += 4;
        const sub = decodeMemExpr(rgce, pos, ctx);
        if (!sub) return undefined;
        stack.push(sub.formula);
        pos = sub.next;
        break;
      }
      case 0x29:
      case 0x49:
      case 0x69: {
        // PtgMemFunc：直接跟 cce(2) + 子表达式
        const sub = decodeMemExpr(rgce, pos, ctx);
        if (!sub) return undefined;
        stack.push(sub.formula);
        pos = sub.next;
        break;
      }
      case 0x2a:
      case 0x4a:
      case 0x6a: {
        // PtgRefErr
        if (pos + 6 > len) return undefined;
        pos += 6;
        stack.push("#REF!");
        break;
      }
      case 0x2b:
      case 0x4b:
      case 0x6b: {
        // PtgAreaErr
        if (pos + 12 > len) return undefined;
        pos += 12;
        stack.push("#REF!");
        break;
      }
      case 0x2c:
      case 0x4c:
      case 0x6c: {
        // PtgRefN：相对偏移引用
        if (pos + 6 > len) return undefined;
        const r = resolveRefN(readU32(rgce, pos), readU16(rgce, pos + 4), ctx.anchor);
        pos += 6;
        stack.push(pushCellRef(r.row, r.colField));
        break;
      }
      case 0x2d:
      case 0x4d:
      case 0x6d: {
        // PtgAreaN
        if (pos + 12 > len) return undefined;
        const first = resolveRefN(readU32(rgce, pos), readU16(rgce, pos + 8), ctx.anchor);
        const second = resolveRefN(readU32(rgce, pos + 4), readU16(rgce, pos + 10), ctx.anchor);
        pos += 12;
        stack.push(`${pushCellRef(first.row, first.colField)}:${pushCellRef(second.row, second.colField)}`);
        break;
      }
      case 0x39:
      case 0x59:
      case 0x79: {
        // PtgNameX：外部工作簿名称
        if (pos + 6 > len) return undefined;
        pos += 6;
        stack.push("EXTERNAL_WB_NAME");
        break;
      }
      case 0x3a:
      case 0x5a:
      case 0x7a: {
        // PtgRef3d
        if (pos + 8 > len) return undefined;
        const name = ctx.externSheets[readU16(rgce, pos)];
        if (name === undefined) return undefined;
        const ref = pushCellRef(readU32(rgce, pos + 2), readU16(rgce, pos + 6));
        pos += 8;
        stack.push(`${name}!${ref}`);
        break;
      }
      case 0x3b:
      case 0x5b:
      case 0x7b: {
        // PtgArea3d
        if (pos + 14 > len) return undefined;
        const name = ctx.externSheets[readU16(rgce, pos)];
        if (name === undefined) return undefined;
        const a = pushCellRef(readU32(rgce, pos + 2), readU16(rgce, pos + 10));
        const b = pushCellRef(readU32(rgce, pos + 6), readU16(rgce, pos + 12));
        pos += 14;
        stack.push(`${name}!${a}:${b}`);
        break;
      }
      case 0x3c:
      case 0x5c:
      case 0x7c: {
        // PtgRefErr3d
        if (pos + 8 > len) return undefined;
        const name = ctx.externSheets[readU16(rgce, pos)];
        if (name === undefined) return undefined;
        pos += 8;
        stack.push(`${name}!#REF!`);
        break;
      }
      case 0x3d:
      case 0x5d:
      case 0x7d: {
        // PtgAreaErr3d
        if (pos + 14 > len) return undefined;
        const name = ctx.externSheets[readU16(rgce, pos)];
        if (name === undefined) return undefined;
        pos += 14;
        stack.push(`${name}!#REF!`);
        break;
      }
      default:
        return undefined;
    }
  }
  if (stack.length !== 1) return undefined;
  return stack[0];
}

function decodeMemExpr(rgce: Uint8Array, pos: number, ctx: XlsbFormulaCtx): { formula: string; next: number } | undefined {
  if (pos + 2 > rgce.length) return undefined;
  const cce = readU16(rgce, pos);
  const start = pos + 2;
  if (start + cce > rgce.length) return undefined;
  const formula = decodeXlsbFormula(rgce.subarray(start, start + cce), ctx);
  if (formula === undefined) return undefined;
  return { formula, next: start + cce };
}

/** PtgExp 共享/数组公式从格判定：rgce 为单个 PtgExp（5 字节起，首字节 0x01） */
export function sharedFormulaAnchorRow(rgce: Uint8Array): number | undefined {
  if (rgce.length >= 5 && rgce[0] === 0x01) return readU32(rgce, 1);
  return undefined;
}

/** BrtShrFmla / BrtArrFmla payload 的范围与令牌流 */
export interface SharedFormulaRecord {
  range: { r1: number; c1: number; r2: number; c2: number };
  rgce: Uint8Array;
}

export function parseSharedFormula(payload: Uint8Array, offset: number): SharedFormulaRecord | undefined {
  if (payload.length < offset + 4) return undefined;
  const r1 = readU32(payload, 0);
  const r2 = readU32(payload, 4);
  const c1 = readU32(payload, 8);
  const c2 = readU32(payload, 12);
  const cce = readU32(payload, offset);
  if (cce === 0 || payload.length < offset + 4 + cce) return undefined;
  const range = {
    r1: Math.min(r1, r2),
    r2: Math.max(r1, r2),
    c1: Math.min(c1, c2),
    c2: Math.max(c1, c2)
  };
  return { range, rgce: payload.subarray(offset + 4, offset + 4 + cce) };
}

/** 索引共享/数组公式覆盖范围：按列分桶并按首行排序二分，超宽范围放未索引列表 */
export class SharedFormulaIndex {
  private readonly byColumn = new Map<number, Array<{ firstRow: number; lastRow: number; index: number }>>();
  private readonly unindexed: Array<{ range: SharedFormulaRecord["range"]; index: number }> = [];

  constructor(ranges: SharedFormulaRecord["range"][]) {
    for (let index = 0; index < ranges.length; index++) {
      const range = ranges[index];
      if (range.c2 - range.c1 >= 64) {
        this.unindexed.push({ range, index });
        continue;
      }
      for (let col = range.c1; col <= range.c2; col++) {
        let list = this.byColumn.get(col);
        if (!list) {
          list = [];
          this.byColumn.set(col, list);
        }
        list.push({ firstRow: range.r1, lastRow: range.r2, index });
      }
    }
    for (const list of this.byColumn.values()) list.sort((a, b) => a.firstRow - b.firstRow);
  }

  find(row: number, col: number): number | undefined {
    const spans = this.byColumn.get(col);
    if (spans) {
      let lo = 0;
      let hi = spans.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (spans[mid].firstRow <= row) lo = mid + 1;
        else hi = mid;
      }
      const hit = lo > 0 ? spans[lo - 1] : undefined;
      if (hit && row <= hit.lastRow) return hit.index;
    }
    for (let i = this.unindexed.length - 1; i >= 0; i--) {
      const { range, index } = this.unindexed[i];
      if (row >= range.r1 && row <= range.r2 && col >= range.c1 && col <= range.c2) return index;
    }
    return undefined;
  }
}
