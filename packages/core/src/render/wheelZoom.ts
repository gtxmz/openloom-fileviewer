/**
 * PC 端 Ctrl + 滚轮缩放工具：拦截浏览器整页缩放，按固定 10% 步进缩放预览内容。
 * 以工具返回的新缩放比例交给调用方完成锚点定位、状态更新与重绘。
 */

export const WHEEL_ZOOM_STEP = 0.1;

export interface CtrlWheelZoomInfo {
  /** 本次滚动后的目标缩放比例 */
  zoom: number;
  /** 1 表示放大（滚轮向上），-1 表示缩小（滚轮向下） */
  direction: 1 | -1;
  /** 光标视口坐标（用作缩放锚点） */
  clientX: number;
  clientY: number;
}

export interface CtrlWheelZoomOptions {
  /** 监听滚轮事件的容器（通常为预览滚动容器） */
  target: HTMLElement;
  /** 是否响应滚动，默认 true */
  enabled?: () => boolean;
  /** 当前缩放比例 */
  getZoom: () => number;
  minZoom: number;
  maxZoom: number;
  /** 每次滚动增减的缩放比例（绝对值，默认 0.1 即 10 个百分点） */
  step?: number;
  /** 请求把内容缩放到目标比例；调用方负责锚点定位与重绘 */
  onZoom: (info: CtrlWheelZoomInfo) => void;
}

/** 按固定百分比步进计算下一次缩放比例（如 80% 放大一次为 90%），并夹取到 [minZoom, maxZoom] */
export function stepWheelZoom(
  currentZoom: number,
  direction: 1 | -1,
  minZoom: number,
  maxZoom: number,
  step: number = WHEEL_ZOOM_STEP
): number {
  const delta = direction > 0 ? step : -step;
  const next = Math.round((currentZoom + delta) * 100) / 100;
  return Math.min(maxZoom, Math.max(minZoom, next));
}

/** 绑定 Ctrl + 滚轮缩放（阻止浏览器整页缩放），返回解绑函数 */
export function attachCtrlWheelZoom(options: CtrlWheelZoomOptions): () => void {
  const { target } = options;
  const step = options.step ?? WHEEL_ZOOM_STEP;
  const onWheel = (e: WheelEvent): void => {
    if (!e.ctrlKey || e.deltaY === 0) return;
    if (options.enabled && !options.enabled()) return;
    if (e.cancelable) e.preventDefault();
    const direction: 1 | -1 = e.deltaY < 0 ? 1 : -1;
    const current = options.getZoom();
    const zoom = stepWheelZoom(current, direction, options.minZoom, options.maxZoom, step);
    if (!(Math.abs(zoom - current) > 1e-6)) return;
    options.onZoom({ zoom, direction, clientX: e.clientX, clientY: e.clientY });
  };

  target.addEventListener("wheel", onWheel, { passive: false });
  return () => target.removeEventListener("wheel", onWheel);
}
