import { describe, expect, it } from "vitest";
import { deflateSync as deflateRawSync, strToU8 } from "fflate";
import { deflateSync as zlibDeflateSync } from "node:zlib";
import { OpenLoomFileViewerError, ZipArchive, resolveLimits, type ParseContext } from "@open-loom.com/fileviewer-core";
import { buildZip } from "../../../../test-utils/zip-builder";
import { PLUGIN_FORMATS, detectDiagram, parseDiagram } from "../parse";
import type { DiagramDoc, DiagramItem, LineItem, RectItem, TextItem } from "../model";

function toBuf(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function makeCtx(format?: string, warnings: string[] = [], aborted = false): ParseContext {
  return {
    format,
    limits: resolveLimits(),
    warn: code => {
      warnings.push(code);
    },
    progress: () => {},
    isAborted: () => aborted,
    throwIfAborted: () => {
      if (aborted) throw new OpenLoomFileViewerError("ABORTED", "已取消");
    }
  };
}

function parseBuf(buf: ArrayBuffer, format?: string, warnings: string[] = []): DiagramDoc {
  return parseDiagram(buf, makeCtx(format, warnings));
}

function expectCorrupt(fn: () => unknown): void {
  let caught: unknown = null;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(OpenLoomFileViewerError);
  expect((caught as OpenLoomFileViewerError).code).toBe("CORRUPT");
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64.charAt(b0 >> 2);
    out += B64.charAt(((b0 & 3) << 4) | (b1 >> 4));
    out += i + 1 < bytes.length ? B64.charAt(((b1 & 15) << 2) | (b2 >> 6)) : "=";
    out += i + 2 < bytes.length ? B64.charAt(b2 & 63) : "=";
  }
  return out;
}

function rectsOf(doc: DiagramDoc, pageIdx = 0): RectItem[] {
  return doc.pages[pageIdx].items.filter((it): it is RectItem => it.kind === "rect");
}

function linesOf(doc: DiagramDoc, pageIdx = 0): LineItem[] {
  return doc.pages[pageIdx].items.filter((it): it is LineItem => it.kind === "line");
}

function rectByText(items: DiagramItem[], text: string): RectItem {
  const found = items.find((it): it is RectItem => it.kind === "rect" && it.text === text);
  if (!found) throw new Error("未找到矩形：" + text);
  return found;
}

describe("diagram detect", () => {
  it("导出格式列表", () => {
    expect(PLUGIN_FORMATS).toEqual(["drawio", "dio", "xmind", "excalidraw", "bpmn"]);
  });

  it("按文本特征识别 drawio 与 excalidraw（90）", () => {
    expect(detectDiagram(toBuf(strToU8('<mxfile host="app"><diagram/></mxfile>')))).toBe(90);
    expect(detectDiagram(toBuf(strToU8('<mxGraphModel><root/></mxGraphModel>')))).toBe(90);
    expect(detectDiagram(toBuf(strToU8('<?xml version="1.0"?>\n<mxfile></mxfile>')))).toBe(90);
    expect(detectDiagram(toBuf(strToU8('{"type":"excalidraw","elements":[]}')))).toBe(90);
  });

  it("按文本特征识别 BPMN（90）", () => {
    const bpmn =
      '<?xml version="1.0"?><definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL" id="d"></definitions>';
    expect(detectDiagram(toBuf(strToU8(bpmn)))).toBe(90);
    expect(detectDiagram(toBuf(strToU8('<definitions id="d"></definitions>')))).toBe(0);
  });

  it("按 ZIP 内容识别 XMind（100），并兼容 content.xml", () => {
    const zipJson = buildZip({ "content.json": "[]" });
    const zipXml = buildZip({ "content.xml": "<xmap-content/>" });
    const zipOther = buildZip({ "a.txt": "hello" });
    expect(detectDiagram(toBuf(zipJson))).toBe(100);
    expect(detectDiagram(toBuf(zipXml))).toBe(100);
    expect(detectDiagram(toBuf(zipOther))).toBe(0);
    expect(detectDiagram(toBuf(zipOther), { ext: "xmind" })).toBe(1);
  });

  it("扩展名兜底（1），否则返回 0", () => {
    const junk = toBuf(new Uint8Array([1, 2, 3, 4]));
    expect(detectDiagram(junk, { ext: "drawio" })).toBe(1);
    expect(detectDiagram(junk, { ext: "dio" })).toBe(1);
    expect(detectDiagram(junk, { ext: "xmind" })).toBe(1);
    expect(detectDiagram(junk, { ext: "excalidraw" })).toBe(1);
    expect(detectDiagram(junk, { ext: "bpmn" })).toBe(1);
    expect(detectDiagram(junk, { ext: "txt" })).toBe(0);
    expect(detectDiagram(junk)).toBe(0);
    expect(detectDiagram(toBuf(new Uint8Array(0)), { ext: "drawio" })).toBe(0);
  });
});

