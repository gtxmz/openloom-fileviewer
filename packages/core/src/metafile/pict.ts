/**
 * PICT / QuickDraw 图元文件解析与 Canvas 光栅化。
 *
 * 参考苹果 QuickDraw 图元记录集与 MS-EMF 无关：PICT 为 Macintosh 大端格式，
 * 记录由 1 字节（v1）或 2 字节（v2，偶数对齐）opcode 加参数构成。
 * 坐标点按 QuickDraw 的 Point(v, h) 存储，即先 y 后 x；矩形按 Rect(top, left, bottom, right)。
 *
 * 说明：
 * - QuickDraw 记录集没有标准的 GSave/GRestore opcode（状态由绘图端口自身保存与恢复）；
 *   本模块在回放层保留 save/restore 命令类型以维持状态机完整，解析器不会产生该类命令。
 * - PICT 没有文本对齐 opcode，文本固定按左对齐 + 基线（alphabetic）绘制。
 * - 未知/未实现的 opcode 不会崩溃或死循环：解析器安全停止并返回已解析出的可绘制内容，
 *   同时在 PictInfo.unknownOpcodes 中计数，renderPictToCanvas 会触发一次 pict.opcode 告警。
 * - 区域（Region）按包围盒矩形近似；图案（pattern）按忽略处理。
 */
import type { MetafilePoint, MetafileRect } from "./types";
import { decodeAnsiBytes, decodeBase64, encodeBase64 } from "./util";

/** 形状绘制动作：描边 / 填充 / 擦除（背景色填充）/ 反色 / 图案填充（近似前景色填充） */
export type PictVerb = "frame" | "paint" | "erase" | "invert" | "fill";

/** PICT 位图命令：rgba 为宽×高 RGBA 像素数据的 base64；src / dst 为 QuickDraw 坐标矩形 */
export type PictBitmapCommand = {
  type: "bitmap";
  src: MetafileRect;
  dst: MetafileRect;
  width: number;
  height: number;
  rgba: string;
};

/** PICT 命令（可序列化纯对象判别联合，坐标均为 PICT frame 坐标） */
export type PictCommand =
  | { type: "save" }
  | { type: "restore" }
  | { type: "clip"; rects: MetafileRect[] }
  | { type: "fgColor"; r: number; g: number; b: number }
  | { type: "bgColor"; r: number; g: number; b: number }
  | { type: "penSize"; width: number; height: number }
  | { type: "origin"; x: number; y: number }
  | { type: "textFont"; font: number }
  | { type: "textFace"; face: number }
  | { type: "textSize"; size: number }
  | { type: "textMode"; mode: number }
  | { type: "line"; x1: number; y1: number; x2: number; y2: number }
  | { type: "rect"; rect: MetafileRect; verb: PictVerb }
  | { type: "roundRect"; rect: MetafileRect; radius: number; verb: PictVerb }
  | { type: "oval"; rect: MetafileRect; verb: PictVerb }
  | { type: "arc"; rect: MetafileRect; startAngle: number; arcAngle: number; verb: PictVerb }
  | { type: "poly"; points: MetafilePoint[]; verb: PictVerb }
  | { type: "region"; rects: MetafileRect[]; verb: PictVerb }
  | { type: "text"; x: number; y: number; text: string }
  | PictBitmapCommand;

/** PICT 解析结果 */
export interface PictInfo {
  /** PICT 版本（1 或 2） */
  version: number;
  /** 画面宽度（frame.right - frame.left，与 QuickDraw 坐标同单位） */
  width: number;
  /** 画面高度（frame.bottom - frame.top） */
  height: number;
  /** 原始 frame 矩形（坐标映射时平移它到画布原点） */
  frame: MetafileRect;
  commands: PictCommand[];
  /** 解析时因未识别 opcode 而安全停止的次数（0 表示完整解析到 EndPic/结尾） */
  unknownOpcodes: number;
  /** 是否因数据截断而提前结束 */
  truncated?: boolean;
}

/** 大端二进制读取器（PICT 为大端；越界置 failed 并返回 0，不抛异常） */
class BigReader {
  readonly data: Uint8Array;
  pos: number;
  failed = false;

  constructor(data: Uint8Array, pos: number) {
    this.data = data;
    this.pos = pos;
  }

  get length(): number {
    return this.data.length;
  }

  available(n: number): boolean {
    return n >= 0 && this.pos >= 0 && this.pos + n <= this.data.length;
  }

  fail(): void {
    this.failed = true;
    this.pos = this.data.length;
  }

  u8(): number {
    if (!this.available(1)) {
      this.fail();
      return 0;
    }
    return this.data[this.pos++];
  }

  i8(): number {
    const v = this.u8();
    return v > 127 ? v - 256 : v;
  }

  u16(): number {
    if (!this.available(2)) {
      this.fail();
      return 0;
    }
    const v = (this.data[this.pos] << 8) | this.data[this.pos + 1];
    this.pos += 2;
    return v;
  }

  i16(): number {
    const v = this.u16();
    return v > 0x7fff ? v - 0x10000 : v;
  }

  u32(): number {
    if (!this.available(4)) {
      this.fail();
      return 0;
    }
    const d = this.data;
    const p = this.pos;
    this.pos += 4;
    return ((d[p] << 24) | (d[p + 1] << 16) | (d[p + 2] << 8) | d[p + 3]) >>> 0;
  }

  skip(n: number): boolean {
    if (n <= 0) return true;
    if (!this.available(n)) {
      this.fail();
      return false;
    }
    this.pos += n;
    return true;
  }

  bytes(n: number): Uint8Array {
    if (!this.available(n)) {
      this.fail();
      return new Uint8Array(0);
    }
    const b = this.data.subarray(this.pos, this.pos + n);
    this.pos += n;
    return b;
  }
}

interface PictHeader {
  version: number;
  frame: MetafileRect;
  opcodeStart: number;
}

function i16be(data: Uint8Array, off: number): number {
  const v = (data[off] << 8) | data[off + 1];
  return v > 0x7fff ? v - 0x10000 : v;
}

