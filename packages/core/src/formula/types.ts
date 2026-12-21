// Excel 公式引擎：公共类型、错误值与 AST 节点定义
// 说明：本模块为纯数据与类型，不依赖 DOM 与任何第三方库。

export type FormulaErrorCode = "#NULL!" | "#DIV/0!" | "#VALUE!" | "#REF!" | "#NAME?" | "#NUM!" | "#N/A";

export interface FormulaError {
  readonly error: FormulaErrorCode;
  readonly isFormulaError: true;
}

export type FormulaScalar = number | string | boolean | null | FormulaError;

/** 单元格区域引用：0 基、闭区间、r1<=r2、c1<=c2 */
export interface CellRangeRef {
  sheet: string;
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

export interface FormulaMatrix {
  readonly matrix: true;
  rows: FormulaScalar[][];
  ref?: CellRangeRef;
}

export type FormulaValue = FormulaScalar | FormulaMatrix;

// 缓存 7 种错误单例，避免高频创建对象
const ERROR_POOL: Record<FormulaErrorCode, FormulaError> = {
  "#NULL!": { error: "#NULL!", isFormulaError: true },
  "#DIV/0!": { error: "#DIV/0!", isFormulaError: true },
  "#VALUE!": { error: "#VALUE!", isFormulaError: true },
  "#REF!": { error: "#REF!", isFormulaError: true },
  "#NAME?": { error: "#NAME?", isFormulaError: true },
  "#NUM!": { error: "#NUM!", isFormulaError: true },
  "#N/A": { error: "#N/A", isFormulaError: true }
};

export function formulaError(code: FormulaErrorCode): FormulaError {
  return ERROR_POOL[code] ?? { error: code, isFormulaError: true };
}

export function isFormulaError(v: unknown): v is FormulaError {
  return (
    typeof v === "object" &&
    v !== null &&
    (v as { isFormulaError?: unknown }).isFormulaError === true &&
    typeof (v as { error?: unknown }).error === "string"
  );
}

export function isFormulaMatrix(v: unknown): v is FormulaMatrix {
  return (
    typeof v === "object" &&
    v !== null &&
    (v as { matrix?: unknown }).matrix === true &&
    Array.isArray((v as { rows?: unknown }).rows)
  );
}

/** 公式语法错误：仅 parseFormula 显式抛出 */
export class FormulaSyntaxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FormulaSyntaxError";
  }
}

export type BinaryOperator = "+" | "-" | "*" | "/" | "^" | "&" | "=" | "<>" | "<" | ">" | "<=" | ">=";

export type UnaryOperator = "+" | "-" | "%";

export interface NumNode {
  readonly type: "num";
  readonly value: number;
  /** 原始字面量文本（用于区分 1 与 1.0 这类整行引用判定） */
  readonly raw?: string;
}

export interface StrNode {
  readonly type: "str";
  readonly value: string;
}

export interface BoolNode {
  readonly type: "bool";
  readonly value: boolean;
}

export interface ErrNode {
  readonly type: "err";
  readonly error: FormulaErrorCode;
}

/** 单个单元格引用（0 基） */
export interface RefNode {
  readonly type: "ref";
  sheet?: string;
  row: number;
  col: number;
  rowAbs: boolean;
  colAbs: boolean;
}

/** 矩形区域引用（0 基、闭区间、已归一化 r1<=r2、c1<=c2） */
export interface RangeNode {
  readonly type: "range";
  sheet?: string;
  r1: number;
  c1: number;
  r2: number;
  c2: number;
  r1Abs: boolean;
  c1Abs: boolean;
  r2Abs: boolean;
  c2Abs: boolean;
}

/** 整列引用端点（仅出现在 A:B / $A:$B 的解析中间态） */
export interface ColRefNode {
  readonly type: "colRef";
  sheet?: string;
  col: number;
  colAbs: boolean;
}

/** 整行引用端点（仅出现在 1:1 / $1:$3 的解析中间态） */
export interface RowRefNode {
  readonly type: "rowRef";
  row: number;
  rowAbs: boolean;
}

export interface NameNode {
  readonly type: "name";
  name: string;
}

export interface CallNode {
  readonly type: "call";
  name: string;
  args: FormulaNode[];
}

export interface UnaryNode {
  readonly type: "unary";
  op: UnaryOperator;
  operand: FormulaNode;
}

export interface BinaryNode {
  readonly type: "binary";
  op: BinaryOperator;
  left: FormulaNode;
  right: FormulaNode;
}

export interface ArrayNode {
  readonly type: "array";
  rows: FormulaNode[][];
}

/** 函数调用中的空参数，例如 IF(A1,,1) 的中间参数 */
export interface EmptyArgNode {
  readonly type: "emptyArg";
}

/** 整列引用：A:A 或 Sheet1!A:B（求值时按 usedBounds 裁剪） */
export interface FullColNode {
  readonly type: "fullCol";
  sheet?: string;
  c1: number;
  c2: number;
  c1Abs: boolean;
  c2Abs: boolean;
}

/** 整行引用：1:1（求值时按 usedBounds 裁剪） */
export interface FullRowNode {
  readonly type: "fullRow";
  sheet?: string;
  r1: number;
  r2: number;
  r1Abs: boolean;
  r2Abs: boolean;
}

export type FormulaNode =
  | NumNode
  | StrNode
  | BoolNode
  | ErrNode
  | RefNode
  | RangeNode
  | ColRefNode
  | RowRefNode
  | NameNode
  | CallNode
  | UnaryNode
  | BinaryNode
  | ArrayNode
  | EmptyArgNode
  | FullColNode
  | FullRowNode;

export interface FormulaHost {
  date1904?: boolean;
  sheetNames(): string[];
  /** 0 基读取单元格；空单元格返回 null；对越界/未知表不得抛异常，返回 null */
  getCell(sheet: string, r: number, c: number): FormulaScalar;
  /** 0 基含有效数据的最大行列 */
  usedBounds(sheet: string): { maxRow: number; maxCol: number };
  resolveName?(name: string, currentSheet: string): { source: string; sheet?: string } | FormulaScalar | undefined;
  now?(): Date;
}

/** 当前公式所在单元格（0 基） */
export interface EvalPosition {
  sheet: string;
  row: number;
  col: number;
}

export interface FormulaEngineOptions {
  onUnknownFunction?: (name: string) => void;
}
