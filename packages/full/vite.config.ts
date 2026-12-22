import path from "node:path";
import { defineConfig, type UserConfig } from "vite";
import pkg from "./package.json" with { type: "json" };

const escapeRegex = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const externals = Object.keys(pkg.dependencies ?? {}).map(name => new RegExp("^" + escapeRegex(name) + "($|/)"));

export default defineConfig((): UserConfig => ({
  build: {
    // 语法降级到 ES2017（async/await 原生），与 element 和各插件包保持一致
    target: "es2017",
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    minify: "oxc",
    lib: {
      entry: {
        index: path.resolve(import.meta.dirname, "src/index.ts"),
        all: path.resolve(import.meta.dirname, "src/all.ts")
      },
      formats: ["es"],
      fileName: (_format, entryName) => `${entryName}.js`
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
