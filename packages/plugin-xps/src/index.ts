import type { OpenLoomFileViewerPlugin } from "@open-loom.com/fileviewer-core";
import type { XpsDoc } from "./model";
import { PLUGIN_FORMATS, detectXps, parseXps } from "./parse";
import { createXpsRenderer } from "./render";

export * from "./model";
export { detectXps, parseXps, PLUGIN_FORMATS } from "./parse";
export { createXpsRenderer } from "./render";

/** XPS 插件：XPS / OpenXPS 固定文档只读预览（自研解析与 Canvas 渲染） */
export const xpsPlugin: OpenLoomFileViewerPlugin<XpsDoc> = {
  name: "xps",
  formats: PLUGIN_FORMATS,
  description: "XPS / OpenXPS 文档只读预览（路径与文本 Canvas 渲染）",
  sparseContainers: ["zip"],
  detect: (buf, hint) => detectXps(buf, hint),
  parse: (buf, ctx) => parseXps(buf, ctx),
  createRenderer: (doc, host) => createXpsRenderer(doc, host),
  createWorker(): Worker {
    // 拼接路径避免打包器把 worker.js 当作静态资源重写；运行时解析到与 index.js 同目录的 worker.js
    const workerUrl = new URL("./work" + "er.js", import.meta.url).href;
    if (/\.tsx?(\?|$)/.test(import.meta.url)) return new Worker(workerUrl, { type: "module" });
    return new Worker(workerUrl);
  }
};

export default xpsPlugin;
