import { describe, expect, it } from "vitest";
import { OpenLoomFileViewerError, resolveLimits, type ParseContext } from "@open-loom.com/fileviewer-core";
import { PLUGIN_FORMATS, detectSqlite, parseSqlite } from "../parse";

function toBuf(u8: Uint8Array): ArrayBuffer {
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

function makeCtx(format?: string, warnings: string[] = []): ParseContext {
  return {
    format,
    limits: resolveLimits(),
    warn: code => {
      warnings.push(code);
    },
    progress: () => {},
    isAborted: () => false,
    throwIfAborted: () => {}
  };
}

function expectError(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(OpenLoomFileViewerError);
    expect((err as OpenLoomFileViewerError).code).toBe(code);
    return;
  }
  throw new Error("预期抛出错误但未抛出");
}

// ---------------------------------------------------------------------------
// 最小 SQLite 文件构造器：按官方 file format 生成文件头、sqlite_master 叶子页、
// 表叶子/内部页、记录（header + serial types + body）与溢出页链。
// ---------------------------------------------------------------------------

const MAGIC_BYTES = [0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66, 0x6f, 0x72, 0x6d, 0x61, 0x74, 0x20, 0x33, 0x00];

type TestValue = null | number | string | { real: number } | { blob: number[] };

function writeU16BE(buf: Uint8Array, o: number, v: number): void {
  buf[o] = (v >> 8) & 0xff;
  buf[o + 1] = v & 0xff;
}

function writeU32BE(buf: Uint8Array, o: number, v: number): void {
  buf[o] = (v >>> 24) & 0xff;
  buf[o + 1] = (v >>> 16) & 0xff;
  buf[o + 2] = (v >>> 8) & 0xff;
  buf[o + 3] = v & 0xff;
}

function u32Bytes(v: number): number[] {
  return [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
}

function encodeVarint(value: number): number[] {
  let v = Math.max(0, Math.floor(value));
  if (v <= 0x7f) return [v];
  const groups: number[] = [];
  while (v > 0) {
    groups.unshift(v % 128);
    v = Math.floor(v / 128);
  }
  if (groups.length > 8) throw new Error("测试构造器不支持超过 8 字节的 varint");
  for (let i = 0; i < groups.length - 1; i++) groups[i] |= 0x80;
  return groups;
}

function encodeTextBytes(s: string, encoding: number): number[] {
  const out: number[] = [];
  if (encoding === 2 || encoding === 3) {
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      const lo = c & 0xff;
      const hi = (c >> 8) & 0xff;
      if (encoding === 2) out.push(lo, hi);
      else out.push(hi, lo);
    }
    return out;
  }
  for (let i = 0; i < s.length; i++) {
    let cp = s.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < s.length) {
      const low = s.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00);
        i++;
      }
    }
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  }
  return out;
}

function intBytes(v: number, n: number): number[] {
  let x = v < 0 ? Math.pow(2, n * 8) + v : v;
  const out: number[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const shift = Math.pow(2, i * 8);
    const byte = Math.floor(x / shift) % 256;
    out.push(byte);
    x -= byte * shift;
  }
  return out;
}

function encodeInt(v: number): { serial: number; bytes: number[] } {
  if (v === 0) return { serial: 8, bytes: [] };
  if (v === 1) return { serial: 9, bytes: [] };
  if (v >= -128 && v <= 127) return { serial: 1, bytes: intBytes(v, 1) };
  if (v >= -32768 && v <= 32767) return { serial: 2, bytes: intBytes(v, 2) };
  if (v >= -8388608 && v <= 8388607) return { serial: 3, bytes: intBytes(v, 3) };
  if (v >= -2147483648 && v <= 2147483647) return { serial: 4, bytes: intBytes(v, 4) };
  if (v >= -140737488355328 && v <= 140737488355327) return { serial: 5, bytes: intBytes(v, 6) };
  return { serial: 6, bytes: intBytes(v, 8) };
}

