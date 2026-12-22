import {
  OpenLoomFileViewerError,
  ZipArchive,
  decodeText,
  extFromName,
  isZipMagic,
  parseXml,
  type DetectHint,
  type ParseContext,
  type XmlElement
} from "@open-loom.com/fileviewer-core";
import type {
  OdfBlock,
  OdfDoc,
  OdfFormat,
  OdfListBlock,
  OdfSheet,
  OdfSheetDoc,
  OdfSlide,
  OdfSlideDoc,
  OdfTableBlock,
  OdfTextDoc
} from "./model";

/** ODF 包 mimetype 条目内容的统一前缀 */
const ODF_MIME_PREFIX = "application/vnd.oasis.opendocument.";

/** 扩展名别名表：键为小写扩展名（不带点） */
const EXT_MAP: Record<string, OdfFormat> = {
  odt: "odt",
  ods: "ods",
  odp: "odp"
};

export const ODF_EXTENSIONS = Object.keys(EXT_MAP);
/** 插件的 formats 来源：与根 README 格式表保持一致 */
export const PLUGIN_FORMATS = ODF_EXTENSIONS;

/** mimetype 子类型 → 插件内部格式 */
const MIME_SUFFIX_TO_FORMAT: Record<string, OdfFormat> = {
  text: "odt",
  "text-master": "odt",
  "text-template": "odt",
  spreadsheet: "ods",
  "spreadsheet-template": "ods",
  presentation: "odp",
  "presentation-template": "odp"
};

const MAX_TEXT_CHARS = 200000;
const MAX_TEXT_SPACES = 256;
const MAX_BLOCKS = 5000;
const MAX_LIST_ITEMS = 1000;
const MAX_TABLE_ROWS = 1000;
const MAX_TABLE_COLS = 200;
const MAX_SHEET_ROWS = 2000;
const MAX_SHEET_COLS = 200;
const MAX_SHEETS = 64;
const MAX_SHEET_CELLS = 500000;
const MAX_SLIDE_PAGES = 200;
const MAX_SLIDE_PARAGRAPHS = 200;
const MAX_REPEAT_GUARD = 100000000;

function formatFromMime(mime: string): OdfFormat | null {
  const raw = mime.trim();
  if (raw.indexOf(ODF_MIME_PREFIX) !== 0) return null;
  let suffix = raw.slice(ODF_MIME_PREFIX.length);
  const semi = suffix.indexOf(";");
  if (semi >= 0) suffix = suffix.slice(0, semi);
  suffix = suffix.trim().toLowerCase();
  return MIME_SUFFIX_TO_FORMAT[suffix] ?? null;
}

function sniffByExt(ext: string | undefined): OdfFormat | null {
  if (!ext) return null;
  const key = ext.toLowerCase().replace(/^\./, "");
  return EXT_MAP[key] ?? null;
}

interface OdfSniff {
  /** 是否为 OpenDocument 包（ZIP 且 mimetype 前缀匹配） */
  isOdf: boolean;
  /** 能识别出的内部格式（text / spreadsheet / presentation） */
  format: OdfFormat | null;
}

/** 容器识别：ZIP 内含 mimetype 且内容以 OpenDocument MIME 前缀开头 */
function sniffOdfPackage(data: Uint8Array): OdfSniff {
  if (!data || data.length < 4 || !isZipMagic(data)) return { isOdf: false, format: null };
  try {
    const zip = new ZipArchive(data);
    if (!zip.has("mimetype")) return { isOdf: false, format: null };
    const mime = decodeText(zip.read("mimetype"));
    if (mime.trim().indexOf(ODF_MIME_PREFIX) !== 0) return { isOdf: false, format: null };
    return { isOdf: true, format: formatFromMime(mime) };
  } catch {
    return { isOdf: false, format: null };
  }
}

/** 稀疏模式仅凭条目名判断 ODF 包结构：含 mimetype 且含正文或清单条目 */
function hasOdfEntries(entries: readonly string[]): boolean {
  let hasMime = false;
  let hasContent = false;
  let hasManifest = false;
  for (const raw of entries) {
    const n = raw.replace(/\\/g, "/").toLowerCase();
    if (n === "mimetype") hasMime = true;
    else if (n === "content.xml") hasContent = true;
    else if (n === "meta-inf/manifest.xml") hasManifest = true;
  }
  return hasMime && (hasContent || hasManifest);
}

