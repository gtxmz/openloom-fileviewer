import { Inflate } from "fflate";
import { OpenLoomFileViewerError, type Limits, type ParseContext } from "@open-loom.com/fileviewer-core";
import { crc32 } from "./crc32";
import {
  BCJ_FILTER_ARM,
  BCJ_FILTER_ARMT,
  BCJ_FILTER_IA64,
  BCJ_FILTER_PPC,
  BCJ_FILTER_SPARC,
  BCJ_FILTER_X86,
  SZ_WASM_ARG,
  SZ_WASM_OK,
  SZ_WASM_OUT_LIMIT,
  SZ_WASM_UNSUPPORTED,
  getSevenZipWasm,
  loadSevenZipWasm,
  sevenZipWasmError,
  type SevenZipWasm
} from "./sevenzip-wasm";

const SEVEN_Z_MAGIC = [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c];

const ID_END = 0x00;
const ID_HEADER = 0x01;
const ID_ARCHIVE_PROPERTIES = 0x02;
const ID_ADDITIONAL_STREAMS_INFO = 0x03;
const ID_MAIN_STREAMS_INFO = 0x04;
const ID_FILES_INFO = 0x05;
const ID_PACK_INFO = 0x06;
const ID_UNPACK_INFO = 0x07;
const ID_SUB_STREAMS_INFO = 0x08;
const ID_SIZE = 0x09;
const ID_CRC = 0x0a;
const ID_FOLDER = 0x0b;
const ID_CODERS_UNPACK_SIZE = 0x0c;
const ID_NUM_UNPACK_STREAM = 0x0d;
const ID_EMPTY_STREAM = 0x0e;
const ID_EMPTY_FILE = 0x0f;
const ID_ANTI = 0x10;
const ID_NAME = 0x11;
const ID_ENCODED_HEADER = 0x17;

const CODER_COPY = 0x00;
const CODER_DELTA = 0x03;
const CODER_LZMA = 0x030101;
const CODER_LZMA2 = 0x21;
const CODER_PPMD = 0x030401;
const CODER_DEFLATE = 0x040108;
const CODER_BZIP2 = 0x040202;
const CODER_AES = 0x06f10701;
const CODER_BCJ_X86 = 0x03030103;
const CODER_BCJ_PPC = 0x03030205;
const CODER_BCJ_IA64 = 0x03030401;
const CODER_BCJ_ARM = 0x03030501;
const CODER_BCJ_ARMT = 0x03030701;
const CODER_BCJ_SPARC = 0x03030805;
const CODER_BCJ2 = 0x0303011b;

const CODER_NAMES: Record<number, string> = {
  [CODER_COPY]: "Copy",
  [CODER_DELTA]: "Delta",
  [CODER_LZMA]: "LZMA",
  [CODER_LZMA2]: "LZMA2",
  [CODER_PPMD]: "PPMd",
  [CODER_DEFLATE]: "Deflate",
  [CODER_BZIP2]: "BZip2",
  [CODER_AES]: "AES",
  [CODER_BCJ_X86]: "BCJ(x86)",
  [CODER_BCJ_PPC]: "BCJ(PPC)",
  [CODER_BCJ_IA64]: "BCJ(IA64)",
  [CODER_BCJ_ARM]: "BCJ(ARM)",
  [CODER_BCJ_ARMT]: "BCJ(ARMT)",
  [CODER_BCJ_SPARC]: "BCJ(SPARC)",
  [CODER_BCJ2]: "BCJ2"
};

const BCJ_KINDS: Record<number, number> = {
  [CODER_BCJ_X86]: BCJ_FILTER_X86,
  [CODER_BCJ_PPC]: BCJ_FILTER_PPC,
  [CODER_BCJ_IA64]: BCJ_FILTER_IA64,
  [CODER_BCJ_ARM]: BCJ_FILTER_ARM,
  [CODER_BCJ_ARMT]: BCJ_FILTER_ARMT,
  [CODER_BCJ_SPARC]: BCJ_FILTER_SPARC
};

/** BCJ 前缀解码额外读取的字节数（分支转换窗口） */
const BCJ_PREFIX_MARGIN = 64;
const MAX_ADDITIONAL_FOLDERS = 8;
const DEFLATE_CHUNK_SIZE = 4096;
const EMPTY_BYTES = new Uint8Array(0);

export interface SevenZipCoder {
  /** 方法 ID 数值；超出 32 位可表示范围时为 -1 */
  methodId: number;
  methodHex: string;
  methodName: string;
  numInStreams: number;
  props: Uint8Array;
}

export interface SevenZipFolder {
  coders: SevenZipCoder[];
  /** 每个 coder 的输入流起始全局索引 */
  coderInOffsets: number[];
  /** 绑定关系：全局输入流索引 -> 产出该输入流的 coder 输出索引 */
  boundOutByIn: Map<number, number>;
  mainOutIndex: number;
  unpackSizes: number[];
  unpackSize: number;
  packedIndices: number[];
  packByInIndex: Map<number, number>;
  /** 本 folder 消费的 pack 流大小（按 packedIndices 顺序） */
  packSizes: number[];
  /** 各 pack 流相对 folder 起始的偏移前缀和 */
  packOffsets: number[];
  /** 第一个 pack 流在源文件中的绝对偏移 */
  packBaseOffset: number;
  crc?: number;
  numUnpackStreams: number;
  subSizes: number[];
  subCrcs: (number | undefined)[];
  encrypted: boolean;
  unsupportedCoder?: string;
}

export interface SevenZipEntry {
  name: string;
  isDir: boolean;
  size: number;
  crc?: number;
  folderIndex?: number;
  offsetInFolder: number;
  encrypted: boolean;
  unsupportedCoder?: string;
}

export interface SevenZipContainer {
  folders: SevenZipFolder[];
  entries: SevenZipEntry[];
}

export interface SevenZipParseOptions {
  name?: string;
  ctx?: Pick<ParseContext, "throwIfAborted" | "progress">;
}

interface RawFolder {
  coders: SevenZipCoder[];
  coderInOffsets: number[];
  boundOutByIn: Map<number, number>;
  packedIndices: number[];
  mainOutIndex: number;
}

interface StreamsInfoResult {
  folders: SevenZipFolder[];
  dataPos: number;
}

interface DecodeEnv {
  source: Uint8Array;
  wasm: SevenZipWasm;
}

function corrupt(message: string, cause?: unknown): OpenLoomFileViewerError {
  return new OpenLoomFileViewerError("CORRUPT", message, cause === undefined ? undefined : { cause });
}

