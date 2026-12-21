// 公式求值器：AST 求值、名称解析、数组广播与 FormulaEngine 公开入口
// 错误处理约定：
// - parseFormula 是唯一显式抛出 FormulaSyntaxError 的入口；
// - FormulaEngine.evaluate / evaluateScalar 捕获 FormulaSyntaxError 后返回 #NAME?（非法公式视为未定义名称），
//   内部其它异常兜底返回 #VALUE!，绝不向调用方抛异常。
// - 循环引用由调用方（plugin-excel）通过 getCell 递归管理；本引擎不做单元格级循环检测。
import {
  BinaryOperator,
  EvalPosition,
  FormulaEngineOptions,
  FormulaHost,
  FormulaMatrix,
  FormulaNode,
  FormulaScalar,
  FormulaSyntaxError,
  FormulaValue,
  formulaError,
  isFormulaError,
  isFormulaMatrix
} from "./types";
import { parseFormula } from "./parse";
import { FUNCTIONS, FnContext, powExcel } from "./functions";
import {
  broadcast,
  compareScalars,
  mapUnary,
  MAX_COL_EXCEL,
  MAX_ROW_EXCEL,
  resolveSheetName,
  toNumber,
  toStringValue
} from "./coerce";

const MAX_NAME_DEPTH = 32;

class Evaluator implements FnContext {
  readonly date1904: boolean;

  constructor(
    readonly host: FormulaHost,
    readonly options: FormulaEngineOptions,
    readonly at: EvalPosition,
    /** 名称解析栈：父子求值器共享同一数组引用，用于检测循环名称与深度上限 */
    private readonly nameStack: string[] = []
  ) {
    this.date1904 = !!host.date1904;
  }

  now(): Date {
    try {
      if (this.host.now) {
        const d = this.host.now();
        if (d instanceof Date && !Number.isNaN(d.getTime())) return d;
      }
    } catch {
      // 宿主 now 实现异常时回退系统时间
    }
    return new Date();
  }

  evalArgs(nodes: FormulaNode[]): FormulaValue[] {
    return nodes.map(n => this.evalNode(n));
  }

  evalNode(node: FormulaNode): FormulaValue {
    switch (node.type) {
      case "num":
        return node.value;
      case "str":
        return node.value;
      case "bool":
        return node.value;
      case "err":
        return formulaError(node.error);
      case "emptyArg":
        // 空参数按空值处理（例如 IF(A1,,1) 的中间参数）
        return null;
      case "ref": {
        const sheet = resolveSheetName(this.host, node.sheet, this.at.sheet);
        if (isFormulaError(sheet)) return sheet;
        return this.readCell(sheet, node.row, node.col);
      }
      case "range": {
        const sheet = resolveSheetName(this.host, node.sheet, this.at.sheet);
        if (isFormulaError(sheet)) return sheet;
        return this.readRange(sheet, node.r1, node.c1, node.r2, node.c2);
      }
      case "fullCol": {
        const sheet = resolveSheetName(this.host, node.sheet, this.at.sheet);
        if (isFormulaError(sheet)) return sheet;
        const ub = this.safeBounds(sheet);
        const maxR = Math.max(0, Math.min(MAX_ROW_EXCEL - 1, ub.maxRow));
        const maxC = Math.max(0, Math.min(MAX_COL_EXCEL - 1, ub.maxCol));
        const c1 = Math.max(0, Math.min(node.c1, MAX_COL_EXCEL - 1));
        const c2 = Math.max(0, Math.min(node.c2, MAX_COL_EXCEL - 1));
        // 至少 1 列：列区间超出 usedBounds 时保留起始列单列
        let endC: number;
        if (c2 <= maxC) endC = c2;
        else endC = c1 > maxC ? c1 : maxC;
        return this.readRange(sheet, 0, c1, maxR, endC);
      }
      case "fullRow": {
        const sheet = resolveSheetName(this.host, node.sheet, this.at.sheet);
        if (isFormulaError(sheet)) return sheet;
        const ub = this.safeBounds(sheet);
        const maxR = Math.max(0, Math.min(MAX_ROW_EXCEL - 1, ub.maxRow));
        const maxC = Math.max(0, Math.min(MAX_COL_EXCEL - 1, ub.maxCol));
        const r1 = Math.max(0, Math.min(node.r1, MAX_ROW_EXCEL - 1));
        const r2 = Math.max(0, Math.min(node.r2, MAX_ROW_EXCEL - 1));
        // 至少 1 行：行区间超出 usedBounds 时保留起始行单行
        let endR: number;
        if (r2 <= maxR) endR = r2;
        else endR = r1 > maxR ? r1 : maxR;
        return this.readRange(sheet, r1, 0, endR, maxC);
      }
      case "colRef":
      case "rowRef":
        // 解析器应已拒绝不完整的区域端点，这里兜底返回 #REF!
        return formulaError("#REF!");
      case "name":
        return this.evalName(node.name);
      case "call": {
        const fn = FUNCTIONS[node.name.toUpperCase()];
        if (!fn) {
          try {
            this.options.onUnknownFunction?.(node.name);
          } catch {
            // 回调异常不影响公式求值
          }
          return formulaError("#NAME?");
        }
        try {
          return fn(this, node.args);
        } catch {
          // 函数内部异常兜底（参数个数错误等应为 #VALUE!，不抛出）
          return formulaError("#VALUE!");
        }
      }
      case "unary": {
        const v = this.evalNode(node.operand);
        const op = node.op;
        if (op === "%") {
          return mapUnary(v, x => {
            const n = toNumber(x);
            if (isFormulaError(n)) return n;
            return n / 100;
          });
        }
        return mapUnary(v, x => {
          const n = toNumber(x);
          if (isFormulaError(n)) return n;
          return op === "-" ? -n : n;
        });
      }
      case "binary":
        return this.evalBinary(node.op, node.left, node.right);
      case "array": {
        const rows = node.rows.map(row =>
          row.map(cell => {
            const v = this.evalNode(cell);
            if (isFormulaMatrix(v)) return formulaError("#VALUE!");
            return v;
          })
        );
        return { matrix: true, rows };
      }
      default:
        return formulaError("#VALUE!");
    }
  }

