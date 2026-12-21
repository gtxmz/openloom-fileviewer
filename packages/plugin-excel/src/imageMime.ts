import { sniffImageMime } from "@open-loom.com/fileviewer-core";

/**
 * 识别图片 MIME：优先使用 core 的 sniffImageMime（png/jpeg/gif/bmp/webp/tiff/svg 及 EMF/WMF）。
 * EMF/WMF 在本插件内再做一层魔数兜底（core 尚未内置时也能识别，core 支持后以其结果为准）。
 */
export function detectImageMime(data: Uint8Array): string | null {
  const mime = sniffImageMime(data);
  if (mime) return mime;
  // EMF：EMR_HEADER 的 iType=1（前 4 字节 01 00 00 00）+ 偏移 40 处的 " EMF" 签名
  if (
    data.length >= 44 &&
    data[0] === 0x01 &&
    data[1] === 0x00 &&
    data[2] === 0x00 &&
    data[3] === 0x00 &&
    data[40] === 0x20 &&
    data[41] === 0x45 &&
    data[42] === 0x4d &&
    data[43] === 0x46
  ) {
    return "image/x-emf";
  }
  // WMF：可放置（placeable）头魔数 D7 CD C6 9A
  if (data.length >= 4 && data[0] === 0xd7 && data[1] === 0xcd && data[2] === 0xc6 && data[3] === 0x9a) {
    return "image/x-wmf";
  }
  // WMF：标准文件头（类型 1=内存 / 2=磁盘 + 头长 9 + 版本 0x0100 或 0x0300）
  if (
    data.length >= 6 &&
    (data[0] === 0x01 || data[0] === 0x02) &&
    data[1] === 0x00 &&
    data[2] === 0x09 &&
    data[3] === 0x00 &&
    data[4] === 0x00 &&
    (data[5] === 0x01 || data[5] === 0x03)
  ) {
    return "image/x-wmf";
  }
  return null;
}
