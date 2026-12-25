/** VSDX 文档解析：OPC 部件、母版继承、ShapeSheet 求值与 Canvas 命令生成（无 DOM） */
import {
  CfbReader,
  OpenLoomFileViewerError,
  isOpenLoomFileViewerError,
  parseXml,
  sniffImageMime,
  type ParseContext,
  type XmlElement,
  type ZipArchive
} from "@open-loom.com/fileviewer-core";
import type {
  VisioCommand,
  VisioDoc,
  VisioFill,
  VisioImageAsset,
  VisioInitialView,
  VisioPage,
  VisioParagraph,
  VisioPathCommand,
  VisioShadow,
  VisioStroke,
  VisioTextCommand
} from "../model";
import { withAlpha } from "./color";
import { buildGeometrySections } from "./geometry";
import {
  IDENTITY,
  applyPoint,
  mul,
  mulAll,
  pageToPx,
  rotateCw,
  scale,
  toTuple,
  transformCmds,
  translate,
  type Mat
} from "./matrix";
import {
  DocContext,
  PageLookup,
  RawForeignData,
  RawRow,
  RawSection,
  RawShapeNode,
  RawSheet,
  SheetRuntime,
  parseDocumentMeta,
  parseRawSheet,
  parseShapeElements,
  type DocStyles,
  type RawCell
} from "./sheet";
import { parseShapeText } from "./text";
import { parseThemeXml } from "./theme";
import {
  extractShapeTexts,
  readRels,
  readXmlPart,
  readZipBytes,
  readZipText,
  relsByType,
  zipHas,
  type Relationship
} from "./xml";

interface WarnState {
  seen: Set<string>;
}

function warnOnce(ctx: ParseContext, state: WarnState, code: string, message: string): void {
  const key = code + "|" + message;
  if (state.seen.has(key)) return;
  state.seen.add(key);
  ctx.warn(code, message);
}

function xmlReadError(e: unknown, part: string): never {
  if (isOpenLoomFileViewerError(e) && (e.code === "LIMIT_EXCEEDED" || e.code === "ABORTED")) throw e;
  throw new OpenLoomFileViewerError("CORRUPT", `Visio 部件解析失败：${part}`);
}

function readRoot(
  zip: ZipArchive,
  part: string,
  limits: { maxXmlDepth: number; maxXmlBytes: number },
  optional = false
): XmlElement | undefined {
  if (!zipHas(zip, part)) {
    if (optional) return undefined;
    throw new OpenLoomFileViewerError("CORRUPT", `缺少 Visio 部件：${part}`);
  }
  const text = readZipText(zip, part);
  if (text === undefined) {
    if (optional) return undefined;
    throw new OpenLoomFileViewerError("CORRUPT", `无法读取 Visio 部件：${part}`);
  }
  try {
    return parseXml(new TextEncoder().encode(text), {
      maxDepth: limits.maxXmlDepth,
      maxBytes: limits.maxXmlBytes
    });
  } catch (e) {
    xmlReadError(e, part);
  }
}

// ---- 原始节点与合并 ----

interface EffectiveNode {
  id: string;
  real: boolean;
  masterIds: string[];
  type: string;
  sheet: RawSheet;
  textRaw?: string;
  foreign?: RawForeignData;
  foreignRels?: Map<string, Relationship>;
  children: EffectiveNode[];
  runtime?: SheetRuntime;
}

interface MasterDef {
  id: string;
  rootShapes: RawShapeNode[];
  byId: Map<string, RawShapeNode>;
  rels: Map<string, Relationship>;
}

interface PageViewAttrs {
  scale?: number;
  cx?: number;
  cy?: number;
}

interface PageEntry {
  id: string;
  name: string;
  background: boolean;
  backPage?: string;
  pageSheet: RawSheet;
  part?: string;
  view?: PageViewAttrs;
}

function parseFiniteAttr(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : undefined;
}

function parsePositiveAttr(value: string | undefined): number | undefined {
  const n = parseFiniteAttr(value);
  return n !== undefined && n > 0 ? n : undefined;
}

function cellPlaceholder(cell: RawCell | undefined): boolean {
  if (!cell) return true;
  const chk = (s: string | undefined): boolean => {
    if (s === undefined) return true;
    const t = s.trim();
    if (!t) return true;
    const u = t.toUpperCase();
    return u === "INH" || u === "THEMED" || u === "NO FORMULA";
  };
  return chk(cell.v) && chk(cell.f);
}

function cloneCells(cells: Record<string, RawCell>): Record<string, RawCell> {
  const out: Record<string, RawCell> = {};
  for (const k of Object.keys(cells)) out[k] = { v: cells[k].v, f: cells[k].f, u: cells[k].u };
  return out;
}

function cloneSheet(sheet: RawSheet): RawSheet {
  const out: RawSheet = {
    cells: cloneCells(sheet.cells),
    sections: sheet.sections.map(sec => ({
      n: sec.n,
      ix: sec.ix,
      cells: cloneCells(sec.cells),
      rows: sec.rows.map(row => ({
        t: row.t,
        ix: row.ix,
        name: row.name,
        del: row.del,
        cells: cloneCells(row.cells)
      }))
    }))
  };
  if (sheet.lineStyle !== undefined) out.lineStyle = sheet.lineStyle;
  if (sheet.fillStyle !== undefined) out.fillStyle = sheet.fillStyle;
  if (sheet.textStyle !== undefined) out.textStyle = sheet.textStyle;
  return out;
}

function mergeRow(target: RawRow, src: RawRow): void {
  for (const k of Object.keys(src.cells)) {
    const c = src.cells[k];
    if (!cellPlaceholder(c)) target.cells[k] = { v: c.v, f: c.f, u: c.u };
  }
  if (src.t !== undefined) target.t = src.t;
  if (src.name !== undefined) target.name = src.name;
  if (src.ix !== undefined) target.ix = src.ix;
}

function mergeSection(target: RawSection, src: RawSection): void {
  for (const k of Object.keys(src.cells)) {
    const c = src.cells[k];
    if (!cellPlaceholder(c)) target.cells[k] = { v: c.v, f: c.f, u: c.u };
  }
  for (const row of src.rows) {
    let match: RawRow | undefined;
    if (row.ix !== undefined) {
      match = target.rows.find(r => r.ix === row.ix);
    } else if (row.name !== undefined) {
      match = target.rows.find(r => r.name === row.name && r.ix === undefined);
    } else if (row.t !== undefined) {
      match = target.rows.find(r => r.t === row.t && r.ix === undefined && r.name === undefined);
    }
    // 实例中 Del='1' 的继承行表示删除母版对应行（如 1D 连接线覆盖几何后的多余 LineTo 行）
    if (row.del) {
      if (match) target.rows.splice(target.rows.indexOf(match), 1);
      continue;
    }
    if (match) {
      mergeRow(match, row);
    } else {
      target.rows.push({
        t: row.t,
        ix: row.ix,
        name: row.name,
        cells: cloneCells(row.cells)
      });
    }
  }
}

