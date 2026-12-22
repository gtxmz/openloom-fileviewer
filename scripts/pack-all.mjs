#!/usr/bin/env node
/**
 * 按依赖拓扑序构建并打包所有发布包，tgz 统一输出到仓库根目录 `release/`。
 * - 打包前先把所有发布包 `package.json` 的 `version` 同步为根 `package.json` 的 `version`（升级版本只需改根一处）
 * - 仅处理 `packages/*` 下非 private 的包
 * - 依赖关系取 dependencies / peerDependencies / optionalDependencies 中指向工作区包的条目
 * - 不访问网络、不上传任何 registry（本地打包验证）
 *
 * 用法：
 *   node scripts/pack-all.mjs               # 逐包 build + pack
 *   node scripts/pack-all.mjs --skip-build  # 跳过构建，直接 pack 现有 dist
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packagesDir = join(root, "packages");
const releaseDir = join(root, "release");
const skipBuild = process.argv.includes("--skip-build");

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit", shell: process.platform === "win32" });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`命令失败（退出码 ${r.status}）：${cmd} ${args.join(" ")}`);
}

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
  return `${name.replace(/^@/, "").replace("/", "-")}-${version}.tgz`;
}

function syncVersionsToRoot() {
  const rootVersion = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
  if (!rootVersion) throw new Error("根 package.json 缺少 version 字段");
  const changed = [];
  for (const entry of readdirSync(packagesDir)) {
    const pj = join(packagesDir, entry, "package.json");
    if (!existsSync(pj)) continue;
    const json = JSON.parse(readFileSync(pj, "utf8"));
    if (json.private || json.version === rootVersion) continue;
    changed.push(`${json.name}: ${json.version} -> ${rootVersion}`);
    json.version = rootVersion;
    writeFileSync(pj, JSON.stringify(json, null, 2) + "\n");
  }
  if (changed.length > 0) {
    console.log(`子包版本已同步为根 package.json 的版本 ${rootVersion}：`);
    for (const line of changed) console.log(`  - ${line}`);
  } else {
    console.log(`全部子包版本已与根 package.json 一致（${rootVersion}）`);
  }
}

syncVersionsToRoot();
const pkgs = topoSort(readPackages());
if (pkgs.length === 0) {
  console.error("未在 packages/* 下找到可打包的包");
  process.exit(1);
}

mkdirSync(releaseDir, { recursive: true });
for (const f of readdirSync(releaseDir)) {
  if (f.endsWith(".tgz")) rmSync(join(releaseDir, f));
}

const results = [];
for (const pkg of pkgs) {
  console.log(`\n=== ${pkg.name}@${pkg.version} ===`);
  if (!skipBuild) run("pnpm", ["run", "build"], pkg.dir);
  if (!existsSync(join(pkg.dir, "dist"))) {
    throw new Error(`${pkg.name} 缺少 dist 目录，无法打包`);
  }
  run("pnpm", ["pack"], pkg.dir);
  const tgzName = tgzNameOf(pkg.name, pkg.version);
  const from = join(pkg.dir, tgzName);
  const to = join(releaseDir, tgzName);
  if (!existsSync(from)) throw new Error(`${pkg.name} 未产出预期文件 ${tgzName}`);
  renameSync(from, to);
  const buf = readFileSync(to);
  results.push({
    name: pkg.name,
    version: pkg.version,
    file: `release/${tgzName}`,
    bytes: statSync(to).size,
    sha1: createHash("sha1").update(buf).digest("hex")
  });
}

console.log("\n本地打包结果（仅生成本地 tgz，未上传任何 registry）：");
for (const r of results) {
  console.log(`- ${r.name}@${r.version}  ${r.file}  ${r.bytes} 字节  sha1=${r.sha1}`);
}
