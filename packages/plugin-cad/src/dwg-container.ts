/**
 * DWG 高版本（R2004 / R2007 / R2010 / R2013 / R2018）容器解压。
 *
 * R2004 与 R2010+ 使用同一套 AC18 容器：XOR 文件头、LZ77(AC18) 系统页/数据页、
 * 页面映射与节映射。R2007 使用 AC21 容器：Reed-Solomon 解交织 + LZ77(AC21) + 页映射。
 * 这里只负责把所需的 Classes / Handles / AcDbObjects 三个节解压成连续缓冲，
 * 对象语义解析仍由 dwg.ts 完成。
 */

export interface DwgSectionBuffers {
  classes: Uint8Array;
  handles: Uint8Array;
  objects: Uint8Array;
}

const MAX_SYSTEM_PAGE = 8 * 1024 * 1024;
const MAX_SECTION_SIZE = 256 * 1024 * 1024;
const MAX_PAGE_SIZE = 16 * 1024 * 1024;

function fail(msg: string): never {
  throw new Error(msg);
}

function u16le(bytes: Uint8Array, o: number): number {
  if (o < 0 || o + 2 > bytes.length) fail("DWG 容器读取越界");
  return bytes[o] | (bytes[o + 1] << 8);
}

function i32le(bytes: Uint8Array, o: number): number {
  if (o < 0 || o + 4 > bytes.length) fail("DWG 容器读取越界");
  return bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16) | (bytes[o + 3] << 24);
}

function u32le(bytes: Uint8Array, o: number): number {
  return i32le(bytes, o) >>> 0;
}

function u64le(bytes: Uint8Array, o: number): number {
  const lo = u32le(bytes, o);
  const hi = u32le(bytes, o + 4);
  const v = hi * 0x100000000 + lo;
  if (!Number.isSafeInteger(v)) fail("DWG 容器 64 位字段过大");
  return v;
}

function i64le(bytes: Uint8Array, o: number): number {
  const lo = u32le(bytes, o);
  const hi = i32le(bytes, o + 4);
  const v = hi * 0x100000000 + lo;
  if (!Number.isSafeInteger(v)) fail("DWG 容器 64 位字段过大");
  return v;
}

function align8(n: number): number {
  return (n + 7) & ~7;
}

/* ───────────────────────── LZ77 (AC18 / R2004+) ───────────────────────── */

function lz77Ac18(src: Uint8Array, start: number, srcLen: number, dstSize: number): Uint8Array {
  if (srcLen < 0 || start < 0 || start + srcLen > src.length) fail("LZ77(AC18) 源数据越界");
  if (dstSize < 0 || dstSize > MAX_SECTION_SIZE) fail("LZ77(AC18) 输出过大");
  const out = new Uint8Array(dstSize);
  let sp = start;
  const end = start + srcLen;
  let dp = 0;

  const next = (): number => {
    if (sp >= end) fail("LZ77(AC18) 数据不完整");
    return src[sp++];
  };
  const literals = (count: number): void => {
    if (count < 0 || sp + count > end || dp + count > dstSize) fail("LZ77(AC18) 字面量越界");
    out.set(src.subarray(sp, sp + count), dp);
    sp += count;
    dp += count;
  };
  const literalLength = (code: number): number => {
    let len = code & 0x0f;
    if (len === 0) {
      for (;;) {
        const b = next();
        if (b === 0) {
          len += 0xff;
          if (len > dstSize) fail("LZ77(AC18) 长度非法");
        } else {
          len += 0x0f + b;
          break;
        }
      }
    }
    return len;
  };
  const compressedLength = (opcode: number, mask: number): number => {
    let n = opcode & mask;
    if (n === 0) {
      for (;;) {
        const b = next();
        if (b === 0) {
          n += 0xff;
          if (n > dstSize) fail("LZ77(AC18) 长度非法");
        } else {
          n += b + mask;
          break;
        }
      }
    }
    return n + 2;
  };
  const twoByteOffset = (base: number, add: number): [number, number] => {
    const b1 = next();
    const b2 = next();
    return [((base | (b1 >> 2) | (b2 << 6)) >>> 0) + add, b1];
  };

  let opcode = next();
  if (opcode > 0x11) {
    literals(opcode - 17);
    opcode = next();
  }
  if ((opcode & 0xf0) === 0) {
    literals(literalLength(opcode) + 3);
    opcode = next();
  }
  let guard = 0;
  while (opcode !== 0x11) {
    if (++guard > dstSize * 4 + 1024) fail("LZ77(AC18) 指令过多");
    let len: number;
    let distance: number;
    if (opcode < 0x10 || opcode >= 0x40) {
      len = (opcode >> 4) - 1;
      const op2 = next();
      distance = (((opcode >> 2) & 3) | (op2 << 2)) + 1;
    } else if (opcode < 0x20) {
      len = compressedLength(opcode, 7);
      const base = (opcode & 8) << 11;
      const r = twoByteOffset(base, 0x4000);
      distance = r[0];
      opcode = r[1];
    } else {
      len = compressedLength(opcode, 0x1f);
      const r = twoByteOffset(0, 1);
      distance = r[0];
      opcode = r[1];
    }
    if (len < 0 || distance <= 0 || distance > dp || dp + len > dstSize) fail("LZ77(AC18) 回溯引用非法");
    for (let i = 0; i < len; i++) {
      out[dp] = out[dp - distance];
      dp++;
    }
    let litCount = opcode & 3;
    if (litCount === 0) {
      opcode = next();
      if ((opcode & 0xf0) === 0) litCount = literalLength(opcode) + 3;
    }
    if (litCount > 0) {
      literals(litCount);
      opcode = next();
    }
  }
  if (dp > dstSize) fail("LZ77(AC18) 输出过大");
  return out;
}

