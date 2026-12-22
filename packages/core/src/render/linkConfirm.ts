/**
 * 外部链接安全校验与自绘确认弹窗：文档内的 http/https/mailto 超链接点击后先弹出确认框，
 * 用户确认后再在新窗口打开（不依赖浏览器原生 confirm）；样式类前缀 `.openloom-fileviewer-link-confirm`。
 */

const STYLE_ID = "openloom-fileviewer-link-confirm-style";

export interface ExternalLinkConfirmOptions {
  /** 目标链接，仅 http / https / mailto 会被接受 */
  url: string;
  /** 弹窗标题，缺省「打开外部链接？」 */
  title?: string;
  onClose?: () => void;
}

export interface ExternalLinkConfirmHandle {
  close(): void;
}

/**
 * 校验并返回可安全打开的外部链接；非 http/https/mailto 协议（如 javascript:、data:、vbscript:）、
 * 相对地址或含控制字符的地址返回 null。
 */
export function safeExternalUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const url = raw.trim();
  if (!url) return null;
  if (/[\u0000-\u001F\u007F]/.test(url)) return null;
  const proto = /^([a-z][a-z0-9+.-]*):/i.exec(url);
  if (!proto) return null;
  const scheme = proto[1].toLowerCase();
  if (scheme !== "http" && scheme !== "https" && scheme !== "mailto") return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:" && parsed.protocol !== "mailto:") return null;
    if ((parsed.protocol === "http:" || parsed.protocol === "https:") && !parsed.hostname) return null;
    if (parsed.protocol === "mailto:" && !parsed.pathname) return null;
  } catch {
    return null;
  }
  return url;
}

export function isSafeExternalUrl(raw: string | null | undefined): boolean {
  return safeExternalUrl(raw) !== null;
}

