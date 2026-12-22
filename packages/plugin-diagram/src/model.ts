/**
 * 图表只读预览文档模型。
 * 模型必须是可结构化克隆的纯数据对象（Worker → 主线程），坐标单位为 px，原点在左上角。
 */

export type DiagramFormat = "drawio" | "xmind" | "excalidraw";
export type DiagramKind = "figure" | "mindmap";

export interface RectItem {
  kind: "rect";
  x: number;
  y: number;
  w: number;
  h: number;
  text?: string;
  fill?: string;
  stroke?: string;
}

export interface TextItem {
  kind: "text";
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  size?: number;
  color?: string;
}

export interface LineItem {
  kind: "line";
  /** [x1, y1, x2, y2, ...]，绝对坐标 */
  points: number[];
  color?: string;
  arrow?: boolean;
}

export type DiagramItem = RectItem | TextItem | LineItem;

export interface DiagramPage {
  name: string;
  items: DiagramItem[];
}

export interface DiagramDoc {
  /** 实际格式标识（OpenResult.format 优先取该字段） */
  format: DiagramFormat;
  kind: DiagramKind;
  pages: DiagramPage[];
}
