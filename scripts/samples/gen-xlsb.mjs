/**
 * playground 内置样本生成模块（xlsb / BIFF12 二进制工作簿）。
 * 由调用方传入输出目录（playground/public/samples），生成逻辑独立于 gen-samples.mjs。
 * 所有样本均为脚本合成，不含任何真实文件或真实个人数据。
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";

/* ───────────────────────── 字节读写辅助 ───────────────────────── */

const u16 = v => [v & 0xff, (v >> 8) & 0xff];
const u32 = v => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff];
const f64 = v => {
  const b = new ArrayBuffer(8);
  new DataView(b).setFloat64(0, v, true);
  return Array.from(new Uint8Array(b));
};
const utf16 = s => Array.from(s, ch => ch.charCodeAt(0)).flatMap(c => u16(c));
const xstr = s => [...u32(s.length), ...utf16(s)];
const xnull = s => (s === null ? u32(0xffffffff) : xstr(s));

function setU16(arr, off, v) {
  arr[off] = v & 0xff;
  arr[off + 1] = (v >> 8) & 0xff;
}
function setU32(arr, off, v) {
  arr[off] = v & 0xff;
  arr[off + 1] = (v >> 8) & 0xff;
  arr[off + 2] = (v >> 16) & 0xff;
  arr[off + 3] = (v >>> 24) & 0xff;
}
function setF64(arr, off, v) {
  const b = f64(v);
  for (let i = 0; i < 8; i++) arr[off + i] = b[i];
}

