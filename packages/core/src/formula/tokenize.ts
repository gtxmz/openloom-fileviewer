// 公式词法分析：把公式源文本切分为记号序列
// 支持：数字（小数/科学计数）、字符串、布尔、错误字面量、A1 引用（含 $）、
// 整列/整行端点、带引号表名、标识符、运算符与分隔符。
import { FormulaErrorCode, FormulaSyntaxError } from "./types";

export type TokenType =
  | "num"
  | "str"
  | "bool"
  | "err"
  | "ident"
  | "cell"
  | "colRef"
  | "rowRef"
  | "op"
  | "lparen"
  | "rparen"
  | "lbrace"
  | "rbrace"
  | "comma"
  | "semicolon"
  | "colon"
  | "bang"
  | "eof";

export interface Token {
  type: TokenType;
  /** 原始文本（字符串为含引号原文，标识符为名称本身） */
  text: string;
  /** num：数值；cell：列号(0 基)；colRef：列号(0 基)；rowRef：行号(0 基) */
  num?: number;
  /** str / ident 的文本值 */
  str?: string;
  bool?: boolean;
  error?: FormulaErrorCode;
  row?: number;
  col?: number;
  rowAbs?: boolean;
  colAbs?: boolean;
  /** 带单引号表名标记 */
  quoted?: boolean;
}

export const MAX_COL_INDEX = 16383; // XFD 列（0 基）
export const MAX_ROW_INDEX = 1048575; // 第 1048576 行（0 基）

const ERROR_LITERALS: FormulaErrorCode[] = ["#DIV/0!", "#VALUE!", "#NULL!", "#REF!", "#NAME?", "#NUM!", "#N/A"];

/** 列字母转 0 基列号：A=0、Z=25、AA=26 */
export function columnLettersToIndex(letters: string): number {
  let n = 0;
  const upper = letters.toUpperCase();
  for (let i = 0; i < upper.length; i++) {
    n = n * 26 + (upper.charCodeAt(i) - 64);
  }
  return n - 1;
}

