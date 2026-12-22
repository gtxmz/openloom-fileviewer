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
  /** 文件名（打开时提供或从 URL 推断，可用于按文件名识别语言等） */
  name?: string;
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

/** 内嵌文件预览请求：容器类插件（如压缩包）把包内文件字节交给宿主按格式匹配插件渲染 */
export interface EmbeddedPreviewOptions {
  /** 预览挂载容器：由调用方提供并负责布局，子预览内容挂载在该容器内 */
  container: HTMLElement;
  /** 内嵌文件字节 */
  data: Uint8Array;
  /** 文件名提示（用于推断扩展名） */
  name?: string;
  /** 显式格式提示（小写扩展名） */
  ext?: string;
  signal?: AbortSignal;
}

export interface EmbeddedPreviewHandle {
  /** 内嵌预览渲染完成后 resolve；失败时 reject OpenLoomFileViewerError */
  readonly result: Promise<void>;
  /** 取消并销毁该子预览，移除其挂载的 DOM */
  destroy(): void;
}

/** 宿主提供的内嵌文件预览服务：按格式匹配插件并渲染到调用方指定的容器 */
export interface EmbeddedPreviewService {
  preview(options: EmbeddedPreviewOptions): EmbeddedPreviewHandle;
}

/** 懒加载插件解析器：注册表未命中时由宿主提供候选插件（如元素按格式动态导入） */
export type PluginResolver = (
  buf: ArrayBuffer,
  hint: DetectHint
) => Promise<OpenLoomFileViewerPlugin<any> | null> | OpenLoomFileViewerPlugin<any> | null;

/** 主线程渲染宿主：由 core 创建并交给插件渲染器 */
export interface RenderHost {
  /** 插件挂载渲染结果的根元素（由 core 创建，尺寸贴合容器） */
  container: HTMLElement;
  assets: AssetStore;
  warn(code: string, message: string, detail?: Record<string, unknown>): void;
  /** 宿主销毁信号：abort 后渲染器应停止异步工作 */
  readonly signal: AbortSignal;
  /** 原始文档字节（只读引用）：容器类插件可按需读取原始数据（如压缩包按条目解压） */
  readonly source?: Uint8Array;
  /** 内嵌文件预览服务：容器类插件把内嵌文件字节交给宿主匹配插件渲染 */
  readonly embedded?: EmbeddedPreviewService;
  /** 与本次解析一致的限额（渲染阶段按需解压等场景复用） */
  readonly limits?: Limits;
  /** 文件名（打开时提供或从 URL 推断，渲染器可用于标题或扩展名推导） */
  readonly name?: string;
  /** 移动端是否显示工具栏（默认 false：隐藏工具栏，多页文件在左下角显示页码） */
  readonly mobileToolbar?: boolean;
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
