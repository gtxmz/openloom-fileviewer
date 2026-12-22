/**
 * 文档排版引擎：DocDocument → 分页后的绝对定位布局（WordLayoutResult）
 *
 * 流程：段落富文本 token 化（CJK 逐字 / 西文按词 / 空格 / 制表 / 换行 / 分页 / 文本框）
 * → 断行（避头尾由 CJK 单字 token 自然满足）→ 行内对齐 → 段前段后与行距 →
 * 流式分页（段落可跨页；多节切换、分栏流动、浮动绕排、脚注区回填迭代）→
 * 表格（列宽归一化、单元格内静态排版、行高与跨行合并、整行不跨页、边框按占用网格裁剪、单元格逐格边框与对角线）→
 * 页眉页脚（按节 / 首页 / 奇偶页复用）。
 */
import {
  measureText,
  cssFontFamily,
  ptToPx,
  twipToPx,
  type TextMetricsStyle
} from "@open-loom.com/fileviewer-core";
import type {
  DocAlign,
  DocBlock,
  DocBorder,
  DocChart,
  DocColumns,
  DocDiagram,
  DocDocument,
  DocFloat,
  DocHeaderFooter,
  DocParagraph,
  DocRun,
  DocSection,
  DocTable,
  DocTableCell,
  DocTextBox,
  DocVLine
} from "./model";

const TAB_PX = 48;
/** 脚注区与正文之间的最小间距（含分隔线空间） */
const NOTE_SEP_GAP = 10;
/** 单倍行距的行框高与字号之比（贴近 Word 中文常用字体的单倍行高） */
const LINE_HEIGHT_RATIO = 1.3;

/* ============================ 输出模型 ============================ */

export interface TextStyleSpec {
  sizePx: number;
  fontFamily: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color: string;
  highlight?: string;
  baseline?: "super" | "sub";
  /** 字符横向缩放（1 = 正常；w:w 50 → 0.5） */
  scaleX?: number;
  /** 字符间距（px，正加宽负紧缩） */
  letterSpacingPx?: number;
  /** 垂直偏移（px，正下移） */
  offsetYPx?: number;
}

export interface LayoutTextItem extends TextStyleSpec {
  kind: "text";
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  link?: string;
  z?: number;
}

export interface LayoutImageItem {
  kind: "image";
  x: number;
  y: number;
  w: number;
  h: number;
  asset?: string;
  externalSrc?: string;
  label?: string;
  /** 内嵌图表：渲染时由 paintChartSvg 生成矢量 SVG */
  chart?: DocChart;
  /** 内嵌 SmartArt：渲染时在 canvas 上绘制形状 */
  diagram?: DocDiagram;
  z?: number;
}

export interface LayoutRectItem {
  kind: "rect";
  x: number;
  y: number;
  w: number;
  h: number;
  fill: string;
  z?: number;
}

export interface LayoutLineItem {
  kind: "line";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
  color: string;
  z?: number;
}

/** 文本框：盒内 items/bg 坐标相对盒左上角 */
export interface LayoutTextBoxItem {
  kind: "textbox";
  x: number;
  y: number;
  w: number;
  h: number;
  fill?: string;
  line?: DocBorder;
  items: LayoutItem[];
  bg: LayoutRectItem[];
  z?: number;
}

export type LayoutItem = LayoutTextItem | LayoutImageItem | LayoutRectItem | LayoutLineItem | LayoutTextBoxItem;

export interface PageLayout {
  /** 背景层：底纹、单元格填充等（在文字之前绘制） */
  bg: LayoutRectItem[];
  /** 内容层：文字、图片、边框线、文本框 */
  items: LayoutItem[];
  /** 本页宽度（px；多节文档各节可不同） */
  widthPx?: number;
  /** 本页高度（px） */
  heightPx?: number;
  /** 正文区上边界（px，隐藏页间空白时保留区域的起点，通常为页面上边距） */
  contentTopPx?: number;
  /** 正文区下边界（px，隐藏页间空白时保留区域的终点，通常为页面高度减下边距） */
  contentBottomPx?: number;
}

export interface WordLayoutResult {
  pages: PageLayout[];
  pageWidthPx: number;
  pageHeightPx: number;
}

/* ============================ 行内片段（排版中间态） ============================ */

interface NoteRef {
  kind: "footnote" | "endnote";
  id: string;
}

/** 页面脚注引用（key 带 f:/e: 前缀避免脚注与尾注同 id 冲突） */
interface PageNoteRef {
  key: string;
  label: string;
}

function noteKeyOf(note: NoteRef): string {
  return `${note.kind === "endnote" ? "e" : "f"}:${note.id}`;
}

interface TextFrag extends TextStyleSpec {
  kind: "text";
  x: number;
  w: number;
  text: string;
  link?: string;
  note?: NoteRef;
}

interface ImageFrag {
  kind: "image";
  x: number;
  w: number;
  h: number;
  asset?: string;
  externalSrc?: string;
  label?: string;
  chart?: DocChart;
  diagram?: DocDiagram;
}

interface TextBoxFrag {
  kind: "textbox";
  x: number;
  w: number;
  h: number;
  textbox: DocTextBox;
}

type Frag = TextFrag | ImageFrag | TextBoxFrag;

interface ParaLine {
  fragments: Frag[];
  height: number;
  /** 行起点（相对段落框左边） */
  left: number;
  /** 行可用宽度 */
  avail: number;
  pageBreak?: boolean;
  /** 分栏符（独占一行，遇到即换栏/换页） */
  columnBreak?: boolean;
}

interface BulletSpec {
  x: number;
  text: string;
  style: TextStyleSpec;
  width: number;
}

interface ParaLayout {
  lines: ParaLine[];
  bullet?: BulletSpec;
}

/** 绕排查询上下文：给定页内纵向区间（相对页面顶）返回可排的横向区间（相对页面左） */
interface LayoutWrapOpts {
  boxX: number;
  yStart: number;
  query: (y: number, h: number) => { left: number; right: number };
}

/* ============================ 字符分类 ============================ */

function isCjkChar(ch: string): boolean {
  const cp = ch.codePointAt(0);
  if (cp === undefined) return false;
  return (
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x3040 && cp <= 0x30ff) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0x3000 && cp <= 0x303f) ||
    (cp >= 0xff00 && cp <= 0xffef) ||
    cp === 0x2014 ||
    cp === 0x2018 ||
    cp === 0x2019 ||
    cp === 0x201c ||
    cp === 0x201d ||
    cp === 0x2026 ||
    cp === 0x00b7
  );
}

/* ============================ 样式生成 ============================ */

function makeStyle(run: DocRun, baseSizePt: number, baseColor: string): TextStyleSpec {
  const sizePx = ptToPx(run.sizePt ?? baseSizePt);
  const fontFamily = cssFontFamily(run.fontCjk || run.font || undefined);
  const style: TextStyleSpec = {
    sizePx,
    fontFamily,
    color: run.color ?? baseColor
  };
  if (run.bold) style.bold = true;
  if (run.italic) style.italic = true;
  if (run.underline) style.underline = true;
  if (run.strike) style.strike = true;
  if (run.highlight) style.highlight = run.highlight;
  if (run.baseline) style.baseline = run.baseline;
  if (run.charScalePct !== undefined && run.charScalePct > 0 && run.charScalePct !== 100) {
    style.scaleX = run.charScalePct / 100;
  }
  if (run.letterSpacingTwips) style.letterSpacingPx = twipToPx(run.letterSpacingTwips);
  if (run.vertOffsetPt) style.offsetYPx = ptToPx(-run.vertOffsetPt);
  return style;
}

function metricsStyle(style: TextStyleSpec): TextMetricsStyle {
  return {
    fontFamily: style.fontFamily,
    fontSizePx: style.sizePx,
    bold: style.bold,
    italic: style.italic
  };
}

/** 含字符缩放与字符间距的文本宽度（px） */
function measureRunText(text: string, style: TextStyleSpec): number {
  const base = measureText(text, metricsStyle(style));
  const scale = style.scaleX ?? 1;
  const ls = style.letterSpacingPx ?? 0;
  if (scale === 1 && ls === 0) return base;
  return base * scale + ls * Array.from(text).length;
}

/* ============================ 段落断行 ============================ */

interface TextTok {
  kind: "text" | "space" | "newline" | "pagebreak" | "columnbreak";
  text: string;
  width: number;
  style: TextStyleSpec;
  link?: string;
  note?: NoteRef;
}

interface ImageTok {
  kind: "image";
  width: number;
  height: number;
  asset?: string;
  externalSrc?: string;
  label?: string;
  chart?: DocChart;
  diagram?: DocDiagram;
}

interface TextBoxTok {
  kind: "textbox";
  width: number;
  height: number;
  textbox: DocTextBox;
}

type Tok = TextTok | ImageTok | TextBoxTok;

