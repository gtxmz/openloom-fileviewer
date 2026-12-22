import type { OpenLoomFileViewerPlugin } from "@open-loom.com/fileviewer-core";
import type { SqliteDoc } from "./model";
import { detectSqlite, parseSqlite, PLUGIN_FORMATS } from "./parse";
import { createSqliteRenderer } from "./render";

export * from "./model";
export { detectSqlite, parseSqlite, PLUGIN_FORMATS } from "./parse";
export { createSqliteRenderer } from "./render";

/**
 * SQLite 插件：SQLite 数据库文件只读浏览
 */
export const sqlitePlugin: OpenLoomFileViewerPlugin<SqliteDoc> = {
  name: "sqlite",
  formats: PLUGIN_FORMATS,
  description: "SQLite 数据库文件只读浏览",
  detect: (buf, hint) => detectSqlite(buf, hint),
  parse: (buf, ctx) => parseSqlite(buf, ctx),
  createRenderer: (doc, host) => createSqliteRenderer(doc, host),
  createWorker(): Worker {
    // 拼接路径避免打包器把 worker.js 当作静态资源重写；运行时解析到与 index.js 同目录的 worker.js
    const workerUrl = new URL("./work" + "er.js", import.meta.url).href;
    // 源码直连开发态（import.meta.url 指向 .ts）由 Vite dev 以 ESM 提供，需要 module worker；
    // 发布产物的 worker.js 是自包含经典脚本，用经典 Worker 覆盖更老浏览器。
    if (/\.tsx?(\?|$)/.test(import.meta.url)) return new Worker(workerUrl, { type: "module" });
    return new Worker(workerUrl);
  }
};

export default sqlitePlugin;