/** 在候选偏移处校验 PICT 头（2 字节 picture size + frame + 零填充 + 0x11 + version） */
function checkHeaderAt(data: Uint8Array, base: number): PictHeader | null {
  if (base < 0 || base + 12 > data.length) return null;
  const top = i16be(data, base + 2);
  const left = i16be(data, base + 4);
  const bottom = i16be(data, base + 6);
  const right = i16be(data, base + 8);
  if (top < 0 || left < 0 || right <= left || bottom <= top) return null;
  let p = base + 10;
  let zeros = 0;
  while (p < data.length && data[p] === 0 && zeros < 8) {
    p++;
    zeros++;
  }
  if (p + 2 > data.length) return null;
  if (data[p] !== 0x11) return null;
  const version = data[p + 1];
  if (version === 1) {
    return { version: 1, frame: { left, top, right, bottom }, opcodeStart: p + 2 };
  }
  if (version === 2) {
    if (p + 3 > data.length || data[p + 2] !== 0xff) return null;
    return { version: 2, frame: { left, top, right, bottom }, opcodeStart: p + 3 };
  }
  return null;
}

/** 探测 PICT 头：兼容 raw（偏移 0）、带 512 字节头（偏移 512）以及 "PICT" 前缀（偏移 4 / 516） */
function detectHeader(data: Uint8Array): PictHeader | null {
  if (!data || data.length < 14) return null;
  const hasPict =
    data[0] === 0x50 && data[1] === 0x49 && data[2] === 0x43 && data[3] === 0x54;
  const candidates = hasPict ? [4, 516, 0, 512] : [512, 0, 516, 4];
  for (const base of candidates) {
    const header = checkHeaderAt(data, base);
    if (header) return header;
  }
  return null;
}

/** 判断数据是否为 PICT 图元文件 */
export function isPict(data: Uint8Array): boolean {
  try {
    return detectHeader(data) !== null;
  } catch {
    return false;
  }
}

/** 读 QuickDraw Rect（top, left, bottom, right）并规范化为 MetafileRect */
function readQdRect(r: BigReader): MetafileRect | null {
  const top = r.i16();
  const left = r.i16();
  const bottom = r.i16();
  const right = r.i16();
  if (r.failed) return null;
  return { left, top, right, bottom };
}

/** 读 Pascal 字符串（1 字节长度 + Mac Roman 字节） */
function readPascalString(r: BigReader): string | null {
  const len = r.u8();
  if (r.failed) return null;
  if (len === 0) return "";
  const raw = r.bytes(len);
  if (r.failed) return null;
  return decodeAnsiBytes(raw, 77);
}

/**
 * 读 region / clip 区域，仅取包围盒矩形近似（其余扫描数据跳过）。
 * 区域编码：size(u16，含自身) + bbox(8 字节 Rect) + 扫描数据（size-10 字节）。
 * v1 兼容回退：size 不足 10 时按 8 字节裸矩形读取。
 */
function readRegionRects(r: BigReader, version: number): MetafileRect[] {
  const start = r.pos;
  if (!r.available(2)) {
    r.fail();
    return [];
  }
  const size = r.u16();
  if (r.failed) return [];
  if (size === 0) return [];
  if (size >= 10 && start + size <= r.length) {
    const rect = readQdRect(r);
    if (!rect) return [];
    const rest = size - 10;
    if (rest > 0) r.skip(rest);
    if (rect.right > rect.left && rect.bottom > rect.top) return [rect];
    return [];
  }
  if (version === 1 && start + 8 <= r.length) {
    r.pos = start;
    const rect = readQdRect(r);
    if (rect && rect.right > rect.left && rect.bottom > rect.top) return [rect];
    return [];
  }
  r.fail();
  return [];
}

/** 读 Poly 或多边形：size(u16 含自身) + bbox(8) + 顶点数组（每点 (v,h) 4 字节） */
function readPoly(r: BigReader): MetafilePoint[] | null {
  const size = r.u16();
  if (r.failed) return null;
  if (size < 10) {
    if (size > 2) r.skip(size - 2);
    return null;
  }
  if (!r.available(size - 2)) {
    r.fail();
    return null;
  }
  r.skip(8); // 包围盒
  const dataLen = size - 10;
  const count = Math.floor(dataLen / 4);
  const max = Math.min(count, 8192);
  const pts: MetafilePoint[] = [];
  for (let i = 0; i < max; i++) {
    const v = r.i16();
    const h = r.i16();
    if (r.failed) break;
    pts.push({ x: h, y: v });
  }
  const rest = dataLen - max * 4;
  if (rest > 0) r.skip(rest);
  return pts;
}

const MAX_BITMAP_PIXELS = 16_777_216;

/** 标准 PackBits 解压：0..127 复制 n+1 字节；-127..-1 重复下一字节 1-n 次；-128 无操作 */
function unpackPackBits(src: Uint8Array, out: Uint8Array): void {
  let i = 0;
  let o = 0;
  const n = src.length;
  const limit = out.length;
  while (i < n && o < limit) {
    const ctrl = src[i++];
    if (ctrl < 128) {
      const cnt = ctrl + 1;
      for (let k = 0; k < cnt && i < n && o < limit; k++) out[o++] = src[i++];
    } else if (ctrl > 128) {
      const cnt = 257 - ctrl;
      if (i >= n) break;
      const val = src[i++];
      for (let k = 0; k < cnt && o < limit; k++) out[o++] = val;
    }
  }
}

/**
 * 读取位图行数据（未压缩或 PackBits 行压缩）。
 * want=false 时只推进读取位置并返回 null；want=true 时返回 rows × lineBytes 的原始行缓冲。
 */
