import type { OpenLoomFileViewerPlugin } from "@open-loom.com/fileviewer-core";
import type { BinaryDoc } from "./model";
import { detectBinary, parseBinary, PLUGIN_FORMATS } from "./parse";
import { createBinaryRenderer } from "./render";

export * from "./model";
export { detectBinary, parseBinary, PLUGIN_FORMATS } from "./parse";
export { createBinaryRenderer } from "./render";

/**
 * 二进制插件：可执行文件与字节码头信息只读查看（文件头解析，不执行内容）
 */
export const binaryPlugin: OpenLoomFileViewerPlugin<BinaryDoc> = {
  name: "binary",
  formats: PLUGIN_FORMATS,
  description: "可执行文件与字节码头信息只读查看",
  detect: (buf, hint) => detectBinary(buf, hint),
  parse: (buf, ctx) => parseBinary(buf, ctx),
  createRenderer: (doc, host) => createBinaryRenderer(doc, host),
  createWorker(): Worker {
    // 拼接路径避免打包器把 worker.js 当作静态资源重写；运行时解析到与 index.js 同目录的 worker.js
    const workerUrl = new URL("./work" + "er.js", import.meta.url).href;
    // 源码直连开发态（import.meta.url 指向 .ts）由 Vite dev 以 ESM 提供，需要 module worker；
    // 发布产物的 worker.js 是自包含经典脚本，用经典 Worker 覆盖更老浏览器。
    if (/\.tsx?(\?|$)/.test(import.meta.url)) return new Worker(workerUrl, { type: "module" });
    return new Worker(workerUrl);
  }
};

export default binaryPlugin;
