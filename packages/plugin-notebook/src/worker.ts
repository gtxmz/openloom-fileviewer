import { serveWorker } from "@open-loom.com/fileviewer-core";
import { parseNotebook } from "./parse";

// Worker 入口：解析流程完全在 Worker 内执行（不触碰 DOM），产物经结构化克隆回传主线程
serveWorker({
  parse: (buf, ctx) => parseNotebook(buf, ctx)
});
