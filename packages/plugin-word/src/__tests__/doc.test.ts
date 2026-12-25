import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, ptToPx, twipToPx, type ParseContext } from "@open-loom.com/fileviewer-core";
import { buildCfb } from "../../../../test-utils/cfb-writer";
import { detectWord, parseDocument } from "../parse";
import { parseDoc } from "../doc/parse";
import type { DocParagraph, DocTable, DocDocument } from "../model";

function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  const out = new ArrayBuffer(u8.byteLength);
  new Uint8Array(out).set(u8);
  return out;
}

function createCtx(warnings: string[] = []): ParseContext {
  return {
    limits: DEFAULT_LIMITS,
    warn: code => warnings.push(code),
    progress: () => {},
    isAborted: () => false,
    throwIfAborted: () => {}
  };
}

/* ============================ 二进制构造辅助 ============================ */

function w16(b: Uint8Array, o: number, v: number): void {
  b[o] = v & 0xff;
  b[o + 1] = (v >>> 8) & 0xff;
}
function w32(b: Uint8Array, o: number, v: number): void {
  b[o] = v & 0xff;
  b[o + 1] = (v >>> 8) & 0xff;
  b[o + 2] = (v >>> 16) & 0xff;
  b[o + 3] = (v >>> 24) & 0xff;
}

/** spra 0/1：1 字节操作数 */
function sprm1(sprm: number, v: number): number[] {
  return [sprm & 0xff, (sprm >> 8) & 0xff, v & 0xff];
}
/** spra 2/4/5：2 字节操作数 */
function sprm2(sprm: number, v: number): number[] {
  return [sprm & 0xff, (sprm >> 8) & 0xff, v & 0xff, (v >>> 8) & 0xff];
}
/** spra 3：4 字节操作数 */
function sprm4(sprm: number, bytes: number[]): number[] {
  return [sprm & 0xff, (sprm >> 8) & 0xff, ...bytes];
}
/** spra 6：变长操作数（首字节为长度） */
function sprmVar(sprm: number, data: number[]): number[] {
  return [sprm & 0xff, (sprm >> 8) & 0xff, data.length, ...data];
}
/** spra 7：固定 3 字节操作数 */
function sprm7(sprm: number, bytes: number[]): number[] {
  return [sprm & 0xff, (sprm >> 8) & 0xff, ...bytes];
}

function sprmsBytes(parts: number[][]): Uint8Array {
  return Uint8Array.from(parts.flat());
}

/** 把字符串编码为 UTF-16LE 字节并返回长度（px 为单位） */
function utf16le(text: string): Uint8Array {
  const out = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i++) w16(out, i * 2, text.charCodeAt(i));
  return out;
}

const TEXT_OFF = 0xb00;

function vfc(cp: number): number {
  return TEXT_OFF + cp * 2;
}

interface ChpxEntry {
  fcStart: number;
  fcEnd: number;
  grpprl: Uint8Array | null;
}
interface PapxEntry {
  fcStart: number;
  fcEnd: number;
  istd?: number;
  sprms: Uint8Array | null;
  /** WPS 写法：cb=0 + 1 字节长度（2 字节单位）+ 正文从 off+2 开始 */
  wps?: boolean;
}

/** CHPX FKP 页（512 字节） */
function buildChpxPage(entries: ChpxEntry[]): Uint8Array {
  const page = new Uint8Array(512);
  const crun = entries.length;
  for (let i = 0; i < crun; i++) w32(page, i * 4, entries[i].fcStart);
  w32(page, crun * 4, entries[crun - 1].fcEnd);
  let cursor = 511;
  for (let i = 0; i < crun; i++) {
    const g = entries[i].grpprl;
    if (!g || g.length === 0) continue;
    const cb = g.length;
    const pos = (cursor - 1 - cb) & ~1;
    if (pos <= (crun + 1) * 4 + crun + 2) throw new Error("CHPX FKP 页空间不足");
    page[pos] = cb;
    page.set(g, pos + 1);
    cursor = pos;
    page[(crun + 1) * 4 + i] = pos / 2;
  }
  page[511] = crun;
  return page;
}

