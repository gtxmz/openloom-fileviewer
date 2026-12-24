import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, ZipArchive, measureText, ptToPx, twipToPx, type ParseContext } from "@open-loom.com/fileviewer-core";
import { buildZip } from "../../../../test-utils/zip-builder";
import { parseDocx } from "../docx/parse";
import { layoutDocument, type LayoutLineItem, type LayoutTextItem, type LayoutTextBoxItem } from "../layout";
import type { DocBlock, DocDocument, DocParagraph, DocTable } from "../model";

function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  const out = new ArrayBuffer(u8.byteLength);
  new Uint8Array(out).set(u8);
  return out;
}

function createCtx(warnings: string[] = []): ParseContext {
  return {
    limits: DEFAULT_LIMITS,
    warn: code => warnings.push(code),
    progress: () => {},
    isAborted: () => false,
    throwIfAborted: () => {}
  };
}

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:v="urn:schemas-microsoft-com:vml" ' +
  'xmlns:o="urn:schemas-microsoft-com:office:office"';

const RT = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

function makeFiles(documentXml: string, extras: Record<string, string | Uint8Array> = {}): Record<string, string | Uint8Array> {
  return {
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="${RT}/officeDocument" Target="word/document.xml"/>
</Relationships>`,
    "word/document.xml": documentXml,
    "word/styles.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${NS}></w:styles>`,
    "word/_rels/document.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`,
    ...extras
  };
}

function parse(files: Record<string, string | Uint8Array>, warnings: string[] = []): DocDocument {
  const zip = new ZipArchive(toArrayBuffer(buildZip(files)), DEFAULT_LIMITS);
  return parseDocx(zip, createCtx(warnings));
}

function makeDoc(blocks: DocBlock[], over: Partial<DocDocument> = {}): DocDocument {
  return {
    format: "docx",
    pageWidthPx: 700,
    pageHeightPx: 1000,
    marginTopPx: 50,
    marginBottomPx: 50,
    marginLeftPx: 59,
    marginRightPx: 59,
    blocks,
    assets: {},
    ...over
  };
}