/** 0 基列号转列字母（解析用不到，但测试/调试方便） */
export function columnIndexToLetters(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

const isDigit = (ch: string | undefined): boolean => ch !== undefined && ch >= "0" && ch <= "9";
const isIdentStart = (ch: string): boolean => /[A-Za-z_]/.test(ch) || ch.charCodeAt(0) >= 0x80;
const isIdentPart = (ch: string): boolean => /[A-Za-z0-9_.]/.test(ch) || ch.charCodeAt(0) >= 0x80;

export function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  const n = src.length;
  let i = 0;
  const push = (t: Token) => tokens.push(t);

  while (i < n) {
    const ch = src[i];

    // 空白
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i++;
      continue;
    }

    // 字符串字面量
    if (ch === '"') {
      let j = i + 1;
      let out = "";
      let closed = false;
      while (j < n) {
        if (src[j] === '"') {
          if (src[j + 1] === '"') {
            out += '"';
            j += 2;
            continue;
          }
          closed = true;
          j++;
          break;
        }
        out += src[j];
        j++;
      }
      if (!closed) throw new FormulaSyntaxError("字符串未闭合");
      push({ type: "str", text: src.slice(i, j), str: out });
      i = j;
      continue;
    }

    // 带引号表名
    if (ch === "'") {
      let j = i + 1;
      let out = "";
      let closed = false;
      while (j < n) {
        if (src[j] === "'") {
          if (src[j + 1] === "'") {
            out += "'";
            j += 2;
            continue;
          }
          closed = true;
          j++;
          break;
        }
        out += src[j];
        j++;
      }
      if (!closed) throw new FormulaSyntaxError("表名引号未闭合");
      push({ type: "ident", text: out, str: out, quoted: true });
      i = j;
      continue;
    }

    // 错误字面量
    if (ch === "#") {
      const upper = src.slice(i).toUpperCase();
      const found = ERROR_LITERALS.find(e => upper.startsWith(e));
      if (!found) throw new FormulaSyntaxError(`未知错误字面量: ${src.slice(i, i + 8)}`);
      push({ type: "err", text: found, error: found });
      i += found.length;
      continue;
    }

    // 数字
    if (isDigit(ch) || (ch === "." && isDigit(src[i + 1]))) {
      const m = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i));
      if (!m) throw new FormulaSyntaxError(`无效数字: ${src.slice(i, i + 8)}`);
      push({ type: "num", text: m[0], num: Number(m[0]) });
      i += m[0].length;
      continue;
    }

    // $ 开头的绝对引用
    if (ch === "$") {
      const rest = src.slice(i);
      let m = /^\$([A-Za-z]{1,3})(\$?)(\d{1,7})(?![A-Za-z0-9_.(])/.exec(rest);
      if (m) {
        const col = columnLettersToIndex(m[1]);
        const row = Number(m[3]) - 1;
        if (col > MAX_COL_INDEX || row < 0 || row > MAX_ROW_INDEX) {
          throw new FormulaSyntaxError(`无效单元格引用: ${m[0]}`);
        }
        push({ type: "cell", text: m[0], col, row, colAbs: true, rowAbs: m[2] === "$" });
        i += m[0].length;
        continue;
      }
      m = /^\$([A-Za-z]{1,3})(?![A-Za-z0-9_.])/.exec(rest);
      if (m) {
        const col = columnLettersToIndex(m[1]);
        if (col > MAX_COL_INDEX) throw new FormulaSyntaxError(`无效列引用: ${m[0]}`);
        push({ type: "colRef", text: m[0], col, colAbs: true });
        i += m[0].length;
        continue;
      }
      m = /^\$(\d{1,7})(?![0-9.])/.exec(rest);
      if (m) {
        const row = Number(m[1]) - 1;
        if (row < 0 || row > MAX_ROW_INDEX) throw new FormulaSyntaxError(`无效行引用: ${m[0]}`);
        push({ type: "rowRef", text: m[0], row, rowAbs: true });
        i += m[0].length;
        continue;
      }
      throw new FormulaSyntaxError("$ 后应为有效引用");
    }

    // 字母开头的单元格引用或标识符
    if (isIdentStart(ch)) {
      const rest = src.slice(i);
      // 先按单元格引用尝试：最多 3 个列字母 + 可选 $ + 1..7 位数字，且后面不能紧跟标识符字符或 (
      const cellMatch = /^([A-Za-z]{1,4})(\$?)(\d{1,7})(?![A-Za-z0-9_.(])/.exec(rest);
      if (cellMatch && cellMatch[1].length <= 3) {
        const col = columnLettersToIndex(cellMatch[1]);
        const row = Number(cellMatch[3]) - 1;
        if (col <= MAX_COL_INDEX && row >= 0 && row <= MAX_ROW_INDEX) {
          push({
            type: "cell",
            text: cellMatch[0],
            col,
            row,
            colAbs: false,
            rowAbs: cellMatch[2] === "$"
          });
          i += cellMatch[0].length;
          continue;
        }
      }
      let j = i + 1;
      while (j < n && isIdentPart(src[j])) j++;
      const word = src.slice(i, j);
      const upper = word.toUpperCase();
      if (upper === "TRUE" || upper === "FALSE") {
        push({ type: "bool", text: word, bool: upper === "TRUE" });
      } else {
        push({ type: "ident", text: word, str: word });
      }
      i = j;
      continue;
    }

    // 双目运算符
    const two = src.slice(i, i + 2);
    if (two === "<=" || two === ">=" || two === "<>") {
      push({ type: "op", text: two });
      i += 2;
      continue;
    }
    if ("+-*/^&=<>%".includes(ch)) {
      push({ type: "op", text: ch });
      i++;
      continue;
    }

    // 括号与分隔符
    switch (ch) {
      case "(":
        push({ type: "lparen", text: ch });
        i++;
        continue;
      case ")":
        push({ type: "rparen", text: ch });
        i++;
        continue;
      case "{":
        push({ type: "lbrace", text: ch });
        i++;
        continue;
      case "}":
        push({ type: "rbrace", text: ch });
        i++;
        continue;
      case ",":
        push({ type: "comma", text: ch });
        i++;
        continue;
      case ";":
        push({ type: "semicolon", text: ch });
        i++;
        continue;
      case ":":
        push({ type: "colon", text: ch });
        i++;
        continue;
      case "!":
        push({ type: "bang", text: ch });
        i++;
        continue;
      default:
        throw new FormulaSyntaxError(`无法识别的字符: ${ch}`);
    }
  }

  push({ type: "eof", text: "" });
  return tokens;
}
