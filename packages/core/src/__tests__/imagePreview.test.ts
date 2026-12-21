// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  openImageLightbox,
  pointInQuad,
  type ImageLightboxHandle,
  type ImageLightboxOptions
} from "../render/imagePreview";

const origImgSrc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
const origImgNw = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "naturalWidth");
const origImgNh = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "naturalHeight");
const origCreateUrl = URL.createObjectURL;
const origRevokeUrl = URL.revokeObjectURL;

let imgNaturalW = 400;
let imgNaturalH = 300;
let createUrlSpy: ReturnType<typeof vi.fn>;
let revokeUrlSpy: ReturnType<typeof vi.fn>;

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
  Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", {
    configurable: true,
    get: () => imgNaturalW
  });
  Object.defineProperty(HTMLImageElement.prototype, "naturalHeight", {
    configurable: true,
    get: () => imgNaturalH
  });
}

function restoreImageStub(): void {
  if (origImgSrc) Object.defineProperty(HTMLImageElement.prototype, "src", origImgSrc);
  if (origImgNw) Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", origImgNw);
  if (origImgNh) Object.defineProperty(HTMLImageElement.prototype, "naturalHeight", origImgNh);
}

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await Promise.resolve();
  await new Promise<void>(r => setTimeout(r, 20));
}

const handles: ImageLightboxHandle[] = [];

function open(options: ImageLightboxOptions): ImageLightboxHandle {
  const h = openImageLightbox(options);
  handles.push(h);
  return h;
}

function root(): HTMLElement | null {
  return document.querySelector<HTMLElement>(".openloom-fileviewer-lightbox");
}

function frame(): HTMLElement {
  return document.querySelector<HTMLElement>(".openloom-fileviewer-lightbox-frame")!;
}

function stage(): HTMLElement {
  return document.querySelector<HTMLElement>(".openloom-fileviewer-lightbox-stage")!;
}

function zoomLabel(): string {
  return document.querySelector(".openloom-fileviewer-lightbox-zoom")?.textContent ?? "";
}

function button(label: string): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll<HTMLButtonElement>(".openloom-fileviewer-lightbox button")).find(
    b => b.textContent === label || b.getAttribute("aria-label") === label
  );
  if (!found) throw new Error(`未找到按钮：${label}`);
  return found;
}

function pressKey(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const ev = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  document.dispatchEvent(ev);
  return ev;
}

function makeTouchEvent(type: string, points: [number, number][]): Event {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  const touches = points.map(([clientX, clientY]) => ({ clientX, clientY }));
  Object.defineProperty(ev, "touches", { value: touches });
  return ev;
}

beforeEach(() => {
  imgNaturalW = 400;
  imgNaturalH = 300;
  installImageStub();
  createUrlSpy = vi.fn(() => "blob:mock-created");
  revokeUrlSpy = vi.fn();
  URL.createObjectURL = createUrlSpy as unknown as typeof URL.createObjectURL;
  URL.revokeObjectURL = revokeUrlSpy as unknown as typeof URL.revokeObjectURL;
});

afterEach(() => {
  while (handles.length) {
    const h = handles.pop()!;
    h.close();
  }
  document.querySelectorAll(".openloom-fileviewer-lightbox").forEach(n => n.remove());
  document.getElementById("openloom-fileviewer-lightbox-style")?.remove();
  restoreImageStub();
  URL.createObjectURL = origCreateUrl;
  URL.revokeObjectURL = origRevokeUrl;
  vi.restoreAllMocks();
});

