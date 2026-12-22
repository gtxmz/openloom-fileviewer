// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RenderHost } from "@open-loom.com/fileviewer-core";
import type { OdfDoc, OdfSheetDoc, OdfSlideDoc, OdfTextDoc } from "../model";
import { createOdfRenderer } from "../render";

interface TestHost extends RenderHost {
  container: HTMLDivElement;
  warnings: string[];
}

function makeHost(options: { hideHiddenPages?: boolean } = {}): TestHost {
  const container = document.createElement("div");
  const controller = new AbortController();
  const warnings: string[] = [];
  return {
    container,
    warnings,
    assets: { resolve: () => null, revokeAll: () => {} },
    warn: (code: string) => {
      warnings.push(code);
    },
    ...(options.hideHiddenPages !== undefined ? { hideHiddenPages: options.hideHiddenPages } : {}),
    signal: controller.signal
  };
}

function makeTextDoc(overrides: Partial<OdfTextDoc> = {}): OdfTextDoc {
  return {
    format: "odt",
    kind: "text",
    title: "测试文档",
    lang: "zh-CN",
    truncated: false,
    blocks: [
      { type: "heading", level: 1, text: "一级标题" },
      { type: "paragraph", text: "第一段\n第二行" },
      { type: "list", ordered: true, items: ["条目一", "条目二"] },
      { type: "list", ordered: false, items: ["无序项"] },
      { type: "table", rows: [["A1", "B1"], ["A2", "B2"]] }
    ],
    ...overrides
  };
}

function makeSheetDoc(overrides: Partial<OdfSheetDoc> = {}): OdfSheetDoc {
  return {
    format: "ods",
    kind: "sheet",
    title: "报表",
    truncated: false,
    sheets: [
      { name: "销售", rows: [["产品", "数量"], ["苹果", "10"]], truncated: false },
      { name: "第二表", rows: [["X"]], truncated: false }
    ],
    ...overrides
  };
}

function makeSlideDoc(overrides: Partial<OdfSlideDoc> = {}): OdfSlideDoc {
  return {
    format: "odp",
    kind: "slide",
    title: "演示",
    slides: [
      { name: "封面", paragraphs: ["第一页文本"] },
      { name: "第二页", paragraphs: [] }
    ],
    ...overrides
  };
}

let host: TestHost;

beforeEach(() => {
  host = makeHost();
  document.body.appendChild(host.container);
});

afterEach(() => {
  if (host.container.parentNode) host.container.parentNode.removeChild(host.container);
  const style = document.getElementById("openloom-fileviewer-odf-style");
  if (style && style.parentNode) style.parentNode.removeChild(style);
});

