import { Inflate, inflateSync } from "fflate";
import { OpenLoomFileViewerError } from "../errors";
import type { Limits } from "../options";
import type { LazyAssetRef } from "../plugin";
import type { RandomAccessSource } from "./range";
import { guessImageMimeByName, guessMediaMimeByName, sniffImageMime } from "../render/assets";
import {
  isZipMagic,
  locateZipDirectory,
  parseZipCentralDirectory,
  type ZipEntryInfo,
  type ZipSparseData
} from "./zip";

/** 稀疏容器索引：仅中央目录/目录项信息，不含条目内容 */
export interface SparseZipIndex {
  container: "zip";
  entries: ZipEntryInfo[];
}

export type SparseIndex = SparseZipIndex;

/** 可结构化克隆的稀疏容器载荷（当前仅 ZIP；CFB 为后续阶段） */
export type SerializedSparseContainer = ZipSparseData;

export type SparseEntryMode = "meta" | "indexOnly";

const LOCAL_SIG = 0x04034b50;
/** 稀疏模式单次读取上限（STORE 条目分块） */
const READ_CHUNK_BYTES = 4 * 1024 * 1024;
/** 预取元数据条目与 MIME 嗅探的并发上限 */
const SPARSE_CONCURRENCY = 6;
/** 本地文件头固定 30 字节之外的名称/扩展字段预留字节 */
const LOCAL_HEADER_SLACK = 1024;
/** 图片 MIME 嗅探读取的压缩数据前缀字节数 */
const SNIFF_PREFIX_BYTES = 4096;
/** 稀疏预取合并 Range 的间隔上限与单次读取上限 */
const PREFETCH_COALESCE_GAP = 64 * 1024;
const PREFETCH_COALESCE_MAX = 2 * 1024 * 1024;

const ASSET_EXT =
  /^(png|jpe?g|jfif|gif|bmp|webp|tiff?|emf|emz|wmf|wmz|pict|pct|svg|svgz|ico|cur|wdp|hdp|jxr|mp3|wav|wave|mp4|m4a|m4v|mov|avi|wmv|mkv|mpe?g|3gp|3g2|asf|flv|ogv|ogg|oga|opus|webm|weba|flac|aac|wma|aiff?|midi?|amr|ttf|otf|ttc|woff2?|eot)$/i;
const ASSET_DIR = /(^|\/)(media|images?|img|embeddings|fonts?|audio|video|pictures?|resources|thumbnails?|res)\//i;
const META_TEXT_EXT = /^(xml|rels|json|xhtml?|html?|css|opf|ncx|smil|vml|fdseq|fdoc|fpage|txt|md|csv)$/i;
/** 允许按内容前缀嗅探的图片扩展名（仅覆盖 sniffImageMime 可识别的类型；其余按扩展名推断） */
const SNIFF_IMAGE_EXT = /^(png|jpe?g|jfif|gif|bmp|webp|tiff?|emf|wmf|pict|pct|svg)$/i;

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new OpenLoomFileViewerError("ABORTED", "操作已取消");
}