function mergeRawSheet(base: RawSheet, over: RawSheet): RawSheet {
  const out = cloneSheet(base);
  for (const k of Object.keys(over.cells)) {
    const c = over.cells[k];
    if (!cellPlaceholder(c)) out.cells[k] = { v: c.v, f: c.f, u: c.u };
  }
  if (over.lineStyle !== undefined) out.lineStyle = over.lineStyle;
  if (over.fillStyle !== undefined) out.fillStyle = over.fillStyle;
  if (over.textStyle !== undefined) out.textStyle = over.textStyle;
  for (const sec of over.sections) {
    const key = sec.ix ?? "0";
    const found = out.sections.find(s => s.n === sec.n && (s.ix ?? "0") === key);
    if (found) {
      mergeSection(found, sec);
    } else {
      out.sections.push({
        n: sec.n,
        ix: sec.ix,
        cells: cloneCells(sec.cells),
        rows: sec.rows.map(r => ({ t: r.t, ix: r.ix, name: r.name, cells: cloneCells(r.cells) }))
      });
    }
  }
  return out;
}

function collectMasterShapes(nodes: RawShapeNode[], map: Map<string, RawShapeNode>): void {
  for (const n of nodes) {
    if (n.id) map.set(n.id, n);
    collectMasterShapes(n.children, map);
  }
}

function makeInheritedNode(
  masterNode: RawShapeNode,
  masterRels: Map<string, Relationship>,
  masterDefs: Map<string, MasterDef>,
  pageRels: Map<string, Relationship>,
  synth: { seq: number },
  warnState: WarnState,
  ctx: ParseContext
): EffectiveNode {
  const node: EffectiveNode = {
    id: "__m" + ++synth.seq,
    real: false,
    masterIds: masterNode.id ? [masterNode.id] : [],
    type: masterNode.type,
    sheet: cloneSheet(masterNode.sheet),
    textRaw: masterNode.textRaw,
    foreign: masterNode.foreign,
    foreignRels: masterNode.foreign ? masterRels : undefined,
    children: []
  };
  node.children = masterNode.children.map(mc =>
    makeInheritedNode(mc, masterRels, masterDefs, pageRels, synth, warnState, ctx)
  );
  return node;
}

function mergeInstanceNode(
  instance: RawShapeNode,
  masterNode: RawShapeNode | undefined,
  masterRels: Map<string, Relationship> | undefined,
  masterDefs: Map<string, MasterDef>,
  pageRels: Map<string, Relationship>,
  synth: { seq: number },
  warnState: WarnState,
  ctx: ParseContext
): EffectiveNode {
  if (!masterNode) {
    const node: EffectiveNode = {
      id: instance.id || "__p" + ++synth.seq,
      real: !!instance.id,
      masterIds: [],
      type: instance.type,
      sheet: cloneSheet(instance.sheet),
      textRaw: instance.textRaw,
      foreign: instance.foreign,
      foreignRels: instance.foreign ? pageRels : undefined,
      children: []
    };
    node.children = instance.children.map(ch =>
      buildInstanceNode(ch, masterDefs, pageRels, synth, warnState, ctx)
    );
    return node;
  }

  const mRels = masterRels ?? pageRels;
  const node: EffectiveNode = {
    id: instance.id || "__p" + ++synth.seq,
    real: !!instance.id,
    masterIds: masterNode.id ? [masterNode.id] : [],
    type: instance.type || masterNode.type,
    sheet: mergeRawSheet(masterNode.sheet, instance.sheet),
    textRaw: instance.textRaw !== undefined ? instance.textRaw : masterNode.textRaw,
    foreign: instance.foreign ?? masterNode.foreign,
    foreignRels: instance.foreign ? pageRels : masterNode.foreign ? mRels : undefined,
    children: []
  };

  const includeMasterChildren =
    masterNode.children.length > 0 && (instance.type === "Group" || instance.children.length > 0);
  if (includeMasterChildren) {
    const used = new Set<RawShapeNode>();
    const ordered: EffectiveNode[] = [];
    // 实例子形状的 XML 顺序即层叠顺序（后面的绘制在上层），需按实例顺序输出而不是母版顺序
    for (const ic of instance.children) {
      let match: RawShapeNode | undefined;
      if (ic.masterShape) {
        match = masterNode.children.find(mc => !used.has(mc) && mc.id === ic.masterShape);
      }
      if (!match && ic.id) {
        match = masterNode.children.find(mc => !used.has(mc) && mc.id === ic.id);
      }
      if (match) {
        used.add(match);
        ordered.push(mergeInstanceNode(ic, match, masterRels, masterDefs, pageRels, synth, warnState, ctx));
      } else {
        ordered.push(buildInstanceNode(ic, masterDefs, pageRels, synth, warnState, ctx));
      }
    }
    // 母版中未被实例覆盖的子形状保留在底层
    const inherited: EffectiveNode[] = [];
    for (const mc of masterNode.children) {
      if (used.has(mc)) continue;
      inherited.push(makeInheritedNode(mc, mRels, masterDefs, pageRels, synth, warnState, ctx));
    }
    node.children = inherited.concat(ordered);
  } else {
    for (const ic of instance.children) {
      node.children.push(buildInstanceNode(ic, masterDefs, pageRels, synth, warnState, ctx));
    }
  }
  return node;
}

function buildInstanceNode(
  raw: RawShapeNode,
  masterDefs: Map<string, MasterDef>,
  pageRels: Map<string, Relationship>,
  synth: { seq: number },
  warnState: WarnState,
  ctx: ParseContext
): EffectiveNode {
  if (raw.masterId) {
    const md = masterDefs.get(raw.masterId);
    if (!md) {
      warnOnce(ctx, warnState, "visio.master", `引用的母版不存在：${raw.masterId}`);
      return mergeInstanceNode(raw, undefined, undefined, masterDefs, pageRels, synth, warnState, ctx);
    }
    let base: RawShapeNode | undefined;
    if (raw.masterShape && md.byId.has(raw.masterShape)) base = md.byId.get(raw.masterShape);
    else if (raw.masterShape) {
      if (raw.masterShape !== md.rootShapes[0]?.id) {
        warnOnce(ctx, warnState, "visio.master", `母版形状缺失，回退到母版根形状：${raw.masterShape}`);
      }
    }
    if (!base) base = md.rootShapes[0];
    return mergeInstanceNode(raw, base, md.rels, masterDefs, pageRels, synth, warnState, ctx);
  }
  return mergeInstanceNode(raw, undefined, undefined, masterDefs, pageRels, synth, warnState, ctx);
}

// ---- 运行时链接 ----

function linkRuntimes(
  node: EffectiveNode,
  pageLookup: PageLookup,
  docCtx: DocContext,
  scope: Record<string, SheetRuntime>,
  realMap: Map<string, SheetRuntime>
): void {
  const rt = new SheetRuntime(node.sheet, docCtx, pageLookup, scope);
  node.runtime = rt;
  for (const mid of node.masterIds) scope[mid] = rt;
  if (node.real) {
    scope[node.id] = rt;
    realMap.set(node.id, rt);
    pageLookup.setShapeRuntime?.(node.id, rt);
  }
  for (const ch of node.children) linkRuntimes(ch, pageLookup, docCtx, scope, realMap);
}

// ---- 图层可见性 ----

