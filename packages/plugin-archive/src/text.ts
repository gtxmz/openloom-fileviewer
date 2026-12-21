let gbkDecoder: TextDecoder | null | undefined;

/** 解码条目名称字节：优先严格 UTF-8，失败时回退 GBK（旧压缩工具常见），最后宽松 UTF-8 */
export function decodeEntryName(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    if (gbkDecoder === undefined) {
      try {
        gbkDecoder = new TextDecoder("gbk");
      } catch {
        gbkDecoder = null;
      }
    }
    if (gbkDecoder) {
      try {
        return gbkDecoder.decode(bytes);
      } catch {
        /* ignore */
      }
    }
    return new TextDecoder("utf-8").decode(bytes);
  }
}