function readU32At(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

export function is7zMagic(bytes: Uint8Array): boolean {
  if (bytes.byteLength < SEVEN_Z_MAGIC.length) return false;
  for (let i = 0; i < SEVEN_Z_MAGIC.length; i++) {
    if (bytes[i] !== SEVEN_Z_MAGIC[i]) return false;
  }
  return true;
}

class ByteReader {
  private readonly data: Uint8Array;
  private readonly end: number;
  pos: number;

  constructor(data: Uint8Array, start = 0, end = data.byteLength) {
    this.data = data;
    this.end = end;
    this.pos = start;
  }

  get remaining(): number {
    return this.end - this.pos;
  }

  u8(): number {
    if (this.pos >= this.end) throw corrupt("7z 头信息不完整");
    return this.data[this.pos++];
  }

  bytes(length: number): Uint8Array {
    if (!Number.isSafeInteger(length) || length < 0 || length > this.end - this.pos) {
      throw corrupt("7z 头信息长度越界");
    }
    const start = this.pos;
    this.pos += length;
    return this.data.subarray(start, this.pos);
  }

  skip(length: number): void {
    if (!Number.isSafeInteger(length) || length < 0 || length > this.end - this.pos) {
      throw corrupt("7z 头信息长度越界");
    }
    this.pos += length;
  }

  /** 7z NUMBER 变长编码（1–9 字节） */
  number(): number {
    const first = this.u8();
    if ((first & 0x80) === 0) return first;
    const v = this.u8();
    if ((first & 0x40) === 0) return ((first & 0x3f) << 8) | v;
    const third = this.u8();
    let value = v | (third << 8);
    let mask = 0x20;
    for (let shift = 16; shift < 64; shift += 8) {
      if ((first & mask) === 0) {
        value += (first & (mask - 1)) * 2 ** shift;
        return value;
      }
      mask >>= 1;
      value += this.u8() * 2 ** shift;
    }
    return value;
  }

  safeNumber(label: string): number {
    const value = this.number();
    if (!Number.isSafeInteger(value)) throw corrupt(`7z ${label}超出可处理范围`);
    return value;
  }
}

function skipData(reader: ByteReader): void {
  const size = reader.safeNumber("属性长度");
  reader.skip(size);
}

function readCount(reader: ByteReader, max: number, label: string): number {
  const value = reader.safeNumber(label);
  if (value > max) {
    throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", `7z ${label}超过上限（${max}）`);
  }
  return value;
}

function readU32(reader: ByteReader): number {
  return readU32At(reader.bytes(4), 0);
}

function bitAt(bits: Uint8Array, index: number): boolean {
  return (bits[index >> 3] & (0x80 >> (index & 7))) !== 0;
}

function countBits(bits: Uint8Array, numItems: number): number {
  let count = 0;
  for (let i = 0; i < numItems; i++) {
    if (bitAt(bits, i)) count++;
  }
  return count;
}

function skipDigests(reader: ByteReader, numItems: number): void {
  const allDefined = reader.u8();
  let definedCount = numItems;
  const numBytes = (numItems + 7) >> 3;
  if (allDefined === 0 && numBytes > 0) {
    const bits = reader.bytes(numBytes);
    definedCount = countBits(bits, numItems);
  }
  reader.skip(definedCount * 4);
}

function readDigests(reader: ByteReader, numItems: number): (number | undefined)[] {
  const allDefined = reader.u8();
  const numBytes = (numItems + 7) >> 3;
  let bits: Uint8Array | null = null;
  if (allDefined === 0 && numBytes > 0) {
    bits = reader.bytes(numBytes);
  }
  const out: (number | undefined)[] = new Array(numItems).fill(undefined);
  for (let i = 0; i < numItems; i++) {
    if (bits === null || bitAt(bits, i)) out[i] = readU32(reader);
  }
  return out;
}

function methodIdFromBytes(bytes: Uint8Array): { id: number; hex: string } {
  let hex = "";
  for (let i = 0; i < bytes.byteLength; i++) hex += bytes[i].toString(16).padStart(2, "0");
  const raw = hex === "" ? "00" : hex;
  const trimmed = raw.replace(/^0+(?=.)/, "");
  const id = trimmed.length <= 8 ? parseInt(trimmed, 16) : -1;
  return { id, hex: raw.toUpperCase() };
}

function coderDisplayName(id: number, hex: string): string {
  if (id >= 0 && CODER_NAMES[id] !== undefined) return CODER_NAMES[id];
  return `未知编码器 0x${hex}`;
}

function readFolderDefinition(reader: ByteReader): RawFolder {
  const numCoders = reader.safeNumber("文件夹编码器数量");
  if (numCoders === 0 || numCoders > 64) {
    throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "7z 文件夹编码器数量不受支持");
  }
  const coders: SevenZipCoder[] = [];
  const coderInOffsets: number[] = [];
  let totalIn = 0;
  for (let ci = 0; ci < numCoders; ci++) {
    const mainByte = reader.u8();
    if ((mainByte & 0xc0) !== 0) {
      throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "7z 编码器定义标志不受支持");
    }
    const idSize = mainByte & 0x0f;
    if (idSize > 8) throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "7z 编码器 ID 长度不受支持");
    const idBytes = reader.bytes(idSize);
    const { id, hex } = methodIdFromBytes(idBytes);
    const methodName = coderDisplayName(id, hex);
    let numInStreams = 1;
    if ((mainByte & 0x10) !== 0) {
      const ins = reader.safeNumber("编码器输入流数量");
      const outs = reader.safeNumber("编码器输出流数量");
      if (ins > 64 || outs !== 1) {
        throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "7z 编码器输入输出流配置不受支持");
      }
      numInStreams = ins;
    }
    coderInOffsets.push(totalIn);
    totalIn += numInStreams;
    if (totalIn > 64) throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "7z 文件夹输入流数量不受支持");
    let props = EMPTY_BYTES;
    if ((mainByte & 0x20) !== 0) {
      const propsSize = reader.safeNumber("编码器属性大小");
      if (propsSize >= 0x80) throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "7z 编码器属性过大");
      props = reader.bytes(propsSize).slice();
    }
    coders.push({ methodId: id, methodHex: hex, methodName, numInStreams, props });
  }
  const numBonds = numCoders - 1;
  if (totalIn < numBonds) throw corrupt("7z 编码器绑定数量非法");
  const numPackStreams = totalIn - numBonds;
  if (numPackStreams <= 0) throw corrupt("7z 编码器打包流数量非法");
  const streamUsed = new Array<boolean>(totalIn).fill(false);
  const coderUsed = new Array<boolean>(numCoders).fill(false);
  const boundOutByIn = new Map<number, number>();
  for (let i = 0; i < numBonds; i++) {
    const inIndex = reader.safeNumber("绑定输入流索引");
    const outIndex = reader.safeNumber("绑定输出流索引");
    if (inIndex >= totalIn || streamUsed[inIndex] || outIndex >= numCoders || coderUsed[outIndex]) {
      throw corrupt("7z 编码器绑定关系非法");
    }
    streamUsed[inIndex] = true;
    coderUsed[outIndex] = true;
    boundOutByIn.set(inIndex, outIndex);
  }
  let mainOutIndex = 0;
  if (numBonds > 0) {
    mainOutIndex = -1;
    for (let i = 0; i < numCoders; i++) {
      if (!coderUsed[i]) {
        mainOutIndex = i;
        break;
      }
    }
    if (mainOutIndex < 0) throw corrupt("7z 编码器主输出流缺失");
  }
  const packedIndices: number[] = [];
  if (numPackStreams === 1) {
    let found = -1;
    for (let i = 0; i < totalIn; i++) {
      if (!streamUsed[i]) {
        found = i;
        break;
      }
    }
    if (found < 0) throw corrupt("7z 编码器打包流缺失");
    packedIndices.push(found);
  } else {
    for (let i = 0; i < numPackStreams; i++) {
      const index = reader.safeNumber("打包流索引");
      if (index >= totalIn || streamUsed[index]) throw corrupt("7z 编码器打包流索引非法");
      streamUsed[index] = true;
      packedIndices.push(index);
    }
  }
  return { coders, coderInOffsets, boundOutByIn, packedIndices, mainOutIndex };
}

