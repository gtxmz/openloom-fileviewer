// 内置函数库：全部函数名大写匹配（调用方按大写查表，大小写不敏感）
// 函数签名统一为 (ctx, argNodes) => FormulaValue；参数求值由函数自身控制，
// 因此 IF/IFS/IFERROR/IFNA/CHOOSE 可以实现惰性求值。
import {
  EvalPosition,
  FormulaEngineOptions,
  FormulaErrorCode,
  FormulaHost,
  FormulaMatrix,
  FormulaNode,
  FormulaScalar,
  FormulaValue,
  formulaError,
  isFormulaError,
  isFormulaMatrix
} from "./types";
import {
  asMatrix,
  dateToSerial,
  daysInMonth,
  flattenMatrix,
  formatGeneral,
  formatNumberText,
  formatSerialDate,
  isDateStyleFormat,
  makeUtcDate,
  MAX_COL_EXCEL,
  MAX_ROW_EXCEL,
  parseNumericText,
  partsToSerial,
  resolveSheetName,
  roundDownToward,
  roundHalfAway,
  roundUpAway,
  serialToParts,
  toBoolValue,
  toNumber,
  toStringValue
} from "./coerce";

export interface FnContext {
  readonly host: FormulaHost;
  readonly at: EvalPosition;
  readonly date1904: boolean;
  readonly options: FormulaEngineOptions;
  evalNode(node: FormulaNode): FormulaValue;
  evalArgs(nodes: FormulaNode[]): FormulaValue[];
  now(): Date;
}

export type FormulaFunction = (ctx: FnContext, args: FormulaNode[]) => FormulaValue;

const E = (code: FormulaErrorCode) => formulaError(code);

// ---------------------------------------------------------------------------
// 通用参数取值辅助
// ---------------------------------------------------------------------------

/** 取标量参数：矩阵仅 1x1 可取唯一元素，否则 #VALUE!（模拟隐式交集简化） */
function argScalar(ctx: FnContext, node: FormulaNode): FormulaScalar {
  const v = ctx.evalNode(node);
  if (isFormulaMatrix(v)) {
    if (v.rows.length === 1 && v.rows[0].length === 1) return v.rows[0][0];
    return formulaError("#VALUE!");
  }
  return v;
}

function argNumber(ctx: FnContext, node: FormulaNode): number | ReturnType<typeof formulaError> {
  return toNumber(argScalar(ctx, node));
}

function argString(ctx: FnContext, node: FormulaNode): string | ReturnType<typeof formulaError> {
  return toStringValue(argScalar(ctx, node));
}

function argBool(ctx: FnContext, node: FormulaNode): boolean | ReturnType<typeof formulaError> {
  return toBoolValue(argScalar(ctx, node));
}

/** 把参数节点求值为矩阵（标量包装为 1x1，错误直接返回） */
function evalToMatrix(ctx: FnContext, node: FormulaNode): FormulaMatrix | ReturnType<typeof formulaError> {
  const v = ctx.evalNode(node);
  if (isFormulaError(v)) return v;
  if (isFormulaMatrix(v)) return v;
  return { matrix: true, rows: [[v]] };
}

/** Excel 乘方语义：0^负数 → #DIV/0!，0^0 → #NUM!，负底数非整数指数/溢出 → #NUM! */
export function powExcel(base: number, exp: number): number | ReturnType<typeof formulaError> {
  if (base === 0 && exp < 0) return formulaError("#DIV/0!");
  if (base === 0 && exp === 0) return formulaError("#NUM!");
  const res = Math.pow(base, exp);
  if (!Number.isFinite(res) || Number.isNaN(res)) return formulaError("#NUM!");
  return res;
}

function safeBounds(host: FormulaHost, sheet: string): { maxRow: number; maxCol: number } {
  try {
    const b = host.usedBounds(sheet);
    if (b && typeof b.maxRow === "number" && typeof b.maxCol === "number") {
      return { maxRow: b.maxRow, maxCol: b.maxCol };
    }
  } catch {
    // 宿主实现异常时按空表处理
  }
  return { maxRow: -1, maxCol: -1 };
}

/**
 * 聚合数值收集（SUM/AVERAGE/MAX/MIN/MEDIAN/PRODUCT 等共用）：
 * - 矩阵/区域中的文本、布尔、空被忽略（Excel 聚合语义），错误值传播；
 * - 直接字面量按 Excel 转换：字符串尝试数字文本（失败 → #VALUE!），布尔按 1/0；
 * - 引用得来的标量文本/布尔忽略；空值与空参数忽略。
 */
function collectNumbers(ctx: FnContext, nodes: FormulaNode[]): number[] | ReturnType<typeof formulaError> {
  const out: number[] = [];
  for (const node of nodes) {
    if (node.type === "emptyArg") continue;
    const v = ctx.evalNode(node);
    if (isFormulaError(v)) return v;
    if (isFormulaMatrix(v)) {
      for (const row of v.rows) {
        for (const cell of row) {
          if (isFormulaError(cell)) return cell;
          if (typeof cell === "number") out.push(cell);
        }
      }
      continue;
    }
    if (node.type === "str") {
      const n = parseNumericText(v as string);
      if (isFormulaError(n)) return n;
      out.push(n);
    } else if (node.type === "bool") {
      out.push(v === true ? 1 : 0);
    } else if (typeof v === "number") {
      out.push(v);
    }
    // null（空单元格/空参数）与引用文本/布尔忽略
  }
  return out;
}

