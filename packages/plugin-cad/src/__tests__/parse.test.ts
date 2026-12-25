import { describe, expect, it } from "vitest";
import { OpenLoomFileViewerError, resolveLimits, type ParseContext } from "@open-loom.com/fileviewer-core";
import { parseCad, detectCad } from "../parse";
import { detectDwg, parseDwg } from "../dwg";
import { parseDxf } from "../dxf";

function makeCtx(format?: string): ParseContext {
  return {
    format,
    limits: resolveLimits(),
    warn: () => {},
    progress: () => {},
    isAborted: () => false,
    throwIfAborted: () => {}
  };
}

function toBuf(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function asciiToBuf(text: string): ArrayBuffer {
  return toBuf(Uint8Array.from(text, (ch) => ch.charCodeAt(0) & 0xff));
}

function expectError(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(OpenLoomFileViewerError);
    expect((err as OpenLoomFileViewerError).code).toBe(code);
    return;
  }
  throw new Error(`预期抛出 ${code} 错误但未抛出`);
}

/** 按 DWG 位流规则（MSB 优先）写字节，仅用于构造测试样本 */
class BitWriter {
  bytes: number[] = [];
  bitPos = 0;

  bit(v: number): void {
    const byteIdx = this.bitPos >> 3;
    if (byteIdx >= this.bytes.length) this.bytes.push(0);
    if (v & 1) this.bytes[byteIdx] |= 1 << (7 - (this.bitPos & 7));
    this.bitPos++;
  }

  bits(value: number, n: number): void {
    for (let i = n - 1; i >= 0; i--) this.bit((value >>> i) & 1);
  }

  byte(v: number): void {
    this.bits(v & 0xff, 8);
  }

  bytesLE(value: number, n: number): void {
    for (let i = 0; i < n; i++) this.byte((value >>> (8 * i)) & 0xff);
  }

  double(v: number): void {
    const ab = new ArrayBuffer(8);
    new DataView(ab).setFloat64(0, v, true);
    for (const b of new Uint8Array(ab)) this.byte(b);
  }

  patchBits(offset: number, value: number, n: number): void {
    for (let i = 0; i < n; i++) {
      const p = offset + i;
      const mask = 1 << (7 - (p & 7));
      if ((value >>> (n - 1 - i)) & 1) this.bytes[p >> 3] |= mask;
      else this.bytes[p >> 3] &= ~mask;
    }
  }

  patchLe32(offset: number, value: number): void {
    for (let i = 0; i < 4; i++) this.patchBits(offset + i * 8, (value >>> (8 * i)) & 0xff, 8);
  }
}

/**
 * 合成最小 R2000(AC1015) DWG：句柄表 1 条记录指向一条 LINE(0,0)->(10,5)，entmode=2。
 * 结构：文件头(0x22) + HANDLES 节(0x80) + LINE 对象(0x100)。
 */
function makeR2000LineDwg(): Uint8Array {
  const w = new BitWriter();
  w.bits(0b01, 2); // BS 编码：RC
  w.byte(0x13); // 类型 LINE
  const bitsizeOffset = w.bitPos;
  w.bytesLE(0, 4); // bitsize 占位
  w.byte(0x01); // 句柄 H：code 0 size 1
  w.byte(0x01); // handle = 1
  w.bits(0b10, 2); // EED 结束（BS = 0）
  // 公共实体数据（R2000）
  w.bit(0); // preview_exists
  w.bits(2, 2); // entmode = 2（模型空间）
  w.bits(0b10, 2); // numReactors = 0（BL）
  w.bit(0); // nolinks
  w.bits(0b11, 2); // colorIdx = 256（BS 特殊值 ByLayer）
  w.bits(0b01, 2); // ltypeScale = 1（BD）
  w.bits(0, 2); // ltypeFlags
  w.bits(0, 2); // plotstyleFlags
  w.bits(0b10, 2); // invisible = 0（BS）
  w.byte(29); // lineWeightIdx = ByLayer（RC）
  // LINE 数据
  w.bit(1); // z_is_zero
  w.double(0); // start.x
  w.bits(0b11, 2);
  w.double(10); // end.x（DD 原始 8 字节）
  w.double(0); // start.y
  w.bits(0b11, 2);
  w.double(5); // end.y（DD 原始 8 字节）
  w.bit(1); // thickness（BT R2000 mode bit = 0）
  w.bit(1); // extrusion = (0,0,1)（BE R2000 mode bit）
  const hdlStartBit = w.bitPos;
  w.patchLe32(bitsizeOffset, hdlStartBit);
  // 公共句柄流：xdic / prev / next / layer
  w.byte(0x00);
  w.byte(0x00);
  w.byte(0x00);
  w.byte(0x00);
  const bodySize = Math.ceil(w.bitPos / 8);
  while (w.bytes.length < bodySize) w.bytes.push(0);

  const header = new Uint8Array(0x85);
  const magic = "AC1015";
  for (let i = 0; i < magic.length; i++) header[i] = magic.charCodeAt(i);
  header[0x13] = 30; // codepage
  header[0x14] = 0;
  header[0x15] = 1; // sections 数量
  header[0x19] = 2; // HANDLES 节
  header[0x1a] = 0x80;
  header[0x1b] = 0;
  header[0x1c] = 0;
  header[0x1d] = 0;
  header[0x1e] = 5;
  header[0x1f] = 0;
  header[0x20] = 0;
  header[0x21] = 0;
  // 句柄页：pageSize=5，记录 umc(1)+mc(0x100)
  header[0x80] = 0;
  header[0x81] = 5;
  header[0x82] = 0x01;
  header[0x83] = 0x80;
  header[0x84] = 0x02;

  const out = new Uint8Array(0x100 + 2 + bodySize);
  out.set(header, 0);
  out[0x100] = bodySize & 0xff;
  out[0x101] = (bodySize >> 8) & 0xff;
  out.set(w.bytes, 0x102);
  return out;
}

function writeBD(w: BitWriter, v: number): void {
  if (v === 0) w.bits(0b10, 2);
  else if (v === 1) w.bits(0b01, 2);
  else {
    w.bits(0b00, 2);
    w.double(v);
  }
}

function writeBL(w: BitWriter, v: number): void {
  if (v === 0) w.bits(0b10, 2);
  else if (v === 256) w.bits(0b11, 2);
  else if (v > 0 && v < 256) {
    w.bits(0b01, 2);
    w.byte(v);
  } else {
    w.bits(0b00, 2);
    w.bytesLE(v, 4);
  }
}

function writeBS(w: BitWriter, v: number): void {
  if (v === 0) w.bits(0b10, 2);
  else if (v === 256) w.bits(0b11, 2);
  else if (v > 0 && v < 256) {
    w.bits(0b01, 2);
    w.byte(v);
  } else {
    w.bits(0b00, 2);
    w.bytesLE(v & 0xffff, 2);
  }
}

/** 写绝对句柄引用（H 编码 code=0） */
function writeH(w: BitWriter, v: number): void {
  if (v === 0) {
    w.byte(0x00);
    return;
  }
  let size = 0;
  for (let t = v; t > 0; t = Math.floor(t / 256)) size++;
  w.byte(size);
  for (let i = size - 1; i >= 0; i--) w.byte(Math.floor(v / 256 ** i) & 0xff);
}

function writeUmc(w: BitWriter, v: number): void {
  let rest = v;
  do {
    let b = rest % 128;
    rest = Math.floor(rest / 128);
    if (rest > 0) b |= 0x80;
    w.byte(b);
  } while (rest > 0);
}

function writeMc(w: BitWriter, v: number): void {
  let neg = false;
  let rest = v;
  if (rest < 0) {
    neg = true;
    rest = -rest;
  }
  for (let i = 0; i < 5; i++) {
    let b = rest % 128;
    rest = Math.floor(rest / 128);
    if (i === 0 && neg) b |= 0x40;
    if (rest > 0) b |= 0x80;
    w.byte(b);
    if (rest === 0) break;
  }
}

