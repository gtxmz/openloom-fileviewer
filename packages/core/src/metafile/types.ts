/** 图元文件（EMF / WMF）的公共类型与可序列化命令结构 */

export type MetafileKind = "emf" | "wmf";

/** 二维点（图元逻辑坐标） */
export interface MetafilePoint {
  x: number;
  y: number;
}

/** 矩形（图元逻辑坐标） */
export interface MetafileRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** EMF 世界变换矩阵（x' = m11*x + m21*y + dx，y' = m12*x + m22*y + dy） */
export interface MetafileTransform {
  m11: number;
  m12: number;
  m21: number;
  m22: number;
  dx: number;
  dy: number;
}

/** 状态类命令：DC 保存/恢复、窗口/视口映射、世界变换、裁剪、颜色与属性 */
export type MetafileStateCommand =
  | { type: "save" }
  | { type: "restore"; offset: number }
  | { type: "setWindowOrg"; x: number; y: number }
  | { type: "setWindowExt"; cx: number; cy: number }
  | { type: "setViewportOrg"; x: number; y: number }
  | { type: "setViewportExt"; cx: number; cy: number }
  | { type: "setMapMode"; mode: number }
  | { type: "setWorldTransform"; m11: number; m12: number; m21: number; m22: number; dx: number; dy: number }
  | { type: "modifyWorldTransform"; m11: number; m12: number; m21: number; m22: number; dx: number; dy: number; mode: number }
  | { type: "intersectClipRect"; left: number; top: number; right: number; bottom: number }
  | { type: "excludeClipRect"; left: number; top: number; right: number; bottom: number }
  | { type: "extSelectClipRgn"; rects: MetafileRect[]; mode?: number }
  | { type: "setTextColor"; color: number }
  | { type: "setBkColor"; color: number }
  | { type: "setBkMode"; mode: number }
  | { type: "setTextAlign"; align: number }
  | { type: "setPolyFillMode"; mode: number };

/** 对象表类命令：画笔 / 画刷 / 字体 / 系统调色板 */
export type MetafileObjectCommand =
  | { type: "createPen"; index: number; style: number; width: number; color: number }
  | { type: "createBrush"; index: number; style: number; color: number; hatch: number }
  | {
      type: "createFont";
      index: number;
      height: number;
      width: number;
      escapement: number;
      orientation: number;
      weight: number;
      italic: boolean;
      underline: boolean;
      strikeOut: boolean;
      charset: number;
      faceName: string;
    }
  | { type: "selectObject"; index: number }
  | { type: "deleteObject"; index: number };

/** 图形类命令：路径、直线、多边形、曲线、矩形、圆角矩形、椭圆、弧/弦/扇形 */
export type MetafileShapeCommand =
  | { type: "moveTo"; x: number; y: number }
  | { type: "lineTo"; x: number; y: number }
  | { type: "polyline"; points: MetafilePoint[] }
  | { type: "polygon"; points: MetafilePoint[] }
  | { type: "polyBezier"; points: MetafilePoint[] }
  | { type: "polyBezierTo"; points: MetafilePoint[] }
  | { type: "polyLineTo"; points: MetafilePoint[] }
  | { type: "rectangle"; left: number; top: number; right: number; bottom: number }
  | { type: "roundRect"; left: number; top: number; right: number; bottom: number; cornerW: number; cornerH: number }
  | { type: "ellipse"; left: number; top: number; right: number; bottom: number }
  | { type: "arc"; left: number; top: number; right: number; bottom: number; startX: number; startY: number; endX: number; endY: number }
  | { type: "chord"; left: number; top: number; right: number; bottom: number; startX: number; startY: number; endX: number; endY: number }
  | { type: "pie"; left: number; top: number; right: number; bottom: number; startX: number; startY: number; endX: number; endY: number };

/** 文本命令（x/y 为参考点；options 为 ETO_* 标志位） */
export type MetafileTextCommand = {
  type: "text";
  x: number;
  y: number;
  text: string;
  options: number;
  rect?: MetafileRect;
};

