import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, type ParseContext } from "@open-loom.com/fileviewer-core";
import { buildZip } from "../../../../test-utils/zip-builder";
import { decodeCellRef, parseXlsx } from "../xlsx/parse";
import { parseWorkbook, detectSheet } from "../parse";
import { evaluateConditionalFormatting } from "../conditional";
import { resolveDvList } from "../formula";
import { ZipArchive } from "@open-loom.com/fileviewer-core";

export function createTestCtx(): ParseContext {
  return {
    limits: DEFAULT_LIMITS,
    warn: () => {},
    progress: () => {},
    isAborted: () => false,
    throwIfAborted: () => {}
  };
}

function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  const out = new ArrayBuffer(u8.byteLength);
  new Uint8Array(out).set(u8);
  return out;
}

const THEME_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office">
  <a:themeElements>
    <a:clrScheme name="Office">
      <a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>
      <a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="44546A"/></a:dk2>
      <a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>
      <a:accent1><a:srgbClr val="4472C4"/></a:accent1>
      <a:accent2><a:srgbClr val="ED7D31"/></a:accent2>
      <a:accent3><a:srgbClr val="A5A5A5"/></a:accent3>
      <a:accent4><a:srgbClr val="FFC000"/></a:accent4>
      <a:accent5><a:srgbClr val="5B9BD5"/></a:accent5>
      <a:accent6><a:srgbClr val="70AD47"/></a:accent6>
      <a:hlink><a:srgbClr val="0563C1"/></a:hlink>
      <a:folHlink><a:srgbClr val="954F72"/></a:folHlink>
    </a:clrScheme>
  </a:themeElements>
</a:theme>`;

function buildSampleXlsx(): Uint8Array {
  return buildZip({
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
</Types>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <workbookPr date1904="0"/>
  <sheets>
    <sheet name="数据" sheetId="1" r:id="rId1"/>
    <sheet name="第二页" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>`,
    "xl/sharedStrings.xml": `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="4" uniqueCount="4">
  <si><t>名称</t></si>
  <si><t>Apple</t></si>
  <si><r><rPr><b/></rPr><t>富</t></r><r><t>文本</t></r></si>
  <si><t xml:space="preserve"> 带空格 </t></si>
</sst>`,
    "xl/theme/theme1.xml": THEME_XML,
    "xl/styles.xml": `<?xml version="1.0" encoding="UTF-8"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="2">
    <numFmt numFmtId="164" formatCode="yyyy&quot;年&quot;m&quot;月&quot;d&quot;日&quot;"/>
    <numFmt numFmtId="165" formatCode="0.00%"/>
  </numFmts>
  <fonts count="3">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><i/><u/><strike/><sz val="14"/><color rgb="FFFF0000"/><name val="微软雅黑"/></font>
    <font><sz val="11"/><color theme="4" tint="-0.25"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border/>
    <border>
      <left style="thin"><color rgb="FF000000"/></left>
      <bottom style="medium"><color rgb="FF0000FF"/></bottom>
    </border>
  </borders>
  <cellXfs count="5">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1">
      <alignment horizontal="center" vertical="center" wrapText="1"/>
    </xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0"/>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="0"/>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="0"/>
  </cellXfs>
</styleSheet>`,
    "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews>
    <sheetView workbookViewId="0">
      <pane xSplit="1" ySplit="2" topLeftCell="B3" activePane="bottomRight" state="frozen"/>
    </sheetView>
  </sheetViews>
  <sheetFormatPr defaultRowHeight="15"/>
  <cols>
    <col min="1" max="1" width="16" customWidth="1"/>
    <col min="4" max="4" width="12" customWidth="1" hidden="1"/>
  </cols>
  <sheetData>
    <row r="1" ht="24" customHeight="1">
      <c r="A1" t="s" s="1"><v>0</v></c>
      <c r="B1" t="s"><v>1</v></c>
      <c r="C1" t="inlineStr"><is><t>行内</t></is></c>
      <c r="E1" s="4"><v>7</v></c>
    </row>
    <row r="2">
      <c r="A2"><v>1234.5</v></c>
      <c r="B2" s="3"><v>0.256</v></c>
      <c r="C2" t="b"><v>1</v></c>
      <c r="D2" t="e"><v>#DIV/0!</v></c>
    </row>
    <row r="3">
      <c r="A3" s="2"><v>45000</v></c>
      <c r="B3" t="str"><f>CONCAT("a","b")</f><v>ab</v></c>
      <c r="C3" t="s"><v>2</v></c>
      <c r="D3" t="s"><v>3</v></c>
    </row>
    <row r="4" hidden="1">
      <c r="A4"><v>999</v></c>
    </row>
  </sheetData>
  <mergeCells count="1"><mergeCell ref="A3:B3"/></mergeCells>
</worksheet>`,
    "xl/worksheets/sheet2.xml": `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>第二页内容</t></is></c></row>
  </sheetData>
</worksheet>`
  });
}

describe("decodeCellRef", () => {
  it("解析列字母与行号", () => {
    expect(decodeCellRef("A1")).toEqual({ r: 0, c: 0 });
    expect(decodeCellRef("Z10")).toEqual({ r: 9, c: 25 });
    expect(decodeCellRef("AA1")).toEqual({ r: 0, c: 26 });
    expect(decodeCellRef("AB12")).toEqual({ r: 11, c: 27 });
    expect(decodeCellRef("XFD1048576")).toEqual({ r: 1048575, c: 16383 });
  });
});

describe("xlsx 解析", () => {
  it("detectSheet 识别 xlsx 结构权重为 100", () => {
    const buf = toArrayBuffer(buildSampleXlsx());
    expect(detectSheet(buf)).toBe(100);
  });

  it("xlsb（ZIP 含 xl/workbook.bin）由 detectSheet 识别为 100", () => {
    const xlsb = toArrayBuffer(buildZip({ "xl/workbook.bin": new Uint8Array([1, 2, 3, 4]) }));
    expect(detectSheet(xlsb)).toBe(100);
    expect(detectSheet(xlsb, { container: "zip", entries: ["xl/Workbook.bin"] })).toBe(100);
  });

  it("富文本片段保留各 run 的字体与颜色（sharedStrings / inlineStr），纯文本不产生 runs", () => {
    const zip = buildZip({
      "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
</Types>`,
      "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="富文本" sheetId="1" r:id="rId1"/></sheets>
</workbook>`,
      "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
</Relationships>`,
      "xl/sharedStrings.xml": `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2" uniqueCount="2">
  <si><r><rPr><b/><sz val="11"/><color indexed="10"/><rFont val="微软雅黑"/><charset val="134"/></rPr><t>*</t></r><r><rPr><b/><sz val="11"/><color theme="1"/><rFont val="微软雅黑"/><charset val="134"/></rPr><t>计划名称</t></r></si>
  <si><t>纯文本</t></si>
</sst>`,
      "xl/theme/theme1.xml": THEME_XML,
      "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="s"><v>0</v></c>
      <c r="B1" t="inlineStr"><is><r><rPr><i/><color rgb="FFFF0000"/></rPr><t>注</t></r><r><rPr><color rgb="FF000000"/></rPr><t>记</t></r></is></c>
      <c r="C1" t="s"><v>1</v></c>
    </row>
  </sheetData>