/** 合成最小 R2000(AC1015) DWG，写入单个指定类型实体 */
function makeR2000EntityDwg(typeCode: number, writePayload: (w: BitWriter) => void): Uint8Array {
  const w = new BitWriter();
  w.bits(0b01, 2); // BS 编码：RC
  w.byte(typeCode);
  const bitsizeOffset = w.bitPos;
  w.bytesLE(0, 4); // bitsize 占位
  w.byte(0x01); // 句柄 H：code 0 size 1
  w.byte(0x01); // handle = 1
  w.bits(0b10, 2); // EED 结束（BS = 0）
  // 公共实体数据（R2000）
  w.bit(0); // preview_exists
  w.bits(2, 2); // entmode = 2（模型空间）
  w.bits(0b10, 2); // numReactors = 0（BL）
  w.bit(0); // nolinks
  w.bits(0b11, 2); // colorIdx = 256（BS ByLayer）
  w.bits(0b01, 2); // ltypeScale = 1（BD）
  w.bits(0, 2); // ltypeFlags
  w.bits(0, 2); // plotstyleFlags
  w.bits(0b10, 2); // invisible = 0（BS）
  w.byte(29); // lineWeightIdx = ByLayer（RC）
  writePayload(w);
  const hdlStartBit = w.bitPos;
  w.patchLe32(bitsizeOffset, hdlStartBit);
  w.byte(0x00); // xdic
  w.byte(0x00); // prev
  w.byte(0x00); // next
  w.byte(0x00); // layer
  const bodySize = Math.ceil(w.bitPos / 8);
  while (w.bytes.length < bodySize) w.bytes.push(0);

  const header = new Uint8Array(0x85);
  const magic = "AC1015";
  for (let i = 0; i < magic.length; i++) header[i] = magic.charCodeAt(i);
  header[0x13] = 30; // codepage
  header[0x15] = 1; // sections 数量
  header[0x19] = 2; // HANDLES 节
  header[0x1a] = 0x80;
  header[0x1e] = 5;
  header[0x80] = 0;
  header[0x81] = 5;
  header[0x82] = 0x01;
  header[0x83] = 0x80;
  header[0x84] = 0x02;

  const out = new Uint8Array(0x100 + 2 + bodySize);
  out.set(header, 0);
  out[0x100] = bodySize & 0xff;
  out[0x101] = (bodySize >> 8) & 0xff;
  out.set(w.bytes, 0x102);
  return out;
}

function makeUnsupportedHeader(magic: string): Uint8Array {
  const out = new Uint8Array(0x20);
  for (let i = 0; i < magic.length; i++) out[i] = magic.charCodeAt(i);
  out[0x13] = 30;
  return out;
}

/** 编码单个 R2000 实体对象（含 2 字节大小头），entmode=0 时 owner 固定为句柄 1 */
function encodeR2000Entity(
  typeCode: number,
  handle: number,
  entmode: number,
  nextH: number,
  writePayload: (w: BitWriter) => void,
  writeAfterLayer?: (w: BitWriter) => void
): Uint8Array {
  const w = new BitWriter();
  writeBS(w, typeCode);
  const bitsizeOffset = w.bitPos;
  w.bytesLE(0, 4); // bitsize 占位
  w.byte(0x01); // 句柄 H：code 0 size 1
  w.byte(handle);
  w.bits(0b10, 2); // EED 结束（BS = 0）
  w.bit(0); // preview_exists
  w.bits(entmode, 2);
  w.bits(0b10, 2); // numReactors = 0
  w.bit(0); // nolinks
  w.bits(0b11, 2); // colorIdx = 256
  w.bits(0b01, 2); // ltypeScale = 1
  w.bits(0, 2); // ltypeFlags
  w.bits(0, 2); // plotstyleFlags
  w.bits(0b10, 2); // invisible = 0
  w.byte(29); // lineWeightIdx
  writePayload(w);
  const hdlStartBit = w.bitPos;
  w.patchLe32(bitsizeOffset, hdlStartBit);
  if (entmode === 0) writeH(w, 1); // owner：所属实体句柄
  w.byte(0x00); // xdic
  w.byte(0x00); // prev
  writeH(w, nextH); // next
  w.byte(0x00); // layer
  writeAfterLayer?.(w);
  const bodySize = Math.ceil(w.bitPos / 8);
  while (w.bytes.length < bodySize) w.bytes.push(0);
  const out = new Uint8Array(2 + bodySize);
  out[0] = bodySize & 0xff;
  out[1] = (bodySize >> 8) & 0xff;
  out.set(w.bytes, 2);
  return out;
}

/** 把对象顺序写入数据区并生成 R2000 文件头与句柄页 */
function packR2000Objects(objectBytes: { handle: number; bytes: Uint8Array }[]): Uint8Array {
  let cursor = 0x100;
  const entries: { handle: number; offset: number }[] = [];
  for (const obj of objectBytes) {
    entries.push({ handle: obj.handle, offset: cursor });
    cursor += obj.bytes.length;
  }
  const pw = new BitWriter();
  let prevHandle = 0;
  let prevOffset = 0;
  for (const e of entries) {
    writeUmc(pw, e.handle - prevHandle);
    writeMc(pw, e.offset - prevOffset);
    prevHandle = e.handle;
    prevOffset = e.offset;
  }
  const pageBytes = 2 + pw.bytes.length;
  const header = new Uint8Array(0x100);
  const magic = "AC1015";
  for (let i = 0; i < magic.length; i++) header[i] = magic.charCodeAt(i);
  header[0x13] = 30; // codepage
  header[0x15] = 1; // sections 数量
  header[0x19] = 2; // HANDLES 节
  header[0x1a] = 0x80;
  header[0x1e] = pageBytes & 0xff;
  header[0x1f] = (pageBytes >> 8) & 0xff;
  const out = new Uint8Array(cursor);
  out.set(header, 0);
  out[0x80] = (pageBytes >> 8) & 0xff;
  out[0x81] = pageBytes & 0xff;
  out.set(pw.bytes, 0x82);
  for (let i = 0; i < objectBytes.length; i++) out.set(objectBytes[i].bytes, entries[i].offset);
  return out;
}

/** 合成 R2000 网格 POLYLINE_MESH(0x1e) + VERTEX_MESH(0x0c) 顶点（句柄 1 为网格，2.. 为顶点） */
function makeR2000MeshDwg(flags: number, mCount: number, nCount: number, pts: [number, number][]): Uint8Array {
  const objectBytes: { handle: number; bytes: Uint8Array }[] = [];
  const lastV = 1 + pts.length;
  const seqend = lastV + 1;
  objectBytes.push({
    handle: 1,
    bytes: encodeR2000Entity(
      0x1e,
      1,
      2,
      0,
      (w) => {
        writeBS(w, flags);
        writeBS(w, 0); // curve type
        writeBS(w, mCount);
        writeBS(w, nCount);
        writeBS(w, 0); // M density
        writeBS(w, 0); // N density
      },
      (w) => {
        writeH(w, 2); // first vertex
        writeH(w, lastV); // last vertex
        writeH(w, seqend); // seqend
      }
    )
  });
  pts.forEach(([x, y], i) => {
    const handle = 2 + i;
    objectBytes.push({
      handle,
      bytes: encodeR2000Entity(0x0c, handle, 0, i + 1 < pts.length ? handle + 1 : seqend, (w) => {
        w.byte(0); // vertex flags
        writeBD(w, x);
        writeBD(w, y);
        writeBD(w, 0);
      })
    });
  });
  return packR2000Objects(objectBytes);
}

