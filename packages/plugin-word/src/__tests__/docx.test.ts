import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, ZipArchive, ptToPx, twipToPx, type ParseContext } from "@open-loom.com/fileviewer-core";
import { buildCfb } from "../../../../test-utils/cfb-writer";
import { buildZip } from "../../../../test-utils/zip-builder";
import { detectWord, parseDocument } from "../parse";
import { parseDocx } from "../docx/parse";
import { layoutDocument, type LayoutImageItem, type LayoutTextBoxItem, type LayoutTextItem } from "../layout";
import type { DocParagraph, DocTable, DocDocument } from "../model";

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

const PNG_1X1 = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="),
  c => c.charCodeAt(0)
);

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const NS =
  `${W} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ` +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"';

const REL_NS = 'xmlns="http://schemas.openxmlformats.org/package/2006/relationships"';
const RT = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${W}>
  <w:docDefaults>
    <w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="宋体"/><w:sz w:val="21"/><w:color w:val="333333"/></w:rPr></w:rPrDefault>
    <w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:pPr><w:jc w:val="left"/></w:pPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="2F5496"/><w:sz w:val="36"/></w:rPr>
  </w:style>
  <w:style w:type="character" w:styleId="Emph">
    <w:name w:val="Emph"/>
    <w:rPr><w:i/><w:color w:val="C00000"/></w:rPr>
  </w:style>
  <w:style w:type="table" w:styleId="TableGrid">
    <w:name w:val="Table Grid"/>
    <w:tblPr>
      <w:tblBorders>
        <w:top w:val="single" w:sz="4" w:space="0" w:color="7F7F7F"/>
        <w:left w:val="single" w:sz="4" w:space="0" w:color="7F7F7F"/>
        <w:bottom w:val="single" w:sz="4" w:space="0" w:color="7F7F7F"/>
        <w:right w:val="single" w:sz="4" w:space="0" w:color="7F7F7F"/>
        <w:insideH w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>
        <w:insideV w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>
      </w:tblBorders>
      <w:tblCellMar>
        <w:top w:w="60" w:type="dxa"/><w:left w:w="108" w:type="dxa"/>
        <w:bottom w:w="60" w:type="dxa"/><w:right w:w="108" w:type="dxa"/>
      </w:tblCellMar>
    </w:tblPr>
  </w:style>
</w:styles>`;

const NUMBERING = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering ${W}>
  <w:abstractNum w:abstractNumId="0">
    <w:lvl w:ilvl="0">
      <w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/>
      <w:pPr><w:ind w:left="420" w:hanging="420"/></w:pPr>
    </w:lvl>
  </w:abstractNum>
  <w:abstractNum w:abstractNumId="1">
    <w:lvl w:ilvl="0">
      <w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>
      <w:pPr><w:ind w:left="420" w:firstLine="0"/></w:pPr>
    </w:lvl>
  </w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
  <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;

const HEADER = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr ${W}><w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:rPr><w:sz w:val="16"/></w:rPr><w:t>页眉：OpenLoom FileViewer 测试文档</w:t></w:r></w:p></w:hdr>`;

const FOOTER = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr ${W}><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>第 1 页 · 页脚</w:t></w:r></w:p></w:ftr>`;

const DOCUMENT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS}>
<w:body>
  <w:p>
    <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
    <w:r><w:t>第一章 文档概览</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:ind w:left="720"/></w:pPr>
    <w:r><w:t>要点 A</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>
    <w:r><w:t>要点 B</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr>
    <w:r><w:t>编号甲</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr>
    <w:r><w:t>编号乙</w:t></w:r>
  </w:p>
  <w:p>
    <w:r><w:rPr><w:b/><w:color w:val="FF0000"/><w:sz w:val="28"/></w:rPr><w:t>直接格式粗体红字</w:t></w:r>
    <w:r><w:t xml:space="preserve"> 普通文字 </w:t></w:r>
    <w:r><w:rPr><w:rStyle w:val="Emph"/></w:rPr><w:t>强调</w:t></w:r>
    <w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:t>上标</w:t></w:r>
  </w:p>
  <w:p>
    <w:hyperlink r:id="rId5"><w:r><w:t>OpenLoom FileViewer 官网</w:t></w:r></w:hyperlink>
    <w:r><w:br w:type="page"/></w:r>
    <w:r><w:t>分页后的段落</w:t></w:r>
  </w:p>
  <w:tbl>
    <w:tblPr>
      <w:tblStyle w:val="TableGrid"/>
      <w:tblW w:w="9360" w:type="dxa"/>
    </w:tblPr>
    <w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/><w:gridCol w:w="3360"/></w:tblGrid>
    <w:tr>
      <w:trPr><w:trHeight w:val="480"/></w:trPr>
      <w:tc>
        <w:tcPr><w:tcW w:w="6000" w:type="dxa"/><w:gridSpan w:val="2"/><w:shd w:val="clear" w:color="auto" w:fill="D9E2F3"/><w:vAlign w:val="center"/></w:tcPr>
        <w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>合并表头</w:t></w:r></w:p>
      </w:tc>
      <w:tc>
        <w:tcPr><w:tcW w:w="3360" w:type="dxa"/><w:vMerge w:val="restart"/></w:tcPr>
        <w:p><w:r><w:t>纵向合并</w:t></w:r></w:p>
      </w:tc>
    </w:tr>
    <w:tr>
      <w:tc>
        <w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>
        <w:p><w:r><w:t>甲</w:t></w:r></w:p>
      </w:tc>
      <w:tc>
        <w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>
        <w:p><w:r><w:t>乙</w:t></w:r></w:p>
      </w:tc>
      <w:tc>
        <w:tcPr><w:tcW w:w="3360" w:type="dxa"/><w:vMerge/></w:tcPr>
        <w:p/>
      </w:tc>
    </w:tr>
  </w:tbl>
  <w:p>
    <w:r>
      <w:drawing>
        <wp:inline distT="0" distB="0" distL="0" distR="0">
          <wp:extent cx="1905000" cy="952500"/>
          <wp:docPr id="1" name="图片 1" descr="示例图片"/>
          <a:graphic>
            <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
              <pic:pic>
                <pic:nvPicPr><pic:cNvPr id="0" name="image1.png"/><pic:cNvPicPr/></pic:nvPicPr>
                <pic:blipFill><a:blip r:embed="rId6"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
                <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1905000" cy="952500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
              </pic:pic>
            </a:graphicData>
          </a:graphic>
        </wp:inline>
      </w:drawing>
    </w:r>
  </w:p>
  <w:p>
    <w:r>
      <w:drawing>
        <wp:inline>
          <wp:extent cx="2857500" cy="1714500"/>
          <wp:docPr id="2" name="图表 1"/>
          <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"/></a:graphic>
        </wp:inline>
      </w:drawing>
    </w:r>
    <w:r><w:footnoteReference w:id="1"/></w:r>
    <w:r><w:object/></w:r>
  </w:p>
  <w:sectPr>
    <w:headerReference w:type="default" r:id="rId3"/>
    <w:footerReference w:type="default" r:id="rId4"/>
    <w:pgSz w:w="12240" w:h="15840"/>
    <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1800" w:header="720" w:footer="720" w:gutter="0"/>
  </w:sectPr>
</w:body>
</w:document>`;

const DOC_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships ${REL_NS}>
  <Relationship Id="rId1" Type="${RT}/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="${RT}/numbering" Target="numbering.xml"/>
  <Relationship Id="rId3" Type="${RT}/header" Target="header1.xml"/>
  <Relationship Id="rId4" Type="${RT}/footer" Target="footer1.xml"/>
  <Relationship Id="rId5" Type="${RT}/hyperlink" Target="https://example.com/" TargetMode="External"/>
  <Relationship Id="rId6" Type="${RT}/image" Target="media/image1.png"/>
  <Relationship Id="rId7" Type="${RT}/theme" Target="theme/theme1.xml"/>
</Relationships>`;

const THEME = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Test">
  <a:themeElements>
    <a:clrScheme name="Test">
      <a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>
      <a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
      <a:accent1><a:srgbClr val="4472C4"/></a:accent1>
    </a:clrScheme>
  </a:themeElements>
</a:theme>`;

