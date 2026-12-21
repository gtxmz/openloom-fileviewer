import type {
  SheetCell,
  SheetCfRule,
  SheetConditionalFormatting,
  SheetData,
  SheetDxfStyle,
  SheetMerge,
  WorkbookDoc
} from "./model";
import { getWorkbookFormulas } from "./formula";

/** SVG 命名空间（图标内联 SVG 渲染用） */
export const SVG_NS = "http://www.w3.org/2000/svg";

/** 图标 SVG 画布尺寸（px，viewBox 0 0 14 14） */
export const ICON_SVG_SIZE = 14;

/** 单个 SVG 图元描述（渲染器据此用 createElementNS 构造内联 svg，iconSvg 据此拼字符串） */
export interface IconShape {
  tag: "path" | "circle" | "rect" | "polygon" | "polyline";
  attrs: Record<string, string | number | undefined>;
}

/** 图标集在某单元格上的生效结果（渲染器消费） */
export interface CfIcon {
  /** 图标集规范名（未知集合回退为 3TrafficLights1） */
  set: string;
  /** 等级索引（0 起，越小等级越低） */
  index: number;
  /** 兼容/无障碍文本符号（子集符号，不含图形语义） */
  glyph: string;
  /** 该等级主色 */
  color: string;
  /** 内联 SVG 字符串（14×14，含 xmlns 与 data-icon-set/data-icon-index） */
  svg: string;
}

/** 条件格式在某单元格上的生效结果（渲染器消费） */
export interface CfResult {
  dxf?: SheetDxfStyle;
  /** 覆盖背景色（colorScale 插值结果） */
  colorScale?: string;
  /** 数据条 */
  dataBar?: { color: string; ratio: number };
  /** 图标集（矢量 SVG 图标） */
  icon?: CfIcon;
}

interface RangeStats {
  nums: number[];
  strs: Map<string, number>;
  area: number;
}

const statsCache = new WeakMap<SheetCfRule, RangeStats>();

function gather(sheet: SheetData, ranges: SheetMerge[]): RangeStats {
  const nums: number[] = [];
  const strs = new Map<string, number>();
  let area = 0;
  for (const m of ranges) {
    const rowsSpan = m.r2 - m.r1 + 1;
    const colsSpan = m.c2 - m.c1 + 1;
    area += rowsSpan * colsSpan;
  }
  const keys = Object.keys(sheet.rows);
  for (const rk of keys) {
    const r = Number(rk);
    let inRange = false;
    for (const m of ranges) {
      if (r >= m.r1 && r <= m.r2) {
        inRange = true;
        break;
      }
    }
    if (!inRange) continue;
    const row = sheet.rows[r];
    for (const ck of Object.keys(row)) {
      const c = Number(ck);
      let ok = false;
      for (const m of ranges) {
        if (r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2) {
          ok = true;
          break;
        }
      }
      if (!ok) continue;
      const cell = row[c];
      if (!cell || cell.v === "") continue;
      if (cell.type === "n" && typeof cell.raw === "number" && Number.isFinite(cell.raw)) nums.push(cell.raw);
      const text = cell.v;
      strs.set(text, (strs.get(text) ?? 0) + 1);
    }
  }
  return { nums, strs, area };
}

function ruleStats(sheet: SheetData, cf: SheetConditionalFormatting, rule: SheetCfRule): RangeStats {
  let st = statsCache.get(rule);
  if (!st) {
    st = gather(sheet, cf.ranges);
    statsCache.set(rule, st);
  }
  return st;
}

