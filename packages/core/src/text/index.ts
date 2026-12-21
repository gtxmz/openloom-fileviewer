import type { OpenLoomFileViewerPlugin } from "../plugin";
import { detectTextEncoding } from "./detect";
import { TEXT_EXTENSIONS } from "./language";
import { parseText, type TextDoc } from "./parse";
import { createTextRenderer } from "./render";

/** 文本插件声明的扩展名（同时用于 element 注册与内嵌回退判断） */
export const TEXT_PLUGIN_FORMATS: readonly string[] = TEXT_EXTENSIONS;

export const textPlugin: OpenLoomFileViewerPlugin<TextDoc> = {
  name: "text",
  formats: TEXT_PLUGIN_FORMATS,
  description: "按文本内容识别并预览，支持语法高亮、Markdown 渲染切换、JSON 美化与大文本虚拟滚动",
  detect(buf, hint) {
    try {
      // SVG 等专用后缀交给对应插件，避免文本按内容嗅探抢占
      if (hint && hint.ext && hint.ext.toLowerCase() === "svg") return 0;
      return detectTextEncoding(new Uint8Array(buf)).isText ? 40 : 0;
    } catch {
      return 0;
    }
  },
  parse(buf, ctx) {
    return parseText(buf, ctx);
  },
  createRenderer(doc, host) {
    return createTextRenderer(doc, host);
  }
};