function isLayerVisible(rt: SheetRuntime, pageSheet: SheetRuntime): boolean {
  const lm = rt.strOpt("LayerMember");
  if (!lm) return true;
  const idxs = lm.match(/\d+/g);
  if (!idxs || idxs.length === 0) return true;
  const layerSections = pageSheet.ownSections("Layer");
  if (layerSections.length === 0) return true;
  let anyVisible = false;
  for (const idStr of idxs) {
    let row: RawRow | undefined;
    for (const sec of layerSections) {
      for (const r of sec.rows) {
        if ((r.ix ?? "") === idStr) {
          row = r;
          break;
        }
      }
      if (row) break;
    }
    if (!row) {
      anyVisible = true;
      continue;
    }
    let visible = true;
    const vis = row.cells["Visible"];
    if (vis && vis.v !== undefined) {
      const t = vis.v.trim().toUpperCase();
      if (t === "0" || t === "FALSE") visible = false;
    }
    if (visible) {
      anyVisible = true;
      break;
    }
  }
  return anyVisible;
}

// ---- 绘制样式 ----

function cellNumVal(cell: RawCell | undefined, fallback: number): number {
  if (!cell) return fallback;
  const v = cell.v;
  if (v === undefined) return fallback;
  const t = v.trim();
  if (!t) return fallback;
  const u = t.toUpperCase();
  if (u === "INH" || u === "THEMED" || u === "NO FORMULA") return fallback;
  const n = parseFloat(t);
  return isFinite(n) ? n : fallback;
}

function buildFill(rt: SheetRuntime): VisioFill | undefined {
  const pattern = rt.num("FillPattern", 1);
  if (pattern === 0) return undefined;
  const gradRows: RawRow[] = [];
  // FillGradient 节在样式表（如 Theme 样式）中常作为模板存在，只有显式启用渐变时才采用
  if (rt.bool("FillGradientEnabled", false)) {
    for (const sec of rt.findSections("FillGradient", "fill")) {
      for (const row of sec.rows) gradRows.push(row);
    }
  }
  if (gradRows.length >= 2) {
    const stops: Array<{ pos: number; color: string }> = [];
    let idx = 0;
    for (const row of gradRows) {
      const color = rt.colorFromCell(row.cells["GradientStopColor"], undefined);
      if (!color) continue;
      const transRaw = cellNumVal(row.cells["GradientStopColorTrans"], 0);
      const trans = transRaw > 1 ? Math.min(1, transRaw / 100) : Math.max(0, Math.min(1, transRaw));
      const posFallback = gradRows.length > 1 ? idx / (gradRows.length - 1) : 0;
      let pos = cellNumVal(row.cells["GradientStopPosition"], posFallback);
      if (pos > 1) pos = pos / 100;
      pos = Math.max(0, Math.min(1, pos));
      stops.push({ pos, color: withAlpha(color, 1 - trans) });
      idx++;
    }
    if (stops.length >= 2) {
      stops.sort((a, b) => a.pos - b.pos);
      const dirStr = rt.str("FillGradientDir", "");
      const kind: "linear" | "radial" = /radial/i.test(dirStr) ? "radial" : "linear";
      const fill: VisioFill = { kind, stops };
      const angVal = rt.getLocalValue("FillGradientAngle");
      let angle: number | undefined;
      if (typeof angVal === "number" && isFinite(angVal)) angle = (angVal * 180) / Math.PI;
      else {
        const dirVal = rt.getLocalValue("FillGradientDir");
        if (typeof dirVal === "number" && isFinite(dirVal)) angle = (dirVal * 180) / Math.PI;
      }
      if (angle !== undefined && isFinite(angle)) fill.angle = angle;
      return fill;
    }
  }
  const color =
    rt.color("FillForegnd", "fill", rt.color("FillBkgnd", "fill", "#FFFFFF")) ?? "#FFFFFF";
  const trans = rt.trans("FillForegndTrans", "fill", 0);
  return { kind: "solid", color: withAlpha(color, 1 - trans) };
}

function buildStroke(rt: SheetRuntime): VisioStroke | undefined {
  const pattern = rt.num("LinePattern", 1);
  if (pattern === 0) return undefined;
  const width = rt.num("LineWeight", 0.0104167) * 96;
  if (!(width > 0)) return undefined;
  const color = rt.color("LineColor", "line", "#000000") ?? "#000000";
  const trans = rt.trans("LineColorTrans", "line", 0);
  const stroke: VisioStroke = { color: withAlpha(color, 1 - trans), width };
  if (pattern > 1) {
    const w = Math.max(1, width);
    switch (Math.round(pattern)) {
      case 2:
        stroke.dash = [4 * w, 3 * w];
        break;
      case 3:
        stroke.dash = [w, 2 * w];
        break;
      case 4:
        stroke.dash = [4 * w, 2 * w, w, 2 * w];
        break;
      case 5:
        stroke.dash = [4 * w, 2 * w, w, 2 * w, w, 2 * w];
        break;
      default:
        stroke.dash = [3 * w, 2 * w];
        break;
    }
  }
  const cap = Math.round(rt.num("LineCap", 0));
  stroke.cap = cap === 1 ? "round" : cap === 2 ? "square" : "butt";
  const beginArrow = Math.round(rt.num("BeginArrow", 0));
  const endArrow = Math.round(rt.num("EndArrow", 0));
  if (beginArrow > 0) {
    stroke.beginArrow = beginArrow;
    stroke.beginArrowSize = Math.max(0, Math.round(rt.num("BeginArrowSize", 0)));
  }
  if (endArrow > 0) {
    stroke.endArrow = endArrow;
    stroke.endArrowSize = Math.max(0, Math.round(rt.num("EndArrowSize", 0)));
  }
  return stroke;
}

function buildShadow(rt: SheetRuntime): VisioShadow | undefined {
  const pattern = rt.num("ShdwPattern", 0);
  if (pattern === 0) return undefined;
  const color = rt.color("ShdwForegnd", "fill", "#000000") ?? "#000000";
  const trans = rt.trans("ShdwForegndTrans", "fill", 0);
  const oxIn = rt.numOpt("ShdwOffsetX") ?? rt.numOpt("ShapeShdwOffsetX") ?? 0.0556;
  const oyIn = rt.numOpt("ShdwOffsetY") ?? rt.numOpt("ShapeShdwOffsetY") ?? -0.0556;
  const shadow: VisioShadow = {
    color: withAlpha(color, 1 - trans),
    offsetX: oxIn * 96,
    offsetY: -oyIn * 96
  };
  const blurIn = rt.numOpt("ShapeShdwBlur");
  if (blurIn !== undefined && blurIn > 0) shadow.blur = blurIn * 96;
  return shadow;
}

// ---- 矩阵 ----

/** 形状是否为一维形状（拥有 BeginX/EndX 自身单元格） */
function is1DShape(rt: SheetRuntime): boolean {
  return rt.hasOwnCell("BeginX") || rt.hasOwnCell("EndX");
}

interface GlueEnds {
  begin?: [number, number];
  end?: [number, number];
}

