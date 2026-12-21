// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenderHost } from "@open-loom.com/fileviewer-core";
import { createWordRenderer } from "../render";
import type { DocDocument } from "../model";

// 用 hoisted mock 接管 core 的阶段 F 栅格化原语（jsdom 无真实 canvas 2d 上下文）
const coreMocks = vi.hoisted(() => ({
  renderMetafileToCanvas: vi.fn(),
  decodeTiff: vi.fn(),
  rasterToCanvas: vi.fn(),
  openImageLightbox: vi.fn()
}));

vi.mock("@open-loom.com/fileviewer-core", async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    openImageLightbox: coreMocks.openImageLightbox,
    renderMetafileToCanvas: coreMocks.renderMetafileToCanvas,
    decodeTiff: coreMocks.decodeTiff,
    rasterToCanvas: coreMocks.rasterToCanvas,
    // 其余阶段 F 新导出按契约占位，避免未集成时调用缺失
    decodeBmp: vi.fn(() => null),
    parseMetafile: vi.fn(() => null)
  };
});

function makeHost(container: HTMLElement, warnings: string[] = []): RenderHost {
  const ac = new AbortController();
  return {
    container,
    assets: {
      resolve: data => (data[0] === 1 ? null : "blob:mock-ok"),
      revokeAll: () => {}
    },
    warn: code => {
      warnings.push(code);
    },
    signal: ac.signal
  };
}

function makeDoc(): DocDocument {
  return {
    format: "docx",
    pageWidthPx: 400,
    pageHeightPx: 600,
    marginTopPx: 40,
    marginBottomPx: 40,
    marginLeftPx: 40,
    marginRightPx: 40,
    blocks: [
      {
        kind: "paragraph",
        runs: [
          { text: "粗体红色", bold: true, underline: true, color: "#ff0000", sizePt: 14 },
          { text: "链接", link: "https://example.com/", sizePt: 10.5, color: "#000000" },
          { text: "上标", baseline: "super", sizePt: 10.5, color: "#000000" },
          { text: "高亮", highlight: "#ffff00", italic: true, sizePt: 10.5, color: "#000000" }
        ]
      },
      {
        kind: "paragraph",
        runs: [
          { text: "", image: { asset: "img1", w: 100, h: 50 } },
          { text: "", image: { w: 120, h: 30, label: "[图表暂不支持预览]" } },
          { text: "", image: { asset: "imgBad", w: 80, h: 40 } }
        ]
      },
      { kind: "pageBreak" },
      {
        kind: "paragraph",
        runs: [{ text: "第二页文字", sizePt: 10.5, color: "#000000" }]
      }
    ],
    assets: {
      img1: { data: new Uint8Array([137, 80, 78, 71]), mime: "image/png" },
      imgBad: { data: new Uint8Array([1]), mime: "image/png" }
    }
  };
}

let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
});

afterEach(() => {
  container.remove();
  document.getElementById("openloom-fileviewer-word-style")?.remove();
  vi.unstubAllGlobals();
});

