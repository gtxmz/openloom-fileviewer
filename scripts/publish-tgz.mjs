#!/usr/bin/env node
/**
 * 只上传：把 release/ 下已打好的 tgz 发布到各包 publishConfig.registry，不执行重新构建/打包。
 * 调试期会多次 pnpm pack:all，某次产物验证通过后单独上传，避免为上传再跑一遍构建。
 *
 * 用法：
 *   pnpm publish:tgz                        上传 release/*.tgz 全部产物（按依赖拓扑序，core 先行）
 *   pnpm publish:tgz -- <文件|包名> [...]     仅上传指定产物（文件路径 / release 下文件名 / 包名均可）
 *
 * 包名与版本以 tgz 内 package/package.json 为准：仓内 package.json 可能已升版本而该 tgz 尚未重新打包。
 * 凭据由 npm 从 ~/.npmrc 中与 registry 匹配的 _authToken / _auth 读取，脚本本身不保存任何账号信息。
 * 上传失败即停止并保留全部产物，避免已打好的包丢失。
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "fflate";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packagesDir = join(root, "packages");
const releaseDir = join(root, "release");

function readPackages() {
  const out = [];
  for (const entry of readdirSync(packagesDir)) {
    const dir = join(packagesDir, entry);
    const pj = join(dir, "package.json");
    if (!existsSync(pj)) continue;
    const json = JSON.parse(readFileSync(pj, "utf8"));
    if (json.private) continue;
    out.push({
      dir,
      name: json.name,
      version: json.version,
      registry: json.publishConfig?.registry,
      deps: {
        ...json.dependencies,
        ...json.peerDependencies,
        ...json.optionalDependencies
      }
    });
  }
  return out;
}

function topoSort(pkgs) {
  const byName = new Map(pkgs.map(p => [p.name, p]));
  const state = new Map();
  const order = [];
  const visit = (pkg, trail) => {
    const s = state.get(pkg.name) ?? 0;
    if (s === 2) return;
    if (s === 1) throw new Error(`检测到包间循环依赖：${[...trail, pkg.name].join(" -> ")}`);
    state.set(pkg.name, 1);
    for (const dep of Object.keys(pkg.deps)) {
      const target = byName.get(dep);
      if (target) visit(target, [...trail, pkg.name]);
    }
    state.set(pkg.name, 2);
    order.push(pkg);
  };
  for (const pkg of pkgs) visit(pkg, []);
  return order;
}

function tgzNameOf(name, version) {
  return `${name.replace(/^@/, "").replace(/\//g, "-")}-${version}.tgz`;
}

function readTgzManifest(tgzPath) {
  const tar = gunzipSync(readFileSync(tgzPath));
  const decoder = new TextDecoder();
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(b => b === 0)) break;
    const name = decoder.decode(header.subarray(0, 100)).replace(/\0.*$/, "");
    const size = parseInt(decoder.decode(header.subarray(124, 136)).replace(/\0.*$/, "").trim() || "0", 8);
    const dataStart = offset + 512;
    if (name === "package/package.json" || name === "./package/package.json") {
      return JSON.parse(decoder.decode(tar.subarray(dataStart, dataStart + size)));
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  throw new Error(`tgz 内缺少 package/package.json：${tgzPath}`);
}

const workspacePkgs = readPackages();
const orderedPkgs = topoSort(workspacePkgs);
const pkgByName = new Map(orderedPkgs.map((p, idx) => [p.name, { ...p, order: idx }]));
const tarArgs = process.argv.slice(2).filter(arg => arg !== "--");

function resolveTarget(arg) {
  const candidates = [resolve(arg), join(releaseDir, arg), join(root, arg)];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  const pkg = pkgByName.get(arg);
  if (pkg) {
    const expected = join(releaseDir, tgzNameOf(pkg.name, pkg.version));
    if (existsSync(expected)) return expected;
    throw new Error(`release/ 下缺少 ${basename(expected)}，请先执行 pnpm pack:all`);
  }
  throw new Error(`找不到指定的 tgz 或包名：${arg}`);
}

let targets;
if (tarArgs.length > 0) {
  targets = [];
  for (const arg of tarArgs) {
    try {
      targets.push(resolveTarget(arg));
    } catch (err) {
      console.error(err.message);
      process.exit(1);
    }
  }
  targets = [...new Set(targets)];
} else {
  if (!existsSync(releaseDir)) {
    console.error("release/ 目录不存在，请先执行 pnpm pack:all");
    process.exit(1);
  }
  targets = readdirSync(releaseDir)
    .filter(file => file.endsWith(".tgz"))
    .map(file => join(releaseDir, file));
  if (targets.length === 0) {
    console.error("release/ 下没有 tgz，请先执行 pnpm pack:all");
    process.exit(1);
  }
}

const items = [];
for (const tarFile of targets) {
  const manifest = readTgzManifest(tarFile);
  const pkg = pkgByName.get(manifest.name);
  if (!pkg) {
    console.error(`tgz 内包名 ${manifest.name} 不是本仓库 packages/* 的发布包，停止上传：${tarFile}`);
    process.exit(1);
  }
  const registry = manifest.publishConfig?.registry ?? pkg.registry ?? "https://registry.npmjs.org/";
  items.push({ tarFile, manifest, registry, order: pkg.order });
}
items.sort((a, b) => a.order - b.order);

for (const item of items) {
  console.log(`\n待上传：${basename(item.tarFile)}（${item.manifest.name}@${item.manifest.version}）→ ${item.registry}`);
  const r = spawnSync(
    "npm",
    ["publish", item.tarFile, "--access", "public", "--registry", item.registry],
    { cwd: root, stdio: "inherit", shell: process.platform === "win32" }
  );
  if (r.error) throw r.error;
  if (r.status !== 0) {
    console.error(
      `上传失败：若 registry 中已存在 ${item.manifest.name}@${item.manifest.version}，请先升版本并重新 pnpm pack:all 后再上传`
    );
    process.exit(1);
  }
}

// 上传成功后才清理：失败时保留全部产物，避免已打好的包丢失
const keep = new Set(items.map(item => resolve(item.tarFile)));
if (existsSync(releaseDir)) {
  for (const item of items) {
    const prefix = item.manifest.name.replace(/^@/, "").replace(/\//g, "-");
    for (const file of readdirSync(releaseDir)) {
      const full = join(releaseDir, file);
      if (file.startsWith(`${prefix}-`) && file.endsWith(".tgz") && !keep.has(resolve(full))) {
        rmSync(full, { force: true });
        console.log(`已删除旧包 ${file}`);
      }
    }
  }
}

console.log(`\n已上传 ${items.length} 个包：`);
for (const item of items) {
  console.log(`- ${item.manifest.name}@${item.manifest.version} → ${item.registry}`);
}