function shapeLocalMatrix(rt: SheetRuntime, glue?: GlueEnds): Mat {
  const height = rt.num("Height", 0);
  const flipX = rt.bool("FlipX", false);
  const flipY = rt.bool("FlipY", false);
  const hasPin = rt.hasOwnCell("PinX") || rt.hasOwnCell("PinY");
  if (is1DShape(rt)) {
    // 缺少 Pin 缓存，或 Width 与端点距离一致（说明缓存 Angle 可能来自母版残留，如旋转 90° 的模板）时，
    // 用 1D 端点推导位置与朝向；带 Pin 且 Width/Height 已带符号表达方向的连接线沿用标准 Pin/Angle/LocPin 变换
    const bx = glue?.begin ? glue.begin[0] : rt.num("BeginX", NaN);
    const by = glue?.begin ? glue.begin[1] : rt.num("BeginY", NaN);
    const ex = glue?.end ? glue.end[0] : rt.num("EndX", NaN);
    const ey = glue?.end ? glue.end[1] : rt.num("EndY", NaN);
    if (isFinite(bx) && isFinite(by) && isFinite(ex) && isFinite(ey)) {
      const dx = ex - bx;
      const dy = ey - by;
      const len = Math.sqrt(dx * dx + dy * dy);
      if (len > 1e-9) {
        const width = rt.num("Width", NaN);
        const endMatchesWidth =
          !isFinite(width) || Math.abs(len - width) <= Math.max(1e-6, Math.abs(width) * 0.02);
        if (!hasPin || endMatchesWidth) {
          const angle = -Math.atan2(dy, dx);
          const locPinX = rt.numOpt("LocPinX") ?? len / 2;
          const locPinY = rt.numOpt("LocPinY") ?? height / 2;
          return mulAll(
            translate((bx + ex) / 2, (by + ey) / 2),
            rotateCw(angle),
            translate(-locPinX, -locPinY)
          );
        }
      }
    }
  }
  const width = rt.num("Width", 0);
  const pinX = rt.num("PinX", 0);
  const pinY = rt.num("PinY", 0);
  const locPinX = rt.numOpt("LocPinX") ?? width / 2;
  const locPinY = rt.numOpt("LocPinY") ?? height / 2;
  const angle = rt.num("Angle", 0);
  return mulAll(
    translate(pinX, pinY),
    rotateCw(angle),
    scale(flipX ? -1 : 1, flipY ? -1 : 1),
    translate(-locPinX, -locPinY)
  );
}

// ---- 命令发射 ----

interface EmitLimits {
  maxXmlDepth: number;
  maxXmlBytes: number;
  maxCfbEntries: number;
  maxCfbStreamBytes: number;
}

interface EmitEnv {
  ctx: ParseContext;
  warnState: WarnState;
  pageRels: Map<string, Relationship>;
  pageLookup: PageLookup;
  pageHeightIn: number;
  zip: ZipArchive;
  images: Record<string, VisioImageAsset>;
  pathToAsset: Map<string, string>;
  assetCounter: { n: number };
  output: VisioCommand[];
  limits: EmitLimits;
  glueEnds: Map<string, GlueEnds>;
}

function foreignCellNumber(foreign: RawForeignData, name: string, fallback: number): number {
  const c = foreign.cells[name];
  if (!c) return fallback;
  return cellNumVal(c, fallback);
}

function mimeFromTarget(target: string): string | undefined {
  const lower = target.toLowerCase();
  const dot = lower.lastIndexOf(".");
  const ext = dot >= 0 ? lower.slice(dot + 1) : "";
  switch (ext) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "bmp":
      return "image/bmp";
    case "tif":
    case "tiff":
      return "image/tiff";
    case "emf":
      return "image/x-emf";
    case "wmf":
      return "image/x-wmf";
    case "pict":
    case "pct":
      return "image/x-pict";
    case "svg":
      return "image/svg+xml";
    case "webp":
      return "image/webp";
    case "bin":
    case "ole":
      return undefined;
    default:
      return undefined;
  }
}

interface OlePreview {
  mime: string;
  data: Uint8Array;
}

function readU32LE(bytes: Uint8Array, off: number): number {
  return (bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24)) >>> 0;
}

/** 在字节流中查找内嵌的 EMF 记录头（iType=1 且偏移 40 处为 " EMF"）并按 nBytes 截取 */
function findEmfInStream(bytes: Uint8Array): Uint8Array | undefined {
  for (let pos = 40; pos + 4 <= bytes.length; pos++) {
    if (bytes[pos] !== 0x20 || bytes[pos + 1] !== 0x45 || bytes[pos + 2] !== 0x4d || bytes[pos + 3] !== 0x46) {
      continue;
    }
    const start = pos - 40;
    if (start + 52 > bytes.length) continue;
    if (readU32LE(bytes, start) !== 1) continue;
    if (readU32LE(bytes, start + 4) < 88) continue;
    const nBytes = readU32LE(bytes, start + 48);
    const end = nBytes >= 88 && start + nBytes <= bytes.length ? start + nBytes : bytes.length;
    return bytes.slice(start, end);
  }
  return undefined;
}

/** 在字节流中查找 WMF placeable 头魔数 0xD7 0xCD 0xC6 0x9A */
function findWmfInStream(bytes: Uint8Array): Uint8Array | undefined {
  for (let pos = 0; pos + 22 <= bytes.length; pos++) {
    if (bytes[pos] !== 0xd7 || bytes[pos + 1] !== 0xcd || bytes[pos + 2] !== 0xc6 || bytes[pos + 3] !== 0x9a) {
      continue;
    }
    return bytes.slice(pos);
  }
  return undefined;
}

function oleStreamScore(name: string): number {
  const l = name.toLowerCase();
  if (l.indexOf("olepres") >= 0) return 0;
  if (l.indexOf("presentation") >= 0) return 1;
  if (l.indexOf("preview") >= 0) return 2;
  if (l.indexOf("contents") >= 0) return 3;
  if (l.indexOf("package") >= 0) return 4;
  return 5;
}

/** 从 OLE 嵌入对象（CFB）中提取可视预览图：优先 OLE 呈现流中的 EMF/WMF，其次直接内嵌的位图 */
function extractOlePreview(bytes: Uint8Array, limits: EmitLimits): OlePreview | undefined {
  let cfb: CfbReader;
  try {
    cfb = new CfbReader(bytes, {
      maxCfbEntries: limits.maxCfbEntries,
      maxCfbStreamBytes: limits.maxCfbStreamBytes
    });
  } catch {
    return undefined;
  }
  const names = cfb.streamNames().slice().sort((a, b) => {
    const d = oleStreamScore(a) - oleStreamScore(b);
    return d !== 0 ? d : 0;
  });
  const seen = new Set<string>();
  for (const name of names) {
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const entry = cfb.findStream(name);
    if (!entry) continue;
    let stream: Uint8Array;
    try {
      stream = cfb.readEntry(entry);
    } catch (e) {
      if (isOpenLoomFileViewerError(e) && (e.code === "LIMIT_EXCEEDED" || e.code === "ABORTED")) throw e;
      continue;
    }
    if (stream.length === 0) continue;
    const direct = sniffImageMime(stream);
    if (direct) return { mime: direct, data: stream };
    const emf = findEmfInStream(stream);
    if (emf) return { mime: "image/x-emf", data: emf };
    const wmf = findWmfInStream(stream);
    if (wmf) return { mime: "image/x-wmf", data: wmf };
  }
  return undefined;
}

