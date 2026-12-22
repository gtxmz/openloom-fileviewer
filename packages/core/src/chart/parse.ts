// DrawingML 图表（ChartSpace）解析：把 c:chartSpace 转成与格式无关的 ChartSpec（纯数据，可结构化克隆）

import { parseXml, type XmlElement } from "../io/xml";
import { applyDrawingTransforms, hexToRgb, rgbToHex, type Rgb } from "../layout/color";
import type { DrawingTransforms } from "../layout/color";

export type ChartKind = "bar" | "line" | "pie" | "doughnut" | "area" | "scatter" | "unknown";

export interface ChartIssue {
  code: string;
  message: string;
  detail?: string;
}

export interface ChartSeriesRef {
  /** 系列名引用公式（如 Sheet1!$B$1） */
  nameF?: string;
  /** 类别引用公式 */
  catF?: string;
  /** 数值引用公式 */
  valF?: string;
  /** 散点 X 值引用公式 */
  xF?: string;
}

export interface ChartSeries {
  name?: string;
  /** 类别标签（字符串化后的缓存值） */
  cats?: (string | null)[];
  /** 数值（null 表示空单元格） */
  values: (number | null)[];
  /** 散点图 X 值 */
  x?: (number | null)[];
  /** 系列主色（6 位十六进制 RGB） */
  color?: string;
  /** 逐点颜色覆盖（索引 → 6 位十六进制 RGB） */
  pointColors?: Record<number, string>;
  /** 系列级数据标签开关（缺省沿用图表级） */
  dataLabels?: boolean;
  /** 逐点自定义数据标签（c:dLbl，索引 → 标签） */
  pointLabels?: Record<number, ChartDataLabel>;
  /** 系列级 dLbls 的显示开关与文字样式 */
  labelOpts?: ChartLabelOptions;
  /** 数值格式（numCache formatCode 或 c:numFmt） */
  numFmt?: string;
  /** 折线 / 散点是否连线（c:smooth） */
  smooth?: boolean;
  /** 数据标记符号（c:marker/c:symbol，如 circle / none；缺省表示未指定） */
  marker?: string;
  /** 数据标记尺寸（pt，c:marker/c:size） */
  markerSize?: number;
  /** 折线线宽（px，来自 c:spPr/a:ln/@w，9525 EMU = 1px） */
  lineWidthPx?: number;
  /** 引用公式（缓存缺失时供插件回填数据） */
  ref?: ChartSeriesRef;
}

/** 单个数据点的自定义标签（c:dLbl） */
export interface ChartDataLabel {
  /** 自定义文本（富文本按段落以 \n 连接） */
  text?: string;
  /** 字号（pt） */
  sizePt?: number;
  /** 字色（6 位十六进制 RGB） */
  color?: string;
  bold?: boolean;
  /** c:dLblPos（如 bestFit / outEnd / ctr） */
  position?: string;
}

/** 标签文字样式 */
export interface ChartLabelStyle {
  sizePt?: number;
  color?: string;
  bold?: boolean;
}

/** 数据标签显示开关与样式（c:dLbls 级） */
export interface ChartLabelOptions extends ChartLabelStyle {
  showVal?: boolean;
  showCatName?: boolean;
  showSerName?: boolean;
  showPercent?: boolean;
  showLegendKey?: boolean;
  showLeaderLines?: boolean;
  /** 引导线颜色（6 位十六进制 RGB） */
  leaderLineColor?: string;
  /** c:dLblPos（如 bestFit / outEnd / ctr） */
  position?: string;
}

export interface ChartAxisSpec {
  title?: string;
  min?: number;
  max?: number;
  majorUnit?: number;
  numFmt?: string;
  /** false 表示轴被 delete 隐藏 */
  visible?: boolean;
  gridlines?: boolean;
  reverse?: boolean;
  /** 轴标签文字样式（txPr/defRPr：字号 pt / 颜色 / 粗体） */
  style?: ChartLabelStyle;
  /** 轴线颜色（spPr/ln 填充色，6 位十六进制 RGB） */
  lineColor?: string;
  /** 轴线宽度（px，spPr/ln/@w 按 9525 EMU = 1px 换算） */
  lineWidthPx?: number;
  /** 轴线不绘制（spPr/ln 为 noFill） */
  noLine?: boolean;
  /** 主网格线颜色（majorGridlines/spPr/ln） */
  gridColor?: string;
  /** 主网格线宽度（px） */
  gridWidthPx?: number;
}

export interface ChartLegendSpec {
  position: "b" | "t" | "l" | "r" | "tr";
  visible: boolean;
  /** 图例字号（pt，来自 legend/txPr） */
  sizePt?: number;
  /** 图例字色（6 位十六进制 RGB） */
  color?: string;
}

