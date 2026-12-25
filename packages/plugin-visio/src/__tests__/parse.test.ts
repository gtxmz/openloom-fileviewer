import { describe, expect, it } from "vitest";
import { OpenLoomFileViewerError, resolveLimits, type ParseContext } from "@open-loom.com/fileviewer-core";
import { buildZip } from "../../../../test-utils/zip-builder";
import { buildCfb } from "../../../../test-utils/cfb-writer";
import { PLUGIN_FORMATS, detectVisio, parseVisio } from "../parse";

function toBuf(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer as ArrayBuffer;
}

function makeCtx(overrides: Partial<ParseContext> = {}): ParseContext & { warnings: string[] } {
  const warnings: string[] = [];
  const ctx = {
    format: "vsdx",
    limits: resolveLimits(),
    warn: (code: string) => {
      warnings.push(code);
    },
    progress: () => {},
    isAborted: () => false,
    throwIfAborted: () => {},
    ...overrides,
    warnings
  };
  return ctx as ParseContext & { warnings: string[] };
}

const DOCUMENT_XML = `<?xml version="1.0" encoding="UTF-8"?>
<VisioDocument xmlns="http://schemas.microsoft.com/office/visio/2012/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <DocumentSettings TopPage="0" DefaultTextStyle="0" DefaultLineStyle="0" DefaultFillStyle="0"/>
  <FaceNames><FaceName NameU="Calibri"/></FaceNames>
  <StyleSheets>
    <StyleSheet ID="0" NameU="No Style">
      <Cell N="LineWeight" V="0.01"/>
      <Cell N="LineColor" V="#000000"/>
      <Cell N="LinePattern" V="1"/>
      <Cell N="FillForegnd" V="#3366CC"/>
      <Cell N="FillPattern" V="1"/>
    </StyleSheet>
  </StyleSheets>
</VisioDocument>`;

const PAGE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PageContents xmlns="http://schemas.microsoft.com/office/visio/2012/main">
  <Shapes>
    <Shape ID="1" Type="Shape" NameU="Rect">
      <Cell N="PinX" V="2"/>
      <Cell N="PinY" V="2"/>
      <Cell N="Width" V="2"/>
      <Cell N="Height" V="1"/>
      <Cell N="LinePattern" V="1"/>
      <Cell N="LineColor" V="#FF0000"/>
      <Cell N="LineWeight" V="0.02"/>
      <Cell N="FillForegnd" V="#00FF00"/>
      <Cell N="FillPattern" V="1"/>
      <Section N="Geometry" IX="0">
        <Cell N="NoFill" V="0"/>
        <Cell N="NoLine" V="0"/>
        <Row T="MoveTo" IX="1"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>
        <Row T="LineTo" IX="2"><Cell N="X" V="2"/><Cell N="Y" V="0"/></Row>
        <Row T="LineTo" IX="3"><Cell N="X" V="2"/><Cell N="Y" V="1"/></Row>
        <Row T="LineTo" IX="4"><Cell N="X" V="0"/><Cell N="Y" V="1"/></Row>
        <Row T="LineTo" IX="5"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>
      </Section>
      <Text><cp IX="0"/><pp IX="0"/>Hello Visio</Text>
      <Section N="Character"><Row IX="0"><Cell N="Size" V="0.25"/><Cell N="Color" V="#112233"/></Row></Section>
      <Section N="Paragraph"><Row IX="0"><Cell N="HorzAlign" V="1"/></Row></Section>
    </Shape>
  </Shapes>
</PageContents>`;

const PAGES_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Pages xmlns="http://schemas.microsoft.com/office/visio/2012/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <Page ID="0" NameU="Page-1">
    <PageSheet>
      <Cell N="PageWidth" V="8.5"/>
      <Cell N="PageHeight" V="11"/>
      <Cell N="PageColor" V="#FFFFFF"/>
    </PageSheet>
    <Rel r:id="rId1"/>
  </Page>
</Pages>`;

