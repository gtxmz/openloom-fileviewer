import { OpenLoomFileViewerError } from "@open-loom.com/fileviewer-core";
import { SEVENZIP_WASM_BASE64 } from "./sevenzip-code";

/** wasm/sevenzip_dec.c 返回码 */
export const SZ_WASM_OK = 0;
export const SZ_WASM_ARG = 1;
export const SZ_WASM_DATA = 2;
export const SZ_WASM_OUT_LIMIT = 3;
export const SZ_WASM_UNSUPPORTED = 4;

/** BCJ 分支转换器编号（与 wasm/sevenzip_dec.c 的 sz_bcj_filter 一致） */
export const BCJ_FILTER_X86 = 1;
export const BCJ_FILTER_PPC = 2;
export const BCJ_FILTER_IA64 = 3;
export const BCJ_FILTER_ARM = 4;
export const BCJ_FILTER_ARMT = 5;
export const BCJ_FILTER_SPARC = 6;

export interface SevenZipDecodeResult {
  /** 0 成功；1 参数/内存；2 数据损坏或输入不足；3 输出达到上限；4 不支持的参数 */
  status: number;
  /** 实际输出字节数；status 为 2 时可能为 0 */
  outLen: number;
}

interface SevenZipExports {
  memory: WebAssembly.Memory;
  sz_alloc: (size: number) => number;
  sz_reset: () => void;
  sz_lzma_decode: (
    props: number,
    propsLen: number,
    input: number,
    inputLen: number,
    out: number,
    outCap: number,
    outLenPtr: number
  ) => number;
  sz_lzma2_decode: (
    props: number,
    propsLen: number,
    input: number,
    inputLen: number,
    out: number,
    outCap: number,
    outLenPtr: number
  ) => number;
  sz_ppmd_decode: (
    props: number,
    propsLen: number,
    input: number,
    inputLen: number,
    out: number,
    outCap: number,
    outLenPtr: number
  ) => number;
  sz_bcj2_merge: (
    mainPtr: number,
    mainLen: number,
    callPtr: number,
    callLen: number,
    jumpPtr: number,
    jumpLen: number,
    rcPtr: number,
    rcLen: number,
    out: number,
    outCap: number,
    outLenPtr: number
  ) => number;
  sz_bcj_filter: (kind: number, data: number, len: number, startPos: number) => void;
  sz_delta_decode: (dist: number, data: number, len: number) => void;
}

const BASE64_TABLE = (() => {
  const table = new Int16Array(128).fill(-1);
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let i = 0; i < chars.length; i++) table[chars.charCodeAt(i)] = i;
  return table;
})();

function decodeBase64(input: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array((input.length * 3) >> 2);
  let outPos = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 128) continue;
    const value = BASE64_TABLE[code];
    if (value < 0) continue;
    acc = (acc << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[outPos++] = (acc >> bits) & 0xff;
    }
  }
  return outPos === out.length ? out : out.slice(0, outPos);
}

let cachedWasmBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedInstance: SevenZipWasm | null = null;
let pendingLoad: Promise<SevenZipWasm> | null = null;

function getWasmBytes(): Uint8Array<ArrayBuffer> {
  if (!cachedWasmBytes) cachedWasmBytes = decodeBase64(SEVENZIP_WASM_BASE64);
  return cachedWasmBytes;
}

function requireFunction(exports: WebAssembly.Exports, name: string): (...args: number[]) => number {
  const fn = exports[name];
  if (typeof fn !== "function") {
    throw new OpenLoomFileViewerError("PARSE_FAILED", `7z 解码内核缺少导出函数 ${name}`);
  }
  return fn as (...args: number[]) => number;
}

function readExports(instance: WebAssembly.Instance): SevenZipExports {
  const ex = instance.exports;
  const memory = ex.memory;
  if (!(memory instanceof WebAssembly.Memory)) {
    throw new OpenLoomFileViewerError("PARSE_FAILED", "7z 解码内核缺少内存导出");
  }
  return {
    memory,
    sz_alloc: requireFunction(ex, "sz_alloc"),
    sz_reset: requireFunction(ex, "sz_reset"),
    sz_lzma_decode: requireFunction(ex, "sz_lzma_decode"),
    sz_lzma2_decode: requireFunction(ex, "sz_lzma2_decode"),
    sz_ppmd_decode: requireFunction(ex, "sz_ppmd_decode"),
    sz_bcj2_merge: requireFunction(ex, "sz_bcj2_merge"),
    sz_bcj_filter: requireFunction(ex, "sz_bcj_filter"),
    sz_delta_decode: requireFunction(ex, "sz_delta_decode")
  };
}

/**
 * 7z 原语解码器的 WASM 封装（单实例、线性内存 bump arena）。
 * 调用约定：reset() 后按需 alloc()/writeBytes() 分配输入与输出区，再调用原语；
 * 每次分配或调用后 memory 可能增长，读写内存必须通过 bytes()/readBytes() 重新取视图。
 */
export class SevenZipWasm {
  private readonly ex: SevenZipExports;

  constructor(instance: WebAssembly.Instance) {
    this.ex = readExports(instance);
  }

  /** 重置 arena（此前分配的指针全部失效） */
  reset(): void {
    this.ex.sz_reset();
  }

  /** 在 arena 中分配 size 字节（16 字节对齐），返回线性内存指针 */
  alloc(size: number): number {
    const ptr = this.ex.sz_alloc(size >>> 0) >>> 0;
    if (size > 0 && ptr === 0) {
      throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", "7z 解码内存分配失败");
    }
    return ptr;
  }

