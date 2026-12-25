/**
 * DWG 只读解析器（R13 / R14 / R2000 / R2004 / R2007 / R2010 / R2013 / R2018，
 * AC1012 / AC1014 / AC1015 / AC1018 / AC1021 / AC1024 / AC1027 / AC1032；
 * 高于 R2018 的未知版本按 R2018 规则兼容尝试）。
 * 自研解析：文件头定位、容器解压（R2004+）、位读器、类表、句柄表、
 * 对象/实体公共数据、图层/线型/块表记录与常见二维实体（LINE/CIRCLE/ARC/
 * ELLIPSE/LWPOLYLINE/POLYLINE_2D/POLYLINE_3D/POLYLINE_MESH（多边形网格）/POLYLINE_PFACE（多面网格）/TEXT/MTEXT/INSERT（含 ATTRIB）/MINSERT/SOLID/TRACE/3DFACE/
 * SPLINE/HATCH（R2000+）/DIMENSION（展开匿名几何块）/LEADER（R2000+）/MLINE（R2000+，
 * 扫描 MLINESTYLE 样式）/POINT/RAY/XLINE/TOLERANCE/MESH/HELIX/MULTILEADER/ACAD_TABLE（类对象）/
 * WIPEOUT 遮罩跳过/代理图形）。
 * REGION/3DSOLID/BODY 等 ACIS 三维实体暂不支持，解析时给出跳过提示。
 * 更低或兼容尝试失败的更高版本返回带提示的空文档；坐标保持 CAD 世界坐标（y 轴向上）。
 */
import {
  OpenLoomFileViewerError,
  transformPath,
  type DetectHint,
  type Matrix,
  type ParseContext,
  type PathCmd
} from "@open-loom.com/fileviewer-core";
import { extractDwgSections, type DwgSectionBuffers } from "./dwg-container";
import { aciToRgb } from "./aci";
import {
  applyPoint,
  circleCmds,
  cmdsBBox,
  ellipseArcCmds,
  emptyBounds,
  identity,
  multiply,
  polylineCmds,
  quadFillCmds,
  rotate,
  scale,
  splineCmds,
  translate,
  unionBounds,
  type Point2,
  type PolyVertex
} from "./geometry";
import { applyVportView, applyViewTwist, cleanAcadText, cleanMText, ocsMatrix, textBBox, wrapMText } from "./dxf";
import { decodeProxyGraphics } from "./proxy";
import { clipInfiniteLine, type CadDoc, type CadLayerInfo, type CadNotice, type CadShape, type CadText } from "./model";

const MAX_SHAPES = 500_000;
const MAX_TEXTS = 30_000;
const MAX_LAYERS = 4_096;
const MAX_BLOCK_DEPTH = 8;
const MAX_DROPPED_TYPES = 8;
const MAX_POINTS = 200_000;
const MAX_MINSERT = 512;

const LINEWEIGHTS = [0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200, 211];

export const DWG_FORMAT = "dwg";

/* ───────────────────────── 基础工具 ───────────────────────── */

const SCRATCH = new Uint8Array(8);
const SCRATCH_VIEW = new DataView(SCRATCH.buffer);

class Bits {
  bit: number;
  /** R2007+ 字符串流读取器：undefined=旧版字节串，null=无字符串流，Bits=UTF-16 字符串流 */
  text: Bits | null | undefined = undefined;

  constructor(
    private readonly bytes: Uint8Array,
    public limit: number,
    bit = 0
  ) {
    this.bit = bit;
  }

  private need(n: number): void {
    if (n < 0 || this.bit + n > this.limit) throw new RangeError("位读取越界");
  }

  b(): number {
    this.need(1);
    const p = this.bit;
    this.bit = p + 1;
    return (this.bytes[p >> 3] >> (7 - (p & 7))) & 1;
  }

  bb(): number {
    return (this.b() << 1) | this.b();
  }

  rc(): number {
    this.need(8);
    const p = this.bit;
    const j = p & 7;
    this.bit = p + 8;
    if (j === 0) return this.bytes[p >> 3];
    const k = 8 - j;
    const lo = this.bytes[p >> 3] & ((1 << k) - 1);
    const hi = (p >> 3) + 1 < this.bytes.length ? this.bytes[(p >> 3) + 1] : 0;
    return ((lo << j) | (hi >> k)) & 0xff;
  }

  rs(): number {
    const lo = this.rc();
    const hi = this.rc();
    return lo | (hi << 8);
  }

  rl(): number {
    return (this.rc() | (this.rc() << 8) | (this.rc() << 16) | (this.rc() << 24)) >>> 0;
  }

  rd(): number {
    for (let i = 0; i < 8; i++) SCRATCH[i] = this.rc();
    return SCRATCH_VIEW.getFloat64(0, true);
  }

  bs(): number {
    const c = this.bb();
    if (c === 0) return this.rs();
    if (c === 1) return this.rc();
    if (c === 2) return 0;
    return 256;
  }

  bl(): number {
    const c = this.bb();
    if (c === 0) return this.rl();
    if (c === 1) return this.rc();
    if (c === 2) return 0;
    return 256;
  }

  bd(): number {
    const c = this.bb();
    if (c === 0) return this.rd();
    if (c === 1) return 1;
    if (c === 2) return 0;
    return NaN;
  }

  bll(): number {
    const n = (this.b() << 2) | (this.b() << 1) | this.b();
    let value = 0;
    for (let i = 0; i < n; i++) {
      value = value * 256 + this.rc();
      if (value > Number.MAX_SAFE_INTEGER) throw new RangeError("BLL 越界");
    }
    return value;
  }

  /** R2010+ 对象类型编码 OT */
  ot(): number {
    const pair = this.bb();
    if (pair === 0) return this.rc();
    if (pair === 1) return 0x1f0 + this.rc();
    return this.rs();
  }

  bt(rev2000: boolean): number {
    if (rev2000) {
      if (this.b() === 1) return 0;
      return this.bd();
    }
    return this.bd();
  }

  be(rev2000: boolean): [number, number, number] {
    if (rev2000 && this.b() === 1) return [0, 0, 1];
    const x = this.bd();
    const y = this.bd();
    let z = this.bd();
    if (x === 0 && y === 0) z = z <= 0 ? -1 : 1;
    return [x, y, z];
  }

  dd(def: number): number {
    const c = this.bb();
    if (c === 0) return def;
    SCRATCH_VIEW.setFloat64(0, def, true);
    if (c === 1) {
      for (let i = 0; i < 4; i++) SCRATCH[i] = this.rc();
      return SCRATCH_VIEW.getFloat64(0, true);
    }
    if (c === 2) {
      SCRATCH[4] = this.rc();
      SCRATCH[5] = this.rc();
      SCRATCH[0] = this.rc();
      SCRATCH[1] = this.rc();
      SCRATCH[2] = this.rc();
      SCRATCH[3] = this.rc();
      return SCRATCH_VIEW.getFloat64(0, true);
    }
    return this.rd();
  }

  mc(): number {
    let result = 0;
    let negative = false;
    for (let i = 0; i < 5; i++) {
      let b = this.rc();
      if ((b & 0x80) === 0) {
        if (b & 0x40) {
          negative = true;
          b &= 0xbf;
        }
        result += b * Math.pow(2, 7 * i);
        if (result > 0x7fffffff) return 0;
        return negative ? -result : result;
      }
      b &= 0x7f;
      result += b * Math.pow(2, 7 * i);
      if (result > 0x7fffffff) return 0;
    }
    return 0;
  }

  umc(): number {
    let result = 0;
    for (let shift = 0; shift <= 63; shift += 7) {
      const b = this.rc();
      if (shift === 63 && b > 1) return 0;
      result += (b & 0x7f) * Math.pow(2, shift);
      if (result > Number.MAX_SAFE_INTEGER) return 0;
      if ((b & 0x80) === 0) return result;
    }
    return 0;
  }

  ms(): number {
    const w1 = this.rs();
    if ((w1 & 0x8000) === 0) return w1;
    const w2 = this.rs();
    if ((w2 & 0x8000) === 0) return (w1 & 0x7fff) | (w2 << 15);
    return 0;
  }

  h(base: number): number {
    const cb = this.rc();
    const code = (cb >> 4) & 0xf;
    const size = cb & 0xf;
    if (code > 14 || size > 8) throw new RangeError("句柄编码非法");
    let value = 0;
    for (let i = 0; i < size; i++) {
      value = value * 256 + this.rc();
      if (value > Number.MAX_SAFE_INTEGER) throw new RangeError("句柄越界");
    }
    switch (code) {
      case 0:
      case 2:
      case 3:
      case 4:
      case 5:
        return value;
      case 6:
        return base + 1;
      case 8:
        return Math.max(0, base - 1);
      case 10:
        return base + value;
      case 12:
        return Math.max(0, base - value);
      case 14:
        return base;
      default:
        return 0;
    }
  }

  tv(codepage: number): string {
    if (this.text !== undefined) {
      if (this.text === null) return "";
      const tr = this.text;
      const chars = tr.bs();
      if (chars < 0 || chars > 2_000_000) throw new RangeError("字符串长度非法");
      const raw = new Uint8Array(chars * 2);
      for (let i = 0; i < raw.length; i++) raw[i] = tr.rc();
      let end = raw.length;
      while (end >= 2 && raw[end - 1] === 0 && raw[end - 2] === 0) end -= 2;
      let out = "";
      let chunk = "";
      for (let i = 0; i < end; i += 2) {
        const cu = raw[i] | (raw[i + 1] << 8);
        if (cu === 0) continue;
        chunk += String.fromCharCode(cu);
        if (chunk.length >= 0x4000) {
          out += chunk;
          chunk = "";
        }
      }
      return out + chunk;
    }
    const len = this.bs();
    if (len < 0 || len > 1_000_000) throw new RangeError("字符串长度非法");
    const raw = new Uint8Array(len);
    for (let i = 0; i < len; i++) raw[i] = this.rc();
    let end = raw.length;
    while (end > 0 && raw[end - 1] === 0) end--;
    return decodeCadString(raw.subarray(0, end), codepage);
  }

  readBytes(n: number): Uint8Array {
    if (n < 0 || n * 8 > Math.max(0, this.limit - this.bit)) throw new RangeError("位读取越界");
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = this.rc();
    return out;
  }

  skipBytes(n: number): void {
    if (n <= 0) return;
    this.need(n * 8);
    this.bit += n * 8;
  }
}

const decoderCache = new Map<string, TextDecoder | null>();

function getDecoder(enc: string): TextDecoder | null {
  if (decoderCache.has(enc)) return decoderCache.get(enc) ?? null;
  let dec: TextDecoder | null = null;
  try {
    dec = new TextDecoder(enc, { fatal: true });
  } catch {
    dec = null;
  }
  decoderCache.set(enc, dec);
  return dec;
}

function decodeCadString(raw: Uint8Array, codepage: number): string {
  if (raw.length === 0) return "";
  let ascii = true;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] >= 0x80) {
      ascii = false;
      break;
    }
  }
  let out = "";
  if (ascii) {
    for (let i = 0; i < raw.length; i += 0x8000) {
      out += String.fromCharCode(...raw.subarray(i, i + 0x8000));
    }
  } else {
    const order =
      codepage === 37
        ? ["shift_jis", "utf-8", "gb18030", "windows-1252"]
        : codepage === 38
          ? ["gb18030", "utf-8", "shift_jis", "windows-1252"]
          : ["utf-8", codepage === 30 ? "windows-1252" : "gb18030", "shift_jis", "windows-1252"];
    let ok = false;
    for (const enc of order) {
      const dec = getDecoder(enc);
      if (!dec) continue;
      try {
        out = dec.decode(raw);
        ok = true;
        break;
      } catch {
        /* 尝试下一种编码 */
      }
    }
    if (!ok) {
      for (let i = 0; i < raw.length; i += 0x8000) {
        out += String.fromCharCode(...raw.subarray(i, i + 0x8000));
      }
    }
  }
  return out.replace(/\\[Uu]\+([0-9A-Fa-f]{4})/g, (_m, hex: string) => {
    const cp = parseInt(hex, 16);
    return cp === 0 ? "" : String.fromCharCode(cp);
  });
}

function u32le(bytes: Uint8Array, o: number): number {
  return (bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16) | (bytes[o + 3] << 24)) >>> 0;
}

function u16le(bytes: Uint8Array, o: number): number {
  return bytes[o] | (bytes[o + 1] << 8);
}

/* ───────────────────────── 文件头 / 类表 / 句柄表 ───────────────────────── */

interface SectionLoc {
  number: number;
  address: number;
  size: number;
}

interface FileInfo {
  magic: string;
  rev: number;
  codepage: number;
  maintenance: number;
  security: number;
  sections: SectionLoc[];
  /** 高于 R2018（AC1032）的未知版本：按 R2018 规则兼容尝试解析 */
  future: boolean;
}

function readFileInfo(bytes: Uint8Array): FileInfo {
  if (bytes.length < 0x15) throw new OpenLoomFileViewerError("CORRUPT", "不是有效的 DWG 文件");
  let magic = "";
  for (let i = 0; i < 6; i++) magic += String.fromCharCode(bytes[i]);
  if (!/^AC10\d\d/.test(magic)) throw new OpenLoomFileViewerError("CORRUPT", "不是有效的 DWG 文件");
  const codepage = u16le(bytes, 0x13);
  const maintenance = bytes.length > 0x0b ? bytes[0x0b] : 0;
  const security = bytes.length >= 0x1c ? u32le(bytes, 0x18) : 0;
  let rev = 0;
  let future = false;
  if (magic === "AC1012") rev = 13;
  else if (magic === "AC1014") rev = 14;
  else if (magic === "AC1015") rev = 2000;
  else if (magic === "AC1018") rev = 2004;
  else if (magic === "AC1021") rev = 2007;
  else if (magic === "AC1024") rev = 2010;
  else if (magic === "AC1027") rev = 2013;
  else if (magic === "AC1032") rev = 2018;
  else {
    const code = Number(magic.slice(2));
    if (code > 1032) {
      rev = 2018;
      future = true;
    }
  }
  const sections: SectionLoc[] = [];
  if (rev > 0 && rev <= 2000) {
    const sectionCount = u32le(bytes, 0x15);
    const count = Math.min(sectionCount, 6);
    for (let i = 0; i < count; i++) {
      const p = 0x19 + i * 9;
      if (p + 9 > bytes.length) break;
      const number = bytes[p];
      const address = u32le(bytes, p + 1);
      const size = u32le(bytes, p + 5);
      if (address + size > bytes.length) continue;
      sections.push({ number, address, size });
    }
  }
  return { magic, rev, codepage, maintenance, security, sections, future };
}

interface StringStreamInfo {
  has: boolean;
  start: number;
  end: number;
}

function bitAt(bytes: Uint8Array, pos: number): number {
  if (pos < 0 || pos >= bytes.length * 8) return 0;
  return (bytes[pos >> 3] >> (7 - (pos & 7))) & 1;
}

function bits16At(bytes: Uint8Array, pos: number): number {
  if (pos < 0 || pos + 16 > bytes.length * 8) throw new RangeError("字符串流长度越界");
  return new Bits(bytes, bytes.length * 8, pos).rs();
}

/** 按 pre-handle 区末尾标志位定位 R2007+ 字符串流（flagPos 为最后一位） */
function stringStreamInfo(bytes: Uint8Array, flagPos: number): StringStreamInfo {
  if (flagPos < 0 || flagPos >= bytes.length * 8) return { has: false, start: -1, end: -1 };
  if (bitAt(bytes, flagPos) === 0) return { has: false, start: -1, end: -1 };
  let length = flagPos - 16;
  if (length < 0) return { has: false, start: -1, end: -1 };
  let lo: number;
  try {
    lo = bits16At(bytes, length);
  } catch {
    return { has: false, start: -1, end: -1 };
  }
  let sizeBits: number;
  if ((lo & 0x8000) !== 0) {
    length -= 16;
    if (length < 0) return { has: false, start: -1, end: -1 };
    let hi: number;
    try {
      hi = bits16At(bytes, length);
    } catch {
      return { has: false, start: -1, end: -1 };
    }
    sizeBits = (lo & 0x7fff) + (hi << 15);
  } else {
    sizeBits = lo;
  }
  const start = length - sizeBits;
  if (start < 0 || start > length) return { has: false, start: -1, end: -1 };
  return { has: true, start, end: length };
}

interface ClassEntry {
  dxfName: string;
  itemClassId: number;
}

