// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenderHost } from "@open-loom.com/fileviewer-core";
import { createFontRenderer } from "../render";
import type { FontDoc } from "../model";

const origFontsDesc = Object.getOwnPropertyDescriptor(document, "fonts");

function installFonts(): { added: unknown[]; deleted: unknown[] } {
  const added: unknown[] = [];
  const deleted: unknown[] = [];
  Object.defineProperty(document, "fonts", {
    configurable: true,
    writable: true,
    value: {
      add: (f: unknown) => {
        added.push(f);
      },
      delete: (f: unknown) => {
        deleted.push(f);
        return true;
      }
    }
  });
  return { added, deleted };
}

function restoreFonts(): void {
  if (origFontsDesc) Object.defineProperty(document, "fonts", origFontsDesc);
  else delete (document as unknown as Record<string, unknown>).fonts;
}

function makeHost(container: HTMLElement, warnings: string[] = [], url: string | null = null): RenderHost {
  const controller = new AbortController();
  return {
    container,
    assets: {
      resolve: () => url,
      revokeAll: () => {}
    },
    warn: (code: string) => {
      warnings.push(code);
    },
    signal: controller.signal
  };
}

function makeDoc(overrides: Partial<FontDoc> = {}): FontDoc {
  return {
    format: "ttf",
    family: "TestFont",
    subfamily: "Regular",
    fullName: "TestFont Regular",
    version: "Version 1.0",
    copyright: "Copyright Test",
    designer: "Test Designer",
    license: "Apache-2.0",
    weightClass: 400,
    weightLabel: "Regular",
    unitsPerEm: 1000,
    numGlyphs: 5,
    codepoints: [0x41, 0x42, 0x2d, 0x4e2d],
    codepointCount: 4,
    truncated: false,
    hasCjk: true,
    data: new Uint8Array([0, 1, 0, 0]),
    ...overrides
  };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await new Promise<void>(r => setTimeout(r, 10));
}

