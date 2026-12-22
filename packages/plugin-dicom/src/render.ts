import { createScaledCanvas, type RenderHost, type Renderer } from "@open-loom.com/fileviewer-core";
import type { DicomDoc } from "./model";

const STYLE_ID = "openloom-fileviewer-dicom-style";
const FONT_STACK = `"Segoe UI", "Microsoft YaHei", system-ui, sans-serif`;

function clearChildren(target: Element): void {
  while (target.firstChild) target.removeChild(target.firstChild);
}

function ensureStyle(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.openloom-fileviewer-dicom { position:relative; display:flex; flex-direction:column; width:100%; height:100%; min-height:0; background:#0f1419; color:#e5e7eb; font-family:${FONT_STACK}; font-size:13px; line-height:1.4; box-sizing:border-box; overflow:hidden; }
.openloom-fileviewer-dicom-toolbar { flex:0 0 auto; display:flex; align-items:center; flex-wrap:wrap; gap:8px; padding:8px 12px; background:#1b222c; border-bottom:1px solid #2b3442; box-sizing:border-box; }
.openloom-fileviewer-dicom-badge { display:inline-block; padding:2px 8px; border-radius:4px; background:#123b6d; color:#93c5fd; font-size:11px; font-weight:600; letter-spacing:0.04em; white-space:nowrap; }
.openloom-fileviewer-dicom-info { color:#9ca3af; font-size:12px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:340px; }
.openloom-fileviewer-dicom-select { height:30px; max-width:180px; padding:0 8px; border:1px solid #3a4658; border-radius:6px; background:#141a22; color:#e5e7eb; font-size:13px; box-sizing:border-box; }
.openloom-fileviewer-dicom-select:focus { outline:none; border-color:#3b82f6; }
.openloom-fileviewer-dicom-controls { display:flex; align-items:center; gap:8px; margin-left:auto; flex-wrap:wrap; }
.openloom-fileviewer-dicom-window { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
.openloom-fileviewer-dicom-window-label { color:#cbd5e1; font-size:12px; white-space:nowrap; }
.openloom-fileviewer-dicom-slider { width:120px; accent-color:#3b82f6; }
.openloom-fileviewer-dicom-value { min-width:44px; color:#9ca3af; font-size:12px; font-variant-numeric:tabular-nums; text-align:right; }
.openloom-fileviewer-dicom-btn { height:30px; padding:0 10px; border:1px solid #3a4658; border-radius:6px; background:#141a22; color:#e5e7eb; font-size:12px; font-family:inherit; cursor:pointer; white-space:nowrap; box-sizing:border-box; }
.openloom-fileviewer-dicom-btn:hover { background:#1f2937; }
.openloom-fileviewer-dicom-btn:active { background:#273244; }
.openloom-fileviewer-dicom-btn[aria-pressed="true"] { border-color:#3b82f6; color:#93c5fd; }
.openloom-fileviewer-dicom-body { position:relative; flex:1 1 auto; min-height:0; display:flex; flex-direction:column; overflow:hidden; }
.openloom-fileviewer-dicom-viewport { position:relative; flex:1 1 auto; min-height:0; overflow:auto; display:flex; align-items:flex-start; justify-content:center; padding:16px; box-sizing:border-box; background:#0b0f14; }
.openloom-fileviewer-dicom-viewport canvas { display:block; background:#000; max-width:100%; height:auto; box-shadow:0 2px 10px rgba(0,0,0,0.45); }
.openloom-fileviewer-dicom-empty { display:flex; align-items:center; justify-content:center; width:100%; min-height:160px; padding:16px; color:#94a3b8; font-size:13px; text-align:center; box-sizing:border-box; }
.openloom-fileviewer-dicom-meta { flex:0 0 auto; max-height:42%; overflow:auto; border-top:1px solid #2b3442; background:#141a22; padding:8px 12px; box-sizing:border-box; }
.openloom-fileviewer-dicom-meta[hidden] { display:none; }
.openloom-fileviewer-dicom-table { width:100%; border-collapse:collapse; font-size:12px; }
.openloom-fileviewer-dicom-table th, .openloom-fileviewer-dicom-table td { padding:4px 8px; border-bottom:1px solid #232c38; text-align:left; vertical-align:top; word-break:break-word; }
.openloom-fileviewer-dicom-table th { color:#93a4bb; font-weight:600; white-space:nowrap; }
.openloom-fileviewer-dicom-mono { font-family:Consolas, "Courier New", monospace; white-space:nowrap; color:#93c5fd; }
@media (max-width: 640px) {
  .openloom-fileviewer-dicom-toolbar { padding:6px 8px; gap:6px; }
  .openloom-fileviewer-dicom-info { max-width:100%; flex:1 1 100%; order:5; }
  .openloom-fileviewer-dicom-controls { margin-left:0; width:100%; }
  .openloom-fileviewer-dicom-slider { width:96px; }
  .openloom-fileviewer-dicom-viewport { padding:8px; }
  .openloom-fileviewer-dicom-meta { max-height:50%; }
}
@media (pointer: coarse) {
  .openloom-fileviewer-dicom-btn { min-height:32px; }
  .openloom-fileviewer-dicom-select { min-height:32px; }
}
`;
  document.head.appendChild(style);
}

function formatWindowNumber(v: number): string {
  const rounded = Math.round(v * 10) / 10;
  return String(rounded);
}

/** 仅生成画布物理像素比例上限，避免超大影像耗尽内存 */
function frameScale(w: number, h: number): number {
  const dpr = typeof window !== "undefined" && window.devicePixelRatio ? window.devicePixelRatio : 1;
  let scale = Math.min(Math.max(dpr, 1), 2);
  const maxSide = Math.max(w, h, 1);
  if (maxSide * scale > 4096) scale = 4096 / maxSide;
  return Math.max(0.05, scale);
}

/** 是否为灰度渲染模式（单样本或未解析 LUT 的调色板图像） */
function isGrayMode(doc: DicomDoc): boolean {
  return doc.samplesPerPixel < 3 || doc.photometric === "PALETTE COLOR";
}

interface GrayStats {
  min: number;
  max: number;
}

/** 扫描首帧灰度像素范围（已应用重缩放） */
function computeGrayStats(doc: DicomDoc): GrayStats | null {
  const source = doc.source;
  if (!source || source.kind !== "raw") return null;
  if (!isGrayMode(doc) || doc.width <= 0 || doc.height <= 0) return null;
  const pixels = doc.width * doc.height;
  const bps = source.bytesPerSample;
  const step = doc.samplesPerPixel * bps;
  if (pixels * step > source.data.length) return null;
  const dv = new DataView(source.data.buffer, source.data.byteOffset, source.data.byteLength);
  const signed = doc.pixelRepresentation === 1;
  const slope = doc.rescaleSlope;
  const intercept = doc.rescaleIntercept;
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < pixels; i++) {
    const off = i * step;
    const stored =
      bps === 1
        ? signed
          ? dv.getInt8(off)
          : dv.getUint8(off)
        : signed
          ? dv.getInt16(off, true)
          : dv.getUint16(off, true);
    const m = stored * slope + intercept;
    if (m < min) min = m;
    if (m > max) max = m;
  }
  if (!isFinite(min) || !isFinite(max)) return null;
  return { min, max };
}

interface WindowState {
  center: number;
  width: number;
  wcMin: number;
  wcMax: number;
  wwMax: number;
}

function resolveWindow(doc: DicomDoc, stats: GrayStats | null): WindowState {
  const min = stats ? stats.min : 0;
  const max = stats && stats.max > stats.min ? stats.max : min + 255;
  let center: number;
  let width: number;
  if (typeof doc.windowCenter === "number" && typeof doc.windowWidth === "number" && doc.windowWidth > 0) {
    center = doc.windowCenter;
    width = doc.windowWidth;
  } else {
    center = (min + max) / 2;
    width = Math.max(1, max - min);
  }
  const span = Math.max(1, max - min);
  return {
    center,
    width,
    wcMin: Math.floor(Math.min(min, center) - span * 0.25),
    wcMax: Math.ceil(Math.max(max, center) + span * 0.25),
    wwMax: Math.max(2, Math.ceil(span * 2), Math.ceil(width))
  };
}

export function createDicomRenderer(doc: DicomDoc, host: RenderHost): Renderer {
  ensureStyle();
  let destroyed = host.signal.aborted;
  let cleaned = false;
  let renderWarned = false;
  let loadSeq = 0;

  const source = doc.source;
  const frames = source
    ? source.kind === "jpeg"
      ? source.frames.length
      : doc.width > 0 && doc.height > 0
        ? Math.floor(source.data.length / (doc.width * doc.height * doc.samplesPerPixel * source.bytesPerSample))
        : 0
    : 0;
  const grayRaw = !!source && source.kind === "raw" && isGrayMode(doc);
  const grayStats = grayRaw ? computeGrayStats(doc) : null;
  let windowState: WindowState | null = grayRaw ? resolveWindow(doc, grayStats) : null;
  let currentFrame = 0;

  const root = document.createElement("div");
  root.className = "openloom-fileviewer-dicom";

  // —— 工具栏 ——
  const toolbar = document.createElement("div");
  toolbar.className = "openloom-fileviewer-dicom-toolbar";

  const badge = document.createElement("span");
  badge.className = "openloom-fileviewer-dicom-badge";
  badge.textContent = "DICOM";
  toolbar.appendChild(badge);

  const info = document.createElement("span");
  info.className = "openloom-fileviewer-dicom-info";
  if (doc.width > 0 && doc.height > 0) {
    let text = `${doc.width}×${doc.height}`;
    if (frames > 1 || doc.totalFrames > 1) {
      text += ` · ${frames} 帧`;
      if (doc.totalFrames > frames) text += `（共 ${doc.totalFrames} 帧）`;
    }
    text += ` · ${doc.bitsAllocated} 位 · ${doc.photometric}`;
    if (doc.transferSyntaxName) text += ` · ${doc.transferSyntaxName}`;
    info.textContent = text;
  } else {
    info.textContent = "仅元数据";
  }
  toolbar.appendChild(info);

  let frameSelect: HTMLSelectElement | null = null;
  if (frames > 1) {
    const select = document.createElement("select");
    select.className = "openloom-fileviewer-dicom-select openloom-fileviewer-dicom-frame";
    select.setAttribute("aria-label", "选择帧");
    for (let i = 0; i < frames; i++) {
      const option = document.createElement("option");
      option.value = String(i);
      option.textContent = `第 ${i + 1} / ${frames} 帧`;
      select.appendChild(option);
    }
    select.value = "0";
    frameSelect = select;
    toolbar.appendChild(select);
  }

  const controls = document.createElement("div");
  controls.className = "openloom-fileviewer-dicom-controls";

  let wcInput: HTMLInputElement | null = null;
  let wwInput: HTMLInputElement | null = null;
  let wcValue: HTMLSpanElement | null = null;
  let wwValue: HTMLSpanElement | null = null;

  function syncWindowUI(): void {
    if (!windowState) return;
    if (wcInput) wcInput.value = String(Math.round(windowState.center));
    if (wwInput) wwInput.value = String(Math.round(windowState.width));
    if (wcValue) wcValue.textContent = formatWindowNumber(windowState.center);
    if (wwValue) wwValue.textContent = formatWindowNumber(windowState.width);
  }

  if (windowState) {
    const wrap = document.createElement("div");
    wrap.className = "openloom-fileviewer-dicom-window";

    const wcLabel = document.createElement("span");
    wcLabel.className = "openloom-fileviewer-dicom-window-label";
    wcLabel.textContent = "窗位";

    const wc = document.createElement("input");
    wc.type = "range";
    wc.className = "openloom-fileviewer-dicom-slider openloom-fileviewer-dicom-wc";
    wc.setAttribute("aria-label", "窗位");
    wc.min = String(windowState.wcMin);
    wc.max = String(windowState.wcMax);
    wc.step = "1";
    wc.value = String(Math.round(windowState.center));

    const wcVal = document.createElement("span");
    wcVal.className = "openloom-fileviewer-dicom-value openloom-fileviewer-dicom-wc-value";
    wcVal.textContent = formatWindowNumber(windowState.center);

    const wwLabel = document.createElement("span");
    wwLabel.className = "openloom-fileviewer-dicom-window-label";
    wwLabel.textContent = "窗宽";

    const ww = document.createElement("input");
    ww.type = "range";
    ww.className = "openloom-fileviewer-dicom-slider openloom-fileviewer-dicom-ww";
    ww.setAttribute("aria-label", "窗宽");
    ww.min = "1";
    ww.max = String(windowState.wwMax);
    ww.step = "1";
    ww.value = String(Math.round(windowState.width));

    const wwVal = document.createElement("span");
    wwVal.className = "openloom-fileviewer-dicom-value openloom-fileviewer-dicom-ww-value";
    wwVal.textContent = formatWindowNumber(windowState.width);

    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "openloom-fileviewer-dicom-btn openloom-fileviewer-dicom-window-reset";
    resetBtn.textContent = "重置窗位";

    wcInput = wc;
    wwInput = ww;
    wcValue = wcVal;
    wwValue = wwVal;

    wrap.append(wcLabel, wc, wcVal, wwLabel, ww, wwVal, resetBtn);
    controls.appendChild(wrap);
  }

  const metaToggle = document.createElement("button");
  metaToggle.type = "button";
  metaToggle.className = "openloom-fileviewer-dicom-btn openloom-fileviewer-dicom-meta-toggle";
  metaToggle.textContent = "元数据";
  metaToggle.setAttribute("aria-pressed", "false");
  controls.appendChild(metaToggle);

  toolbar.appendChild(controls);

  // —— 主体：视口 + 元数据面板 ——
  const body = document.createElement("div");
  body.className = "openloom-fileviewer-dicom-body";

  const viewport = document.createElement("div");
  viewport.className = "openloom-fileviewer-dicom-viewport";

  const metaPanel = document.createElement("div");
  metaPanel.className = "openloom-fileviewer-dicom-meta";
  metaPanel.hidden = true;

  function buildMetaPanel(): void {
    clearChildren(metaPanel);
    if (!Array.isArray(doc.tags) || doc.tags.length === 0) {
      const empty = document.createElement("div");
      empty.className = "openloom-fileviewer-dicom-empty";
      empty.textContent = "无可用元数据";
      metaPanel.appendChild(empty);
      return;
    }
    const table = document.createElement("table");
    table.className = "openloom-fileviewer-dicom-table";
    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    const headers = ["标签", "名称", "VR", "值"];
    for (let i = 0; i < headers.length; i++) {
      const th = document.createElement("th");
      th.textContent = headers[i];
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);
    table.appendChild(thead);
    const tbody = document.createElement("tbody");
    for (let i = 0; i < doc.tags.length; i++) {
      const tag = doc.tags[i];
      const tr = document.createElement("tr");
      const tdTag = document.createElement("td");
      tdTag.className = "openloom-fileviewer-dicom-mono";
      tdTag.textContent = tag.tag;
      const tdName = document.createElement("td");
      tdName.textContent = tag.name || "—";
      const tdVr = document.createElement("td");
      tdVr.textContent = tag.vr;
      const tdValue = document.createElement("td");
      tdValue.textContent = tag.value;
      tr.append(tdTag, tdName, tdVr, tdValue);
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    metaPanel.appendChild(table);
  }

  body.append(viewport, metaPanel);
  root.append(toolbar, body);
  if (!destroyed) host.container.appendChild(root);

  function warnRender(message: string): void {
    if (renderWarned) return;
    renderWarned = true;
    host.warn("dicom.render", message);
  }

  function showMessage(message: string): void {
    clearChildren(viewport);
    const empty = document.createElement("div");
    empty.className = "openloom-fileviewer-dicom-empty";
    empty.textContent = message;
    viewport.appendChild(empty);
  }

  function styleCanvas(canvas: HTMLCanvasElement): void {
    canvas.style.maxWidth = "100%";
    canvas.style.height = "auto";
    canvas.style.background = "#000";
  }

  function paintRawFrame(frameIndex: number): HTMLCanvasElement | null {
    const src = doc.source;
    if (!src || src.kind !== "raw") return null;
    if (doc.width <= 0 || doc.height <= 0) return null;
    const pixels = doc.width * doc.height;
    const bps = src.bytesPerSample;
    const frameBytes = pixels * doc.samplesPerPixel * bps;
    const baseOff = frameIndex * frameBytes;
    if (baseOff < 0 || baseOff + frameBytes > src.data.length) return null;
    let scaled;
    try {
      scaled = createScaledCanvas(doc.width, doc.height, { scale: frameScale(doc.width, doc.height) });
    } catch {
      return null;
    }
    const off = document.createElement("canvas");
    off.width = doc.width;
    off.height = doc.height;
    const octx = off.getContext("2d");
    if (!octx) return null;
    const image = octx.createImageData(doc.width, doc.height);
    const outData = image.data;
    const data = src.data;

    if (grayRaw && windowState) {
      const wc = windowState.center;
      const ww = Math.max(1, windowState.width);
      const lower = wc - ww / 2;
      const inv = 1 / ww;
      const invert = doc.photometric === "MONOCHROME1";
      const slope = doc.rescaleSlope;
      const intercept = doc.rescaleIntercept;
      const signed = doc.pixelRepresentation === 1;
      const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
      const step = doc.samplesPerPixel * bps;
      for (let i = 0; i < pixels; i++) {
        const p = baseOff + i * step;
        const stored =
          bps === 1
            ? signed
              ? dv.getInt8(p)
              : dv.getUint8(p)
            : signed
              ? dv.getInt16(p, true)
              : dv.getUint16(p, true);
        const modality = stored * slope + intercept;
        let t = (modality - lower) * inv;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        let v = Math.round(t * 255);
        if (invert) v = 255 - v;
        const o = i * 4;
        outData[o] = v;
        outData[o + 1] = v;
        outData[o + 2] = v;
        outData[o + 3] = 255;
      }
    } else if (doc.samplesPerPixel >= 3 && doc.photometric !== "PALETTE COLOR") {
      const ybr = doc.photometric === "YBR_FULL" || doc.photometric === "YBR_FULL_422";
      for (let i = 0; i < pixels; i++) {
        const p = baseOff + i * 3 * bps;
        const c0 = bps === 1 ? data[p] : data[p + 1];
        const c1 = bps === 1 ? data[p + 1] : data[p + 3];
        const c2 = bps === 1 ? data[p + 2] : data[p + 5];
        let r = c0;
        let g = c1;
        let b = c2;
        if (ybr) {
          const cb = c1 - 128;
          const cr = c2 - 128;
          r = Math.max(0, Math.min(255, Math.round(c0 + 1.402 * cr)));
          g = Math.max(0, Math.min(255, Math.round(c0 - 0.344136 * cb - 0.714136 * cr)));
          b = Math.max(0, Math.min(255, Math.round(c0 + 1.772 * cb)));
        }
        const o = i * 4;
        outData[o] = r;
        outData[o + 1] = g;
        outData[o + 2] = b;
        outData[o + 3] = 255;
      }
    } else {
      // 调色板 / 多样本非彩色图像：按首样本灰度显示
      const signed = doc.pixelRepresentation === 1;
      const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
      const step = doc.samplesPerPixel * bps;
      for (let i = 0; i < pixels; i++) {
        const p = baseOff + i * step;
        const stored =
          bps === 1
            ? signed
              ? dv.getInt8(p)
              : dv.getUint8(p)
            : signed
              ? dv.getInt16(p, true)
              : dv.getUint16(p, true);
        const v = Math.max(0, Math.min(255, stored & 0xff));
        const o = i * 4;
        outData[o] = v;
        outData[o + 1] = v;
        outData[o + 2] = v;
        outData[o + 3] = 255;
      }
    }

    octx.putImageData(image, 0, 0);
    scaled.ctx.drawImage(off, 0, 0, doc.width, doc.height);
    const canvas = scaled.canvas;
    styleCanvas(canvas);
    return canvas;
  }

  async function paintJpegFrame(frameIndex: number): Promise<void> {
    const src = doc.source;
    if (!src || src.kind !== "jpeg" || destroyed) return;
    const seq = ++loadSeq;
    const bytes = src.frames[frameIndex];
    if (!bytes) {
      showMessage("该帧像素数据缺失");
      return;
    }
    const url = host.assets.resolve(bytes, "image/jpeg");
    if (!url) {
      warnRender("当前环境无法解码 JPEG 像素数据");
      showMessage("当前环境无法解码 JPEG 像素数据");
      return;
    }
    showMessage("正在解码影像…");
    const img = new Image();
    try {
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error("JPEG 加载失败"));
        img.src = url;
      });
    } catch {
      if (destroyed || seq !== loadSeq) return;
      warnRender("JPEG 像素解码失败");
      showMessage("JPEG 像素解码失败，无法显示该帧");
      return;
    }
    if (destroyed || seq !== loadSeq) return;
    const w = img.naturalWidth || doc.width;
    const h = img.naturalHeight || doc.height;
    if (w <= 0 || h <= 0) return;
    try {
      const scaled = createScaledCanvas(w, h, { scale: frameScale(w, h) });
      scaled.ctx.drawImage(img, 0, 0, w, h);
      const canvas = scaled.canvas;
      styleCanvas(canvas);
      clearChildren(viewport);
      viewport.appendChild(canvas);
    } catch {
      warnRender("当前环境无法创建画布，医疗影像无法绘制");
      showMessage("当前环境不支持画布绘制");
    }
  }

  function paintCurrent(): void {
    if (destroyed) return;
    if (!source || frames <= 0) {
      showMessage("该文件暂无可渲染的像素数据，仅显示元数据");
      return;
    }
    const idx = Math.min(Math.max(0, currentFrame), frames - 1);
    if (source.kind === "jpeg") {
      void paintJpegFrame(idx);
      return;
    }
    const canvas = paintRawFrame(idx);
    if (!canvas) {
      warnRender("当前像素格式暂不支持渲染");
      showMessage("当前像素格式暂不支持渲染");
      return;
    }
    clearChildren(viewport);
    viewport.appendChild(canvas);
  }

  // —— 事件绑定 ——
  const listeners: Array<{ el: EventTarget; type: string; fn: EventListener }> = [];
  function addListener(el: EventTarget, type: string, fn: EventListener): void {
    el.addEventListener(type, fn);
    listeners.push({ el, type, fn });
  }

  if (frameSelect) {
    const select = frameSelect;
    const onFrameChange: EventListener = (): void => {
      if (destroyed) return;
      const idx = parseInt(select.value, 10);
      if (isFinite(idx) && idx >= 0 && idx < frames) {
        currentFrame = idx;
        paintCurrent();
      }
    };
    addListener(select, "change", onFrameChange);
  }

  if (windowState && wcInput && wwInput) {
    const wc = wcInput;
    const ww = wwInput;
    const onWcInput: EventListener = (): void => {
      if (destroyed || !windowState) return;
      const v = parseFloat(wc.value);
      if (!isFinite(v)) return;
      windowState.center = v;
      if (wcValue) wcValue.textContent = formatWindowNumber(v);
      paintCurrent();
    };
    const onWwInput: EventListener = (): void => {
      if (destroyed || !windowState) return;
      const v = parseFloat(ww.value);
      if (!isFinite(v) || v <= 0) return;
      windowState.width = v;
      if (wwValue) wwValue.textContent = formatWindowNumber(v);
      paintCurrent();
    };
    addListener(wc, "input", onWcInput);
    addListener(ww, "input", onWwInput);

    const resetBtn = controls.querySelector(".openloom-fileviewer-dicom-window-reset");
    if (resetBtn) {
      const onReset: EventListener = (): void => {
        if (destroyed) return;
        windowState = resolveWindow(doc, grayStats);
        syncWindowUI();
        paintCurrent();
      };
      addListener(resetBtn, "click", onReset);
    }
  }

  const onMetaToggle: EventListener = (): void => {
    if (destroyed) return;
    metaPanel.hidden = !metaPanel.hidden;
    metaToggle.setAttribute("aria-pressed", metaPanel.hidden ? "false" : "true");
  };
  addListener(metaToggle, "click", onMetaToggle);

  let onHostAbort: () => void = () => {};

  function cleanup(): void {
    if (cleaned) return;
    cleaned = true;
    destroyed = true;
    loadSeq++;
    host.signal.removeEventListener("abort", onHostAbort);
    for (let i = 0; i < listeners.length; i++) {
      const l = listeners[i];
      l.el.removeEventListener(l.type, l.fn);
    }
    listeners.length = 0;
    clearChildren(viewport);
    clearChildren(metaPanel);
    clearChildren(root);
    root.remove();
  }

  onHostAbort = (): void => {
    cleanup();
  };
  if (!host.signal.aborted) {
    host.signal.addEventListener("abort", onHostAbort, { once: true });
  } else {
    destroyed = true;
    cleanup();
  }

  return {
    render(): void {
      if (destroyed) return;
      buildMetaPanel();
      paintCurrent();
    },
    resize(): void {
      // 影像按原始比例显示并受容器宽度约束，无需重绘
    },
    destroy(): void {
      cleanup();
    }
  };
}
