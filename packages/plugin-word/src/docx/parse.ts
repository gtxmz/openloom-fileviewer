/**
 * DOCX 解析器：ZipArchive → DocDocument（流式块模型）
 *
 * 覆盖：document.xml 段落 / run / 表格 / 多节与页面设置（节类型、分栏、首页与奇偶页眉眉脚）、
 * styles 继承链（docDefaults → 段落样式 → 字符样式 → 直接格式）、numbering 自动编号、
 * w:drawing（DrawingML 图片 / 浮动定位与绕排 / 文本框 / 图表 / SmartArt）与 w:pict（VML 图片与文本框）、
 * 外链图片、脚注尾注（footnotes.xml / endnotes.xml）、超链接、表格逐格边框与对角线、主题色与 tint/shade。
 * 图表经 word/charts/chartN.xml 解析为 ChartSpec（含 chartStyle/chartColorStyle 部件）；SmartArt 经
 * word/diagrams 的 drawingN.xml（或 dataN.xml 回退）生成形状列表。
 * 图片按字节魔数识别（PNG/JPEG/GIF/BMP/WebP/TIFF/SVG/EMF/WMF）写入 assets，EMF/WMF 元文件与 TIFF
 * 由渲染层栅格化后展示；嵌入对象（w:object / DrawingML OLE）优先取内嵌预览图（VML imagedata 或
 * p:oleObj/p:pic 的 blip），无可用预览才降级为占位（可带 ProgID）并 warn，不抛出。
 */
import {
  OpenLoomFileViewerError,
  ZipArchive,
  parseXml,
  parseChartSpace,
  twipToPx,
  emuToPx,
  ptToPx,
  cmToPx,
  mmToPx,
  inchToPx,
  eighthPtToPx,
  parseNum,
  hexToRgb,
  rgbToHex,
  applyTintShade,
  applyDrawingTransforms,
  type DrawingTransforms,
  guessImageMimeByName,
  sniffImageMime,
  type ChartSpec,
  type LazyAssetRef,
  type ParseContext,
  type XmlElement
} from "@open-loom.com/fileviewer-core";
import { parseDocDiagramShapes } from "./diagram";
import {
  formatNumberValue,
  nextListMarker,
  type NumLevelDef,
  type NumScheme
} from "../numbering";
import {
  DEFAULT_PAGE,
  type DocAlign,
  type DocAsset,
  type DocBlock,
  type DocBorder,
  type DocCellBorders,
  type DocChart,
  type DocColumns,
  type DocDiagram,
  type DocDocument,
  type DocFloat,
  type DocFloatTable,
  type DocHeaderFooter,
  type DocListInfo,
  type DocNote,
  type DocParaFrame,
  type DocParagraph,
  type DocRun,
  type DocSection,
  type DocTable,
  type DocTableCell,
  type DocTableRow,
  type DocTableBorders,
  type DocTabStop,
  type DocTextBox,
  type DocVLine
} from "../model";

/** 分栏符标记（run.text 内嵌字符，layout 识别后换栏/换页） */
const COLUMN_BREAK_CHAR = "\u000b";

/* ============================ 内部类型 ============================ */

interface RunProps {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  sizePt?: number;
  color?: string;
  highlight?: string;
  font?: string;
  fontCjk?: string;
  baseline?: "super" | "sub";
  charScalePct?: number;
  letterSpacingTwips?: number;
  vertOffsetPt?: number;
  charStyle?: string;
}

interface ParaProps {
  align?: DocAlign;
  marginLeftPx?: number;
  marginRightPx?: number;
  firstLinePx?: number;
  spaceBeforePt?: number;
  spaceAfterPt?: number;
  /** beforeLines/afterLines（单位 1/100 行，基于文档网格行距；存在时优先于 before/after） */
  beforeLines?: number;
  afterLines?: number;
  /** 自动段前间距（w:beforeAutospacing）：非列表上下文由 Word 按自动间距生效 */
  beforeAutoSpacing?: boolean;
  afterAutoSpacing?: boolean;
  lineSpacing?: number;
  lineSpacingPt?: number;
  borderTop?: DocBorder;
  borderBottom?: DocBorder;
  borderLeft?: DocBorder;
  borderRight?: DocBorder;
  shading?: string;
  pageBreakBefore?: boolean;
  keepNext?: boolean;
  keepLines?: boolean;
  widowControl?: boolean;
  snapToGrid?: boolean;
  numId?: string;
  ilvl?: number;
  tabs?: DocTabStop[];
  frame?: DocParaFrame;
}

interface StyleDef {
  type: string;
  name?: string;
  basedOn?: string;
  run: RunProps;
  para: ParaProps;
}

interface TableStyleProps {
  borders?: DocTableBorders;
  cellMarginPx?: number;
  cellMarginTopPx?: number;
  cellMarginBottomPx?: number;
}

interface Styles {
  defaultRun: RunProps;
  defaultPara: ParaProps;
  para: Map<string, StyleDef>;
  defaultParaStyle?: StyleDef;
  table: Map<string, TableStyleProps>;
}

interface Rel {
  target: string;
  type: string;
  external: boolean;
}

type HfRefKind = "default" | "first" | "even";

interface SectSetup {
  pageWidthPx: number;
  pageHeightPx: number;
  marginTopPx: number;
  marginRightPx: number;
  marginBottomPx: number;
  marginLeftPx: number;
  type?: "nextPage" | "continuous" | "evenPage" | "oddPage";
  titlePg?: boolean;
  facingPages?: boolean;
  gridLinePx?: number;
  columns?: DocColumns;
  headerRids: Partial<Record<HfRefKind, string>>;
  footerRids: Partial<Record<HfRefKind, string>>;
  headerDistancePx?: number;
  footerDistancePx?: number;
}

interface NoteCounters {
  n: number;
}

interface StyleCtx {
  zip: ZipArchive;
  theme: Record<string, string>;
  styles: Styles;
  numbering: NumberingState;
  numState: Map<string, (number | undefined)[]>;
  rels: Map<string, Rel>;
  assets: Record<string, DocAsset>;
  imageCounter: number;
  sections: SectSetup[];
  warnOnce: (code: string, message: string) => void;
  footnotes: Record<string, DocNote>;
  endnotes: Record<string, DocNote>;
  footnoteCounter: NoteCounters;
  endnoteCounter: NoteCounters;
  footnoteFmt: string;
  footnoteStart: number;
  endnoteFmt: string;
  endnoteStart: number;
  /** 文档网格单行高度（pt，来自 sectPr/docGrid/@linePitch），未定义时按默认字号回退 */
  gridLinePt?: number;
}

const DEFAULT_SIZE_PT = 10.5;
const DEFAULT_COLOR = "#000000";

/* ============================ 小工具 ============================ */

function mergeProps<T extends object>(base: T, over: Partial<T> | undefined): T {
  if (!over) return { ...base };
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const k of Object.keys(over)) {
    out[k] = (over as Record<string, unknown>)[k];
  }
  return out as T;
}

function numOpt(v: string | undefined): number | undefined {
  if (v === undefined || v === "") return undefined;
  const n = parseNum(v, NaN);
  return Number.isFinite(n) ? n : undefined;
}

/** 开关属性值（属性写法，如 w:beforeAutospacing="1"） */
function parseOnOffAttr(v: string | undefined): boolean | undefined {
  if (v === undefined) return undefined;
  const low = v.toLowerCase();
  if (low === "0" || low === "false" || low === "off" || low === "none") return false;
  return true;
}

/** w:b / w:i 等开关属性 */
function parseOnOff(el: XmlElement | undefined): boolean | undefined {
  if (!el) return undefined;
  const v = el.attrLocal("val");
  return v === undefined ? true : parseOnOffAttr(v);
}

const HIGHLIGHT_COLORS: Record<string, string> = {
  black: "#000000",
  blue: "#0000ff",
  cyan: "#00ffff",
  darkBlue: "#000080",
  darkCyan: "#008080",
  darkGray: "#808080",
  darkGreen: "#008000",
  darkMagenta: "#800080",
  darkRed: "#800000",
  darkYellow: "#808000",
  green: "#00ff00",
  lightGray: "#c0c0c0",
  magenta: "#ff00ff",
  none: "",
  red: "#ff0000",
  white: "#ffffff",
  yellow: "#ffff00"
};

const THEME_ALIASES: Record<string, string> = {
  text1: "dk1",
  background1: "lt1",
  text2: "dk2",
  background2: "lt2",
  dark1: "dk1",
  light1: "lt1",
  dark2: "dk2",
  light2: "lt2",
  hyperlink: "hlink",
  followedHyperlink: "folHlink",
  tx1: "dk1",
  bg1: "lt1",
  tx2: "dk2",
  bg2: "lt2"
};

function resolveThemeColor(name: string, theme: Record<string, string>): string | undefined {
  const key = THEME_ALIASES[name] ?? name;
  return theme[key];
}

/** 读取 DrawingML 颜色子元素的变换（lumMod/lumOff/tint/shade，均为十万分之一比例） */
function parseColorTransforms(el: XmlElement): DrawingTransforms | undefined {
  const out: DrawingTransforms = {};
  let any = false;
  for (const ch of el.children) {
    const val = numOpt(ch.attrLocal("val"));
    if (val === undefined) continue;
    if (ch.local === "lumMod") {
      out.lumMod = val / 100000;
      any = true;
    } else if (ch.local === "lumOff") {
      out.lumOff = val / 100000;
      any = true;
    } else if (ch.local === "tint") {
      out.tint = val / 100000;
      any = true;
    } else if (ch.local === "shade") {
      out.shade = val / 100000;
      any = true;
    }
  }
  return any ? out : undefined;
}

/** 解析 Word 颜色元素（w:color 的 val/themeColor、w:shd 的 fill/themeFill、边框的 color/themeColor） */
function parseWordColor(
  el: XmlElement,
  theme: Record<string, string>,
  attr: "val" | "fill" | "color" = "val"
): string | undefined {
  const themeName = el.attrLocal(attr === "fill" ? "themeFill" : "themeColor");
  if (themeName) {
    const base = resolveThemeColor(themeName, theme);
    if (base) {
      const tintRaw = el.attrLocal(attr === "fill" ? "themeFillTint" : "themeTint");
      const shadeRaw = el.attrLocal(attr === "fill" ? "themeFillShade" : "themeShade");
      const rgb = hexToRgb(base);
      if (rgb) {
        const tint = tintRaw ? parseInt(tintRaw, 16) / 255 : undefined;
        const shade = shadeRaw ? parseInt(shadeRaw, 16) / 255 : undefined;
        if (Number.isFinite(tint) || Number.isFinite(shade)) {
          const mixed = applyTintShade(rgb, tint ?? null, shade ?? null);
          return "#" + rgbToHex(mixed).toLowerCase();
        }
        return base;
      }
      return base;
    }
  }
  const val = el.attrLocal(attr);
  if (!val || val === "auto" || !/^[0-9a-fA-F]{6}$/.test(val)) return undefined;
  return "#" + val.toLowerCase();
}

function mapJc(val: string): DocAlign | undefined {
  switch (val) {
    case "left":
    case "start":
      return "left";
    case "center":
      return "center";
    case "right":
    case "end":
      return "right";
    case "both":
    case "distribute":
    case "thaiDistribute":
    case "lowKashida":
    case "mediumKashida":
    case "highKashida":
      return "justify";
    default:
      return undefined;
  }
}

/* ============================ 主题 ============================ */

function parseTheme(xml: XmlElement | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  const scheme = xml?.path("themeElements", "clrScheme");
  if (!scheme) return out;
  for (const child of scheme.children) {
    const srgb = child.find("srgbClr")?.attrLocal("val");
    const sys = child.find("sysClr");
    const val = srgb ?? sys?.attrLocal("lastClr");
    if (val && /^[0-9a-fA-F]{6}$/.test(val)) out[child.local] = "#" + val.toLowerCase();
  }
  return out;
}

/* ============================ run / paragraph 属性 ============================ */

function parseRPr(rPr: XmlElement | undefined, theme: Record<string, string>): RunProps {
  const out: RunProps = {};
  if (!rPr) return out;
  const rStyle = rPr.find("rStyle")?.attrLocal("val");
  if (rStyle) out.charStyle = rStyle;
  const b = parseOnOff(rPr.find("b"));
  if (b !== undefined) out.bold = b;
  const i = parseOnOff(rPr.find("i"));
  if (i !== undefined) out.italic = i;
  const strike = parseOnOff(rPr.find("strike"));
  if (strike !== undefined) out.strike = strike;
  const u = rPr.find("u");
  if (u) {
    const v = u.attrLocal("val");
    out.underline = v !== "none" && v !== "0" && v !== "false";
  }
  const sz = numOpt(rPr.find("sz")?.attrLocal("val"));
  if (sz !== undefined && sz > 0) out.sizePt = sz / 2;
  const colorEl = rPr.find("color");
  if (colorEl) {
    const c = parseWordColor(colorEl, theme, "val");
    if (c) out.color = c;
  }
  const hl = rPr.find("highlight")?.attrLocal("val");
  if (hl) {
    const c = HIGHLIGHT_COLORS[hl];
    if (c) out.highlight = c;
  }
  const shd = rPr.find("shd");
  if (shd) {
    const c = parseWordColor(shd, theme, "fill");
    if (c) out.highlight = c;
  }
  const rFonts = rPr.find("rFonts");
  if (rFonts) {
    const ascii = rFonts.attrLocal("ascii") ?? rFonts.attrLocal("hAnsi");
    if (ascii) out.font = ascii;
    const ea = rFonts.attrLocal("eastAsia");
    if (ea) out.fontCjk = ea;
  }
  const vert = rPr.find("vertAlign")?.attrLocal("val");
  if (vert === "superscript") out.baseline = "super";
  else if (vert === "subscript") out.baseline = "sub";
  const charScale = numOpt(rPr.find("w")?.attrLocal("val"));
  if (charScale !== undefined && charScale > 0) out.charScalePct = charScale;
  const charSpacing = numOpt(rPr.find("spacing")?.attrLocal("val"));
  if (charSpacing !== undefined) out.letterSpacingTwips = charSpacing;
  const position = numOpt(rPr.find("position")?.attrLocal("val"));
  if (position !== undefined) out.vertOffsetPt = position / 2;
  return out;
}