describe("odf 插件渲染", () => {
  it("ODT：挂载纸张视图、标题、块数与表格单元格", () => {
    const renderer = createOdfRenderer(makeTextDoc(), host);
    renderer.render();
    expect(host.container.querySelector(".openloom-fileviewer-odf")).not.toBeNull();
    expect(host.container.querySelector(".openloom-fileviewer-odf-badge")?.textContent).toBe("ODT");
    expect(host.container.querySelector(".openloom-fileviewer-odf-title")?.textContent).toBe("测试文档");
    expect(host.container.querySelector(".openloom-fileviewer-odf-info")?.textContent).toBe("5 个内容块");
    const paper = host.container.querySelector(".openloom-fileviewer-odf-paper");
    expect(paper).not.toBeNull();
    expect(paper?.querySelector("h1")?.textContent).toBe("一级标题");
    const paragraphs = Array.from(paper?.querySelectorAll("p") || []).map(n => n.textContent);
    expect(paragraphs).toContain("第一段\n第二行");
    expect(paper?.querySelectorAll("ol li")).toHaveLength(2);
    expect(paper?.querySelectorAll("ul li")).toHaveLength(1);
    const cells = Array.from(paper?.querySelectorAll("table td") || []).map(n => n.textContent);
    expect(cells).toEqual(["A1", "B1", "A2", "B2"]);
    renderer.destroy?.();
    expect(host.container.querySelector(".openloom-fileviewer-odf")).toBeNull();
    // destroy 幂等
    renderer.destroy?.();
  });

  it("ODT：截断提示与空文档占位", () => {
    const stopped = createOdfRenderer(makeTextDoc({ truncated: true }), host);
    stopped.render();
    expect(host.container.querySelector(".openloom-fileviewer-odf-info")?.textContent).toContain("内容已截断");
    stopped.destroy?.();

    const empty = createOdfRenderer(makeTextDoc({ blocks: [], truncated: false }), host);
    empty.render();
    expect(host.container.querySelector(".openloom-fileviewer-odf-empty")?.textContent).toContain("没有可显示的文本");
    empty.destroy?.();
  });

  it("ODS：网格视图、行号列头与切换工作表下拉", () => {
    const renderer = createOdfRenderer(makeSheetDoc(), host);
    renderer.render();
    expect(host.container.querySelector(".openloom-fileviewer-odf-badge")?.textContent).toBe("ODS");
    expect(host.container.querySelector(".openloom-fileviewer-odf-title")?.textContent).toBe("报表");
    const select = host.container.querySelector<HTMLSelectElement>(".openloom-fileviewer-odf-sheet-select");
    expect(select).not.toBeNull();
    expect(select?.options).toHaveLength(2);
    expect(select?.options[0].textContent).toBe("销售");
    expect(select?.options[1].textContent).toBe("第二表");
    expect(select?.value).toBe("0");

    const body = host.container.querySelector(".openloom-fileviewer-odf-body");
    expect(body?.querySelectorAll("tbody tr")).toHaveLength(2);
    const cells = Array.from(body?.querySelectorAll("tbody td") || []).map(n => n.textContent);
    expect(cells).toEqual(["产品", "数量", "苹果", "10"]);
    const rowNums = Array.from(body?.querySelectorAll(".openloom-fileviewer-odf-rownum") || []).map(n => n.textContent);
    expect(rowNums).toEqual(["1", "2"]);
    const colHeads = Array.from(body?.querySelectorAll(".openloom-fileviewer-odf-colhead") || []).map(n => n.textContent);
    expect(colHeads).toEqual(["A", "B"]);
    expect(host.container.querySelector(".openloom-fileviewer-odf-info")?.textContent).toContain("2 行 × 2 列");

    if (select) {
      select.value = "1";
      select.dispatchEvent(new Event("change"));
    }
    expect(body?.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(body?.querySelector("tbody td")?.textContent).toBe("X");
    expect(body?.querySelector(".openloom-fileviewer-odf-rownum")?.textContent).toBe("1");
    expect(host.container.querySelector(".openloom-fileviewer-odf-info")?.textContent).toContain("1 行 × 1 列");

    renderer.destroy?.();
    expect(host.container.querySelector(".openloom-fileviewer-odf")).toBeNull();
  });

  it("ODS：空工作表占位与截断提示", () => {
    const doc = makeSheetDoc({
      title: "",
      truncated: true,
      sheets: [{ name: "空表", rows: [], truncated: false }]
    });
    const renderer = createOdfRenderer(doc, host);
    renderer.render();
    expect(host.container.querySelector(".openloom-fileviewer-odf-title")).toBeNull();
    expect(host.container.querySelector(".openloom-fileviewer-odf-empty")?.textContent).toContain("没有内容");
    expect(host.container.querySelector(".openloom-fileviewer-odf-info")?.textContent).toContain("内容已截断");
    renderer.destroy?.();
  });

  it("ODP：连续滚动卡片视图与下拉定位", () => {
    const renderer = createOdfRenderer(makeSlideDoc(), host);
    renderer.render();
    expect(host.container.querySelector(".openloom-fileviewer-odf-badge")?.textContent).toBe("ODP");
    expect(host.container.querySelector(".openloom-fileviewer-odf-title")?.textContent).toBe("演示");
    const heads = (): string[] =>
      Array.from(host.container.querySelectorAll(".openloom-fileviewer-odf-slide-head")).map(n => n.textContent ?? "");
    const pageLabel = (): string => host.container.querySelector(".openloom-fileviewer-odf-page")?.textContent ?? "";
    const select = host.container.querySelector<HTMLSelectElement>(".openloom-fileviewer-odf-slide-select");
    expect(host.container.querySelector(".openloom-fileviewer-odf-prev")).toBeNull();
    expect(host.container.querySelector(".openloom-fileviewer-odf-next")).toBeNull();
    expect(
      Array.from(host.container.querySelectorAll("button")).some(b => b.textContent === "上一页" || b.textContent === "下一页")
    ).toBe(false);
    expect(select?.options).toHaveLength(2);
    // 连续滚动：所有幻灯片卡片一次排布
    expect(host.container.querySelectorAll(".openloom-fileviewer-odf-slide")).toHaveLength(2);
    expect(heads()).toEqual(["第 1 页 · 封面", "第 2 页 · 第二页"]);
    expect(host.container.querySelector(".openloom-fileviewer-odf-slide-p")?.textContent).toBe("第一页文本");
    expect(host.container.querySelector(".openloom-fileviewer-odf-empty-inline")?.textContent).toBe("（无文本内容）");
    expect(pageLabel()).toBe("第 1 / 2 页");
    const badge = (): string | null => host.container.querySelector(".openloom-fileviewer-page-badge")?.textContent ?? null;
    expect(badge()).toBe("1 / 2");
    expect(select?.value).toBe("0");

    if (select) {
      select.value = "1";
      select.dispatchEvent(new Event("change"));
    }
    expect(pageLabel()).toBe("第 2 / 2 页");
    expect(badge()).toBe("2 / 2");

    if (select) {
      select.value = "0";
      select.dispatchEvent(new Event("change"));
    }
    expect(pageLabel()).toBe("第 1 / 2 页");
    expect(badge()).toBe("1 / 2");

    renderer.destroy?.();
    expect(host.container.querySelector(".openloom-fileviewer-odf")).toBeNull();
  });

  it("ODP：无幻灯片时展示占位", () => {
    const renderer = createOdfRenderer(makeSlideDoc({ slides: [] }), host);
    renderer.render();
    expect(host.container.querySelector(".openloom-fileviewer-odf-empty")?.textContent).toContain("没有幻灯片");
    renderer.destroy?.();
  });

  it("ODP 隐藏页：默认显示全部，hideHiddenPages 开启后仅显示未隐藏页，全隐藏显示空态", () => {
    const makeDoc = (): OdfSlideDoc =>
      makeSlideDoc({
        slides: [
          { name: "封面", paragraphs: ["第一页文本"] },
          { name: "隐藏页", paragraphs: ["隐藏页文本"], hidden: true },
          { name: "尾页", paragraphs: ["尾页文本"] }
        ]
      });

    // 默认：显示全部三页
    const r1 = createOdfRenderer(makeDoc(), host);
    r1.render();
    expect(host.container.querySelectorAll(".openloom-fileviewer-odf-slide")).toHaveLength(3);
    expect(host.container.querySelector(".openloom-fileviewer-odf-page")?.textContent).toBe("第 1 / 3 页");
    expect(host.container.textContent).toContain("隐藏页文本");
    r1.destroy?.();

    // 开启：只剩未隐藏页，下拉与卡片同步过滤
    const hiddenHost = makeHost({ hideHiddenPages: true });
    document.body.appendChild(hiddenHost.container);
    const r2 = createOdfRenderer(makeDoc(), hiddenHost);
    r2.render();
    const slides = hiddenHost.container.querySelectorAll(".openloom-fileviewer-odf-slide");
    expect(slides).toHaveLength(2);
    const select = hiddenHost.container.querySelector<HTMLSelectElement>(".openloom-fileviewer-odf-slide-select");
    expect(select?.options).toHaveLength(2);
    expect(select?.options[0].textContent).toBe("第 1 页 · 封面");
    expect(select?.options[1].textContent).toBe("第 2 页 · 尾页");
    expect(hiddenHost.container.querySelector(".openloom-fileviewer-odf-page")?.textContent).toBe("第 1 / 2 页");
    expect(hiddenHost.container.textContent).not.toContain("隐藏页文本");
    r2.destroy?.();

    // 全部隐藏：空态提示区分于原始无幻灯片
    const allHiddenHost = makeHost({ hideHiddenPages: true });
    document.body.appendChild(allHiddenHost.container);
    const r3 = createOdfRenderer(
      makeSlideDoc({ slides: [{ name: "隐藏页", paragraphs: ["仅隐藏"], hidden: true }] }),
      allHiddenHost
    );
    r3.render();
    expect(allHiddenHost.container.querySelector(".openloom-fileviewer-odf-empty")?.textContent).toBe("（没有可显示的幻灯片）");
    expect(allHiddenHost.container.querySelector(".openloom-fileviewer-odf-info")?.textContent).toBe("无幻灯片");
    expect(allHiddenHost.container.querySelectorAll(".openloom-fileviewer-odf-slide")).toHaveLength(0);
    r3.destroy?.();
  });

  it("未知视图类型走 host.warn 告警并展示占位", () => {
    const localHost = makeHost();
    document.body.appendChild(localHost.container);
    const badDoc = { format: "odt", kind: "unknown", title: "" } as unknown as OdfDoc;
    const renderer = createOdfRenderer(badDoc, localHost);
    renderer.render();
    expect(localHost.warnings).toContain("odf.render");
    expect(localHost.container.querySelector(".openloom-fileviewer-odf-empty")?.textContent).toContain("无法渲染");
    renderer.destroy?.();
    if (localHost.container.parentNode) localHost.container.parentNode.removeChild(localHost.container);
  });

  it("样式幂等注入且宿主 abort 后不再构建视图", () => {
    const r1 = createOdfRenderer(makeTextDoc(), host);
    r1.render();
    r1.destroy?.();
    const r2 = createOdfRenderer(makeTextDoc(), host);
    r2.render();
    expect(document.querySelectorAll("#openloom-fileviewer-odf-style")).toHaveLength(1);
    r2.destroy?.();

    const controller = new AbortController();
    controller.abort();
    const abortedHost: RenderHost = {
      container: document.createElement("div"),
      assets: { resolve: () => null, revokeAll: () => {} },
      warn: () => {},
      signal: controller.signal
    };
    const r3 = createOdfRenderer(makeTextDoc(), abortedHost);
    r3.render();
    expect(abortedHost.container.querySelector(".openloom-fileviewer-odf-paper")).toBeNull();
    r3.destroy?.();
  });
});