const PAGES_RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.microsoft.com/office/visio/2012/relationships/page" Target="page1.xml"/>
</Relationships>`;

function minimalVsdx(extra: Record<string, string | Uint8Array> = {}): Uint8Array {
  return buildZip({
    "visio/document.xml": DOCUMENT_XML,
    "visio/pages/pages.xml": PAGES_XML,
    "visio/pages/_rels/pages.xml.rels": PAGES_RELS,
    "visio/pages/page1.xml": PAGE_XML,
    ...extra
  });
}

describe("visio 格式识别与解析", () => {
  it("PLUGIN_FORMATS 包含 VSDX 族扩展名", () => {
    expect([...PLUGIN_FORMATS]).toEqual(["vsdx", "vsdm", "vssx", "vssm", "vstx", "vstm"]);
  });

  it("detectVisio 基于 ZIP / CFB 结构与扩展名兜底", () => {
    const buf = toBuf(minimalVsdx());
    expect(detectVisio(buf, { ext: "vsdx", entries: ["visio/document.xml"], container: "zip" })).toBe(100);
    expect(detectVisio(buf, { ext: "zip", entries: ["word/document.xml"], container: "zip" })).toBe(0);
    expect(detectVisio(buf, { ext: "vsdx", entries: ["other.txt"], container: "zip" })).toBe(1);
    expect(detectVisio(buf)).toBe(100);

    const cfbBuf = toBuf(buildCfb([{ name: "VisioDocument", data: new Uint8Array(32) }]));
    expect(detectVisio(cfbBuf, { ext: "vsd", entries: ["VisioDocument"], container: "ole2" })).toBe(100);
    expect(detectVisio(cfbBuf)).toBe(100);
    expect(detectVisio(cfbBuf, { ext: "vsd", entries: ["WordDocument"], container: "ole2" })).toBe(1);

    expect(detectVisio(toBuf(new Uint8Array([1, 2, 3, 4])))).toBe(0);
    expect(detectVisio(new ArrayBuffer(0), { ext: "vsdx" })).toBe(1);
  });

  it("解析最小 VSDX：页面尺寸、几何路径与富文本", async () => {
    const buf = toBuf(minimalVsdx());
    const ctx = makeCtx();
    const doc = await parseVisio(buf, ctx);
    expect(doc.format).toBe("vsdx");
    expect(doc.pageCount).toBe(1);
    expect(doc.pages).toHaveLength(1);
    const page = doc.pages[0];
    expect(page.width).toBeCloseTo(8.5 * 96, 3);
    expect(page.height).toBeCloseTo(11 * 96, 3);
    expect(page.background.toUpperCase()).toBe("#FFFFFF");

    const pathCmd = page.commands.find(c => c.op === "path");
    expect(pathCmd).toBeTruthy();
    if (pathCmd && pathCmd.op === "path") {
      expect(pathCmd.cmds.length).toBeGreaterThanOrEqual(5);
      expect(pathCmd.cmds[0].c).toBe("M");
      expect(pathCmd.fill).toEqual({ kind: "solid", color: "#00FF00" });
      expect(pathCmd.stroke?.color).toBe("#FF0000");
      expect(pathCmd.stroke?.width).toBeGreaterThan(0);
    }
    const textCmd = page.commands.find(c => c.op === "text");
    expect(textCmd).toBeTruthy();
    if (textCmd && textCmd.op === "text") {
      expect(textCmd.paragraphs).toHaveLength(1);
      const run = textCmd.paragraphs[0].runs[0];
      expect(run.text).toBe("Hello Visio");
      expect(run.fontSize).toBeCloseTo(24, 3);
      expect(run.color.toUpperCase()).toBe("#112233");
      expect(textCmd.paragraphs[0].align).toBe("center");
    }
  });

  it("优先读取 windows.xml 绘图窗口保存的活动页、缩放与视口中心", async () => {
    const windowsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Windows xmlns="http://schemas.microsoft.com/office/visio/2012/main" ClientWidth="1280" ClientHeight="720">
  <Window ID="1" WindowType="Stencil" ViewScale="2" ViewCenterX="4" ViewCenterY="4"/>
  <Window ID="0" WindowType="Drawing" Page="0" ViewScale="0.98" ViewCenterX="2" ViewCenterY="3"/>
</Windows>`;
    const doc = await parseVisio(
      toBuf(minimalVsdx({ "visio/windows.xml": windowsXml })),
      makeCtx()
    );
    expect(doc.initialView).toEqual({
      pageIndex: 0,
      zoom: 0.98,
      centerX: 2 * 96,
      centerY: (11 - 3) * 96
    });
  });

  it("无 windows.xml 时回退到 Page 元素上的视图属性并定位活动页", async () => {
    const pagesXml = `<?xml version="1.0" encoding="UTF-8"?>
<Pages xmlns="http://schemas.microsoft.com/office/visio/2012/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <Page ID="0" NameU="Page-1">
    <PageSheet><Cell N="PageWidth" V="8.5"/><Cell N="PageHeight" V="11"/></PageSheet>
    <Rel r:id="rId1"/>
  </Page>
  <Page ID="1" NameU="Page-2" ViewScale="2" ViewCenterX="4" ViewCenterY="6">
    <PageSheet><Cell N="PageWidth" V="8"/><Cell N="PageHeight" V="10"/></PageSheet>
    <Rel r:id="rId1"/>
  </Page>
</Pages>`;
    const z = buildZip({
      "visio/document.xml": DOCUMENT_XML.replace('TopPage="0"', 'TopPage="1"'),
      "visio/pages/pages.xml": pagesXml,
      "visio/pages/_rels/pages.xml.rels": PAGES_RELS,
      "visio/pages/page1.xml": PAGE_XML
    });
    const doc = await parseVisio(toBuf(z), makeCtx());
    expect(doc.initialView).toEqual({
      pageIndex: 1,
      zoom: 2,
      centerX: 4 * 96,
      centerY: (10 - 6) * 96
    });
  });

  it("无效或越界的视图值被忽略", async () => {
    const windowsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Windows xmlns="http://schemas.microsoft.com/office/visio/2012/main">
  <Window ID="0" WindowType="Drawing" Page="0" ViewScale="0" ViewCenterX="99" ViewCenterY="99"/>
</Windows>`;
    const doc = await parseVisio(
      toBuf(minimalVsdx({ "visio/windows.xml": windowsXml })),
      makeCtx()
    );
    expect(doc.initialView).toBeUndefined();
  });

  it("旧版 VSD（CFB）识别并返回另存提示", async () => {
    const cfb = buildCfb([{ name: "VisioDocument", data: new Uint8Array(64) }]);
    const ctx = makeCtx({ format: "vsd" });
    const doc = await parseVisio(toBuf(cfb), ctx);
    expect(doc.format).toBe("vsd");
    expect(doc.pageCount).toBe(0);
    expect(doc.pages).toHaveLength(0);
    expect(doc.notice).toContain(".vsdx");
  });

  it("加密与损坏输入抛出对应错误码", async () => {
    await expect(parseVisio(new ArrayBuffer(0), makeCtx())).rejects.toMatchObject({ code: "CORRUPT" });
    await expect(parseVisio(toBuf(buildZip({ "a.txt": "x" })), makeCtx())).rejects.toMatchObject({
      code: "CORRUPT"
    });
    await expect(parseVisio(toBuf(new Uint8Array([9, 9, 9, 9])), makeCtx())).rejects.toMatchObject({
      code: "UNSUPPORTED_FORMAT"
    });

    const encryptedCfb = buildCfb([
      { name: "EncryptionInfo", data: new Uint8Array(32) },
      { name: "EncryptedPackage", data: new Uint8Array(32) }
    ]);
    await expect(parseVisio(toBuf(encryptedCfb), makeCtx({ format: "vsd" }))).rejects.toMatchObject({
      code: "ENCRYPTED"
    });
  });

  it("响应取消信号", async () => {
    const ctx = makeCtx({
      isAborted: () => true,
      throwIfAborted: () => {
        throw new OpenLoomFileViewerError("ABORTED", "已取消");
      }
    });
    await expect(parseVisio(toBuf(minimalVsdx()), ctx)).rejects.toMatchObject({ code: "ABORTED" });
  });

  it("1D 连接线按端点和 Connects glue 解算位置", async () => {
    const page = `<?xml version="1.0" encoding="UTF-8"?>
<PageContents xmlns="http://schemas.microsoft.com/office/visio/2012/main">
  <Shapes>
    <Shape ID="1" Type="Shape">
      <Cell N="PinX" V="4"/><Cell N="PinY" V="4"/><Cell N="Width" V="2"/><Cell N="Height" V="1"/>
      <Cell N="FillPattern" V="0"/><Cell N="LinePattern" V="0"/>
      <Section N="Connection"><Row IX="0"><Cell N="X" V="2"/><Cell N="Y" V="0.5"/></Row></Section>
    </Shape>
    <Shape ID="2" Type="Shape">
      <Cell N="PinX" V="1"/><Cell N="PinY" V="1"/><Cell N="Width" V="1"/><Cell N="Height" V="1"/>
      <Cell N="FillPattern" V="0"/><Cell N="LinePattern" V="0"/>
      <Section N="Connection"><Row IX="0"><Cell N="X" V="0"/><Cell N="Y" V="0.5"/></Row></Section>
    </Shape>
    <Shape ID="3" Type="Shape">
      <Cell N="BeginX" V="1"/><Cell N="BeginY" V="1"/><Cell N="EndX" V="2"/><Cell N="EndY" V="2"/>
      <Cell N="Width" V="5.4083"/><Cell N="Height" V="0"/>
      <Cell N="FillPattern" V="0"/><Cell N="LinePattern" V="1"/>
      <Cell N="LineColor" V="#0000FF"/><Cell N="LineWeight" V="0.02"/>
      <Section N="Geometry" IX="0">
        <Cell N="NoFill" V="1"/><Cell N="NoLine" V="0"/>
        <Row T="MoveTo" IX="1"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>
        <Row T="LineTo" IX="2"><Cell N="X" V="5.4083"/><Cell N="Y" V="0"/></Row>
      </Section>
    </Shape>
  </Shapes>
  <Connects>
    <Connect FromSheet="3" FromCell="BeginX" ToSheet="1" ToCell="Connections.X1"/>
    <Connect FromSheet="3" FromCell="EndX" ToSheet="2" ToCell="Connections.X1"/>
  </Connects>
</PageContents>`;
    const zip = buildZip({
      "visio/document.xml": DOCUMENT_XML,
      "visio/pages/pages.xml": PAGES_XML,
      "visio/pages/_rels/pages.xml.rels": PAGES_RELS,
      "visio/pages/page1.xml": page
    });
    const doc = await parseVisio(toBuf(zip), makeCtx());
    const paths = doc.pages[0].commands.filter(c => c.op === "path");
    expect(paths).toHaveLength(1);
    const path = paths[0];
    if (path.op !== "path") throw new Error("expected path");
    expect(path.stroke?.color).toBe("#0000FF");
    const first = path.cmds[0];
    const last = path.cmds[path.cmds.length - 1];
    expect(first.c).toBe("M");
    expect(last.c).toBe("L");
    if (first.c !== "M" || last.c !== "L") throw new Error("unexpected cmds");
    // Glue 覆盖了形状自带的 Begin/End：起点=形状1连接点(5,4)in，终点=形状2连接点(0.5,1)in
    expect(first.x).toBeCloseTo(5 * 96, 2);
    expect(first.y).toBeCloseTo((11 - 4) * 96, 2);
    expect(last.x).toBeCloseTo(0.5 * 96, 2);
    expect(last.y).toBeCloseTo((11 - 1) * 96, 2);
  });

  it("OLE 嵌入对象优先提取 CFB 流中的 EMF 预览图", async () => {
    const emf = new Uint8Array(88);
    emf[0] = 1; // EMR_HEADER
    emf[4] = 88; // nSize
    emf[40] = 0x20;
    emf[41] = 0x45;
    emf[42] = 0x4d;
    emf[43] = 0x46; // " EMF"
    emf[48] = 88; // nBytes
    const ole = buildCfb([{ name: "Package", data: emf }]);
    const page = `<?xml version="1.0" encoding="UTF-8"?>
<PageContents xmlns="http://schemas.microsoft.com/office/visio/2012/main">
  <Shapes>
    <Shape ID="2" Type="Foreign">
      <Cell N="PinX" V="2"/><Cell N="PinY" V="2"/><Cell N="Width" V="2"/><Cell N="Height" V="1"/>
      <ForeignData Rel="rId1"><Cell N="ImgWidth" V="192"/><Cell N="ImgHeight" V="96"/></ForeignData>
    </Shape>
  </Shapes>
</PageContents>`;
    const pageRels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.microsoft.com/office/visio/2012/relationships/oleObject" Target="../embeddings/oleObject1.bin"/>
</Relationships>`;
    const zip = buildZip({
      "visio/document.xml": DOCUMENT_XML,
      "visio/pages/pages.xml": PAGES_XML,
      "visio/pages/_rels/pages.xml.rels": PAGES_RELS,
      "visio/pages/page1.xml": page,
      "visio/pages/_rels/page1.xml.rels": pageRels,
      "visio/embeddings/oleObject1.bin": ole
    });
    const doc = await parseVisio(toBuf(zip), makeCtx());
    const keys = Object.keys(doc.images);
    expect(keys).toHaveLength(1);
    const asset = doc.images[keys[0]];
    expect(asset.mime).toBe("image/x-emf");
    expect(asset.data[0]).toBe(1);
    expect(asset.data.length).toBe(88);
    const imgCmd = doc.pages[0].commands.find(c => c.op === "image");
    expect(imgCmd).toBeTruthy();
    if (imgCmd && imgCmd.op === "image") expect(imgCmd.asset).toBe(keys[0]);
  });

  it("OLE 无预览图时告警 visio.ole 并跳过", async () => {
    const ole = buildCfb([{ name: "Package", data: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]) }]);
    const page = `<?xml version="1.0" encoding="UTF-8"?>
<PageContents xmlns="http://schemas.microsoft.com/office/visio/2012/main">
  <Shapes>
    <Shape ID="2" Type="Foreign">
      <Cell N="PinX" V="2"/><Cell N="PinY" V="2"/><Cell N="Width" V="1"/><Cell N="Height" V="1"/>
      <ForeignData Rel="rId1"/>
    </Shape>
  </Shapes>
</PageContents>`;
    const pageRels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.microsoft.com/office/visio/2012/relationships/oleObject" Target="../embeddings/oleObject1.bin"/>
