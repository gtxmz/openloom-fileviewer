import {
  OpenLoomFileViewerError,
  normalizeErrorCode,
  resolveLimits,
  toOpenLoomFileViewerError,
  type Limits
} from "@open-loom.com/fileviewer-core";
import type {
  ArchiveCancelMessage,
  ArchiveErrorMessage,
  ArchiveExtractMessage,
  ArchiveExtractedMessage,
  ArchiveHelloMessage,
  ArchiveInitMessage,
  ArchiveReadyMessage,
  ArchiveWorkerToHostMessage
} from "./extract-protocol";

/** 同步或异步条目抽取函数（本地回退与 Worker 客户端共用） */
export type ExtractFn = (rawName: string) => Promise<Uint8Array> | Uint8Array;

export interface ExtractClient {
  extract(rawName: string): Promise<Uint8Array>;
  dispose(): void;
}

export interface ExtractClientHost {
  readonly source?: Uint8Array;
  readonly limits?: Limits;
  readonly name?: string;
}

export interface ExtractClientOptions {
  /** 测试或宿主注入的 Worker 创建函数；缺省使用 createPluginWorker */
  createWorker?: () => Worker | null;
  /** 覆盖 hello→ready 握手超时（缺省 limits.parseTimeoutMs） */
  timeoutMs?: number;
}

interface PendingRequest {
  jobId: number;
  rawName: string;
  posted: boolean;
  resolve: (data: Uint8Array) => void;
  reject: (err: unknown) => void;
}

/** 创建解析 Worker 与解压 Worker 共用的 worker.js 实例（路径与 index.js 同目录） */
export function createPluginWorker(): Worker | null {
  if (typeof Worker === "undefined") return null;
  try {
    const workerUrl = new URL("./work" + "er.js", import.meta.url).href;
    if (/\.tsx?(\?|$)/.test(import.meta.url)) return new Worker(workerUrl, { type: "module" });
    return new Worker(workerUrl);
  } catch {
    return null;
  }
}

function describeError(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === "object") {
    const message = (err as { message?: unknown }).message;
    if (typeof message === "string" && message) return message;
  }
  if (typeof err === "string" && err) return err;
  return fallback;
}

/**
 * 创建按条目抽取的客户端：rar / 7z 优先将整包 source 零拷贝 transfer 给专用解压 Worker；
 * Worker 不可用或 hello/ready 握手前失败时永久降级为本地抽取器；握手成功后若 Worker 异常，
 * source 已被转移无法重建，直接报 PARSE_FAILED。
 */