/** w:framePr：段落框架的绝对定位属性（偏移/对齐/锚定基准/框尺寸/绕排） */
function parseFramePr(el: XmlElement | undefined): DocParaFrame | undefined {
  if (!el) return undefined;
  const out: DocParaFrame = {};
  const x = numOpt(el.attrLocal("x"));
  if (x !== undefined) out.xPx = twipToPx(x);
  const y = numOpt(el.attrLocal("y"));
  if (y !== undefined) out.yPx = twipToPx(y);
  const w = numOpt(el.attrLocal("w"));
  if (w !== undefined && w > 0) out.wPx = twipToPx(w);
  const h = numOpt(el.attrLocal("h"));
  if (h !== undefined && h > 0) out.hPx = twipToPx(h);
  const hSpace = numOpt(el.attrLocal("hSpace"));
  if (hSpace !== undefined) out.hSpacePx = twipToPx(hSpace);
  const vSpace = numOpt(el.attrLocal("vSpace"));
  if (vSpace !== undefined) out.vSpacePx = twipToPx(vSpace);
  const wrap = el.attrLocal("wrap");
  if (wrap === "around" || wrap === "notBeside" || wrap === "through" || wrap === "topAndBottom" || wrap === "none") {
    out.wrap = wrap;
  }
  const hAnchor = el.attrLocal("hAnchor");
  if (hAnchor === "page" || hAnchor === "margin" || hAnchor === "text" || hAnchor === "char") {
    out.relativeH = hAnchor;
  }
  const vAnchor = el.attrLocal("vAnchor");
  if (vAnchor === "page" || vAnchor === "margin" || vAnchor === "text" || vAnchor === "line") {
    out.relativeV = vAnchor;
  }
  const xAlign = el.attrLocal("xAlign");
  if (xAlign === "center") out.alignH = "center";
  else if (xAlign === "right" || xAlign === "outside") out.alignH = "right";
  else if (xAlign === "left" || xAlign === "inside") out.alignH = "left";
  const yAlign = el.attrLocal("yAlign");
  if (yAlign === "center") out.alignV = "center";
  else if (yAlign === "bottom" || yAlign === "outside") out.alignV = "bottom";
  else if (yAlign === "top" || yAlign === "inside") out.alignV = "top";
  return Object.keys(out).length > 0 ? out : undefined;
}

function parsePPr(pPr: XmlElement | undefined, theme: Record<string, string>): ParaProps {
  const out: ParaProps = {};
  if (!pPr) return out;
  const jc = pPr.find("jc")?.attrLocal("val");
  if (jc) {
    const a = mapJc(jc);
    if (a) out.align = a;
  }
  const ind = pPr.find("ind");
  if (ind) {
    const left = ind.attrLocal("left") ?? ind.attrLocal("start");
    if (left !== undefined) out.marginLeftPx = twipToPx(parseNum(left));
    const right = ind.attrLocal("right") ?? ind.attrLocal("end");
    if (right !== undefined) out.marginRightPx = twipToPx(parseNum(right));
    if (ind.attrLocal("firstLine") !== undefined) {
      out.firstLinePx = twipToPx(parseNum(ind.attrLocal("firstLine")));
    } else if (ind.attrLocal("hanging") !== undefined) {
      out.firstLinePx = -twipToPx(parseNum(ind.attrLocal("hanging")));
    }
  }
  const spacing = pPr.find("spacing");
  if (spacing) {
    const beforeAuto = parseOnOffAttr(spacing.attrLocal("beforeAutospacing"));
    if (beforeAuto !== undefined) out.beforeAutoSpacing = beforeAuto;
    const afterAuto = parseOnOffAttr(spacing.attrLocal("afterAutospacing"));
    if (afterAuto !== undefined) out.afterAutoSpacing = afterAuto;
    const before = spacing.attrLocal("before");
    const beforeLines = numOpt(spacing.attrLocal("beforeLines"));
    if (beforeLines !== undefined) {
      out.beforeLines = beforeLines;
      out.spaceBeforePt = undefined;
    } else if (before !== undefined) {
      out.spaceBeforePt = parseNum(before) / 20;
      out.beforeLines = undefined;
    }
    const after = spacing.attrLocal("after");
    const afterLines = numOpt(spacing.attrLocal("afterLines"));
    if (afterLines !== undefined) {
      out.afterLines = afterLines;
      out.spaceAfterPt = undefined;
    } else if (after !== undefined) {
      out.spaceAfterPt = parseNum(after) / 20;
      out.afterLines = undefined;
    }
    const line = spacing.attrLocal("line");
    if (line !== undefined) {
      const n = parseNum(line);
      const rule = spacing.attrLocal("lineRule");
      if (rule === "exact" || rule === "atLeast") {
        out.lineSpacingPt = n / 20;
        out.lineSpacing = undefined;
      } else {
        out.lineSpacing = n / 240;
        out.lineSpacingPt = undefined;
      }
    }
  }
  const pBdr = pPr.find("pBdr");
  if (pBdr) {
    const sides: [string, "borderTop" | "borderBottom" | "borderLeft" | "borderRight"][] = [
      ["top", "borderTop"],
      ["bottom", "borderBottom"],
      ["left", "borderLeft"],
      ["right", "borderRight"]
    ];
    for (const [tag, key] of sides) {
      const side = pBdr.find(tag);
      if (!side) continue;
      const val = side.attrLocal("val") ?? "single";
      if (val === "none" || val === "nil") {
        out[key] = { color: "#000000", widthPx: 0 };
      } else {
        const sz = parseNum(side.attrLocal("sz"), 4);
        out[key] = {
          color: parseWordColor(side, theme, "color") ?? "#000000",
          widthPx: Math.max(0.5, eighthPtToPx(sz))
        };
      }
    }
  }
  const shd = pPr.find("shd");
  if (shd) {
    const c = parseWordColor(shd, theme, "fill");
    if (c) out.shading = c;
  }
  const pbb = parseOnOff(pPr.find("pageBreakBefore"));
  if (pbb !== undefined) out.pageBreakBefore = pbb;
  const keepNext = parseOnOff(pPr.find("keepNext"));
  if (keepNext !== undefined) out.keepNext = keepNext;
  const keepLines = parseOnOff(pPr.find("keepLines"));
  if (keepLines !== undefined) out.keepLines = keepLines;
  const widowControl = parseOnOff(pPr.find("widowControl"));
  if (widowControl !== undefined) out.widowControl = widowControl;
  const snapToGrid = parseOnOff(pPr.find("snapToGrid"));
  if (snapToGrid !== undefined) out.snapToGrid = snapToGrid;
  const numPr = pPr.find("numPr");
  if (numPr) {
    const numId = numPr.find("numId")?.attrLocal("val");
    if (numId !== undefined) out.numId = numId;
    const ilvl = numPr.find("ilvl")?.attrLocal("val");
    if (ilvl !== undefined) out.ilvl = parseNum(ilvl);
  }
  const tabsEl = pPr.find("tabs");
  if (tabsEl) {
    const tabs: DocTabStop[] = [];
    for (const t of tabsEl.findAll("tab")) {
      const pos = numOpt(t.attrLocal("pos"));
      if (pos === undefined) continue;
      const val = t.attrLocal("val") ?? "left";
      if (val === "clear" || val === "bar") continue;
      const norm = val === "right" || val === "end" ? "right" : val === "center" ? "center" : "left";
      const stop: DocTabStop = { posPx: twipToPx(pos), val: norm };
      if (t.attrLocal("leader") === "dot") stop.leader = "dot";
      tabs.push(stop);
    }
    if (tabs.length > 0) out.tabs = tabs;
  }
  const frame = parseFramePr(pPr.find("framePr"));
  if (frame) out.frame = frame;
  return out;
}

/* ============================ styles.xml ============================ */

function parseBorder(el: XmlElement | undefined, theme: Record<string, string>): DocBorder | undefined {
  if (!el) return undefined;
  const val = el.attrLocal("val") ?? "single";
  if (val === "none" || val === "nil") return undefined;
  const sz = parseNum(el.attrLocal("sz"), 4);
  return {
    color: parseWordColor(el, theme, "color") ?? "#000000",
    widthPx: Math.max(0.5, eighthPtToPx(sz))
  };
}

function parseTableBorders(el: XmlElement | undefined, theme: Record<string, string>): DocTableBorders {
  const out: DocTableBorders = {};
  if (!el) return out;
  const top = parseBorder(el.find("top"), theme);
  if (top) out.top = top;
  const bottom = parseBorder(el.find("bottom"), theme);
  if (bottom) out.bottom = bottom;
  const left = parseBorder(el.find("left") ?? el.find("start"), theme);
  if (left) out.left = left;
  const right = parseBorder(el.find("right") ?? el.find("end"), theme);
  if (right) out.right = right;
  const insideH = parseBorder(el.find("insideH"), theme);
  if (insideH) out.insideH = insideH;
  const insideV = parseBorder(el.find("insideV"), theme);
  if (insideV) out.insideV = insideV;
  return out;
}

function parseCellMar(el: XmlElement | undefined): number | undefined {
  if (!el) return undefined;
  const side = el.find("left") ?? el.find("start") ?? el.find("right") ?? el.find("end");
  const w = side?.attrLocal("w");
  if (w === undefined) return undefined;
  return twipToPx(parseNum(w));
}

function parseCellMarTB(el: XmlElement | undefined): { top?: number; bottom?: number } {
  if (!el) return {};
  const out: { top?: number; bottom?: number } = {};
  const top = el.find("top")?.attrLocal("w");
  if (top !== undefined) out.top = twipToPx(parseNum(top));
  const bottom = el.find("bottom")?.attrLocal("w");
  if (bottom !== undefined) out.bottom = twipToPx(parseNum(bottom));
  return out;
}

/** Word 2013+ 内置 Normal 默认值：styles.xml 或 docDefaults 缺失时的兜底（11pt、段后 8pt、1.08 倍行距） */
const WORD_DEFAULT_RUN: RunProps = { sizePt: 11 };
const WORD_DEFAULT_PARA: ParaProps = { spaceAfterPt: 8, lineSpacing: 259 / 240 };

function parseStyles(xml: XmlElement | undefined, theme: Record<string, string>): Styles {
  const styles: Styles = { defaultRun: { ...WORD_DEFAULT_RUN }, defaultPara: { ...WORD_DEFAULT_PARA }, para: new Map(), table: new Map() };
  if (!xml) return styles;
  const dd = xml.find("docDefaults");
  if (dd) {
    styles.defaultRun = parseRPr(dd.path("rPrDefault", "rPr"), theme);
    styles.defaultPara = parsePPr(dd.path("pPrDefault", "pPr"), theme);
  }
  const rawDefs = new Map<string, StyleDef>();
  const rawTbl = new Map<string, TableStyleProps>();
  let defaultParaId: string | undefined;
  for (const s of xml.findAll("style")) {
    const id = s.attrLocal("styleId");
    if (!id) continue;
    const type = s.attrLocal("type") ?? "paragraph";
    const dflt = s.attrLocal("default");
    if (type === "paragraph" && (dflt === "1" || dflt === "true") && defaultParaId === undefined) defaultParaId = id;
    const def: StyleDef = {
      type,
      name: s.find("name")?.attrLocal("val")?.trim(),
      basedOn: s.find("basedOn")?.attrLocal("val"),
      run: type === "table" ? {} : parseRPr(s.find("rPr"), theme),
      para: type === "table" ? {} : parsePPr(s.find("pPr"), theme)
    };
    rawDefs.set(id, def);
    if (type === "table") {
      const tblPr = s.find("tblPr");
      const tcPr = s.find("tcPr");
      const props: TableStyleProps = {};
      const borders = parseTableBorders(tblPr?.find("tblBorders"), theme);
      if (Object.keys(borders).length) props.borders = borders;
      const marginEl = tblPr?.find("tblCellMar") ?? tcPr?.find("tcMar");
      const margin = parseCellMar(marginEl);
      if (margin !== undefined) props.cellMarginPx = margin;
      const marginTB = parseCellMarTB(marginEl);
      if (marginTB.top !== undefined) props.cellMarginTopPx = marginTB.top;
      if (marginTB.bottom !== undefined) props.cellMarginBottomPx = marginTB.bottom;
      rawTbl.set(id, props);
    }
  }
  const resolvedPara = new Map<string, StyleDef>();
  const resolvePara = (id: string, stack: Set<string>): StyleDef => {
    const cached = resolvedPara.get(id);
    if (cached) return cached;
    const raw = rawDefs.get(id);
    if (!raw) return { type: "paragraph", run: {}, para: {} };
    if (stack.has(id)) return raw;
    stack.add(id);
    const parent = raw.basedOn ? resolvePara(raw.basedOn, stack) : undefined;
    const mergedPara = mergeProps(parent?.para ?? {}, raw.para);
    // 内置标题样式默认“与下段同页”（Word/WPS 不在 styles.xml 中写出 keepNext）
    if (raw.name && /^(?:heading|标题)\s*[1-9]/i.test(raw.name) && mergedPara.keepNext === undefined) {
      mergedPara.keepNext = true;
    }
    const merged: StyleDef = {
      type: raw.type,
      name: raw.name,
      basedOn: raw.basedOn,
      run: mergeProps(parent?.run ?? {}, raw.run),
      para: mergedPara
    };
    resolvedPara.set(id, merged);
    return merged;
  };
  for (const id of rawDefs.keys()) {
    if (rawDefs.get(id)!.type !== "table") styles.para.set(id, resolvePara(id, new Set()));
  }
  if (defaultParaId) styles.defaultParaStyle = styles.para.get(defaultParaId);

  const resolvedTbl = new Map<string, TableStyleProps>();
  const resolveTbl = (id: string, stack: Set<string>): TableStyleProps => {
    const cached = resolvedTbl.get(id);
    if (cached) return cached;
    const raw = rawTbl.get(id);
    if (!raw) return {};
    if (stack.has(id)) return raw;
    stack.add(id);
    const parent = rawDefs.get(id)?.basedOn ? resolveTbl(rawDefs.get(id)!.basedOn!, stack) : undefined;
    const merged: TableStyleProps = {};
    const borders: DocTableBorders = { ...(parent?.borders ?? {}), ...(raw.borders ?? {}) };
    if (Object.keys(borders).length) merged.borders = borders;
    const margin = raw.cellMarginPx ?? parent?.cellMarginPx;
    if (margin !== undefined) merged.cellMarginPx = margin;
    const marginTop = raw.cellMarginTopPx ?? parent?.cellMarginTopPx;
    if (marginTop !== undefined) merged.cellMarginTopPx = marginTop;
    const marginBottom = raw.cellMarginBottomPx ?? parent?.cellMarginBottomPx;
    if (marginBottom !== undefined) merged.cellMarginBottomPx = marginBottom;
    resolvedTbl.set(id, merged);
    return merged;
  };
  for (const id of rawTbl.keys()) styles.table.set(id, resolveTbl(id, new Set()));
  return styles;
}

