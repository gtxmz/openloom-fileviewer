import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, ptToPx, twipToPx, type ParseContext } from "@open-loom.com/fileviewer-core";
import { buildCfb } from "../../../../test-utils/cfb-writer";
import { parseDoc } from "../doc/parse";
import type { DocBlock, DocParagraph, DocTable, DocTableCell } from "../model";

/* ============================ 基础辅助 ============================ */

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

function u16le(v: number): number[] {
  return [v & 0xff, (v >>> 8) & 0xff];
}
function u32le(v: number): number[] {
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
}

function sprm1(sprm: number, v: number): number[] {
  return [sprm & 0xff, (sprm >> 8) & 0xff, v & 0xff];
}
function sprm2(sprm: number, v: number): number[] {
  return [sprm & 0xff, (sprm >> 8) & 0xff, v & 0xff, (v >>> 8) & 0xff];
}
function sprm4(sprm: number, bytes: number[]): number[] {
  return [sprm & 0xff, (sprm >> 8) & 0xff, ...bytes];
}
function sprmVar(sprm: number, data: number[]): number[] {
  return [sprm & 0xff, (sprm >> 8) & 0xff, data.length, ...data];
}
function sprms(...parts: number[][]): Uint8Array {
  return Uint8Array.from(parts.flat());
}

function utf16le(text: string): Uint8Array {
  const out = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i++) w16(out, i * 2, text.charCodeAt(i));
  return out;
}

/** SEPX 区固定起点（WordDocument 流内，每个 SEPX 占 0x100 槽） */
const W_SEPX_BASE = 0x3000;

/* ============================ FKP 分页打包 ============================ */

interface ChpxSlot {
  startCp: number;
  endCp: number;
  grpprl: Uint8Array | null;
}
interface PapxSlot {
  startCp: number;
  endCp: number;
  grpprl: Uint8Array | null;
  istd: number;
}

function fitsPage(entries: Array<{ grpprl: Uint8Array | null }>, list: number[], kind: "chpx" | "papx"): boolean {
  const c = list.length;
  if (c === 0) return true;
  const headerEnd = kind === "chpx" ? (c + 1) * 4 + c : (c + 1) * 4 + c * 13;
  let cursor = 511;
  for (const idx of list) {
    const g = entries[idx].grpprl;
    if (!g || g.length === 0) continue;
    if (kind === "chpx") {
      if (g.length > 255) return false;
      const pos = (cursor - 1 - g.length) & ~1;
      if (pos <= headerEnd + 2) return false;
      cursor = pos;
    } else {
      let len = 2 + g.length;
      if (len % 2 === 0) len += 1;
      if ((len + 1) / 2 > 64) return false;
      const pos = (cursor - 1 - len) & ~1;
      if (pos <= headerEnd + 2) return false;
      cursor = pos;
    }
  }
  return true;
}

function packIndexes(entries: Array<{ grpprl: Uint8Array | null }>, kind: "chpx" | "papx"): number[][] {
  const groups: number[][] = [];
  let cur: number[] = [];
  for (let i = 0; i < entries.length; i++) {
    const trial = [...cur, i];
    if (fitsPage(entries, trial, kind)) {
      cur = trial;
    } else {
      if (cur.length === 0) throw new Error("FKP 条目过大");
      groups.push(cur);
      cur = [i];
      if (!fitsPage(entries, cur, kind)) throw new Error("FKP 条目过大");
    }
  }
  if (cur.length) groups.push(cur);
  if (groups.length === 0) groups.push([]);
  return groups;
}

function writeChpxPage(
  page: Uint8Array,
  idxs: number[],
  entries: ChpxSlot[],
  vfc: (cp: number) => number
): void {
  const c = idxs.length;
  if (c === 0) return;
  for (let i = 0; i < c; i++) w32(page, i * 4, vfc(entries[idxs[i]].startCp));
  w32(page, c * 4, vfc(entries[idxs[c - 1]].endCp));
  let cursor = 511;
  for (let i = 0; i < c; i++) {
    const g = entries[idxs[i]].grpprl;
    if (!g || g.length === 0) continue;
    const cb = g.length;
    const pos = (cursor - 1 - cb) & ~1;
    page[pos] = cb;
    page.set(g, pos + 1);
    cursor = pos;
    page[(c + 1) * 4 + i] = pos >> 1;
  }
  page[511] = c;
}

function writePapxPage(
  page: Uint8Array,
  idxs: number[],
  entries: PapxSlot[],
  vfc: (cp: number) => number
): void {
  const c = idxs.length;
  if (c === 0) return;
  for (let i = 0; i < c; i++) w32(page, i * 4, vfc(entries[idxs[i]].startCp));
  w32(page, c * 4, vfc(entries[idxs[c - 1]].endCp));
  const bxBase = (c + 1) * 4;
  let cursor = 511;
  for (let i = 0; i < c; i++) {
    const e = entries[idxs[i]];
    const sp = e.grpprl;
    let len = 2 + (sp ? sp.length : 0);
    if (len % 2 === 0) len += 1;
    const cb = (len + 1) / 2;
    const pos = (cursor - 1 - len) & ~1;
    page[pos] = cb;
    w16(page, pos + 1, e.istd);
    if (sp) page.set(sp, pos + 3);
    cursor = pos;
    page[bxBase + i * 13] = pos >> 1;
  }
  page[511] = c;
}

function writePbte(
  word: Uint8Array,
  off: number,
  groups: number[][],
  entries: Array<{ startCp: number; endCp: number }>,
  vfc: (cp: number) => number,
  pnBase: number
): void {
  const n = groups.length;
  for (let i = 0; i < n; i++) {
    w32(word, off + i * 4, vfc(entries[groups[i][0]].startCp));
  }
  const lastGroup = groups[n - 1];
  w32(word, off + n * 4, vfc(entries[lastGroup[lastGroup.length - 1]].endCp));
  for (let i = 0; i < n; i++) w32(word, off + (n + 1) * 4 + i * 4, pnBase + i);
}

/* ============================ 文档构造器 ============================ */

