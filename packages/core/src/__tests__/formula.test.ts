import { describe, expect, it } from "vitest";
import {
  FormulaEngine,
  FormulaSyntaxError,
  formulaError,
  isFormulaError,
  isFormulaMatrix,
  parseFormula,
  shiftFormulaAst
} from "../formula";
import type {
  EvalPosition,
  FormulaError,
  FormulaHost,
  FormulaMatrix,
  FormulaNode,
  FormulaScalar,
  FormulaValue
} from "../formula";
import { columnIndexToLetters } from "../formula/tokenize";

// ---------------------------------------------------------------------------
// 测试辅助
// ---------------------------------------------------------------------------

type Grid = Array<Array<FormulaScalar | undefined>>;

function createHost(grids: Record<string, Grid>, extra: Partial<FormulaHost> = {}): FormulaHost {
  const sheetNames = Object.keys(grids);
  const findSheet = (sheet: string): string | undefined => sheetNames.find(s => s.toLowerCase() === sheet.toLowerCase());
  return {
    sheetNames: () => sheetNames.slice(),
    getCell: (sheet, r, c) => {
      const s = findSheet(sheet);
      if (!s) return null;
      if (r < 0 || c < 0) return null;
      const row = grids[s][r];
      if (!row || c >= row.length) return null;
      const v = row[c];
      return v === undefined ? null : v;
    },
    usedBounds: sheet => {
      const s = findSheet(sheet);
      if (!s) return { maxRow: -1, maxCol: -1 };
      const grid = grids[s];
      let maxRow = -1;
      let maxCol = -1;
      for (let r = 0; r < grid.length; r++) {
        const row = grid[r] ?? [];
        for (let c = 0; c < row.length; c++) {
          if (row[c] !== null && row[c] !== undefined) {
            if (r > maxRow) maxRow = r;
            if (c > maxCol) maxCol = c;
          }
        }
      }
      return { maxRow, maxCol };
    },
    ...extra
  };
}

const AT: EvalPosition = { sheet: "Sheet1", row: 0, col: 0 };

// 主测试数据
const mainHost = createHost({
  Sheet1: [
    [10, "", null],
    [20, null, 30]
  ],
  Data: [
    ["apple", 10, 5],
    ["banana", 20, 3],
    ["cherry", 10, 7],
    ["apple", 30, 2],
    ["apricot", 20, 4]
  ],
  Sorted: [
    [1, "one"],
    [5, "five"],
    [10, "ten"]
  ],
  HTable: [
    [1, 2, 3],
    ["a", "b", "c"]
  ],
  "My Sheet": [
    [7, 8],
    [9, 10]
  ],
  Empty: []
});

const engine = new FormulaEngine(mainHost);

function scalar(src: string, at: EvalPosition = AT, eng: FormulaEngine = engine): FormulaScalar {
  return eng.evaluateScalar(src, at);
}

function expectErr(value: FormulaValue | FormulaScalar, code: string): void {
  if (isFormulaMatrix(value)) throw new Error("期望错误值，实际得到矩阵");
  expect(isFormulaError(value)).toBe(true);
  expect((value as FormulaError).error).toBe(code);
}

function expectMatrixRows(value: FormulaValue, rows: FormulaScalar[][]): void {
  expect(isFormulaMatrix(value)).toBe(true);
  expect((value as FormulaMatrix).rows).toEqual(rows);
}

function refsOf(node: FormulaNode): Array<Extract<FormulaNode, { type: "ref" }>> {
  const out: Array<Extract<FormulaNode, { type: "ref" }>> = [];
  const walk = (n: FormulaNode): void => {
    switch (n.type) {
      case "ref":
        out.push(n);
        break;
      case "unary":
        walk(n.operand);
        break;
      case "binary":
        walk(n.left);
        walk(n.right);
        break;
      case "call":
        n.args.forEach(walk);
        break;
      case "array":
        n.rows.forEach(row => row.forEach(walk));
        break;
      default:
        break;
    }
  };
  walk(node);
  return out;
}

function refLabel(r: { sheet?: string; row: number; col: number }): string {
  return `${r.sheet ? r.sheet + "!" : ""}${columnIndexToLetters(r.col)}${r.row + 1}`;
}

// ---------------------------------------------------------------------------
// 1. 词法 / 语法 / parseFormula
// ---------------------------------------------------------------------------

describe("parseFormula 与语法错误", () => {
  it("去除前导空白与 '='，解析基本表达式", () => {
    const ast = parseFormula("  = SUM( 1 , 2 ) ");
    expect(ast.type).toBe("call");
    if (ast.type === "call") {
      expect(ast.name).toBe("SUM");
      expect(ast.args.length).toBe(2);
      expect(ast.args[0]).toMatchObject({ type: "num", value: 1 });
      expect(ast.args[1]).toMatchObject({ type: "num", value: 2 });
    }
    const noEq = parseFormula("1+2");
    expect(noEq.type).toBe("binary");
    // 负数与科学计数
    expect(parseFormula("=-1.5e3")).toMatchObject({ type: "unary", op: "-", operand: { type: "num", value: 1500 } });
    expect(parseFormula("=.5")).toMatchObject({ type: "num", value: 0.5 });
    expect(parseFormula('="a""b"')).toMatchObject({ type: "str", value: 'a"b' });
    expect(parseFormula("=TRUE")).toMatchObject({ type: "bool", value: true });
    expect(parseFormula("=false")).toMatchObject({ type: "bool", value: false });
    expect(parseFormula("=#DIV/0!")).toMatchObject({ type: "err", error: "#DIV/0!" });
    expect(parseFormula("=#ref!")).toMatchObject({ type: "err", error: "#REF!" });
    expect(parseFormula("=my_name")).toMatchObject({ type: "name", name: "my_name" });
    expect(parseFormula("=a1")).toMatchObject({ type: "ref", row: 0, col: 0, rowAbs: false, colAbs: false });
  });

  it("解析引用、区域、整列、整行与跨表", () => {
    expect(parseFormula("=$A1")).toMatchObject({ type: "ref", row: 0, col: 0, rowAbs: false, colAbs: true });
    expect(parseFormula("=A$1")).toMatchObject({ type: "ref", row: 0, col: 0, rowAbs: true, colAbs: false });
    expect(parseFormula("=$B$3")).toMatchObject({ type: "ref", row: 2, col: 1, rowAbs: true, colAbs: true });
    expect(parseFormula("=B2:A1")).toMatchObject({
      type: "range",
      r1: 0,
      c1: 0,
      r2: 1,
      c2: 1,
      r1Abs: false,
      c1Abs: false,
      r2Abs: false,
      c2Abs: false
    });
    // $B$2 与 A1 归一化交换端点后，绝对标志随端点一并交换
    expect(parseFormula("=$B$2:A1")).toMatchObject({
      type: "range",
      r1: 0,
      c1: 0,
      r2: 1,
      c2: 1,
      r1Abs: false,
      c1Abs: false,
      r2Abs: true,
      c2Abs: true
    });
    expect(parseFormula("=A:A")).toMatchObject({ type: "fullCol", c1: 0, c2: 0, c1Abs: false, c2Abs: false });
    expect(parseFormula("=B:D")).toMatchObject({ type: "fullCol", c1: 1, c2: 3 });
    expect(parseFormula("=$A:$B")).toMatchObject({ type: "fullCol", c1: 0, c2: 1, c1Abs: true, c2Abs: true });
    expect(parseFormula("=A:$C")).toMatchObject({ type: "fullCol", c1: 0, c2: 2, c1Abs: false, c2Abs: true });
    expect(parseFormula("=2:3")).toMatchObject({ type: "fullRow", r1: 1, r2: 2, r1Abs: false, r2Abs: false });
    expect(parseFormula("=$1:$2")).toMatchObject({ type: "fullRow", r1: 0, r2: 1, r1Abs: true, r2Abs: true });
    expect(parseFormula("=Sheet1!A1")).toMatchObject({ type: "ref", sheet: "Sheet1", row: 0, col: 0 });
    expect(parseFormula("=Sheet1!A1:B2")).toMatchObject({ type: "range", sheet: "Sheet1", r1: 0, c1: 0, r2: 1, c2: 1 });
    expect(parseFormula("='My Sheet'!A1:B2")).toMatchObject({ type: "range", sheet: "My Sheet", r1: 0, c1: 0, r2: 1, c2: 1 });
    expect(parseFormula("=Sheet1!A:A")).toMatchObject({ type: "fullCol", sheet: "Sheet1", c1: 0, c2: 0 });
    expect(parseFormula("='My Sheet'!B:C")).toMatchObject({ type: "fullCol", sheet: "My Sheet", c1: 1, c2: 2 });
    expect(parseFormula("=S1!A1")).toMatchObject({ type: "ref", sheet: "S1", row: 0, col: 0 });
  });

  it("空参数与数组常量 AST", () => {
    const ifAst = parseFormula("=IF(A1,,1)");
    expect(ifAst.type).toBe("call");
    if (ifAst.type === "call") {
      expect(ifAst.args.length).toBe(3);
      expect(ifAst.args[1]).toMatchObject({ type: "emptyArg" });
    }
    const tail = parseFormula("=SUM(1,)");
    if (tail.type === "call") {
      expect(tail.args.length).toBe(2);
      expect(tail.args[1]).toMatchObject({ type: "emptyArg" });
    }
    const arr = parseFormula("={1,2;3,4}");
    expect(arr.type).toBe("array");
    if (arr.type === "array") {
      expect(arr.rows.length).toBe(2);
      expect(arr.rows[0].length).toBe(2);
      expect(arr.rows[1][1]).toMatchObject({ type: "num", value: 4 });
    }
  });

  it("语法错误抛 FormulaSyntaxError", () => {
    const bad = [
      "",
      "=",
      "=1+",
      "=(1+2",
      "=SUM(1,2",
      '="abc',
      "=1 2",
      "=@",
      "=A1:",
      "=A1:5",
      "=#FOO!",
      "={}",
      "={1,2;3}",
      "='unclosed",
      "=SUM(1 2)",
      "=)",
      "=1..2",
      "=A:B:C"
    ];
    for (const src of bad) {
      expect(() => parseFormula(src), `应为语法错误: ${src}`).toThrow(FormulaSyntaxError);
    }
  });

  it("evaluate 捕获语法错误返回 #NAME?，绝不抛异常", () => {
    expectErr(engine.evaluate("=1+", AT), "#NAME?");
    expectErr(engine.evaluate("=SUM(", AT), "#NAME?");
    expectErr(engine.evaluate("", AT), "#NAME?");
    expectErr(engine.evaluate("=@", AT), "#NAME?");
    // 直接传 AST 也可求值
    expect(engine.evaluate(parseFormula("=2+3"), AT)).toBe(5);
    expect(engine.evaluateScalar(parseFormula("=2*3"), AT)).toBe(6);
  });
});

