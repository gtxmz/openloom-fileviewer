/**
 * 幻灯片文档模型（pptx / ppt 通用）。
 * 所有坐标单位为 px（1 px = 9525 EMU = 1/96 in），角度为度。
 * 模型必须是可结构化克隆的纯数据对象（Worker → 主线程）。
 */

import type { ChartSpec, LazyAssetRef, PresetPathCommand } from "@open-loom.com/fileviewer-core";

/** 阴影效果（a:outerShdw / a:innerShdw；尺寸已换算为 px，dirDeg 为度） */
export interface SlideShadowEffect {
  /** 模糊半径（px） */
  blurPx: number;
  /** 偏移距离（px） */
  distPx: number;
  /** 偏移方向（度；0 = 向右，顺时针为正） */
  dirDeg: number;
  /** CSS 颜色（#RRGGBB） */
  color: string;
  /** 0..1 不透明度（缺省 1） */
  alpha: number;
}

/** 光晕效果（a:glow；radPx 为 px） */
export interface SlideGlowEffect {
  /** 光晕半径（px） */
  radPx: number;
  /** CSS 颜色（#RRGGBB） */
  color: string;
  /** 0..1 不透明度（缺省 1） */
  alpha: number;
}

/** 形状 / 文本效果集合（DrawingML a:effectLst 子集，纯数据对象） */
export interface SlideEffects {
  outerShdw?: SlideShadowEffect;
  innerShdw?: SlideShadowEffect;
  glow?: SlideGlowEffect;
}

export interface SlideRun {
  text: string;
  font?: string;
  /** 东亚（ea）字体：CJK 字符与中文标点优先用它绘制（latin/ea 同族字体之分） */
  fontEa?: string;
  sizePt?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  /** 上标/下标：基线偏移百分比（正数上标、负数下标） */
  baseline?: number;
  highlight?: string;
  /** 阴影 / 浮雕（ppt 字符样式扩展） */
  shadow?: boolean;
  emboss?: boolean;
  /** 字符效果（a:rPr 下的 a:effectLst） */
  effects?: SlideEffects;
}

export interface SlideParagraph {
  runs: SlideRun[];
  align?: "left" | "center" | "right" | "justify";
  /** 缩进级别 0..8 */
  level?: number;
  bullet?: boolean;
  bulletChar?: string;
  /** 项目符号颜色（a:buClr） */
  bulletColor?: string;
  /** 项目符号/编号的自动编号类型（空表示无） */
  bulletAutoNum?: string;
  /** 行距倍数（默认 1.0） */
  lineSpacing?: number;
  /** 固定行距（pt），设置后优先于 lineSpacing 倍数 */
  lineSpacingPt?: number;
  spaceBeforePt?: number;
  spaceAfterPt?: number;
  /** 左缩进（px） */
  marginLeftPx?: number;
  /** 首行悬挂缩进（px，负数表示悬挂） */
  indentPx?: number;
}

export interface SlideTextBody {
  paragraphs: SlideParagraph[];
  anchor?: "top" | "middle" | "bottom";
  wrap?: boolean;
  /** 左 / 上 / 右 / 下 内边距（px） */
  insets?: [number, number, number, number];
  vert?: "horz" | "vert" | "vert270";
  /** none / norm（缩小字号适配）/ shape（调整形状高度，按 none 处理） */
  autofit?: "none" | "norm" | "shape";
  /** normAutofit 字号缩放比例（0..1，缺省 1） */
  fontScale?: number;
  /** normAutofit 行距缩减比例（0..1，缺省 0） */
  lnSpcReduction?: number;
  /** 缺省字号（pt） */
  defaultSizePt?: number;
  /** 文本体级默认效果（a:lstStyle 缺省 run 的 a:effectLst） */
  effects?: SlideEffects;
}

export interface SlideGradientStop {
  /** 0..1 位置 */
  pos: number;
  color: string;
  /** 0..1 透明度（缺省 1） */
  alpha?: number;
}

export interface SlideGradient {
  /** 渐变类型（缺省 linear；旧结构 {from,to} 视作两色线性） */
  kind?: "linear" | "radial" | "path";
  /** 多色标（新结构） */
  stops?: SlideGradientStop[];
  /** CSS 角度（0 = 从左到右，90 = 从上到下） */
  angleDeg?: number;
  /** 是否随形状旋转 */
  rotWithShape?: boolean;
  /** path 渐变的聚焦矩形（0..1 相对形状框；缺省中心） */
  focus?: { l: number; t: number; r: number; b: number };
  /** 旧结构兼容字段 */
  from?: string;
  to?: string;
}

export interface SlideLine {
  color?: string;
  widthPx: number;
  dash?: "dash" | "dot" | "dashDot";
}

/** 图片填充（a:blipFill） */
export interface SlideBlipFill {
  /** assets 表中的键 */
  asset: string;
  /** 裁剪比例 0..1 */
  srcRect?: { l: number; t: number; r: number; b: number };
  /** stretch（缺省）或 tile */
  mode?: "stretch" | "tile";
  tile?: { sx: number; sy: number; tx: number; ty: number };
}

/** 自定义几何路径（custGeom a:path；坐标为路径坐标系，A 为 DrawingML arcTo） */
export interface SlideCustomPath {
  /** 路径坐标系宽高（a:path@w/@h）；缺省按形状尺寸 */
  w: number;
  h: number;
  fill?: boolean;
  stroke?: boolean;
  cmds: PresetPathCommand[];
}

