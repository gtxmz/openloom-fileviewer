#!/usr/bin/env node
/**
 * 合成 playground 内置 OOXML 样本（xlsx / 后续 pptx、docx 追加到本脚本），
 * 输出到 playground/public/samples/ 并生成 index.json。
 * 所有样本均为脚本合成，不含任何真实个人文档。
 *
 * 用法：node scripts/gen-samples.mjs
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { gzipSync, strToU8, zipSync } from "fflate";
import { generate as generateMailNoteDb } from "./samples/gen-mail-note-db.mjs";
import { generate as generateDocs } from "./samples/gen-docs.mjs";
import { generate as generateCodeGraph } from "./samples/gen-code-graph.mjs";
import { generate as generateBpmnDicom } from "./samples/gen-bpmn-dicom.mjs";
import { generate as generateXlsb } from "./samples/gen-xlsb.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "playground", "public", "samples");
mkdirSync(outDir, { recursive: true });

const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function zipFiles(files) {
  const input = {};
  for (const [k, v] of Object.entries(files)) input[k] = typeof v === "string" ? strToU8(v) : v;
  return zipSync(input);
}

/* ───────────────────────── xlsx ───────────────────────── */

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

const WORKBOOK = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<workbookPr date1904="0"/>
<sheets>
<sheet name="销售数据" sheetId="1" r:id="rId1"/>
<sheet name="季度报表" sheetId="2" r:id="rId2"/>
<sheet name="大表 3000 行" sheetId="3" r:id="rId3"/>
</sheets>
</workbook>`;

const WORKBOOK_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>
<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="2">
  <numFmt numFmtId="164" formatCode="yyyy-mm-dd"/>
  <numFmt numFmtId="165" formatCode="0.0%"/>
</numFmts>
<fonts count="4">
  <font><sz val="11"/><color rgb="FF1F2329"/><name val="微软雅黑"/></font>
  <font><b/><sz val="16"/><color rgb="FFFFFFFF"/><name val="微软雅黑"/></font>
  <font><b/><sz val="11"/><color rgb="FF1F2329"/><name val="微软雅黑"/></font>
  <font><sz val="11"/><color rgb="FF1F2329"/><name val="微软雅黑"/></font>
</fonts>
<fills count="5">
  <fill><patternFill patternType="none"/></fill>
  <fill><patternFill patternType="gray125"/></fill>
  <fill><patternFill patternType="solid"><fgColor rgb="FF1F4E79"/><bgColor indexed="64"/></patternFill></fill>
  <fill><patternFill patternType="solid"><fgColor rgb="FFDDEBF7"/><bgColor indexed="64"/></patternFill></fill>
  <fill><patternFill patternType="solid"><fgColor rgb="FFF2F2F2"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="3">
  <border><left/><right/><top/><bottom/><diagonal/></border>
  <border>
    <left style="thin"><color rgb="FFBFBFBF"/></left>
    <right style="thin"><color rgb="FFBFBFBF"/></right>
    <top style="thin"><color rgb="FFBFBFBF"/></top>
    <bottom style="thin"><color rgb="FFBFBFBF"/></bottom>
    <diagonal/>
  </border>
  <border>
    <left style="thin"><color rgb="FFBFBFBF"/></left>
    <right style="thin"><color rgb="FFBFBFBF"/></right>
    <top style="double"><color rgb="FF1F4E79"/></top>
    <bottom style="double"><color rgb="FF1F4E79"/></bottom>
    <diagonal/>
  </border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="10">
  <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
  <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">
    <alignment horizontal="center" vertical="center"/>
  </xf>
  <xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">
    <alignment horizontal="center" vertical="center"/>
  </xf>
  <xf numFmtId="0" fontId="3" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1">
    <alignment horizontal="left" vertical="center"/>
  </xf>
  <xf numFmtId="4" fontId="3" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1">
    <alignment horizontal="right" vertical="center"/>
  </xf>
  <xf numFmtId="164" fontId="3" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1">
    <alignment horizontal="center" vertical="center"/>
  </xf>
  <xf numFmtId="165" fontId="3" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1">
    <alignment horizontal="center" vertical="center"/>
  </xf>
  <xf numFmtId="4" fontId="2" fillId="4" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">
    <alignment horizontal="right" vertical="center"/>
  </xf>
  <xf numFmtId="0" fontId="2" fillId="4" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">
    <alignment horizontal="left" vertical="center"/>
  </xf>
  <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1">
    <alignment horizontal="left" vertical="center"/>
  </xf>
</cellXfs>
</styleSheet>`;

const inline = (ref, style, text) =>
  `<c r="${ref}" t="inlineStr"${style ? ` s="${style}"` : ""}><is><t>${esc(text)}</t></is></c>`;
const num = (ref, style, value) => `<c r="${ref}"${style ? ` s="${style}"` : ""}><v>${value}</v></c>`;

const SHEET_SALES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<dimension ref="A1:E11"/>
<sheetViews><sheetView tabSelected="1" workbookViewId="0">
  <pane ySplit="2" topLeftCell="A3" activePane="bottomLeft" state="frozen"/>
</sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="18"/>
<cols>
  <col min="1" max="1" width="20" customWidth="1"/>
  <col min="2" max="4" width="14" customWidth="1"/>
  <col min="5" max="5" width="15" customWidth="1"/>
</cols>
<sheetData>
  <row r="1" ht="30" customHeight="1">${inline("A1", 1, "2026 年季度销售汇总（单位：万元）")}</row>
  <row r="2" ht="22" customHeight="1">
    ${inline("A2", 2, "产品")}${inline("B2", 2, "一季度")}${inline("C2", 2, "二季度")}${inline("D2", 2, "环比增长")}${inline("E2", 2, "上市日期")}
  </row>
  ${[
    ["智能网关 Pro", 1258.5, 1390.2, 0.1047, 46051],
    ["边缘计算盒", 980, 1056.8, 0.0784, 46023],
    ["数据采集卡", 642.3, 610.4, -0.0497, 45992],
    ["工业路由器", 1530, 1782.6, 0.1651, 45961],
    ["协议转换器", 418.9, 495.3, 0.1824, 45931],
    ["云管平台", 720.5, 868.9, 0.206, 45901],
    ["安全网关", 1105.2, 1198.4, 0.0843, 45870]
  ]
    .map((r, i) => {
      const rw = i + 3;
      const hh = i % 2 === 0 ? 20 : 24;
      return `<row r="${rw}" ht="${hh}" customHeight="1">${inline(`A${rw}`, 3, r[0])}${num(`B${rw}`, 4, r[1])}${num(`C${rw}`, 4, r[2])}${num(`D${rw}`, 6, r[3])}${num(`E${rw}`, 5, r[4])}</row>`;
    })
    .join("\n  ")}
  <row r="10" ht="22" customHeight="1">
    ${inline("A10", 8, "合计 / 平均")}${num("B10", 7, 6654.4)}${num("C10", 7, 7402.6)}${num("D10", 6, 0.1124)}${inline("E10", 8, "—")}
  </row>
  <row r="11" ht="20" customHeight="1">
    ${inline("A11", 9, "备注：环比增长 =（二季度 − 一季度）/ 一季度；条件格式按色阶与数据条着色。")}
  </row>
</sheetData>
<mergeCells count="2">
  <mergeCell ref="A1:E1"/>
  <mergeCell ref="A11:E11"/>
</mergeCells>
<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>
</worksheet>`;

const SHEET_QUARTER = (() => {
  const rows = [];
  rows.push(`<row r="1" ht="26" customHeight="1">${inline("A1", 2, "区域")}${inline("B1", 2, "Q1")}${inline("C1", 2, "Q2")}${inline("D1", 2, "Q3")}${inline("E1", 2, "Q4")}</row>`);
  const regions = [
    ["华东", 1820.5, 1950.2, 2105.8, 2280.4],
    ["华南", 1420.3, 1508.6, 1620.1, 1755.9],
    ["华北", 1210.8, 1180.4, 1290.3, 1362.7],
    ["西南", 860.2, 905.5, 980.1, 1042.6],
    ["海外", 520.4, 610.8, 702.3, 815.5]
  ];
  regions.forEach((r, i) => {
    const rw = i + 2;
    rows.push(`<row r="${rw}">${inline(`A${rw}`, 3, r[0])}${num(`B${rw}`, 4, r[1])}${num(`C${rw}`, 4, r[2])}${num(`D${rw}`, 4, r[3])}${num(`E${rw}`, 4, r[4])}</row>`);
  });
  // 图表区域（无图表实体，仅标题），方便观察无图形时的展示
  rows.push(`<row r="8">${inline("A8", 8, "合计")}${num("B8", 7, 5832.2)}${num("C8", 7, 6155.5)}${num("D8", 7, 6698.6)}${num("E8", 7, 7257.1)}</row>`);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetFormatPr defaultRowHeight="18"/>
<cols>
  <col min="1" max="1" width="14" customWidth="1"/>
  <col min="2" max="5" width="13" customWidth="1"/>
</cols>
<sheetData>
  ${rows.join("\n  ")}
</sheetData>
</worksheet>`;
})();

const SHEET_BIG = (() => {
  const rows = [];
  rows.push(`<row r="1">${inline("A1", 2, "序号")}${inline("B1", 2, "产品")}${inline("C1", 2, "数量")}${inline("D1", 2, "单价")}${inline("E1", 2, "金额")}${inline("F1", 2, "日期")}</row>`);
  const N = 3000;
  for (let i = 1; i <= N; i++) {
    const rw = i + 1;
    const qty = 10 + ((i * 37) % 490);
    const price = 12.5 + ((i * 13) % 880) / 4;
    const amount = Math.round(qty * price * 100) / 100;
    const dateSerial = 45292 + (i % 730);
    rows.push(
      `<row r="${rw}">${num(`A${rw}`, 0, i)}${inline(`B${rw}`, 0, `产品-${String(i).padStart(4, "0")}`)}${num(`C${rw}`, 0, qty)}${num(`D${rw}`, 4, price)}${num(`E${rw}`, 4, amount)}${num(`F${rw}`, 5, dateSerial)}</row>`
    );
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="16"/>
<cols>
  <col min="1" max="1" width="8" customWidth="1"/>
  <col min="2" max="2" width="16" customWidth="1"/>
  <col min="3" max="5" width="13" customWidth="1"/>
  <col min="6" max="6" width="14" customWidth="1"/>
</cols>
<sheetData>
  ${rows.join("\n")}
</sheetData>
</worksheet>`;
})();

const xlsx = zipFiles({
  "[Content_Types].xml": CONTENT_TYPES,
  "_rels/.rels": ROOT_RELS,
  "xl/workbook.xml": WORKBOOK,
  "xl/_rels/workbook.xml.rels": WORKBOOK_RELS,
  "xl/styles.xml": STYLES,
  "xl/worksheets/sheet1.xml": SHEET_SALES,
  "xl/worksheets/sheet2.xml": SHEET_QUARTER,
  "xl/worksheets/sheet3.xml": SHEET_BIG
});
writeFileSync(join(outDir, "sheet-sample.xlsx"), xlsx);

/* ── 阶段 A 特性样本（xlsx）：渐变 / 图案 / 旋转 / 条件格式 / 数据验证 / 批注 / 图片 ── */

const RICH_PNG = makePng(120, 80, (x, y, w, h) => {
  const t = x / w;
  const band = Math.floor(y / 10) % 2 === 0 ? 1 : 0.86;
  if (Math.hypot(x - w * 0.72, y - h * 0.35) < 15) return [255, 235, 160];
  return [(40 + t * 140) * band, (110 + t * 80) * band, (200 - t * 60) * band];
});

const RICH_XLSX_STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="2">
    <numFmt numFmtId="164" formatCode="0.00"/>
    <numFmt numFmtId="165" formatCode="0.0%"/>
  </numFmts>
  <fonts count="3">
    <font><sz val="11"/><color rgb="FF1F2329"/><name val="微软雅黑"/></font>
    <font><b/><sz val="12"/><color rgb="FFFFFFFF"/><name val="微软雅黑"/></font>
    <font><b/><sz val="11"/><color rgb="FF1F2329"/><name val="微软雅黑"/></font>
  </fonts>
  <fills count="8">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF1F4E79"/><bgColor indexed="64"/></patternFill></fill>
    <fill>
      <gradientFill degree="90">
        <stop position="0"><color rgb="FF4472C4"/></stop>
        <stop position="1"><color rgb="FF9DC3E6"/></stop>
      </gradientFill>
    </fill>
    <fill>
      <gradientFill type="path">
        <stop position="0"><color rgb="FFFFF2CC"/></stop>
        <stop position="1"><color rgb="FFFFC000"/></stop>
      </gradientFill>
    </fill>
    <fill><patternFill patternType="darkGrid"><fgColor rgb="FFFFC000"/><bgColor rgb="FFFFF2CC"/></patternFill></fill>
    <fill><patternFill patternType="lightTrellis"><fgColor rgb="FF70AD47"/><bgColor rgb="FFE2EFDA"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFDDEBF7"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFBFBFBF"/></left>
      <right style="thin"><color rgb="FFBFBFBF"/></right>
      <top style="thin"><color rgb="FFBFBFBF"/></top>
      <bottom style="thin"><color rgb="FFBFBFBF"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellXfs count="8">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="1" fillId="3" borderId="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="2" fillId="7" borderId="1"><alignment horizontal="center" vertical="center" textRotation="45"/></xf>
    <xf numFmtId="0" fontId="2" fillId="5" borderId="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="2" fillId="4" borderId="1"><alignment horizontal="center" vertical="center"/></xf>
  </cellXfs>
  <dxfs count="2">
    <dxf><font><b/><color rgb="FFFFFFFF"/></font><fill><patternFill patternType="solid"><fgColor rgb="FFC00000"/></patternFill></fill></dxf>
    <dxf><font><color rgb="FF9C0006"/></font><fill><patternFill patternType="solid"><fgColor rgb="FFFFC7CE"/></patternFill></fill></dxf>
  </dxfs>
</styleSheet>`;

const RICH_XLSX_SHEET = (() => {
  const rows = [
    ["智能网关 Pro", 120, 168, 0.4005, "优秀", "通过", "高于阈值自动标红"],
    ["边缘计算盒", 85, 96, 0.1294, "良好", "通过", ""],
    ["数据采集卡", 42, 38, -0.0952, "待改进", "复核", "负增长触发浅红提示"],
    ["工业路由器", 150, 210, 0.4, "优秀", "通过", ""],
    ["协议转换器", 60, 72, 0.2, "良好", "通过", ""],
    ["云管平台", 95, 118, 0.2421, "良好", "通过", "增长 24.2%"]
  ];
  const body = rows
    .map((r, i) => {
      const rw = i + 3;
      return (
        `<row r="${rw}" ht="22" customHeight="1">` +
        inline(`A${rw}`, 0, r[0]) +
        num(`B${rw}`, 5, r[1]) +
        num(`C${rw}`, 5, r[2]) +
        num(`D${rw}`, 6, r[3]) +
        inline(`E${rw}`, 0, r[4]) +
        inline(`F${rw}`, 0, r[5]) +
        inline(`G${rw}`, 0, r[6]) +
        num(`H${rw}`, 5, r[1]) +
        `</row>`
      );
    })
    .join("\n    ");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheetViews>
    <sheetView tabSelected="1" workbookViewId="0">
      <pane xSplit="1" ySplit="2" topLeftCell="B3" activePane="bottomRight" state="frozen"/>
    </sheetView>
  </sheetViews>
  <sheetFormatPr defaultRowHeight="18" defaultColWidth="12"/>
  <cols>
    <col min="1" max="1" width="18" customWidth="1"/>
    <col min="2" max="8" width="16" customWidth="1"/>
  </cols>
  <sheetData>
    <row r="1" ht="34" customHeight="1">
      ${inline("A1", 2, "阶段 A 特性总览：渐变 / 图案 / 旋转 / 条件格式 / 数据验证 / 批注 / 图片")}
    </row>
    <row r="2" ht="24" customHeight="1">
      ${inline("A2", 1, "项目")}${inline("B2", 1, "一季度")}${inline("C2", 1, "二季度")}${inline("D2", 1, "增长率")}${inline("E2", 1, "评级")}${inline("F2", 1, "状态")}${inline("G2", 1, "备注")}${inline("H2", 1, "图标集")}
    </row>
    ${body}
    <row r="11" ht="64" customHeight="1">
      ${inline("A11", 3, "旋转 45°")}
      ${inline("B11", 4, "深网格图案")}
      ${inline("C11", 7, "径向渐变")}
      ${inline("D11", 0, "← 旋转 / 图案 / 径向渐变")}
    </row>
    <row r="23">
      ${inline("A23", 0, "批注位于 A1 与 D3；数据验证下拉位于 F3:F8；内嵌图片锚定于 B13:G23；柱形图锚定于 I2:P18。")}
    </row>
  </sheetData>
  <mergeCells count="2">
    <mergeCell ref="A1:G1"/>
    <mergeCell ref="A23:G23"/>
  </mergeCells>
  <conditionalFormatting sqref="B3:C8">
    <cfRule type="colorScale" priority="1">
      <colorScale>
        <cfvo type="min"/><cfvo type="max"/>
        <color rgb="FFF8696B"/><color rgb="FF63BE7B"/>
      </colorScale>
    </cfRule>
  </conditionalFormatting>
  <conditionalFormatting sqref="D3:D8">
    <cfRule type="cellIs" dxfId="0" priority="2" operator="greaterThan">
      <formula>0.2</formula>
    </cfRule>
    <cfRule type="cellIs" dxfId="1" priority="3" operator="lessThan">
      <formula>0</formula>
    </cfRule>
    <cfRule type="dataBar" priority="4">
      <dataBar>
        <cfvo type="min"/><cfvo type="max"/>
        <color rgb="FF638EC6"/>
      </dataBar>
    </cfRule>
  </conditionalFormatting>
  <conditionalFormatting sqref="H3:H8">
    <cfRule type="iconSet" priority="5">
      <iconSet iconSet="4Rating">
        <cfvo type="percent" val="0"/><cfvo type="percent" val="25"/><cfvo type="percent" val="50"/><cfvo type="percent" val="75"/>
      </iconSet>
    </cfRule>
  </conditionalFormatting>
  <dataValidations count="1">
    <dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="1" promptTitle="状态" prompt="请选择状态" errorTitle="输入无效" error="请从下拉列表中选择" sqref="F3:F8">
      <formula1>"通过,复核,作废"</formula1>
    </dataValidation>
  </dataValidations>
  <drawing r:id="rId1"/>
  <legacyDrawing r:id="rId2"/>
</worksheet>`;
})();

/* ── 阶段 F 通用样本媒体字节（EMF / WMF / SVG / TIFF）：函数声明已提升，可在文件前部安全求值 ── */
const EMF_IMAGE = makeEmf({ width: 96, height: 48, text: "EMF" });
const WMF_IMAGE = makeWmf({ width: 96, height: 48, text: "WMF" });
const SVG_IMAGE = makeSvg("SVG");
const TIFF_IMAGE = makeTiff();
const PICT_IMAGE = makePict({ width: 120, height: 60, text: "PICT" });

const richXlsx = zipFiles({
  "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Default Extension="emf" ContentType="image/x-emf"/>
  <Default Extension="tiff" ContentType="image/tiff"/>
  <Default Extension="svg" ContentType="image/svg+xml"/>
  <Default Extension="pict" ContentType="image/x-pict"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>
  <Override PartName="/xl/charts/chart1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>
  <Override PartName="/xl/comments1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml"/>
</Types>`,
  "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
  "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <workbookPr date1904="0"/>
  <sheets><sheet name="特性总览" sheetId="1" r:id="rId1"/></sheets>
</workbook>`,
  "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
  "xl/styles.xml": RICH_XLSX_STYLES,
  "xl/worksheets/sheet1.xml": RICH_XLSX_SHEET,
  "xl/worksheets/_rels/sheet1.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="../comments1.xml"/>
</Relationships>`,
  "xl/drawings/drawing1.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">
  <xdr:twoCellAnchor>
    <xdr:from><xdr:col>1</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>12</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
    <xdr:to><xdr:col>6</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>23</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
    <xdr:pic>
      <xdr:nvPicPr><xdr:cNvPr id="1" name="图片 1" descr="渐变徽标图片"/><xdr:cNvPicPr/></xdr:nvPicPr>
      <xdr:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>
      <xdr:spPr/>
    </xdr:pic>
    <xdr:clientData/>
  </xdr:twoCellAnchor>
  <xdr:twoCellAnchor>
    <xdr:from><xdr:col>8</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
    <xdr:to><xdr:col>15</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>18</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
    <xdr:graphicFrame macro="">
      <xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="季度对比柱形图"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>
      <xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>
      <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">
        <c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId2"/>
      </a:graphicData></a:graphic>
      <xdr:clientData/>
    </xdr:graphicFrame>
  </xdr:twoCellAnchor>
  <!-- 阶段 F：EMF / TIFF / SVG 图片锚点（位于既有图片与图表下方，互不重叠） -->
  <xdr:twoCellAnchor>
    <xdr:from><xdr:col>1</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>28</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
    <xdr:to><xdr:col>6</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>38</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
    <xdr:pic>
      <xdr:nvPicPr><xdr:cNvPr id="3" name="图片 2" descr="EMF 矢量图"/><xdr:cNvPicPr/></xdr:nvPicPr>
      <xdr:blipFill><a:blip r:embed="rId3"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>
      <xdr:spPr/>
    </xdr:pic>
    <xdr:clientData/>
  </xdr:twoCellAnchor>
  <xdr:twoCellAnchor>
    <xdr:from><xdr:col>7</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>28</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
    <xdr:to><xdr:col>11</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>38</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
    <xdr:pic>
      <xdr:nvPicPr><xdr:cNvPr id="4" name="图片 3" descr="无压缩 RGB TIFF"/><xdr:cNvPicPr/></xdr:nvPicPr>
      <xdr:blipFill><a:blip r:embed="rId4"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>
      <xdr:spPr/>
    </xdr:pic>
    <xdr:clientData/>
  </xdr:twoCellAnchor>
  <xdr:twoCellAnchor>
    <xdr:from><xdr:col>12</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>28</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
    <xdr:to><xdr:col>16</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>38</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
    <xdr:pic>
      <xdr:nvPicPr><xdr:cNvPr id="5" name="图片 4" descr="SVG 矢量图"/><xdr:cNvPicPr/></xdr:nvPicPr>
      <xdr:blipFill><a:blip r:embed="rId5"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>
      <xdr:spPr/>
    </xdr:pic>
    <xdr:clientData/>
  </xdr:twoCellAnchor>
  <!-- 阶段 F：MCE 兼容块——支持 a14 的阅读器取 EMF，其余取 PNG 回退 -->
  <xdr:twoCellAnchor>
    <xdr:from><xdr:col>1</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>40</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
    <xdr:to><xdr:col>9</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>52</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
    <mc:AlternateContent xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main">
      <mc:Choice Requires="a14">
        <xdr:pic>
          <xdr:nvPicPr><xdr:cNvPr id="6" name="兼容块 EMF" descr="AlternateContent EMF 分支"/><xdr:cNvPicPr/></xdr:nvPicPr>
          <xdr:blipFill><a:blip r:embed="rId3"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>
          <xdr:spPr/>
        </xdr:pic>
      </mc:Choice>
      <mc:Fallback>
        <xdr:pic>
          <xdr:nvPicPr><xdr:cNvPr id="7" name="兼容块 PNG" descr="AlternateContent PNG 回退"/><xdr:cNvPicPr/></xdr:nvPicPr>
          <xdr:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>
          <xdr:spPr/>
        </xdr:pic>
      </mc:Fallback>
    </mc:AlternateContent>
    <xdr:clientData/>
  </xdr:twoCellAnchor>
  <!-- 阶段 G：PICT 矢量图锚点（位于既有内容下方，互不重叠） -->
  <xdr:twoCellAnchor>
    <xdr:from><xdr:col>1</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>54</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
    <xdr:to><xdr:col>6</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>66</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
    <xdr:pic>
      <xdr:nvPicPr><xdr:cNvPr id="8" name="图片 5" descr="PICT 矢量图"/><xdr:cNvPicPr/></xdr:nvPicPr>
      <xdr:blipFill><a:blip r:embed="rId6"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>
      <xdr:spPr/>
    </xdr:pic>
    <xdr:clientData/>
  </xdr:twoCellAnchor>
</xdr:wsDr>`,
  "xl/drawings/_rels/drawing1.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image2.emf"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image3.tiff"/>
  <Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image4.svg"/>
  <Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image5.pict"/>
</Relationships>`,
  "xl/charts/chart1.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <c:chart>
    <c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>一季度与二季度对比（3D 柱形图）</a:t></a:r></a:p></c:rich></c:tx></c:title>
    <c:view3D><c:rotX val="15"/><c:rotY val="25"/><c:rAngAx val="1"/><c:perspective val="30"/></c:view3D>
    <c:plotArea>
      <c:bar3DChart>
        <c:barDir val="col"/><c:grouping val="clustered"/><c:gapWidth val="150"/><c:gapDepth val="150"/>
        <c:ser>
          <c:tx><c:strRef><c:f>特性总览!$B$2</c:f></c:strRef></c:tx>
          <c:spPr><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></c:spPr>
          <c:cat><c:strRef><c:f>特性总览!$A$3:$A$8</c:f></c:strRef></c:cat>
          <c:val><c:numRef><c:f>特性总览!$B$3:$B$8</c:f></c:numRef></c:val>
        </c:ser>
        <c:ser>
          <c:tx><c:strRef><c:f>特性总览!$C$2</c:f></c:strRef></c:tx>
          <c:spPr><a:solidFill><a:schemeClr val="accent2"/></a:solidFill></c:spPr>
          <c:cat><c:strRef><c:f>特性总览!$A$3:$A$8</c:f></c:strRef></c:cat>
          <c:val><c:numRef><c:f>特性总览!$C$3:$C$8</c:f></c:numRef></c:val>
        </c:ser>
      </c:bar3DChart>
      <c:catAx><c:axPos val="b"/></c:catAx>
      <c:valAx><c:axPos val="l"/></c:valAx>
    </c:plotArea>
    <c:legend><c:legendPos val="b"/></c:legend>
  </c:chart>
</c:chartSpace>`,
  "xl/media/image1.png": RICH_PNG,
  "xl/media/image2.emf": EMF_IMAGE,
  "xl/media/image3.tiff": TIFF_IMAGE,
  "xl/media/image4.svg": SVG_IMAGE,
  "xl/media/image5.pict": PICT_IMAGE,
  "xl/comments1.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <authors><author>产品组</author><author>财务</author></authors>
  <commentList>
    <comment ref="A1" authorId="0"><text><r><t>阶段 A 特性总览：渐变填充标题、图案填充与 45° 旋转文本见第 11 行。</t></r></text></comment>
    <comment ref="D3" authorId="1"><text><r><t>增长率高于 20% 自动标红（差分样式），低于 0 浅红提示，并叠加数据条。</t></r></text></comment>
  </commentList>
</comments>`
});
writeFileSync(join(outDir, "sheet-rich.xlsx"), richXlsx);

/* ── 阶段 E 特性样本（xlsx）：公式求值 / 定义名称 / 共享公式 / 公式型条件格式 / 引用型数据验证 ── */

const FORMULA_XLSX_STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="2">
  <numFmt numFmtId="164" formatCode="yyyy-mm-dd"/>
  <numFmt numFmtId="165" formatCode="#,##0.00"/>
</numFmts>
<fonts count="3">
  <font><sz val="11"/><name val="Calibri"/></font>
  <font><b/><sz val="11"/><name val="Calibri"/></font>
  <font><b/><sz val="11"/><color rgb="FF9C0006"/><name val="Calibri"/></font>
</fonts>
<fills count="4">
  <fill><patternFill patternType="none"/></fill>
  <fill><patternFill patternType="gray125"/></fill>
  <fill><patternFill patternType="solid"><fgColor rgb="FF1F4E79"/><bgColor indexed="64"/></patternFill></fill>
  <fill><patternFill patternType="solid"><fgColor rgb="FFFFC7CE"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="2">
  <border><left/><right/><top/><bottom/><diagonal/></border>
  <border>
    <left style="thin"><color rgb="FFBFBFBF"/></left>
    <right style="thin"><color rgb="FFBFBFBF"/></right>
    <top style="thin"><color rgb="FFBFBFBF"/></top>
    <bottom style="thin"><color rgb="FFBFBFBF"/></bottom>
    <diagonal/>
  </border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="7">
  <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
  <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">
    <alignment horizontal="center" vertical="center"/>
  </xf>
  <xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1">
    <alignment horizontal="center" vertical="center"/>
  </xf>
  <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>
  <xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"><alignment horizontal="right"/></xf>
  <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"><alignment horizontal="center"/></xf>
  <xf numFmtId="165" fontId="1" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"><alignment horizontal="right"/></xf>
</cellXfs>
<dxfs count="2">
  <dxf><font><b/><color rgb="FF9C0006"/></font><fill><patternFill><bgColor rgb="FFFFC7CE"/></patternFill></fill></dxf>
  <dxf><fill><patternFill><bgColor rgb="FFDDEBF7"/></patternFill></fill></dxf>
</dxfs>
</styleSheet>`;

const fxCell = (ref, style, f, cache) =>
  cache !== undefined
    ? `<c r="${ref}"${style ? ` s="${style}"` : ""}><f>${esc(f)}</f><v>${cache}</v></c>`
    : `<c r="${ref}"${style ? ` s="${style}"` : ""}><f>${esc(f)}</f></c>`;

const FORMULA_XLSX_SHEET1 = (() => {
  const items = [
    ["网关 A", 12, 99.5, "网络", 46023],
    ["网关 B", 8, 149, "硬件", 46054],
    ["采集卡", 20, 35.2, "硬件", 46082],
    ["路由器", 5, 420, "网络", 45961],
    ["转换器", 15, 68, "配件", 45931],
    ["云平台", 3, 1280, "软件", 45901]
  ];
  const body = items
    .map((it, i) => {
      const rw = i + 3;
      const shared =
        i === 0
          ? `<f t="shared" ref="G3:G8" si="0">B${rw}*10</f>`
          : `<f t="shared" si="0"/>`;
      return (
        `<row r="${rw}">` +
        inline(`A${rw}`, 3, it[0]) +
        num(`B${rw}`, 3, it[1]) +
        num(`C${rw}`, 4, it[2]) +
        fxCell(`D${rw}`, 4, `B${rw}*C${rw}`) +
        inline(`E${rw}`, 3, it[3]) +
        num(`F${rw}`, 5, it[4]) +
        `<c r="G${rw}" s="3">${shared}</c>` +
        `</row>`
      );
    })
    .join("\n    ");
  const dict = ["网络", "硬件", "配件", "软件"];
  const dictRows = dict.map((v, i) => `<row r="${i + 3}">${inline(`I${i + 3}`, 3, v)}</row>`).join("\n    ");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews><sheetView tabSelected="1" workbookViewId="0"><pane ySplit="2" topLeftCell="A3" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
  <sheetFormatPr defaultRowHeight="18"/>
  <cols>
    <col min="1" max="1" width="20" customWidth="1"/>
    <col min="2" max="4" width="14" customWidth="1"/>
    <col min="5" max="7" width="12" customWidth="1"/>
    <col min="9" max="9" width="10" customWidth="1"/>
  </cols>
  <sheetData>
    <row r="1" ht="30" customHeight="1">${inline("A1", 1, "公式求值示例（xlsx）：算术 / 统计 / 查找 / 文本 / 日期 / 共享公式 / 定义名称")}</row>
    <row r="2" ht="22" customHeight="1">
      ${inline("A2", 2, "产品")}${inline("B2", 2, "数量")}${inline("C2", 2, "单价")}${inline("D2", 2, "金额（公式）")}${inline("E2", 2, "类别")}${inline("F2", 2, "日期")}${inline("G2", 2, "数量×10（共享）")}${inline("I2", 2, "类别字典")}
    </row>
    ${body}
    <row r="10">${inline("A10", 2, "合计")}${fxCell("D10", 6, "SUM(D3:D8)")}${fxCell("E10", 3, 'COUNTIF(E3:E8,"网络")')}${fxCell("G10", 3, "SUM(G3:G8)")}</row>
    <row r="11">${inline("A11", 2, "平均")}${fxCell("D11", 4, "AVERAGE(D3:D8)")}${fxCell("E11", 4, 'SUMIF(E3:E8,"硬件",D3:D8)')}</row>
    <row r="12">${inline("A12", 2, "最大")}${fxCell("D12", 4, "MAX(D3:D8)")}${fxCell("E12", 3, 'TEXT(D12,"0.00")')}</row>
    <row r="14">${inline("A14", 3, "VLOOKUP：采集卡金额")}${fxCell("B14", 4, 'VLOOKUP("采集卡",A3:D8,4,FALSE)')}</row>
    <row r="15">${inline("A15", 3, "IF：合计 > 8000")}${fxCell("B15", 3, 'IF(D10>8000,"达标","未达标")')}</row>
    <row r="16">${inline("A16", 3, "INDEX+MATCH：最大额产品")}${fxCell("B16", 3, "INDEX(A3:A8,MATCH(MAX(D3:D8),D3:D8,0))")}</row>
    <row r="17">${inline("A17", 3, "定义名称 TaxRate：合计 × 税率")}${fxCell("B17", 4, "D10*TaxRate")}</row>
    <row r="18">${inline("A18", 3, "未覆盖函数：缓存值兜底")}${fxCell("B18", 3, "FOOBAR(1)", 7)}</row>
    <row r="19">${inline("A19", 3, "条件格式 D3:D8：公式规则 $D3>1500（红底粗体）与 cellIs 公式边界 $D$10/10（浅蓝底）；数据验证 E3:E8 引用 $I$3:$I$6")}</row>
    <row r="20">${inline("A20", 3, "共享公式主格 G3：B3*10，ref=G3:G8；定义名称 TaxRate=0.13 位于 workbook.xml definedNames")}</row>
    ${dictRows}
  </sheetData>
  <mergeCells count="3">
    <mergeCell ref="A1:I1"/>
    <mergeCell ref="A19:I19"/>
    <mergeCell ref="A20:I20"/>
  </mergeCells>
  <conditionalFormatting sqref="D3:D8">
    <cfRule type="expression" dxfId="0" priority="1">
      <formula>$D3&gt;1500</formula>
    </cfRule>
  </conditionalFormatting>
  <conditionalFormatting sqref="D3:D8">
    <cfRule type="cellIs" dxfId="1" priority="2" operator="lessThan">
      <formula>$D$10/10</formula>
    </cfRule>
  </conditionalFormatting>
  <dataValidations count="1">
    <dataValidation type="list" allowBlank="1" showInputMessage="1" sqref="E3:E8">
      <formula1>$I$3:$I$6</formula1>
    </dataValidation>
  </dataValidations>
</worksheet>`;
})();

const FORMULA_XLSX_SHEET2 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetFormatPr defaultRowHeight="18"/>
  <cols>
    <col min="1" max="1" width="32" customWidth="1"/>
    <col min="2" max="2" width="18" customWidth="1"/>
  </cols>
  <sheetData>
    <row r="1" ht="28" customHeight="1">${inline("A1", 1, "跨表引用与定义名称")}</row>
    <row r="2" ht="22" customHeight="1">${inline("A2", 2, "表达式")}${inline("B2", 2, "结果")}</row>
    <row r="3">${inline("A3", 3, "=公式示例!D10（跨表引用）")}${fxCell("B3", 4, "公式示例!D10")}</row>
    <row r="4">${inline("A4", 3, "=SUM(公式示例!D3:D8)")}${fxCell("B4", 4, "SUM(公式示例!D3:D8)")}</row>
    <row r="5">${inline("A5", 3, "=公式示例!D10*TaxRate（定义名称）")}${fxCell("B5", 4, "公式示例!D10*TaxRate")}</row>
    <row r="6">${inline("A6", 3, '=IF(公式示例!D10&gt;20000,"大单","小单")')}${fxCell("B6", 3, 'IF(公式示例!D10>20000,"大单","小单")')}</row>
    <row r="7">${inline("A7", 3, "=ROUND(公式示例!D10/7,2)")}${fxCell("B7", 4, "ROUND(公式示例!D10/7,2)")}</row>
    <row r="8">${inline("A8", 3, '=LEFT(公式示例!A3,2)&amp;"-"&amp;RIGHT(公式示例!A3,1)')}${fxCell("B8", 3, 'LEFT(公式示例!A3,2)&"-"&RIGHT(公式示例!A3,1)')}</row>
    <row r="9">${inline("A9", 3, "=DATE(2026,12,19)")}${fxCell("B9", 5, "DATE(2026,12,19)")}</row>
    <row r="10">${inline("A10", 3, "=YEAR(DATE(2026,12,19))")}${fxCell("B10", 3, "YEAR(DATE(2026,12,19))")}</row>
  </sheetData>
</worksheet>`;

const formulaXlsx = zipFiles({
  "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`,
  "_rels/.rels": ROOT_RELS,
  "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <workbookPr date1904="0"/>
  <sheets>
    <sheet name="公式示例" sheetId="1" r:id="rId1"/>
    <sheet name="汇总" sheetId="2" r:id="rId2"/>
  </sheets>
  <definedNames>
    <definedName name="TaxRate">0.13</definedName>
  </definedNames>
</workbook>`,
  "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
  "xl/styles.xml": FORMULA_XLSX_STYLES,
  "xl/worksheets/sheet1.xml": FORMULA_XLSX_SHEET1,
  "xl/worksheets/sheet2.xml": FORMULA_XLSX_SHEET2
});
writeFileSync(join(outDir, "sheet-formula.xlsx"), formulaXlsx);

/* ───────────────────────── pptx ───────────────────────── */

const E = px => Math.round(px * 9525);

/** 纯 JS 生成 32 位 RGBA PNG（用于幻灯片内嵌图片样本） */
function makePng(w, h, pixel) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < w; x++) {
      const [r, g, b, a = 255] = pixel(x, y, w, h);
      const o = row + 1 + x * 4;
      raw[o] = Math.max(0, Math.min(255, Math.round(r)));
      raw[o + 1] = Math.max(0, Math.min(255, Math.round(g)));
      raw[o + 2] = Math.max(0, Math.min(255, Math.round(b)));
      raw[o + 3] = a;
    }
  }
  const crcTable = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c;
  }
  const crc32 = buf => {
    let c = -1;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0))
  ]);
}

/** 0xRRGGBB → COLORREF（u32 小端内存布局为 R、G、B、0，即 0x00BBGGRR） */
function colorRef(hex) {
  return (((hex & 0xff) << 16) | (hex & 0xff00) | ((hex >>> 16) & 0xff)) >>> 0;
}

/** 生成最小但合规的 EMF（MS-EMF 记录流）：矩形 + 椭圆 + 文本，rclBounds 为像素、rclFrame 为 0.01mm */
function makeEmf(opts = {}) {
  const width = opts.width ?? 96;
  const height = opts.height ?? 48;
  const text = opts.text ?? "EMF";
  const bg = opts.bg ?? 0xffffff;
  const textColor = opts.textColor ?? 0x0f172a;
  const u32 = v => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
  const f32 = v => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setFloat32(0, v, true);
    return Array.from(b);
  };
  const rectl = (l, t, r, b) => [...u32(l), ...u32(t), ...u32(r), ...u32(b)];
  /** 单条 EMF 记录：8 字节头（iType u32 + nSize u32，nSize 含记录头）+ 参数 */
  const rec = (type, body) => {
    const bytes = Uint8Array.from(body);
    const out = new Uint8Array(8 + bytes.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, type, true);
    dv.setUint32(4, out.length, true);
    out.set(bytes, 8);
    return out;
  };
  const records = [];
  // EMR_SETBKCOLOR(25) / EMR_SETTEXTCOLOR(24)：8 字节头 + COLORREF
  records.push(rec(25, u32(colorRef(bg))));
  records.push(rec(24, u32(colorRef(textColor))));
  // EMR_RECTANGLE(43) / EMR_ELLIPSE(42)：8 字节头 + RECTL
  records.push(rec(43, rectl(4, 4, Math.max(6, width - 4), Math.max(6, height - 4))));
  records.push(rec(42, rectl(Math.round(width * 0.55), 6, Math.max(8, width - 8), Math.max(8, height - 6))));
  // EMR_EXTTEXTOUTW(84)：头 8 + Bounds 16 + iGraphicsMode 4 + exScale 4 + eyScale 4
  //   + EMRTEXT(ptlReference 8、nChars 4、offString 4、fOptions 4、rcl 16、offDx 4) + 字符串（4 字节对齐）+ dx 数组
  {
    const chars = Array.from(text);
    const strBytes = new Uint8Array(chars.length * 2);
    for (let i = 0; i < chars.length; i++) {
      const c = chars[i].charCodeAt(0);
      strBytes[i * 2] = c & 0xff;
      strBytes[i * 2 + 1] = (c >>> 8) & 0xff;
    }
    const y = Math.round(height / 2) - 8;
    const strOff = 76; // 记录起点到字符串的字节偏移（8 + 16 + 12 + 40）
    const strPad = (4 - ((strOff + strBytes.length) % 4)) % 4;
    const dxOff = strOff + strBytes.length + strPad;
    const total = dxOff + chars.length * 4;
    const body = new Uint8Array(total - 8);
    const dv = new DataView(body.buffer);
    let o = 0;
    const put32 = v => {
      dv.setUint32(o, v >>> 0, true);
      o += 4;
    };
    put32(12); put32(y - 4); put32(12 + chars.length * 8); put32(y + 16); // Bounds
    put32(1); // iGraphicsMode = GM_COMPATIBLE
    body.set(Uint8Array.from(f32(1)), o); o += 4; // exScale
    body.set(Uint8Array.from(f32(1)), o); o += 4; // eyScale
    put32(12); put32(y); // ptlReference
    put32(chars.length); // nChars
    put32(strOff); // offString
    put32(0); // fOptions
    put32(12); put32(y - 4); put32(12 + chars.length * 8); put32(y + 16); // rcl
    put32(dxOff); // offDx
    body.set(strBytes, strOff - 8);
    for (let i = 0; i < chars.length; i++) dv.setUint32(dxOff - 8 + i * 4, 8, true); // 每字符步进 8px
    records.push(rec(84, Array.from(body)));
  }
  // EMR_EOF(14)：8 字节头 + nPalEntries 4 + offPalEntries 4 + nSizeLast 4 = 20 字节
  records.push(rec(14, [...u32(0), ...u32(0), ...u32(20)]));
  const totalBytes = 88 + records.reduce((a, r) => a + r.length, 0);
  const header = new Uint8Array(88);
  const hv = new DataView(header.buffer);
  hv.setUint32(0, 1, true); // iType = EMR_HEADER
  hv.setUint32(4, 88, true); // nSize
  // rclBounds（参考设备像素）
  hv.setInt32(8, 0, true); hv.setInt32(12, 0, true); hv.setInt32(16, width, true); hv.setInt32(20, height, true);
  // rclFrame（0.01 mm）
  hv.setInt32(24, 0, true); hv.setInt32(28, 0, true);
  hv.setInt32(32, Math.round((width / 96) * 2540), true);
  hv.setInt32(36, Math.round((height / 96) * 2540), true);
  hv.setUint32(40, 0x464d4520, true); // dSignature：小端字节 20 45 4D 46 → " EMF"
  hv.setUint32(44, 0x00010000, true); // nVersion
  hv.setUint32(48, totalBytes, true); // nBytes
  hv.setUint32(52, records.length + 1, true); // nRecords（含头记录与 EOF）
  hv.setUint16(56, 0, true); // nHandles：未创建对象
  hv.setUint16(58, 0, true); // sReserved
  hv.setUint32(60, 0, true); // nDescription
  hv.setUint32(64, 0, true); // offDescription
  hv.setUint32(68, 0, true); // nPalEntries
  hv.setInt32(72, 1024, true); hv.setInt32(76, 768, true); // szlDevice（参考设备像素）
  hv.setInt32(80, 271, true); hv.setInt32(84, 203, true); // szlMillimeters（1024×768 px ≈ 271×203 mm）
  const out = new Uint8Array(totalBytes);
  out.set(header, 0);
  let off = 88;
  for (const r of records) {
    out.set(r, off);
    off += r.length;
  }
  return out;
}

/**
 * 生成最小合规的 Placeable WMF：记录坐标与 placeable bbox 同单位（twips，1px = 15 twips），
 * inch=1440 → 逻辑尺寸 96dpi 像素与 opts.width/height 一致
 */
function makeWmf(opts = {}) {
  const width = opts.width ?? 96;
  const height = opts.height ?? 48;
  const text = opts.text ?? "WMF";
  const bg = opts.bg ?? 0xffffff;
  const fg = opts.fg ?? 0x1a6dff;
  const textColor = opts.textColor ?? 0x0f172a;
  const PX = 15; // 96dpi 下 1px = 15 twips
  const i16a = v => [v & 0xff, (v >>> 8) & 0xff];
  const u32a = v => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
  /** 单条 WMF 记录：DWORD size（WORD 数，含 size 自身）+ WORD function + 偶数个 WORD 的参数 */
  const rec = (fn, params = []) => {
    const words = 3 + params.length / 2; // size 字段 2 WORD + function 1 WORD + 参数
    const out = new Uint8Array(words * 2);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, words, true);
    dv.setUint16(4, fn, true);
    out.set(Uint8Array.from(params), 6);
    return out;
  };
  // LOGPEN：lopnStyle u16（PS_SOLID=0）、lopnWidth POINT(x=宽,y=0)、lopnColor COLORREF（宽 2px = 30 twips）
  const logpen = [...i16a(0), ...i16a(2 * PX), ...i16a(0), ...u32a(colorRef(fg))];
  // LOGFONT：高度 -16px（-240 twips）、粗细 600、其余 0、面名 "Arial"（补齐到偶数 WORD）
  const face = [0x41, 0x72, 0x69, 0x61, 0x6c, 0];
  const logfont = [
    ...i16a(-16 * PX), ...i16a(0), ...i16a(0), ...i16a(0), ...i16a(600),
    0, 0, 0, 0, 0, 0, 0, 0, // italic/underline/strike/charset/outPrecision/clipPrecision/quality/pitch
    ...face
  ];
  const records = [];
  // 两个相同画笔对象（对象表索引 0、1）与字体（索引 2），随后选中索引 1、2（兼容 0 起始与 1 起始的解析实现）
  records.push(rec(0x02fa, logpen)); // META_CREATEPENINDIRECT(0x02FA)
  records.push(rec(0x02fa, logpen));
  records.push(rec(0x02fb, logfont)); // META_CREATEFONTINDIRECT(0x02FB)
  records.push(rec(0x012d, i16a(1))); // META_SELECTOBJECT(0x012D)
  records.push(rec(0x012d, i16a(2)));
  records.push(rec(0x0201, u32a(colorRef(bg)))); // META_SETBKCOLOR(0x0201)
  records.push(rec(0x0209, u32a(colorRef(textColor)))); // META_SETTEXTCOLOR(0x0209)
  // META_RECTANGLE / META_ELLIPSE 参数顺序（MS-WMF）：Bottom、Right、Top、Left
  records.push(rec(0x041b, [...i16a(Math.max(6, height - 4) * PX), ...i16a(Math.max(6, width - 4) * PX), ...i16a(4 * PX), ...i16a(4 * PX)])); // META_RECTANGLE
  records.push(rec(0x0418, [...i16a(Math.max(8, height - 6) * PX), ...i16a(Math.max(8, width - 8) * PX), ...i16a(6 * PX), ...i16a(Math.round(width * 0.55) * PX)])); // META_ELLIPSE
  {
    // META_EXTTEXTOUT(0x0A32)：Y、X、cchString、fwOpts、ANSI 字符串（无结束符，补齐 WORD），不带 dx 数组
    const chars = Array.from(text);
    const str = chars.map(c => c.charCodeAt(0) & 0xff);
    const pad = str.length % 2 === 1 ? [0] : [];
    const y = Math.round(height / 2) - 8;
    records.push(rec(0x0a32, [...i16a(y * PX), ...i16a(10 * PX), ...i16a(chars.length), ...i16a(0), ...str, ...pad]));
  }
  records.push(rec(0x0000)); // META_EOF(0x0000)
  const bodyBytes = records.reduce((a, r) => a + r.length, 0);
  const metaBytes = 18 + bodyBytes;
  const header = new Uint8Array(18);
  const hv = new DataView(header.buffer);
  hv.setUint16(0, 1, true); // mtType：内存图元文件
  hv.setUint16(2, 9, true); // mtHeaderSize：9 WORD = 18 字节
  hv.setUint16(4, 0x0300, true); // mtVersion
  hv.setUint32(6, metaBytes / 2, true); // mtSize：含标准头的总 WORD 数
  hv.setUint16(10, 3, true); // mtNoObjects：两个画笔 + 一个字体
  hv.setUint32(12, Math.max(...records.map(r => r.length)) / 2, true); // mtMaxRecord：最大记录 WORD 数
  hv.setUint16(16, 0, true); // mtNoParameters
  // Placeable 头（22 字节）：bbox 为 twips（inch=1440，96px/inch → 1px = 15 twips）
  const place = new Uint8Array(22);
  const pv = new DataView(place.buffer);
  pv.setUint32(0, 0x9ac6cdd7, true); // key
  pv.setUint16(4, 0, true); // hmf
  pv.setInt16(6, 0, true); pv.setInt16(8, 0, true);
  pv.setInt16(10, Math.round(width * PX), true); pv.setInt16(12, Math.round(height * PX), true);
  pv.setUint16(14, 1440, true); // inch
  pv.setUint32(16, 0, true); // reserved
  let sum = 0;
  for (let i = 0; i < 10; i++) sum ^= pv.getUint16(i * 2, true); // 前 20 字节（10 WORD）异或校验
  pv.setUint16(20, sum & 0xffff, true);
  const out = new Uint8Array(22 + metaBytes);
  out.set(place, 0);
  out.set(header, 22);
  let off = 40;
  for (const r of records) {
    out.set(r, off);
    off += r.length;
  }
  return out;
}

/** 生成简单 SVG 文本（SVG 图片样本） */
function makeSvg(text = "SVG") {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60" viewBox="0 0 120 60">` +
    `<rect x="2" y="2" width="116" height="56" rx="8" fill="#EEF4FF" stroke="#1A6DFF" stroke-width="2"/>` +
    `<circle cx="26" cy="30" r="14" fill="#F97316"/>` +
    `<text x="48" y="36" font-family="Arial, sans-serif" font-size="16" fill="#0F172A">${esc(text)}</text>` +
    `</svg>`
  );
}

