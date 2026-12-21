export interface TextMetricsStyle {
  /** 已解析的 CSS font-family 字符串（一般由 cssFontFamily() 得到） */
  fontFamily: string;
  fontSizePx: number;
  bold?: boolean;
  italic?: boolean;
}

export interface WrappedLine {
  text: string;
  width: number;
}

let measureCtx: CanvasRenderingContext2D | null | undefined;
const measureCache = new Map<string, number>();

export function resetMeasureCache(): void {
  measureCache.clear();
}

function getMeasureContext(): CanvasRenderingContext2D | null {
  if (measureCtx !== undefined) return measureCtx;
  try {
    if (typeof document !== "undefined") {
      const canvas = document.createElement("canvas");
      measureCtx = canvas.getContext("2d");
    } else {
      measureCtx = null;
    }
  } catch {
    measureCtx = null;
  }
  return measureCtx;
}

/** 无 Canvas 环境（如 jsdom / 无 DOM 的测试）下的近似字宽估算 */
function estimateText(text: string, fontSizePx: number, bold?: boolean): number {
  let em = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp >= 0x2e80) em += 1; // CJK 与全角
    else if (ch === " ") em += 0.28;
    else if (ch >= "0" && ch <= "9") em += 0.56;
    else if (ch >= "A" && ch <= "Z") em += 0.68;
    else if (ch >= "a" && ch <= "z") em += 0.52;
    else if (/[ilI.,:;'|!]/.test(ch)) em += 0.28;
    else if (/[mwMW]/.test(ch)) em += 0.85;
    else em += 0.55;
  }
  return em * fontSizePx * (bold ? 1.04 : 1);
}

function fontKey(style: TextMetricsStyle): string {
  return `${style.italic ? "i" : ""}${style.bold ? "b" : ""}${style.fontSizePx}|${style.fontFamily}`;
}

/** 测量文本宽度（px）：浏览器内用 Canvas measureText，带缓存；无 Canvas 时用经验估算 */
export function measureText(text: string, style: TextMetricsStyle): number {
  if (!text) return 0;
  const fk = fontKey(style);
  const key = fk + "\u0000" + text;
  const cached = measureCache.get(key);
  if (cached !== undefined) return cached;
  let width: number;
  const ctx = getMeasureContext();
  if (ctx) {
    ctx.font = `${style.italic ? "italic " : ""}${style.bold ? "bold " : ""}${style.fontSizePx}px ${style.fontFamily}`;
    width = ctx.measureText(text).width;
  } else {
    width = estimateText(text, style.fontSizePx, style.bold);
  }
  if (measureCache.size > 60_000) measureCache.clear();
  measureCache.set(key, width);
  return width;
}

function isCjkCp(cp: number): boolean {
  return (
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x3040 && cp <= 0x30ff) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0x3000 && cp <= 0x303f) ||
    (cp >= 0xff00 && cp <= 0xffef)
  );
}

const NO_LINE_START = "，。、；：？！）〕］｝〉》」』】〙〗〟’”｠»·…—～!%),.:;?]}";
const NO_LINE_END = "（〔［｛〈《「『【〘〖〝‘“｟«([{";
const SPACE_RE = /^[ \t\u00a0\u3000]+$/;

/** 把段落切成可断行单元：CJK 逐字、西文按词、空白合并；行首/行尾禁则字符单独成 token */
function tokenize(paragraph: string): string[] {
  const tokens: string[] = [];
  let word = "";
  const flushWord = () => {
    if (word) {
      tokens.push(word);
      word = "";
    }
  };
  for (const ch of paragraph) {
    const cp = ch.codePointAt(0)!;
    if (ch === " " || ch === "\t" || ch === "\u00a0" || ch === "\u3000") {
      flushWord();
      const last = tokens[tokens.length - 1];
      if (last !== undefined && SPACE_RE.test(last)) tokens[tokens.length - 1] = last + ch;
      else tokens.push(ch);
    } else if (isCjkCp(cp) || NO_LINE_END.includes(ch) || NO_LINE_START.includes(ch)) {
      flushWord();
      tokens.push(ch);
    } else {
      word += ch;
    }
  }
  flushWord();
  return tokens;
}

function wrapParagraph(paragraph: string, maxWidth: number, style: TextMetricsStyle): WrappedLine[] {
  if (paragraph === "") return [{ text: "", width: 0 }];
  if (maxWidth <= 0) return [{ text: paragraph, width: measureText(paragraph, style) }];
  const tokens = tokenize(paragraph);
  const lines: WrappedLine[] = [];
  let cur = "";
  let curW = 0;

  const flush = () => {
    const trimmed = cur.replace(/[ \t\u00a0\u3000]+$/u, "");
    lines.push({ text: trimmed, width: measureText(trimmed, style) });
    cur = "";
    curW = 0;
  };

  for (let ti = 0; ti < tokens.length; ti++) {
    const tok = tokens[ti];
    if (tok === "") continue;
    const isSpace = SPACE_RE.test(tok);
    if (cur === "" && isSpace) continue; // 行首不保留空白
    const w = measureText(tok, style);

    if (cur !== "" && curW + w > maxWidth + 0.01) {
      const firstChar = Array.from(tok)[0];
      // 行首禁则：标点不能起新行，允许悬挂在当前行尾
      if (!isSpace && NO_LINE_START.includes(firstChar)) {
        cur += tok;
        curW += w;
        flush();
        continue;
      }
      flush();
      if (isSpace) continue; // 换行处的空白丢弃
    }

    if (w > maxWidth + 0.01 && !isSpace) {
      // 超长词：按字符硬拆
      for (const ch of Array.from(tok)) {
        const cw = measureText(ch, style);
        if (cur !== "" && curW + cw > maxWidth + 0.01) flush();
        cur += ch;
        curW += cw;
      }
      continue;
    }
    cur += tok;
    curW += w;
  }
  if (cur !== "" || lines.length === 0) flush();
  return lines;
}

/** 按最大宽度断行：支持中英文混排、强制换行 \n、简单 CJK 行首禁则与超长词硬拆 */
export function wrapText(text: string, maxWidth: number, style: TextMetricsStyle): WrappedLine[] {
  const paragraphs = text.replace(/\r\n?/g, "\n").split("\n");
  const lines: WrappedLine[] = [];
  for (const p of paragraphs) {
    for (const line of wrapParagraph(p, maxWidth, style)) lines.push(line);
  }
  return lines;
}
