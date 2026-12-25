import { describe, expect, it } from "vitest";
import {
  evalFormula,
  formatDateValue,
  isDateFormatMask,
  parseDateLikeNumber,
  type FormulaEnv
} from "../vsdx/formula";

const EMPTY_ENV: FormulaEnv = {
  ref: () => undefined,
  local: () => undefined
};

function evalF(expr: string): unknown {
  return evalFormula(expr, EMPTY_ENV);
}

describe("Visio 日期与公式辅助", () => {
  it("日期字符串、DATEVALUE 与 DATE 转换为 OLE 序列号", () => {
    expect(parseDateLikeNumber("2025-03-10T00:00:00")).toBeCloseTo(45726, 4);
    expect(parseDateLikeNumber("2025-01-01")).toBeCloseTo(45658, 4);
    expect(parseDateLikeNumber("3/10/2025")).toBeCloseTo(45726, 4);
    expect(parseDateLikeNumber("不是日期")).toBeUndefined();
    expect(evalF('DATEVALUE("2025-01-01")')).toBe(45658);
    expect(evalF('DATEVALUE("2025-12-31")')).toBe(46022);
    expect(evalF("DATE(2025,3,10)")).toBeCloseTo(45726, 4);
    // 日期字符串参与算术时按 OLE 序列号参与计算
    expect(evalF('DATEVALUE("2025-03-10") - DATEVALUE("2025-03-09")')).toBeCloseTo(1, 6);
  });

  it("日期掩码识别与格式化输出", () => {
    expect(isDateFormatMask("{{yyyy年M月}}")).toBe(true);
    expect(isDateFormatMask("{{M/d}}")).toBe(true);
    expect(isDateFormatMask("{{M'月'}}")).toBe(true);
    expect(isDateFormatMask("0.00")).toBe(false);
    expect(isDateFormatMask("General")).toBe(false);
    expect(formatDateValue(45658, "{{yyyy年M月}}")).toBe("2025年1月");
    expect(formatDateValue(46022.99998842592, "{{yyyy年M月}}")).toBe("2025年12月");
    expect(formatDateValue(45726, "{{M/d}}")).toBe("3/10");
    expect(formatDateValue(46022.99998842592, "{{M'月'}}")).toBe("12月");
    expect(evalF('TEXT(DATEVALUE("2025-12-31"), "{{yyyy年M月}}")')).toBe("2025年12月");
  });

  it("NOW/TODAY 返回本地时间 OLE 序列号", () => {
    const now = evalF("NOW()") as number;
    const today = evalF("TODAY()") as number;
    expect(Number.isFinite(now)).toBe(true);
    // 当前日期晚于 2025-12-31（46022）
    expect(today).toBeGreaterThan(46022);
    expect(today).toBe(Math.floor(now));
    expect(evalF("FLOOR(NOW())")).toBe(today);
  });

  it("ATAN2 采用 Visio 的 ATAN2(y, x) 参数顺序", () => {
    expect(evalF("ATAN2(1, 1)")).toBeCloseTo(Math.PI / 4, 6);
    expect(evalF("ATAN2(4, 0)")).toBeCloseTo(Math.PI / 2, 6);
    expect(evalF("ATAN2(0, 2)")).toBeCloseTo(0, 6);
    expect(evalF("ATAN2(-1, -1)")).toBeCloseTo(-3 * Math.PI / 4, 6);
  });
});