/* ───────────────────────── LZ77 (AC21 / R2007) ───────────────────────── */

type CopySeg = readonly [length: number, srcOff: number, dstOff: number];

const COPY_TABLE: readonly (readonly CopySeg[])[] = [
  [],
  [[1, 0, 0]],
  [[2, 0, 0]],
  [[3, 0, 0]],
  [[4, 0, 0]],
  [[1, 4, 0], [4, 0, 1]],
  [[1, 5, 0], [4, 1, 1], [1, 0, 5]],
  [[2, 5, 0], [4, 1, 2], [1, 0, 6]],
  [[8, 0, 0]],
  [[1, 8, 0], [8, 0, 1]],
  [[1, 9, 0], [8, 1, 1], [1, 0, 9]],
  [[2, 9, 0], [8, 1, 2], [1, 0, 10]],
  [[4, 8, 0], [8, 0, 4]],
  [[1, 12, 0], [4, 8, 1], [8, 0, 5]],
  [[1, 13, 0], [4, 9, 1], [8, 1, 5], [1, 0, 13]],
  [[2, 13, 0], [4, 9, 2], [8, 1, 6], [1, 0, 14]],
  [[16, 0, 0]],
  [[8, 9, 0], [1, 8, 8], [8, 0, 9]],
  [[1, 17, 0], [16, 1, 1], [1, 0, 17]],
  [[3, 16, 0], [16, 0, 3]],
  [[4, 16, 0], [8, 8, 4], [8, 0, 12]],
  [[1, 20, 0], [4, 16, 1], [8, 8, 5], [8, 0, 13]],
  [[2, 20, 0], [4, 16, 2], [8, 8, 6], [8, 0, 14]],
  [[3, 20, 0], [4, 16, 3], [8, 8, 7], [8, 0, 15]],
  [[8, 16, 0], [16, 0, 8]],
  [[8, 17, 0], [1, 16, 8], [16, 0, 9]],
  [[1, 25, 0], [8, 17, 1], [1, 16, 9], [16, 0, 10]],
  [[2, 25, 0], [8, 17, 2], [1, 16, 10], [16, 0, 11]],
  [[4, 24, 0], [8, 16, 4], [8, 8, 12], [8, 0, 20]],
  [[1, 28, 0], [4, 24, 1], [8, 16, 5], [8, 8, 13], [8, 0, 21]],
  [[2, 28, 0], [4, 24, 2], [8, 16, 6], [8, 8, 14], [8, 0, 22]],
  [[1, 30, 0], [4, 26, 1], [8, 18, 5], [8, 10, 13], [8, 2, 21], [2, 0, 29]]
];

const COPY32: readonly CopySeg[] = [
  [4, 24, 0],
  [4, 28, 4],
  [4, 16, 8],
  [4, 20, 12],
  [4, 8, 16],
  [4, 12, 20],
  [4, 0, 24],
  [4, 4, 28]
];

