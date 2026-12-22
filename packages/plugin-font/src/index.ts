import type { OpenLoomFileViewerPlugin } from "@open-loom.com/fileviewer-core";
import type { FontDoc } from "./model";
import { detectFont, parseFont, PLUGIN_FORMATS } from "./parse";
import { createFontRenderer } from "./render";

export * from "./model";
export { detectFont, parseFont, PLUGIN_FORMATS } from "./parse";
export { createFontRenderer } from "./render";

/**
 * 字体插件：字体文件信息（元数据 / 字符覆盖）与字体渲染预览
 */
export const fontPlugin: OpenLoomFileViewerPlugin<FontDoc> = {
  name: "font",
  formats: PLUGIN_FORMATS,
  description: "字体文件信息与字符预览",
  detect: (buf, hint) => detectFont(buf, hint),
  parse: (buf, ctx) => parseFont(buf, ctx),
  createRenderer: (doc, host) => createFontRenderer(doc, host),
  createWorker(): Worker {
    // 拼接路径避免打包器把 worker.js 当作静态资源重写；运行时解析到与 index.js 同目录的 worker.js
    const workerUrl = new URL("./work" + "er.js", import.meta.url).href;
    // 源码直连开发态（import.meta.url 指向 .ts）由 Vite dev 以 ESM 提供，需要 module worker；
    // 发布产物的 worker.js 是自包含经典脚本，用经典 Worker 覆盖更老浏览器。
    if (/\.tsx?(\?|$)/.test(import.meta.url)) return new Worker(workerUrl, { type: "module" });
    return new Worker(workerUrl);
  }
};

export default fontPlugin;
