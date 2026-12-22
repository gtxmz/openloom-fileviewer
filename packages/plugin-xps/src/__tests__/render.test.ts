// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenderHost } from "@open-loom.com/fileviewer-core";
import { createXpsRenderer } from "../render";
import type { XpsDoc } from "../model";

// 受控 Canvas 替身：jsdom 无 2D 上下文，接管 core 的 createScaledCanvas 并记录绘制调用
const mock = vi.hoisted(() => {
  interface CallRec {
    fills: { fill: unknown }[];
    strokes: { stroke: unknown; lineWidth: number }[];
    fillRects: { fill: unknown; x: number; y: number; w: number; h: number }[];
    texts: { text: string; x: number; y: number; font: string; fill: unknown }[];
    scales: [number, number][];
    translates: [number, number][];
    pathOps: string[];
  }
  function createRec(): CallRec {
    return { fills: [], strokes: [], fillRects: [], texts: [], scales: [], translates: [], pathOps: [] };
  }
  function makeCtx(rec: CallRec): any {
    const store: Record<string, any> = {
      fillStyle: "#000000",
      strokeStyle: "#000000",
      lineWidth: 1,
      lineCap: "butt",
      lineJoin: "miter",
      font: "",
      textAlign: "left",
      textBaseline: "alphabetic"
    };
    const stack: Record<string, any>[] = [];
    return new Proxy(store, {
      get(t, prop) {
        if (typeof prop !== "string") return undefined;
        if (prop in t) return t[prop];
        if (prop === "save") return () => stack.push({ ...t });
        if (prop === "restore") {
          return () => {
            const p = stack.pop();
            if (!p) return;
            for (const k of Object.keys(p)) t[k] = p[k];
          };
        }
        if (prop === "scale") {
          return (sx: number, sy: number) => {
            rec.scales.push([sx, sy]);
          };
        }
        if (prop === "translate") {
          return (x: number, y: number) => {
            rec.translates.push([x, y]);
          };
        }
        if (prop === "beginPath") {
          return () => {
            rec.pathOps.push("beginPath");
          };
        }
        if (prop === "moveTo") {
          return (x: number, y: number) => {
            rec.pathOps.push(`M${x} ${y}`);
          };
        }
        if (prop === "lineTo") {
          return (x: number, y: number) => {
            rec.pathOps.push(`L${x} ${y}`);
          };
        }
        if (prop === "bezierCurveTo") {
          return () => {
            rec.pathOps.push("C");
          };
        }
        if (prop === "quadraticCurveTo") {
          return () => {
            rec.pathOps.push("Q");
          };
        }
        if (prop === "closePath") {
          return () => {
            rec.pathOps.push("Z");
          };
        }
        if (prop === "fillRect") {
          return (x: number, y: number, w: number, h: number) => {
            rec.fillRects.push({ fill: t.fillStyle, x, y, w, h });
          };
        }
        if (prop === "fill") {
          return () => {
            rec.fills.push({ fill: t.fillStyle });
          };
        }
        if (prop === "stroke") {
          return () => {
            rec.strokes.push({ stroke: t.strokeStyle, lineWidth: Number(t.lineWidth) });
          };
        }
        if (prop === "fillText") {
          return (text: string, x: number, y: number) => {
            rec.texts.push({ text, x, y, font: String(t.font), fill: t.fillStyle });
          };
        }
        if (prop === "measureText") return () => ({ width: 10 });
        return () => {};
      },
      set(t, prop, value) {
        if (typeof prop === "string") t[prop] = value;
        return true;
      }
    });
  }
  return {
    recs: [] as CallRec[],
    canvases: [] as { width: number; height: number; scale: number }[],
    createRec,
    makeCtx
  };
});

vi.mock("@open-loom.com/fileviewer-core", async importOriginal => {
  const orig = await importOriginal<Record<string, unknown>>();
  return {
    ...orig,
    createScaledCanvas: (width: number, height: number, opts?: { scale?: number }) => {
      const rec = mock.createRec();
      mock.recs.push(rec);
      const scale = opts && typeof opts.scale === "number" ? opts.scale : 1;
      mock.canvases.push({ width, height, scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      return { canvas, ctx: mock.makeCtx(rec), width, height, scale };
    }
  };
});

function makeHost(container: HTMLElement, warnings: string[] = []): RenderHost {
  const controller = new AbortController();
  return {
    container,
    assets: { resolve: () => null, revokeAll: () => {} },
    warn: (code: string) => {
      warnings.push(code);
    },
    signal: controller.signal
  };
}

function makeDoc(): XpsDoc {
  return {
    format: "xps",
    pages: [
      {
        width: 600,
        height: 800,
        items: [
          {
            kind: "path",
            cmds: [
              { c: "M", x: 0, y: 0 },
              { c: "L", x: 100, y: 0 },
              { c: "L", x: 100, y: 50 },
              { c: "Z" }
            ],
            fill: "#FF0000",
            stroke: "#00000080",
            strokeThickness: 2
          },
          {
            kind: "glyphs",
            text: "Hello XPS",
            originX: 20,
            originY: 100,
            fontSize: 18,
            fill: "#000000",
            family: "Arial",
            layoutWidth: 0
          }
        ]
      },
      { width: 300, height: 400, items: [] }
    ]
  };
}

let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  mock.recs.length = 0;
  mock.canvases.length = 0;
});

