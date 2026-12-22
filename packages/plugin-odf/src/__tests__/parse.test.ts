import { describe, expect, it } from "vitest";
import { OpenLoomFileViewerError, ZipArchive, resolveLimits, type ParseContext } from "@open-loom.com/fileviewer-core";
import { buildZip } from "../../../../test-utils/zip-builder";
import type { OdfSheetDoc, OdfSlideDoc, OdfTextDoc } from "../model";
import { PLUGIN_FORMATS, detectOdf, parseOdf } from "../parse";

function toBuf(u8: Uint8Array): ArrayBuffer {
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

function makeCtx(format?: string, warnings: string[] = []): ParseContext {
  return {
    format,
    limits: resolveLimits(),
    warn: code => {
      warnings.push(code);
    },
    progress: () => {},
    isAborted: () => false,
    throwIfAborted: () => {}
  };
}

const MIME_ODT = "application/vnd.oasis.opendocument.text";
const MIME_ODS = "application/vnd.oasis.opendocument.spreadsheet";
const MIME_ODP = "application/vnd.oasis.opendocument.presentation";

const NS_OFFICE = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"';
const NS_TEXT = 'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
const NS_TABLE = 'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"';
const NS_DRAW = 'xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"';
const NS_PRES = 'xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0"';
const NS_STYLE = 'xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"';
const NS_DC = 'xmlns:dc="http://purl.org/dc/elements/1.1/"';
const NS_META = 'xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0"';

const ODT_CONTENT = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content ${NS_OFFICE} ${NS_TEXT} ${NS_TABLE} office:version="1.3" xml:lang="zh-CN">
<office:body><office:text>
<text:h text:outline-level="1">主标题</text:h>
<text:p>第一段正文</text:p>
<text:p>带空格<text:s text:c="2"/></text:p>
<text:p>首行<text:line-break/></text:p>
<text:p><text:span>样式片段</text:span></text:p>
<text:p>批注段落<office:annotation><text:p>批注内容</text:p></office:annotation></text:p>
<text:p><text:note text:note-class="footnote"><text:note-citation>1</text:note-citation><text:note-body><text:p>脚注内容</text:p></text:note-body></text:note></text:p>
<text:list text:list-style-name="LNumbering">
<text:list-item><text:p>条目一</text:p></text:list-item>
<text:list-item><text:p>条目二</text:p></text:list-item>
</text:list>
<text:list text:list-style-name="LBullet">
<text:list-item><text:p>无序项</text:p></text:list-item>
</text:list>
<table:table table:name="T1">
<table:table-row>
<table:table-cell><text:p>A1</text:p></table:table-cell>
<table:table-cell table:number-columns-repeated="2"><text:p>B1</text:p></table:table-cell>
</table:table-row>
<table:table-row>
<table:table-cell><text:p>A2</text:p></table:table-cell>
<table:table-cell><text:p>B2</text:p></table:table-cell>
</table:table-row>
</table:table>
<text:section text:name="S1"><text:p>小节内的段落</text:p></text:section>
</office:text></office:body>
</office:document-content>`;

const META_XML = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-meta ${NS_OFFICE} ${NS_DC} ${NS_META}>
<office:meta><dc:title>测试文档标题</dc:title><dc:language>zh-CN</dc:language></office:meta>
</office:document-meta>`;

const ODS_CONTENT = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content ${NS_OFFICE} ${NS_TABLE} ${NS_TEXT} office:version="1.3">
<office:body><office:spreadsheet>
<table:table table:name="销售">
<table:table-row>
<table:table-cell><text:p>产品</text:p></table:table-cell>
<table:table-cell table:number-columns-repeated="2"><text:p>数量</text:p></table:table-cell>
</table:table-row>
<table:table-row>
<table:table-cell><text:p>苹果</text:p></table:table-cell>
<table:table-cell office:value-type="float" office:value="10"><text:p>10</text:p></table:table-cell>
<table:table-cell><text:p>20</text:p></table:table-cell>
</table:table-row>
</table:table>
<table:table table:name="库存">
<table:table-row table:number-rows-repeated="2">
<table:table-cell table:number-columns-repeated="3"><text:p>空</text:p></table:table-cell>
</table:table-row>
<table:table-row table:number-rows-repeated="99999">
<table:table-cell table:number-columns-repeated="1024"/>
</table:table-row>
</table:table>
</office:spreadsheet></office:body>
</office:document-content>`;

const ODP_CONTENT = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content ${NS_OFFICE} ${NS_DRAW} ${NS_TEXT} ${NS_TABLE} ${NS_PRES} office:version="1.3">
<office:body><office:presentation>
<draw:page draw:name="封面">
<draw:frame presentation:class="title"><draw:text-box><text:p>演示标题</text:p></draw:text-box></draw:frame>
<draw:frame presentation:class="subtitle"><draw:text-box><text:p>副标题文本</text:p></draw:text-box></draw:frame>
<draw:notes><draw:text-box><text:p>演讲者备注不应出现</text:p></draw:text-box></draw:notes>
</draw:page>
<draw:page draw:name="第二页">
<draw:frame><draw:text-box><text:p>要点一</text:p><text:p>要点二</text:p></draw:text-box></draw:frame>
<table:table><table:table-row><table:table-cell><text:p>表格文本</text:p></table:table-cell></table:table-row></table:table>
</draw:page>
</office:presentation></office:body>
</office:document-content>`;

function buildOdt(extra: Record<string, string | Uint8Array> = {}): Uint8Array {
  return buildZip({ mimetype: MIME_ODT, "content.xml": ODT_CONTENT, "meta.xml": META_XML, ...extra });
}

function buildOds(): Uint8Array {
  return buildZip({ mimetype: MIME_ODS, "content.xml": ODS_CONTENT });
}

function buildOdp(): Uint8Array {
  return buildZip({ mimetype: MIME_ODP, "content.xml": ODP_CONTENT });
}

function expectCorrupt(fn: () => unknown): void {
  expect(fn).toThrow(OpenLoomFileViewerError);
  try {
    fn();
  } catch (err) {
    expect((err as OpenLoomFileViewerError).code).toBe("CORRUPT");
  }
}

describe("odf 插件解析", () => {
  it("PLUGIN_FORMATS 包含 odt / ods / odp", () => {
    expect(PLUGIN_FORMATS).toEqual(["odt", "ods", "odp"]);
  });

  it("detect：ODF 包结构返回 100，扩展名兜底返回 1，无关输入返回 0", () => {
    const odt = toBuf(buildOdt());
    const ods = toBuf(buildOds());
    const odp = toBuf(buildOdp());
    expect(detectOdf(odt)).toBe(100);
    expect(detectOdf(odt, { ext: "odt" })).toBe(100);
    expect(detectOdf(ods)).toBe(100);
    expect(detectOdf(odp)).toBe(100);
    expect(detectOdf(odt, { ext: "txt" })).toBe(100);

    // 非 ZIP 仅按扩展名兜底
    expect(detectOdf(toBuf(new Uint8Array([1, 2, 3, 4])), { ext: "odt" })).toBe(1);
    expect(detectOdf(new ArrayBuffer(0), { ext: "ods" })).toBe(1);
    // 普通 ZIP（无 ODF mimetype）不按魔数命中，仅扩展名兜底
    const plainZip = toBuf(buildZip({ "word/document.xml": "<a/>" }));
    expect(detectOdf(plainZip)).toBe(0);
    expect(detectOdf(plainZip, { ext: "odt" })).toBe(1);
    // 无关输入
    expect(detectOdf(toBuf(new Uint8Array([1, 2, 3, 4])), { ext: "bin" })).toBe(0);
    expect(detectOdf(toBuf(new Uint8Array([1, 2, 3, 4])))).toBe(0);
  });

  it("稀疏模式按 hint.entries 判定，parse 接受 ctx.zip", () => {
    expect(detectOdf(new ArrayBuffer(0), { container: "zip", entries: ["mimetype", "content.xml"] })).toBe(100);
    expect(detectOdf(new ArrayBuffer(0), { container: "zip", entries: ["word/document.xml"] })).toBe(0);
    const buf = toBuf(buildOdt());
    const direct = parseOdf(buf, makeCtx("odt")) as OdfTextDoc;
    const sparse = parseOdf(new ArrayBuffer(0), { ...makeCtx("odt"), zip: new ZipArchive(buf) }) as OdfTextDoc;
    expect(sparse.title).toBe("测试文档标题");
    expect(sparse.blocks).toEqual(direct.blocks);
  });

  it("解析 ODT：标题、块类型、列表、表格与忽略的批注/脚注", () => {
    const warnings: string[] = [];
    const doc = parseOdf(toBuf(buildOdt()), makeCtx("odt", warnings)) as OdfTextDoc;
    expect(doc.format).toBe("odt");
    expect(doc.kind).toBe("text");
    expect(doc.title).toBe("测试文档标题");
    expect(doc.lang).toBe("zh-CN");
    expect(doc.truncated).toBe(false);
    expect(warnings).toEqual([]);
    expect(doc.blocks).toHaveLength(11);
    expect(doc.blocks[0]).toEqual({ type: "heading", level: 1, text: "主标题" });
    expect(doc.blocks[1]).toEqual({ type: "paragraph", text: "第一段正文" });
    expect(doc.blocks[2]).toEqual({ type: "paragraph", text: "带空格  " });
    expect(doc.blocks[3]).toEqual({ type: "paragraph", text: "首行\n" });
    expect(doc.blocks[4]).toEqual({ type: "paragraph", text: "样式片段" });
    expect(doc.blocks[5]).toEqual({ type: "paragraph", text: "批注段落" });
    expect(doc.blocks[6]).toEqual({ type: "paragraph", text: "" });
    expect(doc.blocks[7]).toEqual({ type: "list", ordered: true, items: ["条目一", "条目二"] });
    expect(doc.blocks[8]).toEqual({ type: "list", ordered: false, items: ["无序项"] });
    expect(doc.blocks[9]).toEqual({
      type: "table",
      rows: [
        ["A1", "B1", "B1"],
        ["A2", "B2"]
      ]
    });
    expect(doc.blocks[10]).toEqual({ type: "paragraph", text: "小节内的段落" });
  });

  it("解析 ODS：多工作表、重复列展开与尾随空重复行跳过", () => {
    const warnings: string[] = [];
    const doc = parseOdf(toBuf(buildOds()), makeCtx(undefined, warnings)) as OdfSheetDoc;
    expect(doc.format).toBe("ods");
    expect(doc.kind).toBe("sheet");
    expect(doc.title).toBe("");
    expect(doc.truncated).toBe(false);
    expect(warnings).toEqual([]);
    expect(doc.sheets).toHaveLength(2);
    expect(doc.sheets[0].name).toBe("销售");
    expect(doc.sheets[0].rows).toEqual([
      ["产品", "数量", "数量"],
      ["苹果", "10", "20"]
    ]);
    expect(doc.sheets[0].truncated).toBe(false);
    expect(doc.sheets[1].name).toBe("库存");
    expect(doc.sheets[1].rows).toEqual([
      ["空", "空", "空"],
      ["空", "空", "空"]
    ]);
    expect(doc.sheets[1].truncated).toBe(false);
  });

  it("解析 ODP：两页幻灯片文本，忽略演讲者备注", () => {
    const warnings: string[] = [];
    const doc = parseOdf(toBuf(buildOdp()), makeCtx(undefined, warnings)) as OdfSlideDoc;
    expect(doc.format).toBe("odp");
    expect(doc.kind).toBe("slide");
    expect(doc.title).toBe("");
    expect(doc.slides).toHaveLength(2);
    expect(doc.slides[0]).toEqual({ name: "封面", paragraphs: ["演示标题", "副标题文本"] });
    expect(doc.slides[1]).toEqual({ name: "第二页", paragraphs: ["要点一", "要点二", "表格文本"] });
    expect(warnings).toEqual([]);
  });

  it("解析 ODP 隐藏页：content.xml 与 styles.xml 中 presentation:visibility=hidden 的 drawing-page 样式", () => {
    const content = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content ${NS_OFFICE} ${NS_DRAW} ${NS_TEXT} ${NS_PRES} ${NS_STYLE} office:version="1.3">
<office:automatic-styles>
<style:style style:name="dpVisible" style:family="drawing-page">
<style:drawing-page-properties presentation:visibility="visible"/>
</style:style>
<style:style style:name="dpHidden" style:family="drawing-page">
<style:drawing-page-properties presentation:visibility="hidden"/>
</style:style>
<style:style style:name="dpKeep" style:family="paragraph"/>
</office:automatic-styles>
<office:body><office:presentation>
<draw:page draw:name="可见页" draw:style-name="dpVisible"><draw:frame><draw:text-box><text:p>一</text:p></draw:text-box></draw:frame></draw:page>
<draw:page draw:name="内容页隐藏" draw:style-name="dpHidden"><draw:frame><draw:text-box><text:p>二</text:p></draw:text-box></draw:frame></draw:page>
<draw:page draw:name="来自样式文件" draw:style-name="dpHiddenInStyles"><draw:frame><draw:text-box><text:p>三</text:p></draw:text-box></draw:frame></draw:page>
<draw:page draw:name="无样式页"><draw:frame><draw:text-box><text:p>四</text:p></draw:text-box></draw:frame></draw:page>
</office:presentation></office:body>
</office:document-content>`;
    const styles = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-styles ${NS_OFFICE} ${NS_STYLE} office:version="1.3">
<office:styles>
<style:style style:name="dpHiddenInStyles" style:family="drawing-page">
<style:drawing-page-properties presentation:visibility="hidden"/>
</style:style>
</office:styles>
</office:document-styles>`;
    const zip = buildZip({ mimetype: MIME_ODP, "content.xml": content, "styles.xml": styles });
    const doc = parseOdf(toBuf(zip), makeCtx(undefined)) as OdfSlideDoc;
    expect(doc.slides).toHaveLength(4);
    expect(doc.slides[0]).toEqual({ name: "可见页", paragraphs: ["一"] });
    expect(doc.slides[0].hidden).toBeUndefined();
    expect(doc.slides[1].hidden).toBe(true);
    expect(doc.slides[2].hidden).toBe(true);
    expect(doc.slides[3]).toEqual({ name: "无样式页", paragraphs: ["四"] });
    expect(doc.slides[3].hidden).toBeUndefined();
  });

  it("缺少 mimetype 时按格式提示推断并告警 odf.structure", () => {
    const zip = buildZip({ "content.xml": ODT_CONTENT, "meta.xml": META_XML });
    const warnings: string[] = [];
    const doc = parseOdf(toBuf(zip), makeCtx("odt", warnings)) as OdfTextDoc;
    expect(doc.format).toBe("odt");
    expect(doc.blocks).toHaveLength(11);
    expect(warnings).toContain("odf.structure");
  });

  it("缺少 content.xml 抛 CORRUPT", () => {
    const zip = buildZip({ mimetype: MIME_ODT });
    expectCorrupt(() => parseOdf(toBuf(zip), makeCtx("odt")));
  });

  it("非 ZIP 输入抛 CORRUPT", () => {
    expectCorrupt(() => parseOdf(toBuf(new Uint8Array([1, 2, 3, 4])), makeCtx("odt")));
  });

  it("缺少 mimetype 且无格式提示抛 CORRUPT", () => {
    const zip = buildZip({ "content.xml": ODT_CONTENT });
    expectCorrupt(() => parseOdf(toBuf(zip), makeCtx()));
  });

  it("正文关键结构缺失抛 CORRUPT", () => {
    const td = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content ${NS_OFFICE}><office:body/></office:document-content>`;
    const zip = buildZip({ mimetype: MIME_ODT, "content.xml": td });
    expectCorrupt(() => parseOdf(toBuf(zip), makeCtx("odt")));
  });

  it("ODS 重复列展开上限：截断到 200 列并告警 odf.limit", () => {
    const content = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content ${NS_OFFICE} ${NS_TEXT} ${NS_TABLE}>
<office:body><office:spreadsheet>
<table:table table:name="宽表">
<table:table-row><table:table-cell table:number-columns-repeated="500"><text:p>超</text:p></table:table-cell></table:table-row>
</table:table>
</office:spreadsheet></office:body></office:document-content>`;
    const zip = buildZip({ mimetype: MIME_ODS, "content.xml": content });
    const warnings: string[] = [];
    const doc = parseOdf(toBuf(zip), makeCtx(undefined, warnings)) as OdfSheetDoc;
    expect(warnings).toContain("odf.limit");
    expect(doc.truncated).toBe(true);
    expect(doc.sheets).toHaveLength(1);
    expect(doc.sheets[0].truncated).toBe(true);
    expect(doc.sheets[0].rows).toHaveLength(1);
    expect(doc.sheets[0].rows[0]).toHaveLength(200);
    expect(doc.sheets[0].rows[0][0]).toBe("超");
    expect(doc.sheets[0].rows[0][199]).toBe("超");
  });

  it("ODS 行重复上限：截断到 2000 行并告警 odf.limit", () => {
    const content = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content ${NS_OFFICE} ${NS_TEXT} ${NS_TABLE}>
<office:body><office:spreadsheet>
<table:table table:name="长表">
<table:table-row table:number-rows-repeated="2500"><table:table-cell><text:p>行</text:p></table:table-cell></table:table-row>
</table:table>
</office:spreadsheet></office:body></office:document-content>`;
    const zip = buildZip({ mimetype: MIME_ODS, "content.xml": content });
    const warnings: string[] = [];
    const doc = parseOdf(toBuf(zip), makeCtx(undefined, warnings)) as OdfSheetDoc;
    expect(warnings).toContain("odf.limit");
    expect(doc.truncated).toBe(true);
    expect(doc.sheets[0].truncated).toBe(true);
    expect(doc.sheets[0].rows).toHaveLength(2000);
    expect(doc.sheets[0].rows[1999][0]).toBe("行");
  });

  it("ODT 表格重复列上限：截断到 200 列并标记 truncated", () => {
    const content = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content ${NS_OFFICE} ${NS_TEXT} ${NS_TABLE}>
<office:body><office:text>
<table:table><table:table-row><table:table-cell table:number-columns-repeated="250"><text:p>列</text:p></table:table-cell></table:table-row></table:table>
</office:text></office:body></office:document-content>`;
    const zip = buildZip({ mimetype: MIME_ODT, "content.xml": content });
    const warnings: string[] = [];
    const doc = parseOdf(toBuf(zip), makeCtx("odt", warnings)) as OdfTextDoc;
    expect(warnings).toContain("odf.limit");
    expect(doc.truncated).toBe(true);
    expect(doc.blocks.length).toBe(1);
    const table = doc.blocks[0];
    expect(table.type).toBe("table");
    if (table.type === "table") {
      expect(table.rows[0]).toHaveLength(200);
      expect(table.rows[0][0]).toBe("列");
    }
  });
});
