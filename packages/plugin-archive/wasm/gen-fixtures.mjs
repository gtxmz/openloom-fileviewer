#!/usr/bin/env node
// 重新生成 7z 单测夹具（src/__tests__/fixtures/7z）。
// 仅用于开发期：需要 PATH 或 SEVENZR 环境变量中的 7zr/7z，以及 Python（安装 py7zr、pyppmd）。
// 用法：node packages/plugin-archive/wasm/gen-fixtures.mjs
//       SEVENZR=/path/to/7zr PYTHON=/path/to/python node packages/plugin-archive/wasm/gen-fixtures.mjs
// 不进入运行时依赖；生成产物随仓库提交。

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const wasmDir = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(wasmDir, "..");
const fixturesDir = path.join(pkgDir, "src", "__tests__", "fixtures", "7z");

function fail(message) {
  console.error(`[gen-fixtures] ${message}`);
  process.exit(1);
}

function probe(cmd, args, options = {}) {
  const res = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, ...options });
  return res.status === 0 ? res : null;
}

function resolveSevenZR() {
  const candidates = [];
  const explicit = process.env.SEVENZR?.trim();
  if (explicit) candidates.push(explicit);
  candidates.push("7zr", "7z", "7za", "7zz");
  for (const key of ["ProgramFiles", "ProgramFiles(x86)"]) {
    const base = process.env[key];
    if (base) {
      candidates.push(path.join(base, "7-Zip", "7zr.exe"), path.join(base, "7-Zip", "7z.exe"));
    }
  }
  for (const cmd of candidates) {
    if (probe(cmd, ["i"])) return cmd;
  }
  fail(
    "未找到 7zr/7z。请安装 7-Zip 25+ 并确保 7zr 在 PATH 中，或设置环境变量 SEVENZR 指向可执行文件。"
  );
}

function resolvePython() {
  const candidates = [];
  const explicit = process.env.PYTHON?.trim();
  if (explicit) candidates.push(explicit.split(/\s+/));
  candidates.push(["python"], ["python3"], ["py", "-3"]);
  const missing = [];
  for (const parts of candidates) {
    if (!probe(parts[0], [...parts.slice(1), "-c", "import sys; print(sys.version)"])) continue;
    const pkgs = probe(parts[0], [
      ...parts.slice(1),
      "-c",
      "import py7zr, pyppmd; print(py7zr.__version__ + ' + ' + pyppmd.__version__)"
    ]);
    if (pkgs) {
      return { command: parts, versions: pkgs.stdout.trim() };
    }
    missing.push(parts.join(" "));
  }
  if (missing.length > 0) {
    fail(
      `Python 缺少依赖（py7zr、pyppmd）。请执行：python -m pip install py7zr pyppmd\n已探测解释器：${missing.join("、")}`
    );
  }
  fail("未找到 Python。请安装 Python 3 并放入 PATH，或设置环境变量 PYTHON。");
}

const sevenZR = resolveSevenZR();
const python = resolvePython();
console.log(`[gen-fixtures] 7z 工具：${sevenZR}`);
console.log(`[gen-fixtures] Python：${python.command.join(" ")}（py7zr ${python.versions}）`);

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "fv-7zfixtures-"));
const outDir = path.join(tmpDir, "out");
const srcRoot = path.join(tmpDir, "src");
const pySrcDir = path.join(tmpDir, "pysrc");
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(srcRoot, { recursive: true });
fs.mkdirSync(pySrcDir, { recursive: true });

const te = new TextEncoder();

function out(name) {
  return path.join(outDir, name);
}

function writeRel(root, rel, data) {
  const target = path.join(root, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, data);
}

function text(value) {
  return Buffer.from(te.encode(value));
}