</Relationships>`;
    const zip = buildZip({
      "visio/document.xml": DOCUMENT_XML,
      "visio/pages/pages.xml": PAGES_XML,
      "visio/pages/_rels/pages.xml.rels": PAGES_RELS,
      "visio/pages/page1.xml": page,
      "visio/pages/_rels/page1.xml.rels": pageRels,
      "visio/embeddings/oleObject1.bin": ole
    });
    const ctx = makeCtx();
    const doc = await parseVisio(toBuf(zip), ctx);
    expect(ctx.warnings).toContain("visio.ole");
    expect(Object.keys(doc.images)).toHaveLength(0);
    expect(doc.pages[0].commands.some(c => c.op === "image")).toBe(false);
  });

  it("文本块背景色与透明度解析到文本指令", async () => {
    const page = `<?xml version="1.0" encoding="UTF-8"?>
<PageContents xmlns="http://schemas.microsoft.com/office/visio/2012/main">
  <Shapes>
    <Shape ID="5" Type="Shape">
      <Cell N="PinX" V="2"/><Cell N="PinY" V="2"/><Cell N="Width" V="2"/><Cell N="Height" V="1"/>
      <Cell N="TextBkgnd" V="1"/><Cell N="TextBkgndTrans" V="0.5"/>
      <Text><cp IX="0"/><pp IX="0"/>Background</Text>
    </Shape>
  </Shapes>