describe("docx：公文版式解析", () => {
  it("rPr 的字符缩放 w:w、字间距 w:spacing、垂直偏移 w:position 与 pPr 的 w:tabs", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS}><w:body>
<w:p>
  <w:pPr>
    <w:tabs>
      <w:tab w:val="right" w:pos="8731"/>
      <w:tab w:val="clear" w:pos="100"/>
    </w:tabs>
  </w:pPr>
  <w:r><w:rPr>
    <w:rFonts w:ascii="方正美黑_GBK" w:eastAsia="方正美黑_GBK"/>
    <w:b/><w:color w:val="FF0000"/><w:sz w:val="142"/>
    <w:w w:val="50"/><w:spacing w:val="-20"/><w:position w:val="-8"/>
  </w:rPr><w:t>红头</w:t></w:r>
  <w:r><w:tab/></w:r>
  <w:r><w:t>尾</w:t></w:r>
</w:p>
<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="2154" w:right="1587" w:bottom="1871" w:left="1587"/></w:sectPr>
</w:body></w:document>`;
    const doc = parse(makeFiles(xml));
    const p = doc.blocks[0] as DocParagraph;
    expect(p.tabs).toHaveLength(1);
    expect(p.tabs![0].val).toBe("right");
    expect(p.tabs![0].posPx).toBeCloseTo(twipToPx(8731), 3);
    const run = p.runs[0];
    expect(run.charScalePct).toBe(50);
    expect(run.letterSpacingTwips).toBe(-20);
    expect(run.vertOffsetPt).toBe(-4);
    expect(run.fontCjk).toBe("方正美黑_GBK");
    expect(run.sizePt).toBe(71);
    expect(run.color).toBe("#ff0000");
  });

  it("tblW auto + 固定布局时列宽取首行 tcW（窄「码」框不再撑满整行）", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS}><w:body>
<w:tbl>
  <w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblLayout w:type="fixed"/></w:tblPr>
  <w:tblGrid><w:gridCol w:w="8732"/></w:tblGrid>
  <w:tr><w:tc>
    <w:tcPr>
      <w:tcW w:w="900" w:type="dxa"/>
      <w:tcBorders>
        <w:top w:val="single" w:sz="8" w:color="000000"/>
        <w:left w:val="single" w:sz="8" w:color="000000"/>
        <w:bottom w:val="single" w:sz="8" w:color="000000"/>
        <w:right w:val="single" w:sz="8" w:color="000000"/>
      </w:tcBorders>
    </w:tcPr>
    <w:p><w:r><w:rPr><w:sz w:val="16"/></w:rPr><w:t>码</w:t></w:r></w:p>
  </w:tc></w:tr>
</w:tbl>
<w:tbl>
  <w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr>
  <w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid>
  <w:tr><w:tc><w:tcPr><w:tcW w:w="6000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>宽表</w:t></w:r></w:p></w:tc></w:tr>
</w:tbl>
<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="2154" w:right="1587" w:bottom="1871" w:left="1587"/></w:sectPr>
</w:body></w:document>`;
    const doc = parse(makeFiles(xml));
    const narrow = doc.blocks[0] as DocTable;
    expect(narrow.colWidthsPx).toHaveLength(1);
    expect(narrow.colWidthsPx[0]).toBeCloseTo(twipToPx(900), 3);
    expect(narrow.fixedLayout).toBe(true);
    const wide = doc.blocks[1] as DocTable;
    expect(wide.colWidthsPx[0]).toBeCloseTo(twipToPx(6000), 3);
    expect(wide.fixedLayout).toBeUndefined();
  });

  it("numbering 级别缩进覆盖样式继承的 ind，段落直接 ind 仍优先", () => {
    const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${NS}>
  <w:style w:type="paragraph" w:default="1" w:styleId="a0">
    <w:name w:val="Normal"/><w:rPr><w:sz w:val="22"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="afd">
    <w:name w:val="List Paragraph"/><w:basedOn w:val="a0"/>
    <w:pPr><w:ind w:left="720"/></w:pPr>
  </w:style>
</w:styles>`;
    const numbering = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering ${NS}>
  <w:abstractNum w:abstractNumId="13">
    <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:pPr><w:ind w:left="241" w:hanging="360"/></w:pPr></w:lvl>
    <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2"/><w:pPr><w:ind w:left="420" w:hanging="420"/></w:pPr></w:lvl>
  </w:abstractNum>
  <w:num w:numId="15"><w:abstractNumId w:val="13"/></w:num>
</w:numbering>`;
    const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS}><w:body>
<w:p>
  <w:pPr><w:pStyle w:val="afd"/><w:numPr><w:ilvl w:val="1"/><w:numId w:val="15"/></w:numPr></w:pPr>
  <w:r><w:t>继承样式缩进</w:t></w:r>
</w:p>
<w:p>
  <w:pPr><w:pStyle w:val="afd"/><w:numPr><w:ilvl w:val="1"/><w:numId w:val="15"/></w:numPr><w:ind w:left="900" w:firstLine="120"/></w:pPr>
  <w:r><w:t>直接缩进覆盖</w:t></w:r>
</w:p>
<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="2154" w:right="1587" w:bottom="1871" w:left="1587"/></w:sectPr>
</w:body></w:document>`;
    const doc = parse(makeFiles(xml, { "word/styles.xml": styles, "word/numbering.xml": numbering }));
    const first = doc.blocks[0] as DocParagraph;
    expect(first.list).toBeDefined();
    expect(first.marginLeftPx).toBeCloseTo(twipToPx(420), 2);
    expect(first.firstLinePx).toBeCloseTo(-twipToPx(420), 2);
    const direct = doc.blocks[1] as DocParagraph;
    expect(direct.list).toBeDefined();
    expect(direct.marginLeftPx).toBeCloseTo(twipToPx(900), 2);
    expect(direct.firstLinePx).toBeCloseTo(twipToPx(120), 2);
  });

  it("固定布局超宽表格按 tblGrid 原列宽排版（不按版心等比缩放）", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS}><w:body>
<w:tbl>
  <w:tblPr><w:tblW w:w="10000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>
  <w:tblGrid><w:gridCol w:w="6000"/><w:gridCol w:w="4000"/></w:tblGrid>
  <w:tr>
    <w:tc><w:tcPr><w:tcW w:w="6000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>甲</w:t></w:r></w:p></w:tc>
    <w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>乙</w:t></w:r></w:p></w:tc>
  </w:tr>
</w:tbl>
<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="2154" w:right="1587" w:bottom="1871" w:left="1587"/></w:sectPr>
</w:body></w:document>`;
    const doc = parse(makeFiles(xml));
    const table = doc.blocks[0] as DocTable;
    expect(table.fixedLayout).toBe(true);
    expect(table.colWidthsPx[0]).toBeCloseTo(twipToPx(6000), 2);
    expect(table.colWidthsPx[1]).toBeCloseTo(twipToPx(4000), 2);
    // 版心宽 700 - 59 - 59 = 582 < 表格总宽 666.67：固定布局不缩放，第二列从 59 + 400 起
    const res = layoutDocument(makeDoc([table]));
    const texts = res.pages[0].items.filter((it): it is LayoutTextItem => it.kind === "text");
    const a = texts.find(it => it.text === "甲")!;
    const b = texts.find(it => it.text === "乙")!;
    expect(a.x).toBeCloseTo(59 + 7.2, 1);
    expect(b.x).toBeCloseTo(59 + twipToPx(6000) + 7.2, 1);
  });

  it("复杂域与 fldSimple 的 PAGE 域标记 pageField，并按页替换为实际页码", () => {
    const footer1 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr ${NS}><w:p>
  <w:pPr><w:jc w:val="right"/></w:pPr>
  <w:r><w:rPr><w:b/><w:sz w:val="28"/></w:rPr><w:t xml:space="preserve">— </w:t></w:r>
  <w:r><w:fldChar w:fldCharType="begin"/></w:r>
  <w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>
  <w:r><w:fldChar w:fldCharType="separate"/></w:r>
  <w:r><w:rPr><w:b/><w:sz w:val="28"/></w:rPr><w:t>1</w:t></w:r>
  <w:r><w:fldChar w:fldCharType="end"/></w:r>
  <w:r><w:rPr><w:b/><w:sz w:val="28"/></w:rPr><w:t xml:space="preserve"> —</w:t></w:r>
</w:p></w:ftr>`;
    const footer2 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr ${NS}><w:p>
  <w:pPr><w:jc w:val="left"/></w:pPr>
  <w:fldSimple w:instr=" PAGE ">
    <w:r><w:rPr><w:b/><w:sz w:val="28"/></w:rPr><w:t>1</w:t></w:r>
  </w:fldSimple>
</w:p></w:ftr>`;
    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS}><w:body>
<w:p><w:r><w:t>第一页</w:t></w:r></w:p>
<w:p><w:r><w:br w:type="page"/></w:r></w:p>
<w:p><w:r><w:t>第二页</w:t></w:r></w:p>
<w:sectPr>
  <w:footerReference w:type="default" r:id="rId9"/>
  <w:footerReference w:type="even" r:id="rId10"/>
  <w:pgSz w:w="12240" w:h="15840"/>
  <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720"/>
</w:sectPr>
</w:body></w:document>`;
    const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId9" Type="${RT}/footer" Target="footer1.xml"/>
  <Relationship Id="rId10" Type="${RT}/footer" Target="footer2.xml"/>
</Relationships>`;
    const settings = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings ${NS}><w:evenAndOddHeaders/></w:settings>`;
    const doc = parse(
      makeFiles(documentXml, {
        "word/footer1.xml": footer1,
        "word/footer2.xml": footer2,
        "word/settings.xml": settings,
        "word/_rels/document.xml.rels": rels
      })
    );
    expect(doc.sections?.[0]?.facingPages).toBe(true);
    const defRuns = (doc.sections?.[0]?.footerDefault?.blocks[0] as DocParagraph).runs;
    const pageRun = defRuns.find(r => r.pageField === "PAGE");
    expect(pageRun?.text).toBe("1");
    expect(defRuns.filter(r => r.pageField === "PAGE")).toHaveLength(1);
    const evenRuns = (doc.sections?.[0]?.footerEven?.blocks[0] as DocParagraph).runs;
    expect(evenRuns.find(r => r.pageField === "PAGE")?.text).toBe("1");

    const layout = layoutDocument(doc);
    expect(layout.pages).toHaveLength(2);
    const footerTexts = (pi: number): LayoutTextItem[] =>
      layout.pages[pi].items.filter(
        (it): it is LayoutTextItem => it.kind === "text" && it.y > layout.pageHeightPx - 200
      );
    const p1 = footerTexts(0).map(it => it.text).join("");
    const p2 = footerTexts(1).map(it => it.text).join("");
    expect(p1).toContain("1");
    expect(p1).not.toContain("2");
    expect(p2).toContain("2");
    expect(p2).not.toContain("1");
    // 奇数页右对齐、偶数页左对齐
    const p1x = Math.min(...footerTexts(0).map(it => it.x));
    const p2x = Math.min(...footerTexts(1).map(it => it.x));
    expect(p2x).toBeCloseTo(twipToPx(1440), 1);
    expect(p1x).toBeGreaterThan(p2x + 200);
  });

  it("VML：绝对定位文本框（五角星）与 v:line（红线）解析为浮动对象与线条", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS}><w:body>
<w:p>
  <w:pPr><w:spacing w:before="0" w:after="0" w:line="600" w:lineRule="exact"/></w:pPr>
  <w:r><w:pict>
    <v:shape id="HongtouStar" style="position:absolute;left:0;text-align:left;margin-left:201.6pt;margin-top:0;width:30.0pt;height:30.0pt;z-index:251669504" filled="f" stroked="f">
      <v:textbox inset="0,0,0,0">
        <w:txbxContent><w:p>
          <w:pPr><w:spacing w:before="0" w:after="0" w:line="600" w:lineRule="exact"/><w:jc w:val="center"/></w:pPr>
          <w:r><w:rPr><w:rFonts w:ascii="宋体" w:eastAsia="宋体"/><w:b/><w:color w:val="FF0000"/><w:sz w:val="60"/></w:rPr><w:t>★</w:t></w:r>
        </w:p></w:txbxContent>
      </v:textbox>
    </v:shape>
    <v:line id="L" style="position:absolute;left:0;text-align:left;z-index:251668480" from="0,15.0pt" to="198.45pt,15.0pt" strokecolor="red" strokeweight="3pt"/>
    <v:line id="R" style="position:absolute;left:0;text-align:left;z-index:251670528" from="234.75pt,15.0pt" to="433.2pt,15.0pt" strokecolor="red" strokeweight="3pt"/>
  </w:pict></w:r>
</w:p>
<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="2154" w:right="1587" w:bottom="1871" w:left="1587" w:header="850" w:footer="850"/></w:sectPr>
</w:body></w:document>`;
    const doc = parse(makeFiles(xml));
    const p = doc.blocks[0] as DocParagraph;
    const tbRun = p.runs.find(r => r.textbox);
    const tb = tbRun?.textbox;
    expect(tb?.float).toBeDefined();
    expect(tb?.float?.xPx).toBeCloseTo(ptToPx(201.6), 2);
    expect(tb?.float?.yPx).toBe(0);
    expect(tb?.float?.wrap).toBe("none");
    expect(tb?.float?.relativeH).toBe("column");
    expect(tb?.float?.relativeV).toBe("paragraph");
    expect(tb?.w).toBeCloseTo(ptToPx(30), 2);
    expect(tb?.h).toBeCloseTo(ptToPx(30), 2);
    expect(tb?.paddingPx).toEqual([0, 0, 0, 0]);
    expect(((tb?.blocks[0] as DocParagraph).runs.map(r => r.text).join(""))).toBe("★");

    const vlines = p.runs.filter(r => r.vline).map(r => r.vline!);
    expect(vlines).toHaveLength(2);
    expect(vlines[0].x1Px).toBe(0);
    expect(vlines[0].y1Px).toBeCloseTo(ptToPx(15), 3);
    expect(vlines[0].x2Px).toBeCloseTo(ptToPx(198.45), 2);
    expect(vlines[0].color).toBe("red");
    expect(vlines[0].widthPx).toBeCloseTo(ptToPx(3), 3);
    expect(vlines[1].x1Px).toBeCloseTo(ptToPx(234.75), 2);
    expect(vlines[1].x2Px).toBeCloseTo(ptToPx(433.2), 2);
    expect(vlines[1].float.z).toBe(251670528);

    const layout = layoutDocument(doc);
    const page = layout.pages[0];
    const lines = page.items.filter((it): it is LayoutLineItem => it.kind === "line");
    expect(lines).toHaveLength(2);
    const contentLeft = twipToPx(1587);
    const top = twipToPx(2154);
    expect(lines[0].x1).toBeCloseTo(contentLeft, 1);
    expect(lines[0].y1).toBeCloseTo(top + ptToPx(15), 1);
    expect(lines[0].x2).toBeCloseTo(contentLeft + ptToPx(198.45), 1);
    expect(lines[0].width).toBeCloseTo(ptToPx(3), 2);
    expect(lines[0].color).toBe("red");
    const box = page.items.find((it): it is LayoutTextBoxItem => it.kind === "textbox");
    expect(box).toBeDefined();
    expect(box!.x).toBeCloseTo(contentLeft + ptToPx(201.6), 1);
    expect(box!.y).toBeCloseTo(top, 1);
    const star = box!.items.find((it): it is LayoutTextItem => it.kind === "text" && it.text === "★");
    expect(star).toBeDefined();
    expect(star!.color).toBe("#ff0000");
    expect(star!.sizePx).toBeCloseTo(ptToPx(30), 1);
  });
});

