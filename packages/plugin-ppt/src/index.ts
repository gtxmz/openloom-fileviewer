import type { OpenLoomFileViewerPlugin } from "@open-loom.com/fileviewer-core";
import type { SlideDeckDoc } from "./model";
import { detectSlide, parseDeck } from "./parse";
import { createSlideRenderer } from "./render";

export * from "./model";
export { detectSlide, parseDeck } from "./parse";
export { parsePptx } from "./pptx/parse";
export { parsePpt, pptInternals } from "./ppt/parse";
export { createSlideRenderer } from "./render";

/**
 * 幻灯片插件：pptx / ppt 及其宏、模板、放映变体只读预览
 */
export const slidePlugin: OpenLoomFileViewerPlugin<SlideDeckDoc> = {
  name: "slide",
  formats: ["pptx", "ppt", "pptm", "potm", "potx", "ppsx", "pps"],
  description: "PowerPoint 演示文稿只读预览",
  sparseContainers: ["zip"],
  detect: (buf, hint) => detectSlide(buf, hint),
  parse: (buf, ctx) => parseDeck(buf, ctx),
  createRenderer: (doc, host) => createSlideRenderer(doc, host),
  createWorker(): Worker {
    // 拼接路径避免打包器把 worker.js 当作静态资源重写；运行时解析到与 index.js 同目录的 worker.js
    const workerUrl = new URL("./work" + "er.js", import.meta.url).href;
    // 构建产物的 worker.js 是自包含经典脚本（IIFE），用经典 Worker 加载以覆盖更老浏览器；
    // 源码直连开发态（import.meta.url 指向 .ts）由 Vite dev 以 ESM 提供，需要 module worker。
    if (/\.tsx?(\?|$)/.test(import.meta.url)) return new Worker(workerUrl, { type: "module" });
    return new Worker(workerUrl);
  }
};

export default slidePlugin;