class Rich {
  main = "";
  fn = "";
  hdd = "";
  edn = "";
  chpx: ChpxSlot[] = [];
  papx: PapxSlot[] = [];
  sepx: Uint8Array[] = [];
  private chunks: Uint8Array[] = [];
  private chunkTotal = 0;
  private regs: Array<{ off: number; fc: number; lcb: number }> = [];
  dataStream?: Uint8Array;

  private seg(
    content: string,
    marker: string,
    papxGrp: Uint8Array | null,
    istd = 0,
    chpxGrp: Uint8Array | null = null
  ): { startCp: number; markerCp: number } {
    const startCp = this.main.length;
    this.main += content;
    const markerCp = this.main.length;
    this.main += marker;
    const endCp = this.main.length;
    this.papx.push({ startCp, endCp, grpprl: papxGrp, istd });
    this.chpx.push({ startCp, endCp, grpprl: chpxGrp });
    return { startCp, markerCp };
  }

  para(content: string, opt: { papx?: Uint8Array | null; istd?: number; chpx?: Uint8Array | null } = {}): number {
    return this.seg(content, "\r", opt.papx ?? null, opt.istd ?? 0, opt.chpx ?? null).startCp;
  }

  runs(
    runs: Array<{ text: string; chpx?: Uint8Array | null }>,
    opt: { papx?: Uint8Array | null; istd?: number } = {}
  ): number {
    const startCp = this.main.length;
    for (const r of runs) {
      const s = this.main.length;
      this.main += r.text;
      const e = this.main.length;
      this.chpx.push({ startCp: s, endCp: e, grpprl: r.chpx ?? null });
    }
    const mStart = this.main.length;
    this.main += "\r";
    const endCp = this.main.length;
    const last = this.chpx[this.chpx.length - 1];
    if (last && last.endCp === mStart) {
      last.endCp = endCp;
    } else {
      this.chpx.push({ startCp: mStart, endCp, grpprl: null });
    }
    this.papx.push({ startCp, endCp, grpprl: opt.papx ?? null, istd: opt.istd ?? 0 });
    return startCp;
  }

  cell(content: string, papxGrp: Uint8Array | null): number {
    return this.seg(content, "\u0007", papxGrp, 0, null).startCp;
  }

  ttp(papxGrp: Uint8Array | null): number {
    return this.seg("", "\u0007", papxGrp, 0, null).startCp;
  }

  addTable(data: Uint8Array): { fc: number; lcb: number } {
    const fc = 21 + this.chunkTotal;
    this.chunks.push(data);
    this.chunkTotal += data.length;
    return { fc, lcb: data.length };
  }

  reg(fibOff: number, r: { fc: number; lcb: number }): void {
    this.regs.push({ off: fibOff, ...r });
  }

  /** 追加 SEPX 到固定槽，返回 WordDocument 流内 fc */
  addSepx(data: Uint8Array): number {
    const i = this.sepx.length;
    if (data.length > 254) throw new Error("SEPX 过长");
    this.sepx.push(data);
    return W_SEPX_BASE + i * 0x100;
  }

  build(): Uint8Array {
    const totalCcp = this.main.length + this.fn.length + this.hdd.length + this.edn.length;
    const chpxGroups = packIndexes(this.chpx, "chpx");
    const papxGroups = packIndexes(this.papx, "papx");
    const C = chpxGroups.length;
    const P = papxGroups.length;
    const pagesEnd = 0x400 + (C + P) * 512;
    const pbtcOff = (pagesEnd + 0x1f) & ~0x1f;
    const pbtcLcb = 8 * C + 4;
    const pbpcOff = pbtcOff + ((pbtcLcb + 0x1f) & ~0x1f);
    const pbpcLcb = 8 * P + 4;
    const metaEnd = pbpcOff + pbpcLcb;
    const textOff = Math.max(0x1000, (metaEnd + 0x1ff) & ~0x1ff);
    const textBytes = totalCcp * 2;
    const sepEnd = this.sepx.length ? W_SEPX_BASE + this.sepx.length * 0x100 : 0;
    const wordLen = Math.max(textOff + textBytes + 2, sepEnd, 0x1000);
    const word = new Uint8Array(wordLen);
    w16(word, 0, 0xa5ec);
    w16(word, 2, 0x00c1);
    w32(word, 0x4c, this.main.length);
    w32(word, 0x50, this.fn.length);
    w32(word, 0x54, this.hdd.length);
    w32(word, 0x58, 0);
    w32(word, 0x5c, 0);
    w32(word, 0x60, this.edn.length);
    w32(word, 0x64, 0);
    w32(word, 0x68, 0);

    const vfc = (cp: number): number => textOff + cp * 2;

    for (let pi = 0; pi < C; pi++) {
      const page = new Uint8Array(512);
      writeChpxPage(page, chpxGroups[pi], this.chpx, vfc);
      word.set(page, 0x400 + pi * 512);
    }
    for (let pi = 0; pi < P; pi++) {
      const page = new Uint8Array(512);
      writePapxPage(page, papxGroups[pi], this.papx, vfc);
      word.set(page, 0x400 + (C + pi) * 512);
    }
    const all = utf16le(this.main + this.fn + this.hdd + this.edn);
    word.set(all.subarray(0, Math.min(all.length, word.length - textOff)), textOff);

    for (let i = 0; i < this.sepx.length; i++) {
      const off = W_SEPX_BASE + i * 0x100;
      w16(word, off, this.sepx[i].length);
      word.set(this.sepx[i], off + 2);
    }
    for (const r of this.regs) {
      w32(word, r.off, r.fc);
      w32(word, r.off + 4, r.lcb);
    }

    const plcBase = 21 + this.chunkTotal;
    const tbl = new Uint8Array(plcBase + pbtcLcb + pbpcLcb);
    tbl[0] = 0x02;
    w32(tbl, 1, 16);
    w32(tbl, 5, 0);
    w32(tbl, 9, totalCcp);
    w16(tbl, 13, 0);
    w32(tbl, 15, textOff);
    w16(tbl, 19, 0);
    let off = 21;
    for (const c of this.chunks) {
      tbl.set(c, off);
      off += c.length;
    }
    writePbte(tbl, plcBase, chpxGroups, this.chpx, vfc, 2);
    writePbte(tbl, plcBase + pbtcLcb, papxGroups, this.papx, vfc, 2 + C);
    w32(word, 0xfa, plcBase);
    w32(word, 0xfe, pbtcLcb);
    w32(word, 0x102, plcBase + pbtcLcb);
    w32(word, 0x106, pbpcLcb);
    w32(word, 0x1a2, 0);
    w32(word, 0x1a6, 21);

    const streams: Array<{ name: string; data: Uint8Array }> = [
      { name: "WordDocument", data: word },
      { name: "0Table", data: tbl }
    ];
    if (this.dataStream) streams.push({ name: "Data", data: this.dataStream });
    return buildCfb(streams);
  }
}

