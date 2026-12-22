import type { ParseContext } from "../plugin";
import type { HostToWorkerMessage, WorkerToHostMessage } from "./protocol";
import { OpenLoomFileViewerError, toOpenLoomFileViewerError } from "../errors";
import { resolveLimits } from "../options";
import { ZipArchive } from "../io/zip";

interface WorkerScope {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
}

export interface WorkerHandler {
  parse(buf: ArrayBuffer, ctx: ParseContext): Promise<unknown> | unknown;
}

/**
 * 插件 Worker 入口使用的运行时：在 Worker 内监听主线程的 parse 请求，
 * 把进度/警告/结果/错误按协议回传。worker.js 构建时会把本函数及其依赖一起内联打包。
 */
export function serveWorker(handler: WorkerHandler): void {
  // Worker 全局对象统一用 self（经典 / module Worker 均提供），不依赖 ES2020 的 globalThis
  const scope = self as unknown as WorkerScope;
  const cancelled = new Set<number>();

  scope.addEventListener("message", (event: MessageEvent) => {
    const msg = event.data as HostToWorkerMessage;
    if (!msg || typeof msg !== "object") return;
    if (msg.kind === "cancel") {
      cancelled.add(msg.jobId);
      return;
    }
    if (msg.kind !== "parse") return;
    const jobId = msg.jobId;
    const post = (m: WorkerToHostMessage): void => {
      try {
        scope.postMessage(m);
      } catch {
        /* 主线程已断开 */
      }
    };
    const limits = resolveLimits(msg.limits);
    const ctx: ParseContext = {
      format: msg.format,
      name: msg.name,
      limits,
      zip: msg.sparse ? new ZipArchive(null, limits, msg.sparse) : undefined,
      warn(code, message, detail) {
        post({ kind: "warn", jobId, warning: { code, message, detail } });
      },
      progress(ratio, label) {
        post({ kind: "progress", jobId, ratio, label });
      },
      isAborted() {
        return cancelled.has(jobId);
      },
      throwIfAborted() {
        if (cancelled.has(jobId)) throw new OpenLoomFileViewerError("ABORTED", "操作已取消");
      }
    };
    Promise.resolve()
      .then(() => handler.parse(msg.buf, ctx))
      .then(doc => {
        if (cancelled.has(jobId)) return;
        post({ kind: "result", jobId, doc });
      })
      .catch(err => {
        const e = toOpenLoomFileViewerError(err);
        post({ kind: "error", jobId, code: e.code, message: e.message });
      });
  });
}
