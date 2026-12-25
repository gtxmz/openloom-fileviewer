import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { OpenLoomFileViewerError, resolveLimits, type Limits } from "@open-loom.com/fileviewer-core";
import {
  createExtractHandler,
  type ArchiveCancelMessage,
  type ArchiveErrorMessage,
  type ArchiveExtractedMessage,
  type ArchiveExtractMessage,
  type ArchiveHostToWorkerMessage,
  type ArchiveInitMessage,
  type ArchiveWorkerToHostMessage
} from "../extract-protocol";
import { createExtractClient } from "../extract-client";
import type { RarExtractor } from "../rar";

const rarState = vi.hoisted(() => ({
  arcFlags: {} as Record<string, boolean>,
  files: [] as { name: string; isDir?: boolean; size?: number; packSize?: number; encrypted?: boolean }[],
  extractData: {} as Record<string, Uint8Array>,
  extractThrow: "" as string,
  createThrow: "" as string
}));

vi.mock("node-unrar-js", () => ({
  createExtractorFromData: async () => {
    if (rarState.createThrow) throw new Error(rarState.createThrow);
    return {
      getFileList() {
        const headers = rarState.files.map(f => ({
          name: f.name,
          flags: { directory: !!f.isDir, encrypted: !!f.encrypted, solid: false },
          packSize: f.packSize ?? 0,
          unpSize: f.size ?? 0
        }));
        return { arcHeader: { flags: rarState.arcFlags }, fileHeaders: headers.values() };
      },
      extract(opts?: { files?: string[] }) {
        if (rarState.extractThrow) throw new Error(rarState.extractThrow);
        const names = opts?.files ?? rarState.files.map(f => f.name);
        function* gen() {
          for (const n of names) {
            const f = rarState.files.find(x => x.name === n);
            if (!f) continue;
            yield {
              fileHeader: { name: n, flags: { directory: !!f.isDir, encrypted: !!f.encrypted } },
              extraction: rarState.extractData[n]
            };
          }
        }
        return { files: gen() };
      }
    } as unknown as RarExtractor;
  }
}));

const te = new TextEncoder();