/** 合成 R2000 多面网格 POLYLINE_PFACE(0x1d) + VERTEX_PFACE(0x0d) + VERTEX_PFACE_FACE(0x0e) */
function makeR2000PfaceDwg(pts: [number, number][], faces: number[][]): Uint8Array {
  const objectBytes: { handle: number; bytes: Uint8Array }[] = [];
  const lastH = 1 + pts.length + faces.length;
  const seqend = lastH + 1;
  objectBytes.push({
    handle: 1,
    bytes: encodeR2000Entity(
      0x1d,
      1,
      2,
      0,
      (w) => {
        writeBS(w, pts.length); // num vertices
        writeBS(w, faces.length); // num faces
      },
      (w) => {
        writeH(w, 2); // first vertex
        writeH(w, lastH); // last vertex
        writeH(w, seqend); // seqend
      }
    )
  });
  pts.forEach(([x, y], i) => {
    const handle = 2 + i;
    objectBytes.push({
      handle,
      bytes: encodeR2000Entity(0x0d, handle, 0, handle + 1, (w) => {
        w.byte(0); // vertex flags
        writeBD(w, x);
        writeBD(w, y);
        writeBD(w, 0);
      })
    });
  });
  faces.forEach((face, i) => {
    const handle = 2 + pts.length + i;
    objectBytes.push({
      handle,
      bytes: encodeR2000Entity(0x0e, handle, 0, i + 1 < faces.length ? handle + 1 : seqend, (w) => {
        for (let k = 0; k < 4; k++) writeBS(w, face[k] ?? 0);
      })
    });
  });
  return packR2000Objects(objectBytes);
}

function writeTv(w: BitWriter, s: string): void {
  writeBS(w, s.length);
  for (let i = 0; i < s.length; i++) w.byte(s.charCodeAt(i) & 0xff);
}

/** 在 R2000 合成文件末尾追加类表节（CLASSES，section 1），支持类对象实体（type >= 500） */
function packR2000WithClasses(
  objectBytes: { handle: number; bytes: Uint8Array }[],
  classes: { dxfName: string }[]
): Uint8Array {
  const base = packR2000Objects(objectBytes);
  const cw = new BitWriter();
  classes.forEach((c, i) => {
    writeBS(cw, 500 + i);
    writeBS(cw, 0);
    writeTv(cw, "Acmfc");
    writeTv(cw, c.dxfName);
    writeTv(cw, c.dxfName);
    cw.bit(0);
    writeBS(cw, 0x1f2);
  });
  const ds = cw.bytes.length;
  const out = new Uint8Array(base.length + 4 + ds);
  out.set(base, 0);
  const classAddr = base.length;
  out[0x15] = 2; // sections 数量
  out[0x22] = 1; // section number = CLASSES
  out[0x23] = classAddr & 0xff;
  out[0x24] = (classAddr >>> 8) & 0xff;
  out[0x25] = (classAddr >>> 16) & 0xff;
  out[0x26] = (classAddr >>> 24) & 0xff;
  const sz = 4 + ds;
  out[0x27] = sz & 0xff;
  out[0x28] = (sz >>> 8) & 0xff;
  out[0x29] = (sz >>> 16) & 0xff;
  out[0x2a] = (sz >>> 24) & 0xff;
  out[classAddr] = ds & 0xff;
  out[classAddr + 1] = (ds >>> 8) & 0xff;
  out[classAddr + 2] = (ds >>> 16) & 0xff;
  out[classAddr + 3] = (ds >>> 24) & 0xff;
  out.set(cw.bytes, classAddr + 4);
  return out;
}

/** 合成单类对象实体（type=500）DWG */
function makeR2000ClassEntityDwg(
  dxfName: string,
  writePayload: (w: BitWriter) => void,
  writeAfterLayer?: (w: BitWriter) => void
): Uint8Array {
  return packR2000WithClasses(
    [{ handle: 1, bytes: encodeR2000Entity(500, 1, 2, 0, writePayload, writeAfterLayer) }],
    [{ dxfName }]
  );
}

/** 编码 R2000 BLOCK_HEADER（0x31）对象，块内容实体通过 owner 指向该句柄 */
function encodeR2000BlockHeader(handle: number, name: string, entityH: number): Uint8Array {
  const w = new BitWriter();
  writeBS(w, 0x31);
  const bitsizeOffset = w.bitPos;
  w.bytesLE(0, 4);
  writeH(w, handle);
  w.bits(0b10, 2); // EED 结束
  writeBL(w, 0); // numReactors
  writeTv(w, name);
  w.bit(0); // is_xref_ref
  writeBS(w, 0); // is_xref_resolved
  w.bit(0); // is_xref_dep
  w.bit(0); // anonymous
  w.bit(0); // hasattrs
  w.bit(0); // blkisxref
  w.bit(0); // xrefoverlaid
  w.bit(0); // xref_loaded
  writeBD(w, 0);
  writeBD(w, 0);
  writeBD(w, 0); // base
  writeTv(w, ""); // xref_pname
  w.byte(0); // num_inserts
  writeTv(w, ""); // description
  writeBL(w, 0); // previewSize
  const hdlStart = w.bitPos;
  w.patchLe32(bitsizeOffset, hdlStart);
  writeH(w, 0); // owner
  writeH(w, 0); // xdic
  writeH(w, 0); // table control
  writeH(w, entityH);
  const bodySize = Math.ceil(w.bitPos / 8);
  while (w.bytes.length < bodySize) w.bytes.push(0);
  const out = new Uint8Array(2 + bodySize);
  out[0] = bodySize & 0xff;
  out[1] = (bodySize >> 8) & 0xff;
  out.set(w.bytes, 2);
  return out;
}

/** 合成 R2000 ACAD_TABLE 类对象 + 匿名块（块内一条 LINE(0,0)-(10,5)） */
function makeR2000AcadTableDwg(): Uint8Array {
  const payload = (w: BitWriter): void => {
    writeBD(w, 20); // ins.x
    writeBD(w, 10); // ins.y
    writeBD(w, 0); // ins.z
    w.bits(3, 2); // scale flags：1:1
    writeBD(w, 0); // rotation
    writeBD(w, 0);
    writeBD(w, 0);
    writeBD(w, 1); // extrusion
    w.bit(0); // hasAtts
  };
  return packR2000WithClasses(
    [
      { handle: 1, bytes: encodeR2000BlockHeader(1, "A", 2) },
      {
        handle: 2,
        bytes: encodeR2000Entity(0x13, 2, 0, 0, (w) => {
          w.bit(1); // z_is_zero
          w.double(0);
          w.bits(0b11, 2);
          w.double(10);
          w.double(0);
          w.bits(0b11, 2);
          w.double(5);
          w.bit(1); // thickness
          w.bit(1); // extrusion
        })
      },
      {
        handle: 3,
        bytes: encodeR2000Entity(500, 3, 2, 0, payload, (w) => writeH(w, 1))
      }
    ],
    [{ dxfName: "ACAD_TABLE" }]
  );
}

const DXF_SAMPLE = [
  "0",
  "SECTION",
  "2",
  "ENTITIES",
  "0",
  "LINE",
  "8",
  "0",
  "10",
  "0",
  "20",
  "0",
  "11",
  "10",
  "21",
  "5",
  "0",
  "CIRCLE",
  "8",
  "WALL",
  "10",
  "5",
  "20",
  "5",
  "40",
  "2",
  "0",
  "TEXT",
  "8",
  "WALL",
  "10",
  "1",
  "20",
  "2",
  "40",
  "3",
  "1",
  "HI",
  "0",
  "ENDSEC",
  "0",
  "EOF",
  ""
].join("\n");

describe("CAD 探测", () => {
  it("探测 DWG 魔数与扩展名", () => {
    const dwg = toBuf(makeR2000LineDwg());
    expect(detectDwg(dwg)).toBe(100);
    expect(detectCad(dwg)).toBe(100);
    expect(detectDwg(asciiToBuf("AC10"), { ext: "dwg" })).toBe(100);
    expect(detectDwg(asciiToBuf("AC10xx-not-enough"))).toBe(80);
    expect(detectDwg(asciiToBuf("hello"))).toBe(0);
  });

  it("探测 DXF 文本与扩展名", () => {
    const dxf = asciiToBuf(DXF_SAMPLE);
    expect(detectCad(dxf, { ext: "dxf" })).toBe(100);
    expect(detectCad(dxf)).toBe(90);
    expect(detectCad(asciiToBuf("plain text"))).toBe(0);
  });
});

