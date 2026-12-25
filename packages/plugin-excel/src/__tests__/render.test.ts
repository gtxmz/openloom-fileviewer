// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSheetRenderer, fillToCss, patternMask } from "../render";
import type { WorkbookDoc } from "../model";
import {
  decodeBmp,
  decodeTiff,
  openImageLightbox,
  rasterToCanvas,
  renderMetafileToCanvas,
  renderPictToCanvas
} from "@open-loom.com/fileviewer-core";

// jsdom 无真实 canvas 2d：mock core 的元文件/位图/PICT 重绘出口，测试绘制成功分支与降级占位
vi.mock("@open-loom.com/fileviewer-core", async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    openImageLightbox: vi.fn(),
    parseMetafile: vi.fn(() => null),
    renderMetafileToCanvas: vi.fn(() => null),
    renderPictToCanvas: vi.fn(() => null),
    decodeTiff: vi.fn(() => null),
    decodeBmp: vi.fn(() => null),
    rasterToCanvas: vi.fn(() => null)
  };
});

function makeHost(container: HTMLElement, warnings: string[] = []): {
  container: HTMLElement;
  assets: { resolve: () => null; revokeAll: () => void };
  warn: (code: string) => void;
  signal: AbortSignal;
} {
  const ac = new AbortController();
  return {
    container,
    assets: { resolve: () => null, revokeAll: () => {} },
    warn: (code: string) => warnings.push(code),
    signal: ac.signal
  };
}

function makeDoc(): WorkbookDoc {
  return {
    format: "xlsx",
    styles: [
      {},
      { font: { bold: true, color: "#ff0000" }, fill: "#ffff00", alignH: "center", wrap: true }
    ],
    sheets: [
      {
        name: "一",
        rows: {
          0: { 0: { v: "标题", s: 1, type: "s" }, 1: { v: "123", type: "n" } },
          1: { 0: { v: "合并内容", type: "s" } }
        },
        merges: [{ r1: 1, c1: 0, r2: 2, c2: 1 }],
        defaultColWidthPx: 80,
        defaultRowHeightPx: 22,
        maxRow: 2,
        maxCol: 1
      },
      {
        name: "二",
        rows: { 0: { 0: { v: "第二页单元格", type: "s" } } },
        defaultColWidthPx: 80,
        defaultRowHeightPx: 22,
        maxRow: 0,
        maxCol: 0
      }
    ]
  };
}

