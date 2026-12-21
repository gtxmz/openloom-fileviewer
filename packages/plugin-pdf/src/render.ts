/** PDF 预览渲染器：工具栏翻页/缩放、Canvas 绘制 PDF 指令、异步图像解码 */
import {
  createLoadingIndicator,
  createScaledCanvas,
  isMobileViewport,
  openImageLightbox,
  pointInQuad,
  shouldDefaultFit,
  type ImageLightboxSource,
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
.openloom-fileviewer-pdf-scroll { flex:1 1 auto; min-height:0; overflow:auto; padding:16px; box-sizing:border-box; -webkit-overflow-scrolling:touch; overscroll-behavior-x:none; }
.openloom-fileviewer-pdf-holder { margin:0 auto; background:#fff; box-shadow:0 1px 3px rgba(16,24,40,0.12), 0 6px 18px rgba(16,24,40,0.10); }
.openloom-fileviewer-pdf-empty { display:flex; align-items:center; justify-content:center; height:100%; color:#667085; font-size:13px; }
.openloom-fileviewer-pdf-hint { margin-left:auto; color:#98a2b3; font-size:11px; }
@media (max-width: 640px) {
  .openloom-fileviewer-pdf-toolbar { padding:2px 8px 2px 4px; font-size:13px; }
  .openloom-fileviewer-pdf-toolbar > * { margin:3px 6px 3px 0; }
  .openloom-fileviewer-pdf-toolbar button { height:34px; padding:0 12px; font-size:13px; }
  .openloom-fileviewer-pdf-toolbar select { height:34px; font-size:13px; }
  .openloom-fileviewer-pdf-toolbar input { height:34px; font-size:13px; }
  .openloom-fileviewer-pdf-scroll { padding:8px; }
  .openloom-fileviewer-pdf-hint { display:none; }
}
@media (pointer: coarse) {
  .openloom-fileviewer-pdf-toolbar button { min-height:38px; }
  .openloom-fileviewer-pdf-toolbar select { min-height:38px; }
  .openloom-fileviewer-pdf-toolbar input { min-height:38px; }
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

  const root = document.createElement("div");
  root.className = "openloom-fileviewer-pdf";
  root.style.cssText = "position:relative;display:flex;flex-direction:column;width:100%;height:100%;min-height:0;background:#e9edf2;";

  const toolbar = document.createElement("div");
  toolbar.className = "openloom-fileviewer-pdf-toolbar";

  const prevBtn = document.createElement("button");
  prevBtn.type = "button";
  prevBtn.textContent = "上一页";
  const nextBtn = document.createElement("button");
  nextBtn.type = "button";
  nextBtn.textContent = "下一页";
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
  hint.textContent = "← → 翻页 · 滚轮翻页 · 双击图片放大";

  toolbar.append(prevBtn, pageLabel, nextBtn, gotoInput, gotoBtn, zoomSelect, hint);

  const pageLoading = createLoadingIndicator({ variant: "floating", label: "正在渲染页面…" });

  const scroll = document.createElement("div");
  scroll.className = "openloom-fileviewer-pdf-scroll";
  scroll.style.cssText = "flex:1 1 auto;min-height:0;overflow:auto;box-sizing:border-box;";
  const holder = document.createElement("div");
  holder.className = "openloom-fileviewer-pdf-holder";
  holder.style.cssText = "margin:0 auto;background:#fff;box-shadow:0 1px 3px rgba(16,24,40,0.12), 0 6px 18px rgba(16,24,40,0.10);";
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
  const imageHits: PdfImageHit[] = [];
  let pendingAssets = new Set<string>();

  function setPageLoading(show: boolean): void {
    if (show) {
      if (pageLoading.element.parentNode !== root) root.appendChild(pageLoading.element);
    } else if (pageLoading.element.parentNode) {
      pageLoading.element.parentNode.removeChild(pageLoading.element);
    }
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
      if (existing.state === "loading") pendingAssets.add(assetId);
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
    pendingAssets.add(assetId);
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
      scheduleRedraw();
    };
    img.onerror = () => {
      const idx = pendingImgs.indexOf(img);
      if (idx >= 0) pendingImgs.splice(idx, 1);
      if (destroyed) return;
      imageEntries.set(assetId, { state: "error" });
      warnOnce("pdf.image", "页面图像解码失败，已跳过");
      scheduleRedraw();
    };
    img.src = url;
    return null;
  }

  function updateToolbar(): void {
    pageLabel.textContent = pages.length > 0 ? `第 ${current + 1} / ${pages.length} 页` : "无页面";
    prevBtn.disabled = current <= 0;
    nextBtn.disabled = current >= pages.length - 1;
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

  function redraw(): void {
    frameHandle = null;
    if (destroyed) return;
    clearChildren(holder);
    imageHits.length = 0;
    pendingAssets = new Set<string>();
    updateToolbar();
    if (pages.length === 0) {
      setPageLoading(false);
      const empty = document.createElement("div");
      empty.className = "openloom-fileviewer-pdf-empty";
      empty.style.cssText = "display:flex;align-items:center;justify-content:center;height:100%;color:#667085;font-size:13px;";
      empty.textContent = "没有可显示的页面";
      holder.appendChild(empty);
      holder.style.width = "auto";
      holder.style.height = "auto";
      holder.style.padding = "48px 32px";
      return;
    }
    holder.style.padding = "";
    const page = pages[current];
    const pad = scrollPadding(scroll);
    const availW = scroll.clientWidth > 0 ? scroll.clientWidth - pad.x : 0;
    const availH = scroll.clientHeight > 0 ? scroll.clientHeight - pad.y : 0;
    const pageW = page.width * PT_TO_PX;
    const pageH = page.height * PT_TO_PX;
    if (!zoomInitialized) {
      if (isMobileViewport() || (availW > 0 && availH > 0)) {
        zoomInitialized = true;
        zoomMode = shouldDefaultFit({ width: pageW, height: pageH }, { width: availW, height: availH })
          ? "fit"
          : 1;
        zoomSelect.value = zoomMode === "fit" ? "fit" : "1";
      }
    }
    let zoom: number;
    if (zoomMode === "fit") {
      const zw = availW > 0 ? availW / pageW : Infinity;
      const zh = availH > 0 ? availH / pageH : Infinity;
      const z = Math.min(zw, zh);
      zoom = isFinite(z) && z > 0 ? Math.min(4, Math.max(0.1, z)) : 1;
    } else {
      zoom = zoomMode;
    }
    const drawScale = zoom * PT_TO_PX;
    const cssW = Math.max(1, Math.round(page.width * drawScale));
    const cssH = Math.max(1, Math.round(page.height * drawScale));
    const scaled = createScaledCanvas(cssW, cssH, { scale: canvasScaleFor(cssW, cssH) });
    holder.style.width = `${cssW}px`;
    holder.style.height = `${cssH}px`;
    holder.appendChild(scaled.canvas);
    const ctx = scaled.ctx;
    const baseMatrix = mulMat([drawScale, 0, 0, drawScale, 0, 0], pageTransformMatrix(page));
    ctx.save();
    try {
      ctx.scale(drawScale, drawScale);
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, page.width, page.height);
      ctx.save();
      applyPageTransform(ctx, page);
      drawCommands(ctx, page.commands, {
        doc,
        host,
        imageEntries,
        pendingImgs,
        warnOnce,
        isDestroyed: () => destroyed,
        onImagePending: () => scheduleRedraw(),
        resolveImage,
        baseMatrix,
        imageHits
      }, page);
      ctx.restore();
    } catch {
      warnOnce("pdf.page_failed", "页面渲染失败，已显示空白页");
    }
    ctx.restore();
    setPageLoading(pendingAssets.size > 0);
  }

  function scheduleRedraw(): void {
    if (frameHandle !== null || destroyed) return;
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

  prevBtn.addEventListener("click", () => go(-1));
  nextBtn.addEventListener("click", () => go(1));
  gotoInput.addEventListener("keydown", e => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitGoto();
    }
  });
  gotoBtn.addEventListener("click", commitGoto);

  function openImageAt(hit: PdfImageHit): void {
    const entry = imageEntries.get(hit.asset);
    const asset = doc.images[hit.asset];
    let source: ImageLightboxSource | null = null;
    if (entry && entry.state === "ready") {
      source = entry.source;
    } else if (asset && asset.kind === "jpeg") {
      source = { data: asset.data, mime: "image/jpeg", width: asset.width, height: asset.height };
    }
    if (!source) return;
    const pageText = pages.length > 1 ? ` · 第 ${current + 1} 页` : "";
    openImageLightbox({ source, title: `图片预览${pageText}` });
  }

  const onHolderDblClick = (e: MouseEvent): void => {
    if (destroyed || pages.length === 0 || imageHits.length === 0) return;
    const rect = holder.getBoundingClientRect();
    if (!(rect.width > 0) || !(rect.height > 0)) return;
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    for (let i = imageHits.length - 1; i >= 0; i--) {
      if (pointInQuad(imageHits[i].points, x, y)) {
        openImageAt(imageHits[i]);
        return;
      }
    }
  };
  holder.addEventListener("dblclick", onHolderDblClick);
  zoomSelect.addEventListener("change", () => {
    const v = zoomSelect.value;
    zoomInitialized = true;
    zoomMode = v === "fit" ? "fit" : parseFloat(v);
    redraw();
    scroll.scrollTop = 0;
  });

  // 触屏左右滑动翻页
  let touchStartX = 0;
  let touchStartY = 0;
  let touchTracking = false;
  const onTouchStart = (e: TouchEvent): void => {
    if (destroyed || !e.touches || e.touches.length !== 1) {
      touchTracking = false;
      return;
    }
    touchStartX = e.touches[0].clientX;
    touchStartY = e.touches[0].clientY;
    touchTracking = true;
  };
  const onTouchMove = (e: TouchEvent): void => {
    if (destroyed || !touchTracking || !e.touches || e.touches.length !== 1) return;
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
  const onTouchEnd = (e: TouchEvent): void => {
    if (destroyed || !touchTracking) return;
    touchTracking = false;
    const t = e.changedTouches && e.changedTouches[0];
    if (!t) return;
    if (scroll.scrollWidth > scroll.clientWidth + 1) return;
    const dx = t.clientX - touchStartX;
    const dy = t.clientY - touchStartY;
    if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.5) go(dx < 0 ? 1 : -1);
  };
  const onTouchCancel = (): void => {
    touchTracking = false;
  };
  scroll.addEventListener("touchstart", onTouchStart, { passive: true });
  scroll.addEventListener("touchmove", onTouchMove, { passive: false });
  scroll.addEventListener("touchend", onTouchEnd, { passive: true });
  scroll.addEventListener("touchcancel", onTouchCancel, { passive: true });

  // 滚轮翻页
  const WHEEL_TURN_DELTA = 50;
  const WHEEL_IDLE_MS = 200;
  let wheelAcc = 0;
  let wheelTurned = false;
  let wheelIdleTimer: ReturnType<typeof setTimeout> | null = null;
  const onWheel = (e: WheelEvent): void => {
    if (destroyed || pages.length === 0 || e.ctrlKey) return;
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? Math.max(1, scroll.clientHeight) : 1;
    const dy = e.deltaY * unit;
    if (Math.abs(dy) <= Math.abs(e.deltaX * unit)) return;
    const canScroll =
      dy > 0 ? scroll.scrollTop + scroll.clientHeight < scroll.scrollHeight - 1 : scroll.scrollTop > 0;
    if (canScroll) return;
    if (e.cancelable) e.preventDefault();
    if (wheelIdleTimer !== null) clearTimeout(wheelIdleTimer);
    wheelIdleTimer = setTimeout(() => {
      wheelIdleTimer = null;
      wheelAcc = 0;
      wheelTurned = false;
    }, WHEEL_IDLE_MS);
    if (wheelTurned) return;
    if (wheelAcc !== 0 && Math.sign(wheelAcc) !== Math.sign(dy)) wheelAcc = 0;
    wheelAcc += dy;
    if (Math.abs(wheelAcc) < WHEEL_TURN_DELTA) return;
    wheelTurned = true;
    wheelAcc = 0;
    go(dy > 0 ? 1 : -1);
  };
  scroll.addEventListener("wheel", onWheel, { passive: false });

  const onKeyDown = (e: KeyboardEvent): void => {
    if (destroyed) return;
    const target = e.target as HTMLElement | null;
    if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
    if (e.key === "ArrowLeft" || e.key === "PageUp") go(-1);
    else if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") go(1);
  };
  if (typeof window !== "undefined") window.addEventListener("keydown", onKeyDown);

  const onResize = (): void => {
    if (zoomMode === "fit" || !zoomInitialized) scheduleRedraw();
  };
  let ro: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(onResize);
    ro.observe(scroll);
  } else if (typeof window !== "undefined") {
    window.addEventListener("resize", onResize);
  }

  function cleanup(): void {
    scroll.removeEventListener("touchstart", onTouchStart);
    scroll.removeEventListener("touchmove", onTouchMove);
    scroll.removeEventListener("touchend", onTouchEnd);
    scroll.removeEventListener("touchcancel", onTouchCancel);
    scroll.removeEventListener("wheel", onWheel);
    holder.removeEventListener("dblclick", onHolderDblClick);
    if (wheelIdleTimer !== null) {
      clearTimeout(wheelIdleTimer);
      wheelIdleTimer = null;
    }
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
    imageHits.length = 0;
    pageLoading.destroy();
  }

  return {
    render() {
      redraw();
    },
    resize() {
      redraw();
    },
    destroy() {
      destroyed = true;
      cleanup();
      root.remove();
    }
  };
}
