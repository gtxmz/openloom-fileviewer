// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { OpenLoomFileViewer, type OpenLoomFileViewerPlugin } from "../index";
import { buildCfb } from "../../../../test-utils/cfb-writer";

interface DemoDoc {
  format: string;
  payload: string;
}

function createDemoPlugin(overrides: Partial<OpenLoomFileViewerPlugin<DemoDoc>> = {}): OpenLoomFileViewerPlugin<DemoDoc> {
  return {
    name: "demo",
    formats: ["demo"],
    detect(buf) {
      const head = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(4, buf.byteLength)));
      return head === "DEMO" ? 100 : 0;
    },
    parse(buf, ctx) {
      ctx.warn("DEMO_WARN", "示例警告");
      ctx.progress(0.5, "解析中");
      return { format: "demo", payload: new TextDecoder().decode(new Uint8Array(buf, 4)) };
    },
    createRenderer(doc, host) {
      return {
        render() {
          const node = document.createElement("div");
          node.className = "demo-content";
          node.textContent = doc.payload;
          host.container.appendChild(node);
        }
      };
    },
    ...overrides
  };
}

function demoBuf(text: string): ArrayBuffer {
  const bytes = new TextEncoder().encode("DEMO" + text);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function setup(plugin: OpenLoomFileViewerPlugin<DemoDoc> = createDemoPlugin(), limits?: { maxInputBytes?: number }) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const viewer = new OpenLoomFileViewer({ container, plugins: [plugin], useWorker: false, limits });
  return { container, viewer };
}