/* ============================ 结构构造辅助 ============================ */

function makeSttbfFfn(fonts: Array<{ name: string; alt?: string; chs?: number }>): Uint8Array {
  const out: number[] = [...u16le(fonts.length), 0, 0];
  for (const f of fonts) {
    const nameBytes = Array.from(utf16le(f.name));
    const altBytes = f.alt ? Array.from(utf16le(f.alt)) : [];
    const ixchSzAlt = f.alt ? f.name.length + 1 : 0;
    const ffn = [
      0,
      ...u16le(400),
      f.chs ?? 0,
      ixchSzAlt,
      ...new Array(10).fill(0),
      ...new Array(24).fill(0),
      ...nameBytes,
      0,
      0,
      ...(f.alt ? [...altBytes, 0, 0] : [])
    ];
    if (ffn.length > 255) throw new Error("FFN 过长");
    out.push(ffn.length, ...ffn);
  }
  return Uint8Array.from(out);
}

function makeStd(o: {
  sti: number;
  stk: number;
  istdBase: number;
  istdNext?: number;
  name: string;
  papx?: number[] | Uint8Array;
  chpx?: number[] | Uint8Array;
}): Uint8Array {
  const stdf = new Uint8Array(10);
  w16(stdf, 0, o.sti & 0x0fff);
  w16(stdf, 2, (o.stk & 0xf) | ((o.istdBase & 0xfff) << 4));
  const cupx = o.stk === 1 ? 2 : 1;
  w16(stdf, 4, (cupx & 0xf) | (((o.istdNext ?? 0) & 0xfff) << 4));
  const nameBytes = Array.from(utf16le(o.name));
  const parts: number[] = [...stdf, ...u16le(o.name.length), ...nameBytes, 0, 0];
  if (o.stk === 1) {
    const pb = [0, 0, ...(o.papx ?? [])];
    parts.push(...u16le(pb.length), ...pb);
    if (parts.length & 1) parts.push(0);
  }
  const chb = [...(o.chpx ?? [])];
  parts.push(...u16le(chb.length), ...chb);
  if (parts.length & 1) parts.push(0);
  return Uint8Array.from(parts);
}

function makeStsh(
  styles: Array<Uint8Array | null>,
  ftc: [number, number, number] = [0, 0, 0],
  cstd = 15
): Uint8Array {
  const stshi = new Uint8Array(18);
  w16(stshi, 0, cstd);
  w16(stshi, 2, 10);
  w16(stshi, 4, 0x0001);
  w16(stshi, 6, 0x0100);
  w16(stshi, 8, 15);
  w16(stshi, 10, 0);
  w16(stshi, 12, ftc[0]);
  w16(stshi, 14, ftc[1]);
  w16(stshi, 16, ftc[2]);
  const out: number[] = [...u16le(18), ...stshi];
  for (let i = 0; i < cstd; i++) {
    const s = styles[i];
    if (!s) {
      out.push(0, 0);
      continue;
    }
    out.push(...u16le(s.length), ...s);
    if (out.length & 1) out.push(0);
  }
  return Uint8Array.from(out);
}

function makeLvl(o: {
  start: number;
  nfc: number;
  xst: string;
  rgbxch?: number[];
  papx?: number[] | Uint8Array;
  chpx?: number[] | Uint8Array;
  jc?: number;
}): Uint8Array {
  const head = new Uint8Array(28);
  w32(head, 0, o.start);
  head[4] = o.nfc;
  head[5] = o.jc ?? 0;
  const rgb = o.rgbxch ?? [];
  for (let i = 0; i < 9; i++) head[6 + i] = rgb[i] ?? 0;
  head[15] = 0;
  const papx = o.papx ?? [];
  const chpx = o.chpx ?? [];
  head[24] = chpx.length;
  head[25] = papx.length;
  const x = utf16le(o.xst);
  const out = new Uint8Array(28 + papx.length + chpx.length + 2 + x.length);
  out.set(head, 0);
  out.set(Uint8Array.from(papx), 28);
  out.set(Uint8Array.from(chpx), 28 + papx.length);
  w16(out, 28 + papx.length + chpx.length, o.xst.length);
  out.set(x, 30 + papx.length + chpx.length);
  return out;
}

function makePlfLst(items: Array<{ lsid: number; levels: Uint8Array[] }>): Uint8Array {
  const n = items.length;
  const headLen = 2 + n * 28;
  const dataLen = items.reduce((a, it) => a + it.levels.reduce((x, l) => x + l.length, 0), 0);
  const out = new Uint8Array(headLen + dataLen);
  w16(out, 0, n);
  items.forEach((it, i) => {
    const off = 2 + i * 28;
    w32(out, off, it.lsid);
    out[off + 26] = 0;
  });
  let p = headLen;
  for (const it of items) {
    for (const l of it.levels) {
      out.set(l, p);
      p += l.length;
    }
  }
  return out;
}

