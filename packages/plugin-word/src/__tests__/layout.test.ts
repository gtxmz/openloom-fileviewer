import { describe, expect, it } from "vitest";
import { ptToPx } from "@open-loom.com/fileviewer-core";
import {
  layoutDocument,
  type LayoutImageItem,
  type LayoutLineItem,
  type LayoutRectItem,
  type LayoutTextBoxItem,
  type LayoutTextItem,
  type PageLayout
} from "../layout";
import type { DocBlock, DocDocument, DocParagraph, DocSection, DocTable, DocTableCell, DocTextBox } from "../model";

const SIZE = 10.5;
const LINE_H = ptToPx(SIZE) * 1.3; // 14 * 1.3 = 18.2

function run(text: string) {
  return { text, sizePt: SIZE, color: "#000000" };
}

function P(over: Partial<DocParagraph> = {}): DocParagraph {
  return { kind: "paragraph", runs: [run("文字")], ...over };
}

function cellOf(text: string, over: Partial<DocTableCell> = {}): DocTableCell {
  return {
    colSpan: 1,
    rowSpan: 1,
    widthPx: 100,
    blocks: [{ kind: "paragraph", runs: [run(text)] }],
    ...over
  };
}

function makeDoc(blocks: DocBlock[], over: Partial<DocDocument> = {}): DocDocument {
  return {
    format: "docx",
    pageWidthPx: 400,
    pageHeightPx: 300,
    marginTopPx: 40,
    marginBottomPx: 40,
    marginLeftPx: 40,
    marginRightPx: 40,
    blocks,
    assets: {},
    ...over
  };
}

function textItems(page: PageLayout): LayoutTextItem[] {
  return page.items.filter((it): it is LayoutTextItem => it.kind === "text");
}
function rectItems(page: PageLayout): LayoutRectItem[] {
  return page.items.filter((it): it is LayoutRectItem => it.kind === "rect");
}
function imageItems(page: PageLayout): LayoutImageItem[] {
  return page.items.filter((it): it is LayoutImageItem => it.kind === "image");
}

describe("layoutDocument：基础流式排版", () => {
  it("空文档产生 1 个空页", () => {
    const res = layoutDocument(makeDoc([]));
    expect(res.pages).toHaveLength(1);
    expect(res.pages[0].items).toHaveLength(0);
    expect(res.pageWidthPx).toBe(400);
    expect(res.pageHeightPx).toBe(300);
  });

  it("单段落：从版心左上角开始，行高 = 字号px * 1.3", () => {
    const res = layoutDocument(makeDoc([P()]));
    const items = textItems(res.pages[0]);
    expect(items).toHaveLength(1);
    expect(items[0].x).toBeCloseTo(40, 1);
    expect(items[0].y).toBeCloseTo(40, 1);
    expect(items[0].h).toBeCloseTo(LINE_H, 1);
    expect(items[0].sizePx).toBeCloseTo(14, 1);
    expect(items[0].text).toBe("文字");
  });

  it("每页记录正文区上下边界（隐藏页间空白的裁剪范围）", () => {
    const res = layoutDocument(makeDoc([P()], { marginTopPx: 30, marginBottomPx: 50 }));
    expect(res.pages[0].contentTopPx).toBe(30);
    expect(res.pages[0].contentBottomPx).toBe(250);
  });

  it("超宽文本折行，行数正确", () => {
    const text = "字".repeat(60); // 每字 14px → 320px 宽约 22 字/行
    const res = layoutDocument(makeDoc([P({ runs: [run(text)] })]));
    const items = textItems(res.pages[0]);
    expect(items.length).toBeGreaterThanOrEqual(3);
    expect(items.map(it => it.text).join("")).toBe(text);
    for (const it of items) expect(it.x).toBeCloseTo(40, 1);
  });

  it("居中 / 右对齐偏移", () => {
    const center = layoutDocument(makeDoc([P({ align: "center", runs: [run("标题")] })]));
    const cx = textItems(center.pages[0])[0].x;
    expect(cx).toBeGreaterThan(40);
    const right = layoutDocument(makeDoc([P({ align: "right", runs: [run("标题")] })]));
    const rItem = textItems(right.pages[0])[0];
    expect(rItem.x + rItem.w).toBeCloseTo(40 + 320, 0);
  });

  it("显式分页块开启新页", () => {
    const res = layoutDocument(
      makeDoc([P(), { kind: "pageBreak" }, P({ runs: [run("第二页")] })])
    );
    expect(res.pages).toHaveLength(2);
    const second = textItems(res.pages[1]).find(it => it.text === "第二页");
    expect(second).toBeDefined();
    expect(second!.y).toBeCloseTo(40, 1);
  });

  it("pageBreakBefore 另起一页", () => {
    const res = layoutDocument(makeDoc([P(), P({ pageBreakBefore: true, runs: [run("新页")] })]));
    expect(res.pages).toHaveLength(2);
    expect(textItems(res.pages[1]).some(it => it.text === "新页")).toBe(true);
  });

  it("内容溢出自动分页", () => {
    const blocks: DocBlock[] = [];
    for (let i = 0; i < 20; i++) blocks.push(P({ runs: [run(`第${i}段`)] }));
    const res = layoutDocument(makeDoc(blocks));
    expect(res.pages).toHaveLength(2);
    // 每页 12 行（12 * 18.2 = 218.4 ≤ 220）；中英/数字混排处会拆成多个片段，按行统计
    const lineCount = (items: LayoutTextItem[]): number => new Set(items.map(it => Math.round(it.y))).size;
    const p0 = textItems(res.pages[0]);
    const p1 = textItems(res.pages[1]);
    expect(lineCount(p0)).toBe(12);
    expect(lineCount(p1)).toBe(8);
    expect(p1[0].y).toBeCloseTo(40, 1);
  });

  it("段内 \\f 分页符另起一页", () => {
    const res = layoutDocument(
      makeDoc([P({ runs: [run("前半"), run("\f"), run("后半")] })])
    );
    expect(res.pages).toHaveLength(2);
    expect(textItems(res.pages[0]).map(it => it.text).join("")).toContain("前半");
    expect(textItems(res.pages[1]).map(it => it.text).join("")).toContain("后半");
  });

  it("列表符号绘制在正文左侧", () => {
    const res = layoutDocument(
      makeDoc([
        P({
          list: { char: "•", level: 0 },
          marginLeftPx: 28,
          firstLinePx: -24,
          runs: [run("列表项")]
        })
      ])
    );
    const items = textItems(res.pages[0]);
    const bullet = items.find(it => it.text === "•");
    const body = items.find(it => it.text === "列表项");
    expect(bullet).toBeDefined();
    expect(body).toBeDefined();
    expect(bullet!.x).toBeLessThan(body!.x);
    expect(body!.x).toBeCloseTo(40 + 28, 0);
  });

  it("悬挂编号起点越出正文左边界但未占用边界右侧时，首行文本与续行在续行左边界对齐", () => {
    const res = layoutDocument(
      makeDoc([
        P({
          list: { char: "•", level: 0 },
          marginLeftPx: 0,
          firstLinePx: -24,
          runs: [run("字".repeat(40))]
        })
      ])
    );
    const items = textItems(res.pages[0]);
    const bullet = items.find(it => it.text === "•");
    const lines = items.filter(it => it.text !== "•");
    expect(bullet).toBeDefined();
    expect(bullet!.x).toBeCloseTo(40 - 24, 1);
    expect(lines.length).toBeGreaterThanOrEqual(2);
    // 首行与续行同起于续行左边界（marginLeft=0），不跳到 48px 默认制表位
    for (const line of lines) expect(line.x).toBeCloseTo(40, 1);
  });

  it("悬挂编号越出正文左边界时跟随制表位落默认制表位（48px）", () => {
    const res = layoutDocument(
      makeDoc([
        P({
          list: { char: "1.", level: 0 },
          marginLeftPx: 15.87,
          firstLinePx: -23.8,
          runs: [run("项目范围")]
        })
      ])
    );
    const items = textItems(res.pages[0]);
    const bullet = items.find(it => it.text === "1.");
    const body = items.find(it => it.text === "项目范围");
    expect(bullet).toBeDefined();
    expect(body).toBeDefined();
    // 编号悬挂出正文左边界（左缘 = 40 + 15.87 - 23.8），文本落到下一默认制表位 48px
    expect(bullet!.x).toBeCloseTo(40 + 15.87 - 23.8, 1);
    expect(body!.x).toBeCloseTo(40 + 48, 1);
  });

  it("段落底边框左端随负首行缩进伸入左边距，细线取 1px", () => {
    const res = layoutDocument(
      makeDoc([
        P({
          runs: [run("悬挂边框")],
          marginLeftPx: 15,
          firstLinePx: -23,
          borderBottom: { color: "#ff0000", widthPx: 1.5 }
        })
      ])
    );
    const border = rectItems(res.pages[0]).find(r => r.fill === "#ff0000");
    expect(border).toBeDefined();
    expect(border!.x).toBeCloseTo(40 + 15 - 23, 1);
    expect(border!.w).toBeCloseTo(320 + (23 - 15), 1);
    expect(border!.h).toBe(1);
  });

  it("底纹与段落下边框", () => {
    const res = layoutDocument(
      makeDoc([
        P({
          runs: [run("带底纹与边框")],
          shading: "#ffeeaa",
          borderBottom: { color: "#ff0000", widthPx: 2 }
        })
      ])
    );
    const page = res.pages[0];
    const bg = page.bg.find(r => r.fill === "#ffeeaa");
    expect(bg).toBeDefined();
    expect(bg!.h).toBeCloseTo(LINE_H, 1);
    const border = rectItems(page).find(r => r.fill === "#ff0000");
    expect(border).toBeDefined();
    // 1.5pt 细线按 Word 屏显取 1px
    expect(border!.h).toBe(1);
    expect(border!.y).toBeCloseTo(40 + LINE_H - 1, 1);
  });

  it("内联图片生成 image item", () => {
    const res = layoutDocument(
      makeDoc([
        P({
          runs: [{ text: "", image: { asset: "img1", w: 100, h: 50 } }, run("图注")]
        })
      ])
    );
    const imgs = imageItems(res.pages[0]);
    expect(imgs).toHaveLength(1);
    expect(imgs[0].asset).toBe("img1");
    expect(imgs[0].w).toBe(100);
    expect(imgs[0].h).toBe(50);
    expect(imgs[0].x).toBeCloseTo(40, 1);
  });
});