function entryExt(name: string): string {
  const base = name.slice(name.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

function isDirectoryEntry(e: ZipEntryInfo): boolean {
  return e.name.endsWith("/");
}

/**
 * 判断 ZIP 条目是否应延迟到渲染阶段读取：
 * 图片/音视频/字体等媒体资源、媒体目录下的二进制资源、以及非文本类大条目（如内嵌对象）不预取。
 */
export function shouldDeferZipEntry(e: ZipEntryInfo): boolean {
  if (isDirectoryEntry(e) || e.size === 0) return false;
  const ext = entryExt(e.name);
  if (ASSET_EXT.test(ext)) return true;
  if (ASSET_DIR.test(e.name) && !META_TEXT_EXT.test(ext)) return true;
  if (e.size >= 2 * 1024 * 1024 && !META_TEXT_EXT.test(ext)) return true;
  return false;
}

/**
 * 读取容器索引：仅凭头部魔数与随机访问源读取目录（ZIP 尾部 EOCD + 中央目录），
 * 非 ZIP/CFB 容器返回 null（调用方降级整包读取）。
 */
export async function readSparseIndex(
  source: RandomAccessSource,
  head: Uint8Array,
  limits: Limits,
  signal?: AbortSignal
): Promise<SparseIndex | null> {
  if (!isZipMagic(head)) {
    // CFB 容器的稀疏索引在后续阶段提供，当前直接整包降级
    return null;
  }
  throwIfAborted(signal);
  if (source.size < 22) throw new OpenLoomFileViewerError("CORRUPT", "不是有效的 ZIP 文件（长度不足）");
  const tailLen = Math.min(source.size, 22 + 0xffff);
  const tail = await source.read(source.size - tailLen, tailLen, signal);
  const loc = locateZipDirectory(tail, source.size, limits);
  if (loc.cdSize > 64 * 1024 * 1024) {
    throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", "ZIP 中央目录过大");
  }
  const cd = loc.cdSize > 0 ? await source.read(loc.cdOffset, loc.cdSize, signal) : new Uint8Array(0);
  if (cd.byteLength < loc.cdSize) {
    throw new OpenLoomFileViewerError("CORRUPT", "ZIP 中央目录读取不完整");
  }
  const entries = parseZipCentralDirectory(cd, loc.total, limits);
  return { container: "zip", entries };
}

async function mapLimit<T>(items: T[], limit: number, fn: (item: T, index: number) => Promise<void>): Promise<void> {
  if (items.length === 0) return;
  let next = 0;
  let failed: unknown;
  let hasError = false;
  const worker = async (): Promise<void> => {
    while (true) {
      if (hasError) return;
      const i = next++;
      if (i >= items.length) return;
      try {
        await fn(items[i], i);
      } catch (err) {
        hasError = true;
        failed = err;
        return;
      }
    }
  };
  const count = Math.min(limit, items.length);
  const workers: Promise<void>[] = [];
  for (let i = 0; i < count; i++) workers.push(worker());
  await Promise.all(workers);
  if (hasError) throw failed;
}

interface LocalEntryHead {
  dataStart: number;
  /** 首次读取块中已包含的数据字节（从 dataStart 起） */
  available: Uint8Array;
}

/**
 * 读取本地文件头并返回数据起点与首块中已拿到的数据前缀。
 * firstWantCompressed 控制首块预读的压缩数据字节数，用于把头部与数据合并为一次 Range 请求。
 */
async function readLocalEntryHead(
  source: RandomAccessSource,
  entry: ZipEntryInfo,
  firstWantCompressed: number,
  signal?: AbortSignal
): Promise<LocalEntryHead> {
  const offset = entry.localHeaderOffset;
  if (offset < 0 || offset + 30 > source.size) {
    throw new OpenLoomFileViewerError("CORRUPT", `ZIP 条目 ${entry.name} 的本地头损坏`);
  }
  // 30 字节固定头 + 名称/扩展字段余量 + 预读压缩数据
  const want = Math.min(source.size - offset, 30 + LOCAL_HEADER_SLACK + Math.min(firstWantCompressed, READ_CHUNK_BYTES));
  const first = await source.read(offset, Math.max(want, 30), signal);
  if (first.byteLength < 30) throw new OpenLoomFileViewerError("CORRUPT", `ZIP 条目 ${entry.name} 的本地头损坏`);
  const view = new DataView(first.buffer, first.byteOffset, first.byteLength);
  if (view.getUint32(0, true) !== LOCAL_SIG) {
    throw new OpenLoomFileViewerError("CORRUPT", `ZIP 条目 ${entry.name} 的本地头损坏`);
  }
  const nameLen = view.getUint16(26, true);
  const extraLen = view.getUint16(28, true);
  const dataStart = offset + 30 + nameLen + extraLen;
  if (dataStart > source.size) throw new OpenLoomFileViewerError("CORRUPT", `ZIP 条目 ${entry.name} 数据越界`);
  const rel = dataStart - offset;
  const available = rel < first.byteLength
    ? first.subarray(rel, Math.min(first.byteLength, rel + entry.compressedSize))
    : new Uint8Array(0);
  return { dataStart, available };
}

function assertEntryReadable(entry: ZipEntryInfo, limits: Limits): void {
  if (entry.encrypted) {
    throw new OpenLoomFileViewerError("ENCRYPTED", `ZIP 条目 ${entry.name} 已加密，暂不支持解密`);
  }
  if (entry.size > limits.maxZipEntryBytes) {
    throw new OpenLoomFileViewerError(
      "LIMIT_EXCEEDED",
      `ZIP 条目 ${entry.name} 大小超过上限（${limits.maxZipEntryBytes}）`
    );
  }
  if (entry.method !== 0 && entry.method !== 8) {
    throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", `不支持的 ZIP 压缩算法 ${entry.method}（${entry.name}）`);
  }
  if (
    entry.compressedSize > 0 &&
    entry.size > 1024 * 1024 &&
    entry.size / entry.compressedSize > limits.maxZipRatio
  ) {
    throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", `ZIP 条目 ${entry.name} 压缩比异常（疑似压缩炸弹）`);
  }
}

/**
 * 通过随机访问源读取并解压单个 ZIP 条目（稀疏预取与渲染期延迟加载共用）。
 */
export async function readZipEntryFromSource(
  source: RandomAccessSource,
  entry: ZipEntryInfo,
  limits: Limits,
  signal?: AbortSignal
): Promise<Uint8Array> {
  throwIfAborted(signal);
  assertEntryReadable(entry, limits);
  if (entry.size === 0) return new Uint8Array(0);
  const head = await readLocalEntryHead(source, entry, entry.compressedSize, signal);
  const dataStart = head.dataStart;
  if (dataStart + entry.compressedSize > source.size) {
    throw new OpenLoomFileViewerError("CORRUPT", `ZIP 条目 ${entry.name} 数据越界`);
  }

  // 补齐首块之后剩余的压缩数据（首块已含 dataStart 起的一段）
  const collect = async (): Promise<Uint8Array> => {
    if (head.available.byteLength >= entry.compressedSize) {
      return head.available.subarray(0, entry.compressedSize);
    }
    if (entry.method === 0) {
      const out = new Uint8Array(entry.compressedSize);
      out.set(head.available, 0);
      let filled = head.available.byteLength;
      while (filled < entry.compressedSize) {
        throwIfAborted(signal);
        const len = Math.min(READ_CHUNK_BYTES, entry.compressedSize - filled);
        const chunk = await source.read(dataStart + filled, len, signal);
        if (chunk.byteLength === 0) {
          throw new OpenLoomFileViewerError("CORRUPT", `ZIP 条目 ${entry.name} 数据读取不完整`);
        }
        out.set(chunk.subarray(0, len), filled);
        filled += chunk.byteLength;
      }
      return out;
    }
    const compressed = new Uint8Array(entry.compressedSize);
    compressed.set(head.available, 0);
    let filled = head.available.byteLength;
    while (filled < entry.compressedSize) {
      throwIfAborted(signal);
      const len = Math.min(READ_CHUNK_BYTES, entry.compressedSize - filled);
      const chunk = await source.read(dataStart + filled, len, signal);
      if (chunk.byteLength === 0) {
        throw new OpenLoomFileViewerError("CORRUPT", `ZIP 条目 ${entry.name} 数据读取不完整`);
      }
      compressed.set(chunk.subarray(0, len), filled);
      filled += chunk.byteLength;
    }
    return compressed;
  };

  const raw = await collect();
  if (raw.byteLength !== entry.compressedSize) {
    throw new OpenLoomFileViewerError(
      "CORRUPT",
      `ZIP 条目 ${entry.name} 数据长度不符（期望 ${entry.compressedSize}，实际 ${raw.byteLength}）`
    );
  }
  let out: Uint8Array;
  if (entry.method === 0) {
    out = raw;
  } else {
    try {
      out = inflateSync(raw);
    } catch (err) {
      throw new OpenLoomFileViewerError("CORRUPT", `ZIP 条目 ${entry.name} 解压失败`, { cause: err });
    }
  }
  if (out.byteLength !== entry.size) {
    throw new OpenLoomFileViewerError(
      "CORRUPT",
      `ZIP 条目 ${entry.name} 解压后大小不符（期望 ${entry.size}，实际 ${out.byteLength}）`
    );
  }
  if (out.byteLength > limits.maxZipEntryBytes) {
    throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", `ZIP 条目 ${entry.name} 解压后大小超过上限`);
  }
  return out;
}

/** 流式解压前缀：只收集前 maxBytes 字节用于 MIME 嗅探 */
function inflatePrefix(compressed: Uint8Array, maxBytes: number): Uint8Array {
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    const inf = new Inflate((chunk: Uint8Array) => {
      if (total >= maxBytes) return;
      const take = chunk.subarray(0, Math.min(chunk.byteLength, maxBytes - total));
      if (take.byteLength > 0) {
        parts.push(take.slice());
        total += take.byteLength;
      }
    });
    inf.push(compressed, true);
  } catch {
    // 仅提供压缩前缀时可能在中途报错，已解出的头部字节仍可用于嗅探
  }
  if (parts.length === 0) return new Uint8Array(0);
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of parts) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  return out;
}

