import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, OpenLoomFileViewerError, type ParseContext } from "@open-loom.com/fileviewer-core";
import { buildCfb } from "../../../../test-utils/cfb-writer";
import { detectSheet, parseWorkbook } from "../parse";
import { evaluateConditionalFormatting } from "../conditional";
import { resolveDvList } from "../formula";
import { parseEscherBlips, parseEscherDrawing, type XlsDrawingMetrics } from "../xls/records";

function createTestCtx(): ParseContext {
  return {
    limits: DEFAULT_LIMITS,
    warn: () => {},
    progress: () => {},
    isAborted: () => false,
    throwIfAborted: () => {}
  };
}

function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  const out = new ArrayBuffer(u8.byteLength);
  new Uint8Array(out).set(u8);
  return out;
}

const u16 = (v: number): number[] => [v & 0xff, (v >> 8) & 0xff];
const u32 = (v: number): number[] => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff];
const f64 = (v: number): number[] => {
  const b = new ArrayBuffer(8);
  new DataView(b).setFloat64(0, v, true);
  return Array.from(new Uint8Array(b));
};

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

function rec(id: number, data: number[] | Uint8Array): Uint8Array {
  const d = data instanceof Uint8Array ? data : Uint8Array.from(data);
  const out = new Uint8Array(4 + d.length);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, id, true);
  dv.setUint16(2, d.length, true);
  out.set(d, 4);
  return out;
}

/** BIFF8 XLUnicodeString：cch(2) + flags(1) + 字符（统一用 UTF-16LE） */
function biff8String(s: string): number[] {
  const codes = Array.from(s).map(ch => ch.charCodeAt(0));
  return [...u16(codes.length), 1, ...codes.flatMap(c => u16(c))];
}

/** 短串（BOUNDSHEET / 字体名）：cch(1) + flags(1) + 字符 */
function shortBiff8String(s: string): number[] {
  const codes = Array.from(s).map(ch => ch.charCodeAt(0));
  return [codes.length, 1, ...codes.flatMap(c => u16(c))];
}

function bof(dt: number): number[] {
  // vers=0x0600 (BIFF8), dt, rupBuild, rupYear, bfh, sfo
  return [...u16(0x0600), ...u16(dt), ...u16(0x0db2), ...u16(0x07cd), ...u32(0), ...u32(0)];
}

function fontRec(heightTwips: number, opts: { bold?: boolean; italic?: boolean; underline?: boolean; colorIdx?: number; name: string }): number[] {
  const grbit = (opts.bold ? 1 : 0) | (opts.italic ? 2 : 0);
  const bls = opts.bold ? 700 : 400;
  const uls = opts.underline ? 1 : 0;
  const icv = opts.colorIdx ?? 0x7fff;
  return [
    ...u16(heightTwips),
    ...u16(grbit),
    ...u16(icv),
    ...u16(bls),
    ...u16(0), // sss
    uls,
    2, // bFamily
    1, // bCharSet
    0, // reserved
    ...shortBiff8String(opts.name)
  ];
}

function xfRec(fontId: number, numFmtId: number, alignByte = 0, rotation = 0, indent = 0): number[] {
  const b = new Array(20).fill(0);
  b[0] = fontId & 0xff;
  b[1] = (fontId >> 8) & 0xff;
  b[2] = numFmtId & 0xff;
  b[3] = (numFmtId >> 8) & 0xff;
  b[6] = alignByte;
  b[7] = rotation;
  b[8] = indent;
  return b;
}

function buildSheet1(): Uint8Array {
  const labelSst = (row: number, col: number, xf: number, isst: number): Uint8Array =>
    rec(0x00fd, [...u16(row), ...u16(col), ...u16(xf), ...u32(isst)]);
  const numberRec = (row: number, col: number, xf: number, val: number): Uint8Array =>
    rec(0x0203, [...u16(row), ...u16(col), ...u16(xf), ...f64(val)]);
  const rkRec = (row: number, col: number, xf: number, rk: number): Uint8Array =>
    rec(0x027e, [...u16(row), ...u16(col), ...u16(xf), ...u32(rk)]);
  const boolErr = (row: number, col: number, xf: number, val: number, isErr: number): Uint8Array =>
    rec(0x0205, [...u16(row), ...u16(col), ...u16(xf), val, isErr, 0, 0]);

  // 行 6 隐藏且高 30pt
  const row6 = rec(0x0208, [...u16(6), ...u16(0), ...u16(0), ...u16(450), ...u16(0x00c9), ...u16(0), ...u16(0x20), ...u16(0), ...u16(0)]);

  // col 2 宽 20 字符；col 3 隐藏
  const colInfo2 = rec(0x007d, [...u16(2), ...u16(2), ...u16(20 * 256), ...u16(0), ...u16(0), ...u16(0)]);
  const colInfo3 = rec(0x007d, [...u16(3), ...u16(3), ...u16(10 * 256), ...u16(0), ...u16(1), ...u16(0)]);

  const mulRk = rec(0x00bd, [
    ...u16(2), ...u16(0),
    ...u16(0), ...u32((7 << 2) | 2),
    ...u16(0), ...u32((8 << 2) | 2),
    ...u16(1)
  ]);

  // FORMULA：数值结果 3.14159
  const formulaNum = rec(0x0006, [
    ...u16(4), ...u16(1), ...u16(3),
    ...f64(3.14159),
    ...u16(0), ...u32(0), ...u16(0)
  ]);
  // FORMULA：字符串结果（结果区全 0xFF 标记，kind=0 → 值在 STRING 记录）
  const formulaStr = rec(0x0006, [
    ...u16(5), ...u16(0), ...u16(0),
    0, 0, 0, 0, 0, 0, 0xff, 0xff,
    ...u16(0), ...u32(0), ...u16(0)
  ]);
  const stringRec = rec(0x0207, biff8String("公式文本"));

  const merged = rec(0x00e5, [...u16(1), ...u16(0), ...u16(0), ...u16(1), ...u16(2)]);

  return concat([
    rec(0x0809, bof(0x0010)),
    labelSst(0, 0, 1, 0), // A1 名称（样式 1）
    labelSst(0, 1, 0, 1), // B1 Apple
    numberRec(1, 0, 3, 1234.5), // A2 1234.50
    rkRec(1, 1, 0, (42 << 2) | 2), // B2 42
    rkRec(1, 2, 0, (1234 << 2) | 3), // C2 12.34（/100）
    mulRk, // A3=7 B3=8
    rec(0x0203, [...u16(2), ...u16(3), ...u16(2), ...f64(45000)]), // D3 日期
    rec(0x0204, [...u16(3), ...u16(0), ...u16(0), ...biff8String("旧格式文本")]), // A4
    boolErr(3, 1, 0, 1, 0), // B4 TRUE
    boolErr(4, 0, 0, 0x07, 1), // A5 #DIV/0!
    formulaNum, // B5 3.14
    formulaStr, // A6（值在 STRING 记录）
    stringRec,
    labelSst(5, 1, 0, 3), // B6 Hello
    numberRec(6, 0, 0, 100), // A7 100（隐藏行）
    row6,
    colInfo2,
    colInfo3,
    merged,
    rec(0x000a, [])
  ]);
}

function buildSheet2(): Uint8Array {
  const labelSst = rec(0x00fd, [...u16(0), ...u16(0), ...u16(0), ...u32(2)]);
  return concat([rec(0x0809, bof(0x0010)), labelSst, rec(0x000a, [])]);
}

function buildWorkbookStream(): Uint8Array {
  const sheet1 = buildSheet1();
  const sheet2 = buildSheet2();

  // SST 分两块（CONTINUE）：在 "世界" 的字符中间切断
  const sstHead = [...u32(5), ...u32(4)]; // 总引用数 / 唯一字符串数
  const s0 = [...u16(2), 1, ...u16(0x540d), ...u16(0x79f0)]; // "名称" UTF-16
  const s1 = [...u16(5), 0, 0x41, 0x70, 0x70, 0x6c, 0x65]; // "Apple" 压缩
  const s2Part1 = [...u16(2), 1, ...u16(0x4e16)]; // "世" 前半（"世界"）
  const s2Part2 = [1, ...u16(0x754c)]; // CONTINUE 首字节 grbit=1 + "界"
  const s3 = [...u16(5), 0, 0x48, 0x65, 0x6c, 0x6c, 0x6f]; // "Hello"
  const sstChunk1 = concat([
    Uint8Array.from(sstHead),
    Uint8Array.from(s0),
    Uint8Array.from(s1),
    Uint8Array.from(s2Part1)
  ]);
  const sstChunk2 = concat([Uint8Array.from(s2Part2), Uint8Array.from(s3)]);

  const font0 = rec(0x0031, fontRec(220, { name: "Calibri" }));
  const font1 = rec(0x0031, fontRec(280, { bold: true, underline: true, colorIdx: 10, name: "微软雅黑" }));
  const formatDate = rec(0x041e, [...u16(164), ...biff8String("yyyy-mm-dd")]);
  const xfs = [
    rec(0x00e0, xfRec(0, 0)),
    rec(0x00e0, xfRec(1, 0, 2 | 8 | 16)), // 水平居中 + 自动换行 + 垂直居中
    rec(0x00e0, xfRec(0, 164)),
    rec(0x00e0, xfRec(0, 2))
  ];

  // BOUNDSHEET 偏移字段先填 0，稍后回填
  const boundSheetName = (name: string): number[] => {
    const codes = Array.from(name).map(ch => ch.charCodeAt(0));
    const allAscii = codes.every(c => c < 0x80);
    if (allAscii) {
      return [...u32(0), 0, 0, codes.length, 0, ...codes];
    }
    return [...u32(0), 0, 0, codes.length, 1, ...codes.flatMap(c => u16(c))];
  };

  const bound1 = rec(0x0085, boundSheetName("数据"));
  const bound2 = rec(0x0085, boundSheetName("第二页"));

  const records: Uint8Array[] = [
    rec(0x0809, bof(0x0005)),
    rec(0x0042, u16(1200)),
    rec(0x0022, u16(0)),
    font0,
    font1,
    formatDate,
    ...xfs,
    rec(0x00fc, sstChunk1),
    rec(0x003c, sstChunk2),
    bound1,
    bound2,
    rec(0x000a, [])
  ];

  let globalsLen = 0;
  for (const r of records) globalsLen += r.length;
  const off1 = globalsLen;
  const off2 = globalsLen + sheet1.length;

  // 回填 BOUNDSHEET 偏移（记录头 4 字节 + 数据首 4 字节）
  const b1 = bound1.slice();
  const b2 = bound2.slice();
  new DataView(b1.buffer).setUint32(4, off1, true);
  new DataView(b2.buffer).setUint32(4, off2, true);
  records[records.indexOf(bound1)] = b1;
  records[records.indexOf(bound2)] = b2;

  return concat([...records, sheet1, sheet2]);
}

