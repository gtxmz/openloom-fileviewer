import { describe, expect, it } from "vitest";
import { OpenLoomFileViewerError, ZipArchive, resolveLimits, type ParseContext } from "@open-loom.com/fileviewer-core";
import { buildZip } from "../../../../test-utils/zip-builder";
import type { XpsGlyphsItem, XpsPathItem } from "../model";
import { PLUGIN_FORMATS, detectXps, parsePathData, parseXps } from "../parse";

function toBuf(u8: Uint8Array): ArrayBuffer {
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

function makeCtx(format?: string, warnings: string[] = []): ParseContext {
  return {
    format,
    limits: resolveLimits(),
    warn: (code: string) => {
      warnings.push(code);
    },
    progress: () => {},
    isAborted: () => false,
    throwIfAborted: () => {}
  };
}

function expectErrorCode(fn: () => unknown, code: string): void {
  let caught: unknown = null;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(OpenLoomFileViewerError);
  expect((caught as OpenLoomFileViewerError).code).toBe(code);
}

const RELS_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
  '  <Relationship Id="R1" Type="http://schemas.microsoft.com/xps/2005/06/fixeddocumentsequence" Target="/FixedDocumentSequence.fdseq"/>',
  "</Relationships>"
].join("\n");

const FDSEQ_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<FixedDocumentSequence xmlns="http://schemas.microsoft.com/xps/2005/06">',
  '  <FixedDocumentReference Source="/Documents/1/FixedDocument.fdoc"/>',
  "</FixedDocumentSequence>"
].join("\n");

const FDOC_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<FixedDocument xmlns="http://schemas.microsoft.com/xps/2005/06">',
  '  <PageContent Source="Pages/1.fpage"/>',
  "</FixedDocument>"
].join("\n");

const FPAGE_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<FixedPage xmlns="http://schemas.microsoft.com/xps/2005/06" Width="816" Height="1056">',
  "  <Canvas>",
  '    <Path Data="M 0,0 L 100,0 L 100,50 L 0,50 Z" Fill="#FFFF0000" Stroke="#FF000000" StrokeThickness="2"/>',
  '    <Glyphs OriginX="10" OriginY="80" FontRenderingEmSize="16" UnicodeString="Hello XPS" FontUri="Resources/Fonts/Arial.ttf"/>',
  "  </Canvas>",
  "</FixedPage>"
].join("\n");

function makeSampleZip(): Uint8Array {
  return buildZip({
    "_rels/.rels": RELS_XML,
    "FixedDocumentSequence.fdseq": FDSEQ_XML,
    "Documents/1/FixedDocument.fdoc": FDOC_XML,
    "Documents/1/Pages/1.fpage": FPAGE_XML
  });
}

function makeZipWithPage(fpageXml: string): Uint8Array {
  return buildZip({
    "_rels/.rels": RELS_XML,
    "FixedDocumentSequence.fdseq": FDSEQ_XML,
    "Documents/1/FixedDocument.fdoc": FDOC_XML,
    "Documents/1/Pages/1.fpage": fpageXml
  });
}

describe("xps detect", () => {
  it("带 OPC/XPS 特征的 ZIP 返回 100", () => {
    const buf = toBuf(makeSampleZip());
    expect(detectXps(buf)).toBe(100);
    expect(detectXps(buf, { ext: "xps" })).toBe(100);
    expect(detectXps(buf, { ext: "oxps" })).toBe(100);
  });

  it("扩展名为 xps/oxps 的非 ZIP 输入返回 1 兜底", () => {
    const plain = toBuf(new TextEncoder().encode("plain text, not a zip"));
    expect(detectXps(plain, { ext: "xps" })).toBe(1);
    expect(detectXps(plain, { ext: "oxps" })).toBe(1);
    expect(detectXps(plain, { ext: "XPS" })).toBe(1);
    expect(detectXps(plain, { ext: "pdf" })).toBe(0);
    expect(detectXps(plain)).toBe(0);
  });

  it("无关或损坏输入返回 0 且不抛错", () => {
    const plainZip = toBuf(buildZip({ "a.txt": "hello" }));
    expect(detectXps(plainZip)).toBe(0);
    expect(detectXps(plainZip, { ext: "txt" })).toBe(0);
    const relsOnly = toBuf(buildZip({ "_rels/.rels": RELS_XML, "word/document.xml": "<w:document/>" }));
    expect(detectXps(relsOnly)).toBe(0);
    const brokenZip = toBuf(Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6, 7, 8]));
    expect(() => detectXps(brokenZip)).not.toThrow();
    expect(detectXps(brokenZip)).toBe(0);
    expect(detectXps(new ArrayBuffer(0))).toBe(0);
  });

  it("稀疏模式按 hint.entries 判定，parse 接受 ctx.zip", () => {
    const entries = ["_rels/.rels", "FixedDocumentSequence.fdseq", "Documents/1/FixedDocument.fdoc", "Documents/1/Pages/1.fpage"];
    expect(detectXps(new ArrayBuffer(0), { container: "zip", entries })).toBe(100);
    expect(detectXps(new ArrayBuffer(0), { container: "zip", entries: ["a.txt"] })).toBe(0);
    const buf = toBuf(makeSampleZip());
    const doc = parseXps(new ArrayBuffer(0), { ...makeCtx("xps"), zip: new ZipArchive(buf) });
    expect(doc.format).toBe("xps");
    expect(doc.pages).toHaveLength(1);
  });
});

