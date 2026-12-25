// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenderHost } from "@open-loom.com/fileviewer-core";
import { createVisioRenderer } from "../render";
import type { VisioDoc } from "../model";

interface Rec {
  fillTexts: string[];
  fills: number;
  strokes: number;
  paths: number;
  fillRects: string[];
  bgRects: Array<{ x: number; y: number; w: number; h: number; style: string }>;
  clips: number;
  fillTextYs: number[];
}

function makeCtx(rec: Rec): CanvasRenderingContext2D {
  const gradient = { addColorStop() {} };
  let fillStyle = "";
  const ctx: Record<string, unknown> = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
    },
    save() {},
    restore() {},
    scale() {},
    setTransform() {},
    transform() {},
    translate() {},
    beginPath() {
      rec.paths++;
    },
    closePath() {},
    moveTo() {},
    lineTo() {},
    bezierCurveTo() {},
    quadraticCurveTo() {},
    rect() {},
    clip() {
      rec.clips++;
    },
    fill() {
      rec.fills++;
    },
    stroke() {
      rec.strokes++;
    },
    fillRect(x: number, y: number, w: number, h: number) {
      rec.fillRects.push(fillStyle);
      rec.bgRects.push({ x, y, w, h, style: fillStyle });
    },
    clearRect() {},
    setLineDash() {},
    fillText(text: string, _x: number, y: number) {
      rec.fillTexts.push(text);
      rec.fillTextYs.push(y);
    },
    measureText(text: string) {
      return { width: text.length * 8 };
    },
    createLinearGradient() {
      return gradient;
    },
    createRadialGradient() {
      return gradient;
    },
    drawImage() {}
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

function makeDoc(overrides: Partial<VisioDoc> = {}): VisioDoc {
  return {
    format: "vsdx",
    pageCount: 1,
    pages: [
      {
        id: "0",
        name: "Page-1",
        width: 800,
        height: 600,
        background: "#FFFFFF",
        commands: [
          {
            op: "path",
            cmds: [
              { c: "M", x: 10, y: 10 },
              { c: "L", x: 200, y: 10 },
              { c: "L", x: 200, y: 150 },
              { c: "L", x: 10, y: 150 },
              { c: "Z" }
            ],
            fill: { kind: "linear", stops: [{ pos: 0, color: "#FF0000" }, { pos: 1, color: "#0000FF" }], angle: 0 },
            stroke: { color: "#000000", width: 2, dash: [4, 2], beginArrow: 1, endArrow: 5 },
            shadow: { color: "rgba(0,0,0,0.3)", offsetX: 4, offsetY: 4, blur: 2 }
          },
          {
            op: "text",
            matrix: [1, 0, 0, 1, 0, 0],
            width: 300,
            height: 80,
            verticalAlign: "top",
            margins: { top: 4, right: 4, bottom: 4, left: 4 },
            paragraphs: [
              {
                align: "center",
                bullet: false,
                indLeft: 0,
                indFirst: 0,
                indRight: 0,
                spaceBefore: 0,
                spaceAfter: 0,
                lineHeight: 1.2,
                runs: [
                  {
                    text: "Hello Visio",
                    fontFamily: "Calibri, sans-serif",
                    fontSize: 16,
                    color: "#112233",
                    bold: true,
                    underline: true
                  }
                ]
              }
            ]
          }
        ]
      }
    ],
    images: {},
    ...overrides
  };
}

