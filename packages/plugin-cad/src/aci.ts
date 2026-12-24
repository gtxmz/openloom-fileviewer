/**
 * AutoCAD 颜色索引（ACI）到 RGB 近似映射。
 * 1-9 为标准色，10-249 为 24 色相 × 10 档亮度，250-255 为灰阶。
 */

const BASIC: Record<number, number> = {
  1: 0xff0000,
  2: 0xffff00,
  3: 0x00ff00,
  4: 0x00ffff,
  5: 0x0000ff,
  6: 0xff00ff,
  // ACI 7 为前景色：CAD 模型空间默认黑底，显示为白色
  7: 0xffffff,
  8: 0x414141,
  9: 0x808080
};

const GRAYS = [0x333333, 0x5b5b5b, 0x848484, 0xadadad, 0xd6d6d6, 0xffffff];

function hsvToRgb(h: number, s: number, v: number): number {
  const c = v * s;
  const hp = (h % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0;
  let g = 0;
  let b = 0;
  if (hp < 1) [r, g, b] = [c, x, 0];
  else if (hp < 2) [r, g, b] = [x, c, 0];
  else if (hp < 3) [r, g, b] = [0, c, x];
  else if (hp < 4) [r, g, b] = [0, x, c];
  else if (hp < 5) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const m = v - c;
  const to = (n: number): number => Math.max(0, Math.min(255, Math.round((n + m) * 255)));
  return (to(r) << 16) | (to(g) << 8) | to(b);
}

// 24 色相：红 0° 起步，步进 15°，与原厂调色板大致对应
const HUE_STEP = 15;
// 每色相 10 档：0-4 由暗到亮，5 为纯色，6-9 向白色过渡
const LEVEL_S = [0.75, 0.9, 0.95, 0.95, 0.95, 1, 0.85, 0.68, 0.5, 0.32];
const LEVEL_V = [0.4, 0.55, 0.7, 0.82, 0.92, 1, 1, 1, 1, 1];

const cache = new Map<number, number>();

/** ACI 索引转 0xRRGGBB；0（BYBLOCK）与越界值返回默认前景色（白色） */
export function aciToRgb(index: number): number {
  if (index <= 0 || index > 255) return 0xffffff;
  const basic = BASIC[index];
  if (basic !== undefined) return basic;
  if (index >= 250) return GRAYS[index - 250];
  const cached = cache.get(index);
  if (cached !== undefined) return cached;
  const hueIdx = Math.floor((index - 10) / 10);
  const level = (index - 10) % 10;
  const rgb = hsvToRgb((hueIdx * HUE_STEP) % 360, LEVEL_S[level], LEVEL_V[level]);
  cache.set(index, rgb);
  return rgb;
}

/** 0xRRGGBB 转 CSS 颜色字符串 */
export function rgbToCss(rgb: number): string {
  return `#${(rgb & 0xffffff).toString(16).padStart(6, "0")}`;
}
