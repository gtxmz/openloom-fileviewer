import {
  OpenLoomFileViewerError,
  type DetectHint,
  type ParseContext
} from "@open-loom.com/fileviewer-core";
import type { EmailAttachment, EmailDoc } from "./model";

/** 扩展名别名表：键为小写扩展名（不带点） */
const EXT_MAP: Record<string, string> = {
  eml: "eml"
};

export const EMAIL_EXTENSIONS = Object.keys(EXT_MAP);
/** 插件的 formats 来源：必须覆盖全部别名扩展名 */
export const PLUGIN_FORMATS = EMAIL_EXTENSIONS;

/** 单附件数据上限：超过则丢弃 data 并告警 */
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
/** 附件数据总大小上限：超过则丢弃多余附件 data 并告警 */
export const MAX_ATTACHMENT_TOTAL_BYTES = 50 * 1024 * 1024;

const MAX_MIME_DEPTH = 24;
const SNIFF_LIMIT = 8192;
const MAX_HEADER_SCAN_LINES = 200;
const MAX_BODY_DECODE_BYTES = 64 * 1024 * 1024;

const KNOWN_HEADER_NAMES: Record<string, boolean> = {
  from: true,
  to: true,
  cc: true,
  bcc: true,
  subject: true,
  date: true,
  "mime-version": true,
  "content-type": true,
  "content-transfer-encoding": true,
  "content-disposition": true,
  "content-id": true,
  "message-id": true,
  "return-path": true,
  received: true,
  "reply-to": true,
  sender: true
};

const KEY_HEADER_NAMES: Record<string, boolean> = {
  from: true,
  subject: true,
  date: true,
  "mime-version": true,
  "content-type": true
};

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

const MIME_EXT: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/bmp": ".bmp",
  "image/svg+xml": ".svg",
  "application/pdf": ".pdf",
  "text/plain": ".txt",
  "text/html": ".html",
  "text/csv": ".csv",
  "application/zip": ".zip",
  "message/rfc822": ".eml"
};

/* ------------------------------------------------------------------ */
/* 基础字节 / 文本工具                                                 */
/* ------------------------------------------------------------------ */

/** 把字节区间按 latin1（每字节一字符）转为字符串；分块避免栈溢出 */
function latin1(bytes: Uint8Array, start = 0, end = bytes.length): string {
  const from = Math.max(0, start);
  const to = Math.min(bytes.length, end);
  if (to <= from) return "";
  let out = "";
  const CHUNK = 0x8000;
  for (let i = from; i < to; i += CHUNK) {
    const sub = bytes.subarray(i, Math.min(to, i + CHUNK));
    out += String.fromCharCode.apply(null, sub as unknown as number[]);
  }
  return out;
}

function latin1ToBytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

function stripBom(s: string): string {
  return s.length > 0 && s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

function tryDecode(bytes: Uint8Array, charset: string, fatal: boolean): string | null {
  try {
    const decoder = new TextDecoder(charset, { fatal });
    return decoder.decode(bytes);
  } catch {
    return null;
  }
}

/** 归一化邮件中常见的 charset 标签 */
function normalizeCharset(label: string | undefined): string {
  if (!label) return "utf-8";
  const l = stripQuotes(label).trim().toLowerCase();
  if (!l) return "utf-8";
  if (l === "utf8" || l === "utf-8" || l === "unicode-1-1-utf-8") return "utf-8";
  if (l === "utf-16" || l === "utf16" || l === "unicode" || l === "ucs-2") return "utf-16le";
  if (
    l === "gb2312" ||
    l === "gbk" ||
    l === "gb_2312-80" ||
    l === "x-gbk" ||
    l === "cp936" ||
    l === "ms936" ||
    l === "gb18030"
  ) {
    return "gb18030";
  }
  if (l === "big5" || l === "big-5" || l === "cp950") return "big5";
  if (l === "shift_jis" || l === "shift-jis" || l === "sjis" || l === "x-sjis" || l === "cp932") return "shift_jis";
  if (l === "euc-jp" || l === "eucjp") return "euc-jp";
  if (l === "euc-kr" || l === "euckr" || l === "ks_c_5601-1987") return "euc-kr";
  if (l === "latin1" || l === "iso-8859-1" || l === "iso8859-1" || l === "iso_8859-1") return "windows-1252";
  if (l === "ascii" || l === "us-ascii") return "utf-8";
  return l;
}

/** 按声明字符集解码；声明失败或不存在时回退 utf-8（再失败回退 latin1） */
function decodeCharsetBytes(bytes: Uint8Array, charsetLabel: string | undefined): string {
  const cs = normalizeCharset(charsetLabel);
  const strict = tryDecode(bytes, cs, true);
  if (strict !== null) return stripBom(strict);
  const fallback = tryDecode(bytes, "utf-8", false);
  return fallback === null ? latin1(bytes) : stripBom(fallback);
}

/* ------------------------------------------------------------------ */
/* Base64 解码（手写，Worker/Node 通用）                               */
/* ------------------------------------------------------------------ */

const B64_LOOKUP = (() => {
  const table = new Int16Array(256);
  for (let i = 0; i < 256; i++) table[i] = -1;
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let i = 0; i < chars.length; i++) table[chars.charCodeAt(i)] = i;
  return table;
})();