function encodeRecord(values: TestValue[], encoding = 1): number[] {
  const serials: number[] = [];
  const body: number[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === null) {
      serials.push(0);
    } else if (typeof v === "number") {
      const info = encodeInt(v);
      serials.push(info.serial);
      for (let k = 0; k < info.bytes.length; k++) body.push(info.bytes[k]);
    } else if (typeof v === "string") {
      const bytes = encodeTextBytes(v, encoding);
      serials.push(13 + 2 * bytes.length);
      for (let k = 0; k < bytes.length; k++) body.push(bytes[k]);
    } else if ("real" in v) {
      serials.push(7);
      const dv = new DataView(new ArrayBuffer(8));
      dv.setFloat64(0, v.real, false);
      for (let k = 0; k < 8; k++) body.push(dv.getUint8(k));
    } else {
      serials.push(12 + 2 * v.blob.length);
      for (let k = 0; k < v.blob.length; k++) body.push(v.blob[k]);
    }
  }
  const serialBytes: number[] = [];
  for (let i = 0; i < serials.length; i++) {
    const enc = encodeVarint(serials[i]);
    for (let k = 0; k < enc.length; k++) serialBytes.push(enc[k]);
  }
  let headerSize = serialBytes.length + 1;
  let headerVar = encodeVarint(headerSize);
  while (headerVar.length + serialBytes.length !== headerSize) {
    headerSize = serialBytes.length + headerVar.length;
    headerVar = encodeVarint(headerSize);
  }
  return [...headerVar, ...serialBytes, ...body];
}

/** 与官方一致的本地负载长度：maxLocal = usable-35；M = floor((usable-12)*32/255)-23；K = M + (P-M)%(usable-4) */
function localPayloadSize(payloadLen: number, usableSize: number): number {
  const maxLocal = usableSize - 35;
  if (payloadLen <= maxLocal) return payloadLen;
  const minLocal = Math.floor(((usableSize - 12) * 32) / 255) - 23;
  const k = minLocal + ((payloadLen - minLocal) % (usableSize - 4));
  return k <= maxLocal ? k : minLocal;
}

function writeHeaderFile(
  buf: Uint8Array,
  opts: { pageSize: number; pageCount: number; encoding: number }
): void {
  buf.set(MAGIC_BYTES, 0);
  writeU16BE(buf, 16, opts.pageSize === 65536 ? 1 : opts.pageSize);
  buf[18] = 1;
  buf[19] = 1;
  buf[20] = 0;
  buf[21] = 64;
  buf[22] = 32;
  buf[23] = 32;
  writeU32BE(buf, 24, 1);
  writeU32BE(buf, 28, opts.pageCount);
  writeU32BE(buf, 40, 1);
  writeU32BE(buf, 44, 4);
  writeU32BE(buf, 56, opts.encoding);
  writeU32BE(buf, 92, 1);
  writeU32BE(buf, 96, 3045000);
}

class DbBuilder {
  readonly pageSize: number;
  readonly usableSize: number;
  readonly encoding: number;
  readonly pages = new Map<number, Uint8Array>();
  nextPage = 1;

  constructor(opts: { pageSize?: number; encoding?: number } = {}) {
    this.pageSize = opts.pageSize ?? 4096;
    this.encoding = opts.encoding ?? 1;
    this.usableSize = this.pageSize;
  }

  allocPage(): number {
    const n = this.nextPage++;
    this.pages.set(n, new Uint8Array(this.pageSize));
    return n;
  }

  setPage(n: number, bytes: Uint8Array): void {
    if (n >= this.nextPage) this.nextPage = n + 1;
    this.pages.set(n, bytes);
  }

  /** 表叶子页 cell：varint payload_size + varint rowid + 本地 payload（超限时尾部 4 字节指向溢出页链） */
  leafCell(rowid: number, payload: number[]): number[] {
    const p = Uint8Array.from(payload);
    const local = localPayloadSize(p.length, this.usableSize);
    const out: number[] = [...encodeVarint(p.length), ...encodeVarint(rowid)];
    for (let i = 0; i < local; i++) out.push(p[i]);
    if (local < p.length) {
      const chunk = this.usableSize - 4;
      const remain = p.subarray(local);
      const pageNos: number[] = [];
      for (let done = 0; done < remain.length; done += chunk) pageNos.push(this.allocPage());
      for (let i = 0; i < pageNos.length; i++) {
        const buf = this.pages.get(pageNos[i]);
        if (!buf) throw new Error("溢出页未分配");
        writeU32BE(buf, 0, i + 1 < pageNos.length ? pageNos[i + 1] : 0);
        const part = remain.subarray(i * chunk, i * chunk + chunk);
        buf.set(part, 4);
      }
      out.push(...u32Bytes(pageNos[0]));
    }
    return out;
  }