function makeDocxFiles(): Record<string, string | Uint8Array> {
  return {
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships ${REL_NS}>
  <Relationship Id="rId1" Type="${RT}/officeDocument" Target="word/document.xml"/>
</Relationships>`,
    "word/document.xml": DOCUMENT,
    "word/styles.xml": STYLES,
    "word/numbering.xml": NUMBERING,
    "word/_rels/document.xml.rels": DOC_RELS,
    "word/header1.xml": HEADER,
    "word/footer1.xml": FOOTER,
    "word/theme/theme1.xml": THEME,
    "word/media/image1.png": PNG_1X1
  };
}

function parseSample(warnings: string[] = []): { doc: DocDocument; zip: ZipArchive } {
  const zip = new ZipArchive(toArrayBuffer(buildZip(makeDocxFiles())), DEFAULT_LIMITS);
  const doc = parseDocx(zip, createCtx(warnings));
  return { doc, zip };
}

function paraText(p: DocParagraph): string {
  return p.runs.map(r => r.text).join("");
}

describe("detectWord / parseDocument 分发", () => {
  it("识别 docx（ZIP 内含 word/document.xml）", () => {
    const buf = toArrayBuffer(buildZip(makeDocxFiles()));
    expect(detectWord(buf)).toBe(100);
  });

  it("非 Office 数据返回 0", () => {
    const buf = toArrayBuffer(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
    expect(detectWord(buf)).toBe(0);
  });

  it("无 word/document.xml 的 ZIP：不支持格式错误码", () => {
    const buf = toArrayBuffer(buildZip({ "a.txt": "hello" }));
    expect(detectWord(buf)).toBe(0);
    try {
      parseDocument(buf, createCtx());
      throw new Error("应抛出错误");
    } catch (err) {
      expect((err as { code?: string }).code).toBe("UNSUPPORTED_FORMAT");
    }
  });

  it("document.xml 缺少 body：CORRUPT", () => {
    const buf = toArrayBuffer(
      buildZip({
        "word/document.xml": `<?xml version="1.0"?><w:document ${W}><w:nothing/></w:document>`
      })
    );
    try {
      parseDocument(buf, createCtx());
      throw new Error("应抛出错误");
    } catch (err) {
      expect((err as { code?: string }).code).toBe("CORRUPT");
    }
  });

  it("CFB 含 EncryptedPackage：ENCRYPTED", () => {
    const cfb = buildCfb([
      { name: "EncryptedPackage", data: new Uint8Array(4096) },
      { name: "EncryptionInfo", data: new Uint8Array(64) }
    ]);
    const buf = toArrayBuffer(cfb);
    try {
      parseDocument(buf, createCtx());
      throw new Error("应抛出错误");
    } catch (err) {
      expect((err as { code?: string }).code).toBe("ENCRYPTED");
    }
  });
});

describe("parseDocx：段落与样式继承", () => {
  it("docx 解析成功并带出页面设置", () => {
    const { doc } = parseSample();
    expect(doc.format).toBe("docx");
    expect(doc.pageWidthPx).toBeCloseTo(twipToPx(12240), 1);
    expect(doc.pageHeightPx).toBeCloseTo(twipToPx(15840), 1);
    expect(doc.marginTopPx).toBeCloseTo(96, 1);
    expect(doc.marginLeftPx).toBeCloseTo(twipToPx(1800), 1);
    expect(doc.marginRightPx).toBeCloseTo(96, 1);
  });

  it("标题样式继承：docDefaults → Heading1(Normal) → 直接格式", () => {
    const { doc } = parseSample();
    const h = doc.blocks[0] as DocParagraph;
    expect(h.kind).toBe("paragraph");
    expect(h.styleId).toBe("Heading1");
    expect(h.align).toBe("left"); // 继承 Normal
    expect(h.spaceBeforePt).toBe(12); // 240 twips
    expect(h.spaceAfterPt).toBe(6); // 120 twips（覆盖 docDefaults 的 160）
    expect(h.lineSpacing).toBeCloseTo(259 / 240, 3);
    expect(h.runs[0].bold).toBe(true);
    expect(h.runs[0].sizePt).toBe(18);
    expect(h.runs[0].color).toBe("#2f5496");
    expect(h.runs[0].font).toBe("Calibri");
    expect(h.runs[0].fontCjk).toBe("宋体");
    expect(h.runs[0].text).toBe("第一章 文档概览");
  });

  it("默认段落继承 Normal / docDefaults", () => {
    const { doc } = parseSample();
    const p = doc.blocks[5] as DocParagraph;
    const runs = p.runs;
    // 第一段 run：直接格式粗体红字 14pt
    expect(runs[0].text).toBe("直接格式粗体红字");
    expect(runs[0].bold).toBe(true);
    expect(runs[0].color).toBe("#ff0000");
    expect(runs[0].sizePt).toBe(14);
    // 第二段 run：继承 docDefaults 颜色与字号
    expect(runs[1].text).toBe(" 普通文字 ");
    expect(runs[1].bold).toBeUndefined();
    expect(runs[1].color).toBe("#333333");
    expect(runs[1].sizePt).toBe(10.5);
    // 字符样式 Emph
    expect(runs[2].text).toBe("强调");
    expect(runs[2].italic).toBe(true);
    expect(runs[2].color).toBe("#c00000");
    // 上标
    expect(runs[3].text).toBe("上标");
    expect(runs[3].baseline).toBe("super");
  });

  it("列表：项目符号与有序编号递增", () => {
    const { doc } = parseSample();
    const b1 = doc.blocks[1] as DocParagraph;
    const b2 = doc.blocks[2] as DocParagraph;
    const n1 = doc.blocks[3] as DocParagraph;
    const n2 = doc.blocks[4] as DocParagraph;
    expect(b1.list?.char).toBe("•");
    expect(b2.list?.char).toBe("•");
    expect(b1.marginLeftPx).toBeCloseTo(twipToPx(720), 1); // 直接缩进覆盖编号级别
    expect(b2.marginLeftPx).toBeCloseTo(twipToPx(420), 1); // 未指定则取 lvl 缩进
    expect(b2.firstLinePx).toBeCloseTo(-twipToPx(420), 1);
    expect(n1.list?.number).toBe("1.");
    expect(n2.list?.number).toBe("2.");
    expect(n1.firstLinePx).toBe(0);
  });

  it("超链接与分页符", () => {
    const { doc } = parseSample();
    const p = doc.blocks[6] as DocParagraph;
    const linkRun = p.runs.find(r => r.link);
    expect(linkRun?.text).toBe("OpenLoom FileViewer 官网");
    expect(linkRun?.link).toBe("https://example.com/");
    expect(p.runs.some(r => r.text.includes("\f"))).toBe(true);
    expect(p.runs.some(r => r.text.includes("分页后的段落"))).toBe(true);
  });
});

describe("parseDocx：表格", () => {
  it("列宽、行高、合并单元格与底纹/垂直对齐", () => {
    const { doc } = parseSample();
    const table = doc.blocks[7] as DocTable;
    expect(table.kind).toBe("table");
    expect(table.colWidthsPx).toHaveLength(3);
    expect(table.colWidthsPx[0]).toBeCloseTo(twipToPx(3000), 1);
    expect(table.colWidthsPx[2]).toBeCloseTo(twipToPx(3360), 1);
    expect(table.widthPx).toBeCloseTo(twipToPx(9360), 1);
    expect(table.rows).toHaveLength(2);
    expect(table.rows[0].heightPx).toBeCloseTo(twipToPx(480), 1);
    const c0 = table.rows[0].cells[0];
    expect(c0.colSpan).toBe(2);
    expect(c0.fill).toBe("#d9e2f3");
    expect(c0.vAlign).toBe("center");
    expect((c0.blocks[0] as DocParagraph).align).toBe("center");
    expect((c0.blocks[0] as DocParagraph).runs[0].bold).toBe(true);
    const c1 = table.rows[0].cells[1];
    expect(c1.rowSpan).toBe(2);
    const r2 = table.rows[1].cells;
    expect(r2).toHaveLength(3);
    expect(r2[2].covered).toBe(true);
    expect(paraText(r2[0].blocks[0] as DocParagraph)).toBe("甲");
    expect(paraText(r2[1].blocks[0] as DocParagraph)).toBe("乙");
  });

  it("表格样式：边框与单元格边距", () => {
    const { doc } = parseSample();
    const table = doc.blocks[7] as DocTable;
    const b = table.borders!;
    expect(b.top?.color).toBe("#7f7f7f");
    expect(b.top?.widthPx).toBeCloseTo(ptToPx(0.5), 2); // sz=4 → 0.5pt
    expect(b.insideH?.color).toBe("#bfbfbf");
    expect(table.cellMarginPx).toBeCloseTo(twipToPx(108), 1);
  });
});

describe("parseDocx：图片、占位与告警", () => {
  it("内嵌图片注册到 assets", () => {
    const { doc } = parseSample();
    const pImg = doc.blocks[8] as DocParagraph;
    const img = pImg.runs.find(r => r.image)?.image;
    expect(img?.asset).toBe("img1");
    expect(img?.w).toBeCloseTo(200, 0);
    expect(img?.h).toBeCloseTo(100, 0);
    expect(img?.label).toBe("示例图片");
    const asset = doc.assets["img1"];
    expect(asset?.mime).toBe("image/png");
    expect(asset?.data!.length).toBe(PNG_1X1.length);
  });

  it("无引用的图表 / 脚注 / 嵌入对象降级为占位并给出对应 warn", () => {
    const warnings: string[] = [];
    const { doc } = parseSample(warnings);
    const p = doc.blocks[9] as DocParagraph;
    const chart = p.runs.find(r => r.image)?.image;
    expect(chart?.label).toContain("图表");
    expect(chart?.w).toBeCloseTo(300, 0);
    // 缺少 footnotes.xml：脚注引用按编号占位（不上标、不可点击），不再产生已废弃的 word.note 告警
    const note = p.runs.find(r => r.text.startsWith("[") && r.text.endsWith("]"));
    expect(note?.text).toBe("[1]");
    expect(note?.note).toBeUndefined();
    expect(p.runs.some(r => r.image?.label === "[嵌入对象]")).toBe(true);
    // 无 chart 关系的图表仅按占位展示，不再产生旧告警码 word.chart
    expect(warnings).not.toContain("word.chart");
    expect(warnings).not.toContain("word.note");
    expect(warnings).toContain("word.object");
    // 未使用的降级路径不应出现在 warn 中
    expect(warnings).not.toContain("word.styles");
    expect(warnings).not.toContain("word.header");
  });
});

/* ============================ 阶段 D：图表与 SmartArt ============================ */

describe("parseDocx：图表与 SmartArt", () => {
  const CHART_URI = "http://schemas.openxmlformats.org/drawingml/2006/chart";
  const DIAGRAM_URI = "http://schemas.openxmlformats.org/drawingml/2006/diagram";

  const CHART_DOCUMENT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS}>
<w:body>
  <w:p><w:r><w:t>图表与 SmartArt 示例</w:t></w:r></w:p>
  <w:p>
    <w:r><w:drawing><wp:inline>
      <wp:extent cx="2857500" cy="1714500"/>
      <wp:docPr id="1" name="图表 1"/>
      <a:graphic><a:graphicData uri="${CHART_URI}">
        <c:chart xmlns:c="${CHART_URI}" r:id="rId9"/>
      </a:graphicData></a:graphic>
    </wp:inline></w:drawing></w:r>
  </w:p>
  <w:p>
    <w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" relativeHeight="3">
      <wp:extent cx="1905000" cy="952500"/>
      <wp:docPr id="2" name="图表 2"/>
      <a:graphic><a:graphicData uri="${CHART_URI}">
        <c:chart xmlns:c="${CHART_URI}" r:id="rId12"/>
      </a:graphicData></a:graphic>
      <wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>
      <wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>
      <wp:wrapSquare wrapText="bothSides"/>
    </wp:anchor></w:drawing></w:r>
  </w:p>
  <w:p>
    <w:r><w:drawing><wp:inline>
      <wp:extent cx="1905000" cy="952500"/>
      <wp:docPr id="3" name="SmartArt 1"/>
      <a:graphic><a:graphicData uri="${DIAGRAM_URI}">
        <dgm:relIds xmlns:dgm="${DIAGRAM_URI}" r:dm="rId10"/>
      </a:graphicData></a:graphic>
    </wp:inline></w:drawing></w:r>
  </w:p>
  <w:sectPr>
    <w:pgSz w:w="12240" w:h="15840"/>
    <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720"/>
  </w:sectPr>
</w:body>
</w:document>`;

  const CHART_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="${CHART_URI}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:chart>
    <c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>季度销售趋势</a:t></a:r></a:p></c:rich></c:tx></c:title>
    <c:plotArea>
      <c:barChart>
        <c:barDir val="col"/><c:grouping val="clustered"/>
        <c:ser>
          <c:tx><c:v>一季度</c:v></c:tx>
          <c:spPr><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></c:spPr>
          <c:cat><c:strLit><c:ptCount val="3"/><c:pt idx="0"><c:v>Q1</c:v></c:pt><c:pt idx="1"><c:v>Q2</c:v></c:pt><c:pt idx="2"><c:v>Q3</c:v></c:pt></c:strLit></c:cat>
          <c:val><c:numLit><c:ptCount val="3"/><c:pt idx="0"><c:v>120</c:v></c:pt><c:pt idx="1"><c:v>180</c:v></c:pt><c:pt idx="2"><c:v>150</c:v></c:pt></c:numLit></c:val>
        </c:ser>
      </c:barChart>
      <c:catAx><c:axPos val="b"/></c:catAx>
      <c:valAx><c:axPos val="l"/><c:scaling><c:min val="0"/><c:max val="200"/></c:scaling><c:majorGridlines/></c:valAx>
    </c:plotArea>
    <c:legend><c:legendPos val="b"/></c:legend>
  </c:chart>
</c:chartSpace>`;

  const CHART_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships ${REL_NS}>
  <Relationship Id="rId1" Type="http://schemas.microsoft.com/office/2011/relationships/chartStyle" Target="style1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.microsoft.com/office/2011/relationships/chartColorStyle" Target="colors1.xml"/>
</Relationships>`;

  const CHART_STYLE_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cs:chartStyle xmlns:cs="http://schemas.microsoft.com/office/drawing/2012/chartStyle" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <cs:chartArea><cs:spPr><a:solidFill><a:srgbClr val="FFF7E6"/></a:solidFill></cs:spPr></cs:chartArea>
</cs:chartStyle>`;

  const CHART_COLORS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cs:colorStyle xmlns:cs="http://schemas.microsoft.com/office/drawing/2012/chartStyle" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <a:schemeClr val="accent1"/>
  <a:srgbClr val="FF8800"/>
</cs:colorStyle>`;

  const DATA_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<dgm:dataModel xmlns:dgm="${DIAGRAM_URI}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <dgm:ptLst>
    <dgm:pt modelId="0"><dgm:t><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>收集</a:t></a:r></a:p></dgm:t></dgm:pt>
    <dgm:pt modelId="1"><dgm:t><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>分析</a:t></a:r></a:p></dgm:t></dgm:pt>
  </dgm:ptLst>
</dgm:dataModel>`;

  const DRAWING_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<dsp:drawing xmlns:dsp="http://schemas.microsoft.com/office/drawing/2008/diagram" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <dsp:spTree>
    <dsp:grpSpPr/>
    <dsp:sp>
      <dsp:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="476250"/></a:xfrm><a:solidFill><a:srgbClr val="DCE6F5"/></a:solidFill></dsp:spPr>
      <dsp:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="1200"/><a:t>收集</a:t></a:r></a:p></dsp:txBody>
    </dsp:sp>
    <dsp:sp>
      <dsp:spPr><a:xfrm><a:off x="952500" y="0"/><a:ext cx="952500" cy="476250"/></a:xfrm><a:solidFill><a:srgbClr val="FBE9D7"/></a:solidFill></dsp:spPr>
      <dsp:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="1200"/><a:t>分析</a:t></a:r></a:p></dsp:txBody>
    </dsp:sp>
  </dsp:spTree>
</dsp:drawing>`;

  function chartDocRels(withDrawing: boolean): string {
    const extra = [
      `<Relationship Id="rId9" Type="${RT}/chart" Target="charts/chart1.xml"/>`,
      `<Relationship Id="rId10" Type="${RT}/diagramData" Target="diagrams/data1.xml"/>`,
      ...(withDrawing ? [`<Relationship Id="rId11" Type="${RT}/diagramDrawing" Target="diagrams/drawing1.xml"/>`] : []),
      `<Relationship Id="rId12" Type="${RT}/chart" Target="charts/chart1.xml"/>`
    ].join("\n  ");
    return DOC_RELS.replace("</Relationships>", `  ${extra}\n</Relationships>`);
  }

  function parseChartFiles(overrides: Record<string, string | Uint8Array>, warnings: string[] = []): DocDocument {
    const files = { ...makeDocxFiles(), ...overrides };
    const zip = new ZipArchive(toArrayBuffer(buildZip(files)), DEFAULT_LIMITS);
    return parseDocx(zip, createCtx(warnings));
  }

  it("内嵌/浮动图表经 chart 关系解析为 ChartSpec，并回填 chartStyle/chartColorStyle 部件", () => {
    const warnings: string[] = [];
    const doc = parseChartFiles(
      {
        "word/document.xml": CHART_DOCUMENT,
        "word/_rels/document.xml.rels": chartDocRels(true),
        "word/charts/chart1.xml": CHART_XML,
        "word/charts/_rels/chart1.xml.rels": CHART_RELS,
        "word/charts/style1.xml": CHART_STYLE_XML,
        "word/charts/colors1.xml": CHART_COLORS_XML,
        "word/diagrams/data1.xml": DATA_XML,
        "word/diagrams/drawing1.xml": DRAWING_XML
      },
      warnings
    );
    const pChart = doc.blocks[1] as DocParagraph;
    const chart = pChart.runs.find(r => r.chart)?.chart;
    expect(chart?.spec.kind).toBe("bar");
    expect(chart?.spec.title).toBe("季度销售趋势");
    expect(chart?.spec.series).toHaveLength(1);
    expect(chart?.spec.series[0].name).toBe("一季度");
    expect(chart?.spec.series[0].values).toEqual([120, 180, 150]);
    // schemeClr accent1 经文档主题映射
    expect(chart?.spec.series[0].color).toBe("4472C4");
    // chartColorStyle 回填调色板；chartStyle 回填背景
    expect(chart?.spec.palette?.slice(0, 2)).toEqual(["4472C4", "FF8800"]);
    // 第二轮浅化变体（tint 0.35）追加在基础色之后
    expect(chart?.spec.palette).toEqual(["4472C4", "FF8800", "85A3D9", "FFB259"]);
    expect(chart?.spec.background).toBe("#fff7e6");
    expect(chart?.w).toBeCloseTo(300, 0);
    expect(chart?.h).toBeCloseTo(180, 0);

    const pFloat = doc.blocks[2] as DocParagraph;
    const floatChart = pFloat.runs.find(r => r.chart)?.chart;
    expect(floatChart?.float?.wrap).toBe("square");
    expect(floatChart?.w).toBeCloseTo(200, 0);

    const pDgm = doc.blocks[3] as DocParagraph;
    const dgm = pDgm.runs.find(r => r.diagram)?.diagram;
    expect(dgm?.shapes).toHaveLength(2);
    expect(dgm?.shapes.map(s => s.text)).toEqual(["收集", "分析"]);
    expect(dgm?.shapes[0].w).toBeCloseTo(100, 0);
    expect(dgm?.shapes[0].h).toBeCloseTo(50, 0);
    expect(dgm?.shapes[0].fill).toBe("#dce6f5");
    expect(dgm?.shapes[0].fontSizePx).toBeCloseTo(16, 0);
    expect(dgm?.label).toBe("收集 分析");
    expect(warnings).not.toContain("word.chart");
    expect(warnings).not.toContain("word.smartart");

    // 排版结果透传 chart/diagram：内联 chart 1 个 + 浮动 chart 1 个 + 内联 diagram 1 个
    const items = layoutDocument(doc).pages.flatMap(p => p.items);
    const chartItems = items.filter(i => i.kind === "image" && i.chart);
    expect(chartItems).toHaveLength(2);
    expect(chartItems.some(i => i.kind === "image" && i.z === undefined)).toBe(true);
    expect(chartItems.some(i => i.kind === "image" && i.z !== undefined)).toBe(true);
    const dgmItems = items.filter(i => i.kind === "image" && i.diagram);
    expect(dgmItems).toHaveLength(1);
    expect(dgmItems[0].kind === "image" && dgmItems[0].diagram?.shapes.length).toBe(2);
  });

  it("SmartArt 无 drawing part 时回退到 data 节点文本的网格布局", () => {
    const doc = parseChartFiles({
      "word/document.xml": CHART_DOCUMENT,
      "word/_rels/document.xml.rels": chartDocRels(false),
      "word/charts/chart1.xml": CHART_XML,
      "word/diagrams/data1.xml": DATA_XML
    });
    const pDgm = doc.blocks[3] as DocParagraph;
    const dgm = pDgm.runs.find(r => r.diagram)?.diagram;
    expect(dgm?.shapes).toHaveLength(2);
    expect(dgm?.shapes.map(s => s.text)).toEqual(["收集", "分析"]);
    for (const s of dgm?.shapes ?? []) {
      expect(s.w).toBeGreaterThan(40);
      expect(s.h).toBeGreaterThan(20);
      expect(s.fill).toBeTruthy();
    }
    // 图表未提供 style/colors rels 时仍可解析
    const chart = (doc.blocks[1] as DocParagraph).runs.find(r => r.chart)?.chart;
    expect(chart?.spec.kind).toBe("bar");
    expect(chart?.spec.background).toBeUndefined();
  });
});