function parseNumToken(s: string | undefined): number | undefined {
  if (s === undefined) return undefined;
  const t = s.trim();
  if (t === "") return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = ((sorted.length - 1) * p) / 100;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function resolveCfvo(
  sheet: SheetData,
  cf: SheetConditionalFormatting,
  rule: SheetCfRule,
  which: 0 | 1 | 2,
  doc?: WorkbookDoc,
  base?: { r: number; c: number }
): number {
  const st = ruleStats(sheet, cf, rule);
  const sorted = [...st.nums].sort((a, b) => a - b);
  const min = sorted.length ? sorted[0] : 0;
  const max = sorted.length ? sorted[sorted.length - 1] : 0;
  const vo = rule.cfvo?.[which];
  if (!vo) return which === 0 ? min : max;
  const type = vo.type;
  const val = vo.val !== undefined ? Number(vo.val) : undefined;
  if (type === "min") return min;
  if (type === "max") return max;
  if (type === "num" && val !== undefined && Number.isFinite(val)) return val;
  if (type === "percent" && val !== undefined && Number.isFinite(val)) return min + ((max - min) * val) / 100;
  if (type === "percentile" && val !== undefined && Number.isFinite(val)) return percentile(sorted, val);
  if (type === "formula") {
    if (val !== undefined && Number.isFinite(val)) return val;
    if (doc && base && vo.val) {
      const n = getWorkbookFormulas(doc).evaluateNumberAt(sheet.name, vo.val, base.r, base.c, base.r, base.c);
      if (n !== undefined) return n;
    }
    return which === 0 ? min : max;
  }
  return which === 0 ? min : max;
}

function hexRgb(c: string): [number, number, number] {
  let s = c.trim().replace(/^#/, "");
  if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  if (s.length !== 6) return [0, 0, 0];
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
}

function lerpColor(a: string, b: string, t: number): string {
  const ca = hexRgb(a);
  const cb = hexRgb(b);
  const k = Math.max(0, Math.min(1, t));
  const r = Math.round(ca[0] + (cb[0] - ca[0]) * k);
  const g = Math.round(ca[1] + (cb[1] - ca[1]) * k);
  const bl = Math.round(ca[2] + (cb[2] - ca[2]) * k);
  const h = (n: number) => n.toString(16).padStart(2, "0").toUpperCase();
  return "#" + h(r) + h(g) + h(bl);
}

// ─── 图标集：按 Excel 图标集语义生成矢量 SVG（箭头/交通灯/旗/符号/标志/星/三角/评级/四分之一圆/方块） ───

const ICON_RED = "#d13438";
const ICON_YELLOW = "#f2c811";
const ICON_GREEN = "#107c10";
const ICON_ORANGE = "#ed7d31";
const ICON_LIGHT_GREEN = "#70ad47";
const ICON_INK = "#1f2329";
const ICON_GRAY_RING = "#a6a6a6";
const ICON_PALE_GRAY = "#d9d9d9";

/** 箭头基准形状（指向上），其余方向绕中心旋转 */
const ARROW_UP_POINTS = "7,1.5 12,6.2 9,6.2 9,12.5 5,12.5 5,6.2 2,6.2";
/** 向右=90°、向上=0°、向下=180°；斜向取 45° 的整数倍 */
const ARROW_DEGREES_3 = [180, 90, 0];
const ARROW_DEGREES_4 = [180, 90, 45, 0];
const ARROW_DEGREES_5 = [180, 135, 90, 45, 0];

function arrowShapes(color: string, deg: number): IconShape[] {
  const attrs: Record<string, string | number | undefined> = { points: ARROW_UP_POINTS, fill: color };
  if (deg !== 0) attrs.transform = `rotate(${deg} 7 7)`;
  return [{ tag: "polygon", attrs }];
}

/** 圆灯：outlined=true 为带深色描边的交通灯（TrafficLights2 / 4TrafficLights） */
function lightShapes(color: string, outlined: boolean): IconShape[] {
  const attrs: Record<string, string | number | undefined> = {
    cx: 7,
    cy: 7,
    r: outlined ? 4.7 : 5.1,
    fill: color
  };
  if (outlined) {
    attrs.stroke = ICON_INK;
    attrs["stroke-width"] = 1.1;
  }
  return [{ tag: "circle", attrs }];
}

/** 三角旗：旗杆 + 旗面 */
function flagShapes(color: string): IconShape[] {
  return [
    { tag: "rect", attrs: { x: 2.5, y: 1.5, width: 1.2, height: 11, fill: "#7f7f7f" } },
    { tag: "polygon", attrs: { points: "3.7,2.1 11.9,4.7 3.7,7.3", fill: color } }
  ];
}

/**
 * 对错/感叹号符号：index 0=叉、1=感叹号、2=对号。
 * withDisc=true 为 3Symbols（彩色圆底 + 反白/深色符号），false 为 3Symbols2（纯符号）。
 */
function symbolShapes(color: string, index: number, withDisc: boolean): IconShape[] {
  const shapes: IconShape[] = [];
  if (withDisc) {
    shapes.push({ tag: "circle", attrs: { cx: 7, cy: 7, r: 5.6, fill: color } });
  }
  const stroke = withDisc ? "#ffffff" : color;
  const mark = withDisc ? ICON_INK : color;
  if (index === 0) {
    const d = withDisc ? "M4.5 4.5 L9.5 9.5 M9.5 4.5 L4.5 9.5" : "M3 3 L11 11 M11 3 L3 11";
    shapes.push({
      tag: "path",
      attrs: {
        d,
        fill: "none",
        stroke,
        "stroke-width": withDisc ? 1.7 : 2.1,
        "stroke-linecap": "round"
      }
    });
  } else if (index === 1) {
    shapes.push({
      tag: "rect",
      attrs: withDisc
        ? { x: 6.1, y: 3.3, width: 1.8, height: 4.6, rx: 0.9, fill: mark }
        : { x: 5.9, y: 2.2, width: 2.2, height: 6, rx: 1.1, fill: mark }
    });
    shapes.push({
      tag: "circle",
      attrs: withDisc ? { cx: 7, cy: 10.2, r: 1.05, fill: mark } : { cx: 7, cy: 11.2, r: 1.25, fill: mark }
    });
  } else {
    const d = withDisc ? "M4 7.2 L6.2 9.5 L10 4.8" : "M2.4 7.6 L5.7 10.9 L11.6 3.4";
    shapes.push({
      tag: "path",
      attrs: {
        d,
        fill: "none",
        stroke,
        "stroke-width": withDisc ? 1.7 : 2.1,
        "stroke-linecap": "round",
        "stroke-linejoin": "round"
      }
    });
  }
  return shapes;
}

/** 3Signs 交通标志：0=红菱形（停）、1=黄三角（注意）、2=绿圆（通行） */
function signShapes(color: string, index: number): IconShape[] {
  if (index === 0) {
    return [
      { tag: "polygon", attrs: { points: "7,1 13,7 7,13 1,7", fill: color } },
      { tag: "rect", attrs: { x: 3.6, y: 6.1, width: 6.8, height: 1.8, fill: "#ffffff" } }
    ];
  }
  if (index === 1) {
    return [
      {
        tag: "polygon",
        attrs: { points: "7,1.4 13,12.6 1,12.6", fill: color, stroke: ICON_INK, "stroke-width": 0.9, "stroke-linejoin": "round" }
      },
      { tag: "rect", attrs: { x: 6.2, y: 5.3, width: 1.6, height: 3.6, rx: 0.8, fill: ICON_INK } },
      { tag: "circle", attrs: { cx: 7, cy: 10.4, r: 0.95, fill: ICON_INK } }
    ];
  }
  return [
    { tag: "circle", attrs: { cx: 7, cy: 7, r: 5.7, fill: color } },
    { tag: "rect", attrs: { x: 3.7, y: 6.1, width: 6.6, height: 1.8, fill: "#ffffff" } }
  ];
}

/** 五角星顶点串（cx/cy 中心，outer/inner 外接与内接半径） */
function starPoints(cx: number, cy: number, outer: number, inner: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const ang = ((-90 + i * 36) * Math.PI) / 180;
    const x = Math.round((cx + Math.cos(ang) * r) * 100) / 100;
    const y = Math.round((cy + Math.sin(ang) * r) * 100) / 100;
    pts.push(`${x},${y}`);
  }
  return pts.join(" ");
}

/** 3Stars：三颗星，按等级点亮前 index+1 颗，未点亮为浅灰 */
function starShapes(color: string, index: number): IconShape[] {
  const shapes: IconShape[] = [];
  const centers = [3, 7, 11];
  for (let i = 0; i < 3; i++) {
    shapes.push({
      tag: "polygon",
      attrs: { points: starPoints(centers[i], 7, 2.6, 1.1), fill: i <= index ? color : ICON_PALE_GRAY }
    });
  }
  return shapes;
}

/** 3Triangles：同向三角，颜色按等级（红/黄/绿） */
function triangleShapes(color: string): IconShape[] {
  return [{ tag: "polygon", attrs: { points: "7,1.6 13,12.4 1,12.4", fill: color } }];
}

/** 4Rating / 5Rating：count 根信号柱，按等级点亮前 index+1 根 */
function ratingShapes(color: string, index: number, count: number): IconShape[] {
  const barW = count >= 5 ? 1.7 : 1.9;
  const gap = count >= 5 ? 0.6 : 0.75;
  const totalW = count * barW + (count - 1) * gap;
  const x0 = (ICON_SVG_SIZE - totalW) / 2;
  const minH = 3.6;
  const maxH = 11;
  const shapes: IconShape[] = [];
  for (let i = 0; i < count; i++) {
    const h = count > 1 ? minH + ((maxH - minH) * i) / (count - 1) : maxH;
    shapes.push({
      tag: "rect",
      attrs: {
        x: Math.round((x0 + i * (barW + gap)) * 100) / 100,
        y: Math.round((12.6 - h) * 100) / 100,
        width: barW,
        height: Math.round(h * 100) / 100,
        rx: 0.5,
        fill: i <= index ? color : ICON_PALE_GRAY
      }
    });
  }
  return shapes;
}

/** 5Quarters：圆形按四分之一为单位顺时针填充（0=空圆、1=1/4、2=1/2、3=3/4、4=满圆） */
function quarterShapes(color: string, index: number): IconShape[] {
  const r = 5.1;
  const shapes: IconShape[] = [
    { tag: "circle", attrs: { cx: 7, cy: 7, r, fill: "#ffffff", stroke: ICON_GRAY_RING, "stroke-width": 1.1 } }
  ];
  const slices = [
    "",
    `M7,7 L7,${7 - r} A${r},${r} 0 0 1 ${7 + r},7 Z`,
    `M7,7 L7,${7 - r} A${r},${r} 0 0 1 7,${7 + r} Z`,
    `M7,7 L7,${7 - r} A${r},${r} 0 1 1 ${7 - r},7 Z`
  ];
  const i = Math.max(0, Math.min(4, index));
  if (i >= 4) {
    shapes.push({ tag: "circle", attrs: { cx: 7, cy: 7, r, fill: color } });
  } else if (i > 0) {
    shapes.push({ tag: "path", attrs: { d: slices[i], fill: color } });
  }
  if (i >= 4) {
    // 满圆时补一圈描边，保持与低等级一致的圆环轮廓
    shapes.push({ tag: "circle", attrs: { cx: 7, cy: 7, r, fill: "none", stroke: ICON_GRAY_RING, "stroke-width": 1.1 } });
  }
  return shapes;
}

/** 5Boxes：5 个并排方块，按等级点亮前 index+1 个 */
function boxShapes(color: string, index: number, count: number): IconShape[] {
  const size = 2.1;
  const gap = 0.32;
  const totalW = count * size + (count - 1) * gap;
  const x0 = (ICON_SVG_SIZE - totalW) / 2;
  const y0 = (ICON_SVG_SIZE - size) / 2;
  const shapes: IconShape[] = [];
  for (let i = 0; i < count; i++) {
    shapes.push({
      tag: "rect",
      attrs: {
        x: Math.round((x0 + i * (size + gap)) * 100) / 100,
        y: Math.round(y0 * 100) / 100,
        width: size,
        height: size,
        rx: 0.4,
        fill: i <= index ? color : ICON_PALE_GRAY
      }
    });
  }
  return shapes;
}

type IconShapeBuilder = (color: string, index: number, count: number) => IconShape[];

interface IconSetDef {
  glyphs: string[];
  colors: string[];
  build: IconShapeBuilder;
}

const iconSet = (glyphs: string[], colors: string[], build: IconShapeBuilder): IconSetDef => ({
  glyphs,
  colors,
  build
});

/** 图标集定义表：覆盖 OOXML ST_IconSetType 全部 17 种及 x14 扩展（3Stars/3Triangles/5Boxes） */
const ICON_SETS: Record<string, IconSetDef> = {
  "3Arrows": iconSet(["▼", "→", "▲"], [ICON_RED, ICON_YELLOW, ICON_GREEN], (c, i) =>
    arrowShapes(c, ARROW_DEGREES_3[i])
  ),
  "3ArrowsGray": iconSet(["▼", "→", "▲"], ["#595959", "#7f7f7f", "#a6a6a6"], (c, i) =>
    arrowShapes(c, ARROW_DEGREES_3[i])
  ),
  "3Flags": iconSet(["⚑", "⚑", "⚑"], [ICON_RED, ICON_YELLOW, ICON_GREEN], c => flagShapes(c)),
  "3TrafficLights1": iconSet(["●", "●", "●"], [ICON_RED, ICON_YELLOW, ICON_GREEN], c => lightShapes(c, false)),
  "3TrafficLights2": iconSet(["●", "●", "●"], [ICON_RED, ICON_YELLOW, ICON_GREEN], c => lightShapes(c, true)),
  "3Signs": iconSet(["◆", "▲", "●"], [ICON_RED, ICON_YELLOW, ICON_GREEN], (c, i) => signShapes(c, i)),
  "3Symbols": iconSet(["✕", "!", "✓"], [ICON_RED, ICON_YELLOW, ICON_GREEN], (c, i) => symbolShapes(c, i, true)),
  "3Symbols2": iconSet(["✕", "!", "✓"], [ICON_RED, ICON_YELLOW, ICON_GREEN], (c, i) => symbolShapes(c, i, false)),
  "3Stars": iconSet(["★", "★★", "★★★"], [ICON_YELLOW, ICON_YELLOW, ICON_YELLOW], (c, i) => starShapes(c, i)),
  "3Triangles": iconSet(["▲", "▲", "▲"], [ICON_RED, ICON_YELLOW, ICON_GREEN], c => triangleShapes(c)),
  "4Arrows": iconSet(["▼", "→", "↗", "▲"], [ICON_RED, ICON_YELLOW, ICON_LIGHT_GREEN, ICON_GREEN], (c, i) =>
    arrowShapes(c, ARROW_DEGREES_4[i])
  ),
  "4ArrowsGray": iconSet(["▼", "→", "↗", "▲"], ["#595959", "#7f7f7f", "#a6a6a6", "#bfbfbf"], (c, i) =>
    arrowShapes(c, ARROW_DEGREES_4[i])
  ),
  "4RedToBlack": iconSet(["●", "●", "●", "●"], [ICON_RED, "#a4262c", "#59292b", "#000000"], c => [
    { tag: "circle", attrs: { cx: 7, cy: 7, r: 5.1, fill: c } }
  ]),
  "4Rating": iconSet(
    ["▁", "▃", "▅", "█"],
    ["#7a7a7a", "#7a7a7a", "#7a7a7a", ICON_GREEN],
    (c, i, n) => ratingShapes(c, i, n)
  ),
  "4TrafficLights": iconSet(
    ["●", "●", "●", "●"],
    [ICON_INK, ICON_RED, ICON_YELLOW, ICON_GREEN],
    c => lightShapes(c, true)
  ),
  "5Arrows": iconSet(
    ["▼", "↘", "→", "↗", "▲"],
    [ICON_RED, ICON_ORANGE, ICON_YELLOW, ICON_LIGHT_GREEN, ICON_GREEN],
    (c, i) => arrowShapes(c, ARROW_DEGREES_5[i])
  ),
  "5ArrowsGray": iconSet(
    ["▼", "↘", "→", "↗", "▲"],
    ["#595959", "#7f7f7f", "#a6a6a6", "#bfbfbf", "#d9d9d9"],
    (c, i) => arrowShapes(c, ARROW_DEGREES_5[i])
  ),
  "5Rating": iconSet(
    ["▁", "▂", "▄", "▆", "█"],
    ["#7a7a7a", "#7a7a7a", "#7a7a7a", "#7a7a7a", ICON_GREEN],
    (c, i, n) => ratingShapes(c, i, n)
  ),
  "5Quarters": iconSet(
    ["○", "◔", "◑", "◕", "●"],
    ["#c5e0b4", "#a9d18e", "#70ad47", "#548235", ICON_GREEN],
    (c, i) => quarterShapes(c, i)
  ),
  "5Boxes": iconSet(
    ["□", "◧", "◫", "▣", "■"],
    [ICON_GREEN, ICON_GREEN, ICON_GREEN, ICON_GREEN, ICON_GREEN],
    (c, i, n) => boxShapes(c, i, n)
  )
};

const DEFAULT_ICON_SET = "3TrafficLights1";

/** 已支持的图标集规范名清单 */
export const ICON_SET_NAMES: string[] = Object.keys(ICON_SETS);

function resolveIconDef(set: string | undefined): { name: string; def: IconSetDef } {
  if (set && Object.prototype.hasOwnProperty.call(ICON_SETS, set)) {
    return { name: set, def: ICON_SETS[set] };
  }
  return { name: DEFAULT_ICON_SET, def: ICON_SETS[DEFAULT_ICON_SET] };
}

function clampIconIndex(index: number, count: number): number {
  if (!Number.isFinite(index)) return 0;
  return Math.max(0, Math.min(count - 1, Math.floor(index)));
}

/** 返回图标集的等级数量（未知集合按 3TrafficLights1 回退为 3 级） */
export function iconSetLevels(set: string | undefined): number {
  return resolveIconDef(set).def.glyphs.length;
}

/** 生成某图标集某等级的 SVG 图元列表（color 缺省取该等级默认色） */
export function iconShapes(set: string | undefined, index: number, color?: string): IconShape[] {
  const { def } = resolveIconDef(set);
  const n = def.glyphs.length;
  const i = clampIconIndex(index, n);
  const c = color ?? def.colors[Math.min(i, def.colors.length - 1)] ?? "#7a7a7a";
  return def.build(c, i, n);
}

function shapeToSvg(shape: IconShape): string {
  let attrs = "";
  for (const key of Object.keys(shape.attrs)) {
    const v = shape.attrs[key];
    if (v === undefined || v === null) continue;
    attrs += ` ${key}="${String(v)}"`;
  }
  return `<${shape.tag}${attrs}/>`;
}

/** 生成某图标集某等级的内联 SVG 字符串（14×14，含 data-icon-set/data-icon-index） */
export function iconSvg(set: string | undefined, index: number, color?: string): string {
  const { name, def } = resolveIconDef(set);
  const n = def.glyphs.length;
  const i = clampIconIndex(index, n);
  const c = color ?? def.colors[Math.min(i, def.colors.length - 1)] ?? "#7a7a7a";
  const body = def.build(c, i, n).map(shapeToSvg).join("");
  return (
    `<svg xmlns="${SVG_NS}" viewBox="0 0 ${ICON_SVG_SIZE} ${ICON_SVG_SIZE}" ` +
    `width="${ICON_SVG_SIZE}" height="${ICON_SVG_SIZE}" data-icon-set="${name}" ` +
    `data-icon-index="${i}" aria-hidden="true">${body}</svg>`
  );
}

/** 解析某图标集某等级的完整图标结果（未知集合回退 3TrafficLights1，越界索引夹取） */
export function resolveIcon(set: string | undefined, index: number): CfIcon {
  const { name, def } = resolveIconDef(set);
  const n = def.glyphs.length;
  const i = clampIconIndex(index, n);
  const color = def.colors[Math.min(i, def.colors.length - 1)] ?? "#7a7a7a";
  return {
    set: name,
    index: i,
    glyph: def.glyphs[i],
    color,
    svg: iconSvg(name, i, color)
  };
}

function compareOp(op: string | undefined, value: number, a: number, b?: number): boolean {
  switch (op) {
    case "lessThan":
      return value < a;
    case "lessThanOrEqual":
      return value <= a;
    case "greaterThan":
      return value > a;
    case "greaterThanOrEqual":
      return value >= a;
    case "equal":
      return value === a;
    case "notEqual":
      return value !== a;
    case "between":
      return b !== undefined && value >= a && value <= b;
    case "notBetween":
      return b !== undefined && (value < a || value > b);
    default:
      return false;
  }
}

/**
 * 计算条件格式在某单元格的生效结果。
 * 规则按 priority 升序逐条判断；dxf 样式叠加，命中 stopIfTrue 时终止。
 */
export function evaluateConditionalFormatting(
  sheet: SheetData,
  cfList: SheetConditionalFormatting[] | undefined,
  dxfs: SheetDxfStyle[] | undefined,
  r: number,
  c: number,
  cell: SheetCell | undefined,
  doc?: WorkbookDoc
): CfResult | undefined {
  if (!cfList || cfList.length === 0) return undefined;
  let out: CfResult | null = null;
  const valueText = cell?.v ?? "";
  const numVal = cell && cell.type === "n" && typeof cell.raw === "number" ? cell.raw : undefined;

  for (const cf of cfList) {
    let inRange = false;
    for (const m of cf.ranges) {
      if (r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2) {
        inRange = true;
        break;
      }
    }
    if (!inRange) continue;
    // 公式型规则以 sqref 覆盖区域的左上角为相对基准（取包含当前格的区域）
    const hitRange = cf.ranges.find(m => r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2);
    const base = { r: hitRange?.r1 ?? 0, c: hitRange?.c1 ?? 0 };
    const rules = [...cf.rules].sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));
    for (const rule of rules) {
      const res = evalRule(sheet, cf, rule, dxfs, cell, valueText, numVal, doc, base, r, c);
      if (!res) continue;
      out = mergeResult(out, res);
      if (rule.stopIfTrue) break;
    }
  }
  return out ?? undefined;
}

