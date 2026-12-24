/** PDF 预览渲染器：工具栏翻页/缩放、Canvas 绘制 PDF 指令、异步图像解码 */
import {
  attachCtrlWheelZoom,
  attachPinchZoom,
  createLoadingIndicator,
  createPageBadge,
  createPagePrewarm,
  createScaledCanvas,
  isMobileViewport,
  openExternalLinkConfirm,
  openImageLightbox,
  OpenLoomFileViewerError,
  pointInQuad,
  safeExternalUrl,
  shouldDefaultFit,
  syncZoomSelect,
  zoomAroundContent,
  type ImageLightboxSource,
  type PagePrewarm,
  type RenderHost,
  type Renderer
} from "@open-loom.com/fileviewer-core";
import type {
  PdfCommand,
  PdfDoc,
  PdfFontDesc,
  PdfMatrix,
  PdfPage,
  PdfPathOp,
  PdfShading,
  PdfStroke
} from "./model";

const STYLE_ID = "openloom-fileviewer-pdf-style";
const MAX_CANVAS_PIXELS = 24_000_000;
/** PDF 用户单位 1pt = 1/72 in，CSS 像素 1px = 1/96 in；100% 缩放按 96dpi 换算 */
const PT_TO_PX = 96 / 72;

type Ctx = CanvasRenderingContext2D;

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