function readBitmapRows(
  r: BigReader,
  rows: number,
  lineBytes: number,
  packed: boolean,
  want: boolean
): Uint8Array | null {
  if (rows <= 0 || lineBytes <= 0) return null;
  if (lineBytes > 65535) {
    r.fail();
    return null;
  }
  const out = want ? new Uint8Array(rows * lineBytes) : null;
  if (!packed || lineBytes < 8) {
    for (let y = 0; y < rows; y++) {
      if (out) {
        const chunk = r.bytes(lineBytes);
        if (r.failed) break;
        out.set(chunk, y * lineBytes);
      } else if (!r.skip(lineBytes)) {
        break;
      }
    }
    return r.failed ? null : out;
  }
  const bounded = lineBytes > 250;
  for (let y = 0; y < rows; y++) {
    const len = bounded ? r.u16() : r.u8();
    if (r.failed) break;
    if (len === 0) continue;
    if (!r.available(len)) {
      r.fail();
      break;
    }
    if (out) {
      const src = r.data.subarray(r.pos, r.pos + len);
      r.pos += len;
      const dst = out.subarray(y * lineBytes, (y + 1) * lineBytes);
      dst.fill(0);
      unpackPackBits(src, dst);
    } else {
      r.pos += len;
    }
  }
  return r.failed ? null : out;
}

/** 查询索引色：优先颜色表，其次 1-bit 黑白（0=白、1=黑），其余无表情况按灰度近似 */
function lookupIndex(
  idx: number,
  bpp: number,
  cmap: Uint8Array,
  got: Uint8Array
): [number, number, number] {
  if (idx >= 0 && idx < 256 && got[idx]) {
    return [cmap[idx * 3], cmap[idx * 3 + 1], cmap[idx * 3 + 2]];
  }
  if (bpp === 1) return idx ? [0, 0, 0] : [255, 255, 255];
  const max = (1 << bpp) - 1;
  const v = max > 0 ? Math.round((idx * 255) / max) : 0;
  return [v, v, v];
}

/** 把原始行缓冲解释为 RGBA 像素（支持 1/2/4/8 索引色、16 位 RGB555、24 位交错 RGB、32 位 planar） */
function interpretPixmap(
  rows: Uint8Array,
  lineBytes: number,
  columns: number,
  rowCount: number,
  bpp: number,
  componentCount: number,
  cmap: Uint8Array,
  got: Uint8Array
): Uint8Array {
  const rgba = new Uint8Array(columns * rowCount * 4);
  for (let y = 0; y < rowCount; y++) {
    const base = y * lineBytes;
    let o = y * columns * 4;
    let bit = 0;
    for (let x = 0; x < columns; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 255;
      if (bpp === 8) {
        const p = base + x;
        const idx = p < rows.length ? rows[p] : 0;
        const c = lookupIndex(idx, 8, cmap, got);
        r = c[0];
        g = c[1];
        b = c[2];
      } else if (bpp === 1 || bpp === 2 || bpp === 4) {
        const byteIdx = base + (bit >> 3);
        const shift = 8 - bpp - (bit & 7);
        const byte = byteIdx < rows.length ? rows[byteIdx] : 0;
        const idx = (byte >> shift) & ((1 << bpp) - 1);
        bit += bpp;
        const c = lookupIndex(idx, bpp, cmap, got);
        r = c[0];
        g = c[1];
        b = c[2];
      } else if (bpp === 16) {
        const p0 = base + 2 * x;
        const i0 = p0 < rows.length ? rows[p0] : 0;
        const k0 = p0 + 1 < rows.length ? rows[p0 + 1] : 0;
        r = (i0 & 0x7c) << 1;
        g = ((i0 & 0x03) << 6) | ((k0 & 0xe0) >> 2);
        b = (k0 & 0x1f) << 3;
      } else if (bpp === 24) {
        const p = base + 3 * x;
        r = p < rows.length ? rows[p] : 0;
        g = p + 1 < rows.length ? rows[p + 1] : 0;
        b = p + 2 < rows.length ? rows[p + 2] : 0;
      } else if (bpp === 32) {
        const p = base + x;
        if (componentCount >= 4) {
          a = p < rows.length ? rows[p] : 255;
          r = p + columns < rows.length ? rows[p + columns] : 0;
          g = p + columns * 2 < rows.length ? rows[p + columns * 2] : 0;
          b = p + columns * 3 < rows.length ? rows[p + columns * 3] : 0;
        } else {
          r = p < rows.length ? rows[p] : 0;
          g = p + columns < rows.length ? rows[p + columns] : 0;
          b = p + columns * 2 < rows.length ? rows[p + columns * 2] : 0;
        }
      }
      rgba[o++] = r;
      rgba[o++] = g;
      rgba[o++] = b;
      rgba[o++] = a;
    }
  }
  return rgba;
}

/**
 * 解析位图类 opcode（BitsRect / BitsRgn / PackBitsRect / PackBitsRgn / DirectBitsRect / DirectBitsRgn）。
 * 始终完整消费记录字节（含像素数据）；无可用像素或位深不支持时返回 null。
 */