function evaluateFolderSupport(raw: RawFolder): { encrypted: boolean; unsupported?: string } {
  for (const coder of raw.coders) {
    if (coder.methodId === CODER_AES) return { encrypted: true };
  }
  if (raw.coders.length > 4) return { encrypted: false, unsupported: "编码器链过深" };
  for (const coder of raw.coders) {
    if (coder.methodId === CODER_BZIP2) return { encrypted: false, unsupported: "BZip2" };
    if (coder.methodId < 0 || CODER_NAMES[coder.methodId] === undefined) {
      return { encrypted: false, unsupported: coder.methodName };
    }
  }
  for (const coder of raw.coders) {
    const expected = coder.methodId === CODER_BCJ2 ? 4 : 1;
    if (coder.numInStreams !== expected) {
      return { encrypted: false, unsupported: `${coder.methodName} 输入流数异常` };
    }
  }
  const state = new Array<number>(raw.coders.length).fill(0);
  let cyclic = false;
  const visit = (outIndex: number): void => {
    if (state[outIndex] === 1) {
      cyclic = true;
      return;
    }
    if (state[outIndex] === 2) return;
    state[outIndex] = 1;
    const coder = raw.coders[outIndex];
    const base = raw.coderInOffsets[outIndex];
    for (let k = 0; k < coder.numInStreams; k++) {
      const src = raw.boundOutByIn.get(base + k);
      if (src !== undefined) visit(src);
    }
    state[outIndex] = 2;
  };
  visit(raw.mainOutIndex);
  if (cyclic) return { encrypted: false, unsupported: "编码器绑定存在循环" };
  if (state.some(s => s !== 2)) return { encrypted: false, unsupported: "编码器绑定不完整" };
  return { encrypted: false };
}

function readUnpackInfo(
  reader: ByteReader,
  limits: Limits,
  tempBufs: Uint8Array[],
  packPos: number,
  packSizes: number[],
  numPackStreams: number,
  maxFolders: number
): SevenZipFolder[] {
  let t = reader.number();
  while (t !== ID_FOLDER) {
    if (t === ID_END) throw corrupt("7z UnpackInfo 缺少 Folder 定义");
    skipData(reader);
    t = reader.number();
  }
  const numFolders = readCount(reader, maxFolders, "folder 数量");
  const external = reader.u8();
  let folderReader = reader;
  let externalBuf: Uint8Array | null = null;
  if (external !== 0) {
    const index = reader.safeNumber("外部 folder 索引");
    if (index < 0 || index >= tempBufs.length) throw corrupt("7z 外部 folder 索引越界");
    externalBuf = tempBufs[index];
    folderReader = new ByteReader(externalBuf);
  }
  const rawFolders: RawFolder[] = [];
  let numCoderOutStreams = 0;
  for (let fo = 0; fo < numFolders; fo++) {
    const raw = readFolderDefinition(folderReader);
    rawFolders.push(raw);
    numCoderOutStreams += raw.coders.length;
  }
  if (externalBuf !== null && folderReader.remaining !== 0) throw corrupt("7z 外部 folder 定义长度不符");

  t = reader.number();
  while (t !== ID_CODERS_UNPACK_SIZE) {
    if (t === ID_END) throw corrupt("7z UnpackInfo 缺少解压大小信息");
    skipData(reader);
    t = reader.number();
  }
  const allSizes: number[] = [];
  for (let i = 0; i < numCoderOutStreams; i++) allSizes.push(reader.safeNumber("编码器解压大小"));

  const folderCrcs: (number | undefined)[] = new Array(numFolders).fill(undefined);
  let folderCrcRead = false;
  for (;;) {
    const ct = reader.number();
    if (ct === ID_END) break;
    if (ct === ID_CRC) {
      if (folderCrcRead) throw corrupt("7z Folder CRC 信息重复");
      folderCrcRead = true;
      const digests = readDigests(reader, numFolders);
      for (let i = 0; i < numFolders; i++) folderCrcs[i] = digests[i];
    } else {
      skipData(reader);
    }
  }

  const folders: SevenZipFolder[] = [];
  let sizeCursor = 0;
  let packCursor = 0;
  let absPackOffset = 32 + packPos;
  for (let fo = 0; fo < numFolders; fo++) {
    const raw = rawFolders[fo];
    const coderCount = raw.coders.length;
    const sizes = allSizes.slice(sizeCursor, sizeCursor + coderCount);
    sizeCursor += coderCount;
    const unpackSize = sizes[raw.mainOutIndex] ?? 0;
    const np = raw.packedIndices.length;
    if (np > numPackStreams - packCursor) throw corrupt("7z folder 依赖的 pack 流超出声明数量");
    const folderPackSizes = packSizes.slice(packCursor, packCursor + np);
    packCursor += np;
    const packOffsets: number[] = [];
    let rel = 0;
    for (const size of folderPackSizes) {
      packOffsets.push(rel);
      rel += size;
    }
    const packBaseOffset = absPackOffset;
    absPackOffset += rel;
    const packByInIndex = new Map<number, number>();
    for (let k = 0; k < raw.packedIndices.length; k++) packByInIndex.set(raw.packedIndices[k], k);
    const support = evaluateFolderSupport(raw);
    const folder: SevenZipFolder = {
      coders: raw.coders,
      coderInOffsets: raw.coderInOffsets,
      boundOutByIn: raw.boundOutByIn,
      mainOutIndex: raw.mainOutIndex,
      unpackSizes: sizes,
      unpackSize,
      packedIndices: raw.packedIndices,
      packByInIndex,
      packSizes: folderPackSizes,
      packOffsets,
      packBaseOffset,
      crc: folderCrcs[fo],
      numUnpackStreams: 1,
      subSizes: [unpackSize],
      subCrcs: [folderCrcs[fo]],
      encrypted: support.encrypted
    };
    if (support.unsupported !== undefined) folder.unsupportedCoder = support.unsupported;
    folders.push(folder);
  }
  return folders;
}