function layoutParagraphLines(
  p: DocParagraph,
  boxWidth: number,
  wrap?: LayoutWrapOpts,
  depth = 0
): ParaLayout {
  const baseSizePt = p.defaultSizePt ?? 10.5;
  const baseColor = p.defaultColor ?? "#000000";
  const defaultSizePx = ptToPx(baseSizePt);
  const marginLeft = Math.max(0, p.marginLeftPx ?? 0);
  const marginRight = Math.max(0, p.marginRightPx ?? 0);
  const firstLine = p.firstLinePx ?? 0;

  // 列表符号样式：取首个文本 run 的字符样式（去掉下划线/删除线）
  const firstTextRun = p.runs.find(r => r.text.length > 0 && !r.image && !r.textbox);
  const bulletStyle: TextStyleSpec = firstTextRun
    ? makeStyle(firstTextRun, baseSizePt, baseColor)
    : { sizePx: defaultSizePx, fontFamily: cssFontFamily(), color: baseColor };
  delete bulletStyle.underline;
  delete bulletStyle.strike;
  delete bulletStyle.highlight;

  const bulletText = p.list ? p.list.char ?? p.list.number ?? "" : "";
  let bullet: BulletSpec | undefined;
  const contLeft = marginLeft;
  let firstLeft = marginLeft + firstLine;
  if (p.list && bulletText) {
    const bw = measureText(bulletText, metricsStyle(bulletStyle));
    if (firstLine < 0) {
      const bx = marginLeft + firstLine;
      bullet = { x: bx, text: bulletText, style: bulletStyle, width: bw };
      firstLeft = marginLeft;
      if (bx + bw + 4 > firstLeft) firstLeft = bx + bw + 4;
    } else {
      firstLeft = marginLeft + firstLine;
      const bx = Math.max(0, firstLeft - bw - 6);
      bullet = { x: bx, text: bulletText, style: bulletStyle, width: bw };
    }
  }

  // token 化
  const tokens: Tok[] = [];
  for (const run of p.runs) {
    if (run.chart || run.diagram) {
      const c = run.chart;
      const d = run.diagram;
      if (c?.float || d?.float) continue; // 浮动图表/SmartArt 不参与行内排布
      const tok: ImageTok = {
        kind: "image",
        width: Math.max(1, c ? c.w : d!.w),
        height: Math.max(1, c ? c.h : d!.h)
      };
      if (c) tok.chart = c;
      if (d) tok.diagram = d;
      tokens.push(tok);
      continue;
    }
    if (run.image) {
      if (run.image.float) continue; // 浮动图片不参与行内排布
      const tok: ImageTok = {
        kind: "image",
        width: Math.max(1, run.image.w),
        height: Math.max(1, run.image.h)
      };
      if (run.image.asset) tok.asset = run.image.asset;
      if (run.image.externalSrc) tok.externalSrc = run.image.externalSrc;
      if (run.image.label) tok.label = run.image.label;
      tokens.push(tok);
      continue;
    }
    if (run.textbox) {
      if (run.textbox.float) continue; // 浮动文本框不参与行内排布
      tokens.push({
        kind: "textbox",
        width: Math.max(1, run.textbox.w),
        height: Math.max(1, run.textbox.h),
        textbox: run.textbox
      });
      continue;
    }
    if (!run.text) continue;
    const style = makeStyle(run, baseSizePt, baseColor);
    const note = run.note ? { kind: run.note.kind, id: run.note.id } : undefined;
    let word = "";
    const flushWord = (): void => {
      if (word) {
        const t: TextTok = {
          kind: "text",
          text: word,
          width: measureRunText(word, style),
          style
        };
        if (run.link) t.link = run.link;
        if (note) t.note = note;
        tokens.push(t);
        word = "";
      }
    };
    for (const ch of run.text) {
      if (ch === "\n") {
        flushWord();
        tokens.push({ kind: "newline", text: "\n", width: 0, style });
      } else if (ch === "\f") {
        flushWord();
        tokens.push({ kind: "pagebreak", text: "", width: 0, style });
      } else if (ch === "\u000b") {
        flushWord();
        tokens.push({ kind: "columnbreak", text: "", width: 0, style });
      } else if (ch === "\t") {
        flushWord();
        tokens.push({ kind: "space", text: "\t", width: TAB_PX, style, ...(run.link ? { link: run.link } : {}) });
      } else if (ch === " ") {
        flushWord();
        tokens.push({
          kind: "space",
          text: " ",
          width: measureRunText(" ", style),
          style,
          ...(run.link ? { link: run.link } : {})
        });
      } else if (isCjkChar(ch)) {
        flushWord();
        const t: TextTok = {
          kind: "text",
          text: ch,
          width: measureRunText(ch, style),
          style
        };
        if (run.link) t.link = run.link;
        if (note) t.note = note;
        tokens.push(t);
      } else {
        word += ch;
      }
    }
    flushWord();
  }

  // 断行装配
  const lines: ParaLine[] = [];
  const lineSpacingPt = p.lineSpacingPt;
  const mult = p.lineSpacing !== undefined && p.lineSpacing > 0 ? p.lineSpacing : 1;
  const lineHeightFor = (sizePx: number): number =>
    lineSpacingPt !== undefined ? Math.max(2, ptToPx(lineSpacingPt)) : Math.max(2, sizePx * LINE_HEIGHT_RATIO * mult);

  let curFrags: Frag[] = [];
  let curW = 0;
  let curMaxSize = defaultSizePx;
  let curImgH = 0;
  let isFirst = true;
  let accH = 0;
  const leftNow = (): number => (isFirst ? firstLeft : contLeft);
  const geomNow = (): { left: number; avail: number } => {
    let left = leftNow();
    let right = boxWidth - marginRight;
    if (wrap) {
      const estH = Math.max(2, lineSpacingPt !== undefined ? ptToPx(lineSpacingPt) : defaultSizePx * LINE_HEIGHT_RATIO * mult);
      const band = wrap.query(wrap.yStart + accH, estH);
      const l = band.left - wrap.boxX;
      const r = band.right - wrap.boxX;
      if (l > left) left = l;
      if (r < right) right = r;
    }
    return { left, avail: Math.max(24, right - left) };
  };
  const availNow = (): number => geomNow().avail;
  const pushLine = (): void => {
    const h = Math.max(lineHeightFor(curMaxSize), curImgH);
    const geo = geomNow();
    lines.push({ fragments: curFrags, height: h, left: geo.left, avail: geo.avail });
    accH += h;
    curFrags = [];
    curW = 0;
    curMaxSize = defaultSizePx;
    curImgH = 0;
    isFirst = false;
  };

  for (const tok of tokens) {
    if (tok.kind === "newline") {
      pushLine();
      continue;
    }
    if (tok.kind === "pagebreak") {
      if (curFrags.length > 0) pushLine();
      lines.push({ fragments: [], height: 0, left: 0, avail: 0, pageBreak: true });
      continue;
    }
    if (tok.kind === "columnbreak") {
      if (curFrags.length > 0) pushLine();
      lines.push({ fragments: [], height: 0, left: 0, avail: 0, columnBreak: true });
      continue;
    }
    if (tok.kind === "image" || tok.kind === "textbox") {
      if (curW > 0 && curW + tok.width > availNow() + 0.01) pushLine();
      let frag: Frag;
      if (tok.kind === "image") {
        const f: ImageFrag = { kind: "image", x: curW, w: tok.width, h: tok.height };
        if (tok.asset) f.asset = tok.asset;
        if (tok.externalSrc) f.externalSrc = tok.externalSrc;
        if (tok.label) f.label = tok.label;
        if (tok.chart) f.chart = tok.chart;
        if (tok.diagram) f.diagram = tok.diagram;
        frag = f;
      } else {
        frag = { kind: "textbox", x: curW, w: tok.width, h: tok.height, textbox: tok.textbox };
      }
      curFrags.push(frag);
      curW += tok.width;
      curImgH = Math.max(curImgH, tok.height);
      continue;
    }
    if (tok.kind === "space") {
      if (curW <= 0) continue; // 行首空格丢弃
      if (curW + tok.width > availNow() + 0.01) continue; // 行尾空格溢出丢弃
      const frag: TextFrag = {
        kind: "text",
        x: curW,
        w: tok.width,
        text: tok.text,
        ...tok.style,
        ...(tok.link ? { link: tok.link } : {})
      };
      curFrags.push(frag);
      curW += tok.width;
      curMaxSize = Math.max(curMaxSize, tok.style.sizePx);
      continue;
    }
    // 文本 token
    const makeTextFrag = (text: string, w: number): TextFrag => {
      const f: TextFrag = {
        kind: "text",
        x: curW,
        w,
        text,
        ...tok.style
      };
      if (tok.link) f.link = tok.link;
      if (tok.note) f.note = tok.note;
      return f;
    };
    let rest = tok.text;
    let guard = 0;
    while (rest.length > 0 && guard++ < 20000) {
      const avail = availNow();
      const w = measureRunText(rest, tok.style);
      if (curW > 0 && curW + w > avail + 0.01) {
        pushLine();
        continue;
      }
      if (curW <= 0 && w > avail + 0.01) {
        // 超长单词硬拆
        const chars = Array.from(rest);
        let take = 0;
        let acc = 0;
        for (const ch of chars) {
          const cw = measureRunText(ch, tok.style);
          if (take > 0 && acc + cw > avail + 0.01) break;
          acc += cw;
          take += ch.length;
        }
        if (take <= 0) take = chars[0]?.length ?? 1;
        const piece = rest.slice(0, take);
        const pw = measureRunText(piece, tok.style);
        curFrags.push(makeTextFrag(piece, pw));
        curW += pw;
        curMaxSize = Math.max(curMaxSize, tok.style.sizePx);
        rest = rest.slice(take);
        if (rest.length > 0) pushLine();
      } else {
        curFrags.push(makeTextFrag(rest, w));
        curW += w;
        curMaxSize = Math.max(curMaxSize, tok.style.sizePx);
        rest = "";
      }
    }
  }

  const lastTok = tokens[tokens.length - 1];
  if (tokens.length === 0) {
    pushLine();
  } else if (lastTok && lastTok.kind === "newline") {
    pushLine(); // 段尾换行产生一个空行
  } else if (curFrags.length > 0) {
    pushLine();
  } else if (lastTok && lastTok.kind === "pagebreak") {
    // 分页符结尾：不额外产生空行
  } else if (lastTok && lastTok.kind === "columnbreak") {
    // 分栏符结尾：不额外产生空行
  } else if (lines.length === 0) {
    pushLine();
  }

  // 行内对齐（justify 时对除段末行外的行做词间/字间间距拉伸）
  const paraAlign: DocAlign = p.align ?? "left";
  // 段末普通行（忽略分页/分栏符占位行）：按通常排版规则不拉伸
  let lastNormalLine = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].pageBreak && !lines[i].columnBreak) {
      lastNormalLine = i;
      break;
    }
  }
  // 记录“前面被拉开间隙”的片段：合并阶段不得跨过这些间隙合并，否则间隙会被吞掉
  const stretchedBefore = new Set<Frag>();
  const isBlankFrag = (f: Frag): boolean =>
    f.kind === "text" && f.text.length > 0 && /^[ \t\u3000]+$/.test(f.text);

  // 自定义制表位（w:tabs）：按制表位对齐其后的行内内容
  if (p.tabs && p.tabs.length > 0) {
    for (const line of lines) {
      if (line.pageBreak || line.columnBreak) continue;
      const frags = line.fragments;
      for (let ti = 0; ti < frags.length; ti++) {
        const tf = frags[ti];
        if (tf.kind !== "text" || tf.text !== "\t") continue;
        const tabStartAbs = line.left + tf.x;
        const stop = p.tabs.find(s => s.posPx > tabStartAbs + 0.5);
        if (!stop) continue;
        let endIdx = frags.length - 1;
        while (endIdx > ti && isBlankFrag(frags[endIdx])) endIdx--;
        let afterEnd = tf.x + tf.w;
        for (let k = ti + 1; k <= endIdx; k++) afterEnd = Math.max(afterEnd, frags[k].x + frags[k].w);
        const contentW = Math.max(0, afterEnd - (tf.x + tf.w));
        const targetAbs =
          stop.val === "center" ? stop.posPx - contentW / 2 : stop.val === "right" ? stop.posPx - contentW : stop.posPx;
        const newTabW = Math.max(0, targetAbs - line.left - tf.x);
        const delta = newTabW - tf.w;
        tf.w = newTabW;
        if (Math.abs(delta) > 0.01) {
          for (let k = ti + 1; k < frags.length; k++) frags[k].x += delta;
        }
      }
    }
  }

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    if (line.pageBreak || line.columnBreak) continue;
    const frags = line.fragments;
    if (paraAlign === "justify" && li !== lastNormalLine && frags.length > 0) {
      // 行尾空白不参与拉伸：定位最后一个非空白内容片段
      let endIdx = frags.length - 1;
      while (endIdx >= 0 && isBlankFrag(frags[endIdx])) endIdx--;
      if (endIdx >= 0) {
        let contentW = 0;
        for (let i = 0; i <= endIdx; i++) contentW = Math.max(contentW, frags[i].x + frags[i].w);
        // 可拉伸间隙：每个非空白内容片段之前（紧邻字/词间，或行内空白块之后），
        // 连续空白的内部不算间隙，仅在空白块后的首个内容片段前拉伸一次（等价于词间距增大）
        const gaps: number[] = [];
        for (let i = 1; i <= endIdx; i++) {
          if (!isBlankFrag(frags[i])) gaps.push(i);
        }
        const remaining = line.avail - contentW;
        if (remaining > 0.01 && gaps.length > 0) {
          const share = remaining / gaps.length;
          let shift = 0;
          let gi = 0;
          for (let i = 0; i < frags.length; i++) {
            if (gi < gaps.length && gaps[gi] === i) {
              shift += share;
              stretchedBefore.add(frags[i]);
              gi++;
            }
            frags[i].x += line.left + shift;
          }
          continue;
        }
      }
      // 无剩余宽度或没有可拉伸间隙（行内仅单个不可分 token）：不拉伸，按左对齐落到下方
    }
    // 居中 / 右对齐时忽略行尾空白（含全角空格 U+3000），避免落款等右对齐文本被行尾空格推离边界
    let endIdx = line.fragments.length - 1;
    while (endIdx >= 0 && isBlankFrag(line.fragments[endIdx])) endIdx--;
    let lineW = 0;
    for (let i = 0; i <= endIdx; i++) {
      const f = line.fragments[i];
      lineW = Math.max(lineW, f.x + f.w);
    }
    let off = 0;
    if (paraAlign === "center") off = Math.max(0, (line.avail - lineW) / 2);
    else if (paraAlign === "right") off = Math.max(0, line.avail - lineW);
    const dx = line.left + off;
    for (const f of line.fragments) f.x += dx;
  }

  // 合并同一行内相邻且样式一致的文本片段（CJK 逐字 token → 整行一个文本项）
  for (const line of lines) {
    if (line.pageBreak || line.columnBreak || line.fragments.length < 2) continue;
    const merged: Frag[] = [];
    for (const f of line.fragments) {
      const prev = merged[merged.length - 1];
      if (
        prev &&
        // 两端对齐拉开的间隙之后的首个片段不参与合并（否则间隙会被吞掉）
        !stretchedBefore.has(f) &&
        prev.kind === "text" &&
        f.kind === "text" &&
        !prev.text.includes("\t") &&
        f.text !== "\t" &&
        Math.abs(prev.x + prev.w - f.x) < 0.5 &&
        sameTextFragStyle(prev, f) &&
        (prev.link ?? "") === (f.link ?? "") &&
        // 带脚注/尾注引用的片段不参与合并（编号文本与引用必须一一对应）
        !prev.note &&
        !f.note
      ) {
        prev.text += f.text;
        prev.w += f.w;
      } else {
        merged.push(f.kind === "text" ? { ...f } : f);
      }
    }
    line.fragments = merged;
  }

  return { lines, bullet };
}