describe("createWordRenderer", () => {
  it("渲染文档壳、工具栏与页数", () => {
    const renderer = createWordRenderer(makeDoc(), makeHost(container));
    renderer.render();
    const root = container.querySelector(".openloom-fileviewer-word");
    expect(root).not.toBeNull();
    const count = container.querySelector(".openloom-fileviewer-word-count");
    expect(count?.textContent).toBe("共 2 页");
    const wraps = container.querySelectorAll(".openloom-fileviewer-word-page-wrap");
    expect(wraps).toHaveLength(2);
    // 无 IntersectionObserver 的 jsdom 环境：全部页面直接填充
    const texts = Array.from(container.querySelectorAll(".openloom-fileviewer-word-text")).map(el => el.textContent);
    expect(texts).toContain("第二页文字");
    renderer.destroy?.();
    expect(container.querySelector(".openloom-fileviewer-word")).toBeNull();
  });

  it("页码跳转：输入回车或点击跳转，越界夹取、非数字清空，单页禁用", () => {
    const renderer = createWordRenderer(makeDoc(), makeHost(container));
    renderer.render();
    const label = (): string | null => container.querySelector(".openloom-fileviewer-word-page-indicator")?.textContent ?? null;
    const input = container.querySelector<HTMLInputElement>(".openloom-fileviewer-word-goto-input")!;
    const jumpBtn = container.querySelector<HTMLButtonElement>(".openloom-fileviewer-word-goto-btn")!;
    const count = container.querySelector(".openloom-fileviewer-word-count");
    expect(label()).toBe("第 1 / 2 页");
    expect(count?.textContent).toBe("共 2 页");
    expect(input.disabled).toBe(false);
    expect(jumpBtn.disabled).toBe(false);

    input.value = "2";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(label()).toBe("第 2 / 2 页");
    expect(input.value).toBe("");

    input.value = "99";
    jumpBtn.click();
    expect(label()).toBe("第 2 / 2 页");
    input.value = "0";
    jumpBtn.click();
    expect(label()).toBe("第 1 / 2 页");
    input.value = "abc";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(label()).toBe("第 1 / 2 页");
    expect(input.value).toBe("");
    renderer.destroy?.();

    const singleContainer = document.createElement("div");
    document.body.appendChild(singleContainer);
    const singleRenderer = createWordRenderer(
      { ...makeDoc(), blocks: makeDoc().blocks.slice(0, 1) },
      makeHost(singleContainer)
    );
    singleRenderer.render();
    expect(singleContainer.querySelector<HTMLInputElement>(".openloom-fileviewer-word-goto-input")?.disabled).toBe(true);
    expect(singleContainer.querySelector<HTMLButtonElement>(".openloom-fileviewer-word-goto-btn")?.disabled).toBe(true);
    singleRenderer.destroy?.();
    singleContainer.remove();
  });

  it("滚动时同步当前页码", () => {
    const renderer = createWordRenderer(makeDoc(), makeHost(container));
    renderer.render();
    const label = (): string | null => container.querySelector(".openloom-fileviewer-word-page-indicator")?.textContent ?? null;
    const wraps = Array.from(container.querySelectorAll<HTMLElement>(".openloom-fileviewer-word-page-wrap"));
    Object.defineProperty(wraps[0], "offsetTop", { value: 16, configurable: true });
    Object.defineProperty(wraps[0], "offsetHeight", { value: 600, configurable: true });
    Object.defineProperty(wraps[1], "offsetTop", { value: 632, configurable: true });
    Object.defineProperty(wraps[1], "offsetHeight", { value: 600, configurable: true });
    const scroll = container.querySelector<HTMLElement>(".openloom-fileviewer-word-scroll")!;
    Object.defineProperty(scroll, "clientHeight", { value: 500, configurable: true });
    scroll.scrollTop = 600;
    scroll.dispatchEvent(new Event("scroll"));
    expect(label()).toBe("第 2 / 2 页");
    scroll.scrollTop = 0;
    scroll.dispatchEvent(new Event("scroll"));
    expect(label()).toBe("第 1 / 2 页");
    renderer.destroy?.();
  });

  it("页面进入可视区域时才渲染并显示页面级加载占位，离开视野不显示", () => {
    let callback: IntersectionObserverCallback | null = null;
    const fakeIO = class {
      constructor(cb: IntersectionObserverCallback) {
        callback = cb;
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
    vi.stubGlobal("IntersectionObserver", fakeIO as unknown as typeof IntersectionObserver);
    let frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    const runFrames = (): void => {
      const list = frames;
      frames = [];
      for (const cb of list) cb(0);
    };

    const renderer = createWordRenderer(makeDoc(), makeHost(container));
    renderer.render();
    const wraps = Array.from(container.querySelectorAll<HTMLElement>(".openloom-fileviewer-word-page-wrap"));
    expect(wraps).toHaveLength(2);
    // 首屏页面已同步填充，其余页面暂不渲染
    expect(wraps[0].querySelectorAll(".openloom-fileviewer-word-text").length).toBeGreaterThan(0);
    expect(wraps[1].querySelectorAll(".openloom-fileviewer-word-text")).toHaveLength(0);
    expect(wraps[1].querySelector(".openloom-fileviewer-loading-page")).toBeNull();

    // 不可视页面：不显示 loading、不填充
    callback!(
      [{ isIntersecting: false, target: wraps[1] } as unknown as IntersectionObserverEntry],
      {} as IntersectionObserver
    );
    expect(wraps[1].querySelector(".openloom-fileviewer-loading-page")).toBeNull();
    expect(wraps[1].querySelectorAll(".openloom-fileviewer-word-text")).toHaveLength(0);

    // 进入视口：先显示页面级 loading 占位，按帧填充后移除
    callback!(
      [{ isIntersecting: true, target: wraps[1] } as unknown as IntersectionObserverEntry],
      {} as IntersectionObserver
    );
    const loading = wraps[1].querySelector(".openloom-fileviewer-loading-page");
    expect(loading).not.toBeNull();
    expect(loading?.textContent).toContain("正在渲染页面");
    expect(wraps[1].querySelectorAll(".openloom-fileviewer-word-text")).toHaveLength(0);

    runFrames();
    expect(wraps[1].querySelectorAll(".openloom-fileviewer-word-text")).toHaveLength(0);
    runFrames();
    expect(wraps[1].querySelector(".openloom-fileviewer-loading-page")).toBeNull();
    expect(Array.from(wraps[1].querySelectorAll(".openloom-fileviewer-word-text")).map(el => el.textContent)).toContain(
      "第二页文字"
    );
    renderer.destroy?.();
  });

  it("文字样式：粗体 / 下划线 / 字号 / 斜体 / 高亮", () => {
    const renderer = createWordRenderer(makeDoc(), makeHost(container));
    renderer.render();
    const textEls = Array.from(container.querySelectorAll<HTMLElement>(".openloom-fileviewer-word-text"));
    const bold = textEls.find(el => el.textContent === "粗体红色")!;
    expect(bold.style.fontWeight).toBe("700");
    expect(bold.style.textDecoration).toBe("underline");
    expect(bold.style.fontSize).toBe("18.67px");
    const hl = textEls.find(el => el.textContent === "高亮")!;
    expect(hl.style.fontStyle).toBe("italic");
    const hlCss = hl.style.cssText.toLowerCase();
    expect(hlCss.includes("ffff00") || /255,\s*255,\s*0/.test(hlCss)).toBe(true);
  });

  it("超链接渲染为 a 标签，上标用内嵌 span", () => {
    const renderer = createWordRenderer(makeDoc(), makeHost(container));
    renderer.render();
    const a = container.querySelector<HTMLAnchorElement>(".openloom-fileviewer-word-text a");
    expect(a).not.toBeNull();
    expect(a!.getAttribute("href")).toBe("https://example.com/");
    expect(a!.getAttribute("target")).toBe("_blank");
    expect(a!.getAttribute("rel")).toBe("noopener noreferrer");
    expect(a!.textContent).toBe("链接");
    const sup = Array.from(container.querySelectorAll<HTMLElement>(".openloom-fileviewer-word-text span")).find(
      el => el.textContent === "上标"
    )!;
    expect(sup.style.verticalAlign).toBe("super");
    expect(sup.style.fontSize).toBe("0.7em");
  });

  it("图片：asset 转 URL、占位 run 与解析失败占位", () => {
    const renderer = createWordRenderer(makeDoc(), makeHost(container));
    renderer.render();
    const wraps = Array.from(container.querySelectorAll(".openloom-fileviewer-word-image"));
    expect(wraps).toHaveLength(3);
    const img = wraps[0].querySelector<HTMLImageElement>("img");
    expect(img).not.toBeNull();
    expect(img!.getAttribute("src")).toBe("blob:mock-ok");
    expect(img!.getAttribute("draggable")).toBe("false");
    expect(wraps[1].querySelector(".openloom-fileviewer-word-placeholder")?.textContent).toBe("[图表暂不支持预览]");
    expect(wraps[2].querySelector(".openloom-fileviewer-word-placeholder")?.textContent).toBe("[图片加载失败]");
  });

  it("缩放切换更新页面容器尺寸与 transform", () => {
    const renderer = createWordRenderer(makeDoc(), makeHost(container));
    renderer.render();
    const select = container.querySelector<HTMLSelectElement>(".openloom-fileviewer-word-toolbar select")!;
    expect(select).not.toBeNull();
    // 默认 100%
    expect(select.value).toBe("1");
    const wrap = container.querySelector<HTMLElement>(".openloom-fileviewer-word-page-wrap")!;
    const surface = wrap.querySelector<HTMLElement>(".openloom-fileviewer-word-page")!;
    expect(surface.style.transform).toBe("scale(1)");
    select.value = "1.5";
    select.dispatchEvent(new Event("change"));
    expect(wrap.style.width).toBe("600px");
    expect(wrap.style.height).toBe("900px");
    expect(surface.style.transform).toBe("scale(1.5)");
    // 回到适应窗口：jsdom 中 clientWidth/clientHeight 为 0 → 缩放回退为 1
    select.value = "fit";
    select.dispatchEvent(new Event("change"));
    expect(surface.style.transform).toBe("scale(1)");
  });

  it("默认缩放：PC 按 1.5 倍阈值判定、无尺寸延迟补判，移动端默认适应窗口", () => {
    const c1 = document.createElement("div");
    document.body.appendChild(c1);
    const r1 = createWordRenderer(makeDoc(), makeHost(c1));
    r1.render();
    const sel1 = c1.querySelector<HTMLSelectElement>(".openloom-fileviewer-word-toolbar select")!;
    const scroll1 = c1.querySelector<HTMLElement>(".openloom-fileviewer-word-scroll")!;
    const surface1 = c1.querySelector<HTMLElement>(".openloom-fileviewer-word-page")!;
    // 无布局尺寸：保留 100%
    expect(sel1.value).toBe("1");
    expect(surface1.style.transform).toBe("scale(1)");
    // 尺寸就绪后：页面 400x600，可用区域 168x168，宽度超过 1.5 倍 → 适应窗口
    Object.defineProperty(scroll1, "clientWidth", { value: 200, configurable: true });
    Object.defineProperty(scroll1, "clientHeight", { value: 200, configurable: true });
    window.dispatchEvent(new Event("resize"));
    expect(sel1.value).toBe("fit");
    expect(surface1.style.transform).toBe("scale(0.28)");
    r1.destroy?.();
    c1.remove();

    // PC 渲染区域足够大：保持 100%
    const c2 = document.createElement("div");
    document.body.appendChild(c2);
    const r2 = createWordRenderer(makeDoc(), makeHost(c2));
    const scroll2 = c2.querySelector<HTMLElement>(".openloom-fileviewer-word-scroll")!;
    Object.defineProperty(scroll2, "clientWidth", { value: 2000, configurable: true });
    Object.defineProperty(scroll2, "clientHeight", { value: 2000, configurable: true });
    r2.render();
    expect(c2.querySelector<HTMLSelectElement>(".openloom-fileviewer-word-toolbar select")!.value).toBe("1");
    expect(c2.querySelector<HTMLElement>(".openloom-fileviewer-word-page")!.style.transform).toBe("scale(1)");
    r2.destroy?.();
    c2.remove();

    // 移动端无尺寸也默认适应窗口
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({ matches: true, media: query }))
    );
    const c3 = document.createElement("div");
    document.body.appendChild(c3);
    const r3 = createWordRenderer(makeDoc(), makeHost(c3));
    r3.render();
    expect(c3.querySelector<HTMLSelectElement>(".openloom-fileviewer-word-toolbar select")!.value).toBe("fit");
    r3.destroy?.();
    c3.remove();
  });

  it("重复渲染不重复堆积页面元素", () => {
    const renderer = createWordRenderer(makeDoc(), makeHost(container));
    renderer.render();
    renderer.render();
    expect(container.querySelectorAll(".openloom-fileviewer-word-page-wrap")).toHaveLength(2);
    expect(
      Array.from(container.querySelectorAll(".openloom-fileviewer-word-text")).filter(el => el.textContent === "第二页文字")
    ).toHaveLength(1);
    renderer.destroy?.();
  });

  it("表格填充矩形作为背景绘制", () => {
    const doc: DocDocument = {
      format: "docx",
      pageWidthPx: 400,
      pageHeightPx: 600,
      marginTopPx: 40,
      marginBottomPx: 40,
      marginLeftPx: 40,
      marginRightPx: 40,
      blocks: [
        {
          kind: "table",
          colWidthsPx: [160, 160],
          rows: [
            {
              cells: [
                {
                  colSpan: 1,
                  rowSpan: 1,
                  widthPx: 160,
                  fill: "#ddeeff",
                  blocks: [{ kind: "paragraph", runs: [{ text: "单元格", sizePt: 10.5, color: "#000000" }] }]
                },
                {
                  colSpan: 1,
                  rowSpan: 1,
                  widthPx: 160,
                  blocks: [{ kind: "paragraph", runs: [{ text: "B2", sizePt: 10.5, color: "#000000" }] }]
                }
              ]
            }
          ]
        }
      ],
      assets: {}
    };
    const renderer = createWordRenderer(doc, makeHost(container));
    renderer.render();
    const rects = Array.from(container.querySelectorAll<HTMLElement>(".openloom-fileviewer-word-page-wrap:first-child .openloom-fileviewer-word-rect"));
    expect(
      rects.some(el => {
        const s = `${el.style.cssText} ${el.getAttribute("style") ?? ""}`.toLowerCase();
        return s.includes("ddeeff") || /221,\s*238,\s*255/.test(s);
      })
    ).toBe(true);
    const texts = Array.from(container.querySelectorAll(".openloom-fileviewer-word-text")).map(el => el.textContent);
    expect(texts).toContain("单元格");
    expect(texts).toContain("B2");
    renderer.destroy?.();
  });

  it("文本框渲染为嵌套容器：填充、边框与内部文字", () => {
    const doc = makeDoc();
    doc.blocks = [
      {
        kind: "paragraph",
        runs: [
          {
            text: "",
            textbox: {
              w: 180,
              h: 60,
              fill: "#fff2cc",
              line: { color: "#ff0000", widthPx: 2 },
              paddingPx: [4, 6, 4, 6],
              blocks: [{ kind: "paragraph", runs: [{ text: "框内文字", sizePt: 10.5, color: "#000000" }] }]
            }
          }
        ]
      }
    ];
    const renderer = createWordRenderer(doc, makeHost(container));
    renderer.render();
    const box = container.querySelector<HTMLElement>(".openloom-fileviewer-word-textbox");
    expect(box).not.toBeNull();
    expect(box!.style.width).toBe("180px");
    expect(box!.style.height).toBe("60px");
    const css = box!.style.cssText.toLowerCase();
    expect(css.includes("fff2cc") || /255,\s*242,\s*204/.test(css)).toBe(true);
    expect(css).toContain("solid");
    expect(css.includes("ff0000") || /255,\s*0,\s*0/.test(css)).toBe(true);
    const inner = box!.querySelector(".openloom-fileviewer-word-text");
    expect(inner?.textContent).toBe("框内文字");
    // 盒内元素相对盒定位（left/top 不应再叠加页面偏移）
    expect((inner as HTMLElement).style.left).toBe("6px");
  });

  it("外链图片以外部 URL 为 src，加载失败显示占位并告警", () => {
    const warnings: string[] = [];
    const doc: DocDocument = {
      ...makeDoc(),
      blocks: [
        {
          kind: "paragraph",
          runs: [{ text: "", image: { w: 80, h: 40, externalSrc: "https://example.com/x.png", label: "外链图" } }]
        }
      ]
    };
    const renderer = createWordRenderer(doc, makeHost(container, warnings));
    renderer.render();
    const img = container.querySelector<HTMLImageElement>(".openloom-fileviewer-word-image img")!;
    expect(img).not.toBeNull();
    expect(img.getAttribute("src")).toBe("https://example.com/x.png");
    expect(img.getAttribute("alt")).toBe("外链图");
    img.dispatchEvent(new Event("error"));
    expect(container.querySelector(".openloom-fileviewer-word-placeholder")?.textContent).toBe("[外链图片加载失败]");
    expect(warnings).toContain("word.image");
  });

  it("对角线渲染为旋转 div；浮动图片带 z-index", () => {
    const doc: DocDocument = {
      ...makeDoc(),
      blocks: [
        {
          kind: "paragraph",
          runs: [
            { text: "锚定文字", sizePt: 10.5, color: "#000000" },
            {
              text: "",
              image: {
                asset: "img1",
                w: 90,
                h: 40,
                float: { xPx: 20, yPx: 10, wrap: "square", z: 7 }
              }
            }
          ]
        },
        {
          kind: "table",
          colWidthsPx: [160],
          cellMarginPx: 6,
          rows: [
            {
              cells: [
                {
                  colSpan: 1,
                  rowSpan: 1,
                  widthPx: 160,
                  borders: { tl2br: { color: "#0000ff", widthPx: 1 } },
                  blocks: [{ kind: "paragraph", runs: [{ text: "斜线", sizePt: 10.5, color: "#000000" }] }]
                }
              ]
            }
          ]
        }
      ]
    };
    const renderer = createWordRenderer(doc, makeHost(container));
    renderer.render();
    const line = container.querySelector<HTMLElement>(".openloom-fileviewer-word-line");
    expect(line).not.toBeNull();
    expect(line!.style.transform.startsWith("rotate(")).toBe(true);
    expect(line!.style.background || line!.style.cssText).toBeTruthy();
    const floatWrap = Array.from(container.querySelectorAll<HTMLElement>(".openloom-fileviewer-word-image")).find(
      el => el.style.zIndex === "7"
    );
    expect(floatWrap).toBeDefined();
  });
});