describe("parseDocx：页眉页脚", () => {
  it("解析页眉页脚内容与距离", () => {
    const { doc } = parseSample();
    expect(doc.header).toBeDefined();
    expect(doc.footer).toBeDefined();
    const hp = doc.header!.blocks[0] as DocParagraph;
    expect(paraText(hp)).toBe("页眉：OpenLoom FileViewer 测试文档");
    expect(hp.align).toBe("right");
    expect(hp.runs[0].sizePt).toBe(8);
    expect(doc.header!.distancePx).toBeCloseTo(twipToPx(720), 1);
    const fp = doc.footer!.blocks[0] as DocParagraph;
    expect(paraText(fp)).toBe("第 1 页 · 页脚");
    expect(fp.align).toBe("center");
  });

  it("多节与不存在的样式表不崩溃", () => {
    const files = makeDocxFiles();
    files["word/styles.xml"] = "<w:styles><broken";
    const zip = new ZipArchive(toArrayBuffer(buildZip(files)), DEFAULT_LIMITS);
    const warnings: string[] = [];
    const doc = parseDocx(zip, createCtx(warnings));
    expect(doc.blocks.length).toBeGreaterThan(0);
    expect(warnings).toContain("word.styles");
  });
});

/* ============================ 阶段 C：多节 / 分栏 / 浮动 / 文本框 / 脚注 / 外链图 / 单元格边框 ============================ */

describe("parseDocx：多节、分栏与页眉页脚类型", () => {
  const WPS_NS =
    'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:v="urn:schemas-microsoft-com:vml"';

  const HEADER2 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr ${W}><w:p><w:r><w:t>首页专用页眉</w:t></w:r></w:p></w:hdr>`;

  const SETTINGS_EVEN_ODD = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings ${W}><w:evenAndOddHeaders/></w:settings>`;

  const SECTION_DOCUMENT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS} ${WPS_NS}>
<w:body>
  <w:p><w:r><w:t>第一节内容</w:t></w:r></w:p>
  <w:p>
    <w:pPr>
      <w:sectPr>
        <w:headerReference w:type="default" r:id="rId3"/>
        <w:pgSz w:w="11906" w:h="16838"/>
        <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720"/>
        <w:cols w:num="2" w:space="240" w:sep="1"/>
      </w:sectPr>
    </w:pPr>
    <w:r><w:t>节末段</w:t></w:r>
  </w:p>
  <w:p><w:r><w:t>第二节内容</w:t></w:r><w:r><w:br w:type="column"/></w:r><w:r><w:t>换栏后</w:t></w:r></w:p>
  <w:sectPr>
    <w:type w:val="continuous"/>
    <w:titlePg/>
    <w:headerReference w:type="first" r:id="rId8"/>
    <w:pgSz w:w="12240" w:h="15840"/>
    <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720"/>
  </w:sectPr>
</w:body>
</w:document>`;

  function parseFiles(overrides: Record<string, string | Uint8Array>, warnings: string[] = []): DocDocument {
    const files = { ...makeDocxFiles(), ...overrides };
    const zip = new ZipArchive(toArrayBuffer(buildZip(files)), DEFAULT_LIMITS);
    return parseDocx(zip, createCtx(warnings));
  }

  function relsWith(extra: string): string {
    return DOC_RELS.replace("</Relationships>", `${extra}\n</Relationships>`);
  }

  it("节属性、continuous、titlePg、分栏与节间页眉继承", () => {
    const warnings: string[] = [];
    const doc = parseFiles(
      {
        "word/document.xml": SECTION_DOCUMENT,
        "word/_rels/document.xml.rels": relsWith(
          `  <Relationship Id="rId8" Type="${RT}/header" Target="header2.xml"/>`
        ),
        "word/header2.xml": HEADER2,
        "word/settings.xml": SETTINGS_EVEN_ODD
      },
      warnings
    );
    expect(doc.sections).toHaveLength(2);
    const [s0, s1] = doc.sections!;
    expect(s0.pageWidthPx).toBeCloseTo(twipToPx(11906), 1);
    expect(s0.pageHeightPx).toBeCloseTo(twipToPx(16838), 1);
    expect(s0.columns?.num).toBe(2);
    expect(s0.columns?.spacePx).toBeCloseTo(twipToPx(240), 2);
    expect(s0.columns?.sep).toBe(true);
    expect(s0.facingPages).toBe(true); // 来自 settings.xml 的 evenAndOddHeaders
    expect(s1.type).toBe("continuous");
    expect(s1.titlePg).toBe(true);
    expect(s1.pageWidthPx).toBeCloseTo(twipToPx(12240), 1);
    expect(s1.columns).toBeUndefined();
    // 页眉引用按类型继承：第二节沿用第一节 default，并新增 first
    expect(s1.headerDefault).toBe(s0.headerDefault);
    expect(s1.headerDefault?.distancePx).toBeCloseTo(twipToPx(720), 2);
    expect(paraText(s1.headerFirst!.blocks[0] as DocParagraph)).toBe("首页专用页眉");
    expect(s1.headerEven).toBeUndefined();
    // 段落归属的节序号
    expect((doc.blocks[0] as DocParagraph).sectionIndex).toBe(0);
    expect((doc.blocks[1] as DocParagraph).sectionIndex).toBe(0);
    expect((doc.blocks[2] as DocParagraph).sectionIndex).toBe(1);
    // 分栏符 → \u000b 标记
    const runs = (doc.blocks[2] as DocParagraph).runs;
    expect(runs.some(r => r.text === "\u000b")).toBe(true);
    expect(runs.map(r => r.text).join("")).toContain("换栏后");
    // 顶层兼容字段取首节
    expect(doc.pageWidthPx).toBeCloseTo(twipToPx(11906), 1);
    expect(doc.header).toBe(s0.headerDefault);
    expect(warnings).not.toContain("word.section");
  });
});

describe("parseDocx：脚注与尾注", () => {
  const FOOTNOTES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:footnotes ${W}>
  <w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>
  <w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>
  <w:footnote w:id="1"><w:p><w:r><w:t>第一条脚注内容</w:t></w:r></w:p></w:footnote>
  <w:footnote w:id="2"><w:p><w:r><w:t>第二条脚注内容</w:t></w:r></w:p></w:footnote>
</w:footnotes>`;

  const ENDNOTES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:endnotes ${W}>
  <w:endnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:endnote>
  <w:endnote w:id="1"><w:p><w:r><w:t>尾注内容</w:t></w:r></w:p></w:endnote>
</w:endnotes>`;

  const NOTE_DOCUMENT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS}>
<w:body>
  <w:p>
    <w:r><w:t>正文引用</w:t></w:r>
    <w:r><w:footnoteReference w:id="1"/></w:r>
    <w:r><w:footnoteReference w:id="2"/></w:r>
    <w:r><w:endnoteReference w:id="1"/></w:r>
  </w:p>
  <w:sectPr>
    <w:pgSz w:w="12240" w:h="15840"/>
    <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720"/>
    <w:footnotePr><w:numFmt w:val="lowerRoman"/><w:numStart w:val="3"/></w:footnotePr>
    <w:endnotePr><w:numFmt w:val="upperLetter"/></w:endnotePr>
  </w:sectPr>
</w:body>
</w:document>`;

  it("部件解析、跳过分隔符、编号格式与起始值", () => {
    const warnings: string[] = [];
    const files = { ...makeDocxFiles(), ...{
      "word/document.xml": NOTE_DOCUMENT,
      "word/_rels/document.xml.rels": DOC_RELS.replace(
        "</Relationships>",
        `  <Relationship Id="rId9" Type="${RT}/footnotes" Target="footnotes.xml"/>\n` +
          `  <Relationship Id="rId11" Type="${RT}/endnotes" Target="endnotes.xml"/>\n</Relationships>`
      ),
      "word/footnotes.xml": FOOTNOTES_XML,
      "word/endnotes.xml": ENDNOTES_XML
    } };
    const zip = new ZipArchive(toArrayBuffer(buildZip(files)), DEFAULT_LIMITS);
    const doc = parseDocx(zip, createCtx(warnings));

    expect(Object.keys(doc.footnotes ?? {}).sort()).toEqual(["1", "2"]);
    expect(doc.footnotes!["-1"]).toBeUndefined();
    expect(doc.footnotes!["0"]).toBeUndefined();
    expect(Object.keys(doc.endnotes ?? {})).toEqual(["1"]);
    expect(paraText(doc.footnotes!["1"].blocks[0] as DocParagraph)).toBe("第一条脚注内容");
    expect(paraText(doc.endnotes!["1"].blocks[0] as DocParagraph)).toBe("尾注内容");

    const p = doc.blocks[0] as DocParagraph;
    const fn1 = p.runs.find(r => r.note?.kind === "footnote" && r.note.id === "1");
    const fn2 = p.runs.find(r => r.note?.kind === "footnote" && r.note.id === "2");
    const en1 = p.runs.find(r => r.note?.kind === "endnote");
    // lowerRoman 从 3 起始：iii、iv
    expect(fn1?.text).toBe("iii");
    expect(fn1?.baseline).toBe("super");
    expect(fn2?.text).toBe("iv");
    // upperLetter 从 1 起始：A
    expect(en1?.text).toBe("A");
    expect(en1?.baseline).toBe("super");
    expect(warnings).not.toContain("word.note");
  });
});

