/** 表格插件的统一工作簿模型（xlsx / xls 解析产物，渲染器消费） */
import type { ChartSpec, LazyAssetRef } from "@open-loom.com/fileviewer-core";

/** 预览渲染的最大行数；解析阶段可据此避免为不可见行物化单元格对象 */
export const MAX_SHEET_ROWS = 200000;

export interface SheetFont {
  name?: string;
  /** 字号（磅） */
  sizePt?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  /** CSS 颜色 */
  color?: string;
}

/** 单元格富文本片段（xlsx sharedStrings / inlineStr 中 <r> 的 run）：局部覆盖单元格字体样式，缺省字段继承单元格样式 */
export interface SheetRichRun {
  /** 片段文本 */
  t: string;
  /** CSS 颜色 */
  color?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  /** 字体名（原始名称） */
  font?: string;
  /** 字号（磅） */
  sizePt?: number;
}

export interface SheetBorderSide {
  /** thin | medium | thick | dashed | dotted | double | hair */
  style: string;
  color?: string;
}

export interface SheetBorders {
  top?: SheetBorderSide;
  right?: SheetBorderSide;
  bottom?: SheetBorderSide;
  left?: SheetBorderSide;
}

export interface SheetFillStop {
  /** 0~1 位置 */
  pos: number;
  /** CSS 颜色 */
  color: string;
}

/** 填充：纯色字符串（兼容旧模型）、渐变、图案 */
export type SheetFill =
  | { kind: "solid"; color: string }
  | { kind: "gradient"; gradientType: "linear" | "path"; degree: number; stops: SheetFillStop[] }
  | { kind: "pattern"; pattern: string; fg?: string; bg?: string };

export interface SheetStyle {
  font?: SheetFont;
  /** 背景填充：CSS 颜色字符串，或渐变/图案对象 */
  fill?: string | SheetFill;
  border?: SheetBorders;
  alignH?: "left" | "center" | "right" | "justify";
  alignV?: "top" | "middle" | "bottom";
  wrap?: boolean;
  /** 文本旋转角度（度，顺时针为正） */
  rotation?: number;
  indent?: number;
}

/** 工作表上浮动的图片（绘图锚定到单元格区域） */
export interface SheetImage {
  /** 锚点：像素坐标（相对工作表内容区左上角） */
  x: number;
  y: number;
  w: number;
  h: number;
  /** 图片字节（整包模式解析阶段读取；稀疏延迟资产在渲染期加载完成前为空） */
  data?: Uint8Array;
  /** 延迟资产引用（稀疏模式下未预取的媒体条目，渲染阶段经 AssetStore.load 读取） */
  lazy?: LazyAssetRef;
  mime?: string;
  /** 源裁剪比例 0~1 */
  crop?: { left: number; top: number; right: number; bottom: number };
  /** 旋转角度（度） */
  rotation?: number;
  flipH?: boolean;
  flipV?: boolean;
  /** 锚定模式（用于虚拟滚动裁剪/排序）：twoCell | oneCell | absolute */
  anchor?: "twoCell" | "oneCell" | "absolute";
  /** 图片替代文本 */
  alt?: string;
}

/** 工作表上的浮动图表 */
export interface SheetChart {
  x: number;
  y: number;
  w: number;
  h: number;
  /** 图表规范（DrawingML chart / BIFF chart 解析产物，保持可结构化克隆） */
  spec: ChartSpec;
  anchor?: "twoCell" | "oneCell" | "absolute";
}

/** 单元格批注 */
export interface SheetComment {
  r: number;
  c: number;
  author: string;
  text: string;
}

export type SheetCfRuleType =
  | "cellIs"
  | "expression"
  | "colorScale"
  | "dataBar"
  | "iconSet"
  | "top10"
  | "aboveAverage"
  | "duplicateValues"
  | "uniqueValues"
  | "containsText"
  | "notContainsText"
  | "beginsWith"
  | "endsWith"
  | "containsBlanks"
  | "notContainsBlanks"
  | "containsErrors"
  | "notContainsErrors"
  | "timePeriod";

export interface SheetCfStop {
  pos: number;
  color: string;
}

export interface SheetCfRule {
  type: SheetCfRuleType;
  /** 对应 OOXML operator（greaterThan 等） */
  operator?: string;
  /** 公式/比较值（1~2 个；expression 规则为 1 个） */
  formulas?: string[];
  priority: number;
  stopIfTrue?: boolean;
  /** dxf 样式索引（指向 styles.xml 的 dxfs） */
  dxfId?: number;
  // colorScale
  cfvo?: { type: string; val?: string }[];
  colors?: string[];
  // dataBar / iconSet
  barColor?: string;
  showValue?: boolean;
  iconSet?: string;
  // top10
  rank?: number;
  percent?: boolean;
  bottom?: boolean;
  // aboveAverage
  aboveAverage?: boolean;
  equalAverage?: boolean;
  stdDev?: number;
  // 文本规则
  text?: string;
  timePeriod?: string;
}