describe("xps parse", () => {
  it("PLUGIN_FORMATS 覆盖 xps 与 oxps", () => {
    expect(PLUGIN_FORMATS).toEqual(["xps", "oxps"]);
  });

  it("解析最小 XPS 包得到页面尺寸与路径/文本图元", () => {
    const warnings: string[] = [];
    const doc = parseXps(toBuf(makeSampleZip()), makeCtx("xps", warnings));
    expect(doc.format).toBe("xps");
    expect(doc.pages).toHaveLength(1);
    const page = doc.pages[0];
    expect(page.width).toBe(816);
    expect(page.height).toBe(1056);
    expect(page.items).toHaveLength(2);

    const pathItem = page.items[0] as XpsPathItem;
    expect(pathItem.kind).toBe("path");
    expect(pathItem.fill).toBe("#FF0000");
    expect(pathItem.stroke).toBe("#000000");
    expect(pathItem.strokeThickness).toBe(2);
    expect(pathItem.cmds.map(c => c.c).join("")).toBe("MLLLZ");
    expect(pathItem.cmds[0]).toEqual({ c: "M", x: 0, y: 0 });
    expect(pathItem.cmds[1]).toEqual({ c: "L", x: 100, y: 0 });
    expect(pathItem.cmds[2]).toEqual({ c: "L", x: 100, y: 50 });
    expect(pathItem.cmds[3]).toEqual({ c: "L", x: 0, y: 50 });

    const glyphs = page.items[1] as XpsGlyphsItem;
    expect(glyphs.kind).toBe("glyphs");
    expect(glyphs.text).toBe("Hello XPS");
    expect(glyphs.originX).toBe(10);
    expect(glyphs.originY).toBe(80);
    expect(glyphs.fontSize).toBe(16);
    expect(glyphs.fill).toBe("#000000");
    expect(glyphs.family).toBe("Arial");
    expect(glyphs.layoutWidth).toBe(0);
    expect(warnings).toContain("xps.glyphs");
  });

  it("format 跟随 ctx.format（oxps / 缺省 xps）", () => {
    expect(parseXps(toBuf(makeSampleZip()), makeCtx()).format).toBe("xps");
    expect(parseXps(toBuf(makeSampleZip()), makeCtx("oxps")).format).toBe("oxps");
    expect(parseXps(toBuf(makeSampleZip()), makeCtx("OXPS")).format).toBe("oxps");
  });

  it("带目录前缀与大小写差异的 OPC 包仍可解析", () => {
    const rels = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
      '  <Relationship Id="R1" Type="http://schemas.microsoft.com/xps/2005/06/fixeddocumentsequence/" Target="fixeddocumentsequence.FDSEQ"/>',
      "</Relationships>"
    ].join("\n");
    const fdseq = [
      '<FixedDocumentSequence xmlns="http://schemas.microsoft.com/xps/2005/06">',
      '  <FixedDocumentReference Source="Documents/1/fixeddocument.fdoc"/>',
      "</FixedDocumentSequence>"
    ].join("\n");
    const fdoc = [
      '<FixedDocument xmlns="http://schemas.microsoft.com/xps/2005/06">',
      '  <PageContent Source="Pages/1.fpage"/>',
      "</FixedDocument>"
    ].join("\n");
    const fpage = [
      '<FixedPage xmlns="http://schemas.microsoft.com/xps/2005/06" Width="320" Height="480">',
      '  <Path Data="M0 0 L10 10" Stroke="Black"/>',
      "</FixedPage>"
    ].join("\n");
    const zip = buildZip({
      "Doc/_RELS/.rels": rels,
      "Doc/fixeddocumentsequence.FDSEQ": fdseq,
      "Doc/Documents/1/fixeddocument.FDOC": fdoc,
      "Doc/Documents/1/Pages/1.FPAGE": fpage
    });
    const warnings: string[] = [];
    const doc = parseXps(toBuf(zip), makeCtx("xps", warnings));
    expect(doc.pages).toHaveLength(1);
    expect(doc.pages[0].width).toBe(320);
    expect(doc.pages[0].height).toBe(480);
    expect(doc.pages[0].items).toHaveLength(1);
    expect(warnings).not.toContain("xps.structure");
  });

  it("RenderTransform（属性与子元素 MatrixTransform）变换坐标、描边与字号", () => {
    const fpage = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<FixedPage xmlns="http://schemas.microsoft.com/xps/2005/06" Width="400" Height="600">',
      '  <Canvas RenderTransform="2,0,0,2,10,20">',
      '    <Path Data="M 0,0 L 10,0 L 10,10 Z" Fill="Black" Stroke="Red" StrokeThickness="3"/>',
      '    <Glyphs OriginX="1" OriginY="2" FontRenderingEmSize="8" UnicodeString="AB" Fill="#8000FF00" FontUri="Fonts/MyFont.otf"/>',
      "  </Canvas>",
      "  <Canvas>",
      "    <Canvas.RenderTransform>",
      '      <MatrixTransform Matrix="1 0 0 1 5 6"/>',
      "    </Canvas.RenderTransform>",
      '    <Path Data="M 0,0 L 4,0" Stroke="Blue"/>',
      "  </Canvas>",
      "</FixedPage>"
    ].join("\n");
    const warnings: string[] = [];
    const doc = parseXps(toBuf(makeZipWithPage(fpage)), makeCtx("xps", warnings));
    expect(doc.pages).toHaveLength(1);
    expect(doc.pages[0].width).toBe(400);
    expect(doc.pages[0].height).toBe(600);
    const items = doc.pages[0].items;
    expect(items).toHaveLength(3);

    const p1 = items[0] as XpsPathItem;
    expect(p1.cmds[0]).toEqual({ c: "M", x: 10, y: 20 });
    expect(p1.cmds[1]).toEqual({ c: "L", x: 30, y: 20 });
    expect(p1.cmds[2]).toEqual({ c: "L", x: 30, y: 40 });
    expect(p1.cmds[3]).toEqual({ c: "Z" });
    expect(p1.fill).toBe("#000000");
    expect(p1.stroke).toBe("#FF0000");
    expect(p1.strokeThickness).toBe(6);

    const g1 = items[1] as XpsGlyphsItem;
    expect(g1.originX).toBe(12);
    expect(g1.originY).toBe(24);
    expect(g1.fontSize).toBe(16);
    expect(g1.fill).toBe("#00FF0080");
    expect(g1.family).toBe("MyFont");

    const p2 = items[2] as XpsPathItem;
    expect(p2.cmds[0]).toEqual({ c: "M", x: 5, y: 6 });
    expect(p2.cmds[1]).toEqual({ c: "L", x: 9, y: 6 });
    expect(p2.stroke).toBe("#0000FF");
    expect(p2.strokeThickness).toBe(1);
    expect(warnings).toContain("xps.glyphs");
  });

  it("缺失 _rels/.rels 时按 .fdseq 兜底并告警 xps.structure", () => {
    const zip = buildZip({
      "FixedDocumentSequence.fdseq": [
        '<FixedDocumentSequence xmlns="http://schemas.microsoft.com/xps/2005/06">',
        '  <DocumentReference Source="Doc.fdoc"/>',
        "</FixedDocumentSequence>"
      ].join("\n"),
      "Doc.fdoc": ['<FixedDocument xmlns="http://schemas.microsoft.com/xps/2005/06">', '  <PageContent Source="Page.fpage"/>', "</FixedDocument>"].join("\n"),
      "Page.fpage": '<FixedPage xmlns="http://schemas.microsoft.com/xps/2005/06" Width="200" Height="300"/>'
    });
    const buf = toBuf(zip);
    expect(detectXps(buf)).toBe(100);
    const warnings: string[] = [];
    const doc = parseXps(buf, makeCtx("xps", warnings));
    expect(doc.pages).toHaveLength(1);
    expect(doc.pages[0].width).toBe(200);
    expect(doc.pages[0].height).toBe(300);
    expect(doc.pages[0].items).toHaveLength(0);
    expect(warnings).toContain("xps.structure");
  });

  it("固定文档序列无引用时按 .fdoc 兜底并告警", () => {
    const zip = buildZip({
      "_rels/.rels": RELS_XML,
      "FixedDocumentSequence.fdseq": '<FixedDocumentSequence xmlns="http://schemas.microsoft.com/xps/2005/06"/>',
      "Other.fdoc": [
        '<FixedDocument xmlns="http://schemas.microsoft.com/xps/2005/06">',
        '  <PageContent Source="p.fpage"/>',
        "</FixedDocument>"
      ].join("\n"),
      "p.fpage": '<FixedPage xmlns="http://schemas.microsoft.com/xps/2005/06" Width="50" Height="60"/>'
    });
    const warnings: string[] = [];
    const doc = parseXps(toBuf(zip), makeCtx("xps", warnings));
    expect(doc.pages).toHaveLength(1);
    expect(doc.pages[0].width).toBe(50);
    expect(warnings).toContain("xps.structure");
  });

  it("默认页面尺寸为 816×1056", () => {
    const doc = parseXps(
      toBuf(makeZipWithPage('<FixedPage xmlns="http://schemas.microsoft.com/xps/2005/06"/>')),
      makeCtx("xps")
    );
    expect(doc.pages[0].width).toBe(816);
    expect(doc.pages[0].height).toBe(1056);
    expect(doc.pages[0].items).toHaveLength(0);
  });

  it("无法解析的路径跳过且 xps.path 只告警一次", () => {
    const fpage = [
      '<FixedPage xmlns="http://schemas.microsoft.com/xps/2005/06" Width="100" Height="100">',
      '  <Path Data="M 10" Fill="Black"/>',
      '  <Path Data="G 1 2" Fill="Black"/>',
      '  <Path Data="M 0 0 L 10 10" Fill="Black"/>',
      "</FixedPage>"
    ].join("\n");
    const warnings: string[] = [];
    const doc = parseXps(toBuf(makeZipWithPage(fpage)), makeCtx("xps", warnings));
    expect(doc.pages[0].items).toHaveLength(1);
    expect((doc.pages[0].items[0] as XpsPathItem).fill).toBe("#000000");
    expect(warnings.filter(c => c === "xps.path")).toHaveLength(1);
  });

  it("资源与画刷元素忽略并告警 xps.unsupported", () => {
    const fpage = [
      '<FixedPage xmlns="http://schemas.microsoft.com/xps/2005/06" Width="100" Height="100">',
      "  <FixedPage.Resources>",
      "    <ResourceDictionary>",
      '      <ImageBrush ImageSource="Assets/img.png"/>',
      "    </ResourceDictionary>",
      "  </FixedPage.Resources>",
      '  <Path Data="M 0,0 L 10,10" Stroke="Black"/>',
      "</FixedPage>"
    ].join("\n");
    const warnings: string[] = [];
    const doc = parseXps(toBuf(makeZipWithPage(fpage)), makeCtx("xps", warnings));
    expect(doc.pages[0].items).toHaveLength(1);
    expect(warnings).toContain("xps.unsupported");
    expect(warnings.filter(c => c === "xps.unsupported")).toHaveLength(1);
  });

  it("超过 500 页时截断并告警 xps.limit", () => {
    const refs: string[] = [];
    const pages: Record<string, string> = {};
    for (let i = 0; i < 501; i++) {
      refs.push(`  <PageContent Source="Pages/${i + 1}.fpage"/>`);
      pages[`Documents/1/Pages/${i + 1}.fpage`] = '<FixedPage Width="10" Height="20"/>';
    }
    const fdoc = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<FixedDocument xmlns="http://schemas.microsoft.com/xps/2005/06">',
      ...refs,
      "</FixedDocument>"
    ].join("\n");
    const zip = buildZip(
      Object.assign(
        {
          "_rels/.rels": RELS_XML,
          "FixedDocumentSequence.fdseq": FDSEQ_XML,
          "Documents/1/FixedDocument.fdoc": fdoc
        },
        pages
      )
    );
    const warnings: string[] = [];
    const doc = parseXps(toBuf(zip), makeCtx("xps", warnings));
    expect(doc.pages).toHaveLength(500);
    expect(warnings).toContain("xps.limit");
  });

  it("单页超过 5000 个元素时截断并告警 xps.limit", () => {
    const paths: string[] = [];
    for (let i = 0; i < 5002; i++) paths.push('<Path Data="M0 0L1 1" Stroke="Black"/>');
    const fpage = [
      '<FixedPage xmlns="http://schemas.microsoft.com/xps/2005/06" Width="100" Height="100">',
      ...paths,
      "</FixedPage>"
    ].join("\n");
    const warnings: string[] = [];
    const doc = parseXps(toBuf(makeZipWithPage(fpage)), makeCtx("xps", warnings));
    expect(doc.pages[0].items).toHaveLength(5000);
    expect(warnings).toContain("xps.limit");
  });

  it("损坏输入抛出 CORRUPT", () => {
    expectErrorCode(() => parseXps(toBuf(new TextEncoder().encode("not an xps")), makeCtx("xps")), "CORRUPT");
    expectErrorCode(() => parseXps(new ArrayBuffer(0), makeCtx("xps")), "CORRUPT");
    const brokenZip = toBuf(Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6, 7, 8]));
    expectErrorCode(() => parseXps(brokenZip, makeCtx("xps")), "CORRUPT");
    const plainZip = toBuf(buildZip({ "a.txt": "hello" }));
    expectErrorCode(() => parseXps(plainZip, makeCtx("xps")), "CORRUPT");
    const badFpage = toBuf(makeZipWithPage("<FixedPage><Path"));
    expectErrorCode(() => parseXps(badFpage, makeCtx("xps")), "CORRUPT");
    const badRels = toBuf(
      buildZip({
        "_rels/.rels": "<Relationships><Relationship",
        "FixedDocumentSequence.fdseq": FDSEQ_XML
      })
    );
    expectErrorCode(() => parseXps(badRels, makeCtx("xps")), "CORRUPT");
  });
});

