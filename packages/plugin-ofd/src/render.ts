/** OFD 预览渲染器：工具栏翻页/缩放、Canvas 绘制页面对象、异步图像加载与重绘 */
import {
  attachCtrlWheelZoom,
  attachPinchZoom,
  createPageBadge,
  createPagePrewarm,
  createScaledCanvas,
  cssFontFamily,
  paintPath,
  syncZoomSelect,
  zoomAroundContent,
  type PagePrewarm,
  type RenderHost,
  type Renderer
} from "@open-loom.com/fileviewer-core";
import type { OfdDoc, OfdImageItem, OfdItem, OfdPage, OfdPathItem, OfdTextItem } from "./model";

const STYLE_ID = "openloom-fileviewer-ofd-style";
/** 单页画布物理像素总量上限（超出时按比例降低绘制精度并告警） */
const MAX_CANVAS_PIXELS = 24_000_000;
const ZOOM_MIN = 0.25;
const ZOOM_MAX = 4;
/** 缩放预设（与工具栏下拉选项一致） */
const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
const ZOOM_OPTIONS: Array<[string, string]> = [
  ["适应宽度", "fit"],
  ["25%", "0.25"],
  ["50%", "0.5"],
  ["75%", "0.75"],
  ["100%", "1"],
  ["125%", "1.25"],
  ["150%", "1.5"],
  ["200%", "2"],
  ["300%", "3"],
  ["400%", "4"]
];

type Ctx = CanvasRenderingContext2D;

type ImageEntry = { state: "loading" } | { state: "ready"; source: CanvasImageSource } | { state: "error" };

