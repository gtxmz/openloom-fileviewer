/**
 * 视口与缩放通用判定：移动端识别、默认缩放策略（100% 与适应窗口）以及滚动容器可用区域计算。
 * 供各格式渲染器复用，避免各插件维护不一致的阈值和断点。
 */

export interface Size2D {
  width: number;
  height: number;
}

const MOBILE_MAX_WIDTH = 640;
const DEFAULT_FIT_RATIO = 1.5;

/** 移动端判定：窄视口（与插件移动端媒体查询断点一致）或粗指针（触屏）设备 */
export function isMobileViewport(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (typeof window.matchMedia === "function") {
      const mq = window.matchMedia(`(max-width: ${MOBILE_MAX_WIDTH}px), (pointer: coarse)`);
      if (mq && typeof mq.matches === "boolean") return mq.matches;
    }
  } catch {
    /* 忽略 matchMedia 不可用环境，回退到窗口宽度判断 */
  }
  const width = typeof window.innerWidth === "number" ? window.innerWidth : 0;
  return width > 0 && width <= MOBILE_MAX_WIDTH;
}

/**
 * 默认是否使用「适应窗口」：
 * - 移动端恒为 true；
 * - PC 端内容在 100% 下宽或高超过渲染区域对应尺寸的 1.5 倍时为 true；
 * - 内容或渲染区域尺寸未知（<= 0）时返回 false，保留 100%。
 */
export function shouldDefaultFit(content: Size2D, viewport: Size2D): boolean {
  if (isMobileViewport()) return true;
  if (!(content.width > 0) || !(content.height > 0)) return false;
  if (!(viewport.width > 0) || !(viewport.height > 0)) return false;
  return (
    content.width > viewport.width * DEFAULT_FIT_RATIO ||
    content.height > viewport.height * DEFAULT_FIT_RATIO
  );
}

/** 读取滚动容器扣除内边距后可用的宽高；容器无布局尺寸（隐藏/未挂载）时对应值为 0 */
export function getScrollContentSize(el: HTMLElement, fallbackPadding = 32): Size2D {
  let padX = fallbackPadding;
  let padY = fallbackPadding;
  if (typeof getComputedStyle === "function") {
    try {
      const cs = getComputedStyle(el);
      const l = parseFloat(cs.paddingLeft);
      const r = parseFloat(cs.paddingRight);
      const t = parseFloat(cs.paddingTop);
      const b = parseFloat(cs.paddingBottom);
      const x = (isNaN(l) ? 0 : l) + (isNaN(r) ? 0 : r);
      const y = (isNaN(t) ? 0 : t) + (isNaN(b) ? 0 : b);
      if (x > 0) padX = x;
      if (y > 0) padY = y;
    } catch {
      /* 忽略计算样式读取失败，使用兜底内边距 */
    }
  }
  return {
    width: el.clientWidth > 0 ? Math.max(0, el.clientWidth - padX) : 0,
    height: el.clientHeight > 0 ? Math.max(0, el.clientHeight - padY) : 0
  };
}