function mergeResult(prev: CfResult | null, next: CfResult): CfResult {
  if (!prev) return { ...next };
  return {
    dxf: prev.dxf || next.dxf ? { ...(prev.dxf ?? {}), ...(next.dxf ?? {}) } : undefined,
    colorScale: next.colorScale ?? prev.colorScale,
    dataBar: next.dataBar ?? prev.dataBar,
    icon: next.icon ?? prev.icon
  };
}

function evalRule(
  sheet: SheetData,
  cf: SheetConditionalFormatting,
  rule: SheetCfRule,
  dxfs: SheetDxfStyle[] | undefined,
  cell: SheetCell | undefined,
  valueText: string,
  numVal: number | undefined,
  doc?: WorkbookDoc,
  base: { r: number; c: number } = { r: 0, c: 0 },
  curR = 0,
  curC = 0
): CfResult | null {
  const dxf = rule.dxfId !== undefined ? dxfs?.[rule.dxfId] : undefined;
  const type = rule.type;
  let matched = false;

  switch (type) {
    case "cellIs": {
      if (numVal === undefined) return null;
      const evalBound = (src: string | undefined): number | undefined => {
        const token = parseNumToken(src);
        if (token !== undefined) return token;
        if (doc && src && src.trim() !== "") {
          return getWorkbookFormulas(doc).evaluateNumberAt(sheet.name, src, base.r, base.c, curR, curC);
        }
        return undefined;
      };
      const a = evalBound(rule.formulas?.[0]);
      const b = evalBound(rule.formulas?.[1]);
      if (a === undefined) return null;
      matched = compareOp(rule.operator, numVal, a, b);
      break;
    }
    case "expression": {
      // 公式规则：以 sqref 左上角为相对基准，在当前单元格求值（如 `A1>10`、`MOD(ROW(),2)=0`）
      const f = rule.formulas?.[0]?.trim();
      if (!f) return null;
      if (doc) {
        matched = getWorkbookFormulas(doc).evaluateBoolAt(sheet.name, f, base.r, base.c, curR, curC);
      } else {
        // 无可求值上下文时仅支持简单数值常量
        const n = Number(f);
        if (Number.isFinite(n)) matched = numVal !== undefined && numVal === n ? true : Boolean(numVal);
        else matched = false;
      }
      break;
    }
    case "containsText":
      matched = rule.text !== undefined && valueText.toLowerCase().includes(rule.text.toLowerCase());
      break;
    case "notContainsText":
      matched = rule.text !== undefined && !valueText.toLowerCase().includes(rule.text.toLowerCase());
      break;
    case "beginsWith":
      matched = rule.text !== undefined && valueText.toLowerCase().startsWith(rule.text.toLowerCase());
      break;
    case "endsWith":
      matched = rule.text !== undefined && valueText.toLowerCase().endsWith(rule.text.toLowerCase());
      break;
    case "containsBlanks":
      matched = !cell || cell.v === "";
      break;
    case "notContainsBlanks":
      matched = Boolean(cell && cell.v !== "");
      break;
    case "containsErrors":
      matched = cell?.type === "e";
      break;
    case "notContainsErrors":
      matched = Boolean(cell && cell.type !== "e" && cell.v !== "");
      break;
    case "duplicateValues":
    case "uniqueValues": {
      if (!cell || cell.v === "") return null;
      const st = ruleStats(sheet, cf, rule);
      const cnt = st.strs.get(cell.v) ?? 0;
      matched = type === "duplicateValues" ? cnt > 1 : cnt === 1;
      break;
    }
    case "top10": {
      if (numVal === undefined) return null;
      const st = ruleStats(sheet, cf, rule);
      const nums = [...st.nums].sort((a, b) => a - b);
      let rank = rule.rank ?? 10;
      if (rank <= 0) return null;
      let threshold: number;
      if (rule.percent) {
        const pctIdx = Math.max(0, Math.ceil((nums.length * rank) / 100) - 1);
        threshold = rule.bottom ? nums[Math.min(nums.length - 1, pctIdx)] : nums[Math.max(0, nums.length - 1 - pctIdx)];
      } else {
        const idx = Math.min(nums.length - 1, Math.floor(rank) - 1);
        threshold = rule.bottom ? nums[idx] : nums[Math.max(0, nums.length - 1 - idx)];
      }
      if (threshold === undefined) return null;
      matched = rule.bottom ? numVal <= threshold : numVal >= threshold;
      break;
    }
    case "aboveAverage": {
      if (numVal === undefined) return null;
      const st = ruleStats(sheet, cf, rule);
      if (st.nums.length === 0) return null;
      const avg = st.nums.reduce((s, v) => s + v, 0) / st.nums.length;
      const above = rule.aboveAverage !== false;
      matched = above ? numVal > avg : numVal < avg;
      break;
    }
    case "colorScale": {
      if (numVal === undefined) return null;
      const colors = rule.colors ?? [];
      if (colors.length < 2) return null;
      if (colors.length === 2) {
        const lo = resolveCfvo(sheet, cf, rule, 0, doc, base);
        const hi = resolveCfvo(sheet, cf, rule, 1, doc, base);
        const t = hi === lo ? 0 : (numVal - lo) / (hi - lo);
        return { colorScale: lerpColor(colors[0], colors[1], t) };
      }
      const lo = resolveCfvo(sheet, cf, rule, 0, doc, base);
      const mid = resolveCfvo(sheet, cf, rule, 1, doc, base);
      const hi = resolveCfvo(sheet, cf, rule, 2, doc, base);
      let color: string;
      if (numVal <= mid) {
        const t = mid === lo ? 0 : (numVal - lo) / (mid - lo);
        color = lerpColor(colors[0], colors[1], t);
      } else {
        const t = hi === mid ? 1 : (numVal - mid) / (hi - mid);
        color = lerpColor(colors[1], colors[2], t);
      }
      return { colorScale: color };
    }
    case "dataBar": {
      if (numVal === undefined) return null;
      const lo = resolveCfvo(sheet, cf, rule, 0, doc, base);
      const hi = resolveCfvo(sheet, cf, rule, 1, doc, base);
      const ratio = hi === lo ? 0 : (numVal - lo) / (hi - lo);
      return {
        dataBar: { color: rule.barColor ?? "#638ec6", ratio: Math.max(0, Math.min(1, ratio)) }
      };
    }
    case "iconSet": {
      if (numVal === undefined) return null;
      const set = rule.iconSet ?? DEFAULT_ICON_SET;
      const n = iconSetLevels(set);
      const thresholds = rule.cfvo ?? [];
      let idx = 0;
      for (let i = 1; i < n; i++) {
        const t = resolveCfvo(sheet, cf, rule, i as 0 | 1 | 2, doc, base);
        // iconSet 的阈值默认按百分比/数值直接比较
        const vo = thresholds[i];
        const cmp = vo?.type === "percent" ? resolveCfvo(sheet, cf, rule, i as 0 | 1 | 2, doc, base) : t;
        if (numVal >= cmp) idx = i;
      }
      return { icon: resolveIcon(set, idx) };
    }
    default:
      return null;
  }

  if (!matched) return null;
  return dxf ? { dxf } : {};
}
