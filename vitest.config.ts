import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const coreSrc = fileURLToPath(new URL("./packages/core/src/index.ts", import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      // 单测直接指向 core 源码，不依赖是否已构建 dist
      { find: /^@open-loom\.com\/fileviewer-core$/, replacement: coreSrc }
    ]
  },
  test: {
    include: ["packages/*/src/**/*.test.ts", "packages/*/test/**/*.test.ts"],
    environment: "node"
  }
});