function utf16Codes(s: string): number[] {
  return Array.from(s).flatMap(ch => u16(ch.charCodeAt(0)));
}

function xfBytes(o: {
  fontId?: number;
  numFmtId?: number;
  isStyle?: boolean;
  parentIdx?: number;
  alignH?: number;
  alignV?: number;
  wrap?: boolean;
  rot?: number;
  indent?: number;
  attr?: number;
  borders?: {
    left?: [number, number];
    right?: [number, number];
    top?: [number, number];
    bottom?: [number, number];
  };
  fls?: number;
  fg?: number;
  bg?: number;
}): number[] {
  const b = new Array(20).fill(0);
  const w16 = (v: number, off: number): void => {
    b[off] = v & 0xff;
    b[off + 1] = (v >> 8) & 0xff;
  };
  const w32 = (v: number, off: number): void => {
    b[off] = v & 0xff;
    b[off + 1] = (v >> 8) & 0xff;
    b[off + 2] = (v >> 16) & 0xff;
    b[off + 3] = (v >>> 24) & 0xff;
  };
  w16(o.fontId ?? 0, 0);
  w16(o.numFmtId ?? 0, 2);
  w16((o.isStyle ? 0x04 : 0) | ((o.parentIdx ?? 0) << 4), 4);
  b[6] = (o.alignH ?? 0) | ((o.alignV ?? 0) << 4) | (o.wrap ? 0x08 : 0);
  b[7] = o.rot ?? 0;
  b[8] = o.indent ?? 0;
  b[9] = o.attr ?? 0;
  const L = o.borders?.left;
  const R = o.borders?.right;
  const T = o.borders?.top;
  const B = o.borders?.bottom;
  b[10] = (L?.[0] ?? 0) | ((R?.[0] ?? 0) << 4);
  b[11] = (T?.[0] ?? 0) | ((B?.[0] ?? 0) << 4);
  w16((L?.[1] ?? 0) | ((R?.[1] ?? 0) << 7), 12);
  w32(((T?.[1] ?? 0) | ((B?.[1] ?? 0) << 7) | ((o.fls ?? 0) << 26)) >>> 0, 14);
  w16((o.fg ?? 0) | ((o.bg ?? 0) << 7), 18);
  return b;
}

function escherRec(ver: number, instance: number, type: number, data: number[]): number[] {
  return [...u16(ver | (instance << 4)), ...u16(type), ...u32(data.length), ...data];
}

const PNG_MOCK = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x11, 0x22, 0x33, 0x44];

function buildAdvancedStream(): Uint8Array {
  // ── 样式 ──
  const xf0 = xfBytes({}); // 默认
  // XF1：居中/居中/换行/旋转45，纯色填充 #FF0000（icv 10）
  const xf1 = xfBytes({
    alignH: 2,
    alignV: 1,
    wrap: true,
    rot: 45,
    attr: 0x5c,
    fls: 1,
    fg: 10,
    bg: 0x41
  });
  // XF2：左 thin 红 + 上 medium 黄，深网格图案（fls=9）fg 红 bg 白
  const xf2 = xfBytes({
    attr: 0x7c,
    borders: { left: [1, 10], top: [2, 13] },
    fls: 9,
    fg: 10,
    bg: 0x41
  });
  // XF3：样式 XF（isStyle），纯色填充黄 #FFFF00（icv 13）+ 下 double + 居中
  const xf3 = xfBytes({
    isStyle: true,
    alignH: 2,
    attr: 0x5c,
    borders: { bottom: [6, 10] },
    fls: 1,
    fg: 13,
    bg: 0x41
  });
  // XF4：单元格 XF，parentIdx=3，apply 全为 0 → 继承 XF3
  const xf4 = xfBytes({ parentIdx: 3 });

  // ── 全局 Escher：BStoreContainer 含 1 张 PNG ──
  const blipBody = [...new Array(16).fill(0), 0xff, ...PNG_MOCK];
  const bse = escherRec(2, 0, 0xf007, [...new Array(36).fill(0), ...escherRec(0, 0, 0xf01e, blipBody)]);
  const bstore = escherRec(0xf, 1, 0xf001, bse);
  const dgg = escherRec(0xf, 0, 0xf000, bstore);

  // ── 工作表 Escher：一个带图片的 SpContainer（锚定 A1:B5） ──
  const sp = escherRec(2, 0, 0xf00a, [...u32(1), ...u32(0)]);
  const fopt = escherRec(3, 1, 0xf00b, [...u16(0x0104), ...u32(1)]);
  const anchor = escherRec(0, 0, 0xf010, [
    ...u16(0), // flag
    ...u16(0), ...u16(0), // col1=0, dx1=0
    ...u16(0), ...u16(0), // row1=0, dy1=0
    ...u16(1), ...u16(0), // col2=1, dx2=0
    ...u16(4), ...u16(0) // row2=4, dy2=0
  ]);
  const spContainer = escherRec(0xf, 0, 0xf004, [...sp, ...fopt, ...anchor]);
  const spgr = escherRec(2, 1, 0xf009, new Array(16).fill(0));
  const spgrContainer = escherRec(0xf, 1, 0xf003, [...spgr, ...spContainer]);
  const dg = escherRec(0xf, 0, 0xf002, [...escherRec(2, 0, 0xf008, new Array(8).fill(0)), ...spgrContainer]);

  // ── 条件格式 ──
  const cfHeader = rec(0x01b0, [
    ...u16(2), // numcf
    ...u16(0), // needRecalc/id
    ...new Array(8).fill(0), // enclosing range
    ...u16(1),
    ...u16(0), ...u16(2), ...u16(4), ...u16(4) // E1:E3
  ]);
  const fontFmt = new Array(118).fill(0);
  fontFmt[68] = 0x02; // italic
  fontFmt[72] = 0xbc;
  fontFmt[73] = 0x02; // weight = 0x02bc bold
  fontFmt[80] = 10; // fontColor icv 10
  const patFmt = [...u16(1 << 10), ...u16(13)]; // solid pattern, fg icv 13
  const cf1Tokens = [0x1e, ...u16(10)];
  const cf1 = rec(0x01b1, [
    1, // cellIs
    4, // greaterThan
    ...u16(cf1Tokens.length),
    ...u16(0),
    ...u32(0x24000000), // font + pattern
    ...u16(0),
    ...fontFmt,
    ...patFmt,
    ...cf1Tokens
  ]);
  const cf2Tokens = [0x1d, 1]; // TRUE
  const cf2 = rec(0x01b1, [
    2, // expression
    0,
    ...u16(cf2Tokens.length),
    ...u16(0),
    ...u32(0),
    ...u16(0),
    ...cf2Tokens
  ]);

  // ── 数据验证（显式列表） ──
  const dvStr = (s: string): number[] => [...u16(s.length), 1, ...utf16Codes(s)];
  const listStr = "智能网关,边缘计算盒";
  const listTokens = [0x17, listStr.length, 1, ...utf16Codes(listStr)];
  const dvOptions = 3 | 0x10 | 0x80 | 0x100 | 0x00040000;
  const dv = rec(0x01be, [
    ...u32(dvOptions),
    ...dvStr("选择产品"),
    ...u16(0), 0, // errorTitle 空
    ...dvStr("从列表中选择"),
    ...dvStr("输入无效"),
    ...u16(listTokens.length), ...u16(0), ...listTokens,
    ...u16(0), ...u16(0),
    ...u16(1), ...u16(1), ...u16(3), ...u16(5), ...u16(5) // F2:F4
  ]);

  // ── 批注 ──
  const noteText = "批注内容：高于阈值时标红";
  const note = rec(0x001c, [
    ...u16(2), ...u16(0), // row=2 col=0
    ...u16(0), // flags
    ...u16(1), // shapeId
    ...u16(2), 1, ...utf16Codes("张三")
  ]);
  const obj = rec(0x005d, [
    ...u16(0x0015), ...u16(0x0012),
    ...u16(0x19), ...u16(1), ...u16(0),
    ...new Array(12).fill(0),
    ...u16(0), ...u16(0)
  ]);
  const txo = rec(0x01b6, [
    ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u16(0),
    ...u16(noteText.length),
    ...u16(0),
    ...u32(0)
  ]);
  const txoCont = rec(0x003c, [1, ...utf16Codes(noteText)]);

  const sheet1 = concat([
    rec(0x0809, bof(0x0010)),
    rec(0x0201, [...u16(0), ...u16(0), ...u16(1)]), // BLANK A1 样式 1
    rec(0x00be, [...u16(1), ...u16(0), ...u16(1), ...u16(2), ...u16(4), ...u16(2)]), // MULBLANK A2:C2
    rec(0x023e, [...u16(0x0108), ...u16(0)]), // WINDOW2 fFrozen + fFrozenNoSplit
    rec(0x0041, [...u16(1), ...u16(1), ...u16(1), ...u16(1), ...u16(0)]), // PANE 冻结 1 行 1 列
    note,
    obj,
    txo,
    txoCont,
    cfHeader,
    cf1,
    cf2,
    dv,
    rec(0x00ec, dg),
    rec(0x000a, [])
  ]);

  // 宏表（type=1）按网格解析
  const macroSheet = concat([
    rec(0x0809, bof(0x0010)),
    rec(0x0203, [...u16(0), ...u16(0), ...u16(0), ...f64(99)]),
    rec(0x000a, [])
  ]);

  const boundSheet = (name: string, type: number): Uint8Array => {
    const codes = Array.from(name).map(ch => ch.charCodeAt(0));
    return rec(0x0085, [...u32(0), 0, type, codes.length, 1, ...codes.flatMap(c => u16(c))]);
  };
  const bound1 = boundSheet("高级", 0x00);
  const bound2 = boundSheet("宏表", 0x01);
  const globals = [
    rec(0x0809, bof(0x0005)),
    rec(0x0042, u16(1200)),
    rec(0x0022, u16(0)),
    rec(0x0031, fontRec(220, { name: "Calibri" })),
    rec(0x00e0, xf0),
    rec(0x00e0, xf1),
    rec(0x00e0, xf2),
    rec(0x00e0, xf3),
    rec(0x00e0, xf4),
    rec(0x00eb, dgg),
    bound1,
    bound2,
    rec(0x000a, [])
  ];
  let globalsLen = 0;
  for (const r of globals) globalsLen += r.length;
  const off1 = globalsLen;
  const off2 = globalsLen + sheet1.length;
  new DataView(bound1.buffer).setUint32(4, off1, true);
  new DataView(bound2.buffer).setUint32(4, off2, true);
  return concat([...globals, sheet1, macroSheet]);
}