</PageContents>`;
    const zip = buildZip({
      "visio/document.xml": DOCUMENT_XML,
      "visio/pages/pages.xml": PAGES_XML,
      "visio/pages/_rels/pages.xml.rels": PAGES_RELS,
      "visio/pages/page1.xml": page
    });
    const doc = await parseVisio(toBuf(zip), makeCtx());
    const textCmd = doc.pages[0].commands.find(c => c.op === "text");
    expect(textCmd).toBeTruthy();
    if (textCmd && textCmd.op === "text") {
      expect(textCmd.background).toBe("rgba(255,255,255,0.5)");
    }
  });

  it("主题占位单元格回退继承样式、禁用渐变模板，并解析字体名与 tp 标记", async () => {
    const documentXml = `<?xml version="1.0" encoding="UTF-8"?>
<VisioDocument xmlns="http://schemas.microsoft.com/office/visio/2012/main">
  <DocumentSettings TopPage="0" DefaultTextStyle="0" DefaultLineStyle="0" DefaultFillStyle="0"/>
  <FaceNames>
    <FaceName NameU="Calibri"/>
    <FaceName NameU="SimSun"/>
    <FaceName NameU="Microsoft YaHei"/>
  </FaceNames>
  <StyleSheets>
    <StyleSheet ID="0" NameU="No Style">
      <Cell N="LineWeight" V="0.01"/>
      <Cell N="LineColor" V="#000000"/>
      <Cell N="LinePattern" V="1"/>
      <Cell N="FillForegnd" V="#FFFFFF"/>
      <Cell N="FillBkgnd" V="#000000"/>
      <Cell N="FillPattern" V="1"/>
      <Cell N="FillGradientEnabled" V="0"/>
    </StyleSheet>
    <StyleSheet ID="6" NameU="Theme" LineStyle="0" FillStyle="0" TextStyle="0">
      <Cell N="LineColor" V="Themed" F="THEMEVAL()"/>
      <Cell N="FillForegnd" V="Themed" F="THEMEVAL()"/>
      <Cell N="FillBkgnd" V="Themed" F="THEMEVAL()"/>
      <Cell N="FillGradientEnabled" V="0"/>
      <Section N="FillGradient" IX="0">
        <Row IX="0"><Cell N="GradientStopColor" V="Themed" F="THEMEVAL()"/></Row>
        <Row IX="1"><Cell N="GradientStopColor" V="Themed" F="THEMEVAL()"/></Row>
      </Section>
    </StyleSheet>
  </StyleSheets>
</VisioDocument>`;
    const page = `<?xml version="1.0" encoding="UTF-8"?>
