import type { RenderHost, Renderer } from "@open-loom.com/fileviewer-core";
import type { MediaDoc } from "./model";

const STYLE_ID = "openloom-fileviewer-media-style";

function clearChildren(target: Element): void {
  while (target.firstChild) target.removeChild(target.firstChild);
}

function ensureStyle(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.openloom-fileviewer-media { position:relative; display:flex; flex-direction:column; width:100%; height:100%; min-height:0; background:#14181f; color:#e6edf3; font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; box-sizing:border-box; }
.openloom-fileviewer-media-toolbar { flex:0 0 auto; display:flex; align-items:center; flex-wrap:wrap; padding:6px 14px; background:#1b212b; border-bottom:1px solid #2a323f; font-size:12px; line-height:1.3; color:#9aa7b8; -webkit-user-select:none; user-select:none; box-sizing:border-box; }
.openloom-fileviewer-media-info { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; letter-spacing:0.02em; }
.openloom-fileviewer-media-body { flex:1 1 auto; min-height:0; display:flex; align-items:center; justify-content:center; padding:24px; box-sizing:border-box; overflow:auto; touch-action:pan-x pan-y; }
.openloom-fileviewer-media-card { width:100%; max-width:560px; padding:20px 20px 22px; border-radius:14px; background:#1b212b; border:1px solid #2a323f; box-shadow:0 10px 30px rgba(0,0,0,0.35); box-sizing:border-box; }
.openloom-fileviewer-media-card-title { margin:0 0 14px; font-size:14px; font-weight:600; color:#e6edf3; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.openloom-fileviewer-media-audio { display:block; width:100%; }
.openloom-fileviewer-media-video { display:block; max-width:100%; max-height:100%; width:auto; height:auto; border-radius:8px; background:#000; box-shadow:0 10px 30px rgba(0,0,0,0.4); }
.openloom-fileviewer-media-message { display:flex; flex-direction:column; align-items:center; max-width:420px; padding:24px 28px; border-radius:12px; background:#1b212b; border:1px solid #2a323f; text-align:center; box-sizing:border-box; }
.openloom-fileviewer-media-message-title { font-size:14px; line-height:1.5; color:#ffb4a8; word-break:break-word; overflow-wrap:break-word; }
@media (max-width: 640px) {
  .openloom-fileviewer-media-toolbar { padding:5px 10px; font-size:12px; }
  .openloom-fileviewer-media-body { padding:12px; }
  .openloom-fileviewer-media-card { padding:14px 14px 16px; border-radius:12px; }
  .openloom-fileviewer-media-card-title { margin-bottom:10px; font-size:13px; }
  .openloom-fileviewer-media-video { border-radius:6px; }
  .openloom-fileviewer-media-message { padding:18px 16px; }
}
`;
  document.head.appendChild(style);
}

/** 文件大小格式化：B / KB / MB / GB */
export function formatMediaSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb >= 100 ? Math.round(kb) : kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  return `${gb >= 100 ? Math.round(gb) : gb.toFixed(1)} GB`;
}

function baseName(name: string | undefined): string {
  if (!name) return "";
  const raw = String(name);
  const base = raw.split(/[\\/]/).pop() || "";
  return base;
}

export function createMediaRenderer(doc: MediaDoc, host: RenderHost): Renderer {
  ensureStyle();
  let destroyed = false;
  let disposed = false;
  let mounted = false;
  let mediaEl: HTMLMediaElement | null = null;

  const root = document.createElement("div");
  root.className = "openloom-fileviewer-media";

  const toolbar = document.createElement("div");
  toolbar.className = "openloom-fileviewer-media-toolbar";
  const info = document.createElement("span");
  info.className = "openloom-fileviewer-media-info";
  const kindLabel = doc.kind === "video" ? "VIDEO" : "AUDIO";
  info.textContent = `${kindLabel} · ${doc.format.toUpperCase()} · ${formatMediaSize(doc.size)}`;
  toolbar.appendChild(info);

  const body = document.createElement("div");
  body.className = "openloom-fileviewer-media-body";

  root.appendChild(toolbar);
  root.appendChild(body);
  host.container.appendChild(root);

  const onHostAbort = (): void => {
    destroyed = true;
  };
  if (host.signal.aborted) destroyed = true;
  else host.signal.addEventListener("abort", onHostAbort, { once: true });

  /** 展示可读的错误提示（不提供下载入口） */
  function showError(message: string): void {
    clearChildren(body);
    const box = document.createElement("div");
    box.className = "openloom-fileviewer-media-message";
    const title = document.createElement("div");
    title.className = "openloom-fileviewer-media-message-title";
    title.textContent = message;
    box.appendChild(title);
    body.appendChild(box);
  }

  const onMediaError = (): void => {
    if (destroyed || disposed) return;
    const upper = doc.format.toUpperCase();
    host.warn("media.decode", `媒体播放失败（${upper}）：当前浏览器不支持该媒体编码/容器，或数据已损坏`);
    showError(`当前浏览器不支持该媒体编码/容器（${upper}）`);
  };

  function mount(): void {
    if (mounted || destroyed || disposed) return;
    mounted = true;
    let url: string | null = null;
    try {
      url = host.assets.resolve(doc.data, doc.mime);
    } catch {
      url = null;
    }
    if (!url) {
      const upper = doc.format.toUpperCase();
      host.warn("media.decode", `无法创建媒体播放地址（${upper}）`);
      showError(`当前环境无法创建媒体播放地址，无法播放该文件（${upper}）`);
      return;
    }
    const isVideo = doc.kind === "video";
    const media = document.createElement(isVideo ? "video" : "audio");
    media.className = isVideo ? "openloom-fileviewer-media-video" : "openloom-fileviewer-media-audio";
    media.setAttribute("controls", "");
    // 原生控件隐藏下载按钮与菜单中的下载项（不支持该属性的浏览器会忽略）
    media.setAttribute("controlslist", "nodownload");
    media.setAttribute("preload", "metadata");
    if (isVideo) media.setAttribute("playsinline", "");
    media.addEventListener("error", onMediaError);
    mediaEl = media;
    if (isVideo) {
      body.appendChild(media);
    } else {
      const card = document.createElement("div");
      card.className = "openloom-fileviewer-media-card";
      const title = document.createElement("div");
      title.className = "openloom-fileviewer-media-card-title";
      title.textContent = baseName(host.name) || `${doc.format.toUpperCase()} 音频`;
      card.appendChild(title);
      card.appendChild(media);
      body.appendChild(card);
    }
    media.setAttribute("src", url);
  }

  return {
    render(): void {
      mount();
    },
    destroy(): void {
      if (disposed) return;
      disposed = true;
      destroyed = true;
      host.signal.removeEventListener("abort", onHostAbort);
      const media = mediaEl;
      mediaEl = null;
      if (media) {
        media.removeEventListener("error", onMediaError);
        try {
          if (typeof media.pause === "function") media.pause();
        } catch {
          /* 忽略：旧环境或无媒体实现时 pause 可能不可用 */
        }
        try {
          media.removeAttribute("src");
          if (typeof media.load === "function") media.load();
        } catch {
          /* 忽略：释放解码器失败不影响销毁流程 */
        }
      }
      clearChildren(body);
      root.remove();    }
  };
}
