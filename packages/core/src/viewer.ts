import { resolveLimits, type Limits } from "./options";
import { PluginRegistry } from "./registry";
import { DEFAULT_RANGE_THRESHOLD_BYTES, extFromName, openSource, type DocumentSource } from "./io/source";
import { sniffContainer } from "./sniff";
import {
  createSparseAssetLoader,
  prepareSparseZip,
  readAllFromRange,
  readSparseIndex
} from "./io/sparse";
import type { ZipSparseData } from "./io/zip";
import { runParse } from "./worker/host";
import { createAssetStore, type AssetStore } from "./render/assets";
import { clearElement, setStyles } from "./render/dom";
import { createLoadingIndicator, type LoadingIndicator } from "./render/loading";
import { ensureMobileChromeStyle, setMobileToolbarMode } from "./render/mobileChrome";
import { createAbortController } from "./util/abort";
import { OpenLoomFileViewerError, toOpenLoomFileViewerError } from "./errors";
import { isProbablyText } from "./text/detect";
import { TEXT_PLUGIN_FORMATS, textPlugin } from "./text/index";
import type {
  DetectHint,
  EmbeddedPreviewHandle,
  EmbeddedPreviewOptions,
  EmbeddedPreviewService,
  OpenLoomFileViewerPlugin,
  PluginResolver,
  Renderer,
  RenderHost,
  Warning
} from "./plugin";

export interface OpenOptions {
  /** 显式指定格式提示（小写扩展名），缺省从文件名推断；插件仍以内容嗅探为准 */
  ext?: string;
  /** 附加文件名提示（用于扩展名兜底） */
  name?: string;
  signal?: AbortSignal;
  /** 仅 URL 字符串输入生效：传给 fetch 的自定义请求参数（method / headers / credentials / body 等）；取消由 signal 控制 */
  request?: RequestInit;
  /** 是否隐藏文档中标记为隐藏的页面（默认沿用构造选项，构造选项缺省为 false：显示全部页面） */
  hideHiddenPages?: boolean;
  /** 覆盖按需读取阈值（字节）；0 表示本次禁用按需读取（整包下载） */
  rangeThresholdBytes?: number;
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
  /** 懒加载插件解析器：已安装插件均不匹配时调用（Web Component 按格式动态导入） */
  resolvePlugin?: PluginResolver;
  /** 打开文档期间是否在容器内显示加载遮罩（默认 true） */
  loading?: boolean;
  /** 移动端是否显示工具栏（默认 false：隐藏工具栏，多页文件在左下角显示页码） */
  mobileToolbar?: boolean;
  /** 是否隐藏文档中标记为隐藏的页面（默认 false：显示全部页面；仅对支持隐藏页的演示文稿格式生效） */
  hideHiddenPages?: boolean;
  /**
   * 大文件按需读取阈值（字节，默认 10MB）：大于该值的 URL/Blob 输入且支持随机访问时，
   * 只读取容器索引与元数据即可开始解析（不下载整包）；设为 0 禁用按需读取
   */
  rangeThresholdBytes?: number;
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
  private readonly mobileToolbar: boolean;
  private readonly hideHiddenPages: boolean;
  private activeHideHiddenPages: boolean;
  private readonly rangeThresholdBytes: number;
  private readonly resolvePlugin?: PluginResolver;
  private readonly handlers = new Map<keyof ViewerEvents, Set<AnyHandler>>();
  private root: HTMLElement | null = null;
  private renderer: Renderer | null = null;
  private assets: AssetStore = createAssetStore();
  private embeddedHandles = new Set<EmbeddedPreviewHandle>();
  private runSeq = 0;
  private currentAbort: AbortController | null = null;
  private destroyed = false;
  private readonly loadingEnabled: boolean;
  private loading: LoadingIndicator | null = null;
  private loadingVisible = false;

  constructor(options: OpenLoomFileViewerOptions) {
    const container =
      typeof options.container === "string"
        ? document.querySelector<HTMLElement>(options.container)
        : options.container;
    if (!container) throw new Error("OpenLoom FileViewer: 找不到容器元素");
    this.container = container;
    this.limits = resolveLimits(options.limits);
    this.useWorker = options.useWorker !== false;
    this.mobileToolbar = options.mobileToolbar === true;
    this.hideHiddenPages = options.hideHiddenPages === true;
    this.activeHideHiddenPages = this.hideHiddenPages;
    this.rangeThresholdBytes = options.rangeThresholdBytes ?? DEFAULT_RANGE_THRESHOLD_BYTES;
    this.resolvePlugin = options.resolvePlugin;
    this.registry = new PluginRegistry(options.plugins ?? []);
    this.loadingEnabled = options.loading !== false;
    if (this.loadingEnabled) {
      const computed = typeof getComputedStyle === "function" ? getComputedStyle(container) : null;
      const position = computed && computed.position ? computed.position : container.style.position;
      if (!position || position === "static") container.style.position = "relative";
    }
  }

  private showLoading(label: string): void {
    if (!this.loadingEnabled) return;
    if (!this.loading) this.loading = createLoadingIndicator({ variant: "cover", label });
    else this.loading.setLabel(label);
    this.container.appendChild(this.loading.element);
    this.loadingVisible = true;
  }

