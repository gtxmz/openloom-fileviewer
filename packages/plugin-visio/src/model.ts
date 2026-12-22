/** Visio 插件数据模型：纯数据 + TypedArray，可结构化克隆（Worker → 主线程） */

/** 页面坐标系下的路径命令（px，y 向下） */
export type VisioPathCmd =
  | { c: "M"; x: number; y: number }
  | { c: "L"; x: number; y: number }
  | { c: "C"; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
  | { c: "Q"; x1: number; y1: number; x: number; y: number }
  | { c: "Z" };

/** 2D 仿射矩阵 [a, b, c, d, e, f]：x' = a*x + c*y + e，y' = b*x + d*y + f */
export type VisioMatrix = [number, number, number, number, number, number];

export interface VisioGradientStop {
  /** 0..1 */
  pos: number;
  color: string;
}

export type VisioFill =
  | { kind: "solid"; color: string }
  | {
      kind: "linear" | "radial";
      stops: VisioGradientStop[];
      /** 线性渐变角度（度，页面坐标系顺时针为正） */
      angle?: number;
    };

export interface VisioStroke {
  color: string;
  /** px */
  width: number;
  dash?: number[];
  cap?: "butt" | "round" | "square";
  join?: "miter" | "round" | "bevel";
  /** Visio 箭头编号（0 无箭头） */
  beginArrow?: number;
  endArrow?: number;
  beginArrowSize?: number;
  endArrowSize?: number;
}

export interface VisioShadow {
  color: string;
  /** px，向右/向下为正 */
  offsetX: number;
  offsetY: number;
  blur?: number;
}

export interface VisioPathCommand {
  op: "path";
  cmds: VisioPathCmd[];
  fill?: VisioFill;
  fillRule?: "nonzero" | "evenodd";
  stroke?: VisioStroke;
  shadow?: VisioShadow;
}

export interface VisioImageCommand {
  op: "image";
  /** images 资源键 */
  asset: string;
  /** 本地坐标（0..width, 0..height，px，y 向下）→ 页面坐标矩阵 */
  matrix: VisioMatrix;
  width: number;
  height: number;
  opacity?: number;
}

export interface VisioTextRun {
  text: string;
  /** 已解析的 CSS font-family */
  fontFamily: string;
  /** px */
  fontSize: number;
  color: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  baseline?: "super" | "sub";
}

export interface VisioParagraph {
  runs: VisioTextRun[];
  align: "left" | "center" | "right" | "justify";
  bullet?: boolean;
  /** px */
  indLeft: number;
  indFirst: number;
  indRight: number;
  spaceBefore: number;
  spaceAfter: number;
  /** 行距倍数 */
  lineHeight: number;
}

export interface VisioTextCommand {
  op: "text";
  /** 文本框本地坐标（0..width, 0..height，px，y 向下）→ 页面坐标矩阵 */
  matrix: VisioMatrix;
  width: number;
  height: number;
  paragraphs: VisioParagraph[];
  verticalAlign: "top" | "middle" | "bottom";
  margins: { top: number; right: number; bottom: number; left: number };
  /** 文本块背景色（TextBkgnd / TextBkgndTrans 解析结果），无背景时省略 */
  background?: string;
}

export type VisioCommand = VisioPathCommand | VisioImageCommand | VisioTextCommand;

export interface VisioImageAsset {
  mime: string;
  data: Uint8Array;
  width?: number;
  height?: number;
}

export interface VisioPage {
  id: string;
  name: string;
  /** px */
  width: number;
  /** px */
  height: number;
  background: string;
  commands: VisioCommand[];
  isBackground?: boolean;
}

export interface VisioDoc {
  format: string;
  pageCount: number;
  pages: VisioPage[];
  images: Record<string, VisioImageAsset>;
  title?: string;
  creator?: string;
  /** 旧版二进制等暂不支持格式的提示文案（存在时无页面，渲染器展示占位说明） */
  notice?: string;
}