/* ============================ numbering.xml ============================ */

class NumberingState implements NumScheme {
  private abstracts = new Map<string, Map<number, NumLevelDef>>();
  private numToAbs = new Map<string, string>();

  constructor(xml?: XmlElement) {
    if (!xml) return;
    for (const abs of xml.findAll("abstractNum")) {
      const id = abs.attrLocal("abstractNumId");
      if (id === undefined) continue;
      const levels = new Map<number, NumLevelDef>();
      for (const lvl of abs.findAll("lvl")) {
        const ilvl = parseNum(lvl.attrLocal("ilvl"));
        const ind = lvl.path("pPr", "ind");
        levels.set(ilvl, {
          numFmt: lvl.find("numFmt")?.attrLocal("val") ?? "decimal",
          lvlText: lvl.find("lvlText")?.attrLocal("val") ?? "",
          start: parseNum(lvl.find("start")?.attrLocal("val"), 1),
          leftTwips: numOpt(ind?.attrLocal("left") ?? ind?.attrLocal("start")),
          hangingTwips: numOpt(ind?.attrLocal("hanging")),
          firstLineTwips: numOpt(ind?.attrLocal("firstLine"))
        });
      }
      this.abstracts.set(id, levels);
    }
    for (const num of xml.findAll("num")) {
      const id = num.attrLocal("numId");
      const absId = num.find("abstractNumId")?.attrLocal("val");
      if (id !== undefined && absId !== undefined) this.numToAbs.set(id, absId);
    }
  }

  level(numId: string, ilvl: number): NumLevelDef | undefined {
    const absId = this.numToAbs.get(numId);
    if (absId === undefined) return undefined;
    const levels = this.abstracts.get(absId);
    if (!levels) return undefined;
    return levels.get(ilvl) ?? levels.get(0);
  }

  next(numId: string, ilvl: number, numState: Map<string, (number | undefined)[]>): DocListInfo | undefined {
    return nextListMarker(this, numId, ilvl, numState);
  }
}

/* ============================ 关系与路径 ============================ */

function resolvePart(baseDir: string, target: string): string {
  let t = target.replace(/\\/g, "/");
  if (t.startsWith("/")) return t.slice(1);
  const parts = (baseDir + t).split("/");
  const stack: string[] = [];
  for (const seg of parts) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") stack.pop();
    else stack.push(seg);
  }
  return stack.join("/");
}

function parseRels(zip: ZipArchive, partPath: string): Map<string, Rel> {
  const out = new Map<string, Rel>();
  const idx = partPath.lastIndexOf("/");
  const dir = idx >= 0 ? partPath.slice(0, idx + 1) : "";
  const base = idx >= 0 ? partPath.slice(idx + 1) : partPath;
  const relPath = dir + "_rels/" + base + ".rels";
  if (!zip.has(relPath)) return out;
  try {
    const xml = parseXml(zip.text(relPath));
    for (const r of xml.findAll("Relationship")) {
      const id = r.attrLocal("Id");
      const target = r.attrLocal("Target");
      if (!id || !target) continue;
      out.set(id, {
        target,
        type: r.attrLocal("Type") ?? "",
        external: (r.attrLocal("TargetMode") ?? "") === "External"
      });
    }
  } catch {
    /* 关系解析失败按空处理 */
  }
  return out;
}

function findDeep(root: XmlElement, locals: Set<string>): XmlElement | undefined {
  const stack: XmlElement[] = [...root.children].reverse();
  while (stack.length) {
    const el = stack.pop()!;
    if (locals.has(el.local)) return el;
    for (let i = el.children.length - 1; i >= 0; i--) stack.push(el.children[i]);
  }
  return undefined;
}

/** 递归收集元素下全部文本节点（SmartArt dataModel 的 a:t 位于 pt/t 深层） */
function collectAllText(el: XmlElement, out: string[], limit: number): void {
  for (const c of el.children) {
    if (out.length >= limit) return;
    if (c.local === "t") {
      const t = (c.text ?? "").trim();
      if (t) out.push(t);
    }
    collectAllText(c, out, limit);
  }
}

/** 解析 VML style 里的长度（pt / in / cm / mm / px） */
function parseVmlLengthPx(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const m = /^\s*(-?[\d.]+)\s*(pt|in|cm|mm|px|emu)?\s*$/i.exec(value);
  if (!m) return undefined;
  const n = parseFloat(m[1]);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  switch ((m[2] ?? "px").toLowerCase()) {
    case "pt":
      return ptToPx(n);
    case "in":
      return inchToPx(n);
    case "cm":
      return cmToPx(n);
    case "mm":
      return mmToPx(n);
    case "emu":
      return emuToPx(n);
    default:
      return n;
  }
}

function parseVmlStyle(style: string | undefined): { widthPx?: number; heightPx?: number } {
  const out: { widthPx?: number; heightPx?: number } = {};
  if (!style) return out;
  for (const part of style.split(";")) {
    const idx = part.indexOf(":");
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim().toLowerCase();
    const val = part.slice(idx + 1).trim();
    if (key === "width") out.widthPx = parseVmlLengthPx(val);
    else if (key === "height") out.heightPx = parseVmlLengthPx(val);
  }
  return out;
}

/** VML style 解析为键值映射（键小写） */
function parseVmlStyleMap(style: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!style) return out;
  for (const part of style.split(";")) {
    const idx = part.indexOf(":");
    if (idx < 0) continue;
    out[part.slice(0, idx).trim().toLowerCase()] = part.slice(idx + 1).trim();
  }
  return out;
}

/** VML 偏移/inset 长度（允许 0 与负值，无单位按 px） */
function parseVmlOffsetPx(value: string | undefined): number {
  if (!value) return 0;
  const s = value.trim();
  if (!/^-?[\d.]+\s*(pt|in|cm|mm|px|emu)?$/i.test(s)) return 0;
  const neg = s.startsWith("-");
  const abs = parseVmlLengthPx(s.replace(/^-/, ""));
  if (abs === undefined) return 0;
  return neg ? -abs : abs;
}

/** VML 坐标点（"x,y"，无单位按 pt） */
function parseVmlPointPx(value: string | undefined): { x: number; y: number } | undefined {
  if (!value) return undefined;
  const parts = value.split(",").map(s => s.trim());
  if (parts.length < 2) return undefined;
  const coord = (s: string): number | undefined => {
    const m = /^(-?[\d.]+)\s*(pt|in|cm|mm|px|emu)?$/i.exec(s);
    if (!m) return undefined;
    const unit = m[2] ?? "pt";
    const neg = m[1].startsWith("-");
    const n = parseFloat(m[1].replace(/^-/, ""));
    if (!Number.isFinite(n)) return undefined;
    if (n === 0) return 0;
    const px = parseVmlLengthPx(`${n}${unit}`);
    if (px === undefined) return undefined;
    return neg ? -px : px;
  };
  const x = coord(parts[0]);
  const y = coord(parts[1]);
  if (x === undefined || y === undefined) return undefined;
  return { x, y };
}

/** 宽松颜色归一（#rgb / #rrggbb / 颜色名） */
function looseColor(v: string | undefined): string | undefined {
  if (!v) return undefined;
  const s = v.trim();
  if (!s || s === "none") return undefined;
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return ("#" + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]).toLowerCase();
  }
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
  if (/^[a-zA-Z]+$/.test(s)) return s.toLowerCase();
  return undefined;
}

/* ============================ 浮动锚定（wp:anchor） ============================ */

const H_REL_SET = new Set([
  "page",
  "margin",
  "column",
  "character",
  "line",
  "paragraph",
  "leftMargin",
  "rightMargin",
  "insideMargin",
  "outsideMargin"
]);
const V_REL_SET = new Set([
  "page",
  "margin",
  "paragraph",
  "line",
  "topMargin",
  "bottomMargin",
  "insideMargin",
  "outsideMargin"
]);

function parseAnchorFloat(anchor: XmlElement): DocFloat | undefined {
  const fl: DocFloat = {};
  const posH = anchor.find("positionH");
  if (posH) {
    const rel = posH.attrLocal("relativeFrom") ?? "column";
    if (H_REL_SET.has(rel)) fl.relativeH = rel as DocFloat["relativeH"];
    const align = posH.find("align")?.text.trim();
    if (align) {
      const a = align.toLowerCase();
      if (a === "left" || a === "inside") fl.alignH = "left";
      else if (a === "center") fl.alignH = "center";
      else if (a === "right" || a === "outside") fl.alignH = "right";
    } else {
      const offText = posH.find("posOffset")?.text.trim();
      if (offText) {
        const n = parseNum(offText, NaN);
        if (Number.isFinite(n)) fl.xPx = emuToPx(n);
      }
    }
  }
  const posV = anchor.find("positionV");
  if (posV) {
    const rel = posV.attrLocal("relativeFrom") ?? "paragraph";
    if (V_REL_SET.has(rel)) fl.relativeV = rel as DocFloat["relativeV"];
    const align = posV.find("align")?.text.trim();
    if (align) {
      const a = align.toLowerCase();
      if (a === "top" || a === "inside") fl.alignV = "top";
      else if (a === "center") fl.alignV = "center";
      else if (a === "bottom" || a === "outside") fl.alignV = "bottom";
    } else {
      const offText = posV.find("posOffset")?.text.trim();
      if (offText) {
        const n = parseNum(offText, NaN);
        if (Number.isFinite(n)) fl.yPx = emuToPx(n);
      }
    }
  }
  let wrap: NonNullable<DocFloat["wrap"]> = "square";
  let wrapEl: XmlElement | undefined;
  if (anchor.find("wrapNone")) {
    wrap = "none";
  } else if (anchor.find("wrapTopAndBottom")) {
    wrap = "topAndBottom";
    wrapEl = anchor.find("wrapTopAndBottom");
  } else if (anchor.find("wrapSquare")) {
    wrap = "square";
    wrapEl = anchor.find("wrapSquare");
  } else if (anchor.find("wrapTight")) {
    wrap = "tight";
    wrapEl = anchor.find("wrapTight");
  } else if (anchor.find("wrapThrough")) {
    wrap = "through";
    wrapEl = anchor.find("wrapThrough");
  }
  fl.wrap = wrap;
  const dist = (name: string): number | undefined => {
    const raw = wrapEl?.attrLocal(name) ?? anchor.attrLocal(name);
    if (raw === undefined) return undefined;
    const n = parseNum(raw, NaN);
    return Number.isFinite(n) ? Math.max(0, emuToPx(n)) : undefined;
  };
  const dT = dist("distT");
  if (dT !== undefined && dT > 0) fl.wrapTopPx = dT;
  const dB = dist("distB");
  if (dB !== undefined && dB > 0) fl.wrapBottomPx = dB;
  const dL = dist("distL");
  if (dL !== undefined && dL > 0) fl.wrapLeftPx = dL;
  const dR = dist("distR");
  if (dR !== undefined && dR > 0) fl.wrapRightPx = dR;

  const behind = anchor.attrLocal("behindDoc");
  if (behind === "1" || behind === "true") fl.behindDoc = true;
  const relH = anchor.attrLocal("relativeHeight");
  if (relH !== undefined) {
    const z = parseNum(relH, NaN);
    if (Number.isFinite(z)) fl.z = z;
  }
  return fl;
}

/* ============================ 主解析类 ============================ */

class DocxParser {
  private readonly sc: StyleCtx;
  private readonly ctx: ParseContext;
  /** 当前段落的复杂域（fldChar）嵌套栈，用于识别 PAGE 域结果文本 */
  private fields: Array<{ instr: string; inResult: boolean; pageEmitted: boolean }> = [];

  constructor(sc: StyleCtx, ctx: ParseContext) {
    this.sc = sc;
    this.ctx = ctx;
  }

  /* ---------- 段落 ---------- */