export interface ChartSpec {
  kind: ChartKind;
  /** 原始图表元素本地名（如 barChart / lineChart） */
  rawType?: string;
  /** barChart 方向：col 纵向柱形（默认）/ bar 横向条形 */
  barDir?: "bar" | "col";
  grouping?: "clustered" | "stacked" | "percentStacked" | "standard";
  title?: string;
  series: ChartSeries[];
  /** 共享类别（第一个类的 cats） */
  cats?: (string | null)[];
  xAxis?: ChartAxisSpec;
  yAxis?: ChartAxisSpec;
  legend?: ChartLegendSpec;
  dataLabels?: boolean;
  /** 主题色板（accent1..accent6 等），缺省用 Office 默认 */
  palette?: string[];
  /** 3D 图表（bar3DChart / pie3DChart / line3DChart / area3DChart），绘制时走 3D 投影路径 */
  is3d?: boolean;
  /**
   * 3D 视图参数（仅 3D 图表出现）。单位核对：
   * - rotX（ST_RotX）：整数角度（度），-90..90，Excel 默认 15；
   * - rotY（ST_RotY）：整数角度（度），0..360，Excel 默认 20（等价 Chart.Rotation，不是 1/60000 度）；
   * - depthPercent：百分比（20..2000，默认 100）；
   * - perspective：角度（0..240，默认 30）；
   * - hPercent：百分比（5..500，默认 100）；
   * - gapDepth / gapWidth：规范中位于 c:bar3DChart（非 view3D 子元素），此处合并进来，百分比，默认 150
   */
  view3D?: {
    rotX: number;
    rotY: number;
    depthPercent: number;
    gapDepth: number;
    perspective: number;
    hPercent: number;
    /** 3D 柱/条图的类别间距（c:bar3DChart/c:gapWidth，百分比，默认 150） */
    gapWidth?: number;
  };
  /** 饼图 / 3D 饼图起始扇区角度（度，c:firstSliceAng，缺省 0） */
  firstSliceAng?: number;
  /** 圆环内孔比例（10~90） */
  holeSize?: number;
  /** 背景填充色（来自图表样式部件的 chartArea 填充或 chartSpace/spPr） */
  background?: string;
  /** 图表外框线（chartSpace/spPr/ln） */
  border?: { color: string; widthPx: number };
  /** 绘图区手动布局（plotArea/layout/manualLayout，edge 模式，相对图表宽高的 0~1） */
  plotLayout?: { x: number; y: number; w: number; h: number };
  /** 图表级 dLbls 的显示开关（系列级 labelOpts 优先） */
  labelOpts?: ChartLabelOptions;
  /** 图表级标签字体样式（来自 dLbls 的 txPr） */
  dataLabelStyle?: ChartLabelStyle;
  /** 解析期间的降级提示（chart.type / chart.data），由调用插件转成 warn 事件 */
  issues?: ChartIssue[];
}

export interface ChartParseOptions {
  /** 主题色映射（dk1/lt1/dk2/lt2/accent1..6/hlink/folHlink/tx1/bg1 等），覆盖 Office 默认主题 */
  themeColors?: Record<string, string>;
}

/** Office 默认主题色（无主题时使用） */
export const DEFAULT_THEME_COLORS: Record<string, string> = {
  dk1: "000000",
  lt1: "FFFFFF",
  dk2: "44546A",
  lt2: "E7E6E6",
  accent1: "4472C4",
  accent2: "ED7D31",
  accent3: "A5A5A5",
  accent4: "FFC000",
  accent5: "5B9BD5",
  accent6: "70AD47",
  hlink: "0563C1",
  folHlink: "954F72",
  tx1: "000000",
  bg1: "FFFFFF",
  tx2: "44546A",
  bg2: "E7E6E6"
};

const PRESET_COLORS: Record<string, string> = {
  black: "000000",
  white: "FFFFFF",
  red: "FF0000",
  green: "008000",
  blue: "0000FF",
  yellow: "FFFF00",
  gray: "808080",
  grey: "808080",
  orange: "FFA500",
  purple: "800080",
  cyan: "00FFFF",
  magenta: "FF00FF",
  silver: "C0C0C0",
  navy: "000080",
  teal: "008080",
  lime: "00FF00",
  maroon: "800000",
  olive: "808000"
};

const CHART_TYPES: Record<string, { kind: ChartKind; is3d?: boolean }> = {
  barChart: { kind: "bar" },
  bar3DChart: { kind: "bar", is3d: true },
  lineChart: { kind: "line" },
  line3DChart: { kind: "line", is3d: true },
  areaChart: { kind: "area" },
  area3DChart: { kind: "area", is3d: true },
  pieChart: { kind: "pie" },
  pie3DChart: { kind: "pie", is3d: true },
  ofPieChart: { kind: "pie" },
  doughnutChart: { kind: "doughnut" },
  scatterChart: { kind: "scatter" },
  bubbleChart: { kind: "scatter" }
};

function findDeepLocal(el: XmlElement, local: string): XmlElement | undefined {
  if (el.local === local) return el;
  for (const c of el.children) {
    const hit = findDeepLocal(c, local);
    if (hit) return hit;
  }
  return undefined;
}

