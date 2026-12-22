// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenderHost } from "@open-loom.com/fileviewer-core";
import type { EpubDoc } from "../model";
import { createEpubRenderer } from "../render";

const epubLinkMock = vi.hoisted(() => vi.fn());
vi.mock("@open-loom.com/fileviewer-core", async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, openExternalLinkConfirm: epubLinkMock };
});

function makeDoc(): EpubDoc {
  return {
    format: "epub",
    title: "示例电子书：一个非常长的书名用于验证省略显示",
    author: "测试作者",
    language: "zh-CN",
    chapters: [
      {
        id: "ch1",
        title: "第一章 起始",
        nodes: [
          { type: "element", tag: "h1", children: [{ type: "text", text: "第一章 起始" }] },
          {
            type: "element",
            tag: "p",
            children: [
              { type: "text", text: "这是" },
              { type: "element", tag: "strong", children: [{ type: "text", text: "第一段" }] },
              { type: "text", text: "正文内容。" }
            ]
          },
          {
            type: "element",
            tag: "div",
            children: [
              { type: "image", resourceId: "OEBPS/img.png", alt: "插图" },
              { type: "image", resourceId: "OEBPS/missing.png", alt: "缺失图片" }
            ]
          },
          {
            type: "element",
            tag: "a",
            attrs: { href: "https://example.com" },
            children: [{ type: "text", text: "链接文本" }]
          },
          {
            type: "element",
            tag: "a",
            attrs: { href: "ch2.xhtml" },
            children: [{ type: "text", text: "内部链接" }]
          },
          {
            type: "element",
            tag: "a",
            attrs: { href: "javascript:alert(1)" },
            children: [{ type: "text", text: "javascript:alert(1)" }]
          }
        ]
      },
      {
        id: "ch2",
        title: "第二章 继续",
        nodes: [
          { type: "element", tag: "p", children: [{ type: "text", text: "第二章正文内容。" }] },
          // 模型文本中携带标签字符：必须按纯文本呈现，不能生成元素
          { type: "text", text: "<script>alert(1)</script>" },
          // 非白名单标签（防御）：渲染端用 span 兜底，不能创建 script 元素
          { type: "element", tag: "script", children: [{ type: "text", text: "不应成为脚本" }] }
        ]
      },
      { id: "ch3", title: "第三章 空的", nodes: [] }
    ],
    resources: {
      "OEBPS/img.png": { mime: "image/png", data: new Uint8Array([1, 2, 3]) }
    }
  };
}

