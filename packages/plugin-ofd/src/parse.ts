/**
 * OFD 插件：格式嗅探与文档解析。
 * parseOfd 在 Worker 内运行，只使用纯 JS 与 core 的 ZIP/XML 工具，绝不触碰 DOM。
 * OFD 规范中页面尺寸、对象坐标、线宽、字号均以毫米（mm）为单位，
 * 这里统一按 96dpi 换算为 CSS px：1mm = 96 / 25.4 px（≈ 3.7795px）。
 */
import {
  OpenLoomFileViewerError,
  ZipArchive,
  isZipMagic,
  mmToPx,
  parseNum,
  parseXml,
  ptToPx,
  sniffImageMime,
  type DetectHint,
  type LazyAssetRef,
  type ParseContext,
  type PathCmd,
  type XmlElement
} from "@open-loom.com/fileviewer-core";
import type {
  OfdDoc,
  OfdImageItem,
  OfdItem,
  OfdPage,
  OfdPathItem,
  OfdResource,
  OfdTextItem
} from "./model";

/** 支持的 OFD 扩展名 */
export const PLUGIN_FORMATS = ["ofd"];

/** 页数上限 */
const MAX_PAGES = 500;
/** 单页对象数上限 */
const MAX_ITEMS_PER_PAGE = 5000;
/** 单张图片资源大小上限（20MB） */
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
/** 物理尺寸缺省值：A4（mm） */
const DEFAULT_PAGE_W_MM = 210;
const DEFAULT_PAGE_H_MM = 297;
/** 默认线宽（mm，约 1pt） */
const DEFAULT_LINE_WIDTH_MM = 0.353;
/** 默认字号（mm，约 10pt） */
const DEFAULT_FONT_SIZE_MM = 3.5;

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  jpe: "image/jpeg",
  gif: "image/gif",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  webp: "image/webp",
  tif: "image/tiff",
  tiff: "image/tiff",
  ico: "image/x-icon"
};

/* ------------------------------------------------------------------ */
/* 格式嗅探                                                            */
/* ------------------------------------------------------------------ */

/** 在条目名中查找 OFD.xml（大小写不敏感，优先容器根） */
function findOfdEntryName(names: readonly string[]): string | null {
  let fallback: string | null = null;
  for (const n of names) {
    const lower = n.replace(/\\/g, "/").toLowerCase();
    if (lower === "ofd.xml") return n;
    if (!fallback && lower.length > 8 && lower.slice(-8) === "/ofd.xml") fallback = n;
  }
  return fallback;
}

/** 在 ZIP 条目名中查找 OFD.xml（大小写不敏感，优先容器根） */
function findOfdEntry(zip: ZipArchive): string | null {
  let names: string[] = [];
  try {
    names = zip.names();
  } catch {
    return null;
  }
  return findOfdEntryName(names);
}

/**
 * OFD 嗅探：ZIP 魔数且内含 OFD.xml 返回 100；扩展名为 ofd 返回 1；否则 0。
 * 容错处理，任何异常一律视为不匹配。
 */
export function detectOfd(buf: ArrayBuffer, hint?: DetectHint): number {
  try {
    if (hint?.entries) {
      if (hint.container === "zip" && findOfdEntryName(hint.entries)) return 100;
    } else {
      const data = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
      if (isZipMagic(data)) {
        try {
          const zip = new ZipArchive(data);
          if (findOfdEntry(zip)) return 100;
        } catch {
          /* 不是有效 ZIP，按扩展名兜底 */
        }
      }
    }
  } catch {
    /* 忽略嗅探异常 */
  }
  const ext = hint && hint.ext ? String(hint.ext).toLowerCase() : "";
  if (ext && PLUGIN_FORMATS.indexOf(ext) >= 0) return 1;
  return 0;
}

/* ------------------------------------------------------------------ */
/* ZIP 路径查找（大小写不敏感 + 路径规范化）                            */
/* ------------------------------------------------------------------ */

interface ZipEntryLike {
  name: string;
  size: number;
}

class ZipFiles {
  readonly names: string[];
  private readonly lower = new Map<string, string>();

  constructor(private readonly zip: ZipArchive) {
    let names: string[] = [];
    try {
      names = zip.names();
    } catch {
      names = zip.entries.map(e => e.name);
    }
    this.names = names;
    for (const n of names) {
      const key = n.replace(/\\/g, "/").toLowerCase();
      if (!this.lower.has(key)) this.lower.set(key, n);
    }
  }

  /** 按规范化路径查找实际条目名（大小写不敏感） */
  find(path: string): string | null {
    const key = path.replace(/\\/g, "/").toLowerCase();
    if (!key) return null;
    if (this.zip.has(path)) return path;
    return this.lower.get(key) ?? null;
  }

  entry(path: string): ZipEntryLike | undefined {
    const real = this.find(path);
    return real ? this.zip.entry(real) : undefined;
  }

  read(path: string): Uint8Array | null {
    const real = this.find(path);
    if (!real) return null;
    try {
      return this.zip.read(real);
    } catch (err) {
      if (err instanceof OpenLoomFileViewerError && err.code !== "CORRUPT") throw err;
      return null;
    }
  }

  /** 读取条目字节或稀疏模式下的延迟资产引用 */
  readAsset(path: string): Uint8Array | LazyAssetRef | null {
    const real = this.find(path);
    if (!real) return null;
    try {
      const asset = this.zip.readAsset(real);
      return "lazy" in asset ? asset.lazy : asset.data;
    } catch (err) {
      if (err instanceof OpenLoomFileViewerError && err.code !== "CORRUPT") throw err;
      return null;
    }
  }

  readXml(path: string, limits: ParseContext["limits"]): XmlElement | null {
    const real = this.find(path);
    if (!real) return null;
    const bytes = this.zip.read(real);
    return parseXml(bytes, { maxDepth: limits.maxXmlDepth, maxBytes: limits.maxXmlBytes });
  }
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** 规范化 ZIP 内相对路径：解析 `.` / `..` / 反斜杠 / 前导斜杠（前导斜杠表示容器根） */
function normalizePath(baseDir: string, loc: string): string {
  const raw = safeDecode((loc || "").trim()).replace(/\\/g, "/");
  if (!raw) return "";
  const segs: string[] = [];
  if (raw.charAt(0) !== "/" && baseDir) {
    for (const p of baseDir.split("/")) if (p) segs.push(p);
  }
  for (const part of raw.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (segs.length > 0) segs.pop();
      continue;
    }
    segs.push(part);
  }
  return segs.join("/");
}