// ---------------------------------------------------------------------------
// 2. 运算符优先级、算术、比较、连接、错误传播
// ---------------------------------------------------------------------------

describe("运算符与求值语义", () => {
  it("优先级：区域 > 一元 > % > ^ > * / > + - > & > 比较", () => {
    expect(scalar("=1+2*3")).toBe(7);
    expect(scalar("=2*3+4*5")).toBe(26);
    expect(scalar("=(1+2)*3")).toBe(9);
    expect(scalar("=10-3-2")).toBe(5);
    expect(scalar("=100/10/2")).toBe(5);
    expect(scalar("=2^3^2")).toBe(64); // 乘方左结合
    expect(scalar("=-2^2")).toBe(4); // 一元负号优先于 ^
    expect(scalar("=2^-1")).toBe(0.5);
    expect(scalar("=2^3*2")).toBe(16);
    expect(scalar("=-3+1")).toBe(-2);
    expect(scalar("=+5")).toBe(5);
    expect(scalar("=50%")).toBe(0.5);
    expect(scalar("=200%*3")).toBe(6);
    expect(scalar("=50%^2")).toBe(0.25);
    expect(scalar("=-50%")).toBe(-0.5);
    expect(scalar('="a"&1+2')).toBe("a3");
    expect(scalar("=1+2=3")).toBe(true);
    expect(scalar("=1+2&3")).toBe("33");
    expect(scalar("=1<2")).toBe(true);
    expect(scalar("=1<=1")).toBe(true);
    expect(scalar("=2>=3")).toBe(false);
    expect(scalar("=1<>2")).toBe(true);
  });

  it("算术类型转换：布尔、数字文本、空单元格", () => {
    expect(scalar('="2"*3')).toBe(6);
    expect(scalar("=TRUE+1")).toBe(2);
    expect(scalar("=FALSE*5")).toBe(0);
    expect(scalar("=A1+1")).toBe(11); // A1=10
    expect(scalar("=C1+5")).toBe(5); // C1 为空单元格 → 0
    expect(scalar('=" 1.5 "+1')).toBe(2.5);
    expect(scalar('="50%"*4')).toBe(2);
    expect(scalar("=SUM(1,2)*2")).toBe(6);
    expectErr(scalar('="abc"+1'), "#VALUE!");
    expectErr(scalar('=""+1'), "#VALUE!");
  });

  it("比较：类型顺序 数字 < 文本 < 布尔，文本不区分大小写，空值习惯", () => {
    expect(scalar('="ABC"="abc"')).toBe(true);
    expect(scalar('="abc"<"abd"')).toBe(true);
    expect(scalar("=1<\"a\"")).toBe(true); // 数字 < 文本
    expect(scalar('="a"<TRUE')).toBe(true); // 文本 < 布尔
    expect(scalar("=TRUE>1")).toBe(true);
    expect(scalar("=TRUE=TRUE")).toBe(true);
    expect(scalar("=FALSE<TRUE")).toBe(true);
    expect(scalar("=C1=0")).toBe(true); // 空与数字按 0
    expect(scalar('=C1=""')).toBe(true); // 空与文本按 ""
    expect(scalar("=C1=FALSE")).toBe(true); // 空与布尔按 FALSE
    expect(scalar("=C1=B1")).toBe(true); // 空单元格按 "" 与空串文本比较
    expect(scalar('=""=0')).toBe(false);
  });

  it("& 文本连接", () => {
    expect(scalar('=1&2')).toBe("12");
    expect(scalar('=TRUE&""')).toBe("TRUE");
    expect(scalar('=C1&"x"')).toBe("x");
    expect(scalar('="v="&1.5')).toBe("v=1.5");
    expect(() => parseFormula("=1&")).toThrow(FormulaSyntaxError);
  });

  it("错误传播：先左后右，除零/乘方边界", () => {
    expectErr(scalar("=1/0"), "#DIV/0!");
    expectErr(scalar("=#N/A+1"), "#N/A");
    expectErr(scalar("=(1/0)+(#N/A)"), "#DIV/0!");
    expectErr(scalar("=1+#N/A"), "#N/A");
    expectErr(scalar("=0^0"), "#NUM!");
    expectErr(scalar("=0^-1"), "#DIV/0!");
    expectErr(scalar("=(-2)^0.5"), "#NUM!");
    expectErr(scalar("=SQRT(-1)"), "#NUM!");
    expect(scalar("=(-2)^3")).toBe(-8);
    expectErr(scalar("=1e308*10"), "#NUM!");
    expectErr(scalar("=#REF!&1"), "#REF!");
    expectErr(scalar('=#VALUE!="x"'), "#VALUE!");
  });
});

// ---------------------------------------------------------------------------
// 3. 引用 / 跨表 / 整列整行 / 名称
// ---------------------------------------------------------------------------

describe("引用、跨表、整列整行与名称", () => {
  it("单元格引用与跨表引用", () => {
    expect(scalar("=A1")).toBe(10);
    expect(scalar("=A2+5")).toBe(25);
    expect(scalar("=$A$1")).toBe(10);
    expect(scalar("=Data!B2")).toBe(20);
    expect(scalar("=data!B2")).toBe(20); // 表名大小写不敏感
    expect(scalar("='My Sheet'!B2")).toBe(10);
    expect(scalar("=SUM('My Sheet'!A1:B2)")).toBe(34);
    expect(scalar("=C1")).toBeNull();
    expectErr(scalar("=Missing!A1"), "#REF!");
    expectErr(scalar("=SUM(Missing!A1:B2)"), "#REF!");
    // 引用到 API 边界：越界安全返回 null（空单元格）
    expect(scalar("=A999")).toBeNull();
  });

  it("区域求值返回带 ref 的矩阵", () => {
    const v = engine.evaluate("=Data!A1:B2", AT);
    expectMatrixRows(v, [
      ["apple", 10],
      ["banana", 20]
    ]);
    expect(isFormulaMatrix(v) && v.ref).toEqual({ sheet: "Data", r1: 0, c1: 0, r2: 1, c2: 1 });
    expect(isFormulaMatrix(v) && v.matrix).toBe(true);
  });

  it("整列/整行按 usedBounds 裁剪，至少 1 行/列，形成矩阵且不超出 usedBounds", () => {
    const colA = engine.evaluate("=A:A", AT);
    expectMatrixRows(colA, [[10], [20]]);
    expect(isFormulaMatrix(colA) && colA.ref).toEqual({ sheet: "Sheet1", r1: 0, c1: 0, r2: 1, c2: 0 });
    expect(scalar("=SUM(A:A)")).toBe(30);
    expect(scalar("=SUM(B:B)")).toBe(0); // B 列仅空串/空
    expect(scalar("=SUM(1:1)")).toBe(10);
    expect(scalar("=SUM(2:2)")).toBe(50);
    expect(scalar("=SUM(Sheet1!A:A)")).toBe(30);
    // 整列区间扩展到 usedBounds 内全部列
    const cols = engine.evaluate("=A:C", AT);
    expectMatrixRows(cols, [
      [10, "", null],
      [20, null, 30]
    ]);
    // 空表：至少 1x1
    const empty = engine.evaluate("=Empty!A:A", AT);
    expectMatrixRows(empty, [[null]]);
    expect(scalar("=COUNTBLANK(Empty!A:A)")).toBe(1);
    expect(scalar("=SUM(Empty!A:A)")).toBe(0);
    // 超出 usedBounds 的整列：保留起始列单列，不出错
    const far = engine.evaluate("=Data!Z:Z", AT);
    expectMatrixRows(far, [[null], [null], [null], [null], [null]]);
    // 整列查询
    expect(scalar("=INDEX(A:A,2)")).toBe(20);
  });

  it("名称解析：{source} 递归、标量直接、未解析、循环与深度限制", () => {
    const namedHost = createHost(
      {
        Sheet1: [
          [10, 20],
          [30, 40]
        ],
        Sheet2: [[100]]
      },
      {
        resolveName: (name: string) => {
          const lower = name.toLowerCase();
          if (lower === "answer") return { source: "10+5" };
          if (lower === "double_a1") return { source: "A1*2", sheet: "Sheet1" };
          if (lower === "sheet_value") return { source: "A1", sheet: "Sheet2" };
          if (lower === "missing_sheet") return { source: "A1", sheet: "Nope" };
          if (lower === "tax") return 0.1;
          if (lower === "blank_name") return null;
          if (lower === "err_name") return formulaError("#N/A");
          if (lower === "loop_a") return { source: "loop_b" };
          if (lower === "loop_b") return { source: "loop_a" };
          if (lower === "bad_formula") return { source: "1+" };
          const chain = /^chain(\d+)$/.exec(lower);
          if (chain) {
            const n = Number(chain[1]);
            return { source: n >= 40 ? "1" : `chain${n + 1}` };
          }
          return undefined;
        }
      }
    );
    const e = new FormulaEngine(namedHost);
    expect(e.evaluateScalar("=answer", AT)).toBe(15);
    expect(e.evaluateScalar("=ANSWER*2", AT)).toBe(30);
    expect(e.evaluateScalar("=double_a1", AT)).toBe(20);
    expect(e.evaluateScalar("=sheet_value", AT)).toBe(100);
    expect(e.evaluateScalar("=tax*100", AT)).toBe(10);
    expect(e.evaluateScalar("=blank_name", AT)).toBeNull();
    expect(e.evaluateScalar("=blank_name+1", AT)).toBe(1);
    expectErr(e.evaluate("=err_name", AT), "#N/A");
    expectErr(e.evaluate("=unknown_name", AT), "#NAME?");
    expectErr(e.evaluate("=loop_a", AT), "#NAME?");
    expectErr(e.evaluate("=bad_formula", AT), "#NAME?");
    expectErr(e.evaluate("=missing_sheet", AT), "#REF!");
    expectErr(e.evaluate("=chain1", AT), "#NAME?"); // 超过 32 层深度
    expect(e.evaluateScalar("=chain10", AT)).toBe(1);
  });

  it("无 resolveName 时名称返回 #NAME?", () => {
    expectErr(scalar("=no_such_name"), "#NAME?");
  });
});