  private updateLoading(label: string): void {
    if (!this.loadingEnabled || !this.loadingVisible || !this.loading) return;
    this.loading.setLabel(label);
    if (!this.loading.element.parentNode) this.container.appendChild(this.loading.element);
  }

  private hideLoading(): void {
    this.loadingVisible = false;
    if (this.loading) {
      this.loading.destroy();
      this.loading = null;
    }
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
    const hideHiddenPages = opts.hideHiddenPages ?? this.hideHiddenPages;
    this.activeHideHiddenPages = hideHiddenPages;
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
      this.showLoading("正在读取…");

      // 1) 读取输入：大文件且源支持随机访问时走稀疏模式（只读目录与元数据，不下载整包）
      this.emit("progress", { phase: "read", ratio: 0 });
      const tRead = now();
      const opened = await openSource(source, {
        maxBytes: this.limits.maxInputBytes,
        signal,
        name: opts.name,
        request: opts.request,
        rangeThresholdBytes: opts.rangeThresholdBytes ?? this.rangeThresholdBytes,
        onProgress: ratio => {
          if (runId === this.runSeq) this.emit("progress", { phase: "read", ratio });
        }
      });
      const name = opened.name;
      const ext = (opts.ext ?? extFromName(name))?.toLowerCase();
      let parseBuf: ArrayBuffer | undefined = opened.buf;
      let plugin: OpenLoomFileViewerPlugin<any> | undefined;
      let sparse: ZipSparseData | undefined;

      if (!parseBuf && opened.range) {
        const range = opened.range;
        try {
          const index = await readSparseIndex(range, opened.head, this.limits, signal);
          ensureCurrent();
          if (index) {
            const headBuf = opened.head.buffer.slice(
              opened.head.byteOffset,
              opened.head.byteOffset + opened.head.byteLength
            ) as ArrayBuffer;
            const candidate = await this.resolvePluginForOpen(headBuf, {
              ext,
              entries: index.entries.map(e => e.name),
              container: index.container
            });
            ensureCurrent();
            if (candidate.sparseContainers?.includes(index.container)) {
              this.updateLoading("正在读取文件目录…");
              sparse = await prepareSparseZip(range, index.entries, this.limits, {
                signal,
                mode: candidate.sparsePrefetch === "none" ? "indexOnly" : "meta",
                onProgress: ratio => {
                  if (runId === this.runSeq) this.emit("progress", { phase: "read", ratio });
                }
              });
              plugin = candidate;
            }
          }
        } catch (err) {
          if (err instanceof OpenLoomFileViewerError && err.code === "ABORTED") throw err;
          ensureCurrent();
          // 稀疏准备失败（非容器、Range 失效、结构异常等）：降级整包读取，由原有流程给出准确结果
          sparse = undefined;
          plugin = undefined;
        }
      }
      ensureCurrent();

      // 2) 整包模式：容器嗅探 + 插件选择
      if (!plugin) {
        if (!parseBuf && opened.range) {
          this.updateLoading("正在读取…");
          parseBuf = await readAllFromRange(opened.range, signal);
          ensureCurrent();
        }
        const fullBuf = parseBuf ?? new ArrayBuffer(0);
        parseBuf = fullBuf;
        const sniff = sniffContainer(fullBuf);
        if (sniff.encrypted) {
          throw new OpenLoomFileViewerError("ENCRYPTED", "文件已加密，暂不支持预览加密文档");
        }
        plugin = await this.resolvePluginForOpen(fullBuf, { ext });
        ensureCurrent();
      }
      const readMs = now() - tRead;

      // 3) 解析（Worker 优先，不可用时自动回退主线程）
      this.updateLoading("正在解析…");
      this.emit("progress", { phase: "parse", ratio: 0 });
      const tParse = now();
      const parseInput = sparse ? new ArrayBuffer(0) : (parseBuf ?? new ArrayBuffer(0));
      const doc = await runParse<any>(plugin, parseInput, {
        format: ext,
        name,
        limits: this.limits,
        useWorker: this.useWorker,
        signal,
        sparse,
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
      this.updateLoading("正在渲染…");
      const tRender = now();
      const root = document.createElement("div");
      root.className = "openloom-fileviewer-root";
      setStyles(root, { position: "relative", width: "100%", height: "100%", minHeight: "0px", boxSizing: "border-box" });
      ensureMobileChromeStyle();
      setMobileToolbarMode(root, this.mobileToolbar);
      this.root = root;
      clearElement(this.container);
      this.container.appendChild(root);
      if (this.loadingVisible && this.loading) this.container.appendChild(this.loading.element);
      const assets = createAssetStore(
        sparse && opened.range
          ? { load: createSparseAssetLoader(opened.range, sparse, this.limits, abortCtrl.signal) }
          : undefined
      );
      this.assets = assets;
      const host: RenderHost = {
        container: root,
        assets,
        warn: (code, message, detail) => {
          const w: Warning = { code, message, detail };
          warnings.push(w);
          if (runId === this.runSeq) this.emit("warn", w);
        },
        signal: abortCtrl.signal,
        source: sparse ? undefined : new Uint8Array(parseBuf ?? new ArrayBuffer(0)),
        embedded: this.createEmbeddedService(),
        limits: this.limits,
        name,
        mobileToolbar: this.mobileToolbar,
        hideHiddenPages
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
      this.hideLoading();

      const docFormat =        doc && typeof doc === "object" && typeof (doc as { format?: unknown }).format === "string"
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
      if (runId === this.runSeq) this.hideLoading();
      if (runId === this.runSeq && !this.destroyed) this.emit("error", e);
      throw e;
    }
  }

  private async resolvePluginForOpen(buf: ArrayBuffer, hint: DetectHint): Promise<OpenLoomFileViewerPlugin<any>> {
    try {
      return this.registry.resolve(buf, hint);
    } catch (err) {
      if (!this.resolvePlugin || !(err instanceof OpenLoomFileViewerError) || err.code !== "UNSUPPORTED_FORMAT") throw err;
      const loaded = await this.resolvePlugin(buf, hint);
      if (!loaded) throw err;
      this.registry.add(loaded);
      return this.registry.resolve(buf, hint);
    }
  }

  private createEmbeddedService(): EmbeddedPreviewService {
    return {
      preview: (options: EmbeddedPreviewOptions) => this.openEmbedded(options)
    };
  }

  /** 在调用方指定容器内预览一个内嵌文件：匹配插件（必要时经懒加载器加载）并用子查看器渲染 */
  private openEmbedded(options: EmbeddedPreviewOptions): EmbeddedPreviewHandle {
    const childContainer = document.createElement("div");
    childContainer.className = "openloom-fileviewer-embedded";
    setStyles(childContainer, {
      position: "relative",
      width: "100%",
      height: "100%",
      minHeight: "0px",
      boxSizing: "border-box"
    });
    options.container.appendChild(childContainer);

    const data = options.data;
    const buf = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
    const ext = (options.ext ?? extFromName(options.name))?.toLowerCase();
    const childAbort = createAbortController();
    const onOptionAbort = (): void => childAbort.abort();
    if (options.signal) {
      if (options.signal.aborted) childAbort.abort();
      else options.signal.addEventListener("abort", onOptionAbort, { once: true });
    }

    let child: OpenLoomFileViewer | null = null;
    let destroyed = false;
    const cleanup = (): void => {
      options.signal?.removeEventListener("abort", onOptionAbort);
      this.embeddedHandles.delete(handle);
      try {
        child?.destroy();
      } catch {
        /* ignore */
      }
      child = null;
      try {
        childContainer.remove();
      } catch {
        /* ignore */
      }
    };

    const result = (async (): Promise<void> => {
      if (childAbort.signal.aborted) throw new OpenLoomFileViewerError("ABORTED", "操作已取消");
      let textFallback = false;
      let openExt = ext;
      try {
        await this.resolvePluginForOpen(buf, { ext });
      } catch (err) {
        if (
          err instanceof OpenLoomFileViewerError &&
          err.code === "UNSUPPORTED_FORMAT" &&
          isProbablyText(new Uint8Array(buf))
        ) {
          textFallback = true;
          // 仅保留文本插件声明的后缀提示；未知后缀交给内容嗅探，svg 等专用后缀不传以免抢占
          if (!ext || TEXT_PLUGIN_FORMATS.indexOf(ext) < 0) openExt = undefined;
        } else {
          throw err;
        }
      }
      if (destroyed || childAbort.signal.aborted) throw new OpenLoomFileViewerError("ABORTED", "操作已取消");
      const viewer = new OpenLoomFileViewer({
        container: childContainer,
        plugins: textFallback ? [textPlugin] : [...this.registry.list()],
        useWorker: this.useWorker,
        mobileToolbar: this.mobileToolbar,
        hideHiddenPages: this.activeHideHiddenPages,
        // 内嵌数据由宿主按已解压字节传入，不再受外层输入大小上限拦截
        limits: { ...this.limits, maxInputBytes: Math.max(this.limits.maxInputBytes, buf.byteLength) },
        resolvePlugin: textFallback ? undefined : this.resolvePlugin
      });
      child = viewer;
      await viewer.open(buf, { ext: openExt, name: options.name, signal: childAbort.signal });
    })();
    // 调用方可能不订阅 result（如预览切换时直接被销毁），避免未处理的 rejection 告警
    result.catch(() => undefined);

    const handle: EmbeddedPreviewHandle = {
      result,
      destroy: () => {
        if (destroyed) return;
        destroyed = true;
        childAbort.abort();
        cleanup();
      }
    };
    this.embeddedHandles.add(handle);
    return handle;
  }

  private destroyEmbeddedHandles(): void {
    for (const handle of [...this.embeddedHandles]) {
      try {
        handle.destroy();
      } catch {
        /* ignore */
      }
    }
    this.embeddedHandles.clear();
  }

  private disposeRenderer(): void {
    this.destroyEmbeddedHandles();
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
    this.hideLoading();
    this.disposeRenderer();
    this.handlers.clear();
  }
}
