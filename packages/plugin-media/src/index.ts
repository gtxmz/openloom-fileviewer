import type { OpenLoomFileViewerPlugin } from "@open-loom.com/fileviewer-core";
import type { MediaDoc } from "./model";
import { detectMedia, parseMedia, PLUGIN_FORMATS } from "./parse";
import { createMediaRenderer } from "./render";

export * from "./model";
export { detectMedia, parseMedia, PLUGIN_FORMATS } from "./parse";
export { createMediaRenderer } from "./render";

/**
 * 媒体插件：音频与视频文件只读播放预览（使用浏览器原生媒体元素，不自动播放）
 */
export const mediaPlugin: OpenLoomFileViewerPlugin<MediaDoc> = {
  name: "media",
  formats: PLUGIN_FORMATS,
  description: "音频与视频文件只读播放",
  detect: (buf, hint) => detectMedia(buf, hint),
  parse: (buf, ctx) => parseMedia(buf, ctx),
  createRenderer: (doc, host) => createMediaRenderer(doc, host),
  createWorker(): Worker {
    // 拼接路径避免打包器把 worker.js 当作静态资源重写；运行时解析到与 index.js 同目录的 worker.js
    const workerUrl = new URL("./work" + "er.js", import.meta.url).href;
    // 源码直连开发态（import.meta.url 指向 .ts）由 Vite dev 以 ESM 提供，需要 module worker；
    // 发布产物的 worker.js 是自包含经典脚本，用经典 Worker 覆盖更老浏览器。
    if (/\.tsx?(\?|$)/.test(import.meta.url)) return new Worker(workerUrl, { type: "module" });
    return new Worker(workerUrl);
  }
};

export default mediaPlugin;