/** 生成最小无压缩 24bpp baseline TIFF（II 小端、IFD 9 项、16×16 四色块） */
function makeTiff(opts = {}) {
  const width = opts.width ?? 16;
  const height = opts.height ?? 16;
  const pixel =
    opts.pixel ??
    ((x, y, w, h) => {
      const left = x < w / 2;
      const top = y < h / 2;
      if (left && top) return [26, 109, 255];
      if (!left && top) return [249, 115, 22];
      if (left) return [34, 197, 94];
      return [139, 92, 246];
    });
  const pixelBytes = width * height * 3;
  const ifdOff = 8;
  const entryCount = 9;
  const bitsOff = ifdOff + 2 + entryCount * 12 + 4; // BitsPerSample 3×SHORT 紧跟 IFD
  const pixOff = (bitsOff + 6 + 3) & ~3;
  const out = new Uint8Array(pixOff + pixelBytes);
  const dv = new DataView(out.buffer);
  out[0] = 0x49; out[1] = 0x49; // "II" 小端
  dv.setUint16(2, 42, true);
  dv.setUint32(4, ifdOff, true);
  dv.setUint16(ifdOff, entryCount, true);
  let e = ifdOff + 2;
  const entry = (tag, type, count, value) => {
    dv.setUint16(e, tag, true);
    dv.setUint16(e + 2, type, true);
    dv.setUint32(e + 4, count, true);
    dv.setUint32(e + 8, value >>> 0, true); // SHORT 单值左对齐存在低 2 字节
    e += 12;
  };
  // 类型：3=SHORT、4=LONG；标签须按升序排列
  entry(256, 3, 1, width); // ImageWidth
  entry(257, 3, 1, height); // ImageLength
  entry(258, 3, 3, bitsOff); // BitsPerSample → 8/8/8
  entry(259, 3, 1, 1); // Compression = 1（无压缩）
  entry(262, 3, 1, 2); // PhotometricInterpretation = 2（RGB）
  entry(273, 4, 1, pixOff); // StripOffsets
  entry(277, 3, 1, 3); // SamplesPerPixel
  entry(278, 3, 1, height); // RowsPerStrip
  entry(279, 4, 1, pixelBytes); // StripByteCounts
  dv.setUint32(e, 0, true); // 下一个 IFD 偏移 = 0
  dv.setUint16(bitsOff, 8, true);
  dv.setUint16(bitsOff + 2, 8, true);
  dv.setUint16(bitsOff + 4, 8, true);
  let o = pixOff;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y, width, height);
      out[o++] = r & 0xff;
      out[o++] = g & 0xff;
      out[o++] = b & 0xff;
    }
  }
  return out;
}

/**
 * 生成最小合法 PICT v2 图元文件（Mac 大端、带 "PICT" 前缀）：
 * 头部 = "PICT" + size(u16) + frame(top,left,bottom,right) + 0x11 0x02 0xFF，
 * 记录按 2 字节对齐；内容为浅蓝底 + 蓝框 + 橙色椭圆 + 文字，供 ppt/xls 的 0xF01C BLIP 与 pptx 图片使用。
 */
function makePict(opts = {}) {
  const width = opts.width ?? 120;
  const height = opts.height ?? 60;
  const text = opts.text ?? "PICT";
  const bytes = [0x50, 0x49, 0x43, 0x54]; // "PICT"
  const u16 = v => bytes.push((v >>> 8) & 0xff, v & 0xff);
  const i16 = v => u16(v & 0xffff);
  const qd = (top, left, bottom, right) => [
    (top >>> 8) & 0xff, top & 0xff, (left >>> 8) & 0xff, left & 0xff,
    (bottom >>> 8) & 0xff, bottom & 0xff, (right >>> 8) & 0xff, right & 0xff
  ];
  /** 写入一条 v2 记录（2 字节 opcode + 参数，总长补齐到偶数） */
  const op = (code, payload = []) => {
    u16(code);
    for (const b of payload) bytes.push(b & 0xff);
    if ((2 + payload.length) % 2 === 1) bytes.push(0);
  };
  const fg = hex => {
    const rgb = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));
    op(0x001a, [rgb[0], 0, rgb[1], 0, rgb[2], 0]); // RGBFgCol：每通道 u16（高字节有效）
  };
  u16(0); // 占位：picture size，末尾回填
  i16(0); i16(0); // frame.top / frame.left
  i16(height); i16(width); // frame.bottom / frame.right
  bytes.push(0x00, 0x11, 0x02, 0xff); // VersionOp(0x0011) + Version2(0x02FF)，即 00 11 02 FF 标记
  op(0x0007, [0x00, 0x02, 0x00, 0x02]); // PenSize(2, 2)
  fg("EEF4FF");
  op(0x0031, qd(4, 4, height - 4, width - 4)); // PaintRect 浅蓝底
  fg("1A6DFF");
  op(0x0030, qd(4, 4, height - 4, width - 4)); // FrameRect 蓝框
  fg("F97316");
  op(0x0051, qd(14, 10, height - 14, 42)); // PaintOval 橙色椭圆
  fg("0F172A");
  op(0x0003, [0x00, 0x00]); // TextFont(0)
  op(0x0004, [0x00]); // TextFace(0)；1 字节参数自动补 1 字节对齐
  op(0x000d, [0x00, 0x10]); // TextSize(16)
  const chars = Array.from(text).map(c => c.charCodeAt(0) & 0xff);
  op(0x0028, [0x00, Math.round(height / 2) + 4, 0x00, 0x30, chars.length, ...chars]); // LongText
  op(0x00ff); // EndPic
  bytes[4] = (bytes.length >>> 8) & 0xff;
  bytes[5] = bytes.length & 0xff;
  return new Uint8Array(bytes);
}

/** OfficeArt 元文件 BLIP 的 34 字节 metafileHeader：cbSave(4) + rcBounds(16) + ptSize(8) + 6 字节保留 */
function makeMetaHeader34(metaBytes, widthPx, heightPx) {
  const out = new Uint8Array(34);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, metaBytes.length, true); // cbSave：未压缩图元文件字节数
  dv.setInt32(4, 0, true); dv.setInt32(8, 0, true); dv.setInt32(12, widthPx, true); dv.setInt32(16, heightPx, true); // rcBounds
  dv.setInt32(20, Math.round((widthPx * 2540) / 96), true); // ptSize.x（HIMETRIC，0.01mm）
  dv.setInt32(24, Math.round((heightPx * 2540) / 96), true); // ptSize.y
  return out;
}

/** 按 4 字节边界向上对齐（用于数据流块偏移） */
function align4(n) {
  return (n + 3) & ~3;
}

const SLIDE_PNG = makePng(640, 360, (x, y, w, h) => {
  const t = (x / w) * 0.55 + (y / h) * 0.45;
  let r = 16 + t * 22;
  let g = 74 + t * 98;
  let b = 170 + t * 62;
  // 细网格 + 斜向高光带
  if (x % 40 === 0 || y % 40 === 0) {
    r += 10;
    g += 12;
    b += 12;
  }
  if ((x + y * 2) % 150 < 4) {
    r += 18;
    g += 20;
    b += 20;
  }
  // 中心同心圆环
  const d = Math.hypot(x - w / 2, y - h / 2);
  if (d < 104) {
    r = r * 0.25 + 245 * 0.75;
    g = g * 0.25 + 250 * 0.75;
    b = b * 0.25 + 255 * 0.75;
  }
  if (d < 74) {
    r = 26 + (1 - d / 74) * 30;
    g = 109 + (1 - d / 74) * 60;
    b = 255;
  }
  if (d < 34) {
    r = 245;
    g = 250;
    b = 255;
  }
  return [r, g, b];
});

const P_NS = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;

/** 生成 a:r run */
function r(text, opts = {}) {
  const attrs = [];
  if (opts.sz) attrs.push(`sz="${Math.round(opts.sz * 100)}"`);
  if (opts.b) attrs.push(`b="1"`);
  if (opts.i) attrs.push(`i="1"`);
  if (opts.u) attrs.push(`u="sng"`);
  if (opts.strike) attrs.push(`strike="sngStrike"`);
  if (opts.baseline) attrs.push(`baseline="${Math.round(opts.baseline * 1000)}"`);
  let inner = "";
  if (opts.color) inner += `<a:solidFill><a:srgbClr val="${opts.color}"/></a:solidFill>`;
  if (opts.highlight) inner += `<a:highlight><a:srgbClr val="${opts.highlight}"/></a:highlight>`;
  if (opts.font) inner += `<a:latin typeface="${esc(opts.font)}"/><a:ea typeface="${esc(opts.font)}"/>`;
  return `<a:r><a:rPr lang="zh-CN"${attrs.length ? " " + attrs.join(" ") : ""}>${inner}</a:rPr><a:t>${esc(text)}</a:t></a:r>`;
}

/** 生成 a:p 段落 */
function p(runsXml, opts = {}) {
  const attrs = [];
  if (opts.lvl) attrs.push(`lvl="${opts.lvl}"`);
  if (opts.algn) attrs.push(`algn="${opts.algn}"`);
  if (opts.marL !== undefined) attrs.push(`marL="${E(opts.marL)}"`);
  if (opts.indent !== undefined) attrs.push(`indent="${E(opts.indent)}"`);
  let inner = "";
  if (opts.lineSpacingPct) inner += `<a:lnSpc><a:spcPct val="${Math.round(opts.lineSpacingPct * 100000)}"/></a:lnSpc>`;
  if (opts.spaceBefore !== undefined) inner += `<a:spcBef><a:spcPts val="${Math.round(opts.spaceBefore * 100)}"/></a:spcBef>`;
  if (opts.spaceAfter !== undefined) inner += `<a:spcAft><a:spcPts val="${Math.round(opts.spaceAfter * 100)}"/></a:spcAft>`;
  if (opts.bullet === false) inner += `<a:buNone/>`;
  if (opts.bulletChar) inner += `<a:buChar char="${opts.bulletChar}"/>`;
  const pPr = attrs.length || inner ? `<a:pPr${attrs.length ? " " + attrs.join(" ") : ""}>${inner}</a:pPr>` : "";
  return `<a:p>${pPr}${runsXml}</a:p>`;
}

function txBody(parasXml, opts = {}) {
  const anchor = opts.anchor ?? "t";
  let bp = `anchor="${anchor}"`;
  if (opts.wrap === false) bp += ` wrap="none"`;
  if (opts.insets) bp += ` lIns="${opts.insets[0]}" tIns="${opts.insets[1]}" rIns="${opts.insets[2]}" bIns="${opts.insets[3]}"`;
  let bpInner = "<a:noAutofit/>";
  if (opts.fontScale) bpInner = `<a:normAutofit fontScale="${Math.round(opts.fontScale * 100000)}"/>`;
  return `<p:txBody><a:bodyPr ${bp}>${bpInner}</a:bodyPr><a:lstStyle/>${parasXml}</p:txBody>`;
}

/** 生成 p:sp（或带占位符） */
function sp(opts) {
  const { id, name, x, y, w, h, prst = "rect", fill, grad, line, noFill, text, ph, txBox, rot, flipH, flipV } = opts;
  let xfrmXml = "";
  if (x !== undefined) {
    const ra = rot ? ` rot="${Math.round(rot * 60000)}"` : "";
    const fa = `${flipH ? ' flipH="1"' : ""}${flipV ? ' flipV="1"' : ""}`;
    xfrmXml = `<a:xfrm${ra}${fa}><a:off x="${E(x)}" y="${E(y)}"/><a:ext cx="${E(w)}" cy="${E(h)}"/></a:xfrm>`;
  }
  let spPr = `<p:spPr>${xfrmXml}<a:prstGeom prst="${prst}"><a:avLst/></a:prstGeom>`;
  if (grad) {
    const stops = grad.stops
      .map(([pos, color]) => `<a:gs pos="${Math.round(pos * 1000)}"><a:srgbClr val="${color}"/></a:gs>`)
      .join("");
    spPr += `<a:gradFill><a:gsLst>${stops}</a:gsLst><a:lin ang="${Math.round((grad.ang ?? 0) * 60000)}" scaled="1"/></a:gradFill>`;
  } else if (noFill) {
    spPr += `<a:noFill/>`;
  } else if (fill) {
    spPr += `<a:solidFill><a:srgbClr val="${fill}"/></a:solidFill>`;
  }
  if (line) {
    const dash = line.dash ? `<a:prstDash val="${line.dash}"/>` : "";
    spPr += `<a:ln w="${Math.round((line.w ?? 1) * 12700)}"><a:solidFill><a:srgbClr val="${line.color}"/></a:solidFill>${dash}</a:ln>`;
  } else {
    spPr += `<a:ln><a:noFill/></a:ln>`;
  }
  spPr += `</p:spPr>`;
  const phXml = ph ? `<p:ph${ph.type ? ` type="${ph.type}"` : ""}${ph.idx !== undefined ? ` idx="${ph.idx}"` : ""}/>` : "";
  const paras = text ? (text.paras ?? text) : "";
  const tx = text ? txBody(Array.isArray(paras) ? paras.join("") : paras, text.opts ?? {}) : "";
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${esc(name)}"/><p:cNvSpPr${txBox ? ' txBox="1"' : ""}/><p:nvPr>${phXml}</p:nvPr></p:nvSpPr>${spPr}${tx}</p:sp>`;
}

/** 生成表格单元格 */
function cell(runsXml, opts = {}) {
  const attrs = `${opts.gridSpan ? ` gridSpan="${opts.gridSpan}"` : ""}${opts.rowSpan ? ` rowSpan="${opts.rowSpan}"` : ""}${opts.hMerge ? ' hMerge="1"' : ""}${opts.vMerge ? ' vMerge="1"' : ""}`;
  const fill = opts.fill ? `<a:solidFill><a:srgbClr val="${opts.fill}"/></a:solidFill>` : "";
  const algn = opts.algn ? `<a:pPr algn="${opts.algn}"/>` : "";
  const tcPr = `<a:tcPr anchor="ctr" marL="110000" marR="110000" marT="45720" marB="45720">${fill}</a:tcPr>`;
  return `<a:tc${attrs}><a:txBody><a:bodyPr/><a:lstStyle/><a:p>${algn}${runsXml}</a:p></a:txBody>${tcPr}</a:tc>`;
}

const spTreeOpen = `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>`;
const nvGrp = `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>`;

function slideXml(nodes, bgXml = "", opts = {}) {
  const showAttr = opts.hidden ? ' show="0"' : "";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld${showAttr} ${P_NS}><p:cSld>${bgXml}<p:spTree>${nvGrp}${spTreeOpen}${nodes.join("\n")}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
}

const PPTX_THEME = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="OpenLoom FileViewer">
<a:themeElements>
  <a:clrScheme name="OpenLoom FileViewer">
    <a:dk1><a:srgbClr val="1F2937"/></a:dk1>
    <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
    <a:dk2><a:srgbClr val="1E3A8A"/></a:dk2>
    <a:lt2><a:srgbClr val="EEF4FF"/></a:lt2>
    <a:accent1><a:srgbClr val="1A6DFF"/></a:accent1>
    <a:accent2><a:srgbClr val="F97316"/></a:accent2>
    <a:accent3><a:srgbClr val="22C55E"/></a:accent3>
    <a:accent4><a:srgbClr val="8B5CF6"/></a:accent4>
    <a:accent5><a:srgbClr val="0EA5E9"/></a:accent5>
    <a:accent6><a:srgbClr val="14B8A6"/></a:accent6>
    <a:hlink><a:srgbClr val="0563C1"/></a:hlink>
    <a:folHlink><a:srgbClr val="954F72"/></a:folHlink>
  </a:clrScheme>
  <a:fontScheme name="OpenLoom FileViewer">
    <a:majorFont><a:latin typeface="Aptos Display"/><a:ea typeface="微软雅黑"/><a:cs typeface=""/></a:majorFont>
    <a:minorFont><a:latin typeface="Aptos"/><a:ea typeface="微软雅黑"/><a:cs typeface=""/></a:minorFont>
  </a:fontScheme>
  <a:fmtScheme name="OpenLoom FileViewer">
    <a:fillStyleLst>
      <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
      <a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"><a:lumMod val="110000"/><a:satMod val="105000"/><a:tint val="67000"/></a:schemeClr></a:gs><a:gs pos="100000"><a:schemeClr val="phClr"><a:lumMod val="95000"/><a:satMod val="105000"/></a:schemeClr></a:gs></a:gsLst><a:lin ang="5400000" scaled="0"/></a:gradFill>
      <a:solidFill><a:schemeClr val="phClr"><a:lumMod val="90000"/><a:tint val="40000"/></a:schemeClr></a:solidFill>
    </a:fillStyleLst>
    <a:lnStyleLst>
      <a:ln w="9525" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>
      <a:ln w="19050" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>
      <a:ln w="28575" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>
    </a:lnStyleLst>
    <a:effectStyleLst>
      <a:effectStyle><a:effectLst/></a:effectStyle>
      <a:effectStyle><a:effectLst/></a:effectStyle>
      <a:effectStyle><a:effectLst/></a:effectStyle>
    </a:effectStyleLst>
    <a:bgFillStyleLst>
      <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
      <a:solidFill><a:schemeClr val="phClr"><a:tint val="95000"/></a:schemeClr></a:solidFill>
      <a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"/></a:gs><a:gs pos="100000"><a:schemeClr val="phClr"><a:lumMod val="80000"/></a:schemeClr></a:gs></a:gsLst><a:lin ang="5400000" scaled="0"/></a:gradFill>
    </a:bgFillStyleLst>
  </a:fmtScheme>
</a:themeElements>
</a:theme>`;

const PPTX_MASTER = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster ${P_NS}>
<p:cSld>
  <p:bg><p:bgPr><a:solidFill><a:srgbClr val="F8FAFC"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
  <p:spTree>${nvGrp}${spTreeOpen}
    ${sp({ id: 2, name: "顶部色条", x: 0, y: 0, w: 1280, h: 6, fill: "1A6DFF" })}
    ${sp({ id: 3, name: "页脚文字", x: 40, y: 682, w: 420, h: 30, prst: "rect", noFill: true, text: { paras: p(r("OpenLoom FileViewer · 纯浏览器文档预览", { sz: 9, color: "94A3B8" })), opts: { anchor: "ctr" } } })}
  </p:spTree>
</p:cSld>
<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/><p:sldLayoutId id="2147483650" r:id="rId2"/></p:sldLayoutIdLst>
<p:txStyles>
  <p:titleStyle>
    <a:lvl1pPr algn="l" defTabSz="914400"><a:defRPr sz="3000" b="1" kern="1200"><a:solidFill><a:srgbClr val="0F172A"/></a:solidFill><a:latin typeface="+mj-lt"/><a:ea typeface="+mj-ea"/></a:defRPr></a:lvl1pPr>
  </p:titleStyle>
  <p:bodyStyle>
    <a:lvl1pPr marL="342900" indent="-342900"><a:spcBef><a:spcPts val="600"/></a:spcBef><a:buFont typeface="Arial"/><a:buChar char="●"/><a:defRPr sz="1800"><a:solidFill><a:srgbClr val="1E293B"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/></a:defRPr></a:lvl1pPr>
    <a:lvl2pPr marL="742950" indent="-285750"><a:spcBef><a:spcPts val="300"/></a:spcBef><a:buFont typeface="Arial"/><a:buChar char="–"/><a:defRPr sz="1600"><a:solidFill><a:srgbClr val="475569"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/></a:defRPr></a:lvl2pPr>
    <a:lvl3pPr marL="1143000" indent="-285750"><a:buChar char="·"/><a:defRPr sz="1400"><a:solidFill><a:srgbClr val="64748B"/></a:solidFill></a:defRPr></a:lvl3pPr>
  </p:bodyStyle>
  <p:otherStyle>
    <a:lvl1pPr><a:defRPr sz="1400"><a:solidFill><a:srgbClr val="334155"/></a:solidFill></a:defRPr></a:lvl1pPr>
  </p:otherStyle>
</p:txStyles>
</p:sldMaster>`;

const PPTX_LAYOUT_TITLE = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout ${P_NS} type="title" preserve="1">
<p:cSld name="标题幻灯片">
  <p:spTree>${nvGrp}${spTreeOpen}
    ${sp({ id: 2, name: "标题 1", ph: { type: "ctrTitle" }, x: 80, y: 210, w: 1120, h: 130, prst: "rect", noFill: true, text: { paras: "", opts: { anchor: "b" } } })}
    ${sp({ id: 3, name: "副标题 2", ph: { type: "subTitle", idx: 1 }, x: 80, y: 356, w: 1120, h: 80, prst: "rect", noFill: true, text: { paras: "", opts: { anchor: "t" } } })}
  </p:spTree>
</p:cSld>
<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>`;

const PPTX_LAYOUT_CONTENT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout ${P_NS} type="obj" preserve="1">
<p:cSld name="标题和内容">
  <p:spTree>${nvGrp}${spTreeOpen}
    ${sp({ id: 2, name: "标题 1", ph: { type: "title" }, x: 70, y: 40, w: 1140, h: 84, prst: "rect", noFill: true, text: { paras: "", opts: { anchor: "b" } } })}
    ${sp({ id: 3, name: "内容占位符 2", ph: { idx: 1 }, x: 70, y: 150, w: 700, h: 470, prst: "rect", noFill: true, text: { paras: "", opts: { anchor: "t" } } })}
  </p:spTree>
</p:cSld>
<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>`;

/* ── 第 1 页：标题页 ── */
const PPTX_SLIDE1 = slideXml(
  [
    sp({
      id: 2,
      name: "标题 1",
      ph: { type: "ctrTitle" },
      prst: "rect",
      noFill: true,
      text: { paras: p(r("OpenLoom FileViewer 幻灯片预览", { sz: 42, color: "FFFFFF", font: "微软雅黑" }), { algn: "ctr" }), opts: { anchor: "b" } }
    }),
    sp({
      id: 3,
      name: "副标题 2",
      ph: { type: "subTitle", idx: 1 },
      prst: "rect",
      noFill: true,
      text: {
        paras: p(r("纯浏览器端 · 只读渲染 · 零后端依赖", { sz: 20, color: "CFE0FF", font: "微软雅黑" }), { algn: "ctr" }),
        opts: { anchor: "t" }
      }
    })
  ],
  `<p:bg><p:bgPr><a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="0B1E48"/></a:gs><a:gs pos="55000"><a:srgbClr val="153E8F"/></a:gs><a:gs pos="100000"><a:srgbClr val="1A6DFF"/></a:gs></a:gsLst><a:lin ang="2700000" scaled="1"/></a:gradFill><a:effectLst/></p:bgPr></p:bg>`
);

/* ── 第 2 页：要点列表 ── */
const PPTX_SLIDE2 = slideXml([
  sp({
    id: 2,
    name: "标题 1",
    ph: { type: "title" },
    prst: "rect",
    noFill: true,
    text: { paras: p(r("核心能力", { sz: 32, color: "0F172A" })), opts: { anchor: "b" } }
  }),
  sp({
    id: 3,
    name: "内容占位符 2",
    ph: { idx: 1 },
    prst: "rect",
    noFill: true,
    text: {
      paras: [
        p(r("多格式插件架构", { sz: 20, b: true }), { lvl: 0, spaceAfter: 2 }),
        p(r("主库 @open-loom.com/fileviewer-core 负责调度、错误模型与渲染宿主", { sz: 16 }), { lvl: 1 }),
        p(r("每种格式一个") + r("独立插件", { sz: 16, b: true, color: "1A6DFF" }) + r("，按需加载", { sz: 16 }), { lvl: 1 }),
        p(r("高性能解析", { sz: 20, b: true }), { lvl: 0, spaceAfter: 2 }),
        p(r("自研 ZIP / CFB / XML 解析器，") + r("全程在 Worker 内执行", { sz: 16, b: true }), { lvl: 1 }),
        p(r("图表与 SmartArt", { sz: 20, b: true }), { lvl: 0, spaceAfter: 2 }),
        p(r("按数据缓存与预渲染形状树真实绘制，缺失时以占位框展示并上报 ") + r("warn", { sz: 16, b: true, color: "F97316" }) + r(" 事件", { sz: 16 }), { lvl: 1 }),
        p(r("字体、表格、图片均自研排版绘制", { sz: 15, color: "64748B" }), { lvl: 2 })
      ],
      opts: { anchor: "t" }
    }
  }),
  sp({
    id: 4,
    name: "数据卡片",
    x: 830,
    y: 190,
    w: 380,
    h: 210,
    prst: "roundRect",
    fill: "1A6DFF",
    text: {
      paras: [
        p(r("120 ms", { sz: 44, b: true, color: "FFFFFF" }), { algn: "ctr" }),
        p(r("3 页演示文稿端到端耗时", { sz: 14, color: "DCE9FF" }), { algn: "ctr", spaceBefore: 4 })
      ],
      opts: { anchor: "ctr" }
    }
  }),
  sp({
    id: 5,
    name: "标签",
    x: 900,
    y: 430,
    w: 240,
    h: 46,
    prst: "roundRect",
    fill: "EEF4FF",
    line: { color: "1A6DFF", w: 1.25 },
    text: { paras: p(r("Worker 内解析", { sz: 13, b: true, color: "1A6DFF" }), { algn: "ctr" }), opts: { anchor: "ctr" } }
  })
], "", { hidden: true });