function parseClassesLegacy(bytes: Uint8Array, info: FileInfo): ClassEntry[] {
  const sec = info.sections.find((s) => s.number === 1);
  if (!sec) return [];
  const addr = sec.address;
  const end0 = Math.min(bytes.length, sec.address + sec.size);
  if (addr < 0 || addr + 4 > bytes.length) return [];
  let sentinel = false;
  if (addr + 16 <= bytes.length) {
    const marker = "AcDb:Classes";
    let matched = 0;
    for (let i = 0; i < marker.length && addr + i < bytes.length; i++) {
      if (bytes[addr + i] === marker.charCodeAt(i)) matched++;
    }
    if (matched >= 8) sentinel = true;
  }
  const cands: number[] = [];
  if (sentinel) cands.push(addr + 16);
  cands.push(addr);
  if (!sentinel) cands.push(addr + 16);
  for (const rlPos of cands) {
    if (rlPos + 4 > end0) continue;
    const ds = u32le(bytes, rlPos);
    const dataStart = rlPos + 4;
    if (ds <= 0 || dataStart + ds > end0) continue;
    const end = dataStart + ds;
    const r = new Bits(bytes, end * 8, dataStart * 8);
    let out: ClassEntry[] = [];
    try {
      while ((r.bit >> 3) < end - 1 && out.length < 4096) {
        r.bs(); // number
        r.bs(); // proxyflag
        if ((r.bit >> 3) >= end) break;
        r.tv(info.codepage); // appname
        if ((r.bit >> 3) >= end) break;
        r.tv(info.codepage); // cppname
        const dxfname = r.tv(info.codepage).trim().toUpperCase();
        r.b(); // is_zombie
        const itemClassId = r.bs();
        out.push({ dxfName: dxfname, itemClassId });
      }
    } catch {
      out = [];
    }
    if (out.length > 0) return out;
  }
  return [];
}

function parseClassesModern(buf: Uint8Array, info: FileInfo): ClassEntry[] {
  if (buf.length < 24) return [];
  const rev = info.rev;
  let pos = 16; // 16 字节 sentinel
  const size = u32le(buf, pos);
  pos += 4;
  if (rev >= 2018 || (rev >= 2010 && info.maintenance > 3)) pos += 4;
  if (pos + 4 > buf.length) return [];

  const out: ClassEntry[] = [];
  let r: Bits;
  let limitBit: number;
  if (rev >= 2007) {
    const bitSize = u32le(buf, pos);
    const flagPos = pos * 8 + bitSize - 1;
    const ss = stringStreamInfo(buf, flagPos);
    limitBit = ss.has ? ss.start : flagPos;
    r = new Bits(buf, buf.length * 8, (pos + 4) * 8);
    r.text = ss.has ? new Bits(buf, ss.end, ss.start) : null;
    try {
      r.bl();
      r.b();
    } catch {
      return [];
    }
  } else {
    const endBit = Math.min(buf.length * 8, (pos + size) * 8);
    limitBit = endBit;
    r = new Bits(buf, endBit, pos * 8);
    try {
      r.bs(); // 最大类号
      r.rc();
      r.rc();
      r.b();
    } catch {
      return [];
    }
  }
  try {
    while (r.bit < limitBit && out.length < 4096) {
      const classNum = r.bs();
      if (classNum < 500 || classNum > 100000) break;
      r.bs(); // proxyFlags
      r.tv(info.codepage); // appName
      r.tv(info.codepage); // cppName
      const dxfName = r.tv(info.codepage).trim().toUpperCase();
      r.b(); // wasZombie
      const itemClassId = r.bs();
      if (rev >= 2004) {
        r.bl();
        r.bl();
        r.bl();
        r.bl();
        r.bl();
      }
      out[classNum - 500] = { dxfName, itemClassId };
    }
  } catch {
    /* 保留已解析出的类 */
  }
  return out;
}

function parseClasses(bytes: Uint8Array, info: FileInfo, buffers: DwgSectionBuffers | null): ClassEntry[] {
  return buffers ? parseClassesModern(buffers.classes, info) : parseClassesLegacy(bytes, info);
}

interface HandleEntry {
  handle: number;
  offset: number;
}

function parseHandles(
  bytes: Uint8Array,
  start: number,
  end: number,
  offsetLimit: number,
  maxPageSize: number
): HandleEntry[] {
  const out: HandleEntry[] = [];
  let pos = start;
  let guard = 0;
  while (pos + 2 <= end && guard++ < 200_000) {
    const pageSize = (bytes[pos] << 8) | bytes[pos + 1];
    if (pageSize <= 2 || pageSize > maxPageSize) break;
    const pageEnd = Math.min(end, pos + pageSize);
    const r = new Bits(bytes, pageEnd * 8, (pos + 2) * 8);
    let lastOffset = 0;
    let preHandle = 0;
    try {
      do {
        const startBit = r.bit;
        const handleoff = r.umc();
        const offset = r.mc();
        if (r.bit <= startBit) break;
        lastOffset += offset;
        preHandle += handleoff;
        if (lastOffset <= 0 || lastOffset >= offsetLimit) break;
        out.push({ handle: preHandle, offset: lastOffset });
        if (out.length > 2_000_000) return out;
      } while (r.bit < pageEnd * 8);
    } catch {
      break;
    }
    const next = Math.ceil(r.bit / 8) + 2;
    if (next <= pos) break;
    pos = next;
  }
  return out;
}

/* ───────────────────────── 对象 / 实体信息 ───────────────────────── */

interface EntityInfo {
  type: number;
  typeName: string;
  handle: number;
  offset: number;
  entmode: number;
  ownerH: number;
  layerH: number;
  ltypeH: number;
  ltypeFlags: number;
  plotstyleFlags: number;
  colorIdx: number;
  ltypeScale: number;
  lineWeightIdx: number;
  nolinks: boolean;
  numReactors: number;
  prevH: number;
  nextH: number;
  xdicMissing: boolean;
  dbColorFlag: boolean;
  materialFlag: number;
  visualFlags: number;
  trueColor: number | null;
  strStartBit: number;
  strEndBit: number;
  /** 代理图形二进制数据（实体公共数据中的预览图形） */
  graphicsData: Uint8Array | null;
  payloadBit: number;
  dataLimit: number;
  hdlAfterCommon: number;
  endBit: number;
}

interface LayerRaw {
  handle: number;
  name: string;
  color: number;
  visible: boolean;
  lineWeight: number;
  ltypeH: number;
}

interface LtypeRaw {
  handle: number;
  name: string;
  lengths: number[];
}

interface BlockRaw {
  handle: number;
  entityH: number;
  name: string;
  baseX: number;
  baseY: number;
  ents: EntityInfo[];
}

interface VportRaw {
  name: string;
  viewHeight: number;
  centerX: number;
  centerY: number;
  targetX: number;
  targetY: number;
  twist: number;
  dir: [number, number, number];
}

interface MlineStyleElementRaw {
  offset: number;
  /** 具体颜色；null 表示 ByLayer / ByBlock，跟随多线实体样式 */
  color: number | null;
}

interface MlineStyleRaw {
  name: string;
  elements: MlineStyleElementRaw[];
}

interface ScanResult {
  classes: ClassEntry[];
  layers: LayerRaw[];
  ltypes: LtypeRaw[];
  blocks: Map<number, BlockRaw>;
  ents: Map<number, EntityInfo>;
  allEnts: EntityInfo[];
  vports: VportRaw[];
  mlineStyles: Map<number, MlineStyleRaw>;
}

const TYPE_NAMES: Record<number, string> = {
  0x01: "TEXT",
  0x02: "ATTRIB",
  0x03: "ATTDEF",
  0x04: "BLOCK",
  0x05: "ENDBLK",
  0x06: "SEQEND",
  0x07: "INSERT",
  0x08: "MINSERT",
  0x0a: "VERTEX_2D",
  0x0b: "VERTEX_3D",
  0x0c: "VERTEX_MESH",
  0x0d: "VERTEX_PFACE",
  0x0e: "VERTEX_PFACE_FACE",
  0x0f: "POLYLINE_2D",
  0x10: "POLYLINE_3D",
  0x11: "ARC",
  0x12: "CIRCLE",
  0x13: "LINE",
  0x14: "DIMENSION_ORDINATE",
  0x15: "DIMENSION_LINEAR",
  0x16: "DIMENSION_ALIGNED",
  0x17: "DIMENSION_ANG3PT",
  0x18: "DIMENSION_ANG2LN",
  0x19: "DIMENSION_RADIUS",
  0x1a: "DIMENSION_DIAMETER",
  0x1b: "POINT",
  0x1c: "3DFACE",
  0x1d: "POLYLINE_PFACE",
  0x1e: "POLYLINE_MESH",
  0x1f: "SOLID",
  0x20: "TRACE",
  0x21: "SHAPE",
  0x22: "VIEWPORT",
  0x23: "ELLIPSE",
  0x24: "SPLINE",
  0x25: "REGION",
  0x26: "3DSOLID",
  0x27: "BODY",
  0x28: "RAY",
  0x29: "XLINE",
  0x2a: "DICTIONARY",
  0x2b: "OLEFRAME",
  0x2c: "MTEXT",
  0x2d: "LEADER",
  0x2e: "TOLERANCE",
  0x2f: "MLINE",
  0x30: "BLOCK_CONTROL",
  0x31: "BLOCK_HEADER",
  0x32: "LAYER_CONTROL",
  0x33: "LAYER",
  0x34: "STYLE_CONTROL",
  0x35: "STYLE",
  0x38: "LTYPE_CONTROL",
  0x39: "LTYPE",
  0x3c: "VIEW_CONTROL",
  0x3d: "VIEW",
  0x3e: "UCS_CONTROL",
  0x3f: "UCS",
  0x40: "VPORT_CONTROL",
  0x41: "VPORT",
  0x42: "APPID_CONTROL",
  0x43: "APPID",
  0x44: "DIMSTYLE_CONTROL",
  0x45: "DIMSTYLE",
  0x48: "GROUP",
  0x49: "MLINESTYLE",
  0x4a: "OLE2FRAME",
  0x4b: "DUMMY",
  0x4c: "LONG_TRANSACTION",
  0x4d: "LWPOLYLINE",
  0x4e: "HATCH",
  0x4f: "XRECORD",
  0x50: "PLACEHOLDER",
  0x52: "LAYOUT",
  0x1f2: "PROXY_ENTITY",
  0x1f3: "PROXY_OBJECT"
};

function entityTypeName(type: number, classes: ClassEntry[]): string {
  const fixed = TYPE_NAMES[type];
  if (fixed) return fixed;
  if (type >= 500) {
    const c = classes[type - 500];
    if (c && c.dxfName) return c.dxfName;
  }
  return "0x" + type.toString(16).toUpperCase();
}

function isEntityType(type: number, classes: ClassEntry[]): boolean {
  if ((type >= 1 && type <= 0x2f && type !== 0x2a && type !== 0x2b) || type === 0x4a || type === 0x4d || type === 0x4e || type === 0x1f2) {
    return true;
  }
  if (type >= 500) {
    const c = classes[type - 500];
    if (c && c.itemClassId === 0x1f2) return true;
  }
  return false;
}

interface ObjectBase {
  type: number;
  handle: number;
  size: number;
  chainStartBit: number;
  endBit: number;
  r: Bits;
  hdlStartBit: number;
}

function skipEed(r: Bits, objSize: number): void {
  for (let i = 0; i < 4096; i++) {
    const size = r.bs();
    if (size === 0) return;
    r.h(0);
    if (size > objSize || size > 1_000_000) throw new RangeError("EED 长度非法");
    r.skipBytes(size);
  }
  throw new RangeError("EED 条目过多");
}

function readObjectBase(bytes: Uint8Array, offset: number, rev: number, classes: ClassEntry[]): ObjectBase | null {
  if (offset < 0 || offset + 2 > bytes.length) return null;
  const r0 = new Bits(bytes, bytes.length * 8, offset * 8);
  let size: number;
  try {
    size = r0.ms();
  } catch {
    return null;
  }
  if (size <= 0) return null;
  const chainStartBit = r0.bit;
  if (rev >= 2010) {
    try {
      const handleSize = r0.umc();
      const afterMcBit = r0.bit;
      const endBit = afterMcBit + size * 8;
      if (handleSize < 0 || handleSize > size * 8 + 64 || endBit > bytes.length * 8) return null;
      r0.limit = endBit;
      const type = r0.ot();
      const handle = r0.h(0);
      if (handle <= 0) return null;
      skipEed(r0, size);
      const hdlStartBit = endBit - handleSize;
      if (hdlStartBit < r0.bit || hdlStartBit > endBit) return null;
      return { type, handle, size, chainStartBit: afterMcBit, endBit, r: r0, hdlStartBit };
    } catch {
      return null;
    }
  }
  const chainStartByte = chainStartBit >> 3;
  if (chainStartByte + size > bytes.length) return null;
  const endBit = chainStartBit + size * 8;
  const r = new Bits(bytes, endBit, chainStartBit);
  const rev2000 = rev >= 2000;
  try {
    const type = r.bs();
    const entity = isEntityType(type, classes);
    let handle: number;
    let bitsize = 0;
    if (rev2000) {
      bitsize = r.rl();
      handle = r.h(0);
      if (handle <= 0) return null;
      skipEed(r, size);
    } else {
      handle = r.h(0);
      if (handle <= 0) return null;
      skipEed(r, size);
    }
    let hdlStartBit = -1;
    if (rev2000) {
      hdlStartBit = chainStartBit + Math.min(bitsize, size * 8);
      if (hdlStartBit < r.bit) return null;
    } else if (!entity) {
      bitsize = r.rl();
      hdlStartBit = chainStartBit + Math.min(bitsize, size * 8);
      if (hdlStartBit < r.bit) return null;
    }
    return { type, handle, size, chainStartBit, endBit, r, hdlStartBit };
  } catch {
    return null;
  }
}

function readEnColor(r: Bits, ent: EntityInfo): void {
  const size = r.bs();
  if (size === 0) {
    ent.colorIdx = 0; // ByBlock
    return;
  }
  const flags = size & 0xff00;
  if ((flags & 0x4000) !== 0) {
    ent.colorIdx = 0; // ByBlock，颜色句柄在句柄流中
    ent.dbColorFlag = true;
  } else if ((flags & 0x8000) !== 0) {
    const rgb = r.bl();
    ent.colorIdx = 256;
    ent.trueColor = rgb & 0xffffff;
  } else {
    ent.colorIdx = size & 0xfff;
  }
  if ((flags & 0x2000) !== 0) r.bl(); // transparency
}

function readEntityCommonData(
  r: Bits,
  ent: EntityInfo,
  rev: number,
  chainStartBit: number,
  sizeBits: number
): number {
  if (rev < 2000) return readEntityCommonData14(r, ent, chainStartBit, sizeBits);
  if (r.b() === 1) {
    const ps = rev >= 2010 ? r.bll() : r.rl();
    if (ps < 0 || ps > 100_000_000 || ps * 8 > r.limit - r.bit) throw new RangeError("预览数据越界");
    const wantGraphics = ps > 0 && ps <= 8_000_000 && (ent.type === 0x1f2 || ent.type >= 500);
    if (wantGraphics) ent.graphicsData = r.readBytes(ps);
    else r.skipBytes(ps);
  }
  ent.entmode = r.bb();
  const nr = r.bl();
  if (nr < 0 || nr > 100_000) throw new RangeError("num_reactors 非法");
  ent.numReactors = nr;
  if (rev >= 2004) {
    ent.xdicMissing = r.b() === 1;
    if (rev >= 2013) r.b(); // HasDsBinaryData
  } else {
    ent.nolinks = r.b() === 1;
  }
  if (rev >= 2004) {
    readEnColor(r, ent);
  } else {
    let ci = r.bs();
    if (ci > 32767) ci -= 65536;
    ent.colorIdx = ci;
  }
  ent.ltypeScale = r.bd();
  ent.ltypeFlags = r.bb();
  if (rev >= 2007) {
    ent.materialFlag = r.bb();
    r.rc(); // shadow flags
  }
  ent.plotstyleFlags = r.bb();
  if (rev >= 2010) {
    ent.visualFlags = r.b() | (r.b() << 1) | (r.b() << 2);
  }
  r.bs(); // invisible
  ent.lineWeightIdx = r.rc();
  ent.payloadBit = r.bit;
  return -1;
}

function readEntityCommonData14(r: Bits, ent: EntityInfo, chainStartBit: number, sizeBits: number): number {
  if (r.b() === 1) {
    const ps = r.rl();
    if (ps < 0 || ps > 100_000_000 || ps * 8 > r.limit - r.bit) throw new RangeError("预览数据越界");
    const wantGraphics = ps > 0 && ps <= 8_000_000 && (ent.type === 0x1f2 || ent.type >= 500);
    if (wantGraphics) ent.graphicsData = r.readBytes(ps);
    else r.skipBytes(ps);
  }
  const bitsize = r.rl();
  const hdlStart = chainStartBit + Math.min(bitsize, sizeBits);
  if (hdlStart < r.bit) throw new RangeError("bitsize 非法");
  r.limit = Math.max(r.bit, hdlStart);
  ent.entmode = r.bb();
  const nr = r.bl();
  if (nr < 0 || nr > 100_000) throw new RangeError("num_reactors 非法");
  ent.numReactors = nr;
  const bylayerLt = r.b() === 1;
  ent.ltypeFlags = bylayerLt ? 0 : 3;
  ent.nolinks = r.b() === 1;
  let ci = r.bs();
  if (ci > 32767) ci -= 65536;
  ent.colorIdx = ci;
  ent.ltypeScale = r.bd();
  r.bs(); // invisible
  ent.lineWeightIdx = 29;
  ent.plotstyleFlags = 0;
  ent.payloadBit = r.bit;
  return hdlStart;
}

