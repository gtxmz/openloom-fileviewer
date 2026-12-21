import {
  OpenLoomFileViewerError,
  decodeTextBytes,
  detectTextEncoding,
  type ParseContext
} from "@open-loom.com/fileviewer-core";
import type { SheetCell, SheetData, WorkbookDoc } from "../model";
import { MAX_SHEET_ROWS } from "../model";

const NUMERIC_RE = /^[+-]?(?:(?:0|[1-9]\d*)(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const MIN_COL_WIDTH_PX = 64;
const MAX_COL_WIDTH_PX = 360;
const DEFAULT_COL_WIDTH_PX = 64;
const DEFAULT_ROW_HEIGHT_PX = 20;

/** 仅对扩展名为 csv 且内容可判为文本的文件给出高于文本插件的权重 */
export function detectCsv(buf: ArrayBuffer, hint?: { ext?: string }): number {
  if (!hint || !hint.ext || hint.ext.toLowerCase() !== "csv") return 0;
  try {
    return detectTextEncoding(new Uint8Array(buf)).isText ? 60 : 0;
  } catch {
    return 0;
  }
}

function countDelimiterOutsideQuotes(line: string, delimiter: string): number {
  let inQuotes = false;
  let count = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        i++;
        continue;
      }
      inQuotes = !inQuotes;
    } else if (!inQuotes && ch === delimiter) {
      count++;
    }
  }
  return count;
}

function detectDelimiter(text: string): string {
  const candidates = [",", "\t", ";", "|"];
  // 只截取前 10 个非空行，避免对大 CSV 按行 split 出整份行数组
  const lines: string[] = [];
  const len = text.length;
  let start = 0;
  let i = 0;
  while (i < len && lines.length < 10) {
    const cc = text.charCodeAt(i);
    if (cc === 13 || cc === 10) {
      if (i > start) lines.push(text.slice(start, i));
      if (cc === 13 && i + 1 < len && text.charCodeAt(i + 1) === 10) i += 2;
      else i++;
      start = i;
    } else {
      i++;
    }
  }
  if (lines.length < 10 && start < len) lines.push(text.slice(start));
  if (lines.length === 0) return ",";
  let best = ",";
  let bestScore = -1;
  for (const delimiter of candidates) {
    const counts = lines.map(line => countDelimiterOutsideQuotes(line, delimiter));
    const nonZero = counts.filter(c => c > 0);
    if (nonZero.length === 0) continue;
    const consistent = nonZero.length === lines.length && nonZero.every(c => c === nonZero[0]);
    const min = Math.min.apply(null, nonZero);
    const total = nonZero.reduce((sum, c) => sum + c, 0);
    const score = (consistent ? 1_000_000 : 0) + min * 1_000 + total;
    if (score > bestScore) {
      bestScore = score;
      best = delimiter;
    }
  }
  return best;
}

function approximateTextWidthPx(text: string): number {
  let width = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    width += code > 0x2e80 ? 13 : 7;
  }
  return width;
}

function parseCsvCell(value: string): SheetCell {
  const isNumeric = NUMERIC_RE.test(value) && isFinite(Number(value));
  if (isNumeric) {
    return { v: value, type: "n", raw: Number(value) };
  }
  return { v: value, type: "s" };
}