function ensureConfirmStyle(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
@keyframes openloom-fileviewer-link-confirm-in { from { opacity:0; transform:translateY(8px) scale(0.98); } to { opacity:1; transform:none; } }
@keyframes openloom-fileviewer-link-confirm-up { from { opacity:0; transform:translateY(24px); } to { opacity:1; transform:none; } }
.openloom-fileviewer-link-confirm { position:fixed; left:0; top:0; right:0; bottom:0; z-index:2147483200; display:flex; align-items:center; justify-content:center; padding:24px; box-sizing:border-box; background:rgba(15,20,28,0.48); font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; color:#1c2430; -webkit-tap-highlight-color:transparent; }
.openloom-fileviewer-link-confirm * { box-sizing:border-box; }
.openloom-fileviewer-link-confirm-dialog { width:min(440px, 100%); max-height:calc(100vh - 48px); overflow:auto; padding:20px 20px 16px; border-radius:12px; background:#fff; box-shadow:0 12px 40px rgba(16,24,40,0.24), 0 2px 8px rgba(16,24,40,0.12); animation:openloom-fileviewer-link-confirm-in 0.16s ease-out; }
.openloom-fileviewer-link-confirm-title { margin:0 0 6px; font-size:16px; font-weight:600; line-height:1.4; color:#1c2430; }
.openloom-fileviewer-link-confirm-desc { margin:0 0 12px; font-size:13px; line-height:1.55; color:#667085; }
.openloom-fileviewer-link-confirm-url { display:block; margin:0 0 16px; padding:10px 12px; max-height:120px; overflow:auto; border:1px solid #dfe3ea; border-radius:8px; background:#f7f9fc; color:#1c2430; font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace; font-size:12px; line-height:1.5; word-break:break-all; overflow-wrap:anywhere; -webkit-user-select:text; user-select:text; }
.openloom-fileviewer-link-confirm-actions { display:flex; justify-content:flex-end; gap:10px; }
.openloom-fileviewer-link-confirm-actions button { min-width:88px; height:36px; padding:0 16px; border-radius:8px; font-size:13px; line-height:1; font-family:inherit; cursor:pointer; -webkit-appearance:none; appearance:none; touch-action:manipulation; }
.openloom-fileviewer-link-confirm-cancel { border:1px solid #dfe3ea; background:#fff; color:#1c2430; }
.openloom-fileviewer-link-confirm-cancel:hover { border-color:#98a2b3; background:#f2f4f7; }
.openloom-fileviewer-link-confirm-open { border:1px solid #1a6dff; background:#1a6dff; color:#fff; font-weight:500; }
.openloom-fileviewer-link-confirm-open:hover { border-color:#0f5ce6; background:#0f5ce6; }
.openloom-fileviewer-link-confirm-actions button:focus-visible { outline:2px solid #1a6dff; outline-offset:2px; }
@media (max-width: 640px) {
  .openloom-fileviewer-link-confirm { align-items:flex-end; padding:0; }
  .openloom-fileviewer-link-confirm-dialog { width:100%; max-height:80vh; padding:18px 16px calc(14px + env(safe-area-inset-bottom, 0px)); border-radius:16px 16px 0 0; animation-name:openloom-fileviewer-link-confirm-up; }
  .openloom-fileviewer-link-confirm-title { font-size:17px; }
  .openloom-fileviewer-link-confirm-desc { font-size:14px; }
  .openloom-fileviewer-link-confirm-url { padding:12px; font-size:13px; }
  .openloom-fileviewer-link-confirm-actions { flex-direction:column-reverse; gap:8px; }
  .openloom-fileviewer-link-confirm-actions button { width:100%; height:46px; min-height:46px; border-radius:10px; font-size:15px; }
}
@media (pointer: coarse) and (min-width: 641px) {
  .openloom-fileviewer-link-confirm-actions button { min-height:40px; }
}
@media (prefers-reduced-motion: reduce) {
  .openloom-fileviewer-link-confirm-dialog { animation:none; }
}
`;
  document.head.appendChild(style);
}

let activeConfirm: ExternalLinkConfirmHandle | null = null;
let confirmSeq = 0;

/** 打开外部链接确认框；用户点击「打开链接」后才在新窗口打开目标地址 */
export function openExternalLinkConfirm(options: ExternalLinkConfirmOptions): ExternalLinkConfirmHandle {
  const noop: ExternalLinkConfirmHandle = { close: () => {} };
  if (typeof document === "undefined") return noop;
  const safe = safeExternalUrl(options.url);
  if (!safe) return noop;
  if (activeConfirm) activeConfirm.close();
  ensureConfirmStyle();

  let destroyed = false;
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const idPrefix = `openloom-fileviewer-link-confirm-${++confirmSeq}`;

  const root = document.createElement("div");
  root.className = "openloom-fileviewer-link-confirm";

  const dialog = document.createElement("div");
  dialog.className = "openloom-fileviewer-link-confirm-dialog";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", `${idPrefix}-title`);
  dialog.setAttribute("aria-describedby", `${idPrefix}-desc`);
  dialog.tabIndex = -1;

  const titleEl = document.createElement("h2");
  titleEl.className = "openloom-fileviewer-link-confirm-title";
  titleEl.id = `${idPrefix}-title`;
  titleEl.textContent = options.title || "打开外部链接？";

  const descEl = document.createElement("p");
  descEl.className = "openloom-fileviewer-link-confirm-desc";
  descEl.id = `${idPrefix}-desc`;
  descEl.textContent = "您即将离开当前页面并打开以下链接，请确认目标地址可信：";

  const urlBox = document.createElement("div");
  urlBox.className = "openloom-fileviewer-link-confirm-url";
  urlBox.textContent = safe;

  const actions = document.createElement("div");
  actions.className = "openloom-fileviewer-link-confirm-actions";

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "openloom-fileviewer-link-confirm-cancel";
  cancelBtn.textContent = "取消";
  cancelBtn.addEventListener("click", () => close());

  const openBtn = document.createElement("button");
  openBtn.type = "button";
  openBtn.className = "openloom-fileviewer-link-confirm-open";
  openBtn.textContent = "打开链接";
  openBtn.addEventListener("click", () => {
    try {
      window.open(safe, "_blank", "noopener,noreferrer");
    } catch {
      /* 弹窗被拦截时忽略 */
    }
    close();
  });

  actions.append(cancelBtn, openBtn);
  dialog.append(titleEl, descEl, urlBox, actions);
  root.appendChild(dialog);
  document.body.appendChild(root);

  const onKeyDown = (e: KeyboardEvent): void => {
    // 弹窗打开期间阻止快捷键穿透到宿主（如文档翻页/翻章）
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      close();
      return;
    }
    if (e.key === "Tab") {
      const cur = document.activeElement;
      const next = e.shiftKey ? (cur === openBtn ? cancelBtn : openBtn) : cur === cancelBtn ? openBtn : cancelBtn;
      e.preventDefault();
      next.focus();
    }
  };
  const onBackdropClick = (e: MouseEvent): void => {
    if (e.target === root) close();
  };
  document.addEventListener("keydown", onKeyDown, true);
  root.addEventListener("click", onBackdropClick);

  function close(): void {
    if (destroyed) return;
    destroyed = true;
    document.removeEventListener("keydown", onKeyDown, true);
    root.removeEventListener("click", onBackdropClick);
    root.remove();
    if (activeConfirm === handle) activeConfirm = null;
    try {
      if (previousFocus && document.contains(previousFocus)) previousFocus.focus();
    } catch {
      /* ignore */
    }
    try {
      if (typeof options.onClose === "function") options.onClose();
    } catch {
      /* ignore */
    }
  }

  const handle: ExternalLinkConfirmHandle = { close };
  activeConfirm = handle;
  try {
    cancelBtn.focus();
  } catch {
    /* ignore */
  }
  return handle;
}