function makePlfLfo(
  items: Array<{ lsid: number; overrides: Array<{ iLvl: number; startAt: number }> }>
): Uint8Array {
  const m = items.length;
  const lfoLen = m * 16;
  let dataLen = 0;
  for (const it of items) dataLen += 4 + it.overrides.length * 8;
  const out = new Uint8Array(4 + lfoLen + dataLen);
  w32(out, 0, m);
  items.forEach((it, i) => {
    const off = 4 + i * 16;
    w32(out, off, it.lsid);
    out[off + 12] = it.overrides.length;
  });
  let p = 4 + lfoLen;
  for (const it of items) {
    w32(out, p, 0);
    p += 4;
    for (const ov of it.overrides) {
      w32(out, p, ov.startAt);
      w32(out, p + 4, (ov.iLvl & 0x0f) | 0x10);
      p += 8;
    }
  }
  return out;
}

function plcFromCps(cps: number[]): Uint8Array {
  const out = new Uint8Array(cps.length * 4);
  cps.forEach((cp, i) => w32(out, i * 4, cp));
  return out;
}

function makeNoteRefPlc(refs: Array<{ cp: number; idx: number }>): Uint8Array {
  const n = refs.length;
  const out = new Uint8Array(4 * (n + 1) + 2 * n);
  refs.forEach((r, i) => w32(out, i * 4, r.cp));
  w32(out, n * 4, refs[n - 1].cp + 1);
  refs.forEach((r, i) => w16(out, (n + 1) * 4 + i * 2, r.idx));
  return out;
}

function buildHddStories(secs: string[][]): { text: string; cps: number[] } {
  const stories: string[] = [];
  for (let k = 0; k < 6; k++) stories.push("");
  for (const s of secs) for (let k = 0; k < 6; k++) stories.push(s[k] ?? "");
  const cps: number[] = [0];
  let text = "";
  for (const st of stories) {
    text += st;
    cps.push(text.length);
  }
  cps.push(text.length);
  return { text, cps };
}

/* --- 边框/底纹/表格 --- */

const NIL_BRC80 = [0xff, 0xff, 0xff, 0xff];
const NIL_BRC8 = [0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff];

function brc80(dpt: number, brcType: number, ico: number): number[] {
  return [dpt, brcType, ico, 0];
}
function brc8(r: number, g: number, b: number, dpt: number, brcType: number): number[] {
  return [r, g, b, 0, dpt, brcType, 0, 0];
}
function shd80v(back: number, ipat = 1): number {
  return ((back & 0x1f) << 5) | ((ipat & 0x3f) << 10);
}

function tc80(o: {
  horz?: number;
  vert?: number;
  valign?: number;
  width?: number;
  borders?: { top?: number[]; left?: number[]; bottom?: number[]; right?: number[] };
}): number[] {
  const grf = (o.horz ?? 0) | ((o.vert ?? 0) << 5) | ((o.valign ?? 0) << 7);
  return [
    ...u16le(grf),
    ...u16le(o.width ?? 2880),
    ...(o.borders?.top ?? NIL_BRC80),
    ...(o.borders?.left ?? NIL_BRC80),
    ...(o.borders?.bottom ?? NIL_BRC80),
    ...(o.borders?.right ?? NIL_BRC80)
  ];
}

function tdefTable(widthsTw: number[], tcs: number[][]): number[] {
  const itc = widthsTw.length;
  const centers = [0];
  for (const w of widthsTw) centers.push(centers[centers.length - 1] + w);
  const data: number[] = [itc];
  for (const c of centers) data.push(...u16le(c));
  for (const tc of tcs) data.push(...tc);
  return [...u16le(data.length), ...data];
}

function cellText(cell: DocTableCell): string {
  return cell.blocks
    .map((b: DocBlock) => (b.kind === "paragraph" ? b.runs.map(r => r.text).join("") : ""))
    .join("");
}

const PNG_1X1 = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="),
  c => c.charCodeAt(0)
);

/* ============================ 用例 ============================ */