/* ── 第 3 页：形状与表格 ── */
const PPTX_TABLE = `<p:graphicFrame>
  <p:nvGraphicFramePr><p:cNvPr id="20" name="表格 1"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>
  <p:xfrm><a:off x="${E(150)}" y="${E(420)}"/><a:ext cx="${E(980)}" cy="${E(176)}"/></p:xfrm>
  <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
    <a:tbl>
      <a:tblPr firstRow="1" bandRow="1"/>
      <a:tblGrid><a:gridCol w="${E(200)}"/><a:gridCol w="${E(200)}"/><a:gridCol w="${E(360)}"/><a:gridCol w="${E(220)}"/></a:tblGrid>
      <a:tr h="${E(46)}">
        ${cell(r("格式", { sz: 14, b: true, color: "1E3A8A" }))}
        ${cell(r("容器", { sz: 14, b: true, color: "1E3A8A" }))}
        ${cell(r("解析技术", { sz: 14, b: true, color: "1E3A8A" }))}
        ${cell(r("状态", { sz: 14, b: true, color: "1E3A8A" }))}
      </a:tr>
      <a:tr h="${E(44)}">
        ${cell(r("xlsx", { sz: 13, color: "334155", font: "Consolas" }))}
        ${cell(r("ZIP", { sz: 13, color: "334155", font: "Consolas" }))}
        ${cell(r("自研 OOXML 解析器", { sz: 13, color: "334155" }), { fill: "F8FAFC" })}
        ${cell(r("已完成", { sz: 13, b: true, color: "16A34A" }), { fill: "F8FAFC" })}
      </a:tr>
      <a:tr h="${E(43)}">
        ${cell(r("pptx", { sz: 13, color: "334155", font: "Consolas" }))}
        ${cell(r("ZIP", { sz: 13, color: "334155", font: "Consolas" }))}
        ${cell(r("自研 OOXML 解析器", { sz: 13, color: "334155" }))}
        ${cell(r("已完成", { sz: 13, b: true, color: "16A34A" }))}
      </a:tr>
      <a:tr h="${E(43)}">
        ${cell(r("ppt", { sz: 13, color: "334155", font: "Consolas" }))}
        ${cell(r("CFB", { sz: 13, color: "334155", font: "Consolas" }))}
        ${cell(r("二进制记录流解析", { sz: 13, color: "334155" }), { fill: "F8FAFC" })}
        ${cell(r("已完成", { sz: 13, b: true, color: "16A34A" }), { fill: "F8FAFC" })}
      </a:tr>
    </a:tbl>
  </a:graphicData></a:graphic>
</p:graphicFrame>`;

const PPTX_SLIDE3 = slideXml([
  sp({
    id: 2,
    name: "标题 1",
    ph: { type: "title" },
    prst: "rect",
    noFill: true,
    text: { paras: p(r("形状与表格", { sz: 32, color: "0F172A" })), opts: { anchor: "b" } }
  }),
  sp({ id: 3, name: "圆角矩形", x: 70, y: 170, w: 210, h: 100, prst: "roundRect", fill: "1A6DFF", text: { paras: p(r("圆角矩形", { sz: 16, b: true, color: "FFFFFF" }), { algn: "ctr" }), opts: { anchor: "ctr" } } }),
  sp({ id: 4, name: "椭圆", x: 310, y: 170, w: 100, h: 100, prst: "ellipse", fill: "22C55E", text: { paras: p(r("椭圆", { sz: 14, color: "FFFFFF" }), { algn: "ctr" }), opts: { anchor: "ctr" } } }),
  sp({ id: 5, name: "三角形", x: 440, y: 170, w: 100, h: 100, prst: "triangle", grad: { stops: [[0, "F59E0B"], [100, "EF4444"]], ang: 90 } }),
  sp({ id: 6, name: "右箭头", x: 570, y: 190, w: 150, h: 60, prst: "rightArrow", fill: "8B5CF6" }),
  sp({ id: 7, name: "五边形", x: 750, y: 170, w: 110, h: 100, prst: "pentagon", fill: "0EA5E9", text: { paras: p(r("五边形", { sz: 12, color: "FFFFFF" }), { algn: "ctr" }), opts: { anchor: "ctr" } } }),
  sp({ id: 8, name: "六边形", x: 890, y: 170, w: 110, h: 100, prst: "hexagon", fill: "14B8A6", text: { paras: p(r("六边形", { sz: 12, color: "FFFFFF" }), { algn: "ctr" }), opts: { anchor: "ctr" } } }),
  sp({ id: 9, name: "虚线边框", x: 1030, y: 170, w: 170, h: 100, prst: "rect", fill: "FFFFFF", line: { color: "1A6DFF", w: 2, dash: "dash" }, text: { paras: p(r("虚线边框", { sz: 14, b: true, color: "1A6DFF" }), { algn: "ctr" }), opts: { anchor: "ctr" } } }),
  sp({ id: 10, name: "旋转菱形", x: 180, y: 305, w: 90, h: 90, prst: "diamond", fill: "F97316", rot: 18 }),
  sp({ id: 11, name: "翻转箭头", x: 320, y: 316, w: 130, h: 56, prst: "rightArrow", fill: "F43F5E", flipH: true }),
  sp({ id: 12, name: "分隔线", x: 150, y: 388, w: 980, h: 2, fill: "E2E8F0" }),
  PPTX_TABLE
]);

/* ── 第 4 页：图片与组合形状 ── */
const PPTX_SLIDE4 = slideXml([
  sp({
    id: 2,
    name: "标题 1",
    ph: { type: "title" },
    prst: "rect",
    noFill: true,
    text: { paras: p(r("图片与组合形状", { sz: 32, color: "0F172A" })), opts: { anchor: "b" } }
  }),
  `<p:pic><p:nvPicPr><p:cNvPr id="3" name="图片 1"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>
  <p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
  <p:spPr><a:xfrm><a:off x="${E(70)}" y="${E(156)}"/><a:ext cx="${E(560)}" cy="${E(315)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:ln><a:noFill/></a:ln></p:spPr></p:pic>`,
  sp({ id: 4, name: "图片说明", x: 70, y: 478, w: 560, h: 26, prst: "rect", noFill: true, text: { paras: p(r("内嵌 PNG · 640×360 · 通过 rels 引用并进入 assets 表", { sz: 11, color: "64748B" })), opts: { anchor: "ctr" } } }),
  `<p:pic><p:nvPicPr><p:cNvPr id="5" name="裁剪图片"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>
  <p:blipFill><a:blip r:embed="rId2"/><a:srcRect l="25000" t="25000" r="25000" b="25000"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
  <p:spPr><a:xfrm><a:off x="${E(70)}" y="${E(512)}"/><a:ext cx="${E(190)}" cy="${E(107)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:ln w="12700"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:ln></p:spPr></p:pic>`,
  sp({ id: 6, name: "裁剪说明", x: 278, y: 532, w: 350, h: 70, prst: "rect", noFill: true, text: { paras: [p(r("srcRect 裁剪 25%", { sz: 13, b: true, color: "334155" })), p(r("四边各裁去 25%，仅保留中心区域", { sz: 11, color: "64748B" }))], opts: { anchor: "ctr" } } }),
  `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="7" name="组合 1"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
  <p:grpSpPr><a:xfrm><a:off x="${E(700)}" y="${E(156)}"/><a:ext cx="${E(480)}" cy="${E(315)}"/><a:chOff x="${E(20)}" y="${E(20)}"/><a:chExt cx="${E(440)}" cy="${E(280)}"/></a:xfrm></p:grpSpPr>
  ${sp({ id: 8, name: "组内圆形", x: 20, y: 20, w: 190, h: 190, prst: "ellipse", fill: "1A6DFF", text: { paras: p(r("组内圆形", { sz: 15, b: true, color: "FFFFFF" }), { algn: "ctr" }), opts: { anchor: "ctr" } } })}
  ${sp({ id: 9, name: "组内矩形", x: 150, y: 150, w: 310, h: 150, prst: "roundRect", fill: "F97316", text: { paras: p(r("组内矩形", { sz: 15, b: true, color: "FFFFFF" }), { algn: "ctr" }), opts: { anchor: "ctr" } } })}
  </p:grpSp>`,
  sp({ id: 10, name: "组合说明", x: 700, y: 484, w: 480, h: 60, prst: "rect", noFill: true, text: { paras: [p(r("组合形状", { sz: 13, b: true, color: "334155" })), p(r("按 grpSp 的 off / ext / chOff / chExt 将子元素坐标展平到页面", { sz: 11, color: "64748B" }))], opts: { anchor: "t" } } }),
  // 阶段 F：EMF / WMF 矢量图与 SVG（放在右下角，避免与下方图文重叠）
  `<p:pic><p:nvPicPr><p:cNvPr id="11" name="EMF 矢量图"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>
  <p:blipFill><a:blip r:embed="rId3"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
  <p:spPr><a:xfrm><a:off x="${E(700)}" y="${E(552)}"/><a:ext cx="${E(140)}" cy="${E(70)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:ln w="12700"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:ln></p:spPr></p:pic>`,
  `<p:pic><p:nvPicPr><p:cNvPr id="12" name="WMF 矢量图"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>
  <p:blipFill><a:blip r:embed="rId4"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
  <p:spPr><a:xfrm><a:off x="${E(860)}" y="${E(552)}"/><a:ext cx="${E(140)}" cy="${E(70)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:ln w="12700"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:ln></p:spPr></p:pic>`,
  `<p:pic><p:nvPicPr><p:cNvPr id="13" name="SVG 矢量图"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>
  <p:blipFill><a:blip r:embed="rId5"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
  <p:spPr><a:xfrm><a:off x="${E(1020)}" y="${E(552)}"/><a:ext cx="${E(140)}" cy="${E(70)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:ln w="12700"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:ln></p:spPr></p:pic>`,
  sp({ id: 14, name: "阶段 F 图片说明", x: 700, y: 630, w: 480, h: 24, prst: "rect", noFill: true, text: { paras: p(r("阶段 F：EMF / WMF 矢量图与 SVG（rels 引用对应媒体文件）", { sz: 11, color: "64748B" })), opts: { anchor: "ctr" } } })
]);

/* ── 第 5 页：图表与 SmartArt 真实绘制 ── */
const PPTX_SLIDE5 = slideXml([
  sp({
    id: 2,
    name: "标题 1",
    ph: { type: "title" },
    prst: "rect",
    noFill: true,
    text: { paras: p(r("图表与 SmartArt", { sz: 32, color: "0F172A" })), opts: { anchor: "b" } }
  }),
  `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="3" name="图表 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
  <p:xfrm><a:off x="${E(70)}" y="${E(170)}"/><a:ext cx="${E(520)}" cy="${E(300)}"/></p:xfrm>
  <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId3"/></a:graphicData></a:graphic></p:graphicFrame>`,
  `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="SmartArt 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
  <p:xfrm><a:off x="${E(630)}" y="${E(170)}"/><a:ext cx="${E(520)}" cy="${E(300)}"/></p:xfrm>
  <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"><dgm:relIds xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" r:dm="rId4" r:lo="rId5" r:qs="rId6" r:cs="rId7"/></a:graphicData></a:graphic></p:graphicFrame>`,
  sp({
    id: 5,
    name: "结构说明",
    x: 70,
    y: 514,
    w: 1080,
    h: 130,
    prst: "rect",
    noFill: true,
    text: {
      paras: [
        p(r("图表与 SmartArt 按一级能力真实绘制，保留位置、尺寸、标题与关系引用", { sz: 15, color: "334155" }), { bulletChar: "•", marL: 18, indent: -18, spaceAfter: 4 }),
        p(r("柱形图按 chart1.xml 的两组系列缓存数据绘制（分组柱形 + 图例）", { sz: 15, color: "334155" }), { bulletChar: "•", marL: 18, indent: -18, spaceAfter: 4 }),
        p(r("SmartArt 读取 diagrams/drawing1.xml 预渲染形状树（收集 → 分析 → 规划），按图形框位置与尺寸绘制", { sz: 15, color: "334155" }), { bulletChar: "•", marL: 18, indent: -18 })
      ],
      opts: { anchor: "t" }
    }
  })
]);

/* ── 第 6 页：阶段 B 特性（全量几何 / 渐变 / 自定义路径 / 图片填充 / 组合变换 / normAutofit） ── */
const PPTX_SLIDE6 = slideXml([
  sp({
    id: 2,
    name: "标题 1",
    ph: { type: "title" },
    prst: "rect",
    noFill: true,
    text: { paras: p(r("全量几何、渐变与变换", { sz: 32, color: "0F172A" })), opts: { anchor: "b" } }
  }),
  sp({ id: 3, name: "五角星·三色标渐变", x: 70, y: 150, w: 130, h: 130, prst: "star5", grad: { stops: [[0, "F59E0B"], [50, "EF4444"], [100, "EC4899"]], ang: 45 } }),
  `<p:sp><p:nvSpPr><p:cNvPr id="4" name="custGeom 心形"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
  <p:spPr>
    <a:xfrm><a:off x="${E(240)}" y="${E(150)}"/><a:ext cx="${E(140)}" cy="${E(140)}"/></a:xfrm>
    <a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/>
      <a:pathLst><a:path w="200" h="200">
        <a:moveTo><a:pt x="100" y="180"/></a:moveTo>
        <a:cubicBezTo><a:pt x="40" y="140"/><a:pt x="10" y="100"/><a:pt x="10" y="65"/></a:cubicBezTo>
        <a:cubicBezTo><a:pt x="10" y="35"/><a:pt x="35" y="15"/><a:pt x="60" y="15"/></a:cubicBezTo>
        <a:cubicBezTo><a:pt x="78" y="15"/><a:pt x="92" y="25"/><a:pt x="100" y="40"/></a:cubicBezTo>
        <a:cubicBezTo><a:pt x="108" y="25"/><a:pt x="122" y="15"/><a:pt x="140" y="15"/></a:cubicBezTo>
        <a:cubicBezTo><a:pt x="165" y="15"/><a:pt x="190" y="35"/><a:pt x="190" y="65"/></a:cubicBezTo>
        <a:cubicBezTo><a:pt x="190" y="100"/><a:pt x="160" y="140"/><a:pt x="100" y="180"/></a:cubicBezTo>
        <a:close/>
      </a:path></a:pathLst></a:custGeom>
    <a:gradFill><a:gsLst>
      <a:gs pos="0"><a:srgbClr val="F43F5E"><a:alpha val="85000"/></a:srgbClr></a:gs>
      <a:gs pos="100000"><a:srgbClr val="FB923C"/></a:gs>
    </a:gsLst><a:lin ang="5400000" scaled="1"/></a:gradFill>
    <a:ln w="19050"><a:solidFill><a:srgbClr val="BE123C"/></a:solidFill></a:ln>
  </p:spPr></p:sp>`,
  `<p:sp><p:nvSpPr><p:cNvPr id="5" name="路径渐变椭圆"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
  <p:spPr>
    <a:xfrm><a:off x="${E(420)}" y="${E(150)}"/><a:ext cx="${E(140)}" cy="${E(140)}"/></a:xfrm>
    <a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>
    <a:gradFill><a:gsLst>
      <a:gs pos="0"><a:srgbClr val="FFFFFF"/></a:gs>
      <a:gs pos="55000"><a:srgbClr val="38BDF8"/></a:gs>
      <a:gs pos="100000"><a:srgbClr val="1D4ED8"/></a:gs>
    </a:gsLst><a:path path="circle"><a:fillToRect l="50000" t="50000" r="50000" b="50000"/></a:path></a:gradFill>
    <a:ln w="12700"><a:solidFill><a:srgbClr val="1E3A8A"/></a:solidFill></a:ln>
  </p:spPr></p:sp>`,
  `<p:sp><p:nvSpPr><p:cNvPr id="6" name="图片填充圆角矩形"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
  <p:spPr>
    <a:xfrm><a:off x="${E(610)}" y="${E(150)}"/><a:ext cx="${E(200)}" cy="${E(140)}"/></a:xfrm>
    <a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom>
    <a:blipFill><a:blip r:embed="rId2"/><a:srcRect l="12000" t="12000" r="12000" b="12000"/><a:stretch><a:fillRect/></a:stretch></a:blipFill>
    <a:ln w="25400"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:ln>
  </p:spPr></p:sp>`,
  sp({ id: 7, name: "流程图判定", x: 860, y: 160, w: 140, h: 100, prst: "flowChartDecision", fill: "0EA5E9" }),
  sp({ id: 8, name: "齿轮", x: 1030, y: 150, w: 110, h: 110, prst: "gear6", fill: "14B8A6" }),
  sp({ id: 9, name: "太阳", x: 1160, y: 150, w: 100, h: 100, prst: "sun", fill: "F59E0B" }),
  `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="11" name="旋转翻转组合"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
  <p:grpSpPr><a:xfrm rot="480000" flipH="1"><a:off x="${E(80)}" y="${E(350)}"/><a:ext cx="${E(340)}" cy="${E(160)}"/><a:chOff x="0" y="0"/><a:chExt cx="${E(340)}" cy="${E(160)}"/></a:xfrm></p:grpSpPr>
  ${sp({ id: 12, name: "组内圆形", x: 0, y: 10, w: 130, h: 130, prst: "ellipse", fill: "1A6DFF" })}
  ${sp({ id: 13, name: "组内箭头", x: 110, y: 40, w: 230, h: 80, prst: "rightArrow", fill: "F97316" })}
  </p:grpSp>`,
  `<p:sp><p:nvSpPr><p:cNvPr id="14" name="normAutofit 文本"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
  <p:spPr><a:xfrm><a:off x="${E(470)}" y="${E(350)}"/><a:ext cx="${E(340)}" cy="${E(160)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
  <a:solidFill><a:srgbClr val="F1F5F9"/></a:solidFill><a:ln w="12700"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:ln></p:spPr>
  <p:txBody><a:bodyPr wrap="square" anchor="t"><a:normAutofit fontScale="80000" lnSpcReduction="25000"/></a:bodyPr><a:lstStyle/>
  ${p(r("normAutofit：字号 ×0.8、行距 -25%", { sz: 16, b: true, color: "0F172A" }))}
  ${p(r("缩放后的长文本按框内比例完整呈现，不再溢出", { sz: 14, color: "475569" }), { spaceBefore: 4 })}
  </p:txBody></p:sp>`,
  sp({
    id: 15,
    name: "特性说明",
    x: 860,
    y: 350,
    w: 360,
    h: 170,
    prst: "rect",
    noFill: true,
    text: {
      paras: [
        p(r("全量预设几何：star5 / flowChartDecision / gear6 / sun 与 avLst 调整", { sz: 12, color: "334155" }), { bulletChar: "•", marL: 16, indent: -16, spaceAfter: 3 }),
        p(r("custGeom 贝塞尔自定义路径 + 多色标 / alpha 渐变", { sz: 12, color: "334155" }), { bulletChar: "•", marL: 16, indent: -16, spaceAfter: 3 }),
        p(r("路径渐变 fillToRect、图片填充 srcRect 裁切", { sz: 12, color: "334155" }), { bulletChar: "•", marL: 16, indent: -16, spaceAfter: 3 }),
        p(r("grpSp 旋转 8° + 水平翻转；normAutofit 缩放", { sz: 12, color: "334155" }), { bulletChar: "•", marL: 16, indent: -16 })
      ],
      opts: { anchor: "t" }
    }
  }),
  // 阶段 F：视频 / 音频 poster（blipFill 静态封面 + nvPr 内的 videoFile / audioFile 关系引用）
  `<p:pic><p:nvPicPr><p:cNvPr id="16" name="video"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr><a:videoFile r:link="rId3"/></p:nvPr></p:nvPicPr>
  <p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
  <p:spPr><a:xfrm><a:off x="${E(80)}" y="${E(548)}"/><a:ext cx="${E(180)}" cy="${E(101)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:ln w="12700"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:ln></p:spPr></p:pic>`,
  `<p:pic><p:nvPicPr><p:cNvPr id="17" name="audio"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr><a:audioFile r:link="rId4"/></p:nvPr></p:nvPicPr>
  <p:blipFill><a:blip r:embed="rId5"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
  <p:spPr><a:xfrm><a:off x="${E(280)}" y="${E(548)}"/><a:ext cx="${E(101)}" cy="${E(101)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:ln w="12700"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:ln></p:spPr></p:pic>`,
  // 阶段 F：OLE 嵌入对象（Excel 工作表占位 + EMF 预览图）
  `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="18" name="OLE 对象预览"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
  <p:xfrm><a:off x="${E(740)}" y="${E(540)}"/><a:ext cx="${E(240)}" cy="${E(120)}"/></p:xfrm>
  <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/presentationml/2006/ole">
    <p:oleObj progId="Excel.Sheet.12" r:id="rId7">
      <p:embed/>
      <p:pic><p:nvPicPr><p:cNvPr id="19" name="OLE preview"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rId6"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${E(240)}" cy="${E(120)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
      </p:pic>
    </p:oleObj>
  </a:graphicData></a:graphic></p:graphicFrame>`,
  sp({
    id: 20,
    name: "媒体说明",
    x: 410,
    y: 552,
    w: 290,
    h: 108,
    prst: "rect",
    noFill: true,
    text: {
      paras: [
        p(r("阶段 F：媒体与嵌入对象", { sz: 12, b: true, color: "334155" }), { spaceAfter: 2 }),
        p(r("视频 poster：a:videoFile → media1.mp4", { sz: 11, color: "64748B" })),
        p(r("音频 poster：a:audioFile → media2.mp3", { sz: 11, color: "64748B" })),
        p(r("OLE 预览：p:oleObj + EMF 预览图", { sz: 11, color: "64748B" }))
      ],
      opts: { anchor: "t" }
    }
  })
]);

/* ── 第 7 页：阶段 G（竖排文本 vert / vert270、形状阴影与文字发光、PICT 矢量图） ── */
const PPTX_SLIDE7 = slideXml([
  sp({
    id: 2,
    name: "标题 1",
    ph: { type: "title" },
    prst: "rect",
    noFill: true,
    text: { paras: p(r("竖排、效果与 PICT", { sz: 32, color: "0F172A" })), opts: { anchor: "b" } }
  }),
  // 形状 outerShdw（外阴影）+ 文字 glow（发光）
  `<p:sp><p:nvSpPr><p:cNvPr id="3" name="阴影与发光"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
  <p:spPr><a:xfrm><a:off x="${E(70)}" y="${E(170)}"/><a:ext cx="${E(250)}" cy="${E(130)}"/></a:xfrm>
    <a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom>
    <a:solidFill><a:srgbClr val="1A6DFF"/></a:solidFill>
    <a:ln w="12700"><a:solidFill><a:srgbClr val="93C5FD"/></a:solidFill></a:ln>
    <a:effectLst><a:outerShdw blurRad="127000" dist="76200" dir="2700000" algn="tl" rotWithShape="0"><a:srgbClr val="0F172A"><a:alpha val="50000"/></a:srgbClr></a:outerShdw></a:effectLst>
  </p:spPr>
  <p:txBody><a:bodyPr anchor="ctr" wrap="square"/><a:lstStyle/>
    <a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="zh-CN" sz="1800" b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>
      <a:effectLst><a:glow rad="190500"><a:srgbClr val="FDE047"><a:alpha val="60000"/></a:srgbClr></a:glow></a:effectLst>
    </a:rPr><a:t>阴影与发光</a:t></a:r></a:p>
  </p:txBody></p:sp>`,
  // vert="vert"：字符自上而下直立堆叠，列满从右向左换列
  `<p:sp><p:nvSpPr><p:cNvPr id="4" name="竖排直立文本"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
  <p:spPr><a:xfrm><a:off x="${E(360)}" y="${E(170)}"/><a:ext cx="${E(110)}" cy="${E(300)}"/></a:xfrm>
    <a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="F0FDF4"/></a:solidFill>
    <a:ln w="12700"><a:solidFill><a:srgbClr val="86EFAC"/></a:solidFill></a:ln>
  </p:spPr>
  <p:txBody><a:bodyPr vert="vert" anchor="t" wrap="square"/><a:lstStyle/>
    ${p(r("竖排直立文本：字符自上而下排列，满列后向左换列，保留原有字号与颜色", { sz: 16, color: "166534" }))}
  </p:txBody></p:sp>`,
  // vert="vert270"：整段逆时针旋转 90°
  `<p:sp><p:nvSpPr><p:cNvPr id="5" name="vert270 文本"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
  <p:spPr><a:xfrm><a:off x="${E(500)}" y="${E(170)}"/><a:ext cx="${E(300)}" cy="${E(130)}"/></a:xfrm>
    <a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="FFF7ED"/></a:solidFill>
    <a:ln w="12700"><a:solidFill><a:srgbClr val="FDBA74"/></a:solidFill></a:ln>
  </p:spPr>
  <p:txBody><a:bodyPr vert="vert270" anchor="t" wrap="square"/><a:lstStyle/>
    ${p(r("vert270：整段逆时针旋转 90° 横躺呈现", { sz: 16, color: "9A3412" }))}
  </p:txBody></p:sp>`,
  // PICT 矢量图（rels → ppt/media/image6.pict；核心嗅探 image/x-pict 后由 renderPictToCanvas 绘制）
  `<p:pic><p:nvPicPr><p:cNvPr id="6" name="PICT 矢量图"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>
  <p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
  <p:spPr><a:xfrm><a:off x="${E(830)}" y="${E(170)}"/><a:ext cx="${E(360)}" cy="${E(180)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
  <a:ln w="12700"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:ln></p:spPr></p:pic>`,
  sp({
    id: 7,
    name: "阶段 G 说明",
    x: 70,
    y: 500,
    w: 1120,
    h: 120,
    prst: "rect",
    noFill: true,
    text: {
      paras: [
        p(r("竖排文本：bodyPr vert=\"vert\"（逐字直立自上而下）与 vert270（整段逆时针旋转 90°）", { sz: 13, color: "334155" }), { bulletChar: "•", marL: 16, indent: -16, spaceAfter: 3 }),
        p(r("形状效果：spPr effectLst outerShdw 外阴影；文字 rPr effectLst glow 发光（EMU 转 px，dir 以 1/60000 度换算）", { sz: 13, color: "334155" }), { bulletChar: "•", marL: 16, indent: -16, spaceAfter: 3 }),
        p(r("PICT：Mac QuickDraw v2 矢量图（0xF01C/rels .pict），由 core renderPictToCanvas 光栅化绘制", { sz: 13, color: "334155" }), { bulletChar: "•", marL: 16, indent: -16 })
      ],
      opts: { anchor: "t" }
    }
  })
]);

/* ── 第 5 页配套部件：图表 chart1.xml 与 SmartArt data1.xml ── */
const PPTX_CHART1 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<c:chart>
  <c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN"/><a:t>季度销售趋势</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>
  <c:plotArea><c:layout/>
    <c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>
      <c:ser><c:idx val="0"/><c:order val="0"/>
        <c:tx><c:strRef><c:f>Sheet1!$B$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>一季度</c:v></c:pt></c:strCache></c:strRef></c:tx>
        <c:cat><c:strRef><c:f>Sheet1!$A$2:$A$4</c:f><c:strCache><c:ptCount val="3"/><c:pt idx="0"><c:v>Q1</c:v></c:pt><c:pt idx="1"><c:v>Q2</c:v></c:pt><c:pt idx="2"><c:v>Q3</c:v></c:pt></c:strCache></c:strRef></c:cat>
        <c:val><c:numRef><c:f>Sheet1!$B$2:$B$4</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="3"/><c:pt idx="0"><c:v>120</c:v></c:pt><c:pt idx="1"><c:v>180</c:v></c:pt><c:pt idx="2"><c:v>150</c:v></c:pt></c:numCache></c:numRef></c:val>
      </c:ser>
      <c:ser><c:idx val="1"/><c:order val="1"/>
        <c:tx><c:strRef><c:f>Sheet1!$C$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>二季度</c:v></c:pt></c:strCache></c:strRef></c:tx>
        <c:cat><c:strRef><c:f>Sheet1!$A$2:$A$4</c:f><c:strCache><c:ptCount val="3"/><c:pt idx="0"><c:v>Q1</c:v></c:pt><c:pt idx="1"><c:v>Q2</c:v></c:pt><c:pt idx="2"><c:v>Q3</c:v></c:pt></c:strCache></c:strRef></c:cat>
        <c:val><c:numRef><c:f>Sheet1!$C$2:$C$4</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="3"/><c:pt idx="0"><c:v>160</c:v></c:pt><c:pt idx="1"><c:v>215</c:v></c:pt><c:pt idx="2"><c:v>190</c:v></c:pt></c:numCache></c:numRef></c:val>
      </c:ser>
    </c:barChart>
    <c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/><c:tickLblPos val="nextTo"/><c:crossAx val="2"/></c:catAx>
    <c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="l"/><c:tickLblPos val="nextTo"/><c:crossAx val="1"/></c:valAx>
  </c:plotArea>
  <c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend>
</c:chart>
</c:chartSpace>`;

/** SmartArt 预渲染形状树（dsp:drawing）：三个圆角矩形按局部坐标排布，供复用形状绘制管线 */
const PPTX_DGM_DRAWING = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<dsp:drawing xmlns:dsp="http://schemas.microsoft.com/office/drawing/2008/diagram" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <dsp:spTree>
    <dsp:nvGrpSpPr><dsp:cNvPr id="0" name=""/><dsp:cNvGrpSpPr/></dsp:nvGrpSpPr>
    <dsp:grpSpPr/>
    <dsp:sp>
      <dsp:nvSpPr><dsp:cNvPr id="1" name="节点 1"/><dsp:cNvSpPr/></dsp:nvSpPr>
      <dsp:spPr><a:xfrm><a:off x="${E(10)}" y="${E(70)}"/><a:ext cx="${E(140)}" cy="${E(130)}"/></a:xfrm><a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="1A6DFF"/></a:solidFill><a:ln w="19050"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:ln></dsp:spPr>
      <dsp:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="zh-CN" sz="1600" b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>收集</a:t></a:r></a:p></dsp:txBody>
    </dsp:sp>
    <dsp:sp>
      <dsp:nvSpPr><dsp:cNvPr id="2" name="节点 2"/><dsp:cNvSpPr/></dsp:nvSpPr>
      <dsp:spPr><a:xfrm><a:off x="${E(190)}" y="${E(70)}"/><a:ext cx="${E(140)}" cy="${E(130)}"/></a:xfrm><a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="F97316"/></a:solidFill><a:ln w="19050"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:ln></dsp:spPr>
      <dsp:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="zh-CN" sz="1600" b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>分析</a:t></a:r></a:p></dsp:txBody>
    </dsp:sp>
    <dsp:sp>
      <dsp:nvSpPr><dsp:cNvPr id="3" name="节点 3"/><dsp:cNvSpPr/></dsp:nvSpPr>
      <dsp:spPr><a:xfrm><a:off x="${E(370)}" y="${E(70)}"/><a:ext cx="${E(140)}" cy="${E(130)}"/></a:xfrm><a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="14B8A6"/></a:solidFill><a:ln w="19050"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:ln></dsp:spPr>
      <dsp:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="zh-CN" sz="1600" b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>规划</a:t></a:r></a:p></dsp:txBody>
    </dsp:sp>
  </dsp:spTree>
</dsp:drawing>`;

const PPTX_DGM_DATA = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <dgm:ptLst>
    <dgm:pt modelId="0" type="doc"><dgm:t><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN"/><a:t>收集</a:t></a:r></a:p></dgm:t></dgm:pt>
    <dgm:pt modelId="1"><dgm:t><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN"/><a:t>分析</a:t></a:r></a:p></dgm:t></dgm:pt>
    <dgm:pt modelId="2"><dgm:t><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN"/><a:t>规划</a:t></a:r></a:p></dgm:t></dgm:pt>
  </dgm:ptLst>
  <dgm:cxnLst/>
</dgm:dataModel>`;

const PPTX_PRESENTATION = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation ${P_NS} saveSubsetFonts="1">
<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
<p:sldIdLst>
  <p:sldId id="256" r:id="rId2"/>
  <p:sldId id="257" r:id="rId3"/>
  <p:sldId id="258" r:id="rId4"/>
  <p:sldId id="259" r:id="rId5"/>
  <p:sldId id="260" r:id="rId6"/>
  <p:sldId id="261" r:id="rId7"/>
  <p:sldId id="262" r:id="rId8"/>
</p:sldIdLst>
<p:sldSz cx="12192000" cy="6858000" type="screen16x9"/>
<p:notesSz cx="6858000" cy="9144000"/>
<p:defaultTextStyle>
  <a:defPPr><a:defRPr lang="zh-CN"/></a:defPPr>
  <a:lvl1pPr algn="l" defTabSz="914400"><a:defRPr sz="1800" kern="1200"><a:solidFill><a:srgbClr val="1E293B"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/></a:defRPr></a:lvl1pPr>
</p:defaultTextStyle>
</p:presentation>`;

const PPTX_PRES_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide3.xml"/>
<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide4.xml"/>
<Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide5.xml"/>
<Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide6.xml"/>
<Relationship Id="rId8" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide7.xml"/>
<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
</Relationships>`;

const PPTX_MASTER_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout2.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`;

const relsXml = items =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${items.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join("\n")}
</Relationships>`;

const PPTX_CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
<Default Extension="emf" ContentType="image/x-emf"/>
<Default Extension="wmf" ContentType="image/x-wmf"/>
<Default Extension="svg" ContentType="image/svg+xml"/>
<Default Extension="pict" ContentType="image/x-pict"/>
<Default Extension="mp4" ContentType="video/mp4"/>
<Default Extension="mp3" ContentType="audio/mpeg"/>
<Default Extension="bin" ContentType="application/vnd.openxmlformats-officedocument.oleObject"/>
<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
<Override PartName="/ppt/slideLayouts/slideLayout2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
<Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
<Override PartName="/ppt/slides/slide3.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
<Override PartName="/ppt/slides/slide4.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
<Override PartName="/ppt/slides/slide5.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
<Override PartName="/ppt/slides/slide6.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
<Override PartName="/ppt/slides/slide7.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
<Override PartName="/ppt/charts/chart1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>
<Override PartName="/ppt/diagrams/data1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.diagramData+xml"/>
<Override PartName="/ppt/diagrams/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.diagramDrawing+xml"/>
</Types>`;

