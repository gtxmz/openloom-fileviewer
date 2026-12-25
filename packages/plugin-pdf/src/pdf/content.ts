/** PDF 内容流解释器：把页面内容流转换为与设备无关的绘制命令列表 */
import {
  PdfLexer,
  PdfObjectParser,
  isArray,
  isDict,
  isName,
  isNum,
  isStream,
  isString,
  type PdfDict,
  type PdfStream,
  type PdfValue
} from "./lexer";
import type { PdfDocumentReader } from "./objects";
import { buildPdfFont, type PdfFontRuntime } from "./fonts";
import { decodeImageXObject, type ImageDecodeState } from "./images";
import { parseShading } from "./shading";
import type {
  PdfCommand,
  PdfFontDesc,
  PdfGlyph,
  PdfImageAsset,
  PdfMatrix,
  PdfPathOp,
  PdfShading,
  PdfStroke
} from "../model";

type WarnFn = (code: string, message: string) => void;

const IDENTITY: PdfMatrix = [1, 0, 0, 1, 0, 0];
const MAX_TOKENS_PER_STREAM = 2_000_000;
const MAX_PATH_OPS = 400_000;
const MAX_FORM_DEPTH = 12;

export function mulMat(m: PdfMatrix, n: PdfMatrix): PdfMatrix {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5]
  ];
}

