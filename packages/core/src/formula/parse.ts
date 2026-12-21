// 公式语法分析：递归下降解析 Excel 公式为 AST（FormulaNode）
// 运算符优先级（由低到高）：比较 < & < + - < * / < ^ < % < 一元 +/- < 区域 :
// 注意：一元 +/- 的优先级高于 ^（Excel 中 -2^2 = 4），因此 2^-1 通过右操作数允许一元实现。
import {
  BinaryOperator,
  FormulaNode,
  FormulaSyntaxError,
  UnaryOperator
} from "./types";
import { columnLettersToIndex, MAX_COL_INDEX, MAX_ROW_INDEX, tokenize, Token, TokenType } from "./tokenize";

const COLUMN_LETTERS_RE = /^[A-Za-z]{1,3}$/;
const ROW_NUMBER_RE = /^\d+$/;

/** 解析公式源文本：去除前导空白与一个前导 '=' 后解析；语法错误抛 FormulaSyntaxError */
export function parseFormula(source: string): FormulaNode {
  let text = source.trim();
  if (text.startsWith("=")) text = text.slice(1).trim();
  if (text === "") throw new FormulaSyntaxError("公式为空");
  const tokens = tokenize(text);
  const parser = new Parser(tokens);
  const node = parser.parseExpressionNode();
  if (!parser.isAtEnd()) {
    throw new FormulaSyntaxError(`公式末尾存在多余内容: ${parser.peekText()}`);
  }
  return node;
}

class Parser {
  private pos = 0;

  constructor(private readonly tokens: Token[]) {}

  peek(): Token {
    return this.tokens[this.pos];
  }

  peekText(): string {
    const t = this.peek();
    return t.text || t.type;
  }

  next(): Token {
    const t = this.tokens[this.pos];
    if (this.pos < this.tokens.length - 1) this.pos++;
    return t;
  }

  isAtEnd(): boolean {
    return this.peek().type === "eof";
  }

  expect(type: TokenType, message: string): Token {
    const t = this.peek();
    if (t.type !== type) throw new FormulaSyntaxError(message);
    return this.next();
  }

  parseExpressionNode(): FormulaNode {
    return this.parseComparison();
  }

  // 比较运算（左结合）
  private parseComparison(): FormulaNode {
    let left = this.parseConcat();
    while (this.peek().type === "op") {
      const text = this.peek().text;
      if (text !== "=" && text !== "<>" && text !== "<" && text !== ">" && text !== "<=" && text !== ">=") break;
      this.next();
      const right = this.parseConcat();
      left = { type: "binary", op: text as BinaryOperator, left, right };
    }
    return left;
  }

  // & 文本连接（左结合）
  private parseConcat(): FormulaNode {
    let left = this.parseAdditive();
    while (this.peek().type === "op" && this.peek().text === "&") {
      this.next();
      const right = this.parseAdditive();
      left = { type: "binary", op: "&", left, right };
    }
    return left;
  }

  // 加减（左结合）
  private parseAdditive(): FormulaNode {
    let left = this.parseMultiplicative();
    while (this.peek().type === "op" && (this.peek().text === "+" || this.peek().text === "-")) {
      const op = this.next().text as BinaryOperator;
      const right = this.parseMultiplicative();
      left = { type: "binary", op, left, right };
    }
    return left;
  }

  // 乘除（左结合）
  private parseMultiplicative(): FormulaNode {
    let left = this.parsePower();
    while (this.peek().type === "op" && (this.peek().text === "*" || this.peek().text === "/")) {
      const op = this.next().text as BinaryOperator;
      const right = this.parsePower();
      left = { type: "binary", op, left, right };
    }
    return left;
  }

  // 乘方（左结合，Excel 中 2^3^2 = 64）
  private parsePower(): FormulaNode {
    let left = this.parseUnary();
    while (this.peek().type === "op" && this.peek().text === "^") {
      this.next();
      const right = this.parseUnary();
      left = { type: "binary", op: "^", left, right };
    }
    return left;
  }

