// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createAbortController,
  createTextRenderer,
  MARKDOWN_RENDER_MAX_CHARS,
  parseText,
  renderMarkdownToElement,
  resolveLimits,
  type Limits,
  type ParseContext,
  type RenderHost,
  type TextDoc
} from "../index";

const linkConfirmMock = vi.hoisted(() => vi.fn());
vi.mock("../render/linkConfirm", async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, openExternalLinkConfirm: linkConfirmMock };
});

function toBuf(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function parse(text: string, name?: string, limits?: Partial<Limits>): TextDoc {
  const bytes = new TextEncoder().encode(text);
  const ctx: ParseContext = {
    name,
    limits: resolveLimits(limits),
    warn: () => undefined,
    progress: () => undefined,
    isAborted: () => false,
    throwIfAborted: () => undefined
  };
  return parseText(toBuf(bytes), ctx);
}

function makeHost(container: HTMLElement): RenderHost {
  return {
    container,
    assets: { resolve: () => null, revokeAll: () => undefined },
    warn: () => undefined,
    signal: createAbortController().signal
  };
}

function setup(doc: TextDoc): { container: HTMLElement; renderer: ReturnType<typeof createTextRenderer> } {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const renderer = createTextRenderer(doc, makeHost(container));
  renderer.render();
  return { container, renderer };
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("Markdown 安全渲染器", () => {
  it("渲染标题、行内格式、引用、嵌套列表、任务列表、分隔线、代码块与表格", () => {
    const md = [
      "# 标题",
      "",
      '段落 **加粗** *斜体* ***粗斜*** ~~删除~~ `code` 与 [链接](https://example.com "标题")',
      "",
      "> 引用 **高亮**",
      "",
      "- 一级",
      "  - 二级",
      "- [x] 已完成",
      "- [ ] 未完成",
      "",
      "1. 第一",
      "2. 第二",
      "",
      "---",
      "",
      "```ts",
      "const x = 1;",
      "```",
      "",
      "| 名称 | 数值 |",
      "| :--- | ---: |",
      "| a | 1 |"
    ].join("\n");
    const { root } = renderMarkdownToElement(md);

    expect(root.querySelector("h1")?.textContent).toBe("标题");
    const p = root.querySelector("p") as HTMLElement;
    expect(p.querySelector("strong")?.textContent).toBe("加粗");
    expect(p.querySelector("em")?.textContent).toBe("斜体");
    expect(p.querySelector("del")?.textContent).toBe("删除");
    expect(p.querySelector("code")?.textContent).toBe("code");
    expect(p.querySelector("strong em")?.textContent).toBe("粗斜");
    const link = p.querySelector("a") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("https://example.com");
    expect(link.getAttribute("target")).toBeNull();
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link.textContent).toBe("链接");

    expect(root.querySelector("blockquote strong")?.textContent).toBe("高亮");

    const outerList = root.querySelector("ul") as HTMLElement;
    expect(outerList.children.length).toBe(3);
    expect(outerList.children[0].querySelector("ul li")?.textContent).toBe("二级");
    const tasks = root.querySelectorAll("li.openloom-fileviewer-md-task-item");
    expect(tasks.length).toBe(2);
    const checked = tasks[0].querySelector("input") as HTMLInputElement;
    const unchecked = tasks[1].querySelector("input") as HTMLInputElement;
    expect(checked.disabled).toBe(true);
    expect(checked.checked).toBe(true);
    expect(unchecked.disabled).toBe(true);
    expect(unchecked.checked).toBe(false);
    expect(tasks[0].textContent).toContain("已完成");

    const ol = root.querySelector("ol") as HTMLElement;
    expect(ol.children.length).toBe(2);
    expect(root.querySelector("hr")).not.toBeNull();

    const pre = root.querySelector("pre") as HTMLElement;
    expect(pre.querySelector(".openloom-fileviewer-md-code-lang")?.textContent).toBe("ts");
    expect(pre.querySelector("code")?.textContent).toBe("const x = 1;");
    expect(pre.querySelector(".tok-keyword")?.textContent).toBe("const");

    const table = root.querySelector("table") as HTMLElement;
    const headers = table.querySelectorAll("th");
    expect(headers.length).toBe(2);
    expect((headers[0] as HTMLElement).style.textAlign).toBe("left");
    expect((headers[1] as HTMLElement).style.textAlign).toBe("right");
    expect(table.querySelectorAll("tbody tr").length).toBe(1);
    expect(table.querySelector("td")?.textContent).toBe("a");
  });

  it("原始 HTML 按文本显示，危险链接被拦截，图片只渲染占位不加载远程资源", () => {
    const md = [
      "<script>alert(1)</script> <img src=x onerror=alert(1)>",
      "",
      "[bad](javascript:alert(1)) [bad2](data:text/html,hi) [ok](/docs/a.md) [anchor](#sec) [mail](mailto:a@b.com)",
      "",
      "![远程图](https://example.com/a.png) ![坏图](javascript:alert(1))",
      "",
      "<https://example.com/auto>"
    ].join("\n");
    const { root } = renderMarkdownToElement(md);

    expect(root.querySelector("script")).toBeNull();
    expect(root.querySelector("img")).toBeNull();
    expect(root.querySelector("[onerror]")).toBeNull();
    expect(root.textContent).toContain("<script>alert(1)</script>");
    expect(root.textContent).toContain("<img src=x onerror=alert(1)>");

    const links = Array.from(root.querySelectorAll("a"));
    for (const a of links) {
      const href = (a.getAttribute("href") || "").toLowerCase();
      expect(href.indexOf("javascript:")).toBe(-1);
      expect(href.indexOf("data:")).toBe(-1);
    }
    const relative = links.find(a => a.getAttribute("href") === "/docs/a.md");
    expect(relative).toBeTruthy();
    expect(relative?.getAttribute("target")).toBeNull();
    const anchor = links.find(a => a.getAttribute("href") === "#sec");
    expect(anchor?.textContent).toBe("anchor");
    expect(links.find(a => a.getAttribute("href") === "mailto:a@b.com")).toBeTruthy();
    const auto = links.find(a => a.getAttribute("href") === "https://example.com/auto");
    expect(auto?.getAttribute("target")).toBeNull();
    expect(root.textContent).toContain("bad");
    expect(root.textContent).toContain("bad2");

    const images = root.querySelectorAll(".openloom-fileviewer-md-image");
    expect(images.length).toBe(2);
    expect(images[0].textContent).toContain("远程图");
    expect(images[0].querySelector("a")?.getAttribute("href")).toBe("https://example.com/a.png");
    expect(images[1].textContent).toContain("坏图");
    expect(images[1].querySelector("a")).toBeNull();
  });

  it("点击外部链接阻止默认跳转并弹出确认框，内部锚点不拦截", () => {
    linkConfirmMock.mockClear();
    const { root } = renderMarkdownToElement("[外部](https://example.com/page) [锚点](#sec)");
    document.body.appendChild(root);
    const ext = root.querySelector<HTMLAnchorElement>('a[href="https://example.com/page"]')!;
    const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
    ext.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(linkConfirmMock).toHaveBeenCalledTimes(1);
    expect(linkConfirmMock).toHaveBeenCalledWith({ url: "https://example.com/page" });

    const anchor = root.querySelector<HTMLAnchorElement>('a[href="#sec"]')!;
    const ev2 = new MouseEvent("click", { bubbles: true, cancelable: true });
    anchor.dispatchEvent(ev2);
    expect(ev2.defaultPrevented).toBe(false);
    expect(linkConfirmMock).toHaveBeenCalledTimes(1);
    root.remove();
  });

  it("Vue 代码块按 template / script / style 块分别高亮", () => {
    const md = [
      "```vue",
      "<template>",
      '  <div class="box">{{ msg }}</div>',
      "</template>",
      '<script setup lang="ts">',
      "const count = ref(1); // note",
      "</script>",
      "<style scoped>",
      ".box { color: #fff; }",
      "</style>",
      "```"
    ].join("\n");
    const { root } = renderMarkdownToElement(md);
    const pre = root.querySelector("pre") as HTMLElement;
    expect(pre.querySelector(".openloom-fileviewer-md-code-lang")?.textContent).toBe("vue");
    const spans = Array.from(pre.querySelectorAll("code span"));
    const texts = (cls: string): (string | null)[] =>
      spans.filter(s => s.classList.contains(cls)).map(s => s.textContent);
    expect(texts("tok-tag")).toContain("div");
    expect(texts("tok-attr")).toContain("class");
    expect(texts("tok-keyword")).toContain("const");
    expect(texts("tok-number")).toContain("1");
    expect(texts("tok-comment")).toContain("// note");
    expect(texts("tok-key")).toContain("color");
  });

  it("TSX 代码块高亮 JSX 标签、属性并支持跨行属性续行", () => {
    const md = [
      "```tsx",
      "export function App() {",
      "  return (",
      "    <Button",
      '      variant="primary"',
      "      onClick={() => submit()}",
      "    >",
      "      Submit",
      "    </Button>",
      "  );",
      "}",
      "```"
    ].join("\n");
    const { root } = renderMarkdownToElement(md);
    const pre = root.querySelector("pre") as HTMLElement;
    expect(pre.querySelector(".openloom-fileviewer-md-code-lang")?.textContent).toBe("tsx");
    const spans = Array.from(pre.querySelectorAll("code span"));
    const texts = (cls: string): (string | null)[] =>
      spans.filter(s => s.classList.contains(cls)).map(s => s.textContent);
    expect(texts("tok-keyword")).toContain("export");
    expect(texts("tok-tag")).toEqual(["Button", "Button"]);
    expect(texts("tok-attr")).toEqual(["variant", "onClick"]);
    expect(texts("tok-string")).toContain('"primary"');
  });

  it("代码块右上角提供复制按钮，点击写入剪贴板并反馈已复制", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const md = ["```ts", "const x = 1;", "const y = 2;", "```", "", "    indented line"].join("\n");
    const { root } = renderMarkdownToElement(md);
    const pres = root.querySelectorAll("pre");
    expect(pres.length).toBe(2);

    const head = pres[0].querySelector(".openloom-fileviewer-md-code-head") as HTMLElement;
    expect(head).not.toBeNull();
    expect(head.querySelector(".openloom-fileviewer-md-code-lang")?.textContent).toBe("ts");
    const btn = head.querySelector(".openloom-fileviewer-md-copy") as HTMLButtonElement;
    expect(btn).not.toBeNull();
    expect(btn.querySelector("svg")).not.toBeNull();
    expect(btn.textContent).toBe("");
    expect(btn.getAttribute("aria-label")).toBe("复制代码");
    btn.click();
    expect(writeText).toHaveBeenCalledWith("const x = 1;\nconst y = 2;");
    await Promise.resolve();
    expect(btn.classList.contains("is-copied")).toBe(true);
    expect(btn.getAttribute("aria-label")).toBe("已复制");
    expect(btn.querySelector("svg")).not.toBeNull();

    const indentedBtn = pres[1].querySelector(".openloom-fileviewer-md-copy") as HTMLButtonElement;
    expect(indentedBtn).not.toBeNull();
    expect(pres[1].querySelector(".openloom-fileviewer-md-code-lang")).toBeNull();
    indentedBtn.click();
    expect(writeText).toHaveBeenCalledWith("indented line");
  });

  it("超过 maxChars 时按边界截断并标记 truncated", () => {
    const big = "# 标题\n\n" + "x".repeat(200);
    const result = renderMarkdownToElement(big, 50);
    expect(result.truncated).toBe(true);
    expect(result.renderedChars).toBeLessThanOrEqual(50);
    expect(result.totalChars).toBe(big.length);
    expect(result.root.textContent).toContain("x");
    expect(MARKDOWN_RENDER_MAX_CHARS).toBeGreaterThan(0);
  });
});

