import { CfbReader, OpenLoomFileViewerError, ZipArchive, isCfb, isZipMagic, type DetectHint, type ParseContext } from "@open-loom.com/fileviewer-core";
import type { SlideDeckDoc } from "./model";
import { parsePpt } from "./ppt/parse";
import { parsePptx } from "./pptx/parse";

/** 内容嗅探：ZIP 内含 ppt/presentation.xml 或 OLE2 内含 PowerPoint Document 流时返回 100 */
export function detectSlide(buf: ArrayBuffer, hint?: DetectHint): number {
  try {
    if (hint?.entries) {
      if (hint.container === "zip" && hint.entries.includes("ppt/presentation.xml")) return 100;
      if (hint.container === "ole2" && hint.entries.includes("PowerPoint Document")) return 100;
      return 0;
    }
    if (isZipMagic(buf)) {
      const zip = new ZipArchive(buf);
      if (zip.has("ppt/presentation.xml")) return 100;
      return 0;
    }
    if (isCfb(buf)) {
      const cfb = new CfbReader(buf);
      if (cfb.has("PowerPoint Document")) return 100;
      return 0;
    }
  } catch {
    // 结构损坏的容器交由嗅探层处理，不在这里决定
  }
  return 0;
}

/** 解析 pptx / ppt 演示文稿（内部按容器分发） */
export function parseDeck(buf: ArrayBuffer, ctx: ParseContext): SlideDeckDoc {
  ctx.throwIfAborted();
  ctx.progress(0, "读取演示文稿");
  if (ctx.zip && ctx.zip.has("ppt/presentation.xml")) return parsePptx(ctx.zip, ctx);
  if (isZipMagic(buf)) {
    const zip = new ZipArchive(buf, ctx.limits);
    if (zip.has("ppt/presentation.xml")) return parsePptx(zip, ctx);
  }
  if (isCfb(buf)) {
    const cfb = new CfbReader(buf, ctx.limits);
    if (cfb.has("PowerPoint Document")) return parsePpt(cfb, ctx);
  }
  throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "不是受支持的 PowerPoint 演示文稿（pptx / ppt）");
}
