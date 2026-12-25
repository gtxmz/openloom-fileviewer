/** OpenLoom FileViewer 文档插件模型：docx / doc / rtf 统一为流式块模型（纯对象 + TypedArray，可结构化克隆） */

import type { ChartSpec, LazyAssetRef } from "@open-loom.com/fileviewer-core";

export type DocFormat = "docx" | "doc" | "rtf";

export interface DocAsset {
  /** 图片字节（整包模式解析阶段读取；稀疏延迟资产在渲染期加载完成前为空） */
  data?: Uint8Array;
  mime: string;
  /** 延迟资产引用（稀疏模式下未预取的媒体条目，渲染阶段经 AssetStore.load 读取） */
  lazy?: LazyAssetRef;
}

export type DocAlign = "left" | "center" | "right" | "justify";

/** 浮动锚定信息（docx wp:anchor；坐标为相对 relativeH/V 基准的像素偏移或对齐方式） */
export interface DocFloat {
  /** 横向/纵向偏移（px） */
  xPx?: number;
  yPx?: number;
  /** 对齐方式（存在时优先于偏移） */
  alignH?: "left" | "center" | "right";
  alignV?: "top" | "center" | "bottom";
  relativeH?: "page" | "margin" | "column" | "character" | "line" | "paragraph" | "leftMargin" | "rightMargin" | "insideMargin" | "outsideMargin";
  relativeV?: "page" | "margin" | "paragraph" | "line" | "topMargin" | "bottomMargin" | "insideMargin" | "outsideMargin";
  /** 绕排方式：none 浮于文字（下方为 behindDoc）；square/tight/through 按矩形绕排；topAndBottom 上下避开 */
  wrap?: "none" | "square" | "tight" | "through" | "topAndBottom";
  wrapTopPx?: number;
  wrapBottomPx?: number;
  wrapLeftPx?: number;
  wrapRightPx?: number;
  /** 衬于文字下方 */
  behindDoc?: boolean;
  /** 层叠顺序（越大越靠上） */
  z?: number;
}

/** 文本框（内联或浮动）：盒内为可再次排版的块列表 */
export interface DocTextBox {
  /** 盒尺寸（px） */
  w: number;
  h: number;
  blocks: DocBlock[];
  fill?: string;
  line?: DocBorder;
  vAlign?: "top" | "center" | "bottom";
  /** 内边距 [上, 右, 下, 左]（px） */
  paddingPx?: [number, number, number, number];
  /** 形状随文字自适应大小（a:spAutoFit） */
  autoFit?: boolean;
  /** 浮动时存在；内联文本框缺省 */
  float?: DocFloat;
}

/** 内嵌图表：规格、尺寸与可选浮动定位（内联缺省，浮动由 float 承载） */
export interface DocChart {
  spec: ChartSpec;
  w: number;
  h: number;
  float?: DocFloat;
}

/** SmartArt 形状（坐标位于图框局部空间，px） */
export interface DocDiagramShape {
  x: number;
  y: number;
  w: number;
  h: number;
  fill?: string;
  stroke?: string;
  text?: string;
  fontSizePx?: number;
  textColor?: string;
}

/** 内嵌 SmartArt：形状列表与尺寸（drawing part 缺失时由数据节点文本生成网格布局） */
export interface DocDiagram {
  w: number;
  h: number;
  shapes: DocDiagramShape[];
  float?: DocFloat;
  label?: string;
}

/** VML 绝对定位线条（v:line）：坐标相对 float 锚点 */
export interface DocVLine {
  x1Px: number;
  y1Px: number;
  x2Px: number;
  y2Px: number;
  color: string;
  widthPx: number;
  float: DocFloat;
}

export interface DocRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  /** 字号（pt） */
  sizePt?: number;
  color?: string;
  highlight?: string;
  /** 西文字体名 */
  font?: string;
  /** 东亚字体名 */
  fontCjk?: string;
  baseline?: "super" | "sub";
  /** 字符宽度缩放百分比（w:w，100 为正常） */
  charScalePct?: number;
  /** 字符间距（twips，负值紧缩） */
  letterSpacingTwips?: number;
  /** 基线垂直偏移（pt，正抬高、负下移，w:position / 2） */
  vertOffsetPt?: number;
  /** 页码域（PAGE）占位文本：排版页眉页脚时替换为当前页码 */
  pageField?: "PAGE";
  link?: string;
  /** run 级内联图片：asset 缺省时按 label 占位显示（或按 externalSrc 外链加载） */
  image?: { asset?: string; w: number; h: number; label?: string; externalSrc?: string; float?: DocFloat };
  /** 内嵌图表（word/charts/chartN.xml 解析为 ChartSpec） */
  chart?: DocChart;
  /** 内嵌 SmartArt（word/diagrams 的 drawing/data 解析为形状列表） */
  diagram?: DocDiagram;
  /** 脚注/尾注引用：text 为显示的上标编号文本 */
  note?: { kind: "footnote" | "endnote"; id: string };
  /** 内联/浮动文本框：存在时 text 为空 */
  textbox?: DocTextBox;
  /** VML 绝对定位线条：存在时 text 为空 */
  vline?: DocVLine;
}

