/** Visio 颜色解析：十六进制 / RGB() / 调色板索引 / 主题色 */

/** Visio 标准 24 色调色板（索引 0..23），24 及以上由文档 Colors 节自定义 */
const STANDARD_PALETTE: readonly string[] = [
  "#000000", "#FFFFFF", "#FF0000", "#00FF00", "#0000FF", "#FFFF00", "#FF00FF", "#00FFFF",
  "#800000", "#008000", "#000080", "#808000", "#800080", "#008080", "#C0C0C0", "#808080",
  "#9999FF", "#993366", "#FFFFCC", "#CCFFFF", "#660066", "#FF8080", "#0066CC", "#CCCCFF"
];

export type Palette = Record<number, string>;

export function standardPalette(): Palette {
  const p: Palette = {};
  for (let i = 0; i < STANDARD_PALETTE.length; i++) p[i] = STANDARD_PALETTE[i];
  return p;
}

function clampByte(n: number): number {
  const v = Math.round(n);
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

function normalizeHex(hex: string): string | undefined {
  let h = hex.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{8}$/.test(h)) h = h.slice(2); // AARRGGBB → 取后 6 位
  if (/^[0-9a-fA-F]{3}$/.test(h)) {
    h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  }
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return undefined;
  return "#" + h.toUpperCase();
}

/** 主题色环境：索引 0..11 → 主题色（兼容 Office 默认配色） */
export interface ThemeColors {
  dk1: string;
  lt1: string;
  dk2: string;
  lt2: string;
  accent: string[];
  hlink: string;
  folHlink: string;
}

export const DEFAULT_THEME_COLORS: ThemeColors = {
  dk1: "#000000",
  lt1: "#FFFFFF",
  dk2: "#44546A",
  lt2: "#E7E6E6",
  accent: ["#4472C4", "#ED7D31", "#A5A5A5", "#FFC000", "#5B9BD5", "#70AD47"],
  hlink: "#0563C1",
  folHlink: "#954F72"
};

const THEME_BY_INDEX: Array<(t: ThemeColors) => string> = [
  t => t.dk1,
  t => t.lt1,
  t => t.dk2,
  t => t.lt2,
  t => t.accent[0],
  t => t.accent[1],
  t => t.accent[2],
  t => t.accent[3],
  t => t.accent[4],
  t => t.accent[5],
  t => t.hlink,
  t => t.folHlink
];

export function themeColorByIndex(index: number, theme: ThemeColors): string {
  const i = Math.abs(Math.trunc(index)) % THEME_BY_INDEX.length;
  return THEME_BY_INDEX[i](theme);
}

export interface ColorResolveContext {
  palette: Palette;
  theme: ThemeColors;
}

/**
 * 解析颜色单元格原始值：
 * - "#RRGGBB" / "#RGB" / "#AARRGGBB"
 * - "RGB(r,g,b)"
 * - 数字索引（调色板）
 * - "THEMEVAL(n)" / "THEMED" → 主题色
 * 无法解析返回 undefined
 */
export function parseColorValue(raw: string | undefined, ctx: ColorResolveContext): string | undefined {
  if (raw === undefined) return undefined;
  const s = raw.trim();
  if (!s) return undefined;
  if (s.startsWith("#")) return normalizeHex(s);
  const rgb = /^RGB\s*\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)$/i.exec(s);
  if (rgb) {
    const toHex = (v: string) => clampByte(parseFloat(v)).toString(16).padStart(2, "0").toUpperCase();
    return `#${toHex(rgb[1])}${toHex(rgb[2])}${toHex(rgb[3])}`;
  }
  const themeVal = /^THEMEVAL\s*\(\s*(-?\d+)?\s*\)$/i.exec(s);
  if (themeVal) {
    const idx = themeVal[1] !== undefined ? parseInt(themeVal[1], 10) : 0;
    return themeColorByIndex(idx, ctx.theme);
  }
  if (/^-?\d+$/.test(s)) {
    const idx = parseInt(s, 10);
    if (idx < 0) return undefined;
    const p = ctx.palette[idx];
    if (p) return p;
    const std = STANDARD_PALETTE[idx];
    return std;
  }
  // 某些导出器直接写 6 位十六进制（不带 #）
  if (/^[0-9a-fA-F]{6}$/.test(s)) return "#" + s.toUpperCase();
  return undefined;
}

/** 解析透明度单元格（0..1 或 0%..100%）；非法返回 0 */
export function parseTransparency(raw: string | undefined): number {
  if (raw === undefined) return 0;
  const s = raw.trim();
  if (!s) return 0;
  if (s.endsWith("%")) {
    const v = parseFloat(s.slice(0, -1));
    return isFinite(v) ? Math.max(0, Math.min(1, v / 100)) : 0;
  }
  const v = parseFloat(s);
  if (!isFinite(v)) return 0;
  // 部分文件以 0..100 表示百分比
  if (v > 1) return Math.max(0, Math.min(1, v / 100));
  return Math.max(0, Math.min(1, v));
}

/** 将 #RRGGBB + alpha 转成 CSS rgba()；alpha=1 时返回 hex */
export function withAlpha(hex: string, alpha: number): string {
  if (!(alpha < 0.999)) return hex;
  const a = Math.max(0, alpha);
  const h = hex.replace(/^#/, "");
  if (h.length !== 6) return hex;
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${Math.round(a * 1000) / 1000})`;
}