function copyBlock(src: Uint8Array, si: number, dst: Uint8Array, di: number, n: number): void {
  if (si < 0 || di < 0 || si + n > src.length || di + n > dst.length) fail("LZ77(AC21) 复制越界");
  if (n === 1) {
    dst[di] = src[si];
  } else if (n === 2) {
    dst[di] = src[si + 1];
    dst[di + 1] = src[si];
  } else if (n === 3) {
    dst[di] = src[si + 2];
    dst[di + 1] = src[si + 1];
    dst[di + 2] = src[si];
  } else if (n === 16) {
    // copy16b 交换前后两个 8 字节块
    dst.set(src.subarray(si + 8, si + 16), di);
    dst.set(src.subarray(si, si + 8), di + 8);
  } else {
    dst.set(src.subarray(si, si + n), di);
  }
}

function copyBytesShuffled(src: Uint8Array, sp: number, dst: Uint8Array, dp: number, len: number): void {
  if (len < 0 || sp + len > src.length || dp + len > dst.length) fail("LZ77(AC21) 复制越界");
  let remaining = len;
  let s = sp;
  let d = dp;
  while (remaining >= 32) {
    for (const [n, so, doff] of COPY32) {
      dst.set(src.subarray(s + so, s + so + n), d + doff);
    }
    s += 32;
    d += 32;
    remaining -= 32;
  }
  if (remaining > 0) {
    for (const [n, so, doff] of COPY_TABLE[remaining]) {
      copyBlock(src, s + so, dst, d + doff, n);
    }
  }
}

function lz77Ac21(src: Uint8Array, start: number, srcLen: number, dstSize: number): Uint8Array {
  if (srcLen < 0 || start < 0 || start + srcLen > src.length) fail("LZ77(AC21) 源数据越界");
  if (dstSize < 0 || dstSize > MAX_SECTION_SIZE) fail("LZ77(AC21) 输出过大");
  const out = new Uint8Array(dstSize);
  const end = start + srcLen;
  let sp = start;
  let dp = 0;
  let len = 0;
  let distance = 0;
  const next = (): number => {
    if (sp >= end) fail("LZ77(AC21) 数据不完整");
    return src[sp++];
  };
  const readLiteralLength = (op: number): number => {
    let n = op + 8;
    if (n === 0x17) {
      let b = next();
      n += b;
      if (b === 0xff) {
        do {
          const lo = next();
          const hi = next();
          b = lo | (hi << 8);
          n += b;
          if (n > dstSize) fail("LZ77(AC21) 字面量长度非法");
        } while (b === 0xffff);
      }
    }
    return n;
  };
  const readInstructions = (): void => {
    switch (opcode >> 4) {
      case 0:
        len = (opcode & 0x0f) + 0x13;
        distance = next();
        opcode = next();
        len += (opcode >> 3) & 0x10;
        distance = ((opcode & 0x78) << 5) + 1 + distance;
        break;
      case 1:
        len = (opcode & 0x0f) + 3;
        distance = next();
        opcode = next();
        distance = ((opcode & 0xf8) << 5) + 1 + distance;
        break;
      case 2:
        distance = next();
        distance |= next() << 8;
        len = opcode & 7;
        if ((opcode & 8) === 0) {
          opcode = next();
          len += opcode & 0xf8;
        } else {
          distance++;
          len += next() << 3;
          opcode = next();
          len += ((opcode & 0xf8) << 8) + 0x100;
        }
        break;
      default:
        len = opcode >> 4;
        distance = opcode & 0x0f;
        opcode = next();
        distance = ((opcode & 0xf8) << 1) + distance + 1;
        break;
    }
  };
  const copyOverlap = (n: number, dist: number): void => {
    if (n < 0 || dist <= 0 || dist > dp || dp + n > dstSize) fail("LZ77(AC21) 回溯引用非法");
    for (let i = 0; i < n; i++) {
      out[dp] = out[dp - dist];
      dp++;
    }
  };

  let opcode = next();
  if (sp >= end) return out;
  if ((opcode & 0xf0) === 0x20) {
    if (sp + 3 > end) fail("LZ77(AC21) 头部越界");
    sp += 3;
    len = src[sp - 1] & 7;
  }
  let guard = 0;
  while (sp < end) {
    if (++guard > dstSize * 4 + 1024) fail("LZ77(AC21) 指令过多");
    if (len === 0) len = readLiteralLength(opcode);
    if (dp + len > dstSize) fail("LZ77(AC21) 字面量越界");
    copyBytesShuffled(src, sp, out, dp, len);
    sp += len;
    dp += len;
    if (sp >= end) break;

    len = 0;
    opcode = next();
    readInstructions();
    for (;;) {
      copyOverlap(len, distance);
      len = opcode & 7;
      if (len !== 0 || sp >= end) break;
      opcode = next();
      if (opcode >> 4 === 0) break;
      if (opcode >> 4 === 15) opcode &= 15;
      readInstructions();
    }
  }
  return out;
}