describe("Markdown 文本渲染器", () => {
  it("Markdown 默认显示渲染视图，工具栏按钮可切换原文并保留各自视图", () => {
    const doc = parse("# 标题\n\n正文 **加粗**\n", "README.md");
    expect(doc.language).toBe("markdown");
    const { container, renderer } = setup(doc);

    const md = container.querySelector(".openloom-fileviewer-md") as HTMLElement;
    expect(md).not.toBeNull();
    expect(md.querySelector("h1")?.textContent).toBe("标题");
    expect(md.querySelector("strong")?.textContent).toBe("加粗");
    expect(container.querySelector(".openloom-fileviewer-text-scroll")).toBeNull();

    const toggle = container.querySelector(".openloom-fileviewer-text-toggle") as HTMLButtonElement;
    expect(toggle).not.toBeNull();
    expect(toggle.getAttribute("aria-label")).toBe("查看原文");
    expect(toggle.textContent).toContain("原文");
    expect(toggle.querySelector("svg")).not.toBeNull();

    toggle.click();
    const mdScroll = container.querySelector(".openloom-fileviewer-md-scroll") as HTMLElement;
    const rawScroll = container.querySelector(".openloom-fileviewer-text-scroll") as HTMLElement;
    expect(mdScroll.style.display).toBe("none");
    expect(rawScroll.style.display).toBe("");
    expect(rawScroll.getAttribute("role")).toBe("region");
    const rows = container.querySelectorAll(".openloom-fileviewer-text-line");
    expect(rows.length).toBe(doc.lineCount);
    expect(rows[0].querySelector(".tok-heading")?.textContent).toBe("# 标题");
    expect(rows[2].querySelector(".tok-keyword")?.textContent).toContain("**加粗**");
    expect(toggle.getAttribute("aria-label")).toBe("查看渲染");
    expect(toggle.textContent).toContain("渲染");

    toggle.click();
    expect(mdScroll.style.display).toBe("");
    expect(rawScroll.style.display).toBe("none");
    expect(toggle.getAttribute("aria-label")).toBe("查看原文");

    renderer.destroy?.();
    expect(container.querySelector(".openloom-fileviewer-text")).toBeNull();
    expect(() => renderer.destroy?.()).not.toThrow();
  });

  it("非 Markdown 文本不提供渲染切换按钮", () => {
    const doc = parse("plain text", "note.txt");
    const { container, renderer } = setup(doc);
    expect(container.querySelector(".openloom-fileviewer-text-toggle")).toBeNull();
    expect(container.querySelector(".openloom-fileviewer-md")).toBeNull();
    expect(container.querySelectorAll(".openloom-fileviewer-text-line").length).toBe(1);
    renderer.destroy?.();
  });

  it("超大 Markdown 渲染视图截断并提示，切换到原文时隐藏提示", () => {
    const text = "# 标题\n\n" + "x".repeat(MARKDOWN_RENDER_MAX_CHARS + 10);
    const doc = parse(text, "big.md");
    expect(doc.text.length).toBeGreaterThan(MARKDOWN_RENDER_MAX_CHARS);
    const { container, renderer } = setup(doc);

    expect(container.querySelector(".openloom-fileviewer-md")).not.toBeNull();
    const notice = container.querySelector(".openloom-fileviewer-text-banner.is-warn") as HTMLElement;
    expect(notice).not.toBeNull();
    expect(notice.textContent).toContain("渲染视图仅展示前");
    expect(notice.textContent).toContain("切换“原文”");

    const toggle = container.querySelector(".openloom-fileviewer-text-toggle") as HTMLButtonElement;
    toggle.click();
    expect(notice.style.display).toBe("none");
    toggle.click();
    expect(notice.style.display).toBe("");
    renderer.destroy?.();
  });

  it("Markdown 切换原文后大文档仍走虚拟滚动，滚动更新窗口", async () => {
    vi.stubGlobal("requestAnimationFrame", undefined);
    const lines: string[] = [];
    for (let i = 1; i <= 3000; i++) lines.push(`line ${i}`);
    const doc = parse(lines.join("\n") + "\n\n# 末标题", "big.md");
    expect(doc.language).toBe("markdown");
    const { container, renderer } = setup(doc);
    expect(container.querySelector(".openloom-fileviewer-md h1")?.textContent).toBe("末标题");

    const toggle = container.querySelector(".openloom-fileviewer-text-toggle") as HTMLButtonElement;
    toggle.click();
    const scroll = container.querySelector(".openloom-fileviewer-text-scroll") as HTMLElement;
    expect(scroll.style.display).toBe("");
    const initialRows = container.querySelectorAll(".openloom-fileviewer-text-line");
    expect(initialRows.length).toBeGreaterThan(0);
    expect(initialRows.length).toBeLessThan(80);
    expect(initialRows[0].getAttribute("data-line")).toBe("1");

    Object.defineProperty(scroll, "clientHeight", { value: 210, configurable: true });
    scroll.scrollTop = 21 * 1000;
    scroll.dispatchEvent(new Event("scroll"));
    await new Promise(resolve => setTimeout(resolve, 60));
    const rows = container.querySelectorAll(".openloom-fileviewer-text-line");
    expect(rows.length).toBeLessThan(80);
    expect(rows[0].getAttribute("data-line")).toBe("993");
    expect(container.textContent).toContain("line 1000");

    toggle.click();
    expect((container.querySelector(".openloom-fileviewer-md-scroll") as HTMLElement).style.display).toBe("");
    expect(scroll.style.display).toBe("none");
    renderer.destroy?.();
    expect(container.querySelector(".openloom-fileviewer-text")).toBeNull();
  });
});
