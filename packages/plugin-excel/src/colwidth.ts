import type { SheetFont } from "./model";

/**
 * 列宽换算：字符数 → 像素。
 * OOXML / BIFF 的列宽单位是“工作簿默认字体最大数字宽度（MDW）”的字符数，
 * 实际像素取决于默认字体（如 Calibri 11 → 7px、宋体 11 → 8px）。
 */

const CJK_FONT_RE =
  /宋体|新宋体|黑体|仿宋|楷体|微软雅黑|苹方|思源|等线|dengxian|simsun|nsimsun|simhei|fangsong|kaiti|yahei|pingfang|songti|heiti|stsong|stheit|msmincho|msminhao|batang|gulim/;
const ARIAL_LIKE_RE = /^(arial|helvetica|tahoma|verdana|sansserif)/;

/** 默认字体的最大数字宽度（px） */
export function defaultDigitWidthPx(font?: Pick<SheetFont, "name" | "sizePt">): number {
  const sizePt = font?.sizePt && font.sizePt > 0 ? font.sizePt : 11;
  const name = (font?.name ?? "Calibri").trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (CJK_FONT_RE.test(name)) {
    // 中文字体的数字宽度略大于字号像素的一半，Excel 测算后向上取整：
    // 等线 11pt（Deng.ttf 数字宽 7.73px）/ 宋体 11pt → 8px
    return Math.max(1, Math.ceil(((sizePt * 96) / 72) / 2));
  }
  // 西文字体按基准字号线性缩放：Calibri 11 → 7px；Arial 10 → 7px
  const basePt = ARIAL_LIKE_RE.test(name) ? 10 : 11;
  return Math.max(1, Math.round((sizePt * 7) / basePt));
}

/** 列宽字符数 → 像素（mdw 为默认字体最大数字宽度，缺省 7px） */
export function charsToPx(chars: number, digitWidthPx = 7): number {
  if (!Number.isFinite(chars) || chars <= 0) return 0;
  const mdw = digitWidthPx > 0 ? digitWidthPx : 7;
  return Math.max(1, Math.round(chars * mdw));
}
