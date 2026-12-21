import { describe, expect, it } from "vitest";
import {
  evaluateConditionalFormatting,
  ICON_SET_NAMES,
  iconSetLevels,
  iconShapes,
  iconSvg,
  resolveIcon,
  SVG_NS
} from "../conditional";
import type { SheetData } from "../model";

const LEVEL_COUNTS: Record<string, number> = {
  "3Arrows": 3,
  "3ArrowsGray": 3,
  "3Flags": 3,
  "3TrafficLights1": 3,
  "3TrafficLights2": 3,
  "3Signs": 3,
  "3Symbols": 3,
  "3Symbols2": 3,
  "3Stars": 3,
  "3Triangles": 3,
  "4Arrows": 4,
  "4ArrowsGray": 4,
  "4RedToBlack": 4,
  "4Rating": 4,
  "4TrafficLights": 4,
  "5Arrows": 5,
  "5ArrowsGray": 5,
  "5Rating": 5,
  "5Quarters": 5,
  "5Boxes": 5
};

function shapeTags(svg: string): string[] {
  return Array.from(svg.matchAll(/<(circle|rect|polygon|path|polyline)\b/g)).map(m => m[1]);
}

describe("条件格式图标集（SVG 图标）", () => {
  it("覆盖 OOXML ST_IconSetType 全部 17 种与 x14 扩展集合", () => {
    const expected = [
      "3Arrows",
      "3ArrowsGray",
      "3Flags",
      "3TrafficLights1",
      "3TrafficLights2",
      "3Signs",
      "3Symbols",
      "3Symbols2",
      "4Arrows",
      "4ArrowsGray",
      "4RedToBlack",
      "4Rating",
      "4TrafficLights",
      "5Arrows",
      "5ArrowsGray",
      "5Rating",
      "5Quarters",
      "3Stars",
      "3Triangles",
      "5Boxes"
    ];
    for (const name of expected) {
      expect(ICON_SET_NAMES).toContain(name);
      expect(iconSetLevels(name)).toBe(LEVEL_COUNTS[name]);
    }
  });

  it("每个集合每个等级都生成带图形元素的内联 SVG（svg 命名空间、尺寸 14、等级/集合属性）", () => {
    for (const name of ICON_SET_NAMES) {
      const n = iconSetLevels(name);
      for (let i = 0; i < n; i++) {
        const svg = iconSvg(name, i);
        expect(svg.startsWith(`<svg xmlns="${SVG_NS}"`)).toBe(true);
        expect(svg).toContain('viewBox="0 0 14 14"');
        expect(svg).toContain('width="14"');
        expect(svg).toContain('height="14"');
        expect(svg).toContain(`data-icon-set="${name}"`);
        expect(svg).toContain(`data-icon-index="${i}"`);
        // 至少含一个真实矢量图形，而不是仅文本符号
        expect(shapeTags(svg).length).toBeGreaterThan(0);
        expect(svg).not.toContain("<text");
      }
      // 不同等级渲染结果互不相同（等级可辨识）
      const svgs = new Set<string>();
      for (let i = 0; i < n; i++) svgs.add(iconSvg(name, i));
      expect(svgs.size).toBe(n);
    }
  });

  it("箭头集：方向按等级旋转、颜色红/黄/绿与灰阶、数量正确", () => {
    const down = iconSvg("3Arrows", 0);
    expect(down).toContain('fill="#d13438"');
    expect(down).toContain("rotate(180 7 7)");
    const flat = iconSvg("3Arrows", 1);
    expect(flat).toContain('fill="#f2c811"');
    expect(flat).toContain("rotate(90 7 7)");
    const up = iconSvg("3Arrows", 2);
    expect(up).toContain('fill="#107c10"');
    expect(up).not.toContain("transform=");
    expect(shapeTags(up)).toEqual(["polygon"]);

    // 灰箭头：三/四/五级均为中性灰（不含红黄绿）
    for (const set of ["3ArrowsGray", "4ArrowsGray", "5ArrowsGray"]) {
      const n = iconSetLevels(set);
      for (let i = 0; i < n; i++) {
        const svg = iconSvg(set, i);
        expect(svg).not.toContain("#d13438");
        expect(svg).not.toContain("#107c10");
        expect(svg).not.toContain("#f2c811");
        expect(shapeTags(svg)).toEqual(["polygon"]);
      }
    }
    expect(iconSvg("4Arrows", 2)).toContain("rotate(45 7 7)");
    expect(iconSvg("5Arrows", 1)).toContain("rotate(135 7 7)");
    expect(iconSvg("5Arrows", 3)).toContain("rotate(45 7 7)");
  });

  it("交通灯：圆灯红/黄/绿，TrafficLights2 带深色描边，4TrafficLights 四级", () => {
    const light1 = [0, 1, 2].map(i => iconSvg("3TrafficLights1", i));
    expect(light1[0]).toContain('fill="#d13438"');
    expect(light1[1]).toContain('fill="#f2c811"');
    expect(light1[2]).toContain('fill="#107c10"');
    for (const svg of light1) {
      expect(shapeTags(svg)).toEqual(["circle"]);
      expect(svg).not.toContain("stroke=");
    }
    for (let i = 0; i < 3; i++) {
      const svg = iconSvg("3TrafficLights2", i);
      expect(shapeTags(svg)).toEqual(["circle"]);
      expect(svg).toContain('stroke="#1f2329"');
    }
    expect(iconSvg("4TrafficLights", 0)).toContain('fill="#1f2329"');
    expect(iconSvg("4TrafficLights", 3)).toContain('fill="#107c10"');
  });

  it("旗、交通标志、对错/感叹号符号按语义绘制", () => {
    // 3Flags：旗杆 rect + 旗面 polygon，红/黄/绿
    const flag0 = iconSvg("3Flags", 0);
    expect(shapeTags(flag0)).toEqual(["rect", "polygon"]);
    expect(flag0).toContain('fill="#d13438"');
    expect(iconSvg("3Flags", 2)).toContain('fill="#107c10"');

    // 3Signs：红菱形 / 黄三角+叹号 / 绿圆
    const sign0 = iconSvg("3Signs", 0);
    expect(shapeTags(sign0)).toEqual(["polygon", "rect"]);
    expect(sign0).toContain('fill="#d13438"');
    const sign1 = iconSvg("3Signs", 1);
    expect(shapeTags(sign1)).toEqual(["polygon", "rect", "circle"]);
    expect(sign1).toContain('fill="#f2c811"');
    const sign2 = iconSvg("3Signs", 2);
    expect(shapeTags(sign2)).toEqual(["circle", "rect"]);
    expect(sign2).toContain('fill="#107c10"');

    // 3Symbols：彩色圆底 + 反白/深色符号（叉 / 叹号 / 勾）
    for (let i = 0; i < 3; i++) {
      const svg = iconSvg("3Symbols", i);
      expect(shapeTags(svg)[0]).toBe("circle");
      expect(shapeTags(svg).length).toBeGreaterThanOrEqual(2);
    }
    expect(iconSvg("3Symbols", 0)).toContain("M4.5 4.5 L9.5 9.5");
    expect(shapeTags(iconSvg("3Symbols", 1))).toEqual(["circle", "rect", "circle"]);
    expect(iconSvg("3Symbols", 2)).toContain('stroke="#ffffff"');

    // 3Symbols2：无圆底（不含 r="5.6" 的底圆），纯符号（感叹号的圆点仍为 circle）
    for (let i = 0; i < 3; i++) {
      const svg = iconSvg("3Symbols2", i);
      expect(svg).not.toContain('r="5.6"');
    }
    expect(shapeTags(iconSvg("3Symbols2", 0))).toEqual(["path"]);
    expect(shapeTags(iconSvg("3Symbols2", 1))).toEqual(["rect", "circle"]);
    expect(iconSvg("3Symbols2", 2)).toContain('stroke="#107c10"');
  });

  it("星、三角、评级、四分之一圆、方块与红到黑按等级表达", () => {
    // 3Stars：三颗星，按等级点亮 1/2/3 颗，未点亮为浅灰
    for (let i = 0; i < 3; i++) {
      const svg = iconSvg("3Stars", i);
      expect(shapeTags(svg)).toEqual(["polygon", "polygon", "polygon"]);
      const lit = svg.match(/fill="#f2c811"/g)?.length ?? 0;
      const dim = svg.match(/fill="#d9d9d9"/g)?.length ?? 0;
      expect(lit).toBe(i + 1);
      expect(dim).toBe(2 - i);
    }

    // 3Triangles：红/黄/绿三角
    expect(iconSvg("3Triangles", 0)).toContain('fill="#d13438"');
    expect(iconSvg("3Triangles", 1)).toContain('fill="#f2c811"');
    expect(iconSvg("3Triangles", 2)).toContain('fill="#107c10"');
    for (let i = 0; i < 3; i++) expect(shapeTags(iconSvg("3Triangles", i))).toEqual(["polygon"]);

    // 4Rating / 5Rating：N 根信号柱，点亮前 i+1 根（最高等级为绿色）
    for (const [set, n] of [
      ["4Rating", 4],
      ["5Rating", 5]
    ] as const) {
      for (let i = 0; i < n; i++) {
        const svg = iconSvg(set, i);
        expect(shapeTags(svg)).toEqual(new Array(n).fill("rect"));
        const litColor = i === n - 1 ? "#107c10" : "#7a7a7a";
        const lit = svg.match(new RegExp(`fill="${litColor}"`, "g"))?.length ?? 0;
        expect(lit).toBe(i + 1);
        expect(svg.match(/fill="#d9d9d9"/g)?.length ?? 0).toBe(n - i - 1);
      }
    }

    // 5Quarters：空圆 / 1/4 / 1/2 / 3/4 扇形 / 满圆
    const q0 = iconSvg("5Quarters", 0);
    expect(shapeTags(q0)).toEqual(["circle"]);
    const q1 = iconSvg("5Quarters", 1);
    expect(shapeTags(q1)).toEqual(["circle", "path"]);
    expect(q1).toContain('fill="#a9d18e"');
    const q2 = iconSvg("5Quarters", 2);
    expect(shapeTags(q2)).toEqual(["circle", "path"]);
    const q3 = iconSvg("5Quarters", 3);
    expect(q3).toContain('fill="#548235"');
    const q4 = iconSvg("5Quarters", 4);
    expect(q4).toContain('fill="#107c10"');
    expect(shapeTags(q4)).toEqual(["circle", "circle", "circle"]);

    // 5Boxes：5 个方块，点亮前 i+1 个
    for (let i = 0; i < 5; i++) {
      const svg = iconSvg("5Boxes", i);
      expect(shapeTags(svg)).toEqual(new Array(5).fill("rect"));
      expect(svg.match(/fill="#107c10"/g)?.length ?? 0).toBe(i + 1);
      expect(svg.match(/fill="#d9d9d9"/g)?.length ?? 0).toBe(4 - i);
    }

    // 4RedToBlack：红→暗红→暗红黑→黑
    expect(iconSvg("4RedToBlack", 0)).toContain('fill="#d13438"');
    expect(iconSvg("4RedToBlack", 1)).toContain('fill="#a4262c"');
    expect(iconSvg("4RedToBlack", 2)).toContain('fill="#59292b"');
    expect(iconSvg("4RedToBlack", 3)).toContain('fill="#000000"');
  });

  it("未知集合回退 3TrafficLights1，索引越界夹取，可指定覆盖颜色", () => {
    const fallback = resolveIcon("9NotExist", 1);
    expect(fallback.set).toBe("3TrafficLights1");
    expect(fallback.index).toBe(1);
    expect(fallback.color).toBe("#f2c811");
    expect(fallback.svg).toContain('data-icon-set="3TrafficLights1"');
    expect(iconSetLevels("9NotExist")).toBe(3);

    expect(resolveIcon("3Arrows", 99).index).toBe(2);
    expect(resolveIcon("3Arrows", -5).index).toBe(0);

    // 覆盖颜色：图元使用给定 color，而 CfIcon.color 仍为等级默认色
    const shapes = iconShapes("3TrafficLights1", 0, "#123456");
    expect(shapes[0].attrs.fill).toBe("#123456");
    expect(iconSvg("3TrafficLights1", 0, "#123456")).toContain('fill="#123456"');
    expect(resolveIcon("3TrafficLights1", 0).color).toBe("#d13438");
  });

  it("evaluateConditionalFormatting：iconSet 规则产出 set/index/glyph/color/svg", () => {
    const sheet: SheetData = {
      name: "图标",
      rows: {
        0: {
          0: { v: "1", type: "n", raw: 1 },
          1: { v: "50", type: "n", raw: 50 },
          2: { v: "90", type: "n", raw: 90 }
        }
      },
      maxRow: 0,
      maxCol: 2,
      defaultColWidthPx: 80,
      defaultRowHeightPx: 24,
      conditionalFormats: [
        {
          ranges: [{ r1: 0, c1: 0, r2: 0, c2: 2 }],
          rules: [
            {
              type: "iconSet",
              priority: 1,
              iconSet: "3TrafficLights1",
              cfvo: [
                { type: "min" },
                { type: "num", val: "33" },
                { type: "num", val: "67" }
              ]
            }
          ]
        }
      ]
    };
    const cf = sheet.conditionalFormats;
    const low = evaluateConditionalFormatting(sheet, cf, undefined, 0, 0, sheet.rows[0][0]);
    expect(low?.icon).toMatchObject({
      set: "3TrafficLights1",
      index: 0,
      glyph: "●",
      color: "#d13438"
    });
    expect(low?.icon?.svg).toContain('fill="#d13438"');
    expect(low?.icon?.svg).toContain('data-icon-set="3TrafficLights1"');
    expect(low?.icon?.svg).toContain('data-icon-index="0"');

    const mid = evaluateConditionalFormatting(sheet, cf, undefined, 0, 1, sheet.rows[0][1]);
    expect(mid?.icon).toMatchObject({ index: 1, color: "#f2c811" });
    const high = evaluateConditionalFormatting(sheet, cf, undefined, 0, 2, sheet.rows[0][2]);
    expect(high?.icon).toMatchObject({ index: 2, color: "#107c10" });
    expect(high?.icon?.svg).toContain('fill="#107c10"');

    // 未知集合回退 3TrafficLights1，不产生无 SVG 的字符图标
    const unknownSheet: SheetData = {
      ...sheet,
      conditionalFormats: [
        {
          ranges: [{ r1: 0, c1: 0, r2: 0, c2: 0 }],
          rules: [{ type: "iconSet", priority: 1, iconSet: "9Unknown" }]
        }
      ]
    };
    const unknown = evaluateConditionalFormatting(
      unknownSheet,
      unknownSheet.conditionalFormats,
      undefined,
      0,
      0,
      unknownSheet.rows[0][0]
    );
    expect(unknown?.icon?.set).toBe("3TrafficLights1");
    expect(unknown?.icon?.svg).toContain("<svg");

    // 4Rating 四级集合：最高级为绿色、点亮全部 4 根柱
    const ratingSheet: SheetData = {
      ...sheet,
      conditionalFormats: [
        {
          ranges: [{ r1: 0, c1: 0, r2: 0, c2: 2 }],
          rules: [
            {
              type: "iconSet",
              priority: 1,
              iconSet: "4Rating",
              cfvo: [
                { type: "min" },
                { type: "num", val: "20" },
                { type: "num", val: "40" },
                { type: "num", val: "60" }
              ]
            }
          ]
        }
      ]
    };
    const top = evaluateConditionalFormatting(ratingSheet, ratingSheet.conditionalFormats, undefined, 0, 2, ratingSheet.rows[0][2]);
    expect(top?.icon).toMatchObject({ set: "4Rating", index: 3, color: "#107c10" });
    expect(top?.icon?.svg.match(/fill="#107c10"/g)?.length).toBe(4);
  });
});