/** 收集区域/参数中的数字（忽略文本、布尔、空；错误传播），供 LARGE/SMALL/RANK 使用 */
function collectRangeNumbers(ctx: FnContext, node: FormulaNode): number[] | ReturnType<typeof formulaError> {
  const v = ctx.evalNode(node);
  if (isFormulaError(v)) return v;
  const out: number[] = [];
  if (isFormulaMatrix(v)) {
    for (const row of v.rows) {
      for (const cell of row) {
        if (isFormulaError(cell)) return cell;
        if (typeof cell === "number") out.push(cell);
      }
    }
  } else if (typeof v === "number") {
    out.push(v);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 数学与统计函数
// ---------------------------------------------------------------------------

function fnSum(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  const nums = collectNumbers(ctx, args);
  if (isFormulaError(nums)) return nums;
  let total = 0;
  for (const n of nums) total += n;
  return total;
}

function fnAverage(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  const nums = collectNumbers(ctx, args);
  if (isFormulaError(nums)) return nums;
  if (nums.length === 0) return E("#DIV/0!");
  let total = 0;
  for (const n of nums) total += n;
  return total / nums.length;
}

function fnCount(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  let count = 0;
  for (const node of args) {
    if (node.type === "emptyArg") continue;
    const v = ctx.evalNode(node);
    if (isFormulaError(v)) return v;
    if (isFormulaMatrix(v)) {
      for (const row of v.rows) {
        for (const cell of row) {
          if (typeof cell === "number") count++;
        }
      }
    } else if (typeof v === "number") {
      count++;
    } else if (typeof v === "boolean") {
      count++; // 直接布尔参数计数
    } else if (typeof v === "string" && node.type === "str") {
      // 直接文本参数：数字文本计数，非数字文本忽略
      const n = parseNumericText(v);
      if (!isFormulaError(n)) count++;
    }
  }
  return count;
}

function fnCountA(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  let count = 0;
  for (const node of args) {
    if (node.type === "emptyArg") continue;
    const v = ctx.evalNode(node);
    if (isFormulaMatrix(v)) {
      for (const row of v.rows) {
        for (const cell of row) {
          if (cell !== null) count++;
        }
      }
    } else if (v !== null) {
      count++;
    }
  }
  return count;
}

function fnCountBlank(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  let count = 0;
  for (const node of args) {
    if (node.type === "emptyArg") continue;
    const v = ctx.evalNode(node);
    if (isFormulaError(v)) return v;
    if (isFormulaMatrix(v)) {
      for (const row of v.rows) {
        for (const cell of row) {
          if (cell === null || cell === "") count++;
        }
      }
    } else if (v === null || v === "") {
      count++;
    }
  }
  return count;
}

function fnMax(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  const nums = collectNumbers(ctx, args);
  if (isFormulaError(nums)) return nums;
  if (nums.length === 0) return 0;
  let m = nums[0];
  for (const n of nums) if (n > m) m = n;
  return m;
}

function fnMin(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  const nums = collectNumbers(ctx, args);
  if (isFormulaError(nums)) return nums;
  if (nums.length === 0) return 0;
  let m = nums[0];
  for (const n of nums) if (n < m) m = n;
  return m;
}

function fnMedian(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  const nums = collectNumbers(ctx, args);
  if (isFormulaError(nums)) return nums;
  if (nums.length === 0) return E("#NUM!");
  const sorted = nums.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function fnLargeSmall(ctx: FnContext, args: FormulaNode[], largest: boolean): FormulaValue {
  if (args.length !== 2) return E("#VALUE!");
  const nums = collectRangeNumbers(ctx, args[0]);
  if (isFormulaError(nums)) return nums;
  const kV = argNumber(ctx, args[1]);
  if (isFormulaError(kV)) return kV;
  const k = Math.trunc(kV);
  if (k < 1 || k > nums.length) return E("#NUM!");
  const sorted = nums.slice().sort((a, b) => (largest ? b - a : a - b));
  return sorted[k - 1];
}

function fnRank(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length < 2 || args.length > 3) return E("#VALUE!");
  const num = argNumber(ctx, args[0]);
  if (isFormulaError(num)) return num;
  const refNums = collectRangeNumbers(ctx, args[1]);
  if (isFormulaError(refNums)) return refNums;
  let order = 0;
  if (args.length === 3) {
    const ov = argNumber(ctx, args[2]);
    if (isFormulaError(ov)) return ov;
    order = ov;
  }
  let present = false;
  for (const v of refNums) {
    if (v === num) {
      present = true;
      break;
    }
  }
  if (!present) return E("#N/A");
  let rank = 1;
  for (const v of refNums) {
    if (order === 0 ? v > num : v < num) rank++;
  }
  return rank;
}

function fnRound(ctx: FnContext, args: FormulaNode[], mode: "half" | "up" | "down"): FormulaValue {
  if (args.length < 1 || args.length > 2) return E("#VALUE!");
  const x = argNumber(ctx, args[0]);
  if (isFormulaError(x)) return x;
  let digits = 0;
  if (args.length === 2) {
    const d = argNumber(ctx, args[1]);
    if (isFormulaError(d)) return d;
    digits = Math.trunc(d);
  }
  if (mode === "half") return roundHalfAway(x, digits);
  if (mode === "up") return roundUpAway(x, digits);
  return roundDownToward(x, digits);
}

function fnInt(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 1) return E("#VALUE!");
  const x = argNumber(ctx, args[0]);
  if (isFormulaError(x)) return x;
  return Math.floor(x);
}

function fnTrunc(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length < 1 || args.length > 2) return E("#VALUE!");
  const x = argNumber(ctx, args[0]);
  if (isFormulaError(x)) return x;
  let digits = 0;
  if (args.length === 2) {
    const d = argNumber(ctx, args[1]);
    if (isFormulaError(d)) return d;
    digits = Math.trunc(d);
  }
  return roundDownToward(x, digits);
}

function fnMod(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 2) return E("#VALUE!");
  const n = argNumber(ctx, args[0]);
  if (isFormulaError(n)) return n;
  const d = argNumber(ctx, args[1]);
  if (isFormulaError(d)) return d;
  if (d === 0) return E("#DIV/0!");
  const res = n - d * Math.floor(n / d);
  return res === 0 ? 0 : res;
}

function fnAbs(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 1) return E("#VALUE!");
  const x = argNumber(ctx, args[0]);
  if (isFormulaError(x)) return x;
  return Math.abs(x);
}

function fnSqrt(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 1) return E("#VALUE!");
  const x = argNumber(ctx, args[0]);
  if (isFormulaError(x)) return x;
  if (x < 0) return E("#NUM!");
  return Math.sqrt(x);
}

function fnPower(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 2) return E("#VALUE!");
  const a = argNumber(ctx, args[0]);
  if (isFormulaError(a)) return a;
  const b = argNumber(ctx, args[1]);
  if (isFormulaError(b)) return b;
  return powExcel(a, b);
}

function fnExp(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 1) return E("#VALUE!");
  const x = argNumber(ctx, args[0]);
  if (isFormulaError(x)) return x;
  const res = Math.exp(x);
  if (!Number.isFinite(res)) return E("#NUM!");
  return res;
}

function fnLn(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 1) return E("#VALUE!");
  const x = argNumber(ctx, args[0]);
  if (isFormulaError(x)) return x;
  if (x <= 0) return E("#NUM!");
  return Math.log(x);
}

function fnLog(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length < 1 || args.length > 2) return E("#VALUE!");
  const x = argNumber(ctx, args[0]);
  if (isFormulaError(x)) return x;
  let base = 10;
  if (args.length === 2) {
    const b = argNumber(ctx, args[1]);
    if (isFormulaError(b)) return b;
    base = b;
  }
  if (x <= 0 || base <= 0) return E("#NUM!");
  if (base === 1) return E("#DIV/0!");
  return Math.log(x) / Math.log(base);
}

function fnLog10(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 1) return E("#VALUE!");
  const x = argNumber(ctx, args[0]);
  if (isFormulaError(x)) return x;
  if (x <= 0) return E("#NUM!");
  return Math.log10(x);
}

function fnSign(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 1) return E("#VALUE!");
  const x = argNumber(ctx, args[0]);
  if (isFormulaError(x)) return x;
  return x > 0 ? 1 : x < 0 ? -1 : 0;
}

function fnCeiling(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length < 1 || args.length > 2) return E("#VALUE!");
  const n = argNumber(ctx, args[0]);
  if (isFormulaError(n)) return n;
  let s = 1;
  if (args.length === 2) {
    const sv = argNumber(ctx, args[1]);
    if (isFormulaError(sv)) return sv;
    s = sv;
  }
  if (s === 0) return 0;
  if (n === 0) return 0;
  if (n > 0 && s < 0) return E("#NUM!");
  if (n < 0 && s > 0) return E("#NUM!");
  const res = Math.ceil(n / s) * s;
  return res === 0 ? 0 : res;
}

function fnFloor(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length < 1 || args.length > 2) return E("#VALUE!");
  const n = argNumber(ctx, args[0]);
  if (isFormulaError(n)) return n;
  let s = 1;
  if (args.length === 2) {
    const sv = argNumber(ctx, args[1]);
    if (isFormulaError(sv)) return sv;
    s = sv;
  }
  if (s === 0) return E("#DIV/0!");
  if (n === 0) return 0;
  if (n > 0 && s < 0) return E("#NUM!");
  if (n < 0 && s > 0) return E("#NUM!");
  const res = Math.floor(n / s) * s;
  return res === 0 ? 0 : res;
}

function fnProduct(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length === 0) return 0;
  const nums = collectNumbers(ctx, args);
  if (isFormulaError(nums)) return nums;
  if (nums.length === 0) return 0;
  let prod = 1;
  for (const n of nums) prod *= n;
  return prod;
}

/**
 * SUMPRODUCT：各数组必须同维度（否则 #VALUE!），逐元素连乘后求和。
 * 元素数值转换按任务约定的简化语义：数字原样、布尔 1/0、数字文本转数值、其他文本 0、空 0；错误值传播。
 */
function fnSumProduct(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length === 0) return E("#VALUE!");
  const mats: FormulaMatrix[] = [];
  for (const node of args) {
    const v = ctx.evalNode(node);
    if (isFormulaError(v)) return v;
    mats.push(isFormulaMatrix(v) ? v : { matrix: true, rows: [[v]] });
  }
  const rows = mats[0].rows.length;
  const cols = rows > 0 ? mats[0].rows[0].length : 0;
  for (const m of mats) {
    if (m.rows.length !== rows) return E("#VALUE!");
    for (const row of m.rows) {
      if (row.length !== cols) return E("#VALUE!");
    }
  }
  const toProdNumber = (cell: FormulaScalar): number => {
    if (typeof cell === "number") return cell;
    if (typeof cell === "boolean") return cell ? 1 : 0;
    if (typeof cell === "string") {
      const n = parseNumericText(cell);
      return isFormulaError(n) ? 0 : n;
    }
    return 0;
  };
  let total = 0;
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      let prod = 1;
      for (const m of mats) {
        const cell = m.rows[i][j];
        if (isFormulaError(cell)) return cell;
        prod *= toProdNumber(cell);
      }
      total += prod;
    }
  }
  return total;
}

