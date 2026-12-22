/**
 * 医疗数位影像（DICOM）只读预览文档模型。
 * 模型必须是可结构化克隆的纯数据对象（Worker → 主线程），像素坐标原点在左上角。
 */

/** 单条元数据标签（用于元数据面板展示） */
export interface DicomTag {
  /** 形如 "0010,0010" 的标签键 */
  tag: string;
  /** 标签中文/英文名称（未收录的标签为空串） */
  name: string;
  /** 值表示（VR） */
  vr: string;
  /** 格式化后的显示值 */
  value: string;
}

/** 像素来源：raw 为已解码的交错小端原始样点；jpeg 为封装 JPEG 帧字节流（渲染端用 Image 解码） */
export type DicomPixelSource =
  | {
      kind: "raw";
      /** 按帧连续存放：frame * height * width * samplesPerPixel * bytesPerSample */
      data: Uint8Array;
      bytesPerSample: 1 | 2;
    }
  | {
      kind: "jpeg";
      /** 每帧一个 JPEG 字节流 */
      frames: Uint8Array[];
    };

export interface DicomDoc {
  /** 实际格式标识（OpenResult.format 优先取该字段） */
  format: "dicom";
  width: number;
  height: number;
  /** 可显示的帧数（不超过解析上限） */
  frames: number;
  /** 文件声明的总帧数 */
  totalFrames: number;
  samplesPerPixel: number;
  /** 光度解释，如 MONOCHROME1 / MONOCHROME2 / RGB / YBR_FULL */
  photometric: string;
  bitsAllocated: number;
  bitsStored: number;
  /** 0 无符号 / 1 有符号 */
  pixelRepresentation: 0 | 1;
  /** 传输语法 UID */
  transferSyntax: string;
  /** 传输语法名称（便于展示） */
  transferSyntaxName: string;
  /** 默认窗位（标签值或由像素范围推导） */
  windowCenter?: number;
  /** 默认窗宽（标签值或由像素范围推导） */
  windowWidth?: number;
  rescaleIntercept: number;
  rescaleSlope: number;
  pixelSpacing?: string;
  /** 像素来源；无可用像素时为 null（仅展示元数据） */
  source: DicomPixelSource | null;
  tags: DicomTag[];
}
