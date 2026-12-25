// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { EmbeddedPreviewHandle, OpenLoomFileViewerPlugin, RenderHost } from "@open-loom.com/fileviewer-core";
import { buildCfb } from "../../../../test-utils/cfb-writer";
import { buildZip } from "../../../../test-utils/zip-builder";
import {
  BUILTIN_FORMATS,
  OPEN_LOOM_FILEVIEWER_TAG,
  OpenLoomFileViewerElement,
  defineOpenLoomFileViewer,
  probeContainerFormats
} from "../index";

interface FakeDoc {
  format: string;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function fakePlugin(
  name: string,
  format: string,
  opts: { log?: string[]; failParse?: boolean; warnCode?: string; hosts?: RenderHost[] } = {}
): OpenLoomFileViewerPlugin<FakeDoc> {
  const log = opts.log;
  return {
    name,
    formats: [format],
    detect: () => 100,
    parse: async (_buf, ctx) => {
      log?.push(`parse:${name}`);
      if (opts.warnCode) ctx.warn(opts.warnCode, "测试降级提示");
      if (opts.failParse) throw new Error("坏文档");
      return { format };
    },
    createRenderer: (doc, host) => {
      log?.push(`render:${name}`);
      opts.hosts?.push(host);
      return {
        render() {
          const p = document.createElement("p");
          p.className = "fake-render";
          p.textContent = `rendered:${doc.format}`;
          host.container.appendChild(p);
        }
      };
    }
  };
}

function mount(tag = OPEN_LOOM_FILEVIEWER_TAG): OpenLoomFileViewerElement {
  const el = document.createElement(tag) as OpenLoomFileViewerElement;
  document.body.appendChild(el);
  return el;
}

describe("openloom-fileviewer 元素", () => {
  it("导入即注册默认标签，define 幂等", () => {
    expect(OPEN_LOOM_FILEVIEWER_TAG).toBe("openloom-fileviewer");
    expect(customElements.get("openloom-fileviewer")).toBe(OpenLoomFileViewerElement);
    expect(defineOpenLoomFileViewer()).toBe(OpenLoomFileViewerElement);
  });

  it("按扩展名懒加载：只加载命中的插件包并缓存", async () => {
    const el = mount();
    const log: string[] = [];
    const loaded: string[] = [];
    const events: string[] = [];
    el.plugins = [
      {
        formats: ["docx"],
        load: async () => {
          loaded.push("word");
          return fakePlugin("fake-word", "docx", { log });
        }
      },
      {
        formats: ["xlsx"],
        load: async () => {
          loaded.push("sheet");
          return fakePlugin("fake-sheet", "xlsx", { log });
        }
      }
    ];
    el.addEventListener("openloom-fileviewer-rendered", () => events.push("rendered"));
    el.addEventListener("openloom-fileviewer-progress", () => events.push("progress"));
    const result = await el.open(new ArrayBuffer(16), { name: "a.docx" });
    expect(result.plugin).toBe("fake-word");
    expect(loaded).toEqual(["word"]);
    expect(events).toContain("rendered");
    expect(events).toContain("progress");
    expect(el.querySelector(".openloom-fileviewer-mount .fake-render")?.textContent).toBe("rendered:docx");
    // 第二次同格式：命中缓存，不再调用加载器
    await el.open(new ArrayBuffer(16), { name: "b.docx" });
    expect(loaded).toEqual(["word"]);
    el.destroy();
    el.remove();
  });

  it("无文件名时按容器结构探测（ZIP / CFB）并懒加载", async () => {
    expect(
      probeContainerFormats(toArrayBuffer(buildZip({ "word/document.xml": "<w:document/>" })))
    ).toEqual(["docx"]);
    expect(
      probeContainerFormats(toArrayBuffer(buildZip({ "xl/workbook.xml": "<workbook/>" })))
    ).toEqual(["xlsx"]);
    expect(
      probeContainerFormats(toArrayBuffer(buildZip({ "xl/workbook.bin": new Uint8Array([1, 2]) })))
    ).toEqual(["xlsb"]);
    expect(
      probeContainerFormats(toArrayBuffer(buildZip({ "ppt/presentation.xml": "<presentation/>" })))
    ).toEqual(["pptx"]);
    expect(probeContainerFormats(toArrayBuffer(buildCfb([{ name: "WordDocument", data: new Uint8Array([1, 2, 3, 4]) }])))).toEqual(["doc"]);
    expect(probeContainerFormats(toArrayBuffer(buildCfb([{ name: "Workbook", data: new Uint8Array([1, 2, 3, 4]) }])))).toEqual(["xls"]);
    expect(probeContainerFormats(new ArrayBuffer(8))).toEqual([]);

    const el = mount();
    const loaded: string[] = [];
    el.plugins = [
      {
        formats: ["docx"],
        load: async () => {
          loaded.push("word");
          return fakePlugin("w", "docx");
        }
      },
      {
        formats: ["xlsx"],
        load: async () => {
          loaded.push("sheet");
          return fakePlugin("s", "xlsx");
        }
      }
    ];
    const result = await el.open(toArrayBuffer(buildZip({ "word/document.xml": "<w:document/>" })));
    expect(result.plugin).toBe("w");
    expect(loaded).toEqual(["word"]);
    el.destroy();
    el.remove();
  });

  it("容器探测识别普通 ZIP 与压缩包魔数，7z 纳入内置格式", () => {
    expect(BUILTIN_FORMATS).toEqual(expect.arrayContaining(["zip", "rar", "tar", "gz", "tgz", "7z"]));
    expect(BUILTIN_FORMATS).toEqual(expect.arrayContaining(["csv", "rtf"]));
    expect(BUILTIN_FORMATS.includes("7z")).toBe(true);
    expect(probeContainerFormats(toArrayBuffer(buildZip({ "a.txt": "hi" })))).toEqual(["zip"]);
    const rar = Uint8Array.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]);
    expect(probeContainerFormats(toArrayBuffer(rar))).toEqual(["rar"]);
    const gz = Uint8Array.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0]);
    expect(probeContainerFormats(toArrayBuffer(gz))).toEqual(["gz"]);
    const tar = new Uint8Array(512);
    tar.set([0x75, 0x73, 0x74, 0x61, 0x72], 257);
    expect(probeContainerFormats(toArrayBuffer(tar))).toEqual(["tar"]);
    const sevenZ = Uint8Array.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 0]);
    expect(probeContainerFormats(toArrayBuffer(sevenZ))).toEqual(["7z"]);
  });

  it("容器探测识别 ODF / EPUB / OFD / XPS / SQLite 并纳入内置格式", () => {
    expect(BUILTIN_FORMATS).toEqual(
      expect.arrayContaining([
        "eml", "ipynb", "mp3", "mp4", "ofd", "xps", "oxps", "sqlite", "db",
        "odt", "ods", "odp", "epub", "exe", "wasm", "ttf", "otf", "woff",
        "drawio", "xmind", "excalidraw", "obj", "stl", "gltf", "glb"
      ])
    );
    expect(
      probeContainerFormats(toArrayBuffer(buildZip({
        mimetype: "application/vnd.oasis.opendocument.text",
        "content.xml": "<office:document-content/>"
      })))
    ).toEqual(["odt"]);
    expect(
      probeContainerFormats(toArrayBuffer(buildZip({
        mimetype: "application/vnd.oasis.opendocument.spreadsheet",
        "content.xml": "<office:document-content/>"
      })))
    ).toEqual(["ods"]);
    expect(
      probeContainerFormats(toArrayBuffer(buildZip({
        mimetype: "application/vnd.oasis.opendocument.presentation",
        "content.xml": "<office:document-content/>"
      })))
    ).toEqual(["odp"]);
    expect(
      probeContainerFormats(toArrayBuffer(buildZip({
        mimetype: "application/epub+zip",
        "META-INF/container.xml": "<container/>"
      })))
    ).toEqual(["epub"]);
    expect(
      probeContainerFormats(toArrayBuffer(buildZip({
        "META-INF/container.xml": "<container/>",
        "OEBPS/content.opf": "<package/>"
      })))
    ).toEqual(["epub"]);
    expect(
      probeContainerFormats(toArrayBuffer(buildZip({ "OFD.xml": "<ofd:OFD/>" })))
    ).toEqual(["ofd"]);
    expect(
      probeContainerFormats(toArrayBuffer(buildZip({
        "_rels/.rels": "<Relationships/>",
        "FixedDocumentSequence.fdseq": "<FixedDocumentSequence/>",
        "Docs/1/Pages/1.fpage": "<FixedPage/>"
      })))
    ).toEqual(["xps"]);
    const sqlite = new Uint8Array(32);
    sqlite.set(new TextEncoder().encode("SQLite format 3\0"), 0);
    expect(probeContainerFormats(toArrayBuffer(sqlite))).toEqual(["sqlite"]);
  });

  it("压缩包内嵌文件按扩展名懒加载对应插件并渲染", async () => {
    const el = mount();
    const loaded: string[] = [];
    let handle: EmbeddedPreviewHandle | undefined;
    const archivePlugin: OpenLoomFileViewerPlugin<FakeDoc> = {
      name: "fake-archive",
      formats: ["zip"],
      detect: (_buf, hint) => (hint.ext === "zip" ? 100 : 0),
      parse: async () => ({ format: "archive" }),
      createRenderer: (_doc, host: RenderHost) => ({
        render() {
          const child = document.createElement("div");
          child.className = "embedded-child";
          host.container.appendChild(child);
          handle = host.embedded?.preview({
            container: child,
            data: new TextEncoder().encode("inner"),
            name: "inner.docx"
          });
        }
      })
    };
    el.plugins = [
      archivePlugin,
      {
        formats: ["docx"],
        load: async () => {
          loaded.push("word");
          return fakePlugin("fake-word", "docx");
        }
      }
    ];
    const result = await el.open(new ArrayBuffer(16), { name: "pack.zip" });
    expect(result.plugin).toBe("fake-archive");
    expect(handle).toBeTruthy();
    await handle!.result;
    // 内嵌文件触发懒加载 word 插件，并在压缩包渲染器提供的容器内渲染
    expect(loaded).toEqual(["word"]);
    expect(el.querySelector(".embedded-child .fake-render")?.textContent).toBe("rendered:docx");
    el.destroy();
    el.remove();
  });

  it("已构造的插件对象直接参与匹配，并可转发 warn 事件", async () => {
    const el = mount();
    const warns: string[] = [];
    el.addEventListener("openloom-fileviewer-warn", e => warns.push((e as CustomEvent).detail.code));
    el.plugins = [fakePlugin("obj-word", "docx", { warnCode: "test.warn" })];
    await el.open(new ArrayBuffer(8), { name: "x.docx" });
    expect(warns).toEqual(["test.warn"]);
    expect(el.querySelector(".fake-render")).not.toBeNull();
    el.destroy();
    // destroy 后重新 open 仍可渲染
    expect(el.querySelector(".fake-render")).toBeNull();
    await el.open(new ArrayBuffer(8), { name: "y.docx" });
    expect(el.querySelector(".fake-render")).not.toBeNull();
    el.remove();
  });

  it("解析失败只触发一次 openloom-fileviewer-error，且 open 拒绝", async () => {
    const el = mount();
    el.plugins = [
      {
        formats: ["docx"],
        load: async () => fakePlugin("bad", "docx", { failParse: true })
      }
    ];
    const errors: Array<{ code: string }> = [];
    el.addEventListener("openloom-fileviewer-error", e => errors.push((e as CustomEvent).detail));
    await expect(el.open(new ArrayBuffer(8), { name: "bad.docx" })).rejects.toMatchObject({
      code: "PARSE_FAILED"
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe("PARSE_FAILED");
    el.destroy();
    el.remove();
  });

  it("没有可用插件时拒绝并广播 UNSUPPORTED_FORMAT", async () => {
    const el = mount();
    el.plugins = [];
    const errors: string[] = [];
    el.addEventListener("openloom-fileviewer-error", e => errors.push((e as CustomEvent).detail.code));
    // 无任何用户插件时：ext=docx 会命中内置 word 加载器动态 import；
    // 这里用不含内置格式的扩展名触发兜底加载，再让解析阶段报不支持
    const buf = new ArrayBuffer(8);
    await expect(el.open(buf, { name: "unknown.bin" })).rejects.toBeTruthy();
    expect(errors.length).toBeGreaterThan(0);
    el.destroy();
    el.remove();
  }, 30000);

  it("plugins 变更会重建底层查看器", async () => {
    const el = mount();
    el.plugins = [{ formats: ["docx"], load: async () => fakePlugin("v1", "docx") }];
    const r1 = await el.open(new ArrayBuffer(8), { name: "a.docx" });
    expect(r1.plugin).toBe("v1");
    el.plugins = [{ formats: ["docx"], load: async () => fakePlugin("v2", "docx") }];
    const r2 = await el.open(new ArrayBuffer(8), { name: "a.docx" });
    expect(r2.plugin).toBe("v2");
    el.destroy();
    el.remove();
  });

  it("超过大小上限的 Blob 在读取前立即拒绝，不读取内容", async () => {
    const el = mount();
    const blob = new Blob(["x"]);
    const arrayBuffer = vi.fn(() => Promise.resolve(new ArrayBuffer(1)));
    Object.defineProperty(blob, "size", { value: 1532897283 });
    Object.defineProperty(blob, "arrayBuffer", { value: arrayBuffer });
    const errors: string[] = [];
    el.addEventListener("openloom-fileviewer-error", (ev) => {
      errors.push((ev as CustomEvent<{ code: string }>).detail.code);
    });
    await expect(el.open(blob, { name: "big.rar" })).rejects.toMatchObject({ code: "LIMIT_EXCEEDED" });
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(errors).toEqual(["LIMIT_EXCEEDED"]);
    el.destroy();
    el.remove();
  });

  it("打开文件期间显示旋转加载遮罩，完成后与失败后均移除", async () => {
    const el = mount();
    let resolveLoad!: (plugin: OpenLoomFileViewerPlugin<FakeDoc>) => void;
    const gate = new Promise<OpenLoomFileViewerPlugin<FakeDoc>>(r => {
      resolveLoad = r;
    });
    el.plugins = [{ formats: ["docx"], load: () => gate }];
    const opening = el.open(new ArrayBuffer(8), { name: "a.docx" });
    // 同步阶段（读取数据前）即显示加载遮罩
    const initial = el.querySelector(".openloom-fileviewer-loading-cover");
    expect(initial).not.toBeNull();
    expect(initial?.textContent).toContain("正在读取");
    expect(initial?.querySelector(".openloom-fileviewer-spinner")).not.toBeNull();
    await Promise.resolve();
    expect(el.querySelector(".openloom-fileviewer-loading-cover")?.textContent).toContain("正在解析");
    resolveLoad(fakePlugin("slow", "docx"));
    await opening;
    expect(el.querySelector(".openloom-fileviewer-loading")).toBeNull();
    expect(el.querySelector(".fake-render")).not.toBeNull();

    el.plugins = [{ formats: ["docx"], load: async () => fakePlugin("bad", "docx", { failParse: true }) }];
    await expect(el.open(new ArrayBuffer(8), { name: "b.docx" })).rejects.toBeTruthy();
    expect(el.querySelector(".openloom-fileviewer-loading")).toBeNull();
    el.destroy();
    el.remove();
  });

  it("open(url, { request }) 将自定义请求参数透传给 fetch", async () => {
    const calls: Array<{ input: unknown; init: RequestInit }> = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ input, init: init ?? {} });
      return new Response(new ArrayBuffer(16), { status: 200 });
    });
    try {
      const el = mount();
      el.plugins = [fakePlugin("fake-word", "docx")];
      const result = await el.open("https://example.com/api/attachment?id=1", {
        name: "a.docx",
        request: {
          method: "POST",
          headers: { Authorization: "Bearer token" },
          credentials: "include",
          body: "{}"
        }
      });
      expect(result.plugin).toBe("fake-word");
      expect(calls).toHaveLength(1);
      expect(calls[0].input).toBe("https://example.com/api/attachment?id=1");
      expect(calls[0].init).toMatchObject({
        method: "POST",
        headers: { Authorization: "Bearer token" },
        credentials: "include",
        body: "{}"
      });
      expect(el.querySelector(".fake-render")?.textContent).toBe("rendered:docx");
      el.destroy();
      el.remove();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("扩展名命中的懒加载插件加载失败时以 UNSUPPORTED_FORMAT 提示缺少对应格式预览插件", async () => {
    const el = mount();
    const errors: Array<{ code: string; message: string }> = [];
    el.addEventListener("openloom-fileviewer-error", e => errors.push((e as CustomEvent).detail));
    el.plugins = [
      {
        formats: ["docx"],
        load: async () => {
          throw new TypeError("Failed to fetch dynamically imported module");
        }
      }
    ];
    await expect(el.open(new ArrayBuffer(16), { name: "a.docx" })).rejects.toMatchObject({
      code: "UNSUPPORTED_FORMAT",
      message: expect.stringContaining(".docx")
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe("UNSUPPORTED_FORMAT");
    expect(errors[0].message).toContain("未安装或无法加载 .docx 格式的预览插件");
    expect(el.querySelector(".openloom-fileviewer-loading")).toBeNull();
    el.destroy();
    el.remove();
  });

  it("无扩展名按容器探测命中但插件加载失败时提示对应格式", async () => {
    const el = mount();
    el.plugins = [
      {
        formats: ["docx"],
        load: async () => {
          throw new Error("Failed to resolve module specifier");
        }
      }
    ];
    await expect(
      el.open(toArrayBuffer(buildZip({ "word/document.xml": "<w:document/>" })))
    ).rejects.toMatchObject({
      code: "UNSUPPORTED_FORMAT",
      message: expect.stringContaining(".docx")
    });
    el.destroy();
    el.remove();
  });

  it("压缩包内嵌预览的插件加载失败时子预览报 UNSUPPORTED_FORMAT 并提示对应格式", async () => {
    const el = mount();
    let handle: EmbeddedPreviewHandle | undefined;
    const archivePlugin: OpenLoomFileViewerPlugin<FakeDoc> = {
      name: "fake-archive",
      formats: ["zip"],
      detect: (_buf, hint) => (hint.ext === "zip" ? 100 : 0),
      parse: async () => ({ format: "archive" }),
      createRenderer: (_doc, host: RenderHost) => ({
        render() {
          const child = document.createElement("div");
          child.className = "embedded-child";
          host.container.appendChild(child);
          handle = host.embedded?.preview({
            container: child,
            data: new Uint8Array([0, 1, 2, 3]),
            name: "inner.docx"
          });
        }
      })
    };
    el.plugins = [
      archivePlugin,
      {
        formats: ["docx"],
        load: async () => {
          throw new Error("Failed to fetch dynamically imported module");
        }
      }
    ];
    await el.open(new ArrayBuffer(16), { name: "pack.zip" });
    expect(handle).toBeTruthy();
    await expect(handle!.result).rejects.toMatchObject({
      code: "UNSUPPORTED_FORMAT",
      message: expect.stringContaining(".docx")
    });
    el.destroy();
    el.remove();
  });

  it("mobile-toolbar 属性反射并透传：默认移动端隐藏工具栏，加属性后标记显示", async () => {
    const el = mount();
    expect(el.mobileToolbar).toBe(false);
    el.plugins = [fakePlugin("fake-doc", "docx")];
    await el.open(new ArrayBuffer(16), { name: "a.docx" });
    expect(el.querySelector(".openloom-fileviewer-root")?.getAttribute("data-mobile-toolbar")).toBe("off");

    el.mobileToolbar = true;
    expect(el.hasAttribute("mobile-toolbar")).toBe(true);
    await el.open(new ArrayBuffer(16), { name: "a.docx" });
    expect(el.querySelector(".openloom-fileviewer-root")?.getAttribute("data-mobile-toolbar")).toBe("on");

    el.mobileToolbar = false;
    expect(el.hasAttribute("mobile-toolbar")).toBe(false);
    await el.open(new ArrayBuffer(16), { name: "a.docx" });
    expect(el.querySelector(".openloom-fileviewer-root")?.getAttribute("data-mobile-toolbar")).toBe("off");

    el.destroy();
    el.remove();
  });

  it("hide-hidden-pages 属性反射并透传：默认显示全部页面，加属性后透传隐藏页设置", async () => {
    const hosts: RenderHost[] = [];
    const el = mount();
    expect(el.hideHiddenPages).toBe(false);
    el.plugins = [fakePlugin("fake-slide", "pptx", { hosts })];
    await el.open(new ArrayBuffer(16), { name: "a.pptx" });
    expect(hosts[0]?.hideHiddenPages).toBe(false);

    el.hideHiddenPages = true;
    expect(el.hasAttribute("hide-hidden-pages")).toBe(true);
    await el.open(new ArrayBuffer(16), { name: "a.pptx" });
    expect(hosts[1]?.hideHiddenPages).toBe(true);

    el.hideHiddenPages = false;
    expect(el.hasAttribute("hide-hidden-pages")).toBe(false);
    await el.open(new ArrayBuffer(16), { name: "a.pptx" });
    expect(hosts[2]?.hideHiddenPages).toBe(false);

    el.destroy();
    el.remove();
  });
});