function parseBitmapCommand(
  r: BigReader,
  code: number
): Extract<PictCommand, { type: "bitmap" }> | null {
  const direct = code === 0x9a || code === 0x9b;
  const packed = code === 0x98 || code === 0x99 || direct;
  const hasMask = code === 0x91 || code === 0x99 || code === 0x9b;

  let rowBytesRaw = 0;
  if (direct) {
    r.u32(); // baseAddr（跳过）
    rowBytesRaw = r.u16();
  } else {
    rowBytesRaw = r.u16();
  }
  if (r.failed) return null;
  const isPixmap = direct || (rowBytesRaw & 0x8000) !== 0;
  const rowBytes = rowBytesRaw & 0x7fff;
  const bounds = readQdRect(r);
  if (!bounds || r.failed) return null;
  const columns = bounds.right - bounds.left;
  const rows = bounds.bottom - bounds.top;

  let bpp = 1;
  let componentCount = 1;
  const cmap = new Uint8Array(256 * 3);
  const got = new Uint8Array(256);

  if (isPixmap) {
    // PixMap 结构 36 字节：pmVersion, packType, packSize, hRes, vRes, pixelType, pixelSize, cmpCount, cmpSize, planeBytes, pmTable, pmReserved
    r.skip(2);
    r.skip(2);
    r.skip(4);
    r.skip(4);
    r.skip(4);
    r.skip(2);
    const pixelSize = r.u16();
    const cmpCount = r.u16();
    r.skip(2);
    r.skip(4);
    r.skip(4);
    r.skip(4);
    if (r.failed) return null;
    bpp = pixelSize;
    componentCount = cmpCount > 0 ? cmpCount : bpp > 8 ? 3 : 1;
    if (!direct) {
      // ColorTable：ctSeed(u32), ctFlags(u16), ctSize(u16)，entries = ctSize + 1
      r.u32();
      const ctFlags = r.u16();
      const ctSizeRaw = r.u16();
      if (r.failed) return null;
      const entries = (ctSizeRaw & 0x8000) !== 0 ? 0 : ctSizeRaw + 1;
      if (entries > 4096) {
        r.fail();
        return null;
      }
      const ordered = (ctFlags & 0x8000) !== 0;
      for (let i = 0; i < entries; i++) {
        const idx = r.u16();
        const red = r.u16() >> 8;
        const green = r.u16() >> 8;
        const blue = r.u16() >> 8;
        if (r.failed) return null;
        const pos = ordered ? i : idx;
        if (pos >= 0 && pos < 256) {
          cmap[pos * 3] = red;
          cmap[pos * 3 + 1] = green;
          cmap[pos * 3 + 2] = blue;
          got[pos] = 1;
        }
      }
    }
  } else {
    bpp = 1;
  }

  // srcRect, dstRect, transfer mode
  const src = readQdRect(r);
  const dst = readQdRect(r);
  r.u16();
  if (r.failed || !src || !dst) return null;
  if (hasMask) {
    const len = r.u16();
    if (r.failed) return null;
    if (len > 2) r.skip(len - 2);
    if (r.failed) return null;
  }

  // 行字节数：rowBytes 缺省时按位深与宽度派生
  let lineBytes = rowBytes;
  if (lineBytes <= 0) {
    if (bpp === 16) lineBytes = columns * 2;
    else if (bpp === 24) lineBytes = columns * 3;
    else if (bpp === 32) lineBytes = columns * (componentCount >= 4 ? 4 : 3);
    else if (bpp === 1 || bpp === 2 || bpp === 4 || bpp === 8) lineBytes = Math.ceil((columns * bpp) / 8);
    else lineBytes = 0;
  }
  const supportedBpp =
    bpp === 1 || bpp === 2 || bpp === 4 || bpp === 8 || bpp === 16 || bpp === 24 || bpp === 32;
  const want =
    supportedBpp &&
    columns > 0 &&
    rows > 0 &&
    lineBytes > 0 &&
    columns * rows <= MAX_BITMAP_PIXELS &&
    dst.right > dst.left &&
    dst.bottom > dst.top;

  const rawRows = readBitmapRows(r, rows, lineBytes, packed, want);
  if (r.failed) return null;
  if (!want || !rawRows) return null;

  const rgba = interpretPixmap(rawRows, lineBytes, columns, rows, bpp, componentCount, cmap, got);
  return {
    type: "bitmap",
    src,
    dst,
    width: columns,
    height: rows,
    rgba: encodeBase64(rgba)
  };
}

interface ParseState {
  version: number;
  penX: number;
  penY: number;
  textX: number;
  textY: number;
  ovW: number;
  ovH: number;
  lastRect: MetafileRect | null;
  lastPoly: MetafilePoint[] | null;
  lastRegion: MetafileRect[] | null;
}

function verbForRect(code: number): PictVerb {
  switch (code % 5) {
    case 0:
      return "frame";
    case 1:
      return "paint";
    case 2:
      return "erase";
    case 3:
      return "invert";
    default:
      return "fill";
  }
}

function validRect(rect: MetafileRect): boolean {
  return rect.right > rect.left && rect.bottom > rect.top;
}

