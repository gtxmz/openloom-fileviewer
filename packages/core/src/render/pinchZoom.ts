/**
 * 移动端双指缩放手势工具：识别两指捏合并请求缩放目标内容，同时阻止浏览器把捏合用作整页缩放。
 * 单指触摸不拦截，各插件的纵向原生滚动不受影响。
 */

export interface PinchZoomInfo {
  /** 手势开始时的缩放比例 */
  startZoom: number;
  /** 两指中点（视口坐标） */
  clientX: number;
  clientY: number;
}

export interface PinchZoomOptions {
  /** 监听手势的容器（通常为预览滚动容器） */
  target: HTMLElement;
  /** 当前缩放比例（手势开始时读取一次） */
  getZoom: () => number;
  minZoom: number;
  maxZoom: number;
  /** 是否响应手势，默认 true */
  enabled?: () => boolean;
  /** 双指捏合开始；可用于进入轻量缩放预览模式 */
  onStart?: (info: PinchZoomInfo) => void;
  /** 请求把内容缩放到目标比例；调用方负责锚点定位与重绘 */
  onZoom: (zoom: number, info: PinchZoomInfo) => void;
  /** 双指捏合结束；可用于按最终比例补一次高质量重绘 */
  onEnd?: () => void;
}

function touchDistance(a: Touch, b: Touch): number {
  const dx = a.clientX - b.clientX;
  const dy = a.clientY - b.clientY;
  return Math.sqrt(dx * dx + dy * dy);
}

function touchMidpoint(a: Touch, b: Touch): [number, number] {
  return [(a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2];
}

/** 绑定双指缩放手势，返回解绑函数 */
export function attachPinchZoom(options: PinchZoomOptions): () => void {
  const { target } = options;
  const isEnabled = (): boolean => (options.enabled ? options.enabled() : true);
  let pinch: { dist: number; startZoom: number } | null = null;

  const endPinch = (): void => {
    if (!pinch) return;
    pinch = null;
    if (options.onEnd) options.onEnd();
  };

  const onTouchStart = (e: TouchEvent): void => {
    if (!isEnabled() || !e.touches || e.touches.length !== 2) {
      endPinch();
      return;
    }
    const dist = touchDistance(e.touches[0], e.touches[1]);
    if (!(dist > 0)) return;
    pinch = { dist, startZoom: options.getZoom() };
    if (e.cancelable) e.preventDefault();
    if (options.onStart) {
      const [clientX, clientY] = touchMidpoint(e.touches[0], e.touches[1]);
      options.onStart({ startZoom: pinch.startZoom, clientX, clientY });
    }
  };

  const onTouchMove = (e: TouchEvent): void => {
    if (!pinch) return;
    if (!isEnabled() || !e.touches || e.touches.length < 2) {
      endPinch();
      return;
    }
    if (e.cancelable) e.preventDefault();
    const dist = touchDistance(e.touches[0], e.touches[1]);
    if (!(dist > 0) || !(pinch.dist > 0)) return;
    const raw = pinch.startZoom * (dist / pinch.dist);
    const zoom = Math.min(options.maxZoom, Math.max(options.minZoom, raw));
    const [clientX, clientY] = touchMidpoint(e.touches[0], e.touches[1]);
    options.onZoom(zoom, { startZoom: pinch.startZoom, clientX, clientY });
  };

  const onTouchEnd = (e: TouchEvent): void => {
    if (!pinch) return;
    if (!e.touches || e.touches.length < 2) endPinch();
  };

  // 部分 Safari 会用 gesture* 事件触发页面级捏合，与 touch 事件一并拦截
  const onGesture = (e: Event): void => {
    if (isEnabled() && e.cancelable) e.preventDefault();
  };

  target.addEventListener("touchstart", onTouchStart, { passive: false });
  target.addEventListener("touchmove", onTouchMove, { passive: false });
  target.addEventListener("touchend", onTouchEnd, { passive: true });
  target.addEventListener("touchcancel", onTouchEnd, { passive: true });
  target.addEventListener("gesturestart", onGesture);
  target.addEventListener("gesturechange", onGesture);

  return () => {
    endPinch();
    target.removeEventListener("touchstart", onTouchStart);
    target.removeEventListener("touchmove", onTouchMove);
    target.removeEventListener("touchend", onTouchEnd);
    target.removeEventListener("touchcancel", onTouchEnd);
    target.removeEventListener("gesturestart", onGesture);
    target.removeEventListener("gesturechange", onGesture);
  };
}

/**
 * 以视口坐标 (clientX, clientY) 为锚点执行一次缩放：
 * 缩放前后锚点在 content 上的相对位置保持不变（通过修正滚动容器偏移实现）。
 */
export function zoomAroundContent(
  scroll: HTMLElement,
  content: HTMLElement,
  clientX: number,
  clientY: number,
  apply: () => void
): void {
  const before = content.getBoundingClientRect();
  const hasRect = before.width > 0 && before.height > 0;
  const rx = hasRect ? (clientX - before.left) / before.width : 0.5;
  const ry = hasRect ? (clientY - before.top) / before.height : 0.5;
  apply();
  if (!hasRect) return;
  const after = content.getBoundingClientRect();
  if (!(after.width > 0) || !(after.height > 0)) return;
  scroll.scrollLeft += after.left + rx * after.width - clientX;
  scroll.scrollTop += after.top + ry * after.height - clientY;
}

const CUSTOM_OPTION_ATTR = "data-openloom-custom";

/** 将缩放下拉框同步到当前缩放模式；非预设比例时显示动态百分比项 */
export function syncZoomSelect(select: HTMLSelectElement, mode: "fit" | number): void {
  const custom = select.querySelector(`option[${CUSTOM_OPTION_ATTR}="1"]`);
  if (mode === "fit") {
    if (custom && custom.parentNode) custom.parentNode.removeChild(custom);
    select.value = "fit";
    return;
  }
  const z = Math.round(mode * 10000) / 10000;
  const options = select.options;
  for (let i = 0; i < options.length; i++) {
    const opt = options[i];
    if (opt.getAttribute(CUSTOM_OPTION_ATTR) === "1") continue;
    const v = parseFloat(opt.value);
    if (isFinite(v) && Math.abs(v - z) < 0.001) {
      if (custom && custom.parentNode) custom.parentNode.removeChild(custom);
      select.value = opt.value;
      return;
    }
  }
  let option = select.querySelector<HTMLOptionElement>(`option[${CUSTOM_OPTION_ATTR}="1"]`);
  if (!option) {
    option = document.createElement("option");
    option.setAttribute(CUSTOM_OPTION_ATTR, "1");
    select.appendChild(option);
  }
  option.value = "__custom__";
  option.textContent = `${Math.round(z * 100)}%`;
  select.value = "__custom__";
}
