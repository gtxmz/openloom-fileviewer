// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenderHost } from "@open-loom.com/fileviewer-core";
import { createSlideRenderer } from "../render";
import type { SlideDeckDoc } from "../model";

// jsdom 无真实 canvas 2D 上下文：对 core 新增的矢量/栅格解码原语做受控替身，
// 用带 width/height 的伪 canvas 验证 canvas 源绘制与裁剪路径；其余导出保持原实现。
// 约定：资产数据首字节为 9 时模拟解码失败，返回 null。
// 仅在测试中接管灯箱出口，验证双击图片区域的命中与调用参数
const lightboxMock = vi.hoisted(() => vi.fn());

vi.mock("@open-loom.com/fileviewer-core", async importOriginal => {
  const orig = await importOriginal<typeof import("@open-loom.com/fileviewer-core")>();
  return {
    ...orig,
    openImageLightbox: lightboxMock,
    parseMetafile: (data: Uint8Array) =>
      data[0] === 9 ? null : { kind: data[0] === 1 ? "emf" : "wmf", width: 200, height: 100, commands: [], unknownRecords: 0 },
    renderMetafileToCanvas: (
      data: Uint8Array,
      _w: number,
      _h: number,
      opts?: { scale?: number; onWarn?: (code: string, message: string) => void }
    ) => {
      if (data[0] === 9) return null;
      opts?.onWarn?.("slide.metafile", "矢量图存在未知记录");
      return { width: 200, height: 100 } as unknown as HTMLCanvasElement;
    },
    decodeTiff: (data: Uint8Array) =>
      data[0] === 9 ? null : { width: 2, height: 1, data: new Uint8ClampedArray(8) },
    decodeBmp: (data: Uint8Array) =>
      data[0] === 9 ? null : { width: 4, height: 2, data: new Uint8ClampedArray(32) },
    rasterToCanvas: (r: { width: number; height: number }) =>
      ({ width: r.width, height: r.height }) as unknown as HTMLCanvasElement,
    // 与 core 约定接口一致：PICT 渲染为离屏 canvas；数据首字节为 9 时模拟渲染失败返回 null
    renderPictToCanvas: (
      data: Uint8Array,
      _w: number,
      _h: number,
      opts?: { scale?: number; onWarn?: (code: string, message: string) => void }
    ) => {
      if (data[0] === 9) return null;
      opts?.onWarn?.("slide.pict", "PICT 存在未知操作码");
      return { width: 128, height: 96 } as unknown as HTMLCanvasElement;
    }
  };
});

interface CtxRec {
  texts: string[];
  textPos: { text: string; x: number; y: number; color: string }[];
  images: unknown[][];
  fillRects: { fill: string; w: number; h: number }[];
  /** 每次 fillText 时的 canvas 阴影状态快照 */
  textShadows: { text: string; blur: number; ox: number; oy: number; color: string }[];
  /** canvas 阴影属性赋值序列（验证 outerShdw / glow / innerShdw 与状态恢复） */
  shadowSets: { prop: string; value: unknown }[];
  /** 变换调用序列（验证 vert270 的 translate + rotate） */
  transforms: { op: string; a: number; b: number }[];
  /** clip() 调用次数（验证文本不再按形状路径裁剪） */
  clips: number;
  /** 每次 fillText 时的累积变换矩阵（验证组缩放 / flip 不作用于文字） */
  textMatrices: { a: number; b: number; c: number; d: number; e: number; f: number }[];
  /** 每次 fillText 时的字体（验证 latin/ea 按字符选区） */
  textFonts: { text: string; font: string }[];
  /** 每次设置 ctx.lineWidth 的值（验证组缩放下线宽反算） */
  lineWidths: number[];
}

let rec: CtxRec;

function makeCtx(record: CtxRec): CanvasRenderingContext2D {
  const store: Record<string, unknown> = {
    fillStyle: "#000000",
    strokeStyle: "#000000",
    lineWidth: 1,
    globalAlpha: 1,
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    shadowBlur: 0,
    shadowColor: "rgba(0,0,0,0)",
    shadowOffsetX: 0,
    shadowOffsetY: 0
  };
  let mat = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const matStack: typeof mat[] = [];
  const ctx = new Proxy(store, {
    get(t, prop: string) {
      if (prop in t) return t[prop];
      if (prop === "save") return () => matStack.push({ ...mat });
      if (prop === "restore") return () => {
        const p = matStack.pop();
        if (p) mat = p;
      };
      if (prop === "scale") return (sx: number, sy: number) => {
        mat = { ...mat, a: mat.a * sx, b: mat.b * sx, c: mat.c * sy, d: mat.d * sy };
      };
      if (prop === "transform") return (a: number, b: number, c: number, d: number, e: number, f: number) => {
        const m = mat;
        mat = {
          a: m.a * a + m.c * b,
          b: m.b * a + m.d * b,
          c: m.a * c + m.c * d,
          d: m.b * c + m.d * d,
          e: m.a * e + m.c * f + m.e,
          f: m.b * e + m.d * f + m.f
        };
      };
      if (prop === "clip") return () => {
        record.clips++;
      };
      if (prop === "measureText") return (s: string) => {
        const str = String(s);
        const width = Math.max(1, Array.from(str).length) * 8;
        const px = parseFloat(/([\d.]+)px/.exec(String(t.font))?.[1] ?? "0") || 0;
        // 简化字形度量：汉字类 0.8em 上伸 / 0.1em 下伸；方块符号（■）重心偏低（同 0.46em/0）
        const box = str === "■";
        return {
          width,
          actualBoundingBoxAscent: px * (box ? 0.46 : 0.8),
          actualBoundingBoxDescent: px * (box ? 0 : 0.1)
        };
      };
      if (prop === "fillText") {
        return (text: unknown, x: unknown, y: unknown) => {
          record.texts.push(String(text));
          record.textPos.push({ text: String(text), x: Number(x), y: Number(y), color: String(t.fillStyle) });
          record.textMatrices.push({ ...mat });
          record.textFonts.push({ text: String(text), font: String(t.font) });
          record.textShadows.push({
            text: String(text),
            blur: Number(t.shadowBlur),
            ox: Number(t.shadowOffsetX),
            oy: Number(t.shadowOffsetY),
            color: String(t.shadowColor)
          });
        };
      }
      if (prop === "fillRect") {
        return (_x: number, _y: number, w: number, h: number) => {
          record.fillRects.push({ fill: String(t.fillStyle), w, h });
        };
      }
      if (prop === "drawImage") {
        return (...args: unknown[]) => {
          record.images.push(args);
        };
      }
      if (prop === "translate") {
        return (x: number, y: number) => {
          record.transforms.push({ op: "translate", a: Number(x), b: Number(y) });
          mat = { ...mat, e: mat.e + mat.a * x + mat.c * y, f: mat.f + mat.b * x + mat.d * y };
        };
      }
      if (prop === "rotate") {
        return (angle: number) => {
          record.transforms.push({ op: "rotate", a: Number(angle), b: 0 });
          const cos = Math.cos(angle);
          const sin = Math.sin(angle);
          const m = mat;
          mat = {
            a: m.a * cos + m.c * sin,
            b: m.b * cos + m.d * sin,
            c: -m.a * sin + m.c * cos,
            d: -m.b * sin + m.d * cos,
            e: m.e,
            f: m.f
          };
        };
      }
      if (prop === "createLinearGradient") return () => ({ addColorStop() {} });
      if (prop === "getLineDash") return () => [];
      if (prop === "setLineDash") return () => {};
      return () => {};
    },
    set(t, prop: string, value) {
      t[prop] = value;
      if (prop === "shadowBlur" || prop === "shadowColor" || prop === "shadowOffsetX" || prop === "shadowOffsetY") {
        record.shadowSets.push({ prop, value });
      }
      if (prop === "lineWidth") {
        record.lineWidths.push(Number(value));
      }
      return true;
    }
  });
  return ctx as unknown as CanvasRenderingContext2D;
}

class MockImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  naturalWidth = 100;
  naturalHeight = 50;
  width = 100;
  height = 50;
  private _src = "";
  set src(v: string) {
    this._src = v;
    queueMicrotask(() => {
      if (v.includes("bad")) this.onerror?.();
      else this.onload?.();
    });
  }
  get src(): string {
    return this._src;
  }
}

function makeHost(container: HTMLElement, warnings: string[] = [], options: { hideHiddenPages?: boolean } = {}): RenderHost {
  const ac = new AbortController();
  return {
    container,
    assets: {
      resolve: (data: Uint8Array) => (data[0] === 1 ? "blob:mock-bad" : "blob:mock-ok"),
      revokeAll: () => {}
    },
    warn: (code: string) => {
      warnings.push(code);
    },
    ...(options.hideHiddenPages !== undefined ? { hideHiddenPages: options.hideHiddenPages } : {}),
    signal: ac.signal
  };
}