/** PAPX FKP 页（nFib=0xC1 → BX 13 字节） */
function buildPapxPage(entries: PapxEntry[]): Uint8Array {
  const page = new Uint8Array(512);
  const crun = entries.length;
  for (let i = 0; i < crun; i++) w32(page, i * 4, entries[i].fcStart);
  w32(page, crun * 4, entries[crun - 1].fcEnd);
  const bxBase = (crun + 1) * 4;
  let cursor = 511;
  for (let i = 0; i < crun; i++) {
    const e = entries[i];
    const istd = e.istd ?? 0;
    const sp = e.sprms;
    if (e.wps) {
      const spLen = sp ? sp.length : 0;
      const bodyLen = 2 + spLen + (spLen % 2);
      const pos = (cursor - 2 - bodyLen) & ~1;
      if (pos <= bxBase + crun * 13 + 2) throw new Error("PAPX FKP 页空间不足");
      page[pos] = 0;
      page[pos + 1] = bodyLen / 2;
      w16(page, pos + 2, istd);
      if (sp) page.set(sp, pos + 4);
      cursor = pos;
      page[bxBase + i * 13] = pos / 2;
      continue;
    }
    let len = 2 + (sp ? sp.length : 0);
    if (len % 2 === 0) len += 1; // grpprl 长度需为奇数：len = cb*2 - 1
    const cb = (len + 1) / 2;
    const pos = (cursor - 1 - len) & ~1;
    if (pos <= bxBase + crun * 13 + 2) throw new Error("PAPX FKP 页空间不足");
    page[pos] = cb;
    w16(page, pos + 1, istd);
    if (sp) page.set(sp, pos + 3);
    cursor = pos;
    page[bxBase + i * 13] = pos / 2;
  }
  page[511] = crun;
  return page;
}

interface DocSpec {
  text: string;
  chpx: ChpxEntry[];
  papx: PapxEntry[];
  sepGrpprl?: Uint8Array;
  data?: Uint8Array;
  flags?: number;
  ident?: number;
}

/** 组装最小 Word97 .doc（CFB） */
function assembleDoc(spec: DocSpec): Uint8Array {
  const ccp = spec.text.length;
  const wordDoc = new Uint8Array(0xc80);
  w16(wordDoc, 0, spec.ident ?? 0xa5ec);
  w16(wordDoc, 2, 0x00c1);
  w16(wordDoc, 0x0a, spec.flags ?? 0);
  w32(wordDoc, 0x4c, ccp);

  // 页 0..1 留给 FIB（0x000–0x3FF），FKP 页从 pn=2 起
  wordDoc.set(buildChpxPage(spec.chpx), 0x400); // pn=2
  wordDoc.set(buildPapxPage(spec.papx), 0x600); // pn=3
  const fcStart = spec.papx[0].fcStart;
  const fcEnd = spec.papx[spec.papx.length - 1].fcEnd;

  // PlcfbteChpx / PlcfbtePapx（规范位置在 Table 流，FKP 页在 WordDocument）
  const clx = new Uint8Array(21);
  clx[0] = 0x02;
  w32(clx, 1, 16); // lcb PlcPcd = (1+1)*4 + 1*8
  w32(clx, 5, 0); // aCP[0]
  w32(clx, 9, ccp); // aCP[1]
  // PCD @13: flags u16, fc u32, prm u16
  w16(clx, 13, 0);
  w32(clx, 15, TEXT_OFF);
  w16(clx, 19, 0);
  w32(wordDoc, 0x1a2, 0);
  w32(wordDoc, 0x1a6, clx.length);

  // 0Table：CLX（第 0 字节起）+ PlcfbteChpx @21（apn=2）+ PlcfbtePapx @33（apn=3）
  const table = new Uint8Array(21 + 12 + 12);
  table.set(clx, 0);
  w32(table, 21, fcStart);
  w32(table, 25, fcEnd);
  w32(table, 29, 2);
  w32(table, 33, fcStart);
  w32(table, 37, fcEnd);
  w32(table, 41, 3);
  w32(wordDoc, 0xfa, 21);
  w32(wordDoc, 0xfe, 12);
  w32(wordDoc, 0x102, 33);
  w32(wordDoc, 0x106, 12);

  // 正文文本（UTF-16LE）
  wordDoc.set(utf16le(spec.text), TEXT_OFF);

  const streams: { name: string; data: Uint8Array }[] = [];

  // 页面设置 SEPX + PlcfSed
  if (spec.sepGrpprl) {
    const sepxOff = 0xc00;
    w16(wordDoc, sepxOff, spec.sepGrpprl.length);
    wordDoc.set(spec.sepGrpprl, sepxOff + 2);
    const sedOff = 0xc40;
    w32(wordDoc, sedOff, 0); // aCP[0]
    w32(wordDoc, sedOff + 4, ccp); // aCP[1]
    w32(wordDoc, sedOff + 8, sepxOff); // SED.fcSepx
    w32(wordDoc, 0xca, sedOff);
    w32(wordDoc, 0xce, 20);
  }

  streams.push({ name: "WordDocument", data: wordDoc });
  streams.push({ name: "0Table", data: table });
  if (spec.data) streams.push({ name: "Data", data: spec.data });
  return buildCfb(streams);
}

/* ============================ 主样本 ============================ */

// CP：0..3 标题｜4 \r｜5..11 正文｜12..13 粗体｜14 。｜15 \r｜16..18 第二段｜19 \x0b｜20..22 换行后｜23 \r
//     24 甲｜25 \x07｜26 乙｜27 \x07｜28 \x07（row mark）｜29..32 表后段落｜33 \r
const MAIN_TEXT = "测试标题\r正文第一段，含粗体。\r第二段\u000b换行后\r甲\u0007乙\u0007\u0007表后段落\r";