/** 插件 detect：ODF 包结构命中返回 100，扩展名兜底返回 1，否则 0；绝不抛错 */
export function detectOdf(buf: ArrayBuffer, hint?: DetectHint): number {
  try {
    if (hint?.entries) {
      if (hint.container === "zip" && hasOdfEntries(hint.entries)) return 100;
    } else if (sniffOdfPackage(new Uint8Array(buf)).isOdf) {
      return 100;
    }
  } catch {
    /* 任何异常都按未命中处理 */
  }
  if (sniffByExt(hint?.ext)) return 1;
  return 0;
}

function corrupt(message: string): OpenLoomFileViewerError {
  return new OpenLoomFileViewerError("CORRUPT", message);
}

interface ParseState {
  ctx: ParseContext;
  truncated: boolean;
  warned: Record<string, boolean>;
  /** styles.xml / content.xml 中判定为有序的列表样式名（小写） */
  orderedStyles: Record<string, boolean>;
  /** content.xml / styles.xml 中 presentation:visibility="hidden" 的 drawing-page 样式名 */
  hiddenSlideStyles: Record<string, boolean>;
}

function warnOnce(state: ParseState, code: string, message: string): void {
  if (state.warned[code]) return;
  state.warned[code] = true;
  state.ctx.warn(code, message);
}

function markLimit(state: ParseState, message: string): void {
  state.truncated = true;
  warnOnce(state, "odf.limit", message);
}

function parseIndexInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === null) return fallback;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) ? n : fallback;
}

function clampInt(n: number, min: number, max: number): number {
  return n < min ? min : n > max ? max : n;
}

function spaces(count: number): string {
  let s = "";
  for (let i = 0; i < count; i++) s += " ";
  return s;
}

/** 文本提取时整棵跳过的子树：批注、脚注/尾注、修订记录 */
const SKIP_TEXT_LOCALS: Record<string, boolean> = {
  annotation: true,
  "annotation-end": true,
  note: true,
  "tracked-changes": true
};

interface TextBudget {
  left: number;
}

function pushText(out: string[], text: string, budget: TextBudget, state: ParseState): void {
  if (!text || budget.left <= 0) return;
  if (text.length <= budget.left) {
    out.push(text);
    budget.left -= text.length;
    return;
  }
  out.push(text.slice(0, budget.left));
  budget.left = 0;
  markLimit(state, `文本内容超过单段上限（${MAX_TEXT_CHARS} 字符），超出部分已截断`);
}

/**
 * 递归收集元素内文本：
 * - 直接文本 + 子元素文本（text:span / text:a 等透明展开）
 * - text:s 转空格（数量取 text:c，做上限保护）
 * - text:line-break 转 \n，text:tab 转 \t
 * - office:annotation / text:note / text:tracked-changes 子树跳过
 */
function collectText(el: XmlElement, out: string[], budget: TextBudget, state: ParseState): void {
  if (budget.left <= 0) return;
  const local = el.local;
  if (local === "s" && el.children.length === 0) {
    const raw = parseIndexInt(el.attrLocal("c"), 1);
    pushText(out, spaces(clampInt(raw, 1, MAX_TEXT_SPACES)), budget, state);
    return;
  }
  if (local === "line-break") {
    pushText(out, "\n", budget, state);
    return;
  }
  if (local === "tab") {
    pushText(out, "\t", budget, state);
    return;
  }
  if (SKIP_TEXT_LOCALS[local]) return;
  if (el.text) pushText(out, el.text, budget, state);
  for (const child of el.children) {
    if (budget.left <= 0) break;
    collectText(child, out, budget, state);
  }
}

function textOf(el: XmlElement, state: ParseState): string {
  const out: string[] = [];
  const budget: TextBudget = { left: MAX_TEXT_CHARS };
  collectText(el, out, budget, state);
  return out.join("");
}

/** 正文容器内不作为内容展示的声明类/批注类元素 */
const SKIP_BLOCK_LOCALS: Record<string, boolean> = {
  annotation: true,
  "annotation-end": true,
  note: true,
  "tracked-changes": true,
  "sequence-decls": true,
  "variable-decls": true,
  "user-field-decls": true,
  "dde-connection-decls": true,
  "alphabetical-index-auto-mark-file": true,
  forms: true,
  "soft-page-break": true
};