function dirOf(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx > 0 ? path.slice(0, idx) : "";
}

/**
 * 解析 OFD 的 ST_Loc 引用：preferRoot 为 true 时先按容器根解析（PublicRes / DocumentRes 常见写法），
 * 否则先按 baseDir（引用文件所在目录）解析（Page 的 BaseLoc 常见写法）；两种都失败返回 null。
 */
function resolvePath(files: ZipFiles, loc: string, baseDir: string, preferRoot: boolean): string | null {
  if (!loc) return null;
  const rel = normalizePath(baseDir, loc);
  const abs = normalizePath("", loc);
  const order = preferRoot ? [abs, rel] : [rel, abs];
  for (const p of order) {
    if (!p) continue;
    const hit = files.find(p);
    if (hit) return hit;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* 资源 XML 解析（字体 / 多媒体映射）                                  */
/* ------------------------------------------------------------------ */

/** 绘制参数（DocumentRes / PublicRes 中的 DrawParam，被对象以 DrawParam="ID" 引用） */
interface DrawParamDef {
  /** 线宽（mm） */
  lineWidth?: number;
  /** 填充色（CSS 颜色） */
  fillColor?: string;
  /** 描边色（CSS 颜色） */
  strokeColor?: string;
}

interface ResMaps {
  /** 字体 ID → 字体名 */
  fonts: Record<string, string>;
  /** 多媒体 ID → 已解析的 ZIP 实际路径 */
  media: Record<string, string>;
  /** 绘制参数 ID → 默认绘制属性 */
  drawParams: Record<string, DrawParamDef>;
}

function walkXml(el: XmlElement, depth: number, visit: (e: XmlElement) => void): void {
  if (depth > 48) return;
  visit(el);
  for (const c of el.children) walkXml(c, depth + 1, visit);
}

function parseResourceXml(files: ZipFiles, resPath: string, ctx: ParseContext, maps: ResMaps): void {
  let root: XmlElement | null;
  try {
    root = files.readXml(resPath, ctx.limits);
  } catch (err) {
    if (err instanceof OpenLoomFileViewerError && err.code === "CORRUPT") {
      ctx.warn("ofd.structure", `资源文件已损坏，已跳过：${resPath}`);
      return;
    }
    throw err;
  }
  if (!root) return;
  const resBaseAttr = (root.attrLocal("BaseLoc") || "").trim();
  const resBaseEl = root.find("BaseLoc");
  const resBase = resBaseAttr || (resBaseEl ? (resBaseEl.text || "").trim() : "");
  const baseDir = resBase ? normalizePath(dirOf(resPath), resBase) : dirOf(resPath);
  walkXml(root, 0, el => {
    if (el.local === "Font") {
      const id = el.attrLocal("ID");
      if (!id || maps.fonts[id]) return;
      const name = el.attrLocal("FontName") || el.attrLocal("FamilyName") || "";
      if (name) maps.fonts[id] = name;
    } else if (el.local === "MultiMedia") {
      const id = el.attrLocal("ID");
      if (!id || maps.media[id]) return;
      let loc = "";
      for (const child of el.children) {
        if (child.local === "MediaFile") {
          loc = (child.text || "").trim();
          if (loc) break;
        }
      }
      if (!loc) return;
      const resolved = resolvePath(files, loc, baseDir, false);
      maps.media[id] = resolved ?? normalizePath(baseDir, loc);
    } else if (el.local === "DrawParam") {
      const id = el.attrLocal("ID");
      if (!id || maps.drawParams[id]) return;
      const def: DrawParamDef = {};
      const lwAttr = el.attrLocal("LineWidth");
      if (lwAttr !== undefined && lwAttr !== "") {
        const lw = Number(lwAttr);
        if (isFinite(lw) && lw >= 0) def.lineWidth = lw;
      }
      const fillColor = parseObjectColor(el, "FillColor");
      if (fillColor) def.fillColor = fillColor;
      const strokeColor = parseObjectColor(el, "StrokeColor");
      if (strokeColor) def.strokeColor = strokeColor;
      maps.drawParams[id] = def;
    }
  });
}

/* ------------------------------------------------------------------ */
/* 解析工具：数值、颜色、文本、CTM、路径                                */
/* ------------------------------------------------------------------ */

function parseNumList(raw: string | undefined | null): number[] {
  if (!raw) return [];
  const out: number[] = [];
  for (const part of String(raw).split(/[\s,]+/)) {
    if (!part) continue;
    const n = Number(part);
    if (!isFinite(n)) return [];
    out.push(n);
  }
  return out;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 解析 ST_Box 属性：x y w h（mm） */
function parseBox(raw: string | undefined): Box | null {
  const nums = parseNumList(raw);
  if (nums.length < 4) return null;
  return { x: nums[0], y: nums[1], w: Math.abs(nums[2]), h: Math.abs(nums[3]) };
}

function clampByte(n: number): number {
  if (!isFinite(n)) return 0;
  return Math.max(0, Math.min(255, Math.round(n)));
}

function clamp01(n: number): number {
  if (!isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function toHex2(n: number): string {
  const h = clampByte(n).toString(16);
  return h.length < 2 ? "0" + h : h;
}

function rgbHex(r: number, g: number, b: number): string {
  return "#" + toHex2(r) + toHex2(g) + toHex2(b);
}

/**
 * 解析颜色值：支持 "#RGB" / "#RRGGBB" 与空格分隔数字（OFD 规范为 0~255 浮点）。
 * 1 个分量为灰度，3 个为 RGB，4 个及以上按 DeviceCMYK 简化换算（K 取第 5 个或 0）。
 */
function parseColorValue(value: string, colorSpace: string): string | null {
  const s = (value || "").trim();
  if (!s) return null;
  if (s.charAt(0) === "#") {
    let hex = s.slice(1);
    if (/^[0-9a-fA-F]{6}$/.test(hex)) return "#" + hex.toLowerCase();
    if (/^[0-9a-fA-F]{3}$/.test(hex)) {
      hex = hex.toLowerCase();
      return "#" + hex.charAt(0) + hex.charAt(0) + hex.charAt(1) + hex.charAt(1) + hex.charAt(2) + hex.charAt(2);
    }
    return null;
  }
  const parts = s.split(/[\s,]+/);
  const nums: number[] = [];
  for (const p of parts) {
    if (!p) continue;
    const n = Number(p);
    if (!isFinite(n)) return null;
    nums.push(n);
  }
  if (nums.length === 0) return null;
  const cs = (colorSpace || "").toLowerCase();
  if (cs.indexOf("cmyk") >= 0 || nums.length >= 4) {
    const c = clamp01(nums[0] / 255);
    const m = clamp01(nums[1] / 255);
    const y = clamp01(nums[2] / 255);
    const k = nums.length >= 5 ? clamp01(nums[4] / 255) : 0;
    return rgbHex(255 * (1 - c) * (1 - k), 255 * (1 - m) * (1 - k), 255 * (1 - y) * (1 - k));
  }
  if (nums.length === 1) {
    const g = clampByte(nums[0]);
    return rgbHex(g, g, g);
  }
  return rgbHex(clampByte(nums[0]), clampByte(nums[1]), clampByte(nums[2]));
}

/** 读取对象子元素颜色（FillColor / StrokeColor） */
function parseObjectColor(el: XmlElement, name: string): string | null {
  const colorEl = el.find(name);
  if (!colorEl) return null;
  const value = colorEl.attrLocal("Value") || (colorEl.text || "").trim();
  const cs = colorEl.attrLocal("ColorSpace") || "";
  return parseColorValue(value, cs);
}

/** 读取对象引用的 DrawParam 定义（缺省或不存在时返回 undefined） */
function resolveDrawParam(el: XmlElement, st: PageState): DrawParamDef | undefined {
  const id = (el.attrLocal("DrawParam") || "").trim();
  if (!id) return undefined;
  return st.resMaps.drawParams[id];
}

/**
 * 根据对象的 Fill / Stroke 属性、内联颜色子元素与 DrawParam 引用推断填充与描边颜色。
 * 优先级：对象内联颜色 > DrawParam 颜色；Fill/Stroke="false" 显式关闭对应绘制。
 */
function resolveStrokeFill(
  el: XmlElement,
  dp?: DrawParamDef
): { fill: string | null; stroke: string | null } {
  const fillAttr = el.attrLocal("Fill");
  const strokeAttr = el.attrLocal("Stroke");
  const fillColor = parseObjectColor(el, "FillColor") ?? dp?.fillColor ?? null;
  const strokeColor = parseObjectColor(el, "StrokeColor") ?? dp?.strokeColor ?? null;
  let fill: string | null = null;
  let stroke: string | null = null;
  if (fillAttr !== "false") {
    if (fillColor) fill = fillColor;
    else if (fillAttr === "true") fill = "#000000";
  }
  if (strokeAttr !== "false") {
    if (strokeColor) stroke = strokeColor;
    else if (strokeAttr === "true") stroke = "#000000";
  }
  if (!fill && !stroke && fillAttr === undefined && strokeAttr === undefined) {
    // 属性缺省：有颜色元素或 DrawParam 颜色则按颜色绘制，都没有则默认黑色描边
    if (fillColor || strokeColor) {
      fill = fillColor;
      stroke = strokeColor;
    } else {
      stroke = "#000000";
    }
  }
  return { fill, stroke };
}

/** 判断解码结果是否为可读文本（拒绝控制字符、孤立代理项与替换符） */
function isReadableText(s: string): boolean {
  if (!s) return false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x09 || c === 0x0a || c === 0x0d) continue;
    if (c < 0x20 || c === 0x7f) return false;
    if (c >= 0x80 && c <= 0x9f) return false;
    if (c === 0xfffd || c === 0xfffe || c === 0xffff) return false;
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function decodeBytes(bytes: Uint8Array, encoding: string): string | null {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** TextCode 文本编码风格：规范直接写文本；部分生成器写成 UTF-16BE 十六进制串 */
type TextCodeMode = "hex" | "text";

/** 扫描页面内全部 TextCode，任一条不是纯十六进制串即按规范的直接文本解析 */
function detectTextCodeMode(root: XmlElement): TextCodeMode {
  let any = false;
  let allHex = true;
  walkXml(root, 0, el => {
    if (el.local !== "TextCode" || !allHex) return;
    const raw = (el.text || "").replace(/\s+/g, "");
    if (!raw) return;
    any = true;
    if (!/^[0-9a-fA-F]+$/.test(raw)) allHex = false;
  });
  return any && allHex ? "hex" : "text";
}

/**
 * 解码 TextCode：text 模式直接使用原文；hex 模式内容为十六进制串，
 * 优先按 UTF-16BE 解码，不可读时依次尝试 UTF-8 与 GBK；全部失败返回 null。
 */
function decodeTextCode(raw: string, mode: TextCodeMode): string | null {
  if (mode === "text") {
    if (!raw || !raw.trim()) return null;
    return isReadableText(raw) ? raw : null;
  }
  const hex = (raw || "").replace(/\s+/g, "");
  if (!hex || hex.length < 2 || hex.length % 2 !== 0 || /[^0-9a-fA-F]/.test(hex)) {
    // 奇数长度：尝试忽略末尾半字节
    if (/^[0-9a-fA-F]+$/.test(hex) && hex.length > 2) {
      const even = hex.slice(0, hex.length - 1);
      return decodeHexBytes(even);
    }
    return null;
  }
  return decodeHexBytes(hex);
}

function decodeHexBytes(hex: string): string | null {
  const count = hex.length >> 1;
  const bytes = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
  }
  if (count >= 2 && count % 2 === 0) {
    let s = "";
    for (let i = 0; i < count; i += 2) {
      s += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    if (isReadableText(s)) return s;
  }
  const utf8 = decodeBytes(bytes, "utf-8");
  if (utf8 !== null && isReadableText(utf8)) return utf8;
  const gbk = decodeBytes(bytes, "gbk");
  if (gbk !== null && isReadableText(gbk)) return gbk;
  return null;
}

/** 近似 CTM：仅保留缩放与平移分量（a、d、e、f），忽略旋转与斜切 */
interface CtmApprox {
  a: number;
  d: number;
  e: number;
  f: number;
}

const IDENTITY_CTM: CtmApprox = { a: 1, d: 1, e: 0, f: 0 };

/** 内容坐标单位候选 */
type UnitName = "mm" | "pt" | "px";

interface UnitCandidate {
  name: UnitName;
  /** 1 个内容单位对应的毫米数 */
  mmPerUnit: number;
  toPx: (v: number) => number;
}

const UNIT_CANDIDATES: readonly UnitCandidate[] = [
  { name: "mm", mmPerUnit: 1, toPx: mmToPx },
  { name: "pt", mmPerUnit: 25.4 / 72, toPx: ptToPx },
  { name: "px", mmPerUnit: 25.4 / 96, toPx: (v: number) => v }
];

/** 单页内容坐标系换算信息 */
interface PageGeom {
  unit: UnitName;
  toPx: (v: number) => number;
  /** 内容坐标系下的页面宽高 */
  widthUnits: number;
  heightUnits: number;
  /** 换算后的页面宽高（CSS px） */
  widthPx: number;
  heightPx: number;
}

function axisMatches(actualMm: number, expectedMm: number): boolean {
  if (!(actualMm > 0) || !(expectedMm > 0)) return false;
  return Math.abs(actualMm - expectedMm) <= Math.max(1, expectedMm * 0.02);
}

/**
 * 解析单页坐标系单位与页面尺寸。
 * 规范中坐标单位为 mm，但部分生成器把 Page/Area/PhysicalBox 与对象坐标写成 pt / px，
 * 而 Document.xml 仍保留默认 A4（210×297mm）。这里以 Document 物理尺寸为参照，
 * 选取换算后物理尺寸与 Document 至少一轴吻合的单位；全不吻合时按 mm 处理。
 */
function resolvePageGeom(pageBox: Box | null, docWMm: number, docHMm: number): PageGeom {
  if (!pageBox || !(pageBox.w > 0) || !(pageBox.h > 0)) {
    return {
      unit: "mm",
      toPx: mmToPx,
      widthUnits: docWMm,
      heightUnits: docHMm,
      widthPx: mmToPx(docWMm),
      heightPx: mmToPx(docHMm)
    };
  }
  let best: UnitCandidate | null = null;
  let bestScore = 0;
  for (const c of UNIT_CANDIDATES) {
    const physW = pageBox.w * c.mmPerUnit;
    const physH = pageBox.h * c.mmPerUnit;
    if (physW < 5 || physW > 5000 || physH < 5 || physH > 5000) continue;
    const score = (axisMatches(physW, docWMm) ? 1 : 0) + (axisMatches(physH, docHMm) ? 1 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  const chosen = best ?? UNIT_CANDIDATES[0];
  return {
    unit: chosen.name,
    toPx: chosen.toPx,
    widthUnits: pageBox.w,
    heightUnits: pageBox.h,
    widthPx: chosen.toPx(pageBox.w),
    heightPx: chosen.toPx(pageBox.h)
  };
}

function readCtmMatrix(el: XmlElement): number[] | null {
  let raw = el.attrLocal("CTM");
  if (!raw) {
    const child = el.find("CTM");
    if (child) raw = (child.text || "").trim();
  }
  if (!raw) return null;
  const nums = parseNumList(raw);
  return nums.length >= 6 ? nums.slice(0, 6) : null;
}

/** 应用 CTM 近似变换到 Boundary 框，并按页面单位换算为 px */
function mapBox(b: Box, ctm: CtmApprox, toPx: (v: number) => number): { x: number; y: number; w: number; h: number } {
  const sx = Math.abs(ctm.a);
  const sy = Math.abs(ctm.d);
  const x0 = ctm.a * b.x + ctm.e;
  const y0 = ctm.d * b.y + ctm.f;
  return {
    x: toPx(Math.min(x0, x0 + ctm.a * b.w)),
    y: toPx(Math.min(y0, y0 + ctm.d * b.h)),
    w: toPx(sx * b.w),
    h: toPx(sy * b.h)
  };
}

/* ------------------------------------------------------------------ */
/* SVG 弧（A 指令）转三次贝塞尔                                         */
/* ------------------------------------------------------------------ */

function arcToCubic(
  rxIn: number,
  ryIn: number,
  rotDeg: number,
  largeArc: boolean,
  sweep: boolean,
  x2: number,
  y2: number,
  x1: number,
  y1: number,
  mapX: (x: number) => number,
  mapY: (y: number) => number,
  cmds: PathCmd[]
): void {
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (!(rx > 0) || !(ry > 0)) {
    cmds.push({ c: "L", x: mapX(x2), y: mapY(y2) });
    return;
  }
  const phi = (rotDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const x1p = cosPhi * dx + sinPhi * dy;
  const y1p = -sinPhi * dx + cosPhi * dy;
  // 半径缩放修正（端点过远时放大半径）
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
  }
  const rx2 = rx * rx;
  const ry2 = ry * ry;
  const num = rx2 * ry2 - rx2 * y1p * y1p - ry2 * x1p * x1p;
  const den = rx2 * y1p * y1p + ry2 * x1p * x1p;
  let coef = den > 0 ? num / den : 0;
  if (coef < 0) coef = 0;
  const sign = largeArc === sweep ? -1 : 1;
  const root = Math.sqrt(coef);
  const cxp = (sign * root * rx * y1p) / ry;
  const cyp = (-sign * root * ry * x1p) / rx;
  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;
  const vecAngle = (ux: number, uy: number, vx: number, vy: number): number => {
    const dot = ux * vx + uy * vy;
    const len = Math.sqrt((ux * ux + uy * uy) * (vx * vx + vy * vy));
    if (!(len > 0)) return 0;
    let a = Math.acos(Math.max(-1, Math.min(1, dot / len)));
    if (ux * vy - uy * vx < 0) a = -a;
    return a;
  };
  const ux = (x1p - cxp) / rx;
  const uy = (y1p - cyp) / ry;
  const vx = (-x1p - cxp) / rx;
  const vy = (-y1p - cyp) / ry;
  const theta1 = vecAngle(1, 0, ux, uy);
  let dTheta = vecAngle(ux, uy, vx, vy);
  const PI = Math.PI;
  if (!sweep && dTheta > 0) dTheta -= 2 * PI;
  else if (sweep && dTheta < 0) dTheta += 2 * PI;
  const segs = Math.max(1, Math.ceil(Math.abs(dTheta) / (PI / 2)));
  const delta = dTheta / segs;
  const t = (4 / 3) * Math.tan(delta / 4);
  const tx = (ox: number, oy: number): [number, number] => [
    cosPhi * ox - sinPhi * oy + cx,
    sinPhi * ox + cosPhi * oy + cy
  ];
  for (let s = 0; s < segs; s++) {
    const a1 = theta1 + s * delta;
    const a2 = a1 + delta;
    const cos1 = Math.cos(a1);
    const sin1 = Math.sin(a1);
    const cos2 = Math.cos(a2);
    const sin2 = Math.sin(a2);
    const p1x = rx * cos1;
    const p1y = ry * sin1;
    const p2x = rx * cos2;
    const p2y = ry * sin2;
    // 单位圆上各段的两个控制点
    const c1 = tx(p1x - t * rx * sin1, p1y + t * ry * cos1);
    const c2 = tx(p2x + t * rx * sin2, p2y - t * ry * cos2);
    const end = tx(p2x, p2y);
    const last = s === segs - 1;
    const ex = last ? x2 : end[0];
    const ey = last ? y2 : end[1];
    cmds.push({
      c: "C",
      x1: mapX(c1[0]),
      y1: mapY(c1[1]),
      x2: mapX(c2[0]),
      y2: mapY(c2[1]),
      x: mapX(ex),
      y: mapY(ey)
    });
  }
}

/* ------------------------------------------------------------------ */
/* 页面对象解析                                                        */
/* ------------------------------------------------------------------ */

interface PageState {
  ctx: ParseContext;
  files: ZipFiles;
  resMaps: ResMaps;
  resources: Record<string, OfdResource>;
  /** 已加载的图片路径（小写）→ 资源编号 */
  mediaByPath: Map<string, string>;
  /** 当前页 TextCode 编码风格 */
  textMode: TextCodeMode;
  warnOnce(code: string, message: string): void;
}

function mimeForName(name: string): string | null {
  const idx = name.lastIndexOf(".");
  if (idx < 0) return null;
  const ext = name.slice(idx + 1).toLowerCase();
  return MIME_BY_EXT[ext] || null;
}

function ctmFromMatrix(m: number[] | null, st: PageState): CtmApprox {
  if (!m) return IDENTITY_CTM;
  // 旋转 / 斜切分量无法用轴对齐 Canvas 近似，忽略并告警
  if (Math.abs(m[1]) > 1e-6 || Math.abs(m[2]) > 1e-6) {
    st.warnOnce("ofd.transform", "对象变换包含旋转或斜切，已按近似平移缩放处理");
  }
  return { a: m[0], d: m[3], e: m[4], f: m[5] };
}

function findCtm(el: XmlElement, st: PageState): CtmApprox {
  return ctmFromMatrix(readCtmMatrix(el), st);
}

/** 解析 AbbreviatedData：M/S、L、Q、B、C、Z、A；坐标换算为页面 px */
function parseAbbreviatedData(
  raw: string,
  box: Box,
  ctm: CtmApprox,
  toPx: (v: number) => number,
  st: PageState
): PathCmd[] {
  const tokens = raw.replace(/,/g, " ").split(/\s+/).filter(t => t.length > 0);
  const cmds: PathCmd[] = [];
  const mapX = (x: number): number => toPx(ctm.a * (box.x + x) + ctm.e);
  const mapY = (y: number): number => toPx(ctm.d * (box.y + y) + ctm.f);
  let i = 0;
  const readNums = (n: number): number[] | null => {
    if (i + n > tokens.length) return null;
    const out: number[] = [];
    for (let k = 0; k < n; k++) {
      const tk = tokens[i + k];
      if (tk === "" || !isFinite(Number(tk))) return null;
      out.push(Number(tk));
    }
    i += n;
    return out;
  };
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let bad = false;

  while (i < tokens.length) {
    const cmd = tokens[i].toUpperCase();
    if (cmd === "M" || cmd === "S") {
      i++;
      let first = true;
      while (true) {
        const n = readNums(2);
        if (!n) {
          if (first) bad = true;
          break;
        }
        first = false;
        cx = n[0];
        cy = n[1];
        if (cmds.length === 0) {
          cmds.push({ c: "M", x: mapX(cx), y: mapY(cy) });
          sx = cx;
          sy = cy;
        } else {
          cmds.push({ c: "L", x: mapX(cx), y: mapY(cy) });
        }
      }
      if (bad) break;
      continue;
    }
    if (cmd === "L") {
      i++;
      const n = readNums(2);
      if (!n) {
        bad = true;
        break;
      }
      cx = n[0];
      cy = n[1];
      cmds.push({ c: "L", x: mapX(cx), y: mapY(cy) });
      continue;
    }
    if (cmd === "Q") {
      i++;
      const n = readNums(4);
      if (!n) {
        bad = true;
        break;
      }
      cmds.push({ c: "Q", x1: mapX(n[0]), y1: mapY(n[1]), x: mapX(n[2]), y: mapY(n[3]) });
      cx = n[2];
      cy = n[3];
      continue;
    }
    if (cmd === "B") {
      i++;
      const n = readNums(6);
      if (!n) {
        bad = true;
        break;
      }
      cmds.push({
        c: "C",
        x1: mapX(n[0]),
        y1: mapY(n[1]),
        x2: mapX(n[2]),
        y2: mapY(n[3]),
        x: mapX(n[4]),
        y: mapY(n[5])
      });
      cx = n[4];
      cy = n[5];
      continue;
    }
    if (cmd === "C" || cmd === "Z") {
      i++;
      // 兼容少数生成器用 C 表示三次贝塞尔（后跟 6 个数字），否则按闭合子路径处理
      const n = readNums(6);
      if (n) {
        cmds.push({
          c: "C",
          x1: mapX(n[0]),
          y1: mapY(n[1]),
          x2: mapX(n[2]),
          y2: mapY(n[3]),
          x: mapX(n[4]),
          y: mapY(n[5])
        });
        cx = n[4];
        cy = n[5];
      } else {
        if (cmds.length > 0) cmds.push({ c: "Z" });
        cx = sx;
        cy = sy;
      }
      continue;
    }
    if (cmd === "A") {
      i++;
      const n = readNums(7);
      if (!n) {
        bad = true;
        break;
      }
      arcToCubic(
        n[0],
        n[1],
        n[2],
        n[3] !== 0,
        n[4] !== 0,
        n[5],
        n[6],
        cx,
        cy,
        mapX,
        mapY,
        cmds
      );
      cx = n[5];
      cy = n[6];
      continue;
    }
    // 无法识别的指令：跳过剩余路径并告警
    bad = true;
    break;
  }
  if (bad) {
    st.warnOnce("ofd.path", "路径指令无法识别，已跳过剩余路径数据");
  }
  return cmds;
}

function parsePathObject(el: XmlElement, st: PageState, geom: PageGeom): OfdPathItem | null {
  const box = parseBox(el.attrLocal("Boundary"));
  if (!box) {
    st.warnOnce("ofd.structure", "路径对象缺少有效 Boundary，已跳过");
    return null;
  }
  const abbrEl = el.find("AbbreviatedData");
  if (!abbrEl || !(abbrEl.text || "").trim()) return null;
  const ctm = findCtm(el, st);
  const dp = resolveDrawParam(el, st);
  const cmds = parseAbbreviatedData(abbrEl.text, box, ctm, geom.toPx, st);
  if (cmds.length === 0) return null;
  const lineWidthRaw = el.attrLocal("LineWidth");
  const lineWidthMm =
    lineWidthRaw !== undefined && lineWidthRaw !== ""
      ? parseNum(lineWidthRaw, DEFAULT_LINE_WIDTH_MM)
      : dp?.lineWidth ?? DEFAULT_LINE_WIDTH_MM;
  const avgScale = (Math.abs(ctm.a) + Math.abs(ctm.d)) / 2;
  const geo = mapBox(box, ctm, geom.toPx);
  const colors = resolveStrokeFill(el, dp);
  return {
    kind: "path",
    x: geo.x,
    y: geo.y,
    w: geo.w,
    h: geo.h,
    cmds,
    lineWidth: Math.max(0.1, mmToPx(Math.abs(lineWidthMm)) * avgScale),
    stroke: colors.stroke,
    fill: colors.fill
  };
}

function parseTextObject(el: XmlElement, st: PageState, geom: PageGeom): OfdTextItem | null {
  const box = parseBox(el.attrLocal("Boundary"));
  if (!box) {
    st.warnOnce("ofd.structure", "文本对象缺少有效 Boundary，已跳过");
    return null;
  }
  let text = "";
  let undecodable = false;
  for (const tc of el.findAll("TextCode")) {
    const decoded = decodeTextCode(tc.text || "", st.textMode);
    if (decoded === null) undecodable = true;
    else text += decoded;
  }
  if (undecodable) {
    st.warnOnce("ofd.font", "部分文本编码无法识别，已跳过对应文字");
  }
  if (!text) return null;
  const fontId = el.attrLocal("Font") || "";
  const fontName = fontId ? st.resMaps.fonts[fontId] : undefined;
  const sizeAttr = el.attrLocal("Size");
  const sizeMm = sizeAttr !== undefined && sizeAttr !== "" ? parseNum(sizeAttr, DEFAULT_FONT_SIZE_MM) : DEFAULT_FONT_SIZE_MM;
  const ctm = findCtm(el, st);
  const dp = resolveDrawParam(el, st);
  // Boundary 已是页面坐标系下的文本框，CTM 仅描述字形缩放（横向压缩由渲染端按框宽适配）
  const geo = {
    x: geom.toPx(box.x),
    y: geom.toPx(box.y),
    w: geom.toPx(box.w),
    h: geom.toPx(box.h)
  };
  const scaleY = Math.abs(ctm.d) > 1e-6 ? Math.abs(ctm.d) : 1;
  const color = parseObjectColor(el, "FillColor") ?? dp?.fillColor ?? "#000000";
  const item: OfdTextItem = {
    kind: "text",
    x: geo.x,
    y: geo.y,
    w: geo.w,
    h: geo.h,
    text,
    size: Math.max(1, mmToPx(Math.abs(sizeMm)) * scaleY),
    color
  };
  if (fontName) item.font = fontName;
  return item;
}

/**
 * 解析图像对象显示框。
 * 规范写法：Boundary 即图像在页面坐标系中的显示框，CTM 仅描述图像内容坐标到该框的映射。
 * 兼容部分生成器：Boundary 写成整页尺寸、CTM 的 a/d 即图像宽高（把归一化图像坐标系映射到页面，
 * 并带 e/f 平移），此时真实显示区域为 [e, e+a] × [f, f+d]。
 */
function parseImageBox(
  box: Box,
  matrix: number[] | null,
  geom: PageGeom
): { x: number; y: number; w: number; h: number } {
  if (matrix && Math.abs(matrix[1]) <= 1e-6 && Math.abs(matrix[2]) <= 1e-6) {
    const tolX = Math.max(1, geom.widthUnits * 0.02);
    const tolY = Math.max(1, geom.heightUnits * 0.02);
    const wholePage =
      Math.abs(box.x) <= tolX &&
      Math.abs(box.y) <= tolY &&
      Math.abs(box.w - geom.widthUnits) <= tolX &&
      Math.abs(box.h - geom.heightUnits) <= tolY;
    if (wholePage) {
      const a = matrix[0];
      const d = matrix[3];
      const e = matrix[4];
      const f = matrix[5];
      const x0 = Math.min(e, e + a);
      const x1 = Math.max(e, e + a);
      const y0 = Math.min(f, f + d);
      const y1 = Math.max(f, f + d);
      if (
        Math.abs(a) > 1e-6 &&
        Math.abs(d) > 1e-6 &&
        x0 >= -tolX &&
        y0 >= -tolY &&
        x1 <= geom.widthUnits + tolX &&
        y1 <= geom.heightUnits + tolY
      ) {
        return {
          x: geom.toPx(x0),
          y: geom.toPx(y0),
          w: geom.toPx(x1 - x0),
          h: geom.toPx(y1 - y0)
        };
      }
    }
  }
  return {
    x: geom.toPx(box.x),
    y: geom.toPx(box.y),
    w: geom.toPx(box.w),
    h: geom.toPx(box.h)
  };
}

function parseImageObject(el: XmlElement, st: PageState, geom: PageGeom): OfdImageItem | null {
  const box = parseBox(el.attrLocal("Boundary"));
  if (!box) {
    st.warnOnce("ofd.structure", "图像对象缺少有效 Boundary，已跳过");
    return null;
  }
  const resourceId = (el.attrLocal("ResourceID") || "").trim();
  if (!resourceId) {
    st.warnOnce("ofd.image", "图像对象缺少资源编号，已跳过该图片");
    return null;
  }
  const matrix = readCtmMatrix(el);
  ctmFromMatrix(matrix, st);
  const geo = parseImageBox(box, matrix, geom);
  // 1) 资源 XML MultiMedia 映射
  let zipPath: string | null = null;
  const mapped = st.resMaps.media[resourceId];
  if (mapped && st.files.find(mapped)) {
    zipPath = st.files.find(mapped);
  }
  // 2) 兜底：在 ZIP 的 Res 目录中按资源编号匹配文件名
  if (!zipPath) {
    const idLower = resourceId.toLowerCase();
    for (const name of st.files.names) {
      const lower = name.replace(/\\/g, "/").toLowerCase();
      if (lower.indexOf("/res/") < 0) continue;
      const base = lower.slice(lower.lastIndexOf("/") + 1);
      const stem = base.replace(/\.[a-z0-9]+$/, "");
      if (stem === idLower || stem === "image_" + idLower || stem === "img_" + idLower) {
        zipPath = name;
        break;
      }
    }
  }
  if (!zipPath) {
    st.warnOnce("ofd.image", "缺少图像资源文件，已跳过该图片");
    return null;
  }
  const loadedId = st.mediaByPath.get(zipPath.toLowerCase());
  if (!loadedId) {
    const entry = st.files.entry(zipPath);
    if (entry && entry.size > MAX_IMAGE_BYTES) {
      st.warnOnce("ofd.image", "图像资源超过 20MB 上限，已跳过该图片");
      return null;
    }
    const raw = st.files.readAsset(zipPath);
    if (!raw) {
      st.warnOnce("ofd.image", "图像资源读取失败，已跳过该图片");
      return null;
    }
    if (!(raw instanceof Uint8Array)) {
      // 稀疏模式延迟媒体条目：解析阶段仅登记引用与 MIME，渲染阶段按需读取
      const mime = mimeForName(zipPath) || raw.mime || "application/octet-stream";
      st.resources[resourceId] = { mime, lazy: raw };
      st.mediaByPath.set(zipPath.toLowerCase(), resourceId);
    } else {
      const data = raw;
      if (data.length === 0) {
        st.warnOnce("ofd.image", "图像资源读取失败，已跳过该图片");
        return null;
      }
      if (data.length > MAX_IMAGE_BYTES) {
        st.warnOnce("ofd.image", "图像资源超过 20MB 上限，已跳过该图片");
        return null;
      }
      const mime = mimeForName(zipPath) || sniffImageMime(data) || "application/octet-stream";
      st.resources[resourceId] = { mime, data };
      st.mediaByPath.set(zipPath.toLowerCase(), resourceId);
    }
  }
  return {
    kind: "image",
    x: geo.x,
    y: geo.y,
    w: geo.w,
    h: geo.h,
    resourceId
  };
}

/** 递归收集页面对象（Layer / Content / GroupObject 等容器均向下遍历） */
function collectObjects(el: XmlElement, depth: number, st: PageState, items: OfdItem[], geom: PageGeom): void {
  if (depth > 32) return;
  for (const child of el.children) {
    if (items.length >= MAX_ITEMS_PER_PAGE) {
      st.warnOnce("ofd.limit", `每页对象数超过上限（${MAX_ITEMS_PER_PAGE}），已截断`);
      return;
    }
    const local = child.local;
    if (local === "PathObject") {
      const it = parsePathObject(child, st, geom);
      if (it) items.push(it);
    } else if (local === "TextObject") {
      const it = parseTextObject(child, st, geom);
      if (it) items.push(it);
    } else if (local === "ImageObject") {
      const it = parseImageObject(child, st, geom);
      if (it) items.push(it);
    } else if (local === "TemplatePage" || local === "TemplatePageBase") {
      st.warnOnce("ofd.template", "暂不支持模板页绘制，已忽略模板页面引用");
    } else {
      collectObjects(child, depth + 1, st, items, geom);
    }
  }
}

/* ------------------------------------------------------------------ */
/* 文档解析主流程                                                      */
/* ------------------------------------------------------------------ */

export function parseOfd(buf: ArrayBuffer, ctx: ParseContext): OfdDoc {
  ctx.throwIfAborted();
  let zip: ZipArchive;
  if (ctx.zip) {
    zip = ctx.zip;
  } else {
    const data = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    if (!isZipMagic(data)) {
      throw new OpenLoomFileViewerError("CORRUPT", "OFD 文件不是有效的 ZIP 容器");
    }
    zip = new ZipArchive(data, ctx.limits);
  }
  const files = new ZipFiles(zip);

  const seenWarn: Record<string, boolean> = {};
  const warnOnce = (code: string, message: string): void => {
    if (seenWarn[code]) return;
    seenWarn[code] = true;
    ctx.warn(code, message);
  };

  // 1) OFD.xml 入口 → DocRoot
  const ofdEntry = findOfdEntry(zip);
  if (!ofdEntry) {
    throw new OpenLoomFileViewerError("CORRUPT", "OFD 文件缺少 OFD.xml 入口");
  }
  let ofdRoot: XmlElement;
  try {
    const ofdBytes = zip.read(ofdEntry);
    ofdRoot = parseXml(ofdBytes, { maxDepth: ctx.limits.maxXmlDepth, maxBytes: ctx.limits.maxXmlBytes });
  } catch (err) {
    if (err instanceof OpenLoomFileViewerError && err.code === "CORRUPT") {
      throw new OpenLoomFileViewerError("CORRUPT", "OFD.xml 内容已损坏");
    }
    throw err;
  }
  ctx.progress(0.03, "读取 OFD 入口");

  const docBody = ofdRoot.find("DocBody");
  const docRootEl = docBody ? docBody.find("DocRoot") : ofdRoot.find("DocRoot");
  let docRootLoc = docRootEl ? (docRootEl.text || "").trim() : "";
  if (docRootLoc) docRootLoc = safeDecode(docRootLoc);
  let warnedStructure = false;
  if (!docRootLoc) {
    warnOnce("ofd.structure", "OFD.xml 缺少 DocRoot，已按默认路径 Doc_0/Document.xml 读取");
    docRootLoc = "Doc_0/Document.xml";
    warnedStructure = true;
  }
  let docPath = resolvePath(files, docRootLoc, "", true);
  if (!docPath && !warnedStructure) {
    warnOnce("ofd.structure", "DocRoot 指向的文档结构文件不存在，已尝试默认路径 Doc_0/Document.xml");
    docPath = resolvePath(files, "Doc_0/Document.xml", "", true);
  }
  if (!docPath) {
    throw new OpenLoomFileViewerError("CORRUPT", "OFD 文件缺少 Document.xml 文档结构");
  }
  const docDir = dirOf(docPath);

  // 2) Document.xml：页面尺寸、资源、页面列表
  let docRoot: XmlElement | null;
  try {
    docRoot = files.readXml(docPath, ctx.limits);
  } catch (err) {
    if (err instanceof OpenLoomFileViewerError && err.code === "CORRUPT") {
      throw new OpenLoomFileViewerError("CORRUPT", "Document.xml 内容已损坏");
    }
    throw err;
  }
  if (!docRoot) {
    throw new OpenLoomFileViewerError("CORRUPT", "OFD 文件缺少 Document.xml 文档结构");
  }
  ctx.progress(0.08, "解析文档结构");

  const common = docRoot.find("CommonData");
  const pageArea = (common && common.find("PageArea")) || docRoot.find("PageArea");
  const pboxEl = pageArea ? pageArea.find("PhysicalBox") : undefined;
  let pageWMm = DEFAULT_PAGE_W_MM;
  let pageHMm = DEFAULT_PAGE_H_MM;
  if (pboxEl) {
    const nums = parseNumList(pboxEl.text);
    if (nums.length >= 4 && nums[2] > 0 && nums[3] > 0) {
      pageWMm = nums[2];
      pageHMm = nums[3];
    } else {
      warnOnce("ofd.structure", "页面物理尺寸无效，已按 A4（210×297mm）处理");
    }
  } else {
    warnOnce("ofd.structure", "缺少页面物理尺寸，已按 A4（210×297mm）处理");
  }
  const defaultWidthPx = mmToPx(pageWMm);
  const defaultHeightPx = mmToPx(pageHMm);

  // 3) 资源映射（PublicRes / DocumentRes）
  const resMaps: ResMaps = { fonts: {}, media: {}, drawParams: {} };
  const loadedRes: Record<string, boolean> = {};
  const loadResRef = (el: XmlElement | undefined): void => {
    if (!el) return;
    const loc = ((el.text || "").trim() || el.attrLocal("BaseLoc") || el.attrLocal("src") || "").trim();
    if (!loc) return;
    const resPath = resolvePath(files, loc, docDir, true);
    if (!resPath) {
      warnOnce("ofd.structure", `资源文件不存在，已跳过：${loc}`);
      return;
    }
    const key = resPath.toLowerCase();
    if (loadedRes[key]) return;
    loadedRes[key] = true;
    parseResourceXml(files, resPath, ctx, resMaps);
  };
  if (common) {
    loadResRef(common.find("PublicRes"));
    loadResRef(common.find("DocumentRes"));
  }
  if (!common || !common.find("PublicRes")) loadResRef(docRoot.find("PublicRes"));
  if (!common || !common.find("DocumentRes")) loadResRef(docRoot.find("DocumentRes"));

  const resources: Record<string, OfdResource> = {};
  const state: PageState = {
    ctx,
    files,
    resMaps,
    resources,
    mediaByPath: new Map<string, string>(),
    textMode: "text",
    warnOnce
  };

  // 4) 逐页解析 Content.xml
  const pagesEl = docRoot.find("Pages");
  let pageEls = pagesEl ? pagesEl.findAll("Page") : [];
  if (pageEls.length === 0) {
    pageEls = docRoot.findAll("Page");
  }
  if (pageEls.length === 0) {
    warnOnce("ofd.structure", "文档中没有可显示的页面");
  }
  if (pageEls.length > MAX_PAGES) {
    warnOnce("ofd.limit", `页数超过上限（${MAX_PAGES}），已截断`);
  }
  const total = Math.min(pageEls.length, MAX_PAGES);
  const pages: OfdPage[] = [];
  for (let pi = 0; pi < total; pi++) {
    ctx.throwIfAborted();
    ctx.progress(0.1 + (0.88 * pi) / Math.max(1, total), `解析第 ${pi + 1} / ${total} 页`);
    const pageEl = pageEls[pi];
    let baseLoc = (pageEl.attrLocal("BaseLoc") || "").trim();
    if (!baseLoc) {
      const baseEl = pageEl.find("BaseLoc");
      if (baseEl) baseLoc = (baseEl.text || "").trim();
    }
    if (!baseLoc) {
      warnOnce("ofd.structure", `第 ${pi + 1} 页缺少 BaseLoc，已跳过`);
      continue;
    }
    const contentPath = resolvePath(files, baseLoc, docDir, false);
    if (!contentPath) {
      warnOnce("ofd.structure", `第 ${pi + 1} 页内容文件不存在，已跳过`);
      continue;
    }
    // 页级资源（PageRes.xml 与 Content.xml 同目录时合并映射）
    const pageResPath = resolvePath(files, "PageRes.xml", dirOf(contentPath), false);
    if (pageResPath && !loadedRes[pageResPath.toLowerCase()]) {
      loadedRes[pageResPath.toLowerCase()] = true;
      parseResourceXml(files, pageResPath, ctx, resMaps);
    }
    let contentRoot: XmlElement | null;
    try {
      contentRoot = files.readXml(contentPath, ctx.limits);
    } catch (err) {
      if (err instanceof OpenLoomFileViewerError && err.code === "CORRUPT") {
        warnOnce("ofd.structure", `第 ${pi + 1} 页内容文件已损坏，已跳过`);
        continue;
      }
      throw err;
    }
    if (!contentRoot) continue;
    // 页级 Area/PhysicalBox 可覆盖文档默认尺寸，同时用于判定该页坐标系单位（mm / pt / px）
    const pageAreaEl = contentRoot.find("Area");
    const pageBoxEl = pageAreaEl ? pageAreaEl.find("PhysicalBox") : undefined;
    let pageBox: Box | null = null;
    if (pageBoxEl) {
      const nums = parseNumList(pageBoxEl.text);
      if (nums.length >= 4 && nums[2] > 0 && nums[3] > 0) {
        pageBox = { x: nums[0], y: nums[1], w: nums[2], h: nums[3] };
      }
    }
    const geom = resolvePageGeom(pageBox, pageWMm, pageHMm);
    state.textMode = detectTextCodeMode(contentRoot);
    const items: OfdItem[] = [];
    collectObjects(contentRoot, 0, state, items, geom);
    pages.push({ width: geom.widthPx, height: geom.heightPx, items });
  }
  ctx.progress(1, "解析完成");
  return {
    format: "ofd",
    pageWidth: pages.length > 0 ? pages[0].width : defaultWidthPx,
    pageHeight: pages.length > 0 ? pages[0].height : defaultHeightPx,
    pages,
    resources
  };
}
