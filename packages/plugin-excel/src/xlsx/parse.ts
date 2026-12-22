import {
  OpenLoomFileViewerError,
  applyTintShade,
  hexToRgb,
  parseXml,
  parseNum,
  ptToPx,
  rgbToCss,
  rgbToHex,
  type ParseContext,
  type Rgb,
  type XmlElement,
  type ZipArchive
} from "@open-loom.com/fileviewer-core";
import { builtinFormat, formatCellValue } from "../numfmt";
import { fillChartRefData } from "../chartRef";
import { charsToPx, defaultDigitWidthPx } from "../colwidth";
import { evaluateWorkbookFormulas } from "../formula";
import type {
  SheetBorderSide,
  SheetBorders,
  SheetCell,
  SheetChart,
  SheetComment,
  SheetData,
  SheetDefinedName,
  SheetDxfStyle,
  SheetFill,
  SheetFillStop,
  SheetFont,
  SheetFreeze,
  SheetImage,
  SheetMerge,
  SheetRichRun,
  SheetStyle,
  WorkbookDoc
} from "../model";
import { decodeCellRef, encodeColName } from "./refs";
import { parseConditionalFormatting } from "./conditional";
import { parseDataValidations } from "./data-validation";
import { parseComments } from "./comments";
import { parseDrawing, type SheetMetrics } from "./drawing";

export { decodeCellRef };

/** 旧式索引色表（ECMA-376 indexedColors 默认调色板） */
export const INDEXED_COLORS = [
  "000000", "FFFFFF", "FF0000", "00FF00", "0000FF", "FFFF00", "FF00FF", "00FFFF",
  "000000", "FFFFFF", "FF0000", "00FF00", "0000FF", "FFFF00", "FF00FF", "00FFFF",
  "800000", "008000", "000080", "808000", "800080", "008080", "C0C0C0", "808080",
  "9999FF", "993366", "FFFFCC", "CCFFFF", "660066", "FF8080", "0066CC", "CCCCFF",
  "000080", "FF00FF", "FFFF00", "00FFFF", "800080", "800000", "008080", "0000FF",
  "00CCFF", "CCFFFF", "CCFFCC", "FFFF99", "99CCFF", "FF99CC", "CC99FF", "FFCC99",
  "3366FF", "33CCCC", "99CC00", "FFCC00", "FF9900", "FF6600", "666699", "969696",
  "003366", "339966", "003300", "333300", "993300", "993366", "333399", "333333"
];

export const THEME_ORDER = [
  "lt1", "dk1", "lt2", "dk2",
  "accent1", "accent2", "accent3", "accent4", "accent5", "accent6",
  "hlink", "folHlink"
];

export interface ParsedStyles {
  styles: SheetStyle[];
  formats: (string | undefined)[];
  dxfs: SheetDxfStyle[];
  /** 工作簿默认字体（决定列宽换算的 MDW） */
  defaultFont?: SheetFont;
  /** 字体表（富文本 run 的 ifnt 索引指向） */
  fonts?: SheetFont[];
}

export function findZipEntry(zip: ZipArchive, name: string): string | undefined {
  if (zip.has(name)) return name;
  const lower = name.toLowerCase();
  const found = zip.names().find(n => n.toLowerCase() === lower);
  return found;
}

