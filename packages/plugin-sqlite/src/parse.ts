import {
  OpenLoomFileViewerError,
  type DetectHint,
  type ParseContext
} from "@open-loom.com/fileviewer-core";
import type { SqliteDoc, SqliteTable } from "./model";

/** 扩展名别名表：键为小写扩展名（不带点） */
const EXT_MAP: Record<string, string> = {
  sqlite: "sqlite",
  sqlite3: "sqlite",
  db: "sqlite",
  s3db: "sqlite"
};

export const SQLITE_EXTENSIONS = Object.keys(EXT_MAP);
/** 插件的 formats 来源：必须覆盖全部别名扩展名，且与 README 格式表一致 */
export const PLUGIN_FORMATS = SQLITE_EXTENSIONS;

/** 文件头魔数：ASCII "SQLite format 3\0" */
const SQLITE_MAGIC = [
  0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66, 0x6f, 0x72, 0x6d, 0x61, 0x74, 0x20, 0x33, 0x00
];

/** 单表最多读取的数据行数（渲染端按每页 500 行分页展示，最多 10 页） */
const MAX_ROWS_PER_TABLE = 5000;
/** 最多列出的用户表数量 */
const MAX_TABLES = 100;
/** sqlite_master 最多读取的行数（表 + 索引 + 视图 + 触发器） */
const MAX_MASTER_ROWS = 5000;
/** 全库累计读取行数上限 */
const MAX_ROWS_TOTAL = 20000;
/** 全库累计读取页数上限 */
const MAX_PAGES_READ = 50000;
/** 单条记录负载上限（字节），超过则跳过该行并告警 */
const MAX_PAYLOAD_BYTES = 1024 * 1024;
/** 单元格文本最大展示字符数，超出截断并追加省略号 */
const MAX_CELL_CHARS = 2000;
/** B-tree 最大递归深度 */
const MAX_BTREE_DEPTH = 64;

type SqliteTextEncoding = 1 | 2 | 3;

interface DbHeader {
  pageSize: number;
  reserved: number;
  usableSize: number;
  pageCount: number;
  encoding: SqliteTextEncoding;
  encodingLabel: string;
}

interface PageHeader {
  type: number;
  cellCount: number;
  headerSize: number;
}

interface WalkState {
  rows: (string | null)[][];
  maxRows: number;
  truncated: boolean;
  done: boolean;
  /** INTEGER PRIMARY KEY 列下标（rowid 别名，记录中存 NULL 时以 rowid 补上）；-1 表示无 */
  rowidAlias: number;
}

interface SqliteReader {
  readMasterRows(): (string | null)[][];
  readTable(rootPage: number, name: string, table: SqliteTable, rowidAlias: number): void;
  isStopped(): boolean;
}

function corrupt(message: string): OpenLoomFileViewerError {
  return new OpenLoomFileViewerError("CORRUPT", message);
}

function hasSqliteMagic(data: Uint8Array): boolean {
  if (data.length < 16) return false;
  for (let i = 0; i < 16; i++) {
    if (data[i] !== SQLITE_MAGIC[i]) return false;
  }
  return true;
}

function sniffByExt(ext: string | undefined): boolean {
  return !!ext && EXT_MAP[ext.toLowerCase()] !== undefined;
}

/** 插件 detect：魔数命中返回 100，扩展名兜底返回 1，否则 0；绝不抛错 */
export function detectSqlite(buf: ArrayBuffer, hint?: DetectHint): number {
  try {
    const data = buf ? new Uint8Array(buf) : new Uint8Array(0);
    if (hasSqliteMagic(data)) return 100;
    if (sniffByExt(hint?.ext)) return 1;
    return 0;
  } catch {
    return 0;
  }
}

function readU16BE(d: Uint8Array, o: number): number {
  return (d[o] << 8) | d[o + 1];
}

function readU32BE(d: Uint8Array, o: number): number {
  return ((d[o] << 24) | (d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3]) >>> 0;
}

/** 读取 SQLite varint（1~9 字节，大端，除第 9 字节外每字节 7 位有效 + 1 位延续标志） */
function readVarint(d: Uint8Array, offset: number, end: number): { value: number; next: number } {
  let value = 0;
  let i = offset;
  for (let k = 0; k < 8; k++) {
    if (i >= end) throw corrupt("SQLite varint 越界，文件可能已损坏");
    const b = d[i++];
    value = value * 128 + (b & 0x7f);
    if ((b & 0x80) === 0) return { value, next: i };
  }
  if (i >= end) throw corrupt("SQLite varint 越界，文件可能已损坏");
  const last = d[i++];
  value = value * 256 + last;
  return { value, next: i };
}