function hasChildLocal(el: XmlElement, target: string): boolean {
  for (const child of el.children) {
    if (child.local === target) return true;
  }
  return false;
}

function collectListStyles(el: XmlElement, out: Record<string, boolean>): void {
  for (const child of el.children) {
    if (child.local === "list-style") {
      const name = (child.attrLocal("name") ?? "").trim().toLowerCase();
      if (name && !out[name] && hasChildLocal(child, "list-level-style-number")) {
        out[name] = true;
      }
    }
    collectListStyles(child, out);
  }
}

function isOrderedList(listEl: XmlElement, state: ParseState): boolean {
  const name = (listEl.attrLocal("list-style-name") ?? "").trim().toLowerCase();
  if (!name) return false;
  if (name.indexOf("number") >= 0) return true;
  return state.orderedStyles[name] === true;
}

/** 递归收集 drawing-page 家族中 presentation:visibility="hidden" 的样式名 */
function collectHiddenSlideStyles(el: XmlElement, out: Record<string, boolean>): void {
  for (const child of el.children) {
    if (child.local === "style" && (child.attrLocal("family") ?? "").trim().toLowerCase() === "drawing-page") {
      let hidden = false;
      for (const prop of child.children) {
        if (prop.local !== "drawing-page-properties") continue;
        if ((prop.attrLocal("visibility") ?? "").trim().toLowerCase() === "hidden") {
          hidden = true;
          break;
        }
      }
      if (hidden) {
        const name = (child.attrLocal("name") ?? "").trim();
        if (name) out[name] = true;
      }
    }
    collectHiddenSlideStyles(child, out);
  }
}

function parseList(listEl: XmlElement, state: ParseState): OdfListBlock {
  const items: string[] = [];
  collectListItems(listEl, items, state);
  return { type: "list", ordered: isOrderedList(listEl, state), items };
}

function collectListItems(listEl: XmlElement, items: string[], state: ParseState): void {
  for (const child of listEl.children) {
    if (items.length >= MAX_LIST_ITEMS) {
      markLimit(state, `列表条目数量超过上限（${MAX_LIST_ITEMS}），超出部分已截断`);
      return;
    }
    const local = child.local;
    if (local === "list-item" || local === "list-header") {
      collectListItem(child, items, state);
    } else if (local === "list") {
      collectListItems(child, items, state);
    }
  }
}

function collectListItem(itemEl: XmlElement, items: string[], state: ParseState): void {
  for (const child of itemEl.children) {
    if (items.length >= MAX_LIST_ITEMS) {
      markLimit(state, `列表条目数量超过上限（${MAX_LIST_ITEMS}），超出部分已截断`);
      return;
    }
    const local = child.local;
    if (local === "p" || local === "h") {
      items.push(textOf(child, state));
    } else if (local === "list") {
      collectListItems(child, items, state);
    } else if (SKIP_BLOCK_LOCALS[local]) {
      continue;
    } else {
      collectListItem(child, items, state);
    }
  }
}

/** 递归收集 ODT 正文块：h / p / list / table，其他容器（section 等）向下展开 */
function walkTextBlocks(container: XmlElement, blocks: OdfBlock[], state: ParseState): void {
  for (const child of container.children) {
    if (blocks.length >= MAX_BLOCKS) {
      markLimit(state, `文本块数量超过上限（${MAX_BLOCKS}），超出部分已截断`);
      return;
    }
    state.ctx.throwIfAborted();
    const local = child.local;
    if (local === "h") {
      const level = clampInt(parseIndexInt(child.attrLocal("outline-level"), 1), 1, 6);
      blocks.push({ type: "heading", level, text: textOf(child, state) });
    } else if (local === "p") {
      blocks.push({ type: "paragraph", text: textOf(child, state) });
    } else if (local === "list") {
      blocks.push(parseList(child, state));
    } else if (local === "table") {
      blocks.push(parseTextTable(child, state));
    } else if (SKIP_BLOCK_LOCALS[local]) {
      continue;
    } else {
      walkTextBlocks(child, blocks, state);
    }
  }
}

