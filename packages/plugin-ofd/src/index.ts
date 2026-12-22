import type { OpenLoomFileViewerPlugin } from "@open-loom.com/fileviewer-core";
import type { OfdDoc } from "./model";
import { detectOfd, parseOfd, PLUGIN_FORMATS } from "./parse";
import { createOfdRenderer } from "./render";

export * from "./model";
export { detectOfd, parseOfd, PLUGIN_FORMATS } from "./parse";
export { createOfdRenderer } from "./render";

/** OFD 插件：OFD 版式文档只读预览（自研解析与 Canvas 渲染） */
export const ofdPlugin: OpenLoomFileViewerPlugin<OfdDoc> = {
  name: "ofd",
  formats: PLUGIN_FORMATS,
  description: "OFD 版式文档只读预览（页面、文本、矢量图形、图像）",
  sparseContainers: ["zip"],
  detect: (buf, hint) => detectOfd(buf, hint),
  parse: (buf, ctx) => parseOfd(buf, ctx),
  createRenderer: (doc, host) => createOfdRenderer(doc, host),
  createWorker(): Worker {
    // 拼接路径避免打包器把 worker.js 当作静态资源重写；运行时解析到与 index.js 同目录的 worker.js
    const workerUrl = new URL("./work" + "er.js", import.meta.url).href;
    if (/\.tsx?(\?|$)/.test(import.meta.url)) return new Worker(workerUrl, { type: "module" });
    return new Worker(workerUrl);
  }
};

export default ofdPlugin;