function emitImage(node: EffectiveNode, shapeM: Mat, env: EmitEnv): void {
  const foreign = node.foreign;
  const rt = node.runtime as SheetRuntime;
  if (!foreign) return;
  const relId = foreign.relId;
  if (!relId) {
    warnOnce(env.ctx, env.warnState, "visio.image", "形状包含无法识别的嵌入对象");
    return;
  }
  const rels = node.foreignRels ?? env.pageRels;
  const rel = rels.get(relId);
  if (!rel || rel.targetMode === "External") {
    warnOnce(env.ctx, env.warnState, "visio.image", `嵌入图片关系缺失：${relId}`);
    return;
  }
  const target = rel.target;
  const ext = target.toLowerCase().split(".").pop() ?? "";
  const relType = rel.type.toLowerCase();
  const isOle = ext === "bin" || ext === "ole" || relType.indexOf("oleobject") >= 0;
  let bytes: Uint8Array | undefined;
  try {
    bytes = readZipBytes(env.zip, target);
  } catch (e) {
    if (isOpenLoomFileViewerError(e) && (e.code === "LIMIT_EXCEEDED" || e.code === "ABORTED")) throw e;
    bytes = undefined;
  }
  if (!bytes || bytes.length === 0) {
    warnOnce(env.ctx, env.warnState, "visio.image", `嵌入图片数据缺失：${target}`);
    return;
  }
  let mime: string | null = null;
  if (isOle) {
    const preview = extractOlePreview(bytes, env.limits);
    if (!preview) {
      warnOnce(env.ctx, env.warnState, "visio.ole", "OLE 嵌入对象缺少可渲染的预览图");
      return;
    }
    bytes = preview.data;
    mime = preview.mime;
  } else {
    mime = sniffImageMime(bytes);
    if (!mime) mime = mimeFromTarget(target) ?? null;
    if (mime === "image/x-wmf" && ext === "emf") mime = "image/x-emf";
    if (!mime || mime === "application/octet-stream") {
      warnOnce(env.ctx, env.warnState, "visio.image", `不支持的嵌入图片类型：${ext || "未知"}`);
      return;
    }
  }
  let assetKey = env.pathToAsset.get(target);
  if (!assetKey) {
    assetKey = "img" + ++env.assetCounter.n;
    env.pathToAsset.set(target, assetKey);
    env.images[assetKey] = { mime, data: bytes };
  }
  const widthIn = rt.num("Width", 1);
  const heightIn = rt.num("Height", 1);
  const imgW = foreignCellNumber(foreign, "ImgWidth", widthIn > 0 ? widthIn : 1);
  const imgH = foreignCellNumber(foreign, "ImgHeight", heightIn > 0 ? heightIn : 1);
  const offX = foreignCellNumber(foreign, "ImgOffsetX", 0);
  const offY = foreignCellNumber(foreign, "ImgOffsetY", 0);
  const w = imgW > 0 ? imgW : 1;
  const h = imgH > 0 ? imgH : 1;
  const localPxToShapeIn: Mat = { a: 1 / 96, b: 0, c: 0, d: -1 / 96, e: offX, f: offY + h };
  const m = mul(pageToPx(env.pageHeightIn), mul(shapeM, localPxToShapeIn));
  env.output.push({
    op: "image",
    asset: assetKey,
    matrix: toTuple(m),
    width: w * 96,
    height: h * 96
  });
}

function emitText(node: EffectiveNode, shapeM: Mat, env: EmitEnv): void {
  const rf = node.textRaw;
  if (!rf) return;
  const rt = node.runtime as SheetRuntime;
  const paragraphs = parseShapeText(rt, rf);
  if (!paragraphs || paragraphs.length === 0) return;
  const width = rt.num("Width", 0);
  const height = rt.num("Height", 0);
  const txtW = rt.numOpt("TxtWidth") ?? width;
  const txtH = rt.numOpt("TxtHeight") ?? height;
  if (!(txtW > 0) || !(txtH > 0)) return;
  const tPinX = rt.numOpt("TxtPinX") ?? width / 2;
  const tPinY = rt.numOpt("TxtPinY") ?? height / 2;
  const tLocPinX = rt.numOpt("TxtLocPinX") ?? txtW / 2;
  const tLocPinY = rt.numOpt("TxtLocPinY") ?? txtH / 2;
  const tAngle = rt.num("TxtAngle", 0);
  const localM: Mat = { a: 1 / 96, b: 0, c: 0, d: -1 / 96, e: 0, f: txtH };
  const m = mul(
    pageToPx(env.pageHeightIn),
    mulAll(shapeM, translate(tPinX, tPinY), rotateCw(tAngle), translate(-tLocPinX, -tLocPinY), localM)
  );
  const vaRaw = Math.round(rt.num("VerticalAlign", 0));
  const verticalAlign: VisioTextCommand["verticalAlign"] =
    vaRaw === 1 ? "middle" : vaRaw === 2 ? "bottom" : "top";
  const marginPx = (name: string): number => rt.num(name, 0.0556) * 96;
  const cmd: VisioTextCommand = {
    op: "text",
    matrix: toTuple(m),
    width: txtW * 96,
    height: txtH * 96,
    paragraphs,
    verticalAlign,
    margins: {
      top: marginPx("TopMargin"),
      right: marginPx("RightMargin"),
      bottom: marginPx("BottomMargin"),
      left: marginPx("LeftMargin")
    }
  };
  // 文本背景色：TextBkgnd 为 0 或缺失表示无背景
  const bkgndVal = rt.getLocalValue("TextBkgnd");
  if (bkgndVal !== undefined && !(typeof bkgndVal === "number" && bkgndVal === 0)) {
    const bkgndColor = rt.color("TextBkgnd", "text", undefined);
    if (bkgndColor) {
      const bkgndTrans = rt.trans("TextBkgndTrans", "text", 0);
      cmd.background = withAlpha(bkgndColor, 1 - bkgndTrans);
    }
  }
  env.output.push(cmd);
}

function emitNode(node: EffectiveNode, parentM: Mat, env: EmitEnv): void {
  const rt = node.runtime;
  if (!rt) return;
  if (!isLayerVisible(rt, env.pageLookup.pageSheet)) return;
  const glue = env.glueEnds.get(node.id);
  const shapeM = glue ? shapeLocalMatrix(rt, glue) : mul(parentM, shapeLocalMatrix(rt));
  const pxM = mul(pageToPx(env.pageHeightIn), shapeM);

  const fill = buildFill(rt);
  const stroke = buildStroke(rt);
  const shadow = buildShadow(rt);
  const fillRule: "nonzero" | "evenodd" = rt.num("FillRule", 0) === 1 ? "evenodd" : "nonzero";

  const geo = buildGeometrySections(rt);
  let shadowAttached = false;
  for (const sec of geo) {
    for (const ap of sec.approximations) {
      warnOnce(env.ctx, env.warnState, "visio.geometry", `曲线几何行以近似方式渲染：${ap}`);
    }
    if (sec.noShow) continue;
    if (sec.cmds.length === 0) continue;
    const secFill = sec.noFill ? undefined : fill;
    const secStroke = sec.noLine ? undefined : stroke;
    if (!secFill && !secStroke) continue;
    const cmds = transformCmds(sec.cmds, pxM);
    const cmd: VisioPathCommand = { op: "path", cmds, fillRule };
    if (secFill) cmd.fill = secFill;
    if (secStroke) cmd.stroke = secStroke;
    if (shadow && !shadowAttached) {
      cmd.shadow = shadow;
      shadowAttached = true;
    }
    env.output.push(cmd);
  }

  if (node.foreign) emitImage(node, shapeM, env);
  if (node.textRaw) emitText(node, shapeM, env);

  for (const ch of node.children) emitNode(ch, shapeM, env);
}