/** 表格单元格文本：递归收集内部 text:p / text:h（用换行拼接）；跳过嵌套表与批注 */
function collectCellParagraphs(el: XmlElement, out: string[], state: ParseState): void {
  for (const child of el.children) {
    const local = child.local;
    if (local === "p" || local === "h") {
      out.push(textOf(child, state));
    } else if (local === "table" || SKIP_TEXT_LOCALS[local]) {
      continue;
    } else {
      collectCellParagraphs(child, out, state);
    }
  }
}

function cellParagraphText(cellEl: XmlElement, state: ParseState): string {
  const out: string[] = [];
  collectCellParagraphs(cellEl, out, state);
  return out.join("\n");
}

function parseTextTable(tableEl: XmlElement, state: ParseState): OdfTableBlock {
  const matrix = collectTableMatrix(tableEl, MAX_TABLE_ROWS, MAX_TABLE_COLS, cellParagraphText, state, "表格", Infinity);
  return { type: "table", rows: matrix.rows };
}

type CellTextFn = (cell: XmlElement, state: ParseState) => string;

interface TableMatrix {
  rows: string[][];
  truncated: boolean;
  cellCount: number;
}

/**
 * 读取一行单元格：
 * - table:number-columns-repeated 重复展开，行尾空重复列丢弃
 * - 单行最多 maxCols 列，超出截断并标记 truncated
 */
function readRowCells(
  rowEl: XmlElement,
  maxCols: number,
  cellTextFn: CellTextFn,
  state: ParseState
): { cells: string[]; truncated: boolean } {
  const cells: string[] = [];
  let pending = 0;
  let truncated = false;
  for (const cell of rowEl.children) {
    const local = cell.local;
    if (local !== "table-cell" && local !== "covered-table-cell") continue;
    const repeatRaw = parseIndexInt(cell.attrLocal("number-columns-repeated"), 1);
    const repeat = clampInt(repeatRaw, 1, MAX_REPEAT_GUARD);
    const text = cellTextFn(cell, state);
    if (text === "") {
      pending = Math.min(pending + repeat, MAX_REPEAT_GUARD);
      continue;
    }
    // 先补上挂起的空单元格，再写入非空单元格
    const fill = Math.min(pending, Math.max(0, maxCols - cells.length));
    for (let i = 0; i < fill; i++) cells.push("");
    pending = 0;
    if (cells.length >= maxCols) {
      truncated = true;
      continue;
    }
    const room = maxCols - cells.length;
    const take = Math.min(repeat, room);
    for (let i = 0; i < take; i++) cells.push(text);
    if (take < repeat) truncated = true;
  }
  return { cells, truncated };
}

/**
 * 解析表格为二维字符串矩阵（ODT 与 ODS 共用）：
 * - 行元素 table:table-row（递归穿透 table-header-rows / table-row-group / table-rows）
 * - table:number-rows-repeated 重复展开；整行空的重复行延迟处理，尾随空行丢弃
 * - 最多 maxRows 行 × maxCols 列，且受总单元格数 maxCells 约束，超出截断并告警 odf.limit
 */