// ---------------------------------------------------------------------------
// 4. shiftFormulaAst
// ---------------------------------------------------------------------------

describe("shiftFormulaAst 平移", () => {
  it("相对引用平移、绝对引用保持", () => {
    const shifted = shiftFormulaAst(parseFormula("=A1+$B$2+C$3+$D4"), 2, 3);
    expect(refsOf(shifted).map(refLabel)).toEqual(["D3", "B2", "F3", "D6"]);
    const abs = refsOf(shifted);
    expect(abs[1].rowAbs && abs[1].colAbs).toBe(true);
    expect(abs[2].rowAbs && !abs[2].colAbs).toBe(true);
    expect(!abs[3].rowAbs && abs[3].colAbs).toBe(true);
  });

  it("平移后坐标 < 0 的引用变为 #REF! 错误节点", () => {
    expect(shiftFormulaAst(parseFormula("=A1"), -1, 0)).toEqual({ type: "err", error: "#REF!" });
    expect(shiftFormulaAst(parseFormula("=A1"), 0, -1)).toEqual({ type: "err", error: "#REF!" });
    // 绝对引用不越界
    expect(shiftFormulaAst(parseFormula("=$A$1"), -5, -5)).toMatchObject({ type: "ref", row: 0, col: 0 });
    // 区域内任一坐标越界 → 整个节点 #REF!
    expect(shiftFormulaAst(parseFormula("=A1:B2"), 0, -2)).toEqual({ type: "err", error: "#REF!" });
  });

  it("区域、整列、整行平移（混合绝对/相对）", () => {
    expect(shiftFormulaAst(parseFormula("=SUM(A1:B2)"), 1, 1)).toMatchObject({
      type: "call",
      args: [{ type: "range", r1: 1, c1: 1, r2: 2, c2: 2 }]
    });
    expect(shiftFormulaAst(parseFormula("=$A$1:B2"), 1, 1)).toMatchObject({
      type: "range",
      r1: 0,
      c1: 0,
      r2: 2,
      c2: 2,
      r1Abs: true,
      c1Abs: true,
      r2Abs: false,
      c2Abs: false
    });
    expect(shiftFormulaAst(parseFormula("=A:B"), 0, 1)).toMatchObject({ type: "fullCol", c1: 1, c2: 2 });
    expect(shiftFormulaAst(parseFormula("=$A:$B"), 0, 5)).toMatchObject({ type: "fullCol", c1: 0, c2: 1 }); // 两端均绝对，不变
    expect(shiftFormulaAst(parseFormula("=$A:B"), 0, 5)).toMatchObject({ type: "fullCol", c1: 0, c2: 6 });
    expect(shiftFormulaAst(parseFormula("=A:A"), 0, -1)).toEqual({ type: "err", error: "#REF!" });
    expect(shiftFormulaAst(parseFormula("=1:2"), 1, 0)).toMatchObject({ type: "fullRow", r1: 1, r2: 2 });
    expect(shiftFormulaAst(parseFormula("=$1:$1"), 5, 0)).toMatchObject({ type: "fullRow", r1: 0, r2: 0 });
    expect(shiftFormulaAst(parseFormula("=1:1"), -1, 0)).toEqual({ type: "err", error: "#REF!" });
  });

  it("函数参数、数组常量与名称递归平移，名称与常量不变", () => {
    const shifted = shiftFormulaAst(parseFormula("=IF(A1>0,B1,C1)+SUM({A2,B2})+my_name"), 1, 1);
    expect(refsOf(shifted).map(refLabel)).toEqual(["B2", "C2", "D2", "B3", "C3"]);
    let sawName = false;
    const walk = (n: FormulaNode): void => {
      if (n.type === "name") sawName = n.name === "my_name";
      if (n.type === "unary") walk(n.operand);
      if (n.type === "binary") {
        walk(n.left);
        walk(n.right);
      }
      if (n.type === "call") n.args.forEach(walk);
      if (n.type === "array") n.rows.forEach(r => r.forEach(walk));
    };
    walk(shifted);
    expect(sawName).toBe(true);
    // 平移后的公式可在新位置求值
    const e2 = new FormulaEngine(
      createHost({
        Sheet1: [
          [1, 2],
          [3, 4]
        ]
      })
    );
    const ast = shiftFormulaAst(parseFormula("=A1+B1"), 1, 0);
    expect(e2.evaluateScalar(ast, AT)).toBe(7); // A2+B2 = 3+4
  });
});

// ---------------------------------------------------------------------------
// 5. 数学与统计函数
// ---------------------------------------------------------------------------