  /** 当前线性内存的字节视图（memory 增长后必须重新调用） */
  bytes(): Uint8Array {
    return new Uint8Array(this.ex.memory.buffer);
  }

  /** 分配并拷贝一段字节，返回指针 */
  writeBytes(data: Uint8Array): number {
    const ptr = this.alloc(data.byteLength);
    if (data.byteLength > 0) this.bytes().set(data, ptr);
    return ptr;
  }

  /** 从线性内存拷贝出 length 字节 */
  readBytes(ptr: number, length: number): Uint8Array {
    return this.bytes().slice(ptr, ptr + length);
  }

  lzmaDecode(
    propsPtr: number,
    propsLen: number,
    inputPtr: number,
    inputLen: number,
    outPtr: number,
    outCap: number
  ): SevenZipDecodeResult {
    return this.runDecode((outLenPtr) =>
      this.ex.sz_lzma_decode(propsPtr, propsLen, inputPtr, inputLen, outPtr, outCap, outLenPtr)
    );
  }

  lzma2Decode(
    propsPtr: number,
    propsLen: number,
    inputPtr: number,
    inputLen: number,
    outPtr: number,
    outCap: number
  ): SevenZipDecodeResult {
    return this.runDecode((outLenPtr) =>
      this.ex.sz_lzma2_decode(propsPtr, propsLen, inputPtr, inputLen, outPtr, outCap, outLenPtr)
    );
  }

  ppmdDecode(
    propsPtr: number,
    propsLen: number,
    inputPtr: number,
    inputLen: number,
    outPtr: number,
    outCap: number
  ): SevenZipDecodeResult {
    return this.runDecode((outLenPtr) =>
      this.ex.sz_ppmd_decode(propsPtr, propsLen, inputPtr, inputLen, outPtr, outCap, outLenPtr)
    );
  }

  bcj2Merge(
    mainPtr: number,
    mainLen: number,
    callPtr: number,
    callLen: number,
    jumpPtr: number,
    jumpLen: number,
    rcPtr: number,
    rcLen: number,
    outPtr: number,
    outCap: number
  ): SevenZipDecodeResult {
    return this.runDecode((outLenPtr) =>
      this.ex.sz_bcj2_merge(
        mainPtr,
        mainLen,
        callPtr,
        callLen,
        jumpPtr,
        jumpLen,
        rcPtr,
        rcLen,
        outPtr,
        outCap,
        outLenPtr
      )
    );
  }

  bcjFilter(kind: number, dataPtr: number, length: number, startPos = 0): void {
    this.ex.sz_bcj_filter(kind, dataPtr, length, startPos);
  }

  deltaDecode(distance: number, dataPtr: number, length: number): void {
    this.ex.sz_delta_decode(distance, dataPtr, length);
  }

  private runDecode(call: (outLenPtr: number) => number): SevenZipDecodeResult {
    // outLen 槽在输入/输出区之后分配，避免覆盖调用方已写入的数据
    const outLenPtr = this.alloc(4);
    let status: number;
    try {
      status = call(outLenPtr) | 0;
    } catch (err) {
      if (err instanceof OpenLoomFileViewerError) throw err;
      throw new OpenLoomFileViewerError("CORRUPT", "7z 解码内核执行异常", { cause: err });
    }
    const outLen = new DataView(this.ex.memory.buffer).getUint32(outLenPtr, true);
    return { status, outLen };
  }
}

/** 同步获取单例（首次调用同步编译 wasm，适合已处于 Worker/异步任务中的场景） */
export function getSevenZipWasm(): SevenZipWasm {
  if (cachedInstance) return cachedInstance;
  try {
    const module = new WebAssembly.Module(getWasmBytes() as BufferSource);
    cachedInstance = new SevenZipWasm(new WebAssembly.Instance(module, {}));
    return cachedInstance;
  } catch (err) {
    if (err instanceof OpenLoomFileViewerError) throw err;
    throw new OpenLoomFileViewerError("PARSE_FAILED", "7z 解码内核初始化失败", { cause: err });
  }
}

/** 异步获取单例（优先异步实例化，避免主线程同步编译大块 wasm） */
export function loadSevenZipWasm(): Promise<SevenZipWasm> {
  if (cachedInstance) return Promise.resolve(cachedInstance);
  if (!pendingLoad) {
    pendingLoad = WebAssembly.instantiate(getWasmBytes() as BufferSource, {})
      .then(result => {
        cachedInstance = new SevenZipWasm(result.instance);
        return cachedInstance;
      })
      .catch(err => {
        throw new OpenLoomFileViewerError("PARSE_FAILED", "7z 解码内核初始化失败", { cause: err });
      })
      .finally(() => {
        pendingLoad = null;
      });
  }
  return pendingLoad;
}

/** 把 wasm 返回码映射为插件统一错误（status 3 在调用方确认确实超限时才使用） */
export function sevenZipWasmError(status: number, message: string): OpenLoomFileViewerError {
  if (status === SZ_WASM_DATA) return new OpenLoomFileViewerError("CORRUPT", message);
  if (status === SZ_WASM_UNSUPPORTED) return new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", message);
  if (status === SZ_WASM_OUT_LIMIT || status === SZ_WASM_ARG) {
    return new OpenLoomFileViewerError("LIMIT_EXCEEDED", message);
  }
  return new OpenLoomFileViewerError("CORRUPT", message);
}
