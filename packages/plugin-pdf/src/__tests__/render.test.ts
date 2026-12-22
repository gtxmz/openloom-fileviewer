// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenderHost } from "@open-loom.com/fileviewer-core";
import { createPdfRenderer } from "../render";
import type { PdfCommand, PdfDoc, PdfPathOp } from "../model";

// 仅在测试中接管灯箱与链接确认出口，验证双击图片命中与超链接点击参数
const lightboxMock = vi.hoisted(() => vi.fn());
const linkConfirmMock = vi.hoisted(() => vi.fn());
vi.mock("@open-loom.com/fileviewer-core", async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    openImageLightbox: lightboxMock,
    openExternalLinkConfirm: linkConfirmMock
  };
});

interface Mat {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

interface TextRec {
  kind: "fill" | "stroke";
  text: string;
  x: number;
  y: number;
  font: string;
  fill: string;
  stroke: string;
  lineWidth: number;
  mat: Mat;
}

interface GradientRec {
  kind: "linear" | "radial";
  args: number[];
  stops: { pos: number; color: string }[];
}

interface CtxRec {
  fills: { fill: unknown; rule: string; blend: string; alpha: number }[];
  strokes: { color: string; width: number; cap: string; join: string; dash: number[]; phase: number; blend: string }[];
  fillRects: { fill: unknown; x: number; y: number; w: number; h: number; alpha: number; blend: string }[];
  clips: string[];
  texts: TextRec[];
  images: { source: unknown; args: number[]; alpha: number; blend: string }[];
  putImageData: number;
  gradients: GradientRec[];
  transforms: { op: string; args: number[] }[];
}

let rec: CtxRec;

function makeCtx(record: CtxRec): CanvasRenderingContext2D {
  const store: Record<string, unknown> = {
    fillStyle: "#000000",
    strokeStyle: "#000000",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    miterLimit: 10,
    lineDashOffset: 0,
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    globalAlpha: 1,
    globalCompositeOperation: "source-over"
  };
  let mat: Mat = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const stack: { mat: Mat; state: Record<string, unknown> }[] = [];
  let dash: number[] = [];
  const ctx = new Proxy(store, {
    get(t, prop: string) {
      if (typeof prop === "string" && prop in t) return t[prop];
      if (prop === "save") {
        return () => stack.push({ mat: { ...mat }, state: { ...t } });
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
          record.transforms.push({ op: "scale", args: [sx, sy] });
          mat = { ...mat, a: mat.a * sx, b: mat.b * sx, c: mat.c * sy, d: mat.d * sy };
        };
      }
      if (prop === "translate") {
        return (x: number, y: number) => {
          record.transforms.push({ op: "translate", args: [x, y] });
          mat = { ...mat, e: mat.e + mat.a * x + mat.c * y, f: mat.f + mat.b * x + mat.d * y };
        };
      }
      if (prop === "transform") {
        return (a: number, b: number, c: number, d: number, e: number, f: number) => {
          record.transforms.push({ op: "transform", args: [a, b, c, d, e, f] });
          mat = {
            a: mat.a * a + mat.c * b,
            b: mat.b * a + mat.d * b,
            c: mat.a * c + mat.c * d,
            d: mat.b * c + mat.d * d,
            e: mat.a * e + mat.c * f + mat.e,
            f: mat.b * e + mat.d * f + mat.f
          };
        };
      }
      if (prop === "beginPath" || prop === "moveTo" || prop === "lineTo" || prop === "bezierCurveTo" || prop === "closePath") {
        return () => {};
      }
      if (prop === "clip") {
        return (rule?: string) => {
          record.clips.push(rule ?? "nonzero");
        };
      }
      if (prop === "fill") {
        return (rule?: string) => {
          record.fills.push({
            fill: t.fillStyle,
            rule: rule ?? "nonzero",
            blend: String(t.globalCompositeOperation),
            alpha: Number(t.globalAlpha)
          });
        };
      }
      if (prop === "stroke") {
        return () => {
          record.strokes.push({
            color: String(t.strokeStyle),
            width: Number(t.lineWidth),
            cap: String(t.lineCap),
            join: String(t.lineJoin),
            dash: [...dash],
            phase: Number(t.lineDashOffset),
            blend: String(t.globalCompositeOperation)
          });
        };
      }
      if (prop === "fillRect") {
        return (x: number, y: number, w: number, h: number) => {
          record.fillRects.push({
            fill: t.fillStyle,
            x: Number(x),
            y: Number(y),
            w: Number(w),
            h: Number(h),
            alpha: Number(t.globalAlpha),
            blend: String(t.globalCompositeOperation)
          });
        };
      }
      if (prop === "fillText") {
        return (text: unknown, x: number, y: number) => {
          record.texts.push({
            kind: "fill",
            text: String(text),
            x: Number(x),
            y: Number(y),
            font: String(t.font),
            fill: String(t.fillStyle),
            stroke: String(t.strokeStyle),
            lineWidth: Number(t.lineWidth),
            mat: { ...mat }
          });
        };
      }
      if (prop === "strokeText") {
        return (text: unknown, x: number, y: number) => {
          record.texts.push({
            kind: "stroke",
            text: String(text),
            x: Number(x),
            y: Number(y),
            font: String(t.font),
            fill: String(t.fillStyle),
            stroke: String(t.strokeStyle),
            lineWidth: Number(t.lineWidth),
            mat: { ...mat }
          });
        };
      }
      if (prop === "drawImage") {
        return (source: unknown, ...rest: unknown[]) => {
          record.images.push({
            source,
            args: rest.map(Number),
            alpha: Number(t.globalAlpha),
            blend: String(t.globalCompositeOperation)
          });
        };
      }
      if (prop === "putImageData") {
        return () => {
          record.putImageData++;
        };
      }
      if (prop === "getImageData") {
        return (_x: number, _y: number, w: number, h: number) => ({
          data: new Uint8ClampedArray(w * h * 4),
          width: w,
          height: h
        });
      }
      if (prop === "createLinearGradient") {
        return (...args: number[]) => {
          const g: GradientRec = { kind: "linear", args, stops: [] };
          record.gradients.push(g);
          return { addColorStop: (pos: number, color: string) => g.stops.push({ pos, color }) };
        };
      }
      if (prop === "createRadialGradient") {
        return (...args: number[]) => {
          const g: GradientRec = { kind: "radial", args, stops: [] };
          record.gradients.push(g);
          return { addColorStop: (pos: number, color: string) => g.stops.push({ pos, color }) };
        };
      }
      if (prop === "setLineDash") {
        return (arr: number[]) => {
          dash = Array.from(arr);
        };
      }
      if (prop === "getLineDash") {
        return () => [...dash];
      }
      return () => {};
    },
    set(t, prop: string, value) {
      t[prop] = value;
      return true;
    }
  });
  return ctx as unknown as CanvasRenderingContext2D;
}