/** 解析 PICT 图元文件；头部非法或数据损坏无法识别时返回 null */
export function parsePict(data: Uint8Array): PictInfo | null {
  if (!data || data.length === 0) return null;
  try {
    const header = detectHeader(data);
    if (!header) return null;
    const frame = header.frame;
    const width = frame.right - frame.left;
    const height = frame.bottom - frame.top;
    if (!(width > 0) || !(height > 0)) return null;

    const commands: PictCommand[] = [];
    const st: ParseState = {
      version: header.version,
      penX: 0,
      penY: 0,
      textX: 0,
      textY: 0,
      ovW: 0,
      ovH: 0,
      lastRect: null,
      lastPoly: null,
      lastRegion: null
    };
    const r = new BigReader(data, header.opcodeStart);
    let unknownOpcodes = 0;
    let stop = false;
    let truncated = false;

    /** 安全停止：记录未识别 opcode 并保留已解析的命令 */
    const halt = (): void => {
      unknownOpcodes++;
      stop = true;
    };

    while (!stop && !r.failed) {
      let op: number;
      if (st.version === 1) {
        op = r.u8();
      } else {
        // v2 opcode 按 2 字节对齐（以文件绝对偏移为准）
        if (r.pos % 2 !== 0 && r.pos + 1 <= r.length) r.pos++;
        op = r.u16();
      }
      if (r.failed) {
        truncated = true;
        break;
      }
      if (op === 0x0000) continue; // NOP
      if (op === 0x00ff) break; // EndPic（v1: 0xFF，v2: 0x00FF）
      if (op === 0x0c00) {
        // Version2HeaderOp：24 字节子头
        r.skip(24);
        if (r.failed) truncated = true;
        continue;
      }

      switch (op) {
        case 0x0001: {
          // Clip（v2 为 region；v1 兼容 region 或 8 字节裸矩形）
          const rects = readRegionRects(r, st.version);
          if (rects.length > 0) commands.push({ type: "clip", rects });
          break;
        }
        case 0x0002: // BkPat（8 字节图案，忽略）
        case 0x0009: // PnPat
        case 0x000a: // FillPat
          r.skip(8);
          break;
        case 0x0003: {
          const font = r.u16();
          if (!r.failed) commands.push({ type: "textFont", font });
          break;
        }
        case 0x0004: {
          const face = r.u8();
          if (!r.failed) commands.push({ type: "textFace", face });
          break;
        }
        case 0x0005: {
          const mode = r.u16();
          if (!r.failed) commands.push({ type: "textMode", mode });
          break;
        }
        case 0x0006:
          r.skip(4); // SpExtra
          break;
        case 0x0007: {
          const h = r.i16();
          const v = r.i16();
          if (!r.failed) {
            const pw = Math.max(1, Math.abs(h) || 1);
            const ph = Math.max(1, Math.abs(v) || 1);
            commands.push({ type: "penSize", width: pw, height: ph });
          }
          break;
        }
        case 0x0008:
          r.skip(2); // PnMode
          break;
        case 0x000b: {
          const h = r.i16();
          const v = r.i16();
          if (!r.failed) {
            st.ovW = Math.max(0, Math.abs(h));
            st.ovH = Math.max(0, Math.abs(v));
          }
          break;
        }
        case 0x000c: {
          const dh = r.i16();
          const dv = r.i16();
          if (!r.failed) commands.push({ type: "origin", x: dh, y: dv });
          break;
        }
        case 0x000d: {
          const size = r.u16();
          if (!r.failed) commands.push({ type: "textSize", size: Math.max(1, size) });
          break;
        }
        case 0x000e: {
          const v = r.u32();
          if (!r.failed) {
            const color = { r: (v >>> 16) & 0xff, g: (v >>> 8) & 0xff, b: v & 0xff };
            commands.push({ type: "fgColor", ...color });
          }
          break;
        }
        case 0x000f: {
          const v = r.u32();
          if (!r.failed) {
            const color = { r: (v >>> 16) & 0xff, g: (v >>> 8) & 0xff, b: v & 0xff };
            commands.push({ type: "bgColor", ...color });
          }
          break;
        }
        case 0x0010:
          r.skip(8); // TxRatio
          break;
        case 0x0012:
        case 0x0013:
        case 0x0014: // PixPat（彩色图案，结构复杂，安全停止）
        case 0x0017:
        case 0x0018:
        case 0x0019:
        case 0x002c:
        case 0x002d:
        case 0x002e:
        case 0x002f:
          halt();
          break;
        case 0x0015:
          r.skip(2); // PnLocHFrac
          break;
        case 0x0016:
          r.skip(2); // ChExtra
          break;
        case 0x001a: {
          const rr = r.u16();
          const gg = r.u16();
          const bb = r.u16();
          if (!r.failed) commands.push({ type: "fgColor", r: rr >> 8, g: gg >> 8, b: bb >> 8 });
          break;
        }
        case 0x001b: {
          const rr = r.u16();
          const gg = r.u16();
          const bb = r.u16();
          if (!r.failed) commands.push({ type: "bgColor", r: rr >> 8, g: gg >> 8, b: bb >> 8 });
          break;
        }
        case 0x001c: // HiliteMode
        case 0x001e: // DefHilite
          break;
        case 0x001d: // HiliteColor
          r.skip(6);
          break;
        case 0x001f: // OpColor（算术模式颜色，忽略）
          r.skip(6);
          break;
        case 0x0020: {
          // Line(pnLoc, newPt)
          const v1 = r.i16();
          const h1 = r.i16();
          const v2 = r.i16();
          const h2 = r.i16();
          if (!r.failed) {
            st.penX = h2;
            st.penY = v2;
            if (h1 !== h2 || v1 !== v2) {
              commands.push({ type: "line", x1: h1, y1: v1, x2: h2, y2: v2 });
            }
          }
          break;
        }
        case 0x0021: {
          // LineFrom(newPt)
          const v = r.i16();
          const h = r.i16();
          if (!r.failed) {
            commands.push({ type: "line", x1: st.penX, y1: st.penY, x2: h, y2: v });
            st.penX = h;
            st.penY = v;
          }
          break;
        }
        case 0x0022: {
          // ShortLine(pnLoc, dh, dv)
          const v = r.i16();
          const h = r.i16();
          const dh = r.i8();
          const dv = r.i8();
          if (!r.failed) {
            const x2 = h + dh;
            const y2 = v + dv;
            commands.push({ type: "line", x1: h, y1: v, x2, y2 });
            st.penX = x2;
            st.penY = y2;
          }
          break;
        }
        case 0x0023: {
          // ShortLineFrom(dh, dv)
          const dh = r.i8();
          const dv = r.i8();
          if (!r.failed) {
            const x2 = st.penX + dh;
            const y2 = st.penY + dv;
            commands.push({ type: "line", x1: st.penX, y1: st.penY, x2, y2 });
            st.penX = x2;
            st.penY = y2;
          }
          break;
        }
        case 0x0028: {
          // LongText(txLoc, Pascal 串)
          const v = r.i16();
          const h = r.i16();
          const s = readPascalString(r);
          if (!r.failed && s !== null) {
            st.textX = h;
            st.textY = v;
            if (s.length > 0) commands.push({ type: "text", x: h, y: v, text: s });
          }
          break;
        }
        case 0x0029: {
          // DHText
          const dh = r.u8();
          const s = readPascalString(r);
          if (!r.failed && s !== null) {
            st.textX += dh;
            if (s.length > 0) commands.push({ type: "text", x: st.textX, y: st.textY, text: s });
          }
          break;
        }
        case 0x002a: {
          // DVText
          const dv = r.u8();
          const s = readPascalString(r);
          if (!r.failed && s !== null) {
            st.textY += dv;
            if (s.length > 0) commands.push({ type: "text", x: st.textX, y: st.textY, text: s });
          }
          break;
        }
        case 0x002b: {
          // DHDVText
          const dh = r.u8();
          const dv = r.u8();
          const s = readPascalString(r);
          if (!r.failed && s !== null) {
            st.textX += dh;
            st.textY += dv;
            if (s.length > 0) commands.push({ type: "text", x: st.textX, y: st.textY, text: s });
          }
          break;
        }
        default: {
          if (op >= 0x0030 && op <= 0x005c) {
            // Rect(0x30-0x3C) / RoundRect(0x40-0x4C) / Oval(0x50-0x5C) 及各自的 Same 变体
            // 保留区间：0x35-0x37、0x45-0x47、0x55-0x57 带 8 字节无数据；0x3D-0x3F、0x4D-0x4F、0x5D-0x5F 无参数
            if (
              (op >= 0x0035 && op <= 0x0037) ||
              (op >= 0x0045 && op <= 0x0047) ||
              (op >= 0x0055 && op <= 0x0057)
            ) {
              r.skip(8);
              break;
            }
            if (
              (op >= 0x003d && op <= 0x003f) ||
              (op >= 0x004d && op <= 0x004f)
            ) {
              break;
            }
            const group = op < 0x40 ? 0 : op < 0x50 ? 1 : 2;
            const base = group === 0 ? 0x30 : group === 1 ? 0x40 : 0x50;
            const offset = op - base; // 0..4 或 8..12
            const isSame = offset >= 8;
            const verb = verbForRect(offset & 0x07);
            let rect: MetafileRect | null;
            if (isSame) {
              rect = st.lastRect;
            } else {
              rect = readQdRect(r);
              if (rect) st.lastRect = rect;
            }
            if (rect && validRect(rect)) {
              if (group === 0) commands.push({ type: "rect", rect, verb });
              else if (group === 1) {
                const radius = Math.min(st.ovW, st.ovH) / 2;
                commands.push({ type: "roundRect", rect, radius: radius > 0 ? radius : 0, verb });
              } else commands.push({ type: "oval", rect, verb });
            }
            break;
          }
          if (op >= 0x003d && op <= 0x003f) break;
          if (op >= 0x0045 && op <= 0x0047) {
            r.skip(8);
            break;
          }
          if (op >= 0x004d && op <= 0x004f) break;
          if (op >= 0x0055 && op <= 0x0057) {
            r.skip(8);
            break;
          }
          if (op >= 0x005d && op <= 0x005f) break;
          if (op >= 0x0060 && op <= 0x006f) {
            // Arc 系列（0x60-0x6C）及其保留区间
            const low = op & 0xff;
            if (low >= 0x65 && low <= 0x67) {
              r.skip(12);
              break;
            }
            if (low >= 0x6d && low <= 0x6f) {
              r.skip(4);
              break;
            }
            const isSame = low >= 0x68;
            const verb = verbForRect(low - (isSame ? 0x68 : 0x60));
            let rect: MetafileRect | null = null;
            if (!isSame) {
              rect = readQdRect(r);
              if (rect) st.lastRect = rect;
            } else {
              rect = st.lastRect;
            }
            const startAngle = r.i16();
            const arcAngle = r.i16();
            if (!r.failed && rect && validRect(rect) && arcAngle !== 0) {
              commands.push({ type: "arc", rect, startAngle, arcAngle, verb });
            }
            break;
          }
          if (op >= 0x0070 && op <= 0x007c) {
            // Poly 系列（0x70-0x74）与 SamePoly（0x78-0x7C）
            const low = op & 0xff;
            if (low >= 0x75 && low <= 0x77) {
              halt();
              break;
            }
            const isSame = low >= 0x78;
            const verb = verbForRect(low - (isSame ? 0x78 : 0x70));
            let pts: MetafilePoint[] | null = null;
            if (isSame) {
              pts = st.lastPoly;
            } else {
              pts = readPoly(r);
              if (pts) st.lastPoly = pts;
            }
            if (pts && pts.length >= 2) commands.push({ type: "poly", points: pts, verb });
            break;
          }
          if (op >= 0x007d && op <= 0x007f) break;
          if (op >= 0x0080 && op <= 0x008c) {
            // Rgn 系列（0x80-0x84）、保留区（0x85-0x87 按 RegionOp 忽略）、SameRgn（0x88-0x8C）
            const low = op & 0xff;
            if (low >= 0x85 && low <= 0x87) {
              readRegionRects(r, st.version);
              break;
            }
            const isSame = low >= 0x88;
            const verb = verbForRect(low - (isSame ? 0x88 : 0x80));
            let rects: MetafileRect[] | null = null;
            if (isSame) {
              rects = st.lastRegion;
            } else {
              rects = readRegionRects(r, st.version);
              if (rects.length > 0) st.lastRegion = rects;
            }
            if (rects && rects.length > 0) commands.push({ type: "region", rects, verb });
            break;
          }
          if (op >= 0x008d && op <= 0x008f) break;
          if (op >= 0x0090 && op <= 0x009b) {
            const bmp = parseBitmapCommand(r, op);
            if (bmp) commands.push(bmp);
            break;
          }
          if (op >= 0x009c && op <= 0x009f) {
            halt();
            break;
          }
          if (op === 0x00a0) {
            // ShortComment(kind)
            r.skip(2);
            break;
          }
          if (op === 0x00a1) {
            // LongComment(kind, size, data)
            r.u16(); // kind
            const len = r.u16();
            if (!r.failed && len > 0) {
              r.skip(4);
              if (len > 4) r.skip(len - 4);
            }
            break;
          }
          if (op >= 0x00a2 && op <= 0x00af) {
            halt();
            break;
          }
          if (op >= 0x00b0 && op <= 0x00cf) break; // 保留（无参数）
          if (op >= 0x00d0 && op <= 0x00fe) {
            halt();
            break;
          }
          if (op >= 0x0100 && op <= 0x7fff) {
            // 保留 opcode：按规范参数长度 = (opcode >> 7) & 0xff 跳过
            r.skip((op >> 7) & 0xff);
            break;
          }
          if (op >= 0x8000 && op <= 0x80ff) break; // 保留（无参数）
          if (op >= 0x8100) {
            // QuickTime(0x8200) 与高位保留 opcode：安全停止
            halt();
            break;
          }
          // 其余未识别 opcode：安全停止并保留已解析命令
          halt();
          break;
        }
      }
      if (r.failed) truncated = true;
    }

    const result: PictInfo = {
      version: st.version,
      width,
      height,
      frame,
      commands,
      unknownOpcodes
    };
    if (truncated) result.truncated = true;
    return result;
  } catch {
    return null;
  }
}

