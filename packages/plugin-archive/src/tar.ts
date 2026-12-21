import { OpenLoomFileViewerError, type ParseContext } from "@open-loom.com/fileviewer-core";
import { decodeEntryName } from "./text";

/** TAR 头信息（用于目录展示与按需切片） */
export interface TarEntry {
  /** 解析得到条目的完整原始名称（可能带前导 ./ 或目录结尾 /） */
  name: string;
  isDir: boolean;
  /** 解压后大小（字节） */
  size: number;
  /** 数据在 TAR 字节中的起始偏移 */
  dataOffset: number;
}

const BLOCK = 512;

function isZeroBlock(bytes: Uint8Array, off: number): boolean {
  for (let i = 0; i < BLOCK; i++) {
    if (bytes[off + i] !== 0) return false;
  }
  return true;
}

/** 读取 C 字符串字段字节（到 NUL 为止） */
function cStringBytes(bytes: Uint8Array, off: number, len: number): Uint8Array {
  let end = off;
  const limit = off + len;
  while (end < limit && bytes[end] !== 0) end++;
  return bytes.subarray(off, end);
}

function readCString(bytes: Uint8Array, off: number, len: number): string {
  return decodeEntryName(cStringBytes(bytes, off, len));
}

/** 解析 TAR 数字字段（八进制，或 GNU base-256 正数编码） */
function readNumber(bytes: Uint8Array, off: number, len: number): number | null {
  if (len <= 0) return null;
  if ((bytes[off] & 0x80) !== 0) {
    let value = 0;
    for (let i = 1; i < len; i++) {
      value = value * 256 + bytes[off + i];
      if (!Number.isSafeInteger(value)) return null;
    }
    return value;
  }
  let text = "";
  for (let i = 0; i < len; i++) {
    const c = bytes[off + i];
    if (c === 0 || c === 0x20) {
      if (text) break;
      continue;
    }
    text += String.fromCharCode(c);
  }
  if (!text) return 0;
  if (!/^[0-7]+$/.test(text)) return null;
  return parseInt(text, 8);
}

/** 校验 TAR 头 checksum（无符号与有符号两种口径均接受） */
function checksumValid(bytes: Uint8Array, off: number): boolean {
  const stored = readNumber(bytes, off + 148, 8);
  if (stored === null) return false;
  let unsignedSum = 0;
  let signedSum = 0;
  for (let i = 0; i < BLOCK; i++) {
    const b = i >= 148 && i < 156 ? 0x20 : bytes[off + i];
    unsignedSum += b;
    signedSum += b > 127 ? b - 256 : b;
  }
  return stored === unsignedSum || stored === signedSum;
}

function hasUstarMagic(bytes: Uint8Array, off: number): boolean {
  return (
    bytes[off + 257] === 0x75 &&
    bytes[off + 258] === 0x73 &&
    bytes[off + 259] === 0x74 &&
    bytes[off + 260] === 0x61 &&
    bytes[off + 261] === 0x72
  );
}

/** 判断字节是否看起来像 TAR（ustar 魔数或首块 checksum 合法） */
export function looksLikeTar(bytes: Uint8Array): boolean {
  if (bytes.length < BLOCK) return false;
  if (isZeroBlock(bytes, 0)) return false;
  if (hasUstarMagic(bytes, 0)) return true;
  return checksumValid(bytes, 0);
}

/** 解析 PAX 扩展记录中的 path（"len key=value\n"） */
function parsePaxPath(data: Uint8Array, start: number, size: number): string | undefined {
  let pos = start;
  const end = Math.min(start + size, data.length);
  while (pos < end) {
    let sp = pos;
    while (sp < end && data[sp] !== 0x20) sp++;
    if (sp >= end) break;
    const lenText = readCString(data, pos, sp - pos);
    const recLen = parseInt(lenText, 10);
    if (!recLen || recLen <= 0 || pos + recLen > end) break;
    const rec = data.subarray(sp + 1, pos + recLen);
    let k = 0;
    while (k < rec.length && rec[k] !== 0x3d) k++;
    if (k < rec.length && readCString(rec, 0, k) === "path") {
      let value = rec.subarray(k + 1);
      if (value.length > 0 && value[value.length - 1] === 0x0a) value = value.subarray(0, value.length - 1);
      return decodeEntryName(value);
    }
    pos += recLen;
  }
  return undefined;
}