describe("layoutDocument：页眉页脚", () => {
  it("每页叠加页眉与页脚", () => {
    const res = layoutDocument(
      makeDoc([P(), { kind: "pageBreak" }, P()], {
        header: { blocks: [P({ runs: [run("页眉文字")] })], distancePx: 20 },
        footer: { blocks: [P({ runs: [run("页脚文字")] })], distancePx: 25 }
      })
    );
    expect(res.pages).toHaveLength(2);
    for (const page of res.pages) {
      const h = textItems(page).find(it => it.text === "页眉文字");
      const f = textItems(page).find(it => it.text === "页脚文字");
      expect(h).toBeDefined();
      expect(f).toBeDefined();
      expect(h!.y).toBeCloseTo(20, 1);
      expect(h!.x).toBeCloseTo(40, 1);
      expect(f!.y).toBeCloseTo(300 - 25 - LINE_H, 1);
    }
  });
});

describe("layoutDocument：表格", () => {
  it("单元格文本位置、列宽归一化、填充与边框", () => {
    const table: DocTable = {
      kind: "table",
      colWidthsPx: [400, 400], // 超过版心 320 → 等比缩到 160/160
      cellMarginPx: 7.2,
      cellMarginTopPx: 7.2,
      cellMarginBottomPx: 7.2,
      borders: {
        top: { color: "#000000", widthPx: 1 },
        bottom: { color: "#000000", widthPx: 1 },
        insideH: { color: "#333333", widthPx: 1 },
        insideV: { color: "#444444", widthPx: 1 }
      },
      rows: [
        { heightPx: 30, cells: [cellOf("A1", { fill: "#eeeeff" }), cellOf("B1")] },
        { heightPx: 30, cells: [cellOf("A2"), cellOf("B2")] }
      ]
    };
    const res = layoutDocument(makeDoc([table]));
    const page = res.pages[0];
    const items = textItems(page);
    const a1 = items.find(it => it.text === "A1")!;
    const b1 = items.find(it => it.text === "B1")!;
    expect(a1.x).toBeCloseTo(40 + 7.2, 1);
    expect(a1.y).toBeCloseTo(40 + 7.2, 1);
    expect(b1.x).toBeCloseTo(40 + 160 + 7.2, 1);
    // 单元格填充
    const fill = page.bg.find(r => r.fill === "#eeeeff");
    expect(fill).toBeDefined();
    expect(fill!.x).toBeCloseTo(40, 1);
    expect(fill!.w).toBeCloseTo(160, 1);
    expect(fill!.h).toBeCloseTo(7.2 + LINE_H + 7.2, 1);
    // 边框：上/下/行间横线/竖线
    const rects = rectItems(page);
    expect(rects.some(r => r.fill === "#000000")).toBe(true);
    expect(rects.some(r => r.fill === "#333333")).toBe(true);
    expect(rects.some(r => r.fill === "#444444")).toBe(true);
  });

  it("固定布局表格居中可溢出左右版心，表前间距生效", () => {
    const table: DocTable = {
      kind: "table",
      colWidthsPx: [200, 200],
      align: "center",
      fixedLayout: true,
      cellMarginPx: 0,
      spaceBeforePx: 12,
      rows: [{ heightPx: 30, cells: [cellOf("A1"), cellOf("B1")] }]
    };
    const res = layoutDocument(makeDoc([P(), table]));
    const items = textItems(res.pages[0]);
    const a1 = items.find(it => it.text === "A1")!;
    const b1 = items.find(it => it.text === "B1")!;
    // 版心 320，表宽 400 → 居中偏移 -40（左边界 40 - 40 = 0）；表前间距 12
    expect(a1.x).toBeCloseTo(0, 1);
    expect(b1.x).toBeCloseTo(200, 1);
    expect(a1.y).toBeCloseTo(40 + LINE_H + 12, 1);
  });

  it("自动布局表格显式宽度超出版心时保留原宽并居中溢出（Word 行为）", () => {
    const table: DocTable = {
      kind: "table",
      colWidthsPx: [100, 300],
      widthPx: 400,
      align: "center",
      cellMarginPx: 0,
      rows: [{ heightPx: 30, cells: [cellOf("A1"), cellOf("B1")] }]
    };
    const res = layoutDocument(makeDoc([table]));
    const items = textItems(res.pages[0]);
    const a1 = items.find(it => it.text === "A1")!;
    const b1 = items.find(it => it.text === "B1")!;
    // 版心 320，显式表宽 400 → 不缩放，居中偏移 -40（左边界 40 - 40 = 0）
    expect(a1.x).toBeCloseTo(0, 1);
    expect(b1.x).toBeCloseTo(100, 1);
  });

  it("合并单元格：covered 跳过，colSpan 覆盖多列", () => {
    const table: DocTable = {
      kind: "table",
      colWidthsPx: [100, 100, 100],
      rows: [
        {
          cells: [
            cellOf("合并表头", { colSpan: 3 }),
            cellOf("不应出现", { covered: true, blocks: [P({ runs: [run("不应出现")] })] })
          ]
        }
      ]
    };
    // 注意：真实解析结果中 covered 占位紧跟在合并单元格后；这里额外放一个 covered 验证其被跳过
    const res = layoutDocument(makeDoc([table]));
    const texts = textItems(res.pages[0]).map(it => it.text);
    expect(texts).toContain("合并表头");
    expect(texts).not.toContain("不应出现");
  });

  it("多行表格整行分页，行不跨页拆分", () => {
    const rows: DocTable["rows"] = [];
    for (let i = 0; i < 10; i++) {
      rows.push({ heightPx: 40, cells: [cellOf(`A${i}`), cellOf(`B${i}`)] });
    }
    const table: DocTable = { kind: "table", colWidthsPx: [160, 160], rows };
    const res = layoutDocument(makeDoc([P(), table]));
    expect(res.pages.length).toBe(2);
    const findRowPage = (text: string): number => {
      for (let pi = 0; pi < res.pages.length; pi++) {
        if (textItems(res.pages[pi]).some(it => it.text === text)) return pi;
      }
      return -1;
    };
    // 同一行的两个单元格同页
    for (let i = 0; i < 10; i++) {
      expect(findRowPage(`A${i}`)).toBe(findRowPage(`B${i}`));
      expect(findRowPage(`A${i}`)).toBeGreaterThanOrEqual(0);
    }
    // 存在跨页的行
    expect(findRowPage("A0")).toBe(0);
    expect(findRowPage("A9")).toBe(1);
  });

  it("跨行合并单元格跨页时按行拆段：起始行留在本页，续行另起一页且不重复内容", () => {
    const tall = (text: string, lineSpacingPt: number): DocParagraph =>
      P({ runs: [run(text)], lineSpacingPt });
    const table: DocTable = {
      kind: "table",
      colWidthsPx: [80, 160],
      cellMarginTopPx: 7.2,
      cellMarginBottomPx: 7.2,
      rows: [
        {
          cells: [
            cellOf("横跨", { rowSpan: 2, vAlign: "center", fill: "#ffeedd" }),
            cellOf("R0", { blocks: [tall("R0", 90)] })
          ]
        },
        {
          cells: [
            cellOf("", { covered: true, blocks: [] }),
            cellOf("R1", { blocks: [tall("R1", 60)] })
          ]
        }
      ]
    };
    const res = layoutDocument(makeDoc([table]));
    // 版心高 220：首行 90pt=120px + 上下边距 14.4 = 134.4，续行 60pt=80px + 14.4 = 94.4，合计 228.8 放不下
    expect(res.pages).toHaveLength(2);
    const p0 = textItems(res.pages[0]);
    const p1 = textItems(res.pages[1]);
    expect(p0.some(it => it.text === "横跨")).toBe(true);
    expect(p0.some(it => it.text === "R0")).toBe(true);
    expect(p0.some(it => it.text === "R1")).toBe(false);
    expect(p1.some(it => it.text === "R1")).toBe(true);
    expect(p1.some(it => it.text === "横跨")).toBe(false);
    // 第 1 页合并段按首段高度（134.4）垂直居中
    const label = p0.find(it => it.text === "横跨")!;
    expect(label.y).toBeCloseTo(40 + 7.2 + (120 - LINE_H) / 2, 1);
    // 底纹按段落在两页
    const fill0 = res.pages[0].bg.find(r => r.fill === "#ffeedd")!;
    const fill1 = res.pages[1].bg.find(r => r.fill === "#ffeedd")!;
    expect(fill0.h).toBeCloseTo(134.4, 1);
    expect(fill0.y).toBeCloseTo(40, 1);
    expect(fill1.h).toBeCloseTo(94.4, 1);
    expect(fill1.y).toBeCloseTo(40, 1);
  });
});

const A4: DocSection = {
  pageWidthPx: 400,
  pageHeightPx: 300,
  marginTopPx: 40,
  marginBottomPx: 40,
  marginLeftPx: 40,
  marginRightPx: 40
};