function concat(parts) {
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

/** BIFF12 记录：变长类型（1~2 字节）+ 变长长度（1~4 字节 base-128） */
function rec(type, payload = []) {
  const p = payload instanceof Uint8Array ? payload : Uint8Array.from(payload);
  const head = [];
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

const rgbColor = (r, g, b) => [2 << 1, 0, 0, 0, r, g, b, 0];
const richStr = text => [0x00, ...xstr(text)];

function simpleRels(items) {
  const body = items.map(i => `<Relationship Id="${i.id}" Type="${i.type}" Target="${i.target}"/>`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`;
}

const REL_WS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet";
const REL_COMMENTS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments";

/* ───────────────────────── workbook.bin ───────────────────────── */

const bundleSh = (name, relId, tabId) =>
  rec(0x9c, [...u32(0), ...u32(tabId), ...xnull(relId), ...xstr(name)]);

const externSheetRec = entries => {
  const payload = [...u32(entries.length)];
  for (let i = 0; i < entries.length; i++) {
    payload.push(...u32(entries[i].book), ...u32(entries[i].first), ...u32(i));
  }
  return rec(0x16a, payload);
};

const nameRec = (name, flags, itab, rgce) => {
  const rg = Array.from(rgce);
  return rec(0x27, [...u32(flags), 0, ...u32(itab), ...xstr(name), ...u32(rg.length), ...rg]);
};

/* ───────────────────────── 公式令牌 ───────────────────────── */

const ptgInt = v => Uint8Array.from([0x1e, ...u16(v)]);
const ptgNum = v => Uint8Array.from([0x1f, ...f64(v)]);
const ptgStr = s => Uint8Array.from([0x17, ...u16(s.length), ...utf16(s)]);
const ptgName = iname => Uint8Array.from([0x23, ...u32(iname)]);
const ptgExp = () => Uint8Array.from([0x01, 0, 0, 0, 0]);
function ptgRef(row, col, relative = true) {
  const cf = (relative ? 0xc000 : 0) | col;
  return Uint8Array.from([0x24, ...u32(row), ...u16(cf)]);
}
function ptgArea(r1, r2, c1, c2, relative = true) {
  const base = relative ? 0xc000 : 0;
  return Uint8Array.from([0x25, ...u32(r1), ...u32(r2), ...u16(base | c1), ...u16(base | c2)]);
}
const ptgRef3d = (ixti, row, colField) => Uint8Array.from([0x3a, ...u16(ixti), ...u32(row), ...u16(colField)]);
/** PtgRefN：相对偏移引用（colField 带 0xc000，列 delta 以 0x4000 补码表示） */
const ptgRefN = (rawRow, colField) => Uint8Array.from([0x2c, ...u32(rawRow), ...u16(colField)]);
/** PtgFuncVar：argc(1) + iftab(2) */
const ptgFuncVar = (argc, iftab) => Uint8Array.from([0x22, argc, ...u16(iftab)]);

const IF_FUNC = 1;
const SUM_FUNC = 4;
const AVERAGE_FUNC = 5;
const MAX_FUNC = 7;
const ROUND_FUNC = 27;

/* ───────────────────────── 单元格记录 ───────────────────────── */

const cellHead = (col, style = 0) => [...u32(col), style & 0xff, (style >> 8) & 0xff, (style >> 16) & 0xff, 0];
const cellBlank = (col, style = 0) => rec(0x01, cellHead(col, style));
/** BIFF12 Rk 整数编码：(v << 2) | 2 */
const rkInt = v => ((v << 2) | 2) >>> 0;
const cellRk = (col, rk, style = 0) => rec(0x02, [...cellHead(col, style), ...u32(rk)]);
const cellReal = (col, v, style = 0) => rec(0x05, [...cellHead(col, style), ...f64(v)]);
const cellSt = (col, s, style = 0) => rec(0x06, [...cellHead(col, style), ...xstr(s)]);
const cellIsst = (col, idx, style = 0) => rec(0x07, [...cellHead(col, style), ...u32(idx)]);
const fmlaString = (col, text, rgce, style = 0) =>
  rec(0x08, [...cellHead(col, style), ...xstr(text), ...u16(0), ...u32(rgce.length), ...Array.from(rgce)]);
const fmlaNum = (col, v, rgce, style = 0) =>
  rec(0x09, [...cellHead(col, style), ...f64(v), ...u16(0), ...u32(rgce.length), ...Array.from(rgce)]);

/* ───────────────────────── 布局与公式块 ───────────────────────── */

const rowHdr = (row, opts = {}) => {
  const miyRw = opts.heightPx !== undefined ? Math.round(opts.heightPx * 15) : 300;
  let bits = 0;
  if (opts.hidden) bits |= 0x10;
  if (opts.custom) bits |= 0x20;
  return rec(0x00, [...u32(row), ...u32(0), ...u16(miyRw), 0, bits]);
};
const colInfo = (c1, c2, chars, hidden = false) =>
  rec(0x3c, [...u32(c1), ...u32(c2), ...u32(Math.round(chars * 256)), ...u32(0), ...u16(hidden ? 1 : 0)]);
const wsFmtInfo = opts => {
  const cch = opts.chars ?? 0;
  const miy = opts.rowsPx !== undefined ? Math.round(opts.rowsPx * 15) : 0;
  const flags = opts.rowsPx !== undefined ? 1 : 0;
  return rec(0x1e5, [...u32(0xffffffff), ...u16(cch), ...u16(miy), ...u16(flags)]);
};
const pane = (rows, cols) => rec(0x97, [...f64(rows), ...f64(cols), ...u32(0), ...u32(0), ...u32(0), 1]);
const mergeCell = (rw1, rw2, c1, c2) => rec(0xb0, [...u32(rw1), ...u32(rw2), ...u32(c1), ...u32(c2)]);
const shrFmla = (r1, r2, c1, c2, rgce) =>
  rec(0x1ab, [...u32(r1), ...u32(r2), ...u32(c1), ...u32(c2), ...u32(rgce.length), ...Array.from(rgce)]);

/* ───────────────────────── styles.bin ───────────────────────── */

const fontRec = opts => {
  const head = new Array(21).fill(0);
  setU16(head, 0, Math.round((opts.sizePt ?? 11) * 20));
  setU16(head, 2, opts.italic ? 2 : 0);
  setU16(head, 4, opts.bold ? 700 : 400);
  if (opts.color) {
    const c = rgbColor(opts.color[0], opts.color[1], opts.color[2]);
    for (let i = 0; i < 8; i++) head[12 + i] = c[i];
  }
  return rec(0x2b, [...head, ...xstr(opts.name)]);
};
const fillNone = () => rec(0x2d, new Array(20).fill(0));
const fillPattern = (fls, fg, bg) =>
  rec(0x2d, [...u32(fls), ...rgbColor(fg[0], fg[1], fg[2]), ...rgbColor(bg[0], bg[1], bg[2])]);
const fillGradient = (stops, degree = 90) => {
  const b = new Array(68 + stops.length * 16).fill(0);
  setU32(b, 0, 0x28);
  setU32(b, 20, 0);
  setF64(b, 24, degree);
  setU32(b, 64, stops.length);
  let pos = 68;
  for (const s of stops) {
    const c = rgbColor(s.rgb[0], s.rgb[1], s.rgb[2]);
    for (let i = 0; i < 8; i++) b[pos + i] = c[i];
    setF64(b, pos + 8, s.pos);
    pos += 16;
  }
  return rec(0x2d, b);
};
const borderRec = (styles, color = [0, 0, 0]) => {
  const b = new Array(41).fill(0);
  const c = rgbColor(color[0], color[1], color[2]);
  const put = (dg, off) => {
    if (dg === undefined) return;
    b[off] = dg;
    for (let i = 0; i < 8; i++) b[off + 2 + i] = c[i];
  };
  put(styles.top, 1);
  put(styles.bottom, 11);
  put(styles.left, 21);
  put(styles.right, 31);
  return rec(0x2e, b);
};
const xfRec = (opts = {}) => {
  const b = new Array(16).fill(0);
  setU16(b, 0, 0xffff);
  setU16(b, 2, opts.fmt ?? 0);
  setU16(b, 4, opts.font ?? 0);
  setU16(b, 6, opts.fill ?? 0);
  setU16(b, 8, opts.border ?? 0);
  b[12] = opts.flags2 ?? 0;
  return rec(0x2f, b);
};
const dxfRec = props => {
  const out = [0, 0, 0, 0, ...u16(props.length)];
  for (const p of props) out.push(...u16(p.type), ...u16(4 + p.data.length), ...p.data);
  return rec(0x1fb, out);
};
const stylesBin = ({ fmts = [], fonts, fills = [], borders = [], xfs, dxfs = [] }) => {
  const parts = [];
  if (fmts.length) {
    parts.push(rec(0x267));
    for (const f of fmts) parts.push(rec(0x2c, [...u16(f.id), ...xstr(f.code)]));
    parts.push(rec(0x268));
  }
  parts.push(rec(0x263), ...fonts, rec(0x264));
  parts.push(rec(0x25b), ...fills, rec(0x25c));
  parts.push(rec(0x265), ...borders, rec(0x266));
  parts.push(rec(0x269), ...xfs, rec(0x26a));
  if (dxfs.length) parts.push(rec(0x1f9), ...dxfs, rec(0x1fa));
  return concat(parts);
};

/* ───────────────────────── sharedStrings.bin ───────────────────────── */

const sstBin = texts => {
  const parts = [rec(0x141, [...u32(texts.length), ...u32(0)])];
  for (const t of texts) parts.push(rec(0x13, richStr(t)));
  parts.push(rec(0x142));
  return concat(parts);
};

/* ───────────────────────── 条件格式 / 数据验证 / 批注 ───────────────────────── */

const cfRangeBegin = (rw1, rw2, c1, c2) =>
  rec(0x1cd, [...new Array(8).fill(0), ...u32(1), ...u32(rw1), ...u32(rw2), ...u32(c1), ...u32(c2)]);
const cfRuleBegin = opts => {
  const head = new Array(42).fill(0);
  setU32(head, 0, opts.type);
  setU32(head, 4, opts.template ?? 0);
  setU32(head, 8, opts.dxfId ?? 0xffffffff);
  setU32(head, 12, opts.priority);
  setU32(head, 16, opts.param ?? 0);
  setU16(head, 28, opts.flags ?? 0);
  setU32(head, 30, opts.f1 ? 1 : 0);
  setU32(head, 34, opts.f2 ? 1 : 0);
  const body = [...head, ...xnull(opts.strParam ?? null)];
  const formula = f => [...u32(f.length), ...Array.from(f), ...u32(0)];
  if (opts.f1) body.push(...formula(opts.f1));
  if (opts.f2) body.push(...formula(opts.f2));
  return rec(0x1cf, body);
};
const cfvoRec = opts => {
  const head = new Array(24).fill(0);
  setU32(head, 0, opts.type);
  if (opts.formula) {
    setU32(head, 20, opts.formula.length);
    return rec(0x1d7, [...head, ...u32(opts.formula.length), ...Array.from(opts.formula)]);
  }
  setF64(head, 4, opts.num ?? 0);
  return rec(0x1d7, head);
};
const cfColor = (r, g, b) => rec(0x234, rgbColor(r, g, b));
const cfIconSetBegin = (set, flags) => rec(0x1d1, [...u32(set), ...u16(flags)]);
const cfDataBarBegin = showValue => rec(0x1d3, [0, 0, showValue ? 1 : 0]);
const CF_RULE_END = () => rec(0x1d0);
const CF_END = () => rec(0x1ce);

const dvalRec = opts => {
  const payload = [];
  payload.push(opts.type & 0x0f);
  payload.push((opts.allowBlank ? 0x01 : 0) | (opts.suppressCombo ? 0x02 : 0));
  payload.push((opts.showInputMsg ? 0x04 : 0) | ((opts.operator ?? 0) << 4));
  payload.push(0);
  payload.push(...u32(1), ...u32(opts.r1), ...u32(opts.r2), ...u32(opts.c1), ...u32(opts.c2));
  payload.push(...xnull(opts.errorTitle ?? null));
  payload.push(...xnull(opts.error ?? null));
  payload.push(...xnull(opts.promptTitle ?? null));
  payload.push(...xnull(opts.prompt ?? null));
  const formula = f => {
    const bytes = f ? Array.from(f) : [];
    return [...u32(bytes.length), ...bytes, ...u32(0)];
  };
  payload.push(...formula(opts.f1));
  payload.push(...formula(opts.f2));
  return rec(0x40, payload);
};

const commentsBin = (comments, authors) => {
  const parts = [];
  for (const a of authors) parts.push(rec(0x278, xstr(a)));
  for (const cm of comments) {
    parts.push(
      rec(0x27b, [...u32(cm.authorIdx), ...u32(cm.r), ...u32(cm.r), ...u32(cm.c), ...u32(cm.c), ...new Array(16).fill(0)]),
      rec(0x27d, richStr(cm.text)),
      rec(0x27c)
    );
  }
  return concat(parts);
};

/* ───────────────────────── 样式定义 ───────────────────────── */

const BMP = {
  BLUE: [37, 99, 235],
  BLUE_LIGHT: [219, 234, 254],
  CYAN: [34, 211, 238],
  GRAY_900: [31, 41, 55],
  GRAY_200: [229, 231, 235],
  BORDER: [203, 213, 225],
  YELLOW_BG: [254, 243, 199],
  RED: [220, 38, 38],
  RED_BG: [254, 226, 226],
  GREEN: [22, 163, 74],
  GREEN_BG: [220, 252, 231],
  WHITE: [255, 255, 255]
};

const S = {
  DEFAULT: 0,
  TITLE: 1,
  HEADER: 2,
  DECIMAL: 3,
  INTEGER: 4,
  CURRENCY: 5,
  DATE: 6,
  PERCENT: 7,
  SUMMARY: 8,
  DONE: 9,
  GRADIENT_TITLE: 10,
  PATTERN: 11,
  TEXT: 12,
  SUMMARY_CURRENCY: 13,
  SUMMARY_PERCENT: 14
};

function buildStyles() {
  return stylesBin({
    fmts: [
      { id: 164, code: "0.00" },
      { id: 165, code: "#,##0" },
      { id: 166, code: "¥#,##0.00" },
      { id: 167, code: "yyyy-mm-dd" },
      { id: 168, code: "0.0%" }
    ],
    fonts: [
      fontRec({ name: "微软雅黑", sizePt: 11 }),
      fontRec({ name: "微软雅黑", sizePt: 16, bold: true, color: BMP.WHITE }),
      fontRec({ name: "微软雅黑", sizePt: 11, bold: true, color: BMP.GRAY_900 }),
      fontRec({ name: "微软雅黑", sizePt: 11, bold: true }),
      fontRec({ name: "微软雅黑", sizePt: 11, color: BMP.RED }),
      fontRec({ name: "微软雅黑", sizePt: 11, bold: true, color: BMP.GREEN })
    ],
    fills: [
      fillNone(),
      fillPattern(1, BMP.BLUE, BMP.WHITE),
      fillPattern(1, BMP.GRAY_200, BMP.WHITE),
      fillPattern(1, BMP.YELLOW_BG, BMP.WHITE),
      fillPattern(1, BMP.RED_BG, BMP.WHITE),
      fillPattern(1, BMP.GREEN_BG, BMP.WHITE),
      fillPattern(2, BMP.GRAY_900, BMP.GRAY_200),
      fillGradient(
        [
          { pos: 0, rgb: BMP.BLUE },
          { pos: 1, rgb: BMP.CYAN }
        ],
        90
      )
    ],
    borders: [
      borderRec({}),
      borderRec({ top: 1, bottom: 1, left: 1, right: 1 }, BMP.BORDER),
      borderRec({ top: 1, bottom: 6, left: 1, right: 1 }, BMP.BLUE)
    ],
    xfs: [
      xfRec(), // 0 默认
      xfRec({ font: 1, fill: 1, border: 1, flags2: 0x0a }), // 1 标题
      xfRec({ font: 2, fill: 2, border: 1, flags2: 0x0a }), // 2 表头
      xfRec({ fmt: 164, border: 1 }), // 3 小数
      xfRec({ fmt: 165, border: 1, flags2: 0x0a }), // 4 整数居中
      xfRec({ fmt: 166, border: 1 }), // 5 金额
      xfRec({ fmt: 167, border: 1, flags2: 0x0a }), // 6 日期
      xfRec({ fmt: 168, border: 1, flags2: 0x0a }), // 7 百分比
      xfRec({ font: 3, fill: 3, border: 2 }), // 8 汇总文本
      xfRec({ font: 5, fill: 5, border: 1, flags2: 0x0a }), // 9 达标
      xfRec({ font: 1, fill: 7, border: 1, flags2: 0x0a }), // 10 渐变标题
      xfRec({ font: 2, fill: 6, border: 1, flags2: 0x0a }), // 11 图案
      xfRec({ border: 1 }), // 12 文本边框
      xfRec({ fmt: 166, font: 3, fill: 3, border: 2 }), // 13 汇总金额
      xfRec({ fmt: 168, font: 3, fill: 3, border: 2, flags2: 0x0a }) // 14 汇总百分比
    ],
    dxfs: [
      dxfRec([
        { type: 0x19, data: u16(700) },
        { type: 0x05, data: rgbColor(...BMP.RED) },
        { type: 0x00, data: [1] },
        { type: 0x01, data: rgbColor(...BMP.RED_BG) }
      ]),
      dxfRec([
        { type: 0x19, data: u16(700) },
        { type: 0x05, data: rgbColor(...BMP.GREEN) },
        { type: 0x00, data: [1] },
        { type: 0x01, data: rgbColor(...BMP.GREEN_BG) }
      ]),
      dxfRec([
        { type: 0x19, data: u16(700) },
        { type: 0x05, data: rgbColor(29, 78, 216) },
        { type: 0x00, data: [1] },
        { type: 0x01, data: rgbColor(...BMP.BLUE_LIGHT) }
      ])
    ]
  });
}

/* ───────────────────────── 文本表 ───────────────────────── */

const SST = [
  "2026 年产品线销售概览", // 0
  "产品", // 1
  "单价", // 2
  "数量", // 3
  "销售额", // 4
  "目标", // 5
  "达成率", // 6
  "笔记本", // 7
  "平板", // 8
  "显示器", // 9
  "键盘", // 10
  "耳机", // 11
  "合计", // 12
  "平均值", // 13
  "最大值", // 14
  "公式引擎与函数示例", // 15
  "项目", // 16
  "结果", // 17
  "单价", // 18
  "数量", // 19
  "小计（=$B$3*$B$4）", // 20
  "折扣率", // 21
  "折后价（=$B$5*(1-$B$6)）", // 22
  "含税合计（=ROUND($B$7*1.13,2)）", // 23
  "求和（=SUM($B$3:$B$4)）", // 24
  "平均（=AVERAGE($B$3:$B$4)）", // 25
  "最大（=MAX($B$3:$B$4)）", // 26
  '条件（=IF($B$5>500,"达标","未达标")）', // 27
  "日期（数字格式 yyyy-mm-dd）", // 28
  "完成比例（0.0%）", // 29
  '文本拼接（="销售额："&$B$5）', // 30
  "税率（定义名称 TaxRate）", // 31
  "TaxRate 常量", // 32
  "跨表引用（=销售数据!$D$8）", // 33
  "渐变填充（BrtFill 渐变）", // 34
  "标准图案填充（mediumGray）", // 35
  "带底纹合计行（ROUND 结果）", // 36
  "条件格式：C 列图标集、D 列数据条、E 列表达式规则、F 列 <95% 标红 / ≥100% 标绿；A 列数据验证下拉；A1 与 D8 批注" // 37
];

/* ───────────────────────── 工作表 1：销售数据 ───────────────────────── */

function buildSheet1() {
  const sharedSales = Uint8Array.from([
    ...ptgRefN(0, 0xc000 | 0x3ffe), // 左移 2 列
    ...ptgRefN(0, 0xc000 | 0x3fff), // 左移 1 列
    0x05
  ]);
  const sharedRate = Uint8Array.from([
    ...ptgRefN(0, 0xc000 | 0x3ffe),
    ...ptgRefN(0, 0xc000 | 0x3fff),
    0x06
  ]);

  const sumD = Uint8Array.from([...ptgArea(2, 6, 3, 3), ...ptgFuncVar(1, SUM_FUNC)]);
  const sumE = Uint8Array.from([...ptgArea(2, 6, 4, 4), ...ptgFuncVar(1, SUM_FUNC)]);
  const divTotal = Uint8Array.from([...ptgRef(7, 3, false), ...ptgRef(7, 4, false), 0x06]);
  const avgD = Uint8Array.from([...ptgArea(2, 6, 3, 3), ...ptgFuncVar(1, AVERAGE_FUNC)]);
  const maxD = Uint8Array.from([...ptgArea(2, 6, 3, 3), ...ptgFuncVar(1, MAX_FUNC)]);

  // 条件格式：E 列表达式规则（区域左上 E3，基准格直接求值 E3>60000，其余格按偏移平移）
  const exprE3 = Uint8Array.from([...ptgRef(2, 4, true), ...ptgInt(60000), 0x0d]);

  const products = [
    { name: 7, price: 4999, qty: 12, total: 12 * 4999, target: 60000, rate: (12 * 4999) / 60000 },
    { name: 8, price: 3299, qty: 20, total: 20 * 3299, target: 60000, rate: (20 * 3299) / 60000 },
    { name: 9, price: 1899, qty: 35, total: 35 * 1899, target: 70000, rate: (35 * 1899) / 70000 },
    { name: 10, price: 299, qty: 80, total: 80 * 299, target: 25000, rate: (80 * 299) / 25000 },
    { name: 11, price: 599, qty: 45, total: 45 * 599, target: 30000, rate: (45 * 599) / 30000 }
  ];
  let totalSales = 0;
  let totalTarget = 0;

  const rows = [
    rowHdr(0, { heightPx: 34, custom: true }),
    cellIsst(0, 0, S.TITLE),
    rowHdr(1, { heightPx: 24, custom: true }),
    cellIsst(0, 1, S.HEADER),
    cellIsst(1, 2, S.HEADER),
    cellIsst(2, 3, S.HEADER),
    cellIsst(3, 4, S.HEADER),
    cellIsst(4, 5, S.HEADER),
    cellIsst(5, 6, S.HEADER)
  ];
  for (let i = 0; i < products.length; i++) {
    const p = products[i];
    const r = 2 + i;
    totalSales += p.total;
    totalTarget += p.target;
    rows.push(
      rowHdr(r),
      cellIsst(0, p.name, S.TEXT),
      cellReal(1, p.price, S.DECIMAL),
      cellRk(2, rkInt(p.qty), S.INTEGER),
      fmlaNum(3, p.total, ptgExp(), S.CURRENCY),
      cellReal(4, p.target, S.CURRENCY),
      fmlaNum(5, p.rate, ptgExp(), S.PERCENT)
    );
  }
  rows.push(
    rowHdr(7, { heightPx: 24, custom: true }),
    cellIsst(0, 12, S.SUMMARY),
    cellBlank(1, S.SUMMARY),
    cellBlank(2, S.SUMMARY),
    fmlaNum(3, totalSales, sumD, S.SUMMARY_CURRENCY),
    fmlaNum(4, totalTarget, sumE, S.SUMMARY_CURRENCY),
    fmlaNum(5, totalSales / totalTarget, divTotal, S.SUMMARY_PERCENT),
    rowHdr(8),
    cellIsst(0, 13, S.SUMMARY),
    cellBlank(1, S.SUMMARY),
    cellBlank(2, S.SUMMARY),
    fmlaNum(3, totalSales / products.length, avgD, S.SUMMARY_CURRENCY),
    rowHdr(9),
    cellIsst(0, 14, S.SUMMARY),
    cellBlank(1, S.SUMMARY),
    cellBlank(2, S.SUMMARY),
    fmlaNum(3, Math.max(...products.map(p => p.total)), maxD, S.SUMMARY_CURRENCY),
    rowHdr(11),
    cellSt(0, SST[37]),
    rowHdr(12, { hidden: true }),
    cellSt(0, "隐藏行（BrtRowHdr hidden）")
  );

  const cf = concat([
    cfRangeBegin(2, 6, 2, 2),
    cfRuleBegin({ type: 6, priority: 1 }),
    cfIconSetBegin(0, 0),
    cfvoRec({ type: 2 }),
    cfvoRec({ type: 4, num: 33 }),
    cfvoRec({ type: 4, num: 67 }),
    CF_RULE_END(),
    CF_END(),
    cfRangeBegin(2, 6, 3, 3),
    cfRuleBegin({ type: 4, priority: 2 }),
    cfDataBarBegin(true),
    cfvoRec({ type: 2 }),
    cfvoRec({ type: 3 }),
    cfColor(...BMP.BLUE),
    CF_RULE_END(),
    CF_END(),
    cfRangeBegin(2, 6, 4, 4),
    cfRuleBegin({ type: 2, dxfId: 2, priority: 3, f1: exprE3 }),
    CF_RULE_END(),
    CF_END(),
    cfRangeBegin(2, 6, 5, 5),
    cfRuleBegin({ type: 1, dxfId: 0, priority: 4, param: 5, f1: ptgNum(0.95) }),
    CF_RULE_END(),
    cfRuleBegin({ type: 1, dxfId: 1, priority: 5, param: 6, f1: ptgNum(1) }),
    CF_RULE_END(),
    CF_END()
  ]);

  const dv = dvalRec({
    type: 3,
    allowBlank: true,
    showInputMsg: true,
    r1: 2,
    r2: 6,
    c1: 0,
    c2: 0,
    promptTitle: "产品选择",
    prompt: "从下拉列表选择产品",
    errorTitle: "输入无效",
    error: "请选择列表中的产品",
    f1: ptgStr("笔记本,平板,显示器,键盘,耳机")
  });

  return concat([
    wsFmtInfo({ chars: 10, rowsPx: 20 }),
    colInfo(0, 0, 16),
    colInfo(1, 1, 12),
    colInfo(2, 2, 10),
    colInfo(3, 3, 14),
    colInfo(4, 4, 12),
    colInfo(5, 5, 11),
    colInfo(6, 6, 10, true),
    pane(2, 1),
    mergeCell(0, 0, 0, 5),
    ...rows,
    shrFmla(2, 6, 3, 3, sharedSales),
    shrFmla(2, 6, 5, 5, sharedRate),
    cf,
    dv
  ]);
}

/* ───────────────────────── 工作表 2：公式与统计 ───────────────────────── */

function buildSheet2() {
  const mulB3B4 = Uint8Array.from([...ptgRef(2, 1, false), ...ptgRef(3, 1, false), 0x05]);
  const lessDisc = Uint8Array.from([...ptgInt(1), ...ptgRef(5, 1, false), 0x04]);
  const afterDisc = Uint8Array.from([...ptgRef(4, 1, false), ...lessDisc, 0x05]);
  const roundTax = Uint8Array.from([...ptgRef(6, 1, false), ...ptgNum(1.13), 0x05, ...ptgFuncVar(2, ROUND_FUNC)]);
  const sumB3B4 = Uint8Array.from([...ptgArea(2, 3, 1, 1, false), ...ptgFuncVar(1, SUM_FUNC)]);
  const avgB3B4 = Uint8Array.from([...ptgArea(2, 3, 1, 1, false), ...ptgFuncVar(1, AVERAGE_FUNC)]);
  const maxB3B4 = Uint8Array.from([...ptgArea(2, 3, 1, 1, false), ...ptgFuncVar(1, MAX_FUNC)]);
  const ifReached = Uint8Array.from([
    ...ptgRef(4, 1, false),
    ...ptgInt(500),
    0x0d,
    ...ptgStr("达标"),
    ...ptgStr("未达标"),
    ...ptgFuncVar(3, IF_FUNC)
  ]);
  const concatSales = Uint8Array.from([...ptgStr("销售额："), ...ptgRef(4, 1, false), 0x08]);
  const taxCalc = Uint8Array.from([...ptgRef(4, 1, false), ...ptgName(1), 0x05]);
  const crossRef = Uint8Array.from([...ptgRef3d(0, 7, 3)]);

  const price = 120;
  const qty = 8;
  const subtotal = price * qty;
  const discount = 0.15;
  const after = subtotal * (1 - discount);
  const rounded = Math.round(after * 1.13 * 100) / 100;
  const taxRate = 0.08;

  const item = (r, sstIdx, cell, heightPx) => [
    ...(heightPx ? [rowHdr(r, { heightPx, custom: true })] : [rowHdr(r)]),
    cellIsst(0, sstIdx, S.TEXT),
    cell
  ];

  const rows = [
    rowHdr(0, { heightPx: 32, custom: true }),
    cellIsst(0, 15, S.GRADIENT_TITLE),
    rowHdr(1, { heightPx: 24, custom: true }),
    cellIsst(0, 16, S.HEADER),
    cellIsst(1, 17, S.HEADER),
    ...item(2, 18, cellReal(1, price, S.INTEGER)),
    ...item(3, 19, cellReal(1, qty, S.INTEGER)),
    ...item(4, 20, fmlaNum(1, subtotal, mulB3B4, S.INTEGER)),
    ...item(5, 21, cellReal(1, discount, S.PERCENT)),
    ...item(6, 22, fmlaNum(1, after, afterDisc, S.INTEGER)),
    ...item(7, 23, fmlaNum(1, rounded, roundTax, S.DECIMAL)),
    ...item(8, 24, fmlaNum(1, price + qty, sumB3B4, S.INTEGER)),
    ...item(9, 25, fmlaNum(1, (price + qty) / 2, avgB3B4, S.INTEGER)),
    ...item(10, 26, fmlaNum(1, Math.max(price, qty), maxB3B4, S.INTEGER)),
    ...item(11, 27, fmlaString(1, "达标", ifReached, S.DONE)),
    ...item(12, 28, cellReal(1, 46378, S.DATE)),
    ...item(13, 29, cellReal(1, 0.865, S.PERCENT)),
    ...item(14, 30, fmlaString(1, "销售额：960", concatSales, S.TEXT)),
    ...item(15, 31, fmlaNum(1, subtotal * taxRate, taxCalc, S.DECIMAL)),
    ...item(16, 32, cellReal(1, taxRate, S.PERCENT)),
    rowHdr(18),
    cellIsst(0, 33, S.TEXT),
    fmlaNum(1, 243308, crossRef, S.INTEGER),
    rowHdr(20, { heightPx: 26, custom: true }),
    cellIsst(0, 34, S.GRADIENT_TITLE),
    rowHdr(21),
    cellIsst(0, 35, S.PATTERN),
    rowHdr(22),
    cellIsst(0, 36, S.TEXT),
    cellReal(1, rounded, S.SUMMARY_CURRENCY)
  ];

  return concat([
    wsFmtInfo({ chars: 10, rowsPx: 20 }),
    colInfo(0, 0, 30),
    colInfo(1, 1, 16),
    pane(2, 1),
    mergeCell(0, 0, 0, 1),
    mergeCell(20, 20, 0, 1),
    mergeCell(21, 21, 0, 1),
    ...rows
  ]);
}

/* ───────────────────────── 打包 ───────────────────────── */

function buildXlsb() {
  const workbook = concat([
    rec(0x99, [0, 0, 0, 0]),
    bundleSh("销售数据", "rId1", 1),
    bundleSh("公式与统计", "rId2", 2),
    rec(0x165),
    externSheetRec([{ book: 0, first: 0 }]),
    nameRec("TaxRate", 0, 0xffffffff, ptgNum(0.08))
  ]);

  const workbookRels = simpleRels([
    { id: "rId1", type: REL_WS, target: "worksheets/sheet1.bin" },
    { id: "rId2", type: REL_WS, target: "worksheets/sheet2.bin" }
  ]);
  const sheet1Rels = simpleRels([{ id: "rId1", type: REL_COMMENTS, target: "../comments1.bin" }]);

  const comments = commentsBin(
    [
      { r: 0, c: 0, authorIdx: 0, text: "由 gen-samples.mjs 合成的 xlsb 样本（自研 BIFF12 解析）" },
      { r: 7, c: 3, authorIdx: 0, text: "SUM(D3:D7) 公式求值" }
    ],
    ["OpenLoom"]
  );

  const files = {
    "xl/workbook.bin": workbook,
    "xl/_rels/workbook.bin.rels": strToU8(workbookRels),
    "xl/worksheets/_rels/sheet1.bin.rels": strToU8(sheet1Rels),
    "xl/worksheets/sheet1.bin": buildSheet1(),
    "xl/worksheets/sheet2.bin": buildSheet2(),
    "xl/styles.bin": buildStyles(),
    "xl/sharedStrings.bin": sstBin(SST),
    "xl/comments1.bin": comments
  };
  return zipSync(files);
}

/* ───────────────────────── 导出 ───────────────────────── */

export function generate(outDir) {
  const bin = buildXlsb();
  writeFileSync(join(outDir, "sheet-sample.xlsb"), bin);
  return {
    entries: [
      {
        name: "销售数据（xlsb）",
        file: "sheet-sample.xlsb",
        desc: "自研 BIFF12 二进制解析：2 个工作表（销售数据 / 公式与统计），共享字符串、数字/日期/百分比格式、字体与纯色/渐变/图案填充、边框与对齐、共享公式与 SUM/AVERAGE/MAX/ROUND/IF 求值、定义名称与跨表引用、冻结窗格/合并单元格/隐藏行列、条件格式（图标集/数据条/表达式/cellIs）、数据验证下拉与批注"
      }
    ],
    logs: [["sheet-sample.xlsb", bin.length]]
  };
}