/** 解析 100 字节文件头：magic、页大小、保留字节、页数估算、文本编码 */
function parseHeader(data: Uint8Array): DbHeader {
  if (data.length < 100 || !hasSqliteMagic(data)) {
    throw corrupt("不是有效的 SQLite 数据库文件（文件头魔数不匹配或数据过短）");
  }
  let pageSize = readU16BE(data, 16);
  if (pageSize === 1) pageSize = 65536;
  if (pageSize < 512 || pageSize > 65536 || (pageSize & (pageSize - 1)) !== 0) {
    throw corrupt(`SQLite 页大小非法：${pageSize}`);
  }
  const reserved = data[20];
  if (reserved >= pageSize - 480) {
    throw corrupt("SQLite 页保留字节数非法");
  }
  const usableSize = pageSize - reserved;
  const rawPageCount = readU32BE(data, 28);
  // 偏移 28 为 0 时（旧版或未写回）按文件大小 / 页大小估算
  const pageCount = rawPageCount > 0 ? rawPageCount : Math.max(1, Math.floor(data.length / pageSize));
  const rawEncoding = readU32BE(data, 56);
  let encoding: SqliteTextEncoding = 1;
  let encodingLabel = "UTF-8";
  if (rawEncoding === 2) {
    encoding = 2;
    encodingLabel = "UTF-16le";
  } else if (rawEncoding === 3) {
    encoding = 3;
    encodingLabel = "UTF-16be";
  }
  return { pageSize, reserved, usableSize, pageCount, encoding, encodingLabel };
}

function decodeUtf8Fallback(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  const len = bytes.length;
  while (i < len) {
    const b0 = bytes[i++];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      continue;
    }
    let cp = 0xfffd;
    let need = 0;
    if ((b0 & 0xe0) === 0xc0) {
      cp = b0 & 0x1f;
      need = 1;
    } else if ((b0 & 0xf0) === 0xe0) {
      cp = b0 & 0x0f;
      need = 2;
    } else if ((b0 & 0xf8) === 0xf0) {
      cp = b0 & 0x07;
      need = 3;
    }
    if (need > 0 && i + need <= len) {
      let ok = true;
      for (let k = 0; k < need; k++) {
        const b = bytes[i + k];
        if ((b & 0xc0) !== 0x80) {
          ok = false;
          break;
        }
        cp = (cp << 6) | (b & 0x3f);
      }
      if (ok) {
        i += need;
        if (cp >= 0x10000) {
          const v = cp - 0x10000;
          out += String.fromCharCode(0xd800 + (v >> 10), 0xdc00 + (v & 0x3ff));
        } else {
          out += String.fromCharCode(cp);
        }
        continue;
      }
    }
    out += "\ufffd";
  }
  return out;
}

function decodeUtf8(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  if (typeof TextDecoder !== "undefined") {
    try {
      return new TextDecoder("utf-8").decode(bytes);
    } catch {
      // 环境不支持 TextDecoder 时走手写回退
    }
  }
  return decodeUtf8Fallback(bytes);
}

function decodeUtf16(bytes: Uint8Array, littleEndian: boolean): string {
  const len = bytes.length;
  let out = "";
  const chunk: number[] = [];
  for (let i = 0; i + 1 < len; i += 2) {
    const code = littleEndian ? bytes[i] | (bytes[i + 1] << 8) : (bytes[i] << 8) | bytes[i + 1];
    chunk.push(code);
    if (chunk.length >= 8192) {
      out += String.fromCharCode.apply(null, chunk);
      chunk.length = 0;
    }
  }
  if (chunk.length > 0) out += String.fromCharCode.apply(null, chunk);
  return out;
}

function decodeTextBytes(bytes: Uint8Array, encoding: SqliteTextEncoding): string {
  if (bytes.length === 0) return "";
  if (encoding === 2) return decodeUtf16(bytes, true);
  if (encoding === 3) return decodeUtf16(bytes, false);
  return decodeUtf8(bytes);
}

/** 大端 1~6 字节补码有符号整数 */
function readSignedBE(d: Uint8Array, offset: number, size: number): number {
  let v = 0;
  for (let i = 0; i < size; i++) v = v * 256 + d[offset + i];
  const limit = Math.pow(2, size * 8);
  if (v >= limit / 2) v -= limit;
  return v;
}

