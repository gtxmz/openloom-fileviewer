import { OpenLoomFileViewerError } from "../errors";
import { createAbortController } from "../util/abort";

/**
 * 可随机读取的二进制源：大文件「边下边解析」的基础，
 * 对应 HTTP Range（URL）与 Blob.slice（本地文件）两种实现。
 */
export interface RandomAccessSource {
  /** 文件总字节数 */
  readonly size: number;
  /** 源内容版本标识（HTTP ETag），用于 Range 续读时校验文件未被替换 */
  readonly etag?: string;
  /** 读取 [offset, offset + length) 字节；越界自动截断到末尾 */
  read(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array>;
}

/** 探测阶段顺带给出的首段字节上限（足够识别容器魔数与格式嗅探） */
export const RANGE_PROBE_HEAD_BYTES = 64 * 1024;

/** 对同一源的并发 Range 请求上限 */
const DEFAULT_MAX_CONCURRENCY = 6;

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new OpenLoomFileViewerError("ABORTED", "操作已取消");
}

/** 探测到支持 Range，但续读时服务端忽略 Range（返回 200 整包）时抛出，调用方可降级整包读取 */
export class RangeUnsupportedError extends Error {
  constructor(message = "服务端不支持 Range 按需读取") {
    super(message);
    this.name = "RangeUnsupportedError";
  }
}

/** 并发闸门：限制对同一源的并发 Range 请求数（避免大量条目请求打满连接） */
class ConcurrencyGate {
  private active = 0;
  private readonly waiters: (() => void)[] = [];

  constructor(private readonly max: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) {
      await new Promise<void>(resolve => this.waiters.push(resolve));
    }
    this.active++;
    try {
      return await task();
    } finally {
      this.active--;
      const next = this.waiters.shift();
      if (next) next();
    }
  }
}

function mergeHeaders(base: HeadersInit | undefined, extra: Record<string, string>): Headers {
  const headers = new Headers(base);
  for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  return headers;
}

/** 解析 Content-Range 响应头（区间形式 start-end/total 或通配总量形式）；total 未知或格式非法返回 null */
export function parseContentRange(value: string | null): { start: number; end: number; total: number } | null {
  if (!value) return null;
  const m = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(value.trim());
  if (m) return { start: Number(m[1]), end: Number(m[2]), total: Number(m[3]) };
  const star = /^bytes\s+\d+-\d+\/(\*)$/i.exec(value.trim());
  if (star) return null;
  return null;
}

/** 供上层判断 416/总量：解析通配形式（星号后接 /total）的 Content-Range */
function parseUnsatisfiedTotal(value: string | null): number | null {
  if (!value) return null;
  const m = /^bytes\s+\*\/(\d+)$/i.exec(value.trim());
  return m ? Number(m[1]) : null;
}

export interface UrlRangeSourceInit {
  init?: RequestInit;
  signal?: AbortSignal;
  maxConcurrency?: number;
}

/** HTTP Range 随机访问源（fetch + Range/If-Range） */
export class UrlRangeSource implements RandomAccessSource {
  readonly size: number;
  readonly etag?: string;
  private readonly gate: ConcurrencyGate;
  private readonly init?: RequestInit;
  private readonly baseSignal?: AbortSignal;

  constructor(
    private readonly url: string,
    size: number,
    opts: UrlRangeSourceInit & { etag?: string } = {}
  ) {
    this.size = size;
    this.etag = opts.etag;
    this.init = opts.init;
    this.baseSignal = opts.signal;
    this.gate = new ConcurrencyGate(opts.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY);
  }

