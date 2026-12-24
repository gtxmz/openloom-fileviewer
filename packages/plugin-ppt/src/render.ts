import * as core from "@open-loom.com/fileviewer-core";
import {
  attachCtrlWheelZoom,
  attachPinchZoom,
  cssFontFamily,
  ptToPx,
  createLoadingIndicator,
  createPageBadge,
  createPagePrewarm,
  createScaledCanvas,
  decodeBmp,
  decodeTiff,
  getScrollContentSize,
  hexToRgb,
  isMobileViewport,
  openImageLightbox,
  OpenLoomFileViewerError,
  paintChart,
  paintPath,
  parseMetafile,
  pathBounds,
  pointInQuad,
  rasterToCanvas,
  rectCmds,
  renderMetafileToCanvas,
  resolveCustomGeometry,
  resolvePresetGeometry,
  shouldDefaultFit,
  syncZoomSelect,
  transformPath,
  translateMatrix,
  zoomAroundContent,
  type ImageLightboxSource,
  type PagePrewarm,
  type PathCmd,
  type RenderHost,
  type Renderer
} from "@open-loom.com/fileviewer-core";
import type {
  SlideAsset,
  SlideBlipFill,
  SlideChart,
  SlideDeckDoc,
  SlideDiagram,
  SlideDiagramBlock,
  SlideEffects,
  SlideElement,
  SlideGradient,
  SlideGradientStop,
  SlideImage,
  SlideLine,
  SlideMedia,
  SlideOle,
  SlidePage,
  SlideParagraph,
  SlideRun,
  SlideShadowEffect,
  SlideShape,
  SlideTable,
  SlideTableCell,
  SlideTextBody,
  SlideTransform
} from "./model";

const DEFAULT_INSETS: [number, number, number, number] = [9.6, 4.8, 9.6, 4.8];
const NO_LINE_START = "，。、；：？！）〕］｝〉》」』】〙〗〟’”｠»·…—～!%),.:;?]}";

/* ───────────────────────── 文本排版 ───────────────────────── */

interface FontSpec {
  px: number;
  bold: boolean;
  italic: boolean;
  family: string;
  /** 东亚（ea）字体对应的 CSS 字体栈；缺省或与 family 相同时不切换 */
  familyEa?: string;
  underline: boolean;
  strike: boolean;
  color: string;
  baseline: number;
  highlight?: string;
  rawFont?: string;
  /** ppt 字符样式：阴影 / 浮雕（布尔标记，按近似效果渲染） */
  shadow: boolean;
  emboss: boolean;
  /** OOXML 字符效果（a:rPr 的 a:effectLst） */
  effects?: SlideEffects;
}

function specOf(run: SlideRun, scale: number): FontSpec {
  return {
    px: Math.max(1, ptToPx(run.sizePt ?? 18) * scale),
    bold: !!run.bold,
    italic: !!run.italic,
    family: cssFontFamily(run.font),
    familyEa: run.fontEa ? cssFontFamily(run.fontEa) : undefined,
    underline: !!run.underline,
    strike: !!run.strike,
    color: run.color ?? "#000000",
    baseline: run.baseline ?? 0,
    highlight: run.highlight,
    rawFont: run.font,
    shadow: !!run.shadow,
    emboss: !!run.emboss,
    effects: run.effects
  };
}

/* ───────────────────────── 阴影 / 光晕效果 ───────────────────────── */

interface CanvasShadowState {
  blur: number;
  color: string;
  ox: number;
  oy: number;
}

/** 按透明度合成 CSS 颜色（alpha ≥ 1 原样返回） */
function withAlphaColor(color: string, alpha: number): string {
  if (alpha >= 1) return color;
  const rgb = hexToRgb(color);
  if (!rgb) return color;
  return `rgba(${rgb.r},${rgb.g},${rgb.b},${Math.max(0, Math.min(1, alpha))})`;
}

/** 由效果集合得到 canvas 阴影参数：outerShdw 优先（dir 单位度，顺时针，0 = 向右），其次 glow（零偏移环绕） */
function shadowStateOf(effects: SlideEffects | undefined): CanvasShadowState | null {
  if (!effects) return null;
  if (effects.outerShdw) {
    const s = effects.outerShdw;
    const rad = (s.dirDeg * Math.PI) / 180;
    return {
      blur: Math.max(0, s.blurPx),
      color: withAlphaColor(s.color, s.alpha),
      ox: Math.cos(rad) * s.distPx,
      oy: Math.sin(rad) * s.distPx
    };
  }
  if (effects.glow) {
    const g = effects.glow;
    return { blur: Math.max(0, g.radPx), color: withAlphaColor(g.color, g.alpha), ox: 0, oy: 0 };
  }
  return null;
}

/** 设置 / 清除 canvas 阴影状态（传 null 清除，避免影响后续绘制） */
function setShadowState(ctx: CanvasRenderingContext2D, st: CanvasShadowState | null): void {
  ctx.shadowBlur = st ? st.blur : 0;
  ctx.shadowColor = st ? st.color : "rgba(0,0,0,0)";
  ctx.shadowOffsetX = st ? st.ox : 0;
  ctx.shadowOffsetY = st ? st.oy : 0;
}

/** 文本绘制用的阴影状态：显式效果 > ppt shadow（暗色投影）> ppt emboss（左上高光） */
function textShadowStateOf(spec: FontSpec, bodyEffects: SlideEffects | undefined): CanvasShadowState | null {
  const explicit = shadowStateOf(spec.effects ?? bodyEffects);
  if (explicit) return explicit;
  if (spec.shadow) return { blur: 2, color: "rgba(0,0,0,0.45)", ox: 1, oy: 1 };
  if (spec.emboss) return { blur: 0, color: "rgba(255,255,255,0.85)", ox: -1, oy: -1 };
  return null;
}

const SPACE_RE = /^[ \t\u00a0\u3000]+$/;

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

/** 通用标点（中文弯引号 “”‘’、破折号 —、省略号 …、间隔号 · 等）：含东亚文字的段落中随 ea 字体绘制 */
function isEaCommonPunctCp(cp: number): boolean {
  return cp === 0x00b7 || (cp >= 0x2013 && cp <= 0x201f) || cp === 0x2025 || cp === 0x2026 || cp === 0x30fb;
}

function hasCjkText(text: string): boolean {
  for (const ch of text) if (isCjkCp(ch.codePointAt(0)!)) return true;
  return false;
}

/** 按字符归属选择字体：CJK 字符与含东亚文字段落中的中文标点用 ea 字体，其余保持 latin 字体 */
function specForText(spec: FontSpec, text: string, eaPunct: boolean): FontSpec {
  if (!spec.familyEa || spec.familyEa === spec.family) return spec;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (isCjkCp(cp) || (eaPunct && isEaCommonPunctCp(cp))) return { ...spec, family: spec.familyEa };
  }
  return spec;
}

/** 断行单元：CJK 逐字、空白合并、西文按词 */
function tokenize(text: string): string[] {
  const tokens: string[] = [];
  let word = "";
  const flush = () => {
    if (word) {
      tokens.push(word);
      word = "";
    }
  };
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (ch === " " || ch === "\t" || ch === "\u00a0" || ch === "\u3000") {
      flush();
      const last = tokens[tokens.length - 1];
      if (last !== undefined && SPACE_RE.test(last)) tokens[tokens.length - 1] = last + ch;
      else tokens.push(ch);
    } else if (isCjkCp(cp) || NO_LINE_START.includes(ch) || "（〔［｛〈《「『【〘〖〝‘“｟«([{".includes(ch)) {
      flush();
      tokens.push(ch);
    } else {
      word += ch;
    }
  }
  flush();
  return tokens;
}

let measureCanvasCtx: CanvasRenderingContext2D | null | undefined;
function measureCtx(): CanvasRenderingContext2D | null {
  if (measureCanvasCtx !== undefined) return measureCanvasCtx;
  try {
    measureCanvasCtx = typeof document !== "undefined" ? document.createElement("canvas").getContext("2d") : null;
  } catch {
    measureCanvasCtx = null;
  }
  return measureCanvasCtx;
}

const widthCache = new Map<string, number>();

function measureWidth(text: string, spec: FontSpec): number {
  if (!text) return 0;
  const key = `${spec.italic ? "i" : ""}${spec.bold ? "b" : ""}${spec.px.toFixed(2)}|${spec.family}|${text}`;
  const cached = widthCache.get(key);
  if (cached !== undefined) return cached;
  let w: number;
  const ctx = measureCtx();
  if (ctx) {
    ctx.font = `${spec.italic ? "italic " : ""}${spec.bold ? "bold " : ""}${spec.px}px ${spec.family}`;
    w = ctx.measureText(text).width;
  } else {
    let em = 0;
    for (const ch of text) {
      const cp = ch.codePointAt(0)!;
      if (cp >= 0x2e80) em += 1;
      else if (ch === " ") em += 0.28;
      else em += 0.55;
    }
    w = em * spec.px * (spec.bold ? 1.04 : 1);
  }
  if (widthCache.size > 20000) widthCache.clear();
  widthCache.set(key, w);
  return w;
}

interface LayoutToken {
  text: string;
  spec: FontSpec;
  w: number;
}

interface LayoutLine {
  tokens: LayoutToken[];
  width: number;
  height: number;
  /** 行顶到文字基线的距离 */
  baseline: number;
}

interface LayoutPara {
  lines: LayoutLine[];
  textX: number;
  align: "left" | "center" | "right" | "justify";
  bullet?: { char: string; x: number; spec: FontSpec };
  spaceBefore: number;
  spaceAfter: number;
}

interface TextLayout {
  paras: LayoutPara[];
  height: number;
  innerW: number;
  insets: [number, number, number, number];
}

function layoutText(body: SlideTextBody, boxW: number, boxH: number): TextLayout {
  const insets = body.insets ?? DEFAULT_INSETS;
  const innerW = Math.max(0, boxW - insets[0] - insets[2]);
  const innerH = Math.max(0, boxH - insets[1] - insets[3]);
  const lnRed = Math.max(0, Math.min(0.9, body.lnSpcReduction ?? 0));
  const build = (scale: number): TextLayout => {
    const paras: LayoutPara[] = [];
    let height = 0;
    for (let i = 0; i < body.paragraphs.length; i++) {
      const lp = layoutParagraph(body.paragraphs[i], innerW, body.wrap !== false, scale, lnRed);
      // 首段段前距不生效（与 PowerPoint 一致），否则首行相对参照物整体下移
      if (i === 0) lp.spaceBefore = 0;
      paras.push(lp);
      height += lp.spaceBefore + lp.lines.reduce((s, l) => s + l.height, 0) + lp.spaceAfter;
    }
    return { paras, height, innerW, insets };
  };
  let layout = build(1);
  if (body.autofit === "norm" && innerH > 0 && layout.height > innerH + 0.5) {
    const scale = Math.max(0.5, innerH / layout.height);
    layout = build(scale);
  }
  return layout;
}

