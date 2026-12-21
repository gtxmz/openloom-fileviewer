import type { OpenLoomFileViewerPlugin } from "@open-loom.com/fileviewer-core";
import type { ImageDoc } from "./model";
import { detectImage, parseImage, PLUGIN_FORMATS } from "./parse";
import { createImageRenderer } from "./render";

export * from "./model";
export { detectImage, parseImage, PLUGIN_FORMATS } from "./parse";
export { createImageRenderer } from "./render";

/**
 * 图片插件：独立图片文件（png / jpeg / gif / bmp / webp / svg / ico / tiff / emf / wmf / pict / avif）只读预览
 */
export const imagePlugin: OpenLoomFileViewerPlugin<ImageDoc> = {
  name: "image",
  formats: PLUGIN_FORMATS,
  description: "图片文件只读预览",
  detect: (buf, hint) => detectImage(buf, hint),
  parse: (buf, ctx) => parseImage(buf, ctx),
  createRenderer: (doc, host) => createImageRenderer(doc, host),
  createWorker(): Worker {
    // 拼接路径避免打包器把 worker.js 当作静态资源重写；运行时解析到与 index.js 同目录的 worker.js
    const workerUrl = new URL("./work" + "er.js", import.meta.url).href;
    if (/\.tsx?(\?|$)/.test(import.meta.url)) return new Worker(workerUrl, { type: "module" });
    return new Worker(workerUrl);
  }
};

export default imagePlugin;
