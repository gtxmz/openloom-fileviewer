// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cssFontFamily, type RenderHost, type Renderer } from "@open-loom.com/fileviewer-core";
import type { OfdDoc } from "../model";
import { createOfdRenderer } from "../render";

interface CtxRec {
  fillRects: { fill: string; x: number; y: number; w: number; h: number; a: number }[];
  fills: { fill: string; a: number }[];
  strokes: { stroke: string; width: number; a: number }[];
  texts: {
    text: string;
    x: number;
    y: number;
    maxW: number | undefined;
    font: string;
    fill: string;
    align: string;
    baseline: string;
    a: number;
  }[];
  images: { source: unknown; args: number[]; a: number }[];
}

let rec: CtxRec;

function makeCtx(record: CtxRec): CanvasRenderingContext2D {
  const store: Record<string, unknown> = {
    fillStyle: "#000000",
    strokeStyle: "#000000",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    globalAlpha: 1,
    globalCompositeOperation: "source-over"
  };
  let mat = { a: 1, d: 1 };
  const stack: { mat: { a: number; d: number }; state: Record<string, unknown> }[] = [];
  const ctx = new Proxy(store, {
    get(t, prop) {
      if (typeof prop !== "string") return undefined;
      if (prop in t) return t[prop];
      if (prop === "save") {
        return () => stack.push({ mat: { a: mat.a, d: mat.d }, state: { ...t } });
      }
      if (prop === "restore") {
        return () => {
          const p = stack.pop();
          if (!p) return;
          mat = p.mat;
          for (const k of Object.keys(p.state)) t[k] = p.state[k];
        };
      }
      if (prop === "scale") {
        return (sx: number, sy: number) => {
          mat = { a: mat.a * sx, d: mat.d * sy };
        };
      }
      if (
        prop === "beginPath" ||
        prop === "moveTo" ||
        prop === "lineTo" ||
        prop === "bezierCurveTo" ||
        prop === "quadraticCurveTo" ||
        prop === "closePath" ||
        prop === "setLineDash"
      ) {
        return () => {};
      }
      if (prop === "fill") {
        return () => {
          record.fills.push({ fill: String(t.fillStyle), a: mat.a });
        };
      }
      if (prop === "stroke") {
        return () => {
          record.strokes.push({ stroke: String(t.strokeStyle), width: Number(t.lineWidth), a: mat.a });
        };
      }
      if (prop === "fillRect") {
        return (x: number, y: number, w: number, h: number) => {
          record.fillRects.push({
            fill: String(t.fillStyle),
            x: Number(x),
            y: Number(y),
            w: Number(w),
            h: Number(h),
            a: mat.a
          });
        };
      }
      if (prop === "fillText") {
        return (text: unknown, x: number, y: number, maxW?: unknown) => {
          record.texts.push({
            text: String(text),
            x: Number(x),
            y: Number(y),
            maxW: maxW === undefined ? undefined : Number(maxW),
            font: String(t.font),
            fill: String(t.fillStyle),
            align: String(t.textAlign),
            baseline: String(t.textBaseline),
            a: mat.a
          });
        };
      }
      if (prop === "drawImage") {
        return (source: unknown, ...rest: unknown[]) => {
          record.images.push({ source, args: rest.map(Number), a: mat.a });
        };
      }
      return undefined;
    },
    set(t, prop, value) {
      if (typeof prop === "string") t[prop] = value;
      return true;
    }
  });
  return ctx as unknown as CanvasRenderingContext2D;
}

const origImgSrc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");

function installImageStub(): void {
  Object.defineProperty(HTMLImageElement.prototype, "src", {
    configurable: true,
    get(this: HTMLImageElement) {
      return (this as unknown as { __src?: string }).__src ?? "";
    },
    set(this: HTMLImageElement, v: string) {
      const s = String(v);
      (this as unknown as { __src?: string }).__src = s;
      queueMicrotask(() => {
        if (s.indexOf("bad") >= 0) this.onerror?.(new Event("error"));
        else this.onload?.(new Event("load"));
      });
    }
  });
}

function restoreImageStub(): void {
  if (origImgSrc) Object.defineProperty(HTMLImageElement.prototype, "src", origImgSrc);
}

