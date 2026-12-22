import path from "node:path";
import { defineConfig, type UserConfig } from "vite";
import pkg from "./package.json" with { type: "json" };

const escapeRegex = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const externals = [
  ...Object.keys(pkg.dependencies ?? {}),
  ...Object.keys(pkg.peerDependencies ?? {})
].map(name => new RegExp("^" + escapeRegex(name) + "($|/)"));

export default defineConfig((): UserConfig => ({
  build: {
    // 语法降级到 ES2017（async/await 原生），配合经典 Worker 与运行时兼容处理，
    // 覆盖 Chrome/Edge 64+、Firefox 63+、Safari 11.1+（移动端同基线，详见 README）
    target: "es2017",
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    minify: "oxc",
    lib: {
      entry: path.resolve(import.meta.dirname, "src/index.ts"),
      formats: ["es"],
      fileName: () => "index.js"
    },
    rollupOptions: {
      external: (id: string) => externals.some(re => re.test(id)),
      output: {
        minify: { compress: true, mangle: true, codegen: true },
        comments: { annotation: true, jsdoc: false, legal: false }
      }
    }
  }
}));
