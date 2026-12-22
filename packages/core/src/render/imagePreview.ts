/**
 * 通用图片灯箱：双击文档内嵌图片时弹出独立的全屏查看层（可缩放/平移/旋转前原始比例查看）。
 * 只依赖核心解码/栅格化原语，不依赖具体插件；样式类前缀 `.openloom-fileviewer-lightbox`。
 */
import { sniffImageMime } from "./assets";
import { rasterToCanvas } from "./bitmap";
import { decodeTiff } from "./tiff";
import { parseMetafile, parsePict, renderMetafileToCanvas, renderPictToCanvas } from "../metafile";
import { stepWheelZoom } from "./wheelZoom";

const STYLE_ID = "openloom-fileviewer-lightbox-style";
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 20;
const ZOOM_STEP = 1.25;
const MAX_RASTER_PIXELS = 16_000_000;

export interface ImageLightboxBytes {
  data: Uint8Array;
  mime?: string;
  /** 可选：指定 100% 时的显示尺寸（px），缺省按图片自身尺寸 */
  width?: number;
  height?: number;
}

/** 灯箱图片源：原生图片/画布/位图、URL 字符串或图片字节 */
export type ImageLightboxSource = CanvasImageSource | string | ImageLightboxBytes;

export interface ImageLightboxOptions {
  source: ImageLightboxSource;
  title?: string;
  /** 指定 100% 缩放下的显示尺寸（px）；缺省使用图片自身的像素/CSS 尺寸 */
  width?: number;
  height?: number;
  onClose?: () => void;
}

export interface ImageLightboxHandle {
  close(): void;
}

/** 仿射变换后的图片四角顶点（依次为左上、右上、右下、左下） */
export type ImageQuad = ReadonlyArray<readonly [number, number]>;

/** 判断点 (x, y) 是否位于图片四边形内（按平行四边形计算） */
export function pointInQuad(quad: ImageQuad, x: number, y: number): boolean {
  if (!quad || quad.length !== 4) return false;
  const p0 = quad[0];
  const p1 = quad[1];
  const p3 = quad[3];
  const e1x = p1[0] - p0[0];
  const e1y = p1[1] - p0[1];
  const e2x = p3[0] - p0[0];
  const e2y = p3[1] - p0[1];
  const det = e1x * e2y - e1y * e2x;
  if (Math.abs(det) < 1e-9) return false;
  const dx = x - p0[0];
  const dy = y - p0[1];
  const u = (dx * e2y - dy * e2x) / det;
  const v = (e1x * dy - e1y * dx) / det;
  return u >= 0 && u <= 1 && v >= 0 && v <= 1;
}