/**
 * 只读取条目前缀并嗅探图片 MIME（不下载整个媒体条目）：STORE 直接读头部，DEFLATE 流式解压前若干字节。
 */
export async function sniffZipEntryMimeFromSource(
  source: RandomAccessSource,
  entry: ZipEntryInfo,
  limits: Limits,
  signal?: AbortSignal
): Promise<string | null> {
  if (entry.encrypted || entry.size === 0 || entry.size > limits.maxZipEntryBytes) return null;
  if (entry.method !== 0 && entry.method !== 8) return null;
  try {
    const head = await readLocalEntryHead(source, entry, SNIFF_PREFIX_BYTES, signal);
    let prefix = head.available;
    if (prefix.byteLength === 0) {
      // 本地头名称/扩展字段异常长（罕见）：单独读取数据前缀
      prefix = await source.read(head.dataStart, Math.min(entry.compressedSize, SNIFF_PREFIX_BYTES), signal);
    }
    if (entry.method === 0) {
      return sniffImageMime(prefix.subarray(0, Math.min(prefix.byteLength, entry.size)));
    }
    let sniffed = inflatePrefix(prefix, 512);
    if (sniffed.byteLength < 16 && entry.compressedSize > prefix.byteLength) {
      const more = await source.read(head.dataStart, Math.min(entry.compressedSize, 64 * 1024), signal);
      sniffed = inflatePrefix(more, 512);
    }
    return sniffImageMime(sniffed);
  } catch {
    return null;
  }
}

