import { serveWorker } from "@open-loom.com/fileviewer-core";
import { createExtractHandler, type ArchiveHostToWorkerMessage } from "./extract-protocol";
import { parseArchive } from "./parse";

// Worker 入口：解析流程完全在 Worker 内执行（不触碰 DOM），产物经结构化克隆回传主线程
serveWorker({
  parse: (buf, ctx) => parseArchive(buf, ctx)
});

// 解压通道：与解析协议共用同一 worker.js，按消息 kind 分流
const scope = self as unknown as {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
};
const extractHandler = createExtractHandler((message, transfer) => {
  scope.postMessage(message, transfer);
});
scope.addEventListener("message", (event: MessageEvent) => {
  const msg = event.data as { kind?: unknown } | null;
  if (!msg || typeof msg !== "object") return;
  const kind = msg.kind;
  if (kind === "archive-hello" || kind === "archive-init" || kind === "archive-extract" || kind === "archive-cancel") {
    extractHandler.handle(msg as ArchiveHostToWorkerMessage);
  }
});