function collectTableMatrix(
  tableEl: XmlElement,
  maxRows: number,
  maxCols: number,
  cellTextFn: CellTextFn,
  state: ParseState,
  label: string,
  maxCells: number
): TableMatrix {
  const rows: string[][] = [];
  let truncated = false;
  let stopped = false;
  let pendingEmptyRows = 0;
  let cellsTotal = 0;

  function flushPending(): void {
    if (pendingEmptyRows <= 0) return;
    const room = maxRows - rows.length;
    if (pendingEmptyRows > room) {
      truncated = true;
      pendingEmptyRows = 0;
      while (rows.length < maxRows) rows.push([]);
      stopped = true;
      return;
    }
    for (let i = 0; i < pendingEmptyRows; i++) rows.push([]);
    pendingEmptyRows = 0;
  }

  function appendRow(cells: string[], repeat: number): void {
    if (stopped) return;
    if (cells.length === 0) {
      pendingEmptyRows = Math.min(pendingEmptyRows + repeat, MAX_REPEAT_GUARD);
      return;
    }
    flushPending();
    if (stopped) return;
    if (rows.length >= maxRows) {
      truncated = true;
      stopped = true;
      return;
    }
    let take = Math.min(repeat, maxRows - rows.length);
    if (maxCells !== Infinity) {
      const left = maxCells - cellsTotal;
      if (left < cells.length) {
        truncated = true;
        stopped = true;
        return;
      }
      const cellRows = Math.floor(left / cells.length);
      if (cellRows < take) take = cellRows;
    }
    for (let i = 0; i < take; i++) {
      rows.push(cells.slice());
      cellsTotal += cells.length;
    }
    if (take < repeat) {
      truncated = true;
      stopped = true;
    }
  }

  function visit(container: XmlElement): void {
    for (const child of container.children) {
      if (stopped) return;
      state.ctx.throwIfAborted();
      const local = child.local;
      if (local === "table-row") {
        const repeatRaw = parseIndexInt(child.attrLocal("number-rows-repeated"), 1);
        const repeat = clampInt(repeatRaw, 1, MAX_REPEAT_GUARD);
        const row = readRowCells(child, maxCols, cellTextFn, state);
        if (row.truncated) truncated = true;
        appendRow(row.cells, repeat);
      } else if (local === "table-header-rows" || local === "table-row-group" || local === "table-rows") {
        visit(child);
      }
      // 其余子元素（嵌套表、列定义、图形等）跳过
    }
  }

  visit(tableEl);
  if (truncated) {
    markLimit(state, `${label}内容超过预览上限（${maxRows} 行 × ${maxCols} 列），超出部分已截断`);
  }
  return { rows, truncated, cellCount: cellsTotal };
}

/** 递归查找全部 table:table（不进入已命中的表内部），返回是否超过上限 */
function collectTables(container: XmlElement, out: XmlElement[], limit: number): boolean {
  let overflow = false;
  function visit(el: XmlElement): void {
    if (overflow) return;
    for (const child of el.children) {
      if (overflow) return;
      if (child.local === "table") {
        if (out.length >= limit) {
          overflow = true;
          return;
        }
        out.push(child);
        continue;
      }
      visit(child);
    }
  }
  visit(container);
  return overflow;
}

function parseTextDocument(root: XmlElement, title: string, lang: string, state: ParseState): OdfTextDoc {
  const body = root.find("body");
  const textBody = body ? body.find("text") : undefined;
  if (!body || !textBody) throw corrupt("OpenDocument 文本文档缺少 office:text 结构");
  const blocks: OdfBlock[] = [];
  walkTextBlocks(textBody, blocks, state);
  const doc: OdfTextDoc = {
    format: "odt",
    kind: "text",
    title,
    blocks,
    truncated: state.truncated
  };
  if (lang) doc.lang = lang;
  return doc;
}

function parseSheetDocument(root: XmlElement, title: string, state: ParseState): OdfSheetDoc {
  const body = root.find("body");
  const spreadsheet = body ? body.find("spreadsheet") : undefined;
  if (!body || !spreadsheet) throw corrupt("OpenDocument 电子表格缺少 office:spreadsheet 结构");
  const tableEls: XmlElement[] = [];
  if (collectTables(spreadsheet, tableEls, MAX_SHEETS)) {
    markLimit(state, `工作表数量超过上限（${MAX_SHEETS}），超出部分已截断`);
  }
  const sheets: OdfSheet[] = [];
  let totalCells = 0;
  for (let i = 0; i < tableEls.length; i++) {
    state.ctx.throwIfAborted();
    if (totalCells >= MAX_SHEET_CELLS) {
      markLimit(state, `电子表格单元格总数超过上限（${MAX_SHEET_CELLS}），其余工作表已截断`);
      break;
    }
    const tableEl = tableEls[i];
    const rawName = (tableEl.attrLocal("name") ?? "").trim();
    const matrix = collectTableMatrix(
      tableEl,
      MAX_SHEET_ROWS,
      MAX_SHEET_COLS,
      cellParagraphText,
      state,
      "工作表",
      MAX_SHEET_CELLS - totalCells
    );
    totalCells += matrix.cellCount;
    sheets.push({
      name: rawName || `Sheet${i + 1}`,
      rows: matrix.rows,
      truncated: matrix.truncated
    });
  }
  return {
    format: "ods",
    kind: "sheet",
    title,
    sheets,
    truncated: state.truncated
  };
}