  /** 表格叶子页（0x0d）；headerOffset=100 用于 page 1（前 100 字节为文件头），返回完整页，cell 指针相对页首 */
  leafPage(cells: number[][], headerOffset = 0): Uint8Array {
    const len = this.pageSize;
    const buf = new Uint8Array(len);
    let total = 0;
    for (let i = 0; i < cells.length; i++) total += cells[i].length;
    const contentStart = len - total;
    if (contentStart < headerOffset + 8 + cells.length * 2) throw new Error("测试构造：页容量不足");
    buf[headerOffset] = 0x0d;
    writeU16BE(buf, headerOffset + 3, cells.length);
    writeU16BE(buf, headerOffset + 5, contentStart);
    let cursor = contentStart;
    for (let i = 0; i < cells.length; i++) {
      writeU16BE(buf, headerOffset + 8 + i * 2, cursor);
      buf.set(cells[i], cursor);
      cursor += cells[i].length;
    }
    return buf;
  }

  /** 表内部页（0x05）：cell = 4 字节 left_child + varint key；页头 offset 8 为 right_child */
  interiorPage(cells: { left: number; key: number }[], right: number): Uint8Array {
    const buf = new Uint8Array(this.pageSize);
    const rows = cells.map(c => [...u32Bytes(c.left), ...encodeVarint(c.key)]);
    let total = 0;
    for (let i = 0; i < rows.length; i++) total += rows[i].length;
    const contentStart = this.pageSize - total;
    buf[0] = 0x05;
    writeU16BE(buf, 3, rows.length);
    writeU16BE(buf, 5, contentStart);
    writeU32BE(buf, 8, right);
    let cursor = contentStart;
    for (let i = 0; i < rows.length; i++) {
      writeU16BE(buf, 12 + i * 2, cursor);
      buf.set(rows[i], cursor);
      cursor += rows[i].length;
    }
    return buf;
  }

  /** 写 page 1：100 字节文件头 + sqlite_master 叶子页记录（type, name, tbl_name, rootpage, sql） */
  setMaster(defs: { name: string; rootpage: number; sql: string }[]): void {
    const cells = defs.map((d, i) =>
      this.leafCell(i + 1, encodeRecord(["table", d.name, d.name, d.rootpage, d.sql], this.encoding))
    );
    const page = this.leafPage(cells, 100);
    writeHeaderFile(page, { pageSize: this.pageSize, pageCount: 0, encoding: this.encoding });
    this.setPage(1, page);
  }

  toBytes(): Uint8Array {
    const count = Math.max(this.nextPage - 1, 1);
    const out = new Uint8Array(count * this.pageSize);
    this.pages.forEach((buf, n) => {
      out.set(buf, (n - 1) * this.pageSize);
    });
    writeHeaderFile(out, { pageSize: this.pageSize, pageCount: count, encoding: this.encoding });
    return out;
  }
}

const USERS_SQL = "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, age INTEGER, score REAL, note TEXT)";

/** pageSize=4096：page 1 sqlite_master 含 users 表定义，page 2 为 users 表叶子页（3 行） */
function buildUsersDb(): Uint8Array {
  const b = new DbBuilder({ pageSize: 4096 });
  b.setMaster([{ name: "users", rootpage: 2, sql: USERS_SQL }]);
  b.setPage(2, new Uint8Array(4096));
  const cells = [
    b.leafCell(1, encodeRecord([1, "Alice", 30, { real: 95.5 }, null])),
    b.leafCell(2, encodeRecord([2, "张三", -5, { real: 0 }, ""])),
    b.leafCell(3, encodeRecord([3, "Bob", null, { real: 3.25 }, "hello"]))
  ];
  b.setPage(2, b.leafPage(cells));
  return b.toBytes();
}

