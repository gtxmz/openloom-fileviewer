import { describe, expect, it } from "vitest";
import { applyDrawingTransforms, applyTintShade, hexPercent, hexToRgb, rgbToCss, rgbToHex } from "../layout/color";
import { cssFontFamily } from "../layout/font";
import { measureText, wrapText, type TextMetricsStyle } from "../layout/text";
import { eighthPtToPx, emuToPx, halfPtToPx, ptToPx, twipToPx } from "../layout/units";

describe("单位换算", () => {
  it("常见 Office 单位转 px", () => {
    expect(ptToPx(72)).toBe(96);
    expect(twipToPx(1440)).toBeCloseTo(96, 5);
    expect(emuToPx(914400)).toBe(96);
    expect(halfPtToPx(24)).toBe(16); // 12pt → 16px
    expect(eighthPtToPx(8)).toBeCloseTo(1.333, 2);
  });
});

describe("颜色", () => {
  it("十六进制与 CSS", () => {
    expect(hexToRgb("FF0000")).toEqual({ r: 255, g: 0, b: 0 });
    expect(hexToRgb("#00ff80")).toEqual({ r: 0, g: 255, b: 128 });
    expect(hexToRgb("F00")).toEqual({ r: 255, g: 0, b: 0 });
    expect(hexToRgb("FFFF0000")).toEqual({ r: 255, g: 0, b: 0 });
    expect(hexToRgb("zzz")).toBeNull();
    expect(rgbToHex({ r: 0, g: 15, b: 255 })).toBe("000FFF");
    expect(rgbToCss({ r: 255, g: 0, b: 0 }, 0.5)).toBe("rgba(255, 0, 0, 0.5)");
  });

  it("tint / shade 与 DrawingML 变换", () => {
    expect(applyTintShade({ r: 0, g: 0, b: 0 }, 0.5, null)).toEqual({ r: 128, g: 128, b: 128 });
    expect(applyTintShade({ r: 200, g: 100, b: 50 }, null, 0.5)).toEqual({ r: 100, g: 50, b: 25 });
    expect(hexPercent("80")).toBeCloseTo(128 / 255, 5);
    const dark = applyDrawingTransforms({ r: 68, g: 114, b: 196 }, { lumMod: 0.75, lumOff: 0.25 });
    expect(dark.b).toBeGreaterThan(dark.r); // 蓝色系保持
    expect(dark.r).toBeGreaterThan(68); // 变亮
  });
});

describe("字体与文本测量", () => {
  const style: TextMetricsStyle = {
    fontFamily: cssFontFamily("宋体"),
    fontSizePx: 10,
    bold: false,
    italic: false
  };

  it("字体名映射带回退", () => {
    expect(cssFontFamily("宋体")).toContain("SimSun");
    expect(cssFontFamily("微软雅黑")).toContain("Microsoft YaHei");
    expect(cssFontFamily("calibri")).toContain("Calibri");
    expect(cssFontFamily("Some Custom Font")).toContain('"Some Custom Font"');
    expect(cssFontFamily(undefined)).toContain("Calibri");
  });

  it("厂商前缀/字符集后缀中文字体按关键字回退标准字体栈", () => {
    const fs = cssFontFamily("方正仿宋_GBK");
    expect(fs).toContain('"方正仿宋_GBK"');
    expect(fs).toContain("FangSong");
    const hei = cssFontFamily("方正黑体_GBK");
    expect(hei).toContain("SimHei");
    const xbs = cssFontFamily("方正小标宋_GBK");
    expect(xbs).toContain("STZhongsong");
    const mh = cssFontFamily("方正美黑_GBK");
    expect(mh).toContain("方正美黑_GBK");
    expect(mh).toContain("SimHei");
    expect(cssFontFamily("FangSong_GB2312")).toContain("FangSong");
  });

  it("无 Canvas 环境下按经验估算宽度（CJK 1em）", () => {
    expect(measureText("中文", style)).toBeCloseTo(20, 5);
    expect(measureText("hello world", style)).toBeGreaterThan(40);
    expect(measureText("", style)).toBe(0);
  });

  it("CJK 按字断行并处理行首禁则", () => {
    const lines = wrapText("测试，内容", 25, style);
    expect(lines.map(l => l.text)).toEqual(["测试，", "内容"]);
  });

  it("英文按词断行并保留硬换行", () => {
    const lines = wrapText("hello world\nsecond", 45, style);
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.map(l => l.text).join("")).not.toContain("\n");
    expect(lines[lines.length - 1].text).toBe("second");
    const hard = wrapText("a\n\nb", 100, style);
    expect(hard.map(l => l.text)).toEqual(["a", "", "b"]);
  });

  it("超长单词按字符硬拆且不丢字符", () => {
    const lines = wrapText("abcdefghij", 15, style);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.map(l => l.text).join("")).toBe("abcdefghij");
    for (const line of lines) expect(line.width).toBeLessThanOrEqual(16);
  });
});
