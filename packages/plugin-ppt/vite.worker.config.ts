import path from "node:path";
import { defineConfig, type UserConfig } from "vite";

// Worker 入口单独构建为自包含的经典脚本（IIFE）：@open-loom.com/fileviewer-core 与 fflate 一并内联，
// 主线程用 new Worker(url) 直接加载，不依赖 module worker（Safari 15+ / Firefox 114+ 才支持）。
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