describe("pointInQuad", () => {
  it("轴对齐矩形：内部点命中，外部点不命中", () => {
    const quad: [number, number][] = [
      [0, 0],
      [10, 0],
      [10, 5],
      [0, 5]
    ];
    expect(pointInQuad(quad, 5, 2.5)).toBe(true);
    expect(pointInQuad(quad, 0, 0)).toBe(true);
    expect(pointInQuad(quad, 10, 5)).toBe(true);
    expect(pointInQuad(quad, 11, 2)).toBe(false);
    expect(pointInQuad(quad, -0.1, 2)).toBe(false);
    expect(pointInQuad(quad, 5, 5.1)).toBe(false);
  });

  it("旋转/镜像后的平行四边形按基向量判定", () => {
    const diamond: [number, number][] = [
      [0, 5],
      [5, 0],
      [10, 5],
      [5, 10]
    ];
    expect(pointInQuad(diamond, 5, 5)).toBe(true);
    expect(pointInQuad(diamond, 5, 11)).toBe(false);
    expect(pointInQuad(diamond, -1, 5)).toBe(false);

    const reversed: [number, number][] = [
      [10, 5],
      [10, 0],
      [0, 0],
      [0, 5]
    ];
    expect(pointInQuad(reversed, 5, 2)).toBe(true);
    expect(pointInQuad(reversed, 12, 2)).toBe(false);
  });

  it("退化四边形或非法输入返回 false", () => {
    expect(
      pointInQuad(
        [
          [1, 1],
          [1, 1],
          [1, 1],
          [1, 1]
        ],
        1,
        1
      )
    ).toBe(false);
    expect(pointInQuad([[0, 0]] as unknown as [number, number][], 0, 0)).toBe(false);
  });
});