function base64CharAt(input: string | Uint8Array, i: number): number {
  return typeof input === "string" ? input.charCodeAt(i) : input[i];
}

function countBase64Valid(input: string | Uint8Array): number {
  const len = input.length;
  let n = 0;
  for (let i = 0; i < len; i++) {
    const c = base64CharAt(input, i);
    if (c === 61 /* = */) break;
    if (c < 256 && B64_LOOKUP[c] >= 0) n++;
  }
  return n;
}

/** 估算 base64 内容解码后的字节数（忽略空白与非法字符，遇到 = 停止） */
export function estimateBase64Size(input: string | Uint8Array): number {
  return Math.floor((countBase64Valid(input) * 3) / 4);
}

/** base64 解码，最多输出 limit 字节；超出时截断并标记 truncated */
export function decodeBase64(
  input: string | Uint8Array,
  limit: number
): { bytes: Uint8Array; truncated: boolean } {
  const estimated = estimateBase64Size(input);
  const cap = Math.max(0, Math.min(estimated, Math.floor(limit)));
  if (cap <= 0) return { bytes: new Uint8Array(0), truncated: estimated > 0 };
  const out = new Uint8Array(cap);
  let outLen = 0;
  let acc = 0;
  let bits = 0;
  let truncated = estimated > cap;
  const len = input.length;
  for (let i = 0; i < len; i++) {
    const c = base64CharAt(input, i);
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
/* Quoted-Printable 解码                                               */
/* ------------------------------------------------------------------ */

function hexVal(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return -1;
}

function decodeQuotedPrintable(input: Uint8Array): Uint8Array {
  const len = input.length;
  const out = new Uint8Array(len);
  let j = 0;
  for (let i = 0; i < len; i++) {
    const b = input[i];
    if (b !== 0x3d /* = */) {
      out[j++] = b;
      continue;
    }
    // 软换行：=\n、=\r\n、=\r
    if (i + 1 < len && input[i + 1] === 0x0a) {
      i += 1;
      continue;
    }
    if (i + 2 < len && input[i + 1] === 0x0d && input[i + 2] === 0x0a) {
      i += 2;
      continue;
    }
    if (i + 1 < len && input[i + 1] === 0x0d) {
      i += 1;
      continue;
    }
    if (i + 2 < len) {
      const hi = hexVal(input[i + 1]);
      const lo = hexVal(input[i + 2]);
      if (hi >= 0 && lo >= 0) {
        out[j++] = (hi << 4) | lo;
        i += 2;
        continue;
      }
    }
    out[j++] = b;
  }
  return out.slice(0, j);
}

/* ------------------------------------------------------------------ */
/* RFC 2047 encoded-word 解码                                          */
/* ------------------------------------------------------------------ */

/** Q 编码（=?charset?Q?...?= 的载荷）转字节：_ 代表空格，=XX 为十六进制 */
function decodeQWord(payload: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < payload.length; i++) {
    const ch = payload.charAt(i);
    if (ch === "_") {
      bytes.push(0x20);
      continue;
    }
    if (ch === "=" && i + 2 < payload.length) {
      const hi = hexVal(payload.charCodeAt(i + 1));
      const lo = hexVal(payload.charCodeAt(i + 2));
      if (hi >= 0 && lo >= 0) {
        bytes.push((hi << 4) | lo);
        i += 2;
        continue;
      }
    }
    bytes.push(payload.charCodeAt(i) & 0xff);
  }
  return new Uint8Array(bytes);
}

const ENCODED_WORD_RE = /=\?([^?\s]+)\?([bBqQ])\?([^?\s]*)\?=/g;
const ADJACENT_WORD_RE = /(=\?[^?\s]+\?[bBqQ]\?[^?\s]*\?=)[ \t\r\n]+(=\?[^?\s]+\?[bBqQ]\?[^?\s]*\?=)/g;

/** 未编码片段：若含 latin1 高位字节则尝试按 utf-8 修正 */
function fixRawHeaderSegment(s: string): string {
  if (!/[\u0080-\u00ff]/.test(s)) return s;
  if (/[^\u0000-\u00ff]/.test(s)) return s;
  const utf8 = tryDecode(latin1ToBytes(s), "utf-8", true);
  return utf8 === null ? s : stripBom(utf8);
}

export function decodeEncodedWords(input: string): string {
  if (input.indexOf("=?") < 0) return fixRawHeaderSegment(input);
  // RFC 2047：相邻 encoded-word 之间的线性空白被忽略
  let src = input;
  let prev = "";
  while (prev !== src) {
    prev = src;
    src = src.replace(ADJACENT_WORD_RE, "$1$2");
  }
  let result = "";
  let lastIndex = 0;
  let pendingCharset: string | null = null;
  let pendingBytes: number[] = [];
  const flush = (): void => {
    if (pendingBytes.length > 0) {
      result += decodeCharsetBytes(new Uint8Array(pendingBytes), pendingCharset ?? "utf-8");
    }
    pendingCharset = null;
    pendingBytes = [];
  };
  ENCODED_WORD_RE.lastIndex = 0;
  let m: RegExpExecArray | null = ENCODED_WORD_RE.exec(src);
  while (m !== null) {
    if (m.index > lastIndex) {
      flush();
      result += fixRawHeaderSegment(src.slice(lastIndex, m.index));
    }
    const charset = m[1].split("*")[0];
    const enc = m[2].toUpperCase();
    const payload = m[3];
    const bytes = enc === "B" ? decodeBase64(payload, 1024 * 1024).bytes : decodeQWord(payload);
    if (pendingCharset !== null && pendingCharset.toLowerCase() !== charset.toLowerCase()) flush();
    pendingCharset = charset;
    for (let i = 0; i < bytes.length; i++) pendingBytes.push(bytes[i]);
    lastIndex = m.index + m[0].length;
    m = ENCODED_WORD_RE.exec(src);
  }
  flush();
  if (lastIndex < src.length) result += fixRawHeaderSegment(src.slice(lastIndex));
  return result;
}

/* ------------------------------------------------------------------ */
/* 邮件头解析                                                          */
/* ------------------------------------------------------------------ */

interface RawHeader {
  /** 小写头名 */
  name: string;
  /** 展开折行后的原始值（latin1 字符串） */
  value: string;
}

/** 拆出头与正文：返回头部文本与正文起始字节 */
function splitHeadBody(bytes: Uint8Array): { headText: string; body: Uint8Array; headEnd: number } {
  const len = bytes.length;
  let i = 0;
  while (i < len) {
    let j = i;
    while (j < len && bytes[j] !== 0x0a && bytes[j] !== 0x0d) j++;
    const lineLen = j - i;
    let k = j;
    if (k < len && bytes[k] === 0x0d) k++;
    if (k < len && bytes[k] === 0x0a) k++;
    if (lineLen === 0) {
      return { headText: latin1(bytes, 0, i), body: bytes.subarray(k), headEnd: k };
    }
    i = k;
  }
  return { headText: latin1(bytes, 0, len), body: bytes.subarray(len), headEnd: len };
}

/** 只裁剪 ASCII 空格与制表符：避免 String.trim 误删 latin1 高位字节（如 0xA0 字节对应 NBSP） */
function trimAscii(s: string): string {
  return s.replace(/^[ \t]+/, "").replace(/[ \t]+$/, "");
}

/** 解析头部行：展开行首空白的续行，头名小写化；非法行忽略 */
function parseHeaderLines(headText: string): RawHeader[] {
  const out: RawHeader[] = [];
  if (!headText) return out;
  const lines = headText.split(/\r\n|\n|\r/);
  let current: RawHeader | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length === 0) continue;
    const first = line.charAt(0);
    if (first === " " || first === "\t") {
      if (current) {
        const cont = line.replace(/^[ \t]+/, "");
        if (cont.length > 0) current.value += (current.value.length > 0 ? " " : "") + cont;
      }
      continue;
    }
    const idx = line.indexOf(":");
    if (idx <= 0) {
      current = null;
      continue;
    }
    const name = trimAscii(line.slice(0, idx)).toLowerCase();
    if (!/^[a-z0-9-]+$/.test(name)) {
      current = null;
      continue;
    }
    current = { name, value: trimAscii(line.slice(idx + 1)) };
    out.push(current);
  }
  return out;
}