// ---------------------------------------------------------------------------
// 条件统计：criteria 解析与匹配
// ---------------------------------------------------------------------------

type CmpOp = "=" | "<>" | "<" | ">" | "<=" | ">=";

function applyCmp(op: CmpOp, c: number): boolean {
  switch (op) {
    case "=":
      return c === 0;
    case "<>":
      return c !== 0;
    case "<":
      return c < 0;
    case ">":
      return c > 0;
    case "<=":
      return c <= 0;
    case ">=":
      return c >= 0;
  }
  return false;
}

function cmpNumbers(a: number, b: number): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function cmpText(a: string, b: string): number {
  const x = a.toUpperCase();
  const y = b.toUpperCase();
  return x < y ? -1 : x > y ? 1 : 0;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 通配符转正则：* 任意序列、? 单字符、~ 转义；大小写不敏感 */
function wildcardToRegExp(pattern: string, anchoredEnd: boolean): RegExp {
  let re = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "~" && i + 1 < pattern.length && (pattern[i + 1] === "*" || pattern[i + 1] === "?" || pattern[i + 1] === "~")) {
      i++;
      re += escapeRegExp(pattern[i]);
    } else if (ch === "*") {
      re += "[\\s\\S]*";
    } else if (ch === "?") {
      re += "[\\s\\S]";
    } else {
      re += escapeRegExp(ch);
    }
  }
  return new RegExp(re + (anchoredEnd ? "$" : ""), "i");
}

function wildcardMatch(pattern: string, text: string): boolean {
  return wildcardToRegExp(pattern, true).test(text);
}

function cellToCriteriaNumber(cell: FormulaScalar): number | undefined {
  if (typeof cell === "number") return cell;
  if (typeof cell === "string") {
    const n = parseNumericText(cell);
    if (!isFormulaError(n)) return n;
  }
  return undefined;
}

/**
 * criteria 匹配：
 * - 数字/布尔/空直接比较；
 * - 字符串可带比较符前缀（>、>=、<、<=、<>、=），余下部分若为数值则数值比较，
 *   若为 TRUE/FALSE 则布尔比较，否则文本比较（=、<> 支持 * ? ~ 通配符，大小写不敏感）；
 * - "=" 或 "" 匹配空单元格/空串，"<>" 匹配非空。
 */
function matchCriteria(cell: FormulaScalar, crit: FormulaScalar): boolean {
  if (isFormulaError(cell) || isFormulaError(crit)) return false;
  if (crit === null) return cell === null || cell === "";
  if (typeof crit === "number") {
    const cn = cellToCriteriaNumber(cell);
    return cn !== undefined && cn === crit;
  }
  if (typeof crit === "boolean") return typeof cell === "boolean" && cell === crit;

  const s = crit;
  let op: CmpOp = "=";
  let rest = s;
  if (s.startsWith("<=") || s.startsWith(">=") || s.startsWith("<>")) {
    op = s.slice(0, 2) as CmpOp;
    rest = s.slice(2);
  } else if (s.startsWith("<") || s.startsWith(">") || s.startsWith("=")) {
    op = s[0] as CmpOp;
    rest = s.slice(1);
  }
  if (rest === "") {
    const isEmpty = cell === null || cell === "";
    if (op === "=") return isEmpty;
    if (op === "<>") return !isEmpty;
    return false;
  }
  const numRest = parseNumericText(rest);
  if (!isFormulaError(numRest)) {
    const cn = cellToCriteriaNumber(cell);
    if (cn === undefined) return false;
    return applyCmp(op, cmpNumbers(cn, numRest));
  }
  const upper = rest.toUpperCase();
  if (upper === "TRUE" || upper === "FALSE") {
    if (typeof cell !== "boolean") return false;
    const b = upper === "TRUE";
    if (op === "=") return cell === b;
    if (op === "<>") return cell !== b;
    return applyCmp(op, cmpNumbers(cell ? 1 : 0, b ? 1 : 0));
  }
  if (op === "=") return typeof cell === "string" && wildcardMatch(rest, cell);
  if (op === "<>") return !(typeof cell === "string" && wildcardMatch(rest, cell));
  if (typeof cell !== "string") return false;
  return applyCmp(op, cmpText(cell, rest));
}

interface AggResult {
  total: number;
  count: number;
}

function sumIfCore(rangeM: FormulaMatrix, crit: FormulaScalar, sumM: FormulaMatrix): AggResult | ReturnType<typeof formulaError> {
  let total = 0;
  let count = 0;
  for (let i = 0; i < rangeM.rows.length; i++) {
    const row = rangeM.rows[i];
    for (let j = 0; j < row.length; j++) {
      if (!matchCriteria(row[j] ?? null, crit)) continue;
      const sv = sumM.rows[i]?.[j] ?? null;
      if (isFormulaError(sv)) return sv;
      if (typeof sv === "number") {
        total += sv;
        count++;
      }
    }
  }
  return { total, count };
}

function sumIfsCore(
  sumM: FormulaMatrix,
  pairs: Array<{ m: FormulaMatrix; crit: FormulaScalar }>
): AggResult | ReturnType<typeof formulaError> {
  const base = pairs[0].m;
  let total = 0;
  let count = 0;
  for (let i = 0; i < base.rows.length; i++) {
    const row = base.rows[i];
    for (let j = 0; j < row.length; j++) {
      let ok = true;
      for (const p of pairs) {
        const val = p.m.rows[i]?.[j] ?? null;
        if (!matchCriteria(val, p.crit)) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      const sv = sumM.rows[i]?.[j] ?? null;
      if (isFormulaError(sv)) return sv;
      if (typeof sv === "number") {
        total += sv;
        count++;
      }
    }
  }
  return { total, count };
}

function fnSumIf(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length < 2 || args.length > 3) return E("#VALUE!");
  const rangeM = evalToMatrix(ctx, args[0]);
  if (isFormulaError(rangeM)) return rangeM;
  const crit = argScalar(ctx, args[1]);
  if (isFormulaError(crit)) return crit;
  let sumM: FormulaMatrix = rangeM;
  if (args.length === 3) {
    const s = evalToMatrix(ctx, args[2]);
    if (isFormulaError(s)) return s;
    sumM = s;
  }
  const res = sumIfCore(rangeM, crit, sumM);
  if (isFormulaError(res)) return res;
  return res.total;
}

function fnAverageIf(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length < 2 || args.length > 3) return E("#VALUE!");
  const rangeM = evalToMatrix(ctx, args[0]);
  if (isFormulaError(rangeM)) return rangeM;
  const crit = argScalar(ctx, args[1]);
  if (isFormulaError(crit)) return crit;
  let sumM: FormulaMatrix = rangeM;
  if (args.length === 3) {
    const s = evalToMatrix(ctx, args[2]);
    if (isFormulaError(s)) return s;
    sumM = s;
  }
  const res = sumIfCore(rangeM, crit, sumM);
  if (isFormulaError(res)) return res;
  if (res.count === 0) return E("#DIV/0!");
  return res.total / res.count;
}

function fnCountIf(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 2) return E("#VALUE!");
  const rangeM = evalToMatrix(ctx, args[0]);
  if (isFormulaError(rangeM)) return rangeM;
  const crit = argScalar(ctx, args[1]);
  if (isFormulaError(crit)) return crit;
  let count = 0;
  for (const row of rangeM.rows) {
    for (const cell of row) {
      if (matchCriteria(cell, crit)) count++;
    }
  }
  return count;
}

