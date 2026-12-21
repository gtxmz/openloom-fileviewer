/** 文本文件的编码类型 */
export type TextEncoding = "utf-8" | "utf-16le" | "utf-16be" | "gbk";

export interface TextDetection {
  isText: boolean;
  encoding: TextEncoding;
}

const SAMPLE_BYTES = 1024;

function startsWithBytes(bytes: Uint8Array, sig: readonly number[], offset = 0): boolean {
  if (offset < 0 || offset + sig.length > bytes.length) return false;
  for (let i = 0; i < sig.length; i++) {
    if (bytes[offset + i] !== sig[i]) return false;
  }
  return true;
}

function startsWithAscii(bytes: Uint8Array, text: string, offset = 0): boolean {
  if (offset < 0 || offset + text.length > bytes.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

const BINARY_MAGICS: readonly (readonly number[])[] = [
  [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], // PNG
  [0xff, 0xd8, 0xff], // JPEG
  [0x47, 0x49, 0x46, 0x38, 0x37, 0x61], // GIF87a
  [0x47, 0x49, 0x46, 0x38, 0x39, 0x61], // GIF89a
  [0x50, 0x4b, 0x03, 0x04], // ZIP local file
  [0x50, 0x4b, 0x05, 0x06], // ZIP empty archive
  [0x50, 0x4b, 0x07, 0x08], // ZIP spanned
  [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07], // RAR
  [0x1f, 0x8b], // GZIP
  [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c], // 7z
  [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00], // XZ
  [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], // OLE2 / CFB
  [0x7f, 0x45, 0x4c, 0x46], // ELF
  [0xd7, 0xcd, 0xc6, 0x9a], // placeable WMF
  [0xca, 0xfe, 0xba, 0xbe], // Java class / Mach-O fat
  [0xfe, 0xed, 0xfa, 0xce], // Mach-O 32
  [0xfe, 0xed, 0xfa, 0xcf], // Mach-O 64
  [0xce, 0xfa, 0xed, 0xfe], // Mach-O 32 reversed
  [0xcf, 0xfa, 0xed, 0xfe], // Mach-O 64 reversed
  [0x00, 0x61, 0x73, 0x6d] // WebAssembly
];

const BINARY_ASCII_MAGICS: readonly string[] = [
  "%PDF-",
  "Rar!\x1a\x07",
  "OggS",
  "fLaC",
  "RIFF",
  "ID3",
  "SQLite format 3\u0000",
  "8BPS",
  "wOFF",
  "wOF2"
];

function hasBinaryMagic(bytes: Uint8Array): boolean {
  for (const sig of BINARY_MAGICS) {
    if (startsWithBytes(bytes, sig)) return true;
  }
  for (const sig of BINARY_ASCII_MAGICS) {
    if (startsWithAscii(bytes, sig)) return true;
  }
  // BZip2: "BZh" + 块大小数字 1-9
  if (bytes.length >= 4 && startsWithAscii(bytes, "BZh") && bytes[3] >= 0x31 && bytes[3] <= 0x39) return true;
  // ISO BMFF（MP4 / AVIF / HEIF 等）：偏移 4 处为 "ftyp"
  if (bytes.length >= 12 && startsWithAscii(bytes, "ftyp", 4)) return true;
  // BMP：文件头 6-9 字节保留位固定为 0
  if (bytes.length >= 14 && startsWithAscii(bytes, "BM") && bytes[6] === 0 && bytes[7] === 0 && bytes[8] === 0 && bytes[9] === 0) {
    return true;
  }
  // TIFF：II*\0 / MM\0*（同时含 NUL，这里显式保留文件头判定）
  if (startsWithBytes(bytes, [0x49, 0x49, 0x2a, 0x00]) || startsWithBytes(bytes, [0x4d, 0x4d, 0x00, 0x2a])) return true;
  return false;
}

function isValidUtf8Prefix(sample: Uint8Array): boolean {
  let end = sample.length;
  // 采样可能截断在多字节字符中间：去掉末尾不完整序列，避免误判
  let i = end - 1;
  let continuation = 0;
  while (i >= 0 && continuation < 3 && (sample[i] & 0xc0) === 0x80) {
    i--;
    continuation++;
  }
  if (i >= 0) {
    const lead = sample[i];
    let need = 0;
    if ((lead & 0xe0) === 0xc0) need = 2;
    else if ((lead & 0xf0) === 0xe0) need = 3;
    else if ((lead & 0xf8) === 0xf0) need = 4;
    if (need > 0 && end - i < need) end = i;
  }
  if (end === 0) return true;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(sample.subarray(0, end));
    return true;
  } catch {
    return false;
  }
}

let gbkFatalDecoder: TextDecoder | null | undefined;
let gbkLooseDecoder: TextDecoder | null | undefined;

function getGbkDecoder(fatal: boolean): TextDecoder | null {
  if (fatal) {
    if (gbkFatalDecoder === undefined) {
      try {
        gbkFatalDecoder = new TextDecoder("gbk", { fatal: true });
      } catch {
        gbkFatalDecoder = null;
      }
    }
    return gbkFatalDecoder;
  }
  if (gbkLooseDecoder === undefined) {
    try {
      gbkLooseDecoder = new TextDecoder("gbk");
    } catch {
      gbkLooseDecoder = null;
    }
  }
  return gbkLooseDecoder;
}

function isValidGbkSample(sample: Uint8Array, truncated: boolean): boolean {
  let view = sample;
  if (truncated && view.length > 0) {
    const last = view[view.length - 1];
    if (last >= 0x81 && last <= 0xfe) view = view.subarray(0, view.length - 1);
  }
  if (view.length === 0) return true;
  const decoder = getGbkDecoder(true);
  if (!decoder) return false;
  try {
    const text = decoder.decode(view);
    return text.indexOf("\ufffd") < 0;
  } catch {
    return false;
  }
}

/**
 * 通过文件头魔数、前 1K 字节中的 NUL / 控制字节比例，以及 UTF-8 / GBK 合法性
 * 判断内容是否为文本，并给出解码编码。空文件按文本处理。
 */
export function detectTextEncoding(input: ArrayBuffer | Uint8Array): TextDetection {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length === 0) return { isText: true, encoding: "utf-8" };

  if (hasBinaryMagic(bytes)) return { isText: false, encoding: "utf-8" };

  // 带 BOM 的 UTF-16（其正常内容包含 NUL 高/低字节，需先于控制字节统计处理）
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return { isText: true, encoding: "utf-16le" };
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return { isText: true, encoding: "utf-16be" };

  const truncated = bytes.length > SAMPLE_BYTES;
  const sample = truncated ? bytes.subarray(0, SAMPLE_BYTES) : bytes;
  let controls = 0;
  for (let i = 0; i < sample.length; i++) {
    const b = sample[i];
    if (b === 0) return { isText: false, encoding: "utf-8" };
    if (b === 0x7f) {
      controls++;
    } else if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d && b !== 0x0c && b !== 0x1b) {
      controls++;
    }
  }
  if (controls > Math.max(1, Math.floor(sample.length / 100))) {
    return { isText: false, encoding: "utf-8" };
  }

  if (isValidUtf8Prefix(sample)) return { isText: true, encoding: "utf-8" };
  if (isValidGbkSample(sample, truncated)) return { isText: true, encoding: "gbk" };
  return { isText: false, encoding: "utf-8" };
}

