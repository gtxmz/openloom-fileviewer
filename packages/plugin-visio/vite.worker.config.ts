import path from "node:path";
import { defineConfig, type UserConfig } from "vite";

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
        minify: { compress: true, mangle: true, codegen: true },
        comments: { annotation: true, jsdoc: false, legal: false }
      }
    }
  }
}));