function collectIfsPairs(
  ctx: FnContext,
  args: FormulaNode[],
  start: number
): Array<{ m: FormulaMatrix; crit: FormulaScalar }> | ReturnType<typeof formulaError> {
  const pairs: Array<{ m: FormulaMatrix; crit: FormulaScalar }> = [];
  for (let k = start; k < args.length; k += 2) {
    const rm = evalToMatrix(ctx, args[k]);
    if (isFormulaError(rm)) return rm;
    const crit = argScalar(ctx, args[k + 1]);
    if (isFormulaError(crit)) return crit;
    pairs.push({ m: rm, crit });
  }
  return pairs;
}

function fnSumIfs(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length < 3 || args.length % 2 === 0) return E("#VALUE!");
  const sumM = evalToMatrix(ctx, args[0]);
  if (isFormulaError(sumM)) return sumM;
  const pairs = collectIfsPairs(ctx, args, 1);
  if (isFormulaError(pairs)) return pairs;
  const res = sumIfsCore(sumM, pairs);
  if (isFormulaError(res)) return res;
  return res.total;
}

function fnAverageIfs(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length < 3 || args.length % 2 === 0) return E("#VALUE!");
  const sumM = evalToMatrix(ctx, args[0]);
  if (isFormulaError(sumM)) return sumM;
  const pairs = collectIfsPairs(ctx, args, 1);
  if (isFormulaError(pairs)) return pairs;
  const res = sumIfsCore(sumM, pairs);
  if (isFormulaError(res)) return res;
  if (res.count === 0) return E("#DIV/0!");
  return res.total / res.count;
}

function fnCountIfs(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length < 2 || args.length % 2 !== 0) return E("#VALUE!");
  const pairs = collectIfsPairs(ctx, args, 0);
  if (isFormulaError(pairs)) return pairs;
  const base = pairs[0].m;
  let count = 0;
  for (let i = 0; i < base.rows.length; i++) {
    const row = base.rows[i];
    for (let j = 0; j < row.length; j++) {
      let ok = true;
      for (const p of pairs) {
        const val = p.m.rows[i]?.[j] ?? null;
        if (!matchCriteria(val, p.crit)) {
          ok = false;
          break;
        }
      }
      if (ok) count++;
    }
  }
  return count;
}

// ---------------------------------------------------------------------------
// 逻辑函数
// ---------------------------------------------------------------------------

function fnIf(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length < 2 || args.length > 3) return E("#VALUE!");
  const cond = argScalar(ctx, args[0]);
  if (isFormulaError(cond)) return cond;
  const b = toBoolValue(cond);
  if (isFormulaError(b)) return b;
  if (b) return ctx.evalNode(args[1]);
  if (args.length === 3) return ctx.evalNode(args[2]);
  return false;
}

function fnIfs(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length < 2 || args.length % 2 !== 0) return E("#VALUE!");
  for (let i = 0; i < args.length; i += 2) {
    const cond = argScalar(ctx, args[i]);
    if (isFormulaError(cond)) return cond;
    const b = toBoolValue(cond);
    if (isFormulaError(b)) return b;
    if (b) return ctx.evalNode(args[i + 1]);
  }
  return E("#N/A");
}

/** 用 fallback 替换矩阵中的错误元素（fallback 标量或按广播取的矩阵） */
function replaceErrorsInMatrix(m: FormulaMatrix, fallback: FormulaValue, onlyNa: boolean): FormulaValue {
  const fb = asMatrix(fallback);
  const rows = m.rows.length;
  const cols = rows > 0 ? m.rows[0].length : 0;
  const fr = fb.rows.length;
  const fc = fr > 0 ? fb.rows[0].length : 0;
  const out: FormulaScalar[][] = [];
  for (let i = 0; i < rows; i++) {
    const row: FormulaScalar[] = [];
    for (let j = 0; j < cols; j++) {
      const cell = m.rows[i][j];
      const target = onlyNa ? isFormulaError(cell) && cell.error === "#N/A" : isFormulaError(cell);
      if (target) {
        const fcell = fb.rows[fr === 1 ? 0 : i]?.[fc === 1 ? 0 : j] ?? formulaError("#VALUE!");
        row.push(fcell);
      } else {
        row.push(cell);
      }
    }
    out.push(row);
  }
  return { matrix: true, rows: out };
}

function fnIfErrorLike(ctx: FnContext, args: FormulaNode[], onlyNa: boolean): FormulaValue {
  if (args.length !== 2) return E("#VALUE!");
  const v = ctx.evalNode(args[0]);
  if (isFormulaError(v)) {
    if (!onlyNa || v.error === "#N/A") return ctx.evalNode(args[1]);
    return v;
  }
  if (isFormulaMatrix(v)) {
    let hasTarget = false;
    for (const row of v.rows) {
      for (const cell of row) {
        if (isFormulaError(cell) && (!onlyNa || cell.error === "#N/A")) {
          hasTarget = true;
          break;
        }
      }
      if (hasTarget) break;
    }
    if (!hasTarget) return v;
    const fb = ctx.evalNode(args[1]);
    // fallback 本身为错误且不需要替换时无影响；这里直接按位置填充
    return replaceErrorsInMatrix(v, fb, onlyNa);
  }
  return v;
}

/** 逻辑函数布尔收集：矩阵中仅布尔与数字计入，文本/空忽略；直接参数按 Excel 转换（其他文本 #VALUE!） */
function collectBools(ctx: FnContext, args: FormulaNode[]): boolean[] | ReturnType<typeof formulaError> {
  const out: boolean[] = [];
  for (const node of args) {
    if (node.type === "emptyArg") continue;
    const v = ctx.evalNode(node);
    if (isFormulaError(v)) return v;
    if (isFormulaMatrix(v)) {
      for (const row of v.rows) {
        for (const cell of row) {
          if (isFormulaError(cell)) return cell;
          if (typeof cell === "boolean") out.push(cell);
          else if (typeof cell === "number") out.push(cell !== 0);
        }
      }
      continue;
    }
    if (typeof v === "boolean") out.push(v);
    else if (typeof v === "number") out.push(v !== 0);
    else if (typeof v === "string") {
      const trimmed = v.trim();
      const upper = trimmed.toUpperCase();
      if (upper === "TRUE") out.push(true);
      else if (upper === "FALSE") out.push(false);
      else {
        const n = parseNumericText(trimmed);
        if (isFormulaError(n)) return E("#VALUE!");
        out.push(n !== 0);
      }
    }
  }
  return out;
}

function fnAnd(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  const bools = collectBools(ctx, args);
  if (isFormulaError(bools)) return bools;
  if (bools.length === 0) return E("#VALUE!");
  return bools.every(b => b);
}

function fnOr(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  const bools = collectBools(ctx, args);
  if (isFormulaError(bools)) return bools;
  if (bools.length === 0) return E("#VALUE!");
  return bools.some(b => b);
}

function fnXor(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  const bools = collectBools(ctx, args);
  if (isFormulaError(bools)) return bools;
  if (bools.length === 0) return E("#VALUE!");
  let trues = 0;
  for (const b of bools) if (b) trues++;
  return trues % 2 === 1;
}

function fnNot(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 1) return E("#VALUE!");
  const v = argScalar(ctx, args[0]);
  if (isFormulaError(v)) return v;
  const b = toBoolValue(v);
  if (isFormulaError(b)) return b;
  return !b;
}

function fnChoose(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length < 2) return E("#VALUE!");
  const idxV = argNumber(ctx, args[0]);
  if (isFormulaError(idxV)) return idxV;
  const idx = Math.trunc(idxV);
  if (idx < 1 || idx >= args.length) return E("#VALUE!");
  return ctx.evalNode(args[idx]);
}

// ---------------------------------------------------------------------------
// 文本函数
// ---------------------------------------------------------------------------

function fnLeft(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length < 1 || args.length > 2) return E("#VALUE!");
  const s = argString(ctx, args[0]);
  if (isFormulaError(s)) return s;
  let n = 1;
  if (args.length === 2) {
    const nv = argNumber(ctx, args[1]);
    if (isFormulaError(nv)) return nv;
    n = Math.floor(nv);
  }
  if (n < 0) return E("#VALUE!");
  return s.slice(0, n);
}

