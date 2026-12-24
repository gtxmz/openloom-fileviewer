/** Visio ShapeSheet 模型：原始 XML 提取、文档级样式/调色板与运行时求值继承 */
import type { XmlElement } from "@open-loom.com/fileviewer-core";
import { evalFormula, type FormulaEnv, type FormulaValue } from "./formula";
import {
  DEFAULT_THEME_COLORS,
  parseColorValue,
  parseTransparency,
  standardPalette,
  themeColorByIndex,
  type ColorResolveContext,
  type Palette,
  type ThemeColors
} from "./color";

export interface RawCell {
  v?: string;
  f?: string;
  u?: string;
}

export interface RawRow {
  t?: string;
  ix?: string;
  name?: string;
  del?: boolean;
  cells: Record<string, RawCell>;
}

export interface RawSection {
  n: string;
  ix?: string;
  cells: Record<string, RawCell>;
  rows: RawRow[];
}

export interface RawSheet {
  cells: Record<string, RawCell>;
  sections: RawSection[];
  lineStyle?: number;
  fillStyle?: number;
  textStyle?: number;
}

function parseCellEl(el: XmlElement): RawCell {
  return {
    v: el.attr("V"),
    f: el.attr("F"),
    u: el.attr("U")
  };
}

function parseIntAttr(el: XmlElement, name: string): number | undefined {
  const v = el.attr(name);
  if (v === undefined) return undefined;
  const n = parseInt(v, 10);
  return isFinite(n) ? n : undefined;
}

export function parseRawSheet(el: XmlElement): RawSheet {
  const out: RawSheet = { cells: {}, sections: [] };
  const ls = parseIntAttr(el, "LineStyle");
  const fs = parseIntAttr(el, "FillStyle");
  const ts = parseIntAttr(el, "TextStyle");
  if (ls !== undefined) out.lineStyle = ls;
  if (fs !== undefined) out.fillStyle = fs;
  if (ts !== undefined) out.textStyle = ts;
  for (const child of el.children) {
    if (child.local === "Cell") {
      const n = child.attr("N");
      if (n) out.cells[n] = parseCellEl(child);
    } else if (child.local === "Section") {
      const sec: RawSection = {
        n: child.attr("N") ?? "",
        ix: child.attr("IX"),
        cells: {},
        rows: []
      };
      for (const sc of child.children) {
        if (sc.local === "Cell") {
          const n = sc.attr("N");
          if (n) sec.cells[n] = parseCellEl(sc);
        } else if (sc.local === "Row") {
          const row: RawRow = {
            t: sc.attr("T"),
            ix: sc.attr("IX"),
            name: sc.attr("N"),
            cells: {}
          };
          if ((sc.attr("Del") ?? "").trim() === "1") row.del = true;
          for (const rc of sc.children) {
            if (rc.local === "Cell") {
              const n = rc.attr("N");
              if (n) row.cells[n] = parseCellEl(rc);
            }
          }
          sec.rows.push(row);
        }
      }
      out.sections.push(sec);
    }
  }
  return out;
}

export interface RawForeignData {
  relId?: string;
  cells: Record<string, RawCell>;
}

export interface RawShapeNode {
  id: string;
  type: string;
  name?: string;
  masterId?: string;
  masterShape?: string;
  sheet: RawSheet;
  children: RawShapeNode[];
  textRaw?: string;
  foreign?: RawForeignData;
}

function parseForeignData(el: XmlElement): RawForeignData {
  const out: RawForeignData = { cells: {} };
  const attrRel = el.attr("Rel") ?? el.attr("r:Rel") ?? el.attrLocal("Rel");
  if (attrRel) out.relId = attrRel;
  for (const child of el.children) {
    if (child.local === "Rel") {
      const id = child.attrLocal("id") ?? child.attr("r:id") ?? child.attr("id");
      if (id) out.relId = id;
    } else if (child.local === "Cell") {
      const n = child.attr("N");
      if (n) out.cells[n] = parseCellEl(child);
    } else if (child.local === "Section") {
      const sec = parseRawSheet(el);
      for (const s of sec.sections) {
        if (s.n === (child.attr("N") ?? "")) {
          for (const k of Object.keys(s.cells)) out.cells[k] = s.cells[k];
          for (const r of s.rows) {
            for (const k of Object.keys(r.cells)) out.cells[k] = r.cells[k];
          }
        }
      }
    }
  }
  return out;
}

