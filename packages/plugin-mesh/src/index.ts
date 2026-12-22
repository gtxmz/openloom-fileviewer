import type { OpenLoomFileViewerPlugin } from "@open-loom.com/fileviewer-core";
import type { MeshDoc } from "./model";
import { detectMesh, parseMesh, PLUGIN_FORMATS } from "./parse";
import { createMeshRenderer } from "./render";

export * from "./model";
export { detectMesh, parseMesh, PLUGIN_FORMATS } from "./parse";
export { createMeshRenderer } from "./render";

/**
 * 三维模型插件：独立模型文件只读预览（Worker 解析几何 + 主线程 WebGL 交互渲染）
 */
export const meshPlugin: OpenLoomFileViewerPlugin<MeshDoc> = {
  name: "mesh",
  formats: PLUGIN_FORMATS,
  description: "三维模型只读预览（几何解析与 WebGL 交互查看）",
  detect: (buf, hint) => detectMesh(buf, hint),
  parse: (buf, ctx) => parseMesh(buf, ctx),
  createRenderer: (doc, host) => createMeshRenderer(doc, host),
  createWorker(): Worker {
    // 拼接路径避免打包器把 worker.js 当作静态资源重写；运行时解析到与 index.js 同目录的 worker.js
    const workerUrl = new URL("./work" + "er.js", import.meta.url).href;
    if (/\.tsx?(\?|$)/.test(import.meta.url)) return new Worker(workerUrl, { type: "module" });
    return new Worker(workerUrl);
  }
};

export default meshPlugin;