describe("DWG 解析（合成 R2000 样本）", () => {
  it("解析单条 LINE 并分发到 parseCad", () => {
    const dwg = toBuf(makeR2000LineDwg());
    const doc = parseCad(dwg, makeCtx());
    expect(doc.format).toBe("dwg");
    expect(doc.version).toBe("AC1015");
    expect(doc.entityCount).toBe(1);
    expect(doc.layers.map((l) => l.name)).toEqual(["0"]);
    expect(doc.shapes).toHaveLength(1);
    expect(doc.shapes[0].layer).toBe(0);
    expect(doc.shapes[0].bbox).toEqual([0, 0, 10, 5]);
    expect(doc.bounds).toEqual([0, 0, 10, 5]);
    expect(doc.notices).toBeUndefined();
  });

  it("ELLIPSE 负 z 法线不镜像并按 WCS 绘制", () => {
    const dwg = toBuf(
      makeR2000EntityDwg(0x23, (w) => {
        writeBD(w, 10); // center.x
        writeBD(w, 20); // center.y
        writeBD(w, 0); // center.z
        writeBD(w, 2); // major.x
        writeBD(w, 0); // major.y
        writeBD(w, 0); // major.z
        writeBD(w, 0); // normal.x
        writeBD(w, 0); // normal.y
        writeBD(w, -1); // normal.z
        writeBD(w, 0.5); // ratio
        writeBD(w, 0); // start
        writeBD(w, 0); // end（零区间视为整椭圆）
      })
    );
    const doc = parseDwg(dwg, makeCtx("dwg"));
    expect(doc.entityCount).toBe(1);
    expect(doc.shapes).toHaveLength(1);
    const bbox = doc.shapes[0].bbox;
    expect(bbox[0]).toBeCloseTo(8, 5);
    expect(bbox[1]).toBeCloseTo(19, 5);
    expect(bbox[2]).toBeCloseTo(12, 5);
    expect(bbox[3]).toBeCloseTo(21, 5);
  });

  it("SPLINE scenario1 控制点样条解析并生成折线路径", () => {
    const dwg = toBuf(
      makeR2000EntityDwg(0x24, (w) => {
        writeBL(w, 1); // scenario
        writeBL(w, 3); // degree
        w.bit(0); // rational
        w.bit(0); // closed
        w.bit(0); // periodic
        writeBD(w, 0); // knot_tol
        writeBD(w, 0); // control_tol
        writeBL(w, 8); // num_knots（控制点数 + 阶数 + 1）
        writeBL(w, 4); // num_ctrl
        w.bit(0); // has_weights
        for (const k of [0, 0, 0, 0, 1, 1, 1, 1]) writeBD(w, k);
        for (const [x, y] of [
          [0, 0],
          [1, 1],
          [3, 1],
          [4, 0]
        ]) {
          writeBD(w, x);
          writeBD(w, y);
          writeBD(w, 0);
        }
      })
    );
    const doc = parseDwg(dwg, makeCtx("dwg"));
    expect(doc.entityCount).toBe(1);
    expect(doc.shapes).toHaveLength(1);
    expect(doc.shapes[0].cmds.length).toBeGreaterThan(10);
    const bbox = doc.shapes[0].bbox;
    expect(bbox[0]).toBeCloseTo(0, 3);
    expect(bbox[1]).toBeCloseTo(0, 3);
    expect(bbox[2]).toBeCloseTo(4, 3);
    expect(bbox[3]).toBeCloseTo(0.75, 2);
  });

  it("LEADER 按引线顶点绘制折线", () => {
    const dwg = toBuf(
      makeR2000EntityDwg(0x2d, (w) => {
        w.bit(0); // unknown
        w.bits(0b01, 2);
        w.byte(3); // annotation_type
        w.bits(0b10, 2); // path_type
        writeBL(w, 3); // num_points
        for (const [x, y] of [
          [0, 0],
          [5, 0],
          [5, 5]
        ]) {
          writeBD(w, x);
          writeBD(w, y);
          writeBD(w, 0);
        }
      })
    );
    const doc = parseDwg(dwg, makeCtx("dwg"));
    expect(doc.entityCount).toBe(1);
    expect(doc.shapes).toHaveLength(1);
    expect(doc.shapes[0].bbox).toEqual([0, 0, 5, 5]);
    expect(doc.notices).toBeUndefined();
  });

  it("MLINE 按顶点斜接参数展开多条平行线", () => {
    const dwg = toBuf(
      makeR2000EntityDwg(0x2f, (w) => {
        writeBD(w, 1); // scale
        w.byte(1); // justification
        for (let i = 0; i < 3; i++) writeBD(w, 0); // base point
        writeBD(w, 0);
        writeBD(w, 0);
        writeBD(w, 1); // extrusion
        w.bits(0b01, 2);
        w.byte(1); // flags：开放
        w.byte(2); // line_count
        w.bits(0b01, 2);
        w.byte(2); // num_verts
        for (const x of [0, 10]) {
          writeBD(w, x);
          writeBD(w, 0);
          writeBD(w, 0); // vertex position
          writeBD(w, 1);
          writeBD(w, 0);
          writeBD(w, 0); // direction
          writeBD(w, 0);
          writeBD(w, 1);
          writeBD(w, 0); // miter
          for (const off of [1, -1]) {
            w.bits(0b01, 2);
            w.byte(1); // num_seg_params
            writeBD(w, off);
            w.bits(0b10, 2); // num_fill_params = 0
          }
        }
      })
    );
    const doc = parseDwg(dwg, makeCtx("dwg"));
    expect(doc.entityCount).toBe(1);
    expect(doc.shapes).toHaveLength(2);
    expect(doc.shapes[0].bbox).toEqual([0, 1, 10, 1]);
    expect(doc.shapes[1].bbox).toEqual([0, -1, 10, -1]);
    expect(doc.notices).toBeUndefined();
  });

  it("POLYLINE_MESH 按 M/N 行优先展开网格线", () => {
    const dwg = toBuf(
      makeR2000MeshDwg(33, 2, 2, [
        [0, 0],
        [10, 0],
        [0, 5],
        [10, 5]
      ])
    );
    const doc = parseDwg(dwg, makeCtx("dwg"));
    expect(doc.entityCount).toBe(1);
    expect(doc.shapes).toHaveLength(1);
    expect(doc.shapes[0].bbox).toEqual([0, 0, 10, 5]);
    const cmds = doc.shapes[0].cmds;
    expect(cmds.filter((c) => c.c === "M")).toHaveLength(4);
    expect(cmds.filter((c) => c.c === "Z")).toHaveLength(4);
    expect(cmds.map((c) => c.c).join("")).toBe("MLZMLZMLZMLZ");
    expect(doc.notices).toBeUndefined();
  });

  it("POLYLINE_PFACE 按面记录索引绘制多面网格轮廓", () => {
    const dwg = toBuf(
      makeR2000PfaceDwg(
        [
          [0, 0],
          [10, 0],
          [10, 5],
          [0, 5]
        ],
        [
          [1, 2, 3, 4],
          [1, -3, 0, 0]
        ]
      )
    );
    const doc = parseDwg(dwg, makeCtx("dwg"));
    expect(doc.entityCount).toBe(1);
    expect(doc.shapes).toHaveLength(1);
    expect(doc.shapes[0].bbox).toEqual([0, 0, 10, 5]);
    expect(doc.shapes[0].cmds.map((c) => c.c).join("")).toBe("MLLLZMLZ");
    expect(doc.notices).toBeUndefined();
  });

  it("不支持的版本返回空文档并附提示", () => {
    const buf = toBuf(makeUnsupportedHeader("AC1035"));
    const doc = parseDwg(buf, makeCtx());
    expect(doc.format).toBe("dwg");
    expect(doc.version).toBe("AC1035");
    expect(doc.entityCount).toBe(0);
    expect(doc.layers.map((l) => l.name)).toEqual(["0"]);
    const codes = (doc.notices ?? []).map((n) => n.code);
    expect(codes).toContain("cad.unsupported_version");
    expect(codes).toContain("cad.empty");
  });

  it("加密文件返回空文档并附加密提示", () => {
    const raw = makeUnsupportedHeader("AC1032");
    raw[0x18] = 1;
    const doc = parseDwg(toBuf(raw), makeCtx());
    expect(doc.version).toBe("AC1032");
    expect(doc.entityCount).toBe(0);
    const codes = (doc.notices ?? []).map((n) => n.code);
    expect(codes).toContain("cad.encrypted");
    expect(codes).not.toContain("cad.unsupported_version");
  });

  it("POINT / RAY / XLINE 裁剪与 TOLERANCE 文字解析", () => {
    const pt = parseDwg(
      toBuf(
        makeR2000EntityDwg(0x1b, (w) => {
          writeBD(w, 5);
          writeBD(w, 6);
        })
      ),
      makeCtx("dwg")
    );
    expect(pt.entityCount).toBe(1);
    expect(pt.shapes).toHaveLength(1);
    const pb = pt.shapes[0].bbox;
    expect(pb[0]).toBeCloseTo(4.5, 6);
    expect(pb[1]).toBeCloseTo(5.5, 6);
    expect(pb[2]).toBeCloseTo(5.5, 6);
    expect(pb[3]).toBeCloseTo(6.5, 6);

    const ray = parseDwg(
      toBuf(
        makeR2000EntityDwg(0x28, (w) => {
          writeBD(w, 2);
          writeBD(w, 3);
          writeBD(w, 0);
          writeBD(w, 1);
          writeBD(w, 0);
          writeBD(w, 0);
        })
      ),
      makeCtx("dwg")
    );
    expect(ray.shapes).toHaveLength(1);
    expect(ray.shapes[0].bbox[0]).toBeCloseTo(2, 6);
    expect(ray.shapes[0].bbox[2]).toBeCloseTo(102, 6);
    expect(ray.shapes[0].bbox[1]).toBeCloseTo(3, 6);

    const xline = parseDwg(
      toBuf(
        makeR2000EntityDwg(0x29, (w) => {
          writeBD(w, 4);
          writeBD(w, 5);
          writeBD(w, 0);
          writeBD(w, 0);
          writeBD(w, 1);
          writeBD(w, 0);
        })
      ),
      makeCtx("dwg")
    );
    expect(xline.shapes).toHaveLength(1);
    expect(xline.shapes[0].bbox[0]).toBeCloseTo(4, 6);
    expect(xline.shapes[0].bbox[1]).toBeCloseTo(-95, 6);
    expect(xline.shapes[0].bbox[3]).toBeCloseTo(105, 6);

    const tol = parseDwg(
      toBuf(
        makeR2000EntityDwg(0x2e, (w) => {
          writeBD(w, 6);
          writeBD(w, 7);
          writeBD(w, 0);
          writeBD(w, 1);
          writeBD(w, 0);
          writeBD(w, 0);
          writeBD(w, 0);
          writeBD(w, 0);
          writeBD(w, 1);
          writeTv(w, "TOL");
        })
      ),
      makeCtx("dwg")
    );
    expect(tol.entityCount).toBe(1);
    expect(tol.texts).toHaveLength(1);
    expect(tol.texts[0].text).toBe("TOL");
    expect(tol.texts[0].x).toBeCloseTo(6, 6);
    expect(tol.texts[0].y).toBeCloseTo(7, 6);
    expect(tol.texts[0].height).toBe(2.5);
  });

  it("MESH 类对象按顶点与面索引绘制轮廓", () => {
    const dwg = toBuf(
      makeR2000ClassEntityDwg("MESH", (w) => {
        writeBS(w, 2); // version
        w.bit(0); // blend crease
        writeBL(w, 0); // subdivision level
        writeBL(w, 4); // vertex count
        for (const [x, y] of [
          [0, 0],
          [10, 0],
          [10, 5],
          [0, 5]
        ]) {
          writeBD(w, x);
          writeBD(w, y);
          writeBD(w, 0);
        }
        writeBL(w, 1); // face count
        writeBL(w, 4); // face size
        for (const idx of [0, 1, 2, 3]) writeBL(w, idx);
        writeBL(w, 0); // edge count
      })
    );
    const doc = parseDwg(dwg, makeCtx("dwg"));
    expect(doc.entityCount).toBe(1);
    expect(doc.shapes).toHaveLength(1);
    expect(doc.shapes[0].bbox).toEqual([0, 0, 10, 5]);
    expect(doc.shapes[0].cmds.map((c) => c.c).join("")).toBe("MLLLZ");
    expect(doc.notices).toBeUndefined();
  });

  it("HELIX 类对象按样条部分绘制", () => {
    const dwg = toBuf(
      makeR2000ClassEntityDwg("HELIX", (w) => {
        writeBL(w, 1); // scenario
        writeBL(w, 3); // degree
        w.bit(0); // rational
        w.bit(0); // closed
        w.bit(0); // periodic
        writeBD(w, 0);
        writeBD(w, 0);
        writeBL(w, 8);
        writeBL(w, 4);
        w.bit(0); // weights
        for (const k of [0, 0, 0, 0, 1, 1, 1, 1]) writeBD(w, k);
        for (const [x, y] of [
          [0, 0],
          [1, 1],
          [3, 1],
          [4, 0]
        ]) {
          writeBD(w, x);
          writeBD(w, y);
          writeBD(w, 0);
        }
      })
    );
    const doc = parseDwg(dwg, makeCtx("dwg"));
    expect(doc.entityCount).toBe(1);
    expect(doc.shapes).toHaveLength(1);
    expect(doc.shapes[0].cmds.length).toBeGreaterThan(10);
  });

  it("MULTILEADER 类对象绘制引线、狗腿与文字", () => {
    const dwg = toBuf(
      makeR2000ClassEntityDwg(
        "MULTILEADER",
        (w) => {
          writeBL(w, 1); // leader root count
          w.bit(1); // content valid
          w.bit(0); // has dogleg vector
          for (const v of [5, 0, 0]) writeBD(w, v); // connection point
          for (const v of [1, 0, 0]) writeBD(w, v); // direction
          writeBL(w, 0); // break pairs
          writeBL(w, 0); // leader index
          writeBD(w, 2); // landing distance
          writeBL(w, 1); // line count
          writeBL(w, 2); // point count
          for (const [x, y] of [
            [0, 0],
            [4, 0]
          ]) {
            writeBD(w, x);
            writeBD(w, y);
            writeBD(w, 0);
          }
          writeBL(w, 0); // break info count
          writeBL(w, 0); // line index
          // context
          writeBD(w, 1); // scale
          writeBD(w, 0);
          writeBD(w, 0);
          writeBD(w, 0); // base point
          writeBD(w, 3); // text height
          writeBD(w, 1); // arrowhead size
          writeBD(w, 1); // landing gap
          for (let i = 0; i < 4; i++) writeBS(w, 0);
          w.bit(1); // hasText
          writeTv(w, "NOTE");
          writeBD(w, 0);
          writeBD(w, 0);
          writeBD(w, 1); // normal
          writeBD(w, 6);
          writeBD(w, 0);
          writeBD(w, 0); // location
          writeBD(w, 1);
          writeBD(w, 0);
          writeBD(w, 0); // direction
          writeBD(w, 0); // rotation
          writeBD(w, 20); // boundary width
          writeBD(w, 3); // boundary height
          writeBD(w, 1); // line spacing factor
          writeBS(w, 1); // line spacing
          writeBS(w, 0); // text color
          writeBS(w, 1); // alignment
          writeBS(w, 0); // flow
          writeBS(w, 0); // background color
          writeBD(w, 1); // background scale
          writeBL(w, 0); // background transparency
          w.bit(0); // background fill enabled
          w.bit(0); // background mask fill on
          writeBS(w, 0); // column type
          w.bit(1); // auto height
          writeBD(w, 0); // column width
          writeBD(w, 0); // column gutter
          w.bit(0); // columns flow reversed
          writeBL(w, 0); // column sizes count
          w.bit(1); // word break
          w.bit(0); // unknown
          for (let i = 0; i < 3; i++) {
            writeBD(w, 0);
            writeBD(w, 0);
            writeBD(w, 0);
          }
          w.bit(0); // normal reversed
          // common data
          writeBL(w, 0); // override flags
          writeBS(w, 0); // path type
          writeBS(w, 0); // line color
          writeBL(w, 0); // line weight
          w.bit(0); // enable landing
          w.bit(1); // enable dogleg
          writeBD(w, 2); // landing distance
          writeBD(w, 1); // arrowhead size
          writeBS(w, 1); // content type
          for (let i = 0; i < 4; i++) writeBS(w, 0);
          writeBS(w, 0); // text color
          w.bit(0); // text frame
          writeBS(w, 0); // block color
          writeBD(w, 1);
          writeBD(w, 1);
          writeBD(w, 1); // block scale
          writeBD(w, 0); // block rotation
          writeBS(w, 0); // block connection
          w.bit(0); // annotative
          writeBL(w, 0); // arrowhead count（R2007 前）
          writeBL(w, 0); // block label count
          w.bit(0); // text dir negative
          writeBS(w, 0); // text align ipe
          writeBS(w, 0); // text attach point
          writeBD(w, 1); // scale factor
        },
        (w) => {
          for (let i = 0; i < 6; i++) writeH(w, 1);
        }
      )
    );
    const doc = parseDwg(dwg, makeCtx("dwg"));
    expect(doc.entityCount).toBe(1);
    expect(doc.shapes).toHaveLength(1);
    expect(doc.shapes[0].bbox[0]).toBeCloseTo(0, 6);
    expect(doc.shapes[0].bbox[2]).toBeCloseTo(7, 6);
    expect(doc.shapes[0].bbox[3]).toBeCloseTo(0, 6);
    expect(doc.texts).toHaveLength(1);
    expect(doc.texts[0].text).toBe("NOTE");
    expect(doc.texts[0].x).toBeCloseTo(6, 6);
    expect(doc.texts[0].height).toBeCloseTo(3, 6);
    expect(doc.notices).toBeUndefined();
  });

  it("ACAD_TABLE 类对象按匿名块内容平移绘制", () => {
    const doc = parseDwg(toBuf(makeR2000AcadTableDwg()), makeCtx("dwg"));
    expect(doc.entityCount).toBe(2);
    expect(doc.shapes).toHaveLength(1);
    expect(doc.shapes[0].bbox).toEqual([20, 10, 30, 15]);
    expect(doc.notices).toBeUndefined();
  });

  it("空文件或非 DWG 抛 CORRUPT", () => {
    expectError(() => parseDwg(new ArrayBuffer(0), makeCtx("dwg")), "CORRUPT");
    expectError(() => parseDwg(asciiToBuf("not a dwg file"), makeCtx("dwg")), "CORRUPT");
  });
});

