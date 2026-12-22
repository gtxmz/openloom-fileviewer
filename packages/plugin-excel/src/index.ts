import type { OpenLoomFileViewerPlugin } from "@open-loom.com/fileviewer-core";
import type { WorkbookDoc } from "./model";
import { detectSheet, parseWorkbook } from "./parse";
import { createSheetRenderer } from "./render";

export * from "./model";
export { detectSheet, parseWorkbook } from "./parse";
export { parseXlsx, decodeCellRef } from "./xlsx/parse";
export { parseXls } from "./xls/parse";
export { parseXlsb } from "./xlsb/parse";
export { detectCsv, parseCsv } from "./csv/parse";
export {
  formatCellValue,
  formatExcelDate,
  formatGeneral,
  builtinFormat,
  isDateFormat,
  splitSections
} from "./numfmt";
export { createSheetRenderer } from "./render";

/**
 * 表格插件：xlsx / xlsb / xls / csv 及其宏、模板变体只读预览
 */
export const sheetPlugin: OpenLoomFileViewerPlugin<WorkbookDoc> = {
  name: "sheet",
  formats: ["xlsx", "xlsb", "xls", "csv", "xlsm", "xltx", "xltm"],
  description: "Excel 工作簿只读预览",
  sparseContainers: ["zip"],
  detect: (buf, hint) => detectSheet(buf, hint),
  parse: (buf, ctx) => parseWorkbook(buf, ctx),
  createRenderer: (doc, host) => createSheetRenderer(doc, host),
  createWorker(): Worker {
    // 拼接路径避免打包器把 worker.js 当作静态资源重写；运行时解析到与 index.js 同目录的 worker.js
    const workerUrl = new URL("./work" + "er.js", import.meta.url).href;
    // 构建产物的 worker.js 是自包含经典脚本（IIFE），用经典 Worker 加载以覆盖更老浏览器；
    // 源码直连开发态（import.meta.url 指向 .ts）由 Vite dev 以 ESM 提供，需要 module worker。
    if (/\.tsx?(\?|$)/.test(import.meta.url)) return new Worker(workerUrl, { type: "module" });
    return new Worker(workerUrl);
  }
};

export default sheetPlugin;
