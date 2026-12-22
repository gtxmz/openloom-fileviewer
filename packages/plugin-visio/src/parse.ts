/**
 * Visio 插件入口逻辑：detect 识别 VSDX 族（ZIP+OPC）与旧版 VSD 族（CFB），parse 分发解析。
 * 旧版二进制仅识别并返回带 notice 的占位模型，引导用户在 Visio 中另存为 .vsdx。
 */
import {
  CfbReader,
  OpenLoomFileViewerError,
  ZipArchive,
  isCfb,
  isZipMagic,
  type DetectHint,
  type ParseContext
} from "@open-loom.com/fileviewer-core";
import type { VisioDoc } from "./model";
import { parseVsdx } from "./vsdx/parse";

/** VSDX 族（OPC 包）扩展名；旧版二进制 vsd/vss/vst 不列入 formats，仅识别 + 提示另存 */
export const PLUGIN_FORMATS = ["vsdx", "vsdm", "vssx", "vssm", "vstx", "vstm"] as const;

const LEGACY_FORMATS = new Set(["vsd", "vss", "vst", "vdw"]);

const LEGACY_NOTICE =
  "暂不支持旧版 Visio 二进制格式（.vsd / .vss / .vst）预览，请在 Microsoft Visio 中另存为 .vsdx 后重试。";

function normalizeFormat(hint: string | undefined): string {
  const f = (hint ?? "").toLowerCase().replace(/^\./, "");
  if ((PLUGIN_FORMATS as readonly string[]).includes(f)) return f;
  return "vsdx";
}

function isLegacyFormat(ext: string | undefined): boolean {
  return !!ext && LEGACY_FORMATS.has(ext.toLowerCase().replace(/^\./, ""));
}

function isAllFormat(ext: string | undefined): boolean {
  if (!ext) return false;
  const e = ext.toLowerCase().replace(/^\./, "");
  return (PLUGIN_FORMATS as readonly string[]).includes(e) || LEGACY_FORMATS.has(e);
}

function looksLikeVisioZipNames(names: readonly string[]): boolean {
  for (const n of names) {
    const lower = n.replace(/\\/g, "/").toLowerCase();
    if (lower === "visio/document.xml") return true;
  }
  return false;
}

function hasVisioEntries(names: readonly string[]): boolean {
  for (const n of names) {
    const lower = n.replace(/\\/g, "/").toLowerCase();
    if (lower === "visio/document.xml" || lower.startsWith("visio/")) return true;
  }
  return false;
}

/**
 * 探测权重：
 * - ZIP 内含 visio/document.xml（或 visio/ 部件）→ 100
 * - CFB 含 VisioDocument 流 → 100（旧版 .vsd 族，parse 返回另存提示）
 * - 扩展名兜底 → 1
 */
export function detectVisio(buf: ArrayBuffer, hint: DetectHint = {}): number {
  try {
    if (hint.entries) {
      if (hint.container === "zip") {
        const names = hint.entries;
        if (looksLikeVisioZipNames(names) || hasVisioEntries(names)) return 100;
        return isAllFormat(hint.ext) ? 1 : 0;
      }
      if (hint.container === "ole2") {
        const lower = hint.entries.map(n => n.toLowerCase());
        if (lower.includes("visiodocument")) return 100;
        return isLegacyFormat(hint.ext) ? 1 : 0;
      }
    }
    const bytes = new Uint8Array(buf);
    if (bytes.length > 0) {
      if (isZipMagic(bytes)) {
        try {
          const zip = new ZipArchive(buf);
          const names = zip.names();
          if (looksLikeVisioZipNames(names)) return 100;
          if (names.some(n => n.replace(/\\/g, "/").toLowerCase().startsWith("visio/"))) return 100;
        } catch {
          // 损坏的 ZIP：若扩展名是 Visio 则走扩展名兜底由解析阶段报错
        }
      } else if (isCfb(bytes)) {
        try {
          const cfb = new CfbReader(buf);
          if (cfb.has("VisioDocument")) return 100;
        } catch {
          // 损坏的 CFB：交由扩展名兜底
        }
      }
    }
    if (isAllFormat(hint.ext)) return 1;
    return 0;
  } catch {
    return 0;
  }
}

/** 解析 Visio 文档：VSDX 族返回完整页面模型；旧版 CFB 返回带 notice 的占位模型 */
export async function parseVisio(buf: ArrayBuffer, ctx: ParseContext): Promise<VisioDoc> {
  ctx.throwIfAborted();
  const formatHint = ctx.format?.toLowerCase().replace(/^\./, "");
  const bytes = new Uint8Array(buf);
  if (bytes.length === 0 && !ctx.zip) {
    throw new OpenLoomFileViewerError("CORRUPT", "Visio 文件内容为空");
  }

  if (ctx.zip) {
    return parseVsdx({ zip: ctx.zip, ctx, format: normalizeFormat(formatHint) });
  }

  if (isZipMagic(bytes)) {
    let zip: ZipArchive;
    try {
      zip = new ZipArchive(buf, ctx.limits);
    } catch (e) {
      if (e instanceof OpenLoomFileViewerError) throw e;
      throw new OpenLoomFileViewerError("CORRUPT", "Visio 文件 ZIP 容器损坏");
    }
    const docEntry = zip.entries.find(e => e.name.replace(/\\/g, "/").toLowerCase() === "visio/document.xml");
    if (docEntry && docEntry.encrypted) {
      throw new OpenLoomFileViewerError("ENCRYPTED", "Visio 文档已加密，暂不支持预览");
    }
    return parseVsdx({ zip, ctx, format: normalizeFormat(formatHint) });
  }

  if (isCfb(bytes)) {
    let cfb: CfbReader;
    try {
      cfb = new CfbReader(buf, ctx.limits);
    } catch (e) {
      if (e instanceof OpenLoomFileViewerError) throw e;
      throw new OpenLoomFileViewerError("CORRUPT", "Visio 文件 OLE2 容器损坏");
    }
    const names = cfb.streamNames().map(n => n.toLowerCase());
    if (names.includes("encryptedpackage") || names.includes("encryptioninfo")) {
      throw new OpenLoomFileViewerError("ENCRYPTED", "Visio 文档已加密，暂不支持预览");
    }
    if (!cfb.has("VisioDocument")) {
      throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "不是受支持的 Visio 文档");
    }
    const fmt = isLegacyFormat(formatHint) ? (formatHint as string) : "vsd";
    return {
      format: fmt,
      pageCount: 0,
      pages: [],
      images: {},
      notice: LEGACY_NOTICE
    };
  }

  throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "不是受支持的 Visio 文档");
}
