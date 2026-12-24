import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { defineConfig } from "vite";

const resolveFromHere = (p: string): string => fileURLToPath(new URL(p, import.meta.url));

const PLUGIN_WORKERS = [
  "excel", "ppt", "word", "pdf", "image", "archive",
  "email", "notebook", "media", "ofd", "xps", "sqlite",
  "odf", "epub", "binary", "font", "diagram", "mesh", "dicom", "visio", "cad"
] as const;

/**
 * 生产构建：别名直连的是插件源码，打包后各插件的 createWorker() 里 `./worker.js`
 * 会相对打包 chunk（dist/assets/src-*.js）解析，而 assets 下本没有该文件。
 * 这里把每个插件已构建的 dist/worker.js 输出到 assets/worker-<插件>.js，
 * 并把对应插件 chunk 中的 `./worker.js` 改写为 `./worker-<插件>.js`。
 */
function buildWorkerAssets(): Plugin {
  const repoRoot = resolveFromHere("..");
  const workerFile = (name: string): string => path.join(repoRoot, "packages", `plugin-${name}`, "dist", "worker.js");
  return {
    name: "openloom-fileviewer-playground-worker-assets",
    apply: "build",
    buildStart() {
      for (const name of PLUGIN_WORKERS) {
        const file = workerFile(name);
        if (!fs.existsSync(file)) {
          throw new Error(`缺少 ${file}，请先执行 pnpm build（构建各包与 worker）后再构建 playground。`);
        }
      }
    },
    generateBundle(_options, bundle) {
      for (const name of PLUGIN_WORKERS) {
        this.emitFile({
          type: "asset",
          fileName: `assets/worker-${name}.js`,
          source: fs.readFileSync(workerFile(name), "utf8")
        });
      }
      for (const out of Object.values(bundle)) {
        if (out.type !== "chunk") continue;
        const mods = Object.keys(out.modules).map(id => id.replace(/\\/g, "/"));
        const matched = PLUGIN_WORKERS.filter(name => mods.some(id => id.endsWith(`/packages/plugin-${name}/src/index.ts`)));
        if (matched.length === 0) continue;
        if (matched.length > 1) {
          this.warn(`chunk ${out.fileName} 同时包含多个插件入口（${matched.join(", ")}），跳过 worker 路径改写`);
          continue;
        }
        const name = matched[0];
        const re = /(["'`])\.\/worker\.js\1/g;
        if (!re.test(out.code)) {
          this.warn(`chunk ${out.fileName}（plugin-${name}）未找到 ./worker.js 引用，跳过改写`);
          continue;
        }
        out.code = out.code.replace(re, (_m, quote: string) => `${quote}./worker-${name}.js${quote}`);
      }
    }
  };
}

/**
 * 开发态：插件源码通过 alias 直连（未构建 dist），而 createWorker() 在运行时拼接
 * `./worker.js` 的相对地址；把该请求重写到同目录 worker.ts 的 /@fs/ 地址，让 Worker 在 dev 下也能跑。
 */
function devWorkerTs(): Plugin {
  const repoRoot = resolveFromHere("..");
  return {
    name: "openloom-fileviewer-dev-worker-ts",
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const url = req.url;
        if (url) {
          const qIdx = url.indexOf("?");
          const bare = qIdx >= 0 ? url.slice(0, qIdx) : url;
          const qs = qIdx >= 0 ? url.slice(qIdx) : "";
          const m = /^\/packages\/(plugin-[a-z]+)\/src\/worker\.js$/.exec(bare);
          if (m) {
            const abs = path.join(repoRoot, "packages", m[1], "src", "worker.ts").replace(/\\/g, "/");
            req.url = `/@fs/${abs}${qs}`;
          } else if (/\/packages\/plugin-[a-z]+\/src\/worker\.js$/.test(bare)) {
            // alias 直连时 import.meta.url 为 /@fs/<仓库>/packages/plugin-x/src/index.ts，
            // 相对拼接出的 worker.js 请求同样落在 /@fs/ 下，这里改为请求同目录的 worker.ts
            req.url = bare.replace(/worker\.js$/, "worker.ts") + qs;
          }
        }
        next();
      });
    }
  };
}