  async read(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
    const outer = signal ?? this.baseSignal;
    throwIfAborted(outer);
    if (typeof fetch !== "function") {
      throw new OpenLoomFileViewerError("PARSE_FAILED", "当前环境不支持通过 URL 读取文件");
    }
    const start = Math.max(0, Math.floor(offset));
    const end = Math.min(this.size, start + Math.max(0, Math.floor(length)));
    if (end <= start) return new Uint8Array(0);

    return this.gate.run(async () => {
      throwIfAborted(outer);
      const reqSignal = this.combineSignal(outer);
      const headers = mergeHeaders(this.init?.headers, {
        Range: `bytes=${start}-${end - 1}`,
        ...(this.etag ? { "If-Range": this.etag } : {})
      });
      const init: RequestInit = { ...this.init, headers };
      if (typeof AbortController !== "undefined" && reqSignal) init.signal = reqSignal;
      let res: Response;
      try {
        res = await fetch(this.url, init);
      } catch (err) {
        if (outer?.aborted) throw new OpenLoomFileViewerError("ABORTED", "操作已取消", { cause: err });
        throw new OpenLoomFileViewerError(
          "PARSE_FAILED",
          `读取文件失败：${err instanceof Error ? err.message : String(err)}`,
          { cause: err }
        );
      }
      if (res.status === 206) {
        const cr = parseContentRange(res.headers.get("content-range"));
        if (cr && cr.total !== this.size) {
          cancelBody(res);
          throw new OpenLoomFileViewerError("CORRUPT", "文件内容已变化（长度不一致），请重新打开");
        }
        if (cr && cr.start !== start) {
          cancelBody(res);
          throw new OpenLoomFileViewerError("PARSE_FAILED", "Range 响应起点不符");
        }
        const buf = new Uint8Array(await res.arrayBuffer());
        if (buf.byteLength !== end - start) {
          throw new OpenLoomFileViewerError(
            "PARSE_FAILED",
            `Range 响应长度不符（期望 ${end - start}，实际 ${buf.byteLength}）`
          );
        }
        return buf;
      }
      if (res.status === 416) {
        cancelBody(res);
        const total = parseUnsatisfiedTotal(res.headers.get("content-range"));
        if (total !== null && total !== this.size) {
          throw new OpenLoomFileViewerError("CORRUPT", "文件内容已变化（长度不一致），请重新打开");
        }
        throw new OpenLoomFileViewerError("CORRUPT", "Range 请求越界");
      }
      if (res.status === 200) {
        // If-Range 失配或服务端未按 Range 返回：一律取消整包响应，避免悄悄下载整个文件
        cancelBody(res);
        if (this.etag) {
          throw new OpenLoomFileViewerError("CORRUPT", "文件内容已变化（ETag 不一致），请重新打开");
        }
        throw new RangeUnsupportedError();
      }
      cancelBody(res);
      throw new OpenLoomFileViewerError("PARSE_FAILED", `读取文件失败：HTTP ${res.status}`);
    });
  }

  private combineSignal(signal: AbortSignal | undefined): AbortSignal | undefined {
    const inner = this.init?.signal;
    if (!inner || inner === signal) return signal ?? undefined;
    if (!signal) return inner;
    return combineSignals(signal, inner);
  }
}

function cancelBody(res: Response): void {
  try {
    res.body?.cancel?.();
  } catch {
    /* ignore */
  }
}

function combineSignals(a: AbortSignal, b: AbortSignal): AbortSignal {
  const ctrl = createAbortController();
  const onAbort = (): void => ctrl.abort();
  if (a.aborted || b.aborted) {
    ctrl.abort();
    return ctrl.signal;
  }
  a.addEventListener("abort", onAbort, { once: true });
  b.addEventListener("abort", onAbort, { once: true });
  return ctrl.signal;
}

function readBlobSlice(part: Blob): Promise<ArrayBuffer> {
  const blobLike = part as Blob & { arrayBuffer?: () => Promise<ArrayBuffer> };
  if (typeof blobLike.arrayBuffer === "function") return blobLike.arrayBuffer();
  return new Promise<ArrayBuffer>((resolve, reject) => {
    if (typeof FileReader === "undefined") {
      reject(new OpenLoomFileViewerError("PARSE_FAILED", "当前环境不支持读取 Blob/File"));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) resolve(reader.result);
      else reject(new OpenLoomFileViewerError("PARSE_FAILED", "读取文件失败：结果不是二进制数据"));
    };
    reader.onerror = () => reject(new OpenLoomFileViewerError("PARSE_FAILED", "读取文件失败"));
    reader.readAsArrayBuffer(part);
  });
}

/** Blob/File 随机访问源（Blob.slice 按需读取，本地大文件同样避免整包读入内存） */
export class BlobRangeSource implements RandomAccessSource {
  constructor(private readonly blob: Blob) {}

  get size(): number {
    return this.blob.size;
  }

  async read(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
    throwIfAborted(signal);
    const start = Math.max(0, Math.floor(offset));
    const end = Math.min(this.blob.size, start + Math.max(0, Math.floor(length)));
    if (end <= start) return new Uint8Array(0);
    const buf = await readBlobSlice(this.blob.slice(start, end));
    throwIfAborted(signal);
    return new Uint8Array(buf);
  }
}

export interface UrlRangeProbeResult {
  /** Range 可用时为随机访问源，并附带探测时读到的首段字节 */
  source?: RandomAccessSource;
  head?: Uint8Array;
  /** 服务端忽略 Range（返回 200）：直接拿到的整包数据 */
  full?: ArrayBuffer;
  /** 从 URL 推导的文件名 */
  name?: string;
  /** 文件总大小 */
  size: number;
}

function checkMaxBytes(size: number, maxBytes: number): void {
  if (size > maxBytes) {
    throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", `文件大小 ${size} 字节超过上限 ${maxBytes} 字节`);
  }
}