describe("parseDoc：样式表 STSH 与字体表 SttbfFfn", () => {
  it("段落样式链（居中/粗体/16pt/红）、字符样式、中西文字体、CPlain 与 ToggleOperand", () => {
    const r = new Rich();
    const fr = r.addTable(
      makeSttbfFfn([
        { name: "Times New Roman" },
        { name: "宋体", alt: "SimSun", chs: 134 },
        { name: "Arial" }
      ])
    );
    r.reg(0x112, fr);
    const normal = makeStd({
      sti: 0,
      stk: 1,
      istdBase: 0x0fff,
      name: "正文",
      papx: [],
      chpx: sprms(sprm2(0x4a43, 24))
    });
    const h1 = makeStd({
      sti: 1,
      stk: 1,
      istdBase: 0,
      name: "标题 1",
      papx: sprms(sprm1(0x2461, 1), sprm2(0xa413, 240), sprm2(0xa414, 120)),
      chpx: sprms(sprm1(0x0835, 1), sprm2(0x4a43, 32), sprm1(0x2a42, 6))
    });
    const emph = makeStd({
      sti: 0x0ffe,
      stk: 2,
      istdBase: 0x0fff,
      name: "强调",
      chpx: sprms(sprm1(0x0836, 1), sprm1(0x2a42, 2))
    });
    const sr = r.addTable(makeStsh([normal, h1, emph], [0, 1, 0]));
    r.reg(0xa2, sr);

    r.para("样式标题", { istd: 1 });
    r.runs([
      { text: "正文" },
      { text: "字符样式", chpx: sprms(sprm2(0x4a30, 2)) },
      { text: "Arial字", chpx: sprms(sprm2(0x4a4f, 2)) },
      { text: "保持", chpx: sprms(sprm2(0x4a30, 2), sprm1(0x0836, 0x80)) },
      { text: "取消", chpx: sprms(sprm2(0x4a30, 2), sprm1(0x0836, 0)) },
      { text: "清空", chpx: sprms(sprm1(0x2a33, 0), sprm1(0x0835, 0x81)) }
    ]);
    r.para("右对齐", { papx: sprms(sprm1(0x2461, 2)) });

    const warnings: string[] = [];
    const doc = parseDoc(toArrayBuffer(r.build()), createCtx(warnings));
    expect(warnings).not.toContain("doc.styles");

    const title = doc.blocks[0] as DocParagraph;
    expect(title.styleId).toBe("标题 1");
    expect(title.align).toBe("center");
    expect(title.spaceBeforePt).toBe(12);
    expect(title.spaceAfterPt).toBe(6);
    expect(title.runs).toHaveLength(1);
    const tr = title.runs[0];
    expect(tr.text).toBe("样式标题");
    expect(tr.bold).toBe(true);
    expect(tr.sizePt).toBe(16);
    expect(tr.color).toBe("#ff0000");
    expect(tr.font).toBe("Times New Roman");
    expect(tr.fontCjk).toBe("宋体");

    const mixed = doc.blocks[1] as DocParagraph;
    expect(mixed.styleId).toBeUndefined();
    expect(mixed.runs.map(x => x.text)).toEqual(["正文", "字符样式", "Arial字", "保持", "取消", "清空"]);
    // Normal 样式 chpx：12pt、默认中西文字体
    expect(mixed.runs[0].sizePt).toBe(12);
    expect(mixed.runs[0].font).toBe("Times New Roman");
    expect(mixed.runs[0].fontCjk).toBe("宋体");
    expect(mixed.runs[0].bold).toBeUndefined();
    // 字符样式：斜体 + 蓝
    expect(mixed.runs[1].italic).toBe(true);
    expect(mixed.runs[1].color).toBe("#0000ff");
    expect(mixed.runs[1].sizePt).toBe(12);
    // CRgFtc0：西文字体 Arial，东亚字体仍为宋体
    expect(mixed.runs[2].font).toBe("Arial");
    expect(mixed.runs[2].fontCjk).toBe("宋体");
    expect(mixed.runs[2].italic).toBeUndefined();
    // ToggleOperand 0x80：继承不变（保持斜体）
    expect(mixed.runs[3].italic).toBe(true);
    // ToggleOperand 0：明确取消斜体
    expect(mixed.runs[4].italic).toBeUndefined();
    // CPlain：清空继承（字号回落默认 10.5、字体为空），随后 0x81 反转粗体为 true
    expect(mixed.runs[5].bold).toBe(true);
    expect(mixed.runs[5].sizePt).toBe(10.5);
    expect(mixed.runs[5].font).toBeUndefined();
    expect(mixed.runs[5].fontCjk).toBeUndefined();
    expect(mixed.runs[5].color).toBe("#000000");

    const right = doc.blocks[2] as DocParagraph;
    expect(right.align).toBe("right");
  });

  it("STSH 损坏时给出 doc.styles 告警且文档仍可解析", () => {
    const r = new Rich();
    const bad = r.addTable(new Uint8Array(8));
    r.reg(0xa2, bad);
    r.para("普通段落", { istd: 1 });
    const warnings: string[] = [];
    const doc = parseDoc(toArrayBuffer(r.build()), createCtx(warnings));
    expect(warnings).toContain("doc.styles");
    expect(doc.blocks).toHaveLength(1);
    const p = doc.blocks[0] as DocParagraph;
    expect(p.runs.map(x => x.text).join("")).toBe("普通段落");
  });
});

describe("parseDoc：列表 PlfLst / PlfLfo", () => {
  it("9 级列表、LFO 起始编号覆盖、字母/符号格式与独立 lfo 计数", () => {
    const r = new Rich();
    const lvl0 = makeLvl({
      start: 1,
      nfc: 0,
      rgbxch: [1],
      xst: "\u0000.",
      papx: sprms(sprm2(0x840f, 720), sprm2(0x8411, -360))
    });
    const lvl1 = makeLvl({
      start: 1,
      nfc: 4,
      rgbxch: [0, 1],
      xst: "\u0000)",
      papx: sprms(sprm2(0x840f, 1440), sprm2(0x8411, -360))
    });
    const lvl2 = makeLvl({
      start: 1,
      nfc: 23,
      xst: "•",
      papx: sprms(sprm2(0x840f, 2160))
    });
    const rest: Uint8Array[] = [];
    for (let i = 3; i < 9; i++) {
      rest.push(makeLvl({ start: 1, nfc: 0, rgbxch: [0, 0, 1], xst: "\u0000." }));
    }
    const lst = makePlfLst([{ lsid: 1, levels: [lvl0, lvl1, lvl2, ...rest] }]);
    r.reg(0x2e2, r.addTable(lst));
    const lfo = makePlfLfo([
      { lsid: 1, overrides: [{ iLvl: 0, startAt: 5 }] },
      { lsid: 1, overrides: [] }
    ]);
    r.reg(0x2ea, r.addTable(lfo));

    const listPara = (ilvl: number, ilfo: number): Uint8Array =>
      sprms(sprm2(0x460b, ilfo), sprm1(0x260a, ilvl));
    r.para("一", { papx: listPara(0, 1) });
    r.para("二", { papx: listPara(0, 1) });
    r.para("三", { papx: listPara(1, 1) });
    r.para("四", { papx: listPara(0, 1) });
    r.para("五", { papx: listPara(2, 1) });
    r.para("独立", { papx: listPara(0, 2) });

    const warnings: string[] = [];
    const doc = parseDoc(toArrayBuffer(r.build()), createCtx(warnings));
    expect(warnings).not.toContain("doc.list");
    const ps = doc.blocks.map(b => b as DocParagraph);

    expect(ps[0].list).toEqual({ number: "5.", level: 0 });
    expect(ps[0].marginLeftPx).toBeCloseTo(twipToPx(720), 1);
    expect(ps[0].firstLinePx).toBeCloseTo(-twipToPx(360), 1);
    expect(ps[1].list).toEqual({ number: "6.", level: 0 });
    expect(ps[2].list).toEqual({ number: "a)", level: 1 });
    expect(ps[2].marginLeftPx).toBeCloseTo(twipToPx(1440), 1);
    expect(ps[3].list).toEqual({ number: "7.", level: 0 });
    expect(ps[4].list).toEqual({ char: "•", level: 2 });
    expect(ps[4].marginLeftPx).toBeCloseTo(twipToPx(2160), 1);
    // 另一个 lfo（无起始覆盖）引用同一列表：计数独立，从 1 开始
    expect(ps[5].list).toEqual({ number: "1.", level: 0 });
  });
});