</worksheet>`
    });
    const doc = parseWorkbook(toArrayBuffer(zip), createTestCtx());
    const s = doc.sheets[0];
    // sharedStrings：片段文本拼接等于 v，各 run 保留颜色/字体/粗体/字号
    expect(s.rows[0][0].v).toBe("*计划名称");
    expect(s.rows[0][0].runs).toEqual([
      { t: "*", bold: true, sizePt: 11, font: "微软雅黑", color: "#FF0000" },
      { t: "计划名称", bold: true, sizePt: 11, font: "微软雅黑", color: "#000000" }
    ]);
    // inlineStr 富文本同样保留片段
    expect(s.rows[0][1].v).toBe("注记");
    expect(s.rows[0][1].runs).toEqual([
      { t: "注", italic: true, color: "#FF0000" },
      { t: "记", color: "#000000" }
    ]);
    // 纯文本 <si><t> 不产生 runs
    expect(s.rows[0][2].v).toBe("纯文本");
    expect(s.rows[0][2].runs).toBeUndefined();
  });

  it("解析多工作表、单元格类型与格式", () => {
    const buf = toArrayBuffer(buildSampleXlsx());
    const doc = parseWorkbook(buf, createTestCtx());
    expect(doc.format).toBe("xlsx");
    expect(doc.sheets.map(s => s.name)).toEqual(["数据", "第二页"]);

    const s1 = doc.sheets[0];
    // 共享字符串 / 行内字符串
    expect(s1.rows[0][0]).toMatchObject({ v: "名称", s: 1, type: "s" });
    expect(s1.rows[0][1]).toMatchObject({ v: "Apple", type: "s" });
    expect(s1.rows[0][2]).toMatchObject({ v: "行内", type: "s" });
    // 数字默认与百分比
    expect(s1.rows[1][0]).toMatchObject({ v: "1234.5", type: "n", raw: 1234.5 });
    expect(s1.rows[1][1].v).toBe("25.60%");
    // 布尔 / 错误
    expect(s1.rows[1][2]).toMatchObject({ v: "TRUE", type: "b" });
    expect(s1.rows[1][3]).toMatchObject({ v: "#DIV/0!", type: "e" });
    // 自定义日期格式
    expect(s1.rows[2][0].v).toBe("2023年3月15日");
    // 公式缓存字符串结果
    expect(s1.rows[2][1]).toMatchObject({ v: "ab", type: "str", f: 'CONCAT("a","b")' });
    // 富文本拼接与保留空格
    expect(s1.rows[2][2].v).toBe("富文本");
    expect(s1.rows[2][2].runs).toEqual([{ t: "富", bold: true }, { t: "文本" }]);
    expect(s1.rows[2][3].v).toBe(" 带空格 ");
    // 隐藏行中的值仍被解析
    expect(s1.rows[3][0].v).toBe("999");
    // 主题色字体单元格
    expect(s1.rows[0][4].v).toBe("7");

    // 布局信息
    expect(s1.colWidths?.[0]).toBe(112); // 16 字符 × 默认字体 Calibri 11 MDW 7px
    expect(s1.hiddenCols).toEqual([3]);
    expect(s1.rowHeights?.[0]).toBe(32); // 24pt → 32px
    expect(s1.autoRows).toEqual([1, 2, 3]); // 仅未设 customHeight 的行（第 1 行 24pt 已显式设高）
    expect(s1.hiddenRows).toEqual([3]);
    expect(s1.defaultRowHeightPx).toBe(20);
    expect(s1.merges).toEqual([{ r1: 2, c1: 0, r2: 2, c2: 1 }]);
    expect(s1.freeze).toEqual({ rows: 2, cols: 1 });

    // 第二页
    expect(doc.sheets[1].rows[0][0].v).toBe("第二页内容");
  });

  it("解析样式：字体、填充、边框、对齐与主题色", () => {
    const buf = toArrayBuffer(buildSampleXlsx());
    const doc = parseWorkbook(buf, createTestCtx());
    const st = doc.styles[1];
    expect(st.font).toMatchObject({
      bold: true,
      italic: true,
      underline: true,
      strike: true,
      sizePt: 14,
      color: "#FF0000",
      name: "微软雅黑"
    });
    expect(st.fill).toBe("#FFFF00");
    expect(st.border?.left).toEqual({ style: "thin", color: "#000000" });
    expect(st.border?.bottom).toEqual({ style: "medium", color: "#0000FF" });
    expect(st.border?.top).toBeUndefined();
    expect(st.alignH).toBe("center");
    expect(st.alignV).toBe("middle");
    expect(st.wrap).toBe(true);
    // 默认样式：仅含默认字体（Calibri 11），无填充边框
    expect(doc.styles[0].font).toMatchObject({ name: "Calibri", sizePt: 11 });
    expect(doc.styles[0].fill).toBeUndefined();
    expect(doc.styles[0].border).toBeUndefined();
    // 主题色 accent1 (#4472C4) 施加 tint=-0.25 向黑色混合 → #335693
    expect(doc.styles[4].font?.color).toBe("#335693");
  });

  it("列宽按默认字体 MDW 换算：Normal 样式字体优先于 fonts[0]", () => {
    const zip = buildZip({
      "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
</Types>`,
      "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="列宽" sheetId="1" r:id="rId1"/></sheets>