describe("openImageLightbox", () => {
  it("打开：注入样式、对话框语义、加载中状态；加载完成按图片尺寸 100% 显示", async () => {
    const handle = open({ source: "https://example.com/a.png", title: "图片预览 · 第 2 页" });
    const el = root()!;
    expect(el).not.toBeNull();
    expect(document.getElementById("openloom-fileviewer-lightbox-style")).not.toBeNull();
    expect(el.getAttribute("role")).toBe("dialog");
    expect(el.getAttribute("aria-modal")).toBe("true");
    expect(el.getAttribute("aria-label")).toBe("图片预览 · 第 2 页");
    expect(el.querySelector(".openloom-fileviewer-lightbox-title")?.textContent).toBe("图片预览 · 第 2 页");
    expect(el.querySelector(".openloom-fileviewer-lightbox-status")?.textContent).toBe("图片加载中…");
    expect(zoomLabel()).toBe("");

    await settle();
    expect(frame().style.width).toBe("400px");
    expect(frame().style.height).toBe("300px");
    expect(zoomLabel()).toBe("100%");
    const media = frame().querySelector<HTMLImageElement>("img.openloom-fileviewer-lightbox-media");
    expect(media).not.toBeNull();
    expect(media!.style.width).toBe("400px");
    expect(media!.style.height).toBe("300px");
    expect(frame().querySelector(".openloom-fileviewer-lightbox-status")).toBeNull();

    handle.close();
    expect(root()).toBeNull();
  });

  it("工具栏按钮与键盘快捷键：放大/缩小/适应/1:1", async () => {
    open({ source: "https://example.com/a.png" });
    await settle();

    button("放大").click();
    expect(zoomLabel()).toBe("125%");
    expect(frame().style.width).toBe("500px");
    button("放大").click();
    expect(zoomLabel()).toBe("156%");
    expect(frame().style.width).toBe("625px");
    button("缩小").click();
    expect(zoomLabel()).toBe("125%");
    button("1:1").click();
    expect(zoomLabel()).toBe("100%");
    expect(frame().style.width).toBe("400px");
    button("适应窗口").click();
    expect(zoomLabel()).toBe("100%");

    pressKey("+");
    expect(zoomLabel()).toBe("125%");
    pressKey("-");
    expect(zoomLabel()).toBe("100%");
    pressKey("+");
    pressKey("=");
    expect(zoomLabel()).toBe("156%");
    pressKey("1");
    expect(zoomLabel()).toBe("100%");
    button("放大").click();
    pressKey("0");
    expect(zoomLabel()).toBe("100%");
    // 带修饰键的快捷键不生效
    pressKey("+", { ctrlKey: true });
    expect(zoomLabel()).toBe("100%");
  });

  it("滚轮缩放并限制缩放边界", async () => {
    open({ source: "https://example.com/a.png" });
    await settle();
    const st = stage();

    const zoomIn = new WheelEvent("wheel", { deltaY: -100, clientX: 100, clientY: 80, bubbles: true, cancelable: true });
    st.dispatchEvent(zoomIn);
    expect(zoomIn.defaultPrevented).toBe(true);
    const afterIn = parseInt(frame().style.width, 10);
    expect(afterIn).toBeGreaterThan(400);
    expect(zoomLabel()).toMatch(/^\d+%$/);
    expect(parseInt(zoomLabel(), 10)).toBeGreaterThan(100);

    for (let i = 0; i < 40; i++) {
      st.dispatchEvent(new WheelEvent("wheel", { deltaY: 500, clientX: 100, clientY: 80, bubbles: true, cancelable: true }));
    }
    expect(zoomLabel()).toBe("5%");
    expect(frame().style.width).toBe("20px");

    for (let i = 0; i < 60; i++) {
      st.dispatchEvent(new WheelEvent("wheel", { deltaY: -500, clientX: 100, clientY: 80, bubbles: true, cancelable: true }));
    }
    expect(zoomLabel()).toBe("2000%");
    expect(frame().style.width).toBe("8000px");

    const zero = new WheelEvent("wheel", { deltaY: 0, clientX: 100, clientY: 80, bubbles: true, cancelable: true });
    st.dispatchEvent(zero);
    expect(zero.defaultPrevented).toBe(false);
    expect(zoomLabel()).toBe("2000%");
  });

  it("移动端双指缩放与双击切换适应/100%", async () => {
    open({ source: "https://example.com/a.png" });
    await settle();
    const st = stage();
    Object.defineProperty(st, "clientWidth", { value: 248, configurable: true });
    Object.defineProperty(st, "clientHeight", { value: 198, configurable: true });
    window.dispatchEvent(new Event("resize"));
    expect(zoomLabel()).toBe("50%");
    expect(frame().style.width).toBe("200px");
    expect(frame().style.height).toBe("150px");

    // 单指不进入缩放
    const single = makeTouchEvent("touchstart", [[10, 10]]);
    st.dispatchEvent(single);
    expect(single.defaultPrevented).toBe(false);

    // 双指距离 100 → 200：缩放 2 倍（50% → 100%）
    const start = makeTouchEvent("touchstart", [
      [10, 10],
      [110, 10]
    ]);
    st.dispatchEvent(start);
    expect(start.defaultPrevented).toBe(true);
    const move1 = makeTouchEvent("touchmove", [
      [10, 10],
      [210, 10]
    ]);
    st.dispatchEvent(move1);
    expect(move1.defaultPrevented).toBe(true);
    expect(zoomLabel()).toBe("100%");
    expect(frame().style.width).toBe("400px");

    const move2 = makeTouchEvent("touchmove", [
      [10, 10],
      [410, 10]
    ]);
    st.dispatchEvent(move2);
    expect(zoomLabel()).toBe("200%");
    expect(frame().style.width).toBe("800px");

    st.dispatchEvent(makeTouchEvent("touchend", []));
    st.dispatchEvent(
      makeTouchEvent("touchmove", [
        [10, 10],
        [110, 10]
      ])
    );
    expect(zoomLabel()).toBe("200%");

    // 双击：非 fit → 适应窗口
    st.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(zoomLabel()).toBe("50%");
    expect(frame().style.width).toBe("200px");
    // 再双击：fit → 100%
    st.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(zoomLabel()).toBe("100%");
    expect(frame().style.width).toBe("400px");
  });

  it("Escape、关闭按钮与点击空白处关闭，点击图片不关闭；onClose 幂等", async () => {
    const onClose = vi.fn();
    const handle = open({ source: "https://example.com/a.png", onClose });
    await settle();

    const img = frame().querySelector<HTMLImageElement>("img")!;
    img.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 5, clientY: 5 }));
    img.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 5, clientY: 5 }));
    expect(root()).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    // mousedown 在图片、click 落在空白区（拖拽）不关闭
    img.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 5, clientY: 5 }));
    stage().dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 5, clientY: 5 }));
    expect(root()).not.toBeNull();

    // 点击空白区关闭
    stage().dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 5, clientY: 5 }));
    stage().dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 5, clientY: 5 }));
    expect(root()).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
    handle.close();
    expect(onClose).toHaveBeenCalledTimes(1);

    // Escape 关闭
    const onClose2 = vi.fn();
    open({ source: "https://example.com/a.png", onClose: onClose2 });
    await settle();
    pressKey("Escape");
    expect(root()).toBeNull();
    expect(onClose2).toHaveBeenCalledTimes(1);

    // 关闭按钮关闭
    const onClose3 = vi.fn();
    open({ source: "https://example.com/a.png", onClose: onClose3 });
    await settle();
    button("关闭图片预览").click();
    expect(root()).toBeNull();
    expect(onClose3).toHaveBeenCalledTimes(1);
  });

  it("字节源经自建 Blob URL 加载，关闭时释放 URL，可覆盖 100% 显示尺寸", async () => {
    const data = new Uint8Array([137, 80, 78, 71]);
    const handle = open({ source: { data, mime: "image/png" } });
    await settle();
    expect(createUrlSpy).toHaveBeenCalledTimes(1);
    expect(frame().querySelector<HTMLImageElement>("img")!.src).toBe("blob:mock-created");
    expect(frame().style.width).toBe("400px");
    expect(frame().style.height).toBe("300px");
    handle.close();
    expect(revokeUrlSpy).toHaveBeenCalledTimes(1);
    expect(revokeUrlSpy).toHaveBeenCalledWith("blob:mock-created");

    // 显式宽高覆盖图片自身尺寸
    open({ source: { data, mime: "image/png", width: 160, height: 120 } });
    await settle();
    expect(frame().style.width).toBe("160px");
    expect(frame().style.height).toBe("120px");
  });

  it("加载失败时显示错误提示，且不响应缩放", async () => {
    open({ source: "https://example.com/bad.png" });
    await settle();
    const status = frame().querySelector<HTMLElement>(".openloom-fileviewer-lightbox-status");
    expect(status).not.toBeNull();
    expect(status!.className).toContain("is-error");
    expect(status!.textContent).toContain("图片加载失败");
    expect(frame().querySelector("img")).toBeNull();
    expect(zoomLabel()).toBe("");
    expect(() => button("放大").click()).not.toThrow();
    expect(zoomLabel()).toBe("");
  });

  it("单例：再次打开会先关闭旧灯箱并触发旧 onClose", async () => {
    const onClose1 = vi.fn();
    const onClose2 = vi.fn();
    const h1 = open({ source: "https://example.com/a.png", title: "第一张", onClose: onClose1 });
    await settle();
    const h2 = open({ source: "https://example.com/b.png", title: "第二张", onClose: onClose2 });
    expect(onClose1).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll(".openloom-fileviewer-lightbox")).toHaveLength(1);
    expect(root()!.querySelector(".openloom-fileviewer-lightbox-title")?.textContent).toBe("第二张");
    await settle();
    expect(frame().style.width).toBe("400px");
    h2.close();
    expect(onClose2).toHaveBeenCalledTimes(1);
    expect(root()).toBeNull();
    h1.close();
    expect(onClose1).toHaveBeenCalledTimes(1);
  });

  it("支持图片元素与画布元素作为源", async () => {
    const img = document.createElement("img");
    img.src = "https://example.com/source.png";
    open({ source: img });
    await settle();
    expect(frame().style.width).toBe("400px");
    expect(frame().querySelector("img.openloom-fileviewer-lightbox-media")).not.toBeNull();

    // 关闭后测试画布源
    document.querySelector(".openloom-fileviewer-lightbox")?.remove();
    handles.pop()?.close();

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function () {
      return { drawImage: vi.fn() } as unknown as CanvasRenderingContext2D;
    } as never);
    const canvas = document.createElement("canvas");
    canvas.width = 200;
    canvas.height = 100;
    canvas.style.width = "80px";
    canvas.style.height = "40px";
    open({ source: canvas });
    await settle();
    const media = frame().querySelector<HTMLCanvasElement>("canvas.openloom-fileviewer-lightbox-media");
    expect(media).not.toBeNull();
    expect(media!.width).toBe(200);
    expect(media!.height).toBe(100);
    expect(frame().style.width).toBe("80px");
    expect(frame().style.height).toBe("40px");
    expect(zoomLabel()).toBe("100%");
  });

  it("示例：source 为 null 等非法值显示错误", async () => {
    open({ source: null as unknown as ImageLightboxOptions["source"] });
    await settle();
    expect(frame().querySelector(".openloom-fileviewer-lightbox-status.is-error")).not.toBeNull();
  });
});