/** 解析 DrawingML 颜色元素（srgbClr / schemeClr / scrgbClr / sysClr / prstClr + 亮度/明暗变换），返回 6 位 hex */
function parseColorElement(el: XmlElement, theme: Record<string, string>): string | undefined {
  const val = el.attr("val") ?? el.attr("lastClr");
  let base: Rgb | null = null;
  switch (el.local) {
    case "srgbClr":
    case "sysClr":
      base = hexToRgb(val);
      break;
    case "scrgbClr": {
      const r = parseFloat(el.attr("r") ?? "0");
      const g = parseFloat(el.attr("g") ?? "0");
      const b = parseFloat(el.attr("b") ?? "0");
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        base = { r: (r / 100000) * 255, g: (g / 100000) * 255, b: (b / 100000) * 255 };
      }
      break;
    }
    case "schemeClr":
      base = hexToRgb(theme[val ?? ""] ?? DEFAULT_THEME_COLORS[val ?? ""]);
      break;
    case "prstClr":
      base = hexToRgb(PRESET_COLORS[(val ?? "").toLowerCase()]);
      break;
    default:
      break;
  }
  if (!base) return undefined;
  const t: DrawingTransforms = {};
  for (const m of el.children) {
    const n = parseInt(m.attr("val") ?? "", 10);
    if (!Number.isFinite(n)) continue;
    if (m.local === "lumMod") t.lumMod = n / 100000;
    else if (m.local === "lumOff") t.lumOff = n / 100000;
    else if (m.local === "tint") t.tint = n / 100000;
    else if (m.local === "shade") t.shade = n / 100000;
  }
  return rgbToHex(applyDrawingTransforms(base, t));
}

/** 从 solidFill（或直接色元素）解析颜色 */
function parseFillColor(fill: XmlElement | undefined, theme: Record<string, string>): string | undefined {
  if (!fill) return undefined;
  if (fill.local.endsWith("Clr")) return parseColorElement(fill, theme);
  for (const c of fill.children) {
    if (c.local.endsWith("Clr")) {
      const col = parseColorElement(c, theme);
      if (col) return col;
    }
  }
  return undefined;
}

function parseSpPrColor(spPr: XmlElement | undefined, theme: Record<string, string>, preferLine: boolean): string | undefined {
  if (!spPr) return undefined;
  const fill = parseFillColor(spPr.find("solidFill"), theme);
  const line = parseFillColor(spPr.find("ln")?.find("solidFill"), theme);
  return preferLine ? (line ?? fill) : (fill ?? line);
}

interface NumCacheResult {
  values: (number | null)[];
  f?: string;
  formatCode?: string;
}

function readNumCache(cache: XmlElement | undefined): (number | null)[] {
  if (!cache) return [];
  const ptNodes = cache.findAll("pt");
  let len = 0;
  const count = parseInt(cache.find("ptCount")?.attr("val") ?? "", 10);
  if (Number.isFinite(count) && count > 0) len = count;
  for (const p of ptNodes) {
    const idx = parseInt(p.attr("idx") ?? "", 10);
    if (Number.isFinite(idx) && idx + 1 > len) len = idx + 1;
  }
  const out: (number | null)[] = new Array<number | null>(len).fill(null);
  for (const p of ptNodes) {
    const idx = parseInt(p.attr("idx") ?? "", 10);
    if (!Number.isFinite(idx) || idx < 0 || idx >= len) continue;
    const raw = p.find("v")?.text;
    const n = raw !== undefined && raw !== "" ? parseFloat(raw) : NaN;
    out[idx] = Number.isFinite(n) ? n : null;
  }
  return out;
}

function readNumRef(container: XmlElement | undefined): NumCacheResult | undefined {
  if (!container) return undefined;
  const numRef = container.find("numRef");
  const cache = numRef?.find("numCache") ?? container.find("numLit") ?? container.find("numData");
  const f = numRef?.find("f")?.text?.trim() || undefined;
  if (!cache) return f ? { values: [], f } : undefined;
  const formatCode = cache.find("formatCode")?.text?.trim() || undefined;
  const res: NumCacheResult = { values: readNumCache(cache), f };
  if (formatCode && formatCode.toLowerCase() !== "general") res.formatCode = formatCode;
  return res;
}

function readStrCache(cache: XmlElement | undefined): (string | null)[] {
  if (!cache) return [];
  const ptNodes = cache.findAll("pt");
  let len = 0;
  const count = parseInt(cache.find("ptCount")?.attr("val") ?? "", 10);
  if (Number.isFinite(count) && count > 0) len = count;
  for (const p of ptNodes) {
    const idx = parseInt(p.attr("idx") ?? "", 10);
    if (Number.isFinite(idx) && idx + 1 > len) len = idx + 1;
  }
  const out: (string | null)[] = new Array<string | null>(len).fill(null);
  for (const p of ptNodes) {
    const idx = parseInt(p.attr("idx") ?? "", 10);
    if (!Number.isFinite(idx) || idx < 0 || idx >= len) continue;
    const v = p.find("v")?.text;
    out[idx] = v !== undefined ? v : null;
  }
  return out;
}

interface StrCacheResult {
  values: (string | null)[];
  f?: string;
}