export function resolveTarget(baseDir: string, target: string): string {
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

function parseRels(zip: ZipArchive, relsPath: string, baseDir: string): Map<string, string> {
  const map = new Map<string, string>();
  const actual = findZipEntry(zip, relsPath);
  if (!actual) return map;
  const root = parseXml(zip.read(actual));
  for (const rel of root.findAll("Relationship")) {
    const id = rel.attr("Id");
    const target = rel.attr("Target");
    const type = rel.attr("Type") ?? "";
    if (!id || !target) continue;
    if (/hyperlink|externalLink/i.test(type)) continue;
    map.set(id, resolveTarget(baseDir, target));
  }
  return map;
}

export interface SheetRel {
  target: string;
  type: string;
}

/** 工作表级关系（保留类型，便于识别 drawing / comments） */
export function parseSheetRels(zip: ZipArchive, sheetPath: string): Map<string, SheetRel> {
  const out = new Map<string, SheetRel>();
  const idx = sheetPath.lastIndexOf("/");
  const dir = idx >= 0 ? sheetPath.slice(0, idx) : "";
  const base = idx >= 0 ? sheetPath.slice(idx + 1) : sheetPath;
  const relsPath = (dir ? dir + "/" : "") + "_rels/" + base + ".rels";
  const actual = findZipEntry(zip, relsPath);
  if (!actual) return out;
  let root: XmlElement;
  try {
    root = parseXml(zip.read(actual));
  } catch {
    return out;
  }
  for (const rel of root.findAll("Relationship")) {
    const id = rel.attr("Id");
    const target = rel.attr("Target");
    if (!id || !target) continue;
    out.set(id, { target: resolveTarget(dir, target), type: rel.attr("Type") ?? "" });
  }
  return out;
}

function colorFromSchemeNode(el: XmlElement): Rgb | null {
  for (const c of el.children) {
    if (c.local === "srgbClr") return hexToRgb(c.attr("val"));
    if (c.local === "sysClr") {
      const last = c.attr("lastClr");
      if (last) return hexToRgb(last);
      const v = c.attr("val");
      if (v === "window") return { r: 255, g: 255, b: 255 };
      if (v === "windowText") return { r: 0, g: 0, b: 0 };
    }
  }
  return null;
}

export function parseThemeColors(zip: ZipArchive): (Rgb | null)[] | undefined {
  const themeName = zip.names().find(n => /^xl\/theme\/theme\d+\.xml$/i.test(n));
  if (!themeName) return undefined;
  try {
    const root = parseXml(zip.read(themeName));
    const scheme = root.find("themeElements")?.find("clrScheme");
    if (!scheme) return undefined;
    const byName: Record<string, Rgb | null> = {};
    for (const child of scheme.children) {
      byName[child.local] = colorFromSchemeNode(child);
    }
    return THEME_ORDER.map(key => byName[key] ?? null);
  } catch {
    return undefined;
  }
}

interface RichTextContent {
  text: string;
  /** 仅当存在带样式信息的 run 时保留 */
  runs?: SheetRichRun[];
}

/** 提取 `<si>` / `<is>` 的文本与富文本片段（`<r><rPr>…</rPr><t>…</t></r>`） */
function extractRichContent(el: XmlElement, resolveColor: ColorResolver): RichTextContent {
  let text = "";
  const runs: SheetRichRun[] = [];
  let hasRun = false;
  let hasStyledRun = false;
  for (const child of el.children) {
    if (child.local === "t") {
      text += child.text;
      runs.push({ t: child.text });
    } else if (child.local === "r") {
      hasRun = true;
      const t = child.find("t");
      const runText = t ? t.text : "";
      text += runText;
      const run: SheetRichRun = { t: runText };
      const rPr = child.find("rPr");
      if (rPr) {
        const b = rPr.find("b");
        if (b && b.attr("val") !== "0" && b.attr("val") !== "false") {
          run.bold = true;
          hasStyledRun = true;
        }
        const it = rPr.find("i");
        if (it && it.attr("val") !== "0" && it.attr("val") !== "false") {
          run.italic = true;
          hasStyledRun = true;
        }
        const u = rPr.find("u");
        if (u && u.attr("val") !== "none") {
          run.underline = true;
          hasStyledRun = true;
        }
        const strike = rPr.find("strike");
        if (strike && strike.attr("val") !== "0" && strike.attr("val") !== "false") {
          run.strike = true;
          hasStyledRun = true;
        }
        const sz = rPr.find("sz");
        if (sz) {
          const v = parseNum(sz.attr("val"), 0);
          if (v > 0) {
            run.sizePt = v;
            hasStyledRun = true;
          }
        }
        const rFont = rPr.find("rFont");
        if (rFont) {
          const v = rFont.attr("val");
          if (v) {
            run.font = v;
            hasStyledRun = true;
          }
        }
        const color = resolveColor(rPr.find("color"));
        if (color) {
          run.color = color;
          hasStyledRun = true;
        }
      }
      runs.push(run);
    }
  }
  return hasRun && hasStyledRun ? { text, runs } : { text };
}

function parseSharedStrings(zip: ZipArchive, path: string, resolveColor: ColorResolver): RichTextContent[] {
  const root = parseXml(zip.read(path));
  const out: RichTextContent[] = [];
  for (const si of root.findAll("si")) out.push(extractRichContent(si, resolveColor));
  return out;
}

function indexedColorCss(index: number): string | undefined {
  if (index < 0 || index >= INDEXED_COLORS.length) return undefined; // 64=auto、65=系统色等忽略
  return "#" + INDEXED_COLORS[index];
}

type ColorResolver = (el: XmlElement | undefined | null) => string | undefined;

function createColorResolver(themeColors: (Rgb | null)[] | undefined): ColorResolver {
  return (el: XmlElement | undefined | null): string | undefined => {
    if (!el) return undefined;
    let rgb: Rgb | null = null;
    const rgbAttr = el.attr("rgb");
    if (rgbAttr) rgb = hexToRgb(rgbAttr);
    else if (el.attr("theme") !== undefined) {
      const idx = parseNum(el.attr("theme"), -1);
      rgb = idx >= 0 ? themeColors?.[idx] ?? null : null;
    } else if (el.attr("indexed") !== undefined) {
      const idx = parseNum(el.attr("indexed"), -1);
      const css = indexedColorCss(idx);
      if (css) return css;
    } else if (el.attr("auto") === "1" || el.attr("auto") === "true") {
      return undefined;
    }
    if (!rgb) return undefined;
    const tintAttr = el.attr("tint");
    if (tintAttr !== undefined) {
      const tint = parseNum(tintAttr, 0);
      // 正 tint 向白色混合；负 tint 等价于向黑色混合（shade = 1 + tint）
      if (tint > 0) rgb = applyTintShade(rgb, tint, null);
      else if (tint < 0) rgb = applyTintShade(rgb, null, 1 + tint);
    }
    return rgbToCss(rgb);
  };
}

function parseFillEl(el: XmlElement, resolveColor: ColorResolver): string | SheetFill | undefined {
  const pf = el.find("patternFill");
  if (pf) {
    const ptAttr = pf.attr("patternType");
    if (ptAttr === "none") return undefined;
    // Excel 条件格式差分样式（dxf）常省略 patternType 只给 bgColor/fgColor，按纯色填充解释
    const fg = resolveColor(pf.find("fgColor"));
    const bg = resolveColor(pf.find("bgColor"));
    if (ptAttr === undefined) return fg ?? bg;
    if (ptAttr === "solid") return fg ?? bg;
    if (ptAttr === "gray125") return undefined; // Excel 默认占位填充
    return { kind: "pattern", pattern: ptAttr, fg: fg ?? "#000000", bg: bg ?? "#ffffff" };
  }
  const gf = el.find("gradientFill");
  if (gf) {
    const gradientType = gf.attr("type") === "path" ? "path" : "linear";
    const degree = parseNum(gf.attr("degree"), 0);
    const stopEls = gf.findAll("stop");
    const stops: SheetFillStop[] = [];
    const n = stopEls.length;
    for (let i = 0; i < n; i++) {
      const position = parseNum(stopEls[i].attr("position"), n > 1 ? i / (n - 1) : 0);
      const color = resolveColor(stopEls[i].find("color")) ?? "#ffffff";
      stops.push({ pos: position, color });
    }
    if (stops.length === 0) return undefined;
    if (stops.length === 1) return stops[0].color;
    return { kind: "gradient", gradientType, degree, stops };
  }
  return undefined;
}

function parseBorderEl(el: XmlElement, resolveColor: ColorResolver): SheetBorders {
  const out: SheetBorders = {};
  for (const side of ["left", "right", "top", "bottom"] as const) {
    const sideEl = el.find(side);
    if (!sideEl) continue;
    const style = sideEl.attr("style");
    if (!style || style === "none") continue;
    const sideObj: SheetBorderSide = { style };
    const color = resolveColor(sideEl.find("color"));
    if (color) sideObj.color = color;
    out[side] = sideObj;
  }
  return out;
}

function parseDxfs(root: XmlElement, resolveColor: ColorResolver): SheetDxfStyle[] {
  const dxfsEl = root.find("dxfs");
  if (!dxfsEl) return [];
  const out: SheetDxfStyle[] = [];
  for (const dxf of dxfsEl.findAll("dxf")) {
    const st: SheetDxfStyle = {};
    const font = dxf.find("font");
    if (font) {
      const b = font.find("b");
      if (b && b.attr("val") !== "0" && b.attr("val") !== "false") st.bold = true;
      const it = font.find("i");
      if (it && it.attr("val") !== "0" && it.attr("val") !== "false") st.italic = true;
      const u = font.find("u");
      if (u && u.attr("val") !== "none") st.underline = true;
      const strike = font.find("strike");
      if (strike && strike.attr("val") !== "0" && strike.attr("val") !== "false") st.strike = true;
      const color = resolveColor(font.find("color"));
      if (color) st.fontColor = color;
    }
    const fill = dxf.find("fill");
    if (fill) {
      const val = parseFillEl(fill, resolveColor);
      if (typeof val === "string") st.fill = val;
      else if (val && val.kind === "solid") st.fill = val.color;
      else if (val && val.kind === "pattern") st.fill = val.fg ?? val.bg;
      else if (val && val.kind === "gradient" && val.stops.length > 0) st.fill = val.stops[0].color;
    }
    const border = dxf.find("border");
    if (border) {
      const b = parseBorderEl(border, resolveColor);
      if (Object.keys(b).length > 0) st.border = b;
    }
    out.push(st);
  }
  return out;
}

function parseStyles(zip: ZipArchive, path: string, themeColors: (Rgb | null)[] | undefined): ParsedStyles {
  const root = parseXml(zip.read(path));
  const resolveColor = createColorResolver(themeColors);

  // 1) 自定义数字格式
  const numFmts = new Map<number, string>();
  const numFmtEls = root.find("numFmts")?.findAll("numFmt") ?? [];
  for (const nf of numFmtEls) {
    const id = parseNum(nf.attr("numFmtId"), -1);
    const code = nf.attr("formatCode");
    if (id >= 0 && code !== undefined) numFmts.set(id, code);
  }

  // 2) 字体
  const fonts: SheetFont[] = (root.find("fonts")?.findAll("font") ?? []).map(el => {
    const font: SheetFont = {};
    const b = el.find("b");
    if (b && b.attr("val") !== "0" && b.attr("val") !== "false") font.bold = true;
    const i = el.find("i");
    if (i && i.attr("val") !== "0" && i.attr("val") !== "false") font.italic = true;
    const u = el.find("u");
    if (u && u.attr("val") !== "none") font.underline = true;
    const strike = el.find("strike");
    if (strike && strike.attr("val") !== "0" && strike.attr("val") !== "false") font.strike = true;
    const sz = el.find("sz");
    if (sz) font.sizePt = parseNum(sz.attr("val"), 0) || undefined;
    const name = el.find("name");
    if (name) font.name = name.attr("val") || undefined;
    const color = resolveColor(el.find("color"));
    if (color) font.color = color;
    return font;
  });

  // 3) 填充
  const fills: (string | SheetFill | undefined)[] = (root.find("fills")?.findAll("fill") ?? []).map(el =>
    parseFillEl(el, resolveColor)
  );

  // 4) 边框
  const borders: SheetBorders[] = (root.find("borders")?.findAll("border") ?? []).map(el =>
    parseBorderEl(el, resolveColor)
  );

  // 5) cellXfs
  const xfs = root.find("cellXfs")?.findAll("xf") ?? [];
  const styles: SheetStyle[] = [];
  const formats: (string | undefined)[] = [];
  for (const xf of xfs) {
    const st: SheetStyle = {};
    const numFmtId = parseNum(xf.attr("numFmtId"), 0);
    let fmt: string | undefined;
    if (numFmtId > 0) {
      fmt = numFmts.get(numFmtId) ?? builtinFormat(numFmtId);
    }
    const fontId = parseNum(xf.attr("fontId"), 0);
    const font = fonts[fontId];
    if (font && Object.keys(font).length > 0) st.font = font;
    const fillId = parseNum(xf.attr("fillId"), 0);
    const fill = fills[fillId];
    if (fill) st.fill = fill;
    const borderId = parseNum(xf.attr("borderId"), 0);
    const border = borders[borderId];
    if (border && Object.keys(border).length > 0) st.border = border;

    const al = xf.find("alignment");
    if (al) {
      const h = al.attr("horizontal");
      if (h === "left" || h === "center" || h === "right" || h === "justify") st.alignH = h;
      else if (h === "centerContinuous") st.alignH = "center";
      else if (h === "distributed") st.alignH = "justify";
      const v = al.attr("vertical");
      if (v === "top") st.alignV = "top";
      else if (v === "center") st.alignV = "middle";
      else if (v === "bottom") st.alignV = "bottom";
      else if (v === "justify" || v === "distributed") st.alignV = "middle";
      const wrap = al.attr("wrapText");
      if (wrap === "1" || wrap === "true") st.wrap = true;
      const rot = parseNum(al.attr("textRotation"), 0);
      if (rot > 0) st.rotation = rot > 90 ? rot - 180 : rot;
      const ind = parseNum(al.attr("indent"), 0);
      if (ind > 0) st.indent = ind;
    }
    styles.push(st);
    formats.push(fmt);
  }
  if (styles.length === 0) {
    styles.push({});
    formats.push(undefined);
  }
  // 默认字体：优先取 cellStyles 中 Normal 样式引用的样式 XF 字体，否则取 fonts[0]
  let defaultFontId = 0;
  const normalStyle = root.find("cellStyles")?.findAll("cellStyle").find(cs => (cs.attr("name") ?? "").toLowerCase() === "normal");
  const normalXfIdx = normalStyle ? parseNum(normalStyle.attr("xfId"), -1) : -1;
  if (normalXfIdx >= 0) {
    const xfEl = root.find("cellStyleXfs")?.findAll("xf")[normalXfIdx];
    if (xfEl) defaultFontId = parseNum(xfEl.attr("fontId"), 0);
  }
  const defaultFont = fonts[defaultFontId] ?? fonts[0];
  const out: ParsedStyles = { styles, formats, dxfs: parseDxfs(root, resolveColor) };
  if (defaultFont) out.defaultFont = defaultFont;
  return out;
}

/**
 * 将公式中的相对 A1 引用按 (dRow, dCol) 平移（共享公式从格展开用）。
 * 字符串字面量、'引号表名' 内不改写；带 $ 的列/行保持绝对；函数名（后跟括号）、
 * 名称片段（前一字符为标识符字符）不改写；平移后越界的引用保持原样。
 */
export function shiftFormulaRefs(formula: string, dRow: number, dCol: number): string {
  if ((dRow === 0 && dCol === 0) || !formula) return formula;
  const n = formula.length;
  const isIdent = (ch: string | undefined): boolean => ch !== undefined && /[A-Za-z0-9_$.]/.test(ch);
  const isLetter = (ch: string | undefined): boolean => ch !== undefined && /[A-Za-z]/.test(ch);
  const isDigit = (ch: string | undefined): boolean => ch !== undefined && /[0-9]/.test(ch);
  let out = "";
  let i = 0;
  while (i < n) {
    const ch = formula[i];
    // 双引号字符串字面量（"" 转义）
    if (ch === '"') {
      const start = i;
      i++;
      while (i < n) {
        if (formula[i] === '"') {
          if (formula[i + 1] === '"') i += 2;
          else {
            i++;
            break;
          }
        } else i++;
      }
      out += formula.slice(start, i);
      continue;
    }
    // 单引号表名（'' 转义）：表名整体复制，其后的单元格引用照常平移
    if (ch === "'") {
      const start = i;
      i++;
      while (i < n) {
        if (formula[i] === "'") {
          if (formula[i + 1] === "'") i += 2;
          else {
            i++;
            break;
          }
        } else i++;
      }
      out += formula.slice(start, i);
      continue;
    }
    // 候选单元格引用：[$]列字母[$]行数字
    if (ch === "$" || isLetter(ch)) {
      let j = i;
      let colAbs = false;
      if (formula[j] === "$") {
        colAbs = true;
        j++;
      }
      const colStart = j;
      while (j < n && isLetter(formula[j])) j++;
      const colLen = j - colStart;
      if (colLen >= 1 && colLen <= 3) {
        let rowAbs = false;
        let k = j;
        if (formula[k] === "$") {
          rowAbs = true;
          k++;
        }
        const rowStart = k;
        while (k < n && isDigit(formula[k])) k++;
        const rowLen = k - rowStart;
        if (rowLen >= 1 && rowLen <= 7) {
          const prev = i > 0 ? formula[i - 1] : undefined;
          const next = formula[k];
          let la = k;
          while (la < n && formula[la] === " ") la++;
          const funcCall = formula[la] === "(";
          if (!isIdent(prev) && !isIdent(next) && !funcCall) {
            let col = 0;
            for (let t = colStart; t < j; t++) {
              const code = formula.charCodeAt(t);
              col = col * 26 + (code >= 97 ? code - 96 : code - 64);
            }
            const row = parseInt(formula.slice(rowStart, k), 10);
            const newCol = colAbs ? col : col + dCol;
            const newRow = rowAbs ? row : row + dRow;
            if (newCol >= 1 && newCol <= 16384 && newRow >= 1 && newRow <= 1048576) {
              out += `${colAbs ? "$" : ""}${encodeColName(newCol - 1)}${rowAbs ? "$" : ""}${newRow}`;
              i = k;
              continue;
            }
          }
        }
      }
    }
    out += ch;
    i++;
  }
  return out;
}

/** 展开共享公式：收集 `<f t="shared" si ref>文本</f>` 主格，为同 si 的无文本从格按行列差平移引用后写入 `f` */
function expandSharedFormulas(rows: Record<number, Record<number, SheetCell>>): void {
  const masters = new Map<number, { f: string; r: number; c: number }>();
  const followers: Array<{ cell: SheetCell; r: number; c: number }> = [];
  const rowKeys = Object.keys(rows)
    .map(Number)
    .sort((a, b) => a - b);
  for (const r of rowKeys) {
    const row = rows[r];
    const colKeys = Object.keys(row)
      .map(Number)
      .sort((a, b) => a - b);
    for (const c of colKeys) {
      const cell = row[c];
      if (cell.fType !== "shared" || cell.fSi === undefined) continue;
      if (cell.f) {
        if (!masters.has(cell.fSi)) masters.set(cell.fSi, { f: cell.f, r, c });
      } else {
        followers.push({ cell, r, c });
      }
    }
  }
  for (const { cell, r, c } of followers) {
    const master = masters.get(cell.fSi!);
    if (!master) continue;
    cell.f = shiftFormulaRefs(master.f, r - master.r, c - master.c);
  }
}

function parseCell(
  cEl: XmlElement,
  sst: RichTextContent[],
  styles: ParsedStyles,
  date1904: boolean,
  resolveColor: ColorResolver
): SheetCell | null {
  const t = cEl.attr("t") ?? "n";
  const sAttr = cEl.attr("s");
  const s = sAttr !== undefined ? parseNum(sAttr, 0) : undefined;
  const fEl = cEl.find("f");
  const f = fEl?.text || undefined;
  const fTypeRaw = fEl?.attr("t");
  const fType =
    fTypeRaw === "shared" || fTypeRaw === "array" || fTypeRaw === "dataTable" ? fTypeRaw : undefined;
  const fSiRaw = fEl?.attr("si");
  const fSi = fSiRaw !== undefined ? parseNum(fSiRaw, -1) : undefined;
  const fRef = fEl?.attr("ref") || undefined;
  const vText = cEl.find("v")?.text ?? "";
  const fmt = s !== undefined ? styles.formats[s] : undefined;
  const cell: SheetCell = { v: "" };
  if (s !== undefined && s > 0) cell.s = s;
  if (f) cell.f = f;
  if (fType) {
    cell.fType = fType;
    if (fSi !== undefined && fSi >= 0) cell.fSi = fSi;
    if (fRef) cell.fRef = fRef;
  }

  switch (t) {
    case "s": {
      const idx = parseNum(vText, -1);
      const entry = idx >= 0 ? sst[idx] : undefined;
      const text = entry?.text ?? "";
      cell.v = formatCellValue(text, fmt, { date1904 });
      cell.type = "s";
      if (entry?.runs && cell.v === text) cell.runs = entry.runs;
      return cell.v === "" && !f && !fType && s === undefined ? null : cell;
    }
    case "inlineStr": {
      const is = cEl.find("is");
      const content = is ? extractRichContent(is, resolveColor) : undefined;
      const text = content?.text ?? "";
      cell.v = formatCellValue(text, fmt, { date1904 });
      cell.type = "s";
      if (content?.runs && cell.v === text) cell.runs = content.runs;
      return cell.v === "" && !f && !fType && s === undefined ? null : cell;
    }
    case "str": {
      cell.v = formatCellValue(vText, fmt, { date1904 });
      cell.type = "str";
      return cell.v === "" && !f && !fType && s === undefined ? null : cell;
    }
    case "b": {
      const b = vText === "1" || vText.toLowerCase() === "true";
      cell.v = b ? "TRUE" : "FALSE";
      cell.type = "b";
      return cell;
    }
    case "e": {
      cell.v = vText || "#VALUE!";
      cell.type = "e";
      return cell;
    }
    case "d": {
      cell.v = vText;
      cell.type = "s";
      return cell.v === "" && !f && !fType && s === undefined ? null : cell;
    }
    default: {
      if (vText === "") {
        if (!f && !fType && s === undefined) return null;
        return cell;
      }
      const num = Number(vText);
      if (!Number.isFinite(num)) {
        cell.v = vText;
        cell.type = "str";
        return cell;
      }
      cell.v = formatCellValue(num, fmt, { date1904 });
      cell.type = "n";
      cell.raw = num;
      return cell;
    }
  }
}

function parseWorksheet(
  zip: ZipArchive,
  path: string,
  name: string,
  sst: RichTextContent[],
  styles: ParsedStyles,
  date1904: boolean,
  ctx: ParseContext,
  colorOf: ColorResolver,
  chartThemeColors: Record<string, string> | undefined
): SheetData {
  const root = parseXml(zip.read(path));
  const mdw = defaultDigitWidthPx(styles.defaultFont);

  let defRowHeightPt = 15;
  let defColWidthChars = 8.43;
  let defColWidthExplicit = false;
  const fpr = root.find("sheetFormatPr");
  if (fpr) {
    const h = fpr.attr("defaultRowHeight");
    if (h !== undefined) defRowHeightPt = parseNum(h, 15) || 15;
    const w = fpr.attr("defaultColWidth");
    if (w !== undefined && parseNum(w, 0) > 0) {
      defColWidthChars = parseNum(w, 8.43);
      defColWidthExplicit = true;
    } else {
      const base = fpr.attr("baseColWidth");
      if (base !== undefined) {
        defColWidthChars = parseNum(base, 8) + 0.43;
        defColWidthExplicit = true;
      }
    }
  }

  // 列宽 / 隐藏列
  const colWidths: Record<number, number> = {};
  const hiddenCols: number[] = [];
  for (const col of root.find("cols")?.findAll("col") ?? []) {
    const min = parseNum(col.attr("min"), 1);
    const max = Math.min(parseNum(col.attr("max"), min), 16384);
    const wAttr = col.attr("width");
    const wpx = wAttr !== undefined ? charsToPx(parseNum(wAttr, 0), mdw) : 0;
    const hidden = col.attr("hidden") === "1" || col.attr("hidden") === "true";
    for (let c = Math.max(1, min); c <= max; c++) {
      if (wpx > 0) colWidths[c - 1] = wpx;
      if (hidden) hiddenCols.push(c - 1);
    }
  }

  // 冻结窗格
  let freeze: SheetFreeze | undefined;
  const pane = root.find("sheetViews")?.find("sheetView")?.find("pane");
  if (pane) {
    const state = pane.attr("state");
    if (state === "frozen" || state === "frozenSplit") {
      const xs = Math.floor(parseNum(pane.attr("xSplit"), 0));
      const ys = Math.floor(parseNum(pane.attr("ySplit"), 0));
      if (xs > 0 || ys > 0) freeze = { rows: Math.max(0, ys), cols: Math.max(0, xs) };
    }
  }

  // 行与单元格
  const rows: Record<number, Record<number, SheetCell>> = {};
  const rowHeights: Record<number, number> = {};
  const autoRows: number[] = [];
  const hiddenRows: number[] = [];
  let maxRow = -1;
  let maxCol = -1;
  let lastRowIdx = -1;
  const sheetData = root.find("sheetData");
  const rowEls = sheetData?.findAll("row") ?? [];
  for (let ri = 0; ri < rowEls.length; ri++) {
    if ((ri & 0x3ff) === 0) ctx.throwIfAborted();
    const rowEl = rowEls[ri];
    const rAttr = rowEl.attr("r");
    const rowIdx = rAttr !== undefined ? parseNum(rAttr, 1) - 1 : lastRowIdx + 1;
    if (rowIdx < 0) continue;
    lastRowIdx = rowIdx;
    const ht = rowEl.attr("ht");
    if (ht !== undefined) {
      const px = Math.round(ptToPx(parseNum(ht, 0)));
      if (px > 0) rowHeights[rowIdx] = px;
    }
    // ht 只是 Excel 上次自动适配的缓存值：未设 customHeight 时换环境（字体/列宽度量不同）会裁字，交渲染层按内容校正
    const customHeight = rowEl.attr("customHeight");
    if (customHeight !== "1" && customHeight !== "true") autoRows.push(rowIdx);
    const hidden = rowEl.attr("hidden") === "1" || rowEl.attr("hidden") === "true";
    if (hidden) hiddenRows.push(rowIdx);

    let lastColIdx = -1;
    for (const cEl of rowEl.findAll("c")) {
      const ref = cEl.attr("r");
      let r2 = rowIdx;
      let colIdx: number;
      if (ref) {
        const pos = decodeCellRef(ref);
        r2 = pos.r;
        colIdx = pos.c;
      } else {
        colIdx = lastColIdx + 1;
      }
      lastColIdx = colIdx;
      const cell = parseCell(cEl, sst, styles, date1904, colorOf);
      if (!cell) continue;
      if (!rows[r2]) rows[r2] = {};
      rows[r2][colIdx] = cell;
      if (r2 > maxRow) maxRow = r2;
      if (colIdx > maxCol) maxCol = colIdx;
    }
  }
  // 共享公式主从展开：从格按主格公式平移相对引用
  expandSharedFormulas(rows);

  // 合并单元格
  const merges: SheetMerge[] = [];
  for (const mc of root.find("mergeCells")?.findAll("mergeCell") ?? []) {
    const ref = mc.attr("ref");
    if (!ref) continue;
    const parts = ref.split(":");
    if (parts.length !== 2) continue;
    const p1 = decodeCellRef(parts[0]);
    const p2 = decodeCellRef(parts[1]);
    const m: SheetMerge = {
      r1: Math.min(p1.r, p2.r),
      c1: Math.min(p1.c, p2.c),
      r2: Math.max(p1.r, p2.r),
      c2: Math.max(p1.c, p2.c)
    };
    merges.push(m);
    if (m.r2 > maxRow) maxRow = m.r2;
    if (m.c2 > maxCol) maxCol = m.c2;
  }

  // 尺寸（用于图片锚点换算）
  // 显式声明的默认列宽按默认字体 MDW 换算；未声明时沿用 Excel 缺省 8.43 字符 × MDW + 5px 内边距
  const defaultColW = (defColWidthExplicit ? charsToPx(defColWidthChars, mdw) : Math.round(defColWidthChars * mdw + 5)) || 64;
  const defaultRowH = Math.round(ptToPx(defRowHeightPt)) || 20;
  const hiddenColSet = new Set(hiddenCols);
  const hiddenRowSet = new Set(hiddenRows);
  const metrics: SheetMetrics = {
    colWidth: (c: number) => (hiddenColSet.has(c) ? 0 : colWidths[c] ?? defaultColW),
    rowHeight: (r: number) => (hiddenRowSet.has(r) ? 0 : rowHeights[r] ?? defaultRowH)
  };

  // 关系：绘图（图片 / 图表）与批注
  let images: SheetImage[] = [];
  const charts: SheetChart[] = [];
  let comments: SheetComment[] = [];
  const rels = parseSheetRels(zip, path);
  for (const rel of rels.values()) {
    if (/\/drawing$/i.test(rel.type)) {
      const drawingRels = parseDrawingRels(zip, rel.target);
      const reported = new Set<string>();
      const parsed = parseDrawing(zip, rel.target, id => drawingRels.get(id), metrics, {
        themeColors: chartThemeColors,
        onChartIssue: issue => {
          if (reported.has(issue.code)) return;
          reported.add(issue.code);
          ctx.warn(issue.code, issue.message);
        }
      });
      if (parsed.images.length > 0) images = images.concat(parsed.images);
      if (parsed.charts.length > 0) charts.push(...parsed.charts);
    } else if (/\/comments$/i.test(rel.type)) {
      try {
        comments = comments.concat(parseComments(zip, rel.target));
      } catch {
        /* 批注损坏忽略 */
      }
    }
  }

  // 条件格式与数据验证
  const cfs = parseConditionalFormatting(root, colorOf);
  const dvs = parseDataValidations(root);

  const sheet: SheetData = {
    name,
    rows,
    defaultColWidthPx: defaultColW,
    defaultRowHeightPx: defaultRowH,
    maxRow: Math.max(0, maxRow),
    maxCol: Math.max(0, maxCol)
  };
  if (Object.keys(rowHeights).length > 0) sheet.rowHeights = rowHeights;
  if (autoRows.length > 0) sheet.autoRows = autoRows;
  if (Object.keys(colWidths).length > 0) sheet.colWidths = colWidths;
  if (hiddenRows.length > 0) sheet.hiddenRows = hiddenRows;
  if (hiddenCols.length > 0) sheet.hiddenCols = hiddenCols;
  if (merges.length > 0) sheet.merges = merges;
  if (freeze) sheet.freeze = freeze;
  if (images.length > 0) sheet.images = images;
  if (charts.length > 0) sheet.charts = charts;
  if (comments.length > 0) sheet.comments = comments;
  if (cfs.length > 0) sheet.conditionalFormats = cfs;
  if (dvs.length > 0) sheet.dataValidations = dvs;
  return sheet;
}

/** 绘图自身的 rels（图片资源 id → zip 路径） */
function parseDrawingRels(zip: ZipArchive, drawingPath: string): Map<string, string> {
  const idx = drawingPath.lastIndexOf("/");
  const dir = idx >= 0 ? drawingPath.slice(0, idx) : "";
  const base = idx >= 0 ? drawingPath.slice(idx + 1) : drawingPath;
  const relsPath = (dir ? dir + "/" : "") + "_rels/" + base + ".rels";
  return parseRels(zip, relsPath, dir);
}

/** 解析 xlsx（OOXML）工作簿 */
export function parseXlsx(zip: ZipArchive, ctx: ParseContext): WorkbookDoc {
  const wbPath = findZipEntry(zip, "xl/workbook.xml");
  if (!wbPath) throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "不是有效的 xlsx 工作簿（缺少 xl/workbook.xml）");
  const wbRoot = parseXml(zip.read(wbPath));
  const pr = wbRoot.find("workbookPr");
  const date1904Flag = pr?.attr("date1904");
  const date1904 = date1904Flag === "1" || date1904Flag === "true";

  const rels = parseRels(zip, "xl/_rels/workbook.xml.rels", "xl");
  const themeColors = parseThemeColors(zip);
  const colorOf = createColorResolver(themeColors);
  const chartThemeColors = chartThemeMap(themeColors);

  let sst: RichTextContent[] = [];
  const sstName = findZipEntry(zip, "xl/sharedStrings.xml");
  if (sstName) sst = parseSharedStrings(zip, sstName, colorOf);

  let styles: ParsedStyles = { styles: [{}], formats: [undefined], dxfs: [] };
  const stylesName = findZipEntry(zip, "xl/styles.xml");
  if (stylesName) styles = parseStyles(zip, stylesName, themeColors);

  const sheetEls = wbRoot.find("sheets")?.findAll("sheet") ?? [];
  const sheets: SheetData[] = [];
  for (let i = 0; i < sheetEls.length; i++) {
    ctx.throwIfAborted();
    const sEl = sheetEls[i];
    const name = sEl.attr("name") ?? `Sheet${i + 1}`;
    const rid = sEl.attr("id") ?? sEl.attrLocal("id");
    let target = rid ? rels.get(rid) : undefined;
    if (!target) target = `xl/worksheets/sheet${i + 1}.xml`;
    const actual = findZipEntry(zip, target);
    if (!actual) {
      ctx.warn("sheet.missing", `缺少工作表数据文件：${name}`);
      continue;
    }
    sheets.push(parseWorksheet(zip, actual, name, sst, styles, date1904, ctx, colorOf, chartThemeColors));
    ctx.progress((i + 1) / Math.max(1, sheetEls.length), `解析工作表 ${name}`);
  }
  if (sheets.length === 0) throw new OpenLoomFileViewerError("CORRUPT", "工作簿中没有可读取的工作表");
  const doc: WorkbookDoc = { format: "xlsx", sheets, styles: styles.styles, formats: styles.formats };
  if (styles.dxfs.length > 0) doc.dxfs = styles.dxfs;
  doc.date1904 = date1904;
  const definedNames = parseDefinedNames(wbRoot);
  if (definedNames.length > 0) doc.definedNames = definedNames;
  // 公式求值（显示结果、数字格式套用、缓存兜底）需先于图表引用回填
  evaluateWorkbookFormulas(doc, (code, message) => ctx.warn(code, message));
  fillChartRefData(sheets);
  return doc;
}

