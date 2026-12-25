import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { gzipSync, strToU8 } from "fflate";
import {
  OpenLoomFileViewerError,
  ZipArchive,
  resolveLimits,
  type Limits,
  type ParseContext
} from "@open-loom.com/fileviewer-core";
import { buildZip } from "../../../../test-utils/zip-builder";
import { PLUGIN_FORMATS, detectArchive, gunzipWithLimits, parseArchive } from "../parse";
import { extractRarEntry, listRarEntries, type RarExtractor } from "../rar";

const rarState = vi.hoisted(() => ({
  arcFlags: {} as Record<string, boolean>,
  files: [] as { name: string; isDir?: boolean; size?: number; packSize?: number; encrypted?: boolean }[],
  extractData: {} as Record<string, Uint8Array>,
  extractThrow: "" as string,
  createThrow: "" as string
}));

vi.mock("node-unrar-js", () => ({
  createExtractorFromData: async () => {
    if (rarState.createThrow) throw new Error(rarState.createThrow);
    return {
      getFileList() {
        const headers = rarState.files.map(f => ({
          name: f.name,
          flags: { directory: !!f.isDir, encrypted: !!f.encrypted, solid: false },
          packSize: f.packSize ?? 0,
          unpSize: f.size ?? 0
        }));
        return { arcHeader: { flags: rarState.arcFlags }, fileHeaders: headers.values() };
      },
      extract(opts?: { files?: string[] }) {
        if (rarState.extractThrow) throw new Error(rarState.extractThrow);
        const names = opts?.files ?? rarState.files.map(f => f.name);
        function* gen() {
          for (const n of names) {
            const f = rarState.files.find(x => x.name === n);
            if (!f) continue;
            yield {
              fileHeader: { name: n, flags: { directory: !!f.isDir, encrypted: !!f.encrypted } },
              extraction: rarState.extractData[n]
            };
          }
        }
        return { files: gen() };
      }
    } as unknown as RarExtractor;
  }
}));

