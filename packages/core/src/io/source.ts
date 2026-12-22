import { OpenLoomFileViewerError } from "../errors";
import { createAbortController } from "../util/abort";
import {
  BlobRangeSource,
  probeUrlRange,
  RANGE_PROBE_HEAD_BYTES,
  type RandomAccessSource
} from "./range";
import { readAllFromRange } from "./sparse";

/** 输入源：支持二进制、Blob/File、URL 字符串、Request 对象 */
export type DocumentSource = ArrayBuffer | Uint8Array | Blob | string | Request;

/** 默认启用按需读取（HTTP Range / Blob 分片）的文件大小阈值：10MB */
export const DEFAULT_RANGE_THRESHOLD_BYTES = 10 * 1024 * 1024;

export interface ReadSourceOptions {
  maxBytes?: number;
  signal?: AbortSignal;
  name?: string;
  onProgress?: (ratio: number) => void;
  /** 仅 URL 字符串输入生效：传给 fetch 的自定义请求参数（method / headers / credentials / body 等） */
  request?: RequestInit;
}

export interface ReadSourceResult {
  buf: ArrayBuffer;
  name?: string;
}

function checkSize(size: number, maxBytes: number): void {
  if (size > maxBytes) {
    throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", `文件大小 ${size} 字节超过上限 ${maxBytes} 字节`);
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new OpenLoomFileViewerError("ABORTED", "操作已取消");
}

export function extFromName(name: string | undefined): string | undefined {
  if (!name) return undefined;
  const clean = name.split(/[?#]/)[0];
  const base = clean.split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return undefined;
  return base.slice(dot + 1).toLowerCase();
}

function isArrayBufferSource(source: unknown): source is ArrayBuffer {
  if (source instanceof ArrayBuffer) return true;
  // 跨 realm（jsdom / iframe / worker 传递）时 instanceof 不可靠，用内部标签兜底
  return typeof source === "object" && source !== null && Object.prototype.toString.call(source) === "[object ArrayBuffer]";
}

/** Blob/File → ArrayBuffer：优先原生 arrayBuffer()（Safari 14+），旧环境回退 FileReader */
function readBlobArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  const blobLike = blob as Blob & { arrayBuffer?: () => Promise<ArrayBuffer> };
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
    try {
      reader.readAsArrayBuffer(blob);
    } catch (err) {
      reject(new OpenLoomFileViewerError("PARSE_FAILED", `读取文件失败：${err instanceof Error ? err.message : String(err)}`, { cause: err }));
    }
  });
}

function mergeSignals(a?: AbortSignal, b?: AbortSignal): AbortSignal | undefined {
  if (!a) return b;
  if (!b) return a;
  const ctrl = createAbortController();
  if (a.aborted || b.aborted) {
    ctrl.abort();
    return ctrl.signal;
  }
  const onAbort = (): void => ctrl.abort();
  a.addEventListener("abort", onAbort, { once: true });
  b.addEventListener("abort", onAbort, { once: true });
  return ctrl.signal;
}