function headerValues(headers: RawHeader[], name: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < headers.length; i++) {
    if (headers[i].name === name) out.push(headers[i].value);
  }
  return out;
}

function headerValue(headers: RawHeader[], name: string): string | undefined {
  for (let i = 0; i < headers.length; i++) {
    if (headers[i].name === name) return headers[i].value;
  }
  return undefined;
}

/** 解码头值：RFC 2047 encoded-word 与原始 8bit UTF-8 */
function decodeHeaderValue(value: string): string {
  if (!value) return "";
  let v = value;
  if (v.indexOf("=?") >= 0) {
    v = decodeEncodedWords(v);
    return v;
  }
  if (/[\u0080-\u00ff]/.test(v)) {
    const utf8 = tryDecode(latin1ToBytes(v), "utf-8", true);
    if (utf8 !== null) return stripBom(utf8);
  }
  return v;
}

function stripQuotes(s: string): string {
  let v = trimAscii(s);
  if (v.length >= 2 && v.charAt(0) === '"' && v.charAt(v.length - 1) === '"') {
    v = v.slice(1, -1);
  }
  return v;
}

/** 解析 `key=value; key2="value2"` 形式的头参数（返回 key 小写） */
function parseHeaderParams(value: string): Record<string, string> {
  const params: Record<string, string> = {};
  if (!value) return params;
  const len = value.length;
  let i = value.indexOf(";");
  if (i < 0) return params;
  while (i < len) {
    i++; // 跳过 ;
    while (i < len && /[ \t\r\n]/.test(value.charAt(i))) i++;
    if (i >= len) break;
    const keyStart = i;
    while (i < len && value.charAt(i) !== "=" && value.charAt(i) !== ";") i++;
    const key = trimAscii(value.slice(keyStart, i)).toLowerCase();
    if (i >= len || value.charAt(i) !== "=") continue;
    i++; // 跳过 =
    while (i < len && /[ \t\r\n]/.test(value.charAt(i))) i++;
    let val = "";
    if (i < len && value.charAt(i) === '"') {
      i++;
      while (i < len) {
        const ch = value.charAt(i);
        if (ch === "\\" && i + 1 < len) {
          val += value.charAt(i + 1);
          i += 2;
          continue;
        }
        if (ch === '"') {
          i++;
          break;
        }
        val += ch;
        i++;
      }
    } else {
      const start = i;
      while (i < len && value.charAt(i) !== ";") i++;
      val = trimAscii(value.slice(start, i));
    }
    if (key) params[key] = val;
  }
  return params;
}

