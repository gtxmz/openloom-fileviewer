import { CfbReader, OpenLoomFileViewerError, ZipArchive, isCfb, isZipMagic, type ParseContext } from "@open-loom.com/fileviewer-core";
import { parseXls } from "./xls/parse";
import { parseXlsx } from "./xlsx/parse";
import type { WorkbookDoc } from "./model";

/** 内容嗅探：ZIP 内含 xl/workbook.xml 或 OLE2 内含 Workbook/Book 流时返回 100 */
export function detectSheet(buf: ArrayBuffer): number {
  try {
    if (isZipMagic(buf)) {
      const zip = new ZipArchive(buf);
      if (zip.has("xl/workbook.xml") || zip.has("xl/workbook.bin")) return 100;
      return 0;
    }
    if (isCfb(buf)) {
      const cfb = new CfbReader(buf);
      if (cfb.has("Workbook") || cfb.has("Book")) return 100;
      return 0;
    }
  } catch {
    // 结构损坏的容器交由嗅探层处理，不在这里决定
  }
  return 0;
}

/** 解析 xlsx / xls 工作簿（内部按容器分发） */
export function parseWorkbook(buf: ArrayBuffer, ctx: ParseContext): WorkbookDoc {
  ctx.throwIfAborted();
  ctx.progress(0, "读取工作簿");
  if (isZipMagic(buf)) {
    const zip = new ZipArchive(buf, ctx.limits);
    if (zip.has("xl/workbook.xml")) return parseXlsx(zip, ctx);
  }
  if (isCfb(buf)) {
    const cfb = new CfbReader(buf, ctx.limits);
    if (cfb.has("Workbook") || cfb.has("Book")) return parseXls(cfb, ctx);
  }
  throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "不是受支持的 Excel 工作簿（xlsx / xls）");
}