  // 一元正负号（优先级高于 ^）
  private parseUnary(): FormulaNode {
    const t = this.peek();
    if (t.type === "op" && (t.text === "+" || t.text === "-")) {
      this.next();
      const operand = this.parseUnary();
      return { type: "unary", op: t.text as UnaryOperator, operand };
    }
    return this.parsePostfix();
  }

  // 后缀 %（优先级低于一元正负号、高于 ^）
  private parsePostfix(): FormulaNode {
    let node = this.parseRange();
    while (this.peek().type === "op" && this.peek().text === "%") {
      this.next();
      node = { type: "unary", op: "%", operand: node };
    }
    return node;
  }

  // 区域运算符 :
  private parseRange(): FormulaNode {
    const left = this.parsePrimary();
    if (this.peek().type !== "colon") {
      if (left.type === "colRef" || left.type === "rowRef") {
        throw new FormulaSyntaxError("区域引用不完整（缺少冒号）");
      }
      return left;
    }
    this.next(); // 消费 ':'
    const right = this.parsePrimary();
    // 整行引用：两侧均为行号端点（1:1、1:3、$1:$3、1:$3）
    const lr = rowEndpointOf(left);
    const rr = rowEndpointOf(right);
    if (lr && rr) {
      const swap = lr.row > rr.row;
      return {
        type: "fullRow",
        r1: swap ? rr.row : lr.row,
        r2: swap ? lr.row : rr.row,
        r1Abs: swap ? rr.abs : lr.abs,
        r2Abs: swap ? lr.abs : rr.abs
      };
    }
    return combineRange(left, right);
  }

  // 主表达式：字面量、引用、名称、函数调用、括号、数组常量
  private parsePrimary(): FormulaNode {
    const tok = this.next();
    switch (tok.type) {
      case "num":
        return { type: "num", value: tok.num ?? 0, raw: tok.text };
      case "str":
        return { type: "str", value: tok.str ?? "" };
      case "bool": {
        // TRUE()/FALSE() 视作无参函数调用（与 TRUE/FALSE 字面量等价）
        if (this.peek().type === "lparen") {
          return this.parseCall(tok.bool ? "TRUE" : "FALSE");
        }
        return { type: "bool", value: !!tok.bool };
      }
      case "err":
        return { type: "err", error: tok.error! };
      case "cell": {
        // 形如 A1!B2：单元格形式的表名
        if (this.peek().type === "bang") {
          this.next();
          return this.parseSheetTarget(tok.text);
        }
        return { type: "ref", row: tok.row!, col: tok.col!, rowAbs: !!tok.rowAbs, colAbs: !!tok.colAbs };
      }
      case "colRef":
        return { type: "colRef", col: tok.col!, colAbs: !!tok.colAbs };
      case "rowRef":
        return { type: "rowRef", row: tok.row!, rowAbs: !!tok.rowAbs };
      case "ident": {
        if (this.peek().type === "bang") {
          this.next();
          return this.parseSheetTarget(tok.quoted ? tok.str ?? "" : tok.text);
        }
        if (tok.quoted) throw new FormulaSyntaxError("带引号表名后应为 !");
        if (this.peek().type === "lparen") return this.parseCall(tok.text);
        return { type: "name", name: tok.text };
      }
      case "lparen": {
        const inner = this.parseExpressionNode();
        this.expect("rparen", "缺少右括号 )");
        return inner;
      }
      case "lbrace":
        return this.parseArray();
      default:
        throw new FormulaSyntaxError(`意外的记号: ${tok.text || tok.type}`);
    }
  }

  // 解析 sheet! 之后的引用目标（单元格或整列端点）
  private parseSheetTarget(sheet: string): FormulaNode {
    const tok = this.next();
    if (tok.type === "cell") {
      return { type: "ref", sheet, row: tok.row!, col: tok.col!, rowAbs: !!tok.rowAbs, colAbs: !!tok.colAbs };
    }
    if (tok.type === "colRef") {
      return { type: "colRef", sheet, col: tok.col!, colAbs: !!tok.colAbs };
    }
    if (tok.type === "ident" && COLUMN_LETTERS_RE.test(tok.text)) {
      const col = columnLettersToIndex(tok.text);
      if (col <= MAX_COL_INDEX) return { type: "colRef", sheet, col, colAbs: false };
    }
    throw new FormulaSyntaxError(`! 后应为单元格或列引用: ${tok.text || tok.type}`);
  }