export function parseShapeElements(parent: XmlElement, textMap: Map<string, string>): RawShapeNode[] {
  const out: RawShapeNode[] = [];
  for (const child of parent.children) {
    if (child.local === "Shape") out.push(parseShapeElement(child, textMap));
  }
  return out;
}

export function parseShapeElement(el: XmlElement, textMap: Map<string, string>): RawShapeNode {
  const id = (el.attr("ID") ?? "").trim();
  const node: RawShapeNode = {
    id,
    type: (el.attr("Type") ?? "Shape").trim() || "Shape",
    name: el.attr("NameU") ?? el.attr("Name"),
    masterId: el.attr("Master"),
    masterShape: el.attr("MasterShape"),
    sheet: parseRawSheet(el),
    children: [],
    textRaw: textMap.get(id)
  };
  for (const child of el.children) {
    if (child.local === "Shapes") {
      node.children = parseShapeElements(child, textMap);
    } else if (child.local === "ForeignData") {
      node.foreign = parseForeignData(child);
    }
  }
  return node;
}

export interface StyleSheetDef extends RawSheet {
  id: number;
  name?: string;
}

export interface DocStyles {
  styles: Record<number, StyleSheetDef>;
  defaultLineStyle?: number;
  defaultFillStyle?: number;
  defaultTextStyle?: number;
  palette: Palette;
  theme: ThemeColors;
  docSheet: RawSheet;
  faceNames: string[];
}

export function parseDocumentMeta(root: XmlElement, theme?: ThemeColors): DocStyles {
  const styles: Record<number, StyleSheetDef> = {};
  const palette: Palette = standardPalette();
  const themeColors = theme ?? DEFAULT_THEME_COLORS;
  const colorCtx: ColorResolveContext = { palette, theme: themeColors };

  for (const colorsEl of root.findAll("Colors")) {
    for (const entry of colorsEl.children) {
      if (entry.local !== "ColorEntry") continue;
      const ixRaw = entry.attr("IX");
      const rgb = entry.attr("RGB");
      if (ixRaw === undefined || !rgb) continue;
      const ix = parseInt(ixRaw, 10);
      if (!isFinite(ix)) continue;
      const resolved = parseColorValue(rgb, colorCtx);
      if (resolved) palette[ix] = resolved;
    }
  }

  for (const sheetsEl of root.findAll("StyleSheets")) {
    for (const ss of sheetsEl.children) {
      if (ss.local !== "StyleSheet") continue;
      const id = parseIntAttr(ss, "ID");
      if (id === undefined) continue;
      const sheet = parseRawSheet(ss) as StyleSheetDef;
      sheet.id = id;
      sheet.name = ss.attr("NameU") ?? ss.attr("Name");
      styles[id] = sheet;
    }
  }

  let defaultLineStyle: number | undefined;
  let defaultFillStyle: number | undefined;
  let defaultTextStyle: number | undefined;
  const settings = root.find("DocumentSettings") ?? root.findAll("DocumentSettings")[0];
  if (settings) {
    for (const c of settings.children) {
      if (c.local !== "Cell") continue;
      const n = c.attr("N");
      const v = c.attr("V");
      if (!n || v === undefined) continue;
      const num = parseInt(v, 10);
      if (!isFinite(num)) continue;
      if (n === "DefaultLineStyle") defaultLineStyle = num;
      else if (n === "DefaultFillStyle") defaultFillStyle = num;
      else if (n === "DefaultTextStyle") defaultTextStyle = num;
    }
  }

  let docSheet: RawSheet = { cells: {}, sections: [] };
  const ds = root.find("DocumentSheet") ?? root.findAll("DocumentSheet")[0];
  if (ds) docSheet = parseRawSheet(ds);

  const faceNames: string[] = [];
  const faces = root.find("FaceNames") ?? root.findAll("FaceNames")[0];
  if (faces) {
    for (const fn of faces.children) {
      if (fn.local !== "FaceName") continue;
      const n = fn.attr("NameU") ?? fn.attr("Name") ?? "";
      faceNames.push(n);
    }
  }

  return {
    styles,
    defaultLineStyle,
    defaultFillStyle,
    defaultTextStyle,
    palette,
    theme: themeColors,
    docSheet,
    faceNames
  };
}