  parseParagraph(pEl: XmlElement): DocParagraph {
    const sc = this.sc;
    const savedFields = this.fields;
    this.fields = [];
    const pPrEl = pEl.find("pPr");
    const styleId = pPrEl?.find("pStyle")?.attrLocal("val");
    const style = (styleId ? sc.styles.para.get(styleId) : undefined) ?? sc.styles.defaultParaStyle;
    const directPPr = parsePPr(pPrEl, sc.theme);
    const paraBase = mergeProps(mergeProps(sc.styles.defaultPara, style?.para), directPPr);
    // framePr 在样式链与段落间逐属性合并（样式提供锚定基准，段落覆盖 x/y 等偏移）
    const frameParts = [sc.styles.defaultPara.frame, style?.para.frame, directPPr.frame].filter(
      (f): f is DocParaFrame => f !== undefined
    );
    if (frameParts.length > 0) paraBase.frame = Object.assign({}, ...frameParts);
    // pPr/rPr 是段落标记的格式，仅影响结尾段落标记本身，不作为正文 run 的默认格式
    const runBase = mergeProps(sc.styles.defaultRun, style?.run);

    const out: DocParagraph = { kind: "paragraph", runs: [] };
    if (styleId) out.styleId = styleId;
    if (paraBase.align) out.align = paraBase.align;
    if (paraBase.marginLeftPx !== undefined) out.marginLeftPx = paraBase.marginLeftPx;
    if (paraBase.marginRightPx !== undefined) out.marginRightPx = paraBase.marginRightPx;
    if (paraBase.firstLinePx !== undefined) out.firstLinePx = paraBase.firstLinePx;
    let spaceBeforePt = paraBase.spaceBeforePt;
    let spaceAfterPt = paraBase.spaceAfterPt;
    const lineUnitPt =
      sc.gridLinePt ?? (sc.styles.defaultRun.sizePt ?? DEFAULT_SIZE_PT) * 1.3;
    if (paraBase.beforeLines !== undefined) spaceBeforePt = (paraBase.beforeLines / 100) * lineUnitPt;
    else if (paraBase.beforeAutoSpacing) out.beforeAutoSpacing = true;
    if (paraBase.afterLines !== undefined) spaceAfterPt = (paraBase.afterLines / 100) * lineUnitPt;
    else if (paraBase.afterAutoSpacing) out.afterAutoSpacing = true;
    if (spaceBeforePt !== undefined) out.spaceBeforePt = spaceBeforePt;
    if (spaceAfterPt !== undefined) out.spaceAfterPt = spaceAfterPt;
    if (paraBase.lineSpacing !== undefined) out.lineSpacing = paraBase.lineSpacing;
    if (paraBase.lineSpacingPt !== undefined) out.lineSpacingPt = paraBase.lineSpacingPt;
    if (paraBase.borderTop && paraBase.borderTop.widthPx > 0) out.borderTop = paraBase.borderTop;
    if (paraBase.borderBottom && paraBase.borderBottom.widthPx > 0) out.borderBottom = paraBase.borderBottom;
    if (paraBase.borderLeft && paraBase.borderLeft.widthPx > 0) out.borderLeft = paraBase.borderLeft;
    if (paraBase.borderRight && paraBase.borderRight.widthPx > 0) out.borderRight = paraBase.borderRight;
    if (paraBase.shading) out.shading = paraBase.shading;
    if (paraBase.pageBreakBefore) out.pageBreakBefore = true;
    if (paraBase.keepNext) out.keepNext = true;
    if (paraBase.keepLines) out.keepLines = true;
    if (paraBase.widowControl === false) out.widowControl = false;
    if (paraBase.snapToGrid === false) out.snapToGrid = false;
    if (paraBase.tabs?.length) out.tabs = paraBase.tabs;
    if (paraBase.frame) out.frame = paraBase.frame;

    // 列表
    const numId = paraBase.numId;
    const ilvl = paraBase.ilvl ?? 0;
    if (numId && numId !== "0") {
      const list = sc.numbering.next(numId, ilvl, sc.numState);
      if (list) {
        out.list = list;
        const lvlDef = sc.numbering.level(numId, ilvl);
        // 编号级别自身的缩进覆盖样式继承来的 ind；只有段落直接 pPr 的 ind 才优先于编号级别
        if (directPPr.marginLeftPx === undefined) {
          if (lvlDef?.leftTwips !== undefined) out.marginLeftPx = twipToPx(lvlDef.leftTwips);
          else if (out.marginLeftPx === undefined) out.marginLeftPx = 48 * (ilvl + 1);
        }
        if (directPPr.firstLinePx === undefined) {
          if (lvlDef?.hangingTwips !== undefined) out.firstLinePx = -twipToPx(lvlDef.hangingTwips);
          else if (lvlDef?.firstLineTwips !== undefined) out.firstLinePx = twipToPx(lvlDef.firstLineTwips);
          else if (out.firstLinePx === undefined) out.firstLinePx = -24;
        }
      }
    }

    const hasPageRefField = (el: XmlElement): boolean => {
      for (const c of el.children) {
        if (c.local === "instrText" && /\bPAGEREF\b/i.test(c.text)) return true;
        if (c.local === "fldSimple" && /\bPAGEREF\b/i.test(c.attrLocal("instr") ?? "")) return true;
        if (hasPageRefField(c)) return true;
      }
      return false;
    };

    const collectInline = (
      parent: XmlElement,
      link: string | undefined,
      suppressLinkUnderline = false
    ): void => {
      for (const child of parent.children) {
        switch (child.local) {
          case "r":
            this.appendRun(child, link, runBase, out.runs, suppressLinkUnderline);
            break;
          case "hyperlink": {
            const rid = child.attrLocal("id");
            const rel = rid ? sc.rels.get(rid) : undefined;
            const anchor = child.attrLocal("anchor");
            const href = rel && !rel.external ? undefined : rel?.target ?? (anchor ? "#" + anchor : undefined);
            // w:hyperlink 容器本身不改变字符格式（不自动套用 Hyperlink 字符样式，与 Word 一致）；
            // run 显式 w:rStyle 时才沿样式链继承。目录域条目（hyperlink 内含 PAGEREF 域）内
            // Word 不显示链接字符样式的下划线
            collectInline(
              child,
              href ?? link,
              suppressLinkUnderline || hasPageRefField(child)
            );
            break;
          }
          case "fldSimple": {
            const instr = child.attrLocal("instr") ?? "";
            if (/\bPAGE\b/i.test(instr)) {
              this.appendPageFieldSimple(child, runBase, out.runs, link);
            } else {
              collectInline(child, link, suppressLinkUnderline);
            }
            break;
          }
          case "ins":
          case "smartTag":
          case "moveTo":
            collectInline(child, link, suppressLinkUnderline);
            break;
          case "sdt": {
            const content = child.find("sdtContent");
            if (content) collectInline(content, link, suppressLinkUnderline);
            break;
          }
          case "del":
          case "moveFrom":
          case "customXml":
            break;
          default:
            break;
        }
      }
    };
    collectInline(pEl, undefined);

    const sizePt = runBase.sizePt ?? DEFAULT_SIZE_PT;
    const color = runBase.color ?? DEFAULT_COLOR;
    const textRuns = out.runs.filter(r => r.text.length > 0);
    // defaultSizePt 表示段落内正文字号（影响空行/行高估算），无正文 run 时回退样式默认
    out.defaultSizePt = textRuns.length > 0 ? Math.max(...textRuns.map(r => r.sizePt ?? sizePt)) : sizePt;
    // 段落标记字号（pPr/rPr 显式 sz，或样式默认 run 字号）参与末行行高
    const markExplicitSize = parseRPr(pPrEl?.find("rPr"), sc.theme).sizePt;
    const markSizePt = markExplicitSize ?? style?.run.sizePt;
    if (markSizePt !== undefined) out.markSizePt = markSizePt;
    out.defaultColor = color;
    this.fields = savedFields;
    return out;
  }

  /** fldSimple 形式的 PAGE 域：取其显示 run 文本并标记 pageField */
  private appendPageFieldSimple(
    fldEl: XmlElement,
    runBase: RunProps,
    out: DocRun[],
    link: string | undefined
  ): void {
    const sc = this.sc;
    for (const r of fldEl.findAll("r")) {
      const direct = parseRPr(r.find("rPr"), sc.theme);
      delete direct.charStyle;
      const rp = mergeProps(runBase, direct);
      const text = r.findAll("t").map(t => t.text ?? "").join("");
      if (!text) continue;
      const run = this.makeRun(text, rp, rp.sizePt ?? DEFAULT_SIZE_PT, rp.color ?? DEFAULT_COLOR, link);
      run.pageField = "PAGE";
      out.push(run);
      return;
    }
  }

  private appendRun(
    rEl: XmlElement,
    link: string | undefined,
    runBase: RunProps,
    out: DocRun[],
    suppressLinkUnderline?: boolean
  ): void {
    const sc = this.sc;
    const direct = parseRPr(rEl.find("rPr"), sc.theme);
    const charStyleId = direct.charStyle;
    delete direct.charStyle;
    let rp: RunProps = runBase;
    if (charStyleId) {
      const cs = sc.styles.para.get(charStyleId);
      if (cs && cs.type !== "table") rp = mergeProps(rp, cs.run);
    }
    // 目录条目的链接样式不显示下划线（run 的直接格式 w:u 仍可覆盖）
    if (suppressLinkUnderline) delete rp.underline;
    rp = mergeProps(rp, direct);
    const sizePt = rp.sizePt ?? DEFAULT_SIZE_PT;
    const color = rp.color ?? DEFAULT_COLOR;

    const baseRun = (text: string): DocRun => this.makeRun(text, rp, sizePt, color, link);

    let text = "";
    const flushText = (): void => {
      if (text !== "") {
        out.push(baseRun(text));
        text = "";
      }
    };

    const handleDrawing = (drEl: XmlElement): void => {
      const res = this.parseDrawing(drEl);
      if (res) out.push(res);
    };
    const handlePict = (pictEl: XmlElement): void => {
      const res = this.parsePict(pictEl, sizePt);
      for (const run of res) out.push(run);
    };

    const walk = (parent: XmlElement): void => {
      for (const c of parent.children) {
        switch (c.local) {
          case "t": {
            const top = this.fields[this.fields.length - 1];
            if (top && top.inResult && /\bPAGE\b/i.test(top.instr)) {
              if (!top.pageEmitted) {
                flushText();
                const run = baseRun(c.text);
                run.pageField = "PAGE";
                out.push(run);
                top.pageEmitted = true;
              }
              break;
            }
            text += c.text;
            break;
          }
          case "tab":
            text += "\t";
            break;
          case "br": {
            const t = c.attrLocal("type");
            flushText();
            if (t === "page") {
              out.push(baseRun("\f"));
            } else if (t === "column") {
              out.push(baseRun(COLUMN_BREAK_CHAR));
            } else {
              out.push(baseRun("\n"));
            }
            break;
          }
          case "cr":
            text += "\n";
            break;
          case "noBreakHyphen":
            text += "-";
            break;
          case "softHyphen":
            break;
          case "drawing":
            flushText();
            handleDrawing(c);
            break;
          case "pict":
            flushText();
            handlePict(c);
            break;
          case "AlternateContent": {
            // mc:AlternateContent：先用 Choice，产不出图片再用 Fallback
            const before = out.length;
            const choice = c.find("Choice");
            if (choice) walk(choice);
            if (out.length === before) {
              const fallback = c.find("Fallback");
              if (fallback) walk(fallback);
            }
            break;
          }
          case "object":
            flushText();
            out.push(this.parseObjectRun(c, sizePt, color));
            break;
          case "footnoteReference":
          case "endnoteReference": {
            flushText();
            const isFoot = c.local === "footnoteReference";
            const id = c.attrLocal("id") ?? "";
            const table = isFoot ? sc.footnotes : sc.endnotes;
            const exists = !!table[id] && table[id].blocks.length > 0;
            const counter = isFoot ? sc.footnoteCounter : sc.endnoteCounter;
            counter.n += 1;
            const start = isFoot ? sc.footnoteStart : sc.endnoteStart;
            const num = Math.max(1, start) - 1 + counter.n;
            const fmt = isFoot ? sc.footnoteFmt : sc.endnoteFmt;
            const label = formatNumberValue(num, fmt) || String(num);
            if (!exists) {
              // 脚注/尾注内容缺失时按引用编号占位展示（不告警）
              out.push({ text: `[${label}]`, sizePt: Math.max(7, sizePt * 0.75), color });
            } else {
              out.push({
                text: label,
                sizePt: Math.max(7, sizePt * 0.7),
                color,
                baseline: "super",
                note: { kind: isFoot ? "footnote" : "endnote", id }
              });
            }
            break;
          }
          case "fldChar": {
            const t = c.attrLocal("fldCharType");
            if (t === "begin") {
              this.fields.push({ instr: "", inResult: false, pageEmitted: false });
            } else if (t === "separate") {
              const top = this.fields[this.fields.length - 1];
              if (top) top.inResult = true;
            } else if (t === "end") {
              this.fields.pop();
            }
            break;
          }
          case "instrText": {
            const top = this.fields[this.fields.length - 1];
            if (top && !top.inResult) top.instr += c.text ?? "";
            break;
          }
          case "delText":
          case "commentReference":
          case "sym":
            break;
          default:
            break;
        }
      }
    };
    walk(rEl);
    flushText();
    void sc;
  }

  private makeRun(
    text: string,
    rp: RunProps,
    sizePt: number,
    color: string,
    link: string | undefined
  ): DocRun {
    const run: DocRun = { text, sizePt, color };
    if (rp.bold) run.bold = true;
    if (rp.italic) run.italic = true;
    if (rp.underline) run.underline = true;
    if (rp.strike) run.strike = true;
    if (rp.highlight) run.highlight = rp.highlight;
    if (rp.font) run.font = rp.font;
    if (rp.fontCjk) run.fontCjk = rp.fontCjk;
    if (rp.baseline) run.baseline = rp.baseline;
    if (rp.charScalePct !== undefined && rp.charScalePct !== 100) run.charScalePct = rp.charScalePct;
    if (rp.letterSpacingTwips) run.letterSpacingTwips = rp.letterSpacingTwips;
    if (rp.vertOffsetPt) run.vertOffsetPt = rp.vertOffsetPt;
    if (link) run.link = link;
    return run;
  }

  private makePlaceholderRun(label: string, sizePt: number, color: string): DocRun {
    return { text: "", image: { w: 160, h: 32, label }, sizePt, color };
  }

  /* ---------- 嵌入对象 ---------- */

  /** 从 w:object / DrawingML OLE 子树读取 OLEObject/oleObj 的 ProgID（用于占位文案） */
  private findOleProgId(holder: XmlElement): string | undefined {
    const ole = findDeep(holder, new Set(["OLEObject", "oleObj"]));
    const p = ole?.attrLocal("ProgID") ?? ole?.attrLocal("progId");
    const v = p?.trim();
    return v ? v : undefined;
  }

  /** 无可用预览图时的嵌入对象占位文案（带 ProgID 时形如 "[嵌入对象 Excel.Sheet.12]"） */
  private objectPlaceholderLabel(progId: string | undefined): string {
    return progId ? `[嵌入对象 ${progId}]` : "[嵌入对象]";
  }

