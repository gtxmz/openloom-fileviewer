import { describe, expect, it } from "vitest";
import { charsToPx, defaultDigitWidthPx } from "../colwidth";

describe("列宽换算（默认字体 MDW）", () => {
  it("按默认字体与字号估算 MDW", () => {
    expect(defaultDigitWidthPx({ name: "Calibri", sizePt: 11 })).toBe(7);
    expect(defaultDigitWidthPx({ name: "宋体", sizePt: 11 })).toBe(8);
    expect(defaultDigitWidthPx({ name: "SimSun", sizePt: 11 })).toBe(8);
    expect(defaultDigitWidthPx({ name: "微软雅黑", sizePt: 11 })).toBe(8);
    expect(defaultDigitWidthPx({ name: "等线", sizePt: 11 })).toBe(8);
    expect(defaultDigitWidthPx({ name: "Arial", sizePt: 10 })).toBe(7);
    expect(defaultDigitWidthPx({ name: "Calibri", sizePt: 12 })).toBe(8);
    expect(defaultDigitWidthPx(undefined)).toBe(7);
    expect(defaultDigitWidthPx({ name: "宋体" })).toBe(8);
  });

  it("字符数按 MDW 换算为像素", () => {
    // 宋体 11（MDW=8）对应 WPS/Office 显示的列宽
    expect(charsToPx(9.25, 8)).toBe(74);
    expect(charsToPx(16.125, 8)).toBe(129);
    expect(charsToPx(24.875, 8)).toBe(199);
    expect(charsToPx(10.125, 8)).toBe(81);
    // Calibri 11（MDW=7）
    expect(charsToPx(16, 7)).toBe(112);
    expect(charsToPx(8.43, 7)).toBe(59);
    expect(charsToPx(0, 8)).toBe(0);
    expect(charsToPx(Number.NaN, 8)).toBe(0);
  });
});
