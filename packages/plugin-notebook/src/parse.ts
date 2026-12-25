import {
  OpenLoomFileViewerError,
  decodeText,
  type DetectHint,
  type ParseContext
} from "@open-loom.com/fileviewer-core";
import type { NotebookCell, NotebookDoc, NotebookOutput } from "./model";

/** 扩展名别名表：键为小写扩展名（不带点） */
const EXT_MAP: Record<string, string> = {
  ipynb: "ipynb"
};

export const NOTEBOOK_EXTENSIONS = Object.keys(EXT_MAP);
/** 插件的 formats 来源：必须覆盖全部别名扩展名 */
export const PLUGIN_FORMATS = NOTEBOOK_EXTENSIONS;

/** 单个单元格输出数据上限（文本按字符数、图片按字节数近似计） */
export const MAX_CELL_OUTPUT_BYTES = 20 * 1024 * 1024;
/** 整份笔记本输出数据总上限 */
export const MAX_TOTAL_OUTPUT_BYTES = 20 * 1024 * 1024;

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/* ------------------------------------------------------------------ */
/* Base64 解码（手写，带限额）                                          */
/* ------------------------------------------------------------------ */

const B64_LOOKUP = (() => {
  const table = new Int16Array(256);
  for (let i = 0; i < 256; i++) table[i] = -1;
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let i = 0; i < chars.length; i++) table[chars.charCodeAt(i)] = i;
  return table;
})();

function estimateBase64Bytes(input: string): number {
  const len = input.length;
  let valid = 0;
  for (let i = 0; i < len; i++) {
    const c = input.charCodeAt(i);
    if (c === 61 /* = */) break;
    if (c < 256 && B64_LOOKUP[c] >= 0) valid++;
  }
  return Math.floor((valid * 3) / 4);
}

/** base64 解码，最多输出 limit 字节；超出时截断并标记 truncated */
function decodeBase64Limited(input: string, limit: number): { bytes: Uint8Array; truncated: boolean } {
  const estimated = estimateBase64Bytes(input);
  const cap = Math.max(0, Math.min(estimated, Math.floor(limit)));
  if (cap <= 0) return { bytes: new Uint8Array(0), truncated: estimated > 0 };
  const out = new Uint8Array(cap);
  let outLen = 0;
  let acc = 0;
  let bits = 0;
  let truncated = estimated > cap;
  const len = input.length;
  for (let i = 0; i < len; i++) {
    const c = input.charCodeAt(i);
    if (c === 61 /* = */) break;
    const v = c < 256 ? B64_LOOKUP[c] : -1;
    if (v < 0) continue;
    acc = ((acc << 6) | v) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      if (outLen >= cap) {
        truncated = true;
        break;
      }
      out[outLen++] = (acc >> bits) & 0xff;
    }
  }
  return { bytes: out.slice(0, outLen), truncated };
}

/* ------------------------------------------------------------------ */
/* 预算与文本工具                                                      */
/* ------------------------------------------------------------------ */

interface Budget {
  cellRemaining: number;
  totalRemaining: number;
}

function toStringValue(v: unknown): string | undefined {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) {
    const parts: string[] = [];
    for (let i = 0; i < v.length; i++) {
      const item = v[i];
      if (typeof item === "string") parts.push(item);
      else if (item !== undefined && item !== null) parts.push(String(item));
    }
    return parts.join("");
  }
  return undefined;
}

/** 截断位置不落在代理对中间 */
function safeCut(text: string, cut: number): number {
  if (cut <= 0) return 0;
  if (cut >= text.length) return text.length;
  let c = cut;
  const code = text.charCodeAt(c - 1);
  if (code >= 0xd800 && code <= 0xdbff) c--;
  return c;
}

function limitMessage(scope: string): string {
  return `${scope}输出超过上限（单单元格与总量上限 ${MAX_TOTAL_OUTPUT_BYTES} 字符），已截断`;
}

/** 文本输出按预算截断并扣减；返回截断后的文本 */
function admitText(text: string, budget: Budget, warnLimit: (msg: string) => void): string {
  const size = text.length;
  if (size <= budget.cellRemaining && size <= budget.totalRemaining) {
    budget.cellRemaining -= size;
    budget.totalRemaining -= size;
    return text;
  }
  const allowed = Math.max(0, Math.min(size, budget.cellRemaining, budget.totalRemaining));
  budget.cellRemaining -= allowed;
  budget.totalRemaining -= allowed;
  warnLimit(limitMessage("单元格"));
  return text.slice(0, safeCut(text, allowed));
}

/* ------------------------------------------------------------------ */
/* detect                                                              */
/* ------------------------------------------------------------------ */

function asciiIndex(bytes: Uint8Array, needle: string, from: number, to: number): number {
  const n = needle.length;
  if (n === 0) return from;
  const first = needle.charCodeAt(0);
  const end = to - n;
  for (let i = from; i <= end; i++) {
    if (bytes[i] !== first) continue;
    let j = 1;
    while (j < n && bytes[i + j] === needle.charCodeAt(j)) j++;
    if (j === n) return i;
  }
  return -1;
}