describe("xls 阶段 A 升级解析", () => {
  it("XF 填充/边框/继承、空样式单元格、冻结窗格", () => {
    const cfb = buildCfb([{ name: "Workbook", data: buildAdvancedStream() }]);
    const doc = parseWorkbook(toArrayBuffer(cfb), createTestCtx());
    expect(doc.sheets.map(s => s.name)).toEqual(["高级", "宏表"]);

    const st1 = doc.styles[1];
    expect(st1.fill).toBe("#FF0000");
    expect(st1.alignH).toBe("center");
    expect(st1.alignV).toBe("middle");
    expect(st1.wrap).toBe(true);
    expect(st1.rotation).toBe(45);

    const st2 = doc.styles[2];
    expect(st2.border).toEqual({
      left: { style: "thin", color: "#FF0000" },
      top: { style: "medium", color: "#FFFF00" }
    });
    expect(st2.fill).toEqual({ kind: "pattern", pattern: "darkGrid", fg: "#FF0000", bg: "#ffffff" });

    // 样式 XF 本身与继承自它的单元格 XF
    expect(doc.styles[3].fill).toBe("#FFFF00");
    expect(doc.styles[3].border?.bottom?.style).toBe("double");
    const st4 = doc.styles[4];
    expect(st4.fill).toBe("#FFFF00");
    expect(st4.border?.bottom).toEqual({ style: "double", color: "#FF0000" });
    expect(st4.alignH).toBe("center");

    const s1 = doc.sheets[0];
    // BLANK 与 MULBLANK
    expect(s1.rows[0][0]).toMatchObject({ v: "", s: 1 });
    expect(s1.rows[1][0]).toMatchObject({ v: "", s: 1 });
    expect(s1.rows[1][1]).toMatchObject({ v: "", s: 2 });
    expect(s1.rows[1][2]).toMatchObject({ v: "", s: 4 });

    // 冻结窗格
    expect(s1.freeze).toEqual({ rows: 1, cols: 1 });

    // 宏表按网格解析
    expect(doc.sheets[1].rows[0][0]).toMatchObject({ v: "99", raw: 99 });
  });

  it("批注、条件格式（含 dxf）、数据验证与 Escher 图片", () => {
    const cfb = buildCfb([{ name: "Workbook", data: buildAdvancedStream() }]);
    const doc = parseWorkbook(toArrayBuffer(cfb), createTestCtx());
    const s1 = doc.sheets[0];

    // 批注
    expect(s1.comments).toEqual([{ r: 2, c: 0, author: "张三", text: "批注内容：高于阈值时标红" }]);

    // 条件格式与差分样式
    expect(s1.conditionalFormats).toHaveLength(1);
    const cf = s1.conditionalFormats![0];
    expect(cf.ranges).toEqual([{ r1: 0, c1: 4, r2: 2, c2: 4 }]);
    expect(cf.rules).toHaveLength(2);
    expect(cf.rules[0]).toMatchObject({
      type: "cellIs",
      operator: "greaterThan",
      formulas: ["10"],
      priority: 1,
      dxfId: 0
    });
    expect(cf.rules[1]).toMatchObject({ type: "expression", formulas: ["TRUE"], priority: 2 });
    expect(cf.rules[1].dxfId).toBeUndefined();
    expect(doc.dxfs).toHaveLength(1);
    expect(doc.dxfs![0]).toMatchObject({
      italic: true,
      bold: true,
      fontColor: "#FF0000",
      fill: "#FFFF00"
    });

    // 数据验证
    expect(s1.dataValidations).toHaveLength(1);
    expect(s1.dataValidations![0]).toMatchObject({
      ranges: [{ r1: 1, c1: 5, r2: 3, c2: 5 }],
      type: "list",
      listItems: ["智能网关", "边缘计算盒"],
      allowBlank: true,
      promptTitle: "选择产品",
      prompt: "从列表中选择",
      error: "输入无效",
      showInputMessage: true
    });
    expect(s1.dataValidations![0].operator).toBeUndefined();

    // Escher 图片（A1:B5 → x=0,y=0,w=64,h=80）
    expect(s1.images).toHaveLength(1);
    const img = s1.images![0];
    expect(img).toMatchObject({ x: 0, y: 0, w: 64, h: 80, mime: "image/png", anchor: "twoCell" });
    expect(Array.from(img.data!.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });
});

describe("xls 解析", () => {
  it("detectSheet 对 OLE2 含 Workbook 流返回 100", () => {
    const cfb = buildCfb([{ name: "Workbook", data: buildWorkbookStream() }]);
    expect(detectSheet(toArrayBuffer(cfb))).toBe(100);
  });

  it("解析 BIFF8 全局记录与工作表记录", () => {
    const cfb = buildCfb([{ name: "Workbook", data: buildWorkbookStream() }]);
    const doc = parseWorkbook(toArrayBuffer(cfb), createTestCtx());
    expect(doc.format).toBe("xls");
    expect(doc.sheets.map(s => s.name)).toEqual(["数据", "第二页"]);

    const s1 = doc.sheets[0];
    // 共享字符串（含 CONTINUE 跨块）
    expect(s1.rows[0][0]).toMatchObject({ v: "名称", s: 1, type: "s" });
    expect(s1.rows[0][1]).toMatchObject({ v: "Apple", type: "s" });
    // NUMBER / RK / RK÷100
    expect(s1.rows[1][0]).toMatchObject({ v: "1234.50", raw: 1234.5, s: 3 });
    expect(s1.rows[1][1]).toMatchObject({ v: "42", raw: 42 });
    expect(s1.rows[1][2]).toMatchObject({ v: "12.34", raw: 12.34 });
    // MULRK
    expect(s1.rows[2][0].v).toBe("7");
    expect(s1.rows[2][1].v).toBe("8");
    // 日期（自定义 FORMAT 164）
    expect(s1.rows[2][3]).toMatchObject({ v: "2023-03-15", s: 2 });
    // LABEL 与 BOOLERR
    expect(s1.rows[3][0].v).toBe("旧格式文本");
    expect(s1.rows[3][1]).toMatchObject({ v: "TRUE", type: "b" });
    expect(s1.rows[4][0]).toMatchObject({ v: "#DIV/0!", type: "e" });
    // FORMULA 数值与字符串结果
    expect(s1.rows[4][1].v).toBe("3.14");
    expect(s1.rows[5][0]).toMatchObject({ v: "公式文本", type: "str" });
    expect(s1.rows[5][1].v).toBe("Hello");
    // 隐藏行内容仍解析
    expect(s1.rows[6][0].v).toBe("100");

    // 隐藏行列、行高、列宽
    expect(s1.hiddenRows).toEqual([6]);
    expect(s1.rowHeights?.[6]).toBe(30);
    expect(s1.colWidths?.[2]).toBe(140); // 20 字符 × 默认字体 Calibri 11 MDW 7px
    expect(s1.hiddenCols).toEqual([3]);
    expect(s1.merges).toEqual([{ r1: 0, c1: 1, r2: 0, c2: 2 }]);
    expect(s1.defaultRowHeightPx).toBe(20);

    // 第二页（SST 第三条 "世界"）
    expect(doc.sheets[1].rows[0][0].v).toBe("世界");
  });

  it("解析 XF 与字体样式", () => {
    const cfb = buildCfb([{ name: "Workbook", data: buildWorkbookStream() }]);
    const doc = parseWorkbook(toArrayBuffer(cfb), createTestCtx());
    expect(doc.styles.length).toBe(4);
    const st1 = doc.styles[1];
    expect(st1.font).toMatchObject({
      bold: true,
      underline: true,
      sizePt: 14,
      color: "#FF0000",
      name: "微软雅黑"
    });
    expect(st1.alignH).toBe("center");
    expect(st1.alignV).toBe("middle");
    expect(st1.wrap).toBe(true);
    expect(doc.styles[0].font).toMatchObject({ name: "Calibri", sizePt: 11 });
  });

  it("加密工作簿（FILEPASS）抛 ENCRYPTED", () => {
    const sheet = concat([rec(0x0809, bof(0x0010)), rec(0x002f, [0, 0, 0, 0]), rec(0x000a, [])]);
    const records = [
      rec(0x0809, bof(0x0005)),
      rec(0x0085, [...u32(0), 0, 0, 1, 0, 0x41]),
      rec(0x000a, [])
    ];
    const globalsLen = records.reduce((a, r) => a + r.length, 0);
    const b = records[1].slice();
    new DataView(b.buffer).setUint32(4, globalsLen, true);
    const stream = concat([records[0], b, records[2], sheet]);
    const cfb = buildCfb([{ name: "Workbook", data: stream }]);
    try {
      parseWorkbook(toArrayBuffer(cfb), createTestCtx());
      throw new Error("应当抛错");
    } catch (e) {
      expect(e).toBeInstanceOf(OpenLoomFileViewerError);
      expect((e as OpenLoomFileViewerError).code).toBe("ENCRYPTED");
    }
  });
});

/** SST 富文本条目：cch + flags(UTF-16|rich) + cRun + 字符 + FormatRun(ich, ifnt) */
function sstRichEntry(text: string, runs: Array<{ ich: number; ifnt: number }>): number[] {
  return [...u16(text.length), 1 | 0x08, ...u16(runs.length), ...utf16Codes(text), ...runs.flatMap(r => [...u16(r.ich), ...u16(r.ifnt)])];
}

function buildRichStream(): Uint8Array {
  const font = (opts: { colorIdx?: number; underline?: boolean; bold?: boolean }): Uint8Array =>
    rec(0x0031, fontRec(220, { name: "宋体", ...opts }));
  // 与 WPS 导出的真实 xls 同款布局：索引 4 红色常规、索引 5 蓝色带下划线（索引 4 不能通过引用值直接命中）
  const fonts = [
    font({}),
    font({}),
    font({}),
    font({}),
    font({ colorIdx: 10 }), // fonts[4]：红
    font({ colorIdx: 12, underline: true }), // fonts[5]：蓝 + 下划线
    font({ bold: true }) // fonts[6]
  ];
  const xfs = [
    rec(0x00e0, xfRec(0, 0)),
    rec(0x00e0, xfRec(5, 0, 2)) // fontId=5 → 跳过省略的索引 4 → fonts[4]（红、无下划线）
  ];
  const sst = concat([
    Uint8Array.from([...u32(3), ...u32(3)]),
    Uint8Array.from(
      sstRichEntry("*计划名称", [
        { ich: 0, ifnt: 5 }, // 引用值 5 → fonts[4]（红）
        { ich: 1, ifnt: 0 }
      ])
    ),
    Uint8Array.from([...u16(4), 0, 0x41, 0x42, 0x43, 0x44]), // "ABCD" 压缩、无富文本
    Uint8Array.from(
      sstRichEntry("2025-06-02", [
        { ich: 2, ifnt: 5 }, // 首个 run 之前（"20"）沿用单元格字体
        { ich: 4, ifnt: 0 }
      ])
    )
  ]);
  const sheet = concat([
    rec(0x0809, bof(0x0010)),
    rec(0x00fd, [...u16(0), ...u16(0), ...u16(0), ...u32(0)]), // A1 富文本
    rec(0x00fd, [...u16(0), ...u16(1), ...u16(1), ...u32(1)]), // B1 XF1
    rec(0x00fd, [...u16(1), ...u16(0), ...u16(0), ...u32(2)]), // A2 首个 run 不从 0 开始
    rec(0x000a, [])
  ]);
  const bound = rec(0x0085, [...u32(0), 0, 0, 3, 1, ...utf16Codes("富文本")]);
  const records = [
    rec(0x0809, bof(0x0005)),
    rec(0x0042, u16(1200)),
    rec(0x0022, u16(0)),
    ...fonts,
    ...xfs,
    rec(0x00fc, sst),
    bound,
    rec(0x000a, [])
  ];
  let globalsLen = 0;
  for (const r of records) globalsLen += r.length;
  const b = bound.slice();
  new DataView(b.buffer).setUint32(4, globalsLen, true);
  records[records.indexOf(bound)] = b;
  return concat([...records, sheet]);
}

describe("xls 富文本 runs 与字体索引换算", () => {
  it("SST FormatRun 生成富文本 run，字体引用 >=4 时按 BIFF8 跳过省略的索引 4", () => {
    const cfb = buildCfb([{ name: "Workbook", data: buildRichStream() }]);
    const doc = parseWorkbook(toArrayBuffer(cfb), createTestCtx());
    const s = doc.sheets[0];
    // A1：SST 富文本 → cell.runs 保留两段，首段 "*" 取自 fonts[4]（红），次段默认 fonts[0]
    expect(s.rows[0][0].v).toBe("*计划名称");
    expect(s.rows[0][0].runs).toEqual([
      { t: "*", color: "#FF0000", font: "宋体", sizePt: 11 },
      { t: "计划名称", font: "宋体", sizePt: 11 }
    ]);
    // 纯文本条目仍然不产生 runs
    expect(s.rows[0][1].v).toBe("ABCD");
    expect(s.rows[0][1].runs).toBeUndefined();
    // 首个 run 的 ich > 0：前缀文本沿用单元格字体，不丢弃也不加样式
    expect(s.rows[1][0].v).toBe("2025-06-02");
    expect(s.rows[1][0].runs).toEqual([
      { t: "20" },
      { t: "25", color: "#FF0000", font: "宋体", sizePt: 11 },
      { t: "-06-02", font: "宋体", sizePt: 11 }
    ]);
    // XF fontId=5 → fonts[4]：红、非下划线（而非 fonts[5] 的蓝 + 下划线）
    expect(doc.styles[1].font).toMatchObject({ color: "#FF0000" });
    expect(doc.styles[1].font?.underline).toBeUndefined();
  });
});

/* 阶段 D：xls BIFF8 图表接入（内嵌图表 + 图表工作表 + 引用回填） */

function chartTestCtx(warnings: string[]): ParseContext {
  return {
    limits: DEFAULT_LIMITS,
    warn: (code: string) => warnings.push(code),
    progress: () => {},
    isAborted: () => false,
    throwIfAborted: () => {}
  };
}

function buildChartStream(): Uint8Array {
  const labelRec = (r: number, c: number, text: string): Uint8Array =>
    rec(0x0204, [...u16(r), ...u16(c), ...u16(0), ...biff8String(text)]);
  const numberRec = (r: number, c: number, val: number): Uint8Array =>
    rec(0x0203, [...u16(r), ...u16(c), ...u16(0), ...f64(val)]);
  const cellRef = (r: number, c: number): number[] => [...u16(r), ...u16(c)];
  const ptgArea3d = (ixti: number, r1: number, c1: number, r2: number, c2: number): number[] => [
    0x3b,
    ...u16(ixti),
    ...cellRef(r1, r2),
    ...cellRef(c1, c2)
  ];
  const ptgRef3d = (ixti: number, r: number, c: number): number[] => [0x3a, ...u16(ixti), ...cellRef(r, c)];
  const ldrRec = (linkType: number, tokens: number[], refType = 2): Uint8Array =>
    rec(0x1051, [linkType, refType, 0, 0, 0, 0, ...u16(tokens.length), ...tokens]);
  const seriesRec = (nCats = 3, nVals = 3): Uint8Array =>
    rec(0x1003, [...u16(2), ...u16(1), ...u16(nCats), ...u16(nVals), ...u16(0), ...u16(0)]);
  const seriesTextRec = (text: string): Uint8Array =>
    rec(0x100d, [...u16(0), Array.from(text).length, 1, ...utf16Codes(text)]);
  const chartRecordRec = (x: number, y: number, w: number, h: number): Uint8Array =>
    rec(0x1002, [...u32(x), ...u32(y), ...u32(w), ...u32(h)]);
  const barRecordRec = (flags = 0): Uint8Array => rec(0x1017, [...u16(0), ...u16(150), ...u16(flags)]);
  const legendRecordRec = (type = 3): Uint8Array =>
    rec(0x1015, [...u32(0), ...u32(0), ...u32(0), ...u32(0), type, 1, ...u16(0x1f)]);
  const objRec = (objectType: number, objectId: number): Uint8Array =>
    rec(0x005d, [...u16(0x0015), ...u16(0x0012), ...u16(objectType), ...u16(objectId), ...new Array(14).fill(0)]);

  // 工作表 Escher：图表形状（无 FOPT pib → 非图片形状锚点），锚定 E2:K17（col 4,row 1 → col 10,row 16）
  const chartAnchor = escherRec(0, 0, 0xf010, [
    ...u16(0),
    ...u16(4), ...u16(0),
    ...u16(1), ...u16(0),
    ...u16(10), ...u16(0),
    ...u16(16), ...u16(0)
  ]);
  const chartSp = escherRec(2, 0, 0xf00a, [...u32(1), ...u32(0)]);
  const chartSpContainer = escherRec(0xf, 0, 0xf004, [...chartSp, ...chartAnchor]);
  const chartSpgr = escherRec(2, 1, 0xf009, new Array(16).fill(0));
  const chartSpgrContainer = escherRec(0xf, 1, 0xf003, [...chartSpgr, ...chartSpContainer]);
  const chartDg = escherRec(
    0xf,
    0,
    0xf002,
    [...escherRec(2, 0, 0xf008, new Array(8).fill(0)), ...chartSpgrContainer]
  );

  // 内嵌图表子流：柱形图（2 系列；系列 1 名称走引用 '数据'!$B$1，系列 2 名称走 SeriesText）
  const embeddedChart = concat([
    rec(0x0809, bof(0x0020)),
    chartRecordRec(0, 0, 30434904, 19031616),
    rec(0x1033, []),
    seriesRec(),
    ldrRec(0, ptgRef3d(0, 0, 1)),
    ldrRec(1, ptgArea3d(0, 1, 1, 3, 1)),
    ldrRec(2, ptgArea3d(0, 1, 0, 3, 0)),
    seriesRec(),
    seriesTextRec("利润"),
    ldrRec(1, ptgArea3d(0, 1, 2, 3, 2)),
    rec(0x1034, []),
    legendRecordRec(3),
    barRecordRec(0),
    rec(0x000a, [])
  ]);

  const dataSheet = concat([
    rec(0x0809, bof(0x0010)),
    labelRec(0, 0, "月份"),
    labelRec(0, 1, "销量"),
    labelRec(0, 2, "利润"),
    labelRec(1, 0, "1月"),
    numberRec(1, 1, 120),
    numberRec(1, 2, 30),
    labelRec(2, 0, "2月"),
    numberRec(2, 1, 180),
    numberRec(2, 2, 50),
    labelRec(3, 0, "3月"),
    numberRec(3, 1, 150),
    numberRec(3, 2, 40),
    rec(0x00ec, chartDg),
    objRec(0x05, 3),
    embeddedChart,
    rec(0x000a, [])
  ]);

  // 图表工作表：标题（无系列时的 SeriesText）+ 系列名 + 引用回填 + 横向百分比堆积条形图
  const chartSheet = concat([
    rec(0x0809, bof(0x0020)),
    chartRecordRec(0, 0, 400, 300),
    rec(0x1033, []),
    seriesTextRec("季度销量趋势"),
    seriesRec(),
    seriesTextRec("销量"),
    ldrRec(1, ptgArea3d(0, 1, 1, 3, 1)),
    ldrRec(2, ptgArea3d(0, 1, 0, 3, 0)),
    legendRecordRec(0),
    barRecordRec(0x05),
    rec(0x1034, []),
    rec(0x000a, [])
  ]);

  // 空图表工作表：无系列 → chart.data 告警
  const emptyChartSheet = concat([
    rec(0x0809, bof(0x0020)),
    chartRecordRec(0, 0, 100, 100),
    barRecordRec(0),
    rec(0x000a, [])
  ]);

  // 无类型记录（biff 未知图表类型）→ chart.type 告警；值引用仍可回填
  const unknownChartSheet = concat([
    rec(0x0809, bof(0x0020)),
    chartRecordRec(0, 0, 100, 100),
    seriesRec(),
    ldrRec(1, ptgArea3d(0, 1, 1, 3, 1)),
    rec(0x000a, [])
  ]);

  const boundSheet = (name: string, type: number): Uint8Array => {
    const codes = Array.from(name).map(ch => ch.charCodeAt(0));
    return rec(0x0085, [...u32(0), 0, type, codes.length, 1, ...codes.flatMap(c => u16(c))]);
  };
  const bound1 = boundSheet("数据", 0x00);
  const bound2 = boundSheet("图表", 0x02);
  const bound3 = boundSheet("空图", 0x02);
  const bound4 = boundSheet("未知图", 0x02);
  // EXTERNSHEET：xti0 → 工作表索引 0（数据）
  const externSheet = rec(0x0017, [...u16(1), ...u16(0), ...u16(0), ...u16(0)]);
  const globals = [
    rec(0x0809, bof(0x0005)),
    rec(0x0042, u16(1200)),
    rec(0x0022, u16(0)),
    rec(0x0031, fontRec(220, { name: "Calibri" })),
    rec(0x00e0, xfBytes({})),
    externSheet,
    bound1,
    bound2,
    bound3,
    bound4,
    rec(0x000a, [])
  ];
  let globalsLen = 0;
  for (const r of globals) globalsLen += r.length;
  const offsets = [globalsLen];
  offsets.push(offsets[0] + dataSheet.length);
  offsets.push(offsets[1] + chartSheet.length);
  offsets.push(offsets[2] + emptyChartSheet.length);
  const bounds = [bound1, bound2, bound3, bound4];
  for (let i = 0; i < bounds.length; i++) new DataView(bounds[i].buffer).setUint32(4, offsets[i], true);
  return concat([...globals, dataSheet, chartSheet, emptyChartSheet, unknownChartSheet]);
}

describe("xls 阶段 D 图表接入", () => {
  function parseChartDoc(): { doc: ReturnType<typeof parseWorkbook>; warnings: string[] } {
    const warnings: string[] = [];
    const cfb = buildCfb([{ name: "Workbook", data: buildChartStream() }]);
    const doc = parseWorkbook(toArrayBuffer(cfb), chartTestCtx(warnings));
    return { doc, warnings };
  }

  it("内嵌图表：Escher 锚点定位、系列引用回填名称/类别/数值，告警不重复且无 sheet.skipped", () => {
    const { doc, warnings } = parseChartDoc();
    expect(doc.sheets.map(s => s.name)).toEqual(["数据", "图表", "空图", "未知图"]);
    expect(warnings).not.toContain("sheet.skipped");
    // 仅空图表工作表产生一次 chart.data（内嵌图表与图表工作表的引用回填后已清除）
    expect(warnings.filter(w => w === "chart.data")).toHaveLength(1);
    // 仅未知类型图表工作表产生一次 chart.type
    expect(warnings.filter(w => w === "chart.type")).toHaveLength(1);

    const s0 = doc.sheets[0];
    expect(s0.chartSheet).toBeUndefined();
    expect(s0.charts).toHaveLength(1);
    const chart = s0.charts![0];
    // Escher ClientAnchor：col 4 → col 10（4*64..10*64），row 1 → row 16（1*20..16*20）
    expect(chart.x).toBe(256);
    expect(chart.y).toBe(20);
    expect(chart.w).toBe(384);
    expect(chart.h).toBe(300);
    expect(chart.anchor).toBe("twoCell");
    const spec = chart.spec;
    expect(spec.kind).toBe("bar");
    expect(spec.rawType).toBe("bar");
    expect(spec.barDir).toBe("col");
    expect(spec.grouping).toBe("clustered");
    expect(spec.legend).toEqual({ position: "r", visible: true });
    expect(spec.issues).toBeUndefined();
    expect(spec.series).toHaveLength(2);

    const ser0 = spec.series[0];
    expect(ser0.name).toBe("销量");
    expect(ser0.values).toEqual([120, 180, 150]);
    expect(ser0.cats).toEqual(["1月", "2月", "3月"]);
    expect(ser0.ref).toEqual({
      nameF: "'数据'!$B$1",
      valF: "'数据'!$B$2:$B$4",
      catF: "'数据'!$A$2:$A$4"
    });
    const ser1 = spec.series[1];
    expect(ser1.name).toBe("利润");
    expect(ser1.values).toEqual([30, 50, 40]);
    expect(ser1.cats).toBeUndefined();
    expect(ser1.ref).toEqual({ valF: "'数据'!$C$2:$C$4" });
    expect(spec.cats).toEqual(["1月", "2月", "3月"]);
  });

  it("图表工作表：标题/系列名/图例/方向与分组，引用回填后无 chart.data", () => {
    const { doc } = parseChartDoc();
    const sheet = doc.sheets[1];
    expect(sheet.chartSheet).toBeTruthy();
    expect(sheet.charts).toBeUndefined();
    const spec = sheet.chartSheet!;
    expect(spec.kind).toBe("bar");
    expect(spec.barDir).toBe("bar");
    expect(spec.grouping).toBe("percentStacked");
    expect(spec.title).toBe("季度销量趋势");
    expect(spec.legend).toEqual({ position: "b", visible: true });
    expect(spec.issues).toBeUndefined();
    expect(spec.series).toHaveLength(1);
    expect(spec.series[0].name).toBe("销量");
    expect(spec.series[0].values).toEqual([120, 180, 150]);
    expect(spec.series[0].cats).toEqual(["1月", "2月", "3月"]);
    expect(spec.cats).toEqual(["1月", "2月", "3月"]);
  });

  it("空图表与未知类型：分别上报 chart.data 与 chart.type，未知类型按 unknown 解析", () => {
    const { doc } = parseChartDoc();
    const empty = doc.sheets[2].chartSheet!;
    expect(empty.kind).toBe("bar");
    expect(empty.series).toEqual([]);
    expect(empty.issues?.map(i => i.code)).toEqual(["chart.data"]);

    const unknown = doc.sheets[3].chartSheet!;
    expect(unknown.kind).toBe("unknown");
    expect(unknown.rawType).toBe("biff");
    expect(unknown.issues?.map(i => i.code)).toEqual(["chart.type"]);
    expect(unknown.series[0].values).toEqual([120, 180, 150]);
  });
});

/* ==================== 阶段 E：FORMULA rgce、共享公式、CF/DV 公式与 BIFF5 ==================== */

function buildFormulaXlsStream(): Uint8Array {
  const numberRec = (r: number, c: number, val: number): Uint8Array =>
    rec(0x0203, [...u16(r), ...u16(c), ...u16(0), ...f64(val)]);
  const labelRec = (r: number, c: number, text: string): Uint8Array =>
    rec(0x0204, [...u16(r), ...u16(c), ...u16(0), ...biff8String(text)]);
  const formulaRec = (r: number, c: number, tokens: number[], cache: number | "str"): Uint8Array => {
    const head = cache === "str" ? [0, 0, 0, 0, 0, 0, 0xff, 0xff] : f64(cache);
    return rec(0x0006, [...u16(r), ...u16(c), ...u16(0), ...head, ...u16(0), ...u32(0), ...u16(tokens.length), ...tokens]);
  };
  const ref = (row: number, col: number, abs = false): number[] =>
    abs ? [0x24, ...u16(row), ...u16(col)] : [0x24, ...u16(row), ...u16(0xc000 | col)];
  const area = (r1: number, r2: number, c1: number, c2: number): number[] =>
    [0x25, ...u16(r1), ...u16(r2), ...u16(0xc000 | c1), ...u16(0xc000 | c2)];
  const funcVar = (iftab: number, argc: number): number[] => [0x22, ...u16(argc), ...u16(iftab)];

  const sheet1 = concat([
    rec(0x0809, bof(0x0010)),
    labelRec(0, 0, "项目"), // A1
    numberRec(1, 0, 2), // A2=2
    numberRec(2, 0, 3), // A3=3
    numberRec(3, 0, 5), // A4=5
    // B2 = A2*A3+10 → 16
    formulaRec(1, 1, [...ref(1, 0), ...ref(2, 0), 0x05, 0x1e, ...u16(10), 0x03], 0),
    // B3 = SUM(A2:A4) → 10
    formulaRec(2, 1, [...area(1, 3, 0, 0), ...funcVar(4, 1)], 0),
    // C2 = ptgExp 指向主格 B2 (r=1,c=1) → 共享公式平移为 (B2*B3+10) = 170
    rec(0x0006, [...u16(1), ...u16(2), ...u16(0), ...f64(0), ...u16(0), ...u32(0), ...u16(5), 0x01, ...u16(1), ...u16(1)]),
    // C3 = "A="&B2（字符串结果先由 STRING 记录装载旧值，再由求值覆盖）
    formulaRec(2, 2, [0x17, 2, 0, 0x41, 0x3d, ...ref(1, 1), 0x08], "str"),
    rec(0x0207, biff8String("缓存")),
    // D2 = Data!A1（跨表 ptgRef3d，ixti=1）
    formulaRec(1, 3, [0x3a, ...u16(1), ...u16(0), ...u16(0xc000)], 0),
    // D3 = 未知令牌（tAttrIf 控制流）→ 不解码公式，保留缓存 42
    formulaRec(2, 3, [0x19, 0x0a, 0x00, 0x00, 0x00], 42),
    // 字典区 E2:E4
    labelRec(1, 4, "红"),
    labelRec(2, 4, "蓝"),
    labelRec(3, 4, "绿"),
    // CF1：cellIs greaterThan，公式边界 $A$2+2 = 4（sqref A2:A4），差分样式含 PatternFormatting（solid，fg icv 26 浅黄）
    rec(0x01b0, [...u16(1), ...u16(0), ...new Array(8).fill(0), ...u16(1), ...u16(1), ...u16(3), ...u16(0), ...u16(0)]),
    rec(0x01b1, [1, 4, ...u16(9), ...u16(0), ...u32(0x20000000), ...u16(0), ...u16(1 << 10), ...u16(26), ...ref(1, 0, true), 0x1e, ...u16(2), 0x03]),
    // CF2：expression，公式 A4>4（sqref A4:A5），差分样式含 PatternFormatting（solid，fg icv 27 浅青）
    rec(0x01b0, [...u16(1), ...u16(0), ...new Array(8).fill(0), ...u16(1), ...u16(3), ...u16(4), ...u16(0), ...u16(0)]),
    rec(0x01b1, [2, 0, ...u16(9), ...u16(0), ...u32(0x20000000), ...u16(0), ...u16(1 << 10), ...u16(27), ...ref(3, 0), 0x1e, ...u16(4), 0x0d]),
    // DV：list 区域引用 E2:E4（非显式列表）
    rec(0x01be, [
      ...u32(3 | 0x100),
      ...u16(0), 0,
      ...u16(0), 0,
      ...u16(0), 0,
      ...u16(0), 0,
      ...u16(9), ...u16(0), ...area(1, 3, 4, 4),
      ...u16(0), ...u16(0),
      ...u16(1), ...u16(1), ...u16(3), ...u16(5), ...u16(5)
    ]),
    rec(0x000a, [])
  ]);

  const sheet2 = concat([
    rec(0x0809, bof(0x0010)),
    numberRec(0, 0, 100), // Data!A1 = 100
    rec(0x000a, [])
  ]);

  const boundSheet = (name: string): Uint8Array => {
    const codes = Array.from(name);
    const allAscii = codes.every(ch => ch.charCodeAt(0) < 0x80);
    return rec(0x0085, allAscii
      ? [...u32(0), 0, 0, codes.length, 0, ...codes.map(ch => ch.charCodeAt(0))]
      : [...u32(0), 0, 0, codes.length, 1, ...utf16Codes(name)]);
  };
  const bound1 = boundSheet("公式");
  const bound2 = boundSheet("Data");

  const records: Uint8Array[] = [
    rec(0x0809, bof(0x0005)),
    rec(0x0042, u16(1252)),
    rec(0x0022, u16(0)),
    rec(0x0031, fontRec(220, { name: "Calibri" })),
    rec(0x00e0, xfRec(0, 0)),
    rec(0x00e0, xfRec(0, 164)),
    rec(0x041e, [...u16(164), ...biff8String("0.00")]),
    // EXTERNSHEET：ixti 0 → 表 0；ixti 1 → 表 1
    rec(0x0017, [...u16(2), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u16(1), ...u16(1)]),
    bound1,
    bound2,
    rec(0x000a, [])
  ];
  let globalsLen = 0;
  for (const r of records) globalsLen += r.length;
  const b1 = bound1.slice();
  const b2 = bound2.slice();
  new DataView(b1.buffer).setUint32(4, globalsLen, true);
  new DataView(b2.buffer).setUint32(4, globalsLen + sheet1.length, true);
  records[records.indexOf(bound1)] = b1;
  records[records.indexOf(bound2)] = b2;
  return concat([...records, sheet1, sheet2]);
}

function buildBiff5Stream(): Uint8Array {
  const bof5 = (dt: number): number[] =>
    [...u16(0x0500), ...u16(dt), ...u16(0x0db2), ...u16(0x07cd), ...u32(0), ...u32(0)];
  const ascii = (s: string): number[] => Array.from(s).map(ch => ch.charCodeAt(0));
  const font5 = rec(0x0031, [
    ...u16(220), ...u16(0), ...u16(0x7fff), ...u16(400), ...u16(0),
    0, 0, 0, 5, ...ascii("Arial")
  ]);
  const format5 = rec(0x041e, [...u16(164), ...u16(4), ...ascii("0.00")]);
  const xf5 = (numFmtId: number): number[] => {
    const b = new Array(16).fill(0);
    b[2] = numFmtId & 0xff;
    b[3] = (numFmtId >> 8) & 0xff;
    return b;
  };
  const bound = rec(0x0085, [...u32(0), 0, 0, 5, ...ascii("BIFF5")]);
  const num5 = (r: number, c: number, v: number): Uint8Array =>
    rec(0x0203, [...u16(r), ...u16(c), ...u16(0), ...f64(v)]);
  const label5 = (r: number, c: number, text: string): Uint8Array =>
    rec(0x0204, [...u16(r), ...u16(c), ...u16(0), ...u16(text.length), ...ascii(text)]);
  const formula5 = (r: number, c: number, tokens: number[], cache: number | "str"): Uint8Array => {
    const head = cache === "str" ? [0, 0, 0, 0, 0, 0, 0xff, 0xff] : f64(cache);
    return rec(0x0006, [...u16(r), ...u16(c), ...u16(0), ...head, ...u16(0), ...u32(0), ...u16(tokens.length), ...tokens]);
  };
  const sheet = concat([
    rec(0x0809, bof5(0x0010)),
    num5(0, 0, 2), // A1
    num5(1, 0, 3), // A2
    label5(0, 1, "Legacy"), // B1
    // B2 = A1*A2 → 6
    formula5(1, 1, [0x24, ...u16(0), ...u16(0xc000), 0x24, ...u16(1), ...u16(0xc000), 0x05], 0),
    // B3 = "x"&A1 → "x2"（BIFF5 ptgStr 单字节；STRING 缓存 "stale" 由求值覆盖）
    formula5(2, 1, [0x17, 1, 0x78, 0x24, ...u16(0), ...u16(0xc000), 0x08], "str"),
    rec(0x0207, [...u16(5), ...ascii("stale")]),
    // 伪 CF/DV 记录：BIFF5 不存在，解析层保守忽略
    rec(0x01b0, [...u16(1), ...u16(0), ...new Array(8).fill(0), ...u16(1), ...u16(0), ...u16(0), ...u16(0), ...u16(0)]),
    rec(0x01b1, [1, 4, ...u16(0), ...u16(0), ...u32(0), ...u16(0)]),
    rec(0x01be, [...u32(3), ...u16(0), 0, ...u16(0), 0, ...u16(0), 0, ...u16(0), 0]),
    rec(0x000a, [])
  ]);
  const globals: Uint8Array[] = [
    rec(0x0809, bof5(0x0005)),
    rec(0x0042, u16(1252)),
    rec(0x0022, u16(0)),
    font5,
    format5,
    rec(0x00e0, xf5(0)),
    rec(0x00e0, xf5(164)),
    bound,
    rec(0x000a, [])
  ];
  let globalsLen = 0;
  for (const r of globals) globalsLen += r.length;
  const b = bound.slice();
  new DataView(b.buffer).setUint32(4, globalsLen, true);
  globals[globals.indexOf(bound)] = b;
  return concat([...globals, sheet]);
}

describe("xls 阶段 E 公式求值", () => {
  it("FORMULA rgce 解码求值、ptgExp 共享公式、跨表引用、STRING 与未知令牌兜底", () => {
    const cfb = buildCfb([{ name: "Workbook", data: buildFormulaXlsStream() }]);
    const doc = parseWorkbook(toArrayBuffer(cfb), createTestCtx());
    expect(doc.sheets.map(s => s.name)).toEqual(["公式", "Data"]);
    const s = doc.sheets[0];
    expect(s.rows[1][0]).toMatchObject({ v: "2", raw: 2 });
    // rgce 解码为 A1 表达式并由公式引擎求值
    expect(s.rows[1][1]).toMatchObject({ v: "16", raw: 16, f: "((A2*A3)+10)" });
    expect(s.rows[2][1]).toMatchObject({ v: "10", raw: 10, f: "SUM(A2:A4)" });
    // ptgExp 共享从格：主格公式按 dCol=1 平移
    expect(s.rows[1][2]).toMatchObject({ v: "170", raw: 170, fType: "shared" });
    expect(s.rows[1][2].f).toBe("((B2*B3)+10)");
    // 字符串结果：公式求值覆盖 STRING 缓存
    expect(s.rows[2][2]).toMatchObject({ v: "A=16", type: "str" });
    expect(s.rows[2][2].f).toBe('("A="&B2)');
    // 跨表 ptgRef3d → Data!A1 = 100
    expect(s.rows[1][3]).toMatchObject({ v: "100", raw: 100 });
    expect(s.rows[1][3].f).toBe("Data!A1");
    // 未知令牌：不解码公式，保留缓存值 42
    expect(s.rows[2][3]).toMatchObject({ v: "42", raw: 42 });
    expect(s.rows[2][3].f).toBeUndefined();
  });

  it("条件格式公式规则（cellIs 公式边界 / expression 相对基准）与数据验证 listRef", () => {
    const cfb = buildCfb([{ name: "Workbook", data: buildFormulaXlsStream() }]);
    const doc = parseWorkbook(toArrayBuffer(cfb), createTestCtx());
    const s = doc.sheets[0];
    const cfs = s.conditionalFormats!;
    expect(cfs).toHaveLength(2);
    expect(cfs[0].rules[0]).toMatchObject({ type: "cellIs", operator: "greaterThan", formulas: ["($A$2+2)"] });
    expect(cfs[1].rules[0]).toMatchObject({ type: "expression", formulas: ["(A4>4)"] });

    // cellIs 与 expression 两规则在 A4 均命中，后者（icv 27 浅青）叠加覆盖
    const hitA4 = evaluateConditionalFormatting(s, cfs, doc.dxfs, 3, 0, s.rows[3][0], doc);
    expect(hitA4).toBeTruthy();
    expect(hitA4?.dxf).toMatchObject({ fill: "#CCFFFF" });
    // PatternFormatting：solid + icv 26（浅黄）/ icv 27（浅青）
    expect(doc.dxfs).toHaveLength(2);
    expect(doc.dxfs![0]).toMatchObject({ fill: "#FFFFCC" });
    expect(doc.dxfs![1]).toMatchObject({ fill: "#CCFFFF" });
    // A2=2 不命中（也落在 expression 范围 A4:A5 之外）→ undefined
    const missA2 = evaluateConditionalFormatting(s, cfs, doc.dxfs, 1, 0, s.rows[1][0], doc);
    expect(missA2).toBeUndefined();
    // expression 相对基准：A5 空（A4>4 平移为 A5>4 不命中）
    const missA5 = evaluateConditionalFormatting(s, cfs, doc.dxfs, 4, 0, undefined, doc);
    expect(missA5).toBeUndefined();

    const dv = s.dataValidations![0];
    expect(dv.type).toBe("list");
    expect(dv.listItems).toBeUndefined();
    expect(dv.listRef).toBe("E2:E4");
    expect(resolveDvList(doc, s, dv)).toEqual(["红", "蓝", "绿"]);
  });

  it("BIFF5（Book 流）：LABEL/数字/FORMULA 求值与 STRING，CF/DV 记录保守忽略", () => {
    const cfb = buildCfb([{ name: "Book", data: buildBiff5Stream() }]);
    expect(detectSheet(toArrayBuffer(cfb))).toBe(100);
    const doc = parseWorkbook(toArrayBuffer(cfb), createTestCtx());
    expect(doc.format).toBe("xls");
    expect(doc.sheets.map(s => s.name)).toEqual(["BIFF5"]);
    const s = doc.sheets[0];
    expect(s.rows[0][0]).toMatchObject({ v: "2", raw: 2 });
    expect(s.rows[0][1]).toMatchObject({ v: "Legacy", type: "s" });
    // FORMULA（BIFF5 单字节 ptgStr）解码并求值
    expect(s.rows[1][1]).toMatchObject({ v: "6", raw: 6, f: "(A1*A2)" });
    expect(s.rows[2][1]).toMatchObject({ v: "x2", type: "str", f: '("x"&A1)' });
    // BIFF5 FORMAT/XF 16 字节布局 → formats 映射
    expect(doc.formats?.[1]).toBe("0.00");
    // BIFF5 不存在 CF/DV 记录，忽略而非误读
    expect(s.conditionalFormats).toBeUndefined();
    expect(s.dataValidations).toBeUndefined();
  });
});

// ── 阶段 F：BSE 中 EMF/WMF/TIFF/DIB BLIP 类型扩展 ──

/** 最小 EMF：EMR_HEADER（iType=1）+ 偏移 40 的 " EMF" 签名 + nBytes=88 */
function makeEmfBytes(): number[] {
  const out = new Array(88).fill(0);
  out[0] = 1; // iType = EMR_HEADER
  out[4] = 88; // nSize
  out[40] = 0x20;
  out[41] = 0x45;
  out[42] = 0x4d;
  out[43] = 0x46; // " EMF"
  out[45] = 0x01; // nVersion = 0x0100
  out[48] = 88; // nBytes
  return out;
}

/** 最小可放置 WMF：placeable 魔数 + 22 字节头 + 标准 WMF 头 */
function makeWmfBytes(): number[] {
  const head = [
    0xd7, 0xcd, 0xc6, 0x9a, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
  ];
  const std = [0x01, 0x00, 0x09, 0x00, 0x00, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  return [...head, ...std];
}

/** 最小 DIB：BITMAPINFOHEADER（biSize=40，1×1，24 位）+ 4 字节像素 */
function makeDibBytes(): number[] {
  const h = new Array(40).fill(0);
  h[0] = 40; // biSize
  h[4] = 1; // biWidth
  h[8] = 1; // biHeight
  h[12] = 1; // biPlanes
  h[14] = 24; // biBitCount
  h[20] = 4; // biSizeImage
  return [...h, 0x11, 0x22, 0x33, 0x00];
}

/** BLIP 数据体：16 字节 UID + 1 字节 tag（0xFF）+ 实际文件字节 */
function blipBodyOf(payload: number[]): number[] {
  return [...new Array(16).fill(0), 0xff, ...payload];
}

/** BSE 数据体：36 字节固定头 + 内嵌 BLIP 记录（记录头 8 字节 + 数据体） */
function bseBodyOf(blipType: number, payload: number[]): number[] {
  return [...new Array(36).fill(0), ...escherRec(0, 0, blipType, blipBodyOf(payload))];
}

/** 构造全局 MSODRAWINGGROUP（DggContainer / BStoreContainer / 多个 BSE） */
function buildBStore(blipDefs: Array<{ type: number; payload: number[] }>): Uint8Array {
  const bses = blipDefs.flatMap(d => escherRec(2, 0, 0xf007, bseBodyOf(d.type, d.payload)));
  const bstore = escherRec(0xf, blipDefs.length, 0xf001, bses);
  const dgg = escherRec(0xf, 0, 0xf000, bstore);
  return Uint8Array.from(dgg);
}

const F_BLIP_DEFS = (): Array<{ type: number; payload: number[] }> => [
  { type: 0xf01e, payload: PNG_MOCK },
  { type: 0xf01a, payload: makeEmfBytes() },
  { type: 0xf01b, payload: makeWmfBytes() },
  { type: 0xf01c, payload: [0x11, 0x22, 0x33, 0x44] }, // PICT：16 字节 UID + 0xFF 后为 PICT 数据
  { type: 0xf01f, payload: makeDibBytes() },
  { type: 0xf029, payload: [0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0, 0] },
  { type: 0xf01d, payload: [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10] },
  { type: 0xf02a, payload: [0xff, 0xd8, 0xff, 0xe1, 0x00, 0x12] },
  { type: 0xf099, payload: [0x05, 0x06, 0x07, 0x08] } // 未知类型：占位
];

describe("xls 阶段 F BLIP 类型扩展", () => {
  it("EMF/WMF/TIFF/DIB/PICT BLIP 解析出正确 mime 与数据；未知类型保留槽位且 undefined", () => {
    const defs = F_BLIP_DEFS();
    const blips = parseEscherBlips(buildBStore(defs));
    // 1 起始数组：槽位 0 占位 + 9 个 BSE
    expect(blips).toHaveLength(10);
    expect(blips[0]).toBeUndefined();

    // 1: PNG
    expect(blips[1]).toMatchObject({ mime: "image/png" });
    expect(Array.from(blips[1]!.data.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);

    // 2: EMF：iType=1 起按 nBytes=88 截取
    expect(blips[2]).toMatchObject({ mime: "image/x-emf" });
    expect(blips[2]!.data.length).toBe(88);
    expect(Array.from(blips[2]!.data)).toEqual(makeEmfBytes());

    // 3: WMF：从 placeable 魔数起至记录体尾
    expect(blips[3]).toMatchObject({ mime: "image/x-wmf" });
    expect(Array.from(blips[3]!.data)).toEqual(makeWmfBytes());

    // 4: PICT：跳过 16 字节 UID + 1 字节 tag（0xFF），余下为 PICT 数据
    expect(blips[4]).toMatchObject({ mime: "image/x-pict" });
    expect(Array.from(blips[4]!.data)).toEqual([0x11, 0x22, 0x33, 0x44]);

    // 5: DIB 包装为完整 BMP 文件（BM 头 + bfOffBits=54）
    expect(blips[5]).toMatchObject({ mime: "image/bmp" });
    const dibData = blips[5]!.data;
    expect(Array.from(dibData.slice(0, 2))).toEqual([0x42, 0x4d]);
    expect(dibData.length).toBe(14 + makeDibBytes().length);
    const dv = new DataView(dibData.buffer, dibData.byteOffset, dibData.byteLength);
    expect(dv.getUint32(2, true)).toBe(dibData.length); // bfSize
    expect(dv.getUint32(10, true)).toBe(54); // bfOffBits = 14 + 40
    expect(Array.from(dibData.slice(14))).toEqual(makeDibBytes());

    // 6: TIFF
    expect(blips[6]).toMatchObject({ mime: "image/tiff" });
    expect(blips[6]!.data[0]).toBe(0x49);
    expect(blips[6]!.data[1]).toBe(0x49);

    // 7/8: JPEG 与 JPEG(CMYK)
    expect(blips[7]).toMatchObject({ mime: "image/jpeg" });
    expect(blips[8]).toMatchObject({ mime: "image/jpeg" });
    expect(Array.from(blips[8]!.data.slice(0, 3))).toEqual([0xff, 0xd8, 0xff]);

    // 9: 未知类型占位
    expect(blips[9]).toBeUndefined();
  });

  it("PICT BLIP：支持双 UID 布局，损坏数据保留槽位且 undefined 不崩溃", () => {
    const pictPayload = [0x00, 0x11, 0x02, 0xff, 0x0c, 0x00];
    // 标准布局：16 字节 UID + 0xFF + 数据
    const singleUid = parseEscherBlips(
      buildBStore([{ type: 0xf01c, payload: pictPayload }])
    );
    expect(singleUid[1]).toMatchObject({ mime: "image/x-pict" });
    expect(Array.from(singleUid[1]!.data)).toEqual(pictPayload);

    // 双 UID 布局：32 字节 UID + 0xFF + 数据（手动构造 BLIP 记录体，不经 blipBodyOf 的单 UID 包装）
    const doubleUidBody = [...new Array(32).fill(0xaa), 0xff, ...pictPayload];
    const doubleUid = parseEscherBlips(
      buildBStoreRaw([{ type: 0xf01c, body: doubleUidBody }])
    );
    expect(doubleUid[1]).toMatchObject({ mime: "image/x-pict" });
    expect(Array.from(doubleUid[1]!.data)).toEqual(pictPayload);

    // 损坏数据：tag 非 0xFF（两处偏移均未命中）→ undefined，槽位仍在
    const brokenBody = [...new Array(16).fill(0x11), 0x00, 0x22, 0x33];
    const broken = parseEscherBlips(buildBStoreRaw([{ type: 0xf01c, body: brokenBody }]));
    expect(broken).toHaveLength(2);
    expect(broken[1]).toBeUndefined();

    // 截断数据：body 不足 17 字节 → undefined
    const truncatedBody = [...new Array(10).fill(0x11)];
    const truncated = parseEscherBlips(buildBStoreRaw([{ type: 0xf01c, body: truncatedBody }]));
    expect(truncated).toHaveLength(2);
    expect(truncated[1]).toBeUndefined();
  });

  it("parseEscherDrawing 按 pib 索引生成 SheetImage，PICT 生成图片且不影响后续 pib 对应关系", () => {
    const defs = F_BLIP_DEFS();
    const blips = parseEscherBlips(buildBStore(defs));
    const metrics: XlsDrawingMetrics = {
      colX: c => c * 64,
      colW: () => 64,
      rowY: r => r * 20,
      rowH: () => 20
    };
    const spContainers: number[] = [];
    for (let pib = 1; pib <= defs.length; pib++) spContainers.push(...escherRec(0xf, 0, 0xf004, makeSpWithPib(pib)));
    const spgr = escherRec(2, 1, 0xf009, new Array(16).fill(0));
    const spgrContainer = escherRec(0xf, 1, 0xf003, [...spgr, ...spContainers]);
    const drawingBuf = Uint8Array.from(
      escherRec(0xf, 0, 0xf002, [...escherRec(2, 0, 0xf008, new Array(8).fill(0)), ...spgrContainer])
    );

    const images = parseEscherDrawing(drawingBuf, blips, metrics);
    // 未知类型 pib 9 被跳过，其余 8 张按 pib 顺序产出（含 PICT）
    expect(images.map(i => i.mime)).toEqual([
      "image/png",
      "image/x-emf",
      "image/x-wmf",
      "image/x-pict",
      "image/bmp",
      "image/tiff",
      "image/jpeg",
      "image/jpeg"
    ]);
    // 锚点几何来自 ClientAnchor（A1:B5 → 0,0,64,80）
    expect(images[0]).toMatchObject({ x: 0, y: 0, w: 64, h: 80, anchor: "twoCell" });
    // PICT 槽位之后的 pib=5（DIB→BMP）仍然对应正确数据（索引不偏移）
    expect(images[3]).toMatchObject({ mime: "image/x-pict" });
    expect(Array.from(images[3].data!)).toEqual([0x11, 0x22, 0x33, 0x44]);
    expect(Array.from(images[4].data!.slice(0, 2))).toEqual([0x42, 0x4d]);
    expect(Array.from(images[1].data!)).toEqual(makeEmfBytes());
    expect(Array.from(images[2].data!)).toEqual(makeWmfBytes());
  });
});

/** 构造全局 MSODRAWINGGROUP，BSE 内嵌 BLIP 直接使用给定数据体（用于双 UID/损坏布局测试） */
function buildBStoreRaw(defs: Array<{ type: number; body: number[] }>): Uint8Array {
  const bses = defs.flatMap(d =>
    escherRec(2, 0, 0xf007, [...new Array(36).fill(0), ...escherRec(0, 0, d.type, d.body)])
  );
  const bstore = escherRec(0xf, defs.length, 0xf001, bses);
  const dgg = escherRec(0xf, 0, 0xf000, bstore);
  return Uint8Array.from(dgg);
}

/** 构造带指定 pib 图片填充的 SpContainer 子记录（FSp + FOPT pib + ClientAnchor） */
function makeSpWithPib(pib: number): number[] {
  const sp = escherRec(2, 0, 0xf00a, [...u32(pib), ...u32(0)]);
  const fopt = escherRec(3, 1, 0xf00b, [...u16(0x0104), ...u32(pib)]);
  const anchor = escherRec(0, 0, 0xf010, [
    ...u16(0), // flag
    ...u16(0), ...u16(0), // col1=0, dx1=0
    ...u16(0), ...u16(0), // row1=0, dy1=0
    ...u16(1), ...u16(0), // col2=1, dx2=0
    ...u16(4), ...u16(0) // row2=4, dy2=0
  ]);
  return [...sp, ...fopt, ...anchor];
}