/** 内容嗅探：是否为可预览的文本文件 */
export function isProbablyText(input: ArrayBuffer | Uint8Array): boolean {
  try {
    return detectTextEncoding(input).isText;
  } catch {
    return false;
  }
}

/** 按检测出的编码解码为字符串（去除 BOM；不抛错） */
export function decodeTextBytes(bytes: Uint8Array, encoding: TextEncoding): string {
  let view = bytes;
  if (encoding === "utf-8") {
    if (view.length >= 3 && view[0] === 0xef && view[1] === 0xbb && view[2] === 0xbf) view = view.subarray(3);
    return new TextDecoder("utf-8").decode(view);
  }
  if (encoding === "utf-16le") {
    if (view.length >= 2 && view[0] === 0xff && view[1] === 0xfe) view = view.subarray(2);
    return new TextDecoder("utf-16le").decode(view);
  }
  if (encoding === "utf-16be") {
    if (view.length >= 2 && view[0] === 0xfe && view[1] === 0xff) view = view.subarray(2);
    return new TextDecoder("utf-16be").decode(view);
  }
  const decoder = getGbkDecoder(false);
  if (decoder) {
    try {
      return decoder.decode(view);
    } catch {
      /* ignore */
    }
  }
  return new TextDecoder("utf-8").decode(view);
}