/** 判断两个文本片段是否具有完全相同的字符样式（可合并） */
function sameTextFragStyle(a: TextStyleSpec, b: TextStyleSpec): boolean {
  return (
    a.sizePx === b.sizePx &&
    a.fontFamily === b.fontFamily &&
    !!a.bold === !!b.bold &&
    !!a.italic === !!b.italic &&
    !!a.underline === !!b.underline &&
    !!a.strike === !!b.strike &&
    a.color === b.color &&
    (a.highlight ?? "") === (b.highlight ?? "") &&
    (a.baseline ?? "") === (b.baseline ?? "") &&
    (a.scaleX ?? 1) === (b.scaleX ?? 1) &&
    (a.letterSpacingPx ?? 0) === (b.letterSpacingPx ?? 0) &&
    (a.offsetYPx ?? 0) === (b.offsetYPx ?? 0)
  );
}

/* ============================ item 构造 ============================ */

function makeTextItem(
  style: TextStyleSpec,
  text: string,
  x: number,
  y: number,
  w: number,
  h: number,
  link?: string
): LayoutTextItem {
  const item: LayoutTextItem = {
    kind: "text",
    x,
    y,
    w,
    h,
    text,
    sizePx: style.sizePx,
    fontFamily: style.fontFamily,
    color: style.color
  };
  if (style.bold) item.bold = true;
  if (style.italic) item.italic = true;
  if (style.underline) item.underline = true;
  if (style.strike) item.strike = true;
  if (style.highlight) item.highlight = style.highlight;
  if (style.baseline) item.baseline = style.baseline;
  if (style.scaleX !== undefined) item.scaleX = style.scaleX;
  if (style.letterSpacingPx) item.letterSpacingPx = style.letterSpacingPx;
  if (style.offsetYPx) item.y += style.offsetYPx;
  if (link) item.link = link;
  return item;
}

/** 文本框盒：内部复用静态排版，返回相对盒左上角的 items/bg */
function makeTextBoxItem(tb: DocTextBox, x: number, y: number, depth: number, z?: number): LayoutTextBoxItem {
  const item: LayoutTextBoxItem = {
    kind: "textbox",
    x,
    y,
    w: Math.max(1, tb.w),
    h: Math.max(1, tb.h),
    items: [],
    bg: []
  };
  if (tb.fill) item.fill = tb.fill;
  if (tb.line) item.line = tb.line;
  if (z !== undefined) item.z = z;
  if (depth > 2) return item; // 嵌套过深时仅保留空盒，防止递归失控
  const pad = tb.paddingPx ?? [4.8, 9.6, 4.8, 9.6];
  const pt = Math.max(0, pad[0]);
  const pr = Math.max(0, pad[1]);
  const pb = Math.max(0, pad[2]);
  const pl = Math.max(0, pad[3]);
  const innerW = Math.max(8, item.w - pl - pr);
  const innerH = Math.max(1, item.h - pt - pb);
  const content = layoutBlocksStatic(tb.blocks, innerW, depth);
  let top = pt;
  if (tb.vAlign === "center") top = pt + Math.max(0, (innerH - content.height) / 2);
  else if (tb.vAlign === "bottom") top = Math.max(pt, item.h - pb - content.height);
  item.bg = content.bg.map(it => shiftItem(it, pl, top));
  item.items = content.items.map(it => shiftItem(it, pl, top));
  return item;
}

function fragToItem(frag: Frag, x: number, lineTop: number, lineHeight: number, depth: number): LayoutItem {
  if (frag.kind === "text") {
    return makeTextItem(frag, frag.text, x, lineTop, frag.w, lineHeight, frag.link);
  }
  const iy = lineTop + Math.max(0, (lineHeight - frag.h) / 2);
  if (frag.kind === "textbox") {
    return makeTextBoxItem(frag.textbox, x, iy, depth + 1);
  }
  const item: LayoutImageItem = { kind: "image", x, y: iy, w: frag.w, h: frag.h };
  if (frag.asset) item.asset = frag.asset;
  if (frag.externalSrc) item.externalSrc = frag.externalSrc;
  if (frag.label) item.label = frag.label;
  if (frag.chart) item.chart = frag.chart;
  if (frag.diagram) item.diagram = frag.diagram;
  return item;
}