function readStrRef(container: XmlElement | undefined): StrCacheResult | undefined {
  if (!container) return undefined;
  const strRef = container.find("strRef");
  const f = strRef?.find("f")?.text?.trim() || undefined;
  let cache: XmlElement | undefined = strRef?.find("strCache") ?? container.find("strLit");
  if (!cache) {
    const multi = container.find("multiLvlStrCache");
    if (multi) {
      const lvl = multi.find("lvl");
      cache = lvl?.find("strCache") ?? lvl ?? multi;
    }
  }
  if (!cache) return f ? { values: [], f } : undefined;
  return { values: readStrCache(cache), f };
}

function hasStrRef(container: XmlElement): boolean {
  return !!(container.find("strRef") || container.find("strLit") || container.find("multiLvlStrCache"));
}

function formatCategoryNumber(v: number): string {
  if (!Number.isFinite(v)) return "";
  if (Number.isInteger(v)) return String(v);
  return String(parseFloat(v.toPrecision(10)));
}

interface CatResult {
  cats: (string | null)[];
  f?: string;
}

function readCats(container: XmlElement | undefined): CatResult | undefined {
  if (!container) return undefined;
  if (hasStrRef(container)) {
    const s = readStrRef(container);
    if (s) return { cats: s.values, f: s.f };
  }
  const n = readNumRef(container);
  if (n) return { cats: n.values.map(v => (v === null ? null : formatCategoryNumber(v))), f: n.f };
  return undefined;
}

function collectDescText(el: XmlElement, local: string, out: string[]): void {
  for (const c of el.children) {
    if (c.local === local) out.push(c.text);
    collectDescText(c, local, out);
  }
}

/** 解析标题文本：优先富文本段落（a:p 逐段），否则取 v 文本 */
function parseTitleText(el: XmlElement | undefined): string | undefined {
  if (!el) return undefined;
  if (el.find("delete")?.attr("val") === "1") return undefined;
  const paras: string[] = [];
  const walk = (node: XmlElement): void => {
    for (const c of node.children) {
      if (c.local === "p") {
        const buf: string[] = [];
        collectDescText(c, "t", buf);
        paras.push(buf.join(""));
      } else if (c.local === "v" || c.local === "tx") {
        if (c.local === "v") paras.push(c.text);
        else walk(c);
      } else if (c.local !== "t") {
        walk(c);
      }
    }
  };
  walk(el);
  const text = paras.map(s => s.trim()).filter(Boolean).join(" ");
  return text || undefined;
}

function parseDataLabels(owner: XmlElement | undefined): boolean | undefined {
  const dl = owner?.find("dLbls");
  if (!dl) return undefined;
  const del = dl.find("delete")?.attr("val");
  if (del === "1" || del === "true") return false;
  const on = (k: string): boolean => {
    const v = dl.find(k)?.attr("val");
    return v === "1" || v === "true";
  };
  const off = (k: string): boolean => {
    const v = dl.find(k)?.attr("val");
    return v === "0" || v === "false";
  };
  const anyOn = ["showVal", "showCatName", "showPercent", "showSerName", "showLegendKey", "showBubbleSize"].some(on);
  if (anyOn) return true;
  // 存在逐点自定义文本标签（c:dLbl/c:tx）时同样视为开启了数据标签
  if (dl.findAll("dLbl").some(d => !!d.find("tx"))) return true;
  if (off("showVal")) return false;
  return true;
}