/** 内部表页（0x05）遍历：根页 2 → 子页 3/4/5 */
function buildInteriorDb(): Uint8Array {
  const b = new DbBuilder({ pageSize: 4096 });
  b.setMaster([{ name: "items", rootpage: 2, sql: "CREATE TABLE items (id INTEGER, label TEXT)" }]);
  b.setPage(3, b.leafPage([b.leafCell(1, encodeRecord([1, "a"])), b.leafCell(2, encodeRecord([2, "b"]))]));
  b.setPage(4, b.leafPage([b.leafCell(50, encodeRecord([50, "c"]))]));
  b.setPage(5, b.leafPage([b.leafCell(90, encodeRecord([90, "d"]))]));
  b.setPage(
    2,
    b.interiorPage(
      [
        { left: 3, key: 2 },
        { left: 4, key: 50 }
      ],
      5
    )
  );
  return b.toBytes();
}

/** 溢出页链：pageSize=512，两行分别命中 K 分支（1 个溢出页）与 M 分支（3 个溢出页） */
function buildOverflowDb(): Uint8Array {
  const b = new DbBuilder({ pageSize: 512 });
  b.setMaster([{ name: "t", rootpage: 2, sql: "CREATE TABLE t (a TEXT, b TEXT)" }]);
  b.setPage(2, new Uint8Array(512));
  const longK = "x".repeat(600);
  const longM = "0123456789".repeat(149) + "abcdef"; // 1496 字符 → payload 1500 触发 M 分支
  const cells = [
    b.leafCell(1, encodeRecord(["short", "v"])),
    b.leafCell(2, encodeRecord([longK, "tail"])),
    b.leafCell(3, encodeRecord([longM, null]))
  ];
  b.setPage(2, b.leafPage(cells));
  return b.toBytes();
}

/** 大表 B-tree：pageSize=16384，每叶子页 500 行，根页为内部页（仅 1 页时仍为叶子页） */
function buildBigTableDb(rowCount: number): Uint8Array {
  const pageSize = 16384;
  const rowsPerPage = 500;
  const b = new DbBuilder({ pageSize });
  b.setMaster([{ name: "big", rootpage: 2, sql: "CREATE TABLE big (id INTEGER PRIMARY KEY, name TEXT)" }]);
  const leafCount = Math.max(1, Math.ceil(rowCount / rowsPerPage));
  if (leafCount === 1) {
    const cells: number[][] = [];
    for (let i = 1; i <= rowCount; i++) cells.push(b.leafCell(i, encodeRecord([i, `row-${i}`])));
    b.setPage(2, b.leafPage(cells));
    return b.toBytes();
  }
  // 预占根页 2，叶子页从 3 开始分配
  b.setPage(2, new Uint8Array(pageSize));
  const leafPages: number[] = [];
  for (let p = 0; p < leafCount; p++) {
    const cells: number[][] = [];
    const last = Math.min((p + 1) * rowsPerPage, rowCount);
    for (let i = p * rowsPerPage + 1; i <= last; i++) {
      cells.push(b.leafCell(i, encodeRecord([i, `row-${i}`])));
    }
    const pg = b.allocPage();
    leafPages.push(pg);
    b.setPage(pg, b.leafPage(cells));
  }
  const interiorCells = leafPages.slice(0, -1).map((left, idx) => ({ left, key: (idx + 1) * rowsPerPage }));
  b.setPage(2, b.interiorPage(interiorCells, leafPages[leafPages.length - 1]));
  return b.toBytes();
}

function buildLongCellDb(): Uint8Array {
  const b = new DbBuilder({ pageSize: 4096 });
  b.setMaster([{ name: "docs", rootpage: 2, sql: "CREATE TABLE docs (content TEXT)" }]);
  b.setPage(2, new Uint8Array(4096));
  const cells = [b.leafCell(1, encodeRecord(["a".repeat(2500)])), b.leafCell(2, encodeRecord(["short"]))];
  b.setPage(2, b.leafPage(cells));
  return b.toBytes();
}

