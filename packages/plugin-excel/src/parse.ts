import {
  CfbReader,
  OpenLoomFileViewerError,
  ZipArchive,
  detectTextEncoding,
  isCfb,
  isZipMagic,
  type DetectHint,
  type ParseContext
} from "@open-loom.com/fileviewer-core";
import { detectCsv, parseCsv } from "./csv/parse";
import { parseXls } from "./xls/parse";
import { parseXlsx } from "./xlsx/parse";
import type { WorkbookDoc } from "./model";

/** 内容嗅探：ZIP 内含 xl/workbook.xml、OLE2 内含 Workbook/Book 流或 CSV 扩展名文本 */
export function detectSheet(buf: ArrayBuffer, hint?: DetectHint): number {
  try {
    if (hint?.entries) {
      if (hint.container === "zip" && hint.entries.includes("xl/workbook.xml")) return 100;
      if (hint.container === "ole2" && (hint.entries.includes("Workbook") || hint.entries.includes("Book"))) return 100;
      return 0;
    }
    if (isZipMagic(buf)) {
      const zip = new ZipArchive(buf);
      // xlsb 为二进制工作簿（xl/workbook.bin），当前无解析器，不在此抢占，交给归档插件按 ZIP 浏览
      if (zip.has("xl/workbook.xml")) return 100;
      return 0;
    }
    if (isCfb(buf)) {
      const cfb = new CfbReader(buf);
      if (cfb.has("Workbook") || cfb.has("Book")) return 100;
      return 0;
    }
    return detectCsv(buf, hint);
  } catch {
    // 结构损坏的容器交由嗅探层处理，不在这里决定
    return 0;
  }
}

/** 解析 xlsx / xls / csv 工作簿（内部按格式分发） */
export function parseWorkbook(buf: ArrayBuffer, ctx: ParseContext): WorkbookDoc {
  ctx.throwIfAborted();
  ctx.progress(0, "读取工作簿");
  if (ctx.zip) {
    if (ctx.zip.has("xl/workbook.xml")) return parseXlsx(ctx.zip, ctx);
    if (ctx.zip.has("xl/workbook.bin")) {
      throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "xlsb 二进制工作簿暂不支持预览");
    }
  } else if (isZipMagic(buf)) {
    const zip = new ZipArchive(buf, ctx.limits);
    if (zip.has("xl/workbook.xml")) return parseXlsx(zip, ctx);
    if (zip.has("xl/workbook.bin")) {
      throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "xlsb 二进制工作簿暂不支持预览");
    }
  }
  if (isCfb(buf)) {
    const cfb = new CfbReader(buf, ctx.limits);
    if (cfb.has("Workbook") || cfb.has("Book")) return parseXls(cfb, ctx);
  }
  if (!ctx.zip && !isZipMagic(buf) && !isCfb(buf) && detectTextEncoding(new Uint8Array(buf)).isText) {
    return parseCsv(buf, ctx);
  }
  throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "不是受支持的 Excel 工作簿（xlsx / xls / csv）");
}