  // 函数调用：参数可为空（IF(A1,,1) 中的中间空参数、SUM(1,) 的尾空参数）
  private parseCall(name: string): FormulaNode {
    this.expect("lparen", "函数调用缺少 (");
    const args: FormulaNode[] = [];
    if (this.peek().type === "rparen") {
      this.next();
      return { type: "call", name, args };
    }
    for (;;) {
      const t = this.peek();
      if (t.type === "comma") {
        // 当前参数为空
        args.push({ type: "emptyArg" });
        this.next();
        continue;
      }
      if (t.type === "rparen") {
        // 尾随逗号：补一个空参数后结束
        args.push({ type: "emptyArg" });
        this.next();
        break;
      }
      args.push(this.parseExpressionNode());
      const after = this.peek();
      if (after.type === "comma") {
        this.next();
        continue;
      }
      if (after.type === "rparen") {
        this.next();
        break;
      }
      throw new FormulaSyntaxError(`函数参数后应为 , 或 ): ${after.text || after.type}`);
    }
    return { type: "call", name, args };
  }

  // 数组常量 {1,2;3,4}
  private parseArray(): FormulaNode {
    const rows: FormulaNode[][] = [];
    let current: FormulaNode[] = [];
    if (this.peek().type === "rbrace") throw new FormulaSyntaxError("数组常量不能为空");
    for (;;) {
      const t = this.peek();
      if (t.type === "comma" || t.type === "semicolon" || t.type === "rbrace") {
        throw new FormulaSyntaxError("数组常量元素缺失");
      }
      current.push(this.parseExpressionNode());
      const sep = this.peek();
      if (sep.type === "comma") {
        this.next();
        continue;
      }
      if (sep.type === "semicolon") {
        rows.push(current);
        current = [];
        this.next();
        continue;
      }
      if (sep.type === "rbrace") {
        rows.push(current);
        this.next();
        break;
      }
      throw new FormulaSyntaxError(`数组常量分隔符错误: ${sep.text || sep.type}`);
    }
    const width = rows[0].length;
    for (const row of rows) {
      if (row.length !== width) throw new FormulaSyntaxError("数组常量每行长度应一致");
    }
    return { type: "array", rows };
  }
}

// 行号端点：整数字面量（1..1048576）或 $ 行引用
function rowEndpointOf(node: FormulaNode): { row: number; abs: boolean } | null {
  if (node.type === "rowRef") return { row: node.row, abs: node.rowAbs };
  if (node.type === "num") {
    const raw = node.raw ?? String(node.value);
    if (!ROW_NUMBER_RE.test(raw)) return null;
    if (!Number.isInteger(node.value) || node.value < 1 || node.value - 1 > MAX_ROW_INDEX) return null;
    return { row: node.value - 1, abs: false };
  }
  return null;
}

// 列端点：$A 形式的 colRef，或纯列字母名称（A:A 中不带 $ 的列）
function columnEndpointOf(node: FormulaNode): { sheet?: string; col: number; abs: boolean } | null {
  if (node.type === "colRef") return { sheet: node.sheet, col: node.col, abs: node.colAbs };
  if (node.type === "name" && COLUMN_LETTERS_RE.test(node.name)) {
    const col = columnLettersToIndex(node.name);
    if (col <= MAX_COL_INDEX) return { col, abs: false };
  }
  return null;
}

