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

export interface CadDoc {
  format: CadFormat;
  /** DXF/DWG 版本标识（如 AC1015） */
  version?: string;
  layers: CadLayerInfo[];
  shapes: CadShape[];
  texts: CadText[];
  /** 全图包围盒 [minX, minY, maxX, maxY]（世界坐标） */
  bounds: [number, number, number, number];
  /** 解析到的图形实体数 */
  entityCount: number;
  /** 因超限发生截断时为 true */
  truncated?: boolean;
  /** 降级/不支持项说明 */
  notices?: CadNotice[];
  /** 内嵌预览缩略图（DWG 文件头预览，用于无法解析图形时降级显示） */
  preview?: { mime: string; data: Uint8Array };
}