describe("parseDoc：页眉页脚与脚注尾注", () => {
  it("CP 子文档切分：页眉/页脚 story、脚注/尾注引用与内容", () => {
    const r = new Rich();
    const p1 = r.runs([{ text: "正文引用" }, { text: "\u0002" }, { text: "继续" }]);
    const cpFn1 = p1 + 4;
    const p2 = r.runs([
      { text: "第二条" },
      { text: "\u0002" },
      { text: "与尾注" },
      { text: "\u0002" },
      { text: "结束" }
    ]);
    const cpFn2 = p2 + 3;
    const cpEn1 = p2 + 3 + 1 + 3;

    const fn1 = "\u0002脚注一：正文引用处的补充说明。\r\r";
    const fn2 = "\u0002脚注二：第二条脚注。\r\r";
    r.fn = fn1 + fn2;
    const ccpText = r.main.length;
    const ccpFtn = r.fn.length;

    const hdd = buildHddStories([["", "样例页眉\r\r", "", "样例页脚\r\r", "首页页眉\r\r", ""]]);
    r.hdd = hdd.text;

    const en1 = "\u0002尾注一：文末说明。\r\r";
    r.edn = en1;

    r.reg(0xaa, r.addTable(makeNoteRefPlc([{ cp: cpFn1, idx: 1 }, { cp: cpFn2, idx: 2 }])));
    const fnCps = [0, fn1.length, fn1.length + fn2.length, fn1.length + fn2.length].map(c => c + ccpText);
    r.reg(0xb2, r.addTable(plcFromCps(fnCps)));

    const hddBase = ccpText + ccpFtn;
    r.reg(0xf2, r.addTable(plcFromCps(hdd.cps.map(c => c + hddBase))));

    const ednBase = ccpText + ccpFtn + r.hdd.length;
    r.reg(0x20a, r.addTable(makeNoteRefPlc([{ cp: cpEn1, idx: 1 }])));
    const enCps = [0, en1.length, en1.length].map(c => c + ednBase);
    r.reg(0x212, r.addTable(plcFromCps(enCps)));

    const warnings: string[] = [];
    const doc = parseDoc(toArrayBuffer(r.build()), createCtx(warnings));

    const b0 = doc.blocks[0] as DocParagraph;
    expect(b0.runs.map(x => x.text).join("")).toBe("正文引用1继续");
    const note1 = b0.runs.find(x => x.note?.kind === "footnote")!;
    expect(note1.text).toBe("1");
    expect(note1.baseline).toBe("super");
    expect(note1.note).toEqual({ kind: "footnote", id: "1" });
    expect(note1.sizePt).toBeCloseTo(10.5 * 0.7, 2);

    const b1 = doc.blocks[1] as DocParagraph;
    const note2 = b1.runs.find(x => x.note?.kind === "footnote")!;
    expect(note2.text).toBe("2");
    expect(note2.note).toEqual({ kind: "footnote", id: "2" });
    const enRun = b1.runs.find(x => x.note?.kind === "endnote")!;
    expect(enRun.text).toBe("1");
    expect(enRun.note).toEqual({ kind: "endnote", id: "1" });

    expect(doc.footnotes!["1"].blocks).toHaveLength(1);
    expect(((doc.footnotes!["1"].blocks[0] as DocParagraph).runs.map(x => x.text).join(""))).toBe(
      "脚注一：正文引用处的补充说明。"
    );
    expect(((doc.footnotes!["2"].blocks[0] as DocParagraph).runs.map(x => x.text).join(""))).toBe(
      "脚注二：第二条脚注。"
    );
    expect(((doc.endnotes!["1"].blocks[0] as DocParagraph).runs.map(x => x.text).join(""))).toBe(
      "尾注一：文末说明。"
    );

    const sec = doc.sections![0];
    const headerText = (sec.headerDefault!.blocks[0] as DocParagraph).runs.map(x => x.text).join("");
    const footerText = (sec.footerDefault!.blocks[0] as DocParagraph).runs.map(x => x.text).join("");
    const firstText = (sec.headerFirst!.blocks[0] as DocParagraph).runs.map(x => x.text).join("");
    expect(headerText).toBe("样例页眉");
    expect(footerText).toBe("样例页脚");
    expect(firstText).toBe("首页页眉");
    expect(sec.titlePg).toBe(true);
    expect(sec.facingPages).toBeUndefined();
    expect((doc.header!.blocks[0] as DocParagraph).runs.map(x => x.text).join("")).toBe("样例页眉");
    expect((doc.footer!.blocks[0] as DocParagraph).runs.map(x => x.text).join("")).toBe("样例页脚");
  });
});

