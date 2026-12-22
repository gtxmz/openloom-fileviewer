import path from "node:path";
import { defineConfig, type UserConfig } from "vite";

// Worker 入口单独构建为自包含经典脚本（IIFE）：@open-loom.com/fileviewer-core 与 fflate 一并内联，
// 主线程用 new Worker(url) 加载，不依赖 module worker；产物不得出现 import/export。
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
