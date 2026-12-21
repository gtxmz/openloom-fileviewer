import { resolveLimits, type Limits } from "./options";
import { PluginRegistry } from "./registry";
import { extFromName, readSource, type DocumentSource } from "./io/source";
import { sniffContainer } from "./sniff";
import { runParse } from "./worker/host";
import { createAssetStore, type AssetStore } from "./render/assets";
import { clearElement, setStyles } from "./render/dom";
import { createAbortController } from "./util/abort";
import { OpenLoomFileViewerError, toOpenLoomFileViewerError } from "./errors";
import type { OpenLoomFileViewerPlugin, Renderer, RenderHost, Warning } from "./plugin";

export interface OpenOptions {
  /** 显式指定格式提示（小写扩展名），缺省从文件名推断；插件仍以内容嗅探为准 */
  ext?: string;
  /** 附加文件名提示（用于扩展名兜底） */
  name?: string;
  signal?: AbortSignal;
  /** 仅 URL 字符串输入生效：传给 fetch 的自定义请求参数（method / headers / credentials / body 等）；取消由 signal 控制 */
  request?: RequestInit;
}

export interface Timings {
  read: number;
  parse: number;
  render: number;
  total: number;
}

export interface OpenResult {
  /** 实际识别的格式标识，如 xlsx / xls / pptx / ppt / docx / doc */
  format: string;
  plugin: string;
  timings: Timings;
  warnings: Warning[];
}

export interface ProgressEvent {
  phase: "read" | "parse" | "render";
  ratio?: number;
  label?: string;
}

export interface ViewerEvents {
  progress: ProgressEvent;
  warn: Warning;
  rendered: OpenResult;
  error: OpenLoomFileViewerError;
}

export interface OpenLoomFileViewerOptions {
  container: HTMLElement | string;
  plugins?: OpenLoomFileViewerPlugin<any>[];
  /** 是否使用 Worker 解析（默认 true；无 Worker 环境自动回退主线程） */
  useWorker?: boolean;
  limits?: Partial<Limits>;
}

type AnyHandler = (payload: any) => void;

function now(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
}

function combineSignals(a: AbortSignal, b?: AbortSignal): AbortSignal {
  if (!b) return a;
  const ctrl = createAbortController();
  const onAbort = (): void => ctrl.abort();
  if (a.aborted || b.aborted) ctrl.abort();
  else {
    a.addEventListener("abort", onAbort, { once: true });
    b.addEventListener("abort", onAbort, { once: true });
  }
  return ctrl.signal;
}

/**
 * OpenLoom FileViewer 主入口门面：负责 读取 → 嗅探 → 选插件 → Worker 解析 → 主线程渲染 的完整流程。
 */
export class OpenLoomFileViewer {
  readonly registry: PluginRegistry;
  private readonly container: HTMLElement;
  private readonly limits: Limits;
  private readonly useWorker: boolean;
  private readonly handlers = new Map<keyof ViewerEvents, Set<AnyHandler>>();
  private root: HTMLElement | null = null;
  private renderer: Renderer | null = null;
  private assets: AssetStore = createAssetStore();
  private runSeq = 0;
  private currentAbort: AbortController | null = null;
  private destroyed = false;

  constructor(options: OpenLoomFileViewerOptions) {
    const container =
      typeof options.container === "string"
        ? document.querySelector<HTMLElement>(options.container)
        : options.container;
    if (!container) throw new Error("OpenLoom FileViewer: 找不到容器元素");
    this.container = container;
    this.limits = resolveLimits(options.limits);
    this.useWorker = options.useWorker !== false;
    this.registry = new PluginRegistry(options.plugins ?? []);
  }

  on<K extends keyof ViewerEvents>(type: K, handler: (payload: ViewerEvents[K]) => void): () => void {
    let set = this.handlers.get(type);
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    set.add(handler as AnyHandler);
    return () => this.off(type, handler);
  }

  off<K extends keyof ViewerEvents>(type: K, handler: (payload: ViewerEvents[K]) => void): void {
    this.handlers.get(type)?.delete(handler as AnyHandler);
  }

  private emit<K extends keyof ViewerEvents>(type: K, payload: ViewerEvents[K]): void {
    const set = this.handlers.get(type);
    if (!set) return;
    for (const handler of [...set]) {
      try {
        handler(payload);
      } catch (err) {
        // 监听器异常不影响主流程
        console.error("[OpenLoom FileViewer] 事件处理器异常", err);
      }
    }
  }

