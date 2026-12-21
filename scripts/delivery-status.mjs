#!/usr/bin/env node
/**
 * 本地交付状态核验（多包遍历版）：
 * - 本地 tgz：release/ 下是否存在、字节数、sha1（与 package.json version 对应）
 * - registry：逐包查询发布仓版本与 dist.shasum，与本地 sha1 比对；查不到时报告「未知」，不视为已上传
 * - 实装：单仓库 workspace 通过源码/链接直连消费，不经 npm 安装
 *
 * 用法：
 *   node scripts/delivery-status.mjs
 *   node scripts/delivery-status.mjs --pkg @open-loom.com/fileviewer-core
 */
import { exec } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packagesDir = join(root, "packages");
const releaseDir = join(root, "release");

const pkgFilterIdx = process.argv.indexOf("--pkg");
const pkgFilter = pkgFilterIdx !== -1 ? process.argv[pkgFilterIdx + 1] : undefined;

function tgzNameOf(name, version) {
  return `${name.replace(/^@/, "").replace(/\//g, "-")}-${version}.tgz`;
}

function npmView(name, version, registry) {
  return new Promise(done => {
    exec(
      `npm view "${name}@${version}" version dist.shasum --json --registry "${registry}"`,
      { encoding: "utf8", timeout: 15000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const message = String(stderr || err.message || "");
          if (/E404|404 Not Found|is not in this registry/i.test(message)) {
            done({ notFound: true });
          } else {
            done({ unknown: true });
          }
          return;
        }
        try {
          const raw = JSON.parse(stdout);
          const first = Array.isArray(raw) ? raw[0] : raw;
          done({ shasum: first?.["dist.shasum"] ?? first?.dist?.shasum ?? "" });
        } catch {
          done({ unknown: true });
        }
      }
    );
  });
}

const rows = [];
for (const entry of readdirSync(packagesDir)) {
  const dir = join(packagesDir, entry);
  const pj = join(dir, "package.json");
  if (!existsSync(pj)) continue;
  const json = JSON.parse(readFileSync(pj, "utf8"));
  if (json.private) continue;
  if (pkgFilter && json.name !== pkgFilter) continue;

  const tgzName = tgzNameOf(json.name, json.version);
  const tgzPath = join(releaseDir, tgzName);
  let tgzState;
  let localSha = "";
  if (existsSync(tgzPath)) {
    const buf = readFileSync(tgzPath);
    localSha = createHash("sha1").update(buf).digest("hex");
    tgzState = `已生成 ${statSync(tgzPath).size} 字节 sha1=${localSha}`;
  } else {
    tgzState = "未生成";
  }
  const registry = json.publishConfig?.registry ?? "https://registry.npmjs.org/";
  rows.push({
    name: json.name,
    version: json.version,
    tgz: tgzState,
    localSha,
    registry,
    registryState: "查询中",
    installed: "workspace 直连（未安装 npm 包）"
  });
}

if (rows.length === 0) {
  console.error(pkgFilter ? `未找到包：${pkgFilter}` : "未找到可报告的发布包");
  process.exit(1);
}

await Promise.all(
  rows.map(async row => {
    const info = await npmView(row.name, row.version, row.registry);
    if (info.notFound) {
      row.registryState = "不存在（未上传）";
    } else if (info.unknown) {
      row.registryState = "未知（无法查询，不能视为已上传）";
    } else if (!info.shasum) {
      row.registryState = "已存在但未取到 dist.shasum";
    } else if (!row.localSha) {
      row.registryState = `已发布（本地缺 tgz，registry sha1=${info.shasum}）`;
    } else if (info.shasum === row.localSha) {
      row.registryState = "已上传（与本地 sha1 一致）";
    } else {
      row.registryState = `已上传（与本地 sha1 不一致，registry sha1=${info.shasum}）`;
    }
  })
);

console.log("| 包 | 版本 | 本地 tgz（release/） | registry | 实装 |");
console.log("|---|---|---|---|---|");
for (const r of rows) {
  console.log(`| ${r.name} | ${r.version} | ${r.tgz} | ${r.registryState} | ${r.installed} |`);
}