function readEntityCommonHandles(hr: Bits, ent: EntityInfo, rev: number): void {
  const base = ent.handle;
  if (rev < 2000) {
    if (ent.entmode === 0) ent.ownerH = hr.h(base);
    if (ent.numReactors > 4096) throw new RangeError("num_reactors 非法");
    for (let i = 0; i < ent.numReactors; i++) hr.h(base);
    hr.h(base); // xdic
    ent.layerH = hr.h(base);
    if (ent.ltypeFlags === 3) ent.ltypeH = hr.h(base);
    if (!ent.nolinks) {
      ent.prevH = hr.h(base);
      ent.nextH = hr.h(base);
    }
    return;
  }
  if (ent.entmode === 0) ent.ownerH = hr.h(base);
  if (ent.numReactors > 4096) throw new RangeError("num_reactors 非法");
  for (let i = 0; i < ent.numReactors; i++) hr.h(base);
  if (rev >= 2004) {
    if (!ent.xdicMissing) hr.h(base);
  } else {
    hr.h(base);
  }
  if (rev < 2004 && !ent.nolinks) {
    ent.prevH = hr.h(base);
    ent.nextH = hr.h(base);
  }
  if (rev >= 2004 && ent.dbColorFlag) hr.h(base);
  ent.layerH = hr.h(base);
  if (ent.ltypeFlags === 3) ent.ltypeH = hr.h(base);
  if (rev >= 2007 && ent.materialFlag === 3) hr.h(base);
  if (ent.plotstyleFlags === 3) hr.h(base);
  if (rev >= 2010) {
    for (let i = 0; i < 3; i++) {
      if ((ent.visualFlags & (1 << i)) !== 0) hr.h(base);
    }
  }
}

interface TableCommon {
  name: string;
  r: Bits;
  hr: Bits;
}

function readTableCommon(bytes: Uint8Array, base: ObjectBase, hdlStartBit: number, info: FileInfo): TableCommon {
  const r = base.r;
  const rev = info.rev;
  r.limit = Math.max(r.bit, hdlStartBit);
  const numReactors = r.bl();
  if (numReactors < 0 || numReactors > 4096) throw new RangeError("num_reactors 非法");
  let xdicMissing = false;
  if (rev >= 2004) {
    xdicMissing = r.b() === 1;
    if (rev >= 2013) r.b(); // HasDsBinaryData
  }
  const name = r.tv(info.codepage).trim() || "0";
  if (rev >= 2007) {
    r.bs(); // xrefindex + xdep 位
  } else {
    r.b(); // is_xref_ref
    r.bs(); // is_xref_resolved
    r.b(); // is_xref_dep
  }
  const hr = new Bits(bytes, base.endBit, hdlStartBit);
  hr.h(base.handle); // owner
  for (let i = 0; i < numReactors; i++) hr.h(base.handle);
  if (!(rev >= 2004 && xdicMissing)) hr.h(base.handle); // xdic
  hr.h(base.handle); // table control / xref / block header null
  return { name, r, hr };
}

function attachStringStream(bits: Bits, bytes: Uint8Array, hdlStartBit: number, rev: number): [number, number] {
  if (rev < 2007) return [-1, -1];
  const ss = stringStreamInfo(bytes, hdlStartBit - 1);
  if (!ss.has) {
    bits.text = null;
    return [-1, -1];
  }
  bits.text = new Bits(bytes, ss.end, ss.start);
  return [ss.start, ss.end];
}

interface CmColor {
  /** ByLayer 时 -2；ByEntity 时 -1；否则 0xRRGGBB 或 ACI 索引色 */
  rgb: number;
  isByLayer: boolean;
  isByEntity: boolean;
}

function readCmColor(r: Bits, codepage: number): CmColor {
  let colorIndex = r.bs();
  if (colorIndex > 32767) colorIndex -= 65536;
  const rgb = r.bl() >>> 0;
  const id = r.rc();
  if ((id & 1) !== 0) r.tv(codepage);
  if ((id & 2) !== 0) r.tv(codepage);
  if (rgb === 0xc0000000) return { rgb: -2, isByLayer: true, isByEntity: false };
  if ((rgb & 0xff000000) === 0xc8000000) return { rgb: -1, isByLayer: false, isByEntity: true };
  if ((rgb & 0x01000000) !== 0) return { rgb: aciToRgb((rgb & 0xff) || 7), isByLayer: false, isByEntity: false };
  if (rgb !== 0) return { rgb: rgb & 0xffffff, isByLayer: false, isByEntity: false };
  return { rgb: aciToRgb(Math.abs(colorIndex) || 7), isByLayer: false, isByEntity: false };
}

function readCmColorAny(r: Bits, rev: number, codepage: number): CmColor {
  if (rev >= 2004) return readCmColor(r, codepage);
  const colorIndex = r.bs();
  if (colorIndex === 256) return { rgb: -2, isByLayer: true, isByEntity: false };
  if (colorIndex === 0) return { rgb: -1, isByLayer: false, isByEntity: true };
  return { rgb: aciToRgb(Math.abs(colorIndex) & 0xff || 7), isByLayer: false, isByEntity: false };
}

function scanObject(bytes: Uint8Array, heOffset: number, info: FileInfo, env: ScanResult): void {
  const base = readObjectBase(bytes, heOffset, info.rev, env.classes);
  if (!base) return;
  const rev = info.rev;
  if (isEntityType(base.type, env.classes)) {
    const ent: EntityInfo = {
      type: base.type,
      typeName: entityTypeName(base.type, env.classes),
      handle: base.handle,
      offset: heOffset,
      entmode: 0,
      ownerH: 0,
      layerH: 0,
      ltypeH: 0,
      ltypeFlags: 0,
      plotstyleFlags: 0,
      colorIdx: 256,
      ltypeScale: 1,
      lineWeightIdx: 29,
      nolinks: false,
      numReactors: 0,
      prevH: 0,
      nextH: 0,
      payloadBit: 0,
      dataLimit: 0,
      hdlAfterCommon: 0,
      endBit: base.endBit,
      xdicMissing: false,
      dbColorFlag: false,
      materialFlag: 0,
      visualFlags: 0,
      trueColor: null,
      strStartBit: -1,
      strEndBit: -1,
      graphicsData: null
    };
    const r = base.r;
    let hdlStart: number;
    if (rev >= 2000) {
      hdlStart = base.hdlStartBit;
      ent.dataLimit = hdlStart;
      ent.hdlAfterCommon = hdlStart;
      const ss = attachStringStream(r, bytes, hdlStart, rev);
      ent.strStartBit = ss[0];
      ent.strEndBit = ss[1];
      r.limit = Math.max(r.bit, hdlStart);
      readEntityCommonData(r, ent, rev, base.chainStartBit, base.size * 8);
    } else {
      hdlStart = readEntityCommonData14(r, ent, base.chainStartBit, base.size * 8);
      ent.dataLimit = hdlStart;
    }
    const hr = new Bits(bytes, base.endBit, hdlStart);
    readEntityCommonHandles(hr, ent, rev);
    ent.hdlAfterCommon = hr.bit;
    env.ents.set(ent.handle, ent);
    env.allEnts.push(ent);
    return;
  }
  const hdlStart = base.hdlStartBit;
  if (rev >= 2007) {
    const ss = stringStreamInfo(bytes, hdlStart - 1);
    base.r.text = ss.has ? new Bits(bytes, ss.end, ss.start) : null;
  }
  if (base.type === 0x33) {
    const tc = readTableCommon(bytes, base, hdlStart, info);
    const r = tc.r;
    let frozen = false;
    let off = false;
    let lineWeightIdx = 0;
    if (rev >= 2000) {
      const flag0 = r.bs();
      frozen = (flag0 & 1) !== 0;
      off = (flag0 & 2) !== 0;
      lineWeightIdx = (flag0 & 0x3e0) >> 5;
    } else {
      frozen = r.b() === 1;
      off = r.b() === 1;
      r.b(); // frozen_in_new
      r.b(); // locked
    }
    let colorRaw: number;
    let color: number;
    if (rev >= 2004) {
      const cmc = readCmColor(r, info.codepage);
      if (cmc.isByLayer) color = aciToRgb(7);
      else if (cmc.isByEntity) color = aciToRgb(7);
      else color = cmc.rgb > 0xffffff ? aciToRgb(cmc.rgb) : cmc.rgb;
      colorRaw = cmc.isByLayer || cmc.isByEntity ? 7 : cmc.rgb;
    } else {
      colorRaw = r.bs();
      if (colorRaw > 32767) colorRaw -= 65536;
      if (rev < 2000 && colorRaw < 0) off = true;
      color = aciToRgb(Math.abs(colorRaw) || 7);
    }
    const visible = !frozen && !off && (rev >= 2004 || colorRaw >= 0);
    const lineWeight = lineWeightIdx >= 0 && lineWeightIdx < LINEWEIGHTS.length ? LINEWEIGHTS[lineWeightIdx] : 0;
    let ltypeH = 0;
    if (rev >= 2000) {
      tc.hr.h(base.handle); // plotstyle
      if (rev >= 2007) tc.hr.h(base.handle); // material
      ltypeH = tc.hr.h(base.handle);
      if (rev >= 2013) tc.hr.h(base.handle); // 额外未知句柄
    } else {
      ltypeH = tc.hr.h(base.handle);
    }
    env.layers.push({ handle: base.handle, name: tc.name, color, visible, lineWeight, ltypeH });
    return;
  }
  if (base.type === 0x39) {
    const tc = readTableCommon(bytes, base, hdlStart, info);
    const r = tc.r;
    r.tv(info.codepage); // description
    r.bd(); // pattern_len
    r.rc(); // alignment
    const numDashes = r.rc();
    const lengths: number[] = [];
    for (let i = 0; i < numDashes; i++) {
      const length = r.bd();
      r.bs(); // complex_shapecode
      r.rd(); // x_offset
      r.rd(); // y_offset
      r.bd(); // scale
      r.bd(); // rotation
      r.bs(); // shape_flag
      if (i < 256) lengths.push(length);
    }
    env.ltypes.push({ handle: base.handle, name: tc.name.toUpperCase(), lengths });
    return;
  }
  if (base.type === 0x41) {
    if (rev < 2000) return;
    const tc = readTableCommon(bytes, base, hdlStart, info);
    const r = tc.r;
    const viewHeight = r.bd();
    r.bd(); // aspect ratio（R13 起存的是宽高比×视图高度）
    const centerX = r.rd();
    const centerY = r.rd();
    const targetX = r.bd();
    const targetY = r.bd();
    r.bd(); // target z
    const dx = r.bd();
    const dy = r.bd();
    const dz = r.bd();
    const twist = r.bd();
    r.bd(); // lens length
    r.bd(); // front clipping plane
    r.bd(); // back clipping plane
    r.b(); // perspective
    r.b(); // front clip on
    r.b(); // back clip on
    r.b(); // front clip at eye
    r.rc(); // render mode
    if (rev >= 2007) {
      r.b(); // use default lights
      r.rc(); // default lighting type
      r.bd(); // brightness
      r.bd(); // contrast
      readCmColor(r, info.codepage); // ambient color
    }
    r.rd(); // lower left x
    r.rd(); // lower left y
    r.rd(); // upper right x
    r.rd(); // upper right y
    r.b(); // ucsfollow
    r.bs(); // circle zoom percent
    r.b(); // fast zoom
    r.b(); // ucsicon bit 0
    r.b(); // ucsicon bit 1
    r.b(); // grid on
    r.rd(); // grid spacing x
    r.rd(); // grid spacing y
    r.b(); // snap on
    r.b(); // snap style
    r.bs(); // snap isopair
    r.bd(); // snap rotation
    r.rd(); // snap base x
    r.rd(); // snap base y
    r.rd(); // snap spacing x
    r.rd(); // snap spacing y
    r.b(); // unknown
    r.b(); // ucs per viewport
    r.bd(); // ucs origin x
    r.bd(); // ucs origin y
    r.bd(); // ucs origin z
    r.bd(); // ucs x axis x
    r.bd(); // ucs x axis y
    r.bd(); // ucs x axis z
    r.bd(); // ucs y axis x
    r.bd(); // ucs y axis y
    r.bd(); // ucs y axis z
    r.bd(); // ucs elevation
    r.bs(); // orthographic type
    if (rev >= 2007) {
      r.bs(); // grid flags
      r.bs(); // grid major
    }
    env.vports.push({ name: tc.name, viewHeight, centerX, centerY, targetX, targetY, twist, dir: [dx, dy, dz] });
    return;
  }
  if (base.type === 0x49) {
    const r = base.r;
    r.limit = Math.max(r.bit, hdlStart);
    try {
      r.bl(); // num_reactors
      if (rev >= 2004) {
        r.b(); // xdic missing
        if (rev >= 2013) r.b(); // has binary data
      }
      const name = r.tv(info.codepage).trim();
      r.tv(info.codepage); // description
      r.bs(); // flags
      readCmColorAny(r, rev, info.codepage); // fill color
      r.bd(); // start angle
      r.bd(); // end angle
      const nlines = Math.max(0, Math.min(64, r.rc()));
      const elements: MlineStyleElementRaw[] = [];
      for (let i = 0; i < nlines; i++) {
        const offset = r.bd();
        const cmc = readCmColorAny(r, rev, info.codepage);
        if (rev < 2018) r.bs(); // linetype index；R2018+ 为句柄流中的线型句柄
        if (!Number.isFinite(offset)) continue;
        elements.push({ offset, color: cmc.isByLayer || cmc.isByEntity ? null : cmc.rgb });
      }
      if (elements.length > 0) env.mlineStyles.set(base.handle, { name, elements });
    } catch {
      /* 损坏的 MLINESTYLE 不影响其余对象解析 */
    }
    return;
  }
  if (base.type === 0x31) {
    const tc = readTableCommon(bytes, base, hdlStart, info);
    const r = tc.r;
    r.b(); // anonymous
    r.b(); // hasattrs
    const blkisxref = r.b() === 1;
    const xrefoverlaid = r.b() === 1;
    if (rev >= 2000) r.b(); // xref_loaded
    if (rev >= 2004 && !blkisxref && !xrefoverlaid) r.bl(); // owned object count
    const baseX = r.bd();
    const baseY = r.bd();
    r.bd(); // base_pt.z
    r.tv(info.codepage); // xref_pname
    if (rev >= 2000) {
      let guard = 0;
      while (r.rc() !== 0) {
        if (++guard > 1_000_000) throw new RangeError("num_inserts 非法");
      }
      r.tv(info.codepage); // description
      const previewSize = r.bl();
      if (previewSize < 0 || previewSize > 100_000_000) throw new RangeError("预览大小非法");
      if (previewSize * 8 <= r.limit - r.bit) r.skipBytes(previewSize);
    }
    if (rev >= 2007) {
      r.bs(); // units
      r.b(); // explodable
      r.rc(); // scalable
    }
    const entityH = tc.hr.h(base.handle);
    env.blocks.set(base.handle, {
      handle: base.handle,
      entityH,
      name: tc.name,
      baseX: Number.isFinite(baseX) ? baseX : 0,
      baseY: Number.isFinite(baseY) ? baseY : 0,
      ents: []
    });
  }
}

/* ───────────────────────── 绘图构建器 ───────────────────────── */

interface Style {
  layer: number;
  color: number;
  lw: number;
  dash: number[] | null;
}

interface EntityCtx {
  m: Matrix;
  layerOverride?: number;
  colorOverride?: number;
  depth: number;
  cycle: Set<number>;
}

class DwgBuilder {
  layers: CadLayerInfo[] = [];
  private layerLtype: string[] = [];
  private layerIndex = new Map<string, number>();
  private layersByHandle = new Map<number, number>();
  private ltypes = new Map<string, number[]>();
  private ltypesByHandle = new Map<number, { name: string; lengths: number[] }>();
  private blockByHandle = new Map<number, BlockRaw>();
  private entsByHandle: Map<number, EntityInfo>;
  private allEnts: EntityInfo[];
  private vertexIndexByType = new Map<number, Map<number, EntityInfo[]>>();
  shapes: CadShape[] = [];
  texts: CadText[] = [];
  bounds = emptyBounds();
  entityCount = 0;
  truncated = false;
  dropped = new Map<string, number>();
  /** 无代理图形缓存的第三方自定义实体（按子类名统计） */
  unavailableProxy = new Map<string, number>();
  private pendingInfinite: { style: Style; x: number; y: number; dx: number; dy: number; ray: boolean }[] = [];
  private pendingPoints: { style: Style; x: number; y: number }[] = [];

  constructor(
    private ctx: ParseContext,
    private bytes: Uint8Array,
    private rev: number,
    private codepage: number,
    private raw: ScanResult
  ) {
    this.entsByHandle = raw.ents;
    this.allEnts = raw.allEnts;
  }

