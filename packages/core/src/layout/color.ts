export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export function clamp255(n: number): number {
  return n < 0 ? 0 : n > 255 ? 255 : Math.round(n);
}

/** 解析十六进制颜色：'FF0000' / '#FF0000' / 'F00' / 'FFFF0000'(ARGB，取后 6 位) */
export function hexToRgb(hex: string | undefined | null): Rgb | null {
  if (!hex) return null;
  let s = hex.trim();
  if (s.startsWith("#")) s = s.slice(1);
  if (s.length === 3 && /^[0-9a-fA-F]{3}$/.test(s)) {
    s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  } else if (s.length === 8 && /^[0-9a-fA-F]{8}$/.test(s)) {
    s = s.slice(2);
  }
  if (!/^[0-9a-fA-F]{6}$/.test(s)) return null;
  return { r: parseInt(s.slice(0, 2), 16), g: parseInt(s.slice(2, 4), 16), b: parseInt(s.slice(4, 6), 16) };
}

export function rgbToHex(rgb: Rgb): string {
  const h = (n: number) => clamp255(n).toString(16).padStart(2, "0").toUpperCase();
  return h(rgb.r) + h(rgb.g) + h(rgb.b);
}

export function rgbToCss(rgb: Rgb, alpha = 1): string {
  if (alpha >= 1) return "#" + rgbToHex(rgb);
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${clamp255(rgb.r)}, ${clamp255(rgb.g)}, ${clamp255(rgb.b)}, ${a})`;
}

/** Word / SpreadsheetML 的 tint/shade（0~1 比例）：tint 向白色混合，shade 向黑色混合 */
export function applyTintShade(rgb: Rgb, tint?: number | null, shade?: number | null): Rgb {
  let r = rgb.r;
  let g = rgb.g;
  let b = rgb.b;
  if (tint != null && tint >= 0) {
    r = r + (255 - r) * tint;
    g = g + (255 - g) * tint;
    b = b + (255 - b) * tint;
  }
  if (shade != null && shade >= 0) {
    r = r * shade;
    g = g * shade;
    b = b * shade;
  }
  return { r: clamp255(r), g: clamp255(g), b: clamp255(b) };
}

/** 把两位十六进制百分比（如 '40'）转成 0~1 比例 */
export function hexPercent(v: string | undefined | null): number | undefined {
  if (!v) return undefined;
  const n = parseInt(v, 16);
  return Number.isFinite(n) ? n / 255 : undefined;
}

export function rgbToHsl(rgb: Rgb): [number, number, number] {
  const r = rgb.r / 255;
  const g = rgb.g / 255;
  const b = rgb.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  return [h, s, l];
}

export function hslToRgb(h: number, s: number, l: number): Rgb {
  h = ((h % 1) + 1) % 1;
  s = Math.max(0, Math.min(1, s));
  l = Math.max(0, Math.min(1, l));
  if (s === 0) {
    const v = clamp255(l * 255);
    return { r: v, g: v, b: v };
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue = (t: number): number => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return { r: clamp255(hue(h + 1 / 3) * 255), g: clamp255(hue(h) * 255), b: clamp255(hue(h - 1 / 3) * 255) };
}

export interface DrawingTransforms {
  lumMod?: number;
  lumOff?: number;
  tint?: number;
  shade?: number;
}

/** DrawingML 颜色变换（lumMod / lumOff 在 HSL 空间，tint / shade 为 0~1 比例） */
export function applyDrawingTransforms(rgb: Rgb, t: DrawingTransforms): Rgb {
  let [h, s, l] = rgbToHsl(rgb);
  if (t.lumMod != null) l *= t.lumMod;
  if (t.lumOff != null) l += t.lumOff;
  l = Math.max(0, Math.min(1, l));
  let out = hslToRgb(h, s, l);
  if (t.tint != null) out = applyTintShade(out, t.tint, null);
  if (t.shade != null) out = applyTintShade(out, null, t.shade);
  return out;
}
