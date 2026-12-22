/**
 * OFD 预览文档模型。
 * 解析产物必须是可结构化克隆的纯数据对象（Worker → 主线程）：
 * 仅由普通对象、数组、字符串、数字与 Uint8Array 组成，不得包含类实例或函数。
 * 所有坐标、尺寸、线宽与字号均已统一换算为 CSS px（96dpi，1mm = 96 / 25.4 px）。
 */
import type { LazyAssetRef, PathCmd } from "@open-loom.com/fileviewer-core";

/** 文档内嵌图像资源（键为资源编号，值为 MIME 与原始字节） */
export interface OfdResource {
  mime: string;
  /** 图像字节（整包模式解析阶段读取；稀疏延迟资产在渲染期加载完成前为空） */
  data?: Uint8Array;
  /** 延迟资产引用（稀疏模式下未预取的媒体条目，渲染阶段经 AssetStore.load 读取） */
  lazy?: LazyAssetRef;
}

/** 矢量路径对象（坐标已换算为页面绝对 px） */
export interface OfdPathItem {
  kind: "path";
  x: number;
  y: number;
  w: number;
  h: number;
  /** 绝对坐标路径指令（与 core 的 PathCmd 一致） */
  cmds: PathCmd[];
  /** 线宽（px） */
  lineWidth: number;
  /** 描边颜色（CSS 颜色），null 表示不描边 */
  stroke: string | null;
  /** 填充颜色（CSS 颜色），null 表示不填充 */
  fill: string | null;
}

/** 文本对象（Boundary 左上角为 x/y，渲染时按高度垂直居中近似基线） */
export interface OfdTextItem {
  kind: "text";
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  /** 字号（px） */
  size: number;
  /** 文本颜色（CSS 颜色） */
  color: string;
  /** OFD 字体名（用于近似匹配 CSS 字体），缺省时回退 sans-serif */
  font?: string;
}

/** 图像对象（引用的字节存于 OfdDoc.resources[resourceId]） */
export interface OfdImageItem {
  kind: "image";
  x: number;
  y: number;
  w: number;
  h: number;
  resourceId: string;
}

export type OfdItem = OfdPathItem | OfdTextItem | OfdImageItem;

/** 单个页面：尺寸与按层叠顺序排列的绘制项 */
export interface OfdPage {
  width: number;
  height: number;
  items: OfdItem[];
}

/** OFD 解析文档模型 */
export interface OfdDoc {
  format: "ofd";
  pageWidth: number;
  pageHeight: number;
  pages: OfdPage[];
  resources: Record<string, OfdResource>;
}