function readStreamsInfo(
  reader: ByteReader,
  limits: Limits,
  tempBufs: Uint8Array[],
  maxFolders: number,
  dataRangeLimit: number
): StreamsInfoResult {
  let id = reader.number();
  let packPos = 0;
  let packSizes: number[] = [];
  let numPackStreams = 0;
  if (id === ID_PACK_INFO) {
    packPos = reader.safeNumber("pack 数据偏移");
    if (packPos > dataRangeLimit) throw corrupt("7z 数据区越界或压缩包不完整");
    numPackStreams = readCount(reader, limits.maxZipEntries, "pack stream 数量");
    let t = reader.number();
    while (t !== ID_SIZE) {
      if (t === ID_END) throw corrupt("7z PackInfo 缺少 pack 大小信息");
      skipData(reader);
      t = reader.number();
    }
    let sum = 0;
    for (let i = 0; i < numPackStreams; i++) {
      const size = reader.safeNumber("pack stream 大小");
      sum += size;
      if (!Number.isSafeInteger(sum)) throw corrupt("7z pack 数据大小溢出");
      packSizes.push(size);
    }
    if (sum > dataRangeLimit - packPos) throw corrupt("7z 数据区越界或压缩包不完整");
    for (;;) {
      const t2 = reader.number();
      if (t2 === ID_END) break;
      if (t2 === ID_CRC) skipDigests(reader, numPackStreams);
      else skipData(reader);
    }
    id = reader.number();
  }
  let folders: SevenZipFolder[] = [];
  if (id === ID_UNPACK_INFO) {
    folders = readUnpackInfo(reader, limits, tempBufs, packPos, packSizes, numPackStreams, maxFolders);
    id = reader.number();
  }
  if (id === ID_SUB_STREAMS_INFO) {
    readSubStreamsInfo(reader, folders, limits);
    id = reader.number();
  }
  if (id !== ID_END) throw corrupt("7z 流信息缺少结束标记");
  return { folders, dataPos: packPos };
}

function readSubStreamsInfo(reader: ByteReader, folders: SevenZipFolder[], limits: Limits): void {
  const numFolders = folders.length;
  const definedFolderCrcs = folders.reduce((n, f) => n + (f.crc !== undefined ? 1 : 0), 0);
  let sawNumStreams = false;
  let numStreams: number[] = new Array(numFolders).fill(1);
  let numUnpackSizesInData = 0;
  let numSubDigests = numFolders;
  let id = reader.number();
  for (;;) {
    if (id === ID_NUM_UNPACK_STREAM) {
      if (sawNumStreams) throw corrupt("7z 子流数量信息重复");
      sawNumStreams = true;
      numStreams = [];
      let totalStreams = 0;
      let totalSizes = 0;
      let totalDigests = 0;
      for (let fo = 0; fo < numFolders; fo++) {
        const n = readCount(reader, limits.maxZipEntries, "folder 子流数量");
        totalStreams += n;
        if (!Number.isSafeInteger(totalStreams) || totalStreams > limits.maxZipEntries) {
          throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", `7z 子流总数超过上限（${limits.maxZipEntries}）`);
        }
        if (n > 0) totalSizes += n - 1;
        if (n !== 1 || folders[fo].crc === undefined) totalDigests += n;
        numStreams.push(n);
      }
      numUnpackSizesInData = totalSizes;
      numSubDigests = totalDigests;
      id = reader.number();
      continue;
    }
    if (id === ID_SIZE || id === ID_CRC || id === ID_END) break;
    skipData(reader);
    id = reader.number();
  }
  if (!sawNumStreams) numSubDigests = numFolders - definedFolderCrcs;

  const sizeValues: number[] = [];
  if (id === ID_SIZE) {
    for (let i = 0; i < numUnpackSizesInData; i++) sizeValues.push(reader.safeNumber("子流大小"));
    id = reader.number();
  }
  let digests: (number | undefined)[] | null = null;
  for (;;) {
    if (id === ID_END) break;
    if (id === ID_CRC) {
      if (digests !== null) throw corrupt("7z 子流 CRC 信息重复");
      digests = readDigests(reader, numSubDigests);
    } else {
      skipData(reader);
    }
    id = reader.number();
  }

  let sizeCursor = 0;
  let digestCursor = 0;
  for (let fo = 0; fo < numFolders; fo++) {
    const folder = folders[fo];
    const n = numStreams[fo];
    folder.numUnpackStreams = n;
    if (n === 0) {
      folder.subSizes = [];
      folder.subCrcs = [];
      continue;
    }
    const subSizes: number[] = [];
    let sum = 0;
    for (let k = 0; k < n - 1; k++) {
      const size = sizeValues[sizeCursor++];
      sum += size;
      if (!Number.isSafeInteger(sum) || sum > folder.unpackSize) {
        throw corrupt("7z 子流大小超过所属数据块解压大小");
      }
      subSizes.push(size);
    }
    subSizes.push(folder.unpackSize - sum);
    const subCrcs: (number | undefined)[] = new Array(n).fill(undefined);
    if (n === 1 && folder.crc !== undefined) {
      subCrcs[0] = folder.crc;
    } else if (digests !== null) {
      for (let k = 0; k < n; k++) subCrcs[k] = digests[digestCursor++];
    }
    folder.subSizes = subSizes;
    folder.subCrcs = subCrcs;
  }
}