/** 解析 workbook.xml 的 `<definedNames><definedName name localSheetId hidden>`（公式/常量名表） */
function parseDefinedNames(wbRoot: XmlElement): SheetDefinedName[] {
  const out: SheetDefinedName[] = [];
  const container = wbRoot.find("definedNames");
  if (!container) return out;
  for (const el of container.findAll("definedName")) {
    const name = el.attr("name");
    const formula = el.text.trim();
    if (!name || !formula) continue;
    const def: SheetDefinedName = { name, formula };
    const local = el.attr("localSheetId");
    if (local !== undefined) {
      const idx = parseNum(local, -1);
      if (idx >= 0) def.localSheetId = idx;
    }
    const hidden = el.attr("hidden");
    if (hidden === "1" || hidden === "true") def.hidden = true;
    out.push(def);
  }
  return out;
}

/** 主题色数组 → 图表解析用的键值映射（键为 dk1/lt1/accent1..6 等，值为大写 6 位 hex） */
function chartThemeMap(themeColors: (Rgb | null)[] | undefined): Record<string, string> | undefined {
  if (!themeColors) return undefined;
  const out: Record<string, string> = {};
  THEME_ORDER.forEach((key, i) => {
    const c = themeColors[i];
    if (c) out[key] = rgbToHex(c).replace(/^#/, "").toUpperCase();
  });
  if (out.dk1) out.tx1 = out.dk1;
  if (out.lt1) out.bg1 = out.lt1;
  if (out.dk2) out.tx2 = out.dk2;
  if (out.lt2) out.bg2 = out.lt2;
  return out;
}