describe("layoutDocument：多节", () => {
  it("节尺寸切换、nextPage 换页、continuous 不换页", () => {
    const secB: DocSection = { ...A4, pageWidthPx: 500, pageHeightPx: 320 };
    const secC: DocSection = { ...A4, type: "continuous" };
    const res = layoutDocument(
      makeDoc(
        [
          P({ runs: [run("第一节")] }),
          P({ sectionIndex: 1, runs: [run("第二节")] }),
          P({ sectionIndex: 2, runs: [run("第三节")] })
        ],
        { sections: [A4, secB, secC] }
      )
    );
    expect(res.pages).toHaveLength(2);
    expect(res.pages[0].widthPx).toBe(400);
    expect(res.pages[1].widthPx).toBe(500);
    expect(res.pages[1].heightPx).toBe(320);
    const s2 = textItems(res.pages[1]).find(it => it.text === "第二节")!;
    const s3 = textItems(res.pages[1]).find(it => it.text === "第三节")!;
    expect(s2).toBeDefined();
    expect(s3).toBeDefined();
    expect(s2.y).toBeCloseTo(40, 1);
    expect(s3.y).toBeCloseTo(40 + LINE_H, 1); // continuous 紧跟在同一页
    expect(s3.x).toBeCloseTo(40, 1);
  });

  it("evenPage 奇偶不符时补空白页（oddPage 不补）", () => {
    const secEven: DocSection = { ...A4, type: "evenPage" };
    const evenBlocks: DocBlock[] = [
      P({ runs: [run("A页")] }),
      { kind: "pageBreak" },
      P({ runs: [run("B页")] }),
      P({ sectionIndex: 1, runs: [run("偶数节")] })
    ];
    const even = layoutDocument(makeDoc(evenBlocks, { sections: [A4, secEven] }));
    expect(even.pages).toHaveLength(4);
    expect(textItems(even.pages[2])).toHaveLength(0); // 补充的空白页
    const evenText = textItems(even.pages[3]).find(it => it.text === "偶数节");
    expect(evenText).toBeDefined();
    expect(evenText!.y).toBeCloseTo(40, 1);

    const secOdd: DocSection = { ...A4, type: "oddPage" };
    const oddBlocks: DocBlock[] = [
      P({ runs: [run("A页")] }),
      { kind: "pageBreak" },
      P({ runs: [run("B页")] }),
      P({ sectionIndex: 1, runs: [run("奇数节")] })
    ];
    const odd = layoutDocument(makeDoc(oddBlocks, { sections: [A4, secOdd] }));
    expect(odd.pages).toHaveLength(3);
    expect(textItems(odd.pages[2]).some(it => it.text === "奇数节")).toBe(true);
  });
});

describe("layoutDocument：分栏", () => {
  const colSec: DocSection = { ...A4, columns: { num: 2, spacePx: 20 } };
  // contentWidth = 320；两栏各 (320 - 20) / 2 = 150：col0 x=40、col1 x=210

  it("满栏自动换栏并按栏宽折行，超出版心再换页", () => {
    const res = layoutDocument(
      makeDoc([P({ runs: [run("字".repeat(300))] })], { sections: [colSec] })
    );
    expect(res.pages).toHaveLength(2);
    const p0 = textItems(res.pages[0]);
    // 栏宽 150 → 每行 10 字；栏高 220 → 每栏 12 行
    expect(p0).toHaveLength(24);
    expect(p0[0].x).toBeCloseTo(40, 1);
    expect(p0[0].y).toBeCloseTo(40, 1);
    expect(p0[11].x).toBeCloseTo(40, 1);
    expect(p0[12].x).toBeCloseTo(210, 1);
    expect(p0[12].y).toBeCloseTo(40, 1);
    expect(p0[11].text.length).toBe(10);
    const p1 = textItems(res.pages[1]);
    expect(p1).toHaveLength(6);
    expect(p1[0].x).toBeCloseTo(40, 1);
    expect(p1[0].y).toBeCloseTo(40, 1);
  });

  it("分栏分隔线 sep 绘制在栏间隙中点", () => {
    const res = layoutDocument(
      makeDoc([P({ runs: [run("左栏")] })], {
        sections: [{ ...A4, columns: { num: 2, spacePx: 20, sep: true } }]
      })
    );
    const sepLine = rectItems(res.pages[0]).find(r => r.w === 0.75);
    expect(sepLine).toBeDefined();
    expect(sepLine!.x).toBeCloseTo(210 - 10, 1);
    expect(sepLine!.y).toBeCloseTo(40, 1);
    expect(sepLine!.h).toBeCloseTo(260 - 40, 1);
  });

  it("分栏符 \\u000b 强制换栏；末栏分栏符换页", () => {
    const res = layoutDocument(
      makeDoc(
        [
          P({
            runs: [run("左栏文字"), run("\u000b"), run("右栏文字"), run("\u000b"), run("第二页文字")]
          })
        ],
        { sections: [colSec] }
      )
    );
    expect(res.pages).toHaveLength(2);
    const left = textItems(res.pages[0]).find(it => it.text === "左栏文字")!;
    const right = textItems(res.pages[0]).find(it => it.text === "右栏文字")!;
    expect(left.x).toBeCloseTo(40, 1);
    expect(left.y).toBeCloseTo(40, 1);
    expect(right.x).toBeCloseTo(210, 1);
    expect(right.y).toBeCloseTo(40, 1);
    const next = textItems(res.pages[1]).find(it => it.text === "第二页文字")!;
    expect(next.x).toBeCloseTo(40, 1);
    expect(next.y).toBeCloseTo(40, 1);
  });
});

describe("layoutDocument：浮动与绕排", () => {
  it("方块绕排：首行从浮动图右侧开始，图下方的行回到版心左侧", () => {
    const floatImg = {
      text: "",
      image: {
        asset: "img1",
        w: 120,
        h: 60,
        float: { xPx: 0, yPx: 0, relativeH: "margin" as const, relativeV: "paragraph" as const, wrap: "square" as const, wrapRightPx: 10 }
      }
    };
    const res = layoutDocument(makeDoc([P({ runs: [floatImg, run("字".repeat(80))] })]));
    const page = res.pages[0];
    const imgs = imageItems(page);
    expect(imgs).toHaveLength(1);
    expect(imgs[0].x).toBeCloseTo(40, 1);
    expect(imgs[0].y).toBeCloseTo(40, 1);
    expect(imgs[0].w).toBe(120);
    expect(imgs[0].z).toBe(2);

    const lines = textItems(page);
    const firstLine = lines.find(it => Math.abs(it.y - 40) < 0.5)!;
    expect(firstLine).toBeDefined();
    expect(firstLine.x).toBeCloseTo(40 + 120 + 10, 1); // 避让图及右侧间距
    expect(firstLine.text.length).toBe(13); // 可用 190px → 13 字 * 14 = 182
    const below = lines.filter(it => it.y > 105);
    expect(below.length).toBeGreaterThan(0);
    expect(below[0].x).toBeCloseTo(40, 1);
    // 文本总和完整（无丢字）
    expect(lines.map(it => it.text).join("")).toBe("字".repeat(80));
  });

  it("衬于文字下方（behindDoc）：无 z-index 并排在最前", () => {
    const behind = {
      text: "",
      image: {
        asset: "img2",
        w: 60,
        h: 30,
        float: { xPx: 10, yPx: 5, wrap: "none" as const, behindDoc: true }
      }
    };
    const res = layoutDocument(makeDoc([P({ runs: [run("文字在浮动之上"), behind] })]));
    const page = res.pages[0];
    expect(page.items[0].kind).toBe("image");
    const img = page.items[0] as LayoutImageItem;
    expect(img.x).toBeCloseTo(50, 1);
    expect(img.y).toBeCloseTo(45, 1);
    expect(img.z).toBeUndefined();
    expect(textItems(page).some(it => it.text === "文字在浮动之上")).toBe(true);
  });
});

describe("layoutDocument：文本框", () => {
  it("行内文本框生成嵌套 item（盒位置、填充/边框、内边距与垂直居中）", () => {
    const tb: DocTextBox = {
      w: 200,
      h: 80,
      blocks: [P({ runs: [run("框内文字")] })],
      fill: "#fff2cc",
      line: { color: "#ff0000", widthPx: 1.5 },
      vAlign: "center",
      paddingPx: [4, 8, 4, 8]
    };
    const res = layoutDocument(
      makeDoc([P({ runs: [{ text: "", textbox: tb }, run("后续")] })])
    );
    const page = res.pages[0];
    const box = page.items.find(it => it.kind === "textbox") as LayoutTextBoxItem | undefined;
    expect(box).toBeDefined();
    expect(box!.x).toBeCloseTo(40, 1);
    expect(box!.y).toBeCloseTo(40, 1);
    expect(box!.w).toBe(200);
    expect(box!.h).toBe(80);
    expect(box!.fill).toBe("#fff2cc");
    expect(box!.line?.color).toBe("#ff0000");
    expect(box!.line?.widthPx).toBe(1.5);
    const inner = box!.items.filter((it): it is LayoutTextItem => it.kind === "text");
    expect(inner).toHaveLength(1);
    expect(inner[0].text).toBe("框内文字");
    expect(inner[0].x).toBeCloseTo(8, 1);
    // innerH = 80 - 4 - 4 = 72；内容高 18.2 → top = 4 + (72 - 18.2) / 2 ≈ 30.9
    expect(inner[0].y).toBeCloseTo(4 + (72 - LINE_H) / 2, 1);
    // 框内文字不重复出现在页面顶层；后续文字紧随文本框之后
    const topTexts = textItems(page);
    expect(topTexts.some(it => it.text === "框内文字")).toBe(false);
    const after = topTexts.find(it => it.text === "后续")!;
    expect(after.x).toBeCloseTo(40 + 200, 1);
  });
});