describe("DXF 解析", () => {
  it("解析 LINE / CIRCLE / TEXT 与图层", () => {
    const doc = parseDxf(asciiToBuf(DXF_SAMPLE), makeCtx("dxf"));
    expect(doc.format).toBe("dxf");
    expect(doc.entityCount).toBe(3);
    expect(doc.shapes).toHaveLength(2);
    expect(doc.texts).toHaveLength(1);
    expect(doc.texts[0].text).toBe("HI");
    expect(doc.texts[0].height).toBe(3);
    expect(doc.layers.map((l) => l.name)).toEqual(["0", "WALL"]);
    const line = doc.shapes.find((s) => s.bbox[2] === 10 && s.bbox[3] === 5);
    expect(line).toBeTruthy();
    expect(line?.layer).toBe(0);
    const circle = doc.shapes.find((s) => s.layer === 1);
    expect(circle).toBeTruthy();
    expect(circle?.bbox).toEqual([3, 3, 7, 7]);
    expect(doc.bounds[0]).toBe(0);
    expect(doc.bounds[1]).toBe(0);
    expect(doc.bounds[2]).toBe(10);
    expect(doc.bounds[3]).toBeGreaterThanOrEqual(5);
  });

  it("按 VPORT *Active 扭转角旋转整图几何", () => {
    const dxf = [
      "0", "SECTION", "2", "TABLES",
      "0", "TABLE", "2", "VPORT",
      "0", "VPORT", "2", "*Active", "51", "90",
      "0", "ENDTAB", "0", "ENDSEC",
      "0", "SECTION", "2", "ENTITIES",
      "0", "LINE", "10", "0", "20", "0", "11", "10", "21", "0",
      "0", "ENDSEC", "0", "EOF", ""
    ].join("\n");
    const doc = parseDxf(asciiToBuf(dxf), makeCtx("dxf"));
    expect(doc.shapes).toHaveLength(1);
    const bbox = doc.shapes[0].bbox;
    expect(bbox[0]).toBeCloseTo(0, 5);
    expect(bbox[1]).toBeCloseTo(0, 5);
    expect(bbox[2]).toBeCloseTo(0, 5);
    expect(bbox[3]).toBeCloseTo(10, 5);
    expect(doc.bounds[0]).toBeCloseTo(0, 5);
    expect(doc.bounds[3]).toBeCloseTo(10, 5);
  });

  it("读取 VPORT 保存的视口中心与视图高度", () => {
    const dxf = [
      "0", "SECTION", "2", "TABLES",
      "0", "TABLE", "2", "VPORT",
      "0", "VPORT", "2", "*Active", "12", "25", "22", "40", "40", "80", "51", "0",
      "0", "ENDTAB", "0", "ENDSEC",
      "0", "SECTION", "2", "ENTITIES",
      "0", "LINE", "10", "0", "20", "0", "11", "10", "21", "0",
      "0", "ENDSEC", "0", "EOF", ""
    ].join("\n");
    const doc = parseDxf(asciiToBuf(dxf), makeCtx("dxf"));
    expect(doc.view).toEqual({ centerX: 25, centerY: 40, height: 80 });
  });

  it("扭转视口的视口中心按目标点偏移换算到旋转后的坐标系", () => {
    const dxf = [
      "0", "SECTION", "2", "TABLES",
      "0", "TABLE", "2", "VPORT",
      "0", "VPORT", "2", "*Active",
      "12", "2", "22", "3", "40", "50", "17", "10", "27", "0", "51", "90",
      "0", "ENDTAB", "0", "ENDSEC",
      "0", "SECTION", "2", "ENTITIES",
      "0", "LINE", "10", "0", "20", "0", "11", "10", "21", "0",
      "0", "ENDSEC", "0", "EOF", ""
    ].join("\n");
    const doc = parseDxf(asciiToBuf(dxf), makeCtx("dxf"));
    expect(doc.shapes[0].bbox[3]).toBeCloseTo(10, 5);
    expect(doc.view?.centerX).toBeCloseTo(2, 5);
    expect(doc.view?.centerY).toBeCloseTo(13, 5);
    expect(doc.view?.height).toBe(50);
  });

  it("非平面视向或缺少视口高度时不保存视口", () => {
    const build = (extra: string[]): string =>
      [
        "0", "SECTION", "2", "TABLES",
        "0", "TABLE", "2", "VPORT",
        "0", "VPORT", "2", "*Active", ...extra,
        "0", "ENDTAB", "0", "ENDSEC",
        "0", "SECTION", "2", "ENTITIES",
        "0", "LINE", "10", "0", "20", "0", "11", "10", "21", "0",
        "0", "ENDSEC", "0", "EOF", ""
      ].join("\n");
    const nonPlanar = parseDxf(asciiToBuf(build(["12", "2", "22", "3", "40", "50", "16", "0", "26", "0", "36", "-1"])), makeCtx("dxf"));
    expect(nonPlanar.view).toBeUndefined();
    const noHeight = parseDxf(asciiToBuf(build(["12", "2", "22", "3", "51", "0"])), makeCtx("dxf"));
    expect(noHeight.view).toBeUndefined();
  });

  it("MLINE 按顶点斜接参数展开多条平行线", () => {
    const dxf = [
      "0", "SECTION", "2", "ENTITIES",
      "0", "MLINE", "8", "0",
      "2", "STD", "40", "1", "70", "1", "71", "0", "72", "2", "73", "2",
      "11", "0", "21", "0", "31", "0", "12", "1", "22", "0", "32", "0", "13", "0", "23", "1", "33", "0",
      "74", "1", "41", "1", "75", "0",
      "74", "1", "41", "-1", "75", "0",
      "11", "10", "21", "0", "31", "0", "12", "1", "22", "0", "32", "0", "13", "0", "23", "1", "33", "0",
      "74", "1", "41", "1", "75", "0",
      "74", "1", "41", "-1", "75", "0",
      "0", "ENDSEC", "0", "EOF", ""
    ].join("\n");
    const doc = parseDxf(asciiToBuf(dxf), makeCtx("dxf"));
    expect(doc.entityCount).toBe(1);
    expect(doc.shapes).toHaveLength(2);
    expect(doc.shapes[0].bbox).toEqual([0, 1, 10, 1]);
    expect(doc.shapes[1].bbox).toEqual([0, -1, 10, -1]);
  });

  it("LEADER 按引线顶点绘制折线", () => {
    const dxf = [
      "0", "SECTION", "2", "ENTITIES",
      "0", "LEADER", "8", "0",
      "10", "0", "20", "0",
      "10", "5", "20", "0",
      "10", "5", "20", "5",
      "0", "ENDSEC", "0", "EOF", ""
    ].join("\n");
    const doc = parseDxf(asciiToBuf(dxf), makeCtx("dxf"));
    expect(doc.entityCount).toBe(1);
    expect(doc.shapes).toHaveLength(1);
    expect(doc.shapes[0].bbox).toEqual([0, 0, 5, 5]);
  });

  it("POLYLINE 3D 多边形网格按 M/N 行优先展开网格线并支持闭合", () => {
    const makeGrid = (flags: number): ArrayBuffer =>
      asciiToBuf(
        [
          "0", "SECTION", "2", "ENTITIES",
          "0", "POLYLINE", "8", "0",
          "66", "1", "70", String(flags), "71", "2", "72", "2",
          "0", "VERTEX", "8", "0", "10", "0", "20", "0",
          "0", "VERTEX", "8", "0", "10", "10", "20", "0",
          "0", "VERTEX", "8", "0", "10", "0", "20", "5",
          "0", "VERTEX", "8", "0", "10", "10", "20", "5",
          "0", "SEQEND", "8", "0",
          "0", "ENDSEC", "0", "EOF", ""
        ].join("\n")
      );
    const open = parseDxf(makeGrid(16), makeCtx("dxf"));
    expect(open.entityCount).toBe(1);
    expect(open.shapes).toHaveLength(1);
    expect(open.shapes[0].bbox).toEqual([0, 0, 10, 5]);
    expect(open.shapes[0].cmds.map((c) => c.c).join("")).toBe("MLMLMLML");
    const closed = parseDxf(makeGrid(49), makeCtx("dxf"));
    expect(closed.shapes[0].cmds.map((c) => c.c).join("")).toBe("MLZMLZMLZMLZ");
    expect(open.notices).toBeUndefined();
    expect(closed.notices).toBeUndefined();
  });

  it("POLYLINE 多面网格按面记录索引绘制轮廓", () => {
    const dxf = [
      "0", "SECTION", "2", "ENTITIES",
      "0", "POLYLINE", "8", "0",
      "66", "1", "70", "64", "71", "4", "72", "2",
      "0", "VERTEX", "8", "0", "70", "64", "10", "0", "20", "0",
      "0", "VERTEX", "8", "0", "70", "64", "10", "10", "20", "0",
      "0", "VERTEX", "8", "0", "70", "64", "10", "10", "20", "5",
      "0", "VERTEX", "8", "0", "70", "64", "10", "0", "20", "5",
      "0", "VERTEX", "8", "0", "70", "128", "71", "1", "72", "2", "73", "3", "74", "4",
      "0", "VERTEX", "8", "0", "70", "128", "71", "1", "72", "-3", "73", "0", "74", "0",
      "0", "SEQEND", "8", "0",
      "0", "ENDSEC", "0", "EOF", ""
    ].join("\n");
    const doc = parseDxf(asciiToBuf(dxf), makeCtx("dxf"));
    expect(doc.entityCount).toBe(1);
    expect(doc.shapes).toHaveLength(1);
    expect(doc.shapes[0].bbox).toEqual([0, 0, 10, 5]);
    expect(doc.shapes[0].cmds.map((c) => c.c).join("")).toBe("MLLLZMLZ");
    expect(doc.notices).toBeUndefined();
  });

  it("POINT / RAY / XLINE / TOLERANCE 解析", () => {
    const join = (lines: string[]): ArrayBuffer => asciiToBuf(lines.join("\n"));
    const pt = parseDxf(
      join(["0", "SECTION", "2", "ENTITIES", "0", "POINT", "8", "0", "10", "5", "20", "6", "0", "ENDSEC", "0", "EOF", ""]),
      makeCtx("dxf")
    );
    expect(pt.entityCount).toBe(1);
    expect(pt.shapes).toHaveLength(1);
    expect(pt.shapes[0].bbox[0]).toBeCloseTo(4.5, 6);
    expect(pt.shapes[0].bbox[3]).toBeCloseTo(6.5, 6);

    const ray = parseDxf(
      join([
        "0", "SECTION", "2", "ENTITIES",
        "0", "RAY", "8", "0", "10", "2", "20", "3", "11", "1", "21", "0",
        "0", "ENDSEC", "0", "EOF", ""
      ]),
      makeCtx("dxf")
    );
    expect(ray.shapes).toHaveLength(1);
    expect(ray.shapes[0].bbox[0]).toBeCloseTo(2, 6);
    expect(ray.shapes[0].bbox[1]).toBeCloseTo(3, 6);
    expect(ray.shapes[0].bbox[2]).toBeCloseTo(102, 6);

    const xline = parseDxf(
      join([
        "0", "SECTION", "2", "ENTITIES",
        "0", "XLINE", "8", "0", "10", "4", "20", "5", "11", "0", "21", "1",
        "0", "ENDSEC", "0", "EOF", ""
      ]),
      makeCtx("dxf")
    );
    expect(xline.shapes).toHaveLength(1);
    expect(xline.shapes[0].bbox[0]).toBeCloseTo(4, 6);
    expect(xline.shapes[0].bbox[1]).toBeCloseTo(-95, 6);
    expect(xline.shapes[0].bbox[3]).toBeCloseTo(105, 6);

    const tol = parseDxf(
      join([
        "0", "SECTION", "2", "ENTITIES",
        "0", "TOLERANCE", "8", "0", "10", "6", "20", "7", "40", "2.5", "11", "1", "21", "0", "1", "TOL",
        "0", "ENDSEC", "0", "EOF", ""
      ]),
      makeCtx("dxf")
    );
    expect(tol.entityCount).toBe(1);
    expect(tol.texts).toHaveLength(1);
    expect(tol.texts[0].text).toBe("TOL");
    expect(tol.texts[0].x).toBe(6);
    expect(tol.texts[0].y).toBe(7);
    expect(tol.texts[0].height).toBe(2.5);
  });

  it("INSERT 的 ATTRIB 属性文字随块一起绘制并跳过不可见属性", () => {
    const dxf = [
      "0", "SECTION", "2", "BLOCKS",
      "0", "BLOCK", "8", "0", "2", "TAGBLK", "10", "0", "20", "0",
      "0", "LINE", "8", "0", "10", "0", "20", "0", "11", "2", "21", "0",
      "0", "ENDBLK", "8", "0",
      "0", "ENDSEC",
      "0", "SECTION", "2", "ENTITIES",
      "0", "INSERT", "8", "0", "2", "TAGBLK", "10", "10", "20", "10", "66", "1",
      "0", "ATTRIB", "8", "0", "10", "11", "20", "11", "40", "2", "1", "TAGVAL", "70", "0",
      "0", "ATTRIB", "8", "0", "10", "13", "20", "13", "40", "2", "1", "HIDDEN", "70", "1",
      "0", "SEQEND", "8", "0",
      "0", "ENDSEC", "0", "EOF", ""
    ].join("\n");
    const doc = parseDxf(asciiToBuf(dxf), makeCtx("dxf"));
    expect(doc.entityCount).toBe(3);
    expect(doc.shapes).toHaveLength(1);
    expect(doc.shapes[0].bbox).toEqual([10, 10, 12, 10]);
    expect(doc.texts).toHaveLength(1);
    expect(doc.texts[0].text).toBe("TAGVAL");
    expect(doc.texts[0].x).toBe(11);
    expect(doc.texts[0].y).toBe(11);
    expect(doc.texts[0].height).toBe(2);
    expect(doc.notices).toBeUndefined();
  });

  it("MESH 按顶点、面与边列表绘制", () => {
    const dxf = [
      "0", "SECTION", "2", "ENTITIES",
      "0", "MESH", "8", "0",
      "92", "4",
      "10", "0", "20", "0",
      "10", "10", "20", "0",
      "10", "10", "20", "5",
      "10", "0", "20", "5",
      "93", "2",
      "90", "4", "90", "0", "90", "1", "90", "2", "90", "3",
      "90", "3", "90", "0", "90", "1", "90", "2",
      "94", "2",
      "90", "0", "90", "2",
      "0", "ENDSEC", "0", "EOF", ""
    ].join("\n");
    const doc = parseDxf(asciiToBuf(dxf), makeCtx("dxf"));
    expect(doc.entityCount).toBe(1);
    expect(doc.shapes).toHaveLength(1);
    expect(doc.shapes[0].bbox).toEqual([0, 0, 10, 5]);
    expect(doc.shapes[0].cmds.map((c) => c.c).join("")).toBe("MLLLZMLLZML");
    expect(doc.notices).toBeUndefined();
  });

  it("HELIX 按内部样条数据绘制", () => {
    const dxf = [
      "0", "SECTION", "2", "ENTITIES",
      "0", "HELIX", "8", "0",
      "100", "AcDbEntity",
      "100", "AcDbSpline",
      "70", "8", "71", "3", "72", "8", "73", "4", "74", "0",
      "42", "0.0000001", "43", "0.0000001",
      "40", "0", "40", "0", "40", "0", "40", "0", "40", "1", "40", "1", "40", "1", "40", "1",
      "10", "0", "20", "0", "30", "0",
      "10", "1", "20", "1", "30", "0",
      "10", "3", "20", "1", "30", "0",
      "10", "4", "20", "0", "30", "0",
      "100", "AcDbHelix",
      "0", "ENDSEC", "0", "EOF", ""
    ].join("\n");
    const doc = parseDxf(asciiToBuf(dxf), makeCtx("dxf"));
    expect(doc.entityCount).toBe(1);
    expect(doc.shapes).toHaveLength(1);
    expect(doc.shapes[0].cmds.length).toBeGreaterThan(10);
    expect(doc.shapes[0].bbox[0]).toBeCloseTo(0, 3);
    expect(doc.shapes[0].bbox[2]).toBeCloseTo(4, 3);
  });

  it("MULTILEADER 绘制引线折线与多行文字", () => {
    const dxf = [
      "0", "SECTION", "2", "ENTITIES",
      "0", "MULTILEADER", "8", "0",
      "291", "1", "41", "8",
      "300", "CONTEXT_DATA{",
      "40", "1", "10", "0", "20", "0", "41", "3", "140", "1", "145", "1",
      "302", "LEADER{",
      "10", "5", "20", "0", "11", "1", "21", "0", "40", "8", "271", "1",
      "304", "LEADER_LINE{",
      "10", "0", "20", "0",
      "10", "4", "20", "0",
      "305", "}",
      "303", "}",
      "290", "1",
      "12", "6", "22", "0",
      "13", "1", "23", "0",
      "42", "0", "43", "0", "171", "1",
      "11", "0", "21", "0", "31", "1",
      "304", "NOTE",
      "301", "}",
      "0", "ENDSEC", "0", "EOF", ""
    ].join("\n");
    const doc = parseDxf(asciiToBuf(dxf), makeCtx("dxf"));
    expect(doc.entityCount).toBe(1);
    expect(doc.shapes).toHaveLength(1);
    expect(doc.shapes[0].bbox[0]).toBeCloseTo(0, 6);
    expect(doc.shapes[0].bbox[2]).toBeCloseTo(5, 6);
    expect(doc.texts).toHaveLength(1);
    expect(doc.texts[0].text).toBe("NOTE");
    expect(doc.texts[0].x).toBeCloseTo(6, 6);
    expect(doc.texts[0].height).toBeCloseTo(3, 6);
    expect(doc.notices).toBeUndefined();
  });

  it("ACAD_TABLE 优先绘制匿名块，缺块时回退绘制网格与单元格文字", () => {
    const withBlock = [
      "0", "SECTION", "2", "BLOCKS",
      "0", "BLOCK", "8", "0", "2", "*T1", "10", "0", "20", "0",
      "0", "LINE", "8", "0", "10", "0", "20", "0", "11", "4", "21", "2",
      "0", "ENDBLK", "8", "0",
      "0", "ENDSEC",
      "0", "SECTION", "2", "ENTITIES",
      "0", "ACAD_TABLE", "8", "0",
      "100", "AcDbEntity",
      "100", "AcDbBlockReference", "2", "*T1", "10", "100", "20", "50",
      "100", "AcDbTable",
      "91", "1", "92", "1",
      "0", "ENDSEC", "0", "EOF", ""
    ].join("\n");
    const blockDoc = parseDxf(asciiToBuf(withBlock), makeCtx("dxf"));
    expect(blockDoc.entityCount).toBe(2);
    expect(blockDoc.shapes).toHaveLength(1);
    expect(blockDoc.shapes[0].bbox).toEqual([100, 50, 104, 52]);
    expect(blockDoc.notices).toBeUndefined();

    const fallback = [
      "0", "SECTION", "2", "ENTITIES",
      "0", "ACAD_TABLE", "8", "0",
      "100", "AcDbEntity",
      "100", "AcDbBlockReference", "10", "0", "20", "0",
      "100", "AcDbTable",
      "91", "2", "92", "2",
      "141", "5", "141", "5",
      "142", "10", "142", "10",
      "1", "A", "1", "B", "1", "C", "1", "D",
      "0", "ENDSEC", "0", "EOF", ""
    ].join("\n");
    const gridDoc = parseDxf(asciiToBuf(fallback), makeCtx("dxf"));
    expect(gridDoc.entityCount).toBe(1);
    expect(gridDoc.shapes).toHaveLength(1);
    expect(gridDoc.shapes[0].bbox).toEqual([0, -10, 20, 0]);
    expect(gridDoc.texts.map((t) => t.text)).toEqual(["A", "B", "C", "D"]);
    expect(gridDoc.texts[0].x).toBeCloseTo(5, 6);
    expect(gridDoc.texts[0].y).toBeCloseTo(-2.5, 6);
    expect(gridDoc.texts[3].x).toBeCloseTo(15, 6);
    expect(gridDoc.texts[3].y).toBeCloseTo(-7.5, 6);
  });

  it("parseCad 按文件头分发到 DXF", () => {
    const doc = parseCad(asciiToBuf(DXF_SAMPLE), makeCtx());
    expect(doc.format).toBe("dxf");
  });

  it("空文件抛 CORRUPT", () => {
    expectError(() => parseDxf(new ArrayBuffer(0), makeCtx("dxf")), "CORRUPT");
  });
});