function makeDoc(): SlideDeckDoc {
  return {
    format: "pptx",
    width: 640,
    height: 360,
    assets: {
      img1: { data: new Uint8Array([137, 80]), mime: "image/png" },
      imgBad: { data: new Uint8Array([1]), mime: "image/png" }
    },
    pages: [
      {
        width: 640,
        height: 360,
        background: "#FFFFFF",
        elements: [
          {
            kind: "shape",
            id: "s1",
            x: 40,
            y: 40,
            w: 560,
            h: 80,
            preset: "rect",
            fill: "#112233",
            text: {
              anchor: "middle",
              paragraphs: [
                { runs: [{ text: "幻灯片标题", sizePt: 24, bold: true, color: "#FFFFFF" }], align: "center" },
                {
                  runs: [
                    { text: "要点一", sizePt: 16, color: "#222222" },
                    { text: "高亮", sizePt: 16, bold: true, color: "#AA0000", highlight: "#FFFF00", underline: true, strike: true }
                  ],
                  bullet: true,
                  bulletChar: "•"
                }
              ]
            }
          },
          { kind: "shape", id: "s2", x: 10, y: 10, w: 50, h: 20, preset: "mysteryShape", fill: "#FF0000" },
          { kind: "image", id: "img1", x: 20, y: 30, w: 100, h: 50, asset: "img1", crop: { l: 0.1, t: 0, r: 0.2, b: 0 } },
          { kind: "image", id: "img2", x: 200, y: 30, w: 60, h: 40, asset: "imgBad" },
          { kind: "placeholder", id: "ph1", x: 300, y: 260, w: 200, h: 60, label: "[图表暂不支持预览]" }
        ]
      },
      {
        width: 640,
        height: 360,
        backgroundGradient: { from: "#102030", to: "#405060", angleDeg: 180 },
        elements: [
          {
            kind: "shape",
            id: "s3",
            x: 20,
            y: 20,
            w: 300,
            h: 60,
            preset: "roundRect",
            fill: "#22AA66",
            text: { paragraphs: [{ runs: [{ text: "第二页内容", sizePt: 18 }] }] }
          },
          {
            kind: "table",
            id: "t1",
            x: 20,
            y: 100,
            w: 300,
            h: 80,
            colWidths: [100, 200],
            rows: [
              {
                height: 40,
                cells: [
                  {
                    colSpan: 2,
                    rowSpan: 1,
                    fill: "#3366FF",
                    text: { paragraphs: [{ runs: [{ text: "表头", sizePt: 12, color: "#FFFFFF" }] }] }
                  },
                  { colSpan: 1, rowSpan: 1, covered: true }
                ]
              },
              {
                height: 40,
                cells: [
                  { colSpan: 1, rowSpan: 1, text: { paragraphs: [{ runs: [{ text: "甲", sizePt: 12 }] }] } },
                  { colSpan: 1, rowSpan: 1, text: { paragraphs: [{ runs: [{ text: "乙", sizePt: 12 }] }] } }
                ]
              }
            ]
          }
        ]
      }
    ]
  };
}

function mount(container: HTMLElement, doc: SlideDeckDoc = makeDoc(), warnings: string[] = [], options: { hideHiddenPages?: boolean } = {}) {
  const renderer = createSlideRenderer(doc, makeHost(container, warnings, options));
  return renderer;
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await new Promise<void>(r => setTimeout(r, 60));
}

function pageLabel(container: HTMLElement): string | null {
  return container.querySelector(".openloom-fileviewer-slide-page")?.textContent ?? null;
}

function hasPageTurnButtons(el: HTMLElement): boolean {
  return Array.from(el.querySelectorAll("button")).some(b => b.textContent === "上一页" || b.textContent === "下一页");
}