  private evalBinary(op: BinaryOperator, leftNode: FormulaNode, rightNode: FormulaNode): FormulaValue {
    const left = this.evalNode(leftNode);
    // 先左后右返回第一个遇到的错误
    if (isFormulaError(left)) return left;
    const right = this.evalNode(rightNode);
    if (isFormulaError(right)) return right;
    switch (op) {
      case "&":
        return broadcast(left, right, (x, y) => {
          const sx = toStringValue(x);
          if (isFormulaError(sx)) return sx;
          const sy = toStringValue(y);
          if (isFormulaError(sy)) return sy;
          return sx + sy;
        });
      case "=":
      case "<>":
      case "<":
      case ">":
      case "<=":
      case ">=":
        return broadcast(left, right, (x, y) => {
          const c = compareScalars(x, y);
          if (isFormulaError(c)) return c;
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
            default:
              return c >= 0;
          }
        });
      default:
        return broadcast(left, right, (x, y) => {
          const nx = toNumber(x);
          if (isFormulaError(nx)) return nx;
          const ny = toNumber(y);
          if (isFormulaError(ny)) return ny;
          if (op === "^") {
            const p = powExcel(nx, ny);
            return isFormulaError(p) ? p : p;
          }
          let res: number;
          if (op === "+") res = nx + ny;
          else if (op === "-") res = nx - ny;
          else if (op === "*") res = nx * ny;
          else {
            if (ny === 0) return formulaError("#DIV/0!");
            res = nx / ny;
          }
          if (!Number.isFinite(res)) return formulaError("#NUM!");
          return res;
        });
    }
  }

  private evalName(name: string): FormulaValue {
    let resolved: ReturnType<NonNullable<FormulaHost["resolveName"]>>;
    try {
      resolved = this.host.resolveName ? this.host.resolveName(name, this.at.sheet) : undefined;
    } catch {
      return formulaError("#NAME?");
    }
    if (resolved === undefined) return formulaError("#NAME?");
    if (isFormulaError(resolved)) return resolved;
    if (resolved !== null && typeof resolved === "object") {
      const def = resolved as { source: string; sheet?: string };
      if (typeof def.source !== "string") return formulaError("#NAME?");
      // 循环名称检测：同一名称（区分表）已在解析栈中，或超出深度上限 → #NAME?
      const key = `${(def.sheet ?? "").toLowerCase()}!${name.toLowerCase()}`;
      if (this.nameStack.includes(key) || this.nameStack.length >= MAX_NAME_DEPTH) {
        return formulaError("#NAME?");
      }
      let sheet = this.at.sheet;
      if (def.sheet !== undefined) {
        const resolvedSheet = resolveSheetName(this.host, def.sheet, this.at.sheet);
        if (isFormulaError(resolvedSheet)) return resolvedSheet;
        sheet = resolvedSheet;
      }
      let ast: FormulaNode;
      try {
        ast = parseFormula(def.source);
      } catch (e) {
        if (e instanceof FormulaSyntaxError) return formulaError("#NAME?");
        throw e;
      }
      this.nameStack.push(key);
      try {
        // 名称在指定表上求值；名称解析栈共享
        const subEvaluator = new Evaluator(
          this.host,
          this.options,
          { sheet, row: this.at.row, col: this.at.col },
          this.nameStack
        );
        return subEvaluator.evalNode(ast);
      } finally {
        this.nameStack.pop();
      }
    }
    // 解析到标量：数字/文本/布尔/空/错误直接使用
    return resolved as FormulaScalar;
  }

  private safeBounds(sheet: string): { maxRow: number; maxCol: number } {
    try {
      const b = this.host.usedBounds(sheet);
      if (b && typeof b.maxRow === "number" && typeof b.maxCol === "number") {
        return { maxRow: b.maxRow, maxCol: b.maxCol };
      }
    } catch {
      // 宿主异常时按空表处理
    }
    return { maxRow: -1, maxCol: -1 };
  }

  private readCell(sheet: string, r: number, c: number): FormulaScalar {
    if (r < 0 || c < 0 || r > MAX_ROW_EXCEL - 1 || c > MAX_COL_EXCEL - 1) return null;
    try {
      const v = this.host.getCell(sheet, r, c);
      return v === undefined ? null : v;
    } catch {
      return null;
    }
  }

  private readRange(sheet: string, r1: number, c1: number, r2: number, c2: number): FormulaMatrix {
    const rows: FormulaScalar[][] = [];
    for (let r = r1; r <= r2; r++) {
      const row: FormulaScalar[] = [];
      for (let c = c1; c <= c2; c++) row.push(this.readCell(sheet, r, c));
      rows.push(row);
    }
    return { matrix: true, rows, ref: { sheet, r1, c1, r2, c2 } };
  }
}

