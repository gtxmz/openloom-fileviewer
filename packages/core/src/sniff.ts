import { isZipMagic, ZipArchive } from "./io/zip";
import { CfbReader, isCfb } from "./io/cfb";
import { toOpenLoomFileViewerError } from "./errors";

export type ContainerKind = "zip" | "ole2" | "unknown";

export interface SniffResult {
  container: ContainerKind;
  /** CFB 中存在 EncryptedPackage/EncryptionInfo（加密的 OOXML） */
  encrypted: boolean;
  /** ZIP 条目名 / CFB 目录条目名（供错误信息与调试） */
  entries: string[];
}

/**
 * 容器级嗅探：只判断 ZIP / OLE2 / 未知，不含任何具体格式知识；
 * 具体格式由插件 detect 决定。魔数命中但结构损坏时抛 CORRUPT，超限时抛 LIMIT_EXCEEDED。
 */
export function sniffContainer(buf: ArrayBuffer | Uint8Array): SniffResult {
  if (isZipMagic(buf)) {
    try {
      const zip = new ZipArchive(buf);
      return { container: "zip", encrypted: false, entries: zip.names() };
    } catch (err) {
      throw toOpenLoomFileViewerError(err, "CORRUPT");
    }
  }
  if (isCfb(buf)) {
    try {
      const cfb = new CfbReader(buf);
      const names = cfb.streamNames();
      const lower = names.map(n => n.toLowerCase());
      const encrypted = lower.includes("encryptedpackage") || lower.includes("encryptioninfo");
      return { container: "ole2", encrypted, entries: names };
    } catch (err) {
      throw toOpenLoomFileViewerError(err, "CORRUPT");
    }
  }
  return { container: "unknown", encrypted: false, entries: [] };
}