function percentDecodeBytes(s: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s.charAt(i);
    if (ch === "%" && i + 2 < s.length) {
      const hi = hexVal(s.charCodeAt(i + 1));
      const lo = hexVal(s.charCodeAt(i + 2));
      if (hi >= 0 && lo >= 0) {
        bytes.push((hi << 4) | lo);
        i += 2;
        continue;
      }
    }
    bytes.push(s.charCodeAt(i) & 0xff);
  }
  return new Uint8Array(bytes);
}

/** RFC 2231 扩展参数：charset'language'percent-encoded */
function decodeRfc2231(value: string): string {
  const first = value.indexOf("'");
  const second = first >= 0 ? value.indexOf("'", first + 1) : -1;
  if (first <= 0 || second < 0) return decodeHeaderValue(value);
  const charset = value.slice(0, first);
  const encoded = value.slice(second + 1);
  return decodeCharsetBytes(percentDecodeBytes(encoded), charset);
}

/** 取命名参数：优先 RFC 2231 的 name* 形式，其次普通 name，并解码 encoded-word */
function getNamedParam(params: Record<string, string>, name: string): string | undefined {
  const ext = params[name + "*"];
  if (ext !== undefined && ext.length > 0) {
    const decoded = decodeRfc2231(ext);
    if (decoded) return decoded;
  }
  const base = params[name];
  if (base !== undefined) {
    const decoded = decodeHeaderValue(base);
    if (decoded) return decoded;
  }
  return undefined;
}

interface ContentTypeInfo {
  /** 小写 mime 类型，如 text/plain；缺失时为空字符串 */
  type: string;
  params: Record<string, string>;
}

function parseContentType(headers: RawHeader[]): ContentTypeInfo {
  const raw = headerValue(headers, "content-type");
  if (!raw) return { type: "", params: {} };
  const semi = raw.indexOf(";");
  const type = trimAscii(semi >= 0 ? raw.slice(0, semi) : raw).toLowerCase();
  return { type: type || "", params: parseHeaderParams(raw) };
}