export function createExtractClient(
  format: string,
  host: ExtractClientHost,
  localExtractor: ExtractFn,
  options: ExtractClientOptions = {}
): ExtractClient {
  const limits = resolveLimits(host.limits);
  const timeoutMs = options.timeoutMs ?? limits.parseTimeoutMs;
  let disposed = false;
  let mode: "init" | "connecting" | "ready" | "fallback" | "broken" = "init";
  let worker: Worker | null = null;
  let nextJobId = 1;
  let helloJobId = 0;
  let initJobId = 0;
  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
  let sourceTransferred = false;
  let brokenError: OpenLoomFileViewerError | null = null;
  let active: PendingRequest | null = null;

  function runLocal(rawName: string): Promise<Uint8Array> {
    return Promise.resolve()
      .then(() => localExtractor(rawName))
      .then(
        data => (data instanceof Uint8Array ? data : new Uint8Array(data)),
        err => {
          throw toOpenLoomFileViewerError(err, "PARSE_FAILED");
        }
      );
  }

  function cleanupWorker(): void {
    if (timeoutHandle !== null) {
      clearTimeout(timeoutHandle);
      timeoutHandle = null;
    }
    const w = worker;
    worker = null;
    if (!w) return;
    try {
      w.onmessage = null;
      w.onerror = null;
      w.onmessageerror = null;
    } catch {
      /* ignore */
    }
    try {
      w.terminate();
    } catch {
      /* ignore */
    }
  }

  function fallback(): void {
    if (mode === "fallback" || mode === "broken" || disposed) return;
    cleanupWorker();
    mode = "fallback";
    const request = active;
    if (!request) return;
    active = null;
    void runLocal(request.rawName).then(request.resolve, request.reject);
  }

  function failBeforeReady(err: unknown): void {
    if (mode === "fallback" || mode === "broken" || disposed) return;
    if (sourceTransferred) {
      failAfterTransfer(err);
      return;
    }
    fallback();
  }

  function failAfterTransfer(err: unknown): void {
    if (mode === "broken" || disposed) return;
    cleanupWorker();
    mode = "broken";
    const message = describeError(err, "解压 Worker 异常终止");
    brokenError = new OpenLoomFileViewerError("PARSE_FAILED", message);
    const request = active;
    if (!request) return;
    active = null;
    request.reject(brokenError);
  }

  function postExtract(request: PendingRequest): void {
    if (!worker || mode !== "ready" || request.posted) return;
    request.posted = true;
    try {
      worker.postMessage({
        kind: "archive-extract",
        jobId: request.jobId,
        rawName: request.rawName
      } satisfies ArchiveExtractMessage);
    } catch (err) {
      failAfterTransfer(err);
    }
  }

  function sendInit(): void {
    if (!worker || mode !== "ready") return;
    const source = host.source;
    if (!source || source.byteLength === 0) {
      fallback();
      return;
    }
    let payload: ArrayBuffer;
    if (source.byteOffset === 0 && source.byteLength === source.buffer.byteLength) {
      payload = source.buffer as ArrayBuffer;
    } else {
      payload = source.slice().buffer as ArrayBuffer;
    }
    try {
      worker.postMessage(
        {
          kind: "archive-init",
          jobId: initJobId,
          format,
          limits,
          source: payload
        } satisfies ArchiveInitMessage,
        [payload]
      );
    } catch (err) {
      if (source.byteLength === 0) sourceTransferred = true;
      if (sourceTransferred) failAfterTransfer(err);
      else failBeforeReady(err);
      return;
    }
    sourceTransferred = true;
    if (active && !active.posted) postExtract(active);
  }

  function onHelloReady(jobId: number): void {
    if (mode !== "connecting" || jobId !== helloJobId) return;
    if (timeoutHandle !== null) {
      clearTimeout(timeoutHandle);
      timeoutHandle = null;
    }
    mode = "ready";
    sendInit();
  }

  function onWorkerMessage(event: MessageEvent): void {
    if (disposed) return;
    const msg = event.data as ArchiveWorkerToHostMessage | null;
    if (!msg || typeof msg !== "object") return;
    if (msg.kind === "archive-ready") {
      onHelloReady((msg as ArchiveReadyMessage).jobId);
      return;
    }
    if (msg.kind === "archive-extracted") {
      const extracted = msg as ArchiveExtractedMessage;
      const request = active;
      if (!request || !request.posted || request.jobId !== extracted.jobId) return;
      active = null;
      request.resolve(new Uint8Array(extracted.data));
      return;
    }
    if (msg.kind === "archive-error") {
      const error = msg as ArchiveErrorMessage;
      const request = active;
      if (request && request.posted && request.jobId === error.jobId) {
        active = null;
        request.reject(new OpenLoomFileViewerError(normalizeErrorCode(error.code), error.message || "解压失败"));
        return;
      }
      if (mode === "connecting") {
        failBeforeReady(new Error(error.message || "解压 Worker 初始化失败"));
      } else if (mode === "ready" && sourceTransferred) {
        failAfterTransfer(new Error(error.message || "解压 Worker 执行失败"));
      }
    }
  }

  function onWorkerError(event: ErrorEvent): void {
    try {
      event?.preventDefault?.();
    } catch {
      /* ignore */
    }
    if (disposed) return;
    const message = event?.message || "解压 Worker 执行失败";
    if (sourceTransferred) failAfterTransfer(new Error(message));
    else failBeforeReady(new Error(message));
  }

  function onWorkerMessageError(): void {
    if (disposed) return;
    const err = new Error("解压 Worker 消息反序列化失败");
    if (sourceTransferred) failAfterTransfer(err);
    else failBeforeReady(err);
  }

  function startWorker(): void {
    if (mode !== "init") return;
    mode = "connecting";
    if (!host.source || host.source.byteLength === 0) {
      fallback();
      return;
    }
    let created: Worker | null = null;
    try {
      created = options.createWorker ? options.createWorker() : createPluginWorker();
    } catch {
      created = null;
    }
    if (!created) {
      fallback();
      return;
    }
    worker = created;
    worker.onmessage = onWorkerMessage;
    worker.onerror = onWorkerError;
    worker.onmessageerror = onWorkerMessageError;
    helloJobId = nextJobId++;
    initJobId = nextJobId++;
    try {
      worker.postMessage({ kind: "archive-hello", jobId: helloJobId } satisfies ArchiveHelloMessage);
    } catch (err) {
      failBeforeReady(err);
      return;
    }
    if (mode !== "connecting") return;
    timeoutHandle = setTimeout(() => {
      timeoutHandle = null;
      if (mode === "connecting") failBeforeReady(new Error(`解压 Worker 启动超时（超过 ${timeoutMs}ms）`));
    }, timeoutMs);
  }

  function extract(rawName: string): Promise<Uint8Array> {
    if (disposed) return Promise.reject(new OpenLoomFileViewerError("ABORTED", "操作已取消"));
    if (mode === "fallback") return runLocal(rawName);
    if (mode === "broken") {
      return Promise.reject(
        new OpenLoomFileViewerError("PARSE_FAILED", brokenError?.message ?? "解压 Worker 异常终止", {
          cause: brokenError ?? undefined
        })
      );
    }
    return new Promise<Uint8Array>((resolve, reject) => {
      const request: PendingRequest = {
        jobId: nextJobId++,
        rawName,
        posted: false,
        resolve,
        reject
      };
      if (active) {
        const previous = active;
        active = null;
        if (previous.posted) {
          try {
            worker?.postMessage({
              kind: "archive-cancel",
              jobId: previous.jobId
            } satisfies ArchiveCancelMessage);
          } catch {
            /* ignore */
          }
        }
        previous.reject(new OpenLoomFileViewerError("ABORTED", "操作已取消"));
      }
      active = request;
      if (mode === "ready") {
        postExtract(request);
      } else if (mode === "init") {
        startWorker();
      }
    });
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    cleanupWorker();
    const request = active;
    if (request) {
      active = null;
      request.reject(new OpenLoomFileViewerError("ABORTED", "操作已取消"));
    }
  }

  if (format !== "rar" && format !== "7z") {
    return {
      extract: rawName => runLocal(rawName),
      dispose: () => {}
    };
  }

  return { extract, dispose };
}