/** Mac 字体编号（TxFont）到 CSS 字体族（含常见回退） */
function pictFontFamily(font: number): string {
  switch (font) {
    case 0:
      return "Chicago, Geneva, Helvetica, Arial, sans-serif";
    case 1:
      return "Geneva, Helvetica, Arial, sans-serif";
    case 2:
      return "Monaco, Courier New, Courier, monospace";
    case 3:
      return "New York, Times New Roman, Times, serif";
    case 4:
      return "Times New Roman, Times, serif";
    case 5:
      return "Helvetica, Arial, sans-serif";
    case 6:
      return "Courier New, Courier, monospace";
    case 7:
      return "Symbol, serif";
    case 8:
      return "Taliesin, Geneva, sans-serif";
    case 11:
      return "Cairo, Geneva, sans-serif";
    case 12:
      return "Los Angeles, Geneva, sans-serif";
    case 20:
      return "Times New Roman, Times, serif";
    case 21:
      return "Helvetica, Arial, sans-serif";
    case 22:
      return "Courier New, Courier, monospace";
    default:
      return "Helvetica, Arial, sans-serif";
  }
}

interface PictPaintState {
  fg: { r: number; g: number; b: number };
  bg: { r: number; g: number; b: number };
  penW: number;
  font: number;
  face: number;
  size: number;
}