const LINE_CELLS = new Set<string>([
  "LineWeight",
  "LineColor",
  "LineColorTrans",
  "LinePattern",
  "LineCap",
  "BeginArrow",
  "EndArrow",
  "BeginArrowSize",
  "EndArrowSize",
  "CompoundType",
  "Rounding",
  "QuickStyleLineColor",
  "QuickStyleLineMatrix",
  "LineGradientDir",
  "LineGradientAngle",
  "LineGradientEnabled"
]);

const FILL_CELLS = new Set<string>([
  "FillForegnd",
  "FillForegndTrans",
  "FillBkgnd",
  "FillBkgndTrans",
  "FillPattern",
  "ShdwForegnd",
  "ShdwForegndTrans",
  "ShdwPattern",
  "ShdwOffsetX",
  "ShdwOffsetY",
  "ShapeShdwType",
  "ShapeShdwOffsetX",
  "ShapeShdwOffsetY",
  "ShapeShdwObliqueAngle",
  "ShapeShdwScaleFactor",
  "ShapeShdwBlur",
  "ShapeShdwShow",
  "QuickStyleFillColor",
  "QuickStyleFillMatrix",
  "QuickStyleShadowColor",
  "QuickStyleEffectsMatrix",
  "FillGradientEnabled",
  "FillGradientDir",
  "FillGradientAngle",
  "RotateGradientWithShape",
  "UseGroupGradient"
]);

const TEXT_CELLS = new Set<string>([
  "VerticalAlign",
  "LeftMargin",
  "RightMargin",
  "TopMargin",
  "BottomMargin",
  "DefaultTabStop",
  "TextDirection",
  "TextBkgnd",
  "TextBkgndTrans",
  "HideText",
  "QuickStyleFontColor",
  "QuickStyleFontMatrix",
  "TxtPinX",
  "TxtPinY",
  "TxtWidth",
  "TxtHeight",
  "TxtLocPinX",
  "TxtLocPinY",
  "TxtAngle"
]);

function categoryOf(name: string): "line" | "fill" | "text" | undefined {
  if (LINE_CELLS.has(name)) return "line";
  if (FILL_CELLS.has(name)) return "fill";
  if (TEXT_CELLS.has(name)) return "text";
  return undefined;
}

function isPlaceholderText(s: string | undefined): boolean {
  if (s === undefined) return true;
  const t = s.trim();
  if (!t) return true;
  const u = t.toUpperCase();
  return u === "INH" || u === "THEMED" || u === "NO FORMULA";
}

function isUsableCell(cell: RawCell | undefined): boolean {
  if (!cell) return false;
  if (!isPlaceholderText(cell.v)) return true;
  const f = cell.f?.trim() ?? "";
  if (!f || isPlaceholderText(f)) return false;
  // V='Themed' + THEMEVAL(...) 是样式表的主题占位，没有缓存值时不可直接采用，应继续沿样式链继承
  const u = f.toUpperCase();
  if (u.indexOf("THEMEVAL(") === 0 && u.lastIndexOf(")") === u.length - 1) return false;
  return true;
}

function parseLiteralValue(v: string | undefined): FormulaValue | undefined {
  if (v === undefined) return undefined;
  const t = v.trim();
  if (!t) return undefined;
  const u = t.toUpperCase();
  if (u === "INH" || u === "THEMED" || u === "NO FORMULA") return undefined;
  if (t.endsWith("%")) {
    const n = parseFloat(t.slice(0, -1));
    if (isFinite(n)) return n / 100;
  }
  if (/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*[A-Za-z]*$/.test(t)) {
    const n = parseFloat(t);
    if (isFinite(n)) return n;
  }
  return t;
}

export interface PageLookup {
  getShapeRuntime(id: string): SheetRuntime | undefined;
  pageSheet: SheetRuntime;
  doc: DocContext;
}

