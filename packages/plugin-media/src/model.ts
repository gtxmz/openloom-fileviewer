/**
 * 媒体预览文档模型（单个独立音频 / 视频文件）。
 * 模型必须是可结构化克隆的纯数据对象（Worker → 主线程）。
 */

export type MediaFormat =
  | "mp3"
  | "wav"
  | "ogg"
  | "oga"
  | "opus"
  | "flac"
  | "m4a"
  | "aac"
  | "weba"
  | "mp4"
  | "m4v"
  | "webm"
  | "mov"
  | "ogv";

export type MediaKind = "audio" | "video";

export interface MediaDoc {
  /** 实际格式标识（OpenResult.format 优先取该字段） */
  format: MediaFormat;
  /** 音频或视频 */
  kind: MediaKind;
  /** 创建 Blob URL 使用的 MIME 类型 */
  mime: string;
  /** 文件字节数 */
  size: number;
  /** 原始文件字节（渲染时经 host.assets.resolve 生成 Blob URL） */
  data: Uint8Array;
}