function run7z(args, cwd) {
  const res = spawnSync(sevenZR, args, { cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (res.status !== 0) {
    fail(`7z 命令失败：${sevenZR} ${args.join(" ")}\n${res.stderr || res.stdout || res.error}`);
  }
}

function buildCodeBin() {
  const buf = Buffer.alloc(400 * 19);
  for (let i = 0; i < 400; i++) {
    const off = i * 19;
    const callRel = (0x20 + (i % 37) * 4) >>> 0;
    // 跳转目标在 i%13 处回绕，避免落在简单等差数列上
    const jmpRel = (0x100000000 - (64 + (i % 13) * 8)) >>> 0;
    buf.set([0x55, 0x8b, 0xec, 0xe8], off);
    buf.writeUInt32LE(callRel, off + 4);
    buf.set([0x83, 0xc4, 0x04, 0xe9], off + 8);
    buf.writeUInt32LE(jmpRel, off + 12);
    buf.set([0x90, 0x90, 0xc3], off + 16);
  }
  return buf;
}

function buildSevenZipFixtures() {
  const codeBin = buildCodeBin();
  writeRel(outDir, "code.bin", codeBin);

  // basic：多文件、子目录、中文文件名、空文件；7zr 默认写出 EncodedHeader
  writeRel(srcRoot, "basic/readme.txt", text("7z 基础样例：中文文件名与内容\n"));
  writeRel(srcRoot, "basic/sub/笔记.txt", text("子目录里的中文文本\n"));
  writeRel(srcRoot, "basic/empty.txt", Buffer.alloc(0));
  writeRel(srcRoot, "basic/data.bin", Buffer.from(Array.from({ length: 1024 }, (_, i) => i % 256)));

  // solid：固实多文件
  writeRel(srcRoot, "solid/alpha.txt", text("第一段内容 alpha-0123456789\n".repeat(40)));
  writeRel(srcRoot, "solid/beta.txt", text("第二段内容 beta-0123456789\n".repeat(40)));
  writeRel(srcRoot, "solid/gamma.txt", text("第三段内容 gamma-0123456789\n".repeat(40)));

  // non-solid：非固实多 folder
  writeRel(srcRoot, "nonsolid/one.txt", text("non-solid one\n".repeat(50)));
  writeRel(srcRoot, "nonsolid/two.txt", text("non-solid two\n".repeat(50)));
  writeRel(srcRoot, "nonsolid/three.txt", text("non-solid three\n".repeat(50)));

  // lzma：LZMA1
  writeRel(srcRoot, "lzma/note.txt", text("LZMA1 编码测试：单文件固实压缩\n".repeat(30)));

  // copy：Copy 编码器
  writeRel(
    srcRoot,
    "copy/data.bin",
    Buffer.from(Array.from({ length: 1024 }, (_, i) => (i * 73 + 41) % 256))
  );

  // src2：BCJ / Delta / 加密夹具共用源
  writeRel(srcRoot, "src2/code.bin", codeBin);
  writeRel(srcRoot, "src2/rep.txt", text(("abcdef0123456789".repeat(50) + "\n").repeat(80)));
  writeRel(srcRoot, "src2/一.txt", text("中文内容 7z 测试\n"));

  // 高压缩比源
  writeRel(srcRoot, "gen/big.txt", Buffer.alloc(2 * 1024 * 1024, 0x61));

  // BCJ2 需要工作目录根下直接出现 code.bin
  const bcj2Root = path.join(tmpDir, "bcj2src");
  fs.mkdirSync(bcj2Root, { recursive: true });
  writeRel(bcj2Root, "code.bin", codeBin);

  run7z(["a", "-t7z", "-m0=LZMA2", "-mx=5", "-ms=on", out("basic-lzma2.7z"), "basic"], srcRoot);
  run7z(["a", "-t7z", "-m0=LZMA2", "-mx=5", "-ms=on", out("solid-lzma2.7z"), "solid"], srcRoot);
  run7z(["a", "-t7z", "-m0=LZMA2", "-mx=5", "-ms=off", out("non-solid.7z"), "nonsolid"], srcRoot);
  run7z(["a", "-t7z", "-m0=LZMA", "-mx=5", out("lzma.7z"), "lzma"], srcRoot);
  run7z(["a", "-t7z", "-m0=Copy", "-ms=off", out("copy.7z"), "copy"], srcRoot);

  // nested：包内嵌套 7z，直接嵌入刚生成的 lzma.7z 字节
  writeRel(srcRoot, "nested/inner.7z", fs.readFileSync(out("lzma.7z")));
  run7z(["a", "-t7z", "-m0=LZMA2", "-mx=5", out("nested.7z"), "nested"], srcRoot);

  run7z(["a", "-t7z", "-m0=BCJ", "-m1=LZMA2", out("filters-bcj.7z"), "src2/code.bin"], srcRoot);
  run7z(["a", "-t7z", "-m0=Delta:4", "-m1=LZMA2", out("filters-delta.7z"), "src2/rep.txt"], srcRoot);
  run7z(
    [
      "a",
      "-t7z",
      "-m0=BCJ2",
      "-m1=LZMA2",
      "-m2=LZMA2",
      "-m3=LZMA2",
      "-mb0:1",
      "-mb0s1:2",
      "-mb0s2:3",
      out("filters-bcj2.7z"),
      "code.bin"
    ],
    bcj2Root
  );

  run7z(["a", "-t7z", "-pfixture-secret", "-mhe=on", out("encrypted-header.7z"), "src2/一.txt"], srcRoot);
  run7z(["a", "-t7z", "-pfixture-secret", out("encrypted-entries.7z"), "src2/一.txt"], srcRoot);
  run7z(["a", "-t7z", out("ratio-bomb.7z"), "gen/big.txt"], srcRoot);

  // corrupt-crc：翻转签名头 StartHeaderCRC 首字节
  const corrupt = Buffer.from(fs.readFileSync(out("lzma.7z")));
  corrupt[8] ^= 0xff;
  fs.writeFileSync(out("corrupt-crc.7z"), corrupt);

  // truncated：截取固实归档前 60% 字节
  const solid = fs.readFileSync(out("solid-lzma2.7z"));
  fs.writeFileSync(out("truncated.7z"), solid.subarray(0, Math.floor((solid.length * 60) / 100)));
}

const PYTHON_SCRIPT = String.raw`
import io
import os
import sys
import zlib

import py7zr
import pyppmd
from py7zr import FILTER_BZIP2, FILTER_DEFLATE

out_dir, src_dir = sys.argv[1], sys.argv[2]
gen_dir = os.path.join(src_dir, "gen")
os.makedirs(gen_dir, exist_ok=True)

deflate_data = (b"hello deflate 7z world\n" * 300) + bytes(range(256)) * 4
bzip2_data = b"hello bzip2" * 50
with open(os.path.join(gen_dir, "data.txt"), "wb") as f:
    f.write(deflate_data)
with open(os.path.join(gen_dir, "bz.txt"), "wb") as f:
    f.write(bzip2_data)
with open(os.path.join(gen_dir, "empty.txt"), "wb") as f:
    f.write(b"")
with open(os.path.join(gen_dir, "nested.txt"), "wb") as f:
    f.write(b"abc")

# Deflate 编码器：7zr 不支持解码 Deflate，用 py7zr 生成独立夹具
with py7zr.SevenZipFile(os.path.join(out_dir, "deflate.7z"), "w", filters=[{"id": FILTER_DEFLATE}]) as z:
    z.write(os.path.join(gen_dir, "data.txt"), arcname="def/data.txt")

# BZip2 编码器：仅用于验证未知编码器降级
with py7zr.SevenZipFile(os.path.join(out_dir, "unsupported-bzip2.7z"), "w", filters=[{"id": FILTER_BZIP2}]) as z:
    z.write(os.path.join(gen_dir, "bz.txt"), arcname="bz.txt")

# 空归档与空文件/目录条目
with py7zr.SevenZipFile(os.path.join(out_dir, "empty-archive.7z"), "w"):
    pass
with py7zr.SevenZipFile(os.path.join(out_dir, "empty-items.7z"), "w") as z:
    z.write(os.path.join(gen_dir, "empty.txt"), arcname="empty.txt")
    z.write(os.path.join(gen_dir, "nested.txt"), arcname="dir/nested.txt")

# PPMd：py7zr 无 PPMd 编码支持，用 pyppmd 压缩后手工拼 plain header 容器
def num(value):
    if value < 0x80:
        return bytes([value])
    if value < 0x4000:
        return bytes([0x80 | (value >> 8), value & 0xff])
    high = value >> 16
    assert high < 0x20
    return bytes([0xC0 | high, value & 0xff, (value >> 8) & 0xff])

data = ("PPMd 模型压缩测试 abcdefghijklmnopqrstuvwxyz 0123456789\n" * 12).encode("utf-8")
order = 6
mem = 1 << 20
compressed = pyppmd.compress(data, max_order=order, mem_size=mem, variant="H")
name = "ppmd/note.txt"
props = bytes([order]) + mem.to_bytes(4, "little")
folder = b"\x01" + b"\x23" + b"\x03\x04\x01" + num(len(props)) + props
pack_info = b"\x06" + num(0) + num(1) + b"\x09" + num(len(compressed)) + b"\x00"
unpack_info = (
    b"\x07"
    + b"\x0b"
    + num(1)
    + b"\x00"
    + folder
    + b"\x0c"
    + num(len(data))
    + b"\x0a"
    + b"\x01"
    + (zlib.crc32(data) & 0xFFFFFFFF).to_bytes(4, "little")
    + b"\x00"
)
main_streams = b"\x04" + pack_info + unpack_info + b"\x00"
name_payload = b"\x00" + name.encode("utf-16le") + b"\x00\x00"
files_info = b"\x05" + num(1) + b"\x11" + num(len(name_payload)) + name_payload + b"\x00"
header = b"\x01" + main_streams + files_info + b"\x00"
sig_tail = (
    len(compressed).to_bytes(8, "little")
    + len(header).to_bytes(8, "little")
    + (zlib.crc32(header) & 0xFFFFFFFF).to_bytes(4, "little")
)
out = (
    bytes([0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C])
    + b"\x00\x04"
    + (zlib.crc32(sig_tail) & 0xFFFFFFFF).to_bytes(4, "little")
    + sig_tail
    + compressed
    + header
)
with open(os.path.join(out_dir, "ppmd.7z"), "wb") as f:
    f.write(out)
`;

function buildPythonFixtures() {
  const scriptPath = path.join(tmpDir, "build-fixtures.py");
  fs.writeFileSync(scriptPath, PYTHON_SCRIPT, "utf8");
  const [cmd, ...prefix] = python.command;
  const res = spawnSync(cmd, [...prefix, scriptPath, outDir, pySrcDir], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024
  });
  if (res.status !== 0) {
    fail(`Python 夹具生成失败：\n${res.stderr || res.stdout || res.error}`);
  }
}

try {
  buildSevenZipFixtures();
  buildPythonFixtures();

  fs.mkdirSync(fixturesDir, { recursive: true });
  const files = fs.readdirSync(outDir).sort();
  let total = 0;
  for (const name of files) {
    const source = fs.readFileSync(path.join(outDir, name));
    fs.writeFileSync(path.join(fixturesDir, name), source);
    total += source.length;
  }
  const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
  console.log(
    `[gen-fixtures] 已生成 ${files.length} 个夹具，总计 ${total} 字节（${kb(total)}），输出目录：${path.relative(pkgDir, fixturesDir)}`
  );
  if (total > 100 * 1024) {
    console.warn(`[gen-fixtures] 警告：夹具总量超过 100 KB（当前 ${kb(total)}）`);
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