function transformPoint(m: PdfMatrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function ctmScale(m: PdfMatrix): number {
  const det = m[0] * m[3] - m[1] * m[2];
  return Math.sqrt(Math.abs(det));
}

interface ColorValue {
  space: "gray" | "rgb" | "cmyk" | "pattern" | "other";
  comps: number[];
  patternName: string | null;
}

interface GState {
  ctm: PdfMatrix;
  fill: ColorValue;
  stroke: ColorValue;
  fillAlpha: number;
  strokeAlpha: number;
  lineWidth: number;
  cap: number;
  join: number;
  miter: number;
  dash: number[] | null;
  dashPhase: number;
  font: PdfFontRuntime | null;
  fontSize: number;
  charSpace: number;
  wordSpace: number;
  hScale: number;
  leading: number;
  rise: number;
  renderMode: number;
  blend: string | undefined;
}

const BLEND_MODES: Record<string, string> = {
  Multiply: "multiply",
  Screen: "screen",
  Overlay: "overlay",
  Darken: "darken",
  Lighten: "lighten",
  ColorDodge: "color-dodge",
  ColorBurn: "color-burn",
  HardLight: "hard-light",
  SoftLight: "soft-light",
  Difference: "difference",
  Exclusion: "exclusion",
  Hue: "hue",
  Saturation: "saturation",
  Color: "color",
  Luminosity: "luminosity"
};

function defaultGState(): GState {
  return {
    ctm: IDENTITY.slice() as PdfMatrix,
    fill: { space: "gray", comps: [0], patternName: null },
    stroke: { space: "gray", comps: [0], patternName: null },
    fillAlpha: 1,
    strokeAlpha: 1,
    lineWidth: 1,
    cap: 0,
    join: 0,
    miter: 10,
    dash: null,
    dashPhase: 0,
    font: null,
    fontSize: 0,
    charSpace: 0,
    wordSpace: 0,
    hScale: 1,
    leading: 0,
    rise: 0,
    renderMode: 0,
    blend: undefined
  };
}

function cloneGState(s: GState): GState {
  return {
    ...s,
    ctm: s.ctm.slice() as PdfMatrix,
    fill: { ...s.fill, comps: s.fill.comps.slice() },
    stroke: { ...s.stroke, comps: s.stroke.comps.slice() },
    dash: s.dash ? s.dash.slice() : null
  };
}

function compsToCss(comps: number[], space: ColorValue["space"], alpha: number): string {
  let r = 0;
  let g = 0;
  let b = 0;
  const c01 = (v: number | undefined): number => (v === undefined || !isFinite(v) ? 0 : v < 0 ? 0 : v > 1 ? 1 : v);
  if (space === "rgb" || (space === "other" && comps.length === 3)) {
    r = Math.round(c01(comps[0]) * 255);
    g = Math.round(c01(comps[1]) * 255);
    b = Math.round(c01(comps[2]) * 255);
  } else if (space === "cmyk" || (space === "other" && comps.length === 4)) {
    const c = c01(comps[0]);
    const m = c01(comps[1]);
    const y = c01(comps[2]);
    const k = c01(comps[3]);
    r = Math.round(255 * (1 - c) * (1 - k));
    g = Math.round(255 * (1 - m) * (1 - k));
    b = Math.round(255 * (1 - y) * (1 - k));
  } else if (space === "gray" || (space === "other" && comps.length === 1)) {
    const v = Math.round(c01(comps[0]) * 255);
    r = v;
    g = v;
    b = v;
  } else {
    // pattern 等未解析颜色：深灰占位（pattern 正常路径不会走到这里）
    r = g = b = 0;
  }
  const a = alpha < 0 ? 0 : alpha > 1 ? 1 : alpha;
  if (a >= 1) return `rgb(${r},${g},${b})`;
  return `rgba(${r},${g},${b},${Math.round(a * 1000) / 1000})`;
}

export interface ContentContext {
  doc: PdfDocumentReader;
  warn: WarnFn;
  images: Record<string, PdfImageAsset>;
  imageSeq: { n: number };
  imageState: ImageDecodeState;
  imageCache: Map<PdfStream, string | null>;
  fontCache: Map<PdfDict, PdfFontRuntime | null>;
  shadingCache: Map<PdfDict, PdfShading | null>;
  commands: PdfCommand[];
  maxCommands: number;
}

/** 页面内容流解释器（单实例可依次解释多个表单 XObject，保持共享缓存） */
export class PdfContentInterpreter {
  private readonly ctx: ContentContext;
  private readonly doc: PdfDocumentReader;
  private readonly warn: WarnFn;
  private gs: GState = defaultGState();
  private stack: GState[] = [];
  private tm: PdfMatrix = IDENTITY.slice() as PdfMatrix;
  private tlm: PdfMatrix = IDENTITY.slice() as PdfMatrix;

  // 当前路径（已烘焙到页面用户空间）
  private path: PdfPathOp[] = [];
  private curX = 0;
  private curY = 0;
  private startX = 0;
  private startY = 0;
  private pendingClip: "nonzero" | "evenodd" | null = null;
  private formDepth = 0;

  constructor(ctx: ContentContext) {
    this.ctx = ctx;
    this.doc = ctx.doc;
    this.warn = ctx.warn;
  }

  /** 解释一个内容流（页面或表单）；resources 为所属资源字典 */
  execute(data: Uint8Array, resources: PdfDict | null): void {
    const lex = new PdfLexer(data);
    const operands: PdfValue[] = [];
    const parser = new PdfObjectParser(lex);
    let guard = 0;
    while (true) {
      const tok = lex.next();
      if (tok.t === "eof") break;
      if (++guard > MAX_TOKENS_PER_STREAM) {
        this.warn("pdf.truncated", "内容流指令过多，已截断");
        break;
      }
      if (tok.t === "num") {
        operands.push(tok.v);
        continue;
      }
      if (tok.t === "name") {
        operands.push({ k: "name", n: tok.v });
        continue;
      }
      if (tok.t === "str") {
        operands.push({ k: "str", b: tok.v, hex: tok.hex });
        continue;
      }
      if (tok.t === "arrOpen" || tok.t === "dictOpen") {
        lex.pos = lex.tokenStart;
        const val = parser.parseValue();
        operands.push(val);
        continue;
      }
      if (tok.t === "arrClose" || tok.t === "dictClose") continue;
      const op = tok.v;
      if (op === "BI") {
        const img = lex.readInlineImage();
        if (img) this.emitImage({ k: "stream", dict: img.dict, raw: img.data });
        operands.length = 0;
        continue;
      }
      if (op === "true") {
        operands.push(true);
        continue;
      }
      if (op === "false") {
        operands.push(false);
        continue;
      }
      if (op === "null") {
        operands.push(null);
        continue;
      }
      try {
        this.applyOperator(op, operands, resources);
      } catch {
        // 单条操作符异常不中断整页
      }
      operands.length = 0;
      if (this.ctx.commands.length >= this.ctx.maxCommands) {
        this.warn("pdf.truncated", "单页绘制指令数量超过上限，后续内容已截断");
        break;
      }
    }
  }

  private emit(cmd: PdfCommand): boolean {
    if (this.ctx.commands.length >= this.ctx.maxCommands) return false;
    this.ctx.commands.push(cmd);
    return true;
  }

  private num(v: PdfValue | undefined): number | null {
    const r = v === undefined ? undefined : this.doc.resolve(v);
    return isNum(r) ? r : null;
  }

  private nameOf(v: PdfValue | undefined): string | null {
    const r = v === undefined ? undefined : this.doc.resolve(v);
    return isName(r) ? r.n : null;
  }

  private resourceDict(resources: PdfDict | null, category: string): PdfDict | null {
    if (!resources) return null;
    const v = resources.map.get(category);
    if (v === undefined) return null;
    return this.doc.dictOf(v);
  }

  private resourceEntry(resources: PdfDict | null, category: string, name: string): PdfValue | undefined {
    const cat = this.resourceDict(resources, category);
    return cat ? cat.map.get(name) : undefined;
  }

  /* ───────────── 字体与颜色空间 ───────────── */

  private fontOf(resources: PdfDict | null, name: string): PdfFontRuntime | null {
    const entry = this.resourceEntry(resources, "Font", name);
    if (entry === undefined) {
      this.warn("pdf.font", `字体资源 ${name} 缺失，文字已跳过`);
      return null;
    }
    const dict = this.doc.dictOf(entry);
    if (!dict) {
      this.warn("pdf.font", `字体资源 ${name} 无法解析，文字已跳过`);
      return null;
    }
    if (this.ctx.fontCache.has(dict)) return this.ctx.fontCache.get(dict)!;
    const font = buildPdfFont(dict, this.doc, this.warn);
    this.ctx.fontCache.set(dict, font);
    if (!font) this.warn("pdf.font", `字体资源 ${name} 无法解析，文字已跳过`);
    return font;
  }

  private colorSpaceInfo(value: PdfValue | undefined): { space: ColorValue["space"]; comps: number } {
    const r = this.doc.resolve(value);
    if (isName(r)) {
      const n = r.n;
      if (n === "DeviceGray" || n === "CalGray" || n === "G") return { space: "gray", comps: 1 };
      if (n === "DeviceRGB" || n === "CalRGB" || n === "RGB") return { space: "rgb", comps: 3 };
      if (n === "DeviceCMYK" || n === "CMYK") return { space: "cmyk", comps: 4 };
      if (n === "Pattern") return { space: "pattern", comps: 0 };
      return { space: "other", comps: 1 };
    }
    if (isArray(r) && r.length > 0) {
      const head = this.doc.resolve(r[0]);
      const fam = isName(head) ? head.n : "";
      if (fam === "Pattern") return { space: "pattern", comps: 0 };
      if (fam === "Indexed" || fam === "I") return { space: "gray", comps: 1 };
      if (fam === "CalGray") return { space: "gray", comps: 1 };
      if (fam === "CalRGB" || fam === "Lab") return { space: "rgb", comps: 3 };
      if (fam === "ICCBased") {
        const stm = this.doc.resolve(r[1]);
        const d = isStream(stm) ? stm.dict : isDict(stm) ? stm : null;
        const n = d ? this.num(d.map.get("N")) : null;
        if (n === 1) return { space: "gray", comps: 1 };
        if (n === 3) return { space: "rgb", comps: 3 };
        if (n === 4) return { space: "cmyk", comps: 4 };
        return { space: "other", comps: Math.max(1, Math.floor(n ?? 1)) };
      }
      if (fam === "Separation") return { space: "gray", comps: 1 };
      if (fam === "DeviceN") {
        const names = this.doc.resolve(r[1]);
        const n = isArray(names) ? names.length : 1;
        return { space: "other", comps: Math.max(1, n) };
      }
      return { space: "other", comps: 1 };
    }
    return { space: "other", comps: 0 };
  }

  private setNamedColorSpace(which: "fill" | "stroke", resources: PdfDict | null, name: string): void {
    const builtin = this.colorSpaceInfo({ k: "name", n: name });
    if (builtin.space !== "other" || ["DeviceGray", "DeviceRGB", "DeviceCMYK", "Pattern", "G", "RGB", "CMYK"].includes(name)) {
      this.gs[which] = { space: builtin.space, comps: [0], patternName: null };
      return;
    }
    const entry = this.resourceEntry(resources, "ColorSpace", name);
    if (entry === undefined) {
      this.gs[which] = { space: "other", comps: [0], patternName: null };
      return;
    }
    const info = this.colorSpaceInfo(entry);
    this.gs[which] = { space: info.space, comps: [0], patternName: null };
  }

  /* ───────────── 图形状态 ───────────── */

  private applyExtGState(resources: PdfDict | null, name: string): void {
    const entry = this.resourceEntry(resources, "ExtGState", name);
    const dict = entry === undefined ? null : this.doc.dictOf(entry);
    if (!dict) return;
    const ca = this.num(dict.map.get("ca"));
    if (ca !== null) this.gs.fillAlpha = Math.max(0, Math.min(1, ca));
    const CA = this.num(dict.map.get("CA"));
    if (CA !== null) this.gs.strokeAlpha = Math.max(0, Math.min(1, CA));
    const lw = this.num(dict.map.get("LW"));
    if (lw !== null && lw >= 0) this.gs.lineWidth = lw;
    const lc = this.num(dict.map.get("LC"));
    if (lc !== null) this.gs.cap = Math.max(0, Math.min(2, Math.floor(lc)));
    const lj = this.num(dict.map.get("LJ"));
    if (lj !== null) this.gs.join = Math.max(0, Math.min(2, Math.floor(lj)));
    const ml = this.num(dict.map.get("ML"));
    if (ml !== null) this.gs.miter = Math.max(1, ml);
    const bmRaw = this.doc.resolve(dict.map.get("BM"));
    const bmName = isName(bmRaw) ? bmRaw.n : isArray(bmRaw) && bmRaw.length > 0 ? this.nameOf(bmRaw[0]) : null;
    if (bmName) this.gs.blend = BLEND_MODES[bmName];
    const dRaw = this.doc.resolve(dict.map.get("D"));
    if (isArray(dRaw) && dRaw.length >= 2) {
      const arr = this.doc.resolve(dRaw[0]);
      const phase = this.num(dRaw[1]) ?? 0;
      if (isArray(arr)) {
        const nums: number[] = [];
        for (const item of arr) {
          const v = this.num(item);
          if (v !== null) nums.push(v);
        }
        this.gs.dash = nums.length > 0 ? nums : null;
        this.gs.dashPhase = phase;
      }
    }
    const fontRaw = this.doc.resolve(dict.map.get("Font"));
    if (isArray(fontRaw) && fontRaw.length >= 2) {
      const size = this.num(fontRaw[1]);
      if (size !== null) {
        this.gs.fontSize = size;
        const dictVal = this.doc.resolve(fontRaw[0]);
        const fdict = this.doc.dictOf(dictVal);
        if (fdict) {
          if (this.ctx.fontCache.has(fdict)) this.gs.font = this.ctx.fontCache.get(fdict)!;
          else {
            const f = buildPdfFont(fdict, this.doc, this.warn);
            this.ctx.fontCache.set(fdict, f);
            this.gs.font = f;
          }
        }
      }
    }
  }

  /* ───────────── 路径操作 ───────────── */

  private addPathOp(op: PdfPathOp): void {
    if (this.path.length >= MAX_PATH_OPS) return;
    this.path.push(op);
  }

  private moveTo(x: number, y: number): void {
    const p = transformPoint(this.gs.ctm, x, y);
    this.addPathOp(["m", p[0], p[1]]);
    this.curX = p[0];
    this.curY = p[1];
    this.startX = p[0];
    this.startY = p[1];
  }

  private lineTo(x: number, y: number): void {
    const p = transformPoint(this.gs.ctm, x, y);
    this.addPathOp(["l", p[0], p[1]]);
    this.curX = p[0];
    this.curY = p[1];
  }

  private curveTo(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number): void {
    const p1 = transformPoint(this.gs.ctm, x1, y1);
    const p2 = transformPoint(this.gs.ctm, x2, y2);
    const p3 = transformPoint(this.gs.ctm, x3, y3);
    this.addPathOp(["c", p1[0], p1[1], p2[0], p2[1], p3[0], p3[1]]);
    this.curX = p3[0];
    this.curY = p3[1];
  }

  private closePath(): void {
    this.addPathOp(["h"]);
    this.curX = this.startX;
    this.curY = this.startY;
  }

  private rect(x: number, y: number, w: number, h: number): void {
    const p1 = transformPoint(this.gs.ctm, x, y);
    const p2 = transformPoint(this.gs.ctm, x + w, y);
    const p3 = transformPoint(this.gs.ctm, x + w, y + h);
    const p4 = transformPoint(this.gs.ctm, x, y + h);
    this.addPathOp(["m", p1[0], p1[1]]);
    this.addPathOp(["l", p2[0], p2[1]]);
    this.addPathOp(["l", p3[0], p3[1]]);
    this.addPathOp(["l", p4[0], p4[1]]);
    this.addPathOp(["h"]);
    this.curX = this.startX = p1[0];
    this.curY = this.startY = p1[1];
  }

  private makeStroke(): PdfStroke | null {
    const s = this.gs;
    const scale = ctmScale(s.ctm);
    if (!(scale > 0)) return null;
    let color: string;
    if (s.stroke.space === "pattern") {
      this.warn("pdf.pattern", "图案描边暂不支持，已按灰色近似");
      color = compsToCss([0.5], "gray", s.strokeAlpha);
    } else {
      color = compsToCss(s.stroke.comps, s.stroke.space, s.strokeAlpha);
    }
    let dash: number[] | null = null;
    if (s.dash && s.dash.length > 0) {
      const total = s.dash.reduce((a, b) => a + b, 0);
      if (total > 0) dash = s.dash.map(v => v * scale);
    }
    return {
      color,
      width: Math.max(0.01, s.lineWidth * scale),
      cap: s.cap,
      join: s.join,
      miter: s.miter,
      dash,
      phase: s.dashPhase * scale
    };
  }

  private patternForFill(resources: PdfDict | null): { kind: "shading"; shading: PdfShading; matrix: PdfMatrix } | { kind: "tiling" } | null {
    const name = this.gs.fill.patternName;
    if (!name) return null;
    const entry = this.resourceEntry(resources, "Pattern", name);
    const dict = entry === undefined ? null : this.doc.dictOf(entry);
    if (!dict) return null;
    const pt = this.num(dict.map.get("PatternType"));
    if (pt === 2) {
      const shadingVal = dict.map.get("Shading");
      const shading = this.shadingFromValue(shadingVal);
      if (!shading) return null;
      const pmRaw = this.doc.resolve(dict.map.get("Matrix"));
      let pmat: PdfMatrix = IDENTITY.slice() as PdfMatrix;
      if (isArray(pmRaw) && pmRaw.length >= 6) {
        const arr = [0, 1, 2, 3, 4, 5].map(i => this.num(pmRaw[i]) ?? (i === 0 || i === 3 ? 1 : 0));
        pmat = arr as PdfMatrix;
      }
      return { kind: "shading", shading, matrix: mulMat(this.gs.ctm, pmat) };
    }
    return { kind: "tiling" };
  }

  private shadingFromValue(val: PdfValue | undefined): PdfShading | null {
    if (val === undefined) return null;
    const resolved = this.doc.resolve(val);
    const dict = isStream(resolved) ? resolved.dict : isDict(resolved) ? resolved : null;
    if (!dict) return null;
    if (this.ctx.shadingCache.has(dict)) return this.ctx.shadingCache.get(dict)!;
    const shading = parseShading(this.doc, dict, this.warn);
    this.ctx.shadingCache.set(dict, shading);
    return shading;
  }

  private paintPath(doFill: boolean, doStroke: boolean, evenOdd: boolean, resources: PdfDict | null): void {
    const pathOps = this.path;
    const clip = this.pendingClip;
    this.path = [];
    this.pendingClip = null;
    if (pathOps.length === 0) return;
    if (clip) {
      this.emit({ op: "clip", path: pathOps, evenOdd: clip === "evenodd" });
    }
    const blend = this.gs.blend;
    let fillDone = false;
    if (doFill) {
      if (this.gs.fill.space === "pattern" && this.gs.fill.patternName) {
        fillDone = true;
        const pat = this.patternForFill(resources);
        if (pat && pat.kind === "shading") {
          this.emit({
            op: "fillShading",
            path: pathOps,
            evenOdd,
            shading: pat.shading,
            matrix: pat.matrix,
            blend
          });
        } else if (pat && pat.kind === "tiling") {
          this.warn("pdf.pattern", "平铺图案填充暂不支持，已跳过该填充");
        } else {
          this.warn("pdf.pattern", "图案资源缺失或不受支持，已跳过该填充");
        }
      }
    }
    const fillColor = doFill && !fillDone ? compsToCss(this.gs.fill.comps, this.gs.fill.space, this.gs.fillAlpha) : undefined;
    const stroke = doStroke ? this.makeStroke() : null;
    if (fillColor || stroke) {
      this.emit({
        op: "paint",
        path: pathOps,
        evenOdd: doFill ? evenOdd : undefined,
        fill: fillColor,
        stroke: stroke ?? undefined,
        blend
      });
    }
  }

  /* ───────────── 文本 ───────────── */

  private showText(items: PdfValue[]): void {
    const font = this.gs.font;
    if (!font) return;
    const s = this.gs;
    const base = mulMat(s.ctm, this.tm);
    const glyphs: PdfGlyph[] = [];
    let cursor = 0;
    for (const item of items) {
      if (isNum(item)) {
        cursor += -(item / 1000) * s.fontSize * s.hScale;
        continue;
      }
      if (!isString(item)) continue;
      const decoded = font.decode(item.b);
      for (const g of decoded) {
        if (g.text) glyphs.push({ text: g.text, x: cursor });
        cursor += (g.width * s.fontSize + s.charSpace + (g.isSpace ? s.wordSpace : 0)) * s.hScale;
      }
    }
    // 更新文本矩阵（行进方向沿文本行空间 x 轴，平移量受文本矩阵缩放约束）
    this.tm = mulMat(this.tm, [1, 0, 0, 1, cursor, 0]);
    if (glyphs.length === 0) return;
    if (s.renderMode === 3 || s.renderMode === 7) return;
    const mode = s.renderMode >= 4 ? s.renderMode - 4 : s.renderMode;
    const fillColor = compsToCss(s.fill.comps, s.fill.space === "pattern" ? "gray" : s.fill.space, s.fillAlpha);
    const strokeColor = compsToCss(s.stroke.comps, s.stroke.space === "pattern" ? "gray" : s.stroke.space, s.strokeAlpha);
    const desc: PdfFontDesc = font.desc;
    this.emit({
      op: "text",
      matrix: base,
      fontSize: s.fontSize,
      hScale: s.hScale,
      rise: s.rise,
      color: fillColor,
      strokeColor: mode === 1 || mode === 2 ? strokeColor : undefined,
      strokeWidth: Math.max(0.01, s.lineWidth),
      renderMode: mode,
      font: desc,
      glyphs,
      blend: s.blend
    });
  }

  /* ───────────── 图像与表单 ───────────── */

  private emitImage(stream: PdfStream): void {
    const cacheKey = stream;
    let assetId: string | null | undefined = this.ctx.imageCache.get(cacheKey);
    if (assetId === undefined) {
      assetId = decodeImageXObject(stream, this.doc, this.warn, this.ctx.imageState, asset => {
        const id = `img${++this.ctx.imageSeq.n}`;
        this.ctx.images[id] = asset;
        return id;
      });
      this.ctx.imageCache.set(cacheKey, assetId);
    }
    if (!assetId) return;
    this.emit({
      op: "image",
      asset: assetId,
      matrix: this.gs.ctm.slice() as PdfMatrix,
      alpha: this.gs.fillAlpha < 1 ? this.gs.fillAlpha : undefined,
      blend: this.gs.blend
    });
  }

  private runForm(stream: PdfStream, resources: PdfDict | null): void {
    if (this.formDepth >= MAX_FORM_DEPTH) {
      this.warn("pdf.truncated", "表单 XObject 嵌套过深，已跳过");
      return;
    }
    const formDict = stream.dict;
    const dec = this.doc.decodeStream(stream);
    if (!dec || dec.imageCodec) {
      this.warn("pdf.page_failed", "表单 XObject 数据解码失败，已跳过");
      return;
    }
    const matrixRaw = this.doc.resolve(formDict.map.get("Matrix"));
    let fm: PdfMatrix = IDENTITY.slice() as PdfMatrix;
    if (isArray(matrixRaw) && matrixRaw.length >= 6) {
      fm = [0, 1, 2, 3, 4, 5].map(i => this.num(matrixRaw[i]) ?? (i === 0 || i === 3 ? 1 : 0)) as PdfMatrix;
    }
    const ownRes = this.doc.dictOf(formDict.map.get("Resources"));
    const formRes = ownRes ?? resources;

    // 保存当前状态（作为隐式 q ... Q）
    if (!this.emit({ op: "save" })) return;
    this.stack.push(cloneGState(this.gs));
    this.gs.ctm = mulMat(this.gs.ctm, fm);
    // BBox 裁剪
    const bbox = this.doc.resolve(formDict.map.get("BBox"));
    if (isArray(bbox) && bbox.length >= 4) {
      const x0 = this.num(bbox[0]) ?? 0;
      const y0 = this.num(bbox[1]) ?? 0;
      const x1 = this.num(bbox[2]) ?? 0;
      const y1 = this.num(bbox[3]) ?? 0;
      const p1 = transformPoint(this.gs.ctm, x0, y0);
      const p2 = transformPoint(this.gs.ctm, x1, y0);
      const p3 = transformPoint(this.gs.ctm, x1, y1);
      const p4 = transformPoint(this.gs.ctm, x0, y1);
      const clipPath: PdfPathOp[] = [
        ["m", p1[0], p1[1]],
        ["l", p2[0], p2[1]],
        ["l", p3[0], p3[1]],
        ["l", p4[0], p4[1]],
        ["h"]
      ];
      this.emit({ op: "clip", path: clipPath, evenOdd: false });
    }
    const savedPath = this.path;
    const savedClip = this.pendingClip;
    const savedTm = this.tm;
    const savedTlm = this.tlm;
    this.path = [];
    this.pendingClip = null;
    this.tm = IDENTITY.slice() as PdfMatrix;
    this.tlm = IDENTITY.slice() as PdfMatrix;
    this.formDepth++;
    try {
      this.execute(dec.data, formRes);
    } finally {
      this.formDepth--;
      this.path = savedPath;
      this.pendingClip = savedClip;
      this.tm = savedTm;
      this.tlm = savedTlm;
      // 恢复图形状态
      if (this.stack.length > 0) this.gs = this.stack.pop()!;
      this.emit({ op: "restore" });
    }
  }

  /* ───────────── 操作符分发 ───────────── */

  private applyOperator(op: string, a: PdfValue[], resources: PdfDict | null): void {
    const n = (i: number): number => this.num(a[i]) ?? 0;
    const s = this.gs;
    switch (op) {
      /* 图形状态 */
      case "q":
        this.emit({ op: "save" });
        this.stack.push(cloneGState(s));
        break;
      case "Q":
        if (this.stack.length > 0) {
          this.gs = this.stack.pop()!;
          this.emit({ op: "restore" });
        }
        break;
      case "cm": {
        const m: PdfMatrix = [n(0), n(1), n(2), n(3), n(4), n(5)];
        this.gs.ctm = mulMat(s.ctm, m);
        break;
      }
      case "w":
        s.lineWidth = Math.max(0, n(0));
        break;
      case "J":
        s.cap = Math.max(0, Math.min(2, Math.floor(n(0))));
        break;
      case "j":
        s.join = Math.max(0, Math.min(2, Math.floor(n(0))));
        break;
      case "M":
        s.miter = Math.max(1, n(0));
        break;
      case "d": {
        const arrRaw = this.doc.resolve(a[0]);
        const phase = n(1);
        if (isArray(arrRaw)) {
          const nums: number[] = [];
          for (const item of arrRaw) {
            const v = this.num(item);
            if (v !== null) nums.push(v);
          }
          s.dash = nums.length > 0 ? nums : null;
        } else {
          s.dash = null;
        }
        s.dashPhase = phase;
        break;
      }
      case "gs": {
        const nm = this.nameOf(a[0]);
        if (nm) this.applyExtGState(resources, nm);
        break;
      }
      case "ri":
      case "i":
      case "BX":
      case "EX":
      case "MP":
      case "DP":
      case "BMC":
      case "BDC":
      case "EMC":
        break;

      /* 颜色 */
      case "g":
        s.fill = { space: "gray", comps: [n(0)], patternName: null };
        break;
      case "G":
        s.stroke = { space: "gray", comps: [n(0)], patternName: null };
        break;
      case "rg":
        s.fill = { space: "rgb", comps: [n(0), n(1), n(2)], patternName: null };
        break;
      case "RG":
        s.stroke = { space: "rgb", comps: [n(0), n(1), n(2)], patternName: null };
        break;
      case "k":
        s.fill = { space: "cmyk", comps: [n(0), n(1), n(2), n(3)], patternName: null };
        break;
      case "K":
        s.stroke = { space: "cmyk", comps: [n(0), n(1), n(2), n(3)], patternName: null };
        break;
      case "cs": {
        const nm = this.nameOf(a[0]);
        if (nm) this.setNamedColorSpace("fill", resources, nm);
        break;
      }
      case "CS": {
        const nm = this.nameOf(a[0]);
        if (nm) this.setNamedColorSpace("stroke", resources, nm);
        break;
      }
      case "sc":
      case "scn":
        this.setColorFromOperands("fill", a);
        break;
      case "SC":
      case "SCN":
        this.setColorFromOperands("stroke", a);
        break;

      /* 路径构造 */
      case "m":
        this.moveTo(n(0), n(1));
        break;
      case "l":
        this.lineTo(n(0), n(1));
        break;
      case "c":
        this.curveTo(n(0), n(1), n(2), n(3), n(4), n(5));
        break;
      case "v": {
        // 首控制点为当前点（设备空间）
        const p2 = transformPoint(s.ctm, n(0), n(1));
        const p3 = transformPoint(s.ctm, n(2), n(3));
        this.addPathOp(["c", this.curX, this.curY, p2[0], p2[1], p3[0], p3[1]]);
        this.curX = p3[0];
        this.curY = p3[1];
        break;
      }
      case "y":
        this.curveTo(n(0), n(1), n(2), n(3), n(2), n(3));
        break;
      case "h":
        this.closePath();
        break;
      case "re":
        this.rect(n(0), n(1), n(2), n(3));
        break;

      /* 路径绘制 */
      case "W":
        this.pendingClip = "nonzero";
        break;
      case "W*":
        this.pendingClip = "evenodd";
        break;
      case "S":
        this.paintPath(false, true, false, resources);
        break;
      case "s":
        if (this.path.length > 0) this.closePath();
        this.paintPath(false, true, false, resources);
        break;
      case "f":
      case "F":
        this.paintPath(true, false, false, resources);
        break;
      case "f*":
        this.paintPath(true, false, true, resources);
        break;
      case "B":
        this.paintPath(true, true, false, resources);
        break;
      case "B*":
        this.paintPath(true, true, true, resources);
        break;
      case "b":
        if (this.path.length > 0) this.closePath();
        this.paintPath(true, true, false, resources);
        break;
      case "b*":
        if (this.path.length > 0) this.closePath();
        this.paintPath(true, true, true, resources);
        break;
      case "n":
        if (this.pendingClip) {
          const p = this.path;
          const evenOdd = this.pendingClip === "evenodd";
          this.path = [];
          this.pendingClip = null;
          if (p.length > 0) this.emit({ op: "clip", path: p, evenOdd });
        } else {
          this.path = [];
        }
        break;

      /* 文本 */
      case "BT":
        this.tm = IDENTITY.slice() as PdfMatrix;
        this.tlm = IDENTITY.slice() as PdfMatrix;
        break;
      case "ET":
        break;
      case "Tc":
        s.charSpace = n(0);
        break;
      case "Tw":
        s.wordSpace = n(0);
        break;
      case "Tz":
        s.hScale = (n(0) || 100) / 100;
        break;
      case "TL":
        s.leading = n(0);
        break;
      case "Ts":
        s.rise = n(0);
        break;
      case "Tr":
        s.renderMode = Math.floor(n(0));
        break;
      case "Tf": {
        const nm = this.nameOf(a[0]);
        s.fontSize = n(1);
        s.font = nm ? this.fontOf(resources, nm) : null;
        break;
      }
      case "Td": {
        const tx = n(0);
        const ty = n(1);
        this.tlm = mulMat(this.tlm, [1, 0, 0, 1, tx, ty]);
        this.tm = this.tlm.slice() as PdfMatrix;
        break;
      }
      case "TD": {
        s.leading = -n(1);
        const tx = n(0);
        const ty = n(1);
        this.tlm = mulMat(this.tlm, [1, 0, 0, 1, tx, ty]);
        this.tm = this.tlm.slice() as PdfMatrix;
        break;
      }
      case "Tm": {
        const m: PdfMatrix = [n(0), n(1), n(2), n(3), n(4), n(5)];
        this.tlm = m;
        this.tm = m.slice() as PdfMatrix;
        break;
      }
      case "T*": {
        this.tlm = mulMat(this.tlm, [1, 0, 0, 1, 0, -s.leading]);
        this.tm = this.tlm.slice() as PdfMatrix;
        break;
      }
      case "Tj":
        this.showText(a.slice(0, 1));
        break;
      case "'": {
        this.tlm = mulMat(this.tlm, [1, 0, 0, 1, 0, -s.leading]);
        this.tm = this.tlm.slice() as PdfMatrix;
        this.showText(a.slice(0, 1));
        break;
      }
      case '"': {
        s.wordSpace = n(0);
        s.charSpace = n(1);
        this.tlm = mulMat(this.tlm, [1, 0, 0, 1, 0, -s.leading]);
        this.tm = this.tlm.slice() as PdfMatrix;
        this.showText([a[2]]);
        break;
      }
      case "TJ": {
        const arr = this.doc.resolve(a[0]);
        if (isArray(arr)) this.showText(arr);
        break;
      }

      /* XObject 与渐变 */
      case "Do": {
        const nm = this.nameOf(a[0]);
        if (!nm) break;
        const entry = this.resourceEntry(resources, "XObject", nm);
        if (entry === undefined) {
          this.warn("pdf.xobject", `XObject 资源 ${nm} 缺失，已跳过`);
          break;
        }
        const resolved = this.doc.resolve(entry);
        if (!isStream(resolved)) break;
        const subtype = this.nameOf(resolved.dict.map.get("Subtype"));
        if (subtype === "Image") this.emitImage(resolved);
        else if (subtype === "Form") this.runForm(resolved, resources);
        break;
      }
      case "sh": {
        const nm = this.nameOf(a[0]);
        if (!nm) break;
        const entry = this.resourceEntry(resources, "Shading", nm);
        const shading = this.shadingFromValue(entry);
        if (!shading) break;
        this.emit({
          op: "shading",
          shading,
          matrix: s.ctm.slice() as PdfMatrix,
          alpha: s.fillAlpha < 1 ? s.fillAlpha : undefined,
          blend: s.blend
        });
        break;
      }
      default:
        // 未识别操作符忽略（BX/EX 兼容段内亦同）
        break;
    }
  }

  private setColorFromOperands(which: "fill" | "stroke", a: PdfValue[]): void {
    const cur = this.gs[which];
    if (cur.space === "pattern") {
      // 最后一个名称为图案资源名；其前的数字为底色调分量（未着色图案）
      let patternName: string | null = null;
      const comps: number[] = [];
      for (const item of a) {
        if (isName(item)) patternName = item.n;
        else if (isNum(item)) comps.push(item);
      }
      if (patternName) {
        this.gs[which] = { space: "pattern", comps: comps.length > 0 ? comps : [0], patternName };
        return;
      }
      if (comps.length > 0) {
        this.gs[which] = { space: comps.length === 3 ? "rgb" : comps.length === 4 ? "cmyk" : "gray", comps, patternName: null };
      }
      return;
    }
    const comps: number[] = [];
    for (const item of a) {
      const v = this.num(item);
      if (v !== null) comps.push(v);
    }
    if (comps.length === 0) return;
    let space: ColorValue["space"] = cur.space;
    if (space === "other") {
      if (comps.length === 1) space = "gray";
      else if (comps.length === 3) space = "rgb";
      else if (comps.length === 4) space = "cmyk";
      else space = "other";
    }
    this.gs[which] = { space, comps, patternName: null };
  }
}