describe("visio 渲染器", () => {
  let container: HTMLDivElement;
  let rec: Rec;

  beforeEach(() => {
    rec = { fillTexts: [], fills: 0, strokes: 0, paths: 0, fillRects: [], bgRects: [], clips: 0, fillTextYs: [] };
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

  it("渲染工具栏、页面画布与路径/文本指令", () => {
    const doc = makeDoc();
    const { host } = makeHost(container);
    const renderer = createVisioRenderer(doc, host);
    renderer.render();

    expect(container.querySelectorAll(".openloom-fileviewer-visio")).toHaveLength(1);
    expect(container.querySelector(".openloom-fileviewer-visio-holder canvas")).toBeTruthy();
    expect(container.querySelector(".openloom-fileviewer-visio-toolbar select")).toBeTruthy();
    // 底部页签（类似 Excel 工作表标签）而不是连续多页滚动
    const tabs = container.querySelectorAll(".openloom-fileviewer-visio-tab");
    expect(tabs).toHaveLength(1);
    expect(tabs[0].textContent).toBe("Page-1");
    expect(tabs[0].classList.contains("is-active")).toBe(true);
    expect(container.querySelectorAll(".openloom-fileviewer-visio-holder")).toHaveLength(1);
    expect(container.querySelector(".openloom-fileviewer-visio-page")).toBeFalsy();
    expect(container.querySelector(".openloom-fileviewer-visio-goto-input")).toBeFalsy();
    expect(rec.fills).toBeGreaterThanOrEqual(1);
    expect(rec.strokes).toBeGreaterThanOrEqual(1);
    expect(rec.fillTexts).toContain("Hello Visio");
  });

  it("多页文档通过底部页签切换，只渲染当前页", () => {
    const doc = makeDoc();
    const first = doc.pages[0];
    const second = JSON.parse(JSON.stringify(first)) as typeof first;
    second.name = "流程页";
    second.commands = [
      {
        op: "text",
        matrix: [1, 0, 0, 1, 0, 0],
        width: 200,
        height: 60,
        verticalAlign: "top",
        margins: { top: 2, right: 2, bottom: 2, left: 2 },
        paragraphs: [
          {
            align: "left",
            bullet: false,
            indLeft: 0,
            indFirst: 0,
            indRight: 0,
            spaceBefore: 0,
            spaceAfter: 0,
            lineHeight: 1.2,
            runs: [{ text: "Second Page", fontFamily: "sans-serif", fontSize: 12, color: "#000000" }]
          }
        ]
      }
    ];
    doc.pages.push(second);
    doc.pageCount = 2;
    const { host } = makeHost(container);
    const renderer = createVisioRenderer(doc, host);
    renderer.render();

    const tabs = Array.from(container.querySelectorAll<HTMLElement>(".openloom-fileviewer-visio-tab"));
    expect(tabs.map(t => t.textContent)).toEqual(["Page-1", "流程页"]);
    expect(tabs[0].classList.contains("is-active")).toBe(true);
    expect(container.querySelectorAll(".openloom-fileviewer-visio-holder")).toHaveLength(1);
    expect(rec.fillTexts).toContain("Hello Visio");
    expect(rec.fillTexts).not.toContain("Second Page");

    tabs[1].click();
    const after = Array.from(container.querySelectorAll<HTMLElement>(".openloom-fileviewer-visio-tab"));
    expect(after[0].classList.contains("is-active")).toBe(false);
    expect(after[1].classList.contains("is-active")).toBe(true);
    expect(after[1].getAttribute("aria-selected")).toBe("true");
    expect(container.querySelectorAll(".openloom-fileviewer-visio-holder")).toHaveLength(1);
    expect(rec.fillTexts).toContain("Second Page");
  });

  it("按文件保存的初始视图定位活动页、缩放与视口中心", () => {
    const doc = makeDoc();
    const second = JSON.parse(JSON.stringify(doc.pages[0])) as (typeof doc.pages)[number];
    second.name = "第二页";
    doc.pages.push(second);
    doc.pageCount = 2;
    doc.initialView = { pageIndex: 1, zoom: 2, centerX: 800, centerY: 600 };
    const { host } = makeHost(container);
    const renderer = createVisioRenderer(doc, host);
    renderer.render();

    const scroll = container.querySelector<HTMLElement>(".openloom-fileviewer-visio-scroll");
    expect(scroll).toBeTruthy();
    if (!scroll) return;
    Object.defineProperty(scroll, "clientWidth", { configurable: true, value: 1000 });
    Object.defineProperty(scroll, "clientHeight", { configurable: true, value: 800 });
    renderer.resize?.(1000, 800);

    const tabs = Array.from(container.querySelectorAll<HTMLElement>(".openloom-fileviewer-visio-tab"));
    expect(tabs[1].classList.contains("is-active")).toBe(true);
    const select = container.querySelector<HTMLSelectElement>(".openloom-fileviewer-visio-toolbar select");
    expect(select?.value).toBe("2");
    expect(scroll.scrollLeft).toBe(1100);
    expect(scroll.scrollTop).toBe(800);
  });

  it("大尺寸页面在桌面端保持 1x 画布分辨率，不被像素上限降采样", () => {
    const doc = makeDoc();
    doc.pages[0].width = 9449;
    doc.pages[0].height = 7559;
    doc.initialView = { pageIndex: 0, zoom: 0.98 };
    const { host } = makeHost(container);
    const renderer = createVisioRenderer(doc, host);
    renderer.render();

    const canvas = container.querySelector<HTMLCanvasElement>(".openloom-fileviewer-visio-holder canvas");
    expect(canvas).toBeTruthy();
    // 0.98 缩放下 CSS 宽约 9260px；桌面端应保留 1x 像素（此前 24M 像素上限会降到约 0.59x 导致明显模糊）
    expect(canvas?.width).toBeGreaterThanOrEqual(9200);
    expect(canvas?.height).toBeGreaterThanOrEqual(7400);
  });

  it("文本块背景色填充与多种箭头样式绘制", () => {
    const doc = makeDoc();
    doc.pages[0].commands = [
      {
        op: "path",
        cmds: [
          { c: "M", x: 10, y: 10 },
          { c: "L", x: 100, y: 10 }
        ],
        stroke: {
          color: "#000000",
          width: 2,
          beginArrow: 7,
          beginArrowSize: 2,
          endArrow: 5,
          endArrowSize: 2
        }
      },
      {
        op: "text",
        matrix: [1, 0, 0, 1, 0, 0],
        width: 120,
        height: 40,
        verticalAlign: "top",
        margins: { top: 2, right: 2, bottom: 2, left: 2 },
        background: "rgba(255,255,0,0.5)",
        paragraphs: [
          {
            align: "left",
            bullet: false,
            indLeft: 0,
            indFirst: 0,
            indRight: 0,
            spaceBefore: 0,
            spaceAfter: 0,
            lineHeight: 1.2,
            runs: [{ text: "Hi", fontFamily: "sans-serif", fontSize: 12, color: "#000000" }]
          }
        ]
      }
    ];
    const { host } = makeHost(container);
    const renderer = createVisioRenderer(doc, host);
    renderer.render();
    expect(rec.fillRects).toContain("rgba(255,255,0,0.5)");
    // 背景只贴合文字宽高，不铺满 120×40 的文本框（避免遮住经过文本框的连线）
    const bg = rec.bgRects.find(r => r.style === "rgba(255,255,0,0.5)");
    expect(bg).toBeTruthy();
    if (bg) {
      expect(bg.w).toBeCloseTo(16, 3);
      expect(bg.h).toBeCloseTo(14.4, 3);
      expect(bg.w).toBeLessThan(120);
      expect(bg.h).toBeLessThan(40);
    }
    // 端点箭头（5 stealth、7 空心菱形）会额外产生填充/描边
    expect(rec.fills).toBeGreaterThanOrEqual(1);
    expect(rec.strokes).toBeGreaterThanOrEqual(2);
  });

  it("闭合路径不绘制端点箭头", () => {
    const doc = makeDoc();
    doc.pages[0].commands = [
      {
        op: "path",
        cmds: [
          { c: "M", x: 10, y: 10 },
          { c: "L", x: 100, y: 10 },
          { c: "L", x: 100, y: 100 },
          { c: "L", x: 10, y: 100 },
          { c: "L", x: 10, y: 10 }
        ],
        fill: { kind: "solid", color: "#FFFFFF" },
        stroke: { color: "#000000", width: 2, endArrow: 4, beginArrow: 4 }
      }
    ];
    const { host } = makeHost(container);
    const renderer = createVisioRenderer(doc, host);
    renderer.render();
    // 仅一次填充与一次描边；闭合形状继承的箭头不得额外产生绘制
    expect(rec.fills).toBe(1);
    expect(rec.strokes).toBe(1);
  });

  it("旧版占位提示替代画布并展示 notice 文案", () => {
    const doc: VisioDoc = {
      format: "vsd",
      pageCount: 0,
      pages: [],
      images: {},
      notice: "暂不支持旧版 Visio 二进制格式，请另存为 .vsdx"
    };
    const { host } = makeHost(container);
    const renderer = createVisioRenderer(doc, host);
    renderer.render();

    const notice = container.querySelector(".openloom-fileviewer-visio-notice");
    expect(notice?.textContent).toContain(".vsdx");
    expect(container.querySelector(".openloom-fileviewer-visio-toolbar")).toBeFalsy();
    renderer.destroy?.();
    expect(container.querySelector(".openloom-fileviewer-visio")).toBeFalsy();
  });

  it("空页面列表显示占位说明", () => {
    const doc = makeDoc({ pageCount: 0, pages: [] });
    const { host } = makeHost(container);
    const renderer = createVisioRenderer(doc, host);
    renderer.render();
    expect(container.querySelector(".openloom-fileviewer-visio-empty")?.textContent).toContain("没有可显示的页面");
    renderer.destroy?.();
  });

  it("文本不裁剪到文本框，并按行高倍数排布多行", () => {
    const doc = makeDoc();
    doc.pages[0].commands = [
      {
        op: "text",
        matrix: [1, 0, 0, 1, 100, 100],
        width: 300,
        height: 26,
        verticalAlign: "middle",
        margins: { top: 4, right: 4, bottom: 4, left: 4 },
        paragraphs: [
          {
            align: "center",
            bullet: false,
            indLeft: 0,
            indFirst: 0,
            indRight: 0,
            spaceBefore: 0,
            spaceAfter: 0,
            lineHeight: 1.2,
            runs: [{ text: "标题不被裁剪", fontFamily: "sans-serif", fontSize: 26.67, color: "#000000" }]
          }
        ]
      }
    ];
    const { host } = makeHost(container);
    const renderer = createVisioRenderer(doc, host);
    renderer.render();
    // 文本框高度 26 小于行高 26.67*1.2=32，Visio 不裁剪到文本框，浏览器也不再 clip
    expect(rec.clips).toBe(0);
    expect(rec.fillTexts).toContain("标题不被裁剪");
    const titleY = rec.fillTextYs[0];
    // 垂直居中时首行中心超出文本框上下边距范围，仍按行高居中绘制
    expect(titleY).toBeCloseTo(4 + (26 - 8 - 26.67 * 1.2) / 2 + (26.67 * 1.2) / 2, 1);
  });

  it("destroy 清理挂载内容且幂等", () => {
    const doc = makeDoc();
    const { host } = makeHost(container);
    const renderer = createVisioRenderer(doc, host);
    renderer.render();
    expect(container.querySelector(".openloom-fileviewer-visio")).toBeTruthy();
    renderer.destroy?.();
    expect(container.querySelector(".openloom-fileviewer-visio")).toBeFalsy();
    expect(() => renderer.destroy?.()).not.toThrow();
    expect(container.childNodes.length).toBe(0);
  });
});