function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/7z/${name}`, import.meta.url))));
}

function toBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function limits(overrides: Partial<Limits> = {}): Limits {
  return resolveLimits(overrides);
}

function expectBytes(actual: Uint8Array, expected: Uint8Array): void {
  expect(actual.byteLength).toBe(expected.byteLength);
  expect(Buffer.from(actual).equals(Buffer.from(expected))).toBe(true);
}

function rarBytes(): Uint8Array {
  const out = new Uint8Array(16);
  out.set([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00], 0);
  return out;
}

function resetRarState(): void {
  rarState.arcFlags = {};
  rarState.files = [];
  rarState.extractData = {};
  rarState.extractThrow = "";
  rarState.createThrow = "";
}

async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error("等待条件超时");
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

async function expectReject(promise: Promise<unknown>, code: string, pattern?: RegExp): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(OpenLoomFileViewerError);
  const error = caught as OpenLoomFileViewerError;
  expect(error.code).toBe(code);
  if (pattern) expect(error.message).toMatch(pattern);
}

interface Captured {
  message: ArchiveWorkerToHostMessage;
  transfer?: Transferable[];
}

describe("createExtractHandler", () => {
  it("hello 返回 archive-ready；未 init 抽取报 PARSE_FAILED；init 后抽取 7z 条目并转移结果", async () => {
    const captured: Captured[] = [];
    const handler = createExtractHandler((message, transfer) => captured.push({ message, transfer }));

    handler.handle({ kind: "archive-hello", jobId: 7 });
    expect(captured[0]).toEqual({ message: { kind: "archive-ready", jobId: 7 }, transfer: undefined });

    handler.handle({ kind: "archive-extract", jobId: 8, rawName: "basic/readme.txt" });
    await waitFor(() => captured.length >= 2);
    expect(captured[1].message).toMatchObject({ kind: "archive-error", jobId: 8, code: "PARSE_FAILED" });

    handler.handle({
      kind: "archive-init",
      jobId: 9,
      format: "7z",
      limits: limits(),
      source: toBuffer(fixture("basic-lzma2.7z"))
    });
    handler.handle({ kind: "archive-extract", jobId: 10, rawName: "basic/readme.txt" });
    await waitFor(() => captured.length >= 3);
    const last = captured[2];
    expect(last.message.kind).toBe("archive-extracted");
    const extracted = last.message as ArchiveExtractedMessage;
    expect(extracted.jobId).toBe(10);
    expectBytes(new Uint8Array(extracted.data), te.encode("7z 基础样例：中文文件名与内容\n"));
    expect(last.transfer).toEqual([extracted.data]);
  });

  it("7z 加密条目、未知编码器与未知格式返回对应错误码", async () => {
    const captured: Captured[] = [];
    const handler = createExtractHandler(message => captured.push({ message }));

    handler.handle({
      kind: "archive-init",
      jobId: 1,
      format: "7z",
      limits: limits(),
      source: toBuffer(fixture("encrypted-entries.7z"))
    });
    handler.handle({ kind: "archive-extract", jobId: 2, rawName: "src2/一.txt" });
    await waitFor(() => captured.length >= 1);
    expect(captured[0].message).toMatchObject({ kind: "archive-error", jobId: 2, code: "ENCRYPTED" });

    handler.handle({
      kind: "archive-init",
      jobId: 3,
      format: "7z",
      limits: limits(),
      source: toBuffer(fixture("unsupported-bzip2.7z"))
    });
    handler.handle({ kind: "archive-extract", jobId: 4, rawName: "bz.txt" });
    await waitFor(() => captured.length >= 2);
    expect(captured[1].message).toMatchObject({ kind: "archive-error", jobId: 4, code: "UNSUPPORTED_FORMAT" });
    expect((captured[1].message as ArchiveErrorMessage).message).toMatch(/BZip2/);

    handler.handle({
      kind: "archive-init",
      jobId: 5,
      format: "zip",
      limits: limits(),
      source: toBuffer(fixture("lzma.7z"))
    });
    handler.handle({ kind: "archive-extract", jobId: 6, rawName: "lzma/note.txt" });
    await waitFor(() => captured.length >= 3);
    expect(captured[2].message).toMatchObject({ kind: "archive-error", jobId: 6, code: "UNSUPPORTED_FORMAT" });
    expect((captured[2].message as ArchiveErrorMessage).message).toMatch(/暂不支持在压缩包内抽取格式/);
  });

  it("rar 抽取保留单条目大小预检与累计限额语义", async () => {
    resetRarState();
    rarState.files = [
      { name: "a.txt", size: 10 },
      { name: "b.txt", size: 10 },
      { name: "big.txt", size: 100 }
    ];
    rarState.extractData = {
      "a.txt": new Uint8Array(10).fill(1),
      "b.txt": new Uint8Array(10).fill(2),
      "big.txt": new Uint8Array(100).fill(3)
    };
    const captured: Captured[] = [];
    const handler = createExtractHandler(message => captured.push({ message }));
    handler.handle({
      kind: "archive-init",
      jobId: 1,
      format: "rar",
      limits: limits({ maxZipTotalBytes: 15, maxZipEntryBytes: 50 }),
      source: toBuffer(rarBytes())
    });

    handler.handle({ kind: "archive-extract", jobId: 2, rawName: "a.txt" });
    await waitFor(() => captured.length >= 1);
    expect(captured[0].message.kind).toBe("archive-extracted");
    expectBytes(new Uint8Array((captured[0].message as ArchiveExtractedMessage).data), new Uint8Array(10).fill(1));

    handler.handle({ kind: "archive-extract", jobId: 3, rawName: "big.txt" });
    await waitFor(() => captured.length >= 2);
    expect(captured[1].message).toMatchObject({ kind: "archive-error", jobId: 3, code: "LIMIT_EXCEEDED" });
    expect((captured[1].message as ArchiveErrorMessage).message).toMatch(/大小超过上限/);

    handler.handle({ kind: "archive-extract", jobId: 4, rawName: "b.txt" });
    await waitFor(() => captured.length >= 3);
    expect(captured[2].message).toMatchObject({ kind: "archive-error", jobId: 4, code: "LIMIT_EXCEEDED" });
    expect((captured[2].message as ArchiveErrorMessage).message).toMatch(/累计/);
  });

  it("archive-cancel 跳过尚未开始的排队任务", async () => {
    const captured: Captured[] = [];
    const handler = createExtractHandler((message, transfer) => captured.push({ message, transfer }));
    handler.handle({
      kind: "archive-init",
      jobId: 1,
      format: "7z",
      limits: limits(),
      source: toBuffer(fixture("basic-lzma2.7z"))
    });
    handler.handle({ kind: "archive-extract", jobId: 2, rawName: "basic/readme.txt" });
    handler.handle({ kind: "archive-extract", jobId: 3, rawName: "basic/data.bin" });
    handler.handle({ kind: "archive-cancel", jobId: 3 });

    await waitFor(() => captured.length >= 1);
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(captured.map(c => c.message.jobId)).toEqual([2]);
    expect(captured[0].message.kind).toBe("archive-extracted");

    handler.handle({ kind: "archive-extract", jobId: 4, rawName: "basic/sub/笔记.txt" });
    await waitFor(() => captured.length >= 2);
    expect(captured[1].message).toMatchObject({ kind: "archive-extracted", jobId: 4 });
  });
});

class FakeWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminated = false;
  posted: ArchiveHostToWorkerMessage[] = [];
  onPost: ((message: ArchiveHostToWorkerMessage) => void) | null = null;
  throwOnKind: string | null = null;

  postMessage(message: unknown, transfer?: Transferable[]): void {
    const msg = message as ArchiveHostToWorkerMessage;
    if (this.throwOnKind === msg.kind) throw new Error(`post ${msg.kind} 失败`);
    // 用 structuredClone transfer 模拟浏览器零拷贝转移：源 buffer 被 detach
    const delivered =
      transfer && transfer.length > 0 ? structuredClone(msg, { transfer }) : structuredClone(msg);
    this.posted.push(delivered);
    this.onPost?.(delivered);
  }

  terminate(): void {
    this.terminated = true;
  }

  emit(message: ArchiveWorkerToHostMessage): void {
    this.onmessage?.({ data: message } as MessageEvent);
  }

  emitError(message: string): void {
    this.onerror?.({ message, preventDefault() {} } as ErrorEvent);
  }
}

function wire(worker: FakeWorker): void {
  const handler = createExtractHandler(message => {
    worker.emit(message);
  });
  worker.onPost = message => handler.handle(message);
}

describe("createExtractClient", () => {
  it("握手后零拷贝移交整包 source，并经同一 worker 协议往返 7z 抽取结果", async () => {
    const worker = new FakeWorker();
    wire(worker);
    const source = fixture("basic-lzma2.7z");
    let localCalls = 0;
    const client = createExtractClient(
      "7z",
      { source, limits: limits(), name: "basic.7z" },
      rawName => {
        localCalls++;
        throw new Error(`不应回退本地：${rawName}`);
      },
      { createWorker: () => worker as unknown as Worker, timeoutMs: 5000 }
    );

    const pending = client.extract("basic/readme.txt");
    expect(worker.posted.map(m => m.kind)).toEqual(["archive-hello", "archive-init", "archive-extract"]);
    expect(source.buffer.byteLength).toBe(0);
    expect((worker.posted[1] as ArchiveInitMessage).format).toBe("7z");
    expect((worker.posted[2] as ArchiveExtractMessage).rawName).toBe("basic/readme.txt");

    expectBytes(await pending, te.encode("7z 基础样例：中文文件名与内容\n"));
    expect(localCalls).toBe(0);
    client.dispose();
  });

  it("新请求替换旧请求：旧请求 ABORTED 并发送 archive-cancel，排队旧任务被跳过", async () => {
    const worker = new FakeWorker();
    wire(worker);
    const client = createExtractClient(
      "7z",
      { source: fixture("solid-lzma2.7z"), limits: limits() },
      rawName => {
        throw new Error(`不应回退本地：${rawName}`);
      },
      { createWorker: () => worker as unknown as Worker }
    );

    const first = client.extract("solid/alpha.txt");
    const firstExtract = worker.posted.find(m => m.kind === "archive-extract") as ArchiveExtractMessage;
    const second = client.extract("solid/gamma.txt");
    await expectReject(first, "ABORTED");

    const cancel = worker.posted.find(m => m.kind === "archive-cancel") as ArchiveCancelMessage;
    expect(cancel.jobId).toBe(firstExtract.jobId);
    expect(
      worker.posted.filter(m => m.kind === "archive-extract").map(m => (m as ArchiveExtractMessage).rawName)
    ).toEqual(["solid/alpha.txt", "solid/gamma.txt"]);
    expectBytes(await second, te.encode("第三段内容 gamma-0123456789\n".repeat(40)));
    client.dispose();
  });

  it("Worker 创建失败、hello/init 发送失败或 ready 前异常时降级本地抽取器", async () => {
    const localCalls: string[] = [];
    const local = (rawName: string): Uint8Array => {
      localCalls.push(rawName);
      return te.encode(`local:${rawName}`);
    };

    const noWorker = createExtractClient("7z", { source: fixture("lzma.7z"), limits: limits() }, local, {
      createWorker: () => null
    });
    expectBytes(await noWorker.extract("a.txt"), te.encode("local:a.txt"));
    noWorker.dispose();

    const throwCreate = createExtractClient("7z", { source: fixture("lzma.7z"), limits: limits() }, local, {
      createWorker: () => {
        throw new Error("不支持 Worker");
      }
    });
    expectBytes(await throwCreate.extract("b.txt"), te.encode("local:b.txt"));
    throwCreate.dispose();

    const helloFail = new FakeWorker();
    helloFail.throwOnKind = "archive-hello";
    const c1 = createExtractClient("7z", { source: fixture("lzma.7z"), limits: limits() }, local, {
      createWorker: () => helloFail as unknown as Worker
    });
    expectBytes(await c1.extract("c.txt"), te.encode("local:c.txt"));
    expect(helloFail.terminated).toBe(true);
    c1.dispose();

    const earlyError = new FakeWorker();
    const c2 = createExtractClient("7z", { source: fixture("lzma.7z"), limits: limits() }, local, {
      createWorker: () => earlyError as unknown as Worker,
      timeoutMs: 1000
    });
    const p2 = c2.extract("d.txt");
    earlyError.emitError("启动崩溃");
    expectBytes(await p2, te.encode("local:d.txt"));
    expect(earlyError.terminated).toBe(true);
    c2.dispose();

    const initFail = new FakeWorker();
    initFail.throwOnKind = "archive-init";
    initFail.onPost = message => {
      if (message.kind === "archive-hello") initFail.emit({ kind: "archive-ready", jobId: message.jobId });
    };
    const c3 = createExtractClient("7z", { source: fixture("lzma.7z"), limits: limits() }, local, {
      createWorker: () => initFail as unknown as Worker,
      timeoutMs: 1000
    });
    expectBytes(await c3.extract("e.txt"), te.encode("local:e.txt"));
    expect(initFail.terminated).toBe(true);
    c3.dispose();

    const noSource = createExtractClient(
      "7z",
      { source: new Uint8Array(0), limits: limits() },
      local,
      {
        createWorker: () => {
          throw new Error("不应创建 Worker");
        }
      }
    );
    expectBytes(await noSource.extract("f.txt"), te.encode("local:f.txt"));
    noSource.dispose();

    const otherFormat = createExtractClient(
      "zip",
      { source: fixture("lzma.7z"), limits: limits() },
      local,
      {
        createWorker: () => {
          throw new Error("不应创建 Worker");
        }
      }
    );
    expectBytes(await otherFormat.extract("g.txt"), te.encode("local:g.txt"));
    otherFormat.dispose();

    expect(localCalls).toEqual(["a.txt", "b.txt", "c.txt", "d.txt", "e.txt", "f.txt", "g.txt"]);
  });

  it("hello 在超时内未返回 ready 时降级本地抽取器", async () => {
    const silent = new FakeWorker();
    const localCalls: string[] = [];
    const client = createExtractClient(
      "7z",
      { source: fixture("lzma.7z"), limits: limits() },
      rawName => {
        localCalls.push(rawName);
        return te.encode("local");
      },
      { createWorker: () => silent as unknown as Worker, timeoutMs: 10 }
    );
    expectBytes(await client.extract("x.txt"), te.encode("local"));
    expect(localCalls).toEqual(["x.txt"]);
    expect(silent.terminated).toBe(true);
    client.dispose();
  });

  it("source 已转移后 Worker 异常：报 PARSE_FAILED 且不回退本地", async () => {
    const worker = new FakeWorker();
    wire(worker);
    let localCalls = 0;
    const client = createExtractClient(
      "7z",
      { source: fixture("basic-lzma2.7z"), limits: limits() },
      () => {
        localCalls++;
        throw new Error("不应回退本地");
      },
      { createWorker: () => worker as unknown as Worker }
    );

    const first = client.extract("basic/readme.txt");
    expect(worker.posted.map(m => m.kind)).toEqual(["archive-hello", "archive-init", "archive-extract"]);
    worker.emitError("解压内核崩溃");
    await expectReject(first, "PARSE_FAILED", /解压内核崩溃/);
    expect(worker.terminated).toBe(true);

    await expectReject(client.extract("basic/data.bin"), "PARSE_FAILED", /解压内核崩溃/);
    expect(localCalls).toBe(0);
    client.dispose();
  });

  it("请求级错误返回对应错误码且不破坏 Worker，后续请求仍可用", async () => {
    const worker = new FakeWorker();
    wire(worker);
    const client = createExtractClient(
      "7z",
      { source: fixture("unsupported-bzip2.7z"), limits: limits() },
      rawName => {
        throw new Error(`不应回退本地：${rawName}`);
      },
      { createWorker: () => worker as unknown as Worker }
    );

    await expectReject(client.extract("bz.txt"), "UNSUPPORTED_FORMAT", /BZip2/);
    const again = client.extract("bz.txt");
    await expectReject(again, "UNSUPPORTED_FORMAT", /BZip2/);
    expect(worker.posted.filter(m => m.kind === "archive-extract").length).toBe(2);
    expect(worker.terminated).toBe(false);
    client.dispose();
  });

  it("rar 经解压 Worker 抽取保留累计限额", async () => {
    resetRarState();
    rarState.files = [
      { name: "a.txt", size: 10 },
      { name: "b.txt", size: 10 }
    ];
    rarState.extractData = { "a.txt": new Uint8Array(10).fill(1), "b.txt": new Uint8Array(10).fill(2) };
    const worker = new FakeWorker();
    wire(worker);
    const client = createExtractClient(
      "rar",
      { source: rarBytes(), limits: limits({ maxZipTotalBytes: 15 }) },
      rawName => {
        throw new Error(`不应回退本地：${rawName}`);
      },
      { createWorker: () => worker as unknown as Worker }
    );
    expectBytes(await client.extract("a.txt"), new Uint8Array(10).fill(1));
    await expectReject(client.extract("b.txt"), "LIMIT_EXCEEDED", /累计/);
    client.dispose();
  });

  it("dispose 中止进行中请求并终止 Worker，随后抽取返回 ABORTED", async () => {
    const worker = new FakeWorker();
    wire(worker);
    const client = createExtractClient(
      "7z",
      { source: fixture("basic-lzma2.7z"), limits: limits() },
      rawName => {
        throw new Error(`不应回退本地：${rawName}`);
      },
      { createWorker: () => worker as unknown as Worker }
    );
    const pending = client.extract("basic/readme.txt");
    client.dispose();
    await expectReject(pending, "ABORTED");
    expect(worker.terminated).toBe(true);
    await expectReject(client.extract("basic/readme.txt"), "ABORTED");
    expect(() => client.dispose()).not.toThrow();
  });
});