</workbook>`,
      "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
      "xl/styles.xml": `<?xml version="1.0" encoding="UTF-8"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><sz val="11"/><name val="宋体"/></font>
  </fonts>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="1" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`,
      "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetFormatPr defaultColWidth="9" defaultRowHeight="13.5"/>
  <cols><col min="1" max="1" width="9.25" customWidth="1"/><col min="2" max="2" width="16.125" customWidth="1"/></cols>
  <sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>
</worksheet>`
    });
    const doc = parseWorkbook(toArrayBuffer(zip), createTestCtx());
    const s = doc.sheets[0];
    expect(s.colWidths?.[0]).toBe(74); // 9.25 字符 × 宋体 11 MDW 8px
    expect(s.colWidths?.[1]).toBe(129); // 16.125 字符 × 8
    expect(s.defaultColWidthPx).toBe(72); // 9 字符 × 8
  });

  it("等线 11 默认字体按 MDW 8px 换算列宽（Excel 实测 23.5 字符 = 188px）", () => {
    const zip = buildZip({
      "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
</Types>`,
      "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="等线" sheetId="1" r:id="rId1"/></sheets>
</workbook>`,
      "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
      "xl/styles.xml": `<?xml version="1.0" encoding="UTF-8"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="1"><font><sz val="11"/><name val="等线"/></font></fonts>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`,
      "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetFormatPr defaultRowHeight="14.25"/>
  <cols><col min="2" max="2" width="23.5" customWidth="1"/><col min="3" max="3" width="24.625" customWidth="1"/></cols>
  <sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>
</worksheet>`
    });
    const s = parseWorkbook(toArrayBuffer(zip), createTestCtx()).sheets[0];
    expect(s.colWidths?.[1]).toBe(188); // 23.5 × 8
    expect(s.colWidths?.[2]).toBe(197); // 24.625 × 8
    expect(s.defaultColWidthPx).toBe(72); // 8.43 × 8 + 5（未声明默认列宽按 MDW 换算）
  });

  it("缺少 workbook.xml 时抛错", () => {
    const zip = new ZipArchive(buildZip({ "a.txt": "x" }));
    expect(() => parseXlsx(zip, createTestCtx())).toThrow();
  });
});

function buildRichXlsx(): Uint8Array {
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  return buildZip({
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
</Types>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="富样式" sheetId="1" r:id="rId1"/></sheets>
</workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
    "xl/styles.xml": `<?xml version="1.0" encoding="UTF-8"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="12"/><color rgb="FFFFFFFF"/><name val="微软雅黑"/></font>
  </fonts>
  <fills count="5">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/><bgColor indexed="64"/></patternFill></fill>
    <fill>
      <gradientFill degree="90">
        <stop position="0"><color rgb="FFFFFFFF"/></stop>
        <stop position="1"><color rgb="FFFF0000"/></stop>
      </gradientFill>
    </fill>
    <fill><patternFill patternType="darkGrid"><fgColor rgb="FF112233"/><bgColor rgb="FFEEEEEE"/></patternFill></fill>
  </fills>
  <borders count="1"><border/></borders>
  <cellXfs count="3">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
    <xf numFmtId="0" fontId="1" fillId="3" borderId="0"><alignment textRotation="45"/></xf>
    <xf numFmtId="0" fontId="0" fillId="4" borderId="0"/>
  </cellXfs>
  <dxfs count="1">
    <dxf>
      <font><b/><color rgb="FFFFFFFF"/></font>
      <fill><patternFill patternType="solid"><fgColor rgb="FFAA0000"/></patternFill></fill>
    </dxf>
  </dxfs>
</styleSheet>`,
    "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews>
    <sheetView workbookViewId="0">
      <pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/>
    </sheetView>
  </sheetViews>
  <sheetData>
    <row r="1">
      <c r="A1" t="inlineStr" s="1"><is><t>渐变旋转</t></is></c>
      <c r="B1"><v>5</v></c>
      <c r="C1"><v>15</v></c>
      <c r="D1" t="inlineStr" s="2"><is><t>图案</t></is></c>
    </row>
  </sheetData>
  <conditionalFormatting sqref="B1:C1">
    <cfRule type="cellIs" dxfId="0" priority="1" operator="greaterThan"><formula>10</formula></cfRule>
    <cfRule type="dataBar" priority="2"><cfvo type="min"/><cfvo type="max"/><color rgb="FF00AA00"/></cfRule>
  </conditionalFormatting>
  <conditionalFormatting sqref="A1">
    <cfRule type="colorScale" priority="3">
      <colorScale>
        <cfvo type="min"/><cfvo type="max"/>
        <color rgb="FFF8696B"/><color rgb="FF63BE7B"/>
      </colorScale>
    </cfRule>
  </conditionalFormatting>
  <dataValidations count="1">
    <dataValidation type="list" allowBlank="1" showInputMessage="1" promptTitle="选择" prompt="从列表选择" error="无效" sqref="F2:F5">
      <formula1>"甲,乙,丙"</formula1>
    </dataValidation>
  </dataValidations>
  <drawing r:id="rId1" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/>
</worksheet>`,
    "xl/worksheets/_rels/sheet1.xml.rels": `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="../comments1.xml"/>
</Relationships>`,
    "xl/drawings/drawing1.xml": `<?xml version="1.0" encoding="UTF-8"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <xdr:twoCellAnchor>
    <xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
    <xdr:to><xdr:col>2</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>4</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
    <xdr:pic>
      <xdr:nvPicPr><xdr:cNvPr id="1" name="pic1" descr="测试图片"/><xdr:cNvPicPr/></xdr:nvPicPr>
      <xdr:blipFill><a:blip r:embed="rId1"/><a:srcRect l="10000"/></xdr:blipFill>
      <xdr:spPr/>
    </xdr:pic>
    <xdr:clientData/>
  </xdr:twoCellAnchor>
</xdr:wsDr>`,
    "xl/drawings/_rels/drawing1.xml.rels": `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>
</Relationships>`,
    "xl/media/image1.png": png,
    "xl/comments1.xml": `<?xml version="1.0" encoding="UTF-8"?>
<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <authors><author>李四</author></authors>
  <commentList>
    <comment ref="A1" authorId="0"><text><r><t>批注文本</t></r></text></comment>
  </commentList>
</comments>`
  });
}

describe("xlsx 阶段 A 升级解析", () => {
  it("渐变/图案填充、旋转、条件格式、数据验证、批注与图片", () => {
    const buf = toArrayBuffer(buildRichXlsx());
    const doc = parseWorkbook(buf, createTestCtx());
    const s = doc.sheets[0];

    // 渐变填充 + 旋转、图案填充
    expect(doc.styles[1].rotation).toBe(45);
    expect(doc.styles[1].fill).toEqual({
      kind: "gradient",
      gradientType: "linear",
      degree: 90,
      stops: [
        { pos: 0, color: "#FFFFFF" },
        { pos: 1, color: "#FF0000" }
      ]
    });
    expect(doc.styles[2].fill).toEqual({
      kind: "pattern",
      pattern: "darkGrid",
      fg: "#112233",
      bg: "#EEEEEE"
    });

    // 四 pane 冻结
    expect(s.freeze).toEqual({ rows: 1, cols: 1 });

    // 条件格式与 dxf
    expect(s.conditionalFormats).toHaveLength(2);
    expect(s.conditionalFormats![0].ranges).toEqual([{ r1: 0, c1: 1, r2: 0, c2: 2 }]);
    expect(s.conditionalFormats![0].rules[0]).toMatchObject({
      type: "cellIs",
      operator: "greaterThan",
      formulas: ["10"],
      dxfId: 0,
      priority: 1
    });
    expect(s.conditionalFormats![0].rules[1]).toMatchObject({ type: "dataBar", barColor: "#00AA00", priority: 2 });
    expect(s.conditionalFormats![1].rules[0]).toMatchObject({
      type: "colorScale",
      colors: ["#F8696B", "#63BE7B"]
    });
    expect(doc.dxfs).toHaveLength(1);
    expect(doc.dxfs![0]).toMatchObject({ bold: true, fontColor: "#FFFFFF", fill: "#AA0000" });

    // 数据验证
    expect(s.dataValidations).toHaveLength(1);
    expect(s.dataValidations![0]).toMatchObject({
      ranges: [{ r1: 1, c1: 5, r2: 4, c2: 5 }],
      type: "list",
      listItems: ["甲", "乙", "丙"],
      allowBlank: true,
      promptTitle: "选择",
      prompt: "从列表选择",
      error: "无效",
      showInputMessage: true
    });

    // 批注
    expect(s.comments).toEqual([{ r: 0, c: 0, author: "李四", text: "批注文本" }]);

    // 图片（A1:C5 → x=0,y=0,w=128,h=80）
    expect(s.images).toHaveLength(1);
    const img = s.images![0];
    expect(img).toMatchObject({
      x: 0,
      y: 0,
      w: 128,
      h: 80,
      mime: "image/png",
      anchor: "twoCell",
      alt: "测试图片"
    });
    expect(img.crop?.left).toBeCloseTo(0.1);
  });
});

function buildFormulaXlsx(): Uint8Array {
  return buildZip({
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
</Types>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="公式" sheetId="1" r:id="rId1"/></sheets>
</workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`,
    "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="C1"><f t="shared" ref="C1:D2" si="0">$A1*B$1+Sheet2!A1+LOG10(B1)+"A1"+SUM(A1:A2)</f><v>0</v></c>
      <c r="D1"><f t="shared" si="0"/><v>0</v></c>
      <c r="F1"><f t="shared" ref="F1:F2" si="1">B1+1</f><v>2</v></c>
    </row>
    <row r="2">
      <c r="C2"><f t="shared" si="0"/><v>0</v></c>
      <c r="D2"><f t="shared" si="0"/><v>0</v></c>
      <c r="E2"><f t="array" ref="E2:E4">A2:A4*2</f><v>4</v></c>
      <c r="F2"><f t="shared" si="1"/></c>
      <c r="G2"><f t="shared" si="9"/></c>
    </row>
  </sheetData>
</worksheet>`
  });
}

describe("xlsx 公式数据结构与共享公式展开", () => {
  it("保存 shared/array 元数据，从格按主格相对引用行列偏移展开", () => {
    const buf = toArrayBuffer(buildFormulaXlsx());
    const doc = parseWorkbook(buf, createTestCtx());
    const s = doc.sheets[0];

    // 共享公式主格：保留文本与组元数据
    expect(s.rows[0][2]).toMatchObject({
      f: '$A1*B$1+Sheet2!A1+LOG10(B1)+"A1"+SUM(A1:A2)',
      fType: "shared",
      fSi: 0,
      fRef: "C1:D2"
    });
    // 同列下移一行（dRow=1, dCol=0）：相对行 +1，$ 绝对列/行不变，函数名与字符串字面量不变
    expect(s.rows[1][2].f).toBe('$A2*B$1+Sheet2!A2+LOG10(B2)+"A1"+SUM(A2:A3)');
    // 同行右移一列（dRow=0, dCol=1）：相对列 +1，字符串 "A1"、LOG10 不变
    expect(s.rows[0][3].f).toBe('$A1*C$1+Sheet2!B1+LOG10(C1)+"A1"+SUM(B1:B2)');
    // 右下各移一格
    expect(s.rows[1][3].f).toBe('$A2*C$1+Sheet2!B2+LOG10(C2)+"A1"+SUM(B2:B3)');

    // 数组公式：保留文本、类型与范围；按 ref 展开求值（A2:A4 为空 → 0*2=0）
    expect(s.rows[1][4]).toMatchObject({
      v: "0",
      f: "A2:A4*2",
      fType: "array",
      fRef: "E2:E4"
    });

    // 无缓存值的从格不被丢弃，展开后保留公式文本并由公式求值得到结果
    expect(s.rows[1][5]).toMatchObject({ v: "1", f: "B2+1", fType: "shared", fSi: 1 });

    // 找不到主格的从格仍保留元数据但不伪造公式
    expect(s.rows[1][6]).toMatchObject({ v: "", fType: "shared", fSi: 9 });
    expect(s.rows[1][6].f).toBeUndefined();
  });
});

/* ============================ 阶段 D：xlsx 图表接入 ============================ */

const CHART_NS = "http://schemas.openxmlformats.org/drawingml/2006/chart";

const CHART_XML = `<?xml version="1.0" encoding="UTF-8"?>
<c:chartSpace xmlns:c="${CHART_NS}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:chart>
    <c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>销量趋势</a:t></a:r></a:p></c:rich></c:tx></c:title>
    <c:plotArea>
      <c:barChart>
        <c:barDir val="col"/><c:grouping val="clustered"/>
        <c:ser>
          <c:tx><c:strRef><c:f>销售!$B$1</c:f></c:strRef></c:tx>
          <c:spPr><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></c:spPr>
          <c:cat><c:strRef><c:f>销售!$A$2:$A$4</c:f></c:strRef></c:cat>
          <c:val><c:numRef><c:f>销售!$B$2:$B$4</c:f></c:numRef></c:val>
        </c:ser>
        <c:ser>
          <c:tx><c:strRef><c:f>$C$1</c:f></c:strRef></c:tx>
          <c:spPr><a:solidFill><a:schemeClr val="accent2"/></a:solidFill></c:spPr>
          <c:cat><c:strRef><c:f>$A$2:$A$4</c:f></c:strRef></c:cat>
          <c:val><c:numRef><c:f>$C$2:$C$4</c:f></c:numRef></c:val>
        </c:ser>
      </c:barChart>
      <c:catAx><c:axPos val="b"/></c:catAx>
      <c:valAx><c:axPos val="l"/></c:valAx>
    </c:plotArea>
    <c:legend><c:legendPos val="b"/></c:legend>
  </c:chart>
</c:chartSpace>`;

const CHART_COLORS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<cs:colorStyle xmlns:cs="http://schemas.microsoft.com/office/drawing/2012/chartStyle" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <a:schemeClr val="accent1"/>
  <a:srgbClr val="FF8800"/>
</cs:colorStyle>`;

const CHART_STYLE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<cs:chartStyle xmlns:cs="http://schemas.microsoft.com/office/drawing/2012/chartStyle" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <cs:chartArea><cs:spPr><a:solidFill><a:srgbClr val="FFF7E6"/></a:solidFill></cs:spPr></cs:chartArea>
</cs:chartStyle>`;

function buildChartXlsx(chartXml: string, withChartParts = true): Uint8Array {
  const png = Uint8Array.from(
    atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="),
    c => c.charCodeAt(0)
  );
  const files: Record<string, string | Uint8Array> = {
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
</Types>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="销售" sheetId="1" r:id="rId1"/></sheets>
</workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`,
    "xl/theme/theme1.xml": THEME_XML,
    "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetFormatPr defaultRowHeight="15"/>
  <sheetData>
    <row r="1">
      <c r="A1" t="inlineStr"><is><t>月份</t></is></c>
      <c r="B1" t="inlineStr"><is><t>销量</t></is></c>
      <c r="C1" t="inlineStr"><is><t>利润</t></is></c>
    </row>
    <row r="2">
      <c r="A2" t="inlineStr"><is><t>1月</t></is></c><c r="B2"><v>120</v></c><c r="C2"><v>30</v></c>
    </row>
    <row r="3">
      <c r="A3" t="inlineStr"><is><t>2月</t></is></c><c r="B3"><v>180</v></c><c r="C3"><v>50</v></c>
    </row>
    <row r="4">
      <c r="A4" t="inlineStr"><is><t>3月</t></is></c><c r="B4"><v>150</v></c><c r="C4"><v>40</v></c>
    </row>
  </sheetData>
  <drawing r:id="rId1" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/>
</worksheet>`,
    "xl/worksheets/_rels/sheet1.xml.rels": `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>
</Relationships>`,
    "xl/drawings/drawing1.xml": `<?xml version="1.0" encoding="UTF-8"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <xdr:twoCellAnchor>
    <xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>5</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
    <xdr:to><xdr:col>5</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>15</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
    <xdr:graphicFrame macro="">
      <xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="销量趋势"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>
      <xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>
      <a:graphic><a:graphicData uri="${CHART_NS}">
        <c:chart xmlns:c="${CHART_NS}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId2"/>
      </a:graphicData></a:graphic>
      <xdr:clientData/>
    </xdr:graphicFrame>
  </xdr:twoCellAnchor>
  <xdr:twoCellAnchor editAs="oneCell">
    <xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
    <xdr:to><xdr:col>1</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
    <xdr:pic>
      <xdr:nvPicPr><xdr:cNvPr id="3" name="pic1"/><xdr:cNvPicPr/></xdr:nvPicPr>
      <xdr:blipFill><a:blip r:embed="rId1" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/></xdr:blipFill>
      <xdr:spPr/>
    </xdr:pic>
    <xdr:clientData/>
  </xdr:twoCellAnchor>
</xdr:wsDr>`,
    "xl/drawings/_rels/drawing1.xml.rels": `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/>
</Relationships>`,
    "xl/media/image1.png": png,
    "xl/charts/chart1.xml": chartXml
  };
  if (withChartParts) {
    files["xl/charts/_rels/chart1.xml.rels"] = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.microsoft.com/office/2011/relationships/chartColorStyle" Target="colors1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.microsoft.com/office/2011/relationships/chartStyle" Target="style1.xml"/>
</Relationships>`;
    files["xl/charts/colors1.xml"] = CHART_COLORS_XML;
    files["xl/charts/style1.xml"] = CHART_STYLE_XML;
  }
  return buildZip(files);
}

describe("xlsx 阶段 D 图表接入", () => {
  it("drawing graphicFrame 解析为 SheetChart，ref 回填数据并回填 chartStyle/chartColorStyle", () => {
    const warnings: string[] = [];
    const ctx = { ...createTestCtx(), warn: (code: string) => warnings.push(code) };
    const doc = parseWorkbook(toArrayBuffer(buildChartXlsx(CHART_XML)), ctx);
    const s = doc.sheets[0];

    // 图片与图表共存于同一 drawing
    expect(s.images).toHaveLength(1);

    expect(s.charts).toHaveLength(1);
    const chart = s.charts![0];
    // from row5 → y=100；to col5 → w=320；to row15 → h=200（默认列宽 64px、行高 20px）
    expect(chart).toMatchObject({ x: 0, y: 100, w: 320, h: 200, anchor: "twoCell" });

    const spec = chart.spec;
    expect(spec.kind).toBe("bar");
    expect(spec.rawType).toBe("barChart");
    expect(spec.title).toBe("销量趋势");
    expect(spec.series).toHaveLength(2);

    // 第一系列：跨表命名引用（带工作表前缀）+ 无缓存 strRef/numRef 经回填
    const s0 = spec.series[0];
    expect(s0.ref?.nameF).toBe("销售!$B$1");
    expect(s0.ref?.catF).toBe("销售!$A$2:$A$4");
    expect(s0.ref?.valF).toBe("销售!$B$2:$B$4");
    expect(s0.name).toBe("销量");
    expect(s0.cats).toEqual(["1月", "2月", "3月"]);
    expect(s0.values).toEqual([120, 180, 150]);
    expect(s0.color).toBe("4472C4");

    // 第二系列：无工作表前缀的引用按当前工作表回填
    const s1 = spec.series[1];
    expect(s1.name).toBe("利润");
    expect(s1.cats).toEqual(["1月", "2月", "3月"]);
    expect(s1.values).toEqual([30, 50, 40]);
    expect(s1.color).toBe("ED7D31");

    // 共享类别取首系列回填后的 cats
    expect(spec.cats).toEqual(["1月", "2月", "3月"]);

    // chartColorStyle 回填色板、chartStyle 回填背景（配色均经主题 accent 映射）
    expect(spec.palette?.slice(0, 2)).toEqual(["4472C4", "FF8800"]);
    expect(spec.background).toBe("#fff7e6");

    // 回填完成后不再有 chart.data / chart.type 告警
    expect(warnings).not.toContain("chart.data");
    expect(warnings).not.toContain("chart.type");
  });

  it("无 style/colors 部件时仍解析图表；无数据且无引用的图表给出 chart.data 告警", () => {
    const emptyChart = `<?xml version="1.0" encoding="UTF-8"?>
<c:chartSpace xmlns:c="${CHART_NS}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:chart>
    <c:plotArea>
      <c:barChart><c:barDir val="col"/><c:grouping val="clustered"/></c:barChart>
      <c:catAx><c:axPos val="b"/></c:catAx>
      <c:valAx><c:axPos val="l"/></c:valAx>
    </c:plotArea>
  </c:chart>
</c:chartSpace>`;
    const warnings: string[] = [];
    const ctx = { ...createTestCtx(), warn: (code: string) => warnings.push(code) };
    const doc = parseWorkbook(toArrayBuffer(buildChartXlsx(emptyChart, false)), ctx);
    const chart = doc.sheets[0].charts![0];
    expect(chart.spec.kind).toBe("bar");
    expect(chart.spec.palette?.slice(0, 1)).toEqual(["4472C4"]);
    expect(chart.spec.background).toBeUndefined();
    expect(warnings).toContain("chart.data");
  });

  it("引用指向缺失工作表时保留空数据（不伪造数值）", () => {
    const missingSheetChart = `<?xml version="1.0" encoding="UTF-8"?>
<c:chartSpace xmlns:c="${CHART_NS}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:chart>
    <c:plotArea>
      <c:lineChart>
        <c:grouping val="standard"/>
        <c:ser>
          <c:tx><c:strRef><c:f>不存在!$B$1</c:f></c:strRef></c:tx>
          <c:cat><c:strRef><c:f>不存在!$A$2:$A$3</c:f></c:strRef></c:cat>
          <c:val><c:numRef><c:f>不存在!$B$2:$B$3</c:f></c:numRef></c:val>
        </c:ser>
      </c:lineChart>
      <c:catAx><c:axPos val="b"/></c:catAx>
      <c:valAx><c:axPos val="l"/></c:valAx>
    </c:plotArea>
  </c:chart>
</c:chartSpace>`;
    const doc = parseWorkbook(toArrayBuffer(buildChartXlsx(missingSheetChart, false)), createTestCtx());
    const spec = doc.sheets[0].charts![0].spec;
    expect(spec.kind).toBe("line");
    expect(spec.series[0].name).toBeUndefined();
    expect(spec.series[0].values).toEqual([]);
  });
});

/* ============================ 阶段 E：公式求值、CF/DV 公式 ============================ */

function buildEvalXlsx(): Uint8Array {
  return buildZip({
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
</Types>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="计算" sheetId="1" r:id="rId1"/><sheet name="字典" sheetId="2" r:id="rId2"/></sheets>
  <definedNames><definedName name="TaxRate">0.13</definedName></definedNames>
</workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
    "xl/styles.xml": `<?xml version="1.0" encoding="UTF-8"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts>
  <fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
  <fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
  <borders count="1"><border/></borders>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/>
  </cellXfs>
  <dxfs count="2">
    <dxf><fill><patternFill><bgColor rgb="FFFF0000"/></patternFill></fill></dxf>
    <dxf><fill><patternFill patternType="solid"><fgColor rgb="FF0000FF"/></patternFill></fill></dxf>
  </dxfs>
</styleSheet>`,
    "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1"><v>2</v></c>
      <c r="B1"><f>A1*A2+TaxRate</f><v>0</v></c>
      <c r="C1"><f>FOOBAR(1)</f><v>7</v></c>
      <c r="D1"><f t="shared" ref="D1:D2" si="0">A1+1</f><v>0</v></c>
      <c r="E1"><f t="array" ref="E1:E2">A1:A2*2</f><v>0</v></c>
      <c r="F1" s="1"><f>DATE(2026,12,19)</f><v>0</v></c>
      <c r="G1"><f>G2+1</f><v>0</v></c>
      <c r="H1"><f>SUM(A1:A3)</f><v>0</v></c>
    </row>
    <row r="2">
      <c r="A2"><v>3</v></c>
      <c r="B2"><f>ROUND(B1,1)</f><v>0</v></c>
      <c r="C2"><f>BARBAZ(2)</f></c>
      <c r="D2"><f t="shared" si="0"/><v>0</v></c>
      <c r="E2"><v>0</v></c>
      <c r="G2"><f>G1+1</f><v>0</v></c>
    </row>
    <row r="3">
      <c r="A3"><v>5</v></c>
      <c r="B3"><f>IF(B1&gt;5,"大","小")</f><v>0</v></c>
      <c r="C3"><v>9</v></c>
    </row>
  </sheetData>
  <conditionalFormatting sqref="A3:C4">
    <cfRule type="expression" dxfId="0" priority="1"><formula>A3&gt;4</formula></cfRule>
  </conditionalFormatting>
  <conditionalFormatting sqref="A1:B3">
    <cfRule type="cellIs" dxfId="1" priority="2" operator="greaterThan"><formula>$A$1+2</formula></cfRule>
  </conditionalFormatting>
  <dataValidations count="1">
    <dataValidation type="list" allowBlank="1" showInputMessage="1" promptTitle="选类别" sqref="H1:H3"><formula1>字典!$A$1:$A$3</formula1></dataValidation>
  </dataValidations>
</worksheet>`,
    "xl/worksheets/sheet2.xml": `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>网络</t></is></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>硬件</t></is></c></row>
    <row r="3"><c r="A3" t="inlineStr"><is><t>软件</t></is></c></row>
  </sheetData>
</worksheet>`
  });
}