/* ============================ 浮动与绕排 ============================ */

interface FlowFloat {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  wrap: "none" | "square" | "tight" | "through" | "topAndBottom";
  wrapTop: number;
  wrapBottom: number;
  wrapLeft: number;
  wrapRight: number;
  behind: boolean;
}

interface FloatSpec {
  float: DocFloat;
  w: number;
  h: number;
  image?: { asset?: string; w: number; h: number; label?: string; externalSrc?: string };
  chart?: DocChart;
  diagram?: DocDiagram;
  textbox?: DocTextBox;
  vline?: DocVLine;
}

function collectParagraphFloats(p: DocParagraph): FloatSpec[] {
  const out: FloatSpec[] = [];
  for (const run of p.runs) {
    if (run.image && run.image.float) {
      out.push({
        float: run.image.float,
        w: Math.max(1, run.image.w),
        h: Math.max(1, run.image.h),
        image: {
          asset: run.image.asset,
          w: run.image.w,
          h: run.image.h,
          label: run.image.label,
          externalSrc: run.image.externalSrc
        }
      });
    }
    if (run.chart?.float) {
      out.push({
        float: run.chart.float,
        w: Math.max(1, run.chart.w),
        h: Math.max(1, run.chart.h),
        chart: run.chart
      });
    }
    if (run.diagram?.float) {
      out.push({
        float: run.diagram.float,
        w: Math.max(1, run.diagram.w),
        h: Math.max(1, run.diagram.h),
        diagram: run.diagram
      });
    }
    if (run.textbox && run.textbox.float) {
      out.push({
        float: run.textbox.float,
        w: Math.max(1, run.textbox.w),
        h: Math.max(1, run.textbox.h),
        textbox: run.textbox
      });
    }
    if (run.vline) {
      out.push({
        float: run.vline.float,
        w: 0,
        h: 0,
        vline: run.vline
      });
    }
  }
  return out;
}

function placeFloat(flow: Flow, spec: FloatSpec, anchorTop: number): void {
  const fl = spec.float;
  const page = flow.pages[flow.pageIndex];
  const meta = flow.pageMeta[flow.pageIndex];
  if (!page || !meta) return;
  const w = spec.w;
  const h = spec.h;

  // 横向基准区
  const relH = fl.relativeH ?? "column";
  let hL = meta.contentLeft;
  let hR = meta.contentLeft + meta.contentWidth;
  if (relH === "page") {
    hL = 0;
    hR = flow.pageW;
  } else if (relH === "column") {
    hL = flow.contentLeft;
    hR = flow.contentLeft + flow.contentWidth;
  } else if (relH === "leftMargin") {
    hL = 0;
    hR = flow.marginLeft;
  } else if (relH === "rightMargin") {
    hL = flow.pageW - flow.marginRight;
    hR = flow.pageW;
  }
  let x: number;
  if (fl.alignH === "left") x = hL;
  else if (fl.alignH === "center") x = hL + (hR - hL - w) / 2;
  else if (fl.alignH === "right") x = hR - w;
  else x = hL + (fl.xPx ?? 0);

  // 纵向基准区
  const relV = fl.relativeV ?? "paragraph";
  let vT = anchorTop;
  let vB = flow.pageH - flow.marginBottom;
  if (relV === "page") {
    vT = 0;
    vB = flow.pageH;
  } else if (relV === "margin") {
    vT = flow.marginTop;
    vB = flow.pageH - flow.marginBottom;
  }
  let y: number;
  if (fl.alignV === "top") y = vT;
  else if (fl.alignV === "center") y = vT + (vB - vT - h) / 2;
  else if (fl.alignV === "bottom") y = vB - h;
  else y = vT + (fl.yPx ?? 0);

  if (spec.vline) {
    const vl = spec.vline;
    const lineItem: LayoutLineItem = {
      kind: "line",
      x1: x + vl.x1Px,
      y1: y + vl.y1Px,
      x2: x + vl.x2Px,
      y2: y + vl.y2Px,
      width: vl.widthPx,
      color: vl.color
    };
    if (!fl.behindDoc && fl.z !== undefined) lineItem.z = fl.z;
    if (fl.behindDoc) page.items.unshift(lineItem);
    else page.items.push(lineItem);
    flow.pageDirty = true;
    flow.pageHasContent = true;
    return;
  }

  // 绕排登记
  const wrap = fl.wrap ?? (fl.behindDoc ? "none" : "square");
  if (wrap !== "none" && !fl.behindDoc) {
    flow.floats.push({
      page: flow.pageIndex,
      x,
      y,
      w,
      h,
      wrap,
      wrapTop: Math.max(0, fl.wrapTopPx ?? 0),
      wrapBottom: Math.max(0, fl.wrapBottomPx ?? 0),
      wrapLeft: Math.max(0, fl.wrapLeftPx ?? 0),
      wrapRight: Math.max(0, fl.wrapRightPx ?? 0),
      behind: false
    });
  }

  // 输出项
  let item: LayoutItem;
  if (spec.textbox) {
    item = makeTextBoxItem(spec.textbox, x, y, 1, fl.behindDoc ? undefined : fl.z ?? 2);
  } else {
    const img: LayoutImageItem = { kind: "image", x, y, w, h };
    if (spec.image?.asset) img.asset = spec.image.asset;
    if (spec.image?.externalSrc) img.externalSrc = spec.image.externalSrc;
    if (spec.image?.label) img.label = spec.image.label;
    if (spec.chart) img.chart = spec.chart;
    if (spec.diagram) img.diagram = spec.diagram;
    if (!fl.behindDoc) img.z = fl.z ?? 2;
    item = img;
  }
  if (fl.behindDoc) page.items.unshift(item);
  else page.items.push(item);
  flow.pageDirty = true;
  flow.pageHasContent = true;
}

/** 生成绕排查询：返回当前页内避开浮动的最大空闲横向区间 */
function makeWrapQuery(flow: Flow): (y: number, h: number) => { left: number; right: number } {
  return (y, h) => {
    const meta = flow.pageMeta[flow.pageIndex];
    const left = meta?.contentLeft ?? flow.marginLeft;
    const right = left + (meta?.contentWidth ?? flow.contentWidth);
    const obstacles = flow.floats.filter(f => f.page === flow.pageIndex && !f.behind && f.wrap !== "none");
    if (obstacles.length === 0) return { left, right };
    const bands: Array<[number, number]> = [];
    for (const f of obstacles) {
      const top = f.y - f.wrapTop;
      const bottom = f.y + f.h + f.wrapBottom;
      if (y + h <= top || y >= bottom) continue;
      if (f.wrap === "topAndBottom") bands.push([-Infinity, Infinity]);
      else bands.push([f.x - f.wrapLeft, f.x + f.w + f.wrapRight]);
    }
    if (bands.length === 0) return { left, right };
    const overlaps = bands.some(([a, b]) => a <= left && b >= right);
    if (overlaps) {
      // 整行被避开（topAndBottom 或浮动横跨版心）：把左右可排区取空 → 返回一个极小区间
      return { left: right - 24, right };
    }
    bands.sort((a, b) => a[0] - b[0]);
    let best: { left: number; right: number } | null = null;
    let cursor = left;
    const consider = (a: number, b: number): void => {
      const l = Math.max(left, a);
      const r = Math.min(right, b);
      if (r - l > (best ? best.right - best.left : 0)) best = { left: l, right: r };
    };
    for (const [fl, fr] of bands) {
      if (fr <= cursor) continue;
      if (fl > cursor) consider(cursor, Math.min(fl, right));
      cursor = Math.max(cursor, fr);
      if (cursor >= right) break;
    }
    if (cursor < right) consider(cursor, right);
    return best ?? { left, right };
  };
}

/* ============================ 流式分页（多节 / 分栏 / 脚注预留） ============================ */

interface PageMeta {
  sectionIndex: number;
  firstOfSection: boolean;
  contentLeft: number;
  contentWidth: number;
  contentTop: number;
  contentBottom: number;
  columns: DocColumns;
}

interface Flow {
  doc: DocDocument;
  sections: DocSection[];
  reserves: Map<number, number>;
  pages: PageLayout[];
  pageMeta: PageMeta[];
  notes: PageNoteRef[][];
  noteSeen: Set<string>;
  pageIndex: number;
  y: number;
  contentTop: number;
  contentBottom: number;
  contentLeft: number;
  contentWidth: number;
  pageW: number;
  pageH: number;
  marginTop: number;
  marginRight: number;
  marginBottom: number;
  marginLeft: number;
  sectionIndex: number;
  columns: DocColumns;
  colIndex: number;
  pageDirty: boolean;
  pageHasContent: boolean;
  floats: FlowFloat[];
  /** 上一段待折叠的段后距（px）：与下一段段前距取 max，遇分页/表格/新节时结算或清零 */
  pendingAfter: number;
}

function normalizeSections(doc: DocDocument): DocSection[] {
  if (doc.sections && doc.sections.length > 0) return doc.sections;
  return [
    {
      pageWidthPx: doc.pageWidthPx,
      pageHeightPx: doc.pageHeightPx,
      marginTopPx: doc.marginTopPx,
      marginRightPx: doc.marginRightPx,
      marginBottomPx: doc.marginBottomPx,
      marginLeftPx: doc.marginLeftPx,
      headerDefault: doc.header,
      footerDefault: doc.footer
    }
  ];
}

