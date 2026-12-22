import type { OpenLoomFileViewerPlugin } from "@open-loom.com/fileviewer-core";
import type { PdfDoc } from "./model";
import { detectPdf, parsePdf } from "./parse";
import { createPdfRenderer } from "./render";

export * from "./model";
export { detectPdf, parsePdf } from "./parse";
export { createPdfRenderer } from "./render";

/** PDF 插件：PDF 文档只读预览（自研解析与 Canvas 渲染） */
export const pdfPlugin: OpenLoomFileViewerPlugin<PdfDoc> = {
  name: "pdf",
  formats: ["pdf", "ai"],
  description: "PDF 文档只读预览（页面、文本、矢量图形、图像、渐变）",
  detect: (buf, hint) => detectPdf(buf, hint),
  parse: (buf, ctx) => parsePdf(buf, ctx),
  createRenderer: (doc, host) => createPdfRenderer(doc, host),
  createWorker(): Worker {
    // 拼接路径避免打包器把 worker.js 当作静态资源重写；运行时解析到与 index.js 同目录的 worker.js
    const workerUrl = new URL("./work" + "er.js", import.meta.url).href;
    if (/\.tsx?(\?|$)/.test(import.meta.url)) return new Worker(workerUrl, { type: "module" });
    return new Worker(workerUrl);
  }
};

export default pdfPlugin;