describe("layoutDocument：脚注区", () => {
  it("按页收集引用并排到页底，含分隔线与编号前缀", () => {
    const res = layoutDocument(
      makeDoc(
        [
          P({
            runs: [
              run("第一页正文"),
              { text: "1", sizePt: 7, color: "#000000", baseline: "super", note: { kind: "footnote", id: "1" } }
            ]
          }),
          { kind: "pageBreak" },
          P({
            runs: [
              run("第二页正文"),
              { text: "2", sizePt: 7, color: "#000000", baseline: "super", note: { kind: "footnote", id: "2" } }
            ]
          })
        ],
        {
          footnotes: {
            "1": { blocks: [P({ runs: [run("脚注一内容")] })] },
            "2": { blocks: [P({ runs: [run("脚注二内容")] })] }
          }
        }
      )
    );
    expect(res.pages).toHaveLength(2);
    for (const [pi, needle, other] of [
      [0, "脚注一内容", "脚注二内容"],
      [1, "脚注二内容", "脚注一内容"]
    ] as const) {
      const page = res.pages[pi];
      const texts = textItems(page);
      const noteItem = texts.find(it => it.text.includes(needle));
      expect(noteItem).toBeDefined();
      expect(noteItem!.text).toContain(`${pi + 1}. `); // 编号前缀与正文引用编号一致
      expect(texts.some(it => it.text.includes(other))).toBe(false); // 脚注只留在引用所在页
      // 脚注文字在页面下半部分，且字号被限制为 9pt（12px）
      expect(noteItem!.y).toBeGreaterThan(200);
      expect(noteItem!.y).toBeLessThan(260);
      expect(noteItem!.sizePx).toBeCloseTo(12, 1);
      // 脚注区分隔线
      const sep = rectItems(page).find(r => r.fill === "#7f7f7f");
      expect(sep).toBeDefined();
      expect(sep!.x).toBeCloseTo(40, 1);
      expect(sep!.w).toBeCloseTo(320 * 0.33, 1);
      expect(sep!.h).toBe(0.75);
      expect(noteItem!.y).toBeGreaterThan(sep!.y);
      // 正文仍在页顶
      const body = texts.find(it => it.text.startsWith("第") && it.text.includes("页正文"));
      expect(body).toBeDefined();
      expect(body!.y).toBeCloseTo(40, 1);
    }
  });

  it("脚注与尾注同 id 不串内容，编号前缀取引用编号", () => {
    const res = layoutDocument(
      makeDoc(
        [
          P({
            runs: [
              run("正文"),
              { text: "i", sizePt: 7, color: "#000000", baseline: "super", note: { kind: "footnote", id: "1" } },
              { text: "A", sizePt: 7, color: "#000000", baseline: "super", note: { kind: "endnote", id: "1" } }
            ]
          })
        ],
        {
          footnotes: { "1": { blocks: [P({ runs: [run("脚注同号内容")] })] } },
          endnotes: { "1": { blocks: [P({ runs: [run("尾注同号内容")] })] } }
        }
      )
    );
    const texts = textItems(res.pages[0]);
    const fn = texts.find(t => t.text.includes("脚注同号内容"));
    const en = texts.find(t => t.text.includes("尾注同号内容"));
    expect(fn).toBeDefined();
    expect(en).toBeDefined();
    expect(fn!.text).toContain("i. ");
    expect(en!.text).toContain("A. ");
    expect(en!.y).toBeGreaterThan(fn!.y);
  });
});

describe("layoutDocument：单元格边框与对角线", () => {
  it("tcBorders 逐格绘制，相邻同边合并取较粗者，对角线生成 line item", () => {
    const table: DocTable = {
      kind: "table",
      colWidthsPx: [160, 160],
      cellMarginPx: 7.2,
      cellMarginTopPx: 7.2,
      cellMarginBottomPx: 7.2,
      rows: [
        {
          cells: [
            cellOf("A1", {
              borders: {
                top: { color: "#ff0000", widthPx: 2 },
                bottom: { color: "#00ff00", widthPx: 1 },
                left: { color: "#0000ff", widthPx: 1 },
                right: { color: "#111111", widthPx: 1 },
                tl2br: { color: "#ff00ff", widthPx: 1 }
              }
            }),
            cellOf("B1", {
              borders: {
                top: { color: "#ff0000", widthPx: 2 },
                left: { color: "#222222", widthPx: 2 }
              }
            })
          ]
        }
      ]
    };
    const res = layoutDocument(makeDoc([table]));
    const page = res.pages[0];
    const rects = rectItems(page);
    const cellH = 7.2 + LINE_H + 7.2;

    const topA = rects.find(r => r.fill === "#ff0000" && Math.abs(r.x - 40) < 0.5)!;
    expect(topA).toBeDefined();
    expect(topA.y).toBeCloseTo(40 - 1, 1);
    expect(topA.w).toBe(160);
    expect(topA.h).toBe(2);
    const topB = rects.find(r => r.fill === "#ff0000" && Math.abs(r.x - 200) < 0.5)!;
    expect(topB).toBeDefined();

    const bottomA = rects.find(r => r.fill === "#00ff00")!;
    expect(bottomA).toBeDefined();
    expect(bottomA.y).toBeCloseTo(40 + cellH - 0.5, 1);
    expect(bottomA.h).toBe(1);

    const leftA = rects.find(r => r.fill === "#0000ff")!;
    expect(leftA).toBeDefined();
    expect(leftA.x).toBeCloseTo(40 - 0.5, 1);
    expect(leftA.h).toBeCloseTo(cellH, 1);

    // 中缝：A 的 right(1px #111111) 与 B 的 left(2px #222222) 同位置合并取较粗者
    const seam = rects.find(r => r.fill === "#222222")!;
    expect(seam).toBeDefined();
    expect(seam.x).toBeCloseTo(200 - 1, 1);
    expect(seam.w).toBe(2);
    expect(seam.h).toBeCloseTo(cellH, 1);
    expect(rects.some(r => r.fill === "#111111")).toBe(false);

    // 对角线
    const diag = page.items.filter((it): it is LayoutLineItem => it.kind === "line");
    expect(diag).toHaveLength(1);
    expect(diag[0].color).toBe("#ff00ff");
    expect(diag[0].width).toBe(1);
    expect(diag[0].x1).toBeCloseTo(40, 1);
    expect(diag[0].y1).toBeCloseTo(40, 1);
    expect(diag[0].x2).toBeCloseTo(200, 1);
    expect(diag[0].y2).toBeCloseTo(40 + cellH, 1);
  });
});