function normalizeColumns(cols: DocColumns | undefined): DocColumns {
  if (!cols || !cols.num || cols.num <= 1) return { num: 1 };
  const num = Math.min(12, Math.floor(cols.num));
  const out: DocColumns = { num, spacePx: Math.max(0, cols.spacePx ?? 24) };
  if (cols.sep) out.sep = true;
  if (cols.widthsPx && cols.widthsPx.length === num) out.widthsPx = cols.widthsPx.slice();
  return out;
}

function columnRectsOf(contentLeft: number, contentWidth: number, cols: DocColumns): Array<{ left: number; width: number }> {
  const n = Math.max(1, cols.num);
  if (n === 1) return [{ left: contentLeft, width: contentWidth }];
  const gap = Math.max(0, cols.spacePx ?? 24);
  const avail = Math.max(12, contentWidth - gap * (n - 1));
  let ws: number[];
  if (cols.widthsPx && cols.widthsPx.length === n) {
    const tot = cols.widthsPx.reduce((a, b) => a + Math.max(1, b), 0);
    ws = cols.widthsPx.map(w => (Math.max(1, w) / tot) * avail);
  } else {
    ws = new Array<number>(n).fill(avail / n);
  }
  const out: Array<{ left: number; width: number }> = [];
  let x = contentLeft;
  for (let i = 0; i < n; i++) {
    out.push({ left: x, width: ws[i] });
    x += ws[i] + gap;
  }
  return out;
}

function applyColumn(flow: Flow, i: number): void {
  const totalW = Math.max(60, flow.pageW - flow.marginLeft - flow.marginRight);
  const rects = columnRectsOf(flow.marginLeft, totalW, flow.columns);
  const idx = Math.max(0, Math.min(i, rects.length - 1));
  flow.colIndex = idx;
  flow.contentLeft = rects[idx].left;
  flow.contentWidth = rects[idx].width;
}

function refreshBottom(flow: Flow): void {
  const reserve = flow.reserves.get(flow.pageIndex) ?? 0;
  const raw = flow.pageH - flow.marginBottom;
  flow.contentBottom = Math.max(flow.contentTop + 40, raw - reserve);
}

function applySection(flow: Flow, idx: number, keepY = false): void {
  const clamped = Math.max(0, Math.min(idx, flow.sections.length - 1));
  const sec = flow.sections[clamped];
  flow.sectionIndex = clamped;
  flow.pageW = sec.pageWidthPx;
  flow.pageH = sec.pageHeightPx;
  flow.marginTop = sec.marginTopPx;
  flow.marginRight = sec.marginRightPx;
  flow.marginBottom = sec.marginBottomPx;
  flow.marginLeft = sec.marginLeftPx;
  flow.columns = normalizeColumns(sec.columns);
  flow.contentTop = flow.marginTop;
  flow.colIndex = 0;
  applyColumn(flow, 0);
  if (!keepY) {
    flow.y = flow.contentTop;
    flow.pageDirty = false;
    flow.pendingAfter = 0;
  }
  refreshBottom(flow);
}

function pushPage(flow: Flow, firstOfSection: boolean): void {
  flow.pages.push({
    bg: [],
    items: [],
    widthPx: flow.pageW,
    heightPx: flow.pageH
  });
  flow.pageIndex = flow.pages.length - 1;
  flow.pageMeta.push({
    sectionIndex: flow.sectionIndex,
    firstOfSection,
    contentLeft: flow.marginLeft,
    contentWidth: Math.max(60, flow.pageW - flow.marginLeft - flow.marginRight),
    contentTop: flow.marginTop,
    contentBottom: Math.max(flow.marginTop + 40, flow.pageH - flow.marginBottom),
    columns: flow.columns
  });
  flow.notes.push([]);
  flow.floats = [];
  flow.colIndex = 0;
  applyColumn(flow, 0);
  flow.y = flow.contentTop;
  flow.pageDirty = false;
  flow.pageHasContent = false;
  flow.pendingAfter = 0;
  refreshBottom(flow);
}

function updateCurrentEmptyPage(flow: Flow, firstOfSection: boolean): void {
  const pi = flow.pageIndex;
  const page = flow.pages[pi];
  if (!page) return;
  page.widthPx = flow.pageW;
  page.heightPx = flow.pageH;
  flow.pageMeta[pi] = {
    sectionIndex: flow.sectionIndex,
    firstOfSection,
    contentLeft: flow.marginLeft,
    contentWidth: Math.max(60, flow.pageW - flow.marginLeft - flow.marginRight),
    contentTop: flow.marginTop,
    contentBottom: Math.max(flow.marginTop + 40, flow.pageH - flow.marginBottom),
    columns: flow.columns
  };
  flow.y = flow.contentTop;
  flow.colIndex = 0;
  applyColumn(flow, 0);
  flow.pendingAfter = 0;
  refreshBottom(flow);
}

function createFlow(doc: DocDocument, sections: DocSection[], reserves: Map<number, number>): Flow {
  const flow: Flow = {
    doc,
    sections,
    reserves,
    pages: [],
    pageMeta: [],
    notes: [],
    noteSeen: new Set<string>(),
    pageIndex: 0,
    y: 0,
    contentTop: 0,
    contentBottom: 0,
    contentLeft: 0,
    contentWidth: 0,
    pageW: 0,
    pageH: 0,
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    sectionIndex: 0,
    columns: { num: 1 },
    colIndex: 0,
    pageDirty: false,
    pageHasContent: false,
    floats: [],
    pendingAfter: 0
  };
  applySection(flow, 0);
  pushPage(flow, true);
  return flow;
}

function markPageUsed(flow: Flow): void {
  flow.pageDirty = true;
  flow.pageHasContent = true;
}

function flowNewPage(flow: Flow): void {
  if (!flow.pageHasContent) {
    flow.colIndex = 0;
    applyColumn(flow, 0);
    flow.y = flow.contentTop;
    flow.pageDirty = false;
    flow.pendingAfter = 0;
    return;
  }
  pushPage(flow, false);
}

/** 当前栏放不下时：优先换到下一栏，否则换页 */
function flowBreak(flow: Flow): void {
  if (flow.colIndex + 1 < flow.columns.num) {
    applyColumn(flow, flow.colIndex + 1);
    flow.y = flow.contentTop;
    flow.pageDirty = false;
    flow.pendingAfter = 0;
    return;
  }
  flowNewPage(flow);
}

function flowEnsure(flow: Flow, h: number): void {
  if (flow.pageDirty && flow.y + h > flow.contentBottom + 0.5) flowBreak(flow);
}

function switchSection(flow: Flow, idx: number): void {
  const target = Math.max(0, Math.min(idx, flow.sections.length - 1));
  if (target === flow.sectionIndex) return;
  const sec = flow.sections[target];
  const type = sec.type ?? "nextPage";

  if (type === "continuous") {
    if (flow.pageHasContent) {
      const prevY = flow.y;
      applySection(flow, target, true);
      flow.y = Math.min(Math.max(prevY, flow.contentTop), flow.contentBottom);
      return;
    }
    applySection(flow, target);
    updateCurrentEmptyPage(flow, false);
    return;
  }

  const isEmpty = !flow.pageHasContent;
  if (type === "nextPage") {
    applySection(flow, target);
    if (isEmpty) updateCurrentEmptyPage(flow, true);
    else pushPage(flow, true);
    return;
  }

  // evenPage / oddPage：补空白页让新节首页落在正确奇偶页
  const wantEven = type === "evenPage";
  if (isEmpty) {
    const fits = wantEven ? flow.pages.length % 2 === 0 : flow.pages.length % 2 === 1;
    applySection(flow, target);
    if (fits) {
      updateCurrentEmptyPage(flow, true);
      return;
    }
    pushPage(flow, true);
    return;
  }
  const firstNo = flow.pages.length + 1;
  const fits = wantEven ? firstNo % 2 === 0 : firstNo % 2 === 1;
  applySection(flow, target);
  if (!fits) pushPage(flow, false);
  pushPage(flow, true);
}

function recordPageNote(flow: Flow, note: NoteRef, label: string): void {
  const key = noteKeyOf(note);
  if (flow.noteSeen.has(key)) return;
  flow.noteSeen.add(key);
  const arr = flow.notes[flow.pageIndex];
  if (arr) arr.push({ key, label });
}