// ---- 页面/母版部件读取 ----

function parsePageEntries(
  root: XmlElement,
  pagesPart: string,
  rels: Map<string, Relationship>
): PageEntry[] {
  const out: PageEntry[] = [];
  const pageEls = root.findAll("Page");
  for (let i = 0; i < pageEls.length; i++) {
    const el = pageEls[i];
    const id = el.attr("ID") ?? String(i + 1);
    const name = el.attr("NameU") ?? el.attr("Name") ?? "";
    const background = (el.attr("Background") ?? "").trim() === "1";
    const backPage = el.attr("BackPage");
    const psEl = el.find("PageSheet");
    const pageSheet = psEl ? parseRawSheet(psEl) : { cells: {}, sections: [] };
    let part: string | undefined;
    const relEl = el.find("Rel");
    if (relEl) {
      const rid = relEl.attrLocal("id");
      if (rid) part = rels.get(rid)?.target;
    }
    if (!part) {
      const guess = `visio/pages/page${i + 1}.xml`;
      part = guess;
    }
    const scale = parsePositiveAttr(el.attr("ViewScale"));
    const cx = parseFiniteAttr(el.attr("ViewCenterX"));
    const cy = parseFiniteAttr(el.attr("ViewCenterY"));
    const view =
      scale !== undefined || (cx !== undefined && cy !== undefined)
        ? { scale, cx, cy }
        : undefined;
    out.push({ id, name, background, backPage, pageSheet, part, view });
  }
  return out;
}

interface DrawingWindowView extends PageViewAttrs {
  pageId?: string;
}

/** 读取 visio/windows.xml 中绘图窗口保存的视图状态（活动页、缩放、视口中心） */
function readDrawingWindow(
  zip: ZipArchive,
  docRels: Map<string, Relationship>,
  limits: { maxXmlDepth: number; maxXmlBytes: number }
): DrawingWindowView | undefined {
  let part = relsByType(docRels, "/windows")?.target;
  if (!part && zipHas(zip, "visio/windows.xml")) part = "visio/windows.xml";
  if (!part || !zipHas(zip, part)) return undefined;
  let root: XmlElement | undefined;
  try {
    root = readRoot(zip, part, limits, true);
  } catch {
    return undefined;
  }
  if (!root) return undefined;
  for (const w of root.findAll("Window")) {
    const type = (w.attr("WindowType") ?? "").trim();
    if (type && type !== "Drawing") continue;
    const scale = parsePositiveAttr(w.attr("ViewScale"));
    const cx = parseFiniteAttr(w.attr("ViewCenterX"));
    const cy = parseFiniteAttr(w.attr("ViewCenterY"));
    const pageId = w.attr("Page");
    if (scale !== undefined || (cx !== undefined && cy !== undefined) || pageId) {
      return { pageId, scale, cx, cy };
    }
  }
  return undefined;
}

function readMasterDefs(
  zip: ZipArchive,
  docRels: Map<string, Relationship>,
  limits: { maxXmlDepth: number; maxXmlBytes: number },
  ctx: ParseContext,
  warnState: WarnState
): Map<string, MasterDef> {
  const out = new Map<string, MasterDef>();
  let mastersPart = relsByType(docRels, "/masters")?.target;
  if (!mastersPart && zipHas(zip, "visio/masters/masters.xml")) {
    mastersPart = "visio/masters/masters.xml";
  }
  if (!mastersPart || !zipHas(zip, mastersPart)) return out;
  let root: XmlElement | undefined;
  try {
    root = readRoot(zip, mastersPart, limits, true);
  } catch {
    warnOnce(ctx, warnState, "visio.master", "母版定义解析失败");
    return out;
  }
  if (!root) return out;
  const rels = readRels(zip, mastersPart, limits);
  for (const mEl of root.findAll("Master")) {
    const id = mEl.attr("ID");
    if (!id) continue;
    let part: string | undefined;
    const relEl = mEl.find("Rel");
    if (relEl) {
      const rid = relEl.attrLocal("id");
      if (rid) part = rels.get(rid)?.target;
    }
    if (!part || !zipHas(zip, part)) {
      warnOnce(ctx, warnState, "visio.master", `母版内容缺失：${id}`);
      continue;
    }
    try {
      const xml = readZipText(zip, part) ?? "";
      const texts = extractShapeTexts(xml);
      const mRoot = parseXml(new TextEncoder().encode(xml), {
        maxDepth: limits.maxXmlDepth,
        maxBytes: limits.maxXmlBytes
      });
      const contents = mRoot.find("MasterContents") ?? mRoot;
      const shapesEl =
        contents.find("Shapes") ??
        (mRoot.local === "Shapes" ? mRoot : mRoot.findAll("Shapes")[0]);
      if (!shapesEl) continue;
      const rootShapes = parseShapeElements(shapesEl, texts);
      const byId = new Map<string, RawShapeNode>();
      collectMasterShapes(rootShapes, byId);
      const mRels = readRels(zip, part, limits);
      if (rootShapes.length > 0) {
        out.set(id, { id, rootShapes, byId, rels: mRels });
      }
    } catch (e) {
      if (isOpenLoomFileViewerError(e) && (e.code === "LIMIT_EXCEEDED" || e.code === "ABORTED")) throw e;
      warnOnce(ctx, warnState, "visio.master", `母版内容损坏：${id}`);
    }
  }
  return out;
}

function findDocText(root: XmlElement, local: string): string | undefined {
  let found: string | undefined;
  const walk = (el: XmlElement): void => {
    if (found !== undefined) return;
    if (el.local === local) {
      const t = (el.text ?? "").trim();
      if (t) {
        found = t;
        return;
      }
    }
    for (const c of el.children) walk(c);
  };
  walk(root);
  return found;
}

// ---- 页面命令构建 ----

interface PageBuildContext {
  zip: ZipArchive;
  ctx: ParseContext;
  warnState: WarnState;
  limits: EmitLimits;
  docCtx: DocContext;
  pageRels: Map<string, Relationship>;
  masters: Map<string, MasterDef>;
  images: Record<string, VisioImageAsset>;
  pathToAsset: Map<string, string>;
  assetCounter: { n: number };
  synth: { seq: number };
}

function buildPageLookup(entry: PageEntry, docCtx: DocContext): PageLookup {
  const shapeMap = new Map<string, SheetRuntime>();
  const lookup: PageLookup = {
    getShapeRuntime(id: string): SheetRuntime | undefined {
      return shapeMap.get(id);
    },
    setShapeRuntime(id: string, rt: SheetRuntime): void {
      shapeMap.set(id, rt);
    },
    pageSheet: undefined as unknown as SheetRuntime,
    doc: docCtx
  };
  const pageSheetRt = new SheetRuntime(entry.pageSheet, docCtx, lookup, undefined);
  lookup.pageSheet = pageSheetRt;
  return lookup;
}