<PageContents xmlns="http://schemas.microsoft.com/office/visio/2012/main">
  <Shapes>
    <Shape ID="1" Type="Shape" FillStyle="6" LineStyle="6" TextStyle="6">
      <Cell N="PinX" V="2"/><Cell N="PinY" V="2"/><Cell N="Width" V="2"/><Cell N="Height" V="1"/>
      <Section N="Geometry" IX="0">
        <Row T="MoveTo" IX="1"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>
        <Row T="LineTo" IX="2"><Cell N="X" V="2"/><Cell N="Y" V="0"/></Row>
        <Row T="LineTo" IX="3"><Cell N="X" V="2"/><Cell N="Y" V="1"/></Row>
        <Row T="LineTo" IX="4"><Cell N="X" V="0"/><Cell N="Y" V="1"/></Row>
        <Row T="LineTo" IX="5"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>
      </Section>
      <Text><cp IX="0"/><pp IX="0"/><tp IX="0"/>Hello<cp IX="1"/>中文</Text>
      <Section N="Character">
        <Row IX="0"><Cell N="Size" V="0.25"/><Cell N="Font" V="Microsoft YaHei"/><Cell N="Style" V="17"/></Row>
        <Row IX="1"><Cell N="Size" V="0.25"/><Cell N="Font" V="1"/><Cell N="Strikethru" V="1"/></Row>
      </Section>
      <Section N="Paragraph"><Row IX="0"><Cell N="HorzAlign" V="0"/></Row></Section>
    </Shape>
  </Shapes>
</PageContents>`;
    const zip = buildZip({
      "visio/document.xml": documentXml,
      "visio/pages/pages.xml": PAGES_XML,
      "visio/pages/_rels/pages.xml.rels": PAGES_RELS,
      "visio/pages/page1.xml": page
    });
    const doc = await parseVisio(toBuf(zip), makeCtx());
    const path = doc.pages[0].commands.find(c => c.op === "path");
    expect(path).toBeTruthy();
    if (path && path.op === "path") {
      // 占位的 THEMEVAL() 不得解析成黑色或启用 FillGradient 模板，应继承样式 0 的白底黑线
      expect(path.fill).toEqual({ kind: "solid", color: "#FFFFFF" });
      expect(path.stroke?.color?.toUpperCase()).toBe("#000000");
    }
    const text = doc.pages[0].commands.find(c => c.op === "text");
    expect(text).toBeTruthy();
    if (text && text.op === "text") {
      const runs = text.paragraphs[0].runs;
      expect(runs.map(r => r.text).join("")).toBe("Hello中文");
      expect(runs.some(r => r.text.indexOf("<tp") >= 0)).toBe(false);
      // Font 字符串是字体名而非索引；数字才按 FaceNames 索引
      expect(runs[0].fontFamily).toContain("Microsoft YaHei");
      expect(runs[runs.length - 1].fontFamily).toContain("SimSun");
      // Style 位 16 不代表删除线（Visio 用独立的 Strikethru 单元格）
      expect(runs[0].bold).toBe(true);
      expect(runs[0].strike).not.toBe(true);
      expect(runs[runs.length - 1].strike).toBe(true);
    }
  });

  it("1D 连接线母版 Del 行删除继承几何，带 Pin 时按 Pin/Angle 定位", async () => {
    const mastersXml = `<?xml version="1.0" encoding="UTF-8"?>
