#!/usr/bin/env node
// 编译 7z WASM 解码内核并生成 src/sevenzip-code.ts。
// 需要 wasm 工具链：优先读取环境变量 SEVENZIP_WASM_CC（如 "zig cc" 或 Zig 可执行文件路径），
// 否则依次探测 PATH 中的 zig / clang / emcc。日常构建不依赖本脚本，生成产物已提交进仓。

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const wasmDir = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(wasmDir, "..");
const outTs = path.join(pkgDir, "src", "sevenzip-code.ts");
const MAX_BYTES = 120 * 1024;

const EXPORTS = [
  "sz_alloc",
  "sz_reset",
  "sz_lzma_decode",
  "sz_lzma2_decode",
  "sz_ppmd_decode",
  "sz_bcj2_merge",
  "sz_bcj_filter",
  "sz_delta_decode"
];

const SDK_SOURCES = [
  "LzmaDec.c",
  "Lzma2Dec.c",
  "Ppmd7.c",
  "Ppmd7Dec.c",
  "Bra.c",
  "Bra86.c",
  "Bcj2.c",
  "Delta.c"
];

const SOURCES = [
  "wasm/sevenzip_dec.c",
  ...SDK_SOURCES.map(name => `wasm/vendor/lzma-sdk/${name}`)
];

const COMMON_FLAGS = [
  "-Oz",
  "-fno-builtin",
  "-ffunction-sections",
  "-fdata-sections",
  "-DMY_CPU_LE_UNALIGN",
  "-DMY_CPU_LE_UNALIGN_64",
  "-I",
  "wasm/shim",
  "-Wl,--no-entry",
  "-Wl,--gc-sections",
  "-Wl,-z,stack-size=65536",
  "-Wl,--strip-all",
  ...EXPORTS.map(name => `-Wl,--export=${name}`)
];

function canRun(cmd) {
  const isZig = /(^|[\\/])zig(\.exe)?$/i.test(cmd[0]);
  const result = spawnSync(cmd[0], [isZig ? "version" : "--version"], {
    cwd: pkgDir,
    encoding: "utf8"
  });
  return result.status === 0;
}

function resolveCompilers() {
  const candidates = [];
  const explicit = process.env.SEVENZIP_WASM_CC?.trim();
  if (explicit) {
    const parts = explicit.split(/\s+/);
    if (parts.length === 1 && /(^|[\\/])zig(\.exe)?$/i.test(parts[0])) {
      parts.push("cc", "-target", "wasm32-freestanding");
    }
    candidates.push(parts);
  }
  candidates.push(["zig", "cc", "-target", "wasm32-freestanding"]);
  candidates.push(["clang", "--target=wasm32-freestanding", "-nostdlib"]);
  candidates.push(["emcc", "-sSTANDALONE_WASM=1"]);
  return candidates.filter(canRun);
}

function fail(message) {
  console.error(`[build-7z-wasm] ${message}`);
  process.exit(1);
}

if (!process.env.SEVENZIP_WASM_CC && !fs.existsSync(path.join(pkgDir, "wasm", "vendor", "lzma-sdk", "LzmaDec.c"))) {
  fail("缺少 wasm/vendor/lzma-sdk 源码");
}

const compilers = resolveCompilers();
if (compilers.length === 0) {
  fail(
    "未找到 wasm 编译工具链。请安装 zig（推荐）或 clang/emcc 并加入 PATH，或设置环境变量 SEVENZIP_WASM_CC（例如 \"zig cc\" 或 zig 可执行文件路径）。"
  );
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "szwasm-"));
const wasmOut = path.join(tmpDir, "sevenzip.wasm");

let compiled = false;
let lastError = "";
for (const cc of compilers) {
  const args = [...cc, ...COMMON_FLAGS, "-o", wasmOut, ...SOURCES];
  console.log(`[build-7z-wasm] ${args.join(" ")}`);
  const result = spawnSync(cc[0], args.slice(1), { cwd: pkgDir, encoding: "utf8" });
  if (result.status === 0 && fs.existsSync(wasmOut)) {
    compiled = true;
    break;
  }
  lastError = `${cc.join(" ")} 失败：\n${result.stderr || result.stdout || result.error}`;
  console.error(`[build-7z-wasm] ${lastError}`);
}

if (!compiled) {
  fail(`所有可用工具链均编译失败。\n${lastError}`);
}

let bytes;
try {
  bytes = fs.readFileSync(wasmOut);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

let moduleExports = new Set();
try {
  const mod = new WebAssembly.Module(bytes);
  const imports = WebAssembly.Module.imports(mod);
  if (imports.length > 0) {
    fail(`wasm 存在意外导入：${imports.map(i => `${i.module}.${i.name}`).join(", ")}`);
  }
  moduleExports = new Set(WebAssembly.Module.exports(mod).map(e => e.name));
} catch (error) {
  fail(`生成的 wasm 无法通过 WebAssembly.Module 校验：${error}`);
}
for (const name of EXPORTS) {
  if (!moduleExports.has(name)) {
    fail(`wasm 缺少导出函数：${name}`);
  }
}

const base64 = bytes.toString("base64");
const chunks = base64.match(/.{1,120}/g) ?? [];
const content = [
  "// 本文件由 wasm/build-7z-wasm.mjs 自动生成，请勿手工修改。",
  "// 来源：LZMA SDK 26.06（公有领域，裁剪子集）+ wasm/sevenzip_dec.c",
  "",
  "export const SEVENZIP_WASM_BASE64 =",
  ...chunks.map((chunk, i) => `  "${chunk}"${i < chunks.length - 1 ? " +" : ";"}`),
  ""
].join("\n");

fs.writeFileSync(outTs, content, "utf8");

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
console.log(
  `[build-7z-wasm] 完成：未压缩 wasm ${kb(bytes.length)}（${bytes.length} 字节），base64 ${kb(content.length)}；源 ${path.relative(pkgDir, outTs)}`
);
if (bytes.length > MAX_BYTES) {
  console.warn(
    `[build-7z-wasm] 警告：未压缩 wasm 超过目标 ${kb(MAX_BYTES)}（当前 ${kb(bytes.length)}），请继续裁剪`
  );
}