function normalizeCid(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let v = trimAscii(raw);
  if (v.length >= 2 && v.charAt(0) === "<" && v.charAt(v.length - 1) === ">") v = v.slice(1, -1);
  v = trimAscii(v);
  return v.length > 0 ? v : undefined;
}

/* ------------------------------------------------------------------ */
/* MIME 解析                                                           */
/* ------------------------------------------------------------------ */

interface RawAttachment {
  name: string;
  mime: string;
  size: number;
  inline: boolean;
  cid?: string;
  /** 为空表示超限未解码或数据缺失 */
  data: Uint8Array;
  /** 原始大小已超过单附件上限，无需继续处理 data */
  oversize: boolean;
}

interface ParsedEntity {
  text?: string;
  html?: string;
  attachments: RawAttachment[];
}

interface ParseState {
  attachmentIndex: number;
}

/** 判断一行（不含行尾符）是否为 multipart 分隔行：0 否 / 1 普通 / 2 结束 */
function delimMatch(body: Uint8Array, lineStart: number, lineEnd: number, delim: string): number {
  const dlen = delim.length;
  if (lineEnd - lineStart < dlen) return 0;
  for (let i = 0; i < dlen; i++) {
    if (body[lineStart + i] !== delim.charCodeAt(i)) return 0;
  }
  let rest = lineStart + dlen;
  if (lineEnd - rest >= 2 && body[rest] === 0x2d && body[rest + 1] === 0x2d) {
    rest += 2;
    for (let i = rest; i < lineEnd; i++) {
      const b = body[i];
      if (b !== 0x20 && b !== 0x09) return 0;
    }
    return 2;
  }
  for (let i = rest; i < lineEnd; i++) {
    const b = body[i];
    if (b !== 0x20 && b !== 0x09) return 0;
  }
  return 1;
}

/** 按 boundary 切分 multipart 正文，返回各 part 的原始字节（不含分隔行与其前导换行） */
function splitMultipartBody(body: Uint8Array, boundary: string): { parts: Uint8Array[]; closed: boolean } {
  const delim = "--" + boundary;
  const parts: Uint8Array[] = [];
  const len = body.length;
  let partStart = -1;
  let closed = false;
  let i = 0;
  while (i < len) {
    let lineEnd = i;
    while (lineEnd < len && body[lineEnd] !== 0x0a && body[lineEnd] !== 0x0d) lineEnd++;
    const kind = delimMatch(body, i, lineEnd, delim);
    if (kind > 0) {
      if (partStart >= 0) {
        let end = i;
        if (end > partStart && body[end - 1] === 0x0a) {
          end--;
          if (end > partStart && body[end - 1] === 0x0d) end--;
        } else if (end > partStart && body[end - 1] === 0x0d) {
          end--;
        }
        parts.push(body.subarray(partStart, end));
      }
      if (kind === 2) {
        closed = true;
        partStart = -1;
        break;
      }
      let next = lineEnd;
      if (next < len && body[next] === 0x0d) next++;
      if (next < len && body[next] === 0x0a) next++;
      partStart = next;
      i = next;
      continue;
    }
    if (lineEnd >= len) break;
    if (body[lineEnd] === 0x0d && lineEnd + 1 < len && body[lineEnd + 1] === 0x0a) i = lineEnd + 2;
    else i = lineEnd + 1;
  }
  if (partStart >= 0 && partStart < len) {
    parts.push(body.subarray(partStart, len));
  }
  return { parts, closed };
}

function firstDefined(values: Array<string | undefined>): string | undefined {
  for (let i = 0; i < values.length; i++) {
    if (values[i] !== undefined) return values[i];
  }
  return undefined;
}

function collectAttachments(children: ParsedEntity[]): RawAttachment[] {
  const out: RawAttachment[] = [];
  for (let i = 0; i < children.length; i++) {
    const list = children[i].attachments;
    for (let j = 0; j < list.length; j++) out.push(list[j]);
  }
  return out;
}

/** 解码 Content-Transfer-Encoding 为字节 */
function decodeTransfer(
  body: Uint8Array,
  cte: string,
  limit: number
): { bytes: Uint8Array; truncated: boolean } {
  if (cte === "base64") {
    const estimated = estimateBase64Size(body);
    if (estimated > limit) {
      // 超限时不完整解码，仅标记 truncated，交给上层丢弃 data
      return { bytes: new Uint8Array(0), truncated: true };
    }
    return decodeBase64(body, limit);
  }
  if (cte === "quoted-printable") {
    return { bytes: decodeQuotedPrintable(body), truncated: false };
  }
  // 7bit / 8bit / binary / 未知编码：透传
  return { bytes: body, truncated: false };
}

