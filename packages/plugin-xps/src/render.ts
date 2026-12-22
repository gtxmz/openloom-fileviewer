/** XPS 预览渲染器：工具栏翻页/跳转/缩放、Canvas 绘制解析后的路径与文本图元 */
import {
  clearElement,
  createScaledCanvas,
  cssFont,
  el,
  hexToRgb,
  paintPath,
  rgbToCss,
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
.openloom-fileviewer-xps-scroll { flex:1 1 auto; min-height:0; overflow:auto; padding:16px; box-sizing:border-box; -webkit-overflow-scrolling:touch; overscroll-behavior-x:none; }
.openloom-fileviewer-xps-holder { margin:0 auto; background:#fff; box-shadow:0 1px 3px rgba(16,24,40,0.12), 0 6px 18px rgba(16,24,40,0.10); }
.openloom-fileviewer-xps-empty { display:flex; align-items:center; justify-content:center; height:100%; color:#667085; font-size:13px; }
.openloom-fileviewer-xps-hint { margin-left:auto; color:#98a2b3; font-size:11px; }
@media (max-width: 640px) {
  .openloom-fileviewer-xps-toolbar { padding:2px 8px 2px 4px; font-size:13px; }
  .openloom-fileviewer-xps-toolbar > * { margin:3px 6px 3px 0; }
  .openloom-fileviewer-xps-toolbar button { height:34px; padding:0 12px; font-size:13px; }
  .openloom-fileviewer-xps-toolbar select { height:34px; font-size:13px; }
  .openloom-fileviewer-xps-toolbar input { height:34px; font-size:13px; }
  .openloom-fileviewer-xps-scroll { padding:8px; }
  .openloom-fileviewer-xps-hint { display:none; }
}
@media (pointer: coarse) {
  .openloom-fileviewer-xps-toolbar button { min-height:38px; }
  .openloom-fileviewer-xps-toolbar select { min-height:38px; }
  .openloom-fileviewer-xps-toolbar input { min-height:38px; }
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

export function createXpsRenderer(doc: XpsDoc, host: RenderHost): Renderer {
  ensureStyle();

  let destroyed = false;
  let cleaned = false;
  let cleanedRoot = false;
  let current = 0;
  let zoomMode: "fit" | number = "fit";
  let ro: ResizeObserver | null = null;

  const root = document.createElement("div");
  root.className = "openloom-fileviewer-xps";
  root.style.cssText =
    "position:relative;display:flex;flex-direction:column;width:100%;height:100%;min-height:0;background:#e9edf2;";

  const toolbar = document.createElement("div");
  toolbar.className = "openloom-fileviewer-xps-toolbar";

  const prevBtn = document.createElement("button");
  prevBtn.type = "button";
  prevBtn.textContent = "上一页";
  const nextBtn = document.createElement("button");
  nextBtn.type = "button";
  nextBtn.textContent = "下一页";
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
  hint.textContent = "← → 翻页 · 自动适应宽度";

  toolbar.append(prevBtn, pageLabel, nextBtn, gotoInput, gotoBtn, zoomSelect, hint);

  const scroll = document.createElement("div");
  scroll.className = "openloom-fileviewer-xps-scroll";
  scroll.style.cssText = "flex:1 1 auto;min-height:0;overflow:auto;box-sizing:border-box;";
  const holder = document.createElement("div");
  holder.className = "openloom-fileviewer-xps-holder";
  holder.style.cssText =
    "margin:0 auto;background:#fff;box-shadow:0 1px 3px rgba(16,24,40,0.12), 0 6px 18px rgba(16,24,40,0.10);";
  scroll.appendChild(holder);
  root.append(toolbar, scroll);
  host.container.appendChild(root);

  const pages: XpsPage[] = doc && doc.pages ? doc.pages : [];
  if (current >= pages.length) current = 0;

  const warned = new Set<string>();
  const warnOnce = (code: string, message: string): void => {
    if (warned.has(code)) return;
    warned.add(code);
    host.warn(code, message);
  };

  function updateToolbar(): void {
    pageLabel.textContent = pages.length > 0 ? `第 ${current + 1} / ${pages.length} 页` : "无页面";
    prevBtn.disabled = current <= 0;
    nextBtn.disabled = current >= pages.length - 1;
    gotoInput.disabled = pages.length <= 1;
    gotoBtn.disabled = pages.length <= 1;
  }

  function fitZoom(pageW: number): number {
    const pad = scrollPadding(scroll);
    const availW = scroll.clientWidth > 0 ? scroll.clientWidth - pad.x : 0;
    if (availW <= 0 || !(pageW > 0)) return 1;
    const z = availW / pageW;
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

  function showPlaceholder(text: string): void {
    holder.style.width = "auto";
    holder.style.height = "auto";
    holder.style.padding = "48px 32px";
    const empty = el("div", undefined, text);
    empty.className = "openloom-fileviewer-xps-empty";
    holder.appendChild(empty);
  }

  function redraw(): void {
    if (destroyed) return;
    clearElement(holder);
    updateToolbar();
    if (pages.length === 0) {
      showPlaceholder("没有可显示的页面");
      return;
    }
    const page = pages[current];
    if (!page || !page.items) {
      showPlaceholder("没有可显示的页面");
      return;
    }
    holder.style.padding = "";
    const pw = isFinite(page.width) && page.width > 0 ? page.width : 1;
    const ph = isFinite(page.height) && page.height > 0 ? page.height : 1;
    const zoom =
      zoomMode === "fit" ? fitZoom(pw) : Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoomMode));
    const cssW = Math.max(1, Math.round(pw * zoom));
    const cssH = Math.max(1, Math.round(ph * zoom));
    const plan = canvasPlan(cssW, cssH);
    if (plan.degraded) warnOnce("xps.canvas_limit", "页面尺寸较大，已降低画布渲染分辨率");
    holder.style.width = `${cssW}px`;
    holder.style.height = `${cssH}px`;
    let scaled: ScaledCanvas;
    try {
      scaled = createScaledCanvas(cssW, cssH, { scale: plan.scale });
    } catch {
      warnOnce("xps.render_failed", "当前环境无法创建画布，已显示占位提示");
      showPlaceholder("当前环境无法渲染该页面");
      return;
    }
    holder.appendChild(scaled.canvas);
    try {
      drawPage(scaled.ctx, page, cssW / pw, cssH / ph);
    } catch {
      warnOnce("xps.render_failed", "页面渲染失败，已显示空白页");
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

  const onPrevClick = (): void => go(-1);
  const onNextClick = (): void => go(1);
  const onGotoClick = (): void => commitGoto();
  const onGotoKeyDown = (e: KeyboardEvent): void => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitGoto();
    }
  };
  const onZoomChange = (): void => {
    const v = zoomSelect.value;
    zoomMode = v === "fit" ? "fit" : parseFloat(v);
    redraw();
    scroll.scrollTop = 0;
    scroll.scrollLeft = 0;
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    if (destroyed) return;
    const target = e.target as HTMLElement | null;
    if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
    if (e.key === "ArrowLeft" || e.key === "PageUp") go(-1);
    else if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") go(1);
  };
  const onResize = (): void => {
    if (destroyed) return;
    if (zoomMode === "fit") redraw();
  };

  prevBtn.addEventListener("click", onPrevClick);
  nextBtn.addEventListener("click", onNextClick);
  gotoBtn.addEventListener("click", onGotoClick);
  gotoInput.addEventListener("keydown", onGotoKeyDown);
  zoomSelect.addEventListener("change", onZoomChange);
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
    prevBtn.removeEventListener("click", onPrevClick);
    nextBtn.removeEventListener("click", onNextClick);
    gotoBtn.removeEventListener("click", onGotoClick);
    gotoInput.removeEventListener("keydown", onGotoKeyDown);
    zoomSelect.removeEventListener("change", onZoomChange);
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
    clearElement(holder);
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
      redraw();
    },
    resize() {
      if (destroyed) return;
      if (zoomMode === "fit") redraw();
    },
    destroy() {
      destroyInternal();
    }
  };
}