const pptx = zipFiles({
  "[Content_Types].xml": PPTX_CONTENT_TYPES,
  "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`,
  "ppt/presentation.xml": PPTX_PRESENTATION,
  "ppt/_rels/presentation.xml.rels": PPTX_PRES_RELS,
  "ppt/theme/theme1.xml": PPTX_THEME,
  "ppt/slideMasters/slideMaster1.xml": PPTX_MASTER,
  "ppt/slideMasters/_rels/slideMaster1.xml.rels": PPTX_MASTER_RELS,
  "ppt/slideLayouts/slideLayout1.xml": PPTX_LAYOUT_TITLE,
  "ppt/slideLayouts/slideLayout2.xml": PPTX_LAYOUT_CONTENT,
  "ppt/slideLayouts/_rels/slideLayout1.xml.rels": relsXml([["rId1", "slideMaster", "../slideMasters/slideMaster1.xml"]]),
  "ppt/slideLayouts/_rels/slideLayout2.xml.rels": relsXml([["rId1", "slideMaster", "../slideMasters/slideMaster1.xml"]]),
  "ppt/slides/slide1.xml": PPTX_SLIDE1,
  "ppt/slides/_rels/slide1.xml.rels": relsXml([["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"]]),
  "ppt/slides/slide2.xml": PPTX_SLIDE2,
  "ppt/slides/_rels/slide2.xml.rels": relsXml([["rId1", "slideLayout", "../slideLayouts/slideLayout2.xml"]]),
  "ppt/slides/slide3.xml": PPTX_SLIDE3,
  "ppt/slides/_rels/slide3.xml.rels": relsXml([["rId1", "slideLayout", "../slideLayouts/slideLayout2.xml"]]),
  "ppt/slides/slide4.xml": PPTX_SLIDE4,
  "ppt/slides/_rels/slide4.xml.rels": relsXml([
    ["rId1", "slideLayout", "../slideLayouts/slideLayout2.xml"],
    ["rId2", "image", "../media/image1.png"],
    ["rId3", "image", "../media/image2.emf"],
    ["rId4", "image", "../media/image3.wmf"],
    ["rId5", "image", "../media/image4.svg"]
  ]),
  "ppt/slides/slide5.xml": PPTX_SLIDE5,
  "ppt/slides/_rels/slide5.xml.rels": relsXml([
    ["rId1", "slideLayout", "../slideLayouts/slideLayout2.xml"],
    ["rId3", "chart", "../charts/chart1.xml"],
    ["rId4", "diagramData", "../diagrams/data1.xml"],
    ["rId8", "diagramDrawing", "../diagrams/drawing1.xml"]
  ]),
  "ppt/charts/chart1.xml": PPTX_CHART1,
  "ppt/diagrams/data1.xml": PPTX_DGM_DATA,
  "ppt/diagrams/drawing1.xml": PPTX_DGM_DRAWING,
  "ppt/slides/slide6.xml": PPTX_SLIDE6,
  "ppt/slides/_rels/slide6.xml.rels": relsXml([
    ["rId1", "slideLayout", "../slideLayouts/slideLayout2.xml"],
    ["rId2", "image", "../media/image1.png"],
    ["rId3", "video", "../media/media1.mp4"],
    ["rId4", "audio", "../media/media2.mp3"],
    ["rId5", "image", "../media/image5.png"],
    ["rId6", "image", "../media/image2.emf"],
    ["rId7", "oleObject", "../embeddings/oleObject1.bin"]
  ]),
  "ppt/slides/slide7.xml": PPTX_SLIDE7,
  "ppt/slides/_rels/slide7.xml.rels": relsXml([
    ["rId1", "slideLayout", "../slideLayouts/slideLayout2.xml"],
    ["rId2", "image", "../media/image6.pict"]
  ]),
  "ppt/media/image1.png": SLIDE_PNG,
  "ppt/media/image2.emf": EMF_IMAGE,
  "ppt/media/image3.wmf": WMF_IMAGE,
  "ppt/media/image4.svg": SVG_IMAGE,
  "ppt/media/image5.png": makePng(120, 120, (x, y) => ((x >> 4) + (y >> 4)) % 2 ? [30, 109, 255] : [238, 244, 255]),
  "ppt/media/image6.pict": PICT_IMAGE,
  // 阶段 F：最小视频 / 音频占位字节（ftyp 盒 + ID3 头，足以按扩展名/魔数识别）
  "ppt/media/media1.mp4": (() => {
    const b = new Uint8Array(64);
    const ftyp = [0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00, 0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32, 0x6d, 0x70, 0x34, 0x31];
    b.set(ftyp, 0);
    return b;
  })(),
  "ppt/media/media2.mp3": (() => {
    const b = new Uint8Array(64);
    const id3 = [0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
    b.set(id3, 0);
    return b;
  })(),
  // 阶段 F：OLE 占位字节（OLE 复合文档魔数 D0 CF 11 E0，正文为空）
  "ppt/embeddings/oleObject1.bin": (() => {
    const b = new Uint8Array(512);
    b.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
    return b;
  })()
});
writeFileSync(join(outDir, "slide-sample.pptx"), pptx);

/* ───────────────────────── docx ───────────────────────── */

const DOCX_NS =
  `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ` +
  `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ` +
  `xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ` +
  `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ` +
  `xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" ` +
  // 阶段 F：VML 预览（w:object 内 v:shape / v:imagedata）与 OLE 命名空间
  `xmlns:v="urn:schemas-microsoft-com:vml" ` +
  `xmlns:o="urn:schemas-microsoft-com:office:office"`;

const DOCX_CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
<Default Extension="emf" ContentType="image/x-emf"/>
<Default Extension="wmf" ContentType="image/x-wmf"/>
<Default Extension="svg" ContentType="image/svg+xml"/>
<Default Extension="bin" ContentType="application/vnd.openxmlformats-officedocument.oleObject"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>
<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
<Override PartName="/word/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
<Override PartName="/word/charts/chart1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>
</Types>`;

const DOCX_ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

const DOCX_STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${DOCX_NS}>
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
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:keepNext/><w:spacing w:before="200" w:after="100"/><w:outlineLvl w:val="1"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="2F5496"/><w:sz w:val="28"/></w:rPr>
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

const DOCX_NUMBERING = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering ${DOCX_NS}>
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

const DOCX_HEADER = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr ${DOCX_NS}><w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:rPr><w:sz w:val="16"/><w:color w:val="666666"/></w:rPr><w:t>OpenLoom FileViewer 文档样本 · docx</w:t></w:r></w:p></w:hdr>`;

const DOCX_FOOTER = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr ${DOCX_NS}><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:sz w:val="16"/><w:color w:val="666666"/></w:rPr><w:t>本样本由脚本合成，仅用于只读预览演示</w:t></w:r></w:p></w:ftr>`;

const DOCX_DOCUMENT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${DOCX_NS}>
<w:body>
  <w:p>
    <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
    <w:r><w:t>OpenLoom FileViewer 文档预览样例</w:t></w:r>
  </w:p>
  <w:p>
    <w:r><w:rPr><w:b/><w:color w:val="FF0000"/><w:sz w:val="28"/></w:rPr><w:t>直接格式粗体红字</w:t></w:r>
    <w:r><w:t xml:space="preserve"> 普通文字 </w:t></w:r>
    <w:r><w:rPr><w:rStyle w:val="Emph"/></w:rPr><w:t>Emph 字符样式</w:t></w:r>
    <w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:t>上标</w:t></w:r>
    <w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t xml:space="preserve"> 下划线</w:t></w:r>
  </w:p>
  <w:p>
    <w:r><w:t>本样本用于验证 docx 解析与分页渲染，包含列表、表格、图片、图表、页眉页脚与脚注样式。访问 </w:t></w:r>
    <w:hyperlink r:id="rId5"><w:r><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr><w:t>OpenLoom FileViewer 官网</w:t></w:r></w:hyperlink>
    <w:r><w:t> 了解更多。</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>
    <w:r><w:t>支持 docx 与 doc 双格式解析</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>
    <w:r><w:t>流式排版与自动分页，文字可选中复制</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>
    <w:r><w:t>页眉页脚、表格合并与内嵌图片</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr>
    <w:r><w:t>编号列表第一项</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr>
    <w:r><w:t>编号列表第二项</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr>
    <w:r><w:t>编号列表第三项</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:pStyle w:val="Heading2"/><w:pageBreakBefore/></w:pPr>
    <w:r><w:t>第二章 分页与表格</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:jc w:val="both"/><w:ind w:firstLine="420"/><w:spacing w:before="120" w:after="200" w:line="360" w:lineRule="auto"/></w:pPr>
    <w:r><w:t>该段落演示两端对齐、首行缩进与 1.5 倍行距。只读预览库只在浏览器中解析并渲染文档结构，不会修改原始文件；段落文字以 DOM 文本节点呈现，用户可以直接选中并复制所需内容。</w:t></w:r>
  </w:p>
  <w:tbl>
    <w:tblPr>
      <w:tblStyle w:val="TableGrid"/>
      <w:tblW w:w="9000" w:type="dxa"/>
    </w:tblPr>
    <w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>
    <w:tr>
      <w:trPr><w:trHeight w:val="480"/></w:trPr>
      <w:tc>
        <w:tcPr><w:tcW w:w="6000" w:type="dxa"/><w:gridSpan w:val="2"/><w:shd w:val="clear" w:color="auto" w:fill="D9E2F3"/><w:vAlign w:val="center"/></w:tcPr>
        <w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>表头（横向合并两列）</w:t></w:r></w:p>
      </w:tc>
      <w:tc>
        <w:tcPr><w:tcW w:w="3000" w:type="dxa"/><w:vMerge w:val="restart"/><w:shd w:val="clear" w:color="auto" w:fill="F2F6FC"/><w:vAlign w:val="center"/></w:tcPr>
        <w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>纵向合并三行</w:t></w:r></w:p>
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
        <w:tcPr><w:tcW w:w="3000" w:type="dxa"/><w:vMerge/></w:tcPr>
        <w:p/>
      </w:tc>
    </w:tr>
    <w:tr>
      <w:tc>
        <w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>
        <w:p><w:r><w:t>丙</w:t></w:r></w:p>
      </w:tc>
      <w:tc>
        <w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>
        <w:p><w:r><w:t>丁</w:t></w:r></w:p>
      </w:tc>
      <w:tc>
        <w:tcPr><w:tcW w:w="3000" w:type="dxa"/><w:vMerge/></w:tcPr>
        <w:p/>
      </w:tc>
    </w:tr>
  </w:tbl>
  <w:p>
    <w:pPr><w:jc w:val="center"/></w:pPr>
    <w:r>
      <w:drawing>
        <wp:inline distT="0" distB="0" distL="0" distR="0">
          <wp:extent cx="3810000" cy="1524000"/>
          <wp:docPr id="1" name="图片 1" descr="内嵌 PNG 示例图"/>
          <a:graphic>
            <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
              <pic:pic>
                <pic:nvPicPr><pic:cNvPr id="0" name="image1.png"/><pic:cNvPicPr/></pic:nvPicPr>
                <pic:blipFill><a:blip r:embed="rId6"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
                <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="3810000" cy="1524000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
              </pic:pic>
            </a:graphicData>
          </a:graphic>
        </wp:inline>
      </w:drawing>
    </w:r>
  </w:p>
  <w:p>
    <w:pPr><w:jc w:val="center"/></w:pPr>
    <w:r><w:rPr><w:color w:val="64748B"/><w:sz w:val="18"/></w:rPr><w:t>图 1：内嵌 PNG（经 rels 引用进入 assets 表）</w:t></w:r>
  </w:p>
  <w:p>
    <w:r>
      <w:drawing>
        <wp:inline>
          <wp:extent cx="2857500" cy="1714500"/>
          <wp:docPr id="2" name="图表 1" descr="季度销量柱形图"/>
          <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">
            <c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId8"/>
          </a:graphicData></a:graphic>
        </wp:inline>
      </w:drawing>
    </w:r>
    <w:r><w:t xml:space="preserve"> 图 2：柱形图（word/charts/chart1.xml 数据缓存经 paintChart 真实绘制）。</w:t></w:r>
  </w:p>
  <!-- 阶段 F：EMF 矢量图 / SVG 矢量图 inline 图片（各占一段，居中排布） -->
  <w:p>
    <w:pPr><w:jc w:val="center"/></w:pPr>
    <w:r>
      <w:drawing>
        <wp:inline distT="0" distB="0" distL="0" distR="0">
          <wp:extent cx="1828800" cy="914400"/>
          <wp:docPr id="3" name="图片 2" descr="内嵌 EMF 矢量图"/>
          <a:graphic>
            <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
              <pic:pic>
                <pic:nvPicPr><pic:cNvPr id="0" name="image2.emf"/><pic:cNvPicPr/></pic:nvPicPr>
                <pic:blipFill><a:blip r:embed="rId9"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
                <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1828800" cy="914400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
              </pic:pic>
            </a:graphicData>
          </a:graphic>
        </wp:inline>
      </w:drawing>
    </w:r>
  </w:p>
  <w:p>
    <w:pPr><w:jc w:val="center"/></w:pPr>
    <w:r><w:rPr><w:color w:val="64748B"/><w:sz w:val="18"/></w:rPr><w:t>图 3：内嵌 EMF 矢量图（word/media/image2.emf）</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:jc w:val="center"/></w:pPr>
    <w:r>
      <w:drawing>
        <wp:inline distT="0" distB="0" distL="0" distR="0">
          <wp:extent cx="1828800" cy="914400"/>
          <wp:docPr id="4" name="图片 3" descr="内嵌 SVG 矢量图"/>
          <a:graphic>
            <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
              <pic:pic>
                <pic:nvPicPr><pic:cNvPr id="0" name="image3.svg"/><pic:cNvPicPr/></pic:nvPicPr>
                <pic:blipFill><a:blip r:embed="rId10"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
                <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1828800" cy="914400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
              </pic:pic>
            </a:graphicData>
          </a:graphic>
        </wp:inline>
      </w:drawing>
    </w:r>
  </w:p>
  <w:p>
    <w:pPr><w:jc w:val="center"/></w:pPr>
    <w:r><w:rPr><w:color w:val="64748B"/><w:sz w:val="18"/></w:rPr><w:t>图 4：内嵌 SVG 矢量图（word/media/image3.svg）</w:t></w:r>
  </w:p>
  <!-- 阶段 F：w:object 嵌入 OLE 对象，VML 形状 + WMF 预览图 -->
  <w:p>
    <w:r>
      <w:object w:dxaOrig="2400" w:dyaOrig="1200">
        <v:shape id="_x0000_i1025" type="#_x0000_t75" style="width:180pt;height:90pt" o:ole="">
          <v:imagedata r:id="rId11" o:title=""/>
        </v:shape>
        <o:OLEObject Type="Embed" ProgID="Excel.Sheet.12" ShapeID="_x0000_i1025" DrawAspect="Content" ObjectID="_1" r:id="rId12"/>
      </w:object>
      <w:rPr><w:noProof/></w:rPr>
    </w:r>
    <w:r><w:t xml:space="preserve"> 图 5：OLE 嵌入对象预览（Excel.Sheet.12，预览为 word/media/image4.wmf）</w:t></w:r>
  </w:p>
  <w:sectPr>
    <w:headerReference w:type="default" r:id="rId3"/>
    <w:footerReference w:type="default" r:id="rId4"/>
    <w:pgSz w:w="12240" w:h="15840"/>
    <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1800" w:header="720" w:footer="720" w:gutter="0"/>
  </w:sectPr>
</w:body>
</w:document>`;

const DOCX_RELS = relsXml([
  ["rId1", "styles", "styles.xml"],
  ["rId2", "numbering", "numbering.xml"],
  ["rId3", "header", "header1.xml"],
  ["rId4", "footer", "footer1.xml"],
  ["rId5", "hyperlink", "https://example.com/"],
  ["rId6", "image", "media/image1.png"],
  ["rId7", "theme", "theme/theme1.xml"],
  ["rId8", "chart", "charts/chart1.xml"],
  ["rId9", "image", "media/image2.emf"],
  ["rId10", "image", "media/image3.svg"],
  ["rId11", "image", "media/image4.wmf"],
  ["rId12", "oleObject", "embeddings/oleObject1.bin"]
]).replace(
  'Target="https://example.com/"',
  'Target="https://example.com/" TargetMode="External"'
);

const DOCX_THEME = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="OpenLoom FileViewer">
  <a:themeElements>
    <a:clrScheme name="OpenLoom FileViewer">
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

const DOC_SAMPLE_PNG = makePng(560, 240, (x, y, w, h) => {
  const t = x / w;
  const u = y / h;
  let r = 30 + t * 60 + u * 20;
  let g = 110 + u * 90;
  let b = 210 - t * 70;
  if (x % 56 === 0 || y % 56 === 0) {
    r += 14;
    g += 14;
    b += 14;
  }
  const d = Math.hypot(x - w / 2, y - h / 2);
  if (d < 70) {
    r = 250;
    g = 200 + u * 20;
    b = 90;
  } else if (d < 78) {
    r = 255;
    g = 255;
    b = 255;
  }
  return [r, g, b];
});

const DOCX_CHART1 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <c:chart>
    <c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>季度销量柱形图</a:t></a:r></a:p></c:rich></c:tx></c:title>
    <c:plotArea>
      <c:barChart>
        <c:barDir val="col"/><c:grouping val="clustered"/>
        <c:ser>
          <c:idx val="0"/><c:order val="0"/>
          <c:tx><c:strRef><c:f>Sheet1!$B$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>销量</c:v></c:pt></c:strCache></c:strRef></c:tx>
          <c:spPr><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></c:spPr>
          <c:cat><c:strRef><c:f>Sheet1!$A$2:$A$4</c:f><c:strCache><c:ptCount val="3"/><c:pt idx="0"><c:v>一季度</c:v></c:pt><c:pt idx="1"><c:v>二季度</c:v></c:pt><c:pt idx="2"><c:v>三季度</c:v></c:pt></c:strCache></c:strRef></c:cat>
          <c:val><c:numRef><c:f>Sheet1!$B$2:$B$4</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="3"/><c:pt idx="0"><c:v>120</c:v></c:pt><c:pt idx="1"><c:v>180</c:v></c:pt><c:pt idx="2"><c:v>150</c:v></c:pt></c:numCache></c:numRef></c:val>
        </c:ser>
        <c:ser>
          <c:idx val="1"/><c:order val="1"/>
          <c:tx><c:strRef><c:f>Sheet1!$C$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>利润</c:v></c:pt></c:strCache></c:strRef></c:tx>
          <c:spPr><a:solidFill><a:schemeClr val="accent2"/></a:solidFill></c:spPr>
          <c:cat><c:strRef><c:f>Sheet1!$A$2:$A$4</c:f><c:strCache><c:ptCount val="3"/><c:pt idx="0"><c:v>一季度</c:v></c:pt><c:pt idx="1"><c:v>二季度</c:v></c:pt><c:pt idx="2"><c:v>三季度</c:v></c:pt></c:strCache></c:strRef></c:cat>
          <c:val><c:numRef><c:f>Sheet1!$C$2:$C$4</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="3"/><c:pt idx="0"><c:v>30</c:v></c:pt><c:pt idx="1"><c:v>52</c:v></c:pt><c:pt idx="2"><c:v>44</c:v></c:pt></c:numCache></c:numRef></c:val>
        </c:ser>
      </c:barChart>
      <c:catAx><c:axPos val="b"/></c:catAx>
      <c:valAx><c:axPos val="l"/></c:valAx>
    </c:plotArea>
    <c:legend><c:legendPos val="b"/></c:legend>
  </c:chart>
</c:chartSpace>`;

const docx = zipFiles({
  "[Content_Types].xml": DOCX_CONTENT_TYPES,
  "_rels/.rels": DOCX_ROOT_RELS,
  "word/document.xml": DOCX_DOCUMENT,
  "word/_rels/document.xml.rels": DOCX_RELS,
  "word/styles.xml": DOCX_STYLES,
  "word/numbering.xml": DOCX_NUMBERING,
  "word/header1.xml": DOCX_HEADER,
  "word/footer1.xml": DOCX_FOOTER,
  "word/theme/theme1.xml": DOCX_THEME,
  "word/charts/chart1.xml": DOCX_CHART1,
  "word/media/image1.png": DOC_SAMPLE_PNG,
  "word/media/image2.emf": EMF_IMAGE,
  "word/media/image3.svg": SVG_IMAGE,
  "word/media/image4.wmf": WMF_IMAGE,
  // 阶段 F：OLE 占位字节（OLE 复合文档魔数 D0 CF 11 E0）
  "word/embeddings/oleObject1.bin": (() => {
    const b = new Uint8Array(512);
    b.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
    return b;
  })()
});
writeFileSync(join(outDir, "doc-sample.docx"), docx);

/* ───────────────────────── docx 进阶样本（阶段 C） ───────────────────────── */

// DOCX_NS 已含 xmlns:v / xmlns:o（阶段 F），此处仅追加 wps 命名空间
const DOCX_RICH_NS =
  DOCX_NS + ` xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"`;

const DOCX_RICH_CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
<Default Extension="emf" ContentType="image/x-emf"/>
<Default Extension="svg" ContentType="image/svg+xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>
<Override PartName="/word/endnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml"/>
<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>
<Override PartName="/word/header2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>
<Override PartName="/word/header3.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>
<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
<Override PartName="/word/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
</Types>`;

const DOCX_RICH_SETTINGS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings ${DOCX_NS}><w:evenAndOddHeaders/></w:settings>`;

const DOCX_RICH_HEADER1 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr ${DOCX_NS}><w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:rPr><w:sz w:val="16"/><w:color w:val="666666"/></w:rPr><w:t>OpenLoom FileViewer 进阶文档 · 默认页眉（奇数页与第二节）</w:t></w:r></w:p></w:hdr>`;

const DOCX_RICH_HEADER2 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr ${DOCX_NS}><w:p><w:r><w:rPr><w:b/><w:sz w:val="16"/><w:color w:val="2F5597"/></w:rPr><w:t>OpenLoom FileViewer 进阶文档 · 首页页眉（titlePg）</w:t></w:r></w:p></w:hdr>`;

const DOCX_RICH_HEADER3 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr ${DOCX_NS}><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:i/><w:sz w:val="16"/><w:color w:val="7F7F7F"/></w:rPr><w:t>OpenLoom FileViewer 进阶文档 · 偶数页页眉（evenAndOddHeaders）</w:t></w:r></w:p></w:hdr>`;

const DOCX_RICH_FOOTNOTES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:footnotes ${DOCX_NS}>
  <w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>
  <w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>
  <w:footnote w:id="1"><w:p><w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:t>脚注：双栏排版时脚注排在引用所在页的页底，编号取节属性中的 lowerRoman 格式。</w:t></w:r></w:p></w:footnote>
</w:footnotes>`;

const DOCX_RICH_ENDNOTES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:endnotes ${DOCX_NS}>
  <w:endnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:endnote>
  <w:endnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:endnote>
  <w:endnote w:id="1"><w:p><w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:t>尾注：编号取节属性中的 upperLetter 格式，与脚注编号互不干扰。</w:t></w:r></w:p></w:endnote>
</w:endnotes>`;

const richFillPara = i =>
  `<w:p><w:pPr><w:spacing w:after="120"/></w:pPr><w:r><w:t>第 ${i} 段：双栏排版用于期刊、手册与说明书版式，正文按栏宽自动换行，填满当前栏后流入下一栏，两栏排满后进入下一页；本段为脚本合成的示例文字，用于填充版面并验证跨页分栏、分栏符与页眉选择。</w:t></w:r></w:p>`;
const richFillParas = Array.from({ length: 11 }, (_, i) => richFillPara(i + 1)).join("\n");

const richWrapText =
  "绕排说明：这一段文字用于验证浮动对象的方形绕排效果，靠近浮动框的每一行会自动缩短并避开对象所在区域，超过对象高度之后恢复整行宽度继续排版。在只读预览中，绕排只影响文字行的可用宽度，不会改动原始文档的排版数据，用户仍然可以选中并复制这里的全部文字内容，用于核对预览结果是否与原文一致。";

const DOCX_RICH_DOCUMENT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${DOCX_RICH_NS}>
<w:body>
  <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>OpenLoom FileViewer 文档进阶特性</w:t></w:r></w:p>
  <w:p>
    <w:r><w:t xml:space="preserve">本节演示双栏排版、首页不同页眉与脚注尾注：双栏排版在栏宽内自动换行</w:t></w:r>
    <w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="1"/></w:r>
    <w:r><w:t xml:space="preserve">，数据口径说明见尾注</w:t></w:r>
    <w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:endnoteReference w:id="1"/></w:r>
    <w:r><w:t>。</w:t></w:r>
  </w:p>
  <w:p>
    <w:r><w:t>左栏段落：这一段在分栏符处结束，后续文字从右栏顶部重新开始。</w:t></w:r>
    <w:r><w:br w:type="column"/></w:r>
    <w:r><w:t>右栏：分栏符之后的内容排在右栏顶部。</w:t></w:r>
  </w:p>
${richFillParas}
  <w:p><w:pPr><w:sectPr>
    <w:headerReference w:type="default" r:id="rId3"/>
    <w:headerReference w:type="first" r:id="rId13"/>
    <w:headerReference w:type="even" r:id="rId14"/>
    <w:footerReference w:type="default" r:id="rId4"/>
    <w:titlePg/>
    <w:pgSz w:w="11906" w:h="16838"/>
    <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>
    <w:cols w:num="2" w:space="480" w:sep="1"/>
  </w:sectPr></w:pPr></w:p>
  <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>第二节 横向页面：文本框、绕排与表格边框</w:t></w:r></w:p>
  <w:p><w:r><w:t>本页由 nextPage 分节切换为横向页面，下面依次展示外链图片占位、DrawingML 内联文本框、浮动文本框绕排、VML 文本框、浮动图片绕排与逐格边框表格。</w:t></w:r></w:p>
  <w:p><w:r><w:t>外链图片（离线环境按加载失败占位展示）：</w:t></w:r></w:p>
  <w:p><w:r><w:drawing>
    <wp:inline distT="0" distB="0" distL="0" distR="0">
      <wp:extent cx="1905000" cy="952500"/>
      <wp:docPr id="205" name="外链图片" descr="外链图片示例"/>
      <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
        <pic:pic>
          <pic:nvPicPr><pic:cNvPr id="205" name="external.png"/><pic:cNvPicPr/></pic:nvPicPr>
          <pic:blipFill><a:blip r:link="rId11"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
          <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1905000" cy="952500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
        </pic:pic>
      </a:graphicData></a:graphic>
    </wp:inline>
  </w:drawing></w:r></w:p>
  <w:p><w:r><w:drawing>
    <wp:inline distT="0" distB="0" distL="0" distR="0">
      <wp:extent cx="2286000" cy="857250"/>
      <wp:docPr id="101" name="文本框 1" descr="DrawingML 内联文本框"/>
      <a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">
        <wps:wsp>
          <wps:cNvSpPr txBox="1"/>
          <wps:spPr>
            <a:xfrm><a:off x="0" y="0"/><a:ext cx="2286000" cy="857250"/></a:xfrm>
            <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
            <a:solidFill><a:srgbClr val="FFF2CC"/></a:solidFill>
            <a:ln w="19050"><a:solidFill><a:srgbClr val="C00000"/></a:solidFill></a:ln>
          </wps:spPr>
          <wps:txbx><w:txbxContent><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>DrawingML 内联文本框</w:t></w:r></w:p><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:t>填充 FFF2CC · 边框 C00000</w:t></w:r></w:p></w:txbxContent></wps:txbx>
          <wps:bodyPr rot="0" anchor="ctr" lIns="91440" tIns="45720" rIns="91440" bIns="45720"/>
        </wps:wsp>
      </a:graphicData></a:graphic>
    </wp:inline>
  </w:drawing></w:r></w:p>
  <w:p>
    <w:r><w:t>浮动文本框（方形绕排）：</w:t></w:r>
    <w:r><w:drawing>
      <wp:anchor distT="114300" distB="114300" distL="114300" distR="114300" simplePos="0" relativeHeight="2" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">
        <wp:simplePos x="0" y="0"/>
        <wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>
        <wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>
        <wp:extent cx="2286000" cy="857250"/>
        <wp:wrapSquare wrapText="bothSides"/>
        <wp:docPr id="201" name="浮动文本框" descr="浮动文本框（方形绕排）"/>
        <a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">
          <wps:wsp>
            <wps:cNvSpPr txBox="1"/>
            <wps:spPr>
              <a:xfrm><a:off x="0" y="0"/><a:ext cx="2286000" cy="857250"/></a:xfrm>
              <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
              <a:solidFill><a:srgbClr val="E2EFDA"/></a:solidFill>
              <a:ln w="12700"><a:solidFill><a:srgbClr val="548235"/></a:solidFill></a:ln>
            </wps:spPr>
            <wps:txbx><w:txbxContent><w:p><w:r><w:t>浮动文本框：方形绕排，右侧文字自动避让</w:t></w:r></w:p></w:txbxContent></wps:txbx>
            <wps:bodyPr rot="0" anchor="ctr" lIns="91440" tIns="45720" rIns="91440" bIns="45720"/>
          </wps:wsp>
        </a:graphicData></a:graphic>
      </wp:anchor>
    </w:drawing></w:r>
  </w:p>
  <w:p><w:r><w:t>${richWrapText}</w:t></w:r></w:p>
  <w:p>
    <w:r><w:t xml:space="preserve">旧式 VML 文本框：</w:t></w:r>
    <w:r><w:pict>
      <v:shape style="width:150pt;height:48pt" fillcolor="#DDEBF7" stroked="t" strokecolor="#2F5597">
        <v:textbox inset="4pt,6pt,4pt,6pt">
          <w:txbxContent><w:p><w:r><w:t>VML 文本框（旧格式兼容）</w:t></w:r></w:p></w:txbxContent>
        </v:textbox>
      </v:shape>
    </w:pict></w:r>
  </w:p>
  <w:p>
    <w:r><w:t>浮动图片（方形绕排）：</w:t></w:r>
    <w:r><w:drawing>
      <wp:anchor distT="114300" distB="114300" distL="114300" distR="114300" simplePos="0" relativeHeight="3" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">
        <wp:simplePos x="0" y="0"/>
        <wp:positionH relativeFrom="column"><wp:posOffset>3200400</wp:posOffset></wp:positionH>
        <wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>
        <wp:extent cx="1828800" cy="685800"/>
        <wp:wrapSquare wrapText="bothSides"/>
        <wp:docPr id="202" name="浮动图片" descr="浮动图片（方形绕排）"/>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
          <pic:pic>
            <pic:nvPicPr><pic:cNvPr id="202" name="image1.png"/><pic:cNvPicPr/></pic:nvPicPr>
            <pic:blipFill><a:blip r:embed="rId6"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
            <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1828800" cy="685800"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
          </pic:pic>
        </a:graphicData></a:graphic>
      </wp:anchor>
    </w:drawing></w:r>
  </w:p>
  <w:p><w:r><w:t>${richWrapText}</w:t></w:r></w:p>
  <w:tbl>
    <w:tblPr>
      <w:tblW w:w="9000" w:type="dxa"/>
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
    <w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>
    <w:tr>
      <w:tc>
        <w:tcPr>
          <w:tcW w:w="3000" w:type="dxa"/>
          <w:tcBorders>
            <w:top w:val="single" w:sz="12" w:space="0" w:color="2F5597"/>
            <w:bottom w:val="single" w:sz="6" w:space="0" w:color="2F5597"/>
            <w:tl2br w:val="single" w:sz="8" w:space="0" w:color="C00000"/>
          </w:tcBorders>
          <w:shd w:val="clear" w:color="auto" w:fill="F2F6FC"/>
        </w:tcPr>
        <w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>斜线表头</w:t></w:r></w:p>
      </w:tc>
      <w:tc>
        <w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>
        <w:p><w:r><w:t>单元格二</w:t></w:r></w:p>
      </w:tc>
      <w:tc>
        <w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>
        <w:p><w:r><w:t>单元格三</w:t></w:r></w:p>
      </w:tc>
    </w:tr>
    <w:tr>
      <w:tc>
        <w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>
        <w:p><w:r><w:t>逐格边框</w:t></w:r></w:p>
      </w:tc>
      <w:tc>
        <w:tcPr><w:tcW w:w="3000" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="FFF2CC"/></w:tcPr>
        <w:p><w:r><w:t>单元格底纹</w:t></w:r></w:p>
      </w:tc>
      <w:tc>
        <w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>
        <w:p><w:r><w:t>普通单元格</w:t></w:r></w:p>
      </w:tc>
    </w:tr>
  </w:tbl>
  <!-- 阶段 F：EMF 与 SVG 矢量图 inline 段落（置于末尾 sectPr 之前） -->
  <w:p>
    <w:r>
      <w:drawing>
        <wp:inline distT="0" distB="0" distL="0" distR="0">
          <wp:extent cx="1828800" cy="914400"/>
          <wp:docPr id="203" name="EMF 矢量图" descr="进阶样本内嵌 EMF 矢量图"/>
          <a:graphic>
            <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
              <pic:pic>
                <pic:nvPicPr><pic:cNvPr id="0" name="image2.emf"/><pic:cNvPicPr/></pic:nvPicPr>
                <pic:blipFill><a:blip r:embed="rId15"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
                <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1828800" cy="914400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
              </pic:pic>
            </a:graphicData>
          </a:graphic>
        </wp:inline>
      </w:drawing>
    </w:r>
    <w:r><w:t xml:space="preserve"> 阶段 F：EMF 矢量图（word/media/image2.emf）</w:t></w:r>
  </w:p>
  <w:p>
    <w:r>
      <w:drawing>
        <wp:inline distT="0" distB="0" distL="0" distR="0">
          <wp:extent cx="1828800" cy="914400"/>
          <wp:docPr id="204" name="SVG 矢量图" descr="进阶样本内嵌 SVG 矢量图"/>
          <a:graphic>
            <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
              <pic:pic>
                <pic:nvPicPr><pic:cNvPr id="0" name="image3.svg"/><pic:cNvPicPr/></pic:nvPicPr>
                <pic:blipFill><a:blip r:embed="rId16"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
                <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1828800" cy="914400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
              </pic:pic>
            </a:graphicData>
          </a:graphic>
        </wp:inline>
      </w:drawing>
    </w:r>
    <w:r><w:t xml:space="preserve"> 阶段 F：SVG 矢量图（word/media/image3.svg）</w:t></w:r>
  </w:p>
  <w:sectPr>
    <w:headerReference w:type="default" r:id="rId3"/>
    <w:headerReference w:type="first" r:id="rId3"/>
    <w:headerReference w:type="even" r:id="rId3"/>
    <w:footerReference w:type="default" r:id="rId4"/>
    <w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>
    <w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="720" w:footer="720" w:gutter="0"/>
    <w:cols w:space="720"/>
    <w:footnotePr><w:numFmt w:val="lowerRoman"/></w:footnotePr>
    <w:endnotePr><w:numFmt w:val="upperLetter"/></w:endnotePr>
  </w:sectPr>
</w:body>
</w:document>`;

const DOCX_RICH_RELS = relsXml([
  ["rId1", "styles", "styles.xml"],
  ["rId2", "numbering", "numbering.xml"],
  ["rId3", "header", "header1.xml"],
  ["rId4", "footer", "footer1.xml"],
  ["rId6", "image", "media/image1.png"],
  ["rId7", "theme", "theme/theme1.xml"],
  ["rId8", "footnotes", "footnotes.xml"],
  ["rId9", "endnotes", "endnotes.xml"],
  ["rId11", "image", "https://example.com/openloom-fileviewer-sample.png"],
  ["rId13", "header", "header2.xml"],
  ["rId14", "header", "header3.xml"],
  ["rId15", "image", "media/image2.emf"],
  ["rId16", "image", "media/image3.svg"]
]).replace(
  'Target="https://example.com/openloom-fileviewer-sample.png"',
  'Target="https://example.com/openloom-fileviewer-sample.png" TargetMode="External"'
);

const docRich = zipFiles({
  "[Content_Types].xml": DOCX_RICH_CONTENT_TYPES,
  "_rels/.rels": DOCX_ROOT_RELS,
  "word/document.xml": DOCX_RICH_DOCUMENT,
  "word/_rels/document.xml.rels": DOCX_RICH_RELS,
  "word/styles.xml": DOCX_STYLES,
  "word/numbering.xml": DOCX_NUMBERING,
  "word/settings.xml": DOCX_RICH_SETTINGS,
  "word/footnotes.xml": DOCX_RICH_FOOTNOTES,
  "word/endnotes.xml": DOCX_RICH_ENDNOTES,
  "word/header1.xml": DOCX_RICH_HEADER1,
  "word/header2.xml": DOCX_RICH_HEADER2,
  "word/header3.xml": DOCX_RICH_HEADER3,
  "word/footer1.xml": DOCX_FOOTER,
  "word/theme/theme1.xml": DOCX_THEME,
  "word/media/image1.png": DOC_SAMPLE_PNG,
  "word/media/image2.emf": EMF_IMAGE,
  "word/media/image3.svg": SVG_IMAGE
});
writeFileSync(join(outDir, "doc-rich.docx"), docRich);

/* ───────────────────────── doc（Word 97 二进制） ───────────────────────── */

/** 最小 CFB 写入器（与 test-utils/cfb-writer.ts 等价，支持 mini stream 与常规扇区） */
function buildCfb(streams) {
  const SECTOR = 512;
  const MINI = 64;
  const ENDOFCHAIN = 0xfffffffe;
  const FREESECT = 0xffffffff;
  const FATSECT = 0xfffffffd;
  const dirEntryCount = streams.length + 1;
  const dirSectorCount = Math.ceil(dirEntryCount / 4);

  const miniStreams = streams.filter(s => s.data.length > 0 && s.data.length < 4096);
  const bigStreams = streams.filter(s => s.data.length >= 4096);

  let miniSectorNext = 0;
  const miniFat = [];
  const miniChains = new Map();
  for (const s of miniStreams) {
    const count = Math.ceil(s.data.length / MINI);
    const start = miniSectorNext;
    for (let i = 0; i < count; i++) miniFat[start + i] = i === count - 1 ? ENDOFCHAIN : start + i + 1;
    miniChains.set(s.name, { start, count });
    miniSectorNext += count;
  }
  const miniContainerSize = miniSectorNext * MINI;
  const miniContainerSectorCount = Math.ceil(miniContainerSize / SECTOR);
  const miniFatSectorCount = miniFat.length > 0 ? Math.ceil((miniFat.length * 4) / SECTOR) : 0;

  const dirStart = 1;
  const miniFatStart = dirStart + dirSectorCount;
  const containerStart = miniFatStart + miniFatSectorCount;
  let nextSector = containerStart + miniContainerSectorCount;

  const bigChains = new Map();
  for (const s of bigStreams) {
    const count = Math.ceil(s.data.length / SECTOR);
    bigChains.set(s.name, { start: nextSector, count });
    nextSector += count;
  }
  const totalSectors = nextSector;
  if (totalSectors > 128) throw new Error("buildCfb: 样本过大（最多 127 个扇区）");

  const sectors = [];
  for (let i = 0; i < totalSectors; i++) sectors.push(new Uint8Array(SECTOR));

  const fat = new Uint32Array(128).fill(FREESECT);
  fat[0] = FATSECT;
  for (let i = 0; i < dirSectorCount; i++) fat[dirStart + i] = i === dirSectorCount - 1 ? ENDOFCHAIN : dirStart + i + 1;
  for (let i = 0; i < miniFatSectorCount; i++) fat[miniFatStart + i] = i === miniFatSectorCount - 1 ? ENDOFCHAIN : miniFatStart + i + 1;
  for (let i = 0; i < miniContainerSectorCount; i++) fat[containerStart + i] = i === miniContainerSectorCount - 1 ? ENDOFCHAIN : containerStart + i + 1;
  for (const chain of bigChains.values()) {
    for (let i = 0; i < chain.count; i++) fat[chain.start + i] = i === chain.count - 1 ? ENDOFCHAIN : chain.start + i + 1;
  }
  const fatView = new DataView(sectors[0].buffer);
  for (let i = 0; i < 128; i++) fatView.setUint32(i * 4, fat[i], true);

  const dirBytes = new Uint8Array(dirSectorCount * SECTOR);
  const dirView = new DataView(dirBytes.buffer);
  const writeEntry = (index, name, type, startSector, size) => {
    const off = index * 128;
    for (let i = 0; i < name.length; i++) dirView.setUint16(off + i * 2, name.charCodeAt(i), true);
    dirView.setUint16(off + 64, (name.length + 1) * 2, true);
    dirBytes[off + 66] = type;
    dirBytes[off + 67] = 1;
    dirView.setUint32(off + 68, 0xffffffff, true);
    dirView.setUint32(off + 72, 0xffffffff, true);
    dirView.setUint32(off + 76, 0xffffffff, true);
    dirView.setUint32(off + 116, startSector, true);
    dirView.setUint32(off + 120, size, true);
    dirView.setUint32(off + 124, 0, true);
  };
  writeEntry(0, "Root Entry", 5, miniContainerSectorCount > 0 ? containerStart : ENDOFCHAIN, miniContainerSize);
  streams.forEach((s, i) => {
    const chain = bigChains.get(s.name) ?? miniChains.get(s.name);
    writeEntry(i + 1, s.name, 2, chain ? chain.start : ENDOFCHAIN, s.data.length);
  });
  for (let i = 0; i < dirSectorCount; i++) sectors[dirStart + i].set(dirBytes.subarray(i * SECTOR, (i + 1) * SECTOR));

  if (miniFatSectorCount > 0) {
    for (let i = 0; i < miniFatSectorCount; i++) {
      const view = new DataView(sectors[miniFatStart + i].buffer);
      for (let k = 0; k < 128; k++) {
        const idx = i * 128 + k;
        view.setUint32(k * 4, idx < miniFat.length ? miniFat[idx] : FREESECT, true);
      }
    }
  }
  if (miniContainerSectorCount > 0) {
    for (const s of miniStreams) {
      const chain = miniChains.get(s.name);
      for (let i = 0; i < chain.count; i++) {
        const byteOff = (chain.start + i) * MINI;
        const sectorIdx = containerStart + Math.floor(byteOff / SECTOR);
        const inSector = byteOff % SECTOR;
        const chunk = s.data.subarray(i * MINI, Math.min(s.data.length, (i + 1) * MINI));
        sectors[sectorIdx].set(chunk, inSector);
      }
    }
  }
  for (const s of bigStreams) {
    const chain = bigChains.get(s.name);
    for (let i = 0; i < chain.count; i++) {
      const chunk = s.data.subarray(i * SECTOR, Math.min(s.data.length, (i + 1) * SECTOR));
      sectors[chain.start + i].set(chunk);
    }
  }

  const header = new Uint8Array(512);
  const hv = new DataView(header.buffer);
  header.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  hv.setUint16(0x18, 0x003e, true);
  hv.setUint16(0x1a, 0x0003, true);
  hv.setUint16(0x1c, 0xfffe, true);
  hv.setUint16(0x1e, 9, true);
  hv.setUint16(0x20, 6, true);
  hv.setUint32(0x28, 0, true);
  hv.setUint32(0x2c, 1, true);
  hv.setUint32(0x30, dirStart, true);
  hv.setUint32(0x38, 4096, true);
  hv.setUint32(0x3c, miniFatSectorCount > 0 ? miniFatStart : ENDOFCHAIN, true);
  hv.setUint32(0x40, miniFatSectorCount, true);
  hv.setUint32(0x44, ENDOFCHAIN, true);
  hv.setUint32(0x48, 0, true);
  for (let i = 0; i < 109; i++) hv.setUint32(0x4c + i * 4, i === 0 ? 0 : FREESECT, true);

  const out = new Uint8Array(512 + totalSectors * SECTOR);
  out.set(header, 0);
  for (let i = 0; i < totalSectors; i++) out.set(sectors[i], 512 + i * SECTOR);
  return out;
}

const w16le = (b, o, v) => {
  b[o] = v & 0xff;
  b[o + 1] = (v >>> 8) & 0xff;
};
const w32le = (b, o, v) => {
  b[o] = v & 0xff;
  b[o + 1] = (v >>> 8) & 0xff;
  b[o + 2] = (v >>> 16) & 0xff;
  b[o + 3] = (v >>> 24) & 0xff;
};
const sprm1 = (sprm, v) => [sprm & 0xff, (sprm >> 8) & 0xff, v & 0xff];
const sprm2 = (sprm, v) => [sprm & 0xff, (sprm >> 8) & 0xff, v & 0xff, (v >>> 8) & 0xff];
const sprm4 = (sprm, bytes) => [sprm & 0xff, (sprm >> 8) & 0xff, ...bytes];
const sprmVar = (sprm, data) => [sprm & 0xff, (sprm >> 8) & 0xff, data.length, ...data];
const sprmBytes = parts => Uint8Array.from(parts.flat());

/** 构造 Word97 .doc 全特性样本字节（新布局：FIB 0x000–0x3FF、FKP 多页、SEPX 固定槽 0x3000） */
function buildDocSample() {
  const u16 = v => [v & 0xff, (v >>> 8) & 0xff];
  const u32 = v => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
  const utf16 = text => {
    const out = new Uint8Array(text.length * 2);
    for (let i = 0; i < text.length; i++) w16le(out, i * 2, text.charCodeAt(i));
    return out;
  };
  const W_SEPX_BASE = 0x3000;

  /* ── 1. 结构构造辅助 ── */
  const makeSttbfFfn = fonts => {
    const out = [...u16(fonts.length), 0, 0];
    for (const f of fonts) {
      const nameBytes = Array.from(utf16(f.name));
      const altBytes = f.alt ? Array.from(utf16(f.alt)) : [];
      const ixchSzAlt = f.alt ? f.name.length + 1 : 0;
      const ffn = [
        0,
        ...u16(400),
        f.chs ?? 0,
        ixchSzAlt,
        ...new Array(10).fill(0),
        ...new Array(24).fill(0),
        ...nameBytes,
        0,
        0,
        ...(f.alt ? [...altBytes, 0, 0] : [])
      ];
      out.push(ffn.length, ...ffn);
    }
    return Uint8Array.from(out);
  };

  const makeStd = o => {
    const stdf = new Uint8Array(10);
    w16le(stdf, 0, o.sti & 0x0fff);
    w16le(stdf, 2, (o.stk & 0xf) | ((o.istdBase & 0xfff) << 4));
    const cupx = o.stk === 1 ? 2 : 1;
    w16le(stdf, 4, (cupx & 0xf) | (((o.istdNext ?? 0) & 0xfff) << 4));
    const nameBytes = Array.from(utf16(o.name));
    const parts = [...stdf, ...u16(o.name.length), ...nameBytes, 0, 0];
    if (o.stk === 1) {
      const pb = [0, 0, ...(o.papx ?? [])];
      parts.push(...u16(pb.length), ...pb);
      if (parts.length & 1) parts.push(0);
    }
    const chb = [...(o.chpx ?? [])];
    parts.push(...u16(chb.length), ...chb);
    if (parts.length & 1) parts.push(0);
    return Uint8Array.from(parts);
  };

  const makeStsh = (styles, ftc, cstd = 15) => {
    const stshi = new Uint8Array(18);
    w16le(stshi, 0, cstd);
    w16le(stshi, 2, 10);
    w16le(stshi, 4, 0x0001);
    w16le(stshi, 6, 0x0100);
    w16le(stshi, 8, 15);
    w16le(stshi, 10, 0);
    w16le(stshi, 12, ftc[0]);
    w16le(stshi, 14, ftc[1]);
    w16le(stshi, 16, ftc[2]);
    const out = [...u16(18), ...stshi];
    for (let i = 0; i < cstd; i++) {
      const s = styles[i];
      if (!s) {
        out.push(0, 0);
        continue;
      }
      out.push(...u16(s.length), ...s);
      if (out.length & 1) out.push(0);
    }
    return Uint8Array.from(out);
  };

  const makeLvl = o => {
    const head = new Uint8Array(28);
    w32le(head, 0, o.start);
    head[4] = o.nfc;
    head[5] = o.jc ?? 0;
    const rgb = o.rgbxch ?? [];
    for (let i = 0; i < 9; i++) head[6 + i] = rgb[i] ?? 0;
    head[15] = 0;
    const papx = o.papx ?? [];
    const chpx = o.chpx ?? [];
    head[24] = chpx.length;
    head[25] = papx.length;
    const x = utf16(o.xst);
    const out = new Uint8Array(28 + papx.length + chpx.length + 2 + x.length);
    out.set(head, 0);
    out.set(Uint8Array.from(papx), 28);
    out.set(Uint8Array.from(chpx), 28 + papx.length);
    w16le(out, 28 + papx.length + chpx.length, o.xst.length);
    out.set(x, 30 + papx.length + chpx.length);
    return out;
  };

  const makePlfLst = items => {
    const n = items.length;
    const headLen = 2 + n * 28;
    const dataLen = items.reduce((a, it) => a + it.levels.reduce((x, l) => x + l.length, 0), 0);
    const out = new Uint8Array(headLen + dataLen);
    w16le(out, 0, n);
    items.forEach((it, i) => {
      const off = 2 + i * 28;
      w32le(out, off, it.lsid);
      out[off + 26] = 0;
    });
    let p = headLen;
    for (const it of items) {
      for (const l of it.levels) {
        out.set(l, p);
        p += l.length;
      }
    }
    return out;
  };

  const makePlfLfo = items => {
    const m = items.length;
    const lfoLen = m * 16;
    let dataLen = 0;
    for (const it of items) dataLen += 4 + it.overrides.length * 8;
    const out = new Uint8Array(4 + lfoLen + dataLen);
    w32le(out, 0, m);
    items.forEach((it, i) => {
      const off = 4 + i * 16;
      w32le(out, off, it.lsid);
      out[off + 12] = it.overrides.length;
    });
    let p = 4 + lfoLen;
    for (const it of items) {
      w32le(out, p, 0);
      p += 4;
      for (const ov of it.overrides) {
        w32le(out, p, ov.startAt);
        w32le(out, p + 4, (ov.iLvl & 0x0f) | 0x10);
        p += 8;
      }
    }
    return out;
  };

  const plcFromCps = cps => {
    const out = new Uint8Array(cps.length * 4);
    cps.forEach((cp, i) => w32le(out, i * 4, cp));
    return out;
  };

  const makeNoteRefPlc = refs => {
    const n = refs.length;
    const out = new Uint8Array(4 * (n + 1) + 2 * n);
    refs.forEach((r, i) => w32le(out, i * 4, r.cp));
    w32le(out, n * 4, refs[n - 1].cp + 1);
    refs.forEach((r, i) => w16le(out, (n + 1) * 4 + i * 2, r.idx));
    return out;
  };

  const NIL_BRC80 = [0xff, 0xff, 0xff, 0xff];
  const brc80 = (dpt, brcType, ico) => [dpt, brcType, ico, 0];
  const brc8 = (r, g, b, dpt, brcType) => [r, g, b, 0, dpt, brcType, 0, 0];
  const shd80v = (back, ipat = 1) => ((back & 0x1f) << 5) | ((ipat & 0x3f) << 10);
  const tc80 = o => {
    const grf = (o.horz ?? 0) | ((o.vert ?? 0) << 5) | ((o.valign ?? 0) << 7);
    return [
      ...u16(grf),
      ...u16(o.width ?? 2880),
      ...(o.borders?.top ?? NIL_BRC80),
      ...(o.borders?.left ?? NIL_BRC80),
      ...(o.borders?.bottom ?? NIL_BRC80),
      ...(o.borders?.right ?? NIL_BRC80)
    ];
  };
  const tdefTable = (widthsTw, tcs) => {
    const itc = widthsTw.length;
    const centers = [0];
    for (const w of widthsTw) centers.push(centers[centers.length - 1] + w);
    const data = [itc];
    for (const c of centers) data.push(...u16(c));
    for (const tc of tcs) data.push(...tc);
    return [...u16(data.length), ...data];
  };

  /* ── 2. 正文文本与属性（按 cp 顺序累积） ── */
  let mainText = "";
  const chpx = [];
  const papx = [];

  const seg = (content, marker, pGrp, istd = 0, cGrp = null) => {
    const startCp = mainText.length;
    mainText += content;
    mainText += marker;
    const endCp = mainText.length;
    papx.push({ startCp, endCp, grpprl: pGrp, istd });
    chpx.push({ startCp, endCp, grpprl: cGrp });
  };
  const runs = (rs, opt = {}) => {
    const startCp = mainText.length;
    const cps = [];
    for (const r of rs) {
      cps.push(mainText.length);
      mainText += r.text;
      chpx.push({ startCp: cps[cps.length - 1], endCp: mainText.length, grpprl: r.ch ?? null });
    }
    const mStart = mainText.length;
    mainText += "\r";
    const endCp = mainText.length;
    const lastCh = chpx[chpx.length - 1];
    if (lastCh && lastCh.endCp === mStart) lastCh.endCp = endCp;
    else chpx.push({ startCp: mStart, endCp, grpprl: null });
    papx.push({ startCp, endCp, grpprl: opt.papx ?? null, istd: opt.istd ?? 0 });
    return cps;
  };
  const cell = (content, pGrp) => seg(content, "\u0007", pGrp, 0, null);
  const ttp = pGrp => seg("", "\u0007", pGrp, 0, null);

  /* ── 3. 字符/段落属性 sprms 与图片数据 ── */
  const CF_BOLD = sprmBytes([sprm1(0x0835, 1)]);
  const CF_STRIKE = sprmBytes([sprm1(0x0837, 1)]);
  const CF_UNDERLINE = sprmBytes([sprm1(0x2a3e, 1)]);
  const CF_EMPH = sprmBytes([sprm2(0x4a30, 2)]); // 字符样式「强调」：斜体蓝
  const CF_ARIAL = sprmBytes([sprm2(0x4a4f, 2)]); // CRgFtc0 → Arial
  const pJustify = sprmBytes([
    sprm1(0x2461, 3), // PJc 两端对齐
    sprm2(0x840f, 0),
    sprm2(0x8411, 420), // 首行缩进 420 twips
    sprm2(0xa413, 120), // 段前 6pt
    sprm2(0xa414, 200), // 段后 10pt
    sprm4(0x6412, [104, 1, 1, 0]) // dyaLine=360, fMultLine=1 → 1.5 倍
  ]);
  const pFixedLine = sprmBytes([sprm4(0x6412, [0x20, 0xfe, 0, 0])]); // -480 → 固定 24pt
  const pList = (ilvl, ilfo) => sprmBytes([sprm2(0x460b, ilfo), sprm1(0x260a, ilvl)]);
  const pBoxShade = sprmBytes([
    sprm2(0xa413, 240), // 段前 12pt，与上方列表拉开
    sprm2(0xa414, 240), // 段后 12pt，与下方表格拉开
    sprmVar(0xc64e, brc8(0, 0, 200, 12, 1)),
    sprmVar(0xc64f, brc8(0, 150, 0, 8, 1)),
    sprmVar(0xc650, brc8(200, 0, 0, 8, 1)),
    sprmVar(0xc651, brc8(120, 120, 120, 8, 1)),
    sprmVar(0xc64d, [0, 0, 0, 0, 0xc0, 0xc0, 0xc0, 0, 1, 0]) // PShd 浅灰 #c0c0c0
  ]);

  const pngMain = makePng(240, 100, (x, y, w, h) => {
    const t = x / w;
    const u = y / h;
    let r = 40 + t * 70 + u * 20;
    let g = 120 + u * 80;
    let b = 210 - t * 60;
    const d = Math.hypot(x - w / 2, y - h / 2);
    if (d < 30) {
      r = 250;
      g = 200;
      b = 90;
    } else if (d < 35) {
      r = 255;
      g = 255;
      b = 255;
    }
    return [r, g, b];
  });
  const pngOle = makePng(200, 80, (x, y, w) => {
    const t = x / w;
    let r = 200 - t * 80;
    let g = 90 + t * 90;
    let b = 120;
    if (x % 40 < 3 || y % 40 < 3) {
      r += 25;
      g += 25;
      b += 25;
    }
    return [r, g, b];
  });

  const PICF_A = 0x0;
  const OLE_OFF = (0x40 + pngMain.length + 0x3f) & ~0x3f;
  const baseDataLen = OLE_OFF + 0x40 + pngOle.length;
  // 阶段 F：Data 流末尾（0x40 对齐）追加 EMF 图片 PICF 与 WMF 预览的 CFOle2 PICF，既有两个块偏移不变
  const EMF_OFF = align4(baseDataLen);
  const WMF_OFF = align4(EMF_OFF + 0x40 + EMF_IMAGE.length);
  const dataLen = WMF_OFF + 0x40 + WMF_IMAGE.length;
  const dataStream = new Uint8Array(dataLen);
  w32le(dataStream, PICF_A, 0x40 + pngMain.length);
  w16le(dataStream, PICF_A + 4, 0x40);
  w16le(dataStream, PICF_A + 22, 2400); // 160px
  w16le(dataStream, PICF_A + 24, 1000); // ≈66.7px
  dataStream.set(pngMain, PICF_A + 0x40);
  w32le(dataStream, OLE_OFF, 0x40 + pngOle.length);
  w16le(dataStream, OLE_OFF + 4, 0x40);
  w16le(dataStream, OLE_OFF + 22, 1800); // 120px
  w16le(dataStream, OLE_OFF + 24, 720); // 48px
  dataStream.set(pngOle, OLE_OFF + 0x40);
  // EMF PICF：dxaGoal=2400（160px）/ dyaGoal=1200（80px）
  w32le(dataStream, EMF_OFF, 0x40 + EMF_IMAGE.length);
  w16le(dataStream, EMF_OFF + 4, 0x40);
  w16le(dataStream, EMF_OFF + 22, 2400);
  w16le(dataStream, EMF_OFF + 24, 1200);
  dataStream.set(EMF_IMAGE, EMF_OFF + 0x40);
  // WMF 预览 CFOle2 PICF：dxaGoal=2400 / dyaGoal=1200
  w32le(dataStream, WMF_OFF, 0x40 + WMF_IMAGE.length);
  w16le(dataStream, WMF_OFF + 4, 0x40);
  w16le(dataStream, WMF_OFF + 22, 2400);
  w16le(dataStream, WMF_OFF + 24, 1200);
  dataStream.set(WMF_IMAGE, WMF_OFF + 0x40);

  /* ── 4. 正文内容 ── */
  // 标题（段落样式 标题 1：居中、粗体 16pt 红）
  runs([{ text: "OpenLoom FileViewer Word 97 文档样例" }], { istd: 1 });

  // 正文混排：两端对齐、首行缩进、1.5 倍行距；粗体/字符样式/字体/下划线/删除线/脚注引用
  const p2 = runs(
    [
      { text: "这是由脚本合成的 " },
      { text: "Word 97 二进制", ch: CF_BOLD },
      { text: " 文档，展示" },
      { text: "样式与字体", ch: CF_EMPH },
      { text: "、" },
      { text: "Arial 字体", ch: CF_ARIAL },
      { text: "、" },
      { text: "下划线", ch: CF_UNDERLINE },
      { text: "与" },
      { text: "删除线", ch: CF_STRIKE },
      { text: "，并附带" },
      { text: "脚注引用" },
      { text: "\u0002" },
      { text: "。" }
    ],
    { papx: pJustify }
  );
  const cpFn1 = p2[12];

  // 手动换行 + 固定行距 24pt
  runs(
    [{ text: "第一行文字" }, { text: "\u000b" }, { text: "手动换行后的第二行" }],
    { papx: pFixedLine }
  );

  // 多级列表（LFO 起始编号覆盖为 5；小写字母 / 项目符号格式）
  runs([{ text: "列表项目一（LFO 起始编号 5）" }], { papx: pList(0, 1) });
  runs([{ text: "列表项目二（连续编号 6）" }], { papx: pList(0, 1) });
  runs([{ text: "子项目（小写字母编号 a）" }], { papx: pList(1, 1) });
  runs([{ text: "符号项（圆点项目符号）" }], { papx: pList(2, 1) });
  runs([{ text: "列表项目三（回到一级编号 7）" }], { papx: pList(0, 1) });
  runs([{ text: "另一个列表实例（独立计数从 1 开始）" }], { papx: pList(0, 2) });

  // 新式段落四边框 + 底纹
  runs([{ text: "本段展示新式段落四边框（8 字节 Brc）与浅灰底纹，以及段前段后间距。" }], {
    papx: pBoxShade
  });

  // 表格 3×3：水平合并表头、垂直合并首列、底纹、逐格边框、行高与表级边框
  const widths = [2880, 2880, 2880];
  const cellPapx = sprmBytes([sprm1(0x2416, 1)]);
  const row0Tcs = [
    tc80({ horz: 1, borders: { bottom: brc80(8, 1, 6) } }),
    tc80({ horz: 2 }),
    tc80({})
  ];
  const row1Tcs = [tc80({ vert: 3, valign: 1 }), tc80({}), tc80({})];
  const row2Tcs = [tc80({ vert: 1 }), tc80({}), tc80({})];
  const tbArr = [
    ...brc80(12, 1, 1),
    ...brc80(12, 1, 1),
    ...brc80(12, 1, 1),
    ...brc80(12, 1, 1),
    ...brc80(6, 1, 15),
    ...brc80(6, 1, 15)
  ];
  const row0Shd = sprmVar(0xd609, [...u16(shd80v(16)), ...u16(0), ...u16(shd80v(7))]);
  const ttp0 = sprmBytes([
    sprm1(0x2416, 1),
    sprm1(0x2417, 1),
    sprm2(0x9407, 360),
    sprmVar(0xd608, tdefTable(widths, row0Tcs)),
    sprmVar(0xd605, tbArr),
    row0Shd
  ]);
  const ttp1 = sprmBytes([
    sprm1(0x2416, 1),
    sprm1(0x2417, 1),
    sprm2(0x9407, 300),
    sprmVar(0xd608, tdefTable(widths, row1Tcs))
  ]);
  const ttp2 = sprmBytes([
    sprm1(0x2416, 1),
    sprm1(0x2417, 1),
    sprmVar(0xd608, tdefTable(widths, row2Tcs))
  ]);
  for (const c of ["合并表头", "", "备注"]) cell(c, cellPapx);
  ttp(ttp0);
  for (const c of ["A", "B1", "C1"]) cell(c, cellPapx);
  ttp(ttp1);
  for (const c of ["", "B2", "C2"]) cell(c, cellPapx);
  ttp(ttp2);

  // 表后普通段落（段前 6pt，与表格拉开）
  runs([{ text: "表格之后的普通段落。" }], { papx: sprmBytes([sprm2(0xa413, 120)]) });

  // PICF（cbHeader=0x40）内嵌 PNG
  runs([
    { text: "下图：Data 流中按 PICF 精确截取的 PNG。" },
    { text: "\u0001", ch: sprmBytes([sprm4(0x6a03, u32(PICF_A))]) }
  ]);
  // OLE 嵌入对象（CFOle2 + 预览图）
  runs([
    { text: "OLE 嵌入对象（CFOle2 + 预览图）：" },
    { text: "\u0001", ch: sprmBytes([sprm4(0x6a03, u32(OLE_OFF)), sprm1(0x080a, 1)]) }
  ]);
  // 阶段 F：EMF PICF 图片与 WMF 预览的 CFOle2 嵌入对象（Data 流末尾）
  runs([
    { text: "阶段 F：EMF 矢量图（PICF 头部 + EMF 记录流）：" },
    { text: "\u0001", ch: sprmBytes([sprm4(0x6a03, u32(EMF_OFF))]) }
  ]);
  runs([
    { text: "阶段 F：OLE 嵌入对象（CFOle2 + WMF 预览图）：" },
    { text: "\u0001", ch: sprmBytes([sprm4(0x6a03, u32(WMF_OFF)), sprm1(0x080a, 1)]) }
  ]);

  // 尾注引用 + 第二个脚注引用
  const pEn = runs([
    { text: "本段包含" },
    { text: "尾注引用" },
    { text: "\u0002" },
    { text: "，对应文末的尾注说明。" }
  ]);
  const cpEn1 = pEn[2];
  const pFn2 = runs([
    { text: "本段包含" },
    { text: "\u0002" },
    { text: "，验证多个脚注编号。" }
  ]);
  const cpFn2 = pFn2[1];

  // 分页符
  runs([{ text: "\u000c" }]);

  // 第 2 节：横向页面 + 不等宽双栏
  const sec2StartCp = mainText.length;
  runs([{ text: "第 2 节 · 横向页面 · 不等宽双栏" }], { istd: 1 });
  runs([
    {
      text: "分栏排版的正文会在各栏之间顺序流动：本节使用横向纸张（A4 横向），并设置左右两栏宽度不相等（左栏 6400 twips、右栏 7000 twips），栏间距 360 twips。"
    }
  ]);
  runs([
    {
      text: "第二段分栏文字：用于观察不等宽双栏下的换行与续排效果。本节页眉继承第一节的默认页眉，页脚则被替换为第二节专有页脚。"
    }
  ]);

  /* ── 5. 脚注 / 尾注 / 页眉页脚子文档 ── */
  const fn1 = "\u0002脚注一：正文中“脚注引用”之后的补充说明。\r\r";
  const fn2 = "\u0002脚注二：第二处引用对应的脚注内容。\r\r";
  const fnText = fn1 + fn2;
  const en1 = "\u0002尾注一：文档末尾的说明文字。\r\r";
  const ednText = en1;
  const hddSec1 = [
    "",
    "OpenLoom FileViewer 页眉 · 默认\r\r",
    "",
    "页脚 · 第 1 节\r\r",
    "首页页眉 · OpenLoom FileViewer\r\r",
    "首页页脚 · OpenLoom FileViewer\r\r"
  ];
  const hddSec2 = ["", "", "", "页脚 · 第 2 节双栏\r\r", "", ""];
  const hddStories = [];
  for (let k = 0; k < 6; k++) hddStories.push("");
  for (const s of [...hddSec1, ...hddSec2]) hddStories.push(s);
  const hddCpsRel = [0];
  let hddText = "";
  for (const st of hddStories) {
    hddText += st;
    hddCpsRel.push(hddText.length);
  }
  hddCpsRel.push(hddText.length);

  const ccpText = mainText.length;
  const ccpFtn = fnText.length;
  const hddBase = ccpText + ccpFtn;
  const ednBase = hddBase + hddText.length;

  /* ── 6. 0Table 数据块与 FIB 注册 ── */
  const chunks = [];
  let chunkTotal = 0;
  const addTableData = data => {
    const fc = 21 + chunkTotal;
    chunks.push(data);
    chunkTotal += data.length;
    return { fc, lcb: data.length };
  };
  const regs = [];
  const reg = (fibOff, r) => regs.push({ off: fibOff, fc: r.fc, lcb: r.lcb });

  // 字体表 SttbfFfn：0 Times New Roman、1 宋体(SimSun)、2 Arial
  reg(
    0x112,
    addTableData(
      makeSttbfFfn([
        { name: "Times New Roman" },
        { name: "宋体", alt: "SimSun", chs: 134 },
        { name: "Arial" }
      ])
    )
  );
  // 样式表 STSH
  const stdNormal = makeStd({
    sti: 0,
    stk: 1,
    istdBase: 0x0fff,
    name: "正文",
    papx: [],
    chpx: sprmBytes([sprm2(0x4a43, 24)])
  });
  const stdHeading1 = makeStd({
    sti: 1,
    stk: 1,
    istdBase: 0,
    name: "标题 1",
    papx: sprmBytes([sprm1(0x2461, 1), sprm2(0xa413, 240), sprm2(0xa414, 120)]),
    chpx: sprmBytes([sprm1(0x0835, 1), sprm2(0x4a43, 32), sprm1(0x2a42, 6)])
  });
  const stdEmph = makeStd({
    sti: 0x0ffe,
    stk: 2,
    istdBase: 0x0fff,
    name: "强调",
    chpx: sprmBytes([sprm1(0x0836, 1), sprm1(0x2a42, 2)])
  });
  reg(0xa2, addTableData(makeStsh([stdNormal, stdHeading1, stdEmph], [0, 1, 0])));

  // 列表：PlfLst（9 级）+ PlfLfo（lfo1 起始覆盖 5；lfo2 共享列表独立计数）
  const lvl0 = makeLvl({
    start: 1,
    nfc: 0,
    rgbxch: [1],
    xst: "\u0000.",
    papx: sprmBytes([sprm2(0x840f, 720), sprm2(0x8411, -360)])
  });
  const lvl1 = makeLvl({
    start: 1,
    nfc: 4,
    rgbxch: [0, 1],
    xst: "\u0000)",
    papx: sprmBytes([sprm2(0x840f, 1440), sprm2(0x8411, -360)])
  });
  const lvl2 = makeLvl({
    start: 1,
    nfc: 23,
    xst: "•",
    papx: sprmBytes([sprm2(0x840f, 2160), sprm2(0x8411, -360)])
  });
  const restLvls = [];
  for (let i = 3; i < 9; i++) {
    const rgb = new Array(9).fill(0);
    rgb[i] = 1;
    restLvls.push(makeLvl({ start: 1, nfc: 0, rgbxch: rgb, xst: "\u0000." }));
  }
  reg(0x2e2, addTableData(makePlfLst([{ lsid: 1, levels: [lvl0, lvl1, lvl2, ...restLvls] }])));
  reg(
    0x2ea,
    addTableData(
      makePlfLfo([
        { lsid: 1, overrides: [{ iLvl: 0, startAt: 5 }] },
        { lsid: 1, overrides: [] }
      ])
    )
  );

  // 脚注 / 尾注 / 页眉页脚 PLC
  reg(0xaa, addTableData(makeNoteRefPlc([{ cp: cpFn1, idx: 1 }, { cp: cpFn2, idx: 2 }])));
  const fnCps = [0, fn1.length, fn1.length + fn2.length, fn1.length + fn2.length].map(c => c + ccpText);
  reg(0xb2, addTableData(plcFromCps(fnCps)));
  reg(0xf2, addTableData(plcFromCps(hddCpsRel.map(c => c + hddBase))));
  reg(0x20a, addTableData(makeNoteRefPlc([{ cp: cpEn1, idx: 1 }])));
  const enCps = [0, en1.length, en1.length].map(c => c + ednBase);
  reg(0x212, addTableData(plcFromCps(enCps)));

  // SEPX：第 1 节 A4 纵向；第 2 节 A4 横向 + nextPage + 不等宽双栏
  const sep1 = sprmBytes([
    sprm2(0xb01f, 11906),
    sprm2(0xb020, 16838),
    sprm2(0xb021, 1800),
    sprm2(0xb022, 1440),
    sprm2(0xb023, 1440),
    sprm2(0xb024, 1440)
  ]);
  const sep2 = sprmBytes([
    sprm2(0xb01f, 16838),
    sprm2(0xb020, 11906),
    sprm2(0xb021, 1440),
    sprm2(0xb022, 1440),
    sprm2(0xb023, 1080),
    sprm2(0xb024, 1080),
    sprm1(0x3009, 2),
    sprm2(0x500b, 1),
    sprm2(0x900c, 360),
    sprm1(0x3005, 0),
    sprmVar(0xf203, [0, ...u16(6400)]),
    sprmVar(0xf203, [1, ...u16(7000)]),
    sprmVar(0xf204, [0, ...u16(360)])
  ]);
  const sepxList = [sep1, sep2];
  const fc1 = W_SEPX_BASE;
  const fc2 = W_SEPX_BASE + 0x100;

  // PlcfSed：aCP[3] + SED×2（fn(2) + fcSepx(4) + fnMpr(2) + fcMpr(4)）
  const plcSed = new Uint8Array(12 + 24);
  w32le(plcSed, 0, 0);
  w32le(plcSed, 4, sec2StartCp);
  w32le(plcSed, 8, ccpText);
  w16le(plcSed, 12, 0);
  w32le(plcSed, 14, fc1);
  w16le(plcSed, 18, 0);
  w32le(plcSed, 20, 0);
  w16le(plcSed, 24, 0);
  w32le(plcSed, 26, fc2);
  w16le(plcSed, 30, 0);
  w32le(plcSed, 32, 0);
  reg(0xca, addTableData(plcSed));

  /* ── 7. FKP 分页打包（CHPX / PAPX 多页） ── */
  const fitsPage = (entries, list, kind) => {
    const c = list.length;
    if (c === 0) return true;
    const headerEnd = kind === "chpx" ? (c + 1) * 4 + c : (c + 1) * 4 + c * 13;
    let cursor = 511;
    for (const idx of list) {
      const g = entries[idx].grpprl;
      if (!g || g.length === 0) continue;
      if (kind === "chpx") {
        if (g.length > 255) return false;
        const pos = (cursor - 1 - g.length) & ~1;
        if (pos <= headerEnd + 2) return false;
        cursor = pos;
      } else {
        let len = 2 + g.length;
        if (len % 2 === 0) len += 1;
        if ((len + 1) / 2 > 64) return false;
        const pos = (cursor - 1 - len) & ~1;
        if (pos <= headerEnd + 2) return false;
        cursor = pos;
      }
    }
    return true;
  };
  const packIndexes = (entries, kind) => {
    const groups = [];
    let cur = [];
    for (let i = 0; i < entries.length; i++) {
      const trial = [...cur, i];
      if (fitsPage(entries, trial, kind)) cur = trial;
      else {
        if (cur.length === 0) throw new Error("doc 样本: FKP 条目过大");
        groups.push(cur);
        cur = [i];
        if (!fitsPage(entries, cur, kind)) throw new Error("doc 样本: FKP 条目过大");
      }
    }
    if (cur.length) groups.push(cur);
    if (groups.length === 0) groups.push([]);
    return groups;
  };

  const totalCcp = ccpText + ccpFtn + hddText.length + ednText.length;
  const chpxGroups = packIndexes(chpx, "chpx");
  const papxGroups = packIndexes(papx, "papx");
  const C = chpxGroups.length;
  const P = papxGroups.length;
  const pagesEnd = 0x400 + (C + P) * 512;
  const pbtcOff = (pagesEnd + 0x1f) & ~0x1f;
  const pbtcLcb = 8 * C + 4;
  const pbpcOff = pbtcOff + ((pbtcLcb + 0x1f) & ~0x1f);
  const pbpcLcb = 8 * P + 4;
  const textOff = Math.max(0x1000, (pbpcOff + pbpcLcb + 0x1ff) & ~0x1ff);
  const textBytes = totalCcp * 2;
  const wordLen = Math.max(textOff + textBytes + 2, W_SEPX_BASE + sepxList.length * 0x100);
  const wordDoc = new Uint8Array(wordLen);
  w16le(wordDoc, 0, 0xa5ec);
  w16le(wordDoc, 2, 0x00c1);
  w16le(wordDoc, 0x0a, 0);
  w32le(wordDoc, 0x4c, ccpText);
  w32le(wordDoc, 0x50, ccpFtn);
  w32le(wordDoc, 0x54, hddText.length);
  w32le(wordDoc, 0x58, 0);
  w32le(wordDoc, 0x5c, 0);
  w32le(wordDoc, 0x60, ednText.length);
  w32le(wordDoc, 0x64, 0);
  w32le(wordDoc, 0x68, 0);
  const vfc = cp => textOff + cp * 2;

  const writeChpxPage = (page, idxs) => {
    const c = idxs.length;
    if (c === 0) return;
    for (let i = 0; i < c; i++) w32le(page, i * 4, vfc(chpx[idxs[i]].startCp));
    w32le(page, c * 4, vfc(chpx[idxs[c - 1]].endCp));
    let cur = 511;
    for (let i = 0; i < c; i++) {
      const g = chpx[idxs[i]].grpprl;
      if (!g || g.length === 0) continue;
      const pos = (cur - 1 - g.length) & ~1;
      page[pos] = g.length;
      page.set(g, pos + 1);
      cur = pos;
      page[(c + 1) * 4 + i] = pos >> 1;
    }
    page[511] = c;
  };
  const writePapxPage = (page, idxs) => {
    const c = idxs.length;
    if (c === 0) return;
    for (let i = 0; i < c; i++) w32le(page, i * 4, vfc(papx[idxs[i]].startCp));
    w32le(page, c * 4, vfc(papx[idxs[c - 1]].endCp));
    const bxBase = (c + 1) * 4;
    let cur = 511;
    for (let i = 0; i < c; i++) {
      const e = papx[idxs[i]];
      const sp = e.grpprl;
      let len = 2 + (sp ? sp.length : 0);
      if (len % 2 === 0) len += 1;
      const cb = (len + 1) / 2;
      const pos = (cur - 1 - len) & ~1;
      page[pos] = cb;
      w16le(page, pos + 1, e.istd ?? 0);
      if (sp) page.set(sp, pos + 3);
      cur = pos;
      page[bxBase + i * 13] = pos >> 1;
    }
    page[511] = c;
  };
  for (let pi = 0; pi < C; pi++) {
    const page = new Uint8Array(512);
    writeChpxPage(page, chpxGroups[pi]);
    wordDoc.set(page, 0x400 + pi * 512);
  }
  for (let pi = 0; pi < P; pi++) {
    const page = new Uint8Array(512);
    writePapxPage(page, papxGroups[pi]);
    wordDoc.set(page, 0x400 + (C + pi) * 512);
  }
  const writePbte = (off, groups, entries, pnBase) => {
    const n = groups.length;
    for (let i = 0; i < n; i++) w32le(wordDoc, off + i * 4, vfc(entries[groups[i][0]].startCp));
    const lg = groups[n - 1];
    w32le(wordDoc, off + n * 4, vfc(entries[lg[lg.length - 1]].endCp));
    for (let i = 0; i < n; i++) w32le(wordDoc, off + (n + 1) * 4 + i * 4, pnBase + i);
  };
  writePbte(pbtcOff, chpxGroups, chpx, 2);
  w32le(wordDoc, 0xfa, pbtcOff);
  w32le(wordDoc, 0xfe, pbtcLcb);
  writePbte(pbpcOff, papxGroups, papx, 2 + C);
  w32le(wordDoc, 0x102, pbpcOff);
  w32le(wordDoc, 0x106, pbpcLcb);

  // 文本（正文 + 子文档连续 CP 空间，UTF-16LE）
  wordDoc.set(utf16(mainText + fnText + hddText + ednText), textOff);

  // SEPX 数据（每个占 0x100 槽）
  sepxList.forEach((sep, i) => {
    const off = W_SEPX_BASE + i * 0x100;
    w16le(wordDoc, off, sep.length);
    wordDoc.set(sep, off + 2);
  });

  // FIB 注册项（fc/lcb 对）
  for (const r of regs) {
    w32le(wordDoc, r.off, r.fc);
    w32le(wordDoc, r.off + 4, r.lcb);
  }

  // 0Table：CLX（21 字节，第 0 字节起）+ 数据块
  const table = new Uint8Array(21 + chunkTotal);
  table[0] = 0x02;
  w32le(table, 1, 16);
  w32le(table, 5, 0);
  w32le(table, 9, totalCcp);
  w16le(table, 13, 0);
  w32le(table, 15, textOff);
  w16le(table, 19, 0);
  let toff = 21;
  for (const c of chunks) {
    table.set(c, toff);
    toff += c.length;
  }
  w32le(wordDoc, 0x1a2, 0);
  w32le(wordDoc, 0x1a6, 21);

  return buildCfb([
    { name: "WordDocument", data: wordDoc },
    { name: "0Table", data: table },
    { name: "Data", data: dataStream }
  ]);
}

const docBin = buildDocSample();
writeFileSync(join(outDir, "doc-sample.doc"), docBin);

/* ───────────────────────── xls（BIFF8）───────────────────────── */

function buildXlsSample() {
  const u16 = v => [v & 0xff, (v >> 8) & 0xff];
  const u32 = v => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff];
  const f64 = v => {
    const b = new ArrayBuffer(8);
    new DataView(b).setFloat64(0, v, true);
    return Array.from(new Uint8Array(b));
  };
  const concat = parts => {
    let total = 0;
    for (const p of parts) total += p.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };
  const rec = (id, data) => {
    const d = data instanceof Uint8Array ? data : Uint8Array.from(data);
    const out = new Uint8Array(4 + d.length);
    const dv = new DataView(out.buffer);
    dv.setUint16(0, id, true);
    dv.setUint16(2, d.length, true);
    out.set(d, 4);
    return out;
  };
  // BIFF8 XLUnicodeString（统一 UTF-16LE）
  const bstr = s => [...u16(s.length), 1, ...Array.from(s).flatMap(c => u16(c.charCodeAt(0)))];
  // 短串（BOUNDSHEET / 字体名）：cch(1) + flags(1) + 字符
  const sstr = s => {
    const codes = Array.from(s).map(c => c.charCodeAt(0));
    return [codes.length, 1, ...codes.flatMap(c => u16(c))];
  };
  const bof = dt => [...u16(0x0600), ...u16(dt), ...u16(0x0db2), ...u16(0x07cd), ...u32(0), ...u32(0)];
  const fontRec = (heightTwips, opts = {}) => {
    const grbit = (opts.bold ? 1 : 0) | (opts.italic ? 2 : 0);
    return [
      ...u16(heightTwips),
      ...u16(grbit),
      ...u16(opts.colorIdx ?? 0x7fff),
      ...u16(opts.bold ? 700 : 400),
      ...u16(0),
      opts.underline ? 1 : 0,
      2,
      1,
      0,
      ...sstr(opts.name)
    ];
  };
  const xfRec = (fontId, numFmtId, alignByte = 0) => {
    const b = new Array(20).fill(0);
    b[0] = fontId & 0xff;
    b[1] = (fontId >> 8) & 0xff;
    b[2] = numFmtId & 0xff;
    b[3] = (numFmtId >> 8) & 0xff;
    b[6] = alignByte;
    return b;
  };
  const labelSst = (row, col, xf, isst) => rec(0x00fd, [...u16(row), ...u16(col), ...u16(xf), ...u32(isst)]);
  const numberRec = (row, col, xf, val) => rec(0x0203, [...u16(row), ...u16(col), ...u16(xf), ...f64(val)]);
  const boolErr = (row, col, xf, val, isErr) => rec(0x0205, [...u16(row), ...u16(col), ...u16(xf), val, isErr, 0, 0]);

  const strings = [
    "季度销售汇总",
    "产品",
    "销量",
    "单价",
    "上架日期",
    "智能网关",
    "边缘计算盒",
    "数据采集卡",
    "合计",
    "备注：本样本由脚本合成，用于验证 .xls（BIFF8）只读预览。",
    "第二工作表（切换标签查看）"
  ];
  const sstData = concat([
    Uint8Array.from([...u32(11), ...u32(strings.length)]),
    ...strings.map(s => Uint8Array.from(bstr(s)))
  ]);

  const sheet1 = concat([
    rec(0x0809, bof(0x0010)),
    labelSst(0, 0, 1, 0), // 标题（合并 A1:D1）
    labelSst(1, 0, 2, 1),
    labelSst(1, 1, 2, 2),
    labelSst(1, 2, 2, 3),
    labelSst(1, 3, 2, 4),
    labelSst(2, 0, 0, 5),
    numberRec(2, 1, 5, 1258),
    numberRec(2, 2, 4, 1250.5),
    numberRec(2, 3, 3, 46023),
    labelSst(3, 0, 0, 6),
    numberRec(3, 1, 5, 980),
    numberRec(3, 2, 4, 980),
    numberRec(3, 3, 3, 46054),
    labelSst(4, 0, 0, 7),
    numberRec(4, 1, 5, 642),
    numberRec(4, 2, 4, 642.3),
    numberRec(4, 3, 3, 46082),
    labelSst(5, 0, 2, 8),
    numberRec(5, 1, 5, 2880),
    boolErr(6, 1, 0, 1, 0), // B7 TRUE
    boolErr(6, 2, 0, 0x07, 1), // C7 #DIV/0!
    labelSst(7, 0, 0, 9), // 备注
    // 行 0 高 30pt（grbit 0x20 为隐藏位，此处不隐藏）
    rec(0x0208, [...u16(0), ...u16(0), ...u16(0), ...u16(600), ...u16(0x00c9), ...u16(0), ...u16(0), ...u16(0), ...u16(0)]),
    // 列宽
    rec(0x007d, [...u16(0), ...u16(0), ...u16(20 * 256), ...u16(0), ...u16(0), ...u16(0)]),
    rec(0x007d, [...u16(1), ...u16(1), ...u16(12 * 256), ...u16(0), ...u16(0), ...u16(0)]),
    rec(0x007d, [...u16(2), ...u16(2), ...u16(12 * 256), ...u16(0), ...u16(0), ...u16(0)]),
    rec(0x007d, [...u16(3), ...u16(3), ...u16(16 * 256), ...u16(0), ...u16(0), ...u16(0)]),
    // 合并 A1:D1（cnt=1，r1=0，r2=0，c1=0，c2=3）
    rec(0x00e5, [...u16(1), ...u16(0), ...u16(0), ...u16(0), ...u16(3)]),
    rec(0x000a, [])
  ]);
  const sheet2 = concat([
    rec(0x0809, bof(0x0010)),
    labelSst(0, 0, 0, 10),
    rec(0x000a, [])
  ]);

  const boundSheet = name => {
    const codes = Array.from(name).map(c => c.charCodeAt(0));
    const ascii = codes.every(c => c < 0x80);
    return rec(
      0x0085,
      ascii
        ? [...u32(0), 0, 0, codes.length, 0, ...codes]
        : [...u32(0), 0, 0, codes.length, 1, ...codes.flatMap(c => u16(c))]
    );
  };
  const bound1 = boundSheet("销售汇总");
  const bound2 = boundSheet("说明");
  const globals = [
    rec(0x0809, bof(0x0005)),
    rec(0x0042, u16(1200)), // CODEPAGE
    rec(0x0022, u16(0)), // DATEMODE
    rec(0x0031, fontRec(220, { name: "Calibri" })),
    rec(0x0031, fontRec(320, { bold: true, colorIdx: 10, name: "微软雅黑" })),
    rec(0x0031, fontRec(220, { bold: true, underline: true, colorIdx: 10, name: "微软雅黑" })),
    rec(0x041e, [...u16(164), ...bstr("yyyy-mm-dd")]),
    rec(0x00e0, xfRec(0, 0)),
    rec(0x00e0, xfRec(1, 0, 2 | 8 | 16)),
    rec(0x00e0, xfRec(2, 0, 2 | 8 | 16)),
    rec(0x00e0, xfRec(0, 164)),
    rec(0x00e0, xfRec(0, 2)),
    rec(0x00e0, xfRec(0, 4)),
    rec(0x00fc, sstData),
    bound1,
    bound2,
    rec(0x000a, [])
  ];
  let globalsLen = 0;
  for (const r of globals) globalsLen += r.length;
  const off1 = globalsLen;
  const off2 = globalsLen + sheet1.length;
  new DataView(bound1.buffer).setUint32(4, off1, true);
  new DataView(bound2.buffer).setUint32(4, off2, true);
  return buildCfb([{ name: "Workbook", data: concat([...globals, sheet1, sheet2]) }]);
}

