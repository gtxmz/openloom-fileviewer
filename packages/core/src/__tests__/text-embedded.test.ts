// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  OpenLoomFileViewer,
  type EmbeddedPreviewHandle,
  type OpenLoomFileViewerPlugin
} from "../index";

interface PreviewCapture {
  handle: EmbeddedPreviewHandle;
  container: HTMLElement;
}

function openContainerWithEmbedded(
  embedded: { data: Uint8Array; name: string; ext?: string }
): {
  viewer: OpenLoomFileViewer;
  container: HTMLElement;
  capture: () => PreviewCapture | null;
} {
  const container = document.createElement("div");
  document.body.appendChild(container);
  let captured: PreviewCapture | null = null;
  const plugin: OpenLoomFileViewerPlugin<{ format: string }> = {
    name: "container-demo",
    formats: ["ctr"],
    parse() {
      return { format: "ctr" };
    },
    createRenderer(_doc, host) {
      return {
        render() {
          const embeddedContainer = document.createElement("div");
          embeddedContainer.style.width = "400px";
          embeddedContainer.style.height = "300px";
          host.container.appendChild(embeddedContainer);
          const handle = host.embedded!.preview({
            container: embeddedContainer,
            data: embedded.data,
            name: embedded.name,
            ext: embedded.ext
          });
          captured = { handle, container: embeddedContainer };
        }
      };
    }
  };
  const viewer = new OpenLoomFileViewer({ container, plugins: [plugin], useWorker: false });
  return { viewer, container, capture: () => captured };
}

function textBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

describe("内嵌预览文本回退", () => {
  it("未匹配插件但内容为文本时自动按文本插件渲染（INI 高亮）", async () => {
    const { viewer, container, capture } = openContainerWithEmbedded({
      data: textBytes("[server]\nport=8080\n"),
      name: "inner.ini"
    });
    const outer = textBytes("CTR");
    await viewer.open(outer.buffer.slice(outer.byteOffset, outer.byteOffset + outer.byteLength) as ArrayBuffer, {
      name: "outer.ctr",
      ext: "ctr"
    });
    const cap = capture();
    expect(cap).not.toBeNull();
    await cap!.handle.result;
    const textRoot = cap!.container.querySelector(".openloom-fileviewer-text");
    expect(textRoot).not.toBeNull();
    expect(cap!.container.querySelector(".openloom-fileviewer-text-bar")?.textContent).toContain("INI / 配置");
    expect(cap!.container.querySelector(".tok-section")?.textContent).toBe("[server]");
    expect(cap!.container.querySelectorAll(".openloom-fileviewer-text-line").length).toBe(2);
    viewer.destroy();
    expect(container.querySelector(".openloom-fileviewer-embedded")).toBeNull();
  });

  it("未知后缀的文本文件按内容嗅探识别并渲染", async () => {
    const { viewer, capture } = openContainerWithEmbedded({
      data: textBytes("hello unknown ext\n"),
      name: "inner.dat"
    });
    const outer = textBytes("CTR");
    await viewer.open(outer.buffer.slice(outer.byteOffset, outer.byteOffset + outer.byteLength) as ArrayBuffer, {
      name: "outer.ctr",
      ext: "ctr"
    });
    const cap = capture();
    await cap!.handle.result;
    expect(cap!.container.querySelector(".openloom-fileviewer-text-code")?.textContent).toBe("hello unknown ext");
    viewer.destroy();
  });

  it("内嵌 JSON 会被美化并高亮", async () => {
    const { viewer, capture } = openContainerWithEmbedded({
      data: textBytes('{"name":"demo","ok":true}'),
      name: "inner.json"
    });
    const outer = textBytes("CTR");
    await viewer.open(outer.buffer.slice(outer.byteOffset, outer.byteOffset + outer.byteLength) as ArrayBuffer, {
      name: "outer.ctr",
      ext: "ctr"
    });
    const cap = capture();
    await cap!.handle.result;
    expect(cap!.container.querySelector(".openloom-fileviewer-text-bar")?.textContent).toContain("已美化");
    expect(cap!.container.querySelectorAll(".openloom-fileviewer-text-line").length).toBe(4);
    expect(cap!.container.querySelector(".tok-key")?.textContent).toBe('"name"');
    viewer.destroy();
  });

  it("内嵌二进制内容仍抛 UNSUPPORTED_FORMAT", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
    const { viewer, capture } = openContainerWithEmbedded({
      data: png,
      name: "inner.bin"
    });
    const outer = textBytes("CTR");
    await viewer.open(outer.buffer.slice(outer.byteOffset, outer.byteOffset + outer.byteLength) as ArrayBuffer, {
      name: "outer.ctr",
      ext: "ctr"
    });
    const cap = capture();
    await expect(cap!.handle.result).rejects.toMatchObject({ code: "UNSUPPORTED_FORMAT" });
    viewer.destroy();
  });
});