/* ───────────────────────── Reed-Solomon 解交织 ───────────────────────── */

function rsDeinterleave(encoded: Uint8Array, factor: number, blockSize: number, outLen: number): Uint8Array {
  const out = new Uint8Array(outLen);
  let index = 0;
  let length = outLen;
  for (let n = 0; n < factor && length > 0; n++) {
    if (n >= encoded.length) break;
    const size = Math.min(length, blockSize);
    length -= size;
    let cindex = n;
    const stop = index + size;
    while (index < stop) {
      out[index++] = cindex < encoded.length ? encoded[cindex] : 0;
      cindex += factor;
    }
  }
  return out;
}

/* ───────────────────────── AC18 容器（R2004 / 2010+） ───────────────────────── */

interface PageRecord {
  seeker: number;
  size: number;
}

interface SectionPage {
  pageNumber: number;
  dataSize: number;
  offset: number;
}

interface SectionDesc {
  name: string;
  size: number;
  maxPageSize: number;
  compressed: boolean;
  encrypted: number;
  pages: SectionPage[];
}

function decryptAc18Header(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 0x80 + 0x6c) fail("DWG 文件头不完整");
  const out = new Uint8Array(0x6c);
  let seed = 1;
  for (let i = 0; i < 0x6c; i++) {
    seed = (Math.imul(seed, 0x343fd) + 0x269ec3) >>> 0;
    out[i] = bytes[0x80 + i] ^ ((seed >>> 16) & 0xff);
  }
  return out;
}

function readAc18SystemPage(bytes: Uint8Array, addr: number): Uint8Array {
  if (addr < 0 || addr + 20 > bytes.length) fail("DWG 系统页地址越界");
  const type = u32le(bytes, addr);
  if (type !== 0x41630e3b && type !== 0x4163003b) fail("DWG 系统页类型非法");
  const decompressedSize = u32le(bytes, addr + 4);
  const compressedSize = u32le(bytes, addr + 8);
  if (decompressedSize <= 0 || decompressedSize > MAX_SYSTEM_PAGE) fail("DWG 系统页解压大小非法");
  if (addr + 20 + compressedSize > bytes.length) fail("DWG 系统页数据越界");
  return lz77Ac18(bytes, addr + 20, compressedSize, decompressedSize);
}

interface Ac18File {
  bytes: Uint8Array;
  pageRecords: Map<number, PageRecord>;
  sections: Map<string, SectionDesc>;
}

