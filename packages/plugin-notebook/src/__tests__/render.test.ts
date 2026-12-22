// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { RenderHost } from "@open-loom.com/fileviewer-core";
import type { NotebookCell, NotebookDoc } from "../model";
import { createNotebookRenderer } from "../render";

interface HostBundle {
  host: RenderHost;
  container: HTMLElement;
  warnings: string[];
  resolved: Array<{ mime?: string; size: number }>;
  abort: () => void;
}

function makeHost(resolveUrl: string | null = "blob:test/notebook-asset"): HostBundle {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const controller = new AbortController();
  const warnings: string[] = [];
  const resolved: Array<{ mime?: string; size: number }> = [];
  const host: RenderHost = {
    container,
    assets: {
      resolve: (data: Uint8Array, mime?: string) => {
        resolved.push({ mime, size: data.length });
        return resolveUrl;
      },
      revokeAll: () => {}
    },
    warn: (code: string) => {
      warnings.push(code);
    },
    signal: controller.signal
  };
  return { host, container, warnings, resolved, abort: () => controller.abort() };
}

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function codeCell(overrides: Partial<NotebookCell> = {}): NotebookCell {
  return {
    cellType: "code",
    source: 'import os\nprint("你好")',
    executionCount: 1,
    outputs: [],
    ...overrides
  };
}

function baseDoc(cells: NotebookCell[], overrides: Partial<NotebookDoc> = {}): NotebookDoc {
  return {
    format: "ipynb",
    nbformat: 4,
    language: "python",
    kernelName: "python3",
    cellCount: cells.length,
    cells,
    ...overrides
  };
}

