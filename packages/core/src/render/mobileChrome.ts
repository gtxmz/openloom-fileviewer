const STYLE_ID = "openloom-fileviewer-mobile-chrome-style";

/** 标记移动端工具栏显示状态的根容器属性名：on 显示 / off 隐藏 */
export const MOBILE_TOOLBAR_ATTR = "data-mobile-toolbar";

export function ensureMobileChromeStyle(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.openloom-fileviewer-page-badge { display:none; position:absolute; left:10px; bottom:10px; z-index:20; padding:2px 8px; border-radius:999px; background:rgba(255,255,255,0.78); border:1px solid rgba(16,24,40,0.10); box-shadow:0 1px 2px rgba(16,24,40,0.08); color:#475467; font-size:11px; line-height:16px; font-weight:500; font-variant-numeric:tabular-nums; letter-spacing:0.02em; pointer-events:none; -webkit-user-select:none; user-select:none; }
@media (max-width: 640px), (pointer: coarse) {
  .openloom-fileviewer-root[data-mobile-toolbar="off"] .openloom-fileviewer-page-badge[data-total]:not([data-total="0"]):not([data-total="1"]) { display:block; }
  .openloom-fileviewer-root[data-mobile-toolbar="off"] [class^="openloom-fileviewer-"][class$="-toolbar"]:not(.openloom-fileviewer-lightbox-toolbar) { display:none !important; }
}
`;
  document.head.appendChild(style);
}

/** 写入根容器的移动端工具栏显示状态 */
export function setMobileToolbarMode(root: HTMLElement, visible: boolean): void {
  root.setAttribute(MOBILE_TOOLBAR_ATTR, visible ? "on" : "off");
}

export interface PageBadgeHandle {
  readonly el: HTMLElement;
  /** 更新页码；total <= 1 时清空并隐藏（仅在移动端且工具栏隐藏时由样式显示） */
  update(current: number, total: number): void;
  destroy(): void;
}

export function createPageBadge(parent: HTMLElement): PageBadgeHandle {
  ensureMobileChromeStyle();
  const el = document.createElement("div");
  el.className = "openloom-fileviewer-page-badge";
  el.setAttribute("aria-hidden", "true");
  el.setAttribute("data-total", "0");
  parent.appendChild(el);
  return {
    el,
    update(current: number, total: number): void {
      if (total > 1) {
        const page = Math.min(Math.max(Math.trunc(current) + 1, 1), total);
        el.textContent = `${page} / ${total}`;
        el.setAttribute("data-total", String(total));
      } else {
        el.textContent = "";
        el.setAttribute("data-total", "0");
      }
    },
    destroy(): void {
      if (el.parentNode) el.parentNode.removeChild(el);
    }
  };
}