async function fetchSource(
  input: string | Request,
  init: RequestInit,
  signal: AbortSignal | undefined,
  opts: ReadSourceOptions,
  max: number
): Promise<ReadSourceResult> {
  if (typeof fetch !== "function") {
    throw new OpenLoomFileViewerError("PARSE_FAILED", "当前环境不支持通过 URL 读取文件");
  }
  // 仅原生存在 AbortController 时传入 signal：旧浏览器（无 AbortSignal）的 fetch 不认识该选项
  if (typeof AbortController !== "undefined" && signal) init.signal = signal;
  let res: Response;
  try {
    res = await fetch(input, init);
  } catch (err) {
    if (signal?.aborted) throw new OpenLoomFileViewerError("ABORTED", "操作已取消", { cause: err });
    throw new OpenLoomFileViewerError("PARSE_FAILED", `读取文件失败：${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
  if (!res.ok) throw new OpenLoomFileViewerError("PARSE_FAILED", `读取文件失败：HTTP ${res.status}`);
  const declaredLen = Number(res.headers && typeof res.headers.get === "function" ? res.headers.get("content-length") : NaN);
  if (Number.isFinite(declaredLen) && declaredLen > max) {
    try {
      res.body?.cancel?.();
    } catch {
      /* ignore */
    }
    checkSize(declaredLen, max);
  }
  const buf = await res.arrayBuffer();
  checkSize(buf.byteLength, max);
  const url = typeof input === "string" ? input : input.url;
  const name = opts.name ?? decodeURIComponent(url.split(/[?#]/)[0].split("/").pop() || "");
  opts.onProgress?.(1);
  return { buf, name: name || undefined };
}

export interface OpenSourceOptions extends ReadSourceOptions {
  /** 超过该大小且支持随机读取的源启用按需读取（<=0 表示禁用；未传时不启用） */
  rangeThresholdBytes?: number;
}

/** openSource 结果：整包字节（buf）与随机访问源（range）二选一 */
export interface OpenedInput {
  /** 整包字节（非稀疏模式） */
  buf?: ArrayBuffer;
  /** 随机访问源（仅当源支持随机读取且大小超过阈值） */
  range?: RandomAccessSource;
  /** 头部字节（嗅探用；整包模式下为整包视图） */
  head: Uint8Array;
  size: number;
  name?: string;
}

function safeDecodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

async function openUrlSource(
  url: string,
  opts: OpenSourceOptions
): Promise<OpenedInput> {
  const max = opts.maxBytes ?? Number.MAX_SAFE_INTEGER;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url);
  if (scheme && !/^https?$/i.test(scheme[1])) {
    // data:/blob: 等非 HTTP 协议不支持 Range：走原有整包读取
    const { buf, name } = await readSource(url, opts);
    return { buf, head: new Uint8Array(buf), size: buf.byteLength, name };
  }
  const init: RequestInit = opts.request ? { ...opts.request } : {};
  const requestSignal = init.signal ?? undefined;
  delete init.signal;
  const signal = mergeSignals(opts.signal, requestSignal);
  const probe = await probeUrlRange(url, { init, signal, maxBytes: max, name: opts.name });
  if (probe.source && probe.head) {
    if (probe.size > (opts.rangeThresholdBytes ?? 0)) {
      opts.onProgress?.(0.05);
      return { range: probe.source, head: probe.head, size: probe.size, name: probe.name };
    }
    // 小文件虽支持 Range：直接由随机源读完整包，避免再发一次整包请求
    const buf = await readAllFromRange(probe.source, signal);
    opts.onProgress?.(1);
    return { buf, head: new Uint8Array(buf), size: buf.byteLength, name: probe.name };
  }
  // 服务端忽略 Range 返回 200：probe.full 已是整包
  const full = probe.full ?? new ArrayBuffer(0);
  opts.onProgress?.(1);
  return {
    buf: full,
    head: new Uint8Array(full).subarray(0, RANGE_PROBE_HEAD_BYTES),
    size: full.byteLength,
    name: probe.name ?? opts.name
  };
}

/**
 * 打开输入源：大于阈值的 URL / Blob 源保留随机访问能力（不下载整包），
 * 其余（二进制、小文件、不支持 Range 的服务端）直接读成整包 ArrayBuffer。
 */
export async function openSource(source: DocumentSource, opts: OpenSourceOptions = {}): Promise<OpenedInput> {
  const max = opts.maxBytes ?? Number.MAX_SAFE_INTEGER;
  const threshold = opts.rangeThresholdBytes ?? 0;
  throwIfAborted(opts.signal);

  if (threshold > 0) {
    if (typeof Blob !== "undefined" && source instanceof Blob) {
      checkSize(source.size, max);
      const name = opts.name ?? (typeof File !== "undefined" && source instanceof File ? source.name : undefined);
      if (source.size > threshold) {
        const range = new BlobRangeSource(source);
        const head = await range.read(0, Math.min(source.size, RANGE_PROBE_HEAD_BYTES), opts.signal);
        opts.onProgress?.(0.05);
        return { range, head, size: source.size, name };
      }
      const buf = await readBlobArrayBuffer(source);
      opts.onProgress?.(1);
      return { buf, head: new Uint8Array(buf), size: buf.byteLength, name };
    }
    if (typeof source === "string") {
      const method = (opts.request?.method ?? "GET").toUpperCase();
      if (method === "GET") return openUrlSource(source, opts);
    }
  }

  const { buf, name } = await readSource(source, opts);
  return { buf, head: new Uint8Array(buf), size: buf.byteLength, name };
}

/** 把任意受支持的输入源读成 ArrayBuffer（统一为本区间精确长度的 ArrayBuffer） */
export async function readSource(source: DocumentSource, opts: ReadSourceOptions = {}): Promise<ReadSourceResult> {
  const max = opts.maxBytes ?? Number.MAX_SAFE_INTEGER;
  throwIfAborted(opts.signal);

  if (isArrayBufferSource(source)) {
    checkSize(source.byteLength, max);
    opts.onProgress?.(1);
    return { buf: source, name: opts.name };
  }

  if (ArrayBuffer.isView(source)) {
    const view = source as ArrayBufferView;
    checkSize(view.byteLength, max);
    const copy = view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer;
    opts.onProgress?.(1);
    return { buf: copy, name: opts.name };
  }

  if (typeof source === "string") {
    const init: RequestInit = opts.request ? { ...opts.request } : {};
    const requestSignal = init.signal ?? undefined;
    delete init.signal;
    return fetchSource(source, init, mergeSignals(opts.signal, requestSignal), opts, max);
  }

  if (typeof Request !== "undefined" && source instanceof Request) {
    return fetchSource(source, {}, mergeSignals(opts.signal, source.signal), opts, max);
  }

  if (typeof Blob !== "undefined" && source instanceof Blob) {
    checkSize(source.size, max);
    const buf = await readBlobArrayBuffer(source);
    const name = opts.name ?? (typeof File !== "undefined" && source instanceof File ? source.name : undefined);
    opts.onProgress?.(1);
    return { buf, name };
  }

  throw new OpenLoomFileViewerError("PARSE_FAILED", "不支持的输入源类型");
}