function clearChildren(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function scrollPadding(el: HTMLElement): { x: number; y: number } {
  if (typeof getComputedStyle === "function") {
    try {
      const cs = getComputedStyle(el);
      const l = parseFloat(cs.paddingLeft);
      const r = parseFloat(cs.paddingRight);
      const t = parseFloat(cs.paddingTop);
      const b = parseFloat(cs.paddingBottom);
      const x = (isNaN(l) ? 0 : l) + (isNaN(r) ? 0 : r);
      const y = (isNaN(t) ? 0 : t) + (isNaN(b) ? 0 : b);
      if (x > 0 || y > 0) return { x: x > 0 ? x : 32, y: y > 0 ? y : 32 };
    } catch {
      /* ignore */
    }
  }
  return { x: 32, y: 32 };
}

/** 幂等注入插件样式（同一样式表只创建一次） */
function ensureStyle(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.openloom-fileviewer-ofd { position:relative; display:flex; flex-direction:column; width:100%; height:100%; min-height:0; background:#e9edf2; font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; }
.openloom-fileviewer-ofd-toolbar { flex:0 0 auto; display:flex; align-items:center; flex-wrap:wrap; padding:3px 12px 3px 8px; background:#fff; border-bottom:1px solid #dfe3ea; font-size:12px; line-height:1.2; color:#1c2430; -webkit-user-select:none; user-select:none; }
.openloom-fileviewer-ofd-toolbar > * { margin:3px 8px 3px 0; }
.openloom-fileviewer-ofd-toolbar button { height:28px; padding:0 12px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; cursor:pointer; -webkit-appearance:none; appearance:none; }
.openloom-fileviewer-ofd-toolbar button:hover:not(:disabled) { border-color:#1a6dff; color:#1a6dff; background:#eaf1ff; }
.openloom-fileviewer-ofd-toolbar button:disabled { opacity:0.45; cursor:default; }
.openloom-fileviewer-ofd-toolbar select { height:28px; padding:0 4px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; }
.openloom-fileviewer-ofd-toolbar input { width:52px; height:28px; padding:0 6px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; box-sizing:border-box; }
.openloom-fileviewer-ofd-toolbar input:focus { outline:none; border-color:#1a6dff; }
.openloom-fileviewer-ofd-toolbar input:disabled { opacity:0.45; cursor:default; }
.openloom-fileviewer-ofd-zoom-out, .openloom-fileviewer-ofd-zoom-in { width:28px; padding:0; font-weight:600; }
.openloom-fileviewer-ofd-page { min-width:72px; text-align:center; color:#667085; }
.openloom-fileviewer-ofd-info { margin-left:6px; color:#475467; white-space:nowrap; font-variant-numeric:tabular-nums; }
.openloom-fileviewer-ofd-scroll { position:relative; flex:1 1 auto; min-height:0; overflow:auto; padding:16px; box-sizing:border-box; -webkit-overflow-scrolling:touch; overscroll-behavior:contain; touch-action:pan-x pan-y; }
.openloom-fileviewer-ofd-holder { position:relative; margin:0 auto 16px; background:#fff; box-shadow:0 1px 3px rgba(16,24,40,0.12), 0 6px 18px rgba(16,24,40,0.10); }
.openloom-fileviewer-ofd-holder:last-child { margin-bottom:0; }
.openloom-fileviewer-ofd-holder canvas { display:block; }
.openloom-fileviewer-ofd-empty { display:flex; align-items:center; justify-content:center; height:100%; color:#667085; font-size:13px; }
.openloom-fileviewer-ofd-hint { margin-left:auto; color:#98a2b3; font-size:11px; }
@media (max-width: 640px) {
  .openloom-fileviewer-ofd-toolbar { padding:2px 8px 2px 4px; font-size:13px; }
  .openloom-fileviewer-ofd-toolbar > * { margin:3px 6px 3px 0; }
  .openloom-fileviewer-ofd-toolbar button { height:30px; padding:0 10px; font-size:13px; }
  .openloom-fileviewer-ofd-toolbar select { height:30px; font-size:13px; }
  .openloom-fileviewer-ofd-toolbar input { height:30px; width:44px; font-size:13px; }
  .openloom-fileviewer-ofd-page { min-width:58px; }
  .openloom-fileviewer-ofd-zoom-out, .openloom-fileviewer-ofd-zoom-in { width:30px; padding:0; }
  .openloom-fileviewer-ofd-info { display:none; }
  .openloom-fileviewer-ofd-scroll { padding:8px; }
  .openloom-fileviewer-ofd-holder { margin-bottom:8px; }
  .openloom-fileviewer-ofd-hint { display:none; }
}
@media (pointer: coarse) {
  .openloom-fileviewer-ofd-toolbar button { min-height:32px; }
  .openloom-fileviewer-ofd-toolbar select { min-height:32px; }
  .openloom-fileviewer-ofd-toolbar input { min-height:32px; }
}
`;
  document.head.appendChild(style);
}

function clampZoom(z: number): number {
  if (!(z > 0) || !isFinite(z)) return 1;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
}

function drawPathItem(ctx: Ctx, item: OfdPathItem): void {
  if (!item.cmds || item.cmds.length === 0) return;
  ctx.save();
  try {
    ctx.beginPath();
    paintPath(ctx, item.cmds);
    if (item.fill) {
      ctx.fillStyle = item.fill;
      ctx.fill();
    }
    if (item.stroke) {
      ctx.strokeStyle = item.stroke;
      ctx.lineWidth = Math.max(0.1, item.lineWidth);
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.stroke();
    }
  } catch {
    /* 单个路径异常不影响整页 */
  }
  ctx.restore();
}

function drawTextItem(ctx: Ctx, item: OfdTextItem): void {
  if (!item.text) return;
  ctx.save();
  try {
    const size = item.size > 0 && isFinite(item.size) ? item.size : 12;
    ctx.font = `${size}px ${cssFontFamily(item.font)}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = item.color || "#000000";
    const h = item.h > 0 && isFinite(item.h) ? item.h : size;
    // Boundary 左上角为 x/y，按对象高度垂直居中近似基线；超出框宽时横向压缩适配
    const y = item.y + h / 2;
    if (item.w > 0 && isFinite(item.w)) ctx.fillText(item.text, item.x, y, item.w);
    else ctx.fillText(item.text, item.x, y);
  } catch {
    /* ignore */
  }
  ctx.restore();
}

function drawImageItem(
  ctx: Ctx,
  item: OfdImageItem,
  resolveImage: (id: string) => CanvasImageSource | null
): void {
  if (!(item.w > 0) || !(item.h > 0)) return;
  const source = resolveImage(item.resourceId);
  if (!source) return;
  ctx.save();
  try {
    ctx.drawImage(source, item.x, item.y, item.w, item.h);
  } catch {
    /* ignore */
  }
  ctx.restore();
}

interface PageEl {
  holder: HTMLDivElement;
  canvas: HTMLCanvasElement | null;
  filled: boolean;
  renderedZoom: number;
}

export function createOfdRenderer(doc: OfdDoc, host: RenderHost): Renderer {
  ensureStyle();
  let destroyed = false;
  let built = false;
  let current = 0;
  let zoomMode: "fit" | number = "fit";
  let frameHandle: number | null = null;
  let pinching = false;
  let io: IntersectionObserver | null = null;
  let ro: ResizeObserver | null = null;
  let prewarm: PagePrewarm | null = null;

  const root = document.createElement("div");
  root.className = "openloom-fileviewer-ofd";
  root.style.cssText =
    "position:relative;display:flex;flex-direction:column;width:100%;height:100%;min-height:0;background:#e9edf2;";

  const toolbar = document.createElement("div");
  toolbar.className = "openloom-fileviewer-ofd-toolbar";

  const pageLabel = document.createElement("span");
  pageLabel.className = "openloom-fileviewer-ofd-page";

  const gotoInput = document.createElement("input");
  gotoInput.type = "text";
  gotoInput.inputMode = "numeric";
  gotoInput.className = "openloom-fileviewer-ofd-goto-input";
  gotoInput.placeholder = "页码";
  gotoInput.setAttribute("aria-label", "跳转到页码");
  const gotoBtn = document.createElement("button");
  gotoBtn.type = "button";
  gotoBtn.textContent = "跳转";

  const zoomOutBtn = document.createElement("button");
  zoomOutBtn.type = "button";
  zoomOutBtn.className = "openloom-fileviewer-ofd-zoom-out";
  zoomOutBtn.textContent = "-";
  zoomOutBtn.setAttribute("aria-label", "缩小");
  const zoomSelect = document.createElement("select");
  zoomSelect.setAttribute("aria-label", "缩放比例");
  for (const pair of ZOOM_OPTIONS) {
    const opt = document.createElement("option");
    opt.value = pair[1];
    opt.textContent = pair[0];
    zoomSelect.appendChild(opt);
  }
  zoomSelect.value = "fit";
  const zoomInBtn = document.createElement("button");
  zoomInBtn.type = "button";
  zoomInBtn.className = "openloom-fileviewer-ofd-zoom-in";
  zoomInBtn.textContent = "+";
  zoomInBtn.setAttribute("aria-label", "放大");

  const info = document.createElement("span");
  info.className = "openloom-fileviewer-ofd-info";
  const hint = document.createElement("span");
  hint.className = "openloom-fileviewer-ofd-hint";
  hint.textContent = "← → 翻页 · 连续滚动 · Ctrl+滚轮缩放";

  toolbar.append(pageLabel, gotoInput, gotoBtn, zoomOutBtn, zoomSelect, zoomInBtn, info, hint);

  const scroll = document.createElement("div");
  scroll.className = "openloom-fileviewer-ofd-scroll";
  scroll.style.cssText = "flex:1 1 auto;min-height:0;overflow:auto;box-sizing:border-box;";
  root.append(toolbar, scroll);
  host.container.appendChild(root);
  const pageBadge = createPageBadge(root);

  const pages = doc.pages;
  if (current >= pages.length) current = 0;

  const pageEls: PageEl[] = [];
  const pendingPages = new Set<number>();

  const warned = new Set<string>();
  const warnOnce = (code: string, message: string): void => {
    const k = `${code}|${message}`;
    if (warned.has(k)) return;
    warned.add(k);
    host.warn(code, message);
  };

  const imageEntries = new Map<string, ImageEntry>();
  const pendingImgs: HTMLImageElement[] = [];
  let renderHadPending = false;

  function resolveImage(resourceId: string): CanvasImageSource | null {
    const existing = imageEntries.get(resourceId);
    if (existing) {
      if (existing.state === "loading") renderHadPending = true;
      return existing.state === "ready" ? existing.source : null;
    }
    const asset = doc.resources[resourceId];
    if (!asset) {
      imageEntries.set(resourceId, { state: "error" });
      warnOnce("ofd.image", "缺少图像资源，已跳过该图片");
      return null;
    }
    if (!asset.data) {
      // 稀疏模式延迟资产：按需读取字节后回填并重绘
      if (!asset.lazy || typeof host.assets.load !== "function") {
        imageEntries.set(resourceId, { state: "error" });
        warnOnce("ofd.image", "当前环境不支持按需读取图像资源，已跳过该图片");
        return null;
      }
      imageEntries.set(resourceId, { state: "loading" });
      renderHadPending = true;
      const lazyRef = asset.lazy;
      host.assets
        .load(lazyRef)
        .then(bytes => {
          if (destroyed || host.signal.aborted) return;
          asset.data = bytes;
          if (!asset.mime || asset.mime === "application/octet-stream") {
            if (lazyRef.mime) asset.mime = lazyRef.mime;
          }
          imageEntries.delete(resourceId);
          scheduleRepaint();
        })
        .catch(() => {
          if (destroyed) return;
          imageEntries.set(resourceId, { state: "error" });
          warnOnce("ofd.image", "图像资源读取失败，已跳过该图片");
          scheduleRepaint();
        });
      return null;
    }
    const url = host.assets.resolve(
      asset.data,
      asset.mime === "application/octet-stream" ? undefined : asset.mime
    );
    if (!url) {
      imageEntries.set(resourceId, { state: "error" });
      warnOnce("ofd.image", "当前环境无法创建图像地址，图片已跳过");
      return null;
    }
    imageEntries.set(resourceId, { state: "loading" });
    renderHadPending = true;
    const img = document.createElement("img");
    img.alt = "";
    img.decoding = "async";
    pendingImgs.push(img);
    img.onload = () => {
      const idx = pendingImgs.indexOf(img);
      if (idx >= 0) pendingImgs.splice(idx, 1);
      if (destroyed || host.signal.aborted) return;
      imageEntries.set(resourceId, { state: "ready", source: img });
      scheduleRepaint();
    };
    img.onerror = () => {
      const idx = pendingImgs.indexOf(img);
      if (idx >= 0) pendingImgs.splice(idx, 1);
      if (destroyed) return;
      imageEntries.set(resourceId, { state: "error" });
      warnOnce("ofd.image", "图像解码失败，已跳过该图片");
      scheduleRepaint();
    };
    img.src = url;
    return null;
  }

  function updateInfo(): void {
    if (pages.length === 0) {
      info.textContent = "OFD";
      return;
    }
    const page = pages[current];
    const zoom = currentZoom();
    info.textContent = `${Math.round(page.width)} × ${Math.round(page.height)} px · ${Math.round(zoom * 100)}%`;
  }

  function updateToolbar(): void {
    const has = pages.length > 0;
    pageLabel.textContent = has ? `第 ${current + 1} / ${pages.length} 页` : "无页面";
    pageBadge.update(current, pages.length);
    gotoInput.disabled = pages.length <= 1;
    gotoBtn.disabled = pages.length <= 1;
    zoomSelect.disabled = !has;
    zoomOutBtn.disabled = !has;
    zoomInBtn.disabled = !has;
    updateInfo();
  }

  function canvasScaleFor(w: number, h: number): number {
    const dpr =
      typeof window !== "undefined" && window.devicePixelRatio ? Math.min(Math.max(window.devicePixelRatio, 1), 2) : 1;
    const pixels = w * h;
    if (!(pixels > 0)) return dpr;
    return Math.max(0.05, Math.min(dpr, Math.sqrt(MAX_CANVAS_PIXELS / pixels)));
  }

  function currentZoom(): number {
    if (zoomMode !== "fit") return clampZoom(zoomMode);
    let maxW = 0;
    for (const p of pages) {
      if (p.width > maxW) maxW = p.width;
    }
    if (!(maxW > 0)) return 1;
    const pad = scrollPadding(scroll);
    const availW = scroll.clientWidth > 0 ? scroll.clientWidth - pad.x : 0;
    if (!(availW > 0)) return 1;
    return clampZoom(availW / maxW);
  }

  function applyZoom(): void {
    const zoom = currentZoom();
    for (let i = 0; i < pageEls.length; i++) {
      const page = pages[i];
      const pe = pageEls[i];
      if (!page || !pe) continue;
      const cssW = Math.max(1, Math.round(page.width * zoom));
      const cssH = Math.max(1, Math.round(page.height * zoom));
      pe.holder.style.width = `${cssW}px`;
      pe.holder.style.height = `${cssH}px`;
      if (pe.canvas) {
        pe.canvas.style.width = `${cssW}px`;
        pe.canvas.style.height = `${cssH}px`;
      }
    }
    updateInfo();
  }

  function renderPage(index: number): void {
    if (destroyed || host.signal.aborted) return;
    const page = pages[index];
    const pe = pageEls[index];
    if (!page || !pe) return;
    const zoom = currentZoom();
    const cssW = Math.max(1, Math.round(page.width * zoom));
    const cssH = Math.max(1, Math.round(page.height * zoom));
    const dpr =
      typeof window !== "undefined" && window.devicePixelRatio ? Math.min(Math.max(window.devicePixelRatio, 1), 2) : 1;
    const scale = canvasScaleFor(cssW, cssH);
    if (scale < dpr - 1e-6) {
      warnOnce("ofd.canvas", "页面画布像素超过上限，已降低绘制精度");
    }
    pe.holder.style.width = `${cssW}px`;
    pe.holder.style.height = `${cssH}px`;
    let ctx: Ctx;
    if (!pe.canvas) {
      const scaled = createScaledCanvas(cssW, cssH, { scale });
      pe.canvas = scaled.canvas;
      pe.holder.appendChild(scaled.canvas);
      pe.canvas.style.width = `${cssW}px`;
      pe.canvas.style.height = `${cssH}px`;
      ctx = scaled.ctx;
    } else {
      pe.canvas.width = Math.max(1, Math.round(cssW * scale));
      pe.canvas.height = Math.max(1, Math.round(cssH * scale));
      pe.canvas.style.width = `${cssW}px`;
      pe.canvas.style.height = `${cssH}px`;
      const next = pe.canvas.getContext("2d") as Ctx | null;
      if (!next) return;
      if (typeof next.setTransform === "function") next.setTransform(scale, 0, 0, scale, 0, 0);
      ctx = next;
    }
    renderHadPending = false;
    ctx.save();
    try {
      const sx = cssW / Math.max(1e-6, page.width);
      const sy = cssH / Math.max(1e-6, page.height);
      ctx.scale(sx, sy);
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, page.width, page.height);
      for (const item of page.items) {
        if (destroyed || host.signal.aborted) break;
        if (item.kind === "path") drawPathItem(ctx, item);
        else if (item.kind === "text") drawTextItem(ctx, item);
        else drawImageItem(ctx, item, resolveImage);
      }
    } catch {
      warnOnce("ofd.page", "页面渲染失败，已显示空白页");
    }
    ctx.restore();
    pe.filled = true;
    pe.renderedZoom = zoom;
    if (renderHadPending) pendingPages.add(index);
    else pendingPages.delete(index);
    updateInfo();
  }

  function repaintStale(): void {
    if (destroyed || host.signal.aborted || pinching) return;
    const zoom = currentZoom();
    for (let i = 0; i < pageEls.length; i++) {
      const pe = pageEls[i];
      if (!pe || !pe.filled) continue;
      if (Math.abs(pe.renderedZoom - zoom) > 1e-6 || pendingPages.has(i)) {
        renderPage(i);
      }
    }
    updateInfo();
  }

  function scheduleRepaint(): void {
    if (frameHandle !== null || destroyed || host.signal.aborted || pinching) return;
    if (typeof requestAnimationFrame === "function") {
      frameHandle = requestAnimationFrame(() => {
        frameHandle = null;
        repaintStale();
      });
    } else {
      repaintStale();
    }
  }

  function go(delta: number): void {
    if (pages.length === 0) return;
    goTo(current + delta);
  }

  function goTo(index: number): void {
    if (pages.length === 0) return;
    const next = Math.max(0, Math.min(pages.length - 1, Math.trunc(index)));
    if (next === current) {
      updateToolbar();
      return;
    }
    current = next;
    updateToolbar();
    const pe = pageEls[next];
    if (pe) {
      if (!pe.filled) renderPage(next);
      let padTop = 0;
      if (typeof getComputedStyle === "function") {
        try {
          const v = parseFloat(getComputedStyle(scroll).paddingTop);
          if (!isNaN(v)) padTop = v;
        } catch {
          /* ignore */
        }
      }
      scroll.scrollTop = Math.max(0, pe.holder.offsetTop - padTop);
      scroll.scrollLeft = 0;
    }
    prewarm?.notify();
  }

  function updateCurrentPageFromScroll(): void {
    if (destroyed || pages.length <= 1) return;
    let hasGeometry = false;
    for (const pe of pageEls) {
      if (pe.holder.offsetTop > 0 || pe.holder.offsetHeight > 0) {
        hasGeometry = true;
        break;
      }
    }
    if (!hasGeometry) return;
    const probe = scroll.scrollTop + Math.max(1, scroll.clientHeight * 0.35);
    let found = 0;
    for (let i = 0; i < pageEls.length; i++) {
      if (pageEls[i].holder.offsetTop <= probe) found = i;
      else break;
    }
    if (found !== current) {
      current = found;
      updateToolbar();
    }
    prewarm?.notify();
  }

  function commitGoto(): void {
    const raw = gotoInput.value.trim();
    if (!raw || pages.length === 0) return;
    const n = Number(raw);
    if (!isFinite(n)) {
      gotoInput.value = "";
      return;
    }
    goTo(Math.round(n) - 1);
    gotoInput.value = "";
  }

  function setZoom(z: number): void {
    zoomMode = clampZoom(z);
    syncZoomSelect(zoomSelect, zoomMode);
    applyZoom();
    repaintStale();
  }

  function stepZoom(delta: number): void {
    if (pages.length === 0) return;
    const cur = currentZoom();
    let next: number;
    if (delta > 0) {
      next = ZOOM_MAX;
      for (const z of ZOOM_STEPS) {
        if (z > cur + 1e-4) {
          next = z;
          break;
        }
      }
    } else {
      next = ZOOM_MIN;
      for (let k = ZOOM_STEPS.length - 1; k >= 0; k--) {
        if (ZOOM_STEPS[k] < cur - 1e-4) {
          next = ZOOM_STEPS[k];
          break;
        }
      }
    }
    setZoom(next);
  }

  function pageHolderAt(clientX: number, clientY: number): HTMLElement | null {
    for (const pe of pageEls) {
      const rect = pe.holder.getBoundingClientRect();
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
        return pe.holder;
      }
    }
    return null;
  }

  const onGotoKey = (e: KeyboardEvent): void => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitGoto();
    }
  };
  const onGotoClick = (): void => {
    commitGoto();
  };
  const onZoomOut = (): void => {
    stepZoom(-1);
  };
  const onZoomIn = (): void => {
    stepZoom(1);
  };
  const onZoomSelect = (): void => {
    const v = zoomSelect.value;
    if (v === "fit") {
      zoomMode = "fit";
      syncZoomSelect(zoomSelect, zoomMode);
    } else {
      const parsed = parseFloat(v);
      if (!isFinite(parsed)) {
        syncZoomSelect(zoomSelect, zoomMode);
        return;
      }
      zoomMode = clampZoom(parsed);
      syncZoomSelect(zoomSelect, zoomMode);
    }
    applyZoom();
    repaintStale();
  };
  const detachPinch = attachPinchZoom({
    target: scroll,
    enabled: () => !destroyed && !host.signal.aborted && pages.length > 0,
    getZoom: () => currentZoom(),
    minZoom: ZOOM_MIN,
    maxZoom: ZOOM_MAX,
    onStart: () => {
      pinching = true;
      prewarm?.notify();
    },
    onZoom: (next, pinchInfo) => {
      if (destroyed || host.signal.aborted || pages.length === 0) return;
      const anchor = pageHolderAt(pinchInfo.clientX, pinchInfo.clientY) || scroll;
      zoomAroundContent(scroll, anchor, pinchInfo.clientX, pinchInfo.clientY, () => {
        zoomMode = clampZoom(next);
        applyZoom();
        syncZoomSelect(zoomSelect, zoomMode);
      });
    },
    onEnd: () => {
      pinching = false;
      if (destroyed || host.signal.aborted) return;
      applyZoom();
      repaintStale();
      prewarm?.notify();
    }
  });
  const detachWheelZoom = attachCtrlWheelZoom({
    target: scroll,
    enabled: () => !destroyed && !host.signal.aborted && pages.length > 0,
    getZoom: () => currentZoom(),
    minZoom: ZOOM_MIN,
    maxZoom: ZOOM_MAX,
    onZoom: info => {
      if (destroyed || host.signal.aborted || pages.length === 0) return;
      const anchor = pageHolderAt(info.clientX, info.clientY) || scroll;
      zoomAroundContent(scroll, anchor, info.clientX, info.clientY, () => {
        zoomMode = clampZoom(info.zoom);
        syncZoomSelect(zoomSelect, zoomMode);
        applyZoom();
      });
      repaintStale();
    }
  });
  let touchStartX = 0;
  let touchStartY = 0;
  let touchTracking = false;
  const onTouchStart = (e: TouchEvent): void => {
    if (e.touches.length !== 1) {
      touchTracking = false;
      return;
    }
    touchTracking = true;
    touchStartX = e.touches[0].clientX;
    touchStartY = e.touches[0].clientY;
  };
  const onTouchMove = (e: TouchEvent): void => {
    if (!touchTracking || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - touchStartX;
    const dy = e.touches[0].clientY - touchStartY;
    if (Math.abs(dx) < 6) return;
    if (Math.abs(dx) <= Math.abs(dy)) return;
    const maxLeft = Math.max(0, scroll.scrollWidth - scroll.clientWidth);
    const atEdge = (dx > 0 && scroll.scrollLeft <= 1) || (dx < 0 && scroll.scrollLeft >= maxLeft - 1);
    if (atEdge) {
      e.preventDefault();
      touchTracking = false;
    }
  };
  const onScroll = (): void => {
    updateCurrentPageFromScroll();
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    if (destroyed || pages.length === 0) return;
    const target = e.target as HTMLElement | null;
    if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
    if (e.key === "ArrowLeft" || e.key === "PageUp") go(-1);
    else if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") go(1);
  };
  const onResize = (): void => {
    if (destroyed || host.signal.aborted || pinching) return;
    if (zoomMode === "fit") {
      applyZoom();
      repaintStale();
    }
  };

  function build(): void {
    if (prewarm) {
      prewarm.destroy();
      prewarm = null;
    }
    if (io) {
      io.disconnect();
      io = null;
    }
    if (frameHandle !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(frameHandle);
      frameHandle = null;
    }
    clearChildren(scroll);
    pageEls.length = 0;
    pendingPages.clear();
    current = 0;
    built = true;
    if (pages.length === 0) {
      const holder = document.createElement("div");
      holder.className = "openloom-fileviewer-ofd-holder openloom-fileviewer-ofd-holder-empty";
      holder.style.cssText = "margin:0 auto;";
      holder.style.padding = "48px 32px";
      const empty = document.createElement("div");
      empty.className = "openloom-fileviewer-ofd-empty";
      empty.style.cssText =
        "display:flex;align-items:center;justify-content:center;height:100%;color:#667085;font-size:13px;";
      empty.textContent = "没有可显示的页面";
      holder.appendChild(empty);
      scroll.appendChild(holder);
      updateToolbar();
      return;
    }
    const supportsIO = typeof IntersectionObserver !== "undefined";
    if (supportsIO) {
      io = new IntersectionObserver(
        entries => {
          if (destroyed || host.signal.aborted) return;
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const idx = Number((entry.target as HTMLElement).dataset.page);
            const pe = pageEls[idx];
            if (!pe) continue;
            if (!pe.filled) {
              renderPage(idx);
            } else if (!pinching) {
              const zoom = currentZoom();
              if (Math.abs(pe.renderedZoom - zoom) > 1e-6 || pendingPages.has(idx)) renderPage(idx);
            }
          }
          prewarm?.notify();
        },
        { root: scroll, rootMargin: "600px 0px 600px 0px" }
      );
    }
    for (let i = 0; i < pages.length; i++) {
      const holder = document.createElement("div");
      holder.className = "openloom-fileviewer-ofd-holder";
      holder.dataset.page = String(i);
      holder.style.cssText =
        "margin:0 auto 16px;background:#fff;box-shadow:0 1px 3px rgba(16,24,40,0.12), 0 6px 18px rgba(16,24,40,0.10);";
      scroll.appendChild(holder);
      pageEls.push({ holder, canvas: null, filled: false, renderedZoom: 0 });
    }
    updateToolbar();
    applyZoom();
    if (supportsIO && io) {
      for (const pe of pageEls) io.observe(pe.holder);
      renderPage(0);
      prewarm = createPagePrewarm({
        scroll,
        count: () => pageEls.length,
        elementAt: i => pageEls[i]?.holder,
        isFilled: i => !!pageEls[i]?.filled,
        render: i => renderPage(i),
        paused: () => pinching
      });
      prewarm.notify();
    } else {
      for (let i = 0; i < pages.length; i++) renderPage(i);
    }
    updateToolbar();
  }

  gotoInput.addEventListener("keydown", onGotoKey);
  gotoBtn.addEventListener("click", onGotoClick);
  zoomOutBtn.addEventListener("click", onZoomOut);
  zoomInBtn.addEventListener("click", onZoomIn);
  zoomSelect.addEventListener("change", onZoomSelect);
  scroll.addEventListener("touchstart", onTouchStart, { passive: true });
  scroll.addEventListener("touchmove", onTouchMove, { passive: false });
  scroll.addEventListener("scroll", onScroll, { passive: true });
  if (typeof window !== "undefined") {
    window.addEventListener("keydown", onKeyDown);
  }
  if (typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(onResize);
    ro.observe(scroll);
  } else if (typeof window !== "undefined") {
    window.addEventListener("resize", onResize);
  }

  function cleanup(): void {
    if (prewarm) {
      prewarm.destroy();
      prewarm = null;
    }
    detachPinch();
    detachWheelZoom();
    gotoInput.removeEventListener("keydown", onGotoKey);
    gotoBtn.removeEventListener("click", onGotoClick);
    zoomOutBtn.removeEventListener("click", onZoomOut);
    zoomInBtn.removeEventListener("click", onZoomIn);
    zoomSelect.removeEventListener("change", onZoomSelect);
    scroll.removeEventListener("touchstart", onTouchStart);
    scroll.removeEventListener("touchmove", onTouchMove);
    scroll.removeEventListener("scroll", onScroll);
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
    }
    if (ro) {
      ro.disconnect();
      ro = null;
    }
    if (io) {
      io.disconnect();
      io = null;
    }
    if (frameHandle !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(frameHandle);
      frameHandle = null;
    }
    for (const img of pendingImgs) {
      img.onload = null;
      img.onerror = null;
      img.src = "";
    }
    pendingImgs.length = 0;
    imageEntries.clear();
    pendingPages.clear();
    pageEls.length = 0;
    pageBadge.destroy();
  }

  return {
    render() {
      if (destroyed) return;
      build();
    },
    resize() {
      if (destroyed || host.signal.aborted) return;
      if (!built) {
        build();
        return;
      }
      if (zoomMode === "fit") {
        applyZoom();
        repaintStale();
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cleanup();
      clearChildren(root);
      root.remove();
    }
  };
}
