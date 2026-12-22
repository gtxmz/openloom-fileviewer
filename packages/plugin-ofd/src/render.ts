/** OFD 预览渲染器：工具栏翻页/缩放、Canvas 绘制页面对象、异步图像加载与重绘 */
import {
  createScaledCanvas,
  cssFontFamily,
  paintPath,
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
.openloom-fileviewer-ofd-scroll { flex:1 1 auto; min-height:0; overflow:auto; padding:16px; box-sizing:border-box; -webkit-overflow-scrolling:touch; overscroll-behavior-x:none; }
.openloom-fileviewer-ofd-holder { margin:0 auto; background:#fff; box-shadow:0 1px 3px rgba(16,24,40,0.12), 0 6px 18px rgba(16,24,40,0.10); }
.openloom-fileviewer-ofd-empty { display:flex; align-items:center; justify-content:center; height:100%; color:#667085; font-size:13px; }
.openloom-fileviewer-ofd-hint { margin-left:auto; color:#98a2b3; font-size:11px; }
@media (max-width: 640px) {
  .openloom-fileviewer-ofd-toolbar { padding:2px 8px 2px 4px; font-size:13px; }
  .openloom-fileviewer-ofd-toolbar > * { margin:3px 6px 3px 0; }
  .openloom-fileviewer-ofd-toolbar button { height:34px; padding:0 12px; font-size:13px; }
  .openloom-fileviewer-ofd-toolbar select { height:34px; font-size:13px; }
  .openloom-fileviewer-ofd-toolbar input { height:34px; font-size:13px; }
  .openloom-fileviewer-ofd-zoom-out, .openloom-fileviewer-ofd-zoom-in { width:34px; padding:0; }
  .openloom-fileviewer-ofd-info { margin-left:2px; font-size:12px; }
  .openloom-fileviewer-ofd-scroll { padding:8px; }
  .openloom-fileviewer-ofd-hint { display:none; }
}
@media (pointer: coarse) {
  .openloom-fileviewer-ofd-toolbar button { min-height:38px; }
  .openloom-fileviewer-ofd-toolbar select { min-height:38px; }
  .openloom-fileviewer-ofd-toolbar input { min-height:38px; }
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
    // Boundary 左上角为 x/y，按对象高度垂直居中近似基线
    ctx.fillText(item.text, item.x, item.y + h / 2);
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

export function createOfdRenderer(doc: OfdDoc, host: RenderHost): Renderer {
  ensureStyle();
  let destroyed = false;
  let current = 0;
  let zoomMode: "fit" | number = "fit";
  let frameHandle: number | null = null;

  const root = document.createElement("div");
  root.className = "openloom-fileviewer-ofd";
  root.style.cssText =
    "position:relative;display:flex;flex-direction:column;width:100%;height:100%;min-height:0;background:#e9edf2;";

  const toolbar = document.createElement("div");
  toolbar.className = "openloom-fileviewer-ofd-toolbar";

  const prevBtn = document.createElement("button");
  prevBtn.type = "button";
  prevBtn.textContent = "上一页";
  const pageLabel = document.createElement("span");
  pageLabel.className = "openloom-fileviewer-ofd-page";
  const nextBtn = document.createElement("button");
  nextBtn.type = "button";
  nextBtn.textContent = "下一页";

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
  hint.textContent = "← → 翻页 · Ctrl+滚轮缩放";

  toolbar.append(prevBtn, pageLabel, nextBtn, gotoInput, gotoBtn, zoomOutBtn, zoomSelect, zoomInBtn, info, hint);

  const scroll = document.createElement("div");
  scroll.className = "openloom-fileviewer-ofd-scroll";
  scroll.style.cssText = "flex:1 1 auto;min-height:0;overflow:auto;box-sizing:border-box;";
  const holder = document.createElement("div");
  holder.className = "openloom-fileviewer-ofd-holder";
  holder.style.cssText =
    "margin:0 auto;background:#fff;box-shadow:0 1px 3px rgba(16,24,40,0.12), 0 6px 18px rgba(16,24,40,0.10);";
  scroll.appendChild(holder);
  root.append(toolbar, scroll);
  host.container.appendChild(root);

  const pages = doc.pages;
  if (current >= pages.length) current = 0;

  const warned = new Set<string>();
  const warnOnce = (code: string, message: string): void => {
    const k = `${code}|${message}`;
    if (warned.has(k)) return;
    warned.add(k);
    host.warn(code, message);
  };

  const imageEntries = new Map<string, ImageEntry>();
  const pendingImgs: HTMLImageElement[] = [];
  let pendingAssets = new Set<string>();

  function resolveImage(resourceId: string): CanvasImageSource | null {
    const existing = imageEntries.get(resourceId);
    if (existing) {
      if (existing.state === "loading") pendingAssets.add(resourceId);
      return existing.state === "ready" ? existing.source : null;
    }
    const asset = doc.resources[resourceId];
    if (!asset) {
      imageEntries.set(resourceId, { state: "error" });
      warnOnce("ofd.image", "缺少图像资源，已跳过该图片");
      return null;
    }
    const url = host.assets.resolve(asset.data, asset.mime);
    if (!url) {
      imageEntries.set(resourceId, { state: "error" });
      warnOnce("ofd.image", "当前环境无法创建图像地址，图片已跳过");
      return null;
    }
    imageEntries.set(resourceId, { state: "loading" });
    pendingAssets.add(resourceId);
    const img = document.createElement("img");
    img.alt = "";
    img.decoding = "async";
    pendingImgs.push(img);
    img.onload = () => {
      const idx = pendingImgs.indexOf(img);
      if (idx >= 0) pendingImgs.splice(idx, 1);
      if (destroyed || host.signal.aborted) return;
      imageEntries.set(resourceId, { state: "ready", source: img });
      scheduleRedraw();
    };
    img.onerror = () => {
      const idx = pendingImgs.indexOf(img);
      if (idx >= 0) pendingImgs.splice(idx, 1);
      if (destroyed) return;
      imageEntries.set(resourceId, { state: "error" });
      warnOnce("ofd.image", "图像解码失败，已跳过该图片");
      scheduleRedraw();
    };
    img.src = url;
    return null;
  }

  function updateToolbar(): void {
    const has = pages.length > 0;
    pageLabel.textContent = has ? `第 ${current + 1} / ${pages.length} 页` : "无页面";
    prevBtn.disabled = !has || current <= 0;
    nextBtn.disabled = !has || current >= pages.length - 1;
    gotoInput.disabled = pages.length <= 1;
    gotoBtn.disabled = pages.length <= 1;
    zoomSelect.disabled = !has;
    zoomOutBtn.disabled = !has;
    zoomInBtn.disabled = !has;
    if (!has) info.textContent = "OFD";
  }

  function canvasScaleFor(w: number, h: number): number {
    const dpr =
      typeof window !== "undefined" && window.devicePixelRatio ? Math.min(Math.max(window.devicePixelRatio, 1), 2) : 1;
    const pixels = w * h;
    if (!(pixels > 0)) return dpr;
    return Math.max(0.05, Math.min(dpr, Math.sqrt(MAX_CANVAS_PIXELS / pixels)));
  }

  function computeZoom(): number {
    if (zoomMode !== "fit") return clampZoom(zoomMode);
    const page = pages[current];
    if (!page || !(page.width > 0)) return 1;
    const pad = scrollPadding(scroll);
    const availW = scroll.clientWidth > 0 ? scroll.clientWidth - pad.x : 0;
    if (!(availW > 0)) return 1;
    return clampZoom(availW / page.width);
  }

  function redraw(): void {
    frameHandle = null;
    if (destroyed || host.signal.aborted) return;
    clearChildren(holder);
    pendingAssets = new Set<string>();
    updateToolbar();
    if (pages.length === 0) {
      const empty = document.createElement("div");
      empty.className = "openloom-fileviewer-ofd-empty";
      empty.style.cssText =
        "display:flex;align-items:center;justify-content:center;height:100%;color:#667085;font-size:13px;";
      empty.textContent = "没有可显示的页面";
      holder.appendChild(empty);
      holder.style.width = "auto";
      holder.style.height = "auto";
      holder.style.padding = "48px 32px";
      return;
    }
    holder.style.padding = "";
    const page = pages[current];
    const zoom = computeZoom();
    const cssW = Math.max(1, Math.round(page.width * zoom));
    const cssH = Math.max(1, Math.round(page.height * zoom));
    const dpr =
      typeof window !== "undefined" && window.devicePixelRatio ? Math.min(Math.max(window.devicePixelRatio, 1), 2) : 1;
    const scale = canvasScaleFor(cssW, cssH);
    if (scale < dpr - 1e-6) {
      warnOnce("ofd.canvas", "页面画布像素超过上限，已降低绘制精度");
    }
    const scaled = createScaledCanvas(cssW, cssH, { scale });
    holder.style.width = `${cssW}px`;
    holder.style.height = `${cssH}px`;
    holder.appendChild(scaled.canvas);
    info.textContent = `${Math.round(page.width)} × ${Math.round(page.height)} px · ${Math.round(zoom * 100)}%`;
    const ctx = scaled.ctx;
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
  }

  function scheduleRedraw(): void {
    if (frameHandle !== null || destroyed || host.signal.aborted) return;
    if (typeof requestAnimationFrame === "function") {
      frameHandle = requestAnimationFrame(() => redraw());
    } else {
      redraw();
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
    redraw();
    scroll.scrollTop = 0;
    scroll.scrollLeft = 0;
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

  function syncZoomSelect(): void {
    if (zoomMode === "fit") {
      zoomSelect.value = "fit";
      return;
    }
    const s = String(zoomMode);
    zoomSelect.value = ZOOM_STEPS.indexOf(zoomMode) >= 0 ? s : "fit";
  }

  function setZoom(z: number): void {
    zoomMode = clampZoom(z);
    syncZoomSelect();
    redraw();
    scroll.scrollTop = 0;
  }

  function stepZoom(delta: number): void {
    if (pages.length === 0) return;
    const cur = computeZoom();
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

  const onPrev = (): void => {
    go(-1);
  };
  const onNext = (): void => {
    go(1);
  };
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
    zoomMode = v === "fit" ? "fit" : clampZoom(parseFloat(v));
    redraw();
    scroll.scrollTop = 0;
  };
  const onWheel = (e: WheelEvent): void => {
    // 仅 Ctrl + 滚轮（或触控板捏合）缩放，普通滚轮保留原生滚动
    if (destroyed || !e.ctrlKey || pages.length === 0) return;
    e.preventDefault();
    stepZoom(e.deltaY < 0 ? 1 : -1);
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    if (destroyed || pages.length === 0) return;
    const target = e.target as HTMLElement | null;
    if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
    if (e.key === "ArrowLeft" || e.key === "PageUp") go(-1);
    else if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") go(1);
  };
  const onResize = (): void => {
    if (zoomMode === "fit") scheduleRedraw();
  };

  prevBtn.addEventListener("click", onPrev);
  nextBtn.addEventListener("click", onNext);
  gotoInput.addEventListener("keydown", onGotoKey);
  gotoBtn.addEventListener("click", onGotoClick);
  zoomOutBtn.addEventListener("click", onZoomOut);
  zoomInBtn.addEventListener("click", onZoomIn);
  zoomSelect.addEventListener("change", onZoomSelect);
  scroll.addEventListener("wheel", onWheel, { passive: false });
  if (typeof window !== "undefined") {
    window.addEventListener("keydown", onKeyDown);
  }
  let ro: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(onResize);
    ro.observe(scroll);
  } else if (typeof window !== "undefined") {
    window.addEventListener("resize", onResize);
  }

  function cleanup(): void {
    prevBtn.removeEventListener("click", onPrev);
    nextBtn.removeEventListener("click", onNext);
    gotoInput.removeEventListener("keydown", onGotoKey);
    gotoBtn.removeEventListener("click", onGotoClick);
    zoomOutBtn.removeEventListener("click", onZoomOut);
    zoomInBtn.removeEventListener("click", onZoomIn);
    zoomSelect.removeEventListener("change", onZoomSelect);
    scroll.removeEventListener("wheel", onWheel);
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
    }
    if (ro) {
      ro.disconnect();
      ro = null;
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
    pendingAssets.clear();
  }

  return {
    render() {
      redraw();
    },
    resize() {
      redraw();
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
