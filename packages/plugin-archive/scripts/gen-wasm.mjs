#!/usr/bin/env node
/**
 * 把 node-unrar-js 内置的 unrar.wasm 转成 base64 模块 src/unrar-wasm.ts。
 * 运行：node packages/plugin-archive/scripts/gen-wasm.mjs
 *
 * 说明：node-unrar-js 为 MIT 许可，其内置 unrar.wasm 由官方 unRAR 6.1.7（https://www.rarlab.com ）
 * 源码编译而来，受 unRAR 许可约束：可免费用于提取 RAR 压缩包，不得用于开发 RAR 压缩软件。
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const pkgDir = dirname(require.resolve("node-unrar-js/package.json"));
const wasmPath = join(pkgDir, "esm", "js", "unrar.wasm");
const wasm = readFileSync(wasmPath);
const base64 = wasm.toString("base64");
const outPath = join(here, "..", "src", "unrar-wasm.ts");
mkdirSync(dirname(outPath), { recursive: true });
const content = `// 由 packages/plugin-archive/scripts/gen-wasm.mjs 自动生成，请勿手改。
// 内容为 node-unrar-js（MIT）内置的 unrar.wasm（由官方 unRAR 6.1.7 源码编译）的 base64 文本。
// unRAR 许可声明：本程序基于 unRAR 源码的修改版本；unRAR 可免费用于提取 RAR 压缩包，
// 不得用于开发 RAR 压缩软件，详见 https://www.rarlab.com/license.htm 。
export const UNRAR_WASM_BASE64: string =
  "${base64}";
`;
writeFileSync(outPath, content, "utf8");
console.log(`unrar.wasm ${wasm.byteLength} 字节 → ${outPath}（base64 ${base64.length} 字符）`);
