import type { OpenLoomFileViewerPlugin } from "@open-loom.com/fileviewer-core";
import type { NotebookDoc } from "./model";
import { detectNotebook, parseNotebook, PLUGIN_FORMATS } from "./parse";
import { createNotebookRenderer } from "./render";

export * from "./model";
export { detectNotebook, parseNotebook, PLUGIN_FORMATS } from "./parse";
export { createNotebookRenderer } from "./render";

/**
 * 笔记本插件：IPYNB 交互式笔记本只读预览（Markdown、代码高亮与输出）
 */
export const notebookPlugin: OpenLoomFileViewerPlugin<NotebookDoc> = {
  name: "notebook",
  formats: PLUGIN_FORMATS,
  description: "交互式笔记本只读预览：Markdown、代码高亮与单元格输出",
  detect: (buf, hint) => detectNotebook(buf, hint),
  parse: (buf, ctx) => parseNotebook(buf, ctx),
  createRenderer: (doc, host) => createNotebookRenderer(doc, host),
  createWorker(): Worker {
    // 拼接路径避免打包器把 worker.js 当作静态资源重写；运行时解析到与 index.js 同目录的 worker.js
    const workerUrl = new URL("./work" + "er.js", import.meta.url).href;
    // 源码直连开发态（import.meta.url 指向 .ts）由 Vite dev 以 ESM 提供，需要 module worker；
    // 发布产物的 worker.js 是自包含经典脚本，用经典 Worker 覆盖更老浏览器。
    if (/\.tsx?(\?|$)/.test(import.meta.url)) return new Worker(workerUrl, { type: "module" });
    return new Worker(workerUrl);
  }
};

export default notebookPlugin;