describe("drawio 解析", () => {
  const PLAIN_XML = `<mxGraphModel>
  <root>
    <mxCell id="0"/>
    <mxCell id="1" parent="0"/>
    <mxCell id="a" value="开始 &lt;b&gt;节点&lt;/b&gt;" style="rounded=0;fillColor=#dae8fc;strokeColor=#6c8ebf;" vertex="1" parent="1">
      <mxGeometry x="10" y="20" width="120" height="60" as="geometry"/>
    </mxCell>
    <mxCell id="b" value="Target&#10;Line2" style="fillColor=#FF0000;strokeColor=none;" vertex="1" parent="1">
      <mxGeometry x="300" y="140" width="100" height="40" as="geometry"/>
    </mxCell>
    <mxCell id="e1" value="" style="endArrow=classic;strokeColor=#b85450;" edge="1" parent="1" source="a" target="b">
      <mxGeometry relative="1" as="geometry"/>
    </mxCell>
    <mxCell id="e2" value="" style="endArrow=none;" edge="1" parent="1" source="a">
      <mxGeometry relative="1" as="geometry"/>
    </mxCell>
  </root>
</mxGraphModel>`;

  it("解析明文 mxGraphModel：顶点文本、颜色、边与缺失端点告警", () => {
    const warnings: string[] = [];
    const doc = parseBuf(toBuf(strToU8(PLAIN_XML)), undefined, warnings);
    expect(doc.format).toBe("drawio");
    expect(doc.kind).toBe("figure");
    expect(doc.pages).toHaveLength(1);
    expect(doc.pages[0].name).toBe("第 1 页");

    const rects = rectsOf(doc);
    expect(rects).toHaveLength(2);
    expect(rects[0]).toMatchObject({
      kind: "rect",
      x: 10,
      y: 20,
      w: 120,
      h: 60,
      text: "开始 节点",
      fill: "#dae8fc",
      stroke: "#6c8ebf"
    });
    expect(rects[1]).toMatchObject({
      x: 300,
      y: 140,
      w: 100,
      h: 40,
      text: "Target\nLine2",
      fill: "#ff0000"
    });
    expect(rects[1].stroke).toBeUndefined();

    const lines = linesOf(doc);
    expect(lines).toHaveLength(1);
    expect(lines[0].points).toEqual([70, 50, 350, 160]);
    expect(lines[0].arrow).toBe(true);
    expect(lines[0].color).toBe("#b85450");

    expect(warnings.filter(w => w === "diagram.edge")).toHaveLength(1);
  });

  it("解析 mxfile 多页：明文模型、raw deflate+URI 压缩、zlib 压缩", () => {
    const page1Model = `<mxGraphModel><root><mxCell id="v" value="明文节点" vertex="1" parent="0"><mxGeometry x="0" y="0" width="90" height="50" as="geometry"/></mxCell></root></mxGraphModel>`;
    const page2Model = `<mxGraphModel><root><mxCell id="v" value="压缩节点" vertex="1" parent="0"><mxGeometry x="5" y="6" width="90" height="50" as="geometry"/></mxCell></root></mxGraphModel>`;
    const page3Model = `<mxGraphModel><root><mxCell id="v" value="原始节点" vertex="1" parent="0"><mxGeometry x="8" y="9" width="70" height="30" as="geometry"/></mxCell></root></mxGraphModel>`;
    const page2Payload = bytesToBase64(deflateRawSync(strToU8(encodeURIComponent(page2Model))));
    const page3Payload = bytesToBase64(new Uint8Array(zlibDeflateSync(Buffer.from(strToU8(page3Model)))));

    const xml = `<mxfile host="app"><diagram name="第一页">${page1Model}</diagram><diagram name="压缩页">${page2Payload}</diagram><diagram>${page3Payload}</diagram></mxfile>`;
    const doc = parseBuf(toBuf(strToU8(xml)));
    expect(doc.format).toBe("drawio");
    expect(doc.pages.map(p => p.name)).toEqual(["第一页", "压缩页", "第 3 页"]);
    expect(rectsOf(doc, 0)[0]).toMatchObject({ text: "明文节点", x: 0, y: 0 });
    expect(rectsOf(doc, 1)[0]).toMatchObject({ text: "压缩节点", x: 5, y: 6, w: 90, h: 50 });
    expect(rectsOf(doc, 2)[0]).toMatchObject({ text: "原始节点", x: 8, y: 9, w: 70, h: 30 });
  });

  it("所有节点坐标缺失时按 160×60 网格布局并告警", () => {
    const xml = `<mxGraphModel><root>
      <mxCell id="v1" value="一" vertex="1" parent="0"><mxGeometry as="geometry"/></mxCell>
      <mxCell id="v2" value="二" vertex="1" parent="0"><mxGeometry as="geometry"/></mxCell>
      <mxCell id="v3" value="三" vertex="1" parent="0"><mxGeometry as="geometry"/></mxCell>
    </root></mxGraphModel>`;
    const warnings: string[] = [];
    const doc = parseBuf(toBuf(strToU8(xml)), undefined, warnings);
    const rects = rectsOf(doc);
    expect(rects).toHaveLength(3);
    expect(rects[0]).toMatchObject({ x: 0, y: 0, w: 140, h: 40 });
    expect(rects[1]).toMatchObject({ x: 160, y: 0, w: 140, h: 40 });
    expect(rects[2]).toMatchObject({ x: 0, y: 60, w: 140, h: 40 });
    expect(warnings.filter(w => w === "diagram.layout")).toHaveLength(1);
  });

  it("单页超过 2000 个元素时截断并告警", () => {
    const cells: string[] = [];
    for (let i = 0; i < 2005; i++) {
      cells.push(
        `<mxCell id="v${i}" value="节点${i}" vertex="1" parent="0"><mxGeometry x="${i * 10}" y="0" width="80" height="40" as="geometry"/></mxCell>`
      );
    }
    const xml = `<mxGraphModel><root>${cells.join("")}</root></mxGraphModel>`;
    const warnings: string[] = [];
    const doc = parseBuf(toBuf(strToU8(xml)), undefined, warnings);
    expect(doc.pages[0].items).toHaveLength(2000);
    expect(warnings.filter(w => w === "diagram.limit")).toHaveLength(1);
  });

  it("损坏的 drawio 内容抛出 CORRUPT", () => {
    expectCorrupt(() => parseBuf(toBuf(strToU8("<mxfile><diagram"))));
    expectCorrupt(() => parseBuf(toBuf(strToU8("<mxfile></mxfile>"))));
    expectCorrupt(() => parseBuf(toBuf(strToU8("<mxfile><diagram>!!!not-base64!!!</diagram></mxfile>"))));
    const garbage = bytesToBase64(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff, 0xff]));
    expectCorrupt(() => parseBuf(toBuf(strToU8(`<mxfile><diagram>${garbage}</diagram></mxfile>`))));
  });
});