<Masters xmlns="http://schemas.microsoft.com/office/visio/2012/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <Master ID="10" NameU="Connector"><Rel r:id="rId1"/></Master>
</Masters>`;
    const mastersRels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.microsoft.com/office/visio/2012/relationships/master" Target="master1.xml"/>
</Relationships>`;
    const masterXml = `<?xml version="1.0" encoding="UTF-8"?>
<MasterContents xmlns="http://schemas.microsoft.com/office/visio/2012/main">
  <Shapes>
    <Shape ID="1" Type="Shape">
      <Cell N="BeginX" V="0"/><Cell N="BeginY" V="0"/><Cell N="EndX" V="1"/><Cell N="EndY" V="0"/>
      <Cell N="Width" V="1"/><Cell N="Height" V="0"/>
      <Cell N="LinePattern" V="1"/><Cell N="LineColor" V="#000080"/><Cell N="LineWeight" V="0.02"/>
      <Section N="Geometry" IX="0">
        <Cell N="NoFill" V="1"/><Cell N="NoLine" V="0"/>
        <Row T="MoveTo" IX="1"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>
        <Row T="LineTo" IX="2"><Cell N="X" V="1"/><Cell N="Y" V="0"/></Row>
        <Row T="LineTo" IX="3"><Cell N="X" V="2"/><Cell N="Y" V="0"/></Row>
        <Row T="LineTo" IX="4"><Cell N="X" V="3"/><Cell N="Y" V="0"/></Row>
      </Section>
    </Shape>
  </Shapes>
</MasterContents>`;
    const page = `<?xml version="1.0" encoding="UTF-8"?>
<PageContents xmlns="http://schemas.microsoft.com/office/visio/2012/main">
  <Shapes>
    <Shape ID="7" Type="Shape" Master="10">
      <Cell N="BeginX" V="9"/><Cell N="BeginY" V="9"/>
      <Cell N="PinX" V="3"/><Cell N="PinY" V="2"/>
      <Cell N="Width" V="4"/><Cell N="Height" V="0"/>
      <Cell N="LocPinX" V="0"/><Cell N="LocPinY" V="0"/>
      <Cell N="Angle" V="1.5707963267948966"/>
      <Section N="Geometry" IX="0">
        <Row T="MoveTo" IX="1"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>
        <Row T="LineTo" IX="2"><Cell N="X" V="4"/><Cell N="Y" V="0"/></Row>
        <Row T="LineTo" IX="3" Del="1"/>
        <Row T="LineTo" IX="4" Del="1"/>
      </Section>
    </Shape>
  </Shapes>
</PageContents>`;
    const zip = buildZip({
      "visio/document.xml": DOCUMENT_XML,
      "visio/pages/pages.xml": PAGES_XML,
      "visio/pages/_rels/pages.xml.rels": PAGES_RELS,
      "visio/pages/page1.xml": page,
      "visio/masters/masters.xml": mastersXml,
      "visio/masters/_rels/masters.xml.rels": mastersRels,
      "visio/masters/master1.xml": masterXml
    });
    const doc = await parseVisio(toBuf(zip), makeCtx());
    const paths = doc.pages[0].commands.filter(c => c.op === "path");
    expect(paths).toHaveLength(1);
    const path = paths[0];
    if (path.op !== "path") throw new Error("expected path");
    expect(path.stroke?.color).toBe("#000080");
    // Del 行删除母版多余折点，只保留覆盖后的两点
    expect(path.cmds).toHaveLength(2);
    const first = path.cmds[0];
    const last = path.cmds[1];
    if (first.c !== "M" || last.c !== "L") throw new Error("unexpected cmds");
    // Pin=(3,2)in，Angle=90°（Visio 顺时针）：沿局部 x 轴长 4in 向下，而不是使用冲突的 BeginX=9
    expect(first.x).toBeCloseTo(3 * 96, 2);
    expect(first.y).toBeCloseTo((11 - 2) * 96, 2);
    expect(last.x).toBeCloseTo(3 * 96, 2);
    expect(last.y).toBeCloseTo((11 - (2 - 4)) * 96, 2);
  });

  it("背景页与前景页合并输出", async () => {
    const pages = `<?xml version="1.0" encoding="UTF-8"?>
<Pages xmlns="http://schemas.microsoft.com/office/visio/2012/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <Page ID="0" NameU="Background" Background="1">
    <PageSheet><Cell N="PageWidth" V="8.5"/><Cell N="PageHeight" V="11"/></PageSheet>
    <Rel r:id="rId0"/>
  </Page>
  <Page ID="1" NameU="Front" BackPage="0">
    <PageSheet><Cell N="PageWidth" V="8.5"/><Cell N="PageHeight" V="11"/></PageSheet>
    <Rel r:id="rId1"/>
  </Page>
</Pages>`;
    const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId0" Type="http://schemas.microsoft.com/office/visio/2012/relationships/page" Target="page1.xml"/>
  <Relationship Id="rId1" Type="http://schemas.microsoft.com/office/visio/2012/relationships/page" Target="page2.xml"/>
</Relationships>`;
    const bgPage = `<?xml version="1.0" encoding="UTF-8"?>
<PageContents xmlns="http://schemas.microsoft.com/office/visio/2012/main"><Shapes>
  <Shape ID="10" Type="Shape">
    <Cell N="PinX" V="1"/><Cell N="PinY" V="1"/><Cell N="Width" V="1"/><Cell N="Height" V="1"/>
    <Cell N="FillForegnd" V="#EEEEEE"/>
    <Section N="Geometry" IX="0">
      <Row T="MoveTo" IX="1"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>
      <Row T="LineTo" IX="2"><Cell N="X" V="1"/><Cell N="Y" V="0"/></Row>
      <Row T="LineTo" IX="3"><Cell N="X" V="1"/><Cell N="Y" V="1"/></Row>
      <Row T="LineTo" IX="4"><Cell N="X" V="0"/><Cell N="Y" V="1"/></Row>
    </Section>
  </Shape>
</Shapes></PageContents>`;
    const fgPage = `<?xml version="1.0" encoding="UTF-8"?>
<PageContents xmlns="http://schemas.microsoft.com/office/visio/2012/main"><Shapes>
  <Shape ID="11" Type="Shape">
    <Cell N="PinX" V="3"/><Cell N="PinY" V="3"/><Cell N="Width" V="1"/><Cell N="Height" V="1"/>
    <Cell N="FillForegnd" V="#123456"/>
    <Section N="Geometry" IX="0">
      <Row T="MoveTo" IX="1"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>
      <Row T="LineTo" IX="2"><Cell N="X" V="1"/><Cell N="Y" V="0"/></Row>
      <Row T="LineTo" IX="3"><Cell N="X" V="1"/><Cell N="Y" V="1"/></Row>
      <Row T="LineTo" IX="4"><Cell N="X" V="0"/><Cell N="Y" V="1"/></Row>
    </Section>
  </Shape>
</Shapes></PageContents>`;
    const zip = buildZip({
      "visio/document.xml": DOCUMENT_XML,
      "visio/pages/pages.xml": pages,
      "visio/pages/_rels/pages.xml.rels": rels,
      "visio/pages/page1.xml": bgPage,
      "visio/pages/page2.xml": fgPage
    });
    const doc = await parseVisio(toBuf(zip), makeCtx());
    expect(doc.pages).toHaveLength(1);
    expect(doc.pages[0].name).toBe("Front");
    const fills = doc.pages[0].commands.filter(c => c.op === "path").map(c => (c.fill && c.fill.kind === "solid" ? c.fill.color : ""));
    expect(fills).toContain("#EEEEEE");
    expect(fills).toContain("#123456");
  });

  it("解析 <fld> 字段占位内的缓存文本并丢弃字段标签", async () => {
    const page = `<?xml version="1.0" encoding="UTF-8"?>
<PageContents xmlns="http://schemas.microsoft.com/office/visio/2012/main">
  <Shapes>
    <Shape ID="1" Type="Shape">
      <Cell N="PinX" V="2"/><Cell N="PinY" V="2"/><Cell N="Width" V="2"/><Cell N="Height" V="1"/>
      <Text><cp IX="0"/><fld IX="0">10/17</fld>\r\n</Text>
      <Section N="Character"><Row IX="0"><Cell N="Size" V="0.1667"/></Row></Section>
      <Section N="Paragraph"><Row IX="0"><Cell N="HorzAlign" V="1"/></Row></Section>
    </Shape>
    <Shape ID="2" Type="Shape">
      <Cell N="PinX" V="5"/><Cell N="PinY" V="2"/><Cell N="Width" V="2"/><Cell N="Height" V="1"/>
      <Text><cp IX="0"/><fld IX="0">2月</fld><fld IX="0">2025年</fld></Text>
    </Shape>
  </Shapes>
</PageContents>`;
    const zip = minimalVsdx({ "visio/pages/page1.xml": page });
    const doc = await parseVisio(toBuf(zip), makeCtx());
    const texts = doc.pages[0].commands.filter(c => c.op === "text");
    expect(texts).toHaveLength(2);
    if (texts[0].op === "text" && texts[1].op === "text") {
      const t0 = texts[0].paragraphs.map(p => p.runs.map(r => r.text).join("")).join("");
      const t1 = texts[1].paragraphs.map(p => p.runs.map(r => r.text).join("")).join("");
      expect(t0).toContain("10/17");
      expect(t0).not.toContain("fld");
      expect(t1).toBe("2月2025年");
    }
  });

  it("1D 组端点与 Width 一致时按端点定向，不沿用母版过期的 90° Angle", async () => {
    const mastersXml = `<?xml version="1.0" encoding="UTF-8"?>
<Masters xmlns="http://schemas.microsoft.com/office/visio/2012/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <Master ID="6" NameU="Block timeline"><Rel r:id="rId1"/></Master>
</Masters>`;
    const mastersRels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.microsoft.com/office/visio/2012/relationships/master" Target="master1.xml"/>
</Relationships>`;
    const masterXml = `<?xml version="1.0" encoding="UTF-8"?>
<MasterContents xmlns="http://schemas.microsoft.com/office/visio/2012/main">
  <Shapes>
    <Shape ID="1" Type="Group">
      <Cell N="PinX" V="1"/><Cell N="PinY" V="1"/>
      <Cell N="Width" V="1"/><Cell N="Height" V="0.2"/>
      <Cell N="Angle" V="1.5707963267948966"/>
      <Cell N="BeginX" V="0"/><Cell N="BeginY" V="1"/><Cell N="EndX" V="1"/><Cell N="EndY" V="1"/>
      <Cell N="FillForegnd" V="#00B0F0"/><Cell N="FillPattern" V="1"/>
      <Section N="Geometry" IX="0">
        <Row T="MoveTo" IX="1"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>
        <Row T="LineTo" IX="2"><Cell N="X" V="1"/><Cell N="Y" V="0"/></Row>
        <Row T="LineTo" IX="3"><Cell N="X" V="1"/><Cell N="Y" V="0.2"/></Row>
        <Row T="LineTo" IX="4"><Cell N="X" V="0"/><Cell N="Y" V="0.2"/></Row>
        <Row T="LineTo" IX="5"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>
      </Section>
    </Shape>
  </Shapes>
</MasterContents>`;
    const page = `<?xml version="1.0" encoding="UTF-8"?>
<PageContents xmlns="http://schemas.microsoft.com/office/visio/2012/main">
  <Shapes>
    <Shape ID="9" Type="Group" Master="6">
      <Cell N="PinX" V="5"/><Cell N="PinY" V="5"/>
      <Cell N="Width" V="4"/><Cell N="Height" V="0.2"/>
      <Cell N="LocPinX" V="2"/><Cell N="LocPinY" V="0.1"/>
      <Cell N="BeginX" V="3"/><Cell N="BeginY" V="5"/>
      <Cell N="EndX" V="7"/><Cell N="EndY" V="5"/>
      <Section N="Geometry" IX="0">
        <Row T="MoveTo" IX="1"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>
        <Row T="LineTo" IX="2"><Cell N="X" V="4"/><Cell N="Y" V="0"/></Row>
        <Row T="LineTo" IX="3"><Cell N="X" V="4"/><Cell N="Y" V="0.2"/></Row>
        <Row T="LineTo" IX="4"><Cell N="X" V="0"/><Cell N="Y" V="0.2"/></Row>
        <Row T="LineTo" IX="5"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>
      </Section>
    </Shape>
  </Shapes>
</PageContents>`;
    const zip = buildZip({
      "visio/document.xml": DOCUMENT_XML,
      "visio/pages/pages.xml": PAGES_XML,
      "visio/pages/_rels/pages.xml.rels": PAGES_RELS,
      "visio/pages/page1.xml": page,
      "visio/masters/masters.xml": mastersXml,
      "visio/masters/_rels/masters.xml.rels": mastersRels,
      "visio/masters/master1.xml": masterXml
    });
    const doc = await parseVisio(toBuf(zip), makeCtx());
    const path = doc.pages[0].commands.find(c => c.op === "path");
    expect(path).toBeTruthy();
    if (path && path.op === "path") {
      // 端点水平 (3,5)→(7,5)，Width=4 与端点距离一致，应保持水平而不是按母版 Angle=90° 竖直
      const xs = path.cmds.map(c => (c.c === "M" || c.c === "L" ? c.x : NaN));
      const ys = path.cmds.map(c => (c.c === "M" || c.c === "L" ? c.y : NaN));
      expect(Math.min(...xs)).toBeCloseTo(3 * 96, 2);
      expect(Math.max(...xs)).toBeCloseTo(7 * 96, 2);
      expect(Math.min(...ys)).toBeCloseTo((11 - 5.1) * 96, 2);
      expect(Math.max(...ys)).toBeCloseTo((11 - 4.9) * 96, 2);
    }
  });

  it("时间轴 Field 日期求值、跨形状引用与 Scratch 1-based 访问", async () => {
    const page = `<?xml version="1.0" encoding="UTF-8"?>
<PageContents xmlns="http://schemas.microsoft.com/office/visio/2012/main">
  <Shapes>
    <Shape ID="219" Type="Shape">
      <Cell N="PinX" V="5"/><Cell N="PinY" V="8"/><Cell N="Width" V="10"/><Cell N="Height" V="1"/>
      <Section N="User">
        <Row N="visBeginDate"><Cell N="Value" V="45658"/></Row>
        <Row N="visEndDate"><Cell N="Value" V="46022.99998842592"/></Row>
        <Row N="visBEMask"><Cell N="Value" V="{{yyyy年M月}}"/></Row>
      </Section>
      <Section N="Scratch">
        <Row IX="0"><Cell N="X" V="3"/><Cell N="Y" V="0"/></Row>
      </Section>
    </Shape>
    <Shape ID="289" Type="Shape">
      <Cell N="PinX" F="Sheet.219!Scratch.X1*2"/>
      <Cell N="PinY" V="5"/><Cell N="Width" V="1"/><Cell N="Height" V="1"/>
      <Cell N="FillForegnd" V="#00FF00"/>
      <Section N="Geometry" IX="0">
        <Row T="MoveTo" IX="1"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>
        <Row T="LineTo" IX="2"><Cell N="X" V="1"/><Cell N="Y" V="0"/></Row>
        <Row T="LineTo" IX="3"><Cell N="X" V="1"/><Cell N="Y" V="1"/></Row>
        <Row T="LineTo" IX="4"><Cell N="X" V="0"/><Cell N="Y" V="1"/></Row>
        <Row T="LineTo" IX="5"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>
      </Section>
    </Shape>
    <Shape ID="290" Type="Shape">
      <Cell N="PinX" F="Scratch.X1+1"/>
      <Cell N="PinY" V="5"/><Cell N="Width" V="1"/><Cell N="Height" V="1"/>
      <Cell N="FillForegnd" V="#00FF00"/>
      <Section N="Scratch">
        <Row IX="0"><Cell N="X" V="9"/><Cell N="Y" V="0"/></Row>
      </Section>
      <Section N="Geometry" IX="0">
        <Row T="MoveTo" IX="1"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>
        <Row T="LineTo" IX="2"><Cell N="X" V="1"/><Cell N="Y" V="0"/></Row>
        <Row T="LineTo" IX="3"><Cell N="X" V="1"/><Cell N="Y" V="1"/></Row>
        <Row T="LineTo" IX="4"><Cell N="X" V="0"/><Cell N="Y" V="1"/></Row>
        <Row T="LineTo" IX="5"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>
      </Section>
    </Shape>
    <Shape ID="30" Type="Shape">
      <Cell N="PinX" V="2"/><Cell N="PinY" V="2"/><Cell N="Width" V="2"/><Cell N="Height" V="0.5"/>
      <Text><cp IX="0"/><fld IX="0">2/10</fld></Text>
      <Section N="Field">
        <Row IX="0"><Cell N="Value" F="Sheet.219!User.visBeginDate"/><Cell N="Format" F="Sheet.219!User.visBEMask"/></Row>
      </Section>
      <Section N="Character"><Row IX="0"><Cell N="Size" V="0.1667"/></Row></Section>
      <Section N="Paragraph"><Row IX="0"><Cell N="SpLine" V="-1.5"/></Row></Section>
    </Shape>
    <Shape ID="31" Type="Shape">
      <Cell N="PinX" V="6"/><Cell N="PinY" V="2"/><Cell N="Width" V="2"/><Cell N="Height" V="0.5"/>
      <Text><cp IX="0"/><fld IX="0">8/11</fld></Text>
      <Section N="Field">
        <Row IX="0"><Cell N="Value" F="Sheet.219!User.visEndDate"/><Cell N="Format" F="Sheet.219!User.visBEMask"/></Row>
      </Section>
      <Section N="Character"><Row IX="0"><Cell N="Size" V="0.1667"/></Row></Section>
    </Shape>
  </Shapes>
</PageContents>`;
    const doc = await parseVisio(toBuf(minimalVsdx({ "visio/pages/page1.xml": page })), makeCtx());

    const paths = doc.pages[0].commands.filter(c => c.op === "path");
    expect(paths).toHaveLength(2);
    const bboxes = paths.map(p => {
      if (p.op !== "path") throw new Error("expected path");
      const xs = p.cmds.map(c => (c.c === "M" || c.c === "L" ? c.x : NaN));
      const ys = p.cmds.map(c => (c.c === "M" || c.c === "L" ? c.y : NaN));
      return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
    });
    // Sheet.219!Scratch.X1 = Scratch 行 IX=0 的 X = 3 → PinX = 6
    expect(bboxes[0].minX).toBeCloseTo(5.5 * 96, 2);
    expect(bboxes[0].maxX).toBeCloseTo(6.5 * 96, 2);
    expect(bboxes[0].minY).toBeCloseTo((11 - 5.5) * 96, 2);
    expect(bboxes[0].maxY).toBeCloseTo((11 - 4.5) * 96, 2);
    // 本地 Scratch.X1 = 9 → PinX = 10
    expect(bboxes[1].minX).toBeCloseTo(9.5 * 96, 2);
    expect(bboxes[1].maxX).toBeCloseTo(10.5 * 96, 2);

    const texts = doc.pages[0].commands.filter(c => c.op === "text");
    expect(texts).toHaveLength(2);
    if (texts[0].op === "text" && texts[1].op === "text") {
      expect(texts[0].paragraphs[0].runs.map(r => r.text).join("")).toBe("2025年1月");
      expect(texts[1].paragraphs[0].runs.map(r => r.text).join("")).toBe("2025年12月");
      // SpLine 为负数时直接是行距倍数；未配置 Paragraph 时默认 120%
      expect(texts[0].paragraphs[0].lineHeight).toBeCloseTo(1.5, 5);
      expect(texts[1].paragraphs[0].lineHeight).toBeCloseTo(1.2, 5);
    }
  });
});