/** 幻灯片页面中不展示的子树：演讲者备注、批注、修订等 */
const SKIP_SLIDE_LOCALS: Record<string, boolean> = {
  notes: true,
  annotation: true,
  "annotation-end": true,
  note: true,
  "tracked-changes": true,
  forms: true,
  "soft-page-break": true
};

interface ParagraphFlag {
  hit: boolean;
}

function collectSlideParagraphs(el: XmlElement, out: string[], state: ParseState, flag: ParagraphFlag): void {
  for (const child of el.children) {
    if (out.length >= MAX_SLIDE_PARAGRAPHS) {
      flag.hit = true;
      return;
    }
    const local = child.local;
    if (local === "p" || local === "h") {
      const text = textOf(child, state);
      if (text !== "") out.push(text);
    } else if (SKIP_SLIDE_LOCALS[local]) {
      continue;
    } else {
      collectSlideParagraphs(child, out, state, flag);
    }
  }
}

/** 递归查找全部 draw:page（不进入已命中的页内部），返回是否超过上限 */
function collectPages(container: XmlElement, out: XmlElement[], limit: number): boolean {
  let overflow = false;
  function visit(el: XmlElement): void {
    if (overflow) return;
    for (const child of el.children) {
      if (overflow) return;
      if (child.local === "page") {
        if (out.length >= limit) {
          overflow = true;
          return;
        }
        out.push(child);
        continue;
      }
      visit(child);
    }
  }
  visit(container);
  return overflow;
}

function parseSlideDocument(root: XmlElement, title: string, state: ParseState): OdfSlideDoc {
  const body = root.find("body");
  const presentation = body ? body.find("presentation") : undefined;
  if (!body || !presentation) throw corrupt("OpenDocument 演示文稿缺少 office:presentation 结构");
  const pageEls: XmlElement[] = [];
  if (collectPages(presentation, pageEls, MAX_SLIDE_PAGES)) {
    markLimit(state, `幻灯片页数超过上限（${MAX_SLIDE_PAGES}），超出部分已截断`);
  }
  const slides: OdfSlide[] = [];
  for (let i = 0; i < pageEls.length; i++) {
    state.ctx.throwIfAborted();
    const pageEl = pageEls[i];
    const name = (pageEl.attrLocal("name") ?? "").trim();
    const paragraphs: string[] = [];
    const flag: ParagraphFlag = { hit: false };
    collectSlideParagraphs(pageEl, paragraphs, state, flag);
    if (flag.hit) {
      markLimit(state, `单页文本段落超过上限（${MAX_SLIDE_PARAGRAPHS}），超出部分已截断`);
    }
    const styleName = (pageEl.attrLocal("style-name") ?? "").trim();
    const hidden =
      (styleName !== "" && state.hiddenSlideStyles[styleName] === true) ||
      (pageEl.attrLocal("visibility") ?? "").trim().toLowerCase() === "hidden";
    const slide: OdfSlide = { name, paragraphs };
    if (hidden) slide.hidden = true;
    slides.push(slide);
  }
  return {
    format: "odp",
    kind: "slide",
    title,
    slides
  };
}

/** 读取 meta.xml 中的 dc:title / dc:language；失败忽略 */
function readMeta(zip: ZipArchive, limits: ParseContext["limits"]): { title: string; lang: string } {
  const out = { title: "", lang: "" };
  if (!zip.has("meta.xml")) return out;
  try {
    const metaRoot = parseXml(zip.read("meta.xml"), {
      maxDepth: limits.maxXmlDepth,
      maxBytes: limits.maxXmlBytes
    });
    const metaEl = metaRoot.find("meta") ?? metaRoot;
    const titleEl = metaEl.find("title");
    if (titleEl) out.title = titleEl.text.trim();
    const langEl = metaEl.find("language");
    if (langEl) out.lang = langEl.text.trim();
  } catch {
    /* meta.xml 仅作元信息补充，解析失败忽略 */
  }
  return out;
}