describe("xmind 解析", () => {
  const CONTENT_JSON = JSON.stringify([
    {
      title: "工作表 1",
      rootTopic: {
        title: "中心",
        children: {
          attached: [
            { title: "A" },
            {
              title: "B",
              children: { attached: [{ title: "B1" }] }
            }
          ]
        }
      }
    },
    {
      rootTopic: { title: "Solo" }
    }
  ]);

  it("稀疏模式按 hint.entries 判定，parse 接受 ctx.zip", () => {
    expect(detectDiagram(new ArrayBuffer(0), { container: "zip", entries: ["content.json"] })).toBe(100);
    expect(detectDiagram(new ArrayBuffer(0), { container: "zip", entries: ["content.xml"] })).toBe(100);
    expect(detectDiagram(new ArrayBuffer(0), { container: "zip", entries: ["a.txt"] })).toBe(0);
    const buf = toBuf(buildZip({ "content.json": CONTENT_JSON }));
    const direct = parseBuf(buf);
    const sparse = parseDiagram(new ArrayBuffer(0), { ...makeCtx("xmind"), zip: new ZipArchive(buf) });
    expect(sparse.pages).toHaveLength(direct.pages.length);
    expect(sparse.pages[0].items).toEqual(direct.pages[0].items);
  });

  it("解析 content.json 树并生成横向布局的 rect 与 line", () => {    const zip = buildZip({ "content.json": CONTENT_JSON });
    expect(detectDiagram(toBuf(zip))).toBe(100);
    const doc = parseBuf(toBuf(zip));
    expect(doc.format).toBe("xmind");
    expect(doc.kind).toBe("mindmap");
    expect(doc.pages).toHaveLength(2);
    expect(doc.pages[0].name).toBe("工作表 1");
    expect(doc.pages[1].name).toBe("第 2 页");

    const page = doc.pages[0];
    expect(page.items).toHaveLength(7);
    const rootRect = rectByText(page.items, "中心");
    const aRect = rectByText(page.items, "A");
    const bRect = rectByText(page.items, "B");
    const b1Rect = rectByText(page.items, "B1");
    expect(rootRect).toMatchObject({ x: 0, y: 30, w: 180, h: 40 });
    expect(rootRect.fill).toBeUndefined();
    expect(rootRect.stroke).toBeUndefined();
    expect(aRect).toMatchObject({ x: 220, y: 0, w: 180, h: 40 });
    expect(bRect).toMatchObject({ x: 220, y: 60, w: 180, h: 40 });
    expect(b1Rect).toMatchObject({ x: 440, y: 60, w: 180, h: 40 });

    const lines = linesOf(doc);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatchObject({ points: [180, 50, 220, 20], arrow: false });
    expect(lines[1]).toMatchObject({ points: [180, 50, 220, 80], arrow: false });
    expect(lines[2]).toMatchObject({ points: [400, 80, 440, 80], arrow: false });

    expect(rectsOf(doc, 1)).toHaveLength(1);
    expect(rectsOf(doc, 1)[0]).toMatchObject({ text: "Solo", x: 0, y: 0 });
  });

  it("兼容 content.xml（XMind 8）并忽略非 attached 分支", () => {
    const xml = `<xmap-content>
      <sheet id="s1" title="XML 页">
        <topic id="r" title="根">
          <children>
            <topics type="attached">
              <topic id="c1" title="子一"/>
              <topic id="c2"><title>子二</title></topic>
            </topics>
            <topics type="detached">
              <topic id="d1" title="游离"/>
            </topics>
          </children>
        </topic>
      </sheet>
    </xmap-content>`;
    const zip = buildZip({ "content.xml": xml });
    expect(detectDiagram(toBuf(zip))).toBe(100);
    const doc = parseBuf(toBuf(zip));
    expect(doc.format).toBe("xmind");
    expect(doc.kind).toBe("mindmap");
    expect(doc.pages[0].name).toBe("XML 页");
    expect(doc.pages[0].items).toHaveLength(5);
    expect(rectByText(doc.pages[0].items, "子一")).toMatchObject({ x: 220, y: 0 });
    expect(rectByText(doc.pages[0].items, "子二")).toMatchObject({ x: 220, y: 60 });
    expect(doc.pages[0].items.some(it => it.kind === "rect" && it.text === "游离")).toBe(false);
  });

  it("损坏的 XMind 抛出 CORRUPT", () => {
    expectCorrupt(() => parseBuf(toBuf(buildZip({ "content.json": "{bad json" }))));
    expectCorrupt(() => parseBuf(toBuf(buildZip({ "content.json": "{}" }))));
    expectCorrupt(() => parseBuf(toBuf(buildZip({ "content.xml": "<xmap-content></xmap-content>" }))));
    expectCorrupt(() => parseBuf(toBuf(buildZip({ "a.txt": "x" })), "xmind"));
    expectCorrupt(() => parseBuf(toBuf(strToU8("not a zip")), "xmind"));
  });
});

