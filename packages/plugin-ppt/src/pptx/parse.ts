import {
  OpenLoomFileViewerError,
  applyDrawingTransforms,
  emuToPx,
  flipMatrix,
  guessImageMimeByName,
  guessMediaMimeByName,
  hexToRgb,
  hslToRgb,
  multiplyMatrix,
  parseNum,
  parseXml,
  parseChartSpace,
  rgbToHex,
  rotateMatrix,
  scaleMatrix,
  sniffImageMime,
  translateMatrix,
  type ChartSpec,
  type DrawingTransforms,
  type Matrix,
  type ParseContext,
  type PresetCoord,
  type PresetPathCommand,
  type Rgb,
  type XmlElement,
  type ZipArchive
} from "@open-loom.com/fileviewer-core";
import type {
  SlideAsset,
  SlideBlipFill,
  SlideChart,
  SlideCustomPath,
  SlideDeckDoc,
  SlideDiagram,
  SlideDiagramBlock,
  SlideElement,
  SlideEffects,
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
  SlideShapeGeometry,
  SlideTable,
  SlideTableCell,
  SlideTableCellBorders,
  SlideTableRow,
  SlideTextBody
} from "../model";

/* ───────────────────────── 通用小工具 ───────────────────────── */

function findEntry(zip: ZipArchive, name: string): string | undefined {
  if (zip.has(name)) return name;
  const lower = name.toLowerCase();
  return zip.names().find(n => n.toLowerCase() === lower);
}

function readXml(zip: ZipArchive, path: string): XmlElement | undefined {
  const actual = findEntry(zip, path);
  if (!actual) return undefined;
  try {
    return parseXml(zip.read(actual));
  } catch {
    return undefined;
  }
}

interface Rel {
  target: string;
  type: string;
}

function resolveTarget(baseDir: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = (baseDir ? baseDir.split("/") : []).concat(target.split("/"));
  const out: string[] = [];
  for (const p of parts) {
    if (!p || p === ".") continue;
    if (p === "..") out.pop();
    else out.push(p);
  }
  return out.join("/");
}

/** 解析某个 part 的 rels：relsPath 如 ppt/slides/_rels/slide1.xml.rels，baseDir 为所属 part 的目录 */
function parseRels(zip: ZipArchive, relsPath: string, baseDir: string): Map<string, Rel> {
  const map = new Map<string, Rel>();
  const root = readXml(zip, relsPath);
  if (!root) return map;
  for (const rel of root.findAll("Relationship")) {
    const id = rel.attr("Id");
    const target = rel.attr("Target");
    const type = rel.attr("Type") ?? "";
    if (!id || !target) continue;
    if (rel.attr("TargetMode") === "External") continue;
    if (/\/hyperlink$/i.test(type)) continue;
    map.set(id, { target: resolveTarget(baseDir, target), type });
  }
  return map;
}

function relsPathFor(partPath: string): string {
  const idx = partPath.lastIndexOf("/");
  const dir = idx >= 0 ? partPath.slice(0, idx) : "";
  const file = idx >= 0 ? partPath.slice(idx + 1) : partPath;
  return `${dir}/_rels/${file}.rels`;
}

function dirOf(partPath: string): string {
  const idx = partPath.lastIndexOf("/");
  return idx >= 0 ? partPath.slice(0, idx) : "";
}

function attrBool(el: XmlElement | undefined, name: string): boolean | undefined {
  if (!el) return undefined;
  const v = el.attr(name);
  if (v === undefined) return undefined;
  return v === "1" || v === "true";
}

function boolAttr(v: string | undefined): boolean | undefined {
  if (v === undefined) return undefined;
  return v === "1" || v === "true";
}

/* ───────────────────────── 主题与颜色 ───────────────────────── */

interface ThemeData {
  colors: Record<string, Rgb>;
  majorLatin?: string;
  majorEa?: string;
  minorLatin?: string;
  minorEa?: string;
  fillStyles: XmlElement[];
  bgFillStyles: XmlElement[];
  lineStyles: XmlElement[];
}

interface ColorCtx {
  theme: ThemeData;
  /** bg1/tx1/bg2/tx2 → 主题色槽名，其它恒等 */
  clrMap: Record<string, string>;
  /** 样式引用（fillRef/lnRef）的占位色，十六进制 */
  phClr?: string;
}

const EMPTY_THEME: ThemeData = {
  colors: {},
  fillStyles: [],
  bgFillStyles: [],
  lineStyles: []
};

const DEFAULT_CLRMAP: Record<string, string> = {
  bg1: "lt1",
  tx1: "dk1",
  bg2: "lt2",
  tx2: "dk2",
  accent1: "accent1",
  accent2: "accent2",
  accent3: "accent3",
  accent4: "accent4",
  accent5: "accent5",
  accent6: "accent6",
  hlink: "hlink",
  folHlink: "folHlink"
};

const PRST_COLORS: Record<string, string> = {
  black: "000000",
  white: "FFFFFF",
  red: "FF0000",
  green: "008000",
  blue: "0000FF",
  yellow: "FFFF00",
  gray: "808080",
  ltGray: "D3D3D3",
  dkGray: "A9A9A9",
  orange: "FFA500",
  purple: "800080",
  cyan: "00FFFF",
  magenta: "FF00FF"
};

function parseColorElement(el: XmlElement): Rgb | null {
  if (el.local === "srgbClr") return hexToRgb(el.attr("val"));
  if (el.local === "sysClr") {
    const last = el.attr("lastClr");
    if (last) return hexToRgb(last);
    const v = el.attr("val");
    if (v === "window") return { r: 255, g: 255, b: 255 };
    if (v === "windowText") return { r: 0, g: 0, b: 0 };
    return { r: 0, g: 0, b: 0 };
  }
  if (el.local === "prstClr") return hexToRgb(PRST_COLORS[el.attr("val") ?? ""] ?? "000000");
  if (el.local === "scrgbClr") {
    const pct = (a: string | undefined) => {
      const n = parseNum(a, 0);
      return Math.max(0, Math.min(255, (n / 100000) * 255));
    };
    return { r: Math.round(pct(el.attr("r"))), g: Math.round(pct(el.attr("g"))), b: Math.round(pct(el.attr("b"))) };
  }
  if (el.local === "hslClr") {
    const h = parseNum(el.attr("hue"), 0) / 21600000;
    const s = parseNum(el.attr("sat"), 0) / 100000;
    const l = parseNum(el.attr("lum"), 0) / 100000;
    return hslToRgb(h, s, l);
  }
  return null;
}

const COLOR_LOCALS = new Set(["srgbClr", "schemeClr", "sysClr", "prstClr", "scrgbClr", "hslClr"]);

/** 解析颜色节点（含 lumMod/lumOff/tint/shade 变换）→ CSS 颜色 */
function resolveColorNode(el: XmlElement | undefined, c: ColorCtx): string | undefined {
  if (!el) return undefined;
  const colorEl = COLOR_LOCALS.has(el.local) ? el : el.children.find(ch => COLOR_LOCALS.has(ch.local));
  if (!colorEl) return undefined;
  let base: Rgb | null;
  if (colorEl.local === "schemeClr") {
    const name = colorEl.attr("val") ?? "";
    if (name === "phClr") {
      base = hexToRgb(c.phClr ?? "000000");
    } else {
      const mapped = c.clrMap[name] ?? name;
      base = c.theme.colors[mapped] ?? c.theme.colors[name] ?? hexToRgb("000000");
    }
  } else {
    base = parseColorElement(colorEl);
  }
  if (!base) return undefined;
  const tr: DrawingTransforms = {};
  let hasTr = false;
  for (const ch of colorEl.children) {
    const val = parseNum(ch.attr("val"), 0) / 100000;
    if (ch.local === "lumMod") {
      tr.lumMod = val;
      hasTr = true;
    } else if (ch.local === "lumOff") {
      tr.lumOff = val;
      hasTr = true;
    } else if (ch.local === "tint") {
      // DrawingML tint：val 为保留的原色比例，其余混白
      tr.tint = Math.max(0, Math.min(1, 1 - val));
      hasTr = true;
    } else if (ch.local === "shade") {
      tr.shade = Math.max(0, Math.min(1, val));
      hasTr = true;
    }
  }
  const rgb = hasTr ? applyDrawingTransforms(base, tr) : base;
  return "#" + rgbToHex(rgb);
}

function parseTheme(root: XmlElement | undefined): ThemeData {
  if (!root) return EMPTY_THEME;
  const els = root.find("themeElements");
  const colors: Record<string, Rgb> = {};
  const clrScheme = els?.find("clrScheme");
  if (clrScheme) {
    for (const slot of clrScheme.children) {
      const val = slot.children.length > 0 ? parseColorElement(slot.children[0]) : null;
      if (val) colors[slot.local] = val;
    }
  }
  const fontScheme = els?.find("fontScheme");
  const fontOf = (group: "majorFont" | "minorFont"): { latin?: string; ea?: string } => {
    const g = fontScheme?.find(group);
    if (!g) return {};
    const latin = g.find("latin")?.attr("typeface");
    let ea = g.find("ea")?.attr("typeface");
    if (!ea) {
      const hans = g.findAll("font").find(f => f.attr("script") === "Hans");
      ea = hans?.attr("typeface");
    }
    return { latin: latin || undefined, ea: ea || undefined };
  };
  const major = fontOf("majorFont");
  const minor = fontOf("minorFont");
  const fmtScheme = els?.find("fmtScheme");
  const listOf = (name: string): XmlElement[] => fmtScheme?.find(name)?.children ?? [];
  return {
    colors,
    majorLatin: major.latin,
    majorEa: major.ea,
    minorLatin: minor.latin,
    minorEa: minor.ea,
    fillStyles: listOf("fillStyleLst"),
    bgFillStyles: listOf("bgFillStyleLst"),
    lineStyles: listOf("lnStyleLst")
  };
}

function resolveThemeFont(typeface: string | undefined, theme: ThemeData): string | undefined {
  if (!typeface) return undefined;
  const t = typeface.trim();
  if (!t) return undefined;
  if (t.startsWith("+mj")) {
    return t.endsWith("-ea") ? theme.majorEa || theme.majorLatin : theme.majorLatin || theme.majorEa;
  }
  if (t.startsWith("+mn")) {
    return t.endsWith("-ea") ? theme.minorEa || theme.minorLatin : theme.minorLatin || theme.minorEa;
  }
  return t;
}

/** 解析 clrMap / overrideClrMapping 元素属性 */
function parseClrMap(el: XmlElement | undefined, base: Record<string, string>): Record<string, string> {
  if (!el) return base;
  const out: Record<string, string> = { ...base };
  for (const key of ["bg1", "tx1", "bg2", "tx2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"]) {
    const v = el.attr(key);
    if (v) out[key] = v;
  }
  return out;
}

/* ───────────────────────── 填充与线条 ───────────────────────── */

interface ImageCtx {
  sc: SlideCtx;
  rels: Map<string, Rel>;
}

interface FillSpec {
  fill?: string;
  gradient?: SlideGradient;
  fillImage?: SlideBlipFill;
  none?: boolean;
}

/** 读取颜色节点上的 a:alpha 透明度（0..1） */
function colorAlphaOf(el: XmlElement | undefined): number | undefined {
  if (!el) return undefined;
  const colorEl = COLOR_LOCALS.has(el.local) ? el : el.children.find(ch => COLOR_LOCALS.has(ch.local));
  if (!colorEl) return undefined;
  const alpha = colorEl.find("alpha");
  if (!alpha) return undefined;
  return Math.max(0, Math.min(1, parseNum(alpha.attr("val"), 100000) / 100000));
}