describe("layoutDocument：两端对齐（justify）", () => {
  // 版心宽 320、左边界 40；10.5pt = 14px。估算字宽：CJK 每字 14px、小写字母 7.28px、空格 3.92px

  it("CJK 段落：非末行逐字均分拉伸填满行宽，末行保持左对齐", () => {
    const text = "汉".repeat(30); // 每行 22 字：320 / 14 → 首行 22 字，次行 8 字
    const left = layoutDocument(makeDoc([P({ align: "left", runs: [run(text)] })]));
    const just = layoutDocument(makeDoc([P({ align: "justify", runs: [run(text)] })]));

    const items = textItems(just.pages[0]);
    const firstLine = items.filter(it => Math.abs(it.y - 40) < 0.5);
    const lastLine = items.filter(it => it.y > 40 + 1);
    // 非末行 22 字各自成项（间隙被拉开后不再合并）
    expect(firstLine).toHaveLength(22);
    const remaining = 320 - 22 * 14; // 12
    const share = remaining / 21;
    for (let i = 0; i < 22; i++) {
      expect(firstLine[i].x).toBeCloseTo(40 + i * (14 + share), 2);
      expect(firstLine[i].w).toBeCloseTo(14, 2);
    }
    expect(firstLine[21].x + firstLine[21].w).toBeCloseTo(360, 1); // 行右端填满版心

    // 对比左对齐：左对齐整行合并为一项，字距没有被拉开
    const leftFirst = textItems(left.pages[0]).filter(it => Math.abs(it.y - 40) < 0.5);
    expect(leftFirst).toHaveLength(1);
    expect(leftFirst[0].x).toBeCloseTo(40, 1);
    expect(leftFirst[0].w).toBeCloseTo(308, 1);
    expect(firstLine[1].x).toBeGreaterThan(40 + 14);

    // 末行 8 字保持左对齐（合并为一项，不拉伸）
    expect(lastLine).toHaveLength(1);
    expect(lastLine[0].text).toBe("汉".repeat(8));
    expect(lastLine[0].x).toBeCloseTo(40, 1);
    expect(lastLine[0].w).toBeCloseTo(8 * 14, 1);
    // 文本完整无丢字
    expect(items.map(it => it.text).join("")).toBe(text);
  });

  it("拉丁段落：非末行按词间空白拉伸，末行保持左对齐", () => {
    const text = `${"aaaa ".repeat(11)}aaaa`; // 12 个词
    const res = layoutDocument(makeDoc([P({ align: "justify", runs: [run(text)] })]));
    const items = textItems(res.pages[0]);
    const firstLine = items.filter(it => Math.abs(it.y - 40) < 0.5);
    const lastLine = items.filter(it => it.y > 40 + 1);

    const wordW = 4 * 7.28; // 29.12
    const spaceW = 3.92;
    // 首行 9 词 + 8 个词间空白 = 293.44，剩余 26.56 均分到 8 个词间隙
    const share = (320 - (9 * wordW + 8 * spaceW)) / 8;
    expect(share).toBeCloseTo(3.32, 2);
    expect(firstLine).toHaveLength(9);
    for (let i = 0; i < 9; i++) {
      expect(firstLine[i].x).toBeCloseTo(40 + i * (wordW + spaceW + share), 2);
      expect(firstLine[i].text.trim()).toBe("aaaa");
    }
    // 第二词起点比自然相邻时（40 + 33.04）右移了一个 share，即词间距被拉开
    expect(firstLine[1].x).toBeCloseTo(40 + wordW + spaceW + share, 2);
    expect(firstLine[1].x).toBeGreaterThan(40 + wordW + spaceW);
    // 首行末词内容右端填满版心（行尾空白不参与拉伸）
    expect(firstLine[8].x + wordW).toBeCloseTo(360, 1);

    // 末行 3 词不拉伸，合并为一个文本项并保持左对齐
    expect(lastLine).toHaveLength(1);
    expect(lastLine[0].text).toBe("aaaa aaaa aaaa");
    expect(lastLine[0].x).toBeCloseTo(40, 2);
    expect(lastLine[0].w).toBeCloseTo(3 * wordW + 2 * spaceW, 2);
    // 文本完整无丢字
    expect(items.map(it => it.text).join("").trim()).toBe(text);
  });

  it("手动换行 \\n 终止的行不参与两端对齐拉伸（与 Word 行为一致）", () => {
    const res = layoutDocument(
      makeDoc([P({ align: "justify", runs: [run("aaaa aaaa aaaa\nbbbb")] })])
    );
    const items = textItems(res.pages[0]);
    const firstLine = items.filter(it => Math.abs(it.y - 40) < 0.5);
    const lastLine = items.filter(it => it.y > 40 + 1);

    const wordW = 4 * 7.28;
    const spaceW = 3.92;
    // 手动换行前的行保持左对齐，不拉伸
    expect(firstLine).toHaveLength(1);
    expect(firstLine[0].text).toBe("aaaa aaaa aaaa");
    expect(firstLine[0].x).toBeCloseTo(40, 2);
    expect(firstLine[0].w).toBeCloseTo(3 * wordW + 2 * spaceW, 2);

    // 第二行仅一个词：没有可拉伸间隙，保持左对齐
    expect(lastLine).toHaveLength(1);
    expect(lastLine[0].text).toBe("bbbb");
    expect(lastLine[0].x).toBeCloseTo(40, 2);
    expect(lastLine[0].w).toBeCloseTo(wordW, 2);
  });

  it("段落内自然换行行仍拉伸，手动换行终止行与段末行不拉伸", () => {
    const text = "汉".repeat(30) + "\n" + "汉".repeat(30); // 每段各 22 + 8 字
    const res = layoutDocument(makeDoc([P({ align: "justify", runs: [run(text)] })]));
    const items = textItems(res.pages[0]);
    const row = (idx: number) => items.filter(it => Math.abs(it.y - (40 + idx * 18.2)) < 1);

    const share = (320 - 22 * 14) / 21;
    // 第 1 行：自然换行 → 逐字均分拉伸
    expect(row(0)).toHaveLength(22);
    expect(row(0)[1].x).toBeCloseTo(40 + 14 + share, 2);
    expect(row(0)[21].x + row(0)[21].w).toBeCloseTo(360, 1);
    // 第 2 行：手动换行终止 → 不拉伸
    expect(row(1)).toHaveLength(1);
    expect(row(1)[0].text).toBe("汉".repeat(8));
    expect(row(1)[0].x).toBeCloseTo(40, 1);
    expect(row(1)[0].w).toBeCloseTo(8 * 14, 1);
    // 第 3 行：手动换行后的自然换行 → 仍拉伸
    expect(row(2)).toHaveLength(22);
    expect(row(2)[1].x).toBeCloseTo(40 + 14 + share, 2);
    expect(row(2)[21].x + row(2)[21].w).toBeCloseTo(360, 1);
    // 第 4 行：段末行 → 不拉伸
    expect(row(3)).toHaveLength(1);
    expect(row(3)[0].x).toBeCloseTo(40, 1);
    expect(row(3)[0].w).toBeCloseTo(8 * 14, 1);
  });

  it("表格单元格内段落同样支持两端对齐", () => {
    const cellText = "字".repeat(15); // 内容宽 145.6 → 首行 10 字，余 5.6
    const table: DocTable = {
      kind: "table",
      colWidthsPx: [160], // 单元格宽 160，扣左右边距 7.2*2 → 内容宽 145.6
      cellMarginTopPx: 7.2,
      cellMarginBottomPx: 7.2,
      rows: [
        {
          heightPx: 40,
          cells: [
            {
              colSpan: 1,
              rowSpan: 1,
              widthPx: 160,
              blocks: [{ kind: "paragraph", align: "justify", runs: [run(cellText)] }]
            }
          ]
        }
      ]
    };
    const res = layoutDocument(makeDoc([table]));
    const items = textItems(res.pages[0]);
    const innerLeft = 40 + 7.2;
    const firstLine = items.filter(it => Math.abs(it.y - (40 + 7.2)) < 0.5);
    const lastLine = items.filter(it => it.y > 40 + 7.2 + 1);

    const share = (145.6 - 10 * 14) / 9;
    expect(firstLine).toHaveLength(10);
    for (let i = 0; i < 10; i++) {
      expect(firstLine[i].x).toBeCloseTo(innerLeft + i * (14 + share), 2);
    }
    // 首行右端填满单元格内容区
    expect(firstLine[9].x + 14).toBeCloseTo(innerLeft + 145.6, 1);
    // 末行 5 字保持左对齐
    expect(lastLine).toHaveLength(1);
    expect(lastLine[0].text).toBe("字".repeat(5));
    expect(lastLine[0].x).toBeCloseTo(innerLeft, 2);
  });

  it("行尾仅差少量宽度时挤压全角标点收回本行，挤压量不足则正常换行", () => {
    // 23 字 ×14 = 322，内容宽 320，超宽 2；两个顿号各可压缩 14 × 0.125 = 1.75
    const fitText = "字".repeat(5) + "、" + "字".repeat(8) + "、" + "字".repeat(8);
    const fit = layoutDocument(makeDoc([P({ align: "justify", runs: [run(fitText)] })]));
    const fitItems = textItems(fit.pages[0]);
    expect(fitItems).toHaveLength(1);
    expect(fitItems[0].text).toBe(fitText);
    expect(fitItems[0].w).toBeCloseTo(320, 1);

    // 仅一个顿号，可压缩 1.75 < 2，仍按原宽度换行
    const wrapText = "字".repeat(5) + "、" + "字".repeat(17);
    const wrap = layoutDocument(makeDoc([P({ align: "justify", runs: [run(wrapText)] })]));
    const wrapItems = textItems(wrap.pages[0]);
    const firstLine = wrapItems.filter(it => Math.abs(it.y - 40) < 0.5);
    const rest = wrapItems.filter(it => it.y > 40 + 1);
    expect(firstLine.map(it => it.text).join("")).toBe(wrapText.slice(0, 22));
    expect(rest.map(it => it.text).join("")).toBe("字");
  });
});

describe("layoutDocument：段落间距折叠", () => {
  it("相邻段间距取段后距与段前距的较大值（不累加）", () => {
    const res = layoutDocument(makeDoc([P({ spaceAfterPt: 12 }), P({ spaceBeforePt: 6 })]));
    const items = textItems(res.pages[0]);
    expect(items[1].y).toBeCloseTo(40 + LINE_H + ptToPx(12), 1);

    const res2 = layoutDocument(makeDoc([P({ spaceAfterPt: 6 }), P({ spaceBeforePt: 12 })]));
    const items2 = textItems(res2.pages[0]);
    expect(items2[1].y).toBeCloseTo(40 + LINE_H + ptToPx(12), 1);
  });

  it("分页/分页符后段前距不带到新页顶部", () => {
    const doc: DocDocument = makeDoc([P({ spaceAfterPt: 20 }), { kind: "pageBreak" }, P({ spaceBeforePt: 20 })]);
    const res = layoutDocument(doc);
    expect(res.pages.length).toBeGreaterThanOrEqual(2);
    const page2 = textItems(res.pages[1]);
    expect(page2[0].y).toBeCloseTo(40, 1);
  });

  it("自动段前/段后（Autospacing）：连续列表项之间为 0，非列表上下文按自动间距生效", () => {
    const listItem = (over: Partial<DocParagraph> = {}) =>
      P({
        list: { level: 0, char: "•" },
        beforeAutoSpacing: true,
        afterAutoSpacing: true,
        spaceBeforePt: 5,
        spaceAfterPt: 5,
        ...over
      });
    const firstY = (blocks: DocBlock[]): number[] =>
      textItems(layoutDocument(makeDoc(blocks)).pages[0])
        .filter(it => it.text === "文字")
        .map(it => it.y);

    // 连续列表项之间无间距
    const ys = firstY([listItem(), listItem()]);
    expect(ys[1]).toBeCloseTo(40 + LINE_H, 1);

    // 标题（显式段后 10.2pt）→ 列表项：取自动段前 14pt 与显式段后的较大值
    const ys2 = firstY([P({ spaceAfterPt: 10.2 }), listItem({ spaceBeforePt: 5 })]);
    expect(ys2[1]).toBeCloseTo(40 + LINE_H + ptToPx(14), 1);

    // 列表项 → 非列表段：自动段后 14pt 生效
    const ys3 = firstY([listItem(), P({ spaceBeforePt: 0 })]);
    expect(ys3[1]).toBeCloseTo(40 + LINE_H + ptToPx(14), 1);

    // 下一段显式段前大于自动段后时取显式值
    const ys4 = firstY([listItem(), P({ spaceBeforePt: 20 })]);
    expect(ys4[1]).toBeCloseTo(40 + LINE_H + ptToPx(20), 1);
  });
});