function layoutParagraph(para: SlideParagraph, innerW: number, wrap: boolean, scale: number, lnRed = 0): LayoutPara {
  const level = para.level ?? 0;
  const marginLeft = para.marginLeftPx ?? level * 38;
  const basePx = firstRunPx(para) * scale;
  const bulletOn = !!para.bullet;
  const bulletFontPx = basePx;
  // DrawingML 语义：段落正文（含续行）左边界为 marL，首行项目符号位于 marL + indent
  // （indent 通常为负值形成悬挂缩进）。缺少 indent 时按默认悬挂近似：符号落在 marL 左侧。
  const textX = marginLeft;
  const indent = para.indentPx;
  let bulletX = marginLeft + (indent ?? 0);
  if (bulletOn && (indent === undefined || indent >= 0)) {
    bulletX = marginLeft - Math.max(12, Math.min(bulletFontPx, 24));
  }
  const availW = Math.max(0, (wrap ? innerW : 1e6) - textX);
  const align = para.align ?? "left";

  const lines: LayoutLine[] = [];
  let cur: LayoutToken[] = [];
  let curW = 0;
  let curMaxPx = basePx;

  const spacingFactor = para.lineSpacing ?? 1;
  const lineHeightOf = (maxPx: number): number => {
    const red = 1 - lnRed;
    if (para.lineSpacingPt != null) return Math.max(maxPx, ptToPx(para.lineSpacingPt) * scale * red);
    return Math.max(maxPx * 1.2 * spacingFactor * red, 1);
  };
  // lnSpc < 100% 压缩行高时，PowerPoint 将缩减全部落在基线上方（基线以下固定保留 0.2×默认行高），
  // 否则文字相对行盒偏低
  const baselineOf = (lh: number, maxPx: number): number =>
    para.lineSpacingPt == null && para.lineSpacing != null && para.lineSpacing < 1 ? Math.max(0, lh - maxPx * 0.24) : lh * 0.8;
  const flush = (forceHeightPx?: number) => {
    const maxPx = forceHeightPx ?? (cur.length > 0 ? curMaxPx : basePx);
    const lh = lineHeightOf(maxPx);
    lines.push({ tokens: cur, width: curW, height: lh, baseline: baselineOf(lh, maxPx) });
    cur = [];
    curW = 0;
    curMaxPx = basePx;
  };

  // 段落含东亚文字时，通用标点（“”‘’—…等）按 PowerPoint 语言规则归 ea 字体
  const eaPunct = para.runs.some(r => hasCjkText(r.text));
  let firstTokenSpec: FontSpec | undefined;
  const pushTokens = (run: SlideRun) => {
    const spec = specOf(run, scale);
    const segments = run.text.replace(/\r\n?/g, "\n").split("\n");
    segments.forEach((seg, si) => {
      if (si > 0) flush();
      if (seg === "") return;
      for (const tok of tokenize(seg)) {
        const isSpace = SPACE_RE.test(tok);
        const ts = isSpace ? spec : specForText(spec, tok, eaPunct);
        if (!isSpace && !firstTokenSpec) firstTokenSpec = ts;
        const w = measureWidth(tok, ts);
        if (wrap && cur.length > 0 && curW + w > availW + 0.01) {
          const firstChar = Array.from(tok)[0] ?? "";
          if (!isSpace && NO_LINE_START.includes(firstChar)) {
            cur.push({ text: tok, spec: ts, w });
            curW += w;
            curMaxPx = Math.max(curMaxPx, ts.px);
            flush();
            continue;
          }
          flush();
          if (isSpace) continue;
        }
        if (wrap && w > availW + 0.01 && !isSpace && cur.length === 0) {
          // 超长词按字符硬拆
          for (const ch of Array.from(tok)) {
            const cs = specForText(spec, ch, eaPunct);
            if (!firstTokenSpec) firstTokenSpec = cs;
            const cw = measureWidth(ch, cs);
            if (cur.length > 0 && curW + cw > availW + 0.01) flush();
            cur.push({ text: ch, spec: cs, w: cw });
            curW += cw;
            curMaxPx = Math.max(curMaxPx, cs.px);
          }
          continue;
        }
        cur.push({ text: tok, spec: ts, w });
        curW += w;
        curMaxPx = Math.max(curMaxPx, ts.px);
      }
    });
  };
  for (const run of para.runs) pushTokens(run);
  flush();

  const out: LayoutPara = {
    lines,
    textX,
    align,
    spaceBefore: ptToPx(para.spaceBeforePt ?? 0) * scale,
    spaceAfter: ptToPx(para.spaceAfterPt ?? 0) * scale
  };
  if (bulletOn) {
    const baseSpec = firstTokenSpec ?? specOf({ text: "", sizePt: para.runs[0]?.sizePt ?? 18 }, scale);
    out.bullet = {
      char: para.bulletChar ?? "•",
      x: bulletX,
      spec: para.bulletColor ? { ...baseSpec, color: para.bulletColor } : baseSpec
    };
  }
  return out;
}

function firstRunPx(para: SlideParagraph): number {
  for (const r of para.runs) {
    if (r.text !== "") return ptToPx(r.sizePt ?? 18);
  }
  return ptToPx(para.runs[0]?.sizePt ?? 18);
}

function setFont(ctx: CanvasRenderingContext2D, spec: FontSpec): void {
  ctx.font = `${spec.italic ? "italic " : ""}${spec.bold ? "bold " : ""}${spec.px}px ${spec.family}`;
}

/** 字形视觉轮廓中心相对基线的向上距离（px）；运行环境不提供实际字形边界时返回 null */
function glyphCenterOffset(ctx: CanvasRenderingContext2D, text: string): number | null {
  const m = ctx.measureText(text);
  const asc = m.actualBoundingBoxAscent;
  const desc = m.actualBoundingBoxDescent;
  if (typeof asc !== "number" || typeof desc !== "number" || !Number.isFinite(asc) || !Number.isFinite(desc)) return null;
  return (asc - desc) / 2;
}

/** 行视觉中心参照：取该行字号最大的非空白片段 */
function anchorTokenOf(line: LayoutLine): LayoutToken | undefined {
  let anchor: LayoutToken | undefined;
  for (const tok of line.tokens) {
    if (tok.text.trim() === "") continue;
    if (!anchor || tok.spec.px > anchor.spec.px) anchor = tok;
  }
  return anchor ?? line.tokens[0];
}

/** 绘制文本体，返回文本内容总高度 */
function paintTextBody(ctx: CanvasRenderingContext2D, body: SlideTextBody, box: { x: number; y: number; w: number; h: number }): number {
  if (body.vert === "vert") return paintVertical(ctx, body, box);
  if (body.vert === "vert270") return paintVert270(ctx, body, box);
  return paintHorizontal(ctx, body, box);
}

/** 横排文本绘制（vert270 旋转后复用），返回布局总高度 */
function paintHorizontal(ctx: CanvasRenderingContext2D, body: SlideTextBody, box: { x: number; y: number; w: number; h: number }): number {
  const layout = layoutText(body, box.w, box.h);
  const innerH = box.h - layout.insets[1] - layout.insets[3];
  let y = box.y + layout.insets[1];
  if (body.anchor === "middle") y += Math.max(0, (innerH - layout.height) / 2);
  else if (body.anchor === "bottom") y += Math.max(0, innerH - layout.height);
  const baseX = box.x + layout.insets[0];

  for (const para of layout.paras) {
    y += para.spaceBefore;
    // 项目符号画在段落第一行
    if (para.bullet) {
      const firstLine = para.lines[0];
      const lh = firstLine?.height ?? para.bullet.spec.px * 1.2;
      const bulletFont = `${para.bullet.spec.px}px ${para.bullet.spec.family}`;
      // 符号字形视觉中心对齐首行文字字形视觉中心：Wingdings 映射出的 ■ 等符号与汉字重心不同，
      // 且倍数行距时文字中心低于行盒中线，只对齐行盒中线会偏高
      ctx.font = bulletFont;
      const bulletCenter = glyphCenterOffset(ctx, para.bullet.char);
      const anchor = firstLine ? anchorTokenOf(firstLine) : undefined;
      let baselineY = y + (firstLine?.baseline ?? lh * 0.8);
      if (bulletCenter != null && firstLine && anchor) {
        setFont(ctx, anchor.spec);
        const textCenter = glyphCenterOffset(ctx, anchor.text);
        if (textCenter != null) baselineY = y + firstLine.baseline + bulletCenter - textCenter;
        ctx.font = bulletFont;
      }
      ctx.fillStyle = para.bullet.spec.color;
      ctx.textBaseline = "alphabetic";
      ctx.textAlign = "left";
      setShadowState(ctx, null);
      ctx.fillText(para.bullet.char, baseX + para.bullet.x, baselineY);
    }
    for (const line of para.lines) {
      let x = baseX + para.textX;
      if (para.align === "center") x += (layout.innerW - para.textX - line.width) / 2;
      else if (para.align === "right") x += layout.innerW - para.textX - line.width;
      const baselineY = y + line.baseline;
      for (const tok of line.tokens) {
        const spec = tok.spec;
        const dy = spec.baseline ? -(spec.baseline / 100) * spec.px : 0;
        if (spec.highlight) {
          setShadowState(ctx, null);
          ctx.fillStyle = spec.highlight;
          ctx.fillRect(x, y + (line.height - spec.px) / 2, tok.w, spec.px);
        }
        setFont(ctx, spec);
        ctx.fillStyle = spec.color;
        ctx.textBaseline = "alphabetic";
        ctx.textAlign = "left";
        setShadowState(ctx, textShadowStateOf(spec, body.effects));
        ctx.fillText(tok.text, x, baselineY + dy);
        if (spec.underline) {
          setShadowState(ctx, null);
          ctx.strokeStyle = spec.color;
          ctx.lineWidth = Math.max(1, spec.px / 15);
          ctx.beginPath();
          ctx.moveTo(x, baselineY + dy + spec.px * 0.1);
          ctx.lineTo(x + tok.w, baselineY + dy + spec.px * 0.1);
          ctx.stroke();
        }
        if (spec.strike) {
          setShadowState(ctx, null);
          ctx.strokeStyle = spec.color;
          ctx.lineWidth = Math.max(1, spec.px / 15);
          ctx.beginPath();
          ctx.moveTo(x, baselineY + dy - spec.px * 0.3);
          ctx.lineTo(x + tok.w, baselineY + dy - spec.px * 0.3);
          ctx.stroke();
        }
        x += tok.w;
      }
      y += line.height;
    }
    y += para.spaceAfter;
  }
  setShadowState(ctx, null);
  return layout.height;
}

/* ───────────────────────── 竖排文本（vert / vert270） ───────────────────────── */

/** 竖排列内字符单元 */
interface VCharCell {
  text: string;
  spec: FontSpec;
  /** 相对列顶的纵向偏移 */
  y: number;
  /** 占用高度 */
  adv: number;
  /** 横排测量宽度（用于列宽与横向居中） */
  w: number;
}

interface VColumn {
  cells: VCharCell[];
  width: number;
  height: number;
}

interface VLayout {
  columns: VColumn[];
  totalWidth: number;
  innerW: number;
  innerH: number;
  insets: [number, number, number, number];
  scale: number;
}

/**
 * vert 竖排布局：字符直立、自上而下逐字排列，列满后换列（多列从右向左）。
 * 列高按内容区高度约束，wrap=false 时列内不自动换列；每段从新列开始，项目符号置于列首。
 */
function layoutVertical(body: SlideTextBody, boxW: number, boxH: number, scale: number): VLayout {
  const insets = body.insets ?? DEFAULT_INSETS;
  const innerW = Math.max(0, boxW - insets[0] - insets[2]);
  const innerH = Math.max(0, boxH - insets[1] - insets[3]);
  const columns: VColumn[] = [];
  const newCol = (): VColumn => {
    const c: VColumn = { cells: [], width: 0, height: 0 };
    columns.push(c);
    return c;
  };
  const push = (c: VColumn, cell: VCharCell) => {
    cell.y = c.height;
    c.cells.push(cell);
    c.height += cell.adv;
    c.width = Math.max(c.width, cell.w);
  };
  const wrap = body.wrap !== false;
  const eaPunct = body.paragraphs.some(p => p.runs.some(r => hasCjkText(r.text)));
  for (const para of body.paragraphs) {
    let col: VColumn | null = null;
    let bulletDone = false;
    const bulletChar = para.bullet ? (para.bulletChar ?? "•") : undefined;
    const ensureCol = (needH: number): VColumn => {
      if (!col || (wrap && col.cells.length > 0 && col.height + needH > innerH + 0.01)) col = newCol();
      return col;
    };
    for (const run of para.runs) {
      if (run.text === "") continue;
      const spec = specOf(run, scale);
      for (const ch of Array.from(run.text.replace(/\r\n?/g, "\n"))) {
        if (bulletChar && !bulletDone) {
          bulletDone = true;
          const bulletSpec = specOf({ text: "", sizePt: run.sizePt ?? 18 }, scale);
          const bspec = para.bulletColor ? { ...bulletSpec, color: para.bulletColor } : bulletSpec;
          const bch = ensureCol(bspec.px * 1.05);
          push(bch, {
            text: bulletChar,
            spec: bspec,
            y: 0,
            adv: bspec.px * 1.05,
            w: Math.max(measureWidth(bulletChar, bspec), bspec.px * 0.6)
          });
          if (ch === "\n") continue;
        }
        if (ch === "\n") {
          col = newCol();
          continue;
        }
        const isSpace = SPACE_RE.test(ch);
        const cs = specForText(spec, ch, eaPunct);
        // 竖排空格步进与 Office/WPS 一致取 0.3em，而非横排测宽；过大会把后续字符挤到下一列
        const adv = isSpace ? cs.px * 0.3 : Math.max(1, cs.px * 1.05);
        const c = ensureCol(adv);
        push(c, {
          text: isSpace ? "" : ch,
          spec: cs,
          y: 0,
          adv,
          w: isSpace ? cs.px * 0.3 : Math.max(measureWidth(ch, cs), cs.px * 0.5)
        });
      }
    }
    // 仅含项目符号的空段落：仍绘制符号
    if (bulletChar && !bulletDone) {
      const bulletSpec = specOf({ text: "", sizePt: para.runs[0]?.sizePt ?? 18 }, scale);
      const bspec = para.bulletColor ? { ...bulletSpec, color: para.bulletColor } : bulletSpec;
      const c = ensureCol(bspec.px * 1.05);
      push(c, {
        text: bulletChar,
        spec: bspec,
        y: 0,
        adv: bspec.px * 1.05,
        w: Math.max(measureWidth(bulletChar, bspec), bspec.px * 0.6)
      });
    }
  }
  const cols = columns.filter(c => c.cells.length > 0);
  let totalWidth = 0;
  for (const c of cols) totalWidth += Math.max(c.width, 1);
  return { columns: cols, totalWidth, innerW, innerH, insets, scale };
}