/** 解析 CSV 文本为单工作表工作簿（自动识别 UTF-8/UTF-16/GBK 与常见分隔符） */
export function parseCsv(buf: ArrayBuffer, ctx: ParseContext): WorkbookDoc {
  ctx.throwIfAborted();
  ctx.progress(0, "读取 CSV");
  const bytes = new Uint8Array(buf);
  const detection = detectTextEncoding(bytes);
  if (!detection.isText) {
    throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "不是可预览的 CSV 文本文件");
  }
  const text = decodeTextBytes(bytes, detection.encoding);
  const delimiter = detectDelimiter(text);
  const delimCode = delimiter.charCodeAt(0);

  // 单趟解析并直接构建单元格；仅物化预览上限内的行，超出部分只计数（供 sheet.truncated 告警）
  const rows: Record<number, Record<number, SheetCell>> = {};
  const colMaxTextWidth: number[] = [];
  let maxRow = 0;
  let maxCol = 0;
  let hasRows = false;
  let recordCount = 0;
  let colIndex = 0;
  let currentRow: Record<number, SheetCell> | null = null;
  let currentRowHasCell = false;
  let unclosedQuote = false;

  const commitField = (value: string): void => {
    if (recordCount < MAX_SHEET_ROWS && value !== "") {
      if (!currentRow) currentRow = {};
      const textWidth = approximateTextWidthPx(value) + 14;
      if (colMaxTextWidth[colIndex] === undefined || textWidth > colMaxTextWidth[colIndex]) {
        colMaxTextWidth[colIndex] = textWidth;
      }
      currentRow[colIndex] = parseCsvCell(value);
      currentRowHasCell = true;
    }
    colIndex++;
  };
  const commitRecord = (): void => {
    hasRows = true;
    if (recordCount > maxRow) maxRow = recordCount;
    if (colIndex > 0 && colIndex - 1 > maxCol) maxCol = colIndex - 1;
    if (recordCount < MAX_SHEET_ROWS && currentRow && currentRowHasCell) rows[recordCount] = currentRow;
    recordCount++;
    currentRow = null;
    currentRowHasCell = false;
    colIndex = 0;
  };

  let i = 0;
  const len = text.length;
  let nextCheck = 0;
  let field = "";
  let fieldHasContent = false;
  let inQuotes = false;
  while (i < len) {
    if (i >= nextCheck) {
      ctx.throwIfAborted();
      ctx.progress(Math.min(0.95, i / len), "解析 CSV");
      nextCheck = i + 16384;
    }
    if (inQuotes) {
      const q = text.indexOf('"', i);
      if (q < 0) {
        const chunk = text.slice(i);
        field = fieldHasContent ? field + chunk : chunk;
        fieldHasContent = true;
        i = len;
        break;
      }
      if (q > i) {
        const chunk = text.slice(i, q);
        field = fieldHasContent ? field + chunk : chunk;
        fieldHasContent = true;
      }
      if (q + 1 < len && text.charCodeAt(q + 1) === 34) {
        field = fieldHasContent ? field + '"' : '"';
        fieldHasContent = true;
        i = q + 2;
      } else {
        inQuotes = false;
        i = q + 1;
      }
      continue;
    }
    if (!fieldHasContent && text.charCodeAt(i) === 34) {
      inQuotes = true;
      i++;
      continue;
    }
    let j = i;
    while (j < len) {
      if (j >= nextCheck) {
        ctx.throwIfAborted();
        ctx.progress(Math.min(0.95, j / len), "解析 CSV");
        nextCheck = j + 16384;
      }
      const cc = text.charCodeAt(j);
      if (cc === delimCode || cc === 13 || cc === 10) break;
      j++;
    }
    if (j > i) {
      const chunk = text.slice(i, j);
      field = fieldHasContent ? field + chunk : chunk;
      fieldHasContent = true;
    }
    i = j;
    if (i >= len) break;
    const cc = text.charCodeAt(i);
    if (cc === delimCode) {
      commitField(field);
      field = "";
      fieldHasContent = false;
      i++;
      continue;
    }
    if (cc === 13 && text.charCodeAt(i + 1) === 10) i += 2;
    else i++;
    commitField(field);
    field = "";
    fieldHasContent = false;
    commitRecord();
  }
  unclosedQuote = inQuotes;
  if (fieldHasContent || colIndex > 0) {
    commitField(field);
    commitRecord();
  }
  if (!hasRows) {
    maxRow = 0;
    maxCol = 0;
  }
  if (unclosedQuote) {
    ctx.warn("csv.quote", "CSV 存在未闭合的引号，已按剩余文本容错解析");
  }

  const colWidths: Record<number, number> = {};
  let hasColWidths = false;
  for (let c = 0; c < colMaxTextWidth.length; c++) {
    if (colMaxTextWidth[c] === undefined) continue;
    colWidths[c] = Math.min(
      MAX_COL_WIDTH_PX,
      Math.max(MIN_COL_WIDTH_PX, Math.ceil(colMaxTextWidth[c]))
    );
    hasColWidths = true;
  }

  const sheet: SheetData = {
    name: "Sheet1",
    rows,
    defaultColWidthPx: DEFAULT_COL_WIDTH_PX,
    defaultRowHeightPx: DEFAULT_ROW_HEIGHT_PX,
    maxRow,
    maxCol
  };
  if (hasColWidths) sheet.colWidths = colWidths;

  ctx.progress(1, "解析完成");
  return {
    format: "csv",
    sheets: [sheet],
    styles: [{}]
  };
}