function combineRange(left: FormulaNode, right: FormulaNode): FormulaNode {
  // 整列引用 A:B / Sheet1!A:B / A:$B
  const lc = columnEndpointOf(left);
  const rc = columnEndpointOf(right);
  if (lc && rc) {
    let sheet = lc.sheet ?? rc.sheet;
    if (lc.sheet && rc.sheet && lc.sheet.toLowerCase() !== rc.sheet.toLowerCase()) {
      return { type: "err", error: "#REF!" };
    }
    if (lc.sheet && rc.sheet) sheet = lc.sheet;
    const swap = lc.col > rc.col;
    return {
      type: "fullCol",
      sheet,
      c1: swap ? rc.col : lc.col,
      c2: swap ? lc.col : rc.col,
      c1Abs: swap ? rc.abs : lc.abs,
      c2Abs: swap ? lc.abs : rc.abs
    };
  }
  // 普通矩形区域 A1:B2
  if (left.type === "ref" && right.type === "ref") {
    if (left.sheet && right.sheet && left.sheet.toLowerCase() !== right.sheet.toLowerCase()) {
      return { type: "err", error: "#REF!" };
    }
    const sheet = left.sheet ?? right.sheet;
    const rowSwap = left.row > right.row;
    const colSwap = left.col > right.col;
    return {
      type: "range",
      sheet,
      r1: rowSwap ? right.row : left.row,
      r2: rowSwap ? left.row : right.row,
      r1Abs: rowSwap ? right.rowAbs : left.rowAbs,
      r2Abs: rowSwap ? left.rowAbs : right.rowAbs,
      c1: colSwap ? right.col : left.col,
      c2: colSwap ? left.col : right.col,
      c1Abs: colSwap ? right.colAbs : left.colAbs,
      c2Abs: colSwap ? left.colAbs : right.colAbs
    };
  }
  throw new FormulaSyntaxError("区域运算符 : 两侧应为引用");
}

/**
 * 公式平移：相对引用按 (dRow, dCol) 偏移，带 $ 的绝对行/列保持不变。
 * 平移后任一坐标 < 0 的引用节点整体变为 err 节点 "#REF!"；
 * 名称、常量、函数名不随单元格偏移。
 */
export function shiftFormulaAst(node: FormulaNode, dRow: number, dCol: number): FormulaNode {
  switch (node.type) {
    case "ref": {
      const row = node.rowAbs ? node.row : node.row + dRow;
      const col = node.colAbs ? node.col : node.col + dCol;
      if (row < 0 || col < 0) return { type: "err", error: "#REF!" };
      return { ...node, row, col };
    }
    case "range": {
      const r1 = node.r1Abs ? node.r1 : node.r1 + dRow;
      const r2 = node.r2Abs ? node.r2 : node.r2 + dRow;
      const c1 = node.c1Abs ? node.c1 : node.c1 + dCol;
      const c2 = node.c2Abs ? node.c2 : node.c2 + dCol;
      if (r1 < 0 || r2 < 0 || c1 < 0 || c2 < 0) return { type: "err", error: "#REF!" };
      return { ...node, r1, r2, c1, c2 };
    }
    case "colRef": {
      const col = node.colAbs ? node.col : node.col + dCol;
      if (col < 0) return { type: "err", error: "#REF!" };
      return { ...node, col };
    }
    case "rowRef": {
      const row = node.rowAbs ? node.row : node.row + dRow;
      if (row < 0) return { type: "err", error: "#REF!" };
      return { ...node, row };
    }
    case "fullCol": {
      const c1 = node.c1Abs ? node.c1 : node.c1 + dCol;
      const c2 = node.c2Abs ? node.c2 : node.c2 + dCol;
      if (c1 < 0 || c2 < 0) return { type: "err", error: "#REF!" };
      return { ...node, c1, c2 };
    }
    case "fullRow": {
      const r1 = node.r1Abs ? node.r1 : node.r1 + dRow;
      const r2 = node.r2Abs ? node.r2 : node.r2 + dRow;
      if (r1 < 0 || r2 < 0) return { type: "err", error: "#REF!" };
      return { ...node, r1, r2 };
    }
    case "unary":
      return { ...node, operand: shiftFormulaAst(node.operand, dRow, dCol) };
    case "binary":
      return {
        ...node,
        left: shiftFormulaAst(node.left, dRow, dCol),
        right: shiftFormulaAst(node.right, dRow, dCol)
      };
    case "call":
      return { ...node, args: node.args.map(a => shiftFormulaAst(a, dRow, dCol)) };
    case "array":
      return {
        ...node,
        rows: node.rows.map(row => row.map(cell => shiftFormulaAst(cell, dRow, dCol)))
      };
    default:
      return node;
  }
}