const origImgSrc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
const origImgNw = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "naturalWidth");
const origImgNh = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "naturalHeight");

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
        if (s.includes("bad")) this.onerror?.(new Event("error"));
        else this.onload?.(new Event("load"));
      });
    }
  });
  Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", {
    configurable: true,
    get: () => 0
  });
  Object.defineProperty(HTMLImageElement.prototype, "naturalHeight", {
    configurable: true,
    get: () => 0
  });
}

function restoreImageStub(): void {
  if (origImgSrc) Object.defineProperty(HTMLImageElement.prototype, "src", origImgSrc);
  if (origImgNw) Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", origImgNw);
  if (origImgNh) Object.defineProperty(HTMLImageElement.prototype, "naturalHeight", origImgNh);
}

class MockImageData {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  constructor(data: Uint8ClampedArray, w: number, h: number) {
    this.data = data;
    this.width = w;
    this.height = h;
  }
}

function rect(x: number, y: number, w: number, h: number): PdfPathOp[] {
  return [
    ["m", x, y],
    ["l", x + w, y],
    ["l", x + w, y + h],
    ["l", x, y + h],
    ["h"]
  ];
}

function makeDoc(): PdfDoc {
  const page1: PdfCommand[] = [
    { op: "save" },
    { op: "clip", path: rect(0, 0, 200, 100), evenOdd: false },
    { op: "paint", path: rect(10, 10, 40, 40), fill: "rgb(255,0,0)" },
    { op: "paint", path: rect(0, 0, 30, 30), fill: "rgb(0,0,255)", evenOdd: true },
    { op: "paint", path: rect(20, 20, 10, 10), fill: "rgba(0,0,0,0.5)", blend: "multiply" },
    {
      op: "paint",
      path: [
        ["m", 0, 0],
        ["l", 10, 10]
      ],
      stroke: { color: "rgb(0,128,0)", width: 2, cap: 1, join: 1, miter: 10, dash: [3, 1], phase: 0 }
    },
    {
      op: "fillShading",
      path: rect(0, 0, 200, 100),
      shading: {
        kind: "axial",
        x0: 0,
        y0: 0,
        x1: 200,
        y1: 0,
        extend: true,
        stops: [
          { pos: 0, color: "#ff0000" },
          { pos: 1, color: "#0000ff" }
        ]
      },
      matrix: [1, 0, 0, 1, 0, 0]
    },
    {
      op: "shading",
      shading: {
        kind: "radial",
        x0: 100,
        y0: 50,
        r0: 0,
        x1: 100,
        y1: 50,
        r1: 40,
        extend: true,
        stops: [
          { pos: 0, color: "#ffffff" },
          { pos: 1, color: "#000000" }
        ]
      },
      matrix: [1, 0, 0, 1, 0, 0],
      alpha: 0.5
    },
    { op: "image", asset: "raw1", matrix: [1, 0, 0, 1, 0, 0], alpha: 0.5 },
    { op: "image", asset: "jpeg1", matrix: [1, 0, 0, 1, 0, 0] },
    { op: "image", asset: "missing", matrix: [1, 0, 0, 1, 0, 0] },
    { op: "image", asset: "badRaw", matrix: [1, 0, 0, 1, 0, 0] },
    {
      op: "text",
      matrix: [1, 0, 0, 1, 20, 30],
      fontSize: 12,
      hScale: 1,
      rise: 0,
      color: "rgb(0,0,0)",
      renderMode: 0,
      font: { family: "Helvetica", bold: false, italic: false },
      glyphs: [
        { text: "A", x: 0 },
        { text: "B", x: 8 }
      ]
    },
    { op: "imagePlaceholder", matrix: [200, 0, 0, 100, 0, 0], label: "[IMG]" },
    { op: "restore" }
  ];
  const page2: PdfCommand[] = [
    {
      op: "text",
      matrix: [1, 0, 0, 1, 10, 10],
      fontSize: 10,
      hScale: 1,
      rise: 0,
      color: "rgb(0,0,0)",
      strokeColor: "rgb(0,0,255)",
      strokeWidth: 1.5,
      renderMode: 2,
      font: { family: "Helvetica", bold: true, italic: true },
      glyphs: [{ text: "P2", x: 0 }]
    }
  ];
  return {
    format: "pdf",
    version: "1.4",
    pageCount: 2,
    pages: [
      { box: [0, 0, 200, 100], width: 200, height: 100, rotation: 0, commands: page1 },
      { box: [0, 0, 120, 60], width: 120, height: 60, rotation: 90, commands: page2 }
    ],
    images: {
      raw1: { kind: "raw", width: 2, height: 1, rgba: new Uint8Array(8) },
      jpeg1: { kind: "jpeg", data: new Uint8Array([0xff, 0xd8]), width: 10, height: 10 },
      badRaw: { kind: "raw", width: 0, height: 0, rgba: new Uint8Array(0) }
    }
  };
}