const xlsBin = buildXlsSample();
writeFileSync(join(outDir, "sheet-sample.xls"), xlsBin);

/* ───────────────────────── xls 阶段 A 特性样本（BIFF8）───────────────────────── */

function buildRichXlsSample() {
  const u16 = v => [v & 0xff, (v >> 8) & 0xff];
  const u32 = v => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff];
  const f64 = v => {
    const b = new ArrayBuffer(8);
    new DataView(b).setFloat64(0, v, true);
    return Array.from(new Uint8Array(b));
  };
  const concat = parts => {
    let total = 0;
    for (const p of parts) total += p.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };
  const rec = (id, data) => {
    const d = data instanceof Uint8Array ? data : Uint8Array.from(data);
    const out = new Uint8Array(4 + d.length);
    const dv = new DataView(out.buffer);
    dv.setUint16(0, id, true);
    dv.setUint16(2, d.length, true);
    out.set(d, 4);
    return out;
  };
  const bstr = s => [...u16(s.length), 1, ...Array.from(s).flatMap(c => u16(c.charCodeAt(0)))];
  const sstr = s => {
    const codes = Array.from(s).map(c => c.charCodeAt(0));
    return [codes.length, 1, ...codes.flatMap(c => u16(c))];
  };
  const bof = dt => [...u16(0x0600), ...u16(dt), ...u16(0x0db2), ...u16(0x07cd), ...u32(0), ...u32(0)];
  const fontRec = (heightTwips, opts = {}) => [
    ...u16(heightTwips),
    ...u16((opts.bold ? 1 : 0) | (opts.italic ? 2 : 0)),
    ...u16(opts.colorIdx ?? 0x7fff),
    ...u16(opts.bold ? 700 : 400),
    ...u16(0),
    opts.underline ? 1 : 0,
    2,
    1,
    0,
    ...sstr(opts.name)
  ];
  const xfBytes = o => {
    const b = new Array(20).fill(0);
    const w16 = (v, off) => {
      b[off] = v & 0xff;
      b[off + 1] = (v >> 8) & 0xff;
    };
    const w32 = (v, off) => {
      b[off] = v & 0xff;
      b[off + 1] = (v >> 8) & 0xff;
      b[off + 2] = (v >> 16) & 0xff;
      b[off + 3] = (v >>> 24) & 0xff;
    };
    w16(o.fontId ?? 0, 0);
    w16(o.numFmtId ?? 0, 2);
    w16((o.isStyle ? 0x04 : 0) | ((o.parentIdx ?? 0) << 4), 4);
    b[6] = (o.alignH ?? 0) | ((o.alignV ?? 0) << 4) | (o.wrap ? 0x08 : 0);
    b[7] = o.rot ?? 0;
    b[8] = o.indent ?? 0;
    b[9] = o.attr ?? 0;
    const L = o.borders?.left;
    const R = o.borders?.right;
    const T = o.borders?.top;
    const B = o.borders?.bottom;
    b[10] = (L?.[0] ?? 0) | ((R?.[0] ?? 0) << 4);
    b[11] = (T?.[0] ?? 0) | ((B?.[0] ?? 0) << 4);
    w16((L?.[1] ?? 0) | ((R?.[1] ?? 0) << 7), 12);
    w32(((T?.[1] ?? 0) | ((B?.[1] ?? 0) << 7) | ((o.fls ?? 0) << 26)) >>> 0, 14);
    w16((o.fg ?? 0) | ((o.bg ?? 0) << 7), 18);
    return b;
  };
  const escherRec = (ver, instance, type, data) => [
    ...u16(ver | (instance << 4)),
    ...u16(type),
    ...u32(data.length),
    ...data
  ];
  const utf16 = s => Array.from(s).flatMap(c => u16(c.charCodeAt(0)));
  const labelSst = (row, col, xf, isst) => rec(0x00fd, [...u16(row), ...u16(col), ...u16(xf), ...u32(isst)]);
  const numberRec = (row, col, xf, val) => rec(0x0203, [...u16(row), ...u16(col), ...u16(xf), ...f64(val)]);
  const thin = [1, 0x40];
  const allThin = { left: thin, right: thin, top: thin, bottom: thin };

  // ── 样式 XF 表（0 默认 / 1 表头 / 2 标题 / 3 旋转 / 4 图案 / 5 数值 / 6 百分比 / 7 普通边框 / 8 样式 XF / 9 继承单元格） ──
  const xfs = [
    xfBytes({}),
    xfBytes({ fontId: 1, alignH: 2, alignV: 1, attr: 0x70, borders: allThin, fls: 1, fg: 32, bg: 0x41 }),
    xfBytes({ fontId: 1, alignH: 2, alignV: 1, attr: 0x50, fls: 1, fg: 32, bg: 0x41 }),
    xfBytes({ fontId: 2, alignH: 2, alignV: 1, rot: 45, attr: 0x70, borders: allThin, fls: 1, fg: 13, bg: 0x41 }),
    xfBytes({ fontId: 2, alignH: 2, alignV: 1, attr: 0x70, borders: allThin, fls: 9, fg: 17, bg: 0x41 }),
    xfBytes({ numFmtId: 164, alignH: 3, alignV: 1, attr: 0x30, borders: allThin }),
    xfBytes({ numFmtId: 165, alignH: 2, alignV: 1, attr: 0x30, borders: allThin }),
    xfBytes({ alignH: 2, alignV: 1, attr: 0x30, borders: allThin }),
    xfBytes({
      isStyle: true,
      alignH: 2,
      alignV: 1,
      wrap: true,
      attr: 0x70,
      borders: { bottom: [6, 0x40] },
      fls: 1,
      fg: 26,
      bg: 0x41
    }),
    xfBytes({ parentIdx: 8, attr: 0 })
  ];

  const strings = [
    "阶段 A 特性总览（xls / BIFF8）",
    "项目",
    "一季度",
    "二季度",
    "增长率",
    "评级",
    "状态",
    "备注",
    "智能网关 Pro",
    "边缘计算盒",
    "数据采集卡",
    "工业路由器",
    "协议转换器",
    "云管平台",
    "优秀",
    "良好",
    "待改进",
    "通过",
    "复核",
    "高于阈值自动标红",
    "负增长触发浅红提示",
    "增长 24.2%",
    "旋转 45°",
    "深网格图案",
    "继承样式（XF parentIdx）",
    "批注位于 A1 与 D3；条件格式 D3:D8；数据验证下拉 F3:F8；图片锚定 B13:G23，内嵌图表锚定 I3:P18。",
    "本样本由脚本合成，覆盖 xls 阶段 A：完整 XF 解析、BLANK/MULBLANK、冻结窗格、批注、条件格式、数据验证、绘图图片与宏表。",
    "第二阶段工作表（切换标签查看）",
    "宏表（type=1）按网格只读展示。",
    "本样本由脚本合成，覆盖 xls 阶段 A 特性：",
    "完整 XF 解析、BLANK/MULBLANK、冻结窗格、批注、",
    "条件格式、数据验证、绘图图片与宏表。",
    "批注位于 A1 与 D3；条件格式 D3:D8；",
    "数据验证下拉 F3:F8；图片锚定 B13:G23，内嵌图表锚定 I3:P18；另见「销量图表」工作表。"
  ];
  const sstData = concat([
    Uint8Array.from([...u32(strings.length), ...u32(strings.length)]),
    ...strings.map(s => Uint8Array.from(bstr(s)))
  ]);

  // ── 批注辅助：OBJ(ftCmo) + TXO + CONTINUE ──
  const objRec = (objectType, objectId) =>
    rec(0x005d, [...u16(0x0015), ...u16(0x0012), ...u16(objectType), ...u16(objectId), ...new Array(14).fill(0)]);
  const noteRec = (row, col, shapeId, author) =>
    rec(0x001c, [...u16(row), ...u16(col), ...u16(0), ...u16(shapeId), ...u16(author.length), 1, ...utf16(author)]);
  const txoRecords = text => {
    const header = new Array(18).fill(0);
    header[10] = text.length & 0xff;
    header[11] = (text.length >> 8) & 0xff;
    return [rec(0x01b6, header), rec(0x003c, [1, ...utf16(text)])];
  };

  // ── 条件格式：D3:D8 两条 cellIs 规则自建差分样式 ──
  const cfHeader = rec(0x01b0, [
    ...u16(2),
    ...u16(0),
    ...new Array(8).fill(0),
    ...u16(1),
    ...u16(2),
    ...u16(7),
    ...u16(3),
    ...u16(3)
  ]);
  const fontFmt1 = new Array(118).fill(0);
  fontFmt1[72] = 0xbc;
  fontFmt1[73] = 0x02; // 粗体
  fontFmt1[80] = 9; // 白字
  const cfTokens1 = [0x1f, ...f64(0.2)]; // > 0.2
  const cf1 = rec(0x01b1, [
    1,
    4,
    ...u16(cfTokens1.length),
    ...u16(0),
    ...u32(0x24000000),
    ...u16(0),
    ...fontFmt1,
    ...u16(1 << 10),
    ...u16(10), // 纯色红底
    ...cfTokens1
  ]);
  const fontFmt2 = new Array(118).fill(0);
  fontFmt2[68] = 0x02; // 斜体
  fontFmt2[80] = 16; // 深红字
  const cfTokens2 = [0x1e, ...u16(0)]; // < 0
  const cf2 = rec(0x01b1, [
    1,
    5,
    ...u16(cfTokens2.length),
    ...u16(0),
    ...u32(0x24000000),
    ...u16(0),
    ...fontFmt2,
    ...u16(1 << 10),
    ...u16(13), // 纯色黄底
    ...cfTokens2
  ]);

  // ── 数据验证：F3:F8 显式列表 ──
  const listStr = '"通过,复核,作废"';
  const dvTokens = [0x17, listStr.length, 1, ...utf16(listStr)];
  const dvRec = rec(0x01be, [
    ...u32(0x000c0183), // list | explicit | allowBlank | showPrompt | showError
    ...bstr("状态"),
    ...bstr("输入无效"),
    ...bstr("请从下拉列表选择"),
    ...bstr("只能选择 通过 / 复核 / 作废"),
    ...u16(dvTokens.length),
    ...u16(0),
    ...dvTokens,
    ...u16(0),
    ...u16(0),
    ...u16(1),
    ...u16(2),
    ...u16(7),
    ...u16(5),
    ...u16(5)
  ]);

  // ── 绘图：全局 BLIP + 工作表 SpContainer（锚定 B13:G23） ──
  const richPng = makePng(120, 80, (x, y, w, h) => {
    const t = x / w;
    const band = Math.floor(y / 10) % 2 === 0 ? 1 : 0.86;
    if (Math.hypot(x - w * 0.72, y - h * 0.35) < 15) return [255, 235, 160];
    return [(40 + t * 140) * band, (110 + t * 80) * band, (200 - t * 60) * band];
  });
  const blipBody = [...new Array(16).fill(0), 0xff, ...Array.from(richPng)];
  const bse = escherRec(2, 0, 0xf007, [...new Array(36).fill(0), ...escherRec(0, 0, 0xf01e, blipBody)]);
  // 阶段 F：追加 EMF(0xf01a) / WMF(0xf01b) / TIFF(0xf029) / DIB(0xf01f) 的 BLIP，bstore 顺序即 pib 1..5
  // BLIP 体约定：16 字节 UID + 1 字节 tag + [34 字节 metafileHeader（仅 EMF/WMF）] + 原始字节，便于按魔数扫描定位
  const metaBlip = (type, meta, w, h) =>
    escherRec(0, 0, type, [
      ...new Array(16).fill(0),
      0,
      ...Array.from(makeMetaHeader34(meta, w, h)),
      ...Array.from(meta)
    ]);
  const bseEmf = escherRec(2, 0, 0xf007, [...new Array(36).fill(0), ...metaBlip(0xf01a, EMF_IMAGE, 96, 48)]);
  const bseWmf = escherRec(2, 0, 0xf007, [...new Array(36).fill(0), ...metaBlip(0xf01b, WMF_IMAGE, 96, 48)]);
  const bseTiff = escherRec(2, 0, 0xf007, [
    ...new Array(36).fill(0),
    ...escherRec(0, 0, 0xf029, [...new Array(16).fill(0), 0, ...Array.from(TIFF_IMAGE)])
  ]);
  // DIB：16×16 24bpp 下界自底向上，行宽 48 字节天然 4 字节对齐，BITMAPINFOHEADER 40 字节 + 768 字节像素
  const dibData = (() => {
    const out = new Uint8Array(40 + 16 * 48);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, 40, true); // biSize
    dv.setInt32(4, 16, true); // biWidth
    dv.setInt32(8, 16, true); // biHeight（正数=自底向上）
    dv.setUint16(12, 1, true); // biPlanes
    dv.setUint16(14, 24, true); // biBitCount
    dv.setUint32(20, 16 * 48, true); // biSizeImage
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const o = 40 + y * 48 + x * 3;
        out[o] = (x * 16) & 0xff; // B
        out[o + 1] = (y * 16) & 0xff; // G
        out[o + 2] = 0x80; // R
      }
    }
    return out;
  })();
  const bseDib = escherRec(2, 0, 0xf007, [
    ...new Array(36).fill(0),
    ...escherRec(0, 0, 0xf01f, [...new Array(16).fill(0), 0, ...Array.from(dibData)])
  ]);
  // 阶段 G：PICT（0xF01C）BLIP，16 字节 UID + tag 0xFF + PICT v2 数据
  const bsePict = escherRec(2, 0, 0xf007, [
    ...new Array(36).fill(0),
    ...escherRec(0, 0, 0xf01c, [...new Array(16).fill(0), 0xff, ...Array.from(PICT_IMAGE)])
  ]);
  const dgg = escherRec(0xf, 0, 0xf000, escherRec(0xf, 6, 0xf001, [...bse, ...bseEmf, ...bseWmf, ...bseTiff, ...bseDib, ...bsePict]));
  const sp = escherRec(2, 0, 0xf00a, [...u32(2), ...u32(0)]);
  const fopt = escherRec(3, 1, 0xf00b, [...u16(0x0104), ...u32(1)]);
  const anchor = escherRec(0, 0, 0xf010, [
    ...u16(0),
    ...u16(1),
    ...u16(0),
    ...u16(12),
    ...u16(0),
    ...u16(6),
    ...u16(0),
    ...u16(22),
    ...u16(0)
  ]);
  const spContainer = escherRec(0xf, 0, 0xf004, [...sp, ...fopt, ...anchor]);
  // 内嵌图表形状：无 FOPT（pib=0）的 SpContainer 锚定 I3:P18，作为图表悬浮定位
  const chartSp = escherRec(2, 0, 0xf00a, [...u32(3), ...u32(0)]);
  const chartAnchor = escherRec(0, 0, 0xf010, [
    ...u16(0),
    ...u16(8),
    ...u16(0),
    ...u16(2),
    ...u16(0),
    ...u16(15),
    ...u16(0),
    ...u16(18),
    ...u16(0)
  ]);
  const chartSpContainer = escherRec(0xf, 0, 0xf004, [...chartSp, ...chartAnchor]);
  // 阶段 F：带 FOPT pib=2..5 的形状锚点（位于既有图片/图表下方，互不重叠）
  const picSpContainer = (spId, pib, colL, rowL, colR, rowR) =>
    escherRec(0xf, 0, 0xf004, [
      ...escherRec(2, 0, 0xf00a, [...u32(spId), ...u32(0)]),
      ...escherRec(3, 1, 0xf00b, [...u16(0x0104), ...u32(pib)]),
      ...escherRec(0, 0, 0xf010, [
        ...u16(0),
        ...u16(colL),
        ...u16(0),
        ...u16(rowL),
        ...u16(0),
        ...u16(colR),
        ...u16(0),
        ...u16(rowR),
        ...u16(0)
      ])
    ]);
  const emfSpContainer = picSpContainer(4, 2, 1, 25, 5, 35); // B26:F36 EMF
  const wmfSpContainer = picSpContainer(5, 3, 6, 25, 10, 35); // G26:K36 WMF
  const tiffSpContainer = picSpContainer(6, 4, 11, 25, 15, 35); // L26:P36 TIFF
  const dibSpContainer = picSpContainer(7, 5, 1, 37, 5, 47); // B38:F48 DIB
  const pictSpContainer = picSpContainer(8, 6, 6, 37, 10, 47); // G38:K48 PICT（阶段 G）
  const spgrContainer = escherRec(0xf, 1, 0xf003, [
    ...escherRec(2, 1, 0xf009, new Array(16).fill(0)),
    ...spContainer,
    ...chartSpContainer,
    ...emfSpContainer,
    ...wmfSpContainer,
    ...tiffSpContainer,
    ...dibSpContainer,
    ...pictSpContainer
  ]);
  const dg = escherRec(0xf, 0, 0xf002, [...escherRec(2, 0, 0xf008, new Array(8).fill(0)), ...spgrContainer]);

  // ── BIFF8 图表记录辅助（内嵌图表与图表工作表共用） ──
  const cellRef = (r, c) => [...u16(r), ...u16(c)];
  const ptgArea3d = (ixti, r1, c1, r2, c2) => [0x3b, ...u16(ixti), ...cellRef(r1, r2), ...cellRef(c1, c2)];
  const ptgRef3d = (ixti, r, c) => [0x3a, ...u16(ixti), ...cellRef(r, c)];
  const ldrRec = (linkType, tokens, refType = 2) =>
    rec(0x1051, [linkType, refType, 0, 0, 0, 0, ...u16(tokens.length), ...tokens]);
  const seriesRec = (nCats = 6, nVals = 6) =>
    rec(0x1003, [...u16(2), ...u16(1), ...u16(nCats), ...u16(nVals), ...u16(0), ...u16(0)]);
  const seriesTextRec = text => rec(0x100d, [...u16(0), Array.from(text).length, 1, ...utf16(text)]);
  const chartRecordRec = (x, y, w, h) => rec(0x1002, [...u32(x), ...u32(y), ...u32(w), ...u32(h)]);
  const barRecordRec = (flags = 0) => rec(0x1017, [...u16(0), ...u16(150), ...u16(flags)]);
  const legendRecordRec = (type = 3) =>
    rec(0x1015, [...u32(0), ...u32(0), ...u32(0), ...u32(0), type, 1, ...u16(0x1f)]);

  // 内嵌图表子流：柱形图，引用「特性总览」B3:B8 / C3:C8（数值）与 A3:A8（类别），表头 B2/C2 作系列名
  const embeddedChart = concat([
    rec(0x0809, bof(0x0020)),
    chartRecordRec(0, 0, 30434904, 19031616),
    rec(0x1033, []),
    seriesRec(),
    ldrRec(0, ptgRef3d(0, 1, 1)),
    ldrRec(1, ptgArea3d(0, 2, 1, 7, 1)),
    ldrRec(2, ptgArea3d(0, 2, 0, 7, 0)),
    seriesRec(),
    ldrRec(0, ptgRef3d(0, 1, 2)),
    ldrRec(1, ptgArea3d(0, 2, 2, 7, 2)),
    ldrRec(2, ptgArea3d(0, 2, 0, 7, 0)),
    rec(0x1034, []),
    legendRecordRec(0),
    barRecordRec(0),
    rec(0x000a, [])
  ]);

  // 图表工作表（BOUNDSHEET type=2）：标题 + 两系列分组柱形图 + 底部图例
  const chartSheet = concat([
    rec(0x0809, bof(0x0020)),
    chartRecordRec(0, 0, 30434904, 19031616),
    rec(0x1033, []),
    seriesTextRec("一季度与二季度对比"),
    seriesRec(),
    seriesTextRec("一季度"),
    ldrRec(1, ptgArea3d(0, 2, 1, 7, 1)),
    ldrRec(2, ptgArea3d(0, 2, 0, 7, 0)),
    seriesRec(),
    seriesTextRec("二季度"),
    ldrRec(1, ptgArea3d(0, 2, 2, 7, 2)),
    ldrRec(2, ptgArea3d(0, 2, 0, 7, 0)),
    rec(0x1034, []),
    legendRecordRec(0),
    barRecordRec(0),
    rec(0x000a, [])
  ]);

  const sheet1 = concat([
    rec(0x0809, bof(0x0010)),
    labelSst(0, 0, 2, 0),
    labelSst(1, 0, 1, 1),
    labelSst(1, 1, 1, 2),
    labelSst(1, 2, 1, 3),
    labelSst(1, 3, 1, 4),
    labelSst(1, 4, 1, 5),
    labelSst(1, 5, 1, 6),
    labelSst(1, 6, 1, 7),
    labelSst(2, 0, 0, 8),
    numberRec(2, 1, 5, 120),
    numberRec(2, 2, 5, 168),
    numberRec(2, 3, 6, 0.4005),
    labelSst(2, 4, 7, 14),
    labelSst(2, 5, 7, 17),
    labelSst(2, 6, 7, 19),
    labelSst(3, 0, 0, 9),
    numberRec(3, 1, 5, 85),
    numberRec(3, 2, 5, 96),
    numberRec(3, 3, 6, 0.1294),
    labelSst(3, 4, 7, 15),
    labelSst(3, 5, 7, 17),
    labelSst(4, 0, 0, 10),
    numberRec(4, 1, 5, 42),
    numberRec(4, 2, 5, 38),
    numberRec(4, 3, 6, -0.0952),
    labelSst(4, 4, 7, 16),
    labelSst(4, 5, 7, 18),
    labelSst(4, 6, 7, 20),
    labelSst(5, 0, 0, 11),
    numberRec(5, 1, 5, 150),
    numberRec(5, 2, 5, 210),
    numberRec(5, 3, 6, 0.4),
    labelSst(5, 4, 7, 14),
    labelSst(5, 5, 7, 17),
    labelSst(6, 0, 0, 12),
    numberRec(6, 1, 5, 60),
    numberRec(6, 2, 5, 72),
    numberRec(6, 3, 6, 0.2),
    labelSst(6, 4, 7, 15),
    labelSst(6, 5, 7, 17),
    labelSst(7, 0, 0, 13),
    numberRec(7, 1, 5, 95),
    numberRec(7, 2, 5, 118),
    numberRec(7, 3, 6, 0.2421),
    labelSst(7, 4, 7, 15),
    labelSst(7, 5, 7, 17),
    labelSst(7, 6, 7, 21),
    // BLANK / MULBLANK：空样式带继承样式 XF 8 的浅黄填充与双底线
    rec(0x00be, [...u16(8), ...u16(0), ...[9, 9, 9, 9, 9, 9, 9].flatMap(x => u16(x)), ...u16(6)]),
    rec(0x0201, [...u16(9), ...u16(0), ...u16(9), 0, 0]),
    labelSst(10, 0, 3, 22),
    labelSst(10, 1, 4, 23),
    labelSst(10, 2, 9, 24),
    labelSst(24, 0, 0, 25),
    // 行高与列宽
    rec(0x0208, [...u16(0), ...u16(0), ...u16(0), ...u16(640), ...u16(0x00c9), ...u16(0), ...u16(0), ...u16(0), ...u16(0)]),
    rec(0x0208, [...u16(10), ...u16(0), ...u16(0), ...u16(1280), ...u16(0x00c9), ...u16(0), ...u16(0), ...u16(0), ...u16(0)]),
    rec(0x007d, [...u16(0), ...u16(0), ...u16(22 * 256), ...u16(0), ...u16(0), ...u16(0)]),
    rec(0x007d, [...u16(1), ...u16(6), ...u16(16 * 256), ...u16(0), ...u16(0), ...u16(0)]),
    // 合并 A1:G1 与 A25:G25
    rec(0x00e5, [
      ...u16(2),
      ...u16(0), ...u16(0), ...u16(0), ...u16(6),
      ...u16(24), ...u16(24), ...u16(0), ...u16(6)
    ]),
    // 冻结窗格：前 1 列、前 2 行
    rec(0x023e, [...u16(0x0108), ...u16(2), ...u16(1), ...new Array(12).fill(0)]),
    rec(0x0041, [...u16(1), ...u16(2), ...u16(2), ...u16(1), 0, 0, 0, 0]),
    // 批注 1：A1 / 批注 2：D3
    noteRec(0, 0, 1, "产品组"),
    objRec(0x19, 1),
    ...txoRecords("标题使用纯色填充；下方 A11 展示 45° 旋转文本。"),
    noteRec(2, 3, 2, "财务"),
    objRec(0x19, 2),
    ...txoRecords("增长率高于 20% 自动标红（条件格式 + 差分样式）。"),
    cfHeader,
    cf1,
    cf2,
    dvRec,
    rec(0x00ec, dg),
    objRec(0x05, 3),
    embeddedChart,
    rec(0x000a, [])
  ]);

  const sheet2 = concat([
    rec(0x0809, bof(0x0010)),
    labelSst(0, 0, 2, 27),
    labelSst(2, 0, 0, 29),
    labelSst(3, 0, 0, 30),
    labelSst(4, 0, 0, 31),
    labelSst(6, 0, 0, 32),
    labelSst(7, 0, 0, 33),
    rec(0x007d, [...u16(0), ...u16(0), ...u16(50 * 256), ...u16(0), ...u16(0), ...u16(0)]),
    rec(0x000a, [])
  ]);

  const macroSheet = concat([
    rec(0x0809, bof(0x0010)),
    labelSst(0, 0, 0, 28),
    numberRec(2, 0, 0, 42),
    rec(0x007d, [...u16(0), ...u16(0), ...u16(40 * 256), ...u16(0), ...u16(0), ...u16(0)]),
    rec(0x000a, [])
  ]);

  const boundSheet = (name, type) => {
    const codes = Array.from(name).map(c => c.charCodeAt(0));
    const ascii = codes.every(c => c < 0x80);
    return rec(
      0x0085,
      ascii
        ? [...u32(0), 0, type, codes.length, 0, ...codes]
        : [...u32(0), 0, type, codes.length, 1, ...codes.flatMap(c => u16(c))]
    );
  };
  const bound1 = boundSheet("特性总览", 0x00);
  const bound2 = boundSheet("说明", 0x00);
  const bound3 = boundSheet("宏表", 0x01);
  const bound4 = boundSheet("销量图表", 0x02);
  // EXTERNSHEET：xti0 指向工作表索引 0（特性总览），供图表引用公式解析表前缀
  const externSheet = rec(0x0017, [...u16(1), ...u16(0), ...u16(0), ...u16(0)]);
  const globals = [
    rec(0x0809, bof(0x0005)),
    rec(0x0042, u16(1200)),
    rec(0x0022, u16(0)),
    rec(0x0031, fontRec(220, { name: "Calibri" })),
    rec(0x0031, fontRec(240, { bold: true, colorIdx: 9, name: "微软雅黑" })),
    rec(0x0031, fontRec(220, { name: "微软雅黑" })),
    rec(0x041e, [...u16(164), ...bstr("0.00")]),
    rec(0x041e, [...u16(165), ...bstr("0.0%")]),
    ...xfs.map(x => rec(0x00e0, x)),
    rec(0x00eb, dgg),
    rec(0x00fc, sstData),
    externSheet,
    bound1,
    bound2,
    bound3,
    bound4,
    rec(0x000a, [])
  ];
  let globalsLen = 0;
  for (const r of globals) globalsLen += r.length;
  const off1 = globalsLen;
  const off2 = off1 + sheet1.length;
  const off3 = off2 + sheet2.length;
  const off4 = off3 + macroSheet.length;
  new DataView(bound1.buffer).setUint32(4, off1, true);
  new DataView(bound2.buffer).setUint32(4, off2, true);
  new DataView(bound3.buffer).setUint32(4, off3, true);
  new DataView(bound4.buffer).setUint32(4, off4, true);
  return buildCfb([{ name: "Workbook", data: concat([...globals, sheet1, sheet2, macroSheet, chartSheet]) }]);
}