export interface ParseTarOptions {
  maxEntries: number;
  ctx?: Pick<ParseContext, "throwIfAborted" | "progress">;
}

/** 解析 TAR 目录（ustar / GNU longname / PAX path），返回条目列表（含数据偏移）；单条目大小在抽取时校验 */
export function parseTarEntries(bytes: Uint8Array, opts: ParseTarOptions): TarEntry[] {
  const entries: TarEntry[] = [];
  let offset = 0;
  let pendingPath: string | undefined;

  while (offset + BLOCK <= bytes.length) {
    opts.ctx?.throwIfAborted?.();
    if (isZeroBlock(bytes, offset)) break;
    if (!checksumValid(bytes, offset)) {
      throw new OpenLoomFileViewerError("CORRUPT", "TAR 文件头校验失败，压缩包可能已损坏");
    }
    const size = readNumber(bytes, offset + 124, 12);
    if (size === null || size < 0) {
      throw new OpenLoomFileViewerError("CORRUPT", "TAR 文件头中的大小字段非法");
    }
    const typeRaw = bytes[offset + 156];
    const type = typeRaw === 0 ? "0" : String.fromCharCode(typeRaw);
    const dataOffset = offset + BLOCK;
    const padded = Math.ceil(size / BLOCK) * BLOCK;
    if (dataOffset + size > bytes.length) {
      throw new OpenLoomFileViewerError("CORRUPT", "TAR 条目数据越界，压缩包可能已截断");
    }

    // 元数据头：不产生条目，只影响后续条目的名称
    if (type === "L") {
      pendingPath = readCString(bytes, dataOffset, size);
      offset = dataOffset + padded;
      continue;
    }
    if (type === "x") {
      const paxPath = parsePaxPath(bytes, dataOffset, size);
      if (paxPath !== undefined) pendingPath = paxPath;
      offset = dataOffset + padded;
      continue;
    }
    if (type === "K" || type === "g") {
      offset = dataOffset + padded;
      continue;
    }
    // 未知的扩展类型（GNU 稀疏文件、目录名扩展等）跳过
    if (!"01234567".includes(type)) {
      offset = dataOffset + padded;
      continue;
    }

    const headerName = readCString(bytes, offset, 100);
    const prefix = hasUstarMagic(bytes, offset) ? readCString(bytes, offset + 345, 155) : "";
    let name = headerName;
    if (pendingPath !== undefined) {
      name = pendingPath;
      pendingPath = undefined;
    } else if (prefix) {
      name = prefix + "/" + headerName;
    }
    // 非普通文件（链接/设备/FIFO 等）不持有数据流
    const isSpecial = type === "1" || type === "2" || type === "3" || type === "4" || type === "6";
    const isDir = type === "5" || /[\\/]$/.test(name);
    const entrySize = isDir || isSpecial ? 0 : size;

    if (entries.length + 1 > opts.maxEntries) {
      throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", `压缩包条目数超过上限（${opts.maxEntries}）`);
    }
    entries.push({ name, isDir, size: isDir ? 0 : entrySize, dataOffset });
    offset = dataOffset + padded;
    if (offset > bytes.length) {
      throw new OpenLoomFileViewerError("CORRUPT", "TAR 条目块越界，压缩包可能已截断");
    }
    if (entries.length % 100 === 0) {
      opts.ctx?.progress?.(Math.min(1, offset / bytes.length), "解析压缩包目录");
    }
  }

  return entries;
}