function emitParagraph(flow: Flow, p: DocParagraph): void {
  const boxWidth = flow.contentWidth;
  const boxX = flow.contentLeft;

  if (p.pageBreakBefore) flowNewPage(flow);
  const spaceBefore = ptToPx(p.spaceBeforePt ?? 0);
  const spaceAfter = ptToPx(p.spaceAfterPt ?? 0);
  // 相邻段间距折叠：上一段段后距与本段段前距取 max（Word 行为）
  const gapBefore = Math.max(spaceBefore, flow.pendingAfter);
  flow.pendingAfter = 0;
  const multVal = p.lineSpacing !== undefined && p.lineSpacing > 0 ? p.lineSpacing : 1;
  const estLineH =
    p.lineSpacingPt !== undefined
      ? Math.max(2, ptToPx(p.lineSpacingPt))
      : Math.max(2, ptToPx(p.defaultSizePt ?? 10.5) * LINE_HEIGHT_RATIO * multVal);
  if (gapBefore > 0 && flow.pageDirty) {
    if (flow.y + gapBefore + estLineH > flow.contentBottom + 0.5) flowNewPage(flow);
    else flow.y += gapBefore;
  }

  // 浮动元素（锚定在段首）
  const floats = collectParagraphFloats(p);
  if (floats.length > 0) {
    const anchorTop = flow.y;
    for (const f of floats) placeFloat(flow, f, anchorTop);
  }

  const wrap: LayoutWrapOpts | undefined =
    flow.floats.length > 0
      ? { boxX, yStart: flow.y, query: makeWrapQuery(flow) }
      : undefined;
  const geo = layoutParagraphLines(p, boxWidth, wrap, 0);

  const startPage = flow.pageIndex;
  const startY = flow.y;
  let bulletDrawn = false;
  let lastPage = flow.pageIndex;

  for (const line of geo.lines) {
    if (line.pageBreak) {
      flowNewPage(flow);
      continue;
    }
    if (line.columnBreak) {
      flowBreak(flow);
      continue;
    }
    flowEnsure(flow, line.height);
    const lineTop = flow.y;
    const lineBoxX = flow.contentLeft; // 换栏后左边界随栏变化
    const page = flow.pages[flow.pageIndex];
    if (!bulletDrawn && geo.bullet) {
      page.items.push(
        makeTextItem(geo.bullet.style, geo.bullet.text, lineBoxX + geo.bullet.x, lineTop, geo.bullet.width, line.height)
      );
      bulletDrawn = true;
    }
    for (const frag of line.fragments) {
      if (frag.kind === "text" && frag.note) recordPageNote(flow, frag.note, frag.text);
      page.items.push(fragToItem(frag, lineBoxX + frag.x, lineTop, line.height, 0));
    }
    flow.y += line.height;
    lastPage = flow.pageIndex;
    if (line.fragments.length > 0 || geo.bullet) markPageUsed(flow);
  }
  // 空段落也要标记页面已被占用
  if (!flow.pageDirty && flow.y > flow.contentTop) markPageUsed(flow);

  // 段落底纹（跨页按页截断）
  if (p.shading) {
    const x = boxX + Math.max(0, p.marginLeftPx ?? 0);
    const w = Math.max(0, boxWidth - Math.max(0, p.marginLeftPx ?? 0) - Math.max(0, p.marginRightPx ?? 0));
    if (lastPage === startPage) {
      const h = flow.y - startY;
      if (h > 0) flow.pages[startPage].bg.push({ kind: "rect", x, y: startY, w, h, fill: p.shading });
    } else {
      const h0 = flow.contentBottom - startY;
      if (h0 > 0) flow.pages[startPage].bg.push({ kind: "rect", x, y: startY, w, h: h0, fill: p.shading });
      for (let pi = startPage + 1; pi < lastPage; pi++) {
        const meta = flow.pageMeta[pi];
        const top = meta?.contentTop ?? flow.contentTop;
        const bot = meta?.contentBottom ?? flow.contentBottom;
        flow.pages[pi].bg.push({ kind: "rect", x, y: top, w, h: Math.max(0, bot - top), fill: p.shading });
      }
      const h1 = flow.y - flow.contentTop;
      if (h1 > 0) flow.pages[lastPage].bg.push({ kind: "rect", x, y: flow.contentTop, w, h: h1, fill: p.shading });
    }
  }
  // 段落四边框（上/下/左/右；跨页时上下分别落在首尾页）
  drawParagraphBorders(
    flow.pages,
    lastPage === startPage ? [lastPage] : [startPage, lastPage],
    boxX + Math.max(0, p.marginLeftPx ?? 0),
    startY,
    flow.y,
    Math.max(0, boxWidth - Math.max(0, p.marginLeftPx ?? 0) - Math.max(0, p.marginRightPx ?? 0)),
    p
  );
  flow.pendingAfter = spaceAfter;
}

/** 段落边框：在页面元素上绘制上/下/左/右四条边框，宽度为 0 的跳过；跨页段落只画上下 */
function drawParagraphBorders(
  pages: Array<{ items: LayoutItem[] }>,
  pageIdxs: number[],
  x: number,
  y0: number,
  y1: number,
  w: number,
  p: DocParagraph
): void {
  const firstPage = pages[pageIdxs[0]];
  const lastPage = pages[pageIdxs[pageIdxs.length - 1]];
  if (!firstPage || !lastPage) return;
  const push = (
    page: { items: LayoutItem[] } | undefined,
    bd: DocBorder | undefined,
    bx: number,
    by: number,
    bw: number,
    bh: number
  ): void => {
    if (!page || !bd || !(bd.widthPx > 0)) return;
    page.items.push({ kind: "rect", x: bx, y: by, w: bw, h: bh, fill: bd.color });
  };
  const t = p.borderTop;
  if (t && t.widthPx > 0) push(firstPage, t, x, y0, w, t.widthPx);
  const b = p.borderBottom;
  if (b && b.widthPx > 0) push(lastPage, b, x, y1 - b.widthPx, w, b.widthPx);
  if (pageIdxs.length === 1) {
    const l = p.borderLeft;
    if (l && l.widthPx > 0) push(lastPage, l, x, y0, l.widthPx, Math.max(0, y1 - y0));
    const r = p.borderRight;
    if (r && r.widthPx > 0) push(lastPage, r, x + w - r.widthPx, y0, r.widthPx, Math.max(0, y1 - y0));
  }
}

/* ============================ 表格 ============================ */

function shiftItem<T extends LayoutItem>(it: T, dx: number, dy: number): T {
  if (it.kind === "line") {
    return { ...it, x1: it.x1 + dx, y1: it.y1 + dy, x2: it.x2 + dx, y2: it.y2 + dy };
  }
  return { ...it, x: it.x + dx, y: it.y + dy } as T;
}