function makeHost(container: HTMLElement, warnings: string[]): RenderHost {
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
    signal: ac.signal
  };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await new Promise<void>(r => setTimeout(r, 80));
}

function pageLabel(el: HTMLElement): string | null {
  return el.querySelector(".openloom-fileviewer-pdf-page")?.textContent ?? null;
}

function hasPageTurnButtons(el: HTMLElement): boolean {
  return Array.from(el.querySelectorAll("button")).some(b => b.textContent === "上一页" || b.textContent === "下一页");
}

describe("pdf 渲染器", () => {
  let container: HTMLElement;

  beforeEach(() => {
    rec = {
      fills: [],
      strokes: [],
      fillRects: [],
      clips: [],
      texts: [],
      images: [],
      putImageData: 0,
      gradients: [],
      transforms: []
    };
    installImageStub();
    vi.stubGlobal("ImageData", MockImageData);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function () {
      return makeCtx(rec) as unknown as CanvasRenderingContext2D;
    } as never);
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    restoreImageStub();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    container.remove();
  });

  function mount(doc: PdfDoc = makeDoc(), warnings: string[] = []) {
    return createPdfRenderer(doc, makeHost(container, warnings));
  }

  it("渲染首页：工具栏、样式表与 paint / stroke / 渐变 / 图像 / 文本 / 占位标签绘制", async () => {
    const warnings: string[] = [];
    const renderer = mount(makeDoc(), warnings);
    renderer.render();
    await flush();

    expect(document.getElementById("openloom-fileviewer-pdf-style")).toBeTruthy();
    expect(pageLabel(container)).toBe("第 1 / 2 页");
    // 连续滚动视图不再提供上一页/下一页按钮
    expect(hasPageTurnButtons(container)).toBe(false);
    expect(container.querySelector(".openloom-fileviewer-pdf-hint")?.textContent).toBe("← → 翻页 · 连续滚动 · 双击图片放大");

    // paint：填充、evenodd、混合模式（save/restore 恢复 source-over）
    expect(rec.fills.some(f => f.fill === "rgb(255,0,0)" && f.rule === "nonzero" && f.blend === "source-over")).toBe(true);
    expect(rec.fills.some(f => f.fill === "rgb(0,0,255)" && f.rule === "evenodd")).toBe(true);
    expect(rec.fills.some(f => f.fill === "rgba(0,0,0,0.5)" && f.blend === "multiply")).toBe(true);
    // 描边样式与虚线
    const st = rec.strokes.find(s => s.color === "rgb(0,128,0)");
    expect(st).toBeTruthy();
    expect(st!.width).toBe(2);
    expect(st!.cap).toBe("round");
    expect(st!.join).toBe("round");
    expect(st!.dash).toEqual([3, 1]);
    expect(st!.phase).toBe(0);
    expect(rec.clips).toContain("nonzero");

    // 渐变
    const axial = rec.gradients.find(g => g.kind === "linear");
    expect(axial).toBeTruthy();
    expect(axial!.args).toEqual([0, 0, 200, 0]);
    expect(axial!.stops).toEqual([
      { pos: 0, color: "#ff0000" },
      { pos: 1, color: "#0000ff" }
    ]);
    const radial = rec.gradients.find(g => g.kind === "radial");
    expect(radial).toBeTruthy();
    expect(radial!.args).toEqual([100, 50, 0, 100, 50, 40]);
    expect(radial!.stops).toEqual([
      { pos: 0, color: "#ffffff" },
      { pos: 1, color: "#000000" }
    ]);

    // 白底、fillShading 裁剪区与半透明 shading 铺满页面
    expect(rec.fillRects.some(r => r.fill === "#fff" && r.x === 0 && r.y === 0 && r.w === 200 && r.h === 100)).toBe(true);
    expect(rec.fillRects.some(r => typeof r.fill === "object" && r.w === 200 && r.h === 100 && r.alpha === 1)).toBe(true);
    expect(rec.fillRects.some(r => typeof r.fill === "object" && r.w === 202 && r.h === 102 && r.alpha === 0.5)).toBe(true);

    // 文本：A/B 字形位置、字体、颜色与页面翻转/文本矩阵累积
    const a = rec.texts.find(t => t.text === "A");
    expect(a).toBeTruthy();
    expect(a!.kind).toBe("fill");
    expect(a!.x).toBe(0);
    expect(a!.y).toBe(0);
    expect(a!.font).toBe("12px Helvetica");
    expect(a!.fill).toBe("rgb(0,0,0)");
    // 累积矩阵含 100% 的 pt→px 换算（96/72 = 4/3）
    expect(a!.mat.a).toBeCloseTo(4 / 3, 5);
    expect(a!.mat.b).toBeCloseTo(0, 5);
    expect(a!.mat.c).toBeCloseTo(0, 5);
    expect(a!.mat.d).toBeCloseTo(4 / 3, 5);
    expect(a!.mat.e).toBeCloseTo(80 / 3, 5);
    expect(a!.mat.f).toBeCloseTo(280 / 3, 5);
    const b = rec.texts.find(t => t.text === "B");
    expect(b).toBeTruthy();
    expect(b!.x).toBe(8);

    // 占位标签
    const ph = rec.texts.find(t => t.text === "[IMG]");
    expect(ph).toBeTruthy();
    // 字体大小经变换矩阵计算可能有浮点尾数（如 100×0.14），按数值近似比较
    expect(parseFloat(ph!.font)).toBeCloseTo(14, 5);
    expect(ph!.font.endsWith("px sans-serif")).toBe(true);
    expect(ph!.fill).toBe("#667085");

    // 图像：raw 画布（半透明）与异步 JPEG 均被绘制；缺失/损坏资产跳过并仅告警一次
    const rawDraw = rec.images.find(i => (i.source as HTMLCanvasElement).tagName === "CANVAS" && i.args.join(",") === "0,0,1,1");
    expect(rawDraw).toBeTruthy();
    expect(rawDraw!.alpha).toBe(0.5);
    expect((rawDraw!.source as HTMLCanvasElement).width).toBe(2);
    expect((rawDraw!.source as HTMLCanvasElement).height).toBe(1);
    expect(rec.putImageData).toBeGreaterThanOrEqual(1);
    const jpegDraw = rec.images.find(i => (i.source as HTMLImageElement).tagName === "IMG");
    expect(jpegDraw).toBeTruthy();
    expect(warnings).toEqual(["pdf.image"]);

    renderer.destroy?.();
  });

  it("连续滚动：键盘定位页面并同步角标，边界不越界，横向边缘手势被拦截", async () => {
    const warnings: string[] = [];
    const renderer = mount(makeDoc(), warnings);
    renderer.render();
    await flush();

    // 连续滚动下所有页面一次性排布；第 2 页含旋转 90 与描边文本
    expect(container.querySelectorAll(".openloom-fileviewer-pdf-holder").length).toBe(2);
    const fillP2 = rec.texts.find(t => t.text === "P2" && t.kind === "fill");
    const strokeP2 = rec.texts.find(t => t.text === "P2" && t.kind === "stroke");
    expect(fillP2).toBeTruthy();
    expect(strokeP2).toBeTruthy();
    expect(fillP2!.font).toBe("italic bold 10px Helvetica");
    expect(fillP2!.fill).toBe("rgb(0,0,0)");
    expect(strokeP2!.stroke).toBe("rgb(0,0,255)");
    expect(strokeP2!.lineWidth).toBe(1.5);
    // rotation 90：applyPageTransform 施加 (0,1,1,0,-y0,-x0)，累积矩阵含 100% 的 pt→px 换算
    expect(rec.transforms.some(t => t.op === "transform" && t.args.join(",") === "0,1,1,0,0,0")).toBe(true);
    expect(fillP2!.mat.a).toBeCloseTo(0, 5);
    expect(fillP2!.mat.b).toBeCloseTo(4 / 3, 5);
    expect(fillP2!.mat.c).toBeCloseTo(-4 / 3, 5);
    expect(fillP2!.mat.d).toBeCloseTo(0, 5);
    expect(fillP2!.mat.e).toBeCloseTo(40 / 3, 5);
    expect(fillP2!.mat.f).toBeCloseTo(40 / 3, 5);

    // 多页时左下角页码角标同步显示当前页
    const badge = (): HTMLElement | null => container.querySelector(".openloom-fileviewer-page-badge");
    expect(badge()?.textContent).toBe("1 / 2");
    expect(badge()?.getAttribute("data-total")).toBe("2");
    // 第一页向前越界
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
    expect(pageLabel(container)).toBe("第 1 / 2 页");
    expect(badge()?.textContent).toBe("1 / 2");

    // 键盘向后跳至第二页
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    expect(pageLabel(container)).toBe("第 2 / 2 页");
    expect(badge()?.textContent).toBe("2 / 2");

    // 第二页继续向后无变化
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown" }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: " " }));
    expect(pageLabel(container)).toBe("第 2 / 2 页");

    // PageUp / 空格 / ArrowLeft 往返
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "PageUp" }));
    expect(pageLabel(container)).toBe("第 1 / 2 页");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: " " }));
    expect(pageLabel(container)).toBe("第 2 / 2 页");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
    expect(pageLabel(container)).toBe("第 1 / 2 页");

    // 焦点在 SELECT 上时按键翻页被忽略
    const sel = container.querySelector("select") as HTMLSelectElement;
    sel.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(pageLabel(container)).toBe("第 1 / 2 页");

    // 横向主导且无横向滚动空间时拦截默认手势，避免触发浏览器右滑返回；纵向滑动不拦截
    const scroll = container.querySelector(".openloom-fileviewer-pdf-scroll") as HTMLElement;
    const touchEv = (type: string, touches: Array<{ clientX: number; clientY: number }>): Event => {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(ev, "touches", { value: touches });
      Object.defineProperty(ev, "changedTouches", { value: touches });
      return ev;
    };
    scroll.dispatchEvent(touchEv("touchstart", [{ clientX: 300, clientY: 200 }]));
    const move = touchEv("touchmove", [{ clientX: 280, clientY: 202 }]);
    scroll.dispatchEvent(move);
    expect(move.defaultPrevented).toBe(true);
    scroll.dispatchEvent(touchEv("touchend", [{ clientX: 280, clientY: 202 }]));

    scroll.dispatchEvent(touchEv("touchstart", [{ clientX: 200, clientY: 200 }]));
    const verticalMove = touchEv("touchmove", [{ clientX: 201, clientY: 150 }]);
    scroll.dispatchEvent(verticalMove);
    expect(verticalMove.defaultPrevented).toBe(false);
    scroll.dispatchEvent(touchEv("touchend", [{ clientX: 201, clientY: 150 }]));

    renderer.destroy?.();
  });

  it("页码跳转：输入回车或点击跳转，越界夹取、非数字清空，单页禁用", () => {
    const warnings: string[] = [];
    const renderer = mount(makeDoc(), warnings);
    renderer.render();
    const input = container.querySelector<HTMLInputElement>(".openloom-fileviewer-pdf-goto-input")!;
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
    const singleRenderer = createPdfRenderer(
      { ...base, pageCount: 1, pages: [base.pages[0]] },
      makeHost(singleContainer, [])
    );
    singleRenderer.render();
    expect(singleContainer.querySelector<HTMLInputElement>(".openloom-fileviewer-pdf-goto-input")?.disabled).toBe(true);
    expect(
      Array.from(singleContainer.querySelectorAll("button")).find(b => b.textContent === "跳转")?.disabled
    ).toBe(true);
    singleRenderer.destroy?.();
    singleContainer.remove();
  });

  it("链接注释渲染为透明热区层：随页面旋转变换、忽略非法协议，点击弹确认框", async () => {
    const doc = makeDoc();
    doc.pages[0].links = [
      { rect: [20, 20, 80, 50], url: "https://example.com/a" },
      { rect: [0, 0, 10, 10], url: "javascript:alert(1)" }
    ];
    // 第二页 rotation 90：box 120×60 旋转后显示尺寸 60×120；矩阵 [0,1,1,0,-y0,-x0] 把用户空间 rect 映射到显示空间
    doc.pages[1] = {
      box: [0, 0, 120, 60],
      width: 60,
      height: 120,
      rotation: 90,
      commands: [],
      links: [{ rect: [10, 20, 110, 50], url: "mailto:someone@example.com" }]
    };
    const warnings: string[] = [];
    const renderer = mount(doc, warnings);
    renderer.render();
    await flush();

    const holders = container.querySelectorAll(".openloom-fileviewer-pdf-holder");
    expect(holders).toHaveLength(2);
    const firstLinks = Array.from(holders[0].querySelectorAll<HTMLAnchorElement>(".openloom-fileviewer-pdf-link"));
    expect(firstLinks).toHaveLength(1);
    expect(firstLinks[0].getAttribute("href")).toBe("https://example.com/a");
    expect(firstLinks[0].getAttribute("target")).toBeNull();
    expect(firstLinks[0].getAttribute("rel")).toBe("noopener noreferrer");
    // 首页 200×100：用户空间 y 向上 → 显示空间 y 翻转，rect [20,20,80,50] → 显示 [20,50]-[80,80]
    expect(firstLinks[0].style.left).toBe("10%");
    expect(firstLinks[0].style.top).toBe("50%");
    expect(firstLinks[0].style.width).toBe("30%");
    expect(firstLinks[0].style.height).toBe("30%");

    linkConfirmMock.mockClear();
    const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
    firstLinks[0].dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(linkConfirmMock).toHaveBeenCalledTimes(1);
    expect(linkConfirmMock).toHaveBeenCalledWith({ url: "https://example.com/a" });

    const second = holders[1].querySelector<HTMLAnchorElement>(".openloom-fileviewer-pdf-link")!;
    expect(second).not.toBeNull();
    expect(parseFloat(second.style.left)).toBeCloseTo((20 / 60) * 100, 2);
    expect(parseFloat(second.style.top)).toBeCloseTo((10 / 120) * 100, 2);
    expect(parseFloat(second.style.width)).toBeCloseTo((30 / 60) * 100, 2);
    expect(parseFloat(second.style.height)).toBeCloseTo((100 / 120) * 100, 2);
    renderer.destroy?.();
  });

  it("当前页图片异步加载期间显示页面级加载提示，加载完成后移除", async () => {
    const warnings: string[] = [];
    const renderer = mount(makeDoc(), warnings);
    renderer.render();
    const loading = container.querySelector(".openloom-fileviewer-loading-floating");
    expect(loading).not.toBeNull();
    expect(loading?.textContent).toContain("正在渲染页面");
    await flush();
    expect(container.querySelector(".openloom-fileviewer-loading-floating")).toBeNull();
    renderer.destroy?.();
  });

  it("缩放切换改变 holder 与画布尺寸，选项符合规格", () => {
    const warnings: string[] = [];
    const renderer = mount(makeDoc(), warnings);
    renderer.render();

    const sel = container.querySelector("select") as HTMLSelectElement;
    expect(sel.getAttribute("aria-label")).toBe("缩放比例");
    expect(Array.from(sel.options).map(o => o.textContent)).toEqual([
      "适应窗口",
      "50%",
      "75%",
      "100%",
      "125%",
      "150%",
      "200%",
      "300%"
    ]);
    // 默认 100%：PDF 用户单位 pt 按 96dpi 换算 CSS 像素（× 4/3）
    expect(sel.value).toBe("1");
    const holder = container.querySelector(".openloom-fileviewer-pdf-holder") as HTMLElement;
    expect(holder.style.width).toBe("267px");
    expect(holder.style.height).toBe("133px");

    sel.value = "2";
    sel.dispatchEvent(new Event("change"));
    let canvas = container.querySelector("canvas") as HTMLCanvasElement;
    expect(canvas.style.width).toBe("533px");
    expect(canvas.style.height).toBe("267px");
    expect(canvas.width).toBe(533);
    expect(canvas.height).toBe(267);
    expect(holder.style.width).toBe("533px");
    expect(holder.style.height).toBe("267px");

    sel.value = "0.5";
    sel.dispatchEvent(new Event("change"));
    canvas = container.querySelector("canvas") as HTMLCanvasElement;
    expect(canvas.style.width).toBe("133px");
    expect(canvas.style.height).toBe("67px");

    // 无布局宽高时适应窗口按 100% 处理
    sel.value = "fit";
    sel.dispatchEvent(new Event("change"));
    canvas = container.querySelector("canvas") as HTMLCanvasElement;
    expect(canvas.style.width).toBe("267px");
    expect(canvas.style.height).toBe("133px");

    renderer.destroy?.();
  });

  it("移动端双指缩放：按两指距离比例缩放并在松开后结束", async () => {
    const renderer = mount(makeDoc(), []);
    renderer.render();
    await flush();

    const scroll = container.querySelector(".openloom-fileviewer-pdf-scroll") as HTMLElement;
    const sel = container.querySelector("select") as HTMLSelectElement;
    const holder = container.querySelector(".openloom-fileviewer-pdf-holder") as HTMLElement;
    expect(holder.style.width).toBe("267px");
    expect(sel.value).toBe("1");
    const touchEv = (type: string, touches: Array<{ clientX: number; clientY: number }>): Event => {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(ev, "touches", { value: touches });
      return ev;
    };

    // 两指距离 100 → 200：2 倍
    scroll.dispatchEvent(touchEv("touchstart", [{ clientX: 100, clientY: 100 }, { clientX: 100, clientY: 200 }]));
    const move = touchEv("touchmove", [{ clientX: 100, clientY: 50 }, { clientX: 100, clientY: 250 }]);
    scroll.dispatchEvent(move);
    expect(move.defaultPrevented).toBe(true);
    expect(sel.value).toBe("2");
    expect(holder.style.width).toBe("533px");
    expect(holder.style.height).toBe("267px");

    // 距离 100 → 1000：10 倍被夹取到上限 400%
    scroll.dispatchEvent(touchEv("touchmove", [{ clientX: 100, clientY: 0 }, { clientX: 100, clientY: 1000 }]));
    expect(sel.value).toBe("__custom__");
    expect(sel.options[sel.options.length - 1].textContent).toBe("400%");
    expect(holder.style.width).toBe("1067px");

    // 松开后移动不再缩放
    scroll.dispatchEvent(touchEv("touchend", []));
    scroll.dispatchEvent(touchEv("touchmove", [{ clientX: 100, clientY: 100 }, { clientX: 100, clientY: 200 }]));
    expect(holder.style.width).toBe("1067px");

    // 单指触摸不阻止默认滚动
    const single = touchEv("touchstart", [{ clientX: 100, clientY: 100 }]);
    scroll.dispatchEvent(single);
    expect(single.defaultPrevented).toBe(false);

    renderer.destroy?.();
  });

  it("默认缩放：PC 按 1.5 倍阈值判定、无尺寸延迟补判，移动端默认适应窗口", () => {
    const c1 = document.createElement("div");
    document.body.appendChild(c1);
    const r1 = createPdfRenderer(makeDoc(), makeHost(c1, []));
    const scroll1 = c1.querySelector(".openloom-fileviewer-pdf-scroll") as HTMLElement;
    r1.render();
    const sel1 = c1.querySelector("select") as HTMLSelectElement;
    // 无布局尺寸：保留 100%
    expect(sel1.value).toBe("1");
    // 尺寸就绪后：页面 267x133，可用区域 168x168，宽度超过 1.5 倍 → 适应窗口
    Object.defineProperty(scroll1, "clientWidth", { value: 200, configurable: true });
    Object.defineProperty(scroll1, "clientHeight", { value: 200, configurable: true });
    r1.resize?.(200, 200);
    expect(sel1.value).toBe("fit");
    const holder1 = c1.querySelector(".openloom-fileviewer-pdf-holder") as HTMLElement;
    expect(holder1.style.width).toBe("168px");
    r1.destroy?.();
    c1.remove();

    // PC 渲染区域足够大：保持 100%
    const c2 = document.createElement("div");
    document.body.appendChild(c2);
    const r2 = createPdfRenderer(makeDoc(), makeHost(c2, []));
    const scroll2 = c2.querySelector(".openloom-fileviewer-pdf-scroll") as HTMLElement;
    Object.defineProperty(scroll2, "clientWidth", { value: 2000, configurable: true });
    Object.defineProperty(scroll2, "clientHeight", { value: 2000, configurable: true });
    r2.render();
    expect((c2.querySelector("select") as HTMLSelectElement).value).toBe("1");
    expect((c2.querySelector(".openloom-fileviewer-pdf-holder") as HTMLElement).style.width).toBe("267px");
    r2.destroy?.();
    c2.remove();

    // 移动端无尺寸也默认适应窗口
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({ matches: true, media: query }))
    );
    const c3 = document.createElement("div");
    document.body.appendChild(c3);
    const r3 = createPdfRenderer(makeDoc(), makeHost(c3, []));
    r3.render();
    expect((c3.querySelector("select") as HTMLSelectElement).value).toBe("fit");
    r3.destroy?.();
    c3.remove();
  });

  it("空文档显示没有可显示的页面且控件禁用", () => {
    const warnings: string[] = [];
    const renderer = mount({ format: "pdf", pageCount: 0, pages: [], images: {} }, warnings);
    renderer.render();

    expect(pageLabel(container)).toBe("无页面");
    expect(hasPageTurnButtons(container)).toBe(false);
    const gotoBtn = Array.from(container.querySelectorAll("button")).find(b => b.textContent === "跳转");
    expect(gotoBtn?.disabled).toBe(true);
    const holder = container.querySelector(".openloom-fileviewer-pdf-holder") as HTMLElement;
    expect(holder.textContent).toBe("没有可显示的页面");
    expect(container.querySelector("canvas")).toBeNull();
    expect(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    }).not.toThrow();
    expect(pageLabel(container)).toBe("无页面");

    renderer.destroy?.();
  });

  it("双击图片区域打开灯箱，空白/无布局/切页/destroy 后不触发", async () => {
    lightboxMock.mockClear();
    const doc: PdfDoc = {
      format: "pdf",
      version: "1.4",
      pageCount: 2,
      pages: [
        {
          box: [0, 0, 600, 400],
          width: 600,
          height: 400,
          rotation: 0,
          commands: [{ op: "image", asset: "pic", matrix: [200, 0, 0, 150, 50, 60] }]
        },
        { box: [0, 0, 600, 400], width: 600, height: 400, rotation: 0, commands: [] }
      ],
      images: { pic: { kind: "jpeg", data: new Uint8Array([0xff, 0xd8]), width: 40, height: 30 } }
    };
    const renderer = mount(doc, []);
    renderer.render();
    await flush();
    const holder = container.querySelector(".openloom-fileviewer-pdf-holder") as HTMLElement;
    holder.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 800, height: 533, right: 800, bottom: 533, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;

    // 空白区域不命中
    holder.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 700, clientY: 60 }));
    expect(lightboxMock).not.toHaveBeenCalled();

    // 图片区域：PDF 坐标 50..250 × 60..210，100% 下按 96dpi 换算 → holder 66.7..333.3 × 253.3..453.3
    holder.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 150, clientY: 300 }));
    expect(lightboxMock).toHaveBeenCalledTimes(1);
    const opts = lightboxMock.mock.calls[0][0];
    expect(opts.title).toBe("图片预览 · 第 1 页");
    expect(opts.source).toBeTruthy();

    // 空 holder 尺寸（无布局）时不命中
    holder.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    holder.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 150, clientY: 300 }));
    expect(lightboxMock).toHaveBeenCalledTimes(1);
    holder.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 800, height: 533, right: 800, bottom: 533, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;

    // 第 2 页无图：在其上双击同坐标不命中
    const holders = container.querySelectorAll(".openloom-fileviewer-pdf-holder");
    const secondHolder = holders[1] as HTMLElement;
    secondHolder.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 800, height: 533, right: 800, bottom: 533, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    secondHolder.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 150, clientY: 300 }));
    expect(lightboxMock).toHaveBeenCalledTimes(1);
    // 连续滚动下第 1 页仍可命中
    holder.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 150, clientY: 300 }));
    expect(lightboxMock).toHaveBeenCalledTimes(2);

    // destroy 后解绑
    renderer.destroy?.();
    holder.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 150, clientY: 300 }));
    expect(lightboxMock).toHaveBeenCalledTimes(2);
  });

  it("destroy 清理 DOM、解绑键盘监听并取消待处理图像", async () => {
    const warnings: string[] = [];
    const renderer = mount(makeDoc(), warnings);
    renderer.render();
    expect(container.querySelector("canvas")).toBeTruthy();

    renderer.destroy?.();
    expect(container.innerHTML).toBe("");
    const before = rec.texts.length;
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    await flush();
    expect(rec.texts.length).toBe(before);
    expect(() => renderer.destroy?.()).not.toThrow();
  });
});
