// @vitest-environment jsdom
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { gzipSync, strToU8 } from "fflate";
import {
  OpenLoomFileViewerError,
  resolveLimits,
  type EmbeddedPreviewHandle,
  type EmbeddedPreviewOptions,
  type Limits,
  type ParseContext,
  type RenderHost
} from "@open-loom.com/fileviewer-core";
import { buildZip } from "../../../../test-utils/zip-builder";
import type { ArchiveDoc } from "../model";
import { parseArchive } from "../parse";
import { classifyArchiveFileIcon, createArchiveRenderer } from "../render";
import type { RarExtractor } from "../rar";

const rarState = vi.hoisted(() => ({
  files: [] as { name: string; isDir?: boolean; size?: number; packSize?: number; encrypted?: boolean }[],
  extractData: {} as Record<string, Uint8Array>,
  extractCalls: [] as string[][]
}));

vi.mock("node-unrar-js", () => ({
  createExtractorFromData: async () =>
    ({
      getFileList() {
        const headers = rarState.files.map(f => ({
          name: f.name,
          flags: { directory: !!f.isDir, encrypted: !!f.encrypted, solid: false },
          packSize: f.packSize ?? 0,
          unpSize: f.size ?? 0
        }));
        return { arcHeader: { flags: {} }, fileHeaders: headers.values() };
      },
      extract(opts?: { files?: string[] }) {
        const names = opts?.files ?? [];
        rarState.extractCalls.push(names);
        const files = rarState.files.filter(f => names.includes(f.name));
        function* gen() {
          for (const f of files) {
            yield {
              fileHeader: { name: f.name, flags: { directory: !!f.isDir, encrypted: !!f.encrypted } },
              extraction: rarState.extractData[f.name]
            };
          }
        }
        return { files: gen() };
      }
    }) as unknown as RarExtractor
}));

