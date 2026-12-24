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

  it("parseCad 按文件头分发到 DXF", () => {
    const doc = parseCad(asciiToBuf(DXF_SAMPLE), makeCtx());
    expect(doc.format).toBe("dxf");
  });

  it("空文件抛 CORRUPT", () => {
    expectError(() => parseDxf(new ArrayBuffer(0), makeCtx("dxf")), "CORRUPT");
  });
});
