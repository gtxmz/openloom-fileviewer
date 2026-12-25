import {
  cssFontFamily,
  decodeBmp,
  decodeTiff,
  openImageLightbox,
  paintChart,
  rasterToCanvas,
  renderMetafileToCanvas,
  renderPictToCanvas,
  setStyles,
  wrapText,
  type ChartSpec,
  type ElementStyleMap,
  type ImageLightboxSource,
  type RenderHost,
  type Renderer
} from "@open-loom.com/fileviewer-core";
import type {
  SheetBorderSide,
  SheetCell,
  SheetChart,
  SheetComment,
  SheetData,
  SheetDataValidation,
  SheetFill,
  SheetImage,
  SheetMerge,
  SheetStyle,
  WorkbookDoc
} from "./model";
import { MAX_SHEET_ROWS } from "./model";
import { evaluateConditionalFormatting, iconShapes, ICON_SVG_SIZE, SVG_NS, type CfIcon, type CfResult } from "./conditional";
import { resolveDvList } from "./formula";
import { detectImageMime } from "./imageMime";

const HEADER_W = 46;
const HEADER_H = 22;
const TABS_H = 38;
const GRID_LINE = "#e1e4e8";
const HEADER_BG = "#f5f6f8";
const HEADER_BORDER = "#d5d9df";
const HEADER_TEXT = "#5b6470";
const DEFAULT_FONT_PX = 14;
/** 单元格内边距：水平 3px 贴近 Excel（列宽像素已含 5px padding），垂直 1px */
const CELL_PAD_X = 3;
const CELL_PAD_Y = 1;
/** 自动换行时的行高倍数（与 createCellNode 的 lineHeight 一致） */
const WRAP_LINE_HEIGHT = 1.3;
const MIN_COLS = 10;
const MIN_ROWS = 20;
const MAX_COLS = 16384;
const MAX_ROWS = MAX_SHEET_ROWS;
const SLACK_PX = 80;
const COL_KEY_STRIDE = 16384;
/** Excel 选区外轮廓框：2px 绿色实线，以选区边界线为中心（与单元格边框同一条中心线） */
const SELECTION_BORDER_COLOR = "#217346";
const SELECTION_BORDER_WIDTH = 2;
/** 表头拖拽调尺寸：边界命中容差与列宽/行高上下限 */
const HEADER_RESIZE_TOLERANCE = 5;
const MIN_COL_WIDTH = 12;
const MAX_COL_WIDTH = 1600;
const MIN_ROW_HEIGHT = 12;
const MAX_ROW_HEIGHT = 1000;
const HEADER_SELECTED_BG = "#d5e6da";
const HEADER_SELECTED_TEXT = "#1d5c38";
/** 复制为图片的上限：单元格数量、单边像素与总像素（超出只写文本/HTML） */
const MAX_IMAGE_CELLS = 5000;
const MAX_IMAGE_DIM = 4096;
const MAX_IMAGE_PIXELS = 4000000;