describe("createWordRenderer：EMF/WMF/TIFF 栅格化分支", () => {
  function makeAssetDoc(mime: string, data: Uint8Array = new Uint8Array([2, 3, 4, 5])): DocDocument {
    return {
      format: "docx",
      pageWidthPx: 400,
      pageHeightPx: 600,
      marginTopPx: 40,
      marginBottomPx: 40,
      marginLeftPx: 40,
      marginRightPx: 40,
      blocks: [
        {
          kind: "paragraph",
          runs: [{ text: "", image: { asset: "imgF", w: 100, h: 50 } }]
        }
      ],
      assets: {
        imgF: { data, mime }
      }
    };
  }

  beforeEach(() => {
    coreMocks.renderMetafileToCanvas.mockReset();
    coreMocks.decodeTiff.mockReset();
    coreMocks.rasterToCanvas.mockReset();
  });

  it("EMF：renderMetafileToCanvas 返回 canvas 时放入 wrapper 并铺满，告警透传 host", () => {
    const fakeCanvas = document.createElement("canvas");
    coreMocks.renderMetafileToCanvas.mockReturnValue(fakeCanvas);
    const warnings: string[] = [];
    const renderer = createWordRenderer(makeAssetDoc("image/x-emf"), makeHost(container, warnings));
    renderer.render();
    expect(coreMocks.renderMetafileToCanvas).toHaveBeenCalledTimes(1);
    const call = coreMocks.renderMetafileToCanvas.mock.calls[0];
    expect(call[0]).toBeInstanceOf(Uint8Array);
    expect(call[1]).toBeCloseTo(100, 0);
    expect(call[2]).toBeCloseTo(50, 0);
    expect(typeof call[3]?.onWarn).toBe("function");
    const wrap = container.querySelector<HTMLElement>(".openloom-fileviewer-word-image")!;
    const cv = wrap.querySelector("canvas");
    expect(cv).not.toBeNull();
    expect(cv!.style.width).toBe("100%");
    expect(cv!.style.height).toBe("100%");
    expect(cv!.style.objectFit).toBe("contain");
    expect(cv!.style.display).toBe("block");
    call[3].onWarn("word.metafile", "元文件存在未知记录");
    expect(warnings).toContain("word.metafile");
    renderer.destroy?.();
  });

  it("WMF：同样走 renderMetafileToCanvas", () => {
    const fakeCanvas = document.createElement("canvas");
    coreMocks.renderMetafileToCanvas.mockReturnValue(fakeCanvas);
    const renderer = createWordRenderer(makeAssetDoc("image/x-wmf"), makeHost(container));
    renderer.render();
    expect(coreMocks.renderMetafileToCanvas).toHaveBeenCalledTimes(1);
    const wrap = container.querySelector<HTMLElement>(".openloom-fileviewer-word-image")!;
    expect(wrap.querySelector("canvas")).not.toBeNull();
    expect(wrap.querySelector("img")).toBeNull();
    renderer.destroy?.();
  });

  it("EMF：渲染返回 null 时降级为 [图片加载失败] 占位", () => {
    coreMocks.renderMetafileToCanvas.mockReturnValue(null);
    const renderer = createWordRenderer(makeAssetDoc("image/x-emf"), makeHost(container));
    renderer.render();
    const wrap = container.querySelector<HTMLElement>(".openloom-fileviewer-word-image")!;
    expect(wrap.querySelector("canvas")).toBeNull();
    expect(wrap.querySelector("img")).toBeNull();
    expect(wrap.querySelector(".openloom-fileviewer-word-placeholder")?.textContent).toBe("[图片加载失败]");
    renderer.destroy?.();
  });

  it("TIFF：decodeTiff → rasterToCanvas 产出 canvas", () => {
    const raster = { width: 2, height: 1, data: new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255]) };
    coreMocks.decodeTiff.mockReturnValue(raster);
    const fakeCanvas = document.createElement("canvas");
    coreMocks.rasterToCanvas.mockReturnValue(fakeCanvas);
    const renderer = createWordRenderer(makeAssetDoc("image/tiff"), makeHost(container));
    renderer.render();
    expect(coreMocks.decodeTiff).toHaveBeenCalledTimes(1);
    expect(coreMocks.rasterToCanvas).toHaveBeenCalledWith(raster, 100, 50);
    const wrap = container.querySelector<HTMLElement>(".openloom-fileviewer-word-image")!;
    const cv = wrap.querySelector("canvas");
    expect(cv).not.toBeNull();
    expect(cv!.style.width).toBe("100%");
    expect(cv!.style.height).toBe("100%");
    expect(cv!.style.objectFit).toBe("contain");
    renderer.destroy?.();
  });

  it("TIFF：解码失败或栅格化失败时降级为 [图片加载失败]", () => {
    coreMocks.decodeTiff.mockReturnValue(null);
    const r1 = createWordRenderer(makeAssetDoc("image/tiff"), makeHost(container));
    r1.render();
    expect(container.querySelector(".openloom-fileviewer-word-placeholder")?.textContent).toBe("[图片加载失败]");
    r1.destroy?.();
    container.replaceChildren();

    coreMocks.decodeTiff.mockReturnValue({ width: 1, height: 1, data: new Uint8ClampedArray(4) });
    coreMocks.rasterToCanvas.mockReturnValue(null);
    const r2 = createWordRenderer(makeAssetDoc("image/tiff"), makeHost(container));
    r2.render();
    expect(container.querySelector(".openloom-fileviewer-word-placeholder")?.textContent).toBe("[图片加载失败]");
    r2.destroy?.();
  });

  it("BMP 等其它位图仍走 host.assets.resolve → img 分支", () => {
    const renderer = createWordRenderer(makeAssetDoc("image/bmp"), makeHost(container));
    renderer.render();
    expect(coreMocks.renderMetafileToCanvas).not.toHaveBeenCalled();
    expect(coreMocks.decodeTiff).not.toHaveBeenCalled();
    const img = container.querySelector<HTMLImageElement>(".openloom-fileviewer-word-image img");
    expect(img).not.toBeNull();
    expect(img!.getAttribute("src")).toBe("blob:mock-ok");
    renderer.destroy?.();
  });

  it("双击位图图片以字节源打开灯箱，图片加载失败后解除双击", () => {
    coreMocks.openImageLightbox.mockReset();
    const data = new Uint8Array([2, 3, 4, 5]);
    const renderer = createWordRenderer(makeAssetDoc("image/bmp", data), makeHost(container));
    renderer.render();
    const wrap = container.querySelector<HTMLElement>(".openloom-fileviewer-word-image")!;
    expect(wrap.style.cursor).toBe("zoom-in");
    wrap.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(coreMocks.openImageLightbox).toHaveBeenCalledTimes(1);
    const opts = coreMocks.openImageLightbox.mock.calls[0][0];
    expect(opts.title).toBe("图片预览");
    expect(opts.source.data).toBe(data);
    expect(opts.source.mime).toBe("image/bmp");

    const img = wrap.querySelector("img")!;
    img.dispatchEvent(new Event("error"));
    expect(wrap.querySelector(".openloom-fileviewer-word-placeholder")?.textContent).toBe("[图片加载失败]");
    expect(wrap.style.cursor).toBe("");
    wrap.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(coreMocks.openImageLightbox).toHaveBeenCalledTimes(1);
    renderer.destroy?.();
  });

  it("EMF/TIFF 画布成功时同样支持双击打开灯箱，失败占位不响应", () => {
    coreMocks.openImageLightbox.mockReset();
    const fakeCanvas = document.createElement("canvas");
    coreMocks.renderMetafileToCanvas.mockReturnValue(fakeCanvas);
    const emfData = new Uint8Array([2, 3, 4, 5]);
    const r1 = createWordRenderer(makeAssetDoc("image/x-emf", emfData), makeHost(container));
    r1.render();
    const wrap1 = container.querySelector<HTMLElement>(".openloom-fileviewer-word-image")!;
    wrap1.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(coreMocks.openImageLightbox).toHaveBeenCalledTimes(1);
    expect(coreMocks.openImageLightbox.mock.calls[0][0].source.data).toBe(emfData);
    expect(coreMocks.openImageLightbox.mock.calls[0][0].source.mime).toBe("image/x-emf");
    r1.destroy?.();
    container.replaceChildren();

    coreMocks.renderMetafileToCanvas.mockReturnValue(null);
    const r2 = createWordRenderer(makeAssetDoc("image/x-emf", emfData), makeHost(container));
    r2.render();
    const wrap2 = container.querySelector<HTMLElement>(".openloom-fileviewer-word-image")!;
    expect(wrap2.style.cursor).toBe("");
    wrap2.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(coreMocks.openImageLightbox).toHaveBeenCalledTimes(1);
    r2.destroy?.();
    container.replaceChildren();

    coreMocks.decodeTiff.mockReturnValue({ width: 1, height: 1, data: new Uint8ClampedArray(4) });
    coreMocks.rasterToCanvas.mockReturnValue(fakeCanvas);
    const tiffData = new Uint8Array([7, 8, 9]);
    const r3 = createWordRenderer(makeAssetDoc("image/tiff", tiffData), makeHost(container));
    r3.render();
    const wrap3 = container.querySelector<HTMLElement>(".openloom-fileviewer-word-image")!;
    wrap3.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(coreMocks.openImageLightbox).toHaveBeenCalledTimes(2);
    expect(coreMocks.openImageLightbox.mock.calls[1][0].source.data).toBe(tiffData);
    expect(coreMocks.openImageLightbox.mock.calls[1][0].source.mime).toBe("image/tiff");
    r3.destroy?.();
    container.replaceChildren();
  });

  it("外链图片以 URL 打开灯箱，加载失败后不再响应双击", () => {
    coreMocks.openImageLightbox.mockReset();
    const doc: DocDocument = {
      format: "docx",
      pageWidthPx: 400,
      pageHeightPx: 600,
      marginTopPx: 40,
      marginBottomPx: 40,
      marginLeftPx: 40,
      marginRightPx: 40,
      blocks: [
        {
          kind: "paragraph",
          runs: [{ text: "", image: { w: 80, h: 40, externalSrc: "https://example.com/x.png", label: "外链图" } }]
        }
      ],
      assets: {}
    };
    const renderer = createWordRenderer(doc, makeHost(container));
    renderer.render();
    const wrap = container.querySelector<HTMLElement>(".openloom-fileviewer-word-image")!;
    wrap.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(coreMocks.openImageLightbox).toHaveBeenCalledTimes(1);
    expect(coreMocks.openImageLightbox.mock.calls[0][0].source).toBe("https://example.com/x.png");
    expect(coreMocks.openImageLightbox.mock.calls[0][0].title).toBe("图片预览");

    const img = wrap.querySelector("img")!;
    img.dispatchEvent(new Event("error"));
    expect(wrap.querySelector(".openloom-fileviewer-word-placeholder")?.textContent).toBe("[外链图片加载失败]");
    expect(wrap.style.cursor).toBe("");
    wrap.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(coreMocks.openImageLightbox).toHaveBeenCalledTimes(1);
    renderer.destroy?.();
    container.replaceChildren();
  });
});
