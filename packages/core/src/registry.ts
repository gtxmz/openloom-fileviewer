import type { DetectHint, OpenLoomFileViewerPlugin } from "./plugin";
import { OpenLoomFileViewerError } from "./errors";

/**
 * 插件注册表：按 detect 权重选择插件（扩展名仅作最低权重兜底）。
 * 格式标识为普通字符串，不设枚举约束。
 */
export class PluginRegistry {
  private readonly plugins: OpenLoomFileViewerPlugin<any>[] = [];

  constructor(plugins: OpenLoomFileViewerPlugin<any>[] = []) {
    for (const plugin of plugins) this.add(plugin);
  }

  add(plugin: OpenLoomFileViewerPlugin<any>): void {
    if (!plugin || typeof plugin.name !== "string" || !plugin.name) {
      throw new TypeError("OpenLoom FileViewer: 无效插件（缺少 name）");
    }
    if (!Array.isArray(plugin.formats) || plugin.formats.length === 0) {
      throw new TypeError(`OpenLoom FileViewer: 插件 ${plugin.name} 缺少 formats`);
    }
    if (typeof plugin.parse !== "function" || typeof plugin.createRenderer !== "function") {
      throw new TypeError(`OpenLoom FileViewer: 插件 ${plugin.name} 必须实现 parse 与 createRenderer`);
    }
    const idx = this.plugins.findIndex(p => p.name === plugin.name);
    if (idx >= 0) this.plugins[idx] = plugin;
    else this.plugins.push(plugin);
  }

  remove(name: string): boolean {
    const idx = this.plugins.findIndex(p => p.name === name);
    if (idx < 0) return false;
    this.plugins.splice(idx, 1);
    return true;
  }

  list(): readonly OpenLoomFileViewerPlugin<any>[] {
    return this.plugins;
  }

  formats(): string[] {
    const set = new Set<string>();
    for (const p of this.plugins) for (const f of p.formats) set.add(f);
    return [...set];
  }

  /** 选择匹配度最高的插件；没有任何插件匹配时抛 UNSUPPORTED_FORMAT */
  resolve(buf: ArrayBuffer, hint: DetectHint = {}): OpenLoomFileViewerPlugin<any> {
    let best: OpenLoomFileViewerPlugin<any> | null = null;
    let bestScore = 0;
    const ext = hint.ext?.toLowerCase();
    for (const plugin of this.plugins) {
      let score = 0;
      if (ext && plugin.formats.some(f => f.toLowerCase() === ext)) score = 1; // 扩展名兜底
      if (typeof plugin.detect === "function") {
        try {
          const detected = plugin.detect(buf, { ...hint, ext });
          if (typeof detected === "number" && detected > score) score = detected;
        } catch {
          // 探测失败不影响其他插件
        }
      }
      if (score > bestScore) {
        bestScore = score;
        best = plugin;
      }
    }
    if (!best) {
      throw new OpenLoomFileViewerError(
        "UNSUPPORTED_FORMAT",
        `不支持的文档格式${ext ? `（.${ext}）` : ""}，可用插件：${this.formats().join(" / ") || "无"}`
      );
    }
    return best;
  }
}
