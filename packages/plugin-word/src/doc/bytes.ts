/** Word 二进制读取小端整数的工具函数 */

export function u8(b: Uint8Array, o: number): number {
  return o >= 0 && o < b.length ? b[o] : 0;
}

export function u16(b: Uint8Array, o: number): number {
  return o >= 0 && o + 2 <= b.length ? b[o] | (b[o + 1] << 8) : 0;
}

export function i16(b: Uint8Array, o: number): number {
  return o >= 0 && o + 2 <= b.length ? ((b[o] | (b[o + 1] << 8)) << 16) >> 16 : 0;
}

export function u32(b: Uint8Array, o: number): number {
  return o >= 0 && o + 4 <= b.length
    ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0
    : 0;
}

export function slice(b: Uint8Array, off: number, len: number): Uint8Array | null {
  if (off < 0 || len < 0 || off + len > b.length) return null;
  return b.subarray(off, off + len);
}

export function utf16le(bytes: Uint8Array, off = 0, len = bytes.length - off): string {
  if (len <= 0 || off < 0 || off >= bytes.length) return "";
  const end = Math.min(bytes.length, off + len - (len % 2));
  if (end <= off) return "";
  return new TextDecoder("utf-16le").decode(bytes.subarray(off, end));
}