/** 在字节区间内查找 `"key"` 后跟可选空白与冒号（JSON 对象键） */
function hasJsonKey(bytes: Uint8Array, key: string, from: number, to: number): boolean {
  const quoted = `"${key}"`;
  let i = from;
  while (i < to) {
    const idx = asciiIndex(bytes, quoted, i, to);
    if (idx < 0) return false;
    let j = idx + quoted.length;
    while (j < to && (bytes[j] === 0x20 || bytes[j] === 0x09 || bytes[j] === 0x0a || bytes[j] === 0x0d)) j++;
    if (j < to && bytes[j] === 0x3a /* : */) return true;
    i = idx + 1;
  }
  return false;
}

function looksLikeNotebook(buf: ArrayBuffer): boolean {
  try {
    const bytes = new Uint8Array(buf);
    if (bytes.length < 16) return false;
    let start = 0;
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
    while (
      start < bytes.length &&
      (bytes[start] === 0x20 || bytes[start] === 0x09 || bytes[start] === 0x0a || bytes[start] === 0x0d)
    ) {
      start++;
    }
    if (bytes[start] !== 0x7b /* { */) return false;
    // 必须同时出现 cells 与 nbformat 键，普通 JSON 不命中；
    // 键顺序不固定，nbformat 可能位于文件末尾（大 notebook 会超出前若干 KB），需整体查找
    return hasJsonKey(bytes, "cells", start, bytes.length) && hasJsonKey(bytes, "nbformat", start, bytes.length);
  } catch {
    return false;
  }
}

/** 插件 detect：ipynb JSON 结构特征返回 100，扩展名兜底返回 1，否则 0；绝不抛错 */
export function detectNotebook(buf: ArrayBuffer, hint?: DetectHint): number {
  if (looksLikeNotebook(buf)) return 100;
  if (hint?.ext && hasOwn(EXT_MAP, hint.ext.toLowerCase())) return 1;
  return 0;
}

/* ------------------------------------------------------------------ */
/* parse                                                               */
/* ------------------------------------------------------------------ */

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function parseOutput(
  raw: unknown,
  ctx: ParseContext,
  budget: Budget,
  warnLimit: (msg: string) => void
): NotebookOutput | null {
  if (!isPlainObject(raw)) {
    ctx.warn("notebook.output", "忽略非对象的单元格输出");
    return null;
  }
  const type = typeof raw.output_type === "string" ? raw.output_type : "";
  if (type === "stream") {
    const name = typeof raw.name === "string" && raw.name ? raw.name : "stdout";
    const text = toStringValue(raw.text) ?? "";
    return { kind: "stream", name, text: admitText(text, budget, warnLimit) };
  }
  if (type === "error") {
    let text = toStringValue(raw.traceback);
    if (text === undefined || text.length === 0) {
      const ename = typeof raw.ename === "string" ? raw.ename : "";
      const evalue = typeof raw.evalue === "string" ? raw.evalue : "";
      text = ename && evalue ? `${ename}: ${evalue}` : ename || evalue;
    }
    const name = typeof raw.ename === "string" && raw.ename ? raw.ename : "error";
    return { kind: "error", name, text: admitText(text, budget, warnLimit) };
  }
  if (type === "execute_result" || type === "display_data") {
    const data = raw.data;
    if (!isPlainObject(data)) return null;
    // 图片优先：同时含 text/plain 与 image/png（如 matplotlib）时优先展示图；
    // 无图片时依次回退 text/plain、text/html（text/html 作为纯文本展示）。
    const png = toStringValue(data["image/png"]);
    const jpeg = toStringValue(data["image/jpeg"]);
    let imageMime: string | null = null;
    let imageB64 = "";
    if (png !== undefined && png.trim().length > 0) {
      imageMime = "image/png";
      imageB64 = png;
    } else if (jpeg !== undefined && jpeg.trim().length > 0) {
      imageMime = "image/jpeg";
      imageB64 = jpeg;
    }
    if (imageMime !== null) {
      const allowed = Math.max(0, Math.min(budget.cellRemaining, budget.totalRemaining));
      const decoded = decodeBase64Limited(imageB64, allowed);
      if (decoded.truncated || decoded.bytes.length > allowed) {
        warnLimit(limitMessage("图片"));
        return null;
      }
      if (decoded.bytes.length === 0) {
        ctx.warn("notebook.output", "图片输出数据为空或无法解码，已忽略");
        return null;
      }
      budget.cellRemaining -= decoded.bytes.length;
      budget.totalRemaining -= decoded.bytes.length;
      return { kind: "image", mime: imageMime, data: decoded.bytes };
    }
    const plain = toStringValue(data["text/plain"]);
    const html = toStringValue(data["text/html"]);
    if (plain !== undefined && plain.length > 0) {
      return { kind: "text", mime: "text/plain", text: admitText(plain, budget, warnLimit) };
    }
    if (html !== undefined && html.length > 0) {
      return { kind: "text", mime: "text/html", text: admitText(html, budget, warnLimit) };
    }
    if (plain !== undefined) {
      return { kind: "text", mime: "text/plain", text: "" };
    }
    return null;
  }
  if (type === "update_display_data") {
    // 动态刷新显示在静态预览中无法关联目标，忽略
    return null;
  }
  ctx.warn("notebook.output", `忽略未知的输出类型：${type || "(空)"}`);
  return null;
}