interface PrefetchNeed {
  entry: ZipEntryInfo;
  /** 合并 Range 时希望一并覆盖的压缩数据字节数 */
  dataBytes: number;
}

interface PrefetchSegment {
  start: number;
  bytes: Uint8Array;
}

/** 优先从已批量预取的 Range 段切片返回，未覆盖时回退到原始随机源 */
class PrefetchedSource implements RandomAccessSource {
  constructor(
    private readonly base: RandomAccessSource,
    private readonly segments: readonly PrefetchSegment[]
  ) {}

  get size(): number {
    return this.base.size;
  }

  get etag(): string | undefined {
    return this.base.etag;
  }

  async read(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
    const start = Math.max(0, Math.floor(offset));
    const end = Math.min(this.size, start + Math.max(0, Math.floor(length)));
    if (end <= start) return new Uint8Array(0);
    for (const seg of this.segments) {
      const segEnd = seg.start + seg.bytes.byteLength;
      if (seg.start <= start && segEnd >= end) {
        return seg.bytes.subarray(start - seg.start, end - seg.start);
      }
    }
    return this.base.read(start, length, signal);
  }
}

/** 将相邻的小范围条目读取合并成较大的 Range 请求，避免逐条发数 KB 小请求 */
async function prefetchSource(
  source: RandomAccessSource,
  needs: readonly PrefetchNeed[],
  signal?: AbortSignal
): Promise<RandomAccessSource> {
  const wanted = needs
    .filter(n => !n.entry.encrypted && n.entry.localHeaderOffset >= 0 && n.dataBytes > 0)
    .map(n => {
      const start = n.entry.localHeaderOffset;
      const end = Math.min(source.size, start + 30 + LOCAL_HEADER_SLACK + n.dataBytes);
      return { start, end };
    })
    .filter(r => r.end > r.start)
    .sort((a, b) => a.start - b.start);
  const merged: { start: number; end: number }[] = [];
  for (const r of wanted) {
    const last = merged[merged.length - 1];
    if (
      last &&
      r.start - last.end <= PREFETCH_COALESCE_GAP &&
      Math.max(last.end, r.end) - last.start <= PREFETCH_COALESCE_MAX
    ) {
      last.end = Math.max(last.end, r.end);
    } else {
      merged.push({ ...r });
    }
  }
  if (merged.length === 0) return source;
  const segments: PrefetchSegment[] = new Array(merged.length);
  await mapLimit(merged, SPARSE_CONCURRENCY, async (r, i) => {
    throwIfAborted(signal);
    segments[i] = { start: r.start, bytes: await source.read(r.start, r.end - r.start, signal) };
  });
  return new PrefetchedSource(source, segments);
}

