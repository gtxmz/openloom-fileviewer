import {
  DEFAULT_THEME_COLORS,
  emuToPx,
  guessImageMimeByName,
  parseChartSpace,
  parseNum,
  parseXml,
  type ChartIssue,
  type ChartSpec,
  type LazyAssetRef,
  type XmlElement,
  type ZipArchive
} from "@open-loom.com/fileviewer-core";
import type { SheetChart, SheetImage } from "../model";
import { detectImageMime } from "../imageMime";

export interface SheetMetrics {
  colWidth(c: number): number;
  rowHeight(r: number): number;
}

export interface DrawingParseOptions {
  /** 主题色映射（accent1..6 等，6 位 hex 无 #），供图表 schemeClr 解析 */
  themeColors?: Record<string, string>;
  /** 图表解析降级提示回调（等价于插件 ctx.warn） */
  onChartIssue?: (issue: ChartIssue) => void;
}

export interface DrawingParseResult {
  images: SheetImage[];
  charts: SheetChart[];
}

function findEntry(zip: ZipArchive, name: string): string | undefined {
  if (zip.has(name)) return name;
  const lower = name.toLowerCase();
  return zip.names().find(n => n.toLowerCase() === lower);
}

function childInt(el: XmlElement, local: string): number {
  const c = el.find(local);
  return c ? parseNum(c.text, 0) : 0;
}

function colPos(col: number, offEmu: number, metrics: SheetMetrics): number {
  let x = 0;
  for (let c = 0; c < col; c++) x += metrics.colWidth(c);
  return x + emuToPx(offEmu);
}

function rowPos(row: number, offEmu: number, metrics: SheetMetrics): number {
  let y = 0;
  for (let r = 0; r < row; r++) y += metrics.rowHeight(r);
  return y + emuToPx(offEmu);
}

/** 判断 mc:AlternateContent 某个分支子树内是否存在可渲染内容（带 embed/link 的 blip 或图表） */
function hasRenderableContent(el: XmlElement): boolean {
  if (el.local === "chart") return true;
  if (el.local === "blip" && (el.attrLocal("embed") || el.attrLocal("link"))) return true;
  if (el.local === "AlternateContent") {
    const chosen = selectAltBranch(el);
    return chosen ? hasRenderableContent(chosen) : false;
  }
  for (const c of el.children) {
    if (hasRenderableContent(c)) return true;
  }
  return false;
}

/** 从 mc:AlternateContent 选择分支：优先可渲染的 Choice，其次可渲染的 Fallback；都不可渲染返回 undefined */
function selectAltBranch(ac: XmlElement): XmlElement | undefined {
  for (const c of ac.children) {
    if (c.local === "Choice" && hasRenderableContent(c)) return c;
  }
  for (const c of ac.children) {
    if (c.local === "Fallback" && hasRenderableContent(c)) return c;
  }
  return undefined;
}

/** 展开根节点下由 mc:AlternateContent 包裹的锚点（兼容锚点外层包裹），返回实际 anchor 节点 */
function expandAnchors(el: XmlElement, out: XmlElement[]): void {
  for (const child of el.children) {
    if (child.local === "AlternateContent") {
      const chosen = selectAltBranch(child);
      if (chosen) expandAnchors(chosen, out);
      continue;
    }
    if (child.local === "twoCellAnchor" || child.local === "oneCellAnchor" || child.local === "absoluteAnchor") {
      out.push(child);
      continue;
    }
    expandAnchors(child, out);
  }
}

/** 收集子树内的 pic（锚点内部包裹的 mc:AlternateContent 先选分支；graphicFrame 内的 OLE 预览由 parseOlePreview 处理） */
function collectPics(el: XmlElement, out: XmlElement[]): void {
  for (const raw of el.children) {
    const c = raw.local === "AlternateContent" ? selectAltBranch(raw) : raw;
    if (!c) continue;
    if (c.local === "pic") out.push(c);
    else if (c.local !== "graphicFrame") collectPics(c, out);
  }
}

/** 深度收集子树内的 pic（含 graphicFrame 内部，用于 OLE 预览图查找） */
function collectPicsDeep(el: XmlElement, out: XmlElement[]): void {
  for (const raw of el.children) {
    const c = raw.local === "AlternateContent" ? selectAltBranch(raw) : raw;
    if (!c) continue;
    if (c.local === "pic") out.push(c);
    else collectPicsDeep(c, out);
  }
}

interface AnchorGeom {
  x: number;
  y: number;
  w: number;
  h: number;
  anchor: NonNullable<SheetImage["anchor"]>;
}

