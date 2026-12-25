import type { OpenLoomFileViewerPlugin } from "@open-loom.com/fileviewer-core";
import { createPluginWorker } from "./extract-client";
import type { ArchiveDoc } from "./model";
import { detectArchive, parseArchive, PLUGIN_FORMATS } from "./parse";
import { createArchiveRenderer } from "./render";

export * from "./model";
export { detectArchive, parseArchive, gunzipWithLimits, PLUGIN_FORMATS } from "./parse";
export { createArchiveRenderer, formatArchiveSize } from "./render";

/**
 * 压缩包插件：zip / rar / tar / gz / tgz / 7z 目录树与包内文件只读预览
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
    const worker = createPluginWorker();
    if (!worker) throw new Error("当前环境不支持创建解析 Worker");
    return worker;
  }
};

export default archivePlugin;