describe("slide 渲染器", () => {
  let container: HTMLElement;

  beforeEach(() => {
    rec = {
      texts: [],
      textPos: [],
      images: [],
      fillRects: [],
      textShadows: [],
      shadowSets: [],
      transforms: [],
      clips: 0,
      textMatrices: [],
      textFonts: [],
      lineWidths: []
    };
    vi.stubGlobal("Image", MockImage);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function () {
      return makeCtx(rec) as unknown as CanvasRenderingContext2D;
    } as never);
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    container.remove();
  });

  it("渲染标题文本、项目符号、占位标签与内联样式，并注入样式表", async () => {
    const warnings: string[] = [];
    const renderer = mount(container, makeDoc(), warnings);
    renderer.render();
    await flush();

    expect(document.getElementById("openloom-fileviewer-slide-style")).toBeTruthy();
    const text = rec.texts.join("");
    expect(text).toContain("幻灯片标题");
    expect(text).toContain("要点一");
    expect(text).toContain("•");
    expect(text).toContain("高亮");
    expect(text).toContain("[图表暂不支持预览]");
    // 高亮背景通过 fillRect 绘制
    expect(rec.fillRects.some(r => r.fill === "#FFFF00")).toBe(true);
    // 工具栏与状态
    expect(pageLabel(container)).toBe("第 1 / 2 页");
    // 连续滚动视图不再提供上一页/下一页按钮
    expect(hasPageTurnButtons(container)).toBe(false);
    expect(container.textContent).toContain("← → 翻页");
    // 未识别的预设只告警一次
    expect(warnings.filter(w => w === "slide.shape")).toHaveLength(1);

    renderer.destroy?.();
  });

  it("图片异步加载后按裁剪参数绘制，不支持图片降级为失败文案", async () => {
    const renderer = mount(container);
    renderer.render();
    await flush();

    expect(rec.images).toHaveLength(1);
    const args = rec.images[0];
    // drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh)
    expect(args).toHaveLength(9);
    expect(args[1]).toBeCloseTo(10, 5);
    expect(args[2]).toBeCloseTo(0, 5);
    expect(args[3]).toBeCloseTo(70, 5);
    expect(args[4]).toBeCloseTo(50, 5);
    expect(args[5]).toBe(20);
    expect(args[6]).toBe(30);
    expect(args[7]).toBe(100);
    expect(args[8]).toBe(50);
    expect(rec.texts.join("")).toContain("[图片加载失败]");

    renderer.destroy?.();
  });

  it("超大图片经 createImageBitmap 后台解码并降采样，销毁时关闭位图", async () => {
    class BigImage extends MockImage {
      naturalWidth = 6000;
      naturalHeight = 4000;
    }
    class FakeBitmap {
      width: number;
      height: number;
      closed = false;
      constructor(w: number, h: number) {
        this.width = w;
        this.height = h;
      }
      close() {
        this.closed = true;
      }
    }
    const calls: { opts?: ImageBitmapOptions }[] = [];
    const bitmaps: FakeBitmap[] = [];
    vi.stubGlobal("Image", BigImage);
    vi.stubGlobal("ImageBitmap", FakeBitmap);
    vi.stubGlobal("createImageBitmap", (_src: unknown, opts?: ImageBitmapOptions) => {
      calls.push({ opts });
      const bmp = new FakeBitmap(opts?.resizeWidth ?? 6000, opts?.resizeHeight ?? 4000);
      bitmaps.push(bmp);
      return Promise.resolve(bmp);
    });
    const renderer = mount(container);
    renderer.render();
    await flush();

    expect(calls).toHaveLength(1);
    expect(calls[0].opts).toMatchObject({ resizeWidth: 2560, resizeHeight: 1707, resizeQuality: "high" });
    // drawImage 使用降采样后的位图，避免主线程同步解码原始大图
    expect(rec.images).toHaveLength(1);
    expect(rec.images[0][0]).toBe(bitmaps[0]);

    renderer.destroy?.();
    expect(bitmaps[0].closed).toBe(true);
  });

  it("page.backgroundImage 图片背景铺满整页绘制", async () => {
    const doc: SlideDeckDoc = {
      format: "pptx",
      width: 640,
      height: 360,
      assets: { bg: { data: new Uint8Array([137, 80]), mime: "image/png" } },
      pages: [{ width: 640, height: 360, backgroundImage: { asset: "bg", mode: "stretch" }, elements: [] }]
    };
    const renderer = mount(container, doc);
    renderer.render();
    await flush();

    // drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh)：背景铺满整页 (0,0,640,360)
    expect(rec.images.some(a => a.length === 9 && a[5] === 0 && a[6] === 0 && a[7] === 640 && a[8] === 360)).toBe(true);

    renderer.destroy?.();
  });

  it("EMF/WMF 经 metafile canvas 同步绘制（canvas 源 9 参裁剪路径）、OLE 复用裁剪并转发告警", async () => {
    const doc: SlideDeckDoc = {
      format: "pptx",
      width: 640,
      height: 360,
      assets: {
        emf: { data: new Uint8Array([1, 0, 0, 0]), mime: "image/x-emf" },
        wmf: { data: new Uint8Array([2, 0, 0, 0]), mime: "image/x-wmf" }
      },
      pages: [
        {
          width: 640,
          height: 360,
          background: "#FFFFFF",
          elements: [
            { kind: "image", id: "e1", x: 20, y: 30, w: 100, h: 50, asset: "emf", crop: { l: 0.1, t: 0, r: 0.2, b: 0 } },
            { kind: "image", id: "e2", x: 200, y: 30, w: 60, h: 40, asset: "wmf" },
            { kind: "ole", id: "o1", x: 300, y: 30, w: 80, h: 60, asset: "emf", crop: { l: 0.5, t: 0.5, r: 0, b: 0 } }
          ]
        }
      ]
    };
    const warnings: string[] = [];
    const renderer = mount(container, doc, warnings);
    renderer.render();
    await flush();

    expect(rec.images).toHaveLength(3);
    const cropped = rec.images[0];
    // 9 参 drawImage：源为 canvas 时像素尺寸取 canvas.width/height（200x100）
    expect(cropped).toHaveLength(9);
    expect((cropped[0] as HTMLCanvasElement).width).toBe(200);
    expect((cropped[0] as HTMLCanvasElement).height).toBe(100);
    expect(cropped[1]).toBeCloseTo(20, 5);
    expect(cropped[2]).toBeCloseTo(0, 5);
    expect(cropped[3]).toBeCloseTo(140, 5);
    expect(cropped[4]).toBeCloseTo(100, 5);
    expect(cropped[5]).toBe(20);
    expect(cropped[6]).toBe(30);
    expect(cropped[7]).toBe(100);
    expect(cropped[8]).toBe(50);
    // 无裁剪走 5 参 drawImage
    const full = rec.images[1];
    expect(full).toHaveLength(5);
    expect(full[1]).toBe(200);
    expect(full[2]).toBe(30);
    expect(full[3]).toBe(60);
    expect(full[4]).toBe(40);
    // OLE 有预览资源时复用图片绘制，并透传 crop（9 参）
    const oleDraw = rec.images[2];
    expect(oleDraw).toHaveLength(9);
    expect(oleDraw[1]).toBeCloseTo(100, 5);
    expect(oleDraw[2]).toBeCloseTo(50, 5);
    expect(oleDraw[3]).toBeCloseTo(100, 5);
    expect(oleDraw[4]).toBeCloseTo(50, 5);
    expect(oleDraw[5]).toBe(300);
    expect(oleDraw[6]).toBe(30);
    expect(oleDraw[7]).toBe(80);
    expect(oleDraw[8]).toBe(60);
    // onWarn 转发到 host.warn；同一资源只解码一次（emf 被两处引用仍只告警一次）
    expect(warnings.filter(w => w === "slide.metafile")).toHaveLength(2);

    renderer.destroy?.();
  });

  it("TIFF / 裸 DIB 经栅格解码绘制；解码失败降级为 [图片加载失败]", async () => {
    const doc: SlideDeckDoc = {
      format: "pptx",
      width: 640,
      height: 360,
      assets: {
        tiff: { data: new Uint8Array([5]), mime: "image/tiff" },
        tiffBad: { data: new Uint8Array([9]), mime: "image/tiff" },
        dib: { data: new Uint8Array([6]), mime: "image/x-dib" }
      },
      pages: [
        {
          width: 640,
          height: 360,
          background: "#FFFFFF",
          elements: [
            { kind: "image", id: "t1", x: 10, y: 10, w: 40, h: 20, asset: "tiff" },
            { kind: "image", id: "t2", x: 100, y: 10, w: 40, h: 20, asset: "tiffBad" },
            { kind: "image", id: "d1", x: 200, y: 10, w: 40, h: 20, asset: "dib" }
          ]
        }
      ]
    };
    const renderer = mount(container, doc);
    renderer.render();
    await flush();

    expect(rec.images).toHaveLength(2);
    expect((rec.images[0][0] as HTMLCanvasElement).width).toBe(2);
    expect((rec.images[0][0] as HTMLCanvasElement).height).toBe(1);
    expect((rec.images[1][0] as HTMLCanvasElement).width).toBe(4);
    expect((rec.images[1][0] as HTMLCanvasElement).height).toBe(2);
    expect(rec.texts.join("")).toContain("[图片加载失败]");

    renderer.destroy?.();
  });

  it("形状图片填充引用 EMF 时以 canvas 源绘制（blipFill stretch）", async () => {
    const doc: SlideDeckDoc = {
      format: "pptx",
      width: 640,
      height: 360,
      assets: { emf: { data: new Uint8Array([1]), mime: "image/x-emf" } },
      pages: [
        {
          width: 640,
          height: 360,
          background: "#FFFFFF",
          elements: [
            { kind: "shape", id: "s1", x: 50, y: 60, w: 120, h: 80, preset: "rect", fillImage: { asset: "emf", mode: "stretch" } }
          ]
        }
      ]
    };
    const renderer = mount(container, doc);
    renderer.render();
    await flush();

    expect(rec.images).toHaveLength(1);
    const args = rec.images[0];
    expect(args).toHaveLength(9);
    // srcRect 缺省：取整幅 canvas 200x100
    expect(args[1]).toBe(0);
    expect(args[2]).toBe(0);
    expect(args[3]).toBe(200);
    expect(args[4]).toBe(100);
    expect(args[5]).toBe(50);
    expect(args[6]).toBe(60);
    expect(args[7]).toBe(120);
    expect(args[8]).toBe(80);

    renderer.destroy?.();
  });

  it("连续滚动：键盘定位页面，边界不越界", async () => {
    const renderer = mount(container);
    renderer.render();

    // 连续滚动下所有页面一次性排布并渲染
    expect(container.querySelectorAll(".openloom-fileviewer-slide-holder").length).toBe(2);
    const allText = rec.texts.join("");
    expect(allText).toContain("幻灯片标题");
    expect(allText).toContain("第二页内容");
    expect(allText).toContain("表头");
    expect(allText).toContain("甲");
    expect(allText).toContain("乙");
    // 第二页背景渐变被填充
    expect(rec.fillRects.some(r => r.w === 640 && r.h === 360)).toBe(true);

    // 多页时左下角页码角标同步显示当前页
    const badge = (): HTMLElement | null => container.querySelector(".openloom-fileviewer-page-badge");
    expect(badge()?.textContent).toBe("1 / 2");
    expect(badge()?.getAttribute("data-total")).toBe("2");
    // 第一页向前越界无变化
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
    expect(pageLabel(container)).toBe("第 1 / 2 页");

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    expect(pageLabel(container)).toBe("第 2 / 2 页");
    expect(badge()?.textContent).toBe("2 / 2");

    // 第二页继续向后无变化
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown" }));
    expect(pageLabel(container)).toBe("第 2 / 2 页");

    // PageUp 回到第一页
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "PageUp" }));
    expect(pageLabel(container)).toBe("第 1 / 2 页");

    // 空格向后，ArrowLeft 向前
    window.dispatchEvent(new KeyboardEvent("keydown", { key: " " }));
    expect(pageLabel(container)).toBe("第 2 / 2 页");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
    expect(pageLabel(container)).toBe("第 1 / 2 页");

    // 焦点在 SELECT 上时按键翻页被忽略
    const select = container.querySelector("select") as HTMLSelectElement;
    select.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(pageLabel(container)).toBe("第 1 / 2 页");

    renderer.destroy?.();
  });

  it("页码跳转：输入回车或点击跳转，越界夹取、非数字清空，单页禁用", () => {
    const renderer = mount(container);
    renderer.render();
    const input = container.querySelector<HTMLInputElement>(".openloom-fileviewer-slide-goto-input")!;
    const jumpBtn = Array.from(container.querySelectorAll("button")).find(b => b.textContent === "跳转")!;
    expect(input).not.toBeNull();
    expect(input.disabled).toBe(false);
    expect(jumpBtn.disabled).toBe(false);

    input.value = "2";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(pageLabel(container)).toBe("第 2 / 2 页");
    expect(input.value).toBe("");

    // 输入框聚焦时方向键不触发翻页
    input.value = "1";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    expect(pageLabel(container)).toBe("第 2 / 2 页");

    input.value = "99";
    jumpBtn.click();
    expect(pageLabel(container)).toBe("第 2 / 2 页");
    input.value = "0";
    jumpBtn.click();
    expect(pageLabel(container)).toBe("第 1 / 2 页");
    input.value = "abc";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(pageLabel(container)).toBe("第 1 / 2 页");
    expect(input.value).toBe("");
    renderer.destroy?.();

    const singleContainer = document.createElement("div");
    document.body.appendChild(singleContainer);
    const base = makeDoc();
    const singleRenderer = mount(singleContainer, { ...base, pages: [base.pages[0]] });
    singleRenderer.render();
    expect(singleContainer.querySelector<HTMLInputElement>(".openloom-fileviewer-slide-goto-input")?.disabled).toBe(true);
    expect(
      Array.from(singleContainer.querySelectorAll("button")).find(b => b.textContent === "跳转")?.disabled
    ).toBe(true);
    singleRenderer.destroy?.();
    singleContainer.remove();
  });

  it("图片异步加载期间仅在对应页面显示加载资源提示，加载完成后移除", async () => {
    const renderer = mount(container);
    renderer.render();
    const holders = container.querySelectorAll(".openloom-fileviewer-slide-holder");
    const loading = holders[0]?.querySelector(".openloom-fileviewer-loading-floating");
    expect(loading).toBeTruthy();
    expect(loading?.textContent).toContain("正在加载资源");
    expect(holders[1]?.querySelector(".openloom-fileviewer-loading-floating")).toBeNull();
    await flush();
    expect(container.querySelector(".openloom-fileviewer-loading-floating")).toBeNull();
    renderer.destroy?.();
  });

  it("稀疏延迟资源未取回时仅在待加载页面显示提示，不遮挡已加载页面", async () => {
    let release!: () => void;
    const lazyBytes = new Promise<Uint8Array>(resolve => {
      release = () => resolve(Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]));
    });
    const host: RenderHost = {
      container,
      assets: {
        resolve: (data: Uint8Array) => (data[0] === 1 ? "blob:mock-bad" : "blob:mock-ok"),
        revokeAll: () => {},
        load: () => lazyBytes
      },
      warn: () => {},
      signal: new AbortController().signal
    };
    const doc: SlideDeckDoc = {
      format: "pptx",
      width: 640,
      height: 360,
      assets: {
        lazyImg: { mime: "image/png", lazy: { lazy: true, container: "zip", entry: "ppt/media/a.png", mime: "image/png" } }
      },
      pages: [
        {
          width: 640,
          height: 360,
          background: "#FFFFFF",
          elements: [{ kind: "image", id: "img1", x: 20, y: 30, w: 100, h: 50, asset: "lazyImg" }]
        },
        {
          width: 640,
          height: 360,
          background: "#FFFFFF",
          elements: [{ kind: "shape", id: "s1", x: 10, y: 10, w: 100, h: 40, preset: "rect", fill: "#22AA66" }]
        }
      ]
    };
    const renderer = createSlideRenderer(doc, host);
    renderer.render();
    const holders = container.querySelectorAll(".openloom-fileviewer-slide-holder");
    const loading = holders[0]?.querySelector(".openloom-fileviewer-loading-floating");
    expect(loading?.textContent).toContain("正在加载资源");
    expect(holders[1]?.querySelector(".openloom-fileviewer-loading-floating")).toBeNull();
    release();
    await flush();
    expect(container.querySelector(".openloom-fileviewer-loading-floating")).toBeNull();
    renderer.destroy?.();
  });

  it("内嵌音视频渲染为带控制条的原生播放器并随缩放同步几何，不支持的格式保持静态降级", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockImplementation((mime: string) =>
      /^(video\/mp4|audio\/mpeg)$/.test(mime) ? "maybe" : ""
    );
    const host: RenderHost = {
      container,
      assets: {
        resolve: (data: Uint8Array, mime?: string) => `blob:mock-${mime ?? "unknown"}-${data[0]}`,
        revokeAll: () => {}
      },
      warn: () => {},
      signal: new AbortController().signal
    };
    const doc: SlideDeckDoc = {
      format: "pptx",
      width: 640,
      height: 360,
      assets: {
        vid: { data: new Uint8Array([1, 0, 0, 0]), mime: "video/mp4" },
        aud: { data: new Uint8Array([2, 0, 0, 0]), mime: "audio/mpeg" },
        bad: { data: new Uint8Array([3, 0, 0, 0]), mime: "video/x-ms-wmv" },
        poster: { data: new Uint8Array([137, 80]), mime: "image/png" }
      },
      pages: [
        {
          width: 640,
          height: 360,
          background: "#FFFFFF",
          elements: [
            { kind: "media", id: "m1", mediaKind: "video", media: "vid", poster: "poster", x: 100, y: 50, w: 320, h: 180 },
            { kind: "media", id: "m2", mediaKind: "audio", media: "aud", x: 20, y: 300, w: 40, h: 40 },
            { kind: "media", id: "m3", mediaKind: "video", media: "bad", x: 400, y: 50, w: 100, h: 60 }
          ]
        }
      ]
    };
    const renderer = createSlideRenderer(doc, host);
    renderer.render();
    await flush();

    const holder = container.querySelector(".openloom-fileviewer-slide-holder")!;
    const videoWrap = holder.querySelector<HTMLElement>(".openloom-fileviewer-slide-media-video[data-media-id='m1']");
    expect(videoWrap).not.toBeNull();
    const video = videoWrap!.querySelector("video") as HTMLVideoElement;
    expect(video).not.toBeNull();
    expect(video.controls).toBe(true);
    expect(video.preload).toBe("metadata");
    expect(video.getAttribute("controlslist")).toContain("nodownload");
    expect(video.getAttribute("playsinline")).not.toBeNull();
    expect(video.getAttribute("src")).toBe("blob:mock-video/mp4-1");
    expect(video.poster).toContain("blob:mock-image/png-137");
    expect(videoWrap!.style.width).toBe("320px");
    expect(videoWrap!.style.height).toBe("180px");
    expect(videoWrap!.style.transform).toBe("matrix(1, 0, 0, 1, 100, 50)");

    const audioWrap = holder.querySelector<HTMLElement>(".openloom-fileviewer-slide-media-audio[data-media-id='m2']");
    expect(audioWrap).not.toBeNull();
    const audio = audioWrap!.querySelector("audio") as HTMLAudioElement;
    expect(audio).not.toBeNull();
    expect(audio.controls).toBe(true);
    expect(audio.getAttribute("controlslist")).toContain("nodownload");
    expect(audio.getAttribute("src")).toBe("blob:mock-audio/mpeg-2");
    // 小尺寸音频图标按最小可操作尺寸展开
    expect(audioWrap!.style.width).toBe("240px");
    expect(audioWrap!.style.height).toBe("48px");
    // 浏览器不支持格式不创建播放器
    expect(holder.querySelector("[data-media-id='m3']")).toBeNull();

    // 缩放只更新几何变换，不重建播放器（避免打断播放）
    const select = container.querySelector<HTMLSelectElement>(".openloom-fileviewer-slide-toolbar select")!;
    select.value = "1.5";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(holder.querySelector("video")).toBe(video);
    expect(videoWrap!.style.transform).toBe("matrix(1.5, 0, 0, 1.5, 150, 75)");

    // 播放器上双击/方向键不触发图片灯箱或翻页
    lightboxMock.mockClear();
    video.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(lightboxMock).not.toHaveBeenCalled();
    const labelBefore = pageLabel(container);
    video.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(pageLabel(container)).toBe(labelBefore);

    renderer.destroy?.();
    expect(videoWrap!.isConnected).toBe(false);
  });

  it("稀疏延迟音视频按需加载：仅所在页面显示加载提示，完成后绑定播放源", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockImplementation((mime: string) =>
      mime === "video/mp4" ? "maybe" : ""
    );
    let release!: () => void;
    const pending = new Promise<Uint8Array>(resolve => {
      release = () => resolve(new Uint8Array([7, 0, 0, 0]));
    });
    const load = vi.fn(() => pending);
    const host: RenderHost = {
      container,
      assets: {
        resolve: (data: Uint8Array, mime?: string) => `blob:mock-${mime ?? "unknown"}-${data[0]}`,
        revokeAll: () => {},
        load
      },
      warn: () => {},
      signal: new AbortController().signal
    };
    const doc: SlideDeckDoc = {
      format: "pptx",
      width: 640,
      height: 360,
      assets: {
        vid: { mime: "video/mp4", lazy: { lazy: true, container: "zip", entry: "ppt/media/v.mp4", mime: "video/mp4" } }
      },
      pages: [
        {
          width: 640,
          height: 360,
          background: "#FFFFFF",
          elements: [{ kind: "media", id: "mv", mediaKind: "video", media: "vid", x: 60, y: 80, w: 280, h: 160 }]
        },
        {
          width: 640,
          height: 360,
          background: "#FFFFFF",
          elements: [{ kind: "shape", id: "s1", x: 10, y: 10, w: 100, h: 40, preset: "rect", fill: "#22AA66" }]
        }
      ]
    };
    const renderer = createSlideRenderer(doc, host);
    renderer.render();
    const holders = container.querySelectorAll(".openloom-fileviewer-slide-holder");
    expect(holders[0]?.querySelector(".openloom-fileviewer-loading-floating")?.textContent).toContain("正在加载资源");
    expect(holders[1]?.querySelector(".openloom-fileviewer-loading-floating")).toBeNull();
    const videoWrap = holders[0]?.querySelector<HTMLElement>(".openloom-fileviewer-slide-media-video");
    expect(videoWrap).not.toBeNull();
    const video = videoWrap!.querySelector("video")!;
    expect(video.getAttribute("src")).toBeNull();
    expect(videoWrap!.style.display).toBe("none");
    expect(load).toHaveBeenCalledTimes(1);

    release();
    await flush();
    expect(video.getAttribute("src")).toBe("blob:mock-video/mp4-7");
    expect(videoWrap!.style.display).toBe("");
    expect(container.querySelector(".openloom-fileviewer-loading-floating")).toBeNull();
    renderer.destroy?.();
  });

  it("无边框无样式表格不注入默认网格与底色，仅绘制文本", async () => {
    const doc: SlideDeckDoc = {
      format: "pptx",
      width: 640,
      height: 360,
      assets: {},
      pages: [
        {
          width: 640,
          height: 360,
          background: "#FFFFFF",
          elements: [
            {
              kind: "table",
              id: "tb",
              x: 40,
              y: 40,
              w: 200,
              h: 60,
              colWidths: [100, 100],
              rows: [
                {
                  height: 30,
                  cells: [
                    { colSpan: 1, rowSpan: 1, text: { paragraphs: [{ runs: [{ text: "甲", sizePt: 12, color: "#FFFFFF" }] }] } },
                    { colSpan: 1, rowSpan: 1, text: { paragraphs: [{ runs: [{ text: "乙", sizePt: 12, color: "#FFFFFF" }] }] } }
                  ]
                },
                {
                  height: 30,
                  cells: [
                    { colSpan: 1, rowSpan: 1, text: { paragraphs: [{ runs: [{ text: "丙", sizePt: 12, color: "#FFFFFF" }] }] } },
                    { colSpan: 1, rowSpan: 1, text: { paragraphs: [{ runs: [{ text: "丁", sizePt: 12, color: "#FFFFFF" }] }] } }
                  ]
                }
              ]
            }
          ]
        }
      ]
    };
    const renderer = mount(container, doc);
    renderer.render();
    await flush();
    expect(rec.texts.join("")).toContain("甲");
    expect(rec.lineWidths).toEqual([]);
    expect(rec.fillRects.every(r => !(r.w === 100 && r.h === 30))).toBe(true);
    renderer.destroy?.();
  });

  it("项目符号按 DrawingML 悬挂缩进定位：符号在 marL+indent，正文从 marL 开始", async () => {
    const doc: SlideDeckDoc = {
      format: "pptx",
      width: 640,
      height: 360,
      assets: {},
      pages: [
        {
          width: 640,
          height: 360,
          background: "#FFFFFF",
          elements: [
            {
              kind: "shape",
              id: "b1",
              x: 100,
              y: 50,
              w: 400,
              h: 80,
              preset: "rect",
              text: {
                insets: [0, 0, 0, 0],
                paragraphs: [
                  {
                    runs: [{ text: "项目", sizePt: 16, color: "#000000" }],
                    bullet: true,
                    bulletChar: "•",
                    bulletColor: "#C00000",
                    marginLeftPx: 60,
                    indentPx: -24
                  }
                ]
              }
            }
          ]
        }
      ]
    };
    const renderer = mount(container, doc);
    renderer.render();
    await flush();

    const bullet = rec.textPos.find(t => t.text === "•");
    expect(bullet).toBeTruthy();
    expect(bullet!.color).toBe("#C00000");
    expect(bullet!.x).toBeCloseTo(100 + 60 - 24, 5);
    const text = rec.textPos.find(t => t.text === "项");
    expect(text).toBeTruthy();
    expect(text!.x).toBeCloseTo(100 + 60, 5);
    // 符号字形视觉中心与首行文字视觉中心对齐（mock 中两者度量相同，故落到同一基线）
    const px = (16 * 4) / 3;
    const lh = px * 1.2;
    expect(bullet!.y).toBeCloseTo(50 + lh * 0.8, 5);
    expect(text!.y).toBeCloseTo(50 + lh * 0.8, 5);

    renderer.destroy?.();
  });

  it("映射后的方块项目符号（■）与首行文字视觉中心对齐", async () => {
    const doc: SlideDeckDoc = {
      format: "pptx",
      width: 640,
      height: 360,
      assets: {},
      pages: [
        {
          width: 640,
          height: 360,
          background: "#FFFFFF",
          elements: [
            {
              kind: "shape",
              id: "b2",
              x: 41.5,
              y: 76.45,
              w: 500,
              h: 40,
              preset: "rect",
              text: {
                insets: [0, 0, 0, 0],
                paragraphs: [
                  {
                    runs: [{ text: "中", sizePt: 12, color: "#000000" }],
                    bullet: true,
                    bulletChar: "■",
                    marginLeftPx: 30,
                    indentPx: -18
                  }
                ]
              }
            }
          ]
        }
      ]
    };
    const renderer = mount(container, doc);
    renderer.render();
    await flush();

    const bullet = rec.textPos.find(t => t.text === "■");
    expect(bullet).toBeTruthy();
    const text = rec.textPos.find(t => t.text === "中");
    expect(text).toBeTruthy();
    const px = (12 * 4) / 3;
    const lh = px * 1.2;
    // mock 度量：■ asc 0.46em / desc 0 → 视觉中心在基线上 0.23em；汉字 0.8em/0.1em → 0.35em
    expect(text!.y).toBeCloseTo(76.45 + lh * 0.8, 5);
    expect(bullet!.y).toBeCloseTo(76.45 + lh * 0.8 + 0.23 * px - 0.35 * px, 5);
    expect(bullet!.y - 0.23 * px).toBeCloseTo(text!.y - 0.35 * px, 5);

    renderer.destroy?.();
  });

  it("倍数行距下 ■ 项目符号对齐首行文字视觉中心，不贴行盒中线（第 8 页场景）", async () => {
    const doc: SlideDeckDoc = {
      format: "pptx",
      width: 640,
      height: 360,
      assets: {},
      pages: [
        {
          width: 640,
          height: 360,
          background: "#FFFFFF",
          elements: [
            {
              kind: "shape",
              id: "b3",
              x: 67.27,
              y: 90.2,
              w: 500,
              h: 80,
              preset: "rect",
              text: {
                insets: [0, 0, 0, 0],
                paragraphs: [
                  {
                    runs: [{ text: "工业发展战略规划", sizePt: 18, color: "#000000" }],
                    bullet: true,
                    bulletChar: "■",
                    lineSpacing: 1.5,
                    marginLeftPx: 30,
                    indentPx: -18
                  }
                ]
              }
            }
          ]
        }
      ]
    };
    const renderer = mount(container, doc);
    renderer.render();
    await flush();

    const bullet = rec.textPos.find(t => t.text === "■");
    const text = rec.textPos.find(t => t.text === "工");
    expect(bullet).toBeTruthy();
    expect(text).toBeTruthy();
    const px = (18 * 4) / 3;
    const lh = px * 1.2 * 1.5;
    const textBaseline = 90.2 + lh * 0.8;
    expect(text!.y).toBeCloseTo(textBaseline, 5);
    const textCenter = textBaseline - 0.35 * px;
    const bulletCenter = bullet!.y - 0.23 * px;
    expect(bulletCenter).toBeCloseTo(textCenter, 5);
    // 不再对齐行盒中线：1.5 倍行距下文字中心比行盒中线低
    expect(bulletCenter).toBeGreaterThan(90.2 + lh / 2 + 1);

    renderer.destroy?.();
  });

  it("缩小行距（lnSpc < 100%）时文字基线上移：行顶到基线 = 行高 - 0.2×默认行高", async () => {
    const doc: SlideDeckDoc = {
      format: "pptx",
      width: 640,
      height: 360,
      assets: {},
      pages: [
        {
          width: 640,
          height: 360,
          background: "#FFFFFF",
          elements: [
            {
              kind: "shape",
              id: "t1",
              x: 79.7,
              y: 26.44,
              w: 610,
              h: 120,
              preset: "rect",
              text: {
                insets: [0, 0, 0, 0],
                paragraphs: [
                  { runs: [{ text: "甲", sizePt: 28, color: "#000000" }], lineSpacing: 0.9 },
                  { runs: [{ text: "乙", sizePt: 28, color: "#000000" }] }
                ]
              }
            }
          ]
        }
      ]
    };
    const renderer = mount(container, doc);
    renderer.render();
    await flush();

    const px = (28 * 4) / 3;
    const lh90 = px * 1.2 * 0.9;
    const lh100 = px * 1.2;
    const first = rec.textPos.find(t => t.text === "甲");
    const second = rec.textPos.find(t => t.text === "乙");
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    expect(first!.y).toBeCloseTo(26.44 + (lh90 - 0.24 * px), 4);
    expect(second!.y).toBeCloseTo(26.44 + lh90 + lh100 * 0.8, 4);

    renderer.destroy?.();
  });

  it("首段段前距不生效：首行不下移，后续段落仍应用段前距", async () => {
    const doc: SlideDeckDoc = {
      format: "pptx",
      width: 640,
      height: 360,
      assets: {},
      pages: [
        {
          width: 640,
          height: 360,
          background: "#FFFFFF",
          elements: [
            {
              kind: "shape",
              id: "sb",
              x: 100,
              y: 50,
              w: 400,
              h: 200,
              preset: "rect",
              text: {
                insets: [0, 0, 0, 0],
                paragraphs: [
                  { runs: [{ text: "标题", sizePt: 28, color: "#000000" }], spaceBeforePt: 10 },
                  { runs: [{ text: "正文", sizePt: 16, color: "#000000" }], spaceBeforePt: 10 }
                ]
              }
            }
          ]
        }
      ]
    };
    const renderer = mount(container, doc);
    renderer.render();
    await flush();

    const ptPx = 96 / 72;
    const h1 = 28 * ptPx * 1.2;
    const h2 = 16 * ptPx * 1.2;
    const before = 10 * ptPx;
    const first = rec.textPos.find(t => t.text === "标");
    const second = rec.textPos.find(t => t.text === "文");
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    expect(first!.y).toBeCloseTo(50 + h1 * 0.8, 5);
    expect(second!.y).toBeCloseTo(50 + h1 + before + h2 * 0.8, 5);

    renderer.destroy?.();
  });

  it("未知预设形状跨页往返只告警一次", () => {
    const warnings: string[] = [];
    const doc = makeDoc();
    doc.pages[1].elements.push({ kind: "shape", id: "sx", x: 0, y: 0, w: 10, h: 10, preset: "mysteryShape" });
    const renderer = mount(container, doc, warnings);
    renderer.render();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    expect(warnings.filter(w => w === "slide.shape")).toHaveLength(1);
    renderer.destroy?.();
  });

  it("缩放切换改变画布尺寸", () => {
    const renderer = mount(container);
    renderer.render();

    const select = container.querySelector("select") as HTMLSelectElement;
    expect(Array.from(select.options).map(o => o.textContent)).toEqual(["适应窗口", "100%", "150%"]);
    // 默认 100%：初始画布即 100% 尺寸
    expect(select.value).toBe("1");
    let canvas = container.querySelector("canvas") as HTMLCanvasElement;
    expect(canvas.style.width).toBe("640px");
    expect(canvas.style.height).toBe("360px");

    select.value = "1.5";
    select.dispatchEvent(new Event("change"));
    canvas = container.querySelector("canvas") as HTMLCanvasElement;
    expect(canvas.style.width).toBe("960px");
    expect(canvas.style.height).toBe("540px");

    select.value = "1";
    select.dispatchEvent(new Event("change"));
    canvas = container.querySelector("canvas") as HTMLCanvasElement;
    expect(canvas.style.width).toBe("640px");
    expect(canvas.style.height).toBe("360px");

    // 无布局尺寸时适应窗口按 1 倍处理
    select.value = "fit";
    select.dispatchEvent(new Event("change"));
    canvas = container.querySelector("canvas") as HTMLCanvasElement;
    expect(canvas.style.width).toBe("640px");

    renderer.destroy?.();
  });

  it("默认缩放：PC 按 1.5 倍阈值判定、无尺寸延迟补判，移动端默认适应窗口", () => {
    // PC 隐藏态无布局尺寸：保留 100%，不再自动覆盖
    const c1 = document.createElement("div");
    document.body.appendChild(c1);
    const r1 = mount(c1);
    const scroll1 = c1.querySelector(".openloom-fileviewer-slide-scroll") as HTMLElement;
    r1.render();
    const sel1 = c1.querySelector("select") as HTMLSelectElement;
    expect(sel1.value).toBe("1");
    // 尺寸就绪后：页面 640x360，可用区域 168x168，宽度超过 1.5 倍 → 适应窗口
    Object.defineProperty(scroll1, "clientWidth", { value: 200, configurable: true });
    Object.defineProperty(scroll1, "clientHeight", { value: 200, configurable: true });
    r1.resize?.(200, 200);
    expect(sel1.value).toBe("fit");
    expect((c1.querySelector("canvas") as HTMLCanvasElement).style.width).toBe("168px");
    r1.destroy?.();
    c1.remove();

    // PC 渲染区域足够大：保持 100%
    const c2 = document.createElement("div");
    document.body.appendChild(c2);
    const r2 = mount(c2);
    const scroll2 = c2.querySelector(".openloom-fileviewer-slide-scroll") as HTMLElement;
    Object.defineProperty(scroll2, "clientWidth", { value: 2000, configurable: true });
    Object.defineProperty(scroll2, "clientHeight", { value: 2000, configurable: true });
    r2.render();
    expect((c2.querySelector("select") as HTMLSelectElement).value).toBe("1");
    expect((c2.querySelector("canvas") as HTMLCanvasElement).style.width).toBe("640px");
    r2.destroy?.();
    c2.remove();

    // 移动端无尺寸也默认适应窗口
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({ matches: true, media: query }))
    );
    const c3 = document.createElement("div");
    document.body.appendChild(c3);
    const r3 = mount(c3);
    r3.render();
    expect((c3.querySelector("select") as HTMLSelectElement).value).toBe("fit");
    r3.destroy?.();
    c3.remove();
  });

  it("空文档显示提示文案且控件全部禁用", () => {
    const renderer = mount(container, { format: "pptx", width: 640, height: 360, pages: [], assets: {} });
    renderer.render();

    expect(container.textContent).toContain("没有可显示的幻灯片");
    expect(pageLabel(container)).toBe("无页面");
    expect(hasPageTurnButtons(container)).toBe(false);
    expect(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    }).not.toThrow();
    expect(container.querySelector("canvas")).toBeNull();

    renderer.destroy?.();
  });

  it("隐藏页默认显示全部；hideHiddenPages 开启后仅显示未隐藏页，全隐藏显示空态", async () => {
    const makeHiddenDoc = (): SlideDeckDoc => {
      const doc = makeDoc();
      doc.pages[1].hidden = true;
      return doc;
    };

    // 默认：隐藏页也参与渲染与计数
    const r1 = mount(container, makeHiddenDoc());
    r1.render();
    await flush();
    expect(pageLabel(container)).toBe("第 1 / 2 页");
    expect(container.querySelectorAll(".openloom-fileviewer-slide-holder").length).toBe(2);
    r1.destroy?.();

    // 开启后：隐藏页被过滤，总页数为 1
    const c2 = document.createElement("div");
    document.body.appendChild(c2);
    const beforeTexts = rec.texts.length;
    const r2 = mount(c2, makeHiddenDoc(), [], { hideHiddenPages: true });
    r2.render();
    await flush();
    expect(pageLabel(c2)).toBe("第 1 / 1 页");
    expect(c2.querySelectorAll(".openloom-fileviewer-slide-holder").length).toBe(1);
    expect(rec.texts.slice(beforeTexts).join("")).not.toContain("第二页内容");
    r2.destroy?.();
    c2.remove();

    // 全部隐藏：显示空态文案，页码为无页面
    const c3 = document.createElement("div");
    document.body.appendChild(c3);
    const allHidden = makeDoc();
    allHidden.pages[0].hidden = true;
    allHidden.pages[1].hidden = true;
    const r3 = mount(c3, allHidden, [], { hideHiddenPages: true });
    r3.render();
    await flush();
    expect(pageLabel(c3)).toBe("无页面");
    expect(c3.querySelector(".openloom-fileviewer-slide-empty")?.textContent).toBe("没有可显示的幻灯片");
    expect(c3.querySelectorAll(".openloom-fileviewer-slide-holder").length).toBe(1);
    expect(c3.querySelector("canvas")).toBeNull();
    r3.destroy?.();
    c3.remove();
  });

  it("竖排文本：vert 逐字自上而下排列且多列从右向左；vert270 整体旋转 -90°", async () => {
    const doc: SlideDeckDoc = {
      format: "pptx",
      width: 640,
      height: 360,
      assets: {},
      pages: [
        {
          width: 640,
          height: 360,
          background: "#FFFFFF",
          elements: [
            {
              kind: "shape",
              id: "v1",
              x: 100,
              y: 50,
              w: 100,
              h: 150,
              preset: "rect",
              text: {
                vert: "vert",
                insets: [0, 0, 0, 0],
                paragraphs: [
                  {
                    runs: [
                      { text: "一二三", sizePt: 18, color: "#112233" },
                      { text: "四五六七八", sizePt: 18, bold: true, color: "#AA0000", underline: true }
                    ]
                  }
                ]
              }
            },
            {
              kind: "shape",
              id: "v2",
              x: 300,
              y: 50,
              w: 80,
              h: 160,
              preset: "rect",
              text: { vert: "vert270", insets: [0, 0, 0, 0], paragraphs: [{ runs: [{ text: "旋转", sizePt: 18 }] }] }
            }
          ]
        }
      ]
    };
    const renderer = mount(container, doc);
    renderer.render();
    await flush();

    // vert：8 个字符逐字独立 fillText（不合并为整串）
    const chars = ["一", "二", "三", "四", "五", "六", "七", "八"];
    for (const ch of chars) expect(rec.texts).toContain(ch);
    const pos = chars.map(ch => rec.textPos.find(p => p.text === ch)!);
    // 18pt = 24px，字高约 25.2px，列高 150 → 每列 5 字：第一列「一~五」，第二列「六~八」
    // 同一列 x 相同、y 自上而下递增
    expect(pos[1].x).toBeCloseTo(pos[0].x, 5);
    expect(pos[2].x).toBeCloseTo(pos[1].x, 5);
    expect(pos[1].y).toBeGreaterThan(pos[0].y);
    expect(pos[2].y).toBeGreaterThan(pos[1].y);
    // 第二列位于第一列左侧（x 更小），且 y 回到列顶
    expect(pos[5].x).toBeLessThan(pos[0].x);
    expect(pos[5].y).toBeCloseTo(pos[0].y, 5);
    expect(pos[6].x).toBeCloseTo(pos[5].x, 5);
    expect(pos[6].y).toBeGreaterThan(pos[5].y);
    // 列宽 = max(单字测量宽 8, 字号 24 * 0.5) = 12（mock measureText）；内容区右缘 x=200
    // → 第一列 x=188、第二列 x=176；字形按列宽居中（列宽与字宽同为 12）
    expect(pos[0].x).toBeCloseTo(188, 5);
    expect(pos[5].x).toBeCloseTo(176, 5);

    // vert270：整体旋转 -π/2 并平移到 (box.x, box.y + box.h) = (300, 210)
    const rot = rec.transforms.find(t => t.op === "rotate");
    expect(rot).toBeTruthy();
    expect(rot!.a).toBeCloseTo(-Math.PI / 2, 5);
    const tr = rec.transforms.find(t => t.op === "translate" && Math.abs(t.b - 210) < 1e-6);
    expect(tr).toBeTruthy();
    expect(tr!.a).toBeCloseTo(300, 5);
    expect(rec.texts).toContain("旋");
    expect(rec.texts).toContain("转");
    renderer.destroy?.();
  });

  it("竖排文本：全角字间连续空格取 0.3em 步进，不把后续字符挤到下一列（目录页回归）", async () => {
    const px = (63.45 * 96) / 72;
    const doc: SlideDeckDoc = {
      format: "pptx",
      width: 1280,
      height: 720,
      assets: {},
      pages: [
        {
          width: 1280,
          height: 720,
          background: "#FFFFFF",
          elements: [
            {
              kind: "shape",
              id: "mulu",
              x: 67,
              y: 218,
              w: 121.9,
              h: 340.9,
              preset: "rect",
              text: {
                vert: "vert",
                wrap: true,
                paragraphs: [{ runs: [{ text: "目      录", sizePt: 63.45, color: "#5B9BD5" }] }]
              }
            }
          ]
        }
      ]
    };
    const renderer = mount(container, doc);
    renderer.render();
    await flush();

    const mu = rec.textPos.filter(t => t.text === "目");
    const lu = rec.textPos.filter(t => t.text === "录");
    expect(mu).toHaveLength(1);
    expect(lu).toHaveLength(1);
    // 单列：目与录同 x（不再拆成左右两列）
    expect(lu[0].x).toBeCloseTo(mu[0].x, 5);
    // 纵向间距 = 1 字步进 1.05em + 6 个空格步进 0.3em 各
    expect(lu[0].y - mu[0].y).toBeCloseTo(px * 1.05 + 6 * px * 0.3, 4);
    // 首字列顶 = box.y + 上内边距 4.8
    expect(mu[0].y).toBeCloseTo(218 + 4.8 + px * 0.88, 4);
    renderer.destroy?.();
  });

  it("滚轮交给原生连续滚动，不触发翻页", async () => {
    const renderer = mount(container);
    renderer.render();
    await flush();
    const scroll = container.querySelector(".openloom-fileviewer-slide-scroll") as HTMLElement;
    const fire = (deltaY: number) => {
      const ev = new WheelEvent("wheel", { deltaY, deltaX: 0, bubbles: true, cancelable: true });
      scroll.dispatchEvent(ev);
      return ev;
    };
    expect(pageLabel(container)).toBe("第 1 / 2 页");
    const ev = fire(60);
    expect(ev.defaultPrevented).toBe(false);
    expect(pageLabel(container)).toBe("第 1 / 2 页");
    // 放大后滚轮仍交给原生滚动
    const select = container.querySelector("select") as HTMLSelectElement;
    select.value = "1.5";
    select.dispatchEvent(new Event("change"));
    const evUp = fire(-120);
    expect(evUp.defaultPrevented).toBe(false);
    expect(pageLabel(container)).toBe("第 1 / 2 页");
    renderer.destroy?.();
  });

  it("flipH / flipV 只翻转几何，不镜像文本", async () => {
    const doc: SlideDeckDoc = {
      format: "pptx",
      width: 640,
      height: 360,
      assets: {},
      pages: [
        {
          width: 640,
          height: 360,
          background: "#FFFFFF",
          elements: [
            {
              kind: "shape",
              id: "f1",
              x: 100,
              y: 80,
              w: 200,
              h: 60,
              preset: "rect",
              flipH: true,
              flipV: true,
              text: { insets: [0, 0, 0, 0], paragraphs: [{ runs: [{ text: "镜像", sizePt: 18 }] }] }
            }
          ]
        }
      ]
    };
    const renderer = mount(container, doc);
    renderer.render();
    await flush();

    const i = rec.textPos.findIndex(p => p.text === "镜");
    expect(rec.texts.join("")).toContain("镜像");
    expect(i).toBeGreaterThanOrEqual(0);
    const m = rec.textMatrices[i];
    expect(m.a).toBeCloseTo(1, 5);
    expect(m.d).toBeCloseTo(1, 5);
    expect(m.b).toBeCloseTo(0, 5);
    expect(m.c).toBeCloseTo(0, 5);
    // 文本仍位于原框左上角（flip 不改变文本框位置）
    expect(rec.textPos[i].x).toBeCloseTo(100, 5);
    renderer.destroy?.();
  });

  it("callout 形状文本不按形状几何路径裁剪", async () => {
    const doc: SlideDeckDoc = {
      format: "pptx",
      width: 1280,
      height: 720,
      assets: {},
      pages: [
        {
          width: 1280,
          height: 720,
          background: "#FFFFFF",
          elements: [
            {
              kind: "shape",
              id: "c1",
              x: 402,
              y: 175,
              w: 322,
              h: 54.7,
              preset: "accentCallout1",
              text: {
                insets: [7.2, 3.6, 7.2, 3.6],
                paragraphs: [{ runs: [{ text: "FLOW中流程总数533条", sizePt: 18 }] }]
              }
            }
          ]
        }
      ]
    };
    const renderer = mount(container, doc);
    renderer.render();
    await flush();

    expect(rec.texts.join("")).toContain("FLOW中流程总数533条");
    // 文本不再触发形状路径裁剪
    expect(rec.clips).toBe(0);
    // 按整个形状框排版：首字落在框内左侧 inset 处
    expect(rec.textPos[0].x).toBeCloseTo(402 + 7.2, 5);
    renderer.destroy?.();
  });

  it("组非等比缩放：文本按绝对框映射、不拉伸字形，并在绝对框宽内换行", async () => {
    const long = "字".repeat(40);
    const doc: SlideDeckDoc = {
      format: "pptx",
      width: 1280,
      height: 720,
      assets: {},
      pages: [
        {
          width: 1280,
          height: 720,
          background: "#FFFFFF",
          elements: [
            {
              kind: "shape",
              id: "g1",
              x: 100,
              y: 50,
              w: 130,
              h: 60,
              preset: "rect",
              groupTransform: { a: 2.936, b: 0, c: 0, d: 1, e: 0, f: 0 },
              text: { insets: [0, 0, 0, 0], paragraphs: [{ runs: [{ text: long, sizePt: 14 }] }] }
            }
          ]
        }
      ]
    };
    const renderer = mount(container, doc);
    renderer.render();
    await flush();

    const pos = rec.textPos.filter(p => p.text === "字");
    expect(pos).toHaveLength(40);
    // 字形不拉伸：绘制文本时无残留缩放/翻转矩阵
    for (const m of rec.textMatrices) {
      expect(m.a).toBeCloseTo(1, 5);
      expect(m.d).toBeCloseTo(1, 5);
      expect(m.b).toBeCloseTo(0, 5);
      expect(m.c).toBeCloseTo(0, 5);
    }
    // 绝对框：中心 cx = 2.936 × (100 + 65) = 484.44，宽 = 130 × 2.936 = 381.68
    // 40 字 × 8px = 320px 在 381.68 内单行放下（按子空间宽 130 会被错误折行）
    expect(new Set(pos.map(p => Math.round(p.y))).size).toBe(1);
    expect(pos[0].x).toBeCloseTo(484.44 - 381.68 / 2, 2);
    expect(pos[39].x - pos[0].x).toBeCloseTo(39 * 8, 2);
    renderer.destroy?.();
  });

  it("组旋转：文本跟随组旋转角，框宽高在旋转坐标系下映射", async () => {
    const doc: SlideDeckDoc = {
      format: "pptx",
      width: 640,
      height: 360,
      assets: {},
      pages: [
        {
          width: 640,
          height: 360,
          background: "#FFFFFF",
          elements: [
            {
              kind: "shape",
              id: "g2",
              x: 0,
              y: 0,
              w: 100,
              h: 50,
              preset: "rect",
              // GT = R(90°) · S(2, 1)
              groupTransform: { a: 0, b: 2, c: -1, d: 0, e: 0, f: 0 },
              text: { insets: [0, 0, 0, 0], paragraphs: [{ runs: [{ text: "旋转", sizePt: 18 }] }] }
            }
          ]
        }
      ]
    };
    const renderer = mount(container, doc);
    renderer.render();
    await flush();

    const i = rec.textPos.findIndex(p => p.text === "旋");
    expect(i).toBeGreaterThanOrEqual(0);
    const m = rec.textMatrices[i];
    // 绘制时仅施加组旋转 R(90°)：a=0, b=1, c=-1, d=0
    expect(m.a).toBeCloseTo(0, 5);
    expect(m.b).toBeCloseTo(1, 5);
    expect(m.c).toBeCloseTo(-1, 5);
    expect(m.d).toBeCloseTo(0, 5);
    // 绝对中心 = GT·(50, 25) = (-25, 100)，宽 100×2 = 200，高 50
    expect(rec.textPos[i].x).toBeCloseTo(-25 - 200 / 2, 5);
    expect(rec.textPos[i].y).toBeGreaterThan(100 - 50 / 2);
    expect(rec.textPos[i].y).toBeLessThan(100 + 50 / 2);
    renderer.destroy?.();
  });

  it("形状 outerShdw / glow / innerShdw 与文本 run 效果设置 canvas 阴影并在绘制后恢复", async () => {
    const doc: SlideDeckDoc = {
      format: "pptx",
      width: 640,
      height: 360,
      assets: {},
      pages: [
        {
          width: 640,
          height: 360,
          background: "#FFFFFF",
          elements: [
            {
              kind: "shape",
              id: "fx1",
              x: 20,
              y: 20,
              w: 120,
              h: 60,
              preset: "rect",
              fill: "#112233",
              effects: { outerShdw: { blurPx: 6, distPx: 4, dirDeg: 45, color: "#FF0000", alpha: 0.5 } },
              text: {
                insets: [0, 0, 0, 0],
                paragraphs: [
                  {
                    runs: [
                      {
                        text: "影",
                        sizePt: 18,
                        color: "#FFFFFF",
                        effects: { outerShdw: { blurPx: 3, distPx: 2, dirDeg: 0, color: "#00FF00", alpha: 1 } }
                      }
                    ]
                  }
                ]
              }
            },
            {
              kind: "shape",
              id: "fx2",
              x: 200,
              y: 20,
              w: 100,
              h: 50,
              preset: "rect",
              fill: "#334455",
              effects: { glow: { radPx: 8, color: "#00AACC", alpha: 0.6 } }
            },
            {
              kind: "shape",
              id: "fx3",
              x: 340,
              y: 20,
              w: 100,
              h: 50,
              preset: "rect",
              fill: "#556677",
              effects: { innerShdw: { blurPx: 5, distPx: 3, dirDeg: 270, color: "#000000", alpha: 0.8 } }
            }
          ]
        }
      ]
    };
    const renderer = mount(container, doc);
    expect(() => {
      renderer.render();
    }).not.toThrow();
    await flush();

    // outerShdw：blur=6、颜色带 alpha 换算为 rgba、偏移按 dir=45° 换算（distPx=4 → 2√2, 2√2）
    const colorSet = rec.shadowSets.find(s => s.prop === "shadowColor" && s.value === "rgba(255,0,0,0.5)");
    expect(colorSet).toBeTruthy();
    expect(rec.shadowSets.some(s => s.prop === "shadowBlur" && s.value === 6)).toBe(true);
    const iColor = rec.shadowSets.indexOf(colorSet!);
    // setShadowState 依次写入 blur / color / ox / oy：取 color 之后的三项检查偏移
    const around = rec.shadowSets.slice(iColor, iColor + 3);
    expect(around.some(s => s.prop === "shadowOffsetX" && Math.abs(Number(s.value) - Math.SQRT2 * 2) < 1e-6)).toBe(true);
    expect(around.some(s => s.prop === "shadowOffsetY" && Math.abs(Number(s.value) - Math.SQRT2 * 2) < 1e-6)).toBe(true);
    // glow：shadowBlur=8、颜色 rgba(0,170,204,0.6)、零偏移
    expect(rec.shadowSets.some(s => s.prop === "shadowBlur" && s.value === 8)).toBe(true);
    expect(rec.shadowSets.some(s => s.prop === "shadowColor" && s.value === "rgba(0,170,204,0.6)")).toBe(true);
    const iGlow = rec.shadowSets.findIndex(s => s.prop === "shadowColor" && s.value === "rgba(0,170,204,0.6)");
    const glowAround = rec.shadowSets.slice(iGlow, iGlow + 3);
    expect(glowAround.some(s => s.prop === "shadowOffsetX" && Number(s.value) === 0)).toBe(true);
    expect(glowAround.some(s => s.prop === "shadowOffsetY" && Number(s.value) === 0)).toBe(true);
    // innerShdw：不崩溃，以 blur=5 描边近似
    expect(rec.shadowSets.some(s => s.prop === "shadowBlur" && s.value === 5)).toBe(true);
    // 文本 run 的 outerShdw 在 fillText 时生效（覆盖形状阴影）：blur=3、绿色、偏移 (2, 0)
    const ts = rec.textShadows.find(s => s.text === "影");
    expect(ts).toBeTruthy();
    expect(ts!.blur).toBe(3);
    expect(ts!.ox).toBeCloseTo(2, 5);
    expect(ts!.oy).toBeCloseTo(0, 5);
    expect(ts!.color).toBe("#00FF00");
    // 渲染结束后阴影状态恢复为零
    const lastBlur = rec.shadowSets.filter(s => s.prop === "shadowBlur").pop();
    expect(lastBlur!.value).toBe(0);
    renderer.destroy?.();
  });

  it("ppt 文本 run 的 shadow / emboss 以阴影近似渲染（shadow 暗色偏移、emboss 左上高光）", async () => {
    const doc: SlideDeckDoc = {
      format: "ppt",
      width: 640,
      height: 360,
      assets: {},
      pages: [
        {
          width: 640,
          height: 360,
          background: "#FFFFFF",
          elements: [
            {
              kind: "shape",
              id: "p1",
              x: 20,
              y: 20,
              w: 300,
              h: 60,
              preset: "rect",
              text: {
                insets: [0, 0, 0, 0],
                paragraphs: [
                  {
                    runs: [
                      { text: "阴影", sizePt: 18, shadow: true },
                      { text: "浮雕", sizePt: 18, emboss: true }
                    ]
                  }
                ]
              }
            }
          ]
        }
      ]
    };
    const renderer = mount(container, doc);
    renderer.render();
    await flush();

    // 文本按 CJK 逐字绘制：取「阴」「浮」检查各自的阴影状态
    const sh = rec.textShadows.find(s => s.text === "阴");
    expect(sh).toBeTruthy();
    expect(sh!.blur).toBe(2);
    expect(sh!.ox).toBe(1);
    expect(sh!.oy).toBe(1);
    expect(sh!.color).toBe("rgba(0,0,0,0.45)");
    const em = rec.textShadows.find(s => s.text === "浮");
    expect(em).toBeTruthy();
    expect(em!.blur).toBe(0);
    expect(em!.ox).toBe(-1);
    expect(em!.oy).toBe(-1);
    expect(em!.color).toBe("rgba(255,255,255,0.85)");
    renderer.destroy?.();
  });

  it("PICT 经 core 的 renderPictToCanvas 同步绘制（裁剪/图片填充），失败降级为 [图片加载失败]", async () => {
    const doc: SlideDeckDoc = {
      format: "ppt",
      width: 640,
      height: 360,
      assets: {
        pict: { data: new Uint8Array([3, 0, 0, 0]), mime: "image/x-pict" },
        pictBad: { data: new Uint8Array([9, 0, 0, 0]), mime: "image/x-pict" }
      },
      pages: [
        {
          width: 640,
          height: 360,
          background: "#FFFFFF",
          elements: [
            { kind: "image", id: "p1", x: 20, y: 30, w: 100, h: 50, asset: "pict", crop: { l: 0.1, t: 0, r: 0.2, b: 0 } },
            { kind: "image", id: "p2", x: 200, y: 30, w: 60, h: 40, asset: "pictBad" },
            { kind: "shape", id: "s1", x: 50, y: 120, w: 120, h: 80, preset: "rect", fillImage: { asset: "pict", mode: "stretch" } }
          ]
        }
      ]
    };
    const warnings: string[] = [];
    const renderer = mount(container, doc, warnings);
    renderer.render();
    await flush();

    expect(rec.images).toHaveLength(2);
    // 伪 canvas 尺寸 128x96；裁剪 l=0.1 r=0.2 → sx=12.8、sw=128*0.7=89.6
    const cropped = rec.images[0];
    expect(cropped).toHaveLength(9);
    expect((cropped[0] as HTMLCanvasElement).width).toBe(128);
    expect((cropped[0] as HTMLCanvasElement).height).toBe(96);
    expect(cropped[1]).toBeCloseTo(12.8, 5);
    expect(cropped[2]).toBeCloseTo(0, 5);
    expect(cropped[3]).toBeCloseTo(89.6, 5);
    expect(cropped[4]).toBeCloseTo(96, 5);
    expect(cropped[5]).toBe(20);
    expect(cropped[6]).toBe(30);
    expect(cropped[7]).toBe(100);
    expect(cropped[8]).toBe(50);
    // 形状图片填充复用同一 PICT 资产（缓存，不重复解码）：整幅 128x96 绘制到形状框
    const fill = rec.images[1];
    expect(fill).toHaveLength(9);
    expect(fill[1]).toBe(0);
    expect(fill[2]).toBe(0);
    expect(fill[3]).toBe(128);
    expect(fill[4]).toBe(96);
    expect(fill[5]).toBe(50);
    expect(fill[6]).toBe(120);
    expect(fill[7]).toBe(120);
    expect(fill[8]).toBe(80);
    // 渲染失败（返回 null）降级为图片加载失败占位文案
    expect(rec.texts.join("")).toContain("[图片加载失败]");
    // onWarn 转发到 host.warn；同一资产只解码一次（被两处引用仍只告警一次）
    expect(warnings.filter(w => w === "slide.pict")).toHaveLength(1);
    renderer.destroy?.();
  });

  it("触屏横向边缘手势被拦截避免触发返回，纵向滑动不拦截", async () => {
    const renderer = mount(container);
    renderer.render();
    await flush();
    const scroll = container.querySelector(".openloom-fileviewer-slide-scroll") as HTMLElement;

    const touchEv = (type: string, touches: Array<{ clientX: number; clientY: number }>): Event => {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(ev, "touches", { value: touches });
      Object.defineProperty(ev, "changedTouches", { value: touches });
      return ev;
    };
    // 横向主导且无横向滚动空间：拦截默认手势，避免触发浏览器右滑返回
    scroll.dispatchEvent(touchEv("touchstart", [{ clientX: 300, clientY: 200 }]));
    const move = touchEv("touchmove", [{ clientX: 280, clientY: 202 }]);
    scroll.dispatchEvent(move);
    expect(move.defaultPrevented).toBe(true);
    scroll.dispatchEvent(touchEv("touchend", [{ clientX: 280, clientY: 202 }]));
    // 纵向滑动不拦截，交给原生连续滚动
    scroll.dispatchEvent(touchEv("touchstart", [{ clientX: 200, clientY: 100 }]));
    const vertical = touchEv("touchmove", [{ clientX: 185, clientY: 260 }]);
    scroll.dispatchEvent(vertical);
    expect(vertical.defaultPrevented).toBe(false);
    scroll.dispatchEvent(touchEv("touchend", [{ clientX: 185, clientY: 260 }]));
    // 触屏滑动不改变页码（连续滚动由滚动位置更新当前页）
    expect(pageLabel(container)).toBe("第 1 / 2 页");
    renderer.destroy?.();
  });

  it("destroy 清理 DOM 并解绑键盘监听", async () => {
    const renderer = mount(container);
    renderer.render();
    await flush();
    expect(container.querySelector("canvas")).toBeTruthy();

    renderer.destroy?.();
    expect(container.innerHTML).toBe("");
    rec.texts.length = 0;
    rec.images.length = 0;
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    await flush();
    expect(rec.texts).toHaveLength(0);
    expect(rec.images).toHaveLength(0);
  });

  it("run 同时声明 latin 与 ea 字体：中文段落里引号与汉字用 ea 字体，西文数字用 latin 字体；纯西文段落引号仍用 latin", async () => {
    const doc: SlideDeckDoc = {
      format: "pptx",
      width: 640,
      height: 360,
      assets: {},
      pages: [
        {
          width: 640,
          height: 360,
          elements: [
            {
              kind: "shape",
              id: "s1",
              x: 0,
              y: 0,
              w: 640,
              h: 120,
              preset: "rect",
              text: {
                wrap: false,
                paragraphs: [
                  { runs: [{ text: "迫切需要“新”方法2026", font: "Arial", fontEa: "Microsoft YaHei", sizePt: 24 }] },
                  { runs: [{ text: "say “new” 2026", font: "Arial", fontEa: "Microsoft YaHei", sizePt: 24 }] }
                ]
              }
            }
          ]
        }
      ]
    };
    const renderer = mount(container, doc);
    renderer.render();
    await flush();

    const fontOfText = (text: string): string => {
      const hit = rec.textFonts.find(f => f.text === text);
      expect(hit, `未找到文本片段：${text}`).toBeTruthy();
      return hit!.font;
    };
    // 中文段落：汉字与中文弯引号走 ea（微软雅黑）
    expect(fontOfText("迫")).toContain("Microsoft YaHei");
    expect(fontOfText("迫")).not.toContain("Arial");
    expect(fontOfText("“")).toContain("Microsoft YaHei");
    expect(fontOfText("”")).toContain("Microsoft YaHei");
    // 数字 / 西文走 latin（Arial）
    expect(fontOfText("2026")).toContain("Arial");
    expect(fontOfText("2026")).not.toContain("Microsoft YaHei");
    expect(fontOfText("new")).toContain("Arial");
    expect(fontOfText("new")).not.toContain("Microsoft YaHei");
    // 纯西文段落里的引号仍走 latin（不因同 run 有 ea 而误切）
    const quotes = rec.textFonts.filter(f => f.text.includes("“"));
    expect(quotes.length).toBeGreaterThanOrEqual(2);
    expect(quotes[quotes.length - 1].font).toContain("Arial");
    expect(quotes[quotes.length - 1].font).not.toContain("Microsoft YaHei");
    renderer.destroy?.();
  });

  it("组缩放下线宽按组缩放反算，避免细线被 ctx.transform 放大成整页色块", async () => {
    const doc: SlideDeckDoc = {
      format: "pptx",
      width: 960,
      height: 720,
      assets: {},
      pages: [
        {
          width: 960,
          height: 720,
          background: "#FFFFFF",
          elements: [
            {
              kind: "shape",
              id: "l1",
              x: 0,
              y: 0.0604,
              w: 0.6047,
              h: 0,
              preset: "line",
              line: { color: "#FF0000", widthPx: 4 },
              groupTransform: { a: 1587.5, b: 0, c: 0, d: 1587.5, e: 0, f: 0 }
            },
            {
              kind: "shape",
              id: "l2",
              x: 10,
              y: 10,
              w: 100,
              h: 0,
              preset: "line",
              line: { color: "#00FF00", widthPx: 4 }
            }
          ]
        }
      ]
    };
    const renderer = mount(container, doc);
    renderer.render();
    await flush();

    // 组内线宽 4px / 1587.5：乘回组缩放后屏幕线宽仍为 4px
    expect(rec.lineWidths.some(w => Math.abs(w - 4 / 1587.5) < 1e-6)).toBe(true);
    // 组外线宽保持原值
    expect(rec.lineWidths).toContain(4);
    renderer.destroy?.();
  });

  it("双击图片命中区域打开灯箱：旋转图片按变换后四边形命中，失败占位与切页/destroy 后不触发", async () => {
    lightboxMock.mockClear();
    const doc = makeDoc();
    doc.pages[0].elements.push({
      kind: "image",
      id: "imgRot",
      x: 300,
      y: 100,
      w: 80,
      h: 40,
      asset: "img1",
      rotation: 90
    });
    const renderer = mount(container, doc);
    renderer.render();
    await flush();
    const holder = container.querySelector(".openloom-fileviewer-slide-holder") as HTMLElement;
    holder.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 640, height: 360, right: 640, bottom: 360, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;

    // 空白区域不命中
    holder.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 500, clientY: 300 }));
    expect(lightboxMock).not.toHaveBeenCalled();

    // img1：20..120 × 30..80
    holder.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 60, clientY: 50 }));
    expect(lightboxMock).toHaveBeenCalledTimes(1);
    const opts = lightboxMock.mock.calls[0][0];
    expect(opts.title).toBe("图片预览 · 第 1 页");
    expect(opts.source).toBeTruthy();

    // imgBad 加载失败：不记录命中
    holder.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 220, clientY: 45 }));
    expect(lightboxMock).toHaveBeenCalledTimes(1);

    // 旋转 90° 后视觉区域为 320..360 × 80..160
    holder.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 340, clientY: 90 }));
    expect(lightboxMock).toHaveBeenCalledTimes(2);
    holder.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 310, clientY: 120 }));
    expect(lightboxMock).toHaveBeenCalledTimes(2);

    // 第 2 页无图：在其上双击同坐标不命中
    const secondHolder = container.querySelectorAll(".openloom-fileviewer-slide-holder")[1] as HTMLElement;
    secondHolder.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 640, height: 360, right: 640, bottom: 360, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    secondHolder.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 60, clientY: 50 }));
    expect(lightboxMock).toHaveBeenCalledTimes(2);

    // destroy 后解绑
    renderer.destroy?.();
    holder.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 60, clientY: 50 }));
    expect(lightboxMock).toHaveBeenCalledTimes(2);
  });
});