function ensureStyle(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.openloom-fileviewer-pdf { position:relative; display:flex; flex-direction:column; width:100%; height:100%; min-height:0; background:#e9edf2; font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; }
.openloom-fileviewer-pdf-toolbar { flex:0 0 auto; display:flex; align-items:center; flex-wrap:wrap; padding:3px 12px 3px 8px; background:#fff; border-bottom:1px solid #dfe3ea; font-size:12px; line-height:1.2; color:#1c2430; -webkit-user-select:none; user-select:none; }
.openloom-fileviewer-pdf-toolbar > * { margin:3px 8px 3px 0; }
.openloom-fileviewer-pdf-toolbar button { height:28px; padding:0 12px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; cursor:pointer; -webkit-appearance:none; appearance:none; }
.openloom-fileviewer-pdf-toolbar button:hover:not(:disabled) { border-color:#1a6dff; color:#1a6dff; background:#eaf1ff; }
.openloom-fileviewer-pdf-toolbar button:disabled { opacity:0.45; cursor:default; }
.openloom-fileviewer-pdf-toolbar select { height:28px; padding:0 4px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; }
.openloom-fileviewer-pdf-toolbar input { width:52px; height:28px; padding:0 6px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; box-sizing:border-box; }
.openloom-fileviewer-pdf-toolbar input:focus { outline:none; border-color:#1a6dff; }
.openloom-fileviewer-pdf-toolbar input:disabled { opacity:0.45; cursor:default; }
.openloom-fileviewer-pdf-page { min-width:72px; text-align:center; color:#667085; }
.openloom-fileviewer-pdf-scroll { position:relative; flex:1 1 auto; min-height:0; overflow:auto; padding:16px; box-sizing:border-box; -webkit-overflow-scrolling:touch; overscroll-behavior:contain; touch-action:pan-x pan-y; }
.openloom-fileviewer-pdf-holder { position:relative; margin:0 auto 16px; background:#fff; box-shadow:0 1px 3px rgba(16,24,40,0.12), 0 6px 18px rgba(16,24,40,0.10); }
.openloom-fileviewer-pdf-holder:last-child { margin-bottom:0; }
.openloom-fileviewer-pdf-holder canvas { display:block; }
.openloom-fileviewer-pdf-links { position:absolute; left:0; top:0; right:0; bottom:0; pointer-events:none; }
.openloom-fileviewer-pdf-link { position:absolute; display:block; pointer-events:auto; cursor:pointer; border-radius:2px; background:transparent; text-decoration:none; -webkit-tap-highlight-color:rgba(26,109,255,0.15); }
.openloom-fileviewer-pdf-link:hover { background:rgba(26,109,255,0.12); box-shadow:inset 0 0 0 1px rgba(26,109,255,0.35); }
.openloom-fileviewer-pdf-link:focus-visible { outline:2px solid #1a6dff; outline-offset:1px; }
.openloom-fileviewer-pdf-empty { display:flex; align-items:center; justify-content:center; height:100%; color:#667085; font-size:13px; }
.openloom-fileviewer-pdf-hint { margin-left:auto; color:#98a2b3; font-size:11px; }
@media (max-width: 640px) {
  .openloom-fileviewer-pdf-toolbar { padding:2px 8px 2px 4px; font-size:13px; }
  .openloom-fileviewer-pdf-toolbar > * { margin:3px 6px 3px 0; }
  .openloom-fileviewer-pdf-toolbar button { height:30px; padding:0 10px; font-size:13px; }
  .openloom-fileviewer-pdf-toolbar select { height:30px; font-size:13px; }
  .openloom-fileviewer-pdf-toolbar input { height:30px; width:44px; font-size:13px; }
  .openloom-fileviewer-pdf-scroll { padding:8px; }
  .openloom-fileviewer-pdf-holder { margin-bottom:8px; }
  .openloom-fileviewer-pdf-hint { display:none; }
}
@media (pointer: coarse) {
  .openloom-fileviewer-pdf-toolbar button { min-height:32px; }
  .openloom-fileviewer-pdf-toolbar select { min-height:32px; }
  .openloom-fileviewer-pdf-toolbar input { min-height:32px; }
}
`;
  document.head.appendChild(style);
}

function transformPoint(m: PdfMatrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function mulMat(m: PdfMatrix, n: PdfMatrix): PdfMatrix {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5]
  ];
}

function pathBounds(ops: PdfPathOp[]): [number, number, number, number] | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const add = (x: number, y: number): void => {
    if (!isFinite(x) || !isFinite(y)) return;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  for (const op of ops) {
    if (op[0] === "m" || op[0] === "l") add(op[1], op[2]);
    else if (op[0] === "c") {
      add(op[1], op[2]);
      add(op[3], op[4]);
      add(op[5], op[6]);
    }
  }
  if (!(maxX >= minX) || !(maxY >= minY)) return null;
  return [minX, minY, maxX, maxY];
}

function buildPath(ctx: Ctx, ops: PdfPathOp[]): void {
  ctx.beginPath();
  for (const op of ops) {
    if (op[0] === "m") ctx.moveTo(op[1], op[2]);
    else if (op[0] === "l") ctx.lineTo(op[1], op[2]);
    else if (op[0] === "c") ctx.bezierCurveTo(op[1], op[2], op[3], op[4], op[5], op[6]);
    else ctx.closePath();
  }
}

function setBlend(ctx: Ctx, blend: string | undefined): void {
  if (!blend) return;
  try {
    ctx.globalCompositeOperation = blend as GlobalCompositeOperation;
    if (ctx.globalCompositeOperation !== blend) ctx.globalCompositeOperation = "source-over";
  } catch {
    /* ignore */
  }
}

function cssFont(font: PdfFontDesc, size: number): string {
  return `${font.italic ? "italic " : ""}${font.bold ? "bold " : ""}${Math.max(0.01, size)}px ${font.family}`;
}

function pageTransformMatrix(page: PdfPage): PdfMatrix {
  const [x0, y0, x1, y1] = page.box;
  switch (page.rotation) {
    case 90:
      return [0, 1, 1, 0, -y0, -x0];
    case 180:
      return [-1, 0, 0, 1, x1, -y0];
    case 270:
      return [0, -1, -1, 0, y1, x1];
    default:
      return [1, 0, 0, -1, -x0, y1];
  }
}

function applyPageTransform(ctx: Ctx, page: PdfPage): void {
  const m = pageTransformMatrix(page);
  ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
}

/** 在页面容器内叠加透明链接热区层（百分比定位，随缩放自动对齐画布） */
function ensureLinksLayer(holder: HTMLElement, page: PdfPage): void {
  if (!page.links || page.links.length === 0) return;
  if (holder.querySelector(".openloom-fileviewer-pdf-links")) return;
  const pageW = Math.max(1, page.width);
  const pageH = Math.max(1, page.height);
  const m = pageTransformMatrix(page);
  const layer = document.createElement("div");
  layer.className = "openloom-fileviewer-pdf-links";
  for (const link of page.links) {
    const url = safeExternalUrl(link.url);
    if (!url) continue;
    const [x0, y0, x1, y1] = link.rect;
    const corners = [
      transformPoint(m, x0, y0),
      transformPoint(m, x1, y0),
      transformPoint(m, x1, y1),
      transformPoint(m, x0, y1)
    ];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [px, py] of corners) {
      if (!isFinite(px) || !isFinite(py)) continue;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    if (!isFinite(minX) || !isFinite(minY) || !isFinite(maxX) || !isFinite(maxY)) continue;
    minX = Math.max(0, Math.min(pageW, minX));
    maxX = Math.max(0, Math.min(pageW, maxX));
    minY = Math.max(0, Math.min(pageH, minY));
    maxY = Math.max(0, Math.min(pageH, maxY));
    if (!(maxX > minX) || !(maxY > minY)) continue;
    const a = document.createElement("a");
    a.className = "openloom-fileviewer-pdf-link";
    a.href = url;
    a.rel = "noopener noreferrer";
    a.setAttribute("aria-label", `打开链接：${url}`);
    a.style.left = `${(minX / pageW) * 100}%`;
    a.style.top = `${(minY / pageH) * 100}%`;
    a.style.width = `${((maxX - minX) / pageW) * 100}%`;
    a.style.height = `${((maxY - minY) / pageH) * 100}%`;
    a.addEventListener("click", e => {
      e.preventDefault();
      e.stopPropagation();
      openExternalLinkConfirm({ url });
    });
    a.addEventListener("dblclick", e => e.stopPropagation());
    layer.appendChild(a);
  }
  if (layer.firstChild) holder.appendChild(layer);
}

function gradientForColorStop(ctx: Ctx, shading: PdfShading, matrix: PdfMatrix): CanvasGradient | null {
  const det = matrix[0] * matrix[3] - matrix[1] * matrix[2];
  const scale = Math.sqrt(Math.abs(det));
  try {
    let grad: CanvasGradient;
    if (shading.kind === "axial") {
      const p0 = transformPoint(matrix, shading.x0, shading.y0);
      const p1 = transformPoint(matrix, shading.x1, shading.y1);
      if (!isFinite(p0[0]) || !isFinite(p0[1]) || !isFinite(p1[0]) || !isFinite(p1[1])) return null;
      if (p0[0] === p1[0] && p0[1] === p1[1]) return null;
      grad = ctx.createLinearGradient(p0[0], p0[1], p1[0], p1[1]);
    } else {
      const c0 = transformPoint(matrix, shading.x0, shading.y0);
      const c1 = transformPoint(matrix, shading.x1, shading.y1);
      const r0 = Math.max(0, shading.r0 * scale);
      const r1 = Math.max(0, shading.r1 * scale);
      if (!isFinite(c0[0]) || !isFinite(c0[1]) || !isFinite(c1[0]) || !isFinite(c1[1])) return null;
      if (r0 <= 0 && r1 <= 0) return null;
      grad = ctx.createRadialGradient(c0[0], c0[1], r0, c1[0], c1[1], r1);
    }
    for (const stop of shading.stops) {
      const pos = Math.max(0, Math.min(1, stop.pos));
      grad.addColorStop(pos, stop.color);
    }
    return grad;
  } catch {
    return null;
  }
}

function applyStroke(ctx: Ctx, stroke: PdfStroke): void {
  ctx.strokeStyle = stroke.color;
  ctx.lineWidth = Math.max(0.01, stroke.width);
  ctx.lineCap = stroke.cap === 1 ? "round" : stroke.cap === 2 ? "square" : "butt";
  ctx.lineJoin = stroke.join === 1 ? "round" : stroke.join === 2 ? "bevel" : "miter";
  ctx.miterLimit = Math.max(1, stroke.miter || 10);
  try {
    if (stroke.dash && stroke.dash.length > 0) ctx.setLineDash(stroke.dash);
    else ctx.setLineDash([]);
    ctx.lineDashOffset = stroke.phase || 0;
  } catch {
    /* ignore */
  }
  ctx.stroke();
}

type ImageEntry = { state: "ready"; source: CanvasImageSource } | { state: "loading" } | { state: "error" };

interface PdfImageHit {
  asset: string;
  /** 变换后图片四角（CSS 像素坐标，顺序：左上、右上、右下、左下） */
  points: [number, number][];
}

interface DrawEnv {
  doc: PdfDoc;
  host: RenderHost;
  imageEntries: Map<string, ImageEntry>;
  pendingImgs: HTMLImageElement[];
  warnOnce: (code: string, message: string) => void;
  isDestroyed: () => boolean;
  onImagePending: () => void;
  resolveImage: (assetId: string) => CanvasImageSource | null;
  /** 当前页面（CSS 像素）总变换：zoom × 页面旋转/翻转 */
  baseMatrix: PdfMatrix;
  imageHits: PdfImageHit[];
}

function drawUprightLabel(ctx: Ctx, text: string, x: number, y: number, size: number, color: string): void {
  if (!(size > 0) || !text) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.transform(1, 0, 0, -1, 0, 0);
  ctx.font = `${size}px sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = color;
  ctx.fillText(text, 0, 0);
  ctx.restore();
}

function drawImagePlaceholder(ctx: Ctx, matrix: PdfMatrix, label: string): void {
  const corners = [
    transformPoint(matrix, 0, 0),
    transformPoint(matrix, 1, 0),
    transformPoint(matrix, 1, 1),
    transformPoint(matrix, 0, 1)
  ];
  ctx.save();
  buildPath(ctx, [
    ["m", corners[0][0], corners[0][1]],
    ["l", corners[1][0], corners[1][1]],
    ["l", corners[2][0], corners[2][1]],
    ["l", corners[3][0], corners[3][1]],
    ["h"]
  ]);
  ctx.fillStyle = "rgba(241,244,248,0.9)";
  ctx.fill();
  ctx.strokeStyle = "#b8c2d0";
  ctx.lineWidth = 1;
  try {
    ctx.setLineDash([4, 3]);
  } catch {
    /* ignore */
  }
  ctx.stroke();
  try {
    ctx.setLineDash([]);
  } catch {
    /* ignore */
  }
  const b = pathBounds([
    ["m", corners[0][0], corners[0][1]],
    ["l", corners[1][0], corners[1][1]],
    ["l", corners[2][0], corners[2][1]],
    ["l", corners[3][0], corners[3][1]]
  ]);
  if (b) {
    const bw = b[2] - b[0];
    const bh = b[3] - b[1];
    const size = Math.min(bw * 0.14, bh * 0.14, 18);
    if (size >= 5 && bw > 40 && bh > 16) {
      drawUprightLabel(ctx, label, (b[0] + b[2]) / 2, (b[1] + b[3]) / 2, size, "#667085");
    }
  }
  ctx.restore();
}

function drawCommands(ctx: Ctx, commands: PdfCommand[], env: DrawEnv, page: PdfPage): void {
  let saveDepth = 0;
  for (const cmd of commands) {
    if (env.isDestroyed()) break;
    switch (cmd.op) {
      case "save":
        ctx.save();
        saveDepth++;
        break;
      case "restore":
        if (saveDepth > 0) {
          ctx.restore();
          saveDepth--;
        }
        break;
      case "clip":
        try {
          buildPath(ctx, cmd.path);
          ctx.clip(cmd.evenOdd ? "evenodd" : "nonzero");
        } catch {
          /* ignore */
        }
        break;
      case "paint": {
        if (!cmd.fill && !cmd.stroke) break;
        ctx.save();
        setBlend(ctx, cmd.blend);
        try {
          buildPath(ctx, cmd.path);
          if (cmd.fill) {
            ctx.fillStyle = cmd.fill;
            ctx.fill(cmd.evenOdd ? "evenodd" : "nonzero");
          }
          if (cmd.stroke) applyStroke(ctx, cmd.stroke);
        } catch {
          /* ignore */
        }
        ctx.restore();
        break;
      }
      case "fillShading": {
        ctx.save();
        setBlend(ctx, cmd.blend);
        try {
          const grad = gradientForColorStop(ctx, cmd.shading, cmd.matrix);
          if (grad) {
            buildPath(ctx, cmd.path);
            ctx.clip(cmd.evenOdd ? "evenodd" : "nonzero");
            const b = pathBounds(cmd.path);
            if (b) {
              ctx.fillStyle = grad;
              ctx.fillRect(b[0], b[1], b[2] - b[0], b[3] - b[1]);
            }
          }
        } catch {
          /* ignore */
        }
        ctx.restore();
        break;
      }
      case "shading": {
        ctx.save();
        setBlend(ctx, cmd.blend);
        if (typeof cmd.alpha === "number" && cmd.alpha < 1) ctx.globalAlpha = Math.max(0, cmd.alpha);
        try {
          const grad = gradientForColorStop(ctx, cmd.shading, cmd.matrix);
          if (grad) {
            const [x0, y0, x1, y1] = page.box;
            ctx.fillStyle = grad;
            ctx.fillRect(x0 - 1, y0 - 1, x1 - x0 + 2, y1 - y0 + 2);
          }
        } catch {
          /* ignore */
        }
        ctx.restore();
        break;
      }
      case "image": {
        const source = env.resolveImage(cmd.asset);
        if (!source) break;
        ctx.save();
        setBlend(ctx, cmd.blend);
        if (typeof cmd.alpha === "number" && cmd.alpha < 1) ctx.globalAlpha = Math.max(0, cmd.alpha);
        try {
          const m = mulMat(cmd.matrix, [1, 0, 0, -1, 0, 1]);
          ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
          ctx.drawImage(source, 0, 0, 1, 1);
          const total = mulMat(env.baseMatrix, m);
          env.imageHits.push({
            asset: cmd.asset,
            points: [
              transformPoint(total, 0, 0),
              transformPoint(total, 1, 0),
              transformPoint(total, 1, 1),
              transformPoint(total, 0, 1)
            ]
          });
        } catch {
          /* ignore */
        }
        ctx.restore();
        break;
      }
      case "imagePlaceholder":
        ctx.save();
        try {
          drawImagePlaceholder(ctx, cmd.matrix, cmd.label);
        } catch {
          /* ignore */
        }
        ctx.restore();
        break;
      case "text": {
        if (!(cmd.fontSize > 0) || Math.abs(cmd.hScale) < 1e-6) break;
        ctx.save();
        setBlend(ctx, cmd.blend);
        try {
          const m = cmd.matrix;
          ctx.transform(m[0], m[1], -m[2], -m[3], m[4], m[5]);
          ctx.scale(cmd.hScale, 1);
          if (cmd.rise) ctx.translate(0, -cmd.rise);
          ctx.font = cssFont(cmd.font, cmd.fontSize);
          ctx.textAlign = "left";
          ctx.textBaseline = "alphabetic";
          const mode = cmd.renderMode;
          const doStroke = mode === 1 || mode === 2 || mode === 5 || mode === 6;
          const doFill = !doStroke || mode === 2 || mode === 6;
          if (doFill) ctx.fillStyle = cmd.color;
          if (doStroke) {
            ctx.strokeStyle = cmd.strokeColor ?? cmd.color;
            ctx.lineWidth = Math.max(0.01, cmd.strokeWidth ?? 1);
            ctx.lineJoin = "round";
            ctx.lineCap = "round";
          }
          for (const g of cmd.glyphs) {
            const x = g.x / cmd.hScale;
            if (doFill) ctx.fillText(g.text, x, 0);
            if (doStroke) ctx.strokeText(g.text, x, 0);
          }
        } catch {
          /* ignore */
        }
        ctx.restore();
        break;
      }
    }
  }
  while (saveDepth > 0) {
    ctx.restore();
    saveDepth--;
  }
}

export function createPdfRenderer(doc: PdfDoc, host: RenderHost): Renderer {
  ensureStyle();
  let destroyed = false;
  let current = 0;
  let zoomMode: "fit" | number = 1;
  let zoomInitialized = false;
  let frameHandle: number | null = null;
  let io: IntersectionObserver | null = null;
  let ro: ResizeObserver | null = null;
  let pinching = false;
  let prewarm: PagePrewarm | null = null;

  interface PageEl {
    holder: HTMLDivElement;
    canvas: HTMLCanvasElement | null;
    filled: boolean;
    renderedZoom: number;
    imageHits: PdfImageHit[];
  }
  const pageEls: PageEl[] = [];
  /** 当前仍有异步图片处于加载中的页 */
  const pendingPages = new Set<number>();

  const root = document.createElement("div");
  root.className = "openloom-fileviewer-pdf";
  root.style.cssText = "position:relative;display:flex;flex-direction:column;width:100%;height:100%;min-height:0;background:#e9edf2;";

  const toolbar = document.createElement("div");
  toolbar.className = "openloom-fileviewer-pdf-toolbar";

  const pageLabel = document.createElement("span");
  pageLabel.className = "openloom-fileviewer-pdf-page";

  const gotoInput = document.createElement("input");
  gotoInput.type = "text";
  gotoInput.inputMode = "numeric";
  gotoInput.className = "openloom-fileviewer-pdf-goto-input";
  gotoInput.placeholder = "页码";
  gotoInput.setAttribute("aria-label", "跳转到页码");
  const gotoBtn = document.createElement("button");
  gotoBtn.type = "button";
  gotoBtn.textContent = "跳转";

  const zoomSelect = document.createElement("select");
  zoomSelect.setAttribute("aria-label", "缩放比例");
  for (const [label, value] of [
    ["适应窗口", "fit"],
    ["50%", "0.5"],
    ["75%", "0.75"],
    ["100%", "1"],
    ["125%", "1.25"],
    ["150%", "1.5"],
    ["200%", "2"],
    ["300%", "3"]
  ] as const) {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = label;
    zoomSelect.appendChild(opt);
  }
  zoomSelect.value = "1";

  const hint = document.createElement("span");
  hint.className = "openloom-fileviewer-pdf-hint";
  hint.textContent = "← → 翻页 · 连续滚动 · 双击图片放大";

  toolbar.append(pageLabel, gotoInput, gotoBtn, zoomSelect, hint);

  const pageLoading = createLoadingIndicator({ variant: "floating", label: "正在渲染页面…" });

  const scroll = document.createElement("div");
  scroll.className = "openloom-fileviewer-pdf-scroll";
  scroll.style.cssText = "flex:1 1 auto;min-height:0;overflow:auto;box-sizing:border-box;";
  root.append(toolbar, scroll);
  host.container.appendChild(root);
  const pageBadge = createPageBadge(root);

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
  /** 本次页面渲染是否遇到仍在加载中的图片 */
  let renderHadPending = false;

  function setPageLoading(show: boolean): void {
    if (show) {
      if (pageLoading.element.parentNode !== root) root.appendChild(pageLoading.element);
    } else if (pageLoading.element.parentNode) {
      pageLoading.element.parentNode.removeChild(pageLoading.element);
    }
  }

  function refreshPageLoading(): void {
    setPageLoading(pendingPages.size > 0);
  }

  function applySmask(img: HTMLImageElement, w: number, h: number, smask: Uint8Array): CanvasImageSource {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const cctx = canvas.getContext("2d");
      if (!cctx) return img;
      cctx.drawImage(img, 0, 0, w, h);
      const id = cctx.getImageData(0, 0, w, h);
      const d = id.data;
      const n = Math.min(w * h, smask.length);
      for (let i = 0; i < n; i++) {
        d[i * 4 + 3] = Math.round((d[i * 4 + 3] * smask[i]) / 255);
      }
      cctx.putImageData(id, 0, 0);
      return canvas;
    } catch {
      return img;
    }
  }

  function resolveImage(assetId: string): CanvasImageSource | null {
    const existing = imageEntries.get(assetId);
    if (existing) {
      if (existing.state === "loading") renderHadPending = true;
      return existing.state === "ready" ? existing.source : null;
    }
    const asset = doc.images[assetId];
    if (!asset) {
      imageEntries.set(assetId, { state: "error" });
      return null;
    }
    if (asset.kind === "raw") {
      const w = asset.width;
      const h = asset.height;
      if (!(w > 0) || !(h > 0) || asset.rgba.length < w * h * 4) {
        imageEntries.set(assetId, { state: "error" });
        warnOnce("pdf.image", "页面图像数据不完整，已跳过");
        return null;
      }
      try {
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const cctx = canvas.getContext("2d");
        if (!cctx) {
          imageEntries.set(assetId, { state: "error" });
          return null;
        }
        const bytes = new Uint8ClampedArray(w * h * 4);
        bytes.set(asset.rgba.subarray(0, w * h * 4));
        const imgData = new ImageData(bytes, w, h);
        cctx.putImageData(imgData, 0, 0);
        imageEntries.set(assetId, { state: "ready", source: canvas });
        return canvas;
      } catch {
        imageEntries.set(assetId, { state: "error" });
        warnOnce("pdf.image", "页面图像解码失败，已跳过");
        return null;
      }
    }
    // JPEG：异步通过 img 解码
    imageEntries.set(assetId, { state: "loading" });
    renderHadPending = true;
    const url = host.assets.resolve(asset.data, "image/jpeg");
    if (!url) {
      imageEntries.set(assetId, { state: "error" });
      warnOnce("pdf.image", "当前环境无法创建图像地址，页面图像已跳过");
      return null;
    }
    const img = document.createElement("img");
    img.alt = "";
    img.decoding = "async";
    pendingImgs.push(img);
    img.onload = () => {
      const idx = pendingImgs.indexOf(img);
      if (idx >= 0) pendingImgs.splice(idx, 1);
      if (destroyed || host.signal.aborted) return;
      try {
        let source: CanvasImageSource = img;
        if (asset.smask && asset.smask.length > 0) {
          source = applySmask(img, asset.width, asset.height, asset.smask);
        }
        imageEntries.set(assetId, { state: "ready", source });
      } catch {
        imageEntries.set(assetId, { state: "error" });
        warnOnce("pdf.image", "页面图像解码失败，已跳过");
      }
      scheduleRepaint();
    };
    img.onerror = () => {
      const idx = pendingImgs.indexOf(img);
      if (idx >= 0) pendingImgs.splice(idx, 1);
      if (destroyed) return;
      imageEntries.set(assetId, { state: "error" });
      warnOnce("pdf.image", "页面图像解码失败，已跳过");
      scheduleRepaint();
    };
    img.src = url;
    return null;
  }

  function updateToolbar(): void {
    pageLabel.textContent = pages.length > 0 ? `第 ${current + 1} / ${pages.length} 页` : "无页面";
    pageBadge.update(current, pages.length);
    gotoInput.disabled = pages.length <= 1;
    gotoBtn.disabled = pages.length <= 1;
  }

  function canvasScaleFor(w: number, h: number): number {
    const dpr =
      typeof window !== "undefined" && window.devicePixelRatio ? Math.min(Math.max(window.devicePixelRatio, 1), 2) : 1;
    const pixels = w * h;
    if (!(pixels > 0)) return dpr;
    return Math.max(0.5, Math.min(dpr, Math.sqrt(MAX_CANVAS_PIXELS / pixels)));
  }

  function pageBaseSize(page: PdfPage): { w: number; h: number } {
    return { w: page.width * PT_TO_PX, h: page.height * PT_TO_PX };
  }

  function availableSpace(): { w: number; h: number } {
    const pad = scrollPadding(scroll);
    return {
      w: scroll.clientWidth > 0 ? scroll.clientWidth - pad.x : 0,
      h: scroll.clientHeight > 0 ? scroll.clientHeight - pad.y : 0
    };
  }

  function currentZoom(): number {
    if (pages.length === 0) return 1;
    if (zoomMode !== "fit") return zoomMode;
    const avail = availableSpace();
    let maxW = 1;
    let maxH = 1;
    for (const p of pages) {
      const s = pageBaseSize(p);
      maxW = Math.max(maxW, s.w);
      maxH = Math.max(maxH, s.h);
    }
    const zw = avail.w > 0 ? avail.w / maxW : Infinity;
    const zh = avail.h > 0 ? avail.h / maxH : Infinity;
    const z = Math.min(zw, zh);
    return isFinite(z) && z > 0 ? Math.min(4, Math.max(0.1, z)) : 1;
  }

  function initDefaultZoom(): void {
    if (zoomInitialized || pages.length === 0) return;
    const avail = availableSpace();
    if (!isMobileViewport() && !(avail.w > 0 && avail.h > 0)) return;
    let maxW = 0;
    let maxH = 0;
    for (const p of pages) {
      const s = pageBaseSize(p);
      maxW = Math.max(maxW, s.w);
      maxH = Math.max(maxH, s.h);
    }
    if (!(maxW > 0) || !(maxH > 0)) return;
    zoomInitialized = true;
    zoomMode = shouldDefaultFit({ width: maxW, height: maxH }, { width: avail.w, height: avail.h }) ? "fit" : 1;
    zoomSelect.value = zoomMode === "fit" ? "fit" : "1";
  }

  /** 仅更新页面容器与画布的 CSS 尺寸（捏合过程中手势即时生效，不重绘像素） */
  function applyZoom(): void {
    if (pages.length === 0) return;
    const z = currentZoom();
    for (let i = 0; i < pageEls.length; i++) {
      const el = pageEls[i];
      const page = pages[i];
      if (!el || !page) continue;
      const base = pageBaseSize(page);
      const cssW = Math.max(1, Math.round(base.w * z));
      const cssH = Math.max(1, Math.round(base.h * z));
      el.holder.style.width = `${cssW}px`;
      el.holder.style.height = `${cssH}px`;
      if (el.canvas) {
        el.canvas.style.width = `${cssW}px`;
        el.canvas.style.height = `${cssH}px`;
      }
    }
  }

  function renderPage(index: number): void {
    const el = pageEls[index];
    const page = pages[index];
    if (!el || !page || destroyed) return;
    const z = currentZoom();
    const drawScale = z * PT_TO_PX;
    const cssW = Math.max(1, Math.round(page.width * drawScale));
    const cssH = Math.max(1, Math.round(page.height * drawScale));
    el.holder.style.width = `${cssW}px`;
    el.holder.style.height = `${cssH}px`;
    let canvas = el.canvas;
    let ctx: CanvasRenderingContext2D | null = null;
    if (!canvas) {
      clearChildren(el.holder);
      const created = createScaledCanvas(cssW, cssH, { scale: canvasScaleFor(cssW, cssH) });
      canvas = created.canvas;
      ctx = created.ctx;
      el.holder.appendChild(canvas);
      el.canvas = canvas;
      ensureLinksLayer(el.holder, page);
    } else {
      const scale = canvasScaleFor(cssW, cssH);
      canvas.width = Math.max(1, Math.round(cssW * scale));
      canvas.height = Math.max(1, Math.round(cssH * scale));
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      ctx = canvas.getContext("2d");
      if (!ctx) throw new OpenLoomFileViewerError("PARSE_FAILED", "当前环境不支持 Canvas 2D 渲染");
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
    }
    const hits: PdfImageHit[] = [];
    el.imageHits = hits;
    el.filled = true;
    el.renderedZoom = z;
    renderHadPending = false;
    const baseMatrix = mulMat([drawScale, 0, 0, drawScale, 0, 0], pageTransformMatrix(page));
    ctx.save();
    try {
      ctx.scale(drawScale, drawScale);
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, page.width, page.height);
      ctx.save();
      applyPageTransform(ctx, page);
      drawCommands(
        ctx,
        page.commands,
        {
          doc,
          host,
          imageEntries,
          pendingImgs,
          warnOnce,
          isDestroyed: () => destroyed,
          onImagePending: () => {
            renderHadPending = true;
          },
          resolveImage,
          baseMatrix,
          imageHits: hits
        },
        page
      );
      ctx.restore();
    } catch {
      warnOnce("pdf.page_failed", "页面渲染失败，已显示空白页");
    }
    ctx.restore();
    if (renderHadPending) pendingPages.add(index);
    else pendingPages.delete(index);
    refreshPageLoading();
  }

  function repaintStale(): void {
    if (destroyed || pinching) return;
    const z = currentZoom();
    for (let i = 0; i < pageEls.length; i++) {
      const el = pageEls[i];
      if (!el || !el.filled) continue;
      if (Math.abs(el.renderedZoom - z) > 1e-6 || pendingPages.has(i)) renderPage(i);
    }
    refreshPageLoading();
  }

  function scheduleRepaint(): void {
    if (destroyed || pinching) return;
    if (frameHandle !== null) return;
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
    current = next;
    updateToolbar();
    const el = pageEls[next];
    if (!el) return;
    const paddingTop =
      typeof getComputedStyle === "function" ? parseFloat(getComputedStyle(scroll).paddingTop) || 0 : 0;
    scroll.scrollTop = Math.max(0, el.holder.offsetTop - paddingTop);
    if (!el.filled) renderPage(next);
    prewarm?.notify();
  }

  function updateCurrentPageFromScroll(): void {
    if (pages.length === 0 || pageEls.length === 0) return;
    let hasGeometry = false;
    for (const p of pageEls) {
      if (p.holder.offsetTop !== 0 || p.holder.offsetHeight !== 0) {
        hasGeometry = true;
        break;
      }
    }
    if (!hasGeometry) return;
    const probe = scroll.scrollTop + Math.max(1, scroll.clientHeight * 0.35);
    let idx = 0;
    for (let i = 0; i < pageEls.length; i++) {
      if (pageEls[i].holder.offsetTop <= probe) idx = i;
      else break;
    }
    if (idx !== current) {
      current = idx;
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

  gotoInput.addEventListener("keydown", e => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitGoto();
    }
  });
  gotoBtn.addEventListener("click", commitGoto);

  function openImageAt(hit: PdfImageHit, pageIndex: number): void {
    const entry = imageEntries.get(hit.asset);
    const asset = doc.images[hit.asset];
    let source: ImageLightboxSource | null = null;
    if (entry && entry.state === "ready") {
      source = entry.source;
    } else if (asset && asset.kind === "jpeg") {
      source = { data: asset.data, mime: "image/jpeg", width: asset.width, height: asset.height };
    }
    if (!source) return;
    const pageText = pages.length > 1 ? ` · 第 ${pageIndex + 1} 页` : "";
    openImageLightbox({ source, title: `图片预览${pageText}` });
  }

  const onScrollDblClick = (e: MouseEvent): void => {
    if (destroyed || pages.length === 0) return;
    const target = e.target as Element | null;
    if (!target || typeof target.closest !== "function") return;
    const holder = target.closest(".openloom-fileviewer-pdf-holder") as HTMLElement | null;
    if (!holder) return;
    const idx = Number(holder.dataset.page ?? "-1");
    const el = pageEls[idx];
    if (!el || el.imageHits.length === 0) return;
    const rect = holder.getBoundingClientRect();
    if (!(rect.width > 0) || !(rect.height > 0)) return;
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    for (let i = el.imageHits.length - 1; i >= 0; i--) {
      if (pointInQuad(el.imageHits[i].points, x, y)) {
        openImageAt(el.imageHits[i], idx);
        return;
      }
    }
  };
  scroll.addEventListener("dblclick", onScrollDblClick);
  scroll.addEventListener("scroll", updateCurrentPageFromScroll, { passive: true });

  zoomSelect.addEventListener("change", () => {
    const v = zoomSelect.value;
    if (v !== "fit" && !isFinite(parseFloat(v))) {
      syncZoomSelect(zoomSelect, zoomMode);
      return;
    }
    zoomInitialized = true;
    zoomMode = v === "fit" ? "fit" : parseFloat(v);
    applyZoom();
    syncZoomSelect(zoomSelect, zoomMode);
    repaintStale();
  });

  // 防 Android Chrome 等浏览器在文档区横向滑到边缘继续滑时触发「右滑返回上一页」；不影响纵向滚动
  let touchStartX = 0;
  let touchStartY = 0;
  const onTouchStart = (e: TouchEvent): void => {
    if (!e.touches || e.touches.length !== 1) return;
    touchStartX = e.touches[0].clientX;
    touchStartY = e.touches[0].clientY;
  };
  const onTouchMove = (e: TouchEvent): void => {
    if (!e.touches || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - touchStartX;
    const dy = t.clientY - touchStartY;
    if (Math.abs(dx) <= 8 || Math.abs(dx) <= Math.abs(dy) * 1.2) return;
    const maxLeft = scroll.scrollWidth - scroll.clientWidth;
    const atLeftEdge = scroll.scrollLeft <= 0;
    const atRightEdge = scroll.scrollLeft >= maxLeft - 1;
    const overscrolling = (dx > 0 && atLeftEdge) || (dx < 0 && atRightEdge);
    if ((maxLeft <= 1 || overscrolling) && e.cancelable) e.preventDefault();
  };
  scroll.addEventListener("touchstart", onTouchStart, { passive: true });
  scroll.addEventListener("touchmove", onTouchMove, { passive: false });

  /** 取锚点附近（或包含锚点）的页面容器，用于捏合缩放时定位锚点所属页面 */
  function pageHolderAt(clientX: number, clientY: number): HTMLElement {
    if (pageEls.length === 0) return scroll;
    let best = pageEls[0].holder;
    let bestDist = Infinity;
    for (const p of pageEls) {
      const r = p.holder.getBoundingClientRect();
      if (!(r.width > 0) || !(r.height > 0)) continue;
      const dx = clientX < r.left ? r.left - clientX : clientX > r.right ? clientX - r.right : 0;
      const dy = clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0;
      const d = dx * dx + dy * dy;
      if (d === 0) return p.holder;
      if (d < bestDist) {
        bestDist = d;
        best = p.holder;
      }
    }
    return best;
  }

  const PINCH_MIN_ZOOM = 0.1;
  const PINCH_MAX_ZOOM = 4;
  const detachPinch = attachPinchZoom({
    target: scroll,
    enabled: () => !destroyed && pages.length > 0,
    getZoom: () => currentZoom(),
    minZoom: PINCH_MIN_ZOOM,
    maxZoom: PINCH_MAX_ZOOM,
    onStart: () => {
      pinching = true;
    },
    onZoom: (next, info) => {
      if (destroyed || pages.length === 0) return;
      const anchor = pageHolderAt(info.clientX, info.clientY);
      zoomAroundContent(scroll, anchor, info.clientX, info.clientY, () => {
        zoomInitialized = true;
        zoomMode = Math.min(PINCH_MAX_ZOOM, Math.max(PINCH_MIN_ZOOM, next));
        applyZoom();
        syncZoomSelect(zoomSelect, zoomMode);
      });
    },
    onEnd: () => {
      pinching = false;
      if (destroyed) return;
      repaintStale();
      prewarm?.notify();
    }
  });

  const detachWheelZoom = attachCtrlWheelZoom({
    target: scroll,
    enabled: () => !destroyed && pages.length > 0,
    getZoom: () => currentZoom(),
    minZoom: PINCH_MIN_ZOOM,
    maxZoom: PINCH_MAX_ZOOM,
    onZoom: info => {
      if (destroyed || pages.length === 0) return;
      const anchor = pageHolderAt(info.clientX, info.clientY);
      zoomAroundContent(scroll, anchor, info.clientX, info.clientY, () => {
        zoomInitialized = true;
        zoomMode = info.zoom;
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
  if (typeof window !== "undefined") window.addEventListener("keydown", onKeyDown);

  const onResize = (): void => {
    if (destroyed || pinching) return;
    if (!zoomInitialized) initDefaultZoom();
    applyZoom();
    repaintStale();
  };
  if (typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(onResize);
    ro.observe(scroll);
  } else if (typeof window !== "undefined") {
    window.addEventListener("resize", onResize);
  }

  function build(): void {
    if (destroyed) return;
    if (prewarm) {
      prewarm.destroy();
      prewarm = null;
    }
    if (io) {
      io.disconnect();
      io = null;
    }
    if (frameHandle !== null && frameHandle >= 0 && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(frameHandle);
    }
    frameHandle = null;
    clearChildren(scroll);
    pageEls.length = 0;
    pendingPages.clear();
    current = 0;
    updateToolbar();
    if (pages.length === 0) {
      const emptyHolder = document.createElement("div");
      emptyHolder.className = "openloom-fileviewer-pdf-holder openloom-fileviewer-pdf-holder-empty";
      emptyHolder.style.cssText =
        "margin:0 auto;padding:48px 32px;background:#fff;box-shadow:0 1px 3px rgba(16,24,40,0.12), 0 6px 18px rgba(16,24,40,0.10);";
      const empty = document.createElement("div");
      empty.className = "openloom-fileviewer-pdf-empty";
      empty.textContent = "没有可显示的页面";
      emptyHolder.appendChild(empty);
      scroll.appendChild(emptyHolder);
      setPageLoading(false);
      return;
    }
    const supportsIO = typeof IntersectionObserver !== "undefined";
    if (supportsIO) {
      io = new IntersectionObserver(
        entries => {
          if (destroyed) return;
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const idx = Number((entry.target as HTMLElement).dataset.page ?? "-1");
            const el = pageEls[idx];
            if (!el) continue;
            if (!el.filled) renderPage(idx);
            else if (!pinching && (Math.abs(el.renderedZoom - currentZoom()) > 1e-6 || pendingPages.has(idx))) {
              renderPage(idx);
            }
          }
          prewarm?.notify();
        },
        { root: scroll, rootMargin: "600px 0px 600px 0px" }
      );
    }
    pages.forEach((_, i) => {
      const holder = document.createElement("div");
      holder.className = "openloom-fileviewer-pdf-holder";
      holder.dataset.page = String(i);
      scroll.appendChild(holder);
      pageEls.push({ holder, canvas: null, filled: false, renderedZoom: 0, imageHits: [] });
      if (supportsIO && io) io.observe(holder);
    });
    initDefaultZoom();
    applyZoom();
    if (supportsIO) {
      prewarm = createPagePrewarm({
        scroll,
        count: () => pageEls.length,
        elementAt: i => pageEls[i]?.holder,
        isFilled: i => !!pageEls[i]?.filled,
        render: i => renderPage(i),
        paused: () => pinching
      });
      renderPage(0);
      prewarm.notify();
    } else pageEls.forEach((_, i) => renderPage(i));
    refreshPageLoading();
  }

  function cleanup(): void {
    if (prewarm) {
      prewarm.destroy();
      prewarm = null;
    }
    if (io) {
      io.disconnect();
      io = null;
    }
    if (ro) {
      ro.disconnect();
      ro = null;
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
    }
    scroll.removeEventListener("touchstart", onTouchStart);
    scroll.removeEventListener("touchmove", onTouchMove);
    scroll.removeEventListener("scroll", updateCurrentPageFromScroll);
    scroll.removeEventListener("dblclick", onScrollDblClick);
    detachPinch();
    detachWheelZoom();
    if (frameHandle !== null && frameHandle >= 0 && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(frameHandle);
    }
    frameHandle = null;
    for (const img of pendingImgs) {
      img.onload = null;
      img.onerror = null;
      img.src = "";
    }
    pendingImgs.length = 0;
    imageEntries.clear();
    pendingPages.clear();
    pageEls.length = 0;
    pageLoading.destroy();
    pageBadge.destroy();
  }

  return {
    render() {
      build();
    },
    resize() {
      if (destroyed) return;
      if (!zoomInitialized) initDefaultZoom();
      applyZoom();
      repaintStale();
    },
    destroy() {
      destroyed = true;
      cleanup();
      root.remove();
    }
  };
}