function emitTable(flow: Flow, table: DocTable): void {
  const rows = table.rows;
  if (rows.length === 0) return;
  // 表格无段前距，结算上一段的段后距
  if (flow.pendingAfter > 0) {
    flow.y += flow.pendingAfter;
    flow.pendingAfter = 0;
  }
  const maxW = flow.contentWidth;

  let cols = table.colWidthsPx.length ? table.colWidthsPx.slice() : [maxW];
  let total = cols.reduce((a, b) => a + b, 0);
  if (total <= 0) {
    cols = [maxW];
    total = maxW;
  }
  if (total > maxW + 0.5) {
    const k = maxW / total;
    cols = cols.map(c => c * k);
    total = maxW;
  }
  const nCols = cols.length;
  const defaultMargin = table.cellMarginPx ?? 7.2;

  const colX: number[] = [0];
  for (const c of cols) colX.push(colX[colX.length - 1] + c);

  interface CellInfo {
    cell: DocTableCell;
    row: number;
    col: number;
    span: number;
    rspan: number;
    w: number;
    h: number;
    marginL: number;
    marginR: number;
    marginT: number;
    marginB: number;
    content: { items: LayoutItem[]; bg: LayoutRectItem[]; height: number };
  }

  const infos: CellInfo[] = [];
  const rowH: number[] = rows.map(r => r.heightPx ?? 0);
  const occ: (CellInfo | undefined)[][] = rows.map(() => new Array<CellInfo | undefined>(nCols).fill(undefined));

  for (let r = 0; r < rows.length; r++) {
    let col = 0;
    for (const cell of rows[r].cells) {
      const span = Math.min(Math.max(1, cell.colSpan || 1), Math.max(1, nCols - col));
      if (cell.covered) {
        col += span;
        continue;
      }
      const mL = cell.marginLeftPx ?? defaultMargin;
      const mR = cell.marginRightPx ?? defaultMargin;
      const mT = cell.marginTopPx ?? defaultMargin;
      const mB = cell.marginBottomPx ?? defaultMargin;
      const w = colX[Math.min(nCols, col + span)] - colX[col];
      const innerW = Math.max(8, w - mL - mR);
      const content = layoutBlocksStatic(cell.blocks, innerW);
      const rspan = Math.max(1, cell.rowSpan || 1);
      const info: CellInfo = {
        cell,
        row: r,
        col,
        span,
        rspan,
        w,
        h: mT + content.height + mB,
        marginL: mL,
        marginR: mR,
        marginT: mT,
        marginB: mB,
        content
      };
      infos.push(info);
      for (let rr = r; rr < Math.min(rows.length, r + rspan); rr++) {
        for (let k = 0; k < span; k++) occ[rr][col + k] = info;
      }
      rowH[r] = Math.max(rowH[r], info.h);
      col += span;
    }
  }

  // 跨行合并内容高超出时向最后一行补偿
  for (const info of infos) {
    if (info.rspan > 1) {
      const last = Math.min(rows.length - 1, info.row + info.rspan - 1);
      let totalH = 0;
      for (let rr = info.row; rr <= last; rr++) totalH += rowH[rr];
      if (info.h > totalH) rowH[last] += info.h - totalH;
    }
  }

  // 表格水平对齐偏移（实际左起点随当前栏的左边界变化）
  let alignOffset = 0;
  if (table.align === "center") alignOffset = Math.max(0, (maxW - total) / 2);
  else if (table.align === "right") alignOffset = Math.max(0, maxW - total);

  const rowTopRel: number[] = [];
  {
    let acc = 0;
    for (let r = 0; r < rows.length; r++) {
      rowTopRel.push(acc);
      acc += rowH[r];
    }
  }

  // 分页：整行放置（跨行合并组不拆页）
  const rowPage: number[] = new Array(rows.length);
  const rowY: number[] = new Array(rows.length);
  const rowX: number[] = new Array(rows.length);
  {
    let r = 0;
    while (r < rows.length) {
      let end = r;
      for (let c = 0; c < nCols; c++) {
        const info = occ[r][c];
        if (info && info.row === r && info.rspan > 1) {
          end = Math.max(end, Math.min(rows.length - 1, info.row + info.rspan - 1));
        }
      }
      const needH = rowTopRel[end] + rowH[end] - rowTopRel[r];
      if (flow.pageDirty && flow.y + needH > flow.contentBottom + 0.5) {
        if (flow.colIndex + 1 < flow.columns.num) {
          applyColumn(flow, flow.colIndex + 1);
          flow.y = flow.contentTop;
          flow.pageDirty = false;
        } else {
          flowNewPage(flow);
        }
      }
      for (let rr = r; rr <= end; rr++) {
        rowPage[rr] = flow.pageIndex;
        rowY[rr] = flow.y;
        rowX[rr] = flow.contentLeft + alignOffset;
        flow.y += rowH[rr];
        markPageUsed(flow);
      }
      r = end + 1;
    }
  }

  // 写入单元格
  for (const info of infos) {
    const r = info.row;
    const page = flow.pages[rowPage[r]];
    const x = rowX[r] + colX[info.col];
    const yTop = rowY[r];
    const lastRow = Math.min(rows.length - 1, r + info.rspan - 1);
    let h = 0;
    for (let rr = r; rr <= lastRow; rr++) h += rowH[rr];
    if (info.cell.fill) {
      page.bg.push({ kind: "rect", x, y: yTop, w: info.w, h, fill: info.cell.fill });
    }
    let contentTop = info.marginT;
    const availInner = h - info.marginT - info.marginB;
    if (info.cell.vAlign === "center") {
      contentTop = info.marginT + Math.max(0, (availInner - info.content.height) / 2);
    } else if (info.cell.vAlign === "bottom") {
      contentTop = Math.max(info.marginT, h - info.marginB - info.content.height);
    }
    const ox = x + info.marginL;
    const oy = yTop + contentTop;
    for (const bgItem of info.content.bg) page.bg.push(shiftItem(bgItem, ox, oy));
    for (const item of info.content.items) page.items.push(shiftItem(item, ox, oy));
  }

  // 边框线
  const b = table.borders;
  if (b) {
    const drawH = (pi: number, x: number, y: number, w: number, bd: DocBorder): void => {
      flow.pages[pi].items.push({ kind: "rect", x, y: y - bd.widthPx / 2, w, h: bd.widthPx, fill: bd.color });
    };
    const drawV = (pi: number, x: number, y: number, h: number, bd: DocBorder): void => {
      flow.pages[pi].items.push({ kind: "rect", x: x - bd.widthPx / 2, y, w: bd.widthPx, h, fill: bd.color });
    };
    if (b.top) drawH(rowPage[0], rowX[0], rowY[0], total, b.top);
    for (let r = 0; r < rows.length; r++) {
      const pi = rowPage[r];
      const rx = rowX[r];
      const bottomY = rowY[r] + rowH[r];
      const nextSamePage = r + 1 < rows.length && rowPage[r + 1] === pi && Math.abs(rowY[r + 1] - bottomY) < 0.5;
      if (r + 1 === rows.length) {
        if (b.bottom) drawH(pi, rx, bottomY, total, b.bottom);
      } else if (nextSamePage) {
        if (b.insideH) {
          let segStart = -1;
          for (let j = 0; j <= nCols; j++) {
            const diff = j < nCols && occ[r][j] !== occ[r + 1][j];
            if (diff && segStart < 0) segStart = j;
            if (!diff && segStart >= 0) {
              drawH(pi, rx + colX[segStart], bottomY, colX[j] - colX[segStart], b.insideH);
              segStart = -1;
            }
          }
        }
      } else if (b.insideH) {
        drawH(pi, rx, bottomY, total, b.insideH);
      }
      if (b.insideV) {
        for (let j = 0; j < nCols - 1; j++) {
          if (occ[r][j] !== occ[r][j + 1]) {
            drawV(pi, rx + colX[j + 1], rowY[r], rowH[r], b.insideV);
          }
        }
      }
      if (b.left) drawV(pi, rx, rowY[r], rowH[r], b.left);
      if (b.right) drawV(pi, rx + total, rowY[r], rowH[r], b.right);
    }
  }

  // 单元格逐格边框（tcBorders）与对角线：同坐标边合并取最粗者
  interface EdgeRec {
    kind: "h" | "v" | "d";
    page: number;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    bd: DocBorder;
  }
  const edges = new Map<string, EdgeRec>();
  const putEdge = (
    kind: "h" | "v" | "d",
    page: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    bd: DocBorder
  ): void => {
    if (!(bd.widthPx > 0)) return;
    let key: string;
    let rec: EdgeRec;
    const r2 = (v: number): number => Math.round(v * 2);
    if (kind === "h") {
      const ax = Math.min(x1, x2);
      const bx = Math.max(x1, x2);
      key = `h|${page}|${r2(ax)}|${r2(y1)}|${r2(bx)}`;
      rec = { kind, page, x1: ax, y1, x2: bx, y2: y1, bd };
    } else if (kind === "v") {
      const ay = Math.min(y1, y2);
      const by = Math.max(y1, y2);
      key = `v|${page}|${r2(x1)}|${r2(ay)}|${r2(by)}`;
      rec = { kind, page, x1, y1: ay, x2: x1, y2: by, bd };
    } else {
      const rev = x1 > x2;
      const ax = rev ? x2 : x1;
      const ay = rev ? y2 : y1;
      const bx = rev ? x1 : x2;
      const by = rev ? y1 : y2;
      key = `d|${page}|${r2(ax)}|${r2(ay)}|${r2(bx)}|${r2(by)}`;
      rec = { kind, page, x1: ax, y1: ay, x2: bx, y2: by, bd };
    }
    const prev = edges.get(key);
    if (!prev || bd.widthPx > prev.bd.widthPx) edges.set(key, rec);
  };
  for (const info of infos) {
    const cbs = info.cell.borders;
    if (!cbs) continue;
    const r = info.row;
    const lastRow = Math.min(rows.length - 1, r + info.rspan - 1);
    let h = 0;
    for (let rr = r; rr <= lastRow; rr++) h += rowH[rr];
    const pi = rowPage[r];
    const x = rowX[r] + colX[info.col];
    const yTop = rowY[r];
    const w = info.w;
    if (cbs.top) putEdge("h", pi, x, yTop, x + w, yTop, cbs.top);
    if (cbs.bottom) putEdge("h", pi, x, yTop + h, x + w, yTop + h, cbs.bottom);
    if (cbs.left) putEdge("v", pi, x, yTop, x, yTop + h, cbs.left);
    if (cbs.right) putEdge("v", pi, x + w, yTop, x + w, yTop + h, cbs.right);
    if (cbs.tl2br) putEdge("d", pi, x, yTop, x + w, yTop + h, cbs.tl2br);
    if (cbs.tr2bl) putEdge("d", pi, x + w, yTop, x, yTop + h, cbs.tr2bl);
  }
  for (const e of edges.values()) {
    const page = flow.pages[e.page];
    if (!page) continue;
    const wPx = e.bd.widthPx;
    if (e.kind === "h") {
      page.items.push({ kind: "rect", x: e.x1, y: e.y1 - wPx / 2, w: e.x2 - e.x1, h: wPx, fill: e.bd.color });
    } else if (e.kind === "v") {
      page.items.push({ kind: "rect", x: e.x1 - wPx / 2, y: e.y1, w: wPx, h: e.y2 - e.y1, fill: e.bd.color });
    } else {
      page.items.push({
        kind: "line",
        x1: e.x1,
        y1: e.y1,
        x2: e.x2,
        y2: e.y2,
        width: wPx,
        color: e.bd.color
      });
    }
  }
}

/* ============================ 静态区域排版（单元格 / 页眉页脚 / 文本框） ============================ */

function layoutParagraphStatic(
  p: DocParagraph,
  width: number,
  yStart: number,
  items: LayoutItem[],
  bg: LayoutRectItem[],
  depth = 0
): number {
  const geo = layoutParagraphLines(p, width, undefined, depth);
  let y = yStart;
  const startY = y;
  let bulletDrawn = false;
  for (const line of geo.lines) {
    if (line.pageBreak || line.columnBreak) continue;
    const lineTop = y;
    if (!bulletDrawn && geo.bullet) {
      items.push(makeTextItem(geo.bullet.style, geo.bullet.text, geo.bullet.x, lineTop, geo.bullet.width, line.height));
      bulletDrawn = true;
    }
    for (const frag of line.fragments) {
      items.push(fragToItem(frag, frag.x, lineTop, line.height, depth));
    }
    y += line.height;
  }
  if (p.shading) {
    bg.push({
      kind: "rect",
      x: 0,
      y: startY,
      w: width,
      h: Math.max(0, y - startY),
      fill: p.shading
    });
  }
  if (p.borderTop || p.borderBottom || p.borderLeft || p.borderRight) {
    const px = Math.max(0, p.marginLeftPx ?? 0);
    const pw = Math.max(0, width - px - Math.max(0, p.marginRightPx ?? 0));
    drawParagraphBorders([{ items }], [0], px, startY, y, pw, p);
  }
  return y;
}

/** 不分页的静态块排版：坐标相对区域左上角，高度为总占用高 */
function layoutBlocksStatic(
  blocks: DocBlock[],
  width: number,
  depth = 0
): { items: LayoutItem[]; bg: LayoutRectItem[]; height: number } {
  const items: LayoutItem[] = [];
  const bg: LayoutRectItem[] = [];
  let y = 0;
  let first = true;
  let pendingAfter = 0;
  for (const block of blocks) {
    if (block.kind === "paragraph") {
      const p = block;
      if (!first) y += Math.max(ptToPx(p.spaceBeforePt ?? 0), pendingAfter);
      pendingAfter = 0;
      // 静态区域不支持分页：忽略 pageBreakBefore
      y = layoutParagraphStatic(p, width, y, items, bg, depth);
      pendingAfter = ptToPx(p.spaceAfterPt ?? 0);
      first = false;
    } else if (block.kind === "pageBreak") {
      // 静态区域内忽略分页符
    }
    // 嵌套表格不递归（解析阶段已降级为占位段落）
  }
  return { items, bg, height: y + pendingAfter };
}

