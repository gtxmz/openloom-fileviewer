import type { OpenLoomFileViewerPlugin } from "@open-loom.com/fileviewer-core";
import type { DiagramDoc } from "./model";
import { detectDiagram, parseDiagram, PLUGIN_FORMATS } from "./parse";
import { createDiagramRenderer } from "./render";

export * from "./model";
export { detectDiagram, parseDiagram, PLUGIN_FORMATS } from "./parse";
export { createDiagramRenderer } from "./render";

/**
 * 图表插件：图表与思维导图只读预览（Canvas 绘制，支持多页与缩放）
 */
export const diagramPlugin: OpenLoomFileViewerPlugin<DiagramDoc> = {
  name: "diagram",
  formats: PLUGIN_FORMATS,
  description: "图表与思维导图只读预览",
  sparseContainers: ["zip"],
  detect: (buf, hint) => detectDiagram(buf, hint),
  parse: (buf, ctx) => parseDiagram(buf, ctx),
  createRenderer: (doc, host) => createDiagramRenderer(doc, host),
  createWorker(): Worker {
    // 拼接路径避免打包器把 worker.js 当作静态资源重写；运行时解析到与 index.js 同目录的 worker.js
    const workerUrl = new URL("./work" + "er.js", import.meta.url).href;
    // 源码直连开发态（import.meta.url 指向 .ts）由 Vite dev 以 ESM 提供，需要 module worker；
    // 发布产物的 worker.js 是自包含经典脚本，用经典 Worker 覆盖更老浏览器。
    if (/\.tsx?(\?|$)/.test(import.meta.url)) return new Worker(workerUrl, { type: "module" });
    return new Worker(workerUrl);
  }
};

export default diagramPlugin;
