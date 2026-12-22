// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenderHost } from "@open-loom.com/fileviewer-core";
import { createImageRenderer } from "../render";
import type { ImageDoc } from "../model";

// jsdom 无真实 TIFF/PICT/EMF/WMF 解码能力：对 core 的解码/栅格化原语做受控替身，
// 返回真实 canvas 元素（渲染器会将其挂载到 DOM）；约定数据首字节为 9 时模拟失败返回 null。
vi.mock("@open-loom.com/fileviewer-core", async importOriginal => {
  const orig = await importOriginal<typeof import("@open-loom.com/fileviewer-core")>();
  const makeCanvas = (w: number, h: number): HTMLCanvasElement => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return c;
  };
  return {
    ...orig,
    decodeTiff: (data: Uint8Array) => (data[0] === 9 ? null : { width: 2, height: 1, data: new Uint8ClampedArray(8) }),
    rasterToCanvas: (r: { width: number; height: number; data: Uint8ClampedArray }) =>
      r.width * r.height * 4 <= r.data.length ? makeCanvas(r.width, r.height) : null,
    renderPictToCanvas: (
      data: Uint8Array,
      _w: number,
      _h: number,
      opts?: { scale?: number; onWarn?: (code: string, message: string) => void }
    ) => {
      if (data[0] === 9) return null;
      opts?.onWarn?.("pict.test_warn", "PICT 存在未知操作码");
      return makeCanvas(128, 96);
    },
    renderMetafileToCanvas: (
      data: Uint8Array,
      _w: number,
      _h: number,
      opts?: { scale?: number; onWarn?: (code: string, message: string) => void }
    ) => {
      if (data[0] === 9) return null;
      opts?.onWarn?.("metafile.test_warn", "图元文件存在未知记录");
      return makeCanvas(200, 100);
    }
  };
});

const origImgSrc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
const origImgNw = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "naturalWidth");
const origImgNh = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "naturalHeight");

let imgNaturalW = 0;
let imgNaturalH = 0;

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
        if (s.includes("bad")) {
          this.onerror?.(new Event("error"));
        } else {
          (this as unknown as { __nw?: number }).__nw = imgNaturalW;
          (this as unknown as { __nh?: number }).__nh = imgNaturalH;
          this.onload?.(new Event("load"));
        }
      });
    }
  });
  Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", {
    configurable: true,
    get(this: HTMLImageElement) {
      return (this as unknown as { __nw?: number }).__nw ?? 0;
    }
  });
  Object.defineProperty(HTMLImageElement.prototype, "naturalHeight", {
    configurable: true,
    get(this: HTMLImageElement) {
      return (this as unknown as { __nh?: number }).__nh ?? 0;
    }
  });
}

function restoreImageStub(): void {
  if (origImgSrc) Object.defineProperty(HTMLImageElement.prototype, "src", origImgSrc);
  if (origImgNw) Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", origImgNw);
  if (origImgNh) Object.defineProperty(HTMLImageElement.prototype, "naturalHeight", origImgNh);
}