/** 解析 txPr 内的默认文字样式（a:defRPr 的 sz / b / solidFill） */
function parseTxPrStyle(txPr: XmlElement | undefined, theme: Record<string, string>): ChartLabelStyle | undefined {
  if (!txPr) return undefined;
  const defRPr =
    txPr.find("p")?.find("pPr")?.find("defRPr") ??
    txPr.find("defRPr") ??
    findDeepLocal(txPr, "defRPr");
  if (!defRPr) return undefined;
  const out: ChartLabelStyle = {};
  const sz = parseFloat(defRPr.attr("sz") ?? "");
  if (Number.isFinite(sz) && sz > 0) out.sizePt = sz / 100;
  const b = defRPr.attr("b");
  if (b === "1" || b === "true") out.bold = true;
  else if (b === "0" || b === "false") out.bold = false;
  const col = parseFillColor(defRPr.find("solidFill"), theme);
  if (col) out.color = col;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** 解析 c:dLbls 的显示开关、文字样式与引导线颜色 */
function parseLabelOpts(dLbls: XmlElement, theme: Record<string, string>): ChartLabelOptions | undefined {
  const out: ChartLabelOptions = {};
  const flags: [string, "showVal" | "showCatName" | "showSerName" | "showPercent" | "showLegendKey" | "showLeaderLines"][] = [
    ["showVal", "showVal"],
    ["showCatName", "showCatName"],
    ["showSerName", "showSerName"],
    ["showPercent", "showPercent"],
    ["showLegendKey", "showLegendKey"],
    ["showLeaderLines", "showLeaderLines"]
  ];
  for (const [tag, key] of flags) {
    const v = dLbls.find(tag)?.attr("val");
    if (v === "1" || v === "true") out[key] = true;
    else if (v === "0" || v === "false") out[key] = false;
  }
  const pos = dLbls.find("dLblPos")?.attr("val");
  if (pos) out.position = pos;
  const style = parseTxPrStyle(dLbls.find("txPr"), theme);
  if (style) {
    if (style.sizePt !== undefined) out.sizePt = style.sizePt;
    if (style.color) out.color = style.color;
    if (style.bold !== undefined) out.bold = style.bold;
  }
  const leader = findDeepLocal(dLbls, "leaderLines");
  const leaderColor = parseSpPrColor(leader?.find("spPr"), theme, true);
  if (leaderColor) out.leaderLineColor = leaderColor;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** 解析 c:dLbls 下的逐个 c:dLbl 自定义文本与样式 */
function parsePointLabels(dLbls: XmlElement, theme: Record<string, string>): Record<number, ChartDataLabel> | undefined {
  let out: Record<number, ChartDataLabel> | undefined;
  for (const dl of dLbls.findAll("dLbl")) {
    const idx = parseInt(dl.find("idx")?.attr("val") ?? "", 10);
    if (!Number.isFinite(idx) || idx < 0) continue;
    const lbl: ChartDataLabel = {};
    const tx = dl.find("tx");
    if (tx) {
      const rich = tx.find("rich");
      if (rich) {
        const paras: string[] = [];
        for (const p of rich.findAll("p")) {
          const buf: string[] = [];
          collectDescText(p, "t", buf);
          paras.push(buf.join(""));
        }
        const text = paras.filter(s => s.trim().length > 0).join("\n");
        if (text) lbl.text = text;
        const rPrEl = findDeepLocal(rich, "rPr");
        const rsz = parseFloat(rPrEl?.attr("sz") ?? "");
        if (Number.isFinite(rsz) && rsz > 0) lbl.sizePt = rsz / 100;
        const rb = rPrEl?.attr("b");
        if (rb === "1" || rb === "true") lbl.bold = true;
        else if (rb === "0" || rb === "false") lbl.bold = false;
      }
      if (!lbl.text) {
        const sref = readStrRef(tx);
        const first = sref?.values.find(v => v != null && v !== "");
        if (first) lbl.text = first;
      }
    }
    const style = parseTxPrStyle(dl.find("txPr"), theme);
    if (style) {
      if (style.sizePt !== undefined) lbl.sizePt = style.sizePt;
      if (style.color) lbl.color = style.color;
      if (style.bold !== undefined) lbl.bold = style.bold;
    }
    const pos = dl.find("dLblPos")?.attr("val");
    if (pos) lbl.position = pos;
    if (Object.keys(lbl).length > 0) {
      if (!out) out = {};
      out[idx] = lbl;
    }
  }
  return out;
}

function clampNum(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * 解析 c:chart/c:view3D 的 3D 视角参数（缺省按 Excel 默认值）。
 * gapDepth / gapWidth 在规范中属于 c:bar3DChart，这里一并读入（缺省 150）。
 */
function parseView3D(chartEl: XmlElement, plotEl: XmlElement): NonNullable<ChartSpec["view3D"]> {
  const viewEl = chartEl.find("view3D");
  const read = (local: string, def: number, lo: number, hi: number): number => {
    const raw = viewEl?.find(local)?.attr("val");
    const n = raw !== undefined && raw !== "" ? parseFloat(raw) : NaN;
    return Number.isFinite(n) ? clampNum(n, lo, hi) : def;
  };
  const readPlot = (local: string, def: number, lo: number, hi: number): number => {
    const raw = plotEl.local === "bar3DChart" ? plotEl.find(local)?.attr("val") : undefined;
    const n = raw !== undefined && raw !== "" ? parseFloat(raw) : NaN;
    return Number.isFinite(n) ? clampNum(n, lo, hi) : def;
  };
  return {
    rotX: read("rotX", 15, -90, 90),
    rotY: read("rotY", 20, 0, 360),
    depthPercent: read("depthPercent", 100, 20, 2000),
    gapDepth: readPlot("gapDepth", 150, 0, 500),
    perspective: read("perspective", 30, 0, 240),
    hPercent: read("hPercent", 100, 5, 500),
    gapWidth: readPlot("gapWidth", 150, 0, 500)
  };
}

function parseAxis(el: XmlElement, theme: Record<string, string>): ChartAxisSpec {
  const out: ChartAxisSpec = {};
  const title = parseTitleText(el.find("title"));
  if (title) out.title = title;
  out.visible = el.find("delete")?.attr("val") !== "1";
  const fmt = el.find("numFmt")?.attr("formatCode");
  if (fmt && fmt.toLowerCase() !== "general") out.numFmt = fmt;
  const scaling = el.find("scaling");
  if (scaling) {
    const min = parseFloat(scaling.find("min")?.attr("val") ?? "");
    if (Number.isFinite(min)) out.min = min;
    const max = parseFloat(scaling.find("max")?.attr("val") ?? "");
    if (Number.isFinite(max)) out.max = max;
    if (scaling.find("orientation")?.attr("val") === "maxMin") out.reverse = true;
  }
  const majorUnit = parseFloat(el.find("majorUnit")?.attr("val") ?? "");
  if (Number.isFinite(majorUnit) && majorUnit > 0) out.majorUnit = majorUnit;
  const style = parseTxPrStyle(el.find("txPr"), theme);
  if (style) out.style = style;
  const axLn = el.find("spPr")?.find("ln");
  if (axLn) {
    if (axLn.find("noFill")) out.noLine = true;
    else {
      const axColor = parseFillColor(axLn.find("solidFill"), theme);
      if (axColor) out.lineColor = axColor;
      const axW = parseFloat(axLn.attr("w") ?? "");
      if (Number.isFinite(axW) && axW > 0) out.lineWidthPx = Math.max(0.5, axW / 9525);
    }
  }
  const majorGrid = el.find("majorGridlines");
  out.gridlines = !!majorGrid;
  if (majorGrid) {
    const gridLn = majorGrid.find("spPr")?.find("ln");
    if (gridLn) {
      if (gridLn.find("noFill")) out.gridlines = false;
      else {
        const gridColor = parseFillColor(gridLn.find("solidFill"), theme);
        if (gridColor) out.gridColor = gridColor;
        const gridW = parseFloat(gridLn.attr("w") ?? "");
        if (Number.isFinite(gridW) && gridW > 0) out.gridWidthPx = Math.max(0.5, gridW / 9525);
      }
    }
  }
  return out;
}

function parseLegend(chartEl: XmlElement, theme: Record<string, string>): ChartLegendSpec | undefined {
  const legendEl = chartEl.find("legend");
  if (!legendEl) return undefined;
  const visible = legendEl.find("delete")?.attr("val") !== "1";
  const rawPos = legendEl.find("legendPos")?.attr("val");
  const position: ChartLegendSpec["position"] =
    rawPos === "b" || rawPos === "t" || rawPos === "l" || rawPos === "r" || rawPos === "tr" ? rawPos : "r";
  const out: ChartLegendSpec = { position, visible };
  const style = parseTxPrStyle(legendEl.find("txPr"), theme);
  if (style?.sizePt !== undefined) out.sizePt = style.sizePt;
  if (style?.color) out.color = style.color;
  return out;
}

function parseSeries(
  s: XmlElement,
  kind: ChartKind,
  theme: Record<string, string>,
  preferLine: boolean
): ChartSeries {
  const ser: ChartSeries = { values: [] };
  const ref: ChartSeriesRef = {};

  // 系列名
  const txEl = s.find("tx");
  if (txEl) {
    if (hasStrRef(txEl)) {
      const nameStr = readStrRef(txEl);
      const first = nameStr?.values.find(v => v != null && v !== "");
      if (first) ser.name = first;
      if (nameStr?.f) ref.nameF = nameStr.f;
    }
    if (!ser.name) {
      const v = txEl.find("v")?.text ?? txEl.find("strRef")?.find("strCache")?.find("pt")?.find("v")?.text;
      if (v) ser.name = v;
    }
  }

  // 类别 / X 值 / 数值
  if (kind === "scatter") {
    const xInfo = readNumRef(s.find("xVal"));
    if (xInfo) {
      ser.x = xInfo.values;
      if (xInfo.f) ref.xF = xInfo.f;
    }
    const yInfo = readNumRef(s.find("yVal"));
    if (yInfo) {
      ser.values = yInfo.values;
      if (yInfo.f) ref.valF = yInfo.f;
      if (yInfo.formatCode) ser.numFmt = yInfo.formatCode;
    }
  } else {
    const catsInfo = readCats(s.find("cat"));
    if (catsInfo) {
      ser.cats = catsInfo.cats;
      if (catsInfo.f) ref.catF = catsInfo.f;
    }
    const valInfo = readNumRef(s.find("val"));
    if (valInfo) {
      ser.values = valInfo.values;
      if (valInfo.f) ref.valF = valInfo.f;
      if (valInfo.formatCode) ser.numFmt = valInfo.formatCode;
    }
  }
  const numFmtAttr = s.find("numFmt")?.attr("formatCode");
  if (numFmtAttr && numFmtAttr.toLowerCase() !== "general") ser.numFmt = numFmtAttr;

  // 颜色
  const spPr = s.find("spPr");
  const col = parseSpPrColor(spPr, theme, preferLine);
  if (col) ser.color = col;
  const lnW = parseFloat(spPr?.find("ln")?.attr("w") ?? "");
  if (Number.isFinite(lnW) && lnW > 0) ser.lineWidthPx = Math.max(0.5, Math.min(12, lnW / 9525));

  // 逐点颜色
  for (const dp of s.findAll("dPt")) {
    const idx = parseInt(dp.find("idx")?.attr("val") ?? "", 10);
    if (!Number.isFinite(idx) || idx < 0) continue;
    const c = parseSpPrColor(dp.find("spPr"), theme, false);
    if (c) {
      if (!ser.pointColors) ser.pointColors = {};
      ser.pointColors[idx] = c;
    }
  }

  // 数据标签（系列级）
  const dl = parseDataLabels(s);
  if (dl !== undefined) ser.dataLabels = dl;
  const dLblsEl = s.find("dLbls");
  if (dLblsEl) {
    const opts = parseLabelOpts(dLblsEl, theme);
    if (opts) ser.labelOpts = opts;
    const pointLabels = parsePointLabels(dLblsEl, theme);
    if (pointLabels) ser.pointLabels = pointLabels;
  }

  // 平滑 / 连线标记（c:smooth）
  const smoothVal = s.find("smooth")?.attr("val");
  if (smoothVal === "1" || smoothVal === "true") ser.smooth = true;

  // 数据标记（c:marker：symbol="none" 不显示标记，size 单位 pt）
  const markerEl = s.find("marker");
  if (markerEl) {
    const sym = markerEl.find("symbol")?.attr("val");
    if (sym) ser.marker = sym;
    const msz = parseFloat(markerEl.find("size")?.attr("val") ?? "");
    if (Number.isFinite(msz) && msz > 0) ser.markerSize = msz;
  }

  if (ref.nameF || ref.catF || ref.valF || ref.xF) ser.ref = ref;
  return ser;
}

/**
 * 解析 DrawingML ChartSpace（c:chartSpace）→ ChartSpec。
 * - 支持 bar / line / pie / doughnut / area / scatter；3D 类型保留 is3d 与 view3D，由绘制层按 3D 投影绘制
 * - 未知图表类型返回 kind="unknown" 并给出 chart.type；无数据给出 chart.data
 * - 保留系列引用公式（ref），缓存缺失时可由插件回填
 */
export function parseChartSpace(input: string | XmlElement, opts: ChartParseOptions = {}): ChartSpec {
  const root = typeof input === "string" ? parseXml(input) : input;
  const theme: Record<string, string> = { ...DEFAULT_THEME_COLORS, ...(opts.themeColors ?? {}) };
  const issues: ChartIssue[] = [];
  const palette = [
    theme.accent1,
    theme.accent2,
    theme.accent3,
    theme.accent4,
    theme.accent5,
    theme.accent6
  ].filter((c): c is string => typeof c === "string" && c.length > 0);

  const chartEl = root.local === "chart" ? root : root.find("chart") ?? findDeepLocal(root, "chart");
  if (!chartEl) {
    return { kind: "unknown", series: [], issues: [{ code: "chart.data", message: "图表缺少 c:chart 定义" }] };
  }
  const plotArea = chartEl.find("plotArea");
  if (!plotArea) {
    return { kind: "unknown", series: [], issues: [{ code: "chart.data", message: "图表缺少 c:plotArea 定义" }] };
  }

  const chartNodes = plotArea.children.filter(c => /Chart$/.test(c.local));
  let plotEl: XmlElement | undefined;
  for (const c of chartNodes) {
    if (CHART_TYPES[c.local]) {
      plotEl = c;
      break;
    }
  }
  if (!plotEl) plotEl = chartNodes[0];
  if (!plotEl) {
    return { kind: "unknown", series: [], issues: [{ code: "chart.data", message: "图表缺少绘图类型定义" }] };
  }

  const rawType = plotEl.local;
  const typeInfo = CHART_TYPES[rawType];
  const kind: ChartKind = typeInfo ? typeInfo.kind : "unknown";

  const spec: ChartSpec = { kind, rawType, series: [] };
  if (typeInfo?.is3d) {
    spec.is3d = true;
    spec.view3D = parseView3D(chartEl, plotEl);
  }
  if (palette.length > 0) spec.palette = palette;

  // chartSpace 外框：背景填充与边框线
  const rootSpPr = root.local === "chartSpace" ? root.find("spPr") : undefined;
  if (rootSpPr) {
    const fill = parseFillColor(rootSpPr.find("solidFill"), theme);
    if (fill) spec.background = "#" + fill.toLowerCase();
    const ln = rootSpPr.find("ln");
    if (ln) {
      const lineCol = ln.find("noFill") ? undefined : parseFillColor(ln.find("solidFill"), theme);
      if (lineCol) {
        const wEmu = parseFloat(ln.attr("w") ?? "");
        const widthPx = Number.isFinite(wEmu) && wEmu > 0 ? Math.max(0.5, wEmu / 9525) : 1;
        spec.border = { color: lineCol, widthPx };
      }
    }
  }

  // 绘图区手动布局（layoutTarget=inner，edge 模式：x/y/w/h 为相对图表宽高的 0~1 比例）
  const manual = plotArea.find("layout")?.find("manualLayout");
  if (manual) {
    const target = manual.find("layoutTarget")?.attr("val");
    if (!target || target === "inner") {
      const num = (k: string): number => parseFloat(manual.find(k)?.attr("val") ?? "");
      const x = num("x");
      const y = num("y");
      const w = num("w");
      const h = num("h");
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
        spec.plotLayout = {
          x: clampNum(x, 0, 1),
          y: clampNum(y, 0, 1),
          w: clampNum(w, 0.05, 1),
          h: clampNum(h, 0.05, 1)
        };
      }
    }
  }

  const title = parseTitleText(chartEl.find("title"));
  if (title) spec.title = title;

  if (plotEl.local === "barChart" || plotEl.local === "bar3DChart") {
    spec.barDir = plotEl.find("barDir")?.attr("val") === "bar" ? "bar" : "col";
  }
  const groupingRaw = plotEl.find("grouping")?.attr("val");
  if (groupingRaw === "clustered" || groupingRaw === "stacked" || groupingRaw === "percentStacked" || groupingRaw === "standard") {
    spec.grouping = groupingRaw;
  } else if (kind === "line" || kind === "area") {
    spec.grouping = "standard";
  } else if (kind === "bar") {
    spec.grouping = "clustered";
  }
  if (plotEl.local === "doughnutChart") {
    const hole = parseFloat(plotEl.find("holeSize")?.attr("val") ?? "");
    spec.holeSize = Number.isFinite(hole) ? Math.max(10, Math.min(90, hole)) : 50;
  }
  const firstAng = parseFloat(plotEl.find("firstSliceAng")?.attr("val") ?? "");
  if (Number.isFinite(firstAng)) spec.firstSliceAng = clampNum(firstAng, 0, 360);

  const chartLevelLabels = parseDataLabels(chartEl);
  if (chartLevelLabels !== undefined) spec.dataLabels = chartLevelLabels;
  else {
    const plotLabels = parseDataLabels(plotEl);
    if (plotLabels !== undefined) spec.dataLabels = plotLabels;
  }
  // 图表级 / 绘图类型级 dLbls 的开关与文字样式（系列级 labelOpts 优先）
  const chartDL = chartEl.find("dLbls");
  const plotDL = plotEl.find("dLbls");
  const chartLabelOpts = chartDL ? parseLabelOpts(chartDL, theme) : undefined;
  const plotLabelOpts = plotDL ? parseLabelOpts(plotDL, theme) : undefined;
  if (chartLabelOpts || plotLabelOpts) {
    spec.labelOpts = { ...(plotLabelOpts ?? {}), ...(chartLabelOpts ?? {}) };
  }
  const styleSrc = chartLabelOpts ?? plotLabelOpts;
  if (styleSrc && (styleSrc.sizePt !== undefined || styleSrc.color || styleSrc.bold !== undefined)) {
    const st: ChartLabelStyle = {};
    if (styleSrc.sizePt !== undefined) st.sizePt = styleSrc.sizePt;
    if (styleSrc.color) st.color = styleSrc.color;
    if (styleSrc.bold !== undefined) st.bold = styleSrc.bold;
    spec.dataLabelStyle = st;
  }

  // 系列
  const preferLine = kind === "line" || kind === "scatter";
  for (const s of plotEl.findAll("ser")) {
    const ser = parseSeries(s, kind, theme, preferLine);
    // line / scatter 的标记配色优先 spPr（标记在 marker/spPr）；没取到 spPr 时保留未定义由色板补齐
    if (kind === "line" && !ser.color) {
      const mkColor = parseSpPrColor(s.find("marker")?.find("spPr"), theme, false);
      if (mkColor) ser.color = mkColor;
    }
    spec.series.push(ser);
  }
  const firstCats = spec.series.find(s => s.cats && s.cats.length > 0)?.cats;
  if (firstCats) spec.cats = firstCats;

  // 轴
  const axisNodes = plotArea.children.filter(c => c.local === "catAx" || c.local === "dateAx" || c.local === "serAx" || c.local === "valAx");
  for (const a of axisNodes) {
    const parsed = parseAxis(a, theme);
    const pos = a.find("axPos")?.attr("val");
    if (pos === "l" || pos === "r") {
      if (!spec.yAxis) spec.yAxis = parsed;
    } else if (pos === "b" || pos === "t") {
      if (!spec.xAxis) spec.xAxis = parsed;
    } else if (a.local === "valAx") {
      if (!spec.yAxis) spec.yAxis = parsed;
      else if (!spec.xAxis) spec.xAxis = parsed;
    } else if (!spec.xAxis) {
      spec.xAxis = parsed;
    }
  }

  const legend = parseLegend(chartEl, theme);
  if (legend) spec.legend = legend;

  // 降级提示
  if (kind === "unknown") {
    issues.push({ code: "chart.type", message: `暂不支持的图表类型：${rawType}，已按占位展示`, detail: rawType });
  } else {
    const hasData = spec.series.some(ser => ser.values.some(v => v !== null && Number.isFinite(v)));
    const hasRefs = spec.series.some(ser => ser.ref && Object.keys(ser.ref).length > 0);
    if (spec.series.length === 0 || (!hasData && !hasRefs)) {
      issues.push({ code: "chart.data", message: "图表缺少可用的系列数据" });
    }
  }
  if (issues.length > 0) spec.issues = issues;
  return spec;
}

/** 内部工具：供插件补数据后清理 issues 用（非必需，但避免重复导致告警残留） */
export function clearChartIssue(spec: ChartSpec, code: string): void {
  if (!spec.issues) return;
  spec.issues = spec.issues.filter(i => i.code !== code);
  if (spec.issues.length === 0) delete spec.issues;
}
