/**
 * CAD 图纸预览文档模型（DXF / DWG 只读二维矢量图纸）。
 * 模型必须是可结构化克隆的纯数据对象（Worker → 主线程）：
 * 只包含字符串、数字、布尔、纯数组与 TypedArray，禁止函数、类实例、DOM、Blob。
 */
import type { PathCmd } from "@open-loom.com/fileviewer-core";

export type CadFormat = "dxf" | "dwg";

/** 图层信息 */
export interface CadLayerInfo {
  name: string;
  /** 图层颜色 0xRRGGBB */
  color: number;
  /** 图层是否可见（未被关闭/冻结） */
  visible: boolean;
  /** 线宽（1/100 mm，0 表示默认细线） */
  lineWeight: number;
}

/** 路径图元（世界坐标，y 轴向上；圆弧/椭圆已在解析阶段转为三次贝塞尔） */
export interface CadShape {
  layer: number;
  /** 0xRRGGBB */
  color: number;
  /** true 表示填充形状（先于描边绘制） */
  fill: boolean;
  /** 图案填充（用半透明近似） */
  pattern?: boolean;
  /** 有效线宽（1/100 mm，0 表示默认） */
  lineWeight?: number;
  /** 虚线模式（世界坐标长度：划、空交替） */
  dash?: number[] | null;
  cmds: PathCmd[];
  /** 路径包围盒 [minX, minY, maxX, maxY] */
  bbox: [number, number, number, number];
}

/** 单行文字（TEXT）或多行文字（MTEXT，多行用 \n 分隔） */
export interface CadText {
  layer: number;
  color: number;
  x: number;
  y: number;
  /** 字高（世界坐标单位） */
  height: number;
  /** 旋转角（弧度，逆时针） */
  rotation: number;
  text: string;
  align: "left" | "center" | "right";
  /** MTEXT 垂直对齐：top/middle/bottom（TEXT 为 baseline） */
  valign?: "top" | "middle" | "bottom";
  widthFactor?: number;
  bold?: boolean;
  /** MTEXT 参考框宽度（世界坐标，0 表示不自动换行） */
  boxWidth?: number;
  /** 粗略包围盒 [minX, minY, maxX, maxY] */
  bbox: [number, number, number, number];
}

export interface CadNotice {
  code: string;
  message: string;
}

/** 文件保存时的模型空间视口（来自 VPORT 表当前活动视口） */
export interface CadView {
  /** 视口中心（与图元同一坐标系） */
  centerX: number;
  centerY: number;
  /** 视口高度（世界坐标单位） */
  height: number;
}

export interface InfiniteLineClip {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** 把 RAY / XLINE 按当前图纸范围裁剪为有限线段；ray=true 时仅沿正方向延伸 */
export function clipInfiniteLine(
  bounds: [number, number, number, number],
  x: number,
  y: number,
  dx: number,
  dy: number,
  ray: boolean
): InfiniteLineClip | null {
  const len = Math.hypot(dx, dy);
  if (!(len > 1e-12) || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  const ux = dx / len;
  const uy = dy / len;
  let minX: number;
  let minY: number;
  let maxX: number;
  let maxY: number;
  const valid = bounds.every(Number.isFinite) && (bounds[2] > bounds[0] || bounds[3] > bounds[1]);
  if (valid) {
    const padX = Math.max((bounds[2] - bounds[0]) * 0.1, 1e-6);
    const padY = Math.max((bounds[3] - bounds[1]) * 0.1, 1e-6);
    minX = bounds[0] - padX;
    minY = bounds[1] - padY;
    maxX = bounds[2] + padX;
    maxY = bounds[3] + padY;
  } else {
    minX = x - 100;
    minY = y - 100;
    maxX = x + 100;
    maxY = y + 100;
  }
  let t0 = ray ? 0 : -Infinity;
  let t1 = Infinity;
  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-15) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  if (!clip(-ux, x - minX)) return null;
  if (!clip(ux, maxX - x)) return null;
  if (!clip(-uy, y - minY)) return null;
  if (!clip(uy, maxY - y)) return null;
  if (!(t1 > t0) || !Number.isFinite(t0) || !Number.isFinite(t1)) return null;
  return { x1: x + ux * t0, y1: y + uy * t0, x2: x + ux * t1, y2: y + uy * t1 };
}

export interface CadDoc {
  format: CadFormat;
  /** DXF/DWG 版本标识（如 AC1015） */
  version?: string;
  layers: CadLayerInfo[];
  shapes: CadShape[];
  texts: CadText[];
  /** 全图包围盒 [minX, minY, maxX, maxY]（世界坐标） */
  bounds: [number, number, number, number];
  /** 文件保存时的视口位置与缩放（用于打开时还原） */
  view?: CadView;
  /** 解析到的图形实体数 */
  entityCount: number;
  /** 因超限发生截断时为 true */
  truncated?: boolean;
  /** 降级/不支持项说明 */
  notices?: CadNotice[];
  /** 内嵌预览缩略图（DWG 文件头预览，用于无法解析图形时降级显示） */
  preview?: { mime: string; data: Uint8Array };
}
