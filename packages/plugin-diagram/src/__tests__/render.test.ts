// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenderHost } from "@open-loom.com/fileviewer-core";
import { createDiagramRenderer } from "../render";
import type { DiagramDoc, DiagramItem } from "../model";

interface DrawRec {
  texts: Array<{ text: string; x: number; y: number }>;
  fillRects: number;
}

function makeRec(): DrawRec {
  return { texts: [], fillRects: 0 };
}

function makeCtx(rec: DrawRec): CanvasRenderingContext2D {
  const ctx: Record<string, unknown> = {
    fillStyle: "#000000",
    strokeStyle: "#000000",
    lineWidth: 1,
    lineJoin: "miter",
    lineCap: "butt",
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    save() {},
    restore() {},
    scale() {},
    translate() {},
    fillRect() {
      rec.fillRects++;
    },
    strokeRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    arc() {},
    ellipse() {},
    rect() {},
    setLineDash() {},
    closePath() {},
    stroke() {},
    fill() {},
    fillText(text: string, x: number, y: number) {
      rec.texts.push({ text: String(text), x, y });
    },
    measureText(text: string) {
      return { width: String(text).length * 7 };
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

function page(items: DiagramItem[], name = "第 1 页") {
  return { name, items };
}

function makeDoc(pages: Array<{ name: string; items: DiagramItem[] }>, format: DiagramDoc["format"] = "drawio"): DiagramDoc {
  return { format, kind: "figure", pages };
}

function textsOf(rec: DrawRec): string[] {
  return rec.texts.map(t => t.text);
}

describe("diagram 渲染器", () => {
  let container: HTMLDivElement;
  let rec: DrawRec;

  beforeEach(() => {
    rec = makeRec();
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

  it("挂载根元素、工具栏（格式/页面/缩放）并绘制当前页", () => {
    const doc = makeDoc([
      page(
        [
          { kind: "rect", x: 10, y: 10, w: 120, h: 60, text: "第一页节点" },
          { kind: "line", points: [10, 10, 130, 70], arrow: true, color: "#ff0000" }
        ],
        "页面一"
      ),
      page([{ kind: "text", x: 0, y: 0, w: 100, h: 24, text: "第二页文本", size: 16 }], "页面二")
    ]);
    const { host } = makeHost(container);
    const renderer = createDiagramRenderer(doc, host);
    renderer.render();

    const root = container.querySelector(".openloom-fileviewer-diagram");
    expect(root).toBeTruthy();
    expect(document.getElementById("openloom-fileviewer-diagram-style")).toBeTruthy();
    expect(root?.getAttribute("title")).toBeNull();

    const format = container.querySelector(".openloom-fileviewer-diagram-format");
    expect(format?.textContent).toBe("DRAWIO");

    const select = container.querySelector(".openloom-fileviewer-diagram-select") as HTMLSelectElement | null;
    expect(select).toBeTruthy();
    expect(Array.from(select!.options).map(o => o.textContent)).toEqual(["页面一", "页面二"]);

    const buttons = Array.from(container.querySelectorAll(".openloom-fileviewer-diagram-btn")).map(
      b => b.textContent
    );
    expect(buttons).toEqual(["缩小", "放大", "100%", "适应窗口"]);
    expect(container.querySelector(".openloom-fileviewer-diagram-zoom")?.textContent).toBe("100%");

    const canvas = container.querySelector(".openloom-fileviewer-diagram-stage canvas");
    expect(canvas).toBeTruthy();
    expect(rec.fillRects).toBeGreaterThanOrEqual(1);
    expect(textsOf(rec)).toContain("第一页节点");
    expect(canvas?.getAttribute("title")).toBeNull();

    renderer.destroy?.();
  });

  it("连续滚动：所有页面一次排布，下拉切换同步角标并定位", () => {
    const doc = makeDoc([
      page([{ kind: "rect", x: 0, y: 0, w: 100, h: 40, text: "第一页节点" }], "页面一"),
      page([{ kind: "text", x: 0, y: 0, w: 120, h: 24, text: "第二页文本", size: 16 }], "页面二")
    ]);
    const { host } = makeHost(container);
    const renderer = createDiagramRenderer(doc, host);
    renderer.render();
    // 连续滚动：两页内容一次渲染并排布
    expect(textsOf(rec)).toContain("第一页节点");
    expect(textsOf(rec)).toContain("第二页文本");
    expect(container.querySelectorAll(".openloom-fileviewer-diagram-stage canvas")).toHaveLength(2);
    const badge = (): HTMLElement | null => container.querySelector(".openloom-fileviewer-page-badge");
    expect(badge()?.textContent).toBe("1 / 2");
    expect(badge()?.getAttribute("data-total")).toBe("2");

    const before = rec.texts.length;
    const select = container.querySelector(".openloom-fileviewer-diagram-select") as HTMLSelectElement;
    select.value = "1";
    select.dispatchEvent(new Event("change"));
    // 已渲染页不重绘，仅同步当前页角标
    expect(rec.texts.length).toBe(before);
    expect(badge()?.textContent).toBe("2 / 2");
    expect(container.querySelectorAll(".openloom-fileviewer-diagram-stage canvas")).toHaveLength(2);

    select.value = "0";
    select.dispatchEvent(new Event("change"));
    expect(badge()?.textContent).toBe("1 / 2");

    renderer.destroy?.();
  });

  it("缩放按钮调整画布尺寸与百分比标签，100% 复位", () => {
    const doc = makeDoc([
      page([
        { kind: "rect", x: 0, y: 0, w: 120, h: 60 },
        { kind: "rect", x: 40, y: 20, w: 80, h: 40 }
      ])
    ]);
    const { host } = makeHost(container);
    const renderer = createDiagramRenderer(doc, host);
    renderer.render();

    const widthOf = (): number => {
      const canvas = container.querySelector(".openloom-fileviewer-diagram-stage canvas") as HTMLCanvasElement;
      return parseFloat(canvas.style.width);
    };
    const initialWidth = widthOf();
    expect(initialWidth).toBeGreaterThan(0);
    const zoomLabel = (): string =>
      (container.querySelector(".openloom-fileviewer-diagram-zoom") as HTMLElement).textContent || "";

    (container.querySelector(".openloom-fileviewer-diagram-zoom-in") as HTMLButtonElement).click();
    expect(zoomLabel()).toBe("125%");
    expect(widthOf()).toBeCloseTo(initialWidth * 1.25, 1);

    const out = container.querySelector(".openloom-fileviewer-diagram-zoom-out") as HTMLButtonElement;
    out.click();
    out.click();
    expect(zoomLabel()).toBe("80%");
    expect(widthOf()).toBeCloseTo(initialWidth * 0.8, 1);

    (container.querySelector(".openloom-fileviewer-diagram-zoom-reset") as HTMLButtonElement).click();
    expect(zoomLabel()).toBe("100%");
    expect(widthOf()).toBeCloseTo(initialWidth, 1);

    // 适应窗口：jsdom 中容器尺寸为 0，保持 100% 并重绘
    (container.querySelector(".openloom-fileviewer-diagram-zoom-fit") as HTMLButtonElement).click();
    expect(zoomLabel()).toBe("100%");
    expect(container.querySelectorAll(".openloom-fileviewer-diagram-stage canvas")).toHaveLength(1);

    renderer.destroy?.();
  });

  it("空页显示占位提示，单页显示页面名且不渲染下拉", () => {
    const doc = makeDoc([page([], "空白页")]);
    const { host } = makeHost(container);
    const renderer = createDiagramRenderer(doc, host);
    renderer.render();

    const empty = container.querySelector(".openloom-fileviewer-diagram-empty");
    expect(empty?.textContent).toBe("该页面没有可显示的内容");
    expect(container.querySelector(".openloom-fileviewer-diagram-stage canvas")).toBeNull();
    expect(container.querySelector(".openloom-fileviewer-diagram-select")).toBeNull();
    expect(container.querySelector(".openloom-fileviewer-diagram-page-name")?.textContent).toBe("空白页");

    renderer.destroy?.();
  });

  it("超大图表降级缩放并只告警一次 diagram.render", () => {
    const doc = makeDoc([
      page([
        { kind: "rect", x: 0, y: 0, w: 100000, h: 50000 },
        { kind: "rect", x: 50000, y: 20000, w: 50000, h: 30000 }
      ])
    ]);
    const warnings: string[] = [];
    const { host } = makeHost(container, warnings);
    const renderer = createDiagramRenderer(doc, host);
    renderer.render();

    expect(warnings.filter(w => w === "diagram.render")).toHaveLength(1);
    const canvas = container.querySelector(".openloom-fileviewer-diagram-stage canvas") as HTMLCanvasElement;
    expect(canvas).toBeTruthy();
    expect(parseFloat(canvas.style.width)).toBeLessThanOrEqual(8192);
    expect(parseFloat(canvas.style.height)).toBeLessThanOrEqual(8192);

    renderer.destroy?.();
  });

  it("destroy 与宿主 abort 幂等清理节点和监听器，样式的注入保持幂等", () => {
    const doc = makeDoc([page([{ kind: "rect", x: 0, y: 0, w: 80, h: 40, text: "节点" }])]);
    const first = makeHost(container);
    const renderer = createDiagramRenderer(doc, first.host);
    renderer.render();
    const root = container.querySelector(".openloom-fileviewer-diagram");
    const zoomIn = container.querySelector(".openloom-fileviewer-diagram-zoom-in") as HTMLButtonElement;
    renderer.destroy?.();
    expect(container.querySelector(".openloom-fileviewer-diagram")).toBeNull();
    expect(root?.parentNode).toBeNull();
    expect(() => renderer.destroy?.()).not.toThrow();
    // 已销毁后点击按钮不抛异常也不恢复 DOM
    zoomIn.click();
    expect(container.querySelector(".openloom-fileviewer-diagram")).toBeNull();

    // 宿主 abort 触发清理
    const second = makeHost(container);
    const renderer2 = createDiagramRenderer(doc, second.host);
    renderer2.render();
    expect(container.querySelector(".openloom-fileviewer-diagram")).toBeTruthy();
    second.controller.abort();
    expect(container.querySelector(".openloom-fileviewer-diagram")).toBeNull();
    expect(() => renderer2.destroy?.()).not.toThrow();

    // 样式注入幂等
    expect(document.querySelectorAll("#openloom-fileviewer-diagram-style")).toHaveLength(1);
  });

  it("宿主已取消时不挂载内容", () => {
    const doc = makeDoc([page([{ kind: "rect", x: 0, y: 0, w: 80, h: 40, text: "节点" }])]);
    const { host, controller } = makeHost(container);
    controller.abort();
    const renderer = createDiagramRenderer(doc, host);
    renderer.render();
    expect(container.querySelector(".openloom-fileviewer-diagram")).toBeNull();
    renderer.destroy?.();
  });

  it("绘制 BPMN 模型的椭圆、菱形、符号、虚线连线与居中换行文本", () => {
    const items: DiagramItem[] = [
      { kind: "rect", x: 0, y: 0, w: 400, h: 120, behind: true, dash: true, noFill: true, rx: 8 },
      { kind: "ellipse", x: 20, y: 40, w: 36, h: 36, strokeWidth: 4 },
      { kind: "diamond", x: 100, y: 30, w: 50, h: 50 },
      { kind: "rect", x: 180, y: 20, w: 100, h: 80, rx: 8, strokeWidth: 3.2 },
      { kind: "line", points: [56, 58, 100, 55], arrow: true, dash: true, arrowStyle: "open", width: 1.6 },
      { kind: "line", points: [150, 55, 180, 58], arrow: true, arrowStyle: "filled" },
      { kind: "symbol", symbol: "timer", cx: 38, cy: 58, size: 16 },
      { kind: "symbol", symbol: "user", cx: 195, cy: 35, size: 12 },
      { kind: "text", x: 170, y: 104, w: 120, h: 30, text: "用户任务", size: 12, align: "center", wrap: true }
    ];
    const doc = makeDoc([page(items)], "bpmn");
    const { host } = makeHost(container);
    const renderer = createDiagramRenderer(doc, host);
    renderer.render();
    expect(container.querySelector(".openloom-fileviewer-diagram-format")?.textContent).toBe("BPMN");
    expect(container.querySelectorAll(".openloom-fileviewer-diagram-stage canvas")).toHaveLength(1);
    expect(textsOf(rec)).toContain("用户任务");
    renderer.destroy?.();
  });
});