function parseFileNames(payload: Uint8Array, numFiles: number, tempBufs: Uint8Array[]): string[] {
  if (payload.byteLength < 1) throw corrupt("7z 文件名字段为空");
  const external = payload[0];
  let namesData: Uint8Array;
  if (external === 0) {
    namesData = payload.subarray(1);
  } else {
    const r = new ByteReader(payload, 1);
    const index = r.safeNumber("外部名字流索引");
    if (index < 0 || index >= tempBufs.length) throw corrupt("7z 外部名字流索引越界");
    if (r.remaining !== 0) throw corrupt("7z 外部名字流字段存在多余数据");
    namesData = tempBufs[index];
  }
  if ((namesData.byteLength & 1) !== 0) throw corrupt("7z 文件名编码长度非法");
  if (numFiles === 0) {
    if (namesData.byteLength !== 0) throw corrupt("7z 文件名数量不符");
    return [];
  }
  if (namesData.byteLength < 2) throw corrupt("7z 文件名数据不完整");
  const decoder = new TextDecoder("utf-16le");
  const names: string[] = [];
  let pos = 0;
  for (let i = 0; i < numFiles; i++) {
    const start = pos;
    let found = false;
    while (pos + 1 < namesData.byteLength) {
      if (namesData[pos] === 0 && namesData[pos + 1] === 0) {
        found = true;
        break;
      }
      pos += 2;
    }
    if (!found) throw corrupt("7z 文件名数据不完整");
    const slice = namesData.subarray(start, pos);
    names.push(slice.byteLength > 0 ? decoder.decode(slice) : "");
    pos += 2;
  }
  if (pos !== namesData.byteLength) throw corrupt("7z 文件名数量不符");
  return names;
}

interface SubDescriptor {
  folderIndex: number;
  offset: number;
  size: number;
  crc?: number;
  encrypted: boolean;
  unsupportedCoder?: string;
}

function readFilesInfo(
  reader: ByteReader,
  limits: Limits,
  tempBufs: Uint8Array[],
  folders: SevenZipFolder[],
  abort: () => void
): SevenZipEntry[] {
  const numFiles = readCount(reader, limits.maxZipEntries, "文件条目数");
  let emptyStreams: Uint8Array | null = null;
  let emptyFiles: Uint8Array | null = null;
  let anti: Uint8Array | null = null;
  let names: string[] | null = null;
  let numEmptyStreams = 0;
  for (;;) {
    abort();
    const type = reader.number();
    if (type === ID_END) break;
    const size = reader.safeNumber("文件属性大小");
    if (size > reader.remaining) throw corrupt("7z 文件属性长度越界");
    const payload = reader.bytes(size);
    if (type >= 64) continue;
    switch (type) {
      case ID_EMPTY_STREAM: {
        if (emptyStreams !== null || emptyFiles !== null) throw corrupt("7z EmptyStream 属性重复或顺序非法");
        if (size !== (numFiles + 7) >> 3) throw corrupt("7z EmptyStream 属性长度不符");
        emptyStreams = payload;
        numEmptyStreams = countBits(payload, numFiles);
        break;
      }
      case ID_EMPTY_FILE: {
        if (emptyFiles !== null) throw corrupt("7z EmptyFile 属性重复");
        if (size !== (numEmptyStreams + 7) >> 3) throw corrupt("7z EmptyFile 属性长度不符");
        emptyFiles = payload;
        break;
      }
      case ID_ANTI: {
        if (anti !== null) throw corrupt("7z Anti 属性重复");
        if (size !== (numEmptyStreams + 7) >> 3) throw corrupt("7z Anti 属性长度不符");
        anti = payload;
        break;
      }
      case ID_NAME: {
        if (names !== null) throw corrupt("7z Name 属性重复");
        names = parseFileNames(payload, numFiles, tempBufs);
        break;
      }
      default:
        break;
    }
  }

  const substreams: SubDescriptor[] = [];
  for (let fo = 0; fo < folders.length; fo++) {
    const folder = folders[fo];
    let offset = 0;
    for (let k = 0; k < folder.subSizes.length; k++) {
      const size = folder.subSizes[k];
      const sub: SubDescriptor = {
        folderIndex: fo,
        offset,
        size,
        encrypted: folder.encrypted
      };
      const crc = folder.subCrcs[k];
      if (crc !== undefined) sub.crc = crc;
      if (folder.unsupportedCoder !== undefined) sub.unsupportedCoder = folder.unsupportedCoder;
      substreams.push(sub);
      offset += size;
    }
  }
  if (numFiles - numEmptyStreams !== substreams.length) {
    throw corrupt("7z 文件条目数量与数据流数量不一致");
  }

  const entries: SevenZipEntry[] = [];
  let emptyCursor = 0;
  let subCursor = 0;
  for (let i = 0; i < numFiles; i++) {
    const name = names !== null ? names[i] : `unnamed_${i}`;
    const isEmpty = emptyStreams !== null && bitAt(emptyStreams, i);
    if (isEmpty) {
      const isDir = emptyFiles !== null ? !bitAt(emptyFiles, emptyCursor) : true;
      const isAnti = anti !== null && bitAt(anti, emptyCursor);
      emptyCursor++;
      if (isAnti) continue;
      entries.push({ name, isDir, size: 0, offsetInFolder: 0, encrypted: false });
      continue;
    }
    const sub = substreams[subCursor++];
    if (sub === undefined) throw corrupt("7z 文件条目缺少对应的数据流");
    const entry: SevenZipEntry = {
      name,
      isDir: false,
      size: sub.size,
      folderIndex: sub.folderIndex,
      offsetInFolder: sub.offset,
      encrypted: sub.encrypted
    };
    if (sub.crc !== undefined) entry.crc = sub.crc;
    if (sub.unsupportedCoder !== undefined) entry.unsupportedCoder = sub.unsupportedCoder;
    entries.push(entry);
  }
  return entries;
}

function folderCompressedSize(folder: SevenZipFolder): number {
  let total = 0;
  for (const size of folder.packSizes) total += size;
  return total;
}