function toBuf(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function makeCtx(): ParseContext {
  return {
    limits: resolveLimits(),
    warn: () => {},
    progress: () => {},
    isAborted: () => false,
    throwIfAborted: () => {}
  };
}

type PreviewImpl = (opts: EmbeddedPreviewOptions) => EmbeddedPreviewHandle;

interface HostBundle {
  host: RenderHost;
  container: HTMLElement;
  calls: EmbeddedPreviewOptions[];
  handles: EmbeddedPreviewHandle[];
}

function makeHost(
  opts: { source?: Uint8Array; name?: string; preview?: PreviewImpl; limits?: Partial<Limits> } = {}
): HostBundle {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const calls: EmbeddedPreviewOptions[] = [];
  const handles: EmbeddedPreviewHandle[] = [];
  const previewImpl: PreviewImpl =
    opts.preview ??
    (o => {
      const el = document.createElement("div");
      el.className = "fake-embedded";
      o.container.appendChild(el);
      const handle: EmbeddedPreviewHandle = {
        result: Promise.resolve(),
        destroy: vi.fn(() => {
          el.remove();
        })
      };
      handles.push(handle);
      return handle;
    });
  const host: RenderHost = {
    container,
    assets: { resolve: () => null, revokeAll: () => {} },
    warn: () => {},
    signal: new AbortController().signal,
    source: opts.source,
    name: opts.name,
    limits: resolveLimits(opts.limits),
    embedded: {
      preview: o => {
        calls.push(o);
        return previewImpl(o);
      }
    }
  };
  return { host, container, calls, handles };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

async function waitFor(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error("等待条件超时");
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

function sevenZFixture(name: string): Uint8Array {
  const candidates = [
    resolve(process.cwd(), "packages/plugin-archive/src/__tests__/fixtures/7z", name),
    resolve(process.cwd(), "src/__tests__/fixtures/7z", name)
  ];
  const found = candidates.find(p => existsSync(p));
  if (!found) throw new Error(`未找到 7z 夹具：${name}`);
  return new Uint8Array(readFileSync(found));
}

function findNode(container: HTMLElement, text: string): HTMLButtonElement {
  const all = Array.from(container.querySelectorAll<HTMLButtonElement>(".openloom-fileviewer-archive-node"));
  const found = all.find(b => (b.textContent ?? "").includes(text));
  if (!found) throw new Error(`未找到树节点：${text}`);
  return found;
}

function messageText(container: HTMLElement): string {
  return container.querySelector(".openloom-fileviewer-archive-message")?.textContent ?? "";
}

function messageHidden(container: HTMLElement): boolean {
  return container.querySelector<HTMLElement>(".openloom-fileviewer-archive-message")?.hidden === true;
}

const te = new TextEncoder();

function tarBytes(files: { name: string; data: string }[]): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const f of files) {
    const data = te.encode(f.data);
    const block = new Uint8Array(512);
    block.set(te.encode(f.name).subarray(0, 100), 0);
    const writeOctal = (off: number, len: number, value: number): void => {
      const s = value.toString(8).padStart(len - 1, "0");
      for (let i = 0; i < s.length; i++) block[off + i] = s.charCodeAt(i);
      block[off + len - 1] = 0;
    };
    writeOctal(100, 8, 0o644);
    writeOctal(108, 8, 0);
    writeOctal(116, 8, 0);
    writeOctal(124, 12, data.length);
    writeOctal(136, 12, 0);
    block[156] = 0x30;
    block.set(te.encode("ustar\0"), 257);
    block.set(te.encode("00"), 263);
    for (let i = 148; i < 156; i++) block[i] = 0x20;
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += block[i];
    const oct = sum.toString(8).padStart(6, "0");
    for (let i = 0; i < 6; i++) block[148 + i] = oct.charCodeAt(i);
    block[154] = 0;
    block[155] = 0x20;
    parts.push(block);
    const padded = new Uint8Array(Math.ceil(data.length / 512) * 512);
    padded.set(data, 0);
    parts.push(padded);
  }
  parts.push(new Uint8Array(1024));
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("createArchiveRenderer", () => {
  it("渲染概要、目录树与初始提示，点击文件后在右侧宿主内预览", async () => {
    const zip = buildZip({ "docs/readme.txt": "hello", "root.txt": "hi" });
    const doc = await parseArchive(toBuf(zip), makeCtx());
    const { host, container, calls } = makeHost({ source: zip, name: "test.zip" });
    const renderer = createArchiveRenderer(doc, host);
    renderer.render();

    expect(container.querySelector(".openloom-fileviewer-archive")?.parentElement).toBe(container);
    expect(container.querySelector(".openloom-fileviewer-archive-format")?.textContent).toBe("ZIP");
    const summary = container.querySelector(".openloom-fileviewer-archive-summary")?.textContent ?? "";
    expect(summary).toContain("2 个文件");
    expect(summary).toContain("1 个文件夹");
    expect(messageHidden(container)).toBe(false);
    expect(messageText(container)).toContain("点击左侧文件进行预览");
    // 小压缩包默认全展开
    expect(findNode(container, "readme.txt")).toBeTruthy();
    expect(findNode(container, "root.txt")).toBeTruthy();

    const btn = findNode(container, "readme.txt");
    btn.click();
    await flush();

    expect(calls.length).toBe(1);
    expect(calls[0].name).toBe("readme.txt");
    expect(new TextDecoder().decode(calls[0].data)).toBe("hello");
    expect(calls[0].container.querySelector(".fake-embedded")).toBeTruthy();
    expect(messageHidden(container)).toBe(true);
    expect(btn.classList.contains("is-active")).toBe(true);
    expect(container.querySelector(".openloom-fileviewer-archive-title")?.textContent).toBe("readme.txt");
    renderer.destroy?.();
  });

  it("目录节点可展开/折叠，条目较多时二级目录初始折叠", async () => {
    const doc: ArchiveDoc = {
      format: "zip",
      fileCount: 400,
      dirCount: 2,
      totalSize: 1,
      entries: [
        {
          name: "top",
          path: "top",
          isDir: true,
          size: 0,
          children: [
            {
              name: "sub",
              path: "top/sub",
              isDir: true,
              size: 0,
              children: [{ name: "f.txt", path: "top/sub/f.txt", raw: "top/sub/f.txt", isDir: false, size: 1 }]
            }
          ]
        }
      ]
    };
    const { host, container } = makeHost({ source: new Uint8Array(0), name: "big.zip" });
    const renderer = createArchiveRenderer(doc, host);
    renderer.render();

    const top = findNode(container, "top");
    const sub = findNode(container, "sub");
    expect(top.getAttribute("aria-expanded")).toBe("true");
    expect(sub.getAttribute("aria-expanded")).toBe("false");
    // 折叠的二级目录不构建子节点 DOM
    expect(() => findNode(container, "f.txt")).toThrow();
    const subChildren = sub.nextElementSibling as HTMLElement;
    expect(subChildren.hidden).toBe(true);

    sub.click();
    expect(sub.getAttribute("aria-expanded")).toBe("true");
    expect(subChildren.hidden).toBe(false);
    expect(findNode(container, "f.txt")).toBeTruthy();

    sub.click();
    expect(sub.getAttribute("aria-expanded")).toBe("false");
    expect(subChildren.hidden).toBe(true);

    top.click();
    expect(top.getAttribute("aria-expanded")).toBe("false");
    const topChildren = top.nextElementSibling as HTMLElement;
    expect(topChildren.hidden).toBe(true);
    // 再展开保留子树构建状态
    top.click();
    expect(topChildren.hidden).toBe(false);
    expect(findNode(container, "sub")).toBeTruthy();
    renderer.destroy?.();
  });

  it("内嵌预览报告不支持格式时显示“不支持预览”并销毁子句柄", async () => {
    const zip = buildZip({ "node.bin": "x" });
    const doc = await parseArchive(toBuf(zip), makeCtx());
    const destroy = vi.fn();
    const { host, container } = makeHost({
      source: zip,
      name: "a.zip",
      preview: () => ({
        result: Promise.reject(new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "暂不支持该格式")),
        destroy
      })
    });
    const renderer = createArchiveRenderer(doc, host);
    renderer.render();

    findNode(container, "node.bin").click();
    await flush();

    expect(messageHidden(container)).toBe(false);
    expect(messageText(container)).toContain("不支持预览");
    expect(messageText(container)).toContain("暂不支持在压缩包内预览");
    expect(destroy).toHaveBeenCalledTimes(1);
    renderer.destroy?.();
  });

  it("加密条目直接提示不支持预览且不请求解压", async () => {
    const doc: ArchiveDoc = {
      format: "zip",
      fileCount: 1,
      dirCount: 0,
      totalSize: 10,
      entries: [{ name: "secret.txt", path: "secret.txt", raw: "secret.txt", isDir: false, size: 10, encrypted: true }]
    };
    const { host, container, calls } = makeHost({ source: new Uint8Array(0), name: "enc.zip" });
    const renderer = createArchiveRenderer(doc, host);
    renderer.render();
    const btn = findNode(container, "secret.txt");
    expect(btn.textContent).toContain("加密");
    btn.click();
    await flush();
    expect(calls.length).toBe(0);
    expect(messageText(container)).toContain("不支持预览");
    expect(messageText(container)).toContain("加密");
    renderer.destroy?.();
  });

  it("7z 归档渲染目录树，无 Worker 环境自动回退主线程抽取并预览", async () => {
    const sevenZ = sevenZFixture("basic-lzma2.7z");
    const doc = await parseArchive(toBuf(sevenZ), makeCtx());
    expect(doc.format).toBe("7z");
    const { host, container, calls } = makeHost({ source: sevenZ, name: "basic.7z" });
    const renderer = createArchiveRenderer(doc, host);
    renderer.render();

    expect(container.querySelector(".openloom-fileviewer-archive-format")?.textContent).toBe("7Z");
    expect(messageText(container)).toContain("点击左侧文件进行预览");
    findNode(container, "readme.txt").click();
    await waitFor(() => calls.length === 1);

    expect(calls[0].name).toBe("readme.txt");
    expect(new TextDecoder().decode(calls[0].data)).toBe("7z 基础样例：中文文件名与内容\n");
    renderer.destroy?.();
  });

  it("7z 加密条目点击提示不支持预览且不请求解压", async () => {
    const sevenZ = sevenZFixture("encrypted-entries.7z");
    const doc = await parseArchive(toBuf(sevenZ), makeCtx());
    const { host, container, calls } = makeHost({ source: sevenZ, name: "enc.7z" });
    const renderer = createArchiveRenderer(doc, host);
    renderer.render();

    const btn = findNode(container, "一.txt");
    expect(btn.textContent).toContain("加密");
    btn.click();
    await flush();
    expect(calls.length).toBe(0);
    expect(messageText(container)).toContain("不支持预览");
    expect(messageText(container)).toContain("加密");
    renderer.destroy?.();
  });

  it("7z 未知编码器条目点击提示不支持预览并展示编码器名", async () => {
    const sevenZ = sevenZFixture("unsupported-bzip2.7z");
    const doc = await parseArchive(toBuf(sevenZ), makeCtx());
    const { host, container, calls } = makeHost({ source: sevenZ, name: "bz.7z" });
    const renderer = createArchiveRenderer(doc, host);
    renderer.render();

    findNode(container, "bz.txt").click();
    await waitFor(() => messageText(container).includes("BZip2"));
    expect(calls.length).toBe(0);
    expect(messageText(container)).toContain("不支持预览");
    expect(messageText(container)).toContain("暂不支持的编码器");
    renderer.destroy?.();
  });

  it("解压/预览超出限额时显示预览失败", async () => {
    const doc: ArchiveDoc = {
      format: "zip",
      fileCount: 1,
      dirCount: 0,
      totalSize: 1,
      entries: [{ name: "a.txt", path: "a.txt", raw: "a.txt", isDir: false, size: 1 }]
    };
    const { host, container } = makeHost({
      // 非法 ZIP 内容导致抽取失败
      source: Uint8Array.from([1, 2, 3, 4]),
      name: "bad.zip"
    });
    const renderer = createArchiveRenderer(doc, host);
    renderer.render();
    findNode(container, "a.txt").click();
    await flush();
    const text = container.textContent ?? "";
    expect(text).toContain("预览失败");
    renderer.destroy?.();
  });

  it("GZ 无原始文件名时用宿主文件名去掉后缀作为显示名", async () => {
    const gz = gzipSync(strToU8("hello gz"));
    const doc: ArchiveDoc = {
      format: "gz",
      fileCount: 1,
      dirCount: 0,
      totalSize: 8,
      entries: [{ name: "", path: "", isDir: false, size: 8 }]
    };
    const { host, container, calls } = makeHost({ source: gz, name: "report.pdf.gz" });
    const renderer = createArchiveRenderer(doc, host);
    renderer.render();
    const btn = findNode(container, "report.pdf");
    btn.click();
    await flush();
    expect(calls.length).toBe(1);
    expect(calls[0].name).toBe("report.pdf");
    expect(new TextDecoder().decode(calls[0].data)).toBe("hello gz");
    renderer.destroy?.();
  });

  it("TGZ 解压后可按条目抽取并预览", async () => {
    const tar = tarBytes([{ name: "dir/a.txt", data: "tgz content" }]);
    const gz = gzipSync(tar);
    const doc = await parseArchive(toBuf(gz), makeCtx());
    expect(doc.format).toBe("tgz");
    const { host, container, calls } = makeHost({ source: gz, name: "pack.tgz" });
    const renderer = createArchiveRenderer(doc, host);
    renderer.render();
    findNode(container, "a.txt").click();
    await flush();
    expect(calls.length).toBe(1);
    expect(calls[0].name).toBe("a.txt");
    expect(new TextDecoder().decode(calls[0].data)).toBe("tgz content");
    renderer.destroy?.();
  });

  it("切换文件时销毁上一个子预览，destroy 时清理当前子预览与根节点", async () => {
    const zip = buildZip({ "a.txt": "aaa", "b.txt": "bbb" });
    const doc = await parseArchive(toBuf(zip), makeCtx());
    const { host, container, handles } = makeHost({ source: zip, name: "t.zip" });
    const renderer = createArchiveRenderer(doc, host);
    renderer.render();

    findNode(container, "a.txt").click();
    await flush();
    expect(handles.length).toBe(1);
    expect(handles[0].destroy).not.toHaveBeenCalled();

    findNode(container, "b.txt").click();
    await flush();
    expect(handles.length).toBe(2);
    expect(handles[0].destroy).toHaveBeenCalledTimes(1);
    expect(handles[1].destroy).not.toHaveBeenCalled();

    renderer.destroy?.();
    expect(handles[1].destroy).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".openloom-fileviewer-archive")).toBeNull();
    // destroy 幂等
    expect(() => renderer.destroy?.()).not.toThrow();
  });

  it("无宿主内嵌预览服务时提示不支持预览", async () => {
    const doc: ArchiveDoc = {
      format: "zip",
      fileCount: 1,
      dirCount: 0,
      totalSize: 1,
      entries: [{ name: "a.txt", path: "a.txt", raw: "a.txt", isDir: false, size: 1 }]
    };
    const zip = buildZip({ "a.txt": "x" });
    const { host, container } = makeHost({ source: zip, name: "a.zip" });
    (host as { embedded?: unknown }).embedded = undefined;
    const renderer = createArchiveRenderer(doc, host);
    renderer.render();
    findNode(container, "a.txt").click();
    await flush();
    expect(messageText(container)).toContain("不支持预览");
    renderer.destroy?.();
  });

  it("ZIP 单条目超过预览上限时仍列出目录并预览其他文件，点击超限条目直接提示而不解压", async () => {
    const zip = buildZip({ "big.bin": "0123456789", "small.txt": "ok" });
    const doc = await parseArchive(toBuf(zip), makeCtx());
    const { host, container, calls } = makeHost({
      source: zip,
      name: "mix.zip",
      limits: { maxZipEntryBytes: 4 }
    });
    const renderer = createArchiveRenderer(doc, host);
    renderer.render();
    expect(findNode(container, "big.bin")).toBeTruthy();

    findNode(container, "big.bin").click();
    await flush();
    expect(messageHidden(container)).toBe(false);
    expect(messageText(container)).toContain("预览失败");
    expect(messageText(container)).toContain("超过单文件预览上限");
    expect(calls.length).toBe(0);

    findNode(container, "small.txt").click();
    await flush();
    expect(calls.length).toBe(1);
    expect(new TextDecoder().decode(calls[0].data)).toBe("ok");
    renderer.destroy?.();
  });

  it("ZIP 抽取阶段按实际大小拦截超过上限的条目", async () => {
    const zip = buildZip({ "big.bin": "0123456789" });
    const doc: ArchiveDoc = {
      format: "zip",
      fileCount: 1,
      dirCount: 0,
      totalSize: 1,
      entries: [{ name: "big.bin", path: "big.bin", raw: "big.bin", isDir: false, size: 1 }]
    };
    const { host, container, calls } = makeHost({
      source: zip,
      name: "big.zip",
      limits: { maxZipEntryBytes: 4 }
    });
    const renderer = createArchiveRenderer(doc, host);
    renderer.render();
    findNode(container, "big.bin").click();
    await flush();
    expect(calls.length).toBe(0);
    expect(messageText(container)).toContain("预览失败");
    expect(messageText(container)).toContain("大小超过上限");
    renderer.destroy?.();
  });

  it("TAR 单条目超限不阻断解析，抽取阶段按实际大小拦截", async () => {
    const tar = tarBytes([{ name: "big.txt", data: "0123456789" }]);
    const parsed = await parseArchive(toBuf(tar), makeCtx());
    expect(parsed.entries[0].size).toBe(10);
    const doc: ArchiveDoc = {
      format: "tar",
      fileCount: 1,
      dirCount: 0,
      totalSize: 1,
      entries: [{ name: "big.txt", path: "big.txt", raw: "big.txt", isDir: false, size: 1 }]
    };
    const { host, container, calls } = makeHost({
      source: tar,
      name: "big.tar",
      limits: { maxZipEntryBytes: 4 }
    });
    const renderer = createArchiveRenderer(doc, host);
    renderer.render();
    findNode(container, "big.txt").click();
    await flush();
    expect(calls.length).toBe(0);
    expect(messageText(container)).toContain("预览失败");
    expect(messageText(container)).toContain("大小超过上限");
    renderer.destroy?.();
  });

  it("RAR 含超大条目时仍可列出并预览其他条目，点击超限条目提示且不触发解压", async () => {
    rarState.files = [
      { name: "更新广告/二代发卡机广告发布.docx", size: 200 },
      { name: "small.txt", size: 2 }
    ];
    rarState.extractData = { "small.txt": new TextEncoder().encode("ok") };
    rarState.extractCalls.length = 0;
    const rarSrc = new Uint8Array([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]);
    const doc = await parseArchive(toBuf(rarSrc), makeCtx());
    expect(doc.fileCount).toBe(2);
    const { host, container, calls } = makeHost({
      source: rarSrc,
      name: "ads.rar",
      limits: { maxZipEntryBytes: 100 }
    });
    const renderer = createArchiveRenderer(doc, host);
    renderer.render();

    findNode(container, "二代发卡机广告发布.docx").click();
    await flush();
    expect(messageText(container)).toContain("预览失败");
    expect(messageText(container)).toContain("超过单文件预览上限");
    expect(rarState.extractCalls.length).toBe(0);

    findNode(container, "small.txt").click();
    await flush();
    expect(calls.length).toBe(1);
    expect(calls[0].name).toBe("small.txt");
    expect(new TextDecoder().decode(calls[0].data)).toBe("ok");
    expect(rarState.extractCalls.length).toBe(1);
    renderer.destroy?.();
  });

  it("左侧文件树完整显示长文件名，宽度不足时由横向滚动容纳", async () => {
    const longName = "更新广告_" + "超长文件名_".repeat(16) + "二代发卡机广告发布.docx";
    const zip = buildZip({ [longName]: "x" });
    const doc = await parseArchive(toBuf(zip), makeCtx());
    const { host, container } = makeHost({ source: zip, name: "long.zip" });
    const renderer = createArchiveRenderer(doc, host);
    renderer.render();

    const btn = findNode(container, "二代发卡机广告发布.docx");
    expect(btn.querySelector(".openloom-fileviewer-archive-name")?.textContent).toBe(longName);

    const css = document.getElementById("openloom-fileviewer-archive-style")?.textContent ?? "";
    expect(css).toContain(".openloom-fileviewer-archive-tree { flex:1 1 auto; min-height:0; overflow:auto;");
    const nodeRule = css.match(/\.openloom-fileviewer-archive-node \{[^}]*\}/)?.[0] ?? "";
    expect(nodeRule).toContain("width:max-content; min-width:100%");
    expect(nodeRule).not.toContain("ellipsis");
    expect(nodeRule).not.toContain("overflow:hidden");
    const nameRule = css.match(/\.openloom-fileviewer-archive-name \{[^}]*\}/)?.[0] ?? "";
    expect(nameRule).toContain("flex:0 0 auto");
    expect(nameRule).not.toContain("ellipsis");
    renderer.destroy?.();
  });

  it("按文件类别为目录树节点分配图标：同类扩展共用图标，不同类别图标不同", () => {
    expect(classifyArchiveFileIcon("pack.zip")).toBe("archive");
    expect(classifyArchiveFileIcon("pack.rar")).toBe("archive");
    expect(classifyArchiveFileIcon("pack.tar.gz")).toBe("archive");
    expect(classifyArchiveFileIcon("readme.txt")).toBe("text");
    expect(classifyArchiveFileIcon("notes.md")).toBe("text");
    expect(classifyArchiveFileIcon("app.ts")).toBe("text");
    expect(classifyArchiveFileIcon("ui/index.html")).toBe("text");
    expect(classifyArchiveFileIcon("Makefile")).toBe("text");
    expect(classifyArchiveFileIcon("dir/.env")).toBe("text");
    expect(classifyArchiveFileIcon("data.csv")).toBe("excel");
    expect(classifyArchiveFileIcon("report.docx")).toBe("word");
    expect(classifyArchiveFileIcon("sheet.xlsx")).toBe("excel");
    expect(classifyArchiveFileIcon("deck.pptx")).toBe("ppt");
    expect(classifyArchiveFileIcon("doc.pdf")).toBe("pdf");
    expect(classifyArchiveFileIcon("photo.PNG")).toBe("image");
    expect(classifyArchiveFileIcon("clip.mp3")).toBe("audio");
    expect(classifyArchiveFileIcon("movie.mp4")).toBe("video");
    expect(classifyArchiveFileIcon("unknown.bin")).toBe("file");
    expect(classifyArchiveFileIcon("noext")).toBe("file");

    const doc: ArchiveDoc = {
      format: "zip",
      fileCount: 7,
      dirCount: 1,
      totalSize: 7,
      entries: [
        {
          name: "sub",
          path: "sub",
          isDir: true,
          size: 0,
          children: [
            { name: "a.txt", path: "sub/a.txt", raw: "sub/a.txt", isDir: false, size: 1 },
            { name: "b.txt", path: "sub/b.txt", raw: "sub/b.txt", isDir: false, size: 1 },
            { name: "c.zip", path: "sub/c.zip", raw: "sub/c.zip", isDir: false, size: 1 },
            { name: "d.rar", path: "sub/d.rar", raw: "sub/d.rar", isDir: false, size: 1 }
          ]
        },
        { name: "e.pdf", path: "e.pdf", raw: "e.pdf", isDir: false, size: 1 },
        { name: "f.png", path: "f.png", raw: "f.png", isDir: false, size: 1 },
        { name: "g.bin", path: "g.bin", raw: "g.bin", isDir: false, size: 1 }
      ]
    };
    const { host, container } = makeHost({ source: new Uint8Array(0), name: "icons.zip" });
    const renderer = createArchiveRenderer(doc, host);
    renderer.render();

    const iconOf = (text: string): SVGSVGElement => {
      const icon = findNode(container, text).querySelector<SVGSVGElement>("svg.openloom-fileviewer-archive-icon");
      if (!icon) throw new Error(`未找到图标：${text}`);
      return icon;
    };

    expect(iconOf("sub").classList.contains("is-file")).toBe(false);
    expect(iconOf("a.txt").getAttribute("class")).toBe("openloom-fileviewer-archive-icon is-text");
    expect(iconOf("b.txt").getAttribute("class")).toBe(iconOf("a.txt").getAttribute("class"));
    expect(iconOf("c.zip").getAttribute("class")).toBe("openloom-fileviewer-archive-icon is-archive");
    expect(iconOf("d.rar").getAttribute("class")).toBe(iconOf("c.zip").getAttribute("class"));
    expect(iconOf("e.pdf").getAttribute("class")).toBe("openloom-fileviewer-archive-icon is-pdf");
    expect(iconOf("f.png").getAttribute("class")).toBe("openloom-fileviewer-archive-icon is-image");
    expect(iconOf("g.bin").getAttribute("class")).toBe("openloom-fileviewer-archive-icon is-file");
    const pathsOf = (svg: SVGSVGElement): string =>
      Array.from(svg.querySelectorAll("path"))
        .map(p => p.getAttribute("d") ?? "")
        .join("|");
    // 同类共用同一套路径，不同类别路径不同
    expect(pathsOf(iconOf("a.txt"))).toBe(pathsOf(iconOf("b.txt")));
    expect(pathsOf(iconOf("c.zip"))).toBe(pathsOf(iconOf("d.rar")));
    expect(pathsOf(iconOf("a.txt"))).not.toBe(pathsOf(iconOf("c.zip")));
    expect(pathsOf(iconOf("a.txt"))).not.toBe(pathsOf(iconOf("g.bin")));
    renderer.destroy?.();
  });

  it("拖拽分隔条或键盘调整左侧文件树宽度，遵守最小/最大限制并在销毁时清理监听", async () => {
    const zip = buildZip({ "a.txt": "x" });
    const doc = await parseArchive(toBuf(zip), makeCtx());
    const { host, container } = makeHost({ source: zip, name: "a.zip" });
    const renderer = createArchiveRenderer(doc, host);
    renderer.render();

    const root = container.querySelector<HTMLElement>(".openloom-fileviewer-archive")!;
    const resizer = container.querySelector<HTMLElement>(".openloom-fileviewer-archive-resizer")!;
    expect(resizer.getAttribute("role")).toBe("separator");
    expect(resizer.getAttribute("aria-orientation")).toBe("vertical");
    expect(resizer.tabIndex).toBe(0);
    expect(container.querySelector(".openloom-fileviewer-archive-resizer")?.previousElementSibling?.className).toBe(
      "openloom-fileviewer-archive-side"
    );

    Object.defineProperty(root, "clientWidth", { configurable: true, value: 1000 });
    resizer.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 300 }));
    document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 360 }));
    expect(root.style.getPropertyValue("--archive-side-width")).toBe("340px");
    expect(root.classList.contains("is-resizing")).toBe(true);

    // 拖到极小 → 最小 160px
    document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: -600 }));
    expect(root.style.getPropertyValue("--archive-side-width")).toBe("160px");

    // 拖到极大 → 最大为容器宽度 70%（1000 * 0.7 = 700px）
    document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 5000 }));
    expect(root.style.getPropertyValue("--archive-side-width")).toBe("700px");

    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    expect(root.classList.contains("is-resizing")).toBe(false);
    document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 100 }));
    expect(root.style.getPropertyValue("--archive-side-width")).toBe("700px");

    // 键盘微调
    resizer.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowLeft" }));
    expect(root.style.getPropertyValue("--archive-side-width")).toBe("684px");
    resizer.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Home" }));
    expect(root.style.getPropertyValue("--archive-side-width")).toBe("160px");
    resizer.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "End" }));
    expect(root.style.getPropertyValue("--archive-side-width")).toBe("700px");

    // 拖动中销毁应清理文档级监听
    resizer.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 300 }));
    expect(root.classList.contains("is-resizing")).toBe(true);
    renderer.destroy?.();
    expect(root.classList.contains("is-resizing")).toBe(false);
    document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 600 }));
    expect(root.style.getPropertyValue("--archive-side-width")).toBe("700px");
  });
});
