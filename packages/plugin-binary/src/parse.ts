import {
  OpenLoomFileViewerError,
  type DetectHint,
  type ParseContext
} from "@open-loom.com/fileviewer-core";
import type { BinaryDoc, BinaryEntry, BinaryKind } from "./model";

/** 插件的 formats 来源：与扩展名兜底表保持一致 */
export const PLUGIN_FORMATS: readonly string[] = [
  "exe",
  "dll",
  "so",
  "dylib",
  "wasm",
  "class",
  "sys",
  "ocx",
  "node"
];

function isPluginFormat(ext: string): boolean {
  return PLUGIN_FORMATS.indexOf(ext) >= 0;
}

function normalizeExt(ext: string | undefined): string | undefined {
  if (!ext) return undefined;
  const key = ext.toLowerCase();
  return isPluginFormat(key) ? key : undefined;
}

function corrupt(format: string, detail: string): OpenLoomFileViewerError {
  return new OpenLoomFileViewerError("CORRUPT", `${format} 解析失败：${detail}`);
}

// ---------------------------------------------------------------------------
// 字节读取工具（Worker 可用，纯数组索引）
// ---------------------------------------------------------------------------

function ascii(data: Uint8Array, offset: number, len: number): string {
  if (offset < 0 || offset + len > data.length) return "";
  let s = "";
  for (let i = 0; i < len; i++) s += String.fromCharCode(data[offset + i]);
  return s;
}

function readU16LE(d: Uint8Array, o: number): number {
  return d[o] | (d[o + 1] << 8);
}

function readU32LE(d: Uint8Array, o: number): number {
  return (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24)) >>> 0;
}

function readU16BE(d: Uint8Array, o: number): number {
  return (d[o] << 8) | d[o + 1];
}

function readU32BE(d: Uint8Array, o: number): number {
  return ((d[o] << 24) | (d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3]) >>> 0;
}

function readU64LE(d: Uint8Array, o: number): number {
  const lo = readU32LE(d, o);
  const hi = readU32LE(d, o + 4);
  return hi * 0x100000000 + lo;
}

function readU64BE(d: Uint8Array, o: number): number {
  const hi = readU32BE(d, o);
  const lo = readU32BE(d, o + 4);
  return hi * 0x100000000 + lo;
}

/** 读取以 NUL 结尾的 ASCII 字符串（最多 maxLen 字节，读不到返回空串） */
function readCString(data: Uint8Array, offset: number, maxLen: number): string {
  if (offset < 0 || offset >= data.length) return "";
  let s = "";
  const end = Math.min(data.length, offset + maxLen);
  for (let i = offset; i < end; i++) {
    const b = data[i];
    if (b === 0) break;
    s += String.fromCharCode(b);
  }
  return s;
}

function hexFixed(n: number, width: number): string {
  let out = (n >>> 0).toString(16);
  while (out.length < width) out = "0" + out;
  return out;
}

function hexPreview(data: Uint8Array, maxBytes: number): string {
  const parts: string[] = [];
  const n = Math.min(data.length, maxBytes);
  for (let i = 0; i < n; i++) parts.push(hexFixed(data[i], 2).toUpperCase());
  return parts.join(" ");
}

/** Unix 时间戳（秒）→ ISO 截断字符串（YYYY-MM-DD HH:mm:ss，UTC） */
function formatTimestamp(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return "0";
  const d = new Date(ts * 1000);
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toISOString().slice(0, 19).replace("T", " ");
}

/** 简单 UTF-8 解码（常量池 Utf8 多为 ASCII 类名；不依赖 TextDecoder） */
function decodeUtf8(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i];
    if (b < 0x80) {
      out += String.fromCharCode(b);
      i += 1;
    } else if ((b & 0xe0) === 0xc0 && i + 1 < bytes.length) {
      out += String.fromCharCode(((b & 0x1f) << 6) | (bytes[i + 1] & 0x3f));
      i += 2;
    } else if ((b & 0xf0) === 0xe0 && i + 2 < bytes.length) {
      out += String.fromCharCode(((b & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f));
      i += 3;
    } else if ((b & 0xf8) === 0xf0 && i + 3 < bytes.length) {
      let cp =
        ((b & 0x07) << 18) | ((bytes[i + 1] & 0x3f) << 12) | ((bytes[i + 2] & 0x3f) << 6) | (bytes[i + 3] & 0x3f);
      cp -= 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
      i += 4;
    } else {
      i += 1;
    }
  }
  return out;
}