export interface DocBorder {
  color: string;
  widthPx: number;
}

/** 单元格四边与对角线边框 */
export interface DocCellBorders {
  top?: DocBorder;
  bottom?: DocBorder;
  left?: DocBorder;
  right?: DocBorder;
  /** 左上到右下对角线 */
  tl2br?: DocBorder;
  /** 右上到左下对角线 */
  tr2bl?: DocBorder;
}

export interface DocListInfo {
  /** 项目符号字符（无序列表） */
  char?: string;
  /** 编号文本（有序列表，如 "1."） */
  number?: string;
  level: number;
}

export interface DocTabStop {
  /** 制表位位置（相对段落内容框的 px） */
  posPx: number;
  val: "left" | "center" | "right";
  /** 前导符：dot 为点线（目录条目常用） */
  leader?: "dot";
}

/** 段落框架定位（docx w:framePr）：组内段落脱离正文流，按锚定基准区绝对定位 */
export interface DocParaFrame {
  /** 相对锚定基准区左上角的偏移（px） */
  xPx?: number;
  yPx?: number;
  /** 对齐方式（xAlign / yAlign，存在时优先于偏移） */
  alignH?: "left" | "center" | "right";
  alignV?: "top" | "center" | "bottom";
  /** 定位基准区（hAnchor / vAnchor） */
  relativeH?: "page" | "margin" | "text" | "char";
  relativeV?: "page" | "margin" | "text" | "line";
  /** 框宽/框高（px；宽缺省时铺满基准区，高缺省时由内容决定） */
  wPx?: number;
  hPx?: number;
  wrap?: "around" | "notBeside" | "through" | "topAndBottom" | "none";
  hSpacePx?: number;
  vSpacePx?: number;
}

/** 浮动表格定位（docx w:tblpPr） */
export interface DocFloatTable {
  xPx?: number;
  yPx?: number;
  alignH?: "left" | "center" | "right";
  alignV?: "top" | "center" | "bottom";
  relativeH?: "page" | "margin" | "text";
  relativeV?: "page" | "margin" | "text";
  leftFromTextPx?: number;
  rightFromTextPx?: number;
  topFromTextPx?: number;
  bottomFromTextPx?: number;
}

export interface DocParagraph {
  kind: "paragraph";
  runs: DocRun[];
  align?: DocAlign;
  styleId?: string;
  /** 制表位（w:tabs） */
  tabs?: DocTabStop[];
  /** 左缩进（px） */
  marginLeftPx?: number;
  /** 右缩进（px） */
  marginRightPx?: number;
  /** 首行缩进（px）：正为首行缩进，负为悬挂缩进 */
  firstLinePx?: number;
  spaceBeforePt?: number;
  spaceAfterPt?: number;
  /** 自动段前间距（w:beforeAutospacing）：由 Word 按上下文取自动间距，覆盖 spaceBeforePt */
  beforeAutoSpacing?: boolean;
  /** 自动段后间距（w:afterAutospacing）：由 Word 按上下文取自动间距，覆盖 spaceAfterPt */
  afterAutoSpacing?: boolean;
  /** 行距倍数（1 = 单倍） */
  lineSpacing?: number;
  /** 固定行距（pt） */
  lineSpacingPt?: number;
  list?: DocListInfo;
  borderTop?: DocBorder;
  borderBottom?: DocBorder;
  borderLeft?: DocBorder;
  borderRight?: DocBorder;
  shading?: string;
  pageBreakBefore?: boolean;
  /** 与下段同页（w:keepNext；内置标题样式默认开启） */
  keepNext?: boolean;
  /** 段内不拆页（w:keepLines） */
  keepLines?: boolean;
  /** 孤行/寡行控制（w:widowControl；缺省开启，与 Word 默认一致；false 表示显式关闭） */
  widowControl?: boolean;
  /** 默认字号（pt，段落内未显式指定时使用） */
  defaultSizePt?: number;
  /** 段落标记字号（pt，pPr/rPr 或样式默认字号；参与末行行高） */
  markSizePt?: number;
  defaultColor?: string;
  /** 段落框架（w:framePr）：存在时该段脱离正文流，与相邻同框架段落合并后绝对定位 */
  frame?: DocParaFrame;
  /** 对齐文档网格（w:snapToGrid；缺省开启，false 表示显式关闭） */
  snapToGrid?: boolean;
  /** 所属节的文档网格单行高度（px，docGrid/@linePitch）；存在且对齐网格时参与行高计算 */
  gridLinePx?: number;
  /** 所属节序号（缺省 0） */
  sectionIndex?: number;
}