describe("xlsx 阶段 E 公式求值", () => {
  it("基础公式、定义名称、共享/数组展开、数字格式与日期序列", () => {
    const doc = parseWorkbook(toArrayBuffer(buildEvalXlsx()), createTestCtx());
    const s = doc.sheets[0];
    // A3 为数值 5；B1 = A1*A2+TaxRate，B2 为数字格式/四舍五入
    expect(s.rows[0][1]).toMatchObject({ raw: 6.13, type: "n" });
    expect(s.rows[1][1].v).toBe("6.1");
    expect(s.rows[2][1]).toMatchObject({ v: "大", type: "str" });
    // SUM 区域
    expect(s.rows[0][7]).toMatchObject({ raw: 10, type: "n" });
    // 共享公式：主从展开后分别按相对行求值
    expect(s.rows[0][3]).toMatchObject({ v: "3", f: "A1+1", fType: "shared" });
    expect(s.rows[1][3]).toMatchObject({ v: "4", f: "A2+1", fType: "shared" });
    // 数组公式按 ref 展开
    expect(s.rows[0][4].v).toBe("4");
    expect(s.rows[1][4].v).toBe("6");
    // DATE + 数值格式（164 yyyy-mm-dd）
    expect(s.rows[0][5].v).toBe("2026-12-19");
    // 公式求值结果同样套用数字格式
    expect(doc.formats?.[1]).toBe("yyyy-mm-dd");
  });

  it("未覆盖函数回退缓存值；无缓存显示 #NAME? 并告警；循环引用迭代一次", () => {
    const warnings: string[] = [];
    const ctx = { ...createTestCtx(), warn: (code: string, message: string) => warnings.push(`${code}:${message}`) };
    const doc = parseWorkbook(toArrayBuffer(buildEvalXlsx()), ctx);
    const s = doc.sheets[0];
    // 未覆盖函数但有缓存值 → 显示缓存值 7
    expect(s.rows[0][2]).toMatchObject({ v: "7", raw: 7 });
    // 未覆盖函数且无缓存 → #NAME?
    expect(s.rows[1][2]).toMatchObject({ v: "#NAME?", type: "e" });
    // 循环引用：G1=G2+1、G2=G1+1，命中 visiting 按 0 迭代一次
    expect(s.rows[0][6].v).toBe("2");
    expect(s.rows[1][6].v).toBe("1");
    expect(warnings.some(w => w.startsWith("sheet.formula:") && w.includes("FOOBAR"))).toBe(true);
    expect(warnings.some(w => w.startsWith("sheet.formula:") && w.includes("BARBAZ") && w.includes("#NAME?"))).toBe(true);
    expect(warnings.some(w => w.startsWith("sheet.formula:") && w.includes("循环引用"))).toBe(true);
  });

  it("条件格式公式规则：expression 相对基准平移 + cellIs 公式边界", () => {
    const doc = parseWorkbook(toArrayBuffer(buildEvalXlsx()), createTestCtx());
    const s = doc.sheets[0];
    const cfs = s.conditionalFormats!;
    const dxfs = doc.dxfs!;
    // expression：sqref A3:C4，公式 A3>4 以左上角 A3 为基准平移相对引用
    // C3=9 → 平移为 C3>4 命中（仅 expression，红色）
    const hitC3 = evaluateConditionalFormatting(s, cfs, dxfs, 2, 2, s.rows[2][2], doc);
    expect(hitC3?.dxf?.fill).toBe("#FF0000");
    // A4（空）平移为 A4>4 → 不命中
    const missA4 = evaluateConditionalFormatting(s, cfs, dxfs, 3, 0, s.rows[3]?.[0], doc);
    expect(missA4).toBeUndefined();
    // A3 同时命中 expression 与 cellIs（后应用规则覆盖）：5>4 → 蓝色
    const hitA3 = evaluateConditionalFormatting(s, cfs, dxfs, 2, 0, s.rows[2][0], doc);
    expect(hitA3?.dxf?.fill).toBe("#0000FF");
    // cellIs：sqref A1:B3，公式边界 $A$1+2=4；B2=6.1>4 命中（仅 cellIs），A1=2 不命中
    const hitB2 = evaluateConditionalFormatting(s, cfs, dxfs, 1, 1, s.rows[1][1], doc);
    expect(hitB2?.dxf?.fill).toBe("#0000FF");
    const missA1 = evaluateConditionalFormatting(s, cfs, dxfs, 0, 0, s.rows[0][0], doc);
    expect(missA1).toBeUndefined();
  });

  it("数据验证 listRef 经公式求值展开为可选值", () => {
    const doc = parseWorkbook(toArrayBuffer(buildEvalXlsx()), createTestCtx());
    const s = doc.sheets[0];
    const dv = s.dataValidations![0];
    expect(dv.listItems).toBeUndefined();
    expect(dv.listRef).toBe("字典!$A$1:$A$3");
    expect(resolveDvList(doc, s, dv)).toEqual(["网络", "硬件", "软件"]);
  });
});

