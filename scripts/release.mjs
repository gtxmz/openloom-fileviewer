#!/usr/bin/env node
/**
 * 发布准备脚本（当前执行边界：只做构建 + 本地打包 + 状态核验，不上传 registry）。
 *
 * 用法：
 *   node scripts/release.mjs             # 等价于 pack-all + delivery-status
 *   node scripts/release.mjs --publish   # 额外执行 npm publish（需设置 FILEVIEWER_ALLOW_PUBLISH=1 确认）
 *
 * --publish 会逐包读取 package.json 的 publishConfig.registry，对 release/*.tgz 执行
 * `npm publish <tgz> --registry <registry>`；未显式确认时直接拒绝。
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scriptsDir = dirname(fileURLToPath(import.meta.url));
const releaseDir = join(root, "release");
const wantPublish = process.argv.includes("--publish");

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit", shell: process.platform === "win32" });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`命令失败（退出码 ${r.status}）：${cmd} ${args.join(" ")}`);
}

run(process.execPath, [join(scriptsDir, "pack-all.mjs")], root);
run(process.execPath, [join(scriptsDir, "delivery-status.mjs")], root);

if (!wantPublish) {
  console.log("\n未指定 --publish：已停留在本地打包阶段，未上传任何 registry。");
  process.exit(0);
}

if (process.env.FILEVIEWER_ALLOW_PUBLISH !== "1") {
  console.error("\n拒绝发布：请显式设置环境变量 FILEVIEWER_ALLOW_PUBLISH=1 以确认上传 registry。");
  process.exit(2);
}

const tgzs = existsSync(releaseDir) ? readdirSync(releaseDir).filter(f => f.endsWith(".tgz")) : [];
if (tgzs.length === 0) {
  console.error("release/ 下没有可发布的 tgz");
  process.exit(1);
}
for (const tgz of tgzs) {
  // 从 package.json 取对应包的 registry（tgz 名遵循 @scope/name → scope-name-version.tgz）
  let registry = "https://registry.npmjs.org/";
  for (const entry of readdirSync(join(root, "packages"))) {
    const pj = join(root, "packages", entry, "package.json");
    if (!existsSync(pj)) continue;
    const json = JSON.parse(readFileSync(pj, "utf8"));
    const prefix = `${json.name.replace(/^@/, "").replace("/", "-")}-${json.version}.tgz`;
    if (prefix === tgz && json.publishConfig?.registry) registry = json.publishConfig.registry;
  }
  console.log(`\n发布 ${tgz} → ${registry}`);
  run("npm", ["publish", join(releaseDir, tgz), "--access", "public", "--registry", registry], root);
}