afterEach(() => {
  if (container.parentNode) container.parentNode.removeChild(container);
  const style = document.getElementById("openloom-fileviewer-xps-style");
  if (style && style.parentNode) style.parentNode.removeChild(style);
});

function toolbarButtons(root: Element): HTMLButtonElement[] {
  const nodes = root.querySelectorAll(".openloom-fileviewer-xps-toolbar button");
  const out: HTMLButtonElement[] = [];
  for (let i = 0; i < nodes.length; i++) out.push(nodes[i] as HTMLButtonElement);
  return out;
}

describe("createXpsRenderer", () => {
  it("挂载根节点、样式与工具栏，首次 render 绘制第一页", () => {
    const warnings: string[] = [];
    const renderer = createXpsRenderer(makeDoc(), makeHost(container, warnings));
    renderer.render();

    const root = container.querySelector(".openloom-fileviewer-xps");
    expect(root).not.toBeNull();
    expect(document.getElementById("openloom-fileviewer-xps-style")).not.toBeNull();
    const toolbar = root!.querySelector(".openloom-fileviewer-xps-toolbar");
    expect(toolbar).not.toBeNull();
    expect(toolbar!.textContent).toContain("上一页");
    expect(toolbar!.textContent).toContain("下一页");
    expect(toolbar!.textContent).toContain("跳转");
    expect(toolbar!.textContent).toContain("适应宽度");
    const pageLabel = root!.querySelector(".openloom-fileviewer-xps-page");
    expect(pageLabel!.textContent).toBe("第 1 / 2 页");

    const [prevBtn, nextBtn, gotoBtn] = toolbarButtons(root!);
    expect(prevBtn.textContent).toBe("上一页");
    expect(prevBtn.disabled).toBe(true);
    expect(nextBtn.textContent).toBe("下一页");
    expect(nextBtn.disabled).toBe(false);
    expect(gotoBtn.textContent).toBe("跳转");
    expect(gotoBtn.disabled).toBe(false);

    // 不使用原生 title 属性
    const all = root!.querySelectorAll("*");
    for (let i = 0; i < all.length; i++) {
      expect(all[i].hasAttribute("title")).toBe(false);
    }

    // 首屏 fit 在零宽环境下退化为 1 倍，画布为 600×800
    expect(mock.canvases[0]).toEqual({ width: 600, height: 800, scale: 1 });
    const canvas = root!.querySelector("canvas");
    expect(canvas).not.toBeNull();
    expect(canvas!.getAttribute("width")).toBe("600");
    expect(canvas!.getAttribute("height")).toBe("800");
    expect(canvas!.style.width).toBe("600px");

    const rec = mock.recs[0];
    expect(rec.scales[0]).toEqual([1, 1]);
    expect(rec.fillRects[0]).toEqual({ fill: "#ffffff", x: 0, y: 0, w: 600, h: 800 });
    expect(rec.fills.some(f => f.fill === "#FF0000")).toBe(true);
    expect(rec.strokes.some(s => s.lineWidth === 2 && String(s.stroke).indexOf("rgba(0, 0, 0,") === 0)).toBe(true);
    expect(rec.pathOps).toContain("beginPath");
    expect(rec.pathOps).toContain("M0 0");
    expect(rec.pathOps).toContain("L100 0");
    expect(rec.pathOps).toContain("L100 50");
    expect(rec.pathOps).toContain("Z");

    const text = rec.texts.find(t => t.text === "Hello XPS");
    expect(text).toBeDefined();
    expect(text!.x).toBe(20);
    expect(text!.y).toBe(100);
    expect(text!.fill).toBe("#000000");
    expect(text!.font).toContain("18px");
    expect(text!.font).toContain("Arial");

    renderer.destroy!();
  });

  it("翻页按钮、键盘与页码跳转切换页面", () => {
    const renderer = createXpsRenderer(makeDoc(), makeHost(container));
    renderer.render();
    const root = container.querySelector(".openloom-fileviewer-xps")!;
    const pageLabel = root.querySelector(".openloom-fileviewer-xps-page")!;
    const [prevBtn, nextBtn, gotoBtn] = toolbarButtons(root);

    nextBtn.click();
    expect(pageLabel.textContent).toBe("第 2 / 2 页");
    expect(nextBtn.disabled).toBe(true);
    expect(prevBtn.disabled).toBe(false);
    expect(mock.canvases[mock.canvases.length - 1]).toEqual({ width: 300, height: 400, scale: 1 });

    prevBtn.click();
    expect(pageLabel.textContent).toBe("第 1 / 2 页");

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    expect(pageLabel.textContent).toBe("第 2 / 2 页");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
    expect(pageLabel.textContent).toBe("第 1 / 2 页");

    const input = root.querySelector("input") as HTMLInputElement;
    input.value = "2";
    gotoBtn.click();
    expect(pageLabel.textContent).toBe("第 2 / 2 页");
    expect(input.value).toBe("");

    input.value = "99";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(pageLabel.textContent).toBe("第 2 / 2 页");
    expect(input.value).toBe("");

    input.value = "x";
    gotoBtn.click();
    expect(input.value).toBe("");

    renderer.destroy!();
  });

  it("缩放选项覆盖 30%~400%，切换后按比例重绘，fit 下 resize 重绘", () => {
    const renderer = createXpsRenderer(makeDoc(), makeHost(container));
    renderer.render();
    const root = container.querySelector(".openloom-fileviewer-xps")!;
    const select = root.querySelector("select") as HTMLSelectElement;
    expect(select.value).toBe("fit");
    const labels: string[] = [];
    for (let i = 0; i < select.options.length; i++) labels.push(select.options[i].textContent || "");
    expect(labels).toContain("适应宽度");
    expect(labels).toContain("30%");
    expect(labels).toContain("400%");

    select.value = "0.5";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(mock.canvases[mock.canvases.length - 1]).toEqual({ width: 300, height: 400, scale: 1 });
    const rec = mock.recs[mock.recs.length - 1];
    expect(rec.scales[0]).toEqual([0.5, 0.5]);

    select.value = "4";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(mock.canvases[mock.canvases.length - 1].width).toBe(2400);

    // 非 fit 模式下 resize 不重绘
    const beforeResize = mock.recs.length;
    renderer.resize!(800, 600);
    expect(mock.recs.length).toBe(beforeResize);

    select.value = "fit";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(mock.canvases[mock.canvases.length - 1]).toEqual({ width: 600, height: 800, scale: 1 });
    const beforeFitResize = mock.recs.length;
    renderer.resize!(800, 600);
    expect(mock.recs.length).toBe(beforeFitResize + 1);

    renderer.destroy!();
  });

  it("空文档显示占位并禁用翻页控件", () => {
    const renderer = createXpsRenderer({ format: "xps", pages: [] }, makeHost(container));
    renderer.render();
    const root = container.querySelector(".openloom-fileviewer-xps")!;
    expect(root.querySelector(".openloom-fileviewer-xps-page")!.textContent).toBe("无页面");
    const empty = root.querySelector(".openloom-fileviewer-xps-empty");
    expect(empty).not.toBeNull();
    expect(empty!.textContent).toBe("没有可显示的页面");
    expect(root.querySelector("canvas")).toBeNull();
    const [prevBtn, nextBtn, gotoBtn] = toolbarButtons(root);
    expect(prevBtn.disabled).toBe(true);
    expect(nextBtn.disabled).toBe(true);
    expect(gotoBtn.disabled).toBe(true);
    expect((root.querySelector("input") as HTMLInputElement).disabled).toBe(true);
    expect(mock.recs.length).toBe(0);
    renderer.destroy!();
  });

  it("超大页面限制画布像素总量并降级告警", () => {
    const warnings: string[] = [];
    const doc: XpsDoc = {
      format: "xps",
      pages: [{ width: 10000, height: 10000, items: [] }]
    };
    const renderer = createXpsRenderer(doc, makeHost(container, warnings));
    renderer.render();
    const plan = mock.canvases[0];
    expect(plan.width).toBe(10000);
    expect(plan.height).toBe(10000);
    expect(plan.scale).toBeLessThan(1);
    expect(plan.scale).toBeGreaterThan(0);
    expect(plan.width * plan.height * plan.scale * plan.scale).toBeLessThanOrEqual(24_000_000 + 1);
    expect(warnings).toContain("xps.canvas_limit");
    renderer.destroy!();
  });

  it("destroy 幂等清理节点与监听器", () => {
    const renderer = createXpsRenderer(makeDoc(), makeHost(container));
    renderer.render();
    expect(container.querySelector(".openloom-fileviewer-xps")).not.toBeNull();
    renderer.destroy!();
    expect(container.innerHTML).toBe("");
    const before = mock.recs.length;
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    renderer.render();
    expect(mock.recs.length).toBe(before);
    expect(() => renderer.destroy!()).not.toThrow();
  });

  it("宿主信号 abort 时清理节点", () => {
    const controller = new AbortController();
    const host: RenderHost = {
      container,
      assets: { resolve: () => null, revokeAll: () => {} },
      warn: () => {},
      signal: controller.signal
    };
    const renderer = createXpsRenderer(makeDoc(), host);
    renderer.render();
    expect(container.querySelector(".openloom-fileviewer-xps")).not.toBeNull();
    controller.abort();
    expect(container.innerHTML).toBe("");
    renderer.destroy!();
  });
});