export interface DocContext {
  styles: Record<number, StyleSheetDef>;
  defaultLineStyle?: number;
  defaultFillStyle?: number;
  defaultTextStyle?: number;
  palette: Palette;
  theme: ThemeColors;
  docSheet: RawSheet;
  docSheetRuntime?: SheetRuntime;
  faceNames: string[];
  root?: PageLookup;
}

/** 形状运行时：合并后的本地单元格 + 样式表继承 + 公式求值 + 跨表引用 */
export class SheetRuntime {
  private cache = new Map<string, FormulaValue | undefined>();
  private evaluating = new Set<string>();
  private depth = 0;
  private env: FormulaEnv;

  constructor(
    public readonly own: RawSheet,
    public readonly doc: DocContext,
    public readonly page?: PageLookup,
    public readonly instanceScope?: Record<string, SheetRuntime>
  ) {
    this.env = {
      ref: (sheet, cell) => this.evalRef(sheet, cell),
      local: name => this.getLocalValue(name)
    };
  }

  private styleIdFor(cat: "line" | "fill" | "text"): number | undefined {
    if (cat === "line") return this.own.lineStyle ?? this.doc.defaultLineStyle;
    if (cat === "fill") return this.own.fillStyle ?? this.doc.defaultFillStyle;
    return this.own.textStyle ?? this.doc.defaultTextStyle;
  }

  private nextStyleId(sheet: RawSheet, cat: "line" | "fill" | "text"): number | undefined {
    if (cat === "line") return sheet.lineStyle;
    if (cat === "fill") return sheet.fillStyle;
    return sheet.textStyle;
  }

  styleChain(cat: "line" | "fill" | "text"): RawSheet[] {
    const out: RawSheet[] = [];
    const seen = new Set<number>();
    let cur = this.styleIdFor(cat);
    while (cur !== undefined && !seen.has(cur)) {
      seen.add(cur);
      const sheet = this.doc.styles[cur];
      if (!sheet) break;
      out.push(sheet);
      cur = this.nextStyleId(sheet, cat);
    }
    if (out.length === 0) {
      const defId =
        cat === "line" ? 3 : cat === "fill" ? 3 : 3;
      let d: number | undefined = this.doc.styles[defId] ? defId : 0;
      while (d !== undefined && !seen.has(d)) {
        seen.add(d);
        const sheet = this.doc.styles[d];
        if (!sheet) break;
        out.push(sheet);
        d = this.nextStyleId(sheet, cat);
      }
    }
    return out;
  }

  private lookupCell(name: string, cat?: "line" | "fill" | "text"): RawCell | undefined {
    const ownCell = this.own.cells[name];
    if (ownCell && isUsableCell(ownCell)) return ownCell;
    const c = cat ?? categoryOf(name);
    if (!c) {
      return ownCell && !isPlaceholderText(ownCell.v) ? ownCell : undefined;
    }
    for (const sheet of this.styleChain(c)) {
      const cell = sheet.cells[name];
      if (cell && isUsableCell(cell)) return cell;
    }
    const zero = this.doc.styles[0];
    const zc = zero?.cells[name];
    if (zc && isUsableCell(zc)) return zc;
    return undefined;
  }

  getCellRaw(name: string, cat?: "line" | "fill" | "text"): RawCell | undefined {
    return this.lookupCell(name, cat);
  }

  private evalCell(cell: RawCell | undefined): FormulaValue | undefined {
    if (!cell) return undefined;
    const f = cell.f?.trim();
    if (f && !isPlaceholderText(f)) {
      try {
        const v = evalFormula(f, this.env);
        if (v !== undefined) return v;
      } catch {
        /* 回退缓存值 */
      }
    }
    return parseLiteralValue(cell.v);
  }

  getLocalValue(name: string): FormulaValue | undefined {
    if (this.depth > 32) return undefined;
    const key = "v|" + name;
    if (this.cache.has(key)) return this.cache.get(key);
    if (this.evaluating.has(key)) return undefined;
    this.evaluating.add(key);
    this.depth++;
    try {
      const cell = this.lookupCell(name);
      const v = this.evalCell(cell);
      this.cache.set(key, v);
      return v;
    } finally {
      this.depth--;
      this.evaluating.delete(key);
    }
  }