describe("parseDoc：TDefTable 完整单元格属性", () => {
  it("TC80 水平/垂直合并、逐格边框、底纹、对齐、行高与表级边框", () => {
    const r = new Rich();
    const cellPapx = sprms(sprm1(0x2416, 1));
    const widths = [2880, 2880, 2880];
    const redBottom = brc80(8, 1, 6);
    const row0Tcs = [
      tc80({ horz: 1, borders: { bottom: redBottom } }),
      tc80({ horz: 2 }),
      tc80({})
    ];
    const row1Tcs = [tc80({ vert: 3, valign: 1 }), tc80({}), tc80({})];
    const row2Tcs = [tc80({ vert: 1 }), tc80({}), tc80({})];
    const tbArr = [
      ...brc80(8, 1, 1),
      ...brc80(8, 1, 1),
      ...brc80(8, 1, 1),
      ...brc80(8, 1, 1),
      ...brc80(8, 1, 6),
      ...brc80(8, 1, 2)
    ];
    const shd0 = sprms(
      sprmVar(0xd609, [...u16le(shd80v(16)), ...u16le(0), ...u16le(shd80v(7))])
    );
    const ttp0 = sprms(
      sprm1(0x2416, 1),
      sprm1(0x2417, 1),
      sprm2(0x9407, 360),
      sprmVar(0xd608, tdefTable(widths, row0Tcs)),
      sprmVar(0xd605, tbArr),
      Array.from(shd0)
    );
    const ttp1 = sprms(
      sprm1(0x2416, 1),
      sprm1(0x2417, 1),
      sprm2(0x9407, 240),
      sprmVar(0xd608, tdefTable(widths, row1Tcs))
    );
    const ttp2 = sprms(
      sprm1(0x2416, 1),
      sprm1(0x2417, 1),
      sprmVar(0xd608, tdefTable(widths, row2Tcs))
    );

    for (const c of ["合并表头", "", "备注"]) r.cell(c, cellPapx);
    r.ttp(ttp0);
    for (const c of ["A", "B1", "C1"]) r.cell(c, cellPapx);
    r.ttp(ttp1);
    for (const c of ["", "B2", "C2"]) r.cell(c, cellPapx);
    r.ttp(ttp2);
    r.para("表后", {});

    const doc = parseDoc(toArrayBuffer(r.build()), createCtx());
    const table = doc.blocks[0] as DocTable;
    expect(table.kind).toBe("table");
    expect(table.colWidthsPx).toHaveLength(3);
    expect(table.colWidthsPx[0]).toBeCloseTo(twipToPx(2880), 1);
    expect(table.rows).toHaveLength(3);

    // 表级边框（TTableBorders80）
    expect(table.borders?.top?.color).toBe("#000000");
    expect(table.borders?.insideH?.color).toBe("#ff0000");
    expect(table.borders?.insideV?.color).toBe("#0000ff");

    // 第 0 行：水平合并（colSpan 2）、行高、底纹、逐格边框
    const r0 = table.rows[0];
    expect(r0.heightPx).toBeCloseTo(twipToPx(360), 1);
    expect(r0.cells).toHaveLength(2);
    expect(r0.cells[0].colSpan).toBe(2);
    expect(r0.cells[0].rowSpan).toBe(1);
    expect(r0.cells[0].covered).toBeUndefined();
    expect(r0.cells[0].widthPx).toBeCloseTo(twipToPx(5760), 1);
    expect(cellText(r0.cells[0])).toBe("合并表头");
    expect(r0.cells[0].fill).toBe("#c0c0c0");
    expect(r0.cells[0].borders?.bottom?.color).toBe("#ff0000");
    expect(r0.cells[0].borders?.bottom?.widthPx).toBeCloseTo(ptToPx(1), 2);
    expect(r0.cells[0].borders?.top).toBeUndefined();
    expect(r0.cells[1].colSpan).toBe(1);
    expect(cellText(r0.cells[1])).toBe("备注");
    expect(r0.cells[1].fill).toBe("#ffff00");

    // 第 1 行：垂直合并起始格（rowSpan 2）+ 垂直居中
    const r1 = table.rows[1];
    expect(r1.heightPx).toBeCloseTo(twipToPx(240), 1);
    expect(r1.cells).toHaveLength(3);
    expect(r1.cells[0].rowSpan).toBe(2);
    expect(r1.cells[0].vAlign).toBe("center");
    expect(cellText(r1.cells[0])).toBe("A");
    expect(cellText(r1.cells[1])).toBe("B1");
    expect(cellText(r1.cells[2])).toBe("C1");

    // 第 2 行：垂直合并延续格为 covered 占位，后续格正常
    const r2 = table.rows[2];
    expect(r2.cells).toHaveLength(3);
    expect(r2.cells[0].covered).toBe(true);
    expect(r2.cells[0].blocks).toHaveLength(0);
    expect(cellText(r2.cells[1])).toBe("B2");
    expect(cellText(r2.cells[2])).toBe("C2");

    expect(doc.blocks[1].kind).toBe("paragraph");
    expect(((doc.blocks[1] as DocParagraph).runs[0]).text).toBe("表后");
  });
});

describe("parseDoc：段落四边框与底纹", () => {
  it("新式 PBrc（8 字节 Brc）、PShd 10 字节与 PShd80", () => {
    const r = new Rich();
    const boxed = sprms(
      sprmVar(0xc64e, brc8(0, 0, 255, 16, 1)), // top: 2pt 蓝
      sprmVar(0xc64f, brc8(0, 255, 0, 8, 1)), // left: 1pt 绿
      sprmVar(0xc650, brc8(255, 0, 0, 8, 1)), // bottom: 1pt 红
      sprmVar(0xc651, NIL_BRC8), // right: 无
      sprmVar(0xc64d, [0, 0, 0, 0, 0xc0, 0xc0, 0xc0, 0, 1, 0]) // PShd: #c0c0c0
    );
    r.para("带框段落", { papx: boxed });
    r.para("底纹段落", { papx: sprms(sprm2(0x442d, shd80v(7))) });

    const doc = parseDoc(toArrayBuffer(r.build()), createCtx());
    const p0 = doc.blocks[0] as DocParagraph;
    expect(p0.borderTop?.color).toBe("#0000ff");
    expect(p0.borderTop?.widthPx).toBeCloseTo(ptToPx(2), 2);
    expect(p0.borderLeft?.color).toBe("#00ff00");
    expect(p0.borderLeft?.widthPx).toBeCloseTo(ptToPx(1), 2);
    expect(p0.borderBottom?.color).toBe("#ff0000");
    expect(p0.borderRight).toBeUndefined();
    expect(p0.shading).toBe("#c0c0c0");
    const p1 = doc.blocks[1] as DocParagraph;
    expect(p1.shading).toBe("#ffff00");
    expect(p1.borderTop).toBeUndefined();
  });
});