function readAc18File(bytes: Uint8Array): Ac18File {
  const dec = decryptAc18Header(bytes);
  let magic = "";
  for (let i = 0; i < 11; i++) magic += String.fromCharCode(dec[i]);
  if (magic !== "AcFssFcAJMB") fail("DWG R2004+ 文件头标识无效");
  const pageMapAddr = u64le(dec, 0x54) + 256;
  const sectionMapId = u32le(dec, 0x5c);

  const pageMapData = readAc18SystemPage(bytes, pageMapAddr);
  const pageRecords = new Map<number, PageRecord>();
  let total = 0x100;
  let pos = 0;
  while (pos + 8 <= pageMapData.length) {
    const pageNumber = i32le(pageMapData, pos);
    const pageSize = u32le(pageMapData, pos + 4);
    pos += 8;
    if (pageNumber >= 0) {
      pageRecords.set(pageNumber, { seeker: total, size: pageSize });
    } else {
      if (pos + 16 > pageMapData.length) break;
      pos += 16;
    }
    total += pageSize;
    if (total > bytes.length + 0x1000) break;
  }

  const mapRec = pageRecords.get(sectionMapId);
  if (!mapRec) fail("DWG 节映射页缺失");
  const sectionMapData = readAc18SystemPage(bytes, mapRec.seeker);
  const sections = new Map<string, SectionDesc>();
  if (sectionMapData.length < 20) fail("DWG 节映射表不完整");
  const count = u32le(sectionMapData, 0);
  if (count > 4096) fail("DWG 节数量非法");
  let p = 20;
  for (let i = 0; i < count; i++) {
    if (p + 96 > sectionMapData.length) fail("DWG 节描述越界");
    const size = u64le(sectionMapData, p);
    const pageCount = u32le(sectionMapData, p + 8);
    const maxPageSize = u32le(sectionMapData, p + 12);
    const compressedCode = u32le(sectionMapData, p + 20);
    const encrypted = u32le(sectionMapData, p + 28);
    let name = "";
    for (let k = 0; k < 64; k++) {
      const c = sectionMapData[p + 32 + k];
      if (c === 0) break;
      name += String.fromCharCode(c);
    }
    p += 96;
    if (pageCount > 1_000_000) fail("DWG 节页数非法");
    if (p + pageCount * 16 > sectionMapData.length) fail("DWG 节页表越界");
    const pages: SectionPage[] = [];
    for (let j = 0; j < pageCount; j++) {
      pages.push({
        pageNumber: i32le(sectionMapData, p),
        dataSize: u32le(sectionMapData, p + 4),
        offset: u64le(sectionMapData, p + 8)
      });
      p += 16;
    }
    sections.set(name, {
      name,
      size,
      maxPageSize,
      compressed: compressedCode === 2,
      encrypted,
      pages
    });
  }
  return { bytes, pageRecords, sections };
}

function buildAc18Section(file: Ac18File, desc: SectionDesc): Uint8Array {
  if (desc.encrypted !== 0) fail("DWG 节已加密，暂不支持");
  if (desc.size < 0 || desc.size > MAX_SECTION_SIZE) fail("DWG 节大小非法");
  const out = new Uint8Array(desc.size);
  const bytes = file.bytes;
  const pageSize = desc.maxPageSize > 0 && desc.maxPageSize <= MAX_PAGE_SIZE ? desc.maxPageSize : MAX_PAGE_SIZE;
  for (const page of desc.pages) {
    const rec = file.pageRecords.get(page.pageNumber);
    if (!rec) continue;
    const addr = rec.seeker;
    if (addr < 0 || addr + 32 > bytes.length) continue;
    const mask = (0x4164536b ^ addr) >>> 0;
    const pageType = (u32le(bytes, addr) ^ mask) >>> 0;
    if (pageType !== 0x4163043b) continue;
    const compressedSize = (u32le(bytes, addr + 8) ^ mask) >>> 0;
    if (addr + 32 + compressedSize > bytes.length) continue;
    let data: Uint8Array;
    if (desc.compressed) {
      data = lz77Ac18(bytes, addr + 32, compressedSize, pageSize);
    } else {
      data = bytes.subarray(addr + 32, addr + 32 + Math.min(compressedSize, pageSize));
    }
    const startOffset = page.offset;
    if (startOffset >= out.length) continue;
    const n = Math.min(data.length, out.length - startOffset);
    out.set(data.subarray(0, n), startOffset);
  }
  return out;
}

function extractAc18Sections(bytes: Uint8Array): DwgSectionBuffers {
  const file = readAc18File(bytes);
  const pick = (name: string): Uint8Array => {
    const desc = file.sections.get(name);
    if (!desc) fail(`DWG 缺少节 ${name}`);
    return buildAc18Section(file, desc);
  };
  return {
    classes: pick("AcDb:Classes"),
    handles: pick("AcDb:Handles"),
    objects: pick("AcDb:AcDbObjects")
  };
}

/* ───────────────────────── AC21 容器（R2007） ───────────────────────── */

interface Ac21PageRecord {
  seeker: number;
  size: number;
}

interface Ac21SectionPage {
  offset: number;
  size: number;
  pageId: number;
  decompressedSize: number;
  compressedSize: number;
}

interface Ac21SectionDesc {
  name: string;
  dataSize: number;
  encoding: number;
  pages: Ac21SectionPage[];
}