/** 8 字节补码有符号整数转十进制字符串（不依赖 BigInt，避免超出 Number 安全整数范围失真） */
function readInt64String(d: Uint8Array, offset: number): string {
  const negative = (d[offset] & 0x80) !== 0;
  const bytes = new Uint8Array(8);
  for (let i = 0; i < 8; i++) bytes[i] = d[offset + i];
  if (negative) {
    // 按位取反加一得到绝对值字节
    let carry = 1;
    for (let i = 7; i >= 0; i--) {
      const v = ((~bytes[i]) & 0xff) + carry;
      bytes[i] = v & 0xff;
      carry = v >> 8;
    }
  }
  // 大端字节序列逐字节乘 256 累加为十进制数组（低位在前）
  const digits: number[] = [0];
  for (let i = 0; i < 8; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      const v = digits[j] * 256 + carry;
      digits[j] = v % 10;
      carry = Math.floor(v / 10);
    }
    while (carry > 0) {
      digits.push(carry % 10);
      carry = Math.floor(carry / 10);
    }
  }
  while (digits.length > 1 && digits[digits.length - 1] === 0) digits.pop();
  let s = "";
  for (let i = digits.length - 1; i >= 0; i--) s += String(digits[i]);
  return negative && s !== "0" ? "-" + s : s;
}

function formatReal(v: number): string {
  if (v !== v) return "NaN";
  if (v === Infinity) return "Infinity";
  if (v === -Infinity) return "-Infinity";
  return String(v);
}

/** serial type 对应的记录体字节数；保留/未知类型返回 -1 */
function serialTypeSize(st: number): number {
  switch (st) {
    case 0:
      return 0;
    case 1:
      return 1;
    case 2:
      return 2;
    case 3:
      return 3;
    case 4:
      return 4;
    case 5:
      return 6;
    case 6:
      return 8;
    case 7:
      return 8;
    case 8:
      return 0;
    case 9:
      return 0;
    case 10:
      return 0;
    case 11:
      return 0;
    default:
      if (st < 12) return -1;
      return st % 2 === 0 ? (st - 12) / 2 : (st - 13) / 2;
  }
}

/** 解析 CREATE TABLE 括号内的列名；跳过表级约束（CONSTRAINT/PRIMARY KEY/UNIQUE/FOREIGN KEY/CHECK） */
function isSpaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

const CONSTRAINT_KEYWORDS: Record<string, boolean> = {
  CONSTRAINT: true,
  PRIMARY: true,
  UNIQUE: true,
  FOREIGN: true,
  CHECK: true
};

