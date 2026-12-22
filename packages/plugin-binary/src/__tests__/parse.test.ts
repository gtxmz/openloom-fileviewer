import { describe, expect, it } from "vitest";
import { OpenLoomFileViewerError, resolveLimits, type ParseContext } from "@open-loom.com/fileviewer-core";
import type { BinaryDoc } from "../model";
import { PLUGIN_FORMATS, detectBinary, parseBinary } from "../parse";

function toBuf(u8: Uint8Array): ArrayBuffer {
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

function makeCtx(
  format?: string,
  warnings: string[] = [],
  name?: string,
  limits = resolveLimits()
): ParseContext {
  return {
    format,
    name,
    limits,
    warn: (code: string) => {
      warnings.push(code);
    },
    progress: () => {},
    isAborted: () => false,
    throwIfAborted: () => {}
  };
}

function expectCorrupt(fn: () => unknown): void {
  expect(fn).toThrow(OpenLoomFileViewerError);
  try {
    fn();
  } catch (err) {
    expect((err as OpenLoomFileViewerError).code).toBe("CORRUPT");
  }
}

function entryValue(doc: BinaryDoc, label: string): string | undefined {
  const hit = doc.entries.find(e => e.label === label);
  return hit ? hit.value : undefined;
}

function writeU16LE(buf: Uint8Array, o: number, v: number): void {
  buf[o] = v & 0xff;
  buf[o + 1] = (v >>> 8) & 0xff;
}

function writeU32LE(buf: Uint8Array, o: number, v: number): void {
  buf[o] = v & 0xff;
  buf[o + 1] = (v >>> 8) & 0xff;
  buf[o + 2] = (v >>> 16) & 0xff;
  buf[o + 3] = (v >>> 24) & 0xff;
}

function writeU64LE(buf: Uint8Array, o: number, v: number): void {
  const hi = Math.floor(v / 0x100000000);
  const lo = v - hi * 0x100000000;
  writeU32LE(buf, o, lo);
  writeU32LE(buf, o + 4, hi);
}

function writeU16BE(buf: Uint8Array, o: number, v: number): void {
  buf[o] = (v >>> 8) & 0xff;
  buf[o + 1] = v & 0xff;
}

function writeU32BE(buf: Uint8Array, o: number, v: number): void {
  buf[o] = (v >>> 24) & 0xff;
  buf[o + 1] = (v >>> 16) & 0xff;
  buf[o + 2] = (v >>> 8) & 0xff;
  buf[o + 3] = v & 0xff;
}

function writeAscii(buf: Uint8Array, o: number, s: string): void {
  for (let i = 0; i < s.length; i++) buf[o + i] = s.charCodeAt(i);
}

/** 最小 PE：MZ 头 + e_lfanew + "PE\0\0" + 20 字节 COFF 头（无 OptionalHeader） */
function buildMinimalPe(opts: { machine?: number; characteristics?: number; sections?: number; timestamp?: number } = {}): Uint8Array {
  const buf = new Uint8Array(0x40 + 4 + 20);
  buf[0] = 0x4d;
  buf[1] = 0x5a;
  writeU32LE(buf, 0x3c, 0x40);
  writeAscii(buf, 0x40, "PE");
  buf[0x42] = 0;
  buf[0x43] = 0;
  const coff = 0x44;
  writeU16LE(buf, coff, opts.machine ?? 0x8664);
  writeU16LE(buf, coff + 2, opts.sections ?? 0);
  writeU32LE(buf, coff + 4, opts.timestamp ?? 1700000000);
  writeU32LE(buf, coff + 8, 0);
  writeU32LE(buf, coff + 12, 0);
  writeU16LE(buf, coff + 16, 0); // SizeOfOptionalHeader
  writeU16LE(buf, coff + 18, opts.characteristics ?? 0x0022); // EXECUTABLE_IMAGE | LARGE_ADDRESS_AWARE
  return buf;
}

/** 完整 PE32+ DLL：可选头 + 1 个 .rdata 节 + 导入表（KERNEL32.dll） */
function buildFullPe(): Uint8Array {
  const peOff = 0x40;
  const optSize = 128; // PE32+ 基础 112 + 2 个数据目录 16
  const rawPtr = 0x400;
  const buf = new Uint8Array(rawPtr + 0x400);
  buf[0] = 0x4d;
  buf[1] = 0x5a;
  writeU32LE(buf, 0x3c, peOff);
  writeAscii(buf, peOff, "PE");
  buf[peOff + 2] = 0;
  buf[peOff + 3] = 0;
  const coff = peOff + 4;
  writeU16LE(buf, coff, 0x8664); // x64
  writeU16LE(buf, coff + 2, 1); // 1 个节
  writeU32LE(buf, coff + 4, 1700000000);
  writeU16LE(buf, coff + 16, optSize);
  writeU16LE(buf, coff + 18, 0x2022); // DLL + EXECUTABLE_IMAGE
  const opt = coff + 20;
  writeU16LE(buf, opt, 0x20b); // PE32+
  writeU32LE(buf, opt + 16, 0x1000); // AddressOfEntryPoint
  writeU64LE(buf, opt + 24, 0x140000000); // ImageBase
  writeU16LE(buf, opt + 68, 3); // Subsystem = Windows CUI
  writeU32LE(buf, opt + 108, 2); // NumberOfRvaAndSizes
  // DataDirectory[1] = Import 表
  writeU32LE(buf, opt + 120, 0x2000); // RVA
  writeU32LE(buf, opt + 124, 40); // Size = 2 个描述符
  // 节表
  const sec = opt + optSize;
  writeAscii(buf, sec, ".rdata");
  writeU32LE(buf, sec + 8, 0x400); // VirtualSize
  writeU32LE(buf, sec + 12, 0x2000); // VirtualAddress
  writeU32LE(buf, sec + 16, 0x400); // SizeOfRawData
  writeU32LE(buf, sec + 20, rawPtr); // PointerToRawData
  // 导入描述符（RVA 0x2000 → 文件偏移 0x400）
  writeU32LE(buf, rawPtr, 0);
  writeU32LE(buf, rawPtr + 4, 0);
  writeU32LE(buf, rawPtr + 8, 0);
  writeU32LE(buf, rawPtr + 12, 0x2040); // Name RVA → 文件偏移 0x440
  writeU32LE(buf, rawPtr + 16, 0);
  // 终止描述符保持全 0
  writeAscii(buf, 0x440, "KERNEL32.dll");
  buf[0x440 + "KERNEL32.dll".length] = 0;
  return buf;
}

function buildElf64(): Uint8Array {
  const buf = new Uint8Array(64);
  buf[0] = 0x7f;
  buf[1] = 0x45;
  buf[2] = 0x4c;
  buf[3] = 0x46;
  buf[4] = 2; // 64 位
  buf[5] = 1; // 小端
  buf[6] = 1;
  writeU16LE(buf, 16, 2); // ET_EXEC
  writeU16LE(buf, 18, 62); // x86-64
  writeU32LE(buf, 20, 1);
  writeU64LE(buf, 24, 0x401000); // e_entry
  writeU64LE(buf, 32, 0x40); // e_phoff
  writeU64LE(buf, 40, 0); // e_shoff
  writeU32LE(buf, 48, 0); // e_flags
  writeU16LE(buf, 52, 64); // e_ehsize
  writeU16LE(buf, 54, 56); // e_phentsize
  writeU16LE(buf, 56, 1); // e_phnum
  writeU16LE(buf, 58, 64); // e_shentsize
  writeU16LE(buf, 60, 3); // e_shnum
  writeU16LE(buf, 62, 0); // e_shstrndx
  return buf;
}

function buildElf32(): Uint8Array {
  const buf = new Uint8Array(52);
  buf[0] = 0x7f;
  buf[1] = 0x45;
  buf[2] = 0x4c;
  buf[3] = 0x46;
  buf[4] = 1; // 32 位
  buf[5] = 1; // 小端
  buf[6] = 1;
  writeU16LE(buf, 16, 3); // ET_DYN
  writeU16LE(buf, 18, 3); // x86
  writeU32LE(buf, 20, 1);
  writeU32LE(buf, 24, 0x8048000); // e_entry
  writeU32LE(buf, 28, 52); // e_phoff
  writeU32LE(buf, 32, 0);
  writeU32LE(buf, 36, 0);
  writeU16LE(buf, 40, 52);
  writeU16LE(buf, 42, 32);
  writeU16LE(buf, 44, 2); // e_phnum
  writeU16LE(buf, 46, 40);
  writeU16LE(buf, 48, 5); // e_shnum
  writeU16LE(buf, 50, 4);
  return buf;
}

function buildElf32Be(): Uint8Array {
  const buf = new Uint8Array(52);
  buf[0] = 0x7f;
  buf[1] = 0x45;
  buf[2] = 0x4c;
  buf[3] = 0x46;
  buf[4] = 1;
  buf[5] = 2; // 大端
  buf[6] = 1;
  writeU16BE(buf, 16, 1); // ET_REL
  writeU16BE(buf, 18, 20); // PowerPC
  writeU32BE(buf, 20, 1);
  writeU32BE(buf, 24, 0x10000000);
  writeU32BE(buf, 28, 52);
  writeU32BE(buf, 32, 0);
  writeU32BE(buf, 36, 0);
  writeU16BE(buf, 40, 52);
  writeU16BE(buf, 42, 32);
  writeU16BE(buf, 44, 0);
  writeU16BE(buf, 46, 40);
  writeU16BE(buf, 48, 0);
  writeU16BE(buf, 50, 0);
  return buf;
}

function buildMacho64Le(): Uint8Array {
  const buf = new Uint8Array(32);
  buf[0] = 0xcf;
  buf[1] = 0xfa;
  buf[2] = 0xed;
  buf[3] = 0xfe;
  writeU32LE(buf, 4, 0x0100000c); // ARM64
  writeU32LE(buf, 8, 0);
  writeU32LE(buf, 12, 2); // MH_EXECUTE
  writeU32LE(buf, 16, 4); // ncmds
  writeU32LE(buf, 20, 0);
  writeU32LE(buf, 24, 0);
  writeU32LE(buf, 28, 0);
  return buf;
}

function buildMacho32Be(): Uint8Array {
  const buf = new Uint8Array(28);
  buf[0] = 0xfe;
  buf[1] = 0xed;
  buf[2] = 0xfa;
  buf[3] = 0xce;
  writeU32BE(buf, 4, 7); // x86
  writeU32BE(buf, 8, 3);
  writeU32BE(buf, 12, 6); // MH_DYLIB
  writeU32BE(buf, 16, 2); // ncmds
  writeU32BE(buf, 20, 0);
  writeU32BE(buf, 24, 0);
  return buf;
}

function wasmBytes(version: number, ...sections: number[][]): Uint8Array {
  const all: number[] = [0x00, 0x61, 0x73, 0x6d, version & 0xff, (version >>> 8) & 0xff, 0, 0];
  for (const sec of sections) for (const b of sec) all.push(b);
  return new Uint8Array(all);
}

function buildClass(major: number, minor = 0, className?: string): Uint8Array {
  const nameBytes: number[] = [];
  if (className) for (let i = 0; i < className.length; i++) nameBytes.push(className.charCodeAt(i));
  const body: number[] = [];
  if (className) {
    body.push(1); // CONSTANT_Utf8
    body.push((nameBytes.length >>> 8) & 0xff, nameBytes.length & 0xff);
    for (const b of nameBytes) body.push(b);
    body.push(7, 0, 1); // CONSTANT_Class → Utf8 #1
    body.push(0, 0x21, 0, 2, 0, 0); // access_flags, this_class=2, super_class=0
  }
  const buf = new Uint8Array(10 + body.length);
  buf[0] = 0xca;
  buf[1] = 0xfe;
  buf[2] = 0xba;
  buf[3] = 0xbe;
  writeU16BE(buf, 4, minor);
  writeU16BE(buf, 6, major);
  writeU16BE(buf, 8, className ? 3 : 1);
  for (let i = 0; i < body.length; i++) buf[10 + i] = body[i];
  return buf;
}

const JUNK = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);