describe("parseDocx：浮动对象、文本框与外链图片", () => {
  it("wp:anchor 浮动图片：位置、相对基准、绕排与层叠", () => {
    const FLOAT_DOCUMENT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS}>
<w:body>
  <w:p><w:r><w:t>锚定段落</w:t></w:r><w:r><w:drawing>
    <wp:anchor distT="0" distB="114300" distL="114300" distR="0" simplePos="0" relativeHeight="251659264" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">
      <wp:simplePos x="0" y="0"/>
      <wp:positionH relativeFrom="column"><wp:posOffset>457200</wp:posOffset></wp:positionH>
      <wp:positionV relativeFrom="paragraph"><wp:posOffset>228600</wp:posOffset></wp:positionV>
      <wp:extent cx="1905000" cy="952500"/>
      <wp:wrapSquare wrapText="bothSides" distT="0" distB="114300" distL="114300" distR="0"/>
      <wp:docPr id="7" name="浮动图片" descr="浮动示例"/>
      <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
        <pic:pic><pic:blipFill><a:blip r:embed="rId6"/></pic:blipFill></pic:pic>
      </a:graphicData></a:graphic>
    </wp:anchor>
  </w:drawing></w:r></w:p>
  <w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
</w:body>
</w:document>`;
    const files = { ...makeDocxFiles(), "word/document.xml": FLOAT_DOCUMENT };
    const zip = new ZipArchive(toArrayBuffer(buildZip(files)), DEFAULT_LIMITS);
    const doc = parseDocx(zip, createCtx());
    const p = doc.blocks[0] as DocParagraph;
    const img = p.runs.find(r => r.image)?.image;
    expect(img?.asset).toBe("img1");
    expect(img?.label).toBe("浮动示例");
    expect(img?.w).toBeCloseTo(200, 0);
    expect(img?.h).toBeCloseTo(100, 0);
    const fl = img!.float!;
    expect(fl.xPx).toBeCloseTo(48, 2);
    expect(fl.yPx).toBeCloseTo(24, 2);
    expect(fl.relativeH).toBe("column");
    expect(fl.relativeV).toBe("paragraph");
    expect(fl.wrap).toBe("square");
    expect(fl.wrapBottomPx).toBeCloseTo(12, 2);
    expect(fl.wrapLeftPx).toBeCloseTo(12, 2);
    expect(fl.wrapTopPx).toBeUndefined();
    expect(fl.behindDoc).toBeUndefined();
    expect(fl.z).toBe(251659264);
  });

  it("DrawingML 内联/浮动文本框与 VML 文本框", () => {
    const WPS_NS =
      'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:v="urn:schemas-microsoft-com:vml"';
    const TB_DOCUMENT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS} ${WPS_NS}>
<w:body>
  <w:p><w:r><w:drawing>
    <wp:inline>
      <wp:extent cx="1905000" cy="952500"/>
      <wp:docPr id="5" name="文本框 1"/>
      <a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">
        <wps:wsp>
          <wps:cNvSpPr txBox="1"/>
          <wps:spPr>
            <a:xfrm><a:off x="0" y="0"/><a:ext cx="1905000" cy="952500"/></a:xfrm>
            <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
            <a:solidFill><a:srgbClr val="FFF2CC"/></a:solidFill>
            <a:ln w="19050"><a:solidFill><a:srgbClr val="C00000"/></a:solidFill></a:ln>
          </wps:spPr>
          <wps:txbx><w:txbxContent><w:p><w:r><w:t>内联文本框内容</w:t></w:r></w:p></w:txbxContent></wps:txbx>
          <wps:bodyPr rot="0" lIns="91440" tIns="45720" rIns="91440" bIns="45720" anchor="ctr"/>
        </wps:wsp>
      </a:graphicData></a:graphic>
    </wp:inline>
  </w:drawing></w:r></w:p>
  <w:p><w:r><w:drawing>
    <wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="5" behindDoc="1" locked="0" layoutInCell="1" allowOverlap="1">
      <wp:simplePos x="0" y="0"/>
      <wp:positionH relativeFrom="page"><wp:align>center</wp:align></wp:positionH>
      <wp:positionV relativeFrom="page"><wp:align>bottom</wp:align></wp:positionV>
      <wp:extent cx="952500" cy="476250"/>
      <wp:wrapNone/>
      <wp:docPr id="6" name="浮动文本框"/>
      <a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">
        <wps:wsp>
          <wps:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr>
          <wps:txbx><w:txbxContent><w:p><w:r><w:t>浮动文本框内容</w:t></w:r></w:p></w:txbxContent></wps:txbx>
          <wps:bodyPr anchor="t"/>
        </wps:wsp>
      </a:graphicData></a:graphic>
    </wp:anchor>
  </w:drawing></w:r></w:p>
  <w:p><w:r><w:pict>
    <v:shape style="width:120pt;height:48pt" fillcolor="#ddebf7" stroked="t" strokecolor="red">
      <v:textbox inset="4pt,8pt,4pt,8pt">
        <w:txbxContent><w:p><w:r><w:t>VML 文本</w:t></w:r></w:p></w:txbxContent>
      </v:textbox>
    </v:shape>
  </w:pict></w:r></w:p>
  <w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
</w:body>
</w:document>`;
    const files = { ...makeDocxFiles(), "word/document.xml": TB_DOCUMENT };
    const zip = new ZipArchive(toArrayBuffer(buildZip(files)), DEFAULT_LIMITS);
    const warnings: string[] = [];
    const doc = parseDocx(zip, createCtx(warnings));

    // 内联 DrawingML 文本框
    const tb1 = (doc.blocks[0] as DocParagraph).runs.find(r => r.textbox)?.textbox;
    expect(tb1).toBeDefined();
    expect(tb1?.w).toBeCloseTo(200, 0);
    expect(tb1?.h).toBeCloseTo(100, 0);
    expect(tb1?.fill).toBe("#fff2cc");
    expect(tb1?.line?.color).toBe("#c00000");
    expect(tb1?.line?.widthPx).toBeCloseTo(2, 1); // w=19050 EMU = 1.5pt = 2px
    expect(tb1?.vAlign).toBe("center");
    expect(tb1?.paddingPx).toEqual([4.8, 9.6, 4.8, 9.6]);
    expect(tb1?.float).toBeUndefined();
    expect(paraText(tb1!.blocks[0] as DocParagraph)).toBe("内联文本框内容");

    // 浮动 DrawingML 文本框（居中对齐 / 衬于文字下方 / wrapNone）
    const tb2 = (doc.blocks[1] as DocParagraph).runs.find(r => r.textbox)?.textbox;
    expect(tb2?.float?.alignH).toBe("center");
    expect(tb2?.float?.alignV).toBe("bottom");
    expect(tb2?.float?.relativeH).toBe("page");
    expect(tb2?.float?.relativeV).toBe("page");
    expect(tb2?.float?.wrap).toBe("none");
    expect(tb2?.float?.behindDoc).toBe(true);
    expect(tb2?.float?.z).toBe(5);
    expect(tb2?.vAlign).toBe("top");
    expect(paraText(tb2!.blocks[0] as DocParagraph)).toBe("浮动文本框内容");

    // VML 文本框
    const tb3 = (doc.blocks[2] as DocParagraph).runs.find(r => r.textbox)?.textbox;
    expect(tb3?.w).toBeCloseTo(160, 0); // 120pt
    expect(tb3?.h).toBeCloseTo(64, 0); // 48pt
    expect(tb3?.fill).toBe("#ddebf7");
    expect(tb3?.line?.color).toBe("red");
    expect(tb3?.line?.widthPx).toBeCloseTo(4 / 3, 2); // 缺省 1pt
    // inset="4pt,8pt,4pt,8pt" 为 left,top,right,bottom → paddingPx [上,右,下,左]
    expect(tb3?.paddingPx?.[0]).toBeCloseTo(8 * 4 / 3, 2);
    expect(tb3?.paddingPx?.[1]).toBeCloseTo(4 * 4 / 3, 2);
    expect(tb3?.paddingPx?.[2]).toBeCloseTo(8 * 4 / 3, 2);
    expect(tb3?.paddingPx?.[3]).toBeCloseTo(4 * 4 / 3, 2);
    expect(paraText(tb3!.blocks[0] as DocParagraph)).toBe("VML 文本");
    expect(warnings).not.toContain("word.textbox");
  });

  it("外链图片：输出 externalSrc、不落 assets 且不告警", () => {
    const EXT_DOCUMENT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS}>
<w:body>
  <w:p><w:r><w:drawing><wp:inline>
    <wp:extent cx="1428750" cy="714375"/>
    <wp:docPr id="3" name="外链图" descr="外链示例"/>
    <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
      <pic:pic><pic:blipFill><a:blip r:link="rId10"/></pic:blipFill></pic:pic>
    </a:graphicData></a:graphic>
  </wp:inline></w:drawing></w:r></w:p>
  <w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
</w:body>
</w:document>`;
    const warnings: string[] = [];
    const files = { ...makeDocxFiles(), ...{
      "word/document.xml": EXT_DOCUMENT,
      "word/_rels/document.xml.rels": DOC_RELS.replace(
        "</Relationships>",
        `  <Relationship Id="rId10" Type="${RT}/image" Target="https://example.com/pic.png" TargetMode="External"/>\n</Relationships>`
      )
    } };
    const zip = new ZipArchive(toArrayBuffer(buildZip(files)), DEFAULT_LIMITS);
    const doc = parseDocx(zip, createCtx(warnings));
    const img = (doc.blocks[0] as DocParagraph).runs.find(r => r.image)?.image;
    expect(img?.externalSrc).toBe("https://example.com/pic.png");
    expect(img?.asset).toBeUndefined();
    expect(img?.w).toBeCloseTo(150, 0);
    expect(img?.h).toBeCloseTo(75, 0);
    expect(Object.keys(doc.assets)).toEqual([]);
    expect(warnings).not.toContain("word.image");
  });
});

describe("parseDocx：单元格边框", () => {
  it("tcBorders 四边与对角线（nil 忽略）", () => {
    const TC_DOCUMENT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS}>
<w:body>
  <w:tbl>
    <w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr>
    <w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid>
    <w:tr>
      <w:tc>
        <w:tcPr>
          <w:tcW w:w="6000" w:type="dxa"/>
          <w:tcBorders>
            <w:top w:val="single" w:sz="8" w:space="0" w:color="FF0000"/>
            <w:bottom w:val="single" w:sz="4" w:space="0" w:color="00FF00"/>
            <w:left w:val="nil"/>
            <w:tl2br w:val="single" w:sz="6" w:space="0" w:color="0000FF"/>
          </w:tcBorders>
        </w:tcPr>
        <w:p><w:r><w:t>斜线格</w:t></w:r></w:p>
      </w:tc>
    </w:tr>
  </w:tbl>
  <w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
</w:body>
</w:document>`;
    const files = { ...makeDocxFiles(), "word/document.xml": TC_DOCUMENT };
    const zip = new ZipArchive(toArrayBuffer(buildZip(files)), DEFAULT_LIMITS);
    const doc = parseDocx(zip, createCtx());
    const table = doc.blocks[0] as DocTable;
    const b = table.rows[0].cells[0].borders;
    expect(b?.top?.color).toBe("#ff0000");
    expect(b?.top?.widthPx).toBeCloseTo(ptToPx(1), 2); // sz=8 → 1pt
    expect(b?.bottom?.color).toBe("#00ff00");
    expect(b?.bottom?.widthPx).toBeCloseTo(ptToPx(0.5), 2);
    expect(b?.left).toBeUndefined();
    expect(b?.right).toBeUndefined();
    expect(b?.tr2bl).toBeUndefined();
    expect(b?.tl2br?.color).toBe("#0000ff");
    expect(b?.tl2br?.widthPx).toBeCloseTo(ptToPx(0.75), 2); // sz=6 → 0.75pt
  });
});

/* ============================ 阶段 F：EMF/WMF 图片与嵌入对象预览 ============================ */

