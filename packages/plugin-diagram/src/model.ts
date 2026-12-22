/**
 * 图表只读预览文档模型。
 * 模型必须是可结构化克隆的纯数据对象（Worker → 主线程），坐标单位为 px，原点在左上角。
 */

export type DiagramFormat = "drawio" | "xmind" | "excalidraw" | "bpmn";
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
  /** 圆角半径（px） */
  rx?: number;
  /** 虚线边框 */
  dash?: boolean;
  /** 边框线宽（默认 1.2） */
  strokeWidth?: number;
  /** 背景层（泳道等）：先于连线绘制 */
  behind?: boolean;
  /** 不绘制填充 */
  noFill?: boolean;
}

export interface EllipseItem {
  kind: "ellipse";
  x: number;
  y: number;
  w: number;
  h: number;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  dash?: boolean;
  behind?: boolean;
}

export interface DiamondItem {
  kind: "diamond";
  x: number;
  y: number;
  w: number;
  h: number;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  dash?: boolean;
  behind?: boolean;
}

/** BPMN 等流程图使用的图形标记 */
export type SymbolName =
  | "timer"
  | "message"
  | "signal"
  | "error"
  | "terminate"
  | "compensation"
  | "conditional"
  | "link"
  | "escalation"
  | "cancel"
  | "parallel"
  | "exclusive"
  | "inclusive"
  | "eventBased"
  | "complex"
  | "user"
  | "service"
  | "script"
  | "send"
  | "receive"
  | "manual"
  | "businessRule"
  | "subProcess";

export interface SymbolItem {
  kind: "symbol";
  symbol: SymbolName;
  cx: number;
  cy: number;
  size: number;
  color?: string;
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
  /** 文本对齐方式（默认 left） */
  align?: "left" | "center";
  /** 超出 w 时自动换行（默认不换行，按 \n 分行） */
  wrap?: boolean;
  bold?: boolean;
}

export interface LineItem {
  kind: "line";
  /** [x1, y1, x2, y2, ...]，绝对坐标 */
  points: number[];
  color?: string;
  arrow?: boolean;
  /** 虚线 */
  dash?: boolean;
  /** 线宽（默认 1.5） */
  width?: number;
  /** 箭头样式：filled 实心（默认）/ open 线形 */
  arrowStyle?: "filled" | "open";
}

export type DiagramItem = RectItem | TextItem | LineItem | EllipseItem | DiamondItem | SymbolItem;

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