export interface PrepareSparseOptions {
  signal?: AbortSignal;
  onProgress?: (ratio: number) => void;
  /** meta：预取非媒体条目；indexOnly：只读目录（如压缩包浏览器），全部条目延迟到渲染期按需读取 */
  mode?: SparseEntryMode;
}

/**
 * 稀疏预取：并发读取元数据条目字节，并对延迟的图片条目嗅探前缀 MIME，生成可传给 Worker 的稀疏容器描述。
 */
export async function prepareSparseZip(
  source: RandomAccessSource,
  entries: ZipEntryInfo[],
  limits: Limits,
  opts: PrepareSparseOptions = {}
): Promise<ZipSparseData> {
  const signal = opts.signal;
  const mode = opts.mode ?? "meta";
  const loaded: Record<string, Uint8Array> = {};
  const deferred: Record<string, string> = {};
  const metaEntries: ZipEntryInfo[] = [];
  for (const e of entries) {
    if (isDirectoryEntry(e)) {
      loaded[e.name] = new Uint8Array(0);
      continue;
    }
    if (mode === "indexOnly" || shouldDeferZipEntry(e)) {
      deferred[e.name] = "";
      continue;
    }
    metaEntries.push(e);
  }
  throwIfAborted(signal);

  const sniffCandidates: ZipEntryInfo[] = [];
  if (mode === "meta") {
    for (const e of entries) {
      if (deferred[e.name] === undefined || e.size <= 0) continue;
      const guessedImage = guessImageMimeByName(e.name);
      if (guessedImage) {
        deferred[e.name] = guessedImage;
        continue;
      }
      const guessedMedia = guessMediaMimeByName(e.name);
      if (guessedMedia) {
        deferred[e.name] = guessedMedia;
        continue;
      }
      if (SNIFF_IMAGE_EXT.test(entryExt(e.name))) sniffCandidates.push(e);
    }
  }
  const needs: PrefetchNeed[] = [];
  if (mode === "meta") {
    for (const e of metaEntries) {
      if (e.compressedSize > 0) needs.push({ entry: e, dataBytes: e.compressedSize });
    }
    for (const e of sniffCandidates) {
      if (e.method !== 0 && e.method !== 8) continue;
      if (e.size > limits.maxZipEntryBytes) continue;
      needs.push({ entry: e, dataBytes: Math.min(e.compressedSize, SNIFF_PREFIX_BYTES) });
    }
  }
  const buffered = await prefetchSource(source, needs, signal);

  let metaDone = 0;
  await mapLimit(metaEntries, SPARSE_CONCURRENCY, async e => {
    throwIfAborted(signal);
    loaded[e.name] = await readZipEntryFromSource(buffered, e, limits, signal);
    metaDone++;
    opts.onProgress?.(metaEntries.length ? (metaDone / metaEntries.length) * 0.8 : 0.8);
  });

  if (mode === "meta") {
    let sniffDone = 0;
    await mapLimit(sniffCandidates, SPARSE_CONCURRENCY, async e => {
      throwIfAborted(signal);
      const mime = await sniffZipEntryMimeFromSource(buffered, e, limits, signal);
      deferred[e.name] = mime ?? "";
      sniffDone++;
      opts.onProgress?.(0.8 + (sniffCandidates.length ? (sniffDone / sniffCandidates.length) * 0.2 : 0.2));
    });
  }
  opts.onProgress?.(1);
  throwIfAborted(signal);
  return { container: "zip", entries, loaded, deferred };
}