describe("OpenLoom FileViewer 门面", () => {
  it("打开、解析并渲染，广播 progress / warn / rendered 事件", async () => {
    const { container, viewer } = setup();
    const events: string[] = [];
    viewer.on("progress", p => events.push(`progress:${p.phase}`));
    viewer.on("warn", w => events.push(`warn:${w.code}`));
    viewer.on("rendered", r => events.push(`rendered:${r.format}`));

    const result = await viewer.open(demoBuf(" hello"), { name: "a.demo" });
    expect(result.format).toBe("demo");
    expect(result.plugin).toBe("demo");
    expect(result.warnings.map(w => w.code)).toContain("DEMO_WARN");
    expect(container.querySelector(".demo-content")?.textContent).toBe(" hello");
    expect(events).toContain("warn:DEMO_WARN");
    expect(events).toContain("rendered:demo");
    expect(events).toContain("progress:read");
    expect(events).toContain("progress:parse");
    expect(events).toContain("progress:render");
    expect(result.timings.total).toBeGreaterThanOrEqual(0);
    viewer.destroy();
  });

  it("未注册格式抛 UNSUPPORTED_FORMAT 并广播 error", async () => {
    const { viewer } = setup();
    const errors: string[] = [];
    viewer.on("error", e => errors.push(e.code));
    const bytes = new TextEncoder().encode("UNKNOWN!");
    await expect(viewer.open(bytes.buffer.slice(0) as ArrayBuffer)).rejects.toMatchObject({ code: "UNSUPPORTED_FORMAT" });
    expect(errors).toEqual(["UNSUPPORTED_FORMAT"]);
    viewer.destroy();
  });

  it("加密的 OLE2 文档抛 ENCRYPTED", async () => {
    const { viewer } = setup();
    const cfb = buildCfb([
      { name: "EncryptedPackage", data: new Uint8Array(64) },
      { name: "EncryptionInfo", data: new Uint8Array(32) }
    ]);
    const buf = cfb.buffer.slice(cfb.byteOffset, cfb.byteOffset + cfb.byteLength) as ArrayBuffer;
    await expect(viewer.open(buf)).rejects.toMatchObject({ code: "ENCRYPTED" });
    viewer.destroy();
  });

  it("新的 open 取代旧的 open（旧的以 ABORTED 拒绝）", async () => {
    const slowPlugin = createDemoPlugin({
      parse(buf) {
        const text = new TextDecoder().decode(new Uint8Array(buf, 4));
        if (text === "slow") {
          return new Promise<DemoDoc>(() => {
            /* 永不完成，验证被取消 */
          });
        }
        return { format: "demo", payload: text };
      }
    });
    const { container, viewer } = setup(slowPlugin);
    const first = viewer.open(demoBuf("slow"));
    const second = viewer.open(demoBuf("fast"));
    await expect(first).rejects.toMatchObject({ code: "ABORTED" });
    await second;
    expect(container.querySelector(".demo-content")?.textContent).toBe("fast");
    viewer.destroy();
  });

  it("超过输入大小上限抛 LIMIT_EXCEEDED", async () => {
    const { viewer } = setup(createDemoPlugin(), { maxInputBytes: 3 });
    await expect(viewer.open(demoBuf("x"))).rejects.toMatchObject({ code: "LIMIT_EXCEEDED" });
    viewer.destroy();
  });

  it("内嵌预览数据不再受外层输入大小上限拦截", async () => {
    let embeddedResult: Promise<void> | null = null;
    const payload = "x".repeat(200);
    const innerPlugin = createDemoPlugin();
    const outerPlugin: OpenLoomFileViewerPlugin<DemoDoc> = {
      name: "outer",
      formats: ["outer"],
      detect(buf) {
        const head = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(4, buf.byteLength)));
        return head === "OUTR" ? 100 : 0;
      },
      parse(buf) {
        return { format: "outer", payload: new TextDecoder().decode(new Uint8Array(buf, 4)) };
      },
      createRenderer(_doc, host) {
        return {
          render() {
            const child = document.createElement("div");
            child.className = "embedded-container";
            host.container.appendChild(child);
            embeddedResult = host.embedded!.preview({
              container: child,
              data: new TextEncoder().encode("DEMO" + payload),
              name: "inner.demo"
            }).result;
          }
        };
      }
    };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const viewer = new OpenLoomFileViewer({
      container,
      plugins: [innerPlugin, outerPlugin],
      useWorker: false,
      limits: { maxInputBytes: 64 }
    });
    const outerBytes = new TextEncoder().encode("OUTRhi");
    const outerBuf = outerBytes.buffer.slice(outerBytes.byteOffset, outerBytes.byteOffset + outerBytes.byteLength) as ArrayBuffer;
    await viewer.open(outerBuf, { name: "outer.outer" });
    const result = embeddedResult as Promise<void> | null;
    expect(result).not.toBeNull();
    await result;
    expect(container.querySelector(".embedded-container .demo-content")?.textContent).toBe(payload);
    viewer.destroy();
  });

  it("destroy 后 open 抛错，渲染结果被移除", async () => {
    const { container, viewer } = setup();
    await viewer.open(demoBuf(" bye"));
    expect(container.querySelector(".demo-content")).not.toBeNull();
    viewer.destroy();
    expect(container.querySelector(".demo-content")).toBeNull();
    await expect(viewer.open(demoBuf("x"))).rejects.toThrow(/已销毁/);
  });

  it("插件 detect 抛错时不影响其他插件匹配", async () => {
    const badPlugin = createDemoPlugin({
      name: "bad",
      formats: ["bad"],
      detect() {
        throw new Error("boom");
      }
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const viewer = new OpenLoomFileViewer({ container, plugins: [badPlugin, createDemoPlugin()], useWorker: false });
    const result = await viewer.open(demoBuf(" ok"));
    expect(result.plugin).toBe("demo");
    viewer.destroy();
  });

  it("打开过程显示加载指示器，完成后移除；失败时也移除", async () => {
    let releaseRender!: () => void;
    const gate = new Promise<void>(r => {
      releaseRender = r;
    });
    const slowRender = createDemoPlugin({
      createRenderer(doc, host) {
        return {
          async render() {
            await gate;
            const node = document.createElement("div");
            node.className = "demo-content";
            node.textContent = doc.payload;
            host.container.appendChild(node);
          }
        };
      }
    });
    const { container, viewer } = setup(slowRender);
    const opening = viewer.open(demoBuf(" hi"));
    await Promise.resolve();
    const loading = container.querySelector(".openloom-fileviewer-loading-cover");
    expect(loading).not.toBeNull();
    expect(loading?.textContent).toContain("正在");
    expect(loading?.querySelector(".openloom-fileviewer-spinner")).not.toBeNull();
    releaseRender();
    await opening;
    expect(container.querySelector(".openloom-fileviewer-loading")).toBeNull();
    viewer.destroy();

    const failPlugin = createDemoPlugin({
      parse() {
        throw new Error("坏文档");
      }
    });
    const failed = setup(failPlugin);
    await expect(failed.viewer.open(demoBuf(" x"))).rejects.toBeTruthy();
    expect(failed.container.querySelector(".openloom-fileviewer-loading")).toBeNull();
    failed.viewer.destroy();
  });

  it("loading:false 时不显示加载遮罩", async () => {
    let releaseParse!: (doc: DemoDoc) => void;
    const gate = new Promise<DemoDoc>(r => {
      releaseParse = r;
    });
    const plugin = createDemoPlugin({ parse: () => gate });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const viewer = new OpenLoomFileViewer({ container, plugins: [plugin], useWorker: false, loading: false });
    const opening = viewer.open(demoBuf(" hi"));
    await Promise.resolve();
    expect(container.querySelector(".openloom-fileviewer-loading")).toBeNull();
    releaseParse({ format: "demo", payload: " hi" });
    await opening;
    expect(container.querySelector(".openloom-fileviewer-loading")).toBeNull();
    viewer.destroy();
  });

  it("支持 URL 字符串自定义请求参数与 Request 对象输入", async () => {
    const calls: Array<{ input: unknown; init: RequestInit }> = [];
    const payload = new TextEncoder().encode("DEMO hello");
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ input, init: init ?? {} });
      return new Response(payload, { status: 200 });
    });
    try {
      const { container, viewer } = setup();
      const url = "https://example.com/files/a.demo?token=1";
      const first = await viewer.open(url, {
        request: {
          method: "POST",
          headers: { Authorization: "Bearer token" },
          credentials: "include",
          body: "{}"
        }
      });
      expect(first.plugin).toBe("demo");
      expect(container.querySelector(".demo-content")?.textContent).toBe(" hello");
      expect(calls[0].input).toBe(url);
      expect(calls[0].init).toMatchObject({
        method: "POST",
        headers: { Authorization: "Bearer token" },
        credentials: "include",
        body: "{}"
      });
      expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);

      const req = new Request("https://example.com/files/b.demo");
      const second = await viewer.open(req);
      expect(second.plugin).toBe("demo");
      expect(calls[1].input).toBe(req);
      expect(container.querySelector(".demo-content")?.textContent).toBe(" hello");
      viewer.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("根容器默认标记移动端工具栏隐藏，mobileToolbar:true 时标记显示并透传给 RenderHost", async () => {
    const { container, viewer } = setup();
    await viewer.open(demoBuf(" a"), { name: "a.demo" });
    expect(container.querySelector(".openloom-fileviewer-root")?.getAttribute("data-mobile-toolbar")).toBe("off");
    viewer.destroy();

    const seen: Array<boolean | undefined> = [];
    const plugin = createDemoPlugin({
      createRenderer(doc, host) {
        seen.push(host.mobileToolbar);
        return createDemoPlugin().createRenderer(doc, host);
      }
    });
    const container2 = document.createElement("div");
    document.body.appendChild(container2);
    const viewer2 = new OpenLoomFileViewer({ container: container2, plugins: [plugin], useWorker: false, mobileToolbar: true });
    await viewer2.open(demoBuf(" b"), { name: "b.demo" });
    expect(container2.querySelector(".openloom-fileviewer-root")?.getAttribute("data-mobile-toolbar")).toBe("on");
    expect(seen).toEqual([true]);
    viewer2.destroy();
  });

  it("hideHiddenPages 默认 false，构造选项与 open 选项均透传给 RenderHost", async () => {
    const hostValues: Array<boolean | undefined> = [];
    const plugin = createDemoPlugin({
      createRenderer(doc, host) {
        hostValues.push(host.hideHiddenPages);
        return createDemoPlugin().createRenderer(doc, host);
      }
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const viewer = new OpenLoomFileViewer({ container, plugins: [plugin], useWorker: false });
    await viewer.open(demoBuf(" a"), { name: "a.demo" });
    expect(hostValues).toEqual([false]);
    // 单次 open 选项可覆盖构造默认（开启 / 再次关闭）
    await viewer.open(demoBuf(" b"), { name: "b.demo", hideHiddenPages: true });
    expect(hostValues).toEqual([false, true]);
    await viewer.open(demoBuf(" c"), { name: "c.demo", hideHiddenPages: false });
    expect(hostValues).toEqual([false, true, false]);
    viewer.destroy();

    const container2 = document.createElement("div");
    document.body.appendChild(container2);
    const viewer2 = new OpenLoomFileViewer({ container: container2, plugins: [plugin], useWorker: false, hideHiddenPages: true });
    await viewer2.open(demoBuf(" d"), { name: "d.demo" });
    expect(hostValues[hostValues.length - 1]).toBe(true);
    viewer2.destroy();
  });
});
