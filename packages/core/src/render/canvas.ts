import { OpenLoomFileViewerError } from "../errors";

export interface ScaledCanvas {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  /** 逻辑（CSS）宽高 */
  width: number;
  height: number;
  /** 物理像素 / 逻辑像素 比例 */
  scale: number;
}

export interface ScaledCanvasOptions {
  /** 覆盖默认缩放（默认取 devicePixelRatio，上限 2） */
  scale?: number;
}

/** 创建带 DPR 适配的 Canvas：CSS 尺寸等于逻辑宽高，绘制坐标使用逻辑坐标系 */
export function createScaledCanvas(width: number, height: number, opts: ScaledCanvasOptions = {}): ScaledCanvas {
  const canvas = document.createElement("canvas");
  const dpr = typeof window !== "undefined" && window.devicePixelRatio ? window.devicePixelRatio : 1;
  const scale = opts.scale ?? Math.min(Math.max(dpr, 1), 2);
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  canvas.style.display = "block";
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new OpenLoomFileViewerError("PARSE_FAILED", "当前环境不支持 Canvas 2D 渲染");
  ctx.scale(scale, scale);
  return { canvas, ctx, width, height, scale };
}
