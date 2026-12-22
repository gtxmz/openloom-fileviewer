// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import type { RenderHost } from "@open-loom.com/fileviewer-core";
import type { BinaryDoc } from "../model";
import { createBinaryRenderer } from "../render";

function makeHost(opts: { aborted?: boolean } = {}): RenderHost & { container: HTMLElement; controller: AbortController } {
  const container = document.createElement("div");
  const controller = new AbortController();
  if (opts.aborted) controller.abort();
  return {
    container,
    controller,
    assets: { resolve: () => null, revokeAll: () => {} },
    warn: () => {},
    signal: controller.signal
  };
}

function peDoc(overrides: Partial<BinaryDoc> = {}): BinaryDoc {
  return {
    format: "exe",
    kind: "pe",
    title: "demo.exe",
    entries: [
      { label: "类型", value: "EXE（可执行文件）" },
      { label: "架构", value: "x64（AMD64）" },
      { label: "节数", value: "3" }
    ],
    ...overrides
  };
}

afterEach(() => {
  const style = document.getElementById("openloom-fileviewer-binary-style");
  if (style && style.parentNode) style.parentNode.removeChild(style);
});

describe("binary 插件渲染", () => {
  it("挂载浅色卡片并显示 kind、标题与全部条目", () => {
    const host = makeHost();
    const renderer = createBinaryRenderer(peDoc(), host);
    renderer.render();

    const root = host.container.querySelector(".openloom-fileviewer-binary");
    expect(root).not.toBeNull();
    const style = document.getElementById("openloom-fileviewer-binary-style");
    expect(style).not.toBeNull();
    expect(style?.textContent).toContain(".openloom-fileviewer-binary-card");

    expect(host.container.querySelector(".openloom-fileviewer-binary-kind")?.textContent).toBe("PE");
    expect(host.container.querySelector(".openloom-fileviewer-binary-title")?.textContent).toBe("demo.exe");

    const rows = host.container.querySelectorAll(".openloom-fileviewer-binary-table tbody tr");
    expect(rows.length).toBe(3);
    expect(rows[0].querySelector(".openloom-fileviewer-binary-label")?.textContent).toBe("类型");
    expect(rows[0].querySelector(".openloom-fileviewer-binary-value")?.textContent).toBe("EXE（可执行文件）");
    expect(rows[1].querySelector(".openloom-fileviewer-binary-label")?.textContent).toBe("架构");
    expect(rows[1].querySelector(".openloom-fileviewer-binary-value")?.textContent).toBe("x64（AMD64）");
    expect(rows[2].querySelector(".openloom-fileviewer-binary-value")?.textContent).toBe("3");
    // 不需要按钮
    expect(host.container.querySelector("button")).toBeNull();

    renderer.destroy?.();
  });

  it("外部文本只走 textContent，不解析为 HTML", () => {
    const host = makeHost();
    const doc = peDoc({
      entries: [
        { label: "<b>标签</b>", value: "<img src=x onerror=alert(1)>" },
        { label: "导入 DLL", value: "a.dll, b.dll" }
      ]
    });
    const renderer = createBinaryRenderer(doc, host);
    renderer.render();

    const rows = host.container.querySelectorAll(".openloom-fileviewer-binary-table tbody tr");
    expect(rows.length).toBe(2);
    expect(rows[0].querySelector(".openloom-fileviewer-binary-label")?.textContent).toBe("<b>标签</b>");
    expect(rows[0].querySelector(".openloom-fileviewer-binary-value")?.textContent).toBe("<img src=x onerror=alert(1)>");
    expect(host.container.querySelector("img")).toBeNull();
    expect(host.container.querySelector("b")).toBeNull();
    renderer.destroy?.();
  });

  it("entries 为空时显示占位行", () => {
    const host = makeHost();
    const renderer = createBinaryRenderer(peDoc({ entries: [] }), host);
    renderer.render();
    const empty = host.container.querySelector(".openloom-fileviewer-binary-empty");
    expect(empty).not.toBeNull();
    expect(empty?.textContent).toBe("无可用信息");
    expect(empty?.getAttribute("colspan")).toBe("2");
    renderer.destroy?.();
  });

  it("unknown 与 Mach-O 的 kind 徽章映射；title 为空时回退徽章", () => {
    const host1 = makeHost();
    const r1 = createBinaryRenderer(
      peDoc({ kind: "unknown", format: "exe", title: "EXE 文件（未识别文件头）", entries: [] }),
      host1
    );
    r1.render();
    expect(host1.container.querySelector(".openloom-fileviewer-binary-kind")?.textContent).toBe("UNKNOWN");
    expect(host1.container.querySelector(".openloom-fileviewer-binary-title")?.textContent).toBe(
      "EXE 文件（未识别文件头）"
    );
    r1.destroy?.();

    const host2 = makeHost();
    const r2 = createBinaryRenderer(peDoc({ kind: "macho", format: "macho", title: "", entries: [] }), host2);
    r2.render();
    expect(host2.container.querySelector(".openloom-fileviewer-binary-kind")?.textContent).toBe("Mach-O");
    expect(host2.container.querySelector(".openloom-fileviewer-binary-title")?.textContent).toBe("Mach-O");
    r2.destroy?.();
  });

  it("destroy 清理挂载内容且幂等", () => {
    const host = makeHost();
    const renderer = createBinaryRenderer(peDoc(), host);
    renderer.render();
    expect(host.container.querySelector(".openloom-fileviewer-binary-card")).not.toBeNull();

    renderer.destroy?.();
    expect(host.container.querySelector(".openloom-fileviewer-binary")).toBeNull();

    // 幂等：再次销毁不抛错
    expect(() => renderer.destroy?.()).not.toThrow();
    expect(host.container.querySelector(".openloom-fileviewer-binary")).toBeNull();

    // 销毁后重渲染不会重新挂载内容
    renderer.render();
    expect(host.container.querySelector(".openloom-fileviewer-binary-card")).toBeNull();
  });

  it("host.signal 已 abort 时不渲染内容，destroy 仍安全", () => {
    const host = makeHost({ aborted: true });
    const renderer = createBinaryRenderer(peDoc(), host);
    renderer.render();
    expect(host.container.querySelector(".openloom-fileviewer-binary-card")).toBeNull();
    expect(() => renderer.destroy?.()).not.toThrow();
  });

  it("host.signal abort 后 destroy 仍完成清理", () => {
    const host = makeHost();
    const renderer = createBinaryRenderer(peDoc(), host);
    renderer.render();
    host.controller.abort();
    renderer.destroy?.();
    expect(host.container.querySelector(".openloom-fileviewer-binary")).toBeNull();
  });

  it("样式注入幂等：多次创建渲染器只注入一份样式", () => {
    const first = makeHost();
    const second = makeHost();
    const r1 = createBinaryRenderer(peDoc(), first);
    const r2 = createBinaryRenderer(peDoc({ format: "wasm", kind: "wasm", title: "WebAssembly 模块" }), second);
    r1.render();
    r2.render();
    expect(document.querySelectorAll("#openloom-fileviewer-binary-style").length).toBe(1);
    r1.destroy?.();
    r2.destroy?.();
  });
});
