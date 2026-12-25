/**
 * OpenLoom FileViewer Web Component：`<openloom-fileviewer>` 自定义元素。
 *
 * 职责：把「读取 → 按格式懒加载对应插件 → 交给 OpenLoom FileViewer 解析渲染」封装成一个标签。
 * - 默认按扩展名或容器结构（ZIP / CFB 条目）只动态导入命中的插件包，其余插件不下载不执行；
 * - 也可通过 `plugins` 属性/字段注入自定义插件对象或带格式声明的懒加载器；
 * - OpenLoom FileViewer 的 progress / warn / rendered / error 事件会转发为元素上的 `openloom-fileviewer-*` CustomEvent。
 */
import {
  CfbReader,
  OpenLoomFileViewer,
  OpenLoomFileViewerError,
  ZipArchive,
  createAbortController,
  createLoadingIndicator,
  extFromName,
  isCfb,
  isZipMagic,
  readSource,
  resolveLimits,
  textPlugin,
  TEXT_PLUGIN_FORMATS,
  toOpenLoomFileViewerError,
  type DetectHint,
  type DocumentSource,
  type Limits,
  type LoadingIndicator,
  type OpenOptions,
  type OpenResult,
  type OpenLoomFileViewerPlugin,
  type ProgressEvent,
  type Warning
} from "@open-loom.com/fileviewer-core";

/** 懒加载器：返回一个已构造好的插件对象（通常内部是一次动态 import） */
export type PluginLoader = () => Promise<OpenLoomFileViewerPlugin<any>>;

/** 带格式声明的懒加载器：扩展名或容器探测命中 formats 时才会调用 load */
export interface PluginLoaderSpec {
  formats: readonly string[];
  load: PluginLoader;
}

/**
 * 可编程注入的插件来源：
 * - 插件对象：立即可用；
 * - 带 formats 的加载器：命中对应格式时懒加载（优先于内置加载器）；
 * - 无格式信息的加载函数：仅在内置与其它加载器都未命中时作为兜底加载。
 */
export type PluginEntry = OpenLoomFileViewerPlugin<any> | PluginLoaderSpec | PluginLoader;

export type OpenLoomFileViewerEventName =
  | "openloom-fileviewer-progress"
  | "openloom-fileviewer-warn"
  | "openloom-fileviewer-rendered"
  | "openloom-fileviewer-error";

export interface OpenLoomFileViewerEventMap {
  "openloom-fileviewer-progress": ProgressEvent;
  "openloom-fileviewer-warn": Warning;
  "openloom-fileviewer-rendered": OpenResult;
  "openloom-fileviewer-error": OpenLoomFileViewerError;
}

export const OPEN_LOOM_FILEVIEWER_TAG = "openloom-fileviewer";

interface BuiltinSpec extends PluginLoaderSpec {
  name: string;
}