/** vert 竖排绘制：字符直立，逐字自上而下，多列从右向左换列；保留 run 级样式 */
function paintVertical(ctx: CanvasRenderingContext2D, body: SlideTextBody, box: { x: number; y: number; w: number; h: number }): number {
  let layout = layoutVertical(body, box.w, box.h, 1);
  if (body.autofit === "norm" && layout.innerW > 0 && layout.totalWidth > layout.innerW + 0.5) {
    const scale = Math.max(0.3, layout.innerW / layout.totalWidth);
    layout = layoutVertical(body, box.w, box.h, scale);
  }
  const { insets, innerW, innerH } = layout;
  const anchor = body.anchor ?? "top";
  // 自内容区右缘起，逐列向左排布
  let xRight = box.x + box.w - insets[2];
  ctx.save();
  for (const col of layout.columns) {
    const colW = Math.max(col.width, 1);
    const colX = xRight - colW;
    let y0 = box.y + insets[1];
    if (anchor === "middle") y0 += Math.max(0, (innerH - col.height) / 2);
    else if (anchor === "bottom") y0 += Math.max(0, innerH - col.height);
    for (const cell of col.cells) {
      if (!cell.text) continue;
      const spec = cell.spec;
      const top = y0 + cell.y;
      const baselineY = top + spec.px * 0.88;
      const shift = spec.baseline ? -(spec.baseline / 100) * spec.px * 0.4 : 0;
      const drawX = colX + Math.max(0, (colW - Math.min(cell.w, colW)) / 2) + shift;
      if (spec.highlight) {
        setShadowState(ctx, null);
        ctx.fillStyle = spec.highlight;
        ctx.fillRect(colX, top, colW, cell.adv);
      }
      setFont(ctx, spec);
      ctx.fillStyle = spec.color;
      ctx.textBaseline = "alphabetic";
      ctx.textAlign = "left";
      setShadowState(ctx, textShadowStateOf(spec, body.effects));
      ctx.fillText(cell.text, drawX, baselineY);
      if (spec.underline || spec.strike) {
        setShadowState(ctx, null);
        ctx.strokeStyle = spec.color;
        ctx.lineWidth = Math.max(1, spec.px / 15);
        if (spec.underline) {
          // 竖排下划线：字符右侧竖线
          const ux = colX + colW - Math.max(1, spec.px * 0.12);
          ctx.beginPath();
          ctx.moveTo(ux, top + spec.px * 0.1);
          ctx.lineTo(ux, top + spec.px * 0.9);
          ctx.stroke();
        }
        if (spec.strike) {
          // 竖排删除线：字符中线竖线
          const sx = colX + colW / 2;
          ctx.beginPath();
          ctx.moveTo(sx, top + spec.px * 0.1);
          ctx.lineTo(sx, top + spec.px * 0.9);
          ctx.stroke();
        }
      }
    }
    xRight -= colW;
  }
  ctx.restore();
  setShadowState(ctx, null);
  return layout.columns.reduce((m, c) => Math.max(m, c.height), 0);
}

/** vert270 绘制：文字整体旋转 270°（等价横排文本逆时针旋转 90°，自下向上阅读） */
function paintVert270(ctx: CanvasRenderingContext2D, body: SlideTextBody, box: { x: number; y: number; w: number; h: number }): number {
  ctx.save();
  // 旋转 -90°：新坐标系 (x', y') → 原坐标 (box.x + y', box.y + box.h - x')，区域为宽 box.h、高 box.w
  ctx.translate(box.x, box.y + box.h);
  ctx.rotate(-Math.PI / 2);
  const height = paintHorizontal(ctx, body, { x: 0, y: 0, w: box.h, h: box.w });
  ctx.restore();
  setShadowState(ctx, null);
  return height;
}

/* ───────────────────────── 形状绘制 ───────────────────────── */

function isLinePreset(preset: string): boolean {
  return /^(line|straightConnector|bentConnector|curvedConnector)/i.test(preset);
}

interface PaintedPath {
  cmds: PathCmd[];
  fill: boolean;
  stroke: boolean;
}

/** 解析形状几何为路径列表（精确几何引擎；路径已平移到画布绝对坐标；未知预设回退矩形并告警一次） */
function resolveShapePaths(el: SlideShape, w: number, h: number, env: DrawEnv): { paths: PaintedPath[]; line: boolean } {
  const geometry = el.geometry;
  const toAbs = (cmds: PathCmd[]): PathCmd[] =>
    el.x === 0 && el.y === 0 ? cmds : transformPath(cmds, translateMatrix(el.x, el.y));
  if (geometry && geometry.kind === "cust") {
    const resolved = resolveCustomGeometry(geometry.paths, w, h, geometry.adj);
    return { paths: resolved.map(p => ({ cmds: toAbs(p.cmds), fill: p.fill, stroke: p.stroke })), line: false };
  }
  const preset = geometry && geometry.kind === "prst" ? geometry.prst : el.preset;
  const adj = geometry && geometry.kind === "prst" ? geometry.adj : undefined;
  const geo = resolvePresetGeometry(preset, w, h, adj);
  if (geo) {
    const line = isLinePreset(preset);
    return { paths: geo.paths.map(p => ({ cmds: toAbs(p.cmds), fill: p.fill, stroke: p.stroke })), line };
  }
  if (!env.warnedPresets.has(preset)) {
    env.warnedPresets.add(preset);
    env.host.warn("slide.shape", `形状预设 ${preset} 暂不支持，已按矩形近似绘制`);
  }
  return { paths: [{ cmds: rectCmds(el.x, el.y, w, h), fill: true, stroke: true }], line: false };
}

/** 组变换线性部分的平均缩放因子：线宽/虚线等屏幕像素量纲属性需除以它，抵消 ctx.transform 的缩放 */
function groupScaleOf(gt: SlideTransform | undefined): number {
  if (!gt) return 1;
  const s = Math.sqrt(Math.abs(gt.a * gt.d - gt.b * gt.c));
  return s > 1e-6 ? s : 1;
}

function applyLineDash(ctx: CanvasRenderingContext2D, line: SlideLine, scale = 1): void {
  if (typeof ctx.setLineDash !== "function") return;
  const w = line.widthPx / scale;
  if (line.dash === "dash") ctx.setLineDash([w * 4, w * 3]);
  else if (line.dash === "dot") ctx.setLineDash([w, w * 3]);
  else if (line.dash === "dashDot") ctx.setLineDash([w * 4, w * 2, w, w * 2]);
  else ctx.setLineDash([]);
}

function gradientStopsOf(grad: SlideGradient): SlideGradientStop[] {
  if (grad.stops && grad.stops.length > 0) {
    return grad.stops.slice().sort((a, b) => a.pos - b.pos);
  }
  const stops: SlideGradientStop[] = [];
  if (grad.from) stops.push({ pos: 0, color: grad.from });
  if (grad.to) stops.push({ pos: 1, color: grad.to });
  if (stops.length === 1) stops.push({ pos: 1, color: stops[0].color });
  return stops;
}

