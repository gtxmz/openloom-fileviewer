import { describe, expect, it, vi } from "vitest";
import { buildZip } from "../../../../test-utils/zip-builder";
import { buildCfb } from "../../../../test-utils/cfb-writer";
import { CfbReader, isCfb } from "../io/cfb";
import { readSource } from "../io/source";
import { ZipArchive } from "../io/zip";
import { sniffContainer } from "../sniff";
import { OpenLoomFileViewerError } from "../errors";

const enc = new TextEncoder();

describe("ZipArchive", () => {
  it("列出条目并按需解压文本与二进制", () => {
    const bin = new Uint8Array(5000).map((_, i) => i % 251);
    const zipBytes = buildZip({ "a.txt": "hello 世界", "dir/b.bin": bin, "empty.txt": "" });
    const zip = new ZipArchive(zipBytes);
    expect(zip.has("a.txt")).toBe(true);
    expect(zip.has("missing")).toBe(false);
    expect(zip.names().sort()).toEqual(["a.txt", "dir/b.bin", "empty.txt"]);
    expect(zip.text("a.txt")).toBe("hello 世界");
    expect(zip.read("dir/b.bin")).toEqual(bin);
    expect(zip.read("empty.txt").length).toBe(0);
    expect(zip.entry("a.txt")?.size).toBe(enc.encode("hello 世界").length);
  });

  it("条目名反斜杠按 ZIP 规范归一化为正斜杠", () => {
    const zipBytes = buildZip({ "word\\document.xml": "<w:document/>", "a\\b\\c.txt": "x" });
    const zip = new ZipArchive(zipBytes);
    expect(zip.names().sort()).toEqual(["a/b/c.txt", "word/document.xml"]);
    expect(zip.has("word/document.xml")).toBe(true);
    expect(zip.has("word\\document.xml")).toBe(true);
    expect(zip.text("word/document.xml")).toBe("<w:document/>");
    expect(zip.read("a/b/c.txt")).toEqual(enc.encode("x"));
  });

  it("缺少条目与非 ZIP 数据抛 CORRUPT", () => {
    const zip = new ZipArchive(buildZip({ "a.txt": "x" }));
    expect(() => zip.read("nope.txt")).toThrowError(/缺少条目/);
    expect(() => new ZipArchive(new Uint8Array([1, 2, 3, 4, 5]))).toThrowError(OpenLoomFileViewerError);
  });

  it("条目数超过限额抛 LIMIT_EXCEEDED", () => {
    const zipBytes = buildZip({ "a.txt": "a", "b.txt": "b", "c.txt": "c" });
    try {
      new ZipArchive(zipBytes, { maxZipEntries: 2 });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(OpenLoomFileViewerError);
      expect((err as OpenLoomFileViewerError).code).toBe("LIMIT_EXCEEDED");
    }
  });

  it("累计解压大小超过限额抛 LIMIT_EXCEEDED", () => {
    const zipBytes = buildZip({ "a.txt": "a".repeat(2000), "b.txt": "b".repeat(2000) });
    const zip = new ZipArchive(zipBytes, { maxZipTotalBytes: 3000 });
    expect(zip.text("a.txt").length).toBe(2000);
    try {
      zip.text("b.txt");
      expect.unreachable();
    } catch (err) {
      expect((err as OpenLoomFileViewerError).code).toBe("LIMIT_EXCEEDED");
    }
  });

  it("单个条目超过大小限额时仍能列出目录，读取该条目抛 LIMIT_EXCEEDED", () => {
    const zipBytes = buildZip({ "big.txt": "x".repeat(100), "small.txt": "y" });
    const zip = new ZipArchive(zipBytes, { maxZipEntryBytes: 10 });
    expect(zip.names()).toEqual(["big.txt", "small.txt"]);
    expect(zip.entry("big.txt")?.size).toBe(100);
    expect(zip.text("small.txt")).toBe("y");
    try {
      zip.read("big.txt");
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(OpenLoomFileViewerError);
      expect((err as OpenLoomFileViewerError).code).toBe("LIMIT_EXCEEDED");
    }
  });
});