  finalizeTables(): void {
    for (const lt of this.raw.ltypes) {
      this.ltypesByHandle.set(lt.handle, { name: lt.name, lengths: lt.lengths });
      if (lt.lengths.length > 0 && lt.name) this.ltypes.set(lt.name, lt.lengths);
    }
    for (const lr of this.raw.layers) {
      const ltName = this.ltypesByHandle.get(lr.ltypeH)?.name ?? "";
      const key = lr.name.toUpperCase();
      let idx = this.layerIndex.get(key);
      if (idx === undefined) {
        if (this.layers.length >= MAX_LAYERS) {
          this.layersByHandle.set(lr.handle, 0);
          continue;
        }
        idx = this.layers.length;
        this.layers.push({ name: lr.name, color: lr.color, visible: lr.visible, lineWeight: lr.lineWeight });
        this.layerLtype.push(ltName);
        this.layerIndex.set(key, idx);
      } else {
        this.layers[idx] = { name: lr.name, color: lr.color, visible: lr.visible, lineWeight: lr.lineWeight };
        this.layerLtype[idx] = ltName;
      }
      this.layersByHandle.set(lr.handle, idx);
    }
    if (this.layers.length === 0) this.layerIdx("0");
    for (const blk of this.raw.blocks.values()) {
      this.blockByHandle.set(blk.handle, blk);
      if (blk.entityH > 0) this.blockByHandle.set(blk.entityH, blk);
    }
  }

  findBlock(handle: number): BlockRaw | undefined {
    return this.blockByHandle.get(handle);
  }

  layerIdx(name: string): number {
    const key = name.toUpperCase();
    const existing = this.layerIndex.get(key);
    if (existing !== undefined) return existing;
    if (this.layers.length >= MAX_LAYERS) return 0;
    const idx = this.layers.length;
    this.layers.push({ name, color: 0xffffff, visible: true, lineWeight: 0 });
    this.layerLtype.push("");
    this.layerIndex.set(key, idx);
    return idx;
  }

  private dashPattern(name: string, entityScale: number): number[] | null {
    if (!name || name === "CONTINUOUS" || name === "BYLAYER" || name === "BYBLOCK") return null;
    const lscale = entityScale > 0 ? entityScale : 1;
    let raw = this.ltypes.get(name);
    if (!raw) {
      const u = name.toUpperCase();
      if (u.includes("DASH")) raw = [6, -3];
      else if (u.includes("DOT")) raw = [0.5, -2];
      else if (u.includes("CENTER")) raw = [12, -3, 2, -3];
      else if (u.includes("HIDDEN")) raw = [3, -2];
      else if (u.includes("PHANTOM")) raw = [12, -3, 2, -3, 2, -3];
      else return null;
    }
    if (raw.length < 2) return null;
    const out: number[] = [];
    for (const v of raw) {
      const s = Math.abs(v) * lscale;
      out.push(s > 1e-6 ? s : 0.3 * lscale);
    }
    if (out.length % 2 === 1) out.push(out[out.length - 1]);
    return out;
  }

  private resolveStyle(ent: EntityInfo, ec: EntityCtx): Style | null {
    let layer = this.layersByHandle.get(ent.layerH);
    if (layer === undefined) layer = this.layerIdx("0");
    if (layer >= this.layers.length) layer = 0;
    const layerName = this.layers[layer]?.name ?? "0";
    if (layerName === "0" && ec.layerOverride !== undefined) layer = ec.layerOverride;
    const li = this.layers[layer];
    if (!li || !li.visible) return null;
    const ci = ent.colorIdx;
    if (ci < 0) return null;
    let color: number;
    if (ent.trueColor !== null) color = ent.trueColor;
    else if (ci === 0) color = ec.colorOverride ?? li.color;
    else if (ci === 256) color = li.color;
    else color = aciToRgb(ci & 0xff);
    let lw = ent.lineWeightIdx >= 0 && ent.lineWeightIdx < LINEWEIGHTS.length ? LINEWEIGHTS[ent.lineWeightIdx] : 0;
    if (lw <= 0) lw = li.lineWeight > 0 ? li.lineWeight : 0;
    let ltName = "";
    if (ent.ltypeFlags === 0) ltName = this.layerLtype[layer] ?? "";
    else if (ent.ltypeFlags === 3) ltName = this.ltypesByHandle.get(ent.ltypeH)?.name ?? "";
    const lscale = ent.ltypeScale > 0 ? ent.ltypeScale : 1;
    const dash = this.dashPattern(ltName, lscale);
    return { layer, color, lw, dash };
  }

  drop(type: string): void {
    this.dropped.set(type, (this.dropped.get(type) ?? 0) + 1);
  }

  addShape(style: Style, cmds: PathCmd[], opts: { fill?: boolean; pattern?: boolean } = {}): void {
    if (cmds.length === 0) return;
    if (this.shapes.length >= MAX_SHAPES) {
      this.truncated = true;
      return;
    }
    const bbox = cmdsBBox(cmds);
    if (!bbox.every(Number.isFinite)) return;
    if (bbox[0] === bbox[2] && bbox[1] === bbox[3]) return;
    const shape: CadShape = {
      layer: style.layer,
      color: style.color,
      fill: !!opts.fill,
      cmds,
      bbox
    };
    if (opts.pattern) shape.pattern = true;
    if (style.lw > 0) shape.lineWeight = style.lw;
    if (style.dash) shape.dash = style.dash;
    this.shapes.push(shape);
    this.bounds = unionBounds(this.bounds, bbox);
  }

  addText(style: Style, t: Omit<CadText, "layer" | "color">): void {
    if (this.texts.length >= MAX_TEXTS) {
      this.truncated = true;
      return;
    }
    const item: CadText = { layer: style.layer, color: style.color, ...t };
    this.texts.push(item);
    this.bounds = unionBounds(this.bounds, item.bbox);
  }

  emitText(
    style: Style,
    m: Matrix,
    x: number,
    y: number,
    height: number,
    rotation: number,
    text: string,
    align: CadText["align"],
    valign: CadText["valign"],
    widthFactor: number,
    boxWidth: number
  ): void {
    if (!(height > 0) || !text) return;
    const p = applyPoint(m, x, y);
    const det = Math.abs(m.a * m.d - m.b * m.c);
    const s = Math.sqrt(det);
    if (!(s > 1e-9)) return;
    const dirx = Math.cos(rotation);
    const diry = Math.sin(rotation);
    const tx = m.a * dirx + m.c * diry;
    const ty = m.b * dirx + m.d * diry;
    const rot = Math.atan2(ty, tx);
    const h = height * s;
    const bbox = textBBox(p.x, p.y, h, text, align, valign, rot, widthFactor);
    const item: Omit<CadText, "layer" | "color"> = {
      x: p.x,
      y: p.y,
      height: h,
      rotation: rot,
      text,
      align,
      bbox
    };
    if (valign) item.valign = valign;
    if (widthFactor && Math.abs(widthFactor - 1) > 1e-6) item.widthFactor = widthFactor;
    if (boxWidth > 0) item.boxWidth = boxWidth * s;
    this.addText(style, item);
  }

  private payload(ent: EntityInfo): Bits {
    const r = new Bits(this.bytes, Math.max(ent.dataLimit, ent.payloadBit), ent.payloadBit);
    if (this.rev >= 2007) {
      r.text = ent.strStartBit >= 0 && ent.strEndBit >= ent.strStartBit ? new Bits(this.bytes, ent.strEndBit, ent.strStartBit) : null;
    }
    return r;
  }

  private entHandles(ent: EntityInfo): Bits {
    return new Bits(this.bytes, ent.endBit, ent.hdlAfterCommon);
  }

  private vertexGroup(owner: number, type = 0x0a): EntityInfo[] {
    let index = this.vertexIndexByType.get(type);
    if (!index) {
      index = new Map<number, EntityInfo[]>();
      for (const e of this.allEnts) {
        if (e.type !== type || e.entmode !== 0) continue;
        const list = index.get(e.ownerH);
        if (list) list.push(e);
        else index.set(e.ownerH, [e]);
      }
      for (const list of index.values()) list.sort((a, b) => a.offset - b.offset);
      this.vertexIndexByType.set(type, index);
    }
    return index.get(owner) ?? [];
  }

  /* ───────────────────────── 实体绘制 ───────────────────────── */

  drawEntity(ent: EntityInfo, ec: EntityCtx): void {
    switch (ent.type) {
      case 0x13:
        this.drawLine(ent, ec);
        return;
      case 0x12:
        this.drawCircle(ent, ec);
        return;
      case 0x11:
        this.drawArc(ent, ec);
        return;
      case 0x23:
        this.drawEllipse(ent, ec);
        return;
      case 0x4d:
        this.drawLwPolyline(ent, ec);
        return;
      case 0x0f:
        this.drawPolyline2d(ent, ec);
        return;
      case 0x10:
        this.drawPolyline3d(ent, ec);
        return;
      case 0x1e:
        this.drawPolylineMesh(ent, ec);
        return;
      case 0x1d:
        this.drawPolylinePface(ent, ec);
        return;
      case 0x24:
        this.drawSpline(ent, ec);
        return;
      case 0x01:
        this.drawText(ent, ec);
        return;
      case 0x2c:
        this.drawMText(ent, ec);
        return;
      case 0x07:
      case 0x08:
        this.drawInsert(ent, ec);
        return;
      case 0x1f:
      case 0x20:
        this.drawQuad(ent, ec);
        return;
      case 0x1c:
        this.draw3dFace(ent, ec);
        return;
      case 0x4e:
        this.drawHatch(ent, ec);
        return;
      case 0x14:
      case 0x15:
      case 0x16:
      case 0x17:
      case 0x18:
      case 0x19:
      case 0x1a:
        this.drawDimension(ent, ec);
        return;
      case 0x2d:
        this.drawLeader(ent, ec);
        return;
      case 0x2f:
        this.drawMline(ent, ec);
        return;
      case 0x1b:
        this.drawPoint(ent, ec);
        return;
      case 0x28:
        this.drawInfinite(ent, ec, true);
        return;
      case 0x29:
        this.drawInfinite(ent, ec, false);
        return;
      case 0x2e:
        this.drawTolerance(ent, ec);
        return;
      case 0x02:
      case 0x03:
      case 0x06:
      case 0x04:
      case 0x05:
      case 0x0a:
      case 0x0b:
      case 0x0c:
      case 0x0d:
      case 0x0e:
        return;
      case 0x1f2: {
        this.handleCustomEntity(ent, ec);
        return;
      }
      default: {
        if (ent.typeName.toUpperCase() === "WIPEOUT") {
          this.skipWipeout(ent);
          return;
        }
        if (ent.type >= 500) {
          this.handleCustomEntity(ent, ec);
          return;
        }
        this.drop(ent.typeName);
        return;
      }
    }
  }

  private handleCustomEntity(ent: EntityInfo, ec: EntityCtx): void {
    const outcome = this.drawProxyEntity(ent, ec);
    if (outcome === "drawn") {
      this.entityCount++;
      return;
    }
    if (outcome === "hidden") return;
    const kind = ent.typeName.toUpperCase();
    if (kind === "MESH" && this.drawMeshEntity(ent, ec)) return;
    if (kind === "HELIX" && this.drawHelixEntity(ent, ec)) return;
    if ((kind === "MULTILEADER" || kind === "MLEADER") && this.drawMultiLeaderEntity(ent, ec)) return;
    if ((kind === "ACAD_TABLE" || kind === "TABLE") && this.drawAcadTableEntity(ent, ec)) return;
    let name = ent.typeName;
    try {
      const r = this.payload(ent);
      r.bl(); // class_id
      const sub = this.rev >= 2004 ? r.tv(this.codepage).trim() : "";
      if (sub) name = sub;
    } catch {
      /* 读取子类名失败时退回类型名 */
    }
    this.unavailableProxy.set(name, (this.unavailableProxy.get(name) ?? 0) + 1);
  }

  private drawLine(ent: EntityInfo, ec: EntityCtx): void {
    const style = this.resolveStyle(ent, ec);
    if (!style) return;
    const r = this.payload(ent);
    let sx: number;
    let sy: number;
    let ex: number;
    let ey: number;
    if (this.rev >= 2000) {
      const zZero = r.b() === 1;
      sx = r.rd();
      ex = r.dd(sx);
      sy = r.rd();
      ey = r.dd(sy);
      if (!zZero) {
        const sz = r.rd();
        r.dd(sz);
      }
      r.bt(true);
      r.be(true);
    } else {
      sx = r.bd();
      sy = r.bd();
      r.bd();
      ex = r.bd();
      ey = r.bd();
      r.bd();
      r.bt(false);
      r.be(false);
    }
    const p1 = applyPoint(ec.m, sx, sy);
    const p2 = applyPoint(ec.m, ex, ey);
    this.addShape(style, [
      { c: "M", x: p1.x, y: p1.y },
      { c: "L", x: p2.x, y: p2.y }
    ]);
    this.entityCount++;
  }

  private drawCircle(ent: EntityInfo, ec: EntityCtx): void {
    const style = this.resolveStyle(ent, ec);
    if (!style) return;
    const r = this.payload(ent);
    const cx = r.bd();
    const cy = r.bd();
    r.bd();
    const radius = r.bd();
    r.bt(this.rev >= 2000);
    const ext = r.be(this.rev >= 2000);
    if (!(radius > 0)) return;
    const m = multiply(ec.m, ocsMatrix(ext[0], ext[1], ext[2]));
    this.addShape(style, transformPath(circleCmds(cx, cy, radius), m));
    this.entityCount++;
  }

  private drawArc(ent: EntityInfo, ec: EntityCtx): void {
    const style = this.resolveStyle(ent, ec);
    if (!style) return;
    const r = this.payload(ent);
    const cx = r.bd();
    const cy = r.bd();
    r.bd();
    const radius = r.bd();
    r.bt(this.rev >= 2000);
    const ext = r.be(this.rev >= 2000);
    const start = r.bd();
    const end = r.bd();
    if (!(radius > 0)) return;
    const m = multiply(ec.m, ocsMatrix(ext[0], ext[1], ext[2]));
    this.addShape(style, transformPath(ellipseArcCmds(cx, cy, radius, 0, 0, radius, start, end), m));
    this.entityCount++;
  }

  private drawEllipse(ent: EntityInfo, ec: EntityCtx): void {
    const style = this.resolveStyle(ent, ec);
    if (!style) return;
    const r = this.payload(ent);
    const cx = r.bd();
    const cy = r.bd();
    r.bd();
    const mx = r.bd();
    const my = r.bd();
    const mz = r.bd();
    const ex = r.bd();
    const ey = r.bd();
    const ez = r.bd();
    let ratio = r.bd();
    if (!(ratio > 0) || !Number.isFinite(ratio)) ratio = 1;
    let t0 = r.bd();
    let t1 = r.bd();
    if (!Number.isFinite(t0)) t0 = 0;
    if (!Number.isFinite(t1)) t1 = Math.PI * 2;
    if (!(Math.hypot(mx, my, mz) > 0)) return;
    // ELLIPSE 的 center/major/extrusion 均为 WCS；minor = cross(normal, major) * ratio
    const nlen = Math.hypot(ex, ey, ez);
    let nx = 0;
    let ny = 0;
    let nz = 1;
    if (nlen > 1e-12) {
      nx = ex / nlen;
      ny = ey / nlen;
      nz = ez / nlen;
    }
    const minorX = (ny * mz - nz * my) * ratio;
    const minorY = (nz * mx - nx * mz) * ratio;
    if (Math.abs(t1 - t0) < 1e-9) t1 = t0 + Math.PI * 2;
    const cmds = ellipseArcCmds(cx, cy, mx, my, minorX, minorY, t0, t1);
    if (Math.abs(Math.abs(t1 - t0) - Math.PI * 2) < 1e-3) cmds.push({ c: "Z" });
    this.addShape(style, transformPath(cmds, ec.m));
    this.entityCount++;
  }

  private drawLwPolyline(ent: EntityInfo, ec: EntityCtx): void {
    const style = this.resolveStyle(ent, ec);
    if (!style) return;
    const r = this.payload(ent);
    const rev2000 = this.rev >= 2000;
    const flag = r.bs();
    if (flag & 4) r.bd(); // const_width
    if (flag & 8) r.bd(); // elevation
    if (flag & 2) r.bd(); // thickness
    let ext: [number, number, number] = [0, 0, 1];
    if (flag & 1) ext = [r.bd(), r.bd(), r.bd()];
    const numPoints = r.bl();
    if (numPoints < 0 || numPoints > MAX_POINTS) throw new RangeError("LWPOLYLINE 顶点过多");
    let numBulges = 0;
    let numIds = 0;
    let numWidths = 0;
    if (flag & 16) {
      numBulges = r.bl();
      if (numBulges < 0 || numBulges > MAX_POINTS) throw new RangeError("LWPOLYLINE 凸度数量非法");
    }
    if (flag & 0x400) {
      numIds = r.bl();
      if (numIds < 0 || numIds > MAX_POINTS) throw new RangeError("LWPOLYLINE 顶点 ID 数量非法");
    }
    if (flag & 32) {
      numWidths = r.bl();
      if (numWidths < 0 || numWidths > MAX_POINTS) throw new RangeError("LWPOLYLINE 宽度数量非法");
    }
    const xs: number[] = [];
    const ys: number[] = [];
    let prevX = 0;
    let prevY = 0;
    for (let i = 0; i < numPoints; i++) {
      let x: number;
      let y: number;
      if (rev2000) {
        if (i === 0) {
          x = r.rd();
          y = r.rd();
        } else {
          x = r.dd(prevX);
          y = r.dd(prevY);
        }
      } else {
        x = r.rd();
        y = r.rd();
      }
      xs.push(x);
      ys.push(y);
      prevX = x;
      prevY = y;
    }
    const bulges: number[] = [];
    for (let i = 0; i < numBulges; i++) {
      const b = r.bd();
      if (i < numPoints) bulges.push(b);
    }
    for (let i = 0; i < numIds; i++) r.bl();
    for (let i = 0; i < numWidths; i++) {
      r.bd();
      r.bd();
    }
    if (numPoints < 2) return;
    const verts: PolyVertex[] = [];
    for (let i = 0; i < numPoints; i++) {
      verts.push({ x: xs[i] ?? 0, y: ys[i] ?? 0, bulge: bulges[i] ?? 0 });
    }
    const closed = (flag & 512) !== 0;
    const m = multiply(ec.m, ocsMatrix(ext[0], ext[1], ext[2]));
    this.addShape(style, transformPath(polylineCmds(verts, closed), m));
    this.entityCount++;
  }