/** 按透明度合成 CSS 颜色（alpha 缺省或 1 时原样返回） */
function withAlpha(color: string, alpha: number | undefined): string {
  if (alpha === undefined || alpha >= 1) return color;
  const rgb = hexToRgb(color);
  if (!rgb) return color;
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${Math.max(0, Math.min(1, alpha))})`;
}

/** 解析 a:outerShdw / a:innerShdw（blurRad/dist 为 EMU、dir 单位 1/60000 度） */
function parseShadowEffectEl(el: XmlElement, c: ColorCtx): SlideShadowEffect | undefined {
  const color = resolveColorNode(el, c);
  if (!color) return undefined;
  const alpha = colorAlphaOf(el);
  return {
    blurPx: Math.max(0, emuToPx(parseNum(el.attr("blurRad"), 0))),
    distPx: Math.max(0, emuToPx(parseNum(el.attr("dist"), 0))),
    dirDeg: parseNum(el.attr("dir"), 0) / 60000,
    color,
    alpha: alpha === undefined ? 1 : alpha
  };
}

/** 解析 a:effectLst（spPr / rPr 下的效果列表）：outerShdw / innerShdw / glow，主题色与 alpha 复用颜色解析 */
function parseEffectLstEl(el: XmlElement | undefined, c: ColorCtx): SlideEffects | undefined {
  if (!el) return undefined;
  const out: SlideEffects = {};
  const outer = el.find("outerShdw");
  if (outer) {
    const e = parseShadowEffectEl(outer, c);
    if (e) out.outerShdw = e;
  }
  const inner = el.find("innerShdw");
  if (inner) {
    const e = parseShadowEffectEl(inner, c);
    if (e) out.innerShdw = e;
  }
  const glow = el.find("glow");
  if (glow) {
    const color = resolveColorNode(glow, c);
    if (color) {
      const alpha = colorAlphaOf(glow);
      out.glow = {
        radPx: Math.max(0, emuToPx(parseNum(glow.attr("rad"), 0))),
        color,
        alpha: alpha === undefined ? 1 : alpha
      };
    }
  }
  return out.outerShdw || out.innerShdw || out.glow ? out : undefined;
}

/** 依据关系 id 读取图片并登记到 assets 表（与具体元素无关的公共逻辑） */
function resolveImageAsset(sc: SlideCtx, rels: Map<string, Rel>, rid: string | undefined): string | undefined {
  if (!rid) return undefined;
  const rel = rels.get(rid);
  const path = rel?.target;
  if (!path) return undefined;
  const cached = sc.assetByPath.get(path);
  if (cached) return cached;
  const actual = findEntry(sc.zip, path);
  if (!actual) return undefined;
  try {
    const asset = sc.zip.readAsset(actual);
    if ("lazy" in asset) {
      const mime = asset.lazy.mime ?? guessImageMimeByName(actual);
      // 延迟媒体条目：解析阶段只登记引用与 MIME（由前缀嗅探/扩展名推断），渲染阶段再按需读取
      if (mime) {
        const assetKey = `img${sc.assetByPath.size + 1}`;
        sc.assets[assetKey] = { lazy: asset.lazy, mime };
        sc.assetByPath.set(path, assetKey);
        return assetKey;
      }
      return undefined;
    }
    const data = asset.data;
    const mime = sniffImageMime(data);
    // 所有可识别 MIME 均入表（png/jpeg/gif/bmp/webp/tiff/svg，以及阶段 F 新增的 x-emf/x-wmf）；
    // 无法识别或读取失败时返回 undefined，由调用方降级占位并告警 slide.image（每 deck 一次）
    if (mime) {
      const assetKey = `img${sc.assetByPath.size + 1}`;
      sc.assets[assetKey] = { data, mime };
      sc.assetByPath.set(path, assetKey);
      return assetKey;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/** 解析媒体关系并登记音视频资产；扩展名/嗅探均无法识别为音视频时返回 undefined */
function resolveMediaAsset(sc: SlideCtx, rels: Map<string, Rel>, rid: string | undefined): { key: string; mime: string } | undefined {
  if (!rid) return undefined;
  const rel = rels.get(rid);
  const path = rel?.target;
  if (!path) return undefined;
  const isAudioVideoMime = (mime: string): boolean => /^(audio|video)\//i.test(mime);
  const cached = sc.assetByPath.get(path);
  if (cached) {
    const mime = sc.assets[cached]?.mime || guessMediaMimeByName(path) || "";
    return isAudioVideoMime(mime) ? { key: cached, mime } : undefined;
  }
  const actual = findEntry(sc.zip, path);
  if (!actual) return undefined;
  try {
    const asset = sc.zip.readAsset(actual);
    if ("lazy" in asset) {
      const mime = asset.lazy.mime || guessMediaMimeByName(actual) || "";
      if (!isAudioVideoMime(mime)) return undefined;
      const assetKey = `media${sc.assetByPath.size + 1}`;
      sc.assets[assetKey] = { lazy: asset.lazy, mime };
      sc.assetByPath.set(path, assetKey);
      return { key: assetKey, mime };
    }
    const mime = guessMediaMimeByName(actual) || "";
    if (!isAudioVideoMime(mime)) return undefined;
    const assetKey = `media${sc.assetByPath.size + 1}`;
    sc.assets[assetKey] = { data: asset.data, mime };
    sc.assetByPath.set(path, assetKey);
    return { key: assetKey, mime };
  } catch {
    return undefined;
  }
}

/** 解析 a:blipFill（图片填充 / 图片元素共用） */
function parseBlipFill(el: XmlElement, imageCtx?: ImageCtx): SlideBlipFill | undefined {
  const blip = el.find("blip");
  const rid = blip?.attr("r:embed") ?? blip?.attrLocal("embed");
  const asset = imageCtx ? resolveImageAsset(imageCtx.sc, imageCtx.rels, rid) : undefined;
  if (!asset) {
    if (imageCtx && rid) warnOnce(imageCtx.sc, "slide.image", "存在缺失或格式不受支持的图片，已按占位框展示");
    return undefined;
  }
  const out: SlideBlipFill = { asset };
  const srcRect = el.find("srcRect");
  if (srcRect) {
    const pct = (a: string | undefined) => Math.max(0, Math.min(0.99, parseNum(a, 0) / 100000));
    const crop = { l: pct(srcRect.attr("l")), t: pct(srcRect.attr("t")), r: pct(srcRect.attr("r")), b: pct(srcRect.attr("b")) };
    if (crop.l || crop.t || crop.r || crop.b) out.srcRect = crop;
  }
  const tile = el.find("tile");
  if (tile) {
    out.mode = "tile";
    out.tile = {
      sx: Math.max(0.01, parseNum(tile.attr("sx"), 100000) / 100000),
      sy: Math.max(0.01, parseNum(tile.attr("sy"), 100000) / 100000),
      tx: emuToPx(parseNum(tile.attr("tx"), 0)),
      ty: emuToPx(parseNum(tile.attr("ty"), 0))
    };
  } else if (el.find("stretch")) {
    out.mode = "stretch";
  }
  return out;
}

function parseGradFill(el: XmlElement, c: ColorCtx): FillSpec {
  const stops: SlideGradientStop[] = [];
  for (const gs of el.find("gsLst")?.findAll("gs") ?? []) {
    const color = resolveColorNode(gs, c);
    if (!color) continue;
    const alpha = colorAlphaOf(gs);
    const stop: SlideGradientStop = {
      pos: Math.max(0, Math.min(1, parseNum(gs.attr("pos"), 0) / 100000)),
      color
    };
    if (alpha !== undefined && alpha < 1) stop.alpha = alpha;
    stops.push(stop);
  }
  if (stops.length === 0) return {};
  stops.sort((a, b) => a.pos - b.pos);
  const gradient: SlideGradient = { stops };
  const lin = el.find("lin");
  const pathEl = el.find("path");
  if (pathEl) {
    const p = pathEl.attr("path");
    gradient.kind = p === "circle" || p === "rect" ? "radial" : "path";
    const ftr = el.find("fillToRect");
    if (ftr) {
      const pct = (v: string | undefined, dflt: number) => Math.max(0, Math.min(1, parseNum(v, dflt * 100000) / 100000));
      gradient.focus = { l: pct(ftr.attr("l"), 0.5), t: pct(ftr.attr("t"), 0.5), r: pct(ftr.attr("r"), 0.5), b: pct(ftr.attr("b"), 0.5) };
    }
  } else {
    gradient.kind = "linear";
    let deg = 0;
    if (lin) deg = parseNum(lin.attr("ang"), 0) / 60000;
    // OOXML 0° = 从左到右；CSS 90deg = 从左到右
    gradient.angleDeg = deg + 90;
  }
  const rws = attrBool(lin ?? pathEl, "rotWithShape") ?? attrBool(el, "rotWithShape");
  if (rws !== undefined) gradient.rotWithShape = rws;
  // 兼容旧字段（首尾两色）
  gradient.from = withAlpha(stops[0].color, stops[0].alpha);
  gradient.to = withAlpha(stops[stops.length - 1].color, stops[stops.length - 1].alpha);
  return { gradient };
}

function parseFillEl(el: XmlElement | undefined, c: ColorCtx, imageCtx?: ImageCtx): FillSpec | undefined {
  if (!el) return undefined;
  if (el.local === "solidFill") {
    const color = resolveColorNode(el, c);
    if (!color) return {};
    const alpha = colorAlphaOf(el);
    return { fill: withAlpha(color, alpha) };
  }
  if (el.local === "gradFill") return parseGradFill(el, c);
  if (el.local === "noFill") return { none: true };
  if (el.local === "pattFill") {
    const fg = el.find("fgClr") ?? el.find("bgClr");
    const color = resolveColorNode(fg, c);
    return color ? { fill: color } : {};
  }
  if (el.local === "blipFill") {
    const fi = parseBlipFill(el, imageCtx);
    return fi ? { fillImage: fi } : {};
  }
  if (el.local === "grpFill") return undefined;
  return undefined;
}

/** 在形状属性元素中查找填充子元素（直接子元素） */
function findFillChild(el: XmlElement | undefined): XmlElement | undefined {
  if (!el) return undefined;
  return el.children.find(ch => ch.local === "solidFill" || ch.local === "gradFill" || ch.local === "noFill" || ch.local === "pattFill" || ch.local === "blipFill" || ch.local === "grpFill");
}

function dashFromPrst(v: string | undefined): SlideLine["dash"] {
  if (!v) return undefined;
  if (/^(dash|sysDash|lgDash)$/i.test(v)) return "dash";
  if (/^(dot|sysDot)$/i.test(v)) return "dot";
  if (/dashDot|sysDashDot/i.test(v)) return "dashDot";
  return undefined;
}

/** 解析 a:ln；返回 undefined 表示未指定，null 表示显式无线条 */
function parseLineEl(ln: XmlElement | undefined, c: ColorCtx): SlideLine | null | undefined {
  if (!ln) return undefined;
  if (ln.find("noFill")) return null;
  const solid = findFillChild(ln);
  let color: string | undefined;
  if (solid?.local === "solidFill") color = resolveColorNode(solid, c);
  else if (solid?.local === "gradFill") {
    const stops = parseGradFill(solid, c).gradient?.stops;
    if (stops && stops.length > 0) {
      // 渐变线条常有一端淡出到全透明，取最不透明色标避免整条线不可见
      let best = stops[0];
      for (const s of stops) {
        if ((s.alpha ?? 1) > (best.alpha ?? 1)) best = s;
      }
      color = withAlpha(best.color, best.alpha);
    }
  }
  const wEmu = parseNum(ln.attr("w"), 9525);
  const widthPx = Math.max(0.75, wEmu > 0 ? emuToPx(wEmu) : 1);
  const dash = dashFromPrst(ln.find("prstDash")?.attr("val"));
  return { color, widthPx, dash };
}

/* ───────────────────────── 文本样式 ───────────────────────── */

interface RunStyle {
  sizePt?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  font?: string;
  fontEa?: string;
  baseline?: number;
  highlight?: string;
  effects?: SlideEffects;
}

interface ParaStyle {
  align?: SlideParagraph["align"];
  level?: number;
  bullet?: boolean;
  bulletChar?: string;
  bulletColor?: string;
  bulletFont?: string;
  lineSpacing?: number;
  lineSpacingPt?: number;
  spaceBeforePt?: number;
  spaceAfterPt?: number;
  marginLeftPx?: number;
  indentPx?: number;
}

interface LvlStyle {
  run: RunStyle;
  para: ParaStyle;
}

interface TextStyle {
  levels: (LvlStyle | undefined)[];
  defaultRun: RunStyle;
}

const EMPTY_TEXT_STYLE: TextStyle = { levels: [], defaultRun: {} };
const EMPTY_LVL: LvlStyle = { run: {}, para: {} };

function assignDefined<T extends object>(target: T, src: Partial<T>): T {
  for (const key in src) {
    const v = (src as Record<string, unknown>)[key];
    if (v !== undefined) (target as Record<string, unknown>)[key] = v;
  }
  return target;
}

function mergeRun(base: RunStyle, over: RunStyle | undefined): RunStyle {
  const out: RunStyle = { ...base };
  if (over) assignDefined(out, over);
  return out;
}

function mergePara(base: ParaStyle, over: ParaStyle | undefined): ParaStyle {
  const out: ParaStyle = { ...base };
  if (over) assignDefined(out, over);
  return out;
}

function alignFromAlgn(v: string | undefined): SlideParagraph["align"] | undefined {
  if (v === "l" || v === "left") return "left";
  if (v === "ctr" || v === "center") return "center";
  if (v === "r" || v === "right") return "right";
  if (v === "just" || v === "justify" || v === "dist") return "justify";
  return undefined;
}

/** 读取 run 属性元素（a:rPr / a:defRPr / a:endParaRPr）并合并到目标 */
function applyRunEl(target: RunStyle, el: XmlElement | undefined, c: ColorCtx): void {
  if (!el) return;
  const sz = el.attr("sz");
  if (sz !== undefined) target.sizePt = parseNum(sz, 1800) / 100;
  const b = boolAttr(el.attr("b"));
  if (b !== undefined) target.bold = b;
  const i = boolAttr(el.attr("i"));
  if (i !== undefined) target.italic = i;
  const u = el.attr("u");
  if (u !== undefined) target.underline = u !== "none";
  const strike = el.attr("strike");
  if (strike !== undefined) target.strike = strike !== "noStrike";
  const baseline = el.attr("baseline");
  if (baseline !== undefined) target.baseline = parseNum(baseline, 0) / 1000;
  const fill = findFillChild(el);
  if (fill?.local === "solidFill") {
    const color = resolveColorNode(fill, c);
    if (color) target.color = color;
  } else if (fill?.local === "gradFill") {
    // 文本渐变暂按首色标近似
    const color = parseGradFill(fill, c).gradient?.from;
    if (color) target.color = color;
  }
  const latin = resolveThemeFont(el.find("latin")?.attr("typeface"), c.theme);
  const ea = resolveThemeFont(el.find("ea")?.attr("typeface"), c.theme);
  const font = latin || ea;
  if (font) target.font = font;
  if (ea) target.fontEa = ea;
  const hl = el.find("highlight");
  if (hl) {
    const hc = resolveColorNode(hl, c);
    if (hc) target.highlight = hc;
  }
  const fx = parseEffectLstEl(el.find("effectLst"), c);
  if (fx) target.effects = fx;
}

// Wingdings 码位 → 对应字形含义的通用 Unicode 符号（项目符号常用图形）
const WINGDINGS_BULLET_MAP: Record<string, string> = {
  l: "●",
  m: "❍",
  n: "■",
  o: "□",
  p: "■",
  q: "❑",
  r: "❒",
  u: "◆",
  v: "❖",
  "\u00d8": "➢",
  "\u00fc": "✓"
};

/** 符号字体的项目符号字符映射为通用 Unicode（浏览器无 Wingdings 字体，直接绘制会显示原字母） */
function resolveBulletChar(char: string, font: string | undefined): string {
  if (!font) return char;
  const f = font.trim().toLowerCase();
  if (f === "wingdings" || f === "wingdings 1") return WINGDINGS_BULLET_MAP[char] ?? "•";
  return char;
}

function parsePPrEl(pPr: XmlElement, c: ColorCtx): LvlStyle {
  const run: RunStyle = {};
  const para: ParaStyle = {};
  const algn = alignFromAlgn(pPr.attr("algn"));
  if (algn) para.align = algn;
  const lvl = pPr.attr("lvl");
  if (lvl !== undefined) para.level = Math.max(0, Math.min(8, parseNum(lvl, 0)));
  const marL = pPr.attr("marL");
  if (marL !== undefined) para.marginLeftPx = emuToPx(parseNum(marL, 0));
  const indent = pPr.attr("indent");
  if (indent !== undefined) para.indentPx = emuToPx(parseNum(indent, 0));
  const lnSpc = pPr.find("lnSpc");
  if (lnSpc) {
    const pct = lnSpc.find("spcPct");
    if (pct) para.lineSpacing = Math.max(0.1, parseNum(pct.attr("val"), 100000) / 100000);
    const pts = lnSpc.find("spcPts");
    if (pts) para.lineSpacingPt = parseNum(pts.attr("val"), 0) / 100;
  }
  const spcBef = pPr.find("spcBef")?.find("spcPts");
  if (spcBef) para.spaceBeforePt = parseNum(spcBef.attr("val"), 0) / 100;
  const spcAft = pPr.find("spcAft")?.find("spcPts");
  if (spcAft) para.spaceAfterPt = parseNum(spcAft.attr("val"), 0) / 100;
  const buFont = pPr.find("buFont")?.attr("typeface");
  if (buFont) para.bulletFont = buFont;
  const buClr = pPr.find("buClr");
  if (buClr) {
    const color = resolveColorNode(buClr, c);
    if (color) para.bulletColor = color;
  }
  if (pPr.find("buNone")) {
    para.bullet = false;
  } else if (pPr.find("buChar")) {
    para.bullet = true;
    para.bulletChar = pPr.find("buChar")?.attr("char") ?? "•";
  } else if (pPr.find("buAutoNum")) {
    para.bullet = true;
    para.bulletChar = "•";
  } else if (pPr.find("buBlip")) {
    para.bullet = true;
    para.bulletChar = "•";
  }
  applyRunEl(run, pPr.find("defRPr"), c);
  return { run, para };
}

/** 解析 a:lstStyle / p:titleStyle / p:bodyStyle / p:otherStyle / p:defaultTextStyle */
function parseTextStyle(root: XmlElement | undefined, c: ColorCtx): TextStyle {
  if (!root) return EMPTY_TEXT_STYLE;
  const levels: (LvlStyle | undefined)[] = [];
  const defaultRun: RunStyle = {};
  for (const child of root.children) {
    const m = /^lvl([1-9])pPr$/.exec(child.local);
    if (m) {
      const idx = parseInt(m[1], 10) - 1;
      levels[idx] = parsePPrEl(child, c);
    } else if (child.local === "defPPr") {
      const s = parsePPrEl(child, c);
      assignDefined(defaultRun, s.run);
    } else if (child.local === "defRPr") {
      applyRunEl(defaultRun, child, c);
    }
  }
  return { levels, defaultRun };
}

/** 按优先级（低→高）合并各级样式，得到某个缩进级别的有效样式 */
function resolveLevel(chain: TextStyle[], lvl: number): LvlStyle {
  let run: RunStyle = {};
  let para: ParaStyle = {};
  for (const ts of chain) {
    if (!ts) continue;
    run = mergeRun(run, ts.defaultRun);
    const l = ts.levels[lvl] ?? ts.levels[ts.levels.length - 1];
    if (l) {
      run = mergeRun(run, l.run);
      para = mergePara(para, l.para);
    }
  }
  return { run, para };
}

/* ───────────────────────── 文本体解析 ───────────────────────── */

interface BodyProps {
  anchor?: "top" | "middle" | "bottom";
  wrap?: boolean;
  insets?: [number, number, number, number];
  vert?: "horz" | "vert" | "vert270";
  autofit?: "none" | "norm" | "shape";
  /** normAutofit 字号缩放比例（0..1） */
  fontScale?: number;
  /** normAutofit 行距缩减比例（0..1） */
  lnSpcReduction?: number;
}

function parseBodyPr(el: XmlElement | undefined): BodyProps {
  const out: BodyProps = {};
  if (!el) return out;
  const anchor = el.attr("anchor");
  if (anchor === "t") out.anchor = "top";
  else if (anchor === "ctr") out.anchor = "middle";
  else if (anchor === "b") out.anchor = "bottom";
  const wrap = el.attr("wrap");
  if (wrap === "none") out.wrap = false;
  else if (wrap === "square") out.wrap = true;
  const l = el.attr("lIns");
  const t = el.attr("tIns");
  const r = el.attr("rIns");
  const b = el.attr("bIns");
  if (l !== undefined || t !== undefined || r !== undefined || b !== undefined) {
    out.insets = [
      l !== undefined ? emuToPx(parseNum(l, 91440)) : emuToPx(91440),
      t !== undefined ? emuToPx(parseNum(t, 45720)) : emuToPx(45720),
      r !== undefined ? emuToPx(parseNum(r, 91440)) : emuToPx(91440),
      b !== undefined ? emuToPx(parseNum(b, 45720)) : emuToPx(45720)
    ];
  }
  const vert = el.attr("vert");
  if (vert === "vert" || vert === "vert270" || vert === "eaVert") out.vert = vert === "vert270" ? "vert270" : "vert";
  else if (vert === "horz") out.vert = "horz";
  const na = el.find("normAutofit");
  if (na) {
    out.autofit = "norm";
    const fs = na.attr("fontScale");
    if (fs !== undefined) out.fontScale = Math.max(0.1, Math.min(1, parseNum(fs, 100000) / 100000));
    const lr = na.attr("lnSpcReduction");
    if (lr !== undefined) out.lnSpcReduction = Math.max(0, Math.min(0.9, parseNum(lr, 0) / 100000));
  } else if (el.find("spAutoFit")) out.autofit = "shape";
  else if (el.find("noAutofit")) out.autofit = "none";
  return out;
}

interface TextBodyOpts {
  bodyProps?: BodyProps;
  defaultSizePt?: number;
  fallbackColor?: string;
}

function parseTextBody(txBody: XmlElement, chain: TextStyle[], c: ColorCtx, opts: TextBodyOpts = {}): SlideTextBody | undefined {
  const paras: SlideParagraph[] = [];
  const pEls = txBody.findAll("p");
  const bp = { ...(opts.bodyProps ?? {}), ...stripUndefined(parseBodyPr(txBody.find("bodyPr"))) };
  const fontScale = bp.autofit === "norm" ? (bp.fontScale ?? 1) : 1;
  for (const pEl of pEls) {
    const pPr = pEl.find("pPr");
    const lvl = Math.max(0, Math.min(8, parseNum(pPr?.attr("lvl"), 0)));
    let st = resolveLevel(chain, lvl);
    if (pPr) {
      const over = parsePPrEl(pPr, c);
      st = { run: mergeRun(st.run, over.run), para: mergePara(st.para, over.para) };
    }
    const runs: SlideRun[] = [];
    const pushRun = (text: string, rSrc: XmlElement | undefined, isBreak = false) => {
      const rs: RunStyle = { ...st.run };
      if (rSrc) applyRunEl(rs, rSrc, c);
      const sizePt = (rs.sizePt ?? opts.defaultSizePt ?? 18) * fontScale;
      const run: SlideRun = { text, sizePt };
      if (rs.bold !== undefined) run.bold = rs.bold;
      if (rs.italic !== undefined) run.italic = rs.italic;
      if (rs.underline) run.underline = true;
      if (rs.strike) run.strike = true;
      const color = rs.color ?? opts.fallbackColor;
      if (color) run.color = color;
      if (rs.font) run.font = rs.font;
      if (rs.fontEa) run.fontEa = rs.fontEa;
      if (rs.baseline) run.baseline = rs.baseline;
      if (rs.highlight) run.highlight = rs.highlight;
      if (rs.effects) run.effects = rs.effects;
      if (isBreak) run.text = "\n";
      runs.push(run);
    };
    for (const child of pEl.children) {
      if (child.local === "r" || child.local === "fld") {
        const t = child.find("t")?.text ?? "";
        if (!t) continue;
        pushRun(t, child.find("rPr"));
      } else if (child.local === "br") {
        pushRun("\n", child.find("rPr"), true);
      }
    }
    if (runs.length === 0) {
      // 空段落：占位空行（保留字号以便行高计算）；若末尾空段可能只是编辑残留，仍按 PowerPoint 行为保留
      // 空段行高以 a:endParaRPr 为准（PowerPoint/WPS 均按该字号排版空行），缺省时才回退样式链/18pt
      const rs: RunStyle = { ...st.run };
      applyRunEl(rs, pEl.find("endParaRPr"), c);
      const run: SlideRun = { text: "", sizePt: (rs.sizePt ?? opts.defaultSizePt ?? 18) * fontScale };
      const color = rs.color ?? opts.fallbackColor;
      if (color) run.color = color;
      runs.push(run);
    }
    const para: SlideParagraph = { runs };
    const pa = st.para;
    if (pa.align) para.align = pa.align;
    if (pa.level !== undefined) para.level = pa.level;
    if (pa.bullet) {
      para.bullet = true;
      para.bulletChar = resolveBulletChar(pa.bulletChar ?? "•", pa.bulletFont);
      if (pa.bulletColor) para.bulletColor = pa.bulletColor;
    }
    if (pa.lineSpacing !== undefined) para.lineSpacing = pa.lineSpacing;
    if (pa.lineSpacingPt !== undefined) para.lineSpacingPt = pa.lineSpacingPt;
    if (pa.spaceBeforePt !== undefined) para.spaceBeforePt = pa.spaceBeforePt;
    if (pa.spaceAfterPt !== undefined) para.spaceAfterPt = pa.spaceAfterPt;
    if (pa.marginLeftPx !== undefined) para.marginLeftPx = pa.marginLeftPx;
    if (pa.indentPx !== undefined) para.indentPx = pa.indentPx;
    paras.push(para);
  }
  if (paras.length === 0) return undefined;
  const body: SlideTextBody = { paragraphs: paras };
  if (bp.anchor) body.anchor = bp.anchor;
  if (bp.wrap !== undefined) body.wrap = bp.wrap;
  if (bp.insets) body.insets = bp.insets;
  if (bp.vert) body.vert = bp.vert;
  // 文本体级缺省效果：段落样式链中的缺省 run（defRPr / 缺省段落样式）携带的 effectLst
  const bodyFx = bodyEffectsOf(paras);
  if (bodyFx) body.effects = bodyFx;
  if (bp.autofit) body.autofit = bp.autofit;
  if (bp.autofit === "norm") {
    if (bp.fontScale !== undefined) body.fontScale = bp.fontScale;
    if (bp.lnSpcReduction !== undefined) body.lnSpcReduction = bp.lnSpcReduction;
  }
  if (opts.defaultSizePt !== undefined) body.defaultSizePt = opts.defaultSizePt;
  return body;
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  const out: Partial<T> = {};
  for (const key in o) if ((o as Record<string, unknown>)[key] !== undefined) (out as Record<string, unknown>)[key] = (o as Record<string, unknown>)[key];
  return out;
}

/** 文本体级缺省效果：全部非空 run 携带且一致的效果（来自样式链缺省 run 的 effectLst）；否则由 run 级效果各自承担 */
function bodyEffectsOf(paras: SlideParagraph[]): SlideEffects | undefined {
  let common: SlideEffects | undefined;
  let first = true;
  for (const p of paras) {
    for (const r of p.runs) {
      if (r.text === "") continue;
      if (!r.effects) return undefined;
      if (first) {
        common = r.effects;
        first = false;
      } else if (JSON.stringify(common) !== JSON.stringify(r.effects)) {
        return undefined;
      }
    }
  }
  return common;
}

/* ───────────────────────── 几何与占位符 ───────────────────────── */

interface XfrmInfo {
  x: number;
  y: number;
  w: number;
  h: number;
  rotation?: number;
  flipH?: boolean;
  flipV?: boolean;
}

function parseXfrm(el: XmlElement | undefined): XfrmInfo | undefined {
  if (!el) return undefined;
  const off = el.find("off");
  const ext = el.find("ext");
  if (!off || !ext) return undefined;
  const out: XfrmInfo = {
    x: emuToPx(parseNum(off.attr("x"), 0)),
    y: emuToPx(parseNum(off.attr("y"), 0)),
    w: Math.max(0, emuToPx(parseNum(ext.attr("cx"), 0))),
    h: Math.max(0, emuToPx(parseNum(ext.attr("cy"), 0)))
  };
  const rot = el.attr("rot");
  if (rot !== undefined) {
    const deg = parseNum(rot, 0) / 60000;
    if (deg !== 0) out.rotation = deg;
  }
  const fh = attrBool(el, "flipH");
  if (fh) out.flipH = true;
  const fv = attrBool(el, "flipV");
  if (fv) out.flipV = true;
  return out;
}

/* ───────────────────────── 形状几何（预设 / 自定义路径） ───────────────────────── */

/** 解析 a:avLst 中的数值调整值（fmla="val N"） */
function parseAdjLst(avLst: XmlElement | undefined): Record<string, number> | undefined {
  const out: Record<string, number> = {};
  for (const gdEl of avLst?.findAll("gd") ?? []) {
    const name = gdEl.attr("name");
    const fmla = gdEl.attr("fmla");
    if (!name || !fmla) continue;
    const m = /^val\s+(-?[\d.]+(?:e[+-]?\d+)?)$/i.exec(fmla.trim());
    if (m) out[name] = parseNum(m[1], 0);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** 坐标文本：纯数值转 number，否则保留公式字符串供 gd 求值器处理 */
function geomCoord(v: string | undefined): PresetCoord {
  if (v === undefined) return 0;
  const t = v.trim();
  if (t === "") return 0;
  const n = Number(t);
  return Number.isFinite(n) ? n : t;
}

/** 解析 a:custGeom 的路径列表 */
function parseCustomGeomPaths(custGeom: XmlElement): SlideCustomPath[] {
  const out: SlideCustomPath[] = [];
  for (const p of custGeom.find("pathLst")?.findAll("path") ?? []) {
    const w = Math.max(0, parseNum(p.attr("w"), 0));
    const h = Math.max(0, parseNum(p.attr("h"), 0));
    const cmds: PresetPathCommand[] = [];
    for (const child of p.children) {
      switch (child.local) {
        case "moveTo": {
          const pt = child.find("pt");
          if (pt) cmds.push({ c: "M", x: geomCoord(pt.attr("x")), y: geomCoord(pt.attr("y")) });
          break;
        }
        case "lnTo": {
          const pt = child.find("pt");
          if (pt) cmds.push({ c: "L", x: geomCoord(pt.attr("x")), y: geomCoord(pt.attr("y")) });
          break;
        }
        case "cubicBezTo": {
          const pts = child.findAll("pt");
          if (pts.length >= 3) {
            cmds.push({
              c: "C",
              x1: geomCoord(pts[0].attr("x")),
              y1: geomCoord(pts[0].attr("y")),
              x2: geomCoord(pts[1].attr("x")),
              y2: geomCoord(pts[1].attr("y")),
              x: geomCoord(pts[2].attr("x")),
              y: geomCoord(pts[2].attr("y"))
            });
          }
          break;
        }
        case "quadBezTo": {
          const pts = child.findAll("pt");
          if (pts.length >= 2) {
            cmds.push({
              c: "Q",
              x1: geomCoord(pts[0].attr("x")),
              y1: geomCoord(pts[0].attr("y")),
              x: geomCoord(pts[1].attr("x")),
              y: geomCoord(pts[1].attr("y"))
            });
          }
          break;
        }
        case "arcTo": {
          cmds.push({
            c: "A",
            wR: geomCoord(child.attr("wR")),
            hR: geomCoord(child.attr("hR")),
            stAng: geomCoord(child.attr("stAng")),
            swAng: geomCoord(child.attr("swAng"))
          });
          break;
        }
        case "close":
          cmds.push({ c: "Z" });
          break;
      }
    }
    const path: SlideCustomPath = { w, h, cmds };
    const fillAttr = p.attr("fill");
    if (fillAttr === "none") path.fill = false;
    const strokeAttr = p.attr("stroke");
    if (strokeAttr === "none") path.stroke = false;
    out.push(path);
  }
  return out;
}

/** 解析形状几何：预设名 + 完整几何描述（优先于 preset） */
function parseGeometry(spPr: XmlElement | undefined, fallbackPreset: string): { preset: string; geometry?: SlideShapeGeometry } {
  const prstGeom = spPr?.find("prstGeom");
  const prst = prstGeom?.attr("prst");
  if (prst) {
    const adj = parseAdjLst(prstGeom!.find("avLst"));
    // line 作为预设名直接沿用 core 引擎的 line 定义
    return { preset: prst, geometry: adj ? { kind: "prst", prst, adj } : { kind: "prst", prst } };
  }
  const custGeom = spPr?.find("custGeom");
  if (custGeom) {
    const paths = parseCustomGeomPaths(custGeom);
    if (paths.length > 0 && paths.some(p => p.cmds.length > 0)) {
      const adj = parseAdjLst(custGeom.find("avLst"));
      return { preset: "custom", geometry: adj ? { kind: "cust", paths, adj } : { kind: "cust", paths } };
    }
    return { preset: "rect" };
  }
  return { preset: fallbackPreset };
}

/** 将祖先组累积的仿射矩阵写入元素（无变换时省略） */
function attachGroupTransform(el: SlideElement, o: ElementParseOpts): void {
  const m = o.matrix;
  if (!m) return;
  if (m.a === 1 && m.b === 0 && m.c === 0 && m.d === 1 && m.e === 0 && m.f === 0) return;
  el.groupTransform = { a: m.a, b: m.b, c: m.c, d: m.d, e: m.e, f: m.f };
}

interface PhRecord {
  type?: string;
  idx?: string;
  xfrm?: XfrmInfo;
  styleEl?: XmlElement;
  bodyPrEl?: XmlElement;
}

function collectPhRecords(spTree: XmlElement): PhRecord[] {
  const out: PhRecord[] = [];
  const walk = (parent: XmlElement) => {
    for (const el of parent.children) {
      if (el.local === "AlternateContent") {
        const branch = el.find("Fallback") ?? el.find("Choice");
        if (branch) walk(branch);
        continue;
      }
      if (el.local !== "sp") continue;
      const nv = el.find("nvSpPr");
      const ph = nv?.find("nvPr")?.find("ph");
      if (!ph) continue;
      const txBody = el.find("txBody");
      out.push({
        type: ph.attr("type"),
        idx: ph.attr("idx"),
        xfrm: parseXfrm(el.find("spPr")?.find("xfrm")),
        styleEl: txBody?.find("lstStyle"),
        bodyPrEl: txBody?.find("bodyPr")
      });
    }
  };
  walk(spTree);
  return out;
}

const PH_ALIASES: Record<string, string[]> = {
  ctrTitle: ["ctrTitle", "title"],
  title: ["title", "ctrTitle"],
  subTitle: ["subTitle", "body", "obj"],
  body: ["body", "obj", "subTitle"],
  obj: ["obj", "body"],
  tbl: ["tbl", "body", "obj"],
  chart: ["chart", "body", "obj"],
  dgm: ["dgm", "body", "obj"],
  media: ["media", "body", "obj"],
  pic: ["pic", "body", "obj"],
  clipArt: ["clipArt", "body", "obj"]
};

function findPh(records: PhRecord[], type: string | undefined, idx: string | undefined): PhRecord | undefined {
  if (idx !== undefined) {
    const byIdx = records.find(r => r.idx === idx);
    if (byIdx) return byIdx;
  }
  if (type) {
    for (const candidate of PH_ALIASES[type] ?? [type]) {
      const hit = records.find(r => r.type === candidate);
      if (hit) return hit;
    }
  }
  return undefined;
}

/* ───────────────────────── 幻灯片上下文 ───────────────────────── */

interface SlideCtx {
  zip: ZipArchive;
  ctx: ParseContext;
  theme: ThemeData;
  clrMap: Record<string, string>;
  assets: Record<string, SlideAsset>;
  assetByPath: Map<string, string>;
  warned: Set<string>;
  slideW: number;
  slideH: number;
  /** 全局表格样式表（ppt/tableStyles.xml），颜色按当前页主题解析 */
  tableStyles?: TableStylesData;
  /** 页内表格样式解析缓存（主题随页变化，按页重建） */
  tableStyleCache?: Map<string, TableStyleDef | undefined>;
}

function warnOnce(sc: SlideCtx, code: string, message: string, detail?: Record<string, unknown>): void {
  if (sc.warned.has(code)) return;
  sc.warned.add(code);
  sc.ctx.warn(code, message, detail);
}

/** 递归收集元素下全部文本节点（SmartArt dataModel 的 a:t 位于 dgm:pt / dgm:t 深层） */
function collectTextDeep(el: XmlElement, out: string[], limit: number): void {
  for (const c of el.children) {
    if (out.length >= limit) return;
    if (c.local === "t") {
      const t = (c.text ?? "").trim();
      if (t) out.push(t);
    }
    collectTextDeep(c, out, limit);
  }
}

/** 递归查找指定本地名的后代元素（图表 title / series tx 的 a:t 位于深层缓存中） */
function collectByLocalDeep(el: XmlElement, local: string, out: XmlElement[], limit: number): void {
  for (const c of el.children) {
    if (out.length >= limit) return;
    if (c.local === local) out.push(c);
    collectByLocalDeep(c, local, out, limit);
  }
}

interface TextInherit {
  layoutRec?: PhRecord;
  masterRec?: PhRecord;
  /** master.txStyles[group] 解析结果 */
  groupStyle?: TextStyle;
  defaultTextStyle?: TextStyle;
}

function buildTextChain(ownLstStyle: XmlElement | undefined, inh: TextInherit, c: ColorCtx): TextStyle[] {
  const chain: TextStyle[] = [];
  if (inh.defaultTextStyle) chain.push(inh.defaultTextStyle);
  if (inh.groupStyle) chain.push(inh.groupStyle);
  if (inh.masterRec?.styleEl) chain.push(parseTextStyle(inh.masterRec.styleEl, c));
  if (inh.layoutRec?.styleEl) chain.push(parseTextStyle(inh.layoutRec.styleEl, c));
  if (ownLstStyle) chain.push(parseTextStyle(ownLstStyle, c));
  return chain;
}

interface ElementParseOpts {
  rels: Map<string, Rel>;
  /** 是否是幻灯片主体（需要解析占位符继承、图片、表格等）；false 时只解析非占位符形状 */
  isSlide: boolean;
  inh?: TextInherit;
  /** 祖先组累积的仿射变换矩阵（作用于元素坐标系 → 幻灯片坐标系），缺省恒等 */
  matrix?: Matrix;
  /** 最近一层组的 grpSpPr 填充（供子形状 a:grpFill 引用） */
  groupFill?: FillSpec;
}

function colorCtxOf(sc: SlideCtx, phClr?: string): ColorCtx {
  return { theme: sc.theme, clrMap: sc.clrMap, phClr };
}

function makeId(cNvPr: XmlElement | undefined, fallback: string): string {
  return cNvPr?.attr("id") ?? fallback;
}

function applyStyleFillLine(
  spPr: XmlElement | undefined,
  styleEl: XmlElement | undefined,
  c: ColorCtx,
  imageCtx?: ImageCtx,
  groupFill?: FillSpec
): { fill?: string; gradient?: SlideGradient; fillImage?: SlideBlipFill; none?: boolean; line?: SlideLine } {
  const out: { fill?: string; gradient?: SlideGradient; fillImage?: SlideBlipFill; none?: boolean; line?: SlideLine } = {};
  // 1) 显式填充
  let handledFill = false;
  const ownFill = findFillChild(spPr);
  if (ownFill) {
    const f = ownFill.local === "grpFill" ? groupFill : parseFillEl(ownFill, c, imageCtx);
    handledFill = true;
    if (f) {
      if (f.fill) out.fill = f.fill;
      if (f.gradient) out.gradient = f.gradient;
      if (f.fillImage) out.fillImage = f.fillImage;
      if (f.none) out.none = true;
    }
  }
  if (!handledFill && styleEl) {
    const fillRef = styleEl.find("fillRef");
    const idx = parseNum(fillRef?.attr("idx"), 0);
    if (fillRef && idx > 0) {
      const phClr = resolveColorNode(fillRef, c);
      const styleElDef = c.theme.fillStyles[(idx - 1) % Math.max(1, c.theme.fillStyles.length)];
      if (styleElDef && c.theme.fillStyles.length > 0) {
        const f = parseFillEl(styleElDef, { ...c, phClr });
        if (f) {
          if (f.fill) out.fill = f.fill;
          if (f.gradient) out.gradient = f.gradient;
        }
      }
    }
  }
  // 2) 显式线条
  const ownLn = spPr?.find("ln");
  let lineHandled = false;
  if (ownLn) {
    const ln = parseLineEl(ownLn, c);
    lineHandled = true;
    if (ln) out.line = ln;
  }
  if (!lineHandled && styleEl) {
    const lnRef = styleEl.find("lnRef");
    const idx = parseNum(lnRef?.attr("idx"), 0);
    if (lnRef && idx > 0 && c.theme.lineStyles.length > 0) {
      const phClr = resolveColorNode(lnRef, c);
      const lnDef = c.theme.lineStyles[(idx - 1) % c.theme.lineStyles.length];
      const ln = parseLineEl(lnDef, { ...c, phClr });
      if (ln) out.line = ln;
    }
  }
  return out;
}

function fontRefColor(styleEl: XmlElement | undefined, c: ColorCtx): string | undefined {
  const fontRef = styleEl?.find("fontRef");
  if (!fontRef) return undefined;
  return resolveColorNode(fontRef, c);
}

function defaultPlaceholderRect(type: string, sc: SlideCtx): XfrmInfo {
  const sw = sc.slideW;
  const sh = sc.slideH;
  if (type === "title" || type === "ctrTitle") {
    return { x: sw * 0.08, y: sh * 0.05, w: sw * 0.84, h: sh * 0.16 };
  }
  return { x: sw * 0.08, y: sh * 0.25, w: sw * 0.84, h: sh * 0.65 };
}

function parseShapeElement(
  el: XmlElement,
  sc: SlideCtx,
  o: ElementParseOpts,
  counter: { n: number }
): { element?: SlideShape | SlideShape; ph?: PhRecord } {
  const nv = el.find("nvSpPr") ?? el.find("nvCxnSpPr");
  const cNvPr = nv?.find("cNvPr");
  const phEl = nv?.find("nvPr")?.find("ph");
  const spPr = el.find("spPr");
  const styleEl = el.find("style");
  const txBody = el.find("txBody");
  const src = el.local === "cxnSp" ? "line" : "shape";

  if (phEl && !o.isSlide) {
    return { ph: undefined };
  }

  const phType = phEl ? phEl.attr("type") ?? "obj" : undefined;
  const phIdx = phEl?.attr("idx");
  const inh = o.inh;
  let ownXfrm = parseXfrm(spPr?.find("xfrm"));
  if (!ownXfrm && phEl) {
    ownXfrm = inh?.layoutRec?.xfrm ?? inh?.masterRec?.xfrm ?? defaultPlaceholderRect(phType ?? "obj", sc);
  }
  if (!ownXfrm) return {};

  // 显式几何（预设或自定义路径）
  const geom = parseGeometry(spPr, src === "line" ? "line" : "rect");
  const preset = geom.preset;

  const c = colorCtxOf(sc);
  const textBodyProps: BodyProps = {
    ...stripUndefined(parseBodyPr(inh?.masterRec?.bodyPrEl)),
    ...stripUndefined(parseBodyPr(inh?.layoutRec?.bodyPrEl)),
    ...stripUndefined(parseBodyPr(txBody?.find("bodyPr")))
  };
  let text: SlideTextBody | undefined;
  if (txBody) {
    const chain = buildTextChain(txBody.find("lstStyle"), inh ?? {}, c);
    text = parseTextBody(txBody, chain, c, {
      bodyProps: textBodyProps,
      defaultSizePt: 18,
      fallbackColor: fontRefColor(styleEl, c)
    });
    // 去掉完全没有文字的占位段落集合（仅 bodyPr 无内容）
    if (text && text.paragraphs.every(p => p.runs.every(r => r.text === ""))) {
      if (phEl && !spPr?.find("ln") && !findFillChild(spPr)) text = undefined;
    }
  }

  const fl = applyStyleFillLine(spPr, styleEl, c, { sc, rels: o.rels }, o.groupFill);
  const hasExplicitVisual = !!(fl.fill || fl.gradient || fl.fillImage || fl.line || fl.none);

  // 空占位符不渲染（避免显示空框）
  if (phEl && !text && !hasExplicitVisual) return {};

  const element: SlideShape = {
    kind: "shape",
    id: makeId(cNvPr, `s${++counter.n}`),
    x: ownXfrm.x,
    y: ownXfrm.y,
    w: ownXfrm.w,
    h: ownXfrm.h,
    preset
  };
  const name = cNvPr?.attr("name");
  if (name) element.name = name;
  if (ownXfrm.rotation) element.rotation = ownXfrm.rotation;
  if (ownXfrm.flipH) element.flipH = true;
  if (ownXfrm.flipV) element.flipV = true;
  if (geom.geometry) element.geometry = geom.geometry;
  if (fl.fill) element.fill = fl.fill;
  if (fl.gradient) element.gradient = fl.gradient;
  if (fl.fillImage) element.fillImage = fl.fillImage;
  if (fl.line) element.line = fl.line;
  if (text) element.text = text;
  const shapeEffects = parseEffectLstEl(spPr?.find("effectLst"), c);
  if (shapeEffects) element.effects = shapeEffects;
  attachGroupTransform(element, o);
  return { element };
}

/* ───────────────────────── 图片 / 媒体 / OLE 辅助 ───────────────────────── */

/** 媒体标记元素本地名（兼容 a:videoFile / a:audioFile / p14:media / p:media / p:videoFile 等不同前缀） */
const MEDIA_LOCALS = new Set(["videoFile", "audioFile", "video", "audio", "media"]);
const OLE_LOCALS = new Set(["oleObj"]);

const VIDEO_EXT_RE = /\.(mp4|m4v|mov|avi|wmv|mkv|webm|ogv|mpe?g|3gp|3g2|asf|flv)(?:[?#].*)?$/i;
const AUDIO_EXT_RE = /\.(mp3|wav|wave|m4a|wma|aac|ogg|oga|opus|flac|aif|aiff|mid|midi|amr|weba)(?:[?#].*)?$/i;

/** 按本地名递归查找第一个后代元素（深度受限） */
function findDescendantByLocal(root: XmlElement | undefined, locals: Set<string>, depth = 0): XmlElement | undefined {
  if (!root || depth > 12) return undefined;
  for (const ch of root.children) {
    if (locals.has(ch.local)) return ch;
    const hit = findDescendantByLocal(ch, locals, depth + 1);
    if (hit) return hit;
  }
  return undefined;
}

/** 解析 a:srcRect 裁剪比例（全 0 时返回 undefined） */
function parseSrcRect(srcRect: XmlElement | undefined): { l: number; t: number; r: number; b: number } | undefined {
  if (!srcRect) return undefined;
  const pct = (a: string | undefined) => Math.max(0, Math.min(0.99, parseNum(a, 0) / 100000));
  const crop = { l: pct(srcRect.attr("l")), t: pct(srcRect.attr("t")), r: pct(srcRect.attr("r")), b: pct(srcRect.attr("b")) };
  return crop.l || crop.t || crop.r || crop.b ? crop : undefined;
}

/** 在子树中查找带 blip 的预览图（含 mc:AlternateContent 包裹的 p:pic / blipFill） */
function findPreviewBlip(root: XmlElement | undefined, depth = 0): { blip?: XmlElement; blipFill?: XmlElement } | undefined {
  if (!root || depth > 12) return undefined;
  if (root.local === "blipFill") {
    const blip = root.find("blip");
    if (blip) return { blip, blipFill: root };
  }
  if (root.local === "pic") {
    const bf = root.find("blipFill");
    const blip = bf?.find("blip");
    if (blip) return { blip, blipFill: bf };
  }
  for (const ch of root.children) {
    const hit = findPreviewBlip(ch, depth + 1);
    if (hit) return hit;
  }
  return undefined;
}

/** 结合标记元素与关系类型/目标扩展名判定媒体类别（无法判定时默认视频） */
function detectMediaKind(node: XmlElement, rel: Rel | undefined): "video" | "audio" {
  const local = node.local.toLowerCase();
  if (local.startsWith("audio")) return "audio";
  if (local.startsWith("video")) return "video";
  const type = rel?.type ?? "";
  if (/\/audio/i.test(type)) return "audio";
  if (/\/video/i.test(type)) return "video";
  const target = rel?.target ?? "";
  if (AUDIO_EXT_RE.test(target)) return "audio";
  if (VIDEO_EXT_RE.test(target)) return "video";
  // p14:media 等通用媒体标记：无法细分时按视频处理（渲染叠加播放图标）
  return "video";
}

function parsePicture(
  el: XmlElement,
  sc: SlideCtx,
  o: ElementParseOpts,
  counter: { n: number }
): SlideElement | undefined {
  const nv = el.find("nvPicPr");
  const cNvPr = nv?.find("cNvPr");
  const spPr = el.find("spPr");
  const xfrm = parseXfrm(spPr?.find("xfrm"));
  const x = xfrm?.x ?? 0;
  const y = xfrm?.y ?? 0;
  const w = xfrm?.w ?? 0;
  const h = xfrm?.h ?? 0;
  const id = makeId(cNvPr, `i${++counter.n}`);
  const name = cNvPr?.attr("name");
  const blipFill = el.find("blipFill");
  const blip = blipFill?.find("blip");
  const rid = blip?.attr("r:embed") ?? blip?.attrLocal("embed");

  // 媒体（视频 / 音频）：p:pic 的 nvPr 下携带 a:videoFile / a:audioFile / p14:media 等标记时优先产出媒体元素，
  // 其 blipFill 作为静态海报，不再产出普通图片（避免海报重复绘制）
  const mediaNode = findDescendantByLocal(nv?.find("nvPr"), MEDIA_LOCALS);
  if (mediaNode) {
    const mediaRid =
      mediaNode.attr("r:link") ?? mediaNode.attrLocal("link") ?? mediaNode.attr("r:embed") ?? mediaNode.attrLocal("embed");
    const mediaRel = mediaRid ? o.rels.get(mediaRid) : undefined;
    const media: SlideMedia = { kind: "media", id, x, y, w, h, mediaKind: detectMediaKind(mediaNode, mediaRel) };
    const resolvedMedia = resolveMediaAsset(sc, o.rels, mediaRid);
    if (resolvedMedia) {
      media.media = resolvedMedia.key;
      media.mediaKind = resolvedMedia.mime.toLowerCase().startsWith("audio/") ? "audio" : "video";
    }
    if (name) media.name = name;
    if (xfrm?.rotation) media.rotation = xfrm.rotation;
    if (xfrm?.flipH) media.flipH = true;
    if (xfrm?.flipV) media.flipV = true;
    if (rid) {
      const posterKey = resolveImageAsset(sc, o.rels, rid);
      if (posterKey) {
        media.poster = posterKey;
        const crop = parseSrcRect(blipFill?.find("srcRect"));
        if (crop) media.crop = crop;
      } else {
        // 海报引用存在但读取/识别失败：告警一次（媒体本身仍按占位框展示）
        warnOnce(sc, "slide.image", "存在缺失或格式不受支持的图片，已按占位框展示");
      }
    }
    const ln = parseLineEl(spPr?.find("ln"), colorCtxOf(sc));
    if (ln) media.line = ln;
    // 非矩形裁剪几何（与图片一致）
    const geom = parseGeometry(spPr, "rect");
    if (geom.geometry && geom.preset !== "rect") media.clipGeometry = geom.geometry;
    attachGroupTransform(media, o);
    return media;
  }

  const assetKey = resolveImageAsset(sc, o.rels, rid);
  if (!assetKey) {
    warnOnce(sc, "slide.image", "存在缺失或格式不受支持的图片，已按占位框展示");
    const ph: SlideElement = { kind: "placeholder", id, x, y, w, h, label: "[图片暂不支持预览]" };
    attachGroupTransform(ph, o);
    return ph;
  }
  const img: SlideImage = { kind: "image", id, x, y, w, h, asset: assetKey };
  if (name) img.name = name;
  if (xfrm?.rotation) img.rotation = xfrm.rotation;
  if (xfrm?.flipH) img.flipH = true;
  if (xfrm?.flipV) img.flipV = true;
  const crop = parseSrcRect(blipFill?.find("srcRect"));
  if (crop) img.crop = crop;
  const ln = parseLineEl(spPr?.find("ln"), colorCtxOf(sc));
  if (ln) img.line = ln;
  // 图片几何裁剪（非矩形时按几何路径裁剪）
  const geom = parseGeometry(spPr, "rect");
  if (geom.geometry && geom.preset !== "rect") img.clipGeometry = geom.geometry;
  attachGroupTransform(img, o);
  return img;
}

/* ───────────────────────── 表格样式（ppt/tableStyles.xml） ───────────────────────── */

interface TableCellStyleBorders {
  left?: SlideLine | null;
  right?: SlideLine | null;
  top?: SlideLine | null;
  bottom?: SlideLine | null;
  insideH?: SlideLine | null;
  insideV?: SlideLine | null;
  tlToBr?: SlideLine | null;
  blToTr?: SlideLine | null;
}

interface TableStylePart {
  fill?: string;
  fillNone?: boolean;
  borders?: TableCellStyleBorders;
  textColor?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
}

interface TableStyleDef {
  wholeTbl?: TableStylePart;
  band1H?: TableStylePart;
  band2H?: TableStylePart;
  band1V?: TableStylePart;
  band2V?: TableStylePart;
  firstRow?: TableStylePart;
  lastRow?: TableStylePart;
  firstCol?: TableStylePart;
  lastCol?: TableStylePart;
}

interface TableStylesData {
  def?: string;
  styles: Map<string, XmlElement>;
}

function loadTableStyles(zip: ZipArchive): TableStylesData | undefined {
  const root = readXml(zip, "ppt/tableStyles.xml");
  if (!root) return undefined;
  const styles = new Map<string, XmlElement>();
  for (const el of root.findAll("tblStyle")) {
    const id = el.attr("styleId");
    if (id) styles.set(id, el);
  }
  return { def: root.attr("def") || undefined, styles };
}

function parseTableStylePart(el: XmlElement | undefined, c: ColorCtx): TableStylePart | undefined {
  if (!el) return undefined;
  const part: TableStylePart = {};
  let any = false;
  const tcTx = el.find("tcTxStyle");
  if (tcTx) {
    const b = attrBool(tcTx, "b");
    if (b !== undefined) {
      part.bold = b;
      any = true;
    }
    const i = attrBool(tcTx, "i");
    if (i !== undefined) {
      part.italic = i;
      any = true;
    }
    const u = attrBool(tcTx, "u");
    if (u !== undefined) {
      part.underline = u;
      any = true;
    }
    const clrNode = tcTx.find("fontRef") ?? tcTx;
    const color = resolveColorNode(clrNode, c);
    if (color) {
      part.textColor = color;
      any = true;
    }
  }
  const tcStyle = el.find("tcStyle");
  if (tcStyle) {
    const fillHost = tcStyle.find("fill") ?? tcStyle;
    const fillEl = findFillChild(fillHost) ?? (fillHost.local === "noFill" ? fillHost : undefined);
    if (fillEl) {
      const f = parseFillEl(fillEl, c);
      if (f?.fill) {
        part.fill = f.fill;
        any = true;
      } else if (f?.gradient) {
        part.fill = f.gradient.from;
        any = true;
      } else if (f?.none) {
        part.fillNone = true;
        any = true;
      }
    } else if (tcStyle.find("noFill")) {
      part.fillNone = true;
      any = true;
    }
    const bdr = tcStyle.find("tcBdr");
    if (bdr) {
      const borders: TableCellStyleBorders = {};
      const sides: (keyof TableCellStyleBorders)[] = ["left", "right", "top", "bottom", "insideH", "insideV", "tlToBr", "blToTr"];
      for (const side of sides) {
        const sideEl = bdr.find(side);
        if (!sideEl) continue;
        const lnEl = sideEl.local === "ln" ? sideEl : sideEl.find("ln");
        if (lnEl) {
          const parsed = parseLineEl(lnEl, c);
          if (parsed !== undefined) {
            borders[side] = parsed;
            any = true;
          }
        } else if (sideEl.find("noFill") || sideEl.local === "noFill") {
          borders[side] = null;
          any = true;
        }
      }
      if (Object.keys(borders).length > 0) part.borders = borders;
    }
  }
  return any ? part : undefined;
}

function parseTableStyleDef(el: XmlElement | undefined, c: ColorCtx): TableStyleDef | undefined {
  if (!el) return undefined;
  const mk = (local: string) => parseTableStylePart(el.find(local), c);
  return {
    wholeTbl: mk("wholeTbl"),
    band1H: mk("band1H"),
    band2H: mk("band2H"),
    band1V: mk("band1V"),
    band2V: mk("band2V"),
    firstRow: mk("firstRow"),
    lastRow: mk("lastRow"),
    firstCol: mk("firstCol"),
    lastCol: mk("lastCol")
  };
}

function getTableStyle(sc: SlideCtx, styleId: string | undefined, c: ColorCtx): TableStyleDef | undefined {
  const data = sc.tableStyles;
  if (!data) return undefined;
  const id = styleId || data.def;
  if (!id) return undefined;
  const cache = sc.tableStyleCache;
  if (cache?.has(id)) return cache.get(id);
  const def = parseTableStyleDef(data.styles.get(id), c);
  cache?.set(id, def);
  return def;
}

type TableStyleLayerKind = "whole" | "row" | "col";

function applyTableStylePart(
  cell: SlideTableCell,
  part: TableStylePart | undefined,
  kind: TableStyleLayerKind,
  r: number,
  c: number,
  rowCount: number,
  colCount: number,
  explicitBorders: Set<string>
): void {
  if (!part) return;
  if (part.fillNone) delete cell.fill;
  else if (part.fill !== undefined) cell.fill = part.fill;
  if (part.borders) {
    const b = part.borders;
    const setBorder = (side: keyof TableCellStyleBorders, line: SlideLine | null | undefined) => {
      if (line === undefined || explicitBorders.has(side)) return;
      const target = side as "left" | "right" | "top" | "bottom" | "tlToBr" | "blToTr";
      if (line === null) {
        if (cell.borders) delete cell.borders[target];
        return;
      }
      if (!cell.borders) cell.borders = {};
      cell.borders[target] = line;
    };
    if (kind === "col" || c === 0) setBorder("left", b.left);
    if (kind === "col" || c === colCount - 1) setBorder("right", b.right);
    if (kind === "row" || r === 0) setBorder("top", b.top);
    if (kind === "row" || r === rowCount - 1) setBorder("bottom", b.bottom);
    if (b.insideH !== undefined && r < rowCount - 1) setBorder("bottom", b.insideH);
    if (b.insideV !== undefined && c < colCount - 1) setBorder("right", b.insideV);
    setBorder("tlToBr", b.tlToBr);
    setBorder("blToTr", b.blToTr);
  }
  if (cell.text) {
    for (const para of cell.text.paragraphs) {
      for (const run of para.runs) {
        if (part.textColor !== undefined && run.color === undefined) run.color = part.textColor;
        if (part.bold !== undefined && run.bold === undefined) run.bold = part.bold;
        if (part.italic !== undefined && run.italic === undefined) run.italic = part.italic;
        if (part.underline === true && run.underline === undefined) run.underline = true;
      }
    }
  }
}

function applyTableStyleToCell(
  cell: SlideTableCell,
  styleDef: TableStyleDef | undefined,
  r: number,
  c: number,
  rowCount: number,
  colCount: number,
  flags: { firstRow: boolean; lastRow: boolean; firstCol: boolean; lastCol: boolean; bandRow: boolean; bandCol: boolean }
): void {
  if (!styleDef || cell.covered) return;
  const explicit = new Set<string>();
  if (cell.borders) {
    for (const key of Object.keys(cell.borders)) {
      if ((cell.borders as Record<string, unknown>)[key]) explicit.add(key);
    }
  }
  const layers: [TableStylePart | undefined, TableStyleLayerKind][] = [];
  layers.push([styleDef.wholeTbl, "whole"]);
  if (flags.bandCol && !(flags.firstCol && c === 0) && !(flags.lastCol && c === colCount - 1)) {
    const ci = Math.max(0, c - (flags.firstCol ? 1 : 0));
    layers.push([ci % 2 === 0 ? styleDef.band1V : styleDef.band2V, "col"]);
  }
  if (flags.bandRow && !(flags.firstRow && r === 0) && !(flags.lastRow && r === rowCount - 1)) {
    const ri = Math.max(0, r - (flags.firstRow ? 1 : 0));
    layers.push([ri % 2 === 0 ? styleDef.band1H : styleDef.band2H, "row"]);
  }
  if (flags.firstCol && c === 0) layers.push([styleDef.firstCol, "col"]);
  if (flags.lastCol && c === colCount - 1) layers.push([styleDef.lastCol, "col"]);
  if (flags.firstRow && r === 0) layers.push([styleDef.firstRow, "row"]);
  if (flags.lastRow && r === rowCount - 1) layers.push([styleDef.lastRow, "row"]);
  for (const [part, kind] of layers) applyTableStylePart(cell, part, kind, r, c, rowCount, colCount, explicit);
}

function parseTableCell(tc: XmlElement, sc: SlideCtx, styleCtx?: ColorCtx): SlideTableCell {
  const c = styleCtx ?? colorCtxOf(sc);
  const txBody = tc.find("txBody");
  const tcPr = tc.find("tcPr");
  const cell: SlideTableCell = {
    colSpan: Math.max(1, parseNum(tc.attr("gridSpan"), 1)),
    rowSpan: Math.max(1, parseNum(tc.attr("rowSpan"), 1))
  };
  if (attrBool(tc, "hMerge") || attrBool(tc, "vMerge")) cell.covered = true;
  if (tcPr) {
    const fillEl = findFillChild(tcPr);
    if (fillEl) {
      const f = parseFillEl(fillEl, c);
      if (f?.fill) cell.fill = f.fill;
      else if (f?.gradient?.from) cell.fill = f.gradient.from;
    }
    const l = tcPr.attr("marL");
    const t = tcPr.attr("marT");
    const r = tcPr.attr("marR");
    const b = tcPr.attr("marB");
    if (l !== undefined || t !== undefined || r !== undefined || b !== undefined) {
      cell.insets = [
        emuToPx(parseNum(l, 91440)),
        emuToPx(parseNum(t, 45720)),
        emuToPx(parseNum(r, 91440)),
        emuToPx(parseNum(b, 45720))
      ];
    }
    const anchor = tcPr.attr("anchor");
    if (anchor === "t") cell.anchor = "top";
    else if (anchor === "ctr") cell.anchor = "middle";
    else if (anchor === "b") cell.anchor = "bottom";
    const borders: SlideTableCellBorders = {};
    const lnL = parseLineEl(tcPr.find("lnL"), c);
    if (lnL) borders.left = lnL;
    const lnR = parseLineEl(tcPr.find("lnR"), c);
    if (lnR) borders.right = lnR;
    const lnT = parseLineEl(tcPr.find("lnT"), c);
    if (lnT) borders.top = lnT;
    const lnB = parseLineEl(tcPr.find("lnB"), c);
    if (lnB) borders.bottom = lnB;
    const lnTlBr = parseLineEl(tcPr.find("lnTlToBr"), c);
    if (lnTlBr) borders.tlToBr = lnTlBr;
    const lnBlTr = parseLineEl(tcPr.find("lnBlToTr"), c);
    if (lnBlTr) borders.blToTr = lnBlTr;
    if (Object.keys(borders).length > 0) cell.borders = borders;
  }
  if (txBody) {
    const chain = buildTextChain(txBody.find("lstStyle"), {}, c);
    const text = parseTextBody(txBody, chain, c, { bodyProps: parseBodyPr(txBody.find("bodyPr")), defaultSizePt: 18 });
    if (text) cell.text = text;
  }
  return cell;
}

function parseTable(gf: XmlElement, tbl: XmlElement, sc: SlideCtx, o: ElementParseOpts, counter: { n: number }): SlideTable | undefined {
  const xfrmEl = gf.find("xfrm");
  const off = xfrmEl?.find("off");
  const ext = xfrmEl?.find("ext");
  const x = emuToPx(parseNum(off?.attr("x"), 0));
  const y = emuToPx(parseNum(off?.attr("y"), 0));
  const w = emuToPx(parseNum(ext?.attr("cx"), 0));
  const h = emuToPx(parseNum(ext?.attr("cy"), 0));
  const gridCols = tbl.find("tblGrid")?.findAll("gridCol") ?? [];
  const colWidths = gridCols.map(gc => emuToPx(parseNum(gc.attr("w"), 0)));
  const trEls = tbl.findAll("tr");
  const rowCount = trEls.length;
  const colCount = colWidths.length || Math.max(0, ...trEls.map(tr => tr.findAll("tc").length));
  const tblPr = tbl.find("tblPr");
  // 首行样式缺省启用（与 PowerPoint 常见表头展示一致）
  const flags = {
    firstRow: tblPr ? attrBool(tblPr, "firstRow") !== false : true,
    lastRow: attrBool(tblPr, "lastRow") === true,
    firstCol: attrBool(tblPr, "firstCol") === true,
    lastCol: attrBool(tblPr, "lastCol") === true,
    bandRow: attrBool(tblPr, "bandRow") !== false,
    bandCol: attrBool(tblPr, "bandCol") === true
  };
  const c = colorCtxOf(sc);
  const styleId = tblPr?.find("tableStyleId")?.text?.trim();
  const styleDef = getTableStyle(sc, styleId, c);
  const rows: SlideTableRow[] = [];
  let rIdx = 0;
  for (const tr of trEls) {
    const rowH = emuToPx(parseNum(tr.attr("h"), 0));
    const cells: SlideTableCell[] = [];
    let cIdx = 0;
    for (const tc of tr.findAll("tc")) {
      const cell = parseTableCell(tc, sc, c);
      if (!cell.covered) {
        applyTableStyleToCell(cell, styleDef, rIdx, cIdx, rowCount, colCount, flags);
      }
      cells.push(cell);
      cIdx++;
    }
    rows.push({ height: rowH, cells });
    rIdx++;
  }
  const cNvPr = gf.find("nvGraphicFramePr")?.find("cNvPr");
  const table: SlideTable = {
    kind: "table",
    id: makeId(cNvPr, `t${++counter.n}`),
    x,
    y,
    w,
    h,
    colWidths,
    rows
  };
  const name = cNvPr?.attr("name");
  if (name) table.name = name;
  const cellMar = tblPr?.find("tblCellMar");
  if (cellMar) {
    const mar = (nm: string, dflt: number) => {
      const el = cellMar.find(nm);
      return emuToPx(parseNum(el?.attr("w"), dflt));
    };
    table.cellMargins = [mar("marL", 91440), mar("marT", 45720), mar("marR", 91440), mar("marB", 45720)];
  }
  attachGroupTransform(table, o);
  return table;
}

/* ───────────────────────── 图表 / SmartArt 辅助 ───────────────────────── */

/** 构造 core 图表引擎所需的主题色映射（主题槽位 + clrMap 别名） */
function chartThemeColorsOf(sc: SlideCtx): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [slot, rgb] of Object.entries(sc.theme.colors)) out[slot] = rgbToHex(rgb);
  for (const [alias, mapped] of Object.entries(sc.clrMap)) {
    const hex = out[mapped];
    if (hex) out[alias] = hex;
  }
  return out;
}

function findDeepLocal(el: XmlElement, local: string): XmlElement | undefined {
  if (el.local === local) return el;
  for (const c of el.children) {
    const hit = findDeepLocal(c, local);
    if (hit) return hit;
  }
  return undefined;
}

/** 读取图表部件的 rels（chartStyle / chartColorStyle）并回填调色板与背景 */
function applyChartPartRels(sc: SlideCtx, chartPath: string, spec: ChartSpec): void {
  const rels = parseRels(sc.zip, relsPathFor(chartPath), dirOf(chartPath));
  if (rels.size === 0) return;
  const c = colorCtxOf(sc);
  for (const r of rels.values()) {
    const isStyle = /\/chartStyle$/i.test(r.type) || /chartStyle\d*\.xml$/i.test(r.target);
    const isColor = /\/chartColorStyle$/i.test(r.type) || /colorStyle\d*\.xml$/i.test(r.target);
    if (!isStyle && !isColor) continue;
    const root = readXml(sc.zip, r.target);
    if (!root) continue;
    if (isColor) {
      // chartColorStyle：colorStyle 下依序的 schemeClr/srgbClr 即系列色板
      const styleEl = findDeepLocal(root, "colorStyle") ?? root;
      const colors: string[] = [];
      for (const ch of styleEl.children) {
        if (!COLOR_LOCALS.has(ch.local)) continue;
        const css = resolveColorNode(ch, c);
        if (css) colors.push(css.replace(/^#/, "").toUpperCase());
      }
      if (colors.length === 0) {
        const dps: XmlElement[] = [];
        collectByLocalDeep(styleEl, "dataPoint", dps, 20);
        for (const dp of dps) {
          const solid = dp.find("solidFill");
          const css = solid ? resolveColorNode(solid, c) : undefined;
          if (css) colors.push(css.replace(/^#/, "").toUpperCase());
        }
      }
      if (colors.length > 0) spec.palette = colors;
    } else {
      // chartStyle：chartArea 的 spPr 提供图表背景填充
      const styleEl = findDeepLocal(root, "chartStyle") ?? root;
      const area = styleEl.find("chartArea") ?? findDeepLocal(styleEl, "chartArea");
      const solid = area?.find("spPr")?.find("solidFill");
      const css = solid ? resolveColorNode(solid, c) : undefined;
      if (css) spec.background = css;
    }
  }
}

const DIAGRAM_BLOCK_FILLS = ["#DCE6F5", "#E3F0DC", "#FBE9D7", "#EDE2F3", "#FDF3D0", "#D9EEF2"];

/** 查找 SmartArt 的 diagram drawing part（优先 data part rels，再按编号猜同目录 drawingN.xml，最后查幻灯片 rels） */
function findDiagramDrawing(
  sc: SlideCtx,
  dataPath: string | undefined,
  slideRels: Map<string, Rel>
): { root: XmlElement; rels: Map<string, Rel> } | undefined {
  const candidates: string[] = [];
  if (dataPath) {
    const dataRels = parseRels(sc.zip, relsPathFor(dataPath), dirOf(dataPath));
    for (const r of dataRels.values()) {
      if (/diagramDrawing/i.test(r.type) || /\/diagrams\/drawing\d*\.xml$/i.test(r.target)) candidates.push(r.target);
    }
    const guess = dataPath.replace(/data(\d*)\.xml$/i, "drawing$1.xml");
    if (guess !== dataPath) candidates.push(guess);
  }
  for (const r of slideRels.values()) {
    if (/diagramDrawing/i.test(r.type) || /\/diagrams\/drawing\d*\.xml$/i.test(r.target)) candidates.push(r.target);
  }
  const seen = new Set<string>();
  for (const p of candidates) {
    if (seen.has(p)) continue;
    seen.add(p);
    const root = readXml(sc.zip, p);
    if (root) return { root, rels: parseRels(sc.zip, relsPathFor(p), dirOf(p)) };
  }
  return undefined;
}

/** 回退：从 dataModel 的节点文本生成简易网格布局块（相对图框局部坐标） */
function simpleDiagramBlocks(dataRoot: XmlElement, w: number, h: number): SlideDiagramBlock[] {
  const pts: XmlElement[] = [];
  const walk = (el: XmlElement): void => {
    for (const c of el.children) {
      if (c.local === "pt") pts.push(c);
      walk(c);
    }
  };
  walk(dataRoot);
  const seen = new Set<string>();
  const texts: string[] = [];
  for (const pt of pts) {
    const arr: string[] = [];
    collectTextDeep(pt, arr, 4);
    const text = arr.join(" ").trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    texts.push(text);
    if (texts.length >= 12) break;
  }
  const n = texts.length;
  if (n === 0) return [];
  const aspect = w / Math.max(1, h);
  let cols = Math.max(1, Math.min(n, Math.round(Math.sqrt(n * aspect))));
  if (n <= 3 && aspect >= 1.2) cols = n;
  const rows = Math.ceil(n / cols);
  const gap = Math.min(w / (cols + 1), h / (rows + 1)) * 0.25;
  const bw = Math.max(1, (w - gap * (cols + 1)) / cols);
  const bh = Math.max(1, (h - gap * (rows + 1)) / rows);
  const out: SlideDiagramBlock[] = [];
  for (let i = 0; i < n; i++) {
    const r = Math.floor(i / cols);
    const col = i % cols;
    out.push({
      text: texts[i],
      x: gap + col * (bw + gap),
      y: gap + r * (bh + gap),
      w: bw,
      h: bh,
      fill: DIAGRAM_BLOCK_FILLS[i % DIAGRAM_BLOCK_FILLS.length]
    });
  }
  return out;
}

function parseGraphicFrame(gf: XmlElement, sc: SlideCtx, o: ElementParseOpts, counter: { n: number }): SlideElement | undefined {
  const cNvPr = gf.find("nvGraphicFramePr")?.find("cNvPr");
  const id = makeId(cNvPr, `g${++counter.n}`);
  const graphicData = gf.find("graphic")?.find("graphicData");
  const uri = graphicData?.attr("uri") ?? "";
  const xfrmEl = gf.find("xfrm");
  const off = xfrmEl?.find("off");
  const ext = xfrmEl?.find("ext");
  const x = emuToPx(parseNum(off?.attr("x"), 0));
  const y = emuToPx(parseNum(off?.attr("y"), 0));
  const w = emuToPx(parseNum(ext?.attr("cx"), 0));
  const h = emuToPx(parseNum(ext?.attr("cy"), 0));
  const name = cNvPr?.attr("name");
  const tbl = graphicData?.find("tbl");
  if (tbl) {
    const t = parseTable(gf, tbl, sc, o, counter);
    if (t) return t;
  }
  if (/chart/i.test(uri) || graphicData?.find("chart")) {
    const chart: SlideChart = { kind: "chart", id, x, y, w, h };
    if (name) chart.name = name;
    const chartRef = graphicData?.find("chart");
    const rid = chartRef?.attr("r:id") ?? chartRef?.attrLocal("id");
    const rel = rid ? o.rels.get(rid) : undefined;
    const chartRoot = rel ? readXml(sc.zip, rel.target) : undefined;
    if (chartRoot) {
      const spec = parseChartSpace(chartRoot, { themeColors: chartThemeColorsOf(sc) });
      // 图表 rels（style / colors）回填调色板与背景
      if (rel) applyChartPartRels(sc, rel.target, spec);
      chart.spec = spec;
      if (spec.rawType) chart.chartType = spec.rawType;
      if (spec.title) chart.title = spec.title;
      const summary = spec.series.map(s => s.name).filter((s): s is string => !!s && s.length > 0);
      if (summary.length > 0) chart.seriesSummary = summary;
      for (const issue of spec.issues ?? []) {
        warnOnce(sc, issue.code, issue.message, issue.detail !== undefined ? { detail: issue.detail } : undefined);
      }
    }
    attachGroupTransform(chart, o);
    return chart;
  }
  if (/diagram/i.test(uri) || graphicData?.find("relIds")) {
    const dgm: SlideDiagram = { kind: "diagram", id, x, y, w, h };
    if (name) dgm.name = name;
    const relIds = graphicData?.find("relIds");
    const rid = relIds?.attr("r:dm") ?? relIds?.attrLocal("dm");
    const rel = rid ? o.rels.get(rid) : undefined;
    const dataRoot = rel ? readXml(sc.zip, rel.target) : undefined;
    if (dataRoot) {
      const dgmTexts: string[] = [];
      collectTextDeep(dataRoot, dgmTexts, 20);
      if (dgmTexts.length > 0) dgm.label = dgmTexts.join(" ");
    }
    // 1) 优先解析 diagram drawing part（预渲染的形状树，复用幻灯片形状解析）
    const drawing = findDiagramDrawing(sc, rel?.target, o.rels);
    if (drawing) {
      const spTree = findDeepLocal(drawing.root, "spTree");
      if (spTree) {
        const kids = parseNodeList(spTree, sc, { rels: drawing.rels, isSlide: false }, counter);
        if (kids.length > 0) dgm.elements = kids;
      }
    }
    // 2) 回退：用数据模型节点文本生成简易布局块
    if ((!dgm.elements || dgm.elements.length === 0) && dataRoot) {
      const blocks = simpleDiagramBlocks(dataRoot, w, h);
      if (blocks.length > 0) dgm.blocks = blocks;
    }
    attachGroupTransform(dgm, o);
    return dgm;
  }
  const oleObj = graphicData?.find("oleObj") ?? findDescendantByLocal(graphicData, OLE_LOCALS);
  if (/ole/i.test(uri) || oleObj) {
    const ole: SlideOle = { kind: "ole", id, x, y, w, h };
    if (name) ole.name = name;
    const progId = oleObj?.attr("progId") ?? oleObj?.find("progId")?.text ?? oleObj?.find("progId")?.attr("val");
    if (progId) ole.progId = progId;
    // 预览图来源：graphicData 直接 p:pic → oleObj 子树（含 mc:AlternateContent 包裹的 p:pic）→ graphicData 其它分支
    let asset: string | undefined;
    let crop: { l: number; t: number; r: number; b: number } | undefined;
    for (const cand of [graphicData?.find("pic"), oleObj, graphicData]) {
      const preview = findPreviewBlip(cand);
      if (!preview?.blip) continue;
      const rid = preview.blip.attr("r:embed") ?? preview.blip.attrLocal("embed");
      const key = resolveImageAsset(sc, o.rels, rid);
      if (key) {
        asset = key;
        crop = parseSrcRect(preview.blipFill?.find("srcRect"));
        break;
      }
    }
    if (asset) {
      ole.asset = asset;
      if (crop) ole.crop = crop;
    }
    if (!asset) warnOnce(sc, "slide.unsupported", "存在暂不支持的 OLE 对象（缺少可用预览图），已按占位框展示");
    attachGroupTransform(ole, o);
    return ole;
  }
  warnOnce(sc, "slide.unsupported", "存在暂不支持的图形框对象，已按占位框展示");
  const ph: SlideElement = { kind: "placeholder", id, x, y, w, h, label: "[暂不支持的对象]" };
  attachGroupTransform(ph, o);
  return ph;
}

function parseNodeList(parent: XmlElement, sc: SlideCtx, o: ElementParseOpts, counter: { n: number }): SlideElement[] {
  const out: SlideElement[] = [];
  for (const el of parent.children) {
    if (el.local === "AlternateContent") {
      const branch = el.find("Fallback") ?? el.find("Choice");
      if (branch) out.push(...parseNodeList(branch, sc, o, counter));
      continue;
    }
    if (el.local === "sp" || el.local === "cxnSp") {
      const r = parseShapeElement(el, sc, o, counter);
      if (r.element) out.push(r.element);
    } else if (el.local === "pic") {
      const img = parsePicture(el, sc, o, counter);
      if (img) out.push(img);
    } else if (el.local === "graphicFrame") {
      const el2 = parseGraphicFrame(el, sc, o, counter);
      if (el2) out.push(el2);
    } else if (el.local === "grpSp") {
      out.push(...parseGroup(el, sc, o, counter));
    } else if (el.local === "contentPart") {
      warnOnce(sc, "slide.unsupported", "存在暂不支持的图形框对象，已按占位框展示");
    }
  }
  return out;
}

function parseGroup(grpEl: XmlElement, sc: SlideCtx, o: ElementParseOpts, counter: { n: number }): SlideElement[] {
  const xfrm = grpEl.find("grpSpPr")?.find("xfrm");
  if (!xfrm) return parseNodeList(grpEl, sc, o, counter);
  const off = xfrm.find("off");
  const ext = xfrm.find("ext");
  const chOff = xfrm.find("chOff");
  const chExt = xfrm.find("chExt");
  const offX = emuToPx(parseNum(off?.attr("x"), 0));
  const offY = emuToPx(parseNum(off?.attr("y"), 0));
  const extCx = emuToPx(parseNum(ext?.attr("cx"), 0));
  const extCy = emuToPx(parseNum(ext?.attr("cy"), 0));
  const chOffX = emuToPx(parseNum(chOff?.attr("x"), 0));
  const chOffY = emuToPx(parseNum(chOff?.attr("y"), 0));
  const chExtCx = emuToPx(parseNum(chExt?.attr("cx"), 0));
  const chExtCy = emuToPx(parseNum(chExt?.attr("cy"), 0));
  const sx = chExtCx > 0 && extCx > 0 ? extCx / chExtCx : 1;
  const sy = chExtCy > 0 && extCy > 0 ? extCy / chExtCy : 1;
  // 子空间 → 组框：按 chOff/chExt 缩放并平移至 off
  let m: Matrix = multiplyMatrix(
    translateMatrix(offX, offY),
    multiplyMatrix(scaleMatrix(sx, sy), translateMatrix(-chOffX, -chOffY))
  );
  const rot = parseNum(xfrm.attr("rot"), 0) / 60000;
  const fh = attrBool(xfrm, "flipH") === true;
  const fv = attrBool(xfrm, "flipV") === true;
  if (rot !== 0 || fh || fv) {
    // 围绕组框中心 (off + ext/2) 旋转并翻转
    const cx = offX + extCx / 2;
    const cy = offY + extCy / 2;
    const local = multiplyMatrix(
      translateMatrix(cx, cy),
      multiplyMatrix(rotateMatrix(rot), multiplyMatrix(flipMatrix(fh, fv), translateMatrix(-cx, -cy)))
    );
    m = multiplyMatrix(local, m);
  }
  const total = o.matrix ? multiplyMatrix(o.matrix, m) : m;
  const grpSpPr = grpEl.find("grpSpPr");
  const grpFillEl = findFillChild(grpSpPr);
  let groupFill = o.groupFill;
  if (grpFillEl && grpFillEl.local !== "grpFill") {
    const parsed = parseFillEl(grpFillEl, colorCtxOf(sc), { sc, rels: o.rels });
    if (parsed) groupFill = parsed;
  }
  return parseNodeList(grpEl, sc, { ...o, matrix: total, groupFill }, counter);
}

/* ───────────────────────── 背景 / 母版 / 版式 ───────────────────────── */

interface BackgroundSpec {
  background?: string;
  backgroundGradient?: SlideGradient;
  backgroundImage?: SlideBlipFill;
}

function parseBg(cSld: XmlElement | undefined, theme: ThemeData, clrMap: Record<string, string>, imageCtx?: ImageCtx): BackgroundSpec | undefined {
  const bg = cSld?.find("bg");
  if (!bg) return undefined;
  const c: ColorCtx = { theme, clrMap };
  const bgPr = bg.find("bgPr");
  if (bgPr) {
    const fillEl = findFillChild(bgPr);
    const f = parseFillEl(fillEl, c, imageCtx);
    if (f?.fill) return { background: f.fill };
    if (f?.gradient) return { backgroundGradient: f.gradient };
    if (f?.fillImage) return { backgroundImage: f.fillImage };
    return {};
  }
  const bgRef = bg.find("bgRef");
  if (bgRef) {
    const idx = parseNum(bgRef.attr("idx"), 0);
    const phClr = resolveColorNode(bgRef, c);
    const list = idx >= 1001 ? theme.bgFillStyles : theme.fillStyles;
    const at = idx >= 1001 ? idx - 1001 : idx - 1;
    const def = list.length > 0 ? list[Math.max(0, at) % list.length] : undefined;
    if (def) {
      const f = parseFillEl(def, { ...c, phClr }, imageCtx);
      if (f?.fill) return { background: f.fill };
      if (f?.gradient) return { backgroundGradient: f.gradient };
      if (f?.fillImage) return { backgroundImage: f.fillImage };
    }
    if (phClr) return { background: phClr };
  }
  return {};
}

interface MasterInfo {
  root: XmlElement;
  rels: Map<string, Rel>;
  theme: ThemeData;
  clrMap: Record<string, string>;
  phRecords: PhRecord[];
  txStyles: { title?: XmlElement; body?: XmlElement; other?: XmlElement };
  /** 非占位符形状（已解析，随每页渲染） */
  elements: SlideElement[];
  bg?: BackgroundSpec;
  partPath: string;
}

interface LayoutInfo {
  root: XmlElement;
  rels: Map<string, Rel>;
  clrMapOverride?: Record<string, string>;
  phRecords: PhRecord[];
  elements: SlideElement[];
  bg?: BackgroundSpec;
  masterPath?: string;
  parsed?: boolean;
}

function layoutTxStyles(root: XmlElement | undefined): { title?: XmlElement; body?: XmlElement; other?: XmlElement } {
  const ts = root?.find("txStyles");
  return {
    title: ts?.find("titleStyle"),
    body: ts?.find("bodyStyle"),
    other: ts?.find("otherStyle")
  };
}

function loadMaster(zip: ZipArchive, sc: SlideCtx, partPath: string, cache: Map<string, MasterInfo>): MasterInfo {
  const cached = cache.get(partPath);
  if (cached) return cached;
  const root = readXml(zip, partPath);
  if (!root) throw new OpenLoomFileViewerError("CORRUPT", "幻灯片母版缺失：" + partPath);
  const rels = parseRels(zip, relsPathFor(partPath), dirOf(partPath));
  let theme = EMPTY_THEME;
  for (const rel of rels.values()) {
    if (/\/theme$/i.test(rel.type)) {
      theme = parseTheme(readXml(zip, rel.target));
      break;
    }
  }
  const clrMapEl = root.find("clrMap");
  const clrMap = parseClrMap(clrMapEl, DEFAULT_CLRMAP);
  const cSld = root.find("cSld");
  const spTree = cSld?.find("spTree");
  if (!spTree) throw new OpenLoomFileViewerError("CORRUPT", "幻灯片母版缺少 spTree");
  const phRecords = collectPhRecords(spTree);
  const bg = parseBg(cSld, theme, clrMap, { sc, rels });
  const txStyles = layoutTxStyles(root);
  // 解析母版非占位形状：使用母版主题与颜色映射
  const scOuter = sc;
  const saved = { theme: sc.theme, clrMap: sc.clrMap };
  sc.theme = theme;
  sc.clrMap = clrMap;
  const counter = { n: 0 };
  const elements = parseNodeList(spTree, sc, { rels, isSlide: false }, counter);
  sc.theme = saved.theme;
  sc.clrMap = saved.clrMap;
  void scOuter;
  const info: MasterInfo = { root, rels, theme, clrMap, phRecords, txStyles, elements, bg, partPath };
  cache.set(partPath, info);
  return info;
}

function loadLayout(zip: ZipArchive, sc: SlideCtx, partPath: string, cache: Map<string, LayoutInfo>): LayoutInfo {
  const cached = cache.get(partPath);
  if (cached) return cached;
  const root = readXml(zip, partPath);
  if (!root) throw new OpenLoomFileViewerError("CORRUPT", "幻灯片版式缺失：" + partPath);
  const rels = parseRels(zip, relsPathFor(partPath), dirOf(partPath));
  let masterPath: string | undefined;
  for (const rel of rels.values()) {
    if (/\/slideMaster$/i.test(rel.type)) {
      masterPath = rel.target;
      break;
    }
  }
  const cSld = root.find("cSld");
  const spTree = cSld?.find("spTree");
  if (!spTree) throw new OpenLoomFileViewerError("CORRUPT", "幻灯片版式缺少 spTree");
  const phRecords = collectPhRecords(spTree);
  const clrMapOverride = root.find("clrMapOvr")?.find("overrideClrMapping");
  const info: LayoutInfo = { root, rels, phRecords, elements: [], masterPath };
  // 解析版式非占位形状：颜色映射用母版 clrMap（或覆盖），主题在解析 slide 时确定；这里暂延迟到 slide 上下文可用时再解析
  if (clrMapOverride) info.clrMapOverride = parseClrMap(clrMapOverride, DEFAULT_CLRMAP);
  cache.set(partPath, info);
  return info;
}

/* ───────────────────────── 单页解析 ───────────────────────── */

interface SlideParseEnv {
  zip: ZipArchive;
  ctx: ParseContext;
  sc: SlideCtx;
  masterCache: Map<string, MasterInfo>;
  layoutCache: Map<string, LayoutInfo>;
  slideCounter: { n: number };
}

function parseSlidePage(env: SlideParseEnv, slidePart: string, slideSize: { w: number; h: number }, defaultTextStyleEl: XmlElement | undefined): SlidePage {
  const { zip, sc, masterCache, layoutCache } = env;
  const slideRoot = readXml(zip, slidePart);
  if (!slideRoot) throw new OpenLoomFileViewerError("CORRUPT", "幻灯片文件缺失：" + slidePart);
  const slideRels = parseRels(zip, relsPathFor(slidePart), dirOf(slidePart));
  let layoutPath: string | undefined;
  for (const rel of slideRels.values()) {
    if (/\/slideLayout$/i.test(rel.type)) {
      layoutPath = rel.target;
      break;
    }
  }
  if (!layoutPath) throw new OpenLoomFileViewerError("CORRUPT", "幻灯片缺少版式引用：" + slidePart);
  const layout = loadLayout(zip, sc, layoutPath, layoutCache);
  if (!layout.masterPath) throw new OpenLoomFileViewerError("CORRUPT", "幻灯片版式缺少母版引用：" + layoutPath);
  const master = loadMaster(zip, sc, layout.masterPath, masterCache);

  sc.theme = master.theme;
  sc.clrMap = layout.clrMapOverride ? { ...master.clrMap, ...layout.clrMapOverride } : master.clrMap;
  const slideClrOverride = slideRoot.find("clrMapOvr")?.find("overrideClrMapping");
  if (slideClrOverride) sc.clrMap = { ...sc.clrMap, ...parseClrMap(slideClrOverride, sc.clrMap) };
  // 表格样式颜色依赖当前主题，按页重建缓存
  sc.tableStyleCache = new Map();

  const c = colorCtxOf(sc);
  const defaultTextStyle = parseTextStyle(defaultTextStyleEl, c);
  const groupStyleCache: Record<string, TextStyle> = {};
  const groupStyleOf = (group: "title" | "body" | "other"): TextStyle => {
    if (!groupStyleCache[group]) {
      const el = master.txStyles[group];
      groupStyleCache[group] = parseTextStyle(el, c);
    }
    return groupStyleCache[group];
  };

  // 版式的非占位形状（依赖母版主题，首次解析后缓存）
  const layoutClrMap = layout.clrMapOverride ? { ...master.clrMap, ...layout.clrMapOverride } : master.clrMap;
  if (!layout.parsed) {
    layout.parsed = true;
    const layoutTree = layout.root.find("cSld")?.find("spTree");
    const savedLayoutClr = sc.clrMap;
    sc.clrMap = layoutClrMap;
    try {
      if (layoutTree) {
        layout.elements = parseNodeList(layoutTree, sc, { rels: layout.rels, isSlide: false }, env.slideCounter);
      }
      layout.bg = parseBg(layout.root.find("cSld"), master.theme, layoutClrMap, { sc, rels: layout.rels });
    } finally {
      sc.clrMap = savedLayoutClr;
    }
  }

  const cSld = slideRoot.find("cSld");
  const spTree = cSld?.find("spTree");
  if (!spTree) throw new OpenLoomFileViewerError("CORRUPT", "幻灯片缺少 spTree");

  const elements: SlideElement[] = [];
  // sld@showMasterSp="0" 时不显示版式与母版图形；sldLayout@showMasterSp="0" 时不显示母版图形
  const slideShowMasterSp = attrBool(slideRoot, "showMasterSp") !== false;
  const layoutShowMasterSp = attrBool(layout.root, "showMasterSp") !== false;
  if (slideShowMasterSp) {
    if (layoutShowMasterSp) elements.push(...master.elements);
    elements.push(...layout.elements);
  }

  // 幻灯片自身形状
  const childCounter = { n: 0 };
  for (const el of spTree.children) {
    const handle = (node: XmlElement) => {
      const phEl = (node.find("nvSpPr") ?? node.find("nvCxnSpPr"))?.find("nvPr")?.find("ph");
      let inh: TextInherit | undefined;
      if (phEl) {
        const rawType = phEl.attr("type");
        const rawIdx = phEl.attr("idx");
        const type = rawType ?? "obj";
        const layoutRec = findPh(layout.phRecords, rawType, rawIdx) ?? findPh(layout.phRecords, type, rawIdx);
        const masterRec = findPh(master.phRecords, rawType, rawIdx) ?? findPh(master.phRecords, type, rawIdx);
        let group: "title" | "body" | "other" = "other";
        if (type === "title" || type === "ctrTitle") group = "title";
        // subTitle 跟随 bodyStyle（PowerPoint 实测副标题默认继承其 lnSpc 90% / spcBef 10pt）；
        // 副标题无项目符号由各版式 subTitle 占位符 lstStyle 的 buNone 覆盖
        else if (["body", "obj", "tbl", "chart", "dgm", "media", "pic", "clipArt", "subTitle"].includes(type)) group = "body";
        inh = { layoutRec, masterRec, groupStyle: groupStyleOf(group), defaultTextStyle };
      }
      const opts: ElementParseOpts = { rels: slideRels, isSlide: true, inh };
      if (node.local === "sp" || node.local === "cxnSp") {
        const r = parseShapeElement(node, sc, opts, childCounter);
        if (r.element) elements.push(r.element);
      } else if (node.local === "pic") {
        const img = parsePicture(node, sc, opts, childCounter);
        if (img) elements.push(img);
      } else if (node.local === "graphicFrame") {
        const gf = parseGraphicFrame(node, sc, opts, childCounter);
        if (gf) elements.push(gf);
      } else if (node.local === "grpSp") {
        elements.push(...parseGroup(node, sc, opts, childCounter));
      }
    };
    if (el.local === "AlternateContent") {
      const branch = el.find("Fallback") ?? el.find("Choice");
      if (branch) for (const b of branch.children) handle(b);
    } else {
      handle(el);
    }
  }

  // 背景：幻灯片 → 版式 → 母版
  const ownBg = parseBg(cSld, master.theme, sc.clrMap, { sc, rels: slideRels });
  const hasBg = (spec: BackgroundSpec | undefined): spec is BackgroundSpec =>
    !!spec && !!(spec.background || spec.backgroundGradient || spec.backgroundImage);
  const bg: BackgroundSpec | undefined = hasBg(ownBg) ? ownBg : hasBg(layout.bg) ? layout.bg : master.bg;

  const page: SlidePage = {
    width: slideSize.w,
    height: slideSize.h,
    elements
  };
  if (bg?.background) page.background = bg.background;
  if (bg?.backgroundGradient) page.backgroundGradient = bg.backgroundGradient;
  if (bg?.backgroundImage) page.backgroundImage = bg.backgroundImage;
  if (attrBool(slideRoot, "show") === false) page.hidden = true;
  return page;
}

/* ───────────────────────── 入口 ───────────────────────── */

export function parsePptx(zip: ZipArchive, ctx: ParseContext): SlideDeckDoc {
  ctx.throwIfAborted();
  ctx.progress(0, "读取演示文稿");
  const presPath = findEntry(zip, "ppt/presentation.xml");
  if (!presPath) throw new OpenLoomFileViewerError("CORRUPT", "缺少 ppt/presentation.xml");
  const presRoot = parseXml(zip.read(presPath));
  const presRels = parseRels(zip, relsPathFor(presPath), dirOf(presPath));

  const sldSz = presRoot.find("sldSz");
  const slideW = Math.max(100, emuToPx(parseNum(sldSz?.attr("cx"), 12192000)));
  const slideH = Math.max(100, emuToPx(parseNum(sldSz?.attr("cy"), 6858000)));

  const sldIds = presRoot.find("sldIdLst")?.findAll("sldId") ?? [];
  const sc: SlideCtx = {
    zip,
    ctx,
    theme: EMPTY_THEME,
    clrMap: DEFAULT_CLRMAP,
    assets: {},
    assetByPath: new Map(),
    warned: new Set(),
    slideW,
    slideH,
    tableStyles: loadTableStyles(zip),
    tableStyleCache: new Map()
  };
  const env: SlideParseEnv = {
    zip,
    ctx,
    sc,
    masterCache: new Map(),
    layoutCache: new Map(),
    slideCounter: { n: 0 }
  };

  const pages: SlidePage[] = [];
  const defaultTextStyleEl = presRoot.find("defaultTextStyle");
  const maxSlides = 2000;
  const total = sldIds.length;
  for (let i = 0; i < total; i++) {
    ctx.throwIfAborted();
    if (i >= maxSlides) {
      ctx.warn("slide.truncated", `幻灯片数量超过 ${maxSlides}，其余页面未解析`);
      break;
    }
    const rid = sldIds[i].attr("r:id") ?? sldIds[i].attrLocal("id");
    const rel = rid ? presRels.get(rid) : undefined;
    if (!rel) continue;
    ctx.progress(total > 0 ? i / total : undefined, `解析幻灯片 ${i + 1}/${total}`);
    try {
      pages.push(parseSlidePage(env, rel.target, { w: slideW, h: slideH }, defaultTextStyleEl));
    } catch (err) {
      if (err instanceof OpenLoomFileViewerError) throw err;
      ctx.warn("slide.page_failed", `第 ${i + 1} 页解析失败：${String((err as Error)?.message ?? err)}`);
      pages.push({ width: slideW, height: slideH, elements: [] });
    }
  }
  ctx.throwIfAborted();
  ctx.progress(1, "幻灯片解析完成");

  return {
    format: "pptx",
    width: slideW,
    height: slideH,
    pages,
    assets: sc.assets
  };
}