function makeDoc(): OfdDoc {
  return {
    format: "ofd",
    pageWidth: 200,
    pageHeight: 100,
    pages: [
      {
        width: 200,
        height: 100,
        items: [
          {
            kind: "path",
            x: 10,
            y: 10,
            w: 40,
            h: 40,
            cmds: [
              { c: "M", x: 10, y: 10 },
              { c: "L", x: 50, y: 10 },
              { c: "L", x: 50, y: 50 },
              { c: "Z" }
            ],
            lineWidth: 2,
            stroke: "#ff0000",
            fill: "#00ff00"
          },
          { kind: "text", x: 20, y: 30, w: 60, h: 20, text: "测试文本", size: 14, color: "#0000ff", font: "宋体" },
          { kind: "image", x: 100, y: 10, w: 40, h: 30, resourceId: "img1" }
        ]
      },
      {
        width: 200,
        height: 100,
        items: [{ kind: "text", x: 5, y: 5, w: 50, h: 12, text: "第二页", size: 10, color: "#111111" }]
      }
    ],
    resources: {
      img1: { mime: "image/png", data: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) }
    }
  };
}

function makeHost(container: HTMLElement, warnings: string[]): RenderHost {
  const ac = new AbortController();
  return {
    container,
    assets: {
      resolve: (data: Uint8Array) => (data[0] === 0x89 ? "blob:ofd-ok" : "blob:ofd-bad"),
      revokeAll: () => {}
    },
    warn: (code: string) => {
      warnings.push(code);
    },
    signal: ac.signal
  };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await new Promise<void>(r => setTimeout(r, 80));
}