describe("layoutDocument：framePr 段落框架与 tblpPr 浮动表格", () => {
  const centeredFoot = {
    relativeH: "page" as const,
    relativeV: "page" as const,
    alignH: "center" as const,
    yPx: 250
  };

  it("框架段落脱离正文流：绝对定位到底部，后续流段落仍从页顶开始", () => {
    const res = layoutDocument(
      makeDoc([
        P({ runs: [run("页底公司")], align: "center", frame: centeredFoot }),
        P({ runs: [run("正文")] })
      ])
    );
    expect(res.pages).toHaveLength(1);
    const items = textItems(res.pages[0]);
    const body = items.find(it => it.text === "正文")!;
    const foot = items.find(it => it.text === "页底公司")!;
    expect(body.y).toBeCloseTo(40, 1);
    expect(foot.y).toBeCloseTo(250, 1);
    // 无显式宽度：铺满整页基准区，由段落居中 → 文字中心落在页面中心
    expect(foot.x + foot.w / 2).toBeCloseTo(200, 0);
  });

  it("相邻同框架段落合并为一组依次排布；不同框架各自定位", () => {
    const other = { relativeH: "page" as const, relativeV: "page" as const, xPx: 20, yPx: 100, wPx: 100 };
    const res = layoutDocument(
      makeDoc([
        P({ runs: [run("第一行")], align: "center", frame: { ...centeredFoot } }),
        P({ runs: [run("第二行")], align: "center", frame: { ...centeredFoot } }),
        P({ runs: [run("旁注")], frame: { ...other } }),
        P({ runs: [run("正文")] })
      ])
    );
    const items = textItems(res.pages[0]);
    const l1 = items.find(it => it.text === "第一行")!;
    const l2 = items.find(it => it.text === "第二行")!;
    const side = items.find(it => it.text === "旁注")!;
    const body = items.find(it => it.text === "正文")!;
    expect(l1.y).toBeCloseTo(250, 1);
    expect(l2.y).toBeCloseTo(250 + LINE_H, 1);
    expect(l1.x + l1.w / 2).toBeCloseTo(200, 0);
    expect(l2.x + l2.w / 2).toBeCloseTo(200, 0);
    expect(side.x).toBeCloseTo(20, 1);
    expect(side.y).toBeCloseTo(100, 1);
    expect(body.y).toBeCloseTo(40, 1);
  });

  it("单元格仅含框架段落时表格高度为 0，不影响后续正文位置", () => {
    const table: DocTable = {
      kind: "table",
      colWidthsPx: [320],
      rows: [
        {
          cells: [
            {
              colSpan: 1,
              rowSpan: 1,
              widthPx: 320,
              blocks: [P({ runs: [run("页底公司")], align: "center", frame: { ...centeredFoot } })]
            }
          ]
        }
      ]
    };
    const res = layoutDocument(makeDoc([table, P({ runs: [run("正文")] })]));
    const items = textItems(res.pages[0]);
    const foot = items.find(it => it.text === "页底公司")!;
    const body = items.find(it => it.text === "正文")!;
    expect(body.y).toBeCloseTo(40, 1);
    expect(foot.y).toBeCloseTo(250, 1);
    expect(foot.x + foot.w / 2).toBeCloseTo(200, 0);
  });

  it("浮动表格按锚点绝对定位且不占正文流高度", () => {
    const zeroMargin = { marginTopPx: 0, marginRightPx: 0, marginBottomPx: 0, marginLeftPx: 0 };
    const table: DocTable = {
      kind: "table",
      colWidthsPx: [200],
      rows: [{ cells: [cellOf("浮动标题", { widthPx: 200, ...zeroMargin })] }],
      floatTable: { alignH: "center", relativeH: "margin", relativeV: "text", yPx: 10 }
    };
    const res = layoutDocument(
      makeDoc([P({ runs: [run("正文")] }), table, P({ runs: [run("后续")] })])
    );
    const items = textItems(res.pages[0]);
    const body = items.find(it => it.text === "正文")!;
    const flt = items.find(it => it.text === "浮动标题")!;
    const after = items.find(it => it.text === "后续")!;
    // 表格水平居中于板心（页宽 400、边距 40、表宽 200）
    expect(flt.x).toBeCloseTo(100, 1);
    // 表格垂直以锚点流位置为基准并下移 10px
    expect(flt.y).toBeCloseTo(body.y + LINE_H + 10, 1);
    // 后续段紧接正文，不被浮动表格高度顶开
    expect(after.y).toBeCloseTo(body.y + LINE_H, 1);
  });

  it("浮动表格相对整页定位（page/right/bottom 对齐）", () => {
    const zeroMargin = { marginTopPx: 0, marginRightPx: 0, marginBottomPx: 0, marginLeftPx: 0 };
    const table: DocTable = {
      kind: "table",
      colWidthsPx: [100],
      rows: [{ cells: [cellOf("角标", { widthPx: 100, ...zeroMargin })] }],
      floatTable: { alignH: "right", alignV: "bottom", relativeH: "page", relativeV: "page" }
    };
    const res = layoutDocument(makeDoc([table, P({ runs: [run("正文")] })]));
    const items = textItems(res.pages[0]);
    const tag = items.find(it => it.text === "角标")!;
    const body = items.find(it => it.text === "正文")!;
    expect(tag.x).toBeCloseTo(300, 1);
    expect(tag.y + tag.h).toBeCloseTo(300, 1);
    expect(body.y).toBeCloseTo(40, 1);
  });
});

describe("layoutDocument：制表位前导点线、静态区域表格与表格内页码域", () => {
  function sectionWith(over: Partial<DocSection> = {}): DocSection {
    return {
      pageWidthPx: 400,
      pageHeightPx: 300,
      marginTopPx: 40,
      marginRightPx: 40,
      marginBottomPx: 40,
      marginLeftPx: 40,
      ...over
    };
  }

  it("leader=dot 的右对齐制表位：制表段替换为点线文本，页码右缘对齐制表位", () => {
    const p = P({
      tabs: [{ posPx: 200, val: "right", leader: "dot" }],
      runs: [
        { text: "标题", sizePt: 10, color: "#000000" },
        { text: "\t", sizePt: 10.5, color: "#000000" },
        { text: "9", sizePt: 11, color: "#000000" }
      ]
    });
    const res = layoutDocument(makeDoc([p]));
    const items = textItems(res.pages[0]);
    const dots = items.find(it => /^\.+$/.test(it.text));
    const pageNo = items.find(it => it.text === "9");
    const title = items.find(it => it.text === "标题")!;
    expect(dots).toBeDefined();
    expect(pageNo).toBeDefined();
    // 制表位绝对位置：内容左 40 + 200
    expect(pageNo!.x + pageNo!.w).toBeCloseTo(240, 1);
    // 点线紧跟标题、止于页码起点
    expect(dots!.x).toBeCloseTo(title.x + title.w, 1);
    expect(dots!.x + dots!.w).toBeCloseTo(pageNo!.x, 1);
    expect(dots!.w).toBeGreaterThan(50);
  });

  it("未设置 leader 的制表位不生成点线", () => {
    const p = P({
      tabs: [{ posPx: 200, val: "right" }],
      runs: [
        { text: "标题", sizePt: 10, color: "#000000" },
        { text: "\t", sizePt: 10.5, color: "#000000" },
        { text: "9", sizePt: 11, color: "#000000" }
      ]
    });
    const res = layoutDocument(makeDoc([p]));
    const items = textItems(res.pages[0]);
    expect(items.some(it => /^\.+$/.test(it.text))).toBe(false);
    const pageNo = items.find(it => it.text === "9")!;
    expect(pageNo.x + pageNo.w).toBeCloseTo(240, 1);
  });

  it("页脚含表格：静态区域按原始列宽排版（超宽不缩放）并定位在页底", () => {
    const zero = { marginLeftPx: 0, marginRightPx: 0, marginTopPx: 0, marginBottomPx: 0 };
    const footerTable: DocTable = {
      kind: "table",
      colWidthsPx: [300, 200],
      rows: [
        {
          cells: [
            cellOf("左列", { widthPx: 300, ...zero }),
            cellOf("右列", { widthPx: 200, ...zero })
          ]
        }
      ]
    };
    const doc = makeDoc([P({ runs: [run("正文")] })], {
      sections: [sectionWith({ footerDefault: { blocks: [footerTable], distancePx: 20 } })]
    });
    const res = layoutDocument(doc);
    const items = textItems(res.pages[0]);
    const left = items.find(it => it.text === "左列")!;
    const right = items.find(it => it.text === "右列")!;
    expect(left.x).toBeCloseTo(40, 1);
    // 第二列起点 = 内容左 40 + 第一列原宽 300（表格总宽 500 超过版心 320 不缩放）
    expect(right.x).toBeCloseTo(340, 1);
    expect(right.y).toBeCloseTo(300 - 20 - LINE_H, 1);
  });

  it("中英混排 run 的字体栈：西文字体在前、CJK 字体兜底，西文栈不含通用族", () => {
    const p = P({
      runs: [{ text: "第 2页", sizePt: 9, color: "#000000", font: "Arial", fontCjk: "宋体" }]
    });
    const res = layoutDocument(makeDoc([p]));
    const items = textItems(res.pages[0]);
    expect(items.map(it => it.text).join("")).toBe("第 2页");
    const item = items.find(it => it.text.includes("2"))!;
    expect(item).toBeDefined();
    for (const it of items) {
      const arialIdx = it.fontFamily.indexOf('"Arial"');
      const simsunIdx = it.fontFamily.indexOf('"SimSun"');
      expect(arialIdx).toBeGreaterThanOrEqual(0);
      expect(simsunIdx).toBeGreaterThan(arialIdx);
      // 西文栈与 CJK 栈之间不得出现通用族（否则通用族会抢先匹配汉字、屏蔽宋体）
      expect(it.fontFamily.slice(arialIdx, simsunIdx)).not.toContain("sans-serif");
    }
  });

  it("中文与西文/数字直接相邻时补自动间距（约 1/8 em），空格分隔处不叠加", () => {
    const sizePt = 12;
    const gap = ptToPx(sizePt) / 8;
    const p = P({
      runs: [{ text: "第2页A版", sizePt, color: "#000000" }, { text: " 第 3 章", sizePt, color: "#000000" }]
    });
    const items = textItems(layoutDocument(makeDoc([p])).pages[0]);
    const seq = items.map(it => it.text).join("");
    expect(seq).toBe("第2页A版 第 3 章");
    const byText = (t: string): LayoutTextItem => items.find(it => it.text === t)!;
    const di = byText("第");
    const two = byText("2");
    const page = byText("页");
    const a = byText("A");
    const ver = items.find(it => it.text.startsWith("版"))!;
    expect(two.x - (di.x + di.w)).toBeCloseTo(gap, 1);
    expect(page.x - (two.x + two.w)).toBeCloseTo(gap, 1);
    expect(a.x - (page.x + page.w)).toBeCloseTo(gap, 1);
    expect(ver.x - (a.x + a.w)).toBeCloseTo(gap, 1);
    // 存在空格时不再叠加额外间距：第与 3 之间为原始空白，不产生拆分
    expect(ver.text).toBe("版 第 3 章");
    expect(items.some(it => it.text === "2") && items.some(it => it.text === "第")).toBe(true);
  });

  it("页眉页脚内容颜色向白色淡化（Word 页面视图灰色显示），正文颜色不受影响", () => {
    const doc = makeDoc([P({ runs: [run("正文")] })], {
      sections: [
        sectionWith({
          headerDefault: {
            blocks: [P({ runs: [{ text: "页眉字", sizePt: SIZE, color: "#000000" }] })],
            distancePx: 10
          },
          footerDefault: {
            blocks: [P({ runs: [{ text: "页脚字", sizePt: SIZE, color: "#000000" }] })],
            distancePx: 10
          }
        })
      ]
    });
    const res = layoutDocument(doc);
    const items = textItems(res.pages[0]);
    expect(items.find(it => it.text === "正文")!.color).toBe("#000000");
    expect(items.find(it => it.text === "页眉字")!.color).toBe("#808080");
    expect(items.find(it => it.text === "页脚字")!.color).toBe("#808080");
  });

  it("页脚表格内的 PAGE 域替换为当前页码，且不修改原文档数据", () => {
    const zero = { marginLeftPx: 0, marginRightPx: 0, marginTopPx: 0, marginBottomPx: 0 };
    const footerTable: DocTable = {
      kind: "table",
      colWidthsPx: [200],
      rows: [
        {
          cells: [
            {
              ...cellOf("", { widthPx: 200, ...zero }),
              blocks: [
                {
                  kind: "paragraph",
                  runs: [
                    { text: "第", sizePt: SIZE, color: "#000000" },
                    { text: "9", sizePt: SIZE, color: "#000000", pageField: "PAGE" },
                    { text: "页", sizePt: SIZE, color: "#000000" }
                  ]
                }
              ]
            }
          ]
        }
      ]
    };
    const footerBlock = { blocks: [footerTable], distancePx: 20 };
    const doc = makeDoc(
      [P({ runs: [run("第一页")] }), P({ runs: [run("第二页")], pageBreakBefore: true })],
      { sections: [sectionWith({ footerDefault: footerBlock })] }
    );
    const res = layoutDocument(doc);
    expect(res.pages).toHaveLength(2);
    const textOf = (pi: number): string => textItems(res.pages[pi]).map(it => it.text).join("");
    expect(textOf(0)).toContain("第1页");
    expect(textOf(0)).not.toContain("第9页");
    expect(textOf(1)).toContain("第2页");
    // 布局不修改输入的纯数据模型
    const origRun = (footerTable.rows[0].cells[0].blocks[0] as DocParagraph).runs[1];
    expect(origRun.text).toBe("9");
  });

  it("页脚浮动文本框（autoFit + PAGE 域）：按页脚距定位、居中于版心并占用正文底界", () => {
    const footerDefault = {
      distancePx: 48,
      blocks: [
        {
          kind: "paragraph" as const,
          runs: [
            {
              text: "",
              textbox: {
                w: 192,
                h: 192,
                autoFit: true,
                paddingPx: [0, 0, 0, 0] as [number, number, number, number],
                float: { relativeH: "margin" as const, alignH: "center" as const, relativeV: "paragraph" as const, yPx: 0, wrap: "none" as const },
                blocks: [
                  {
                    kind: "paragraph" as const,
                    runs: [{ text: "9", sizePt: 9, color: "#000000", pageField: "PAGE" as const }]
                  }
                ]
              }
            }
          ]
        }
      ]
    };
    const body = Array.from({ length: 12 }, (_, i) => P({ runs: [run(`段${i}`)] }));
    const res = layoutDocument(makeDoc(body, { sections: [sectionWith({ footerDefault })] }));
    expect(res.pages).toHaveLength(2);
    const bodyLines = (pi: number): number => new Set(textItems(res.pages[pi]).map(it => Math.round(it.y))).size;
    expect(bodyLines(0)).toBe(10);
    expect(bodyLines(1)).toBe(2);

    const footerBox = (pi: number): LayoutTextBoxItem =>
      res.pages[pi].items.find((it): it is LayoutTextBoxItem => it.kind === "textbox")!;
    const box0 = footerBox(0);
    expect(box0.w).toBeLessThan(50);
    expect(box0.x + box0.w / 2).toBeCloseTo(200, 1);
    expect(box0.y + box0.h).toBeCloseTo(300 - 48, 1);
    expect(res.pages[0].contentBottomPx).toBeCloseTo(box0.y, 1);
    const boxText = (b: LayoutTextBoxItem): string =>
      b.items.filter((it): it is LayoutTextItem => it.kind === "text").map(it => it.text).join("");
    expect(boxText(box0)).toBe("1");
    expect(boxText(footerBox(1))).toBe("2");
    const innerText = box0.items.find(
      (it): it is LayoutTextItem => it.kind === "text"
    )!;
    expect(innerText.color).toBe("#808080");
  });

  it("段首浮动元素随分页落到新页，不留在上一页", () => {
    const body = Array.from({ length: 12 }, (_, i) => P({ runs: [run(`第${i}行`)] }));
    const heading = P({
      runs: [
        {
          text: "",
          vline: {
            x1Px: 0,
            y1Px: 2,
            x2Px: 0,
            y2Px: 8,
            color: "#dddddd",
            widthPx: 1,
            float: { relativeH: "column", relativeV: "paragraph", wrap: "none", behindDoc: true }
          }
        },
        run("新页标题")
      ]
    });
    const res = layoutDocument(makeDoc([...body, heading]));
    expect(res.pages).toHaveLength(2);
    expect(res.pages[0].items.some(it => it.kind === "line")).toBe(false);
    const line = res.pages[1].items.find((it): it is LayoutLineItem => it.kind === "line");
    expect(line).toBeDefined();
    expect(line!.y1).toBeCloseTo(42, 1);
    expect(textItems(res.pages[1]).find(it => it.text === "新页标题")!.y).toBeCloseTo(40, 1);
  });
});

