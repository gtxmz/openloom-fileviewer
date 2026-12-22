import type { OpenLoomFileViewerPlugin } from "@open-loom.com/fileviewer-core";
import type { DicomDoc } from "./model";
import { detectDicom, parseDicom, PLUGIN_FORMATS } from "./parse";
import { createDicomRenderer } from "./render";

export * from "./model";
export { detectDicom, parseDicom, PLUGIN_FORMATS } from "./parse";
export { createDicomRenderer } from "./render";

/**
 * 医疗影像插件：医疗数位影像只读预览（元数据标签 + Canvas 像素渲染 + 窗宽窗位）
 */
export const dicomPlugin: OpenLoomFileViewerPlugin<DicomDoc> = {
  name: "dicom",
  formats: PLUGIN_FORMATS,
  description: "医疗数位影像只读预览",
  detect: (buf, hint) => detectDicom(buf, hint),
  parse: (buf, ctx) => parseDicom(buf, ctx),
  createRenderer: (doc, host) => createDicomRenderer(doc, host),
  createWorker(): Worker {
    // 拼接路径避免打包器把 worker.js 当作静态资源重写；运行时解析到与 index.js 同目录的 worker.js
    const workerUrl = new URL("./work" + "er.js", import.meta.url).href;
    // 源码直连开发态（import.meta.url 指向 .ts）由 Vite dev 以 ESM 提供，需要 module worker；
    // 发布产物的 worker.js 是自包含经典脚本，用经典 Worker 覆盖更老浏览器。
    if (/\.tsx?(\?|$)/.test(import.meta.url)) return new Worker(workerUrl, { type: "module" });
    return new Worker(workerUrl);
  }
};

export default dicomPlugin;
