// ChartSpec → Canvas 2D 绘制：布局、坐标轴/刻度/网格线、柱/条/折线/面积/饼/圆环/散点、标签、图例、数字格式

import { measureText, wrapText, type TextMetricsStyle } from "../layout/text";
import { hexToRgb, rgbToHex, rgbToCss } from "../layout/color";
import type { ChartAxisSpec, ChartKind, ChartSeries, ChartSpec } from "./parse";

/** 默认系列色板（接近 Office 主题 accent1..6 及深浅变体） */
export const DEFAULT_CHART_PALETTE: string[] = [
  "4472C4",
  "ED7D31",
  "A5A5A5",
  "FFC000",
  "5B9BD5",
  "70AD47",
  "264478",
  "9E480E",
  "636363",
  "997300",
  "255E91",
  "43682B",
  "698ED0",
  "F1975A",
  "B7B7B7",
  "FFCD33",
  "7CA8D8",
  "92D050"
];

const CHART_FONT = '"Segoe UI", "Microsoft YaHei", "PingFang SC", Arial, sans-serif';
const AXIS_COLOR = "#BFBFBF";
const GRID_COLOR = "#E3E3E3";
const TEXT_COLOR = "#404040";
const TITLE_COLOR = "#262626";
const PLACEHOLDER_BG = "#F7F7F7";
const PLACEHOLDER_BORDER = "#C9C9C9";
const PLACEHOLDER_TEXT = "#8C8C8C";

// ---------------------------------------------------------------------------
// 数字格式
// ---------------------------------------------------------------------------

function generalNumber(v: number): string {
  if (!Number.isFinite(v)) return "";
  if (v === 0) return "0";
  const abs = Math.abs(v);
  if (abs >= 1e11 || abs < 1e-4) {
    const s = v.toExponential(5).replace(/\.?0+e/, "e");
    return s.replace("e+", "E+").replace("e-", "E-");
  }
  return String(parseFloat(v.toPrecision(10)));
}