describe("数学与统计函数", () => {
  it("SUM / AVERAGE / PRODUCT / MAX / MIN", () => {
    expect(scalar("=SUM(1,2,3)")).toBe(6);
    expect(scalar("=SUM(A1:C2)")).toBe(60);
    expect(scalar("=SUM(1,2,3)/2")).toBe(3);
    expect(scalar("=sum(2,3)")).toBe(5); // 函数名大小写不敏感
    expect(scalar("=SUM(TRUE,1)")).toBe(2);
    expect(scalar('=SUM("5",1)')).toBe(6);
    expect(scalar("=SUM(Data!B1:B5)")).toBe(90);
    expectErr(scalar('=SUM("abc")'), "#VALUE!");
    expectErr(scalar("=SUM(1/0)"), "#DIV/0!");
    expect(scalar("=AVERAGE(1,2,3,4)")).toBe(2.5);
    expect(scalar("=AVERAGE(A1:C2)")).toBe(20);
    expectErr(scalar("=AVERAGE(Empty!A1:B2)"), "#DIV/0!");
    expectErr(scalar('=AVERAGE("abc")'), "#VALUE!");
    expect(scalar("=PRODUCT(2,3,4)")).toBe(24);
    expect(scalar("=PRODUCT(A1:A2)")).toBe(200);
    expect(scalar("=PRODUCT({2,3,4})")).toBe(24);
    expect(scalar("=MAX(1,5,3)")).toBe(5);
    expect(scalar("=MAX(A1:C2)")).toBe(30);
    expect(scalar("=MAX(Empty!A1:B2)")).toBe(0);
    expect(scalar("=MIN(1,5,3)")).toBe(1);
    expect(scalar("=MIN(A1:C2)")).toBe(10);
    expect(scalar("=MIN(Empty!A1:B2)")).toBe(0);
  });

  it("COUNT / COUNTA / COUNTBLANK", () => {
    expect(scalar("=COUNT(1,2,\"3\",TRUE,\"abc\")")).toBe(4);
    expect(scalar("=COUNT(Data!A1:C5)")).toBe(10);
    expect(scalar("=COUNT(A1:C2)")).toBe(3);
    expect(scalar("=COUNT(Data!A1:A5)")).toBe(0);
    expect(scalar("=COUNTA(Data!A1:A5)")).toBe(5);
    expect(scalar("=COUNTA(A1:C2)")).toBe(4);
    expect(scalar("=COUNTBLANK(A1:C2)")).toBe(3);
    expect(scalar("=COUNTBLANK(Data!A1:C5)")).toBe(0);
  });

  it("MEDIAN / LARGE / SMALL / RANK", () => {
    expect(scalar("=MEDIAN(1,2,3,4)")).toBe(2.5);
    expect(scalar("=MEDIAN(5,1,3)")).toBe(3);
    expect(scalar("=MEDIAN(Data!A1:B5)")).toBe(20);
    expectErr(scalar("=MEDIAN(Empty!A1:B2)"), "#NUM!"); // 无数值
    expectErr(scalar('=MEDIAN("abc")'), "#VALUE!");
    expect(scalar("=LARGE({5,1,3},2)")).toBe(3);
    expect(scalar("=LARGE(Data!B1:B5,1)")).toBe(30);
    expect(scalar("=SMALL({5,1,3},1)")).toBe(1);
    expect(scalar("=SMALL(Data!B1:B5,2)")).toBe(10);
    expectErr(scalar("=LARGE({1,2},3)"), "#NUM!");
    expectErr(scalar("=SMALL({1,2},0)"), "#NUM!");
    expect(scalar("=RANK(10,{10,20,30})")).toBe(3);
    expect(scalar("=RANK(20,{10,20,30},0)")).toBe(2);
    expect(scalar("=RANK(20,{10,20,30},1)")).toBe(2);
    expect(scalar("=RANK(10,{10,20,30},1)")).toBe(1);
    expect(scalar("=RANK(20,{10,20,20,30})")).toBe(2);
    expect(scalar("=RANK(30,Data!B1:B5)")).toBe(1);
    expectErr(scalar("=RANK(15,{10,20,30})"), "#N/A");
  });

  it("ROUND / ROUNDUP / ROUNDDOWN / INT / TRUNC / MOD / ABS", () => {
    expect(scalar("=ROUND(2.675,2)")).toBe(2.68);
    expect(scalar("=ROUND(2.5,0)")).toBe(3);
    expect(scalar("=ROUND(-2.5,0)")).toBe(-3);
    expect(scalar("=ROUND(1234,-2)")).toBe(1200);
    expect(scalar("=ROUND(3.14159,3)")).toBe(3.142);
    expect(scalar("=ROUNDUP(3.14159,3)")).toBe(3.142);
    expect(scalar("=ROUNDUP(-3.14159,2)")).toBe(-3.15);
    expect(scalar("=ROUNDUP(1.1,0)")).toBe(2);
    expect(scalar("=ROUNDDOWN(3.99,1)")).toBe(3.9);
    expect(scalar("=ROUNDDOWN(-3.99,0)")).toBe(-3);
    expect(scalar("=ROUNDDOWN(2.675,2)")).toBe(2.67);
    expect(scalar("=INT(8.9)")).toBe(8);
    expect(scalar("=INT(-8.9)")).toBe(-9);
    expect(scalar("=TRUNC(8.9)")).toBe(8);
    expect(scalar("=TRUNC(-8.9)")).toBe(-8);
    expect(scalar("=TRUNC(1.239,2)")).toBe(1.23);
    expect(scalar("=MOD(10,3)")).toBe(1);
    expect(scalar("=MOD(-10,3)")).toBe(2); // 符号随除数
    expect(scalar("=MOD(10,-3)")).toBe(-2);
    expectErr(scalar("=MOD(5,0)"), "#DIV/0!");
    expect(scalar("=ABS(-3)")).toBe(3);
    expect(scalar("=ABS(3)")).toBe(3);
  });

  it("SQRT / POWER / EXP / LN / LOG / LOG10 / SIGN", () => {
    expect(scalar("=SQRT(9)")).toBe(3);
    expectErr(scalar("=SQRT(-1)"), "#NUM!");
    expect(scalar("=POWER(2,10)")).toBe(1024);
    expect(scalar("=POWER(9,0.5)")).toBe(3);
    expectErr(scalar("=POWER(0,-1)"), "#DIV/0!");
    expect(scalar("=EXP(0)")).toBe(1);
    expect(scalar("=EXP(1)")).toBeCloseTo(Math.E, 10);
    expect(scalar("=LN(1)")).toBe(0);
    expect(scalar("=LN(EXP(2))")).toBeCloseTo(2, 10);
    expectErr(scalar("=LN(0)"), "#NUM!");
    expectErr(scalar("=LN(-1)"), "#NUM!");
    expect(scalar("=LOG(8,2)")).toBeCloseTo(3, 10);
    expect(scalar("=LOG(100)")).toBe(2);
    expectErr(scalar("=LOG(10,1)"), "#DIV/0!");
    expectErr(scalar("=LOG(-1)"), "#NUM!");
    expect(scalar("=LOG10(1000)")).toBe(3);
    expectErr(scalar("=LOG10(0)"), "#NUM!");
    expect(scalar("=SIGN(-5)")).toBe(-1);
    expect(scalar("=SIGN(0)")).toBe(0);
    expect(scalar("=SIGN(5)")).toBe(1);
  });

  it("CEILING / FLOOR 及 significance", () => {
    expect(scalar("=CEILING(2.5)")).toBe(3);
    expect(scalar("=CEILING(2.5,1)")).toBe(3);
    expect(scalar("=CEILING(2.5,2)")).toBe(4);
    expect(scalar("=CEILING(-2.5,-2)")).toBe(-4);
    expectErr(scalar("=CEILING(2.5,-2)"), "#NUM!");
    expectErr(scalar("=CEILING(-2.5,2)"), "#NUM!");
    expect(scalar("=CEILING(2,0)")).toBe(0);
    expect(scalar("=FLOOR(2.5)")).toBe(2);
    expect(scalar("=FLOOR(3.7,2)")).toBe(2);
    expect(scalar("=FLOOR(-2.5,-2)")).toBe(-2);
    expectErr(scalar("=FLOOR(2.5,-2)"), "#NUM!");
    expectErr(scalar("=FLOOR(2,0)"), "#DIV/0!");
  });

  it("SUMPRODUCT", () => {
    expect(scalar("=SUMPRODUCT({1,2,3},{4,5,6})")).toBe(32);
    expect(scalar("=SUMPRODUCT({1,2;3,4},{1,2;3,4})")).toBe(30);
    expect(scalar("=SUMPRODUCT({TRUE,FALSE},{5,10})")).toBe(5); // 布尔换算 1/0
    expect(scalar('=SUMPRODUCT({"a","2"},{5,10})')).toBe(20); // 文本→0，数字文本→数值
    expect(scalar("=SUMPRODUCT(Data!B1:B5,Data!C1:C5)")).toBe(320);
    expectErr(scalar("=SUMPRODUCT({1,2},{1,2,3})"), "#VALUE!");
  });

  it("SUMIF / AVERAGEIF / COUNTIF 与 criteria 比较符、通配符", () => {
    expect(scalar('=SUMIF(Data!A1:A5,"apple",Data!B1:B5)')).toBe(40);
    expect(scalar('=SUMIF(Data!A1:A5,"APPLE",Data!B1:B5)')).toBe(40);
    expect(scalar('=SUMIF(Data!A1:A5,"ap*",Data!B1:B5)')).toBe(60);
    expect(scalar('=SUMIF(Data!A1:A5,"?p*",Data!B1:B5)')).toBe(60);
    expect(scalar('=SUMIF(Data!A1:A5,"=cherry",Data!B1:B5)')).toBe(10);
    expect(scalar('=SUMIF(Data!A1:A5,"<>apple",Data!B1:B5)')).toBe(50);
    expect(scalar('=SUMIF(Data!B1:B5,">10")')).toBe(70);
    expect(scalar('=SUMIF(Data!B1:B5,">=20",Data!C1:C5)')).toBe(9);
    expect(scalar('=SUMIF(Data!B1:B5,"<>20",Data!C1:C5)')).toBe(5 + 7 + 2);
    expect(scalar("=SUMIF(Data!B1:B5,20,Data!C1:C5)")).toBe(7);
    expect(scalar('=SUMIF(Data!A1:A5,"=*e",Data!B1:B5)')).toBe(10 + 30); // *e 匹配 apple
    expect(scalar('=SUMIF(Data!A1:A5,"ap~*",Data!B1:B5)')).toBe(0); // ~ 转义通配符，匹配字面 ap*
    expect(scalar('=AVERAGEIF(Data!A1:A5,"apple",Data!C1:C5)')).toBe(3.5);
    expectErr(scalar('=AVERAGEIF(Data!B1:B5,">100",Data!C1:C5)'), "#DIV/0!");
    expect(scalar('=COUNTIF(Data!A1:A5,"apple")')).toBe(2);
    expect(scalar('=COUNTIF(Data!A1:A5,"ap*")')).toBe(3);
    expect(scalar('=COUNTIF(Data!B1:B5,">=20")')).toBe(3);
    expect(scalar('=COUNTIF(Data!A1:A5,"<>apple")')).toBe(3);
    expect(scalar('=COUNTIF(Data!A1:A5,"<cherry")')).toBe(4);
    expect(scalar('=COUNTIF(A1:C2,"=")')).toBe(3); // 空单元格/空串
    expect(scalar('=COUNTIF(A1:C2,"<>")')).toBe(3);
    expect(scalar("=COUNTIF(Data!A1:A5,TRUE)")).toBe(0);
  });

  it("SUMIFS / AVERAGEIFS / COUNTIFS", () => {
    expect(scalar('=SUMIFS(Data!B1:B5,Data!A1:A5,"ap*",Data!B1:B5,">10")')).toBe(50);
    expect(scalar('=SUMIFS(Data!C1:C5,Data!B1:B5,10)')).toBe(5 + 7);
    expectErr(scalar('=SUMIFS(Data!B1:B5,Data!A1:A5)'), "#VALUE!");
    expect(scalar('=AVERAGEIFS(Data!C1:C5,Data!A1:A5,"ap*",Data!B1:B5,">10")')).toBe(3);
    expectErr(scalar('=AVERAGEIFS(Data!C1:C5,Data!A1:A5,"zzz")'), "#DIV/0!");
    expect(scalar('=COUNTIFS(Data!A1:A5,"ap*",Data!B1:B5,">10")')).toBe(2);
    expect(scalar('=COUNTIFS(Data!B1:B5,">=10",Data!B1:B5,"<=20")')).toBe(4);
    expect(scalar('=COUNTIFS(Data!A1:A5,"apple",Data!B1:B5,">10")')).toBe(1);
    expectErr(scalar("=COUNTIFS(Data!A1:A5)"), "#VALUE!");
  });
});

