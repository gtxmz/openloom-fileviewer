import {
  decodeTiff,
  rasterToCanvas,
  renderMetafileToCanvas,
  renderPictToCanvas,
  type RenderHost,
  type Renderer
} from "@open-loom.com/fileviewer-core";
import type { ImageDoc } from "./model";

const STYLE_ID = "openloom-fileviewer-image-style";
const ZOOM_PRESETS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4] as const;

function clearChildren(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function ensureStyle(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.openloom-fileviewer-image { position:relative; display:flex; flex-direction:column; width:100%; height:100%; min-height:0; background:#e9edf2; font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; }
.openloom-fileviewer-image-toolbar { flex:0 0 auto; display:flex; align-items:center; flex-wrap:wrap; padding:3px 12px 3px 8px; background:#fff; border-bottom:1px solid #dfe3ea; font-size:12px; line-height:1.2; color:#1c2430; -webkit-user-select:none; user-select:none; }
.openloom-fileviewer-image-toolbar > * { margin:3px 8px 3px 0; }
.openloom-fileviewer-image-toolbar button { height:28px; padding:0 12px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; cursor:pointer; -webkit-appearance:none; appearance:none; }
.openloom-fileviewer-image-toolbar button:hover:not(:disabled) { border-color:#1a6dff; color:#1a6dff; background:#eaf1ff; }
.openloom-fileviewer-image-toolbar button:disabled { opacity:0.45; cursor:default; }
.openloom-fileviewer-image-toolbar select { height:28px; padding:0 4px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; }
.openloom-fileviewer-image-info { color:#667085; }
.openloom-fileviewer-image-hint { margin-left:auto; color:#98a2b3; font-size:11px; }
.openloom-fileviewer-image-scroll { flex:1 1 auto; min-height:0; overflow:auto; padding:16px; box-sizing:border-box; -webkit-overflow-scrolling:touch; overscroll-behavior-x:none; }
.openloom-fileviewer-image-stage { display:flex; align-items:center; justify-content:center; min-width:100%; min-height:100%; box-sizing:border-box; }
.openloom-fileviewer-image-frame { position:relative; flex:0 0 auto; overflow:hidden; background:#fff; box-shadow:0 1px 3px rgba(16,24,40,0.12), 0 6px 18px rgba(16,24,40,0.10); }
.openloom-fileviewer-image-media { position:absolute; left:50%; top:50%; display:block; max-width:none; -webkit-user-drag:none; user-select:none; }
.openloom-fileviewer-image-status { display:flex; align-items:center; justify-content:center; width:100%; height:100%; min-height:160px; padding:16px 24px; box-sizing:border-box; color:#667085; font-size:13px; text-align:center; }
.openloom-fileviewer-image-status.is-error { color:#b42318; }
@media (max-width: 640px) {
  .openloom-fileviewer-image-toolbar { padding:2px 8px 2px 4px; font-size:13px; }
  .openloom-fileviewer-image-toolbar > * { margin:3px 6px 3px 0; }
  .openloom-fileviewer-image-toolbar button { height:34px; padding:0 12px; font-size:13px; }
  .openloom-fileviewer-image-toolbar select { height:34px; font-size:13px; }
  .openloom-fileviewer-image-scroll { padding:8px; }
  .openloom-fileviewer-image-hint { display:none; }
}
@media (pointer: coarse) {
  .openloom-fileviewer-image-toolbar button { min-height:38px; }
  .openloom-fileviewer-image-toolbar select { min-height:38px; }
}
`;
  document.head.appendChild(style);
}

export function createImageRenderer(doc: ImageDoc, host: RenderHost): Renderer {
  ensureStyle();
  let destroyed = false;
  let zoomMode: "fit" | number = "fit";
  let rotation = 0;
  let baseW = doc.width > 0 ? doc.width : 0;
  let baseH = doc.height > 0 ? doc.height : 0;
  let status: "loading" | "ready" | "error" = "loading";
  let mediaEl: HTMLElement | null = null;
  let observedScrollW = 0;
  let observedScrollH = 0;

  const root = document.createElement("div");
  root.className = "openloom-fileviewer-image";
  root.style.cssText = "position:relative;display:flex;flex-direction:column;width:100%;height:100%;min-height:0;background:#e9edf2;";

  const toolbar = document.createElement("div");
  toolbar.className = "openloom-fileviewer-image-toolbar";

  const infoLabel = document.createElement("span");
  infoLabel.className = "openloom-fileviewer-image-info";

  const zoomSelect = document.createElement("select");
  zoomSelect.setAttribute("aria-label", "缩放比例");
  const fitOpt = document.createElement("option");
  fitOpt.value = "fit";
  fitOpt.textContent = "适应窗口";
  zoomSelect.appendChild(fitOpt);
  for (const z of ZOOM_PRESETS) {
    const opt = document.createElement("option");
    opt.value = String(z);
    opt.textContent = `${Math.round(z * 100)}%`;
    zoomSelect.appendChild(opt);
  }

  const rotateBtn = document.createElement("button");
  rotateBtn.type = "button";
  rotateBtn.textContent = "旋转 90°";
  rotateBtn.addEventListener("click", () => rotate());

  const hint = document.createElement("span");
  hint.className = "openloom-fileviewer-image-hint";
  hint.textContent = "双击切换适应 / 100% · +/- 缩放 · R 旋转";
  toolbar.append(infoLabel, zoomSelect, rotateBtn, hint);

  const scroll = document.createElement("div");
  scroll.className = "openloom-fileviewer-image-scroll";
  scroll.style.cssText = "flex:1 1 auto;min-height:0;overflow:auto;box-sizing:border-box;";
  const stage = document.createElement("div");
  stage.className = "openloom-fileviewer-image-stage";
  stage.style.cssText = "display:flex;align-items:center;justify-content:center;min-width:100%;min-height:100%;box-sizing:border-box;";
  const frame = document.createElement("div");
  frame.className = "openloom-fileviewer-image-frame";
  stage.appendChild(frame);
  scroll.appendChild(stage);
  root.append(toolbar, scroll);
  host.container.appendChild(root);

  function updateInfo(): void {
    const dimText = baseW > 0 && baseH > 0 ? ` · ${baseW} × ${baseH}` : "";
    infoLabel.textContent = `${doc.format.toUpperCase()}${dimText}`;
    zoomSelect.value = zoomMode === "fit" ? "fit" : String(zoomMode);
    if (zoomSelect.selectedIndex < 0) zoomSelect.value = "fit";
  }

  function fail(message: string): void {
    if (destroyed) return;
    status = "error";
    host.warn("image.decode", message);
    clearChildren(frame);
    frame.style.width = "auto";
    frame.style.height = "auto";
    const box = document.createElement("div");
    box.className = "openloom-fileviewer-image-status is-error";
    box.textContent = message;
    frame.appendChild(box);
  }

  function setMedia(el: HTMLElement, w: number, h: number): void {
    if (w > 0 && h > 0) {
      baseW = w;
      baseH = h;
    }
    mediaEl = el;
    el.className = "openloom-fileviewer-image-media";
    el.style.position = "absolute";
    el.style.left = "50%";
    el.style.top = "50%";
    el.style.display = "block";
    el.style.maxWidth = "none";
    clearChildren(frame);
    frame.appendChild(el);
    status = "ready";
    updateInfo();
    layout();
  }

  function loadNativeImage(): void {
    const url = host.assets.resolve(doc.data, doc.mime);
    if (!url) {
      fail("当前环境无法创建图片地址，无法显示图片");
      return;
    }
    const img = document.createElement("img");
    img.alt = "";
    img.draggable = false;
    img.onload = () => {
      if (destroyed) return;
      setMedia(img, img.naturalWidth || doc.width, img.naturalHeight || doc.height);
    };
    img.onerror = () => {
      fail(`图片解码失败（${doc.format.toUpperCase()}）：数据可能已损坏，或当前浏览器不支持该图片格式`);
    };
    img.src = url;
  }

  function loadByCore(): void {
    if (doc.format === "tiff") {
      const raster = decodeTiff(doc.data);
      const canvas = raster ? rasterToCanvas(raster) : null;
      if (!canvas) {
        fail("TIFF 图片解码失败：数据可能已损坏或使用了不支持的压缩方式");
        return;
      }
      setMedia(canvas, doc.width, doc.height);
      return;
    }
    if (doc.format === "pict") {
      const onWarn = (code: string, message: string): void => host.warn(code, message);
      const canvas = renderPictToCanvas(doc.data, doc.width, doc.height, { scale: 1, onWarn });
      if (!canvas) {
        fail("PICT 图片解析失败：数据可能已损坏");
        return;
      }
      setMedia(canvas, doc.width, doc.height);
      return;
    }
    const onWarn = (code: string, message: string): void => host.warn(code, message);
    const canvas = renderMetafileToCanvas(doc.data, doc.width, doc.height, { scale: 1, onWarn });
    if (!canvas) {
      fail(`${doc.format.toUpperCase()} 图片解析失败：数据可能已损坏`);
      return;
    }
    setMedia(canvas, doc.width, doc.height);
  }

  function rotatedDims(): [number, number] {
    return rotation % 180 === 90 ? [baseH, baseW] : [baseW, baseH];
  }

  function fitZoom(): number {
    const rw = rotatedDims()[0];
    const rh = rotatedDims()[1];
    if (!(rw > 0) || !(rh > 0)) return 1;
    const aw = scroll.clientWidth > 0 ? scroll.clientWidth - 32 : 0;
    const ah = scroll.clientHeight > 0 ? scroll.clientHeight - 32 : 0;
    if (!(aw > 0) || !(ah > 0)) return 1;
    return Math.min(1, Math.max(0.05, Math.min(aw / rw, ah / rh)));
  }

  function layout(): void {
    if (destroyed) return;
    updateInfo();
    if (status === "error") return;
    if (status === "loading") {
      frame.style.width = "auto";
      frame.style.height = "auto";
      clearChildren(frame);
      const box = document.createElement("div");
      box.className = "openloom-fileviewer-image-status";
      box.textContent = "图片加载中…";
      frame.appendChild(box);
      return;
    }
    if (!mediaEl || !(baseW > 0) || !(baseH > 0)) return;
    const zoom = zoomMode === "fit" ? fitZoom() : zoomMode;
    const cssW = Math.max(1, Math.round(baseW * zoom));
    const cssH = Math.max(1, Math.round(baseH * zoom));
    const odd = rotation % 180 === 90;
    frame.style.width = `${odd ? cssH : cssW}px`;
    frame.style.height = `${odd ? cssW : cssH}px`;
    mediaEl.style.width = `${cssW}px`;
    mediaEl.style.height = `${cssH}px`;
    mediaEl.style.transform = `translate(-50%, -50%) rotate(${rotation}deg)`;
  }

  function rotate(): void {
    if (destroyed || status !== "ready") return;
    rotation = (rotation + 90) % 360;
    layout();
  }

  function setZoom(mode: "fit" | number): void {
    zoomMode = mode;
    layout();
  }

  function stepZoom(delta: number): void {
    if (status !== "ready") return;
    const rw = rotatedDims()[0];
    if (!(rw > 0)) return;
    const cur = zoomMode === "fit" ? fitZoom() : zoomMode;
    let best = cur;
    if (delta > 0) {
      best = ZOOM_PRESETS.find(z => z > cur + 0.001) ?? ZOOM_PRESETS[ZOOM_PRESETS.length - 1];
    } else {
      const lower = ZOOM_PRESETS.filter(z => z < cur - 0.001);
      best = lower.length > 0 ? lower[lower.length - 1] : ZOOM_PRESETS[0];
    }
    setZoom(best);
  }

  zoomSelect.addEventListener("change", () => {
    const v = zoomSelect.value;
    setZoom(v === "fit" ? "fit" : parseFloat(v));
  });

  const onDblClick = (): void => {
    if (status !== "ready") return;
    setZoom(zoomMode === "fit" ? 1 : "fit");
  };
  scroll.addEventListener("dblclick", onDblClick);

  const onKeyDown = (e: KeyboardEvent): void => {
    if (destroyed || status !== "ready") return;
    const target = e.target as HTMLElement | null;
    const tag = target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      stepZoom(1);
    } else if (e.key === "-" || e.key === "_") {
      e.preventDefault();
      stepZoom(-1);
    } else if (e.key === "0") {
      e.preventDefault();
      setZoom("fit");
    } else if (e.key === "1") {
      e.preventDefault();
      setZoom(1);
    } else if (e.key === "r" || e.key === "R") {
      e.preventDefault();
      rotate();
    }
  };
  document.addEventListener("keydown", onKeyDown);

  let resizeObserver: ResizeObserver | null = null;
  const onWindowResize = (): void => {
    if (zoomMode === "fit") layout();
  };
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => {
      if (destroyed) return;
      const w = scroll.clientWidth;
      const h = scroll.clientHeight;
      if (w === observedScrollW && h === observedScrollH) return;
      observedScrollW = w;
      observedScrollH = h;
      if (zoomMode === "fit") layout();
    });
    resizeObserver.observe(scroll);
  }
  window.addEventListener("resize", onWindowResize);

  layout();
  if (doc.format === "tiff" || doc.format === "emf" || doc.format === "wmf" || doc.format === "pict") {
    loadByCore();
  } else {
    loadNativeImage();
  }

  return {
    render(): void {
      layout();
    },
    resize(): void {
      if (zoomMode === "fit") layout();
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onWindowResize);
      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
      }
      scroll.removeEventListener("dblclick", onDblClick);
      clearChildren(root);
      root.remove();
    }
  };
}