describe("parsePathData", () => {
  it("解析绝对命令 M/L/H/V/Z", () => {
    expect(parsePathData("M 10 20 L 30 40 H 50 V 60 Z")).toEqual([
      { c: "M", x: 10, y: 20 },
      { c: "L", x: 30, y: 40 },
      { c: "L", x: 50, y: 40 },
      { c: "L", x: 50, y: 60 },
      { c: "Z" }
    ]);
  });

  it("解析相对命令 m/l/h/v/z", () => {
    expect(parsePathData("m 10 10 l 5 5 h 10 v -5 z")).toEqual([
      { c: "M", x: 10, y: 10 },
      { c: "L", x: 15, y: 15 },
      { c: "L", x: 25, y: 15 },
      { c: "L", x: 25, y: 10 },
      { c: "Z" }
    ]);
  });

  it("支持紧凑数字、负号分隔、小数点开头与科学计数法", () => {
    expect(parsePathData("M10-5L1.5.5")).toEqual([
      { c: "M", x: 10, y: -5 },
      { c: "L", x: 1.5, y: 0.5 }
    ]);
    expect(parsePathData("M.5.5")).toEqual([{ c: "M", x: 0.5, y: 0.5 }]);
    expect(parsePathData("M1e2 2e-1L3E+1 4")).toEqual([
      { c: "M", x: 100, y: 0.2 },
      { c: "L", x: 30, y: 4 }
    ]);
  });

  it("M 的隐式重复后续坐标按 L 处理（相对 m 保持相对 l）", () => {
    expect(parsePathData("M0 0 10 0 10 10")).toEqual([
      { c: "M", x: 0, y: 0 },
      { c: "L", x: 10, y: 0 },
      { c: "L", x: 10, y: 10 }
    ]);
    expect(parsePathData("m 5 5 10 0")).toEqual([
      { c: "M", x: 5, y: 5 },
      { c: "L", x: 15, y: 5 }
    ]);
  });

  it("C/S 与 Q/T 的控制点反射", () => {
    expect(parsePathData("M0 0 C 10 0 20 10 20 20 S 30 30 40 20")).toEqual([
      { c: "M", x: 0, y: 0 },
      { c: "C", x1: 10, y1: 0, x2: 20, y2: 10, x: 20, y: 20 },
      { c: "C", x1: 20, y1: 30, x2: 30, y2: 30, x: 40, y: 20 }
    ]);
    expect(parsePathData("M0 0 S 10 10 20 0")).toEqual([
      { c: "M", x: 0, y: 0 },
      { c: "C", x1: 0, y1: 0, x2: 10, y2: 10, x: 20, y: 0 }
    ]);
    expect(parsePathData("M0 0 Q 10 20 20 0 T 40 0")).toEqual([
      { c: "M", x: 0, y: 0 },
      { c: "Q", x1: 10, y1: 20, x: 20, y: 0 },
      { c: "Q", x1: 30, y1: -20, x: 40, y: 0 }
    ]);
    expect(parsePathData("M0 0 T 10 10")).toEqual([
      { c: "M", x: 0, y: 0 },
      { c: "Q", x1: 0, y1: 0, x: 10, y: 10 }
    ]);
  });

  it("相对曲线命令 c/s/q/t", () => {
    expect(parsePathData("M0 0 c 10 0 10 10 10 10 s 10 10 10 0")).toEqual([
      { c: "M", x: 0, y: 0 },
      { c: "C", x1: 10, y1: 0, x2: 10, y2: 10, x: 10, y: 10 },
      { c: "C", x1: 10, y1: 10, x2: 20, y2: 20, x: 20, y: 10 }
    ]);
    expect(parsePathData("M0 0 q 5 5 10 0 t 10 0")).toEqual([
      { c: "M", x: 0, y: 0 },
      { c: "Q", x1: 5, y1: 5, x: 10, y: 0 },
      { c: "Q", x1: 15, y1: -5, x: 20, y: 0 }
    ]);
  });

  it("A 圆弧转换为三次贝塞尔且终点精确", () => {
    const abs = parsePathData("M 0 0 A 10 10 0 0 1 20 0");
    expect(abs).not.toBeNull();
    const list = abs as Exclude<typeof abs, null>;
    expect(list[0]).toEqual({ c: "M", x: 0, y: 0 });
    expect(list.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < list.length; i++) expect(list[i].c).toBe("C");
    const last = list[list.length - 1];
    expect(last.c).toBe("C");
    if (last.c === "C") {
      expect(last.x).toBeCloseTo(20, 6);
      expect(last.y).toBeCloseTo(0, 6);
    }
    const rel = parsePathData("M0 0 a 5 5 0 0 0 10 0");
    const relList = rel as Exclude<typeof rel, null>;
    const relLast = relList[relList.length - 1];
    expect(relLast.c).toBe("C");
    if (relLast.c === "C") {
      expect(relLast.x).toBeCloseTo(10, 6);
      expect(relLast.y).toBeCloseTo(0, 6);
    }
    // 半径为 0 退化为直线
    expect(parsePathData("M0 0 A 0 0 0 0 1 5 5")).toEqual([
      { c: "M", x: 0, y: 0 },
      { c: "L", x: 5, y: 5 }
    ]);
  });

  it("支持 F0/F1 填充规则标记", () => {
    expect(parsePathData("F1 M 0 0 L 10 0 Z")).toEqual([
      { c: "M", x: 0, y: 0 },
      { c: "L", x: 10, y: 0 },
      { c: "Z" }
    ]);
    expect(parsePathData("F0 M0 0H10")).toEqual([
      { c: "M", x: 0, y: 0 },
      { c: "L", x: 10, y: 0 }
    ]);
  });

  it("语法错误返回 null", () => {
    expect(parsePathData("M10")).toBeNull();
    expect(parsePathData("G1 2")).toBeNull();
    expect(parsePathData("M 0 0 A 1 1 0 2 0 10 10")).toBeNull();
    expect(parsePathData("M 0 0 L 10 x")).toBeNull();
    expect(parsePathData("")).toBeNull();
    expect(parsePathData("F0")).toBeNull();
  });
});
