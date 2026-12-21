/** BIFF8 图表子流（Chart substream）解析：记录序列 → core 的 ChartSpec（数据引用由 chartRef.ts 统一回填） */
import type { ChartIssue, ChartKind, ChartLegendSpec, ChartSeries, ChartSpec } from "@open-loom.com/fileviewer-core";
import { formatCellRef } from "./records";

export interface BiffChartRecord {
  sid: number;
  data: Uint8Array;
}

/** 全局 EXTERNSHEET（0x0017）中的一条 XTI：firstSheet 为 BOUNDSHEET 顺序索引（0 起） */
export interface XlsExternSheet {
  supbook: number;
  firstSheet: number;
  lastSheet: number;
}

export interface XlsChartContext {
  externSheets: XlsExternSheet[];
  /** BOUNDSHEET 顺序的工作表名（含图表工作表与宏表） */
  sheetNames: string[];
}

export interface XlsChartArea {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface XlsParsedChart {
  spec: ChartSpec;
  /** ChartRecord 内记录的位置/尺寸（可能为 0 或非像素单位，仅作锚点缺失时的兜底） */
  rect?: XlsChartArea;
}

function readU16(b: Uint8Array, off: number): number {
  return ((b[off] | (b[off + 1] << 8)) & 0xffff) >>> 0;
}

function readI32(b: Uint8Array, off: number): number {
  return (b[off] | (b[off + 1] << 8) | (b[off + 2] << 16) | (b[off + 3] << 24)) | 0;
}

function decodeLatin1(data: Uint8Array, start: number, end: number): string {
  let out = "";
  for (let i = start; i < end; i++) out += String.fromCharCode(data[i]);
  return out;
}

function decodeUtf16Le(data: Uint8Array, start: number, end: number): string {
  let out = "";
  for (let i = start; i + 1 < end; i += 2) out += String.fromCharCode(data[i] | (data[i + 1] << 8));
  return out;
}

/** 解析 EXTERNSHEET（0x0017）：cXTI(2) + cXTI × 6 字节（iSupBook, itabFirst, itabLast） */
export function parseExternSheets(data: Uint8Array): XlsExternSheet[] {
  if (data.length < 2) return [];
  const count = readU16(data, 0);
  const out: XlsExternSheet[] = [];
  for (let i = 0; i < count; i++) {
    const off = 2 + i * 6;
    if (off + 6 > data.length) break;
    out.push({ supbook: readU16(data, off), firstSheet: readU16(data, off + 2), lastSheet: readU16(data, off + 4) });
  }
  return out;
}

function sheetPrefix(ixti: number, ctx: XlsChartContext): string {
  const xti = ctx.externSheets[ixti];
  if (!xti) return "";
  const name = ctx.sheetNames[xti.firstSheet];
  if (!name) return "";
  return `'${name.replace(/'/g, "''")}'!`;
}

/** LinkedDataRecord 的公式令牌（ptgArea3d / ptgRef3d / ptgArea / ptgRef）→ 引用公式字符串 */
function formulaToRef(tokens: Uint8Array, ctx: XlsChartContext): string | undefined {
  let p = 0;
  while (p < tokens.length && tokens[p] === 0x15) p++; // ptgParen
  if (p >= tokens.length) return undefined;
  const ptg = tokens[p];
  if (ptg === 0x3b && p + 11 <= tokens.length) {
    // ptgArea3d：ixti(2) + rwFirst(2) + rwLast(2) + colFirst(2) + colLast(2)
    const ixti = readU16(tokens, p + 1);
    const a = formatCellRef(readU16(tokens, p + 3), readU16(tokens, p + 7));
    const b = formatCellRef(readU16(tokens, p + 5), readU16(tokens, p + 9));
    return sheetPrefix(ixti, ctx) + (a === b ? a : `${a}:${b}`);
  }
  if (ptg === 0x3a && p + 7 <= tokens.length) {
    // ptgRef3d：ixti(2) + rw(2) + col(2)
    const ixti = readU16(tokens, p + 1);
    return sheetPrefix(ixti, ctx) + formatCellRef(readU16(tokens, p + 3), readU16(tokens, p + 5));
  }
  if (ptg === 0x25 && p + 9 <= tokens.length) {
    // ptgArea（当前工作表）
    const a = formatCellRef(readU16(tokens, p + 1), readU16(tokens, p + 5));
    const b = formatCellRef(readU16(tokens, p + 3), readU16(tokens, p + 7));
    return a === b ? a : `${a}:${b}`;
  }
  if (ptg === 0x24 && p + 5 <= tokens.length) {
    // ptgRef（当前工作表）
    return formatCellRef(readU16(tokens, p + 1), readU16(tokens, p + 3));
  }
  return undefined;
}

/** SeriesTextRecord（0x100D）：id(2) + cch(1) + flags(1) + 文本（flags bit0 表示 UTF-16LE） */
function parseSeriesText(data: Uint8Array): string {
  if (data.length < 4) return "";
  const cch = data[2];
  const flags = data[3];
  if ((flags & 0x01) !== 0) return decodeUtf16Le(data, 4, Math.min(data.length, 4 + cch * 2));
  return decodeLatin1(data, 4, Math.min(data.length, 4 + cch));
}

function addIssue(spec: ChartSpec, issue: ChartIssue): void {
  const list = spec.issues;
  if (!list) spec.issues = [issue];
  else if (!list.some(i => i.code === issue.code)) list.push(issue);
}

const CHART_TYPE_RECORDS: Record<number, { kind: ChartKind; rawType: string }> = {
  0x1017: { kind: "bar", rawType: "bar" },
  0x1018: { kind: "line", rawType: "line" },
  0x1019: { kind: "pie", rawType: "pie" },
  0x101a: { kind: "area", rawType: "area" },
  0x101b: { kind: "scatter", rawType: "scatter" }
};

const LEGEND_POSITION: Record<number, ChartLegendSpec["position"]> = {
  0: "b",
  1: "tr",
  2: "t",
  3: "r",
  4: "l",
  7: "r"
};

interface ChartBuild {
  spec: ChartSpec;
  rect?: XlsChartArea;
  typeSeen: boolean;
  legendSeen: boolean;
  lastSeries?: ChartSeries;
}

function newBuild(): ChartBuild {
  return { spec: { kind: "unknown", series: [] }, typeSeen: false, legendSeen: false };
}

function finishBuild(b: ChartBuild, out: XlsParsedChart[]): void {
  const spec = b.spec;
  if (!b.typeSeen) {
    spec.kind = "unknown";
    spec.rawType = "biff";
    addIssue(spec, { code: "chart.type", message: "暂不支持的图表类型：biff，已按占位展示", detail: "biff" });
  }
  const hasData = spec.series.some(
    s => s.values.some(v => v !== null && Number.isFinite(v)) || !!s.ref?.valF
  );
  if (!hasData) addIssue(spec, { code: "chart.data", message: "图表缺少可用的系列数据" });
  out.push({ spec, rect: b.rect });
}

/** 解析一个图表子流中的全部图表（以 ChartRecord 0x1002 为分界，通常只有一个） */
export function parseBiffCharts(records: BiffChartRecord[], ctx: XlsChartContext): XlsParsedChart[] {
  const out: XlsParsedChart[] = [];
  let cur: ChartBuild | null = null;
  const ensure = (): ChartBuild => {
    if (!cur) cur = newBuild();
    return cur;
  };
  const close = (): void => {
    if (cur) {
      finishBuild(cur, out);
      cur = null;
    }
  };
  for (const { sid, data } of records) {
    const typeInfo = CHART_TYPE_RECORDS[sid];
    if (typeInfo) {
      const b = ensure();
      b.spec.kind = typeInfo.kind;
      b.spec.rawType = typeInfo.rawType;
      b.typeSeen = true;
      if (sid === 0x1017 && data.length >= 6) {
        // BarRecord：grbit bit0=fTranspose（横向条形）bit1=fStacked bit2=fDisplayAsPercentage
        const flags = readU16(data, 4);
        b.spec.barDir = (flags & 0x01) !== 0 ? "bar" : "col";
        b.spec.grouping = (flags & 0x04) !== 0 ? "percentStacked" : (flags & 0x02) !== 0 ? "stacked" : "clustered";
      } else if (sid === 0x1018) {
        b.spec.grouping = "standard";
      }
      continue;
    }
    switch (sid) {
      case 0x1002: {
        // ChartRecord（0x1002）：x, y, width, height 各 int32
        close();
        cur = newBuild();
        if (data.length >= 16) {
          cur.rect = { x: readI32(data, 0), y: readI32(data, 4), w: readI32(data, 8), h: readI32(data, 12) };
        }
        break;
      }
      case 0x1015: {
        // LegendRecord：type(1)@16，options(2)@18
        const b = ensure();
        b.legendSeen = true;
        const type = data.length > 16 ? data[16] : 3;
        b.spec.legend = { position: LEGEND_POSITION[type] ?? "r", visible: true };
        break;
      }
      case 0x1003: {
        // SeriesRecord：新建系列，后续 LinkedDataRecord 归属该系列
        const b = ensure();
        const series: ChartSeries = { values: [] };
        b.spec.series.push(series);
        b.lastSeries = series;
        break;
      }
      case 0x100d: {
        // SeriesTextRecord：尚无图例且已有系列 → 系列标题；否则 → 图表标题（与 POI HSSFChart 归并规则一致）
        const b = ensure();
        const text = parseSeriesText(data);
        if (!text) break;
        if (!b.legendSeen && b.spec.series.length > 0 && b.lastSeries) {
          b.lastSeries.name = text;
        } else {
          b.spec.title = text;
        }
        break;
      }
      case 0x1051: {
        // LinkedDataRecord：linkType(1) + referenceType(1) + options(2) + indexNumberFmtRecord(2) + cce(2) + rgce
        const b = ensure();
        const ser = b.lastSeries;
        if (!ser || data.length < 8) break;
        const linkType = data[0];
        const cce = readU16(data, 6);
        if (cce === 0) break;
        const tokens = data.subarray(8, Math.min(data.length, 8 + cce));
        const ref = formulaToRef(tokens, ctx);
        if (!ref) break;
        if (linkType === 0) {
          if (!ser.ref) ser.ref = {};
          ser.ref.nameF = ref;
        } else if (linkType === 1) {
          if (!ser.ref) ser.ref = {};
          ser.ref.valF = ref;
        } else if (linkType === 2) {
          if (!ser.ref) ser.ref = {};
          if (b.spec.kind === "scatter") ser.ref.xF = ref;
          else ser.ref.catF = ref;
        }
        break;
      }
      default:
        break;
    }
  }
  close();
  return out;
}