function parseAnchorGeom(el: XmlElement, metrics: SheetMetrics): AnchorGeom | null {
  const local = el.local;
  if (local === "twoCellAnchor") {
    const from = el.find("from");
    const to = el.find("to");
    if (!from || !to) return null;
    const x = colPos(childInt(from, "col"), childInt(from, "colOff"), metrics);
    const y = rowPos(childInt(from, "row"), childInt(from, "rowOff"), metrics);
    const x2 = colPos(childInt(to, "col"), childInt(to, "colOff"), metrics);
    const y2 = rowPos(childInt(to, "row"), childInt(to, "rowOff"), metrics);
    return { x, y, w: x2 - x, h: y2 - y, anchor: "twoCell" };
  }
  if (local === "oneCellAnchor") {
    const from = el.find("from");
    const ext = el.find("ext");
    if (!from || !ext) return null;
    const x = colPos(childInt(from, "col"), childInt(from, "colOff"), metrics);
    const y = rowPos(childInt(from, "row"), childInt(from, "rowOff"), metrics);
    return {
      x,
      y,
      w: emuToPx(parseNum(ext.attr("cx"), 0)),
      h: emuToPx(parseNum(ext.attr("cy"), 0)),
      anchor: "oneCell"
    };
  }
  if (local === "absoluteAnchor") {
    const pos = el.find("pos");
    const ext = el.find("ext");
    if (!pos || !ext) return null;
    return {
      x: emuToPx(parseNum(pos.attr("x"), 0)),
      y: emuToPx(parseNum(pos.attr("y"), 0)),
      w: emuToPx(parseNum(ext.attr("cx"), 0)),
      h: emuToPx(parseNum(ext.attr("cy"), 0)),
      anchor: "absolute"
    };
  }
  return null;
}

/** 由 blipFill/blip 与变换节点构造 SheetImage（图片与 OLE 预览共用） */
function buildImage(
  geom: AnchorGeom,
  blip: XmlElement | undefined,
  blipFill: XmlElement | undefined,
  xfrm: XmlElement | undefined,
  cNvPr: XmlElement | undefined,
  zip: ZipArchive,
  resolveRel: (id: string) => string | undefined
): SheetImage | null {
  const embed = blip?.attrLocal("embed") ?? blip?.attrLocal("link");
  if (!embed) return null;
  const relTarget = resolveRel(embed);
  if (!relTarget) return null;
  const entry = findEntry(zip, relTarget);
  if (!entry) return null;
  const asset = zip.readAsset(entry);
  let data: Uint8Array | undefined;
  let lazyRef: LazyAssetRef | undefined;
  let mime: string | null;
  if ("lazy" in asset) {
    // 稀疏模式延迟媒体条目：解析阶段仅登记引用与 MIME，渲染阶段按需读取
    lazyRef = asset.lazy;
    mime = lazyRef.mime ?? guessImageMimeByName(entry);
  } else {
    data = asset.data;
    mime = detectImageMime(data);
  }
  // 无法识别的格式（未知/损坏）跳过该图，不再兜底成 image/png 误导渲染；其余图片不受影响
  if (!mime) return null;

  let rot = 0;
  let flipH = false;
  let flipV = false;
  if (xfrm) {
    const r = parseNum(xfrm.attr("rot"), 0);
    if (r) rot = r / 60000;
    const fh = xfrm.attr("flipH");
    const fv = xfrm.attr("flipV");
    if (fh === "1" || fh === "true") flipH = true;
    if (fv === "1" || fv === "true") flipV = true;
  }

  const img: SheetImage = {
    x: geom.x,
    y: geom.y,
    w: geom.w,
    h: geom.h,
    mime,
    anchor: geom.anchor
  };
  if (data) img.data = data;
  else if (lazyRef) img.lazy = lazyRef;
  if (rot) img.rotation = rot;
  if (flipH) img.flipH = true;
  if (flipV) img.flipV = true;

  const srcRect = blipFill?.find("srcRect");
  if (srcRect) {
    const l = parseNum(srcRect.attr("l"), 0) / 100000;
    const t = parseNum(srcRect.attr("t"), 0) / 100000;
    const r = parseNum(srcRect.attr("r"), 0) / 100000;
    const b = parseNum(srcRect.attr("b"), 0) / 100000;
    if (l || t || r || b) img.crop = { left: Math.max(0, l), top: Math.max(0, t), right: Math.max(0, r), bottom: Math.max(0, b) };
  }
  const alt = cNvPr?.attr("descr") ?? cNvPr?.attr("title");
  if (alt) img.alt = alt;
  return img;
}

function parsePic(
  pic: XmlElement,
  geom: AnchorGeom,
  zip: ZipArchive,
  resolveRel: (id: string) => string | undefined
): SheetImage | null {
  const nv = pic.find("nvPicPr");
  const cNvPr = nv?.find("cNvPr");
  const blipFill = pic.find("blipFill") ?? findDeepLocal(pic, "blipFill");
  const blip = blipFill?.find("blip") ?? findDeepLocal(pic, "blip");
  const xfrm = pic.find("spPr")?.find("xfrm") ?? pic.find("xfrm");
  return buildImage(geom, blip, blipFill, xfrm, cNvPr, zip, resolveRel);
}