function fnRight(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length < 1 || args.length > 2) return E("#VALUE!");
  const s = argString(ctx, args[0]);
  if (isFormulaError(s)) return s;
  let n = 1;
  if (args.length === 2) {
    const nv = argNumber(ctx, args[1]);
    if (isFormulaError(nv)) return nv;
    n = Math.floor(nv);
  }
  if (n < 0) return E("#VALUE!");
  return n === 0 ? "" : s.slice(Math.max(0, s.length - n));
}

function fnMid(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 3) return E("#VALUE!");
  const s = argString(ctx, args[0]);
  if (isFormulaError(s)) return s;
  const startV = argNumber(ctx, args[1]);
  if (isFormulaError(startV)) return startV;
  const lenV = argNumber(ctx, args[2]);
  if (isFormulaError(lenV)) return lenV;
  const start = Math.floor(startV);
  const len = Math.floor(lenV);
  if (start < 1 || len < 0) return E("#VALUE!");
  return s.slice(start - 1, start - 1 + len);
}

function fnLen(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 1) return E("#VALUE!");
  const s = argString(ctx, args[0]);
  if (isFormulaError(s)) return s;
  return s.length;
}

function fnFind(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length < 2 || args.length > 3) return E("#VALUE!");
  const findText = argString(ctx, args[0]);
  if (isFormulaError(findText)) return findText;
  const within = argString(ctx, args[1]);
  if (isFormulaError(within)) return within;
  let start = 1;
  if (args.length === 3) {
    const sv = argNumber(ctx, args[2]);
    if (isFormulaError(sv)) return sv;
    start = Math.floor(sv);
  }
  if (start < 1 || start > within.length + 1) return E("#VALUE!");
  const idx = within.indexOf(findText, start - 1);
  if (idx < 0) return E("#VALUE!");
  return idx + 1;
}

function fnSearch(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length < 2 || args.length > 3) return E("#VALUE!");
  const findText = argString(ctx, args[0]);
  if (isFormulaError(findText)) return findText;
  const within = argString(ctx, args[1]);
  if (isFormulaError(within)) return within;
  let start = 1;
  if (args.length === 3) {
    const sv = argNumber(ctx, args[2]);
    if (isFormulaError(sv)) return sv;
    start = Math.floor(sv);
  }
  if (start < 1 || start > within.length + 1) return E("#VALUE!");
  // 不区分大小写并支持通配符：从 start 起逐位置尝试前缀匹配
  const regex = wildcardToRegExp(findText, false);
  for (let pos = start - 1; pos <= within.length; pos++) {
    if (regex.test(within.slice(pos))) return pos + 1;
  }
  return E("#VALUE!");
}

function fnSubstitute(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length < 3 || args.length > 4) return E("#VALUE!");
  const text = argString(ctx, args[0]);
  if (isFormulaError(text)) return text;
  const oldText = argString(ctx, args[1]);
  if (isFormulaError(oldText)) return oldText;
  const newText = argString(ctx, args[2]);
  if (isFormulaError(newText)) return newText;
  if (oldText === "") return text;
  if (args.length === 3) return text.split(oldText).join(newText);
  const instV = argNumber(ctx, args[3]);
  if (isFormulaError(instV)) return instV;
  const inst = Math.floor(instV);
  if (inst < 1) return E("#VALUE!");
  let count = 0;
  let pos = 0;
  let out = "";
  for (;;) {
    const idx = text.indexOf(oldText, pos);
    if (idx < 0) {
      out += text.slice(pos);
      break;
    }
    count++;
    if (count === inst) {
      out += text.slice(pos, idx) + newText + text.slice(idx + oldText.length);
      break;
    }
    out += text.slice(pos, idx) + oldText;
    pos = idx + oldText.length;
  }
  return out;
}

function fnReplace(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 4) return E("#VALUE!");
  const text = argString(ctx, args[0]);
  if (isFormulaError(text)) return text;
  const startV = argNumber(ctx, args[1]);
  if (isFormulaError(startV)) return startV;
  const lenV = argNumber(ctx, args[2]);
  if (isFormulaError(lenV)) return lenV;
  const newText = argString(ctx, args[3]);
  if (isFormulaError(newText)) return newText;
  const start = Math.floor(startV);
  const len = Math.floor(lenV);
  if (start < 1 || len < 0) return E("#VALUE!");
  return text.slice(0, start - 1) + newText + text.slice(start - 1 + len);
}

function fnTrim(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 1) return E("#VALUE!");
  const s = argString(ctx, args[0]);
  if (isFormulaError(s)) return s;
  // Excel TRIM 仅处理 ASCII 空格：去首尾并压缩连续空格为单个
  return s.replace(/ +/g, " ").replace(/^ | $/g, "");
}

function fnUpper(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 1) return E("#VALUE!");
  const s = argString(ctx, args[0]);
  if (isFormulaError(s)) return s;
  return s.toUpperCase();
}

function fnLower(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 1) return E("#VALUE!");
  const s = argString(ctx, args[0]);
  if (isFormulaError(s)) return s;
  return s.toLowerCase();
}

function fnProper(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 1) return E("#VALUE!");
  const s = argString(ctx, args[0]);
  if (isFormulaError(s)) return s;
  let out = "";
  let prevIsLetter = false;
  for (const ch of s) {
    const isLetter = /[A-Za-z]/.test(ch);
    if (isLetter) out += prevIsLetter ? ch.toLowerCase() : ch.toUpperCase();
    else out += ch;
    prevIsLetter = isLetter;
  }
  return out;
}

function fnConcat(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  let out = "";
  for (const node of args) {
    const v = ctx.evalNode(node);
    if (isFormulaError(v)) return v;
    if (isFormulaMatrix(v)) {
      for (const row of v.rows) {
        for (const cell of row) {
          if (isFormulaError(cell)) return cell;
          const s = toStringValue(cell);
          if (isFormulaError(s)) return s;
          out += s;
        }
      }
    } else {
      const s = toStringValue(v);
      if (isFormulaError(s)) return s;
      out += s;
    }
  }
  return out;
}

function fnTextJoin(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length < 3) return E("#VALUE!");
  const delim = argString(ctx, args[0]);
  if (isFormulaError(delim)) return delim;
  const ignoreRaw = argScalar(ctx, args[1]);
  if (isFormulaError(ignoreRaw)) return ignoreRaw;
  const ignoreEmpty = toBoolValue(ignoreRaw);
  if (isFormulaError(ignoreEmpty)) return ignoreEmpty;
  const parts: string[] = [];
  const pushCell = (cell: FormulaScalar): FormulaErrorCode | null => {
    if (isFormulaError(cell)) return cell.error;
    if (cell === null || cell === "") {
      if (!ignoreEmpty) parts.push("");
      return null;
    }
    const s = toStringValue(cell);
    if (isFormulaError(s)) return s.error;
    parts.push(s);
    return null;
  };
  for (let k = 2; k < args.length; k++) {
    const v = ctx.evalNode(args[k]);
    if (isFormulaError(v)) return v;
    if (isFormulaMatrix(v)) {
      for (const row of v.rows) {
        for (const cell of row) {
          const err = pushCell(cell);
          if (err) return E(err);
        }
      }
    } else {
      const err = pushCell(v);
      if (err) return E(err);
    }
  }
  return parts.join(delim);
}

function formatValueByFormat(value: number, fmt: string, date1904: boolean): string {
  if (fmt === "") return formatGeneral(value);
  if (isDateStyleFormat(fmt)) return formatSerialDate(value, fmt, date1904);
  if (/[0#?]/.test(fmt) || fmt.includes("%") || /[eE][+-]0+/.test(fmt)) return formatNumberText(value, fmt);
  return formatGeneral(value);
}

function fnText(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 2) return E("#VALUE!");
  const v = argScalar(ctx, args[0]);
  if (isFormulaError(v)) return v;
  const fmt = argString(ctx, args[1]);
  if (isFormulaError(fmt)) return fmt;
  if (fmt === "@") {
    const s = toStringValue(v);
    return isFormulaError(s) ? s : s;
  }
  if (typeof v === "string") {
    // 文本值：数字文本可套用数字格式；否则原样返回
    const n = parseNumericText(v);
    if (isFormulaError(n)) return v;
    return formatValueByFormat(n, fmt, ctx.date1904);
  }
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  const num = v === null ? 0 : v;
  return formatValueByFormat(num, fmt, ctx.date1904);
}

function fnValue(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 1) return E("#VALUE!");
  const v = argScalar(ctx, args[0]);
  if (isFormulaError(v)) return v;
  if (typeof v === "number") return v;
  if (v === null) return 0;
  if (typeof v === "string") return parseNumericText(v);
  return E("#VALUE!");
}