export interface DocTableBorders {
  top?: DocBorder;
  bottom?: DocBorder;
  left?: DocBorder;
  right?: DocBorder;
  insideH?: DocBorder;
  insideV?: DocBorder;
}

export interface DocTableCell {
  colSpan: number;
  rowSpan: number;
  covered?: boolean;
  widthPx: number;
  fill?: string;
  vAlign?: "top" | "center" | "bottom";
  marginTopPx?: number;
  marginRightPx?: number;
  marginBottomPx?: number;
  marginLeftPx?: number;
  borders?: DocCellBorders;
  blocks: DocBlock[];
}

export interface DocTableRow {
  heightPx?: number;
  cells: DocTableCell[];
}

export interface DocTable {
  kind: "table";
  colWidthsPx: number[];
  rows: DocTableRow[];
  align?: DocAlign;
  borders?: DocTableBorders;
  cellMarginPx?: number;
  cellMarginTopPx?: number;
  cellMarginBottomPx?: number;
  /** 固定表格布局（tblLayout=fixed）：保留 tblGrid 原列宽，不按版心宽度等比缩放 */
  fixedLayout?: boolean;
  /** 显式表宽（w:tblW dxa）：超出版心时 Word 仍保留该宽度并允许溢出页边距 */
  widthPx?: number;
  /** 浮动表格定位（w:tblpPr）：存在时表格脱离正文流按锚点定位 */
  floatTable?: DocFloatTable;
  /** 表前额外间距（px；.doc 绝对定位表相对前段底部的偏移） */
  spaceBeforePx?: number;
  /** 所属节序号（缺省 0） */
  sectionIndex?: number;
}

export interface DocPageBreak {
  kind: "pageBreak";
  sectionIndex?: number;
}

/** 脚注 / 尾注内容 */
export interface DocNote {
  blocks: DocBlock[];
}

export type DocBlock = DocParagraph | DocTable | DocPageBreak;

export interface DocHeaderFooter {
  blocks: DocBlock[];
  /** 距页边界的距离（px） */
  distancePx?: number;
}

/** 分栏设置 */
export interface DocColumns {
  /** 栏数（1 为不分栏） */
  num: number;
  /** 栏间距（px） */
  spacePx?: number;
  /** 栏间分隔线 */
  sep?: boolean;
  /** 不等宽时各栏宽（px，按内容区总宽的比例/绝对值由 layout 归一化） */
  widthsPx?: number[];
}

/** 文档节：页面尺寸、边距、分节方式、分栏与分节页眉页脚 */
export interface DocSection {
  pageWidthPx: number;
  pageHeightPx: number;
  marginTopPx: number;
  marginRightPx: number;
  marginBottomPx: number;
  marginLeftPx: number;
  /** 该节的起始方式（缺省 nextPage） */
  type?: "nextPage" | "continuous" | "evenPage" | "oddPage";
  /** 首页使用独立的首页页眉页脚 */
  titlePg?: boolean;
  /** 奇偶页不同 */
  facingPages?: boolean;
  /** 文档网格单行高度（px，docGrid/@linePitch） */
  gridLinePx?: number;
  columns?: DocColumns;
  headerDistancePx?: number;
  footerDistancePx?: number;
  headerDefault?: DocHeaderFooter;
  headerFirst?: DocHeaderFooter;
  headerEven?: DocHeaderFooter;
  footerDefault?: DocHeaderFooter;
  footerFirst?: DocHeaderFooter;
  footerEven?: DocHeaderFooter;
}

export interface DocDocument {
  format: DocFormat;
  pageWidthPx: number;
  pageHeightPx: number;
  marginTopPx: number;
  marginRightPx: number;
  marginBottomPx: number;
  marginLeftPx: number;
  blocks: DocBlock[];
  /** 单节/兼容字段：整篇页眉页脚（存在 sections 时以各节的 header 与 footer 字段为准） */
  header?: DocHeaderFooter;
  footer?: DocHeaderFooter;
  /** 多节集合（按 sectionIndex 索引）；缺省视为单节且沿用顶层页面设置 */
  sections?: DocSection[];
  /** 脚注内容（id → 备注块） */
  footnotes?: Record<string, DocNote>;
  /** 尾注内容（id → 备注块） */
  endnotes?: Record<string, DocNote>;
  assets: Record<string, DocAsset>;
}

/** 默认页面（A4、四周 1 英寸边距），单位 px（96dpi） */
export const DEFAULT_PAGE: { widthPx: number; heightPx: number; marginPx: number } = {
  widthPx: 793.7,
  heightPx: 1122.5,
  marginPx: 96
};