describe("parseDocx：EMF/WMF 图片与嵌入对象预览", () => {
  /** 最小 EMF：88 字节头 + EMR_EOF（20 字节）；rclFrame 与 szlDevice 均按目标 px 写入 */
  function makeEmf(wPx: number, hPx: number): Uint8Array {
    const total = 88 + 20;
    const b = new Uint8Array(total);
    const dv = new DataView(b.buffer);
    const frameW = Math.round((wPx * 2540) / 96);
    const frameH = Math.round((hPx * 2540) / 96);
    dv.setUint32(0, 1, true); // iType = EMR_HEADER
    dv.setUint32(4, 88, true); // nSize
    dv.setInt32(16, frameW, true);
    dv.setInt32(20, frameH, true); // rclBounds
    dv.setInt32(32, frameW, true);
    dv.setInt32(36, frameH, true); // rclFrame（0.01mm）
    b.set([0x20, 0x45, 0x4d, 0x46], 40); // " EMF"
    dv.setUint32(44, 0x00010000, true); // nVersion
    dv.setUint32(48, total, true); // nBytes
    dv.setUint32(52, 2, true); // nRecords
    dv.setUint16(56, 1, true); // nHandles
    dv.setInt32(72, wPx, true);
    dv.setInt32(76, hPx, true); // szlDevice（px）
    dv.setInt32(80, 25, true);
    dv.setInt32(84, 25, true); // szlMillimeters（mm）
    dv.setUint32(88, 14, true); // EMR_EOF
    dv.setUint32(92, 20, true);
    return b;
  }

  /** 最小 WMF：22 字节 placeable 头 + 18 字节标准头 + 6 字节 EOF 记录 */
  function makeWmf(wPx: number, hPx: number): Uint8Array {
    const b = new Uint8Array(46);
    const dv = new DataView(b.buffer);
    dv.setUint32(0, 0x9ac6cdd7, true); // placeable key
    dv.setUint16(4, 0, true); // hmf
    dv.setInt16(6, 0, true);
    dv.setInt16(8, 0, true);
    dv.setInt16(10, Math.round(wPx * 15), true); // bbox（1440 twips/inch）
    dv.setInt16(12, Math.round(hPx * 15), true);
    dv.setUint16(14, 1440, true); // inch（每英寸逻辑单位数）
    dv.setUint32(16, 0, true); // reserved
    dv.setUint16(20, 0, true); // checksum
    // 标准 WMF 头（18 字节）
    dv.setUint16(22, 1, true); // mtType
    dv.setUint16(24, 9, true); // mtHeaderSize（字）
    dv.setUint16(26, 0x0300, true); // mtVersion
    dv.setUint32(28, 12, true); // mtSize（字）= (18+6)/2
    dv.setUint16(32, 0, true); // mtNoObjects
    dv.setUint32(34, 3, true); // mtMaxRecord
    dv.setUint16(38, 0, true); // mtNoParameters
    dv.setUint32(40, 3, true); // EOF 记录（3 字）
    dv.setUint16(44, 0, true);
    return b;
  }

  const VML_NS =
    'xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" ' +
    'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
    'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

  function parseCustom(
    bodyXml: string,
    extra: Record<string, string | Uint8Array>,
    extraRels: string,
    warnings: string[]
  ): DocDocument {
    const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS} ${VML_NS}>
<w:body>
${bodyXml}
  <w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
</w:body>
</w:document>`;
    const files: Record<string, string | Uint8Array> = {
      ...makeDocxFiles(),
      "word/document.xml": document,
      "word/_rels/document.xml.rels": DOC_RELS.replace("</Relationships>", `${extraRels}\n</Relationships>`),
      ...extra
    };
    const zip = new ZipArchive(toArrayBuffer(buildZip(files)), DEFAULT_LIMITS);
    return parseDocx(zip, createCtx(warnings));
  }

  it("EMF/WMF 图片写入 assets（image/x-emf / image/x-wmf），不再产生 word.image.format 告警", () => {
    const emf = makeEmf(120, 80);
    const wmf = makeWmf(120, 80);
    const body = `
  <w:p><w:r><w:drawing><wp:inline>
    <wp:extent cx="1143000" cy="762000"/>
    <wp:docPr id="1" name="EMF" descr="矢量图"/>
    <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
      <pic:pic><pic:blipFill><a:blip r:embed="rId20"/></pic:blipFill></pic:pic>
    </a:graphicData></a:graphic>
  </wp:inline></w:drawing></w:r></w:p>
  <w:p><w:r><w:drawing><wp:inline>
    <wp:extent cx="1143000" cy="762000"/>
    <wp:docPr id="2" name="WMF" descr="矢量图2"/>
    <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
      <pic:pic><pic:blipFill><a:blip r:embed="rId21"/></pic:blipFill></pic:pic>
    </a:graphicData></a:graphic>
  </wp:inline></w:drawing></w:r></w:p>`;
    const warnings: string[] = [];
    const doc = parseCustom(
      body,
      { "word/media/image2.emf": emf, "word/media/image3.wmf": wmf },
      `
  <Relationship Id="rId20" Type="${RT}/image" Target="media/image2.emf"/>
  <Relationship Id="rId21" Type="${RT}/image" Target="media/image3.wmf"/>`,
      warnings
    );
    const img0 = (doc.blocks[0] as DocParagraph).runs.find(r => r.image)?.image;
    expect(img0?.asset).toBe("img1");
    expect(img0?.w).toBeCloseTo(120, 0);
    expect(img0?.h).toBeCloseTo(80, 0);
    expect(img0?.label).toBe("矢量图");
    expect(doc.assets["img1"]?.mime).toBe("image/x-emf");
    expect(doc.assets["img1"]?.data!.length).toBe(emf.length);
    const img1 = (doc.blocks[1] as DocParagraph).runs.find(r => r.image)?.image;
    expect(img1?.asset).toBe("img2");
    expect(img1?.label).toBe("矢量图2");
    expect(doc.assets["img2"]?.mime).toBe("image/x-wmf");
    expect(doc.assets["img2"]?.data!.length).toBe(wmf.length);
    expect(warnings).not.toContain("word.image.format");
    expect(warnings).not.toContain("word.image");
  });

  it("w:object 的 VML 预览图（EMF）优先输出图片 run，不告警 word.object", () => {
    const emf = makeEmf(160, 80);
    const body = `
  <w:p><w:r>
    <w:object w:dxaOrig="2880" w:dyaOrig="1440">
      <v:shape id="_x0000_i1025" type="#_x0000_t75" style="width:120pt;height:60pt" o:ole="">
        <v:imagedata r:id="rId20" o:title="工作表预览"/>
      </v:shape>
      <o:OLEObject Type="Embed" ProgID="Excel.Sheet.12" ShapeID="_x0000_i1025" DrawAspect="Content" ObjectID="_1" r:id="rId21"/>
    </w:object>
  </w:r></w:p>`;
    const warnings: string[] = [];
    const doc = parseCustom(
      body,
      { "word/media/image2.emf": emf },
      `
  <Relationship Id="rId20" Type="${RT}/image" Target="media/image2.emf"/>
  <Relationship Id="rId21" Type="${RT}/oleObject" Target="embeddings/oleObject1.bin"/>`,
      warnings
    );
    const img = (doc.blocks[0] as DocParagraph).runs.find(r => r.image)?.image;
    expect(img?.asset).toBe("img1");
    expect(img?.w).toBeCloseTo(160, 0); // 120pt
    expect(img?.h).toBeCloseTo(80, 0); // 60pt
    expect(doc.assets["img1"]?.mime).toBe("image/x-emf");
    expect(doc.assets["img1"]?.data!.length).toBe(emf.length);
    expect(warnings).not.toContain("word.object");
    expect(warnings).not.toContain("word.image");
  });

  it("w:object 无预览图：带 ProgID 的嵌入对象占位并告警 word.object", () => {
    const body = `
  <w:p><w:r>
    <w:object w:dxaOrig="2880" w:dyaOrig="1440">
      <o:OLEObject Type="Embed" ProgID="Excel.Sheet.12" ShapeID="_x0000_i1025" DrawAspect="Content" ObjectID="_1" r:id="rId21"/>
    </w:object>
  </w:r></w:p>`;
    const warnings: string[] = [];
    const doc = parseCustom(body, {}, "", warnings);
    const img = (doc.blocks[0] as DocParagraph).runs.find(r => r.image)?.image;
    expect(img?.asset).toBeUndefined();
    expect(img?.label).toBe("[嵌入对象 Excel.Sheet.12]");
    expect(warnings).toContain("word.object");
  });

  it("DrawingML OLE（p:oleObj + p:pic 预览）输出预览图 run 且不告警 word.object", () => {
    const wmf = makeWmf(200, 100);
    const body = `
  <w:p><w:r><w:drawing><wp:inline>
    <wp:extent cx="1905000" cy="952500"/>
    <wp:docPr id="5" name="对象 1"/>
    <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/presentationml/2006/ole">
      <p:oleObj spid="_x0000_s1026" name="Worksheet" showAsIcon="0" r:id="rId21" imgW="1905000" imgH="952500" progId="Excel.Sheet.12">
        <p:embed/>
        <p:pic>
          <p:nvPicPr><p:cNvPr id="0" name="预览"/><p:cNvPicPr/></p:nvPicPr>
          <p:blipFill><a:blip r:embed="rId20"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
          <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1905000" cy="952500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        </p:pic>
      </p:oleObj>
    </a:graphicData></a:graphic>
  </wp:inline></w:drawing></w:r></w:p>`;
    const warnings: string[] = [];
    const doc = parseCustom(
      body,
      { "word/media/image2.wmf": wmf },
      `
  <Relationship Id="rId20" Type="${RT}/image" Target="media/image2.wmf"/>
  <Relationship Id="rId21" Type="${RT}/oleObject" Target="embeddings/oleObject1.bin"/>`,
      warnings
    );
    const img = (doc.blocks[0] as DocParagraph).runs.find(r => r.image)?.image;
    expect(img?.asset).toBe("img1");
    expect(img?.w).toBeCloseTo(200, 0);
    expect(img?.h).toBeCloseTo(100, 0);
    expect(doc.assets["img1"]?.mime).toBe("image/x-wmf");
    expect(doc.assets["img1"]?.data!.length).toBe(wmf.length);
    expect(warnings).not.toContain("word.object");
  });

  it("DrawingML OLE 无预览图：占位（带 ProgID）并告警 word.object", () => {
    const body = `
  <w:p><w:r><w:drawing><wp:inline>
    <wp:extent cx="1905000" cy="952500"/>
    <wp:docPr id="6" name="对象 2"/>
    <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/presentationml/2006/ole">
      <p:oleObj spid="_x0000_s1026" name="Worksheet" progId="Excel.Sheet.12" r:id="rId21"><p:embed/></p:oleObj>
    </a:graphicData></a:graphic>
  </wp:inline></w:drawing></w:r></w:p>`;
    const warnings: string[] = [];
    const doc = parseCustom(body, {}, "", warnings);
    const img = (doc.blocks[0] as DocParagraph).runs.find(r => r.image)?.image;
    expect(img?.asset).toBeUndefined();
    expect(img?.label).toBe("[嵌入对象 Excel.Sheet.12]");
    expect(img?.w).toBeCloseTo(200, 0);
    expect(warnings).toContain("word.object");
  });

  it("mc:AlternateContent 内的 OLE drawing：Choice 的预览图优先，不落 Fallback", () => {
    const emf = makeEmf(100, 50);
    const body = `
  <w:p><w:r>
    <mc:AlternateContent>
      <mc:Choice Requires="wps">
        <w:drawing><wp:inline>
          <wp:extent cx="952500" cy="476250"/>
          <wp:docPr id="7" name="对象 3"/>
          <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/presentationml/2006/ole">
            <p:oleObj spid="_x0000_s1026" progId="Word.Document.12" r:id="rId21">
              <p:embed/>
              <p:pic><p:blipFill><a:blip r:embed="rId20"/></p:blipFill></p:pic>
            </p:oleObj>
          </a:graphicData></a:graphic>
        </wp:inline></w:drawing>
      </mc:Choice>
      <mc:Fallback>
        <w:object><o:OLEObject Type="Embed" ProgID="Word.Document.12" r:id="rId21"/></w:object>
      </mc:Fallback>
    </mc:AlternateContent>
  </w:r></w:p>`;
    const warnings: string[] = [];
    const doc = parseCustom(
      body,
      { "word/media/image2.emf": emf },
      `
  <Relationship Id="rId20" Type="${RT}/image" Target="media/image2.emf"/>
  <Relationship Id="rId21" Type="${RT}/oleObject" Target="embeddings/oleObject1.bin"/>`,
      warnings
    );
    const p = doc.blocks[0] as DocParagraph;
    const imgs = p.runs.filter(r => r.image);
    expect(imgs).toHaveLength(1);
    expect(imgs[0].image?.asset).toBe("img1");
    expect(imgs[0].image?.label).toBeUndefined();
    expect(doc.assets["img1"]?.mime).toBe("image/x-emf");
    expect(warnings).not.toContain("word.object");
  });

  it("无法识别的图片字节：占位 [图片无法预览] 并告警 word.image", () => {
    const body = `
  <w:p><w:r><w:drawing><wp:inline>
    <wp:extent cx="952500" cy="476250"/>
    <wp:docPr id="8" name="损坏图"/>
    <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
      <pic:pic><pic:blipFill><a:blip r:embed="rId20"/></pic:blipFill></pic:pic>
    </a:graphicData></a:graphic>
  </wp:inline></w:drawing></w:r></w:p>`;
    const warnings: string[] = [];
    const doc = parseCustom(
      body,
      { "word/media/image2.bin": new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]) },
      `
  <Relationship Id="rId20" Type="${RT}/image" Target="media/image2.bin"/>`,
      warnings
    );
    const img = (doc.blocks[0] as DocParagraph).runs.find(r => r.image)?.image;
    expect(img?.asset).toBeUndefined();
    expect(img?.label).toBe("[图片无法预览]");
    expect(warnings).toContain("word.image");
    expect(warnings).not.toContain("word.image.format");
  });
});

describe("parseDocx：Word 缺省 Normal 样式与超链接样式", () => {
  function parseMinimal(bodyXml: string, stylesXml?: string): DocDocument {
    const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS}><w:body>
${bodyXml}
  <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
</w:body></w:document>`;
    const files: Record<string, string | Uint8Array> = {
      "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
      "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships ${REL_NS}>
  <Relationship Id="rId1" Type="${RT}/officeDocument" Target="word/document.xml"/>
</Relationships>`,
      "word/document.xml": document,
      "word/_rels/document.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships ${REL_NS}>
  <Relationship Id="rIdLink" Type="${RT}/hyperlink" Target="https://example.com/control" TargetMode="External"/>
</Relationships>`
    };
    if (stylesXml !== undefined) files["word/styles.xml"] = stylesXml;
    const zip = new ZipArchive(toArrayBuffer(buildZip(files)), DEFAULT_LIMITS);
    return parseDocx(zip, createCtx());
  }

  it("缺少 styles.xml：使用 Word 默认 Normal（11pt / 段后 8pt / 1.08 行距），链接保持正文样式", () => {
    const doc = parseMinimal(`
  <w:p><w:r><w:t>正文</w:t></w:r></w:p>
  <w:p><w:hyperlink r:id="rIdLink"><w:r><w:t>LINK</w:t></w:r></w:hyperlink></w:p>`);
    const p0 = doc.blocks[0] as DocParagraph;
    expect(p0.spaceAfterPt).toBe(8);
    expect(p0.lineSpacing).toBeCloseTo(259 / 240, 5);
    expect(p0.runs[0].sizePt).toBe(11);
    expect(p0.runs[0].color).toBe("#000000");
    const linkRun = (doc.blocks[1] as DocParagraph).runs[0];
    expect(linkRun.link).toBe("https://example.com/control");
    expect(linkRun.color).toBe("#000000");
    expect(linkRun.underline).toBeUndefined();
    const layout = layoutDocument(doc);
    const textItems = layout.pages[0].items.filter(it => it.kind === "text") as Array<{
      text: string;
      color: string;
      underline?: boolean;
    }>;
    const linkItem = textItems.find(it => it.text === "LINK");
    expect(linkItem?.color).toBe("#000000");
    expect(linkItem?.underline).toBeUndefined();
  });

  it("styles.xml 定义 Hyperlink 字符样式：仅 run 显式 rStyle 才套用，w:hyperlink 容器本身不加样式", () => {
    const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${W}>
  <w:docDefaults>
    <w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault>
    <w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>
</w:styles>`;
    const doc = parseMinimal(
      `
  <w:p><w:hyperlink r:id="rIdLink"><w:r><w:t>LINK</w:t></w:r></w:hyperlink></w:p>
  <w:p><w:hyperlink r:id="rIdLink"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr><w:t>STYLED</w:t></w:r></w:hyperlink></w:p>
  <w:p><w:hyperlink r:id="rIdLink"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/><w:color w:val="FF0000"/><w:u w:val="none"/></w:rPr><w:t>CUSTOM</w:t></w:r></w:hyperlink></w:p>`,
      styles
    );
    const p0 = doc.blocks[0] as DocParagraph;
    expect(p0.runs[0].link).toBe("https://example.com/control");
    expect(p0.runs[0].color).toBe("#000000");
    expect(p0.runs[0].underline).toBeUndefined();
    const p1 = doc.blocks[1] as DocParagraph;
    expect(p1.runs[0].color).toBe("#0563c1");
    expect(p1.runs[0].underline).toBe(true);
    const p2 = doc.blocks[2] as DocParagraph;
    expect(p2.runs[0].color).toBe("#ff0000");
    expect(p2.runs[0].underline).toBeUndefined();
  });
});

describe("parseDocx：段落间距（beforeLines/afterLines）与段落标记字号", () => {
  function parseWithBody(bodyXml: string, sectPrExtra = ""): DocDocument {
    const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS}><w:body>
${bodyXml}
  <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/>${sectPrExtra}</w:sectPr>
</w:body></w:document>`;
    const files = { ...makeDocxFiles(), "word/document.xml": document };
    const zip = new ZipArchive(toArrayBuffer(buildZip(files)), DEFAULT_LIMITS);
    return parseDocx(zip, createCtx());
  }

  it("beforeLines/afterLines 按 docGrid linePitch 换算为 pt，并优先于 before/after", () => {
    const doc = parseWithBody(
      `<w:p><w:pPr><w:spacing w:before="313" w:beforeLines="100" w:after="120" w:afterLines="200"/></w:pPr><w:r><w:t>段落</w:t></w:r></w:p>`,
      `<w:docGrid w:type="lines" w:linePitch="312"/>`
    );
    const p = doc.blocks[0] as DocParagraph;
    expect(p.spaceBeforePt).toBeCloseTo(15.6, 2);
    expect(p.spaceAfterPt).toBeCloseTo(31.2, 2);
  });

  it("无 beforeLines 时保持 before/after；pPr/rPr（段落标记）的字号与加粗不影响正文 run", () => {
    const doc = parseWithBody(`
  <w:p><w:pPr><w:spacing w:before="240" w:after="120" w:line="360" w:lineRule="auto"/><w:rPr><w:sz w:val="44"/><w:b/></w:rPr></w:pPr>
    <w:r><w:rPr><w:sz w:val="24"/><w:b w:val="0"/></w:rPr><w:t>2026年 8 月 14 日</w:t></w:r></w:p>`);
    const p = doc.blocks[0] as DocParagraph;
    expect(p.spaceBeforePt).toBe(12);
    expect(p.spaceAfterPt).toBe(6);
    expect(p.lineSpacing).toBe(1.5);
    expect(p.defaultSizePt).toBe(12);
    expect(p.runs[0].sizePt).toBe(12);
    expect(p.runs[0].bold).toBeUndefined();
  });

  it("保留自动段前/段后标记（beforeAutospacing/afterAutospacing）与原始间距，交由布局层按上下文处理", () => {
    const doc = parseWithBody(`
  <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:spacing w:before="100" w:beforeAutospacing="1" w:after="100" w:afterAutospacing="1"/></w:pPr><w:r><w:t>列表项</w:t></w:r></w:p>
  <w:p><w:pPr><w:spacing w:before="100" w:beforeAutospacing="1" w:after="100" w:afterAutospacing="1"/></w:pPr><w:r><w:t>普通段</w:t></w:r></w:p>
  <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:spacing w:after="204"/></w:pPr><w:r><w:t>显式段后</w:t></w:r></w:p>`);
    const listItem = doc.blocks[0] as DocParagraph;
    expect(listItem.list).toBeDefined();
    expect(listItem.beforeAutoSpacing).toBe(true);
    expect(listItem.afterAutoSpacing).toBe(true);
    expect(listItem.spaceBeforePt).toBe(5);
    expect(listItem.spaceAfterPt).toBe(5);
    const normal = doc.blocks[1] as DocParagraph;
    expect(normal.beforeAutoSpacing).toBe(true);
    expect(normal.afterAutoSpacing).toBe(true);
    expect(normal.spaceBeforePt).toBe(5);
    expect(normal.spaceAfterPt).toBe(5);
    const explicit = doc.blocks[2] as DocParagraph;
    expect(explicit.beforeAutoSpacing).toBeUndefined();
    expect(explicit.afterAutoSpacing).toBeUndefined();
    expect(explicit.spaceBeforePt).toBeUndefined();
    expect(explicit.spaceAfterPt).toBeCloseTo(10.2, 5);
  });
});