describe("ofd 渲染器", () => {
  let container: HTMLElement;
  let active: Renderer[] = [];

  beforeEach(() => {
    rec = { fillRects: [], fills: [], strokes: [], texts: [], images: [] };
    active = [];
    installImageStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function () {
      return makeCtx(rec);
    } as never);
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    // 销毁本用例挂载的全部渲染器，避免悬挂的 window 监听影响后续用例
    for (const r of active) {
      try {
        r.destroy?.();
      } catch {
        /* ignore */
      }
    }
    active = [];
    restoreImageStub();
    vi.restoreAllMocks();
    container.remove();
  });

  function rootEl(): HTMLElement {
    const el = container.querySelector(".openloom-fileviewer-ofd") as HTMLElement | null;
    if (!el) throw new Error("未找到 OFD 根节点");
    return el;
  }

  function holderEl(): HTMLElement {
    const el = container.querySelector(".openloom-fileviewer-ofd-holder") as HTMLElement | null;
    if (!el) throw new Error("未找到 OFD 页面容器");
    return el;
  }

  function buttonByText(el: HTMLElement, text: string): HTMLButtonElement {
    for (const b of Array.from(el.querySelectorAll("button"))) {
      if (b.textContent === text) return b as HTMLButtonElement;
    }
    throw new Error("未找到按钮：" + text);
  }

  function pageLabelText(): string | null {
    return container.querySelector(".openloom-fileviewer-ofd-page")?.textContent ?? null;
  }

  function infoText(): string | null {
    return container.querySelector(".openloom-fileviewer-ofd-info")?.textContent ?? null;
  }

  function mount(doc: OfdDoc = makeDoc(), warnings: string[] = []) {
    const renderer = createOfdRenderer(doc, makeHost(container, warnings));
    active.push(renderer);
    return renderer;
  }

  it("挂载首页：样式、工具栏、白底纸面、路径/文本/图像绘制完成后图片异步重绘", async () => {
    const warnings: string[] = [];
    const renderer = mount(makeDoc(), warnings);
    renderer.render();
    await flush();

    expect(document.getElementById("openloom-fileviewer-ofd-style")).not.toBeNull();
    const root = rootEl();
    expect(root.classList.contains("openloom-fileviewer-ofd")).toBe(true);
    expect(pageLabelText()).toBe("第 1 / 2 页");
    const badge = (): HTMLElement | null => root.querySelector(".openloom-fileviewer-page-badge");
    expect(badge()?.textContent).toBe("1 / 2");
    expect(badge()?.getAttribute("data-total")).toBe("2");
    expect(
      Array.from(root.querySelectorAll("button")).some(b => b.textContent === "上一页" || b.textContent === "下一页")
    ).toBe(false);
    expect(infoText()).toBe("200 × 100 px · 100%");

    const holder = holderEl();
    expect(holder.style.width).toBe("200px");
    expect(holder.style.height).toBe("100px");
    const canvas = holder.querySelector("canvas") as HTMLCanvasElement;
    expect(canvas).not.toBeNull();
    expect(canvas.width).toBe(200);
    expect(canvas.height).toBe(100);

    // 白底纸面
    expect(rec.fillRects[0]).toEqual({ fill: "#fff", x: 0, y: 0, w: 200, h: 100, a: 1 });
    // 路径：绿色填充 + 红色 2px 描边
    expect(rec.fills.some(f => f.fill === "#00ff00")).toBe(true);
    expect(rec.strokes.some(s => s.stroke === "#ff0000" && s.width === 2)).toBe(true);
    // 文本：左侧起点，按高度垂直居中，蓝色
    const text = rec.texts.find(t => t.text === "测试文本");
    expect(text).toBeDefined();
    expect(text!.x).toBe(20);
    expect(text!.y).toBe(40);
    expect(text!.maxW).toBe(60);
    expect(text!.fill).toBe("#0000ff");
    expect(text!.align).toBe("left");
    expect(text!.baseline).toBe("middle");
    expect(text!.font).toBe(`14px ${cssFontFamily("宋体")}`);
    // 图像：异步加载完成后重绘绘制
    expect(rec.images.length).toBe(1);
    expect((rec.images[0].source as HTMLImageElement).tagName).toBe("IMG");
    expect(rec.images[0].args).toEqual([100, 10, 40, 30]);
    expect(warnings).toEqual([]);
  });

  it("翻页定位、跳转与键盘导航", async () => {
    const renderer = mount();
    renderer.render();
    await flush();
    const root = rootEl();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    expect(pageLabelText()).toBe("第 2 / 2 页");
    expect(rec.texts.some(t => t.text === "第二页")).toBe(true);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
    expect(pageLabelText()).toBe("第 1 / 2 页");

    const input = container.querySelector(".openloom-fileviewer-ofd-goto-input") as HTMLInputElement;
    input.value = "2";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(pageLabelText()).toBe("第 2 / 2 页");
    expect(input.value).toBe("");

    input.value = "99";
    buttonByText(rootEl(), "跳转").click();
    expect(pageLabelText()).toBe("第 2 / 2 页");

    input.value = "abc";
    buttonByText(rootEl(), "跳转").click();
    expect(pageLabelText()).toBe("第 2 / 2 页");

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    expect(pageLabelText()).toBe("第 2 / 2 页");
  });

  it("缩放下拉与加减按钮：重绘尺寸、信息文本与缩放系数", async () => {
    const renderer = mount();
    renderer.render();
    await flush();
    const select = container.querySelector(".openloom-fileviewer-ofd-toolbar select") as HTMLSelectElement;
    expect(select.value).toBe("fit");

    select.value = "2";
    select.dispatchEvent(new Event("change"));
    expect(holderEl().style.width).toBe("400px");
    expect(holderEl().style.height).toBe("200px");
    expect(infoText()).toBe("200 × 100 px · 200%");
    const zoomedCanvas = holderEl().querySelector("canvas") as HTMLCanvasElement;
    expect(zoomedCanvas.width).toBe(400);
    expect(zoomedCanvas.height).toBe(200);
    expect(rec.texts[rec.texts.length - 1].a).toBe(2);

    buttonByText(rootEl(), "+").click();
    expect(select.value).toBe("3");
    expect(holderEl().style.width).toBe("600px");
    expect(infoText()).toBe("200 × 100 px · 300%");

    buttonByText(rootEl(), "-").click();
    expect(select.value).toBe("2");
    expect(holderEl().style.width).toBe("400px");

    select.value = "fit";
    select.dispatchEvent(new Event("change"));
    expect(holderEl().style.width).toBe("200px");
    expect(infoText()).toBe("200 × 100 px · 100%");

    // 连续缩小到下限 0.25，连续放大到上限 4
    for (let i = 0; i < 12; i++) buttonByText(rootEl(), "-").click();
    expect(select.value).toBe("0.25");
    expect(holderEl().style.width).toBe("50px");
    for (let i = 0; i < 20; i++) buttonByText(rootEl(), "+").click();
    expect(select.value).toBe("4");
    expect(holderEl().style.width).toBe("800px");
  });

  it("适应宽度按滚动容器可用宽度计算缩放", async () => {
    const origClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("openloom-fileviewer-ofd-scroll") ? 432 : 0;
      }
    });
    try {
      const renderer = mount();
      renderer.render();
      await flush();
      // 432 - 32（默认内边距）= 400 可用宽度，页面宽 200 → 200%
      expect(holderEl().style.width).toBe("400px");
      expect(infoText()).toBe("200 × 100 px · 200%");
    } finally {
      if (origClientWidth) Object.defineProperty(HTMLElement.prototype, "clientWidth", origClientWidth);
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth;
    }
  });

  it("空文档显示占位提示，工具栏控件全部禁用", async () => {
    const doc: OfdDoc = { format: "ofd", pageWidth: 200, pageHeight: 100, pages: [], resources: {} };
    const renderer = mount(doc);
    renderer.render();
    await flush();
    const root = rootEl();
    expect(pageLabelText()).toBe("无页面");
    expect(infoText()).toBe("OFD");
    expect(container.querySelector(".openloom-fileviewer-ofd-empty")?.textContent).toBe("没有可显示的页面");
    expect(buttonByText(root, "跳转").disabled).toBe(true);
    expect(buttonByText(root, "+").disabled).toBe(true);
    expect(buttonByText(root, "-").disabled).toBe(true);
    const select = container.querySelector(".openloom-fileviewer-ofd-toolbar select") as HTMLSelectElement;
    expect(select.disabled).toBe(true);
    // 交互不抛错
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    expect(pageLabelText()).toBe("无页面");
  });

  it("缺失图像资源跳过绘制并仅告警一次 ofd.image", async () => {
    const doc = makeDoc();
    doc.pages[0].items.push({ kind: "image", x: 0, y: 0, w: 10, h: 10, resourceId: "missing-a" });
    doc.pages[0].items.push({ kind: "image", x: 20, y: 0, w: 10, h: 10, resourceId: "missing-b" });
    const warnings: string[] = [];
    const renderer = mount(doc, warnings);
    renderer.render();
    await flush();
    expect(warnings.filter(c => c === "ofd.image").length).toBe(1);
    expect(rec.images.length).toBe(1);
    expect(rec.texts.some(t => t.text === "测试文本")).toBe(true);
  });

  it("画布像素超限时降低绘制精度并告警 ofd.canvas", async () => {
    const doc: OfdDoc = {
      format: "ofd",
      pageWidth: 6000,
      pageHeight: 5000,
      pages: [{ width: 6000, height: 5000, items: [] }],
      resources: {}
    };
    const warnings: string[] = [];
    const renderer = mount(doc, warnings);
    renderer.render();
    await flush();
    expect(warnings).toContain("ofd.canvas");
    const canvas = holderEl().querySelector("canvas") as HTMLCanvasElement;
    expect(canvas.width).toBeLessThan(6000);
    expect(canvas.width).toBeGreaterThan(5000);
    expect(canvas.height).toBeLessThan(5000);
  });

  it("destroy 清理挂载节点与监听，重复调用幂等，样式表只注入一次", async () => {
    const renderer = mount();
    renderer.render();
    expect(container.children.length).toBe(1);
    renderer.destroy?.();
    expect(container.children.length).toBe(0);
    expect(() => renderer.destroy?.()).not.toThrow();
    // destroy 后键盘事件不产生重绘也不抛错
    const before = rec.texts.length;
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    expect(rec.texts.length).toBe(before);

    // 图片尚在加载时立即 destroy：异步回调不再重绘
    const pendingRenderer = mount();
    pendingRenderer.render();
    pendingRenderer.destroy?.();
    await flush();
    expect(container.children.length).toBe(0);

    // 重新挂载正常，样式表保持唯一
    const renderer2 = mount();
    renderer2.render();
    await flush();
    expect(container.children.length).toBe(1);
    expect(document.querySelectorAll("#openloom-fileviewer-ofd-style").length).toBe(1);
    expect(pageLabelText()).toBe("第 1 / 2 页");
    renderer2.destroy?.();
    expect(container.children.length).toBe(0);
  });
});