  private lookupSheet(sheetName: string): SheetRuntime | undefined {
    const s = sheetName.trim();
    const up = s.toUpperCase();
    if (up === "THEPAGE") return this.page?.pageSheet;
    if (up === "THEDOC") return this.doc.docSheetRuntime;
    const m = /^SHEET\.(\d+)$/i.exec(s);
    if (m) {
      const id = m[1];
      const scoped = this.instanceScope?.[id];
      if (scoped) return scoped;
      return this.page?.getShapeRuntime(id);
    }
    return undefined;
  }

  private evalRef(sheetName: string, refName: string): FormulaValue | undefined {
    if (this.depth > 32) return undefined;
    this.depth++;
    try {
      const target = this.lookupSheet(sheetName);
      if (target) return target.getRefValue(refName);
      // 部分公式直接写 Sheet.N!Cell（sheetName 可能带额外后缀）
      const m = /^SHEET\.(\d+)/i.exec(sheetName.trim());
      if (m) {
        const t2 = this.instanceScope?.[m[1]] ?? this.page?.getShapeRuntime(m[1]);
        if (t2) return t2.getRefValue(refName);
      }
      return undefined;
    } finally {
      this.depth--;
    }
  }

  /** 支持简单单元格名、Geometry1.X1、Controls.TextPosition.Y、Character.Size 等引用 */
  getRefValue(refName: string): FormulaValue | undefined {
    if (this.depth > 32) return undefined;
    this.depth++;
    try {
      const direct = this.own.cells[refName];
      if (direct && isUsableCell(direct)) return this.evalCell(direct);
      const parts = refName.split(".");
      if (parts.length >= 2) {
        const head = parts[0];
        let sectionBase = head.replace(/\d+$/, "");
        let sectionIx = head.match(/(\d+)$/) ? parseInt(head.match(/(\d+)$/)![1], 10) - 1 : 0;
        const lower = sectionBase.toLowerCase();
        if (lower === "controls" || lower === "control") {
          const sections = this.own.sections.filter(s => s.n === "Control");
          const rowName = parts[1];
          const cellName = parts[2] ?? parts[1];
          for (const sec of sections) {
            for (const row of sec.rows) {
              if (row.name === rowName && row.cells[cellName]) return this.evalCell(row.cells[cellName]);
            }
          }
          return undefined;
        }
        if (lower === "character" || lower === "paragraph") {
          const sectionName = lower === "character" ? "Character" : "Paragraph";
          return this.getRowCellValue(sectionName, "0", parts[1]);
        }
        if (lower === "user" || lower === "prop" || lower === "property" || lower === "field" || lower === "action" || lower === "geometry" || lower === "fillgradient" || lower === "linegradient") {
          const rest = parts.slice(1).join(".");
          const m = /^([A-Za-z]+?)(\d*)$/.exec(rest);
          if (!m) return undefined;
          const cellName = m[1];
          const rowIx = m[2] || "0";
          const sections = this.own.sections.filter(s => s.n.toLowerCase() === lower.replace(/^prop$/, "property"));
          for (const sec of sections) {
            if (sectionIx >= 0 && (sec.ix ?? "0") !== String(sectionIx)) continue;
            for (const row of sec.rows) {
              if ((row.ix ?? "0") === rowIx && row.cells[cellName]) {
                return this.evalCell(row.cells[cellName]);
              }
            }
          }
          // Geometry1.X1 这类：section 可能有多个同 N 的 Geometry 节
          if (lower === "geometry") {
            let gi = 0;
            for (const sec of this.own.sections) {
              if (sec.n !== "Geometry") continue;
              if (gi !== sectionIx) {
                gi++;
                continue;
              }
              for (const row of sec.rows) {
                if ((row.ix ?? "0") === rowIx && row.cells[cellName]) return this.evalCell(row.cells[cellName]);
              }
              gi++;
            }
          }
        }
      }
      return undefined;
    } finally {
      this.depth--;
    }
  }

  // ---- 基础访问器 ----

