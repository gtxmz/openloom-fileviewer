import { describe, expect, it } from "vitest";
import { OpenLoomFileViewerError, mmToPx, resolveLimits, type ParseContext } from "@open-loom.com/fileviewer-core";
import { buildZip } from "../../../../test-utils/zip-builder";
import ofdDefault, { ofdPlugin } from "../index";
import type { OfdImageItem, OfdPathItem, OfdTextItem } from "../model";
import { PLUGIN_FORMATS, detectOfd, parseOfd } from "../parse";

function toBuf(u8: Uint8Array): ArrayBuffer {
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

function makeCtx(warnings: string[] = []): ParseContext {
  return {
    format: "ofd",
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

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

const OFD_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<ofd:OFD xmlns:ofd="http://www.ofdspec.org/2016" Version="1.0" DocType="OFD">',
  "  <ofd:DocBody>",
  "    <ofd:DocRoot>./Doc_0/Document.xml</ofd:DocRoot>",
  "  </ofd:DocBody>",
  "</ofd:OFD>"
].join("\n");

const DOC_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<ofd:Document xmlns:ofd="http://www.ofdspec.org/2016">',
  "  <ofd:CommonData>",
  "    <ofd:PageArea>",
  "      <ofd:PhysicalBox>0 0 210 297</ofd:PhysicalBox>",
  "    </ofd:PageArea>",
  "    <ofd:DocumentRes>Doc_0/DocumentRes.xml</ofd:DocumentRes>",
  "  </ofd:CommonData>",
  "  <ofd:Pages>",
  '    <ofd:Page ID="1" BaseLoc="Pages/Page_0/Content.xml"/>',
  "  </ofd:Pages>",
  "</ofd:Document>"
].join("\n");

const RES_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<ofd:Res xmlns:ofd="http://www.ofdspec.org/2016">',
  "  <ofd:Fonts>",
  '    <ofd:Font ID="10" FontName="宋体"/>',
  "  </ofd:Fonts>",
  "  <ofd:MultiMedias>",
  '    <ofd:MultiMedia ID="20" Type="Image">',
  "      <ofd:MediaFile>Res/Image_0.png</ofd:MediaFile>",
  "    </ofd:MultiMedia>",
  "  </ofd:MultiMedias>",
  "</ofd:Res>"
].join("\n");

const CONTENT_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<ofd:Page xmlns:ofd="http://www.ofdspec.org/2016">',
  "  <ofd:Content>",
  '    <ofd:Layer ID="1">',
  '      <ofd:PathObject ID="2" Boundary="10 20 100 50" LineWidth="0.5" Stroke="true" Fill="true">',
  '        <ofd:StrokeColor Value="255 0 0"/>',
  '        <ofd:FillColor Value="#00FF00"/>',
  "        <ofd:AbbreviatedData>M 0 0 L 100 0 L 100 50 L 0 50 C</ofd:AbbreviatedData>",
  "      </ofd:PathObject>",
  '      <ofd:TextObject ID="3" Boundary="10 80 60 8" Font="10" Size="3.5" Fill="true">',
  '        <ofd:FillColor Value="0 0 255"/>',
  '        <ofd:TextCode X="0" Y="0">4F60597D</ofd:TextCode>',
  "      </ofd:TextObject>",
  '      <ofd:ImageObject ID="4" Boundary="120 20 30 30" ResourceID="20"/>',
  "    </ofd:Layer>",
  "  </ofd:Content>",
  "</ofd:Page>"
].join("\n");

function buildPlainSample(): Uint8Array {
  return buildZip({
    "OFD.xml": OFD_XML,
    "Doc_0/Document.xml": DOC_XML,
    "Doc_0/DocumentRes.xml": RES_XML,
    "Doc_0/Pages/Page_0/Content.xml": CONTENT_XML,
    // 故意使用不同大小写，验证 ZIP 条目查找大小写不敏感
    "Doc_0/res/image_0.PNG": PNG_BYTES
  });
}

describe("ofd 插件元信息", () => {
  it("导出插件对象、格式清单与默认导出", () => {
    expect(PLUGIN_FORMATS).toEqual(["ofd"]);
    expect(ofdPlugin.name).toBe("ofd");
    expect(ofdPlugin.formats).toEqual(["ofd"]);
    expect(ofdDefault).toBe(ofdPlugin);
    expect(typeof ofdPlugin.detect).toBe("function");
    expect(typeof ofdPlugin.parse).toBe("function");
    expect(typeof ofdPlugin.createRenderer).toBe("function");
    expect(ofdPlugin.detect?.(toBuf(buildPlainSample()), { ext: "ofd" })).toBe(100);
  });
});

