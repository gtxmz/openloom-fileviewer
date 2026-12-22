import { CfbReader, OpenLoomFileViewerError, ZipArchive, isCfb, isZipMagic, type DetectHint, type ParseContext } from "@open-loom.com/fileviewer-core";
import type { DocDocument } from "./model";
import { parseDoc } from "./doc/parse";
import { parseDocx } from "./docx/parse";
import { isRtf, parseRtf } from "./rtf/parse";

/** 内容嗅探：RTF 魔数返回 100；ZIP 内含 word/document.xml 或 OLE2 内含 WordDocument 流时返回 100 */
export function detectWord(buf: ArrayBuffer, hint?: DetectHint): number {
  try {
    if (hint?.entries) {
      if (hint.container === "zip" && hint.entries.includes("word/document.xml")) return 100;
      if (
        hint.container === "ole2" &&
        hint.entries.includes("WordDocument") &&
        !hint.entries.includes("EncryptedPackage") &&
        !hint.entries.includes("EncryptionInfo")
      ) {
        return 100;
      }
      return 0;
    }
    if (isRtf(buf)) return 100;
    if (isZipMagic(buf)) {
      const zip = new ZipArchive(buf);
      if (zip.has("word/document.xml")) return 100;
      return 0;
    }
    if (isCfb(buf)) {
      const cfb = new CfbReader(buf);
      if (cfb.has("EncryptedPackage") || cfb.has("EncryptionInfo")) return 0;
      if (cfb.has("WordDocument")) return 100;
      return 0;
    }
  } catch {
    // 结构损坏的容器交由嗅探层处理，不在这里决定
  }
  return 0;
}

/** 解析 docx / doc / rtf 文档（内部按格式分发） */
export function parseDocument(buf: ArrayBuffer, ctx: ParseContext): DocDocument {
  ctx.throwIfAborted();
  ctx.progress(0, "读取文档");
  if (ctx.zip && ctx.zip.has("word/document.xml")) return parseDocx(ctx.zip, ctx);
  if (isRtf(buf)) return parseRtf(buf, ctx);
  if (isZipMagic(buf)) {
    const zip = new ZipArchive(buf, ctx.limits);
    if (zip.has("word/document.xml")) return parseDocx(zip, ctx);
  }
  if (isCfb(buf)) {
    const cfb = new CfbReader(buf, ctx.limits);
    if (cfb.has("EncryptedPackage") || cfb.has("EncryptionInfo")) {
      throw new OpenLoomFileViewerError("ENCRYPTED", "文档已加密，无法预览");
    }
    if (cfb.has("WordDocument")) return parseDoc(buf, ctx);
  }
  throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "不是受支持的 Word 文档（docx / doc / rtf）");
}