function formatLimitBytes(n: number): string {
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

function checkFolderLimits(folder: SevenZipFolder, limits: Limits, neededUnpack = folder.unpackSize): void {
  if (neededUnpack > limits.maxZipTotalBytes) {
    throw new OpenLoomFileViewerError(
      "LIMIT_EXCEEDED",
      `7z 解压数据大小超过上限（需解码至 ${formatLimitBytes(neededUnpack)}，上限 ${formatLimitBytes(limits.maxZipTotalBytes)}）`
    );
  }
  const compressed = folderCompressedSize(folder);
  if (
    folder.unpackSize > 1024 * 1024 &&
    (compressed === 0 || folder.unpackSize / compressed > limits.maxZipRatio)
  ) {
    throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", "7z 压缩比异常（疑似压缩炸弹）");
  }
}

function inflateDeflateBounded(input: Uint8Array, needLen: number, outUnpack: number): Uint8Array {
  const STOP = {};
  const chunks: Uint8Array[] = [];
  let total = 0;
  let limitHit = false;
  const inflator = new Inflate();
  inflator.ondata = (chunk: Uint8Array) => {
    if (chunk.byteLength === 0) return;
    const next = total + chunk.byteLength;
    if (next > needLen) {
      const take = needLen - total;
      if (take > 0) chunks.push(chunk.subarray(0, take));
      total = needLen;
      if (needLen < outUnpack) {
        limitHit = true;
        throw STOP;
      }
      throw corrupt("7z Deflate 解压数据超过声明大小");
    }
    chunks.push(chunk);
    total = next;
  };
  try {
    if (input.byteLength === 0) {
      inflator.push(EMPTY_BYTES, true);
    } else {
      for (let pos = 0; pos < input.byteLength; pos += DEFLATE_CHUNK_SIZE) {
        const end = Math.min(input.byteLength, pos + DEFLATE_CHUNK_SIZE);
        inflator.push(input.subarray(pos, end), end === input.byteLength);
      }
    }
  } catch (err) {
    if (err !== STOP) {
      if (err instanceof OpenLoomFileViewerError) throw err;
      throw corrupt("7z Deflate 数据损坏", err);
    }
  }
  if (!limitHit && total !== outUnpack) throw corrupt("7z Deflate 解压长度与声明不符");
  if (total !== needLen) throw corrupt("7z Deflate 解压长度不足");
  const result = new Uint8Array(needLen);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (offset !== needLen) throw corrupt("7z Deflate 解压长度不足");
  return result;
}

function wasmDecompress(coder: SevenZipCoder, input: Uint8Array, outCap: number, wasm: SevenZipWasm): Uint8Array {
  wasm.reset();
  const propsPtr = wasm.writeBytes(coder.props);
  const inPtr = wasm.writeBytes(input);
  const outPtr = wasm.alloc(outCap);
  let r;
  if (coder.methodId === CODER_LZMA) {
    r = wasm.lzmaDecode(propsPtr, coder.props.byteLength, inPtr, input.byteLength, outPtr, outCap);
  } else if (coder.methodId === CODER_LZMA2) {
    r = wasm.lzma2Decode(propsPtr, coder.props.byteLength, inPtr, input.byteLength, outPtr, outCap);
  } else {
    r = wasm.ppmdDecode(propsPtr, coder.props.byteLength, inPtr, input.byteLength, outPtr, outCap);
  }
  const ok = r.status === SZ_WASM_OK || r.status === SZ_WASM_OUT_LIMIT;
  if (!ok || r.outLen !== outCap) {
    if (r.status === SZ_WASM_UNSUPPORTED) {
      throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", `7z ${coder.methodName} 解码参数不受支持`);
    }
    if (r.status === SZ_WASM_ARG || (r.status === SZ_WASM_OUT_LIMIT && r.outLen !== outCap)) {
      throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", `7z ${coder.methodName} 解码失败`);
    }
    throw corrupt(`7z ${coder.methodName} 数据损坏或长度不符`);
  }
  return wasm.readBytes(outPtr, outCap);
}

function decodeOutStream(folder: SevenZipFolder, outIndex: number, needLen: number, env: DecodeEnv): Uint8Array {
  const outUnpack = folder.unpackSizes[outIndex];
  if (!Number.isSafeInteger(needLen) || needLen < 0 || needLen > outUnpack) {
    throw corrupt("7z 解码请求长度非法");
  }
  if (needLen === 0) return EMPTY_BYTES;
  const coder = folder.coders[outIndex];
  const base = folder.coderInOffsets[outIndex];

  const inputStreamSize = (inIndex: number): number => {
    const bound = folder.boundOutByIn.get(inIndex);
    if (bound !== undefined) return folder.unpackSizes[bound];
    const packIdx = folder.packByInIndex.get(inIndex);
    if (packIdx === undefined) throw corrupt("7z 编码器输入流缺失");
    return folder.packSizes[packIdx];
  };

  const readInputPrefix = (localIdx: number, want: number): Uint8Array => {
    const inIndex = base + localIdx;
    const bound = folder.boundOutByIn.get(inIndex);
    if (bound !== undefined) {
      if (want > folder.unpackSizes[bound]) throw corrupt("7z 编码器输入长度不足");
      return decodeOutStream(folder, bound, want, env);
    }
    const packIdx = folder.packByInIndex.get(inIndex);
    if (packIdx === undefined) throw corrupt("7z 编码器输入流缺失");
    const size = folder.packSizes[packIdx];
    if (want > size) throw corrupt("7z 编码器压缩输入长度不足");
    const start = folder.packBaseOffset + folder.packOffsets[packIdx];
    return env.source.subarray(start, start + want);
  };

  const readInputFull = (localIdx: number): Uint8Array => readInputPrefix(localIdx, inputStreamSize(base + localIdx));

  const method = coder.methodId;
  if (method === CODER_COPY) {
    const input = readInputFull(0);
    if (input.byteLength !== outUnpack) throw corrupt("7z Copy 数据长度不符");
    return input.subarray(0, needLen).slice();
  }
  if (method === CODER_LZMA || method === CODER_LZMA2 || method === CODER_PPMD) {
    return wasmDecompress(coder, readInputFull(0), needLen, env.wasm);
  }
  if (method === CODER_DEFLATE) {
    return inflateDeflateBounded(readInputFull(0), needLen, outUnpack);
  }
  if (method === CODER_DELTA) {
    if (coder.numInStreams !== 1) throw corrupt("7z Delta 过滤器输入流数量异常");
    if (inputStreamSize(base) !== outUnpack) throw corrupt("7z Delta 过滤器输入长度不符");
    if (coder.props.byteLength !== 1) throw corrupt("7z Delta 属性长度非法");
    const distance = coder.props[0] + 1;
    const input = readInputPrefix(0, needLen);
    const wasm = env.wasm;
    wasm.reset();
    const ptr = wasm.writeBytes(input);
    wasm.deltaDecode(distance, ptr, input.byteLength);
    return wasm.readBytes(ptr, needLen);
  }
  const bcjKind = BCJ_KINDS[method];
  if (bcjKind !== undefined) {
    if (coder.numInStreams !== 1) throw corrupt("7z BCJ 过滤器输入流数量异常");
    if (inputStreamSize(base) !== outUnpack) throw corrupt("7z BCJ 过滤器输入长度不符");
    let startPos = 0;
    if (coder.props.byteLength === 4) startPos = readU32At(coder.props, 0);
    else if (coder.props.byteLength !== 0) throw corrupt("7z BCJ 过滤器属性长度非法");
    const inSize = outUnpack;
    const wantIn = Math.min(inSize, needLen + BCJ_PREFIX_MARGIN);
    const input = readInputPrefix(0, wantIn);
    const wasm = env.wasm;
    wasm.reset();
    const ptr = wasm.writeBytes(input);
    wasm.bcjFilter(bcjKind, ptr, input.byteLength, startPos);
    return wasm.readBytes(ptr, needLen);
  }
  if (method === CODER_BCJ2) {
    if (coder.numInStreams !== 4) throw corrupt("7z BCJ2 输入流数量异常");
    const main = readInputFull(0);
    const call = readInputFull(1);
    const jump = readInputFull(2);
    const rc = readInputFull(3);
    const total = main.byteLength + call.byteLength + jump.byteLength;
    if (total !== outUnpack) throw corrupt("7z BCJ2 流长度与解压大小不符");
    const wasm = env.wasm;
    wasm.reset();
    const mainPtr = wasm.writeBytes(main);
    const callPtr = wasm.writeBytes(call);
    const jumpPtr = wasm.writeBytes(jump);
    const rcPtr = wasm.writeBytes(rc);
    const outPtr = wasm.alloc(needLen);
    const r = wasm.bcj2Merge(
      mainPtr,
      main.byteLength,
      callPtr,
      call.byteLength,
      jumpPtr,
      jump.byteLength,
      rcPtr,
      rc.byteLength,
      outPtr,
      needLen
    );
    const statusOk = r.status === SZ_WASM_OK || r.status === SZ_WASM_OUT_LIMIT;
    if (!statusOk || r.outLen !== needLen) {
      if (r.status === SZ_WASM_UNSUPPORTED) {
        throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "7z BCJ2 解码参数不受支持");
      }
      if (r.status === SZ_WASM_ARG) {
        throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", "7z BCJ2 解码失败");
      }
      throw corrupt("7z BCJ2 数据损坏或长度不符");
    }
    if (needLen === outUnpack && r.status === SZ_WASM_OUT_LIMIT) {
      throw corrupt("7z BCJ2 解压数据不完整");
    }
    return wasm.readBytes(outPtr, needLen);
  }
  throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", `7z 条目使用了暂不支持的编码器：${coder.methodName}`);
}