describe("detectOfd", () => {
  it("ZIP 魔数且含 OFD.xml 返回 100（条目名大小写不敏感）", () => {
    expect(detectOfd(toBuf(buildPlainSample()))).toBe(100);
    expect(detectOfd(toBuf(buildPlainSample()), { ext: "ofd" })).toBe(100);
    // 小写 ofd.xml 与带目录前缀的 OFD.xml 也应识别
    const lower = buildZip({ "ofd.xml": OFD_XML });
    expect(detectOfd(toBuf(lower))).toBe(100);
    const nested = buildZip({ "Doc_0/OFD.xml": OFD_XML });
    expect(detectOfd(toBuf(nested))).toBe(100);
  });

  it("扩展名为 ofd 时兜底返回 1，无关输入返回 0", () => {
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    expect(detectOfd(toBuf(bytes), { ext: "ofd" })).toBe(1);
    expect(detectOfd(toBuf(bytes), { ext: "OFD" })).toBe(1);
    expect(detectOfd(toBuf(bytes), { ext: "txt" })).toBe(0);
    expect(detectOfd(toBuf(bytes))).toBe(0);
    // 含 ZIP 结构但没有 OFD.xml：不走魔数路径，仅扩展名兜底
    const otherZip = buildZip({ "Doc_0/Document.xml": DOC_XML });
    expect(detectOfd(toBuf(otherZip))).toBe(0);
    expect(detectOfd(toBuf(otherZip), { ext: "ofd" })).toBe(1);
  });
});