  /**
   * 解析 w:object：优先取 VML 预览图（v:imagedata 的 r:id / o:relid / id），
   * 尺寸取 v:shape 的 style 宽高，其次 w:dxaOrig/dyaOrig（twip→px），缺省 160×80；
   * 没有可用预览（无 imagedata、关系缺失或加载失败/占位）才按嵌入对象占位并告警。
   */
  private parseObjectRun(objEl: XmlElement, sizePt: number, color: string): DocRun {
    const sc = this.sc;
    const imagedata = findDeep(objEl, new Set(["imagedata"]));
    if (imagedata) {
      const rid = imagedata.attr("r:id") ?? imagedata.attrLocal("relid") ?? imagedata.attrLocal("id");
      const rel = rid ? sc.rels.get(rid) : undefined;
      if (rid && rel) {
        const shape = findDeep(objEl, new Set(["shape", "rect", "roundrect", "oval", "image"]));
        const dims = parseVmlStyle(shape?.attrLocal("style"));
        const dxaOrig = numOpt(objEl.attrLocal("dxaOrig"));
        const dyaOrig = numOpt(objEl.attrLocal("dyaOrig"));
        const w = dims.widthPx ?? (dxaOrig && dxaOrig > 0 ? twipToPx(dxaOrig) : 0);
        const h = dims.heightPx ?? (dyaOrig && dyaOrig > 0 ? twipToPx(dyaOrig) : 0);
        const alt = imagedata.attrLocal("title") || undefined;
        const run = this.loadImage(rid, w > 0 ? w : 160, h > 0 ? h : 80, alt);
        if (run.image && (run.image.asset || run.image.externalSrc)) return run;
      }
    }
    const progId = this.findOleProgId(objEl);
    sc.warnOnce("word.object", "文档中的嵌入对象暂不支持预览，已按占位展示");
    return this.makePlaceholderRun(this.objectPlaceholderLabel(progId), sizePt, color);
  }

  /* ---------- 图表 / SmartArt ---------- */

  /** 读取 word/ 下某个 part 并解析 XML（大小写不敏感；失败返回 undefined） */
  private readXmlPart(path: string): XmlElement | undefined {
    const sc = this.sc;
    let actual: string | undefined;
    if (sc.zip.has(path)) actual = path;
    else {
      const lower = path.toLowerCase();
      actual = sc.zip.names().find(n => n.toLowerCase() === lower);
    }
    if (!actual) return undefined;
    try {
      const text = sc.zip.text(actual);
      if (!text) return undefined;
      return parseXml(text);
    } catch {
      return undefined;
    }
  }

  /** 解析 DrawingML 色元素（srgbClr/schemeClr/sysClr 或其容器）→ #rrggbb（应用 lumMod/lumOff/tint/shade 变换） */
  private resolveChartColor(el: XmlElement | undefined): string | undefined {
    if (!el) return undefined;
    if (el.local === "srgbClr" || el.local === "sysClr" || el.local === "schemeClr") {
      let base: string | undefined;
      if (el.local === "schemeClr") {
        const v = el.attrLocal("val");
        base = v ? resolveThemeColor(v, this.sc.theme) : undefined;
      } else {
        const v = el.attrLocal("val") ?? el.attrLocal("lastClr");
        base = v && /^[0-9a-fA-F]{6}$/.test(v) ? "#" + v.toLowerCase() : undefined;
      }
      if (!base) return undefined;
      const transforms = parseColorTransforms(el);
      const rgb = hexToRgb(base);
      if (transforms && rgb) return "#" + rgbToHex(applyDrawingTransforms(rgb, transforms)).toLowerCase();
      return base;
    }
    const child = el.find("srgbClr") ?? el.find("schemeClr") ?? el.find("sysClr");
    return child ? this.resolveChartColor(child) : undefined;
  }

