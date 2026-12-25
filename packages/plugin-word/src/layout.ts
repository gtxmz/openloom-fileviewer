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
  DocParaFrame,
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
  /** 该标点已挤压的宽度（px） */
  compressPx?: number;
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
  /** 由手动换行（Shift+Enter / w:br）终止：Word 不对此类行做两端对齐拉伸 */
  softBreak?: boolean;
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

/** 表意文字（汉字/假名/谚文），不含标点与全角符号：Word 自动中西文间距只作用于表意文字与西文字母/数字之间 */
function isIdeograph(ch: string): boolean {
  const cp = ch.codePointAt(0);
  if (cp === undefined) return false;
  return (
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x3040 && cp <= 0x30ff) ||
    (cp >= 0xac00 && cp <= 0xd7af)
  );
}

function isLatinAlnum(ch: string): boolean {
  const cp = ch.codePointAt(0);
  if (cp === undefined) return false;
  return (cp >= 0x30 && cp <= 0x39) || (cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a);
}

/** Word 默认开启“自动调整中文与西文/数字的间距”：相邻处补约 1/8 em 间隙 */
const AUTO_SPACE_EM = 0.125;

/** 避头尾：不能出现在行首的标点 */
const NO_LINE_START = "，。、；：？！）〕］｝〉》」』】〙〗〟’”｠»·…—～,.:;?!)]%";
/** 避头尾：不能停留在行尾的标点（左括号/左引号等） */
const NO_LINE_END = "（〔［｛〈《「『【〘〖〝‘“｟«([{";

/* ============================ 样式生成 ============================ */

const GENERIC_FAMILIES = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui)$/;

/**
 * 中英混排 run 的 CSS 字体栈：西文字体在前、东亚字体在后，由浏览器按字符回退。
 * 使数字/字母/半角空格按西文字体渲染、汉字按东亚字体渲染（贴合 Word 的 ascii/eastAsia 分工），
 * 同时剔除西文栈尾的通用族，避免 sans-serif/serif 抢先匹配汉字而屏蔽东亚字体。
 */
function mixedFontFamily(run: DocRun): string {
  const cjk = run.fontCjk ? cssFontFamily(run.fontCjk) : "";
  const west = run.font ? cssFontFamily(run.font) : "";
  if (!cjk) return west || cssFontFamily();
  if (!west || run.fontCjk!.toLowerCase() === run.font!.toLowerCase()) return cjk;
  const cjkParts = cjk.split(", ");
  const westParts = west.split(", ").filter(p => !GENERIC_FAMILIES.test(p) && !cjkParts.includes(p));
  return westParts.length > 0 ? [...westParts, ...cjkParts].join(", ") : cjk;
}

