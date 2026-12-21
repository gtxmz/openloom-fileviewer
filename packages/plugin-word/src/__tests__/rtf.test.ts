import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, OpenLoomFileViewerError, twipToPx, type ParseContext } from "@open-loom.com/fileviewer-core";
import { detectWord, parseDocument } from "../parse";
import { isRtf, parseRtf } from "../rtf/parse";
import { wordPlugin } from "../index";
import type { DocParagraph, DocTable } from "../model";

function createCtx(warnings: string[] = []): ParseContext {
  return {
    limits: DEFAULT_LIMITS,
    warn: code => warnings.push(code),
    progress: () => {},
    isAborted: () => false,
    throwIfAborted: () => {}
  };
}

function rtfBuf(content: string | Uint8Array): ArrayBuffer {
  const bytes =
    typeof content === "string"
      ? new TextEncoder().encode(content)
      : Uint8Array.from(content);
  const out = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(out).set(bytes);
  return out;
}

function paragraphText(p: DocParagraph): string {
  return p.runs.map(r => r.text).join("");
}

describe("RTF 识别", () => {
  it("魔数识别 RTF，允许 UTF-8 BOM 与前导空白，拒绝普通文本", () => {
    expect(isRtf(rtfBuf("{\\rtf1\\ansi Hello}"))).toBe(true);
    expect(isRtf(rtfBuf("\ufeff  \n{\\rtf1 hello}"))).toBe(true);
    expect(isRtf(rtfBuf("plain text"))).toBe(false);
    expect(isRtf(rtfBuf("{not rtf}"))).toBe(false);
    expect(isRtf(new ArrayBuffer(0))).toBe(false);
  });

  it("detectWord 对 RTF 返回 100；word 插件扩展名兜底返回 60 并声明 rtf 格式", () => {
    const buf = rtfBuf("{\\rtf1\\ansi hi}");
    expect(detectWord(buf)).toBe(100);
    expect(wordPlugin.detect?.(buf, { ext: "rtf" })).toBe(100);
    // 扩展名为 rtf 但内容不是合法 RTF 时给高于文本插件（40）的兜底权重
    expect(wordPlugin.detect?.(rtfBuf("hello"), { ext: "rtf" })).toBe(60);
    expect(wordPlugin.detect?.(rtfBuf("hello"), { ext: "txt" })).toBe(0);
    expect(wordPlugin.formats).toContain("rtf");
  });
});

