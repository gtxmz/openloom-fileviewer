/**
 * 列表编号共享逻辑：docx（numbering.xml）与 doc（PlfLst/PlfLfo）共用。
 * 负责级别定义接口、编号格式化（decimal / 字母 / 罗马 / 中文 / 项目符号）与计数器推进。
 */
import type { DocListInfo } from "./model";

export interface NumLevelDef {
  numFmt: string;
  lvlText: string;
  start: number;
  leftTwips?: number;
  hangingTwips?: number;
  firstLineTwips?: number;
}

/** 列表方案：按 (列表标识, 级别) 取级别定义 */
export interface NumScheme {
  level(numId: string, ilvl: number): NumLevelDef | undefined;
}

const PUA_BULLETS: Record<string, string> = {
  "\uF0B7": "•",
  "\uF0A7": "▪",
  "\uF0D8": "➢",
  "\uF0FC": "✓",
  "\uF0A8": "◻",
  "\uF076": "◆",
  "\uF06C": "●",
  "\uF0A1": "○",
  "\uF0B0": "◦",
  "\uF0A2": "■",
  "\uF0B2": "●",
  "\uF0E0": "→",
  "\uF0A0": "•"
};

export function mapBulletChar(ch: string): string {
  const first = ch.charAt(0);
  if (first >= "\uE000" && first <= "\uF8FF") return PUA_BULLETS[first] ?? "•";
  return ch;
}

const CHINESE_DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];

export function chineseNumber(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 9999) return String(n);
  if (n < 10) return CHINESE_DIGITS[n];
  if (n < 20) return "十" + (n % 10 === 0 ? "" : CHINESE_DIGITS[n % 10]);
  if (n < 100) return CHINESE_DIGITS[Math.floor(n / 10)] + "十" + (n % 10 === 0 ? "" : CHINESE_DIGITS[n % 10]);
  if (n < 1000) {
    const h = Math.floor(n / 100);
    const rem = n % 100;
    let s = CHINESE_DIGITS[h] + "百";
    if (rem === 0) return s;
    if (rem < 10) return s + "零" + CHINESE_DIGITS[rem];
    return s + (rem < 20 ? "一" : "") + chineseNumber(rem);
  }
  const th = Math.floor(n / 1000);
  const rem = n % 1000;
  let s = CHINESE_DIGITS[th] + "千";
  if (rem === 0) return s;
  if (rem < 100) return s + "零" + chineseNumber(rem);
  return s + chineseNumber(rem);
}

const ROMAN: [number, string][] = [
  [1000, "M"],
  [900, "CM"],
  [500, "D"],
  [400, "CD"],
  [100, "C"],
  [90, "XC"],
  [50, "L"],
  [40, "XL"],
  [10, "X"],
  [9, "IX"],
  [5, "V"],
  [4, "IV"],
  [1, "I"]
];

export function romanNumber(n: number): string {
  if (n <= 0 || n >= 4000) return String(n);
  let x = n;
  let out = "";
  for (const [v, s] of ROMAN) {
    while (x >= v) {
      out += s;
      x -= v;
    }
  }
  return out;
}

export function letterNumber(n: number): string {
  if (n <= 0) return String(n);
  let x = n - 1;
  let out = "";
  // Word 风格：1-26 a-z，27 aa…
  out = String.fromCharCode(97 + (x % 26)) + out;
  x = Math.floor(x / 26) - 1;
  while (x >= 0) {
    out = String.fromCharCode(97 + (x % 26)) + out;
    x = Math.floor(x / 26) - 1;
  }
  return out;
}

export function formatNumberValue(n: number, fmt: string): string {
  switch (fmt) {
    case "decimal":
      return String(n);
    case "decimalZero":
      return n < 10 ? "0" + n : String(n);
    case "lowerLetter":
      return letterNumber(n);
    case "upperLetter":
      return letterNumber(n).toUpperCase();
    case "lowerRoman":
      return romanNumber(n).toLowerCase();
    case "upperRoman":
      return romanNumber(n);
    case "chineseCounting":
    case "chineseCountingThousand":
    case "chineseLegalSimplified":
    case "japaneseCounting":
    case "japaneseLegal":
    case "ideographDigital":
    case "ideographTraditional":
      return chineseNumber(n);
    case "none":
    case "bullet":
      return "";
    default:
      return String(n);
  }
}

/**
 * 计算下一个列表标记：无序返回 { char }，有序返回 { number } 并推进计数。
 * numState 可在页眉页脚等独立区域重置。
 * lvlText 模板中的 %1..%9 为级别占位符。
 */
export function nextListMarker(
  scheme: NumScheme,
  numId: string,
  ilvl: number,
  numState: Map<string, (number | undefined)[]>
): DocListInfo | undefined {
  const def = scheme.level(numId, ilvl);
  if (!def) return undefined;
  if (def.numFmt === "bullet") {
    return { char: mapBulletChar(def.lvlText || "•"), level: ilvl };
  }
  const arr = numState.get(numId) ?? [];
  const start = def.start > 0 ? def.start : 1;
  const prev = arr[ilvl];
  const n = typeof prev === "number" ? prev + 1 : start;
  arr[ilvl] = n;
  for (let k = ilvl + 1; k < 9; k++) arr[k] = undefined;
  numState.set(numId, arr);
  const tpl = def.lvlText || "%" + (ilvl + 1) + ".";
  const text = tpl.replace(/%(\d)/g, (_m, d: string) => {
    const idx = Number(d) - 1;
    const dDef = scheme.level(numId, idx);
    const value = arr[idx] ?? dDef?.start ?? 1;
    const fmt = dDef?.numFmt ?? "decimal";
    return formatNumberValue(value, fmt);
  });
  return { number: text, level: ilvl };
}