/** 清空子节点（不依赖 Element.replaceChildren，兼容 Safari 13 及更老内核） */
function clearChildren(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

/** 以给定节点替换全部子节点（DocumentFragment 会展开为多个子节点） */
function replaceChildrenWith(el: Element, ...nodes: Node[]): void {
  clearChildren(el);
  for (let i = 0; i < nodes.length; i++) el.appendChild(nodes[i]);
}

/** 将节点池中不在当前可见集合内的节点从 DOM 移除并回收 */
function removeStaleNodes(
  pool: Map<number, HTMLDivElement>,
  live: Set<number>,
  onStale?: (node: HTMLDivElement) => void
): void {
  pool.forEach((node, key) => {
    if (live.has(key)) return;
    if (onStale) onStale(node);
    else if (node.parentNode) node.parentNode.removeChild(node);
    pool.delete(key);
  });
}

/**
 * 原地更新节点的纯文本：节点恰好只有一个文本子节点时改 nodeValue，
 * 避免 textContent 赋值每次移除旧 Text 再插入新 Text（快速滚动时每帧上百次）。
 */
function setNodeText(node: HTMLDivElement, text: string): void {
  const first = node.firstChild;
  if (first && first.nodeType === 3 && first.nextSibling === null) {
    if (first.nodeValue !== text) first.nodeValue = text;
    return;
  }
  if (text === "" && !first) return;
  node.textContent = text;
}

function refreshHeaderNode(
  node: HTMLDivElement,
  text: string,
  left: number,
  top: number,
  w: number,
  h: number
): void {
  setNodeText(node, text);
  const st = node.style;
  const l = `${left}px`;
  const t = `${top}px`;
  const ww = `${w}px`;
  const hh = `${h}px`;
  if (st.left !== l) st.left = l;
  if (st.top !== t) st.top = t;
  if (st.width !== ww) st.width = ww;
  if (st.height !== hh) st.height = hh;
}

interface SimpleCellCache {
  style: SheetStyle | undefined;
  type: SheetCell["type"] | undefined;
  w: number;
  h: number;
  x: number;
  y: number;
  borders: CellBorderCss;
  text: string;
}

interface RecycledCell {
  node: HTMLDivElement;
  cache: SimpleCellCache;
}

interface PooledCell {
  node: HTMLDivElement;
  borders: CellBorderCss | undefined;
  /** 当前边框对应的视口边界状态掩码（top/bottom/left/right 位），仅在边界状态变化时重算 */
  borderMask: number;
  x: number;
  y: number;
  /** 简单单元格复用元数据；带装饰/富文本/换行等复杂单元格不参与回收 */
  cache?: SimpleCellCache;
}

function applyBorderCssToNode(node: HTMLDivElement, prev: CellBorderCss | undefined, next: CellBorderCss): void {
  const st = node.style;
  if (!prev || prev.top !== next.top) st.borderTop = next.top ?? "";
  if (!prev || prev.right !== next.right) st.borderRight = next.right;
  if (!prev || prev.bottom !== next.bottom) st.borderBottom = next.bottom;
  if (!prev || prev.left !== next.left) st.borderLeft = next.left ?? "";
}

/** 回收池中不再可见/冻结层已隐藏的单元格节点 */
function removeStalePool(
  pool: Map<number, PooledCell>,
  live: Set<number>,
  onStale?: (key: number, entry: PooledCell) => void
): void {
  pool.forEach((entry, key) => {
    if (live.has(key)) return;
    if (onStale) onStale(key, entry);
    else if (entry.node.parentNode) entry.node.parentNode.removeChild(entry.node);
    pool.delete(key);
  });
}

function applyCellBorderUpdate(entry: PooledCell, next: CellBorderCss): void {
  const prev = entry.borders;
  if (prev && prev.top === next.top && prev.right === next.right && prev.bottom === next.bottom && prev.left === next.left) {
    return;
  }
  const node = entry.node;
  node.style.borderTop = next.top ?? "";
  node.style.borderRight = next.right;
  node.style.borderBottom = next.bottom;
  node.style.borderLeft = next.left ?? "";
  entry.borders = next;
  if (entry.cache) entry.cache.borders = next;
}

interface SheetLayout {
  sheet: SheetData;
  cols: number;
  rows: number;
  colWidths: Float64Array;
  colX: Float64Array;
  rowHeights: Float64Array;
  rowY: Float64Array;
  totalW: number;
  totalH: number;
}

function colName(index: number): string {
  let n = index + 1;
  let s = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** 在单调不减的前缀和数组中，找第一个「覆盖 value」的索引（可能等于 count） */
function findFirstIndex(prefix: Float64Array, value: number, count: number): number {
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (prefix[mid + 1] <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

interface CellPos {
  r: number;
  c: number;
}

interface CellRange {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

type HeaderAxis = "col" | "row";

/** 表头可点击区域悬停光标：列标向下箭头、行号向右箭头 */
const HEADER_ARROW_CURSOR: Record<HeaderAxis, string> = {
  col: 'url("data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxNiIgaGVpZ2h0PSIxNiIgdmlld0JveD0iMCAwIDE2IDE2Ij48cGF0aCBkPSJNNyAyaDJ2Nmg0bC01IDYtNS02aDR6IiBmaWxsPSIjZmZmIiBzdHJva2U9IiMxZjIzMjkiIHN0cm9rZS13aWR0aD0iMSIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCIvPjwvc3ZnPg==") 8 14, pointer',
  row: 'url("data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxNiIgaGVpZ2h0PSIxNiIgdmlld0JveD0iMCAwIDE2IDE2Ij48cGF0aCBkPSJNMiA3aDZWM2w2IDUtNiA1di00SDJ6IiBmaWxsPSIjZmZmIiBzdHJva2U9IiMxZjIzMjkiIHN0cm9rZS13aWR0aD0iMSIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCIvPjwvc3ZnPg==") 14 8, pointer'
};

interface HeaderSelection {
  kind: HeaderAxis;
  anchor: number;
  a: number;
  b: number;
}

interface ResizeDragState {
  kind: HeaderAxis;
  index: number;
  startPos: number;
  startSize: number;
  prevOverride: number | undefined;
}

/** 返回包含 (r,c) 的合并区域（0-based 闭区间），无合并时返回 null */
function mergeRectAt(L: SheetLayout, r: number, c: number): CellRange | null {
  const merges = L.sheet.merges;
  if (!merges || merges.length === 0) return null;
  for (let i = 0; i < merges.length; i++) {
    const m = merges[i];
    if (r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2) {
      return { r1: m.r1, c1: m.c1, r2: m.r2, c2: m.c2 };
    }
  }
  return null;
}

const BORDER_STYLE_MAP: Record<string, [string, number]> = {
  thin: ["solid", 1],
  medium: ["solid", 2],
  thick: ["solid", 3],
  hair: ["solid", 1],
  dashed: ["dashed", 1],
  dotted: ["dotted", 1],
  double: ["double", 3],
  dashDot: ["dashed", 1],
  dashDotDot: ["dotted", 1],
  slantDashDot: ["dashed", 1],
  mediumDashed: ["dashed", 2],
  mediumDashDot: ["dashed", 2],
  mediumDashDotDot: ["dotted", 2]
};

function borderSideCss(side: SheetBorderSide): string {
  const [line, width] = BORDER_STYLE_MAP[side.style] ?? ["solid", 1];
  return `${width}px ${line} ${side.color ?? "#1f2329"}`;
}

/** 相邻单元格共享边框线的优先级：粗线/特殊线型优先于细实线；同款取左侧/上侧 */
const BORDER_RANK: Record<string, number> = {
  hair: 1,
  thin: 2,
  dotted: 3,
  dashed: 4,
  dashDot: 5,
  dashDotDot: 6,
  medium: 7,
  mediumDashed: 8,
  mediumDashDot: 9,
  mediumDashDotDot: 10,
  double: 11,
  thick: 12
};

/**
 * 单元格四边的最终边框覆盖：
 * SheetBorderSide 表示绘制该边框；null 表示强制不画（同时清掉默认网格线）；undefined 表示保持原有默认行为。
 */
export interface EffectiveBorders {
  top?: SheetBorderSide | null;
  right?: SheetBorderSide | null;
  bottom?: SheetBorderSide | null;
  left?: SheetBorderSide | null;
}

/** 两条相邻边取共享胜者（同款取 a） */
function pickBorderSide(
  a: SheetBorderSide | undefined,
  b: SheetBorderSide | undefined
): { side?: SheetBorderSide; from: 0 | 1 } {
  if (!a && !b) return { from: 0 };
  if (!a) return { side: b, from: 1 };
  if (!b) return { side: a, from: 0 };
  return (BORDER_RANK[a.style] ?? 0) >= (BORDER_RANK[b.style] ?? 0) ? { side: a, from: 0 } : { side: b, from: 1 };
}

/**
 * OOXML patternFill 的 8×8 位图蒙版（'#' 前景、'.' 背景，行=y、列=x）。
 * 图案按 Excel/BIFF FillPattern 语义构造：
 * - 点阵灰阶：gray0625=6.25%（4/64）、gray125=12.5%（8/64）、lightGray=25%、mediumGray=50%、darkGray=75%
 * - 水平/垂直：light=1px/4px（25% 覆盖）、dark=隔 2px（50% 覆盖）
 * - 斜线：light=1px/8px（12.5%）、dark=1px/4px（25%）；Down 左上→右下、Up 左下→右上
 * - 网格/对角网格：light 周期 4、dark 周期 2（对角网格 dark 周期 4、light 周期 8，避免周期 2 时两向斜线退化为同一对角线）
 */
export const PATTERN_MASKS: Record<string, readonly string[]> = {
  gray125: [
    "#...#...",
    "........",
    "#...#...",
    "........",
    "#...#...",
    "........",
    "#...#...",
    "........"
  ],
  gray0625: [
    "#...#...",
    "........",
    "........",
    "........",
    "#...#...",
    "........",
    "........",
    "........"
  ],
  lightGray: [
    "#.#.#.#.",
    "........",
    "#.#.#.#.",
    "........",
    "#.#.#.#.",
    "........",
    "#.#.#.#.",
    "........"
  ],
  mediumGray: [
    "#.#.#.#.",
    ".#.#.#.#",
    "#.#.#.#.",
    ".#.#.#.#",
    "#.#.#.#.",
    ".#.#.#.#",
    "#.#.#.#.",
    ".#.#.#.#"
  ],
  darkGray: [
    ".#.#.#.#",
    "########",
    ".#.#.#.#",
    "########",
    ".#.#.#.#",
    "########",
    ".#.#.#.#",
    "########"
  ],
  lightHorizontal: [
    "########",
    "........",
    "........",
    "........",
    "########",
    "........",
    "........",
    "........"
  ],
  darkHorizontal: [
    "########",
    "........",
    "########",
    "........",
    "########",
    "........",
    "########",
    "........"
  ],
  lightVertical: [
    "#...#...",
    "#...#...",
    "#...#...",
    "#...#...",
    "#...#...",
    "#...#...",
    "#...#...",
    "#...#..."
  ],
  darkVertical: [
    "#.#.#.#.",
    "#.#.#.#.",
    "#.#.#.#.",
    "#.#.#.#.",
    "#.#.#.#.",
    "#.#.#.#.",
    "#.#.#.#.",
    "#.#.#.#."
  ],
  lightDown: [
    "#.......",
    ".#......",
    "..#.....",
    "...#....",
    "....#...",
    ".....#..",
    "......#.",
    ".......#"
  ],
  darkDown: [
    "#...#...",
    ".#...#..",
    "..#..#..",
    "...#...#",
    "#...#...",
    ".#...#..",
    "..#..#..",
    "...#...#"
  ],
  lightUp: [
    "#.......",
    ".......#",
    "......#.",
    ".....#..",
    "....#...",
    "...#....",
    "..#.....",
    ".#......"
  ],
  darkUp: [
    "#...#...",
    "...#...#",
    "..#..#..",
    ".#...#..",
    "#...#...",
    "...#...#",
    "..#..#..",
    ".#...#.."
  ],
  lightGrid: [
    "########",
    "#...#...",
    "#...#...",
    "#...#...",
    "########",
    "#...#...",
    "#...#...",
    "#...#..."
  ],
  darkGrid: [
    "########",
    "#.#.#.#.",
    "########",
    "#.#.#.#.",
    "########",
    "#.#.#.#.",
    "########",
    "#.#.#.#."
  ],
  lightTrellis: [
    "#.......",
    ".#.....#",
    "..#...#.",
    "...#.#..",
    "....#...",
    "...#.#..",
    "..#...#.",
    ".#.....#"
  ],
  darkTrellis: [
    "#...#...",
    ".#.#.#.#",
    "..#..#..",
    ".#.#.#.#",
    "#...#...",
    ".#.#.#.#",
    "..#..#..",
    ".#.#.#.#"
  ]
};

/** 取某 patternType 的 8×8 蒙版；未知/无图案返回 null */
export function patternMask(pattern: string): readonly string[] | null {
  if (Object.prototype.hasOwnProperty.call(PATTERN_MASKS, pattern)) return PATTERN_MASKS[pattern];
  return null;
}

/** 把 8×8 蒙版绘制为 8px 平铺的 SVG data URI（'#' 处画前景色矩形，其余为背景色） */
function patternTileUrl(fg: string, bg: string, rows: readonly string[]): string {
  let rects = "";
  for (let y = 0; y < rows.length; y++) {
    const row = rows[y];
    for (let x = 0; x < row.length; x++) {
      if (row[x] === "#") rects += `<rect x="${x}" y="${y}" width="1" height="1" fill="${fg}"/>`;
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8" shape-rendering="crispEdges"><rect width="8" height="8" fill="${bg}"/>${rects}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/** 把模型填充（纯色 / 渐变 / 图案）转换为 CSS background 值 */
export function fillToCss(fill: string | SheetFill | undefined): string | undefined {
  if (!fill) return undefined;
  if (typeof fill === "string") return fill;
  if (fill.kind === "solid") return fill.color;
  if (fill.kind === "gradient") {
    if (fill.stops.length === 0) return undefined;
    const stops = [...fill.stops]
      .sort((a, b) => a.pos - b.pos)
      .map(s => `${s.color} ${Math.round(s.pos * 1000) / 10}%`)
      .join(", ");
    if (fill.gradientType === "path") return `radial-gradient(ellipse at center, ${stops})`;
    // OOXML degree 0 表示从左到右；CSS 0deg 表示从下到上 → 加 90°
    const cssAngle = (((fill.degree % 360) + 360 + 90) % 360);
    return `linear-gradient(${cssAngle}deg, ${stops})`;
  }
  // 图案：按 8×8 蒙版平铺前景/背景（darkGray 已在蒙版中按 75% 前景表达，无需反转）
  const fg = fill.fg ?? "#000000";
  const bg = fill.bg ?? "#ffffff";
  if (fill.pattern === "solid") return fg;
  const mask = patternMask(fill.pattern);
  if (!mask) return fg;
  return `${bg} ${patternTileUrl(fg, bg, mask)} 0 0 / 8px 8px repeat`;
}

/** 单元格最终四边边框 CSS（undefined 表示不设置该边） */
interface CellBorderCss {
  top?: string;
  right: string;
  bottom: string;
  left?: string;
}

/** 汇总单元格四边最终边框：样式默认 → 共享边框覆盖 → 条件格式 dxf 边框 */
function resolveCellBorderCss(
  style: SheetStyle | undefined,
  cf: CfResult | undefined,
  override: EffectiveBorders | undefined
): CellBorderCss {
  const bg = style ? fillToCss(style.fill) : undefined;
  const out: CellBorderCss = {
    right: bg ? "none" : `1px solid ${GRID_LINE}`,
    bottom: bg ? "none" : `1px solid ${GRID_LINE}`
  };
  if (style?.border) {
    const b = style.border;
    if (b.top) out.top = borderSideCss(b.top);
    if (b.right) out.right = borderSideCss(b.right);
    if (b.bottom) out.bottom = borderSideCss(b.bottom);
    if (b.left) out.left = borderSideCss(b.left);
  }
  if (override) {
    if (override.top !== undefined) out.top = override.top ? borderSideCss(override.top) : "none";
    if (override.right !== undefined) out.right = override.right ? borderSideCss(override.right) : "none";
    if (override.bottom !== undefined) out.bottom = override.bottom ? borderSideCss(override.bottom) : "none";
    if (override.left !== undefined) out.left = override.left ? borderSideCss(override.left) : "none";
  }
  const db = cf?.dxf?.border;
  if (db) {
    if (db.top) out.top = borderSideCss(db.top);
    if (db.right) out.right = borderSideCss(db.right);
    if (db.bottom) out.bottom = borderSideCss(db.bottom);
    if (db.left) out.left = borderSideCss(db.left);
  }
  return out;
}

interface SelectionRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 从 base 矩形中挖掉 cut 矩形，返回剩余部分（最多 4 块；不相交时原样返回） */
function subtractSelectionRect(base: SelectionRect, cut: SelectionRect): SelectionRect[] {
  const ix1 = Math.max(base.x, cut.x);
  const iy1 = Math.max(base.y, cut.y);
  const ix2 = Math.min(base.x + base.w, cut.x + cut.w);
  const iy2 = Math.min(base.y + base.h, cut.y + cut.h);
  if (ix2 <= ix1 || iy2 <= iy1) return [base];
  const out: SelectionRect[] = [];
  if (iy1 > base.y) out.push({ x: base.x, y: base.y, w: base.w, h: iy1 - base.y });
  if (iy2 < base.y + base.h) out.push({ x: base.x, y: iy2, w: base.w, h: base.y + base.h - iy2 });
  const midH = iy2 - iy1;
  if (ix1 > base.x) out.push({ x: base.x, y: iy1, w: ix1 - base.x, h: midH });
  if (ix2 < base.x + base.w) out.push({ x: ix2, y: iy1, w: base.x + base.w - ix2, h: midH });
  return out;
}

interface CellTextPos {
  node: Text;
  offset: number;
}

interface CellCharBox {
  node: Text;
  index: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** 采集单元格元素内每个可见字符的视口矩形，用于按鼠标位置定位文本插入点 */
function collectCellCharBoxes(el: HTMLElement): CellCharBox[] {
  const out: CellCharBox[] = [];
  if (typeof document === "undefined") return out;
  const doc = el.ownerDocument || document;
  const walker = doc.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */, null);
  let node = walker.nextNode();
  while (node) {
    const text = node as Text;
    const data = text.data;
    for (let i = 0; i < data.length; i++) {
      const code = data.charCodeAt(i);
      if (code === 10 || code === 13) continue;
      const range = doc.createRange();
      range.setStart(text, i);
      range.setEnd(text, i + 1);
      let rect: { left: number; top: number; right: number; bottom: number; width: number; height: number } | null = null;
      try {
        const rects = typeof range.getClientRects === "function" ? range.getClientRects() : null;
        rect = rects && rects.length > 0 ? rects[0] : range.getBoundingClientRect();
      } catch {
        rect = null;
      }
      if (!rect || (rect.width <= 0 && rect.height <= 0)) continue;
      out.push({
        node: text,
        index: i,
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom
      });
    }
    node = walker.nextNode();
  }
  return out;
}

/** 按视口坐标在字符矩形中定位最近的插入点（行内取最近字符，落在字符中线左右决定前后） */
function cellTextPosAt(boxes: CellCharBox[], x: number, y: number): CellTextPos | null {
  if (boxes.length === 0) return null;
  const lines: Array<{ boxes: CellCharBox[]; top: number; bottom: number }> = [];
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    let line = lines.length > 0 ? lines[lines.length - 1] : null;
    if (line) {
      const overlap = Math.min(b.bottom, line.bottom) - Math.max(b.top, line.top);
      const minH = Math.max(1, Math.min(b.bottom - b.top, line.bottom - line.top));
      if (overlap < minH * 0.4) line = null;
    }
    if (!line) {
      line = { boxes: [], top: b.top, bottom: b.bottom };
      lines.push(line);
    }
    line.boxes.push(b);
    if (b.top < line.top) line.top = b.top;
    if (b.bottom > line.bottom) line.bottom = b.bottom;
  }
  let chosen = lines[0];
  let bestLineScore = Infinity;
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const cy = (ln.top + ln.bottom) / 2;
    let d = 0;
    if (y < ln.top) d = ln.top - y;
    else if (y > ln.bottom) d = y - ln.bottom;
    const score = d * 1000 + Math.abs(y - cy);
    if (score < bestLineScore) {
      bestLineScore = score;
      chosen = ln;
    }
  }
  let bestBox = chosen.boxes[0];
  let bestBoxScore = Infinity;
  for (let i = 0; i < chosen.boxes.length; i++) {
    const b = chosen.boxes[i];
    const dx = x < b.left ? b.left - x : x > b.right ? x - b.right : 0;
    const score = dx * 1000 + Math.abs(x - (b.left + b.right) / 2);
    if (score < bestBoxScore) {
      bestBoxScore = score;
      bestBox = b;
    }
  }
  const mid = (bestBox.left + bestBox.right) / 2;
  return { node: bestBox.node, offset: x < mid ? bestBox.index : bestBox.index + 1 };
}

/** 在 canvas 上按 CSS 边框字符串绘制矩形的一条边 */
function drawCanvasBorderSide(
  ctx: CanvasRenderingContext2D,
  cssSide: string | undefined,
  x: number,
  y: number,
  w: number,
  h: number,
  side: "top" | "right" | "bottom" | "left"
): void {
  if (!cssSide || cssSide === "none") return;
  const m = /^([\d.]+)px\s+(\S+)\s+(.+)$/.exec(cssSide.trim());
  if (!m) return;
  const lw = Number(m[1]);
  if (!(lw > 0)) return;
  const lineStyle = m[2];
  const color = m[3].trim();
  ctx.save();
  ctx.strokeStyle = color;
  ctx.setLineDash(lineStyle === "dashed" ? [lw * 3, lw * 2] : lineStyle === "dotted" ? [lw, lw * 2] : []);
  ctx.beginPath();
  if (lineStyle === "double" && lw >= 2) {
    ctx.lineWidth = 1;
    if (side === "top") {
      ctx.moveTo(x, y + 0.5);
      ctx.lineTo(x + w, y + 0.5);
      ctx.moveTo(x, y + lw - 0.5);
      ctx.lineTo(x + w, y + lw - 0.5);
    } else if (side === "bottom") {
      ctx.moveTo(x, y + h - 0.5);
      ctx.lineTo(x + w, y + h - 0.5);
      ctx.moveTo(x, y + h - lw + 0.5);
      ctx.lineTo(x + w, y + h - lw + 0.5);
    } else if (side === "left") {
      ctx.moveTo(x + 0.5, y);
      ctx.lineTo(x + 0.5, y + h);
      ctx.moveTo(x + lw - 0.5, y);
      ctx.lineTo(x + lw - 0.5, y + h);
    } else {
      ctx.moveTo(x + w - 0.5, y);
      ctx.lineTo(x + w - 0.5, y + h);
      ctx.moveTo(x + w - lw + 0.5, y);
      ctx.lineTo(x + w - lw + 0.5, y + h);
    }
  } else {
    ctx.lineWidth = lw;
    if (side === "top") {
      ctx.moveTo(x, y + lw / 2);
      ctx.lineTo(x + w, y + lw / 2);
    } else if (side === "bottom") {
      ctx.moveTo(x, y + h - lw / 2);
      ctx.lineTo(x + w, y + h - lw / 2);
    } else if (side === "left") {
      ctx.moveTo(x + lw / 2, y);
      ctx.lineTo(x + lw / 2, y + h);
    } else {
      ctx.moveTo(x + w - lw / 2, y);
      ctx.lineTo(x + w - lw / 2, y + h);
    }
  }
  ctx.stroke();
  ctx.restore();
}

/** 在 canvas 上绘制单元格填充（纯色 / 渐变 / 8px 平铺图案） */
function paintCellFillOnCanvas(
  ctx: CanvasRenderingContext2D,
  style: SheetStyle | undefined,
  x: number,
  y: number,
  w: number,
  h: number
): void {
  const fill = style?.fill;
  if (!fill) return;
  if (typeof fill === "string") {
    ctx.fillStyle = fill;
    ctx.fillRect(x, y, w, h);
    return;
  }
  if (fill.kind === "solid") {
    ctx.fillStyle = fill.color;
    ctx.fillRect(x, y, w, h);
    return;
  }
  if (fill.kind === "gradient") {
    if (fill.stops.length === 0) return;
    const stops = fill.stops.slice().sort((a, b) => a.pos - b.pos);
    const cx = x + w / 2;
    const cy = y + h / 2;
    let grad: CanvasGradient;
    if (fill.gradientType === "path") {
      grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) / 2);
    } else {
      const rad = ((((fill.degree % 360) + 360 + 90) % 360) * Math.PI) / 180;
      const dx = Math.sin(rad);
      const dy = -Math.cos(rad);
      const len = Math.abs(w * dx) + Math.abs(h * dy);
      grad = ctx.createLinearGradient(cx - (dx * len) / 2, cy - (dy * len) / 2, cx + (dx * len) / 2, cy + (dy * len) / 2);
    }
    for (let i = 0; i < stops.length; i++) {
      const pos = Math.max(0, Math.min(1, stops[i].pos));
      grad.addColorStop(pos, stops[i].color);
    }
    ctx.fillStyle = grad;
    ctx.fillRect(x, y, w, h);
    return;
  }
  const fg = fill.fg ?? "#000000";
  const bg = fill.bg ?? "#ffffff";
  if (fill.pattern === "solid") {
    ctx.fillStyle = fg;
    ctx.fillRect(x, y, w, h);
    return;
  }
  ctx.fillStyle = bg;
  ctx.fillRect(x, y, w, h);
  const mask = patternMask(fill.pattern);
  ctx.fillStyle = fg;
  if (!mask || mask.length === 0) {
    ctx.fillRect(x, y, w, h);
    return;
  }
  const tileH = mask.length;
  const tileW = mask[0].length;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  for (let ty = 0; ty < h; ty += tileH) {
    for (let tx = 0; tx < w; tx += tileW) {
      for (let py = 0; py < tileH && ty + py < h; py++) {
        const line = mask[py];
        for (let px = 0; px < tileW && tx + px < w; px++) {
          if (line[px] === "#") ctx.fillRect(x + tx + px, y + ty + py, 1, 1);
        }
      }
    }
  }
  ctx.restore();
}

/** 在 canvas 上绘制单个单元格的文本（含对齐、自动换行、旋转） */
function drawCellTextOnCanvas(
  ctx: CanvasRenderingContext2D,
  cell: SheetCell,
  style: SheetStyle | undefined,
  x: number,
  y: number,
  w: number,
  h: number
): void {
  const text = cell.v;
  if (!text) return;
  const f = style?.font;
  const fontSizePx = f?.sizePt && f.sizePt > 0 ? Math.round(f.sizePt * (4 / 3) * 100) / 100 : DEFAULT_FONT_PX;
  const wrap = !!style?.wrap;
  const padLeft = CELL_PAD_X + (style?.indent ? style.indent * 9 : 0);
  const padRight = CELL_PAD_X;
  let alignH = style?.alignH;
  if (!alignH) {
    if (cell.type === "n") alignH = "right";
    else if (cell.type === "b" || cell.type === "e") alignH = "center";
  }
  const alignV = style?.alignV;
  const innerW = Math.max(1, w - padLeft - padRight);
  let lines: string[];
  if (wrap) {
    const wrapped = wrapText(text, innerW, {
      fontFamily: cssFontFamily(f?.name),
      fontSizePx,
      bold: !!f?.bold,
      italic: !!f?.italic
    });
    lines = wrapped.map(line => line.text);
  } else {
    lines = text.split(/\r\n|\r|\n/);
  }
  if (lines.length === 0) return;
  const lineHeight = fontSizePx * (wrap ? WRAP_LINE_HEIGHT : 1.25);
  const blockH = lines.length * lineHeight;
  let top = y + (h - blockH) / 2;
  if (alignV === "top") top = y + CELL_PAD_Y;
  else if (alignV === "bottom") top = y + h - blockH - CELL_PAD_Y;
  const rotation = style?.rotation ?? 0;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.font = `${f?.italic ? "italic " : ""}${f?.bold ? "700" : "400"} ${fontSizePx}px ${cssFontFamily(f?.name)}`;
  ctx.fillStyle = f?.color ?? "#1f2329";
  ctx.textBaseline = "middle";
  if (rotation) {
    ctx.translate(x + w / 2, y + h / 2);
    ctx.rotate((-rotation * Math.PI) / 180);
    ctx.textAlign = "center";
    ctx.fillText(lines.join(" "), 0, 0);
  } else {
    let tx = x + padLeft;
    if (alignH === "center") {
      ctx.textAlign = "center";
      tx = x + w / 2;
    } else if (alignH === "right") {
      ctx.textAlign = "right";
      tx = x + w - padRight;
    } else {
      ctx.textAlign = "left";
    }
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], tx, top + lineHeight * (i + 0.5));
    }
  }
  ctx.restore();
}

interface CellDecor {
  cf?: CfResult;
  comment?: SheetComment;
  dv?: SheetDataValidation;
}

// Excel 错误检查「以文本形式存储的数字或日期」：文本型单元格内容可解析为数字/日期时，左上角显示绿色三角
const TEXT_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?%?$/;
const TEXT_THOUSANDS_NUMBER_RE = /^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?%?$/;
const TEXT_DATE_RE = /^(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{4}年\d{1,2}月\d{1,2}日|\d{1,2}:\d{2}(?::\d{2})?)$/;

function isTextStoredNumberOrDate(cell: SheetCell | undefined): boolean {
  if (!cell || cell.type !== "s") return false;
  const v = cell.v.trim();
  if (v.length === 0 || v.length > 32) return false;
  return TEXT_NUMBER_RE.test(v) || TEXT_THOUSANDS_NUMBER_RE.test(v) || TEXT_DATE_RE.test(v);
}

/** 条件格式图标集：按图元描述用 createElementNS 构造内联 14×14 SVG（不依赖字体近似符号与异步加载） */
/** 条件格式图标集（iconset）图标：按 iconShapes(set, index, color) 用 createElementNS 构造内联 SVG 节点 */
function createIconNode(icon: CfIcon): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${ICON_SVG_SIZE} ${ICON_SVG_SIZE}`);
  svg.setAttribute("width", String(ICON_SVG_SIZE));
  svg.setAttribute("height", String(ICON_SVG_SIZE));
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", icon.glyph);
  svg.setAttribute("data-icon-set", icon.set);
  svg.setAttribute("data-icon-index", String(icon.index));
  setStyles(svg, {
    position: "relative",
    zIndex: "1",
    display: "inline-block",
    verticalAlign: "middle",
    flexShrink: "0",
    marginRight: "3px"
  });
  for (const shape of iconShapes(icon.set, icon.index, icon.color)) {
    const node = document.createElementNS(SVG_NS, shape.tag);
    for (const key of Object.keys(shape.attrs)) {
      const v = shape.attrs[key];
      if (v === undefined || v === null) continue;
      node.setAttribute(key, String(v));
    }
    svg.appendChild(node);
  }
  return svg;
}

interface BuiltCellCss {
  css: ElementStyleMap;
  borders: CellBorderCss;
  wrap: boolean;
  rotation: number;
}

/** 构造单元格根节点的基础样式（不含数据条/图标/文本/批注等子节点装饰） */
function buildCellCss(
  cell: SheetCell | undefined,
  style: SheetStyle | undefined,
  x: number,
  y: number,
  w: number,
  h: number,
  cf: CfResult | undefined,
  borderOverride: EffectiveBorders | undefined,
  bordersOverride?: CellBorderCss
): BuiltCellCss {
  const css: ElementStyleMap = {
    position: "absolute",
    left: `${x}px`,
    top: `${y}px`,
    width: `${w}px`,
    height: `${h}px`,
    boxSizing: "border-box",
    display: "flex",
    overflow: "hidden",
    padding: "1px 3px",
    fontSize: `${DEFAULT_FONT_PX}px`,
    lineHeight: "1.25",
    color: "#1f2329",
    background: "#ffffff",
    alignItems: "center",
    justifyContent: "flex-start",
    whiteSpace: "nowrap"
  };

  let alignH: SheetStyle["alignH"] | undefined;
  let alignV: SheetStyle["alignV"] | undefined;
  let wrap = false;
  let rotation = 0;

  if (style) {
    const bg = fillToCss(style.fill);
    if (bg) css.background = bg;
    if (style.font) {
      const f = style.font;
      if (f.name) css.fontFamily = cssFontFamily(f.name);
      if (f.sizePt && f.sizePt > 0) css.fontSize = `${Math.round(f.sizePt * (4 / 3) * 100) / 100}px`;
      if (f.bold) css.fontWeight = "700";
      if (f.italic) css.fontStyle = "italic";
      if (f.underline && f.strike) css.textDecoration = "underline line-through";
      else if (f.underline) css.textDecoration = "underline";
      else if (f.strike) css.textDecoration = "line-through";
      if (f.color) css.color = f.color;
    }
    alignH = style.alignH;
    alignV = style.alignV;
    wrap = !!style.wrap;
    if (style.indent) css.paddingLeft = `${CELL_PAD_X + style.indent * 9}px`;
    if (style.rotation) rotation = style.rotation;
  }

  // 条件格式（dxf / 色阶 / 数据条）覆盖
  if (cf) {
    if (cf.colorScale) css.background = cf.colorScale;
    const d = cf.dxf;
    if (d) {
      if (d.fill) css.background = d.fill;
      if (d.fontColor) css.color = d.fontColor;
      if (d.bold) css.fontWeight = "700";
      if (d.italic) css.fontStyle = "italic";
      if (d.underline && d.strike) css.textDecoration = "underline line-through";
      else if (d.underline && !css.textDecoration) css.textDecoration = "underline";
      else if (d.strike && !css.textDecoration) css.textDecoration = "line-through";
    }
  }

  // 四边边框：默认网格线 → 样式边框 → 共享边框合并结果 → 条件格式 dxf 边框
  const borders = bordersOverride ?? resolveCellBorderCss(style, cf, borderOverride);
  if (borders.top !== undefined) css.borderTop = borders.top;
  css.borderRight = borders.right;
  css.borderBottom = borders.bottom;
  if (borders.left !== undefined) css.borderLeft = borders.left;

  // 未显式指定对齐时按 Excel 约定：数字右对齐，布尔/错误居中，文本左对齐
  if (!alignH) {
    if (cell && cell.type === "n") alignH = "right";
    else if (cell && (cell.type === "b" || cell.type === "e")) alignH = "center";
  }
  css.justifyContent = alignH === "center" ? "center" : alignH === "right" ? "flex-end" : "flex-start";
  css.textAlign = alignH === "center" ? "center" : alignH === "right" ? "right" : alignH === "justify" ? "justify" : "left";
  css.alignItems = alignV === "top" ? "flex-start" : alignV === "bottom" ? "flex-end" : "center";
  if (wrap) {
    css.whiteSpace = "pre-wrap";
    css.wordBreak = "break-word";
    css.lineHeight = String(WRAP_LINE_HEIGHT);
  }
  if (rotation !== 0) {
    // 旋转文本会溢出边界，必须裁剪
    css.overflow = "hidden";
  }
  return { css, borders, wrap, rotation };
}

function createSimpleCellNode(
  cell: SheetCell | undefined,
  style: SheetStyle | undefined,
  x: number,
  y: number,
  w: number,
  h: number,
  borderOverride: EffectiveBorders | undefined,
  bordersOverride?: CellBorderCss
): RecycledCell {
  const built = buildCellCss(cell, style, x, y, w, h, undefined, borderOverride, bordersOverride);
  const node = document.createElement("div");
  setStyles(node, built.css);
  const text = cell?.v ?? "";
  if (text !== "") node.appendChild(document.createTextNode(text));
  return {
    node,
    cache: {
      style,
      type: cell?.type,
      w,
      h,
      x,
      y,
      borders: built.borders,
      text
    }
  };
}

function updateSimpleCellNode(
  node: HTMLDivElement,
  cache: SimpleCellCache,
  cell: SheetCell | undefined,
  style: SheetStyle | undefined,
  x: number,
  y: number,
  w: number,
  h: number,
  borderOverride: EffectiveBorders | undefined,
  bordersOverride?: CellBorderCss
): void {
  const cellType = cell?.type;
  const text = cell?.v ?? "";
  if (cache.style === style && cache.type === cellType && cache.w === w && cache.h === h) {
    if (cache.x !== x) {
      node.style.left = `${x}px`;
      cache.x = x;
    }
    if (cache.y !== y) {
      node.style.top = `${y}px`;
      cache.y = y;
    }
    if (bordersOverride) applyBorderCssToNode(node, cache.borders, bordersOverride);
    if (cache.text !== text) {
      setNodeText(node, text);
      cache.text = text;
    }
    cache.borders = bordersOverride ?? cache.borders;
    return;
  }
  const built = buildCellCss(cell, style, x, y, w, h, undefined, borderOverride, bordersOverride);
  node.removeAttribute("style");
  setStyles(node, built.css);
  setNodeText(node, text);
  cache.style = style;
  cache.type = cellType;
  cache.w = w;
  cache.h = h;
  cache.x = x;
  cache.y = y;
  cache.borders = built.borders;
  cache.text = text;
}

function createCellNode(
  cell: SheetCell | undefined,
  style: SheetStyle | undefined,
  x: number,
  y: number,
  w: number,
  h: number,
  decor?: CellDecor,
  borderOverride?: EffectiveBorders
): HTMLDivElement {
  const cf = decor?.cf;
  const node = document.createElement("div");
  const built = buildCellCss(cell, style, x, y, w, h, cf, borderOverride);
  const { css, wrap, rotation } = built;
  setStyles(node, css);

  // 数据条（背景层）
  if (cf?.dataBar) {
    const bar = document.createElement("div");
    setStyles(bar, {
      position: "absolute",
      left: "0px",
      top: "1px",
      bottom: "1px",
      width: `${Math.round(cf.dataBar.ratio * 100)}%`,
      background: cf.dataBar.color,
      opacity: "0.55",
      pointerEvents: "none"
    });
    node.appendChild(bar);
  }

  // 图标集（前缀矢量 SVG 图标；glyph 仅作 aria-label 无障碍文本）
  if (cf?.icon) {
    node.appendChild(createIconNode(cf.icon));
  }

  if (cell && cell.v !== "") {
    const needWrap = rotation !== 0 || !!cf?.dataBar || !!cf?.icon;
    const runs = cell.runs && cell.runs.length > 0 ? cell.runs : undefined;
    if (!runs) {
      if (!needWrap) {
        node.textContent = cell.v;
      } else {
        const span = document.createElement("span");
        span.textContent = cell.v;
        const scss: ElementStyleMap = {
          position: "relative",
          zIndex: "1",
          whiteSpace: wrap ? "pre-wrap" : "nowrap"
        };
        if (rotation !== 0) {
          scss.display = "inline-block";
          scss.transform = `rotate(${-rotation}deg)`;
          scss.transformOrigin = "center center";
          scss.whiteSpace = "nowrap";
        }
        setStyles(span, scss);
        node.appendChild(span);
      }
    } else {
      // 富文本：按 run 片段渲染局部样式；外层包一个 span 保持单一 flex 项与换行语义
      const holder = document.createElement("span");
      const hcss: ElementStyleMap = { whiteSpace: wrap ? "pre-wrap" : "nowrap" };
      if (needWrap) {
        hcss.position = "relative";
        hcss.zIndex = "1";
      }
      if (rotation !== 0) {
        hcss.display = "inline-block";
        hcss.transform = `rotate(${-rotation}deg)`;
        hcss.transformOrigin = "center center";
        hcss.whiteSpace = "nowrap";
      }
      for (let i = 0; i < runs.length; i++) {
        const run = runs[i];
        if (!run.t) continue;
        const rspan = document.createElement("span");
        rspan.textContent = run.t;
        const rcss: ElementStyleMap = {};
        if (run.color) rcss.color = run.color;
        if (run.bold) rcss.fontWeight = "700";
        if (run.italic) rcss.fontStyle = "italic";
        if (run.underline && run.strike) rcss.textDecoration = "underline line-through";
        else if (run.underline) rcss.textDecoration = "underline";
        else if (run.strike) rcss.textDecoration = "line-through";
        if (run.font) rcss.fontFamily = cssFontFamily(run.font);
        if (run.sizePt && run.sizePt > 0) rcss.fontSize = `${Math.round(run.sizePt * (4 / 3) * 100) / 100}px`;
        if (Object.keys(rcss).length > 0) setStyles(rspan, rcss);
        holder.appendChild(rspan);
      }
      setStyles(holder, hcss);
      node.appendChild(holder);
    }
  }

  // 批注角标 + 悬停提示
  const comment = decor?.comment;
  if (comment) {
    const mark = document.createElement("div");
    setStyles(mark, {
      position: "absolute",
      right: "0px",
      top: "0px",
      width: "0px",
      height: "0px",
      borderTop: "6px solid #e5484d",
      borderLeft: "6px solid transparent",
      pointerEvents: "none"
    });
    node.appendChild(mark);
    node.title = comment.author ? `${comment.author}:\n${comment.text}` : comment.text;
  }
  // 数据验证提示（含列表型验证的可选值，listRef 区域引用经公式求值展开）；数据验证本身不显示三角标记
  const dv = decor?.dv;
  if (dv) {
    const tipParts = [dv.promptTitle, dv.prompt].filter(Boolean) as string[];
    if (dv.listItems && dv.listItems.length > 0) tipParts.push("可选值：" + dv.listItems.join("、"));
    const tip = tipParts.join("\n");
    if (tip && !node.title) node.title = tip;
  }
  // 错误检查标记：文本形式存储的数字/日期（Excel 默认在左上角显示绿色三角）
  if (isTextStoredNumberOrDate(cell)) {
    const errMark = document.createElement("div");
    setStyles(errMark, {
      position: "absolute",
      left: "0px",
      top: "0px",
      width: "0px",
      height: "0px",
      borderTop: "5px solid #2f9e44",
      borderRight: "5px solid transparent",
      pointerEvents: "none"
    });
    node.appendChild(errMark);
  }
  return node;
}

export function createSheetRenderer(doc: WorkbookDoc, host: RenderHost): Renderer {
  let outer: HTMLDivElement | null = null;
  let gridArea: HTMLDivElement | null = null;
  let scrollEl: HTMLDivElement | null = null;
  let contentEl: HTMLDivElement | null = null;
  let cellsLayer: HTMLDivElement | null = null;
  let overlayEl: HTMLDivElement | null = null;
  let chartSheetEl: HTMLDivElement | null = null;
  let colHeaderInner: HTMLDivElement | null = null;
  let rowHeaderInner: HTMLDivElement | null = null;
  let tabsEl: HTMLDivElement | null = null;
  // 冻结窗格层
  let frozenTopLayer: HTMLDivElement | null = null;
  let frozenTopInner: HTMLDivElement | null = null;
  let frozenLeftLayer: HTMLDivElement | null = null;
  let frozenLeftInner: HTMLDivElement | null = null;
  let frozenCornerLayer: HTMLDivElement | null = null;
  let frozenCornerInner: HTMLDivElement | null = null;
  let frozenColHeaderLayer: HTMLDivElement | null = null;
  let frozenColHeaderInner: HTMLDivElement | null = null;
  let frozenRowHeaderLayer: HTMLDivElement | null = null;
  let frozenRowHeaderInner: HTMLDivElement | null = null;
  const tabEls: HTMLDivElement[] = [];

  // 单元格选区与右键复制菜单
  let selLayer: HTMLDivElement | null = null;
  let selAnchor: CellPos | null = null;
  let selFocus: CellPos | null = null;
  let selRange: CellRange | null = null;
  let selecting = false;
  // 拖动模式：待判定 / 单元格内文本选择 / 划出单元格后多选单元格
  let dragMode: "none" | "pending" | "text" | "cell" = "none";
  let dragStartX = 0;
  let dragStartY = 0;
  let dragAnchorRect: CellRange | null = null;
  let dragTextBoxes: CellCharBox[] | null = null;
  let dragTextAnchor: CellTextPos | null = null;
  let menuEl: HTMLDivElement | null = null;
  let sizeDialogEl: HTMLDivElement | null = null;
  // 表头整行/整列选择与拖拽调整列宽/行高
  let headerSel: HeaderSelection | null = null;
  let headerSelecting: { kind: HeaderAxis; anchor: number } | null = null;
  let resizeDrag: ResizeDragState | null = null;
  let resizeGuideEl: HTMLDivElement | null = null;
  let onGridMouseMove: ((e: MouseEvent) => void) | null = null;
  let onGridMouseLeave: (() => void) | null = null;
  // 每张工作表上的用户列宽/行高覆盖（不修改解析出的模型，切换工作表后保留）
  const sheetColOverrides: Array<Map<number, number>> = doc.sheets.map(() => new Map());
  const sheetRowOverrides: Array<Map<number, number>> = doc.sheets.map(() => new Map());
  let onGridMouseDown: ((e: MouseEvent) => void) | null = null;
  let onGridContextMenu: ((e: MouseEvent) => void) | null = null;
  let onGridKeyDown: ((e: KeyboardEvent) => void) | null = null;
  let onDocMouseMove: ((e: MouseEvent) => void) | null = null;
  let onDocMouseUp: (() => void) | null = null;
  let onDocMouseDown: ((e: MouseEvent) => void) | null = null;
  let onDocKeyDown: ((e: KeyboardEvent) => void) | null = null;

  let layout: SheetLayout | null = null;
  let activeIdx = 0;
  let destroyed = false;
  let rafId = 0;
  let truncatedWarned = false;
  // 渲染阶段告警按 code 去重（如元文件降级提示 metafile.record）
  const reportedRenderWarns = new Set<string>();
  let resizeObserver: ResizeObserver | null = null;
  let onScrollHandler: (() => void) | null = null;
  let onTouchStartHandler: ((e: TouchEvent) => void) | null = null;
  let onTouchMoveHandler: ((e: TouchEvent) => void) | null = null;
  let touchStartX = 0;
  let touchStartY = 0;
  let onResizeHandler: (() => void) | null = null;
  let commentMap: Map<number, SheetComment> | null = null;
  // 可池化网格（无合并单元格）：按表坐标复用单元格/表头节点，滚动时只增删差量并增量更新边框
  let pooledGrid = false;
  let plainGrid = false;
  let layoutSeq = 0;
  let lastPooledRangeKey = "";
  let overlayLayoutSeq = -1;
  let frozenColHeaderKey = "";
  let frozenRowHeaderKey = "";
  let headerShiftX = Number.NaN;
  let headerShiftY = Number.NaN;
  const cellPool = new Map<number, PooledCell>();
  const frozenTopPool = new Map<number, PooledCell>();
  const frozenLeftPool = new Map<number, PooledCell>();
  const frozenCornerPool = new Map<number, PooledCell>();
  const colHeaderPool = new Map<number, HTMLDivElement>();
  const rowHeaderPool = new Map<number, HTMLDivElement>();
  /** 主区简单单元格回收池：按列分桶复用同列节点，避免每帧新建/删除带大量内联样式的 DOM */
  const cellFreeByCol = new Map<number, RecycledCell[]>();
  const colHeaderFree: HTMLDivElement[] = [];
  const rowHeaderFree: HTMLDivElement[] = [];

  const raf = (cb: () => void): number => {
    if (typeof requestAnimationFrame === "function") return requestAnimationFrame(cb);
    return setTimeout(cb, 16) as unknown as number;
  };
  const cancelRaf = (id: number): void => {
    if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(id);
    else clearTimeout(id);
  };

  /**
   * 自动行高行（xlsx 未设 customHeight）按换行文本在当前渲染环境的实际折行数校正行高。
   * 文件里的 ht 只是 Excel 字体度量下的缓存值，浏览器字体或列宽换算略有差异时可能不足，导致 overflow:hidden 裁字。
   * 只增不减：显式行高（customHeight）与更大的缓存行高保持原样。
   */
  function fitAutoRowHeights(
    sheet: SheetData,
    colWidths: Float64Array,
    rowHeights: Float64Array,
    cols: number,
    hiddenCols: Set<number> | null,
    rowOverrides: Map<number, number> | null
  ): void {
    const autoRows = sheet.autoRows;
    if (!autoRows || autoRows.length === 0) return;
    const merges = sheet.merges;
    for (let ai = 0; ai < autoRows.length; ai++) {
      const r = autoRows[ai];
      if (r < 0 || r >= rowHeights.length || rowHeights[r] <= 0) continue;
      // 用户手动设置过行高的行不再按换行文本撑高
      if (rowOverrides && rowOverrides.has(r)) continue;
      const row = sheet.rows[r];
      if (!row) continue;
      let need = 0;
      for (const key in row) {
        const c = Number(key);
        if (c < 0 || c >= cols || hiddenCols?.has(c)) continue;
        const cell = row[c];
        if (!cell || !cell.v) continue;
        const st = styleFor(cell);
        if (!st || !st.wrap) continue;
        // 合并区域内单元格不参与自动行高（与 Excel 一致）
        if (merges && merges.length > 0 && merges.some(m => r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2)) continue;
        const f = st.font;
        const sizePx = f?.sizePt && f.sizePt > 0 ? Math.round(f.sizePt * (4 / 3) * 100) / 100 : DEFAULT_FONT_PX;
        const innerW = Math.max(1, colWidths[c] - CELL_PAD_X * 2 - 1);
        const lines = wrapText(cell.v, innerW, {
          fontFamily: cssFontFamily(f?.name),
          fontSizePx: sizePx,
          bold: !!f?.bold,
          italic: !!f?.italic
        }).length;
        // 内容盒 = 行高 - 上下 padding - 底边框 1px；末尾 +1px 吸收子像素舍入
        const h = Math.ceil(lines * sizePx * WRAP_LINE_HEIGHT) + CELL_PAD_Y * 2 + 1 + 1;
        if (h > need) need = h;
      }
      if (need > rowHeights[r]) rowHeights[r] = need;
    }
  }

  function buildLayout(
    sheet: SheetData,
    colOverrides?: Map<number, number> | null,
    rowOverrides?: Map<number, number> | null
  ): SheetLayout {
    const cols = Math.min(MAX_COLS, Math.max(sheet.maxCol + 1, MIN_COLS));
    const rows = Math.min(MAX_ROWS, Math.max(sheet.maxRow + 1, MIN_ROWS));
    if (sheet.maxRow + 1 > MAX_ROWS && !truncatedWarned) {
      truncatedWarned = true;
      host.warn("sheet.truncated", `工作表行数超过预览上限（${MAX_ROWS} 行），超出部分不显示`);
    }
    const hiddenCols = sheet.hiddenCols ? new Set(sheet.hiddenCols) : null;
    const hiddenRows = sheet.hiddenRows ? new Set(sheet.hiddenRows) : null;

    const colWidths = new Float64Array(cols);
    const colX = new Float64Array(cols + 1);
    for (let c = 0; c < cols; c++) {
      let w = colOverrides?.has(c) ? colOverrides.get(c) : sheet.colWidths ? sheet.colWidths[c] : undefined;
      if (w === undefined || w <= 0) w = sheet.defaultColWidthPx || 64;
      if (hiddenCols?.has(c)) w = 0;
      colWidths[c] = w;
      colX[c + 1] = colX[c] + w;
    }
    const rowHeights = new Float64Array(rows);
    for (let r = 0; r < rows; r++) {
      let h = rowOverrides?.has(r) ? rowOverrides.get(r) : sheet.rowHeights ? sheet.rowHeights[r] : undefined;
      if (h === undefined || h <= 0) h = sheet.defaultRowHeightPx || 20;
      if (hiddenRows?.has(r)) h = 0;
      rowHeights[r] = h;
    }
    fitAutoRowHeights(sheet, colWidths, rowHeights, cols, hiddenCols, rowOverrides ?? null);
    const rowY = new Float64Array(rows + 1);
    for (let r = 0; r < rows; r++) rowY[r + 1] = rowY[r] + rowHeights[r];
    return {
      sheet,
      cols,
      rows,
      colWidths,
      colX,
      rowHeights,
      rowY,
      totalW: colX[cols],
      totalH: rowY[rows]
    };
  }

  function styleFor(cell: SheetCell | undefined | null): SheetStyle | undefined {
    if (!cell) return undefined;
    const idx = cell.s ?? 0;
    return doc.styles[idx];
  }

  /** 当前工作表实际用到的样式均无边框/填充且无合并、无条件格式时，网格边框与视口无关，可跳过边框计算 */
  function detectPlainGrid(sheet: SheetData): boolean {
    if (sheet.merges && sheet.merges.length > 0) return false;
    if (sheet.conditionalFormats && sheet.conditionalFormats.length > 0) return false;
    const styles = doc.styles || [];
    const rows = sheet.rows;
    for (const rk in rows) {
      const row = rows[rk];
      for (const ck in row) {
        const s = row[ck].s;
        if (!s) continue;
        const st = styles[s];
        if (st && (st.border || st.fill)) return false;
      }
    }
    return true;
  }

  /** 指定坐标（合并区域内取主格）是否有可见填充：Excel 中有填充的单元格不显示默认网格线 */
  function hasCellFill(L: SheetLayout, r: number, c: number): boolean {
    const sheet = L.sheet;
    if (r < 0 || c < 0 || r >= L.rows || c >= L.cols) return false;
    if (L.rowHeights[r] <= 0 || L.colWidths[c] <= 0) return false;
    let rr = r;
    let cc = c;
    const merges = sheet.merges;
    if (merges && merges.length > 0) {
      for (let i = 0; i < merges.length; i++) {
        const m = merges[i];
        if (r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2) {
          rr = m.r1;
          cc = m.c1;
          break;
        }
      }
    }
    const cell = sheet.rows[rr] ? sheet.rows[rr][cc] : undefined;
    const st = styleFor(cell);
    return !!st && fillToCss(st.fill) !== undefined;
  }

  function dvFor(r: number, c: number): SheetDataValidation | undefined {
    const list = layout?.sheet.dataValidations;
    if (!list || list.length === 0) return undefined;
    for (const dv of list) {
      for (const m of dv.ranges) {
        if (r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2) return dv;
      }
    }
    return undefined;
  }

  /**
   * 合并相邻单元格共享边框：同一条边界只绘制一次（取相邻两侧中更强的边框），
   * 避免两格各画一条 1px 边框并排成 2px 粗线、以及区域外缘只有 1px 的粗细不均。
   * 合并单元格由其主格的完整矩形自行绘制四边，相邻普通格让出对应边。
   */
  function computeEffectiveBorder(
    L: SheetLayout,
    r: number,
    c: number,
    cc1: number,
    cc2: number,
    rr1: number,
    rr2: number,
    layer: { r1: number; r2: number; c1: number; c2: number }
  ): EffectiveBorders {
    const sheet = L.sheet;
    const merges = sheet.merges;
    const selfCell = sheet.rows[r] ? sheet.rows[r][c] : undefined;
    const selfBorder = styleFor(selfCell)?.border;
    const colVisible = (col: number): boolean => col >= 0 && col < L.cols && L.colWidths[col] > 0;
    const rowVisible = (row: number): boolean => row >= 0 && row < L.rows && L.rowHeights[row] > 0;
    const sideAt = (row: number, col: number, side: "top" | "right" | "bottom" | "left"): SheetBorderSide | undefined => {
      const cell = sheet.rows[row] ? sheet.rows[row][col] : undefined;
      return styleFor(cell)?.border?.[side];
    };
    const mergeAt = (row: number, col: number): SheetMerge | undefined => {
      if (!merges || merges.length === 0) return undefined;
      for (let i = 0; i < merges.length; i++) {
        const m = merges[i];
        if (row >= m.r1 && row <= m.r2 && col >= m.c1 && col <= m.c2) return m;
      }
      return undefined;
    };
    const mergeSide = (m: SheetMerge, side: "top" | "right" | "bottom" | "left"): SheetBorderSide | undefined =>
      sideAt(m.r1, m.c1, side);

    const eb: EffectiveBorders = {};

    // ---- 上边（与上邻的 bottom 共享） ----
    {
      const selfTop = selfBorder?.top;
      const prevVisible = rowVisible(r - 1);
      if (r === rr1 && r === layer.r1 && layer.r1 > 0) {
        // 跨层拼接边：由冻结上层最下行的 bottom 负责
        eb.top = null;
      } else if (!prevVisible) {
        eb.top = selfTop ?? null;
      } else {
        const m = mergeAt(r - 1, c);
        if (m && m.r2 === r - 1) {
          eb.top = mergeSide(m, "bottom") ? null : selfTop ?? null;
        } else {
          const w = pickBorderSide(sideAt(r - 1, c, "bottom"), selfTop);
          if (w.side === undefined) eb.top = null;
          else if (r === rr1) eb.top = w.side;
          else eb.top = w.from === 1 ? w.side : null;
        }
      }
    }

    // ---- 下边（与下邻的 top 共享） ----
    {
      const selfBottom = selfBorder?.bottom;
      const nextVisible = rowVisible(r + 1);
      if (!nextVisible) {
        eb.bottom = selfBottom; // undefined 时保持默认网格线
      } else {
        const m = mergeAt(r + 1, c);
        if (m && m.r1 === r + 1) {
          eb.bottom = mergeSide(m, "top") ? null : selfBottom;
        } else {
          const w = pickBorderSide(selfBottom, sideAt(r + 1, c, "top"));
          if (w.side === undefined) eb.bottom = undefined;
          else if (r === rr2 || r === layer.r2) eb.bottom = w.side;
          else eb.bottom = w.from === 0 ? w.side : null;
        }
      }
    }

    // ---- 左边（与左邻的 right 共享，固定以左邻为优先方） ----
    {
      const selfLeft = selfBorder?.left;
      const prevVisible = colVisible(c - 1);
      if (c === cc1 && c === layer.c1 && layer.c1 > 0) {
        // 跨层拼接边：由左侧层（冻结列 / 左上角）最右列的 right 负责
        eb.left = null;
      } else if (!prevVisible) {
        eb.left = selfLeft ?? null;
      } else {
        const m = mergeAt(r, c - 1);
        if (m && m.c2 === c - 1) {
          eb.left = mergeSide(m, "right") ? null : selfLeft ?? null;
        } else {
          const w = pickBorderSide(sideAt(r, c - 1, "right"), selfLeft);
          if (w.side === undefined) eb.left = null;
          else if (w.from === 1) eb.left = w.side;
          else if (c === cc1) eb.left = w.side;
          else eb.left = null;
        }
      }
    }

    // ---- 右边（与右邻的 left 共享，固定以本格为优先方） ----
    {
      const selfRight = selfBorder?.right;
      const nextVisible = colVisible(c + 1);
      if (!nextVisible) {
        eb.right = selfRight; // undefined 时保持默认网格线
      } else {
        const m = mergeAt(r, c + 1);
        if (m && m.c1 === c + 1) {
          eb.right = mergeSide(m, "left") ? null : selfRight;
        } else {
          const w = pickBorderSide(selfRight, sideAt(r, c + 1, "left"));
          if (w.side === undefined) eb.right = undefined;
          else if (c === cc2 || c === layer.c2) eb.right = w.side;
          else eb.right = w.from === 0 ? w.side : null;
        }
      }
    }

    // ---- 默认网格线受填充影响：共享边任一侧有填充（含白色）时该网格线不显示 ----
    if (eb.bottom === undefined && hasCellFill(L, r + 1, c)) eb.bottom = null;
    if (eb.right === undefined && hasCellFill(L, r, c + 1)) eb.right = null;

    return eb;
  }

  function cellNodeFor(
    L: SheetLayout,
    r: number,
    c: number,
    x: number,
    y: number,
    w: number,
    h: number,
    borderOverride?: EffectiveBorders
  ): HTMLDivElement {
    const sheet = L.sheet;
    const cell = sheet.rows[r] ? sheet.rows[r][c] : undefined;
    const decor: CellDecor = {};
    if (sheet.conditionalFormats && sheet.conditionalFormats.length > 0) {
      decor.cf = evaluateConditionalFormatting(sheet, sheet.conditionalFormats, doc.dxfs, r, c, cell, doc);
    }
    if (commentMap) {
      const cm = commentMap.get(r * COL_KEY_STRIDE + c);
      if (cm) decor.comment = cm;
    }
    if (sheet.dataValidations && sheet.dataValidations.length > 0) {
      const dv = dvFor(r, c);
      if (dv) {
        const items = resolveDvList(doc, sheet, dv);
        decor.dv = items && items.length > 0 ? { ...dv, listItems: items } : dv;
      }
    }
    return createCellNode(cell, styleFor(cell), x, y, w, h, decor, borderOverride);
  }

  /** 单元格是否只需根节点 + 纯文本即可表达（无装饰/富文本/换行/旋转/错误三角），可走安全回收路径 */
  function isSimpleCell(
    sheet: SheetData,
    cell: SheetCell | undefined,
    style: SheetStyle | undefined,
    key: number
  ): boolean {
    if (sheet.conditionalFormats && sheet.conditionalFormats.length > 0) return false;
    if (sheet.dataValidations && sheet.dataValidations.length > 0) return false;
    if (commentMap && commentMap.has(key)) return false;
    if (style && (style.wrap || style.rotation)) return false;
    if (cell) {
      if (cell.runs && cell.runs.length > 0) return false;
      if (isTextStoredNumberOrDate(cell)) return false;
    }
    return true;
  }

  function syncHeaders(sl: number, st: number): void {
    if (!colHeaderInner || !rowHeaderInner) return;
    if (headerShiftX !== sl) {
      headerShiftX = sl;
      colHeaderInner.style.transform = `translateX(${-sl}px)`;
    }
    if (headerShiftY !== st) {
      headerShiftY = st;
      rowHeaderInner.style.transform = `translateY(${-st}px)`;
    }
  }

  /**
   * 把 [r1,r2]×[c1,c2] 视口范围内的单元格与合并区域渲染入文档片段。
   * layer 为该层负责的行列边界（主区 / 冻结行 / 冻结列 / 左上角），普通单元格只画落在层内的部分；
   * 合并单元格跨冻结边界时在每一相交层按完整合并矩形绘制，由层自身裁剪，从而首屏拼接完整、滚动时按层固定或滚动。
   */
  function renderRegion(
    frag: DocumentFragment,
    L: SheetLayout,
    r1: number,
    r2: number,
    c1: number,
    c2: number,
    dx: number,
    dy: number,
    layer: { r1: number; r2: number; c1: number; c2: number }
  ): void {
    const sheet = L.sheet;
    const rr1 = Math.max(0, r1, layer.r1);
    const rr2 = Math.min(L.rows - 1, r2, layer.r2);
    const cc1 = Math.max(0, c1, layer.c1);
    const cc2 = Math.min(L.cols - 1, c2, layer.c2);
    if (rr1 > rr2 || cc1 > cc2) return;

    // 合并区域：与本层边界相交且与视口相交的合并，在其相交层按完整矩形绘制
    const visibleMerges: SheetMerge[] = [];
    let mergedKeys: Set<number> | null = null;
    if (sheet.merges && sheet.merges.length > 0) {
      mergedKeys = new Set<number>();
      for (const m of sheet.merges) {
        const ir1 = Math.max(m.r1, layer.r1);
        const ir2 = Math.min(m.r2, layer.r2);
        const ic1 = Math.max(m.c1, layer.c1);
        const ic2 = Math.min(m.c2, layer.c2);
        if (ir1 > ir2 || ic1 > ic2) continue;
        if (m.r2 < rr1 || m.r1 > rr2 || m.c2 < cc1 || m.c1 > cc2) continue;
        visibleMerges.push(m);
        const mr1 = Math.max(ir1, rr1);
        const mr2 = Math.min(ir2, rr2);
        const mc1 = Math.max(ic1, cc1);
        const mc2 = Math.min(ic2, cc2);
        for (let r = mr1; r <= mr2; r++) {
          const base = r * COL_KEY_STRIDE;
          for (let c = mc1; c <= mc2; c++) mergedKeys.add(base + c);
        }
      }
    }

    for (let r = rr1; r <= rr2; r++) {
      const rh = L.rowHeights[r];
      if (rh <= 0) continue;
      const y = L.rowY[r] + dy;
      const rowKey = r * COL_KEY_STRIDE;
      for (let c = cc1; c <= cc2; c++) {
        const cw = L.colWidths[c];
        if (cw <= 0) continue;
        if (mergedKeys && mergedKeys.has(rowKey + c)) continue;
        const eb = plainGrid ? undefined : computeEffectiveBorder(L, r, c, cc1, cc2, rr1, rr2, layer);
        frag.appendChild(cellNodeFor(L, r, c, L.colX[c] + dx, y, cw, rh, eb));
      }
    }
    for (const m of visibleMerges) {
      const x = L.colX[m.c1] + dx;
      const y = L.rowY[m.r1] + dy;
      const w = L.colX[m.c2 + 1] - L.colX[m.c1];
      const h = L.rowY[m.r2 + 1] - L.rowY[m.r1];
      if (w <= 0 || h <= 0) continue;
      // 合并外缘的默认网格线：邻接单元格有填充时同样隐藏（自身填充在 createCellNode 中处理）
      const eb: EffectiveBorders = {};
      if (hasCellFill(L, m.r1, m.c2 + 1)) eb.right = null;
      if (hasCellFill(L, m.r2 + 1, m.c1)) eb.bottom = null;
      frag.appendChild(cellNodeFor(L, m.r1, m.c1, x, y, w, h, eb.right === null || eb.bottom === null ? eb : undefined));
    }
  }

  function renderImages(L: SheetLayout): void {
    if (!overlayEl) return;
    const images = L.sheet.images;
    const charts = L.sheet.charts;
    const hasImages = !!images && images.length > 0;
    const hasCharts = !!charts && charts.length > 0;
    if (!hasImages && !hasCharts) {
      if (overlayLayoutSeq !== layoutSeq) {
        overlayLayoutSeq = layoutSeq;
        if (overlayEl.childElementCount > 0) clearChildren(overlayEl);
      }
      return;
    }
    // 浮动图片/图表固定在表坐标，同一工作表内不随滚动变化，只构建一次
    if (overlayLayoutSeq === layoutSeq) return;
    overlayLayoutSeq = layoutSeq;
    const frag = document.createDocumentFragment();
    if (images) for (const img of images) frag.appendChild(createImageNode(img));
    if (charts) for (const chart of charts) frag.appendChild(createChartNode(chart));
    replaceChildrenWith(overlayEl, frag);
  }

  /** 浮动图表：按锚点尺寸创建 canvas 并用 core 的 paintChart 绘制 */
  function createChartNode(chart: SheetChart): HTMLElement {
    const wrapper = document.createElement("div");
    wrapper.setAttribute("data-openloom-fileviewer-chart", chart.spec.kind);
    setStyles(wrapper, {
      position: "absolute",
      left: `${chart.x}px`,
      top: `${chart.y}px`,
      width: `${Math.max(1, chart.w)}px`,
      height: `${Math.max(1, chart.h)}px`,
      overflow: "hidden",
      pointerEvents: "none",
      background: "#ffffff"
    });
    const cw = Math.max(1, chart.w);
    const ch = Math.max(1, chart.h);
    const dpr = typeof window !== "undefined" ? Math.max(1, Math.min(2, window.devicePixelRatio || 1)) : 1;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(cw * dpr));
    canvas.height = Math.max(1, Math.round(ch * dpr));
    setStyles(canvas, { display: "block", width: "100%", height: "100%" });
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext("2d");
    } catch {
      ctx = null;
    }
    if (ctx) {
      ctx.scale(dpr, dpr);
      paintChart(ctx, chart.spec, cw, ch);
      wrapper.appendChild(canvas);
    } else {
      const fallback = document.createElement("div");
      fallback.textContent = chart.spec.title ? `[图表] ${chart.spec.title}` : "[图表]";
      setStyles(fallback, {
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        border: "1px dashed #98a2b3",
        background: "#f2f4f7",
        color: "#667085",
        fontSize: "11px",
        overflow: "hidden"
      });
      wrapper.appendChild(fallback);
    }
    return wrapper;
  }

  /** 图片/预览占位（元文件或位图无法绘制时的优雅降级，不新增告警码） */
  function createImagePlaceholder(text = "[图片无法预览]"): HTMLDivElement {
    const fallback = document.createElement("div");
    fallback.textContent = text;
    setStyles(fallback, {
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      width: "100%",
      height: "100%",
      boxSizing: "border-box",
      border: "1px dashed #98a2b3",
      background: "#f2f4f7",
      color: "#667085",
      fontSize: "11px",
      overflow: "hidden"
    });
    return fallback;
  }

  /** 按源裁剪比例对内容层（img / canvas）做负偏移与百分比放大（与既有 <img> 裁剪样式一致） */
  function applyImageCrop(el: HTMLElement, crop: SheetImage["crop"]): void {
    const l = crop?.left ?? 0;
    const tp = crop?.top ?? 0;
    const r = crop?.right ?? 0;
    const b = crop?.bottom ?? 0;
    const vw = Math.max(0.01, 1 - l - r);
    const vh = Math.max(0.01, 1 - tp - b);
    setStyles(el, {
      position: "absolute",
      left: `${(-l / vw) * 100}%`,
      top: `${(-tp / vh) * 100}%`,
      width: `${100 / vw}%`,
      height: `${100 / vh}%`,
      maxWidth: "none",
      display: "block"
    });
  }

  /** 元文件/光栅重绘的画布逻辑尺寸：按锚点像素尺寸夹在 1..2048，缺失时退回 256 */
  function imageCanvasSize(v: number, fallback = 256): number {
    if (!Number.isFinite(v) || v <= 0) return fallback;
    return Math.max(1, Math.min(2048, Math.round(v)));
  }

  /** 把重绘得到的 canvas 放入图片 wrapper（保留裁剪与旋转/翻转） */
  function appendImageCanvas(wrapper: HTMLDivElement, canvas: HTMLCanvasElement, img: SheetImage): void {
    canvas.setAttribute("role", "img");
    if (img.alt) canvas.setAttribute("aria-label", img.alt);
    applyImageCrop(canvas, img.crop);
    wrapper.appendChild(canvas);
  }

  /** 让图片 wrapper 可双击打开灯箱；返回解除函数（图片加载失败或占位时调用） */
  function attachImageZoom(wrapper: HTMLElement, img: SheetImage, data: Uint8Array, mime: string): () => void {
    const source: ImageLightboxSource = { data, mime };
    const title = img.alt ? `图片预览 · ${img.alt}` : "图片预览";
    const opener = (e: MouseEvent): void => {
      e.stopPropagation();
      openImageLightbox({ source, title });
    };
    setStyles(wrapper, { pointerEvents: "auto", cursor: "zoom-in" });
    wrapper.addEventListener("dblclick", opener);
    return () => {
      wrapper.removeEventListener("dblclick", opener);
      setStyles(wrapper, { pointerEvents: "none", cursor: "" });
    };
  }

  function createImageNode(img: SheetImage): HTMLElement {
    const wrapper = document.createElement("div");
    setStyles(wrapper, {
      position: "absolute",
      left: `${img.x}px`,
      top: `${img.y}px`,
      width: `${img.w}px`,
      height: `${img.h}px`,
      overflow: "hidden",
      pointerEvents: "none"
    });
    const transforms: string[] = [];
    if (img.rotation) transforms.push(`rotate(${img.rotation}deg)`);
    if (img.flipH) transforms.push("scaleX(-1)");
    if (img.flipV) transforms.push("scaleY(-1)");
    if (transforms.length > 0) {
      wrapper.style.transform = transforms.join(" ");
      wrapper.style.transformOrigin = "center center";
    }
    if (!img.data) {
      // 稀疏模式延迟资产：先展示加载占位，取回字节后回填并重绘该节点
      if (img.lazy && typeof host.assets.load === "function") {
        const lazyRef = img.lazy;
        wrapper.appendChild(createImagePlaceholder("[图片加载中…]"));
        host.assets
          .load(lazyRef)
          .then(bytes => {
            if (destroyed) return;
            img.data = bytes;
            if (!img.mime) img.mime = lazyRef.mime ?? detectImageMime(bytes) ?? undefined;
            clearChildren(wrapper);
            populateImageNode(wrapper, img);
          })
          .catch(() => {
            if (destroyed) return;
            clearChildren(wrapper);
            wrapper.appendChild(createImagePlaceholder());
          });
        return wrapper;
      }
      wrapper.appendChild(createImagePlaceholder());
      return wrapper;
    }
    populateImageNode(wrapper, img);
    return wrapper;
  }

  function populateImageNode(wrapper: HTMLDivElement, img: SheetImage): void {
    const data = img.data;
    if (!data) {
      wrapper.appendChild(createImagePlaceholder());
      return;
    }
    // 旧数据可能缺 mime：按魔数兜底嗅探；仍未知时保留原 image/png 行为
    const mime = img.mime ?? detectImageMime(data) ?? "image/png";

    // EMF / WMF 矢量元文件与 PICT 矢量图：core 重绘到 canvas，失败（解析失败或环境无 canvas）时显示占位
    if (mime === "image/x-emf" || mime === "image/x-wmf" || mime === "image/x-pict") {
      const painter = mime === "image/x-pict" ? renderPictToCanvas : renderMetafileToCanvas;
      let canvas: HTMLCanvasElement | null = null;
      if (typeof painter === "function") {
        try {
          const dpr = typeof window !== "undefined" ? Math.max(1, Math.min(2, window.devicePixelRatio || 1)) : 1;
          canvas = painter(data, imageCanvasSize(img.w), imageCanvasSize(img.h), {
            scale: dpr,
            onWarn: (code, message) => {
              if (reportedRenderWarns.has(code)) return;
              reportedRenderWarns.add(code);
              host.warn(code, message);
            }
          });
        } catch {
          canvas = null;
        }
      }
      if (canvas) {
        appendImageCanvas(wrapper, canvas, img);
        attachImageZoom(wrapper, img, data, mime);
        return;
      }
      wrapper.appendChild(createImagePlaceholder());
      return;
    }

    // TIFF / 裸 DIB：解码为光栅再画到 canvas；失败时显示占位
    if (mime === "image/tiff" || mime === "image/x-dib") {
      let canvas: HTMLCanvasElement | null = null;
      if (typeof decodeTiff === "function" && typeof decodeBmp === "function" && typeof rasterToCanvas === "function") {
        try {
          const raster = mime === "image/tiff" ? decodeTiff(data) : decodeBmp(data);
          if (raster) {
            const w = imageCanvasSize(img.w > 0 ? img.w : raster.width, imageCanvasSize(raster.width));
            const h = imageCanvasSize(img.h > 0 ? img.h : raster.height, imageCanvasSize(raster.height));
            canvas = rasterToCanvas(raster, w, h);
          }
        } catch {
          canvas = null;
        }
      }
      if (canvas) {
        appendImageCanvas(wrapper, canvas, img);
        attachImageZoom(wrapper, img, data, mime);
        return;
      }
      wrapper.appendChild(createImagePlaceholder());
      return;
    }

    // SVG 与常见位图：沿用 <img> + blob URL
    const url = host.assets.resolve(data, mime);
    if (!url) return;
    const im = document.createElement("img");
    applyImageCrop(im, img.crop);
    setStyles(im, { border: "0px" });
    const detachZoom = attachImageZoom(wrapper, img, data, mime);
    im.src = url;
    im.alt = img.alt ?? "";
    im.addEventListener("error", () => {
      detachZoom();
    });
    wrapper.appendChild(im);
  }

  function buildHeaderNode(text: string, left: number, top: number, w: number, h: number): HTMLDivElement {
    const node = document.createElement("div");
    setStyles(node, {
      position: "absolute",
      left: `${left}px`,
      top: `${top}px`,
      width: `${w}px`,
      height: `${h}px`,
      boxSizing: "border-box",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      fontSize: "11px",
      color: HEADER_TEXT,
      borderRight: `1px solid ${HEADER_BORDER}`,
      borderBottom: `1px solid ${HEADER_BORDER}`,
      overflow: "hidden",
      whiteSpace: "nowrap"
    });
    node.textContent = text;
    return node;
  }

  /** 图表工作表：整页绘制单个图表，覆盖网格区域（标签栏仍在外层） */
  function renderChartSheet(spec: ChartSpec): void {
    if (!chartSheetEl || !gridArea) return;
    const W = Math.max(200, gridArea.clientWidth || 800);
    const H = Math.max(160, gridArea.clientHeight || 480);
    chartSheetEl.style.display = "block";
    const node = createChartNode({ x: 0, y: 0, w: W, h: H, spec });
    replaceChildrenWith(chartSheetEl, node);
  }

  /**
   * 池化区域渲染：按表坐标复用单元格节点，仅增删视口差量。
   * 普通网格的边框结果只与该格是否处于渲染范围边界有关：内部格首次计算后可跳过，
   * 仅边界行/列（含冻结层边界）重算并按需更新四边样式，避免滚动时每帧重建整屏 DOM。
   */
  function renderPooled(
    pool: Map<number, PooledCell>,
    container: HTMLDivElement,
    L: SheetLayout,
    r1: number,
    r2: number,
    c1: number,
    c2: number,
    dx: number,
    dy: number,
    layer: { r1: number; r2: number; c1: number; c2: number },
    freeByCol?: Map<number, RecycledCell[]>
  ): void {
    const sheet = L.sheet;
    const rr1 = Math.max(0, r1, layer.r1);
    const rr2 = Math.min(L.rows - 1, r2, layer.r2);
    const cc1 = Math.max(0, c1, layer.c1);
    const cc2 = Math.min(L.cols - 1, c2, layer.c2);
    const hasCf = !!(sheet.conditionalFormats && sheet.conditionalFormats.length > 0);
    const live = new Set<number>();
    const frag = document.createDocumentFragment();
    // 先把即将离开范围的节点按列摘出池，但保留在容器内：同列新单元格可直接原地改写复用，省去 remove/append 与重建层级
    const staleByCol: Map<number, RecycledCell[]> | null = freeByCol ? new Map() : null;
    if (staleByCol) {
      const staleKeys: number[] = [];
      pool.forEach((entry, key) => {
        const r = Math.floor(key / COL_KEY_STRIDE);
        const c = key - r * COL_KEY_STRIDE;
        const kept =
          rr1 <= rr2 &&
          cc1 <= cc2 &&
          r >= rr1 &&
          r <= rr2 &&
          c >= cc1 &&
          c <= cc2 &&
          r < L.rows &&
          c < L.cols &&
          L.rowHeights[r] > 0 &&
          L.colWidths[c] > 0;
        if (!kept) staleKeys.push(key);
      });
      for (let i = 0; i < staleKeys.length; i++) {
        const key = staleKeys[i];
        const entry = pool.get(key);
        if (!entry) continue;
        pool.delete(key);
        if (entry.cache) {
          const c = key % COL_KEY_STRIDE;
          let list = staleByCol.get(c);
          if (!list) {
            list = [];
            staleByCol.set(c, list);
          }
          list.push({ node: entry.node, cache: entry.cache });
        } else if (entry.node.parentNode) {
          entry.node.parentNode.removeChild(entry.node);
        }
      }
    }
    if (rr1 <= rr2 && cc1 <= cc2) {
      for (let r = rr1; r <= rr2; r++) {
        const rh = L.rowHeights[r];
        if (rh <= 0) continue;
        const y = L.rowY[r] + dy;
        const rowKey = r * COL_KEY_STRIDE;
        const row = sheet.rows[r];
        for (let c = cc1; c <= cc2; c++) {
          const cw = L.colWidths[c];
          if (cw <= 0) continue;
          const key = rowKey + c;
          live.add(key);
          const x = L.colX[c] + dx;
          const mask = (r === rr1 ? 1 : 0) | (r === rr2 ? 2 : 0) | (c === cc1 ? 4 : 0) | (c === cc2 ? 8 : 0);
          const entry = pool.get(key);
          if (!entry) {
            const cell = row ? row[c] : undefined;
            const style = styleFor(cell);
            if (freeByCol && isSimpleCell(sheet, cell, style, key)) {
              const eb = plainGrid ? undefined : computeEffectiveBorder(L, r, c, cc1, cc2, rr1, rr2, layer);
              const borders = plainGrid ? undefined : resolveCellBorderCss(style, undefined, eb);
              let source: RecycledCell | undefined;
              const sameCol = staleByCol!.get(c);
              if (sameCol && sameCol.length > 0) source = sameCol.pop();
              if (!source) {
                for (const list of staleByCol!.values()) {
                  if (list.length > 0) {
                    source = list.pop();
                    break;
                  }
                }
              }
              if (!source) {
                const freeList = freeByCol.get(c);
                if (freeList && freeList.length > 0) source = freeList.pop();
              }
              let node: HTMLDivElement;
              let cache: SimpleCellCache;
              if (source) {
                node = source.node;
                cache = source.cache;
                updateSimpleCellNode(node, cache, cell, style, x, y, cw, rh, eb, borders);
              } else {
                const made = createSimpleCellNode(cell, style, x, y, cw, rh, eb, borders);
                node = made.node;
                cache = made.cache;
              }
              pool.set(key, { node, borders: cache.borders, borderMask: mask, x, y, cache });
              if (node.parentNode !== container) frag.appendChild(node);
              continue;
            }
            const eb = plainGrid ? undefined : computeEffectiveBorder(L, r, c, cc1, cc2, rr1, rr2, layer);
            const node = cellNodeFor(L, r, c, x, y, cw, rh, eb);
            let borders: CellBorderCss | undefined;
            if (!plainGrid) {
              const cf = hasCf
                ? evaluateConditionalFormatting(sheet, sheet.conditionalFormats!, doc.dxfs, r, c, cell, doc)
                : undefined;
              borders = resolveCellBorderCss(style, cf, eb);
            }
            pool.set(key, { node, borders, borderMask: mask, x, y });
            frag.appendChild(node);
            continue;
          }
          if (entry.x !== x || entry.y !== y) {
            entry.node.style.left = `${x}px`;
            entry.node.style.top = `${y}px`;
            entry.x = x;
            entry.y = y;
            if (entry.cache) {
              entry.cache.x = x;
              entry.cache.y = y;
            }
          }
          if (!plainGrid && entry.borderMask !== mask) {
            const cell = row ? row[c] : undefined;
            const eb = computeEffectiveBorder(L, r, c, cc1, cc2, rr1, rr2, layer);
            const cf = hasCf
              ? evaluateConditionalFormatting(sheet, sheet.conditionalFormats!, doc.dxfs, r, c, cell, doc)
              : undefined;
            applyCellBorderUpdate(entry, resolveCellBorderCss(styleFor(cell), cf, eb));
            entry.borderMask = mask;
          }
          if (entry.node.parentNode !== container) frag.appendChild(entry.node);
        }
      }
    }
    if (staleByCol) {
      staleByCol.forEach((list, col) => {
        for (let i = 0; i < list.length; i++) {
          const item = list[i];
          if (item.node.parentNode) item.node.parentNode.removeChild(item.node);
          let freeList = freeByCol!.get(col);
          if (!freeList) {
            freeList = [];
            freeByCol!.set(col, freeList);
          }
          if (freeList.length < 128) freeList.push(item);
        }
      });
    }
    removeStalePool(
      pool,
      live,
      freeByCol
        ? (key, entry) => {
            if (entry.node.parentNode) entry.node.parentNode.removeChild(entry.node);
            if (!entry.cache) return;
            const col = key % COL_KEY_STRIDE;
            let list = freeByCol.get(col);
            if (!list) {
              list = [];
              freeByCol.set(col, list);
            }
            if (list.length < 128) list.push({ node: entry.node, cache: entry.cache });
          }
        : undefined
    );
    if (frag.firstChild) container.appendChild(frag);
  }

  /** 主表头列标/行号按索引复用节点，滚动时只增删差量；离场节点保留到空闲列表以复用 */
  function renderHeaderPools(L: SheetLayout, rStart: number, rEnd: number, cStart: number, cEnd: number): void {
    if (!colHeaderInner || !rowHeaderInner) return;
    const liveCols = new Set<number>();
    const colFrag = document.createDocumentFragment();
    for (let c = cStart; c <= cEnd; c++) {
      const cw = L.colWidths[c];
      if (cw <= 0) continue;
      liveCols.add(c);
      let node = colHeaderPool.get(c);
      if (!node) {
        const recycled = colHeaderFree.length > 0 ? colHeaderFree.pop()! : undefined;
        if (recycled) {
          refreshHeaderNode(recycled, colName(c), L.colX[c], 0, cw, HEADER_H);
          node = recycled;
        } else {
          node = buildHeaderNode(colName(c), L.colX[c], 0, cw, HEADER_H);
          node.style.borderBottom = "none";
        }
        colHeaderPool.set(c, node);
        colFrag.appendChild(node);
      } else if (node.parentNode !== colHeaderInner) {
        colFrag.appendChild(node);
      }
      node.setAttribute("data-openloom-fileviewer-header-col", String(c));
    }
    removeStaleNodes(colHeaderPool, liveCols, node => {
      if (node.parentNode) node.parentNode.removeChild(node);
      if (colHeaderFree.length < 64) colHeaderFree.push(node);
    });
    if (colFrag.firstChild) colHeaderInner.appendChild(colFrag);

    const liveRows = new Set<number>();
    const rowFrag = document.createDocumentFragment();
    for (let r = rStart; r <= rEnd; r++) {
      const rh = L.rowHeights[r];
      if (rh <= 0) continue;
      liveRows.add(r);
      let node = rowHeaderPool.get(r);
      if (!node) {
        const recycled = rowHeaderFree.length > 0 ? rowHeaderFree.pop()! : undefined;
        if (recycled) {
          refreshHeaderNode(recycled, String(r + 1), 0, L.rowY[r], HEADER_W, rh);
          node = recycled;
        } else {
          node = buildHeaderNode(String(r + 1), 0, L.rowY[r], HEADER_W, rh);
          node.style.borderRight = "none";
        }
        rowHeaderPool.set(r, node);
        rowFrag.appendChild(node);
      } else if (node.parentNode !== rowHeaderInner) {
        rowFrag.appendChild(node);
      }
      node.setAttribute("data-openloom-fileviewer-header-row", String(r));
    }
    removeStaleNodes(rowHeaderPool, liveRows, node => {
      if (node.parentNode) node.parentNode.removeChild(node);
      if (rowHeaderFree.length < 64) rowHeaderFree.push(node);
    });
    if (rowFrag.firstChild) rowHeaderInner.appendChild(rowFrag);
  }

  function renderVisible(): void {
    if (destroyed || !layout || !scrollEl || !cellsLayer || !colHeaderInner || !rowHeaderInner) return;
    const L = layout;
    const sheet = L.sheet;
    updateSelectionOverlay();
    if (sheet.chartSheet) {
      renderChartSheet(sheet.chartSheet);
      return;
    }
    if (chartSheetEl && chartSheetEl.style.display !== "none") {
      chartSheetEl.style.display = "none";
      clearChildren(chartSheetEl);
    }
    const viewW = scrollEl.clientWidth || 800;
    const viewH = scrollEl.clientHeight || 400;
    const sl = scrollEl.scrollLeft;
    const st = scrollEl.scrollTop;

    const cStart = Math.min(L.cols - 1, findFirstIndex(L.colX, Math.max(0, sl - SLACK_PX), L.cols));
    const rStart = Math.min(L.rows - 1, findFirstIndex(L.rowY, Math.max(0, st - SLACK_PX), L.rows));
    const cEnd = Math.min(L.cols - 1, findFirstIndex(L.colX, sl + viewW + SLACK_PX, L.cols));
    const rEnd = Math.min(L.rows - 1, findFirstIndex(L.rowY, st + viewH + SLACK_PX, L.rows));

    const fr = Math.max(0, Math.min(sheet.freeze?.rows ?? 0, L.rows));
    const fc = Math.max(0, Math.min(sheet.freeze?.cols ?? 0, L.cols));
    const frozenH = fr > 0 ? L.rowY[fr] : 0;
    const frozenW = fc > 0 ? L.colX[fc] : 0;

    // 可池化网格：可见行列范围与影响冻结层位移的滚动量都未变化时无需更新任何节点，只需同步表头位移
    if (pooledGrid) {
      const rangeKey = `${layoutSeq}:${rStart}:${rEnd}:${cStart}:${cEnd}:${fr > 0 ? sl : 0}:${fc > 0 ? st : 0}`;
      if (rangeKey === lastPooledRangeKey) {
        syncHeaders(sl, st);
        return;
      }
      lastPooledRangeKey = rangeKey;
    } else {
      lastPooledRangeKey = "";
    }

    // 1) 主区（非冻结区）
    if (pooledGrid) {
      renderPooled(
        cellPool,
        cellsLayer,
        L,
        rStart,
        rEnd,
        cStart,
        cEnd,
        0,
        0,
        {
          r1: fr,
          r2: L.rows - 1,
          c1: fc,
          c2: L.cols - 1
        },
        cellFreeByCol
      );
    } else {
      const frag = document.createDocumentFragment();
      renderRegion(frag, L, rStart, rEnd, cStart, cEnd, 0, 0, {
        r1: fr,
        r2: L.rows - 1,
        c1: fc,
        c2: L.cols - 1
      });
      replaceChildrenWith(cellsLayer, frag);
    }

    // 2) 冻结层（层内坐标 = 完整表坐标 - 滚动量，由层 overflow 裁剪）
    // 冻结行层自表头右侧起覆盖整行宽度：非冻结列随横向滚动左移，冻结列位置由左上角层（zIndex 更高）覆盖
    if (frozenTopLayer && frozenTopInner) {
      if (fr > 0) {
        frozenTopLayer.style.display = "";
        frozenTopLayer.style.height = `${frozenH}px`;
        const layer = { r1: 0, r2: fr - 1, c1: fc, c2: L.cols - 1 };
        if (pooledGrid) {
          renderPooled(frozenTopPool, frozenTopInner, L, 0, fr - 1, cStart, cEnd, -sl, 0, layer);
        } else {
          const tf = document.createDocumentFragment();
          renderRegion(tf, L, 0, fr - 1, cStart, cEnd, -sl, 0, layer);
          replaceChildrenWith(frozenTopInner, tf);
        }
      } else {
        frozenTopLayer.style.display = "none";
        clearChildren(frozenTopInner);
      }
    }
    if (frozenLeftLayer && frozenLeftInner) {
      if (fc > 0) {
        frozenLeftLayer.style.display = "";
        frozenLeftLayer.style.width = `${frozenW}px`;
        frozenLeftLayer.style.top = `${HEADER_H + frozenH}px`;
        frozenLeftLayer.style.height = `calc(100% - ${HEADER_H + frozenH}px)`;
        const layer = { r1: fr, r2: L.rows - 1, c1: 0, c2: fc - 1 };
        if (pooledGrid) {
          renderPooled(frozenLeftPool, frozenLeftInner, L, rStart, rEnd, 0, fc - 1, 0, -frozenH - st, layer);
        } else {
          const lf = document.createDocumentFragment();
          renderRegion(lf, L, rStart, rEnd, 0, fc - 1, 0, -frozenH - st, layer);
          replaceChildrenWith(frozenLeftInner, lf);
        }
      } else {
        frozenLeftLayer.style.display = "none";
        clearChildren(frozenLeftInner);
      }
    }
    if (frozenCornerLayer && frozenCornerInner) {
      if (fr > 0 && fc > 0) {
        frozenCornerLayer.style.display = "";
        frozenCornerLayer.style.width = `${frozenW}px`;
        frozenCornerLayer.style.height = `${frozenH}px`;
        const layer = { r1: 0, r2: fr - 1, c1: 0, c2: fc - 1 };
        if (pooledGrid) {
          renderPooled(frozenCornerPool, frozenCornerInner, L, 0, fr - 1, 0, fc - 1, 0, 0, layer);
        } else {
          const cf = document.createDocumentFragment();
          renderRegion(cf, L, 0, fr - 1, 0, fc - 1, 0, 0, layer);
          replaceChildrenWith(frozenCornerInner, cf);
        }
      } else {
        frozenCornerLayer.style.display = "none";
        clearChildren(frozenCornerInner);
      }
    }
    // 冻结表头（随工作表固定，不随滚动变化）
    if (frozenColHeaderLayer && frozenColHeaderInner) {
      if (fc > 0) {
        frozenColHeaderLayer.style.display = "";
        frozenColHeaderLayer.style.width = `${frozenW}px`;
        const hk = `${layoutSeq}:${fc}`;
        if (hk !== frozenColHeaderKey) {
          frozenColHeaderKey = hk;
          const hf = document.createDocumentFragment();
          for (let c = 0; c < fc; c++) {
            const cw = L.colWidths[c];
            if (cw <= 0) continue;
            const node = buildHeaderNode(colName(c), L.colX[c], 0, cw, HEADER_H);
            node.setAttribute("data-openloom-fileviewer-header-col", String(c));
            hf.appendChild(node);
          }
          replaceChildrenWith(frozenColHeaderInner, hf);
        }
      } else {
        frozenColHeaderLayer.style.display = "none";
        clearChildren(frozenColHeaderInner);
        frozenColHeaderKey = "";
      }
    }
    if (frozenRowHeaderLayer && frozenRowHeaderInner) {
      if (fr > 0) {
        frozenRowHeaderLayer.style.display = "";
        frozenRowHeaderLayer.style.height = `${frozenH}px`;
        const hk = `${layoutSeq}:${fr}`;
        if (hk !== frozenRowHeaderKey) {
          frozenRowHeaderKey = hk;
          const hf = document.createDocumentFragment();
          for (let r = 0; r < fr; r++) {
            const rh = L.rowHeights[r];
            if (rh <= 0) continue;
            const node = buildHeaderNode(String(r + 1), 0, L.rowY[r], HEADER_W, rh);
            node.style.borderRight = "none";
            node.setAttribute("data-openloom-fileviewer-header-row", String(r));
            hf.appendChild(node);
          }
          replaceChildrenWith(frozenRowHeaderInner, hf);
        }
      } else {
        frozenRowHeaderLayer.style.display = "none";
        clearChildren(frozenRowHeaderInner);
        frozenRowHeaderKey = "";
      }
    }

    // 3) 列标与行号（主层）
    renderHeaderPools(L, rStart, rEnd, cStart, cEnd);

    // 4) 浮动图片
    renderImages(L);

    applyHeaderSelectionVisuals();
    syncHeaders(sl, st);
  }

  function scheduleRender(): void {
    if (rafId || destroyed) return;
    rafId = raf(() => {
      rafId = 0;
      renderVisible();
    });
  }

  function hitTestCell(clientX: number, clientY: number): CellPos | null {
    if (destroyed || !layout || !scrollEl) return null;
    const L = layout;
    if (L.sheet.chartSheet) return null;
    const rect = scrollEl.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    // 排除滚动条与表头区域
    if (scrollEl.clientWidth > 0 && sx >= scrollEl.clientWidth) return null;
    if (scrollEl.clientHeight > 0 && sy >= scrollEl.clientHeight) return null;
    if (sx < HEADER_W || sy < HEADER_H) return null;
    const vx = sx - HEADER_W;
    const vy = sy - HEADER_H;
    const sheet = L.sheet;
    const fr = Math.max(0, Math.min(sheet.freeze?.rows ?? 0, L.rows));
    const fc = Math.max(0, Math.min(sheet.freeze?.cols ?? 0, L.cols));
    const frozenH = fr > 0 ? L.rowY[fr] : 0;
    const frozenW = fc > 0 ? L.colX[fc] : 0;
    const sl = scrollEl.scrollLeft || 0;
    const st = scrollEl.scrollTop || 0;
    const x = frozenW > 0 && vx < frozenW ? vx : vx + sl;
    const y = frozenH > 0 && vy < frozenH ? vy : vy + st;
    const c = findFirstIndex(L.colX, x, L.cols);
    const r = findFirstIndex(L.rowY, y, L.rows);
    if (c >= L.cols || r >= L.rows) return null;
    return { r, c };
  }

  function expandCellRect(L: SheetLayout, r: number, c: number): CellRange {
    const rr = Math.max(0, Math.min(L.rows - 1, r));
    const cc = Math.max(0, Math.min(L.cols - 1, c));
    const m = mergeRectAt(L, rr, cc);
    if (m) return m;
    return { r1: rr, c1: cc, r2: rr, c2: cc };
  }

  interface HeaderCoord {
    kind: HeaderAxis;
    vx: number;
    vy: number;
    L: SheetLayout;
    sl: number;
    st: number;
    fc: number;
    fr: number;
    frozenW: number;
    frozenH: number;
  }

  function headerCoord(clientX: number, clientY: number): HeaderCoord | null {
    if (destroyed || !layout || !scrollEl || layout.sheet.chartSheet) return null;
    const L = layout;
    const rect = scrollEl.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    if (scrollEl.clientWidth > 0 && sx >= scrollEl.clientWidth) return null;
    if (scrollEl.clientHeight > 0 && sy >= scrollEl.clientHeight) return null;
    const inCol = sy >= 0 && sy < HEADER_H && sx >= HEADER_W;
    const inRow = sx >= 0 && sx < HEADER_W && sy >= HEADER_H;
    if (!inCol && !inRow) return null;
    const sheet = L.sheet;
    const fr = Math.max(0, Math.min(sheet.freeze?.rows ?? 0, L.rows));
    const fc = Math.max(0, Math.min(sheet.freeze?.cols ?? 0, L.cols));
    return {
      kind: inCol ? "col" : "row",
      vx: sx - HEADER_W,
      vy: sy - HEADER_H,
      L,
      sl: scrollEl.scrollLeft || 0,
      st: scrollEl.scrollTop || 0,
      fc,
      fr,
      frozenW: fc > 0 ? L.colX[fc] : 0,
      frozenH: fr > 0 ? L.rowY[fr] : 0
    };
  }

  function headerIndexFromCoord(m: HeaderCoord): number {
    if (m.kind === "col") {
      const x = m.fc > 0 && m.vx < m.frozenW ? Math.max(0, m.vx) : Math.max(0, m.vx) + m.sl;
      return Math.max(0, Math.min(m.L.cols - 1, findFirstIndex(m.L.colX, x, m.L.cols)));
    }
    const y = m.fr > 0 && m.vy < m.frozenH ? Math.max(0, m.vy) : Math.max(0, m.vy) + m.st;
    return Math.max(0, Math.min(m.L.rows - 1, findFirstIndex(m.L.rowY, y, m.L.rows)));
  }

  /** 表头中靠近列/行边界时返回待调整的列/行索引（列按该列右边界调整，行按该行下边界调整） */
  function hitHeaderResize(clientX: number, clientY: number): { kind: HeaderAxis; index: number } | null {
    const m = headerCoord(clientX, clientY);
    if (!m) return null;
    const L = m.L;
    const tol = HEADER_RESIZE_TOLERANCE;
    if (m.kind === "col") {
      const vx = m.vx;
      const { fc, frozenW, sl } = m;
      let best = -1;
      let bestDist = tol + 1;
      const consider = (c: number): void => {
        if (c < 0 || c >= L.cols || L.colWidths[c] <= 0) return;
        let bx: number;
        if (fc > 0 && c < fc) bx = L.colX[c + 1];
        else {
          bx = L.colX[c + 1] - sl;
          if (fc > 0 && bx < frozenW - 0.5) return;
        }
        const dist = Math.abs(vx - bx);
        if (dist <= tol && dist < bestDist) {
          bestDist = dist;
          best = c;
        }
      };
      if (fc > 0 && Math.abs(vx - frozenW) <= tol) consider(fc - 1);
      const contentX = fc > 0 && vx < frozenW ? Math.max(0, vx) : Math.max(0, vx) + sl;
      const idx = findFirstIndex(L.colX, contentX, L.cols);
      consider(idx - 1);
      consider(idx);
      return best >= 0 ? { kind: "col", index: best } : null;
    }
    const vy = m.vy;
    const { fr, frozenH, st } = m;
    let best = -1;
    let bestDist = tol + 1;
    const consider = (r: number): void => {
      if (r < 0 || r >= L.rows || L.rowHeights[r] <= 0) return;
      let by: number;
      if (fr > 0 && r < fr) by = L.rowY[r + 1];
      else {
        by = L.rowY[r + 1] - st;
        if (fr > 0 && by < frozenH - 0.5) return;
      }
      const dist = Math.abs(vy - by);
      if (dist <= tol && dist < bestDist) {
        bestDist = dist;
        best = r;
      }
    };
    if (fr > 0 && Math.abs(vy - frozenH) <= tol) consider(fr - 1);
    const contentY = fr > 0 && vy < frozenH ? Math.max(0, vy) : Math.max(0, vy) + st;
    const idx = findFirstIndex(L.rowY, contentY, L.rows);
    consider(idx - 1);
    consider(idx);
    return best >= 0 ? { kind: "row", index: best } : null;
  }

  /** 拖动选择整行/整列时，按指针位置换算对应索引（可在内容区内继续拖动扩展） */
  function headerAxisIndexAtClient(kind: HeaderAxis, clientX: number, clientY: number): number | null {
    if (destroyed || !layout || !scrollEl) return null;
    const L = layout;
    const rect = scrollEl.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const sheet = L.sheet;
    if (kind === "col") {
      const fc = Math.max(0, Math.min(sheet.freeze?.cols ?? 0, L.cols));
      const frozenW = fc > 0 ? L.colX[fc] : 0;
      const vx = sx - HEADER_W;
      const x = fc > 0 && vx < frozenW ? Math.max(0, vx) : Math.max(0, vx) + (scrollEl.scrollLeft || 0);
      const c = findFirstIndex(L.colX, x, L.cols);
      return Math.max(0, Math.min(L.cols - 1, c));
    }
    const fr = Math.max(0, Math.min(sheet.freeze?.rows ?? 0, L.rows));
    const frozenH = fr > 0 ? L.rowY[fr] : 0;
    const vy = sy - HEADER_H;
    const y = fr > 0 && vy < frozenH ? Math.max(0, vy) : Math.max(0, vy) + (scrollEl.scrollTop || 0);
    const r = findFirstIndex(L.rowY, y, L.rows);
    return Math.max(0, Math.min(L.rows - 1, r));
  }

  function recomputeSelection(): void {
    if (!layout || !selAnchor || !selFocus) {
      selRange = null;
      return;
    }
    const a = expandCellRect(layout, selAnchor.r, selAnchor.c);
    const b = expandCellRect(layout, selFocus.r, selFocus.c);
    selRange = {
      r1: Math.min(a.r1, b.r1),
      c1: Math.min(a.c1, b.c1),
      r2: Math.max(a.r2, b.r2),
      c2: Math.max(a.c2, b.c2)
    };
  }

  function clearNativeSelection(): void {
    if (typeof window === "undefined") return;
    try {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) sel.removeAllRanges();
    } catch {
      /* ignore */
    }
  }

  /** 当前原生文本选区（限定在表格区域内）的文本；无选区或空选区返回空串 */
  function getGridSelectedText(): string {
    if (!gridArea || typeof window === "undefined") return "";
    try {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return "";
      const range = sel.getRangeAt(0);
      if (range.collapsed) return "";
      if (!gridArea.contains(range.commonAncestorContainer)) return "";
      return sel.toString() || range.toString();
    } catch {
      return "";
    }
  }

  function setNativeSelection(anchor: CellTextPos, focus: CellTextPos): void {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    try {
      const sel = window.getSelection();
      if (!sel) return;
      const anySel = sel as unknown as {
        setBaseAndExtent?: (anchorNode: Node, anchorOffset: number, focusNode: Node, focusOffset: number) => void;
      };
      if (typeof anySel.setBaseAndExtent === "function") {
        anySel.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
        return;
      }
      const startRange = document.createRange();
      startRange.setStart(anchor.node, anchor.offset);
      startRange.collapse(true);
      const endRange = document.createRange();
      endRange.setStart(focus.node, focus.offset);
      endRange.collapse(true);
      let start = anchor;
      let end = focus;
      try {
        if (endRange.compareBoundaryPoints(0 /* START_TO_START */, startRange) < 0) {
          start = focus;
          end = anchor;
        }
      } catch {
        if (anchor.node === focus.node && anchor.offset > focus.offset) {
          start = focus;
          end = anchor;
        }
      }
      const range = document.createRange();
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
      sel.removeAllRanges();
      sel.addRange(range);
    } catch {
      /* ignore */
    }
  }

  function resetDragText(): void {
    dragTextBoxes = null;
    dragTextAnchor = null;
  }

  /** 按屏幕坐标找到该格（合并块）在当前可见层中的单元格节点 */
  function findCellElementAtPointer(clientX: number, clientY: number): HTMLElement | null {
    if (!layout || !scrollEl) return null;
    const L = layout;
    const hit = hitTestCell(clientX, clientY);
    if (!hit) return null;
    const mr = expandCellRect(L, hit.r, hit.c);
    const rect = scrollEl.getBoundingClientRect();
    const vx = clientX - rect.left - HEADER_W;
    const vy = clientY - rect.top - HEADER_H;
    const sheet = L.sheet;
    const fr = Math.max(0, Math.min(sheet.freeze?.rows ?? 0, L.rows));
    const fc = Math.max(0, Math.min(sheet.freeze?.cols ?? 0, L.cols));
    const frozenH = fr > 0 ? L.rowY[fr] : 0;
    const frozenW = fc > 0 ? L.colX[fc] : 0;
    const sl = scrollEl.scrollLeft || 0;
    const st = scrollEl.scrollTop || 0;
    const inFrozenCol = fc > 0 && vx < frozenW;
    const inFrozenRow = fr > 0 && vy < frozenH;
    let container: HTMLDivElement | null;
    let dx = 0;
    let dy = 0;
    if (inFrozenRow && inFrozenCol) container = frozenCornerInner;
    else if (inFrozenRow) {
      container = frozenTopInner;
      dx = -sl;
    } else if (inFrozenCol) {
      container = frozenLeftInner;
      dy = -frozenH - st;
    } else container = cellsLayer;
    if (!container) return null;
    const x = `${L.colX[mr.c1] + dx}px`;
    const y = `${L.rowY[mr.r1] + dy}px`;
    const w = `${L.colX[mr.c2 + 1] - L.colX[mr.c1]}px`;
    const h = `${L.rowY[mr.r2 + 1] - L.rowY[mr.r1]}px`;
    const children = container.children;
    for (let i = 0; i < children.length; i++) {
      const el = children[i] as HTMLElement;
      const s = el.style;
      if (s && s.left === x && s.top === y && s.width === w && s.height === h) return el;
    }
    return null;
  }

  function prepareDragText(): void {
    resetDragText();
    if (typeof document === "undefined") return;
    const el = findCellElementAtPointer(dragStartX, dragStartY);
    if (!el) return;
    const boxes = collectCellCharBoxes(el);
    if (boxes.length === 0) return;
    const anchor = cellTextPosAt(boxes, dragStartX, dragStartY);
    if (!anchor) return;
    dragTextBoxes = boxes;
    dragTextAnchor = anchor;
  }

  function updateDragTextSelection(clientX: number, clientY: number): void {
    if (!dragTextBoxes || !dragTextAnchor) return;
    const focus = cellTextPosAt(dragTextBoxes, clientX, clientY);
    if (!focus) return;
    setNativeSelection(dragTextAnchor, focus);
  }

  function copyPlainText(text: string): void {
    if (!text) return;
    writeTextOrCommand(text, escapeHtmlText(text).replace(/\r\n|\r|\n/g, "<br>"));
  }

  function renderHeaderSelectionOverlay(layer: HTMLDivElement, L: SheetLayout): void {
    if (!headerSel) {
      layer.style.display = "none";
      clearChildren(layer);
      return;
    }
    const hs = headerSel;
    // 整列/整行按完整选区矩形绘制，与单元格多选共用边框、底色挖空与冻结拆段逻辑
    const range: CellRange =
      hs.kind === "col"
        ? { r1: 0, c1: hs.a, r2: L.rows - 1, c2: hs.b }
        : { r1: hs.a, c1: 0, r2: hs.b, c2: L.cols - 1 };
    const anchor: CellPos = hs.kind === "col" ? { r: 0, c: hs.a } : { r: hs.a, c: 0 };
    if (!paintSelectionBoxes(layer, L, range, anchor, "data-openloom-fileviewer-header-selection", hs.kind)) {
      layer.style.display = "none";
      clearChildren(layer);
    }
  }

  /**
   * 在选区层绘制高亮块：底色挖掉活动单元格（锚点合并块）、外缘画 2px 粗框，跨冻结边界拆段。
   * 返回 false 表示视口无有效尺寸或范围无效，未完成绘制。
   */
  function paintSelectionBoxes(
    layer: HTMLDivElement,
    L: SheetLayout,
    range: CellRange,
    anchor: CellPos | null,
    boxAttr: string,
    boxVal: string
  ): boolean {
    layer.style.display = "";
    clearChildren(layer);
    if (!scrollEl) return false;
    const c1 = Math.max(0, Math.min(L.cols - 1, range.c1));
    const c2 = Math.max(0, Math.min(L.cols - 1, range.c2));
    const r1 = Math.max(0, Math.min(L.rows - 1, range.r1));
    const r2 = Math.max(0, Math.min(L.rows - 1, range.r2));
    if (c2 < c1 || r2 < r1) return false;
    const sheet = L.sheet;
    const fr = Math.max(0, Math.min(sheet.freeze?.rows ?? 0, L.rows));
    const fc = Math.max(0, Math.min(sheet.freeze?.cols ?? 0, L.cols));
    const frozenH = fr > 0 ? L.rowY[fr] : 0;
    const frozenW = fc > 0 ? L.colX[fc] : 0;
    const sl = scrollEl.scrollLeft || 0;
    const st = scrollEl.scrollTop || 0;
    const x0 = L.colX[c1];
    const x1 = L.colX[c2 + 1];
    const y0 = L.rowY[r1];
    const y1 = L.rowY[r2 + 1];
    const vw = (scrollEl.clientWidth || (L.totalW + HEADER_W)) - HEADER_W;
    const vh = (scrollEl.clientHeight || (L.totalH + HEADER_H)) - HEADER_H;
    if (vw <= 0 || vh <= 0) return false;
    // 选区按冻结边界拆块：冻结部分保持视口坐标，主区部分随滚动平移
    const xSegs: Array<{ a: number; b: number; min: number; left: boolean; right: boolean }> = [];
    if (frozenW > 0) {
      if (x0 < frozenW) xSegs.push({ a: x0, b: Math.min(x1, frozenW), min: 0, left: true, right: x1 <= frozenW });
      if (x1 > frozenW) {
        const nx = Math.max(x0, frozenW);
        xSegs.push({ a: nx - sl, b: x1 - sl, min: frozenW, left: x0 >= frozenW, right: true });
      }
    } else {
      xSegs.push({ a: x0 - sl, b: x1 - sl, min: 0, left: true, right: true });
    }
    const ySegs: Array<{ a: number; b: number; min: number; top: boolean; bottom: boolean }> = [];
    if (frozenH > 0) {
      if (y0 < frozenH) ySegs.push({ a: y0, b: Math.min(y1, frozenH), min: 0, top: true, bottom: y1 <= frozenH });
      if (y1 > frozenH) {
        const ny = Math.max(y0, frozenH);
        ySegs.push({ a: ny - st, b: y1 - st, min: frozenH, top: y0 >= frozenH, bottom: true });
      }
    } else {
      ySegs.push({ a: y0 - st, b: y1 - st, min: 0, top: true, bottom: true });
    }
    // 活动单元格（选区锚点所在的合并块）不画选中底色，与 Excel 一致
    const anchorRects: SelectionRect[] = [];
    if (anchor) {
      const ar = expandCellRect(L, anchor.r, anchor.c);
      const mx0 = L.colX[ar.c1];
      const mx1 = L.colX[ar.c2 + 1];
      const my0 = L.rowY[ar.r1];
      const my1 = L.rowY[ar.r2 + 1];
      const axRanges: Array<[number, number]> = [];
      if (frozenW > 0) {
        if (mx0 < frozenW) axRanges.push([mx0, Math.min(mx1, frozenW)]);
        if (mx1 > frozenW) axRanges.push([Math.max(mx0, frozenW) - sl, mx1 - sl]);
      } else {
        axRanges.push([mx0 - sl, mx1 - sl]);
      }
      const ayRanges: Array<[number, number]> = [];
      if (frozenH > 0) {
        if (my0 < frozenH) ayRanges.push([my0, Math.min(my1, frozenH)]);
        if (my1 > frozenH) ayRanges.push([Math.max(my0, frozenH) - st, my1 - st]);
      } else {
        ayRanges.push([my0 - st, my1 - st]);
      }
      for (let i = 0; i < axRanges.length; i++) {
        for (let j = 0; j < ayRanges.length; j++) {
          anchorRects.push({
            x: axRanges[i][0],
            y: ayRanges[j][0],
            w: axRanges[i][1] - axRanges[i][0],
            h: ayRanges[j][1] - ayRanges[j][0]
          });
        }
      }
    }
    for (let xi = 0; xi < xSegs.length; xi++) {
      for (let yi = 0; yi < ySegs.length; yi++) {
        const ax = Math.max(xSegs[xi].min, xSegs[xi].a, 0);
        const bx = Math.min(vw, xSegs[xi].b);
        const ay = Math.max(ySegs[yi].min, ySegs[yi].a, 0);
        const by = Math.min(vh, ySegs[yi].b);
        if (bx - ax <= 0.5 || by - ay <= 0.5) continue;
        // 仅当该段未被视口/冻结边界裁剪时，才把对应边视为选区外缘
        const showTop = ySegs[yi].top && ay <= ySegs[yi].a + 0.5;
        const showBottom = ySegs[yi].bottom && by >= ySegs[yi].b - 0.5;
        const showLeft = xSegs[xi].left && ax <= xSegs[xi].a + 0.5;
        const showRight = xSegs[xi].right && bx >= xSegs[xi].b - 0.5;
        const box = document.createElement("div");
        box.setAttribute(boxAttr, boxVal);
        // 选区高亮层向左上多伸出 2px（见 selLayer），故节点坐标 +2；背景盒仍精确覆盖选区矩形
        setStyles(box, {
          position: "absolute",
          left: `${ax + 2}px`,
          top: `${ay + 2}px`,
          width: `${bx - ax}px`,
          height: `${by - ay}px`,
          boxSizing: "border-box",
          pointerEvents: "none"
        });
        // 选区底色：挖掉活动单元格（锚点合并块）区域，多选时活动格保留原底色，单选无底色
        let fillParts: SelectionRect[] = [{ x: ax, y: ay, w: bx - ax, h: by - ay }];
        for (let k = 0; k < anchorRects.length && fillParts.length > 0; k++) {
          const next: SelectionRect[] = [];
          for (let m = 0; m < fillParts.length; m++) {
            const pieces = subtractSelectionRect(fillParts[m], anchorRects[k]);
            for (let p = 0; p < pieces.length; p++) next.push(pieces[p]);
          }
          fillParts = next;
        }
        for (let k = 0; k < fillParts.length; k++) {
          const part = fillParts[k];
          if (part.w <= 0.5 || part.h <= 0.5) continue;
          const fill = document.createElement("div");
          fill.setAttribute("data-openloom-fileviewer-selection-fill", "1");
          setStyles(fill, {
            position: "absolute",
            left: `${part.x - ax}px`,
            top: `${part.y - ay}px`,
            width: `${part.w}px`,
            height: `${part.h}px`,
            background: "rgba(33, 115, 70, 0.08)",
            pointerEvents: "none"
          });
          box.appendChild(fill);
        }
        // 原网格线（right/bottom 边框）统一画在边界内侧 1px 的 [b-1, b] 像素带；
        // 粗框覆盖原线并统一向外扩 1px：上/左向外即左上（落在 [b-2, b]），右/下向外即右下（落在 [b-1, b+1]）
        const addEdge = (side: "top" | "right" | "bottom" | "left"): void => {
          const edge = document.createElement("div");
          edge.setAttribute("data-openloom-fileviewer-selection-edge", side);
          const edgeStyles: Record<string, string> = {
            position: "absolute",
            background: SELECTION_BORDER_COLOR,
            pointerEvents: "none"
          };
          if (side === "top") {
            edgeStyles.left = "-2px";
            edgeStyles.right = "-1px";
            edgeStyles.top = "-2px";
            edgeStyles.height = `${SELECTION_BORDER_WIDTH}px`;
          } else if (side === "bottom") {
            edgeStyles.left = "-2px";
            edgeStyles.right = "-1px";
            edgeStyles.bottom = "-1px";
            edgeStyles.height = `${SELECTION_BORDER_WIDTH}px`;
          } else if (side === "left") {
            edgeStyles.top = "-2px";
            edgeStyles.bottom = "-1px";
            edgeStyles.left = "-2px";
            edgeStyles.width = `${SELECTION_BORDER_WIDTH}px`;
          } else {
            edgeStyles.top = "-2px";
            edgeStyles.bottom = "-1px";
            edgeStyles.right = "-1px";
            edgeStyles.width = `${SELECTION_BORDER_WIDTH}px`;
          }
          setStyles(edge, edgeStyles);
          box.appendChild(edge);
        };
        if (showTop) addEdge("top");
        if (showRight) addEdge("right");
        if (showBottom) addEdge("bottom");
        if (showLeft) addEdge("left");
        layer.appendChild(box);
      }
    }
    return true;
  }

  function updateSelectionOverlay(): void {
    const layer = selLayer;
    if (!layer) return;
    const hide = (): void => {
      layer.style.display = "none";
      clearChildren(layer);
    };
    if (!layout || !scrollEl || layout.sheet.chartSheet) {
      hide();
      return;
    }
    if (!selRange) {
      if (headerSel) renderHeaderSelectionOverlay(layer, layout);
      else hide();
      return;
    }
    if (!paintSelectionBoxes(layer, layout, selRange, selAnchor, "data-openloom-fileviewer-selection", "1")) hide();
  }

  function clearCellSelection(): void {
    selecting = false;
    dragMode = "none";
    dragAnchorRect = null;
    resetDragText();
    clearNativeSelection();
    selAnchor = null;
    selFocus = null;
    selRange = null;
  }

  function styleHeaderNode(node: HTMLElement, kind: HeaderAxis, index: number): void {
    const active = !!headerSel && headerSel.kind === kind && index >= headerSel.a && index <= headerSel.b;
    node.style.background = active ? HEADER_SELECTED_BG : "transparent";
    node.style.color = active ? HEADER_SELECTED_TEXT : HEADER_TEXT;
    node.style.fontWeight = active ? "600" : "400";
  }

  function applyHeaderSelectionVisuals(): void {
    colHeaderPool.forEach((node, c) => styleHeaderNode(node, "col", c));
    rowHeaderPool.forEach((node, r) => styleHeaderNode(node, "row", r));
    const refresh = (inner: HTMLDivElement | null, kind: HeaderAxis, attr: string): void => {
      if (!inner) return;
      const kids = inner.children;
      for (let i = 0; i < kids.length; i++) {
        const node = kids[i] as HTMLElement;
        const raw = node.getAttribute(attr);
        if (raw === null) continue;
        const idx = Number(raw);
        if (!Number.isFinite(idx)) continue;
        styleHeaderNode(node, kind, idx);
      }
    };
    refresh(frozenColHeaderInner, "col", "data-openloom-fileviewer-header-col");
    refresh(frozenRowHeaderInner, "row", "data-openloom-fileviewer-header-row");
  }

  function clearHeaderSelection(): void {
    headerSel = null;
    headerSelecting = null;
    applyHeaderSelectionVisuals();
  }

  function resetSelection(): void {
    clearCellSelection();
    headerSel = null;
    headerSelecting = null;
    resizeDrag = null;
    hideResizeGuide();
    if (scrollEl) scrollEl.style.cursor = "";
    closeMenu();
    closeSizeDialog();
    applyHeaderSelectionVisuals();
    updateSelectionOverlay();
  }

  function ensureResizeGuide(): HTMLDivElement | null {
    if (resizeGuideEl && resizeGuideEl.parentNode) return resizeGuideEl;
    if (!gridArea) return null;
    resizeGuideEl = document.createElement("div");
    resizeGuideEl.setAttribute("data-openloom-fileviewer-resize-guide", "1");
    setStyles(resizeGuideEl, {
      position: "absolute",
      zIndex: "9",
      background: SELECTION_BORDER_COLOR,
      pointerEvents: "none",
      display: "none"
    });
    gridArea.appendChild(resizeGuideEl);
    return resizeGuideEl;
  }

  function hideResizeGuide(): void {
    if (resizeGuideEl) resizeGuideEl.style.display = "none";
  }

  function updateResizeGuide(): void {
    if (!resizeDrag || !layout || !scrollEl) {
      hideResizeGuide();
      return;
    }
    const guide = ensureResizeGuide();
    if (!guide) return;
    const L = layout;
    const sheet = L.sheet;
    const fr = Math.max(0, Math.min(sheet.freeze?.rows ?? 0, L.rows));
    const fc = Math.max(0, Math.min(sheet.freeze?.cols ?? 0, L.cols));
    if (resizeDrag.kind === "col") {
      const c = resizeDrag.index;
      const frozen = fc > 0 && c < fc;
      const bx = frozen ? L.colX[c + 1] : L.colX[c + 1] - (scrollEl.scrollLeft || 0);
      setStyles(guide, {
        left: `${HEADER_W + bx - 1}px`,
        top: `${HEADER_H}px`,
        right: "auto",
        bottom: "0px",
        width: "2px",
        height: "auto"
      });
    } else {
      const r = resizeDrag.index;
      const frozen = fr > 0 && r < fr;
      const by = frozen ? L.rowY[r + 1] : L.rowY[r + 1] - (scrollEl.scrollTop || 0);
      setStyles(guide, {
        left: `${HEADER_W}px`,
        top: `${HEADER_H + by - 1}px`,
        right: "0px",
        bottom: "auto",
        width: "auto",
        height: "2px"
      });
    }
    guide.style.display = "block";
  }

  function rebuildLayoutFromOverrides(): void {
    if (!layout || !scrollEl) return;
    const sheet = doc.sheets[activeIdx];
    layout = buildLayout(sheet, sheetColOverrides[activeIdx], sheetRowOverrides[activeIdx]);
    layoutSeq++;
    lastPooledRangeKey = "";
    frozenColHeaderKey = "";
    frozenRowHeaderKey = "";
    cellPool.clear();
    frozenTopPool.clear();
    frozenLeftPool.clear();
    frozenCornerPool.clear();
    colHeaderPool.clear();
    rowHeaderPool.clear();
    cellFreeByCol.clear();
    colHeaderFree.length = 0;
    rowHeaderFree.length = 0;
    if (cellsLayer) clearChildren(cellsLayer);
    if (colHeaderInner) clearChildren(colHeaderInner);
    if (rowHeaderInner) clearChildren(rowHeaderInner);
    if (frozenTopInner) clearChildren(frozenTopInner);
    if (frozenLeftInner) clearChildren(frozenLeftInner);
    if (frozenCornerInner) clearChildren(frozenCornerInner);
    if (frozenColHeaderInner) clearChildren(frozenColHeaderInner);
    if (frozenRowHeaderInner) clearChildren(frozenRowHeaderInner);
    if (contentEl) {
      contentEl.style.width = `${HEADER_W + layout.totalW}px`;
      contentEl.style.height = `${HEADER_H + layout.totalH}px`;
    }
    renderVisible();
    updateResizeGuide();
  }

  function endResizeDrag(): void {
    resizeDrag = null;
    hideResizeGuide();
    if (scrollEl) scrollEl.style.cursor = "";
  }

  function cancelResizeDrag(): void {
    const d = resizeDrag;
    if (!d) return;
    const overrides = d.kind === "col" ? sheetColOverrides[activeIdx] : sheetRowOverrides[activeIdx];
    if (d.prevOverride === undefined) overrides.delete(d.index);
    else overrides.set(d.index, d.prevOverride);
    endResizeDrag();
    if (layout) rebuildLayoutFromOverrides();
  }

  function updateResizeDrag(e: MouseEvent): void {
    const d = resizeDrag;
    if (!d || !layout) return;
    let next: number;
    if (d.kind === "col") {
      next = Math.max(MIN_COL_WIDTH, Math.min(MAX_COL_WIDTH, Math.round(d.startSize + (e.clientX - d.startPos))));
      if (next === layout.colWidths[d.index]) return;
      sheetColOverrides[activeIdx].set(d.index, next);
    } else {
      next = Math.max(MIN_ROW_HEIGHT, Math.min(MAX_ROW_HEIGHT, Math.round(d.startSize + (e.clientY - d.startPos))));
      if (next === layout.rowHeights[d.index]) return;
      sheetRowOverrides[activeIdx].set(d.index, next);
    }
    rebuildLayoutFromOverrides();
  }

  function closeSizeDialog(): void {
    if (!sizeDialogEl) return;
    if (sizeDialogEl.parentNode) sizeDialogEl.parentNode.removeChild(sizeDialogEl);
    sizeDialogEl = null;
  }

  function openSizeDialog(kind: HeaderAxis): void {
    closeSizeDialog();
    if (!layout || !headerSel || headerSel.kind !== kind || typeof document === "undefined") return;
    const L = layout;
    const a = headerSel.a;
    const b = headerSel.b;
    const isCol = kind === "col";
    const label = isCol ? "列宽" : "行高";
    const min = isCol ? MIN_COL_WIDTH : MIN_ROW_HEIGHT;
    const max = isCol ? MAX_COL_WIDTH : MAX_ROW_HEIGHT;
    const cur = isCol
      ? L.colWidths[Math.max(0, Math.min(L.cols - 1, a))]
      : L.rowHeights[Math.max(0, Math.min(L.rows - 1, a))];
    const overlay = document.createElement("div");
    overlay.setAttribute("data-openloom-fileviewer-size-overlay", "1");
    setStyles(overlay, {
      position: "fixed",
      left: "0px",
      top: "0px",
      right: "0px",
      bottom: "0px",
      zIndex: "10000",
      background: "rgba(15, 23, 42, 0.18)",
      display: "flex",
      alignItems: "center",
      justifyContent: "center"
    });
    const dialog = document.createElement("div");
    dialog.setAttribute("data-openloom-fileviewer-size-dialog", kind);
    dialog.setAttribute("role", "dialog");
    setStyles(dialog, {
      width: "260px",
      boxSizing: "border-box",
      background: "#ffffff",
      border: `1px solid ${HEADER_BORDER}`,
      borderRadius: "6px",
      boxShadow: "0 8px 24px rgba(0, 0, 0, 0.18)",
      padding: "14px 16px",
      fontFamily: "inherit",
      fontSize: "13px",
      color: "#1f2329"
    });
    const title = document.createElement("div");
    title.textContent = `设置${label}`;
    setStyles(title, { fontSize: "14px", fontWeight: "600", marginBottom: "10px" });
    const fieldLabel = document.createElement("div");
    fieldLabel.textContent = `${label}（px）`;
    setStyles(fieldLabel, { fontSize: "12px", color: "#5b6470", marginBottom: "4px" });
    const input = document.createElement("input");
    input.type = "number";
    input.setAttribute("data-openloom-fileviewer-size-input", "1");
    input.min = String(min);
    input.max = String(max);
    input.step = "1";
    input.value = String(Math.max(0, Math.round(cur > 0 ? cur : isCol ? 80 : 24)));
    setStyles(input, {
      width: "100%",
      boxSizing: "border-box",
      padding: "6px 8px",
      border: "1px solid #cfd5dd",
      borderRadius: "4px",
      fontSize: "13px",
      color: "#1f2329",
      outline: "none",
      fontFamily: "inherit"
    });
    const actions = document.createElement("div");
    setStyles(actions, { display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "14px" });
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "取消";
    cancel.setAttribute("data-openloom-fileviewer-size-cancel", "1");
    setStyles(cancel, {
      padding: "4px 12px",
      borderRadius: "4px",
      border: `1px solid ${HEADER_BORDER}`,
      background: "#ffffff",
      color: "#1f2329",
      fontSize: "12px",
      cursor: "pointer",
      fontFamily: "inherit"
    });
    const ok = document.createElement("button");
    ok.type = "button";
    ok.textContent = "确定";
    ok.setAttribute("data-openloom-fileviewer-size-ok", "1");
    setStyles(ok, {
      padding: "4px 12px",
      borderRadius: "4px",
      border: "1px solid #217346",
      background: "#217346",
      color: "#ffffff",
      fontSize: "12px",
      cursor: "pointer",
      fontFamily: "inherit"
    });
    actions.appendChild(cancel);
    actions.appendChild(ok);
    dialog.appendChild(title);
    dialog.appendChild(fieldLabel);
    dialog.appendChild(input);
    dialog.appendChild(actions);
    overlay.appendChild(dialog);
    const confirm = (): void => {
      const raw = Number(input.value);
      if (!Number.isFinite(raw)) {
        try {
          input.focus();
        } catch {
          /* ignore */
        }
        return;
      }
      const value = Math.max(min, Math.min(max, Math.round(raw)));
      closeSizeDialog();
      if (!layout) return;
      const overrides = isCol ? sheetColOverrides[activeIdx] : sheetRowOverrides[activeIdx];
      const limit = isCol ? layout.cols : layout.rows;
      for (let i = Math.max(0, a); i <= Math.min(limit - 1, b); i++) overrides.set(i, value);
      rebuildLayoutFromOverrides();
    };
    ok.addEventListener("click", ev => {
      ev.stopPropagation();
      confirm();
    });
    cancel.addEventListener("click", ev => {
      ev.stopPropagation();
      closeSizeDialog();
    });
    overlay.addEventListener("mousedown", ev => {
      if (ev.target === overlay) {
        ev.stopPropagation();
        closeSizeDialog();
      }
    });
    overlay.addEventListener("contextmenu", ev => {
      if (ev.target === overlay) {
        ev.preventDefault();
        closeSizeDialog();
      }
    });
    dialog.addEventListener("mousedown", ev => ev.stopPropagation());
    input.addEventListener("keydown", ev => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        confirm();
      } else if (ev.key === "Escape" || ev.key === "Esc") {
        ev.preventDefault();
        ev.stopPropagation();
        closeSizeDialog();
      }
    });
    dialog.addEventListener("keydown", ev => {
      if (ev.key === "Escape" || ev.key === "Esc") {
        ev.preventDefault();
        ev.stopPropagation();
        closeSizeDialog();
      }
    });
    const parent = document.body || document.documentElement;
    if (!parent) return;
    parent.appendChild(overlay);
    sizeDialogEl = overlay;
    try {
      input.focus();
      input.select();
    } catch {
      /* ignore */
    }
  }

  function closeMenu(): void {
    if (!menuEl) return;
    if (menuEl.parentNode) menuEl.parentNode.removeChild(menuEl);
    menuEl = null;
  }

  function openContextMenu(
    clientX: number,
    clientY: number,
    copyText?: string | null,
    sizeKind?: HeaderAxis | null
  ): void {
    closeMenu();
    if (typeof document === "undefined") return;
    const menu = document.createElement("div");
    menu.setAttribute("data-openloom-fileviewer-menu", "1");
    setStyles(menu, {
      position: "fixed",
      left: `${Math.max(0, clientX)}px`,
      top: `${Math.max(0, clientY)}px`,
      zIndex: "9999",
      minWidth: "88px",
      padding: "4px 0",
      background: "#ffffff",
      border: `1px solid ${HEADER_BORDER}`,
      borderRadius: "4px",
      boxSizing: "border-box",
      boxShadow: "0 4px 12px rgba(0, 0, 0, 0.14)",
      fontFamily: "inherit",
      fontSize: "12px",
      color: "#1f2329",
      userSelect: "none"
    });
    const item = document.createElement("div");
    item.setAttribute("role", "menuitem");
    if (sizeKind) {
      item.setAttribute("data-openloom-fileviewer-menu-size", sizeKind);
      item.textContent = sizeKind === "col" ? "设置列宽…" : "设置行高…";
    } else {
      item.setAttribute("data-openloom-fileviewer-menu-copy", "1");
      item.textContent = "复制";
    }
    setStyles(item, {
      padding: "6px 14px",
      cursor: "pointer",
      whiteSpace: "nowrap",
      lineHeight: "18px",
      background: "transparent"
    });
    item.addEventListener("mouseenter", () => {
      item.style.background = "#eef4ff";
    });
    item.addEventListener("mouseleave", () => {
      item.style.background = "transparent";
    });
    item.addEventListener("click", ev => {
      ev.stopPropagation();
      closeMenu();
      if (sizeKind) openSizeDialog(sizeKind);
      else if (copyText !== undefined && copyText !== null) copyPlainText(copyText);
      else copySelection();
    });
    menu.appendChild(item);
    const parent = document.body || document.documentElement;
    if (!parent) return;
    parent.appendChild(menu);
    menuEl = menu;
    // 避免菜单超出视口
    const w = menu.offsetWidth;
    const h = menu.offsetHeight;
    if (w > 0 || h > 0) {
      const winW = typeof window !== "undefined" ? window.innerWidth : 0;
      const winH = typeof window !== "undefined" ? window.innerHeight : 0;
      let left = Math.max(0, clientX);
      let top = Math.max(0, clientY);
      if (winW > 0 && left + w > winW - 4) left = Math.max(4, winW - w - 4);
      if (winH > 0 && top + h > winH - 4) top = Math.max(4, winH - h - 4);
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
    }
  }

  function tsvCell(text: string): string {
    if (text.indexOf("\t") >= 0 || text.indexOf("\n") >= 0 || text.indexOf("\r") >= 0 || text.indexOf('"') >= 0) {
      return `"${text.replace(/"/g, '""')}"`;
    }
    return text;
  }

  function buildSelectionTsv(L: SheetLayout, range: CellRange): string {
    const sheet = L.sheet;
    const visCols: number[] = [];
    for (let c = range.c1; c <= range.c2; c++) {
      if (c >= 0 && c < L.cols && L.colWidths[c] > 0) visCols.push(c);
    }
    const visRows: number[] = [];
    for (let r = range.r1; r <= range.r2; r++) {
      if (r >= 0 && r < L.rows && L.rowHeights[r] > 0) visRows.push(r);
    }
    if (visCols.length === 0 || visRows.length === 0) return "";
    // 合并区域内的从格输出为空（即使解析层保留了从格数据）
    const blanks = new Map<number, Array<[number, number]>>();
    const addBlank = (r: number, a: number, b: number): void => {
      if (a > b) return;
      let list = blanks.get(r);
      if (!list) {
        list = [];
        blanks.set(r, list);
      }
      list.push([a, b]);
    };
    const merges = sheet.merges;
    if (merges && merges.length > 0) {
      for (let i = 0; i < merges.length; i++) {
        const m = merges[i];
        if (m.r2 < range.r1 || m.r1 > range.r2 || m.c2 < range.c1 || m.c1 > range.c2) continue;
        const rr1 = Math.max(m.r1, range.r1);
        const rr2 = Math.min(m.r2, range.r2);
        const cc1 = Math.max(m.c1, range.c1);
        const cc2 = Math.min(m.c2, range.c2);
        for (let r = rr1; r <= rr2; r++) {
          if (r === m.r1 && cc1 <= m.c1 + 1) addBlank(r, Math.max(cc1, m.c1 + 1), cc2);
          else addBlank(r, cc1, cc2);
        }
      }
    }
    const blankedAt = (ints: Array<[number, number]> | undefined, c: number): boolean => {
      if (!ints) return false;
      for (let i = 0; i < ints.length; i++) {
        if (c >= ints[i][0] && c <= ints[i][1]) return true;
      }
      return false;
    };
    const lines: string[] = [];
    for (let ri = 0; ri < visRows.length; ri++) {
      const r = visRows[ri];
      const row = sheet.rows[r];
      const ints = blanks.get(r);
      const cells: string[] = [];
      for (let ci = 0; ci < visCols.length; ci++) {
        const c = visCols[ci];
        let v = "";
        if (row && !blankedAt(ints, c)) {
          const cell = row[c];
          if (cell && cell.v) v = cell.v;
        }
        cells.push(tsvCell(v));
      }
      lines.push(cells.join("\t"));
    }
    return lines.join("\r\n");
  }

  function escapeHtmlText(text: string): string {
    return text
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function htmlCellText(text: string): string {
    return escapeHtmlText(text).replace(/\r\n|\r|\n/g, "<br>");
  }

  /** 生成选区 HTML 表格（含合并 colspan/rowspan、内联样式，跳过隐藏行列） */
  function buildSelectionHtml(L: SheetLayout, range: CellRange): string {
    const sheet = L.sheet;
    const visCols: number[] = [];
    for (let c = range.c1; c <= range.c2; c++) {
      if (c >= 0 && c < L.cols && L.colWidths[c] > 0) visCols.push(c);
    }
    const visRows: number[] = [];
    for (let r = range.r1; r <= range.r2; r++) {
      if (r >= 0 && r < L.rows && L.rowHeights[r] > 0) visRows.push(r);
    }
    if (visCols.length === 0 || visRows.length === 0) return "<html><body></body></html>";
    const rowIndex = new Map<number, number>();
    for (let i = 0; i < visRows.length; i++) rowIndex.set(visRows[i], i);
    const colIndex = new Map<number, number>();
    for (let i = 0; i < visCols.length; i++) colIndex.set(visCols[i], i);
    const covered = new Set<number>();
    const spans = new Map<number, { rowspan: number; colspan: number }>();
    const merges = sheet.merges;
    if (merges && merges.length > 0) {
      for (let i = 0; i < merges.length; i++) {
        const m = merges[i];
        if (m.r2 < range.r1 || m.r1 > range.r2 || m.c2 < range.c1 || m.c1 > range.c2) continue;
        const rs = rowIndex.get(m.r1);
        const cs = colIndex.get(m.c1);
        // 合并主格不在选区内：选区内从格保持空白 td，不做跨行跨列
        if (rs === undefined || cs === undefined) continue;
        let rspan = 0;
        for (let ri = rs; ri < visRows.length && visRows[ri] <= m.r2; ri++) rspan++;
        let cspan = 0;
        for (let ci = cs; ci < visCols.length && visCols[ci] <= m.c2; ci++) cspan++;
        spans.set(m.r1 * COL_KEY_STRIDE + m.c1, { rowspan: Math.max(1, rspan), colspan: Math.max(1, cspan) });
        for (let ri = rs; ri < visRows.length && visRows[ri] <= m.r2; ri++) {
          for (let ci = cs; ci < visCols.length && visCols[ci] <= m.c2; ci++) {
            if (ri === rs && ci === cs) continue;
            covered.add(visRows[ri] * COL_KEY_STRIDE + visCols[ci]);
          }
        }
      }
    }
    const rowsHtml: string[] = [];
    for (let ri = 0; ri < visRows.length; ri++) {
      const r = visRows[ri];
      const row = sheet.rows[r];
      const cellsHtml: string[] = [];
      for (let ci = 0; ci < visCols.length; ci++) {
        const c = visCols[ci];
        const key = r * COL_KEY_STRIDE + c;
        if (covered.has(key)) continue;
        const cell = row ? row[c] : undefined;
        const st = styleFor(cell);
        const m = mergeRectAt(L, r, c);
        const isFollower = !!m && !(r === m.r1 && c === m.c1);
        const text = !isFollower && cell && cell.v ? cell.v : "";
        let attrs = "";
        const span = spans.get(key);
        if (span) {
          if (span.colspan > 1) attrs += ` colspan="${span.colspan}"`;
          if (span.rowspan > 1) attrs += ` rowspan="${span.rowspan}"`;
        }
        const parts: string[] = ["padding:1px 3px"];
        const bg = st ? fillToCss(st.fill) : undefined;
        if (bg) parts.push(`background:${bg.replace(/"/g, "&quot;")}`);
        const f = st?.font;
        if (f) {
          if (f.name) parts.push(`font-family:${escapeHtmlText(cssFontFamily(f.name))}`);
          if (f.sizePt && f.sizePt > 0) parts.push(`font-size:${Math.round(f.sizePt * (4 / 3) * 100) / 100}px`);
          if (f.bold) parts.push("font-weight:700");
          if (f.italic) parts.push("font-style:italic");
          if (f.underline && f.strike) parts.push("text-decoration:underline line-through");
          else if (f.underline) parts.push("text-decoration:underline");
          else if (f.strike) parts.push("text-decoration:line-through");
          if (f.color) parts.push(`color:${f.color}`);
        }
        let alignH = st?.alignH;
        if (!alignH) {
          if (cell && cell.type === "n") alignH = "right";
          else if (cell && (cell.type === "b" || cell.type === "e")) alignH = "center";
        }
        parts.push(`text-align:${alignH === "center" ? "center" : alignH === "right" ? "right" : alignH === "justify" ? "justify" : "left"}`);
        if (st?.alignV) parts.push(`vertical-align:${st.alignV}`);
        if (st?.wrap) parts.push("white-space:pre-wrap");
        if (st?.indent) parts.push(`padding-left:${CELL_PAD_X + st.indent * 9}px`);
        cellsHtml.push(`<td${attrs} style="${parts.join(";")}">${htmlCellText(text)}</td>`);
      }
      rowsHtml.push(`<tr style="height:${L.rowHeights[r]}px">${cellsHtml.join("")}</tr>`);
    }
    const colgroup = visCols.map(c => `<col style="width:${L.colWidths[c]}px">`).join("");
    const fontFamily = escapeHtmlText(cssFontFamily("Calibri"));
    return (
      `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">` +
      `<head><meta charset="utf-8"></head><body>` +
      `<table border="1" cellpadding="0" cellspacing="0" style="border-collapse:collapse;table-layout:fixed;border-color:${GRID_LINE};font-family:${fontFamily};font-size:13px;color:#1f2329">` +
      (colgroup ? `<colgroup>${colgroup}</colgroup>` : "") +
      rowsHtml.join("") +
      `</table></body></html>`
    );
  }

  /** 将选区绘制为图片画布（隐藏行列跳过；过大返回 null，仅写文本/HTML） */
  function paintSelectionCanvas(L: SheetLayout, range: CellRange): HTMLCanvasElement | null {
    if (typeof document === "undefined") return null;
    const visCols: number[] = [];
    for (let c = range.c1; c <= range.c2; c++) {
      if (c >= 0 && c < L.cols && L.colWidths[c] > 0) visCols.push(c);
    }
    const visRows: number[] = [];
    for (let r = range.r1; r <= range.r2; r++) {
      if (r >= 0 && r < L.rows && L.rowHeights[r] > 0) visRows.push(r);
    }
    if (visCols.length === 0 || visRows.length === 0) return null;
    if (visCols.length * visRows.length > MAX_IMAGE_CELLS) return null;
    const firstC = visCols[0];
    const lastC = visCols[visCols.length - 1];
    const firstR = visRows[0];
    const lastR = visRows[visRows.length - 1];
    const originX = L.colX[firstC];
    const originY = L.rowY[firstR];
    const w = L.colX[lastC + 1] - originX;
    const h = L.rowY[lastR + 1] - originY;
    if (!(w > 0) || !(h > 0)) return null;
    let scale = 1;
    if (w > MAX_IMAGE_DIM) scale = Math.min(scale, MAX_IMAGE_DIM / w);
    if (h > MAX_IMAGE_DIM) scale = Math.min(scale, MAX_IMAGE_DIM / h);
    if (w * h * scale * scale > MAX_IMAGE_PIXELS) scale = Math.min(scale, Math.sqrt(MAX_IMAGE_PIXELS / (w * h)));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    let rawCtx: CanvasRenderingContext2D | null = null;
    try {
      rawCtx = canvas.getContext("2d");
    } catch {
      rawCtx = null;
    }
    if (!rawCtx) return null;
    const ctx: CanvasRenderingContext2D = rawCtx;
    ctx.scale(scale, scale);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
    ctx.save();
    ctx.strokeStyle = GRID_LINE;
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, Math.max(0, w - 1), Math.max(0, h - 1));
    ctx.restore();
    // 选区内被合并主格覆盖的从格
    const covered = new Set<number>();
    const merges = L.sheet.merges;
    if (merges && merges.length > 0) {
      for (let i = 0; i < merges.length; i++) {
        const m = merges[i];
        if (m.r2 < firstR || m.r1 > lastR || m.c2 < firstC || m.c1 > lastC) continue;
        const mr1 = Math.max(m.r1, firstR);
        const mr2 = Math.min(m.r2, lastR);
        const mc1 = Math.max(m.c1, firstC);
        const mc2 = Math.min(m.c2, lastC);
        for (let r = mr1; r <= mr2; r++) {
          for (let c = mc1; c <= mc2; c++) {
            if (r === m.r1 && c === m.c1) continue;
            covered.add(r * COL_KEY_STRIDE + c);
          }
        }
      }
    }
    const layer = { r1: firstR, r2: lastR, c1: firstC, c2: lastC };
    const drawOne = (
      r: number,
      c: number,
      x: number,
      y: number,
      cw: number,
      ch: number,
      eb: EffectiveBorders | undefined
    ): void => {
      const row = L.sheet.rows[r];
      const cell = row ? row[c] : undefined;
      const st = styleFor(cell);
      paintCellFillOnCanvas(ctx, st, x, y, cw, ch);
      const borderCss = resolveCellBorderCss(st, undefined, eb);
      drawCanvasBorderSide(ctx, borderCss.top, x, y, cw, ch, "top");
      drawCanvasBorderSide(ctx, borderCss.right, x, y, cw, ch, "right");
      drawCanvasBorderSide(ctx, borderCss.bottom, x, y, cw, ch, "bottom");
      drawCanvasBorderSide(ctx, borderCss.left, x, y, cw, ch, "left");
      if (cell && cell.v) drawCellTextOnCanvas(ctx, cell, st, x, y, cw, ch);
    };
    for (let r = firstR; r <= lastR; r++) {
      if (L.rowHeights[r] <= 0) continue;
      const rowKey = r * COL_KEY_STRIDE;
      for (let c = firstC; c <= lastC; c++) {
        if (L.colWidths[c] <= 0) continue;
        if (covered.has(rowKey + c)) continue;
        const m = mergeRectAt(L, r, c);
        if (m) {
          if (r !== m.r1 || c !== m.c1) continue;
          const mx = L.colX[m.c1] - originX;
          const my = L.rowY[m.r1] - originY;
          const mw = L.colX[m.c2 + 1] - L.colX[m.c1];
          const mh = L.rowY[m.r2 + 1] - L.rowY[m.r1];
          const eb: EffectiveBorders = {};
          if (hasCellFill(L, m.r1, m.c2 + 1)) eb.right = null;
          if (hasCellFill(L, m.r2 + 1, m.c1)) eb.bottom = null;
          drawOne(m.r1, m.c1, mx, my, mw, mh, eb);
        } else {
          const eb = computeEffectiveBorder(L, r, c, firstC, lastC, firstR, lastR, layer);
          drawOne(r, c, L.colX[c] - originX, L.rowY[r] - originY, L.colWidths[c], L.rowHeights[r], eb);
        }
      }
    }
    return canvas;
  }

  /** execCommand("copy") 路径：通过 copy 事件同时写入 text/plain 与 text/html（无法写图片） */
  function copyViaCommand(tsv: string, html: string): void {
    if (typeof document === "undefined") return;
    const parent = document.body || document.documentElement;
    if (!parent) return;
    const onCopy = (e: ClipboardEvent): void => {
      const cd = e.clipboardData;
      if (!cd) return;
      e.preventDefault();
      try {
        cd.setData("text/plain", tsv);
        cd.setData("text/html", html);
      } catch {
        /* ignore */
      }
    };
    document.addEventListener("copy", onCopy, true);
    const ta = document.createElement("textarea");
    ta.value = tsv;
    ta.setAttribute("readonly", "");
    setStyles(ta, {
      position: "fixed",
      left: "-9999px",
      top: "0px",
      opacity: "0",
      width: "1px",
      height: "1px",
      pointerEvents: "none"
    });
    parent.appendChild(ta);
    try {
      ta.focus();
      ta.select();
      if (typeof ta.setSelectionRange === "function") ta.setSelectionRange(0, tsv.length);
      if (typeof document.execCommand === "function") document.execCommand("copy");
    } catch {
      /* ignore */
    }
    document.removeEventListener("copy", onCopy, true);
    if (ta.parentNode) ta.parentNode.removeChild(ta);
  }

  function writeTextOrCommand(tsv: string, html: string): void {
    const nav =
      typeof navigator !== "undefined"
        ? (navigator as unknown as { clipboard?: { writeText?: (text: string) => Promise<void> | undefined } })
        : null;
    if (nav && nav.clipboard && typeof nav.clipboard.writeText === "function") {
      try {
        const p = nav.clipboard.writeText(tsv);
        if (p && typeof p.catch === "function") {
          p.catch(() => {
            copyViaCommand(tsv, html);
          });
        }
        return;
      } catch {
        /* fall through */
      }
    }
    copyViaCommand(tsv, html);
  }

  /** 多格式写入剪贴板：text/plain + text/html + image/png（QQ 等富客户端优先取图片） */
  function writeSelectionClipboard(tsv: string, html: string, png: Promise<Blob> | null): void {
    type ClipboardItemCtor = new (items: Record<string, Blob | Promise<Blob>>) => unknown;
    const host =
      typeof window !== "undefined"
        ? (window as unknown as { ClipboardItem?: ClipboardItemCtor })
        : typeof self !== "undefined"
          ? (self as unknown as { ClipboardItem?: ClipboardItemCtor })
          : undefined;
    const ItemCtor = host && typeof host.ClipboardItem === "function" ? host.ClipboardItem : undefined;
    const nav =
      typeof navigator !== "undefined"
        ? (navigator as unknown as { clipboard?: { write?: (items: unknown[]) => Promise<void> | undefined } })
        : null;
    if (nav && nav.clipboard && typeof nav.clipboard.write === "function" && ItemCtor) {
      const clip = nav.clipboard;
      const writeFn = clip.write as (items: unknown[]) => Promise<void> | undefined;
      try {
        const textBlob = new Blob([tsv], { type: "text/plain" });
        const htmlBlob = new Blob([html], { type: "text/html" });
        const data: Record<string, Blob | Promise<Blob>> = {
          "text/plain": textBlob,
          "text/html": htmlBlob
        };
        if (png) data["image/png"] = png;
        const item = new ItemCtor(data);
        const p = writeFn.call(clip, [item]);
        if (p && typeof p.catch === "function") {
          p.catch(() => {
            // 浏览器拒绝含图片的多格式写入时退回纯文本+HTML，再退回命令复制
            try {
              const textItem = new ItemCtor({ "text/plain": textBlob, "text/html": htmlBlob });
              const p2 = writeFn.call(clip, [textItem]);
              if (p2 && typeof p2.catch === "function") {
                p2.catch(() => {
                  writeTextOrCommand(tsv, html);
                });
              }
            } catch {
              writeTextOrCommand(tsv, html);
            }
          });
        }
        return;
      } catch {
        /* fall through */
      }
    }
    writeTextOrCommand(tsv, html);
  }

  function copySelection(): boolean {
    if (!layout || !selRange) return false;
    const L = layout;
    const range = selRange;
    const tsv = buildSelectionTsv(L, range);
    const html = buildSelectionHtml(L, range);
    let png: Promise<Blob> | null = null;
    const canvas = paintSelectionCanvas(L, range);
    if (canvas && typeof canvas.toBlob === "function") {
      png = new Promise<Blob>((resolve, reject) => {
        try {
          canvas.toBlob(blob => {
            if (blob) resolve(blob);
            else reject(new Error("canvas toBlob returned null"));
          }, "image/png");
        } catch (err) {
          reject(err);
        }
      });
      // 避免图片编码失败时出现未处理的 Promise 拒绝（write 失败后仍会降级文本+HTML）
      png.catch(() => undefined);
    }
    writeSelectionClipboard(tsv, html, png);
    return true;
  }

  function applyTabStyle(tab: HTMLDivElement, active: boolean): void {
    setStyles(tab, {
      padding: "0 16px",
      display: "flex",
      alignItems: "center",
      fontSize: "12px",
      color: active ? "#1a6dff" : "#3c4450",
      background: active ? "#ffffff" : "transparent",
      boxShadow: active ? "inset 0 -2px 0 #1a6dff" : "none",
      cursor: "pointer",
      borderRight: `1px solid ${HEADER_BORDER}`,
      whiteSpace: "nowrap",
      userSelect: "none",
      fontWeight: active ? "600" : "400"
    });
  }

  function selectSheet(idx: number): void {
    if (doc.sheets.length === 0) return;
    activeIdx = Math.max(0, Math.min(doc.sheets.length - 1, idx));
    const sheet = doc.sheets[activeIdx];
    layout = buildLayout(sheet, sheetColOverrides[activeIdx], sheetRowOverrides[activeIdx]);
    resetSelection();
    pooledGrid = !(sheet.merges && sheet.merges.length > 0);
    plainGrid = pooledGrid && detectPlainGrid(sheet);
    layoutSeq++;
    lastPooledRangeKey = "";
    frozenColHeaderKey = "";
    frozenRowHeaderKey = "";
    cellPool.clear();
    frozenTopPool.clear();
    frozenLeftPool.clear();
    frozenCornerPool.clear();
    colHeaderPool.clear();
    rowHeaderPool.clear();
    cellFreeByCol.clear();
    colHeaderFree.length = 0;
    rowHeaderFree.length = 0;
    if (cellsLayer) clearChildren(cellsLayer);
    if (colHeaderInner) clearChildren(colHeaderInner);
    if (rowHeaderInner) clearChildren(rowHeaderInner);
    if (frozenTopInner) clearChildren(frozenTopInner);
    if (frozenLeftInner) clearChildren(frozenLeftInner);
    if (frozenCornerInner) clearChildren(frozenCornerInner);
    if (frozenColHeaderInner) clearChildren(frozenColHeaderInner);
    if (frozenRowHeaderInner) clearChildren(frozenRowHeaderInner);
    commentMap = null;
    if (sheet.comments && sheet.comments.length > 0) {
      commentMap = new Map<number, SheetComment>();
      for (const cm of sheet.comments) commentMap.set(cm.r * COL_KEY_STRIDE + cm.c, cm);
    }
    for (let i = 0; i < tabEls.length; i++) applyTabStyle(tabEls[i], i === activeIdx);
    if (!scrollEl || !contentEl || !colHeaderInner || !rowHeaderInner || !layout) return;
    scrollEl.scrollLeft = 0;
    scrollEl.scrollTop = 0;
    contentEl.style.width = `${HEADER_W + layout.totalW}px`;
    contentEl.style.height = `${HEADER_H + layout.totalH}px`;
    colHeaderInner.style.transform = "translateX(0px)";
    rowHeaderInner.style.transform = "translateY(0px)";
    headerShiftX = 0;
    headerShiftY = 0;
    renderVisible();
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    if (rafId) {
      cancelRaf(rafId);
      rafId = 0;
    }
    if (resizeObserver) {
      try {
        resizeObserver.disconnect();
      } catch {
        /* ignore */
      }
      resizeObserver = null;
    }
    if (scrollEl && onScrollHandler) scrollEl.removeEventListener("scroll", onScrollHandler);
    if (scrollEl && onTouchStartHandler) scrollEl.removeEventListener("touchstart", onTouchStartHandler);
    if (scrollEl && onTouchMoveHandler) scrollEl.removeEventListener("touchmove", onTouchMoveHandler);
    if (scrollEl) {
      if (onGridMouseDown) scrollEl.removeEventListener("mousedown", onGridMouseDown);
      if (onGridContextMenu) scrollEl.removeEventListener("contextmenu", onGridContextMenu);
      if (onGridKeyDown) scrollEl.removeEventListener("keydown", onGridKeyDown);
      if (onGridMouseMove) scrollEl.removeEventListener("mousemove", onGridMouseMove);
      if (onGridMouseLeave) scrollEl.removeEventListener("mouseleave", onGridMouseLeave);
    }
    if (typeof document !== "undefined") {
      if (onDocMouseMove) document.removeEventListener("mousemove", onDocMouseMove);
      if (onDocMouseUp) document.removeEventListener("mouseup", onDocMouseUp);
      if (onDocMouseDown) document.removeEventListener("mousedown", onDocMouseDown);
      if (onDocKeyDown) document.removeEventListener("keydown", onDocKeyDown);
    }
    if (typeof window !== "undefined" && onResizeHandler) window.removeEventListener("resize", onResizeHandler);
    closeMenu();
    closeSizeDialog();
    onGridMouseDown = null;
    onGridContextMenu = null;
    onGridKeyDown = null;
    onGridMouseMove = null;
    onGridMouseLeave = null;
    onDocMouseMove = null;
    onDocMouseUp = null;
    onDocMouseDown = null;
    onDocKeyDown = null;
    selLayer = null;
    selAnchor = null;
    selFocus = null;
    selRange = null;
    selecting = false;
    headerSel = null;
    headerSelecting = null;
    resizeDrag = null;
    resizeGuideEl = null;
    if (outer) {
      outer.remove();
      outer = null;
    }
    gridArea = null;
    scrollEl = null;
    contentEl = null;
    cellsLayer = null;
    overlayEl = null;
    chartSheetEl = null;
    colHeaderInner = null;
    rowHeaderInner = null;
    tabsEl = null;
    tabEls.length = 0;
    frozenTopLayer = frozenTopInner = null;
    frozenLeftLayer = frozenLeftInner = null;
    frozenCornerLayer = frozenCornerInner = null;
    frozenColHeaderLayer = frozenColHeaderInner = null;
    frozenRowHeaderLayer = frozenRowHeaderInner = null;
    layout = null;
    commentMap = null;
    pooledGrid = false;
    plainGrid = false;
    lastPooledRangeKey = "";
    overlayLayoutSeq = -1;
    frozenColHeaderKey = "";
    frozenRowHeaderKey = "";
    headerShiftX = Number.NaN;
    headerShiftY = Number.NaN;
    cellPool.clear();
    frozenTopPool.clear();
    frozenLeftPool.clear();
    frozenCornerPool.clear();
    colHeaderPool.clear();
    rowHeaderPool.clear();
    cellFreeByCol.clear();
    colHeaderFree.length = 0;
    rowHeaderFree.length = 0;
  }

  return {
    render(): void {
      if (destroyed) return;
      const root = host.container;
      if (doc.sheets.length === 0) {
        const empty = document.createElement("div");
        empty.textContent = "工作簿中没有可显示的工作表";
        setStyles(empty, { padding: "16px", color: "#5b6470", fontSize: "13px" });
        root.appendChild(empty);
        outer = empty as unknown as HTMLDivElement;
        return;
      }

      const availH = root.clientHeight;
      const height = availH >= 160 ? availH : 520;
      outer = document.createElement("div");
      setStyles(outer, {
        position: "relative",
        width: "100%",
        height: `${height}px`,
        display: "flex",
        flexDirection: "column",
        border: `1px solid ${HEADER_BORDER}`,
        borderRadius: "4px",
        overflow: "hidden",
        background: "#ffffff",
        boxSizing: "border-box",
        fontFamily: cssFontFamily("Calibri"),
        fontSize: "13px",
        color: "#1f2329"
      });

      gridArea = document.createElement("div");
      setStyles(gridArea, { position: "relative", flex: "1 1 auto", minHeight: "0px", overflow: "hidden", background: "#ffffff" });
      outer.appendChild(gridArea);

      scrollEl = document.createElement("div");
      scrollEl.setAttribute("data-openloom-fileviewer-grid", "1");
      scrollEl.tabIndex = 0;
      setStyles(scrollEl, {
        position: "absolute",
        left: "0px",
        top: "0px",
        right: "0px",
        bottom: "0px",
        overflow: "auto",
        boxSizing: "border-box",
        outline: "none",
        "-webkit-overflow-scrolling": "touch",
        "overscroll-behavior-x": "none",
        touchAction: "pan-x pan-y"
      });
      gridArea.appendChild(scrollEl);

      contentEl = document.createElement("div");
      setStyles(contentEl, { position: "relative", width: "0px", height: "0px" });
      scrollEl.appendChild(contentEl);

      cellsLayer = document.createElement("div");
      setStyles(cellsLayer, { position: "absolute", left: `${HEADER_W}px`, top: `${HEADER_H}px` });
      contentEl.appendChild(cellsLayer);

      overlayEl = document.createElement("div");
      setStyles(overlayEl, {
        position: "absolute",
        left: `${HEADER_W}px`,
        top: `${HEADER_H}px`,
        pointerEvents: "none",
        zIndex: "2"
      });
      contentEl.appendChild(overlayEl);

      // 冻结层（默认隐藏，按工作表的 freeze 打开）
      const makeFrozenLayer = (
        layerStyle: ElementStyleMap
      ): { layer: HTMLDivElement; inner: HTMLDivElement } => {
        const layer = document.createElement("div");
        setStyles(layer, { position: "absolute", overflow: "hidden", pointerEvents: "none", display: "none", ...layerStyle });
        layer.setAttribute("data-openloom-fileviewer-freeze", "1");
        const inner = document.createElement("div");
        setStyles(inner, { position: "relative", width: "100%", height: "100%" });
        layer.appendChild(inner);
        gridArea!.appendChild(layer);
        return { layer, inner };
      };
      {
        const t = makeFrozenLayer({
          left: `${HEADER_W}px`,
          top: `${HEADER_H}px`,
          right: "0px",
          height: "0px",
          zIndex: "2",
          background: "#ffffff"
        });
        frozenTopLayer = t.layer;
        frozenTopInner = t.inner;
      }
      {
        const l = makeFrozenLayer({
          left: `${HEADER_W}px`,
          top: `${HEADER_H}px`,
          bottom: "0px",
          width: "0px",
          zIndex: "2",
          background: "#ffffff"
        });
        frozenLeftLayer = l.layer;
        frozenLeftInner = l.inner;
      }
      {
        const c = makeFrozenLayer({
          left: `${HEADER_W}px`,
          top: `${HEADER_H}px`,
          width: "0px",
          height: "0px",
          zIndex: "3",
          background: "#ffffff",
          borderRight: `1px solid ${HEADER_BORDER}`,
          borderBottom: `1px solid ${HEADER_BORDER}`,
          boxSizing: "border-box"
        });
        frozenCornerLayer = c.layer;
        frozenCornerInner = c.inner;
      }

      colHeaderInner = document.createElement("div");
      setStyles(colHeaderInner, { position: "relative", height: "100%", willChange: "transform" });
      const colHeaderLayer = document.createElement("div");
      setStyles(colHeaderLayer, {
        position: "absolute",
        left: `${HEADER_W}px`,
        top: "0px",
        right: "0px",
        height: `${HEADER_H}px`,
        overflow: "hidden",
        background: HEADER_BG,
        borderBottom: `1px solid ${HEADER_BORDER}`,
        zIndex: "4",
        pointerEvents: "none"
      });
      colHeaderLayer.appendChild(colHeaderInner);
      gridArea.appendChild(colHeaderLayer);

      rowHeaderInner = document.createElement("div");
      setStyles(rowHeaderInner, { position: "relative", width: "100%", height: "100%", willChange: "transform" });
      const rowHeaderLayer = document.createElement("div");
      setStyles(rowHeaderLayer, {
        position: "absolute",
        left: "0px",
        top: `${HEADER_H}px`,
        bottom: "0px",
        width: `${HEADER_W}px`,
        overflow: "hidden",
        background: HEADER_BG,
        borderRight: `1px solid ${HEADER_BORDER}`,
        zIndex: "4",
        pointerEvents: "none"
      });
      rowHeaderLayer.appendChild(rowHeaderInner);
      gridArea.appendChild(rowHeaderLayer);

      // 冻结表头（覆盖主表头对应部分）
      {
        const l = document.createElement("div");
        setStyles(l, {
          position: "absolute",
          left: `${HEADER_W}px`,
          top: "0px",
          width: "0px",
          height: `${HEADER_H}px`,
          overflow: "hidden",
          background: HEADER_BG,
          borderBottom: `1px solid ${HEADER_BORDER}`,
          zIndex: "5",
          pointerEvents: "none",
          display: "none"
        });
        const inner = document.createElement("div");
        setStyles(inner, { position: "relative", width: "100%", height: "100%" });
        l.appendChild(inner);
        gridArea.appendChild(l);
        frozenColHeaderLayer = l;
        frozenColHeaderInner = inner;
      }
      {
        const l = document.createElement("div");
        setStyles(l, {
          position: "absolute",
          left: "0px",
          top: `${HEADER_H}px`,
          width: `${HEADER_W}px`,
          height: "0px",
          overflow: "hidden",
          background: HEADER_BG,
          borderRight: `1px solid ${HEADER_BORDER}`,
          zIndex: "5",
          pointerEvents: "none",
          display: "none"
        });
        const inner = document.createElement("div");
        setStyles(inner, { position: "relative", width: "100%", height: "100%" });
        l.appendChild(inner);
        gridArea.appendChild(l);
        frozenRowHeaderLayer = l;
        frozenRowHeaderInner = inner;
      }

      const corner = document.createElement("div");
      setStyles(corner, {
        position: "absolute",
        left: "0px",
        top: "0px",
        width: `${HEADER_W}px`,
        height: `${HEADER_H}px`,
        background: "#eceef1",
        borderRight: `1px solid ${HEADER_BORDER}`,
        borderBottom: `1px solid ${HEADER_BORDER}`,
        zIndex: "6",
        boxSizing: "border-box"
      });
      gridArea.appendChild(corner);

      // 选区高亮层（位于表头之上、图表页之下；由 updateSelectionOverlay 动态绘制）
      // 左上各多伸出 2px，让上/左粗框统一向外扩出的部分在 A1 等贴边位置也完整显示
      selLayer = document.createElement("div");
      selLayer.setAttribute("data-openloom-fileviewer-selection-layer", "1");
      setStyles(selLayer, {
        position: "absolute",
        left: `${HEADER_W - 2}px`,
        top: `${HEADER_H - 2}px`,
        right: "0px",
        bottom: "0px",
        overflow: "hidden",
        pointerEvents: "none",
        zIndex: "7",
        display: "none"
      });
      gridArea.appendChild(selLayer);

      // 图表工作表整页容器（默认隐藏，仅在选中 chartSheet 时覆盖网格）
      chartSheetEl = document.createElement("div");
      setStyles(chartSheetEl, {
        position: "absolute",
        left: "0px",
        top: "0px",
        right: "0px",
        bottom: "0px",
        background: "#ffffff",
        zIndex: "8",
        display: "none",
        boxSizing: "border-box"
      });
      gridArea.appendChild(chartSheetEl);

      // 工作表标签栏
      tabsEl = document.createElement("div");
      setStyles(tabsEl, {
        display: "flex",
        flexShrink: "0",
        height: `${TABS_H}px`,
        alignItems: "stretch",
        borderTop: `1px solid ${HEADER_BORDER}`,
        background: "#f3f4f6",
        overflowX: "auto",
        overflowY: "hidden"
      });
      for (let i = 0; i < doc.sheets.length; i++) {
        const tab = document.createElement("div");
        tab.textContent = doc.sheets[i].name;
        tab.title = doc.sheets[i].name;
        applyTabStyle(tab, i === 0);
        tab.addEventListener("click", () => {
          if (!destroyed) selectSheet(i);
        });
        tabEls.push(tab);
        tabsEl.appendChild(tab);
      }
      outer.appendChild(tabsEl);
      root.appendChild(outer);

      onScrollHandler = (): void => {
        closeMenu();
        if (getGridSelectedText()) clearNativeSelection();
        updateSelectionOverlay();
        scheduleRender();
      };
      scrollEl.addEventListener("scroll", onScrollHandler, { passive: true });
      // 防止 Android Chrome 等浏览器在表格横向滚到边缘继续滑动时触发「右滑返回上一页」：
      // 横向主导且已到对应边缘（或无横向滚动空间）时拦截浏览器默认手势，不影响纵横向正常滚动。
      onTouchStartHandler = (e: TouchEvent): void => {
        if (destroyed || !e.touches || e.touches.length !== 1) return;
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
      };
      onTouchMoveHandler = (e: TouchEvent): void => {
        if (destroyed || !scrollEl || !e.touches || e.touches.length !== 1) return;
        const t = e.touches[0];
        const dx = t.clientX - touchStartX;
        const dy = t.clientY - touchStartY;
        if (Math.abs(dx) <= 8 || Math.abs(dx) <= Math.abs(dy) * 1.2) return;
        const maxLeft = scrollEl.scrollWidth - scrollEl.clientWidth;
        const atLeftEdge = scrollEl.scrollLeft <= 0;
        const atRightEdge = scrollEl.scrollLeft >= maxLeft - 1;
        const overscrolling = (dx > 0 && atLeftEdge) || (dx < 0 && atRightEdge);
        if ((maxLeft <= 1 || overscrolling) && e.cancelable) e.preventDefault();
      };
      scrollEl.addEventListener("touchstart", onTouchStartHandler, { passive: true });
      scrollEl.addEventListener("touchmove", onTouchMoveHandler, { passive: false });

      // 单元格选择：单击选中；格内拖动选文本、拖出格多选单元格；表头可拖拽调列宽/行高并整行整列选择
      onGridMouseDown = (e: MouseEvent): void => {
        if (destroyed || !layout || !scrollEl) return;
        if (e.button !== 0) return;
        if (layout.sheet.chartSheet) return;
        const resizeHit = hitHeaderResize(e.clientX, e.clientY);
        if (resizeHit) {
          const L = layout;
          const curSize = resizeHit.kind === "col" ? L.colWidths[resizeHit.index] : L.rowHeights[resizeHit.index];
          const overrides = resizeHit.kind === "col" ? sheetColOverrides[activeIdx] : sheetRowOverrides[activeIdx];
          resizeDrag = {
            kind: resizeHit.kind,
            index: resizeHit.index,
            startPos: resizeHit.kind === "col" ? e.clientX : e.clientY,
            startSize: curSize,
            prevOverride: overrides.get(resizeHit.index)
          };
          closeMenu();
          closeSizeDialog();
          clearNativeSelection();
          e.preventDefault();
          try {
            scrollEl.focus({ preventScroll: true });
          } catch {
            scrollEl.focus();
          }
          scrollEl.style.cursor = resizeHit.kind === "col" ? "col-resize" : "row-resize";
          updateResizeGuide();
          return;
        }
        const headerHit = headerCoord(e.clientX, e.clientY);
        if (headerHit) {
          closeMenu();
          closeSizeDialog();
          clearNativeSelection();
          e.preventDefault();
          try {
            scrollEl.focus({ preventScroll: true });
          } catch {
            scrollEl.focus();
          }
          const kind = headerHit.kind;
          const index = headerIndexFromCoord(headerHit);
          scrollEl.style.cursor = HEADER_ARROW_CURSOR[kind];
          clearCellSelection();
          let anchor = index;
          if (e.shiftKey && headerSel && headerSel.kind === kind) anchor = headerSel.anchor;
          headerSel = { kind, anchor, a: Math.min(anchor, index), b: Math.max(anchor, index) };
          headerSelecting = e.shiftKey ? null : { kind, anchor: index };
          applyHeaderSelectionVisuals();
          updateSelectionOverlay();
          return;
        }
        const hit = hitTestCell(e.clientX, e.clientY);
        if (!hit) return;
        closeMenu();
        clearNativeSelection();
        if (headerSel) clearHeaderSelection();
        e.preventDefault();
        try {
          scrollEl.focus({ preventScroll: true });
        } catch {
          scrollEl.focus();
        }
        resetDragText();
        dragMode = "none";
        dragAnchorRect = null;
        if (e.shiftKey && selAnchor) {
          selFocus = hit;
          recomputeSelection();
          updateSelectionOverlay();
          return;
        }
        const mr = expandCellRect(layout, hit.r, hit.c);
        selAnchor = { r: mr.r1, c: mr.c1 };
        selFocus = hit;
        recomputeSelection();
        updateSelectionOverlay();
        selecting = true;
        dragMode = "pending";
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        dragAnchorRect = mr;
      };
      onGridContextMenu = (e: MouseEvent): void => {
        if (destroyed || !layout || !scrollEl) return;
        if (layout.sheet.chartSheet) return;
        const headerHit = headerCoord(e.clientX, e.clientY);
        if (headerHit) {
          e.preventDefault();
          const kind = headerHit.kind;
          const index = headerIndexFromCoord(headerHit);
          closeMenu();
          closeSizeDialog();
          clearNativeSelection();
          try {
            scrollEl.focus({ preventScroll: true });
          } catch {
            scrollEl.focus();
          }
          if (!headerSel || headerSel.kind !== kind || index < headerSel.a || index > headerSel.b) {
            clearCellSelection();
            headerSel = { kind, anchor: index, a: index, b: index };
            headerSelecting = null;
            applyHeaderSelectionVisuals();
            updateSelectionOverlay();
          }
          openContextMenu(e.clientX, e.clientY, undefined, kind);
          return;
        }
        const hit = hitTestCell(e.clientX, e.clientY);
        if (!hit) return;
        e.preventDefault();
        const selectedText = getGridSelectedText();
        try {
          scrollEl.focus({ preventScroll: true });
        } catch {
          scrollEl.focus();
        }
        if (selectedText) {
          openContextMenu(e.clientX, e.clientY, selectedText);
          return;
        }
        if (headerSel) {
          if (headerSel.kind === "col" && hit.c >= headerSel.a && hit.c <= headerSel.b) {
            openContextMenu(e.clientX, e.clientY, undefined, "col");
            return;
          }
          if (headerSel.kind === "row" && hit.r >= headerSel.a && hit.r <= headerSel.b) {
            openContextMenu(e.clientX, e.clientY, undefined, "row");
            return;
          }
          clearHeaderSelection();
        }
        const inSel =
          selRange &&
          hit.r >= selRange.r1 &&
          hit.r <= selRange.r2 &&
          hit.c >= selRange.c1 &&
          hit.c <= selRange.c2;
        if (!inSel) {
          const mr = expandCellRect(layout, hit.r, hit.c);
          selAnchor = { r: mr.r1, c: mr.c1 };
          selFocus = hit;
          recomputeSelection();
          updateSelectionOverlay();
        }
        openContextMenu(e.clientX, e.clientY);
      };
      onGridKeyDown = (e: KeyboardEvent): void => {
        if (destroyed) return;
        if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === "c" || e.key === "C")) {
          // 存在文本选区时交给浏览器原生复制
          if (getGridSelectedText()) return;
          if (copySelection()) e.preventDefault();
          return;
        }
        if (e.key === "Escape" || e.key === "Esc") {
          if (resizeDrag) {
            cancelResizeDrag();
            return;
          }
          if (sizeDialogEl) {
            closeSizeDialog();
            return;
          }
          if (getGridSelectedText()) clearNativeSelection();
          else if (headerSel) {
            clearHeaderSelection();
            updateSelectionOverlay();
          }
        }
      };
      onDocMouseMove = (e: MouseEvent): void => {
        if (destroyed || !layout || !scrollEl) return;
        if (resizeDrag) {
          updateResizeDrag(e);
          return;
        }
        if (headerSelecting) {
          const idx = headerAxisIndexAtClient(headerSelecting.kind, e.clientX, e.clientY);
          if (idx !== null) {
            const anchor = headerSelecting.anchor;
            const a = Math.min(anchor, idx);
            const b = Math.max(anchor, idx);
            if (!headerSel || headerSel.kind !== headerSelecting.kind || headerSel.a !== a || headerSel.b !== b) {
              headerSel = { kind: headerSelecting.kind, anchor, a, b };
              applyHeaderSelectionVisuals();
              updateSelectionOverlay();
            }
          }
          return;
        }
        if (!selecting) return;
        const hit = hitTestCell(e.clientX, e.clientY);
        if (dragMode === "pending" || dragMode === "text") {
          let inside = false;
          if (hit && dragAnchorRect) {
            const m = expandCellRect(layout, hit.r, hit.c);
            inside =
              m.r1 === dragAnchorRect.r1 &&
              m.r2 === dragAnchorRect.r2 &&
              m.c1 === dragAnchorRect.c1 &&
              m.c2 === dragAnchorRect.c2;
          }
          if (inside) {
            if (dragMode === "pending") {
              const moved = Math.abs(e.clientX - dragStartX) > 4 || Math.abs(e.clientY - dragStartY) > 4;
              if (!moved) return;
              dragMode = "text";
              prepareDragText();
            }
            if (dragMode === "text") updateDragTextSelection(e.clientX, e.clientY);
            return;
          }
          // 拖出单元格（或网格外）：切换为多选单元格并清除文本选区
          dragMode = "cell";
          clearNativeSelection();
          resetDragText();
        }
        if (!hit) return;
        if (selFocus && hit.r === selFocus.r && hit.c === selFocus.c) return;
        selFocus = hit;
        recomputeSelection();
        updateSelectionOverlay();
      };
      onDocMouseUp = (): void => {
        if (resizeDrag) {
          endResizeDrag();
          return;
        }
        headerSelecting = null;
        selecting = false;
        dragMode = "none";
        dragAnchorRect = null;
        resetDragText();
      };
      onGridMouseMove = (e: MouseEvent): void => {
        if (destroyed || resizeDrag || !layout || !scrollEl || layout.sheet.chartSheet) return;
        let cursor = "";
        const hz = hitHeaderResize(e.clientX, e.clientY);
        if (hz) cursor = hz.kind === "col" ? "col-resize" : "row-resize";
        else {
          const hc = headerCoord(e.clientX, e.clientY);
          if (hc) cursor = HEADER_ARROW_CURSOR[hc.kind];
        }
        if (scrollEl.style.cursor !== cursor) scrollEl.style.cursor = cursor;
      };
      onGridMouseLeave = (): void => {
        if (scrollEl && !resizeDrag) scrollEl.style.cursor = "";
      };
      onDocMouseDown = (e: MouseEvent): void => {
        if (!menuEl) return;
        const t = e.target as Node | null;
        if (t && menuEl.contains(t)) return;
        closeMenu();
      };
      onDocKeyDown = (e: KeyboardEvent): void => {
        if (menuEl && (e.key === "Escape" || e.key === "Esc")) closeMenu();
      };
      scrollEl.addEventListener("mousedown", onGridMouseDown);
      scrollEl.addEventListener("contextmenu", onGridContextMenu);
      scrollEl.addEventListener("keydown", onGridKeyDown);
      scrollEl.addEventListener("mousemove", onGridMouseMove);
      scrollEl.addEventListener("mouseleave", onGridMouseLeave);
      document.addEventListener("mousemove", onDocMouseMove);
      document.addEventListener("mouseup", onDocMouseUp);
      document.addEventListener("mousedown", onDocMouseDown);
      document.addEventListener("keydown", onDocKeyDown);

      if (typeof ResizeObserver !== "undefined") {
        resizeObserver = new ResizeObserver(() => scheduleRender());
        try {
          resizeObserver.observe(gridArea);
        } catch {
          /* ignore */
        }
      } else if (typeof window !== "undefined") {
        onResizeHandler = (): void => scheduleRender();
        window.addEventListener("resize", onResizeHandler);
      }

      selectSheet(0);
    },

    resize(width: number, height: number): void {
      if (!outer) return;
      const h = Math.max(160, height || 0);
      outer.style.height = `${h}px`;
      void width;
      renderVisible();
    },

    destroy
  };
}
