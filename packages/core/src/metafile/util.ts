/** 图元文件解析 / 绘制内部工具（二进制读取、Base64、颜色与字符集解码） */

/** 小端二进制读取器（越界读取返回 0，不抛异常；调用方仍需用 inBounds 校验关键字段） */
export class ByteReader {
  readonly data: Uint8Array;
  private readonly view: DataView;

  constructor(data: Uint8Array) {
    this.data = data;
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  get length(): number {
    return this.data.length;
  }

  inBounds(off: number, len: number): boolean {
    return off >= 0 && len >= 0 && off + len <= this.data.length;
  }

  u8(off: number): number {
    return off >= 0 && off < this.data.length ? this.data[off] : 0;
  }

  u16le(off: number): number {
    return this.inBounds(off, 2) ? this.view.getUint16(off, true) : 0;
  }

  i16le(off: number): number {
    return this.inBounds(off, 2) ? this.view.getInt16(off, true) : 0;
  }

  u32le(off: number): number {
    return this.inBounds(off, 4) ? this.view.getUint32(off, true) : 0;
  }

  i32le(off: number): number {
    return this.inBounds(off, 4) ? this.view.getInt32(off, true) : 0;
  }

  f32le(off: number): number {
    return this.inBounds(off, 4) ? this.view.getFloat32(off, true) : 0;
  }

  /** 取子字节视图（越界时截断），用于按记录边界切分 */
  slice(off: number, len: number): Uint8Array {
    const start = Math.max(0, Math.min(off, this.data.length));
    const end = Math.max(start, Math.min(off + len, this.data.length));
    return this.data.subarray(start, end);
  }
}

/** 数值保留两位小数（去掉浮点噪声） */
export function round2(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.round(v * 100) / 100;
}

const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_LOOKUP = (() => {
  const table = new Int16Array(256);
  table.fill(-1);
  for (let i = 0; i < B64_CHARS.length; i++) table[B64_CHARS.charCodeAt(i)] = i;
  return table;
})();

/** 字节数组编码为 Base64 字符串 */
export function encodeBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  let chunk = "";
  const len = bytes.length;
  let i = 0;
  for (; i + 2 < len; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    chunk +=
      B64_CHARS[(n >> 18) & 63] + B64_CHARS[(n >> 12) & 63] + B64_CHARS[(n >> 6) & 63] + B64_CHARS[n & 63];
    if (chunk.length >= 8192) {
      parts.push(chunk);
      chunk = "";
    }
  }
  if (i < len) {
    const rem = len - i;
    const n = (bytes[i] << 16) | (rem > 1 ? bytes[i + 1] << 8 : 0);
    chunk +=
      B64_CHARS[(n >> 18) & 63] +
      B64_CHARS[(n >> 12) & 63] +
      (rem > 1 ? B64_CHARS[(n >> 6) & 63] : "=") +
      "=";
  }
  if (chunk) parts.push(chunk);
  return parts.join("");
}

/** Base64 字符串解码为字节数组（格式非法返回 null） */
export function decodeBase64(text: string): Uint8Array | null {
  if (typeof text !== "string" || text.length % 4 !== 0) return null;
  const len = text.length;
  let pad = 0;
  if (len > 0 && text[len - 1] === "=") pad++;
  if (len > 1 && text[len - 2] === "=") pad++;
  const out = new Uint8Array((len / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < len; i += 4) {
    const a = B64_LOOKUP[text.charCodeAt(i)];
    const b = B64_LOOKUP[text.charCodeAt(i + 1)];
    const c = text[i + 2] === "=" ? 0 : B64_LOOKUP[text.charCodeAt(i + 2)];
    const d = text[i + 3] === "=" ? 0 : B64_LOOKUP[text.charCodeAt(i + 3)];
    if (a < 0 || b < 0 || c < 0 || d < 0) return null;
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

/** GDI COLORREF（0x00BBGGRR）转 CSS 颜色 */
export function colorRefToCss(color: number): string {
  const r = color & 0xff;
  const g = (color >>> 8) & 0xff;
  const b = (color >>> 16) & 0xff;
  return `rgb(${r}, ${g}, ${b})`;
}

/** Windows 字符集编号（LOGFONT.lfCharSet）到文本编码的映射 */
const CHARSET_ENCODINGS: Record<number, string> = {
  0: "windows-1252", // ANSI_CHARSET
  1: "windows-1252", // DEFAULT_CHARSET
  2: "windows-1252", // SYMBOL_CHARSET（符号字体按单字节兜底）
  77: "macintosh",
  128: "shift_jis", // SHIFTJIS_CHARSET
  129: "euc-kr", // HANGUL_CHARSET
  130: "johab",
  134: "gbk", // GB2312_CHARSET
  136: "big5", // CHINESEBIG5_CHARSET
  161: "windows-1253",
  162: "windows-1254",
  163: "windows-1258",
  177: "windows-1255",
  178: "windows-1256",
  186: "windows-1257",
  204: "windows-1251", // RUSSIAN_CHARSET
  222: "windows-874",
  238: "windows-1250",
  255: "windows-1252"
};

export function charsetEncoding(charset: number): string {
  return CHARSET_ENCODINGS[charset & 0xff] ?? "windows-1252";
}

const decoderCache = new Map<string, TextDecoder | null>();

function legacyDecoder(encoding: string): TextDecoder | null {
  let dec = decoderCache.get(encoding);
  if (dec === undefined) {
    try {
      dec = new TextDecoder(encoding);
    } catch {
      dec = null;
    }
    decoderCache.set(encoding, dec);
  }
  return dec;
}

/** 按 LOGFONT 字符集解码单字节 ANSI 文本（遇 NUL 截断；解码器不可用时回退 latin1） */
export function decodeAnsiBytes(bytes: Uint8Array, charset: number): string {
  let end = bytes.length;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0) {
      end = i;
      break;
    }
  }
  if (end <= 0) return "";
  const slice = bytes.subarray(0, end);
  const text = legacyDecoder(charsetEncoding(charset))?.decode(slice);
  if (text !== undefined) return text;
  let s = "";
  for (let i = 0; i < slice.length; i++) s += String.fromCharCode(slice[i]);
  return s;
}

/** 解码 UTF-16LE 文本（nChars 个码元，遇 NUL 截断） */
export function decodeUtf16Le(data: Uint8Array, offset: number, nChars: number): string {
  let s = "";
  for (let i = 0; i < nChars; i++) {
    const o = offset + i * 2;
    if (o + 1 >= data.length) break;
    const c = data[o] | (data[o + 1] << 8);
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s;
}
