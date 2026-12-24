import type { OpenLoomFileViewerPlugin } from "@open-loom.com/fileviewer-core";
import type { CadDoc } from "./model";
import { PLUGIN_FORMATS, detectCad, parseCad } from "./parse";
import { createCadRenderer } from "./render";

export * from "./model";
export { PLUGIN_FORMATS, detectCad, parseCad } from "./parse";
export { createCadRenderer } from "./render";
export { parseDxf, detectDxf, cleanMText, ocsMatrix } from "./dxf";
export { parseDwg, detectDwg } from "./dwg";
export { aciToRgb } from "./aci";

/** CAD 图纸插件：DXF / DWG 二维矢量图纸只读预览（自研解析 + Canvas 交互查看） */
export const cadPlugin: OpenLoomFileViewerPlugin<CadDoc> = {
  name: "cad",
  formats: PLUGIN_FORMATS,
  description: "CAD 二维图纸只读预览（DXF / DWG 矢量解析与缩放平移）",
  detect: (buf, hint) => detectCad(buf, hint),
  parse: (buf, ctx) => parseCad(buf, ctx),
  createRenderer: (doc, host) => createCadRenderer(doc, host),
  createWorker(): Worker {
    // 拼接路径避免打包器把 worker.js 当作静态资源重写；运行时解析到与 index.js 同目录的 worker.js
    const workerUrl = new URL("./work" + "er.js", import.meta.url).href;
    if (/\.tsx?(\?|$)/.test(import.meta.url)) return new Worker(workerUrl, { type: "module" });
    return new Worker(workerUrl);
  }
};

export default cadPlugin;