function mainDocSpec(): DocSpec {
  const titleChpx = sprmsBytes([
    sprm1(0x0835, 1), // CFBold
    sprm2(0x4a43, 32), // CHps 16pt
    sprm1(0x2a42, 6) // CIco 红
  ]);
  const boldChpx = sprmsBytes([sprm1(0x0835, 1)]);
  const chpx: ChpxEntry[] = [
    { fcStart: vfc(0), fcEnd: vfc(5), grpprl: titleChpx },
    { fcStart: vfc(5), fcEnd: vfc(12), grpprl: null },
    { fcStart: vfc(12), fcEnd: vfc(14), grpprl: boldChpx },
    { fcStart: vfc(14), fcEnd: vfc(16), grpprl: null },
    { fcStart: vfc(16), fcEnd: vfc(34), grpprl: null }
  ];

  const p0 = sprmsBytes([
    sprm1(0x2403, 1) // PJc center
  ]);
  const p1 = sprmsBytes([
    sprm1(0x2403, 3), // justify
    sprm1(0x2407, 1), // pageBreakBefore
    sprm2(0x840f, 720), // dxaLeft 720 twips
    sprm2(0x8411, 420), // dxaLeft1 首行缩进 420 twips
    sprm2(0xa413, 120), // dyaBefore 120 twips → 6pt
    sprm2(0xa414, 240), // dyaAfter 240 twips → 12pt
    sprm4(0x6412, [360 & 0xff, 360 >> 8, 1, 0]) // lspd: 360, fMultLine=1 → 1.5 倍
  ]);
  const p2 = sprmsBytes([
    sprm4(0x6412, [0x20, 0xfe, 0, 0]) // dyaLine=-480（exact 24pt）, fMultLine=0
  ]);
  const cellProps = sprmsBytes([sprm1(0x2416, 1)]); // inTable
  // TDefTable：itcMac=2，列边界 0 / 2880 / 5760 twips
  const tdef = [sprmVar(0xd608, [2, 0x00, 0x00, 0x40, 0x0b, 0x80, 0x16])];
  const ttpProps = sprmsBytes([
    sprm1(0x2416, 1), // inTable
    sprm1(0x2417, 1), // ttp
    sprm2(0x9407, 480), // dyaRowHeight → 24px
    ...tdef
  ]);
  const p6 = sprmsBytes([
    sprm4(0x6426, [8, 1, 0, 0]) // PBrcBottom: 1pt 黑线
  ]);

  const papx: PapxEntry[] = [
    { fcStart: vfc(0), fcEnd: vfc(5), sprms: p0 },
    { fcStart: vfc(5), fcEnd: vfc(16), sprms: p1 },
    { fcStart: vfc(16), fcEnd: vfc(24), sprms: p2 },
    { fcStart: vfc(24), fcEnd: vfc(26), sprms: cellProps }, // cell1 "甲" + \x07
    { fcStart: vfc(26), fcEnd: vfc(28), sprms: cellProps }, // cell2 "乙" + \x07
    { fcStart: vfc(28), fcEnd: vfc(29), sprms: ttpProps }, // 空 Ttp 段落（row mark）
    { fcStart: vfc(29), fcEnd: vfc(34), sprms: p6 }
  ];

  const sepGrpprl = sprmsBytes([
    sprm2(0xb01f, 12240), // SXaPage 8.5in
    sprm2(0xb020, 15840), // SYaPage 11in
    sprm2(0xb021, 1800), // SDxaLeft
    sprm2(0xb022, 1440), // SDxaRight
    sprm2(0xb023, 1440), // SDyaTop
    sprm2(0xb024, 1440) // SDyaBottom
  ]);

  return { text: MAIN_TEXT, chpx, papx, sepGrpprl };
}

function parseMain(warnings: string[] = []): DocDocument {
  const bytes = assembleDoc(mainDocSpec());
  return parseDoc(toArrayBuffer(bytes), createCtx(warnings));
}

/* ============================ 用例 ============================ */

describe("detectWord / parseDocument：.doc 容器", () => {
  it("识别含 WordDocument 流的 CFB，并解析出文档", () => {
    const buf = toArrayBuffer(assembleDoc(mainDocSpec()));
    expect(detectWord(buf)).toBe(100);
    const doc = parseDocument(buf, createCtx());
    expect(doc.format).toBe("doc");
    expect(doc.blocks.length).toBe(5);
  });

  it("CFB 无 WordDocument 流：UNSUPPORTED_FORMAT", () => {
    const cfb = buildCfb([{ name: "Workbook", data: new Uint8Array(4096) }]);
    const buf = toArrayBuffer(cfb);
    expect(detectWord(buf)).toBe(0);
    try {
      parseDocument(buf, createCtx());
      throw new Error("应抛出错误");
    } catch (err) {
      expect((err as { code?: string }).code).toBe("UNSUPPORTED_FORMAT");
    }
  });

  it("Word 6/95（wIdent=0xA5DC）与非法 wIdent：UNSUPPORTED_FORMAT", () => {
    for (const ident of [0xa5dc, 0x1234]) {
      const spec = mainDocSpec();
      spec.ident = ident;
      try {
        parseDoc(toArrayBuffer(assembleDoc(spec)), createCtx());
        throw new Error("应抛出错误");
      } catch (err) {
        expect((err as { code?: string }).code).toBe("UNSUPPORTED_FORMAT");
      }
    }
  });

  it("加密文档（fEncrypted）：ENCRYPTED", () => {
    const spec = mainDocSpec();
    spec.flags = 0x0100;
    try {
      parseDoc(toArrayBuffer(assembleDoc(spec)), createCtx());
      throw new Error("应抛出错误");
    } catch (err) {
      expect((err as { code?: string }).code).toBe("ENCRYPTED");
    }
  });
});

