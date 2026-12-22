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
import { parseXlsb } from "./xlsb/parse";
import { findZipEntry, parseXlsx } from "./xlsx/parse";
import type { WorkbookDoc } from "./model";

function hasEntry(entries: readonly string[], target: string): boolean {
  const lower = target.toLowerCase();
  return entries.some(e => e.toLowerCase() === lower);
}

/** 内容嗅探：ZIP 内含 xl/workbook.xml 或 xl/workbook.bin、OLE2 内含 Workbook/Book 流或 CSV 扩展名文本 */
export function detectSheet(buf: ArrayBuffer, hint?: DetectHint): number {
  try {
    if (hint?.entries) {
      if (hint.container === "zip" && (hasEntry(hint.entries, "xl/workbook.xml") || hasEntry(hint.entries, "xl/workbook.bin"))) {
        return 100;
      }
      if (hint.container === "ole2" && (hint.entries.includes("Workbook") || hint.entries.includes("Book"))) return 100;
      return 0;
    }
    if (isZipMagic(buf)) {
      const zip = new ZipArchive(buf);
      if (findZipEntry(zip, "xl/workbook.xml") || findZipEntry(zip, "xl/workbook.bin")) return 100;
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

/** 解析 xlsx / xlsb / xls / csv 工作簿（内部按格式分发） */
export function parseWorkbook(buf: ArrayBuffer, ctx: ParseContext): WorkbookDoc {
  ctx.throwIfAborted();
  ctx.progress(0, "读取工作簿");
  if (ctx.zip) {
    if (findZipEntry(ctx.zip, "xl/workbook.xml")) return parseXlsx(ctx.zip, ctx);
    if (findZipEntry(ctx.zip, "xl/workbook.bin")) return parseXlsb(ctx.zip, ctx);
  } else if (isZipMagic(buf)) {
    const zip = new ZipArchive(buf, ctx.limits);
    if (findZipEntry(zip, "xl/workbook.xml")) return parseXlsx(zip, ctx);
    if (findZipEntry(zip, "xl/workbook.bin")) return parseXlsb(zip, ctx);
  }
  if (isCfb(buf)) {
    const cfb = new CfbReader(buf, ctx.limits);
    if (cfb.has("Workbook") || cfb.has("Book")) return parseXls(cfb, ctx);
  }
  if (!ctx.zip && !isZipMagic(buf) && !isCfb(buf) && detectTextEncoding(new Uint8Array(buf)).isText) {
    return parseCsv(buf, ctx);
  }
  throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "不是受支持的 Excel 工作簿（xlsx / xlsb / xls / csv）");
}
