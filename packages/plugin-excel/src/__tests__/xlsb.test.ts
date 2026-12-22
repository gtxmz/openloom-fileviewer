import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, ZipArchive, type ParseContext } from "@open-loom.com/fileviewer-core";
import { buildZip } from "../../../../test-utils/zip-builder";
import { charsToPx, defaultDigitWidthPx } from "../colwidth";
import { detectSheet, parseWorkbook } from "../parse";
import { parseXlsb } from "../xlsb/parse";

function createTestCtx(overrides: Partial<ParseContext> = {}): ParseContext {
  return {
    limits: DEFAULT_LIMITS,
    warn: () => {},
    progress: () => {},
    isAborted: () => false,
    throwIfAborted: () => {},
    ...overrides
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
const utf16 = (s: string): number[] => Array.from(s, ch => ch.charCodeAt(0)).flatMap(c => u16(c));
/** XLWideString：u32 字符数 + UTF-16LE */
const xstr = (s: string): number[] => [...u32(s.length), ...utf16(s)];
/** XLNullableWideString：null 写 0xFFFFFFFF */
const xnull = (s: string | null): number[] => (s === null ? u32(0xffffffff) : xstr(s));

function setU16(arr: number[], off: number, v: number): void {
  const b = u16(v);
  arr[off] = b[0];
  arr[off + 1] = b[1];
}
function setU32(arr: number[], off: number, v: number): void {
  const b = u32(v);
  for (let i = 0; i < 4; i++) arr[off + i] = b[i];
}
function setF64(arr: number[], off: number, v: number): void {
  const b = f64(v);
  for (let i = 0; i < 8; i++) arr[off + i] = b[i];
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

/** BIFF12 记录：变长记录类型（1~2 字节）+ 变长长度（1~4 字节 base-128） */
function rec(type: number, payload: number[] | Uint8Array = []): Uint8Array {
  const p = payload instanceof Uint8Array ? payload : Uint8Array.from(payload);
  const head: number[] = [];
  if (type < 0x80) head.push(type);
  else head.push((type & 0x7f) | 0x80, (type >> 7) & 0x7f);
  let len = p.length;
  do {
    let b = len & 0x7f;
    len >>= 7;
    if (len > 0) b |= 0x80;
    head.push(b);
  } while (len > 0);
  const out = new Uint8Array(head.length + p.length);
  out.set(head, 0);
  out.set(p, head.length);
  return out;
}

/** BrtColor（8 字节）：colorType=2 为 RGB */
function rgbColor(r: number, g: number, b: number): number[] {
  return [2 << 1, 0, 0, 0, r, g, b, 0];
}

/** RichStr：flags + XLWideString + 可选 StrRun 数组 */
function richStr(text: string, runs: Array<{ ich: number; ifnt: number }> = []): number[] {
  const out: number[] = [runs.length > 0 ? 0x01 : 0x00, ...xstr(text)];
  if (runs.length > 0) {
    out.push(...u32(runs.length));
    for (const r of runs) out.push(...u16(r.ich), ...u16(r.ifnt));
  }
  return out;
}

function simpleRels(items: Array<{ id: string; type: string; target: string }>): string {
  const body = items
    .map(i => `<Relationship Id="${i.id}" Type="${i.type}" Target="${i.target}"/>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`;
}

const REL_WS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet";
const REL_CHARTSHEET = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/chartsheet";
const REL_EXT = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalLink";
const REL_COMMENTS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments";
const DEFAULT_RELS = simpleRels([{ id: "rId1", type: REL_WS, target: "worksheets/sheet1.bin" }]);

function bookZip(
  workbookRecords: Uint8Array[],
  sheetFiles: Record<string, Uint8Array> = {},
  extra: Record<string, string | Uint8Array> = {},
  rels: string | null = DEFAULT_RELS
): ArrayBuffer {
  const files: Record<string, string | Uint8Array> = {
    "xl/workbook.bin": concat(workbookRecords),
    ...sheetFiles,
    ...extra
  };
  if (rels !== null) files["xl/_rels/workbook.bin.rels"] = rels;
  return toArrayBuffer(buildZip(files));
}

// ─── workbook.bin 记录 ───

function wbProp(date1904 = false): Uint8Array {
  return rec(0x99, [date1904 ? 1 : 0, 0, 0, 0]);
}

function bundleSh(name: string, relId: string | null, tabId = 1): Uint8Array {
  return rec(0x9c, [...u32(0), ...u32(tabId), ...xnull(relId), ...xstr(name)]);
}

function externSheetRec(entries: Array<{ book: number; first: number }>): Uint8Array {
  const payload: number[] = [...u32(entries.length)];
  for (let i = 0; i < entries.length; i++) {
    payload.push(...u32(entries[i].book), ...u32(entries[i].first), ...u32(i));
  }
  return rec(0x16a, payload);
}

function nameRec(name: string, flags: number, itab: number, rgce: Uint8Array): Uint8Array {
  const rg = Array.from(rgce);
  return rec(0x27, [...u32(flags), 0, ...u32(itab), ...xstr(name), ...u32(rg.length), ...rg]);
}

// ─── 公式令牌 ───

const ptgInt = (v: number): Uint8Array => Uint8Array.from([0x1e, ...u16(v)]);
const ptgStr = (s: string): Uint8Array => Uint8Array.from([0x17, ...u16(s.length), ...utf16(s)]);
const ptgExp = (): Uint8Array => Uint8Array.from([0x01, 0, 0, 0, 0]);
function ptgRef(row: number, col: number, relative = true): Uint8Array {
  const cf = (relative ? 0xc000 : 0) | col;
  return Uint8Array.from([0x24, ...u32(row), ...u16(cf)]);
}
function ptgArea(r1: number, r2: number, c1: number, c2: number, relative = true): Uint8Array {
  const base = relative ? 0xc000 : 0;
  return Uint8Array.from([0x25, ...u32(r1), ...u32(r2), ...u16(base | c1), ...u16(base | c2)]);
}
function ptgRef3d(ixti: number, row: number, colField: number): Uint8Array {
  return Uint8Array.from([0x3a, ...u16(ixti), ...u32(row), ...u16(colField)]);
}
const rgceAdd12 = (): Uint8Array => Uint8Array.from([...ptgInt(1), ...ptgInt(2), 0x03]);

// ─── 工作表单元格记录 ───

function cellHead(col: number, style = 0): number[] {
  return [...u32(col), style & 0xff, (style >> 8) & 0xff, (style >> 16) & 0xff, 0];
}
function shortHead(style = 0): number[] {
  return [style & 0xff, (style >> 8) & 0xff, (style >> 16) & 0xff, 0];
}

const cellBlank = (col: number, style = 0): Uint8Array => rec(0x01, cellHead(col, style));
const cellRk = (col: number, rk: number, style = 0): Uint8Array => rec(0x02, [...cellHead(col, style), ...u32(rk)]);
const cellError = (col: number, code: number): Uint8Array => rec(0x03, [...cellHead(col), code]);
const cellBool = (col: number, v: number): Uint8Array => rec(0x04, [...cellHead(col), v]);
const cellReal = (col: number, v: number, style = 0): Uint8Array => rec(0x05, [...cellHead(col, style), ...f64(v)]);
const cellSt = (col: number, s: string, style = 0): Uint8Array => rec(0x06, [...cellHead(col, style), ...xstr(s)]);
const cellIsst = (col: number, idx: number, style = 0): Uint8Array =>
  rec(0x07, [...cellHead(col, style), ...u32(idx)]);

const shortReal = (v: number, style = 0): Uint8Array => rec(0x10, [...shortHead(style), ...f64(v)]);
const shortBool = (v: number, style = 0): Uint8Array => rec(0x0f, [...shortHead(style), v]);
const shortIsst = (idx: number, style = 0): Uint8Array => rec(0x12, [...shortHead(style), ...u32(idx)]);

function fmlaString(col: number, text: string, rgce: Uint8Array): Uint8Array {
  return rec(0x08, [...cellHead(col), ...xstr(text), ...u16(0), ...u32(rgce.length), ...Array.from(rgce)]);
}
function fmlaNum(col: number, v: number, rgce: Uint8Array): Uint8Array {
  return rec(0x09, [...cellHead(col), ...f64(v), ...u16(0), ...u32(rgce.length), ...Array.from(rgce)]);
}
function fmlaBool(col: number, v: number, rgce: Uint8Array): Uint8Array {
  return rec(0x0a, [...cellHead(col), v, 0, 0, ...u32(rgce.length), ...Array.from(rgce)]);
}
function fmlaError(col: number, code: number, rgce: Uint8Array): Uint8Array {
  return rec(0x0b, [...cellHead(col), code, 0, 0, ...u32(rgce.length), ...Array.from(rgce)]);
}

function rowHdr(row: number, opts: { heightPx?: number; hidden?: boolean; custom?: boolean } = {}): Uint8Array {
  const miyRw = opts.heightPx !== undefined ? Math.round(opts.heightPx * 15) : 300;
  let bits = 0;
  if (opts.hidden) bits |= 0x10;
  if (opts.custom) bits |= 0x20;
  return rec(0x00, [...u32(row), ...u32(0), ...u16(miyRw), 0, bits]);
}

function colInfo(c1: number, c2: number, chars: number, hidden = false): Uint8Array {
  return rec(0x3c, [...u32(c1), ...u32(c2), ...u32(Math.round(chars * 256)), ...u32(0), ...u16(hidden ? 1 : 0)]);
}

function wsFmtInfo(opts: { chars?: number; rowsPx?: number }): Uint8Array {
  const cch = opts.chars ?? 0;
  const miy = opts.rowsPx !== undefined ? Math.round(opts.rowsPx * 15) : 0;
  const flags = opts.rowsPx !== undefined ? 1 : 0;
  return rec(0x1e5, [...u32(0xffffffff), ...u16(cch), ...u16(miy), ...u16(flags)]);
}

function pane(rows: number, cols: number): Uint8Array {
  return rec(0x97, [...f64(rows), ...f64(cols), ...u32(0), ...u32(0), ...u32(0), 1]);
}

function mergeCell(rw1: number, rw2: number, c1: number, c2: number): Uint8Array {
  return rec(0xb0, [...u32(rw1), ...u32(rw2), ...u32(c1), ...u32(c2)]);
}

function shrFmla(r1: number, r2: number, c1: number, c2: number, rgce: Uint8Array): Uint8Array {
  return rec(0x1ab, [...u32(r1), ...u32(r2), ...u32(c1), ...u32(c2), ...u32(rgce.length), ...Array.from(rgce)]);
}

function arrFmla(r1: number, r2: number, c1: number, c2: number, rgce: Uint8Array): Uint8Array {
  return rec(0x1aa, [...u32(r1), ...u32(r2), ...u32(c1), ...u32(c2), 0, ...u32(rgce.length), ...Array.from(rgce)]);
}

// ─── styles.bin / sharedStrings.bin ───

function fontRec(opts: {
  name: string;
  sizePt?: number;
  bold?: boolean;
  italic?: boolean;
  color?: [number, number, number];
}): Uint8Array {
  const head = new Array(21).fill(0);
  setU16(head, 0, Math.round((opts.sizePt ?? 11) * 20));
  setU16(head, 2, opts.italic ? 2 : 0);
  setU16(head, 4, opts.bold ? 700 : 400);
  if (opts.color) {
    const c = rgbColor(opts.color[0], opts.color[1], opts.color[2]);
    for (let i = 0; i < 8; i++) head[12 + i] = c[i];
  }
  return rec(0x2b, [...head, ...xstr(opts.name)]);
}

const fillNone = (): Uint8Array => rec(0x2d, new Array(20).fill(0));
function fillPattern(fls: number, fg: [number, number, number], bg: [number, number, number]): Uint8Array {
  return rec(0x2d, [...u32(fls), ...rgbColor(fg[0], fg[1], fg[2]), ...rgbColor(bg[0], bg[1], bg[2])]);
}
function fillGradient(stops: Array<{ pos: number; rgb: [number, number, number] }>, degree = 90): Uint8Array {
  const n = stops.length;
  const b = new Array(68 + n * 16).fill(0);
  setU32(b, 0, 0x28);
  setU32(b, 20, 0);
  setF64(b, 24, degree);
  setU32(b, 64, n);
  let pos = 68;
  for (const s of stops) {
    const c = rgbColor(s.rgb[0], s.rgb[1], s.rgb[2]);
    for (let i = 0; i < 8; i++) b[pos + i] = c[i];
    setF64(b, pos + 8, s.pos);
    pos += 16;
  }
  return rec(0x2d, b);
}

function borderRec(styles: { top?: number; bottom?: number; left?: number; right?: number }, color: [number, number, number] = [0, 0, 0]): Uint8Array {
  const b = new Array(41).fill(0);
  const c = rgbColor(color[0], color[1], color[2]);
  const put = (dg: number | undefined, off: number) => {
    if (dg === undefined) return;
    b[off] = dg;
    for (let i = 0; i < 8; i++) b[off + 2 + i] = c[i];
  };
  put(styles.top, 1);
  put(styles.bottom, 11);
  put(styles.left, 21);
  put(styles.right, 31);
  return rec(0x2e, b);
}

function xfRec(opts: { fmt?: number; font?: number; fill?: number; border?: number; flags2?: number } = {}): Uint8Array {
  const b = new Array(16).fill(0);
  setU16(b, 0, 0xffff);
  setU16(b, 2, opts.fmt ?? 0);
  setU16(b, 4, opts.font ?? 0);
  setU16(b, 6, opts.fill ?? 0);
  setU16(b, 8, opts.border ?? 0);
  b[12] = opts.flags2 ?? 0;
  return rec(0x2f, b);
}

function dxfRec(props: Array<{ type: number; data: number[] }>): Uint8Array {
  const out: number[] = [0, 0, 0, 0, ...u16(props.length)];
  for (const p of props) {
    out.push(...u16(p.type), ...u16(4 + p.data.length), ...p.data);
  }
  return rec(0x1fb, out);
}

function stylesBin(opts: {
  fmts?: Array<{ id: number; code: string }>;
  fonts: Uint8Array[];
  fills?: Uint8Array[];
  borders?: Uint8Array[];
  xfs: Uint8Array[];
  dxfs?: Uint8Array[];
}): Uint8Array {
  const parts: Uint8Array[] = [];
  if (opts.fmts?.length) {
    parts.push(rec(0x267));
    for (const f of opts.fmts) parts.push(rec(0x2c, [...u16(f.id), ...xstr(f.code)]));
    parts.push(rec(0x268));
  }
  parts.push(rec(0x263), ...opts.fonts, rec(0x264));
  parts.push(rec(0x25b), ...(opts.fills ?? []), rec(0x25c));
  parts.push(rec(0x265), ...(opts.borders ?? []), rec(0x266));
  parts.push(rec(0x269), ...opts.xfs, rec(0x26a));
  if (opts.dxfs?.length) parts.push(rec(0x1f9), ...opts.dxfs, rec(0x1fa));
  return concat(parts);
}

function sstBin(texts: Array<{ text: string; runs?: Array<{ ich: number; ifnt: number }> }>): Uint8Array {
  const parts: Uint8Array[] = [rec(0x141, [...u32(texts.length), ...u32(0)])];
  for (const t of texts) parts.push(rec(0x13, richStr(t.text, t.runs ?? [])));
  parts.push(rec(0x142));
  return concat(parts);
}

// ─── 条件格式 / 数据验证 / 批注 ───

function cfRangeBegin(rw1: number, rw2: number, c1: number, c2: number): Uint8Array {
  return rec(0x1cd, [...new Array(8).fill(0), ...u32(1), ...u32(rw1), ...u32(rw2), ...u32(c1), ...u32(c2)]);
}

function cfRuleBegin(opts: {
  type: number;
  template?: number;
  dxfId?: number;
  priority: number;
  param?: number;
  flags?: number;
  strParam?: string | null;
  f1?: Uint8Array | null;
  f2?: Uint8Array | null;
}): Uint8Array {
  const head = new Array(42).fill(0);
  setU32(head, 0, opts.type);
  setU32(head, 4, opts.template ?? 0);
  setU32(head, 8, opts.dxfId ?? 0xffffffff);
  setU32(head, 12, opts.priority);
  setU32(head, 16, opts.param ?? 0);
  setU16(head, 28, opts.flags ?? 0);
  setU32(head, 30, opts.f1 ? 1 : 0);
  setU32(head, 34, opts.f2 ? 1 : 0);
  const body: number[] = [...head, ...xnull(opts.strParam ?? null)];
  const formula = (f: Uint8Array): number[] => [...u32(f.length), ...Array.from(f), ...u32(0)];
  if (opts.f1) body.push(...formula(opts.f1));
  if (opts.f2) body.push(...formula(opts.f2));
  return rec(0x1cf, body);
}

function cfvoRec(opts: { type: number; num?: number; formula?: Uint8Array }): Uint8Array {
  const head = new Array(24).fill(0);
  setU32(head, 0, opts.type);
  if (opts.formula) {
    setU32(head, 20, opts.formula.length);
    return rec(0x1d7, [...head, ...u32(opts.formula.length), ...Array.from(opts.formula)]);
  }
  setF64(head, 4, opts.num ?? 0);
  return rec(0x1d7, head);
}

const cfColor = (r: number, g: number, b: number): Uint8Array => rec(0x234, rgbColor(r, g, b));
const cfIconSetBegin = (set: number, flags: number): Uint8Array => rec(0x1d1, [...u32(set), ...u16(flags)]);
const cfDataBarBegin = (showValue: boolean): Uint8Array => rec(0x1d3, [0, 0, showValue ? 1 : 0]);
const CF_RULE_END = (): Uint8Array => rec(0x1d0);
const CF_END = (): Uint8Array => rec(0x1ce);

function dval(opts: {
  type: number;
  operator?: number;
  allowBlank?: boolean;
  suppressCombo?: boolean;
  showInputMsg?: boolean;
  r1: number;
  r2: number;
  c1: number;
  c2: number;
  errorTitle?: string | null;
  error?: string | null;
  promptTitle?: string | null;
  prompt?: string | null;
  f1?: Uint8Array;
  f2?: Uint8Array;
}): Uint8Array {
  const payload: number[] = [];
  payload.push(opts.type & 0x0f);
  payload.push((opts.allowBlank ? 0x01 : 0) | (opts.suppressCombo ? 0x02 : 0));
  payload.push((opts.showInputMsg ? 0x04 : 0) | ((opts.operator ?? 0) << 4));
  payload.push(0);
  payload.push(...u32(1), ...u32(opts.r1), ...u32(opts.r2), ...u32(opts.c1), ...u32(opts.c2));
  payload.push(...xnull(opts.errorTitle ?? null));
  payload.push(...xnull(opts.error ?? null));
  payload.push(...xnull(opts.promptTitle ?? null));
  payload.push(...xnull(opts.prompt ?? null));
  const formula = (f?: Uint8Array): number[] => {
    const bytes = f ? Array.from(f) : [];
    return [...u32(bytes.length), ...bytes, ...u32(0)];
  };
  payload.push(...formula(opts.f1));
  payload.push(...formula(opts.f2));
  return rec(0x40, payload);
}

function commentsBin(comments: Array<{ r: number; c: number; authorIdx: number; text: string }>, authors: string[]): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const a of authors) parts.push(rec(0x278, xstr(a)));
  for (const cm of comments) {
    parts.push(
      rec(0x27b, [
        ...u32(cm.authorIdx),
        ...u32(cm.r),
        ...u32(cm.r),
        ...u32(cm.c),
        ...u32(cm.c),
        ...new Array(16).fill(0)
      ]),
      rec(0x27d, richStr(cm.text)),
      rec(0x27c)
    );
  }
  return concat(parts);
}

// ─── 测试 ───

describe("xlsb 解析", () => {
  it("detectSheet 识别 xlsb 结构（含 hint.entries 大小写变体），parseWorkbook 分发到 xlsb", () => {
    const buf = bookZip([bundleSh("Data", "rId1")], { "xl/worksheets/sheet1.bin": rec(0x92) });
    expect(detectSheet(buf)).toBe(100);
    expect(detectSheet(new ArrayBuffer(0), { container: "zip", entries: ["xl/Workbook.bin"] })).toBe(100);
    expect(detectSheet(new ArrayBuffer(0), { container: "zip", entries: ["XL/WORKBOOK.BIN"] })).toBe(100);
    const doc = parseWorkbook(buf, createTestCtx());
    expect(doc.format).toBe("xlsb");
    expect(doc.sheets.map(s => s.name)).toEqual(["Data"]);
    expect(doc.sheets[0].maxRow).toBe(0);
    expect(doc.sheets[0].maxCol).toBe(0);
  });

  it("缺少 xl/workbook.bin 抛 UNSUPPORTED_FORMAT，无可用工作表抛 CORRUPT", () => {
    const zip = new ZipArchive(toArrayBuffer(buildZip({ "a.txt": "x" })), DEFAULT_LIMITS);
    expect(() => parseXlsb(zip, createTestCtx())).toThrow(/workbook\.bin/);
    try {
      parseXlsb(zip, createTestCtx());
    } catch (err) {
      expect((err as { code?: string }).code).toBe("UNSUPPORTED_FORMAT");
    }
    expect(() => parseWorkbook(bookZip([], {}), createTestCtx())).toThrow(/没有可读取的工作表/);
  });

  it("解析各类型单元格与短单元格记录", () => {
    const sst = sstBin([{ text: "第一项" }, { text: "共享文本" }]);
    const sheet = concat([
      rowHdr(0),
      shortIsst(0),
      cellRk(1, (42 << 2) | 2),
      cellError(2, 0x07),
      cellBool(3, 1),
      cellReal(4, 3.5),
      cellSt(5, "直接文本"),
      cellIsst(6, 1),
      shortReal(7.25),
      shortBool(0),
      cellBlank(9, 0),
      cellIsst(10, 99),
      rowHdr(1),
      cellSt(0, "x")
    ]);
    const doc = parseWorkbook(
      bookZip([bundleSh("Data", "rId1")], {
        "xl/worksheets/sheet1.bin": sheet,
        "xl/sharedStrings.bin": sst
      }),
      createTestCtx()
    );
    const rows = doc.sheets[0].rows;
    expect(rows[0][0]).toMatchObject({ v: "第一项", type: "s" });
    expect(rows[0][1]).toMatchObject({ v: "42", type: "n", raw: 42 });
    expect(rows[0][2]).toMatchObject({ v: "#DIV/0!", type: "e" });
    expect(rows[0][3]).toMatchObject({ v: "TRUE", type: "b" });
    expect(rows[0][4]).toMatchObject({ v: "3.5", type: "n", raw: 3.5 });
    expect(rows[0][5]).toMatchObject({ v: "直接文本", type: "s" });
    expect(rows[0][6]).toMatchObject({ v: "共享文本", type: "s" });
    expect(rows[0][7]).toMatchObject({ v: "7.25", type: "n", raw: 7.25 });
    expect(rows[0][8]).toMatchObject({ v: "FALSE", type: "b" });
    expect(rows[0][9]).toBeUndefined();
    expect(rows[0][10]).toBeUndefined();
    expect(rows[1][0]).toMatchObject({ v: "x", type: "s" });
    expect(doc.sheets[0].maxRow).toBe(1);
    expect(doc.sheets[0].maxCol).toBe(8);
  });

  it("样式表：数字格式、字体、纯色/图案/渐变填充、边框、对齐与差分样式，富文本片段映射字体", () => {
    const styles = stylesBin({
      fmts: [{ id: 164, code: "0.00" }],
      fonts: [fontRec({ name: "Calibri" }), fontRec({ name: "Arial", sizePt: 12, bold: true, color: [255, 0, 0] })],
      fills: [
        fillNone(),
        fillPattern(1, [255, 0, 0], [0, 0, 0]),
        fillPattern(2, [0x11, 0x22, 0x33], [0x44, 0x55, 0x66]),
        fillGradient(
          [
            { pos: 0, rgb: [255, 0, 0] },
            { pos: 1, rgb: [0, 0, 255] }
          ],
          90
        )
      ],
      borders: [borderRec({}), borderRec({ top: 1, bottom: 6, left: 2, right: 3 }, [0, 0, 255])],
      xfs: [
        xfRec(),
        xfRec({ fmt: 164, font: 1, fill: 1, border: 1 }),
        xfRec({ fill: 2 }),
        xfRec({ fill: 3 }),
        xfRec({ flags2: 0x4a })
      ],
      dxfs: [
        dxfRec([
          { type: 0x19, data: u16(700) },
          { type: 0x05, data: rgbColor(0, 255, 0) },
          { type: 0x00, data: [1] },
          { type: 0x01, data: rgbColor(255, 255, 0) }
        ])
      ]
    });
    const sst = sstBin([{ text: "HelloWorld", runs: [{ ich: 5, ifnt: 1 }] }]);
    const sheet = concat([rowHdr(0), cellReal(0, 3.14159, 1), cellIsst(1, 0), cellBlank(2, 1)]);
    const doc = parseWorkbook(
      bookZip([bundleSh("Data", "rId1")], {
        "xl/worksheets/sheet1.bin": sheet,
        "xl/styles.bin": styles,
        "xl/sharedStrings.bin": sst
      }),
      createTestCtx()
    );

    expect(doc.formats?.[1]).toBe("0.00");
    expect(doc.styles[1].font).toMatchObject({ name: "Arial", sizePt: 12, bold: true, color: "#FF0000" });
    expect(doc.styles[1].fill).toBe("#FF0000");
    expect(doc.styles[1].border).toEqual({
      top: { style: "thin", color: "#0000FF" },
      bottom: { style: "double", color: "#0000FF" },
      left: { style: "medium", color: "#0000FF" },
      right: { style: "dashed", color: "#0000FF" }
    });
    expect(doc.styles[2].fill).toEqual({ kind: "pattern", pattern: "mediumGray", fg: "#112233", bg: "#445566" });
    expect(doc.styles[3].fill).toEqual({
      kind: "gradient",
      gradientType: "linear",
      degree: 90,
      stops: [
        { pos: 0, color: "#FF0000" },
        { pos: 1, color: "#0000FF" }
      ]
    });
    expect(doc.styles[4]).toMatchObject({ alignH: "center", alignV: "middle", wrap: true });
    expect(doc.dxfs).toEqual([{ bold: true, fontColor: "#00FF00", fill: "#FFFF00" }]);

    const rows = doc.sheets[0].rows;
    expect(rows[0][0]).toMatchObject({ v: "3.14", s: 1, raw: 3.14159 });
    expect(rows[0][1].v).toBe("HelloWorld");
    expect(rows[0][1].runs).toEqual([
      { t: "Hello" },
      { t: "World", bold: true, color: "#FF0000", font: "Arial", sizePt: 12 }
    ]);
    expect(rows[0][2]).toMatchObject({ v: "", s: 1 });
  });

  it("普通公式、共享公式与数组公式", () => {
    const sheet = concat([
      rowHdr(0),
      fmlaNum(0, 3, rgceAdd12()),
      fmlaString(1, "旧值", ptgInt(5)),
      fmlaBool(2, 1, ptgInt(1)),
      fmlaError(3, 0x07, Uint8Array.from([0x1c, 0x07])),
      fmlaNum(5, 30, ptgExp()),
      rowHdr(1),
      fmlaNum(5, 40, ptgExp()),
      rowHdr(2),
      fmlaNum(0, 0, ptgExp()),
      fmlaNum(1, 0, ptgExp()),
      rowHdr(3),
      fmlaNum(0, 0, ptgExp()),
      fmlaNum(1, 0, ptgExp()),
      // 共享公式 F1:F2：相对引用左移 5 列 → A1 / A2
      shrFmla(0, 1, 5, 5, Uint8Array.from([0x2c, ...u32(0), ...u16(0xc000 | 0x3ffb)])),
      // 数组公式 A3:B4
      arrFmla(2, 3, 0, 1, rgceAdd12())
    ]);
    const doc = parseWorkbook(bookZip([bundleSh("Data", "rId1")], { "xl/worksheets/sheet1.bin": sheet }), createTestCtx());
    const rows = doc.sheets[0].rows;

    expect(rows[0][0]).toMatchObject({ f: "(1+2)", raw: 3, type: "n" });
    expect(rows[0][1]).toMatchObject({ f: "5", raw: 5, type: "n" });
    expect(rows[0][2]).toMatchObject({ f: "1", raw: 1, type: "n" });
    expect(rows[0][3]).toMatchObject({ f: "#DIV/0!", type: "e" });

    // 共享公式主格与从格
    expect(rows[0][5]).toMatchObject({ f: "A1", fType: "shared", fRef: "F1:F2" });
    expect(rows[1][5]).toMatchObject({ f: "A2", fType: "shared" });
    expect(rows[1][5].fRef).toBeUndefined();

    // 数组公式：仅主格保存公式文本，从格标记 array 类型
    expect(rows[2][0]).toMatchObject({ f: "(1+2)", fType: "array", fRef: "A3:B4" });
    for (const [r, c] of [[2, 1], [3, 0], [3, 1]] as const) {
      expect(rows[r][c].fType).toBe("array");
      expect(rows[r][c].f).toBeUndefined();
    }
  });

  it("定义名称、日期系统与外部表引用", () => {
    const wb = concat([
      wbProp(true),
      bundleSh("Data", "rId1"),
      rec(0x165),
      rec(0x163, xstr("rIdExt")),
      externSheetRec([
        { book: 0, first: -2 },
        { book: 0, first: 0 },
        { book: 1, first: 0 },
        { book: 0, first: -1 }
      ]),
      nameRec("MyNum", 0, 0xffffffff, ptgInt(42)),
      nameRec("HiddenLocal", 1, 0, ptgRef(0, 0, false)),
      nameRec("ExtRef", 0, 0xffffffff, ptgRef3d(2, 0, 0xc000)),
      nameRec("ThisBookRef", 0, 0xffffffff, ptgRef3d(0, 0, 0xc000)),
      nameRec("LocalRef", 0, 0xffffffff, ptgRef3d(1, 0, 0xc000)),
      nameRec("Alias", 0, 0xffffffff, Uint8Array.from([0x23, ...u32(1)])),
      rec(0x27, [...u32(0), 0, ...u32(0xffffffff), ...xstr(""), ...u32(0)])
    ]);
    const rels = simpleRels([
      { id: "rId1", type: REL_WS, target: "worksheets/sheet1.bin" },
      { id: "rIdExt", type: REL_EXT, target: "externalLinks/externalLink1.bin" }
    ]);
    const buf = bookZip(
      [wb],
      {
        "xl/worksheets/sheet1.bin": concat([rowHdr(0), fmlaNum(0, 0, ptgRef3d(2, 0, 0xc000))]),
        "xl/externalLinks/externalLink1.bin": rec(0x167, [...u32(1), ...xstr("ExtSheet")])
      },
      {},
      rels
    );
    const doc = parseWorkbook(buf, createTestCtx());
    expect(doc.date1904).toBe(true);
    expect(doc.sheets[0].rows[0][0].f).toBe("[1]ExtSheet!A1");
    expect(doc.definedNames).toEqual([
      { name: "MyNum", formula: "42" },
      { name: "HiddenLocal", formula: "$A$1", localSheetId: 0, hidden: true },
      { name: "ExtRef", formula: "[1]ExtSheet!A1" },
      { name: "ThisBookRef", formula: "#ThisWorkbook!A1" },
      { name: "LocalRef", formula: "Data!A1" },
      { name: "Alias", formula: "MyNum" }
    ]);
  });

  it("工作表布局：默认列宽行高、列宽/隐藏列、行高/隐藏行、冻结窗格与合并单元格", () => {
    const sheet = concat([
      wsFmtInfo({ chars: 10, rowsPx: 24 }),
      colInfo(2, 3, 20),
      colInfo(4, 4, 10, true),
      pane(1, 2),
      mergeCell(0, 1, 2, 3),
      rowHdr(0),
      cellSt(0, "x"),
      rowHdr(1, { heightPx: 30, hidden: true, custom: true }),
      rowHdr(2, { heightPx: 45, custom: true })
    ]);
    const doc = parseWorkbook(bookZip([bundleSh("Data", "rId1")], { "xl/worksheets/sheet1.bin": sheet }), createTestCtx());
    const s = doc.sheets[0];
    const mdw = defaultDigitWidthPx(undefined);
    expect(s.defaultRowHeightPx).toBe(24);
    expect(s.defaultColWidthPx).toBe(charsToPx(10, mdw));
    expect(s.colWidths).toEqual({ 2: charsToPx(20, mdw), 3: charsToPx(20, mdw), 4: charsToPx(10, mdw) });
    expect(s.hiddenCols).toEqual([4]);
    expect(s.rowHeights).toEqual({ 1: 30, 2: 45 });
    expect(s.hiddenRows).toEqual([1]);
    expect(s.autoRows).toEqual([0]);
    expect(s.freeze).toEqual({ rows: 1, cols: 2 });
    expect(s.merges).toEqual([{ r1: 0, r2: 1, c1: 2, c2: 3 }]);
    expect(s.maxRow).toBe(1);
    expect(s.maxCol).toBe(3);
  });

  it("条件格式：比较/表达式/色阶/数据条/图标集/前 N/均值/重复唯一/文本/空值/错误/时间段", () => {
    const refA1 = ptgRef(0, 0);
    const sheet = concat([
      cfRangeBegin(0, 0, 0, 2),
      cfRuleBegin({ type: 1, dxfId: 1, priority: 1, param: 4, flags: 0x02, f1: ptgInt(5), f2: ptgInt(10) }),
      CF_RULE_END(),
      cfRuleBegin({ type: 2, template: 0, priority: 2, f1: refA1 }),
      CF_RULE_END(),
      cfRuleBegin({ type: 3, priority: 3 }),
      cfvoRec({ type: 2 }),
      cfvoRec({ type: 1, num: 50 }),
      cfvoRec({ type: 3 }),
      cfColor(255, 0, 0),
      cfColor(255, 255, 0),
      CF_RULE_END(),
      cfRuleBegin({ type: 4, priority: 4 }),
      cfDataBarBegin(true),
      cfvoRec({ type: 2 }),
      cfvoRec({ type: 3 }),
      cfColor(0, 0, 255),
      CF_RULE_END(),
      cfRuleBegin({ type: 6, priority: 5 }),
      cfIconSetBegin(0, 0x02),
      cfvoRec({ type: 2 }),
      cfvoRec({ type: 4, num: 33 }),
      CF_RULE_END(),
      cfRuleBegin({ type: 5, priority: 6, param: 5, flags: 0x08 | 0x10 }),
      CF_RULE_END(),
      cfRuleBegin({ type: 2, template: 25, priority: 7, param: 2 }),
      CF_RULE_END(),
      cfRuleBegin({ type: 2, template: 29, priority: 8 }),
      CF_RULE_END(),
      cfRuleBegin({ type: 2, template: 27, priority: 9 }),
      CF_RULE_END(),
      cfRuleBegin({ type: 2, template: 7, priority: 10 }),
      CF_RULE_END(),
      cfRuleBegin({ type: 2, template: 8, priority: 11, param: 0, strParam: "abc", f1: refA1 }),
      CF_RULE_END(),
      cfRuleBegin({ type: 2, template: 9, priority: 12, f1: refA1 }),
      CF_RULE_END(),
      cfRuleBegin({ type: 2, template: 11, priority: 13 }),
      CF_RULE_END(),
      cfRuleBegin({ type: 2, template: 15, priority: 14, param: 0, f1: refA1 }),
      CF_RULE_END(),
      CF_END()
    ]);
    const doc = parseWorkbook(bookZip([bundleSh("Data", "rId1")], { "xl/worksheets/sheet1.bin": sheet }), createTestCtx());
    const cfs = doc.sheets[0].conditionalFormats;
    expect(cfs).toHaveLength(1);
    expect(cfs![0].ranges).toEqual([{ r1: 0, r2: 0, c1: 0, c2: 2 }]);
    const rules = cfs![0].rules;
    expect(rules).toHaveLength(14);
    expect(rules[0]).toEqual({
      type: "cellIs",
      operator: "greaterThan",
      priority: 1,
      stopIfTrue: true,
      dxfId: 1,
      formulas: ["5", "10"]
    });
    expect(rules[1]).toEqual({ type: "expression", priority: 2, formulas: ["A1"] });
    expect(rules[2]).toEqual({
      type: "colorScale",
      priority: 3,
      cfvo: [{ type: "min" }, { type: "num", val: "50" }, { type: "max" }],
      colors: ["#FF0000", "#FFFF00"]
    });
    expect(rules[3]).toEqual({
      type: "dataBar",
      priority: 4,
      showValue: true,
      barColor: "#0000FF",
      cfvo: [{ type: "min" }, { type: "max" }]
    });
    expect(rules[4]).toEqual({
      type: "iconSet",
      priority: 5,
      iconSet: "3Arrows",
      showValue: false,
      cfvo: [{ type: "min" }, { type: "percent", val: "33" }]
    });
    expect(rules[5]).toEqual({ type: "top10", priority: 6, rank: 5, bottom: true, percent: true });
    expect(rules[6]).toEqual({ type: "aboveAverage", priority: 7, aboveAverage: true, stdDev: 2 });
    expect(rules[7]).toEqual({ type: "aboveAverage", priority: 8, aboveAverage: true, equalAverage: true });
    expect(rules[8]).toEqual({ type: "duplicateValues", priority: 9 });
    expect(rules[9]).toEqual({ type: "uniqueValues", priority: 10 });
    expect(rules[10]).toEqual({ type: "containsText", priority: 11, text: "abc", formulas: ["A1"] });
    expect(rules[11]).toEqual({ type: "containsBlanks", priority: 12, formulas: ["A1"] });
    expect(rules[12]).toEqual({ type: "containsErrors", priority: 13 });
    expect(rules[13]).toEqual({ type: "timePeriod", priority: 14, timePeriod: "today", formulas: ["A1"] });
  });

  it("数据验证：列表字面量/区域引用、数值区间与操作符、提示与错误信息", () => {
    const sheet = concat([
      dval({
        type: 3,
        allowBlank: true,
        suppressCombo: true,
        showInputMsg: true,
        r1: 0,
        r2: 2,
        c1: 0,
        c2: 0,
        errorTitle: "错误标题",
        error: "错误信息",
        promptTitle: "提示标题",
        prompt: "提示内容",
        f1: ptgStr("a,b,c")
      }),
      dval({ type: 3, r1: 0, r2: 0, c1: 1, c2: 1, f1: ptgArea(0, 2, 0, 0) }),
      dval({ type: 1, operator: 0, r1: 0, r2: 0, c1: 2, c2: 2, f1: ptgInt(1), f2: ptgInt(10) }),
      dval({ type: 2, operator: 4, r1: 0, r2: 0, c1: 3, c2: 3, f1: ptgInt(3) }),
      dval({ type: 7, operator: 4, r1: 0, r2: 0, c1: 4, c2: 4, f1: ptgInt(9) })
    ]);
    const doc = parseWorkbook(bookZip([bundleSh("Data", "rId1")], { "xl/worksheets/sheet1.bin": sheet }), createTestCtx());
    const dvs = doc.sheets[0].dataValidations!;
    expect(dvs).toHaveLength(5);

    expect(dvs[0]).toEqual({
      ranges: [{ r1: 0, r2: 2, c1: 0, c2: 0 }],
      type: "list",
      listItems: ["a", "b", "c"],
      allowBlank: true,
      showDropDown: true,
      showInputMessage: true,
      promptTitle: "提示标题",
      prompt: "提示内容",
      error: "错误信息"
    });
    expect(dvs[1]).toMatchObject({
      ranges: [{ r1: 0, r2: 0, c1: 1, c2: 1 }],
      type: "list",
      listRef: "A1:A3",
      showInputMessage: false
    });
    expect(dvs[1].allowBlank).toBeUndefined();
    expect(dvs[1].showDropDown).toBeUndefined();
    expect(dvs[1].error).toBeUndefined();
    expect(dvs[2]).toMatchObject({
      ranges: [{ r1: 0, r2: 0, c1: 2, c2: 2 }],
      type: "whole",
      operator: "between",
      formula1: "1",
      formula2: "10"
    });
    expect(dvs[3]).toMatchObject({ type: "decimal", operator: "greaterThan", formula1: "3" });
    expect(dvs[4]).toMatchObject({ type: "custom", formula1: "9" });
    expect(dvs[4].operator).toBeUndefined();
  });

  it("批注：作者表、单元格坐标与富文本文本", () => {
    const buf = bookZip(
      [bundleSh("Data", "rId1")],
      {
        "xl/worksheets/sheet1.bin": rec(0x92),
        "xl/comments1.bin": commentsBin(
          [
            { r: 1, c: 2, authorIdx: 0, text: "第一条批注" },
            { r: 3, c: 4, authorIdx: 1, text: "第二条" }
          ],
          ["Alice", "Bob"]
        )
      },
      {
        "xl/worksheets/_rels/sheet1.bin.rels": simpleRels([
          { id: "rId1", type: REL_COMMENTS, target: "../comments1.bin" }
        ])
      }
    );
    const doc = parseWorkbook(buf, createTestCtx());
    expect(doc.sheets[0].comments).toEqual([
      { r: 1, c: 2, author: "Alice", text: "第一条批注" },
      { r: 3, c: 4, author: "Bob", text: "第二条" }
    ]);
  });

  it("缺少关系文件或 relId 为空时回退默认工作表路径", () => {
    const wb = concat([bundleSh("Sheet1", null)]);
    const buf = bookZip([wb], { "xl/worksheets/sheet1.bin": concat([rowHdr(0), cellSt(0, "ok")]) }, {}, null);
    const doc = parseWorkbook(buf, createTestCtx());
    expect(doc.sheets[0].name).toBe("Sheet1");
    expect(doc.sheets[0].rows[0][0].v).toBe("ok");
  });

  it("跳过图表工作表，缺失工作表数据文件时告警", () => {
    const rels = simpleRels([
      { id: "rId1", type: REL_WS, target: "worksheets/sheet1.bin" },
      { id: "rId2", type: REL_CHARTSHEET, target: "chartsheets/sheet1.bin" }
    ]);
    const wb = concat([bundleSh("Chart1", "rId2", 1), bundleSh("Data", "rId1", 2)]);
    const doc = parseWorkbook(
      bookZip(
        [wb],
        {
          "xl/worksheets/sheet1.bin": concat([rowHdr(0), cellSt(0, "v")]),
          "xl/chartsheets/sheet1.bin": new Uint8Array(0)
        },
        {},
        rels
      ),
      createTestCtx()
    );
    expect(doc.sheets.map(s => s.name)).toEqual(["Data"]);

    const warnings: string[] = [];
    const ctx = createTestCtx({ warn: code => warnings.push(code) });
    expect(() => parseWorkbook(bookZip([concat([bundleSh("Missing", "rId1")])], {}, {}, DEFAULT_RELS), ctx)).toThrow(
      /没有可读取的工作表/
    );
    expect(warnings).toContain("sheet.missing");
  });

  it("容忍未知记录与截断字节，不丢失已解析数据", () => {
    const wb = concat([rec(0x30, [1, 2, 3]), bundleSh("Data", "rId1"), new Uint8Array([0xe5])]);
    const sheet = concat([
      rec(0x30, [9, 9]),
      rowHdr(0),
      cellSt(0, "容错"),
      new Uint8Array([0xe5])
    ]);
    const doc = parseWorkbook(bookZip([wb], { "xl/worksheets/sheet1.bin": sheet }), createTestCtx());
    expect(doc.sheets[0].rows[0][0].v).toBe("容错");
  });
});