// ---------------------------------------------------------------------------
// 查找与引用函数
// ---------------------------------------------------------------------------

/** 近似/精确匹配时的单元格与查找值比较：类型不同或空单元格返回 null（不可比） */
function compareLookup(cell: FormulaScalar, lookup: FormulaScalar): number | null {
  if (isFormulaError(cell) || isFormulaError(lookup)) return null;
  if (cell === null || cell === "") return null;
  if (typeof lookup === "number") {
    if (typeof cell === "number") return cmpNumbers(cell, lookup);
    return null;
  }
  if (typeof lookup === "string") {
    if (typeof cell === "string") return cmpText(cell, lookup);
    return null;
  }
  if (typeof lookup === "boolean") {
    if (typeof cell === "boolean") return cell === lookup ? 0 : cell ? 1 : -1;
    return null;
  }
  return null;
}

/** 精确匹配（文本不区分大小写并支持通配符） */
function exactSearch(values: FormulaScalar[], lookup: FormulaScalar): number {
  for (let i = 0; i < values.length; i++) {
    const cell = values[i];
    if (isFormulaError(cell) || isFormulaError(lookup)) continue;
    if (lookup === null) {
      if (cell === null) return i;
      continue;
    }
    if (typeof lookup === "string") {
      if (typeof cell === "string" && wildcardMatch(lookup, cell)) return i;
      continue;
    }
    if (typeof lookup === "number") {
      if (typeof cell === "number" && cell === lookup) return i;
      continue;
    }
    if (typeof lookup === "boolean") {
      if (typeof cell === "boolean" && cell === lookup) return i;
    }
  }
  return -1;
}

/** 升序近似匹配：返回最后一个 <= lookup 的位置，无则 -1 */
function approximateAscending(values: FormulaScalar[], lookup: FormulaScalar): number {
  let best = -1;
  for (let i = 0; i < values.length; i++) {
    const cmp = compareLookup(values[i], lookup);
    if (cmp === null) continue;
    if (cmp <= 0) best = i;
  }
  return best;
}

/** 降序近似匹配：返回最后一个 >= lookup 的位置，无则 -1 */
function approximateDescending(values: FormulaScalar[], lookup: FormulaScalar): number {
  let best = -1;
  for (let i = 0; i < values.length; i++) {
    const cmp = compareLookup(values[i], lookup);
    if (cmp === null) continue;
    if (cmp >= 0) best = i;
  }
  return best;
}

function fnVlookup(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length < 3 || args.length > 4) return E("#VALUE!");
  const lookup = argScalar(ctx, args[0]);
  if (isFormulaError(lookup)) return lookup;
  const table = evalToMatrix(ctx, args[1]);
  if (isFormulaError(table)) return table;
  const colNum = argNumber(ctx, args[2]);
  if (isFormulaError(colNum)) return colNum;
  const colIdx = Math.trunc(colNum);
  const cols = table.rows.length > 0 ? table.rows[0].length : 0;
  if (colIdx < 1) return E("#VALUE!");
  if (colIdx > cols) return E("#REF!");
  let approx = true;
  if (args.length === 4) {
    const rv = argBool(ctx, args[3]);
    if (isFormulaError(rv)) return rv;
    approx = rv;
  }
  const firstCol = table.rows.map(r => r[0] ?? null);
  const idx = approx ? approximateAscending(firstCol, lookup) : exactSearch(firstCol, lookup);
  if (idx < 0) return E("#N/A");
  return table.rows[idx][colIdx - 1] ?? null;
}

function fnHlookup(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length < 3 || args.length > 4) return E("#VALUE!");
  const lookup = argScalar(ctx, args[0]);
  if (isFormulaError(lookup)) return lookup;
  const table = evalToMatrix(ctx, args[1]);
  if (isFormulaError(table)) return table;
  const rowNum = argNumber(ctx, args[2]);
  if (isFormulaError(rowNum)) return rowNum;
  const rowIdx = Math.trunc(rowNum);
  const rows = table.rows.length;
  if (rowIdx < 1) return E("#VALUE!");
  if (rowIdx > rows) return E("#REF!");
  let approx = true;
  if (args.length === 4) {
    const rv = argBool(ctx, args[3]);
    if (isFormulaError(rv)) return rv;
    approx = rv;
  }
  const firstRow = table.rows[0] ?? [];
  const idx = approx ? approximateAscending(firstRow, lookup) : exactSearch(firstRow, lookup);
  if (idx < 0) return E("#N/A");
  return table.rows[rowIdx - 1]?.[idx] ?? null;
}

function fnLookup(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length < 2 || args.length > 3) return E("#VALUE!");
  const lookup = argScalar(ctx, args[0]);
  if (isFormulaError(lookup)) return lookup;
  let lookupVec: FormulaScalar[];
  let resultVec: FormulaScalar[];
  if (args.length === 2) {
    // 数组形式：lookup(array)；宽矩阵用首行查找、末行返回；否则首列查找、末列返回
    const arr = evalToMatrix(ctx, args[1]);
    if (isFormulaError(arr)) return arr;
    const rows = arr.rows.length;
    const cols = rows > 0 ? arr.rows[0].length : 0;
    if (rows === 0 || cols === 0) return E("#N/A");
    if (cols > rows) {
      lookupVec = arr.rows[0];
      resultVec = arr.rows[rows - 1];
    } else {
      lookupVec = arr.rows.map(r => r[0] ?? null);
      resultVec = arr.rows.map(r => r[cols - 1] ?? null);
    }
  } else {
    const lv = evalToMatrix(ctx, args[1]);
    if (isFormulaError(lv)) return lv;
    const rv = evalToMatrix(ctx, args[2]);
    if (isFormulaError(rv)) return rv;
    lookupVec = flattenMatrix(lv);
    resultVec = flattenMatrix(rv);
  }
  const idx = approximateAscending(lookupVec, lookup);
  if (idx < 0) return E("#N/A");
  return resultVec[idx] ?? null;
}

function subRangeMatrix(rows: FormulaScalar[][], ref: FormulaMatrix["ref"], dr1: number, dc1: number, dr2: number, dc2: number): FormulaMatrix {
  if (!ref) return { matrix: true, rows };
  return {
    matrix: true,
    rows,
    ref: { sheet: ref.sheet, r1: ref.r1 + dr1, c1: ref.c1 + dc1, r2: ref.r1 + dr2, c2: ref.c1 + dc2 }
  };
}

function fnIndex(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length < 2 || args.length > 3) return E("#VALUE!");
  const v = ctx.evalNode(args[0]);
  let m: FormulaMatrix;
  if (isFormulaMatrix(v)) m = v;
  else if (isFormulaError(v)) return v;
  else m = { matrix: true, rows: [[v]] };
  const rowV = argNumber(ctx, args[1]);
  if (isFormulaError(rowV)) return rowV;
  let row = Math.trunc(rowV);
  let col = 1;
  if (args.length === 3) {
    const colV = argNumber(ctx, args[2]);
    if (isFormulaError(colV)) return colV;
    col = Math.trunc(colV);
  }
  if (row < 0 || col < 0) return E("#VALUE!");
  const rows = m.rows.length;
  const cols = rows > 0 ? m.rows[0].length : 0;
  if (rows === 0 || cols === 0) return E("#REF!");
  if (row === 0 && col === 0) return m;
  if (row === 0) {
    if (col > cols) return E("#REF!");
    const outRows = m.rows.map(r => [r[col - 1] ?? null]);
    return subRangeMatrix(outRows, m.ref, 0, col - 1, rows - 1, col - 1);
  }
  if (col === 0) {
    if (row > rows) return E("#REF!");
    const outRows = [(m.rows[row - 1] ?? []).slice()];
    return subRangeMatrix(outRows, m.ref, row - 1, 0, row - 1, cols - 1);
  }
  if (row > rows || col > cols) return E("#REF!");
  return m.rows[row - 1][col - 1] ?? null;
}