  /**
   * 打开并渲染一个文档。重复调用会先取消上一次未完成的操作。
   * 成功时 resolve OpenResult；失败时 reject OpenLoomFileViewerError，并广播 error 事件。
   */
  async open(source: DocumentSource, opts: OpenOptions = {}): Promise<OpenResult> {
    if (this.destroyed) throw new Error("OpenLoom FileViewer 实例已销毁，无法继续打开文档");
    const runId = ++this.runSeq;
    this.currentAbort?.abort();
    const abortCtrl = createAbortController();
    this.currentAbort = abortCtrl;
    const signal = combineSignals(abortCtrl.signal, opts.signal);
    const start = now();
    const warnings: Warning[] = [];
    const ensureCurrent = (): void => {
      if (runId !== this.runSeq || this.destroyed) {
        throw new OpenLoomFileViewerError("ABORTED", "已被新的打开操作取代");
      }
    };

    try {
      this.disposeRenderer();
      ensureCurrent();

      // 1) 读取输入
      this.emit("progress", { phase: "read", ratio: 0 });
      const tRead = now();
      const { buf, name } = await readSource(source, {
        maxBytes: this.limits.maxInputBytes,
        signal,
        name: opts.name,
        request: opts.request,
        onProgress: ratio => {
          if (runId === this.runSeq) this.emit("progress", { phase: "read", ratio });
        }
      });
      const readMs = now() - tRead;
      ensureCurrent();

      // 2) 容器嗅探 + 插件选择
      const sniff = sniffContainer(buf);
      if (sniff.encrypted) {
        throw new OpenLoomFileViewerError("ENCRYPTED", "文件已加密，暂不支持预览加密文档");
      }
      const ext = (opts.ext ?? extFromName(name))?.toLowerCase();
      const plugin = this.registry.resolve(buf, { ext });

      // 3) 解析（Worker 优先，不可用时自动回退主线程）
      this.emit("progress", { phase: "parse", ratio: 0 });
      const tParse = now();
      const doc = await runParse<any>(plugin, buf, {
        format: ext,
        limits: this.limits,
        useWorker: this.useWorker,
        signal,
        onProgress: (ratio, label) => {
          if (runId === this.runSeq) this.emit("progress", { phase: "parse", ratio, label });
        },
        onWarn: w => {
          warnings.push(w);
          if (runId === this.runSeq) this.emit("warn", w);
        }
      });
      const parseMs = now() - tParse;
      ensureCurrent();

      // 4) 主线程渲染
      const tRender = now();
      const root = document.createElement("div");
      root.className = "openloom-fileviewer-root";
      setStyles(root, { position: "relative", width: "100%", height: "100%", minHeight: "0px", boxSizing: "border-box" });
      this.root = root;
      clearElement(this.container);
      this.container.appendChild(root);
      const assets = createAssetStore();
      this.assets = assets;
      const host: RenderHost = {
        container: root,
        assets,
        warn: (code, message, detail) => {
          const w: Warning = { code, message, detail };
          warnings.push(w);
          if (runId === this.runSeq) this.emit("warn", w);
        },
        signal: abortCtrl.signal
      };
      this.emit("progress", { phase: "render", ratio: 0 });
      const renderer = plugin.createRenderer(doc, host);
      this.renderer = renderer;
      try {
        await renderer.render();
      } catch (err) {
        throw err instanceof OpenLoomFileViewerError ? err : toOpenLoomFileViewerError(err, "PARSE_FAILED");
      }
      const renderMs = now() - tRender;
      ensureCurrent();

      const docFormat =
        doc && typeof doc === "object" && typeof (doc as { format?: unknown }).format === "string"
          ? (doc as { format: string }).format
          : undefined;
      const format =
        docFormat ?? (ext && plugin.formats.some(f => f.toLowerCase() === ext) ? ext : plugin.formats[0]);
      const result: OpenResult = {
        format,
        plugin: plugin.name,
        timings: { read: readMs, parse: parseMs, render: renderMs, total: now() - start },
        warnings
      };
      this.emit("progress", { phase: "render", ratio: 1 });
      this.emit("rendered", result);
      return result;
    } catch (err) {
      const e = toOpenLoomFileViewerError(err);
      if (runId === this.runSeq && !this.destroyed) this.emit("error", e);
      throw e;
    }
  }

  private disposeRenderer(): void {
    if (this.renderer) {
      try {
        this.renderer.destroy?.();
      } catch {
        /* ignore */
      }
      this.renderer = null;
    }
    this.assets.revokeAll();
    if (this.root) {
      try {
        this.root.remove();
      } catch {
        /* ignore */
      }
      this.root = null;
    }
  }

  /** 销毁实例：取消进行中的操作、释放渲染器与图片 URL、移除监听 */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.runSeq++;
    this.currentAbort?.abort();
    this.currentAbort = null;
    this.disposeRenderer();
    this.handlers.clear();
  }
}
