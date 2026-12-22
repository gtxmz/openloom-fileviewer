/**
 * XPS / OpenXPS 预览文档模型。
 * 模型必须是可结构化克隆的纯数据对象（Worker → 主线程）：
 * 所有路径坐标、文本原点均已变换到页面坐标（单位 dip = CSS px，左上角为原点，y 轴向下）。
 */
import type { PathCmd } from "@open-loom.com/fileviewer-core";

/** 实际格式标识 */
export type XpsFormat = "xps" | "oxps";

/** 路径图元（坐标已变换到页面坐标） */
export interface XpsPathItem {
  kind: "path";
  /** 路径构造指令（core PathCmd 语义：M / L / C / Q / Z） */
  cmds: PathCmd[];
  /** 填充颜色：#RRGGBB / #RRGGBBAA / rgba(...)；null 表示不填充 */
  fill: string | null;
  /** 描边颜色：#RRGGBB / #RRGGBBAA / rgba(...)；null 表示不描边 */
  stroke: string | null;
  /** 描边宽度（页面坐标，默认 1） */
  strokeThickness: number;
}

/** 文本图元（不解析嵌入字体字形，以系统字体近似绘制） */
export interface XpsGlyphsItem {
  kind: "glyphs";
  /** UnicodeString 原文 */
  text: string;
  /** 基线起点 x（页面坐标） */
  originX: number;
  /** 基线起点 y（页面坐标） */
  originY: number;
  /** 字号（页面坐标像素，来自 FontRenderingEmSize） */
  fontSize: number;
  /** 填充颜色，默认 #000000 */
  fill: string;
  /** 从 FontUri 推断的字体名（可能为空串，渲染时回退系统字体） */
  family: string;
  /** 布局宽度（来自 BBox；0 表示未指定，渲染时用于横向缩放适配） */
  layoutWidth: number;
}

export type XpsItem = XpsPathItem | XpsGlyphsItem;

export interface XpsPage {
  /** 页面宽度（dip = CSS px） */
  width: number;
  /** 页面高度（dip = CSS px） */
  height: number;
  items: XpsItem[];
}

export interface XpsDoc {
  /** 实际格式标识（OpenResult.format 优先取该字段） */
  format: XpsFormat;
  pages: XpsPage[];
}