function decodeAdditionalStreams(
  streams: StreamsInfoResult,
  source: Uint8Array,
  limits: Limits,
  wasm: SevenZipWasm,
  abort: () => void
): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (const folder of streams.folders) {
    abort();
    if (folder.encrypted) {
      throw new OpenLoomFileViewerError("ENCRYPTED", "7z 文件头附加流已加密，无法读取目录");
    }
    if (folder.unsupportedCoder !== undefined) {
      throw new OpenLoomFileViewerError(
        "UNSUPPORTED_FORMAT",
        `7z 文件头附加流使用了暂不支持的编码器：${folder.unsupportedCoder}`
      );
    }
    checkFolderLimits(folder, limits);
    const data = decodeOutStream(folder, folder.mainOutIndex, folder.unpackSize, { source, wasm });
    if (data.byteLength !== folder.unpackSize) throw corrupt("7z 附加流解压长度不符");
    if (folder.crc !== undefined && crc32(data) !== folder.crc) throw corrupt("7z 附加流校验失败");
    out.push(data);
  }
  return out;
}

function parseHeaderBody(
  reader: ByteReader,
  source: Uint8Array,
  limits: Limits,
  wasm: SevenZipWasm,
  dataRangeLimit: number,
  abort: () => void
): SevenZipContainer {
  let tempBufs: Uint8Array[] = [];
  let mainStreams: StreamsInfoResult | null = null;
  let id = reader.number();

  if (id === ID_ARCHIVE_PROPERTIES) {
    for (;;) {
      abort();
      const sub = reader.number();
      if (sub === ID_END) break;
      skipData(reader);
    }
    id = reader.number();
  }
  if (id === ID_ADDITIONAL_STREAMS_INFO) {
    const additional = readStreamsInfo(reader, limits, [], MAX_ADDITIONAL_FOLDERS, dataRangeLimit);
    tempBufs = decodeAdditionalStreams(additional, source, limits, wasm, abort);
    id = reader.number();
  }
  if (id === ID_MAIN_STREAMS_INFO) {
    mainStreams = readStreamsInfo(reader, limits, tempBufs, limits.maxZipEntries, dataRangeLimit);
    id = reader.number();
  }
  if (id === ID_END) {
    if (reader.remaining !== 0) throw corrupt("7z 头信息尾随数据非法");
    return { folders: mainStreams !== null ? mainStreams.folders : [], entries: [] };
  }
  if (id !== ID_FILES_INFO) throw corrupt("7z 头信息格式非法");

  const folders = mainStreams !== null ? mainStreams.folders : [];
  const entries = readFilesInfo(reader, limits, tempBufs, folders, abort);
  for (;;) {
    abort();
    const t = reader.number();
    if (t === ID_END) break;
    skipData(reader);
  }
  if (reader.remaining !== 0) throw corrupt("7z 头信息尾随数据非法");
  return { folders, entries };
}

function readU64Safe(bytes: Uint8Array, offset: number): number {
  const low = readU32At(bytes, offset);
  const high = readU32At(bytes, offset + 4);
  const value = high * 0x100000000 + low;
  if (!Number.isSafeInteger(value)) throw corrupt("7z 头信息数值超出可处理范围");
  return value;
}