function fnMatch(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length < 2 || args.length > 3) return E("#VALUE!");
  const lookup = argScalar(ctx, args[0]);
  if (isFormulaError(lookup)) return lookup;
  const arr = evalToMatrix(ctx, args[1]);
  if (isFormulaError(arr)) return arr;
  const rows = arr.rows.length;
  const cols = rows > 0 ? arr.rows[0].length : 0;
  if (rows > 1 && cols > 1) return E("#N/A");
  const values = flattenMatrix(arr);
  let mode = 1;
  if (args.length === 3) {
    const mv = argNumber(ctx, args[2]);
    if (isFormulaError(mv)) return mv;
    mode = Math.trunc(mv);
  }
  let idx: number;
  if (mode === 0) idx = exactSearch(values, lookup);
  else if (mode > 0) idx = approximateAscending(values, lookup);
  else idx = approximateDescending(values, lookup);
  if (idx < 0) return E("#N/A");
  return idx + 1;
}

/** 取引用类节点（或其求值结果）的左上角 0 基坐标 */
function refTopLeft(ctx: FnContext, node: FormulaNode): { row: number; col: number } | ReturnType<typeof formulaError> {
  switch (node.type) {
    case "ref":
      return { row: node.row, col: node.col };
    case "range":
      return { row: node.r1, col: node.c1 };
    case "fullCol":
      return { row: 0, col: node.c1 };
    case "fullRow":
      return { row: node.r1, col: 0 };
    case "colRef":
      return { row: 0, col: node.col };
    default: {
      const v = ctx.evalNode(node);
      if (isFormulaMatrix(v) && v.ref) return { row: v.ref.r1, col: v.ref.c1 };
      return E("#VALUE!");
    }
  }
}

function fnRow(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length > 1) return E("#VALUE!");
  if (args.length === 0) return ctx.at.row + 1;
  const tl = refTopLeft(ctx, args[0]);
  if (isFormulaError(tl)) return tl;
  return tl.row + 1;
}

function fnColumn(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length > 1) return E("#VALUE!");
  if (args.length === 0) return ctx.at.col + 1;
  const tl = refTopLeft(ctx, args[0]);
  if (isFormulaError(tl)) return tl;
  return tl.col + 1;
}

function fnRows(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 1) return E("#VALUE!");
  const node = args[0];
  if (node.type === "range") return node.r2 - node.r1 + 1;
  if (node.type === "fullRow") return node.r2 - node.r1 + 1;
  if (node.type === "fullCol") return MAX_ROW_EXCEL;
  if (node.type === "ref") return 1;
  const v = ctx.evalNode(node);
  if (isFormulaError(v)) return v;
  if (isFormulaMatrix(v)) return v.rows.length;
  return 1;
}

function fnColumns(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 1) return E("#VALUE!");
  const node = args[0];
  if (node.type === "range") return node.c2 - node.c1 + 1;
  if (node.type === "fullCol") return node.c2 - node.c1 + 1;
  if (node.type === "fullRow") return MAX_COL_EXCEL;
  if (node.type === "ref") return 1;
  const v = ctx.evalNode(node);
  if (isFormulaError(v)) return v;
  if (isFormulaMatrix(v)) return v.rows.length > 0 ? v.rows[0].length : 0;
  return 1;
}

interface OffsetBase {
  sheet: string;
  r1: number;
  c1: number;
  height: number;
  width: number;
}

function offsetBase(ctx: FnContext, node: FormulaNode): OffsetBase | ReturnType<typeof formulaError> {
  switch (node.type) {
    case "ref": {
      const sheet = resolveSheetName(ctx.host, node.sheet, ctx.at.sheet);
      if (isFormulaError(sheet)) return sheet;
      return { sheet, r1: node.row, c1: node.col, height: 1, width: 1 };
    }
    case "range": {
      const sheet = resolveSheetName(ctx.host, node.sheet, ctx.at.sheet);
      if (isFormulaError(sheet)) return sheet;
      return { sheet, r1: node.r1, c1: node.c1, height: node.r2 - node.r1 + 1, width: node.c2 - node.c1 + 1 };
    }
    case "fullCol": {
      const sheet = resolveSheetName(ctx.host, node.sheet, ctx.at.sheet);
      if (isFormulaError(sheet)) return sheet;
      const ub = safeBounds(ctx.host, sheet);
      const height = Math.max(1, Math.min(MAX_ROW_EXCEL, ub.maxRow + 1));
      return { sheet, r1: 0, c1: node.c1, height, width: node.c2 - node.c1 + 1 };
    }
    case "fullRow": {
      const sheet = resolveSheetName(ctx.host, node.sheet, ctx.at.sheet);
      if (isFormulaError(sheet)) return sheet;
      const ub = safeBounds(ctx.host, sheet);
      const width = Math.max(1, Math.min(MAX_COL_EXCEL, ub.maxCol + 1));
      return { sheet, r1: node.r1, c1: 0, height: node.r2 - node.r1 + 1, width };
    }
    default: {
      const v = ctx.evalNode(node);
      if (isFormulaMatrix(v) && v.ref) {
        return {
          sheet: v.ref.sheet,
          r1: v.ref.r1,
          c1: v.ref.c1,
          height: v.ref.r2 - v.ref.r1 + 1,
          width: v.ref.c2 - v.ref.c1 + 1
        };
      }
      return E("#REF!");
    }
  }
}

function fnOffset(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length < 3 || args.length > 5) return E("#VALUE!");
  const base = offsetBase(ctx, args[0]);
  if (isFormulaError(base)) return base;
  const drV = argNumber(ctx, args[1]);
  if (isFormulaError(drV)) return drV;
  const dcV = argNumber(ctx, args[2]);
  if (isFormulaError(dcV)) return dcV;
  const dr = Math.trunc(drV);
  const dc = Math.trunc(dcV);
  let h = base.height;
  let w = base.width;
  if (args.length >= 4) {
    const hv = argNumber(ctx, args[3]);
    if (isFormulaError(hv)) return hv;
    h = Math.trunc(hv);
  }
  if (args.length === 5) {
    const wv = argNumber(ctx, args[4]);
    if (isFormulaError(wv)) return wv;
    w = Math.trunc(wv);
  }
  if (h < 1 || w < 1) return E("#REF!");
  const r1 = base.r1 + dr;
  const c1 = base.c1 + dc;
  if (r1 < 0 || c1 < 0 || r1 + h > MAX_ROW_EXCEL || c1 + w > MAX_COL_EXCEL) return E("#REF!");
  const rows: FormulaScalar[][] = [];
  for (let r = r1; r < r1 + h; r++) {
    const row: FormulaScalar[] = [];
    for (let c = c1; c < c1 + w; c++) {
      let v: FormulaScalar = null;
      try {
        v = ctx.host.getCell(base.sheet, r, c) ?? null;
      } catch {
        v = null;
      }
      row.push(v);
    }
    rows.push(row);
  }
  return {
    matrix: true,
    rows,
    ref: { sheet: base.sheet, r1, c1, r2: r1 + h - 1, c2: c1 + w - 1 }
  };
}

// ---------------------------------------------------------------------------
// 日期函数（纯 UTC 计算，避免时区漂移）
// ---------------------------------------------------------------------------

function fnToday(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 0) return E("#VALUE!");
  const now = ctx.now();
  const serial = dateToSerial(makeUtcDate(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()), ctx.date1904);
  return Math.floor(serial);
}

function fnNow(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 0) return E("#VALUE!");
  const now = ctx.now();
  return dateToSerial(
    makeUtcDate(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
      now.getUTCHours(),
      now.getUTCMinutes(),
      now.getUTCSeconds()
    ),
    ctx.date1904
  );
}