describe("notebook 插件渲染", () => {
  it("挂载根节点，工具栏显示内核语言与单元格数量，markdown 标题与代码高亮正确", async () => {
    const { host, container } = makeHost();
    const doc = baseDoc([
      { cellType: "markdown", source: "# 标题\n\n正文段落", outputs: [] },
      codeCell()
    ]);
    const renderer = createNotebookRenderer(doc, host);
    await renderer.render();

    expect(container.querySelector(".openloom-fileviewer-notebook")).not.toBeNull();
    const toolbarText = container.querySelector(".openloom-fileviewer-notebook-toolbar")?.textContent ?? "";
    expect(container.querySelector(".openloom-fileviewer-notebook-badge")?.textContent).toBe("python");
    expect(toolbarText).toContain("python3");
    expect(toolbarText).toContain("2 个单元格");
    expect(toolbarText).toContain("nbformat 4");
    expect(document.getElementById("openloom-fileviewer-notebook-style")).not.toBeNull();

    const cells = container.querySelectorAll(".openloom-fileviewer-notebook-cell");
    expect(cells).toHaveLength(2);

    // markdown cell：复用 core 的 renderMarkdownToElement
    const md = cells[0];
    expect(md.classList.contains("is-markdown")).toBe(true);
    const h1 = md.querySelector(".openloom-fileviewer-md h1");
    expect(h1?.textContent).toBe("标题");
    expect(md.textContent).toContain("正文段落");

    // code cell：左侧提示符 + 右侧逐行高亮 pre
    const code = cells[1];
    expect(code.classList.contains("is-code")).toBe(true);
    expect(code.querySelector(".openloom-fileviewer-notebook-prompt")?.textContent).toBe("In [1]:");
    const source = code.querySelector("pre.openloom-fileviewer-notebook-source");
    expect(source).not.toBeNull();
    expect(source?.textContent).toContain('print("你好")');
    expect(source?.querySelectorAll(".openloom-fileviewer-notebook-code-line")).toHaveLength(2);
    expect(source?.querySelectorAll(".openloom-fileviewer-notebook-tok-keyword").length).toBeGreaterThan(0);
    // 注入的样式包含 token 颜色规则
    const styleText = document.getElementById("openloom-fileviewer-notebook-style")?.textContent ?? "";
    expect(styleText).toContain(".openloom-fileviewer-notebook-tok-keyword");
    expect(styleText).toContain("@media (max-width: 640px)");
    expect(styleText).toContain("@media (pointer: coarse)");
  });

  it("代码输出：stream 文本、stderr 配色、error 红色区块、图片通过 assets.resolve 渲染", async () => {
    const { host, container, resolved, warnings } = makeHost();
    const doc = baseDoc([
      codeCell({
        outputs: [
          { kind: "stream", name: "stdout", text: "你好\n" },
          { kind: "stream", name: "stderr", text: "警告信息" },
          { kind: "error", name: "ValueError", text: "Traceback (most recent call last):\nValueError: bad" },
          { kind: "image", mime: "image/png", data: PNG_BYTES }
        ]
      })
    ]);
    const renderer = createNotebookRenderer(doc, host);
    await renderer.render();

    const outputs = container.querySelectorAll(".openloom-fileviewer-notebook-output");
    expect(outputs).toHaveLength(4);
    expect(outputs[0].classList.contains("is-stdout")).toBe(true);
    expect(outputs[0].querySelector("pre")?.textContent).toBe("你好\n");
    expect(outputs[1].classList.contains("is-stderr")).toBe(true);
    expect(outputs[1].querySelector("pre")?.textContent).toBe("警告信息");
    expect(outputs[2].classList.contains("is-error")).toBe(true);
    expect(outputs[2].querySelector("pre")?.textContent).toContain("ValueError: bad");

    const img = outputs[3].querySelector("img.openloom-fileviewer-notebook-output-image") as HTMLImageElement | null;
    expect(img).not.toBeNull();
    expect(img?.getAttribute("src")).toBe("blob:test/notebook-asset");
    expect(img?.getAttribute("alt")).toBe("输出图片");
    expect(resolved).toEqual([{ mime: "image/png", size: 8 }]);
    expect(warnings).toEqual([]);
  });

  it("图片 resolve 失败时告警 notebook.asset 并显示占位", async () => {
    const { host, container, warnings } = makeHost(null);
    const doc = baseDoc([codeCell({ outputs: [{ kind: "image", mime: "image/png", data: PNG_BYTES }] })]);
    const renderer = createNotebookRenderer(doc, host);
    await renderer.render();
    expect(warnings).toContain("notebook.asset");
    expect(container.querySelector("img.openloom-fileviewer-notebook-output-image")).toBeNull();
    expect(container.querySelector(".openloom-fileviewer-notebook-output-placeholder")).not.toBeNull();
  });

  it("raw cell、无执行计数代码、空笔记本与空单元格均正确占位", async () => {
    const { host, container } = makeHost();
    const doc = baseDoc([
      { cellType: "raw", source: "原始 <内容>", outputs: [] },
      { cellType: "code", source: "", outputs: [] },
      { cellType: "markdown", source: "", outputs: [] }
    ]);
    const renderer = createNotebookRenderer(doc, host);
    await renderer.render();
    const rawPre = container.querySelector("pre.openloom-fileviewer-notebook-raw");
    expect(rawPre?.textContent).toBe("原始 <内容>");
    // 未设置 executionCount 时显示空提示符
    expect(container.querySelector(".openloom-fileviewer-notebook-prompt")?.textContent).toBe("In [ ]:");
    expect(container.querySelectorAll(".openloom-fileviewer-notebook-placeholder")).toHaveLength(1);
    expect(container.querySelector(".openloom-fileviewer-notebook-placeholder")?.textContent).toContain("空 Markdown");

    const emptyBundle = makeHost();
    const emptyRenderer = createNotebookRenderer(baseDoc([], { language: undefined, kernelName: undefined }), emptyBundle.host);
    await emptyRenderer.render();
    expect(emptyBundle.container.querySelector(".openloom-fileviewer-notebook-empty")?.textContent).toContain("空笔记本");
    expect(emptyBundle.container.querySelector(".openloom-fileviewer-notebook-badge")?.textContent).toBe("未知语言");
  });

  it("destroy 清理挂载内容且幂等，宿主 abort 同样清理", async () => {
    const { host, container } = makeHost();
    const renderer = createNotebookRenderer(baseDoc([codeCell()]), host);
    await renderer.render();
    expect(container.querySelector(".openloom-fileviewer-notebook")).not.toBeNull();
    renderer.destroy?.();
    expect(container.querySelector(".openloom-fileviewer-notebook")).toBeNull();
    expect(() => renderer.destroy?.()).not.toThrow();
    // 销毁后再次 render 不应挂载内容
    await renderer.render();
    expect(container.querySelector(".openloom-fileviewer-notebook")).toBeNull();

    const second = makeHost();
    const renderer2 = createNotebookRenderer(baseDoc([codeCell()]), second.host);
    await renderer2.render();
    expect(second.container.querySelector(".openloom-fileviewer-notebook")).not.toBeNull();
    second.abort();
    expect(second.container.querySelector(".openloom-fileviewer-notebook")).toBeNull();
    renderer2.destroy?.();
  });
});