describe("parseDoc：段落与字符格式", () => {
  it("页面设置来自 SEPX", () => {
    const doc = parseMain();
    expect(doc.pageWidthPx).toBeCloseTo(twipToPx(12240), 1); // 816
    expect(doc.pageHeightPx).toBeCloseTo(twipToPx(15840), 1); // 1056
    expect(doc.marginLeftPx).toBeCloseTo(twipToPx(1800), 1); // 120
    expect(doc.marginRightPx).toBeCloseTo(96, 1);
    expect(doc.marginTopPx).toBeCloseTo(96, 1);
    expect(doc.marginBottomPx).toBeCloseTo(96, 1);
  });

  it("无 SEPX 时使用默认 A4 + 96px 边距", () => {
    const spec = mainDocSpec();
    spec.sepGrpprl = undefined;
    const doc = parseDoc(toArrayBuffer(assembleDoc(spec)), createCtx());
    expect(doc.pageWidthPx).toBeCloseTo(793.7, 1);
    expect(doc.pageHeightPx).toBeCloseTo(1122.5, 1);
    expect(doc.marginLeftPx).toBe(96);
  });

  it("标题段：居中、粗体、16pt、红色", () => {
    const doc = parseMain();
    const p = doc.blocks[0] as DocParagraph;
    expect(p.kind).toBe("paragraph");
    expect(p.align).toBe("center");
    expect(p.runs).toHaveLength(1);
    expect(p.runs[0].text).toBe("测试标题");
    expect(p.runs[0].bold).toBe(true);
    expect(p.runs[0].sizePt).toBe(16);
    expect(p.runs[0].color).toBe("#ff0000");
  });

  it("正文段：两端对齐、缩进、段距、1.5 倍行距、段前分页、混合字符格式", () => {
    const doc = parseMain();
    const p = doc.blocks[1] as DocParagraph;
    expect(p.align).toBe("justify");
    expect(p.marginLeftPx).toBeCloseTo(twipToPx(720), 1); // 720 twips = 48px
    expect(p.firstLinePx).toBeCloseTo(twipToPx(420), 1); // 420 twips = 28px
    expect(p.spaceBeforePt).toBe(6);
    expect(p.spaceAfterPt).toBe(12);
    expect(p.lineSpacing).toBeCloseTo(1.5, 2);
    expect(p.pageBreakBefore).toBe(true);
    expect(p.runs.map(r => r.text)).toEqual(["正文第一段，含", "粗体", "。"]);
    expect(p.runs[0].bold).toBeUndefined();
    expect(p.runs[0].color).toBe("#000000");
    expect(p.runs[0].sizePt).toBe(10.5);
    expect(p.runs[1].bold).toBe(true);
    expect(p.runs[2].bold).toBeUndefined();
  });

  it("手动换行（\\x0b）与固定行距", () => {
    const doc = parseMain();
    const p = doc.blocks[2] as DocParagraph;
    expect(p.lineSpacingPt).toBe(24);
    expect(p.lineSpacing).toBeUndefined();
    expect(p.runs.map(r => r.text)).toEqual(["第二段", "\n", "换行后"]);
  });

  it("表后段：底边框", () => {
    const doc = parseMain();
    const p = doc.blocks[4] as DocParagraph;
    expect(p.runs.map(r => r.text).join("")).toBe("表后段落");
    expect(p.borderBottom).toBeDefined();
    expect(p.borderBottom!.color).toBe("#000000");
    expect(p.borderBottom!.widthPx).toBeCloseTo(ptToPx(1), 2);
  });

  it("告警：不误报图片/对象/列表/样式/页眉页脚", () => {
    const warnings: string[] = [];
    parseMain(warnings);
    expect(warnings).not.toContain("doc.header");
    expect(warnings).not.toContain("doc.image");
    expect(warnings).not.toContain("doc.object");
    expect(warnings).not.toContain("doc.list");
    expect(warnings).not.toContain("doc.note");
    expect(warnings).not.toContain("doc.styles");
  });
});

