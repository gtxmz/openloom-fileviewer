import { describe, expect, it } from "vitest";
import { deflateSync as zlibCompress } from "fflate";
import { OpenLoomFileViewerError, resolveLimits, type ParseContext } from "@open-loom.com/fileviewer-core";
import { PLUGIN_FORMATS, detectDicom, parseDicom } from "../parse";
import type { DicomDoc } from "../model";

const TS_IMPLICIT_LE = "1.2.840.10008.1.2";
const TS_EXPLICIT_LE = "1.2.840.10008.1.2.1";
const TS_EXPLICIT_BE = "1.2.840.10008.1.2.2";
const TS_DEFLATED = "1.2.840.10008.1.2.1.99";
const TS_RLE = "1.2.840.10008.1.2.5";
const TS_JPEG_BASELINE = "1.2.840.10008.1.2.4.50";
const TS_JPEG2000 = "1.2.840.10008.1.2.4.90";

function toBuf(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function ascii(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

function utf8(s: string): Uint8Array {
  const enc = new TextEncoder();
  return enc.encode(s);
}

function le16(n: number): Uint8Array {
  return Uint8Array.from([n & 0xff, (n >> 8) & 0xff]);
}

function be16(n: number): Uint8Array {
  return Uint8Array.from([(n >> 8) & 0xff, n & 0xff]);
}

function uint32(n: number, bigEndian = false): Uint8Array {
  const out = new Uint8Array(4);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, n, !bigEndian);
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

const LONG_VRS: Record<string, boolean> = {
  OB: true,
  OD: true,
  OF: true,
  OL: true,
  OW: true,
  SQ: true,
  UC: true,
  UN: true,
  UR: true,
  UT: true
};

function expElem(group: number, element: number, vr: string, data: Uint8Array, bigEndian = false): Uint8Array {
  const tag = bigEndian
    ? concat([be16(group), be16(element)])
    : concat([le16(group), le16(element)]);
  const vrBytes = Uint8Array.from([vr.charCodeAt(0), vr.charCodeAt(1)]);
  if (LONG_VRS[vr]) {
    return concat([tag, vrBytes, new Uint8Array(2), uint32(data.length, bigEndian), data]);
  }
  const len = bigEndian ? be16(data.length) : le16(data.length);
  return concat([tag, vrBytes, len, data]);
}

function impElem(group: number, element: number, data: Uint8Array): Uint8Array {
  return concat([le16(group), le16(element), uint32(data.length), data]);
}

interface ElemSpec {
  group: number;
  element: number;
  vr: string;
  data: Uint8Array;
}

function dataset(explicit: boolean, bigEndian: boolean, items: ElemSpec[]): Uint8Array {
  return concat(
    items.map(it => (explicit ? expElem(it.group, it.element, it.vr, it.data, bigEndian) : impElem(it.group, it.element, it.data)))
  );
}

function us(n: number, bigEndian = false): Uint8Array {
  return bigEndian ? be16(n) : le16(n);
}

function buildDicom(ds: Uint8Array, ts = TS_EXPLICIT_LE, deflate = false): Uint8Array {
  const preamble = new Uint8Array(132);
  preamble[128] = 0x44;
  preamble[129] = 0x49;
  preamble[130] = 0x43;
  preamble[131] = 0x4d;
  const tsBytes = concat([ascii(ts), new Uint8Array(1)]);
  const tsElem = expElem(0x0002, 0x0010, "UI", tsBytes);
  const groupLen = expElem(0x0002, 0x0000, "UL", uint32(tsElem.length));
  const meta = concat([groupLen, tsElem]);
  return concat([preamble, meta, deflate ? zlibCompress(ds) : ds]);
}

function item(group: number, element: number, data: Uint8Array): Uint8Array {
  return concat([le16(group), le16(element), uint32(data.length), data]);
}

function encapsulatedPixel(fragments: Uint8Array[], bot: number[] = []): Uint8Array {
  const botBytes = new Uint8Array(bot.length * 4);
  for (let i = 0; i < bot.length; i++) botBytes.set(uint32(bot[i]), i * 4);
  const parts: Uint8Array[] = [];
  parts.push(item(0xfffe, 0xe000, botBytes));
  for (const f of fragments) parts.push(item(0xfffe, 0xe000, f));
  parts.push(concat([le16(0xfffe), le16(0xe0dd), uint32(0)]));
  return concat(parts);
}

function undefinedExplicitElem(group: number, element: number, vr: string): Uint8Array {
  return concat([
    le16(group),
    le16(element),
    Uint8Array.from([vr.charCodeAt(0), vr.charCodeAt(1)]),
    new Uint8Array(2),
    Uint8Array.from([0xff, 0xff, 0xff, 0xff])
  ]);
}

function makeCtx(format?: string, warnings: string[] = []): ParseContext {
  return {
    format,
    limits: resolveLimits(),
    warn: code => {
      warnings.push(code);
    },
    progress: () => {},
    isAborted: () => false,
    throwIfAborted: () => {}
  };
}

function parseBuf(buf: Uint8Array, warnings: string[] = []): DicomDoc {
  return parseDicom(toBuf(buf), makeCtx("dcm", warnings));
}

function expectCorrupt(buf: Uint8Array): void {
  let caught: unknown = null;
  try {
    parseBuf(buf);
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(OpenLoomFileViewerError);
  expect((caught as OpenLoomFileViewerError).code).toBe("CORRUPT");
}

/** 2×2 8-bit 灰度图像（Explicit LE），pixel 按行优先 */
function gray8Elements(pixels: number[], frames = 1, rows = 2, cols = 2, extra: ElemSpec[] = []): ElemSpec[] {
  return [
    { group: 0x0008, element: 0x0005, vr: "CS", data: ascii("ISO_IR 192") },
    { group: 0x0008, element: 0x0060, vr: "CS", data: ascii("CT") },
    { group: 0x0010, element: 0x0010, vr: "PN", data: utf8("张三") },
    { group: 0x0028, element: 0x0002, vr: "US", data: us(1) },
    { group: 0x0028, element: 0x0004, vr: "CS", data: ascii("MONOCHROME2") },
    ...(frames > 1 ? [{ group: 0x0028, element: 0x0008, vr: "IS", data: ascii(String(frames)) }] : []),
    { group: 0x0028, element: 0x0010, vr: "US", data: us(rows) },
    { group: 0x0028, element: 0x0011, vr: "US", data: us(cols) },
    { group: 0x0028, element: 0x0100, vr: "US", data: us(8) },
    { group: 0x0028, element: 0x0101, vr: "US", data: us(8) },
    { group: 0x0028, element: 0x0103, vr: "US", data: us(0) },
    { group: 0x0028, element: 0x1050, vr: "DS", data: ascii("128") },
    { group: 0x0028, element: 0x1051, vr: "DS", data: ascii("256") },
    ...extra,
    { group: 0x7fe0, element: 0x0010, vr: "OW", data: Uint8Array.from(pixels) }
  ];
}

function rlePackBitsLiteral(bytes: number[]): Uint8Array {
  return Uint8Array.from([bytes.length - 1, ...bytes]);
}

function rleSegmentHeader(numSegments: number, offsets: number[]): Uint8Array {
  const header = new Uint8Array(64);
  const dv = new DataView(header.buffer);
  dv.setUint32(0, numSegments, true);
  for (let i = 0; i < offsets.length; i++) dv.setUint32(4 + i * 4, offsets[i], true);
  return header;
}

describe("dicom detect", () => {
  it("导出格式列表", () => {
    expect(PLUGIN_FORMATS).toEqual(["dcm", "dicom"]);
  });

  it("按 DICM 魔数识别（100），扩展名兜底（1），否则 0", () => {
    const good = new Uint8Array(132);
    good[128] = 0x44;
    good[129] = 0x49;
    good[130] = 0x43;
    good[131] = 0x4d;
    expect(detectDicom(toBuf(good))).toBe(100);
    const bad = new Uint8Array(132);
    expect(detectDicom(toBuf(bad))).toBe(0);
    expect(detectDicom(toBuf(bad), { ext: "dcm" })).toBe(1);
    expect(detectDicom(toBuf(bad), { ext: "dicom" })).toBe(1);
    expect(detectDicom(toBuf(bad), { ext: "txt" })).toBe(0);
    expect(detectDicom(new Uint8Array(0))).toBe(0);
  });
});

describe("DICOM 解析", () => {
  it("Explicit VR LE 未压缩 8 位灰度", () => {
    const warnings: string[] = [];
    const ds = dataset(true, false, gray8Elements([0, 64, 128, 255]));
    const doc = parseBuf(buildDicom(ds), warnings);
    expect(warnings).toHaveLength(0);
    expect(doc.format).toBe("dicom");
    expect(doc.width).toBe(2);
    expect(doc.height).toBe(2);
    expect(doc.frames).toBe(1);
    expect(doc.totalFrames).toBe(1);
    expect(doc.samplesPerPixel).toBe(1);
    expect(doc.photometric).toBe("MONOCHROME2");
    expect(doc.bitsAllocated).toBe(8);
    expect(doc.bitsStored).toBe(8);
    expect(doc.pixelRepresentation).toBe(0);
    expect(doc.transferSyntax).toBe(TS_EXPLICIT_LE);
    expect(doc.windowCenter).toBe(128);
    expect(doc.windowWidth).toBe(256);
    expect(doc.rescaleSlope).toBe(1);
    expect(doc.rescaleIntercept).toBe(0);
    expect(doc.source).not.toBeNull();
    expect(doc.source!.kind).toBe("raw");
    if (doc.source!.kind === "raw") {
      expect(Array.from(doc.source!.data)).toEqual([0, 64, 128, 255]);
      expect(doc.source!.bytesPerSample).toBe(1);
    }
    // 中文 UTF-8 姓名 + 标签字典名称
    const nameTag = doc.tags.find(t => t.tag === "0010,0010")!;
    expect(nameTag.value).toBe("张三");
    expect(nameTag.name).toBe("患者姓名");
    expect(nameTag.vr).toBe("PN");
    const modal = doc.tags.find(t => t.tag === "0008,0060")!;
    expect(modal.value).toBe("CT");
    expect(modal.name).toBe("模态");
  });

  it("Implicit VR LE 解析（VR 由字典推断）", () => {
    const warnings: string[] = [];
    const ds = dataset(false, false, gray8Elements([10, 20, 30, 40]));
    const doc = parseBuf(buildDicom(ds, TS_IMPLICIT_LE), warnings);
    expect(warnings).toHaveLength(0);
    expect(doc.width).toBe(2);
    expect(doc.height).toBe(2);
    expect(doc.bitsAllocated).toBe(8);
    expect(doc.windowCenter).toBe(128);
    expect(doc.tags.find(t => t.tag === "0010,0010")!.value).toBe("张三");
    if (doc.source!.kind === "raw") expect(Array.from(doc.source!.data)).toEqual([10, 20, 30, 40]);
  });

  it("Explicit VR Big Endian 16 位像素字节序转换为小端", () => {
    const warnings: string[] = [];
    const items: ElemSpec[] = [
      { group: 0x0028, element: 0x0002, vr: "US", data: us(1, true) },
      { group: 0x0028, element: 0x0004, vr: "CS", data: ascii("MONOCHROME2") },
      { group: 0x0028, element: 0x0010, vr: "US", data: us(1, true) },
      { group: 0x0028, element: 0x0011, vr: "US", data: us(2, true) },
      { group: 0x0028, element: 0x0100, vr: "US", data: us(16, true) },
      { group: 0x0028, element: 0x0101, vr: "US", data: us(12, true) },
      { group: 0x0028, element: 0x0103, vr: "US", data: us(0, true) },
      // 像素 0x0102、0x0304（BE 存储）
      { group: 0x7fe0, element: 0x0010, vr: "OW", data: Uint8Array.from([0x01, 0x02, 0x03, 0x04]) }
    ];
    const ds = dataset(true, true, items);
    const doc = parseBuf(buildDicom(ds, TS_EXPLICIT_BE), warnings);
    expect(warnings).toHaveLength(0);
    expect(doc.width).toBe(2);
    expect(doc.height).toBe(1);
    expect(doc.bitsAllocated).toBe(16);
    expect(doc.bitsStored).toBe(12);
    if (doc.source!.kind === "raw") {
      expect(doc.source!.bytesPerSample).toBe(2);
      // 小端输出：0x0102 -> [0x02,0x01]，0x0304 -> [0x04,0x03]
      expect(Array.from(doc.source!.data)).toEqual([0x02, 0x01, 0x04, 0x03]);
    }
  });

  it("Deflated 传输语法解压后解析", () => {
    const warnings: string[] = [];
    const ds = dataset(true, false, gray8Elements([5, 6, 7, 8]));
    const doc = parseBuf(buildDicom(ds, TS_DEFLATED, true), warnings);
    expect(warnings).toHaveLength(0);
    expect(doc.width).toBe(2);
    expect(doc.transferSyntaxName).toBe("Deflated Explicit VR Little Endian");
    if (doc.source!.kind === "raw") expect(Array.from(doc.source!.data)).toEqual([5, 6, 7, 8]);
  });

  it("RLE Lossless 8 位解码", () => {
    const warnings: string[] = [];
    const rle = concat([rleSegmentHeader(1, [64]), rlePackBitsLiteral([10, 20, 30, 40])]);
    const items: ElemSpec[] = [
      { group: 0x0028, element: 0x0002, vr: "US", data: us(1) },
      { group: 0x0028, element: 0x0004, vr: "CS", data: ascii("MONOCHROME2") },
      { group: 0x0028, element: 0x0010, vr: "US", data: us(2) },
      { group: 0x0028, element: 0x0011, vr: "US", data: us(2) },
      { group: 0x0028, element: 0x0100, vr: "US", data: us(8) },
      { group: 0x0028, element: 0x0101, vr: "US", data: us(8) },
      { group: 0x0028, element: 0x0103, vr: "US", data: us(0) }
    ];
    const head = dataset(true, false, items);
    const pixelElem = concat([undefinedExplicitElem(0x7fe0, 0x0010, "OB"), encapsulatedPixel([rle])]);
    const doc = parseBuf(buildDicom(concat([head, pixelElem]), TS_RLE), warnings);
    expect(warnings).toHaveLength(0);
    expect(doc.source!.kind).toBe("raw");
    if (doc.source!.kind === "raw") expect(Array.from(doc.source!.data)).toEqual([10, 20, 30, 40]);
  });

  it("RLE Lossless 16 位双平面解码", () => {
    const warnings: string[] = [];
    // 像素 [0x0102, 0x0304]：高字节段 [1,3]，低字节段 [2,4]
    const seg0 = rlePackBitsLiteral([1, 3]);
    const seg1 = rlePackBitsLiteral([2, 4]);
    const rle = concat([rleSegmentHeader(2, [64, 64 + seg0.length]), seg0, seg1]);
    const items: ElemSpec[] = [
      { group: 0x0028, element: 0x0002, vr: "US", data: us(1) },
      { group: 0x0028, element: 0x0004, vr: "CS", data: ascii("MONOCHROME2") },
      { group: 0x0028, element: 0x0010, vr: "US", data: us(1) },
      { group: 0x0028, element: 0x0011, vr: "US", data: us(2) },
      { group: 0x0028, element: 0x0100, vr: "US", data: us(16) },
      { group: 0x0028, element: 0x0101, vr: "US", data: us(16) },
      { group: 0x0028, element: 0x0103, vr: "US", data: us(0) }
    ];
    const head = dataset(true, false, items);
    const pixelElem = concat([undefinedExplicitElem(0x7fe0, 0x0010, "OB"), encapsulatedPixel([rle])]);
    const doc = parseBuf(buildDicom(concat([head, pixelElem]), TS_RLE), warnings);
    expect(warnings).toHaveLength(0);
    expect(doc.bitsAllocated).toBe(16);
    if (doc.source!.kind === "raw") {
      expect(doc.source!.bytesPerSample).toBe(2);
      expect(Array.from(doc.source!.data)).toEqual([0x02, 0x01, 0x04, 0x03]);
    }
  });

  it("封装 JPEG Baseline 帧切片", () => {
    const warnings: string[] = [];
    const jpeg1 = Uint8Array.from([0xff, 0xd8, 1, 2, 0xff, 0xd9]);
    const jpeg2 = Uint8Array.from([0xff, 0xd8, 3, 4, 0xff, 0xd9]);
    const items: ElemSpec[] = [
      { group: 0x0028, element: 0x0002, vr: "US", data: us(1) },
      { group: 0x0028, element: 0x0004, vr: "CS", data: ascii("MONOCHROME2") },
      { group: 0x0028, element: 0x0008, vr: "IS", data: ascii("2") },
      { group: 0x0028, element: 0x0010, vr: "US", data: us(2) },
      { group: 0x0028, element: 0x0011, vr: "US", data: us(2) },
      { group: 0x0028, element: 0x0100, vr: "US", data: us(8) },
      { group: 0x0028, element: 0x0101, vr: "US", data: us(8) },
      { group: 0x0028, element: 0x0103, vr: "US", data: us(0) }
    ];
    const head = dataset(true, false, items);
    const pixelElem = concat([undefinedExplicitElem(0x7fe0, 0x0010, "OB"), encapsulatedPixel([jpeg1, jpeg2])]);
    const doc = parseBuf(buildDicom(concat([head, pixelElem]), TS_JPEG_BASELINE), warnings);
    expect(warnings).toHaveLength(0);
    expect(doc.frames).toBe(2);
    expect(doc.source!.kind).toBe("jpeg");
    if (doc.source!.kind === "jpeg") {
      expect(doc.source!.frames).toHaveLength(2);
      expect(Array.from(doc.source!.frames[0])).toEqual(Array.from(jpeg1));
      expect(Array.from(doc.source!.frames[1])).toEqual(Array.from(jpeg2));
    }
  });

  it("不支持的传输语法告警并保留元数据", () => {
    const warnings: string[] = [];
    const ds = dataset(true, false, gray8Elements([1, 2, 3, 4]));
    const doc = parseBuf(buildDicom(ds, TS_JPEG2000), warnings);
    expect(warnings).toContain("dicom.transfer");
    expect(doc.source).toBeNull();
    expect(doc.tags.find(t => t.tag === "0010,0010")!.value).toBe("张三");
    expect(doc.transferSyntax).toBe(TS_JPEG2000);
  });

  it("缺少像素数据时告警 dicom.pixel", () => {
    const warnings: string[] = [];
    const items: ElemSpec[] = [
      { group: 0x0028, element: 0x0010, vr: "US", data: us(2) },
      { group: 0x0028, element: 0x0011, vr: "US", data: us(2) }
    ];
    const doc = parseBuf(buildDicom(dataset(true, false, items)), warnings);
    expect(warnings).toContain("dicom.pixel");
    expect(doc.source).toBeNull();
    expect(doc.frames).toBe(0);
  });

  it("未定义长度序列内含未定义长度 item 时不误吞后续像素数据", () => {
    const warnings: string[] = [];
    const innerItem = concat([
      le16(0xfffe),
      le16(0xe000),
      uint32(0xffffffff),
      expElem(0x0028, 0x3002, "US", us(0)),
      le16(0xfffe),
      le16(0xe00d),
      uint32(0)
    ]);
    const seq = concat([
      undefinedExplicitElem(0x0028, 0x3010, "SQ"),
      innerItem,
      le16(0xfffe),
      le16(0xe0dd),
      uint32(0)
    ]);
    const base = gray8Elements([]);
    const ds = concat([
      dataset(true, false, base.slice(0, -1)),
      seq,
      expElem(0x7fe0, 0x0010, "OW", Uint8Array.from([1, 2, 3, 4]))
    ]);
    const doc = parseBuf(buildDicom(ds), warnings);
    expect(warnings).toHaveLength(0);
    expect(doc.source!.kind).toBe("raw");
    if (doc.source!.kind === "raw") expect(Array.from(doc.source!.data)).toEqual([1, 2, 3, 4]);
    expect(doc.tags.find(t => t.tag === "0028,3010")!.value).toBe("（序列，已跳过）");
  });

  it("帧数超过上限时截断并告警 dicom.limit", () => {
    const warnings: string[] = [];
    const pixels: number[] = [];
    for (let i = 0; i < 300; i++) pixels.push(i % 256);
    const ds = dataset(true, false, gray8Elements(pixels, 300, 1, 1));
    const doc = parseBuf(buildDicom(ds), warnings);
    expect(warnings).toContain("dicom.limit");
    expect(doc.totalFrames).toBe(300);
    expect(doc.frames).toBe(256);
    if (doc.source!.kind === "raw") expect(doc.source!.data.length).toBe(256);
  });

  it("多帧数据：帧数按像素数据换算", () => {
    const warnings: string[] = [];
    const ds = dataset(true, false, gray8Elements([1, 2, 3, 4, 5, 6, 7, 8], 2, 2, 2));
    const doc = parseBuf(buildDicom(ds), warnings);
    expect(warnings).toHaveLength(0);
    expect(doc.totalFrames).toBe(2);
    expect(doc.frames).toBe(2);
  });

  it("损坏或空数据抛 CORRUPT", () => {
    expectCorrupt(new Uint8Array(0));
    expectCorrupt(new Uint8Array(200));
    const noMagic = new Uint8Array(140);
    expectCorrupt(noMagic);
  });
});