  num(name: string, fallback: number): number {
    const v = this.getLocalValue(name);
    if (typeof v === "number" && isFinite(v)) return v;
    if (typeof v === "boolean") return v ? 1 : 0;
    if (typeof v === "string") {
      const n = parseFloat(v);
      if (isFinite(n)) return n;
    }
    return fallback;
  }

  numOpt(name: string): number | undefined {
    const v = this.getLocalValue(name);
    if (typeof v === "number" && isFinite(v)) return v;
    if (typeof v === "string") {
      const n = parseFloat(v);
      if (isFinite(n)) return n;
    }
    return undefined;
  }

  str(name: string, fallback: string): string {
    const v = this.getLocalValue(name);
    if (v === undefined) return fallback;
    if (typeof v === "string") return v;
    if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
    return String(v);
  }

  strOpt(name: string): string | undefined {
    const v = this.getLocalValue(name);
    if (v === undefined) return undefined;
    if (typeof v === "string") return v;
    if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
    return String(v);
  }

  bool(name: string, fallback: boolean): boolean {
    const v = this.getLocalValue(name);
    if (v === undefined) return fallback;
    if (typeof v === "boolean") return v;
    if (typeof v === "number") return v !== 0;
    const s = v.trim().toUpperCase();
    if (s === "TRUE" || s === "1") return true;
    if (s === "FALSE" || s === "0") return false;
    return fallback;
  }

  color(name: string, cat?: "line" | "fill" | "text", fallback?: string): string | undefined {
    const cell = this.lookupCell(name, cat);
    return this.colorFromCell(cell, fallback);
  }

  colorFromCell(cell: RawCell | undefined, fallback?: string): string | undefined {
    if (!cell) return fallback;
    const ctx: ColorResolveContext = { palette: this.doc.palette, theme: this.doc.theme };
    const f = cell.f?.trim() ?? "";
    // THEMEVAL("Slot", fallback) 的缓存值通常写在 V 中；V 不可用时才尝试公式里的回退值
    if (isPlaceholderText(cell.v)) {
      const named = /^\s*(?:GUARD\s*\(\s*)?THEMEVAL\s*\(\s*"([^"]+)"\s*,\s*([^)]+)\)\s*\)?\s*$/i.exec(f);
      if (named) {
        const fb = parseColorValue(named[2].trim(), ctx);
        if (fb) return fb;
      }
      const indexed = /^\s*(?:GUARD\s*\(\s*)?THEMEVAL\s*\(\s*(-?\d+)\s*\)\s*\)?\s*$/i.exec(f);
      if (indexed) return themeColorByIndex(parseInt(indexed[1], 10), this.doc.theme);
      return fallback;
    }
    const v = this.evalCell(cell);
    if (typeof v === "number") {
      const c = parseColorValue(String(v), ctx);
      if (c) return c;
    } else if (typeof v === "string") {
      const c = parseColorValue(v, ctx);
      if (c) return c;
    }
    if (cell.v !== undefined && !isPlaceholderText(cell.v)) {
      return parseColorValue(cell.v, ctx) ?? fallback;
    }
    return fallback;
  }

  trans(name: string, cat?: "line" | "fill" | "text", fallback = 0): number {
    const cell = this.lookupCell(name, cat);
    if (!cell) return fallback;
    const v = this.evalCell(cell);
    if (typeof v === "number") return parseTransparency(String(v));
    if (typeof v === "string") {
      const n = parseTransparency(v);
      if (isFinite(n)) return n;
    }
    return fallback;
  }

  /** 从自身（合并后的母版+实例）与文本样式链中查找节行单元格 */
  private findRowCell(sectionName: string, rowIx: string, cellName: string): RawCell | undefined {
    const sheets: RawSheet[] = [this.own];
    for (const s of this.styleChain("text")) sheets.push(s);
    // 1) 精确 IX
    for (const sheet of sheets) {
      for (const sec of sheet.sections) {
        if (sec.n !== sectionName) continue;
        for (const row of sec.rows) {
          if (row.del) continue;
          if ((row.ix ?? "0") === rowIx) {
            const c = row.cells[cellName];
            if (c && isUsableCell(c)) return c;
          }
        }
      }
    }
    // 2) 回退 IX=0 / 首行
    for (const sheet of sheets) {
      for (const sec of sheet.sections) {
        if (sec.n !== sectionName) continue;
        for (const row of sec.rows) {
          if (row.del) continue;
          if ((row.ix ?? "0") === "0") {
            const c = row.cells[cellName];
            if (c && isUsableCell(c)) return c;
          }
        }
      }
    }
    return undefined;
  }

