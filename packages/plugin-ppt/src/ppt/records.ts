/**
 * MS-PPT（PowerPoint 97-2003 二进制格式）记录流基础工具。
 * 记录头：verInst(u16，低 4 位 ver，高 12 位 inst) + type(u16) + len(u32)。
 */

export interface Rec {
  ver: number;
  inst: number;
  type: number;
  dataStart: number;
  dataEnd: number;
}

export function u16(bytes: Uint8Array, off: number): number {
  return bytes[off] | (bytes[off + 1] << 8);
}

export function i16(bytes: Uint8Array, off: number): number {
  const v = u16(bytes, off);
  return v >= 0x8000 ? v - 0x10000 : v;
}

export function u32(bytes: Uint8Array, off: number): number {
  return (bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24)) >>> 0;
}

export function i32(bytes: Uint8Array, off: number): number {
  return bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24);
}

export function readRec(bytes: Uint8Array, off: number, limit: number): Rec | null {
  if (off + 8 > limit) return null;
  const verInst = u16(bytes, off);
  const type = u16(bytes, off + 2);
  const len = u32(bytes, off + 4);
  const dataStart = off + 8;
  const dataEnd = Math.min(limit, dataStart + len);
  if (dataEnd < dataStart) return null;
  return { ver: verInst & 0xf, inst: verInst >> 4, type, dataStart, dataEnd };
}

export function childRecords(bytes: Uint8Array, rec: Rec): Rec[] {
  const out: Rec[] = [];
  let pos = rec.dataStart;
  while (pos + 8 <= rec.dataEnd) {
    const r = readRec(bytes, pos, rec.dataEnd);
    if (!r) break;
    out.push(r);
    const next = r.dataEnd;
    if (next <= pos) break;
    pos = next;
  }
  return out;
}

/** 小端 0x00BBGGRR 颜色引用转 CSS 十六进制 */
export function colorRefToCss(v: number): string {
  const r = v & 0xff;
  const g = (v >>> 8) & 0xff;
  const b = (v >>> 16) & 0xff;
  return "#" + [r, g, b].map(n => n.toString(16).padStart(2, "0")).join("").toUpperCase();
}
