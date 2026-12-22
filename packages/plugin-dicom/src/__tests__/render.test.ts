// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenderHost } from "@open-loom.com/fileviewer-core";
import { createDicomRenderer } from "../render";
import type { DicomDoc } from "../model";

interface RenderRec {
  images: Uint8ClampedArray[];
  draws: number;
}

function makeRec(): RenderRec {
  return { images: [], draws: 0 };
}

function makeCtx(rec: RenderRec): CanvasRenderingContext2D {
  const ctx: Record<string, unknown> = {
    save() {},
    restore() {},
    scale() {},
    createImageData(w: number, h: number) {
      return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
    },
    putImageData(img: { data: Uint8ClampedArray }) {
      rec.images.push(new Uint8ClampedArray(img.data));
    },
    drawImage() {
      rec.draws++;
    }
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

function makeHost(container: HTMLElement, warnings: string[] = []) {
  const controller = new AbortController();
  const host: RenderHost = {
    container,
    assets: {
      resolve: () => null,
      revokeAll: () => {}
    },
    warn: (code: string) => {
      warnings.push(code);
    },
    signal: controller.signal
  };
  return { host, controller };
}

function makeGrayDoc(overrides: Partial<DicomDoc> = {}): DicomDoc {
  return {
    format: "dicom",
    width: 2,
    height: 2,
    frames: 2,
    totalFrames: 2,
    samplesPerPixel: 1,
    photometric: "MONOCHROME2",
    bitsAllocated: 8,
    bitsStored: 8,
    pixelRepresentation: 0,
    transferSyntax: "1.2.840.10008.1.2.1",
    transferSyntaxName: "Explicit VR Little Endian",
    windowCenter: 128,
    windowWidth: 256,
    rescaleIntercept: 0,
    rescaleSlope: 1,
    source: {
      kind: "raw",
      data: Uint8Array.from([0, 128, 255, 64, 10, 20, 30, 40]),
      bytesPerSample: 1
    },
    tags: [
      { tag: "0010,0010", name: "患者姓名", vr: "PN", value: "张三" },
      { tag: "0008,0060", name: "模态", vr: "CS", value: "CT" }
    ],
    ...overrides
  };
}

function redAt(image: Uint8ClampedArray, pixel: number): number {
  return image[pixel * 4];
}

describe("dicom 渲染器", () => {
  let container: HTMLDivElement;
  let rec: RenderRec;

  beforeEach(() => {
    rec = makeRec();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function () {
      return makeCtx(rec) as unknown as CanvasRenderingContext2D;
    } as never);
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
    vi.restoreAllMocks();
  });

  it("渲染灰度原始像素与工具栏", () => {
    const doc = makeGrayDoc();
    const { host } = makeHost(container);
    const renderer = createDicomRenderer(doc, host);
    renderer.render();

    expect(container.querySelectorAll(".openloom-fileviewer-dicom")).toHaveLength(1);
    expect(container.querySelector(".openloom-fileviewer-dicom-badge")?.textContent).toBe("DICOM");
    const info = container.querySelector(".openloom-fileviewer-dicom-info")?.textContent ?? "";
    expect(info).toContain("2×2");
    expect(info).toContain("2 帧");
    expect(info).toContain("MONOCHROME2");
    expect(container.querySelector(".openloom-fileviewer-dicom-viewport canvas")).toBeTruthy();
    expect(container.querySelector(".openloom-fileviewer-dicom-frame")).toBeTruthy();
    expect(container.querySelector(".openloom-fileviewer-dicom-wc")).toBeTruthy();
    expect(container.querySelector(".openloom-fileviewer-dicom-ww")).toBeTruthy();

    expect(rec.images).toHaveLength(1);
    const img = rec.images[0];
    // wc=128 ww=256 -> lower=0；stored/256*255 四舍五入
    expect([redAt(img, 0), redAt(img, 1), redAt(img, 2), redAt(img, 3)]).toEqual([0, 128, 254, 64]);
    expect(img[3]).toBe(255);
    renderer.destroy?.();
  });

  it("窗位调整重绘并在重置后恢复", () => {
    const doc = makeGrayDoc();
    const { host } = makeHost(container);
    const renderer = createDicomRenderer(doc, host);
    renderer.render();
    const initial = rec.images[rec.images.length - 1];

    const wc = container.querySelector(".openloom-fileviewer-dicom-wc") as HTMLInputElement;
    wc.value = "0";
    wc.dispatchEvent(new Event("input"));
    expect(rec.images).toHaveLength(2);
    const changed = rec.images[1];
    expect([redAt(changed, 0), redAt(changed, 1), redAt(changed, 2), redAt(changed, 3)]).toEqual([128, 255, 255, 191]);
    expect(container.querySelector(".openloom-fileviewer-dicom-wc-value")?.textContent).toBe("0");

    const ww = container.querySelector(".openloom-fileviewer-dicom-ww") as HTMLInputElement;
    ww.value = "64";
    ww.dispatchEvent(new Event("input"));
    expect(rec.images).toHaveLength(3);
    expect(container.querySelector(".openloom-fileviewer-dicom-ww-value")?.textContent).toBe("64");

    const reset = container.querySelector(".openloom-fileviewer-dicom-window-reset") as HTMLButtonElement;
    reset.click();
    expect(container.querySelector(".openloom-fileviewer-dicom-wc") as HTMLInputElement).toBe(wc);
    expect(wc.value).toBe("128");
    expect(ww.value).toBe("256");
    const restored = rec.images[rec.images.length - 1];
    expect(Array.from(restored)).toEqual(Array.from(initial));
    renderer.destroy?.();
  });

  it("切换帧后绘制对应帧像素", () => {
    const doc = makeGrayDoc();
    const { host } = makeHost(container);
    const renderer = createDicomRenderer(doc, host);
    renderer.render();

    const select = container.querySelector(".openloom-fileviewer-dicom-frame") as HTMLSelectElement;
    expect(select.options).toHaveLength(2);
    select.value = "1";
    select.dispatchEvent(new Event("change"));
    expect(rec.images).toHaveLength(2);
    const img = rec.images[1];
    expect([redAt(img, 0), redAt(img, 1), redAt(img, 2), redAt(img, 3)]).toEqual([10, 20, 30, 40]);
    renderer.destroy?.();
  });

  it("元数据面板可展开查看标签", () => {
    const doc = makeGrayDoc();
    const { host } = makeHost(container);
    const renderer = createDicomRenderer(doc, host);
    renderer.render();

    const panel = container.querySelector(".openloom-fileviewer-dicom-meta") as HTMLDivElement;
    expect(panel.hidden).toBe(true);
    const toggle = container.querySelector(".openloom-fileviewer-dicom-meta-toggle") as HTMLButtonElement;
    toggle.click();
    expect(panel.hidden).toBe(false);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    const rows = panel.querySelectorAll("tbody tr");
    expect(rows).toHaveLength(2);
    expect(panel.textContent).toContain("0010,0010");
    expect(panel.textContent).toContain("张三");
    toggle.click();
    expect(panel.hidden).toBe(true);
    renderer.destroy?.();
  });

  it("MONOCHROME1 反相显示", () => {
    const doc = makeGrayDoc({ photometric: "MONOCHROME1", frames: 1 });
    const { host } = makeHost(container);
    const renderer = createDicomRenderer(doc, host);
    renderer.render();
    const img = rec.images[0];
    // 原始灰度 [0,128,254,64] 反相
    expect([redAt(img, 0), redAt(img, 1), redAt(img, 2), redAt(img, 3)]).toEqual([255, 127, 1, 191]);
    renderer.destroy?.();
  });

  it("无像素文档显示占位且不显示窗位控件", () => {
    const warnings: string[] = [];
    const doc = makeGrayDoc({ source: null, frames: 0, totalFrames: 0 });
    const { host } = makeHost(container, warnings);
    const renderer = createDicomRenderer(doc, host);
    renderer.render();
    expect(container.querySelector(".openloom-fileviewer-dicom-empty")?.textContent).toContain("暂无可渲染的像素数据");
    expect(container.querySelector(".openloom-fileviewer-dicom-wc")).toBeNull();
    renderer.destroy?.();
  });

  it("destroy 与宿主 abort 幂等清理，样式注入保持幂等", () => {
    const doc = makeGrayDoc({ frames: 1 });
    const first = makeHost(container);
    const renderer = createDicomRenderer(doc, first.host);
    renderer.render();
    const root = container.querySelector(".openloom-fileviewer-dicom");
    renderer.destroy?.();
    expect(container.querySelector(".openloom-fileviewer-dicom")).toBeNull();
    expect(root?.parentNode).toBeNull();
    expect(() => renderer.destroy?.()).not.toThrow();

    const second = makeHost(container);
    const renderer2 = createDicomRenderer(doc, second.host);
    renderer2.render();
    expect(container.querySelector(".openloom-fileviewer-dicom")).toBeTruthy();
    second.controller.abort();
    expect(container.querySelector(".openloom-fileviewer-dicom")).toBeNull();
    expect(() => renderer2.destroy?.()).not.toThrow();
    expect(document.querySelectorAll("#openloom-fileviewer-dicom-style")).toHaveLength(1);
  });

  it("宿主已取消时不挂载内容", () => {
    const doc = makeGrayDoc({ frames: 1 });
    const { host, controller } = makeHost(container);
    controller.abort();
    const renderer = createDicomRenderer(doc, host);
    renderer.render();
    expect(container.querySelector(".openloom-fileviewer-dicom")).toBeNull();
    renderer.destroy?.();
  });
});