function parseCell(
  raw: unknown,
  ctx: ParseContext,
  budget: Budget,
  warnLimit: (msg: string) => void
): NotebookCell | null {
  if (!isPlainObject(raw)) {
    ctx.warn("notebook.cell", "忽略非对象的单元格");
    return null;
  }
  const rawType = typeof raw.cell_type === "string" ? raw.cell_type : "";
  let cellType: "markdown" | "code" | "raw";
  if (rawType === "markdown" || rawType === "code" || rawType === "raw") {
    cellType = rawType;
  } else {
    cellType = "raw";
    ctx.warn("notebook.cell", `未知单元格类型 "${rawType}"，按原始内容展示`);
  }
  const source = toStringValue(raw.source) ?? "";
  const cell: NotebookCell = { cellType, source, outputs: [] };
  if (cellType !== "code") return cell;
  if (typeof raw.execution_count === "number" && isFinite(raw.execution_count)) {
    cell.executionCount = raw.execution_count;
  }
  budget.cellRemaining = MAX_CELL_OUTPUT_BYTES;
  const rawOutputs = raw.outputs;
  if (Array.isArray(rawOutputs)) {
    for (let i = 0; i < rawOutputs.length; i++) {
      ctx.throwIfAborted();
      const out = parseOutput(rawOutputs[i], ctx, budget, warnLimit);
      if (out) cell.outputs.push(out);
    }
  }
  return cell;
}

function readMetadata(meta: Record<string, unknown>): { language?: string; kernelName?: string } {
  const result: { language?: string; kernelName?: string } = {};
  const langInfo = meta.language_info;
  if (isPlainObject(langInfo)) {
    const name = langInfo.name;
    if (typeof name === "string" && name.trim().length > 0) result.language = name.trim();
  }
  const kernelspec = meta.kernelspec;
  if (isPlainObject(kernelspec)) {
    if (!result.language && typeof kernelspec.language === "string" && kernelspec.language.trim().length > 0) {
      result.language = kernelspec.language.trim();
    }
    if (typeof kernelspec.name === "string" && kernelspec.name.trim().length > 0) {
      result.kernelName = kernelspec.name.trim();
    } else if (typeof kernelspec.display_name === "string" && kernelspec.display_name.trim().length > 0) {
      result.kernelName = kernelspec.display_name.trim();
    }
  }
  return result;
}

export function parseNotebook(buf: ArrayBuffer, ctx: ParseContext): NotebookDoc {
  ctx.throwIfAborted();
  const bytes = new Uint8Array(buf);
  if (bytes.length === 0) {
    throw new OpenLoomFileViewerError("CORRUPT", "笔记本文件为空");
  }
  let text: string;
  try {
    text = decodeText(bytes);
  } catch {
    throw new OpenLoomFileViewerError("CORRUPT", "笔记本文件文本解码失败");
  }
  if (text.length > 0 && text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new OpenLoomFileViewerError(
      "CORRUPT",
      `笔记本 JSON 解析失败：${err instanceof Error ? err.message : String(err)}`
    );
  }
  ctx.progress(0.25, "校验笔记本结构");
  if (!isPlainObject(parsed)) {
    throw new OpenLoomFileViewerError("CORRUPT", "笔记本顶层不是 JSON 对象");
  }
  if (!Array.isArray(parsed.cells)) {
    throw new OpenLoomFileViewerError("CORRUPT", "笔记本缺少 cells 数组");
  }
  const nbformat = typeof parsed.nbformat === "number" && isFinite(parsed.nbformat) ? parsed.nbformat : 0;
  const meta = isPlainObject(parsed.metadata) ? parsed.metadata : {};
  const { language, kernelName } = readMetadata(meta);

  let limitWarned = false;
  const warnLimit = (msg: string): void => {
    if (limitWarned) return;
    limitWarned = true;
    ctx.warn("notebook.limit", msg);
  };
  const budget: Budget = {
    cellRemaining: MAX_CELL_OUTPUT_BYTES,
    totalRemaining: MAX_TOTAL_OUTPUT_BYTES
  };
  const cells: NotebookCell[] = [];
  const rawCells = parsed.cells as unknown[];
  for (let i = 0; i < rawCells.length; i++) {
    ctx.throwIfAborted();
    const cell = parseCell(rawCells[i], ctx, budget, warnLimit);
    if (cell) cells.push(cell);
    ctx.progress(0.25 + (0.7 * (i + 1)) / rawCells.length, "解析单元格");
  }
  ctx.progress(1, "完成");
  const doc: NotebookDoc = {
    format: "ipynb",
    nbformat,
    cellCount: cells.length,
    cells
  };
  if (language !== undefined) doc.language = language;
  if (kernelName !== undefined) doc.kernelName = kernelName;
  return doc;
}
