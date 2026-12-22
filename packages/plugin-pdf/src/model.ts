/**
 * PDF 预览文档模型。
 * 解析产物必须是可结构化克隆的纯数据对象（Worker → 主线程）；
 * 所有路径、变换、文字位置均已换算到 PDF 用户空间（pt，y 轴向上），旋转由页面 rotation 描述。
 */

/** 仿射矩阵 [a, b, c, d, e, f]：x' = a*x + c*y + e，y' = b*x + d*y + f */
export type PdfMatrix = [number, number, number, number, number, number];

/** 路径构造指令（已变换到 PDF 用户空间） */
export type PdfPathOp =
  | ["m", number, number]
  | ["l", number, number]
  | ["c", number, number, number, number, number, number]
  | ["h"];

export interface PdfStroke {
  color: string;
  width: number;
  cap: number;
  join: number;
  miter: number;
  dash: number[] | null;
  phase: number;
}

export interface PdfGradientStop {
  /** 0..1 */
  pos: number;
  color: string;
}

export type PdfShading =
  | {
      kind: "axial";
      x0: number;
      y0: number;
      x1: number;
      y1: number;
      extend: boolean;
      stops: PdfGradientStop[];
    }
  | {
      kind: "radial";
      x0: number;
      y0: number;
      r0: number;
      x1: number;
      y1: number;
      r1: number;
      extend: boolean;
      stops: PdfGradientStop[];
    };

export interface PdfFontDesc {
  /** CSS 字体栈 */
  family: string;
  bold: boolean;
  italic: boolean;
}

export interface PdfGlyph {
  /** 绘制的文本（ToUnicode 可能映射为多个字符，如连字 fi） */
  text: string;
  /** 相对当前文本矩阵原点的 x 偏移（文本空间单位，已含字号与水平缩放） */
  x: number;
}

export type PdfCommand =
  | { op: "save" }
  | { op: "restore" }
  | { op: "clip"; path: PdfPathOp[]; evenOdd: boolean }
  | {
      op: "paint";
      path: PdfPathOp[];
      evenOdd?: boolean;
      fill?: string;
      stroke?: PdfStroke;
      blend?: string;
    }
  | {
      op: "fillShading";
      path: PdfPathOp[];
      evenOdd?: boolean;
      shading: PdfShading;
      matrix: PdfMatrix;
      blend?: string;
    }
  | { op: "shading"; shading: PdfShading; matrix: PdfMatrix; alpha?: number; blend?: string }
  | { op: "image"; asset: string; matrix: PdfMatrix; alpha?: number; blend?: string }
  | { op: "imagePlaceholder"; matrix: PdfMatrix; label: string }
  | {
      op: "text";
      matrix: PdfMatrix;
      fontSize: number;
      hScale: number;
      rise: number;
      color: string;
      strokeColor?: string;
      strokeWidth?: number;
      renderMode: number;
      font: PdfFontDesc;
      glyphs: PdfGlyph[];
      blend?: string;
    };

export type PdfImageAsset =
  | {
      kind: "jpeg";
      data: Uint8Array;
      width: number;
      height: number;
      /** 软蒙版（灰度 alpha），解析阶段已解码为 width*height 字节 */
      smask?: Uint8Array;
    }
  | {
      kind: "raw";
      width: number;
      height: number;
      rgba: Uint8Array;
    };

export interface PdfLink {
  /** 链接点击区域（PDF 用户空间 pt，y 轴向上）[x0, y0, x1, y1] */
  rect: [number, number, number, number];
  /** 目标地址（解析阶段已校验为 http / https / mailto） */
  url: string;
}

export interface PdfPage {
  /** 可见区域 [x0, y0, x1, y1]（CropBox 或 MediaBox，PDF 用户空间） */
  box: [number, number, number, number];
  /** 可见区域宽高（pt，未旋转） */
  width: number;
  height: number;
  /** 页面旋转角度（顺时针 0 / 90 / 180 / 270） */
  rotation: number;
  commands: PdfCommand[];
  /** 页面内的 URI 超链接注释区域，无链接时省略 */
  links?: PdfLink[];
}

export interface PdfDoc {
  format: "pdf" | "ai";
  version?: string;
  pageCount: number;
  pages: PdfPage[];
  images: Record<string, PdfImageAsset>;
  title?: string;
  author?: string;
}