const richXlsBin = buildRichXlsSample();
writeFileSync(join(outDir, "sheet-rich.xls"), richXlsBin);

/* ───────────────────────── xls 阶段 E 公式样本（BIFF8）───────────────────────── */

function buildFormulaXlsSample() {
  const u16 = v => [v & 0xff, (v >> 8) & 0xff];
  const u32 = v => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff];
  const f64 = v => {
    const b = new ArrayBuffer(8);
    new DataView(b).setFloat64(0, v, true);
    return Array.from(new Uint8Array(b));
  };
  const concat = parts => {
    let total = 0;
    for (const p of parts) total += p.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };
  const rec = (id, data) => {
    const d = data instanceof Uint8Array ? data : Uint8Array.from(data);
    const out = new Uint8Array(4 + d.length);
    const dv = new DataView(out.buffer);
    dv.setUint16(0, id, true);
    dv.setUint16(2, d.length, true);
    out.set(d, 4);
    return out;
  };
  const utf16 = s => Array.from(s).flatMap(c => u16(c.charCodeAt(0)));
  const bstr = s => [...u16(s.length), 1, ...utf16(s)];
  const sstr = s => {
    const codes = Array.from(s).map(c => c.charCodeAt(0));
    return [codes.length, 1, ...codes.flatMap(c => u16(c))];
  };
  const bof = dt => [...u16(0x0600), ...u16(dt), ...u16(0x0db2), ...u16(0x07cd), ...u32(0), ...u32(0)];
  const fontRec = (heightTwips, opts = {}) => {
    const grbit = (opts.bold ? 1 : 0) | (opts.italic ? 2 : 0);
    return [...u16(heightTwips), ...u16(grbit), ...u16(0x7fff), ...u16(opts.bold ? 700 : 400), ...u16(0), 0, 2, 1, 0, ...sstr(opts.name ?? "Calibri")];
  };
  const xfRec = (fontId, numFmtId, alignByte = 0) => {
    const b = new Array(20).fill(0);
    b[0] = fontId & 0xff;
    b[1] = (fontId >> 8) & 0xff;
    b[2] = numFmtId & 0xff;
    b[3] = (numFmtId >> 8) & 0xff;
    b[6] = alignByte;
    b[9] = 0x7c;
    return b;
  };
  const labelSst = (row, col, xf, isst) => rec(0x00fd, [...u16(row), ...u16(col), ...u16(xf), ...u32(isst)]);
  const numberRec = (row, col, xf, val) => rec(0x0203, [...u16(row), ...u16(col), ...u16(xf), ...f64(val)]);
  // RPN 令牌（与解析器 decodeRpn 约定一致）
  const ptgRefRel = (row, col) => [0x24, ...u16(row), ...u16(col | 0xc000)];
  const ptgArea = (r1, c1, r2, c2) => [0x25, ...u16(r1), ...u16(r2), ...u16(c1 | 0xc000), ...u16(c2 | 0xc000)];
  const ptgRef3d = (ixti, row, col) => [0x3a, ...u16(ixti), ...u16(row), ...u16(col | 0xc000)];
  const ptgArea3d = (ixti, r1, c1, r2, c2) => [0x3b, ...u16(ixti), ...u16(r1), ...u16(r2), ...u16(c1 | 0xc000), ...u16(c2 | 0xc000)];
  const ptgInt = n => [0x1e, ...u16(n)];
  const ptgStr = s => [0x17, s.length, 1, ...utf16(s)];
  const ptgFuncVar = (iftab, argc) => [0x22, ...u16(argc), ...u16(iftab)];
  const formulaRec = (row, col, xf, tokens, cache) => {
    let res;
    if (typeof cache === "number") res = f64(cache);
    else if (typeof cache === "boolean") res = [cache ? 1 : 0, 0, 1, 0, 0xff, 0xff, 0, 0];
    else if (cache && cache.err !== undefined) res = [cache.err, 0, 2, 0, 0xff, 0xff, 0, 0];
    else res = [0, 0, 0, 0, 0xff, 0xff, 0, 0]; // 字符串结果：其后紧随 STRING 记录
    return rec(0x0006, [...u16(row), ...u16(col), ...u16(xf), ...res, ...u16(0), ...u32(0), ...u16(tokens.length), ...tokens]);
  };

  const strings = [
    "公式求值示例（xls / BIFF8）", // 0
    "产品", "数量", "单价", "金额（公式）", "类别", "数量×10（共享）", // 1-6
    "网关 A", "网关 B", "采集卡", "路由器", "转换器", "云平台", // 7-12
    "网络", "硬件", "配件", "软件", // 13-16
    "合计", "平均", "最大", // 17-19
    "类别字典", // 20
    "汇总（跨表引用与定义名称）", // 21
    "公式示例!D10", "SUM(公式示例!D3:D8)", // 22-23
    "条件格式 D3:D8：公式规则 $D3>1500（浅黄底）与 cellIs 公式边界 $D$10/10（浅青底）；数据验证 E3:E8 引用 I3:I6", // 24
    "CONCATENATE 文本拼接", // 25
    "共享公式主格 D3：B3*C3、G3：B3*10（ptgExp 从格平移）" // 26
  ];
  const sstData = concat([
    Uint8Array.from([...u32(strings.length), ...u32(strings.length)]),
    ...strings.map(s => Uint8Array.from(bstr(s)))
  ]);

  const items = [
    [7, 12, 99.5, 13, 1194],
    [8, 8, 149, 14, 1192],
    [9, 20, 35.2, 14, 704],
    [10, 5, 420, 13, 2100],
    [11, 15, 68, 15, 1020],
    [12, 3, 1280, 16, 3840]
  ];
  const sheetRows = [];
  sheetRows.push(labelSst(0, 0, 1, 0));
  sheetRows.push(labelSst(1, 0, 2, 1), labelSst(1, 1, 2, 2), labelSst(1, 2, 2, 3), labelSst(1, 3, 2, 4), labelSst(1, 4, 2, 5), labelSst(1, 6, 2, 6));
  items.forEach((it, i) => {
    const rw = i + 2;
    sheetRows.push(labelSst(rw, 0, 3, it[0]));
    sheetRows.push(numberRec(rw, 1, 3, it[1]));
    sheetRows.push(numberRec(rw, 2, 4, it[2]));
    if (i === 0) {
      sheetRows.push(formulaRec(rw, 3, 4, [...ptgRefRel(rw, 1), ...ptgRefRel(rw, 2), 0x05], it[4]));
      sheetRows.push(formulaRec(rw, 6, 3, [...ptgRefRel(rw, 1), ...ptgInt(10), 0x05], it[1] * 10));
    } else {
      sheetRows.push(formulaRec(rw, 3, 4, [0x01, ...u16(2), ...u16(3)], it[4]));
      sheetRows.push(formulaRec(rw, 6, 3, [0x01, ...u16(2), ...u16(6)], it[1] * 10));
    }
    sheetRows.push(labelSst(rw, 4, 3, it[3]));
  });
  // 行 10（row 9）：合计 SUM / COUNTIF / G 列合计
  sheetRows.push(labelSst(9, 0, 2, 17));
  sheetRows.push(formulaRec(9, 3, 5, [...ptgArea(2, 3, 7, 3), ...ptgFuncVar(4, 1)], 10050));
  sheetRows.push(formulaRec(9, 4, 4, [...ptgArea(2, 4, 7, 4), ...ptgStr("网络"), ...ptgFuncVar(346, 2)], 2));
  sheetRows.push(formulaRec(9, 6, 3, [...ptgArea(2, 6, 7, 6), ...ptgFuncVar(4, 1)], 630));
  // 行 11（row 10）：平均
  sheetRows.push(labelSst(10, 0, 2, 18));
  sheetRows.push(formulaRec(10, 3, 4, [...ptgArea(2, 3, 7, 3), ...ptgFuncVar(5, 1)], 1675));
  // 行 12（row 11）：最大
  sheetRows.push(labelSst(11, 0, 2, 19));
  sheetRows.push(formulaRec(11, 3, 4, [...ptgArea(2, 3, 7, 3), ...ptgFuncVar(7, 1)], 3840));
  // 行 14（row 13）：字符串公式结果（CONCATENATE → STRING 记录）
  sheetRows.push(labelSst(13, 0, 3, 25));
  sheetRows.push(formulaRec(13, 1, 3, [...ptgStr("最大="), ...ptgRefRel(11, 3), ...ptgFuncVar(336, 2)], { str: true }));
  sheetRows.push(rec(0x0207, bstr("最大=3840")));
  // 类别字典 I2/I3:I6
  sheetRows.push(labelSst(1, 8, 2, 20));
  sheetRows.push(labelSst(2, 8, 3, 13), labelSst(3, 8, 3, 14), labelSst(4, 8, 3, 15), labelSst(5, 8, 3, 16));
  // 说明行
  sheetRows.push(labelSst(16, 0, 3, 24));
  sheetRows.push(labelSst(17, 0, 3, 26));

  // 条件格式：D3:D8 两条规则（expression / cellIs 公式边界）
  const cfHeader = rec(0x01b0, [...u16(2), ...u16(0), ...new Array(8).fill(0), ...u16(1), ...u16(2), ...u16(7), ...u16(3), ...u16(3)]);
  const cfTok1 = [0x24, ...u16(2), ...u16(3 | 0x8000), 0x1e, ...u16(1500), 0x0d]; // $D3>1500
  // 差分样式块布局：fmtOpts(4) + formatting_not_used(2) + PatternFormatting(patStyle 2 + patColors 2)
  const cf1 = rec(0x01b1, [2, 0, ...u16(cfTok1.length), ...u16(0), ...u32(0x20000000), ...u16(0), ...u16(1 << 10), ...u16(26), ...cfTok1]);
  const cfTok2 = [0x24, ...u16(9), ...u16(3), 0x1e, ...u16(10), 0x06]; // $D$10/10
  const cf2 = rec(0x01b1, [1, 5, ...u16(cfTok2.length), ...u16(0), ...u32(0x20000000), ...u16(0), ...u16(1 << 10), ...u16(27), ...cfTok2]);

  // 数据验证：E3:E8 列表引用 I3:I6
  const dvTok = [...ptgArea(2, 8, 5, 8)];
  const dvRec = rec(0x01be, [
    ...u32(0x000c0103),
    ...bstr("类别"),
    ...bstr("输入无效"),
    ...bstr("请选择类别"),
    ...bstr("请输入有效类别"),
    ...u16(dvTok.length),
    ...u16(0),
    ...dvTok,
    ...u16(0),
    ...u16(0),
    ...u16(1),
    ...u16(2),
    ...u16(7),
    ...u16(4),
    ...u16(4)
  ]);

  const sheet1 = concat([
    rec(0x0809, bof(0x0010)),
    ...sheetRows,
    cfHeader,
    cf1,
    cf2,
    dvRec,
    // 合并 A1:G1 与 A18:G18（row 17）
    rec(0x00e5, [...u16(2), ...u16(0), ...u16(0), ...u16(0), ...u16(6), ...u16(17), ...u16(17), ...u16(0), ...u16(6)]),
    // 列宽：A 20、B-E 14、G 14、I 12
    rec(0x007d, [...u16(0), ...u16(0), ...u16(20 * 256), ...u16(0), ...u16(0), ...u16(0)]),
    rec(0x007d, [...u16(1), ...u16(4), ...u16(14 * 256), ...u16(0), ...u16(0), ...u16(0)]),
    rec(0x007d, [...u16(6), ...u16(6), ...u16(14 * 256), ...u16(0), ...u16(0), ...u16(0)]),
    rec(0x007d, [...u16(8), ...u16(8), ...u16(12 * 256), ...u16(0), ...u16(0), ...u16(0)]),
    rec(0x000a, [])
  ]);

  const sheet2 = concat([
    rec(0x0809, bof(0x0010)),
    labelSst(0, 0, 1, 21),
    labelSst(2, 0, 3, 22),
    formulaRec(2, 1, 4, [...ptgRef3d(0, 9, 3)], 10050),
    labelSst(3, 0, 3, 23),
    formulaRec(3, 1, 4, [...ptgArea3d(0, 2, 3, 7, 3), ...ptgFuncVar(4, 1)], 10050),
    rec(0x000a, [])
  ]);

  const boundSheet = name => {
    const codes = Array.from(name).map(c => c.charCodeAt(0));
    return rec(0x0085, [...u32(0), 0, 0, codes.length, 1, ...codes.flatMap(c => u16(c))]);
  };
  const bound1 = boundSheet("公式示例");
  const bound2 = boundSheet("汇总");
  const globals = [
    rec(0x0809, bof(0x0005)),
    rec(0x0042, u16(1200)),
    rec(0x0022, u16(0)),
    rec(0x0031, fontRec(220, { name: "Calibri" })),
    rec(0x0031, fontRec(220, { bold: true, name: "Calibri" })),
    rec(0x041e, [...u16(164), ...bstr("0.00")]),
    rec(0x00e0, xfRec(0, 0)),
    rec(0x00e0, xfRec(1, 0, 2 | 8 | 16)),
    rec(0x00e0, xfRec(1, 0, 2 | 8 | 16)),
    rec(0x00e0, xfRec(0, 0)),
    rec(0x00e0, xfRec(0, 164)),
    rec(0x00e0, xfRec(1, 164)),
    rec(0x00fc, sstData),
    rec(0x0017, [...u16(1), ...u16(0), ...u16(0), ...u16(0)]),
    bound1,
    bound2,
    rec(0x000a, [])
  ];
  let globalsLen = 0;
  for (const r of globals) globalsLen += r.length;
  new DataView(bound1.buffer).setUint32(4, globalsLen, true);
  new DataView(bound2.buffer).setUint32(4, globalsLen + sheet1.length, true);
  return buildCfb([{ name: "Workbook", data: concat([...globals, sheet1, sheet2]) }]);
}