function readAc21Meta(bytes: Uint8Array): Env21 {
  if (bytes.length < 0x80 + 0x400) fail("DWG R2007 文件头不完整");
  const headerBytes = bytes.subarray(0x80, 0x80 + 0x400);
  const decoded = rsDeinterleave(headerBytes, 3, 239, 3 * 239);
  const comprLen = i32le(decoded, 0x18);
  const header = new Uint8Array(0x110);
  if (comprLen < 0) {
    const n = Math.min(-comprLen, decoded.length - 32, header.length);
    header.set(decoded.subarray(32, 32 + n), 0);
  } else {
    if (comprLen <= 0 || 32 + comprLen > decoded.length) fail("DWG R2007 文件头压缩长度非法");
    header.set(lz77Ac21(decoded, 32, comprLen, header.length), 0);
  }
  return {
    bytes,
    pagesMapOffset: u64le(header, 0x38),
    pagesMapId: u64le(header, 0x40),
    pagesMapCorrection: u64le(header, 0x18),
    pagesMapSizeCompressed: u64le(header, 0x50),
    pagesMapSizeUncompressed: u64le(header, 0x58),
    sectionsMapId: u64le(header, 0xc0),
    sectionsMapCorrection: u64le(header, 0xd8),
    sectionsMapSizeCompressed: u64le(header, 0xb0),
    sectionsMapSizeUncompressed: u64le(header, 0xc8)
  };
}

interface Env21 {
  bytes: Uint8Array;
  pagesMapOffset: number;
  pagesMapId: number;
  pagesMapCorrection: number;
  pagesMapSizeCompressed: number;
  pagesMapSizeUncompressed: number;
  sectionsMapId: number;
  sectionsMapCorrection: number;
  sectionsMapSizeCompressed: number;
  sectionsMapSizeUncompressed: number;
}

function ac21PageBuffer(
  bytes: Uint8Array,
  pageOffset: number,
  compressedSize: number,
  uncompressedSize: number,
  correctionFactor: number,
  blockSize: number
): Uint8Array {
  if (pageOffset < 0 || compressedSize < 0 || uncompressedSize < 0) fail("DWG R2007 页参数非法");
  if (uncompressedSize > MAX_SYSTEM_PAGE) fail("DWG R2007 页输出过大");
  const v = compressedSize + 7;
  const v1 = v & ~7;
  const totalSize = v1 * correctionFactor;
  if (!Number.isSafeInteger(totalSize) || totalSize > MAX_SYSTEM_PAGE || totalSize < 0) fail("DWG R2007 页大小非法");
  const factor = Math.ceil(totalSize / blockSize);
  const encodedLen = factor * 255;
  const start = 0x480 + pageOffset;
  if (start < 0 || start >= bytes.length) fail("DWG R2007 页偏移越界");
  const encoded = new Uint8Array(encodedLen);
  const n = Math.min(encodedLen, bytes.length - start);
  encoded.set(bytes.subarray(start, start + n), 0);
  const compressed = rsDeinterleave(encoded, factor, blockSize, totalSize);
  if (compressedSize === 0) return new Uint8Array(uncompressedSize);
  return lz77Ac21(compressed, 0, compressedSize, uncompressedSize);
}

function readAc21File(bytes: Uint8Array): { bytes: Uint8Array; pageRecords: Map<number, Ac21PageRecord>; sections: Map<string, Ac21SectionDesc> } {
  const meta = readAc21Meta(bytes);
  const pageMapData = ac21PageBuffer(
    bytes,
    meta.pagesMapOffset,
    meta.pagesMapSizeCompressed,
    meta.pagesMapSizeUncompressed,
    meta.pagesMapCorrection,
    239
  );
  const pageRecords = new Map<number, Ac21PageRecord>();
  let offset = 0;
  for (let p = 0; p + 16 <= pageMapData.length; p += 16) {
    const size = u64le(pageMapData, p);
    const rawId = i64le(pageMapData, p + 8);
    const id = Math.abs(rawId);
    pageRecords.set(id, { seeker: offset, size });
    offset += size;
    if (offset > bytes.length + 0x1000) break;
  }
  const mapRec = pageRecords.get(Math.abs(meta.sectionsMapId));
  if (!mapRec) fail("DWG R2007 节映射页缺失");
  const sectionMapData = ac21PageBuffer(
    bytes,
    mapRec.seeker,
    meta.sectionsMapSizeCompressed,
    meta.sectionsMapSizeUncompressed,
    meta.sectionsMapCorrection,
    239
  );
  const sections = new Map<string, Ac21SectionDesc>();
  let p = 0;
  let guard = 0;
  while (p + 64 <= sectionMapData.length && guard++ < 4096) {
    const dataSize = u64le(sectionMapData, p);
    const nameLenBytes = u64le(sectionMapData, p + 0x20);
    const encoding = u64le(sectionMapData, p + 0x30);
    const pageCount = u64le(sectionMapData, p + 0x38);
    p += 64;
    if (nameLenBytes > 1024 || pageCount > 1_000_000) fail("DWG R2007 节描述非法");
    if (p + nameLenBytes > sectionMapData.length) break;
    let name = "";
    for (let i = 0; i + 1 < nameLenBytes; i += 2) {
      const code = u16le(sectionMapData, p + i);
      if (code === 0) break;
      name += String.fromCharCode(code);
    }
    p += nameLenBytes;
    if (p + pageCount * 56 > sectionMapData.length) break;
    const pages: Ac21SectionPage[] = [];
    for (let j = 0; j < pageCount; j++) {
      pages.push({
        offset: u64le(sectionMapData, p),
        size: u64le(sectionMapData, p + 8),
        pageId: i64le(sectionMapData, p + 16),
        decompressedSize: u64le(sectionMapData, p + 24),
        compressedSize: u64le(sectionMapData, p + 32)
      });
      p += 56;
    }
    sections.set(name, { name, dataSize, encoding, pages });
  }
  return { bytes, pageRecords, sections };
}