function splitFormatSections(fmt: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuote = false;
  for (let i = 0; i < fmt.length; i++) {
    const ch = fmt[i];
    if (ch === '"') inQuote = !inQuote;
    if (ch === "\\" && i + 1 < fmt.length) {
      cur += ch + fmt[i + 1];
      i++;
      continue;
    }
    if (ch === ";" && !inQuote) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function isDateFormat(section: string): boolean {
  const plain = section.replace(/"[^"]*"/g, "").replace(/\\./g, "");
  if (/[0#]/.test(plain)) return false;
  return /[yd]/i.test(plain) || /h+:?|:.*[ms]|[ms]+.*:/i.test(plain) || /AM\/PM|A\/P/i.test(plain);
}

function padNum(n: number, len: number): string {
  return String(Math.abs(n)).padStart(len, "0");
}

function formatDateValue(serial: number, section: string, date1904: boolean, currency: string): string {
  const days = Math.floor(serial);
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const d = new Date(epoch + days * 86400000);
  const y = d.getUTCFullYear();
  const mo = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const frac = serial - days;
  const totalSec = Math.round(frac * 86400) % 86400;
  const hh = Math.floor(totalSec / 3600);
  const mi = Math.floor((totalSec % 3600) / 60);
  const ss = totalSec % 60;

  interface Tok {
    t: string;
    lit?: boolean;
  }
  const src = section.replace(/"[^"]*"/g, "").replace(/\\(.)/g, "$1");
  const tokens: Tok[] = [];
  let i = 0;
  const hasAmPm = /AM\/PM|A\/P/i.test(section);
  while (i < src.length) {
    const rest = src.slice(i);
    if (/^AM\/PM/i.test(rest)) {
      tokens.push({ t: "ampm" });
      i += 5;
      continue;
    }
    if (/^A\/P/i.test(rest)) {
      tokens.push({ t: "ampm" });
      i += 3;
      continue;
    }
    const ch = src[i];
    if (/[ymdhs]/i.test(ch)) {
      let j = i;
      while (j < src.length && src[j].toLowerCase() === ch.toLowerCase()) j++;
      tokens.push({ t: ch.toLowerCase().repeat(j - i) });
      i = j;
      continue;
    }
    tokens.push({ t: ch, lit: true });
    i++;
  }
  const isMinute = (k: number): boolean => {
    for (let p = k - 1; p >= 0; p--) {
      const tt = tokens[p].t;
      if (!tokens[p].lit && /^[hs]+$/.test(tt)) return tt[0] === "h";
      if (!tokens[p].lit && /^[ymd]+$/.test(tt)) return false;
    }
    for (let p = k + 1; p < tokens.length; p++) {
      const tt = tokens[p].t;
      if (!tokens[p].lit && /^[hs]+$/.test(tt)) return tt[0] === "s";
      if (!tokens[p].lit && /^[ymd]+$/.test(tt)) return false;
    }
    return false;
  };
  const months = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December"
  ];
  let out = "";
  for (let k = 0; k < tokens.length; k++) {
    const tk = tokens[k];
    if (tk.lit) {
      out += tk.t;
      continue;
    }
    const t = tk.t;
    if (t === "ampm") out += hh < 12 ? "AM" : "PM";
    else if (/^y+$/.test(t)) out += t.length <= 2 ? padNum(y % 100, 2) : padNum(y, 4);
    else if (/^d+$/.test(t)) out += padNum(day, t.length >= 2 ? 2 : 1);
    else if (/^h+$/.test(t)) {
      const hv = hasAmPm ? (hh % 12 === 0 ? 12 : hh % 12) : hh;
      out += padNum(hv, t.length >= 2 ? 2 : 1);
    } else if (/^s+$/.test(t)) out += padNum(ss, t.length >= 2 ? 2 : 1);
    else if (/^m+$/.test(t)) {
      if (isMinute(k)) out += padNum(mi, t.length >= 2 ? 2 : 1);
      else if (t.length >= 4) out += months[mo - 1];
      else if (t.length === 3) out += months[mo - 1].slice(0, 3);
      else out += padNum(mo, t.length >= 2 ? 2 : 1);
    } else out += t;
  }
  return currency + out;
}

/**
 * 图表数字格式化（简化版 Excel 格式串）：
 * 通用格式、小数位 0/#、千分位逗号、百分比 %、科学计数 E+、货币前缀/引号字面量、基础日期时间
 */
export function formatChartNumber(value: number, fmt?: string, date1904 = false): string {
  if (!Number.isFinite(value)) return "";
  const raw = (fmt ?? "").trim();
  if (!raw || /^general$/i.test(raw)) return generalNumber(value);
  const sectionRaw = splitFormatSections(raw)[0] ?? raw;
  let currency = "";
  let section = sectionRaw.replace(/\[([^\]]*)\]/g, (_m, inner: string) => {
    if (inner.startsWith("$")) currency = inner.slice(1).split("-")[0];
    return "";
  });
  if (isDateFormat(section)) return formatDateValue(value, section, date1904, currency);

  section = section.replace(/\\./g, "").replace(/_.?/g, "").replace(/\*./g, "");
  const isPercent = section.includes("%");
  const v = isPercent ? value * 100 : value;

  // 引号字面量替换为等长空白：保证数字段下标与原始 section 对齐
  const plain = section.replace(/"[^"]*"/g, m => " ".repeat(m.length));
  const m = /[#0][#0,]*(\.[#0]+)?(E[+-][#0]+)?/i.exec(plain);
  if (!m) return generalNumber(value);
  const numPart = m[0];
  const idx = m.index;
  const unquote = (s: string): string => s.replace(/"([^"]*)"/g, "$1");
  const prefix = currency + unquote(section.slice(0, idx)).replace(/%/g, "");
  const suffix = unquote(section.slice(idx + numPart.length));

  const expMatch = /E([+-])([#0]+)/i.exec(numPart);
  if (expMatch) {
    const expSign = expMatch[1];
    const expDigits = Math.max(2, expMatch[2].replace(/#/g, "0").length);
    const dotIdx = numPart.indexOf(".");
    const fracPart0 = dotIdx >= 0 ? numPart.slice(dotIdx + 1, numPart.search(/E/i)) : "";
    const fracZeros = (fracPart0.match(/0/g) ?? []).length;
    const [mant, exp] = Math.abs(v).toExponential(fracZeros).split("e");
    const expNum = parseInt(exp, 10);
    const sign = expNum >= 0 ? "+" : "-";
    const expStr = padNum(expNum, expDigits);
    const neg = v < 0;
    return `${neg ? "-" : ""}${prefix}${mant}E${expSign === "+" ? sign : expNum < 0 ? "-" : ""}${expStr}${suffix}`;
  }

  const dotIdx = numPart.indexOf(".");
  const intPart = dotIdx >= 0 ? numPart.slice(0, dotIdx) : numPart;
  const fracPart = dotIdx >= 0 ? numPart.slice(dotIdx + 1) : "";
  const minFrac = (fracPart.match(/0/g) ?? []).length;
  const maxFrac = (fracPart.match(/[0#]/g) ?? []).length;
  const useGroup = intPart.includes(",");

  let fixed = Math.abs(v).toFixed(maxFrac);
  if (maxFrac > 0) {
    const parts = fixed.split(".");
    let fp = parts[1] ?? "";
    const ip = parts[0];
    while (fp.length > minFrac && fp.endsWith("0")) fp = fp.slice(0, -1);
    fixed = fp.length > 0 ? `${ip}.${fp}` : ip;
  }
  if (useGroup) {
    const parts = fixed.split(".");
    const ip = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    fixed = parts.length > 1 ? `${ip}.${parts[1]}` : ip;
  }
  const numeric = parseFloat(fixed.replace(/,/g, ""));
  const neg = v < 0 && numeric !== 0;
  return `${neg ? "-" : ""}${prefix}${fixed}${suffix}`;
}

// ---------------------------------------------------------------------------
// 通用小工具
// ---------------------------------------------------------------------------

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

function css(color: string | undefined, alpha = 1): string {
  const rgb = hexToRgb(color) ?? { r: 68, g: 114, b: 196 };
  return rgbToCss(rgb, alpha);
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function fontOf(size: number, bold = false): string {
  return `${bold ? "bold " : ""}${Math.max(1, Math.round(size * 10) / 10)}px ${CHART_FONT}`;
}

function textStyle(size: number, bold = false): TextMetricsStyle {
  return { fontFamily: CHART_FONT, fontSizePx: Math.max(1, Math.round(size * 10) / 10), bold };
}

interface TextStyleOpts {
  align?: CanvasTextAlign;
  baseline?: CanvasTextBaseline;
  color?: string;
  bold?: boolean;
}

function drawText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, size: number, opts: TextStyleOpts = {}): void {
  if (!text) return;
  ctx.font = fontOf(size, opts.bold);
  ctx.fillStyle = opts.color ?? TEXT_COLOR;
  ctx.textAlign = opts.align ?? "left";
  ctx.textBaseline = opts.baseline ?? "middle";
  ctx.fillText(text, x, y);
}

function truncateToWidth(text: string, maxWidth: number, style: TextMetricsStyle): string {
  if (maxWidth <= 0) return "";
  if (measureText(text, style) <= maxWidth + 0.01) return text;
  const chars = Array.from(text);
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const cand = chars.slice(0, mid).join("") + "…";
    if (measureText(cand, style) <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return chars.slice(0, Math.max(0, lo)).join("") + "…";
}

function fillCircle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string): void {
  ctx.fillStyle = color;
  if (typeof ctx.arc === "function") {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
}

// ---------------------------------------------------------------------------
// 取值范围与刻度
// ---------------------------------------------------------------------------

interface ValueRange {
  min: number;
  max: number;
  step: number;
  ticks: number[];
}

function niceStep(rough: number): number {
  if (!(rough > 0) || !Number.isFinite(rough)) return 1;
  const exp = Math.floor(Math.log10(rough));
  const base = Math.pow(10, exp);
  const f = rough / base;
  let nf: number;
  if (f <= 1) nf = 1;
  else if (f <= 2) nf = 2;
  else if (f <= 2.5) nf = 2.5;
  else if (f <= 5) nf = 5;
  else nf = 10;
  return nf * base;
}

function buildTicks(min: number, max: number, step: number): number[] {
  const ticks: number[] = [];
  if (!(step > 0) || !Number.isFinite(min) || !Number.isFinite(max) || max < min) return ticks;
  const count = Math.floor((max - min) / step + 1e-9);
  if (count < 0 || count > 200) return ticks;
  const decimals = clamp(-Math.floor(Math.log10(step)) + 1, 0, 10);
  for (let k = 0; k <= count; k++) ticks.push(parseFloat((min + k * step).toFixed(decimals)));
  return ticks;
}

function computeRange(
  dataMin: number,
  dataMax: number,
  axis: ChartAxisSpec | undefined,
  opts: { includeZero: boolean; padRatio?: number }
): ValueRange {
  let min = Number.isFinite(dataMin) ? dataMin : 0;
  let max = Number.isFinite(dataMax) ? dataMax : 1;
  const padRatio = opts.padRatio ?? 0;
  if (padRatio > 0) {
    const span0 = max - min || Math.abs(max) || 1;
    min -= span0 * padRatio;
    max += span0 * padRatio;
  }
  if (opts.includeZero) {
    if (min > 0) min = 0;
    if (max < 0) max = 0;
  }
  if (max === min) max = min + 1;
  const explicitMin = axis?.min;
  const explicitMax = axis?.max;
  let lo = explicitMin !== undefined ? explicitMin : min;
  let hi = explicitMax !== undefined ? explicitMax : max;
  if (hi === lo) hi = lo + 1;
  let step = axis?.majorUnit;
  if (!(step && step > 0)) step = niceStep((hi - lo) / 5);
  if (explicitMin === undefined) lo = Math.floor(lo / step + 1e-9) * step;
  if (explicitMax === undefined) hi = Math.ceil(hi / step - 1e-9) * step;
  if (hi === lo) hi = lo + step;
  const ticks = buildTicks(lo, hi, step);
  if (ticks.length === 0) ticks.push(lo, hi);
  return { min: lo, max: hi, step, ticks };
}

function collectValueExtent(spec: ChartSpec): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  const touch = (v: number): void => {
    if (v < min) min = v;
    if (v > max) max = v;
  };
  const stacked = spec.grouping === "stacked" || spec.grouping === "percentStacked";
  if (stacked) {
    let catCount = 0;
    for (const s of spec.series) if (s.values.length > catCount) catCount = s.values.length;
    for (let ci = 0; ci < catCount; ci++) {
      let pos = 0;
      let neg = 0;
      for (const s of spec.series) {
        const v = s.values[ci];
        if (v == null || !Number.isFinite(v)) continue;
        if (v >= 0) pos += v;
        else neg += v;
      }
      touch(pos);
      touch(neg);
    }
  } else {
    for (const s of spec.series) {
      for (const v of s.values) if (v != null && Number.isFinite(v)) touch(v);
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: 0, max: 1 };
  return { min, max };
}

// ---------------------------------------------------------------------------
// 图例与标题
// ---------------------------------------------------------------------------

interface LegendEntry {
  label: string;
  color: string;
}

interface LegendLayout {
  mode: "row" | "column";
  lines: { items: (LegendEntry & { x: number; textW: number })[]; width: number }[];
  width: number;
  height: number;
}

function baseSeriesColor(series: ChartSeries, index: number, palette: string[]): string {
  return series.color ?? palette[index % palette.length] ?? DEFAULT_CHART_PALETTE[0];
}

function pieColors(spec: ChartSpec, series: ChartSeries, palette: string[]): string[] {
  const n = Math.max(series.values.length, series.cats?.length ?? 0, spec.cats?.length ?? 0);
  const out: string[] = [];
  const hasPoints = series.pointColors && Object.keys(series.pointColors).length > 0;
  for (let i = 0; i < n; i++) {
    out.push(
      series.pointColors?.[i] ?? (series.color && !hasPoints ? series.color : palette[i % palette.length] ?? DEFAULT_CHART_PALETTE[0])
    );
  }
  return out;
}

function legendEntries(spec: ChartSpec, palette: string[]): LegendEntry[] {
  if (spec.kind === "pie" || spec.kind === "doughnut") {
    const s = spec.series[0];
    if (!s) return [];
    const cats = s.cats ?? spec.cats ?? [];
    const colors = pieColors(spec, s, palette);
    const n = Math.min(colors.length, 24);
    const out: LegendEntry[] = [];
    for (let i = 0; i < n; i++) {
      const label = cats[i];
      out.push({ label: label == null ? `项目 ${i + 1}` : String(label), color: colors[i] });
    }
    return out;
  }
  return spec.series.map((s, i) => ({ label: s.name || `系列 ${i + 1}`, color: baseSeriesColor(s, i, palette) }));
}

function measureLegend(entries: LegendEntry[], pos: string, maxWidth: number, size: number): LegendLayout {
  const style = textStyle(size);
  const swatch = size + 2;
  const gap = size * 0.5;
  const itemGap = size * 1.1;
  const rowH = size + 6;
  if (pos === "l" || pos === "r") {
    const lines: LegendLayout["lines"] = entries.map(e => {
      const textW = measureText(e.label, style);
      return { items: [{ ...e, x: swatch + gap, textW }], width: swatch + gap + textW };
    });
    let width = 0;
    for (const l of lines) if (l.width > width) width = l.width;
    width = Math.min(width, Math.max(swatch + gap + 8, maxWidth * 0.35));
    return { mode: "column", lines, width, height: lines.length * rowH };
  }
  const lines: LegendLayout["lines"] = [];
  let cur: LegendLayout["lines"][number] = { items: [], width: 0 };
  for (const e of entries) {
    const textW = measureText(e.label, style);
    const itemW = swatch + gap + textW;
    if (cur.items.length > 0 && cur.width + itemGap + itemW > maxWidth) {
      lines.push(cur);
      cur = { items: [], width: 0 };
    }
    const x = cur.width === 0 ? 0 : cur.width + itemGap;
    cur.items.push({ ...e, x, textW });
    cur.width = x + itemW;
  }
  if (cur.items.length > 0) lines.push(cur);
  let width = 0;
  for (const l of lines) if (l.width > width) width = l.width;
  return { mode: "row", lines, width, height: lines.length * rowH };
}

function drawLegend(ctx: CanvasRenderingContext2D, layout: LegendLayout, ox: number, oy: number, size: number): void {
  const style = textStyle(size);
  const swatch = size + 2;
  const gap = size * 0.5;
  const rowH = size + 6;
  let y = oy;
  for (const line of layout.lines) {
    for (const it of line.items) {
      const x = ox + it.x;
      ctx.fillStyle = css(it.color);
      ctx.fillRect(x, y + (rowH - swatch) / 2, swatch, swatch);
      const maxW = layout.mode === "column" ? Math.max(4, layout.width - swatch - gap) : undefined;
      const label = maxW !== undefined ? truncateToWidth(it.label, maxW, style) : it.label;
      drawText(ctx, label, x + swatch + gap, y + rowH / 2, size, { align: "left", baseline: "middle" });
    }
    y += rowH;
  }
}

function drawChartTitle(
  ctx: CanvasRenderingContext2D,
  spec: ChartSpec,
  width: number,
  top: number,
  pad: number,
  base: number
): number {
  if (!spec.title) return top;
  const size = Math.max(11, Math.min(16, base * 0.075));
  const style = textStyle(size, true);
  const lines = wrapText(spec.title, Math.max(20, width - pad * 2), style).slice(0, 3);
  const lineH = size * 1.3;
  for (let i = 0; i < lines.length; i++) {
    drawText(ctx, lines[i].text, width / 2, top + lineH / 2 + i * lineH, size, {
      align: "center",
      baseline: "middle",
      bold: true,
      color: TITLE_COLOR
    });
  }
  return top + lines.length * lineH + 2;
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

/**
 * 在给定矩形（width × height，CSS 像素）内绘制图表。
 * ctx 应已按设备像素比缩放（createScaledCanvas 产出即可）。
 */
export function paintChart(
  ctx: CanvasRenderingContext2D,
  spec: ChartSpec | undefined | null,
  width: number,
  height: number
): void {
  if (!ctx || !spec || !(width > 8) || !(height > 8)) return;
  if (spec.background) {
    ctx.save();
    ctx.fillStyle = spec.background;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }
  const palette = spec.palette && spec.palette.length > 0 ? spec.palette : DEFAULT_CHART_PALETTE;
  const hasValues = spec.series.some(
    s => s.values.some(v => v != null && Number.isFinite(v)) || (s.x?.some(v => v != null && Number.isFinite(v)) ?? false)
  );
  if (spec.kind === "unknown" || spec.series.length === 0 || !hasValues) {
    paintPlaceholder(ctx, spec, width, height);
    return;
  }
  ctx.save();
  try {
    if (spec.is3d && (spec.kind === "bar" || spec.kind === "line" || spec.kind === "area" || spec.kind === "pie")) {
      // 3D 图表走独立投影绘制路径，不改变 2D 行为
      if (spec.kind === "pie") paintPie3D(ctx, spec, width, height, palette);
      else if (spec.kind === "bar") paintBar3D(ctx, spec, width, height, palette);
      else paintLineArea3D(ctx, spec, width, height, palette);
    } else if (spec.kind === "pie" || spec.kind === "doughnut") {
      paintPie(ctx, spec, width, height, palette);
    } else if (spec.kind === "scatter") {
      paintScatter(ctx, spec, width, height, palette);
    } else {
      paintCartesian(ctx, spec, width, height, palette);
    }
  } finally {
    ctx.restore();
  }
}

function paintPlaceholder(ctx: CanvasRenderingContext2D, spec: ChartSpec, width: number, height: number): void {
  ctx.fillStyle = PLACEHOLDER_BG;
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = PLACEHOLDER_BORDER;
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, Math.max(0, width - 1), Math.max(0, height - 1));
  const label = spec.kind === "unknown" ? "不支持的图表类型" : "图表暂无数据";
  const size = Math.max(10, Math.min(14, Math.min(width, height) * 0.08));
  ctx.fillStyle = PLACEHOLDER_TEXT;
  ctx.font = fontOf(size);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, width / 2, height / 2);
}

// ---------------------------------------------------------------------------
// 笛卡尔图：柱/条/折线/面积
// ---------------------------------------------------------------------------

function paintCartesian(
  ctx: CanvasRenderingContext2D,
  spec: ChartSpec,
  width: number,
  height: number,
  palette: string[]
): void {
  const kind: ChartKind = spec.kind;
  const horizontal = kind === "bar" && spec.barDir === "bar";
  const percent = spec.grouping === "percentStacked";
  const stacked = percent || spec.grouping === "stacked";
  const base = Math.min(width, height);
  const textSize = Math.max(9, Math.min(11, base * 0.05));
  const legendSize = Math.max(9, Math.min(11, base * 0.048));
  const pad = Math.max(4, Math.min(10, base * 0.03));

  let top = pad;
  let bottom = height - pad;
  let left = pad;
  let right = width - pad;

  top = drawChartTitle(ctx, spec, width, top, pad, base);

  // 图例预留
  const entries = spec.legend?.visible !== false ? legendEntries(spec, palette) : [];
  const legendPos = spec.legend?.position ?? "b";
  const legend = entries.length > 0 ? measureLegend(entries, legendPos, width - pad * 2, legendSize) : undefined;
  let legendBox: { x: number; y: number; layout: LegendLayout } | undefined;
  if (legend) {
    if (legendPos === "t") {
      legendBox = { x: (width - legend.width) / 2, y: top, layout: legend };
      top += legend.height + 2;
    } else if (legendPos === "b") {
      legendBox = { x: (width - legend.width) / 2, y: bottom - legend.height, layout: legend };
      bottom -= legend.height + 2;
    } else if (legendPos === "l") {
      legendBox = { x: pad, y: top, layout: legend };
      left += legend.width + 6;
    } else {
      legendBox = { x: right - legend.width, y: top, layout: legend };
      right -= legend.width + 6;
    }
  }

  const area: Box = { x: left, y: top, w: Math.max(10, right - left), h: Math.max(10, bottom - top) };

  // 类别与数据规模
  const catsRaw = spec.cats ?? spec.series.find(s => s.cats && s.cats.length > 0)?.cats ?? [];
  let catCount = catsRaw.length;
  for (const s of spec.series) if (s.values.length > catCount) catCount = s.values.length;
  if (catCount === 0) {
    paintPlaceholder(ctx, spec, width, height);
    return;
  }
  const catLabels: string[] = [];
  for (let i = 0; i < catCount; i++) {
    const c = catsRaw[i];
    catLabels.push(c == null || c === "" ? String(i + 1) : String(c));
  }

  const ext = percent ? { min: 0, max: 1 } : collectValueExtent(spec);
  const yRange = computeRange(ext.min, ext.max, spec.yAxis, { includeZero: true });
  const valFmt = percent ? "0%" : spec.yAxis?.numFmt;
  const axisStyle = textStyle(textSize);
  const nSeries = spec.series.length;
  const showYLabels = spec.yAxis?.visible !== false;
  const showXLabels = spec.xAxis?.visible !== false;
  const showGrid = spec.yAxis ? spec.yAxis.gridlines !== false : true;
  const yTitle = spec.yAxis?.title;
  const xTitle = spec.xAxis?.title;

  let rect: Box;

  if (!horizontal) {
    const tickTexts = yRange.ticks.map(t => formatChartNumber(t, valFmt));
    let yLabelW = 0;
    if (showYLabels) for (const t of tickTexts) yLabelW = Math.max(yLabelW, measureText(t, axisStyle));
    const yPad = showYLabels ? yLabelW + 8 : 4;
    const xLabelH = (showXLabels ? textSize + 6 : 2) + (xTitle ? textSize + 3 : 0);
    const plotLeft = area.x + yPad;
    const plotRight = area.x + area.w - 4;
    const plotTop = area.y + (yTitle ? textSize + 4 : 0);
    const plotBottom = area.y + area.h - xLabelH;
    rect = {
      x: plotLeft,
      y: plotTop,
      w: Math.max(10, plotRight - plotLeft),
      h: Math.max(10, plotBottom - plotTop)
    };

    const span = yRange.max - yRange.min || 1;
    const toY = (v: number): number => rect.y + rect.h - ((v - yRange.min) / span) * rect.h;
    const zeroY = clamp(toY(0), rect.y, rect.y + rect.h);
    const band = rect.w / catCount;
    const catCenter = (i: number): number => rect.x + (i + 0.5) * band;

    // 网格线 + y 轴刻度标签
    for (let ti = 0; ti < yRange.ticks.length; ti++) {
      const tick = yRange.ticks[ti];
      const y = toY(tick);
      if (y < rect.y - 0.5 || y > rect.y + rect.h + 0.5) continue;
      if (showGrid) {
        ctx.strokeStyle = GRID_COLOR;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(rect.x, y);
        ctx.lineTo(rect.x + rect.w, y);
        ctx.stroke();
      }
      if (showYLabels) {
        drawText(ctx, tickTexts[ti] ?? formatChartNumber(tick, valFmt), rect.x - 5, y, textSize, {
          align: "right",
          baseline: "middle"
        });
      }
    }
    // 轴线
    ctx.strokeStyle = AXIS_COLOR;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(rect.x, rect.y);
    ctx.lineTo(rect.x, rect.y + rect.h);
    ctx.lineTo(rect.x + rect.w, rect.y + rect.h);
    ctx.stroke();

    // x 轴类别标签
    if (showXLabels) {
      let maxLabelW = 0;
      for (const l of catLabels) maxLabelW = Math.max(maxLabelW, measureText(l, axisStyle));
      let step = 1;
      if (band > 0 && maxLabelW > band * 1.02) step = Math.max(1, Math.ceil(maxLabelW / band));
      for (let i = 0; i < catCount; i += step) {
        const maxW = Math.max(12, band * step - 2);
        drawText(ctx, truncateToWidth(catLabels[i], maxW, axisStyle), catCenter(i), rect.y + rect.h + 5, textSize, {
          align: "center",
          baseline: "top"
        });
      }
      if (xTitle) {
        drawText(ctx, xTitle, rect.x + rect.w / 2, rect.y + rect.h + textSize + 8, textSize, {
          align: "center",
          baseline: "top"
        });
      }
    }
    if (yTitle) drawText(ctx, yTitle, area.x, area.y + textSize / 2, textSize, { align: "left", baseline: "middle" });

    // ---- 系列绘制
    if (kind === "bar") {
      const clusterW = band * 0.72;
      const labelOn = spec.dataLabels === true;
      if (stacked) {
        const totals = percent ? computeStackTotals(spec, catCount) : null;
        for (let ci = 0; ci < catCount; ci++) {
          let posBase = 0;
          let negBase = 0;
          for (let si = 0; si < nSeries; si++) {
            const s = spec.series[si];
            const raw = s.values[ci];
            if (raw == null || !Number.isFinite(raw)) continue;
            const v = totals ? normalizePercent(raw, totals, ci) : raw;
            const start = v >= 0 ? posBase : negBase;
            const end = start + v;
            if (v >= 0) posBase = end;
            else negBase = end;
            const color = s.pointColors?.[ci] ?? baseSeriesColor(s, si, palette);
            const y1 = clamp(toY(start), rect.y, rect.y + rect.h);
            const y2 = clamp(toY(end), rect.y, rect.y + rect.h);
            ctx.fillStyle = css(color);
            ctx.fillRect(catCenter(ci) - clusterW / 2, Math.min(y1, y2), clusterW, Math.max(Math.abs(y2 - y1), 0.5));
            if (labelOn || s.dataLabels) {
              const lbl = formatChartNumber(raw, s.numFmt ?? valFmt);
              const ly = end >= 0 ? Math.min(y1, y2) - 2 : Math.max(y1, y2) + 2;
              drawText(ctx, lbl, catCenter(ci), ly, Math.max(8, textSize - 1), {
                align: "center",
                baseline: end >= 0 ? "bottom" : "top"
              });
            }
          }
        }
      } else {
        const barW = clusterW / Math.max(1, nSeries);
        for (let si = 0; si < nSeries; si++) {
          const s = spec.series[si];
          const baseColor = baseSeriesColor(s, si, palette);
          for (let ci = 0; ci < catCount; ci++) {
            const v = s.values[ci];
            if (v == null || !Number.isFinite(v)) continue;
            const cx = catCenter(ci) - clusterW / 2 + (si + 0.5) * barW;
            const yV = clamp(toY(v), rect.y, rect.y + rect.h);
            const topY = Math.min(yV, zeroY);
            const h = Math.max(Math.abs(zeroY - yV), 0.5);
            ctx.fillStyle = css(s.pointColors?.[ci] ?? baseColor);
            ctx.fillRect(cx - barW / 2, topY, Math.max(barW - 0.6, 1), h);
            if (labelOn || s.dataLabels) {
              const lbl = formatChartNumber(v, s.numFmt ?? valFmt);
              drawText(ctx, lbl, cx, v >= 0 ? topY - 2 : topY + h + 2, Math.max(8, textSize - 1), {
                align: "center",
                baseline: v >= 0 ? "bottom" : "top"
              });
            }
          }
        }
      }
    } else if (kind === "line" || kind === "area") {
      const labelOn = spec.dataLabels === true;
      const zeroYc = clamp(zeroY, rect.y, rect.y + rect.h);
      const areaStack = kind === "area" && stacked;
      if (areaStack) {
        const acc = new Array<number>(catCount).fill(0);
        for (let si = 0; si < nSeries; si++) {
          const s = spec.series[si];
          const color = baseSeriesColor(s, si, palette);
          const lower = acc.slice();
          const upper = acc.slice();
          for (let ci = 0; ci < catCount; ci++) {
            const v = s.values[ci];
            const num = v == null || !Number.isFinite(v) ? 0 : v;
            upper[ci] = lower[ci] + num;
          }
          ctx.beginPath();
          for (let ci = 0; ci < catCount; ci++) {
            const x = catCenter(ci);
            const y = clamp(toY(lower[ci]), rect.y, rect.y + rect.h);
            if (ci === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          for (let ci = catCount - 1; ci >= 0; ci--) {
            ctx.lineTo(catCenter(ci), clamp(toY(upper[ci]), rect.y, rect.y + rect.h));
          }
          ctx.closePath();
          ctx.fillStyle = css(color, 0.72);
          ctx.fill();
          ctx.strokeStyle = css(color);
          ctx.lineWidth = 1.5;
          ctx.stroke();
          if (labelOn || s.dataLabels) {
            for (let ci = 0; ci < catCount; ci++) {
              const raw = s.values[ci];
              if (raw == null || !Number.isFinite(raw)) continue;
              const ly = clamp(toY(upper[ci]), rect.y, rect.y + rect.h) - 3;
              drawText(ctx, formatChartNumber(raw, s.numFmt ?? valFmt), catCenter(ci), ly, Math.max(8, textSize - 1), {
                align: "center",
                baseline: "bottom"
              });
            }
          }
          for (let ci = 0; ci < catCount; ci++) acc[ci] = upper[ci];
        }
      } else {
        const acc = new Array<number>(catCount).fill(0);
        for (let si = 0; si < nSeries; si++) {
          const s = spec.series[si];
          const color = baseSeriesColor(s, si, palette);
          interface Pt {
            x: number;
            y: number;
            raw: number;
          }
          const pts: (Pt | null)[] = [];
          const limit = Math.min(catCount, 600);
          for (let ci = 0; ci < limit; ci++) {
            const raw = s.values[ci];
            if (raw == null || !Number.isFinite(raw)) {
              pts.push(null);
              continue;
            }
            let v = raw;
            if (stacked && kind === "line") {
              acc[ci] += raw;
              v = acc[ci];
            }
            pts.push({ x: catCenter(ci), y: clamp(toY(v), rect.y, rect.y + rect.h), raw });
          }
          // 拆成连续段
          const segs: Pt[][] = [];
          let cur: Pt[] = [];
          for (const p of pts) {
            if (p) cur.push(p);
            else if (cur.length > 0) {
              segs.push(cur);
              cur = [];
            }
          }
          if (cur.length > 0) segs.push(cur);

          if (kind === "area") {
            for (const seg of segs) {
              ctx.beginPath();
              ctx.moveTo(seg[0].x, zeroYc);
              for (const p of seg) ctx.lineTo(p.x, p.y);
              ctx.lineTo(seg[seg.length - 1].x, zeroYc);
              ctx.closePath();
              ctx.fillStyle = css(color, 0.72);
              ctx.fill();
              if (seg.length >= 2) {
                ctx.beginPath();
                ctx.moveTo(seg[0].x, seg[0].y);
                for (let k = 1; k < seg.length; k++) ctx.lineTo(seg[k].x, seg[k].y);
                ctx.strokeStyle = css(color);
                ctx.lineWidth = 1.5;
                ctx.stroke();
              }
            }
          } else {
            for (const seg of segs) {
              if (seg.length >= 2) {
                ctx.beginPath();
                ctx.moveTo(seg[0].x, seg[0].y);
                for (let k = 1; k < seg.length; k++) ctx.lineTo(seg[k].x, seg[k].y);
                ctx.strokeStyle = css(color);
                ctx.lineWidth = 2;
                ctx.stroke();
              }
              if (seg.length <= 300) {
                for (const p of seg) fillCircle(ctx, p.x, p.y, 2.5, css(color));
              }
            }
          }
          // 数据标签
          if (labelOn || s.dataLabels) {
            for (const seg of segs) {
              for (const p of seg) {
                drawText(ctx, formatChartNumber(p.raw, s.numFmt ?? valFmt), p.x, p.y - 5, Math.max(8, textSize - 1), {
                  align: "center",
                  baseline: "bottom"
                });
              }
            }
          }
        }
      }
    }
  } else {
    // 横向条形图：类别在左（Y），数值在底（X）
    const tickTexts = yRange.ticks.map(t => formatChartNumber(t, valFmt));
    let maxCatW = 0;
    for (const l of catLabels) maxCatW = Math.max(maxCatW, measureText(l, axisStyle));
    const catW = showYLabels ? Math.min(Math.max(24, maxCatW + 8), Math.max(24, area.w * 0.32)) : 4;
    const xLabelH = (showXLabels ? textSize + 6 : 2) + (xTitle ? textSize + 3 : 0);
    const plotLeft = area.x + catW;
    const plotRight = area.x + area.w - 6;
    const plotTop = area.y + (yTitle ? textSize + 4 : 0);
    const plotBottom = area.y + area.h - xLabelH;
    rect = {
      x: plotLeft,
      y: plotTop,
      w: Math.max(10, plotRight - plotLeft),
      h: Math.max(10, plotBottom - plotTop)
    };

    const span = yRange.max - yRange.min || 1;
    const toXv = (v: number): number => rect.x + ((v - yRange.min) / span) * rect.w;
    const zeroX = clamp(toXv(0), rect.x, rect.x + rect.w);
    const band = rect.h / catCount;
    const catCenterY = (i: number): number => rect.y + (i + 0.5) * band;

    // 垂直网格线 + 底部数值刻度标签
    for (let ti = 0; ti < yRange.ticks.length; ti++) {
      const tick = yRange.ticks[ti];
      const x = toXv(tick);
      if (x < rect.x - 0.5 || x > rect.x + rect.w + 0.5) continue;
      if (showGrid) {
        ctx.strokeStyle = GRID_COLOR;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, rect.y);
        ctx.lineTo(x, rect.y + rect.h);
        ctx.stroke();
      }
      if (showXLabels) {
        drawText(ctx, tickTexts[ti] ?? formatChartNumber(tick, valFmt), x, rect.y + rect.h + 5, textSize, {
          align: "center",
          baseline: "top"
        });
      }
    }
    // 轴线
    ctx.strokeStyle = AXIS_COLOR;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(rect.x, rect.y);
    ctx.lineTo(rect.x, rect.y + rect.h);
    ctx.lineTo(rect.x + rect.w, rect.y + rect.h);
    ctx.stroke();

    if (showYLabels) {
      const maxW = Math.max(8, catW - 8);
      for (let i = 0; i < catCount; i++) {
        drawText(ctx, truncateToWidth(catLabels[i], maxW, axisStyle), rect.x - 5, catCenterY(i), textSize, {
          align: "right",
          baseline: "middle"
        });
      }
    }
    if (xTitle) {
      drawText(ctx, xTitle, rect.x + rect.w / 2, rect.y + rect.h + textSize + 8, textSize, {
        align: "center",
        baseline: "top"
      });
    }
    if (yTitle) drawText(ctx, yTitle, area.x, area.y + textSize / 2, textSize, { align: "left", baseline: "middle" });

    const clusterW = band * 0.72;
    const labelOn = spec.dataLabels === true;
    if (stacked) {
      const totals = percent ? computeStackTotals(spec, catCount) : null;
      for (let ci = 0; ci < catCount; ci++) {
        let posBase = 0;
        let negBase = 0;
        const cy = catCenterY(ci);
        for (let si = 0; si < nSeries; si++) {
          const s = spec.series[si];
          const raw = s.values[ci];
          if (raw == null || !Number.isFinite(raw)) continue;
          const v = totals ? normalizePercent(raw, totals, ci) : raw;
          const start = v >= 0 ? posBase : negBase;
          const end = start + v;
          if (v >= 0) posBase = end;
          else negBase = end;
          const color = s.pointColors?.[ci] ?? baseSeriesColor(s, si, palette);
          const x1 = clamp(toXv(start), rect.x, rect.x + rect.w);
          const x2 = clamp(toXv(end), rect.x, rect.x + rect.w);
          ctx.fillStyle = css(color);
          ctx.fillRect(Math.min(x1, x2), cy - clusterW / 2, Math.max(Math.abs(x2 - x1), 0.5), clusterW);
          if (labelOn || s.dataLabels) {
            drawText(ctx, formatChartNumber(raw, s.numFmt ?? valFmt), end >= 0 ? Math.max(x1, x2) + 3 : Math.min(x1, x2) - 3, cy, Math.max(8, textSize - 1), {
              align: end >= 0 ? "left" : "right",
              baseline: "middle"
            });
          }
        }
      }
    } else {
      const barH = clusterW / Math.max(1, nSeries);
      for (let si = 0; si < nSeries; si++) {
        const s = spec.series[si];
        const baseColor = baseSeriesColor(s, si, palette);
        for (let ci = 0; ci < catCount; ci++) {
          const v = s.values[ci];
          if (v == null || !Number.isFinite(v)) continue;
          const cy = catCenterY(ci) - clusterW / 2 + (si + 0.5) * barH;
          const xV = clamp(toXv(v), rect.x, rect.x + rect.w);
          const leftX = Math.min(xV, zeroX);
          const w = Math.max(Math.abs(zeroX - xV), 0.5);
          ctx.fillStyle = css(s.pointColors?.[ci] ?? baseColor);
          ctx.fillRect(leftX, cy - barH / 2, w, Math.max(barH - 0.6, 1));
          if (labelOn || s.dataLabels) {
            drawText(ctx, formatChartNumber(v, s.numFmt ?? valFmt), v >= 0 ? leftX + w + 3 : leftX - 3, cy, Math.max(8, textSize - 1), {
              align: v >= 0 ? "left" : "right",
              baseline: "middle"
            });
          }
        }
      }
    }
  }

  if (legendBox) drawLegend(ctx, legendBox.layout, legendBox.x, legendBox.y, legendSize);
}

interface StackTotals {
  pos: number[];
  neg: number[];
}

function computeStackTotals(spec: ChartSpec, catCount: number): StackTotals {
  const pos = new Array<number>(catCount).fill(0);
  const neg = new Array<number>(catCount).fill(0);
  for (const s of spec.series) {
    for (let ci = 0; ci < catCount; ci++) {
      const v = s.values[ci];
      if (v == null || !Number.isFinite(v)) continue;
      if (v >= 0) pos[ci] += v;
      else neg[ci] += Math.abs(v);
    }
  }
  return { pos, neg };
}

function normalizePercent(raw: number, totals: StackTotals, ci: number): number {
  if (raw >= 0) return totals.pos[ci] > 0 ? raw / totals.pos[ci] : 0;
  return totals.neg[ci] > 0 ? raw / totals.neg[ci] : 0;
}

// ---------------------------------------------------------------------------
// 散点图
// ---------------------------------------------------------------------------

function seriesExtent(series: ChartSeries[], mode: "values" | "x"): { min: number; max: number; hasData: boolean } {
  let min = Infinity;
  let max = -Infinity;
  let has = false;
  for (const s of series) {
    const arr = mode === "x" ? s.x : s.values;
    if (!arr) continue;
    for (const v of arr) {
      if (v == null || !Number.isFinite(v)) continue;
      has = true;
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  if (!has) return { min: 0, max: 1, hasData: false };
  return { min, max, hasData: true };
}

function paintScatter(
  ctx: CanvasRenderingContext2D,
  spec: ChartSpec,
  width: number,
  height: number,
  palette: string[]
): void {
  const base = Math.min(width, height);
  const textSize = Math.max(9, Math.min(11, base * 0.05));
  const legendSize = Math.max(9, Math.min(11, base * 0.048));
  const pad = Math.max(4, Math.min(10, base * 0.03));

  let top = pad;
  let bottom = height - pad;
  let left = pad;
  let right = width - pad;

  top = drawChartTitle(ctx, spec, width, top, pad, base);

  const entries = spec.legend?.visible !== false ? legendEntries(spec, palette) : [];
  const legendPos = spec.legend?.position ?? "b";
  const legend = entries.length > 0 ? measureLegend(entries, legendPos, width - pad * 2, legendSize) : undefined;
  let legendBox: { x: number; y: number; layout: LegendLayout } | undefined;
  if (legend) {
    if (legendPos === "t") {
      legendBox = { x: (width - legend.width) / 2, y: top, layout: legend };
      top += legend.height + 2;
    } else if (legendPos === "b") {
      legendBox = { x: (width - legend.width) / 2, y: bottom - legend.height, layout: legend };
      bottom -= legend.height + 2;
    } else if (legendPos === "l") {
      legendBox = { x: pad, y: top, layout: legend };
      left += legend.width + 6;
    } else {
      legendBox = { x: right - legend.width, y: top, layout: legend };
      right -= legend.width + 6;
    }
  }
  const area: Box = { x: left, y: top, w: Math.max(10, right - left), h: Math.max(10, bottom - top) };

  const xExt = seriesExtent(spec.series, "x");
  const yExt = seriesExtent(spec.series, "values");
  if (!yExt.hasData) {
    paintPlaceholder(ctx, spec, width, height);
    return;
  }
  const xRange = computeRange(xExt.min, xExt.max, spec.xAxis, { includeZero: false, padRatio: 0.05 });
  const yRange = computeRange(yExt.min, yExt.max, spec.yAxis, { includeZero: false, padRatio: 0.05 });
  const axisStyle = textStyle(textSize);
  const showXLabels = spec.xAxis?.visible !== false;
  const showYLabels = spec.yAxis?.visible !== false;
  const showGrid = spec.yAxis ? spec.yAxis.gridlines !== false : true;

  const yTickTexts = yRange.ticks.map(t => formatChartNumber(t, spec.yAxis?.numFmt));
  let yLabelW = 0;
  if (showYLabels) for (const t of yTickTexts) yLabelW = Math.max(yLabelW, measureText(t, axisStyle));
  const yPad = showYLabels ? yLabelW + 8 : 4;
  const xLabelH = showXLabels ? textSize + 6 : 2;
  const rect: Box = {
    x: area.x + yPad,
    y: area.y + 4,
    w: Math.max(10, area.x + area.w - 4 - (area.x + yPad)),
    h: Math.max(10, area.y + area.h - xLabelH - (area.y + 4))
  };

  const xSpan = xRange.max - xRange.min || 1;
  const ySpan = yRange.max - yRange.min || 1;
  const toX = (v: number): number => rect.x + ((v - xRange.min) / xSpan) * rect.w;
  const toY = (v: number): number => rect.y + rect.h - ((v - yRange.min) / ySpan) * rect.h;

  for (let ti = 0; ti < yRange.ticks.length; ti++) {
    const tick = yRange.ticks[ti];
    const y = toY(tick);
    if (y < rect.y - 0.5 || y > rect.y + rect.h + 0.5) continue;
    if (showGrid) {
      ctx.strokeStyle = GRID_COLOR;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(rect.x, y);
      ctx.lineTo(rect.x + rect.w, y);
      ctx.stroke();
    }
    if (showYLabels) {
      drawText(ctx, yTickTexts[ti] ?? "", rect.x - 5, y, textSize, { align: "right", baseline: "middle" });
    }
  }
  ctx.strokeStyle = AXIS_COLOR;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(rect.x, rect.y);
  ctx.lineTo(rect.x, rect.y + rect.h);
  ctx.lineTo(rect.x + rect.w, rect.y + rect.h);
  ctx.stroke();

  if (showXLabels) {
    const xTicks = xRange.ticks;
    let prevRight = -Infinity;
    for (const tick of xTicks) {
      const x = toX(tick);
      if (x < rect.x - 0.5 || x > rect.x + rect.w + 0.5) continue;
      const label = formatChartNumber(tick, spec.xAxis?.numFmt);
      const w = measureText(label, axisStyle);
      if (x - w / 2 < prevRight + 3) continue;
      drawText(ctx, label, x, rect.y + rect.h + 5, textSize, { align: "center", baseline: "top" });
      prevRight = x + w / 2;
    }
  }

  const labelOn = spec.dataLabels === true;
  for (let si = 0; si < spec.series.length; si++) {
    const s = spec.series[si];
    const color = baseSeriesColor(s, si, palette);
    const hasX = s.x && s.x.length > 0;
    const n = s.values.length;
    const pts: [number, number, number][] = [];
    for (let i = 0; i < n; i++) {
      const yv = s.values[i];
      if (yv == null || !Number.isFinite(yv)) continue;
      const xv = hasX ? s.x![i] : i;
      if (xv == null || !Number.isFinite(xv)) continue;
      const px = toX(xv);
      const py = toY(yv);
      if (px < rect.x - 2 || px > rect.x + rect.w + 2 || py < rect.y - 2 || py > rect.y + rect.h + 2) continue;
      pts.push([px, py, yv]);
    }
    if (s.smooth && pts.length >= 2) {
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.strokeStyle = css(color);
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    const maxPts = Math.min(pts.length, 1000);
    for (let i = 0; i < maxPts; i++) {
      const [px, py] = pts[i];
      fillCircle(ctx, px, py, 3.5, css(color));
      if (labelOn || s.dataLabels) {
        drawText(ctx, formatChartNumber(pts[i][2], s.numFmt ?? spec.yAxis?.numFmt), px, py - 6, Math.max(8, textSize - 1), {
          align: "center",
          baseline: "bottom"
        });
      }
    }
  }

  if (legendBox) drawLegend(ctx, legendBox.layout, legendBox.x, legendBox.y, legendSize);
}

// ---------------------------------------------------------------------------
// 饼图 / 圆环图
// ---------------------------------------------------------------------------

function paintPie(
  ctx: CanvasRenderingContext2D,
  spec: ChartSpec,
  width: number,
  height: number,
  palette: string[]
): void {
  const base = Math.min(width, height);
  const textSize = Math.max(9, Math.min(11, base * 0.05));
  const legendSize = Math.max(9, Math.min(11, base * 0.048));
  const pad = Math.max(4, Math.min(10, base * 0.03));

  let top = pad;
  let bottom = height - pad;
  let left = pad;
  let right = width - pad;

  top = drawChartTitle(ctx, spec, width, top, pad, base);

  const entries = spec.legend?.visible !== false ? legendEntries(spec, palette) : [];
  const legendPos = spec.legend?.position ?? "b";
  const legend = entries.length > 0 ? measureLegend(entries, legendPos, width - pad * 2, legendSize) : undefined;
  let legendBox: { x: number; y: number; layout: LegendLayout } | undefined;
  if (legend) {
    if (legendPos === "t") {
      legendBox = { x: (width - legend.width) / 2, y: top, layout: legend };
      top += legend.height + 2;
    } else if (legendPos === "b") {
      legendBox = { x: (width - legend.width) / 2, y: bottom - legend.height, layout: legend };
      bottom -= legend.height + 2;
    } else if (legendPos === "l") {
      legendBox = { x: pad, y: top, layout: legend };
      left += legend.width + 6;
    } else {
      legendBox = { x: right - legend.width, y: top, layout: legend };
      right -= legend.width + 6;
    }
  }

  const series = spec.series[0];
  const values = series.values;
  const colors = pieColors(spec, series, palette);
  let sum = 0;
  const nums: number[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    const n = v != null && Number.isFinite(v) && v > 0 ? v : 0;
    nums.push(n);
    sum += n;
  }
  if (sum <= 0) {
    paintPlaceholder(ctx, spec, width, height);
    return;
  }

  const cx = (left + right) / 2;
  const cy = (top + bottom) / 2;
  const avail = Math.max(8, Math.min(right - left, bottom - top));
  const radius = avail * 0.42;
  const hole = spec.kind === "doughnut" ? clamp((spec.holeSize ?? 50) / 100, 0.1, 0.9) : 0;
  const labelOn = spec.dataLabels === true || series.dataLabels === true;

  let angle = -Math.PI / 2;
  for (let i = 0; i < nums.length; i++) {
    const w = nums[i];
    if (w <= 0) continue;
    const sweep = (w / sum) * Math.PI * 2;
    const endAngle = angle + sweep;
    if (hole > 0) {
      const r0 = radius * hole;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, angle, endAngle, false);
      ctx.arc(cx, cy, r0, endAngle, angle, true);
      ctx.closePath();
    } else {
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, radius, angle, endAngle, false);
      ctx.closePath();
    }
    ctx.fillStyle = css(colors[i] ?? palette[i % palette.length]);
    ctx.fill();
    ctx.strokeStyle = "#FFFFFF";
    ctx.lineWidth = 1;
    ctx.stroke();

    if (labelOn && sweep >= 0.25) {
      const mid = angle + sweep / 2;
      const rr = hole > 0 ? radius * ((1 + hole) / 2) : radius * 0.62;
      const tx = cx + Math.cos(mid) * rr;
      const ty = cy + Math.sin(mid) * rr;
      const lbl = formatChartNumber(w, series.numFmt ?? spec.yAxis?.numFmt);
      drawText(ctx, lbl, tx, ty, Math.max(8, textSize - 1), {
        align: "center",
        baseline: "middle",
        bold: true,
        color: "#FFFFFF"
      });
    }
    angle = endAngle;
  }

  if (legendBox) drawLegend(ctx, legendBox.layout, legendBox.x, legendBox.y, legendSize);
}

// ---------------------------------------------------------------------------
// 3D 图表：3D 柱/条、3D 折线/面积、3D 饼图（斜投影 / 椭圆投影近似，中等保真度）
// ---------------------------------------------------------------------------

interface Frame3D {
  area: Box;
  textSize: number;
  legendSize: number;
  pad: number;
  base: number;
  legendBox?: { x: number; y: number; layout: LegendLayout };
}

/** 3D 图表通用外框布局：标题、图例预留（与 2D 路径一致的排布规则） */
function layoutFrame3D(
  ctx: CanvasRenderingContext2D,
  spec: ChartSpec,
  width: number,
  height: number,
  palette: string[]
): Frame3D {
  const base = Math.min(width, height);
  const textSize = Math.max(9, Math.min(11, base * 0.05));
  const legendSize = Math.max(9, Math.min(11, base * 0.048));
  const pad = Math.max(4, Math.min(10, base * 0.03));

  let top = pad;
  let bottom = height - pad;
  let left = pad;
  let right = width - pad;

  top = drawChartTitle(ctx, spec, width, top, pad, base);

  const entries = spec.legend?.visible !== false ? legendEntries(spec, palette) : [];
  const legendPos = spec.legend?.position ?? "b";
  const legend = entries.length > 0 ? measureLegend(entries, legendPos, width - pad * 2, legendSize) : undefined;
  let legendBox: Frame3D["legendBox"];
  if (legend) {
    if (legendPos === "t") {
      legendBox = { x: (width - legend.width) / 2, y: top, layout: legend };
      top += legend.height + 2;
    } else if (legendPos === "b") {
      legendBox = { x: (width - legend.width) / 2, y: bottom - legend.height, layout: legend };
      bottom -= legend.height + 2;
    } else if (legendPos === "l") {
      legendBox = { x: pad, y: top, layout: legend };
      left += legend.width + 6;
    } else {
      legendBox = { x: right - legend.width, y: top, layout: legend };
      right -= legend.width + 6;
    }
  }
  const area: Box = { x: left, y: top, w: Math.max(10, right - left), h: Math.max(10, bottom - top) };
  return { area, textSize, legendSize, pad, base, legendBox };
}

/** 混色：ratio 越大越接近目标色 */
function mixHex(hex: string, tr: number, tg: number, tb: number, ratio: number): string {
  const rgb = hexToRgb(hex) ?? { r: 68, g: 114, b: 196 };
  const k = clamp(ratio, 0, 1);
  return rgbToHex({
    r: rgb.r + (tr - rgb.r) * k,
    g: rgb.g + (tg - rgb.g) * k,
    b: rgb.b + (tb - rgb.b) * k
  });
}

function lightenHex(hex: string, ratio: number): string {
  return mixHex(hex, 255, 255, 255, ratio);
}

function darkenHex(hex: string, ratio: number): string {
  return mixHex(hex, 0, 0, 0, ratio);
}

type Pt2 = [number, number];

/** 多边形填充（坐标含非有限值时静默跳过，保证 mock / 异常数据不抛错） */
function fillPolygon(ctx: CanvasRenderingContext2D, pts: Pt2[], fill: string, stroke?: string): void {
  if (pts.length < 3) return;
  for (const p of pts) {
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) return;
  }
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

interface ViewParams {
  rotX: number;
  rotY: number;
  depthPercent: number;
  gapDepth: number;
  gapWidth: number;
  perspective: number;
  hPercent: number;
}

function viewParamsOf(spec: ChartSpec): ViewParams {
  const v = spec.view3D;
  return {
    rotX: clamp(v?.rotX ?? 15, -90, 90),
    rotY: v?.rotY ?? 20,
    depthPercent: clamp(v?.depthPercent ?? 100, 20, 2000),
    gapDepth: clamp(v?.gapDepth ?? 150, 0, 500),
    gapWidth: clamp(v?.gapWidth ?? 150, 0, 500),
    perspective: clamp(v?.perspective ?? 30, 0, 240),
    hPercent: clamp(v?.hPercent ?? 100, 5, 500)
  };
}

/**
 * 斜投影的深度向量（屏幕坐标下“向屏幕内”的偏移）：
 * rotY（偏航）决定水平分量，rotX（仰角）决定竖直分量（向上为负），depthPercent 缩放深度长度
 */
function depthVector(vp: ViewParams, base: number): { dx: number; dy: number } {
  const yaw = (vp.rotY * Math.PI) / 180;
  const pitch = (vp.rotX * Math.PI) / 180;
  const len = base * 0.06 * clamp(vp.depthPercent / 100, 0.2, 2);
  const dx = len * (0.25 + 0.75 * Math.sin(yaw));
  const dy = -len * (0.3 + 0.7 * Math.abs(Math.sin(pitch)));
  return { dx, dy };
}

/** 绘制一个 3D 长方体：右侧面 + 顶面（负值可翻到底面）+ 正面 */
function drawPrism(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  dx: number,
  dy: number,
  color: string,
  flipTop = false
): void {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h)) return;
  if (!(w > 0) || !(h > 0)) return;
  const hasDepth = Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01;
  if (hasDepth) {
    const dark = darkenHex(color, 0.28);
    // 右侧面：正面右边沿深度方向平移
    fillPolygon(
      ctx,
      [
        [x + w, y],
        [x + w + dx, y + dy],
        [x + w + dx, y + h + dy],
        [x + w, y + h]
      ],
      css(dark),
      css(darkenHex(color, 0.42))
    );
    // 顶面（负值柱画在底面）
    const ty = flipTop ? y + h : y;
    fillPolygon(
      ctx,
      [
        [x, ty],
        [x + dx, ty + dy],
        [x + w + dx, ty + dy],
        [x + w, ty]
      ],
      css(lightenHex(color, 0.3)),
      css(lightenHex(color, 0.08))
    );
  }
  // 正面
  ctx.fillStyle = css(color);
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = css(darkenHex(color, 0.32));
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, w, h);
}

interface TextLabel3D {
  text: string;
  x: number;
  y: number;
  align: CanvasTextAlign;
  baseline: CanvasTextBaseline;
}

function drawLabels3D(ctx: CanvasRenderingContext2D, labels: TextLabel3D[], size: number): void {
  for (const l of labels) {
    drawText(ctx, l.text, l.x, l.y, size, { align: l.align, baseline: l.baseline });
  }
}

/** 3D 柱形 / 条形图（bar3DChart） */
function paintBar3D(
  ctx: CanvasRenderingContext2D,
  spec: ChartSpec,
  width: number,
  height: number,
  palette: string[]
): void {
  const frame = layoutFrame3D(ctx, spec, width, height, palette);
  const { area, base, textSize, legendSize, legendBox } = frame;
  const catsRaw = spec.cats ?? spec.series.find(s => s.cats && s.cats.length > 0)?.cats ?? [];
  let catCount = catsRaw.length;
  for (const s of spec.series) if (s.values.length > catCount) catCount = s.values.length;
  if (catCount === 0) {
    paintPlaceholder(ctx, spec, width, height);
    return;
  }
  const catLabels: string[] = [];
  for (let i = 0; i < catCount; i++) {
    const c = catsRaw[i];
    catLabels.push(c == null || c === "" ? String(i + 1) : String(c));
  }

  const percent = spec.grouping === "percentStacked";
  const stacked = percent || spec.grouping === "stacked";
  const ext = percent ? { min: 0, max: 1 } : collectValueExtent(spec);
  const yRange = computeRange(ext.min, ext.max, spec.yAxis, { includeZero: true });
  const valFmt = percent ? "0%" : spec.yAxis?.numFmt;
  const axisStyle = textStyle(textSize);
  const nSeries = spec.series.length;
  const horizontal = spec.barDir === "bar";
  const showYLabels = spec.yAxis?.visible !== false;
  const showXLabels = spec.xAxis?.visible !== false;
  const showGrid = spec.yAxis ? spec.yAxis.gridlines !== false : true;
  const yTitle = spec.yAxis?.title;
  const xTitle = spec.xAxis?.title;
  const labelOn = spec.dataLabels === true;
  const tickTexts = yRange.ticks.map(t => formatChartNumber(t, valFmt));

  // 3D 投影参数：簇状时系列沿深度方向排成多排（前排在先、后排在屏幕右上）
  const vp = viewParamsOf(spec);
  const zRaw = depthVector(vp, base);
  const zScale = !stacked && nSeries > 1 ? clamp(1.6 / (nSeries - 1 + 1.6), 0.25, 1) : 1;
  const pdx = zRaw.dx * zScale;
  const pdy = zRaw.dy * zScale;
  const rowStepX = stacked ? 0 : pdx * 0.9;
  const rowStepY = stacked ? 0 : pdy * 0.9;
  const layers = stacked ? 1 : ((nSeries - 1) / 2) * 0.9 + 1;
  const depthRight = Math.max(0, pdx) * layers;
  const depthTop = Math.max(0, -pdy) * layers;
  const clusterRatio = clamp((1.1 * 100) / (100 + vp.gapWidth), 0.25, 0.8);
  const labels: TextLabel3D[] = [];
  const labelSize = Math.max(8, textSize - 1);

  if (!horizontal) {
    let yLabelW = 0;
    if (showYLabels) for (const t of tickTexts) yLabelW = Math.max(yLabelW, measureText(t, axisStyle));
    const yPad = showYLabels ? yLabelW + 8 : 4;
    const xLabelH = (showXLabels ? textSize + 6 : 2) + (xTitle ? textSize + 3 : 0);
    const plotLeft = area.x + yPad;
    const plotRight = area.x + area.w - depthRight - 6;
    const plotTop = area.y + (yTitle ? textSize + 4 : 0) + depthTop;
    const plotBottom = area.y + area.h - xLabelH;
    const rect: Box = {
      x: plotLeft,
      y: plotTop,
      w: Math.max(10, plotRight - plotLeft),
      h: Math.max(10, plotBottom - plotTop)
    };
    const span = yRange.max - yRange.min || 1;
    const toY = (v: number): number => rect.y + rect.h - ((v - yRange.min) / span) * rect.h;
    const zeroY = clamp(toY(0), rect.y, rect.y + rect.h);
    const band = rect.w / catCount;
    const catCenter = (i: number): number => rect.x + (i + 0.5) * band;

    // 网格线（前墙 + 后墙）、数值刻度
    for (let ti = 0; ti < yRange.ticks.length; ti++) {
      const tick = yRange.ticks[ti];
      const y = toY(tick);
      if (y < rect.y - 0.5 || y > rect.y + rect.h + 0.5) continue;
      if (showGrid) {
        ctx.strokeStyle = GRID_COLOR;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(rect.x, y);
        ctx.lineTo(rect.x + rect.w, y);
        ctx.moveTo(rect.x + pdx, y + pdy);
        ctx.lineTo(rect.x + rect.w + pdx, y + pdy);
        ctx.stroke();
      }
      if (showYLabels) {
        drawText(ctx, tickTexts[ti] ?? formatChartNumber(tick, valFmt), rect.x - 5, y, textSize, {
          align: "right",
          baseline: "middle"
        });
      }
    }
    // 轴线与底面深度边
    ctx.strokeStyle = AXIS_COLOR;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(rect.x, rect.y);
    ctx.lineTo(rect.x, rect.y + rect.h);
    ctx.lineTo(rect.x + rect.w, rect.y + rect.h);
    ctx.moveTo(rect.x, rect.y + rect.h);
    ctx.lineTo(rect.x + pdx, rect.y + rect.h + pdy);
    ctx.lineTo(rect.x + rect.w + pdx, rect.y + rect.h + pdy);
    ctx.stroke();

    if (showXLabels) {
      let maxLabelW = 0;
      for (const l of catLabels) maxLabelW = Math.max(maxLabelW, measureText(l, axisStyle));
      let step = 1;
      if (band > 0 && maxLabelW > band * 1.02) step = Math.max(1, Math.ceil(maxLabelW / band));
      for (let i = 0; i < catCount; i += step) {
        const maxW = Math.max(12, band * step - 2);
        drawText(
          ctx,
          truncateToWidth(catLabels[i], maxW, axisStyle),
          catCenter(i) + pdx * 0.3,
          rect.y + rect.h + 5,
          textSize,
          { align: "center", baseline: "top" }
        );
      }
      if (xTitle) {
        drawText(ctx, xTitle, rect.x + rect.w / 2, rect.y + rect.h + textSize + 8, textSize, {
          align: "center",
          baseline: "top"
        });
      }
    }
    if (yTitle) drawText(ctx, yTitle, area.x, area.y + textSize / 2, textSize, { align: "left", baseline: "middle" });

    const colW = Math.max(2, band * clusterRatio);
    if (stacked) {
      const totals = percent ? computeStackTotals(spec, catCount) : null;
      for (let ci = 0; ci < catCount; ci++) {
        let posBase = 0;
        let negBase = 0;
        for (let si = 0; si < nSeries; si++) {
          const s = spec.series[si];
          const raw = s.values[ci];
          if (raw == null || !Number.isFinite(raw)) continue;
          const v = totals ? normalizePercent(raw, totals, ci) : raw;
          const start = v >= 0 ? posBase : negBase;
          const end = start + v;
          if (v >= 0) posBase = end;
          else negBase = end;
          const color = s.pointColors?.[ci] ?? baseSeriesColor(s, si, palette);
          const y1 = clamp(toY(start), rect.y, rect.y + rect.h);
          const y2 = clamp(toY(end), rect.y, rect.y + rect.h);
          const topY = Math.min(y1, y2);
          const h = Math.max(Math.abs(y2 - y1), 1);
          drawPrism(ctx, catCenter(ci) - colW / 2, topY, colW, h, pdx, pdy, color, v < 0);
          if (labelOn || s.dataLabels) {
            labels.push({
              text: formatChartNumber(raw, s.numFmt ?? valFmt),
              x: catCenter(ci) + pdx * 0.5,
              y: v >= 0 ? topY + pdy - 2 : topY + h + 2,
              align: "center",
              baseline: v >= 0 ? "bottom" : "top"
            });
          }
        }
      }
    } else {
      // 簇状：系列沿深度轴排列，从后排画到前排
      for (let si = nSeries - 1; si >= 0; si--) {
        const s = spec.series[si];
        const baseColor = baseSeriesColor(s, si, palette);
        const offX = (si - (nSeries - 1) / 2) * rowStepX;
        const offY = (si - (nSeries - 1) / 2) * rowStepY;
        for (let ci = 0; ci < catCount; ci++) {
          const v = s.values[ci];
          if (v == null || !Number.isFinite(v)) continue;
          const yV = clamp(toY(v), rect.y, rect.y + rect.h);
          const topY = Math.min(yV, zeroY);
          const h = Math.max(Math.abs(zeroY - yV), 1);
          const x = catCenter(ci) - colW / 2 + offX;
          const y = topY + offY;
          const color = s.pointColors?.[ci] ?? baseColor;
          drawPrism(ctx, x, y, colW, h, pdx, pdy, color, v < 0);
          if (labelOn || s.dataLabels) {
            labels.push({
              text: formatChartNumber(v, s.numFmt ?? valFmt),
              x: x + colW / 2 + pdx * 0.5,
              y: v >= 0 ? y + pdy - 2 : y + h + 2,
              align: "center",
              baseline: v >= 0 ? "bottom" : "top"
            });
          }
        }
      }
    }
  } else {
    // 横向 3D 条形：类别在竖直方向，数值沿水平方向
    let maxCatW = 0;
    for (const l of catLabels) maxCatW = Math.max(maxCatW, measureText(l, axisStyle));
    const catW = showYLabels ? Math.min(Math.max(24, maxCatW + 8), Math.max(24, area.w * 0.32)) : 4;
    const xLabelH = (showXLabels ? textSize + 6 : 2) + (xTitle ? textSize + 3 : 0);
    const plotLeft = area.x + catW;
    const plotRight = area.x + area.w - depthRight - 6;
    const plotTop = area.y + (yTitle ? textSize + 4 : 0) + depthTop;
    const plotBottom = area.y + area.h - xLabelH;
    const rect: Box = {
      x: plotLeft,
      y: plotTop,
      w: Math.max(10, plotRight - plotLeft),
      h: Math.max(10, plotBottom - plotTop)
    };
    const span = yRange.max - yRange.min || 1;
    const toXv = (v: number): number => rect.x + ((v - yRange.min) / span) * rect.w;
    const zeroX = clamp(toXv(0), rect.x, rect.x + rect.w);
    const band = rect.h / catCount;
    const catCenterY = (i: number): number => rect.y + (i + 0.5) * band;

    for (let ti = 0; ti < yRange.ticks.length; ti++) {
      const tick = yRange.ticks[ti];
      const x = toXv(tick);
      if (x < rect.x - 0.5 || x > rect.x + rect.w + 0.5) continue;
      if (showGrid) {
        ctx.strokeStyle = GRID_COLOR;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, rect.y);
        ctx.lineTo(x, rect.y + rect.h);
        ctx.moveTo(x + pdx, rect.y + pdy);
        ctx.lineTo(x + pdx, rect.y + rect.h + pdy);
        ctx.stroke();
      }
      if (showXLabels) {
        drawText(ctx, tickTexts[ti] ?? formatChartNumber(tick, valFmt), x, rect.y + rect.h + 5, textSize, {
          align: "center",
          baseline: "top"
        });
      }
    }
    ctx.strokeStyle = AXIS_COLOR;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(rect.x, rect.y);
    ctx.lineTo(rect.x, rect.y + rect.h);
    ctx.lineTo(rect.x + rect.w, rect.y + rect.h);
    ctx.moveTo(rect.x, rect.y + rect.h);
    ctx.lineTo(rect.x + pdx, rect.y + rect.h + pdy);
    ctx.lineTo(rect.x + rect.w + pdx, rect.y + rect.h + pdy);
    ctx.stroke();

    if (showYLabels) {
      const maxW = Math.max(8, catW - 8);
      for (let i = 0; i < catCount; i++) {
        drawText(ctx, truncateToWidth(catLabels[i], maxW, axisStyle), rect.x - 5, catCenterY(i), textSize, {
          align: "right",
          baseline: "middle"
        });
      }
    }
    if (xTitle) {
      drawText(ctx, xTitle, rect.x + rect.w / 2, rect.y + rect.h + textSize + 8, textSize, {
        align: "center",
        baseline: "top"
      });
    }
    if (yTitle) drawText(ctx, yTitle, area.x, area.y + textSize / 2, textSize, { align: "left", baseline: "middle" });

    const barH = Math.max(2, band * clusterRatio);
    if (stacked) {
      const totals = percent ? computeStackTotals(spec, catCount) : null;
      for (let ci = 0; ci < catCount; ci++) {
        let posBase = 0;
        let negBase = 0;
        const cy = catCenterY(ci);
        for (let si = 0; si < nSeries; si++) {
          const s = spec.series[si];
          const raw = s.values[ci];
          if (raw == null || !Number.isFinite(raw)) continue;
          const v = totals ? normalizePercent(raw, totals, ci) : raw;
          const start = v >= 0 ? posBase : negBase;
          const end = start + v;
          if (v >= 0) posBase = end;
          else negBase = end;
          const color = s.pointColors?.[ci] ?? baseSeriesColor(s, si, palette);
          const x1 = clamp(toXv(start), rect.x, rect.x + rect.w);
          const x2 = clamp(toXv(end), rect.x, rect.x + rect.w);
          const leftX = Math.min(x1, x2);
          const w = Math.max(Math.abs(x2 - x1), 1);
          drawPrism(ctx, leftX, cy - barH / 2, w, barH, pdx, pdy, color, false);
          if (labelOn || s.dataLabels) {
            labels.push({
              text: formatChartNumber(raw, s.numFmt ?? valFmt),
              x: end >= 0 ? Math.max(x1, x2) + pdx + 3 : Math.min(x1, x2) - 3,
              y: cy + pdy * 0.5,
              align: end >= 0 ? "left" : "right",
              baseline: "middle"
            });
          }
        }
      }
    } else {
      for (let si = nSeries - 1; si >= 0; si--) {
        const s = spec.series[si];
        const baseColor = baseSeriesColor(s, si, palette);
        const offX = (si - (nSeries - 1) / 2) * rowStepX;
        const offY = (si - (nSeries - 1) / 2) * rowStepY;
        for (let ci = 0; ci < catCount; ci++) {
          const v = s.values[ci];
          if (v == null || !Number.isFinite(v)) continue;
          const xV = clamp(toXv(v), rect.x, rect.x + rect.w);
          const leftX = Math.min(xV, zeroX);
          const w = Math.max(Math.abs(zeroX - xV), 1);
          const x = leftX + offX;
          const y = catCenterY(ci) - barH / 2 + offY;
          const color = s.pointColors?.[ci] ?? baseColor;
          drawPrism(ctx, x, y, w, barH, pdx, pdy, color, false);
          if (labelOn || s.dataLabels) {
            labels.push({
              text: formatChartNumber(v, s.numFmt ?? valFmt),
              x: v >= 0 ? x + w + pdx + 3 : x - 3,
              y: y + barH / 2 + pdy * 0.5,
              align: v >= 0 ? "left" : "right",
              baseline: "middle"
            });
          }
        }
      }
    }
  }

  drawLabels3D(ctx, labels, labelSize);
  if (legendBox) drawLegend(ctx, legendBox.layout, legendBox.x, legendBox.y, legendSize);
}

/** 3D 折线 / 面积图（line3DChart / area3DChart）：按深度偏移的投影 */
function paintLineArea3D(
  ctx: CanvasRenderingContext2D,
  spec: ChartSpec,
  width: number,
  height: number,
  palette: string[]
): void {
  const frame = layoutFrame3D(ctx, spec, width, height, palette);
  const { area, base, textSize, legendSize, legendBox } = frame;
  const catsRaw = spec.cats ?? spec.series.find(s => s.cats && s.cats.length > 0)?.cats ?? [];
  let catCount = catsRaw.length;
  for (const s of spec.series) if (s.values.length > catCount) catCount = s.values.length;
  if (catCount === 0) {
    paintPlaceholder(ctx, spec, width, height);
    return;
  }
  const catLabels: string[] = [];
  for (let i = 0; i < catCount; i++) {
    const c = catsRaw[i];
    catLabels.push(c == null || c === "" ? String(i + 1) : String(c));
  }

  const isArea = spec.kind === "area";
  const percent = spec.grouping === "percentStacked";
  const stacked = percent || spec.grouping === "stacked";
  const ext = percent ? { min: 0, max: 1 } : collectValueExtent(spec);
  const yRange = computeRange(ext.min, ext.max, spec.yAxis, { includeZero: true });
  const valFmt = percent ? "0%" : spec.yAxis?.numFmt;
  const axisStyle = textStyle(textSize);
  const nSeries = spec.series.length;
  const showYLabels = spec.yAxis?.visible !== false;
  const showXLabels = spec.xAxis?.visible !== false;
  const showGrid = spec.yAxis ? spec.yAxis.gridlines !== false : true;
  const yTitle = spec.yAxis?.title;
  const xTitle = spec.xAxis?.title;
  const labelOn = spec.dataLabels === true;
  const tickTexts = yRange.ticks.map(t => formatChartNumber(t, valFmt));
  const labelSize = Math.max(8, textSize - 1);
  const limit = Math.min(catCount, 600);

  const vp = viewParamsOf(spec);
  const zRaw = depthVector(vp, base);
  const zScale = nSeries > 1 ? clamp(1.6 / (nSeries - 1 + 1.6), 0.25, 1) : 1;
  const pdx = zRaw.dx * zScale;
  const pdy = zRaw.dy * zScale;
  const layers = ((nSeries - 1) / 2) * 0.9 + 1;
  const depthRight = Math.max(0, pdx) * layers;
  const depthTop = Math.max(0, -pdy) * layers;

  let yLabelW = 0;
  if (showYLabels) for (const t of tickTexts) yLabelW = Math.max(yLabelW, measureText(t, axisStyle));
  const yPad = showYLabels ? yLabelW + 8 : 4;
  const xLabelH = (showXLabels ? textSize + 6 : 2) + (xTitle ? textSize + 3 : 0);
  const plotLeft = area.x + yPad;
  const plotRight = area.x + area.w - depthRight - 6;
  const plotTop = area.y + (yTitle ? textSize + 4 : 0) + depthTop;
  const plotBottom = area.y + area.h - xLabelH;
  const rect: Box = {
    x: plotLeft,
    y: plotTop,
    w: Math.max(10, plotRight - plotLeft),
    h: Math.max(10, plotBottom - plotTop)
  };
  const span = yRange.max - yRange.min || 1;
  const toY = (v: number): number => rect.y + rect.h - ((v - yRange.min) / span) * rect.h;
  const zeroY = clamp(toY(0), rect.y, rect.y + rect.h);
  const band = rect.w / catCount;
  const catCenter = (i: number): number => rect.x + (i + 0.5) * band;

  // 网格（前墙 + 后墙）、刻度、轴
  for (let ti = 0; ti < yRange.ticks.length; ti++) {
    const tick = yRange.ticks[ti];
    const y = toY(tick);
    if (y < rect.y - 0.5 || y > rect.y + rect.h + 0.5) continue;
    if (showGrid) {
      ctx.strokeStyle = GRID_COLOR;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(rect.x, y);
      ctx.lineTo(rect.x + rect.w, y);
      ctx.moveTo(rect.x + pdx, y + pdy);
      ctx.lineTo(rect.x + rect.w + pdx, y + pdy);
      ctx.stroke();
    }
    if (showYLabels) {
      drawText(ctx, tickTexts[ti] ?? formatChartNumber(tick, valFmt), rect.x - 5, y, textSize, {
        align: "right",
        baseline: "middle"
      });
    }
  }
  ctx.strokeStyle = AXIS_COLOR;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(rect.x, rect.y);
  ctx.lineTo(rect.x, rect.y + rect.h);
  ctx.lineTo(rect.x + rect.w, rect.y + rect.h);
  ctx.moveTo(rect.x, rect.y + rect.h);
  ctx.lineTo(rect.x + pdx, rect.y + rect.h + pdy);
  ctx.lineTo(rect.x + rect.w + pdx, rect.y + rect.h + pdy);
  ctx.stroke();

  if (showXLabels) {
    let maxLabelW = 0;
    for (const l of catLabels) maxLabelW = Math.max(maxLabelW, measureText(l, axisStyle));
    let step = 1;
    if (band > 0 && maxLabelW > band * 1.02) step = Math.max(1, Math.ceil(maxLabelW / band));
    for (let i = 0; i < catCount; i += step) {
      const maxW = Math.max(12, band * step - 2);
      drawText(ctx, truncateToWidth(catLabels[i], maxW, axisStyle), catCenter(i), rect.y + rect.h + 5, textSize, {
        align: "center",
        baseline: "top"
      });
    }
    if (xTitle) {
      drawText(ctx, xTitle, rect.x + rect.w / 2, rect.y + rect.h + textSize + 8, textSize, {
        align: "center",
        baseline: "top"
      });
    }
  }
  if (yTitle) drawText(ctx, yTitle, area.x, area.y + textSize / 2, textSize, { align: "left", baseline: "middle" });

  const labels: TextLabel3D[] = [];
  const totals = percent ? computeStackTotals(spec, catCount) : null;

  if (isArea) {
    // 面积 3D：预计算各系列的堆叠上下界，再按从后到前的顺序绘制（后壁 + 顶面带 + 前壁）
    const lowers: number[][] = [];
    const uppers: number[][] = [];
    const acc = new Array<number>(catCount).fill(0);
    for (let si = 0; si < nSeries; si++) {
      const s = spec.series[si];
      const low = acc.slice();
      const up = acc.slice();
      for (let ci = 0; ci < catCount; ci++) {
        const raw = s.values[ci];
        const num = raw == null || !Number.isFinite(raw) ? 0 : totals ? normalizePercent(raw, totals, ci) : raw;
        up[ci] = stacked ? low[ci] + num : num;
      }
      lowers.push(low);
      uppers.push(up);
      for (let ci = 0; ci < catCount; ci++) acc[ci] = up[ci];
    }
    for (let si = nSeries - 1; si >= 0; si--) {
      const s = spec.series[si];
      const color = baseSeriesColor(s, si, palette);
      const offX = (si - (nSeries - 1) / 2) * pdx * 0.9;
      const offY = (si - (nSeries - 1) / 2) * pdy * 0.9;
      const lowArr = stacked ? lowers[si] : null;
      const upArr = uppers[si];
      const segs: number[][] = [];
      let curSeg: number[] = [];
      for (let ci = 0; ci < limit; ci++) {
        if (!stacked) {
          const raw = s.values[ci];
          if (raw == null || !Number.isFinite(raw)) {
            if (curSeg.length > 0) {
              segs.push(curSeg);
              curSeg = [];
            }
            continue;
          }
        }
        curSeg.push(ci);
      }
      if (curSeg.length > 0) segs.push(curSeg);

      for (const seg of segs) {
        const frontPts: Pt2[] = [];
        const backPts: Pt2[] = [];
        const lowerFront: Pt2[] = [];
        const lowerBack: Pt2[] = [];
        for (const ci of seg) {
          const px = catCenter(ci) + offX;
          const py = clamp(toY(upArr[ci]), rect.y, rect.y + rect.h);
          frontPts.push([px, py]);
          backPts.push([px + pdx, py + pdy]);
          const lowValue = lowArr ? lowArr[ci] : 0;
          const ly = lowArr ? clamp(toY(lowValue), rect.y, rect.y + rect.h) : zeroY;
          lowerFront.push([px, ly]);
          lowerBack.push([px + pdx, ly + pdy]);
        }
        // 后壁
        fillPolygon(ctx, [...backPts, ...[...lowerBack].reverse()], css(lightenHex(color, 0.35)), css(lightenHex(color, 0.15)));
        // 顶面带（前缘到后缘）
        if (frontPts.length >= 2) {
          fillPolygon(ctx, [...frontPts, ...[...backPts].reverse()], css(lightenHex(color, 0.16)), css(color));
        }
        // 前壁
        fillPolygon(ctx, [...frontPts, ...[...lowerFront].reverse()], css(color, 0.78), css(color));
        if (labelOn || s.dataLabels) {
          for (let k = 0; k < seg.length; k++) {
            const ci = seg[k];
            const raw = s.values[ci];
            if (raw == null || !Number.isFinite(raw)) continue;
            const p = frontPts[k];
            labels.push({
              text: formatChartNumber(raw, s.numFmt ?? valFmt),
              x: p[0] + pdx * 0.5,
              y: p[1] + pdy * 0.5 - 3,
              align: "center",
              baseline: "bottom"
            });
          }
        }
      }
    }
  } else {
    // 折线 3D：每条折线带沿深度方向的带状面（前折线、后折线、连接带）
    const acc = new Array<number>(catCount).fill(0);
    const seriesVals: (number | null)[][] = [];
    for (let si = 0; si < nSeries; si++) {
      const s = spec.series[si];
      const arr: (number | null)[] = new Array<number | null>(limit).fill(null);
      for (let ci = 0; ci < limit; ci++) {
        const raw = s.values[ci];
        if (raw == null || !Number.isFinite(raw)) continue;
        let v = raw;
        if (stacked) {
          acc[ci] += totals ? normalizePercent(raw, totals, ci) : raw;
          v = acc[ci];
        }
        arr[ci] = v;
      }
      seriesVals.push(arr);
    }
    for (let si = nSeries - 1; si >= 0; si--) {
      const s = spec.series[si];
      const color = baseSeriesColor(s, si, palette);
      const offX = (si - (nSeries - 1) / 2) * pdx * 0.9;
      const offY = (si - (nSeries - 1) / 2) * pdy * 0.9;
      const vals = seriesVals[si];
      interface P3 {
        fx: number;
        fy: number;
        bx: number;
        by: number;
        raw: number;
      }
      const segs: P3[][] = [];
      let curPts: P3[] = [];
      for (let ci = 0; ci < limit; ci++) {
        const v = vals[ci];
        if (v == null || !Number.isFinite(v)) {
          if (curPts.length > 0) {
            segs.push(curPts);
            curPts = [];
          }
          continue;
        }
        const raw = s.values[ci];
        const fx = catCenter(ci) + offX;
        const fy = clamp(toY(v), rect.y, rect.y + rect.h);
        curPts.push({ fx, fy, bx: fx + pdx, by: fy + pdy, raw: raw == null ? 0 : raw });
      }
      if (curPts.length > 0) segs.push(curPts);

      for (const seg of segs) {
        if (seg.length >= 2) {
          // 深度带：前折线与后折线之间的带状多边形
          const bandPoly: Pt2[] = [];
          for (const p of seg) bandPoly.push([p.fx, p.fy]);
          for (let k = seg.length - 1; k >= 0; k--) bandPoly.push([seg[k].bx, seg[k].by]);
          fillPolygon(ctx, bandPoly, css(color, 0.38), css(lightenHex(color, 0.35)));
          // 后折线
          ctx.beginPath();
          ctx.moveTo(seg[0].bx, seg[0].by);
          for (let k = 1; k < seg.length; k++) ctx.lineTo(seg[k].bx, seg[k].by);
          ctx.strokeStyle = css(lightenHex(color, 0.35));
          ctx.lineWidth = 2;
          ctx.stroke();
          // 前折线
          ctx.beginPath();
          ctx.moveTo(seg[0].fx, seg[0].fy);
          for (let k = 1; k < seg.length; k++) ctx.lineTo(seg[k].fx, seg[k].fy);
          ctx.strokeStyle = css(color);
          ctx.lineWidth = 2;
          ctx.stroke();
        } else if (seg.length === 1) {
          const p = seg[0];
          ctx.beginPath();
          ctx.moveTo(p.fx, p.fy);
          ctx.lineTo(p.bx, p.by);
          ctx.strokeStyle = css(lightenHex(color, 0.35));
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        if (seg.length <= 300) {
          for (const p of seg) fillCircle(ctx, p.fx, p.fy, 2.5, css(color));
        }
        if (labelOn || s.dataLabels) {
          for (const p of seg) {
            labels.push({
              text: formatChartNumber(p.raw, s.numFmt ?? valFmt),
              x: p.fx + pdx * 0.5,
              y: p.fy + pdy * 0.5 - 5,
              align: "center",
              baseline: "bottom"
            });
          }
        }
      }
    }
  }

  drawLabels3D(ctx, labels, labelSize);
  if (legendBox) drawLegend(ctx, legendBox.layout, legendBox.x, legendBox.y, legendSize);
}

/** 3D 饼图（pie3DChart）：椭圆投影 + 扇区厚度侧壁 */
function paintPie3D(
  ctx: CanvasRenderingContext2D,
  spec: ChartSpec,
  width: number,
  height: number,
  palette: string[]
): void {
  const frame = layoutFrame3D(ctx, spec, width, height, palette);
  const { area, textSize, legendSize, legendBox } = frame;
  const series = spec.series[0];
  if (!series) {
    paintPlaceholder(ctx, spec, width, height);
    return;
  }
  const values = series.values;
  const colors = pieColors(spec, series, palette);
  let sum = 0;
  const nums: number[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    const n = v != null && Number.isFinite(v) && v > 0 ? v : 0;
    nums.push(n);
    sum += n;
  }
  if (!(sum > 0)) {
    paintPlaceholder(ctx, spec, width, height);
    return;
  }

  const vp = viewParamsOf(spec);
  const cx = area.x + area.w / 2;
  const cy = area.y + area.h / 2;
  const avail = Math.max(8, Math.min(area.w, area.h));
  const rx = Math.max(6, avail * 0.36 * clamp(vp.hPercent / 100, 0.6, 1.2));
  const ky = clamp(0.32 + (Math.abs(vp.rotX) / 90) * 0.5, 0.3, 0.82);
  const ry = rx * ky;
  const thickness = Math.max(3, rx * 0.16 * clamp(vp.depthPercent / 100, 0.3, 1.8));
  // 起始扇区：firstSliceAng（默认 12 点方向）+ rotY 的轻微旋转效果（默认 20 度不偏移）
  const startOffset = ((vp.rotY - 20) * Math.PI) / 180;
  let angle = -Math.PI / 2 + ((spec.firstSliceAng ?? 0) * Math.PI) / 180 + startOffset;
  const labelOn = spec.dataLabels === true || series.dataLabels === true;

  const slices: { a1: number; a2: number; color: string; value: number }[] = [];
  for (let i = 0; i < nums.length; i++) {
    const w = nums[i];
    if (w <= 0) continue;
    const sweep = (w / sum) * Math.PI * 2;
    slices.push({
      a1: angle,
      a2: angle + sweep,
      color: colors[i] ?? palette[i % palette.length] ?? DEFAULT_CHART_PALETTE[0],
      value: w
    });
    angle += sweep;
  }
  if (slices.length === 0) {
    paintPlaceholder(ctx, spec, width, height);
    return;
  }

  // 1) 扇区厚度侧壁：先画全部侧壁，再由顶面遮挡后半弧（仅屏幕下半弧可见）
  for (const sl of slices) {
    const dark = darkenHex(sl.color, 0.28);
    const steps = Math.max(4, Math.ceil(((sl.a2 - sl.a1) / (Math.PI * 2)) * 72));
    for (let k = 0; k < steps; k++) {
      const t0 = sl.a1 + ((sl.a2 - sl.a1) * k) / steps;
      const t1 = sl.a1 + ((sl.a2 - sl.a1) * (k + 1)) / steps;
      const mid = (t0 + t1) / 2;
      if (Math.sin(mid) < -0.02) continue; // 后半弧侧壁不可见
      const x0 = cx + Math.cos(t0) * rx;
      const y0 = cy + Math.sin(t0) * ry;
      const x1 = cx + Math.cos(t1) * rx;
      const y1 = cy + Math.sin(t1) * ry;
      fillPolygon(
        ctx,
        [
          [x0, y0],
          [x1, y1],
          [x1, y1 + thickness],
          [x0, y0 + thickness]
        ],
        css(dark),
        css(dark)
      );
    }
  }
  // 2) 顶面扇区（椭圆投影，按角度采样折线逼近弧线，不依赖 ctx.ellipse）
  for (const sl of slices) {
    const sweep = sl.a2 - sl.a1;
    const steps = Math.max(8, Math.ceil((sweep / (Math.PI * 2)) * 72));
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    for (let k = 0; k <= steps; k++) {
      const t = sl.a1 + (sweep * k) / steps;
      ctx.lineTo(cx + Math.cos(t) * rx, cy + Math.sin(t) * ry);
    }
    ctx.closePath();
    ctx.fillStyle = css(sl.color);
    ctx.fill();
    ctx.strokeStyle = "#FFFFFF";
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  // 3) 数据标签（按椭圆投影定位）
  if (labelOn) {
    for (const sl of slices) {
      const sweep = sl.a2 - sl.a1;
      if (sweep < 0.25) continue;
      const mid = (sl.a1 + sl.a2) / 2;
      const tx = cx + Math.cos(mid) * rx * 0.62;
      const ty = cy + Math.sin(mid) * ry * 0.62 + thickness * 0.35;
      const lbl = formatChartNumber(sl.value, series.numFmt ?? spec.yAxis?.numFmt);
      drawText(ctx, lbl, tx, ty, Math.max(8, textSize - 1), {
        align: "center",
        baseline: "middle",
        bold: true,
        color: "#FFFFFF"
      });
    }
  }
  if (legendBox) drawLegend(ctx, legendBox.layout, legendBox.x, legendBox.y, legendSize);
}