function gradientStopColor(stop: SlideGradientStop): string {
  const alpha = stop.alpha ?? 1;
  if (alpha >= 1) return stop.color;
  const rgb = hexToRgb(stop.color);
  if (!rgb) return stop.color;
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${rgb.r},${rgb.g},${rgb.b},${a})`;
}

function addStops(g: CanvasGradient, stops: SlideGradientStop[]): void {
  for (const s of stops) {
    try {
      g.addColorStop(Math.max(0, Math.min(1, s.pos)), gradientStopColor(s));
    } catch {
      /* 非法色标忽略 */
    }
  }
}

function makeFillStyle(ctx: CanvasRenderingContext2D, grad: SlideGradient, x: number, y: number, w: number, h: number): string | CanvasGradient {
  const stops = gradientStopsOf(grad);
  if (stops.length === 0) return "transparent";
  if (stops.length === 1) return gradientStopColor(stops[0]);
  if (grad.kind === "radial" || grad.kind === "path") {
    const radial = (ctx as unknown as { createRadialGradient?: typeof ctx.createRadialGradient }).createRadialGradient;
    if (typeof radial === "function") {
      const f = grad.focus;
      const fx = f ? (f.l + (1 - f.r)) / 2 : 0.5;
      const fy = f ? (f.t + (1 - f.b)) / 2 : 0.5;
      const cx = x + fx * w;
      const cy = y + fy * h;
      const r = Math.max(1, Math.hypot(w, h) / 2);
      const g = radial.call(ctx, cx, cy, 0, cx, cy, r) as CanvasGradient | undefined;
      if (g && typeof g.addColorStop === "function") {
        addStops(g, stops);
        return g;
      }
    }
  }
  if (typeof ctx.createLinearGradient !== "function") return gradientStopColor(stops[0]);
  const a = ((grad.angleDeg ?? 90) * Math.PI) / 180;
  const dx = Math.sin(a);
  const dy = -Math.cos(a);
  const cx = x + w / 2;
  const cy = y + h / 2;
  const len = Math.abs(w * dx) + Math.abs(h * dy);
  const g = ctx.createLinearGradient(cx - (dx * len) / 2, cy - (dy * len) / 2, cx + (dx * len) / 2, cy + (dy * len) / 2);
  if (!g || typeof g.addColorStop !== "function") return gradientStopColor(stops[0]);
  addStops(g, stops);
  return g;
}

/** 已就绪的图片源：光栅/SVG 为 HTMLImageElement 或 ImageBitmap，EMF/WMF/TIFF/DIB 解码为离屏 canvas */
type ImageSource = HTMLImageElement | HTMLCanvasElement | ImageBitmap;
type ImageState = ImageSource | "failed" | "loading";

/** 读取图片源的像素尺寸（canvas 用物理像素宽高，img 优先用 naturalWidth/Height） */
function imageSourceSize(src: ImageSource): { w: number; h: number } {
  const s = src as { naturalWidth?: number; naturalHeight?: number; width?: number; height?: number };
  return { w: src ? Number(s.naturalWidth || s.width || 0) : 0, h: src ? Number(s.naturalHeight || s.height || 0) : 0 };
}

interface PptImageHit {
  asset: string;
  /** 变换后图片四角（画布 CSS 像素坐标，顺序：左上、右上、右下、左下） */
  points: [number, number][];
}

interface DrawEnv {
  ctx: CanvasRenderingContext2D;
  doc: SlideDeckDoc;
  host: RenderHost;
  images: Map<string, ImageState>;
  warnedPresets: Set<string>;
  onImageLoaded: () => void;
  destroyed: () => boolean;
  /** 当前画布缩放倍率（zoom），用于把命中区域换算到 CSS 像素 */
  zoom: number;
  imageHits: PptImageHit[];
  /** 当前页绘制中遇到仍在异步加载的图片资源键，用于页面加载提示 */
  pendingImages?: Set<string>;
}

/** 记录图片元素的命中四边形（与 drawImage/drawShape 的旋转、翻转、组变换及画布 zoom 保持一致） */
function recordImageHit(
  env: DrawEnv,
  assetKey: string,
  rect: { x: number; y: number; w: number; h: number },
  transform?: { rotation?: number; flipH?: boolean; flipV?: boolean; groupTransform?: SlideTransform }
): void {
  const rot = transform && transform.rotation ? transform.rotation : 0;
  const flipH = !!(transform && transform.flipH);
  const flipV = !!(transform && transform.flipV);
  const gt = transform && transform.groupTransform;
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const rad = (rot * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const mapPoint = (px: number, py: number): [number, number] => {
    let ux = px;
    let uy = py;
    if (rot || flipH || flipV) {
      let lx = px - cx;
      let ly = py - cy;
      if (flipH) lx = -lx;
      if (flipV) ly = -ly;
      if (rot) {
        const nx = lx * cos - ly * sin;
        const ny = lx * sin + ly * cos;
        lx = nx;
        ly = ny;
      }
      ux = lx + cx;
      uy = ly + cy;
    }
    if (gt) {
      const gx = gt.a * ux + gt.c * uy + gt.e;
      const gy = gt.b * ux + gt.d * uy + gt.f;
      ux = gx;
      uy = gy;
    }
    return [ux * env.zoom, uy * env.zoom];
  };
  env.imageHits.push({
    asset: assetKey,
    points: [
      mapPoint(rect.x, rect.y),
      mapPoint(rect.x + rect.w, rect.y),
      mapPoint(rect.x + rect.w, rect.y + rect.h),
      mapPoint(rect.x, rect.y + rect.h)
    ]
  });
}

/** 将栅格解码结果（TIFF / 裸 DIB）转为离屏 canvas；无 canvas 环境或解码失败返回 "failed" */
function rasterAssetToState(data: Uint8Array, decode: (d: Uint8Array) => { width: number; height: number; data: Uint8ClampedArray } | null): ImageState {
  try {
    const r = decode(data);
    if (!r || r.width <= 0 || r.height <= 0) return "failed";
    const canvas = rasterToCanvas(r, r.width, r.height);
    return canvas ?? "failed";
  } catch {
    return "failed";
  }
}

/** 将矢量图（EMF/WMF）同步解码为离屏 canvas；无 canvas 环境或解析失败返回 "failed" */
function metafileAssetToState(data: Uint8Array, env: DrawEnv): ImageState {
  try {
    const mf = parseMetafile(data);
    // 以元文件自身逻辑尺寸作为绘制基准（限制上限避免超大离屏画布）
    const lw = Math.max(1, Math.min(Math.round(mf?.width ?? 256) || 256, 1024));
    const lh = Math.max(1, Math.min(Math.round(mf?.height ?? 192) || 192, 1024));
    const canvas = renderMetafileToCanvas(data, lw, lh, {
      scale: 2,
      onWarn: (code, message) => env.host.warn(code, message)
    });
    return canvas ?? "failed";
  } catch {
    return "failed";
  }
}

/** core 约定接口：PICT → 离屏 canvas（渲染失败 / 无 document 返回 null） */
type PictRenderer = (
  data: Uint8Array,
  width: number,
  height: number,
  opts?: { scale?: number; onWarn?: (code: string, message: string) => void }
) => HTMLCanvasElement | null;

/** 将 PICT 图片同步渲染为离屏 canvas；core 未导出 renderPictToCanvas 或渲染失败返回 "failed" */
function pictAssetToState(data: Uint8Array, env: DrawEnv): ImageState {
  const renderPict = (core as unknown as { renderPictToCanvas?: PictRenderer }).renderPictToCanvas;
  if (typeof renderPict !== "function") return "failed";
  try {
    // PICT 自带画框尺寸，宽高作为基准画布尺寸（由图像源尺寸映射到元素框）
    const canvas = renderPict(data, 512, 384, {
      onWarn: (code, message) => env.host.warn(code, message)
    });
    return canvas ?? "failed";
  } catch {
    return "failed";
  }
}

/** 图片源最大边长：超过后按比例降采样，避免超大位图长时间解码与占用过多内存 */
const IMAGE_MAX_EDGE = 2560;

/** 释放图片源持有的原生资源（仅 ImageBitmap 需要显式关闭） */
function releaseImageSource(src: ImageState | undefined): void {
  if (typeof ImageBitmap !== "undefined" && src instanceof ImageBitmap) src.close();
}

/**
 * 异步解码图片元素：位图类 MIME 优先经 createImageBitmap 在工作线程解码并按需降采样，
 * 避免超大 PNG 在 drawImage 时于主线程同步解码造成卡顿；不支持或失败时回退为 img.decode()/原图。
 */
function decodeImageElement(img: HTMLImageElement, mime: string): Promise<HTMLImageElement | ImageBitmap> {
  const fallback = (): Promise<HTMLImageElement> => {
    const decode = (img as HTMLImageElement & { decode?: () => Promise<void> }).decode;
    if (typeof decode !== "function") return Promise.resolve(img);
    try {
      return decode.call(img).then(
        () => img,
        () => img
      );
    } catch {
      return Promise.resolve(img);
    }
  };
  if (mime === "image/gif" || mime === "image/svg+xml" || typeof createImageBitmap !== "function") return fallback();
  const nw = img.naturalWidth || img.width || 0;
  const nh = img.naturalHeight || img.height || 0;
  const max = Math.max(nw, nh);
  const opts: ImageBitmapOptions | undefined =
    nw > 0 && nh > 0 && max > IMAGE_MAX_EDGE
      ? {
          resizeWidth: Math.max(1, Math.round((nw * IMAGE_MAX_EDGE) / max)),
          resizeHeight: Math.max(1, Math.round((nh * IMAGE_MAX_EDGE) / max)),
          resizeQuality: "high"
        }
      : undefined;
  try {
    return (opts ? createImageBitmap(img, opts) : createImageBitmap(img)).catch(fallback);
  } catch {
    return fallback();
  }
}

/** 获取图片加载状态（缓存 + 解码/异步加载 + 完成后触发重绘）；同一资源键只解码一次 */
function ensureImageLoaded(assetKey: string, env: DrawEnv): ImageState | undefined {
  const asset: SlideAsset | undefined = env.doc.assets[assetKey];
  let state = env.images.get(assetKey);
  if (asset && state === undefined) {
    if (!asset.data) {
      // 稀疏模式延迟资产：解析阶段未读取字节，渲染期经 AssetStore.load 按需取回后回填并重绘
      if (!asset.lazy || typeof env.host.assets.load !== "function") {
        env.images.set(assetKey, "failed");
        return "failed";
      }
      const lazyRef = asset.lazy;
      env.images.set(assetKey, "loading");
      env.host.assets
        .load(lazyRef)
        .then(bytes => {
          if (env.destroyed()) return;
          asset.data = bytes;
          if (!asset.mime) asset.mime = lazyRef.mime ?? "";
          env.images.delete(assetKey);
          env.onImageLoaded();
        })
        .catch(() => {
          env.images.set(assetKey, "failed");
          if (!env.destroyed()) env.onImageLoaded();
        });
      return "loading";
    }
    const data = asset.data;
    const mime = (asset.mime || "").toLowerCase();
    if (mime === "image/x-emf" || mime === "image/x-wmf") {
      // 矢量图：同步解码为离屏 canvas，无需异步等待与重绘
      state = metafileAssetToState(data, env);
      env.images.set(assetKey, state);
      return state;
    }
    if (mime === "image/x-pict") {
      // PICT（Mac 矢量图）：经 core 的 renderPictToCanvas 同步渲染为离屏 canvas
      state = pictAssetToState(data, env);
      env.images.set(assetKey, state);
      return state;
    }
    if (mime === "image/tiff" || mime === "image/x-dib") {
      // TIFF / 裸 DIB：解码为 RGBA 后落到离屏 canvas
      state = rasterAssetToState(data, mime === "image/tiff" ? decodeTiff : decodeBmp);
      env.images.set(assetKey, state);
      return state;
    }
    if (typeof Image === "undefined") {
      state = "failed";
    } else {
      const url = env.host.assets.resolve(data, asset.mime);
      if (!url) {
        state = "failed";
      } else {
        state = "loading";
        env.images.set(assetKey, state);
        const img = new Image();
        img.onload = () => {
          decodeImageElement(img, mime).then(
            src => {
              if (env.destroyed()) {
                releaseImageSource(src);
                return;
              }
              env.images.set(assetKey, src);
              env.onImageLoaded();
            },
            () => {
              if (env.destroyed()) return;
              env.images.set(assetKey, img);
              env.onImageLoaded();
            }
          );
        };
        img.onerror = () => {
          env.images.set(assetKey, "failed");
          if (!env.destroyed()) env.onImageLoaded();
        };
        img.src = url;
      }
    }
    if (state === "failed") env.images.set(assetKey, "failed");
    state = env.images.get(assetKey);
  }
  return state;
}

/** 图片填充（blipFill）：stretch / tile，调用方已按形状路径裁剪 */
function drawBlipFill(ctx: CanvasRenderingContext2D, fill: SlideBlipFill, x: number, y: number, w: number, h: number, env: DrawEnv): void {
  const state = ensureImageLoaded(fill.asset, env);
  if (state === "loading") env.pendingImages?.add(fill.asset);
  if (!state || state === "failed" || state === "loading") return;
  const img = state;
  const { w: nw, h: nh } = imageSourceSize(img);
  if (nw <= 0 || nh <= 0 || w <= 0 || h <= 0) return;
  const rect = fill.srcRect;
  const sx = rect ? nw * rect.l : 0;
  const sy = rect ? nh * rect.t : 0;
  const sw = Math.max(1, nw * (1 - (rect?.l ?? 0) - (rect?.r ?? 0)));
  const sh = Math.max(1, nh * (1 - (rect?.t ?? 0) - (rect?.b ?? 0)));
  if (fill.mode === "tile") {
    const tile = fill.tile ?? { sx: 1, sy: 1, tx: 0, ty: 0 };
    const tw = Math.max(1, sw * (tile.sx > 0 ? tile.sx : 1));
    const th = Math.max(1, sh * (tile.sy > 0 ? tile.sy : 1));
    let startX = tile.tx % tw;
    if (startX > 0) startX -= tw;
    let startY = tile.ty % th;
    if (startY > 0) startY -= th;
    let cols = 0;
    for (let px = x + startX; px < x + w && cols < 200; px += tw, cols++) {
      let rows = 0;
      for (let py = y + startY; py < y + h && rows < 200; py += th, rows++) {
        ctx.drawImage(img, sx, sy, sw, sh, px, py, tw, th);
      }
    }
    return;
  }
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

function drawShape(el: SlideShape, env: DrawEnv): void {
  const { ctx } = env;
  let w = el.w;
  let h = el.h;
  // spAutoFit：形状高度随文本增长
  if (el.text && el.text.autofit === "shape") {
    const lay = layoutText(el.text, w, 1e7);
    const need = lay.height + lay.insets[1] + lay.insets[3];
    if (need > h) h = need;
  }
  ctx.save();
  if (el.rotation || el.flipH || el.flipV) {
    const cx = el.x + w / 2;
    const cy = el.y + h / 2;
    ctx.translate(cx, cy);
    if (el.rotation) ctx.rotate((el.rotation * Math.PI) / 180);
    if (el.flipH || el.flipV) ctx.scale(el.flipH ? -1 : 1, el.flipV ? -1 : 1);
    ctx.translate(-cx, -cy);
  }
  if (el.opacity !== undefined) ctx.globalAlpha = Math.max(0, Math.min(1, el.opacity));

  const { paths, line: isLine } = resolveShapePaths(el, w, h, env);
  const hasFill = !!(el.fillImage || el.gradient || el.fill);
  const line: SlideLine | undefined = isLine ? (el.line ?? { color: "#000000", widthPx: 1 }) : el.line;
  // 组变换会通过 ctx.transform 缩放画布坐标系，线宽需按组缩放反算回屏幕像素
  const gs = groupScaleOf(el.groupTransform);
  // 形状外阴影 / 光晕（innerShdw 在填充描边后单独近似）
  const shapeShadow = shadowStateOf(el.effects);

  let fillHitRecorded = false;
  for (const p of paths) {
    if (p.cmds.length === 0) continue;
    if (p.fill && hasFill) {
      if (el.fillImage) {
        ctx.save();
        ctx.beginPath();
        paintPath(ctx, p.cmds);
        ctx.clip();
        setShadowState(ctx, null);
        drawBlipFill(ctx, el.fillImage, el.x, el.y, w, h, env);
        ctx.restore();
        if (!fillHitRecorded) {
          const st = env.images.get(el.fillImage.asset);
          if (st && st !== "failed" && st !== "loading") {
            fillHitRecorded = true;
            recordImageHit(env, el.fillImage.asset, { x: el.x, y: el.y, w, h }, {
              rotation: el.rotation,
              flipH: el.flipH,
              flipV: el.flipV,
              groupTransform: el.groupTransform
            });
          }
        }
      } else {
        const b = pathBounds(p.cmds);
        ctx.fillStyle = el.gradient ? makeFillStyle(ctx, el.gradient, b.x, b.y, b.w, b.h) : el.fill!;
        setShadowState(ctx, shapeShadow);
        ctx.beginPath();
        paintPath(ctx, p.cmds);
        ctx.fill();
        setShadowState(ctx, null);
      }
    }
    if (p.stroke && line) {
      ctx.strokeStyle = line.color ?? "#000000";
      ctx.lineWidth = line.widthPx / gs;
      applyLineDash(ctx, line, gs);
      setShadowState(ctx, shapeShadow);
      ctx.beginPath();
      paintPath(ctx, p.cmds);
      ctx.stroke();
      setShadowState(ctx, null);
    }
  }
  setShadowState(ctx, null);
  // 内阴影近似：裁剪到形状内部，沿轮廓描边并借阴影在内部形成暗边
  if (el.effects?.innerShdw) paintInnerShadow(ctx, paths, el.effects.innerShdw, gs);

  setShadowState(ctx, null);
  ctx.restore();
}

/**
 * 绘制形状文本（与几何分离，位于页面绝对坐标空间）：
 * - 不按形状几何路径裁剪（callout 等预设的路径只是装饰，不等于文本区）
 * - 不随形状 flip 镜像（OOXML 中 flip 只翻转几何）
 * - 组变换只映射文本框位置/尺寸，字号保持原始 pt 不缩放、字形不拉伸
 */
function drawShapeText(el: SlideShape, env: DrawEnv, originX = 0, originY = 0): void {
  const text = el.text;
  if (!text) return;
  const { ctx } = env;
  const gt = el.groupTransform;
  const rotRad = ((el.rotation ?? 0) * Math.PI) / 180;
  let cx = el.x + el.w / 2 + originX;
  let cy = el.y + el.h / 2 + originY;
  let w = el.w;
  let h = el.h;
  let angle = rotRad;
  if (gt) {
    const det = gt.a * gt.d - gt.b * gt.c;
    let groupRot: number;
    if (det >= 0) groupRot = Math.atan2(gt.b, gt.a);
    else if (Math.abs(gt.b) < 1e-9 && Math.abs(gt.c) < 1e-9) groupRot = 0;
    else groupRot = Math.atan2(-gt.b, -gt.a);
    const nx = gt.a * cx + gt.c * cy + gt.e;
    const ny = gt.b * cx + gt.d * cy + gt.f;
    angle = groupRot + rotRad;
    // 文字框在自身旋转坐标系下量取组变换的线性缩放量：R(-angle)·GT·R(rotRad)
    const cT = Math.cos(-angle);
    const sT = Math.sin(-angle);
    const cR = Math.cos(rotRad);
    const sR = Math.sin(rotRad);
    const axisLen = (vx: number, vy: number): number => {
      const rx = vx * cR - vy * sR;
      const ry = vx * sR + vy * cR;
      const gx = gt.a * rx + gt.c * ry;
      const gy = gt.b * rx + gt.d * ry;
      return Math.hypot(gx * cT - gy * sT, gx * sT + gy * cT);
    };
    w = el.w * axisLen(1, 0);
    h = el.h * axisLen(0, 1);
    cx = nx;
    cy = ny;
  }
  // spAutoFit：按绝对框宽重排后沿文字向下方向扩展高度
  if (text.autofit === "shape") {
    const lay = layoutText(text, w, 1e7);
    const need = lay.height + lay.insets[1] + lay.insets[3];
    if (need > h) {
      const d = (need - h) / 2;
      cx += -Math.sin(angle) * d;
      cy += Math.cos(angle) * d;
      h = need;
    }
  }
  ctx.save();
  if (el.opacity !== undefined) ctx.globalAlpha = Math.max(0, Math.min(1, el.opacity));
  if (angle !== 0) {
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    ctx.translate(-cx, -cy);
  }
  setShadowState(ctx, null);
  paintTextBody(ctx, text, { x: cx - w / 2, y: cy - h / 2, w, h });
  ctx.restore();
}

/** 内阴影近似：裁剪到形状路径内部，描边轮廓并让阴影落回内部形成内缘暗边（不崩溃、可恢复状态） */
function paintInnerShadow(ctx: CanvasRenderingContext2D, paths: PaintedPath[], eff: SlideShadowEffect, scale = 1): void {
  ctx.save();
  ctx.beginPath();
  for (const p of paths) paintPath(ctx, p.cmds);
  ctx.clip();
  const rad = (eff.dirDeg * Math.PI) / 180;
  const alpha = Math.max(0, Math.min(1, eff.alpha));
  const color = withAlphaColor(eff.color, alpha);
  const blur = Math.max(0, eff.blurPx);
  ctx.shadowColor = color;
  ctx.shadowBlur = blur;
  ctx.shadowOffsetX = Math.cos(rad) * eff.distPx;
  ctx.shadowOffsetY = Math.sin(rad) * eff.distPx;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1, Math.min(6, blur * 0.5 + 1)) / scale;
  ctx.beginPath();
  for (const p of paths) paintPath(ctx, p.cmds);
  ctx.stroke();
  ctx.restore();
  setShadowState(ctx, null);
}

function absoluteGeometryPaths(geom: SlideImage["clipGeometry"], x: number, y: number, w: number, h: number): PathCmd[][] | undefined {
  if (!geom) return undefined;
  let raw: PathCmd[][];
  if (geom.kind === "cust") {
    raw = resolveCustomGeometry(geom.paths, w, h, geom.adj).map(p => p.cmds);
  } else {
    const geo = resolvePresetGeometry(geom.prst, w, h, geom.adj);
    raw = geo ? geo.paths.map(p => p.cmds) : [];
  }
  const out = raw.map(c => (x === 0 && y === 0 ? c : transformPath(c, translateMatrix(x, y))));
  return out.length > 0 ? out : undefined;
}

function drawImage(el: SlideImage, env: DrawEnv): void {
  const { ctx } = env;
  ctx.save();
  if (el.rotation || el.flipH || el.flipV) {
    const cx = el.x + el.w / 2;
    const cy = el.y + el.h / 2;
    ctx.translate(cx, cy);
    if (el.rotation) ctx.rotate((el.rotation * Math.PI) / 180);
    if (el.flipH || el.flipV) ctx.scale(el.flipH ? -1 : 1, el.flipV ? -1 : 1);
    ctx.translate(-cx, -cy);
  }
  const clips = absoluteGeometryPaths(el.clipGeometry, el.x, el.y, el.w, el.h);
  if (clips) {
    ctx.beginPath();
    for (const cmds of clips) paintPath(ctx, cmds);
    ctx.clip();
  }
  if (el.opacity !== undefined) ctx.globalAlpha = Math.max(0, Math.min(1, el.opacity));
  const state = ensureImageLoaded(el.asset, env);
  if (state === "loading") env.pendingImages?.add(el.asset);
  if (state && state !== "failed" && state !== "loading") {
    const img = state;
    const { w: nw, h: nh } = imageSourceSize(img);
    if (nw > 0 && nh > 0) {
      const crop = el.crop;
      if (crop) {
        const sx = nw * crop.l;
        const sy = nh * crop.t;
        const sw = Math.max(1, nw * (1 - crop.l - crop.r));
        const sh = Math.max(1, nh * (1 - crop.t - crop.b));
        ctx.drawImage(img, sx, sy, sw, sh, el.x, el.y, el.w, el.h);
      } else {
        ctx.drawImage(img, el.x, el.y, el.w, el.h);
      }
      recordImageHit(env, el.asset, { x: el.x, y: el.y, w: el.w, h: el.h }, {
        rotation: el.rotation,
        flipH: el.flipH,
        flipV: el.flipV,
        groupTransform: el.groupTransform
      });
    }
  } else if (state === "failed") {
    ctx.strokeStyle = "#9AA6B8";
    ctx.lineWidth = 1;
    ctx.strokeRect(el.x, el.y, el.w, el.h);
    ctx.fillStyle = "#6B778C";
    ctx.font = "14px sans-serif";
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    ctx.fillText("[图片加载失败]", el.x + el.w / 2, el.y + el.h / 2);
  }
  if (el.line) {
    ctx.strokeStyle = el.line.color ?? "#000000";
    const gs = groupScaleOf(el.groupTransform);
    ctx.lineWidth = el.line.widthPx / gs;
    applyLineDash(ctx, el.line, gs);
    if (clips) {
      ctx.beginPath();
      for (const cmds of clips) paintPath(ctx, cmds);
      ctx.stroke();
    } else {
      ctx.strokeRect(el.x, el.y, el.w, el.h);
    }
  }
  ctx.restore();
}

function drawTable(el: SlideTable, env: DrawEnv): void {
  const { ctx } = env;
  const nCols = Math.max(el.colWidths.length, ...el.rows.map(r => r.cells.length), 0);
  if (nCols === 0) return;
  const colW: number[] = [];
  if (el.colWidths.length === nCols) {
    for (const cw of el.colWidths) colW.push(cw);
  } else {
    const each = el.w / nCols;
    for (let i = 0; i < nCols; i++) colW.push(el.colWidths[i] ?? each);
  }
  const rowH: number[] = el.rows.map(r => (r.height > 0 ? r.height : Math.max(1, el.h / Math.max(1, el.rows.length))));
  const xs: number[] = [el.x];
  for (let i = 0; i < nCols; i++) xs.push(xs[i] + (colW[i] ?? 0));
  const ys: number[] = [el.y];
  for (let r = 0; r < rowH.length; r++) ys.push(ys[r] + rowH[r]);

  // 仅绘制显式/表格样式声明的边框；无样式表格（如“无样式，无网格”）保持透明
  const defaultInsets: [number, number, number, number] = el.cellMargins ?? [7.2, 3.6, 7.2, 3.6];

  ctx.save();
  const gs = groupScaleOf(el.groupTransform);
  for (let ri = 0; ri < el.rows.length; ri++) {
    const row = el.rows[ri];
    for (let ci = 0; ci < row.cells.length; ci++) {
      const cell: SlideTableCell = row.cells[ci];
      if (!cell || cell.covered) continue;
      const c0 = ci;
      const c1 = Math.min(nCols, ci + Math.max(1, cell.colSpan));
      const r1 = Math.min(el.rows.length, ri + Math.max(1, cell.rowSpan));
      const cx = xs[c0] ?? el.x;
      const cy = ys[ri] ?? el.y;
      const cw = (xs[c1] ?? xs[nCols] ?? el.x + el.w) - cx;
      const ch = (ys[r1] ?? ys[rowH.length] ?? el.y + el.h) - cy;
      if (cell.fill) {
        ctx.fillStyle = cell.fill;
        ctx.fillRect(cx, cy, cw, ch);
      }
      // 边框：显式/样式边框优先；未声明则不绘制
      const drawSide = (line: SlideLine | undefined | null, x1: number, y1: number, x2: number, y2: number) => {
        if (!line) return;
        ctx.strokeStyle = line.color ?? "#000000";
        ctx.lineWidth = line.widthPx / gs;
        applyLineDash(ctx, line, gs);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      };
      const b = cell.borders;
      drawSide(b?.top, cx, cy, cx + cw, cy);
      drawSide(b?.bottom, cx, cy + ch, cx + cw, cy + ch);
      drawSide(b?.left, cx, cy, cx, cy + ch);
      drawSide(b?.right, cx + cw, cy, cx + cw, cy + ch);
      if (b?.tlToBr) drawSide(b.tlToBr, cx, cy, cx + cw, cy + ch);
      if (b?.blToTr) drawSide(b.blToTr, cx, cy + ch, cx + cw, cy);
      if (cell.text) {
        const insets = cell.insets ?? defaultInsets;
        const body: SlideTextBody = { ...cell.text, insets, anchor: cell.anchor ?? "top" };
        ctx.save();
        ctx.beginPath();
        ctx.rect(cx, cy, cw, ch);
        ctx.clip();
        paintTextBody(ctx, body, { x: cx, y: cy, w: cw, h: ch });
        ctx.restore();
      }
    }
  }
  ctx.restore();
}

function drawPlaceholderBox(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, label: string): void {
  ctx.save();
  ctx.fillStyle = "rgba(240, 243, 248, 0.85)";
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = "#9AA6B8";
  ctx.lineWidth = 1;
  if (typeof ctx.setLineDash === "function") ctx.setLineDash([5, 4]);
  ctx.strokeRect(x, y, w, h);
  if (typeof ctx.setLineDash === "function") ctx.setLineDash([]);
  ctx.fillStyle = "#6B778C";
  ctx.font = "14px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, x + w / 2, y + h / 2);
  ctx.restore();
}

function drawPlaceholder(el: SlideElement & { kind: "placeholder" }, env: DrawEnv): void {
  drawPlaceholderBox(env.ctx, el.x, el.y, el.w, el.h, el.label);
}

function drawChart(el: SlideChart, env: DrawEnv): void {
  const { ctx } = env;
  if (el.spec) {
    ctx.save();
    ctx.translate(el.x, el.y);
    if (typeof ctx.beginPath === "function" && typeof ctx.rect === "function" && typeof ctx.clip === "function") {
      ctx.beginPath();
      ctx.rect(0, 0, el.w, el.h);
      ctx.clip();
    }
    paintChart(ctx, el.spec, el.w, el.h);
    ctx.restore();
    return;
  }
  drawPlaceholderBox(ctx, el.x, el.y, el.w, el.h, el.title ? `[图表] ${el.title}` : "[图表暂不支持预览]");
}

function drawDiagramBlock(ctx: CanvasRenderingContext2D, b: SlideDiagramBlock): void {
  ctx.save();
  ctx.fillStyle = b.fill ?? "#DCE6F5";
  ctx.fillRect(b.x, b.y, b.w, b.h);
  ctx.strokeStyle = "#4472C4";
  ctx.lineWidth = 1;
  if (typeof ctx.strokeRect === "function") ctx.strokeRect(b.x + 0.5, b.y + 0.5, Math.max(0, b.w - 1), Math.max(0, b.h - 1));
  ctx.fillStyle = "#1F2D3D";
  const size = Math.max(9, Math.min(14, Math.min(b.w, b.h) * 0.24));
  ctx.font = `${size}px "Segoe UI", "Microsoft YaHei", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(b.text, b.x + b.w / 2, b.y + b.h / 2);
  ctx.restore();
}

