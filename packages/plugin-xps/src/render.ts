/** XPS 预览渲染器：工具栏翻页/跳转/缩放、Canvas 绘制解析后的路径与文本图元 */
import {
  attachCtrlWheelZoom,
  attachPinchZoom,
  clearElement,
  createPageBadge,
  createPagePrewarm,
  createScaledCanvas,
  cssFont,
  el,
  hexToRgb,
  paintPath,
  rgbToCss,
  syncZoomSelect,
  zoomAroundContent,
  type PagePrewarm,
  type RenderHost,
  type Renderer,
  type ScaledCanvas
} from "@open-loom.com/fileviewer-core";
import type { XpsDoc, XpsGlyphsItem, XpsPage } from "./model";

const STYLE_ID = "openloom-fileviewer-xps-style";
const MAX_CANVAS_PIXELS = 24_000_000;
const MIN_ZOOM = 0.3;
const MAX_ZOOM = 4;

const ZOOM_OPTIONS: ReadonlyArray<readonly [string, string]> = [
  ["适应宽度", "fit"],
  ["30%", "0.3"],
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

function ensureStyle(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.openloom-fileviewer-xps { position:relative; display:flex; flex-direction:column; width:100%; height:100%; min-height:0; background:#e9edf2; font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; }
.openloom-fileviewer-xps-toolbar { flex:0 0 auto; display:flex; align-items:center; flex-wrap:wrap; padding:3px 12px 3px 8px; background:#fff; border-bottom:1px solid #dfe3ea; font-size:12px; line-height:1.2; color:#1c2430; -webkit-user-select:none; user-select:none; }
.openloom-fileviewer-xps-toolbar > * { margin:3px 8px 3px 0; }
.openloom-fileviewer-xps-toolbar button { height:28px; padding:0 12px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; cursor:pointer; -webkit-appearance:none; appearance:none; }
.openloom-fileviewer-xps-toolbar button:hover:not(:disabled) { border-color:#1a6dff; color:#1a6dff; background:#eaf1ff; }
.openloom-fileviewer-xps-toolbar button:disabled { opacity:0.45; cursor:default; }
.openloom-fileviewer-xps-toolbar select { height:28px; padding:0 4px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; }
.openloom-fileviewer-xps-toolbar input { width:52px; height:28px; padding:0 6px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; box-sizing:border-box; }
.openloom-fileviewer-xps-toolbar input:focus { outline:none; border-color:#1a6dff; }
.openloom-fileviewer-xps-toolbar input:disabled { opacity:0.45; cursor:default; }
.openloom-fileviewer-xps-page { min-width:72px; text-align:center; color:#667085; }
.openloom-fileviewer-xps-scroll { position:relative; flex:1 1 auto; min-height:0; overflow:auto; padding:16px; box-sizing:border-box; -webkit-overflow-scrolling:touch; overscroll-behavior:contain; touch-action:pan-x pan-y; }
.openloom-fileviewer-xps-holder { position:relative; margin:0 auto 16px; background:#fff; box-shadow:0 1px 3px rgba(16,24,40,0.12), 0 6px 18px rgba(16,24,40,0.10); }
.openloom-fileviewer-xps-holder:last-child { margin-bottom:0; }
.openloom-fileviewer-xps-holder canvas { display:block; }
.openloom-fileviewer-xps-empty { display:flex; align-items:center; justify-content:center; height:100%; color:#667085; font-size:13px; }
.openloom-fileviewer-xps-hint { margin-left:auto; color:#98a2b3; font-size:11px; }
@media (max-width: 640px) {
  .openloom-fileviewer-xps-toolbar { padding:2px 8px 2px 4px; font-size:13px; }
  .openloom-fileviewer-xps-toolbar > * { margin:3px 6px 3px 0; }
  .openloom-fileviewer-xps-toolbar button { height:30px; padding:0 10px; font-size:13px; }
  .openloom-fileviewer-xps-toolbar select { height:30px; font-size:13px; }
  .openloom-fileviewer-xps-toolbar input { height:30px; width:44px; font-size:13px; }
  .openloom-fileviewer-xps-scroll { padding:8px; }
  .openloom-fileviewer-xps-holder { margin-bottom:8px; }
  .openloom-fileviewer-xps-hint { display:none; }
}
@media (pointer: coarse) {
  .openloom-fileviewer-xps-toolbar button { min-height:32px; }
  .openloom-fileviewer-xps-toolbar select { min-height:32px; }
  .openloom-fileviewer-xps-toolbar input { min-height:32px; }
}
`;
  document.head.appendChild(style);
}

function scrollPadding(node: HTMLElement): { x: number; y: number } {
  if (typeof getComputedStyle === "function") {
    try {
      const cs = getComputedStyle(node);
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

/** 模型颜色（#RRGGBB / #RRGGBBAA / rgba(...)）→ Canvas 可用 CSS 颜色；非法返回 null */
function colorToCss(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;
  if (s.charAt(0) === "#") {
    const hex = s.slice(1);
    if (/^[0-9a-fA-F]{3}$/.test(hex)) {
      const rgb = hexToRgb(hex);
      return rgb ? rgbToCss(rgb, 1) : null;
    }
    if (/^[0-9a-fA-F]{6}$/.test(hex)) {
      const rgb = hexToRgb(hex);
      return rgb ? rgbToCss(rgb, 1) : null;
    }
    if (/^[0-9a-fA-F]{8}$/.test(hex)) {
      const rgb = hexToRgb(hex.slice(0, 6));
      if (!rgb) return null;
      const alpha = parseInt(hex.slice(6, 8), 16) / 255;
      return rgbToCss(rgb, alpha);
    }
    return null;
  }
  if (/^rgba?\(/i.test(s)) return s;
  if (/^[a-zA-Z]+$/.test(s)) return s;
  return null;
}

function drawGlyphs(ctx: Ctx, item: XpsGlyphsItem): void {
  const fontSize = Math.max(0.01, isFinite(item.fontSize) && item.fontSize > 0 ? item.fontSize : 12);
  ctx.font = cssFont({ family: item.family ? item.family : undefined, sizePx: fontSize });
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = colorToCss(item.fill) || "#000000";
  const text = item.text;
  if (!text) return;
  const target = item.layoutWidth;
  if (target > 0 && typeof ctx.measureText === "function") {
    try {
      const metrics = ctx.measureText(text);
      const measured = metrics && typeof metrics.width === "number" ? metrics.width : 0;
      if (measured > 0 && isFinite(measured)) {
        const ratio = target / measured;
        if (ratio >= 0.25 && ratio <= 4 && Math.abs(ratio - 1) > 0.005) {
          ctx.save();
          ctx.translate(item.originX, item.originY);
          ctx.scale(ratio, 1);
          ctx.fillText(text, 0, 0);
          ctx.restore();
          return;
        }
      }
    } catch {
      /* 测量失败则按自然宽度绘制 */
    }
  }
  ctx.fillText(text, item.originX, item.originY);
}

function drawPage(ctx: Ctx, page: XpsPage, zoomX: number, zoomY: number): void {
  ctx.save();
  try {
    ctx.scale(zoomX, zoomY);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, page.width, page.height);
    const items = page.items;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      try {
        if (item.kind === "path") {
          if (!item.cmds || item.cmds.length === 0) continue;
          const fill = colorToCss(item.fill);
          const stroke = colorToCss(item.stroke);
          if (!fill && !stroke) continue;
          ctx.beginPath();
          paintPath(ctx, item.cmds);
          if (fill) {
            ctx.fillStyle = fill;
            ctx.fill();
          }
          if (stroke) {
            ctx.strokeStyle = stroke;
            ctx.lineWidth = Math.max(
              0.01,
              isFinite(item.strokeThickness) && item.strokeThickness > 0 ? item.strokeThickness : 1
            );
            ctx.lineJoin = "round";
            ctx.lineCap = "round";
            ctx.stroke();
          }
        } else if (item.kind === "glyphs") {
          drawGlyphs(ctx, item);
        }
      } catch {
        /* 单个图元绘制失败不影响其余内容 */
      }
    }
  } finally {
    ctx.restore();
  }
}

interface PageEl {
  holder: HTMLDivElement;
  canvas: HTMLCanvasElement | null;
  filled: boolean;
  renderedZoom: number;
}

export function createXpsRenderer(doc: XpsDoc, host: RenderHost): Renderer {
  ensureStyle();

  let destroyed = false;
  let cleaned = false;
  let cleanedRoot = false;
  let built = false;
  let current = 0;
  let zoomMode: "fit" | number = "fit";
  let pinching = false;
  let ro: ResizeObserver | null = null;
  let io: IntersectionObserver | null = null;
  let prewarm: PagePrewarm | null = null;

  const root = document.createElement("div");
  root.className = "openloom-fileviewer-xps";
  root.style.cssText =
    "position:relative;display:flex;flex-direction:column;width:100%;height:100%;min-height:0;background:#e9edf2;";

  const toolbar = document.createElement("div");
  toolbar.className = "openloom-fileviewer-xps-toolbar";

  const pageLabel = document.createElement("span");
  pageLabel.className = "openloom-fileviewer-xps-page";

  const gotoInput = document.createElement("input");
  gotoInput.type = "text";
  gotoInput.inputMode = "numeric";
  gotoInput.className = "openloom-fileviewer-xps-goto-input";
  gotoInput.placeholder = "页码";
  gotoInput.setAttribute("aria-label", "跳转到页码");
  const gotoBtn = document.createElement("button");
  gotoBtn.type = "button";
  gotoBtn.textContent = "跳转";

  const zoomSelect = document.createElement("select");
  zoomSelect.className = "openloom-fileviewer-xps-zoom";
  zoomSelect.setAttribute("aria-label", "缩放比例");
  for (let i = 0; i < ZOOM_OPTIONS.length; i++) {
    const opt = document.createElement("option");
    opt.value = ZOOM_OPTIONS[i][1];
    opt.textContent = ZOOM_OPTIONS[i][0];
    zoomSelect.appendChild(opt);
  }
  zoomSelect.value = "fit";

  const hint = document.createElement("span");
  hint.className = "openloom-fileviewer-xps-hint";
  hint.textContent = "← → 翻页 · 连续滚动";

  toolbar.append(pageLabel, gotoInput, gotoBtn, zoomSelect, hint);

  const scroll = document.createElement("div");
  scroll.className = "openloom-fileviewer-xps-scroll";
  scroll.style.cssText = "flex:1 1 auto;min-height:0;overflow:auto;box-sizing:border-box;";
  root.append(toolbar, scroll);
  host.container.appendChild(root);
  const pageBadge = createPageBadge(root);

  const pages: XpsPage[] = doc && doc.pages ? doc.pages : [];
  if (current >= pages.length) current = 0;

  const pageEls: PageEl[] = [];

  const warned = new Set<string>();
  const warnOnce = (code: string, message: string): void => {
    if (warned.has(code)) return;
    warned.add(code);
    host.warn(code, message);
  };

  function updateToolbar(): void {
    pageLabel.textContent = pages.length > 0 ? `第 ${current + 1} / ${pages.length} 页` : "无页面";
    pageBadge.update(current, pages.length);
    gotoInput.disabled = pages.length <= 1;
    gotoBtn.disabled = pages.length <= 1;
    zoomSelect.disabled = pages.length === 0;
  }

  function currentZoom(): number {
    if (pages.length === 0) return 1;
    if (zoomMode !== "fit") return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoomMode));
    let maxW = 0;
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      const pw = p && isFinite(p.width) && p.width > 0 ? p.width : 1;
      if (pw > maxW) maxW = pw;
    }
    const pad = scrollPadding(scroll);
    const availW = scroll.clientWidth > 0 ? scroll.clientWidth - pad.x : 0;
    if (availW <= 0 || !(maxW > 0)) return 1;
    const z = availW / maxW;
    if (!isFinite(z) || z <= 0) return 1;
    return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
  }

  function canvasPlan(w: number, h: number): { scale: number; degraded: boolean } {
    const dpr =
      typeof window !== "undefined" && window.devicePixelRatio
        ? Math.min(Math.max(window.devicePixelRatio, 1), 2)
        : 1;
    const pixels = w * h;
    if (!(pixels > 0)) return { scale: dpr, degraded: false };
    if (pixels * dpr * dpr <= MAX_CANVAS_PIXELS) return { scale: dpr, degraded: false };
    const maxScale = Math.sqrt(MAX_CANVAS_PIXELS / pixels);
    return { scale: Math.max(0.02, Math.min(dpr, maxScale)), degraded: true };
  }

  function pageCssSize(page: XpsPage, zoom: number): { pw: number; ph: number; cssW: number; cssH: number } {
    const pw = isFinite(page.width) && page.width > 0 ? page.width : 1;
    const ph = isFinite(page.height) && page.height > 0 ? page.height : 1;
    return { pw, ph, cssW: Math.max(1, Math.round(pw * zoom)), cssH: Math.max(1, Math.round(ph * zoom)) };
  }

  function applyZoom(): void {
    const zoom = currentZoom();
    for (let i = 0; i < pageEls.length; i++) {
      const page = pages[i];
      const pe = pageEls[i];
      if (!page || !pe || !page.items) continue;
      const size = pageCssSize(page, zoom);
      pe.holder.style.width = `${size.cssW}px`;
      pe.holder.style.height = `${size.cssH}px`;
      if (pe.canvas) {
        pe.canvas.style.width = `${size.cssW}px`;
        pe.canvas.style.height = `${size.cssH}px`;
      }
    }
  }

  function showPagePlaceholder(pe: PageEl, text: string): void {
    clearElement(pe.holder);
    pe.canvas = null;
    pe.holder.style.width = "auto";
    pe.holder.style.height = "auto";
    pe.holder.style.padding = "48px 32px";
    const empty = el("div", undefined, text);
    empty.className = "openloom-fileviewer-xps-empty";
    pe.holder.appendChild(empty);
  }

  function renderPage(index: number): void {
    if (destroyed) return;
    const page = pages[index];
    const pe = pageEls[index];
    if (!page || !pe) return;
    const zoom = currentZoom();
    if (!page.items) {
      showPagePlaceholder(pe, "没有可显示的页面");
      pe.filled = true;
      pe.renderedZoom = zoom;
      return;
    }
    pe.holder.style.padding = "";
    const size = pageCssSize(page, zoom);
    const plan = canvasPlan(size.cssW, size.cssH);
    if (plan.degraded) warnOnce("xps.canvas_limit", "页面尺寸较大，已降低画布渲染分辨率");
    pe.holder.style.width = `${size.cssW}px`;
    pe.holder.style.height = `${size.cssH}px`;
    let scaled: ScaledCanvas;
    try {
      scaled = createScaledCanvas(size.cssW, size.cssH, { scale: plan.scale });
    } catch {
      warnOnce("xps.render_failed", "当前环境无法创建画布，已显示占位提示");
      showPagePlaceholder(pe, "当前环境无法渲染该页面");
      pe.filled = true;
      pe.renderedZoom = zoom;
      return;
    }
    clearElement(pe.holder);
    pe.canvas = scaled.canvas;
    pe.holder.appendChild(scaled.canvas);
    try {
      drawPage(scaled.ctx, page, size.cssW / size.pw, size.cssH / size.ph);
    } catch {
      warnOnce("xps.render_failed", "页面渲染失败，已显示空白页");
    }
    pe.filled = true;
    pe.renderedZoom = zoom;
  }

  function repaintStale(force = false): void {
    if (destroyed || pinching) return;
    const zoom = currentZoom();
    for (let i = 0; i < pageEls.length; i++) {
      const pe = pageEls[i];
      if (!pe || !pe.filled) continue;
      if (force || Math.abs(pe.renderedZoom - zoom) > 1e-6) renderPage(i);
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

  function pageHolderAt(clientX: number, clientY: number): HTMLElement | null {
    for (const pe of pageEls) {
      const rect = pe.holder.getBoundingClientRect();
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
        return pe.holder;
      }
    }
    return null;
  }

  function build(): void {
    if (prewarm) {
      prewarm.destroy();
      prewarm = null;
    }
    if (io) {
      io.disconnect();
      io = null;
    }
    clearElement(scroll);
    pageEls.length = 0;
    current = 0;
    built = true;
    if (pages.length === 0) {
      const holder = el("div");
      holder.className = "openloom-fileviewer-xps-holder openloom-fileviewer-xps-holder-empty";
      holder.style.cssText = "margin:0 auto;";
      holder.style.padding = "48px 32px";
      const empty = el("div", undefined, "没有可显示的页面");
      empty.className = "openloom-fileviewer-xps-empty";
      holder.appendChild(empty);
      scroll.appendChild(holder);
      updateToolbar();
      return;
    }
    const supportsIO = typeof IntersectionObserver !== "undefined";
    if (supportsIO) {
      io = new IntersectionObserver(
        entries => {
          if (destroyed) return;
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const idx = Number((entry.target as HTMLElement).dataset.page);
            const pe = pageEls[idx];
            if (!pe) continue;
            if (!pe.filled) renderPage(idx);
            else if (!pinching && Math.abs(pe.renderedZoom - currentZoom()) > 1e-6) renderPage(idx);
          }
          prewarm?.notify();
        },
        { root: scroll, rootMargin: "600px 0px 600px 0px" }
      );
    }
    for (let i = 0; i < pages.length; i++) {
      const holder = document.createElement("div");
      holder.className = "openloom-fileviewer-xps-holder";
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
  }

  const onGotoClick = (): void => commitGoto();
  const onGotoKeyDown = (e: KeyboardEvent): void => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitGoto();
    }
  };
  const onZoomChange = (): void => {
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
      zoomMode = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, parsed));
      syncZoomSelect(zoomSelect, zoomMode);
    }
    applyZoom();
    repaintStale();
  };
  const detachPinch = attachPinchZoom({
    target: scroll,
    enabled: () => !destroyed && pages.length > 0,
    getZoom: () => currentZoom(),
    minZoom: MIN_ZOOM,
    maxZoom: MAX_ZOOM,
    onStart: () => {
      pinching = true;
      prewarm?.notify();
    },
    onZoom: (next, info) => {
      if (destroyed || pages.length === 0) return;
      const anchor = pageHolderAt(info.clientX, info.clientY) || scroll;
      zoomAroundContent(scroll, anchor, info.clientX, info.clientY, () => {
        zoomMode = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
        applyZoom();
        syncZoomSelect(zoomSelect, zoomMode);
      });
    },
    onEnd: () => {
      pinching = false;
      if (destroyed) return;
      applyZoom();
      repaintStale();
      prewarm?.notify();
    }
  });

  const detachWheelZoom = attachCtrlWheelZoom({
    target: scroll,
    enabled: () => !destroyed && pages.length > 0,
    getZoom: () => currentZoom(),
    minZoom: MIN_ZOOM,
    maxZoom: MAX_ZOOM,
    onZoom: info => {
      if (destroyed || pages.length === 0) return;
      const anchor = pageHolderAt(info.clientX, info.clientY) || scroll;
      zoomAroundContent(scroll, anchor, info.clientX, info.clientY, () => {
        zoomMode = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, info.zoom));
        applyZoom();
        syncZoomSelect(zoomSelect, zoomMode);
      });
      repaintStale();
    }
  });

  const onKeyDown = (e: KeyboardEvent): void => {
    if (destroyed) return;
    const target = e.target as HTMLElement | null;
    if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
    if (e.key === "ArrowLeft" || e.key === "PageUp") go(-1);
    else if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") go(1);
  };
  const onResize = (): void => {
    if (destroyed || pinching) return;
    if (zoomMode === "fit") {
      applyZoom();
      repaintStale(true);
    }
  };
  const onScroll = (): void => {
    updateCurrentPageFromScroll();
  };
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

  gotoBtn.addEventListener("click", onGotoClick);
  gotoInput.addEventListener("keydown", onGotoKeyDown);
  zoomSelect.addEventListener("change", onZoomChange);
  scroll.addEventListener("scroll", onScroll, { passive: true });
  scroll.addEventListener("touchstart", onTouchStart, { passive: true });
  scroll.addEventListener("touchmove", onTouchMove, { passive: false });
  if (typeof window !== "undefined") window.addEventListener("keydown", onKeyDown);
  if (typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(onResize);
    ro.observe(scroll);
  } else if (typeof window !== "undefined") {
    window.addEventListener("resize", onResize);
  }

  const onHostAbort = (): void => {
    destroyInternal();
  };

  function cleanup(): void {
    if (cleaned) return;
    cleaned = true;
    if (prewarm) {
      prewarm.destroy();
      prewarm = null;
    }
    detachPinch();
    detachWheelZoom();
    gotoBtn.removeEventListener("click", onGotoClick);
    gotoInput.removeEventListener("keydown", onGotoKeyDown);
    zoomSelect.removeEventListener("change", onZoomChange);
    scroll.removeEventListener("scroll", onScroll);
    scroll.removeEventListener("touchstart", onTouchStart);
    scroll.removeEventListener("touchmove", onTouchMove);
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
    }
    if (host.signal && typeof host.signal.removeEventListener === "function") {
      host.signal.removeEventListener("abort", onHostAbort);
    }
    if (ro) {
      ro.disconnect();
      ro = null;
    }
    if (io) {
      io.disconnect();
      io = null;
    }
    clearElement(scroll);
    pageEls.length = 0;
    pageBadge.destroy();
  }

  function destroyInternal(): void {
    destroyed = true;
    cleanup();
    if (!cleanedRoot) {
      cleanedRoot = true;
      if (root.parentNode) root.parentNode.removeChild(root);
    }
  }

  if (host.signal && typeof host.signal.addEventListener === "function") {
    if (host.signal.aborted) destroyInternal();
    else host.signal.addEventListener("abort", onHostAbort);
  }

  updateToolbar();

  return {
    render() {
      if (destroyed) return;
      build();
    },
    resize() {
      if (destroyed) return;
      if (!built) {
        build();
        return;
      }
      if (zoomMode === "fit") {
        applyZoom();
        repaintStale(true);
      }
    },
    destroy() {
      destroyInternal();
    }
  };
}
