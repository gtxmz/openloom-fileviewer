import { createExtractorFromData, type Extractor } from "node-unrar-js";
import { OpenLoomFileViewerError, type ParseContext } from "@open-loom.com/fileviewer-core";
import { UNRAR_WASM_BASE64 } from "./unrar-wasm";

export type RarExtractor = Extractor<Uint8Array>;

export interface RarEntryInfo {
  name: string;
  isDir: boolean;
  size: number;
  compressedSize: number;
  encrypted: boolean;
}

export interface RarLimits {
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
}

export interface RarExtractState {
  total: number;
}

let cachedWasm: ArrayBuffer | null = null;

function decodeBase64(text: string): Uint8Array {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function getUnrarWasm(): ArrayBuffer {
  if (!cachedWasm) {
    const bytes = decodeBase64(UNRAR_WASM_BASE64);
    cachedWasm = bytes.buffer as ArrayBuffer;
  }
  return cachedWasm;
}

/** 复制出精确长度的 ArrayBuffer（node-unrar-js 要求 data 为 ArrayBuffer） */
export function exactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function toRarError(err: unknown, fallback: string): OpenLoomFileViewerError {
  if (err instanceof OpenLoomFileViewerError) return err;
  const message = err instanceof Error && err.message ? err.message : "";
  if (/ERAR_MISSING_PASSWORD|ERAR_BAD_PASSWORD|password/i.test(message)) {
    return new OpenLoomFileViewerError("ENCRYPTED", "RAR 条目已加密，暂不支持预览", { cause: err });
  }
  return new OpenLoomFileViewerError("CORRUPT", message ? `${fallback}：${message}` : fallback, { cause: err });
}

export async function openRarArchive(data: ArrayBuffer): Promise<RarExtractor> {
  try {
    return await createExtractorFromData({ data, wasmBinary: getUnrarWasm() });
  } catch (err) {
    throw toRarError(err, "RAR 压缩包无法解析或已损坏");
  }
}

/** 读取 RAR 条目列表；分卷/头部加密不支持，条目数超限抛错（单条目大小不在列目录阶段限制，抽取时校验） */
export function listRarEntries(
  extractor: RarExtractor,
  limits: RarLimits,
  ctx?: Pick<ParseContext, "throwIfAborted">
): RarEntryInfo[] {
  const entries: RarEntryInfo[] = [];
  let limitError: OpenLoomFileViewerError | null = null;
  try {
    const list = extractor.getFileList();
    const arcFlags = list.arcHeader?.flags;
    if (arcFlags?.volume) throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "暂不支持分卷 RAR 压缩包");
    if (arcFlags?.headerEncrypted) throw new OpenLoomFileViewerError("ENCRYPTED", "RAR 压缩包已加密，暂不支持预览");
    // 完整遍历迭代器（提前中断会遗留 unrar 内部归档资源），超限只记录错误，结束后统一抛出
    for (const h of list.fileHeaders) {
      ctx?.throwIfAborted?.();
      if (limitError) continue;
      const isDir = !!h.flags.directory || /[\\/]$/.test(h.name);
      const size = isDir ? 0 : Math.max(0, h.unpSize);
      entries.push({
        name: h.name,
        isDir,
        size,
        compressedSize: Math.max(0, h.packSize),
        encrypted: !!h.flags.encrypted
      });
      if (entries.length > limits.maxEntries) {
        limitError = new OpenLoomFileViewerError("LIMIT_EXCEEDED", `压缩包条目数超过上限（${limits.maxEntries}）`);
      }
    }
  } catch (err) {
    throw toRarError(err, "RAR 压缩包目录读取失败");
  }
  if (limitError) throw limitError;
  return entries;
}

/** 按条目名抽取单个文件（精确名称匹配）；必须完整消费迭代器 */
export function extractRarEntry(
  extractor: RarExtractor,
  name: string,
  limits: RarLimits,
  state: RarExtractState
): Uint8Array {
  let data: Uint8Array | undefined;
  try {
    const result = extractor.extract({ files: [name] });
    for (const file of result.files) {
      if (!data && file.extraction) data = file.extraction;
    }
  } catch (err) {
    throw toRarError(err, "RAR 条目解压失败");
  }
  if (!data) throw new OpenLoomFileViewerError("CORRUPT", `RAR 压缩包中缺少条目：${name}`);
  if (data.byteLength > limits.maxEntryBytes) {
    throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", `RAR 条目 ${name} 解压后大小超过上限`);
  }
  state.total += data.byteLength;
  if (state.total > limits.maxTotalBytes) {
    throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", "RAR 累计解压大小超过上限");
  }
  return data;
}