describe("parseDoc：表格", () => {
  it("两列表格：列宽、行高、单元格文本", () => {
    const doc = parseMain();
    const table = doc.blocks[3] as DocTable;
    expect(table.kind).toBe("table");
    expect(table.colWidthsPx).toHaveLength(2);
    expect(table.colWidthsPx[0]).toBeCloseTo(twipToPx(2880), 1); // 144
    expect(table.colWidthsPx[1]).toBeCloseTo(twipToPx(2880), 1);
    expect(table.rows).toHaveLength(1);
    expect(table.rows[0].heightPx).toBeCloseTo(twipToPx(480), 1); // 24
    const cells = table.rows[0].cells;
    expect(cells).toHaveLength(2);
    expect(cells[0].widthPx).toBeCloseTo(twipToPx(2880), 1); // 2880 twips = 192px
    const c0 = cells[0].blocks[0] as DocParagraph;
    const c1 = cells[1].blocks[0] as DocParagraph;
    expect(c0.runs.map(r => r.text).join("")).toBe("甲");
    expect(c1.runs.map(r => r.text).join("")).toBe("乙");
  });

  it("兼容 WPS：cb=0 单字节长度 PAPX、spra7 3 字节操作数、itc 偏移 1 的 TDefTable", () => {
    const text = "甲\u0007乙\u0007\u0007尾\r";
    const cellProps = sprmsBytes([sprm1(0x2416, 1)]); // inTable
    const brc = [4, 1, 0, 0]; // 0.5pt 单黑线
    // TC80：grf=0x0080（vertAlign=1 垂直居中）+ 四边边框
    const tc80 = [0x80, 0x00, 0, 0, ...brc, ...brc, ...brc, ...brc];
    // WPS TDefTable：前导 0x00 + itc(1B) + 边界 i16(3) + TC80 × 2
    const wpsTdef = [0x00, 2, 0x00, 0x00, 0x40, 0x0b, 0x80, 0x16, ...tc80, ...tc80];
    const ttpProps = sprmsBytes([
      sprm7(0xf618, [0x03, 0x00, 0x00]), // spra7 固定 3 字节，不应破坏后续 sprm 对齐
      sprm1(0x2416, 1),
      sprm1(0x2417, 1),
      sprm2(0x9407, 480),
      sprmVar(0xd608, wpsTdef),
      sprmVar(0xd605, [...brc, ...brc, ...brc, ...brc, ...brc, ...brc])
    ]);
    const spec: DocSpec = {
      text,
      chpx: [{ fcStart: vfc(0), fcEnd: vfc(7), grpprl: null }],
      papx: [
        { fcStart: vfc(0), fcEnd: vfc(2), sprms: cellProps, wps: true },
        { fcStart: vfc(2), fcEnd: vfc(4), sprms: cellProps, wps: true },
        { fcStart: vfc(4), fcEnd: vfc(5), sprms: ttpProps, wps: true },
        { fcStart: vfc(5), fcEnd: vfc(7), sprms: null, wps: true }
      ]
    };
    const doc = parseDoc(toArrayBuffer(assembleDoc(spec)), createCtx());
    const table = doc.blocks[0] as DocTable;
    expect(table.kind).toBe("table");
    expect(table.colWidthsPx).toHaveLength(2);
    expect(table.colWidthsPx[0]).toBeCloseTo(twipToPx(2880), 1);
    expect(table.colWidthsPx[1]).toBeCloseTo(twipToPx(2880), 1);
    expect(table.borders?.top?.widthPx).toBeGreaterThan(0);
    expect(table.rows).toHaveLength(1);
    expect(table.rows[0].heightPx).toBeCloseTo(twipToPx(480), 1);
    const cells = table.rows[0].cells;
    expect(cells).toHaveLength(2);
    expect((cells[0].blocks[0] as DocParagraph).runs.map(r => r.text).join("")).toBe("甲");
    expect((cells[1].blocks[0] as DocParagraph).runs.map(r => r.text).join("")).toBe("乙");
    expect(cells[0].vAlign).toBe("center");
    expect(cells[0].borders?.top?.widthPx).toBeGreaterThan(0);
    expect(cells[0].borders?.left?.widthPx).toBeGreaterThan(0);
    const tail = doc.blocks[1] as DocParagraph;
    expect(tail.kind).toBe("paragraph");
    expect(tail.runs.map(r => r.text).join("")).toBe("尾");
  });

  it("解析表格定位/对齐与默认单元格内边距 sprm", () => {
    const text = "甲\u0007乙\u0007\u0007尾\r";
    const cellProps = sprmsBytes([sprm1(0x2416, 1)]);
    const tc80 = [0x80, 0x00, 0, 0, 4, 1, 0, 0, 4, 1, 0, 0, 4, 1, 0, 0, 4, 1, 0, 0];
    const wpsTdef = [0x00, 2, 0x00, 0x00, 0x40, 0x0b, 0x80, 0x16, ...tc80, ...tc80];
    const ttpProps = sprmsBytes([
      sprm1(0x2416, 1),
      sprm1(0x2417, 1),
      sprm1(0x360d, 0x60), // pcVert=2 相对前段底部，pcHorz=1 相对左页边距
      sprm2(0x940e, 0xfffc), // 水平居中
      sprm2(0x940f, 294), // 纵向偏移 294 twips
      sprmVar(0xd634, [0, 1, 0x05, 0x03, 0x00, 0x00]), // 上下内边距 0
      sprmVar(0xd634, [0, 1, 0x0a, 0x03, 0x6c, 0x00]), // 左右内边距 108 twips
      sprmVar(0xd608, wpsTdef)
    ]);
    const spec: DocSpec = {
      text,
      chpx: [{ fcStart: vfc(0), fcEnd: vfc(7), grpprl: null }],
      papx: [
        { fcStart: vfc(0), fcEnd: vfc(2), sprms: cellProps, wps: true },
        { fcStart: vfc(2), fcEnd: vfc(4), sprms: cellProps, wps: true },
        { fcStart: vfc(4), fcEnd: vfc(5), sprms: ttpProps, wps: true },
        { fcStart: vfc(5), fcEnd: vfc(7), sprms: null, wps: true }
      ]
    };
    const doc = parseDoc(toArrayBuffer(assembleDoc(spec)), createCtx());
    const table = doc.blocks[0] as DocTable;
    expect(table.kind).toBe("table");
    expect(table.align).toBe("center");
    expect(table.fixedLayout).toBe(true);
    expect(table.spaceBeforePx).toBeCloseTo(twipToPx(294), 2);
    const cell = table.rows[0].cells[0];
    expect(cell.marginTopPx).toBe(0);
    expect(cell.marginBottomPx).toBe(0);
    expect(cell.marginLeftPx).toBeCloseTo(twipToPx(108), 2);
    expect(cell.marginRightPx).toBeCloseTo(twipToPx(108), 2);
  });
});