function normalizeCte(raw: string | undefined): string {
  if (!raw) return "";
  const idx = raw.indexOf(";");
  return (idx >= 0 ? raw.slice(0, idx) : raw).trim().toLowerCase();
}

function defaultAttachmentName(mime: string, index: number): string {
  const ext = hasOwn(MIME_EXT, mime) ? MIME_EXT[mime] : ".bin";
  return `attachment-${index}${ext}`;
}

function parseEntity(
  headers: RawHeader[],
  body: Uint8Array,
  depth: number,
  ctx: ParseContext,
  state: ParseState
): ParsedEntity {
  if (depth > MAX_MIME_DEPTH) {
    ctx.warn("email.mime_depth", `MIME 嵌套超过 ${MAX_MIME_DEPTH} 层，已忽略后续内容`);
    return { attachments: [] };
  }
  ctx.throwIfAborted();

  const ct = parseContentType(headers);

  // multipart/* 分支
  if (ct.type.indexOf("multipart/") === 0) {
    const subtype = ct.type.slice("multipart/".length);
    const boundary = stripQuotes(ct.params["boundary"] ?? "");
    if (!boundary) {
      ctx.warn("email.mime", "multipart 缺少 boundary，已按纯文本解析该部分");
      const decoded = decodeCharsetBytes(body, ct.params["charset"]);
      return { text: decoded, attachments: [] };
    }
    const split = splitMultipartBody(body, boundary);
    if (!split.closed) ctx.warn("email.mime", "multipart 缺少结束分隔符，已按现有内容解析");
    const children: ParsedEntity[] = [];
    for (let p = 0; p < split.parts.length; p++) {
      ctx.throwIfAborted();
      const part = split.parts[p];
      if (part.length === 0) continue;
      const partSplit = splitHeadBody(part);
      const partHeaders = parseHeaderLines(partSplit.headText);
      let childHeaders: RawHeader[];
      let childBody: Uint8Array;
      if (partHeaders.length === 0 && trimAscii(partSplit.headText).length > 0) {
        // 该 part 没有头部，整段按正文处理
        childHeaders = [];
        childBody = part;
      } else {
        childHeaders = partHeaders;
        childBody = partSplit.body;
      }
      children.push(parseEntity(childHeaders, childBody, depth + 1, ctx, state));
    }

    if (subtype === "alternative") {
      // 保留全部子结果，由顶层优先取 text/html，其次 text/plain
      return {
        text: firstDefined(children.map(c => c.text)),
        html: firstDefined(children.map(c => c.html)),
        attachments: collectAttachments(children)
      };
    }
    if (subtype === "related") {
      const result: ParsedEntity = { attachments: [] };
      if (children.length > 0) {
        const root = children[0];
        if (root.text !== undefined) result.text = root.text;
        if (root.html !== undefined) result.html = root.html;
        for (let i = 0; i < root.attachments.length; i++) result.attachments.push(root.attachments[i]);
      }
      for (let i = 1; i < children.length; i++) {
        const child = children[i];
        for (let j = 0; j < child.attachments.length; j++) {
          const att = child.attachments[j];
          if (!att.cid) {
            // 无 cid 的 related 资源仍作为附件保留，但不算内嵌引用
          }
          result.attachments.push(att);
        }
      }
      return result;
    }
    if (subtype === "signed") {
      // 第一个部分为被签名内容，其余（签名等）作为附件
      const result: ParsedEntity = { attachments: [] };
      if (children.length > 0) {
        const root = children[0];
        if (root.text !== undefined) result.text = root.text;
        if (root.html !== undefined) result.html = root.html;
        for (let i = 0; i < root.attachments.length; i++) result.attachments.push(root.attachments[i]);
      }
      for (let i = 1; i < children.length; i++) {
        for (let j = 0; j < children[i].attachments.length; j++) {
          result.attachments.push(children[i].attachments[j]);
        }
      }
      return result;
    }
    // mixed 及其他 multipart：文本取首个，附件全部收集
    return {
      text: firstDefined(children.map(c => c.text)),
      html: firstDefined(children.map(c => c.html)),
      attachments: collectAttachments(children)
    };
  }

  // 单部分（叶节点）
  const cteRaw = normalizeCte(headerValue(headers, "content-transfer-encoding"));
  let cte = cteRaw;
  if (
    cte !== "" &&
    cte !== "base64" &&
    cte !== "quoted-printable" &&
    cte !== "7bit" &&
    cte !== "8bit" &&
    cte !== "binary"
  ) {
    ctx.warn("email.transfer_encoding", `未知的 Content-Transfer-Encoding：${cte}，已按 8bit 处理`);
    cte = "8bit";
  }
  const dispRaw = headerValue(headers, "content-disposition") ?? "";
  const dispSemi = dispRaw.indexOf(";");
  const dispType = trimAscii(dispSemi >= 0 ? dispRaw.slice(0, dispSemi) : dispRaw).toLowerCase();
  const dispParams = parseHeaderParams(dispRaw);
  const filename = getNamedParam(dispParams, "filename") ?? getNamedParam(ct.params, "name");
  const cid = normalizeCid(headerValue(headers, "content-id"));
  const mime = ct.type.indexOf("/") > 0 ? ct.type : "text/plain";

  const isTextMime = mime === "text/plain" || mime === "text/html";
  const isAttachment = dispType === "attachment" || !isTextMime || (filename !== undefined && dispType !== "inline");

  if (!isAttachment) {
    const limit = MAX_BODY_DECODE_BYTES;
    const transferred = decodeTransfer(body, cte, limit);
    if (transferred.truncated) {
      ctx.warn("email.body_limit", "正文数据超过上限，已截断");
    }
    const text = decodeCharsetBytes(transferred.bytes, ct.params["charset"]);
    if (mime === "text/html") return { html: text, attachments: [] };
    return { text, attachments: [] };
  }

  // 附件 / 内嵌资源
  const index = ++state.attachmentIndex;
  const name = (filename && filename.trim().length > 0 ? filename.trim() : defaultAttachmentName(mime, index));
  const inline = dispType === "inline" || (cid !== undefined && dispType !== "attachment");
  let data: Uint8Array;
  let size: number;
  let oversize = false;
  if (cte === "base64") {
    size = estimateBase64Size(body);
    if (size > MAX_ATTACHMENT_BYTES) {
      oversize = true;
      data = new Uint8Array(0);
    } else {
      data = decodeBase64(body, MAX_ATTACHMENT_BYTES).bytes;
      size = data.length;
    }
  } else if (cte === "quoted-printable") {
    data = decodeQuotedPrintable(body);
    size = data.length;
    if (size > MAX_ATTACHMENT_BYTES) {
      oversize = true;
      data = new Uint8Array(0);
    }
  } else {
    size = body.length;
    if (size > MAX_ATTACHMENT_BYTES) {
      oversize = true;
      data = new Uint8Array(0);
    } else {
      data = body;
    }
  }
  const attachment: RawAttachment = {
    name,
    mime,
    size,
    inline,
    data,
    oversize
  };
  if (cid !== undefined) attachment.cid = cid;
  return { attachments: [attachment] };
}