function makeHost(
  container: HTMLElement,
  opts: { resolve?: (data: Uint8Array, mime?: string) => string | null; warnings?: string[] } = {}
): { host: RenderHost; controller: AbortController; warnings: string[] } {
  const controller = new AbortController();
  const warnings = opts.warnings ?? [];
  const host: RenderHost = {
    container,
    assets: {
      resolve: opts.resolve ?? (() => "blob:mock-image"),
      revokeAll: () => {}
    },
    warn: (code: string) => {
      warnings.push(code);
    },
    signal: controller.signal
  };
  return { host, controller, warnings };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("epub 渲染器", () => {
  let container: HTMLElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
  });

  function root(): HTMLElement | null {
    return container.querySelector(".openloom-fileviewer-epub") as HTMLElement | null;
  }
  function titleEl(): HTMLElement {
    return container.querySelector(".openloom-fileviewer-epub-book-title") as HTMLElement;
  }
  function selectEl(): HTMLSelectElement {
    return container.querySelector(".openloom-fileviewer-epub-select") as HTMLSelectElement;
  }
  function prevBtn(): HTMLButtonElement {
    return Array.from(container.querySelectorAll("button")).find(b => b.textContent === "上一章") as HTMLButtonElement;
  }
  function nextBtn(): HTMLButtonElement {
    return Array.from(container.querySelectorAll("button")).find(b => b.textContent === "下一章") as HTMLButtonElement;
  }
  function counterEl(): HTMLElement {
    return container.querySelector(".openloom-fileviewer-epub-counter") as HTMLElement;
  }
  function chapterTitleEl(): HTMLElement {
    return container.querySelector(".openloom-fileviewer-epub-chapter-title") as HTMLElement;
  }
  function contentEl(): HTMLElement {
    return container.querySelector(".openloom-fileviewer-epub-content") as HTMLElement;
  }
  function viewerEl(): HTMLElement {
    return container.querySelector(".openloom-fileviewer-epub-viewer") as HTMLElement;
  }

  it("挂载根节点、工具栏、章节内容，按节点树重建并异步设置图片 src", async () => {
    const bundle = makeHost(container);
    const renderer = createEpubRenderer(makeDoc(), bundle.host);
    renderer.render();

    // 样式幂等注入
    expect(document.getElementById("openloom-fileviewer-epub-style")).toBeTruthy();
    expect(root()).not.toBeNull();

    expect(titleEl().textContent).toContain("示例电子书");
    const sel = selectEl();
    expect(Array.from(sel.options).map(o => o.textContent)).toEqual([
      "第一章 起始",
      "第二章 继续",
      "第三章 空的"
    ]);
    expect(sel.value).toBe("0");

    const buttons = Array.from(container.querySelectorAll("button"));
    expect(buttons.map(b => b.textContent)).toEqual(["上一章", "下一章"]);
    expect(prevBtn().disabled).toBe(true);
    expect(nextBtn().disabled).toBe(false);
    // 按钮不使用原生 title 属性
    expect(buttons.some(b => b.hasAttribute("title"))).toBe(false);

    expect(counterEl().textContent).toBe("1 / 3");
    expect(chapterTitleEl().textContent).toBe("第一章 起始");

    const content = contentEl();
    expect(content.textContent).toContain("这是第一段正文内容。");
    expect(content.querySelector("h1")?.textContent).toBe("第一章 起始");
    expect(content.querySelector("strong")?.textContent).toBe("第一段");

    // 外部链接渲染为可点击 a（点击弹确认框、未设 target）；内部与非法协议链接保持不可点击 span
    epubLinkMock.mockClear();
    const extLink = content.querySelector<HTMLAnchorElement>("a.openloom-fileviewer-epub-link-external")!;
    expect(extLink).not.toBeNull();
    expect(extLink.getAttribute("href")).toBe("https://example.com");
    expect(extLink.getAttribute("target")).toBeNull();
    expect(extLink.getAttribute("rel")).toBe("noopener noreferrer");
    expect(extLink.textContent).toBe("链接文本");
    const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
    extLink.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(epubLinkMock).toHaveBeenCalledTimes(1);
    expect(epubLinkMock).toHaveBeenCalledWith({ url: "https://example.com" });
    const internal = Array.from(content.querySelectorAll<HTMLElement>(".openloom-fileviewer-epub-link")).filter(
      el => el.tagName === "SPAN"
    );
    expect(internal.map(el => el.textContent)).toEqual(["内部链接", "javascript:alert(1)"]);
    expect(content.querySelectorAll("a")).toHaveLength(1);

    // 图片节点：有资源的 img 异步设置 src；资源不存在的显示占位 alt 文本
    await flush();
    const imgs = content.querySelectorAll("img.openloom-fileviewer-epub-image");
    expect(imgs).toHaveLength(1);
    expect((imgs[0] as HTMLImageElement).getAttribute("src")).toBe("blob:mock-image");
    expect((imgs[0] as HTMLImageElement).alt).toBe("插图");
    const placeholder = content.querySelector(".openloom-fileviewer-epub-image-placeholder") as HTMLElement;
    expect(placeholder).not.toBeNull();
    expect(placeholder.textContent).toBe("缺失图片");

    expect(bundle.warnings).toEqual([]);
    renderer.destroy?.();
  });

  it("切换章节：按钮 / 下拉切换时清空重绘、更新计数与按钮状态、滚动回顶部", async () => {
    const bundle = makeHost(container);
    const renderer = createEpubRenderer(makeDoc(), bundle.host);
    renderer.render();
    await flush();

    const content = contentEl();
    viewerEl().scrollTop = 120;

    // 下一章
    nextBtn().click();
    expect(viewerEl().scrollTop).toBe(0);
    expect(counterEl().textContent).toBe("2 / 3");
    expect(chapterTitleEl().textContent).toBe("第二章 继续");
    expect(selectEl().value).toBe("1");
    expect(content.textContent).toContain("第二章正文内容。");
    expect(content.textContent).not.toContain("第一段");
    expect(prevBtn().disabled).toBe(false);
    expect(nextBtn().disabled).toBe(false);
    // 文本中的标签字符不成为元素，非白名单标签不得生成 script 元素
    expect(content.querySelector("script")).toBeNull();
    expect(content.textContent).toContain("<script>alert(1)</script>");
    expect(content.querySelector("span")?.textContent).toBe("不应成为脚本");

    // 下一章：空章节占位
    nextBtn().click();
    expect(counterEl().textContent).toBe("3 / 3");
    expect(chapterTitleEl().textContent).toBe("第三章 空的");
    expect(content.querySelector(".openloom-fileviewer-epub-empty")?.textContent).toBe("本章暂无内容");
    expect(nextBtn().disabled).toBe(true);
    expect(prevBtn().disabled).toBe(false);

    // 上一章
    prevBtn().click();
    expect(counterEl().textContent).toBe("2 / 3");
    expect(content.textContent).toContain("第二章正文内容。");

    // 下拉选择第一章
    const sel = selectEl();
    sel.value = "0";
    sel.dispatchEvent(new Event("change"));
    expect(counterEl().textContent).toBe("1 / 3");
    expect(chapterTitleEl().textContent).toBe("第一章 起始");
    expect(content.textContent).toContain("这是第一段正文内容。");
    expect(prevBtn().disabled).toBe(true);

    renderer.destroy?.();
  });

  it("host.assets.resolve 返回 null 时不出错，图片保留无 src", async () => {
    const bundle = makeHost(container, { resolve: () => null });
    const renderer = createEpubRenderer(makeDoc(), bundle.host);
    expect(() => renderer.render()).not.toThrow();
    await flush();

    const content = contentEl();
    const img = content.querySelector("img.openloom-fileviewer-epub-image") as HTMLImageElement;
    expect(img).not.toBeNull();
    expect(img.getAttribute("src")).toBeNull();
    const placeholder = content.querySelector(".openloom-fileviewer-epub-image-placeholder") as HTMLElement;
    expect(placeholder?.textContent).toBe("缺失图片");
    expect(bundle.warnings).toEqual([]);

    renderer.destroy?.();
  });

  it("空书显示占位提示且工具栏禁用", () => {
    const bundle = makeHost(container);
    const emptyDoc: EpubDoc = {
      format: "epub",
      title: "",
      author: "",
      language: "",
      chapters: [],
      resources: {}
    };
    const renderer = createEpubRenderer(emptyDoc, bundle.host);
    renderer.render();

    expect(root()).not.toBeNull();
    expect(titleEl().textContent).toBe("未命名电子书");
    expect(contentEl().querySelector(".openloom-fileviewer-epub-empty")?.textContent).toBe(
      "这本电子书没有可显示的章节"
    );
    expect(counterEl().textContent).toBe("0 / 0");
    expect(selectEl().options).toHaveLength(0);
    expect(selectEl().disabled).toBe(true);
    expect(prevBtn().disabled).toBe(true);
    expect(nextBtn().disabled).toBe(true);

    renderer.destroy?.();
  });

  it("render 重复调用不重复挂载，样式只注入一次", () => {
    const bundle = makeHost(container);
    const doc = makeDoc();
    const r1 = createEpubRenderer(doc, bundle.host);
    r1.render();
    r1.render();
    expect(container.querySelectorAll(".openloom-fileviewer-epub")).toHaveLength(1);
    expect(document.querySelectorAll("#openloom-fileviewer-epub-style")).toHaveLength(1);

    const other = document.createElement("div");
    document.body.appendChild(other);
    const r2 = createEpubRenderer(doc, makeHost(other).host);
    r2.render();
    expect(document.querySelectorAll("#openloom-fileviewer-epub-style")).toHaveLength(1);

    r1.destroy?.();
    r2.destroy?.();
    other.remove();
  });

  it("destroy 清理 DOM 与监听，幂等，销毁后异步图片不再设置 src", async () => {
    const bundle = makeHost(container);
    const renderer = createEpubRenderer(makeDoc(), bundle.host);
    renderer.render();
    const img = container.querySelector("img.openloom-fileviewer-epub-image") as HTMLImageElement;
    expect(img).not.toBeNull();

    renderer.destroy?.();
    expect(root()).toBeNull();
    expect(() => renderer.destroy?.()).not.toThrow();

    // 销毁后异步图片不设置 src，也不抛错
    await flush();
    expect(img.getAttribute("src")).toBeNull();
    // 销毁后触发旧按钮/信号不抛错
    expect(() => bundle.controller.abort()).not.toThrow();

    // host.signal 已中止的宿主不再渲染
    const abortedContainer = document.createElement("div");
    document.body.appendChild(abortedContainer);
    const abortedBundle = makeHost(abortedContainer);
    abortedBundle.controller.abort();
    const r2 = createEpubRenderer(makeDoc(), abortedBundle.host);
    expect(() => r2.render()).not.toThrow();
    expect(abortedContainer.querySelector(".openloom-fileviewer-epub")).not.toBeNull();
    expect(abortedContainer.querySelector(".openloom-fileviewer-epub-content")?.childNodes.length ?? 0).toBe(0);
    expect(() => r2.destroy?.()).not.toThrow();
    abortedContainer.remove();
  });
});
