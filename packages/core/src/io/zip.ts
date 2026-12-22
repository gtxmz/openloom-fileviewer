import { inflateSync } from "fflate";
import { OpenLoomFileViewerError } from "../errors";
import { resolveLimits, type Limits } from "../options";
import type { LazyAssetRef } from "../plugin";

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

/**
 * 稀疏 ZIP 描述（可结构化克隆，用于传给 Worker 或在主线程回退时重建容器）：
 * 中央目录与预取的元数据条目就绪，媒体条目只保留延迟标记，渲染阶段再按需读取。
 */
export interface ZipSparseData {
  container: "zip";
  entries: ZipEntryInfo[];
  /** 已预取并解压的条目内容（键为条目名） */
  loaded: Record<string, Uint8Array>;
  /** 延迟到渲染阶段读取的条目：条目名 → 解析阶段嗅探出的 MIME（空串表示未识别） */
  deferred?: Record<string, string>;
}

/** 部分 Windows 侧打包工具用反斜杠作路径分隔符，统一归一化为 ZIP 规范要求的 `/` */
function normalizeEntryName(name: string): string {
  return name.includes("\\") ? name.replace(/\\/g, "/") : name;
}

export function isZipMagic(buf: ArrayBuffer | Uint8Array): boolean {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

export interface ZipDirectoryLocation {
  total: number;
  cdOffset: number;
  cdSize: number;
}

/**
 * 从 ZIP 尾部字节定位中央目录（稀疏模式只需读取文件尾部，无需整包字节）。
 *
 * @param tail     文件末尾字节（至少覆盖最后的 22 + 0xFFFF 字节，或整个文件）
 * @param fileSize 文件总字节数
 * @param limits   限额
 */
export function locateZipDirectory(tail: Uint8Array, fileSize: number, limits: Limits): ZipDirectoryLocation {
  const len = tail.byteLength;
  if (len < 22) throw new OpenLoomFileViewerError("CORRUPT", "不是有效的 ZIP 文件（长度不足）");
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let eocd = -1;
  for (let i = len - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new OpenLoomFileViewerError("CORRUPT", "不是有效的 ZIP 文件（找不到中央目录结尾）");
  const total = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (total === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "暂不支持 ZIP64 格式的超大压缩包");
  }
  if (total > limits.maxZipEntries) {
    throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", `ZIP 条目数超过上限（${limits.maxZipEntries}）`);
  }
  if (cdOffset + cdSize > fileSize) throw new OpenLoomFileViewerError("CORRUPT", "ZIP 中央目录越界");
  return { total, cdOffset, cdSize };
}

/**
 * 解析中央目录条目列表（cd 为从 cdOffset 起读取的 cdSize 字节）
 */
export function parseZipCentralDirectory(cd: Uint8Array, total: number, limits: Limits): ZipEntryInfo[] {
  if (total > limits.maxZipEntries) {
    throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", `ZIP 条目数超过上限（${limits.maxZipEntries}）`);
  }
  const view = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
  const entries: ZipEntryInfo[] = [];
  let pos = 0;
  for (let i = 0; i < total; i++) {
    if (pos + 46 > cd.byteLength || view.getUint32(pos, true) !== CD_SIG) {
      throw new OpenLoomFileViewerError("CORRUPT", "ZIP 中央目录条目损坏");
    }
    const flags = view.getUint16(pos + 8, true);
    const method = view.getUint16(pos + 10, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const size = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);
    const nameStart = pos + 46;
    if (nameStart + nameLen > cd.byteLength) throw new OpenLoomFileViewerError("CORRUPT", "ZIP 文件名越界");
    const name = normalizeEntryName(
      decodeZipName(cd.subarray(nameStart, nameStart + nameLen), (flags & 0x800) !== 0)
    );
    pos = nameStart + nameLen + extraLen + commentLen;
    entries.push({
      name,
      method,
      compressedSize,
      size,
      localHeaderOffset,
      encrypted: (flags & 1) !== 0
    });
  }
  return entries;
}

/**
 * 轻量 ZIP 读取器：自行解析 EOCD 与中央目录，按条目按需解压（fflate inflate），
 * 不做整包解压，附带条目数/大小/压缩比限额。仅支持常规 ZIP（不支持 ZIP64 与加密）。
 * <p>稀疏模式（传入 sparse）：不持有整包字节，中央目录与元数据已预取，延迟条目通过 readAsset 返回延迟引用。</p>
 */
export class ZipArchive {
  readonly entries: ZipEntryInfo[];
  private readonly bytes: Uint8Array;
  private readonly view: DataView;
  private readonly limits: Limits;
  private readonly index: Map<string, ZipEntryInfo>;
  private readonly cache: Map<string, Uint8Array>;
  private readonly deferred: Set<string> | null;
  private readonly deferredMime: Map<string, string>;
  private inflatedTotal = 0;

  constructor(input?: ArrayBuffer | Uint8Array | null, limits?: Partial<Limits>, sparse?: ZipSparseData) {
    this.limits = resolveLimits(limits);
    this.entries = [];
    this.index = new Map();
    this.cache = new Map();
    this.deferredMime = new Map();
    if (sparse) {
      this.bytes = new Uint8Array(0);
      this.view = new DataView(new ArrayBuffer(0));
      this.deferred = new Set<string>();
      for (const e of sparse.entries) {
        this.entries.push(e);
        if (!this.index.has(e.name)) this.index.set(e.name, e);
      }
      for (const [name, data] of Object.entries(sparse.loaded ?? {})) {
        this.cache.set(normalizeEntryName(name), data);
      }
      for (const [name, mime] of Object.entries(sparse.deferred ?? {})) {
        const key = normalizeEntryName(name);
        this.deferred.add(key);
        if (mime) this.deferredMime.set(key, mime);
      }
    } else {
      const src = input ?? new Uint8Array(0);
      this.bytes = src instanceof Uint8Array ? src : new Uint8Array(src);
      this.view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
      this.deferred = null;
      this.readDirectory();
    }
  }

  private u16(off: number): number {
    return this.view.getUint16(off, true);
  }

  private u32(off: number): number {
    return this.view.getUint32(off, true);
  }

  private readDirectory(): void {
    const len = this.bytes.byteLength;
    const tailStart = Math.max(0, len - 22 - 0xffff);
    const loc = locateZipDirectory(this.bytes.subarray(tailStart), len, this.limits);
    const cd = this.bytes.subarray(loc.cdOffset, loc.cdOffset + loc.cdSize);
    const parsed = parseZipCentralDirectory(cd, loc.total, this.limits);
    for (const info of parsed) {
      this.entries.push(info);
      if (!this.index.has(info.name)) this.index.set(info.name, info);
    }
  }

  has(name: string): boolean {
    return this.index.has(normalizeEntryName(name));
  }

  entry(name: string): ZipEntryInfo | undefined {
    return this.index.get(normalizeEntryName(name));
  }

  names(): string[] {
    return this.entries.map(e => e.name);
  }

  /** 稀疏模式下该条目是否被延迟到渲染阶段加载 */
  isDeferred(name: string): boolean {
    return this.deferred?.has(normalizeEntryName(name)) ?? false;
  }

  /**
   * 读取媒体/二进制资产：整包模式或已预取的条目返回字节；
   * 稀疏模式下延迟条目返回延迟引用，由渲染器在需要时经 AssetStore.load 读取。
   */
  readAsset(name: string): { data: Uint8Array } | { lazy: LazyAssetRef } {
    const key = normalizeEntryName(name);
    const cached = this.cache.get(key);
    if (cached) return { data: cached };
    if (this.deferred?.has(key)) {
      const info = this.index.get(key);
      const mime = this.deferredMime.get(key);
      const ref: LazyAssetRef = { lazy: true, container: "zip", entry: info ? info.name : key };
      if (mime) ref.mime = mime;
      return { lazy: ref };
    }
    return { data: this.read(key) };
  }

  read(name: string): Uint8Array {
    const key = normalizeEntryName(name);
    const cached = this.cache.get(key);
    if (cached) return cached;
    if (this.deferred?.has(key)) {
      throw new OpenLoomFileViewerError(
        "PARSE_FAILED",
        `ZIP 条目 ${name} 为延迟媒体资源，解析阶段请使用 readAsset 读取`
      );
    }
    const e = this.index.get(key);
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
    this.cache.set(key, out);
    return out;
  }

  text(name: string): string {
    return new TextDecoder("utf-8").decode(this.read(name));
  }
}

export function isZip(buf: ArrayBuffer | Uint8Array): boolean {
  return isZipMagic(buf);
}