// ---------------------------------------------------------------------------
// 6. 逻辑函数
// ---------------------------------------------------------------------------

describe("逻辑函数（含惰性求值）", () => {
  it("IF / IFS", () => {
    expect(scalar("=IF(TRUE,1,2)")).toBe(1);
    expect(scalar("=IF(FALSE,1,2)")).toBe(2);
    expect(scalar("=IF(1>2,\"a\")")).toBe(false);
    expect(scalar("=IF(1,\"yes\",\"no\")")).toBe("yes");
    expect(scalar("=IF(TRUE,,1)")).toBeNull(); // 空参数按空值处理
    expect(scalar("=IF(FALSE,1/0,42)")).toBe(42); // 未选中分支不求值
    expectErr(scalar("=IF(1/0,1,2)"), "#DIV/0!");
    expectErr(scalar("=IF(1)"), "#VALUE!");
    expectErr(scalar('=IF("abc",1,2)'), "#VALUE!");
    expect(scalar("=IFS(FALSE,1,TRUE,2)")).toBe(2);
    expect(scalar("=IFS(TRUE,5,1/0,6)")).toBe(5); // 后续条件与值不求值
    expectErr(scalar("=IFS(FALSE,1)"), "#N/A");
    expectErr(scalar("=IFS(TRUE,1,FALSE)"), "#VALUE!");
    expectErr(scalar("=IFS(1/0,1,TRUE,2)"), "#DIV/0!");
  });

  it("IFERROR / IFNA", () => {
    expect(scalar('=IFERROR(1/0,"err")')).toBe("err");
    expect(scalar('=IFERROR(5,"err")')).toBe(5);
    expect(scalar('=IFERROR(5,1/0)')).toBe(5); // fallback 惰性
    expectErr(scalar("=IFERROR(1/0,2/0)"), "#DIV/0!");
    expectMatrixRows(engine.evaluate("=IFERROR({1,#N/A},0)", AT), [
      [1, 0]
    ]);
    expectMatrixRows(engine.evaluate("=IFERROR({1,1/0},\"x\")", AT), [
      [1, "x"]
    ]);
    expect(scalar('=IFNA(#N/A,"na")')).toBe("na");
    expectErr(scalar('=IFNA(1/0,"na")'), "#DIV/0!");
    expect(scalar("=IFNA(7,1/0)")).toBe(7);
    expectErr(scalar("=IFERROR(1)"), "#VALUE!");
  });

  it("AND / OR / NOT / XOR", () => {
    expect(scalar("=AND(TRUE,1,2>0)")).toBe(true);
    expect(scalar("=AND(TRUE,FALSE)")).toBe(false);
    expect(scalar("=AND(Data!B1:B2)")).toBe(true); // 区域中的非零数字
    expectErr(scalar('=AND("abc")'), "#VALUE!");
    expectErr(scalar("=AND()"), "#VALUE!");
    expectErr(scalar("=AND(1/0,TRUE)"), "#DIV/0!");
    expect(scalar("=OR(FALSE,0,FALSE)")).toBe(false);
    expect(scalar("=OR(FALSE,1)")).toBe(true);
    expect(scalar("=OR(Data!A1:B5)")).toBe(true); // 区域文本忽略、数字参与
    expectErr(scalar("=OR()"), "#VALUE!");
    expect(scalar("=NOT(FALSE)")).toBe(true);
    expect(scalar("=NOT(0)")).toBe(true);
    expect(scalar("=NOT(5)")).toBe(false);
    expectErr(scalar("=NOT(1,2)"), "#VALUE!");
    expect(scalar("=XOR(TRUE,FALSE)")).toBe(true);
    expect(scalar("=XOR(TRUE,TRUE)")).toBe(false);
    expect(scalar("=XOR(TRUE,TRUE,TRUE)")).toBe(true);
    expectErr(scalar("=XOR()"), "#VALUE!");
  });

  it("CHOOSE 惰性选择", () => {
    expect(scalar('=CHOOSE(2,"a","b","c")')).toBe("b");
    expect(scalar('=CHOOSE(1,"ok",1/0)')).toBe("ok");
    expect(scalar("=CHOOSE(2.9,10,20,30)")).toBe(20);
    expectErr(scalar('=CHOOSE(0,"a")'), "#VALUE!");
    expectErr(scalar('=CHOOSE(4,"a","b","c")'), "#VALUE!");
    expect(scalar('=CHOOSE(1,"a",1/0)')).toBe("a");
    expectErr(scalar('=CHOOSE(2,"a",1/0)'), "#DIV/0!");
    expectErr(scalar("=CHOOSE(1/0,1,2)"), "#DIV/0!");
  });
});

// ---------------------------------------------------------------------------
// 7. 文本函数
// ---------------------------------------------------------------------------

describe("文本函数", () => {
  it("LEFT / RIGHT / MID / LEN", () => {
    expect(scalar('=LEFT("hello",2)')).toBe("he");
    expect(scalar('=LEFT("abc")')).toBe("a");
    expect(scalar('=LEFT("abc",0)')).toBe("");
    expect(scalar('=LEFT("abc",10)')).toBe("abc");
    expectErr(scalar('=LEFT("abc",-1)'), "#VALUE!");
    expect(scalar('=RIGHT("hello",2)')).toBe("lo");
    expect(scalar('=RIGHT("abc")')).toBe("c");
    expect(scalar('=RIGHT("abc",0)')).toBe("");
    expectErr(scalar('=RIGHT("abc",-1)'), "#VALUE!");
    expect(scalar('=MID("hello",2,3)')).toBe("ell");
    expect(scalar('=MID("abc",1,0)')).toBe("");
    expectErr(scalar('=MID("abc",0,1)'), "#VALUE!");
    expectErr(scalar('=MID("abc",1,-1)'), "#VALUE!");
    expect(scalar('=LEN("hello")')).toBe(5);
    expect(scalar("=LEN(123)")).toBe(3);
    expect(scalar('=LEN("")')).toBe(0);
    expect(scalar("=LEN(C1)")).toBe(0);
  });

  it("FIND / SEARCH", () => {
    expect(scalar('=FIND("l","hello")')).toBe(3);
    expectErr(scalar('=FIND("L","hello")'), "#VALUE!"); // FIND 区分大小写
    expect(scalar('=FIND("l","hello",4)')).toBe(4);
    expectErr(scalar('=FIND("l","hello",5)'), "#VALUE!");
    expectErr(scalar('=FIND("z","hello")'), "#VALUE!");
    expectErr(scalar('=FIND("a","abc",0)'), "#VALUE!");
    expect(scalar('=SEARCH("L","hello")')).toBe(3); // SEARCH 不区分大小写
    expect(scalar('=SEARCH("?l","hello")')).toBe(2); // "?l" 匹配 "el"
    expect(scalar('=SEARCH("l*o","hello")')).toBe(3);
    expect(scalar('=SEARCH("o","hello")')).toBe(5);
    expect(scalar('=SEARCH("","abc",3)')).toBe(3);
    expectErr(scalar('=SEARCH("z","hello")'), "#VALUE!");
    expect(scalar('=SEARCH("l","hello",4)')).toBe(4);
  });

  it("SUBSTITUTE / REPLACE / TRIM", () => {
    expect(scalar('=SUBSTITUTE("a-b-c","-","+")')).toBe("a+b+c");
    expect(scalar('=SUBSTITUTE("a-b-c","-","+",2)')).toBe("a-b+c");
    expect(scalar('=SUBSTITUTE("abc","z","x")')).toBe("abc");
    expectErr(scalar('=SUBSTITUTE("abc","a","x",0)'), "#VALUE!");
    expect(scalar('=REPLACE("abcdef",2,3,"XY")')).toBe("aXYef");
    expectErr(scalar('=REPLACE("abcdef",0,1,"X")'), "#VALUE!");
    expect(scalar('=TRIM("  a   b  ")')).toBe("a b");
    expect(scalar('=TRIM("x")')).toBe("x");
  });

  it("UPPER / LOWER / PROPER", () => {
    expect(scalar('=UPPER("aBc")')).toBe("ABC");
    expect(scalar('=LOWER("AbC")')).toBe("abc");
    expect(scalar('=PROPER("hello WORLD")')).toBe("Hello World");
    expect(scalar("=PROPER(\"o'neil\")")).toBe("O'Neil");
  });

  it("CONCAT / CONCATENATE / TEXTJOIN", () => {
    expect(scalar('=CONCAT("a",1,TRUE)')).toBe("a1TRUE");
    expect(scalar("=CONCAT(Data!A1:B1)")).toBe("apple10");
    expect(scalar('=CONCAT("a",,"b")')).toBe("ab");
    expect(scalar('=CONCATENATE("x","y",1)')).toBe("xy1");
    expectErr(scalar('=CONCAT("a",1/0)'), "#DIV/0!");
    expect(scalar('=TEXTJOIN("-",TRUE,"a","","b")')).toBe("a-b");
    expect(scalar('=TEXTJOIN("-",FALSE,"a","","b")')).toBe("a--b");
    expect(scalar("=TEXTJOIN(\",\",TRUE,Data!A1:B2)")).toBe("apple,10,banana,20");
    expectErr(scalar('=TEXTJOIN("-",TRUE)'), "#VALUE!");
  });

  it("TEXT 数字与日期格式", () => {
    expect(scalar('=TEXT(5,"0.00")')).toBe("5.00");
    expect(scalar('=TEXT(5,"0")')).toBe("5");
    expect(scalar('=TEXT(1234.5,"#,##0.00")')).toBe("1,234.50");
    expect(scalar('=TEXT(1234.5,"#,##0")')).toBe("1,235");
    expect(scalar('=TEXT(-1234.5,"#,##0.00")')).toBe("-1,234.50");
    expect(scalar('=TEXT(0.256,"0.0%")')).toBe("25.6%");
    expect(scalar('=TEXT(0.25,"0%")')).toBe("25%");
    expect(scalar('=TEXT(1234.567,"0.00E+00")')).toBe("1.23E+03");
    expect(scalar('=TEXT(0.000123,"0.00E+00")')).toBe("1.23E-04");
    expect(scalar('=TEXT(45306,"yyyy-mm-dd")')).toBe("2024-01-15");
    expect(scalar('=TEXT(45306,"yyyy/m/d")')).toBe("2024/1/15");
    expect(scalar('=TEXT(45306,"yyyy年m月d日")')).toBe("2024年1月15日");
    expect(scalar('=TEXT(45306,"mm-dd")')).toBe("01-15");
    expect(scalar('=TEXT(0.5,"hh:mm:ss")')).toBe("12:00:00");
    expect(scalar('=TEXT("abc","@")')).toBe("abc");
    expect(scalar('=TEXT(42,"@")')).toBe("42");
    expect(scalar('=TEXT(12.5,"General")')).toBe("12.5");
    expect(scalar('=TEXT(12.5,"abc")')).toBe("12.5"); // 未知格式回退普通文本
    expect(scalar('=TEXT("abc","0.00")')).toBe("abc");
    expectErr(scalar("=TEXT(1/0,\"0.00\")"), "#DIV/0!");
  });

  it("VALUE", () => {
    expect(scalar('=VALUE("1,234.5")')).toBe(1234.5);
    expect(scalar('=VALUE("50%")')).toBe(0.5);
    expect(scalar('=VALUE(" 12 ")')).toBe(12);
    expect(scalar('=VALUE("-3.5")')).toBe(-3.5);
    expect(scalar("=VALUE(7)")).toBe(7);
    expect(scalar("=VALUE(C1)")).toBe(0);
    expectErr(scalar('=VALUE("abc")'), "#VALUE!");
    expectErr(scalar('=VALUE("1,23")'), "#VALUE!");
    expectErr(scalar("=VALUE(TRUE)"), "#VALUE!");
  });
});