/** 位图命令：dib 为裸 DIB（BITMAPINFOHEADER 开头）的 base64；src 为源矩形（缺省整图） */
export type MetafileBitmapCommand = {
  type: "dibBits";
  x: number;
  y: number;
  width: number;
  height: number;
  /** DIB/BMP 字节（EMF/WMF 解析直接产出 Uint8Array；兼容旧的 Base64 字符串） */
  dib: string | Uint8Array;
  src?: MetafileRect;
  /** 常量透明度（EMR_ALPHABLEND 的 SrcConstantAlpha，0..255；0 按不透明 255 处理） */
  alpha?: number;
  /** 透明度格式（0=常量 alpha，1=源像素预乘 alpha） */
  alphaFormat?: number;
};

/** 路径括号命令：BeginPath 后图形在路径上累积，EndPath 后由 Fill/Stroke 命令一次性绘制 */
export type MetafilePathCommand =
  | { type: "beginPath" }
  | { type: "endPath" }
  | { type: "closeFigure" }
  | { type: "abortPath" }
  | { type: "fillPath" }
  | { type: "strokePath" }
  | { type: "strokeAndFillPath" };

/** 区域命令：rects 为区域数据展开后的矩形列表（设备坐标）；index 为画刷对象下标 */
export type MetafileRegionCommand =
  | { type: "fillRgn"; rects: MetafileRect[]; index?: number }
  | { type: "frameRgn"; rects: MetafileRect[]; index?: number; width?: number; height?: number }
  | { type: "invertRgn"; rects: MetafileRect[] }
  | { type: "paintRgn"; rects: MetafileRect[] };

/** 渐变顶点（color 为 COLORREF 风格 0x00BBGGRR；TriVertex.Alpha 忽略） */
export interface MetafileGradientVertex {
  x: number;
  y: number;
  color: number;
}

/** 渐变矩形：upperLeft / lowerRight 为 vertices 下标 */
export interface MetafileGradientRect {
  upperLeft: number;
  lowerRight: number;
}

/** 渐变三角形：三个顶点下标 */
export interface MetafileGradientTriangle {
  v1: number;
  v2: number;
  v3: number;
}

/** 渐变填充命令（EMR_GRADIENTFILL）：mode 0=水平、1=垂直、2=三角形 */
export type MetafileGradientCommand = {
  type: "gradientFill";
  mode: number;
  vertices: MetafileGradientVertex[];
  rects?: MetafileGradientRect[];
  triangles?: MetafileGradientTriangle[];
  bounds?: MetafileRect;
};

/** 图元文件命令（可序列化纯对象判别联合，坐标均为记录中的逻辑坐标） */
export type MetafileCommand =
  | MetafileStateCommand
  | MetafileObjectCommand
  | MetafileShapeCommand
  | MetafileTextCommand
  | MetafileBitmapCommand
  | MetafilePathCommand
  | MetafileRegionCommand
  | MetafileGradientCommand;

/** 解析结果 */
export interface MetafileInfo {
  kind: MetafileKind;
  /** 图元逻辑尺寸（px，按 96dpi：EMF rclFrame 0.01mm / WMF placeable inch 换算；无法取得时用 bounds/bbox） */
  width: number;
  height: number;
  commands: MetafileCommand[];
  /** 解析时跳过的未识别记录数（>0 时 renderMetafileToCanvas 触发一次 metafile.record 告警） */
  unknownRecords: number;
  /** 设备空间包围盒（记录原始坐标，paint 时用于把设备坐标换算到逻辑尺寸；缺省 {0,0,width,height}） */
  bounds?: MetafileRect;
}

/** renderMetafileToCanvas 的选项 */
export interface RenderMetafileOptions {
  /** 画布尺寸倍率（相对 96dpi 逻辑尺寸），缺省为 1 */
  scale?: number;
  /** 告警回调（未知记录、位图解码失败等） */
  onWarn?: (code: string, message: string) => void;
}

/** ETO_* 文本绘制选项（MS-EMF EmrText.fOptions） */
export const ETO_OPAQUE = 0x0002;
export const ETO_CLIPPED = 0x0004;