function buildAc21Section(
  file: { bytes: Uint8Array; pageRecords: Map<number, Ac21PageRecord> },
  desc: Ac21SectionDesc
): Uint8Array {
  if (desc.dataSize < 0 || desc.dataSize > MAX_SECTION_SIZE) fail("DWG R2007 节大小非法");
  let extent = 0;
  for (const page of desc.pages) {
    if (page.offset > extent) extent = page.offset;
    extent += page.decompressedSize;
    if (extent < 0 || extent > MAX_SECTION_SIZE) fail("DWG R2007 节大小非法");
  }
  const out = new Uint8Array(Math.max(desc.dataSize, extent));
  let cursor = 0;
  for (const page of desc.pages) {
    if (page.offset > cursor) cursor = page.offset;
    if (page.decompressedSize > MAX_PAGE_SIZE) throw new Error("DWG R2007 页解压过大");
    if (cursor >= out.length) break;
    const rec = file.pageRecords.get(Math.abs(page.pageId));
    if (!rec) fail("DWG R2007 数据页缺失");
    const start = 0x480 + rec.seeker;
    if (start < 0 || start >= file.bytes.length) fail("DWG R2007 数据页越界");
    const rawLen = Math.max(rec.size, 0);
    const pageBytes: Uint8Array = new Uint8Array(Math.min(rawLen, file.bytes.length - start));
    pageBytes.set(file.bytes.subarray(start, start + pageBytes.length), 0);
    let encoded = pageBytes;
    if (desc.encoding === 4) {
      const v1 = align8(page.compressedSize);
      const blocks = Math.ceil(v1 / 251);
      if (blocks > 0) encoded = rsDeinterleave(encoded, blocks, 251, blocks * 251);
    }
    let data: Uint8Array;
    if (page.compressedSize !== page.decompressedSize) {
      data = lz77Ac21(encoded, 0, page.compressedSize, page.decompressedSize);
    } else {
      data = encoded.subarray(0, Math.min(page.decompressedSize, encoded.length));
    }
    const n = Math.min(data.length, out.length - cursor);
    if (n > 0) out.set(data.subarray(0, n), cursor);
    cursor += page.decompressedSize;
  }
  return out;
}

function extractAc21Sections(bytes: Uint8Array): DwgSectionBuffers {
  const file = readAc21File(bytes);
  const pick = (name: string): Uint8Array => {
    const desc = file.sections.get(name);
    if (!desc) fail(`DWG 缺少节 ${name}`);
    return buildAc21Section(file, desc);
  };
  return {
    classes: pick("AcDb:Classes"),
    handles: pick("AcDb:Handles"),
    objects: pick("AcDb:AcDbObjects")
  };
}

/* ───────────────────────── 入口 ───────────────────────── */

export function extractDwgSections(bytes: Uint8Array, rev: number, maintenance: number): DwgSectionBuffers {
  if (rev === 2007) {
    void maintenance;
    return extractAc21Sections(bytes);
  }
  return extractAc18Sections(bytes);
}
