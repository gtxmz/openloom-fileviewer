/**
 * EPUB 电子书只读预览文档模型。
 * 模型必须是可结构化克隆的纯数据对象（Worker → 主线程），不含函数、类实例、DOM、Blob。
 */
import type { LazyAssetRef } from "@open-loom.com/fileviewer-core";

/** 根节点元素：tag 仅来自解析端的白名单，attrs 仅保留安全属性（如 a 的 href 文本） */
export interface EpubElementNode {
  type: "element";
  tag: string;
  attrs?: Record<string, string>;
  children: EpubNode[];
}

/** 文本节点 */
export interface EpubTextNode {
  type: "text";
  text: string;
}

/** 图片节点：resourceId 对应 resources 的键（manifest 条目路径），由渲染端异步解析 Blob URL */
export interface EpubImageNode {
  type: "image";
  resourceId: string;
  alt?: string;
}

export type EpubNode = EpubElementNode | EpubTextNode | EpubImageNode;

/** 二进制资源（图片等） */
export interface EpubResource {
  mime: string;
  /** 图片字节（整包模式解析阶段读取；稀疏延迟资产在渲染期加载完成前为空） */
  data?: Uint8Array;
  /** 延迟资产引用（稀疏模式下未预取的媒体条目，渲染阶段经 AssetStore.load 读取） */
  lazy?: LazyAssetRef;
}

/** 单个章节（spine 中的一项） */
export interface EpubChapter {
  id: string;
  title: string;
  nodes: EpubNode[];
}

export interface EpubDoc {
  /** 实际格式标识（OpenResult.format 优先取该字段） */
  format: "epub";
  title: string;
  author: string;
  language: string;
  /** dc:identifier（可选元数据） */
  identifier?: string;
  chapters: EpubChapter[];
  /** 资源键（manifest 条目路径）→ 字节与 MIME */
  resources: Record<string, EpubResource>;
}