interface ConnectRef {
  fromSheet: string;
  fromEnd: "begin" | "end";
  toSheet: string;
  toCell: string;
}

/** 读取页面 <Connects> 下的 Connect 元素 */
function parseConnects(root: XmlElement): ConnectRef[] {
  const out: ConnectRef[] = [];
  const walk = (el: XmlElement): void => {
    if (el.local === "Connect") {
      const fromSheet = el.attr("FromSheet");
      const toSheet = el.attr("ToSheet");
      const fromCell = (el.attr("FromCell") ?? "").trim().toUpperCase();
      const toCell = (el.attr("ToCell") ?? "").trim();
      if (fromSheet && toSheet) {
        let fromEnd: "begin" | "end" | undefined;
        if (fromCell.indexOf("BEGIN") === 0) fromEnd = "begin";
        else if (fromCell.indexOf("END") === 0) fromEnd = "end";
        if (fromEnd) out.push({ fromSheet, fromEnd, toSheet, toCell });
      }
      return;
    }
    for (const c of el.children) walk(c);
  };
  walk(root);
  return out;
}

/** 按当前 glue 结果计算所有真实形状的页面坐标矩阵（英寸，y 向上） */
function computePlacementMap(trees: EffectiveNode[], glueEnds: Map<string, GlueEnds>): Map<string, Mat> {
  const map = new Map<string, Mat>();
  const walk = (node: EffectiveNode, parentM: Mat): void => {
    const rt = node.runtime;
    if (!rt) return;
    const g = glueEnds.get(node.id);
    const m = g ? shapeLocalMatrix(rt, g) : mul(parentM, shapeLocalMatrix(rt));
    if (node.real && node.id) map.set(node.id, m);
    for (const ch of node.children) walk(ch, m);
  };
  for (const t of trees) walk(t, IDENTITY);
  return map;
}

/** 解析 1D 连接线对目标形状连接点的 glue，得到需要覆盖的 begin/end 页面坐标（英寸） */
function resolveGlue(
  connects: ConnectRef[],
  trees: EffectiveNode[],
  realMap: Map<string, SheetRuntime>
): Map<string, GlueEnds> {
  let glue = new Map<string, GlueEnds>();
  if (connects.length === 0) return glue;
  // 两轮迭代：目标形状本身也可能被 glue，先算初值再回代
  for (let pass = 0; pass < 2; pass++) {
    const placements = computePlacementMap(trees, glue);
    const next = new Map<string, GlueEnds>();
    for (const c of connects) {
      const targetRt = realMap.get(c.toSheet);
      const targetM = placements.get(c.toSheet);
      if (!targetRt || !targetM) continue;
      let local: [number, number] | undefined;
      const m = /^(?:Connections\.)?([XY])(\d+)$/i.exec(c.toCell);
      // 仅 Connections.Xn/Yn 是明确连接点；ToCell=PinX 等动态粘附沿用连接线自身缓存的端点
      if (m) local = targetRt.connectionPoint(m[2]);
      if (!local) continue;
      const [px, py] = applyPoint(targetM, local[0], local[1]);
      let entry = next.get(c.fromSheet);
      if (!entry) {
        entry = {};
        next.set(c.fromSheet, entry);
      }
      entry[c.fromEnd] = [px, py];
    }
    glue = next;
  }
  return glue;
}

function buildPageCommands(
  entry: PageEntry,
  targetHeightIn: number,
  pctx: PageBuildContext,
  lookupOverride?: PageLookup
): { commands: VisioCommand[]; lookup: PageLookup } {
  const lookup = lookupOverride ?? buildPageLookup(entry, pctx.docCtx);
  const commands: VisioCommand[] = [];
  const part = entry.part;
  if (!part || !zipHas(pctx.zip, part)) {
    warnOnce(pctx.ctx, pctx.warnState, "visio.page", `页面内容缺失：${entry.name || entry.id}`);
    return { commands, lookup };
  }
  let xmlText: string;
  try {
    xmlText = readZipText(pctx.zip, part) ?? "";
  } catch (e) {
    if (isOpenLoomFileViewerError(e) && (e.code === "LIMIT_EXCEEDED" || e.code === "ABORTED")) throw e;
    warnOnce(pctx.ctx, pctx.warnState, "visio.page", `页面内容读取失败：${entry.name || entry.id}`);
    return { commands, lookup };
  }
  let root: XmlElement;
  try {
    root = parseXml(new TextEncoder().encode(xmlText), {
      maxDepth: pctx.limits.maxXmlDepth,
      maxBytes: pctx.limits.maxXmlBytes
    });
  } catch (e) {
    if (isOpenLoomFileViewerError(e) && (e.code === "LIMIT_EXCEEDED" || e.code === "ABORTED")) throw e;
    warnOnce(pctx.ctx, pctx.warnState, "visio.page", `页面内容损坏：${entry.name || entry.id}`);
    return { commands, lookup };
  }
  const texts = extractShapeTexts(xmlText);
  const shapesEl =
    root.find("Shapes") ?? (root.local === "Shapes" ? root : root.findAll("Shapes")[0]);
  if (!shapesEl) return { commands, lookup };
  // 页面内嵌图片等关系位于 visio/pages/_rels/pageN.xml.rels
  const pageRels = readRels(pctx.zip, part, pctx.limits);
  const rawTop = parseShapeElements(shapesEl, texts);
  const trees: EffectiveNode[] = [];
  for (const raw of rawTop) {
    trees.push(buildInstanceNode(raw, pctx.masters, pageRels, pctx.synth, pctx.warnState, pctx.ctx));
  }
  const realMap = new Map<string, SheetRuntime>();
  for (const tree of trees) {
    const scope: Record<string, SheetRuntime> = {};
    linkRuntimes(tree, lookup, pctx.docCtx, scope, realMap);
  }
  const glueEnds = resolveGlue(parseConnects(root), trees, realMap);
  const env: EmitEnv = {
    ctx: pctx.ctx,
    warnState: pctx.warnState,
    pageRels,
    pageLookup: lookup,
    pageHeightIn: targetHeightIn,
    zip: pctx.zip,
    images: pctx.images,
    pathToAsset: pctx.pathToAsset,
    assetCounter: pctx.assetCounter,
    output: commands,
    limits: pctx.limits,
    glueEnds
  };
  for (const tree of trees) {
    emitNode(tree, IDENTITY, env);
  }
  return { commands, lookup };
}

export interface VsdxParseDeps {
  zip: ZipArchive;
  ctx: ParseContext;
  format: string;
}