function clearChildren(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function ensureLightboxStyle(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.openloom-fileviewer-lightbox { position:fixed; left:0; top:0; right:0; bottom:0; z-index:2147483000; display:flex; flex-direction:column; background:rgba(15,20,28,0.88); font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; color:#f2f4f7; }
.openloom-fileviewer-lightbox * { box-sizing:border-box; }
.openloom-fileviewer-lightbox-toolbar { flex:0 0 auto; display:flex; align-items:center; flex-wrap:wrap; padding:8px 12px; background:rgba(22,28,38,0.94); border-bottom:1px solid rgba(255,255,255,0.12); font-size:12px; line-height:1.2; -webkit-user-select:none; user-select:none; }
.openloom-fileviewer-lightbox-toolbar > * { margin:2px 6px 2px 0; }
.openloom-fileviewer-lightbox-title { margin-right:auto; font-size:13px; font-weight:600; color:#f2f4f7; max-width:46vw; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.openloom-fileviewer-lightbox-zoom { min-width:52px; text-align:center; color:#cfd6e4; font-variant-numeric:tabular-nums; }
.openloom-fileviewer-lightbox button { height:28px; min-width:30px; padding:0 10px; border:1px solid rgba(255,255,255,0.24); border-radius:5px; background:rgba(255,255,255,0.08); color:#f2f4f7; font-size:12px; cursor:pointer; -webkit-appearance:none; appearance:none; }
.openloom-fileviewer-lightbox button:hover { background:rgba(255,255,255,0.18); border-color:rgba(255,255,255,0.5); }
.openloom-fileviewer-lightbox-stage { position:relative; flex:1 1 auto; min-height:0; overflow:auto; padding:24px; -webkit-overflow-scrolling:touch; overscroll-behavior:contain; touch-action:pan-x pan-y; }
.openloom-fileviewer-lightbox-content { display:flex; align-items:center; justify-content:center; min-width:100%; min-height:100%; }
.openloom-fileviewer-lightbox-frame { position:relative; flex:0 0 auto; overflow:hidden; background:#fff; box-shadow:0 2px 12px rgba(0,0,0,0.5); }
.openloom-fileviewer-lightbox-media { position:absolute; left:50%; top:50%; display:block; max-width:none; -webkit-user-drag:none; user-select:none; }
.openloom-fileviewer-lightbox-status { min-width:180px; padding:20px 24px; color:#cfd6e4; font-size:13px; text-align:center; }
.openloom-fileviewer-lightbox-status.is-error { color:#ffb4ab; }
@media (max-width: 640px) {
  .openloom-fileviewer-lightbox-toolbar { padding:6px 8px; font-size:13px; }
  .openloom-fileviewer-lightbox button { height:30px; padding:0 9px; font-size:13px; }
  .openloom-fileviewer-lightbox-stage { padding:10px; }
}
@media (pointer: coarse) {
  .openloom-fileviewer-lightbox button { min-height:32px; }
}
`;
  document.head.appendChild(style);
}

interface ResolvedMedia {
  el: HTMLElement;
  width: number;
  height: number;
}

let activeHandle: ImageLightboxHandle | null = null;

/** 打开图片灯箱；同时只保留一个灯箱，再次打开会先关闭旧的 */
export function openImageLightbox(options: ImageLightboxOptions): ImageLightboxHandle {
  if (typeof document === "undefined") return { close: () => {} };
  if (activeHandle) activeHandle.close();
  ensureLightboxStyle();

  let destroyed = false;
  let status: "loading" | "ready" | "error" = "loading";
  let zoomMode: "fit" | number = "fit";
  let baseW = 0;
  let baseH = 0;
  let errorMessage = "";
  let mediaEl: HTMLElement | null = null;
  let pendingImg: HTMLImageElement | null = null;
  let createdUrls: string[] = [];
  let rafId: number | null = null;
  let resizeObserver: ResizeObserver | null = null;

  const root = document.createElement("div");
  root.className = "openloom-fileviewer-lightbox";
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-label", options.title || "图片预览");

  const toolbar = document.createElement("div");
  toolbar.className = "openloom-fileviewer-lightbox-toolbar";

  const titleEl = document.createElement("span");
  titleEl.className = "openloom-fileviewer-lightbox-title";
  titleEl.textContent = options.title || "图片预览";

  const zoomOutBtn = document.createElement("button");
  zoomOutBtn.type = "button";
  zoomOutBtn.textContent = "−";
  zoomOutBtn.setAttribute("aria-label", "缩小");
  zoomOutBtn.addEventListener("click", () => stepZoom(-1));

  const zoomLabel = document.createElement("span");
  zoomLabel.className = "openloom-fileviewer-lightbox-zoom";

  const zoomInBtn = document.createElement("button");
  zoomInBtn.type = "button";
  zoomInBtn.textContent = "+";
  zoomInBtn.setAttribute("aria-label", "放大");
  zoomInBtn.addEventListener("click", () => stepZoom(1));

  const fitBtn = document.createElement("button");
  fitBtn.type = "button";
  fitBtn.textContent = "适应窗口";
  fitBtn.addEventListener("click", () => setZoom("fit"));

  const actualBtn = document.createElement("button");
  actualBtn.type = "button";
  actualBtn.textContent = "1:1";
  actualBtn.setAttribute("aria-label", "原始尺寸 100%");
  actualBtn.addEventListener("click", () => setZoom(1));

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.textContent = "关闭";
  closeBtn.setAttribute("aria-label", "关闭图片预览");
  closeBtn.addEventListener("click", () => close());

  toolbar.append(titleEl, zoomOutBtn, zoomLabel, zoomInBtn, fitBtn, actualBtn, closeBtn);

  const stage = document.createElement("div");
  stage.className = "openloom-fileviewer-lightbox-stage";
  const content = document.createElement("div");
  content.className = "openloom-fileviewer-lightbox-content";
  const frame = document.createElement("div");
  frame.className = "openloom-fileviewer-lightbox-frame";
  content.appendChild(frame);
  stage.appendChild(content);
  root.append(toolbar, stage);
  document.body.appendChild(root);

  function currentZoom(): number {
    return zoomMode === "fit" ? fitZoom() : zoomMode;
  }

  function fitZoom(): number {
    if (!(baseW > 0) || !(baseH > 0)) return 1;
    const aw = stage.clientWidth > 0 ? stage.clientWidth - 48 : 0;
    const ah = stage.clientHeight > 0 ? stage.clientHeight - 48 : 0;
    if (!(aw > 0) || !(ah > 0)) return 1;
    return Math.min(1, Math.max(MIN_ZOOM, Math.min(aw / baseW, ah / baseH)));
  }

  function clampZoom(z: number): number {
    return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
  }

  function showStatus(message: string, isError: boolean): void {
    clearChildren(frame);
    frame.style.width = "auto";
    frame.style.height = "auto";
    const box = document.createElement("div");
    box.className = "openloom-fileviewer-lightbox-status" + (isError ? " is-error" : "");
    box.textContent = message;
    frame.appendChild(box);
  }

  function layout(): void {
    if (destroyed) return;
    if (status === "loading") {
      zoomLabel.textContent = "";
      showStatus("图片加载中…", false);
      return;
    }
    if (status === "error") {
      zoomLabel.textContent = "";
      showStatus(errorMessage || "图片加载失败", true);
      return;
    }
    if (!mediaEl || !(baseW > 0) || !(baseH > 0)) return;
    const zoom = currentZoom();
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    const cssW = Math.max(1, Math.round(baseW * zoom));
    const cssH = Math.max(1, Math.round(baseH * zoom));
    frame.style.width = `${cssW}px`;
    frame.style.height = `${cssH}px`;
    mediaEl.style.width = `${cssW}px`;
    mediaEl.style.height = `${cssH}px`;
  }

  function fail(message: string): void {
    if (destroyed) return;
    status = "error";
    errorMessage = message;
    mediaEl = null;
    layout();
  }

  function setMedia(el: HTMLElement, w: number, h: number): void {
    if (destroyed) return;
    if (options.width && options.width > 0 && options.height && options.height > 0) {
      baseW = options.width;
      baseH = options.height;
    } else {
      baseW = w;
      baseH = h;
    }
    mediaEl = el;
    el.className = "openloom-fileviewer-lightbox-media";
    el.style.position = "absolute";
    el.style.left = "50%";
    el.style.top = "50%";
    el.style.display = "block";
    el.style.maxWidth = "none";
    el.style.transform = "translate(-50%, -50%)";
    clearChildren(frame);
    frame.appendChild(el);
    status = "ready";
    layout();
  }

  function zoomAround(target: number, clientX: number, clientY: number): void {
    const cur = currentZoom();
    const next = clampZoom(target);
    if (!(next > 0) || Math.abs(next - cur) < 0.0005) return;
    const before = frame.getBoundingClientRect();
    const rx = before.width > 0 ? (clientX - before.left) / before.width : 0.5;
    const ry = before.height > 0 ? (clientY - before.top) / before.height : 0.5;
    zoomMode = next;
    layout();
    const after = frame.getBoundingClientRect();
    stage.scrollLeft += after.left + rx * after.width - clientX;
    stage.scrollTop += after.top + ry * after.height - clientY;
  }

  function setZoom(mode: "fit" | number): void {
    if (destroyed || status !== "ready") return;
    zoomMode = mode === "fit" ? "fit" : clampZoom(mode);
    layout();
  }

  function stepZoom(delta: number): void {
    if (destroyed || status !== "ready") return;
    const rect = stage.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    zoomAround(currentZoom() * (delta > 0 ? ZOOM_STEP : 1 / ZOOM_STEP), cx, cy);
  }

  const onWheel = (e: WheelEvent): void => {
    if (destroyed || status !== "ready") return;
    if (e.deltaY === 0) return;
    if (e.cancelable) e.preventDefault();
    if (e.ctrlKey) {
      const next = stepWheelZoom(currentZoom(), e.deltaY < 0 ? 1 : -1, MIN_ZOOM, MAX_ZOOM);
      zoomAround(next, e.clientX, e.clientY);
      return;
    }
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? Math.max(1, stage.clientHeight) : 1;
    const raw = e.deltaY * unit;
    const factor = Math.min(2, Math.max(0.5, Math.exp(-raw * 0.002)));
    zoomAround(currentZoom() * factor, e.clientX, e.clientY);
  };
  stage.addEventListener("wheel", onWheel, { passive: false });

  interface PinchState {
    dist: number;
    zoom: number;
  }
  let pinch: PinchState | null = null;

  function touchDistance(a: Touch, b: Touch): number {
    const dx = a.clientX - b.clientX;
    const dy = a.clientY - b.clientY;
    return Math.sqrt(dx * dx + dy * dy);
  }

  const onTouchStart = (e: TouchEvent): void => {
    if (destroyed || status !== "ready") return;
    if (e.touches.length !== 2) {
      pinch = null;
      return;
    }
    const dist = touchDistance(e.touches[0], e.touches[1]);
    if (!(dist > 0)) return;
    pinch = { dist, zoom: currentZoom() };
    if (e.cancelable) e.preventDefault();
  };

  const onTouchMove = (e: TouchEvent): void => {
    if (destroyed || status !== "ready" || !pinch) return;
    if (e.touches.length < 2) {
      pinch = null;
      return;
    }
    if (e.cancelable) e.preventDefault();
    const a = e.touches[0];
    const b = e.touches[1];
    const dist = touchDistance(a, b);
    if (!(dist > 0)) return;
    zoomAround(pinch.zoom * (dist / pinch.dist), (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
  };

  const onTouchEnd = (e: TouchEvent): void => {
    if (e.touches.length < 2) pinch = null;
  };
  stage.addEventListener("touchstart", onTouchStart, { passive: false });
  stage.addEventListener("touchmove", onTouchMove, { passive: false });
  stage.addEventListener("touchend", onTouchEnd, { passive: true });
  stage.addEventListener("touchcancel", onTouchEnd, { passive: true });

  const onDblClick = (): void => {
    if (destroyed || status !== "ready") return;
    setZoom(zoomMode === "fit" ? 1 : "fit");
  };
  stage.addEventListener("dblclick", onDblClick);

  let downX = 0;
  let downY = 0;
  let downTarget: Node | null = null;
  const onMouseDown = (e: MouseEvent): void => {
    downX = e.clientX;
    downY = e.clientY;
    downTarget = e.target as Node | null;
  };
  const onStageClick = (e: MouseEvent): void => {
    if (destroyed) return;
    const target = e.target as Node | null;
    if (target !== stage && target !== content) {
      downTarget = null;
      return;
    }
    if (downTarget === target && Math.abs(e.clientX - downX) <= 4 && Math.abs(e.clientY - downY) <= 4) {
      close();
    }
    downTarget = null;
  };
  stage.addEventListener("mousedown", onMouseDown);
  stage.addEventListener("click", onStageClick);

  const onKeyDown = (e: KeyboardEvent): void => {
    if (destroyed) return;
    e.stopPropagation();
    if (e.key === "Escape") {
      if (e.cancelable) e.preventDefault();
      close();
      return;
    }
    if (status !== "ready") return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "+" || e.key === "=") {
      if (e.cancelable) e.preventDefault();
      stepZoom(1);
    } else if (e.key === "-" || e.key === "_") {
      if (e.cancelable) e.preventDefault();
      stepZoom(-1);
    } else if (e.key === "0") {
      if (e.cancelable) e.preventDefault();
      setZoom("fit");
    } else if (e.key === "1") {
      if (e.cancelable) e.preventDefault();
      setZoom(1);
    }
  };
  document.addEventListener("keydown", onKeyDown, true);

  const onResize = (): void => {
    if (destroyed) return;
    if (zoomMode === "fit") layout();
  };
  if (typeof window !== "undefined") window.addEventListener("resize", onResize);
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => {
      if (!destroyed && zoomMode === "fit") layout();
    });
    resizeObserver.observe(stage);
  }

  function createBlobUrl(data: Uint8Array, mime: string): string | null {
    try {
      if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function" || typeof Blob === "undefined") {
        return null;
      }
      const url = URL.createObjectURL(new Blob([data as unknown as BlobPart], { type: mime || "application/octet-stream" }));
      createdUrls.push(url);
      return url;
    } catch {
      return null;
    }
  }

  function loadUrl(url: string): Promise<ResolvedMedia | null> {
    return new Promise(resolve => {
      if (destroyed) {
        resolve(null);
        return;
      }
      const img = document.createElement("img");
      img.alt = "";
      img.draggable = false;
      pendingImg = img;
      let settled = false;
      const finish = (res: ResolvedMedia | null): void => {
        if (settled) return;
        settled = true;
        img.onload = null;
        img.onerror = null;
        if (pendingImg === img) pendingImg = null;
        resolve(res);
      };
      img.onload = () => {
        if (destroyed) {
          finish(null);
          return;
        }
        const w = img.naturalWidth || img.width || 0;
        const h = img.naturalHeight || img.height || 0;
        finish({ el: img, width: w, height: h });
      };
      img.onerror = () => finish(null);
      img.src = url;
    });
  }

  function cloneCanvasToImage(src: HTMLCanvasElement): ResolvedMedia | null {
    const cssW = parseFloat(src.style.width) || src.width;
    const cssH = parseFloat(src.style.height) || src.height;
    if (!(cssW > 0) || !(cssH > 0) || !(src.width > 0) || !(src.height > 0)) return null;
    try {
      const out = document.createElement("canvas");
      out.width = src.width;
      out.height = src.height;
      out.style.width = `${cssW}px`;
      out.style.height = `${cssH}px`;
      const ctx = out.getContext("2d");
      if (!ctx || typeof ctx.drawImage !== "function") return null;
      ctx.drawImage(src, 0, 0);
      return { el: out, width: cssW, height: cssH };
    } catch {
      return null;
    }
  }

  function copyDrawable(source: CanvasImageSource): ResolvedMedia | null {
    const anySrc = source as unknown as { width?: unknown; height?: unknown };
    const w = Number(anySrc.width) || 0;
    const h = Number(anySrc.height) || 0;
    if (!(w > 0) || !(h > 0)) return null;
    try {
      const out = document.createElement("canvas");
      out.width = w;
      out.height = h;
      out.style.width = `${w}px`;
      out.style.height = `${h}px`;
      const ctx = out.getContext("2d");
      if (!ctx || typeof ctx.drawImage !== "function") return null;
      ctx.drawImage(source, 0, 0, w, h);
      return { el: out, width: w, height: h };
    } catch {
      return null;
    }
  }

  function rasterScaleFor(area: number): number {
    const dpr =
      typeof window !== "undefined" && window.devicePixelRatio ? Math.min(Math.max(window.devicePixelRatio, 1), 2) : 1;
    let scale = 3;
    const base = Math.max(1, area) * dpr * dpr;
    if (base * scale * scale > MAX_RASTER_PIXELS) {
      scale = Math.max(1, Math.sqrt(MAX_RASTER_PIXELS / base));
    }
    return scale;
  }

  function loadFromBytes(src: ImageLightboxBytes): Promise<ResolvedMedia | null> {
    const data = src.data;
    let mime = (src.mime || sniffImageMime(data) || "").toLowerCase();
    if (mime === "image/x-bmp") mime = "image/bmp";
    if (mime === "image/tiff") {
      try {
        const raster = decodeTiff(data);
        if (!raster) return Promise.resolve(null);
        const canvas = rasterToCanvas(raster);
        if (!canvas) return Promise.resolve(null);
        return Promise.resolve({ el: canvas, width: src.width || raster.width, height: src.height || raster.height });
      } catch {
        return Promise.resolve(null);
      }
    }
    if (mime === "image/x-emf" || mime === "image/x-wmf" || mime === "image/emf" || mime === "image/wmf") {
      try {
        const info = parseMetafile(data);
        if (!info || !(info.width > 0) || !(info.height > 0)) return Promise.resolve(null);
        const canvas = renderMetafileToCanvas(data, info.width, info.height, { scale: rasterScaleFor(info.width * info.height) });
        if (!canvas) return Promise.resolve(null);
        return Promise.resolve({ el: canvas, width: src.width || info.width, height: src.height || info.height });
      } catch {
        return Promise.resolve(null);
      }
    }
    if (mime === "image/x-pict" || mime === "image/pict") {
      try {
        const info = parsePict(data);
        if (!info || !(info.width > 0) || !(info.height > 0)) return Promise.resolve(null);
        const canvas = renderPictToCanvas(data, info.width, info.height, { scale: rasterScaleFor(info.width * info.height) });
        if (!canvas) return Promise.resolve(null);
        return Promise.resolve({ el: canvas, width: src.width || info.width, height: src.height || info.height });
      } catch {
        return Promise.resolve(null);
      }
    }
    const url = createBlobUrl(data, mime);
    if (!url) return Promise.resolve(null);
    return loadUrl(url).then(res => {
      if (!res) return null;
      return {
        el: res.el,
        width: src.width && src.width > 0 ? src.width : res.width,
        height: src.height && src.height > 0 ? src.height : res.height
      };
    });
  }

  function isLightboxBytes(src: ImageLightboxSource): src is ImageLightboxBytes {
    return typeof src === "object" && src !== null && "data" in src;
  }

  async function resolveSource(source: ImageLightboxSource): Promise<ResolvedMedia | null> {
    if (typeof source === "string") return loadUrl(source);
    if (typeof source !== "object" || source === null) return null;
    if (isLightboxBytes(source)) {
      return ArrayBuffer.isView(source.data) ? loadFromBytes(source) : null;
    }
    if (typeof HTMLImageElement !== "undefined" && source instanceof HTMLImageElement) {
      const url = source.currentSrc || source.src;
      if (url) return loadUrl(url);
      const w = source.naturalWidth || source.width || 0;
      const h = source.naturalHeight || source.height || 0;
      if (!(w > 0) || !(h > 0)) return null;
      const clone = source.cloneNode(false) as HTMLImageElement;
      return { el: clone, width: w, height: h };
    }
    if (typeof HTMLCanvasElement !== "undefined" && source instanceof HTMLCanvasElement) {
      const copied = cloneCanvasToImage(source);
      if (copied) return copied;
      try {
        if (typeof source.toDataURL === "function") {
          const url = source.toDataURL("image/png");
          if (url && url.indexOf("data:image/") === 0) return loadUrl(url);
        }
      } catch {
        /* ignore */
      }
      return null;
    }
    return copyDrawable(source);
  }

  function cleanup(): void {
    document.removeEventListener("keydown", onKeyDown, true);
    if (typeof window !== "undefined") window.removeEventListener("resize", onResize);
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    if (rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    stage.removeEventListener("wheel", onWheel);
    stage.removeEventListener("touchstart", onTouchStart);
    stage.removeEventListener("touchmove", onTouchMove);
    stage.removeEventListener("touchend", onTouchEnd);
    stage.removeEventListener("touchcancel", onTouchEnd);
    stage.removeEventListener("dblclick", onDblClick);
    stage.removeEventListener("mousedown", onMouseDown);
    stage.removeEventListener("click", onStageClick);
    if (pendingImg) {
      pendingImg.onload = null;
      pendingImg.onerror = null;
      pendingImg.src = "";
      pendingImg = null;
    }
    for (const url of createdUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        /* ignore */
      }
    }
    createdUrls = [];
    clearChildren(root);
    root.remove();
  }

  function close(): void {
    if (destroyed) return;
    destroyed = true;
    cleanup();
    if (activeHandle === handle) activeHandle = null;
    try {
      if (typeof options.onClose === "function") options.onClose();
    } catch {
      /* ignore */
    }
  }

  const handle: ImageLightboxHandle = { close };
  activeHandle = handle;

  layout();
  void resolveSource(options.source)
    .then(media => {
      if (destroyed) return;
      if (!media || !(media.width > 0) || !(media.height > 0)) {
        fail("图片加载失败：数据可能已损坏，或该格式暂不支持预览");
        return;
      }
      setMedia(media.el, media.width, media.height);
    })
    .catch(() => {
      if (!destroyed) fail("图片加载失败：数据可能已损坏，或该格式暂不支持预览");
    });
  if (typeof requestAnimationFrame === "function") {
    rafId = requestAnimationFrame(() => {
      rafId = null;
      if (!destroyed && zoomMode === "fit") layout();
    });
  }
  return handle;
}