  /** 读取图表部件的 rels（chartStyle / chartColorStyle）并回填调色板与背景 */
  private applyChartRels(chartPath: string, spec: ChartSpec): void {
    const rels = parseRels(this.sc.zip, chartPath);
    if (rels.size === 0) return;
    const baseDir = chartPath.slice(0, chartPath.lastIndexOf("/") + 1);
    for (const rel of rels.values()) {
      if (rel.external) continue;
      const target = resolvePart(baseDir, rel.target);
      const isStyle = /\/chartStyle$/i.test(rel.type) || /chartStyle\d*\.xml$/i.test(target);
      const isColor = /\/chartColorStyle$/i.test(rel.type) || /colorStyle\d*\.xml$/i.test(target);
      if (!isStyle && !isColor) continue;
      const root = this.readXmlPart(target);
      if (!root) continue;
      if (isColor) {
        const styleEl = findDeep(root, new Set(["colorStyle"])) ?? root;
        const colors: string[] = [];
        for (const ch of styleEl.children) {
          if (!/Clr$/.test(ch.local)) continue;
          const css = this.resolveChartColor(ch);
          if (css) colors.push(css.replace(/^#/, "").toUpperCase());
        }
        if (colors.length === 0) {
          for (const dp of styleEl.findAll("dataPoint")) {
            const css = this.resolveChartColor(dp.find("solidFill"));
            if (css) colors.push(css.replace(/^#/, "").toUpperCase());
          }
        }
        if (colors.length > 0) {
          // 第二轮浅化变体（tint 0.35）：供扇区/数据点数量超过基础色数时循环取色
          const lighter = colors.map(hex => {
            const rgb = hexToRgb("#" + hex);
            return rgb ? rgbToHex(applyTintShade(rgb, 0.35, null)) : hex;
          });
          spec.palette = [...colors, ...lighter];
        }
      } else {
        const styleEl = findDeep(root, new Set(["chartStyle"])) ?? root;
        const area = styleEl.find("chartArea") ?? findDeep(styleEl, new Set(["chartArea"]));
        const css = this.resolveChartColor(area?.find("spPr")?.find("solidFill"));
        if (css) spec.background = css;
      }
    }
  }

  private loadChart(relTarget: string, w: number, h: number): DocChart | undefined {
    const sc = this.sc;
    const chartPath = resolvePart("word/", relTarget);
    const root = this.readXmlPart(chartPath);
    if (!root) return undefined;
    const themeColors: Record<string, string> = {};
    for (const [k, v] of Object.entries(sc.theme)) themeColors[k] = v.replace(/^#/, "").toUpperCase();
    const spec = parseChartSpace(root, { themeColors });
    this.applyChartRels(chartPath, spec);
    for (const issue of spec.issues ?? []) sc.warnOnce(issue.code, issue.message);
    return { spec, w: w > 0 ? w : 240, h: h > 0 ? h : 140 };
  }

  private loadDiagram(holder: XmlElement, w: number, h: number): DocDiagram | undefined {
    const sc = this.sc;
    const width = w > 0 ? w : 240;
    const height = h > 0 ? h : 140;
    const relIds = findDeep(holder, new Set(["relIds"]));
    const dmRid = relIds?.attr("r:dm") ?? relIds?.attrLocal("dm");
    const dataRel = dmRid ? sc.rels.get(dmRid) : undefined;
    const dataPath = dataRel && !dataRel.external ? resolvePart("word/", dataRel.target) : undefined;
    const dataRoot = dataPath ? this.readXmlPart(dataPath) : undefined;
    // 查找 diagramDrawing 关系（document rels 中 type 含 diagramDrawing，按 dataN ↔ drawingN 编号匹配）
    let drawingPath: string | undefined;
    for (const rel of sc.rels.values()) {
      if (rel.external) continue;
      if (!/diagramDrawing/i.test(rel.type) && !/\/diagrams\/drawing\d*\.xml$/i.test(rel.target)) continue;
      const p = resolvePart("word/", rel.target);
      if (dataPath) {
        const m = /data(\d*)\.xml$/i.exec(dataPath);
        const n = m?.[1] ?? "";
        if (n === "" || p.toLowerCase().endsWith(`drawing${n}.xml`)) {
          drawingPath = p;
          break;
        }
      }
      if (!drawingPath) drawingPath = p;
    }
    if (!drawingPath && dataPath) {
      const guess = dataPath.replace(/data(\d*)\.xml$/i, "drawing$1.xml");
      if (guess !== dataPath) drawingPath = guess;
    }
    const drawingRoot = drawingPath ? this.readXmlPart(drawingPath) : undefined;
    const shapes = parseDocDiagramShapes(drawingRoot, dataRoot, width, height, name => resolveThemeColor(name, sc.theme));
    if (!drawingRoot && shapes.length === 0) return undefined;
    const dgm: DocDiagram = { w: width, h: height, shapes };
    if (dataRoot) {
      const texts: string[] = [];
      collectAllText(dataRoot, texts, 20);
      if (texts.length > 0) dgm.label = texts.join(" ");
    }
    return dgm;
  }

  /* ---------- 图片 ---------- */

  private loadImage(rid: string | undefined, w: number, h: number, alt: string | undefined): DocRun {
    const sc = this.sc;
    const width = w > 0 ? w : 120;
    const height = h > 0 ? h : 90;
    const placeholder = (label: string): DocRun => ({ text: "", image: { w: width, h: height, label } });
    if (!rid) return placeholder("[图片]");
    const rel = sc.rels.get(rid);
    if (!rel) {
      sc.warnOnce("word.image", "文档中的部分图片缺失，已按占位展示");
      return placeholder("[图片缺失]");
    }
    if (rel.external) {
      // 外链图片：交给渲染器直接按 URL 加载
      const img: NonNullable<DocRun["image"]> = { w: width, h: height, externalSrc: rel.target };
      if (alt) img.label = alt;
      return { text: "", image: img };
    }
    const path = resolvePart("word/", rel.target);
    let entryName: string | undefined;
    if (sc.zip.has(path)) {
      entryName = path;
    } else {
      const lower = path.toLowerCase();
      entryName = sc.zip.names().find(n => n.toLowerCase() === lower);
    }
    if (!entryName) {
      sc.warnOnce("word.image", "文档中的部分图片缺失，已按占位展示");
      return placeholder("[图片缺失]");
    }
    let assetResult: { data: Uint8Array } | { lazy: LazyAssetRef };
    try {
      assetResult = sc.zip.readAsset(entryName);
    } catch {
      sc.warnOnce("word.image", "文档中的部分图片缺失，已按占位展示");
      return placeholder("[图片缺失]");
    }
    if ("lazy" in assetResult) {
      // 稀疏模式延迟媒体条目：解析阶段仅登记引用与 MIME，渲染阶段按需读取
      const lazyRef = assetResult.lazy;
      const mime = lazyRef.mime ?? guessImageMimeByName(entryName);
      if (!mime) {
        sc.warnOnce("word.image", "文档中的图片数据损坏或格式未知，已按占位展示");
        return placeholder("[图片无法预览]");
      }
      const key = `img${++sc.imageCounter}`;
      sc.assets[key] = { lazy: lazyRef, mime };
      const img: { asset?: string; w: number; h: number; label?: string } = { asset: key, w: width, h: height };
      if (alt) img.label = alt;
      return { text: "", image: img };
    }
    const bytes = assetResult.data;
    if (bytes.length === 0) {
      sc.warnOnce("word.image", "文档中的部分图片缺失，已按占位展示");
      return placeholder("[图片缺失]");
    }
    const mime = sniffImageMime(bytes);
    if (!mime) {
      // 魔数无法识别：数据损坏或格式未知
      sc.warnOnce("word.image", "文档中的图片数据损坏或格式未知，已按占位展示");
      return placeholder("[图片无法预览]");
    }
    const key = `img${++sc.imageCounter}`;
    sc.assets[key] = { data: bytes, mime };
    const img: { asset?: string; w: number; h: number; label?: string } = { asset: key, w: width, h: height };
    if (alt) img.label = alt;
    return { text: "", image: img };
  }

  /** 读取 DrawingML 颜色（solidFill 的直接子 srgbClr / schemeClr） */
  private parseDrawingColor(fillEl: XmlElement | undefined): string | undefined {
    if (!fillEl) return undefined;
    const srgb = fillEl.find("srgbClr")?.attrLocal("val");
    if (srgb && /^[0-9a-fA-F]{6}$/.test(srgb)) return "#" + srgb.toLowerCase();
    const scheme = fillEl.find("schemeClr")?.attrLocal("val");
    if (scheme) {
      const c = resolveThemeColor(scheme, this.sc.theme);
      if (c) return c;
    }
    return undefined;
  }

  /** 从 drawing 容器（含 txbxContent）解析文本框：wps:spPr 填充/边框 + bodyPr 内边距/对齐 */
  private parseTextBoxNode(holder: XmlElement, w: number, h: number, float?: DocFloat): DocTextBox | undefined {
    const txbx = findDeep(holder, new Set(["txbxContent"]));
    if (!txbx) return undefined;
    const sc = this.sc;
    const blocks = this.parseBlocks(txbx).filter(b => b.kind !== "pageBreak");
    const tb: DocTextBox = {
      w: w > 0 ? w : 160,
      h: h > 0 ? h : 40,
      blocks
    };
    const spPr = findDeep(holder, new Set(["spPr"]));
    if (spPr) {
      const fillColor = this.parseDrawingColor(spPr.find("solidFill"));
      if (fillColor) tb.fill = fillColor;
      const ln = spPr.find("ln");
      if (ln && !ln.find("noFill")) {
        const lnColor = this.parseDrawingColor(ln.find("solidFill")) ?? "#000000";
        const lnW = numOpt(ln.attrLocal("w"));
        tb.line = {
          color: lnColor,
          widthPx: Math.max(0.5, lnW !== undefined ? emuToPx(lnW) : 1)
        };
      }
    }
    const bodyPr = findDeep(holder, new Set(["bodyPr"]));
    if (bodyPr) {
      if (bodyPr.find("spAutoFit")) tb.autoFit = true;
      const anc = bodyPr.attrLocal("anchor");
      if (anc === "t") tb.vAlign = "top";
      else if (anc === "ctr") tb.vAlign = "center";
      else if (anc === "b") tb.vAlign = "bottom";
      const l = numOpt(bodyPr.attrLocal("lIns"));
      const t = numOpt(bodyPr.attrLocal("tIns"));
      const r = numOpt(bodyPr.attrLocal("rIns"));
      const b = numOpt(bodyPr.attrLocal("bIns"));
      if (l !== undefined || t !== undefined || r !== undefined || b !== undefined) {
        tb.paddingPx = [
          t !== undefined ? Math.max(0, emuToPx(t)) : 4.8,
          r !== undefined ? Math.max(0, emuToPx(r)) : 9.6,
          b !== undefined ? Math.max(0, emuToPx(b)) : 4.8,
          l !== undefined ? Math.max(0, emuToPx(l)) : 9.6
        ];
      }
    }
    if (float) tb.float = float;
    void sc;
    return tb;
  }

  private parseDrawing(drEl: XmlElement): DocRun | undefined {
    const sc = this.sc;
    const holder = findDeep(drEl, new Set(["inline", "anchor"]));
    if (!holder) return undefined;
    const isAnchor = holder.local === "anchor";
    const float = isAnchor ? parseAnchorFloat(holder) : undefined;
    const extent = holder.find("extent");
    const w = emuToPx(parseNum(extent?.attrLocal("cx")));
    const h = emuToPx(parseNum(extent?.attrLocal("cy")));
    const docPr = holder.find("docPr");
    const alt = docPr?.attrLocal("descr") || docPr?.attrLocal("title") || undefined;

    const graphicData = findDeep(holder, new Set(["graphicData"]));
    const uri = (graphicData?.attrLocal("uri") ?? "").toLowerCase();
    if (uri.includes("chart")) {
      const chartRef = findDeep(holder, new Set(["chart"]));
      const rid = chartRef?.attr("r:id") ?? chartRef?.attrLocal("id");
      const rel = rid ? sc.rels.get(rid) : undefined;
      const chart = rel && !rel.external ? this.loadChart(rel.target, w, h) : undefined;
      if (chart) {
        if (float) chart.float = float;
        return { text: "", chart };
      }
      const img: NonNullable<DocRun["image"]> = { w: w > 0 ? w : 240, h: h > 0 ? h : 140, label: "[图表暂不支持预览]" };
      if (float) img.float = float;
      return { text: "", image: img };
    }
    if (uri.includes("diagram")) {
      const dgm = this.loadDiagram(holder, w, h);
      if (dgm) {
        if (float) dgm.float = float;
        return { text: "", diagram: dgm };
      }
      const img: NonNullable<DocRun["image"]> = { w: w > 0 ? w : 240, h: h > 0 ? h : 140, label: "[SmartArt 暂不支持预览]" };
      if (float) img.float = float;
      return { text: "", image: img };
    }
    // 文本框 / 形状内文字（wps:wsp / VML fallback / 组形状）
    const txbx = findDeep(holder, new Set(["txbxContent"]));
    if (txbx) {
      const tb = this.parseTextBoxNode(holder, w, h, float);
      if (tb) return { text: "", textbox: tb };
    }
    // DrawingML 直线形状（wps:wsp a:prstGeom prst="line"）
    const prstGeom = findDeep(holder, new Set(["prstGeom"]));
    const prst = prstGeom?.attrLocal("prst");
    if (prst === "line" || prst === "straightConnector1") {
      const spPr = findDeep(holder, new Set(["spPr"]));
      const ln = spPr?.find("ln");
      const xfrm = spPr?.find("xfrm");
      const off = xfrm?.find("off");
      const ext = xfrm?.find("ext");
      const offX = numOpt(off?.attrLocal("x")) ?? 0;
      const offY = numOpt(off?.attrLocal("y")) ?? 0;
      const extCx = numOpt(ext?.attrLocal("cx")) ?? numOpt(extent?.attrLocal("cx")) ?? 0;
      const extCy = numOpt(ext?.attrLocal("cy")) ?? numOpt(extent?.attrLocal("cy")) ?? 0;
      let x1Px = emuToPx(offX);
      let y1Px = emuToPx(offY);
      let x2Px = emuToPx(offX + extCx);
      let y2Px = emuToPx(offY + extCy);
      const flipH = xfrm?.attrLocal("flipH");
      const flipV = xfrm?.attrLocal("flipV");
      if (flipH === "1" || flipH === "true") {
        const t = x1Px;
        x1Px = x2Px;
        x2Px = t;
      }
      if (flipV === "1" || flipV === "true") {
        const t = y1Px;
        y1Px = y2Px;
        y2Px = t;
      }
      const lnW = numOpt(ln?.attrLocal("w"));
      const lineFloat: DocFloat = float ?? {
        relativeH: "column",
        relativeV: "paragraph",
        wrap: "none"
      };
      const vline: DocVLine = {
        x1Px,
        y1Px,
        x2Px,
        y2Px,
        color: this.parseDrawingColor(ln?.find("solidFill")) ?? "#000000",
        widthPx: Math.max(0.5, lnW !== undefined ? emuToPx(lnW) : 1),
        float: lineFloat
      };
      return { text: "", vline };
    }
    if (uri.includes("ole") || uri.includes("package") || uri.includes("ms-office")) {
      // OLE 对象优先使用内嵌预览图（p:oleObj/p:pic → a:blip 的 r:embed / r:link）
      const pic = findDeep(holder, new Set(["pic"]));
      const blip = pic ? findDeep(pic, new Set(["blip"])) : findDeep(holder, new Set(["blip"]));
      const rid = blip ? blip.attrLocal("embed") ?? blip.attrLocal("link") : undefined;
      const rel = rid ? sc.rels.get(rid) : undefined;
      if (rid && rel) {
        let pw = w;
        let ph = h;
        if (pw <= 0 || ph <= 0) {
          // wp:extent 缺失时退回预览 pic 的 spPr/xfrm/ext（EMU→px）
          const ext = pic?.find("spPr")?.find("xfrm")?.find("ext");
          const cx = numOpt(ext?.attrLocal("cx"));
          const cy = numOpt(ext?.attrLocal("cy"));
          if (cx !== undefined) pw = emuToPx(cx);
          if (cy !== undefined) ph = emuToPx(cy);
        }
        const run = this.loadImage(rid, pw, ph, alt);
        if (run.image && (run.image.asset || run.image.externalSrc)) {
          if (float && run.image) run.image.float = float;
          return run;
        }
      }
      const progId = this.findOleProgId(holder);
      sc.warnOnce("word.object", "文档中的嵌入对象暂不支持预览，已按占位展示");
      const img: NonNullable<DocRun["image"]> = {
        w: w > 0 ? w : 160,
        h: h > 0 ? h : 32,
        label: this.objectPlaceholderLabel(progId)
      };
      if (float) img.float = float;
      return { text: "", image: img };
    }
    const blip = findDeep(holder, new Set(["blip"]));
    if (!blip) return undefined;
    const rid = blip.attrLocal("embed") ?? blip.attrLocal("link");
    const run = this.loadImage(rid, w, h, alt);
    if (float && run.image) run.image.float = float;
    return run;
  }

  private parsePict(pictEl: XmlElement, _sizePt: number): DocRun[] {
    const runs: DocRun[] = [];
    const shapes: XmlElement[] = [];
    const lines: XmlElement[] = [];
    const scan = (el: XmlElement): void => {
      for (const c of el.children) {
        if (
          c.local === "shape" ||
          c.local === "rect" ||
          c.local === "roundrect" ||
          c.local === "oval" ||
          c.local === "image"
        ) {
          shapes.push(c);
        } else if (c.local === "line") {
          lines.push(c);
        } else if (c.local === "group" || c.local === "pict") {
          scan(c);
        }
      }
    };
    scan(pictEl);

    for (const line of lines) {
      const sm = parseVmlStyleMap(line.attrLocal("style"));
      const from = parseVmlPointPx(line.attrLocal("from"));
      const to = parseVmlPointPx(line.attrLocal("to"));
      if (!from || !to) continue;
      const baseX = parseVmlOffsetPx(sm["left"]) + parseVmlOffsetPx(sm["margin-left"]);
      const baseY = parseVmlOffsetPx(sm["top"]) + parseVmlOffsetPx(sm["margin-top"]);
      const color = looseColor(line.attrLocal("strokecolor") ?? sm["stroke-color"] ?? sm["stroke"]) ?? "#000000";
      const widthPx = Math.max(
        0.5,
        parseVmlLengthPx(line.attrLocal("strokeweight") ?? sm["stroke-width"] ?? "1pt") ?? 1
      );
      const float: DocFloat = { xPx: baseX, yPx: baseY, relativeH: "column", relativeV: "paragraph", wrap: "none" };
      const zRaw = numOpt(sm["z-index"]);
      if (zRaw !== undefined) float.z = zRaw;
      const vline: DocVLine = {
        x1Px: from.x,
        y1Px: from.y,
        x2Px: to.x,
        y2Px: to.y,
        color,
        widthPx,
        float
      };
      runs.push({ text: "", vline });
    }

    for (const shape of shapes) {
      const style = shape.attrLocal("style");
      const styleMap = parseVmlStyleMap(style);
      const dims = parseVmlStyle(style);
      let float: DocFloat | undefined;
      if ((styleMap["position"] ?? "").toLowerCase() === "absolute") {
        float = {
          xPx: parseVmlOffsetPx(styleMap["left"]) + parseVmlOffsetPx(styleMap["margin-left"]),
          yPx: parseVmlOffsetPx(styleMap["top"]) + parseVmlOffsetPx(styleMap["margin-top"]),
          relativeH: "column",
          relativeV: "paragraph",
          wrap: "none"
        };
        const zRaw = numOpt(styleMap["z-index"]);
        if (zRaw !== undefined) float.z = zRaw;
      }
      const txbx = findDeep(shape, new Set(["txbxContent"]));
      if (txbx) {
        const blocks = this.parseBlocks(txbx).filter(b => b.kind !== "pageBreak");
        const tb: DocTextBox = {
          w: dims.widthPx ?? 160,
          h: dims.heightPx ?? 40,
          blocks
        };
        const fill = looseColor(shape.attrLocal("fillcolor") ?? styleMap["background-color"] ?? styleMap["background"]);
        if (fill) tb.fill = fill;
        const stroked = shape.attrLocal("stroked");
        const strokeColorRaw = shape.attrLocal("strokecolor") ?? styleMap["border-color"] ?? styleMap["border"];
        const strokeColor = stroked === "f" ? undefined : looseColor(strokeColorRaw);
        if (strokeColor) {
          const sw = parseVmlLengthPx(styleMap["border-width"] ?? styleMap["stroke-width"] ?? "1pt") ?? 1;
          tb.line = { color: strokeColor, widthPx: Math.max(0.5, sw) };
        }
        // VML textbox 的 inset（"left,top,right,bottom"，单位 pt/in 等；允许 0）
        const insetRaw = shape.find("textbox")?.attrLocal("inset");
        if (insetRaw) {
          const parts = insetRaw.split(/[\s,]+/).map(s => {
            const t = s.trim();
            if (!/^-?[\d.]+/.test(t)) return undefined;
            const n = parseFloat(t);
            if (!Number.isFinite(n)) return undefined;
            return n === 0 ? 0 : parseVmlLengthPx(t);
          });
          if (parts.length === 4 && parts.every(p => p !== undefined)) {
            const [l, t, r, b] = parts as [number, number, number, number];
            tb.paddingPx = [Math.max(0, t), Math.max(0, r), Math.max(0, b), Math.max(0, l)];
          }
        }
        if (float) tb.float = float;
        runs.push({ text: "", textbox: tb });
        continue;
      }
      const imagedata = findDeep(shape, new Set(["imagedata"]));
      if (!imagedata) continue;
      const rid = imagedata.attr("r:id") ?? imagedata.attrLocal("relid") ?? imagedata.attrLocal("id");
      const w = dims.widthPx ?? 120;
      const h = dims.heightPx ?? 90;
      const alt = imagedata.attrLocal("title") || undefined;
      const run = this.loadImage(rid, w, h, alt);
      if (float && run.image) run.image.float = float;
      runs.push(run);
    }
    return runs;
  }

  /* ---------- 表格 ---------- */

  parseTable(tblEl: XmlElement): DocTable {
    const sc = this.sc;
    const tblPr = tblEl.find("tblPr");
    const tblStyleId = tblPr?.find("tblStyle")?.attrLocal("val");
    const styleProps = tblStyleId ? sc.styles.table.get(tblStyleId) : undefined;
    let borders: DocTableBorders = { ...(styleProps?.borders ?? {}) };
    const direct = parseTableBorders(tblPr?.find("tblBorders"), sc.theme);
    borders = { ...borders, ...direct };
    const cellMarEl = tblPr?.find("tblCellMar");
    const cellMarginPx =
      parseCellMar(cellMarEl) ?? styleProps?.cellMarginPx;
    const cellMarTB = parseCellMarTB(cellMarEl);
    const cellMarginTopPx = cellMarTB.top ?? styleProps?.cellMarginTopPx;
    const cellMarginBottomPx = cellMarTB.bottom ?? styleProps?.cellMarginBottomPx;

    let grid = (tblEl.find("tblGrid")?.findAll("gridCol") ?? [])
      .map(gc => twipToPx(parseNum(gc.attrLocal("w"), 0)))
      .filter(w => w > 0);

    // 修订最终视图：跳过被删除的表格行（trPr/del）
    const trEls = tblEl.findAll("tr").filter(tr => {
      const trPr = tr.find("trPr");
      return !(trPr && trPr.find("del") && !trPr.find("ins"));
    });
    // 整表所有行均被删除：省略该表格
    if (trEls.length === 0) {
      return { kind: "table", colWidthsPx: grid, rows: [] };
    }
    // 固定布局且表宽 auto 时：列宽以首行单元格 tcW 为准（Word 行为），避免窄框表格被 tblGrid 拉成整行宽
    const tblWType = tblPr?.find("tblW")?.attrLocal("type") ?? "dxa";
    const tblLayoutType = tblPr?.find("tblLayout")?.attrLocal("type") ?? "autofit";
    if (tblWType === "auto" && tblLayoutType === "fixed" && trEls.length > 0) {
      const widths: number[] = [];
      let allKnown = true;
      for (const tc of trEls[0].findAll("tc")) {
        const span = Math.max(1, parseNum(tc.path("tcPr", "gridSpan")?.attrLocal("val"), 1));
        const tcW = tc.path("tcPr", "tcW");
        const w =
          tcW && (tcW.attrLocal("type") ?? "dxa") === "dxa" ? twipToPx(parseNum(tcW.attrLocal("w"), 0)) : 0;
        if (w <= 0) {
          allKnown = false;
          break;
        }
        for (let k = 0; k < span; k++) widths.push(w / span);
      }
      if (allKnown && widths.length > 0 && (grid.length === 0 || widths.length === grid.length)) {
        grid = widths;
      }
    }
    if (grid.length === 0) {
      // 退路：按首行 tcW 累加 + 列数推断
      const firstRow = trEls[0];
      const tcs = firstRow ? firstRow.findAll("tc") : [];
      let nCols = 0;
      const widths: number[] = [];
      for (const tc of tcs) {
        const span = Math.max(1, parseNum(tc.path("tcPr", "gridSpan")?.attrLocal("val"), 1));
        const tcW = tc.path("tcPr", "tcW");
        const w = tcW && (tcW.attrLocal("type") ?? "dxa") === "dxa" ? twipToPx(parseNum(tcW.attrLocal("w"), 0)) : 0;
        const per = w > 0 ? w / span : 96;
        for (let k = 0; k < span; k++) widths.push(per);
        nCols += span;
      }
      if (nCols === 0) {
        const tblW = tblPr?.find("tblW");
        const total = tblW && (tblW.attrLocal("type") ?? "dxa") === "dxa" ? twipToPx(parseNum(tblW.attrLocal("w"), 0)) : 0;
        grid = [total > 0 ? total : 480];
      } else {
        grid = widths;
      }
    }

    const rows: DocTableRow[] = [];
    const vMergeOwners: (DocTableCell | undefined)[] = [];

    for (const trEl of trEls) {
      const trPr = trEl.find("trPr");
      const row: DocTableRow = { cells: [] };
      const hVal = trPr?.find("trHeight")?.attrLocal("val");
      if (hVal !== undefined && parseNum(hVal) > 0) row.heightPx = twipToPx(parseNum(hVal));
      let col = 0;

      for (const tcEl of trEl.findAll("tc")) {
        const tcPr = tcEl.find("tcPr");
        const span = Math.max(1, parseNum(tcPr?.find("gridSpan")?.attrLocal("val"), 1));
        const vMergeEl = tcPr?.find("vMerge");
        const vMergeVal = vMergeEl ? (vMergeEl.attrLocal("val") ?? "continue") : undefined;
        const isContinue = !!vMergeEl && vMergeVal !== "restart";
        const isRestart = vMergeVal === "restart";

        const tcW = tcPr?.find("tcW");
        let widthPx = 0;
        if (tcW && (tcW.attrLocal("type") ?? "dxa") === "dxa") {
          widthPx = twipToPx(parseNum(tcW.attrLocal("w"), 0));
        }
        if (widthPx <= 0) {
          widthPx = 0;
          for (let k = 0; k < span; k++) widthPx += grid[col + k] ?? grid[grid.length - 1] ?? 96;
        }

        if (isContinue && vMergeOwners[col]) {
          const owner = vMergeOwners[col]!;
          owner.rowSpan += 1;
          row.cells.push({ colSpan: span, rowSpan: 1, covered: true, widthPx, blocks: [] });
        } else {
          const cell: DocTableCell = {
            colSpan: span,
            rowSpan: 1,
            widthPx,
            blocks: isContinue ? this.parseTableBlocks(tcEl) : this.parseBlocks(tcEl)
          };
          const shd = tcPr?.find("shd");
          const fill = shd ? parseWordColor(shd, sc.theme, "fill") : undefined;
          if (fill) cell.fill = fill;
          const va = tcPr?.find("vAlign")?.attrLocal("val");
          if (va === "top" || va === "center" || va === "bottom") cell.vAlign = va;
          const tcMar = tcPr?.find("tcMar");
          if (tcMar) {
            const topW = tcMar.find("top")?.attrLocal("w");
            if (topW !== undefined) cell.marginTopPx = twipToPx(parseNum(topW));
            const rightW = (tcMar.find("right") ?? tcMar.find("end"))?.attrLocal("w");
            if (rightW !== undefined) cell.marginRightPx = twipToPx(parseNum(rightW));
            const bottomW = tcMar.find("bottom")?.attrLocal("w");
            if (bottomW !== undefined) cell.marginBottomPx = twipToPx(parseNum(bottomW));
            const leftW = (tcMar.find("left") ?? tcMar.find("start"))?.attrLocal("w");
            if (leftW !== undefined) cell.marginLeftPx = twipToPx(parseNum(leftW));
          }
          const tcBorders = tcPr?.find("tcBorders");
          if (tcBorders) {
            const cbs: DocCellBorders = {};
            const top = parseBorder(tcBorders.find("top"), sc.theme);
            if (top) cbs.top = top;
            const bottom = parseBorder(tcBorders.find("bottom"), sc.theme);
            if (bottom) cbs.bottom = bottom;
            const left = parseBorder(tcBorders.find("left") ?? tcBorders.find("start"), sc.theme);
            if (left) cbs.left = left;
            const right = parseBorder(tcBorders.find("right") ?? tcBorders.find("end"), sc.theme);
            if (right) cbs.right = right;
            const tl2br = parseBorder(tcBorders.find("tl2br"), sc.theme);
            if (tl2br) cbs.tl2br = tl2br;
            const tr2bl = parseBorder(tcBorders.find("tr2bl"), sc.theme);
            if (tr2bl) cbs.tr2bl = tr2bl;
            if (Object.keys(cbs).length) cell.borders = cbs;
          }
          row.cells.push(cell);
          if (isRestart) {
            for (let k = 0; k < span; k++) vMergeOwners[col + k] = cell;
          } else {
            for (let k = 0; k < span; k++) vMergeOwners[col + k] = undefined;
          }
        }
        col += span;
      }
      rows.push(row);
    }

    const table: DocTable = { kind: "table", colWidthsPx: grid, rows };
    if (tblLayoutType === "fixed") table.fixedLayout = true;
    const tblWEl = tblPr?.find("tblW");
    if (tblWEl && (tblWEl.attrLocal("type") ?? "dxa") === "dxa") {
      const w = twipToPx(parseNum(tblWEl.attrLocal("w"), 0));
      if (w > 0) table.widthPx = w;
    }
    const jc = tblPr?.find("jc")?.attrLocal("val");
    if (jc) {
      const a = mapJc(jc);
      if (a) table.align = a;
    }
    if (Object.keys(borders).length) table.borders = borders;
    if (cellMarginPx !== undefined) table.cellMarginPx = cellMarginPx;
    if (cellMarginTopPx !== undefined) table.cellMarginTopPx = cellMarginTopPx;
    if (cellMarginBottomPx !== undefined) table.cellMarginBottomPx = cellMarginBottomPx;
    const tblpPr = tblPr?.find("tblpPr");
    if (tblpPr) {
      const ft: DocFloatTable = {};
      const tblpX = numOpt(tblpPr.attrLocal("tblpX"));
      if (tblpX !== undefined) ft.xPx = twipToPx(tblpX);
      const tblpY = numOpt(tblpPr.attrLocal("tblpY"));
      if (tblpY !== undefined) ft.yPx = twipToPx(tblpY);
      const xSpec = tblpPr.attrLocal("tblpXSpec");
      if (xSpec === "center") ft.alignH = "center";
      else if (xSpec === "right" || xSpec === "outside") ft.alignH = "right";
      else if (xSpec === "left" || xSpec === "inside") ft.alignH = "left";
      const ySpec = tblpPr.attrLocal("tblpYSpec");
      if (ySpec === "center") ft.alignV = "center";
      else if (ySpec === "bottom" || ySpec === "outside") ft.alignV = "bottom";
      else if (ySpec === "top" || ySpec === "inside") ft.alignV = "top";
      const horz = tblpPr.attrLocal("horzAnchor");
      if (horz === "page" || horz === "margin" || horz === "text") ft.relativeH = horz;
      const vert = tblpPr.attrLocal("vertAnchor");
      if (vert === "page" || vert === "margin" || vert === "text") ft.relativeV = vert;
      const lft = numOpt(tblpPr.attrLocal("leftFromText"));
      if (lft !== undefined) ft.leftFromTextPx = twipToPx(lft);
      const rgt = numOpt(tblpPr.attrLocal("rightFromText"));
      if (rgt !== undefined) ft.rightFromTextPx = twipToPx(rgt);
      const top = numOpt(tblpPr.attrLocal("topFromText"));
      if (top !== undefined) ft.topFromTextPx = twipToPx(top);
      const bottom = numOpt(tblpPr.attrLocal("bottomFromText"));
      if (bottom !== undefined) ft.bottomFromTextPx = twipToPx(bottom);
      if (Object.keys(ft).length > 0) table.floatTable = ft;
    }
    return table;
  }

  private parseTableBlocks(tcEl: XmlElement): DocBlock[] {
    const blocks = this.parseBlocks(tcEl);
    // 表内不出现 pageBreak：过滤掉并转空段
    return blocks.filter(b => b.kind !== "pageBreak");
  }

  /* ---------- 块容器 ---------- */

  parseBlocks(container: XmlElement): DocBlock[] {
    const blocks: DocBlock[] = [];
    const sc = this.sc;
    // 修订最终视图：段落标记被删除的段落与下一保留段合并；无可见内容则整段省略
    const pendingRuns: DocRun[] = [];
    const flushPending = (): void => {
      if (pendingRuns.length === 0) return;
      blocks.push({ kind: "paragraph", runs: pendingRuns.splice(0) });
    };
    const walk = (parent: XmlElement): void => {
      for (const child of parent.children) {
        if (child.local === "p") {
          const secIdx = sc.sections.length;
          const sectPr = child.path("pPr", "sectPr");
          if (isParagraphMarkDeleted(child)) {
            if (sectPr) sc.sections.push(parseSectPrEl(sectPr));
            if (paragraphHasVisibleContent(child)) {
              // 合并段不推进列表编号：编号与段落属性以紧随其后的保留段为准
              const prevNumState = sc.numState;
              sc.numState = new Map([...prevNumState].map(([k, v]) => [k, [...v]]));
              const para = this.parseParagraph(child);
              sc.numState = prevNumState;
              pendingRuns.push(...para.runs);
            }
            continue;
          }
          const para = this.parseParagraph(child);
          if (pendingRuns.length) para.runs = [...pendingRuns.splice(0), ...para.runs];
          para.sectionIndex = secIdx;
          blocks.push(para);
          if (sectPr) {
            sc.sections.push(parseSectPrEl(sectPr));
          }
        } else if (child.local === "tbl") {
          flushPending();
          const table = this.parseTable(child);
          if (table.rows.length === 0) continue;
          table.sectionIndex = sc.sections.length;
          blocks.push(table);
        } else if (child.local === "sdt") {
          const content = child.find("sdtContent");
          if (content) walk(content);
        } else if (child.local === "sectPr") {
          sc.sections.push(parseSectPrEl(child));
        }
      }
    };
    walk(container);
    flushPending();
    return blocks;
  }
}

/** 段落标记在修订中被删除（且未被重新插入） */
function isParagraphMarkDeleted(pEl: XmlElement): boolean {
  const rPr = pEl.path("pPr", "rPr");
  if (!rPr) return false;
  return !!rPr.find("del") && !rPr.find("ins");
}

/** 最终视图下段落是否仍有可见内容（忽略 w:del / w:moveFrom 内被删内容） */
function paragraphHasVisibleContent(el: XmlElement): boolean {
  for (const c of el.children) {
    const local = c.local;
    if (local === "del" || local === "moveFrom" || local === "pPr" || local === "delText") continue;
    if (local === "t") {
      if ((c.text ?? "").length > 0) return true;
      continue;
    }
    if (
      local === "drawing" ||
      local === "pict" ||
      local === "object" ||
      local === "sym" ||
      local === "tab" ||
      local === "br" ||
      local === "cr" ||
      local === "ptab" ||
      local === "noBreakHyphen" ||
      local === "softHyphen" ||
      local === "footnoteReference" ||
      local === "endnoteReference"
    ) {
      return true;
    }
    if (paragraphHasVisibleContent(c)) return true;
  }
  return false;
}

/* ============================ 分节属性 ============================ */

function parseSectPrEl(el: XmlElement): SectSetup {
  const out: SectSetup = {
    pageWidthPx: DEFAULT_PAGE.widthPx,
    pageHeightPx: DEFAULT_PAGE.heightPx,
    marginTopPx: DEFAULT_PAGE.marginPx,
    marginRightPx: DEFAULT_PAGE.marginPx,
    marginBottomPx: DEFAULT_PAGE.marginPx,
    marginLeftPx: DEFAULT_PAGE.marginPx,
    headerRids: {},
    footerRids: {}
  };
  const pgSz = el.find("pgSz");
  const w = parseNum(pgSz?.attrLocal("w"));
  const h = parseNum(pgSz?.attrLocal("h"));
  if (w >= 1000 && w <= 120000) out.pageWidthPx = twipToPx(w);
  if (h >= 1000 && h <= 120000) out.pageHeightPx = twipToPx(h);
  const pgMar = el.find("pgMar");
  if (pgMar) {
    const read = (name: string): number | undefined => {
      const raw = pgMar.attrLocal(name);
      if (raw === undefined) return undefined;
      const n = parseNum(raw, NaN);
      if (!Number.isFinite(n)) return undefined;
      const px = twipToPx(Math.abs(n));
      return Math.min(px, Math.max(out.pageWidthPx, out.pageHeightPx) / 2);
    };
    const top = read("top");
    if (top !== undefined) out.marginTopPx = top;
    const right = read("right");
    if (right !== undefined) out.marginRightPx = right;
    const bottom = read("bottom");
    if (bottom !== undefined) out.marginBottomPx = bottom;
    const left = read("left");
    if (left !== undefined) out.marginLeftPx = left;
    const header = pgMar.attrLocal("header");
    if (header !== undefined) out.headerDistancePx = twipToPx(Math.abs(parseNum(header)));
    const footer = pgMar.attrLocal("footer");
    if (footer !== undefined) out.footerDistancePx = twipToPx(Math.abs(parseNum(footer)));
  }
  // 起始方式
  const typeVal = el.find("type")?.attrLocal("val");
  if (typeVal === "nextPage" || typeVal === "continuous" || typeVal === "evenPage" || typeVal === "oddPage") {
    out.type = typeVal;
  }
  // 首页独立页眉页脚
  if (parseOnOff(el.find("titlePg"))) out.titlePg = true;
  if (parseOnOff(el.find("facingPages"))) out.facingPages = true;
  // 文档网格（type=lines/linesAndChars/snapToChars 时 linePitch 为单行网格高度）
  const docGrid = el.find("docGrid");
  const gridType = docGrid?.attrLocal("type") ?? "default";
  if (docGrid && gridType !== "default") {
    const linePitch = numOpt(docGrid.attrLocal("linePitch"));
    if (linePitch !== undefined && linePitch > 0 && linePitch <= 4000) {
      out.gridLinePx = twipToPx(linePitch);
    }
  }
  // 分栏
  const cols = el.find("cols");
  if (cols) {
    const colEls = cols.findAll("col");
    const numAttr = cols.attrLocal("num");
    const numParsed = numAttr !== undefined ? parseNum(numAttr, 1) : Math.max(1, colEls.length);
    const num = Math.max(1, Math.floor(numParsed));
    if (num > 1) {
      const spaceAttr = cols.attrLocal("space") ?? colEls[0]?.attrLocal("space");
      const spacePx = spaceAttr !== undefined ? Math.max(0, twipToPx(parseNum(spaceAttr, 720))) : 48;
      const col: DocColumns = { num, spacePx };
      const sepAttr = cols.attrLocal("sep");
      if (sepAttr === "1" || sepAttr === "true") col.sep = true;
      const widthsPx = colEls
        .map(c => twipToPx(parseNum(c.attrLocal("w"), 0)))
        .filter(wx => wx > 0);
      if (widthsPx.length === num) col.widthsPx = widthsPx;
      out.columns = col;
    }
  }
  // 页眉页脚引用（按类型收集）
  for (const href of el.findAll("headerReference")) {
    const t = (href.attrLocal("type") ?? "default") as HfRefKind;
    const rid = href.attrLocal("id");
    if (rid && (t === "default" || t === "first" || t === "even")) out.headerRids[t] = rid;
  }
  for (const fref of el.findAll("footerReference")) {
    const t = (fref.attrLocal("type") ?? "default") as HfRefKind;
    const rid = fref.attrLocal("id");
    if (rid && (t === "default" || t === "first" || t === "even")) out.footerRids[t] = rid;
  }
  return out;
}

/** 读取节属性中脚注/尾注编号格式与起始值 */
function parseNoteNumbering(
  sectPr: XmlElement | undefined,
  tag: "footnotePr" | "endnotePr"
): { fmt: string; start: number } {
  const pr = sectPr?.find(tag);
  const fmt = pr?.find("numFmt")?.attrLocal("val") ?? "decimal";
  const start = parseNum(pr?.find("numStart")?.attrLocal("val"), 1);
  return { fmt, start: Number.isFinite(start) ? start : 1 };
}

/* ============================ 入口 ============================ */

export function parseDocx(zip: ZipArchive, ctx: ParseContext): DocDocument {
  ctx.progress(0.05, "读取文档结构");
  const docPath = "word/document.xml";
  if (!zip.has(docPath)) {
    throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "压缩包中缺少 word/document.xml，不是有效的 DOCX 文档");
  }
  const docXml = parseXml(zip.text(docPath));
  const body = docXml.find("body") ?? (docXml.local === "body" ? docXml : undefined);
  if (!body) throw new OpenLoomFileViewerError("CORRUPT", "DOCX 的 document.xml 缺少 body");

  ctx.throwIfAborted();
  const rels = parseRels(zip, docPath);

  // 主题
  let theme: Record<string, string> = {};
  const themeRel = [...rels.values()].find(r => r.type.endsWith("/theme"));
  const themePath = themeRel ? resolvePart("word/", themeRel.target) : "word/theme/theme1.xml";
  if (zip.has(themePath)) {
    try {
      theme = parseTheme(parseXml(zip.text(themePath)));
    } catch {
      theme = {};
    }
  }

  // 样式
  let styles: Styles;
  if (zip.has("word/styles.xml")) {
    try {
      styles = parseStyles(parseXml(zip.text("word/styles.xml")), theme);
    } catch {
      ctx.warn("word.styles", "styles.xml 解析失败，已按默认样式展示");
      styles = parseStyles(undefined, theme);
    }
  } else {
    styles = parseStyles(undefined, theme);
  }

  // 编号
  let numbering: NumberingState;
  if (zip.has("word/numbering.xml")) {
    try {
      numbering = new NumberingState(parseXml(zip.text("word/numbering.xml")));
    } catch {
      ctx.warn("word.numbering", "numbering.xml 解析失败，列表将不显示编号");
      numbering = new NumberingState();
    }
  } else {
    numbering = new NumberingState();
  }

  const warned = new Set<string>();
  const sc: StyleCtx = {
    zip,
    theme,
    styles,
    numbering,
    numState: new Map(),
    rels,
    assets: {},
    imageCounter: 0,
    sections: [],
    warnOnce: (code, message) => {
      if (warned.has(code)) return;
      warned.add(code);
      ctx.warn(code, message);
    },
    footnotes: {},
    endnotes: {},
    footnoteCounter: { n: 0 },
    endnoteCounter: { n: 0 },
    footnoteFmt: "decimal",
    footnoteStart: 1,
    endnoteFmt: "decimal",
    endnoteStart: 1
  };

  // 脚注 / 尾注编号格式（取正文末节 sectPr 的 footnotePr/endnotePr）
  const bodySectPr = body.find("sectPr");
  const gridLinePitch = numOpt(bodySectPr?.find("docGrid")?.attrLocal("linePitch"));
  if (gridLinePitch !== undefined && gridLinePitch > 0) sc.gridLinePt = gridLinePitch / 20;
  const fNum = parseNoteNumbering(bodySectPr, "footnotePr");
  sc.footnoteFmt = fNum.fmt;
  sc.footnoteStart = fNum.start;
  const eNum = parseNoteNumbering(bodySectPr, "endnotePr");
  sc.endnoteFmt = eNum.fmt;
  sc.endnoteStart = eNum.start;

  // settings.xml：奇偶页不同页眉页脚
  let evenAndOdd = false;
  if (zip.has("word/settings.xml")) {
    try {
      const st = parseXml(zip.text("word/settings.xml"));
      if (parseOnOff(st.find("evenAndOddHeaders"))) evenAndOdd = true;
    } catch {
      evenAndOdd = false;
    }
  }

  // 脚注 / 尾注部件解析（跳过分隔符类条目）
  const parseNotesPart = (kind: "footnote" | "endnote"): Record<string, DocNote> => {
    const out: Record<string, DocNote> = {};
    const suffix = kind === "footnote" ? "/footnotes" : "/endnotes";
    const rel = [...rels.values()].find(r => r.type.endsWith(suffix));
    const path = rel ? resolvePart("word/", rel.target) : kind === "footnote" ? "word/footnotes.xml" : "word/endnotes.xml";
    if (!zip.has(path)) return out;
    const savedRels = sc.rels;
    const savedNumState = sc.numState;
    const savedSecLen = sc.sections.length;
    try {
      const root = parseXml(zip.text(path));
      sc.rels = parseRels(zip, path);
      sc.numState = new Map();
      const partParser = new DocxParser(sc, ctx);
      for (const el of root.findAll(kind)) {
        const id = el.attrLocal("id");
        if (id === undefined) continue;
        const t = el.attrLocal("type");
        if (t === "separator" || t === "continuationSeparator" || t === "continuationNotice") continue;
        const noteBlocks = partParser.parseBlocks(el).filter(b => b.kind !== "pageBreak");
        if (noteBlocks.length === 0) continue;
        out[id] = { blocks: noteBlocks };
      }
    } catch {
      // 脚注/尾注内容解析失败时忽略该部件（不告警）
    } finally {
      sc.rels = savedRels;
      sc.numState = savedNumState;
      sc.sections.length = savedSecLen;
    }
    return out;
  };
  sc.footnotes = parseNotesPart("footnote");
  sc.endnotes = parseNotesPart("endnote");

  ctx.progress(0.2, "解析正文");
  const parser = new DocxParser(sc, ctx);
  const blocks = parser.parseBlocks(body);
  ctx.throwIfAborted();

  ctx.progress(0.7, "解析页眉页脚");
  const setups = sc.sections.length > 0 ? sc.sections : [defaultSect()];

  const hfCache = new Map<string, DocHeaderFooter | undefined>();
  const parseHeaderFooter = (
    rid: string | undefined,
    tag: "header" | "footer",
    distancePx?: number
  ): DocHeaderFooter | undefined => {
    if (!rid) return undefined;
    const cacheKey = `${tag}|${rid}|${distancePx ?? ""}`;
    if (hfCache.has(cacheKey)) return hfCache.get(cacheKey);
    const finish = (v: DocHeaderFooter | undefined): DocHeaderFooter | undefined => {
      hfCache.set(cacheKey, v);
      return v;
    };
    const rel = rels.get(rid);
    if (!rel || rel.external) return finish(undefined);
    const path = resolvePart("word/", rel.target);
    if (!zip.has(path)) return finish(undefined);
    const savedRels = sc.rels;
    const savedNumState = sc.numState;
    const savedSecLen = sc.sections.length;
    try {
      const root = parseXml(zip.text(path));
      const container = root.local === "hdr" || root.local === "ftr" ? root : root.find("hdr") ?? root.find("ftr") ?? root;
      // 页眉页脚使用自己的关系表（图片）
      sc.rels = parseRels(zip, path);
      sc.numState = new Map();
      const part = new DocxParser(sc, ctx);
      const partBlocks = part.parseBlocks(container).filter(b => b.kind !== "pageBreak");
      if (partBlocks.length === 0) return finish(undefined);
      const hf: DocHeaderFooter = { blocks: partBlocks };
      if (distancePx !== undefined) hf.distancePx = distancePx;
      return finish(hf);
    } catch {
      sc.warnOnce("word.header", `${tag === "header" ? "页眉" : "页脚"}解析失败，已忽略`);
      return finish(undefined);
    } finally {
      sc.rels = savedRels;
      sc.numState = savedNumState;
      sc.sections.length = savedSecLen;
    }
  };

  // 逐节构建 DocSection：页眉页脚引用与距离按类型继承前一节
  const sections: DocSection[] = [];
  let curHeaderRids: Partial<Record<HfRefKind, string>> = {};
  let curFooterRids: Partial<Record<HfRefKind, string>> = {};
  let curHeaderDist: number | undefined;
  let curFooterDist: number | undefined;
  for (const s of setups) {
    curHeaderRids = { ...curHeaderRids, ...s.headerRids };
    curFooterRids = { ...curFooterRids, ...s.footerRids };
    if (s.headerDistancePx !== undefined) curHeaderDist = s.headerDistancePx;
    if (s.footerDistancePx !== undefined) curFooterDist = s.footerDistancePx;
    const sec: DocSection = {
      pageWidthPx: s.pageWidthPx,
      pageHeightPx: s.pageHeightPx,
      marginTopPx: s.marginTopPx,
      marginRightPx: s.marginRightPx,
      marginBottomPx: s.marginBottomPx,
      marginLeftPx: s.marginLeftPx
    };
    if (s.type && s.type !== "nextPage") sec.type = s.type;
    if (s.titlePg) sec.titlePg = true;
    if (s.facingPages || evenAndOdd) sec.facingPages = true;
    if (s.gridLinePx !== undefined) sec.gridLinePx = s.gridLinePx;
    if (s.columns) sec.columns = s.columns;
    if (curHeaderDist !== undefined) sec.headerDistancePx = curHeaderDist;
    if (curFooterDist !== undefined) sec.footerDistancePx = curFooterDist;
    const hDef = parseHeaderFooter(curHeaderRids.default, "header", curHeaderDist);
    if (hDef) sec.headerDefault = hDef;
    const hFirst = parseHeaderFooter(curHeaderRids.first, "header", curHeaderDist);
    if (hFirst) sec.headerFirst = hFirst;
    const hEven = parseHeaderFooter(curHeaderRids.even, "header", curHeaderDist);
    if (hEven) sec.headerEven = hEven;
    const fDef = parseHeaderFooter(curFooterRids.default, "footer", curFooterDist);
    if (fDef) sec.footerDefault = fDef;
    const fFirst = parseHeaderFooter(curFooterRids.first, "footer", curFooterDist);
    if (fFirst) sec.footerFirst = fFirst;
    const fEven = parseHeaderFooter(curFooterRids.even, "footer", curFooterDist);
    if (fEven) sec.footerEven = fEven;
    sections.push(sec);
  }

  // 回填文档网格行高到所属节内段落（含表格单元格与文本框内段落），供按网格对齐行距
  const fillGridLine = (blks: DocBlock[], gridLinePx: number | undefined): void => {
    for (const b of blks) {
      if (b.kind === "paragraph") {
        if (gridLinePx !== undefined) b.gridLinePx = gridLinePx;
        for (const r of b.runs) {
          if (r.textbox?.blocks.length) fillGridLine(r.textbox.blocks, gridLinePx);
        }
      } else if (b.kind === "table") {
        for (const row of b.rows) for (const cell of row.cells) fillGridLine(cell.blocks, gridLinePx);
      }
    }
  };
  for (const b of blocks) {
    const si = Math.max(0, Math.min(b.sectionIndex ?? 0, sections.length - 1));
    const gl = sections[si]?.gridLinePx;
    if (gl !== undefined) fillGridLine([b], gl);
  }

  const firstSec = sections[0];
  ctx.progress(1, "文档解析完成");
  return {
    format: "docx",
    pageWidthPx: firstSec.pageWidthPx,
    pageHeightPx: firstSec.pageHeightPx,
    marginTopPx: firstSec.marginTopPx,
    marginRightPx: firstSec.marginRightPx,
    marginBottomPx: firstSec.marginBottomPx,
    marginLeftPx: firstSec.marginLeftPx,
    blocks,
    header: firstSec.headerDefault,
    footer: firstSec.footerDefault,
    sections,
    footnotes: sc.footnotes,
    endnotes: sc.endnotes,
    assets: sc.assets
  };
}

function defaultSect(): SectSetup {
  return {
    pageWidthPx: DEFAULT_PAGE.widthPx,
    pageHeightPx: DEFAULT_PAGE.heightPx,
    marginTopPx: DEFAULT_PAGE.marginPx,
    marginRightPx: DEFAULT_PAGE.marginPx,
    marginBottomPx: DEFAULT_PAGE.marginPx,
    marginLeftPx: DEFAULT_PAGE.marginPx,
    headerRids: {},
    footerRids: {}
  };
}