describe("RTF 解析", () => {
  it("解析文本与字符样式：粗体、斜体、下划线、删除线、字号、颜色表与字体表", () => {
    const doc = parseDocument(
      rtfBuf(
        "{\\rtf1\\ansi\\ansicpg1252\\deff0{\\fonttbl{\\f0\\fnil\\fcharset0 Arial;}{\\f1 Courier New;}}" +
          "{\\colortbl;\\red255\\green0\\blue0;\\red0\\green0\\blue255;}" +
          "\\pard\\f0\\fs24 Hello {\\b Bold} {\\i Italic} {\\ul Under} {\\strike Strike} {\\cf1 Red} {\\f1\\fs32 Big}\\par}"
      ),
      createCtx()
    );
    expect(doc.format).toBe("rtf");
    expect(doc.blocks).toHaveLength(1);
    const p = doc.blocks[0] as DocParagraph;
    expect(p.kind).toBe("paragraph");
    expect(paragraphText(p)).toBe("Hello Bold Italic Under Strike Red Big");
    const runs = p.runs;
    expect(runs[0].text).toBe("Hello ");
    expect(runs[0].font).toBe("Arial");
    expect(runs[0].sizePt).toBe(12);
    expect(runs.find(r => r.text === "Bold")?.bold).toBe(true);
    expect(runs.find(r => r.text === "Italic")?.italic).toBe(true);
    expect(runs.find(r => r.text === "Under")?.underline).toBe(true);
    expect(runs.find(r => r.text === "Strike")?.strike).toBe(true);
    expect(runs.find(r => r.text === "Red")?.color).toBe("#ff0000");
    const big = runs.find(r => r.text === "Big");
    expect(big?.font).toBe("Courier New");
    expect(big?.sizePt).toBe(16);
  });

  it("颜色表无自动色分号时首个颜色按索引 0 处理", () => {
    const doc = parseRtf(
      rtfBuf("{\\rtf1\\ansi{\\colortbl\\red0\\green255\\blue0;}\\cf0 green\\par}"),
      createCtx()
    );
    const p = doc.blocks[0] as DocParagraph;
    expect(p.runs[0].color).toBe("#00ff00");
  });

  it("解析段落格式、页面设置与对齐", () => {
    const doc = parseRtf(
      rtfBuf(
        "{\\rtf1\\ansi\\paperw11906\\paperh16838\\margl1440\\margr720\\margt1080\\margb1440" +
          "\\pard\\qc\\li720\\ri360\\fi-360\\sb120\\sa240\\sl360\\slmult1 Centered\\par" +
          "\\pard\\qr Right\\par" +
          "\\pard\\qj Justify\\par}"
      ),
      createCtx()
    );
    expect(doc.pageWidthPx).toBeCloseTo(twipToPx(11906), 5);
    expect(doc.pageHeightPx).toBeCloseTo(twipToPx(16838), 5);
    expect(doc.marginLeftPx).toBeCloseTo(96, 5);
    expect(doc.marginRightPx).toBeCloseTo(48, 5);
    expect(doc.marginTopPx).toBeCloseTo(72, 5);
    expect(doc.marginBottomPx).toBeCloseTo(96, 5);
    const p0 = doc.blocks[0] as DocParagraph;
    expect(p0.align).toBe("center");
    expect(p0.marginLeftPx).toBeCloseTo(48, 5);
    expect(p0.marginRightPx).toBeCloseTo(24, 5);
    expect(p0.firstLinePx).toBeCloseTo(-24, 5);
    expect(p0.spaceBeforePt).toBe(6);
    expect(p0.spaceAfterPt).toBe(12);
    expect(p0.lineSpacing).toBe(1.5);
    expect((doc.blocks[1] as DocParagraph).align).toBe("right");
    expect((doc.blocks[2] as DocParagraph).align).toBe("justify");
  });

  it("解析 Unicode 转义 \\uN 与 \\uc 跳过回退字符，并支持 GBK 字节编码", () => {
    const unicodeDoc = parseRtf(
      rtfBuf("{\\rtf1\\ansi\\uc2 \\u20013??\\u-1?}"),
      createCtx()
    );
    const up = unicodeDoc.blocks[0] as DocParagraph;
    expect(paragraphText(up)).toBe("\u4e2d\uffff");

    const gbkBytes = Uint8Array.from([
      ...new TextEncoder().encode("{\\rtf1\\ansi\\ansicpg936\\uc1 "),
      0x5c, 0x27, 0x64, 0x36, // \'d6
      0x5c, 0x27, 0x64, 0x30, // \'d0
      0x5c, 0x27, 0x63, 0x65, // \'ce
      0x5c, 0x27, 0x63, 0x34, // \'c4
      ...new TextEncoder().encode("\\par}")
    ]);
    const gbkDoc = parseRtf(rtfBuf(gbkBytes), createCtx());
    expect(paragraphText(gbkDoc.blocks[0] as DocParagraph)).toBe("中文");
  });

  it("按字体 \\fcharset 解码 \\'hh 字节：东亚文档内 Shift_JIS 日文与 Western 引号并存", () => {
    const doc = parseRtf(
      rtfBuf(
        "{\\rtf1\\ansi\\ansicpg936\\uc1\\deff0" +
          "{\\fonttbl{\\f0\\fcharset0 Calibri;}{\\f3\\fbidi \\fswiss\\fcharset128\\fprq2{\\*\\panose 020b0600070205080204}MS PGothic;}}" +
          "\\pard\\f0 Hello \\f3 \\'82\\'b1\\'82\\'cc\\'8a\\'ee\\'96\\'7b\\'8c\\'5f\\'96\\'f1 \\f0 \\'93Quote\\'94\\par}"
      ),
      createCtx()
    );
    const p = doc.blocks[0] as DocParagraph;
    expect(paragraphText(p)).toBe("Hello この基本契約 “Quote”");
    expect(p.runs.find(r => r.font === "MS PGothic")?.text.trim()).toBe("この基本契約");
  });

  it("解析转义字符、制表符、换行与分页符", () => {
    const doc = parseRtf(
      rtfBuf(
        "{\\rtf1\\ansi\\pard A\\\\B\\{C\\}D\\~E\\_F\\tab G\\line H\\par \\page Next\\par}"
      ),
      createCtx()
    );
    const first = doc.blocks[0] as DocParagraph;
    expect(paragraphText(first)).toBe("A\\B{C}D\u00a0E\u2011F\tG\nH");
    expect(doc.blocks[1]).toEqual({ kind: "pageBreak" });
    expect(paragraphText(doc.blocks[2] as DocParagraph)).toBe("Next");
  });

  it("解析表格：单元格文本、列宽合并与行高", () => {
    const doc = parseRtf(
      rtfBuf(
        "{\\rtf1\\ansi\\trowd\\trrh-400\\cellx2000\\cellx4000" +
          "\\pard\\intbl A1\\cell B1\\cell" +
          "\\trowd\\cellx2000\\cellx4000" +
          "\\pard\\intbl A2\\par Second line\\cell B2\\cell" +
          "\\row\\pard After\\par}"
      ),
      createCtx()
    );
    const table = doc.blocks.find(b => b.kind === "table") as DocTable;
    expect(table).toBeDefined();
    expect(table.rows).toHaveLength(2);
    expect(table.colWidthsPx).toHaveLength(2);
    expect(table.rows[0].cells).toHaveLength(2);
    expect(table.rows[0].heightPx).toBeCloseTo(twipToPx(400), 5);
    const cellText = (cell: DocTable["rows"][number]["cells"][number]): string =>
      cell.blocks
        .filter((b): b is DocParagraph => b.kind === "paragraph")
        .map(paragraphText)
        .join("\n");
    expect(cellText(table.rows[0].cells[0])).toBe("A1");
    expect(cellText(table.rows[0].cells[1])).toBe("B1");
    expect(cellText(table.rows[1].cells[0])).toBe("A2\nSecond line");
    expect(cellText(table.rows[1].cells[1])).toBe("B2");
    expect(table.rows[0].cells[0].widthPx).toBeCloseTo(twipToPx(2000), 5);
    expect(table.rows[0].cells[1].widthPx).toBeCloseTo(twipToPx(2000), 5);
    expect(table.cellMarginPx).toBe(6);
    const after = doc.blocks.find(b => b.kind === "paragraph" && paragraphText(b as DocParagraph) === "After");
    expect(after).toBeDefined();
  });

  it("忽略图片、对象与 \\* 可忽略目标并上报一次告警", () => {
    const warnings: string[] = [];
    const doc = parseRtf(
      rtfBuf(
        "{\\rtf1\\ansi Hello {\\pict\\pngblip\\picw10\\pich10 123456} World" +
          "{\\object\\objemb{\\*\\objdata deadbeef}} {\\*\\generator TestGen;}" +
          "{\\stylesheet{\\s0 Normal;}} Done\\par}"
      ),
      createCtx(warnings)
    );
    const p = doc.blocks[0] as DocParagraph;
    const text = paragraphText(p);
    expect(text).toContain("Hello");
    expect(text).toContain("World");
    expect(text).toContain("Done");
    expect(text).not.toContain("123456");
    expect(text).not.toContain("deadbeef");
    expect(text).not.toContain("TestGen");
    expect(text).not.toContain("Normal");
    expect(warnings).toEqual(["rtf.image", "rtf.object"]);
  });

  it("忽略域指令保留域结果，支持隐藏文本 \\v", () => {
    const doc = parseRtf(
      rtfBuf(
        "{\\rtf1\\ansi {\\field{\\*\\fldinst HYPERLINK \"https://example.com\"}{\\fldrslt Link}} " +
          "Visible {\\v hidden} End\\par}"
      ),
      createCtx()
    );
    const text = paragraphText(doc.blocks[0] as DocParagraph);
    expect(text).toContain("Link");
    expect(text).toContain("Visible");
    expect(text).toContain("End");
    expect(text).not.toContain("hidden");
    expect(text).not.toContain("HYPERLINK");
  });

  it("支持 \\plain 复位、\\super/\\sub 与上标斜体组合", () => {
    const doc = parseRtf(
      rtfBuf(
        "{\\rtf1\\ansi \\b\\fs32 Bold {\\super sup}{\\sub sub}{\\nosupersub normal} \\plain plain\\par}"
      ),
      createCtx()
    );
    const p = doc.blocks[0] as DocParagraph;
    expect(paragraphText(p)).toBe("Bold supsubnormal plain");
    const sup = p.runs.find(r => r.text === "sup");
    expect(sup?.baseline).toBe("super");
    expect(sup?.bold).toBe(true);
    expect(sup?.sizePt).toBe(16);
    const plainRun = p.runs.find(r => r.text.includes("plain"));
    expect(plainRun?.bold).toBeFalsy();
    expect(plainRun?.baseline).toBeUndefined();
    expect(plainRun?.sizePt).toBe(10.5);
  });

  it("空文档与仅有头信息的 RTF 至少生成一个空段落", () => {
    const doc = parseRtf(rtfBuf("{\\rtf1\\ansi}"), createCtx());
    expect(doc.blocks).toHaveLength(1);
    const p = doc.blocks[0] as DocParagraph;
    expect(p.kind).toBe("paragraph");
    expect(p.runs).toEqual([]);
  });

  it("跳过 \\bin 二进制段并容忍前导 BOM/空白", () => {
    const bytes = Uint8Array.from([
      0xef, 0xbb, 0xbf, 0x20, 0x0a,
      ...new TextEncoder().encode("{\\rtf1\\ansi A\\bin3 }x{B\\par}")
    ]);
    const doc = parseRtf(rtfBuf(bytes), createCtx());
    expect(paragraphText(doc.blocks[0] as DocParagraph)).toBe("AB");
  });

  it("非 RTF 内容抛出 UNSUPPORTED_FORMAT，解析响应取消信号", () => {
    expect(() => parseDocument(rtfBuf("hello"), createCtx())).toThrowError(OpenLoomFileViewerError);
    try {
      parseDocument(rtfBuf("hello"), createCtx());
      throw new Error("should fail");
    } catch (err) {
      expect((err as OpenLoomFileViewerError).code).toBe("UNSUPPORTED_FORMAT");
    }
    const ctx: ParseContext = {
      ...createCtx(),
      throwIfAborted: () => {
        throw new OpenLoomFileViewerError("ABORTED", "已取消");
      }
    };
    expect(() => parseRtf(rtfBuf("{\\rtf1 x}"), ctx)).toThrowError(OpenLoomFileViewerError);
  });
});