function rgbCss(c: { r: number; g: number; b: number }): string {
  return `rgb(${c.r}, ${c.g}, ${c.b})`;
}

/** 按动词描边 / 填充当前路径（调用前路径已 beginPath 并完成子路径构造） */
function paintShape(
  ctx: CanvasRenderingContext2D,
  st: PictPaintState,
  verb: PictVerb
): void {
  if (verb === "frame") {
    ctx.strokeStyle = rgbCss(st.fg);
    ctx.lineWidth = Math.max(1, st.penW);
    ctx.lineJoin = "miter";
    ctx.stroke();
    return;
  }
  if (verb === "erase") {
    ctx.fillStyle = rgbCss(st.bg);
    ctx.fill();
    return;
  }
  if (verb === "invert") {
    const prev = ctx.globalCompositeOperation;
    ctx.globalCompositeOperation = "difference";
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.globalCompositeOperation = prev ?? "source-over";
    return;
  }
  ctx.fillStyle = rgbCss(st.fg);
  ctx.fill();
}

/** 构造圆角矩形路径（不依赖 ctx.roundRect，便于离屏/mock 环境） */
function traceRoundRect(ctx: CanvasRenderingContext2D, rect: MetafileRect, radius: number): void {
  const w = rect.right - rect.left;
  const h = rect.bottom - rect.top;
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  if (r <= 0) {
    ctx.rect(rect.left, rect.top, w, h);
    return;
  }
  const l = rect.left;
  const t = rect.top;
  const rt = rect.right;
  const b = rect.bottom;
  ctx.moveTo(l + r, t);
  ctx.lineTo(rt - r, t);
  ctx.quadraticCurveTo(rt, t, rt, t + r);
  ctx.lineTo(rt, b - r);
  ctx.quadraticCurveTo(rt, b, rt - r, b);
  ctx.lineTo(l + r, b);
  ctx.quadraticCurveTo(l, b, l, b - r);
  ctx.lineTo(l, t + r);
  ctx.quadraticCurveTo(l, t, l + r, t);
  ctx.closePath();
}