const formulaXlsBin = buildFormulaXlsSample();
writeFileSync(join(outDir, "sheet-formula.xls"), formulaXlsBin);

/* ───────────────────────── BIFF5 样本（Book 流，BOF vers=0x0500）───────────────────────── */

function buildBiff5Sample() {
  const u16 = v => [v & 0xff, (v >> 8) & 0xff];
  const u32 = v => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff];
  const f64 = v => {
    const b = new ArrayBuffer(8);
    new DataView(b).setFloat64(0, v, true);
    return Array.from(new Uint8Array(b));
  };
  const concat = parts => {
    let total = 0;
    for (const p of parts) total += p.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };
  const rec = (id, data) => {
    const d = data instanceof Uint8Array ? data : Uint8Array.from(data);
    const out = new Uint8Array(4 + d.length);
    const dv = new DataView(out.buffer);
    dv.setUint16(0, id, true);
    dv.setUint16(2, d.length, true);
    out.set(d, 4);
    return out;
  };
  const ascii = s => Array.from(s).map(c => c.charCodeAt(0));
  const bof5 = dt => [...u16(0x0500), ...u16(dt), ...u16(0x0db2), ...u16(0x07cd), ...u32(0), ...u32(0)];
  // BIFF5 FONT（16 字节）：dyHeight(2) grbit(2) icv(2) bls(2) sss(2) uls(1) bFamily(1) bCharSet(1) reserved(1) cch(1)+name
  const fontRec5 = (heightTwips, opts = {}) => {
    const grbit = (opts.bold ? 1 : 0) | (opts.italic ? 2 : 0);
    const name = ascii(opts.name ?? "Arial");
    return [...u16(heightTwips), ...u16(grbit), ...u16(0x7fff), ...u16(opts.bold ? 700 : 400), ...u16(0), opts.underline ? 1 : 0, 2, 1, 0, name.length, ...name];
  };
  // BIFF5 XF（16 字节）：fontId(2) numFmtId(2) 4 flag(2) al(1) orient(1) indent(1) attr(1) 边框(2) 保留(2) 填充(2)
  const xfRec5 = (fontId, numFmtId, opts = {}) => {
    const b = new Array(16).fill(0);
    b[0] = fontId & 0xff;
    b[1] = (fontId >> 8) & 0xff;
    b[2] = numFmtId & 0xff;
    b[3] = (numFmtId >> 8) & 0xff;
    const attr = (opts.apply ?? 0x7c) & 0xff;
    b[6] = (opts.alignH ?? 0) | ((opts.alignV ?? 1) << 4) | (opts.wrap ? 0x08 : 0);
    b[7] = opts.orient ?? 0;
    b[8] = opts.indent ?? 0;
    b[9] = attr;
    const thin = opts.border ? [1, 0x40] : null;
    if (thin) {
      b[10] = thin[0] | (thin[0] << 4);
      b[11] = thin[0] | (thin[0] << 4);
    }
    if (opts.fill !== undefined) {
      b[14] = opts.fill & 0xff;
      b[15] = (opts.fill >> 8) & 0xff;
    }
    return b;
  };
  const formatRec5 = (ifmt, code) => rec(0x041e, [...u16(ifmt), ...u16(code.length), ...ascii(code)]);
  const boundSheet5 = name => rec(0x0085, [...u32(0), 0, 0, name.length, ...ascii(name)]);
  const label5 = (row, col, xf, text) => rec(0x0204, [...u16(row), ...u16(col), ...u16(xf), ...u16(text.length), ...ascii(text)]);
  const numberRec = (row, col, xf, val) => rec(0x0203, [...u16(row), ...u16(col), ...u16(xf), ...f64(val)]);
  const boolErr = (row, col, xf, val, isErr) => rec(0x0205, [...u16(row), ...u16(col), ...u16(xf), val, isErr, 0, 0]);
  const ptgRefRel = (row, col) => [0x24, ...u16(row), ...u16(col | 0xc000)];
  const ptgArea = (r1, c1, r2, c2) => [0x25, ...u16(r1), ...u16(r2), ...u16(c1 | 0xc000), ...u16(c2 | 0xc000)];
  const ptgFuncVar = (iftab, argc) => [0x22, ...u16(argc), ...u16(iftab)];
  const ptgStr5 = s => [0x17, s.length, ...ascii(s)];
  const formulaRec = (row, col, xf, tokens, cache) => {
    let res;
    if (typeof cache === "number") res = f64(cache);
    else if (typeof cache === "boolean") res = [cache ? 1 : 0, 0, 1, 0, 0xff, 0xff, 0, 0];
    else res = [0, 0, 0, 0, 0xff, 0xff, 0, 0];
    return rec(0x0006, [...u16(row), ...u16(col), ...u16(xf), ...res, ...u16(0), ...u32(0), ...u16(tokens.length), ...tokens]);
  };

  const rows = [];
  rows.push(label5(0, 0, 1, "BIFF5 Workbook Sample (Excel 5.0/95)"));
  rows.push(label5(1, 0, 2, "Product"), label5(1, 1, 2, "Qty"), label5(1, 2, 2, "Price"), label5(1, 3, 2, "Amount"), label5(1, 4, 2, "Note"));
  rows.push(label5(2, 0, 3, "Widget A"), numberRec(2, 1, 3, 10), numberRec(2, 2, 4, 2.5));
  rows.push(formulaRec(2, 3, 4, [...ptgRefRel(2, 1), ...ptgRefRel(2, 2), 0x05], 25));
  rows.push(label5(2, 4, 3, "FORMULA rgce"));
  rows.push(label5(3, 0, 3, "Widget B"), numberRec(3, 1, 3, 4), numberRec(3, 2, 4, 12.5));
  rows.push(formulaRec(3, 3, 4, [...ptgRefRel(3, 1), ...ptgRefRel(3, 2), 0x05], 50));
  rows.push(label5(3, 4, 3, "B*C"));
  rows.push(label5(4, 0, 3, "Widget C"), numberRec(4, 1, 3, 6), numberRec(4, 2, 4, 7.25));
  rows.push(formulaRec(4, 3, 4, [...ptgRefRel(4, 1), ...ptgRefRel(4, 2), 0x05], 43.5));
  rows.push(label5(4, 4, 3, "SUM below"));
  rows.push(label5(6, 0, 2, "Total"), label5(6, 1, 3, "SUM(D3:D5)"));
  rows.push(formulaRec(6, 3, 5, [...ptgArea(2, 3, 4, 3), ...ptgFuncVar(4, 1)], 118.5));
  rows.push(label5(7, 0, 2, "Average"), label5(7, 1, 3, "AVERAGE(D3:D5)"));
  rows.push(formulaRec(7, 3, 4, [...ptgArea(2, 3, 4, 3), ...ptgFuncVar(5, 1)], 39.5));
  rows.push(label5(9, 0, 3, "Text"), label5(9, 1, 3, "Text OK (LABEL single-byte)"));
  rows.push(boolErr(9, 3, 3, 1, 0), boolErr(9, 4, 3, 0x07, 1));
  rows.push(label5(11, 0, 3, "Formula result as string"), label5(11, 1, 3, "CONCAT"));
  rows.push(formulaRec(11, 2, 3, [...ptgStr5("Total="), ...ptgRefRel(6, 3), 0x08], { str: true }));
  rows.push(rec(0x0207, [...u16(11), ...ascii("Total=118.5")]));

  const sheet1 = concat([
    rec(0x0809, bof5(0x0010)),
    ...rows,
    // 合并 A1:E1
    rec(0x00e5, [...u16(1), ...u16(0), ...u16(0), ...u16(0), ...u16(4)]),
    // 列宽
    rec(0x007d, [...u16(0), ...u16(0), ...u16(18 * 256), ...u16(0), ...u16(0), ...u16(0)]),
    rec(0x007d, [...u16(1), ...u16(4), ...u16(14 * 256), ...u16(0), ...u16(0), ...u16(0)]),
    rec(0x000a, [])
  ]);

  const bound1 = boundSheet5("BIFF5 Sales");
  const globals = [
    rec(0x0809, bof5(0x0005)),
    rec(0x0042, u16(1252)), // CODEPAGE
    rec(0x0022, u16(0)), // DATEMODE
    rec(0x0031, fontRec5(220, { name: "Arial" })),
    rec(0x0031, fontRec5(220, { bold: true, name: "Arial" })),
    formatRec5(164, "0.00"),
    rec(0x00e0, xfRec5(0, 0)), // 0 默认
    rec(0x00e0, xfRec5(1, 0, { alignH: 2, apply: 0x70 })), // 1 标题
    rec(0x00e0, xfRec5(1, 0, { alignH: 2, fill: 1 | (27 << 6), apply: 0x70 })), // 2 表头（纯色浅青填充）
    rec(0x00e0, xfRec5(0, 0, { apply: 0x18 })), // 3 普通
    rec(0x00e0, xfRec5(0, 164, { alignH: 3, apply: 0x3c })), // 4 金额 0.00
    rec(0x00e0, xfRec5(1, 164, { alignH: 3, apply: 0x3c })), // 5 粗体金额
    bound1,
    rec(0x000a, [])
  ];
  let globalsLen = 0;
  for (const r of globals) globalsLen += r.length;
  new DataView(bound1.buffer).setUint32(4, globalsLen, true);
  return buildCfb([{ name: "Book", data: concat([...globals, sheet1]) }]);
}

const biff5Bin = buildBiff5Sample();
writeFileSync(join(outDir, "biff5-sample.xls"), biff5Bin);

/* ───────────────────────── ppt（PowerPoint 97 二进制）───────────────────────── */

function buildPptSample() {
  const concat = (...parts) => {
    const flat = parts.flat();
    let total = 0;
    for (const p of flat) total += p.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of flat) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };
  const le = (size, write) => {
    const b = new Uint8Array(size);
    write(new DataView(b.buffer));
    return b;
  };
  const i16 = v => le(2, dv => dv.setInt16(0, v, true));
  const u16b = v => le(2, dv => dv.setUint16(0, v, true));
  const i32b = v => le(4, dv => dv.setInt32(0, v, true));
  const u32b = v => le(4, dv => dv.setUint32(0, v, true));
  const utf16le = s =>
    le(s.length * 2, dv => {
      for (let i = 0; i < s.length; i++) dv.setUint16(i * 2, s.charCodeAt(i), true);
    });
  /** PPT 记录：verInst = (inst << 4) | ver，type u16，len u32，随后为负载 */
  const rec = (type, body, opts = {}) => {
    const out = new Uint8Array(8 + body.length);
    const dv = new DataView(out.buffer);
    dv.setUint16(0, (((opts.inst ?? 0) << 4) | (opts.ver ?? 0)) & 0xffff, true);
    dv.setUint16(2, type, true);
    dv.setUint32(4, body.length, true);
    out.set(body, 8);
    return out;
  };
  const prop = (opid, value) =>
    le(6, dv => {
      dv.setUint16(0, opid, true);
      dv.setUint32(2, value, true);
    });
  const fontEntity = name => rec(4023, concat(utf16le(name), u16b(0)));
  const shape = spec => {
    const fspParts = [u32b(spec.spid)];
    if (spec.flags !== undefined || spec.shapeType !== undefined) {
      let flags = spec.flags ?? 0;
      if (spec.shapeType !== undefined) flags |= 0x800;
      fspParts.push(u32b(flags));
      if (spec.shapeType !== undefined) fspParts.push(u16b(spec.shapeType));
    }
    const parts = [rec(0xf00a, concat(fspParts))];
    if (spec.props && spec.props.length > 0) {
      parts.push(rec(0xf00b, concat(spec.props.map(([o, v]) => prop(o, v))), { inst: spec.props.length }));
    }
    const [top, left, right, bottom] = spec.anchor;
    parts.push(rec(0xf010, concat(i16(top), i16(left), i16(right), i16(bottom))));
    if (spec.text) {
      parts.push(
        rec(
          0xf00d,
          concat(rec(3999, u32b(spec.text.type)), rec(4000, utf16le(spec.text.raw)), ...(spec.text.extra ?? [])),
          { ver: 0xf }
        )
      );
    }
    return rec(0xf004, concat(parts), { ver: 0xf });
  };
  /** SSSlideInfoAtom(1017)：16 字节负载，offset 10 处的 effectTransitionFlags 置隐藏位（bit2） */
  const slideInfoHidden = () => {
    const body = new Uint8Array(16);
    new DataView(body.buffer).setUint16(10, 1 << 2, true);
    return rec(1017, body);
  };
  const slide = (shapes, opts = {}) =>
    rec(
      1006,
      concat(
        rec(1036, rec(0xf003, concat(shapes.map(shape)), { ver: 0xf }), { ver: 0xf }),
        ...(opts.hidden ? [slideInfoHidden()] : [])
      ),
      { ver: 0xf }
    );
  const blip = (type, payload) => {
    const data = new Uint8Array(16 + (payload ? payload.length : 0));
    if (payload) data.set(payload, 16);
    return rec(type, data);
  };
  /** OfficeArtBSE(0xF007)：36 字节固定头 + 内嵌 BLIP 记录 */
  const bse = blipRec => rec(0xf007, concat(new Uint8Array(36), blipRec), { ver: 2 });

  /** 以 px 表示位置 → ClientAnchor 的 [top, left, right, bottom]（1px = 6 × 1/576 英寸） */
  const a = (x, y, w, h) => [y * 6, x * 6, (x + w) * 6, (y + h) * 6];

  const png = makePng(240, 160, (x, y, w, h) => {
    const cx = x - w / 2;
    const cy = y - h / 2;
    if (cx * cx + cy * cy < 40 * 40) return [255, 255, 255];
    const t = (x / w + y / h) / 2;
    return [26 + (77 - 26) * t, 109 + (155 - 109) * t, 255];
  });

  /* ── 第 1 页：标题 + 几何预设 / 渐变 / 虚线 / 翻转 / 文本框 / PNG ── */
  const title1 = "OpenLoom FileViewer 幻灯片预览\r.ppt · 阶段 B：几何 / 样式 / 图片";
  const t1Len = title1.indexOf("\r") + 1;
  const t1Rest = title1.length + 1 - t1Len;
  const titleStyle = rec(
    4001,
    concat(
      // 段落区：两段均居中
      i32b(t1Len), i16(0), u32b(0x0800), u16b(1),
      i32b(t1Rest), i16(0), u32b(0x0800), u16b(1),
      // 字符区：第一段 40pt 蓝色粗体 微软雅黑；第二段 20pt 灰蓝
      i32b(t1Len), u32b(0x70001), u16b(1), u16b(2), u16b(4000), u32b(0x00ff6d1a),
      i32b(t1Rest), u32b(0x60000), u16b(2000), u32b(0x008b7464)
    )
  );

  /* ── 第 2 页：字符 / 段落 / 母版文字样式 ── */
  const paras2 = [
    "字符样式：粗体 · 24pt · 红色 · 微软雅黑",
    "斜体 · 下划线 · 删除线 · 阴影 · 浮雕（继承母版 20pt 粗体）",
    "段落：项目符号 · 行距 1.5 · 段前 12pt · 段后 6pt · 缩进 20 / -10 px",
    "第二级大纲：继承母版 18pt · 灰蓝色"
  ];
  const raw2 = paras2.join("\r");
  const lens2 = [paras2[0].length + 1, paras2[1].length + 1, paras2[2].length + 1, paras2[3].length + 1];
  const bodyStyle = rec(
    4001,
    concat(
      // 段落区：缩进级别增量 1 → 0 → 0 → 1（最后为第 2 级）
      i32b(lens2[0]), i16(1), u32b(0x0800), u16b(1), // 居中
      i32b(lens2[1]), i16(0), u32b(0x0800), u16b(2), // 右对齐
      i32b(lens2[2]), i16(0), u32b(0x7d81), u16b(1), u16b(0x2022), u16b(0), u16b(1500), u16b(96), u16b(48), u16b(120), i16(-60), // 项目符号、行距 1.5、段前 12pt、段后 6pt、缩进
      i32b(lens2[3]), i16(1), u32b(0), // 第 2 级，继承母版
      // 字符区
      i32b(lens2[0]), u32b(0x70001), u16b(1), u16b(2), u16b(2400), u32b(0x000000ff), // 粗体 24pt 红 微软雅黑
      i32b(lens2[1]), u32b(0xfffe), u16b(0x0316), // 斜体 / 下划线 / 删除线 / 阴影 / 浮雕
      i32b(lens2[2]), u32b(0), // 继承母版
      i32b(lens2[3]), u32b(0x40000), u32b(0x008b7464) // 灰蓝
    )
  );

  /* ── 第 3 页：BStoreContainer → BSE → BLIP 顺序映射 ── */
  const paras3 = [
    "BSE 1：PNG 光栅图（正常渲染）",
    "BSE 2：PICT 矢量图（PICT v2，由 core 光栅化绘制）",
    "BSE 3：损坏 / 未知 BLIP 数据（占位框，告警 ppt.image 一次）"
  ];
  const raw3 = paras3.join("\r");

  // 页面 4:3：9600 × 7200（1/576 英寸 → 1600 × 1200 px）
  const slides = [
    slide([
      { spid: 2, anchor: a(100, 60, 1400, 220), text: { type: 0, raw: title1, extra: [titleStyle] } },
      {
        spid: 3,
        anchor: a(100, 380, 550, 240),
        shapeType: 9, // hexagon
        props: [
          [0x01bb, 1],
          [0x0180, 3], // 线性渐变
          [0x0181, 0x00ff6d1a], // #1A6DFF
          [0x0183, 0x00f65c8b], // #8B5CF6
          [0x018b, 2700000] // 45° → angleDeg 135
        ]
      },
      {
        spid: 4,
        anchor: a(700, 380, 200, 240),
        shapeType: 12, // star5
        props: [
          [0x01bb, 1],
          [0x0181, 0x000b9ef5], // #F59E0B
          [0x01c0, 0x0037291f], // #1F2937
          [0x01cb, 19050], // 2px
          [0x01ce, 4] // dashDot
        ]
      },
      {
        spid: 5,
        anchor: a(950, 400, 320, 180),
        shapeType: 13, // rightArrow
        flags: 0x40, // flipH
        props: [
          [0x01bb, 1],
          [0x0181, 0x005ec522] // #22C55E
        ]
      },
      {
        spid: 6,
        anchor: a(100, 690, 720, 280),
        text: { type: 4, raw: "FOPT 文本框\r垂直居中 · 自动换行 · 内边距 10 / 4 / 12 / 3 px" },
        props: [
          [0x0087, 1], // anchor middle
          [0x0085, 1], // wrap
          [0x0081, 95250], // 10px
          [0x0082, 38100], // 4px
          [0x0083, 114300], // 12px
          [0x0084, 28575] // 3px
        ]
      },
      { spid: 7, anchor: a(1000, 700, 360, 240), props: [[0x0104, 1]] }
    ]),
    slide([
      { spid: 2, anchor: a(100, 60, 1400, 220), text: { type: 0, raw: "文字样式：字符 / 段落 / 母版" } },
      { spid: 3, anchor: a(100, 330, 1150, 620), text: { type: 4, raw: raw2, extra: [bodyStyle] } }
    ]),
    slide([
      { spid: 2, anchor: a(100, 60, 1400, 220), text: { type: 0, raw: "图片：BStoreContainer → BSE 顺序映射" } },
      { spid: 3, anchor: a(100, 360, 360, 240), props: [[0x0104, 1]] },
      { spid: 4, anchor: a(520, 360, 360, 240), props: [[0x0104, 2]] },
      { spid: 5, anchor: a(940, 360, 360, 240), props: [[0x0104, 3]] },
      { spid: 6, anchor: a(100, 660, 1200, 300), text: { type: 4, raw: raw3 } }
    ]),
    // 第 4 页（阶段 F）：BSE 4 = EMF、BSE 5 = WMF，形状以 FOPT pib 引用
    slide([
      { spid: 2, anchor: a(100, 60, 1400, 220), text: { type: 0, raw: "阶段 F：EMF / WMF 矢量图（BSE 4 / 5）" } },
      { spid: 3, anchor: a(300, 360, 360, 240), props: [[0x0104, 4]] },
      { spid: 4, anchor: a(760, 360, 360, 240), props: [[0x0104, 5]] },
      {
        spid: 5,
        anchor: a(100, 660, 1200, 300),
        text: { type: 4, raw: "BSE 4：EMF 矢量图（0xF01A，16 字节 UID + tag + 34 字节 metafileHeader + EMF）\rBSE 5：WMF 矢量图（0xF01B，Placeable WMF + 34 字节 metafileHeader）\r前 3 个 BSE 保持原样（1=PNG、2=PICT 矢量、3=空 PNG 告警）" }
      }
    ], { hidden: true })
  ];

  // 文档级资源：字体表、配色方案（索引 1 → 默认文字色 #1F2937）、标题/正文母版文本样式
  const fontCollection = rec(2005, concat(fontEntity("Calibri"), fontEntity("Arial"), fontEntity("微软雅黑")), { ver: 0xf });
  const colorScheme = rec(
    2032,
    le(32, dv => {
      dv.setUint32(0, 0x00ffffff, true); // 索引 0 背景 → #FFFFFF
      dv.setUint32(4, 0x0037291f, true); // 索引 1 文字 → #1F2937
    })
  );
  const titleMaster = rec(4003, concat(u16b(1), u32b(0x0800), u16b(1), u32b(0x20001), u16b(1), u16b(3600)), { inst: 0 });
  const bodyMaster = rec(
    4003,
    concat(
      u16b(2),
      u32b(0), u32b(0x20001), u16b(1), u16b(2000), // 1 级：粗体 20pt
      u32b(0), u32b(0x20000), u16b(1800) // 2 级：18pt
    ),
    { inst: 4 }
  );

  const cx = 9600;
  const cy = 7200;
  const docRec = rec(
    1000,
    concat([rec(1001, concat([u32b(cx), u32b(cy), new Uint8Array(16)])), fontCollection, colorScheme, titleMaster, bodyMaster]),
    { ver: 0xf }
  );
  const slwt = rec(4080, concat(slides.map((_, i) => rec(1011, u32b(i + 1)))), { inst: 0, ver: 0xf });
  const pdLen = 8 + slides.length * 4;
  let offset = docRec.length + pdLen + slwt.length;
  const offsets = [];
  for (const s of slides) {
    offsets.push(offset);
    offset += s.length;
  }
  const pdRec = rec(6001, concat(offsets.map(o => u32b(o))), { inst: 0, ver: 0 });
  const bstore = rec(
    0xf001,
    concat(
      bse(blip(0xf01e, png)), // 1：PNG
      bse(blip(0xf01c, concat(new Uint8Array([0xff]), PICT_IMAGE))), // 2：PICT（0xF01C，16 字节 UID + tag 0xFF + PICT v2）
      bse(blip(0xf01e)), // 3：无有效图像负载（损坏 / 未知）
      // 阶段 F：4：EMF、5：WMF（blip() 已写入 16 字节 UID，payload = 1 字节 tag + 34 字节 metafileHeader + 原始图元文件）
      bse(blip(0xf01a, concat(new Uint8Array([0]), makeMetaHeader34(EMF_IMAGE, 96, 48), EMF_IMAGE))),
      bse(blip(0xf01b, concat(new Uint8Array([0]), makeMetaHeader34(WMF_IMAGE, 96, 48), WMF_IMAGE)))
    ),
    { inst: 5, ver: 0xf } // recInstance = BSE 数量
  );
  const stream = concat([docRec, pdRec, slwt, ...slides, bstore]);
  return buildCfb([{ name: "PowerPoint Document", data: stream }]);
}

const pptBin = buildPptSample();
writeFileSync(join(outDir, "slide-sample.ppt"), pptBin);

/* ───────────────────────── image / pdf ───────────────────────── */

/** 生成 24bpp BMP（BITMAPINFOHEADER，bottom-up，BI_RGB） */
function makeBmp24(w, h, pixel) {
  const rowSize = (w * 3 + 3) & ~3;
  const dataSize = rowSize * h;
  const out = Buffer.alloc(54 + dataSize);
  out.write("BM", 0, "ascii");
  out.writeUInt32LE(54 + dataSize, 2);
  out.writeUInt32LE(0, 6);
  out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14);
  out.writeInt32LE(w, 18);
  out.writeInt32LE(h, 22);
  out.writeUInt16LE(1, 26);
  out.writeUInt16LE(24, 28);
  out.writeUInt32LE(0, 30);
  out.writeUInt32LE(dataSize, 34);
  out.writeInt32LE(2835, 38);
  out.writeInt32LE(2835, 42);
  out.writeUInt32LE(0, 46);
  out.writeUInt32LE(0, 50);
  for (let y = 0; y < h; y++) {
    const dstRow = 54 + (h - 1 - y) * rowSize;
    for (let x = 0; x < w; x++) {
      const [r, g, b] = pixel(x, y, w, h);
      const o = dstRow + x * 3;
      out[o] = b & 0xff;
      out[o + 1] = g & 0xff;
      out[o + 2] = r & 0xff;
    }
  }
  return out;
}

/** 把 PNG 数据包装成单条目 ICO（目录项宽高 64） */
function makeIcoFromPng(png) {
  const hdr = Buffer.alloc(22);
  hdr.writeUInt16LE(0, 0);
  hdr.writeUInt16LE(1, 2);
  hdr.writeUInt16LE(1, 4);
  hdr[6] = 64;
  hdr[7] = 64;
  hdr[8] = 0;
  hdr[9] = 0;
  hdr.writeUInt16LE(1, 10);
  hdr.writeUInt16LE(32, 12);
  hdr.writeUInt32LE(png.length, 14);
  hdr.writeUInt32LE(22, 18);
  return Buffer.concat([hdr, png]);
}

const imgPng = makePng(160, 100, (x, y, w, h) => {
  const tx = x / (w - 1);
  const ty = y / (h - 1);
  return [30 + 200 * tx, 90 + 120 * ty, 230 - 160 * tx, 255];
});
writeFileSync(join(outDir, "image-sample.png"), imgPng);

const imgSvg = Buffer.from(makeSvg("SVG 图片"), "utf8");
writeFileSync(join(outDir, "image-sample.svg"), imgSvg);

const imgBmp = makeBmp24(160, 100, (x, y, w, h) => {
  const tx = x / (w - 1);
  const ty = y / (h - 1);
  const inCircle = (x - 52) ** 2 + (y - 50) ** 2 < 30 ** 2;
  if (inCircle) return [249, 115, 22];
  return [235 - 120 * ty, 244 - 140 * tx, 255 - 80 * ty];
});
writeFileSync(join(outDir, "image-sample.bmp"), imgBmp);

const imgTiff = makeTiff({
  width: 64,
  height: 64,
  pixel: (x, y, w, h) => {
    const left = x < w / 2;
    const top = y < h / 2;
    if (left && top) return [26, 109, 255];
    if (!left && top) return [249, 115, 22];
    if (left) return [34, 197, 94];
    return [139, 92, 246];
  }
});
writeFileSync(join(outDir, "image-sample.tiff"), imgTiff);