/** 内置懒加载器：只有被选中的格式才会真正发起动态 import */
const BUILTIN_SPECS: BuiltinSpec[] = [
  {
    name: "sheet",
    formats: ["xlsx", "xlsb", "xls", "csv", "xlsm", "xltx", "xltm"],
    load: () => import("@open-loom.com/fileviewer-plugin-excel").then(m => m.sheetPlugin)
  },
  {
    name: "slide",
    formats: ["pptx", "ppt", "pptm", "potm", "potx", "ppsx", "pps"],
    load: () => import("@open-loom.com/fileviewer-plugin-ppt").then(m => m.slidePlugin)
  },
  {
    name: "word",
    formats: ["docx", "doc", "rtf", "docm", "dotx", "dotm"],
    load: () => import("@open-loom.com/fileviewer-plugin-word").then(m => m.wordPlugin)
  },
  {
    name: "pdf",
    formats: ["pdf", "ai"],
    load: () => import("@open-loom.com/fileviewer-plugin-pdf").then(m => m.pdfPlugin)
  },
  {
    name: "image",
    formats: [
      "png", "jpg", "jpeg", "jpe", "jfif", "gif", "bmp", "webp", "svg", "ico", "cur",
      "tif", "tiff", "emf", "wmf", "pict", "pct", "avif", "psd", "tga"
    ],
    load: () => import("@open-loom.com/fileviewer-plugin-image").then(m => m.imagePlugin)
  },
  {
    name: "archive",
    formats: ["zip", "rar", "tar", "gz", "tgz", "7z"],
    load: () => import("@open-loom.com/fileviewer-plugin-archive").then(m => m.archivePlugin)
  },
  {
    name: "email",
    formats: ["eml"],
    load: () => import("@open-loom.com/fileviewer-plugin-email").then(m => m.emailPlugin)
  },
  {
    name: "notebook",
    formats: ["ipynb"],
    load: () => import("@open-loom.com/fileviewer-plugin-notebook").then(m => m.notebookPlugin)
  },
  {
    name: "media",
    formats: [
      "mp3", "wav", "ogg", "oga", "opus", "flac", "m4a", "aac", "weba",
      "mp4", "m4v", "webm", "mov", "ogv"
    ],
    load: () => import("@open-loom.com/fileviewer-plugin-media").then(m => m.mediaPlugin)
  },
  {
    name: "ofd",
    formats: ["ofd"],
    load: () => import("@open-loom.com/fileviewer-plugin-ofd").then(m => m.ofdPlugin)
  },
  {
    name: "xps",
    formats: ["xps", "oxps"],
    load: () => import("@open-loom.com/fileviewer-plugin-xps").then(m => m.xpsPlugin)
  },
  {
    name: "sqlite",
    formats: ["sqlite", "sqlite3", "db", "s3db"],
    load: () => import("@open-loom.com/fileviewer-plugin-sqlite").then(m => m.sqlitePlugin)
  },
  {
    name: "odf",
    formats: ["odt", "ods", "odp"],
    load: () => import("@open-loom.com/fileviewer-plugin-odf").then(m => m.odfPlugin)
  },
  {
    name: "epub",
    formats: ["epub"],
    load: () => import("@open-loom.com/fileviewer-plugin-epub").then(m => m.epubPlugin)
  },
  {
    name: "binary",
    formats: ["exe", "dll", "so", "dylib", "wasm", "class", "sys", "ocx", "node"],
    load: () => import("@open-loom.com/fileviewer-plugin-binary").then(m => m.binaryPlugin)
  },
  {
    name: "font",
    formats: ["ttf", "otf", "woff"],
    load: () => import("@open-loom.com/fileviewer-plugin-font").then(m => m.fontPlugin)
  },
  {
    name: "diagram",
    formats: ["drawio", "dio", "xmind", "excalidraw", "bpmn"],
    load: () => import("@open-loom.com/fileviewer-plugin-diagram").then(m => m.diagramPlugin)
  },
  {
    name: "mesh",
    formats: ["obj", "stl", "gltf", "glb"],
    load: () => import("@open-loom.com/fileviewer-plugin-mesh").then(m => m.meshPlugin)
  },
  {
    name: "dicom",
    formats: ["dcm", "dicom"],
    load: () => import("@open-loom.com/fileviewer-plugin-dicom").then(m => m.dicomPlugin)
  },
  {
    name: "visio",
    formats: ["vsdx", "vsdm", "vssx", "vssm", "vstx", "vstm"],
    load: () => import("@open-loom.com/fileviewer-plugin-visio").then(m => m.visioPlugin)
  },
  {
    name: "cad",
    formats: ["dxf", "dwg"],
    load: () => import("@open-loom.com/fileviewer-plugin-cad").then(m => m.cadPlugin)
  },
  {
    name: "text",
    formats: [...TEXT_PLUGIN_FORMATS],
    load: () => Promise.resolve(textPlugin)
  }
];

/** 内置懒加载器覆盖的全部格式扩展名（供外部展示或生成文件选择器的 accept） */
export const BUILTIN_FORMATS: readonly string[] = Array.from(
  new Set(BUILTIN_SPECS.flatMap(spec => spec.formats))
);

interface ResolvedSpec {
  formats: readonly string[];
  load: PluginLoader;
  cacheKey?: object;
}