/**
 * 通用 Excel 公式引擎（阶段 E 核心模块）。
 * plugin-excel 通过 FormulaHost 提供单元格数据，按 FormulaEngine 公开 API 求值。
 */
export class FormulaEngine {
  constructor(
    private readonly host: FormulaHost,
    private readonly options: FormulaEngineOptions = {}
  ) {}

  /**
   * 求值入口：source 可为公式源文本（可带前导 '='）或已解析的 AST。
   * 语法错误（FormulaSyntaxError）在此捕获并返回 #NAME?；其它内部异常兜底返回 #VALUE!。
   */
  evaluate(source: string | FormulaNode, at: EvalPosition): FormulaValue {
    let node: FormulaNode;
    if (typeof source === "string") {
      try {
        node = parseFormula(source);
      } catch (e) {
        if (e instanceof FormulaSyntaxError) return formulaError("#NAME?");
        return formulaError("#NAME?");
      }
    } else {
      node = source;
    }
    try {
      const evaluator = new Evaluator(this.host, this.options, at);
      return evaluator.evalNode(node);
    } catch {
      return formulaError("#VALUE!");
    }
  }

  /** 标量求值入口：结果矩阵为 1x1 时取唯一元素，否则返回 #VALUE! */
  evaluateScalar(source: string | FormulaNode, at: EvalPosition): FormulaScalar {
    const v = this.evaluate(source, at);
    if (isFormulaMatrix(v)) {
      if (v.rows.length === 1 && v.rows[0].length === 1) return v.rows[0][0];
      return formulaError("#VALUE!");
    }
    return v;
  }
}