describe("excalidraw 解析", () => {
  const EXCALIDRAW = JSON.stringify({
    type: "excalidraw",
    version: 2,
    elements: [
      {
        type: "rectangle",
        id: "r1",
        x: 10,
        y: 20,
        width: 100,
        height: 60,
        backgroundColor: "#ffc9c9",
        strokeColor: "#1e1e1e"
      },
      {
        type: "ellipse",
        id: "e1",
        x: 200,
        y: 20,
        width: 80,
        height: 80,
        backgroundColor: "transparent",
        strokeColor: "#1971c2"
      },
      {
        type: "text",
        id: "t1",
        x: 30,
        y: 200,
        text: "Hello\nWorld",
        fontSize: 20,
        strokeColor: "#e03131"
      },
      {
        type: "arrow",
        id: "a1",
        x: 100,
        y: 100,
        points: [
          [0, 0],
          [50, 40]
        ],
        strokeColor: "#2f9e44"
      },
      {
        type: "line",
        id: "l1",
        x: 300,
        y: 100,
        points: [
          [0, 0],
          [20, 0],
          [40, 30]
        ],
        strokeColor: "#000"
      },
      { type: "freedraw", id: "f1", x: 0, y: 0, points: [[0, 0], [1, 1]] },
      { type: "rectangle", id: "r2", x: 5, y: 5, width: 10, height: 10, isDeleted: true },
      { type: "rectangle", id: "r3", x: 6, y: 6, width: 10, height: 10, deleted: true }
    ]
  });

  it("转换 rectangle/ellipse/text/arrow/line，跳过删除与其他元素", () => {
    const warnings: string[] = [];
    expect(detectDiagram(toBuf(strToU8(EXCALIDRAW)))).toBe(90);
    const doc = parseBuf(toBuf(strToU8(EXCALIDRAW)), undefined, warnings);
    expect(doc.format).toBe("excalidraw");
    expect(doc.kind).toBe("figure");
    expect(doc.pages).toHaveLength(1);
    expect(doc.pages[0].name).toBe("第 1 页");
    const items = doc.pages[0].items;
    expect(items).toHaveLength(5);

    expect(items[0]).toMatchObject({
      kind: "rect",
      x: 10,
      y: 20,
      w: 100,
      h: 60,
      fill: "#ffc9c9",
      stroke: "#1e1e1e"
    });
    expect(items[1]).toMatchObject({ kind: "rect", x: 200, y: 20, w: 80, h: 80, stroke: "#1971c2" });
    expect((items[1] as RectItem).fill).toBeUndefined();

    const text = items[2] as TextItem;
    expect(text).toMatchObject({
      kind: "text",
      x: 30,
      y: 200,
      text: "Hello\nWorld",
      size: 20,
      color: "#e03131",
      w: 60,
      h: 56
    });

    expect(items[3]).toMatchObject({
      kind: "line",
      points: [100, 100, 150, 140],
      arrow: true,
      color: "#2f9e44"
    });
    expect(items[4]).toMatchObject({
      kind: "line",
      points: [300, 100, 320, 100, 340, 130],
      arrow: false,
      color: "#000000"
    });

    expect(warnings.filter(w => w === "diagram.ellipse")).toHaveLength(1);
  });

  it("单页超过 2000 个元素时截断并告警", () => {
    const elements: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 2005; i++) {
      elements.push({ type: "rectangle", id: "r" + i, x: i, y: 0, width: 10, height: 10 });
    }
    const warnings: string[] = [];
    const doc = parseBuf(toBuf(strToU8(JSON.stringify({ type: "excalidraw", elements }))), undefined, warnings);
    expect(doc.pages[0].items).toHaveLength(2000);
    expect(warnings.filter(w => w === "diagram.limit")).toHaveLength(1);
  });

  it("损坏的 Excalidraw 抛出 CORRUPT", () => {
    expectCorrupt(() => parseBuf(toBuf(strToU8("{not json")), "excalidraw"));
    expectCorrupt(() => parseBuf(toBuf(strToU8('{"type":"other","elements":[]}')), "excalidraw"));
    expectCorrupt(() => parseBuf(toBuf(strToU8('{"type":"excalidraw"}')), "excalidraw"));
    expectCorrupt(() => parseBuf(toBuf(strToU8("[]")), "excalidraw"));
    expectCorrupt(() => parseBuf(toBuf(new Uint8Array(0)), "excalidraw"));
  });

  it("无法识别的输入与空输入抛出 CORRUPT，取消时抛出 ABORTED", () => {
    expectCorrupt(() => parseBuf(toBuf(new Uint8Array(0))));
    expectCorrupt(() => parseBuf(toBuf(strToU8("random text"))));
    expectCorrupt(() => parseBuf(toBuf(buildZip({ "a.txt": "x" }))));
    let caught: unknown = null;
    try {
      parseDiagram(toBuf(strToU8(EXCALIDRAW)), makeCtx(undefined, [], true));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(OpenLoomFileViewerError);
    expect((caught as OpenLoomFileViewerError).code).toBe("ABORTED");
  });
});