function isLoaderSpec(entry: PluginEntry): entry is PluginLoaderSpec {
  return typeof entry === "object" && entry !== null && typeof (entry as PluginLoaderSpec).load === "function";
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

/** 读取 ZIP 中指定小写条目名对应的文本内容（大小写不敏感），缺失或失败返回空串 */
function zipEntryText(zip: ZipArchive, lowerName: string): string {
  const entryName = zip.names().find(n => n.replace(/\\/g, "/").toLowerCase() === lowerName);
  if (!entryName) return "";
  try {
    return zip.text(entryName).replace(/^\uFEFF/, "").trim();
  } catch {
    return "";
  }
}

/** ZIP 容器细类探测：ODF / EPUB / OFD / XPS；无法判定返回 null */
function probeZipContainer(zip: ZipArchive): string | null {
  const names = zip.names().map(n => n.replace(/\\/g, "/").toLowerCase());
  const mime = zipEntryText(zip, "mimetype").toLowerCase();
  const odfPrefix = "application/vnd.oasis.opendocument.";
  if (mime.startsWith(odfPrefix)) {
    const sub = mime.slice(odfPrefix.length);
    if (sub.startsWith("spreadsheet")) return "ods";
    if (sub.startsWith("presentation")) return "odp";
    return "odt";
  }
  if (mime === "application/epub+zip") return "epub";
  if (names.includes("ofd.xml") || names.some(n => n.endsWith("/ofd.xml"))) return "ofd";
  let hasRels = false;
  let hasFdseq = false;
  let hasFpage = false;
  let hasNamedFdseq = false;
  for (const n of names) {
    if (n === "_rels/.rels" || n.endsWith("/_rels/.rels")) hasRels = true;
    if (n.endsWith(".fdseq")) hasFdseq = true;
    if (n.endsWith(".fpage")) hasFpage = true;
    if (n === "fixeddocumentsequence.fdseq" || n.endsWith("/fixeddocumentsequence.fdseq")) hasNamedFdseq = true;
  }
  if ((hasRels && (hasFdseq || hasFpage)) || hasNamedFdseq || hasFpage) return "xps";
  if (names.includes("meta-inf/container.xml") && names.some(n => n.endsWith(".opf"))) return "epub";
  return null;
}

function hasAsciiPrefix(bytes: Uint8Array, text: string): boolean {
  if (bytes.length < text.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (bytes[i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * 轻量容器探测：只读 ZIP 条目名 / mimetype / CFB 目录，不解析任何 XML 或数据流。
 * 返回候选格式标识（按优先级）；无法判定时返回空数组。
 */
export function probeContainerFormats(buf: ArrayBuffer): string[] {
  const bytes = new Uint8Array(buf);
  if (isZipMagic(bytes)) {
    try {
      const zip = new ZipArchive(buf);
      const names = zip.names().map(n => n.toLowerCase());
      if (names.includes("word/document.xml")) return ["docx"];
      if (names.includes("xl/workbook.xml")) return ["xlsx"];
      if (names.includes("xl/workbook.bin")) return ["xlsb"];
      if (names.includes("ppt/presentation.xml")) return ["pptx"];
      if (names.includes("visio/document.xml")) return ["vsdx"];
      if (names.some(n => n.startsWith("visio/"))) return ["vsdx"];
      if (names.some(n => n.startsWith("word/"))) return ["docx"];
      if (names.some(n => n.startsWith("xl/"))) return ["xlsx"];
      if (names.some(n => n.startsWith("ppt/"))) return ["pptx"];
      const container = probeZipContainer(zip);
      if (container) return [container];
    } catch {
      return [];
    }
    return ["zip"];
  }
  if (isCfb(bytes)) {
    try {
      const cfb = new CfbReader(buf);
      if (cfb.has("WordDocument")) return ["doc"];
      if (cfb.has("Workbook") || cfb.has("Book")) return ["xls"];
      if (cfb.has("PowerPoint Document")) return ["ppt"];
      if (cfb.has("VisioDocument")) return ["vsd"];
    } catch {
      return [];
    }
    return [];
  }
  // 非 ZIP/CFB 的压缩包魔数：RAR / 7z / GZIP / TAR（ustar 头）
  if (bytes.length >= 7 && bytes[0] === 0x52 && bytes[1] === 0x61 && bytes[2] === 0x72 && bytes[3] === 0x21 && bytes[4] === 0x1a && bytes[5] === 0x07) {
    return ["rar"];
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x37 && bytes[1] === 0x7a && bytes[2] === 0xbc &&
    bytes[3] === 0xaf && bytes[4] === 0x27 && bytes[5] === 0x1c
  ) {
    return ["7z"];
  }
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    return ["gz"];
  }
  if (bytes.length >= 262 && bytes[257] === 0x75 && bytes[258] === 0x73 && bytes[259] === 0x74 && bytes[260] === 0x61 && bytes[261] === 0x72) {
    return ["tar"];
  }
  if (hasAsciiPrefix(bytes, "SQLite format 3\0")) {
    return ["sqlite"];
  }
  return [];
}

export class OpenLoomFileViewerElement extends HTMLElement {
  static get observedAttributes(): string[] {
    return ["src", "name", "format", "no-worker", "mobile-toolbar", "hide-hidden-pages"];
  }

  private _pluginEntries: PluginEntry[] = [];
  private _limits: Partial<Limits> | undefined;
  private viewer: OpenLoomFileViewer | null = null;
  private viewerKey = "";
  private mountEl: HTMLElement | null = null;
  private contentEl: HTMLElement | null = null;
  private loading: LoadingIndicator | null = null;
  private loadingVisible = false;
  /** 已经就绪（用户直接传入或已懒加载完成）的插件，按 name 去重 */
  private installedPlugins = new Map<string, OpenLoomFileViewerPlugin<any>>();
  private specCache = new WeakMap<object, OpenLoomFileViewerPlugin<any>>();
  private fnCache = new WeakMap<PluginLoader, OpenLoomFileViewerPlugin<any>>();
  private openSeq = 0;
  private currentAbort: AbortController | null = null;
  private autoOpenedSrc: string | null = null;

  /* ───────────── 属性反射 ───────────── */

  get src(): string | null {
    return this.getAttribute("src");
  }
  set src(value: string | null) {
    if (value == null) this.removeAttribute("src");
    else this.setAttribute("src", value);
  }

  get name(): string | null {
    return this.getAttribute("name");
  }
  set name(value: string | null) {
    if (value == null) this.removeAttribute("name");
    else this.setAttribute("name", value);
  }

  /** 显式格式提示（等价 OpenOptions.ext），可选；缺省按文件名与容器探测 */
  get format(): string | null {
    return this.getAttribute("format");
  }
  set format(value: string | null) {
    if (value == null) this.removeAttribute("format");
    else this.setAttribute("format", value);
  }

  get noWorker(): boolean {
    return this.hasAttribute("no-worker");
  }
  set noWorker(value: boolean) {
    if (value) this.setAttribute("no-worker", "");
    else this.removeAttribute("no-worker");
  }

  /** 移动端是否显示工具栏（默认 false：隐藏工具栏，多页文件在左下角显示页码） */
  get mobileToolbar(): boolean {
    return this.hasAttribute("mobile-toolbar");
  }
  set mobileToolbar(value: boolean) {
    if (value) this.setAttribute("mobile-toolbar", "");
    else this.removeAttribute("mobile-toolbar");
  }

  /** 是否隐藏文档中标记为隐藏的页面（默认 false：显示全部页面） */
  get hideHiddenPages(): boolean {
    return this.hasAttribute("hide-hidden-pages");
  }
  set hideHiddenPages(value: boolean) {
    if (value) this.setAttribute("hide-hidden-pages", "");
    else this.removeAttribute("hide-hidden-pages");
  }

  /** 注入自定义插件来源；变更后下次 open 会用新的插件集合重建底层查看器 */
  get plugins(): readonly PluginEntry[] {
    return this._pluginEntries;
  }
  set plugins(entries: readonly PluginEntry[]) {
    this._pluginEntries = [...(entries ?? [])];
    this.invalidateViewer(true);
  }

  /** 传递给 OpenLoom FileViewer 的安全限额覆盖项 */
  get limits(): Partial<Limits> | undefined {
    return this._limits;
  }
  set limits(value: Partial<Limits> | undefined) {
    this._limits = value;
    this.invalidateViewer(true);
  }

  /* ───────────── 生命周期 ───────────── */

  connectedCallback(): void {
    if (!this.style.display) this.style.display = "block";
    this.ensureMount();
    const src = this.getAttribute("src");
    if (src && src !== this.autoOpenedSrc) {
      this.autoOpenedSrc = src;
      void this.open(src, this.attributeOpenOptions()).catch(() => {
        // 错误已通过 openloom-fileviewer-error 事件广播
      });
    }
  }

  attributeChangedCallback(attr: string, oldValue: string | null, newValue: string | null): void {
    if (attr === "src") {
      if (!newValue) {
        this.autoOpenedSrc = null;
        return;
      }
      if (this.isConnected && newValue !== this.autoOpenedSrc) {
        this.autoOpenedSrc = newValue;
        void this.open(newValue, this.attributeOpenOptions()).catch(() => {});
      }
    } else if (attr === "no-worker" || attr === "mobile-toolbar" || attr === "hide-hidden-pages") {
      this.invalidateViewer(false);
    }
  }

  /* ───────────── 公开 API ───────────── */

  /**
   * 打开并渲染一个文档：先读取二进制并按格式懒加载所需插件，再交给 OpenLoomFileViewer。
   * 重复调用会取消上一次未完成的操作；成功时触发 `openloom-fileviewer-rendered`，失败时触发 `openloom-fileviewer-error`。
   */
  async open(source: DocumentSource, opts: OpenOptions = {}): Promise<OpenResult> {
    const seq = ++this.openSeq;
    this.currentAbort?.abort();
    const localAbort = createAbortController();
    this.currentAbort = localAbort;
    const signal = combineSignals(localAbort.signal, opts.signal);
    const attr = this.attributeOpenOptions();
    const nameHint = opts.name ?? attr.name;
    const extHint = (opts.ext ?? attr.ext)?.toLowerCase() || undefined;
    const ensureCurrent = (): void => {
      if (seq !== this.openSeq) throw new OpenLoomFileViewerError("ABORTED", "已被新的打开操作取代");
    };
    let delegated = false;
    const showLoading = (label: string): void => {
      if (seq !== this.openSeq) return;
      const mount = this.ensureMount();
      if (!this.loading) this.loading = createLoadingIndicator({ variant: "cover", label });
      else this.loading.setLabel(label);
      mount.appendChild(this.loading.element);
      this.loadingVisible = true;
    };
    const hideLoading = (): void => {
      if (seq !== this.openSeq) return;
      this.loadingVisible = false;
      if (this.loading) {
        this.loading.destroy();
        this.loading = null;
      }
    };
    try {
      showLoading("正在读取…");
      const maxBytes = resolveLimits(this._limits).maxInputBytes;
      const { buf, name } = await readSource(source, { maxBytes, name: nameHint, signal, request: opts.request });
      ensureCurrent();
      showLoading("正在解析…");
      const ext = (extHint ?? extFromName(name))?.toLowerCase();
      await this.loadPluginsFor(buf, ext, signal);
      ensureCurrent();
      const viewer = this.ensureViewer();
      delegated = true;
      const result = await viewer.open(buf, { ...opts, name: name ?? nameHint, ext });
      hideLoading();
      return result;
    } catch (err) {
      hideLoading();
      const e = toOpenLoomFileViewerError(err);
      if (seq === this.openSeq && !delegated && e.code !== "ABORTED") this.emit("openloom-fileviewer-error", e);
      throw e;
    }
  }

  /** 销毁底层查看器并取消进行中的打开操作；已加载插件缓存保留，可再次 open */
  destroy(): void {
    this.openSeq++;
    this.currentAbort?.abort();
    this.currentAbort = null;
    this.loadingVisible = false;
    if (this.loading) {
      this.loading.destroy();
      this.loading = null;
    }
    this.disposeViewer();
    this.autoOpenedSrc = null;
  }

  /* ───────────── 内部实现 ───────────── */

  private attributeOpenOptions(): { name?: string; ext?: string } {
    const name = this.getAttribute("name") ?? undefined;
    const ext = this.getAttribute("format") ?? undefined;
    return { name, ext };
  }

  private ensureMount(): HTMLElement {
    if (!this.mountEl) {
      const mount = document.createElement("div");
      mount.className = "openloom-fileviewer-mount";
      mount.style.position = "relative";
      mount.style.width = "100%";
      mount.style.height = "100%";
      const content = document.createElement("div");
      content.className = "openloom-fileviewer-mount-content";
      content.style.position = "relative";
      content.style.width = "100%";
      content.style.height = "100%";
      content.style.minHeight = "0px";
      content.style.boxSizing = "border-box";
      mount.appendChild(content);
      this.appendChild(mount);
      this.mountEl = mount;
      this.contentEl = content;
    }
    return this.mountEl;
  }

  private ensureContent(): HTMLElement {
    this.ensureMount();
    return this.contentEl!;
  }

  private emit<K extends OpenLoomFileViewerEventName>(type: K, detail: OpenLoomFileViewerEventMap[K]): void {
    this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  }

  private disposeViewer(): void {
    if (this.viewer) {
      try {
        this.viewer.destroy();
      } catch {
        /* ignore */
      }
      this.viewer = null;
    }
    this.viewerKey = "";
  }

  private invalidateViewer(clearInstalled: boolean): void {
    this.disposeViewer();
    if (clearInstalled) {
      // 保留已加载的内置/用户 loader 缓存（缓存与插件名无关），只清掉已安装映射，下次按需重装
      this.installedPlugins.clear();
    }
  }

  private ensureViewer(): OpenLoomFileViewer {
    const plugins = [...this.installedPlugins.values()];
    const useWorker = !this.hasAttribute("no-worker");
    const mobileToolbar = this.mobileToolbar;
    const hideHiddenPages = this.hideHiddenPages;
    const key = `${useWorker ? "worker" : "main"}|${mobileToolbar ? "mobile-toolbar" : "mobile-no-toolbar"}|${hideHiddenPages ? "hide-hidden-pages" : "show-hidden-pages"}|${plugins.map(p => p.name).sort().join(",")}`;
    if (this.viewer && this.viewerKey === key) return this.viewer;
    this.disposeViewer();
    if (plugins.length === 0) {
      throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "没有可用插件，无法打开该文档");
    }
    const viewer = new OpenLoomFileViewer({
      container: this.ensureContent(),
      plugins,
      useWorker,
      mobileToolbar,
      hideHiddenPages,
      limits: this._limits,
      loading: false,
      resolvePlugin: (buf, hint) => this.loadPluginForEmbedded(buf, hint)
    });
    viewer.on("progress", p => {
      this.emit("openloom-fileviewer-progress", p);
      if (this.loadingVisible && this.loading) {
        this.loading.setLabel(p.phase === "read" ? "正在读取…" : p.phase === "parse" ? "正在解析…" : "正在渲染…");
      }
    });
    viewer.on("warn", w => this.emit("openloom-fileviewer-warn", w));
    viewer.on("rendered", r => this.emit("openloom-fileviewer-rendered", r));
    viewer.on("error", e => this.emit("openloom-fileviewer-error", e));
    this.viewer = viewer;
    this.viewerKey = key;
    return viewer;
  }

  private collectSpecs(): ResolvedSpec[] {
    const specs: ResolvedSpec[] = [];
    for (const entry of this._pluginEntries) {
      if (typeof entry === "function") {
        specs.push({ formats: [], load: entry });
      } else if (isLoaderSpec(entry)) {
        specs.push({ formats: entry.formats.map(f => f.toLowerCase()), load: entry.load, cacheKey: entry });
      } else if (entry && typeof entry.name === "string") {
        // 已构造的插件对象直接参与匹配（用户自定义插件优先于内置插件，不触发内置懒加载）
        const ready = entry;
        this.installedPlugins.set(ready.name, ready);
        specs.push({
          formats: ready.formats.map(f => f.toLowerCase()),
          load: async () => ready,
          cacheKey: ready
        });
      }
    }
    for (const builtin of BUILTIN_SPECS) {
      specs.push({ formats: builtin.formats, load: builtin.load, cacheKey: builtin });
    }
    return specs;
  }

  private async loadSpec(spec: ResolvedSpec, format?: string): Promise<OpenLoomFileViewerPlugin<any>> {
    let plugin = spec.cacheKey ? this.specCache.get(spec.cacheKey) : this.fnCache.get(spec.load);
    if (!plugin) {
      try {
        plugin = await spec.load();
      } catch (err) {
        if (err instanceof OpenLoomFileViewerError && err.code === "ABORTED") throw err;
        const label = format ?? spec.formats[0];
        const target = label ? ` .${label} 格式的` : "可用的";
        throw new OpenLoomFileViewerError(
          "UNSUPPORTED_FORMAT",
          `未安装或无法加载${target}预览插件，无法打开该文档`,
          { cause: err }
        );
      }
      if (!plugin || typeof plugin.name !== "string" || typeof plugin.parse !== "function" || typeof plugin.createRenderer !== "function") {
        throw new OpenLoomFileViewerError("PARSE_FAILED", "插件加载器返回了无效的插件对象");
      }
      if (spec.cacheKey) this.specCache.set(spec.cacheKey, plugin);
      else this.fnCache.set(spec.load, plugin);
    }
    this.installedPlugins.set(plugin.name, plugin);
    return plugin;
  }

  /** 内嵌文件预览的懒加载入口：按扩展名或容器结构找到对应插件并加载（用于压缩包内文件等） */
  private async loadPluginForEmbedded(buf: ArrayBuffer, hint: DetectHint): Promise<OpenLoomFileViewerPlugin<any> | null> {
    const specs = this.collectSpecs();
    const format = hint.ext?.toLowerCase();
    let spec: ResolvedSpec | undefined = format ? specs.find(s => s.formats.includes(format)) : undefined;
    let matched = spec ? format : undefined;
    if (!spec) {
      for (const probe of probeContainerFormats(buf)) {
        spec = specs.find(s => s.formats.includes(probe));
        if (spec) {
          matched = probe;
          break;
        }
      }
    }
    if (!spec) return null;
    return this.loadSpec(spec, matched);
  }

  private async loadPluginsFor(buf: ArrayBuffer, ext: string | undefined, signal: AbortSignal): Promise<void> {
    const specs = this.collectSpecs();
    const tried = new Set<ResolvedSpec>();
    const abortIfNeeded = (): void => {
      if (signal.aborted) throw new OpenLoomFileViewerError("ABORTED", "操作已取消");
    };
    const pickForFormat = (format: string | undefined): ResolvedSpec | undefined => {
      if (!format) return undefined;
      return specs.find(s => !tried.has(s) && s.formats.includes(format));
    };
    const load = async (spec: ResolvedSpec, format?: string): Promise<void> => {
      tried.add(spec);
      await this.loadSpec(spec, format);
      abortIfNeeded();
    };

    // 1) 扩展名命中：只加载对应插件包
    const byExt = pickForFormat(ext);
    if (byExt) {
      await load(byExt, ext);
      return;
    }
    // 2) 容器结构探测（ZIP 条目 / CFB 流名）
    for (const format of probeContainerFormats(buf)) {
      const hit = pickForFormat(format);
      if (hit) {
        await load(hit, format);
        return;
      }
    }
    // 3) 兜底：加载剩余候选，由插件自身的 detect 权重决定最终解析者
    let anyNew = false;
    let lastError: unknown;
    for (const spec of specs) {
      if (tried.has(spec)) continue;
      try {
        await load(spec);
        anyNew = true;
      } catch (err) {
        if (err instanceof OpenLoomFileViewerError && err.code === "ABORTED") throw err;
        lastError = err;
      }
    }
    if (!anyNew && this.installedPlugins.size === 0) {
      throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "未安装或无法加载可用的预览插件，无法打开该文档", {
        cause: lastError
      });
    }
  }
}

/** 注册 `<openloom-fileviewer>`（默认标签）或指定的自定义标签名；重复调用幂等，返回元素类 */
export function defineOpenLoomFileViewer(tagName: string = OPEN_LOOM_FILEVIEWER_TAG): typeof OpenLoomFileViewerElement {
  if (typeof customElements === "undefined") return OpenLoomFileViewerElement;
  const existing = customElements.get(tagName);
  if (existing) return existing as typeof OpenLoomFileViewerElement;
  customElements.define(tagName, OpenLoomFileViewerElement);
  return OpenLoomFileViewerElement;
}

declare global {
  interface HTMLElementTagNameMap {
    "openloom-fileviewer": OpenLoomFileViewerElement;
  }
}

// 导入即自动注册默认标签（浏览器环境且尚未注册时）
if (typeof customElements !== "undefined" && !customElements.get(OPEN_LOOM_FILEVIEWER_TAG)) {
  customElements.define(OPEN_LOOM_FILEVIEWER_TAG, OpenLoomFileViewerElement);
}

export default OpenLoomFileViewerElement;