function makeHost(container: HTMLElement, warnings: string[] = [], opts: { noUrl?: boolean } = {}): RenderHost {
  const ac = new AbortController();
  return {
    container,
    assets: {
      resolve: (data: Uint8Array) => (opts.noUrl ? "" : data[0] === 1 ? "blob:mock-bad" : "blob:mock-ok"),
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

function pngDoc(overrides: Partial<ImageDoc> = {}): ImageDoc {
  return {
    format: "png",
    mime: "image/png",
    width: 120,
    height: 80,
    data: new Uint8Array([137, 80]),
    ...overrides
  };
}

describe("image 渲染器", () => {
  let container: HTMLElement;

  beforeEach(() => {
    imgNaturalW = 120;
    imgNaturalH = 80;
    installImageStub();
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    restoreImageStub();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    container.remove();
  });

  function info(): HTMLElement {
    return container.querySelector(".openloom-fileviewer-image-info") as HTMLElement;
  }
  function frame(): HTMLElement {
    return container.querySelector(".openloom-fileviewer-image-frame") as HTMLElement;
  }
  function media(): HTMLElement | null {
    return container.querySelector(".openloom-fileviewer-image-media") as HTMLElement | null;
  }
  function zoomSel(): HTMLSelectElement {
    return container.querySelector("select") as HTMLSelectElement;
  }
  function rotateButton(): HTMLButtonElement {
    const btn = Array.from(container.querySelectorAll("button")).find(b => b.textContent === "旋转 90°");
    if (!btn) throw new Error("未找到旋转按钮");
    return btn;
  }

  it("PNG 原生加载：加载态、信息栏、缩放选项、旋转按钮、提示与样式表", async () => {
    const warnings: string[] = [];
    const renderer = createImageRenderer(pngDoc(), makeHost(container, warnings));

    // 创建后同步处于加载态
    expect(container.textContent).toContain("图片加载中…");
    expect(document.getElementById("openloom-fileviewer-image-style")).toBeTruthy();

    renderer.render();
    await flush();

    expect(info().textContent).toBe("PNG · 120 × 80");
    const sel = zoomSel();
    expect(sel.getAttribute("aria-label")).toBe("缩放比例");
    // PC 端未超出渲染区域 1.5 倍时默认 100%（jsdom 下无布局尺寸）
    expect(sel.value).toBe("1");
    expect(Array.from(sel.options).map(o => o.textContent)).toEqual([
      "适应窗口",
      "25%",
      "50%",
      "75%",
      "100%",
      "150%",
      "200%",
      "300%",
      "400%"
    ]);
    expect(container.querySelectorAll("button")).toHaveLength(1);
    expect(rotateButton().textContent).toBe("旋转 90°");
    expect(container.querySelector(".openloom-fileviewer-image-hint")?.textContent).toBe(
      "双击切换适应 / 100% · 滚轮/双指缩放 · +/- 缩放 · R 旋转"
    );

    // 加载完成后 loading 文案被媒体元素替换
    expect(container.querySelector(".openloom-fileviewer-image-status")).toBeNull();
    const fr = frame();
    expect(fr.style.width).toBe("120px");
    expect(fr.style.height).toBe("80px");
    const m = media();
    expect(m).toBeTruthy();
    expect(m!.tagName).toBe("IMG");
    expect((m as HTMLImageElement).alt).toBe("");
    expect(m!.style.width).toBe("120px");
    expect(m!.style.height).toBe("80px");
    expect(m!.style.transform).toBe("translate(-50%, -50%) rotate(0deg)");
    expect(warnings).toEqual([]);

    renderer.destroy?.();
  });

  it("缩放选择、键盘 +/-/0/1/R、双击与旋转按钮同步布局", async () => {
    const renderer = createImageRenderer(pngDoc(), makeHost(container));
    renderer.render();
    await flush();

    const sel = zoomSel();
    sel.value = "2";
    sel.dispatchEvent(new Event("change"));
    expect(frame().style.width).toBe("240px");
    expect(frame().style.height).toBe("160px");
    expect(media()!.style.width).toBe("240px");
    expect(media()!.style.height).toBe("160px");

    // 旋转按钮：media 尺寸保持缩放后尺寸，frame 宽高互换
    rotateButton().click();
    expect(frame().style.width).toBe("160px");
    expect(frame().style.height).toBe("240px");
    expect(media()!.style.width).toBe("240px");
    expect(media()!.style.height).toBe("160px");
    expect(media()!.style.transform).toBe("translate(-50%, -50%) rotate(90deg)");
    rotateButton().click();
    rotateButton().click();
    rotateButton().click();
    expect(media()!.style.transform).toBe("translate(-50%, -50%) rotate(0deg)");

    // 键盘 +：200% → 300%
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "+", cancelable: true }));
    expect(sel.value).toBe("3");
    expect(frame().style.width).toBe("360px");
    // 键盘 -：300% → 200%
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "-", cancelable: true }));
    expect(sel.value).toBe("2");
    // 0：适应窗口
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "0", cancelable: true }));
    expect(sel.value).toBe("fit");
    expect(frame().style.width).toBe("120px");
    // = 等价于 +：适应时 100% → 150%
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "=", cancelable: true }));
    expect(sel.value).toBe("1.5");
    expect(frame().style.width).toBe("180px");
    // 1：100%
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "1", cancelable: true }));
    expect(sel.value).toBe("1");
    expect(frame().style.width).toBe("120px");
    // R：旋转
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "R", cancelable: true }));
    expect(media()!.style.transform).toBe("translate(-50%, -50%) rotate(90deg)");

    // 双击切换适应 / 100%
    sel.value = "2";
    sel.dispatchEvent(new Event("change"));
    const scroll = container.querySelector(".openloom-fileviewer-image-scroll") as HTMLElement;
    scroll.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(sel.value).toBe("fit");
    scroll.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(sel.value).toBe("1");

    // 焦点在 INPUT 上时键盘缩放被忽略
    sel.value = "1";
    sel.dispatchEvent(new Event("change"));
    const input = document.createElement("input");
    container.appendChild(input);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "+", bubbles: true }));
    expect(sel.value).toBe("1");

    renderer.destroy?.();
  });

  it("TIFF 经 decodeTiff + rasterToCanvas 同步显示，失败降级为错误文案", () => {
    const warnings: string[] = [];
    const ok = createImageRenderer(
      { format: "tiff", mime: "image/tiff", width: 2, height: 1, data: new Uint8Array([5]) },
      makeHost(container, warnings)
    );
    ok.render();
    expect(info().textContent).toBe("TIFF · 2 × 1");
    const m = media() as unknown as HTMLCanvasElement;
    expect(m).toBeTruthy();
    expect(m.tagName).toBe("CANVAS");
    expect(m.width).toBe(2);
    expect(m.height).toBe(1);
    expect(frame().style.width).toBe("2px");
    expect(frame().style.height).toBe("1px");
    expect(warnings).toEqual([]);
    ok.destroy?.();

    const badWarnings: string[] = [];
    const bad = createImageRenderer(
      { format: "tiff", mime: "image/tiff", width: 2, height: 1, data: new Uint8Array([9]) },
      makeHost(container, badWarnings)
    );
    bad.render();
    const status = container.querySelector(".openloom-fileviewer-image-status.is-error") as HTMLElement;
    expect(status).toBeTruthy();
    expect(status.textContent).toBe("TIFF 图片解码失败：数据可能已损坏或使用了不支持的压缩方式");
    expect(badWarnings).toEqual(["image.decode"]);
    bad.destroy?.();
  });

  it("PICT 经 renderPictToCanvas 渲染并转发告警，失败降级为错误文案", () => {
    const warnings: string[] = [];
    const ok = createImageRenderer(
      { format: "pict", mime: "image/x-pict", width: 118, height: 60, data: new Uint8Array([3]) },
      makeHost(container, warnings)
    );
    ok.render();
    expect(info().textContent).toBe("PICT · 118 × 60");
    const m = media() as unknown as HTMLCanvasElement;
    expect(m.tagName).toBe("CANVAS");
    expect(m.width).toBe(128);
    expect(m.height).toBe(96);
    // 布局尺寸取解析尺寸（118×60）而非 canvas 像素尺寸
    expect(frame().style.width).toBe("118px");
    expect(frame().style.height).toBe("60px");
    expect(warnings).toEqual(["pict.test_warn"]);
    ok.destroy?.();

    const badWarnings: string[] = [];
    const bad = createImageRenderer(
      { format: "pict", mime: "image/x-pict", width: 118, height: 60, data: new Uint8Array([9]) },
      makeHost(container, badWarnings)
    );
    bad.render();
    const status = container.querySelector(".openloom-fileviewer-image-status.is-error") as HTMLElement;
    expect(status.textContent).toBe("PICT 图片解析失败：数据可能已损坏");
    expect(badWarnings).toEqual(["image.decode"]);
    bad.destroy?.();
  });

  it("EMF / WMF 经 renderMetafileToCanvas 渲染并转发告警，失败降级为错误文案", () => {
    const warnings: string[] = [];
    const emf = createImageRenderer(
      { format: "emf", mime: "image/x-emf", width: 200, height: 100, data: new Uint8Array([1]) },
      makeHost(container, warnings)
    );
    emf.render();
    expect(info().textContent).toBe("EMF · 200 × 100");
    expect(media()!.tagName).toBe("CANVAS");
    expect(frame().style.width).toBe("200px");
    expect(frame().style.height).toBe("100px");
    expect(warnings).toEqual(["metafile.test_warn"]);
    emf.destroy?.();

    const badWarnings: string[] = [];
    const wmf = createImageRenderer(
      { format: "wmf", mime: "image/x-wmf", width: 144, height: 72, data: new Uint8Array([9]) },
      makeHost(container, badWarnings)
    );
    wmf.render();
    const status = container.querySelector(".openloom-fileviewer-image-status.is-error") as HTMLElement;
    expect(status.textContent).toBe("WMF 图片解析失败：数据可能已损坏");
    expect(badWarnings).toEqual(["image.decode"]);
    wmf.destroy?.();
  });

  it("PSD / TGA 经本包解码器 + rasterToCanvas 同步显示，失败降级为错误文案", () => {
    const tga = new Uint8Array(18 + 12);
    const tdv = new DataView(tga.buffer);
    tga[2] = 2;
    tdv.setUint16(12, 2, true);
    tdv.setUint16(14, 2, true);
    tga[16] = 24;
    tga[17] = 0x20;
    const warnings: string[] = [];
    const okTga = createImageRenderer(
      { format: "tga", mime: "image/x-tga", width: 2, height: 2, data: tga },
      makeHost(container, warnings)
    );
    okTga.render();
    expect(info().textContent).toBe("TGA · 2 × 2");
    const tm = media() as unknown as HTMLCanvasElement;
    expect(tm.tagName).toBe("CANVAS");
    expect(tm.width).toBe(2);
    expect(tm.height).toBe(2);
    expect(frame().style.width).toBe("2px");
    expect(warnings).toEqual([]);
    okTga.destroy?.();

    const psd = new Uint8Array(43);
    psd.set([0x38, 0x42, 0x50, 0x53], 0);
    const pdv = new DataView(psd.buffer);
    pdv.setUint16(4, 1);
    pdv.setUint16(12, 3);
    pdv.setUint32(14, 1);
    pdv.setUint32(18, 1);
    pdv.setUint16(22, 8);
    pdv.setUint16(24, 3);
    const okPsd = createImageRenderer(
      { format: "psd", mime: "image/vnd.adobe.photoshop", width: 1, height: 1, data: psd },
      makeHost(container, warnings)
    );
    okPsd.render();
    expect(info().textContent).toBe("PSD · 1 × 1");
    expect(media()!.tagName).toBe("CANVAS");
    okPsd.destroy?.();

    const badWarnings: string[] = [];
    const badPsd = createImageRenderer(
      { format: "psd", mime: "image/vnd.adobe.photoshop", width: 1, height: 1, data: new Uint8Array([9, 9, 9, 9]) },
      makeHost(container, badWarnings)
    );
    badPsd.render();
    const status = container.querySelector(".openloom-fileviewer-image-status.is-error") as HTMLElement;
    expect(status.textContent).toBe("PSD 图片解码失败：仅支持 8/16 位 RGB、灰度、CMYK 合成图（不支持 ZIP 压缩的合成图）");
    expect(badWarnings).toEqual(["image.decode"]);
    badPsd.destroy?.();

    const badTgaWarnings: string[] = [];
    const badTga = createImageRenderer(
      { format: "tga", mime: "image/x-tga", width: 2, height: 2, data: new Uint8Array([9, 9, 9, 9]) },
      makeHost(container, badTgaWarnings)
    );
    badTga.render();
    const statusTga = container.querySelector(".openloom-fileviewer-image-status.is-error") as HTMLElement;
    expect(statusTga.textContent).toBe("TGA 图片解码失败：数据可能已损坏或使用了不支持的像素类型");
    expect(badTgaWarnings).toEqual(["image.decode"]);
    badTga.destroy?.();
  });

  it("原生图片加载失败与无法创建地址时降级为错误文案并告警 image.decode", async () => {
    const warnings: string[] = [];
    const broken = createImageRenderer(
      pngDoc({ data: new Uint8Array([1, 2]) }),
      makeHost(container, warnings)
    );
    broken.render();
    await flush();
    const status = container.querySelector(".openloom-fileviewer-image-status.is-error") as HTMLElement;
    expect(status).toBeTruthy();
    expect(status.textContent).toBe("图片解码失败（PNG）：数据可能已损坏，或当前浏览器不支持该图片格式");
    expect(media()).toBeNull();
    expect(warnings).toEqual(["image.decode"]);
    broken.destroy?.();

    const noUrlWarnings: string[] = [];
    const noUrl = createImageRenderer(pngDoc(), makeHost(container, noUrlWarnings, { noUrl: true }));
    noUrl.render();
    const statusNoUrl = container.querySelector(".openloom-fileviewer-image-status.is-error") as HTMLElement;
    expect(statusNoUrl.textContent).toBe("当前环境无法创建图片地址，无法显示图片");
    expect(noUrlWarnings).toEqual(["image.decode"]);
    noUrl.destroy?.();
  });

  it("鼠标滚轮缩放：以 100% 为基准放大/缩小，并支持键盘复位", async () => {
    const renderer = createImageRenderer(pngDoc(), makeHost(container));
    renderer.render();
    await flush();

    const scroll = container.querySelector(".openloom-fileviewer-image-scroll") as HTMLElement;
    const sel = zoomSel();
    // PC 端且无布局尺寸时默认 100%（fitZoom 在无布局尺寸下也返回 1）
    expect(sel.value).toBe("1");
    expect(frame().style.width).toBe("120px");

    // 向上滚轮：放大到约 122%
    scroll.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, clientX: 50, clientY: 40, bubbles: true, cancelable: true }));
    expect(sel.value).not.toBe("fit");
    expect(Number(frame().style.width.replace("px", ""))).toBeGreaterThan(120);
    expect(sel.options[sel.selectedIndex]?.textContent).toMatch(/^\d+%$/);

    // 向下滚轮：缩小
    const zoomedWidth = Number(frame().style.width.replace("px", ""));
    scroll.dispatchEvent(new WheelEvent("wheel", { deltaY: 200, clientX: 50, clientY: 40, bubbles: true, cancelable: true }));
    expect(Number(frame().style.width.replace("px", ""))).toBeLessThan(zoomedWidth);

    // 单次大幅滚动受最大倍率约束，不会无限缩小
    for (let i = 0; i < 30; i++) {
      scroll.dispatchEvent(new WheelEvent("wheel", { deltaY: 500, bubbles: true, cancelable: true }));
    }
    expect(Number(frame().style.width.replace("px", ""))).toBeGreaterThanOrEqual(6);

    // 自定义比例不在预设中时，缩放选择框仍正确显示百分比
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "1", cancelable: true }));
    expect(sel.value).toBe("1");
    expect(frame().style.width).toBe("120px");

    renderer.destroy?.();
  });

  it("移动端双指缩放：按两指距离比例缩放并在松开后结束", async () => {
    const renderer = createImageRenderer(pngDoc(), makeHost(container));
    renderer.render();
    await flush();

    const scroll = container.querySelector(".openloom-fileviewer-image-scroll") as HTMLElement;
    const sel = zoomSel();
    const touchEv = (type: string, touches: Array<{ clientX: number; clientY: number }>): Event => {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(ev, "touches", { value: touches });
      return ev;
    };

    // 初始两指距离 100，张开到 200 → 2 倍
    scroll.dispatchEvent(touchEv("touchstart", [{ clientX: 100, clientY: 100 }, { clientX: 100, clientY: 200 }]));
    const move = touchEv("touchmove", [{ clientX: 100, clientY: 150 }, { clientX: 100, clientY: 350 }]);
    scroll.dispatchEvent(move);
    expect(move.defaultPrevented).toBe(true);
    expect(sel.value).toBe("2");
    expect(frame().style.width).toBe("240px");
    expect(frame().style.height).toBe("160px");

    // 继续张开到 400 → 4 倍
    scroll.dispatchEvent(touchEv("touchmove", [{ clientX: 100, clientY: 50 }, { clientX: 100, clientY: 450 }]));
    expect(sel.value).toBe("4");
    expect(frame().style.width).toBe("480px");

    // 松开后不再响应触摸移动
    scroll.dispatchEvent(touchEv("touchend", []));
    scroll.dispatchEvent(touchEv("touchmove", [{ clientX: 100, clientY: 50 }, { clientX: 100, clientY: 450 }]));
    expect(sel.value).toBe("4");

    // 单指触摸不触发缩放，也不阻止默认滚动
    const singleStart = touchEv("touchstart", [{ clientX: 100, clientY: 100 }]);
    scroll.dispatchEvent(singleStart);
    expect(singleStart.defaultPrevented).toBe(false);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "0", cancelable: true }));
    expect(sel.value).toBe("fit");

    renderer.destroy?.();
  });

  it("默认缩放：PC 小图保持 100%，超大图与移动端默认适应窗口，尺寸就绪后补判", async () => {
    // PC 端无布局尺寸时不锁定默认值，保持 100%
    const r1 = createImageRenderer(pngDoc(), makeHost(container));
    const scroll1 = container.querySelector(".openloom-fileviewer-image-scroll") as HTMLElement;
    r1.render();
    await flush();
    expect(zoomSel().value).toBe("1");
    expect(frame().style.width).toBe("120px");

    // 尺寸就绪后，100% 下图片宽 120 超过可用宽 68 的 1.5 倍 → 自动改为适应窗口
    Object.defineProperty(scroll1, "clientWidth", { value: 100, configurable: true });
    Object.defineProperty(scroll1, "clientHeight", { value: 100, configurable: true });
    window.dispatchEvent(new Event("resize"));
    expect(zoomSel().value).toBe("fit");
    expect(frame().style.width).toBe("68px");
    expect(frame().style.height).toBe("45px");
    r1.destroy?.();

    // PC 端渲染区域足够大时保持 100%
    const c2 = document.createElement("div");
    document.body.appendChild(c2);
    const r2 = createImageRenderer(pngDoc(), makeHost(c2));
    const scroll2 = c2.querySelector(".openloom-fileviewer-image-scroll") as HTMLElement;
    Object.defineProperty(scroll2, "clientWidth", { value: 2000, configurable: true });
    Object.defineProperty(scroll2, "clientHeight", { value: 2000, configurable: true });
    r2.render();
    await flush();
    expect((c2.querySelector("select") as HTMLSelectElement).value).toBe("1");
    expect((c2.querySelector(".openloom-fileviewer-image-frame") as HTMLElement).style.width).toBe("120px");
    r2.destroy?.();

    // 移动端即使无可用尺寸也默认适应窗口
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({ matches: true, media: query }))
    );
    const c3 = document.createElement("div");
    document.body.appendChild(c3);
    const r3 = createImageRenderer(pngDoc(), makeHost(c3));
    r3.render();
    await flush();
    expect((c3.querySelector("select") as HTMLSelectElement).value).toBe("fit");
    r3.destroy?.();
    c2.remove();
    c3.remove();
  });

  it("destroy 清理 DOM 并解绑键盘监听，重复调用无副作用", async () => {
    const renderer = createImageRenderer(pngDoc(), makeHost(container));
    renderer.render();
    await flush();
    expect(media()).toBeTruthy();

    renderer.destroy?.();
    expect(container.innerHTML).toBe("");
    expect(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "r" }))).not.toThrow();
    expect(() => renderer.destroy?.()).not.toThrow();
  });
});
