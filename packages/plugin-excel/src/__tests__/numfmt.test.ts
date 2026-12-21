import { describe, expect, it } from "vitest";
import {
  builtinFormat,
  formatCellValue,
  formatExcelDate,
  formatGeneral,
  isDateFormat,
  splitSections
} from "../numfmt";

describe("numfmt 数字格式", () => {
  it("General 格式", () => {
    expect(formatGeneral(123)).toBe("123");
    expect(formatGeneral(0.1 + 0.2)).toBe("0.3");
    expect(formatGeneral(0)).toBe("0");
    expect(formatCellValue(45000, undefined)).toBe("45000");
    expect(formatCellValue(45000, "General")).toBe("45000");
    expect(formatCellValue(12.5, "@")).toBe("12.5");
  });

  it("整数/小数/千分位", () => {
    expect(formatCellValue(1234.5, "0")).toBe("1235");
    expect(formatCellValue(1234.5, "0.00")).toBe("1234.50");
    expect(formatCellValue(1234567, "#,##0")).toBe("1,234,567");
    expect(formatCellValue(-1234.5, "#,##0.00")).toBe("-1,234.50");
    expect(formatCellValue(0.5, "#.00")).toBe(".50");
    expect(formatCellValue(1234.5, "#,##0.0")).toBe("1,234.5");
  });

  it("百分比、科学计数与尾部逗号缩放", () => {
    expect(formatCellValue(0.256, "0%")).toBe("26%");
    expect(formatCellValue(0.1234, "0.00%")).toBe("12.34%");
    expect(formatCellValue(123, "0.00E+00")).toBe("1.23E+02");
    expect(formatCellValue(0.000123, "0.00E+00")).toBe("1.23E-04");
    expect(formatCellValue(-123, "0.00E+00")).toBe("-1.23E+02");
    expect(formatCellValue(1234567, "#,##0,")).toBe("1,235");
    expect(formatCellValue(1234567, "0.0,,")).toBe("1.2");
  });

  it("多段格式：正;负;零;文本", () => {
    const fmt = '#,##0;(#,##0);"-"';
    expect(formatCellValue(1234, fmt)).toBe("1,234");
    expect(formatCellValue(-1234, fmt)).toBe("(1,234)");
    expect(formatCellValue(0, fmt)).toBe("-");
    expect(formatCellValue("abc", '"文本:"@')).toBe("文本:abc");
    expect(formatCellValue("abc", "General")).toBe("abc");
    expect(formatCellValue(-12.3, "0.00;[Red]-0.00")).toBe("-12.30");
    expect(formatCellValue(-1234, "#,##0 ;[Red](#,##0)")).toBe("(1,234)");
  });

  it("会计格式清洗（下划线/星号/引号）", () => {
    expect(formatCellValue(1234.5, '_($* #,##0.00_);_($* (#,##0.00);_($* "-"??_);_(@_)')).toBe(" $1,234.50 ");
  });

  it("日期时间序列号", () => {
    expect(formatCellValue(45000, "yyyy-mm-dd")).toBe("2023-03-15");
    expect(formatCellValue(45000.5, "yyyy-mm-dd hh:mm:ss")).toBe("2023-03-15 12:00:00");
    expect(formatCellValue(45000, "yyyy/m/d")).toBe("2023/3/15");
    expect(formatCellValue(45000, "d-mmm-yy")).toBe("15-Mar-23");
    expect(formatCellValue(45000, "m/d/yy h:mm")).toBe("3/15/23 0:00");
    expect(formatCellValue(45000, 14)).toBe("03-15-23");
    expect(formatCellValue(0.75, "h:mm AM/PM")).toBe("6:00 PM");
    expect(formatCellValue(0.25, "h:mm AM/PM")).toBe("6:00 AM");
    expect(formatCellValue(1, "yyyy-mm-dd")).toBe("1900-01-01");
    expect(formatCellValue(59, "yyyy-mm-dd")).toBe("1900-02-28");
    expect(formatCellValue(60, "yyyy-mm-dd")).toBe("1900-02-29");
    expect(formatCellValue(61, "yyyy-mm-dd")).toBe("1900-03-01");
    expect(formatExcelDate(45.5, "[h]:mm")).toBe("1092:00");
    expect(formatCellValue(0.5, "[h]:mm:ss")).toBe("12:00:00");
    expect(formatExcelDate(45000, "yyyy-mm-dd", true)).toBe("2027-03-16");
    expect(formatExcelDate(45000.75, "hh:mm:ss")).toBe("18:00:00");
  });

  it("文本输入只受文本段影响", () => {
    expect(formatCellValue("hello", "0.00")).toBe("hello");
    expect(formatCellValue("hello", '"前缀-"@')).toBe("前缀-hello");
  });

  it("日期格式判定", () => {
    expect(isDateFormat("yyyy-mm-dd")).toBe(true);
    expect(isDateFormat("d-mmm-yy")).toBe(true);
    expect(isDateFormat("h:mm AM/PM")).toBe(true);
    expect(isDateFormat("mm:ss.0")).toBe(true);
    expect(isDateFormat("0.00")).toBe(false);
    expect(isDateFormat("#,##0 ;(#,##0)")).toBe(false);
    expect(isDateFormat("0.00E+00")).toBe(false);
    expect(isDateFormat('"USD " #,##0')).toBe(false);
    expect(isDateFormat("#,##0\"元\"")).toBe(false);
  });

  it("格式分段与内置表", () => {
    expect(splitSections('#,##0;(#,##0);"-";@')).toHaveLength(4);
    expect(splitSections('0.00;[Red]"a;b"')).toHaveLength(2);
    expect(builtinFormat(2)).toBe("0.00");
    expect(builtinFormat(14)).toBe("mm-dd-yy");
    expect(builtinFormat(49)).toBe("@");
    expect(builtinFormat(999)).toBeUndefined();
    expect(formatCellValue(1234.5, 4)).toBe("1,234.50");
    expect(formatCellValue(0.25, 9)).toBe("25%");
  });
});
