/**
 * 图片预览文档模型（单个独立图片文件）。
 * 模型必须是可结构化克隆的纯数据对象（Worker → 主线程）。
 */

export type ImageFormat =
  | "png"
  | "jpeg"
  | "gif"
  | "bmp"
  | "webp"
  | "svg"
  | "ico"
  | "cur"
  | "tiff"
  | "emf"
  | "wmf"
  | "pict"
  | "avif"
  | "psd"
  | "tga";

export interface ImageDoc {
  format: ImageFormat;
  mime: string;
  /** 解析阶段得到的固有像素尺寸；未知时为 0（渲染时以实际解码结果为准） */
  width: number;
  height: number;
  /** 原始文件字节 */
  data: Uint8Array;
}