  private readVertex2d(v: EntityInfo): PolyVertex | null {
    const r = this.payload(v);
    const flag = r.rc();
    const x = r.bd();
    const y = r.bd();
    r.bd(); // point.z
    const sw = r.bd();
    if (!(sw < 0)) r.bd(); // end_width
    const bulge = r.bd();
    if (this.rev >= 2010) r.bl(); // vertex_id
    r.bd(); // tangent_dir
    if ((flag & 128) !== 0) return null;
    return {
      x: Number.isFinite(x) ? x : 0,
      y: Number.isFinite(y) ? y : 0,
      bulge: Number.isFinite(bulge) ? bulge : 0
    };
  }

  private drawPolyline2d(ent: EntityInfo, ec: EntityCtx): void {
    const style = this.resolveStyle(ent, ec);
    if (!style) return;
    const r = this.payload(ent);
    const rev2000 = this.rev >= 2000;
    const flag = r.bs();
    r.bs(); // curve_type
    r.bd(); // start_width
    r.bd(); // end_width
    r.bt(rev2000); // thickness
    r.bd(); // elevation
    const ext = r.be(rev2000);
    if (this.rev >= 2004) r.bl(); // owned object count（顶点 + seqend）
    if ((flag & 16) !== 0 || (flag & 64) !== 0) {
      this.drop("POLYLINE(网格)");
      return;
    }
    const closed = (flag & 1) !== 0;
    let verts: PolyVertex[] = [];
    if (this.rev >= 2004) {
      for (const v of this.vertexGroup(ent.handle)) {
        if (verts.length >= MAX_POINTS) break;
        const pv = this.readVertex2d(v);
        if (pv) verts.push(pv);
      }
    } else {
      const hr = this.entHandles(ent);
      const firstV = hr.h(ent.handle);
      hr.h(ent.handle); // last_vertex
      const seqend = hr.h(ent.handle);
      let ok = false;
      if (firstV > 0) {
        let cur = firstV;
        const visited = new Set<number>();
        while (cur !== 0 && verts.length < MAX_POINTS) {
          if (cur === seqend) {
            ok = true;
            break;
          }
          if (visited.has(cur)) break;
          visited.add(cur);
          const v = this.entsByHandle.get(cur);
          if (!v || v.type !== 0x0a) break;
          const pv = this.readVertex2d(v);
          if (pv) verts.push(pv);
          const nxt = v.nextH;
          if (nxt === 0) break;
          cur = nxt;
        }
      }
      if (!ok || verts.length < 2) {
        verts = [];
        for (const v of this.vertexGroup(ent.handle)) {
          if (verts.length >= MAX_POINTS) break;
          const pv = this.readVertex2d(v);
          if (pv) verts.push(pv);
        }
      }
    }
    if (verts.length < 2) return;
    const m = multiply(ec.m, ocsMatrix(ext[0], ext[1], ext[2]));
    this.addShape(style, transformPath(polylineCmds(verts, closed), m));
    this.entityCount++;
  }