/* ============================ 脚注 / 尾注 ============================ */

function noteBlocksOf(doc: DocDocument, key: string): DocBlock[] | undefined {
  if (key.startsWith("e:")) return doc.endnotes?.[key.slice(2)]?.blocks;
  if (key.startsWith("f:")) return doc.footnotes?.[key.slice(2)]?.blocks;
  return doc.footnotes?.[key]?.blocks ?? doc.endnotes?.[key]?.blocks;
}

/** 脚注文本克隆：字号限制在小字号（≤9pt），首段前插入编号前缀 */
function prepareNoteBlocks(blocks: DocBlock[], prefix: string, prefixColor: string): DocBlock[] {
  let prefixed = false;
  return blocks.map(block => {
    if (block.kind !== "paragraph") return block;
    const runs: DocRun[] = block.runs.map(r => {
      const nr: DocRun = { ...r };
      if (nr.sizePt !== undefined) nr.sizePt = Math.min(nr.sizePt, 9);
      return nr;
    });
    if (!prefixed) {
      runs.unshift({ text: prefix, sizePt: 9, color: prefixColor });
      prefixed = true;
    }
    const np: DocParagraph = {
      ...block,
      runs,
      defaultSizePt: Math.min(block.defaultSizePt ?? 9, 9),
      spaceBeforePt: 0,
      spaceAfterPt: 1
    };
    return np;
  });
}

function buildNotesLayout(
  doc: DocDocument,
  refs: PageNoteRef[],
  width: number
): { items: LayoutItem[]; bg: LayoutRectItem[]; height: number } {
  const items: LayoutItem[] = [];
  const bg: LayoutRectItem[] = [];
  let y = 0;
  let n = 0;
  for (const ref of refs) {
    const blocks = noteBlocksOf(doc, ref.key);
    if (!blocks || blocks.length === 0) continue;
    n += 1;
    const prepared = prepareNoteBlocks(blocks, `${ref.label || String(n)}. `, "#000000");
    const res = layoutBlocksStatic(prepared, width);
    if (res.height <= 0) continue;
    for (const b of res.bg) bg.push(shiftItem(b, 0, y));
    for (const it of res.items) items.push(shiftItem(it, 0, y));
    y += res.height;
  }
  return { items, bg, height: y };
}

/* ============================ 页眉页脚 ============================ */

/** 克隆页眉页脚块并将 PAGE 域占位文本替换为当前页码 */
function substitutePageFields(blocks: DocBlock[], pageNo: number): DocBlock[] {
  let changed = false;
  const out = blocks.map(block => {
    if (block.kind !== "paragraph") return block;
    let runsChanged = false;
    const runs = block.runs.map(r => {
      if (!r.pageField) return r;
      runsChanged = true;
      changed = true;
      return { ...r, text: String(pageNo) };
    });
    return runsChanged ? { ...block, runs } : block;
  });
  return changed ? out : blocks;
}

function layoutHeaderFooter(
  hf: DocHeaderFooter,
  pageW: number,
  pageH: number,
  contentLeft: number,
  contentWidth: number,
  isHeader: boolean,
  pageNo: number
): { bg: LayoutRectItem[]; items: LayoutItem[] } {
  const width = Math.max(60, contentWidth);
  const res = layoutBlocksStatic(substitutePageFields(hf.blocks, pageNo), width);
  const dx = contentLeft;
  let dy: number;
  if (isHeader) {
    dy = hf.distancePx ?? 36;
  } else {
    dy = Math.max(0, pageH - (hf.distancePx ?? 36) - res.height);
  }
  return {
    bg: res.bg.map(it => shiftItem(it, dx, dy)),
    items: res.items.map(it => shiftItem(it, dx, dy))
  };
}

/* ============================ 页面装饰（分栏线 / 脚注区 / 页眉页脚） ============================ */

function decoratePages(flow: Flow, doc: DocDocument, sections: DocSection[]): void {
  const pageCount = flow.pages.length;
  for (let pi = 0; pi < pageCount; pi++) {
    const page = flow.pages[pi];
    const meta = flow.pageMeta[pi];
    if (!meta) continue;
    const pageW = page.widthPx ?? flow.pageW;
    const pageH = page.heightPx ?? flow.pageH;
    page.contentTopPx = Math.max(0, Math.min(pageH, meta.contentTop));
    page.contentBottomPx = Math.max(page.contentTopPx, Math.min(pageH, meta.contentBottom));

    // 分栏分隔线
    if (meta.columns.num > 1 && meta.columns.sep) {
      const rects = columnRectsOf(meta.contentLeft, meta.contentWidth, meta.columns);
      const gap = meta.columns.spacePx ?? 24;
      for (let ci = 1; ci < rects.length; ci++) {
        const x = rects[ci].left - gap / 2;
        page.items.push({
          kind: "rect",
          x,
          y: meta.contentTop,
          w: 0.75,
          h: Math.max(0, meta.contentBottom - meta.contentTop),
          fill: "#a0a0a0"
        });
      }
    }

    // 脚注 / 尾注区（页底）
    const ids = flow.notes[pi];
    if (ids && ids.length > 0) {
      const notes = buildNotesLayout(doc, ids, meta.contentWidth);
      if (notes.height > 0) {
        const yTop = meta.contentBottom - notes.height;
        page.items.push({
          kind: "rect",
          x: meta.contentLeft,
          y: yTop - 5,
          w: Math.min(meta.contentWidth * 0.33, 180),
          h: 0.75,
          fill: "#7f7f7f"
        });
        for (const b of notes.bg) page.bg.push(shiftItem(b, meta.contentLeft, yTop));
        for (const it of notes.items) page.items.push(shiftItem(it, meta.contentLeft, yTop));
      }
    }

    // 页眉 / 页脚（按节、首页、奇偶页）
    const sec = sections[Math.min(meta.sectionIndex, sections.length - 1)];
    if (!sec) continue;
    const pageNo = pi + 1;
    const isFirstPage = meta.firstOfSection && !!sec.titlePg;
    const isEven = pageNo % 2 === 0;
    const pick = (kind: "h" | "f"): DocHeaderFooter | undefined => {
      if (kind === "h") {
        if (isFirstPage && sec.headerFirst) return sec.headerFirst;
        if (isEven && sec.facingPages && sec.headerEven) return sec.headerEven;
        return sec.headerDefault;
      }
      if (isFirstPage && sec.footerFirst) return sec.footerFirst;
      if (isEven && sec.facingPages && sec.footerEven) return sec.footerEven;
      return sec.footerDefault;
    };
    const preBg: LayoutRectItem[] = [];
    const preItems: LayoutItem[] = [];
    const header = pick("h");
    if (header) {
      const hf = layoutHeaderFooter(header, pageW, pageH, meta.contentLeft, meta.contentWidth, true, pageNo);
      preBg.push(...hf.bg);
      preItems.push(...hf.items);
    }
    const footer = pick("f");
    if (footer) {
      const hf = layoutHeaderFooter(footer, pageW, pageH, meta.contentLeft, meta.contentWidth, false, pageNo);
      preBg.push(...hf.bg);
      preItems.push(...hf.items);
    }
    if (preBg.length > 0) page.bg.unshift(...preBg);
    if (preItems.length > 0) page.items.unshift(...preItems);
  }
}

/* ============================ 入口 ============================ */

function mapsEqual(a: Map<number, number>, b: Map<number, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    const bv = b.get(k);
    if (bv === undefined || Math.abs(bv - v) > 0.5) return false;
  }
  return true;
}

function runLayout(doc: DocDocument, sections: DocSection[], reserves: Map<number, number>): Flow {
  const flow = createFlow(doc, sections, reserves);
  for (const block of doc.blocks) {
    const si = block.sectionIndex ?? 0;
    if (si !== flow.sectionIndex) switchSection(flow, si);
    if (block.kind === "paragraph") emitParagraph(flow, block);
    else if (block.kind === "table") emitTable(flow, block);
    else if (block.kind === "pageBreak") flowNewPage(flow);
  }
  // 清理尾部空白页（文末分页符 / 分节符不产生额外空白页）
  while (flow.pages.length > 1) {
    const last = flow.pages[flow.pages.length - 1];
    if (last.items.length === 0 && last.bg.length === 0) {
      flow.pages.pop();
      flow.pageMeta.pop();
      flow.notes.pop();
      flow.pageIndex = flow.pages.length - 1;
    } else break;
  }
  return flow;
}

export function layoutDocument(doc: DocDocument): WordLayoutResult {
  const sections = normalizeSections(doc);
  let reserves = new Map<number, number>();
  let flow = runLayout(doc, sections, reserves);

  // 脚注区高度回填迭代（至多 4 轮，稳定即停）
  for (let iter = 0; iter < 4; iter++) {
    const next = new Map<number, number>();
    for (let pi = 0; pi < flow.pages.length; pi++) {
      const ids = flow.notes[pi];
      if (!ids || ids.length === 0) continue;
      const meta = flow.pageMeta[pi];
      const width = meta?.contentWidth ?? Math.max(60, doc.pageWidthPx - doc.marginLeftPx - doc.marginRightPx);
      const h = buildNotesLayout(doc, ids, width).height;
      if (h > 0) next.set(pi, h + NOTE_SEP_GAP);
    }
    if (mapsEqual(next, reserves)) break;
    reserves = next;
    flow = runLayout(doc, sections, reserves);
  }

  decoratePages(flow, doc, sections);

  const first = flow.pages[0];
  return {
    pages: flow.pages,
    pageWidthPx: first?.widthPx ?? doc.pageWidthPx,
    pageHeightPx: first?.heightPx ?? doc.pageHeightPx
  };
}