/* ------------------------------------------------------------------ */
/* detect                                                              */
/* ------------------------------------------------------------------ */

function looksLikeText(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, SNIFF_LIMIT);
  if (n === 0) return false;
  let bad = 0;
  for (let i = 0; i < n; i++) {
    const b = bytes[i];
    if (b === 0) return false;
    if (b < 0x09 || (b > 0x0d && b < 0x20 && b !== 0x1b)) bad++;
  }
  return bad <= Math.max(2, Math.floor(n * 0.01));
}

/** 检测前若干行是否为 RFC 822 邮件头组合 */
function sniffHeaders(bytes: Uint8Array): boolean {
  if (!looksLikeText(bytes)) return false;
  const head = latin1(bytes, 0, Math.min(bytes.length, SNIFF_LIMIT));
  const lines = head.split(/\r\n|\n|\r/);
  const seen: Record<string, boolean> = {};
  let seenCount = 0;
  let keyHit = false;
  const limit = Math.min(lines.length, MAX_HEADER_SCAN_LINES);
  for (let i = 0; i < limit; i++) {
    const line = lines[i];
    if (line.length === 0) break;
    const first = line.charAt(0);
    if (first === " " || first === "\t") continue; // 折行续行
    const m = /^([A-Za-z][A-Za-z0-9-]*)[ \t]*:/.exec(line);
    if (!m) {
      if (seenCount > 0) break; // 头部结束
      continue;
    }
    const name = m[1].toLowerCase();
    if (hasOwn(KNOWN_HEADER_NAMES, name)) {
      if (!seen[name]) {
        seen[name] = true;
        seenCount++;
      }
      if (hasOwn(KEY_HEADER_NAMES, name)) keyHit = true;
    }
  }
  return keyHit && seenCount >= 2;
}