describe("parseOfd", () => {
  it("解析页面尺寸、路径/文本/图像对象与资源，并产出可结构化克隆的模型", () => {
    const warnings: string[] = [];
    const doc = parseOfd(toBuf(buildPlainSample()), makeCtx(warnings));
    expect(warnings).toEqual([]);
    expect(doc.format).toBe("ofd");
    expect(doc.pageWidth).toBeCloseTo(mmToPx(210), 6);
    expect(doc.pageHeight).toBeCloseTo(mmToPx(297), 6);
    expect(doc.pages.length).toBe(1);
    const page = doc.pages[0];
    expect(page.width).toBeCloseTo(mmToPx(210), 6);
    expect(page.height).toBeCloseTo(mmToPx(297), 6);
    expect(page.items.length).toBe(3);

    // 路径对象：Boundary 原点 + 局部坐标，颜色与线宽换算
    const path = page.items[0] as OfdPathItem;
    expect(path.kind).toBe("path");
    expect(path.x).toBeCloseTo(mmToPx(10), 6);
    expect(path.y).toBeCloseTo(mmToPx(20), 6);
    expect(path.w).toBeCloseTo(mmToPx(100), 6);
    expect(path.h).toBeCloseTo(mmToPx(50), 6);
    expect(path.lineWidth).toBeCloseTo(mmToPx(0.5), 6);
    expect(path.stroke).toBe("#ff0000");
    expect(path.fill).toBe("#00ff00");
    expect(path.cmds.length).toBe(5);
    expect(path.cmds[0]).toEqual({ c: "M", x: mmToPx(10), y: mmToPx(20) });
    expect(path.cmds[1]).toEqual({ c: "L", x: mmToPx(110), y: mmToPx(20) });
    expect(path.cmds[2]).toEqual({ c: "L", x: mmToPx(110), y: mmToPx(70) });
    expect(path.cmds[3]).toEqual({ c: "L", x: mmToPx(10), y: mmToPx(70) });
    expect(path.cmds[4]).toEqual({ c: "Z" });

    // 文本对象：UTF-16BE 文本、字体映射、字号与颜色
    const text = page.items[1] as OfdTextItem;
    expect(text.kind).toBe("text");
    expect(text.text).toBe("你好");
    expect(text.font).toBe("宋体");
    expect(text.x).toBeCloseTo(mmToPx(10), 6);
    expect(text.y).toBeCloseTo(mmToPx(80), 6);
    expect(text.w).toBeCloseTo(mmToPx(60), 6);
    expect(text.h).toBeCloseTo(mmToPx(8), 6);
    expect(text.size).toBeCloseTo(mmToPx(3.5), 6);
    expect(text.color).toBe("#0000ff");

    // 图像对象与资源：经资源 XML 的 MultiMedia 映射找到图片字节
    const image = page.items[2] as OfdImageItem;
    expect(image.kind).toBe("image");
    expect(image.resourceId).toBe("20");
    expect(image.x).toBeCloseTo(mmToPx(120), 6);
    expect(image.y).toBeCloseTo(mmToPx(20), 6);
    expect(image.w).toBeCloseTo(mmToPx(30), 6);
    expect(image.h).toBeCloseTo(mmToPx(30), 6);
    expect(Object.keys(doc.resources)).toEqual(["20"]);
    expect(doc.resources["20"].mime).toBe("image/png");
    expect(Array.from(doc.resources["20"].data!)).toEqual(Array.from(PNG_BYTES));

    // 模型必须可结构化克隆（Worker → 主线程）
    const cloned = structuredClone(doc);
    expect(cloned.pages.length).toBe(1);
    expect(cloned.pages[0].items.length).toBe(3);
    expect(cloned.resources["20"].data).toBeInstanceOf(Uint8Array);
  });

  it("缺失 DocRoot 时按默认路径 Doc_0/Document.xml 兜底并告警 ofd.structure", () => {
    const warnings: string[] = [];
    const ofdXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<ofd:OFD xmlns:ofd="http://www.ofdspec.org/2016" Version="1.0">',
      "  <ofd:DocBody/>",
      "</ofd:OFD>"
    ].join("\n");
    const zip = buildZip({
      "OFD.xml": ofdXml,
      "Doc_0/Document.xml": DOC_XML,
      "Doc_0/DocumentRes.xml": RES_XML,
      "Doc_0/Pages/Page_0/Content.xml": CONTENT_XML,
      "Doc_0/res/image_0.PNG": PNG_BYTES
    });
    const doc = parseOfd(toBuf(zip), makeCtx(warnings));
    expect(warnings).toContain("ofd.structure");
    expect(doc.pages.length).toBe(1);
    expect(doc.pages[0].items.length).toBe(3);
  });

  it("近似应用 CTM 缩放平移，未知路径指令跳过剩余并告警 ofd.path", () => {
    const contentXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<ofd:Page xmlns:ofd="http://www.ofdspec.org/2016">',
      "  <ofd:Content>",
      '    <ofd:Layer ID="1">',
      '      <ofd:PathObject ID="2" Boundary="0 0 100 100" LineWidth="1" CTM="0.5 0 0 0.5 10 20">',
      '        <ofd:StrokeColor Value="#000000"/>',
      "        <ofd:AbbreviatedData>M 0 0 L 100 0 Z X 1 2</ofd:AbbreviatedData>",
      "      </ofd:PathObject>",
      "    </ofd:Layer>",
      "  </ofd:Content>",
      "</ofd:Page>"
    ].join("\n");
    const zip = buildZip({
      "OFD.xml": OFD_XML,
      "Doc_0/Document.xml": DOC_XML,
      "Doc_0/Pages/Page_0/Content.xml": contentXml
    });
    const warnings: string[] = [];
    const doc = parseOfd(toBuf(zip), makeCtx(warnings));
    expect(warnings).toContain("ofd.path");
    const page = doc.pages[0];
    expect(page.items.length).toBe(1);
    const path = page.items[0] as OfdPathItem;
    expect(path.x).toBeCloseTo(mmToPx(10), 6);
    expect(path.y).toBeCloseTo(mmToPx(20), 6);
    expect(path.w).toBeCloseTo(mmToPx(50), 6);
    expect(path.h).toBeCloseTo(mmToPx(50), 6);
    expect(path.lineWidth).toBeCloseTo(mmToPx(1) * 0.5, 6);
    expect(path.stroke).toBe("#000000");
    expect(path.fill).toBeNull();
    expect(path.cmds.length).toBe(3);
    expect(path.cmds[0]).toEqual({ c: "M", x: mmToPx(10), y: mmToPx(20) });
    expect(path.cmds[1]).toEqual({ c: "L", x: mmToPx(60), y: mmToPx(20) });
    expect(path.cmds[2]).toEqual({ c: "Z" });
  });

  it("无法解码的文本编码跳过并仅告警一次 ofd.font", () => {
    const contentXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<ofd:Page xmlns:ofd="http://www.ofdspec.org/2016">',
      "  <ofd:Content>",
      '    <ofd:Layer ID="1">',
      '      <ofd:TextObject ID="3" Boundary="10 80 60 8" Font="10" Size="3.5">',
      '        <ofd:FillColor Value="0 0 0"/>',
      '        <ofd:TextCode X="0" Y="0">ZZZZ</ofd:TextCode>',
      "      </ofd:TextObject>",
      '      <ofd:TextObject ID="4" Boundary="10 100 60 8" Font="10" Size="3.5">',
      "        <ofd:TextCode X=\"0\" Y=\"0\">ZZ</ofd:TextCode>",
      "      </ofd:TextObject>",
      "    </ofd:Layer>",
      "  </ofd:Content>",
      "</ofd:Page>"
    ].join("\n");
    const zip = buildZip({
      "OFD.xml": OFD_XML,
      "Doc_0/Document.xml": DOC_XML,
      "Doc_0/Pages/Page_0/Content.xml": contentXml
    });
    const warnings: string[] = [];
    const doc = parseOfd(toBuf(zip), makeCtx(warnings));
    expect(doc.pages[0].items.length).toBe(0);
    expect(warnings.filter(c => c === "ofd.font").length).toBe(1);
  });

  it("损坏输入抛 CORRUPT", () => {
    expectErrorCode(() => parseOfd(toBuf(new Uint8Array([1, 2, 3, 4, 5, 6])), makeCtx()), "CORRUPT");
    expectErrorCode(() => parseOfd(toBuf(buildZip({ "Doc_0/Document.xml": DOC_XML })), makeCtx()), "CORRUPT");
    expectErrorCode(() => parseOfd(toBuf(buildZip({ "OFD.xml": OFD_XML })), makeCtx()), "CORRUPT");
  });
});