/** 回放 PICT 命令到 Canvas 2D 上下文（坐标使用 PICT frame 坐标，由调用方完成平移与缩放） */
export function paintPict(ctx: CanvasRenderingContext2D, info: PictInfo): void {
  const st: PictPaintState = {
    fg: { r: 0, g: 0, b: 0 },
    bg: { r: 255, g: 255, b: 255 },
    penW: 1,
    font: 0,
    face: 0,
    size: 12
  };
  for (const cmd of info.commands) {
    switch (cmd.type) {
      case "save":
        ctx.save();
        break;
      case "restore":
        ctx.restore();
        break;
      case "fgColor":
        st.fg = { r: cmd.r, g: cmd.g, b: cmd.b };
        break;
      case "bgColor":
        st.bg = { r: cmd.r, g: cmd.g, b: cmd.b };
        break;
      case "penSize":
        st.penW = Math.max(1, cmd.width);
        break;
      case "origin":
        if (cmd.x !== 0 || cmd.y !== 0) ctx.translate(cmd.x, cmd.y);
        break;
      case "textFont":
        st.font = cmd.font;
        break;
      case "textFace":
        st.face = cmd.face;
        break;
      case "textSize":
        st.size = Math.max(1, cmd.size);
        break;
      case "textMode":
        break;
      case "clip": {
        if (cmd.rects.length === 0) break;
        ctx.beginPath();
        for (const rect of cmd.rects) {
          if (rect.right > rect.left && rect.bottom > rect.top) {
            ctx.rect(rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top);
          }
        }
        ctx.clip();
        break;
      }
      case "line": {
        if (cmd.x1 === cmd.x2 && cmd.y1 === cmd.y2) break;
        ctx.beginPath();
        ctx.moveTo(cmd.x1, cmd.y1);
        ctx.lineTo(cmd.x2, cmd.y2);
        ctx.strokeStyle = rgbCss(st.fg);
        ctx.lineWidth = Math.max(1, st.penW);
        ctx.stroke();
        break;
      }
      case "rect": {
        if (!validRect(cmd.rect)) break;
        ctx.beginPath();
        ctx.rect(cmd.rect.left, cmd.rect.top, cmd.rect.right - cmd.rect.left, cmd.rect.bottom - cmd.rect.top);
        paintShape(ctx, st, cmd.verb);
        break;
      }
      case "roundRect": {
        if (!validRect(cmd.rect)) break;
        ctx.beginPath();
        traceRoundRect(ctx, cmd.rect, cmd.radius);
        paintShape(ctx, st, cmd.verb);
        break;
      }
      case "oval": {
        if (!validRect(cmd.rect)) break;
        const w = cmd.rect.right - cmd.rect.left;
        const h = cmd.rect.bottom - cmd.rect.top;
        const cx = cmd.rect.left + w / 2;
        const cy = cmd.rect.top + h / 2;
        ctx.beginPath();
        ctx.ellipse(cx, cy, w / 2, h / 2, 0, 0, Math.PI * 2);
        paintShape(ctx, st, cmd.verb);
        break;
      }
      case "arc": {
        if (!validRect(cmd.rect) || cmd.arcAngle === 0) break;
        const w = cmd.rect.right - cmd.rect.left;
        const h = cmd.rect.bottom - cmd.rect.top;
        const cx = cmd.rect.left + w / 2;
        const cy = cmd.rect.top + h / 2;
        // QuickDraw 角度以 12 点方向为 0°、顺时针为正；Canvas 以 3 点方向为 0°、顺时针为正
        const start = ((cmd.startAngle - 90) * Math.PI) / 180;
        const sweep = (cmd.arcAngle * Math.PI) / 180;
        const end = start + sweep;
        const ccw = sweep < 0;
        ctx.beginPath();
        if (cmd.verb === "frame") {
          ctx.ellipse(cx, cy, w / 2, h / 2, 0, start, end, ccw);
        } else {
          ctx.moveTo(cx, cy);
          ctx.ellipse(cx, cy, w / 2, h / 2, 0, start, end, ccw);
          ctx.closePath();
        }
        paintShape(ctx, st, cmd.verb);
        break;
      }
      case "poly": {
        const pts = cmd.points;
        if (pts.length < 2) break;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.closePath();
        paintShape(ctx, st, cmd.verb);
        break;
      }
      case "region": {
        if (cmd.rects.length === 0) break;
        ctx.beginPath();
        for (const rect of cmd.rects) {
          if (rect.right > rect.left && rect.bottom > rect.top) {
            ctx.rect(rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top);
          }
        }
        paintShape(ctx, st, cmd.verb);
        break;
      }
      case "text": {
        const bold = (st.face & 1) !== 0;
        const italic = (st.face & 2) !== 0;
        ctx.fillStyle = rgbCss(st.fg);
        ctx.textAlign = "left";
        ctx.textBaseline = "alphabetic";
        ctx.font = `${italic ? "italic " : ""}${bold ? "bold " : ""}${st.size}px ${pictFontFamily(st.font)}`;
        ctx.fillText(cmd.text, cmd.x, cmd.y);
        break;
      }
      case "bitmap": {
        const dw = cmd.dst.right - cmd.dst.left;
        const dh = cmd.dst.bottom - cmd.dst.top;
        if (dw <= 0 || dh <= 0 || cmd.width <= 0 || cmd.height <= 0) break;
        if (typeof document === "undefined") break;
        const bytes = decodeBase64(cmd.rgba);
        const need = cmd.width * cmd.height * 4;
        if (!bytes || bytes.length < need) break;
        const tmp = document.createElement("canvas");
        tmp.width = cmd.width;
        tmp.height = cmd.height;
        const tctx = tmp.getContext("2d");
        if (
          !tctx ||
          typeof tctx.createImageData !== "function" ||
          typeof tctx.putImageData !== "function"
        ) {
          break;
        }
        const image = tctx.createImageData(cmd.width, cmd.height);
        if (!image || !image.data || image.data.length < need) break;
        image.data.set(bytes.subarray(0, need));
        tctx.putImageData(image, 0, 0);
        ctx.drawImage(
          tmp,
          0,
          0,
          cmd.width,
          cmd.height,
          cmd.dst.left,
          cmd.dst.top,
          dw,
          dh
        );
        break;
      }
      default:
        break;
    }
  }
}

/** DPR 上限（与 renderMetafileToCanvas / createScaledCanvas 保持一致） */
const PICT_DPR_CAP = 2;

/**
 * 解析并渲染 PICT 图元文件到一张带 DPR 的离屏 canvas。
 * 无 document 或无 2d 上下文的环境返回 null；解析失败返回 null；不抛异常。
 * 遇到未识别 opcode 而提前停止解析时触发一次 pict.opcode 告警并绘制已解析内容。
 */
export function renderPictToCanvas(
  data: Uint8Array,
  width: number,
  height: number,
  opts?: { scale?: number; onWarn?: (code: string, message: string) => void }
): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  let info: PictInfo | null = null;
  try {
    info = parsePict(data);
  } catch {
    info = null;
  }
  if (!info) return null;
  if (info.unknownOpcodes > 0 && opts && typeof opts.onWarn === "function") {
    opts.onWarn("pict.opcode", `PICT 中有 ${info.unknownOpcodes} 个未能识别的 opcode，已停止解析并绘制已解析部分`);
  }
  const scale = opts && typeof opts.scale === "number" && opts.scale > 0 ? opts.scale : 1;
  const cssW = width > 0 ? width : info.width;
  const cssH = height > 0 ? height : info.height;
  if (!(cssW > 0) || !(cssH > 0)) return null;
  let dpr = 1;
  if (
    typeof window !== "undefined" &&
    typeof window.devicePixelRatio === "number" &&
    window.devicePixelRatio > 0
  ) {
    dpr = Math.min(window.devicePixelRatio, PICT_DPR_CAP);
  }
  const pixelRatio = dpr * scale;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(cssW * pixelRatio));
    canvas.height = Math.max(1, Math.round(cssH * pixelRatio));
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    canvas.style.display = "block";
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.save();
    ctx.scale(pixelRatio, pixelRatio);
    try {
      // 白底（PICT 画面本身不透明）
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, cssW, cssH);
      // 把 frame 映射到目标 CSS 尺寸，并平移到原点
      ctx.scale(cssW / info.width, cssH / info.height);
      ctx.translate(-info.frame.left, -info.frame.top);
      paintPict(ctx, info);
    } finally {
      ctx.restore();
    }
    return canvas;
  } catch {
    return null;
  }
}