describe("layoutDocument：中文避头尾", () => {
  const linesOf = (page: PageLayout): string[] => {
    const groups: Array<{ y: number; parts: Array<{ x: number; text: string }> }> = [];
    for (const it of textItems(page)) {
      const last = groups.find(g => Math.abs(g.y - it.y) < 0.5);
      if (last) last.parts.push({ x: it.x, text: it.text });
      else groups.push({ y: it.y, parts: [{ x: it.x, text: it.text }] });
    }
    return groups
      .sort((a, b) => a.y - b.y)
      .map(g =>
        g.parts
          .sort((a, b) => a.x - b.x)
          .map(p => p.text)
          .join("")
      );
  };

  it("行首禁则：满行末尾的顿号悬挂到行尾，不把上一字挤到下一行", () => {
    const text = "字".repeat(22) + "、尾巴";
    const res = layoutDocument(makeDoc([P({ runs: [run(text)] })]));
    const lines = linesOf(res.pages[0]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe("字".repeat(22) + "、");
    expect(lines[1]).toBe("尾巴");
  });

  it("满行前挤压行内标点收回下一字，末尾标点悬挂使换行与 Word 一致", () => {
    const text = "字字、".repeat(7) + "字字" + "、朱贝";
    const res = layoutDocument(makeDoc([P({ runs: [run(text)] })]));
    const lines = linesOf(res.pages[0]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe("字字、".repeat(7) + "字字、");
    expect(lines[1]).toBe("朱贝");
  });

  it("行尾禁则：左括号不能留在行尾，拆到下一行行首", () => {
    const text = "字".repeat(21) + "（" + "字".repeat(4);
    const res = layoutDocument(makeDoc([P({ runs: [run(text)] })]));
    const lines = linesOf(res.pages[0]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe("字".repeat(21));
    expect(lines[1]).toBe("（字字字字");
  });
});

describe("layoutDocument：表格行内跨页拆分", () => {
  it("单元格首段段前距占位（Word 行为）", () => {
    const table: DocTable = {
      kind: "table",
      colWidthsPx: [320],
      cellMarginTopPx: 7.2,
      cellMarginBottomPx: 7.2,
      rows: [{ cells: [cellOf("", { blocks: [P({ runs: [run("首段")], spaceBeforePt: 6 })] })] }]
    };
    const res = layoutDocument(makeDoc([table]));
    const item = textItems(res.pages[0]).find(it => it.text === "首段")!;
    expect(item.y).toBeCloseTo(40 + 7.2 + ptToPx(6), 1);
  });

  it("整行放不下时按行带切开跨页续排，拆分处画横线，续页内容顶部对齐", () => {
    const lineTexts = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "甲", "乙"];
    const table: DocTable = {
      kind: "table",
      colWidthsPx: [80, 240],
      cellMarginTopPx: 7.2,
      cellMarginBottomPx: 7.2,
      borders: {
        top: { color: "#000000", widthPx: 1 },
        bottom: { color: "#000000", widthPx: 1 },
        insideH: { color: "#333333", widthPx: 1 }
      },
      rows: [
        {
          cells: [
            cellOf("标签"),
            cellOf("", { blocks: [P({ runs: [run(lineTexts.join("\n"))] })] })
          ]
        }
      ]
    };
    const res = layoutDocument(makeDoc([table]));
    // 单行 12 行文本：行高 18.2，整行 7.2+12*18.2+7.2=232.8，版心高 220 放不下
    // 可放 11 行（207.4）但续页仅剩 1 行触发孤行控制，回退到 10 行（189.2）
    expect(res.pages).toHaveLength(2);
    const p0 = textItems(res.pages[0]);
    const p1 = textItems(res.pages[1]);
    for (let i = 0; i < 10; i++) expect(p0.some(it => it.text === lineTexts[i])).toBe(true);
    expect(p0.some(it => it.text === "标签")).toBe(true);
    expect(p0.some(it => it.text === "甲" || it.text === "乙")).toBe(false);
    expect(p1.some(it => it.text === "甲")).toBe(true);
    expect(p1.some(it => it.text === "乙")).toBe(true);
    expect(p1.some(it => it.text === "标签" || it.text === lineTexts[0])).toBe(false);
    // 拆分处底线（insideH）位于第 1 页表格底部 40+189.2
    const cut = rectItems(res.pages[0]).find(
      r => r.fill === "#333333" && Math.abs(r.w - 320) < 0.5 && Math.abs(r.y + r.h / 2 - (40 + 189.2)) < 0.5
    );
    expect(cut).toBeDefined();
    // 续页内容顶部对齐版心顶
    const jia = p1.find(it => it.text === "甲")!;
    expect(jia.y).toBeCloseTo(40, 1);
  });
});

describe("layoutDocument：行高系数、keepNext 与浮动避让", () => {
  it("显式微软雅黑段落使用更大行高系数，未指定字体保持 1.3", () => {
    const yahei = layoutDocument(
      makeDoc([P({ runs: [{ text: "文字", sizePt: 10.5, color: "#000000", fontCjk: "微软雅黑" }] })])
    );
    expect(textItems(yahei.pages[0])[0].h).toBeCloseTo(ptToPx(10.5) * 1.7, 1);
    const plain = layoutDocument(makeDoc([P()]));
    expect(textItems(plain.pages[0])[0].h).toBeCloseTo(LINE_H, 1);
  });

  it("段落标记字号大于正文时抬高末行行高", () => {
    const p: DocParagraph = { kind: "paragraph", runs: [run("短句")], markSizePt: 16 };
    const it = textItems(layoutDocument(makeDoc([p])).pages[0])[0];
    expect(it.h).toBeCloseTo(ptToPx(16) * 1.3, 1);
  });

  it("keepNext 标题在当前页放不下“标题 + 后继正文”时整链移到下一页", () => {
    const body = Array.from({ length: 11 }, (_, i) => P({ runs: [run(`段${i}`)] }));
    const heading = P({ runs: [run("标题")], keepNext: true });
    const follow = P({ runs: [run("正文首段")] });
    const res = layoutDocument(makeDoc([...body, heading, follow]));
    expect(res.pages).toHaveLength(2);
    const p0 = textItems(res.pages[0]);
    const p1 = textItems(res.pages[1]);
    expect(p0.some(it => it.text === "标题")).toBe(false);
    expect(p1.find(it => it.text === "标题")!.y).toBeCloseTo(40, 1);
    expect(p1.find(it => it.text === "正文首段")!.y).toBeCloseTo(40 + LINE_H, 1);
  });

  it("keepNext 标题后若仅放得下标题本身，仍随后继正文一起换页", () => {
    const body = Array.from({ length: 11 }, (_, i) => P({ runs: [run(`段${i}`)] }));
    const res = layoutDocument(makeDoc([...body, P({ runs: [run("标题")], keepNext: true })]));
    expect(res.pages).toHaveLength(1);
    expect(textItems(res.pages[0]).some(it => it.text === "标题")).toBe(true);
  });

  it("wrapTopAndBottom 障碍把行推到障碍下方，且不横向挤压文本", () => {
    const linePara = P({
      runs: [
        {
          text: "",
          vline: {
            x1Px: 0,
            y1Px: 0,
            x2Px: 320,
            y2Px: 0,
            color: "#dddddd",
            widthPx: 1,
            float: {
              relativeH: "column",
              relativeV: "paragraph",
              wrap: "topAndBottom",
              behindDoc: true,
              wrapBottomPx: 6
            }
          }
        },
        run("标题")
      ]
    });
    const res = layoutDocument(makeDoc([linePara, P({ runs: [run("后续")] })]));
    const items = textItems(res.pages[0]);
    const titleItems = items.filter(it => it.text === "标题");
    expect(titleItems).toHaveLength(1);
    expect(titleItems[0].x).toBeCloseTo(40, 1);
    // 线在 y=40、宽 1，下缘 40.5 + wrapBottomPx 6 = 46.5
    expect(titleItems[0].y).toBeCloseTo(46.5, 1);
    expect(items.find(it => it.text === "后续")!.y).toBeGreaterThanOrEqual(46.5 + LINE_H);
  });

  it("上一段 wrapNone 竖线超出段底时，表格上边框下移让出间距", () => {
    const linePara = P({
      runs: [
        {
          text: "",
          vline: {
            x1Px: 0,
            y1Px: 0,
            x2Px: 0,
            y2Px: 36,
            color: "#58d59d",
            widthPx: 3,
            float: { relativeH: "column", relativeV: "paragraph", wrap: "none" }
          }
        },
        run("返回数据")
      ]
    });
    const table: DocTable = {
      kind: "table",
      colWidthsPx: [320],
      borders: { top: { color: "#000000", widthPx: 1 } },
      rows: [{ cells: [cellOf("表头")] }]
    };
    const res = layoutDocument(makeDoc([linePara, table]));
    // 竖线底 = 40 + 36 + 3/2 = 77.5，表格顶 = 77.5 + 10 = 87.5
    const topLine = rectItems(res.pages[0])
      .filter(r => r.fill === "#000000" && r.w > 300 && r.h <= 2)
      .sort((a, b) => a.y - b.y)[0];
    expect(topLine).toBeDefined();
    expect(topLine.y + topLine.h / 2).toBeCloseTo(87.5, 1);
  });
});

describe("layoutDocument：孤行/寡行控制（widowControl）", () => {
  const body = (n: number) => Array.from({ length: n }, (_, i) => P({ runs: [run(`段${i}`)] }));
  const longText = (n: number) => "字".repeat(n);

  it("3 行段落在页底仅放得下 2 行时整段移到下一页", () => {
    // 版心 40..260；10 段占 40 + 10*18.2 = 222，剩余 38.5 仅容 2 行（36.4）< 3 行（54.6）；
    // 若本页放 2 行下一页只剩 1 行（孤行），且本页少放 1 行后仅剩 1 行（寡行）→ 整段移到下一页
    const long = P({ runs: [run(longText(60))] });
    const res = layoutDocument(makeDoc([...body(10), long]));
    expect(res.pages).toHaveLength(2);
    expect(textItems(res.pages[0]).filter(it => it.text.includes("字"))).toHaveLength(0);
    const p1 = textItems(res.pages[1]).filter(it => it.text.includes("字"));
    expect(p1).toHaveLength(3);
    expect(p1.map(it => it.text).join("")).toBe(longText(60));
    expect(p1[0].y).toBeCloseTo(40, 1);
  });

  it("4 行段落在页底仅放得下 3 行时本页少放 1 行，使下一页保留 2 行", () => {
    // 9 段占 40 + 9*18.2 = 203.8，剩余 56.7 容 3 行（54.6）< 4 行（72.8）
    const long = P({ runs: [run(longText(88))] });
    const res = layoutDocument(makeDoc([...body(9), long]));
    expect(res.pages).toHaveLength(2);
    const p0Long = textItems(res.pages[0]).filter(it => it.text.includes("字"));
    const p1Long = textItems(res.pages[1]).filter(it => it.text.includes("字"));
    expect(p0Long).toHaveLength(2);
    expect(p1Long).toHaveLength(2);
    expect(p0Long.map(it => it.text).join("") + p1Long.map(it => it.text).join("")).toBe(longText(88));
  });

  it("显式关闭 widowControl 时按原逻辑拆分（页底 2 行 + 下一页 1 行）", () => {
    const long = P({ runs: [run(longText(60))], widowControl: false });
    const res = layoutDocument(makeDoc([...body(10), long]));
    expect(res.pages).toHaveLength(2);
    expect(textItems(res.pages[0]).filter(it => it.text.includes("字"))).toHaveLength(2);
    expect(textItems(res.pages[1]).filter(it => it.text.includes("字"))).toHaveLength(1);
  });
});

describe("layoutDocument：文档网格对齐与表格单元格上下边距", () => {
  const GRID = ptToPx(16.6);

  it("对齐网格时单倍行高取自然行高与网格行高的较大值，再乘行距倍数", () => {
    const single = P({ lineSpacing: 1, gridLinePx: GRID });
    const oneHalf = P({ lineSpacing: 1.5, gridLinePx: GRID });
    const res = layoutDocument(makeDoc([single, oneHalf]));
    const items = textItems(res.pages[0]);
    expect(items[0].h).toBeCloseTo(GRID, 2);
    expect(items[1].h).toBeCloseTo(GRID * 1.5, 2);
  });

  it("段落字号较大（微软雅黑）自然行高超过网格行高时按自然行高对齐", () => {
    const tall = P({
      lineSpacing: 1,
      gridLinePx: GRID,
      runs: [{ text: "雅黑", sizePt: 10.5, color: "#000000", fontCjk: "微软雅黑" }]
    });
    const item = textItems(layoutDocument(makeDoc([tall])).pages[0])[0];
    const natural = ptToPx(10.5) * 1.7;
    expect(natural).toBeGreaterThan(GRID);
    expect(item.h).toBeCloseTo(natural, 2);
  });

  it("snapToGrid=false 关闭网格对齐；固定行距 lineSpacingPt 优先于网格", () => {
    const off = P({ lineSpacing: 1, gridLinePx: GRID, snapToGrid: false });
    const exact = P({ lineSpacing: 1.5, gridLinePx: GRID, lineSpacingPt: 20 });
    const res = layoutDocument(makeDoc([off, exact]));
    const items = textItems(res.pages[0]);
    expect(items[0].h).toBeCloseTo(LINE_H, 2);
    expect(items[1].h).toBeCloseTo(ptToPx(20), 2);
  });

  it("表格单元格默认上下边距为 0，可通过 cellMarginTopPx/BottomPx 显式增加", () => {
    const tableOf = (over: Partial<DocTable>): DocTable => ({
      kind: "table",
      colWidthsPx: [200],
      rows: [{ cells: [cellOf("内容")] }],
      ...over
    });
    const zero = textItems(layoutDocument(makeDoc([tableOf({})])).pages[0])[0];
    expect(zero.y).toBeCloseTo(40, 1);
    const padded = textItems(
      layoutDocument(makeDoc([tableOf({ cellMarginTopPx: 12, cellMarginBottomPx: 8 })])).pages[0]
    )[0];
    expect(padded.y).toBeCloseTo(52, 1);
  });

  it("单元格内锚定浮动图片不撑高行高，并随单元格内容区偏移", () => {
    const floatRun = {
      text: "",
      image: {
        asset: "img1",
        w: 80,
        h: 40,
        float: { xPx: 10, yPx: 20, relativeH: "column" as const, relativeV: "paragraph" as const, wrap: "none" as const }
      }
    };
    const table: DocTable = {
      kind: "table",
      colWidthsPx: [200],
      rows: [
        {
          cells: [
            cellOf("", {
              blocks: [{ kind: "paragraph", runs: [{ ...run("锚点") }, floatRun] }]
            })
          ]
        }
      ]
    };
    const page = layoutDocument(makeDoc([table])).pages[0];
    const text = textItems(page)[0];
    const imgs = imageItems(page);
    expect(imgs).toHaveLength(1);
    // 默认上下边距 0、段落无额外间距：文本占单行，图片悬浮不改变行高
    expect(text.y).toBeCloseTo(40, 1);
    // 水平偏移相对单元格内容区（默认左右边距 7.2px）
    expect(imgs[0].x).toBeCloseTo(40 + 7.2 + 10, 1);
    expect(imgs[0].y).toBeCloseTo(text.y + 20, 1);
  });
});