function lookup(map: Record<number, string>, key: number): string | undefined {
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

// ---------------------------------------------------------------------------
// 魔数识别
// ---------------------------------------------------------------------------

/** PE：MZ 头 + e_lfanew 指向 "PE\0\0"（仅 MZ 不足以判定，DOS COM 也可） */
function isPe(data: Uint8Array): boolean {
  if (data.length < 0x40) return false;
  if (data[0] !== 0x4d || data[1] !== 0x5a) return false;
  const peOff = readU32LE(data, 0x3c);
  if (peOff < 0x40 || peOff > data.length - 4) return false;
  return data[peOff] === 0x50 && data[peOff + 1] === 0x45 && data[peOff + 2] === 0 && data[peOff + 3] === 0;
}

function isElf(data: Uint8Array): boolean {
  return data.length >= 4 && data[0] === 0x7f && data[1] === 0x45 && data[2] === 0x4c && data[3] === 0x46;
}

interface MachoInfo {
  bits: 32 | 64;
  le: boolean;
}

/** Mach-O 四种魔数（文件字节序）：FEEDFACE / CEFAEDFE / FEEDFACF / CFFAEDFE */
function sniffMacho(data: Uint8Array): MachoInfo | null {
  if (!data || data.length < 4) return null;
  const b0 = data[0];
  const b1 = data[1];
  const b2 = data[2];
  const b3 = data[3];
  if (b0 === 0xfe && b1 === 0xed && b2 === 0xfa && b3 === 0xce) return { bits: 32, le: false };
  if (b0 === 0xce && b1 === 0xfa && b2 === 0xed && b3 === 0xfe) return { bits: 32, le: true };
  if (b0 === 0xfe && b1 === 0xed && b2 === 0xfa && b3 === 0xcf) return { bits: 64, le: false };
  if (b0 === 0xcf && b1 === 0xfa && b2 === 0xed && b3 === 0xfe) return { bits: 64, le: true };
  return null;
}

function isWasmMagic(data: Uint8Array): boolean {
  return data.length >= 4 && data[0] === 0x00 && data[1] === 0x61 && data[2] === 0x73 && data[3] === 0x6d;
}

function isClassMagic(data: Uint8Array): boolean {
  return data.length >= 4 && data[0] === 0xca && data[1] === 0xfe && data[2] === 0xba && data[3] === 0xbe;
}

/** parse 用：按魔数返回 kind（\0asm 一律归 wasm，版本校验在 parseWasm 内） */
function sniffKind(data: Uint8Array): BinaryKind | null {
  if (!data || data.length < 4) return null;
  try {
    if (isPe(data)) return "pe";
    if (isElf(data)) return "elf";
    if (sniffMacho(data)) return "macho";
    if (isWasmMagic(data)) return "wasm";
    if (isClassMagic(data)) return "class";
    return null;
  } catch {
    return null;
  }
}

/** detect 用：WebAssembly 需魔数 + 版本 1 才确认 */
function sniffMagicKind(data: Uint8Array): BinaryKind | null {
  const kind = sniffKind(data);
  if (kind !== "wasm") return kind;
  if (data.length < 8) return null;
  return readU32LE(data, 4) === 1 ? "wasm" : null;
}

/** 插件 detect：魔数确认返回 100，扩展名兜底返回 1，否则 0；绝不抛错 */
export function detectBinary(buf: ArrayBuffer, hint?: DetectHint): number {
  try {
    const data = new Uint8Array(buf);
    if (sniffMagicKind(data)) return 100;
    if (normalizeExt(hint?.ext)) return 1;
    return 0;
  } catch {
    return 0;
  }
}

// ---------------------------------------------------------------------------
// format / title
// ---------------------------------------------------------------------------

function resolveFormat(kind: BinaryKind, ext: string | undefined): string {
  if (kind === "pe") {
    return ext === "exe" || ext === "dll" || ext === "sys" || ext === "ocx" || ext === "node" ? ext : "exe";
  }
  if (kind === "elf") return ext === "so" || ext === "node" ? ext : "elf";
  if (kind === "macho") return ext === "dylib" || ext === "node" ? ext : "macho";
  if (kind === "wasm") return "wasm";
  if (kind === "class") return "class";
  return ext ?? "bin";
}

function defaultTitle(kind: BinaryKind, format: string): string {
  if (kind === "pe") return "PE 可执行文件";
  if (kind === "elf") return "ELF 文件";
  if (kind === "macho") return "Mach-O 文件";
  if (kind === "wasm") return "WebAssembly 模块";
  if (kind === "class") return "Java Class 文件";
  return `${format.toUpperCase()} 文件（未识别文件头）`;
}

function resolveTitle(ctx: ParseContext, kind: BinaryKind, format: string): string {
  const raw = ctx.name ? String(ctx.name) : "";
  const base = raw.split(/[\\/]/).pop() || "";
  return base || defaultTitle(kind, format);
}

// ---------------------------------------------------------------------------
// PE（32 / 64 位）
// ---------------------------------------------------------------------------

const PE_MACHINE: Record<number, string> = {
  0x014c: "x86（i386）",
  0x0166: "MIPS R4000",
  0x01c0: "ARM",
  0x01c2: "ARM Thumb",
  0x01c4: "ARMv7（Thumb-2）",
  0x01f0: "PowerPC",
  0x0200: "Itanium（IA64）",
  0x0284: "Alpha 64",
  0x5064: "RISC-V 64",
  0x8664: "x64（AMD64）",
  0xaa64: "ARM64（AArch64）"
};

const PE_SUBSYSTEM: Record<number, string> = {
  1: "Native（驱动程序）",
  2: "Windows GUI（图形界面）",
  3: "Windows CUI（控制台）",
  5: "OS/2 CUI",
  7: "POSIX CUI",
  8: "Native Windows",
  9: "Windows CE GUI",
  10: "EFI 应用",
  11: "EFI 引导驱动",
  12: "EFI 运行时驱动",
  13: "EFI ROM",
  14: "Xbox",
  16: "Windows 启动应用"
};

interface PeSectionInfo {
  name: string;
  virtualSize: number;
  virtualAddress: number;
  rawSize: number;
  rawPtr: number;
}

function peBits(machine: number, peKind: "PE32" | "PE32+" | null): 32 | 64 | 0 {
  if (machine === 0x014c) return 32;
  if (machine === 0x8664 || machine === 0xaa64 || machine === 0x0200 || machine === 0x5064 || machine === 0x0284) {
    return 64;
  }
  if (peKind === "PE32+") return 64;
  if (peKind === "PE32") return 32;
  return 0;
}

function rvaToOffset(sections: PeSectionInfo[], rva: number, dataLen: number): number {
  for (const s of sections) {
    const span = Math.max(s.virtualSize, s.rawSize);
    if (rva >= s.virtualAddress && rva < s.virtualAddress + span) {
      const off = s.rawPtr + (rva - s.virtualAddress);
      if (off >= 0 && off < dataLen) return off;
    }
  }
  return -1;
}

/** 解析导入表（数据目录第 2 项）中的 DLL 名称；任何错误都只忽略不抛出 */
function readImportDlls(
  data: Uint8Array,
  sections: PeSectionInfo[],
  importRva: number,
  importSize: number,
  ctx: ParseContext
): string[] {
  const names: string[] = [];
  try {
    const baseOff = rvaToOffset(sections, importRva, data.length);
    if (baseOff < 0) {
      ctx.warn("binary.pe", "导入表 RVA 无法映射到文件偏移，已忽略导入 DLL 列表");
      return names;
    }
    const maxDescriptors = importSize > 0 ? Math.min(512, Math.max(1, Math.floor(importSize / 20))) : 512;
    let truncated = false;
    for (let i = 0; i < maxDescriptors; i++) {
      const off = baseOff + i * 20;
      if (off + 20 > data.length) break;
      const originalFirstThunk = readU32LE(data, off);
      const timeDateStamp = readU32LE(data, off + 4);
      const forwarderChain = readU32LE(data, off + 8);
      const nameRva = readU32LE(data, off + 12);
      const firstThunk = readU32LE(data, off + 16);
      if (
        originalFirstThunk === 0 &&
        timeDateStamp === 0 &&
        forwarderChain === 0 &&
        nameRva === 0 &&
        firstThunk === 0
      ) {
        break;
      }
      if (!nameRva) continue;
      if (names.length >= 50) {
        truncated = true;
        break;
      }
      const nameOff = rvaToOffset(sections, nameRva, data.length);
      if (nameOff < 0) continue;
      const name = readCString(data, nameOff, 256);
      if (name) names.push(name);
    }
    if (truncated) ctx.warn("binary.pe", "导入 DLL 数量超过 50 个，仅列出前 50 个");
  } catch {
    ctx.warn("binary.pe", "导入表解析出错，已忽略导入 DLL 列表");
  }
  return names;
}

function parsePe(data: Uint8Array, ext: string | undefined, ctx: ParseContext): BinaryDoc {
  if (data.length < 0x40 || data[0] !== 0x4d || data[1] !== 0x5a) throw corrupt("PE", "缺少 MZ 文件头");
  const peOff = readU32LE(data, 0x3c);
  if (peOff < 0x40 || peOff > data.length - 4) throw corrupt("PE", "PE 头偏移越界");
  if (!(data[peOff] === 0x50 && data[peOff + 1] === 0x45 && data[peOff + 2] === 0 && data[peOff + 3] === 0)) {
    throw corrupt("PE", "缺少 PE\\0\\0 签名");
  }
  const coff = peOff + 4;
  if (coff + 20 > data.length) throw corrupt("PE", "COFF 文件头被截断");

  const machine = readU16LE(data, coff);
  const sectionsCount = readU16LE(data, coff + 2);
  const timeDateStamp = readU32LE(data, coff + 4);
  const sizeOfOptional = readU16LE(data, coff + 16);
  const characteristics = readU16LE(data, coff + 18);

  const optOff = coff + 20;
  const optLen = optOff < data.length ? Math.min(sizeOfOptional, data.length - optOff) : 0;
  const optMagic = optLen >= 2 ? readU16LE(data, optOff) : 0;
  let peKind: "PE32" | "PE32+" | null = null;
  if (optMagic === 0x10b) peKind = "PE32";
  else if (optMagic === 0x20b) peKind = "PE32+";

  let entryPoint: number | null = null;
  let imageBase: number | null = null;
  let subsystem: number | null = null;
  let importRva = 0;
  let importSize = 0;
  if (peKind) {
    const is64 = peKind === "PE32+";
    // PE32 数据目录起始 96，PE32+ 起始 112；不足时这些可选字段整体略过
    const optionalBase = is64 ? 112 : 96;
    if (optLen >= optionalBase) {
      entryPoint = readU32LE(data, optOff + 16);
      imageBase = is64 ? readU64LE(data, optOff + 24) : readU32LE(data, optOff + 28);
      subsystem = readU16LE(data, optOff + 68);
      const numRva = readU32LE(data, optOff + (is64 ? 108 : 92));
      if (numRva > 1 && optLen >= optionalBase + 16) {
        importRva = readU32LE(data, optOff + optionalBase + 8);
        importSize = readU32LE(data, optOff + optionalBase + 12);
      }
    }
  }

  // 节表：紧跟 OptionalHeader，最多列出 20 个节
  const secOff = optOff + sizeOfOptional;
  const sections: PeSectionInfo[] = [];
  if (sectionsCount > 0 && secOff >= 0 && secOff < data.length) {
    const maxCount = Math.min(sectionsCount, 20, Math.floor((data.length - secOff) / 40));
    for (let i = 0; i < maxCount; i++) {
      const o = secOff + i * 40;
      sections.push({
        name: readCString(data, o, 8),
        virtualSize: readU32LE(data, o + 8),
        virtualAddress: readU32LE(data, o + 12),
        rawSize: readU32LE(data, o + 16),
        rawPtr: readU32LE(data, o + 20)
      });
    }
  }
  if (sectionsCount > sections.length && sections.length < 20) {
    ctx.warn(
      "binary.pe",
      `节表不完整：声明 ${sectionsCount} 个节，仅解析到 ${sections.length} 个`
    );
  }

  const format = resolveFormat("pe", ext);
  const entries: BinaryEntry[] = [];
  const isDll = (characteristics & 0x2000) !== 0;
  entries.push({ label: "类型", value: isDll ? "DLL（动态链接库）" : "EXE（可执行文件）" });
  entries.push({
    label: "架构",
    value: lookup(PE_MACHINE, machine) ?? `未知（0x${hexFixed(machine, 4)}）`
  });
  if (peKind) entries.push({ label: "PE 格式", value: peKind });
  const bits = peBits(machine, peKind);
  entries.push({ label: "位数", value: bits > 0 ? `${bits} 位` : "未知" });
  entries.push({ label: "节数", value: String(sectionsCount) });
  entries.push({ label: "时间戳", value: formatTimestamp(timeDateStamp) });
  if (subsystem !== null) {
    entries.push({ label: "子系统", value: lookup(PE_SUBSYSTEM, subsystem) ?? `未知（${subsystem}）` });
  }
  if (entryPoint !== null) entries.push({ label: "入口点", value: `0x${entryPoint.toString(16)}` });
  if (imageBase !== null) entries.push({ label: "ImageBase", value: `0x${imageBase.toString(16)}` });
  for (const s of sections) {
    entries.push({
      label: `节 ${s.name || "(未命名)"}`,
      value: `虚拟 ${s.virtualSize} 字节 · 原始 ${s.rawSize} 字节`
    });
  }
  if (importRva) {
    if (sections.length === 0) {
      ctx.warn("binary.pe", "缺少节表，无法定位导入表，已忽略导入 DLL 列表");
    } else {
      const dlls = readImportDlls(data, sections, importRva, importSize, ctx);
      for (const name of dlls) entries.push({ label: "导入 DLL", value: name });
    }
  }

  ctx.progress(1, "解析完成");
  return { format, kind: "pe", title: resolveTitle(ctx, "pe", format), entries };
}

// ---------------------------------------------------------------------------
// ELF
// ---------------------------------------------------------------------------

const ELF_TYPE: Record<number, string> = {
  1: "REL（可重定位文件）",
  2: "EXEC（可执行文件）",
  3: "DYN（共享目标文件 / PIE）",
  4: "CORE（核心转储）"
};

const ELF_MACHINE: Record<number, string> = {
  2: "SPARC",
  3: "x86（i386）",
  8: "MIPS",
  20: "PowerPC",
  21: "PowerPC 64",
  22: "S/390",
  40: "ARM",
  42: "SuperH",
  43: "SPARC v9",
  50: "IA-64",
  62: "x86-64（AMD64）",
  183: "ARM64（AArch64）",
  243: "RISC-V",
  258: "LoongArch"
};

function parseElf(data: Uint8Array, ext: string | undefined, ctx: ParseContext): BinaryDoc {
  if (data.length < 16) throw corrupt("ELF", "ELF 标识不完整");
  const cls = data[4];
  const encoding = data[5];
  if (cls !== 1 && cls !== 2) throw corrupt("ELF", `未知的 ELF 类别（${cls}）`);
  if (encoding !== 1 && encoding !== 2) throw corrupt("ELF", `未知的 ELF 字节序（${encoding}）`);
  const is64 = cls === 2;
  const le = encoding === 1;
  const need = is64 ? 64 : 52;
  if (data.length < need) throw corrupt("ELF", "ELF 文件头被截断");

  const u16 = (o: number): number => (le ? readU16LE(data, o) : readU16BE(data, o));
  const u32 = (o: number): number => (le ? readU32LE(data, o) : readU32BE(data, o));
  const u64 = (o: number): number => (le ? readU64LE(data, o) : readU64BE(data, o));

  const eType = u16(16);
  const eMachine = u16(18);
  const eEntry = is64 ? u64(24) : u32(24);
  const ePhnum = u16(is64 ? 56 : 44);
  const eShnum = u16(is64 ? 60 : 48);

  const format = resolveFormat("elf", ext);
  const entries: BinaryEntry[] = [
    { label: "类别", value: is64 ? "ELF64（64 位）" : "ELF32（32 位）" },
    { label: "字节序", value: le ? "小端（LE）" : "大端（BE）" },
    { label: "类型", value: lookup(ELF_TYPE, eType) ?? `未知（${eType}）` },
    { label: "架构", value: lookup(ELF_MACHINE, eMachine) ?? `未知（${eMachine}）` },
    { label: "入口点", value: `0x${eEntry.toString(16)}` },
    { label: "程序头数", value: String(ePhnum) },
    { label: "节头数", value: String(eShnum) }
  ];

  ctx.progress(1, "解析完成");
  return { format, kind: "elf", title: resolveTitle(ctx, "elf", format), entries };
}

// ---------------------------------------------------------------------------
// Mach-O
// ---------------------------------------------------------------------------

const MACHO_CPU: Record<number, string> = {
  7: "x86（i386）",
  12: "ARM",
  18: "PowerPC",
  0x01000007: "x86-64",
  0x0100000c: "ARM64",
  0x01000012: "PowerPC 64"
};

const MACHO_FILETYPE: Record<number, string> = {
  1: "MH_OBJECT（目标文件）",
  2: "MH_EXECUTE（可执行文件）",
  3: "MH_FVMLIB（固定虚拟机库）",
  4: "MH_CORE（核心转储）",
  5: "MH_PRELOAD（预加载可执行文件）",
  6: "MH_DYLIB（动态库）",
  7: "MH_DYLINKER（动态链接器）",
  8: "MH_BUNDLE（Bundle）",
  9: "MH_DYLIB_STUB（动态库存根）",
  10: "MH_DSYM（调试符号文件）",
  11: "MH_KEXT_BUNDLE（内核扩展）"
};

function parseMacho(data: Uint8Array, ext: string | undefined, ctx: ParseContext): BinaryDoc {
  const info = sniffMacho(data);
  if (!info) throw corrupt("Mach-O", "缺少 Mach-O 魔数");
  const need = info.bits === 64 ? 32 : 28;
  if (data.length < need) throw corrupt("Mach-O", "文件头被截断");
  const u32 = (o: number): number => (info.le ? readU32LE(data, o) : readU32BE(data, o));
  const cpuType = u32(4);
  const fileType = u32(12);
  const ncmds = u32(16);

  const format = resolveFormat("macho", ext);
  const entries: BinaryEntry[] = [
    { label: "架构", value: lookup(MACHO_CPU, cpuType) ?? `未知（0x${hexFixed(cpuType, 8)}）` },
    { label: "类型", value: lookup(MACHO_FILETYPE, fileType) ?? `未知（${fileType}）` },
    { label: "位数", value: info.bits === 64 ? "64 位" : "32 位" },
    { label: "字节序", value: info.le ? "小端（LE）" : "大端（BE）" },
    { label: "加载命令数", value: String(ncmds) }
  ];

  ctx.progress(1, "解析完成");
  return { format, kind: "macho", title: resolveTitle(ctx, "macho", format), entries };
}

// ---------------------------------------------------------------------------
// WebAssembly
// ---------------------------------------------------------------------------

const WASM_SECTIONS: Record<number, string> = {
  0: "Custom",
  1: "Type",
  2: "Import",
  3: "Function",
  4: "Table",
  5: "Memory",
  6: "Global",
  7: "Export",
  8: "Start",
  9: "Element",
  10: "Code",
  11: "Data",
  12: "DataCount"
};

/** 无符号 LEB128 读取（最多 5 字节）；截断或超长返回 null */
function readLebU32(data: Uint8Array, offset: number): { value: number; next: number } | null {
  let result = 0;
  let scale = 1;
  let pos = offset;
  for (let i = 0; i < 5; i++) {
    if (pos >= data.length) return null;
    const byte = data[pos];
    pos += 1;
    result += (byte & 0x7f) * scale;
    if ((byte & 0x80) === 0) return { value: result, next: pos };
    scale *= 128;
  }
  return null;
}

function parseWasm(data: Uint8Array, ext: string | undefined, ctx: ParseContext): BinaryDoc {
  if (data.length < 8) throw corrupt("WebAssembly", "文件头被截断");
  const version = readU32LE(data, 4);
  if (version !== 1) throw corrupt("WebAssembly", `不支持的版本（${version}），仅支持版本 1`);

  const sections: Array<{ name: string; size: number }> = [];
  let offset = 8;
  while (offset < data.length) {
    const id = data[offset];
    offset += 1;
    const name = lookup(WASM_SECTIONS, id);
    if (name === undefined) {
      ctx.warn("binary.wasm", `遇到未知的段 ID（${id}），已停止解析剩余段`);
      break;
    }
    const sizeInfo = readLebU32(data, offset);
    if (!sizeInfo) {
      ctx.warn("binary.wasm", `段 ${name} 的大小字段不完整，已停止解析剩余段`);
      break;
    }
    offset = sizeInfo.next;
    const size = sizeInfo.value;
    if (size < 0 || offset + size > data.length) {
      ctx.warn("binary.wasm", `段 ${name} 声明的长度（${size} 字节）超出文件剩余数据，已停止解析剩余段`);
      break;
    }
    sections.push({ name, size });
    offset += size;
    if (sections.length >= 10000) {
      ctx.warn("binary.wasm", "段数量超过上限，已停止解析剩余段");
      break;
    }
  }

  const format = resolveFormat("wasm", ext);
  const entries: BinaryEntry[] = [
    { label: "版本", value: String(version) },
    { label: "段数量", value: String(sections.length) }
  ];
  for (const s of sections) entries.push({ label: `段 ${s.name}`, value: `${s.size} 字节` });

  ctx.progress(1, "解析完成");
  return { format, kind: "wasm", title: resolveTitle(ctx, "wasm", format), entries };
}

// ---------------------------------------------------------------------------
// Java Class
// ---------------------------------------------------------------------------

const JAVA_MAJOR_MIN = 45;

function formatJavaVersion(major: number, minor: number): string {
  if (major >= JAVA_MAJOR_MIN && major <= 48) {
    return `Java 1.${major - 44}（major ${major}，minor ${minor}）`;
  }
  if (major >= 49) return `Java ${major - 44}（major ${major}，minor ${minor}）`;
  return `major ${major}，minor ${minor}`;
}

/**
 * 跳过常量池解析 this_class 的类名（点分形式）；任何解析失败都返回空串（忽略不抛）
 */
function readClassName(data: Uint8Array, cpCount: number): string {
  try {
    if (cpCount < 1) return "";
    const utf8 = new Map<number, string>();
    const classRef = new Map<number, number>();
    let pos = 10;
    let index = 1;
    while (index < cpCount) {
      if (pos >= data.length) return "";
      const tag = data[pos];
      pos += 1;
      if (tag === 1) {
        if (pos + 2 > data.length) return "";
        const len = readU16BE(data, pos);
        pos += 2;
        if (pos + len > data.length) return "";
        utf8.set(index, decodeUtf8(data.subarray(pos, pos + len)));
        pos += len;
        index += 1;
      } else if (
        tag === 3 ||
        tag === 4 ||
        tag === 9 ||
        tag === 10 ||
        tag === 11 ||
        tag === 12 ||
        tag === 17 ||
        tag === 18
      ) {
        if (pos + 4 > data.length) return "";
        pos += 4;
        index += 1;
      } else if (tag === 5 || tag === 6) {
        if (pos + 8 > data.length) return "";
        pos += 8;
        index += 2;
      } else if (tag === 7) {
        if (pos + 2 > data.length) return "";
        classRef.set(index, readU16BE(data, pos));
        pos += 2;
        index += 1;
      } else if (tag === 8 || tag === 16 || tag === 19 || tag === 20) {
        if (pos + 2 > data.length) return "";
        pos += 2;
        index += 1;
      } else if (tag === 15) {
        if (pos + 3 > data.length) return "";
        pos += 3;
        index += 1;
      } else {
        // 未知常量池标签：放弃类名解析
        return "";
      }
    }
    // access_flags(2) + this_class(2) + super_class(2)
    if (pos + 6 > data.length) return "";
    const thisClass = readU16BE(data, pos + 2);
    const nameIndex = classRef.get(thisClass);
    if (nameIndex === undefined) return "";
    const name = utf8.get(nameIndex);
    if (!name) return "";
    return name.replace(/\//g, ".");
  } catch {
    return "";
  }
}

function parseClass(data: Uint8Array, ext: string | undefined, ctx: ParseContext): BinaryDoc {
  if (data.length < 10 || !isClassMagic(data)) throw corrupt("Java Class", "文件头被截断");
  const minor = readU16BE(data, 4);
  const major = readU16BE(data, 6);
  const cpCount = readU16BE(data, 8);

  const format = resolveFormat("class", ext);
  const entries: BinaryEntry[] = [
    { label: "版本", value: formatJavaVersion(major, minor) },
    { label: "常量池计数", value: String(cpCount) }
  ];
  const className = readClassName(data, cpCount);
  if (className) entries.push({ label: "类名", value: className });

  ctx.progress(1, "解析完成");
  return { format, kind: "class", title: resolveTitle(ctx, "class", format), entries };
}

// ---------------------------------------------------------------------------
// 未知兜底 + 入口
// ---------------------------------------------------------------------------

function makeUnknownDoc(data: Uint8Array, ext: string, ctx: ParseContext): BinaryDoc {
  const entries: BinaryEntry[] = [
    { label: "类型", value: "未知二进制格式（文件头未匹配到已知的可执行结构）" },
    { label: "扩展名", value: ext.toUpperCase() },
    { label: "文件大小", value: `${data.byteLength} 字节` }
  ];
  const preview = hexPreview(data, 16);
  if (preview) entries.push({ label: "文件头", value: preview });
  ctx.progress(1, "解析完成");
  return {
    format: ext,
    kind: "unknown",
    title: resolveTitle(ctx, "unknown", ext),
    entries
  };
}

export function parseBinary(buf: ArrayBuffer, ctx: ParseContext): BinaryDoc {
  ctx.throwIfAborted();
  const data = new Uint8Array(buf);
  if (data.byteLength > ctx.limits.maxInputBytes) {
    throw new OpenLoomFileViewerError(
      "LIMIT_EXCEEDED",
      `二进制文件大小 ${data.byteLength} 字节超过上限 ${ctx.limits.maxInputBytes} 字节`
    );
  }
  const kind = sniffKind(data);
  const ext = normalizeExt(ctx.format);
  if (kind === "pe") return parsePe(data, ext, ctx);
  if (kind === "elf") return parseElf(data, ext, ctx);
  if (kind === "macho") return parseMacho(data, ext, ctx);
  if (kind === "wasm") return parseWasm(data, ext, ctx);
  if (kind === "class") return parseClass(data, ext, ctx);
  if (!ext) {
    throw new OpenLoomFileViewerError(
      "CORRUPT",
      "无法识别的二进制文件：文件头不是受支持的可执行格式，且未提供受支持的扩展名"
    );
  }
  return makeUnknownDoc(data, ext, ctx);
}
