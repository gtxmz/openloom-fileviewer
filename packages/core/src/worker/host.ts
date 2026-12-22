import type { OpenLoomFileViewerPlugin, ParseContext, Warning } from "../plugin";
import type { Limits } from "../options";
import type { ZipSparseData } from "../io/zip";
import { ZipArchive } from "../io/zip";
import { OpenLoomFileViewerError, normalizeErrorCode, toOpenLoomFileViewerError } from "../errors";
import type { HostToWorkerMessage, WorkerToHostMessage } from "./protocol";

export interface RunParseOptions {
  format?: string;
  name?: string;
  limits: Limits;
  useWorker: boolean;
  signal?: AbortSignal;
  onProgress?: (ratio: number | undefined, label?: string) => void;
  onWarn?: (w: Warning) => void;
  /** 稀疏模式：容器索引与预取元数据（传给 Worker 或在主线程回退时重建稀疏 ZipArchive） */
  sparse?: ZipSparseData;
}

/** Worker 基础设施不可用（加载失败/运行崩溃），调用方应回退主线程解析 */
class WorkerUnavailableError extends Error {}

function parseInWorker<T>(plugin: OpenLoomFileViewerPlugin<T>, buf: ArrayBuffer, opts: RunParseOptions): Promise<T> {
  const worker = (plugin.createWorker as () => Worker)();
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const jobId = 1;
    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      try {
        worker.terminate();
      } catch {
        /* ignore */
      }
      fn();
    };
    const onAbort = (): void => {
      try {
        worker.postMessage({ kind: "cancel", jobId } satisfies HostToWorkerMessage);
      } catch {
        /* ignore */
      }
      settle(() => reject(new OpenLoomFileViewerError("ABORTED", "操作已取消")));
    };
    const timer = setTimeout(() => {
      try {
        worker.postMessage({ kind: "cancel", jobId } satisfies HostToWorkerMessage);
      } catch {
        /* ignore */
      }
      settle(() => reject(new OpenLoomFileViewerError("LIMIT_EXCEEDED", `解析超时（超过 ${opts.limits.parseTimeoutMs}ms）`)));
    }, opts.limits.parseTimeoutMs);
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    worker.onmessage = (event: MessageEvent) => {
      const msg = event.data as WorkerToHostMessage;
      if (!msg || typeof msg !== "object" || msg.jobId !== jobId) return;
      if (msg.kind === "progress") {
        opts.onProgress?.(msg.ratio, msg.label);
      } else if (msg.kind === "warn") {
        opts.onWarn?.(msg.warning);
      } else if (msg.kind === "result") {
        settle(() => resolve(msg.doc as T));
      } else if (msg.kind === "error") {
        settle(() => reject(new OpenLoomFileViewerError(normalizeErrorCode(msg.code), msg.message)));
      }
    };
    worker.onerror = (event: ErrorEvent) => {
      event.preventDefault?.();
      settle(() => reject(new WorkerUnavailableError(event.message || "Worker 执行失败")));
    };
    worker.onmessageerror = () => {
      settle(() => reject(new WorkerUnavailableError("Worker 消息反序列化失败")));
    };
    try {
      const payload: HostToWorkerMessage = {
        kind: "parse",
        jobId,
        buf: buf.slice(0),
        format: opts.format,
        name: opts.name,
        limits: opts.limits,
        sparse: opts.sparse
      };
      worker.postMessage(payload, [payload.buf]);
    } catch (err) {
      settle(() => reject(new WorkerUnavailableError(err instanceof Error ? err.message : String(err))));
    }
  });
}

async function parseInline<T>(plugin: OpenLoomFileViewerPlugin<T>, buf: ArrayBuffer, opts: RunParseOptions): Promise<T> {
  const ctx: ParseContext = {
    format: opts.format,
    name: opts.name,
    limits: opts.limits,
    zip: opts.sparse ? new ZipArchive(null, opts.limits, opts.sparse) : undefined,
    warn: (code, message, detail) => opts.onWarn?.({ code, message, detail }),
    progress: (ratio, label) => opts.onProgress?.(ratio, label),
    isAborted: () => !!opts.signal?.aborted,
    throwIfAborted: () => {
      if (opts.signal?.aborted) throw new OpenLoomFileViewerError("ABORTED", "操作已取消");
    }
  };
  try {
    const doc = await plugin.parse(buf, ctx);
    if (opts.signal?.aborted) throw new OpenLoomFileViewerError("ABORTED", "操作已取消");
    return doc;
  } catch (err) {
    throw toOpenLoomFileViewerError(err, "PARSE_FAILED");
  }
}

/**
 * 执行插件解析：优先在插件 Worker 中运行；Worker 不可用（环境无 Worker、worker 入口加载失败）
 * 时自动回退主线程解析。解析本身抛出的 OpenLoomFileViewerError 不回退，直接向上传递。
 */
export async function runParse<T>(plugin: OpenLoomFileViewerPlugin<T>, buf: ArrayBuffer, opts: RunParseOptions): Promise<T> {
  if (opts.signal?.aborted) throw new OpenLoomFileViewerError("ABORTED", "操作已取消");
  if (opts.useWorker && typeof Worker !== "undefined" && typeof plugin.createWorker === "function") {
    try {
      return await parseInWorker(plugin, buf, opts);
    } catch (err) {
      if (!(err instanceof WorkerUnavailableError)) throw err;
      if (opts.signal?.aborted) throw new OpenLoomFileViewerError("ABORTED", "操作已取消");
      // Worker 不可用 → 回退主线程
    }
  }
  return parseInline(plugin, buf, opts);
}