describe("sheet 渲染器", () => {
  beforeEach(() => {
    vi.mocked(openImageLightbox).mockReset();
    vi.mocked(renderMetafileToCanvas).mockReset().mockReturnValue(null);
    vi.mocked(renderPictToCanvas).mockReset().mockReturnValue(null);
    vi.mocked(decodeTiff).mockReset().mockReturnValue(null);
    vi.mocked(decodeBmp).mockReset().mockReturnValue(null);
    vi.mocked(rasterToCanvas).mockReset().mockReturnValue(null);
  });

  it("渲染单元格文本、合并区域、样式与表头", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const renderer = createSheetRenderer(makeDoc(), makeHost(container));
    renderer.render();

    const text = container.textContent ?? "";
    expect(text).toContain("标题");
    expect(text).toContain("123");
    expect(text).toContain("一");
    expect(text).toContain("二");

    const all = Array.from(container.querySelectorAll("div"));
    const titleNode = all.find(d => d.textContent === "标题") as HTMLDivElement;
    expect(titleNode).toBeTruthy();
    expect(titleNode.style.fontWeight).toBe("700");
    expect(titleNode.style.justifyContent).toBe("center");
    expect(titleNode.style.flexDirection === "" || titleNode.style.flexDirection === "row").toBe(true);
    // 数字默认右对齐
    const numNode = all.find(d => d.textContent === "123") as HTMLDivElement;
    expect(numNode.style.justifyContent).toBe("flex-end");
    // 合并单元格节点只出现一次，尺寸为 2 列 × 2 行
    const mergedNodes = all.filter(d => d.textContent === "合并内容");
    expect(mergedNodes).toHaveLength(1);
    const merged = mergedNodes[0] as HTMLDivElement;
    expect(merged.style.width).toBe("160px");
    expect(merged.style.height).toBe("44px");
    // 表头列标与行号
    expect(text).toContain("A");
    expect(text).toContain("B");

    renderer.destroy?.();
    expect(container.innerHTML).toBe("");
    container.remove();
  });

  it("共享边框只绘制一次：相邻 thin 边合并为单侧 1px、外框保留、合并主格四边由主格绘制", () => {
    const thin = { style: "thin", color: "#1f2329" };
    const box = { top: thin, right: thin, bottom: thin, left: thin };
    const doc: WorkbookDoc = {
      format: "xlsx",
      styles: [{}, { border: box }],
      sheets: [
        {
          name: "边框",
          rows: {
            0: { 0: { v: "a", s: 1 }, 1: { v: "b", s: 1 }, 2: { v: "c", s: 1 } },
            1: { 0: { v: "d", s: 1 }, 1: { v: "e", s: 1 }, 2: { v: "f", s: 1 } },
            2: { 0: { v: "m", s: 1 }, 1: { v: "从属", s: 1 }, 2: { v: "n", s: 1 } }
          },
          merges: [{ r1: 2, c1: 0, r2: 2, c2: 1 }],
          defaultColWidthPx: 80,
          defaultRowHeightPx: 22,
          maxRow: 2,
          maxCol: 2
        }
      ]
    };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const renderer = createSheetRenderer(doc, makeHost(container));
    renderer.render();

    const nodes = Array.from(container.querySelectorAll("div"));
    const find = (t: string) => nodes.find(d => d.textContent === t) as HTMLDivElement;
    const side = (t: string, s: "Top" | "Right" | "Bottom" | "Left"): string => {
      const st = find(t).style as unknown as Record<string, string>;
      const style = st[`border${s}Style`];
      if (!style || style === "none") return "none";
      return `${st[`border${s}Width`]} ${style} ${st[`border${s}Color`]}`;
    };
    // jsdom 会把颜色规范化为 rgb(...)
    const solid = "1px solid rgb(31, 35, 41)";

    // 左上角 a：四边保留外框
    expect([side("a", "Top"), side("a", "Right"), side("a", "Bottom"), side("a", "Left")]).toEqual([solid, solid, solid, solid]);
    // 上边中格 b：左边让给 a，其余保留
    expect([side("b", "Top"), side("b", "Right"), side("b", "Bottom"), side("b", "Left")]).toEqual([solid, solid, solid, "none"]);
    // 内部格 e：上边让给上行、左边让给左格；下方是合并区域（由主格顶边绘制）故底边也让出，只画右边
    expect([side("e", "Top"), side("e", "Right"), side("e", "Bottom"), side("e", "Left")]).toEqual(["none", solid, "none", "none"]);
    // 最右列 c / f：右边保留外框；f 底边与下层边界保留
    expect(side("c", "Right")).toBe(solid);
    expect(side("f", "Right")).toBe(solid);
    expect(side("f", "Bottom")).toBe(solid);
    // 合并主格 m 保留完整四边；右侧普通格 n 让出左边（由主格右边绘制）
    expect([side("m", "Top"), side("m", "Right"), side("m", "Bottom"), side("m", "Left")]).toEqual([solid, solid, solid, solid]);
    expect(side("n", "Left")).toBe("none");
    // 合并从属格不单独渲染节点
    expect(nodes.some(d => d.textContent === "从属")).toBe(false);

    renderer.destroy?.();
    container.remove();
  });

  it("富文本片段按 run 渲染：颜色与字体样式应用到片段 span，文本拼接与 v 一致", () => {
    const doc: WorkbookDoc = {
      format: "xlsx",
      styles: [{}],
      sheets: [
        {
          name: "富文本",
          rows: {
            0: {
              0: {
                v: "*计划名称",
                type: "s",
                runs: [
                  { t: "*", color: "#FF0000", bold: true },
                  { t: "计划名称" }
                ]
              }
            }
          },
          defaultColWidthPx: 80,
          defaultRowHeightPx: 22,
          maxRow: 0,
          maxCol: 0
        }
      ]
    };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const renderer = createSheetRenderer(doc, makeHost(container));
    renderer.render();

    const nodes = Array.from(container.querySelectorAll("div"));
    const cellNode = nodes.find(d => d.textContent === "*计划名称" && d.style.width === "80px") as HTMLDivElement;
    expect(cellNode).toBeTruthy();
    expect(cellNode.textContent).toBe("*计划名称");
    const holder = cellNode.firstElementChild as HTMLSpanElement;
    expect(holder.textContent).toBe("*计划名称");
    const spans = Array.from(holder.children) as HTMLSpanElement[];
    expect(spans).toHaveLength(2);
    expect(spans[0].textContent).toBe("*");
    expect(spans[0].style.color).toBe("rgb(255, 0, 0)");
    expect(spans[0].style.fontWeight).toBe("700");
    expect(spans[1].textContent).toBe("计划名称");
    expect(spans[1].style.color).toBe("");

    renderer.destroy?.();
    container.remove();
  });

  it("自动换行保留换行符（pre-wrap）；文本型数字/日期显示绿三角，数据验证只留提示不显示三角", () => {
    const doc: WorkbookDoc = {
      format: "xls",
      styles: [{}, { wrap: true }],
      sheets: [
        {
          name: "标记",
          rows: {
            0: {
              0: { v: "第一行\n第二行\n第三行\n第四行", s: 1, type: "s" },
              1: { v: "2025-06-02", type: "s" },
              2: { v: "2025-06-06", type: "s" },
              3: { v: "年度计划", type: "s" },
              4: { v: "普通文本", type: "s" },
              5: { v: "D10", type: "s" },
              6: { v: "123", type: "n" }
            }
          },
          dataValidations: [
            {
              ranges: [{ r1: 0, c1: 3, r2: 0, c2: 3 }],
              type: "list",
              promptTitle: "选择",
              prompt: "从列表中选择年度计划"
            }
          ],
          defaultColWidthPx: 80,
          defaultRowHeightPx: 22,
          maxRow: 0,
          maxCol: 6
        }
      ]
    };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const renderer = createSheetRenderer(doc, makeHost(container));
    renderer.render();

    const nodes = Array.from(container.querySelectorAll("div"));
    const cell = (t: string): HTMLDivElement =>
      nodes.find(d => d.textContent === t && d.style.position === "absolute") as HTMLDivElement;

    // 自动换行单元格：white-space 为 pre-wrap，保留文本中的 \n 换行
    const multi = nodes.find(d => d.style.position === "absolute" && d.textContent === "第一行\n第二行\n第三行\n第四行") as HTMLDivElement;
    expect(multi).toBeTruthy();
    expect(multi.style.whiteSpace).toBe("pre-wrap");

    // 绿三角（错误检查标记）：文本型数字/日期有，普通文本、列字母+数字、数值型均无
    const markOf = (el: HTMLDivElement): HTMLDivElement | null => el.querySelector("div");
    for (const t of ["2025-06-02", "2025-06-06"]) {
      const mark = markOf(cell(t));
      expect(mark).toBeTruthy();
      expect(mark?.style.borderTop).toContain("5px solid");
      expect(mark?.style.borderRight).toContain("transparent");
    }
    // 数据验证单元格：仅保留悬停提示，不再画绿色三角
    const dvCell = cell("年度计划");
    expect(dvCell.title).toContain("从列表中选择年度计划");
    expect(markOf(dvCell)).toBeNull();
    expect(markOf(cell("普通文本"))).toBeNull();
    expect(markOf(cell("D10"))).toBeNull();
    expect(markOf(cell("123"))).toBeNull();

    renderer.destroy?.();
    container.remove();
  });

  it("自动行高行（autoRows）按换行文本的折行数撑高，显式行高行与合并区域不参与", () => {
    const doc: WorkbookDoc = {
      format: "xlsx",
      styles: [{}, { wrap: true, font: { name: "等线", sizePt: 11 } }],
      sheets: [
        {
          name: "自动行高",
          rows: {
            0: { 0: { v: "这是一段需要自动换行的较长文本内容", s: 1, type: "s" } },
            1: { 0: { v: "显式行高单元格的自动换行长文本", s: 1, type: "s" } },
            2: { 0: { v: "合并区域的自动换行长文本", s: 1, type: "s" } }
          },
          rowHeights: { 0: 16, 1: 16, 2: 16 },
          autoRows: [0, 2],
          merges: [{ r1: 2, c1: 0, r2: 2, c2: 1 }],
          colWidths: { 0: 80, 1: 80 },
          defaultColWidthPx: 80,
          defaultRowHeightPx: 16,
          maxRow: 2,
          maxCol: 1
        }
      ]
    };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const renderer = createSheetRenderer(doc, makeHost(container));
    renderer.render();

    const nodes = Array.from(container.querySelectorAll("div"));
    const cellOf = (t: string): HTMLDivElement =>
      nodes.find(d => d.textContent === t && d.style.position === "absolute") as HTMLDivElement;
    // jsdom 无 canvas：measureText 走估算（CJK 1em = 14.67px），内宽 = 80 - 3×2 - 1 = 73px → 每行 4 字，17 字折 5 行
    const autoH = parseFloat(cellOf("这是一段需要自动换行的较长文本内容").style.height);
    expect(autoH).toBeGreaterThanOrEqual(5 * 14.67 * 1.3 + 3);
    // 不在 autoRows 中的行保持原行高（显式行高不被内容撑开）
    expect(cellOf("显式行高单元格的自动换行长文本").style.height).toBe("16px");
    // 合并区域单元格不参与自动行高
    expect(cellOf("合并区域的自动换行长文本").style.height).toBe("16px");

    renderer.destroy?.();
    container.remove();
  });

  it("有填充的单元格不显示默认网格线（含相邻共享边与合并区域邻接填充）", () => {
    const doc: WorkbookDoc = {
      format: "xls",
      styles: [{}, { fill: "#ffff00" }],
      sheets: [
        {
          name: "填充",
          rows: {
            0: {
              0: { v: "甲", type: "s" },
              1: { v: "黄1", s: 1, type: "s" },
              2: { v: "乙", type: "s" },
              3: { v: "合并", type: "s" }
            },
            1: {
              0: { v: "丁", type: "s" },
              1: { v: "戊", type: "s" },
              2: { v: "己", type: "s" },
              3: { v: "黄2", s: 1, type: "s" },
              4: { v: "庚", type: "s" }
            }
          },
          merges: [{ r1: 0, c1: 3, r2: 0, c2: 4 }],
          defaultColWidthPx: 80,
          defaultRowHeightPx: 22,
          maxRow: 1,
          maxCol: 4
        }
      ]
    };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const renderer = createSheetRenderer(doc, makeHost(container));
    renderer.render();

    const nodes = Array.from(container.querySelectorAll("div"));
    const cell = (t: string): HTMLDivElement =>
      nodes.find(d => d.textContent === t && d.style.position === "absolute") as HTMLDivElement;

    // 自身填充：默认网格线消失
    expect(cell("黄1").style.borderRightStyle).toBe("none");
    expect(cell("黄1").style.borderBottomStyle).toBe("none");
    expect(cell("黄2").style.borderRightStyle).toBe("none");
    expect(cell("黄2").style.borderBottomStyle).toBe("none");
    // 无填充但与填充相邻的共享边同样消失
    expect(cell("甲").style.borderRightStyle).toBe("none"); // 右邻黄1
    expect(cell("己").style.borderRightStyle).toBe("none"); // 右邻黄2
    // 两侧都无填充的共享边保持默认网格线
    expect(cell("甲").style.borderBottomStyle).toBe("solid"); // 下邻丁
    expect(cell("丁").style.borderRightStyle).toBe("solid"); // 右邻戊
    expect(cell("戊").style.borderBottomStyle).toBe("solid");
    // 合并区域：右邻无填充保留网格线，下邻填充则消失
    expect(cell("合并").style.borderRightStyle).toBe("solid");
    expect(cell("合并").style.borderBottomStyle).toBe("none"); // 下邻黄2

    renderer.destroy?.();
    container.remove();
  });

  it("点击标签切换工作表并重新渲染内容", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const renderer = createSheetRenderer(makeDoc(), makeHost(container));
    renderer.render();

    const before = Array.from(container.querySelectorAll("div")).filter(d => d.textContent === "第二页单元格");
    expect(before).toHaveLength(0);

    const tabs = Array.from(container.querySelectorAll("div")).filter(
      d => d.textContent === "二" && d.childElementCount === 0
    ) as HTMLDivElement[];
    expect(tabs.length).toBeGreaterThan(0);
    const tabByName = (name: string): HTMLDivElement =>
      Array.from(container.querySelectorAll("div")).filter(
        d => d.textContent === name && d.childElementCount === 0
      )[0] as HTMLDivElement;
    const tab1 = tabByName("一");
    const tab2 = tabByName("二");
    // 初始仅当前页签有高亮下划线
    expect(tab1.style.boxShadow).toContain("inset");
    expect(tab2.style.boxShadow).not.toContain("inset");
    tabs[tabs.length - 1].click();
    // 切换后旧页签的下划线必须被清除，仅新页签高亮
    expect(tab1.style.boxShadow).not.toContain("inset");
    expect(tab2.style.boxShadow).toContain("inset");

    const after = Array.from(container.querySelectorAll("div")).filter(
      d => d.textContent === "第二页单元格" && d.childElementCount === 0
    );
    expect(after.length).toBe(1);
    // 上一个 sheet 的内容已被移除
    const old = Array.from(container.querySelectorAll("div")).filter(d => d.textContent === "标题");
    expect(old).toHaveLength(0);

    renderer.destroy?.();
    container.remove();
  });

  it("冻结窗格按四区渲染且不再告警，行数超限仍通过 warn 上报", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const warnings: string[] = [];
    const doc = makeDoc();
    doc.sheets[0].freeze = { rows: 1, cols: 1 };
    doc.sheets[0].maxRow = 250000;
    const renderer = createSheetRenderer(doc, makeHost(container, warnings));
    renderer.render();
    expect(warnings).toContain("sheet.truncated");
    expect(warnings).not.toContain("sheet.freeze");
    // 三块冻结覆盖层均存在且可见（冻结行/冻结列/左上角）
    const frozen = Array.from(container.querySelectorAll('[data-openloom-fileviewer-freeze="1"]')) as HTMLDivElement[];
    expect(frozen).toHaveLength(3);
    expect(frozen.filter(f => f.style.display !== "none")).toHaveLength(3);
    // 左上角（r0c0）里的「标题」只在冻结层出现一次，主区不重复渲染
    const titleNodes = Array.from(container.querySelectorAll("div")).filter(
      d => d.textContent === "标题" && d.childElementCount === 0
    );
    expect(titleNodes).toHaveLength(1);
    const corner = frozen.find(f => (f.textContent ?? "").includes("标题"));
    expect(corner).toBeTruthy();
    // 冻结行（row 0 的 B 列数字）出现在冻结顶区
    const top = frozen.find(f => (f.textContent ?? "").includes("123"));
    expect(top).toBeTruthy();

    renderer.destroy?.();
    container.remove();
  });

  it("冻结层按完整表坐标减滚动量定位，跨冻结线合并单元格在左上角与冻结行层各自按完整矩形绘制", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const doc: WorkbookDoc = {
      format: "xlsx",
      styles: [{}],
      sheets: [
        {
          name: "冻结",
          rows: {
            0: { 0: { v: "跨线标题", type: "s" }, 1: { v: "被合并", type: "s" } },
            1: { 0: { v: "左列格", type: "s" }, 1: { v: "主区格", type: "s" } }
          },
          merges: [{ r1: 0, c1: 0, r2: 0, c2: 1 }],
          freeze: { rows: 1, cols: 1 },
          defaultColWidthPx: 80,
          defaultRowHeightPx: 22,
          maxRow: 1,
          maxCol: 1
        }
      ]
    };
    const renderer = createSheetRenderer(doc, makeHost(container));
    renderer.render();

    const frozen = Array.from(container.querySelectorAll('[data-openloom-fileviewer-freeze="1"]')) as HTMLDivElement[];
    expect(frozen).toHaveLength(3);
    const corner = frozen.find(f => f.style.zIndex === "3")!;
    const top = frozen.find(f => f.style.right === "0px")!;
    const left = frozen.find(f => f.style.bottom === "0px")!;
    expect(corner && top && left).toBeTruthy();

    const findCell = (root: ParentNode, text: string): HTMLDivElement[] =>
      (Array.from(root.querySelectorAll("div")) as HTMLDivElement[]).filter(
        d => d.textContent === text && d.childElementCount === 0
      );

    // 跨冻结线合并 A1:B1：左上角层与冻结行层内各画一份完整矩形（x=0，宽=2*80），由层裁剪拼合；
    // 首屏横向滚动为 0，冻结行层 x 不再额外减冻结列宽（A 列段由左上角层覆盖）
    for (const layer of [corner, top]) {
      const merged = findCell(layer, "跨线标题");
      expect(merged).toHaveLength(1);
      expect(merged[0].style.left).toBe("0px");
      expect(merged[0].style.top).toBe("0px");
      expect(merged[0].style.width).toBe("160px");
      expect(merged[0].style.height).toBe("22px");
    }
    // 被合并的 B1 不单独渲染
    expect(container.textContent ?? "").not.toContain("被合并");

    // 冻结列层内第 2 行 A 列：层 top 已下移 frozenH=22，层内 y = rowY[1] - frozenH - st = 0
    const leftCell = findCell(left, "左列格");
    expect(leftCell).toHaveLength(1);
    expect(leftCell[0].style.left).toBe("0px");
    expect(leftCell[0].style.top).toBe("0px");
    expect(frozen.every(f => !(f.textContent ?? "").includes("左列格") || f === left)).toBe(true);

    // 主区单元格按表坐标定位（相对 cellsLayer），冻结层不重复渲染
    const main = findCell(container, "主区格");
    expect(main).toHaveLength(1);
    expect(main[0].style.left).toBe("80px");
    expect(main[0].style.top).toBe("22px");
    expect(frozen.every(f => !(f.textContent ?? "").includes("主区格"))).toBe(true);

    // 滚动 (sl=30, st=50)：冻结行层合并矩形 x = -30；冻结列层左列格 y = 22 - 22 - 50 = -50
    const scroller = Array.from(container.querySelectorAll("div")).find(
      d => d.style.overflow === "auto"
    ) as HTMLDivElement;
    expect(scroller).toBeTruthy();
    scroller.scrollLeft = 30;
    scroller.scrollTop = 50;
    scroller.dispatchEvent(new Event("scroll"));
    await new Promise(resolve => setTimeout(resolve, 60));

    for (const layer of [corner, top]) {
      const merged = findCell(layer, "跨线标题");
      expect(merged).toHaveLength(1);
      expect(merged[0].style.left).toBe(layer === top ? "-30px" : "0px");
    }
    const leftScrolled = findCell(left, "左列格");
    expect(leftScrolled).toHaveLength(1);
    expect(leftScrolled[0].style.top).toBe("-50px");

    renderer.destroy?.();
    container.remove();
  });

  it("填充（渐变/图案）、旋转、条件格式与批注进入模型渲染", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const doc: WorkbookDoc = {
      format: "xlsx",
      styles: [
        {
          fill: {
            kind: "gradient",
            gradientType: "linear",
            degree: 90,
            stops: [
              { pos: 0, color: "#ffffff" },
              { pos: 1, color: "#ff0000" }
            ]
          },
          rotation: 45
        },
        { fill: { kind: "pattern", pattern: "darkGrid", fg: "#112233", bg: "#eeeeee" } }
      ],
      dxfs: [{ fontColor: "#ffffff", fill: "#aa0000", bold: true }],
      sheets: [
        {
          name: "S",
          rows: {
            0: {
              0: { v: "渐变旋转", s: 0, type: "s" },
              1: { v: "5", type: "n", raw: 5 },
              2: { v: "15", type: "n", raw: 15 },
              3: { v: "图案", s: 1, type: "s" }
            }
          },
          conditionalFormats: [
            {
              ranges: [{ r1: 0, c1: 1, r2: 0, c2: 2 }],
              rules: [{ type: "cellIs", operator: "greaterThan", formulas: ["10"], priority: 1, dxfId: 0 }]
            },
            {
              ranges: [{ r1: 0, c1: 1, r2: 0, c2: 2 }],
              rules: [{ type: "dataBar", cfvo: [{ type: "min" }, { type: "max" }], priority: 2, barColor: "#00aa00" }]
            }
          ],
          comments: [{ r: 0, c: 0, author: "张三", text: "批注内容" }],
          defaultColWidthPx: 80,
          defaultRowHeightPx: 22,
          maxRow: 0,
          maxCol: 3
        }
      ]
    };
    const renderer = createSheetRenderer(doc, makeHost(container));
    renderer.render();

    const cells = Array.from(container.querySelectorAll("div"));
    const rotCell = cells.find(d => d.textContent === "渐变旋转") as HTMLDivElement;
    expect(rotCell).toBeTruthy();
    // 旋转文本使用内层 span 承载
    const span = rotCell.querySelector("span") as HTMLSpanElement;
    expect(span).toBeTruthy();
    expect(span.textContent).toBe("渐变旋转");
    expect(span.getAttribute("style") ?? "").toContain("rotate");
    // 批注角标（空 div 子元素）与 title 提示
    expect(rotCell.title).toContain("批注内容");
    expect(rotCell.querySelectorAll("div").length).toBeGreaterThan(0);
    // 条件格式：15 > 10 命中 dxf（加粗）
    const cell15 = cells.find(d => d.textContent === "15") as HTMLDivElement;
    expect(cell15).toBeTruthy();
    expect(cell15.style.fontWeight).toBe("700");
    // 数据条子元素
    expect(cell15.querySelectorAll("div").length).toBeGreaterThan(0);
    // 未命中条件的 5 不加粗
    const cell5 = cells.find(d => d.textContent === "5") as HTMLDivElement;
    expect(cell5.style.fontWeight).not.toBe("700");

    renderer.destroy?.();
    container.remove();
  });

  it("填充 CSS 转换：纯色、渐变、径向与图案", () => {
    expect(fillToCss("#abcdef")).toBe("#abcdef");
    expect(fillToCss({ kind: "solid", color: "#112233" })).toBe("#112233");
    const lin = fillToCss({
      kind: "gradient",
      gradientType: "linear",
      degree: 0,
      stops: [
        { pos: 0, color: "#000000" },
        { pos: 1, color: "#ffffff" }
      ]
    });
    expect(lin).toContain("linear-gradient(90deg");
    expect(lin).toContain("#000000 0%");
    expect(lin).toContain("#ffffff 100%");
    const rad = fillToCss({
      kind: "gradient",
      gradientType: "path",
      degree: 0,
      stops: [
        { pos: 0, color: "#000000" },
        { pos: 1, color: "#ffffff" }
      ]
    });
    expect(rad).toContain("radial-gradient");
    const pat = fillToCss({ kind: "pattern", pattern: "darkGrid", fg: "#112233", bg: "#eeeeee" });
    expect(pat).toContain("data:image/svg+xml");
    expect(pat).toContain("repeat");
  });

  it("图案填充按 8×8 蒙版生成平铺 tile：尺寸 8px、密度/图样符合语义且不同 pattern 互不相同", () => {
    // 17 种图案 patternType（除 none/solid）均有 8×8 蒙版，每行 8 列、仅含 '#' 与 '.'
    const patterns = [
      "gray125",
      "gray0625",
      "lightGray",
      "mediumGray",
      "darkGray",
      "lightHorizontal",
      "darkHorizontal",
      "lightVertical",
      "darkVertical",
      "lightDown",
      "darkDown",
      "lightUp",
      "darkUp",
      "lightGrid",
      "darkGrid",
      "lightTrellis",
      "darkTrellis"
    ];
    const densities: Record<string, number> = {};
    const urls = new Set<string>();
    for (const p of patterns) {
      const mask = patternMask(p);
      expect(mask).not.toBeNull();
      expect(mask!).toHaveLength(8);
      let fgCount = 0;
      for (const row of mask!) {
        expect(row).toHaveLength(8);
        expect(row).toMatch(/^[#.]+$/);
        fgCount += Array.from(row).filter(ch => ch === "#").length;
      }
      densities[p] = fgCount;

      const css = fillToCss({ kind: "pattern", pattern: p, fg: "#112233", bg: "#eeeeee" });
      expect(css).toBeTruthy();
      expect(css).toContain("0 0 / 8px 8px repeat");
      expect(css!.startsWith("#eeeeee url(")).toBe(true);
      // 解码 data URI 中的 SVG：宽高各 8，前景矩形数量等于蒙版 '#' 数
      const m = css!.match(/data:image\/svg\+xml,([^")]+)/);
      expect(m).toBeTruthy();
      const svg = decodeURIComponent(m![1]);
      expect(svg).toContain('width="8" height="8"');
      const rects = svg.match(/<rect x="\d" y="\d" width="1" height="1" fill="#112233"\/>/g) ?? [];
      expect(rects.length).toBe(fgCount);
      urls.add(css!);
    }
    // 不同 pattern 生成不同 tile
    expect(urls.size).toBe(patterns.length);

    // 灰阶密度：6.25% < 12.5% < 25% < 50% < 75%
    expect(densities.gray0625).toBe(4);
    expect(densities.gray125).toBe(8);
    expect(densities.lightGray).toBe(16);
    expect(densities.mediumGray).toBe(32);
    expect(densities.darkGray).toBe(48);

    // 横/竖线：浅色 2 行（或列）/8 = 25%，深色 4 行/8 = 50%
    expect(densities.lightHorizontal).toBe(16);
    expect(densities.darkHorizontal).toBe(32);
    expect(densities.lightVertical).toBe(16);
    expect(densities.darkVertical).toBe(32);
    // 斜线：浅色每 8px 一条（8 点），深色每 4px 一条（16 点）
    expect(densities.lightDown).toBe(8);
    expect(densities.darkDown).toBe(16);
    expect(densities.lightUp).toBe(8);
    expect(densities.darkUp).toBe(16);

    // 蒙版方向：lightDown 主对角线(0,0)…(7,7)；lightUp 反对角线(0,0)…(7,7 的反向)
    expect(patternMask("lightDown")![0][0]).toBe("#");
    expect(patternMask("lightDown")![7][7]).toBe("#");
    expect(patternMask("lightDown")![0][7]).toBe(".");
    expect(patternMask("lightUp")![0][0]).toBe("#");
    expect(patternMask("lightUp")![7][1]).toBe("#");
    expect(patternMask("lightUp")![1][7]).toBe("#");
    expect(patternMask("lightUp")![0][7]).toBe(".");

    // 网格/对角网格上深下浅
    expect(densities.darkGrid).toBeGreaterThan(densities.lightGrid);
    expect(densities.darkTrellis).toBeGreaterThan(densities.lightTrellis);

    // darkGray 不再走反转分支：底色为 bg，前景点 75%
    const darkGray = fillToCss({ kind: "pattern", pattern: "darkGray", fg: "#000000", bg: "#ffffff" });
    expect(darkGray!.startsWith("#ffffff url(")).toBe(true);

    // 未知图案与 none 回退前景纯色；solid 返回前景色
    expect(fillToCss({ kind: "pattern", pattern: "noSuchPattern", fg: "#abcdef", bg: "#ffffff" })).toBe("#abcdef");
    expect(fillToCss({ kind: "pattern", pattern: "none", fg: "#abcdef", bg: "#ffffff" })).toBe("#abcdef");
    expect(fillToCss({ kind: "pattern", pattern: "solid", fg: "#abcdef", bg: "#ffffff" })).toBe("#abcdef");
  });

  it("空工作簿显示提示文本", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const doc: WorkbookDoc = { format: "xlsx", sheets: [], styles: [] };
    const renderer = createSheetRenderer(doc, makeHost(container));
    renderer.render();
    expect(container.textContent).toContain("没有可显示的工作表");
    renderer.destroy?.();
    container.remove();
  });

  it("浮动图表按锚点位置创建 overlay 节点（无 canvas 上下文时显示占位文本）", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const doc: WorkbookDoc = {
      format: "xlsx",
      styles: [{}],
      sheets: [
        {
          name: "图表页",
          rows: { 0: { 0: { v: "1", type: "n" } } },
          charts: [
            {
              x: 10,
              y: 20,
              w: 200,
              h: 120,
              anchor: "twoCell",
              spec: { kind: "bar", title: "销量趋势", series: [{ values: [1, 2] }] }
            }
          ],
          defaultColWidthPx: 80,
          defaultRowHeightPx: 22,
          maxRow: 0,
          maxCol: 0
        }
      ]
    };
    const renderer = createSheetRenderer(doc, makeHost(container));
    renderer.render();

    const node = container.querySelector("[data-openloom-fileviewer-chart='bar']") as HTMLDivElement | null;
    expect(node).toBeTruthy();
    expect(node!.style.left).toBe("10px");
    expect(node!.style.top).toBe("20px");
    expect(node!.style.width).toBe("200px");
    expect(node!.style.height).toBe("120px");
    // jsdom 未实现 canvas 2d 上下文 → 走文本占位
    expect(node!.textContent).toContain("[图表] 销量趋势");

    renderer.destroy?.();
    container.remove();
  });

  it("图表工作表按整页绘制，切回普通工作表后隐藏并恢复网格", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const doc: WorkbookDoc = {
      format: "xls",
      styles: [{}],
      sheets: [
        {
          name: "数据",
          rows: { 0: { 0: { v: "普通内容", type: "s" } } },
          defaultColWidthPx: 80,
          defaultRowHeightPx: 22,
          maxRow: 0,
          maxCol: 0
        },
        {
          name: "图表",
          rows: {},
          chartSheet: { kind: "bar", title: "整页图表", series: [{ values: [1, 2] }] },
          defaultColWidthPx: 64,
          defaultRowHeightPx: 20,
          maxRow: 0,
          maxCol: 0
        }
      ]
    };
    const renderer = createSheetRenderer(doc, makeHost(container));
    renderer.render();

    // 初始停在普通工作表：不出现整页图表节点
    expect(container.querySelector("[data-openloom-fileviewer-chart='bar']")).toBeNull();
    expect(container.textContent ?? "").toContain("普通内容");

    const clickTab = (label: string): void => {
      const tabs = (Array.from(container.querySelectorAll("div")) as HTMLDivElement[]).filter(
        d => d.textContent === label && d.childElementCount === 0
      );
      expect(tabs.length).toBeGreaterThan(0);
      tabs[tabs.length - 1].click();
    };

    clickTab("图表");
    const node = container.querySelector("[data-openloom-fileviewer-chart='bar']") as HTMLDivElement | null;
    expect(node).toBeTruthy();
    // jsdom 下 gridArea 尺寸为 0，回退 800×480 整页铺满
    expect(node!.style.left).toBe("0px");
    expect(node!.style.top).toBe("0px");
    expect(node!.style.width).toBe("800px");
    expect(node!.style.height).toBe("480px");
    expect(node!.textContent).toContain("[图表] 整页图表");
    const chartSheetEl = node!.parentElement as HTMLDivElement;
    expect(chartSheetEl.style.display).toBe("block");

    // 切回数据表：整页容器隐藏并清空，普通内容重新渲染
    clickTab("数据");
    expect(container.querySelector("[data-openloom-fileviewer-chart='bar']")).toBeNull();
    expect(chartSheetEl.style.display).toBe("none");
    expect(container.textContent ?? "").toContain("普通内容");

    renderer.destroy?.();
    container.remove();
  });

  it("EMF/WMF 图片：renderMetafileToCanvas 绘制到 canvas 并透传告警；返回 null 时降级占位", () => {
    const emfData = Uint8Array.from([1, 0, 0, 0, 0, 0, 0, 0]);
    const doc: WorkbookDoc = {
      format: "xlsx",
      styles: [{}],
      sheets: [
        {
          name: "元文件",
          rows: { 0: { 0: { v: "1", type: "n" } } },
          images: [
            {
              x: 10,
              y: 20,
              w: 100,
              h: 60,
              data: emfData,
              mime: "image/x-emf",
              anchor: "twoCell",
              alt: "矢量图",
              rotation: 15
            },
            {
              x: 120,
              y: 20,
              w: 80,
              h: 40,
              data: Uint8Array.from([0xd7, 0xcd, 0xc6, 0x9a]),
              mime: "image/x-wmf",
              anchor: "oneCell",
              crop: { left: 0.25, top: 0, right: 0, bottom: 0 }
            }
          ],
          defaultColWidthPx: 80,
          defaultRowHeightPx: 22,
          maxRow: 0,
          maxCol: 0
        }
      ]
    };
    const mockedRender = vi.mocked(renderMetafileToCanvas);
    mockedRender.mockImplementation((_data, w, h, opts) => {
      const canvas = document.createElement("canvas");
      canvas.dataset.logicalSize = `${w}x${h}`;
      opts?.onWarn?.("metafile.record", "忽略未知元文件记录");
      return canvas;
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const warnings: string[] = [];
    const renderer = createSheetRenderer(doc, makeHost(container, warnings));
    renderer.render();

    const canvases = Array.from(container.querySelectorAll('canvas[role="img"]')) as HTMLCanvasElement[];
    expect(canvases).toHaveLength(2);
    // 逻辑尺寸取锚点像素尺寸（夹在 1..2048）
    expect(canvases[0].dataset.logicalSize).toBe("100x60");
    expect(canvases[0].style.width).toBe("100%");
    expect(canvases[0].style.height).toBe("100%");
    expect(canvases[0].getAttribute("aria-label")).toBe("矢量图");
    // wrapper 保留锚点位置/尺寸与旋转变换
    const wrapper = canvases[0].parentElement as HTMLDivElement;
    expect(wrapper.style.left).toBe("10px");
    expect(wrapper.style.top).toBe("20px");
    expect(wrapper.style.width).toBe("100px");
    expect(wrapper.style.height).toBe("60px");
    expect(wrapper.style.transform).toContain("rotate(15deg)");
    // 裁剪：canvas 按源裁剪比例放大并负偏移（left = -l / vw * 100%）
    expect(parseFloat(canvases[1].style.width)).toBeCloseTo(100 / 0.75, 3);
    expect(parseFloat(canvases[1].style.left)).toBeCloseTo((-0.25 / 0.75) * 100, 3);
    // onWarn → host.warn 透传，并按 code 去重
    expect(warnings.filter(w => w === "metafile.record")).toHaveLength(1);
    expect(mockedRender).toHaveBeenCalledTimes(2);
    expect(mockedRender.mock.calls[0][0]).toBe(emfData);
    expect(mockedRender.mock.calls[0][1]).toBe(100);
    expect(mockedRender.mock.calls[0][2]).toBe(60);
    renderer.destroy?.();
    container.remove();

    // 降级：返回 null（如环境无 canvas）→ 占位，不抛错、不新增告警码
    mockedRender.mockReturnValue(null);
    const container2 = document.createElement("div");
    document.body.appendChild(container2);
    const warnings2: string[] = [];
    const renderer2 = createSheetRenderer(doc, makeHost(container2, warnings2));
    expect(() => renderer2.render()).not.toThrow();
    expect(container2.textContent).toContain("[图片无法预览]");
    expect(warnings2).not.toContain("metafile.record");
    renderer2.destroy?.();
    container2.remove();
  });

  it("TIFF 图片经 decodeTiff + rasterToCanvas 绘制；解码失败时降级占位", () => {
    const tiffData = Uint8Array.from([0x49, 0x49, 0x2a, 0x00, 8, 0, 0, 0]);
    const doc: WorkbookDoc = {
      format: "xls",
      styles: [{}],
      sheets: [
        {
          name: "TIFF",
          rows: { 0: { 0: { v: "1", type: "n" } } },
          images: [{ x: 0, y: 0, w: 64, h: 80, data: tiffData, mime: "image/tiff", anchor: "twoCell" }],
          defaultColWidthPx: 64,
          defaultRowHeightPx: 20,
          maxRow: 0,
          maxCol: 0
        }
      ]
    };
    vi.mocked(decodeTiff).mockReturnValue({ width: 2, height: 2, data: new Uint8ClampedArray(16) });
    vi.mocked(rasterToCanvas).mockImplementation(() => {
      const canvas = document.createElement("canvas");
      canvas.dataset.decoded = "tiff";
      return canvas;
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const renderer = createSheetRenderer(doc, makeHost(container));
    renderer.render();
    const canvas = container.querySelector('canvas[role="img"]') as HTMLCanvasElement | null;
    expect(canvas).toBeTruthy();
    expect(canvas!.dataset.decoded).toBe("tiff");
    expect(vi.mocked(decodeTiff)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(rasterToCanvas)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(rasterToCanvas).mock.calls[0][1]).toBe(64);
    expect(vi.mocked(rasterToCanvas).mock.calls[0][2]).toBe(80);
    renderer.destroy?.();
    container.remove();

    // decodeTiff 返回 null → 占位
    vi.mocked(decodeTiff).mockReturnValue(null);
    const container2 = document.createElement("div");
    document.body.appendChild(container2);
    const renderer2 = createSheetRenderer(doc, makeHost(container2));
    renderer2.render();
    expect(container2.textContent).toContain("[图片无法预览]");
    renderer2.destroy?.();
    container2.remove();
  });

  it("条件格式图标集以内联 SVG 渲染（非字符文本），等级/颜色随单元格数值变化", () => {
    const doc: WorkbookDoc = {
      format: "xlsx",
      styles: [{}],
      sheets: [
        {
          name: "图标",
          rows: {
            0: {
              0: { v: "10", type: "n", raw: 10 },
              1: { v: "50", type: "n", raw: 50 },
              2: { v: "90", type: "n", raw: 90 }
            }
          },
          conditionalFormats: [
            {
              ranges: [{ r1: 0, c1: 0, r2: 0, c2: 2 }],
              rules: [
                {
                  type: "iconSet",
                  priority: 1,
                  iconSet: "3Arrows",
                  cfvo: [{ type: "min" }, { type: "num", val: "33" }, { type: "num", val: "67" }]
                }
              ]
            }
          ],
          defaultColWidthPx: 80,
          defaultRowHeightPx: 22,
          maxRow: 0,
          maxCol: 2
        }
      ]
    };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const renderer = createSheetRenderer(doc, makeHost(container));
    renderer.render();

    // 三个单元格各渲染一个内联 SVG，命名空间/尺寸/等级索引正确
    const svgs = Array.from(container.querySelectorAll('svg[data-icon-set="3Arrows"]')) as SVGSVGElement[];
    expect(svgs).toHaveLength(3);
    expect(svgs[0].namespaceURI).toBe("http://www.w3.org/2000/svg");
    expect(svgs[0].getAttribute("width")).toBe("14");
    expect(svgs[0].getAttribute("height")).toBe("14");
    expect(svgs[0].getAttribute("viewBox")).toBe("0 0 14 14");
    expect(svgs[0].getAttribute("role")).toBe("img");
    expect(svgs.map(s => s.getAttribute("data-icon-index"))).toEqual(["0", "1", "2"]);
    // 箭头矢量图元与等级颜色（红下 / 黄右 / 绿上）
    expect(svgs[0].querySelector("polygon")?.getAttribute("fill")).toBe("#d13438");
    expect(svgs[0].querySelector("polygon")?.getAttribute("transform")).toContain("rotate(180 7 7)");
    expect(svgs[1].querySelector("polygon")?.getAttribute("fill")).toBe("#f2c811");
    expect(svgs[2].querySelector("polygon")?.getAttribute("fill")).toBe("#107c10");
    // 值文本仍完整显示（glyph 只放在 aria-label，不进入 textContent）
    const cells = Array.from(container.querySelectorAll("div"));
    const cell10 = cells.find(d => d.querySelector('svg[data-icon-set="3Arrows"]') && d.textContent === "10");
    expect(cell10).toBeTruthy();
    expect(cell10!.querySelector("svg")!.getAttribute("aria-label")).toBe("▼");
    expect(container.textContent).toContain("90");
    // 不再有旧版字符图标 span（文本节点仅剩单元格值）
    expect(cell10!.textContent).toBe("10");

    renderer.destroy?.();
    container.remove();
  });

  it("PICT 图片经 core.renderPictToCanvas 绘制为 canvas 浮层（定位/裁剪/告警透传）；失败时降级占位", () => {
    const pictData = Uint8Array.from([0x00, 0x11, 0x02, 0xff, 0x0c, 0x00, 0x80]);
    const doc: WorkbookDoc = {
      format: "xls",
      styles: [{}],
      sheets: [
        {
          name: "PICT",
          rows: { 0: { 0: { v: "1", type: "n" } } },
          images: [
            {
              x: 10,
              y: 20,
              w: 100,
              h: 60,
              data: pictData,
              mime: "image/x-pict",
              anchor: "twoCell",
              alt: "PICT 图",
              crop: { left: 0.25, top: 0, right: 0, bottom: 0 }
            }
          ],
          defaultColWidthPx: 64,
          defaultRowHeightPx: 20,
          maxRow: 0,
          maxCol: 0
        }
      ]
    };
    const mockedPict = vi.mocked(renderPictToCanvas);
    mockedPict.mockImplementation((_data, w, h, opts) => {
      const canvas = document.createElement("canvas");
      canvas.dataset.logicalSize = `${w}x${h}`;
      opts?.onWarn?.("pict.record", "PICT 记录降级");
      return canvas;
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const warnings: string[] = [];
    const renderer = createSheetRenderer(doc, makeHost(container, warnings));
    renderer.render();

    const canvases = Array.from(container.querySelectorAll('canvas[role="img"]')) as HTMLCanvasElement[];
    expect(canvases).toHaveLength(1);
    const canvas = canvases[0];
    expect(canvas.dataset.logicalSize).toBe("100x60");
    expect(canvas.getAttribute("aria-label")).toBe("PICT 图");
    // wrapper 定位/尺寸与 metafile 图片一致
    const wrapper = canvas.parentElement as HTMLDivElement;
    expect(wrapper.style.left).toBe("10px");
    expect(wrapper.style.top).toBe("20px");
    expect(wrapper.style.width).toBe("100px");
    expect(wrapper.style.height).toBe("60px");
    // 裁剪逻辑与 metafile 图片一致（按源裁剪比例放大并负偏移）
    expect(parseFloat(canvas.style.width)).toBeCloseTo(100 / 0.75, 3);
    expect(parseFloat(canvas.style.left)).toBeCloseTo((-0.25 / 0.75) * 100, 3);
    // onWarn → host.warn 透传并按 code 去重
    expect(warnings.filter(w => w === "pict.record")).toHaveLength(1);
    // 调用参数：字节、锚点逻辑尺寸、scale 与 onWarn
    expect(mockedPict).toHaveBeenCalledTimes(1);
    expect(mockedPict.mock.calls[0][0]).toBe(pictData);
    expect(mockedPict.mock.calls[0][1]).toBe(100);
    expect(mockedPict.mock.calls[0][2]).toBe(60);
    expect(vi.mocked(renderMetafileToCanvas)).not.toHaveBeenCalled();
    renderer.destroy?.();
    container.remove();

    // 返回 null（解析失败/无 canvas）→ 与 EMF/WMF 失败路径一致显示占位
    mockedPict.mockReturnValue(null);
    const container2 = document.createElement("div");
    document.body.appendChild(container2);
    const warnings2: string[] = [];
    const renderer2 = createSheetRenderer(doc, makeHost(container2, warnings2));
    expect(() => renderer2.render()).not.toThrow();
    expect(container2.textContent).toContain("[图片无法预览]");
    expect(warnings2).not.toContain("pict.record");
    renderer2.destroy?.();
    container2.remove();
  });

  it("双击图片打开灯箱：canvas/位图成功路径传字节源，占位与加载失败不响应", () => {
    const emfData = Uint8Array.from([1, 0, 0, 0]);
    const pngData = Uint8Array.from([137, 80, 78, 71]);
    const doc: WorkbookDoc = {
      format: "xlsx",
      styles: [{}],
      sheets: [
        {
          name: "图片",
          rows: { 0: { 0: { v: "1", type: "n" } } },
          images: [
            { x: 10, y: 20, w: 100, h: 60, data: emfData, mime: "image/x-emf", anchor: "twoCell", alt: "矢量图" },
            { x: 120, y: 20, w: 80, h: 40, data: pngData, mime: "image/png", anchor: "oneCell", alt: "位图" }
          ],
          defaultColWidthPx: 80,
          defaultRowHeightPx: 22,
          maxRow: 0,
          maxCol: 0
        }
      ]
    };
    vi.mocked(renderMetafileToCanvas).mockImplementation(() => document.createElement("canvas"));
    const container = document.createElement("div");
    document.body.appendChild(container);
    const host = {
      container,
      assets: { resolve: () => "blob:mock-img", revokeAll: () => {} },
      warn: () => {},
      signal: new AbortController().signal
    };
    const renderer = createSheetRenderer(doc, host);
    renderer.render();

    const emfCanvas = container.querySelector<HTMLCanvasElement>('canvas[role="img"][aria-label="矢量图"]')!;
    const emfWrap = emfCanvas.parentElement as HTMLElement;
    expect(emfWrap.style.pointerEvents).toBe("auto");
    expect(emfWrap.style.cursor).toBe("zoom-in");
    emfWrap.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(vi.mocked(openImageLightbox)).toHaveBeenCalledTimes(1);
    let opts = vi.mocked(openImageLightbox).mock.calls[0][0];
    expect(opts.title).toBe("图片预览 · 矢量图");
    expect((opts.source as { data: Uint8Array }).data).toBe(emfData);
    expect((opts.source as { mime: string }).mime).toBe("image/x-emf");

    const bitmapImg = container.querySelector<HTMLImageElement>('img[alt="位图"]')!;
    const bitmapWrap = bitmapImg.parentElement as HTMLElement;
    expect(bitmapWrap.style.pointerEvents).toBe("auto");
    expect(bitmapWrap.style.cursor).toBe("zoom-in");
    bitmapWrap.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(vi.mocked(openImageLightbox)).toHaveBeenCalledTimes(2);
    opts = vi.mocked(openImageLightbox).mock.calls[1][0];
    expect(opts.title).toBe("图片预览 · 位图");
    expect((opts.source as { data: Uint8Array }).data).toBe(pngData);
    expect((opts.source as { mime: string }).mime).toBe("image/png");

    // 位图加载失败后解除双击，不再打开灯箱
    bitmapImg.dispatchEvent(new Event("error"));
    expect(bitmapWrap.style.pointerEvents).toBe("none");
    expect(bitmapWrap.style.cursor).toBe("");
    bitmapWrap.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(vi.mocked(openImageLightbox)).toHaveBeenCalledTimes(2);
    renderer.destroy?.();
    container.remove();

    // 元文件绘制失败降级占位：wrapper 保持不可点击，双击不触发
    vi.mocked(renderMetafileToCanvas).mockReturnValue(null);
    vi.mocked(openImageLightbox).mockReset();
    const container2 = document.createElement("div");
    document.body.appendChild(container2);
    const renderer2 = createSheetRenderer(doc, {
      container: container2,
      assets: { resolve: () => "blob:mock-img", revokeAll: () => {} },
      warn: () => {},
      signal: new AbortController().signal
    });
    renderer2.render();
    const placeholderWrap = Array.from(container2.querySelectorAll<HTMLElement>("div")).find(
      d => d.textContent === "[图片无法预览]" && d.style.position === "absolute"
    )!;
    expect(placeholderWrap).toBeTruthy();
    expect(placeholderWrap.style.pointerEvents).toBe("none");
    expect(placeholderWrap.style.cursor).toBe("");
    placeholderWrap.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(vi.mocked(openImageLightbox)).not.toHaveBeenCalled();
    renderer2.destroy?.();
    container2.remove();
  });

  it("简单网格滚动复用单元格节点：范围内滚动不重建，跨范围只增删差量节点", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const doc: WorkbookDoc = {
      format: "csv",
      styles: [{}],
      sheets: [
        {
          name: "Sheet1",
          rows: {
            0: { 0: { v: "A1", type: "s" } },
            1: { 0: { v: "A2", type: "s" } },
            100: { 0: { v: "A101", type: "s" } }
          },
          defaultColWidthPx: 64,
          defaultRowHeightPx: 20,
          maxRow: 100,
          maxCol: 0
        }
      ]
    };
    const renderer = createSheetRenderer(doc, makeHost(container));
    renderer.render();

    const cellOf = (text: string): HTMLDivElement =>
      Array.from(container.querySelectorAll("div")).find(
        d => d.textContent === text && d.style.position === "absolute"
      ) as HTMLDivElement;
    const first = cellOf("A1");
    expect(first).toBeTruthy();
    expect(cellOf("A101")).toBeUndefined();

    const scroller = Array.from(container.querySelectorAll("div")).find(
      d => d.style.overflow === "auto"
    ) as HTMLDivElement;
    scroller.scrollLeft = 0;
    scroller.scrollTop = 50;
    scroller.dispatchEvent(new Event("scroll"));
    await new Promise(resolve => setTimeout(resolve, 60));
    // 仍在缓冲范围内：节点实例保持不变
    expect(cellOf("A1")).toBe(first);

    scroller.scrollTop = 1900;
    scroller.dispatchEvent(new Event("scroll"));
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(cellOf("A1")).toBeUndefined();
    expect(cellOf("A101")).toBeTruthy();

    renderer.destroy?.();
    container.remove();
  });

  it("带边框与冻结行的大表滚动时复用单元格与冻结行节点，仅增删视口差量", async () => {
    const thin = { style: "thin", color: "#1f2329" };
    const box = { top: thin, right: thin, bottom: thin, left: thin };
    const rows: Record<number, Record<number, { v: string; s?: number; type?: "n" | "s" }>> = {};
    for (let r = 0; r < 3000; r++) {
      rows[r] = { 0: { v: String(r + 1), s: 1, type: "n" }, 1: { v: `产品-${r}`, s: 1, type: "s" } };
    }
    const doc: WorkbookDoc = {
      format: "xlsx",
      styles: [{}, { border: box }],
      sheets: [
        {
          name: "大表",
          rows,
          freeze: { rows: 1, cols: 0 },
          defaultColWidthPx: 64,
          defaultRowHeightPx: 16,
          maxRow: 2999,
          maxCol: 1
        }
      ]
    };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const renderer = createSheetRenderer(doc, makeHost(container));
    renderer.render();

    const cellOf = (text: string): HTMLDivElement =>
      Array.from(container.querySelectorAll("div")).find(
        d => d.textContent === text && d.style.position === "absolute"
      ) as HTMLDivElement;
    const scroller = Array.from(container.querySelectorAll("div")).find(
      d => d.style.overflow === "auto"
    ) as HTMLDivElement;
    expect(scroller).toBeTruthy();

    const frozenRowCell = cellOf("产品-0");
    const midCell = cellOf("产品-5");
    const lateCell = cellOf("产品-260");
    expect(frozenRowCell).toBeTruthy();
    expect(midCell).toBeTruthy();
    expect(lateCell).toBeUndefined();

    const side = (node: HTMLDivElement, s: "Top" | "Right" | "Bottom" | "Left"): string => {
      const st = node.style as unknown as Record<string, string>;
      const style = st[`border${s}Style`];
      if (!style || style === "none") return "none";
      return `${st[`border${s}Width`]} ${style} ${st[`border${s}Color`]}`;
    };
    const solid = "1px solid rgb(31, 35, 41)";
    // 内部格：右边与底边保留（由本格绘制），上边与左边让给上方/左侧邻居
    expect([side(midCell, "Top"), side(midCell, "Right"), side(midCell, "Bottom"), side(midCell, "Left")]).toEqual([
      "none",
      solid,
      solid,
      "none"
    ]);

    // 小幅滚动（仍在缓冲范围内）：节点实例保持不变
    scroller.scrollTop = 100;
    scroller.dispatchEvent(new Event("scroll"));
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(cellOf("产品-0")).toBe(frozenRowCell);
    expect(cellOf("产品-5")).toBe(midCell);
    expect([side(midCell, "Bottom"), side(midCell, "Left")]).toEqual([solid, "none"]);

    // 大跨度滚动：旧行节点原地回收改写，新行直接复用旧节点，不产生 cellsLayer 的移除/重插
    const cellsLayer = midCell.parentElement!;
    const removedChildren: Node[] = [];
    const observer = new MutationObserver(records => {
      for (const rec of records) {
        for (const n of Array.from(rec.removedNodes)) removedChildren.push(n);
      }
    });
    observer.observe(cellsLayer, { childList: true });
    scroller.scrollTop = 4000;
    scroller.dispatchEvent(new Event("scroll"));
    await new Promise(resolve => setTimeout(resolve, 60));
    observer.disconnect();
    expect(cellOf("产品-5")).toBeUndefined();
    expect(cellOf("产品-260")).toBeTruthy();
    expect(cellOf("产品-0")).toBe(frozenRowCell);
    expect(midCell.isConnected).toBe(true);
    expect(midCell.textContent).not.toBe("产品-5");
    expect(removedChildren).toHaveLength(0);
    expect(side(frozenRowCell, "Bottom")).toBe(solid);

    renderer.destroy?.();
    container.remove();
  });
});

describe("单元格选择与右键复制", () => {
  const GRID_SEL = '[data-openloom-fileviewer-grid="1"]';
  const BOX_SEL = '[data-openloom-fileviewer-selection="1"]';
  const FILL_SEL = '[data-openloom-fileviewer-selection-fill="1"]';
  const MENU_SEL = '[data-openloom-fileviewer-menu="1"]';
  const COPY_SEL = '[data-openloom-fileviewer-menu-copy="1"]';

  // jsdom 无 canvas 2d：默认让 getContext 返回 null，避免逐次打印 Not implemented 噪音
  let originalGetContext: typeof HTMLCanvasElement.prototype.getContext;
  beforeEach(() => {
    originalGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext;
  });
  afterEach(() => {
    HTMLCanvasElement.prototype.getContext = originalGetContext;
  });

  function stubMultiClipboard(): {
    write: ReturnType<typeof vi.fn>;
    writeText: ReturnType<typeof vi.fn>;
    items: Array<Record<string, unknown>>;
    restore: () => void;
  } {
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const originalItem = Object.getOwnPropertyDescriptor(window, "ClipboardItem");
    const writeText = vi.fn().mockResolvedValue(undefined);
    const write = vi.fn().mockResolvedValue(undefined);
    const items: Array<Record<string, unknown>> = [];
    class FakeClipboardItem {
      constructor(data: Record<string, unknown>) {
        items.push(data);
      }
    }
    Object.defineProperty(navigator, "clipboard", { value: { write, writeText }, configurable: true });
    Object.defineProperty(window, "ClipboardItem", {
      value: FakeClipboardItem,
      configurable: true,
      writable: true
    });
    return {
      write,
      writeText,
      items,
      restore: () => {
        if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
        else delete (navigator as unknown as { clipboard?: unknown }).clipboard;
        if (originalItem) Object.defineProperty(window, "ClipboardItem", originalItem);
        else {
          try {
            delete (window as unknown as { ClipboardItem?: unknown }).ClipboardItem;
          } catch {
            /* ignore */
          }
        }
      }
    };
  }

  function stubClipboard(): { writeText: ReturnType<typeof vi.fn>; restore: () => void } {
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    return {
      writeText,
      restore: () => {
        if (original) Object.defineProperty(navigator, "clipboard", original);
        else delete (navigator as unknown as { clipboard?: unknown }).clipboard;
      }
    };
  }

  function mount(doc: WorkbookDoc): {
    container: HTMLDivElement;
    grid: HTMLDivElement;
    renderer: ReturnType<typeof createSheetRenderer>;
  } {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const renderer = createSheetRenderer(doc, makeHost(container));
    renderer.render();
    const grid = container.querySelector(GRID_SEL) as HTMLDivElement;
    return { container, grid, renderer };
  }

  function point(c: number, r: number, colW = 80, rowH = 22): { clientX: number; clientY: number } {
    return { clientX: 46 + c * colW + 10, clientY: 22 + r * rowH + 5 };
  }

  function boxes(container: HTMLElement): HTMLDivElement[] {
    return Array.from(container.querySelectorAll(BOX_SEL)) as HTMLDivElement[];
  }

  function edge(box: ParentNode, side: "top" | "right" | "bottom" | "left"): HTMLElement | null {
    return box.querySelector(`[data-openloom-fileviewer-selection-edge="${side}"]`) as HTMLElement | null;
  }

  function fillsOf(box: ParentNode): HTMLDivElement[] {
    return Array.from(box.querySelectorAll(FILL_SEL)) as HTMLDivElement[];
  }

  function copyViaMenu(grid: HTMLDivElement, pos: { clientX: number; clientY: number }): void {
    const ev = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: pos.clientX,
      clientY: pos.clientY
    });
    grid.dispatchEvent(ev);
    const item = document.querySelector(COPY_SEL) as HTMLDivElement;
    expect(item).toBeTruthy();
    item.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  }

  function makeGridDoc(): WorkbookDoc {
    return {
      format: "xlsx",
      styles: [{}],
      sheets: [
        {
          name: "数据",
          rows: {
            0: { 0: { v: "a", type: "s" }, 1: { v: "b", type: "s" }, 2: { v: "c", type: "s" } },
            1: { 0: { v: "1", type: "n" }, 1: { v: "2", type: "n" }, 2: { v: "3", type: "n" } }
          },
          defaultColWidthPx: 80,
          defaultRowHeightPx: 22,
          maxRow: 1,
          maxCol: 2
        }
      ]
    };
  }

  it("单击选中、拖动多选、右键菜单复制 TSV，点击菜单项后关闭", () => {
    const clip = stubClipboard();
    const { container, grid, renderer } = mount(makeGridDoc());
    try {
      // 单击 A1
      grid.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, ...point(0, 0) }));
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      let sel = boxes(container);
      expect(sel).toHaveLength(1);
      // 选区高亮层左上多伸出 2px，块坐标相应 +2（视觉上仍与单元格对齐）
      expect([sel[0].style.left, sel[0].style.top, sel[0].style.width, sel[0].style.height]).toEqual([
        "2px",
        "2px",
        "80px",
        "22px"
      ]);
      // 选区为 2px 粗绿色外框：原网格线位于边界内侧 1px，粗框覆盖原线并统一向外扩 1px
      for (const side of ["top", "right", "bottom", "left"] as const) {
        const e = edge(sel[0], side);
        expect(e).toBeTruthy();
        expect(e!.style.background).toMatch(/217346|33,\s*115,\s*70/);
      }
      // 上/左粗框落在 [边界-2, 边界]（原线 + 向左/上外扩 1px）
      const topEdge = edge(sel[0], "top") as HTMLElement;
      expect([topEdge.style.top, topEdge.style.height, topEdge.style.left, topEdge.style.right]).toEqual([
        "-2px",
        "2px",
        "-2px",
        "-1px"
      ]);
      const leftEdge = edge(sel[0], "left") as HTMLElement;
      expect([leftEdge.style.left, leftEdge.style.width, leftEdge.style.top, leftEdge.style.bottom]).toEqual([
        "-2px",
        "2px",
        "-2px",
        "-1px"
      ]);
      // 右/下粗框落在 [边界-1, 边界+1]（原线 + 向右/下外扩 1px）
      const rightEdge = edge(sel[0], "right") as HTMLElement;
      expect([rightEdge.style.right, rightEdge.style.width, rightEdge.style.top, rightEdge.style.bottom]).toEqual([
        "-1px",
        "2px",
        "-2px",
        "-1px"
      ]);
      const bottomEdge = edge(sel[0], "bottom") as HTMLElement;
      expect([bottomEdge.style.bottom, bottomEdge.style.height, bottomEdge.style.left, bottomEdge.style.right]).toEqual([
        "-1px",
        "2px",
        "-2px",
        "-1px"
      ]);
      // 单选：整个选区就是活动单元格，不画选中底色
      expect(fillsOf(sel[0])).toHaveLength(0);

      grid.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, ...point(0, 0) }));
      document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, ...point(1, 1) }));
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      sel = boxes(container);
      expect(sel).toHaveLength(1);
      expect([sel[0].style.left, sel[0].style.top, sel[0].style.width, sel[0].style.height]).toEqual([
        "2px",
        "2px",
        "160px",
        "44px"
      ]);
      // 多选 A1:B2：活动单元格 A1 不画选中底色，其余三格填充
      const multiFills = fillsOf(sel[0]).map(f => [f.style.left, f.style.top, f.style.width, f.style.height]);
      expect(multiFills).toHaveLength(2);
      expect(multiFills).toContainEqual(["80px", "0px", "80px", "22px"]);
      expect(multiFills).toContainEqual(["0px", "22px", "160px", "22px"]);

      // 选区内右键 → 阻止原生菜单并弹出 [复制]
      const ctx = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        ...point(1, 1)
      });
      grid.dispatchEvent(ctx);
      expect(ctx.defaultPrevented).toBe(true);
      const menu = document.querySelector(MENU_SEL) as HTMLDivElement;
      expect(menu).toBeTruthy();
      expect(menu.textContent).toBe("复制");
      (menu.querySelector(COPY_SEL) as HTMLDivElement).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(clip.writeText).toHaveBeenCalledTimes(1);
      expect(clip.writeText).toHaveBeenCalledWith("a\tb\r\n1\t2");
      expect(document.querySelector(MENU_SEL)).toBeNull();

      // Ctrl+C 复制当前选区
      grid.dispatchEvent(new KeyboardEvent("keydown", { key: "c", ctrlKey: true, bubbles: true, cancelable: true }));
      expect(clip.writeText).toHaveBeenCalledTimes(2);
      expect(clip.writeText).toHaveBeenLastCalledWith("a\tb\r\n1\t2");

      // Esc 关闭菜单
      grid.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, ...point(0, 0) }));
      expect(document.querySelector(MENU_SEL)).toBeTruthy();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(document.querySelector(MENU_SEL)).toBeNull();

      // 表头上右键不拦截（保留原生菜单、不弹自定义菜单）
      const headerCtx = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: 10,
        clientY: 10
      });
      grid.dispatchEvent(headerCtx);
      expect(headerCtx.defaultPrevented).toBe(false);
      expect(document.querySelector(MENU_SEL)).toBeNull();
    } finally {
      renderer.destroy?.();
      container.remove();
      clip.restore();
    }
  });

  it("合并单元格选区扩展到整块，复制时从格为空；Shift 扩展并右键切换选区", () => {
    const clip = stubClipboard();
    const { container, grid, renderer } = mount(makeDoc());
    try {
      // 点击合并区域内的从格 B3（合并 A2:B3），选区扩展为完整合并矩形
      grid.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, ...point(1, 2) }));
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      let sel = boxes(container);
      expect(sel).toHaveLength(1);
      expect([sel[0].style.left, sel[0].style.top, sel[0].style.width, sel[0].style.height]).toEqual([
        "2px",
        "24px",
        "160px",
        "44px"
      ]);
      // 选区即活动合并块本身，不画选中底色
      expect(fillsOf(sel[0])).toHaveLength(0);
      copyViaMenu(grid, point(1, 2));
      expect(clip.writeText).toHaveBeenLastCalledWith("合并内容\t\r\n\t");

      // Shift+单击扩展：A1 → B1
      grid.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, ...point(0, 0) }));
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      grid.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, button: 0, shiftKey: true, ...point(1, 0) })
      );
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      sel = boxes(container);
      expect([sel[0].style.width, sel[0].style.height]).toEqual(["160px", "22px"]);
      copyViaMenu(grid, point(0, 0));
      expect(clip.writeText).toHaveBeenLastCalledWith("标题\t123");

      // 在选区外右键（A2 属于合并区）：先选中该格所在合并区再弹菜单
      grid.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, ...point(0, 1) }));
      const item = document.querySelector(COPY_SEL) as HTMLDivElement;
      item.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(clip.writeText).toHaveBeenLastCalledWith("合并内容\t\r\n\t");
      sel = boxes(container);
      expect([sel[0].style.left, sel[0].style.top, sel[0].style.width, sel[0].style.height]).toEqual([
        "2px",
        "24px",
        "160px",
        "44px"
      ]);
    } finally {
      renderer.destroy?.();
      container.remove();
      clip.restore();
    }
  });

  it("多选时活动单元格（锚点）无选中底色，切换锚点后填充区域随之变化", () => {
    const { container, grid, renderer } = mount(makeGridDoc());
    try {
      // 先选 B2，再 Shift 选 A1 → 锚点为 B2（右下格）
      grid.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, ...point(1, 1) }));
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      grid.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, button: 0, shiftKey: true, ...point(0, 0) })
      );
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      const sel = boxes(container);
      expect(sel).toHaveLength(1);
      expect([sel[0].style.left, sel[0].style.top, sel[0].style.width, sel[0].style.height]).toEqual([
        "2px",
        "2px",
        "160px",
        "44px"
      ]);
      // 挖掉 B2（80..160 × 22..44）后剩余上侧 160×22 与左下 80×22 两块
      const fills = fillsOf(sel[0]).map(f => [f.style.left, f.style.top, f.style.width, f.style.height]);
      expect(fills).toEqual([
        ["0px", "0px", "160px", "22px"],
        ["0px", "22px", "80px", "22px"]
      ]);
    } finally {
      renderer.destroy?.();
      container.remove();
    }
  });

  it("格内按住拖动选中划过的文字，不触发多选，Ctrl+C 与右键复制所选文本", () => {
    const clip = stubClipboard();
    const restoreRects = stubCharRects();
    const { container, grid, renderer } = mount(makeTextDoc());
    try {
      // 从 "hello world" 的 h 左侧按下拖到 o 右半：选中 "hello"
      drag(grid, { clientX: 49 + 1, clientY: 22 + 4 + 7 }, { clientX: 49 + 4 * 8 + 6, clientY: 22 + 4 + 7 });
      expect(window.getSelection()?.toString()).toBe("hello");
      const sel = boxes(container);
      expect(sel).toHaveLength(1);
      expect([sel[0].style.left, sel[0].style.top, sel[0].style.width, sel[0].style.height]).toEqual([
        "2px",
        "2px",
        "80px",
        "22px"
      ]);

      // Ctrl+C 有文本选区时交给浏览器原生复制，不复制整格
      const ev = new KeyboardEvent("keydown", { key: "c", ctrlKey: true, bubbles: true, cancelable: true });
      grid.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(false);
      expect(clip.writeText).not.toHaveBeenCalled();

      // 右键菜单“复制”复制所选文本
      grid.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 56, clientY: 27 })
      );
      const item = document.querySelector(COPY_SEL) as HTMLDivElement;
      expect(item).toBeTruthy();
      item.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(clip.writeText).toHaveBeenCalledWith("hello");

      // 再在格内拖选后单击其他格：文本选区清除并切换选中单元格
      drag(grid, { clientX: 49 + 1, clientY: 33 }, { clientX: 49 + 5 * 8 + 6, clientY: 33 });
      expect(window.getSelection()?.toString()).toBe("hello ");
      grid.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, ...point(1, 0) }));
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      expect(window.getSelection()?.toString() || "").toBe("");
      expect(boxes(container)).toHaveLength(1);
    } finally {
      window.getSelection()?.removeAllRanges();
      restoreRects();
      renderer.destroy?.();
      container.remove();
      clip.restore();
    }
  });

  it("按住拖出单元格切换为多选单元格并清除文本选区，拖出后 Ctrl+C 复制单元格", () => {
    const clip = stubClipboard();
    const restoreRects = stubCharRects();
    const { container, grid, renderer } = mount(makeTextDoc());
    try {
      // 先在 A1 格内拖动选中文字，再拖出到 B2
      grid.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 50, clientY: 33 }));
      document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 87, clientY: 33 }));
      expect(window.getSelection()?.toString()).toBe("hello");
      const out = point(1, 1);
      document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, ...out }));
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      expect(window.getSelection()?.toString() || "").toBe("");
      const sel = boxes(container);
      expect(sel).toHaveLength(1);
      expect([sel[0].style.left, sel[0].style.top, sel[0].style.width, sel[0].style.height]).toEqual([
        "2px",
        "2px",
        "160px",
        "44px"
      ]);

      const ev = new KeyboardEvent("keydown", { key: "c", ctrlKey: true, bubbles: true, cancelable: true });
      grid.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);
      expect(clip.writeText).toHaveBeenCalledWith("hello world\tb\r\n1\t2");
    } finally {
      window.getSelection()?.removeAllRanges();
      restoreRects();
      renderer.destroy?.();
      container.remove();
      clip.restore();
    }
  });

  // 用字符宽 8px、高 14px 的假矩形驱动文本插入点定位（jsdom 无布局，Range.getClientRects 默认返回空）
  function stubCharRects(): () => void {
    const original = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      writable: true,
      value: function (this: Range) {
        const node = this.startContainer;
        if (!node || node.nodeType !== 3) return [] as unknown as DOMRectList;
        let cell = (node as Text).parentElement;
        while (cell && !(cell.style.width && cell.style.height)) cell = cell.parentElement;
        if (!cell) return [] as unknown as DOMRectList;
        const left = 46 + parseFloat(cell.style.left || "0") + 3 + (this.startOffset || 0) * 8;
        const top = 22 + parseFloat(cell.style.top || "0") + 4;
        const rect = {
          left,
          top,
          right: left + 8,
          bottom: top + 14,
          width: 8,
          height: 14,
          x: left,
          y: top,
          toJSON: () => ({})
        };
        return [rect] as unknown as DOMRectList;
      }
    });
    return () => {
      if (original) Object.defineProperty(Range.prototype, "getClientRects", original);
      else delete (Range.prototype as unknown as { getClientRects?: unknown }).getClientRects;
    };
  }

  function drag(
    grid: HTMLDivElement,
    start: { clientX: number; clientY: number },
    end: { clientX: number; clientY: number }
  ): void {
    grid.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, ...start }));
    document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, ...end }));
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  }

  function makeTextDoc(): WorkbookDoc {
    return {
      format: "xlsx",
      styles: [{}],
      sheets: [
        {
          name: "文本",
          rows: {
            0: { 0: { v: "hello world", type: "s" }, 1: { v: "b", type: "s" } },
            1: { 0: { v: "1", type: "n" }, 1: { v: "2", type: "n" } }
          },
          defaultColWidthPx: 80,
          defaultRowHeightPx: 22,
          maxRow: 1,
          maxCol: 1
        }
      ]
    };
  }

  it("复制时转义制表符/换行/双引号、保留空单元格并跳过隐藏列", () => {
    const clip = stubClipboard();
    const doc: WorkbookDoc = {
      format: "xlsx",
      styles: [{}],
      sheets: [
        {
          name: "转义",
          rows: {
            0: {
              0: { v: 'he said "hi"', type: "s" },
              1: { v: "hidden", type: "s" },
              2: { v: "a\tb\nc", type: "s" },
              3: { v: "", type: "s" }
            }
          },
          hiddenCols: [1],
          defaultColWidthPx: 80,
          defaultRowHeightPx: 22,
          maxRow: 0,
          maxCol: 3
        }
      ]
    };
    const { container, grid, renderer } = mount(doc);
    try {
      // 隐藏列 B（宽 0）：列位置 A=0..80, B=80..80, C=80..160, D=160..240
      grid.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, ...point(0, 0) }));
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      grid.dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          button: 0,
          shiftKey: true,
          clientX: 46 + 160 + 10,
          clientY: 27
        })
      );
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      // 选区宽度不含隐藏列：A+C+D = 240
      const sel = boxes(container);
      expect(sel[0].style.width).toBe("240px");
      copyViaMenu(grid, point(0, 0));
      expect(clip.writeText).toHaveBeenLastCalledWith('"he said ""hi"""\t"a\tb\nc"\t');
    } finally {
      renderer.destroy?.();
      container.remove();
      clip.restore();
    }
  });

  it("冻结窗格下选区按冻结边界拆块并随滚动更新", () => {
    const clip = stubClipboard();
    const doc: WorkbookDoc = {
      format: "xlsx",
      styles: [{}],
      sheets: [
        {
          name: "冻结",
          rows: {
            0: { 0: { v: "A1", type: "s" }, 1: { v: "B1", type: "s" } },
            1: { 0: { v: "A2", type: "s" }, 1: { v: "B2", type: "s" } }
          },
          freeze: { rows: 1, cols: 1 },
          defaultColWidthPx: 80,
          defaultRowHeightPx: 22,
          maxRow: 1,
          maxCol: 1
        }
      ]
    };
    const { container, grid, renderer } = mount(doc);
    try {
      // 冻结列 A 内点击 A2（垂直方向非冻结）：命中 row 1, col 0
      grid.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, ...point(0, 1) }));
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      let sel = boxes(container);
      expect(sel).toHaveLength(1);
      expect([sel[0].style.left, sel[0].style.top]).toEqual(["2px", "24px"]);

      // 选区 A1:B2 跨冻结行列边界 → 拆成 4 块
      grid.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, ...point(0, 0) }));
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      grid.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, button: 0, shiftKey: true, ...point(1, 1) })
      );
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      sel = boxes(container);
      expect(sel).toHaveLength(4);

      // 跨冻结分块只在选区外缘描边，内部冻结分界线不重复描边
      const block = (l: string, t: string): HTMLDivElement =>
        sel.find(b => b.style.left === l && b.style.top === t) as HTMLDivElement;
      const hasEdge = (b: HTMLDivElement, side: "top" | "right" | "bottom" | "left"): boolean => edge(b, side) !== null;
      const edgesOf = (b: HTMLDivElement): boolean[] => [
        hasEdge(b, "top"),
        hasEdge(b, "right"),
        hasEdge(b, "bottom"),
        hasEdge(b, "left")
      ];
      const topLeft = block("2px", "2px");
      expect(edgesOf(topLeft)).toEqual([true, false, false, true]);
      const topRight = block("82px", "2px");
      expect(edgesOf(topRight)).toEqual([true, true, false, false]);
      const bottomLeft = block("2px", "24px");
      expect(edgesOf(bottomLeft)).toEqual([false, false, true, true]);
      const bottomRight = block("82px", "24px");
      expect(edgesOf(bottomRight)).toEqual([false, true, true, false]);
      // 锚点为 A1：左上冻结块整体是活动单元格不填充，其余三块各自填充
      expect(fillsOf(topLeft)).toHaveLength(0);
      expect(fillsOf(topRight).map(f => [f.style.left, f.style.top, f.style.width, f.style.height])).toEqual([
        ["0px", "0px", "80px", "22px"]
      ]);
      expect(fillsOf(bottomLeft).map(f => [f.style.left, f.style.top, f.style.width, f.style.height])).toEqual([
        ["0px", "0px", "80px", "22px"]
      ]);
      expect(fillsOf(bottomRight).map(f => [f.style.left, f.style.top, f.style.width, f.style.height])).toEqual([
        ["0px", "0px", "80px", "22px"]
      ]);

      // 横向滚动 20px：冻结列部分位置不变，非冻结列部分左移并被冻结列遮挡裁剪
      grid.scrollLeft = 20;
      grid.dispatchEvent(new Event("scroll"));
      sel = boxes(container);
      const rects = sel.map(b => [b.style.left, b.style.top, b.style.width, b.style.height]);
      expect(rects).toContainEqual(["2px", "2px", "80px", "22px"]);
      expect(rects).toContainEqual(["82px", "2px", "60px", "22px"]);
      expect(rects).toContainEqual(["2px", "24px", "80px", "22px"]);
      expect(rects).toContainEqual(["82px", "24px", "60px", "22px"]);
      // 被冻结列遮挡的非冻结块不再画左侧内部边
      const clippedRight = block("82px", "2px");
      expect(hasEdge(clippedRight, "left")).toBe(false);
      expect(fillsOf(clippedRight).map(f => [f.style.left, f.style.top, f.style.width, f.style.height])).toEqual([
        ["0px", "0px", "60px", "22px"]
      ]);

      copyViaMenu(grid, point(1, 1));
      expect(clip.writeText).toHaveBeenLastCalledWith("A1\tB1\r\nA2\tB2");
    } finally {
      renderer.destroy?.();
      container.remove();
      clip.restore();
    }
  });

  it("复制写入多格式剪贴板（text/plain、text/html、image/png）", async () => {
    const clip = stubMultiClipboard();
    const fakeCtx = new Proxy({} as Record<string, unknown>, {
      get: (_target, key) => {
        const k = String(key);
        if (k === "createLinearGradient" || k === "createRadialGradient") {
          return () => ({ addColorStop: () => undefined });
        }
        return () => undefined;
      },
      set: () => true
    });
    HTMLCanvasElement.prototype.getContext = (() => fakeCtx) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    const originalToBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (cb: BlobCallback): void {
      cb(new Blob(["png"], { type: "image/png" }));
    } as typeof HTMLCanvasElement.prototype.toBlob;
    const { container, grid, renderer } = mount(makeDoc());
    try {
      grid.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, ...point(0, 0) }));
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      copyViaMenu(grid, point(0, 0));
      expect(clip.write).toHaveBeenCalledTimes(1);
      expect(clip.items).toHaveLength(1);
      const data = clip.items[0];
      expect(Object.keys(data).sort()).toEqual(["image/png", "text/html", "text/plain"]);
      const plain = data["text/plain"] as Blob;
      expect(plain.type).toBe("text/plain");
      expect(await plain.text()).toBe("标题");
      const html = data["text/html"] as Blob;
      expect(html.type).toBe("text/html");
      const htmlText = await html.text();
      expect(htmlText).toContain("<table");
      expect(htmlText).toContain("标题");
      const png = await (data["image/png"] as Promise<Blob>);
      expect(png.type).toBe("image/png");
      expect(clip.writeText).not.toHaveBeenCalled();
    } finally {
      renderer.destroy?.();
      container.remove();
      clip.restore();
      HTMLCanvasElement.prototype.toBlob = originalToBlob;
    }
  });

  it("HTML 剪贴板内容生成合并跨行跨列、转义特殊字符、换行转 <br> 并跳过隐藏列", async () => {
    const clip = stubMultiClipboard();
    const merged = mount(makeDoc());
    try {
      // 选择合并区域 A2:B3（点击从格 B3 扩展到整块）
      merged.grid.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, ...point(1, 2) }));
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      copyViaMenu(merged.grid, point(1, 2));
      expect(clip.write).toHaveBeenCalledTimes(1);
      const mergedData = clip.items[0];
      // 无 canvas 2d 时不写 image/png
      expect(Object.keys(mergedData).sort()).toEqual(["text/html", "text/plain"]);
      const mergedHtml = await (mergedData["text/html"] as Blob).text();
      expect(mergedHtml).toContain('colspan="2"');
      expect(mergedHtml).toContain('rowspan="2"');
      expect(mergedHtml).toContain("合并内容");
    } finally {
      merged.renderer.destroy?.();
      merged.container.remove();
    }

    const doc: WorkbookDoc = {
      format: "xlsx",
      styles: [{}],
      sheets: [
        {
          name: "转义",
          rows: {
            0: {
              0: { v: 'he said "hi"', type: "s" },
              1: { v: "hidden", type: "s" },
              2: { v: "a\tb\nc", type: "s" },
              3: { v: "", type: "s" }
            }
          },
          hiddenCols: [1],
          defaultColWidthPx: 80,
          defaultRowHeightPx: 22,
          maxRow: 0,
          maxCol: 3
        }
      ]
    };
    const escaped = mount(doc);
    try {
      escaped.grid.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, ...point(0, 0) }));
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      escaped.grid.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, button: 0, shiftKey: true, clientX: 46 + 160 + 10, clientY: 27 })
      );
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      copyViaMenu(escaped.grid, point(0, 0));
      expect(clip.write).toHaveBeenCalledTimes(2);
      const data = clip.items[1];
      const htmlText = await (data["text/html"] as Blob).text();
      expect(htmlText).toContain("he said &quot;hi&quot;");
      expect(htmlText).toContain("a\tb<br>c");
      expect(htmlText).not.toContain("hidden");
      expect((data["text/plain"] as Blob).size).toBeGreaterThan(0);
    } finally {
      escaped.renderer.destroy?.();
      escaped.container.remove();
      clip.restore();
    }
  });

  it("列标/行号边界拖拽调整列宽与行高，悬停光标反馈，Esc 取消恢复原尺寸", () => {
    const { container, grid, renderer } = mount(makeGridDoc());
    const header = (kind: "col" | "row", index: number): HTMLDivElement =>
      container.querySelector(`[data-openloom-fileviewer-header-${kind}="${index}"]`) as HTMLDivElement;
    try {
      // 悬停边界显示调整光标；悬停表头可点击区域显示方向箭头；其他区域恢复默认
      grid.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 126, clientY: 10 }));
      expect(grid.style.cursor).toBe("col-resize");
      grid.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 10, clientY: 44 }));
      expect(grid.style.cursor).toBe("row-resize");
      grid.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 70, clientY: 10 }));
      const colArrow = grid.style.cursor;
      expect(colArrow).toContain("data:image/svg+xml;base64,");
      expect(colArrow).toContain("8 14");
      grid.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 10, clientY: 55 }));
      const rowArrow = grid.style.cursor;
      expect(rowArrow).toContain("data:image/svg+xml;base64,");
      expect(rowArrow).toContain("14 8");
      expect(rowArrow).not.toBe(colArrow);
      grid.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 56, clientY: 27 }));
      expect(grid.style.cursor).toBe("");
      grid.dispatchEvent(new MouseEvent("mouseleave"));
      expect(grid.style.cursor).toBe("");

      // 拖拽列 A 右边界 +40px：列宽 80 → 120，后续列右移
      grid.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 126, clientY: 10 }));
      const guide = container.querySelector('[data-openloom-fileviewer-resize-guide="1"]') as HTMLDivElement;
      expect(guide).toBeTruthy();
      expect(guide.style.display).toBe("block");
      expect(grid.style.cursor).toBe("col-resize");
      document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 166, clientY: 10 }));
      expect(header("col", 0).style.width).toBe("120px");
      expect(header("col", 1).style.left).toBe("120px");
      expect(guide.style.left).toBe("165px");
      const cellA = Array.from(container.querySelectorAll("div")).find(d => d.textContent === "a") as HTMLDivElement;
      expect(cellA.style.width).toBe("120px");
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      expect(grid.style.cursor).toBe("");
      expect(guide.style.display).toBe("none");

      // 再次拖动列 A 到 150，Esc 取消恢复为上一次提交的 120
      grid.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 166, clientY: 10 }));
      document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 196, clientY: 10 }));
      expect(header("col", 0).style.width).toBe("150px");
      grid.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(header("col", 0).style.width).toBe("120px");
      expect(guide.style.display).toBe("none");
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));

      // 拖拽行 1 下边界 +18px：行高 22 → 40，后续行下移
      grid.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 10, clientY: 44 }));
      document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 10, clientY: 62 }));
      expect(header("row", 0).style.height).toBe("40px");
      expect(header("row", 1).style.top).toBe("40px");
      expect(guide.style.top).toBe("61px");
      const cellA2 = Array.from(container.querySelectorAll("div")).find(d => d.textContent === "a") as HTMLDivElement;
      expect(cellA2.style.height).toBe("40px");
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      expect(grid.style.cursor).toBe("");
      expect(guide.style.display).toBe("none");
    } finally {
      renderer.destroy?.();
      container.remove();
    }
  });

  it("表头点选/拖动/Shift 选择整行整列，右键设置列宽/行高并应用到所选范围", () => {
    const { container, grid, renderer } = mount(makeGridDoc());
    const header = (kind: "col" | "row", index: number): HTMLDivElement =>
      container.querySelector(`[data-openloom-fileviewer-header-${kind}="${index}"]`) as HTMLDivElement;
    const headerSelection = (kind: "col" | "row"): HTMLDivElement[] =>
      Array.from(container.querySelectorAll(`[data-openloom-fileviewer-header-selection="${kind}"]`)) as HTMLDivElement[];
    const fillCovers = (box: ParentNode, x: number, y: number): boolean =>
      fillsOf(box).some(f => {
        const l = parseFloat(f.style.left) || 0;
        const t = parseFloat(f.style.top) || 0;
        const w = parseFloat(f.style.width) || 0;
        const h = parseFloat(f.style.height) || 0;
        return x > l && x < l + w && y > t && y < t + h;
      });
    const click = (clientX: number, clientY: number, shiftKey = false): void => {
      grid.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, shiftKey, clientX, clientY }));
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    };
    try {
      // 先选单元格 A1，再点列标 A：单元格选区清除并高亮整列 A
      click(56, 27);
      expect(boxes(container)).toHaveLength(1);
      click(70, 10);
      expect(boxes(container)).toHaveLength(0);
      let colOverlay = headerSelection("col");
      expect(colOverlay).toHaveLength(1);
      expect([colOverlay[0].style.left, colOverlay[0].style.top, colOverlay[0].style.width]).toEqual([
        "2px",
        "2px",
        "80px"
      ]);
      // 整列选中与多选单元格一致：四边粗框 + 首格（活动格 A1）不画底色，其余行有底色
      for (const side of ["top", "right", "bottom", "left"] as const) {
        expect(edge(colOverlay[0], side)).toBeTruthy();
      }
      expect(fillCovers(colOverlay[0], 40, 11)).toBe(false);
      expect(fillCovers(colOverlay[0], 40, 33)).toBe(true);
      expect(header("col", 0).style.fontWeight).toBe("600");
      expect(header("col", 1).style.fontWeight).toBe("400");
      expect(header("row", 0).style.fontWeight).toBe("400");

      // Shift+点击列标 B：扩展为 A:B
      click(150, 10, true);
      colOverlay = headerSelection("col");
      expect(colOverlay).toHaveLength(1);
      expect(colOverlay[0].style.width).toBe("160px");
      // 活动格 A1 保持无底色，B1 与 A2 落入选区底色
      expect(fillCovers(colOverlay[0], 40, 11)).toBe(false);
      expect(fillCovers(colOverlay[0], 120, 11)).toBe(true);
      expect(fillCovers(colOverlay[0], 40, 33)).toBe(true);
      expect(header("col", 1).style.fontWeight).toBe("600");
      expect(header("col", 2).style.fontWeight).toBe("400");

      // 右键列标弹出「设置列宽…」，Esc 关闭菜单保留选区
      grid.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 70, clientY: 10 })
      );
      let item = document.querySelector('[data-openloom-fileviewer-menu-size="col"]') as HTMLDivElement;
      expect(item).toBeTruthy();
      expect(item.textContent).toBe("设置列宽…");
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(document.querySelector("[data-openloom-fileviewer-menu]")).toBeNull();
      expect(headerSelection("col")).toHaveLength(1);

      // 右键选中列范围内的单元格 A2 同样弹出设置列宽；确定后 A/B 均设为 120px
      grid.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 56, clientY: 49 })
      );
      item = document.querySelector('[data-openloom-fileviewer-menu-size="col"]') as HTMLDivElement;
      expect(item).toBeTruthy();
      item.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(document.querySelector('[data-openloom-fileviewer-size-dialog="col"]')).toBeTruthy();
      const input = document.querySelector('[data-openloom-fileviewer-size-input="1"]') as HTMLInputElement;
      expect(input.value).toBe("80");
      input.value = "120";
      (
        document.querySelector('[data-openloom-fileviewer-size-ok="1"]') as HTMLButtonElement
      ).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(document.querySelector('[data-openloom-fileviewer-size-overlay="1"]')).toBeNull();
      expect(header("col", 0).style.width).toBe("120px");
      expect(header("col", 1).style.width).toBe("120px");
      expect(header("col", 2).style.left).toBe("240px");
      expect(headerSelection("col")[0].style.width).toBe("240px");
      expect(header("col", 0).style.fontWeight).toBe("600");

      // 拖动列标 C → D：选中列 C:D（索引 2,3）
      grid.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 326, clientY: 10 }));
      document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 406, clientY: 10 }));
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      colOverlay = headerSelection("col");
      expect(colOverlay).toHaveLength(1);
      expect([colOverlay[0].style.left, colOverlay[0].style.width]).toEqual(["242px", "160px"]);
      expect(header("col", 2).style.fontWeight).toBe("600");
      expect(header("col", 3).style.fontWeight).toBe("600");
      expect(header("col", 0).style.fontWeight).toBe("400");
      expect(boxes(container)).toHaveLength(0);

      // 拖动行号 2 → 3：选中行 2:3（索引 1,2），清空列选区高亮
      grid.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 10, clientY: 55 }));
      document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 10, clientY: 77 }));
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      expect(headerSelection("col")).toHaveLength(0);
      const rowOverlay = headerSelection("row");
      expect(rowOverlay).toHaveLength(1);
      expect([
        rowOverlay[0].style.left,
        rowOverlay[0].style.top,
        rowOverlay[0].style.width,
        rowOverlay[0].style.height
      ]).toEqual(["2px", "24px", "880px", "44px"]);
      // 整行选中：四边粗框 + 首格（活动格 A2）不画底色，B2 与 A3 有底色
      for (const side of ["top", "right", "bottom", "left"] as const) {
        expect(edge(rowOverlay[0], side)).toBeTruthy();
      }
      // 此时列 A/B 已被设为 120px：首格 A2（0..120）无底色，B2 与 A3 有底色
      expect(fillCovers(rowOverlay[0], 60, 11)).toBe(false);
      expect(fillCovers(rowOverlay[0], 180, 11)).toBe(true);
      expect(fillCovers(rowOverlay[0], 60, 33)).toBe(true);
      expect(header("row", 1).style.fontWeight).toBe("600");
      expect(header("row", 2).style.fontWeight).toBe("600");
      expect(header("row", 3).style.fontWeight).toBe("400");
      expect(header("col", 2).style.fontWeight).toBe("400");

      // 右键行号 2 弹出「设置行高…」；设为 36px 后两行均为 36，第 4 行下移
      grid.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 10, clientY: 55 })
      );
      item = document.querySelector('[data-openloom-fileviewer-menu-size="row"]') as HTMLDivElement;
      expect(item).toBeTruthy();
      expect(item.textContent).toBe("设置行高…");
      item.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(document.querySelector('[data-openloom-fileviewer-size-dialog="row"]')).toBeTruthy();
      const rowInput = document.querySelector('[data-openloom-fileviewer-size-input="1"]') as HTMLInputElement;
      expect(rowInput.value).toBe("22");
      rowInput.value = "36";
      (
        document.querySelector('[data-openloom-fileviewer-size-ok="1"]') as HTMLButtonElement
      ).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(header("row", 0).style.height).toBe("22px");
      expect(header("row", 1).style.height).toBe("36px");
      expect(header("row", 2).style.height).toBe("36px");
      expect(header("row", 3).style.top).toBe("94px");
      const rowOverlay2 = headerSelection("row");
      expect(rowOverlay2).toHaveLength(1);
      expect([rowOverlay2[0].style.top, rowOverlay2[0].style.height]).toEqual(["24px", "72px"]);

      // 点击单元格：清空表头选区并恢复单元格单选，表头样式复原
      click(56, 27);
      expect(headerSelection("row")).toHaveLength(0);
      expect(boxes(container)).toHaveLength(1);
      expect(header("row", 1).style.fontWeight).toBe("400");
      expect(header("col", 2).style.fontWeight).toBe("400");
    } finally {
      renderer.destroy?.();
      container.remove();
    }
  });
});