/** 解析 vsdx/vsdm/vssx/vssm/vstx/vstm 文档 */
export async function parseVsdx(deps: VsdxParseDeps): Promise<VisioDoc> {
  const { zip, ctx, format } = deps;
  ctx.throwIfAborted();
  const limits: EmitLimits = {
    maxXmlDepth: ctx.limits.maxXmlDepth,
    maxXmlBytes: ctx.limits.maxXmlBytes,
    maxCfbEntries: ctx.limits.maxCfbEntries,
    maxCfbStreamBytes: ctx.limits.maxCfbStreamBytes
  };
  const warnState: WarnState = { seen: new Set() };

  if (!zipHas(zip, "visio/document.xml")) {
    throw new OpenLoomFileViewerError("CORRUPT", "缺少 visio/document.xml，文件可能已损坏");
  }
  let docRoot: XmlElement | undefined;
  try {
    docRoot = readRoot(zip, "visio/document.xml", limits, false);
  } catch (e) {
    xmlReadError(e, "visio/document.xml");
  }
  if (!docRoot) {
    throw new OpenLoomFileViewerError("CORRUPT", "visio/document.xml 内容为空");
  }

  const docRels = readRels(zip, "visio/document.xml", limits);

  // 主题配色
  let theme: ReturnType<typeof parseThemeXml> | undefined;
  const themeRel = relsByType(docRels, "/theme");
  let themePart = themeRel?.target;
  if (!themePart && zipHas(zip, "visio/theme/theme1.xml")) themePart = "visio/theme/theme1.xml";
  if (themePart && zipHas(zip, themePart)) {
    try {
      const themeRoot = readRoot(zip, themePart, limits, true);
      theme = parseThemeXml(themeRoot);
      if (!theme) warnOnce(ctx, warnState, "visio.theme", "主题配色解析失败，已使用默认配色");
    } catch (e) {
      if (isOpenLoomFileViewerError(e) && (e.code === "LIMIT_EXCEEDED" || e.code === "ABORTED")) throw e;
      warnOnce(ctx, warnState, "visio.theme", "主题配色解析失败，已使用默认配色");
    }
  }

  const docMeta: DocStyles = parseDocumentMeta(docRoot, theme);
  const docCtx: DocContext = {
    styles: docMeta.styles,
    defaultLineStyle: docMeta.defaultLineStyle,
    defaultFillStyle: docMeta.defaultFillStyle,
    defaultTextStyle: docMeta.defaultTextStyle,
    palette: docMeta.palette,
    theme: docMeta.theme,
    docSheet: docMeta.docSheet,
    faceNames: docMeta.faceNames
  };
  docCtx.docSheetRuntime = new SheetRuntime(docMeta.docSheet, docCtx, undefined, undefined);

  // 文档属性
  let title: string | undefined;
  let creator: string | undefined;
  const coreText = readZipText(zip, "docProps/core.xml");
  if (coreText) {
    try {
      const coreRoot = parseXml(new TextEncoder().encode(coreText), {
        maxDepth: limits.maxXmlDepth,
        maxBytes: limits.maxXmlBytes
      });
      title = findDocText(coreRoot, "title");
      creator = findDocText(coreRoot, "creator");
    } catch {
      /* 文档属性解析失败不影响预览 */
    }
  }

  // 母版
  const masters = readMasterDefs(zip, docRels, limits, ctx, warnState);

  // 页面
  let pagesPart = relsByType(docRels, "/pages")?.target;
  if (!pagesPart && zipHas(zip, "visio/pages/pages.xml")) pagesPart = "visio/pages/pages.xml";
  if (!pagesPart || !zipHas(zip, pagesPart)) {
    throw new OpenLoomFileViewerError("CORRUPT", "Visio 文档缺少页面定义");
  }
  let pagesRoot: XmlElement | undefined;
  try {
    pagesRoot = readRoot(zip, pagesPart, limits, false);
  } catch (e) {
    xmlReadError(e, pagesPart);
  }
  if (!pagesRoot) throw new OpenLoomFileViewerError("CORRUPT", "页面定义内容为空");
  const pageRels = readRels(zip, pagesPart, limits);
  const entries = parsePageEntries(pagesRoot, pagesPart, pageRels);
  if (entries.length === 0) {
    throw new OpenLoomFileViewerError("CORRUPT", "Visio 文档不包含任何页面");
  }
  const backgrounds = new Map<string, PageEntry>();
  for (const e of entries) if (e.background) backgrounds.set(e.id, e);
  let visible = entries.filter(e => !e.background);
  if (visible.length === 0) visible = entries;

  const images: Record<string, VisioImageAsset> = {};
  const pathToAsset = new Map<string, string>();
  const pages: VisioPage[] = [];
  const synth = { seq: 0 };

  const windowView = readDrawingWindow(zip, docRels, limits);
  const activeEntryId = windowView?.pageId ?? docRoot.find("DocumentSettings")?.attr("TopPage");
  let activeIndex = 0;
  if (activeEntryId) {
    const idx = visible.findIndex(e => e.id === activeEntryId);
    if (idx >= 0) activeIndex = idx;
  }
  let initialView: VisioInitialView | undefined;

  for (let i = 0; i < visible.length; i++) {
    ctx.throwIfAborted();
    const entry = visible[i];
    const pageLookup = buildPageLookup(entry, docCtx);
    const pageSheetRt = pageLookup.pageSheet;
    const widthIn = pageSheetRt.num("PageWidth", 8.5) || 8.5;
    const heightIn = pageSheetRt.num("PageHeight", 11) || 11;
    const bgColor = pageSheetRt.color("PageColor", undefined, "#FFFFFF") ?? "#FFFFFF";

    const pctx: PageBuildContext = {
      zip,
      ctx,
      warnState,
      limits,
      docCtx,
      pageRels,
      masters,
      images,
      pathToAsset,
      assetCounter: { n: 0 },
      synth
    };
    // 保持资源计数器跨页递增
    const assetCounter = { n: Object.keys(images).length };
    pctx.assetCounter = assetCounter;

    const commands: VisioCommand[] = [];
    if (entry.backPage) {
      const bg = backgrounds.get(entry.backPage);
      if (bg) {
        const bgResult = buildPageCommands(bg, heightIn, pctx);
        for (const c of bgResult.commands) commands.push(c);
      }
    }
    const fgResult = buildPageCommands(entry, heightIn, pctx, pageLookup);
    for (const c of fgResult.commands) commands.push(c);

    pages.push({
      id: entry.id || String(i + 1),
      name: entry.name || `页面 ${i + 1}`,
      width: Math.max(1, widthIn * 96),
      height: Math.max(1, heightIn * 96),
      background: bgColor,
      commands,
      isBackground: false
    });
    if (i === activeIndex) {
      const entryView = entry.view;
      const zoom = windowView?.scale ?? entryView?.scale;
      const cx = windowView?.cx ?? entryView?.cx;
      const cy = windowView?.cy ?? entryView?.cy;
      if (zoom !== undefined || (cx !== undefined && cy !== undefined)) {
        const view: VisioInitialView = { pageIndex: i };
        if (zoom !== undefined) view.zoom = zoom;
        // ViewCenter 以页面左下角为原点、Y 向上；超出页面范围视为不可信，忽略视口中心
        if (cx !== undefined && cy !== undefined && cx >= 0 && cy >= 0 && cx <= widthIn && cy <= heightIn) {
          view.centerX = cx * 96;
          view.centerY = (heightIn - cy) * 96;
        }
        if (view.zoom !== undefined || view.centerX !== undefined) initialView = view;
      }
    }
    ctx.progress((i + 1) / visible.length, `正在解析 Visio 页面 ${i + 1}/${visible.length}`);
  }

  return {
    format,
    pageCount: pages.length,
    pages,
    images,
    title,
    creator,
    ...(initialView ? { initialView } : {})
  };
}