  private readVertex3d(v: EntityInfo): Point2 | null {
    const r = this.payload(v);
    r.rc(); // flag
    const x = r.bd();
    const y = r.bd();
    r.bd(); // z
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x, y };
  }

  private drawPolyline3d(ent: EntityInfo, ec: EntityCtx): void {
    const style = this.resolveStyle(ent, ec);
    if (!style) return;
    const r = this.payload(ent);
    r.rc(); // spline_flags
    const closedFlags = r.rc();
    const closed = (closedFlags & 1) !== 0;
    let verts: Point2[] = [];
    if (this.rev >= 2004) {
      r.bl(); // owned object count（顶点 + seqend）
      for (const v of this.vertexGroup(ent.handle, 0x0b)) {
        if (verts.length >= MAX_POINTS) break;
        const pv = this.readVertex3d(v);
        if (pv) verts.push(pv);
      }
    } else {
      const hr = this.entHandles(ent);
      const firstV = hr.h(ent.handle);
      hr.h(ent.handle); // last_vertex
      const seqend = hr.h(ent.handle);
      let ok = false;
      if (firstV > 0) {
        let cur = firstV;
        const visited = new Set<number>();
        while (cur !== 0 && verts.length < MAX_POINTS) {
          if (cur === seqend) {
            ok = true;
            break;
          }
          if (visited.has(cur)) break;
          visited.add(cur);
          const v = this.entsByHandle.get(cur);
          if (!v || v.type !== 0x0b) break;
          const pv = this.readVertex3d(v);
          if (pv) verts.push(pv);
          const nxt = v.nextH;
          if (nxt === 0) break;
          cur = nxt;
        }
      }
      if (!ok || verts.length < 2) {
        verts = [];
        for (const v of this.vertexGroup(ent.handle, 0x0b)) {
          if (verts.length >= MAX_POINTS) break;
          const pv = this.readVertex3d(v);
          if (pv) verts.push(pv);
        }
      }
    }
    if (verts.length < 2) return;
    this.addShape(style, transformPath(polylineCmds(verts, closed), ec.m));
    this.entityCount++;
  }

  private drawPolylineMesh(ent: EntityInfo, ec: EntityCtx): void {
    const style = this.resolveStyle(ent, ec);
    if (!style) return;
    const r = this.payload(ent);
    const flags = r.bs();
    r.bs(); // curve type
    const mCount = r.bs();
    const nCount = r.bs();
    r.bs(); // M density
    r.bs(); // N density
    if (this.rev >= 2004) r.bl(); // owned object count
    const closedM = (flags & 1) !== 0;
    const closedN = (flags & 32) !== 0;
    let verts: Point2[] = [];
    if (this.rev >= 2004) {
      for (const v of this.vertexGroup(ent.handle, 0x0c)) {
        if (verts.length >= MAX_POINTS) break;
        const pv = this.readVertex3d(v);
        if (pv) verts.push(pv);
      }
    } else {
      const hr = this.entHandles(ent);
      const firstV = hr.h(ent.handle);
      hr.h(ent.handle); // last_vertex
      const seqend = hr.h(ent.handle);
      let ok = false;
      if (firstV > 0) {
        let cur = firstV;
        const visited = new Set<number>();
        while (cur !== 0 && verts.length < MAX_POINTS) {
          if (cur === seqend) {
            ok = true;
            break;
          }
          if (visited.has(cur)) break;
          visited.add(cur);
          const v = this.entsByHandle.get(cur);
          if (!v || (v.type !== 0x0c && v.type !== 0x0b)) break;
          const pv = this.readVertex3d(v);
          if (pv) verts.push(pv);
          const nxt = v.nextH;
          if (nxt === 0) break;
          cur = nxt;
        }
      }
      if (!ok || verts.length < 2) {
        verts = [];
        for (const v of this.vertexGroup(ent.handle, 0x0c)) {
          if (verts.length >= MAX_POINTS) break;
          const pv = this.readVertex3d(v);
          if (pv) verts.push(pv);
        }
      }
    }
    if (verts.length < 2) return;
    const cmds: PathCmd[] = [];
    const grid = mCount >= 2 && nCount >= 2 && verts.length >= mCount * nCount;
    if (grid) {
      const addPath = (pts: Point2[], close: boolean): void => {
        const p0 = applyPoint(ec.m, pts[0].x, pts[0].y);
        cmds.push({ c: "M", x: p0.x, y: p0.y });
        for (let i = 1; i < pts.length; i++) {
          const p = applyPoint(ec.m, pts[i].x, pts[i].y);
          cmds.push({ c: "L", x: p.x, y: p.y });
        }
        if (close) cmds.push({ c: "Z" });
      };
      for (let row = 0; row < mCount; row++) {
        const pts: Point2[] = [];
        for (let col = 0; col < nCount; col++) pts.push(verts[row * nCount + col]);
        addPath(pts, closedN);
      }
      for (let col = 0; col < nCount; col++) {
        const pts: Point2[] = [];
        for (let row = 0; row < mCount; row++) pts.push(verts[row * nCount + col]);
        addPath(pts, closedM);
      }
    } else {
      const pts = verts.map((p) => applyPoint(ec.m, p.x, p.y));
      cmds.push({ c: "M", x: pts[0].x, y: pts[0].y });
      for (let i = 1; i < pts.length; i++) cmds.push({ c: "L", x: pts[i].x, y: pts[i].y });
    }
    this.addShape(style, cmds);
    this.entityCount++;
  }

  private drawPolylinePface(ent: EntityInfo, ec: EntityCtx): void {
    const style = this.resolveStyle(ent, ec);
    if (!style) return;
    const r = this.payload(ent);
    r.bs(); // num vertices
    r.bs(); // num faces
    if (this.rev >= 2004) r.bl(); // owned object count
    const verts: Point2[] = [];
    for (const v of this.vertexGroup(ent.handle, 0x0d)) {
      if (verts.length >= MAX_POINTS) break;
      const pv = this.readVertex3d(v);
      if (pv) verts.push(pv);
    }
    const faces: number[][] = [];
    for (const f of this.vertexGroup(ent.handle, 0x0e)) {
      if (faces.length >= MAX_POINTS) break;
      const fr = this.payload(f);
      const idx: number[] = [];
      for (let k = 0; k < 4; k++) {
        let n = fr.bs();
        if (n > 32767) n -= 65536;
        if (n !== 0) idx.push(n);
      }
      if (idx.length >= 2) faces.push(idx);
    }
    if (faces.length === 0) return;
    const cmds: PathCmd[] = [];
    for (const face of faces) {
      const wpts: Point2[] = [];
      for (const raw of face) {
        const k = Math.abs(raw) - 1;
        if (k < 0 || k >= verts.length) continue;
        wpts.push(applyPoint(ec.m, verts[k].x, verts[k].y));
      }
      if (wpts.length < 2) continue;
      cmds.push({ c: "M", x: wpts[0].x, y: wpts[0].y });
      for (let k = 1; k < wpts.length; k++) cmds.push({ c: "L", x: wpts[k].x, y: wpts[k].y });
      cmds.push({ c: "Z" });
    }
    if (cmds.length === 0) return;
    this.addShape(style, cmds);
    this.entityCount++;
  }

  private drawPoint(ent: EntityInfo, ec: EntityCtx): void {
    const style = this.resolveStyle(ent, ec);
    if (!style) return;
    const r = this.payload(ent);
    const x = r.bd();
    const y = r.bd();
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const p = applyPoint(ec.m, x, y);
    this.pendingPoints.push({ style, x: p.x, y: p.y });
  }

  private drawInfinite(ent: EntityInfo, ec: EntityCtx, ray: boolean): void {
    const style = this.resolveStyle(ent, ec);
    if (!style) return;
    const r = this.payload(ent);
    const x = r.bd();
    const y = r.bd();
    r.bd();
    const dx = r.bd();
    const dy = r.bd();
    r.bd();
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
    const p = applyPoint(ec.m, x, y);
    const tx = ec.m.a * dx + ec.m.c * dy;
    const ty = ec.m.b * dx + ec.m.d * dy;
    if (!(Math.hypot(tx, ty) > 1e-12)) return;
    this.pendingInfinite.push({ style, x: p.x, y: p.y, dx: tx, dy: ty, ray });
  }

  private drawTolerance(ent: EntityInfo, ec: EntityCtx): void {
    const style = this.resolveStyle(ent, ec);
    if (!style) return;
    const r = this.payload(ent);
    let height = 2.5;
    if (this.rev < 2000) {
      r.bs();
      const h = r.bd();
      const dimscale = r.bd();
      if (h > 0 && Number.isFinite(h)) height = h * (Number.isFinite(dimscale) && dimscale > 0 ? dimscale : 1);
    }
    const ix = r.bd();
    const iy = r.bd();
    r.bd();
    const dirX = r.bd();
    const dirY = r.bd();
    r.bd();
    r.bd();
    r.bd();
    r.bd();
    const text = cleanMText(r.tv(this.codepage)).replace(/\n/g, " ");
    if (!text || !Number.isFinite(ix) || !Number.isFinite(iy)) return;
    const rot = Math.atan2(dirY, dirX);
    this.emitText(style, ec.m, ix, iy, height, Number.isFinite(rot) ? rot : 0, text, "left", undefined, 1, 0);
    this.entityCount++;
  }

  private drawMeshEntity(ent: EntityInfo, ec: EntityCtx): boolean {
    const style = this.resolveStyle(ent, ec);
    if (!style) return true;
    try {
      const r = this.payload(ent);
      r.bs(); // version
      r.b(); // blend crease
      r.bl(); // subdivision level
      const nv = r.bl();
      if (nv < 0 || nv > MAX_POINTS) return false;
      const verts: Point2[] = [];
      for (let i = 0; i < nv; i++) {
        const x = r.bd();
        const y = r.bd();
        r.bd();
        if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
        verts.push({ x, y });
      }
      const nf = r.bl();
      if (nf < 0 || nf > MAX_POINTS) return false;
      const faces: number[][] = [];
      let hasZero = false;
      let hasNv = false;
      for (let i = 0; i < nf; i++) {
        const fs = r.bl();
        if (fs < 0 || fs > 1024) return false;
        const idx: number[] = [];
        for (let j = 0; j < fs; j++) {
          const v = r.bl();
          if (v === 0) hasZero = true;
          if (v === nv) hasNv = true;
          if (v >= 0 && v < MAX_POINTS) idx.push(v);
        }
        if (idx.length >= 2) faces.push(idx);
      }
      const shift = hasNv && !hasZero ? 1 : 0;
      const cmds: PathCmd[] = [];
      for (const face of faces) {
        const wpts: Point2[] = [];
        for (const raw of face) {
          const k = raw - shift;
          if (k < 0 || k >= verts.length) continue;
          wpts.push(applyPoint(ec.m, verts[k].x, verts[k].y));
        }
        if (wpts.length < 2) continue;
        cmds.push({ c: "M", x: wpts[0].x, y: wpts[0].y });
        for (let j = 1; j < wpts.length; j++) cmds.push({ c: "L", x: wpts[j].x, y: wpts[j].y });
        cmds.push({ c: "Z" });
      }
      try {
        const ne = r.bl();
        if (ne >= 0 && ne <= MAX_POINTS) {
          for (let i = 0; i < ne; i++) {
            const a = r.bl() - shift;
            const b = r.bl() - shift;
            if (a < 0 || a >= verts.length || b < 0 || b >= verts.length) continue;
            const p1 = applyPoint(ec.m, verts[a].x, verts[a].y);
            const p2 = applyPoint(ec.m, verts[b].x, verts[b].y);
            cmds.push({ c: "M", x: p1.x, y: p1.y }, { c: "L", x: p2.x, y: p2.y });
          }
        }
      } catch {
        /* 边表可选 */
      }
      if (cmds.length > 0) {
        this.addShape(style, cmds);
        this.entityCount++;
      }
      return true;
    } catch {
      return false;
    }
  }

  private drawHelixEntity(ent: EntityInfo, ec: EntityCtx): boolean {
    try {
      this.drawSpline(ent, ec);
      return true;
    } catch {
      return false;
    }
  }

  private drawMultiLeaderEntity(ent: EntityInfo, ec: EntityCtx): boolean {
    const style = this.resolveStyle(ent, ec);
    if (!style) return true;
    try {
      const r = this.payload(ent);
      const hr = this.entHandles(ent);
      const vc = (): void => {
        readCmColorAny(r, this.rev, this.codepage);
      };
      const gh = (): number => hr.h(ent.handle);
      const p3 = (): [number, number, number] => [r.bd(), r.bd(), r.bd()];
      const b3 = (): void => {
        r.bd();
        r.bd();
        r.bd();
      };
      const count = (max: number): number => {
        const n = r.bl();
        if (!Number.isFinite(n) || n < 0 || n > max) throw new RangeError("MULTILEADER 计数越界");
        return n;
      };
      if (this.rev >= 2010) r.bs(); // version
      interface MlLine {
        pts: Point2[];
      }
      interface MlRoot {
        point: Point2;
        dx: number;
        dy: number;
        landing: number;
        attachDir: number;
        lines: MlLine[];
      }
      const roots: MlRoot[] = [];
      const rootCount = count(1024);
      for (let i = 0; i < rootCount; i++) {
        r.b(); // content valid
        r.b(); // has dogleg vector
        const cp = p3();
        const dir = p3();
        const bpCount = count(1024);
        for (let k = 0; k < bpCount; k++) {
          b3();
          b3();
        }
        r.bl(); // leader index
        const landing = r.bd();
        const lineCount = count(4096);
        const lines: MlLine[] = [];
        for (let li = 0; li < lineCount; li++) {
          const pc = count(10000);
          const pts: Point2[] = [];
          for (let k = 0; k < pc; k++) {
            const x = r.bd();
            const y = r.bd();
            r.bd();
            pts.push({ x, y });
          }
          const brkCount = count(1024);
          for (let k = 0; k < brkCount; k++) {
            r.bl(); // segment index
            const pairCount = count(1024);
            for (let j = 0; j < pairCount; j++) {
              b3();
              b3();
            }
          }
          r.bl(); // line index
          if (this.rev >= 2010) {
            r.bs(); // path type
            vc(); // line color
            gh(); // linetype
            r.bl(); // line weight
            r.bd(); // arrow size
            gh(); // arrow symbol
            r.bl(); // override flags
          }
          lines.push({ pts });
        }
        let attachDir = 0;
        if (this.rev >= 2010) attachDir = r.bs();
        roots.push({ point: { x: cp[0], y: cp[1] }, dx: dir[0], dy: dir[1], landing, attachDir, lines });
      }
      r.bd(); // scale
      const base = p3();
      const textHeight = r.bd();
      r.bd(); // arrowhead size
      r.bd(); // landing gap
      r.bs();
      r.bs();
      r.bs();
      r.bs();
      const hasText = r.b() === 1;
      let label = "";
      let textLoc: Point2 = { x: base[0], y: base[1] };
      let textDir: Point2 = { x: 1, y: 0 };
      let textRot = 0;
      let textAlign = 1;
      let boxWidth = 0;
      let blockHandle = 0;
      let blockLoc: Point2 = { x: 0, y: 0 };
      let blockScale: Point2 = { x: 1, y: 1 };
      let blockRot = 0;
      if (hasText) {
        label = r.tv(this.codepage);
        b3(); // normal
        gh(); // text style
        const loc = p3();
        const dir = p3();
        textLoc = { x: loc[0], y: loc[1] };
        textDir = { x: dir[0], y: dir[1] };
        textRot = r.bd();
        boxWidth = r.bd();
        r.bd(); // boundary height
        r.bd(); // line spacing factor
        r.bs(); // line spacing style
        vc(); // text color
        textAlign = r.bs();
        r.bs(); // flow direction
        vc(); // background color
        r.bd(); // background scale
        r.bl(); // background transparency
        r.b();
        r.b();
        r.bs(); // column type
        r.b(); // auto height
        r.bd();
        r.bd();
        r.b();
        const csCount = count(10000);
        for (let k = 0; k < csCount; k++) r.bd();
        r.b();
        r.b();
      } else if (r.b() === 1) {
        blockHandle = gh();
        b3(); // normal
        const loc = p3();
        const sc = p3();
        blockLoc = { x: loc[0], y: loc[1] };
        blockScale = { x: sc[0], y: sc[1] };
        blockRot = r.bd();
        vc(); // block color
        for (let k = 0; k < 16; k++) r.bd();
      }
      b3();
      b3();
      b3();
      r.b(); // normal reversed
      if (this.rev >= 2010) {
        r.bs();
        r.bs();
      }
      let enableDogleg = false;
      let commonLanding = 0;
      try {
        gh(); // leader style
        r.bl(); // override flags
        r.bs(); // path type
        vc(); // line color
        gh(); // linetype
        r.bl(); // line weight
        r.b(); // enable landing
        enableDogleg = r.b() === 1;
        commonLanding = r.bd();
        gh(); // arrowhead
        r.bd(); // arrowhead size
        r.bs(); // content type
        gh(); // text style
        r.bs();
        r.bs();
        r.bs();
        r.bs();
        vc(); // text color
        r.b(); // text frame
        gh(); // block content
        vc(); // block color
        b3(); // block scale
        r.bd(); // block rotation
        r.bs(); // block connection
        r.b(); // annotative
        if (this.rev < 2007) {
          const ahCount = count(1024);
          for (let k = 0; k < ahCount; k++) {
            r.b();
            gh();
          }
        }
        const blCount = count(4096);
        for (let k = 0; k < blCount; k++) {
          gh();
          r.tv(this.codepage);
          r.bs();
          r.bd();
        }
        r.b();
        r.bs();
        r.bs();
        r.bd();
        if (this.rev >= 2010) {
          r.bs();
          r.bs();
          r.bs();
        }
        if (this.rev >= 2013) r.b();
      } catch {
        /* 公共数据仅用于取狗腿开关，读取失败时按无线段处理 */
      }
      const shapesBefore = this.shapes.length;
      const textsBefore = this.texts.length;
      for (const root of roots) {
        const cp = applyPoint(ec.m, root.point.x, root.point.y);
        const horizontal = root.attachDir === 0;
        for (const line of root.lines) {
          const pts = line.pts.map((p) => applyPoint(ec.m, p.x, p.y));
          if (horizontal && enableDogleg) {
            pts.push(cp);
            const len = Number.isFinite(root.landing) && root.landing > 0 ? root.landing : commonLanding > 0 ? commonLanding : 0;
            if (len > 0) {
              const dl = Math.hypot(root.dx, root.dy);
              const lx = dl > 1e-12 ? root.dx / dl : 1;
              const ly = dl > 1e-12 ? root.dy / dl : 0;
              const tx = ec.m.a * lx + ec.m.c * ly;
              const ty = ec.m.b * lx + ec.m.d * ly;
              const tl = Math.hypot(tx, ty);
              const ux = tl > 1e-12 ? tx / tl : 1;
              const uy = tl > 1e-12 ? ty / tl : 0;
              pts.push({ x: cp.x + ux * len, y: cp.y + uy * len });
            }
          } else {
            pts.push(cp);
          }
          const clean: Point2[] = [];
          for (const p of pts) {
            const last = clean[clean.length - 1];
            if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
            if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 1e-9) clean.push(p);
          }
          if (clean.length < 2) continue;
          const cmds: PathCmd[] = [{ c: "M", x: clean[0].x, y: clean[0].y }];
          for (let k = 1; k < clean.length; k++) cmds.push({ c: "L", x: clean[k].x, y: clean[k].y });
          this.addShape(style, cmds);
        }
      }
      if (hasText) {
        let text = cleanMText(label);
        if (text.trim()) {
          const h = textHeight > 0 ? textHeight : 2.5;
          const dl = Math.hypot(textDir.x, textDir.y);
          const rot = dl > 1e-12 ? Math.atan2(textDir.y, textDir.x) : textRot;
          const align: CadText["align"] = textAlign === 2 ? "center" : textAlign === 3 ? "right" : "left";
          if (boxWidth > 0) text = wrapMText(text, boxWidth, h);
          this.emitText(style, ec.m, textLoc.x, textLoc.y, h, rot, text, align, "top", 1, boxWidth > 0 ? boxWidth : 0);
        }
      } else if (blockHandle > 0) {
        const block = this.blockByHandle.get(blockHandle);
        if (block && ec.depth < MAX_BLOCK_DEPTH && !ec.cycle.has(blockHandle)) {
          const local = multiply(
            translate(blockLoc.x, blockLoc.y),
            multiply(
              rotate(blockRot),
              multiply(scale(blockScale.x || 1, blockScale.y || 1), translate(-block.baseX, -block.baseY))
            )
          );
          const nextCycle = new Set(ec.cycle);
          nextCycle.add(blockHandle);
          const child: EntityCtx = {
            m: multiply(ec.m, local),
            layerOverride: style.layer,
            colorOverride: style.color,
            depth: ec.depth + 1,
            cycle: nextCycle
          };
          for (const childEnt of block.ents) {
            if (this.shapes.length >= MAX_SHAPES) {
              this.truncated = true;
              break;
            }
            try {
              this.drawEntity(childEnt, child);
            } catch (err) {
              if (err instanceof OpenLoomFileViewerError) throw err;
            }
          }
        }
      }
      if (this.shapes.length > shapesBefore || this.texts.length > textsBefore) this.entityCount++;
      return true;
    } catch {
      return false;
    }
  }

  flushPending(): void {
    if (this.pendingPoints.length > 0) {
      const b = this.bounds;
      const span = b.every(Number.isFinite) ? Math.max(b[2] - b[0], b[3] - b[1]) : 0;
      const rad = span > 0 ? Math.max(span * 0.002, 1e-6) : 0.5;
      for (const p of this.pendingPoints) {
        this.addShape(p.style, [
          { c: "M", x: p.x - rad, y: p.y },
          { c: "L", x: p.x + rad, y: p.y },
          { c: "M", x: p.x, y: p.y - rad },
          { c: "L", x: p.x, y: p.y + rad }
        ]);
        this.entityCount++;
      }
      this.pendingPoints.length = 0;
    }
    if (this.pendingInfinite.length > 0) {
      const b = this.bounds;
      for (const l of this.pendingInfinite) {
        const seg = clipInfiniteLine(b, l.x, l.y, l.dx, l.dy, l.ray);
        if (!seg) continue;
        if (Math.abs(seg.x1 - seg.x2) < 1e-12 && Math.abs(seg.y1 - seg.y2) < 1e-12) continue;
        this.addShape(l.style, [
          { c: "M", x: seg.x1, y: seg.y1 },
          { c: "L", x: seg.x2, y: seg.y2 }
        ]);
        this.entityCount++;
      }
      this.pendingInfinite.length = 0;
    }
  }

  private drawLeader(ent: EntityInfo, ec: EntityCtx): void {
    const style = this.resolveStyle(ent, ec);
    if (!style) return;
    const r = this.payload(ent);
    r.b(); // unknown
    r.bs(); // annotation_type
    r.bs(); // path_type（0 直线段 / 1 样条；按引线顶点折线绘制）
    const n = r.bl();
    if (n < 0 || n > MAX_POINTS) throw new RangeError("LEADER 顶点过多");
    if (n < 2) return;
    const pts: Point2[] = [];
    for (let i = 0; i < n; i++) {
      const x = r.bd();
      const y = r.bd();
      r.bd(); // z
      if (Number.isFinite(x) && Number.isFinite(y)) pts.push(applyPoint(ec.m, x, y));
    }
    if (pts.length < 2) return;
    const cmds: PathCmd[] = [{ c: "M", x: pts[0].x, y: pts[0].y }];
    for (let i = 1; i < pts.length; i++) cmds.push({ c: "L", x: pts[i].x, y: pts[i].y });
    this.addShape(style, cmds);
    this.entityCount++;
  }

  private drawMline(ent: EntityInfo, ec: EntityCtx): void {
    const style = this.resolveStyle(ent, ec);
    if (!style) return;
    const r = this.payload(ent);
    const scale = r.bd();
    const scaleOk = Number.isFinite(scale) && scale !== 0;
    r.rc(); // justification
    r.bd();
    r.bd();
    r.bd(); // base point
    r.bd();
    r.bd();
    r.bd(); // extrusion
    const flags = r.bs();
    const closed = (flags & 2) !== 0;
    const nlines = r.rc();
    if (nlines < 0 || nlines > 64) return;
    const nverts = r.bs();
    if (nverts < 0 || nverts > MAX_POINTS) throw new RangeError("MLINE 顶点过多");
    if (nverts < 2 || nlines < 1) return;
    const vertices: { x: number; y: number; mx: number; my: number; params: number[][] }[] = [];
    for (let i = 0; i < nverts; i++) {
      const x = r.bd();
      const y = r.bd();
      r.bd();
      r.bd();
      r.bd();
      r.bd(); // direction
      const mx = r.bd();
      const my = r.bd();
      r.bd(); // miter z
      const params: number[][] = [];
      for (let j = 0; j < nlines; j++) {
        const nseg = r.bs();
        if (nseg < 0 || nseg > 1024) throw new RangeError("MLINE 参数过多");
        const seg: number[] = [];
        for (let k = 0; k < nseg; k++) seg.push(r.bd());
        params.push(seg);
        const nfill = r.bs();
        if (nfill < 0 || nfill > 1024) throw new RangeError("MLINE 填充参数过多");
        for (let k = 0; k < nfill; k++) r.bd();
      }
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(mx) && Number.isFinite(my)) {
        vertices.push({ x, y, mx, my, params });
      }
    }
    if (vertices.length < 2) return;
    let mlineStyle: MlineStyleRaw | undefined;
    try {
      const hr = this.entHandles(ent);
      mlineStyle = this.raw.mlineStyles.get(hr.h(ent.handle));
    } catch {
      /* 句柄流异常时退回用顶点参数绘制 */
    }
    let drew = false;
    for (let j = 0; j < nlines; j++) {
      const elem = mlineStyle?.elements[j];
      const pts: PolyVertex[] = [];
      for (const v of vertices) {
        const seg = v.params[j];
        let off = seg && seg.length > 0 ? seg[0] : NaN;
        if (!Number.isFinite(off)) off = elem && scaleOk ? elem.offset * scale : 0;
        if (!Number.isFinite(off)) off = 0;
        const p = applyPoint(ec.m, v.x + v.mx * off, v.y + v.my * off);
        pts.push({ x: p.x, y: p.y, bulge: 0 });
      }
      const elemStyle = elem && elem.color !== null ? { ...style, color: elem.color } : style;
      this.addShape(elemStyle, polylineCmds(pts, closed));
      drew = true;
    }
    if (drew) this.entityCount++;
  }

  private drawSpline(ent: EntityInfo, ec: EntityCtx): void {
    const style = this.resolveStyle(ent, ec);
    if (!style) return;
    const r = this.payload(ent);
    let scenario = r.bl();
    let closedFromFlags = false;
    if (this.rev >= 2013) {
      const flags1 = r.bl();
      const knotParam = r.bl();
      closedFromFlags = (flags1 & 4) !== 0;
      scenario = knotParam === 15 || (flags1 & 8) === 0 ? 1 : 2;
    }
    const degree = Math.floor(r.bl());
    if (degree < 1 || degree > 10) return;
    let rational = false;
    let closed = closedFromFlags;
    let periodic = false;
    let weighted = false;
    let knotCount = 0;
    let controlCount = 0;
    let fitCount = 0;
    if (scenario === 1) {
      rational = r.b() === 1;
      const closedField = r.b() === 1;
      periodic = r.b() === 1;
      closed = closed || closedField;
      r.bd(); // knot_tol
      r.bd(); // control_tol
      knotCount = r.bl();
      controlCount = r.bl();
      weighted = r.b() === 1;
    } else {
      r.bd(); // fit_tol
      r.bd(); r.bd(); r.bd(); // start_tangent
      r.bd(); r.bd(); r.bd(); // end_tangent
      fitCount = r.bl();
    }
    if (knotCount < 0 || knotCount > MAX_POINTS || controlCount < 0 || controlCount > MAX_POINTS || fitCount < 0 || fitCount > MAX_POINTS) {
      throw new RangeError("SPLINE 数据量非法");
    }
    const knots: number[] = [];
    for (let i = 0; i < knotCount; i++) knots.push(r.bd());
    const controlPoints: Point2[] = [];
    const weights: number[] = [];
    for (let i = 0; i < controlCount; i++) {
      const x = r.bd();
      const y = r.bd();
      r.bd(); // z
      const w = weighted ? r.bd() : 1;
      if (Number.isFinite(x) && Number.isFinite(y)) {
        controlPoints.push({ x, y });
        weights.push(Number.isFinite(w) && w > 0 ? w : 1);
      }
    }
    const fitPoints: Point2[] = [];
    for (let i = 0; i < fitCount; i++) {
      const x = r.bd();
      const y = r.bd();
      r.bd(); // z
      if (Number.isFinite(x) && Number.isFinite(y)) fitPoints.push({ x, y });
    }
    const cmds = splineCmds({
      degree,
      knots,
      controlPoints,
      weights,
      closed: closed || periodic,
      rational,
      periodic,
      fitPoints
    });
    if (cmds.length === 0) return;
    this.addShape(style, transformPath(cmds, ec.m));
    this.entityCount++;
  }

  private proxyStyle(base: Style, aci: number | null, rgb: number | null): Style {
    if (rgb !== null && Number.isFinite(rgb)) return { ...base, color: rgb & 0xffffff };
    if (aci !== null && aci > 0 && aci < 256) return { ...base, color: aciToRgb(aci) };
    return base;
  }

  private drawProxyEntity(ent: EntityInfo, ec: EntityCtx): "drawn" | "empty" | "hidden" {
    const base = this.resolveStyle(ent, ec);
    if (!base) return "hidden";
    const decoded = decodeProxyGraphics(ent.graphicsData, this.codepage);
    if (!decoded) return "empty";
    if (decoded.shapes.length === 0 && decoded.texts.length === 0) return "empty";
    for (const item of decoded.shapes) {
      const style = this.proxyStyle(base, item.color, item.trueColor);
      this.addShape(style, transformPath(item.cmds, ec.m), { fill: item.fill });
    }
    for (const item of decoded.texts) {
      const cleaned = cleanAcadText(item.text);
      if (!cleaned) continue;
      const style = this.proxyStyle(base, item.color, item.trueColor);
      this.emitText(style, ec.m, item.x, item.y, item.height, item.rotation, cleaned, "left", undefined, item.widthFactor, 0);
    }
    return "drawn";
  }

  private skipWipeout(ent: EntityInfo): void {
    const r = this.payload(ent);
    r.bl(); // class_version
    r.bd(); r.bd(); r.bd(); // insertion
    r.bd(); r.bd(); r.bd(); // u
    r.bd(); r.bd(); r.bd(); // v
    r.rd(); r.rd(); // size
    r.bs(); // flags
    r.b(); // clipping
    r.rc(); // brightness
    r.rc(); // contrast
    r.rc(); // fade
    if (this.rev >= 2010) r.b(); // clip_inside
    const clipType = r.bs();
    if (clipType === 1) {
      r.rd(); r.rd(); r.rd(); r.rd();
    } else if (clipType === 2) {
      const count = r.bl();
      if (count < 0 || count > MAX_POINTS) throw new RangeError("WIPEOUT 裁剪点过多");
      for (let i = 0; i < count; i++) {
        r.rd();
        r.rd();
      }
    }
  }

  private drawText(ent: EntityInfo, ec: EntityCtx): void {
    const style = this.resolveStyle(ent, ec);
    if (!style) return;
    const r = this.payload(ent);
    const rev2000 = this.rev >= 2000;
    let height = 0;
    let rotation = 0;
    let ix = 0;
    let iy = 0;
    let ax = 0;
    let ay = 0;
    let ex = 0;
    let ey = 0;
    let ez = 1;
    let halign = 0;
    let valign = 0;
    let wf = 1;
    let text = "";
    if (rev2000) {
      const df = r.rc();
      if (!(df & 1)) r.rd(); // elevation
      ix = r.rd();
      iy = r.rd();
      if (!(df & 2)) {
        ax = r.dd(ix);
        ay = r.dd(iy);
      } else {
        ax = ix;
        ay = iy;
      }
      const ext = r.be(true);
      ex = ext[0];
      ey = ext[1];
      ez = ext[2];
      r.bt(true); // thickness
      if (!(df & 4)) r.rd(); // oblique
      if (!(df & 8)) rotation = r.rd();
      height = r.rd();
      wf = df & 0x10 ? 1 : r.rd();
      text = r.tv(this.codepage);
      if (!(df & 0x20)) r.bs(); // generation
      if (!(df & 0x40)) halign = r.bs();
      if (!(df & 0x80)) valign = r.bs();
    } else {
      r.bd(); // elevation
      ix = r.rd();
      iy = r.rd();
      ax = r.rd();
      ay = r.rd();
      ex = r.bd();
      ey = r.bd();
      ez = r.bd();
      r.bd(); // thickness
      r.bd(); // oblique
      rotation = r.bd();
      height = r.bd();
      wf = r.bd();
      text = r.tv(this.codepage);
      r.bs(); // generation
      halign = r.bs();
      valign = r.bs();
    }
    let align: CadText["align"] = "left";
    let useAlign = false;
    if (halign === 1 || halign === 4) {
      align = "center";
      useAlign = true;
    } else if (halign === 2) {
      align = "right";
      useAlign = true;
    }
    if (valign > 0) useAlign = true;
    const px = useAlign ? ax : ix;
    const py = useAlign ? ay : iy;
    const val: CadText["valign"] = valign === 3 ? "top" : valign === 2 ? "middle" : valign === 1 ? "bottom" : undefined;
    const cleaned = cleanAcadText(text);
    if (!cleaned || !(height > 0)) return;
    const m = multiply(ec.m, ocsMatrix(ex, ey, ez));
    const rot = Number.isFinite(rotation) ? rotation : 0;
    const factor = wf > 0 && Number.isFinite(wf) ? wf : 1;
    this.emitText(style, m, Number.isFinite(px) ? px : 0, Number.isFinite(py) ? py : 0, height, rot, cleaned, align, val, factor, 0);
    this.entityCount++;
  }

  private drawMText(ent: EntityInfo, ec: EntityCtx): void {
    const style = this.resolveStyle(ent, ec);
    if (!style) return;
    const r = this.payload(ent);
    const ix = r.bd();
    const iy = r.bd();
    r.bd(); // ins.z
    const ex = r.bd();
    const ey = r.bd();
    const ez = r.bd();
    const xx = r.bd();
    const xy = r.bd();
    r.bd(); // x_axis_dir.z
    const rectWidth = r.bd();
    if (this.rev >= 2007) r.bd(); // rect_height
    const height = r.bd();
    const attachment = Math.floor(r.bs());
    r.bs(); // flow_dir
    r.bd(); // extents_height
    r.bd(); // extents_width
    let text = cleanMText(r.tv(this.codepage));
    if (this.rev >= 2000) {
      r.bs(); // linespace_style
      r.bd(); // linespace_factor
      r.b(); // unknown_b
    }
    if (!(height > 0)) return;
    if (!text) return;
    const align: CadText["align"] = attachment % 3 === 1 ? "left" : attachment % 3 === 2 ? "center" : "right";
    const valign: CadText["valign"] = attachment <= 3 ? "top" : attachment <= 6 ? "middle" : "bottom";
    const rot = Math.atan2(Number.isFinite(xy) ? xy : 0, Number.isFinite(xx) ? xx : 0);
    const boxWidth = Number.isFinite(rectWidth) ? rectWidth : 0;
    if (boxWidth > 0) text = wrapMText(text, boxWidth, height);
    const m = multiply(ec.m, ocsMatrix(ex, ey, ez));
    this.emitText(style, m, Number.isFinite(ix) ? ix : 0, Number.isFinite(iy) ? iy : 0, height, rot, text, align, valign, 1, boxWidth);
    this.entityCount++;
  }

  private drawAcadTableEntity(ent: EntityInfo, ec: EntityCtx): boolean {
    const style = this.resolveStyle(ent, ec);
    if (!style) return true;
    try {
      const rev2000 = this.rev >= 2000;
      const r = this.payload(ent);
      const insX = r.bd();
      const insY = r.bd();
      r.bd();
      let sx = 1;
      let sy = 1;
      if (rev2000) {
        const sf = r.bb();
        if (sf === 3) {
          sx = 1;
          sy = 1;
        } else if (sf === 1) {
          sx = 1;
          sy = r.dd(1);
          r.dd(1);
        } else if (sf === 2) {
          sx = r.rd();
          sy = sx;
        } else {
          sx = r.rd();
          sy = r.dd(sx);
          r.dd(sx);
        }
      } else {
        sx = r.bd();
        sy = r.bd();
        r.bd();
      }
      const rotation = r.bd();
      const extX = r.bd();
      const extY = r.bd();
      const extZ = r.bd();
      const hasAtts = r.b() === 1;
      if (this.rev >= 2004 && hasAtts) r.bl();
      const hr = this.entHandles(ent);
      const blockH = hr.h(ent.handle);
      const block = this.blockByHandle.get(blockH);
      if (!block) return false;
      if (ec.depth >= MAX_BLOCK_DEPTH) {
        this.truncated = true;
        return true;
      }
      if (ec.cycle.has(blockH)) return true;
      const ip = applyPoint(ocsMatrix(extX, extY, extZ), Number.isFinite(insX) ? insX : 0, Number.isFinite(insY) ? insY : 0);
      const rot = Number.isFinite(rotation) ? rotation : 0;
      const local = multiply(
        translate(ip.x, ip.y),
        multiply(rotate(rot), multiply(scale(sx || 1, sy || 1), translate(-block.baseX, -block.baseY)))
      );
      const nextCycle = new Set(ec.cycle);
      nextCycle.add(blockH);
      const child: EntityCtx = {
        m: multiply(ec.m, local),
        layerOverride: style.layer,
        colorOverride: style.color,
        depth: ec.depth + 1,
        cycle: nextCycle
      };
      let drew = false;
      for (const childEnt of block.ents) {
        if (this.shapes.length >= MAX_SHAPES) {
          this.truncated = true;
          break;
        }
        const before = this.shapes.length + this.texts.length;
        try {
          this.drawEntity(childEnt, child);
        } catch (err) {
          if (err instanceof OpenLoomFileViewerError) throw err;
        }
        if (this.shapes.length + this.texts.length > before) drew = true;
      }
      if (drew) this.entityCount++;
      return true;
    } catch {
      return false;
    }
  }

  private drawInsert(ent: EntityInfo, ec: EntityCtx): void {
    const style = this.resolveStyle(ent, ec);
    if (!style) return;
    const rev2000 = this.rev >= 2000;
    const r = this.payload(ent);
    const insX = r.bd();
    const insY = r.bd();
    r.bd(); // ins.z
    let sx = 1;
    let sy = 1;
    if (rev2000) {
      const sf = r.bb();
      if (sf === 3) {
        sx = 1;
        sy = 1;
      } else if (sf === 1) {
        sx = 1;
        sy = r.dd(1);
        r.dd(1);
      } else if (sf === 2) {
        sx = r.rd();
        sy = sx;
      } else {
        sx = r.rd();
        sy = r.dd(sx);
        r.dd(sx);
      }
    } else {
      sx = r.bd();
      sy = r.bd();
      r.bd();
    }
    const rotation = r.bd();
    const extX = r.bd();
    const extY = r.bd();
    const extZ = r.bd();
    const hasAtts = r.b() === 1;
    const ownedCount = this.rev >= 2004 && hasAtts ? r.bl() : 0;
    let cols = 1;
    let rows = 1;
    let colSpacing = 0;
    let rowSpacing = 0;
    if (ent.type === 0x08) {
      cols = r.bs();
      rows = r.bs();
      colSpacing = r.bd();
      rowSpacing = r.bd();
    }
    const hr = this.entHandles(ent);
    const blockH = hr.h(ent.handle);
    const block = this.blockByHandle.get(blockH);
    if (!block) {
      if (blockH === 0 && ent.ownerH === 0) return; // 孤立空壳 INSERT，无块引用
      this.drop("INSERT(缺块)");
      return;
    }
    if (ec.depth >= MAX_BLOCK_DEPTH) {
      this.truncated = true;
      return;
    }
    if (ec.cycle.has(blockH)) {
      this.drop("INSERT(环)");
      return;
    }
    const ip = applyPoint(
      ocsMatrix(extX, extY, extZ),
      Number.isFinite(insX) ? insX : 0,
      Number.isFinite(insY) ? insY : 0
    );
    const cCount = Math.max(1, Math.min(200, Math.floor(cols) || 1));
    const rCount = Math.max(1, Math.min(200, Math.floor(rows) || 1));
    const sxx = sx || 1;
    const syy = sy || 1;
    const rot = Number.isFinite(rotation) ? rotation : 0;
    const cs = Number.isFinite(colSpacing) ? colSpacing : 0;
    const rs = Number.isFinite(rowSpacing) ? rowSpacing : 0;
    const nextCycle = new Set(ec.cycle);
    nextCycle.add(blockH);
    let copies = 0;
    let stop = false;
    for (let row = 0; row < rCount && !stop; row++) {
      for (let col = 0; col < cCount; col++) {
        if (copies >= MAX_MINSERT || this.shapes.length >= MAX_SHAPES) {
          this.truncated = true;
          stop = true;
          break;
        }
        copies++;
        const local = multiply(
          translate(ip.x, ip.y),
          multiply(
            rotate(rot),
            multiply(translate(col * cs, row * rs), multiply(scale(sxx, syy), translate(-block.baseX, -block.baseY)))
          )
        );
        const child: EntityCtx = {
          m: multiply(ec.m, local),
          layerOverride: style.layer,
          colorOverride: style.color,
          depth: ec.depth + 1,
          cycle: nextCycle
        };
        for (const childEnt of block.ents) {
          if (this.shapes.length >= MAX_SHAPES) {
            this.truncated = true;
            stop = true;
            break;
          }
          try {
            this.drawEntity(childEnt, child);
          } catch (err) {
            if (err instanceof OpenLoomFileViewerError) throw err;
          }
        }
      }
    }
    if (hasAtts) this.drawInsertAttribs(ent, ec, style, ownedCount);
    this.entityCount++;
  }

  private insertAttribs(ent: EntityInfo, ownedCount: number): EntityInfo[] {
    const grouped = this.vertexGroup(ent.handle, 0x02);
    if (grouped.length > 0) return grouped;
    try {
      const hr = this.entHandles(ent);
      hr.h(ent.handle); // block header
      const out: EntityInfo[] = [];
      if (this.rev >= 2004) {
        for (let i = 0; i < ownedCount; i++) {
          const ah = hr.h(ent.handle);
          const ae = this.entsByHandle.get(ah);
          if (ae && ae.type === 0x02) out.push(ae);
        }
        return out;
      }
      const first = hr.h(ent.handle);
      hr.h(ent.handle); // last attrib
      const seen = new Set<number>();
      let h = first;
      while (h > 0 && !seen.has(h) && out.length <= 10000 && seen.size < 10000) {
        seen.add(h);
        const ae = this.entsByHandle.get(h);
        if (!ae) break;
        if (ae.type === 0x02) out.push(ae);
        h = ae.nextH;
      }
      return out;
    } catch {
      return [];
    }
  }

  private drawInsertAttribs(ent: EntityInfo, ec: EntityCtx, style: Style, ownedCount: number): void {
    const attribs = this.insertAttribs(ent, ownedCount);
    if (attribs.length === 0) return;
    const child: EntityCtx = {
      m: ec.m,
      layerOverride: style.layer,
      colorOverride: style.color,
      depth: ec.depth + 1,
      cycle: ec.cycle
    };
    for (const att of attribs) {
      if (att.type !== 0x02) continue;
      try {
        this.drawText(att, child);
      } catch (err) {
        if (err instanceof OpenLoomFileViewerError) throw err;
      }
    }
  }

  private drawQuad(ent: EntityInfo, ec: EntityCtx): void {
    const style = this.resolveStyle(ent, ec);
    if (!style) return;
    const rev2000 = this.rev >= 2000;
    const r = this.payload(ent);
    r.bt(rev2000); // thickness
    r.bd(); // elevation
    const p0: Point2 = { x: r.rd(), y: r.rd() };
    const p1: Point2 = { x: r.rd(), y: r.rd() };
    const p2: Point2 = { x: r.rd(), y: r.rd() };
    const p3: Point2 = { x: r.rd(), y: r.rd() };
    const ext = r.be(rev2000);
    const m = multiply(ec.m, ocsMatrix(ext[0], ext[1], ext[2]));
    this.addShape(style, transformPath(quadFillCmds(p0, p1, p2, p3, true), m), { fill: true });
    this.entityCount++;
  }

  private draw3dFace(ent: EntityInfo, ec: EntityCtx): void {
    const style = this.resolveStyle(ent, ec);
    if (!style) return;
    const rev2000 = this.rev >= 2000;
    const r = this.payload(ent);
    const pts: Array<[number, number]> = [];
    if (rev2000) {
      const hasNoFlags = r.b() === 1;
      const zZero = r.b() === 1;
      const c1x = r.rd();
      const c1y = r.rd();
      const c1z = zZero ? 0 : r.rd();
      const c2x = r.dd(c1x);
      const c2y = r.dd(c1y);
      const c2z = r.dd(c1z);
      const c3x = r.dd(c2x);
      const c3y = r.dd(c2y);
      const c3z = r.dd(c2z);
      const c4x = r.dd(c3x);
      const c4y = r.dd(c3y);
      r.dd(c3z);
      if (!hasNoFlags) r.bs(); // invis_flags
      pts.push([c1x, c1y], [c2x, c2y], [c3x, c3y]);
      if (Math.abs(c4x - c3x) >= 1e-9 || Math.abs(c4y - c3y) >= 1e-9) pts.push([c4x, c4y]);
    } else {
      const c1x = r.bd();
      const c1y = r.bd();
      r.bd();
      const c2x = r.bd();
      const c2y = r.bd();
      r.bd();
      const c3x = r.bd();
      const c3y = r.bd();
      r.bd();
      const c4x = r.bd();
      const c4y = r.bd();
      r.bd();
      r.bs(); // invis_flags
      pts.push([c1x, c1y], [c2x, c2y], [c3x, c3y]);
      if (Math.abs(c4x - c3x) >= 1e-9 || Math.abs(c4y - c3y) >= 1e-9) pts.push([c4x, c4y]);
    }
    const wpts = pts.map(([x, y]) => applyPoint(ec.m, x, y));
    const cmds: PathCmd[] = [{ c: "M", x: wpts[0].x, y: wpts[0].y }];
    for (let k = 1; k < wpts.length; k++) cmds.push({ c: "L", x: wpts[k].x, y: wpts[k].y });
    cmds.push({ c: "Z" });
    this.addShape(style, cmds);
    this.entityCount++;
  }

  private drawDimension(ent: EntityInfo, ec: EntityCtx): void {
    const style = this.resolveStyle(ent, ec);
    if (!style) return;
    let blockH = 0;
    try {
      const hr = this.entHandles(ent);
      hr.h(ent.handle); // dimstyle
      blockH = hr.h(ent.handle); // anonymous geometry block
    } catch {
      this.drop(ent.typeName);
      return;
    }
    const block = this.blockByHandle.get(blockH);
    if (!block) {
      this.drop(ent.typeName);
      return;
    }
    if (ec.depth >= MAX_BLOCK_DEPTH) {
      this.truncated = true;
      return;
    }
    if (ec.cycle.has(blockH)) {
      this.drop(ent.typeName);
      return;
    }
    const nextCycle = new Set(ec.cycle);
    nextCycle.add(blockH);
    const child: EntityCtx = {
      m: ec.m,
      layerOverride: style.layer,
      colorOverride: style.color,
      depth: ec.depth + 1,
      cycle: nextCycle
    };
    for (const childEnt of block.ents) {
      if (this.shapes.length >= MAX_SHAPES) {
        this.truncated = true;
        break;
      }
      try {
        this.drawEntity(childEnt, child);
      } catch (err) {
        if (err instanceof OpenLoomFileViewerError) throw err;
      }
    }
    this.entityCount++;
  }

  private drawHatch(ent: EntityInfo, ec: EntityCtx): void {
    const style = this.resolveStyle(ent, ec);
    if (!style) return;
    const r = this.payload(ent);
    const rev = this.rev;
    if (rev >= 2004) {
      r.bl(); // is_gradient_fill
      r.bl(); // reserved
      r.bd(); // gradient angle
      r.bd(); // gradient shift
      r.bl(); // is single color gradient
      r.bd(); // gradient tint
      const ncolors = r.bl();
      if (ncolors < 0 || ncolors > 256) throw new RangeError("HATCH 渐变色数量非法");
      for (let i = 0; i < ncolors; i++) {
        r.bd(); // gradient value
        readCmColor(r, this.codepage);
      }
      r.tv(this.codepage); // gradient name
    }
    r.bd(); // elevation
    const nx = r.bd();
    const ny = r.bd();
    const nz = r.bd();
    r.tv(this.codepage); // pattern name
    const isSolid = r.b() === 1;
    r.b(); // associative
    const npaths = r.bl();
    if (npaths < 0 || npaths > 4096) throw new RangeError("HATCH 路径数量非法");
    const hr = this.entHandles(ent);
    let hrOk = true;
    const cmds: PathCmd[] = [];
    for (let p = 0; p < npaths; p++) {
      const flags = r.bl();
      if ((flags & 2) !== 0) {
        const hasBulge = r.b() === 1;
        const closed = r.b() === 1;
        const nverts = r.bl();
        if (nverts < 0 || nverts > MAX_POINTS) throw new RangeError("HATCH 顶点过多");
        const verts: PolyVertex[] = [];
        for (let k = 0; k < nverts; k++) {
          const x = r.rd();
          const y = r.rd();
          const bulge = hasBulge ? r.bd() : 0;
          verts.push({ x, y, bulge: Number.isFinite(bulge) ? bulge : 0 });
        }
        if (verts.length >= 2) cmds.push(...polylineCmds(verts, closed));
      } else {
        const nseg = r.bl();
        if (nseg < 0 || nseg > MAX_POINTS) throw new RangeError("HATCH 边数量非法");
        for (let k = 0; k < nseg; k++) {
          const etype = r.rc();
          if (etype === 1) {
            const x1 = r.rd();
            const y1 = r.rd();
            const x2 = r.rd();
            const y2 = r.rd();
            if (Number.isFinite(x1) && Number.isFinite(y1) && Number.isFinite(x2) && Number.isFinite(y2)) {
              cmds.push({ c: "M", x: x1, y: y1 }, { c: "L", x: x2, y: y2 });
            }
          } else if (etype === 2) {
            const cx = r.rd();
            const cy = r.rd();
            const radius = r.bd();
            const a0 = r.bd();
            const a1 = r.bd();
            const ccw = r.b() === 1;
            if (radius > 0 && Number.isFinite(cx) && Number.isFinite(cy)) {
              const s0 = Number.isFinite(a0) ? a0 : 0;
              const s1 = Number.isFinite(a1) ? a1 : Math.PI * 2;
              const arc = ccw
                ? ellipseArcCmds(cx, cy, radius, 0, 0, radius, s0, s1)
                : ellipseArcCmds(cx, cy, radius, 0, 0, radius, s1, s0);
              cmds.push(...arc);
            }
          } else if (etype === 3) {
            const cx = r.rd();
            const cy = r.rd();
            const mx = r.rd();
            const my = r.rd();
            let ratio = r.bd();
            const a0 = r.bd();
            const a1 = r.bd();
            const ccw = r.b() === 1;
            if (!(ratio > 0) || !Number.isFinite(ratio)) ratio = 1;
            if (Number.isFinite(cx) && Number.isFinite(cy) && (Math.abs(mx) > 0 || Math.abs(my) > 0)) {
              const nx2 = -my * ratio;
              const ny2 = mx * ratio;
              const s0 = Number.isFinite(a0) ? a0 : 0;
              const s1 = Number.isFinite(a1) ? a1 : Math.PI * 2;
              const arc = ccw
                ? ellipseArcCmds(cx, cy, mx, my, nx2, ny2, s0, s1)
                : ellipseArcCmds(cx, cy, mx, my, nx2, ny2, s1, s0);
              cmds.push(...arc);
            }
          } else if (etype === 4) {
            const degree = Math.max(1, Math.min(10, Math.floor(r.bl()) || 3));
            const rational = r.b() === 1;
            r.b(); // periodic
            const numKnots = r.bl();
            const numCtl = r.bl();
            if (numKnots < 0 || numKnots > MAX_POINTS || numCtl < 0 || numCtl > MAX_POINTS) {
              throw new RangeError("HATCH 样条数据非法");
            }
            const knots: number[] = [];
            for (let q = 0; q < numKnots; q++) knots.push(r.bd());
            const cps: Point2[] = [];
            const weights: number[] = [];
            for (let q = 0; q < numCtl; q++) {
              const x = r.rd();
              const y = r.rd();
              const w = rational ? r.bd() : 1;
              cps.push({ x, y });
              weights.push(Number.isFinite(w) && w > 0 ? w : 1);
            }
            if (rev >= 2010) {
              const nfit = r.bl();
              if (nfit > 0) {
                if (nfit > MAX_POINTS) throw new RangeError("HATCH 拟合点过多");
                for (let q = 0; q < nfit; q++) {
                  r.rd();
                  r.rd();
                }
                r.rd();
                r.rd();
                r.rd();
                r.rd();
              }
            }
            cmds.push(
              ...splineCmds({
                degree,
                knots,
                controlPoints: cps,
                weights: rational ? weights : [],
                closed: false,
                rational,
                periodic: false,
                fitPoints: []
              })
            );
          } else {
            break;
          }
        }
      }
      const nh = r.bl();
      if (nh < 0 || nh > 100_000) throw new RangeError("HATCH 边界句柄过多");
      for (let h = 0; h < nh && hrOk; h++) {
        try {
          hr.h(ent.handle);
        } catch {
          hrOk = false;
        }
      }
    }
    if (cmds.length === 0) return;
    const m = multiply(
      ec.m,
      ocsMatrix(Number.isFinite(nx) ? nx : 0, Number.isFinite(ny) ? ny : 0, Number.isFinite(nz) ? nz : 1)
    );
    this.addShape(style, transformPath(cmds, m), { fill: true, pattern: !isSolid });
    this.entityCount++;
  }
}

