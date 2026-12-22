/**
 * OpenDocument 预览文档模型。
 * 模型必须是可结构化克隆的纯数据对象（Worker → 主线程），
 * 不含函数、类实例、DOM 节点或 Blob。
 */

/** 插件支持的 OpenDocument 子格式标识 */
export type OdfFormat = "odt" | "ods" | "odp";

/** 标题块（text:h） */
export interface OdfHeadingBlock {
  type: "heading";
  /** 标题级别，1-6 */
  level: number;
  text: string;
}

/** 段落块（text:p） */
export interface OdfParagraphBlock {
  type: "paragraph";
  text: string;
}

/** 列表块（text:list） */
export interface OdfListBlock {
  type: "list";
  /** 是否为有序列表 */
  ordered: boolean;
  items: string[];
}

/** 表格块（table:table） */
export interface OdfTableBlock {
  type: "table";
  rows: string[][];
}

export type OdfBlock = OdfHeadingBlock | OdfParagraphBlock | OdfListBlock | OdfTableBlock;

/** 文字文档模型（ODT） */
export interface OdfTextDoc {
  format: "odt";
  kind: "text";
  title: string;
  /** 文档语言（content.xml 的 xml:lang 或 meta.xml 的 dc:language） */
  lang?: string;
  blocks: OdfBlock[];
  /** 是否存在因限额被截断的内容 */
  truncated: boolean;
}

/** 工作表与单元格矩阵 */
export interface OdfSheet {
  name: string;
  rows: string[][];
  truncated: boolean;
}

/** 电子表格模型（ODS） */
export interface OdfSheetDoc {
  format: "ods";
  kind: "sheet";
  title: string;
  sheets: OdfSheet[];
  truncated: boolean;
}

/** 单页幻灯片文本 */
export interface OdfSlide {
  name: string;
  paragraphs: string[];
  /** 是否为隐藏页（drawing-page 样式 presentation:visibility="hidden"） */
  hidden?: boolean;
}

/** 演示文稿模型（ODP） */
export interface OdfSlideDoc {
  format: "odp";
  kind: "slide";
  title: string;
  slides: OdfSlide[];
}

/** ODF 预览文档模型（按 kind 区分的判别联合） */
export type OdfDoc = OdfTextDoc | OdfSheetDoc | OdfSlideDoc;