function fnDate(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 3) return E("#VALUE!");
  const yV = argNumber(ctx, args[0]);
  if (isFormulaError(yV)) return yV;
  const mV = argNumber(ctx, args[1]);
  if (isFormulaError(mV)) return mV;
  const dV = argNumber(ctx, args[2]);
  if (isFormulaError(dV)) return dV;
  let year = Math.trunc(yV);
  const month = Math.trunc(mV);
  const day = Math.trunc(dV);
  if (year < 0 || year >= 10000) return E("#NUM!");
  // Excel 规则：0..1899 年自动加 1900
  if (year < 1900) year += 1900;
  const totalMonths = year * 12 + (month - 1);
  const yy = Math.floor(totalMonths / 12);
  const mm = totalMonths - yy * 12;
  if (yy < 0 || yy >= 10000) return E("#NUM!");
  // 1900 系统虚构的 1900-02-29 = 序列 60
  if (!ctx.date1904 && yy === 1900 && mm === 1 && day === 29) return 60;
  // makeUtcDate 的日参数允许进位/借位（day 可为 0、32 等）
  const dt = makeUtcDate(yy, mm, day);
  const serial = dateToSerial(dt, ctx.date1904);
  if (serial < 0) return E("#NUM!");
  return Math.floor(serial);
}

function fnDatePart(ctx: FnContext, args: FormulaNode[], part: "year" | "month" | "day"): FormulaValue {
  if (args.length !== 1) return E("#VALUE!");
  const n = argNumber(ctx, args[0]);
  if (isFormulaError(n)) return n;
  if (n < 0) return E("#NUM!");
  const p = serialToParts(n, ctx.date1904);
  if (part === "year") return p.year;
  if (part === "month") return p.month;
  return p.day;
}

function fnWeekday(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length < 1 || args.length > 2) return E("#VALUE!");
  const n = argNumber(ctx, args[0]);
  if (isFormulaError(n)) return n;
  if (n < 0) return E("#NUM!");
  let type = 1;
  if (args.length === 2) {
    const t = argNumber(ctx, args[1]);
    if (isFormulaError(t)) return t;
    type = Math.trunc(t);
  }
  const wd = serialToParts(n, ctx.date1904).weekday; // 0=周日 .. 6=周六
  switch (type) {
    case 1:
      return wd + 1;
    case 2:
      return ((wd + 6) % 7) + 1;
    case 3:
      return (wd + 6) % 7;
    default:
      if (type >= 11 && type <= 17) return ((wd + 7 - ((type - 10) % 7)) % 7) + 1;
      return E("#NUM!");
  }
}

function fnEdate(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 2) return E("#VALUE!");
  const n = argNumber(ctx, args[0]);
  if (isFormulaError(n)) return n;
  if (n < 0) return E("#NUM!");
  const mV = argNumber(ctx, args[1]);
  if (isFormulaError(mV)) return mV;
  const months = Math.trunc(mV);
  const p = serialToParts(Math.floor(n), ctx.date1904);
  const total = p.year * 12 + (p.month - 1) + months;
  const y = Math.floor(total / 12);
  const m = total - y * 12 + 1; // 1 基月份
  if (y < 0 || y >= 10000) return E("#NUM!");
  const day = Math.min(p.day, daysInMonth(y, m));
  const serial = partsToSerial(y, m - 1, day, ctx.date1904);
  if (serial < 0) return E("#NUM!");
  return Math.floor(serial);
}

// ---------------------------------------------------------------------------
// 信息函数
// ---------------------------------------------------------------------------

function fnIsBlank(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 1) return E("#VALUE!");
  // ISBLANK 仅对空单元格（null）为 TRUE，空串 "" 为 FALSE
  return argScalar(ctx, args[0]) === null;
}

function fnIsNumber(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 1) return E("#VALUE!");
  return typeof argScalar(ctx, args[0]) === "number";
}

function fnIsText(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 1) return E("#VALUE!");
  return typeof argScalar(ctx, args[0]) === "string";
}

function fnIsError(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 1) return E("#VALUE!");
  return isFormulaError(argScalar(ctx, args[0]));
}

function fnIsErr(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 1) return E("#VALUE!");
  const v = argScalar(ctx, args[0]);
  return isFormulaError(v) && v.error !== "#N/A";
}

function fnIsNa(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 1) return E("#VALUE!");
  const v = argScalar(ctx, args[0]);
  return isFormulaError(v) && v.error === "#N/A";
}

function fnNa(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 0) return E("#VALUE!");
  return E("#N/A");
}

function fnTrue(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 0) return E("#VALUE!");
  return true;
}

function fnFalse(ctx: FnContext, args: FormulaNode[]): FormulaValue {
  if (args.length !== 0) return E("#VALUE!");
  return false;
}

// ---------------------------------------------------------------------------
// 函数表（键为大写名称）
// ---------------------------------------------------------------------------

export const FUNCTIONS: Record<string, FormulaFunction> = {
  // 数学 / 统计
  SUM: fnSum,
  SUMIF: fnSumIf,
  SUMIFS: fnSumIfs,
  SUMPRODUCT: fnSumProduct,
  AVERAGE: fnAverage,
  AVERAGEIF: fnAverageIf,
  AVERAGEIFS: fnAverageIfs,
  COUNT: fnCount,
  COUNTA: fnCountA,
  COUNTBLANK: fnCountBlank,
  COUNTIF: fnCountIf,
  COUNTIFS: fnCountIfs,
  MAX: fnMax,
  MIN: fnMin,
  MEDIAN: fnMedian,
  LARGE: (ctx, args) => fnLargeSmall(ctx, args, true),
  SMALL: (ctx, args) => fnLargeSmall(ctx, args, false),
  ROUND: (ctx, args) => fnRound(ctx, args, "half"),
  ROUNDUP: (ctx, args) => fnRound(ctx, args, "up"),
  ROUNDDOWN: (ctx, args) => fnRound(ctx, args, "down"),
  INT: fnInt,
  TRUNC: fnTrunc,
  MOD: fnMod,
  ABS: fnAbs,
  SQRT: fnSqrt,
  POWER: fnPower,
  EXP: fnExp,
  LN: fnLn,
  LOG: fnLog,
  LOG10: fnLog10,
  SIGN: fnSign,
  CEILING: fnCeiling,
  FLOOR: fnFloor,
  PRODUCT: fnProduct,
  RANK: fnRank,

  // 逻辑
  IF: fnIf,
  IFS: fnIfs,
  IFERROR: (ctx, args) => fnIfErrorLike(ctx, args, false),
  IFNA: (ctx, args) => fnIfErrorLike(ctx, args, true),
  AND: fnAnd,
  OR: fnOr,
  NOT: fnNot,
  XOR: fnXor,
  CHOOSE: fnChoose,

  // 文本
  LEFT: fnLeft,
  RIGHT: fnRight,
  MID: fnMid,
  LEN: fnLen,
  FIND: fnFind,
  SEARCH: fnSearch,
  SUBSTITUTE: fnSubstitute,
  REPLACE: fnReplace,
  TRIM: fnTrim,
  UPPER: fnUpper,
  LOWER: fnLower,
  PROPER: fnProper,
  CONCAT: fnConcat,
  CONCATENATE: fnConcat,
  TEXTJOIN: fnTextJoin,
  TEXT: fnText,
  VALUE: fnValue,

  // 查找
  VLOOKUP: fnVlookup,
  HLOOKUP: fnHlookup,
  LOOKUP: fnLookup,
  INDEX: fnIndex,
  MATCH: fnMatch,
  ROW: fnRow,
  COLUMN: fnColumn,
  ROWS: fnRows,
  COLUMNS: fnColumns,
  OFFSET: fnOffset,

  // 日期
  TODAY: fnToday,
  NOW: fnNow,
  DATE: fnDate,
  YEAR: (ctx, args) => fnDatePart(ctx, args, "year"),
  MONTH: (ctx, args) => fnDatePart(ctx, args, "month"),
  DAY: (ctx, args) => fnDatePart(ctx, args, "day"),
  WEEKDAY: fnWeekday,
  EDATE: fnEdate,

  // 信息
  ISBLANK: fnIsBlank,
  ISNUMBER: fnIsNumber,
  ISTEXT: fnIsText,
  ISERROR: fnIsError,
  ISERR: fnIsErr,
  ISNA: fnIsNa,
  NA: fnNa,
  TRUE: fnTrue,
  FALSE: fnFalse
};