describe("parseDoc：内嵌图片", () => {
  const PNG_1X1 = Uint8Array.from(
    atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="),
    c => c.charCodeAt(0)
  );

  function makeImageDoc(): Uint8Array {
    // 文本："图：<0x01>\r" → cp0 图｜cp1 ：｜cp2 0x01｜cp3 \r
    const text = "图：\u0001\r";
    const picChpx = sprmsBytes([sprm4(0x6a03, [0, 0, 0, 0])]); // CPicLocation = 0 (Data 流偏移)
    const chpx: ChpxEntry[] = [
      { fcStart: vfc(0), fcEnd: vfc(2), grpprl: null },
      { fcStart: vfc(2), fcEnd: vfc(3), grpprl: picChpx },
      { fcStart: vfc(3), fcEnd: vfc(4), grpprl: null }
    ];
    const papx: PapxEntry[] = [{ fcStart: vfc(0), fcEnd: vfc(4), sprms: null }];
    // Data 流：0..4 lcb；28 dxaGoal=1440；30 dyaGoal=720；0x40 起为 PNG 数据
    const data = new Uint8Array(0x40 + PNG_1X1.length);
    w32(data, 0, data.length);
    w16(data, 28, 1440); // 96px
    w16(data, 30, 720); // 48px
    data.set(PNG_1X1, 0x40);
    return assembleDoc({ text, chpx, papx, data });
  }

  it("Data 流中的 PNG 被注册为 asset，并按 PICF 显示尺寸输出", () => {
    const warnings: string[] = [];
    const doc = parseDoc(toArrayBuffer(makeImageDoc()), createCtx(warnings));
    const p = doc.blocks[0] as DocParagraph;
    expect(p.runs.map(r => r.text).join("")).toBe("图：");
    const img = p.runs.find(r => r.image)?.image;
    expect(img).toBeDefined();
    expect(img!.asset).toBe("img1");
    expect(img!.w).toBeCloseTo(96, 1);
    expect(img!.h).toBeCloseTo(48, 1);
    const asset = doc.assets["img1"];
    expect(asset?.mime).toBe("image/png");
    expect(asset?.data!.length).toBe(PNG_1X1.length);
    expect(warnings).not.toContain("doc.image");
  });

  it("Data 流缺失时降级为占位并给出 doc.image 告警", () => {
    const text = "图：\u0001\r";
    const picChpx = sprmsBytes([sprm4(0x6a03, [0, 0, 0, 0])]);
    const bytes = assembleDoc({
      text,
      chpx: [
        { fcStart: vfc(0), fcEnd: vfc(2), grpprl: null },
        { fcStart: vfc(2), fcEnd: vfc(3), grpprl: picChpx },
        { fcStart: vfc(3), fcEnd: vfc(4), grpprl: null }
      ],
      papx: [{ fcStart: vfc(0), fcEnd: vfc(4), sprms: null }]
    });
    const warnings: string[] = [];
    const doc = parseDoc(toArrayBuffer(bytes), createCtx(warnings));
    const p = doc.blocks[0] as DocParagraph;
    const img = p.runs.find(r => r.image)?.image;
    expect(img?.label).toContain("图片");
    expect(warnings).toContain("doc.image");
  });

  /** 最小 EMF：88 字节头 + EMR_EOF（20 字节）；rclFrame 与 szlDevice 均按目标 px 写入 */
  function makeEmf(wPx: number, hPx: number): Uint8Array {
    const total = 88 + 20;
    const b = new Uint8Array(total);
    const dv = new DataView(b.buffer);
    const frameW = Math.round((wPx * 2540) / 96);
    const frameH = Math.round((hPx * 2540) / 96);
    dv.setUint32(0, 1, true); // iType = EMR_HEADER
    dv.setUint32(4, 88, true); // nSize
    dv.setInt32(16, frameW, true);
    dv.setInt32(20, frameH, true); // rclBounds
    dv.setInt32(32, frameW, true);
    dv.setInt32(36, frameH, true); // rclFrame（0.01mm）
    b.set([0x20, 0x45, 0x4d, 0x46], 40); // " EMF"
    dv.setUint32(44, 0x00010000, true); // nVersion
    dv.setUint32(48, total, true); // nBytes
    dv.setUint32(52, 2, true); // nRecords
    dv.setUint16(56, 1, true); // nHandles
    dv.setInt32(72, wPx, true);
    dv.setInt32(76, hPx, true); // szlDevice（px）
    dv.setInt32(80, 25, true);
    dv.setInt32(84, 25, true); // szlMillimeters（mm）
    dv.setUint32(88, 14, true); // EMR_EOF
    dv.setUint32(92, 20, true);
    return b;
  }

  /** 最小 WMF：22 字节 placeable 头 + 18 字节标准头 + 6 字节 EOF 记录 */
  function makeWmf(wPx: number, hPx: number): Uint8Array {
    const b = new Uint8Array(46);
    const dv = new DataView(b.buffer);
    dv.setUint32(0, 0x9ac6cdd7, true); // placeable key
    dv.setUint16(4, 0, true); // hmf
    dv.setInt16(6, 0, true);
    dv.setInt16(8, 0, true);
    dv.setInt16(10, Math.round(wPx * 15), true); // bbox（1440 twips/inch）
    dv.setInt16(12, Math.round(hPx * 15), true);
    dv.setUint16(14, 1440, true); // inch
    dv.setUint32(16, 0, true); // reserved
    dv.setUint16(20, 0, true); // checksum
    dv.setUint16(22, 1, true); // mtType
    dv.setUint16(24, 9, true); // mtHeaderSize（字）
    dv.setUint16(26, 0x0300, true); // mtVersion
    dv.setUint32(28, 12, true); // mtSize（字）
    dv.setUint16(32, 0, true); // mtNoObjects
    dv.setUint32(34, 3, true); // mtMaxRecord
    dv.setUint16(38, 0, true); // mtNoParameters
    dv.setUint32(40, 3, true); // EOF 记录
    dv.setUint16(44, 0, true);
    return b;
  }

  /** 把指定图片字节放入 Data 流 PICF（cbHeader=0x40）的 .doc */
  function makePictDoc(imageBytes: Uint8Array): Uint8Array {
    const text = "图：\u0001\r";
    const picChpx = sprmsBytes([sprm4(0x6a03, [0, 0, 0, 0])]);
    const data = new Uint8Array(0x40 + imageBytes.length);
    w32(data, 0, data.length); // lcb
    w16(data, 4, 0x40); // cbHeader
    w16(data, 28, 1440); // dxaGoal = 96px
    w16(data, 30, 720); // dyaGoal = 48px
    data.set(imageBytes, 0x40);
    return assembleDoc({
      text,
      chpx: [
        { fcStart: vfc(0), fcEnd: vfc(2), grpprl: null },
        { fcStart: vfc(2), fcEnd: vfc(3), grpprl: picChpx },
        { fcStart: vfc(3), fcEnd: vfc(4), grpprl: null }
      ],
      papx: [{ fcStart: vfc(0), fcEnd: vfc(4), sprms: null }],
      data
    });
  }

  it("PICF（cbHeader=0x44）内嵌 OfficeArt 容器时提取其中的 PNG，并按 dxaGoal/dyaGoal 与 mx/my 缩放输出", () => {
    // 仅需合法 PNG 块结构（findImageInRange/pngSize 不校验 CRC 与像素数据）
    const png = new Uint8Array(8 + 25 + 12);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    const dv = new DataView(png.buffer);
    dv.setUint32(8, 13, false);
    png.set([0x49, 0x48, 0x44, 0x52], 12);
    dv.setUint32(16, 706, false);
    dv.setUint32(20, 632, false);
    png.set([0x49, 0x45, 0x4e, 0x44], 37);

    const picChpx = sprmsBytes([sprm4(0x6a03, [0, 0, 0, 0]), sprm1(0x0855, 1)]); // CPicLocation=0 + CFSpec
    const data = new Uint8Array(68 + 179 + png.length);
    w32(data, 0, data.length);
    w16(data, 4, 0x44); // cbHeader
    w16(data, 6, 100); // mfp.mm = MM_SHAPEFILE
    w16(data, 28, 14120); // dxaGoal = 941.33px（裁剪前绝对尺寸）
    w16(data, 30, 12640); // dyaGoal = 842.67px
    w16(data, 32, 500); // mx = 50%
    w16(data, 34, 500); // my = 50%
    data.set(png, 68 + 179);
    const bytes = assembleDoc({
      text: "\u0001\r",
      chpx: [{ fcStart: vfc(0), fcEnd: vfc(2), grpprl: picChpx }],
      papx: [{ fcStart: vfc(0), fcEnd: vfc(2), sprms: null }],
      data
    });
    const warnings: string[] = [];
    const doc = parseDoc(toArrayBuffer(bytes), createCtx(warnings));
    const p = doc.blocks[0] as DocParagraph;
    const img = p.runs.find(r => r.image)?.image;
    expect(img?.asset).toBe("img1");
    expect(img!.w).toBeCloseTo((14120 / 15) * 0.5, 2);
    expect(img!.h).toBeCloseTo((12640 / 15) * 0.5, 2);
    expect(doc.assets["img1"]?.mime).toBe("image/png");
    expect(doc.assets["img1"]?.data!.length).toBe(png.length);
    expect(warnings).not.toContain("doc.image");
  });

  it("PICF 中的 EMF 解析为 image/x-emf 资产并按元文件尺寸输出", () => {
    const emf = makeEmf(120, 60);
    const warnings: string[] = [];
    const doc = parseDoc(toArrayBuffer(makePictDoc(emf)), createCtx(warnings));
    const p = doc.blocks[0] as DocParagraph;
    const img = p.runs.find(r => r.image)?.image;
    expect(img?.asset).toBe("img1");
    const asset = doc.assets["img1"];
    expect(asset?.mime).toBe("image/x-emf");
    expect(asset?.data!.length).toBe(emf.length);
    expect(img!.w).toBeGreaterThan(0);
    expect(img!.h).toBeGreaterThan(0);
    expect(img!.w / img!.h).toBeCloseTo(2, 1);
    expect(img!.w).toBeLessThanOrEqual(600);
    expect(warnings).not.toContain("doc.image");
    expect(warnings).not.toContain("doc.object");
  });

  it("PICF 中的 WMF 解析为 image/x-wmf 资产并按元文件尺寸输出", () => {
    const wmf = makeWmf(120, 60);
    const warnings: string[] = [];
    const doc = parseDoc(toArrayBuffer(makePictDoc(wmf)), createCtx(warnings));
    const p = doc.blocks[0] as DocParagraph;
    const img = p.runs.find(r => r.image)?.image;
    expect(img?.asset).toBe("img1");
    const asset = doc.assets["img1"];
    expect(asset?.mime).toBe("image/x-wmf");
    expect(asset?.data!.length).toBe(wmf.length);
    expect(img!.w).toBeGreaterThan(0);
    expect(img!.h).toBeGreaterThan(0);
    expect(img!.w / img!.h).toBeCloseTo(2, 1);
    expect(warnings).not.toContain("doc.image");
  });

  it("PICF 中的 TIFF/BMP 按签名识别入库（不再落入不支持占位）", () => {
    // TIFF：仅需最小 II*\0 头（尺寸走兜底）
    const tiff = new Uint8Array([0x49, 0x49, 0x2a, 0x00, 8, 0, 0, 0, 0, 0, 0, 0]);
    const warningsT: string[] = [];
    const docT = parseDoc(toArrayBuffer(makePictDoc(tiff)), createCtx(warningsT));
    const imgT = (docT.blocks[0] as DocParagraph).runs.find(r => r.image)?.image;
    expect(imgT?.asset).toBe("img1");
    expect(docT.assets["img1"]?.mime).toBe("image/tiff");
    expect(warningsT).not.toContain("doc.image");

    // BMP：14 字节文件头 + 40 字节 BITMAPINFOHEADER（2×2 24 位像素）
    const bmp = new Uint8Array(54 + 16);
    const dv = new DataView(bmp.buffer);
    bmp[0] = 0x42;
    bmp[1] = 0x4d;
    dv.setUint32(2, bmp.length, true);
    dv.setUint32(10, 54, true);
    dv.setUint32(14, 40, true);
    dv.setInt32(18, 2, true);
    dv.setInt32(22, 2, true);
    dv.setUint16(26, 1, true);
    dv.setUint16(28, 24, true);
    const warningsB: string[] = [];
    const docB = parseDoc(toArrayBuffer(makePictDoc(bmp)), createCtx(warningsB));
    const imgB = (docB.blocks[0] as DocParagraph).runs.find(r => r.image)?.image;
    expect(imgB?.asset).toBe("img1");
    expect(docB.assets["img1"]?.mime).toBe("image/bmp");
    expect(docB.assets["img1"]?.data!.length).toBe(bmp.length);
    expect(warningsB).not.toContain("doc.image");
  });
});
