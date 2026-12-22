import type { OpenLoomFileViewerPlugin } from "@open-loom.com/fileviewer-core";
import type { ArchiveDoc } from "./model";
import { detectArchive, parseArchive, PLUGIN_FORMATS } from "./parse";
import { createArchiveRenderer } from "./render";

export * from "./model";
export { detectArchive, parseArchive, gunzipWithLimits, PLUGIN_FORMATS } from "./parse";
export { createArchiveRenderer, formatArchiveSize } from "./render";

/**
 * 压缩包插件：zip / rar / tar / gz / tgz 目录树与包内文件只读预览（7z 暂不支持，仅占位提示）
 */
export const archivePlugin: OpenLoomFileViewerPlugin<ArchiveDoc> = {
  name: "archive",
  formats: PLUGIN_FORMATS,
  description: "压缩包目录树与包内文件只读预览",
  sparseContainers: ["zip"],
  sparsePrefetch: "none",
  detect: (buf, hint) => detectArchive(buf, hint),
  parse: (buf, ctx) => parseArchive(buf, ctx),
  createRenderer: (doc, host) => createArchiveRenderer(doc, host),
  createWorker(): Worker {
    // 拼接路径避免打包器把 worker.js 当作静态资源重写；运行时解析到与 index.js 同目录的 worker.js
    const workerUrl = new URL("./work" + "er.js", import.meta.url).href;
    if (/\.tsx?(\?|$)/.test(import.meta.url)) return new Worker(workerUrl, { type: "module" });
    return new Worker(workerUrl);
  }
};

export default archivePlugin;