function collectGraphicFrames(el: XmlElement, out: XmlElement[]): void {
  for (const raw of el.children) {
    const c = raw.local === "AlternateContent" ? selectAltBranch(raw) : raw;
    if (!c) continue;
    if (c.local === "graphicFrame") out.push(c);
    else if (c.local !== "pic") collectGraphicFrames(c, out);
  }
}

function findDeepLocal(el: XmlElement, local: string): XmlElement | undefined {
  if (el.local === local) return el;
  for (const c of el.children) {
    const hit = findDeepLocal(c, local);
    if (hit) return hit;
  }
  return undefined;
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

function relsPathFor(partPath: string): string {
  const idx = partPath.lastIndexOf("/");
  const dir = idx >= 0 ? partPath.slice(0, idx) : "";
  const base = idx >= 0 ? partPath.slice(idx + 1) : partPath;
  return (dir ? dir + "/" : "") + "_rels/" + base + ".rels";
}

interface PartRel {
  target: string;
  type: string;
}

/** 解析任意 OOXML 部件自身的 rels（target 解析为 zip 内绝对路径） */
function parsePartRels(zip: ZipArchive, partPath: string): PartRel[] {
  const actual = findEntry(zip, relsPathFor(partPath));
  if (!actual) return [];
  let root: XmlElement;
  try {
    root = parseXml(zip.read(actual));
  } catch {
    return [];
  }
  const idx = partPath.lastIndexOf("/");
  const dir = idx >= 0 ? partPath.slice(0, idx) : "";
  const out: PartRel[] = [];
  for (const rel of root.findAll("Relationship")) {
    const target = rel.attr("Target");
    if (!target) continue;
    out.push({ target: resolveTarget(dir, target), type: rel.attr("Type") ?? "" });
  }
  return out;
}

/** 从 srgbClr/schemeClr/sysClr 节点解析 6 位 hex（大写无 #） */
function chartColorHex(el: XmlElement | undefined, themeColors: Record<string, string>): string | undefined {
  if (!el) return undefined;
  const srgb = el.local === "srgbClr" ? el : el.find("srgbClr");
  const srgbVal = srgb?.attr("val");
  if (srgbVal && /^[0-9a-fA-F]{6}$/.test(srgbVal)) return srgbVal.toUpperCase();
  const scheme = (el.local === "schemeClr" ? el : el.find("schemeClr"))?.attr("val");
  if (scheme) {
    const hex = themeColors[scheme] ?? DEFAULT_THEME_COLORS[scheme];
    if (hex) return hex.replace(/^#/, "").toUpperCase();
  }
  const sys = el.local === "sysClr" ? el : el.find("sysClr");
  const last = sys?.attr("lastClr");
  if (last && /^[0-9a-fA-F]{6}$/.test(last)) return last.toUpperCase();
  return undefined;
}

const COLOR_LOCALS = new Set(["srgbClr", "schemeClr", "sysClr", "prstClr", "scrgbClr", "hslClr"]);

/** 回填图表部件自身 rels 指向的 chartStyle（背景）与 chartColorStyle（色板） */
function applyChartPartRels(zip: ZipArchive, chartPath: string, spec: ChartSpec, themeColors: Record<string, string>): void {
  const rels = parsePartRels(zip, chartPath);
  let palette: string[] | undefined;
  for (const rel of rels) {
    const isColorStyle = /\/chartColorStyle$/i.test(rel.type) || /colorStyle\d*\.xml$/i.test(rel.target);
    const isStyle = !isColorStyle && (/\/chartStyle$/i.test(rel.type) || /chartStyle\d*\.xml$/i.test(rel.target));
    if (!isColorStyle && !isStyle) continue;
    const entry = findEntry(zip, rel.target);
    if (!entry) continue;
    let root: XmlElement;
    try {
      root = parseXml(zip.read(entry));
    } catch {
      continue;
    }
    if (isColorStyle) {
      const cs = root.local === "colorStyle" ? root : findDeepLocal(root, "colorStyle");
      if (!cs) continue;
      const colors: string[] = [];
      for (const child of cs.children) {
        if (!COLOR_LOCALS.has(child.local)) continue;
        const hex = chartColorHex(child, themeColors);
        if (hex) colors.push(hex);
        if (colors.length >= 12) break;
      }
      if (colors.length > 0) palette = colors;
    } else {
      const styleRoot = root.local === "chartStyle" ? root : findDeepLocal(root, "chartStyle");
      const area = styleRoot ? findDeepLocal(styleRoot, "chartArea") : root;
      const spPr = area ? area.find("spPr") ?? findDeepLocal(area, "spPr") : undefined;
      const solid = spPr ? spPr.find("solidFill") ?? findDeepLocal(spPr, "solidFill") : undefined;
      const hex = solid ? chartColorHex(solid, themeColors) : undefined;
      if (hex) spec.background = "#" + hex.toLowerCase();
    }
  }
  if (palette) spec.palette = palette;
}

function parseChartFrame(
  frame: XmlElement,
  geom: AnchorGeom,
  zip: ZipArchive,
  resolveRel: (id: string) => string | undefined,
  themeColors: Record<string, string>,
  onChartIssue?: (issue: ChartIssue) => void
): SheetChart | null {
  const chartEl = findDeepLocal(frame, "chart");
  if (!chartEl) return null;
  const rid = chartEl.attr("r:id") ?? chartEl.attrLocal("id");
  if (!rid) return null;
  const chartTarget = resolveRel(rid);
  if (!chartTarget) return null;
  const entry = findEntry(zip, chartTarget);
  if (!entry) return null;
  let root: XmlElement;
  try {
    root = parseXml(zip.read(entry));
  } catch {
    return null;
  }
  const spec = parseChartSpace(root, { themeColors });
  applyChartPartRels(zip, chartTarget, spec, themeColors);
  for (const issue of spec.issues ?? []) onChartIssue?.(issue);
  return { x: geom.x, y: geom.y, w: geom.w, h: geom.h, spec, anchor: geom.anchor };
}

/** graphicFrame 是否承载 OLE 对象：graphicData 的 uri 含 ole，或子树内存在 oleObj/oleObject/ole 元素 */
function isOleFrame(frame: XmlElement): boolean {
  const gd = findDeepLocal(frame, "graphicData");
  if (gd) {
    const uri = (gd.attr("uri") ?? gd.attrLocal("uri") ?? "").toLowerCase();
    if (uri.includes("ole")) return true;
  }
  return !!(findDeepLocal(frame, "oleObj") ?? findDeepLocal(frame, "oleObject") ?? findDeepLocal(frame, "ole"));
}

/** OLE 对象预览图：只取预览 pic 或 blipFill/blip 生成 SheetImage，不解析 OLE 本体（xl/embeddings/*） */
function parseOlePreview(
  frame: XmlElement,
  geom: AnchorGeom,
  zip: ZipArchive,
  resolveRel: (id: string) => string | undefined
): SheetImage | null {
  // 标准结构：graphicData/a:oleObj 内嵌 p:pic（p:blipFill/a:blip）或 AlternateContent 中包裹的 xdr:pic
  const pics: XmlElement[] = [];
  collectPicsDeep(frame, pics);
  for (const pic of pics) {
    const img = parsePic(pic, geom, zip, resolveRel);
    if (img) return img;
  }
  // 无 pic 包裹时，直接在图形内查找 blipFill/blip
  const blipFill = findDeepLocal(frame, "blipFill");
  const blip = blipFill?.find("blip") ?? findDeepLocal(frame, "blip");
  if (!blip) return null;
  const cNvPr = findDeepLocal(frame, "cNvPr");
  const xfrm = frame.find("xfrm") ?? findDeepLocal(frame, "xfrm");
  return buildImage(geom, blip, blipFill, xfrm, cNvPr, zip, resolveRel);
}

/** 解析工作表 drawing XML 中的浮动图片与浮动图表 */
export function parseDrawing(
  zip: ZipArchive,
  drawingPath: string,
  resolveRel: (id: string) => string | undefined,
  metrics: SheetMetrics,
  opts: DrawingParseOptions = {}
): DrawingParseResult {
  const out: DrawingParseResult = { images: [], charts: [] };
  const entry = findEntry(zip, drawingPath);
  if (!entry) return out;
  let root: XmlElement;
  try {
    root = parseXml(zip.read(entry));
  } catch {
    return out;
  }
  const themeColors = opts.themeColors ?? {};
  const anchors: XmlElement[] = [];
  expandAnchors(root, anchors);
  for (const anchor of anchors) {
    const geom = parseAnchorGeom(anchor, metrics);
    if (!geom) continue;
    const pics: XmlElement[] = [];
    collectPics(anchor, pics);
    for (const pic of pics) {
      const img = parsePic(pic, geom, zip, resolveRel);
      if (img) out.images.push(img);
    }
    const frames: XmlElement[] = [];
    collectGraphicFrames(anchor, frames);
    for (const frame of frames) {
      // graphicData 为 ole/oleObject 时走 OLE 预览图片分支，不当图表解析
      if (isOleFrame(frame)) {
        const img = parseOlePreview(frame, geom, zip, resolveRel);
        if (img) out.images.push(img);
        continue;
      }
      const chart = parseChartFrame(frame, geom, zip, resolveRel, themeColors, opts.onChartIssue);
      if (chart) out.charts.push(chart);
    }
  }
  return out;
}