function urlFileName(url: string): string | undefined {
  const clean = url.split(/[?#]/)[0];
  const seg = clean.split("/").pop() || "";
  try {
    const decoded = decodeURIComponent(seg);
    return decoded || undefined;
  } catch {
    return seg || undefined;
  }
}

/**
 * 探测 URL 源是否支持 Range：
 * 发送 `Range: bytes=0-65535`，206 返回随机源与首段字节；200 返回整包数据（服务端不支持 Range）；
 * 期间顺带完成大小上限校验，避免超限文件被整包下载。
 */
export async function probeUrlRange(
  url: string,
  opts: { init?: RequestInit; signal?: AbortSignal; maxBytes: number; name?: string } = { maxBytes: Number.MAX_SAFE_INTEGER }
): Promise<UrlRangeProbeResult> {
  if (typeof fetch !== "function") {
    throw new OpenLoomFileViewerError("PARSE_FAILED", "当前环境不支持通过 URL 读取文件");
  }
  throwIfAborted(opts.signal);
  const { init: rawInit, signal, maxBytes } = opts;
  const name = opts.name ?? urlFileName(url);
  const headers = mergeHeaders(rawInit?.headers, { Range: `bytes=0-${RANGE_PROBE_HEAD_BYTES - 1}` });
  const init: RequestInit = { ...rawInit, headers };
  const reqSignal = rawInit?.signal && signal && rawInit.signal !== signal
    ? combineSignals(signal, rawInit.signal)
    : signal ?? rawInit?.signal;
  if (typeof AbortController !== "undefined" && reqSignal) init.signal = reqSignal;
  else delete init.signal;

  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (err) {
    if (reqSignal?.aborted) throw new OpenLoomFileViewerError("ABORTED", "操作已取消", { cause: err });
    throw new OpenLoomFileViewerError(
      "PARSE_FAILED",
      `读取文件失败：${err instanceof Error ? err.message : String(err)}`,
      { cause: err }
    );
  }

  if (res.status === 206) {
    const cr = parseContentRange(res.headers.get("content-range"));
    if (!cr || !(cr.total >= 0)) {
      // Content-Range 不完整（如 total=*）：无法随机定位，读完整包降级
      const len = Number(res.headers.get("content-length"));
      if (Number.isFinite(len) && len > maxBytes) {
        cancelBody(res);
        checkMaxBytes(len, maxBytes);
      }
      // 已发的 Range 请求只拿到一段，重新整包读取
      cancelBody(res);
      const full = await readFullResponse(url, rawInit, signal, maxBytes);
      return { full, head: new Uint8Array(full).subarray(0, RANGE_PROBE_HEAD_BYTES), name, size: full.byteLength };
    }
    checkMaxBytes(cr.total, maxBytes);
    const headBuf = new Uint8Array(await res.arrayBuffer());
    const head = headBuf.subarray(0, Math.min(headBuf.byteLength, cr.total));
    const etag = res.headers.get("etag") || undefined;
    const source = new UrlRangeSource(url, cr.total, {
      init: rawInit ? { ...rawInit, headers: rawInit.headers } : undefined,
      etag,
      signal: undefined
    });
    return { source, head, name, size: cr.total };
  }

  if (res.status === 200) {
    const declared = Number(res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > maxBytes) {
      cancelBody(res);
      checkMaxBytes(declared, maxBytes);
    }
    const full = await res.arrayBuffer();
    checkMaxBytes(full.byteLength, maxBytes);
    return {
      full,
      head: new Uint8Array(full).subarray(0, RANGE_PROBE_HEAD_BYTES),
      name,
      size: full.byteLength
    };
  }

  if (res.status === 416) {
    cancelBody(res);
    const total = parseUnsatisfiedTotal(res.headers.get("content-range"));
    if (total === 0) {
      // 空文件：Range 0-65535 不可满足，返回空 buffer
      return { full: new ArrayBuffer(0), head: new Uint8Array(0), name, size: 0 };
    }
    cancelBody(res);
    throw new OpenLoomFileViewerError("CORRUPT", "Range 探测失败：文件大小异常");
  }

  cancelBody(res);
  throw new OpenLoomFileViewerError("PARSE_FAILED", `读取文件失败：HTTP ${res.status}`);
}

async function readFullResponse(
  url: string,
  init: RequestInit | undefined,
  signal: AbortSignal | undefined,
  maxBytes: number
): Promise<ArrayBuffer> {
  const plain: RequestInit = { ...init };
  if (typeof AbortController !== "undefined" && signal) plain.signal = signal;
  else delete plain.signal;
  const res = await fetch(url, plain);
  if (!res.ok) throw new OpenLoomFileViewerError("PARSE_FAILED", `读取文件失败：HTTP ${res.status}`);
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    cancelBody(res);
    checkMaxBytes(declared, maxBytes);
  }
  const buf = await res.arrayBuffer();
  checkMaxBytes(buf.byteLength, maxBytes);
  return buf;
}