describe("CfbReader", () => {
  const miniData = enc.encode("mini stream 内容".repeat(5)); // < 4096 走 mini stream
  const bigData = new Uint8Array(4096 + 123).map((_, i) => (i * 7) % 256); // >= 4096 走常规扇区
  const cfbBytes = buildCfb([
    { name: "MiniStreamOne", data: miniData },
    { name: "WordDocument", data: bigData }
  ]);

  it("识别魔数并解析目录与流", () => {
    expect(isCfb(cfbBytes)).toBe(true);
    expect(isCfb(new Uint8Array(8))).toBe(false);
    const cfb = new CfbReader(cfbBytes);
    expect(cfb.streamNames()).toContain("WordDocument");
    expect(cfb.streamNames()).toContain("MiniStreamOne");
    expect(cfb.has("worddocument")).toBe(true); // 大小写不敏感
    expect(cfb.bytes("WordDocument")).toEqual(bigData);
    expect(cfb.bytes("MiniStreamOne")).toEqual(miniData);
  });

  it("缺流与损坏数据抛 CORRUPT", () => {
    const cfb = new CfbReader(cfbBytes);
    expect(() => cfb.bytes("NotThere")).toThrowError(/缺少流/);
    expect(() => new CfbReader(new Uint8Array(1024))).toThrowError(OpenLoomFileViewerError);
    const broken = cfbBytes.slice(0, 600);
    expect(() => new CfbReader(broken).bytes("WordDocument")).toThrowError(OpenLoomFileViewerError);
  });

  it("文件尾扇区未按整扇区补零时按有效字节读取", () => {
    const totalSectors = (cfbBytes.length - 512) / 512;
    const tailValid = bigData.length - (Math.ceil(bigData.length / 512) - 1) * 512;
    const trimmed = cfbBytes.slice(0, 512 + (totalSectors - 1) * 512 + tailValid);
    expect(trimmed.length % 512).not.toBe(0);
    expect(new CfbReader(trimmed).bytes("WordDocument")).toEqual(bigData);
    expect(() => new CfbReader(trimmed.slice(0, trimmed.length - 1)).bytes("WordDocument")).toThrowError(
      /扇区越界/
    );
  });

  it("流大小超限抛 LIMIT_EXCEEDED", () => {
    const cfb = new CfbReader(cfbBytes, { maxCfbStreamBytes: 1024 });
    try {
      cfb.bytes("WordDocument");
      expect.unreachable();
    } catch (err) {
      expect((err as OpenLoomFileViewerError).code).toBe("LIMIT_EXCEEDED");
    }
  });
});