describe("layout：字符缩放/间距/偏移、行尾空白、制表位", () => {
  it("红头字符缩放 50% + 负字间距 + 下移 4pt：单行不折行且宽度符合预期", () => {
    const layout = layoutDocument(
      makeDoc([
        {
          kind: "paragraph",
          align: "center",
          lineSpacingPt: 80,
          runs: [
            {
              text: "中共河南省纪委办公厅文件",
              sizePt: 71,
              color: "#ff0000",
              fontCjk: "方正美黑_GBK",
              bold: true,
              charScalePct: 50,
              letterSpacingTwips: -20,
              vertOffsetPt: -4
            }
          ]
        }
      ])
    );
    const items = layout.pages[0].items.filter((it): it is LayoutTextItem => it.kind === "text");
    expect(items).toHaveLength(1);
    expect(items[0].text).toBe("中共河南省纪委办公厅文件");
    expect(items[0].scaleX).toBeCloseTo(0.5, 5);
    expect(items[0].letterSpacingPx).toBeCloseTo(twipToPx(-20), 5);
    expect(items[0].fontFamily).toContain("方正美黑_GBK");
    expect(items[0].fontFamily).toContain("SimHei");
    // 12 字 × 字宽px × 0.5 + 12 × 字间距
    const charW = measureText("中", { fontFamily: items[0].fontFamily, fontSizePx: ptToPx(71), bold: true });
    const expectedW = 12 * charW * 0.5 + 12 * twipToPx(-20);
    expect(items[0].w).toBeCloseTo(expectedW, 1);
    expect(items[0].w).toBeLessThan(582);
    // w:position=-8（half-point）→ 下移 4pt
    expect(items[0].y).toBeCloseTo(50 + ptToPx(4), 2);
  });

  it("右对齐忽略行尾全角空格，落款与日期贴齐右边界", () => {
    const charW = ptToPx(16);
    const layout = layoutDocument(
      makeDoc([
        { kind: "paragraph", align: "right", runs: [{ text: "落款　　", sizePt: 16, color: "#000000" }] },
        { kind: "paragraph", align: "right", runs: [{ text: "　　2026年11月5日　　", sizePt: 16, color: "#000000" }] }
      ])
    );
    const items = layout.pages[0].items.filter((it): it is LayoutTextItem => it.kind === "text");
    const sign = items.find(it => it.text === "落款　　");
    expect(sign).toBeDefined();
    // 右侧内容「落款」右缘贴齐版心右边界 59+582=641
    expect(sign!.x + 2 * charW).toBeCloseTo(641, 1);
    const dateItem = items.find(it => it.text.includes("2026"))!;
    expect(dateItem).toBeDefined();
    // 日期行可能因中西文自动间距拆为多个片段：取该行全部片段
    const dateItems = items.filter(it => Math.abs(it.y - dateItem.y) < 0.5).sort((a, b) => a.x - b.x);
    expect(dateItems.map(it => it.text).join("")).toBe("　　2026年11月5日　　");
    const last = dateItems[dateItems.length - 1];
    const first = dateItems[0];
    // 日期行行尾 2 个全角空格不参与对齐
    expect(last.x + last.w - 2 * charW).toBeCloseTo(641, 1);
    // 行首全角空格保留
    expect(first.text.startsWith("　　")).toBe(true);
  });

  it("右制表位把印发行日期对齐到 tab stop", () => {
    const charW = ptToPx(14);
    const layout = layoutDocument(
      makeDoc([
        {
          kind: "paragraph",
          align: "left",
          tabs: [{ posPx: 582, val: "right" }],
          runs: [{ text: "　中共河南省纪委办公厅\t2026年11月5日印发　", sizePt: 14, color: "#000000" }]
        }
      ])
    );
    const items = layout.pages[0].items.filter((it): it is LayoutTextItem => it.kind === "text");
    const dateItem = items.find(it => it.text.includes("2026"))!;
    expect(dateItem).toBeDefined();
    const lineItems = items.filter(it => Math.abs(it.y - dateItem.y) < 0.5).sort((a, b) => a.x - b.x);
    expect(dateItem.text).not.toContain("\t");
    const joined = lineItems.map(it => it.text).join("");
    expect(joined).toContain("2026年11月5日印发");
    // 日期内容（不含行尾 1 个全角空格）右缘对齐 8731 twips 制表位（≈582px，相对版心左 59）
    const last = lineItems[lineItems.length - 1];
    expect(last.x + last.w - charW).toBeCloseTo(59 + 582, 1);
    const pre = items.find(it => it.text.includes("中共河南省纪委办公厅"));
    expect(pre).toBeDefined();
    expect(pre!.x).toBeCloseTo(59, 1);
  });
});
