import type {
  SheetBorderSide,
  SheetBorders,
  SheetCfRule,
  SheetDataValidation,
  SheetDxfStyle,
  SheetFill,
  SheetImage,
  SheetMerge
} from "../model";

/** xls 辅助记录解析（XF / 条件格式 / 数据验证 / 批注 / Escher 图片） */

function readU16(b: Uint8Array, off: number): number {
  if (off < 0 || off + 1 >= b.length) return 0;
  return ((b[off] | (b[off + 1] << 8)) & 0xffff) >>> 0;
}

function readU32(b: Uint8Array, off: number): number {
  if (off < 0 || off + 3 >= b.length) return 0;
  return (b[off] | (b[off + 1] << 8) | (b[off + 2] << 16) | (b[off + 3] << 24)) >>> 0;
}

function readF64(b: Uint8Array, off: number): number {
  if (off + 8 > b.length) return NaN;
  return new DataView(b.buffer, b.byteOffset + off, 8).getFloat64(0, true);
}

function decodeLatin1(data: Uint8Array, start: number, end: number): string {
  let out = "";
  for (let i = start; i < end; i++) out += String.fromCharCode(data[i]);
  return out;
}

function decodeUtf16Le(data: Uint8Array, start: number, end: number): string {
  let out = "";
  for (let i = start; i + 1 < end; i += 2) out += String.fromCharCode(data[i] | (data[i + 1] << 8));
  return out;
}

export function xlsIcvColor(icv: number, palette: string[]): string | undefined {
  if (!icv) return undefined;
  if (icv === 0x40) return "#000000";
  if (icv === 0x41) return "#ffffff";
  if (icv >= 1 && icv < 64) {
    const hex = palette[icv];
    return hex ? "#" + hex : undefined;
  }
  return undefined;
}

/** MS-XLS BorderStyle 枚举（0..13）→ 模型边框样式名 */
export const XLS_BORDER_STYLES = [
  "none",
  "thin",
  "medium",
  "dashed",
  "dotted",
  "thick",
  "double",
  "hair",
  "mediumDashed",
  "dashDot",
  "mediumDashDot",
  "dashDotDot",
  "mediumDashDotDot",
  "slantDashDot"
];

/** MS-XLS FillPattern 枚举（0..18）→ OOXML patternType 名称（1=solid 单独处理） */
export const XLS_FILL_PATTERNS = [
  "none",
  "solid",
  "mediumGray",
  "darkGray",
  "lightGray",
  "darkHorizontal",
  "darkVertical",
  "darkDown",
  "darkUp",
  "darkGrid",
  "darkTrellis",
  "lightHorizontal",
  "lightVertical",
  "lightDown",
  "lightUp",
  "lightGrid",
  "lightTrellis",
  "gray125",
  "gray0625"
];

function borderSide(code: number, icv: number, palette: string[]): SheetBorderSide | undefined {
  const style = XLS_BORDER_STYLES[code];
  if (!style || style === "none") return undefined;
  const side: SheetBorderSide = { style };
  const color = xlsIcvColor(icv, palette);
  if (color) side.color = color;
  return side;
}

export function xlsFillFromPattern(
  fls: number,
  icvFore: number,
  icvBack: number,
  palette: string[]
): string | SheetFill | undefined {
  if (fls <= 0 || fls >= XLS_FILL_PATTERNS.length) return undefined;
  const pattern = XLS_FILL_PATTERNS[fls];
  if (pattern === "none") return undefined;
  if (pattern === "solid") return xlsIcvColor(icvFore, palette);
  return {
    kind: "pattern",
    pattern,
    fg: xlsIcvColor(icvFore, palette) ?? "#000000",
    bg: xlsIcvColor(icvBack, palette) ?? "#ffffff"
  };
}

export interface XlsXf {
  fontId: number;
  numFmtId: number;
  isStyle: boolean;
  parentIdx: number;
  applyNum: boolean;
  applyFont: boolean;
  applyAlc: boolean;
  applyBdr: boolean;
  applyPat: boolean;
  alignH?: "left" | "center" | "right" | "justify";
  alignV?: "top" | "middle" | "bottom";
  wrap?: boolean;
  rotation?: number;
  indent?: number;
  fill?: string | SheetFill;
  border?: SheetBorders;
}