/* ───────────────────────── 入口 ───────────────────────── */

function isModelBlockName(name: string): boolean {
  return /^\*?MODEL_SPACE\d*$/i.test(name.trim());
}

function isPaperBlockName(name: string): boolean {
  return /^\*?PAPER_SPACE\d*$/i.test(name.trim());
}

function unsupportedDoc(magic: string, encrypted = false): CadDoc {
  const notice = encrypted
    ? { code: "cad.encrypted", message: "该 DWG 文件已加密，暂不支持预览" }
    : {
        code: "cad.unsupported_version",
        message: `暂不支持该 DWG 版本（${magic}），当前支持 R13–R2018（AC1012–AC1032）；AutoCAD 2019 及以后默认仍使用 AC1032 格式`
      };
  return {
    format: DWG_FORMAT,
    version: magic,
    layers: [{ name: "0", color: 0xffffff, visible: true, lineWeight: 0 }],
    shapes: [],
    texts: [],
    bounds: [0, 0, 0, 0],
    entityCount: 0,
    notices: [notice, { code: "cad.empty", message: "图纸中没有可显示的二维图元" }]
  };
}

export function detectDwg(buf: ArrayBuffer, hint: DetectHint = {}): number {
  const bytes = new Uint8Array(buf);
  if (bytes.length >= 6) {
    let magic = "";
    for (let i = 0; i < 6; i++) magic += String.fromCharCode(bytes[i]);
    if (/^AC10\d\d/.test(magic)) return 100;
  }
  if ((hint.ext ?? "").toLowerCase() === "dwg") return 100;
  if (bytes.length >= 4 && bytes[0] === 65 && bytes[1] === 67 && bytes[2] === 49 && bytes[3] === 48) return 80;
  return 0;
}