function drawDiagram(el: SlideDiagram, env: DrawEnv): void {
  const { ctx } = env;
  if (el.elements && el.elements.length > 0) {
    ctx.save();
    ctx.translate(el.x, el.y);
    for (const child of el.elements) {
      ctx.save();
      const gt = child.groupTransform;
      if (gt) ctx.transform(gt.a, gt.b, gt.c, gt.d, gt.e, gt.f);
      drawElement(child, env);
      ctx.restore();
    }
    ctx.restore();
    for (const child of el.elements) {
      if (child.kind === "shape" && child.text) drawShapeText(child, env, el.x, el.y);
    }
    return;
  }
  if (el.blocks && el.blocks.length > 0) {
    ctx.save();
    ctx.translate(el.x, el.y);
    for (const b of el.blocks) drawDiagramBlock(ctx, b);
    ctx.restore();
    return;
  }
  drawPlaceholderBox(ctx, el.x, el.y, el.w, el.h, el.label ? `[SmartArt] ${el.label}` : "[SmartArt 暂不支持预览]");
}

function drawOle(el: SlideOle, env: DrawEnv): void {
  if (el.asset && env.doc.assets[el.asset]) {
    // 复用图片绘制：补齐裁剪几何 / 透明度 / 组变换等通用字段
    const asImage: SlideImage = {
      kind: "image",
      id: el.id,
      x: el.x,
      y: el.y,
      w: el.w,
      h: el.h,
      rotation: el.rotation,
      flipH: el.flipH,
      flipV: el.flipV,
      line: el.line,
      opacity: el.opacity,
      clipGeometry: el.clipGeometry,
      // 组变换已在 drawPage 外层应用；此处仅透传模型字段，drawImage 不再二次应用
      groupTransform: el.groupTransform,
      asset: el.asset,
      crop: el.crop
    };
    drawImage(asImage, env);
    if (el.label) {
      const { ctx } = env;
      ctx.save();
      ctx.fillStyle = "#6B778C";
      ctx.font = "11px sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "bottom";
      ctx.fillText(el.label, el.x + 2, el.y + el.h - 2);
      ctx.restore();
    }
    return;
  }
  drawPlaceholderBox(env.ctx, el.x, el.y, el.w, el.h, el.label ?? "[对象暂不支持预览]");
}