describe("parseDocx：w:framePr 段落框架与 w:tblpPr 浮动表格", () => {
  function parseWithBody(bodyXml: string, sectPrExtra = ""): DocDocument {
    const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS}><w:body>
${bodyXml}
  <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/>${sectPrExtra}</w:sectPr>
</w:body></w:document>`;
    const files = { ...makeDocxFiles(), "word/document.xml": document };
    const zip = new ZipArchive(toArrayBuffer(buildZip(files)), DEFAULT_LIMITS);
    return parseDocx(zip, createCtx());
  }

  it("直接格式 framePr：偏移/尺寸/基准/对齐/绕排换算为 px", () => {
    const doc = parseWithBody(`
  <w:p><w:pPr>
    <w:framePr w:w="4000" w:h="600" w:hSpace="120" w:vSpace="240" w:wrap="around" w:hAnchor="page" w:vAnchor="text" w:x="1440" w:y="2880"/>
    <w:jc w:val="center"/>
  </w:pPr><w:r><w:t>底部</w:t></w:r></w:p>`);
    const p = doc.blocks[0] as DocParagraph;
    expect(p.align).toBe("center");
    expect(p.frame).toBeDefined();
    expect(p.frame!.xPx).toBeCloseTo(twipToPx(1440), 3);
    expect(p.frame!.yPx).toBeCloseTo(twipToPx(2880), 3);
    expect(p.frame!.wPx).toBeCloseTo(twipToPx(4000), 3);
    expect(p.frame!.hPx).toBeCloseTo(twipToPx(600), 3);
    expect(p.frame!.hSpacePx).toBeCloseTo(twipToPx(120), 3);
    expect(p.frame!.vSpacePx).toBeCloseTo(twipToPx(240), 3);
    expect(p.frame!.relativeH).toBe("page");
    expect(p.frame!.relativeV).toBe("text");
    expect(p.frame!.wrap).toBe("around");
    expect(p.frame!.alignH).toBeUndefined();
    expect(p.frame!.alignV).toBeUndefined();
  });

  it("framePr 样式继承逐属性深合并：样式给基准/锚点，直接格式补对齐，outside→right", () => {
    const files = makeDocxFiles();
    const styles = (files["word/styles.xml"] as string).replace(
      "</w:styles>",
      `<w:style w:type="paragraph" w:styleId="CopyrightHeader">
        <w:name w:val="CopyrightHeader"/><w:basedOn w:val="Normal"/>
        <w:pPr><w:framePr w:w="8306" w:hAnchor="page" w:vAnchor="page" w:xAlign="center" w:y="13145" w:wrap="notBeside"/></w:pPr>
      </w:style></w:styles>`
    );
    const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS}><w:body>
  <w:p><w:pPr><w:pStyle w:val="CopyrightHeader"/><w:framePr w:yAlign="outside"/></w:pPr><w:r><w:t>公司名</w:t></w:r></w:p>
  <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr>
</w:body></w:document>`;
    const zip = new ZipArchive(
      toArrayBuffer(buildZip({ ...files, "word/styles.xml": styles, "word/document.xml": document })),
      DEFAULT_LIMITS
    );
    const doc = parseDocx(zip, createCtx());
    const f = (doc.blocks[0] as DocParagraph).frame!;
    expect(f.wPx).toBeCloseTo(twipToPx(8306), 3);
    expect(f.relativeH).toBe("page");
    expect(f.relativeV).toBe("page");
    expect(f.alignH).toBe("center");
    expect(f.alignV).toBe("bottom");
    expect(f.yPx).toBeCloseTo(twipToPx(13145), 3);
    expect(f.wrap).toBe("notBeside");
  });

  it("表格内段落带 framePr 时保留在单元格 blocks 中", () => {
    const doc = parseWithBody(`
  <w:tbl><w:tblPr><w:tblW w:w="5000" w:type="dxa"/></w:tblPr>
    <w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>
    <w:tr><w:tc><w:tcPr><w:tcW w:w="5000" w:type="dxa"/></w:tcPr>
      <w:p><w:pPr><w:framePr w:w="8306" w:hAnchor="page" w:vAnchor="page" w:xAlign="center" w:y="13145"/><w:jc w:val="center"/></w:pPr><w:r><w:t>页底公司</w:t></w:r></w:p>
    </w:tc></w:tr>
  </w:tbl>`);
    const table = doc.blocks[0] as DocTable;
    const p = table.rows[0].cells[0].blocks[0] as DocParagraph;
    expect(p.frame?.alignH).toBe("center");
    expect(p.frame?.yPx).toBeCloseTo(twipToPx(13145), 3);
    expect(paraText(p)).toBe("页底公司");
  });

  it("tblpPr 浮动表格：偏移、锚点与文字绕排距离换算为 px；非浮动表格无 floatTable", () => {
    const doc = parseWithBody(`
  <w:p><w:r><w:t>正文</w:t></w:r></w:p>
  <w:tbl><w:tblPr>
    <w:tblpPr w:leftFromText="120" w:rightFromText="240" w:topFromText="60" w:bottomFromText="180" w:vertAnchor="text" w:horzAnchor="margin" w:tblpY="1673" w:tblpXSpec="center"/>
    <w:tblW w:w="5000" w:type="dxa"/>
  </w:tblPr><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>
    <w:tr><w:tc><w:tcPr><w:tcW w:w="5000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>浮动</w:t></w:r></w:p></w:tc></w:tr>
  </w:tbl>
  <w:tbl><w:tblPr><w:tblW w:w="5000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>
    <w:tr><w:tc><w:tcPr><w:tcW w:w="5000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>普通</w:t></w:r></w:p></w:tc></w:tr>
  </w:tbl>`);
    const ft = doc.blocks[1] as DocTable;
    expect(ft.floatTable).toBeDefined();
    expect(ft.floatTable!.alignH).toBe("center");
    expect(ft.floatTable!.yPx).toBeCloseTo(twipToPx(1673), 3);
    expect(ft.floatTable!.xPx).toBeUndefined();
    expect(ft.floatTable!.relativeH).toBe("margin");
    expect(ft.floatTable!.relativeV).toBe("text");
    expect(ft.floatTable!.leftFromTextPx).toBeCloseTo(twipToPx(120), 3);
    expect(ft.floatTable!.rightFromTextPx).toBeCloseTo(twipToPx(240), 3);
    expect(ft.floatTable!.topFromTextPx).toBeCloseTo(twipToPx(60), 3);
    expect(ft.floatTable!.bottomFromTextPx).toBeCloseTo(twipToPx(180), 3);

    const nt = doc.blocks[2] as DocTable;
    expect(nt.floatTable).toBeUndefined();
  });
});

