import { describe, expect, it } from "vitest";
import {
  OpenLoomFileViewerError,
  mmToPx,
  ptToPx,
  resolveLimits,
  type ParseContext
} from "@open-loom.com/fileviewer-core";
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

  it("十六进制 TextCode 无法解码时跳过并仅告警一次 ofd.font", () => {
    const contentXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<ofd:Page xmlns:ofd="http://www.ofdspec.org/2016">',
      "  <ofd:Content>",
      '    <ofd:Layer ID="1">',
      '      <ofd:TextObject ID="3" Boundary="10 80 60 8" Font="10" Size="3.5">',
      '        <ofd:FillColor Value="0 0 0"/>',
      '        <ofd:TextCode X="0" Y="0">FFFE</ofd:TextCode>',
      "      </ofd:TextObject>",
      '      <ofd:TextObject ID="4" Boundary="10 100 60 8" Font="10" Size="3.5">',
      '        <ofd:TextCode X="0" Y="0">FFFF</ofd:TextCode>',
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

  it("页级 PhysicalBox 为 pt 坐标系时按 pt 换算，并解析 DrawParam 引用与图像 CTM 显示框", () => {
    const docXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<ofd:Document xmlns:ofd="http://www.ofdspec.org/2016">',
      "  <ofd:CommonData>",
      "    <ofd:PageArea><ofd:PhysicalBox>0 0 210 297</ofd:PhysicalBox></ofd:PageArea>",
      "    <ofd:DocumentRes>DocumentRes.xml</ofd:DocumentRes>",
      "  </ofd:CommonData>",
      "  <ofd:Pages>",
      '    <ofd:Page ID="1" BaseLoc="Pages/Page_0/Content.xml"/>',
      "  </ofd:Pages>",
      "</ofd:Document>"
    ].join("\n");
    const resXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<ofd:Res xmlns:ofd="http://www.ofdspec.org/2016" BaseLoc="Res">',
      "  <ofd:DrawParams>",
      '    <ofd:DrawParam ID="4" LineWidth="0.352"><ofd:FillColor Value="255 255 255"/></ofd:DrawParam>',
      '    <ofd:DrawParam ID="12" LineWidth="0.5"><ofd:FillColor Value="128 0 0"/><ofd:StrokeColor Value="128 0 0"/></ofd:DrawParam>',
      "  </ofd:DrawParams>",
      "  <ofd:MultiMedias>",
      '    <ofd:MultiMedia Type="Image" ID="6"><ofd:MediaFile>/Doc_0/Res/img.png</ofd:MediaFile></ofd:MultiMedia>',
      "  </ofd:MultiMedias>",
      "</ofd:Res>"
    ].join("\n");
    const contentXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<ofd:Page xmlns:ofd="http://www.ofdspec.org/2016">',
      "  <ofd:Area><ofd:PhysicalBox>0 0 595 397</ofd:PhysicalBox></ofd:Area>",
      "  <ofd:Content>",
      '    <ofd:Layer Type="Body" ID="2">',
      '      <ofd:PageBlock ID="3">',
      '        <ofd:PathObject Boundary="0 0 595 397" Fill="true" Stroke="false" DrawParam="4" ID="5">',
      "          <ofd:AbbreviatedData>M 0 0 L 595 0 L 595 397 L 0 397 L 0 0 C</ofd:AbbreviatedData>",
      "        </ofd:PathObject>",
      '        <ofd:PathObject Boundary="0 0 595 397" Fill="true" Stroke="false" DrawParam="12" ID="13">',
      "          <ofd:AbbreviatedData>M 10 20 L 100 20 L 100 80 L 10 80 C</ofd:AbbreviatedData>",
      "        </ofd:PathObject>",
      '        <ofd:ImageObject ID="7" CTM="53.69 0 0 53.69 18.43 17.01" ResourceID="6" Boundary="0 0 595 397"/>',
      "      </ofd:PageBlock>",
      "    </ofd:Layer>",
      "  </ofd:Content>",
      "</ofd:Page>"
    ].join("\n");
    const warnings: string[] = [];
    const doc = parseOfd(
      toBuf(
        buildZip({
          "OFD.xml": OFD_XML,
          "Doc_0/Document.xml": docXml,
          "Doc_0/DocumentRes.xml": resXml,
          "Doc_0/Pages/Page_0/Content.xml": contentXml,
          "Doc_0/Res/img.png": PNG_BYTES
        })
      ),
      makeCtx(warnings)
    );
    const page = doc.pages[0];
    expect(page.width).toBeCloseTo(ptToPx(595), 6);
    expect(page.height).toBeCloseTo(ptToPx(397), 6);
    expect(doc.pageWidth).toBeCloseTo(ptToPx(595), 6);

    // DrawParam 引用决定填充色与线宽；路径坐标按 pt 换算
    const bg = page.items[0] as OfdPathItem;
    expect(bg.fill).toBe("#ffffff");
    expect(bg.stroke).toBeNull();
    expect(bg.lineWidth).toBeCloseTo(mmToPx(0.352), 6);
    const mark = page.items[1] as OfdPathItem;
    expect(mark.fill).toBe("#800000");
    expect(mark.stroke).toBeNull();
    expect(mark.lineWidth).toBeCloseTo(mmToPx(0.5), 6);
    expect(mark.cmds[0]).toEqual({ c: "M", x: ptToPx(10), y: ptToPx(20) });
    expect(mark.cmds[1]).toEqual({ c: "L", x: ptToPx(100), y: ptToPx(20) });

    // Boundary 为整页且 CTM 平移缩放在页内时，图像显示框取 [e, e+a] × [f, f+d]
    const image = page.items[2] as OfdImageItem;
    expect(image.kind).toBe("image");
    expect(image.x).toBeCloseTo(ptToPx(18.43), 6);
    expect(image.y).toBeCloseTo(ptToPx(17.01), 6);
    expect(image.w).toBeCloseTo(ptToPx(53.69), 6);
    expect(image.h).toBeCloseTo(ptToPx(53.69), 6);
    expect(warnings).toEqual([]);
  });

  it("页级 PhysicalBox 为自定义 mm 尺寸时覆盖 Document 默认尺寸，不误判为 pt", () => {
    const contentXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<ofd:Page xmlns:ofd="http://www.ofdspec.org/2016">',
      "  <ofd:Area><ofd:PhysicalBox>0 0 210 140</ofd:PhysicalBox></ofd:Area>",
      "  <ofd:Content>",
      '    <ofd:Layer ID="1">',
      '      <ofd:PathObject ID="2" Boundary="0 0 210 140" Fill="true" Stroke="false">',
      '        <ofd:FillColor Value="#ffffff"/>',
      "        <ofd:AbbreviatedData>M 0 0 L 210 0 L 210 140 L 0 140 C</ofd:AbbreviatedData>",
      "      </ofd:PathObject>",
      "    </ofd:Layer>",
      "  </ofd:Content>",
      "</ofd:Page>"
    ].join("\n");
    const doc = parseOfd(
      toBuf(
        buildZip({
          "OFD.xml": OFD_XML,
          "Doc_0/Document.xml": DOC_XML,
          "Doc_0/DocumentRes.xml": RES_XML,
          "Doc_0/Pages/Page_0/Content.xml": contentXml,
          "Doc_0/res/image_0.PNG": PNG_BYTES
        })
      ),
      makeCtx()
    );
    const page = doc.pages[0];
    expect(page.width).toBeCloseTo(mmToPx(210), 6);
    expect(page.height).toBeCloseTo(mmToPx(140), 6);
    const path = page.items[0] as OfdPathItem;
    expect(path.cmds[1]).toEqual({ c: "L", x: mmToPx(210), y: 0 });
    expect(path.cmds[2]).toEqual({ c: "L", x: mmToPx(210), y: mmToPx(140) });
  });

  it("非整页 Boundary 的规范图像对象直接以 Boundary 作为页面显示框，不重复叠加 CTM", () => {
    const contentXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<ofd:Page xmlns:ofd="http://www.ofdspec.org/2016">',
      "  <ofd:Content>",
      '    <ofd:Layer ID="1">',
      '      <ofd:ImageObject ID="4" Boundary="10 20 30 40" CTM="30 0 0 40 0 0" ResourceID="20"/>',
      "    </ofd:Layer>",
      "  </ofd:Content>",
      "</ofd:Page>"
    ].join("\n");
    const doc = parseOfd(
      toBuf(
        buildZip({
          "OFD.xml": OFD_XML,
          "Doc_0/Document.xml": DOC_XML,
          "Doc_0/DocumentRes.xml": RES_XML,
          "Doc_0/Pages/Page_0/Content.xml": contentXml,
          "Doc_0/res/image_0.PNG": PNG_BYTES
        })
      ),
      makeCtx()
    );
    const image = doc.pages[0].items[0] as OfdImageItem;
    expect(image.x).toBeCloseTo(mmToPx(10), 6);
    expect(image.y).toBeCloseTo(mmToPx(20), 6);
    expect(image.w).toBeCloseTo(mmToPx(30), 6);
    expect(image.h).toBeCloseTo(mmToPx(40), 6);
  });

  it("对象内联颜色优先于 DrawParam 引用", () => {
    const docXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<ofd:Document xmlns:ofd="http://www.ofdspec.org/2016">',
      "  <ofd:CommonData>",
      "    <ofd:PageArea><ofd:PhysicalBox>0 0 210 297</ofd:PhysicalBox></ofd:PageArea>",
      "    <ofd:DocumentRes>DocumentRes.xml</ofd:DocumentRes>",
      "  </ofd:CommonData>",
      "  <ofd:Pages>",
      '    <ofd:Page ID="1" BaseLoc="Pages/Page_0/Content.xml"/>',
      "  </ofd:Pages>",
      "</ofd:Document>"
    ].join("\n");
    const resXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<ofd:Res xmlns:ofd="http://www.ofdspec.org/2016">',
      "  <ofd:DrawParams>",
      '    <ofd:DrawParam ID="12" LineWidth="0.5"><ofd:FillColor Value="128 0 0"/></ofd:DrawParam>',
      "  </ofd:DrawParams>",
      "</ofd:Res>"
    ].join("\n");
    const contentXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<ofd:Page xmlns:ofd="http://www.ofdspec.org/2016">',
      "  <ofd:Content>",
      '    <ofd:Layer ID="1">',
      '      <ofd:PathObject ID="2" Boundary="0 0 10 10" Fill="true" Stroke="false" DrawParam="12" LineWidth="1.2">',
      '        <ofd:FillColor Value="#00FF00"/>',
      "        <ofd:AbbreviatedData>M 0 0 L 10 0 L 10 10 C</ofd:AbbreviatedData>",
      "      </ofd:PathObject>",
      "    </ofd:Layer>",
      "  </ofd:Content>",
      "</ofd:Page>"
    ].join("\n");
    const doc = parseOfd(
      toBuf(
        buildZip({
          "OFD.xml": OFD_XML,
          "Doc_0/Document.xml": docXml,
          "Doc_0/DocumentRes.xml": resXml,
          "Doc_0/Pages/Page_0/Content.xml": contentXml
        })
      ),
      makeCtx()
    );
    const path = doc.pages[0].items[0] as OfdPathItem;
    expect(path.fill).toBe("#00ff00");
    expect(path.lineWidth).toBeCloseTo(mmToPx(1.2), 6);
  });

  it("TextCode 为直接 Unicode 文本时保留文字，纯数字文本也不误判为十六进制", () => {
    const contentXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<ofd:Page xmlns:ofd="http://www.ofdspec.org/2016">',
      "  <ofd:Content>",
      '    <ofd:Layer ID="1">',
      '      <ofd:TextObject ID="2" Boundary="10 10 20 3.175" Font="10" Size="3.175" Fill="true">',
      '        <ofd:FillColor Value="127 0 0"/>',
      '        <ofd:TextCode X="0" Y="2.7285">名称：</ofd:TextCode>',
      "      </ofd:TextObject>",
      '      <ofd:TextObject ID="3" Boundary="10 20 20 3.175" Font="10" Size="3.175" Fill="true">',
      '        <ofd:FillColor Value="0 0 0"/>',
      '        <ofd:TextCode X="0" Y="2.7285">2025</ofd:TextCode>',
      "      </ofd:TextObject>",
      "    </ofd:Layer>",
      "  </ofd:Content>",
      "</ofd:Page>"
    ].join("\n");
    const warnings: string[] = [];
    const doc = parseOfd(
      toBuf(
        buildZip({
          "OFD.xml": OFD_XML,
          "Doc_0/Document.xml": DOC_XML,
          "Doc_0/DocumentRes.xml": RES_XML,
          "Doc_0/Pages/Page_0/Content.xml": contentXml
        })
      ),
      makeCtx(warnings)
    );
    const items = doc.pages[0].items as OfdTextItem[];
    expect(items.length).toBe(2);
    expect(items[0].text).toBe("名称：");
    expect(items[0].color).toBe("#7f0000");
    expect(items[1].text).toBe("2025");
    expect(warnings).toEqual([]);
  });

  it("文本对象 CTM 只影响字号，不改写 Boundary 页面坐标", () => {
    const contentXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<ofd:Page xmlns:ofd="http://www.ofdspec.org/2016">',
      "  <ofd:Content>",
      '    <ofd:Layer ID="1">',
      '      <ofd:TextObject ID="2" Boundary="112.1128 33.0396 8.4772 3.175" CTM="0.89 0 0 1 0 0" Font="10" Size="3.175" Fill="true">',
      '        <ofd:TextCode X="0" Y="2.7285">名称：</ofd:TextCode>',
      "      </ofd:TextObject>",
      "    </ofd:Layer>",
      "  </ofd:Content>",
      "</ofd:Page>"
    ].join("\n");
    const warnings: string[] = [];
    const doc = parseOfd(
      toBuf(
        buildZip({
          "OFD.xml": OFD_XML,
          "Doc_0/Document.xml": DOC_XML,
          "Doc_0/DocumentRes.xml": RES_XML,
          "Doc_0/Pages/Page_0/Content.xml": contentXml
        })
      ),
      makeCtx(warnings)
    );
    const item = doc.pages[0].items[0] as OfdTextItem;
    expect(item.x).toBeCloseTo(mmToPx(112.1128), 6);
    expect(item.y).toBeCloseTo(mmToPx(33.0396), 6);
    expect(item.w).toBeCloseTo(mmToPx(8.4772), 6);
    expect(item.h).toBeCloseTo(mmToPx(3.175), 6);
    expect(item.size).toBeCloseTo(mmToPx(3.175), 6);
    expect(warnings).toEqual([]);
  });

  it("资源文件 BaseLoc 参与图片路径解析，规范图片显示框取 Boundary", () => {
    const resXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<ofd:Res BaseLoc="Res" xmlns:ofd="http://www.ofdspec.org/2016">',
      "  <ofd:MultiMedias>",
      '    <ofd:MultiMedia Type="Image" ID="91">',
      "      <ofd:MediaFile>Image-91.png</ofd:MediaFile>",
      "    </ofd:MultiMedia>",
      "  </ofd:MultiMedias>",
      "</ofd:Res>"
    ].join("\n");
    const contentXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<ofd:Page xmlns:ofd="http://www.ofdspec.org/2016">',
      "  <ofd:Content>",
      '    <ofd:Layer ID="1">',
      '      <ofd:ImageObject ID="90" Boundary="90.0994 8.5019 29.9861 19.4028" CTM="29.9861 0 0 19.4028 0 0" ResourceID="91"/>',
      "    </ofd:Layer>",
      "  </ofd:Content>",
      "</ofd:Page>"
    ].join("\n");
    const warnings: string[] = [];
    const doc = parseOfd(
      toBuf(
        buildZip({
          "OFD.xml": OFD_XML,
          "Doc_0/Document.xml": DOC_XML,
          "Doc_0/DocumentRes.xml": resXml,
          "Doc_0/Pages/Page_0/Content.xml": contentXml,
          "Doc_0/Res/Image-91.png": PNG_BYTES
        })
      ),
      makeCtx(warnings)
    );
    const image = doc.pages[0].items[0] as OfdImageItem;
    expect(image.kind).toBe("image");
    expect(image.x).toBeCloseTo(mmToPx(90.0994), 6);
    expect(image.y).toBeCloseTo(mmToPx(8.5019), 6);
    expect(image.w).toBeCloseTo(mmToPx(29.9861), 6);
    expect(image.h).toBeCloseTo(mmToPx(19.4028), 6);
    expect(doc.resources["91"].mime).toBe("image/png");
    expect(doc.resources["91"].data).toBeDefined();
    expect(warnings).toEqual([]);
  });
});