function drawMedia(el: SlideMedia, env: DrawEnv): void {
  const { ctx } = env;
  if (el.poster && env.doc.assets[el.poster]) {
    const asImage: SlideImage = {
      kind: "image",
      id: el.id,
      x: el.x,
      y: el.y,
      w: el.w,
      h: el.h,
      rotation: el.rotation,
      flipH: el.flipH,
      flipV: el.flipV,
      line: el.line,
      opacity: el.opacity,
      clipGeometry: el.clipGeometry,
      groupTransform: el.groupTransform,
      asset: el.poster,
      crop: el.crop
    };
    drawImage(asImage, env);
    // 静态 poster + 媒体类型图标（不播放音视频）
    ctx.save();
    const cx = el.x + el.w / 2;
    const cy = el.y + el.h / 2;
    const r = Math.max(8, Math.min(el.w, el.h) * 0.14);
    ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
    ctx.beginPath();
    if (typeof ctx.arc === "function") {
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
    }
    ctx.fillStyle = "#FFFFFF";
    if (el.mediaKind === "audio") {
      ctx.font = `${Math.max(10, r * 1.2)}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("♪", cx, cy);
    } else {
      ctx.beginPath();
      ctx.moveTo(cx - r * 0.3, cy - r * 0.45);
      ctx.lineTo(cx + r * 0.5, cy);
      ctx.lineTo(cx - r * 0.3, cy + r * 0.45);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
    return;
  }
  drawPlaceholderBox(ctx, el.x, el.y, el.w, el.h, el.label ?? (el.mediaKind === "audio" ? "[音频暂不支持播放]" : "[视频暂不支持播放]"));
}

function drawElement(el: SlideElement, env: DrawEnv): void {
  if (el.kind === "shape") drawShape(el, env);
  else if (el.kind === "image") drawImage(el, env);
  else if (el.kind === "table") drawTable(el, env);
  else if (el.kind === "placeholder") drawPlaceholder(el, env);
  else if (el.kind === "chart") drawChart(el, env);
  else if (el.kind === "diagram") drawDiagram(el, env);
  else if (el.kind === "ole") drawOle(el, env);
  else if (el.kind === "media") drawMedia(el, env);
}

function drawPage(ctx: CanvasRenderingContext2D, page: SlidePage, env: Omit<DrawEnv, "ctx">): void {
  const e: DrawEnv = { ...env, ctx };
  // 背景
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, page.width, page.height);
  if (page.backgroundImage) {
    drawBlipFill(ctx, page.backgroundImage, 0, 0, page.width, page.height, e);
    const bgState = env.images.get(page.backgroundImage.asset);
    if (bgState && bgState !== "failed" && bgState !== "loading") {
      recordImageHit(e, page.backgroundImage.asset, { x: 0, y: 0, w: page.width, h: page.height });
    }
  } else if (page.backgroundGradient) {
    ctx.fillStyle = makeFillStyle(ctx, page.backgroundGradient, 0, 0, page.width, page.height);
    ctx.fillRect(0, 0, page.width, page.height);
  } else if (page.background) {
    ctx.fillStyle = page.background;
    ctx.fillRect(0, 0, page.width, page.height);
  }
  for (const el of page.elements) {
    ctx.save();
    const gt = el.groupTransform;
    if (gt) ctx.transform(gt.a, gt.b, gt.c, gt.d, gt.e, gt.f);
    drawElement(el, e);
    ctx.restore();
    if (el.kind === "shape") drawShapeText(el, e);
  }
}

/* ───────────────────────── 渲染器壳 ───────────────────────── */

const STYLE_ID = "openloom-fileviewer-slide-style";

/** 清空子节点（不依赖 Element.replaceChildren，兼容 Safari 13 及更老内核） */
function clearChildren(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function ensureStyle(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.openloom-fileviewer-slide { position:relative; display:flex; flex-direction:column; width:100%; height:100%; min-height:0; background:#e9edf2; font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; }
.openloom-fileviewer-slide-toolbar { flex:0 0 auto; display:flex; align-items:center; flex-wrap:wrap; padding:3px 12px 3px 8px; background:#fff; border-bottom:1px solid #dfe3ea; font-size:12px; line-height:1.2; color:#1c2430; -webkit-user-select:none; user-select:none; }
.openloom-fileviewer-slide-toolbar > * { margin:3px 8px 3px 0; }
.openloom-fileviewer-slide-toolbar button { height:28px; padding:0 12px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; cursor:pointer; -webkit-appearance:none; appearance:none; }
.openloom-fileviewer-slide-toolbar button:hover:not(:disabled) { border-color:#1a6dff; color:#1a6dff; background:#eaf1ff; }
.openloom-fileviewer-slide-toolbar button:disabled { opacity:0.45; cursor:default; }
.openloom-fileviewer-slide-toolbar select { height:28px; padding:0 4px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; }
.openloom-fileviewer-slide-toolbar input { width:52px; height:28px; padding:0 6px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; box-sizing:border-box; }
.openloom-fileviewer-slide-toolbar input:focus { outline:none; border-color:#1a6dff; }
.openloom-fileviewer-slide-toolbar input:disabled { opacity:0.45; cursor:default; }
.openloom-fileviewer-slide-page { min-width:60px; text-align:center; color:#667085; }
.openloom-fileviewer-slide-scroll { position:relative; flex:1 1 auto; min-height:0; overflow:auto; padding:16px; box-sizing:border-box; -webkit-overflow-scrolling:touch; overscroll-behavior:contain; touch-action:pan-x pan-y; }
.openloom-fileviewer-slide-holder { position:relative; margin:0 auto 16px; background:#fff; box-shadow:0 1px 3px rgba(16,24,40,0.12), 0 6px 18px rgba(16,24,40,0.10); }
.openloom-fileviewer-slide-holder:last-child { margin-bottom:0; }
.openloom-fileviewer-slide-holder canvas { display:block; }
.openloom-fileviewer-slide-media { position:absolute; left:0; top:0; transform-origin:0 0; z-index:5; box-sizing:border-box; }
.openloom-fileviewer-slide-media video,
.openloom-fileviewer-slide-media audio { display:block; width:100%; height:100%; box-sizing:border-box; }
.openloom-fileviewer-slide-media-video { background:#000; overflow:hidden; }
.openloom-fileviewer-slide-media-audio { background:rgba(255,255,255,0.94); border-radius:999px; box-shadow:0 2px 10px rgba(16,24,40,0.18); overflow:hidden; }
.openloom-fileviewer-slide-media video::-webkit-media-controls-download-button,
.openloom-fileviewer-slide-media audio::-webkit-media-controls-download-button,
.openloom-fileviewer-slide-media video::-internal-media-controls-download-button,
.openloom-fileviewer-slide-media audio::-internal-media-controls-download-button { display:none !important; }
.openloom-fileviewer-slide-empty { display:flex; align-items:center; justify-content:center; height:100%; color:#667085; font-size:13px; }
.openloom-fileviewer-slide-hint { margin-left:auto; color:#98a2b3; font-size:11px; }
@media (max-width: 640px) {
  .openloom-fileviewer-slide-toolbar { padding:2px 8px 2px 4px; font-size:13px; }
  .openloom-fileviewer-slide-toolbar > * { margin:3px 6px 3px 0; }
  .openloom-fileviewer-slide-toolbar button { height:30px; padding:0 10px; font-size:13px; }
  .openloom-fileviewer-slide-toolbar select { height:30px; font-size:13px; }
  .openloom-fileviewer-slide-toolbar input { height:30px; width:44px; font-size:13px; }
  .openloom-fileviewer-slide-scroll { padding:8px; }
  .openloom-fileviewer-slide-holder { margin-bottom:8px; }
  .openloom-fileviewer-slide-hint { display:none; }
}
@media (pointer: coarse) {
  .openloom-fileviewer-slide-toolbar button { min-height:32px; }
  .openloom-fileviewer-slide-toolbar select { min-height:32px; }
  .openloom-fileviewer-slide-toolbar input { min-height:32px; }
}
`;
  document.head.appendChild(style);
}

interface MediaMatrix {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

/** 2D 仿射矩阵相乘：先应用 m2 再应用 m1 */
function mulMediaMatrix(m1: MediaMatrix, m2: MediaMatrix): MediaMatrix {
  return {
    a: m1.a * m2.a + m1.c * m2.b,
    b: m1.b * m2.a + m1.d * m2.b,
    c: m1.a * m2.c + m1.c * m2.d,
    d: m1.b * m2.c + m1.d * m2.d,
    e: m1.a * m2.e + m1.c * m2.f + m1.e,
    f: m1.b * m2.e + m1.d * m2.f + m1.f
  };
}

function mediaBoxOf(el: SlideMedia, kind: "video" | "audio"): { x: number; y: number; w: number; h: number } {
  const x = Number.isFinite(el.x) ? el.x : 0;
  const y = Number.isFinite(el.y) ? el.y : 0;
  const elW = Number.isFinite(el.w) ? el.w : 0;
  const elH = Number.isFinite(el.h) ? el.h : 0;
  if (kind === "audio") {
    // 音频图标通常很小，控制条按最小可操作尺寸围绕原中心展开
    const w = Math.max(elW, 240);
    const h = Math.max(elH, 48);
    return { x: x + elW / 2 - w / 2, y: y + elH / 2 - h / 2, w, h };
  }
  return { x, y, w: Math.max(1, elW), h: Math.max(1, elH) };
}

/** 生成与画布 drawImage/drawMedia 一致的 CSS transform（含画布 zoom、组变换、旋转、翻转） */
function mediaTransform(el: SlideMedia, box: { x: number; y: number; w: number; h: number }, zoom: number): string {
  let m: MediaMatrix = { a: zoom, b: 0, c: 0, d: zoom, e: 0, f: 0 };
  if (el.groupTransform) m = mulMediaMatrix(m, el.groupTransform);
  const rad = ((el.rotation ?? 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  let local: MediaMatrix = { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 };
  local = mulMediaMatrix(local, { a: el.flipH ? -1 : 1, b: 0, c: 0, d: el.flipV ? -1 : 1, e: 0, f: 0 });
  local = mulMediaMatrix(local, { a: 1, b: 0, c: 0, d: 1, e: -box.w / 2, f: -box.h / 2 });
  local = mulMediaMatrix({ a: 1, b: 0, c: 0, d: 1, e: cx, f: cy }, local);
  m = mulMediaMatrix(m, local);
  return `matrix(${m.a}, ${m.b}, ${m.c}, ${m.d}, ${m.e}, ${m.f})`;
}

export function createSlideRenderer(doc: SlideDeckDoc, host: RenderHost): Renderer {
  ensureStyle();
  const PINCH_MIN_ZOOM = 0.1;
  const PINCH_MAX_ZOOM = 2;
  let destroyed = false;
  let current = 0;
  let zoomMode: "fit" | number = 1;
  let zoomInitialized = false;
  let frameHandle: number | null = null;
  let io: IntersectionObserver | null = null;
  let ro: ResizeObserver | null = null;
  let pinching = false;
  let prewarm: PagePrewarm | null = null;

  interface PageEl {
    holder: HTMLDivElement;
    canvas: HTMLCanvasElement | null;
    filled: boolean;
    renderedZoom: number;
    imageHits: PptImageHit[];
  }
  const pageEls: PageEl[] = [];
  /** 当前仍有异步图片处于加载中的页 */
  const pendingPages = new Set<number>();

  const root = document.createElement("div");
  root.className = "openloom-fileviewer-slide";
  root.style.cssText = "position:relative;display:flex;flex-direction:column;width:100%;height:100%;min-height:0;background:#e9edf2;";

  const toolbar = document.createElement("div");
  toolbar.className = "openloom-fileviewer-slide-toolbar";

  const pageLabel = document.createElement("span");
  pageLabel.className = "openloom-fileviewer-slide-page";
  const gotoInput = document.createElement("input");
  gotoInput.type = "text";
  gotoInput.inputMode = "numeric";
  gotoInput.className = "openloom-fileviewer-slide-goto-input";
  gotoInput.placeholder = "页码";
  gotoInput.setAttribute("aria-label", "跳转到页码");
  const gotoBtn = document.createElement("button");
  gotoBtn.type = "button";
  gotoBtn.textContent = "跳转";
  const zoomSelect = document.createElement("select");
  for (const [label, value] of [
    ["适应窗口", "fit"],
    ["100%", "1"],
    ["150%", "1.5"]
  ] as const) {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = label;
    zoomSelect.appendChild(opt);
  }
  zoomSelect.value = "1";
  const hint = document.createElement("span");
  hint.className = "openloom-fileviewer-slide-hint";
  hint.textContent = "← → 翻页 · 连续滚动 · 双击图片放大";
  toolbar.append(pageLabel, gotoInput, gotoBtn, zoomSelect, hint);

  const scroll = document.createElement("div");
  scroll.className = "openloom-fileviewer-slide-scroll";
  scroll.style.cssText = "flex:1 1 auto;min-height:0;overflow:auto;box-sizing:border-box;";
  root.append(toolbar, scroll);
  host.container.appendChild(root);
  const pageBadge = createPageBadge(root);

  const images = new Map<string, ImageState>();
  const warnedPresets = new Set<string>();
  const pages = host.hideHiddenPages === true ? doc.pages.filter(p => p.hidden !== true) : doc.pages;
  if (current >= pages.length) current = 0;

  const pageLoadings = new Map<number, ReturnType<typeof createLoadingIndicator>>();

  function showPageLoading(index: number): void {
    const el = pageEls[index];
    if (!el) return;
    let indicator = pageLoadings.get(index);
    if (!indicator) {
      indicator = createLoadingIndicator({ variant: "floating", label: "正在加载资源…" });
      pageLoadings.set(index, indicator);
    }
    if (indicator.element.parentNode !== el.holder) el.holder.appendChild(indicator.element);
  }

  function hidePageLoading(index: number): void {
    const indicator = pageLoadings.get(index);
    if (indicator?.element.parentNode) indicator.element.parentNode.removeChild(indicator.element);
  }

  function destroyPageLoadings(): void {
    for (const indicator of pageLoadings.values()) indicator.destroy();
    pageLoadings.clear();
  }

  function refreshPageLoading(): void {
    for (let i = 0; i < pageEls.length; i++) {
      if (pendingPages.has(i)) showPageLoading(i);
      else hidePageLoading(i);
    }
  }

  interface MediaOverlay {
    key: string;
    assetKey: string;
    element: SlideMedia;
    kind: "video" | "audio";
    wrapper: HTMLDivElement;
    node: HTMLMediaElement;
    loading: boolean;
    box: { x: number; y: number; w: number; h: number };
  }
  const mediaOverlays = new Map<string, MediaOverlay>();
  const mediaFailedAssets = new Set<string>();
  const mediaSupportCache = new Map<string, boolean>();

  function canPlayMedia(kind: "video" | "audio", mime: string): boolean {
    const cacheKey = `${kind}:${mime}`;
    const cached = mediaSupportCache.get(cacheKey);
    if (cached !== undefined) return cached;
    let ok = false;
    try {
      const probe = document.createElement(kind === "audio" ? "audio" : "video");
      ok = typeof probe.canPlayType === "function" && probe.canPlayType(mime) !== "";
    } catch {
      ok = false;
    }
    mediaSupportCache.set(cacheKey, ok);
    return ok;
  }

  function updateMediaGeometry(overlay: MediaOverlay, zoom: number): void {
    overlay.wrapper.style.transform = mediaTransform(overlay.element, overlay.box, zoom);
  }

  function updateAllMediaGeometry(zoom: number): void {
    for (const overlay of mediaOverlays.values()) updateMediaGeometry(overlay, zoom);
  }

  function destroyMediaOverlay(key: string): void {
    const overlay = mediaOverlays.get(key);
    if (!overlay) return;
    mediaOverlays.delete(key);
    try {
      if (overlay.node.readyState > 0 || overlay.node.currentSrc) overlay.node.pause();
    } catch {
      /* ignore */
    }
    overlay.node.removeAttribute("src");
    overlay.wrapper.remove();
  }

  function destroyMediaOverlays(): void {
    for (const key of Array.from(mediaOverlays.keys())) destroyMediaOverlay(key);
  }

  function createMediaOverlay(
    key: string,
    assetKey: string,
    el: SlideMedia,
    kind: "video" | "audio",
    holder: HTMLElement,
    box: { x: number; y: number; w: number; h: number }
  ): MediaOverlay {
    const wrapper = document.createElement("div");
    wrapper.className = `openloom-fileviewer-slide-media openloom-fileviewer-slide-media-${kind}`;
    wrapper.dataset.mediaId = el.id;
    wrapper.style.width = `${box.w}px`;
    wrapper.style.height = `${box.h}px`;
    wrapper.style.display = "none";
    if (el.name) wrapper.title = el.name;
    const node = document.createElement(kind === "audio" ? "audio" : "video") as HTMLMediaElement;
    node.className = "openloom-fileviewer-slide-media-player";
    node.controls = true;
    node.preload = "metadata";
    node.setAttribute("aria-label", kind === "audio" ? "幻灯片音频" : "幻灯片视频");
    // 原生控制条去除下载入口
    node.setAttribute("controlsList", "nodownload");
    if (kind === "video") {
      node.setAttribute("playsinline", "");
      (node as HTMLVideoElement).playsInline = true;
    }
    node.addEventListener("error", () => {
      if (destroyed) return;
      mediaFailedAssets.add(assetKey);
      wrapper.style.display = "none";
      scheduleRepaint();
    });
    wrapper.appendChild(node);
    holder.appendChild(wrapper);
    const overlay: MediaOverlay = { key, assetKey, element: el, kind, wrapper, node, loading: false, box };
    mediaOverlays.set(key, overlay);
    return overlay;
  }

  /** 把已取回字节的媒体资产绑定到 DOM 播放器（同 URL 不重复赋值，避免打断播放） */
  function applyMediaSource(overlay: MediaOverlay): boolean {
    const asset = doc.assets[overlay.assetKey];
    if (!asset?.data) return false;
    const url = host.assets.resolve(asset.data, asset.mime);
    if (!url) {
      mediaFailedAssets.add(overlay.assetKey);
      destroyMediaOverlay(overlay.key);
      return false;
    }
    if (overlay.node.getAttribute("src") !== url) overlay.node.setAttribute("src", url);
    if (overlay.kind === "video" && overlay.element.poster) {
      const posterAsset = doc.assets[overlay.element.poster];
      if (posterAsset?.data) {
        const posterUrl = host.assets.resolve(posterAsset.data, posterAsset.mime);
        if (posterUrl && (overlay.node as HTMLVideoElement).poster !== posterUrl) {
          (overlay.node as HTMLVideoElement).poster = posterUrl;
        }
      }
    }
    overlay.wrapper.style.display = "";
    return true;
  }

  function syncPageMedia(index: number, pendingAssets: Set<string>): void {
    const pageEl = pageEls[index];
    const page = pages[index];
    if (!pageEl || !page) return;
    const zoom = currentZoom();
    const wanted = new Set<string>();
    for (let i = 0; i < page.elements.length; i++) {
      const el = page.elements[i];
      if (el.kind !== "media" || !el.media) continue;
      const assetKey = el.media;
      const asset = doc.assets[assetKey];
      if (!asset || mediaFailedAssets.has(assetKey)) continue;
      const mime = (asset.mime || "").toLowerCase();
      const kind: "video" | "audio" | null = mime.startsWith("audio/") ? "audio" : mime.startsWith("video/") ? "video" : null;
      if (!kind || !canPlayMedia(kind, mime)) continue;
      const key = `${index}:${i}`;
      wanted.add(key);
      let overlay = mediaOverlays.get(key);
      if (overlay && (overlay.assetKey !== assetKey || overlay.kind !== kind)) {
        destroyMediaOverlay(key);
        overlay = undefined;
      }
      if (!overlay) {
        overlay = createMediaOverlay(key, assetKey, el, kind, pageEl.holder, mediaBoxOf(el, kind));
      } else {
        overlay.element = el;
      }
      updateMediaGeometry(overlay, zoom);
      if (asset.data) {
        if (!applyMediaSource(overlay)) wanted.delete(key);
      } else if (asset.lazy && typeof host.assets.load === "function") {
        pendingAssets.add(assetKey);
        if (!overlay.loading) {
          overlay.loading = true;
          const lazyRef = asset.lazy;
          const pendingOverlay = overlay;
          host.assets
            .load(lazyRef)
            .then(bytes => {
              if (destroyed) return;
              asset.data = bytes;
              if (!asset.mime) asset.mime = lazyRef.mime ?? "";
              pendingOverlay.loading = false;
              scheduleRepaint();
            })
            .catch(() => {
              pendingOverlay.loading = false;
              mediaFailedAssets.add(assetKey);
              if (!destroyed) scheduleRepaint();
            });
        }
      } else {
        mediaFailedAssets.add(assetKey);
        destroyMediaOverlay(key);
        wanted.delete(key);
      }
    }
    const prefix = `${index}:`;
    for (const key of Array.from(mediaOverlays.keys())) {
      if (key.startsWith(prefix) && !wanted.has(key)) destroyMediaOverlay(key);
    }
  }

  function updateToolbar(): void {
    pageLabel.textContent = pages.length > 0 ? `第 ${current + 1} / ${pages.length} 页` : "无页面";
    pageBadge.update(current, pages.length);
    gotoInput.disabled = pages.length <= 1;
    gotoBtn.disabled = pages.length <= 1;
  }

  function canvasDpr(): number {
    return typeof window !== "undefined" && window.devicePixelRatio ? Math.min(Math.max(window.devicePixelRatio, 1), 2) : 1;
  }

  function maxPageSize(): { w: number; h: number } {
    let w = 0;
    let h = 0;
    for (const p of pages) {
      if (p.width > 0) w = Math.max(w, p.width);
      if (p.height > 0) h = Math.max(h, p.height);
    }
    return { w, h };
  }

  function currentZoom(): number {
    if (pages.length === 0) return 1;
    if (zoomMode !== "fit") return zoomMode;
    const size = maxPageSize();
    if (!(size.w > 0) || !(size.h > 0)) return 1;
    const viewport = getScrollContentSize(scroll);
    const zw = viewport.width > 0 ? viewport.width / size.w : Infinity;
    const zh = viewport.height > 0 ? viewport.height / size.h : Infinity;
    const z = Math.min(zw, zh);
    return isFinite(z) && z > 0 ? Math.min(PINCH_MAX_ZOOM, Math.max(PINCH_MIN_ZOOM, z)) : 1;
  }

  function initDefaultZoom(): void {
    if (zoomInitialized || pages.length === 0) return;
    const size = maxPageSize();
    if (!(size.w > 0) || !(size.h > 0)) return;
    const viewport = getScrollContentSize(scroll);
    if (!isMobileViewport() && !(viewport.width > 0 && viewport.height > 0)) return;
    zoomInitialized = true;
    zoomMode = shouldDefaultFit({ width: size.w, height: size.h }, viewport) ? "fit" : 1;
    zoomSelect.value = zoomMode === "fit" ? "fit" : "1";
  }

  /** 仅更新页面容器与画布的 CSS 尺寸（捏合过程中手势即时生效，不重绘像素） */
  function applyZoom(): void {
    if (pages.length === 0) return;
    const zoom = currentZoom();
    for (let i = 0; i < pageEls.length; i++) {
      const el = pageEls[i];
      const page = pages[i];
      if (!el || !page) continue;
      const cssW = Math.max(1, Math.round(page.width * zoom));
      const cssH = Math.max(1, Math.round(page.height * zoom));
      el.holder.style.width = `${cssW}px`;
      el.holder.style.height = `${cssH}px`;
      if (el.canvas) {
        el.canvas.style.width = `${cssW}px`;
        el.canvas.style.height = `${cssH}px`;
      }
    }
    updateAllMediaGeometry(zoom);
  }

  function renderPage(index: number): void {
    const el = pageEls[index];
    const page = pages[index];
    if (!el || !page || destroyed) return;
    const zoom = currentZoom();
    const cssW = Math.max(1, Math.round(page.width * zoom));
    const cssH = Math.max(1, Math.round(page.height * zoom));
    el.holder.style.width = `${cssW}px`;
    el.holder.style.height = `${cssH}px`;
    const dpr = canvasDpr();
    let canvas = el.canvas;
    let ctx: CanvasRenderingContext2D | null = null;
    if (!canvas) {
      clearChildren(el.holder);
      const created = createScaledCanvas(cssW, cssH, { scale: dpr });
      canvas = created.canvas;
      ctx = created.ctx;
      el.holder.appendChild(canvas);
      el.canvas = canvas;
    } else {
      canvas.width = Math.max(1, Math.round(cssW * dpr));
      canvas.height = Math.max(1, Math.round(cssH * dpr));
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      ctx = canvas.getContext("2d");
      if (!ctx) throw new OpenLoomFileViewerError("PARSE_FAILED", "当前环境不支持 Canvas 2D 渲染");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    const hits: PptImageHit[] = [];
    el.imageHits = hits;
    el.filled = true;
    el.renderedZoom = zoom;
    const pendingImages = new Set<string>();
    ctx.save();
    ctx.scale(zoom, zoom);
    drawPage(ctx, page, {
      doc,
      host,
      images,
      warnedPresets,
      onImageLoaded: () => {
        if (!destroyed) scheduleRepaint();
      },
      destroyed: () => destroyed,
      zoom,
      imageHits: hits,
      pendingImages
    });
    ctx.restore();
    syncPageMedia(index, pendingImages);
    if (pendingImages.size > 0) pendingPages.add(index);
    else pendingPages.delete(index);
    refreshPageLoading();
  }

  function repaintStale(): void {
    if (destroyed || pinching) return;
    const z = currentZoom();
    for (let i = 0; i < pageEls.length; i++) {
      const el = pageEls[i];
      if (!el || !el.filled) continue;
      if (Math.abs(el.renderedZoom - z) > 1e-6 || pendingPages.has(i)) renderPage(i);
    }
    refreshPageLoading();
  }

  function scheduleRepaint(): void {
    if (destroyed || pinching) return;
    if (frameHandle !== null) return;
    if (typeof requestAnimationFrame === "function") {
      frameHandle = requestAnimationFrame(() => {
        frameHandle = null;
        repaintStale();
      });
    } else {
      repaintStale();
    }
  }

  function go(delta: number): void {
    if (pages.length === 0) return;
    goTo(current + delta);
  }

  function goTo(index: number): void {
    if (pages.length === 0) return;
    const next = Math.max(0, Math.min(pages.length - 1, Math.trunc(index)));
    current = next;
    updateToolbar();
    const el = pageEls[next];
    if (!el) return;
    const paddingTop =
      typeof getComputedStyle === "function" ? parseFloat(getComputedStyle(scroll).paddingTop) || 0 : 0;
    scroll.scrollTop = Math.max(0, el.holder.offsetTop - paddingTop);
    if (!el.filled) renderPage(next);
    prewarm?.notify();
  }

  function updateCurrentPageFromScroll(): void {
    if (pages.length === 0 || pageEls.length === 0) return;
    let hasGeometry = false;
    for (const p of pageEls) {
      if (p.holder.offsetTop !== 0 || p.holder.offsetHeight !== 0) {
        hasGeometry = true;
        break;
      }
    }
    if (!hasGeometry) return;
    const probe = scroll.scrollTop + Math.max(1, scroll.clientHeight * 0.35);
    let idx = 0;
    for (let i = 0; i < pageEls.length; i++) {
      if (pageEls[i].holder.offsetTop <= probe) idx = i;
      else break;
    }
    if (idx !== current) {
      current = idx;
      updateToolbar();
    }
    prewarm?.notify();
  }

  function commitGoto(): void {
    const raw = gotoInput.value.trim();
    if (!raw || pages.length === 0) return;
    const n = Number(raw);
    if (!isFinite(n)) {
      gotoInput.value = "";
      return;
    }
    goTo(Math.round(n) - 1);
    gotoInput.value = "";
  }

  gotoInput.addEventListener("keydown", e => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitGoto();
    }
  });
  gotoBtn.addEventListener("click", commitGoto);

  function openImageAt(assetKey: string, pageIndex: number): void {
    const state = images.get(assetKey);
    const asset = doc.assets[assetKey];
    let source: ImageLightboxSource | null = null;
    if (state && state !== "failed" && state !== "loading") {
      source = state;
    } else if (asset) {
      if (asset.data) {
        source = { data: asset.data, mime: asset.mime };
      } else if (asset.lazy && typeof host.assets.load === "function") {
        const lazyRef = asset.lazy;
        host.assets
          .load(lazyRef)
          .then(bytes => {
            if (destroyed) return;
            asset.data = bytes;
            if (!asset.mime) asset.mime = lazyRef.mime ?? "";
            openImageAt(assetKey, pageIndex);
          })
          .catch(() => {
            /* 延迟资产读取失败：保持无操作 */
          });
        return;
      }
    }
    if (!source) return;
    const pageText = pages.length > 1 ? ` · 第 ${pageIndex + 1} 页` : "";
    openImageLightbox({ source, title: `图片预览${pageText}` });
  }

  const onScrollDblClick = (e: MouseEvent): void => {
    if (destroyed || pages.length === 0) return;
    const target = e.target as Element | null;
    if (!target || typeof target.closest !== "function") return;
    if (target.closest(".openloom-fileviewer-slide-media")) return;
    const holder = target.closest(".openloom-fileviewer-slide-holder") as HTMLElement | null;
    if (!holder) return;
    const idx = Number(holder.dataset.page ?? "-1");
    const el = pageEls[idx];
    if (!el || el.imageHits.length === 0) return;
    const rect = holder.getBoundingClientRect();
    if (!(rect.width > 0) || !(rect.height > 0)) return;
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    for (let i = el.imageHits.length - 1; i >= 0; i--) {
      if (pointInQuad(el.imageHits[i].points, x, y)) {
        openImageAt(el.imageHits[i].asset, idx);
        return;
      }
    }
  };
  scroll.addEventListener("dblclick", onScrollDblClick);
  scroll.addEventListener("scroll", updateCurrentPageFromScroll, { passive: true });

  zoomSelect.addEventListener("change", () => {
    const v = zoomSelect.value;
    if (v === "fit") {
      zoomInitialized = true;
      zoomMode = "fit";
      syncZoomSelect(zoomSelect, zoomMode);
      applyZoom();
      repaintStale();
      return;
    }
    const parsed = parseFloat(v);
    if (!isFinite(parsed)) {
      syncZoomSelect(zoomSelect, zoomMode);
      return;
    }
    zoomInitialized = true;
    zoomMode = parsed;
    syncZoomSelect(zoomSelect, zoomMode);
    applyZoom();
    repaintStale();
  });

  // 防 Android Chrome 等浏览器在文档区横向滑到边缘继续滑时触发「右滑返回上一页」；不影响纵向滚动
  let touchStartX = 0;
  let touchStartY = 0;
  const onTouchStart = (e: TouchEvent): void => {
    if (!e.touches || e.touches.length !== 1) return;
    touchStartX = e.touches[0].clientX;
    touchStartY = e.touches[0].clientY;
  };
  const onTouchMove = (e: TouchEvent): void => {
    if (!e.touches || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - touchStartX;
    const dy = t.clientY - touchStartY;
    if (Math.abs(dx) <= 8 || Math.abs(dx) <= Math.abs(dy) * 1.2) return;
    const maxLeft = scroll.scrollWidth - scroll.clientWidth;
    const atLeftEdge = scroll.scrollLeft <= 0;
    const atRightEdge = scroll.scrollLeft >= maxLeft - 1;
    const overscrolling = (dx > 0 && atLeftEdge) || (dx < 0 && atRightEdge);
    if ((maxLeft <= 1 || overscrolling) && e.cancelable) e.preventDefault();
  };
  scroll.addEventListener("touchstart", onTouchStart, { passive: true });
  scroll.addEventListener("touchmove", onTouchMove, { passive: false });

  /** 取锚点附近（或包含锚点）的页面容器，用于捏合缩放时定位锚点所属页面 */
  function pageHolderAt(clientX: number, clientY: number): HTMLElement {
    if (pageEls.length === 0) return scroll;
    let best = pageEls[0].holder;
    let bestDist = Infinity;
    for (const p of pageEls) {
      const r = p.holder.getBoundingClientRect();
      if (!(r.width > 0) || !(r.height > 0)) continue;
      const dx = clientX < r.left ? r.left - clientX : clientX > r.right ? clientX - r.right : 0;
      const dy = clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0;
      const d = dx * dx + dy * dy;
      if (d === 0) return p.holder;
      if (d < bestDist) {
        bestDist = d;
        best = p.holder;
      }
    }
    return best;
  }

  const detachPinch = attachPinchZoom({
    target: scroll,
    enabled: () => !destroyed && pages.length > 0,
    getZoom: () => currentZoom(),
    minZoom: PINCH_MIN_ZOOM,
    maxZoom: PINCH_MAX_ZOOM,
    onStart: () => {
      pinching = true;
    },
    onZoom: (next, info) => {
      if (destroyed || pages.length === 0) return;
      const anchor = pageHolderAt(info.clientX, info.clientY);
      zoomAroundContent(scroll, anchor, info.clientX, info.clientY, () => {
        zoomInitialized = true;
        zoomMode = Math.min(PINCH_MAX_ZOOM, Math.max(PINCH_MIN_ZOOM, next));
        applyZoom();
        syncZoomSelect(zoomSelect, zoomMode);
      });
    },
    onEnd: () => {
      pinching = false;
      if (destroyed) return;
      repaintStale();
      prewarm?.notify();
    }
  });

  const detachWheelZoom = attachCtrlWheelZoom({
    target: scroll,
    enabled: () => !destroyed && pages.length > 0,
    getZoom: () => currentZoom(),
    minZoom: PINCH_MIN_ZOOM,
    maxZoom: PINCH_MAX_ZOOM,
    onZoom: info => {
      if (destroyed || pages.length === 0) return;
      const anchor = pageHolderAt(info.clientX, info.clientY);
      zoomAroundContent(scroll, anchor, info.clientX, info.clientY, () => {
        zoomInitialized = true;
        zoomMode = info.zoom;
        applyZoom();
        syncZoomSelect(zoomSelect, zoomMode);
      });
      repaintStale();
    }
  });

  const onKeyDown = (e: KeyboardEvent): void => {
    if (destroyed) return;
    const target = e.target as HTMLElement | null;
    if (target && (/^(INPUT|TEXTAREA|SELECT|VIDEO|AUDIO)$/.test(target.tagName) || target.closest?.(".openloom-fileviewer-slide-media"))) return;
    if (e.key === "ArrowLeft" || e.key === "PageUp") go(-1);
    else if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") go(1);
  };
  if (typeof window !== "undefined") window.addEventListener("keydown", onKeyDown);

  const onResize = (): void => {
    if (destroyed || pinching) return;
    if (!zoomInitialized) initDefaultZoom();
    applyZoom();
    repaintStale();
  };
  if (typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(onResize);
    ro.observe(scroll);
  } else if (typeof window !== "undefined") {
    window.addEventListener("resize", onResize);
  }

  function build(): void {
    if (destroyed) return;
    if (prewarm) {
      prewarm.destroy();
      prewarm = null;
    }
    if (io) {
      io.disconnect();
      io = null;
    }
    if (frameHandle !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(frameHandle);
    }
    frameHandle = null;
    destroyPageLoadings();
    destroyMediaOverlays();
    mediaFailedAssets.clear();
    mediaSupportCache.clear();
    clearChildren(scroll);
    pageEls.length = 0;
    pendingPages.clear();
    current = 0;
    updateToolbar();
    if (pages.length === 0) {
      const emptyHolder = document.createElement("div");
      emptyHolder.className = "openloom-fileviewer-slide-holder";
      emptyHolder.style.cssText =
        "margin:0 auto;padding:48px 32px;background:#fff;box-shadow:0 1px 3px rgba(16,24,40,0.12), 0 6px 18px rgba(16,24,40,0.10);";
      const empty = document.createElement("div");
      empty.className = "openloom-fileviewer-slide-empty";
      empty.style.cssText = "display:flex;align-items:center;justify-content:center;height:100%;color:#667085;font-size:13px;";
      empty.textContent = "没有可显示的幻灯片";
      emptyHolder.appendChild(empty);
      scroll.appendChild(emptyHolder);
      refreshPageLoading();
      return;
    }
    const supportsIO = typeof IntersectionObserver !== "undefined";
    if (supportsIO) {
      io = new IntersectionObserver(
        entries => {
          if (destroyed) return;
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const idx = Number((entry.target as HTMLElement).dataset.page ?? "-1");
            const el = pageEls[idx];
            if (!el) continue;
            if (!el.filled) renderPage(idx);
            else if (!pinching && (Math.abs(el.renderedZoom - currentZoom()) > 1e-6 || pendingPages.has(idx))) {
              renderPage(idx);
            }
          }
          prewarm?.notify();
        },
        { root: scroll, rootMargin: "600px 0px 600px 0px" }
      );
    }
    pages.forEach((_, i) => {
      const holder = document.createElement("div");
      holder.className = "openloom-fileviewer-slide-holder";
      holder.dataset.page = String(i);
      scroll.appendChild(holder);
      pageEls.push({ holder, canvas: null, filled: false, renderedZoom: 0, imageHits: [] });
      if (supportsIO && io) io.observe(holder);
    });
    initDefaultZoom();
    applyZoom();
    if (supportsIO) {
      prewarm = createPagePrewarm({
        scroll,
        count: () => pageEls.length,
        elementAt: i => pageEls[i]?.holder,
        isFilled: i => !!pageEls[i]?.filled,
        render: i => renderPage(i),
        paused: () => pinching
      });
      renderPage(0);
      prewarm.notify();
    } else pageEls.forEach((_, i) => renderPage(i));
    refreshPageLoading();
  }

  function cleanup(): void {
    if (prewarm) {
      prewarm.destroy();
      prewarm = null;
    }
    if (io) {
      io.disconnect();
      io = null;
    }
    if (ro) {
      ro.disconnect();
      ro = null;
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
    }
    scroll.removeEventListener("touchstart", onTouchStart);
    scroll.removeEventListener("touchmove", onTouchMove);
    scroll.removeEventListener("scroll", updateCurrentPageFromScroll);
    scroll.removeEventListener("dblclick", onScrollDblClick);
    detachPinch();
    detachWheelZoom();
    if (frameHandle !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(frameHandle);
    }
    frameHandle = null;
    for (const state of images.values()) releaseImageSource(state);
    images.clear();
    warnedPresets.clear();
    pendingPages.clear();
    pageEls.length = 0;
    destroyMediaOverlays();
    mediaFailedAssets.clear();
    mediaSupportCache.clear();
    destroyPageLoadings();
    pageBadge.destroy();
  }

  return {
    render() {
      build();
    },
    resize() {
      if (destroyed) return;
      if (!zoomInitialized) initDefaultZoom();
      applyZoom();
      repaintStale();
    },
    destroy() {
      destroyed = true;
      cleanup();
      root.remove();
    }
  };
}