function toBuf(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function sevenZFixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/7z/${name}`, import.meta.url))));
}

function makeCtx(limits?: Partial<Limits>, aborted = false, name?: string): ParseContext {
  return {
    ...(name ? { name } : {}),
    limits: resolveLimits(limits),
    warn: () => {},
    progress: () => {},
    isAborted: () => aborted,
    throwIfAborted: () => {
      if (aborted) throw new OpenLoomFileViewerError("ABORTED", "已取消");
    }
  };
}

async function expectAsyncError(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(OpenLoomFileViewerError);
    expect((err as OpenLoomFileViewerError).code).toBe(code);
    return;
  }
  throw new Error("预期抛出错误但未抛出");
}

function concat(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function writeOctal(block: Uint8Array, off: number, len: number, value: number): void {
  const s = value.toString(8).padStart(len - 1, "0").slice(0, len - 1);
  for (let i = 0; i < s.length; i++) block[off + i] = s.charCodeAt(i);
  block[off + len - 1] = 0;
}

interface TarInput {
  name: string;
  data?: string | Uint8Array;
  type?: string;
}

const te = new TextEncoder();

function tarBlock(name: string, data: Uint8Array, type: string): Uint8Array {
  const block = new Uint8Array(512);
  block.set(te.encode(name).subarray(0, 100), 0);
  writeOctal(block, 100, 8, 0o644);
  writeOctal(block, 108, 8, 0);
  writeOctal(block, 116, 8, 0);
  writeOctal(block, 124, 12, data.length);
  writeOctal(block, 136, 12, 0);
  block[156] = type.charCodeAt(0);
  block.set(te.encode("ustar\0"), 257);
  block.set(te.encode("00"), 263);
  for (let i = 148; i < 156; i++) block[i] = 0x20;
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += block[i];
  const oct = sum.toString(8).padStart(6, "0");
  for (let i = 0; i < 6; i++) block[148 + i] = oct.charCodeAt(i);
  block[154] = 0;
  block[155] = 0x20;
  return block;
}

function buildTar(entries: TarInput[]): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const e of entries) {
    const data = typeof e.data === "string" ? te.encode(e.data) : e.data ?? new Uint8Array(0);
    parts.push(tarBlock(e.name, data, e.type ?? "0"));
    if (data.length > 0) {
      const padded = new Uint8Array(Math.ceil(data.length / 512) * 512);
      padded.set(data, 0);
      parts.push(padded);
    }
  }
  parts.push(new Uint8Array(1024));
  return concat(parts);
}

function paxRecord(key: string, value: string): string {
  const body = ` ${key}=${value}\n`;
  let len = body.length + 1;
  while (String(len).length + body.length !== len) len = String(len).length + body.length;
  return `${len}${body}`;
}

function gzipWithName(data: Uint8Array, name: string): Uint8Array {
  const gz = gzipSync(data);
  const nameBytes = te.encode(name);
  const out = new Uint8Array(gz.length + nameBytes.length + 1);
  out.set(gz.subarray(0, 10), 0);
  out[3] |= 0x08;
  out.set(nameBytes, 10);
  out[10 + nameBytes.length] = 0;
  out.set(gz.subarray(10), 10 + nameBytes.length + 1);
  return out;
}

interface RawZipInput {
  name?: string;
  nameBytes?: Uint8Array;
  data?: Uint8Array;
  flags?: number;
  method?: number;
}

function buildRawZip(entries: RawZipInput[]): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const flags = e.flags ?? 0;
    const method = e.method ?? 0;
    const nameBytes = e.nameBytes ?? te.encode(e.name ?? "");
    const data = e.data ?? new Uint8Array(0);
    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, flags, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, flags, true);
    cv.setUint16(10, method, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    localParts.push(local);
    centralParts.push(cd);
    offset += local.length;
  }
  const central = concat(centralParts);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, central.length, true);
  ev.setUint32(16, offset, true);
  return concat([...localParts, central, eocd]);
}

function rarBytes(): Uint8Array {
  const out = new Uint8Array(16);
  out.set([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00], 0);
  return out;
}

function resetRarState(): void {
  rarState.arcFlags = {};
  rarState.files = [];
  rarState.extractData = {};
  rarState.extractThrow = "";
  rarState.createThrow = "";
}

describe("PLUGIN_FORMATS", () => {
  it("包含约定格式（含 7z）", () => {
    expect([...PLUGIN_FORMATS]).toEqual(["zip", "rar", "tar", "gz", "tgz", "7z"]);
    expect(PLUGIN_FORMATS.includes("7z")).toBe(true);
  });
});

describe("detectArchive", () => {
  it("识别 ZIP 魔数（权重 90，低于 epub / ofd / odf / xps 等 ZIP 容器专用插件）", () => {
    const zip = buildZip({ "a.txt": "hello" });
    expect(detectArchive(toBuf(zip))).toBe(90);
  });

  it("OOXML ZIP 返回 0 交由 Office 插件处理", () => {
    expect(detectArchive(toBuf(buildZip({ "word/document.xml": "<w/>" })))).toBe(0);
    expect(detectArchive(toBuf(buildZip({ "xl/workbook.xml": "<w/>" })))).toBe(0);
    expect(detectArchive(toBuf(buildZip({ "ppt/presentation.xml": "<p/>" })))).toBe(0);
    // xlsb 二进制工作簿由表格插件解析，压缩包插件让位
    expect(detectArchive(toBuf(buildZip({ "xl/workbook.bin": new Uint8Array([1, 2]) })))).toBe(0);
  });

  it("识别 RAR / GZIP / TAR / 7z 魔数", () => {
    expect(detectArchive(toBuf(rarBytes()))).toBe(100);
    expect(detectArchive(toBuf(gzipSync(strToU8("hi"))))).toBe(100);
    expect(detectArchive(toBuf(buildTar([{ name: "a.txt", data: "hi" }])))).toBe(100);
    expect(detectArchive(toBuf(Uint8Array.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 0])))).toBe(100);
  });

  it("无法识别时按扩展名兜底返回 1", () => {
    const junk = Uint8Array.from([1, 2, 3, 4, 5]).buffer;
    expect(detectArchive(junk, { ext: "zip" })).toBe(1);
    expect(detectArchive(junk, { ext: "TGZ" })).toBe(1);
  });

  it("无效或空输入返回 0 且不抛错", () => {
    const junk = Uint8Array.from([1, 2, 3, 4, 5]).buffer;
    expect(detectArchive(junk)).toBe(0);
    expect(detectArchive(junk, { ext: "txt" })).toBe(0);
    expect(detectArchive(new ArrayBuffer(0))).toBe(0);
  });
});

describe("parseArchive - ZIP", () => {
  it("稀疏模式按 hint.entries 判定，parse 接受 ctx.zip 构建目录树", async () => {
    expect(detectArchive(new ArrayBuffer(0), { container: "zip", entries: ["docs/readme.txt"] })).toBe(90);
    expect(detectArchive(new ArrayBuffer(0), { container: "zip", entries: ["word/document.xml"] })).toBe(0);
    const zip = buildZip({ "root.txt": "abc", "docs/readme.txt": "hello" });
    const doc = await parseArchive(new ArrayBuffer(0), { ...makeCtx(), zip: new ZipArchive(toBuf(zip)) });
    expect(doc.format).toBe("zip");
    expect(doc.entries.map(e => e.name)).toEqual(["docs", "root.txt"]);
  });

  it("解析目录树并统计文件数/大小", async () => {
    const zip = buildZip({
      "root.txt": "abc",
      "docs/readme.txt": "hello world",
      "docs/img/logo.bin": new Uint8Array([1, 2, 3])
    });
    const doc = await parseArchive(toBuf(zip), makeCtx());
    expect(doc.format).toBe("zip");
    expect(doc.fileCount).toBe(3);
    expect(doc.dirCount).toBe(2);
    expect(doc.totalSize).toBe(3 + 11 + 3);
    expect(doc.entries.map(e => e.name)).toEqual(["docs", "root.txt"]);
    const docs = doc.entries[0];
    expect(docs.isDir).toBe(true);
    expect(docs.children?.map(e => e.name)).toEqual(["img", "readme.txt"]);
    const img = docs.children?.[0];
    expect(img?.isDir).toBe(true);
    expect(img?.children?.[0].path).toBe("docs/img/logo.bin");
    expect(img?.children?.[0].raw).toBe("docs/img/logo.bin");
    expect(img?.children?.[0].size).toBe(3);
  });

  it("自动补齐隐式目录并规范化反斜杠", async () => {
    const raw = buildRawZip([{ name: "a\\b\\c.txt", data: te.encode("x") }]);
    const doc = await parseArchive(toBuf(raw), makeCtx());
    expect(doc.entries[0].name).toBe("a");
    expect(doc.entries[0].children?.[0].name).toBe("b");
    expect(doc.entries[0].children?.[0].children?.[0].name).toBe("c.txt");
  });

  it("未设置 UTF-8 标志的 GBK 文件名回退解码", async () => {
    const gbkName = Uint8Array.from([0xd6, 0xd0, 0xce, 0xc4, 0x2e, 0x74, 0x78, 0x74]); // 中文.txt
    const raw = buildRawZip([{ nameBytes: gbkName, data: te.encode("hi") }]);
    const doc = await parseArchive(toBuf(raw), makeCtx());
    expect(doc.entries[0].name).toBe("中文.txt");
  });

  it("加密条目被标记为 encrypted", async () => {
    const raw = buildRawZip([{ name: "secret.txt", flags: 1, data: te.encode("x") }]);
    const doc = await parseArchive(toBuf(raw), makeCtx());
    expect(doc.entries[0].encrypted).toBe(true);
  });

  it("同名条目保留先出现的条目", async () => {
    const raw = buildRawZip([
      { name: "dup.txt", data: te.encode("1") },
      { name: "dup.txt", data: te.encode("22") }
    ]);
    const doc = await parseArchive(toBuf(raw), makeCtx());
    expect(doc.fileCount).toBe(1);
    expect(doc.entries[0].size).toBe(1);
  });

  it("条目数超限抛 LIMIT_EXCEEDED", async () => {
    const zip = buildZip({ "a.txt": "1", "b.txt": "2" });
    await expectAsyncError(parseArchive(toBuf(zip), makeCtx({ maxZipEntries: 1 })), "LIMIT_EXCEEDED");
  });

  it("空内容与无法识别内容抛 CORRUPT", async () => {
    await expectAsyncError(parseArchive(new ArrayBuffer(0), makeCtx()), "CORRUPT");
    await expectAsyncError(parseArchive(Uint8Array.from([1, 2, 3, 4]).buffer, makeCtx()), "CORRUPT");
  });

  it("已取消时抛 ABORTED", async () => {
    const zip = buildZip({ "a.txt": "1" });
    await expectAsyncError(parseArchive(toBuf(zip), makeCtx(undefined, true)), "ABORTED");
  });
});

describe("parseArchive - TAR", () => {
  it("解析普通条目与目录条目", async () => {
    const tar = buildTar([
      { name: "pkg/", type: "5" },
      { name: "pkg/a.txt", data: "hello" },
      { name: "b.txt", data: "world!" }
    ]);
    const doc = await parseArchive(toBuf(tar), makeCtx());
    expect(doc.format).toBe("tar");
    expect(doc.fileCount).toBe(2);
    expect(doc.totalSize).toBe(11);
    expect(doc.entries.map(e => e.name)).toEqual(["pkg", "b.txt"]);
    expect(doc.entries[0].children?.[0].name).toBe("a.txt");
  });

  it("支持 GNU longname（L 类型头）", async () => {
    const longName = "deep/" + "very-long-name-".repeat(8) + "file.txt";
    const tar = buildTar([
      { name: "././@LongLink", data: longName + "\0", type: "L" },
      { name: "deep/very-long-name-short.txt", data: "data" }
    ]);
    const doc = await parseArchive(toBuf(tar), makeCtx());
    expect(doc.entries[0].name).toBe("deep");
    expect(doc.entries[0].children?.[0].name).toBe(longName.slice("deep/".length));
    expect(doc.entries[0].children?.[0].size).toBe(4);
  });

  it("支持 PAX path 扩展头", async () => {
    const longName = "pax/" + "segment-".repeat(20) + "end.txt";
    const rec = paxRecord("path", longName);
    const tar = buildTar([
      { name: "PaxHeader/entry", data: rec, type: "x" },
      { name: "pax/placeholder.txt", data: "ok" }
    ]);
    const doc = await parseArchive(toBuf(tar), makeCtx());
    expect(doc.entries[0].name).toBe("pax");
    expect(doc.entries[0].children?.[0].name).toBe(longName.slice("pax/".length));
    expect(doc.entries[0].children?.[0].size).toBe(2);
  });

  it("校验失败的 TAR 抛 CORRUPT", async () => {
    const tar = buildTar([{ name: "a.txt", data: "hello" }]);
    tar[0] = 0x41; // 破坏名称，checksum 不再匹配
    await expectAsyncError(parseArchive(toBuf(tar), makeCtx()), "CORRUPT");
  });

  it("单条目大小超限不阻断目录解析", async () => {
    const tar = buildTar([{ name: "big.txt", data: "0123456789" }]);
    const doc = await parseArchive(toBuf(tar), makeCtx({ maxZipEntryBytes: 4 }));
    expect(doc.entries[0].name).toBe("big.txt");
    expect(doc.entries[0].size).toBe(10);
  });
});

describe("parseArchive - GZ / TGZ", () => {
  it("无原始文件名的 GZ 生成单文件条目", async () => {
    const gz = gzipSync(strToU8("hello gzip"));
    const doc = await parseArchive(toBuf(gz), makeCtx());
    expect(doc.format).toBe("gz");
    expect(doc.fileCount).toBe(1);
    expect(doc.entries[0].isDir).toBe(false);
    expect(doc.entries[0].name).toBe("");
    expect(doc.entries[0].size).toBe(10);
  });

  it("读取 GZIP 头中的 FNAME 作为文件名", async () => {
    const gz = gzipWithName(strToU8("abc"), "report.pdf");
    const doc = await parseArchive(toBuf(gz), makeCtx());
    expect(doc.format).toBe("gz");
    expect(doc.entries[0].name).toBe("report.pdf");
    expect(doc.entries[0].size).toBe(3);
  });

  it("GZ 包裹 TAR 识别为 tgz 并展示目录树", async () => {
    const inner = buildTar([
      { name: "dir/", type: "5" },
      { name: "dir/one.txt", data: "111" },
      { name: "two.txt", data: "22" }
    ]);
    const gz = gzipSync(inner);
    const doc = await parseArchive(toBuf(gz), makeCtx());
    expect(doc.format).toBe("tgz");
    expect(doc.fileCount).toBe(2);
    expect(doc.entries.map(e => e.name)).toEqual(["dir", "two.txt"]);
    expect(doc.entries[0].children?.[0].size).toBe(3);
  });

  it("GZ 解压后超过条目上限抛 LIMIT_EXCEEDED", async () => {
    const gz = gzipSync(strToU8("0123456789"));
    await expectAsyncError(parseArchive(toBuf(gz), makeCtx({ maxZipEntryBytes: 4 })), "LIMIT_EXCEEDED");
  });

  it("gunzipWithLimits 对非法头抛 CORRUPT，对截断数据抛 CORRUPT", () => {
    const limits = resolveLimits();
    try {
      gunzipWithLimits(Uint8Array.from([0x1f, 0x8b, 7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), limits);
      throw new Error("预期抛出错误");
    } catch (err) {
      expect(err).toBeInstanceOf(OpenLoomFileViewerError);
      expect((err as OpenLoomFileViewerError).code).toBe("CORRUPT");
    }
    const gz = gzipSync(strToU8("data data data"));
    const truncated = gz.subarray(0, gz.length - 6);
    expect(() => gunzipWithLimits(truncated, limits)).toThrow(OpenLoomFileViewerError);
  });
});

describe("parseArchive - 7z", () => {
  it("解析 7z 归档并构建目录树（中文名、空文件与目录条目）", async () => {
    const doc = await parseArchive(toBuf(sevenZFixture("basic-lzma2.7z")), makeCtx());
    expect(doc.format).toBe("7z");
    expect(doc.fileCount).toBe(4);
    expect(doc.dirCount).toBe(2);
    expect(doc.totalSize).toBe(1095);
    expect(doc.unsupported).toBeUndefined();
    expect(doc.entries.map(e => e.name)).toEqual(["basic"]);
    const basic = doc.entries[0];
    expect(basic.isDir).toBe(true);
    expect(basic.children?.map(e => e.name)).toEqual(["sub", "data.bin", "empty.txt", "readme.txt"]);
    const sub = basic.children?.find(e => e.name === "sub");
    expect(sub?.children?.[0]).toMatchObject({ name: "笔记.txt", isDir: false, size: 28 });
    expect(basic.children?.find(e => e.name === "empty.txt")?.size).toBe(0);
  });

  it("头加密抛 ENCRYPTED，内容加密条目在目录中标记 encrypted", async () => {
    await expectAsyncError(parseArchive(toBuf(sevenZFixture("encrypted-header.7z")), makeCtx()), "ENCRYPTED");
    const doc = await parseArchive(toBuf(sevenZFixture("encrypted-entries.7z")), makeCtx());
    const src2 = doc.entries.find(e => e.name === "src2");
    expect(src2?.children?.find(e => e.name === "一.txt")).toMatchObject({ isDir: false, encrypted: true });
  });

  it("未知编码器归档仍可列出目录而不阻断解析", async () => {
    const doc = await parseArchive(toBuf(sevenZFixture("unsupported-bzip2.7z")), makeCtx());
    expect(doc.format).toBe("7z");
    expect(doc.fileCount).toBe(1);
    expect(doc.entries[0].name).toBe("bz.txt");
  });

  it("截断归档与分卷 7z 分别抛 CORRUPT 与 UNSUPPORTED_FORMAT", async () => {
    await expectAsyncError(parseArchive(toBuf(sevenZFixture("truncated.7z")), makeCtx()), "CORRUPT");
    await expectAsyncError(
      parseArchive(toBuf(sevenZFixture("truncated.7z")), makeCtx(undefined, false, "archive.7z.001")),
      "UNSUPPORTED_FORMAT"
    );
    await expectAsyncError(
      parseArchive(toBuf(Uint8Array.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0x00])), makeCtx()),
      "CORRUPT"
    );
  });

  it("条目数超限抛 LIMIT_EXCEEDED，中止信号抛 ABORTED", async () => {
    await expectAsyncError(
      parseArchive(toBuf(sevenZFixture("basic-lzma2.7z")), makeCtx({ maxZipEntries: 3 })),
      "LIMIT_EXCEEDED"
    );
    await expectAsyncError(parseArchive(toBuf(sevenZFixture("basic-lzma2.7z")), makeCtx(undefined, true)), "ABORTED");
  });
});

describe("parseArchive - RAR", () => {
  it("列出条目并构建目录树", async () => {
    resetRarState();
    rarState.files = [
      { name: "docs", isDir: true },
      { name: "docs/a.txt", size: 5, packSize: 4 },
      { name: "b.txt", size: 3, packSize: 3, encrypted: true }
    ];
    const doc = await parseArchive(toBuf(rarBytes()), makeCtx());
    expect(doc.format).toBe("rar");
    expect(doc.fileCount).toBe(2);
    expect(doc.dirCount).toBe(1);
    expect(doc.totalSize).toBe(8);
    expect(doc.entries.map(e => e.name)).toEqual(["docs", "b.txt"]);
    expect(doc.entries[1].encrypted).toBe(true);
    expect(doc.entries[1].compressedSize).toBe(3);
  });

  it("分卷 RAR 抛 UNSUPPORTED_FORMAT，头部加密抛 ENCRYPTED", async () => {
    resetRarState();
    rarState.files = [{ name: "a.txt", size: 1 }];
    rarState.arcFlags = { volume: true };
    await expectAsyncError(parseArchive(toBuf(rarBytes()), makeCtx()), "UNSUPPORTED_FORMAT");
    rarState.arcFlags = { headerEncrypted: true };
    await expectAsyncError(parseArchive(toBuf(rarBytes()), makeCtx()), "ENCRYPTED");
  });

  it("条目数超限抛 LIMIT_EXCEEDED，单条目或累计大小超限不阻断目录解析", async () => {
    resetRarState();
    rarState.files = [
      { name: "a.txt", size: 10 },
      { name: "b.txt", size: 10 }
    ];
    await expectAsyncError(parseArchive(toBuf(rarBytes()), makeCtx({ maxZipEntries: 1 })), "LIMIT_EXCEEDED");
    const doc = await parseArchive(toBuf(rarBytes()), makeCtx({ maxZipEntryBytes: 5, maxZipTotalBytes: 15 }));
    expect(doc.fileCount).toBe(2);
    expect(doc.totalSize).toBe(20);
    expect(doc.entries[0].size).toBe(10);
  });

  it("无法初始化时抛 CORRUPT", async () => {
    resetRarState();
    rarState.createThrow = "bad archive";
    await expectAsyncError(parseArchive(toBuf(rarBytes()), makeCtx()), "CORRUPT");
    resetRarState();
  });

  it("extractRarEntry 抽取条目、映射密码错误并累计限额", async () => {
    resetRarState();
    rarState.files = [{ name: "a.txt", size: 3 }];
    rarState.extractData = { "a.txt": Uint8Array.from([1, 2, 3]) };
    const extractor = (await import("node-unrar-js")).createExtractorFromData as unknown as () => Promise<RarExtractor>;
    const ex = await extractor();
    const limits = { maxEntries: 10, maxEntryBytes: 10, maxTotalBytes: 10 };
    const state = { total: 0 };
    expect(Array.from(extractRarEntry(ex, "a.txt", limits, state))).toEqual([1, 2, 3]);
    expect(state.total).toBe(3);

    rarState.extractThrow = "ERAR_BAD_PASSWORD";
    try {
      extractRarEntry(ex, "a.txt", limits, state);
      throw new Error("预期抛出错误");
    } catch (err) {
      expect(err).toBeInstanceOf(OpenLoomFileViewerError);
      expect((err as OpenLoomFileViewerError).code).toBe("ENCRYPTED");
    }
    rarState.extractThrow = "";
    try {
      extractRarEntry(ex, "missing.txt", limits, state);
      throw new Error("预期抛出错误");
    } catch (err) {
      expect(err).toBeInstanceOf(OpenLoomFileViewerError);
      expect((err as OpenLoomFileViewerError).code).toBe("CORRUPT");
    }
  });

  it("listRarEntries 条目数超限完整遍历后抛出，大小超限仍完整列出", () => {
    resetRarState();
    rarState.files = [
      { name: "a.txt", size: 10 },
      { name: "b.txt", size: 10 }
    ];
    const fake = {
      getFileList: () => {
        const headers = rarState.files.map(f => ({
          name: f.name,
          flags: { directory: false, encrypted: false },
          packSize: 0,
          unpSize: f.size ?? 0
        }));
        return { arcHeader: { flags: {} }, fileHeaders: headers.values() };
      }
    } as unknown as RarExtractor;
    try {
      listRarEntries(fake, { maxEntries: 1, maxEntryBytes: 100, maxTotalBytes: 15 });
      throw new Error("预期抛出错误");
    } catch (err) {
      expect(err).toBeInstanceOf(OpenLoomFileViewerError);
      expect((err as OpenLoomFileViewerError).code).toBe("LIMIT_EXCEEDED");
    }
    const entries = listRarEntries(fake, { maxEntries: 10, maxEntryBytes: 5, maxTotalBytes: 5 });
    expect(entries.map(e => e.size)).toEqual([10, 10]);
  });
});