function buildEncodingDb(encoding: 2 | 3): Uint8Array {
  const b = new DbBuilder({ pageSize: 4096, encoding });
  b.setMaster([{ name: "t", rootpage: 2, sql: "CREATE TABLE t (a TEXT, b TEXT)" }]);
  b.setPage(2, new Uint8Array(4096));
  b.setPage(2, b.leafPage([b.leafCell(1, encodeRecord(["中文", "abc"], encoding))]));
  return b.toBytes();
}

function buildManyTablesDb(count: number): Uint8Array {
  const b = new DbBuilder({ pageSize: 65536 });
  const defs: { name: string; rootpage: number; sql: string }[] = [];
  for (let i = 0; i < count; i++) {
    defs.push({ name: `t${i}`, rootpage: 2, sql: `CREATE TABLE t${i} (a INTEGER)` });
  }
  b.setMaster(defs);
  b.setPage(2, new Uint8Array(65536));
  b.setPage(2, b.leafPage([b.leafCell(1, encodeRecord([1]))]));
  return b.toBytes();
}

describe("sqlite 插件解析", () => {
  it("PLUGIN_FORMATS 覆盖全部扩展名别名", () => {
    expect(PLUGIN_FORMATS).toEqual(["sqlite", "sqlite3", "db", "s3db"]);
  });

  it("detect：魔数命中返回 100，扩展名兜底返回 1，无关输入返回 0", () => {
    const sample = toBuf(buildUsersDb());
    expect(detectSqlite(sample, { ext: "sqlite" })).toBe(100);
    expect(detectSqlite(sample)).toBe(100);
    const junk = toBuf(new Uint8Array([1, 2, 3, 4]));
    expect(detectSqlite(junk, { ext: "sqlite" })).toBe(1);
    expect(detectSqlite(junk, { ext: "sqlite3" })).toBe(1);
    expect(detectSqlite(junk, { ext: "db" })).toBe(1);
    expect(detectSqlite(junk, { ext: "s3db" })).toBe(1);
    expect(detectSqlite(junk, { ext: "SQLITE" })).toBe(1);
    expect(detectSqlite(junk, { ext: "bin" })).toBe(0);
    expect(detectSqlite(junk)).toBe(0);
    expect(detectSqlite(new ArrayBuffer(0), { ext: "sqlite" })).toBe(1);
    expect(detectSqlite(new ArrayBuffer(0))).toBe(0);
  });

  it("解析正常样本：表名、列名、行值（含 NULL、整数、浮点、文本、空串）正确", () => {
    const warnings: string[] = [];
    const doc = parseSqlite(toBuf(buildUsersDb()), makeCtx("sqlite", warnings));
    expect(doc.format).toBe("sqlite");
    expect(doc.pageSize).toBe(4096);
    expect(doc.encoding).toBe("UTF-8");
    expect(doc.tables).toHaveLength(1);
    const users = doc.tables[0];
    expect(users.name).toBe("users");
    expect(users.columns).toEqual(["id", "name", "age", "score", "note"]);
    expect(users.rowCount).toBe(3);
    expect(users.truncated).toBe(false);
    expect(users.rows).toEqual([
      ["1", "Alice", "30", "95.5", null],
      ["2", "张三", "-5", "0", ""],
      ["3", "Bob", null, "3.25", "hello"]
    ]);
    expect(warnings).toEqual([]);
  });

  it("CREATE TABLE 解析：跳过表级约束、去除引号并跳过括号内逗号", () => {
    const sql =
      'CREATE TABLE order_items ("order id" INTEGER, [item-name] TEXT, `qty` INTEGER DEFAULT (0), ' +
      'PRIMARY KEY ("order id", [item-name]), CONSTRAINT fk_x FOREIGN KEY (`qty`) REFERENCES p(id), ' +
      "UNIQUE (`qty`), CHECK (`qty` >= 0))";
    const b = new DbBuilder({ pageSize: 4096 });
    b.setMaster([{ name: "order_items", rootpage: 2, sql }]);
    b.setPage(2, b.leafPage([]));
    const doc = parseSqlite(toBuf(b.toBytes()), makeCtx("sqlite"));
    expect(doc.tables).toHaveLength(1);
    expect(doc.tables[0].columns).toEqual(["order id", "item-name", "qty"]);
    expect(doc.tables[0].rows).toEqual([]);
    expect(doc.tables[0].rowCount).toBe(0);
  });

  it("内部表页（0x05）按中序递归读取全部叶子页", () => {
    const doc = parseSqlite(toBuf(buildInteriorDb()), makeCtx("sqlite"));
    expect(doc.tables).toHaveLength(1);
    const items = doc.tables[0];
    expect(items.name).toBe("items");
    expect(items.columns).toEqual(["id", "label"]);
    expect(items.rows).toEqual([
      ["1", "a"],
      ["2", "b"],
      ["50", "c"],
      ["90", "d"]
    ]);
    expect(items.truncated).toBe(false);
  });

  it("溢出页链：K 分支与 M 分支的长文本都能完整读回", () => {
    const doc = parseSqlite(toBuf(buildOverflowDb()), makeCtx("sqlite"));
    expect(doc.pageSize).toBe(512);
    const t = doc.tables[0];
    expect(t.name).toBe("t");
    expect(t.columns).toEqual(["a", "b"]);
    expect(t.rows).toHaveLength(3);
    expect(t.rows[0]).toEqual(["short", "v"]);
    const longK = "x".repeat(600);
    expect(t.rows[1]).toEqual([longK, "tail"]);
    const longM = "0123456789".repeat(149) + "abcdef";
    expect(t.rows[2][0]).toBe(longM);
    expect(t.rows[2][1]).toBeNull();
    expect(t.truncated).toBe(false);
  });

  it("UTF-16le / UTF-16be 文本编码正确解码", () => {
    const le = parseSqlite(toBuf(buildEncodingDb(2)), makeCtx("sqlite"));
    expect(le.encoding).toBe("UTF-16le");
    expect(le.tables[0].columns).toEqual(["a", "b"]);
    expect(le.tables[0].rows).toEqual([["中文", "abc"]]);

    const be = parseSqlite(toBuf(buildEncodingDb(3)), makeCtx("sqlite"));
    expect(be.encoding).toBe("UTF-16be");
    expect(be.tables[0].rows).toEqual([["中文", "abc"]]);
  });

  it("超过 5000 行截断并告警；恰好 5000 行不截断", () => {
    const warnings: string[] = [];
    const doc = parseSqlite(toBuf(buildBigTableDb(5010)), makeCtx("sqlite", warnings));
    expect(doc.pageSize).toBe(16384);
    const big = doc.tables[0];
    expect(big.rowCount).toBe(5000);
    expect(big.rows).toHaveLength(5000);
    expect(big.truncated).toBe(true);
    expect(big.rows[0]).toEqual(["1", "row-1"]);
    expect(big.rows[4999]).toEqual(["5000", "row-5000"]);
    expect(warnings).toContain("sqlite.truncated");

    const warnings2: string[] = [];
    const exact = parseSqlite(toBuf(buildBigTableDb(5000)), makeCtx("sqlite", warnings2));
    expect(exact.tables[0].rowCount).toBe(5000);
    expect(exact.tables[0].truncated).toBe(false);
    expect(warnings2).not.toContain("sqlite.truncated");
  });

  it("超长单元格文本截断为 2000 字符并追加省略号，同时告警", () => {
    const warnings: string[] = [];
    const doc = parseSqlite(toBuf(buildLongCellDb()), makeCtx("sqlite", warnings));
    const rows = doc.tables[0].rows;
    expect(rows[0][0]).toBe("a".repeat(2000) + "…");
    expect(rows[1][0]).toBe("short");
    expect(warnings).toContain("sqlite.truncated");
  });

  it("表数量超过 100 张时截断并告警", () => {
    const warnings: string[] = [];
    const doc = parseSqlite(toBuf(buildManyTablesDb(105)), makeCtx("sqlite", warnings));
    expect(doc.tables).toHaveLength(100);
    expect(doc.tables[0].name).toBe("t0");
    expect(doc.tables[99].name).toBe("t99");
    expect(doc.tables[0].rows).toEqual([["1"]]);
    expect(warnings).toContain("sqlite.limit");
  });

  it("INTEGER PRIMARY KEY 列在记录中存 NULL 时以 rowid 填充，非别名场景保持 NULL", () => {
    const b = new DbBuilder({ pageSize: 4096 });
    b.setMaster([
      { name: "alias_t", rootpage: 2, sql: "CREATE TABLE alias_t (id INTEGER PRIMARY KEY, v TEXT)" },
      { name: "plain_t", rootpage: 3, sql: "CREATE TABLE plain_t (id INTEGER, v TEXT)" },
      { name: "desc_t", rootpage: 4, sql: "CREATE TABLE desc_t (id INTEGER PRIMARY KEY DESC, v TEXT)" },
      {
        name: "table_pk_t",
        rootpage: 5,
        sql: 'CREATE TABLE "table_pk_t" (k INTEGER, v TEXT, CONSTRAINT pk PRIMARY KEY (k))'
      }
    ]);
    b.setPage(
      2,
      b.leafPage([b.leafCell(7, encodeRecord([null, "x"])), b.leafCell(42, encodeRecord([null, "y"]))])
    );
    b.setPage(3, b.leafPage([b.leafCell(7, encodeRecord([null, "x"]))]));
    b.setPage(4, b.leafPage([b.leafCell(7, encodeRecord([null, "x"]))]));
    b.setPage(5, b.leafPage([b.leafCell(9, encodeRecord([null, "z"]))]));
    const doc = parseSqlite(toBuf(b.toBytes()), makeCtx("sqlite"));
    expect(doc.tables.map(t => t.name)).toEqual(["alias_t", "plain_t", "desc_t", "table_pk_t"]);
    expect(doc.tables[0].rows).toEqual([
      ["7", "x"],
      ["42", "y"]
    ]);
    expect(doc.tables[1].rows).toEqual([[null, "x"]]);
    expect(doc.tables[2].rows).toEqual([[null, "x"]]);
    expect(doc.tables[3].rows).toEqual([["9", "z"]]);
  });

  it("WITHOUT ROWID 表跳过读取并告警，不影响其他表", () => {
    const warnings: string[] = [];
    const b = new DbBuilder({ pageSize: 4096 });
    b.setMaster([
      { name: "kv", rootpage: 2, sql: "CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID" },
      { name: "normal", rootpage: 3, sql: "CREATE TABLE normal (id INTEGER PRIMARY KEY, v TEXT)" }
    ]);
    // 索引叶子页（0x0a）：若被误当作表页读取会解析失败
    const idxPage = new Uint8Array(4096);
    idxPage[0] = 0x0a;
    b.setPage(2, idxPage);
    b.setPage(3, b.leafPage([b.leafCell(1, encodeRecord([null, "ok"]))]));
    const doc = parseSqlite(toBuf(b.toBytes()), makeCtx("sqlite", warnings));
    expect(doc.tables.map(t => t.name)).toEqual(["kv", "normal"]);
    expect(doc.tables[0].columns).toEqual(["k", "v"]);
    expect(doc.tables[0].rows).toEqual([]);
    expect(doc.tables[1].rows).toEqual([["1", "ok"]]);
    expect(warnings).toContain("sqlite.table");
  });

  it("损坏输入抛 CORRUPT", () => {
    expectError(() => parseSqlite(toBuf(new Uint8Array([1, 2, 3, 4])), makeCtx()), "CORRUPT");

    const valid = buildUsersDb();
    // 文件头不足 100 字节
    expectError(() => parseSqlite(toBuf(valid.subarray(0, 50)), makeCtx()), "CORRUPT");

    // 魔数正确但页大小非法（768 不是 2 的幂）
    const badPageSize = valid.slice();
    badPageSize[16] = 0x03;
    badPageSize[17] = 0x00;
    expectError(() => parseSqlite(toBuf(badPageSize), makeCtx()), "CORRUPT");

    // 根页（sqlite_master）B-tree 页类型非法
    const badRoot = valid.slice();
    badRoot[100] = 0x0a;
    expectError(() => parseSqlite(toBuf(badRoot), makeCtx()), "CORRUPT");
  });
});