// ---------------------------------------------------------------------------
// 8. 查找与引用函数
// ---------------------------------------------------------------------------

describe("查找与引用函数", () => {
  it("VLOOKUP 精确与近似", () => {
    expect(scalar('=VLOOKUP("cherry",Data!A1:C5,3,FALSE)')).toBe(7);
    expect(scalar('=VLOOKUP("cherry",Data!A1:C5,3,0)')).toBe(7);
    expect(scalar('=VLOOKUP("CHERRY",Data!A1:C5,3,FALSE)')).toBe(7);
    expect(scalar('=VLOOKUP("ch*",Data!A1:C5,3,FALSE)')).toBe(7);
    expect(scalar('=VLOOKUP("apricot",Data!A1:C5,2,FALSE)')).toBe(20);
    expectErr(scalar('=VLOOKUP("x",Data!A1:C5,3,FALSE)'), "#N/A");
    expectErr(scalar('=VLOOKUP("cherry",Data!A1:C5,5,FALSE)'), "#REF!");
    expectErr(scalar('=VLOOKUP("cherry",Data!A1:C5,0,FALSE)'), "#VALUE!");
    expect(scalar("=VLOOKUP(6,Sorted!A1:B3,2,TRUE)")).toBe("five");
    expect(scalar("=VLOOKUP(6,Sorted!A1:B3,2)")).toBe("five");
    expect(scalar("=VLOOKUP(10,Sorted!A1:B3,2,TRUE)")).toBe("ten");
    expect(scalar("=VLOOKUP(1,Sorted!A1:B3,2,TRUE)")).toBe("one");
    expectErr(scalar("=VLOOKUP(0,Sorted!A1:B3,2,TRUE)"), "#N/A");
  });

  it("HLOOKUP 精确与近似", () => {
    expect(scalar("=HLOOKUP(2,HTable!A1:C2,2,FALSE)")).toBe("b");
    expect(scalar("=HLOOKUP(3,HTable!A1:C2,2,0)")).toBe("c");
    expect(scalar("=HLOOKUP(2.5,HTable!A1:C2,2,TRUE)")).toBe("b");
    expectErr(scalar("=HLOOKUP(9,HTable!A1:C2,2,FALSE)"), "#N/A");
    expectErr(scalar("=HLOOKUP(1,HTable!A1:C2,3,FALSE)"), "#REF!");
    expectErr(scalar("=HLOOKUP(1,HTable!A1:C2,0,FALSE)"), "#VALUE!");
  });

  it("LOOKUP 向量与数组形式", () => {
    expect(scalar('=LOOKUP(2.5,{1,2,3},{"a","b","c"})')).toBe("b");
    expect(scalar('=LOOKUP(99,{1,2,3},{"a","b","c"})')).toBe("c");
    expectErr(scalar('=LOOKUP(0,{1,2},{"a","b"})'), "#N/A");
    expect(scalar("=LOOKUP(6,Sorted!A1:B3)")).toBe("five");
    expect(scalar("=LOOKUP(10,Sorted!A1:B3)")).toBe("ten");
    expect(scalar("=LOOKUP(2.5,HTable!A1:C2)")).toBe("b"); // 横向数组：首行查找/末行返回
    expectErr(scalar("=LOOKUP(0,Sorted!A1:B3)"), "#N/A");
  });

  it("INDEX：标量、整行/整列、越界", () => {
    expect(scalar("=INDEX(Data!A1:C5,3,2)")).toBe(10); // 第 3 行 cherry 的 Qty
    expect(scalar("=INDEX(Data!A1:C5,3,3)")).toBe(7);
    expect(scalar("=INDEX(Data!A1:C5,1,1)")).toBe("apple");
    expect(scalar("=INDEX({10,20;30,40},2,1)")).toBe(30);
    expect(scalar("=INDEX(Data!A1:C5,1,2)")).toBe(10);
    expect(scalar("=SUM(INDEX(Data!A1:C5,0,2))")).toBe(90);
    const row = engine.evaluate("=INDEX(Data!A1:C5,2,0)", AT);
    expectMatrixRows(row, [["banana", 20, 3]]);
    expect(isFormulaMatrix(row) && row.ref).toEqual({ sheet: "Data", r1: 1, c1: 0, r2: 1, c2: 2 });
    const col = engine.evaluate("=INDEX(Data!A1:C5,0,3)", AT);
    expectMatrixRows(col, [[5], [3], [7], [2], [4]]);
    expect(isFormulaMatrix(col) && col.ref).toEqual({ sheet: "Data", r1: 0, c1: 2, r2: 4, c2: 2 });
    const all = engine.evaluate("=INDEX(Data!A1:C5,0,0)", AT);
    expect(isFormulaMatrix(all) && all.rows.length).toBe(5);
    expect(scalar("=INDEX(Data!A1:C5,MATCH(\"cherry\",Data!A1:A5,0),3)")).toBe(7);
    expectErr(scalar("=INDEX(Data!A1:C5,10,1)"), "#REF!");
    expectErr(scalar("=INDEX(Data!A1:C5,1,9)"), "#REF!");
    expectErr(scalar("=INDEX(Data!A1:C5,-1,1)"), "#VALUE!");
  });

  it("MATCH：精确（含通配符）、升序近似、降序近似", () => {
    expect(scalar('=MATCH("banana",Data!A1:A5,0)')).toBe(2);
    expect(scalar('=MATCH("ap*",Data!A1:A5,0)')).toBe(1);
    expect(scalar('=MATCH("ch*",Data!A1:A5,0)')).toBe(3);
    expectErr(scalar('=MATCH("zz",Data!A1:A5,0)'), "#N/A");
    expect(scalar("=MATCH(10,{1,5,10,20},1)")).toBe(3);
    expect(scalar("=MATCH(6,{1,5,10,20},1)")).toBe(2);
    expect(scalar("=MATCH(6,{1,5,10,20})")).toBe(2);
    expectErr(scalar("=MATCH(0,{1,5,10,20},1)"), "#N/A");
    expect(scalar("=MATCH(6,{10,8,5,2},-1)")).toBe(2);
    expect(scalar("=MATCH(10,{10,8,5,2},-1)")).toBe(1);
    expectErr(scalar("=MATCH(11,{10,8,5,2},-1)"), "#N/A");
    expect(scalar("=MATCH(20,Data!B1:B5,0)")).toBe(2);
  });

  it("ROW / COLUMN / ROWS / COLUMNS", () => {
    expect(scalar("=ROW()", { sheet: "Sheet1", row: 2, col: 0 })).toBe(3);
    expect(scalar("=COLUMN()", { sheet: "Sheet1", row: 0, col: 1 })).toBe(2);
    expect(scalar("=ROW(B5)")).toBe(5);
    expect(scalar("=ROW(A2:B4)")).toBe(2);
    expect(scalar("=ROW(A:A)")).toBe(1);
    expect(scalar("=COLUMN(C1)")).toBe(3);
    expect(scalar("=COLUMN(B2:D4)")).toBe(2);
    expect(scalar("=COLUMN(A:B)")).toBe(1);
    expect(scalar("=ROW(Data!C3)")).toBe(3);
    expectErr(scalar("=ROW(1+2)"), "#VALUE!");
    expect(scalar("=ROWS(Data!A1:C5)")).toBe(5);
    expect(scalar("=ROWS({1,2;3,4})")).toBe(2);
    expect(scalar("=COLUMNS(Data!A1:C5)")).toBe(3);
    expect(scalar("=COLUMNS({1,2;3,4})")).toBe(2);
    expect(scalar("=ROWS(A:A)")).toBe(1048576);
    expect(scalar("=COLUMNS(A:A)")).toBe(1);
    expect(scalar("=ROWS(1:1)")).toBe(1);
    expect(scalar("=COLUMNS(1:3)")).toBe(16384);
    expect(scalar("=ROWS(5)")).toBe(1);
    expectErr(scalar("=ROWS()"), "#VALUE!");
  });

  it("OFFSET：偏移、尺寸、带新 ref、越界", () => {
    expect(scalar("=OFFSET(Data!A1,1,1)")).toBe(20);
    expect(scalar("=OFFSET(Data!B2,-1,-1)")).toBe("apple");
    expectMatrixRows(engine.evaluate("=OFFSET(Data!A1,0,0,2,2)", AT), [
      ["apple", 10],
      ["banana", 20]
    ]);
    expect(scalar("=SUM(OFFSET(Data!A1,2,1,2,1))")).toBe(40);
    expect(scalar("=SUM(OFFSET(Data!A1:B2,3,0))")).toBe(30 + 20); // A4:B5 = apple,30,apricot,20
    const off = engine.evaluate("=OFFSET(Data!A1,1,1,2,2)", AT);
    expect(isFormulaMatrix(off) && off.ref).toEqual({ sheet: "Data", r1: 1, c1: 1, r2: 2, c2: 2 });
    expect(scalar("=ROW(OFFSET(Data!A1,3,0))")).toBe(4);
    expect(scalar("=COLUMN(OFFSET(Data!A1,0,2))")).toBe(3);
    expectErr(scalar("=OFFSET(Data!A1,-1,0)"), "#REF!");
    expectErr(scalar("=OFFSET(Data!A1,0,0,0,1)"), "#REF!");
    expectErr(scalar("=OFFSET(Data!A1,0,0,1,-2)"), "#REF!");
    expectErr(scalar("=OFFSET(Data!A1,1048576,0)"), "#REF!");
    expectErr(scalar("=OFFSET(Data!A1,0,16384)"), "#REF!");
    expectErr(scalar("=OFFSET(Data!A1,1)"), "#VALUE!");
  });
});