function makeStyle(run: DocRun, baseSizePt: number, baseColor: string): TextStyleSpec {
  const sizePx = ptToPx(run.sizePt ?? baseSizePt);
  const fontFamily = mixedFontFamily(run);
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
  /** 中文与西文/数字直接相邻时的自动间距（置于本 token 之前，换行到行首时丢弃） */
  autoGapBefore?: number;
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

/** 现代无衬线中文字体（微软雅黑等）的单倍行高明显大于宋体系的 1.3 倍 */
const TALL_LINE_HEIGHT_RATIO = 1.7;
const TALL_LINE_FONT_RE =
  /microsoft yahei|微软雅黑|pingfang|苹方|dengxian|等线|noto sans cjk|source han|思源|heiti|黑体/i;

function fontLineHeightRatio(family: string | undefined): number | undefined {
  if (!family) return undefined;
  return TALL_LINE_FONT_RE.test(family) ? TALL_LINE_HEIGHT_RATIO : undefined;
}

function paragraphLineHeightRatio(p: DocParagraph): number {
  let ratio: number | undefined;
  for (const r of p.runs) {
    const f = fontLineHeightRatio(r.fontCjk) ?? fontLineHeightRatio(r.font);
    if (f !== undefined && (ratio === undefined || f > ratio)) ratio = f;
  }
  return ratio ?? LINE_HEIGHT_RATIO;
}

function layoutParagraphLines(
  p: DocParagraph,
  boxWidth: number,
  wrap?: LayoutWrapOpts,
  depth = 0
): ParaLayout {
  const baseSizePt = p.defaultSizePt ?? 10.5;
  const baseColor = p.defaultColor ?? "#000000";
  const defaultSizePx = ptToPx(baseSizePt);
  const heightRatio = paragraphLineHeightRatio(p);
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
      // 悬挂编号后的跟随制表位落在续行左边界（marginLeft，即 Word 悬挂对齐位置）；
      // 编号起点越出正文左边界且编号实际占用到边界右侧时，才跳到下一默认制表位（0.5in = 720tw）
      let target = marginLeft;
      const numEnd = bx + bw + 4;
      if (bx < -0.01 && numEnd > 0) {
        const tabUnit = twipToPx(720);
        target = Math.ceil(numEnd / tabUnit) * tabUnit;
        if (target < numEnd) target += tabUnit;
        if (target < tabUnit) target = tabUnit;
      } else if (numEnd > target) {
        target = numEnd;
      }
      bullet = { x: bx, text: bulletText, style: bulletStyle, width: bw };
      firstLeft = target;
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

  // 自动中西文间距：表意文字与拉丁字母/数字直接相邻（中间无空格）时补间隙
  for (let ti = 1; ti < tokens.length; ti++) {
    const a = tokens[ti - 1];
    const b = tokens[ti];
    if (a.kind !== "text" || b.kind !== "text" || !a.text || !b.text) continue;
    const ca = a.text[a.text.length - 1];
    const cb = b.text[0];
    if ((isIdeograph(ca) && isLatinAlnum(cb)) || (isLatinAlnum(ca) && isIdeograph(cb))) {
      b.autoGapBefore = Math.max(a.style.sizePx, b.style.sizePx) * AUTO_SPACE_EM;
    }
  }

  // 断行装配
  const paraAlign: DocAlign = p.align ?? "left";
  const PUNCT_COMPRESS_EM = 0.125;
  const isFullwidthNoLineStartPunct = (text: string): boolean => {
    const chars = Array.from(text);
    if (chars.length !== 1) return false;
    const cp = chars[0].codePointAt(0);
    return cp !== undefined && cp >= 0x3000 && NO_LINE_START.includes(chars[0]);
  };
  const isCompressiblePunct = (f: Frag): f is TextFrag =>
    f.kind === "text" && isFullwidthNoLineStartPunct(f.text);
  /** 行尾仅差不足一个字的宽度时，挤压行内全角标点（每字最多 1/8 em）以收回本行 */
  const tryCompressPunctuation = (overflow: number): boolean => {
    if (overflow <= 0.01) return false;
    const caps: Array<{ frag: TextFrag; cap: number }> = [];
    let capacity = 0;
    for (const f of curFrags) {
      if (!isCompressiblePunct(f)) continue;
      const cap = f.sizePx * PUNCT_COMPRESS_EM - (f.compressPx ?? 0);
      if (cap > 0.001) {
        caps.push({ frag: f, cap });
        capacity += cap;
      }
    }
    if (capacity + 0.01 < overflow) return false;
    let remain = overflow;
    for (const { frag, cap } of caps) {
      if (remain <= 0.001) break;
      const cut = Math.min(cap, remain);
      frag.w -= cut;
      frag.compressPx = (frag.compressPx ?? 0) + cut;
      remain -= cut;
      const idx = curFrags.indexOf(frag);
      for (let j = idx + 1; j < curFrags.length; j++) curFrags[j].x -= cut;
    }
    curW -= overflow - remain;
    return remain <= 0.01;
  };

  const lines: ParaLine[] = [];
  const lineSpacingPt = p.lineSpacingPt;
  const mult = p.lineSpacing !== undefined && p.lineSpacing > 0 ? p.lineSpacing : 1;
  const gridLinePx = p.gridLinePx;
  const snapGrid = gridLinePx !== undefined && gridLinePx > 0 && p.snapToGrid !== false;
  const lineHeightFor = (sizePx: number): number => {
    if (lineSpacingPt !== undefined) return Math.max(2, ptToPx(lineSpacingPt));
    const natural = sizePx * heightRatio;
    const unit = snapGrid ? Math.max(natural, gridLinePx!) : natural;
    return Math.max(2, unit * mult);
  };

  let curFrags: Frag[] = [];
  let curW = 0;
  let curMaxSize = defaultSizePx;
  let curImgH = 0;
  let hungPunct = false;
  let isFirst = true;
  let accH = 0;
  const leftNow = (): number => (isFirst ? firstLeft : contLeft);
  const geomNow = (): { left: number; avail: number } => {
    let left = leftNow();
    let right = boxWidth - marginRight;
    if (wrap) {
      const estH = lineHeightFor(defaultSizePx);
      const band = wrap.query(wrap.yStart + accH, estH);
      const l = band.left - wrap.boxX;
      const r = band.right - wrap.boxX;
      if (l > left) left = l;
      if (r < right) right = r;
    }
    return { left, avail: Math.max(24, right - left) };
  };
  const availNow = (): number => geomNow().avail;
  /** 换行时需携带到下一行行首的片段（避头尾回退出的字符或行尾左括号） */
  let lineCarry: TextFrag[] = [];
  const flushCarry = (): void => {
    if (lineCarry.length === 0) return;
    const baseX = lineCarry[0].x;
    for (const f of lineCarry) {
      f.x -= baseX;
      curFrags.push(f);
      curW = f.x + f.w;
      curMaxSize = Math.max(curMaxSize, f.sizePx);
    }
    lineCarry = [];
  };
  /** 行尾禁则：把当前行末尾不能留在行尾的字符拆出并前插到 lineCarry（保持与原行片段的相对位置） */
  const stripLineEndForbidden = (): void => {
    let guard = 0;
    while (curFrags.length >= 2 && guard++ < 64) {
      const last = curFrags[curFrags.length - 1];
      if (last.kind !== "text" || !last.text) break;
      const chars = Array.from(last.text);
      const lastCh = chars[chars.length - 1];
      if (lastCh === undefined || !NO_LINE_END.includes(lastCh)) break;
      if (chars.length === 1) {
        curFrags.pop();
        lineCarry.unshift(last);
      } else {
        const head = chars.slice(0, -1).join("");
        const headW = measureRunText(head, last);
        const tail: TextFrag = { ...last, text: lastCh, w: measureRunText(lastCh, last), x: last.x + headW };
        last.text = head;
        last.w = headW;
        lineCarry.unshift(tail);
      }
      curMaxSize = defaultSizePx;
      for (const f of curFrags) if (f.kind === "text") curMaxSize = Math.max(curMaxSize, f.sizePx);
      const prev = curFrags[curFrags.length - 1];
      curW = prev ? prev.x + prev.w : 0;
    }
  };
  const pushLine = (softBreak = false): void => {
    stripLineEndForbidden();
    const h = Math.max(lineHeightFor(curMaxSize), curImgH);
    const geo = geomNow();
    lines.push({
      fragments: curFrags,
      height: h,
      left: geo.left,
      avail: geo.avail,
      ...(softBreak ? { softBreak: true } : {})
    });
    accH += h;
    curFrags = [];
    curW = 0;
    curMaxSize = defaultSizePx;
    curImgH = 0;
    hungPunct = false;
    isFirst = false;
    flushCarry();
  };
  /** 行首禁则：禁止起行的标点溢出时，把当前行末尾一个非空白片段（含其后的空格）退回到下一行行首 */
  const pushBackForKinsoku = (): boolean => {
    if (curFrags.length < 2) return false;
    const popped: TextFrag[] = [];
    let tail = curFrags.length;
    for (let i = curFrags.length - 1; i >= 0; i--) {
      const f = curFrags[i];
      if (f.kind !== "text") break;
      popped.unshift(f);
      tail = i;
      if (!/^[ \t]+$/.test(f.text)) break;
    }
    if (popped.length === 0 || !popped.some(f => !/^[ \t]+$/.test(f.text))) return false;
    if (tail === 0) return false;
    curFrags = curFrags.slice(0, tail);
    curMaxSize = defaultSizePx;
    for (const f of curFrags) if (f.kind === "text") curMaxSize = Math.max(curMaxSize, f.sizePx);
    const lastRemain = curFrags[curFrags.length - 1];
    curW = lastRemain ? lastRemain.x + lastRemain.w : 0;
    lineCarry = popped;
    pushLine();
    return true;
  };
  /** 行尾禁则：当前行末尾是左括号等不能留行尾的字符时，将其拆出并携带到下一行行首 */
  const carryLineEndToNext = (): void => {
    if (curFrags.length < 2) return;
    const last = curFrags[curFrags.length - 1];
    if (last.kind !== "text" || !last.text) return;
    const chars = Array.from(last.text);
    const lastCh = chars[chars.length - 1];
    if (lastCh === undefined || !NO_LINE_END.includes(lastCh)) return;
    if (chars.length === 1) {
      curFrags.pop();
      lineCarry = [last];
      const prev = curFrags[curFrags.length - 1];
      curMaxSize = defaultSizePx;
      for (const f of curFrags) if (f.kind === "text") curMaxSize = Math.max(curMaxSize, f.sizePx);
      curW = prev ? prev.x + prev.w : 0;
    } else {
      const head = chars.slice(0, -1).join("");
      const headW = measureRunText(head, last);
      const tail: TextFrag = { ...last, text: lastCh, w: measureRunText(lastCh, last), x: last.x + headW };
      last.text = head;
      last.w = headW;
      curW = last.x + headW;
      lineCarry = [tail];
    }
  };

  for (const tok of tokens) {
    if (tok.kind === "newline") {
      pushLine(true);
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
    let pendingGap = tok.autoGapBefore ?? 0;
    let kinsokuTried = false;
    while (rest.length > 0 && guard++ < 20000) {
      if (curW <= 0) pendingGap = 0; // 行首不补自动间距
      const avail = availNow();
      const w = measureRunText(rest, tok.style);
      if (curW > 0 && curW + pendingGap + w > avail + 0.01) {
        if (tryCompressPunctuation(curW + pendingGap + w - avail)) continue;
        // 行尾标点悬挂：全角禁则标点在满行时允许溢出右边界，避免把上一字错误下移
        const restChars = Array.from(rest);
        const firstCh = restChars[0];
        if (
          !hungPunct &&
          restChars.length === 1 &&
          firstCh !== undefined &&
          isFullwidthNoLineStartPunct(firstCh) &&
          curW <= avail + 0.01
        ) {
          curW += pendingGap;
          pendingGap = 0;
          curFrags.push(makeTextFrag(rest, w));
          curW += w;
          curMaxSize = Math.max(curMaxSize, tok.style.sizePx);
          hungPunct = true;
          rest = "";
          continue;
        }
        // 行首禁则：禁止起行的标点溢出时不另起行，而是把上一行末尾一个字符连同该标点下移
        if (!kinsokuTried && firstCh !== undefined && NO_LINE_START.includes(firstCh)) {
          kinsokuTried = true;
          if (pushBackForKinsoku()) continue;
        }
        carryLineEndToNext();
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
        pendingGap = 0;
        if (rest.length > 0) pushLine();
      } else {
        curW += pendingGap;
        pendingGap = 0;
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

  // 段落标记字号参与末行行高（Word/WPS 中段落标记的 sz 会撑高最后一行）
  if (p.markSizePt !== undefined) {
    const markSizePx = ptToPx(p.markSizePt);
    if (markSizePx > 0) {
      const markH = lineHeightFor(markSizePx);
      for (let i = lines.length - 1; i >= 0; i--) {
        if (lines[i].pageBreak || lines[i].columnBreak) continue;
        if (markH > lines[i].height) lines[i].height = markH;
        break;
      }
    }
  }

  // 行内对齐（justify 时对除段末行外、且非手动换行终止的行做词间/字间间距拉伸）
  // 段末普通行（忽略分页/分栏符占位行）与手动换行终止的行：按 Word 行为不拉伸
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
        // 前导符点线：用重复 "." 填满制表位区间（随该制表段的字体/字号）
        if (stop.leader === "dot" && newTabW > 0) {
          const dotW = Math.max(1, measureRunText(".", tf));
          tf.text = ".".repeat(Math.max(1, Math.floor(newTabW / dotW)));
        }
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
    if (paraAlign === "justify" && li !== lastNormalLine && !line.softBreak && frags.length > 0) {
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

/** 形状随文字自适应大小（a:spAutoFit）：按内容自然尺寸计算文本框外框 */
function resolveTextBoxSize(tb: DocTextBox): { w: number; h: number } {
  const base = { w: Math.max(1, tb.w), h: Math.max(1, tb.h) };
  if (!tb.autoFit) return base;
  const pad = tb.paddingPx ?? [4.8, 9.6, 4.8, 9.6];
  const content = layoutBlocksStatic(tb.blocks, 4096, 0);
  let right = 0;
  let bottom = content.height;
  for (const it of content.items) {
    if (it.kind === "line") {
      right = Math.max(right, it.x1, it.x2);
      bottom = Math.max(bottom, it.y1, it.y2);
    } else {
      right = Math.max(right, it.x + it.w);
      bottom = Math.max(bottom, it.y + it.h);
    }
  }
  for (const bg of content.bg) {
    right = Math.max(right, bg.x + bg.w);
    bottom = Math.max(bottom, bg.y + bg.h);
  }
  return {
    w: Math.max(1, right + pad[1] + pad[3]),
    h: Math.max(1, bottom + pad[0] + pad[2])
  };
}

/** 文本框盒：内部复用静态排版，返回相对盒左上角的 items/bg */
function makeTextBoxItem(
  tb: DocTextBox,
  x: number,
  y: number,
  depth: number,
  z?: number,
  size?: { w: number; h: number }
): LayoutTextBoxItem {
  const boxW = Math.max(1, size?.w ?? tb.w);
  const boxH = Math.max(1, size?.h ?? tb.h);
  const item: LayoutTextBoxItem = {
    kind: "textbox",
    x,
    y,
    w: boxW,
    h: boxH,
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
  const innerW = Math.max(8, boxW - pl - pr);
  const innerH = Math.max(1, boxH - pt - pb);
  const content = layoutBlocksStatic(tb.blocks, innerW, depth);
  let top = pt;
  if (tb.vAlign === "center") top = pt + Math.max(0, (innerH - content.height) / 2);
  else if (tb.vAlign === "bottom") top = Math.max(pt, boxH - pb - content.height);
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
  const tbSize = spec.textbox ? resolveTextBoxSize(spec.textbox) : undefined;
  const w = tbSize?.w ?? spec.w;
  const h = tbSize?.h ?? spec.h;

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
    const lineWrap = fl.wrap ?? (fl.behindDoc ? "none" : "square");
    if (lineWrap === "none") {
      const lineBottom = Math.max(lineItem.y1, lineItem.y2) + lineItem.width / 2;
      const last = flow.lastNoneLine;
      if (!last || last.page !== flow.pageIndex || lineBottom > last.bottom) {
        flow.lastNoneLine = { page: flow.pageIndex, bottom: lineBottom };
      }
    }
    if (lineWrap === "topAndBottom") {
      const ly0 = Math.min(lineItem.y1, lineItem.y2) - lineItem.width / 2;
      const ly1 = Math.max(lineItem.y1, lineItem.y2) + lineItem.width / 2;
      const lx0 = Math.min(lineItem.x1, lineItem.x2);
      const lx1 = Math.max(lineItem.x1, lineItem.x2);
      const padTop = Math.max(0, fl.wrapTopPx ?? 0);
      const padBottom = Math.max(0, fl.wrapBottomPx ?? 0);
      flow.topBottom.push({
        page: flow.pageIndex,
        left: lx0,
        right: lx1 === lx0 ? lx0 + Math.max(1, lineItem.width) : lx1,
        top: ly0 - padTop,
        bottom: ly1 + padBottom
      });
    }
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
  if (wrap === "topAndBottom") {
    const padTop = Math.max(0, fl.wrapTopPx ?? 0);
    const padBottom = Math.max(0, fl.wrapBottomPx ?? 0);
    flow.topBottom.push({
      page: flow.pageIndex,
      left: x,
      right: x + w,
      top: y - padTop,
      bottom: y + h + padBottom
    });
  }

  // 输出项
  let item: LayoutItem;
  if (spec.textbox) {
    item = makeTextBoxItem(spec.textbox, x, y, 1, fl.behindDoc ? undefined : fl.z ?? 2, { w, h });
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
    // 上下型绕排由 body 的纵向避让处理，这里只承担左右型绕排
    const obstacles = flow.floats.filter(
      f => f.page === flow.pageIndex && !f.behind && f.wrap !== "none" && f.wrap !== "topAndBottom"
    );
    if (obstacles.length === 0) return { left, right };
    const bands: Array<[number, number]> = [];
    for (const f of obstacles) {
      const top = f.y - f.wrapTop;
      const bottom = f.y + f.h + f.wrapBottom;
      if (y + h <= top || y >= bottom) continue;
      bands.push([f.x - f.wrapLeft, f.x + f.w + f.wrapRight]);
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
  /** 各节页脚占用的底部空间（页脚距页边距离 + 页脚内容高度） */
  footerInsets: number[];
  footerInset: number;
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
  /** 上下型绕排障碍（wrapTopAndBottom）：正文行需避让到障碍下方 */
  topBottom: TopBottomObstacle[];
  /** 本页最近一条浮于文字下方（wrapNone）竖线的底边，表格需与其留出间距 */
  lastNoneLine?: { page: number; bottom: number };
  /** 上一段待折叠的段后距（px）：与下一段段前距取 max，遇分页/表格/新节时结算或清零 */
  pendingAfter: number;
}

interface TopBottomObstacle {
  page: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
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

function bodyBottom(flow: Flow): number {
  const marginBottom = flow.pageH - flow.marginBottom;
  const footerBottom = flow.footerInset > 0 ? flow.pageH - flow.footerInset : marginBottom;
  return Math.max(flow.contentTop + 40, Math.min(marginBottom, footerBottom));
}

function refreshBottom(flow: Flow): void {
  const reserve = flow.reserves.get(flow.pageIndex) ?? 0;
  const raw = bodyBottom(flow);
  flow.contentBottom = Math.max(flow.contentTop + 40, raw - reserve);
}

function applySection(flow: Flow, idx: number, keepY = false): void {
  const clamped = Math.max(0, Math.min(idx, flow.sections.length - 1));
  const sec = flow.sections[clamped];
  flow.sectionIndex = clamped;
  flow.footerInset = flow.footerInsets[clamped] ?? 0;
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
    contentBottom: bodyBottom(flow),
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
    contentBottom: bodyBottom(flow),
    columns: flow.columns
  };
  flow.y = flow.contentTop;
  flow.colIndex = 0;
  applyColumn(flow, 0);
  flow.pendingAfter = 0;
  refreshBottom(flow);
}

function createFlow(
  doc: DocDocument,
  sections: DocSection[],
  reserves: Map<number, number>,
  footerInsets: number[]
): Flow {
  const flow: Flow = {
    doc,
    sections,
    reserves,
    footerInsets,
    footerInset: 0,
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
    topBottom: [],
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

/** 行与上下型绕排障碍（wrapTopAndBottom）重叠时把行推到障碍下方；仍放不下则换页 */
function avoidTopBottom(flow: Flow, x: number, w: number, h: number): void {
  for (let guard = 0; guard < 8; guard++) {
    const page = flow.pageIndex;
    const right = x + w;
    let lowest = flow.y;
    let hit = false;
    for (const o of flow.topBottom) {
      if (o.page !== page) continue;
      if (o.right <= x + 0.5 || o.left >= right - 0.5) continue;
      if (flow.y + h <= o.top + 0.5 || flow.y >= o.bottom - 0.5) continue;
      if (o.bottom > lowest) lowest = o.bottom;
      hit = true;
    }
    if (!hit) return;
    flow.y = lowest;
    if (flow.y + h > flow.contentBottom + 0.5) {
      flowBreak(flow);
      return;
    }
  }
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
  const estSizePt = Math.max(p.defaultSizePt ?? 10.5, p.markSizePt ?? 0);
  const estLineH =
    p.lineSpacingPt !== undefined
      ? Math.max(2, ptToPx(p.lineSpacingPt))
      : Math.max(2, ptToPx(estSizePt) * paragraphLineHeightRatio(p) * multVal);
  if (gapBefore > 0 && flow.pageDirty) {
    if (flow.y + gapBefore + estLineH > flow.contentBottom + 0.5) flowNewPage(flow);
    else flow.y += gapBefore;
  }

  // 浮动元素（锚定在段首）：段首若需分页，浮动元素应跟随段落落到新页
  const floats = collectParagraphFloats(p);
  if (floats.length > 0) {
    flowEnsure(flow, estLineH);
    avoidTopBottom(flow, boxX, boxWidth, estLineH);
    const anchorTop = flow.y;
    for (const f of floats) placeFloat(flow, f, anchorTop);
  }

  const wrap: LayoutWrapOpts | undefined =
    flow.floats.length > 0
      ? { boxX, yStart: flow.y, query: makeWrapQuery(flow) }
      : undefined;
  const geo = layoutParagraphLines(p, boxWidth, wrap, 0);

  // 段内不拆页：整段放不下且不小于一页时，先换页
  if (p.keepLines && flow.pageDirty) {
    let totalH = 0;
    for (const l of geo.lines) {
      if (!l.pageBreak && !l.columnBreak) totalH += l.height;
    }
    if (totalH > 0 && totalH <= flow.contentBottom - flow.contentTop) flowEnsure(flow, totalH);
  }

  // 孤行/寡行控制（Word 默认开启，w:widowControl）：避免自然分页处页底或页顶只落 1 行
  let widowLimit = -1;
  if (p.widowControl !== false && flow.pageDirty && flow.topBottom.length === 0) {
    const natural: ParaLine[] = [];
    for (const l of geo.lines) {
      if (l.pageBreak || l.columnBreak) break;
      natural.push(l);
    }
    const total = natural.length;
    if (total >= 2) {
      const avail = flow.contentBottom + 0.5 - flow.y;
      let used = 0;
      let fit = 0;
      for (const l of natural) {
        used += l.height;
        if (used <= avail) fit++;
        else break;
      }
      if (fit >= 1 && fit < total) {
        if (fit === 1) {
          // 寡行：本页仅排得下 1 行，整段移到下一页
          flowBreak(flow);
        } else if (total - fit === 1) {
          // 孤行：下一页仅剩 1 行；本页少排 1 行，若本页因此只剩 1 行则整段移到下一页
          if (fit === 2) flowBreak(flow);
          else widowLimit = fit - 1;
        }
      }
    }
  }

  const startPage = flow.pageIndex;
  const startY = flow.y;
  let bulletDrawn = false;
  let lastPage = flow.pageIndex;
  let linesOnPage = 0;

  for (const line of geo.lines) {
    if (line.pageBreak) {
      flowNewPage(flow);
      linesOnPage = 0;
      widowLimit = -1;
      continue;
    }
    if (line.columnBreak) {
      flowBreak(flow);
      linesOnPage = 0;
      widowLimit = -1;
      continue;
    }
    if (widowLimit >= 0 && linesOnPage >= widowLimit && flow.pageDirty) {
      flowBreak(flow);
      linesOnPage = 0;
      widowLimit = -1;
    }
    avoidTopBottom(flow, flow.contentLeft, flow.contentWidth, line.height);
    const pageBefore = flow.pageIndex;
    const colBefore = flow.colIndex;
    flowEnsure(flow, line.height);
    if (flow.pageIndex !== pageBefore || flow.colIndex !== colBefore) {
      linesOnPage = 0;
      widowLimit = -1;
    }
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
    linesOnPage++;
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
  // Word 的段落边框从首行文字左缘起算：悬挂缩进为负时边框左端伸入左边距，与编号左缘对齐
  const borderLeft = Math.max(0, p.marginLeftPx ?? 0) + Math.min(0, p.firstLinePx ?? 0);
  const borderRight = Math.max(0, p.marginRightPx ?? 0);
  drawParagraphBorders(
    flow.pages,
    lastPage === startPage ? [lastPage] : [startPage, lastPage],
    boxX + borderLeft,
    startY,
    flow.y,
    Math.max(0, boxWidth - borderLeft - borderRight),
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
  // Word 屏显把不超过 1.5pt 的细线（widthPx ≤ 2）画成 1px 宽，与 0.5pt 表格细线同宽
  const lineW = (bd: DocBorder): number => (bd.widthPx <= 2 ? 1 : Math.round(bd.widthPx));
  const push = (
    page: { items: LayoutItem[] } | undefined,
    bd: DocBorder | undefined,
    bx: number,
    by: number,
    bw: number
  ): void => {
    if (!page || !bd || !(bd.widthPx > 0)) return;
    page.items.push({ kind: "rect", x: bx, y: by, w: bw, h: lineW(bd), fill: bd.color });
  };
  const t = p.borderTop;
  if (t && t.widthPx > 0) push(firstPage, t, x, y0, w);
  const b = p.borderBottom;
  if (b && b.widthPx > 0) push(lastPage, b, x, y1 - lineW(b), w);
  if (pageIdxs.length === 1) {
    const l = p.borderLeft;
    if (l && l.widthPx > 0) {
      const d = lineW(l);
      lastPage.items.push({ kind: "rect", x, y: y0, w: d, h: Math.max(0, y1 - y0), fill: l.color });
    }
    const r = p.borderRight;
    if (r && r.widthPx > 0) {
      const d = lineW(r);
      lastPage.items.push({ kind: "rect", x: x + w - d, y: y0, w: d, h: Math.max(0, y1 - y0), fill: r.color });
    }
  }
}

/* ============================ 与下段同页（keepNext） ============================ */

function paragraphVisible(p: DocParagraph): boolean {
  if (p.list && (p.list.char || p.list.number)) return true;
  for (const r of p.runs) {
    if (r.text && r.text.trim().length > 0) return true;
    if (r.image || r.textbox || r.chart || r.diagram) return true;
  }
  return false;
}

function estimateParagraphFlow(p: DocParagraph, width: number): { height: number; firstLine: number } {
  const geo = layoutParagraphLines(p, width, undefined, 0);
  let height = 0;
  let firstLine = 0;
  for (const l of geo.lines) {
    if (l.pageBreak || l.columnBreak) continue;
    if (firstLine === 0) firstLine = l.height;
    height += l.height;
  }
  return { height, firstLine };
}

function estimateTableFirstRow(table: DocTable, width: number): number {
  const row = table.rows[0];
  if (!row) return 0;
  let h = row.heightPx ?? 0;
  const defaultMargin = table.cellMarginPx ?? 7.2;
  const defaultMarginT = table.cellMarginTopPx ?? 0;
  const defaultMarginB = table.cellMarginBottomPx ?? 0;
  for (const cell of row.cells) {
    if (cell.covered) continue;
    const innerW = Math.max(
      8,
      (cell.widthPx || width) - (cell.marginLeftPx ?? defaultMargin) - (cell.marginRightPx ?? defaultMargin)
    );
    const content = layoutBlocksStatic(cell.blocks, innerW, 0, { keepFirstSpaceBefore: true });
    h = Math.max(h, content.height + (cell.marginTopPx ?? defaultMarginT) + (cell.marginBottomPx ?? defaultMarginB));
  }
  return h;
}

/**
 * 估算从 blocks[from] 起“与下段同页”链条所需高度：
 * 连续保持页的块（keepNext 段、无可见内容的空段）累计完整高度，终点只取下一可见段首行或表格首行。
 */
function keepChainHeight(
  flow: Flow,
  blocks: DocBlock[],
  from: number
): { height: number; firstGap: number } {
  const start = blocks[from];
  let firstGap = 0;
  if (start?.kind === "paragraph") {
    firstGap = Math.max(ptToPx(start.spaceBeforePt ?? 0), flow.pendingAfter);
  } else if (start?.kind === "table") {
    firstGap = flow.pendingAfter + (start.spaceBeforePx ?? 0);
  }
  let total = 0;
  let pendingAfter = 0;
  let j = from;
  let guard = 0;
  while (j < blocks.length && guard++ < 128) {
    const b = blocks[j];
    if (b.kind === "pageBreak") break;
    if ((b.sectionIndex ?? 0) !== flow.sectionIndex) break;
    if (b.kind === "paragraph") {
      if (b.frame) break;
      const gap = j === from ? firstGap : Math.max(ptToPx(b.spaceBeforePt ?? 0), pendingAfter);
      if (j > from && b.pageBreakBefore) break;
      total += gap;
      const visible = paragraphVisible(b);
      const est = estimateParagraphFlow(b, flow.contentWidth);
      if (!visible) {
        // 空段（含锚定浮动线的占位段）参与累积，但链继续向下延伸
        total += est.height;
        pendingAfter = ptToPx(b.spaceAfterPt ?? 0);
        j++;
        continue;
      }
      if (!b.keepNext) {
        total += est.firstLine;
        break;
      }
      total += est.height;
      pendingAfter = ptToPx(b.spaceAfterPt ?? 0);
      j++;
      continue;
    }
    if (b.kind === "table") {
      if (b.floatTable) break;
      const gap = j === from ? firstGap : pendingAfter + (b.spaceBeforePx ?? 0);
      total += gap + estimateTableFirstRow(b, flow.contentWidth);
      break;
    }
    break;
  }
  return { height: total, firstGap };
}

/* ============================ 表格 ============================ */

function shiftItem<T extends LayoutItem>(it: T, dx: number, dy: number): T {
  if (it.kind === "line") {
    return { ...it, x1: it.x1 + dx, y1: it.y1 + dy, x2: it.x2 + dx, y2: it.y2 + dy };
  }
  return { ...it, x: it.x + dx, y: it.y + dy } as T;
}

function emitTable(flow: Flow, table: DocTable): void {
  if (table.floatTable) {
    emitFloatTable(flow, table);
    return;
  }
  const rows = table.rows;
  if (rows.length === 0) return;
  // 表格无段前距，结算上一段的段后距
  if (flow.pendingAfter > 0) {
    flow.y += flow.pendingAfter;
    flow.pendingAfter = 0;
  }
  if (table.spaceBeforePx) flow.y += table.spaceBeforePx;
  // 上一段附带的浮于文字下方竖线（wrapNone）可能延伸出段底：表格上边框需与其留白
  if (flow.lastNoneLine && flow.lastNoneLine.page === flow.pageIndex) {
    const minTop = flow.lastNoneLine.bottom + 10;
    if (flow.y < minTop) flow.y = minTop;
  }
  const maxW = flow.contentWidth;

  let cols = table.colWidthsPx.length ? table.colWidthsPx.slice() : [maxW];
  let total = cols.reduce((a, b) => a + b, 0);
  if (total <= 0) {
    cols = [maxW];
    total = maxW;
  }
  // 固定布局表格保留 tblGrid 原列宽（可略超版心），不按版心宽度缩放；
  // 自动布局表格若声明了超出版心的显式表宽（w:tblW dxa），Word 同样保留原宽并允许溢出页边距
  const explicitOverflow = table.widthPx !== undefined && table.widthPx > maxW + 0.5;
  if (!table.fixedLayout && !explicitOverflow && total > maxW + 0.5) {
    const k = maxW / total;
    cols = cols.map(c => c * k);
    total = maxW;
  }
  const nCols = cols.length;
  const defaultMargin = table.cellMarginPx ?? 7.2;
  const defaultMarginT = table.cellMarginTopPx ?? 0;
  const defaultMarginB = table.cellMarginBottomPx ?? 0;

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
    content: {
      items: LayoutItem[];
      bg: LayoutRectItem[];
      height: number;
      paragraphAnchors: Array<{ p: DocParagraph; y: number }>;
    };
    /** 单元格内锚定的浮动对象（不参与行带切分与高度计算） */
    floatItems: LayoutItem[];
    /** 单元格内容按行带（文本行/内联图片）划分的纵向区间，用于行内跨页拆分 */
    bands: Array<{ top: number; bottom: number }>;
    /** 内容是否可按行带拆分（仅含普通段落文本/图片，无嵌套表格、边框装饰、框架段落） */
    splittable: boolean;
    /** 单元格内提取出的框架段落组（按页绝对定位，不占单元格流高度） */
    frameGroups: DocParagraph[][];
  }

  /** 把单元格内容项按纵向重叠归并成原子行带（同一文本行的多个片段归为一带） */
  const buildBands = (content: { items: LayoutItem[]; height: number }): Array<{ top: number; bottom: number }> => {
    const bands: Array<{ top: number; bottom: number }> = [];
    for (const it of content.items) {
      if (it.kind !== "text" && it.kind !== "image") continue;
      const top = it.y;
      const bottom = it.y + it.h;
      const last = bands[bands.length - 1];
      if (last && top < last.bottom - 0.5 && bottom > last.top + 0.5) {
        last.top = Math.min(last.top, top);
        last.bottom = Math.max(last.bottom, bottom);
      } else {
        bands.push({ top, bottom });
      }
    }
    return bands;
  };
  const cellSplittable = (cell: DocTableCell, content: { items: LayoutItem[] }, frameGroups: DocParagraph[][]): boolean => {
    if (frameGroups.length > 0) return false;
    for (const b of cell.blocks) if (b.kind !== "paragraph") return false;
    for (const it of content.items) if (it.kind !== "text" && it.kind !== "image") return false;
    return true;
  };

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
      const mT = cell.marginTopPx ?? defaultMarginT;
      const mB = cell.marginBottomPx ?? defaultMarginB;
      const w = colX[Math.min(nCols, col + span)] - colX[col];
      const innerW = Math.max(8, w - mL - mR);
      const { flowBlocks, groups: frameGroups } = splitFrameBlocks(cell.blocks);
      const content = layoutBlocksStatic(flowBlocks, innerW, 0, { keepFirstSpaceBefore: true });
      const onlyFrames = cell.blocks.length > 0 && flowBlocks.length === 0;
      const rspan = Math.max(1, cell.rowSpan || 1);
      const info: CellInfo = {
        cell,
        row: r,
        col,
        span,
        rspan,
        w,
        h: onlyFrames ? 0 : mT + content.height + mB,
        marginL: mL,
        marginR: mR,
        marginT: mT,
        marginB: mB,
        content,
        floatItems: buildCellFloatItems(content.paragraphAnchors, innerW, content.height),
        bands: buildBands(content),
        splittable: cellSplittable(cell, content, frameGroups),
        frameGroups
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

  // 表格水平对齐偏移（实际左起点随当前栏的左边界变化；居中/右对齐可负向溢出右/左边界）
  let alignOffset = 0;
  if (table.align === "center") alignOffset = (maxW - total) / 2;
  else if (table.align === "right") alignOffset = maxW - total;

  // 分页：行优先整行放置；整行放不下时按内容行带切分该行跨页续排（Word 行内拆分）
  interface RowFrag {
    row: number;
    page: number;
    x: number;
    y: number;
    h: number;
    /** 在行纵向坐标（行顶 0 → 行底 rowH）中的起止偏移 */
    s: number;
    e: number;
  }
  const rowFrags: RowFrag[][] = rows.map(() => []);

  const canSplitRow = (r: number): boolean => {
    let hasContent = false;
    for (const info of infos) {
      if (info.row !== r || info.rspan > 1) continue;
      if (info.content.items.length > 0 || info.content.bg.length > 0) hasContent = true;
      if (info.content.items.length > 0 && !info.splittable) return false;
    }
    return hasContent;
  };

  /** 收集某行所有可用切分位置（行坐标：任何单元格的行带都不跨越该位置） */
  const rowCutBoundaries = (r: number): number[] => {
    const cells = infos.filter(i => i.row === r && i.rspan === 1 && i.bands.length > 0);
    const H = rowH[r];
    const cand = new Set<number>([H]);
    for (const c of cells) {
      const hasBandBefore = (x: number): boolean => c.bands.some(bd => c.marginT + bd.bottom <= x + 0.01);
      const hasBandAfter = (x: number): boolean => c.bands.some(bd => c.marginT + bd.top >= x - 0.01);
      for (const bd of c.bands) {
        const t = c.marginT + bd.top;
        const bt = c.marginT + bd.bottom;
        if (t > 0.01 && t < H - 0.01 && hasBandBefore(t)) cand.add(t);
        if (bt > 0.01 && bt < H - 0.01 && hasBandAfter(bt)) cand.add(bt);
      }
    }
    const out: number[] = [];
    for (const e of Array.from(cand).sort((a, b) => a - b)) {
      let valid = true;
      for (const c of cells) {
        for (const bd of c.bands) {
          const t = c.marginT + bd.top;
          const bt = c.marginT + bd.bottom;
          if (t < e - 0.01 && bt > e + 0.01) {
            valid = false;
            break;
          }
        }
        if (!valid) break;
      }
      if (valid) out.push(e);
    }
    return out;
  };

  /** 寡行/孤行控制：避免拆分段仅落 1 行（Word 默认孤行控制） */
  const adjustForOrphanWidow = (r: number, s: number, e: number, boundaries: number[]): number => {
    const cells = infos.filter(i => i.row === r && i.rspan === 1 && i.bands.length > 0);
    const countIn = (c: CellInfo, cut: number): { ins: number; rem: number } => {
      let ins = 0;
      let rem = 0;
      for (const bd of c.bands) {
        const t = c.marginT + bd.top;
        const bt = c.marginT + bd.bottom;
        if (bt <= cut + 0.01 && bt > s + 0.01) ins++;
        else if (t >= cut - 0.01) rem++;
      }
      return { ins, rem };
    };
    let cur = e;
    for (let guard = 0; guard < 8; guard++) {
      let needBack = false;
      for (const c of cells) {
        const { ins, rem } = countIn(c, cur);
        if ((ins >= 2 && rem === 1) || (ins === 1 && rem >= 2)) {
          needBack = true;
          break;
        }
      }
      if (!needBack) break;
      const prev = boundaries.filter(x => x < cur - 0.01 && x >= s - 0.01);
      if (prev.length === 0) break;
      cur = prev[prev.length - 1];
      if (cur <= s + 0.01) break;
    }
    return cur;
  };

  for (let r = 0; r < rows.length; r++) {
    const H = rowH[r];
    if (flow.y + H <= flow.contentBottom + 0.5) {
      rowFrags[r].push({ row: r, page: flow.pageIndex, x: flow.contentLeft + alignOffset, y: flow.y, h: H, s: 0, e: H });
      flow.y += H;
      markPageUsed(flow);
      continue;
    }
    if (canSplitRow(r)) {
      const boundaries = rowCutBoundaries(r);
      let s = 0;
      let guard = 0;
      while (s < H - 0.01 && guard++ < 128) {
        const avail = flow.contentBottom - flow.y;
        const limit = Math.min(H, s + Math.max(0, avail));
        let e = -1;
        for (let i = boundaries.length - 1; i >= 0; i--) {
          const bd = boundaries[i];
          if (bd <= limit + 0.01 && bd > s + 0.01) {
            e = bd;
            break;
          }
        }
        if (e > 0) e = adjustForOrphanWidow(r, s, e, boundaries);
        if (e <= s + 0.01) {
          if (flow.pageDirty) {
            flowBreak(flow);
            continue;
          }
          // 新页仍放不下最小行带：强制放置下一个切分位置，避免死循环
          const nxt = boundaries.find(bd => bd > s + 0.01);
          e = nxt !== undefined ? nxt : H;
        }
        rowFrags[r].push({
          row: r,
          page: flow.pageIndex,
          x: flow.contentLeft + alignOffset,
          y: flow.y,
          h: e - s,
          s,
          e
        });
        flow.y += e - s;
        markPageUsed(flow);
        s = e;
        if (s < H - 0.01) flowBreak(flow);
      }
      continue;
    }
    // 不可拆分：已有内容时换到下一栏/页再整行放置
    if (flow.pageDirty) flowBreak(flow);
    rowFrags[r].push({ row: r, page: flow.pageIndex, x: flow.contentLeft + alignOffset, y: flow.y, h: H, s: 0, e: H });
    flow.y += H;
    markPageUsed(flow);
  }

  /** 把单元格覆盖的行片段合并为同页纵向连续段 */
  const cellSegs = (info: CellInfo): Array<{ page: number; y: number; h: number; x: number }> => {
    const lastRow = Math.min(rows.length - 1, info.row + info.rspan - 1);
    const segs: Array<{ page: number; y: number; h: number; x: number }> = [];
    for (let rr = info.row; rr <= lastRow; rr++) {
      for (const f of rowFrags[rr]) {
        const last = segs[segs.length - 1];
        if (last && last.page === f.page && Math.abs(f.y - (last.y + last.h)) < 0.5) {
          last.h += f.h;
        } else {
          segs.push({ page: f.page, y: f.y, h: f.h, x: f.x });
        }
      }
    }
    return segs;
  };

  // 写入单元格：跨行合并单元格按页切段只在首段绘制内容（垂直对齐按首段高度）；
  // 行内拆分单元格按切分区间筛选行带内容并顶部对齐（与 Word 拆分续排一致）
  for (const info of infos) {
    const segs = cellSegs(info);
    if (info.cell.fill) {
      for (const seg of segs) {
        flow.pages[seg.page].bg.push({
          kind: "rect",
          x: seg.x + colX[info.col],
          y: seg.y,
          w: info.w,
          h: seg.h,
          fill: info.cell.fill
        });
      }
    }
    if (info.rspan === 1) {
      const frags = rowFrags[info.row];
      const split = frags.length > 1;
      for (const f of frags) {
        const page = flow.pages[f.page];
        const ox = f.x + colX[info.col] + info.marginL;
        let oy: number;
        if (!split) {
          let contentTop = info.marginT;
          const availInner = f.h - info.marginT - info.marginB;
          if (info.cell.vAlign === "center") {
            contentTop = info.marginT + Math.max(0, (availInner - info.content.height) / 2);
          } else if (info.cell.vAlign === "bottom") {
            contentTop = Math.max(info.marginT, f.h - info.marginB - info.content.height);
          }
          oy = f.y + contentTop;
        } else {
          oy = f.y + info.marginT - f.s;
        }
        for (const bgItem of info.content.bg) {
          if (split) {
            const ry = info.marginT + bgItem.y;
            if (ry + bgItem.h <= f.s + 0.01 || ry >= f.e - 0.01) continue;
          }
          page.bg.push(shiftItem(bgItem, ox, oy));
        }
        for (const item of info.content.items) {
          if (split && (item.kind === "text" || item.kind === "image")) {
            const ry = info.marginT + item.y;
            if (ry + item.h <= f.s + 0.01 || ry >= f.e - 0.01) continue;
          }
          page.items.push(shiftItem(item, ox, oy));
        }
        for (const fi of info.floatItems) {
          if (split) {
            const ft = "x1" in fi ? Math.min(fi.y1, fi.y2) : fi.y;
            const fb = "x1" in fi ? Math.max(fi.y1, fi.y2) : fi.y + fi.h;
            const ry = info.marginT + ft;
            if (info.marginT + fb <= f.s + 0.01 || ry >= f.e - 0.01) continue;
          }
          page.items.push(shiftItem(fi, ox, oy));
        }
        for (const grp of info.frameGroups) placeFrameGroup(flow, f.page, grp);
      }
    } else {
      const seg = segs[0];
      if (!seg) continue;
      let contentTop = info.marginT;
      const availInner = seg.h - info.marginT - info.marginB;
      if (info.cell.vAlign === "center") {
        contentTop = info.marginT + Math.max(0, (availInner - info.content.height) / 2);
      } else if (info.cell.vAlign === "bottom") {
        contentTop = Math.max(info.marginT, seg.h - info.marginB - info.content.height);
      }
      const page = flow.pages[seg.page];
      const ox = seg.x + colX[info.col] + info.marginL;
      const oy = seg.y + contentTop;
      for (const bgItem of info.content.bg) page.bg.push(shiftItem(bgItem, ox, oy));
      for (const item of info.content.items) page.items.push(shiftItem(item, ox, oy));
      for (const fi of info.floatItems) page.items.push(shiftItem(fi, ox, oy));
      for (const grp of info.frameGroups) placeFrameGroup(flow, seg.page, grp);
    }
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
    const firstFrag = rowFrags[0][0];
    if (b.top && firstFrag) drawH(firstFrag.page, firstFrag.x, firstFrag.y, total, b.top);
    for (let r = 0; r < rows.length; r++) {
      const frags = rowFrags[r];
      for (let fi = 0; fi < frags.length; fi++) {
        const f = frags[fi];
        const pi = f.page;
        const rx = f.x;
        const bottomY = f.y + f.h;
        if (fi < frags.length - 1) {
          // 行内拆分段底部闭合线
          const cutBd = b.insideH ?? b.bottom ?? b.top;
          if (cutBd) drawH(pi, rx, bottomY, total, cutBd);
        } else if (r + 1 === rows.length) {
          if (b.bottom) drawH(pi, rx, bottomY, total, b.bottom);
        } else {
          const nf = rowFrags[r + 1][0];
          const nextSamePage = !!nf && nf.page === pi && Math.abs(nf.y - bottomY) < 0.5;
          if (nextSamePage) {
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
        }
        if (b.insideV) {
          for (let j = 0; j < nCols - 1; j++) {
            if (occ[r][j] !== occ[r][j + 1]) {
              drawV(pi, rx + colX[j + 1], f.y, f.h, b.insideV);
            }
          }
        }
        if (b.left) drawV(pi, rx, f.y, f.h, b.left);
        if (b.right) drawV(pi, rx + total, f.y, f.h, b.right);
      }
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
    const segs = cellSegs(info);
    for (let si = 0; si < segs.length; si++) {
      const seg = segs[si];
      const pi = seg.page;
      const x = seg.x + colX[info.col];
      const yTop = seg.y;
      const h = seg.h;
      const w = info.w;
      const first = si === 0;
      const last = si === segs.length - 1;
      if (first && cbs.top) putEdge("h", pi, x, yTop, x + w, yTop, cbs.top);
      if (last && cbs.bottom) putEdge("h", pi, x, yTop + h, x + w, yTop + h, cbs.bottom);
      if (cbs.left) putEdge("v", pi, x, yTop, x, yTop + h, cbs.left);
      if (cbs.right) putEdge("v", pi, x + w, yTop, x + w, yTop + h, cbs.right);
      if (first && last) {
        if (cbs.tl2br) putEdge("d", pi, x, yTop, x + w, yTop + h, cbs.tl2br);
        if (cbs.tr2bl) putEdge("d", pi, x + w, yTop, x, yTop + h, cbs.tr2bl);
      }
    }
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
    const px = Math.max(0, p.marginLeftPx ?? 0) + Math.min(0, p.firstLinePx ?? 0);
    const pw = Math.max(0, width - px - Math.max(0, p.marginRightPx ?? 0));
    drawParagraphBorders([{ items }], [0], px, startY, y, pw, p);
  }
  return y;
}

/** 静态区域表格（页眉页脚 / 文本框 / 脚注）：不跨页、保留原始列宽（页眉页脚表格可宽于正文区） */
function layoutTableStatic(
  table: DocTable,
  width: number,
  yStart: number,
  items: LayoutItem[],
  bg: LayoutRectItem[],
  depth: number
): number {
  const rows = table.rows;
  if (rows.length === 0) return yStart;
  let cols = table.colWidthsPx.length ? table.colWidthsPx.slice() : [Math.max(1, width)];
  let total = cols.reduce((a, b) => a + b, 0);
  if (total <= 0) {
    cols = [Math.max(1, width)];
    total = cols[0];
  }
  const nCols = cols.length;
  const defaultMargin = table.cellMarginPx ?? 7.2;
  const defaultMarginT = table.cellMarginTopPx ?? 0;
  const defaultMarginB = table.cellMarginBottomPx ?? 0;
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
    content: {
      items: LayoutItem[];
      bg: LayoutRectItem[];
      height: number;
      paragraphAnchors: Array<{ p: DocParagraph; y: number }>;
    };
    floatItems: LayoutItem[];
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
      const mT = cell.marginTopPx ?? defaultMarginT;
      const mB = cell.marginBottomPx ?? defaultMarginB;
      const w = colX[Math.min(nCols, col + span)] - colX[col];
      const innerW = Math.max(8, w - mL - mR);
      const { flowBlocks } = splitFrameBlocks(cell.blocks);
      const content = layoutBlocksStatic(flowBlocks, innerW, depth + 1);
      const onlyFrames = cell.blocks.length > 0 && flowBlocks.length === 0;
      const rspan = Math.max(1, cell.rowSpan || 1);
      const info: CellInfo = {
        cell,
        row: r,
        col,
        span,
        rspan,
        w,
        h: onlyFrames ? 0 : mT + content.height + mB,
        marginL: mL,
        marginR: mR,
        marginT: mT,
        marginB: mB,
        content,
        floatItems: buildCellFloatItems(content.paragraphAnchors, innerW, content.height)
      };
      infos.push(info);
      for (let rr = r; rr < Math.min(rows.length, r + rspan); rr++) {
        for (let k = 0; k < span; k++) occ[rr][col + k] = info;
      }
      rowH[r] = Math.max(rowH[r], info.h);
      col += span;
    }
  }
  for (const info of infos) {
    if (info.rspan > 1) {
      const last = Math.min(rows.length - 1, info.row + info.rspan - 1);
      let totalH = 0;
      for (let rr = info.row; rr <= last; rr++) totalH += rowH[rr];
      if (info.h > totalH) rowH[last] += info.h - totalH;
    }
  }
  const totalH = rowH.reduce((a, b) => a + b, 0);
  let alignOffset = 0;
  if (table.align === "center") alignOffset = (width - total) / 2;
  else if (table.align === "right") alignOffset = width - total;
  const rowTopRel: number[] = [];
  {
    let acc = 0;
    for (let r = 0; r < rows.length; r++) {
      rowTopRel.push(acc);
      acc += rowH[r];
    }
  }
  for (const info of infos) {
    const x = alignOffset + colX[info.col];
    const yTop = yStart + rowTopRel[info.row];
    const lastRow = Math.min(rows.length - 1, info.row + info.rspan - 1);
    let h = 0;
    for (let rr = info.row; rr <= lastRow; rr++) h += rowH[rr];
    if (info.cell.fill) bg.push({ kind: "rect", x, y: yTop, w: info.w, h, fill: info.cell.fill });
    let contentTop = info.marginT;
    const availInner = h - info.marginT - info.marginB;
    if (info.cell.vAlign === "center") {
      contentTop = info.marginT + Math.max(0, (availInner - info.content.height) / 2);
    } else if (info.cell.vAlign === "bottom") {
      contentTop = Math.max(info.marginT, h - info.marginB - info.content.height);
    }
    const ox = x + info.marginL;
    const oy = yTop + contentTop;
    for (const b of info.content.bg) bg.push(shiftItem(b, ox, oy));
    for (const it of info.content.items) items.push(shiftItem(it, ox, oy));
    for (const it of info.floatItems) items.push(shiftItem(it, ox, oy));
  }
  const bd = table.borders;
  if (bd) {
    const drawH = (x: number, y: number, w: number, bd2: DocBorder): void => {
      items.push({ kind: "rect", x, y: y - bd2.widthPx / 2, w, h: bd2.widthPx, fill: bd2.color });
    };
    const drawV = (x: number, y: number, h: number, bd2: DocBorder): void => {
      items.push({ kind: "rect", x: x - bd2.widthPx / 2, y, w: bd2.widthPx, h, fill: bd2.color });
    };
    const bx = alignOffset;
    if (bd.top) drawH(bx, yStart, total, bd.top);
    if (bd.bottom) drawH(bx, yStart + totalH, total, bd.bottom);
    for (let r = 0; r < rows.length; r++) {
      const ry = yStart + rowTopRel[r];
      if (r + 1 < rows.length && bd.insideH) drawH(bx, ry + rowH[r], total, bd.insideH);
      if (bd.left) drawV(bx, ry, rowH[r], bd.left);
      if (bd.right) drawV(bx + total, ry, rowH[r], bd.right);
      if (bd.insideV) {
        for (let j = 0; j < nCols - 1; j++) {
          if (occ[r][j] !== occ[r][j + 1]) drawV(bx + colX[j + 1], ry, rowH[r], bd.insideV);
        }
      }
    }
  }
  return yStart + totalH;
}

/** 不分页的静态块排版：坐标相对区域左上角，高度为总占用高 */
function layoutBlocksStatic(
  blocks: DocBlock[],
  width: number,
  depth = 0,
  opts?: { keepFirstSpaceBefore?: boolean }
): {
  items: LayoutItem[];
  bg: LayoutRectItem[];
  height: number;
  paragraphAnchors: Array<{ p: DocParagraph; y: number }>;
} {
  const items: LayoutItem[] = [];
  const bg: LayoutRectItem[] = [];
  const paragraphAnchors: Array<{ p: DocParagraph; y: number }> = [];
  let y = 0;
  let first = true;
  let pendingAfter = 0;
  for (const block of blocks) {
    if (block.kind === "paragraph") {
      const p = block;
      const before = ptToPx(p.spaceBeforePt ?? 0);
      // 表格单元格内首段段前距同样占位（Word 行为）；页眉页脚等静态区域忽略首段段前距
      if (!first) y += Math.max(before, pendingAfter);
      else if (opts?.keepFirstSpaceBefore) y += before;
      pendingAfter = 0;
      // 静态区域不支持分页：忽略 pageBreakBefore
      paragraphAnchors.push({ p, y });
      y = layoutParagraphStatic(p, width, y, items, bg, depth);
      pendingAfter = ptToPx(p.spaceAfterPt ?? 0);
      first = false;
    } else if (block.kind === "table") {
      y += pendingAfter;
      pendingAfter = 0;
      y = layoutTableStatic(block, width, y, items, bg, depth);
      first = false;
    } else if (block.kind === "pageBreak") {
      // 静态区域内忽略分页符
    }
  }
  return { items, bg, height: y + pendingAfter, paragraphAnchors };
}

/** 表格单元格内锚定浮动的绘制项：坐标相对单元格内容区左上角（与 content.items 同系） */
function buildCellFloatItems(
  anchors: Array<{ p: DocParagraph; y: number }>,
  innerW: number,
  contentH: number
): LayoutItem[] {
  const out: LayoutItem[] = [];
  for (const { p, y: anchorLocal } of anchors) {
    for (const spec of collectParagraphFloats(p)) {
      const fl = spec.float;
      const tbSize = spec.textbox ? resolveTextBoxSize(spec.textbox) : undefined;
      const w = tbSize?.w ?? spec.w;
      const h = tbSize?.h ?? spec.h;
      // 单元格内 column/character 等横向基准取单元格内容区（页面级基准无法在局部坐标表达，退化到内容区）
      let x: number;
      if (fl.alignH === "left") x = 0;
      else if (fl.alignH === "center") x = (innerW - w) / 2;
      else if (fl.alignH === "right") x = innerW - w;
      else x = fl.xPx ?? 0;
      const relV = fl.relativeV ?? "paragraph";
      let y: number;
      if (relV === "paragraph" || relV === "line") {
        if (fl.alignV === "top") y = anchorLocal;
        else if (fl.alignV === "center") y = anchorLocal + Math.max(0, (contentH - anchorLocal - h) / 2);
        else if (fl.alignV === "bottom") y = Math.max(anchorLocal, contentH - h);
        else y = anchorLocal + (fl.yPx ?? 0);
      } else {
        if (fl.alignV === "top") y = 0;
        else if (fl.alignV === "center") y = Math.max(0, (contentH - h) / 2);
        else if (fl.alignV === "bottom") y = Math.max(0, contentH - h);
        else y = fl.yPx ?? 0;
      }
      if (spec.vline) {
        const vl = spec.vline;
        out.push({
          kind: "line",
          x1: x + vl.x1Px,
          y1: y + vl.y1Px,
          x2: x + vl.x2Px,
          y2: y + vl.y2Px,
          width: vl.widthPx,
          color: vl.color
        });
        continue;
      }
      if (spec.textbox) {
        out.push(makeTextBoxItem(spec.textbox, x, y, 1, fl.behindDoc ? undefined : fl.z ?? 2, { w, h }));
      } else {
        const img: LayoutImageItem = { kind: "image", x, y, w, h };
        if (spec.image?.asset) img.asset = spec.image.asset;
        if (spec.image?.externalSrc) img.externalSrc = spec.image.externalSrc;
        if (spec.image?.label) img.label = spec.image.label;
        if (spec.chart) img.chart = spec.chart;
        if (spec.diagram) img.diagram = spec.diagram;
        if (!fl.behindDoc) img.z = fl.z ?? 2;
        out.push(img);
      }
    }
  }
  return out;
}

/* ============================ 框架段落与浮动表格 ============================ */

function sameFrame(a: DocParaFrame | undefined, b: DocParaFrame | undefined): boolean {
  if (!a || !b) return false;
  const keys: (keyof DocParaFrame)[] = [
    "xPx",
    "yPx",
    "alignH",
    "alignV",
    "relativeH",
    "relativeV",
    "wPx",
    "hPx",
    "wrap",
    "hSpacePx",
    "vSpacePx"
  ];
  for (const k of keys) {
    const av = a[k];
    const bv = b[k];
    if (typeof av === "number" && typeof bv === "number") {
      if (Math.abs(av - bv) > 0.01) return false;
    } else if (av !== bv) {
      return false;
    }
  }
  return true;
}

/** 把块序列中的框架段落按相邻且同框架归组，其余块保留为流内容 */
function splitFrameBlocks(blocks: DocBlock[]): { flowBlocks: DocBlock[]; groups: DocParagraph[][] } {
  const flowBlocks: DocBlock[] = [];
  const groups: DocParagraph[][] = [];
  let cur: DocParagraph[] | null = null;
  const flush = (): void => {
    if (cur) {
      groups.push(cur);
      cur = null;
    }
  };
  for (const b of blocks) {
    if (b.kind === "paragraph" && b.frame) {
      if (cur && sameFrame(cur[0].frame, b.frame)) cur.push(b);
      else {
        flush();
        cur = [b];
      }
    } else {
      flush();
      flowBlocks.push(b);
    }
  }
  flush();
  return { flowBlocks, groups };
}

/** 将一组共享同一框架的段落绝对定位到指定页；不占用正文流，也不改变流状态 */
function placeFrameGroup(flow: Flow, pageIdx: number, paras: DocParagraph[]): void {
  const page = flow.pages[pageIdx];
  const meta = flow.pageMeta[pageIdx];
  const frame = paras[0]?.frame;
  if (!page || !meta || !frame) return;
  const pageW = page.widthPx ?? flow.pageW;
  const pageH = page.heightPx ?? flow.pageH;
  const sec = flow.sections[Math.min(meta.sectionIndex, flow.sections.length - 1)];
  const marginL = sec ? sec.marginLeftPx : flow.marginLeft;
  const marginR = sec ? sec.marginRightPx : flow.marginRight;
  const marginT = sec ? sec.marginTopPx : flow.marginTop;
  const marginB = sec ? sec.marginBottomPx : flow.marginBottom;

  // 水平基准区：page 相对整页，margin/text/char 相对板心
  let hL = marginL;
  let hR = pageW - marginR;
  if (frame.relativeH === "page") {
    hL = 0;
    hR = pageW;
  }
  // 显式宽度优先；未给宽度时铺满基准区（Word 对无 w 的框架忽略 x，由段落对齐在整区中排布）
  const hasW = frame.wPx !== undefined && frame.wPx > 0;
  const w = hasW ? frame.wPx! : Math.max(1, hR - hL);
  const res = layoutBlocksStatic(paras, w);

  let x: number;
  if (hasW && frame.alignH) {
    x = frame.alignH === "center" ? hL + (hR - hL - w) / 2 : frame.alignH === "right" ? hR - w : hL;
  } else if (hasW) {
    x = hL + (frame.xPx ?? 0);
  } else {
    x = hL;
  }

  // 垂直基准区：page 相对整页，其余相对板心
  let vT = marginT;
  let vB = pageH - marginB;
  if (frame.relativeV === "page") {
    vT = 0;
    vB = pageH;
  }
  const h = frame.hPx !== undefined && frame.hPx > 0 ? frame.hPx : res.height;
  let y: number;
  if (frame.alignV) {
    y = frame.alignV === "center" ? vT + (vB - vT - h) / 2 : frame.alignV === "bottom" ? vB - h : vT;
  } else {
    y = vT + (frame.yPx ?? 0);
  }
  for (const bg of res.bg) page.bg.push(shiftItem(bg, x, y));
  for (const it of res.items) page.items.push(shiftItem(it, x, y));
}

/** 浮动表格（w:tblpPr）：相对锚点绝对定位，不占用正文流 */
function emitFloatTable(flow: Flow, table: DocTable): void {
  const ft = table.floatTable;
  const pageIdx = flow.pageIndex;
  const page = flow.pages[pageIdx];
  const meta = flow.pageMeta[pageIdx];
  if (!ft || !page || !meta) return;
  const pageW = page.widthPx ?? flow.pageW;
  const pageH = page.heightPx ?? flow.pageH;
  const sec = flow.sections[Math.min(meta.sectionIndex, flow.sections.length - 1)];
  const marginL = sec ? sec.marginLeftPx : flow.marginLeft;
  const marginR = sec ? sec.marginRightPx : flow.marginRight;
  const marginT = sec ? sec.marginTopPx : flow.marginTop;
  const marginB = sec ? sec.marginBottomPx : flow.marginBottom;

  const saved = {
    y: flow.y,
    contentBottom: flow.contentBottom,
    contentLeft: flow.contentLeft,
    pageDirty: flow.pageDirty,
    pageHasContent: flow.pageHasContent,
    pendingAfter: flow.pendingAfter
  };
  const plain: DocTable = { ...table, floatTable: undefined };
  const resetTmp = (y: number, left: number): void => {
    flow.y = y;
    flow.contentLeft = left;
    flow.contentBottom = 1e9;
    flow.pendingAfter = 0;
    flow.pageDirty = false;
  };

  // 水平：page 相对整页，margin/text 相对板心
  let hL = marginL;
  let hR = pageW - marginR;
  if (ft.relativeH === "page") {
    hL = 0;
    hR = pageW;
  }
  const sumW = table.colWidthsPx.reduce((a, b) => a + b, 0);
  const tableW = Math.min(sumW > 0 ? sumW : flow.contentWidth, flow.contentWidth);
  let dx: number;
  if (ft.alignH === "center") dx = hL + (hR - hL - tableW) / 2;
  else if (ft.alignH === "right") dx = hR - tableW;
  else if (ft.alignH === "left") dx = hL;
  else dx = hL + (ft.xPx ?? 0);
  if (table.align === "center") dx -= Math.max(0, (flow.contentWidth - tableW) / 2);
  else if (table.align === "right") dx -= Math.max(0, flow.contentWidth - tableW);

  // 垂直基准：page 整页；margin 上边距；text 相对当前流位置（锚点行）
  let vT: number;
  let vB: number;
  if (ft.relativeV === "page") {
    vT = 0;
    vB = pageH;
  } else if (ft.relativeV === "margin") {
    vT = marginT;
    vB = pageH - marginB;
  } else {
    vT = saved.y;
    vB = pageH - marginB;
  }

  let tableH = 0;
  if (ft.alignV) {
    // 纵向对齐需先量出表格高度：在临时坐标布局一次后截断产物
    const mItems = page.items.length;
    const mBg = page.bg.length;
    resetTmp(0, 0);
    emitTable(flow, plain);
    tableH = flow.y;
    page.items.length = mItems;
    page.bg.length = mBg;
  }
  let dy: number;
  if (ft.alignV === "center") dy = vT + (vB - vT - tableH) / 2;
  else if (ft.alignV === "bottom") dy = vB - tableH;
  else if (ft.alignV === "top") dy = vT;
  else dy = vT + (ft.yPx ?? 0);

  resetTmp(dy, dx);
  emitTable(flow, plain);
  flow.y = saved.y;
  flow.contentLeft = saved.contentLeft;
  flow.contentBottom = saved.contentBottom;
  flow.pageDirty = saved.pageDirty;
  flow.pageHasContent = saved.pageHasContent;
  flow.pendingAfter = saved.pendingAfter;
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
  const mapBlocks = (list: DocBlock[]): DocBlock[] => {
    let localChanged = false;
    const out = list.map(block => {
      if (block.kind === "paragraph") {
        let runsChanged = false;
        const runs = block.runs.map(r => {
          let nr = r;
          if (r.pageField) {
            runsChanged = true;
            nr = { ...nr, text: String(pageNo) };
          }
          if (nr.textbox) {
            const tbBlocks = mapBlocks(nr.textbox.blocks);
            if (tbBlocks !== nr.textbox.blocks) {
              runsChanged = true;
              nr = { ...nr, textbox: { ...nr.textbox, blocks: tbBlocks } };
            }
          }
          return nr;
        });
        if (!runsChanged) return block;
        localChanged = true;
        return { ...block, runs };
      }
      if (block.kind === "table") {
        let rowsChanged = false;
        const rows = block.rows.map(row => {
          let cellsChanged = false;
          const cells = row.cells.map(cell => {
            const cb = mapBlocks(cell.blocks);
            if (cb === cell.blocks) return cell;
            cellsChanged = true;
            return { ...cell, blocks: cb };
          });
          if (!cellsChanged) return row;
          rowsChanged = true;
          return { ...row, cells };
        });
        if (!rowsChanged) return block;
        localChanged = true;
        return { ...block, rows };
      }
      return block;
    });
    if (localChanged) changed = true;
    return localChanged ? out : list;
  };
  const res = mapBlocks(blocks);
  return changed ? res : blocks;
}

/** 页眉页脚在 Word 页面视图中呈淡化灰色显示：把内容颜色向白色混合（文档通常未显式定义颜色，为自动黑） */
const HEADER_FOOTER_FADE = 0.5;

function fadeHex(color: string): string {
  const m = /^#([0-9a-fA-F]{6})$/.exec(color);
  if (!m) return color;
  const n = parseInt(m[1], 16);
  const mix = (v: number): number => Math.round(v + (255 - v) * HEADER_FOOTER_FADE);
  const r = mix((n >> 16) & 255);
  const g = mix((n >> 8) & 255);
  const b = mix(n & 255);
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

function fadeHeaderFooterItem(it: LayoutItem): LayoutItem {
  if (it.kind === "text") return { ...it, color: fadeHex(it.color) };
  if (it.kind === "rect") return { ...it, fill: fadeHex(it.fill) };
  if (it.kind === "line") return { ...it, color: fadeHex(it.color) };
  if (it.kind === "textbox") {
    return {
      ...it,
      ...(it.fill ? { fill: fadeHex(it.fill) } : null),
      ...(it.line ? { line: { ...it.line, color: fadeHex(it.line.color) } } : null),
      items: it.items.map(fadeHeaderFooterItem),
      bg: it.bg.map(r => ({ ...r, fill: fadeHex(r.fill) }))
    };
  }
  return it;
}

/** 静态区域段落中锚定浮动的纵向占用（相对静态区域顶部） */
function headerFooterLocalBottom(anchors: Array<{ p: DocParagraph; y: number }>): number {
  let bottom = 0;
  for (const { p, y } of anchors) {
    for (const spec of collectParagraphFloats(p)) {
      const fl = spec.float;
      const relV = fl.relativeV ?? "paragraph";
      if (relV !== "paragraph" && relV !== "line") continue;
      const tbSize = spec.textbox ? resolveTextBoxSize(spec.textbox) : undefined;
      const h = tbSize?.h ?? spec.h;
      const top = y + (fl.alignV ? 0 : fl.yPx ?? 0);
      if (spec.vline) bottom = Math.max(bottom, top + Math.max(spec.vline.y1Px, spec.vline.y2Px));
      else bottom = Math.max(bottom, top + h);
    }
  }
  return bottom;
}

function layoutHeaderFooter(
  hf: DocHeaderFooter,
  pageW: number,
  pageH: number,
  contentLeft: number,
  contentWidth: number,
  isHeader: boolean,
  pageNo: number,
  marginTop = 0,
  marginBottom = 0
): { bg: LayoutRectItem[]; items: LayoutItem[]; height: number } {
  const width = Math.max(60, contentWidth);
  const res = layoutBlocksStatic(substitutePageFields(hf.blocks, pageNo), width);
  const height = Math.max(res.height, headerFooterLocalBottom(res.paragraphAnchors));
  const dx = contentLeft;
  let dy: number;
  if (isHeader) {
    dy = hf.distancePx ?? 36;
  } else {
    dy = Math.max(0, pageH - (hf.distancePx ?? 36) - height);
  }
  const floatItems: LayoutItem[] = [];
  for (const { p, y: anchorLocal } of res.paragraphAnchors) {
    for (const spec of collectParagraphFloats(p)) {
      const fl = spec.float;
      const tbSize = spec.textbox ? resolveTextBoxSize(spec.textbox) : undefined;
      const w = tbSize?.w ?? spec.w;
      const h = tbSize?.h ?? spec.h;
      // 横向：基准区取页/版心/边距，再按对齐或偏移换算到页坐标
      let hL = contentLeft;
      let hR = contentLeft + width;
      const relH = fl.relativeH ?? "column";
      if (relH === "page") {
        hL = 0;
        hR = pageW;
      } else if (relH === "leftMargin") {
        hL = 0;
        hR = contentLeft;
      } else if (relH === "rightMargin") {
        hL = contentLeft + width;
        hR = pageW;
      }
      let xPage: number;
      if (fl.alignH === "left") xPage = hL;
      else if (fl.alignH === "center") xPage = hL + (hR - hL - w) / 2;
      else if (fl.alignH === "right") xPage = hR - w;
      else xPage = hL + (fl.xPx ?? 0);
      // 纵向：paragraph/line 相对段落顶部；其余相对页或页边距
      const relV = fl.relativeV ?? "paragraph";
      let yPage: number;
      if (relV === "page" || relV === "margin" || relV === "topMargin" || relV === "bottomMargin" || relV === "insideMargin" || relV === "outsideMargin") {
        let vT = 0;
        let vB = pageH;
        if (relV !== "page" && relV !== "topMargin" && relV !== "bottomMargin" && relV !== "insideMargin" && relV !== "outsideMargin") {
          vT = marginTop;
          vB = pageH - marginBottom;
        } else if (relV === "topMargin") {
          vB = marginTop;
        } else if (relV === "bottomMargin" || relV === "insideMargin" || relV === "outsideMargin") {
          vT = pageH - marginBottom;
        }
        if (fl.alignV === "top") yPage = vT;
        else if (fl.alignV === "center") yPage = vT + (vB - vT - h) / 2;
        else if (fl.alignV === "bottom") yPage = vB - h;
        else yPage = vT + (fl.yPx ?? 0);
      } else {
        const paraTopPage = dy + anchorLocal;
        yPage = fl.alignV ? paraTopPage : paraTopPage + (fl.yPx ?? 0);
      }
      const xLocal = xPage - dx;
      const yLocal = yPage - dy;
      if (spec.vline) {
        const vl = spec.vline;
        const lineItem: LayoutLineItem = {
          kind: "line",
          x1: xLocal + vl.x1Px,
          y1: yLocal + vl.y1Px,
          x2: xLocal + vl.x2Px,
          y2: yLocal + vl.y2Px,
          width: vl.widthPx,
          color: vl.color
        };
        if (!fl.behindDoc && fl.z !== undefined) lineItem.z = fl.z;
        floatItems.push(lineItem);
        continue;
      }
      let item: LayoutItem;
      if (spec.textbox) {
        item = makeTextBoxItem(spec.textbox, xLocal, yLocal, 1, fl.behindDoc ? undefined : fl.z ?? 2, { w, h });
      } else {
        const img: LayoutImageItem = { kind: "image", x: xLocal, y: yLocal, w, h };
        if (spec.image?.asset) img.asset = spec.image.asset;
        if (spec.image?.externalSrc) img.externalSrc = spec.image.externalSrc;
        if (spec.image?.label) img.label = spec.image.label;
        if (spec.chart) img.chart = spec.chart;
        if (spec.diagram) img.diagram = spec.diagram;
        if (!fl.behindDoc) img.z = fl.z ?? 2;
        item = img;
      }
      floatItems.push(item);
    }
  }
  const items: LayoutItem[] = [];
  for (const it of res.items) items.push(shiftItem(it, dx, dy));
  for (const it of floatItems) items.push(shiftItem(it, dx, dy));
  return {
    bg: res.bg.map(it => fadeHeaderFooterItem(shiftItem(it, dx, dy)) as LayoutRectItem),
    items: items.map(fadeHeaderFooterItem),
    height
  };
}

/** 预计算页脚占用的底部空间：页脚距页边距离 + 页脚内容高度 */
function footerBottomInset(sec: DocSection, width: number): number {
  const footers: DocHeaderFooter[] = [];
  if (sec.footerDefault) footers.push(sec.footerDefault);
  if (sec.titlePg && sec.footerFirst) footers.push(sec.footerFirst);
  if (sec.facingPages && sec.footerEven) footers.push(sec.footerEven);
  let inset = 0;
  for (const f of footers) {
    const res = layoutBlocksStatic(substitutePageFields(f.blocks, 1), width);
    const h = Math.max(res.height, headerFooterLocalBottom(res.paragraphAnchors));
    if (h > 0) inset = Math.max(inset, (f.distancePx ?? 36) + h);
  }
  return inset;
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
      const hf = layoutHeaderFooter(
        header,
        pageW,
        pageH,
        meta.contentLeft,
        meta.contentWidth,
        true,
        pageNo,
        sec.marginTopPx,
        sec.marginBottomPx
      );
      preBg.push(...hf.bg);
      preItems.push(...hf.items);
    }
    const footer = pick("f");
    if (footer) {
      const hf = layoutHeaderFooter(
        footer,
        pageW,
        pageH,
        meta.contentLeft,
        meta.contentWidth,
        false,
        pageNo,
        sec.marginTopPx,
        sec.marginBottomPx
      );
      preBg.push(...hf.bg);
      preItems.push(...hf.items);
    }
    if (preBg.length > 0) page.bg.unshift(...preBg);
    if (preItems.length > 0) page.items.unshift(...preItems);
  }
}

/* ============================ 入口 ============================ */

/** Word 自动段间距（w:beforeAutospacing/w:afterAutospacing）在非连续列表项上下文中的实际生效值（pt） */
const AUTO_SPACING_PT = 14;

/**
 * 把自动段间距标记解析为具体段前/段后距（Word 上下文规则）：
 * - 前后相邻均为列表项时自动间距为 0（连续列表项之间不留空）；
 * - 其余相邻关系按自动间距生效，再与另一侧显式间距折叠取 max。
 */
function resolveAutoSpacing(blocks: DocBlock[]): DocBlock[] {
  let changed = false;
  const out = blocks.map((b, i) => {
    if (b.kind !== "paragraph" || (!b.beforeAutoSpacing && !b.afterAutoSpacing)) return b;
    const curList = !!b.list;
    const prev = blocks[i - 1];
    const next = blocks[i + 1];
    const np: DocParagraph = { ...b };
    if (b.beforeAutoSpacing) {
      const prevList = prev?.kind === "paragraph" && !!prev.list;
      np.spaceBeforePt = curList && prevList ? 0 : AUTO_SPACING_PT;
    }
    if (b.afterAutoSpacing) {
      const nextList = next?.kind === "paragraph" && !!next.list;
      np.spaceAfterPt = curList && nextList ? 0 : AUTO_SPACING_PT;
    }
    changed = true;
    return np;
  });
  return changed ? out : blocks;
}

function mapsEqual(a: Map<number, number>, b: Map<number, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    const bv = b.get(k);
    if (bv === undefined || Math.abs(bv - v) > 0.5) return false;
  }
  return true;
}

function runLayout(
  doc: DocDocument,
  sections: DocSection[],
  reserves: Map<number, number>,
  footerInsets: number[]
): Flow {
  const flow = createFlow(doc, sections, reserves, footerInsets);
  let frameGroup: DocParagraph[] | null = null;
  const flushFrames = (): void => {
    if (frameGroup && frameGroup.length > 0) placeFrameGroup(flow, flow.pageIndex, frameGroup);
    frameGroup = null;
  };
  const blocks = resolveAutoSpacing(doc.blocks);
  for (let bi = 0; bi < blocks.length; bi++) {
    const block = blocks[bi];
    if (block.kind === "paragraph" && block.frame) {
      if (frameGroup && sameFrame(frameGroup[0].frame, block.frame)) frameGroup.push(block);
      else {
        flushFrames();
        frameGroup = [block];
      }
      continue;
    }
    flushFrames();
    const si = block.sectionIndex ?? 0;
    if (si !== flow.sectionIndex) switchSection(flow, si);
    // 与下段同页：当前页放不下“当前段 + 后继链”时，整链移到下一页
    if (block.kind === "paragraph" && block.keepNext && !block.pageBreakBefore && flow.pageDirty) {
      const chain = keepChainHeight(flow, blocks, bi);
      if (chain.height > 0 && chain.firstGap + chain.height <= flow.contentBottom - flow.contentTop + 0.5) {
        if (flow.y + chain.firstGap + chain.height > flow.contentBottom + 0.5) flowNewPage(flow);
      }
    }
    if (block.kind === "paragraph") emitParagraph(flow, block);
    else if (block.kind === "table") emitTable(flow, block);
    else if (block.kind === "pageBreak") flowNewPage(flow);
  }
  flushFrames();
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
  const footerInsets = sections.map(sec =>
    footerBottomInset(sec, Math.max(60, sec.pageWidthPx - sec.marginLeftPx - sec.marginRightPx))
  );
  let reserves = new Map<number, number>();
  let flow = runLayout(doc, sections, reserves, footerInsets);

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
    flow = runLayout(doc, sections, reserves, footerInsets);
  }

  decoratePages(flow, doc, sections);

  const first = flow.pages[0];
  return {
    pages: flow.pages,
    pageWidthPx: first?.widthPx ?? doc.pageWidthPx,
    pageHeightPx: first?.heightPx ?? doc.pageHeightPx
  };
}
