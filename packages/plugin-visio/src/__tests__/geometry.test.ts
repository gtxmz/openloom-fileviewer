import { describe, expect, it } from "vitest";
import {
  evalNurbs,
  parseNurbsFormula,
  parsePolylineA,
  sampleNurbs,
  type NurbsCurve
} from "../vsdx/geometry";
import { evalFormula, type FormulaEnv } from "../vsdx/formula";

const EMPTY_ENV: FormulaEnv = {
  ref: () => undefined,
  local: () => undefined
};

function evalF(expr: string): unknown {
  return evalFormula(expr, EMPTY_ENV);
}

describe("Visio 几何辅助", () => {
  it("parsePolylineA 解析 POLYLINE 与裸数字对", () => {
    expect(parsePolylineA("POLYLINE(1,2, 3.5,-4)")).toEqual([
      [1, 2],
      [3.5, -4]
    ]);
    expect(parsePolylineA("0,0 10,5")).toEqual([
      [0, 0],
      [10, 5]
    ]);
    expect(parsePolylineA("")).toEqual([]);
  });

  it("parseNurbsFormula 反推次数/节点/控制点并 de Boor 求值", () => {
    // 二次 NURBS：节点 [0,0,0,1,1,1]，控制点 (0,0),(1,2),(2,0)，权重 1
    const curve = parseNurbsFormula("NURBS(0,0,0,1,1,1,2, 1,0,0, 1,1,2, 1,2,0)");
    expect(curve).toBeTruthy();
    const c = curve as NurbsCurve;
    expect(c.degree).toBe(2);
    expect(c.points).toHaveLength(3);
    const start = evalNurbs(c, 0);
    const mid = evalNurbs(c, 0.5);
    const end = evalNurbs(c, 1);
    expect(start?.[0]).toBeCloseTo(0, 6);
    expect(start?.[1]).toBeCloseTo(0, 6);
    // u=0.5 时二次 B 样条为 0.25P0 + 0.5P1 + 0.25P2 = (1, 1)
    expect(mid?.[0]).toBeCloseTo(1, 4);
    expect(mid?.[1]).toBeCloseTo(1, 4);
    expect(end?.[0]).toBeCloseTo(2, 4);
    expect(end?.[1]).toBeCloseTo(0, 4);
    const pts = sampleNurbs(c, 8);
    expect(pts.length).toBe(9);
    expect(curve).toBeDefined();
  });

  it("parseNurbsFormula 对非法公式返回 undefined", () => {
    expect(parseNurbsFormula("1,2,3")).toBeUndefined();
    expect(parseNurbsFormula("NURBS()")).toBeUndefined();
  });
});

describe("ShapeSheet 公式新增函数", () => {
  it("数学与类型判断函数", () => {
    expect(evalF("ROUNDUP(3.14159,2)")).toBeCloseTo(3.15, 6);
    expect(evalF("ROUNDDOWN(3.149,2)")).toBeCloseTo(3.14, 6);
    expect(evalF("FACT(5)")).toBe(120);
    expect(evalF("GCD(12,18)")).toBe(6);
    expect(evalF("COMBIN(5,2)")).toBe(10);
    expect(evalF("ISNUMBER(12)")).toBe(true);
    expect(evalF("ISTEXT(\"a\")")).toBe(true);
    expect(evalF("ISLOGICAL(TRUE)")).toBe(true);
    expect(evalF("AVERAGE(1,2,3,4)")).toBeCloseTo(2.5, 6);
    expect(evalF("MEDIAN(3,1,2)")).toBe(2);
    expect(evalF("COUNT(1,2,3)")).toBe(3);
    expect(evalF("SUMSQ(3,4)")).toBe(25);
  });

  it("文本与格式函数", () => {
    expect(evalF("CONCATENATE(\"a\",\"b\",1)")).toBe("ab1");
    expect(evalF("LEFT(\"Visio\",3)")).toBe("Vis");
    expect(evalF("RIGHT(\"Visio\",2)")).toBe("io");
    expect(evalF("MID(\"Visio\",2,3)")).toBe("isi");
    expect(evalF("LEN(\"Visio\")")).toBe(5);
    expect(evalF("UPPER(\"aB\")")).toBe("AB");
    expect(evalF("TRIM(\"  a   b \")")).toBe("a b");
    expect(evalF("SUBSTITUTE(\"a-b-c\",\"-\",\"+\")")).toBe("a+b+c");
    expect(evalF("SUBSTITUTE(\"a-b-c\",\"-\",\"+\",2)")).toBe("a-b+c");
    expect(evalF("REPLACE(\"abcdef\",2,3,\"X\")")).toBe("aXef");
    expect(evalF("FIND(\"s\",\"Visio\")")).toBe(3);
    expect(evalF("EXACT(\"a\",\"A\")")).toBe(false);
    expect(evalF("RGB(255,0,16)")).toBe("#FF0010");
    expect(evalF("TEXT(0.256,\"0%\")")).toBe("26%");
    expect(evalF("FIXED(1234.5,1)")).toBe("1,234.5");
    expect(evalF("REPT(\"ab\",3)")).toBe("ababab");
    expect(evalF("CODE(\"A\")")).toBe(65);
    expect(evalF("CHAR(65)")).toBe("A");
  });

  it("几何公式辅助函数返回逗号拼接文本", () => {
    expect(evalF("POLYLINE(1,2,3,4)")).toBe("1,2,3,4");
    expect(evalF("NURBS(0,0,1,1,2,1,0,0)")).toBe("0,0,1,1,2,1,0,0");
    expect(evalF("SETATREF(5)")).toBe(5);
    expect(evalF("GETVAL(7)")).toBe(7);
  });
});