/**
 * 创建渲染期延迟资产加载器：按条目名缓存（含并发去重），经随机访问源按需读取并解压。
 */
export function createSparseAssetLoader(
  source: RandomAccessSource,
  sparse: ZipSparseData,
  limits: Limits,
  signal?: AbortSignal
): (ref: LazyAssetRef) => Promise<Uint8Array> {
  const index = new Map<string, ZipEntryInfo>();
  for (const e of sparse.entries) {
    if (!index.has(e.name)) index.set(e.name, e);
  }
  const cache = new Map<string, Promise<Uint8Array>>();
  return (ref: LazyAssetRef): Promise<Uint8Array> => {
    if (ref.container !== "zip") {
      return Promise.reject(new OpenLoomFileViewerError("PARSE_FAILED", `不支持的延迟资产容器：${ref.container}`));
    }
    const preloaded = sparse.loaded[ref.entry];
    if (preloaded) return Promise.resolve(preloaded);
    const existing = cache.get(ref.entry);
    if (existing) return existing;
    const entry = index.get(ref.entry);
    if (!entry) {
      return Promise.reject(new OpenLoomFileViewerError("CORRUPT", `ZIP 中缺少条目：${ref.entry}`));
    }
    const task = readZipEntryFromSource(source, entry, limits, signal);
    cache.set(ref.entry, task);
    task.catch(() => cache.delete(ref.entry));
    return task;
  };
}

/** 通过随机访问源读取完整内容（降级整包或小文件）：分块顺序读取并拼接 */
export async function readAllFromRange(source: RandomAccessSource, signal?: AbortSignal): Promise<ArrayBuffer> {
  const total = source.size;
  const out = new Uint8Array(total);
  let offset = 0;
  while (offset < total) {
    throwIfAborted(signal);
    const len = Math.min(READ_CHUNK_BYTES, total - offset);
    const part = await source.read(offset, len, signal);
    if (part.byteLength === 0) {
      throw new OpenLoomFileViewerError("PARSE_FAILED", "读取文件失败：内容不完整");
    }
    out.set(part.subarray(0, Math.min(part.byteLength, len)), offset);
    offset += part.byteLength;
  }
  return out.buffer;
}
