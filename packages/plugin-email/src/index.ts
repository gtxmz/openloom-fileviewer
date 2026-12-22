import type { OpenLoomFileViewerPlugin } from "@open-loom.com/fileviewer-core";
import type { EmailDoc } from "./model";
import { detectEmail, parseEmail, PLUGIN_FORMATS } from "./parse";
import { createEmailRenderer } from "./render";

export * from "./model";
export { detectEmail, parseEmail, decodeEncodedWords, PLUGIN_FORMATS } from "./parse";
export { createEmailRenderer } from "./render";

/**
 * 邮件插件：EML 邮件只读预览（正文、内嵌图片与附件）
 */
export const emailPlugin: OpenLoomFileViewerPlugin<EmailDoc> = {
  name: "email",
  formats: PLUGIN_FORMATS,
  description: "邮件只读预览：主题/收发件人、正文与附件",
  detect: (buf, hint) => detectEmail(buf, hint),
  parse: (buf, ctx) => parseEmail(buf, ctx),
  createRenderer: (doc, host) => createEmailRenderer(doc, host),
  createWorker(): Worker {
    // 拼接路径避免打包器把 worker.js 当作静态资源重写；运行时解析到与 index.js 同目录的 worker.js
    const workerUrl = new URL("./work" + "er.js", import.meta.url).href;
    // 源码直连开发态（import.meta.url 指向 .ts）由 Vite dev 以 ESM 提供，需要 module worker；
    // 发布产物的 worker.js 是自包含经典脚本，用经典 Worker 覆盖更老浏览器。
    if (/\.tsx?(\?|$)/.test(import.meta.url)) return new Worker(workerUrl, { type: "module" });
    return new Worker(workerUrl);
  }
};

export default emailPlugin;