export function parseXfRecord(data: Uint8Array, biff8: boolean, palette: string[]): XlsXf {
  const xf: XlsXf = {
    fontId: 0,
    numFmtId: 0,
    isStyle: false,
    parentIdx: 0,
    applyNum: false,
    applyFont: false,
    applyAlc: false,
    applyBdr: false,
    applyPat: false
  };
  if (data.length < 8) return xf;
  xf.fontId = readU16(data, 0);
  xf.numFmtId = readU16(data, 2);

  xf.isStyle = (data[4] & 0x04) !== 0;
  xf.parentIdx = ((data[4] | (data[5] << 8)) >>> 4) & 0x0fff;

  const al = data[6];
  const h = al & 0x07;
  if (h === 1) xf.alignH = "left";
  else if (h === 2 || h === 6) xf.alignH = "center";
  else if (h === 3) xf.alignH = "right";
  else if (h === 5 || h === 7) xf.alignH = "justify";
  xf.wrap = (al & 0x08) !== 0;
  const v = (al >> 4) & 0x07;
  if (v === 1 || v === 3 || v === 4) xf.alignV = "middle";
  else if (v === 2) xf.alignV = "bottom";
  else xf.alignV = "top";

  if (biff8) {
    const rot = data[7];
    if (rot > 0 && rot !== 255) xf.rotation = rot > 90 ? rot - 180 : rot;
  } else {
    // BIFF5 文本方向占低 2 位：1=竖排堆叠，2=逆时针 90°，3=顺时针 90°
    const orient = data[7] & 0x03;
    if (orient === 2) xf.rotation = -90;
    else if (orient === 3) xf.rotation = 90;
  }
  const ind = data[8] & 0x0f;
  if (ind > 0) xf.indent = ind;

  const attr = data[9];
  xf.applyNum = (attr & 0x04) !== 0;
  xf.applyFont = (attr & 0x08) !== 0;
  xf.applyAlc = (attr & 0x10) !== 0;
  xf.applyBdr = (attr & 0x20) !== 0;
  xf.applyPat = (attr & 0x40) !== 0;

  if (biff8 && data.length >= 20) {
    const dgLeft = data[10] & 0x0f;
    const dgRight = (data[10] >> 4) & 0x0f;
    const dgTop = data[11] & 0x0f;
    const dgBottom = (data[11] >> 4) & 0x0f;
    const w12 = readU16(data, 12);
    const icvLeft = w12 & 0x7f;
    const icvRight = (w12 >>> 7) & 0x7f;
    const w32 = readU32(data, 14);
    const icvTop = w32 & 0x7f;
    const icvBottom = (w32 >>> 7) & 0x7f;
    const fls = (w32 >>> 26) & 0x3f;
    const w18 = readU16(data, 18);
    const icvFore = w18 & 0x7f;
    const icvBack = (w18 >>> 7) & 0x7f;

    const border: SheetBorders = {};
    const l = borderSide(dgLeft, icvLeft, palette);
    if (l) border.left = l;
    const r = borderSide(dgRight, icvRight, palette);
    if (r) border.right = r;
    const t = borderSide(dgTop, icvTop, palette);
    if (t) border.top = t;
    const b = borderSide(dgBottom, icvBottom, palette);
    if (b) border.bottom = b;
    if (Object.keys(border).length > 0) xf.border = border;

    const fill = xlsFillFromPattern(fls, icvFore, icvBack, palette);
    if (fill !== undefined) xf.fill = fill;
  } else if (!biff8 && data.length >= 16) {
    // BIFF5 16 字节布局：边框线型在 10-11（与 BIFF8 相同的半字节打包），填充在 14-15
    const dgLeft = data[10] & 0x0f;
    const dgRight = (data[10] >> 4) & 0x0f;
    const dgTop = data[11] & 0x0f;
    const dgBottom = (data[11] >> 4) & 0x0f;
    const border: SheetBorders = {};
    const l = borderSide(dgLeft, 0x40, palette);
    if (l) border.left = l;
    const r = borderSide(dgRight, 0x40, palette);
    if (r) border.right = r;
    const t = borderSide(dgTop, 0x40, palette);
    if (t) border.top = t;
    const b = borderSide(dgBottom, 0x40, palette);
    if (b) border.bottom = b;
    if (Object.keys(border).length > 0) xf.border = border;

    const fillWord = readU16(data, 14);
    const fls = fillWord & 0x3f;
    const icvFore = (fillWord >>> 6) & 0x7f;
    const fill = xlsFillFromPattern(fls, icvFore, 0x41, palette);
    if (fill !== undefined) xf.fill = fill;
  }
  return xf;
}

const ERROR_TEXT: Record<number, string> = {
  0x00: "#NULL!",
  0x07: "#DIV/0!",
  0x0f: "#VALUE!",
  0x17: "#REF!",
  0x1d: "#NAME?",
  0x24: "#NUM!",
  0x2a: "#N/A"
};

