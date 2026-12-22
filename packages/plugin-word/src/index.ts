import type { OpenLoomFileViewerPlugin } from "@open-loom.com/fileviewer-core";
import type { DocDocument } from "./model";
import { detectWord, parseDocument } from "./parse";
import { createWordRenderer } from "./render";

export * from "./model";
export { detectWord, parseDocument } from "./parse";
export { parseDocx } from "./docx/parse";
export { parseDoc } from "./doc/parse";
export { isRtf, parseRtf } from "./rtf/parse";
export { layoutDocument } from "./layout";
export type {
  TextStyleSpec,
  LayoutRectItem,
  LayoutTextItem,
  LayoutImageItem,
  LayoutItem,
  PageLayout,
  WordLayoutResult
} from "./layout";
export { createWordRenderer } from "./render";

/**
 * 文档插件：docx / doc / rtf 及其宏、模板变体只读预览
 */
export const wordPlugin: OpenLoomFileViewerPlugin<DocDocument> = {
  name: "word",
  formats: ["docx", "doc", "rtf", "docm", "dotx", "dotm"],
  description: "Word 文档只读预览（分页 DOM 渲染，文字可选中复制）",
  sparseContainers: ["zip"],
  detect: (buf, hint) => {
    const score = detectWord(buf, hint);
    if (score > 0) return score;
    return hint && hint.ext && hint.ext.toLowerCase() === "rtf" ? 60 : 0;
  },
  parse: (buf, ctx) => parseDocument(buf, ctx),
  createRenderer: (doc, host) => createWordRenderer(doc, host),
  createWorker(): Worker {
    // 拼接路径避免打包器把 worker.js 当作静态资源重写；运行时解析到与 index.js 同目录的 worker.js
    const workerUrl = new URL("./work" + "er.js", import.meta.url).href;
    // 构建产物的 worker.js 是自包含经典脚本（IIFE），用经典 Worker 加载以覆盖更老浏览器；
    // 源码直连开发态（import.meta.url 指向 .ts）由 Vite dev 以 ESM 提供，需要 module worker。
    if (/\.tsx?(\?|$)/.test(import.meta.url)) return new Worker(workerUrl, { type: "module" });
    return new Worker(workerUrl);
  }
};

export default wordPlugin;
