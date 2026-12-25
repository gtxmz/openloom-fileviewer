import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { OpenLoomFileViewerError, resolveLimits, type Limits } from "@open-loom.com/fileviewer-core";
import { SevenZipArchive, is7zMagic, parseSevenZip } from "../sevenzip";

const te = new TextEncoder();

function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/7z/${name}`, import.meta.url))));
}

function limits(overrides: Partial<Limits> = {}): Limits {
  return resolveLimits(overrides);
}

function open(name: string, overrides: Partial<Limits> = {}): Promise<SevenZipArchive> {
  return SevenZipArchive.parse(fixture(name), limits(overrides));
}

function expectBytes(actual: Uint8Array, expected: Uint8Array): void {
  expect(actual.byteLength).toBe(expected.byteLength);
  expect(Buffer.from(actual).equals(Buffer.from(expected))).toBe(true);
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function expectError(fn: () => unknown, code: string, pattern?: RegExp): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(OpenLoomFileViewerError);
  const error = caught as OpenLoomFileViewerError;
  expect(error.code).toBe(code);
  if (pattern) expect(error.message).toMatch(pattern);
}

async function expectAsyncError(promise: Promise<unknown>, code: string, pattern?: RegExp): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(OpenLoomFileViewerError);
  const error = caught as OpenLoomFileViewerError;
  expect(error.code).toBe(code);
  if (pattern) expect(error.message).toMatch(pattern);
}

describe("is7zMagic", () => {
  it("识别 7z 魔数并拒绝其他数据", () => {
    expect(is7zMagic(Uint8Array.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]))).toBe(true);
    expect(is7zMagic(fixture("basic-lzma2.7z"))).toBe(true);
    expect(is7zMagic(Uint8Array.from([0x37, 0x7a, 0xbc, 0xaf, 0x27]))).toBe(false);
    expect(is7zMagic(te.encode("PK\u0003\u0004not 7z"))).toBe(false);
  });
});

describe("SevenZipArchive - 解析与目录", () => {
  it("解析 LZMA2 压缩头归档：中文名、隐式目录、空文件与目录条目", async () => {
    const arch = await open("basic-lzma2.7z");
    const entries = arch.entries();
    expect(entries.map(e => e.name)).toEqual([
      "basic",
      "basic/sub",
      "basic/empty.txt",
      "basic/data.bin",
      "basic/readme.txt",
      "basic/sub/笔记.txt"
    ]);
    expect(entries.find(e => e.name === "basic")?.isDir).toBe(true);
    expect(entries.find(e => e.name === "basic/sub")?.isDir).toBe(true);
    expect(entries.find(e => e.name === "basic/empty.txt")).toMatchObject({ isDir: false, size: 0 });
    expect(entries.find(e => e.name === "basic/data.bin")).toMatchObject({ isDir: false, size: 1024 });
    expect(entries.find(e => e.name === "basic/readme.txt")).toMatchObject({ isDir: false, size: 43 });
    expect(entries.find(e => e.name === "basic/sub/笔记.txt")).toMatchObject({ isDir: false, size: 28 });
  });

  it("抽取 LZMA2 归档条目：中文文本、二进制与空文件", async () => {
    const arch = await open("basic-lzma2.7z");
    expectBytes(arch.extract("basic/readme.txt"), te.encode("7z 基础样例：中文文件名与内容\n"));
    expectBytes(arch.extract("basic/sub/笔记.txt"), te.encode("子目录里的中文文本\n"));
    expect(arch.extract("basic/empty.txt").byteLength).toBe(0);
    const bin = arch.extract("basic/data.bin");
    expect(bin.byteLength).toBe(1024);
    for (let i = 0; i < bin.byteLength; i++) {
      if (bin[i] !== i % 256) throw new Error(`data.bin 第 ${i} 字节不符`);
    }
  });

  it("空归档与空文件/目录条目边界", async () => {
    const empty = await open("empty-archive.7z");
    expect(empty.entries()).toEqual([]);

    const items = await open("empty-items.7z");
    expect(items.entries().map(e => [e.name, e.isDir, e.size])).toEqual([
      ["empty.txt", false, 0],
      ["dir/nested.txt", false, 3]
    ]);
    expect(items.extract("empty.txt").byteLength).toBe(0);
    expectBytes(items.extract("dir/nested.txt"), te.encode("abc"));

    const basic = await open("basic-lzma2.7z");
    expectError(() => basic.extract("basic"), "CORRUPT", /目录/);
    expectError(() => basic.extract("basic/missing.txt"), "CORRUPT", /缺少条目/);
  });
});

describe("SevenZipArchive - 编码器与固实切片", () => {
  it("固实归档抽取中间/末尾条目并复用 folder 缓存", async () => {
    const arch = await open("solid-lzma2.7z");
    expect(arch.entries().map(e => e.name)).toEqual([
      "solid",
      "solid/alpha.txt",
      "solid/beta.txt",
      "solid/gamma.txt"
    ]);
    const alpha = te.encode("第一段内容 alpha-0123456789\n".repeat(40));
    const beta = te.encode("第二段内容 beta-0123456789\n".repeat(40));
    const gamma = te.encode("第三段内容 gamma-0123456789\n".repeat(40));

    // 非固实顺序抽取：触发固实前缀解码
    expectBytes(arch.extract("solid/beta.txt"), beta);
    expectBytes(arch.extract("solid/gamma.txt"), gamma);
    // 尾部解码结果已缓存，回抽首条目直接切片
    expectBytes(arch.extract("solid/alpha.txt"), alpha);
    // 重复抽取结果稳定
    expectBytes(arch.extract("solid/beta.txt"), beta);
  });

  it("非固实归档多 folder 逐条抽取与累计限额", async () => {
    const arch = await open("non-solid.7z");
    expect(arch.entries().filter(e => !e.isDir).map(e => e.name)).toEqual([
      "nonsolid/one.txt",
      "nonsolid/three.txt",
      "nonsolid/two.txt"
    ]);
    expectBytes(arch.extract("nonsolid/one.txt"), te.encode("non-solid one\n".repeat(50)));
    expectBytes(arch.extract("nonsolid/three.txt"), te.encode("non-solid three\n".repeat(50)));
    expectBytes(arch.extract("nonsolid/two.txt"), te.encode("non-solid two\n".repeat(50)));

    const limited = await open("non-solid.7z", { maxZipTotalBytes: 1500 });
    expectBytes(limited.extract("nonsolid/one.txt"), te.encode("non-solid one\n".repeat(50)));
    expectBytes(limited.extract("nonsolid/two.txt"), te.encode("non-solid two\n".repeat(50)));
    expectError(() => limited.extract("nonsolid/three.txt"), "LIMIT_EXCEEDED", /累计/);
  });

  it("固实累计限额在成功后累计，超过上限时不占用额度", async () => {
    const arch = await open("solid-lzma2.7z", { maxZipTotalBytes: 3960 });
    const alpha = arch.extract("solid/alpha.txt");
    const gamma = arch.extract("solid/gamma.txt");
    expect(alpha.byteLength).toBe(1320);
    expect(gamma.byteLength).toBe(1320);
    expect(arch.extract("solid/alpha.txt").byteLength).toBe(1320);
    expectError(() => arch.extract("solid/beta.txt"), "LIMIT_EXCEEDED", /累计/);
  });

  it("LZMA1 归档抽取", async () => {
    const arch = await open("lzma.7z");
    expectBytes(arch.extract("lzma/note.txt"), te.encode("LZMA1 编码测试：单文件固实压缩\n".repeat(30)));
  });

  it("PPMd 归档抽取", async () => {
    const arch = await open("ppmd.7z");
    expect(arch.entries().map(e => [e.name, e.size])).toEqual([["ppmd/note.txt", 744]]);
    expectBytes(
      arch.extract("ppmd/note.txt"),
      te.encode("PPMd 模型压缩测试 abcdefghijklmnopqrstuvwxyz 0123456789\n".repeat(12))
    );
  });

  it("BCJ2 / BCJ 过滤器归档还原原始字节", async () => {
    const code = fixture("code.bin");
    const bcj2 = await open("filters-bcj2.7z");
    expectBytes(bcj2.extract("code.bin"), code);

    const bcj = await open("filters-bcj.7z");
    expectBytes(bcj.extract("src2/code.bin"), code);
  });

  it("Delta 过滤器归档还原原始内容", async () => {
    const arch = await open("filters-delta.7z");
    const out = arch.extract("src2/rep.txt");
    expect(out.byteLength).toBe(64080);
    expect(sha256(out)).toBe("0a0a2d8f69a04d851f4c0197b11c43161b72ce7f36c3c7e72e6ff00cfb251d40");
  });

  it("Deflate 归档（fflate 路径）还原原始内容", async () => {
    const arch = await open("deflate.7z");
    const out = arch.extract("def/data.txt");
    expect(out.byteLength).toBe(7924);
    expect(sha256(out)).toBe("80650075fd7ba464f7f88a368fae2a9d0ab4234a9bc16821bcaf3d12c996ca3e");
  });

  it("Copy 归档直接切片", async () => {
    const arch = await open("copy.7z");
    const expected = Uint8Array.from({ length: 1024 }, (_, i) => (i * 73 + 41) % 256);
    expectBytes(arch.extract("copy/data.bin"), expected);
  });

  it("包内嵌套 7z 作为普通条目返回原始字节", async () => {
    const arch = await open("nested.7z");
    const inner = arch.extract("nested/inner.7z");
    expectBytes(inner, fixture("lzma.7z"));
    expect(is7zMagic(inner)).toBe(true);
  });
});

describe("SevenZipArchive - 加密、未知编码器与异常", () => {
  it("头加密抛 ENCRYPTED", async () => {
    await expectAsyncError(parseSevenZip(fixture("encrypted-header.7z"), limits()), "ENCRYPTED", /文件头已加密/);
  });

  it("内容加密条目标记 encrypted 且拒绝抽取", async () => {
    const arch = await open("encrypted-entries.7z");
    const entry = arch.entries().find(e => e.name === "src2/一.txt");
    expect(entry).toMatchObject({ isDir: false, size: 23, encrypted: true });
    expectError(() => arch.extract("src2/一.txt"), "ENCRYPTED", /该文件已加密/);
  });

  it("不支持编码器（BZip2）标记 unsupportedCoder 且给出降级提示", async () => {
    const arch = await open("unsupported-bzip2.7z");
    const entry = arch.entries().find(e => e.name === "bz.txt");
    expect(entry?.isDir).toBe(false);
    expect(entry?.unsupportedCoder).toBe("BZip2");
    expectError(() => arch.extract("bz.txt"), "UNSUPPORTED_FORMAT", /BZip2/);
  });

  it("签名头 CRC 损坏、截断与分卷分别给出明确错误", async () => {
    await expectAsyncError(parseSevenZip(fixture("corrupt-crc.7z"), limits()), "CORRUPT", /文件头校验失败/);
    await expectAsyncError(parseSevenZip(fixture("truncated.7z"), limits()), "CORRUPT", /不完整或已损坏/);
    await expectAsyncError(
      parseSevenZip(fixture("truncated.7z"), limits(), { name: "archive.7z.001" }),
      "UNSUPPORTED_FORMAT",
      /分卷/
    );
    await expectAsyncError(parseSevenZip(te.encode("not a 7z archive"), limits()), "CORRUPT");
  });
});

describe("SevenZipArchive - 限额与中止", () => {
  it("条目数超限在解析阶段抛 LIMIT_EXCEEDED", async () => {
    await expectAsyncError(SevenZipArchive.parse(fixture("basic-lzma2.7z"), limits({ maxZipEntries: 3 })), "LIMIT_EXCEEDED");
  });

  it("单条目大小超限不阻断解析，但拒绝抽取", async () => {
    const arch = await open("solid-lzma2.7z", { maxZipEntryBytes: 100 });
    expect(arch.entries().filter(e => !e.isDir).length).toBe(3);
    expectError(() => arch.extract("solid/alpha.txt"), "LIMIT_EXCEEDED", /大小超过上限/);
  });

  it("压缩炸弹在高压缩比或解压上限约束下拒绝抽取", async () => {
    const ratioLimited = await open("ratio-bomb.7z", { maxZipRatio: 10 });
    expectError(() => ratioLimited.extract("gen/big.txt"), "LIMIT_EXCEEDED", /压缩比异常/);

    const sizeLimited = await open("ratio-bomb.7z", { maxZipTotalBytes: 1024 * 1024 });
    expectError(() => sizeLimited.extract("gen/big.txt"), "LIMIT_EXCEEDED", /超过上限/);

    const generous = await open("ratio-bomb.7z", { maxZipRatio: 10000 });
    const out = generous.extract("gen/big.txt");
    expect(out.byteLength).toBe(2 * 1024 * 1024);
    expect(out[0]).toBe(0x61);
    expect(out[out.byteLength - 1]).toBe(0x61);
  });

  it("固实块按实际解码前缀而非整块大小校验解压上限", async () => {
    const arch = await open("solid-lzma2.7z", { maxZipTotalBytes: 1500 });
    expect(arch.extract("solid/alpha.txt").byteLength).toBe(1320);
    const arch2 = await open("solid-lzma2.7z", { maxZipTotalBytes: 1500 });
    expectError(() => arch2.extract("solid/gamma.txt"), "LIMIT_EXCEEDED", /需解码至/);
  });

  it("解析中止信号抛 ABORTED", async () => {
    await expectAsyncError(
      parseSevenZip(fixture("basic-lzma2.7z"), limits(), {
        ctx: {
          progress: () => {},
          throwIfAborted: () => {
            throw new OpenLoomFileViewerError("ABORTED", "已取消");
          }
        }
      }),
      "ABORTED"
    );
  });
});
