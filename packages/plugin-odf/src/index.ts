import type { OpenLoomFileViewerPlugin } from "@open-loom.com/fileviewer-core";
import type { OdfDoc } from "./model";
import { detectOdf, parseOdf, PLUGIN_FORMATS } from "./parse";
import { createOdfRenderer } from "./render";

export * from "./model";
export { detectOdf, parseOdf, PLUGIN_FORMATS, ODF_EXTENSIONS } from "./parse";
export { createOdfRenderer } from "./render";

/**
 * OpenDocument 插件：OpenDocument 办公文档只读预览（文字文档、电子表格、演示文稿）
 */
export const odfPlugin: OpenLoomFileViewerPlugin<OdfDoc> = {
  name: "odf",
  formats: PLUGIN_FORMATS,
  description: "OpenDocument 办公文档只读预览",
  sparseContainers: ["zip"],
  detect: (buf, hint) => detectOdf(buf, hint),
  parse: (buf, ctx) => parseOdf(buf, ctx),
  createRenderer: (doc, host) => createOdfRenderer(doc, host),
  createWorker(): Worker {
    // 拼接路径避免打包器把 worker.js 当作静态资源重写；运行时解析到与 index.js 同目录的 worker.js
    const workerUrl = new URL("./work" + "er.js", import.meta.url).href;
    // 源码直连开发态（import.meta.url 指向 .ts）由 Vite dev 以 ESM 提供，需要 module worker；
    // 发布产物的 worker.js 是自包含经典脚本，用经典 Worker 覆盖更老浏览器。
    if (/\.tsx?(\?|$)/.test(import.meta.url)) return new Worker(workerUrl, { type: "module" });
    return new Worker(workerUrl);
  }
};

export default odfPlugin;