/** 解析 OpenDocument 文档（ODT / ODS / ODP），在 Worker 中执行，不触碰 DOM */
export function parseOdf(buf: ArrayBuffer, ctx: ParseContext): OdfDoc {
  ctx.throwIfAborted();
  try {
    let zip: ZipArchive;
    if (ctx.zip) {
      zip = ctx.zip;
    } else {
      const data = new Uint8Array(buf);
      if (!isZipMagic(data)) throw corrupt("ODF 解析失败：文件不是有效的 ZIP 包");
      zip = new ZipArchive(buf, ctx.limits);
    }
    ctx.progress(0.1, "读取 OpenDocument 结构");

    let mime = "";
    if (zip.has("mimetype")) {
      try {
        mime = decodeText(zip.read("mimetype")).trim();
      } catch (err) {
        if (err instanceof OpenLoomFileViewerError && err.code !== "CORRUPT") throw err;
        mime = "";
      }
    }

    const state: ParseState = {
      ctx,
      truncated: false,
      warned: {},
      orderedStyles: {},
      hiddenSlideStyles: {}
    };

    let format = formatFromMime(mime);
    if (!format) {
      const isOdfMime = mime.indexOf(ODF_MIME_PREFIX) === 0;
      if (!zip.has("mimetype")) {
        warnOnce(state, "odf.structure", "ODF 包缺少 mimetype 条目，已按格式提示推断文档类型");
      } else if (isOdfMime) {
        warnOnce(state, "odf.structure", `未识别的 OpenDocument 子类型（${mime.slice(0, 64)}），已按格式提示推断`);
      } else {
        warnOnce(state, "odf.structure", "mimetype 条目不是 OpenDocument 类型，已按格式提示推断");
      }
      const hint =
        sniffByExt(ctx.format) ??
        sniffByExt(ctx.format ? ctx.format.toLowerCase() : undefined) ??
        sniffByExt(ctx.name ? extFromName(ctx.name) : undefined);
      if (!hint) {
        if (isOdfMime) {
          throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", `不支持的 OpenDocument 子类型：${mime.slice(0, 64)}`);
        }
        throw corrupt("ODF 解析失败：缺少 mimetype 且无法推断文档类型");
      }
      format = hint;
    }

    if (!zip.has("content.xml")) {
      throw corrupt("ODF 解析失败：压缩包中缺少 content.xml");
    }
    const content = parseXml(zip.read("content.xml"), {
      maxDepth: ctx.limits.maxXmlDepth,
      maxBytes: ctx.limits.maxXmlBytes
    });
    ctx.progress(0.4, "解析文档正文");

    const meta = readMeta(zip, ctx.limits);
    const rootLang = (content.attr("xml:lang") ?? content.attrLocal("lang") ?? meta.lang ?? "").trim();

    if (format === "odt") {
      if (zip.has("styles.xml")) {
        try {
          const stylesRoot = parseXml(zip.read("styles.xml"), {
            maxDepth: ctx.limits.maxXmlDepth,
            maxBytes: ctx.limits.maxXmlBytes
          });
          collectListStyles(stylesRoot, state.orderedStyles);
        } catch {
          /* 列表样式仅用于有序/无序推断，解析失败退化为按列表样式名判断 */
        }
      }
      collectListStyles(content, state.orderedStyles);
    } else if (format === "odp") {
      if (zip.has("styles.xml")) {
        try {
          const stylesRoot = parseXml(zip.read("styles.xml"), {
            maxDepth: ctx.limits.maxXmlDepth,
            maxBytes: ctx.limits.maxXmlBytes
          });
          collectHiddenSlideStyles(stylesRoot, state.hiddenSlideStyles);
        } catch {
          /* 隐藏页样式仅用于标记隐藏页，解析失败忽略 */
        }
      }
      collectHiddenSlideStyles(content, state.hiddenSlideStyles);
    }

    let doc: OdfDoc;
    if (format === "odt") {
      ctx.progress(0.6, "解析文字文档");
      doc = parseTextDocument(content, meta.title, rootLang, state);
    } else if (format === "ods") {
      ctx.progress(0.6, "解析电子表格");
      doc = parseSheetDocument(content, meta.title, state);
    } else {
      ctx.progress(0.6, "解析演示文稿");
      doc = parseSlideDocument(content, meta.title, state);
    }
    ctx.throwIfAborted();
    ctx.progress(1, "解析完成");
    return doc;
  } catch (err) {
    if (err instanceof OpenLoomFileViewerError) throw err;
    throw new OpenLoomFileViewerError(
      "CORRUPT",
      `ODF 解析失败：${err instanceof Error ? err.message : String(err)}`
    );
  }
}