// ── 阶段 F：图片格式扩展（EMF/WMF/TIFF/SVG）、mc:AlternateContent 与 OLE 预览 ──

const DRAWING_ROOT_OPEN =
  `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"` +
  ` xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"` +
  ` xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"` +
  ` xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"` +
  ` xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">`;

const ANCHOR_FROM =
  `<xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>`;
const ANCHOR_TO =
  `<xdr:to><xdr:col>2</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>4</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>`;

/** 最小 EMF：EMR_HEADER（iType=1）+ 偏移 40 的 " EMF" 签名 + nBytes=88 */
function makeEmfBytes(): Uint8Array {
  const out = new Uint8Array(88);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 1, true); // iType = EMR_HEADER
  dv.setUint32(4, 88, true); // nSize
  out.set([0x20, 0x45, 0x4d, 0x46], 40); // " EMF"
  dv.setUint16(44, 0x0100, true); // nVersion
  dv.setUint32(48, 88, true); // nBytes
  return out;
}

/** 最小可放置 WMF：placeable 魔数 D7 CD C6 9A + 22 字节头 + 标准 WMF 头 */
function makeWmfBytes(): Uint8Array {
  const out = new Uint8Array(22 + 18);
  out.set([0xd7, 0xcd, 0xc6, 0x9a], 0);
  out.set([0x01, 0x00, 0x09, 0x00, 0x00, 0x03], 22); // 内存类型 + 头长 9 + 版本 0x0300
  return out;
}

