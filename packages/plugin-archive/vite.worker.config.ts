import path from "node:path";
import { defineConfig, type UserConfig } from "vite";

// Worker 入口单独构建为自包含的经典脚本（IIFE）：@open-loom.com/fileviewer-core、fflate 与
// node-unrar-js 一并内联（wasm 以 base64 形式打入），主线程直接 new Worker(url) 加载。
// 产物不得出现任何 import/export 语句。
export default defineConfig((): UserConfig => ({
  build: {
    target: "es2017",
    outDir: "dist",
    emptyOutDir: false,
    sourcemap: false,
    minify: "oxc",
    lib: {
      entry: path.resolve(import.meta.dirname, "src/worker.ts"),
      formats: ["iife"],
      name: "OpenLoomFileViewerWorker",
      fileName: () => "worker.js"
    },
    rollupOptions: {
      external: () => false,
      output: {
        inlineDynamicImports: true,
        minify: { compress: true, mangle: true, codegen: true },
        comments: { annotation: true, jsdoc: false, legal: false }
      }
    }
  }
}));