export default defineConfig({
  base: "./",
  plugins: [devWorkerTs(), buildWorkerAssets()],
  resolve: {
    alias: [
      { find: /^@open-loom\.com\/fileviewer-core$/, replacement: resolveFromHere("../packages/core/src/index.ts") },
      { find: /^@open-loom\.com\/fileviewer-plugin-excel$/, replacement: resolveFromHere("../packages/plugin-excel/src/index.ts") },
      { find: /^@open-loom\.com\/fileviewer-plugin-ppt$/, replacement: resolveFromHere("../packages/plugin-ppt/src/index.ts") },
      { find: /^@open-loom\.com\/fileviewer-plugin-word$/, replacement: resolveFromHere("../packages/plugin-word/src/index.ts") },
      { find: /^@open-loom\.com\/fileviewer-plugin-pdf$/, replacement: resolveFromHere("../packages/plugin-pdf/src/index.ts") },
      { find: /^@open-loom\.com\/fileviewer-plugin-image$/, replacement: resolveFromHere("../packages/plugin-image/src/index.ts") },
      { find: /^@open-loom\.com\/fileviewer-plugin-archive$/, replacement: resolveFromHere("../packages/plugin-archive/src/index.ts") },
      { find: /^@open-loom\.com\/fileviewer-plugin-email$/, replacement: resolveFromHere("../packages/plugin-email/src/index.ts") },
      { find: /^@open-loom\.com\/fileviewer-plugin-notebook$/, replacement: resolveFromHere("../packages/plugin-notebook/src/index.ts") },
      { find: /^@open-loom\.com\/fileviewer-plugin-media$/, replacement: resolveFromHere("../packages/plugin-media/src/index.ts") },
      { find: /^@open-loom\.com\/fileviewer-plugin-ofd$/, replacement: resolveFromHere("../packages/plugin-ofd/src/index.ts") },
      { find: /^@open-loom\.com\/fileviewer-plugin-xps$/, replacement: resolveFromHere("../packages/plugin-xps/src/index.ts") },
      { find: /^@open-loom\.com\/fileviewer-plugin-sqlite$/, replacement: resolveFromHere("../packages/plugin-sqlite/src/index.ts") },
      { find: /^@open-loom\.com\/fileviewer-plugin-odf$/, replacement: resolveFromHere("../packages/plugin-odf/src/index.ts") },
      { find: /^@open-loom\.com\/fileviewer-plugin-epub$/, replacement: resolveFromHere("../packages/plugin-epub/src/index.ts") },
      { find: /^@open-loom\.com\/fileviewer-plugin-binary$/, replacement: resolveFromHere("../packages/plugin-binary/src/index.ts") },
      { find: /^@open-loom\.com\/fileviewer-plugin-font$/, replacement: resolveFromHere("../packages/plugin-font/src/index.ts") },
      { find: /^@open-loom\.com\/fileviewer-plugin-diagram$/, replacement: resolveFromHere("../packages/plugin-diagram/src/index.ts") },
      { find: /^@open-loom\.com\/fileviewer-plugin-mesh$/, replacement: resolveFromHere("../packages/plugin-mesh/src/index.ts") },
      { find: /^@open-loom\.com\/fileviewer-plugin-dicom$/, replacement: resolveFromHere("../packages/plugin-dicom/src/index.ts") },
      { find: /^@open-loom\.com\/fileviewer-plugin-visio$/, replacement: resolveFromHere("../packages/plugin-visio/src/index.ts") },
      { find: /^@open-loom\.com\/fileviewer-plugin-cad$/, replacement: resolveFromHere("../packages/plugin-cad/src/index.ts") },
      { find: /^@open-loom\.com\/fileviewer-element$/, replacement: resolveFromHere("../packages/element/src/index.ts") }
    ]
  },
  build: {
    target: "es2017",
    rollupOptions: {
      input: {
        main: resolveFromHere("./index.html"),
        component: resolveFromHere("./component.html")
      }
    }
  },
  server: {
    host: true,
    port: 5173,
    fs: { allow: [".."] }
  },
  worker: {
    format: "es"
  }
});
