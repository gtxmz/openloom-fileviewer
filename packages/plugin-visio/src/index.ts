import type { OpenLoomFileViewerPlugin } from "@open-loom.com/fileviewer-core";
import type { VisioDoc } from "./model";
import { PLUGIN_FORMATS, detectVisio, parseVisio } from "./parse";
import { createVisioRenderer } from "./render";

export * from "./model";
export { PLUGIN_FORMATS, detectVisio, parseVisio } from "./parse";
export { createVisioRenderer } from "./render";

/** Visio 插件：VSDX 族绘图文档只读预览（自研 ShapeSheet 解析与 Canvas 渲染） */
export const visioPlugin: OpenLoomFileViewerPlugin<VisioDoc> = {
  name: "visio",
  formats: PLUGIN_FORMATS,
  description: "Visio 绘图文档只读预览（页面、形状、连接线、文本、母版与渐变）",
  detect: (buf, hint) => detectVisio(buf, hint),
  parse: (buf, ctx) => parseVisio(buf, ctx),
  createRenderer: (doc, host) => createVisioRenderer(doc, host),
  createWorker(): Worker {
    // 拼接路径避免打包器把 worker.js 当作静态资源重写；运行时解析到与 index.js 同目录的 worker.js
    const workerUrl = new URL("./work" + "er.js", import.meta.url).href;
    if (/\.tsx?(\?|$)/.test(import.meta.url)) return new Worker(workerUrl, { type: "module" });
    return new Worker(workerUrl);
  }
};

export default visioPlugin;