function picXml(rid: string, descr: string): string {
  return (
    `<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="1" name="pic" descr="${descr}"/><xdr:cNvPicPr/></xdr:nvPicPr>` +
    `<xdr:blipFill><a:blip r:embed="${rid}"/></xdr:blipFill><xdr:spPr/></xdr:pic>`
  );
}

function anchorXml(inner: string): string {
  return `<xdr:twoCellAnchor>${ANCHOR_FROM}${ANCHOR_TO}${inner}<xdr:clientData/></xdr:twoCellAnchor>`;
}

function drawingRelsXml(items: Array<{ id: string; target: string; type?: string }>): string {
  const body = items
    .map(
      it =>
        `<Relationship Id="${it.id}" Type="${it.type ?? "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"}" Target="${it.target}"/>`
    )
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`;
}

/** 构造仅含单个工作表 + 给定 drawing 的最小 xlsx */
function buildDrawingXlsx(drawingInner: string, relsXml: string, media: Record<string, Uint8Array>): Uint8Array {
  const files: Record<string, string | Uint8Array> = {
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
</Types>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="图片" sheetId="1" r:id="rId1"/></sheets>
</workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`,
    "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>
  <drawing r:id="rId1" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/>
</worksheet>`,
    "xl/worksheets/_rels/sheet1.xml.rels": `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>
</Relationships>`,
    "xl/drawings/drawing1.xml": `<?xml version="1.0" encoding="UTF-8"?>${DRAWING_ROOT_OPEN}${drawingInner}</xdr:wsDr>`,
    "xl/drawings/_rels/drawing1.xml.rels": relsXml
  };
  for (const [name, data] of Object.entries(media)) files[name] = data;
  return buildZip(files);
}

describe("xlsx 阶段 F 图片格式、AlternateContent 与 OLE 预览", () => {
  it("drawing 中 EMF/WMF/TIFF/SVG 图片按嗅探 MIME 生成 SheetImage，未知格式跳过且不再兜底 image/png", () => {
    const emf = makeEmfBytes();
    const wmf = makeWmfBytes();
    const tiff = Uint8Array.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0, 0, 0, 0]);
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"></svg>');
    const unknown = Uint8Array.from([0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07]);
    const drawing = [
      anchorXml(picXml("rId1", "emf")),
      anchorXml(picXml("rId2", "wmf")),
      anchorXml(picXml("rId3", "tiff")),
      anchorXml(picXml("rId4", "svg")),
      anchorXml(picXml("rId5", "unknown"))
    ].join("");
    const rels = drawingRelsXml([
      { id: "rId1", target: "../media/image1.emf" },
      { id: "rId2", target: "../media/image2.wmf" },
      { id: "rId3", target: "../media/image3.tiff" },
      { id: "rId4", target: "../media/image4.svg" },
      { id: "rId5", target: "../media/image5.bin" }
    ]);
    const buf = toArrayBuffer(
      buildDrawingXlsx(drawing, rels, {
        "xl/media/image1.emf": emf,
        "xl/media/image2.wmf": wmf,
        "xl/media/image3.tiff": tiff,
        "xl/media/image4.svg": svg,
        "xl/media/image5.bin": unknown
      })
    );
    const doc = parseWorkbook(buf, createTestCtx());
    const images = doc.sheets[0].images ?? [];
    // 未知格式被跳过：共 4 张，无 image/png 兜底
    expect(images.map(i => i.mime)).toEqual(["image/x-emf", "image/x-wmf", "image/tiff", "image/svg+xml"]);
    expect(images.some(i => i.mime === "image/png")).toBe(false);
    const byMime = new Map(images.map(i => [i.mime, i]));
    expect(Array.from(byMime.get("image/x-emf")!.data!)).toEqual(Array.from(emf));
    expect(Array.from(byMime.get("image/x-wmf")!.data!)).toEqual(Array.from(wmf));
    expect(Array.from(byMime.get("image/tiff")!.data!)).toEqual(Array.from(tiff));
    expect(Array.from(byMime.get("image/svg+xml")!.data!)).toEqual(Array.from(svg));
  });

  it("mc:AlternateContent 包裹的 pic 优先取 Choice，Choice 无渲染内容时取 Fallback（锚点内外两种包裹）", () => {
    const pngA = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xaa, 0xbb]);
    const pngB = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xcc, 0xdd]);
    const rels = drawingRelsXml([
      { id: "rIdA", target: "../media/imageA.png" },
      { id: "rIdB", target: "../media/imageB.png" }
    ]);
    const media = { "xl/media/imageA.png": pngA, "xl/media/imageB.png": pngB };

    // ① anchor 内部包裹：Choice / Fallback 各一张，以 Choice 为准且不重复产出
    const inner = anchorXml(
      `<mc:AlternateContent><mc:Choice Requires="xdr14">${picXml("rIdA", "choice")}</mc:Choice>` +
        `<mc:Fallback>${picXml("rIdB", "fallback")}</mc:Fallback></mc:AlternateContent>`
    );
    const s1 = parseWorkbook(toArrayBuffer(buildDrawingXlsx(inner, rels, media)), createTestCtx()).sheets[0];
    expect(s1.images).toHaveLength(1);
    expect(Array.from(s1.images![0].data!)).toEqual(Array.from(pngA));
    expect(s1.images![0].alt).toBe("choice");

    // ② anchor 外层包裹：整个 twoCellAnchor 被 Choice / Fallback 包裹，取 Choice 的锚点与图片
    const outer =
      `<mc:AlternateContent><mc:Choice Requires="xdr14">${anchorXml(picXml("rIdA", "choice"))}</mc:Choice>` +
      `<mc:Fallback>${anchorXml(picXml("rIdB", "fallback"))}</mc:Fallback></mc:AlternateContent>`;
    const s2 = parseWorkbook(toArrayBuffer(buildDrawingXlsx(outer, rels, media)), createTestCtx()).sheets[0];
    expect(s2.images).toHaveLength(1);
    expect(Array.from(s2.images![0].data!)).toEqual(Array.from(pngA));
    expect(s2.images![0].alt).toBe("choice");

    // ③ Choice 内仅有形状（无可渲染内容）→ 取 Fallback 中的 pic
    const fallbackOnly = anchorXml(
      `<mc:AlternateContent><mc:Choice Requires="xdr14">` +
        `<xdr:sp><xdr:nvSpPr><xdr:cNvPr id="9" name="shape"/><xdr:cNvSpPr/></xdr:nvSpPr></xdr:sp>` +
        `</mc:Choice><mc:Fallback>${picXml("rIdB", "fallback")}</mc:Fallback></mc:AlternateContent>`
    );
    const s3 = parseWorkbook(toArrayBuffer(buildDrawingXlsx(fallbackOnly, rels, media)), createTestCtx()).sheets[0];
    expect(s3.images).toHaveLength(1);
    expect(Array.from(s3.images![0].data!)).toEqual(Array.from(pngB));
    expect(s3.images![0].alt).toBe("fallback");
  });

  it("OLE 图形取预览图生成 SheetImage（不当作图表），无预览 blip 时不产出且不报错", () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x12, 0x34]);
    const oleRtype = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject";
    const rels = drawingRelsXml([
      { id: "rId1", target: "../media/preview.png" },
      { id: "rId2", target: "../embeddings/oleObject1.bin", type: oleRtype },
      { id: "rId3", target: "../embeddings/oleObject2.bin", type: oleRtype }
    ]);
    const frameHead =
      `<xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="ole"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>` +
      `<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic>` +
      `<a:graphicData uri="http://schemas.openxmlformats.org/presentationml/2006/ole">`;
    const frameTail = `</a:graphicData></a:graphic><xdr:clientData/></xdr:graphicFrame>`;
    // ① graphicData 为 ole，oleObj 内嵌 p:pic 预览图
    const oleWithPreview =
      frameHead +
      `<p:oleObj spid="_x0000_s1025" name="Worksheet" r:id="rId2"><p:embed/>` +
      `<p:pic><p:nvPicPr><p:cNvPr id="0" name="预览"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>` +
      `<p:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr/></p:pic>` +
      `</p:oleObj>` +
      frameTail;
    // ② graphicData 为 ole，但 oleObj 无预览 blip
    const oleNoPreview =
      frameHead + `<p:oleObj spid="_x0000_s1026" name="Worksheet" r:id="rId3"><p:embed/></p:oleObj>` + frameTail;
    // ③ AlternateContent：Choice 为无预览 OLE，Fallback 为预览 pic → 取 Fallback
    const altOle = anchorXml(
      `<mc:AlternateContent><mc:Choice Requires="xdr14">${oleNoPreview}</mc:Choice>` +
        `<mc:Fallback>${picXml("rId1", "ole-fallback")}</mc:Fallback></mc:AlternateContent>`
    );

    const drawing = anchorXml(oleWithPreview) + anchorXml(oleNoPreview) + altOle;
    const doc = parseWorkbook(
      toArrayBuffer(buildDrawingXlsx(drawing, rels, { "xl/media/preview.png": png })),
      createTestCtx()
    );
    const s = doc.sheets[0];
    // 图表不被产出；仅两张预览图
    expect(s.charts ?? []).toHaveLength(0);
    expect(s.images).toHaveLength(2);
    // ① 预览图坐标为外层 anchor 换算后的几何（A1:C5 → 0,0,128,80）
    expect(s.images![0]).toMatchObject({ x: 0, y: 0, w: 128, h: 80, mime: "image/png", anchor: "twoCell" });
    expect(Array.from(s.images![0].data!)).toEqual(Array.from(png));
    // ③ Fallback 预览图（alt 来自 picXml 的 descr）
    expect(s.images![1].alt).toBe("ole-fallback");
  });
});