describe("binary 插件解析", () => {
  it("PLUGIN_FORMATS 覆盖全部可执行/字节码扩展名", () => {
    expect(PLUGIN_FORMATS).toEqual(["exe", "dll", "so", "dylib", "wasm", "class", "sys", "ocx", "node"]);
  });

  it("detect：PE 魔数命中返回 100，仅 MZ 头不足以判定", () => {
    expect(detectBinary(toBuf(buildMinimalPe()))).toBe(100);
    expect(detectBinary(toBuf(buildFullPe()))).toBe(100);
    // 仅 MZ + e_lfanew=0（无 PE 签名）：不是 PE
    const mzOnly = new Uint8Array(0x40);
    mzOnly[0] = 0x4d;
    mzOnly[1] = 0x5a;
    expect(detectBinary(toBuf(mzOnly))).toBe(0);
    expect(detectBinary(toBuf(mzOnly), { ext: "exe" })).toBe(1);
    // e_lfanew 指向越界
    const badOff = new Uint8Array(0x40);
    badOff[0] = 0x4d;
    badOff[1] = 0x5a;
    writeU32LE(badOff, 0x3c, 0x1000);
    expect(detectBinary(toBuf(badOff))).toBe(0);
    // 偏移合理但签名不是 PE\0\0
    const badSig = new Uint8Array(0x48);
    badSig[0] = 0x4d;
    badSig[1] = 0x5a;
    writeU32LE(badSig, 0x3c, 0x40);
    writeAscii(badSig, 0x40, "PX");
    expect(detectBinary(toBuf(badSig))).toBe(0);
  });

  it("detect：ELF / Mach-O 四种魔数 / WebAssembly / Java Class 命中返回 100", () => {
    expect(detectBinary(toBuf(buildElf64()))).toBe(100);
    expect(detectBinary(toBuf(buildElf32()))).toBe(100);
    expect(detectBinary(toBuf(buildMacho64Le()))).toBe(100);
    expect(detectBinary(toBuf(buildMacho32Be()))).toBe(100);
    // 另外两种 Mach-O 魔数：大端 64 位与小端 32 位
    expect(detectBinary(toBuf(new Uint8Array([0xfe, 0xed, 0xfa, 0xcf])))).toBe(100);
    expect(detectBinary(toBuf(new Uint8Array([0xce, 0xfa, 0xed, 0xfe])))).toBe(100);
    expect(detectBinary(toBuf(wasmBytes(1)))).toBe(100);
    expect(detectBinary(toBuf(buildClass(52)))).toBe(100);
  });

  it("detect：扩展名兜底返回 1，未知与异常输入返回 0 且不抛错", () => {
    expect(detectBinary(toBuf(JUNK), { ext: "dll" })).toBe(1);
    expect(detectBinary(toBuf(JUNK), { ext: "EXE" })).toBe(1);
    expect(detectBinary(toBuf(JUNK), { ext: "node" })).toBe(1);
    expect(detectBinary(toBuf(JUNK), { ext: "txt" })).toBe(0);
    expect(detectBinary(toBuf(JUNK))).toBe(0);
    expect(detectBinary(toBuf(new Uint8Array(0)))).toBe(0);
    expect(detectBinary(toBuf(new Uint8Array([0x4d, 0x5a])))).toBe(0);
    // wasm 版本非 1：魔数不确认，仅扩展名兜底
    expect(detectBinary(toBuf(wasmBytes(2)))).toBe(0);
    expect(detectBinary(toBuf(wasmBytes(2)), { ext: "wasm" })).toBe(1);
  });

  it("parse：最小 PE（MZ + PE 签名 + COFF 头）", () => {
    const warnings: string[] = [];
    const doc = parseBinary(toBuf(buildMinimalPe()), makeCtx("exe", warnings, "tool.exe"));
    expect(doc.kind).toBe("pe");
    expect(doc.format).toBe("exe");
    expect(doc.title).toBe("tool.exe");
    expect(entryValue(doc, "类型")).toBe("EXE（可执行文件）");
    expect(entryValue(doc, "架构")).toBe("x64（AMD64）");
    expect(entryValue(doc, "位数")).toBe("64 位");
    expect(entryValue(doc, "节数")).toBe("0");
    expect(entryValue(doc, "时间戳")).toBe("2023-11-14 22:13:20");
    expect(entryValue(doc, "PE 格式")).toBeUndefined();
    expect(warnings).toEqual([]);
  });

  it("parse：PE 无扩展名提示时回退默认 format 与标题；DLL 标记与 x86 32 位", () => {
    const noExt = parseBinary(toBuf(buildMinimalPe()), makeCtx());
    expect(noExt.format).toBe("exe");
    expect(noExt.title).toBe("PE 可执行文件");

    const dll = parseBinary(
      toBuf(buildMinimalPe({ machine: 0x14c, characteristics: 0x2102 })),
      makeCtx("dll")
    );
    expect(dll.format).toBe("dll");
    expect(entryValue(dll, "类型")).toBe("DLL（动态链接库）");
    expect(entryValue(dll, "架构")).toBe("x86（i386）");
    expect(entryValue(dll, "位数")).toBe("32 位");
  });

  it("parse：完整 PE（PE32+、可选头、节表、导入表）", () => {
    const warnings: string[] = [];
    const doc = parseBinary(toBuf(buildFullPe()), makeCtx("dll", warnings, "demo.dll"));
    expect(doc.kind).toBe("pe");
    expect(doc.format).toBe("dll");
    expect(doc.title).toBe("demo.dll");
    expect(entryValue(doc, "类型")).toBe("DLL（动态链接库）");
    expect(entryValue(doc, "PE 格式")).toBe("PE32+");
    expect(entryValue(doc, "架构")).toBe("x64（AMD64）");
    expect(entryValue(doc, "位数")).toBe("64 位");
    expect(entryValue(doc, "节数")).toBe("1");
    expect(entryValue(doc, "子系统")).toContain("CUI");
    expect(entryValue(doc, "入口点")).toBe("0x1000");
    expect(entryValue(doc, "ImageBase")).toBe("0x140000000");
    expect(entryValue(doc, "节 .rdata")).toContain("1024");
    expect(doc.entries.some(e => e.label === "导入 DLL" && e.value === "KERNEL32.dll")).toBe(true);
    expect(warnings).toEqual([]);
  });

  it("parse：PE 截断的 COFF 头抛 CORRUPT", () => {
    const full = buildFullPe();
    // 保留 PE 签名但截断 COFF 头
    const truncated = full.slice(0, 0x44 + 10);
    expect(detectBinary(toBuf(truncated))).toBe(100);
    expectCorrupt(() => parseBinary(toBuf(truncated), makeCtx("exe")));
    expectCorrupt(() => parseBinary(toBuf(buildMinimalPe().slice(0, 0x44 + 19)), makeCtx("exe")));
  });

  it("parse：ELF64 小端可执行文件", () => {
    const warnings: string[] = [];
    const doc = parseBinary(toBuf(buildElf64()), makeCtx("so", warnings));
    expect(doc.kind).toBe("elf");
    expect(doc.format).toBe("so");
    expect(doc.title).toBe("ELF 文件");
    expect(entryValue(doc, "类别")).toBe("ELF64（64 位）");
    expect(entryValue(doc, "字节序")).toBe("小端（LE）");
    expect(entryValue(doc, "类型")).toBe("EXEC（可执行文件）");
    expect(entryValue(doc, "架构")).toBe("x86-64（AMD64）");
    expect(entryValue(doc, "入口点")).toBe("0x401000");
    expect(entryValue(doc, "程序头数")).toBe("1");
    expect(entryValue(doc, "节头数")).toBe("3");
    expect(warnings).toEqual([]);

    const noExt = parseBinary(toBuf(buildElf64()), makeCtx());
    expect(noExt.format).toBe("elf");
  });

  it("parse：ELF32 小端 DYN 与大端 REL", () => {
    const dyn = parseBinary(toBuf(buildElf32()), makeCtx("so"));
    expect(dyn.kind).toBe("elf");
    expect(entryValue(dyn, "类别")).toBe("ELF32（32 位）");
    expect(entryValue(dyn, "字节序")).toBe("小端（LE）");
    expect(entryValue(dyn, "类型")).toContain("DYN");
    expect(entryValue(dyn, "架构")).toContain("x86");
    expect(entryValue(dyn, "入口点")).toBe("0x8048000");
    expect(entryValue(dyn, "程序头数")).toBe("2");
    expect(entryValue(dyn, "节头数")).toBe("5");

    const be = parseBinary(toBuf(buildElf32Be()), makeCtx());
    expect(entryValue(be, "字节序")).toBe("大端（BE）");
    expect(entryValue(be, "类型")).toContain("REL");
    expect(entryValue(be, "架构")).toBe("PowerPC");
    expect(entryValue(be, "入口点")).toBe("0x10000000");
  });

  it("parse：ELF 截断或非法类别抛 CORRUPT", () => {
    expectCorrupt(() => parseBinary(toBuf(buildElf64().slice(0, 30)), makeCtx("so")));
    const badClass = buildElf64();
    badClass[4] = 9;
    expectCorrupt(() => parseBinary(toBuf(badClass), makeCtx("so")));
    const badEncoding = buildElf64();
    badEncoding[5] = 7;
    expectCorrupt(() => parseBinary(toBuf(badEncoding), makeCtx("so")));
  });

  it("parse：Mach-O 64 位小端 ARM64 与 32 位大端 x86", () => {
    const le = parseBinary(toBuf(buildMacho64Le()), makeCtx("dylib"));
    expect(le.kind).toBe("macho");
    expect(le.format).toBe("dylib");
    expect(le.title).toBe("Mach-O 文件");
    expect(entryValue(le, "架构")).toBe("ARM64");
    expect(entryValue(le, "类型")).toContain("MH_EXECUTE");
    expect(entryValue(le, "位数")).toBe("64 位");
    expect(entryValue(le, "字节序")).toBe("小端（LE）");
    expect(entryValue(le, "加载命令数")).toBe("4");

    const be = parseBinary(toBuf(buildMacho32Be()), makeCtx());
    expect(be.format).toBe("macho");
    expect(entryValue(be, "架构")).toContain("x86");
    expect(entryValue(be, "类型")).toContain("MH_DYLIB");
    expect(entryValue(be, "位数")).toBe("32 位");
    expect(entryValue(be, "字节序")).toBe("大端（BE）");
    expect(entryValue(be, "加载命令数")).toBe("2");
  });

  it("parse：Mach-O 头截断抛 CORRUPT", () => {
    expectCorrupt(() => parseBinary(toBuf(buildMacho64Le().slice(0, 20)), makeCtx("dylib")));
    expectCorrupt(() => parseBinary(toBuf(buildMacho32Be().slice(0, 12)), makeCtx("dylib")));
  });

  it("parse：WebAssembly 最小模块与段列表", () => {
    const warnings: string[] = [];
    const minimal = parseBinary(toBuf(wasmBytes(1)), makeCtx(undefined, warnings));
    expect(minimal.kind).toBe("wasm");
    expect(minimal.format).toBe("wasm");
    expect(minimal.title).toBe("WebAssembly 模块");
    expect(entryValue(minimal, "版本")).toBe("1");
    expect(entryValue(minimal, "段数量")).toBe("0");
    expect(warnings).toEqual([]);

    // Type 段（5 字节）+ Export 段（3 字节）+ Custom 段（2 字节）
    const withSections = parseBinary(
      toBuf(
        wasmBytes(
          1,
          [1, 5, 1, 2, 3, 4, 5],
          [7, 3, 0, 0, 0],
          [0, 2, 0xaa, 0xbb]
        )
      ),
      makeCtx("wasm", warnings)
    );
    expect(withSections.format).toBe("wasm");
    expect(entryValue(withSections, "段数量")).toBe("3");
    expect(entryValue(withSections, "段 Type")).toBe("5 字节");
    expect(entryValue(withSections, "段 Export")).toBe("3 字节");
    expect(entryValue(withSections, "段 Custom")).toBe("2 字节");
    expect(warnings).toEqual([]);
  });

  it("parse：WebAssembly 段截断或未知段 ID 时停止并 warn binary.wasm", () => {
    const warnings: string[] = [];
    // 段声明 16 字节但只有 2 字节
    const truncated = parseBinary(toBuf(wasmBytes(1, [1, 0x10, 1, 2])), makeCtx(undefined, warnings));
    expect(truncated.kind).toBe("wasm");
    expect(entryValue(truncated, "段数量")).toBe("0");
    expect(warnings).toEqual(["binary.wasm"]);

    const warnings2: string[] = [];
    // 未知段 ID 20
    const unknownId = parseBinary(toBuf(wasmBytes(1, [20, 1, 0])), makeCtx(undefined, warnings2));
    expect(entryValue(unknownId, "段数量")).toBe("0");
    expect(warnings2).toEqual(["binary.wasm"]);
  });

  it("parse：WebAssembly 版本非 1 抛 CORRUPT", () => {
    expectCorrupt(() => parseBinary(toBuf(wasmBytes(2)), makeCtx("wasm")));
    expectCorrupt(() => parseBinary(toBuf(wasmBytes(1).slice(0, 6)), makeCtx("wasm")));
  });

  it("parse：Java Class 版本映射与常量池计数", () => {
    const java8 = parseBinary(toBuf(buildClass(52)), makeCtx("class"));
    expect(java8.kind).toBe("class");
    expect(java8.format).toBe("class");
    expect(java8.title).toBe("Java Class 文件");
    expect(entryValue(java8, "版本")).toBe("Java 8（major 52，minor 0）");
    expect(entryValue(java8, "常量池计数")).toBe("1");
    expect(entryValue(java8, "类名")).toBeUndefined();

    const java17 = parseBinary(toBuf(buildClass(61, 0)), makeCtx());
    expect(entryValue(java17, "版本")).toBe("Java 17（major 61，minor 0）");

    const java11 = parseBinary(toBuf(buildClass(45, 3)), makeCtx());
    expect(entryValue(java11, "版本")).toBe("Java 1.1（major 45，minor 3）");
  });

  it("parse：Java Class 解析 this_class 类名", () => {
    const doc = parseBinary(toBuf(buildClass(52, 0, "com/example/App")), makeCtx("class"));
    expect(entryValue(doc, "常量池计数")).toBe("3");
    expect(entryValue(doc, "类名")).toBe("com.example.App");

    // 常量池被截断时忽略类名，不抛错
    const broken = buildClass(52, 0, "Hello").slice(0, 16);
    const brokenDoc = parseBinary(toBuf(broken), makeCtx("class"));
    expect(brokenDoc.kind).toBe("class");
    expect(entryValue(brokenDoc, "类名")).toBeUndefined();
  });

  it("parse：Java Class 截断抛 CORRUPT", () => {
    expectCorrupt(() => parseBinary(toBuf(new Uint8Array([0xca, 0xfe, 0xba, 0xbe, 0, 0])), makeCtx("class")));
  });

  it("parse：未知魔数按扩展名兜底为 unknown 文档，不抛错", () => {
    const warnings: string[] = [];
    const doc = parseBinary(toBuf(JUNK), makeCtx("exe", warnings));
    expect(doc.kind).toBe("unknown");
    expect(doc.format).toBe("exe");
    expect(doc.title).toBe("EXE 文件（未识别文件头）");
    expect(entryValue(doc, "类型")).toContain("未知二进制格式");
    expect(entryValue(doc, "扩展名")).toBe("EXE");
    expect(entryValue(doc, "文件大小")).toBe("8 字节");
    expect(entryValue(doc, "文件头")).toBe("01 02 03 04 05 06 07 08");
    expect(warnings).toEqual([]);

    // 仅 MZ 头（无 PE 签名）按扩展名兜底为 unknown
    const mzOnly = new Uint8Array(0x40);
    mzOnly[0] = 0x4d;
    mzOnly[1] = 0x5a;
    const mzDoc = parseBinary(toBuf(mzOnly), makeCtx("exe"));
    expect(mzDoc.kind).toBe("unknown");
    expect(mzDoc.format).toBe("exe");
  });

  it("parse：文件头无法识别且扩展名缺失或不在支持范围时抛 CORRUPT", () => {
    expectCorrupt(() => parseBinary(toBuf(JUNK), makeCtx()));
    expectCorrupt(() => parseBinary(toBuf(JUNK), makeCtx("txt")));
    expectCorrupt(() => parseBinary(toBuf(JUNK), makeCtx("bin")));
  });

  it("parse：模型可结构化克隆", () => {
    const doc = parseBinary(toBuf(buildFullPe()), makeCtx("dll"));
    const cloned = structuredClone(doc);
    expect(cloned.kind).toBe("pe");
    expect(cloned.entries.length).toBe(doc.entries.length);
    expect(cloned.entries[0].label).toBe(doc.entries[0].label);
  });

  it("parse：超过 input 上限抛 LIMIT_EXCEEDED", () => {
    const limits = { ...resolveLimits(), maxInputBytes: 2 };
    const ctx = makeCtx("exe", [], undefined, limits);
    expect(() => parseBinary(toBuf(JUNK), ctx)).toThrow(OpenLoomFileViewerError);
    try {
      parseBinary(toBuf(JUNK), ctx);
    } catch (err) {
      expect((err as OpenLoomFileViewerError).code).toBe("LIMIT_EXCEEDED");
    }
  });
});
