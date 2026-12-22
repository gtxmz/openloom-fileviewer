/**
 * 字体预览文档模型。
 * 模型必须是可结构化克隆的纯数据对象（Worker → 主线程）。
 */

export type FontFormat = "ttf" | "otf" | "woff";

export interface FontDoc {
  /** 实际格式标识（OpenResult.format 优先取该字段） */
  format: FontFormat;
  family: string;
  subfamily: string;
  fullName: string;
  version: string;
  copyright?: string;
  designer?: string;
  license?: string;
  /** OS/2 usWeightClass（100-900）及常见名称映射 */
  weightClass?: number;
  weightLabel?: string;
  /** head.unitsPerEm */
  unitsPerEm: number;
  /** maxp.numGlyphs */
  numGlyphs: number;
  /** 覆盖的 Unicode 码点（去重升序，最多保留前 5000 个） */
  codepoints: number[];
  /** 覆盖码点总数（截断时为估算值） */
  codepointCount: number;
  /** 覆盖码点超过模型保留上限被截断 */
  truncated: boolean;
  /** 是否覆盖 CJK 统一表意文字区（0x4E00-0x9FFF） */
  hasCjk: boolean;
  /** head.fontRevision（16.16 定点数转十进制字符串） */
  fontRevision?: string;
  /** head 表的字体包围盒 */
  xMin?: number;
  yMin?: number;
  xMax?: number;
  yMax?: number;
  /** OS/2 sTypoAscender / sTypoDescender（存在时） */
  ascender?: number;
  descender?: number;
  /** 原始文件字节（渲染端用于 @font-face） */
  data: Uint8Array;
}