function parseSevenZipContainer(
  source: Uint8Array,
  limits: Limits,
  wasm: SevenZipWasm,
  options: SevenZipParseOptions
): SevenZipContainer {
  const abort = (): void => {
    options.ctx?.throwIfAborted();
  };
  if (!is7zMagic(source) || source.byteLength < 32) throw corrupt("7z 文件过短或已损坏");
  if (source[6] !== 0) throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "不支持的 7z 格式版本");
  if (crc32(source, 12, 32) !== readU32At(source, 8)) throw corrupt("7z 文件头校验失败");
  const nextHeaderOffset = readU64Safe(source, 12);
  const nextHeaderSize = readU64Safe(source, 20);
  const nextHeaderCrc = readU32At(source, 28);
  if (nextHeaderOffset >= 2 ** 62 || nextHeaderSize >= 2 ** 48) throw corrupt("7z 头信息数值非法");
  if (nextHeaderSize === 0) {
    if (nextHeaderOffset !== 0 || nextHeaderCrc !== 0) throw corrupt("7z 头信息字段不一致");
    return { folders: [], entries: [] };
  }
  const headerStart = 32 + nextHeaderOffset;
  const headerEnd = headerStart + nextHeaderSize;
  if (!Number.isSafeInteger(headerEnd) || headerEnd > source.byteLength) {
    if (options.name !== undefined && /\.7z\.\d{3,}$/i.test(options.name)) {
      throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "暂不支持分卷 7z 压缩包");
    }
    throw corrupt("7z 压缩包不完整或已损坏");
  }
  const headerBytes = source.subarray(headerStart, headerEnd);
  if (crc32(headerBytes) !== nextHeaderCrc) throw corrupt("7z 头信息校验失败");
  abort();

  const reader = new ByteReader(headerBytes);
  const topId = reader.number();
  let bodyReader: ByteReader;
  if (topId === ID_HEADER) {
    bodyReader = reader;
  } else if (topId === ID_ENCODED_HEADER) {
    const encoded = readStreamsInfo(reader, limits, [], 1, nextHeaderOffset);
    if (encoded.folders.length !== 1) throw corrupt("7z 编码头数据块数量非法");
    const folder = encoded.folders[0];
    if (folder.encrypted) {
      throw new OpenLoomFileViewerError("ENCRYPTED", "7z 文件头已加密，无法读取目录");
    }
    if (folder.unsupportedCoder !== undefined) {
      throw new OpenLoomFileViewerError(
        "UNSUPPORTED_FORMAT",
        `7z 文件头使用了暂不支持的编码器：${folder.unsupportedCoder}`
      );
    }
    checkFolderLimits(folder, limits);
    abort();
    const decoded = decodeOutStream(folder, folder.mainOutIndex, folder.unpackSize, { source, wasm });
    if (decoded.byteLength !== folder.unpackSize) throw corrupt("7z 文件头解压长度不符");
    if (folder.crc !== undefined && crc32(decoded) !== folder.crc) throw corrupt("7z 文件头校验失败");
    const inner = new ByteReader(decoded);
    const innerId = inner.number();
    if (innerId === ID_ENCODED_HEADER) {
      throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "7z 编码头嵌套层级不受支持");
    }
    if (innerId !== ID_HEADER) throw corrupt("7z 编码头信息非法");
    bodyReader = inner;
  } else {
    throw corrupt("7z 头信息格式非法");
  }
  abort();
  return parseHeaderBody(bodyReader, source, limits, wasm, nextHeaderOffset, abort);
}

export class SevenZipArchive {
  private readonly container: SevenZipContainer;
  private readonly limits: Limits;
  private readonly source: Uint8Array;
  private readonly wasm: SevenZipWasm;
  private entryIndex: Map<string, SevenZipEntry> | null = null;
  private total = 0;
  private cache: { folderIndex: number; data: Uint8Array } | null = null;

  private constructor(source: Uint8Array, limits: Limits, wasm: SevenZipWasm, container: SevenZipContainer) {
    this.source = source;
    this.limits = limits;
    this.wasm = wasm;
    this.container = container;
  }

  static async parse(source: Uint8Array, limits: Limits, options: SevenZipParseOptions = {}): Promise<SevenZipArchive> {
    const wasm = await loadSevenZipWasm();
    const container = parseSevenZipContainer(source, limits, wasm, options);
    return new SevenZipArchive(source, limits, wasm, container);
  }

  static open(source: Uint8Array, limits: Limits): SevenZipArchive {
    const wasm = getSevenZipWasm();
    const container = parseSevenZipContainer(source, limits, wasm, {});
    return new SevenZipArchive(source, limits, wasm, container);
  }

  entries(): readonly SevenZipEntry[] {
    return this.container.entries;
  }

  extract(rawName: string): Uint8Array {
    if (this.entryIndex === null) {
      const map = new Map<string, SevenZipEntry>();
      for (const entry of this.container.entries) {
        if (!map.has(entry.name)) map.set(entry.name, entry);
      }
      this.entryIndex = map;
    }
    const entry = this.entryIndex.get(rawName);
    if (entry === undefined) throw corrupt(`7z 压缩包中缺少条目：${rawName}`);
    if (entry.isDir) throw corrupt(`7z 目录条目无法解压：${rawName}`);
    if (entry.encrypted) {
      throw new OpenLoomFileViewerError("ENCRYPTED", "该文件已加密，需要密码才能解压");
    }
    if (entry.unsupportedCoder !== undefined) {
      throw new OpenLoomFileViewerError(
        "UNSUPPORTED_FORMAT",
        `7z 条目使用了暂不支持的编码器：${entry.unsupportedCoder}`
      );
    }
    if (entry.size > this.limits.maxZipEntryBytes) {
      throw new OpenLoomFileViewerError(
        "LIMIT_EXCEEDED",
        `7z 条目 ${rawName} 大小超过上限（${this.limits.maxZipEntryBytes}）`
      );
    }
    if (entry.folderIndex === undefined || entry.size === 0) return new Uint8Array(0);
    if (this.total + entry.size > this.limits.maxZipTotalBytes) {
      throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", "压缩包累计解压大小超过上限");
    }
    const folderIndex = entry.folderIndex;
    const folder = this.container.folders[folderIndex];
    if (folder === undefined) throw corrupt("7z 条目所在数据块缺失");
    const start = entry.offsetInFolder;
    const end = start + entry.size;
    if (!Number.isSafeInteger(end) || end > folder.unpackSize) {
      throw corrupt("7z 条目范围超出所属数据块大小");
    }
    // 固实块按需解码到条目末尾，按实际解码前缀而非整块大小校验限额
    checkFolderLimits(folder, this.limits, end);
    let data: Uint8Array;
    if (this.cache !== null && this.cache.folderIndex === folderIndex && this.cache.data.byteLength >= end) {
      data = this.cache.data;
    } else {
      const decoded = decodeOutStream(folder, folder.mainOutIndex, end, { source: this.source, wasm: this.wasm });
      if (decoded.byteLength !== end) throw corrupt("7z 解压数据长度不符");
      if (end === folder.unpackSize && folder.crc !== undefined && crc32(decoded) !== folder.crc) {
        throw corrupt("7z 解压数据校验失败");
      }
      this.cache = { folderIndex, data: decoded };
      data = decoded;
    }
    const result = data.slice(start, end);
    if (entry.crc !== undefined && entry.crc !== 0xffffffff && crc32(result) !== entry.crc) {
      throw corrupt(`7z 条目 ${rawName} 校验失败`);
    }
    this.total += entry.size;
    return result;
  }
}

export async function parseSevenZip(
  source: Uint8Array,
  limits: Limits,
  options: SevenZipParseOptions = {}
): Promise<SevenZipArchive> {
  return SevenZipArchive.parse(source, limits, options);
}
