// 公式引擎模块统一入口（阶段 E）
export {
  formulaError,
  isFormulaError,
  isFormulaMatrix,
  FormulaSyntaxError
} from "./types";
export type {
  FormulaErrorCode,
  FormulaError,
  FormulaScalar,
  CellRangeRef,
  FormulaMatrix,
  FormulaValue,
  BinaryOperator,
  UnaryOperator,
  NumNode,
  StrNode,
  BoolNode,
  ErrNode,
  RefNode,
  RangeNode,
  ColRefNode,
  RowRefNode,
  NameNode,
  CallNode,
  UnaryNode,
  BinaryNode,
  ArrayNode,
  EmptyArgNode,
  FullColNode,
  FullRowNode,
  FormulaNode,
  FormulaHost,
  EvalPosition,
  FormulaEngineOptions
} from "./types";

export { tokenize, columnLettersToIndex, columnIndexToLetters } from "./tokenize";
export type { Token, TokenType } from "./tokenize";

export { parseFormula, shiftFormulaAst } from "./parse";

export { FormulaEngine } from "./evaluate";

export { FUNCTIONS } from "./functions";
export type { FnContext, FormulaFunction } from "./functions";