const imgEmf = makeEmf({ width: 160, height: 80, text: "EMF 图片" });
writeFileSync(join(outDir, "image-sample.emf"), imgEmf);

const imgWmf = makeWmf({ width: 160, height: 80, text: "WMF Sample" });
writeFileSync(join(outDir, "image-sample.wmf"), imgWmf);

const imgPict = makePict({ width: 160, height: 80, text: "PICT Sample" });
writeFileSync(join(outDir, "image-sample.pict"), imgPict);

const imgIco = makeIcoFromPng(
  makePng(64, 64, (x, y, w, h) => {
    const tx = x / (w - 1);
    const ty = y / (h - 1);
    return [26 + 120 * tx, 109 + 80 * ty, 255 - 90 * ty, 255];
  })
);
writeFileSync(join(outDir, "image-sample.ico"), imgIco);

/** 手写 3 页合规 PDF（可压缩内容流、矢量、渐变、图像、表单、中文 Type0、旋转页） */
function makePdfSample() {
  const objs = [];
  let seq = 0;
  const reserve = () => {
    seq++;
    objs[seq - 1] = null;
    return seq;
  };
  const set = (id, v) => {
    objs[id - 1] = v;
  };
  const mkStream = (dictBody, data, compress = false) => {
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data, "latin1");
    const body = compress ? deflateSync(raw) : raw;
    const extra = compress ? " /Filter /FlateDecode" : "";
    const head = `<< ${dictBody ? dictBody + " " : ""}${extra ? extra.trim() + " " : ""}/Length ${body.length} >>\nstream\n`;
    return Buffer.concat([Buffer.from(head, "latin1"), body, Buffer.from("\nendstream", "latin1")]);
  };

  const idCatalog = reserve();
  const idPages = reserve();
  const idPage1 = reserve();
  const idContent1 = reserve();
  const idPage2 = reserve();
  const idContent2 = reserve();
  const idPage3 = reserve();
  const idContent3 = reserve();
  const idRes1 = reserve();
  const idRes2 = reserve();
  const idF1 = reserve();
  const idF2 = reserve();
  const idF3 = reserve();
  const idF4 = reserve();
  const idGS1 = reserve();
  const idGS2 = reserve();
  const idP1 = reserve();
  const idP2 = reserve();
  const idS1 = reserve();
  const idS2 = reserve();
  const idS3 = reserve();
  const idFnAxial = reserve();
  const idFnRadial = reserve();
  const idIm1 = reserve();
  const idSmask = reserve();
  const idIm2 = reserve();
  const idCsIndexed = reserve();
  const idFm1 = reserve();
  const idCidFont = reserve();
  const idToUnicode = reserve();
  const idFontDesc = reserve();
  const idInfo = reserve();

  // 图像数据
  const im1W = 120;
  const im1H = 80;
  const im1 = Buffer.alloc(im1W * im1H * 3);
  const smask = Buffer.alloc(im1W * im1H);
  for (let y = 0; y < im1H; y++) {
    for (let x = 0; x < im1W; x++) {
      const i = y * im1W + x;
      im1[i * 3] = Math.round(30 + 170 * (x / (im1W - 1)));
      im1[i * 3 + 1] = Math.round(190 - 120 * (y / (im1H - 1)));
      im1[i * 3 + 2] = Math.round(230 - 110 * (x / (im1W - 1)));
      smask[i] = Math.round(255 - 170 * (x / (im1W - 1)));
    }
  }
  set(
    idIm1,
    mkStream(
      `/Type /XObject /Subtype /Image /Width ${im1W} /Height ${im1H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask ${idSmask} 0 R`,
      im1,
      true
    )
  );
  set(
    idSmask,
    mkStream(`/Type /XObject /Subtype /Image /Width ${im1W} /Height ${im1H} /ColorSpace /DeviceGray /BitsPerComponent 8`, smask, true)
  );

  const im2W = 40;
  const im2H = 40;
  const im2 = Buffer.alloc(im2W * im2H);
  for (let y = 0; y < im2H; y++) {
    for (let x = 0; x < im2W; x++) {
      im2[y * im2W + x] = ((x >> 3) + (y >> 3)) & 3;
    }
  }
  set(idCsIndexed, `[/Indexed /DeviceRGB 3 <FF3B3034C759007AFFFFB300>]`);
  set(
    idIm2,
    mkStream(
      `/Type /XObject /Subtype /Image /Width ${im2W} /Height ${im2H} /ColorSpace ${idCsIndexed} 0 R /BitsPerComponent 8`,
      im2,
      true
    )
  );

  // 表单 XObject
  const formContent = [
    "0.93 0.96 1 rg 0 0 160 50 re f",
    "0.1 0.4 0.9 RG 1.5 w 0.75 0.75 158.5 48.5 re S",
    "0.07 0.16 0.35 rg BT /F3 14 Tf 12 30 Td (Form XObject) Tj ET",
    "0.3 0.35 0.45 rg BT /F1 9 Tf 12 14 Td (clipped to BBox, own resources) Tj ET"
  ].join("\n");
  set(
    idFm1,
    mkStream(
      `/Type /XObject /Subtype /Form /BBox [0 0 160 50] /Matrix [1 0 0 1 0 0] /Resources << /Font << /F3 ${idF3} 0 R /F1 ${idF1} 0 R >> >>`,
      formContent,
      true
    )
  );

  // 字体
  set(idF1, `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>`);
  set(idF3, `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>`);
  set(idF4, `<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>`);
  set(
    idF2,
    `<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [${idCidFont} 0 R] /ToUnicode ${idToUnicode} 0 R >>`
  );
  set(
    idCidFont,
    `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 2 >> /FontDescriptor ${idFontDesc} 0 R /DW 1000 /W [] >>`
  );
  set(
    idFontDesc,
    `<< /Type /FontDescriptor /FontName /STSong-Light /Flags 4 /FontBBox [-25 -254 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 93 >>`
  );
  const cmap = [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin",
    "begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Adobe-Identity-UCS def",
    "/CMapType 2 def",
    "1 begincodespacerange",
    "<0000> <FFFF>",
    "endcodespacerange",
    "1 beginbfrange",
    "<4E00> <9FFF> <4E00>",
    "endbfrange",
    "endcmap",
    "CMapName currentdict /CMap defineresource pop",
    "end",
    "end"
  ].join("\n");
  set(idToUnicode, mkStream("", cmap, true));

  // ExtGState / 渐变 / 图案
  set(idGS1, `<< /Type /ExtGState /ca 0.5 /CA 0.5 /LW 2 >>`);
  set(idGS2, `<< /Type /ExtGState /BM /Multiply /ca 0.85 >>`);
  set(idFnAxial, `<< /FunctionType 2 /Domain [0 1] /C0 [0.1 0.35 0.9] /C1 [0.95 0.45 0.1] /N 1 >>`);
  set(idFnRadial, `<< /FunctionType 2 /Domain [0 1] /C0 [1 0.95 0.7] /C1 [0.82 0.15 0.25] /N 1 >>`);
  set(
    idS1,
    `<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 516 0] /Function ${idFnAxial} 0 R /Extend [true true] >>`
  );
  set(
    idS2,
    `<< /ShadingType 3 /ColorSpace /DeviceRGB /Coords [0 0 0 0 0 60] /Function ${idFnRadial} 0 R /Extend [true true] >>`
  );
  set(
    idS3,
    `<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 200 0] /Function ${idFnAxial} 0 R /Extend [true true] >>`
  );
  set(idP1, `<< /Type /Pattern /PatternType 2 /Shading ${idS1} 0 R /Matrix [1 0 0 1 48 440] >>`);
  set(idP2, `<< /Type /Pattern /PatternType 2 /Shading ${idS2} 0 R /Matrix [1 0 0 1 380 385] >>`);

  // 资源（第 1 页继承自 Pages，第 2 页覆盖，第 3 页继承）
  set(
    idRes1,
    `<< /Font << /F1 ${idF1} 0 R /F2 ${idF2} 0 R /F3 ${idF3} 0 R /F4 ${idF4} 0 R >> /ExtGState << /GS1 ${idGS1} 0 R /GS2 ${idGS2} 0 R >> /Pattern << /P1 ${idP1} 0 R /P2 ${idP2} 0 R >> /Shading << /S3 ${idS3} 0 R >> /XObject << /Im1 ${idIm1} 0 R /Im2 ${idIm2} 0 R /Fm1 ${idFm1} 0 R >> >>`
  );
  set(
    idRes2,
    `<< /Font << /F1 ${idF1} 0 R /F2 ${idF2} 0 R /F3 ${idF3} 0 R >> /ExtGState << /GS2 ${idGS2} 0 R >> /XObject << /Im1 ${idIm1} 0 R /Im2 ${idIm2} 0 R >> >>`
  );

  // 内联灰度图：8×8 校验图案（字节全部 ≥0x80，避免与空白 / EI 冲突）
  const inlineGray = Array.from({ length: 64 }, (_, i) => String.fromCharCode(0x80 + ((i * 3) & 0x7f))).join("");

  const c1 = [
    "/GS1 gs 0.1 0.35 0.9 rg 48 640 516 56 re f",
    "0.12 0.15 0.2 rg",
    "BT /F3 26 Tf 48 746 Td (OpenLoom PDF Sample) Tj ET",
    "BT /F1 13 Tf 48 714 Td [(OpenLoom) -80 (PDF) 40 (Plugin)] TJ ET",
    "0.15 0.18 0.24 rg BT /F1 11 Tf 48 622 Td (Self-contained PDF parser and Canvas renderer: shapes, text, gradients, images and CJK.) Tj ET",
    "0.85 0.2 0.2 rg 48 560 120 40 re f",
    "0.1 0.55 0.3 RG 3 w 190 560 120 40 re S",
    "[6 3] 0 d 0.4 0.4 0.4 RG 2 w 48 530 m 310 530 l S",
    "[] 0 d",
    "0.9 0.2 0.4 0.05 k 340 560 120 40 re f",
    "0.95 0.55 0.1 RG 3 w 300 455 m 340 515 420 515 460 455 c 420 395 340 395 300 455 c S",
    "/Pattern cs /P1 scn 48 440 516 50 re f",
    "/Pattern cs /P2 scn 280 350 190 70 re f",
    "0.2 0.65 0.45 rg 0.1 0.4 0.7 RG 2 w 48 350 200 70 re B",
    "q 48 270 200 60 re W n 0 0 0 rg /S3 sh Q",
    "q 120 0 0 80 48 180 cm /Im1 Do Q",
    "q 80 0 0 80 190 180 cm /Im2 Do Q",
    "q 1 0 0 1 300 190 cm /Fm1 Do Q",
    `q 40 0 0 40 490 190 cm BI /W 8 /H 8 /CS /DeviceGray /BPC 8 ID ${inlineGray} EI Q`,
    "0.1 0.12 0.16 rg BT /F2 22 Tf 48 120 Td <4E2D65879884E6D48BD5> Tj ET",
    "BT /F1 10 Tf 48 96 Td (CJK Type0 font with ToUnicode CMap) Tj ET",
    "0.45 0.5 0.57 rg BT /F4 9 Tf 48 40 Td (OpenLoom FileViewer - pdf-plugin sample - page 1 / 3) Tj ET"
  ].join("\n");

  const c2 = [
    "0.12 0.15 0.2 rg BT /F3 22 Tf 48 740 Td (Page 2 - Images, Clipping and Transforms) Tj ET",
    "0.93 0.94 0.96 rg 48 540 180 140 re f",
    "q 48 540 180 140 re W n q 180 0 0 140 48 540 cm /Im1 Do Q Q",
    "q 140 0 0 140 250 540 cm /Im2 Do Q",
    "q /GS2 gs 0.95 0.55 0.1 rg 160 620 110 60 re f Q",
    "0.2 0.25 0.65 rg BT /F1 14 Tf 0.966 0.259 -0.259 0.966 48 500 Tm (Rotated text via Tm matrix) Tj ET",
    "BT /F1 8 Tf 2.2 0 0 2.2 48 450 Tm (Scaled 2.2x via Tm) Tj ET",
    "BT /F3 28 Tf 2 Tr 1 0.4 0.1 RG 0.8 w 48 380 Td (Outlined Text) Tj ET 0 Tr",
    "0.15 0.45 0.85 rg 60 240 180 80 re 100 265 100 30 re f*",
    "0.12 0.15 0.2 rg BT /F2 16 Tf 48 190 Td <81EA7ED86587672C6846793A4F8B> Tj 0 -26 Td <53EF81EA7ED8591A884C6587672C> Tj ET",
    "0.45 0.5 0.57 rg BT /F1 9 Tf 48 40 Td (OpenLoom FileViewer - pdf-plugin sample - page 2 / 3) Tj ET"
  ].join("\n");

  const c3 = [
    "0.12 0.15 0.2 rg BT /F3 24 Tf 40 540 Td (Page 3 - Rotated 90 deg) Tj ET",
    "BT /F1 12 Tf 40 510 Td (MediaBox [0 0 400 600], /Rotate 90) Tj ET",
    "0.2 0.6 0.3 rg 40 420 320 50 re f",
    "0.1 0.4 0.8 RG 4 w 40 320 320 70 re S 40 355 m 360 355 l S",
    "0.12 0.15 0.2 rg BT /F2 18 Tf 40 270 Td <65CB8F6C9875> Tj ET",
    "0.45 0.5 0.57 rg BT /F1 9 Tf 40 40 Td (Resources inherited from /Pages tree) Tj ET"
  ].join("\n");

  set(idContent1, mkStream("", c1, true));
  set(idContent2, mkStream("", c2, true));
  set(idContent3, mkStream("", c3, true));
  // 第 1 页无 Resources → 继承 Pages；第 2 页自建；第 3 页继承 Pages 且覆盖 MediaBox / Rotate
  set(idPage1, `<< /Type /Page /Parent ${idPages} 0 R /Contents ${idContent1} 0 R >>`);
  set(idPage2, `<< /Type /Page /Parent ${idPages} 0 R /Contents ${idContent2} 0 R /Resources ${idRes2} 0 R >>`);
  set(
    idPage3,
    `<< /Type /Page /Parent ${idPages} 0 R /Contents ${idContent3} 0 R /MediaBox [0 0 400 600] /Rotate 90 >>`
  );
  set(
    idPages,
    `<< /Type /Pages /Kids [${idPage1} 0 R ${idPage2} 0 R ${idPage3} 0 R] /Count 3 /MediaBox [0 0 612 792] /Resources ${idRes1} 0 R >>`
  );
  set(idCatalog, `<< /Type /Catalog /Pages ${idPages} 0 R >>`);
  set(idInfo, `<< /Title (OpenLoom PDF Sample) /Author (OpenLoom FileViewer) >>`);

  // 组装文件与交叉引用表
  let out = Buffer.from("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n", "latin1");
  const offsets = [];
  for (let i = 0; i < objs.length; i++) {
    offsets[i] = out.length;
    const body = objs[i];
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body ?? "", "latin1");
    out = Buffer.concat([
      out,
      Buffer.from(`${i + 1} 0 obj\n`, "latin1"),
      buf,
      Buffer.from("\nendobj\n", "latin1")
    ]);
  }
  const xrefOffset = out.length;
  let xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 0; i < objs.length; i++) xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  xref += `trailer\n<< /Size ${objs.length + 1} /Root ${idCatalog} 0 R /Info ${idInfo} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.concat([out, Buffer.from(xref, "latin1")]);
}

const pdfSample = makePdfSample();
writeFileSync(join(outDir, "pdf-sample.pdf"), pdfSample);

/* ───────────────────────── CAD 样本（DXF 文本 + 合成 R2000 DWG） ───────────────────────── */

function makeCadDxf() {
  const rec = [];
  const add = (code, value) => rec.push(String(code), String(value));
  add(0, "SECTION"); add(2, "HEADER"); add(9, "$ACADVER"); add(1, "AC1015"); add(9, "$INSUNITS"); add(70, 4); add(0, "ENDSEC");
  add(0, "SECTION"); add(2, "TABLES");
  add(0, "TABLE"); add(2, "LAYER"); add(70, 5);
  for (const [name, color, lw, ltype] of [
    ["0", 7, 0, "CONTINUOUS"],
    ["WALLS", 7, 25, "CONTINUOUS"],
    ["FURNITURE", 3, 18, "CONTINUOUS"],
    ["DIM", 2, 13, "DASHED"],
    ["ANNOTATION", 1, 18, "CONTINUOUS"]
  ]) {
    add(0, "LAYER"); add(2, name); add(70, 0); add(62, color); add(6, ltype); add(370, lw);
  }
  add(0, "ENDTAB");
  add(0, "ENDSEC");
  add(0, "SECTION"); add(2, "ENTITIES");
  const line = (layer, x1, y1, x2, y2) => {
    add(0, "LINE"); add(8, layer); add(10, x1); add(20, y1); add(11, x2); add(21, y2);
  };
  add(0, "LWPOLYLINE"); add(8, "WALLS"); add(90, 4); add(70, 1);
  add(10, 0); add(20, 0); add(10, 120); add(20, 0); add(10, 120); add(20, 80); add(10, 0); add(20, 80);
  line("WALLS", 55, 0, 55, 55);
  line("WALLS", 55, 55, 120, 55);
  add(0, "ARC"); add(8, "WALLS"); add(10, 55); add(20, 55); add(40, 18); add(50, 180); add(51, 270);
  add(0, "CIRCLE"); add(8, "FURNITURE"); add(10, 85); add(20, 30); add(40, 12);
  add(0, "ELLIPSE"); add(8, "FURNITURE"); add(10, 28); add(20, 28); add(11, 14); add(21, 0); add(40, 0.6); add(41, 0); add(42, 6.283185307179586);
  add(0, "LWPOLYLINE"); add(8, "FURNITURE"); add(90, 4); add(70, 1);
  add(10, 8); add(20, 62); add(42, 0.4); add(10, 42); add(20, 62); add(10, 42); add(20, 74); add(42, 0.4); add(10, 8); add(20, 74);
  line("DIM", 55, 66, 120, 66);
  add(0, "SOLID"); add(8, "FURNITURE"); add(10, 100); add(20, 10); add(11, 112); add(21, 10); add(12, 100); add(22, 18); add(13, 112); add(23, 18);
  add(0, "TEXT"); add(8, "ANNOTATION"); add(10, 6); add(20, 90); add(40, 6); add(1, "OpenLoom CAD Preview");
  add(0, "MTEXT"); add(8, "ANNOTATION"); add(10, 6); add(20, 72); add(40, 3.2); add(71, 1); add(1, "DXF sample: LINE / ARC / CIRCLE / ELLIPSE / LWPOLYLINE / TEXT / MTEXT");
  add(0, "ENDSEC"); add(0, "EOF");
  return rec.join("\n") + "\n";
}

class CadBitWriter {
  bytes = [];
  bitPos = 0;
  bit(v) {
    const byteIdx = this.bitPos >> 3;
    if (byteIdx >= this.bytes.length) this.bytes.push(0);
    if (v & 1) this.bytes[byteIdx] |= 1 << (7 - (this.bitPos & 7));
    this.bitPos++;
  }
  bits(value, n) {
    for (let i = n - 1; i >= 0; i--) this.bit((value >>> i) & 1);
  }
  byte(v) {
    this.bits(v & 0xff, 8);
  }
  bytesLE(value, n) {
    for (let i = 0; i < n; i++) this.byte((value >>> (8 * i)) & 0xff);
  }
  double(v) {
    const buf = Buffer.alloc(8);
    buf.writeDoubleLE(v, 0);
    for (const b of buf) this.byte(b);
  }
  patchBits(offset, value, n) {
    for (let i = 0; i < n; i++) {
      const p = offset + i;
      const mask = 1 << (7 - (p & 7));
      if ((value >>> (n - 1 - i)) & 1) this.bytes[p >> 3] |= mask;
      else this.bytes[p >> 3] &= ~mask;
    }
  }
  patchLe32(offset, value) {
    for (let i = 0; i < 4; i++) this.patchBits(offset + i * 8, (value >>> (8 * i)) & 0xff, 8);
  }
}

function makeCadDwg() {
  const lines = [
    [0, 0, 120, 0, 7], [120, 0, 120, 80, 7], [120, 80, 0, 80, 7], [0, 80, 0, 0, 7],
    [55, 0, 55, 55, 7], [55, 55, 120, 55, 7],
    [55, 55, 63, 42, 1],
    [85, 20, 97, 20, 3], [97, 20, 97, 32, 3], [97, 32, 85, 32, 3], [85, 32, 85, 20, 3],
    [20, 14, 42, 14, 3], [20, 26, 42, 26, 3],
    [63, 66, 120, 66, 2]
  ];
  const dataSize = 60;
  const stride = 2 + dataSize;
  const makeLine = (idx, x1, y1, x2, y2, colorIdx) => {
    const w = new CadBitWriter();
    w.bits(0b01, 2);
    w.byte(0x13);
    const bitsizeOffset = w.bitPos;
    w.bytesLE(0, 4);
    w.byte(0x01);
    w.byte(idx + 1);
    w.bits(0b10, 2);
    w.bit(0);
    w.bits(2, 2);
    w.bits(0b10, 2);
    w.bit(0);
    w.bits(0b01, 2);
    w.byte(colorIdx);
    w.bits(0b01, 2);
    w.bits(0, 2);
    w.bits(0, 2);
    w.bits(0b10, 2);
    w.byte(29);
    w.bit(1);
    w.double(x1);
    w.bits(0b11, 2);
    w.double(x2);
    w.double(y1);
    w.bits(0b11, 2);
    w.double(y2);
    w.bit(1);
    w.bit(1);
    const hdlStart = w.bitPos;
    w.patchLe32(bitsizeOffset, hdlStart);
    w.byte(0);
    w.byte(0);
    w.byte(0);
    w.byte(0);
    const body = w.bytes.slice();
    while (body.length < dataSize) body.push(0);
    return body;
  };
  const page = [];
  const pageLen = 2 + 3 + (lines.length - 1) * 2;
  page.push((pageLen >> 8) & 0xff, pageLen & 0xff);
  const pushUmc = value => {
    let v = value;
    while (v >= 0x80) {
      page.push((v & 0x7f) | 0x80);
      v = Math.floor(v / 128);
    }
    page.push(v);
  };
  const pushMc = value => {
    let v = value;
    while (v > 0x3f) {
      page.push((v & 0x7f) | 0x80);
      v = Math.floor(v / 128);
    }
    page.push(v);
  };
  pushUmc(1);
  pushMc(0x100);
  for (let i = 1; i < lines.length; i++) {
    pushUmc(1);
    pushMc(stride);
  }
  const header = new Uint8Array(0x100);
  const magic = "AC1015";
  for (let i = 0; i < magic.length; i++) header[i] = magic.charCodeAt(i);
  header[0x13] = 30;
  header[0x15] = 1;
  header[0x19] = 2;
  header[0x1a] = 0x80;
  header[0x1e] = pageLen & 0xff;
  header[0x1f] = (pageLen >> 8) & 0xff;
  header.set(page, 0x80);
  const out = Buffer.alloc(0x100 + lines.length * stride);
  out.set(header, 0);
  lines.forEach(([x1, y1, x2, y2, colorIdx], i) => {
    const off = 0x100 + i * stride;
    out[off] = dataSize & 0xff;
    out[off + 1] = (dataSize >> 8) & 0xff;
    out.set(makeLine(i, x1, y1, x2, y2, colorIdx), off + 2);
  });
  return out;
}

function generateCad(outDir) {
  const dxf = Buffer.from(makeCadDxf(), "utf8");
  const dwg = makeCadDwg();
  writeFileSync(join(outDir, "cad-sample.dxf"), dxf);
  writeFileSync(join(outDir, "cad-sample.dwg"), dwg);
  return {
    entries: [
      { name: "CAD 图纸（dxf）", file: "cad-sample.dxf", desc: "文本 DXF 示例：图层与 ACI 颜色、闭合多段线、带凸度弧段、圆弧、圆、椭圆、填充 SOLID、单行文字与多行文字" },
      { name: "CAD 图纸（dwg）", file: "cad-sample.dwg", desc: "自研合成 R2000（AC1015）二进制 DWG：14 条 LINE 构成平面布置图，按颜色区分墙体、家具与标注" }
    ],
    logs: [
      ["cad-sample.dxf", dxf.length],
      ["cad-sample.dwg", dwg.length]
    ]
  };
}

/* ───────────────────────── 压缩包样本 ───────────────────────── */

function makeTar(files) {
  const blocks = [];
  for (const [name, data] of Object.entries(files)) {
    const bytes = typeof data === "string" ? strToU8(data) : data;
    const header = new Uint8Array(512);
    header.set(strToU8(name).subarray(0, 100), 0);
    const writeOctal = (off, len, value) => {
      const s = value.toString(8).padStart(len - 1, "0");
      for (let i = 0; i < s.length; i++) header[off + i] = s.charCodeAt(i);
      header[off + len - 1] = 0;
    };
    writeOctal(100, 8, 0o644);
    writeOctal(108, 8, 0);
    writeOctal(116, 8, 0);
    writeOctal(124, 12, bytes.length);
    writeOctal(136, 12, 0);
    header[156] = 0x30;
    header.set(strToU8("ustar\0"), 257);
    header.set(strToU8("00"), 263);
    for (let i = 148; i < 156; i++) header[i] = 0x20;
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += header[i];
    const checksum = sum.toString(8).padStart(6, "0");
    for (let i = 0; i < 6; i++) header[148 + i] = checksum.charCodeAt(i);
    header[154] = 0;
    header[155] = 0x20;
    blocks.push(Buffer.from(header));
    if (bytes.length > 0) {
      const padded = Buffer.alloc(Math.ceil(bytes.length / 512) * 512);
      padded.set(bytes, 0);
      blocks.push(padded);
    }
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

const archiveZip = zipFiles({
  "文档/说明.txt":
    "OpenLoom FileViewer 压缩包示例\r\n点击左侧文件在右侧预览：\r\n- images/image-sample.png（图片）\r\n- data/sheet-sample.xlsx（表格，按需懒加载插件）\r\n- bin/unknown.xyz（不支持预览示例）\r\n",
  "images/image-sample.png": imgPng,
  "data/sheet-sample.xlsx": xlsx,
  "bin/unknown.xyz": Uint8Array.from([0, 1, 2, 3])
});
writeFileSync(join(outDir, "archive-sample.zip"), archiveZip);

const archiveTgz = gzipSync(
  makeTar({
    "readme.txt": "tar.gz 示例：包含文本与 PDF 文档\r\n",
    "pdf/sample.pdf": pdfSample
  })
);
writeFileSync(join(outDir, "archive-sample.tar.gz"), archiveTgz);

/* ───────────────────────── index.json ───────────────────────── */

const xlsbSample = generateXlsb(outDir);

const samples = [
  { name: "销售数据（xlsx）", file: "sheet-sample.xlsx", desc: "3 个工作表：合并标题、样式、数字/日期/百分比格式、冻结窗格与 3000 行大表" },
  { name: "特性总览（xlsx）", file: "sheet-rich.xlsx", desc: "特性覆盖：冻结窗格、线性/径向渐变与标准图案填充（深网格 / 浅色网格）、45° 旋转、条件格式（色阶/差分样式/数据条/4Rating 图标集 SVG）、下拉数据验证、批注、内嵌图片与浮动 3D 柱形图；阶段 F 追加 EMF/TIFF/SVG 图片与 mc:AlternateContent（EMF + PNG 回退）；阶段 G 追加 PICT 矢量图" },
  { name: "公式求值（xlsx）", file: "sheet-formula.xlsx", desc: "公式引擎与接入：算术/统计/查找/文本/日期函数、共享公式展开、定义名称 TaxRate、跨表引用、公式型条件格式（expression / cellIs 公式边界）、引用区域的数据验证列表、未覆盖函数缓存兜底" },
  { name: "销售汇总（xls）", file: "sheet-sample.xls", desc: "BIFF8 二进制：合并标题、字体/对齐/数字与日期格式、布尔与错误值、两个工作表" },
  { name: "特性总览（xls）", file: "sheet-rich.xls", desc: "特性覆盖：完整 XF 填充/边框/继承、空样式单元格、冻结窗格、批注、条件格式、数据验证、内嵌图片与宏表，另含内嵌柱形图与「销量图表」整页图表工作表；阶段 F 追加 BStore BLIP：EMF/WMF/TIFF/DIB（pib 2..5）；阶段 G 追加 PICT BLIP（pib 6，0xF01C）" },
  { name: "公式求值（xls）", file: "sheet-formula.xls", desc: "BIFF8 FORMULA rgce/rgcb 解码与求值：算术、SUM/AVERAGE/MAX/COUNTIF、CONCATENATE 字符串结果（STRING）、ptgExp 共享公式平移、跨表引用（EXTERNSHEET + ptgRef3d/ptgArea3d）、公式型条件格式与引用区域的数据验证" },
  { name: "BIFF5 旧格式（xls）", file: "biff5-sample.xls", desc: "Excel 5.0/95（Book 流、BOF vers=0x0500）：BIFF5 布局的 FONT/XF/FORMAT/LABEL/BOUNDSHEET、16 位字节文本、FORMULA rgce 求值与 STRING 结果" },
  ...xlsbSample.entries,
  { name: "产品介绍（pptx）", file: "slide-sample.pptx", desc: "7 页（第 2 页为隐藏页，默认显示，开启「仅显示未隐藏页面」后过滤）：标题页、多级要点、形状与表格、图片裁剪与组合（含 EMF/WMF/SVG 矢量图）、图表与 SmartArt 真实绘制、全量几何/渐变/自定义路径/图片填充/组合旋转翻转/normAutofit、视频/音频 poster 与 OLE 嵌入对象（EMF 预览）、竖排文本 vert/vert270、形状外阴影与文字发光、PICT 矢量图" },
  { name: "演示文稿（ppt）", file: "slide-sample.ppt", desc: "PowerPoint 97 二进制：4 页（第 4 页为隐藏页，默认显示，开启「仅显示未隐藏页面」后过滤），字符/段落/母版文字样式、配色与字体表、预设几何与渐变虚线翻转、文本框属性、BStoreContainer→BSE 图片映射（BSE 1..5：PNG、PICT 实际绘制、空 PNG 告警、EMF、WMF）" },
  { name: "文档样例（docx）", file: "doc-sample.docx", desc: "2 页：标题样式、字符格式、列表、合并表格、内嵌 PNG/EMF/SVG 图片、w:object OLE 嵌入对象（WMF 预览）、超链接、页眉页脚与柱形图真实绘制" },
  { name: "文档进阶特性（docx）", file: "doc-rich.docx", desc: "特性覆盖：多节与横向页面、双栏与分栏符、首页/偶数页/默认页眉、脚注尾注与编号格式、DrawingML/VML 文本框、浮动对象绕排、tcBorders 对角线与外链图片，另含 EMF/SVG 矢量图" },
  { name: "Word 97 样例（doc）", file: "doc-sample.doc", desc: "特性覆盖：样式与中西文字体表、9 级列表与起始编号覆盖、合并单元格/底纹/逐格边框表格、段落四边框与底纹、PICF 图片（PNG/EMF）与 OLE 预览（PNG/WMF 预览）、脚注尾注、页眉页脚、分节与不等宽双栏" },
  { name: "PDF 样例（pdf）", file: "pdf-sample.pdf", desc: "3 页：矢量路径与文本、透明度与混合模式、轴向/径向渐变与 sh、图像 XObject 与 SMask、索引色图像、内联图像、表单 XObject、裁剪、中文 Type0 字体、旋转页面" },
  { name: "SVG 图片（svg）", file: "image-sample.svg", desc: "矢量 SVG 图片：圆角矩形、圆形与文字" },
  { name: "PNG 图片（png）", file: "image-sample.png", desc: "160×100 渐变 PNG（浏览器原生解码）" },
  { name: "BMP 图片（bmp）", file: "image-sample.bmp", desc: "160×100 24 位 BMP（浏览器原生解码）" },
  { name: "TIFF 图片（tiff）", file: "image-sample.tiff", desc: "64×64 无压缩四色块 TIFF（core 自研解码）" },
  { name: "EMF 图元文件（emf）", file: "image-sample.emf", desc: "矩形 + 椭圆 + 文本 EMF（core 自研渲染）" },
  { name: "WMF 图元文件（wmf）", file: "image-sample.wmf", desc: "矩形 + 椭圆 + 文本 WMF（core 自研渲染）" },
  { name: "PICT 图元文件（pict）", file: "image-sample.pict", desc: "矩形 + 椭圆 + 文本 PICT（core 自研渲染）" },
  { name: "ICO 图标（ico）", file: "image-sample.ico", desc: "64×64 内嵌 PNG 的 ICO 图标" },
  { name: "压缩包样例（zip）", file: "archive-sample.zip", desc: "目录树与包内按需预览：文本、PNG 图片、嵌套 xlsx（懒加载表格插件）与不支持预览的未知类型" },
  { name: "压缩包样例（tar.gz）", file: "archive-sample.tar.gz", desc: "tar.gz 目录树与包内按需预览：文本与 PDF 文档" }
];

/* ───────────────────────── 新插件样本（模块化生成） ───────────────────────── */

const extraResults = [generateMailNoteDb(outDir), generateDocs(outDir), generateCodeGraph(outDir), generateBpmnDicom(outDir), generateCad(outDir)];
const extraEntries = extraResults.flatMap(r => r.entries);
const extraLogs = extraResults.flatMap(r => r.logs);

/* 以下样本为公开许可素材（非脚本合成），二进制文件已随仓库保存在 samples 目录 */
const downloadedEntries = [
  { name: "MP3 音频（mp3）", file: "media-sample.mp3", desc: "MDN 公开音频示例（CC0）：约 1 秒音效，原生 audio 播放与时长展示" },
  { name: "MP4 视频（mp4）", file: "media-sample.mp4", desc: "MDN 公开视频示例（CC0）：H.264 视频，原生 video 预览" },
  { name: "TTF 字体（ttf）", file: "font-sample.ttf", desc: "Press Start 2P 开源字体（SIL OFL 1.1）：元数据、cmap 码点表与 FontFace 字形预览" },
  { name: "WOFF 字体（woff）", file: "font-sample.woff", desc: "Press Start 2P 的 WOFF 封装（SIL OFL 1.1）：WOFF 表解压与字形预览" },
  { name: "压缩包样例（7z）", file: "archive-sample.7z", desc: "7z 目录树与包内按需预览：文本、PNG 图片、嵌套 xlsx（懒加载表格插件）、空文件/空目录与不支持预览的未知类型" }
];

const extraOrder = [
  "email-sample.eml", "email-rich.eml", "notebook-sample.ipynb",
  "media-sample.wav", "media-sample.mp3", "media-sample.mp4",
  "ofd-sample.ofd", "xps-sample.xps",
  "odt-sample.odt", "ods-sample.ods", "odp-sample.odp",
  "sqlite-sample.sqlite", "epub-sample.epub",
  "binary-sample.exe", "binary-sample.wasm",
  "font-sample.ttf", "font-sample.woff",
  "diagram-sample.drawio", "xmind-sample.xmind", "diagram-sample.excalidraw", "bpmn-sample.bpmn",
  "dicom-sample.dcm",
  "mesh-sample.obj", "mesh-sample.stl", "mesh-sample.glb",
  "cad-sample.dxf", "cad-sample.dwg",
  "archive-sample.7z"
];
const extraByFile = new Map([...extraEntries, ...downloadedEntries].map(e => [e.file, e]));
samples.push(...extraOrder.map(f => extraByFile.get(f)).filter(Boolean));

writeFileSync(join(outDir, "index.json"), JSON.stringify({ samples }, null, 2));

console.log(`已生成样本到 playground/public/samples/：`);
console.log(`- sheet-sample.xlsx  ${xlsx.length} 字节`);
console.log(`- sheet-rich.xlsx  ${richXlsx.length} 字节`);
console.log(`- sheet-formula.xlsx  ${formulaXlsx.length} 字节`);
console.log(`- sheet-sample.xls  ${xlsBin.length} 字节`);
console.log(`- sheet-rich.xls  ${richXlsBin.length} 字节`);
console.log(`- sheet-formula.xls  ${formulaXlsBin.length} 字节`);
console.log(`- biff5-sample.xls  ${biff5Bin.length} 字节`);
console.log(`- slide-sample.pptx  ${pptx.length} 字节`);
console.log(`- slide-sample.ppt  ${pptBin.length} 字节`);
console.log(`- doc-sample.docx  ${docx.length} 字节`);
console.log(`- doc-rich.docx  ${docRich.length} 字节`);
console.log(`- doc-sample.doc  ${docBin.length} 字节`);
console.log(`- pdf-sample.pdf  ${pdfSample.length} 字节`);
console.log(`- image-sample.svg  ${imgSvg.length} 字节`);
console.log(`- image-sample.png  ${imgPng.length} 字节`);
console.log(`- image-sample.bmp  ${imgBmp.length} 字节`);
console.log(`- image-sample.tiff  ${imgTiff.length} 字节`);
console.log(`- image-sample.emf  ${imgEmf.length} 字节`);
console.log(`- image-sample.wmf  ${imgWmf.length} 字节`);
console.log(`- image-sample.pict  ${imgPict.length} 字节`);
console.log(`- image-sample.ico  ${imgIco.length} 字节`);
console.log(`- archive-sample.zip  ${archiveZip.length} 字节`);
console.log(`- archive-sample.tar.gz  ${archiveTgz.length} 字节`);
for (const [file, size] of extraLogs) console.log(`- ${file}  ${size} 字节`);
for (const [file, size] of xlsbSample.logs) console.log(`- ${file}  ${size} 字节`);
for (const entry of downloadedEntries) console.log(`- ${entry.file}  （公开素材，随仓库保存）`);
console.log(`- index.json  ${samples.length} 条`);