/** 插件 detect：RFC 822 邮件头特征返回 80，扩展名兜底返回 1，否则 0；绝不抛错 */
export function detectEmail(buf: ArrayBuffer, hint?: DetectHint): number {
  try {
    const bytes = new Uint8Array(buf);
    if (sniffHeaders(bytes)) return 80;
    if (hint?.ext && hasOwn(EXT_MAP, hint.ext.toLowerCase())) return 1;
  } catch {
    /* 忽略异常输入 */
  }
  return 0;
}

/* ------------------------------------------------------------------ */
/* parse                                                               */
/* ------------------------------------------------------------------ */

function splitAddressList(values: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < values.length; i++) {
    const decoded = decodeHeaderValue(values[i]);
    const parts = decoded.split(",");
    for (let j = 0; j < parts.length; j++) {
      const item = parts[j].trim();
      if (item.length > 0) out.push(item);
    }
  }
  return out;
}

export function parseEmail(buf: ArrayBuffer, ctx: ParseContext): EmailDoc {
  ctx.throwIfAborted();
  const bytes = new Uint8Array(buf);
  if (bytes.length === 0) {
    throw new OpenLoomFileViewerError("CORRUPT", "EML 文件为空");
  }
  const split = splitHeadBody(bytes);
  const headers = parseHeaderLines(split.headText);
  let knownHit = false;
  for (let i = 0; i < headers.length; i++) {
    if (hasOwn(KNOWN_HEADER_NAMES, headers[i].name)) {
      knownHit = true;
      break;
    }
  }
  if (!knownHit) {
    throw new OpenLoomFileViewerError("CORRUPT", "EML 内容缺少可识别的邮件头");
  }
  ctx.progress(0.2, "解析邮件头");

  const state: ParseState = { attachmentIndex: 0 };
  const entity = parseEntity(headers, split.body, 0, ctx, state);
  ctx.progress(0.8, "整理附件与正文");
  ctx.throwIfAborted();

  const subjectRaw = headerValue(headers, "subject") ?? "";
  const fromRaw = headerValue(headers, "from") ?? "";
  const dateRaw = headerValue(headers, "date") ?? "";
  const subject = decodeHeaderValue(subjectRaw);
  const from = decodeHeaderValue(fromRaw);
  const to = splitAddressList(headerValues(headers, "to"));
  const cc = splitAddressList(headerValues(headers, "cc"));
  const date = decodeHeaderValue(dateRaw);

  const attachments: EmailAttachment[] = [];
  let totalBytes = 0;
  let warnedLimit = false;
  const warnAttachmentLimit = (name: string, size: number): void => {
    // 同一封邮件仅上报一次，避免大量重复告警刷屏
    if (warnedLimit) return;
    warnedLimit = true;
    ctx.warn("email.attachment_limit", `附件超过大小上限（单附件 20MB / 合计 50MB），已丢弃数据，例如：${name}（${size} 字节）`);
  };
  for (let i = 0; i < entity.attachments.length; i++) {
    const raw = entity.attachments[i];
    let data: Uint8Array | undefined;
    if (!raw.oversize && raw.data.length > 0) {
      if (raw.size > MAX_ATTACHMENT_BYTES || totalBytes + raw.data.length > MAX_ATTACHMENT_TOTAL_BYTES) {
        warnAttachmentLimit(raw.name, raw.size);
      } else {
        data = raw.data;
        totalBytes += raw.data.length;
      }
    } else if (raw.oversize) {
      warnAttachmentLimit(raw.name, raw.size);
    }
    const attachment: EmailAttachment = {
      name: raw.name,
      mime: raw.mime,
      size: raw.size,
      inline: raw.inline
    };
    if (raw.cid !== undefined) attachment.cid = raw.cid;
    if (data !== undefined) attachment.data = data;
    attachments.push(attachment);
  }

  const html = entity.html;
  const text = entity.text ?? "";
  let bodyKind: "html" | "text";
  let bodyText: string;
  let bodyHtml: string | undefined;
  if (html !== undefined && html.trim().length > 0) {
    bodyKind = "html";
    bodyHtml = html;
    bodyText = text;
  } else {
    bodyKind = "text";
    bodyText = text;
  }

  ctx.progress(1, "完成");
  const doc: EmailDoc = {
    format: "eml",
    subject,
    from,
    to,
    cc,
    date,
    bodyKind,
    bodyText,
    attachments
  };
  if (bodyHtml !== undefined) doc.bodyHtml = bodyHtml;
  return doc;
}