export type SlideShapeGeometry =
  | { kind: "prst"; prst: string; adj?: Record<string, number> }
  | { kind: "cust"; paths: SlideCustomPath[]; adj?: Record<string, number> };

/** 组变换矩阵（2D 仿射，a b c d e f） */
export interface SlideTransform {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export interface SlideBase {
  id: string;
  name?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** 顺时针旋转角度（度） */
  rotation?: number;
  flipH?: boolean;
  flipV?: boolean;
  fill?: string;
  gradient?: SlideGradient;
  /** 图片填充（优先于 fill / gradient） */
  fillImage?: SlideBlipFill;
  line?: SlideLine;
  /** 0..1 */
  opacity?: number;
  /** 祖先组（或自身组）累积的仿射矩阵，渲染前应用于画布坐标系 */
  groupTransform?: SlideTransform;
  /** 形状被裁剪为自定义/预设几何路径（图片等） */
  clipGeometry?: SlideShapeGeometry;
  /** 形状效果（a:effectLst：外阴影 / 内阴影 / 光晕） */
  effects?: SlideEffects;
}

export interface SlideShape extends SlideBase {
  kind: "shape";
  /** OOXML 预设名（rect / roundRect / ellipse / triangle / ...）；不识别的按矩形绘制 */
  preset: string;
  /** 完整几何描述（优先于 preset；含 prst 调整值或 custGeom） */
  geometry?: SlideShapeGeometry;
  text?: SlideTextBody;
}

export interface SlideImage extends SlideBase {
  kind: "image";
  /** assets 表中的键 */
  asset: string;
  /** 裁剪比例（0..1） */
  crop?: { l: number; t: number; r: number; b: number };
}

export interface SlideTableCellBorders {
  top?: SlideLine;
  bottom?: SlideLine;
  left?: SlideLine;
  right?: SlideLine;
  /** 左上到右下对角线 */
  tlToBr?: SlideLine;
  /** 左下到右上对角线 */
  blToTr?: SlideLine;
}

export interface SlideTableCell {
  text?: SlideTextBody;
  colSpan: number;
  rowSpan: number;
  /** 被合并覆盖的从属单元格（不绘制） */
  covered?: boolean;
  fill?: string;
  borders?: SlideTableCellBorders;
  anchor?: "top" | "middle" | "bottom";
  insets?: [number, number, number, number];
}

export interface SlideTableRow {
  height: number;
  cells: SlideTableCell[];
}

export interface SlideTable extends SlideBase {
  kind: "table";
  colWidths: number[];
  rows: SlideTableRow[];
  /** 缺省单元格内边距（左 上 右 下，px） */
  cellMargins?: [number, number, number, number];
}

/** 图表 / SmartArt / 媒体 / OLE 等对象的模型 */
export interface SlideChart extends SlideBase {
  kind: "chart";
  /** 图表类型提示（bar / line / pie / ...） */
  chartType?: string;
  title?: string;
  /** 图表分类/系列名称的简要摘要（用于占位展示） */
  seriesSummary?: string[];
  /** 图表规格（由 core 图表引擎解析，渲染时用 paintChart 绘制） */
  spec?: ChartSpec;
}

export interface SlideDiagramBlock {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  fill?: string;
}

export interface SlideDiagram extends SlideBase {
  kind: "diagram";
  label?: string;
  text?: SlideTextBody;
  /** 由 SmartArt drawing part 解析出的形状（坐标位于图框局部空间） */
  elements?: SlideElement[];
  /** 无 drawing part 时按数据节点文本生成的简易布局块 */
  blocks?: SlideDiagramBlock[];
}

export interface SlideOle extends SlideBase {
  kind: "ole";
  label?: string;
  progId?: string;
  /** OLE 预览图资源键 */
  asset?: string;
  crop?: { l: number; t: number; r: number; b: number };
}

export interface SlideMedia extends SlideBase {
  kind: "media";
  mediaKind?: "video" | "audio";
  /** 音视频资产键（assets 表中的 mime 为 audio/* 或 video/*） */
  media?: string;
  /** 静态海报图资源键 */
  poster?: string;
  label?: string;
  /** 海报图裁剪比例（0..1） */
  crop?: { l: number; t: number; r: number; b: number };
}

/** 通用降级占位（未知对象 / OLE 无预览图等） */
export interface SlidePlaceholder extends SlideBase {
  kind: "placeholder";
  label: string;
}

export type SlideElement =
  | SlideShape
  | SlideImage
  | SlideTable
  | SlideChart
  | SlideDiagram
  | SlideOle
  | SlideMedia
  | SlidePlaceholder;

export interface SlidePage {
  width: number;
  height: number;
  background?: string;
  backgroundGradient?: SlideGradient;
  backgroundImage?: SlideBlipFill;
  elements: SlideElement[];
  hidden?: boolean;
}

export interface SlideAsset {
  mime: string;
  /** 图片字节（整包模式解析阶段读取；稀疏延迟资产在渲染期加载完成前为空） */
  data?: Uint8Array;
  /** 延迟资产引用（稀疏模式下未预取的媒体条目，渲染阶段经 AssetStore.load 读取） */
  lazy?: LazyAssetRef;
}

export interface SlideDeckDoc {
  format: "pptx" | "ppt";
  width: number;
  height: number;
  pages: SlidePage[];
  assets: Record<string, SlideAsset>;
}
