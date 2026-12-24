// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createAbortController,
  createTextRenderer,
  parseText,
  resolveLimits,
  type Limits,
  type ParseContext,
  type RenderHost,
  type TextDoc
} from "../index";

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

describe("文本渲染器", () => {
  it("渲染工具栏、行号与源码高亮 token", () => {
    const doc = parse("const x = 42;\n// note\n", "main.ts");
    const { container, renderer } = setup(doc);
    const root = container.querySelector(".openloom-fileviewer-text");
    expect(root).not.toBeNull();
    const bar = container.querySelector(".openloom-fileviewer-text-bar");
    expect(bar?.textContent).toContain("TypeScript");
    expect(bar?.textContent).toContain("UTF-8");
    expect(bar?.textContent).toContain("2 行");
    const rows = container.querySelectorAll(".openloom-fileviewer-text-line");
    expect(rows.length).toBe(2);
    expect(rows[0].querySelector(".openloom-fileviewer-text-line-no")?.textContent).toBe("1");
    expect(rows[0].querySelector(".tok-keyword")?.textContent).toBe("const");
    expect(rows[0].querySelector(".tok-number")?.textContent).toBe("42");
    expect(rows[1].querySelector(".tok-comment")?.textContent).toBe("// note");
    expect(document.querySelectorAll("#openloom-fileviewer-text-style").length).toBe(1);
    renderer.render();
    expect(container.querySelectorAll(".openloom-fileviewer-text").length).toBe(1);
    renderer.destroy?.();
  });

  it("Vue 单文件按 template / script / style 块分别高亮", () => {
    const raw = [
      "<template>",
      '  <div class="box">{{ msg }}</div>',
      "</template>",
      '<script setup lang="ts">',
      "const count = ref(1); // note",
      "</script>",
      "<style scoped>",
      ".box { color: #fff; }",
      "</style>"
    ].join("\n");
    const doc = parse(raw, "App.vue");
    expect(doc.language).toBe("vue");
    expect(doc.lineModes).toBeInstanceOf(Uint8Array);
    const { container, renderer } = setup(doc);
    expect(container.querySelector(".openloom-fileviewer-text-bar")?.textContent).toContain("Vue");
    const rows = container.querySelectorAll(".openloom-fileviewer-text-line");
    expect(rows.length).toBe(9);
    expect(rows[1].querySelector(".tok-tag")?.textContent).toBe("div");
    expect(rows[1].querySelector(".tok-attr")?.textContent).toBe("class");
    expect(rows[4].querySelector(".tok-keyword")?.textContent).toBe("const");
    expect(rows[4].querySelector(".tok-number")?.textContent).toBe("1");
    expect(rows[4].querySelector(".tok-comment")?.textContent).toBe("// note");
    expect(rows[7].querySelector(".tok-key")?.textContent).toBe("color");
    renderer.destroy?.();
  });

  it("TSX 文件按 JSX 标签、属性与跨行状态高亮", () => {
    const raw = [
      "export function App() {",
      "  return (",
      '    <Button variant="primary" disabled={loading} onClick={() => submit()}>',
      "      Submit",
      "    </Button>",
      "  );",
      "}"
    ].join("\n");
    const doc = parse(raw, "App.tsx");
    expect(doc.language).toBe("tsx");
    expect(doc.lineModes).toBeInstanceOf(Uint8Array);
    const { container, renderer } = setup(doc);
    expect(container.querySelector(".openloom-fileviewer-text-bar")?.textContent).toContain("TSX");
    const rows = container.querySelectorAll(".openloom-fileviewer-text-line");
    expect(rows.length).toBe(7);
    expect(rows[0].querySelector(".tok-keyword")?.textContent).toBe("export");
    expect(rows[2].querySelector(".tok-tag")?.textContent).toBe("Button");
    expect(rows[2].querySelector(".tok-attr")?.textContent).toBe("variant");
    expect(rows[2].querySelector(".tok-string")?.textContent).toBe('"primary"');
    expect(rows[4].querySelector(".tok-tag")?.textContent).toBe("Button");
    renderer.destroy?.();
  });

  it("文本写入 DOM 只走 textContent，不解析 HTML/脚本", () => {
    const raw = '<div class="a">x</div><script>alert(1)</script>';
    const doc = parse(raw, "index.html");
    const { container, renderer } = setup(doc);
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector(".openloom-fileviewer-text-code")?.textContent).toBe(raw);
    expect(container.querySelector(".tok-tag")?.textContent).toBe("div");
    renderer.destroy?.();
  });

  it("日志 WARN / ERROR 行与续行继承不同样式，级别词高亮", () => {
    const raw = [
      "INFO  2026-12-17 00:07:00.334 #1 [main]: start",
      "line two",
      "WARN  2026-12-17 00:07:01.000 #1 [main]: caution",
      "stack frame warn",
      "ERROR 2026-12-17 00:07:02.000 #1 [main]: fail",
      "    at foo (x.ts:1)"
    ].join("\n");
    const doc = parse(raw, "openloom.log");
    const { container, renderer } = setup(doc);
    const rows = container.querySelectorAll(".openloom-fileviewer-text-line");
    expect(rows.length).toBe(6);
    expect(rows[0].classList.contains("is-level-warn")).toBe(false);
    expect(rows[0].classList.contains("is-level-error")).toBe(false);
    expect(rows[2].classList.contains("is-level-warn")).toBe(true);
    expect(rows[3].classList.contains("is-level-warn")).toBe(true);
    expect(rows[4].classList.contains("is-level-error")).toBe(true);
    expect(rows[5].classList.contains("is-level-error")).toBe(true);
    expect(rows[2].querySelector(".tok-level-warn")?.textContent).toBe("WARN");
    expect(rows[4].querySelector(".tok-level-error")?.textContent).toBe("ERROR");
    expect(rows[0].querySelector(".tok-level-info")?.textContent).toBe("INFO");
    expect(rows[2].querySelector(".tok-meta")?.textContent).toBe("2026-12-17 00:07:01.000");
    expect(container.querySelector(".openloom-fileviewer-text-bar")?.textContent).toContain("日志");
    renderer.destroy?.();
  });

  it("JSON 美化后展示并标注已美化；非法 JSON 显示降级横幅", () => {
    const good = parse('{"a":1}', "data.json");
    const goodRender = setup(good);
    expect(goodRender.container.querySelector(".openloom-fileviewer-text-bar")?.textContent).toContain("已美化");
    const rows = goodRender.container.querySelectorAll(".openloom-fileviewer-text-line");
    expect(rows.length).toBe(3);
    expect(rows[1].querySelector(".tok-key")?.textContent).toBe('"a"');
    expect(rows[1].querySelector(".tok-number")?.textContent).toBe("1");
    goodRender.renderer.destroy?.();

    const bad = parse('{"a": }', "bad.json");
    const badRender = setup(bad);
    const banner = badRender.container.querySelector(".openloom-fileviewer-text-banner.is-warn");
    expect(banner?.textContent).toContain("JSON 解析失败");
    expect(badRender.container.querySelector(".openloom-fileviewer-text-bar")?.textContent).not.toContain("已美化");
    expect(badRender.container.querySelector(".openloom-fileviewer-text-code")?.textContent).toBe('{"a": }');
    badRender.renderer.destroy?.();
  });

  it("截断文本显示告警横幅与截断标记", () => {
    const doc = parse("abcdefghij", "note.txt", { maxTextBytes: 4 });
    const { container, renderer } = setup(doc);
    const bar = container.querySelector(".openloom-fileviewer-text-bar");
    expect(bar?.textContent).toContain("已截断");
    expect(bar?.textContent).toContain("4 B / 10 B");
    const banner = container.querySelector(".openloom-fileviewer-text-banner.is-warn");
    expect(banner?.textContent).toContain("文本过大，已截断展示");
    expect(container.querySelector(".openloom-fileviewer-text-code")?.textContent).toBe("abcd");
    renderer.destroy?.();
  });

  it("空文件显示空状态", () => {
    const doc = parse("", "empty.txt");
    const { container, renderer } = setup(doc);
    expect(container.querySelector(".openloom-fileviewer-text-empty")?.textContent).toBe("空文件");
    expect(container.querySelector(".openloom-fileviewer-text-line")).toBeNull();
    expect(container.querySelector(".openloom-fileviewer-text-bar")?.textContent).toContain("0 行");
    renderer.destroy?.();
  });

  it("超长行截断渲染并提示总字符数", () => {
    const longLine = "a".repeat(2500);
    const doc = parse(longLine, "long.txt");
    const { container, renderer } = setup(doc);
    const code = container.querySelector(".openloom-fileviewer-text-code");
    const marker = container.querySelector(".openloom-fileviewer-text-truncated");
    expect(marker?.textContent).toContain("共 2500 字符");
    expect(code?.textContent).toContain("a".repeat(2000));
    expect((code?.textContent ?? "").indexOf("a".repeat(2001))).toBe(-1);
    renderer.destroy?.();
  });

  it("大文本启用虚拟滚动：仅渲染可视区附近行，滚动后更新窗口", async () => {
    vi.stubGlobal("requestAnimationFrame", undefined);
    const lines: string[] = [];
    for (let i = 1; i <= 5000; i++) lines.push(`line ${i}`);
    const doc = parse(lines.join("\n"), "big.txt");
    const { container, renderer } = setup(doc);
    const scroll = container.querySelector(".openloom-fileviewer-text-scroll") as HTMLElement;
    const sizer = container.querySelector(".openloom-fileviewer-text-sizer") as HTMLElement;
    expect(scroll.getAttribute("tabindex")).toBe("0");
    expect(sizer.style.height).toBe(`${5000 * 21}px`);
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
    expect(rows[rows.length - 1].getAttribute("data-line")).toBe("1019");
    const win = container.querySelector(".openloom-fileviewer-text-window") as HTMLElement;
    expect(win.style.transform).toBe("translateY(20832px)");
    expect(container.textContent).toContain("line 1000");

    renderer.resize?.(300, 210);
    renderer.destroy?.();
    expect(container.querySelector(".openloom-fileviewer-text")).toBeNull();
    expect(() => renderer.destroy?.()).not.toThrow();
  });
});