// ---------------------------------------------------------------------------
// 9. 日期函数与日期序列
// ---------------------------------------------------------------------------

describe("日期序列与日期函数", () => {
  it("1900 系统序列与 1900-02-29 闰年 bug", () => {
    expect(scalar("=DATE(1900,1,1)")).toBe(1);
    expect(scalar("=DATE(1900,2,28)")).toBe(59);
    expect(scalar("=DATE(1900,2,29)")).toBe(60); // 虚构的 1900-02-29
    expect(scalar("=DATE(1900,3,1)")).toBe(61);
    expect(scalar("=DATE(2024,1,15)")).toBe(45306);
    expect(scalar("=YEAR(60)")).toBe(1900);
    expect(scalar("=MONTH(60)")).toBe(2);
    expect(scalar("=DAY(60)")).toBe(29);
    expect(scalar("=DAY(59)")).toBe(28);
    expect(scalar("=DAY(61)")).toBe(1);
    expect(scalar("=MONTH(61)")).toBe(3);
    expect(scalar("=YEAR(45306)")).toBe(2024);
    expect(scalar("=MONTH(45306)")).toBe(1);
    expect(scalar("=DAY(45306)")).toBe(15);
    expect(scalar("=DAY(DATE(1900,2,28))")).toBe(28);
  });

  it("DATE 进位/借位与年份规则", () => {
    expect(scalar("=DATE(2024,13,1)")).toBe(DATE_JS(2025, 1, 1));
    expect(scalar("=DATE(2024,1,0)")).toBe(DATE_JS(2023, 12, 31));
    expect(scalar("=DATE(2024,0,1)")).toBe(DATE_JS(2023, 12, 1));
    expect(scalar("=DATE(2023,2,30)")).toBe(scalar("=DATE(2023,3,2)"));
    expect(scalar("=DATE(99,1,1)")).toBe(scalar("=DATE(1999,1,1)"));
    expect(scalar("=YEAR(DATE(2024,13,1))")).toBe(2025);
    expectErr(scalar("=DATE(10000,1,1)"), "#NUM!");
    expectErr(scalar("=DATE(-1,1,1)"), "#NUM!");
  });

  it("WEEKDAY 返回类型", () => {
    // 2024-01-15 是周一（序列 45306）
    expect(scalar("=WEEKDAY(45306)")).toBe(2);
    expect(scalar("=WEEKDAY(45306,1)")).toBe(2);
    expect(scalar("=WEEKDAY(45306,2)")).toBe(1);
    expect(scalar("=WEEKDAY(45306,3)")).toBe(0);
    expect(scalar("=WEEKDAY(45306,11)")).toBe(1);
    expect(scalar("=WEEKDAY(45306,12)")).toBe(7); // 周二=1，则周一为 7
    expect(scalar("=WEEKDAY(45306,17)")).toBe(2); // 周日=1，则周一为 2
    // 1900 系统：序列 1（1900-01-01，周一）
    expect(scalar("=WEEKDAY(1)")).toBe(2);
    // 2024-01-14 是周日
    expect(scalar("=WEEKDAY(45305,1)")).toBe(1);
    expectErr(scalar("=WEEKDAY(45306,4)"), "#NUM!");
  });

  it("EDATE 加月并钳制月末", () => {
    expect(scalar("=EDATE(DATE(2024,1,31),1)")).toBe(scalar("=DATE(2024,2,29)"));
    expect(scalar("=EDATE(DATE(2023,1,31),1)")).toBe(scalar("=DATE(2023,2,28)"));
    expect(scalar("=EDATE(DATE(2024,3,31),-1)")).toBe(scalar("=DATE(2024,2,29)"));
    expect(scalar("=EDATE(DATE(2024,1,15),12)")).toBe(scalar("=DATE(2025,1,15)"));
    expect(scalar("=EDATE(DATE(2024,1,15),-1)")).toBe(scalar("=DATE(2023,12,15)"));
    expect(scalar("=EDATE(DATE(2024,5,31),1)")).toBe(scalar("=DATE(2024,6,30)"));
    expect(scalar("=EDATE(45306,1)")).toBe(scalar("=DATE(2024,2,15)"));
  });

  it("TODAY / NOW 使用 host.now 与纯 UTC 计算", () => {
    const fixed = new Date(Date.UTC(2024, 0, 15, 18, 30, 45));
    const host = createHost({ Sheet1: [[1]] }, { now: () => fixed });
    const e = new FormulaEngine(host);
    expect(e.evaluateScalar("=TODAY()", AT)).toBe(45306);
    expect(e.evaluateScalar("=NOW()", AT) as number).toBeCloseTo(45306 + (18 * 3600 + 30 * 60 + 45) / 86400, 6);
  });

  it("1904 日期系统", () => {
    const host1904 = createHost(
      { Sheet1: [[1]] },
      { date1904: true, now: () => new Date(Date.UTC(2024, 0, 15, 6, 0, 0)) }
    );
    const e = new FormulaEngine(host1904);
    expect(e.evaluateScalar("=DATE(1904,1,1)", AT)).toBe(0);
    expect(e.evaluateScalar("=DATE(1904,1,2)", AT)).toBe(1);
    expect(e.evaluateScalar("=YEAR(0)", AT)).toBe(1904);
    expect(e.evaluateScalar("=DATE(2024,1,15)", AT)).toBe(43844);
    expect(e.evaluateScalar("=TODAY()", AT)).toBe(43844);
    expect(e.evaluateScalar("=WEEKDAY(0,1)", AT)).toBe(6); // 1904-01-01 是周五
    expect(e.evaluateScalar("=YEAR(43844)", AT)).toBe(2024);
    expect(e.evaluateScalar("=MONTH(43844)", AT)).toBe(1);
    expect(e.evaluateScalar("=DAY(43844)", AT)).toBe(15);
    expect(e.evaluateScalar("=EDATE(0,1)", AT)).toBe(e.evaluateScalar("=DATE(1904,2,1)", AT));
    expectErr(e.evaluate("=DATE(1900,1,1)", AT), "#NUM!"); // 1904 系统早于序列 0
  });
});