describe("sniffContainer", () => {
  it("识别 ZIP 容器", () => {
    const info = sniffContainer(buildZip({ "a.txt": "x" }));
    expect(info.container).toBe("zip");
    expect(info.encrypted).toBe(false);
    expect(info.entries).toEqual(["a.txt"]);
  });

  it("识别 OLE2 容器与加密 OOXML", () => {
    const normal = sniffContainer(buildCfb([{ name: "Workbook", data: new Uint8Array(100) }]));
    expect(normal.container).toBe("ole2");
    expect(normal.encrypted).toBe(false);
    const encrypted = sniffContainer(
      buildCfb([
        { name: "EncryptionInfo", data: new Uint8Array(64) },
        { name: "EncryptedPackage", data: new Uint8Array(200) }
      ])
    );
    expect(encrypted.container).toBe("ole2");
    expect(encrypted.encrypted).toBe(true);
  });

  it("未知容器返回 unknown", () => {
    const info = sniffContainer(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
    expect(info.container).toBe("unknown");
    expect(info.entries).toEqual([]);
  });
});

describe("readSource", () => {
  it("支持 ArrayBuffer、带偏移的 Uint8Array、Blob", async () => {
    const src = enc.encode("hello-openloom-fileviewer");
    const ab = src.buffer.slice(0) as ArrayBuffer;
    expect(new TextDecoder().decode((await readSource(ab)).buf)).toBe("hello-openloom-fileviewer");

    const padded = new Uint8Array(src.length + 4);
    padded.set(src, 2);
    const view = padded.subarray(2, 2 + src.length);
    const res = await readSource(view, { name: "x.docx" });
    expect(res.buf.byteLength).toBe(src.length);
    expect(res.name).toBe("x.docx");

    if (typeof Blob !== "undefined") {
      const blob = new Blob([ab]);
      expect((await readSource(blob)).buf.byteLength).toBe(src.length);
    }
  });

  it("超过大小上限抛 LIMIT_EXCEEDED，已取消抛 ABORTED", async () => {
    try {
      await readSource(new ArrayBuffer(100), { maxBytes: 10 });
      expect.unreachable();
    } catch (err) {
      expect((err as OpenLoomFileViewerError).code).toBe("LIMIT_EXCEEDED");
    }
    const ctrl = new AbortController();
    ctrl.abort();
    try {
      await readSource(new ArrayBuffer(10), { signal: ctrl.signal });
      expect.unreachable();
    } catch (err) {
      expect((err as OpenLoomFileViewerError).code).toBe("ABORTED");
    }
  });

  it("URL 响应 Content-Length 超过上限时在读取响应体前抛 LIMIT_EXCEEDED", async () => {
    let bodyRead = false;
    const mockRes = {
      ok: true,
      status: 200,
      headers: new Headers({ "content-length": "100" }),
      body: { cancel: () => undefined },
      arrayBuffer: async () => {
        bodyRead = true;
        return new ArrayBuffer(100);
      }
    } as unknown as Response;
    vi.stubGlobal("fetch", async () => mockRes);
    try {
      await readSource("https://example.com/big.rar", { maxBytes: 10 });
      expect.unreachable();
    } catch (err) {
      expect((err as OpenLoomFileViewerError).code).toBe("LIMIT_EXCEEDED");
    }
    expect(bodyRead).toBe(false);
    vi.unstubAllGlobals();
  });

  it("URL 字符串默认 GET，并通过 request 透传 method / headers / credentials / body", async () => {
    const calls: Array<{ input: unknown; init: RequestInit }> = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ input, init: init ?? {} });
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    });
    try {
      const plain = await readSource("https://example.com/files/report.pdf?token=1");
      expect(plain.name).toBe("report.pdf");
      expect(calls[0].input).toBe("https://example.com/files/report.pdf?token=1");
      expect(calls[0].init.method).toBeUndefined();

      const res = await readSource("https://example.com/api/download?id=1", {
        request: {
          method: "POST",
          headers: { Authorization: "Bearer t" },
          credentials: "include",
          body: "payload"
        }
      });
      expect(new Uint8Array(res.buf)).toEqual(new Uint8Array([1, 2, 3]));
      expect(res.name).toBe("download");
      expect(calls[1].init).toMatchObject({
        method: "POST",
        headers: { Authorization: "Bearer t" },
        credentials: "include",
        body: "payload"
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("opts.signal 与 opts.request.signal 合并用于取消", async () => {
    vi.stubGlobal(
      "fetch",
      async (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        })
    );
    try {
      const ctrl = new AbortController();
      const pending = readSource("https://example.com/slow.pdf", {
        signal: ctrl.signal,
        request: { method: "POST", body: "x" }
      });
      ctrl.abort();
      await expect(pending).rejects.toMatchObject({ code: "ABORTED" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("支持标准 Request 对象，并从 Request.url 推断文件名（name 优先）", async () => {
    const calls: Array<{ input: unknown; init: RequestInit }> = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ input, init: init ?? {} });
      return new Response("OK", { status: 200 });
    });
    try {
      const req = new Request("https://example.com/api/attachment/report.pdf?token=1", {
        method: "POST",
        headers: { "X-Token": "abc" },
        credentials: "include",
        body: "payload"
      });
      const res = await readSource(req);
      expect(calls[0].input).toBe(req);
      expect(res.name).toBe("report.pdf");
      expect(new TextDecoder().decode(res.buf)).toBe("OK");

      const named = await readSource(new Request("https://example.com/api/attachment"), { name: "x.docx" });
      expect(named.name).toBe("x.docx");
      expect(calls).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("HTTP 非 2xx 抛 PARSE_FAILED 且消息包含状态码", async () => {
    vi.stubGlobal("fetch", async () => new Response("denied", { status: 403 }));
    try {
      await expect(readSource("https://example.com/a.pdf")).rejects.toMatchObject({
        code: "PARSE_FAILED",
        message: "读取文件失败：HTTP 403"
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