describe("font 渲染器", () => {
  let container: HTMLElement;

  beforeEach(() => {
    vi.stubGlobal("FontFace", undefined);
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    restoreFonts();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    container.remove();
  });

  it("挂载根节点、样式表、元数据卡片、预览输入与字符表，destroy 清理", () => {
    const warnings: string[] = [];
    const renderer = createFontRenderer(makeDoc(), makeHost(container, warnings, null));
    renderer.render();

    expect(document.getElementById("openloom-fileviewer-font-style")).toBeTruthy();
    expect(container.querySelector(".openloom-fileviewer-font")).not.toBeNull();
    expect(container.querySelector(".openloom-fileviewer-font-title")?.textContent).toBe("TestFont Regular");
    expect(container.querySelector(".openloom-fileviewer-font-meta")?.textContent).toContain("TestFont");
    expect(container.querySelector(".openloom-fileviewer-font-meta")?.textContent).toContain("Version 1.0");
    expect(container.querySelector(".openloom-fileviewer-font-meta")?.textContent).toContain("Regular 400");
    expect(container.querySelector(".openloom-fileviewer-font-meta")?.textContent).toContain("1000");
    expect(container.querySelector(".openloom-fileviewer-font-meta")?.textContent).toContain("含中文");
    expect(container.querySelector(".openloom-fileviewer-font-meta")?.textContent).toContain("TTF");
    expect(container.querySelector(".openloom-fileviewer-font-meta")?.textContent).toContain("Copyright Test");

    const input = container.querySelector(".openloom-fileviewer-font-input") as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(input.tagName).toBe("INPUT");
    expect(input.value).toBe("永 OpenLoom Font 1234567890");
    const sample = container.querySelector(".openloom-fileviewer-font-sample") as HTMLElement;
    expect(sample.textContent).toBe("永 OpenLoom Font 1234567890");
    expect(sample.style.fontFamily).toContain("OpenLoomPreviewFont");

    const cells = Array.from(container.querySelectorAll(".openloom-fileviewer-font-cell"));
    expect(cells).toHaveLength(4);
    expect(cells.map(c => c.querySelector(".openloom-fileviewer-font-char")?.textContent)).toEqual(["A", "B", "-", "中"]);
    expect(cells.map(c => c.querySelector(".openloom-fileviewer-font-hex")?.textContent)).toEqual([
      "U+0041",
      "U+0042",
      "U+002D",
      "U+4E2D"
    ]);
    const charEl = cells[3].querySelector(".openloom-fileviewer-font-char") as HTMLElement;
    expect(charEl.style.fontFamily).toContain("OpenLoomPreviewFont");

    // 无 FontFace 且无法创建 URL：告警 font.load 并给出降级提示
    expect(warnings.filter(w => w === "font.load").length).toBe(1);
    expect(container.querySelector(".openloom-fileviewer-font-note")?.textContent).not.toBe("");

    // 输入同步预览文本
    input.value = "AbC 中文 123";
    input.dispatchEvent(new Event("input"));
    expect(sample.textContent).toBe("AbC 中文 123");

    renderer.destroy?.();
    expect(container.querySelector(".openloom-fileviewer-font")).toBeNull();
    expect(container.innerHTML).toBe("");
    expect(() => renderer.destroy?.()).not.toThrow();
  });

  it("代码点过滤控制字符并最多显示 256 个字符", () => {
    const cps: number[] = [0x01, 0x7f, 0x41, 0x42];
    for (let i = 0; i < 300; i++) cps.push(0x100 + i);
    const renderer = createFontRenderer(
      makeDoc({ codepoints: cps, codepointCount: cps.length }),
      makeHost(container, [], null)
    );
    renderer.render();
    const cells = container.querySelectorAll(".openloom-fileviewer-font-cell");
    expect(cells).toHaveLength(256);
    expect((cells[0].querySelector(".openloom-fileviewer-font-char") as HTMLElement).textContent).toBe("A");
    renderer.destroy?.();
  });

  it("没有可显示码点时显示占位提示", () => {
    const renderer = createFontRenderer(
      makeDoc({ codepoints: [], codepointCount: 0, hasCjk: false }),
      makeHost(container, [], null)
    );
    renderer.render();
    expect(container.querySelectorAll(".openloom-fileviewer-font-cell")).toHaveLength(0);
    const empty = container.querySelector(".openloom-fileviewer-font-empty");
    expect(empty).not.toBeNull();
    expect(empty!.textContent).not.toBe("");
    renderer.destroy?.();
  });

  it("FontFace 加载成功时注册字体并在 destroy 时移除", async () => {
    class MockFontFace {
      family: string;
      source: string;
      constructor(family: string, source: string) {
        this.family = family;
        this.source = source;
      }
      load(): Promise<MockFontFace> {
        return Promise.resolve(this);
      }
    }
    vi.stubGlobal("FontFace", MockFontFace as unknown as typeof FontFace);
    const fonts = installFonts();
    const warnings: string[] = [];
    const renderer = createFontRenderer(
      makeDoc(),
      makeHost(container, warnings, "blob:mock-font-url")
    );
    renderer.render();
    await flush();

    expect(fonts.added).toHaveLength(1);
    const face = fonts.added[0] as MockFontFace;
    expect(face.family).toBe("OpenLoomPreviewFont");
    expect(face.source).toContain("blob:mock-font-url");
    expect(warnings).not.toContain("font.load");
    expect(container.querySelector(".openloom-fileviewer-font-note")?.textContent).toBe("");

    renderer.destroy?.();
    expect(fonts.deleted).toHaveLength(1);
    expect(fonts.deleted[0]).toBe(face);
  });

  it("FontFace 加载失败时告警 font.load 并降级为系统字体提示", async () => {
    class FailingFontFace {
      load(): Promise<never> {
        return Promise.reject(new Error("bad font"));
      }
    }
    vi.stubGlobal("FontFace", FailingFontFace as unknown as typeof FontFace);
    const fonts = installFonts();
    const warnings: string[] = [];
    const renderer = createFontRenderer(
      makeDoc(),
      makeHost(container, warnings, "blob:mock-bad-font")
    );
    renderer.render();
    await flush();

    expect(warnings).toContain("font.load");
    expect(fonts.added).toHaveLength(0);
    expect(container.querySelector(".openloom-fileviewer-font-note")?.textContent).not.toBe("");
    // 预览与字符表仍正常渲染（使用系统字体）
    expect(container.querySelectorAll(".openloom-fileviewer-font-cell")).toHaveLength(4);
    renderer.destroy?.();
  });

  it("样式注入幂等，重复创建渲染器只保留一个 style 节点", () => {
    const r1 = createFontRenderer(makeDoc(), makeHost(container, [], null));
    r1.render();
    const r2 = createFontRenderer(makeDoc(), makeHost(container, [], null));
    r2.render();
    expect(document.querySelectorAll("#openloom-fileviewer-font-style")).toHaveLength(1);
    r1.destroy?.();
    r2.destroy?.();
  });
});