describe("parseDoc：PlcfSed 与 SEPX 分节分栏", () => {
  it("两节：规范 fcSepx 偏移、分节类型 nextPage、不等宽双栏", () => {
    const r = new Rich();
    r.para("第一节一");
    r.para("第一节二");
    const p2 = r.para("第二节一");
    r.para("第二节二");

    const sep1 = sprms(
      sprm2(0xb01f, 12240),
      sprm2(0xb020, 15840),
      sprm2(0xb021, 1800),
      sprm2(0xb022, 1440),
      sprm2(0xb023, 1440),
      sprm2(0xb024, 1440)
    );
    const sep2 = sprms(
      sprm2(0xb01f, 12240),
      sprm2(0xb020, 15840),
      sprm1(0x3009, 2), // nextPage
      sprm2(0x500b, 1), // 2 列
      sprm2(0x900c, 360), // 间距 360 twips
      sprm1(0x3005, 0), // 不等宽
      sprmVar(0xf203, [0, 0x70, 0x17]), // 6000 twips
      sprmVar(0xf203, [1, 0x60, 0x09]), // 2400 twips
      sprmVar(0xf204, [0, 0x68, 0x01]) // 360 twips
    );
    const fc1 = r.addSepx(sep1);
    const fc2 = r.addSepx(sep2);
    const ccpText = r.main.length;
    const plc = new Uint8Array(12 + 24);
    w32(plc, 0, 0);
    w32(plc, 4, p2);
    w32(plc, 8, ccpText);
    // SED 规范布局：fn(2) + fcSepx(4) + fnMpr(2) + fcMpr(4)
    w16(plc, 12, 0);
    w32(plc, 14, fc1);
    w16(plc, 18, 0);
    w32(plc, 20, 0);
    w16(plc, 24, 0);
    w32(plc, 26, fc2);
    w16(plc, 30, 0);
    w32(plc, 32, 0);
    r.reg(0xca, r.addTable(plc));

    const doc = parseDoc(toArrayBuffer(r.build()), createCtx());
    expect(doc.sections).toHaveLength(2);
    const s0 = doc.sections![0];
    expect(s0.pageWidthPx).toBeCloseTo(twipToPx(12240), 1);
    expect(s0.pageHeightPx).toBeCloseTo(twipToPx(15840), 1);
    expect(s0.marginLeftPx).toBeCloseTo(twipToPx(1800), 1);
    expect(s0.type).toBeUndefined();
    expect(s0.columns).toBeUndefined();
    const s1 = doc.sections![1];
    expect(s1.type).toBe("nextPage");
    expect(s1.columns?.num).toBe(2);
    expect(s1.columns?.spacePx).toBeCloseTo(twipToPx(360), 1);
    expect(s1.columns?.widthsPx).toHaveLength(2);
    expect(s1.columns!.widthsPx![0]).toBeCloseTo(twipToPx(6000), 1);
    expect(s1.columns!.widthsPx![1]).toBeCloseTo(twipToPx(2400), 1);
    expect((doc.blocks[0] as DocParagraph).sectionIndex).toBeUndefined();
    expect((doc.blocks[1] as DocParagraph).sectionIndex).toBeUndefined();
    expect((doc.blocks[2] as DocParagraph).sectionIndex).toBe(1);
    expect((doc.blocks[3] as DocParagraph).sectionIndex).toBe(1);
    expect(doc.pageWidthPx).toBeCloseTo(twipToPx(12240), 1);
  });
});

describe("parseDoc：PICF 精确截取与 OLE 预览", () => {
  it("cbHeader=0x40 的 PICF 精确取图；OLE 有预览图复用、无预览降级占位并告警", () => {
    const r = new Rich();
    const data = new Uint8Array(0x500);
    // 图 A @0x0：PNG @0x40，lcb 只覆盖自身
    w32(data, 0, 0x40 + PNG_1X1.length);
    w16(data, 4, 0x40);
    w16(data, 28, 1440);
    w16(data, 30, 720);
    data.set(PNG_1X1, 0x40);
    // @0x100：另一张 PNG（PICF A 的 lcb 之外，不得被截入）
    data.set(PNG_1X1, 0x100);
    // 空对象 @0x200：lcb/cbHeader 声明无数据区
    w32(data, 0x200, 0x40);
    w16(data, 0x204, 0x40);
    // OLE 预览图 @0x300
    w32(data, 0x300, 0x40 + PNG_1X1.length);
    w16(data, 0x304, 0x40);
    w16(data, 0x31c, 1200);
    w16(data, 0x31e, 600);
    data.set(PNG_1X1, 0x340);
    r.dataStream = data;

    const chpPic = (off: number): Uint8Array => sprms(sprm4(0x6a03, u32le(off)));
    const chpOlePic = (off: number): Uint8Array =>
      sprms(sprm4(0x6a03, u32le(off)), sprm1(0x080a, 1));
    r.runs([
      { text: "图A" },
      { text: "\u0001", chpx: chpPic(0) },
      { text: "对象" },
      { text: "\u0001", chpx: chpOlePic(0x300) },
      { text: "空对象" },
      { text: "\u0001", chpx: chpOlePic(0x200) }
    ]);

    const warnings: string[] = [];
    const doc = parseDoc(toArrayBuffer(r.build()), createCtx(warnings));
    const p = doc.blocks[0] as DocParagraph;
    expect(p.runs.map(x => x.text).join("")).toBe("图A对象空对象");
    const imgs = p.runs.filter(x => x.image);
    expect(imgs).toHaveLength(3);
    expect(imgs[0].image!.asset).toBe("img1");
    expect(imgs[0].image!.w).toBeCloseTo(96, 1);
    expect(imgs[0].image!.h).toBeCloseTo(48, 1);
    expect(imgs[1].image!.asset).toBe("img2");
    expect(imgs[1].image!.w).toBeCloseTo(80, 1);
    expect(imgs[1].image!.h).toBeCloseTo(40, 1);
    expect(imgs[2].image!.asset).toBeUndefined();
    expect(imgs[2].image!.label).toBe("[嵌入对象]");
    expect(doc.assets["img1"].data!.length).toBe(PNG_1X1.length);
    expect(doc.assets["img2"].data!.length).toBe(PNG_1X1.length);
    expect(warnings).toContain("doc.object");
    expect(warnings).not.toContain("doc.image");
  });
});