  getRowCellValue(sectionName: string, rowIx: string, cellName: string): FormulaValue | undefined {
    if (this.depth > 32) return undefined;
    const key = "row|" + sectionName + "|" + rowIx + "|" + cellName;
    if (this.cache.has(key)) return this.cache.get(key);
    if (this.evaluating.has(key)) return undefined;
    this.evaluating.add(key);
    this.depth++;
    try {
      const cell = this.findRowCell(sectionName, rowIx, cellName);
      const v = this.evalCell(cell);
      this.cache.set(key, v);
      return v;
    } finally {
      this.depth--;
      this.evaluating.delete(key);
    }
  }

  rowNum(sectionName: string, rowIx: string, cellName: string, fallback: number): number {
    const v = this.getRowCellValue(sectionName, rowIx, cellName);
    if (typeof v === "number" && isFinite(v)) return v;
    if (typeof v === "boolean") return v ? 1 : 0;
    if (typeof v === "string") {
      const n = parseFloat(v);
      if (isFinite(n)) return n;
    }
    return fallback;
  }

  rowStr(sectionName: string, rowIx: string, cellName: string, fallback: string): string {
    const v = this.getRowCellValue(sectionName, rowIx, cellName);
    if (v === undefined) return fallback;
    if (typeof v === "string") return v;
    if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
    return String(v);
  }

  rowColor(sectionName: string, rowIx: string, cellName: string, fallback?: string): string | undefined {
    const cell = this.findRowCell(sectionName, rowIx, cellName);
    return this.colorFromCell(cell, fallback);
  }

  /** 节点自身（不含样式继承）的节查找 */
  ownSections(name: string): RawSection[] {
    return this.own.sections.filter(s => s.n === name);
  }

  /** 自身优先，其次样式链（用于渐变等） */
  findSections(name: string, cat?: "line" | "fill" | "text"): RawSection[] {
    const own = this.own.sections.filter(s => s.n === name);
    if (own.length > 0) return own;
    if (cat) {
      const out: RawSection[] = [];
      for (const sheet of this.styleChain(cat)) {
        for (const sec of sheet.sections) if (sec.n === name) out.push(sec);
        if (out.length > 0) break;
      }
      return out;
    }
    return [];
  }

  hasOwnCell(name: string): boolean {
    const c = this.own.cells[name];
    return !!c && isUsableCell(c);
  }

  /** 读取 Connection 节指定行的连接点局部坐标（英寸）；行号兼容 0 起与 1 起 */
  connectionPoint(rowIx: string): [number, number] | undefined {
    const sections = this.own.sections.filter(s => s.n === "Connection");
    if (sections.length === 0) return undefined;
    const num = parseInt(rowIx, 10);
    const candidates: string[] = [rowIx];
    if (isFinite(num)) {
      candidates.push(String(num - 1), String(num + 1), String(num), String(num >= 1 ? num - 1 : 0));
    }
    for (const ix of candidates) {
      for (const sec of sections) {
        for (const row of sec.rows) {
          if ((row.ix ?? "") !== ix) continue;
          const xv = this.evalCell(row.cells["X"]);
          const yv = this.evalCell(row.cells["Y"]);
          const x = typeof xv === "number" ? xv : typeof xv === "string" ? parseFloat(xv) : NaN;
          const y = typeof yv === "number" ? yv : typeof yv === "string" ? parseFloat(yv) : NaN;
          if (isFinite(x) && isFinite(y)) return [x, y];
        }
      }
    }
    return undefined;
  }
}

export function buildSheetRuntime(
  own: RawSheet,
  doc: DocStyles,
  page?: PageLookup,
  instanceScope?: Record<string, SheetRuntime>
): SheetRuntime {
  return new SheetRuntime(own, doc as DocContext, page, instanceScope);
}