/** 计算公历日期在 1900 系统的序列号（测试用对照值，独立于被测实现） */
function DATE_JS(year: number, month1: number, day: number): number {
  const t = Date.UTC(year, month1 - 1, day);
  return Math.round((t - Date.UTC(1899, 11, 30)) / 86400000);
}

// ---------------------------------------------------------------------------
// 10. 信息函数
// ---------------------------------------------------------------------------

describe("信息函数", () => {
  it("ISBLANK / ISNUMBER / ISTEXT", () => {
    expect(scalar("=ISBLANK(C1)")).toBe(true); // 空单元格
    expect(scalar("=ISBLANK(A1)")).toBe(false);
    expect(scalar('=ISBLANK("")')).toBe(false); // 空串为 FALSE
    expect(scalar("=ISBLANK(0)")).toBe(false);
    expect(scalar("=ISBLANK(B1)")).toBe(false); // 空串单元格
    expect(scalar("=ISNUMBER(5)")).toBe(true);
    expect(scalar('=ISNUMBER("5")')).toBe(false);
    expect(scalar("=ISNUMBER(A1)")).toBe(true);
    expect(scalar('=ISNUMBER("abc")')).toBe(false);
    expect(scalar("=ISTEXT(\"a\")")).toBe(true);
    expect(scalar("=ISTEXT(5)")).toBe(false);
    expect(scalar("=ISTEXT(C1)")).toBe(false);
    expectErr(scalar("=ISBLANK()"), "#VALUE!");
  });

  it("ISERROR / ISERR / ISNA / NA", () => {
    expect(scalar("=ISERROR(1/0)")).toBe(true);
    expect(scalar("=ISERROR(#N/A)")).toBe(true);
    expect(scalar("=ISERROR(#REF!)")).toBe(true);
    expect(scalar("=ISERROR(5)")).toBe(false);
    expect(scalar("=ISERR(1/0)")).toBe(true);
    expect(scalar("=ISERR(#N/A)")).toBe(false); // ISERR 排除 #N/A
    expect(scalar("=ISNA(#N/A)")).toBe(true);
    expect(scalar("=ISNA(1/0)")).toBe(false);
    expect(scalar("=ISNA(NA())")).toBe(true);
    expectErr(scalar("=NA()"), "#N/A");
    expect(scalar("=TRUE()")).toBe(true);
    expect(scalar("=FALSE()")).toBe(false);
    expectErr(scalar("=TRUE(1)"), "#VALUE!");
  });
});

// ---------------------------------------------------------------------------
// 11. 数组常量与广播
// ---------------------------------------------------------------------------

describe("数组常量与广播", () => {
  it("数组常量求值为矩阵并逐元素运算", () => {
    expectMatrixRows(engine.evaluate("={1,2;3,4}", AT), [
      [1, 2],
      [3, 4]
    ]);
    expectMatrixRows(engine.evaluate("={1,2;3,4}+1", AT), [
      [2, 3],
      [4, 5]
    ]);
    expectMatrixRows(engine.evaluate("=-{1,2}", AT), [[-1, -2]]);
    expectMatrixRows(engine.evaluate("={1,2}={1,3}", AT), [[true, false]]);
    expectMatrixRows(engine.evaluate('={"a","b"}&1', AT), [["a1", "b1"]]);
    expectMatrixRows(engine.evaluate("={1,2;3,4}*{2,2}", AT), [
      [2, 4],
      [6, 8]
    ]);
    expect(scalar("=SUM({1,2;3,4})")).toBe(10);
    expect(scalar("=MAX({1,5;3,4})")).toBe(5);
    const badSum = engine.evaluate("=SUM(1/0+{1,2})", AT);
    expectErr(badSum, "#DIV/0!");
  });

  it("广播规则：行/列相等或其一为 1，否则 #N/A", () => {
    expectMatrixRows(engine.evaluate("={1,2}+{10,20}", AT), [[11, 22]]);
    expectMatrixRows(engine.evaluate("={1;2}+{10,20}", AT), [
      [11, 21],
      [12, 22]
    ]);
    expectMatrixRows(engine.evaluate("={1,2}+{10;20}", AT), [
      [11, 12],
      [21, 22]
    ]);
    expectMatrixRows(engine.evaluate("={1,2;3,4}+{10,20;30,40}", AT), [
      [11, 22],
      [33, 44]
    ]);
    expectErr(engine.evaluate("={1,2,3}+{1,2}", AT), "#N/A");
    expectErr(engine.evaluate("={1;2}+{1;2;3}", AT), "#N/A");
  });

  it("矩阵内错误逐元素传播", () => {
    expectMatrixRows(engine.evaluate("={1,1/0}+1", AT), [[2, formulaError("#DIV/0!")]]);
    expectMatrixRows(engine.evaluate('={1,2}&{1/0,"x"}', AT), [[formulaError("#DIV/0!"), "2x"]]);
    expectMatrixRows(engine.evaluate("={1,2}+{1,1/0}", AT), [[2, formulaError("#DIV/0!")]]);
    expectErr(scalar("=SUM({1,1/0})"), "#DIV/0!");
  });

  it("evaluateScalar 对多元素矩阵返回 #VALUE!，1x1 取唯一元素", () => {
    expectErr(scalar("={1,2;3,4}"), "#VALUE!");
    expectErr(scalar("={1,2}"), "#VALUE!");
    expect(scalar("={5}")).toBe(5);
    expect(scalar("=SUM({5})")).toBe(5);
    expect(scalar("=INDEX(Data!A1:C5,1,1)")).toBe("apple");
  });
});

// ---------------------------------------------------------------------------
// 12. 未知函数、参数个数错误与防御性行为
// ---------------------------------------------------------------------------

describe("未知函数回调与容错", () => {
  it("未知函数触发 onUnknownFunction 并返回 #NAME?，惰性分支不触发", () => {
    const calls: string[] = [];
    const e = new FormulaEngine(mainHost, { onUnknownFunction: n => calls.push(n) });
    expectErr(e.evaluate("=NOPE(1)", AT), "#NAME?");
    expect(calls).toEqual(["NOPE"]);
    calls.length = 0;
    expect(e.evaluateScalar("=IF(TRUE,1,NOPE(2))", AT)).toBe(1);
    expect(e.evaluateScalar("=IFERROR(1,NOPE(2))", AT)).toBe(1);
    expect(e.evaluateScalar("=CHOOSE(1,5,NOPE(2))", AT)).toBe(5);
    expect(e.evaluateScalar("=IF(TRUE,1,0)+0", AT)).toBe(1);
    expect(calls).toEqual([]);
    expectErr(e.evaluate("=IF(FALSE,1,NOPE(2))", AT), "#NAME?");
    expect(calls).toEqual(["NOPE"]);
  });

  it("参数个数错误返回 #VALUE! 不抛异常", () => {
    expectErr(scalar("=ABS(1,2)"), "#VALUE!");
    expectErr(scalar("=LEFT()"), "#VALUE!");
    expectErr(scalar("=MID(\"a\",1)"), "#VALUE!");
    expectErr(scalar("=IF(1)"), "#VALUE!");
    expectErr(scalar("=SUMIF(1)"), "#VALUE!");
    expectErr(scalar("=VLOOKUP(1)"), "#VALUE!");
    expectErr(scalar("=INDEX(Data!A1:B2)"), "#VALUE!");
    expectErr(scalar("=MOD(1)"), "#VALUE!");
    expectErr(scalar("=ROUND()"), "#VALUE!");
    expectErr(scalar("=TODAY(1)"), "#VALUE!");
  });

  it("宿主 getCell / usedBounds 抛异常时求值不抛异常", () => {
    const badHost: FormulaHost = {
      sheetNames: () => ["Sheet1"],
      getCell: () => {
        throw new Error("boom");
      },
      usedBounds: () => {
        throw new Error("boom");
      }
    };
    const e = new FormulaEngine(badHost);
    expect(e.evaluateScalar("=A1", AT)).toBeNull();
    expect(e.evaluateScalar("=A1+1", AT)).toBe(1);
    expect(e.evaluateScalar("=SUM(A:A)", AT)).toBe(0);
    // 未知表 → #REF!
    expectErr(e.evaluate("=Other!A1", AT), "#REF!");
  });

  it("公开辅助函数：formulaError / isFormulaError / isFormulaMatrix", () => {
    const err = formulaError("#NUM!");
    expect(err.error).toBe("#NUM!");
    expect(err.isFormulaError).toBe(true);
    expect(isFormulaError(err)).toBe(true);
    expect(isFormulaError(1)).toBe(false);
    expect(isFormulaError(null)).toBe(false);
    const m = engine.evaluate("={1,2;3,4}", AT);
    expect(isFormulaMatrix(m)).toBe(true);
    expect(isFormulaMatrix([1, 2])).toBe(false);
    expect(isFormulaMatrix(5)).toBe(false);
    expect(isFormulaMatrix(null)).toBe(false);
  });
});
