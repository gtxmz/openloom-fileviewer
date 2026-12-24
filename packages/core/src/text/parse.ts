import { OpenLoomFileViewerError } from "../errors";
import type { ParseContext } from "../plugin";
import { decodeTextBytes, detectTextEncoding, type TextEncoding } from "./detect";
import { detectLogHeader, LOG_LEVEL_NONE } from "./log";
import { detectTextLanguage, type TextLanguage } from "./language";
import { advanceVueBlock, createJsxScanState, createVueBlockState, encodeJsxState, tokenizeTextLine, vueBlockMode } from "./syntax";

export interface TextDoc {
  format: "text";
  language: TextLanguage;
  encoding: TextEncoding;
  text: string;
  lineStarts: Uint32Array;
  /** 每行日志级别（仅 log 语言填充，续行继承最近一个头行的级别） */
  lineLevels: Uint8Array;
  /** 每行高亮语言/状态模式：vue 为 0 标记、1 JS、2 TS、3 CSS；jsx/tsx 为行首 JSX 扫描状态（见 encodeJsxState） */
  lineModes?: Uint8Array;
  lineCount: number;
  totalBytes: number;
  previewBytes: number;
  truncated: boolean;
  prettified: boolean;
  jsonError?: string;
}

/** JSON 美化允许的最大字符数，超出时跳过美化以避免长时间阻塞主线程/Worker */
export const TEXT_JSON_PRETTY_MAX_CHARS = 4 * 1024 * 1024;

export function buildLineStarts(text: string): Uint32Array {
  if (!text) return new Uint32Array(0);
  const starts: number[] = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10 && i + 1 < text.length) starts.push(i + 1);
  }
  return Uint32Array.from(starts);
}

export function getTextLine(text: string, lineStarts: Uint32Array, index: number): string {
  if (index < 0 || index >= lineStarts.length) return "";
  const start = lineStarts[index];
  let end: number;
  if (index + 1 < lineStarts.length) {
    end = lineStarts[index + 1] - 1;
  } else {
    end = text.length;
    if (end > start && text.charCodeAt(end - 1) === 10) end--;
  }
  if (end < start) end = start;
  return text.slice(start, end);
}

function normalizeNewlines(text: string): string {
  return text.indexOf("\r") < 0 ? text : text.replace(/\r\n?/g, "\n");
}

/**
 * 解析文本文件：内容嗅探/编码判定 → 超限截断 → 换行归一 → 语言识别 → JSON 美化 → 日志行级别。
 * 不触碰 DOM，可在 Worker 中执行。
 */
export function parseText(buf: ArrayBuffer, ctx: ParseContext): TextDoc {
  ctx.throwIfAborted();
  const bytes = new Uint8Array(buf);
  const totalBytes = bytes.length;
  const detection = detectTextEncoding(bytes);
  if (!detection.isText) {
    throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "文件内容不是可预览的文本");
  }
  const encoding = detection.encoding;
  const limit = Math.max(1, Math.floor(ctx.limits.maxTextBytes));

  let sliceBytes = bytes;
  let truncated = false;
  if (bytes.length > limit) {
    truncated = true;
    let cut = limit;
    if (encoding === "utf-16le" || encoding === "utf-16be") {
      cut -= cut % 2;
      // 保留 BOM 以便正确解码
      if (cut < 2) cut = Math.min(bytes.length, 2);
    }
    sliceBytes = bytes.subarray(0, Math.max(0, cut));
  }

  let text = decodeTextBytes(sliceBytes, encoding);
  if (truncated) {
    // 截断边界可能落在多字节/双字节字符中间，去掉末尾替换符
    text = text.replace(/\uFFFD+$/, "");
    // 尽量在最后一个完整换行处收尾，避免展示半行
    const lastNewline = text.lastIndexOf("\n");
    if (lastNewline >= 0 && lastNewline < text.length - 1) text = text.slice(0, lastNewline + 1);
  }
  text = normalizeNewlines(text);

  const language = detectTextLanguage({ name: ctx.name, ext: ctx.format, text });

  let prettified = false;
  let jsonError: string | undefined;
  if (language === "json" && text.trim().length > 0) {
    if (truncated) {
      ctx.warn("text.json", "JSON 内容过大已被截断，未执行美化，按原文展示");
    } else if (text.length > TEXT_JSON_PRETTY_MAX_CHARS) {
      ctx.warn("text.json", "JSON 内容过大，已跳过美化并按原文展示");
    } else {
      try {
        const parsed = JSON.parse(text);
        text = JSON.stringify(parsed, null, 2);
        prettified = true;
      } catch (err) {
        jsonError = err instanceof Error ? err.message : String(err);
        ctx.warn("text.json", "JSON 解析失败，已按原文展示", { message: jsonError });
      }
    }
  }

  const lineStarts = buildLineStarts(text);
  const lineCount = lineStarts.length;
  const lineLevels = new Uint8Array(lineCount);
  if (language === "log") {
    let current = LOG_LEVEL_NONE;
    for (let i = 0; i < lineCount; i++) {
      if ((i & 1023) === 0) ctx.throwIfAborted();
      const line = getTextLine(text, lineStarts, i);
      const header = detectLogHeader(line);
      if (header) current = header.level;
      lineLevels[i] = current;
    }
  }
  let lineModes: Uint8Array | undefined;
  if (language === "vue") {
    lineModes = new Uint8Array(lineCount);
    const state = createVueBlockState();
    for (let i = 0; i < lineCount; i++) {
      if ((i & 1023) === 0) ctx.throwIfAborted();
      lineModes[i] = vueBlockMode(advanceVueBlock(getTextLine(text, lineStarts, i), state));
    }
  } else if (language === "jsx" || language === "tsx") {
    lineModes = new Uint8Array(lineCount);
    const state = createJsxScanState();
    for (let i = 0; i < lineCount; i++) {
      if ((i & 1023) === 0) ctx.throwIfAborted();
      lineModes[i] = encodeJsxState(state);
      tokenizeTextLine(getTextLine(text, lineStarts, i), language, state);
    }
  }

  if (truncated) {
    ctx.warn(
      "text.truncated",
      `文本过大，仅展示前 ${sliceBytes.length} 字节（共 ${totalBytes} 字节）`,
      { totalBytes, previewBytes: sliceBytes.length, limit }
    );
  }

  ctx.throwIfAborted();
  return {
    format: "text",
    language,
    encoding,
    text,
    lineStarts,
    lineLevels,
    lineModes,
    lineCount,
    totalBytes,
    previewBytes: sliceBytes.length,
    truncated,
    prettified,
    jsonError
  };
}