/** 从起始引号位置跳到匹配的结束引号之后（支持连续两个引号转义） */
function skipQuoted(sql: string, start: number, quote: string): number {
  let i = start + 1;
  const len = sql.length;
  while (i < len) {
    if (sql[i] === quote) {
      if (i + 1 < len && sql[i + 1] === quote) {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i++;
  }
  return len;
}

/** 按顶层逗号切分 CREATE TABLE 括号内的字段定义（跳过括号嵌套与引号内逗号） */
function splitTopLevelFields(sql: string, start: number): string[] {
  const fields: string[] = [];
  let depth = 1;
  let fieldStart = start;
  let i = start;
  const len = sql.length;
  while (i < len) {
    const ch = sql[i];
    if (ch === "'" || ch === "\"" || ch === "`") {
      i = skipQuoted(sql, i, ch);
      continue;
    }
    if (ch === "[") {
      const close = sql.indexOf("]", i + 1);
      i = close < 0 ? len : close + 1;
      continue;
    }
    if (ch === "(") {
      depth++;
      i++;
      continue;
    }
    if (ch === ")") {
      depth--;
      if (depth === 0) {
        if (sql.slice(fieldStart, i).trim().length > 0) fields.push(sql.slice(fieldStart, i));
        return fields;
      }
      i++;
      continue;
    }
    if (ch === "," && depth === 1) {
      fields.push(sql.slice(fieldStart, i));
      fieldStart = i + 1;
      i++;
      continue;
    }
    i++;
  }
  // 未找到闭合括号：把剩余部分当作一个字段容错处理
  if (sql.slice(fieldStart).trim().length > 0) fields.push(sql.slice(fieldStart));
  return fields;
}

/** 解析单个字段定义的首个 token 作为列名；表级约束或空字段返回空串 */
function parseColumnName(field: string): string {
  const s = field;
  let i = 0;
  while (i < s.length && isSpaceCode(s.charCodeAt(i))) i++;
  if (i >= s.length) return "";
  const ch = s[i];
  let token = "";
  if (ch === "'" || ch === "\"" || ch === "`") {
    i++;
    while (i < s.length) {
      if (s[i] === ch) {
        if (i + 1 < s.length && s[i + 1] === ch) {
          token += ch;
          i += 2;
          continue;
        }
        break;
      }
      token += s[i];
      i++;
    }
  } else if (ch === "[") {
    const close = s.indexOf("]", i + 1);
    token = close < 0 ? s.slice(i + 1) : s.slice(i + 1, close);
  } else {
    const start = i;
    while (i < s.length) {
      const c = s[i];
      if (isSpaceCode(s.charCodeAt(i)) || c === "(" || c === "," || c === ")") break;
      i++;
    }
    token = s.slice(start, i);
    if (CONSTRAINT_KEYWORDS[token.toUpperCase()] === true) return "";
  }
  return token.trim();
}

function parseCreateTableColumns(sql: string): string[] {
  const columns: string[] = [];
  if (!sql) return columns;
  const open = sql.indexOf("(");
  if (open < 0) return columns;
  const fields = splitTopLevelFields(sql, open + 1);
  for (let i = 0; i < fields.length; i++) {
    const name = parseColumnName(fields[i]);
    if (name.length > 0) columns.push(name);
  }
  return columns;
}

/** 将字段文本切分为 token（保留引号包裹的整体、括号与逗号作为独立 token） */
function tokenizeField(text: string): string[] {
  const out: string[] = [];
  let i = 0;
  const len = text.length;
  while (i < len) {
    const code = text.charCodeAt(i);
    const ch = text[i];
    if (isSpaceCode(code)) {
      i++;
      continue;
    }
    if (ch === "(" || ch === ")" || ch === ",") {
      out.push(ch);
      i++;
      continue;
    }
    if (ch === "'" || ch === "\"" || ch === "`") {
      const end = skipQuoted(text, i, ch);
      out.push(text.slice(i, end));
      i = end;
      continue;
    }
    if (ch === "[") {
      const close = text.indexOf("]", i + 1);
      const end = close < 0 ? len : close + 1;
      out.push(text.slice(i, end));
      i = end;
      continue;
    }
    const start = i;
    while (i < len) {
      const c = text[i];
      const cc = text.charCodeAt(i);
      if (
        isSpaceCode(cc) ||
        c === "(" ||
        c === ")" ||
        c === "," ||
        c === "'" ||
        c === "\"" ||
        c === "`" ||
        c === "["
      ) {
        break;
      }
      i++;
    }
    out.push(text.slice(start, i));
  }
  return out;
}

function unquoteIdentifier(token: string): string {
  const s = token.trim();
  if (s.length >= 2) {
    const first = s[0];
    const last = s[s.length - 1];
    if (first === "\"" && last === "\"") return s.slice(1, -1).replace(/""/g, "\"");
    if (first === "`" && last === "`") return s.slice(1, -1).replace(/``/g, "`");
    if (first === "'" && last === "'") return s.slice(1, -1).replace(/''/g, "'");
    if (first === "[" && last === "]") return s.slice(1, -1);
  }
  return s;
}

const COLUMN_CONSTRAINT_KEYWORDS: Record<string, boolean> = {
  CONSTRAINT: true,
  PRIMARY: true,
  NOT: true,
  NULL: true,
  UNIQUE: true,
  CHECK: true,
  DEFAULT: true,
  COLLATE: true,
  REFERENCES: true,
  GENERATED: true,
  AS: true
};

interface ColumnDefInfo {
  name: string;
  integerType: boolean;
  columnPk: boolean;
  pkDesc: boolean;
}

/** 解析单列定义的列名、类型是否为精确的 INTEGER，以及列级/表级主键信息；表级约束字段返回 null */
function analyzeColumnDef(field: string): ColumnDefInfo | null {
  const name = parseColumnName(field);
  if (name.length === 0) return null;
  const tokens = tokenizeField(field);
  if (tokens.length === 0) return null;
  // 首个 token 为列名（引号包裹时整体为一个 token）
  let typePart = "";
  let i = 1;
  while (i < tokens.length) {
    const up = tokens[i].toUpperCase();
    if (COLUMN_CONSTRAINT_KEYWORDS[up] === true) break;
    typePart += tokens[i];
    i++;
  }
  const integerType = typePart.toUpperCase() === "INTEGER";
  let columnPk = false;
  let pkDesc = false;
  for (let k = 1; k + 1 < tokens.length; k++) {
    if (tokens[k].toUpperCase() === "PRIMARY" && tokens[k + 1].toUpperCase() === "KEY") {
      columnPk = true;
      const next = k + 2 < tokens.length ? tokens[k + 2].toUpperCase() : "";
      pkDesc = next === "DESC";
      break;
    }
  }
  return { name, integerType, columnPk, pkDesc };
}

/** 是否为 WITHOUT ROWID 表（其根页是索引 B-tree，记录布局与普通表不同） */
function isWithoutRowidSql(sql: string): boolean {
  const close = sql.lastIndexOf(")");
  if (close < 0) return false;
  return /^\s*WITHOUT\s+ROWID\s*;?\s*$/i.test(sql.slice(close + 1));
}

/**
 * 找出 rowid 别名列（INTEGER PRIMARY KEY）的下标：SQLite 在该列的记录中存 NULL，
 * 实际值取自行的 rowid。非 rowid 表（WITHOUT ROWID）或类型非精确 INTEGER 返回 -1。
 */
function findRowidAliasIndex(sql: string, columns: string[]): number {
  if (!sql || columns.length === 0) return -1;
  const open = sql.indexOf("(");
  if (open < 0) return -1;
  const tail = sql.slice(sql.lastIndexOf(")") + 1);
  if (/without\s+rowid/i.test(tail)) return -1;
  const fields = splitTopLevelFields(sql, open + 1);
  const infos: ColumnDefInfo[] = [];
  let tablePkCol = "";
  let tablePkDesc = false;
  for (let i = 0; i < fields.length; i++) {
    const info = analyzeColumnDef(fields[i]);
    if (info) {
      infos.push(info);
      continue;
    }
    // 表级主键约束：PRIMARY KEY (...) 或 CONSTRAINT name PRIMARY KEY (...)
    const tokens = tokenizeField(fields[i]);
    let ti = 0;
    if (tokens.length > 0 && tokens[0].toUpperCase() === "CONSTRAINT") ti = 2;
    if (
      ti + 1 < tokens.length &&
      tokens[ti].toUpperCase() === "PRIMARY" &&
      tokens[ti + 1].toUpperCase() === "KEY"
    ) {
      const paren = fields[i].indexOf("(");
      if (paren < 0) continue;
      const items = splitTopLevelFields(fields[i], paren + 1);
      if (items.length !== 1) continue;
      const itemTokens = tokenizeField(items[0]);
      if (itemTokens.length === 0) continue;
      tablePkCol = unquoteIdentifier(itemTokens[0]).toLowerCase();
      tablePkDesc = itemTokens.some(t => t.toUpperCase() === "DESC");
    }
  }
  for (let i = 0; i < infos.length; i++) {
    const info = infos[i];
    if (info.integerType && info.columnPk && !info.pkDesc) return i;
  }
  if (tablePkCol.length > 0 && !tablePkDesc) {
    for (let i = 0; i < infos.length; i++) {
      if (infos[i].integerType && infos[i].name.toLowerCase() === tablePkCol) return i;
    }
  }
  return -1;
}

function createReader(data: Uint8Array, header: DbHeader, ctx: ParseContext): SqliteReader {
  let pagesRead = 0;
  let rowsRead = 0;
  let stopped = false;
  let cellTruncationWarned = false;
  const deadline = Date.now() + Math.max(1000, ctx.limits.parseTimeoutMs);

  function stop(message: string): void {
    if (stopped) return;
    stopped = true;
    ctx.warn("sqlite.limit", message);
  }

  function checkBudget(): boolean {
    if (stopped) return false;
    if (pagesRead >= MAX_PAGES_READ) {
      stop(`累计读取页数超过安全上限（${MAX_PAGES_READ}），已停止解析`);
      return false;
    }
    if (rowsRead >= MAX_ROWS_TOTAL) {
      stop(`累计读取行数超过安全上限（${MAX_ROWS_TOTAL}），已停止解析`);
      return false;
    }
    if (Date.now() > deadline) {
      stop("解析超过时间上限，已停止读取更多数据");
      return false;
    }
    return true;
  }

  function pageOffset(pageNo: number): number {
    if (!(pageNo >= 1) || !Number.isFinite(pageNo) || pageNo > header.pageCount) {
      throw corrupt(`SQLite 页号 ${pageNo} 非法或超出文件范围`);
    }
    const start = (pageNo - 1) * header.pageSize;
    if (start + header.pageSize > data.length) {
      throw corrupt(`SQLite 页 ${pageNo} 超出文件范围`);
    }
    return start;
  }

  /** B-tree 页头偏移：page 1 的文件头占 100 字节，页头从页内 offset 100 开始 */
  function headerBase(pageNo: number): number {
    return pageOffset(pageNo) + (pageNo === 1 ? 100 : 0);
  }

  function readPageHeader(pageNo: number): PageHeader {
    pagesRead++;
    const hdr = headerBase(pageNo);
    const end = pageOffset(pageNo) + header.pageSize;
    if (hdr + 8 > end) throw corrupt(`SQLite 页 ${pageNo} 页头越界`);
    const type = data[hdr];
    if (type !== 0x0d && type !== 0x05 && type !== 0x0a && type !== 0x02) {
      throw corrupt(`SQLite 页 ${pageNo} 类型非法：0x${type.toString(16)}`);
    }
    const headerSize = type === 0x05 || type === 0x02 ? 12 : 8;
    if (hdr + headerSize > end) throw corrupt(`SQLite 页 ${pageNo} 页头越界`);
    const cellCount = readU16BE(data, hdr + 3);
    if (hdr + headerSize + cellCount * 2 > end) {
      throw corrupt(`SQLite 页 ${pageNo} 的 cell 指针数组越界`);
    }
    return { type, cellCount, headerSize };
  }

  /** 表叶子页本地负载长度（官方 file format 公式） */
  function localPayloadLength(payloadLen: number): number {
    const usable = header.usableSize;
    const maxLocal = usable - 35;
    if (payloadLen <= maxLocal) return payloadLen;
    const minLocal = Math.floor(((usable - 12) * 32) / 255) - 23;
    if (minLocal < 0) return payloadLen;
    const k = minLocal + ((payloadLen - minLocal) % (usable - 4));
    return k <= maxLocal ? k : minLocal;
  }

  function readOverflow(
    firstPage: number,
    dest: Uint8Array,
    destOffset: number,
    length: number,
    visited: Set<number>
  ): void {
    const chunkSize = header.usableSize - 4;
    let remaining = length;
    let offset = destOffset;
    let pageNo = firstPage;
    while (remaining > 0) {
      if (!(pageNo >= 1) || pageNo > header.pageCount) {
        throw corrupt(`溢出页号 ${pageNo} 非法`);
      }
      if (visited.has(pageNo)) {
        throw corrupt(`溢出页链存在循环引用（页 ${pageNo}），文件可能已损坏`);
      }
      visited.add(pageNo);
      const start = pageOffset(pageNo);
      pagesRead++;
      const next = readU32BE(data, start);
      const avail = Math.min(chunkSize, remaining);
      const sliceStart = start + 4;
      const sliceEnd = sliceStart + avail;
      if (sliceEnd > start + header.pageSize) {
        throw corrupt(`溢出页 ${pageNo} 数据越界`);
      }
      dest.set(data.subarray(sliceStart, sliceEnd), offset);
      offset += avail;
      remaining -= avail;
      if (remaining <= 0) break;
      if (next === 0) throw corrupt("溢出页链提前结束，记录负载不完整");
      pageNo = next;
    }
  }

  function readPayload(start: number, payloadLen: number, pageEnd: number): Uint8Array {
    const local = localPayloadLength(payloadLen);
    if (local < 0 || start + local > pageEnd) {
      throw corrupt("记录负载超出页范围");
    }
    const out = new Uint8Array(payloadLen);
    if (local > 0) out.set(data.subarray(start, start + local), 0);
    if (local < payloadLen) {
      const ptrPos = start + local;
      if (ptrPos + 4 > pageEnd) throw corrupt("溢出页指针越界");
      const first = readU32BE(data, ptrPos);
      if (first === 0) throw corrupt("溢出页指针为空");
      readOverflow(first, out, local, payloadLen - local, new Set<number>());
    }
    return out;
  }

  function truncateCellText(text: string): string {
    if (text.length <= MAX_CELL_CHARS) return text;
    if (!cellTruncationWarned) {
      cellTruncationWarned = true;
      ctx.warn("sqlite.truncated", `单元格文本超过 ${MAX_CELL_CHARS} 字符，已截断显示`);
    }
    return text.slice(0, MAX_CELL_CHARS) + "…";
  }

  function decodeValue(st: number, payload: Uint8Array, offset: number): string | null {
    switch (st) {
      case 0:
        return null;
      case 1:
        return String(readSignedBE(payload, offset, 1));
      case 2:
        return String(readSignedBE(payload, offset, 2));
      case 3:
        return String(readSignedBE(payload, offset, 3));
      case 4:
        return String(readSignedBE(payload, offset, 4));
      case 5:
        return String(readSignedBE(payload, offset, 6));
      case 6:
        return readInt64String(payload, offset);
      case 7: {
        const view = new DataView(payload.buffer, payload.byteOffset + offset, 8);
        return formatReal(view.getFloat64(0, false));
      }
      case 8:
        return "0";
      case 9:
        return "1";
      case 10:
      case 11:
        // 内部保留的 serial type，不产生值
        return null;
      default: {
        if (st % 2 === 0) {
          const len = (st - 12) / 2;
          return `[BLOB ${len} 字节]`;
        }
        const len = (st - 13) / 2;
        return truncateCellText(decodeTextBytes(payload.subarray(offset, offset + len), header.encoding));
      }
    }
  }

  function decodeRecord(payload: Uint8Array): (string | null)[] {
    const out: (string | null)[] = [];
    if (payload.length === 0) return out;
    const headerVar = readVarint(payload, 0, payload.length);
    const headerSize = headerVar.value;
    if (!(headerSize >= headerVar.next) || headerSize > payload.length) {
      throw corrupt("SQLite 记录头长度非法");
    }
    const serials: number[] = [];
    let pos = headerVar.next;
    while (pos < headerSize) {
      const sv = readVarint(payload, pos, headerSize);
      serials.push(sv.value);
      pos = sv.next;
    }
    let bodyPos = headerSize;
    for (let i = 0; i < serials.length; i++) {
      const st = serials[i];
      const size = serialTypeSize(st);
      if (size < 0 || bodyPos + size > payload.length) {
        out.push(null);
        continue;
      }
      out.push(decodeValue(st, payload, bodyPos));
      bodyPos += size;
    }
    return out;
  }

  function walkTable(pageNo: number, depth: number, state: WalkState): void {
    if (state.done || stopped) return;
    if (depth > MAX_BTREE_DEPTH) throw corrupt("SQLite B-tree 层级过深，文件可能已损坏");
    if (!checkBudget()) return;
    const hdr = readPageHeader(pageNo);
    const hdrBase = headerBase(pageNo);
    const pageStart = pageOffset(pageNo);
    const pageEnd = pageStart + header.pageSize;
    // cell 指针值是相对页起始的偏移（page 1 含前 100 字节文件头）
    const minPtr = (pageNo === 1 ? 100 : 0) + hdr.headerSize + hdr.cellCount * 2;

    if (hdr.type === 0x0d) {
      // 叶子表页：cell = varint payload_size + varint rowid + payload
      for (let i = 0; i < hdr.cellCount; i++) {
        if (stopped) return;
        if (state.rows.length >= state.maxRows) {
          state.truncated = true;
          state.done = true;
          return;
        }
        if (!checkBudget()) return;
        const ptr = readU16BE(data, hdrBase + hdr.headerSize + i * 2);
        const cellStart = pageStart + ptr;
        if (ptr < minPtr || cellStart >= pageEnd) {
          throw corrupt(`页 ${pageNo} 的 cell 指针越界`);
        }
        const lenVar = readVarint(data, cellStart, pageEnd);
        const rowVar = readVarint(data, lenVar.next, pageEnd);
        const payloadLen = lenVar.value;
        if (payloadLen > MAX_PAYLOAD_BYTES) {
          ctx.warn("sqlite.limit", `单条记录负载过大（${payloadLen} 字节），已跳过该行`);
          continue;
        }
        const payload = readPayload(rowVar.next, payloadLen, pageEnd);
        const cells = decodeRecord(payload);
        // INTEGER PRIMARY KEY 列在记录中存 NULL，实际值等于 rowid
        if (
          state.rowidAlias >= 0 &&
          state.rowidAlias < cells.length &&
          cells[state.rowidAlias] === null
        ) {
          cells[state.rowidAlias] = String(rowVar.value);
        }
        state.rows.push(cells);
        rowsRead++;
      }
      return;
    }

    if (hdr.type === 0x05) {
      // 内部表页：cell = 4 字节 left_child_page + varint key；页头 offset 8 为 right_child_page
      for (let i = 0; i < hdr.cellCount; i++) {
        if (state.done || stopped) return;
        const ptr = readU16BE(data, hdrBase + hdr.headerSize + i * 2);
        const cellStart = pageStart + ptr;
        if (ptr < minPtr || cellStart + 4 > pageEnd) {
          throw corrupt(`页 ${pageNo} 的内部 cell 指针越界`);
        }
        const leftChild = readU32BE(data, cellStart);
        // 跳过 key（varint rowid）
        readVarint(data, cellStart + 4, pageEnd);
        if (!(leftChild >= 1)) throw corrupt(`内部页 ${pageNo} 的左子页号非法：${leftChild}`);
        walkTable(leftChild, depth + 1, state);
      }
      if (state.done || stopped) return;
      const rightChild = readU32BE(data, hdrBase + 8);
      if (!(rightChild >= 1)) throw corrupt(`内部页 ${pageNo} 的右子页号非法：${rightChild}`);
      walkTable(rightChild, depth + 1, state);
      return;
    }

    throw corrupt(`页 ${pageNo} 不是表 B-tree 页（类型 0x${hdr.type.toString(16)}）`);
  }

  function readMasterRows(): (string | null)[][] {
    const state: WalkState = {
      rows: [],
      maxRows: MAX_MASTER_ROWS,
      truncated: false,
      done: false,
      rowidAlias: -1
    };
    walkTable(1, 0, state);
    if (state.truncated) {
      ctx.warn("sqlite.limit", `sqlite_master 超过 ${MAX_MASTER_ROWS} 行，部分表可能未列出`);
    }
    return state.rows;
  }

  function readTable(rootPage: number, name: string, table: SqliteTable, rowidAlias: number): void {
    if (!(rootPage >= 1) || rootPage > header.pageCount) {
      throw corrupt(`表 ${name} 的根页号 ${rootPage} 非法`);
    }
    const state: WalkState = {
      rows: table.rows,
      maxRows: MAX_ROWS_PER_TABLE,
      truncated: false,
      done: false,
      rowidAlias
    };
    walkTable(rootPage, 0, state);
    if (state.truncated) {
      table.truncated = true;
      ctx.warn("sqlite.truncated", `表 ${name} 超过 ${MAX_ROWS_PER_TABLE} 行，仅显示前 ${MAX_ROWS_PER_TABLE} 行`);
    } else if (stopped) {
      // 全局读取预算耗尽导致提前结束，表中可能还有未读取的行
      table.truncated = true;
    }
  }

  return {
    readMasterRows,
    readTable,
    isStopped: () => stopped
  };
}

/** 解析 SQLite 数据库（只读）：文件头 → sqlite_master → 各用户表前若干行（最多 MAX_ROWS_PER_TABLE 行） */
export function parseSqlite(buf: ArrayBuffer, ctx: ParseContext): SqliteDoc {
  ctx.throwIfAborted();
  ctx.progress(0, "读取 SQLite 文件头");
  try {
    const data = new Uint8Array(buf);
    const header = parseHeader(data);
    const reader = createReader(data, header, ctx);

    const masterRows = reader.readMasterRows();
    ctx.throwIfAborted();
    ctx.progress(0.1, "解析表结构");

    const defs: {
      name: string;
      rootPage: number;
      columns: string[];
      rowidAlias: number;
      withoutRowid: boolean;
    }[] = [];
    for (let i = 0; i < masterRows.length; i++) {
      const row = masterRows[i];
      if (row[0] !== "table") continue;
      const name = row[1];
      if (typeof name !== "string" || name.length === 0) continue;
      if (/^sqlite_/i.test(name)) continue;
      if (defs.length >= MAX_TABLES) {
        ctx.warn("sqlite.limit", `用户表数量超过 ${MAX_TABLES} 张，仅显示前 ${MAX_TABLES} 张`);
        break;
      }
      const rootText = row[3];
      const rootPage = typeof rootText === "string" ? parseInt(rootText, 10) : NaN;
      if (!(rootPage >= 1)) {
        ctx.warn("sqlite.table", `表 ${name} 缺少有效根页（可能是虚拟表），已跳过`);
        continue;
      }
      const sql = typeof row[4] === "string" ? row[4] : "";
      const columns = parseCreateTableColumns(sql);
      if (columns.length === 0) {
        ctx.warn("sqlite.schema", `无法解析表 ${name} 的列定义，将按记录列数显示列名`);
      }
      defs.push({
        name,
        rootPage,
        columns,
        rowidAlias: findRowidAliasIndex(sql, columns),
        withoutRowid: isWithoutRowidSql(sql)
      });
    }

    const tables: SqliteTable[] = [];
    for (let i = 0; i < defs.length; i++) {
      ctx.throwIfAborted();
      const def = defs[i];
      ctx.progress(0.1 + (0.85 * i) / Math.max(1, defs.length), `读取表 ${def.name}`);
      const table: SqliteTable = {
        name: def.name,
        columns: def.columns,
        rows: [],
        rowCount: 0,
        truncated: false
      };
      if (def.withoutRowid) {
        ctx.warn("sqlite.table", `表 ${def.name} 为 WITHOUT ROWID 表，暂不支持读取其数据`);
      } else if (reader.isStopped()) {
        table.truncated = true;
      } else {
        reader.readTable(def.rootPage, def.name, table, def.rowidAlias);
      }
      table.rowCount = table.rows.length;
      tables.push(table);
    }

    ctx.progress(1, "解析 SQLite 完成");
    return {
      format: "sqlite",
      pageSize: header.pageSize,
      encoding: header.encodingLabel,
      tables
    };
  } catch (err) {
    if (err instanceof OpenLoomFileViewerError) throw err;
    const message = err instanceof Error ? err.message : String(err);
    throw new OpenLoomFileViewerError("CORRUPT", `SQLite 解析失败：${message}`);
  }
}
