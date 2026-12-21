/** 通用加载指示器：打开文件时的容器遮罩 / 页面渲染时的悬浮提示 / 流式页面占位 */

export type LoadingVariant = "cover" | "floating" | "page";

export interface LoadingIndicatorOptions {
  variant?: LoadingVariant;
  label?: string;
}

export interface LoadingIndicator {
  readonly element: HTMLElement;
  setLabel(label: string): void;
  destroy(): void;
}

const STYLE_ID = "openloom-fileviewer-loading-style";

export function ensureLoadingStyle(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.openloom-fileviewer-loading { box-sizing:border-box; font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; }
.openloom-fileviewer-spinner { box-sizing:border-box; width:28px; height:28px; border:3px solid #d0d5dd; border-top-color:#1a6dff; border-radius:50%; animation:openloom-fileviewer-spin 0.8s linear infinite; }
.openloom-fileviewer-loading-label { font-size:13px; line-height:1.4; color:#475467; }
.openloom-fileviewer-loading-cover { position:absolute; top:0; left:0; width:100%; height:100%; z-index:50; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:10px; background:rgba(255,255,255,0.84); }
.openloom-fileviewer-loading-floating { position:absolute; left:50%; top:50%; transform:translate(-50%,-50%); z-index:20; display:flex; align-items:center; gap:8px; padding:8px 14px; background:rgba(255,255,255,0.94); border:1px solid #e4e7ec; border-radius:999px; box-shadow:0 2px 10px rgba(16,24,40,0.12); pointer-events:none; white-space:nowrap; }
.openloom-fileviewer-loading-floating .openloom-fileviewer-spinner,
.openloom-fileviewer-loading-page .openloom-fileviewer-spinner { width:16px; height:16px; border-width:2px; }
.openloom-fileviewer-loading-floating .openloom-fileviewer-loading-label,
.openloom-fileviewer-loading-page .openloom-fileviewer-loading-label { font-size:12px; }
.openloom-fileviewer-loading-page { position:absolute; top:0; left:0; width:100%; height:100%; z-index:1; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:8px; background:#fff; pointer-events:none; }
@keyframes openloom-fileviewer-spin { to { transform:rotate(360deg); } }
@media (pointer: coarse) {
  .openloom-fileviewer-loading-cover { gap:12px; }
}
`;
  document.head.appendChild(style);
}

export function createLoadingIndicator(opts: LoadingIndicatorOptions = {}): LoadingIndicator {
  ensureLoadingStyle();
  const variant = opts.variant ?? "cover";
  const element = document.createElement("div");
  element.className = `openloom-fileviewer-loading openloom-fileviewer-loading-${variant}`;
  if (variant === "cover") element.setAttribute("role", "status");
  const spinner = document.createElement("div");
  spinner.className = "openloom-fileviewer-spinner";
  spinner.setAttribute("aria-hidden", "true");
  const labelEl = document.createElement("div");
  labelEl.className = "openloom-fileviewer-loading-label";
  labelEl.textContent = opts.label ?? (variant === "cover" ? "正在加载…" : "加载中…");
  element.append(spinner, labelEl);
  return {
    element,
    setLabel(label: string) {
      labelEl.textContent = label;
    },
    destroy() {
      if (element.parentNode) element.parentNode.removeChild(element);
    }
  };
}