export function parseDwg(buf: ArrayBuffer, ctx: ParseContext): CadDoc {
  const bytes = new Uint8Array(buf);
  if (bytes.length === 0) throw new OpenLoomFileViewerError("CORRUPT", "DWG 文件为空");
  let futureInfo: FileInfo | null = null;
  try {
    ctx.progress(0.05, "正在读取 DWG 文件头…");
    const info = readFileInfo(bytes);
    if (info.future) futureInfo = info;
    if (info.rev === 0 || (info.security & 1) !== 0) {
      const doc = unsupportedDoc(info.magic, (info.security & 1) !== 0);
      for (const n of doc.notices ?? []) ctx.warn(n.code, n.message);
      ctx.progress(1, "DWG 解析完成");
      return doc;
    }
    let buffers: DwgSectionBuffers | null = null;
    if (info.rev >= 2004) {
      ctx.progress(0.08, "正在解压 DWG 容器…");
      try {
        buffers = extractDwgSections(bytes, info.rev, info.maintenance);
      } catch (err) {
        throw new OpenLoomFileViewerError(
          "CORRUPT",
          `DWG 容器解压失败：${err instanceof Error ? err.message : String(err)}`,
          { cause: err }
        );
      }
      ctx.throwIfAborted();
    }
    ctx.progress(0.1, "正在解析 DWG 对象表…");
    const classes = parseClasses(bytes, info, buffers);
    let handles: HandleEntry[];
    if (buffers) {
      handles = parseHandles(buffers.handles, 0, buffers.handles.length, buffers.objects.length, 65535);
    } else {
      const hsec = info.sections.find((s) => s.number === 2);
      handles = hsec
        ? parseHandles(bytes, hsec.address, Math.min(bytes.length, hsec.address + hsec.size), bytes.length, 2040)
        : [];
    }
    const objBytes = buffers ? buffers.objects : bytes;
    const raw: ScanResult = {
      classes,
      layers: [],
      ltypes: [],
      blocks: new Map(),
      ents: new Map(),
      allEnts: [],
      vports: [],
      mlineStyles: new Map()
    };
    const total = handles.length;
    for (let i = 0; i < total; i++) {
      if ((i & 255) === 0) {
        ctx.throwIfAborted();
        ctx.progress(0.1 + 0.7 * (i / total), "正在解析 DWG 对象表…");
      }
      try {
        scanObject(objBytes, handles[i].offset, info, raw);
      } catch (err) {
        if (err instanceof OpenLoomFileViewerError) throw err;
      }
    }
    ctx.progress(0.85, "正在绘制 DWG 图形实体…");
    const builder = new DwgBuilder(ctx, objBytes, info.rev, info.codepage, raw);
    builder.finalizeTables();
    let modelBlock: BlockRaw | undefined;
    for (const blk of raw.blocks.values()) {
      if (isModelBlockName(blk.name)) {
        modelBlock = blk;
        break;
      }
    }
    const modelEnts: EntityInfo[] = [];
    for (const ent of raw.allEnts) {
      if (ent.entmode === 2) {
        modelEnts.push(ent);
      } else if (ent.entmode === 0) {
        const blk = builder.findBlock(ent.ownerH);
        if (!blk) continue;
        if (blk === modelBlock || isModelBlockName(blk.name)) modelEnts.push(ent);
        else if (!isPaperBlockName(blk.name)) blk.ents.push(ent);
      }
    }
    modelEnts.sort((a, b) => a.offset - b.offset);
    for (const blk of raw.blocks.values()) blk.ents.sort((a, b) => a.offset - b.offset);
    const ec: EntityCtx = { m: identity(), depth: 0, cycle: new Set() };
    for (let i = 0; i < modelEnts.length; i++) {
      if ((i & 255) === 0) ctx.throwIfAborted();
      if (builder.shapes.length >= MAX_SHAPES) {
        builder.truncated = true;
        break;
      }
      try {
        builder.drawEntity(modelEnts[i], ec);
      } catch (err) {
        if (err instanceof OpenLoomFileViewerError) throw err;
      }
    }
    builder.flushPending();
    ctx.progress(0.95, "正在整理 DWG 图纸…");
    if (builder.layers.length === 0) builder.layerIdx("0");
    const notices: CadNotice[] = [];
    if (info.future) {
      notices.push({
        code: "cad.compat_version",
        message: `该文件标记为 ${info.magic}，已按 R2018（AC1032）格式兼容解析`
      });
    }
    const droppedTotal = [...builder.dropped.values()].reduce((s, c) => s + c, 0);
    if (droppedTotal > 0) {
      const sorted = [...builder.dropped.entries()].sort((a, b) => b[1] - a[1]);
      const names = sorted
        .slice(0, MAX_DROPPED_TYPES - 1)
        .map(([t, c]) => `${t}×${c}`)
        .join("、");
      notices.push({
        code: "cad.dropped",
        message: `已跳过 ${droppedTotal} 个暂不支持的实体（${names}${sorted.length > MAX_DROPPED_TYPES - 1 ? " 等" : ""}）`
      });
    }
    const proxyTotal = [...builder.unavailableProxy.values()].reduce((s, c) => s + c, 0);
    if (proxyTotal > 0) {
      const sorted = [...builder.unavailableProxy.entries()].sort((a, b) => b[1] - a[1]);
      const names = sorted
        .slice(0, MAX_DROPPED_TYPES)
        .map(([t, c]) => `${t}×${c}`)
        .join("、");
      notices.push({
        code: "cad.proxy_empty",
        message: `有 ${proxyTotal} 个第三方自定义实体未保存代理图形，无法显示（${names}${sorted.length > MAX_DROPPED_TYPES ? " 等" : ""}）`
      });
    }
    if (builder.truncated) {
      notices.push({ code: "cad.truncated", message: "图元数量超过上限，已截断部分内容" });
    }
    if (builder.shapes.length === 0 && builder.texts.length === 0) {
      notices.push({ code: "cad.empty", message: "图纸中没有可显示的二维图元" });
    }
    const bounds = builder.bounds.every(Number.isFinite) ? builder.bounds : [0, 0, 0, 0];
    const doc: CadDoc = {
      format: DWG_FORMAT,
      version: info.magic,
      layers: builder.layers,
      shapes: builder.shapes,
      texts: builder.texts,
      bounds: bounds as [number, number, number, number],
      entityCount: builder.entityCount
    };
    if (builder.truncated) doc.truncated = true;
    if (notices.length > 0) {
      doc.notices = notices;
      for (const n of notices) ctx.warn(n.code, n.message);
    }
    const vport = raw.vports.find((v) => v.name.toUpperCase() === "*ACTIVE") ?? raw.vports[0];
    if (vport && Math.abs(vport.dir[0]) < 1e-6 && Math.abs(vport.dir[1]) < 1e-6 && vport.dir[2] > 0) {
      const hasView =
        Number.isFinite(vport.viewHeight) &&
        vport.viewHeight > 0 &&
        Number.isFinite(vport.centerX) &&
        Number.isFinite(vport.centerY);
      if (hasView) {
        applyVportView(doc, {
          twist: vport.twist,
          centerX: vport.centerX,
          centerY: vport.centerY,
          height: vport.viewHeight,
          targetX: vport.targetX,
          targetY: vport.targetY
        });
      } else {
        applyViewTwist(doc, vport.twist);
      }
    }
    ctx.progress(1, "DWG 解析完成");
    return doc;
  } catch (err) {
    if (futureInfo) {
      const doc = unsupportedDoc(futureInfo.magic);
      for (const n of doc.notices ?? []) ctx.warn(n.code, n.message);
      ctx.progress(1, "DWG 解析完成");
      return doc;
    }
    if (err instanceof OpenLoomFileViewerError) throw err;
    throw new OpenLoomFileViewerError("CORRUPT", `DWG 解析失败：${err instanceof Error ? err.message : String(err)}`, {
      cause: err
    });
  }
}