function colName(col: number): string {
  let n = col + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function formatCellRef(rowWord: number, colWord: number): string {
  const row = rowWord & 0xffff;
  const col = colWord & 0x3fff;
  const rowRel = (colWord & 0x8000) !== 0;
  const colRel = (colWord & 0x4000) !== 0;
  return (colRel ? "" : "$") + colName(col) + (rowRel ? "" : "$") + (row + 1);
}

export interface RpnDecodeOptions {
  /** 外部表索引 ixti → 工作表名（跨表引用 ptgRef3d / ptgArea3d 用） */
  sheetNameOf?: (ixti: number) => string | undefined;
  /** BIFF5/7：字符串按单字节编码解码（缺省按 BIFF8 标志位） */
  biff5?: boolean;
  decodeByteString?: (bytes: Uint8Array) => string;
}

export interface RpnDecodeResult {
  /** 解码得到的 A1 公式字符串（无前导 =）；遇到未支持令牌时缺省 */
  formula?: string;
  /** ptgExp：共享公式从格指向主表主格（0 基行列） */
  shared?: { row: number; col: number };
}

interface RpnFuncDef {
  name: string;
  /** 固定参数个数；null 表示可变参数（仅 ptgFuncVar 允许） */
  fixed: number | null;
}

/** BIFF 函数索引表（iftab）→ 名称；仅收录高置信度常用项，未收录返回 undefined 走缓存兜底 */
const RPN_FUNCS: Record<number, RpnFuncDef> = {
  0: { name: "COUNT", fixed: null },
  1: { name: "IF", fixed: null },
  2: { name: "ISNA", fixed: 1 },
  3: { name: "ISERROR", fixed: 1 },
  4: { name: "SUM", fixed: null },
  5: { name: "AVERAGE", fixed: null },
  6: { name: "MIN", fixed: null },
  7: { name: "MAX", fixed: null },
  8: { name: "ROW", fixed: null },
  9: { name: "COLUMN", fixed: null },
  10: { name: "NA", fixed: 0 },
  15: { name: "SIN", fixed: 1 },
  16: { name: "COS", fixed: 1 },
  17: { name: "TAN", fixed: 1 },
  18: { name: "ATAN", fixed: 1 },
  19: { name: "PI", fixed: 0 },
  20: { name: "SQRT", fixed: 1 },
  21: { name: "EXP", fixed: 1 },
  22: { name: "LN", fixed: 1 },
  23: { name: "LOG10", fixed: 1 },
  24: { name: "ABS", fixed: 1 },
  25: { name: "INT", fixed: 1 },
  26: { name: "SIGN", fixed: 1 },
  27: { name: "ROUND", fixed: 2 },
  28: { name: "LOOKUP", fixed: null },
  29: { name: "INDEX", fixed: null },
  30: { name: "REPT", fixed: 2 },
  31: { name: "MID", fixed: 3 },
  32: { name: "LEN", fixed: 1 },
  33: { name: "VALUE", fixed: 1 },
  34: { name: "TRUE", fixed: 0 },
  35: { name: "FALSE", fixed: 0 },
  36: { name: "AND", fixed: null },
  37: { name: "OR", fixed: null },
  38: { name: "NOT", fixed: 1 },
  39: { name: "MOD", fixed: 2 },
  63: { name: "RAND", fixed: 0 },
  64: { name: "MATCH", fixed: null },
  65: { name: "DATE", fixed: 3 },
  66: { name: "TIME", fixed: 3 },
  67: { name: "DAY", fixed: 1 },
  68: { name: "MONTH", fixed: 1 },
  69: { name: "YEAR", fixed: 1 },
  70: { name: "WEEKDAY", fixed: null },
  71: { name: "HOUR", fixed: 1 },
  72: { name: "MINUTE", fixed: 1 },
  73: { name: "SECOND", fixed: 1 },
  74: { name: "NOW", fixed: 0 },
  75: { name: "AREAS", fixed: 1 },
  76: { name: "ROWS", fixed: 1 },
  77: { name: "COLUMNS", fixed: 1 },
  78: { name: "OFFSET", fixed: null },
  79: { name: "SEARCH", fixed: null },
  80: { name: "TRANSPOSE", fixed: 1 },
  81: { name: "TYPE", fixed: 1 },
  82: { name: "ATAN2", fixed: 2 },
  83: { name: "ASIN", fixed: 1 },
  84: { name: "ACOS", fixed: 1 },
  85: { name: "CHOOSE", fixed: null },
  86: { name: "HLOOKUP", fixed: null },
  87: { name: "VLOOKUP", fixed: null },
  109: { name: "LOG", fixed: null },
  111: { name: "CHAR", fixed: 1 },
  112: { name: "LOWER", fixed: 1 },
  113: { name: "UPPER", fixed: 1 },
  114: { name: "PROPER", fixed: 1 },
  115: { name: "LEFT", fixed: null },
  116: { name: "RIGHT", fixed: null },
  117: { name: "EXACT", fixed: 2 },
  118: { name: "TRIM", fixed: 1 },
  119: { name: "REPLACE", fixed: null },
  120: { name: "SUBSTITUTE", fixed: null },
  121: { name: "CODE", fixed: 1 },
  124: { name: "FIND", fixed: null },
  126: { name: "ISERR", fixed: 1 },
  127: { name: "ISTEXT", fixed: 1 },
  128: { name: "ISNUMBER", fixed: 1 },
  129: { name: "ISBLANK", fixed: 1 },
  169: { name: "COUNTA", fixed: null },
  183: { name: "PRODUCT", fixed: null },
  197: { name: "TRUNC", fixed: null },
  198: { name: "ISLOGICAL", fixed: 1 },
  212: { name: "ROUNDUP", fixed: 2 },
  213: { name: "ROUNDDOWN", fixed: 2 },
  216: { name: "RANK", fixed: null },
  221: { name: "TODAY", fixed: 0 },
  227: { name: "MEDIAN", fixed: null },
  228: { name: "SUMPRODUCT", fixed: null },
  323: { name: "LARGE", fixed: 2 },
  324: { name: "SMALL", fixed: 2 },
  336: { name: "CONCATENATE", fixed: null },
  337: { name: "POWER", fixed: 2 },
  342: { name: "RADIANS", fixed: 1 },
  343: { name: "DEGREES", fixed: 1 },
  344: { name: "SUBTOTAL", fixed: null },
  345: { name: "SUMIF", fixed: null },
  346: { name: "COUNTIF", fixed: null },
  347: { name: "COUNTBLANK", fixed: 1 }
};

function quoteSheetName(name: string): string {
  return /^[A-Za-z_][A-Za-z0-9_.]*$/.test(name) ? `${name}!` : `'${name.replace(/'/g, "''")}'!`;
}

/**
 * 解码 BIFF rgce（ptg* RPN 令牌数组）为 A1 公式字符串（BIFF5/8 共用令牌布局）。
 * 支持常量/引用/区域/跨表引用/运算符/函数调用（iftab 表内高置信度常用函数）；
 * ptgExp 返回共享公式主格坐标；ptgAttr 的求和简写（tAttrSum）可直接折叠；
 * 遇到未支持令牌（数组常量、名称、控制流属性等）返回空结果，由调用方回退缓存值。
 */
export function decodeRpn(tokens: Uint8Array, opts: RpnDecodeOptions = {}): RpnDecodeResult {
  const stack: string[] = [];
  let pos = 0;
  const len = tokens.length;
  const pop = (): string | undefined => stack.pop();
  const bin = (op: string): boolean => {
    const b = pop();
    const a = pop();
    if (a === undefined || b === undefined) return false;
    stack.push(`(${a}${op}${b})`);
    return true;
  };
  const pushCall = (name: string, argc: number): boolean => {
    if (argc < 0 || stack.length < argc) return false;
    const args = argc === 0 ? [] : stack.splice(stack.length - argc, argc);
    stack.push(`${name}(${args.join(",")})`);
    return true;
  };
  const decodeStr = (): string | undefined => {
    if (pos >= len) return undefined;
    const cch = tokens[pos++];
    if (opts.biff5) {
      if (pos + cch > len) return undefined;
      const bytes = tokens.subarray(pos, pos + cch);
      pos += cch;
      const decoded = opts.decodeByteString ? opts.decodeByteString(bytes) : decodeLatin1(bytes, 0, bytes.length);
      return '"' + decoded.replace(/"/g, '""') + '"';
    }
    if (pos >= len) return undefined;
    const flags = tokens[pos++];
    let text: string;
    if (flags & 0x01) {
      if (pos + cch * 2 > len) return undefined;
      text = decodeUtf16Le(tokens, pos, pos + cch * 2);
      pos += cch * 2;
    } else {
      if (pos + cch > len) return undefined;
      text = decodeLatin1(tokens, pos, pos + cch);
      pos += cch;
    }
    return '"' + text.replace(/"/g, '""') + '"';
  };

  while (pos < len) {
    let ptg = tokens[pos++];
    // 带类 ptg（R/V/A 类）：0x20..0x7f 中低 5 位为基操作码，映射回 0x20 + 低 5 位
    if (ptg > 0x1f) ptg = (ptg & 0x1f) | 0x20;
    switch (ptg) {
      case 0x01: {
        // ptgExp：共享公式从格，数据为主格 rw + col
        if (pos + 4 > len) return {};
        const row = readU16(tokens, pos);
        const col = readU16(tokens, pos + 2) & 0x3fff;
        return { shared: { row, col } };
      }
      case 0x1e: {
        // ptgInt
        if (pos + 2 > len) return {};
        stack.push(String(readU16(tokens, pos)));
        pos += 2;
        break;
      }
      case 0x1f: {
        // ptgNum
        if (pos + 8 > len) return {};
        stack.push(String(readF64(tokens, pos)));
        pos += 8;
        break;
      }
      case 0x17: {
        // ptgStr
        const s = decodeStr();
        if (s === undefined) return {};
        stack.push(s);
        break;
      }
      case 0x16:
        // ptgMissArg：空参数（IF(a,,b)）
        stack.push("");
        break;
      case 0x1d: {
        // ptgBool
        if (pos >= len) return {};
        stack.push(tokens[pos++] ? "TRUE" : "FALSE");
        break;
      }
      case 0x1c: {
        // ptgErr
        if (pos >= len) return {};
        stack.push(ERROR_TEXT[tokens[pos++]] ?? "#VALUE!");
        break;
      }
      case 0x15:
        // ptgParen
        break;
      case 0x19: {
        // ptgAttr：2 字节 grbit + 2 字节数据
        if (pos + 4 > len) return {};
        const grbit = readU16(tokens, pos);
        pos += 4;
        if (grbit & 0x10) {
          // tAttrSum：栈顶单参数 SUM 简写
          if (!pushCall("SUM", 1)) return {};
        } else if (grbit & 0x04) {
          // tAttrChoose：分支表（不支持）
          return {};
        } else if (grbit & 0xc0) {
          // tAttrSpace / tAttrSpaceSemi：空格元数据（不支持）
          return {};
        } else if (grbit & 0x0a) {
          // tAttrIf / tAttrSkip：控制流（需要跳转无法线性解码）
          return {};
        }
        break;
      }
      case 0x21: {
        // ptgFunc：固定参数个数的函数
        if (pos + 2 > len) return {};
        const iftab = readU16(tokens, pos);
        pos += 2;
        const fn = RPN_FUNCS[iftab];
        if (!fn || fn.fixed === null) return {};
        if (!pushCall(fn.name, fn.fixed)) return {};
        break;
      }
      case 0x22: {
        // ptgFuncVar：cparams(2) + iftab(2)
        if (pos + 4 > len) return {};
        const cparams = readU16(tokens, pos);
        const iftab = readU16(tokens, pos + 2);
        pos += 4;
        const fn = RPN_FUNCS[iftab];
        if (!fn) return {};
        const argc = cparams & 0x7fff;
        if (argc > 255) return {};
        if (!pushCall(fn.name, argc)) return {};
        break;
      }
      case 0x12: {
        const a = pop();
        if (a === undefined) return {};
        stack.push("+" + a);
        break;
      }
      case 0x13: {
        const a = pop();
        if (a === undefined) return {};
        stack.push("-" + a);
        break;
      }
      case 0x14: {
        const a = pop();
        if (a === undefined) return {};
        stack.push(a + "%");
        break;
      }
      case 0x03:
        if (!bin("+")) return {};
        break;
      case 0x04:
        if (!bin("-")) return {};
        break;
      case 0x05:
        if (!bin("*")) return {};
        break;
      case 0x06:
        if (!bin("/")) return {};
        break;
      case 0x07:
        if (!bin("^")) return {};
        break;
      case 0x08:
        if (!bin("&")) return {};
        break;
      case 0x09:
        if (!bin("<")) return {};
        break;
      case 0x0a:
        if (!bin("<=")) return {};
        break;
      case 0x0b:
        if (!bin("=")) return {};
        break;
      case 0x0c:
        if (!bin(">=")) return {};
        break;
      case 0x0d:
        if (!bin(">")) return {};
        break;
      case 0x0e:
        if (!bin("<>")) return {};
        break;
      case 0x11:
        if (!bin(":")) return {};
        break;
      case 0x24: // ptgRef
      case 0x2c: {
        // ptgRefN
        if (pos + 4 > len) return {};
        stack.push(formatCellRef(readU16(tokens, pos), readU16(tokens, pos + 2)));
        pos += 4;
        break;
      }
      case 0x25: // ptgArea
      case 0x2d: {
        // ptgAreaN
        if (pos + 8 > len) return {};
        const a = formatCellRef(readU16(tokens, pos), readU16(tokens, pos + 4));
        const b = formatCellRef(readU16(tokens, pos + 2), readU16(tokens, pos + 6));
        stack.push(a === b ? a : `${a}:${b}`);
        pos += 8;
        break;
      }
      case 0x3a: {
        // ptgRef3d：ixti(2) + Ref(4)
        if (pos + 6 > len) return {};
        const ixti = readU16(tokens, pos);
        const ref = formatCellRef(readU16(tokens, pos + 2), readU16(tokens, pos + 4));
        pos += 6;
        const sheetName = opts.sheetNameOf?.(ixti);
        if (!sheetName) return {};
        stack.push(quoteSheetName(sheetName) + ref);
        break;
      }
      case 0x3b: {
        // ptgArea3d：ixti(2) + Area(8)
        if (pos + 10 > len) return {};
        const ixti = readU16(tokens, pos);
        const a = formatCellRef(readU16(tokens, pos + 2), readU16(tokens, pos + 6));
        const b = formatCellRef(readU16(tokens, pos + 4), readU16(tokens, pos + 8));
        pos += 10;
        const sheetName = opts.sheetNameOf?.(ixti);
        if (!sheetName) return {};
        stack.push(quoteSheetName(sheetName) + (a === b ? a : `${a}:${b}`));
        break;
      }
      case 0x2a:
        if (pos + 4 > len) return {};
        pos += 4;
        stack.push("#REF!");
        break;
      case 0x2b:
        if (pos + 8 > len) return {};
        pos += 8;
        stack.push("#REF!");
        break;
      case 0x3c:
        if (pos + 6 > len) return {};
        pos += 6;
        stack.push("#REF!");
        break;
      case 0x3d:
        if (pos + 10 > len) return {};
        pos += 10;
        stack.push("#REF!");
        break;
      default:
        return {};
    }
  }
  if (stack.length !== 1) return {};
  return { formula: stack[0] };
}

/** 将 BIFF rgce 令牌数组转为 A1 公式字符串（不支持时返回 undefined；兼容旧调用） */
export function rpnToFormula(tokens: Uint8Array, opts: RpnDecodeOptions = {}): string | undefined {
  return decodeRpn(tokens, opts).formula;
}

/** CellRangeAddressList：cnt(2) + 每个 8 字节（rowFirst, rowLast, colFirst, colLast） */
export function parseRangeList(data: Uint8Array, off: number): SheetMerge[] {
  if (off + 2 > data.length) return [];
  const cnt = readU16(data, off);
  const out: SheetMerge[] = [];
  for (let i = 0; i < cnt; i++) {
    const p = off + 2 + i * 8;
    if (p + 8 > data.length) break;
    const rf = readU16(data, p);
    const rl = readU16(data, p + 2);
    const cf = readU16(data, p + 4);
    const cl = readU16(data, p + 6);
    out.push({
      r1: Math.min(rf, rl),
      r2: Math.max(rf, rl),
      c1: Math.min(cf, cl),
      c2: Math.max(cf, cl)
    });
  }
  return out;
}

export interface CfHeaderInfo {
  ranges: SheetMerge[];
  numRules: number;
}

/** CONDFMT / CFHeader(0x01B0) */
export function parseCfHeader(data: Uint8Array): CfHeaderInfo | null {
  if (data.length < 14) return null;
  const numRules = readU16(data, 0);
  const ranges = parseRangeList(data, 12);
  return { ranges, numRules };
}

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

export interface CfRuleParsed {
  rule: Omit<SheetCfRule, "priority">;
  dxf?: SheetDxfStyle;
}

/** CF(0x01B1) 规则记录（cellIs / expression） */
export function parseCfRule(data: Uint8Array, palette: string[], rpnOpts: RpnDecodeOptions = {}): CfRuleParsed | null {
  if (data.length < 12) return null;
  const condType = data[0];
  if (condType !== 1 && condType !== 2) return null;
  const op = data[1];
  const f1Len = readU16(data, 2);
  const f2Len = readU16(data, 4);
  const fmtOpts = readU32(data, 6);
  let pos = 12;

  const dxf: SheetDxfStyle = {};
  let hasDxf = false;

  if (fmtOpts & 0x04000000) {
    // FontFormatting 块（118 字节）
    if (pos + 118 > data.length) return null;
    const raw = data.subarray(pos, pos + 118);
    pos += 118;
    const fontOpt = raw[68];
    const weight = readU16(raw, 72);
    const underlineType = raw[76];
    const icv = readU16(raw, 80);
    if (fontOpt & 0x02) {
      dxf.italic = true;
      hasDxf = true;
    }
    if (fontOpt & 0x80) {
      dxf.strike = true;
      hasDxf = true;
    }
    if (weight >= 0x2bc) {
      dxf.bold = true;
      hasDxf = true;
    }
    if (underlineType !== 0) {
      dxf.underline = true;
      hasDxf = true;
    }
    const color = xlsIcvColor(icv, palette);
    if (color) {
      dxf.fontColor = color;
      hasDxf = true;
    }
  }
  if (fmtOpts & 0x10000000) {
    // BorderFormatting 块（8 字节）
    if (pos + 8 > data.length) return null;
    const s1 = readU32(data, pos);
    const s2 = readU32(data, pos + 4);
    pos += 8;
    const border: SheetBorders = {};
    const l = borderSide(s1 & 0x0f, (s1 >>> 16) & 0x7f, palette);
    if (l) border.left = l;
    const r = borderSide((s1 >>> 4) & 0x0f, (s1 >>> 23) & 0x7f, palette);
    if (r) border.right = r;
    const t = borderSide((s1 >>> 8) & 0x0f, s2 & 0x7f, palette);
    if (t) border.top = t;
    const b = borderSide((s1 >>> 12) & 0x0f, (s2 >>> 7) & 0x7f, palette);
    if (b) border.bottom = b;
    if (Object.keys(border).length > 0) {
      dxf.border = border;
      hasDxf = true;
    }
  }
  if (fmtOpts & 0x20000000) {
    // PatternFormatting 块（4 字节）
    if (pos + 4 > data.length) return null;
    const patStyle = readU16(data, pos);
    const patColors = readU16(data, pos + 2);
    pos += 4;
    const style = (patStyle & 0xfc00) >>> 10;
    const fgIdx = patColors & 0x7f;
    const fg = xlsIcvColor(fgIdx, palette);
    const patName = XLS_FILL_PATTERNS[style];
    if (fg && patName && patName !== "none") {
      dxf.fill = fg;
      hasDxf = true;
    }
  }

  let formula1: string | undefined;
  if (f1Len > 0) {
    if (pos + f1Len > data.length) return null;
    formula1 = rpnToFormula(data.subarray(pos, pos + f1Len), rpnOpts);
    pos += f1Len;
  }
  let formula2: string | undefined;
  if (f2Len > 0) {
    if (pos + f2Len > data.length) return null;
    formula2 = rpnToFormula(data.subarray(pos, pos + f2Len), rpnOpts);
    pos += f2Len;
  }

  const rule: Omit<SheetCfRule, "priority"> = {
    type: condType === 1 ? "cellIs" : "expression"
  };
  if (condType === 1) rule.operator = CF_OPERATORS[op] ?? "equal";
  const formulas: string[] = [];
  if (formula1 !== undefined) formulas.push(formula1);
  if (formula2 !== undefined) formulas.push(formula2);
  if (formulas.length > 0) rule.formulas = formulas;
  return { rule, dxf: hasDxf ? dxf : undefined };
}

function readUnicodeStringAt(data: Uint8Array, off: number): { text: string; next: number } {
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
    cRun = readU16(data, p);
    p += 2;
  }
  if (ext) {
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
  p += cRun * 4 + cbExt;
  return { text, next: Math.min(p, data.length) };
}

const DV_TYPES: SheetDataValidation["type"][] = ["none", "whole", "decimal", "list", "date", "time", "textLength", "custom"];

/** DV(0x01BE) 数据验证记录 */
export function parseDvRecord(data: Uint8Array, rpnOpts: RpnDecodeOptions = {}): SheetDataValidation | null {
  if (data.length < 4) return null;
  const options = readU32(data, 0);
  let pos = 4;
  const s1 = readUnicodeStringAt(data, pos);
  pos = s1.next;
  const s2 = readUnicodeStringAt(data, pos);
  pos = s2.next;
  const s3 = readUnicodeStringAt(data, pos);
  pos = s3.next;
  const s4 = readUnicodeStringAt(data, pos);
  pos = s4.next;
  let formula1: string | undefined;
  if (pos + 4 <= data.length) {
    const len1 = readU16(data, pos);
    pos += 4; // len1 + notUsed1
    if (len1 > 0 && pos + len1 <= data.length) {
      formula1 = rpnToFormula(data.subarray(pos, pos + len1), rpnOpts);
      pos += len1;
    }
  }
  let formula2: string | undefined;
  if (pos + 4 <= data.length) {
    const len2 = readU16(data, pos);
    pos += 4; // len2 + notUsed2
    if (len2 > 0 && pos + len2 <= data.length) {
      formula2 = rpnToFormula(data.subarray(pos, pos + len2), rpnOpts);
      pos += len2;
    }
  }
  const ranges = parseRangeList(data, pos);
  if (ranges.length === 0) return null;

  const typeCode = options & 0x0f;
  const type = DV_TYPES[typeCode] ?? "none";
  const opCode = (options >>> 20) & 0x07;
  const explicitList = (options & 0x80) !== 0;
  const allowBlank = (options & 0x100) !== 0;
  const suppressDropdown = (options & 0x200) !== 0;
  const showPrompt = (options & 0x00040000) !== 0;

  const clean = (s: string): string | undefined => {
    if (!s || s === "\0") return undefined;
    return s;
  };
  const promptTitle = clean(s1.text);
  const errorTitle = clean(s2.text);
  const promptText = clean(s3.text);
  const errorText = clean(s4.text);

  const dv: SheetDataValidation = { ranges, type };
  if (type === "whole" || type === "decimal" || type === "date" || type === "time" || type === "textLength") {
    dv.operator = CF_OPERATORS[opCode] ?? "between";
  }
  if (type === "list") {
    if (explicitList && formula1) {
      let body = formula1;
      if (body.startsWith('"') && body.endsWith('"')) body = body.slice(1, -1).replace(/""/g, '"');
      dv.listItems = body.split(",").map(s => s.trim());
    } else if (formula1) {
      dv.listRef = formula1;
    }
  }
  if (formula1) dv.formula1 = formula1;
  if (formula2) dv.formula2 = formula2;
  if (allowBlank) dv.allowBlank = true;
  if (suppressDropdown) dv.showDropDown = true;
  if (promptTitle) dv.promptTitle = promptTitle;
  if (promptText) dv.prompt = promptText;
  const err = errorText ?? errorTitle;
  if (err) dv.error = err;
  if (showPrompt) dv.showInputMessage = true;
  return dv;
}

/** NOTE(0x001C) 批注记录 */
export interface XlsNote {
  row: number;
  col: number;
  shapeId: number;
  author: string;
}

export function parseNoteRecord(data: Uint8Array, biff8: boolean, codepage: number): XlsNote | null {
  if (data.length < 8) return null;
  const row = readU16(data, 0);
  const col = readU16(data, 2);
  const shapeId = readU16(data, 6);
  let author = "";
  if (data.length >= 11) {
    if (biff8) {
      const cch = readU16(data, 8);
      const high = (data[10] & 0x01) !== 0;
      const start = 11;
      if (high) author = decodeUtf16Le(data, start, Math.min(data.length, start + cch * 2));
      else author = decodeLatin1(data, start, Math.min(data.length, start + cch));
    } else {
      const cch = data[8];
      const bytes = data.subarray(9, Math.min(data.length, 9 + cch));
      try {
        author = new TextDecoder(CODEPAGE_CACHE[codepage] ?? "windows-1252").decode(bytes);
      } catch {
        author = decodeLatin1(bytes, 0, bytes.length);
      }
    }
  }
  return { row, col, shapeId, author };
}

const CODEPAGE_CACHE: Record<number, string> = {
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

/** OBJ(0x005D) 记录：取首个子记录 ftCmo（对象类型与对象 ID） */
export interface XlsObj {
  objectType: number;
  objectId: number;
}

export function parseObjRecord(data: Uint8Array): XlsObj | null {
  let off = 0;
  while (off + 4 <= data.length) {
    const sid = readU16(data, off);
    const size = readU16(data, off + 2);
    const body = off + 4;
    if (sid === 0x0015 && body + 4 <= data.length) {
      return { objectType: readU16(data, body), objectId: readU16(data, body + 2) };
    }
    if (sid === 0x0000) break;
    off = body + size;
  }
  return null;
}

/** TXO(0x01B6) 文本对象：正文位于随后的 CONTINUE 记录中（每块首字节为压缩标志；BIFF5 为单字节编码） */
export function parseTxoText(
  data: Uint8Array,
  continues: Uint8Array[],
  opts: { biff8?: boolean; decodeByteString?: (bytes: Uint8Array) => string } = {}
): string {
  if (data.length < 18) return "";
  const textLength = readU16(data, 10);
  if (textLength <= 0) return "";
  let pos = data.length;
  if (data.length > 18) {
    // 文本对象带链接公式时，公式占用 TXO 记录内剩余字节
    const formulaSize = readU16(data, 18);
    const end = 18 + 2 + 4 + formulaSize;
    if (end <= data.length) {
      pos = Math.min(data.length, end + 1);
    }
  }
  if (opts.biff8 === false) {
    // BIFF5：正文为本记录尾部（无 CONTINUE 压缩标志字节）单字节编码
    const chunks: Uint8Array[] = [];
    if (pos < data.length) chunks.push(data.subarray(pos));
    for (const c of continues) if (c.length > 0) chunks.push(c);
    const out: string[] = [];
    let remaining = textLength;
    for (const chunk of chunks) {
      if (remaining <= 0) break;
      const can = Math.min(remaining, chunk.length);
      const part = chunk.subarray(0, can);
      out.push(opts.decodeByteString ? opts.decodeByteString(part) : decodeLatin1(part, 0, can));
      remaining -= can;
    }
    return out.join("");
  }
  const chunks: Uint8Array[] = [];
  if (pos < data.length) chunks.push(data.subarray(pos));
  for (const c of continues) if (c.length > 0) chunks.push(c);
  let remaining = textLength;
  let out = "";
  for (let ci = 0; ci < chunks.length && remaining > 0; ci++) {
    const chunk = chunks[ci];
    if (chunk.length === 0) continue;
    const flag = chunk[0];
    const high = (flag & 0x01) !== 0;
    let p = 1;
    if (high) {
      const can = Math.min(remaining, Math.floor((chunk.length - p) / 2));
      if (can <= 0) continue;
      out += decodeUtf16Le(chunk, p, p + can * 2);
      remaining -= can;
    } else {
      const can = Math.min(remaining, chunk.length - p);
      out += decodeLatin1(chunk, p, p + can);
      remaining -= can;
    }
  }
  return out;
}

interface EscherRec {
  ver: number;
  instance: number;
  type: number;
  data: Uint8Array;
}

function readEscherRecs(buf: Uint8Array, start: number, end: number): EscherRec[] {
  const out: EscherRec[] = [];
  let pos = start;
  while (pos + 8 <= end) {
    const opt = readU16(buf, pos);
    const ver = opt & 0x0f;
    const instance = (opt >>> 4) & 0x0fff;
    const type = readU16(buf, pos + 2);
    const len = readU32(buf, pos + 4);
    const dataStart = pos + 8;
    const dataEnd = Math.min(end, dataStart + len);
    if (dataEnd < dataStart) break;
    out.push({ ver, instance, type, data: buf.subarray(dataStart, dataEnd) });
    pos = dataEnd;
    if (len > end) break;
  }
  return out;
}

export interface XlsBlip {
  data: Uint8Array;
  mime: string;
}

function findSignature(data: Uint8Array, sig: number[]): number {
  outer: for (let i = 0; i + sig.length <= data.length; i++) {
    for (let k = 0; k < sig.length; k++) {
      if (data[i + k] !== sig[k]) continue outer;
    }
    return i;
  }
  return -1;
}

/** 在 BLIP 记录体中定位 EMF 文件起点（" EMF" 签名回退 40 字节），长度优先取 EMF HEADER 的 nBytes 并做边界 clamp */
function extractEmfBlip(body: Uint8Array): XlsBlip | undefined {
  let hit = -1;
  let fallback = -1;
  let from = 0;
  while (from < body.length) {
    const p = findSignature(body.subarray(from), [0x20, 0x45, 0x4d, 0x46]);
    if (p < 0) break;
    const abs = from + p;
    const start = abs >= 40 ? abs - 40 : 0;
    if (start > 0 || abs === 40) {
      // 校验 EMF 头 iType=1（EMR_HEADER：前 4 字节 01 00 00 00）
      if (readU32(body, start) === 1) {
        hit = start;
        break;
      }
      if (fallback < 0) fallback = start;
    }
    from = abs + 1;
  }
  const start = hit >= 0 ? hit : fallback;
  if (start < 0) return undefined;
  // 长度：EMF HEADER 的 nBytes 位于起始偏移 48 的 u32；为 0 或越界时截到记录体尾
  let end = body.length;
  if (start + 52 <= body.length) {
    const nBytes = readU32(body, start + 48);
    if (nBytes > 0 && start + nBytes <= body.length) end = start + nBytes;
  }
  if (end <= start) return undefined;
  return { data: body.slice(start, end), mime: "image/x-emf" };
}

/** 在 BLIP 记录体中定位 WMF 文件起点：优先 placeable 魔数，其次标准文件头；截到记录体尾 */
function extractWmfBlip(body: Uint8Array): XlsBlip | undefined {
  const sigs: number[][] = [
    [0xd7, 0xcd, 0xc6, 0x9a], // placeable WMF 魔数
    [0x01, 0x00, 0x09, 0x00, 0x00, 0x03], // 标准头：内存 + 头长 9 + 版本 0x0300
    [0x02, 0x00, 0x09, 0x00, 0x00, 0x03], // 标准头：磁盘 + 头长 9 + 版本 0x0300
    [0x01, 0x00, 0x09, 0x00, 0x00, 0x01],
    [0x02, 0x00, 0x09, 0x00, 0x00, 0x01],
    [0x01, 0x00, 0x09, 0x00],
    [0x02, 0x00, 0x09, 0x00]
  ];
  let start = -1;
  for (const sig of sigs) {
    start = findSignature(body, sig);
    if (start >= 0) break;
  }
  if (start < 0) return undefined;
  return { data: body.slice(start), mime: "image/x-wmf" };
}

/**
 * PICT BLIP：按 MS-ODRAW OfficeArtBlipPICT 布局跳过 BLIP 的 UID 与 tag（0xFF）字段，余下即 PICT 数据。
 * 单 UID 布局为 16 字节 UID + 1 字节 tag；带第二 UID（16 字节）时为 32 字节 UID + 1 字节 tag。
 * 两处均未命中（损坏或非标准）时返回 undefined，由调用方保留槽位并跳过。
 */
function extractPictBlip(body: Uint8Array): XlsBlip | undefined {
  let start = -1;
  if (body.length > 17 && body[16] === 0xff) start = 17;
  else if (body.length > 33 && body[32] === 0xff) start = 33;
  if (start < 0 || start >= body.length) return undefined;
  return { data: body.slice(start), mime: "image/x-pict" };
}

/** TIFF BLIP：扫描 II*\0 或 MM\0* 魔数，截到记录体尾 */
function extractTiffBlip(body: Uint8Array): XlsBlip | undefined {
  let start = findSignature(body, [0x49, 0x49, 0x2a, 0x00]);
  if (start < 0) start = findSignature(body, [0x4d, 0x4d, 0x00, 0x2a]);
  if (start < 0) return undefined;
  return { data: body.slice(start), mime: "image/tiff" };
}

/**
 * DIB BLIP：定位 BITMAPINFOHEADER（biSize=40，即 28 00 00 00），补 14 字节 BMP 文件头包装成完整 BMP。
 * 选用 image/bmp（完整 BMP 文件）而非 image/x-dib，便于浏览器 <img> 与 core decodeBmp 直接解码。
 */
function extractDibBlip(body: Uint8Array): XlsBlip | undefined {
  // 标准 BLIP 布局：16 字节 UID + 1 字节 tag（0xFF）后紧跟 DIB 头；未命中再按魔数扫描
  let start = -1;
  if (body.length >= 17 + 40 && readU32(body, 17) === 40) start = 17;
  if (start < 0) start = findSignature(body, [0x28, 0x00, 0x00, 0x00]);
  if (start < 0 || start + 40 > body.length) return undefined;
  const biSize = readU32(body, start);
  if (biSize < 40 || start + biSize > body.length) return undefined;
  const bitCount = readU16(body, start + 14);
  const clrUsed = readU32(body, start + 32);
  const paletteBytes = bitCount <= 8 ? (clrUsed || 1 << bitCount) * 4 : clrUsed * 4;
  const dib = body.slice(start);
  let offBits = 14 + biSize + paletteBytes;
  if (offBits > 14 + dib.length) offBits = 14 + biSize;
  const out = new Uint8Array(14 + dib.length);
  const dv = new DataView(out.buffer);
  out[0] = 0x42; // 'B'
  out[1] = 0x4d; // 'M'
  dv.setUint32(2, out.length, true); // bfSize
  dv.setUint16(6, 0, true); // bfReserved1
  dv.setUint16(8, 0, true); // bfReserved2
  dv.setUint32(10, offBits, true); // bfOffBits
  out.set(dib, 14);
  return { data: out, mime: "image/bmp" };
}

/** 从 BSE 记录体（36 字节固定头后的内嵌 BLIP 记录）中提取图片数据，按 BLIP 类型码（MS-ODRAW）分派 */
function extractBlipFromBse(bse: Uint8Array): XlsBlip | undefined {
  if (bse.length < 36 + 8) return undefined;
  const blipType = readU16(bse, 36 + 2);
  const blipLen = readU32(bse, 36 + 4);
  const start = 36 + 8;
  const end = Math.min(bse.length, start + blipLen);
  const body = bse.subarray(start, end);
  switch (blipType) {
    case 0xf01e: {
      // PNG
      const sig = findSignature(body, [0x89, 0x50, 0x4e, 0x47]);
      if (sig < 0) return undefined;
      return { data: body.slice(sig), mime: "image/png" };
    }
    case 0xf01d:
    case 0xf02a: {
      // JPEG / JPEG(CMYK)
      const sig = findSignature(body, [0xff, 0xd8, 0xff]);
      if (sig < 0) return undefined;
      return { data: body.slice(sig), mime: "image/jpeg" };
    }
    case 0xf01a:
      // EMF
      return extractEmfBlip(body);
    case 0xf01b:
      // WMF
      return extractWmfBlip(body);
    case 0xf01f:
      // DIB（包装为完整 BMP）
      return extractDibBlip(body);
    case 0xf029:
      // TIFF
      return extractTiffBlip(body);
    case 0xf01c:
      // PICT：生成 image/x-pict 图片资源（由渲染器交 core renderPictToCanvas 重绘）
      return extractPictBlip(body);
    default:
      return undefined;
  }
}

/** 解析 MSODRAWINGGROUP（Escher DggContainer）中的 BStoreContainer，返回按 pib（1 起始）索引的 BLIP 表 */
export function parseEscherBlips(buf: Uint8Array): (XlsBlip | undefined)[] {
  const out: (XlsBlip | undefined)[] = [undefined];
  const walk = (recs: EscherRec[]): void => {
    for (const r of recs) {
      if (r.type === 0xf001) {
        const children = readEscherRecs(r.data, 0, r.data.length);
        for (const bse of children) {
          if (bse.type !== 0xf007) continue;
          out.push(extractBlipFromBse(bse.data));
        }
      } else if (r.ver === 0x0f) {
        walk(readEscherRecs(r.data, 0, r.data.length));
      }
    }
  };
  walk(readEscherRecs(buf, 0, buf.length));
  return out;
}

export interface XlsDrawingMetrics {
  colX(c: number): number;
  colW(c: number): number;
  rowY(r: number): number;
  rowH(r: number): number;
}

export interface XlsRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface EscherShape {
  /** FOPT pib（BLIP 索引）；0 表示无图片填充的非图片形状（如图表对象） */
  pib: number;
  rect: XlsRect;
}

function collectEscherShapes(buf: Uint8Array, metrics: XlsDrawingMetrics): EscherShape[] {
  const shapes: EscherShape[] = [];
  const visit = (recs: EscherRec[]): void => {
    for (const r of recs) {
      if (r.type === 0xf004) {
        const children = readEscherRecs(r.data, 0, r.data.length);
        let pib = 0;
        let anchorData: Uint8Array | undefined;
        for (const c of children) {
          if (c.type === 0xf00b || c.type === 0xf121 || c.type === 0xf122) {
            const nProps = c.instance;
            for (let i = 0; i < nProps; i++) {
              const off = i * 6;
              if (off + 6 > c.data.length) break;
              const opid = readU16(c.data, off);
              const value = readU32(c.data, off + 2);
              if ((opid & 0x3fff) === 0x0104) pib = value;
            }
          } else if (c.type === 0xf010) {
            anchorData = c.data;
          }
        }
        if (anchorData && anchorData.length >= 18) {
          const d = anchorData;
          const col1 = readU16(d, 2);
          const dx1 = readU16(d, 4);
          const row1 = readU16(d, 6);
          const dy1 = readU16(d, 8);
          const col2 = readU16(d, 10);
          const dx2 = readU16(d, 12);
          const row2 = readU16(d, 14);
          const dy2 = readU16(d, 16);
          const x1 = metrics.colX(col1) + (dx1 / 1024) * metrics.colW(col1);
          const y1 = metrics.rowY(row1) + (dy1 / 256) * metrics.rowH(row1);
          const x2 = metrics.colX(col2) + (dx2 / 1024) * metrics.colW(col2);
          const y2 = metrics.rowY(row2) + (dy2 / 256) * metrics.rowH(row2);
          const w = Math.max(0, x2 - x1);
          const h = Math.max(0, y2 - y1);
          if (w > 0 && h > 0) shapes.push({ pib, rect: { x: x1, y: y1, w, h } });
        }
      } else if (r.ver === 0x0f) {
        visit(readEscherRecs(r.data, 0, r.data.length));
      }
    }
  };
  visit(readEscherRecs(buf, 0, buf.length));
  return shapes;
}

/** 解析工作表 MSODRAWING（Escher DgContainer）：图片形状（FOPT pib + ClientAnchor）→ SheetImage */
export function parseEscherDrawing(
  buf: Uint8Array,
  blips: (XlsBlip | undefined)[],
  metrics: XlsDrawingMetrics
): SheetImage[] {
  const images: SheetImage[] = [];
  for (const s of collectEscherShapes(buf, metrics)) {
    if (s.pib <= 0 || s.pib >= blips.length) continue;
    const blip = blips[s.pib];
    if (!blip) continue;
    images.push({ x: s.rect.x, y: s.rect.y, w: s.rect.w, h: s.rect.h, data: blip.data, mime: blip.mime, anchor: "twoCell" });
  }
  return images;
}

/** 解析工作表 MSODRAWING 中非图片形状（FOPT 无 pib，如图表对象）的锚定矩形，按出现顺序返回 */
export function parseEscherShapeAnchors(buf: Uint8Array, metrics: XlsDrawingMetrics): XlsRect[] {
  return collectEscherShapes(buf, metrics)
    .filter(s => s.pib <= 0)
    .map(s => s.rect);
}