export interface SheetConditionalFormatting {
  /** sqref 区域（解析为矩形列表） */
  ranges: SheetMerge[];
  rules: SheetCfRule[];
}

/** 差分样式（条件格式引用） */
export interface SheetDxfStyle {
  fill?: string;
  fontColor?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  border?: SheetBorders;
}

export type SheetDvType =
  | "whole"
  | "decimal"
  | "list"
  | "date"
  | "time"
  | "textLength"
  | "custom"
  | "none";

export interface SheetDataValidation {
  ranges: SheetMerge[];
  type: SheetDvType;
  operator?: string;
  formula1?: string;
  formula2?: string;
  /** list 类型的候选项（内联已拆分，或保留引用公式） */
  listItems?: string[];
  listRef?: string;
  allowBlank?: boolean;
  showDropDown?: boolean;
  promptTitle?: string;
  prompt?: string;
  error?: string;
  showInputMessage?: boolean;
}

export interface SheetCell {
  /** 最终显示文本（已应用数字格式 / 共享字符串 / 布尔 / 错误值） */
  v: string;
  /** 样式索引（指向 WorkbookDoc.styles；缺省 0） */
  s?: number;
  /** 原始值类型 */
  type?: "n" | "s" | "b" | "e" | "str";
  /** 原始数值（数值型单元格） */
  raw?: number;
  /** 公式文本（阶段 A 保存结构，阶段 E 接入求值）；共享公式从格在解析阶段已展开为完整文本 */
  f?: string;
  /** 公式类型（XML `<f t>`：shared / array / dataTable；普通公式缺省） */
  fType?: "shared" | "array" | "dataTable";
  /** 共享公式组索引（XML `<f si>`） */
  fSi?: number;
  /** 共享公式主格或数组公式覆盖范围（XML `<f ref>`） */
  fRef?: string;
  /** 富文本片段（仅当文本含带样式的 run 时存在；各片段文本拼接等于 v） */
  runs?: SheetRichRun[];
}

export interface SheetMerge {
  /** 0-based，含端点 */
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

export interface SheetFreeze {
  rows: number;
  cols: number;
}

export interface SheetData {
  name: string;
  /** 稀疏单元格表：rows[行号][列号] */
  rows: Record<number, Record<number, SheetCell>>;
  /** 行高 px（稀疏） */
  rowHeights?: Record<number, number>;
  /** 自动行高行索引（未显式设 customHeight 的行；渲染层可按内容重算高度下限） */
  autoRows?: number[];
  /** 列宽 px（稀疏） */
  colWidths?: Record<number, number>;
  defaultColWidthPx: number;
  defaultRowHeightPx: number;
  hiddenRows?: number[];
  hiddenCols?: number[];
  merges?: SheetMerge[];
  freeze?: SheetFreeze;
  /** 浮动图片（绘图层） */
  images?: SheetImage[];
  /** 浮动图表 */
  charts?: SheetChart[];
  /** 图表工作表（BIFF BOUNDSHEET.dt=2）整页图表；存在时渲染器按整页绘制 */
  chartSheet?: ChartSpec;
  /** 单元格批注 */
  comments?: SheetComment[];
  /** 条件格式 */
  conditionalFormats?: SheetConditionalFormatting[];
  /** 数据验证 */
  dataValidations?: SheetDataValidation[];
  maxRow: number;
  maxCol: number;
}

export interface WorkbookDoc {
  format: "xlsx" | "xls" | "xlsb" | "csv";
  sheets: SheetData[];
  styles: SheetStyle[];
  /** 差分样式（条件格式引用；xlsx 来自 styles.xml 的 dxfs） */
  dxfs?: SheetDxfStyle[];
  /** 各样式索引对应的数字格式串（公式求值结果套用显示格式用） */
  formats?: (string | undefined)[];
  /** 1904 日期系统（公式日期序列与结果显示一致） */
  date1904?: boolean;
  /** 定义名称（xlsx workbook.xml 的 definedNames；localSheetId 为 0 基工作表索引） */
  definedNames?: SheetDefinedName[];
  /** 解析时产生的降级提示（由 core 的 warn 事件透出，冗余保留便于调试） */
  warnings?: string[];
}

/** 定义名称：名称 → 公式/常量表达式（如 `0.08`、`Sheet1!$A$1:$A$5`） */
export interface SheetDefinedName {
  name: string;
  formula: string;
  /** 仅作用于该工作表（0 基索引）；缺省为工作簿级名称 */
  localSheetId?: number;
  /** 名称不可见（hidden）不影响求值，仅记录 */
  hidden?: boolean;
}