describe("parseDocx：目录前导点线与 PAGEREF 链接下划线抑制", () => {
  const TOC_STYLES = STYLES.replace(
    "</w:styles>",
    `<w:style w:type="character" w:styleId="afa"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="000000"/><w:sz w:val="20"/><w:u w:val="single"/></w:rPr></w:style>
  <w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/><w:basedOn w:val="Normal"/><w:pPr><w:tabs><w:tab w:val="left" w:pos="454"/><w:tab w:val="right" w:leader="dot" w:pos="8784"/></w:tabs></w:pPr><w:rPr><w:b/></w:rPr></w:style>
</w:styles>`
  );

  function parseWithTocStyles(bodyXml: string): DocDocument {
    const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS}><w:body>
${bodyXml}
  <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr>
</w:body></w:document>`;
    const files = { ...makeDocxFiles(), "word/styles.xml": TOC_STYLES, "word/document.xml": document };
    const zip = new ZipArchive(toArrayBuffer(buildZip(files)), DEFAULT_LIMITS);
    return parseDocx(zip, createCtx());
  }

  it("w:tabs：解析 leader=dot 与制表位位置换算，无 leader 的制表位不带 leader", () => {
    const doc = parseWithTocStyles(`
  <w:p><w:pPr><w:pStyle w:val="TOC1"/></w:pPr>
    <w:hyperlink w:anchor="_Toc1"><w:r><w:rPr><w:rStyle w:val="afa"/></w:rPr><w:t>概述</w:t></w:r></w:hyperlink></w:p>`);
    const p = doc.blocks[0] as DocParagraph;
    expect(p.tabs).toHaveLength(2);
    expect(p.tabs![0].val).toBe("left");
    expect(p.tabs![0].posPx).toBeCloseTo(twipToPx(454), 3);
    expect(p.tabs![0].leader).toBeUndefined();
    expect(p.tabs![1].val).toBe("right");
    expect(p.tabs![1].posPx).toBeCloseTo(twipToPx(8784), 3);
    expect(p.tabs![1].leader).toBe("dot");
  });

  it("目录域条目（hyperlink 内含 PAGEREF）：链接字符样式下划线被抑制，run 直接 w:u 仍保留", () => {
    const doc = parseWithTocStyles(`
  <w:p><w:pPr><w:pStyle w:val="TOC1"/></w:pPr>
    <w:hyperlink w:anchor="_Toc1" w:history="1">
      <w:r><w:rPr><w:rStyle w:val="afa"/></w:rPr><w:t>项目范围</w:t></w:r>
      <w:r><w:rPr><w:rStyle w:val="afa"/></w:rPr><w:tab/></w:r>
      <w:r><w:fldChar w:fldCharType="begin"/></w:r>
      <w:r><w:instrText xml:space="preserve"> PAGEREF _Toc1 \\h </w:instrText></w:r>
      <w:r><w:fldChar w:fldCharType="separate"/></w:r>
      <w:r><w:rPr><w:rStyle w:val="afa"/></w:rPr><w:t>2</w:t></w:r>
      <w:r><w:fldChar w:fldCharType="end"/></w:r>
    </w:hyperlink>
    <w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t>下划线</w:t></w:r>
  </w:p>`);
    const p = doc.blocks[0] as DocParagraph;
    const runs = p.runs.filter(r => r.text.length > 0);
    const title = runs.find(r => r.text === "项目范围")!;
    const num = runs.find(r => r.text === "2")!;
    const underlined = runs.find(r => r.text === "下划线")!;
    expect(title.underline).toBeUndefined();
    expect(num.underline).toBeUndefined();
    expect(title.link).toBe("#_Toc1");
    expect(num.link).toBe("#_Toc1");
    expect(title.bold).toBe(true);
    expect(underlined.underline).toBe(true);
  });

  it("普通超链接（无 PAGEREF）：w:hyperlink 容器不自动加样式，run 显式 rStyle=Hyperlink 时套用下划线", () => {
    const doc = parseWithTocStyles(`
  <w:p><w:hyperlink r:id="rId5"><w:r><w:t>官网</w:t></w:r></w:hyperlink></w:p>
  <w:p><w:hyperlink r:id="rId5"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr><w:t>带样式</w:t></w:r></w:hyperlink></w:p>`);
    const plain = ((doc.blocks[0] as DocParagraph).runs).find(r => r.text === "官网")!;
    expect(plain.link).toBe("https://example.com/");
    expect(plain.underline).toBeUndefined();
    const styled = ((doc.blocks[1] as DocParagraph).runs).find(r => r.text === "带样式")!;
    expect(styled.underline).toBe(true);
    expect(styled.color).toBe("#0563c1");
  });
});

describe("parseDocx：中文编号、DrawingML 线条与自适应页脚文本框", () => {
  const WPS_NS = 'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"';

  function parseCustomDocx(bodyXml: string, extraParts: Record<string, string | Uint8Array> = {}): DocDocument {
    const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS} ${WPS_NS}><w:body>
${bodyXml}
  <w:sectPr>
    <w:footerReference w:type="default" r:id="rId4"/>
    <w:pgSz w:w="12240" w:h="15840"/>
    <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>
  </w:sectPr>
</w:body></w:document>`;
    const files: Record<string, string | Uint8Array> = {
      ...makeDocxFiles(),
      "word/document.xml": document,
      ...extraParts
    };
    const zip = new ZipArchive(toArrayBuffer(buildZip(files)), DEFAULT_LIMITS);
    return parseDocx(zip, createCtx());
  }

  it("japaneseCounting 编号格式输出中文数字", () => {
    const numbering = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering ${W}>
  <w:abstractNum w:abstractNumId="0">
    <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="japaneseCounting"/><w:lvlText w:val="%1、"/></w:lvl>
  </w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
</w:numbering>`;
    const doc = parseCustomDocx(
      `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>登录</w:t></w:r></w:p>
  <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>通知</w:t></w:r></w:p>`,
      { "word/numbering.xml": numbering }
    );
    expect((doc.blocks[0] as DocParagraph).list?.number).toBe("一、");
    expect((doc.blocks[1] as DocParagraph).list?.number).toBe("二、");
  });

  it("DrawingML 直线形状解析为 vline（位置、长度、颜色与线宽）", () => {
    const doc = parseCustomDocx(`
  <w:p>
    <w:r><w:t>竖线</w:t></w:r>
    <w:r>
      <w:drawing>
        <wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="251661312" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">
          <wp:positionH relativeFrom="page"><wp:posOffset>382270</wp:posOffset></wp:positionH>
          <wp:positionV relativeFrom="paragraph"><wp:posOffset>212725</wp:posOffset></wp:positionV>
          <wp:extent cx="0" cy="342900"/>
          <wp:wrapNone/>
          <wp:docPr id="7" name="直线 7"/>
          <a:graphic>
            <a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">
              <wps:wsp>
                <wps:cNvCnPr/>
                <wps:spPr>
                  <a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="342900"/></a:xfrm>
                  <a:prstGeom prst="line"><a:avLst/></a:prstGeom>
                  <a:ln w="28588"><a:solidFill><a:srgbClr val="58D59D"/></a:solidFill></a:ln>
                </wps:spPr>
                <wps:bodyPr/>
              </wps:wsp>
            </a:graphicData>
          </a:graphic>
        </wp:anchor>
      </w:drawing>
    </w:r>
  </w:p>`);
    const p = doc.blocks[0] as DocParagraph;
    const vline = p.runs.find(r => r.vline)?.vline;
    expect(vline).toBeDefined();
    expect(vline!.color).toBe("#58d59d");
    expect(vline!.widthPx).toBeCloseTo(3, 1);
    expect(vline!.x1Px).toBeCloseTo(0, 1);
    expect(vline!.x2Px).toBeCloseTo(0, 1);
    expect(vline!.y2Px).toBeCloseTo(36, 1);
    expect(vline!.float.relativeH).toBe("page");
    expect(vline!.float.relativeV).toBe("paragraph");
    expect(vline!.float.xPx).toBeCloseTo(40.13, 1);
    expect(vline!.float.yPx).toBeCloseTo(22.33, 1);
  });

  it("页脚锚定文本框：解析 spAutoFit 与 PAGE 域，布局后显示当前页码并预留底部空间", () => {
    const footer = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr ${W} ${NS} ${WPS_NS}>
  <w:p>
    <w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>
    <w:r>
      <w:rPr><w:sz w:val="18"/></w:rPr>
      <w:drawing>
        <wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="251659264" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">
          <wp:positionH relativeFrom="margin"><wp:align>center</wp:align></wp:positionH>
          <wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>
          <wp:extent cx="1828800" cy="1828800"/>
          <wp:wrapNone/>
          <wp:docPr id="9" name="文本框 9"/>
          <a:graphic>
            <a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">
              <wps:wsp>
                <wps:cNvSpPr txBox="1"/>
                <wps:spPr>
                  <a:xfrm><a:off x="0" y="0"/><a:ext cx="1828800" cy="1828800"/></a:xfrm>
                  <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
                </wps:spPr>
                <wps:txbx>
                  <w:txbxContent>
                    <w:p>
                      <w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>
                      <w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r>
                      <w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>
                      <w:r><w:fldChar w:fldCharType="separate"/></w:r>
                      <w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:t>1</w:t></w:r>
                      <w:r><w:fldChar w:fldCharType="end"/></w:r>
                    </w:p>
                  </w:txbxContent>
                </wps:txbx>
                <wps:bodyPr><a:spAutoFit/></wps:bodyPr>
              </wps:wsp>
            </a:graphicData>
          </a:graphic>
        </wp:anchor>
      </w:drawing>
    </w:r>
  </w:p>
</w:ftr>`;
    const doc = parseCustomDocx(`<w:p><w:r><w:t>正文</w:t></w:r></w:p>`, { "word/footer1.xml": footer });
    const fp = doc.footer!.blocks[0] as DocParagraph;
    const tb = fp.runs.find(r => r.textbox)?.textbox;
    expect(tb?.autoFit).toBe(true);
    expect(tb?.float?.relativeH).toBe("margin");
    expect(tb?.float?.alignH).toBe("center");
    expect(tb?.float?.relativeV).toBe("paragraph");
    const inner = tb!.blocks[0] as DocParagraph;
    expect(inner.runs.some(r => r.pageField === "PAGE")).toBe(true);

    const res = layoutDocument(doc);
    const box = res.pages[0].items.find((it): it is LayoutTextBoxItem => it.kind === "textbox");
    expect(box).toBeDefined();
    const boxText = box!.items
      .filter((it): it is LayoutTextItem => it.kind === "text")
      .map(it => it.text)
      .join("");
    expect(boxText).toBe("1");
    expect(box!.w).toBeLessThan(50);
    const contentCenter = (doc.marginLeftPx + (doc.pageWidthPx - doc.marginRightPx)) / 2;
    expect(box!.x + box!.w / 2).toBeCloseTo(contentCenter, 1);
    expect(box!.y + box!.h).toBeCloseTo(doc.pageHeightPx - doc.footer!.distancePx!, 1);
    expect(res.pages[0].contentBottomPx).toBeLessThanOrEqual(box!.y + 0.5);
  });

  it("标题样式默认开启 keepNext（styles.xml 未写也生效），显式关闭时尊重原值", () => {
    const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${W}>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="H1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/>
    <w:pPr><w:keepLines/></w:pPr><w:rPr><w:sz w:val="48"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="H2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/>
    <w:pPr><w:keepNext w:val="0"/></w:pPr>
  </w:style>
</w:styles>`;
    const doc = parseCustomDocx(
      `<w:p><w:pPr><w:pStyle w:val="H1"/></w:pPr><w:r><w:t>标题</w:t></w:r></w:p>
  <w:p><w:pPr><w:pStyle w:val="H2"/></w:pPr><w:r><w:t>二级</w:t></w:r></w:p>
  <w:p><w:r><w:t>正文</w:t></w:r></w:p>`,
      { "word/styles.xml": styles }
    );
    const h1 = doc.blocks[0] as DocParagraph;
    const h2 = doc.blocks[1] as DocParagraph;
    const body = doc.blocks[2] as DocParagraph;
    expect(h1.keepNext).toBe(true);
    expect(h1.keepLines).toBe(true);
    expect(h2.keepNext).toBeUndefined();
    expect(body.keepNext).toBeUndefined();
  });

  it("孤行控制（w:widowControl）：显式关闭解析为 false，缺省/开启不输出（布局层默认启用）", () => {
    const doc = parseCustomDocx(`
  <w:p><w:pPr><w:widowControl w:val="0"/></w:pPr><w:r><w:t>关闭</w:t></w:r></w:p>
  <w:p><w:pPr><w:widowControl/></w:pPr><w:r><w:t>开启</w:t></w:r></w:p>
  <w:p><w:r><w:t>默认</w:t></w:r></w:p>`);
    expect((doc.blocks[0] as DocParagraph).widowControl).toBe(false);
    expect((doc.blocks[1] as DocParagraph).widowControl).toBeUndefined();
    expect((doc.blocks[2] as DocParagraph).widowControl).toBeUndefined();
  });

  it("段落标记字号：取 pPr/rPr 显式 sz，缺省继承样式默认字号", () => {
    const doc = parseCustomDocx(`
  <w:p>
    <w:pPr><w:pStyle w:val="Heading1"/><w:rPr><w:sz w:val="27"/></w:rPr></w:pPr>
    <w:r><w:rPr><w:sz w:val="19"/></w:rPr><w:t>返回数据</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
    <w:r><w:t>继承样式字号</w:t></w:r>
  </w:p>
  <w:p><w:r><w:t>普通正文</w:t></w:r></w:p>`);
    const explicit = doc.blocks[0] as DocParagraph;
    expect(explicit.defaultSizePt).toBeCloseTo(9.5, 3);
    expect(explicit.markSizePt).toBeCloseTo(13.5, 3);
    const inherited = doc.blocks[1] as DocParagraph;
    expect(inherited.markSizePt).toBeCloseTo(18, 3);
    const plain = doc.blocks[2] as DocParagraph;
    // 默认样式无 rPr sz 时不额外设置段落标记字号（沿用正文行高）
    expect(plain.markSizePt).toBeUndefined();
  });
});

describe("parseDocx：修订最终视图、段落边框、表格边距与文档网格", () => {
  function parseWithBody(bodyXml: string, sectPrExtra = ""): DocDocument {
    const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS}><w:body>
${bodyXml}
  <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/>${sectPrExtra}</w:sectPr>
</w:body></w:document>`;
    const files = { ...makeDocxFiles(), "word/document.xml": document };
    const zip = new ZipArchive(toArrayBuffer(buildZip(files)), DEFAULT_LIMITS);
    return parseDocx(zip, createCtx());
  }

  it("修订最终视图：忽略 w:del、保留 w:ins，段落标记被删除的段与下段合并", () => {
    const doc = parseWithBody(`
  <w:p><w:r><w:t>保留</w:t></w:r><w:del w:id="1" w:author="a" w:date="2020-01-01T00:00:00Z"><w:r><w:delText>删除</w:delText></w:r></w:del><w:ins w:id="2" w:author="a" w:date="2020-01-01T00:00:00Z"><w:r><w:t>插入</w:t></w:r></w:ins></w:p>
  <w:p><w:pPr><w:rPr><w:del w:id="3" w:author="a" w:date="2020-01-01T00:00:00Z"/></w:rPr></w:pPr><w:r><w:t>前段</w:t></w:r></w:p>
  <w:p><w:r><w:t>后段</w:t></w:r></w:p>
  <w:p><w:pPr><w:rPr><w:del w:id="4" w:author="a" w:date="2020-01-01T00:00:00Z"/></w:rPr></w:pPr></w:p>
  <w:p><w:r><w:t>尾段</w:t></w:r></w:p>`);
    expect(doc.blocks).toHaveLength(3);
    expect(paraText(doc.blocks[0] as DocParagraph)).toBe("保留插入");
    expect(paraText(doc.blocks[1] as DocParagraph)).toBe("前段后段");
    expect(paraText(doc.blocks[2] as DocParagraph)).toBe("尾段");
  });

  it("修订最终视图：跳过被删除的表格行，整表删除时省略该表格", () => {
    const doc = parseWithBody(`
  <w:tbl><w:tblPr><w:tblW w:w="5000" w:type="dxa"/></w:tblPr>
    <w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>
    <w:tr><w:trPr><w:del w:id="1" w:author="a" w:date="2020-01-01T00:00:00Z"/></w:trPr><w:tc><w:tcPr><w:tcW w:w="5000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>已删除行</w:t></w:r></w:p></w:tc></w:tr>
    <w:tr><w:tc><w:tcPr><w:tcW w:w="5000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>保留行</w:t></w:r></w:p></w:tc></w:tr>
  </w:tbl>
  <w:tbl><w:tblPr><w:tblW w:w="5000" w:type="dxa"/></w:tblPr>
    <w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>
    <w:tr><w:trPr><w:del w:id="2" w:author="a" w:date="2020-01-01T00:00:00Z"/></w:trPr><w:tc><w:tcPr><w:tcW w:w="5000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>整表删除</w:t></w:r></w:p></w:tc></w:tr>
  </w:tbl>`);
    expect(doc.blocks).toHaveLength(1);
    const table = doc.blocks[0] as DocTable;
    expect(table.rows).toHaveLength(1);
    expect(paraText(table.rows[0].cells[0].blocks[0] as DocParagraph)).toBe("保留行");
  });

  it("段落四边框（w:pBdr top/bottom/left/right）解析为 DocParagraph 边框", () => {
    const doc = parseWithBody(`
  <w:p><w:pPr><w:pBdr>
    <w:top w:val="single" w:sz="12" w:space="1" w:color="FF0000"/>
    <w:left w:val="single" w:sz="6" w:space="4" w:color="00FF00"/>
    <w:bottom w:val="single" w:sz="8" w:space="1" w:color="0000FF"/>
    <w:right w:val="single" w:sz="4" w:space="1" w:color="333333"/>
  </w:pBdr></w:pPr><w:r><w:t>带框标题</w:t></w:r></w:p>
  <w:p><w:pPr><w:pBdr><w:top w:val="none" w:sz="4"/></w:pBdr></w:pPr><w:r><w:t>无框</w:t></w:r></w:p>`);
    const bordered = doc.blocks[0] as DocParagraph;
    expect(bordered.borderTop?.color.toLowerCase()).toBe("#ff0000");
    expect(bordered.borderBottom?.color.toLowerCase()).toBe("#0000ff");
    expect(bordered.borderLeft?.color.toLowerCase()).toBe("#00ff00");
    expect(bordered.borderRight?.color.toLowerCase()).toBe("#333333");
    expect(bordered.borderTop!.widthPx).toBeGreaterThan(0);
    expect(bordered.borderBottom!.widthPx).toBeGreaterThan(0);
    expect(bordered.borderLeft!.widthPx).toBeGreaterThan(0);
    expect(bordered.borderRight!.widthPx).toBeGreaterThan(0);
    // val=none 不输出边框
    const plain = doc.blocks[1] as DocParagraph;
    expect(plain.borderTop).toBeUndefined();
  });

  it("表格单元格上下边距（tblCellMar top/bottom）解析并在布局中参与行高", () => {
    const makeTable = (cellMar: string): DocTable => {
      const doc = parseWithBody(`
  <w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/><w:tblLayout w:type="fixed"/>${cellMar}</w:tblPr>
    <w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>
    <w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>
      <w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:t>单元格</w:t></w:r></w:p>
    </w:tc></w:tr>
  </w:tbl>`);
      return doc.blocks[0] as DocTable;
    };
    const zero = makeTable(`<w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar>`);
    expect(zero.cellMarginTopPx).toBe(0);
    expect(zero.cellMarginBottomPx).toBe(0);
    const padded = makeTable(`<w:tblCellMar><w:top w:w="240" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="240" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar>`);
    expect(padded.cellMarginTopPx).toBeCloseTo(twipToPx(240), 3);
    expect(padded.cellMarginBottomPx).toBeCloseTo(twipToPx(240), 3);

    const layoutOf = (t: DocTable) => layoutDocument(parseWithTableDoc(t));
    function parseWithTableDoc(t: DocTable): DocDocument {
      return {
        format: "docx",
        pageWidthPx: 595.3,
        pageHeightPx: 841.9,
        marginTopPx: 72,
        marginRightPx: 72,
        marginBottomPx: 72,
        marginLeftPx: 72,
        blocks: [t],
        assets: {}
      };
    }
    const y0 = layoutOf(zero).pages[0].items.find(it => it.kind === "text")!;
    const y1 = layoutOf(padded).pages[0].items.find(it => it.kind === "text")!;
    expect(y1.y - y0.y).toBeCloseTo(twipToPx(240), 1);
  });

  it("docGrid 网格行高回填到段落与表格单元格，snapToGrid=0 显式关闭", () => {
    const doc = parseWithBody(
      `
  <w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:t>对齐网格</w:t></w:r></w:p>
  <w:p><w:pPr><w:snapToGrid w:val="0"/><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:t>关闭网格</w:t></w:r></w:p>
  <w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:t>默认倍数</w:t></w:r></w:p>`,
      `<w:docGrid w:type="lines" w:linePitch="332"/>`
    );
    expect(doc.sections?.[0]?.gridLinePx).toBeCloseTo(twipToPx(332), 3);
    const aligned = doc.blocks[0] as DocParagraph;
    const off = doc.blocks[1] as DocParagraph;
    const times = doc.blocks[2] as DocParagraph;
    expect(aligned.gridLinePx).toBeCloseTo(twipToPx(332), 3);
    expect(aligned.snapToGrid).toBeUndefined();
    expect(off.gridLinePx).toBeCloseTo(twipToPx(332), 3);
    expect(off.snapToGrid).toBe(false);
    expect(times.lineSpacing).toBeCloseTo(1.08, 2);

    const page = layoutDocument(doc).pages[0];
    const texts = page.items.filter((it): it is LayoutTextItem => it.kind === "text");
    const h = (label: string) => texts.find(t => t.text.startsWith(label))!.h;
    // 12pt（16px）宋体自然行高 16*1.3=20.8px < 网格 22.13px，取网格行高
    expect(h("对齐网格")).toBeCloseTo(twipToPx(332), 1);
    // 显式关闭对齐网格后回到自然行高 12pt * 1.3
    expect(h("关闭网格")).toBeCloseTo(ptToPx(12) * 1.3, 1);
    // 未显式指定行距时继承默认 1.08 倍，网格行高 × 1.08
    expect(h("默认倍数")).toBeCloseTo(twipToPx(332) * (259 / 240), 1);
  });

  it("表格单元格内锚定浮动图片：解析为浮动图片，并在布局中随单元格定位", () => {
    const doc = parseWithBody(`
  <w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>
    <w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>
    <w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>
      <w:p><w:r><w:t>单元格文字</w:t></w:r><w:r><w:drawing>
        <wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="251659264" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">
          <wp:positionH relativeFrom="column"><wp:posOffset>190500</wp:posOffset></wp:positionH>
          <wp:positionV relativeFrom="paragraph"><wp:posOffset>381000</wp:posOffset></wp:positionV>
          <wp:extent cx="952500" cy="476250"/>
          <wp:wrapNone/>
          <wp:docPr id="11" name="单元格浮动图片"/>
          <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
            <pic:pic><pic:blipFill><a:blip r:embed="rId6"/></pic:blipFill></pic:pic>
          </a:graphicData></a:graphic>
        </wp:anchor>
      </w:drawing></w:r></w:p>
    </w:tc></w:tr>
  </w:tbl>`);
    const table = doc.blocks[0] as DocTable;
    const inner = table.rows[0].cells[0].blocks[0] as DocParagraph;
    const img = inner.runs.find(r => r.image)?.image;
    expect(img?.float).toBeDefined();
    expect(img?.float?.relativeV).toBe("paragraph");

    const page = layoutDocument(doc).pages[0];
    const images = page.items.filter((it): it is LayoutImageItem => it.kind === "image");
    expect(images).toHaveLength(1);
    const text = page.items.find((it): it is LayoutTextItem => it.kind === "text" && it.text.includes("单元格文字"))!;
    const tableLeft = doc.marginLeftPx ?? 72;
    // 水平偏移相对单元格内容区（左边距 108twip 叠加）
    expect(images[0].x).toBeCloseTo(tableLeft + twipToPx(108) + 20, 1);
    // 垂直偏移相对锚点段落顶部
    expect(images[0].y).toBeCloseTo(text.y + 40, 1);
  });
});
