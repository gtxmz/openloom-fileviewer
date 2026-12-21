import type { Limits } from "./options";

/** 渲染/解析过程中的非致命提示（降级、忽略未支持元素等） */
export interface Warning {
  code: string;
  message: string;
  detail?: Record<string, unknown>;
}

/** 解析阶段上下文（在 Worker 或主线程回退时使用） */
export interface ParseContext {
  format?: string;
  limits: Limits;
  warn(code: string, message: string, detail?: Record<string, unknown>): void;
  progress(ratio: number | undefined, label?: string): void;
  isAborted(): boolean;
  throwIfAborted(): void;
}

/** 图片等二进制资源的 Blob URL 缓存 */
export interface AssetStore {
  /** 把二进制数据转成可用于 img.src 的 URL；不支持的格式返回 null */
  resolve(data: Uint8Array, mime?: string): string | null;
  revokeAll(): void;
}

/** 主线程渲染宿主：由 core 创建并交给插件渲染器 */
export interface RenderHost {
  /** 插件挂载渲染结果的根元素（由 core 创建，尺寸贴合容器） */
  container: HTMLElement;
  assets: AssetStore;
  warn(code: string, message: string, detail?: Record<string, unknown>): void;
  /** 宿主销毁信号：abort 后渲染器应停止异步工作 */
  readonly signal: AbortSignal;
}

export interface Renderer {
  render(): void | Promise<void>;
  destroy?(): void;
  resize?(width: number, height: number): void;
}

export interface DetectHint {
  /** 来自文件名的小写扩展名（不含点） */
  ext?: string;
}

/**
 * OpenLoom FileViewer 插件接口。
 * - 格式标识为普通字符串，不设联合类型锁死，外部可注册自定义格式插件。
 * - detect 返回匹配权重：0 表示不匹配，越高优先级越高（约定 >= 100 为魔数/结构确认）。
 * - parse 在 Worker 中执行（无 Worker 时主线程回退），结果必须可结构化克隆（纯对象 + TypedArray）。
 * - createRenderer 在主线程执行，消费 parse 的产物。
 */
export interface OpenLoomFileViewerPlugin<TParsed = unknown> {
  readonly name: string;
  readonly formats: readonly string[];
  readonly description?: string;
  detect?(buf: ArrayBuffer, hint: DetectHint): number;
  parse(buf: ArrayBuffer, ctx: ParseContext): Promise<TParsed> | TParsed;
  createRenderer(doc: TParsed, host: RenderHost): Renderer;
  createWorker?(): Worker;
}
