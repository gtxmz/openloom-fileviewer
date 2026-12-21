import { inflateSync } from "fflate";
import { OpenLoomFileViewerError } from "../errors";
import { resolveLimits, type Limits } from "../options";

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

const utf8Decoder = new TextDecoder("utf-8");
const utf8StrictDecoder = new TextDecoder("utf-8", { fatal: true });
let gbkDecoder: TextDecoder | null | undefined;

/** 未设置 UTF-8 标志位（bit 11）的旧 ZIP 文件名：先严格 UTF-8，失败回退 GBK */
function decodeZipName(bytes: Uint8Array, utf8Flag: boolean): string {
  if (utf8Flag) return utf8Decoder.decode(bytes);
  try {
    return utf8StrictDecoder.decode(bytes);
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
    return utf8Decoder.decode(bytes);
  }
}

export interface ZipEntryInfo {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  localHeaderOffset: number;
  /** 条目已加密（通用标志位 bit 0） */
  encrypted?: boolean;
}

export function isZipMagic(buf: ArrayBuffer | Uint8Array): boolean {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

/**
 * 轻量 ZIP 读取器：自行解析 EOCD 与中央目录，按条目按需解压（fflate inflate），
 * 不做整包解压，附带条目数/大小/压缩比限额。仅支持常规 ZIP（不支持 ZIP64 与加密）。
 */
export class ZipArchive {
  readonly entries: ZipEntryInfo[];
  private readonly bytes: Uint8Array;
  private readonly view: DataView;
  private readonly limits: Limits;
  private readonly index: Map<string, ZipEntryInfo>;
  private readonly cache: Map<string, Uint8Array>;
  private inflatedTotal = 0;

  constructor(input: ArrayBuffer | Uint8Array, limits?: Partial<Limits>) {
    this.limits = resolveLimits(limits);
    this.bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    this.view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
    this.entries = [];
    this.index = new Map();
    this.cache = new Map();
    this.readDirectory();
  }

  private u16(off: number): number {
    return this.view.getUint16(off, true);
  }

  private u32(off: number): number {
    return this.view.getUint32(off, true);
  }

  private readDirectory(): void {
    const len = this.bytes.byteLength;
    if (len < 22) throw new OpenLoomFileViewerError("CORRUPT", "不是有效的 ZIP 文件（长度不足）");
    const minPos = Math.max(0, len - 22 - 0xffff);
    let eocd = -1;
    for (let i = len - 22; i >= minPos; i--) {
      if (this.u32(i) === EOCD_SIG) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new OpenLoomFileViewerError("CORRUPT", "不是有效的 ZIP 文件（找不到中央目录结尾）");
    const total = this.u16(eocd + 10);
    const cdSize = this.u32(eocd + 12);
    const cdOffset = this.u32(eocd + 16);
    if (total === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
      throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "暂不支持 ZIP64 格式的超大压缩包");
    }
    if (total > this.limits.maxZipEntries) {
      throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", `ZIP 条目数超过上限（${this.limits.maxZipEntries}）`);
    }
    if (cdOffset + cdSize > len) throw new OpenLoomFileViewerError("CORRUPT", "ZIP 中央目录越界");
    let pos = cdOffset;
    for (let i = 0; i < total; i++) {
      if (pos + 46 > len || this.u32(pos) !== CD_SIG) {
        throw new OpenLoomFileViewerError("CORRUPT", "ZIP 中央目录条目损坏");
      }
      const flags = this.u16(pos + 8);
      const method = this.u16(pos + 10);
      const compressedSize = this.u32(pos + 20);
      const size = this.u32(pos + 24);
      const nameLen = this.u16(pos + 28);
      const extraLen = this.u16(pos + 30);
      const commentLen = this.u16(pos + 32);
      const localHeaderOffset = this.u32(pos + 42);
      const nameStart = pos + 46;
      if (nameStart + nameLen > len) throw new OpenLoomFileViewerError("CORRUPT", "ZIP 文件名越界");
      const name = decodeZipName(this.bytes.subarray(nameStart, nameStart + nameLen), (flags & 0x800) !== 0);
      pos = nameStart + nameLen + extraLen + commentLen;
      const info: ZipEntryInfo = {
        name,
        method,
        compressedSize,
        size,
        localHeaderOffset,
        encrypted: (flags & 1) !== 0
      };
      this.entries.push(info);
      if (!this.index.has(name)) this.index.set(name, info);
    }
  }

  has(name: string): boolean {
    return this.index.has(name);
  }

  entry(name: string): ZipEntryInfo | undefined {
    return this.index.get(name);
  }

  names(): string[] {
    return this.entries.map(e => e.name);
  }

  read(name: string): Uint8Array {
    const cached = this.cache.get(name);
    if (cached) return cached;
    const e = this.index.get(name);
    if (!e) throw new OpenLoomFileViewerError("CORRUPT", `ZIP 中缺少条目：${name}`);
    if (e.encrypted) throw new OpenLoomFileViewerError("ENCRYPTED", `ZIP 条目 ${name} 已加密，暂不支持解密`);
    if (e.size > this.limits.maxZipEntryBytes) {
      throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", `ZIP 条目 ${name} 大小超过上限（${this.limits.maxZipEntryBytes}）`);
    }
    const off = e.localHeaderOffset;
    if (off + 30 > this.bytes.byteLength || this.u32(off) !== LOCAL_SIG) {
      throw new OpenLoomFileViewerError("CORRUPT", `ZIP 条目 ${name} 的本地头损坏`);
    }
    const nameLen = this.u16(off + 26);
    const extraLen = this.u16(off + 28);
    const dataStart = off + 30 + nameLen + extraLen;
    const dataEnd = dataStart + e.compressedSize;
    if (dataEnd > this.bytes.byteLength) throw new OpenLoomFileViewerError("CORRUPT", `ZIP 条目 ${name} 数据越界`);
    let out: Uint8Array;
    if (e.method === 0) {
      out = this.bytes.subarray(dataStart, dataEnd);
    } else if (e.method === 8) {
      if (e.size === 0) {
        out = new Uint8Array(0);
      } else {
        try {
          out = inflateSync(this.bytes.subarray(dataStart, dataEnd));
        } catch (err) {
          throw new OpenLoomFileViewerError("CORRUPT", `ZIP 条目 ${name} 解压失败`, { cause: err });
        }
      }
    } else {
      throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", `不支持的 ZIP 压缩算法 ${e.method}（${name}）`);
    }
    if (out.byteLength !== e.size) {
      throw new OpenLoomFileViewerError("CORRUPT", `ZIP 条目 ${name} 解压后大小不符（期望 ${e.size}，实际 ${out.byteLength}）`);
    }
    if (out.byteLength > this.limits.maxZipEntryBytes) {
      throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", `ZIP 条目 ${name} 解压后大小超过上限`);
    }
    this.inflatedTotal += out.byteLength;
    if (this.inflatedTotal > this.limits.maxZipTotalBytes) {
      throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", "ZIP 累计解压大小超过上限");
    }
    if (e.compressedSize > 0 && out.byteLength > 1024 * 1024 && out.byteLength / e.compressedSize > this.limits.maxZipRatio) {
      throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", `ZIP 条目 ${name} 压缩比异常（疑似压缩炸弹）`);
    }
    this.cache.set(name, out);
    return out;
  }

  text(name: string): string {
    return new TextDecoder("utf-8").decode(this.read(name));
  }
}

export function isZip(buf: ArrayBuffer | Uint8Array): boolean {
  return isZipMagic(buf);
}
