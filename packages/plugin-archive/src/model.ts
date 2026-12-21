/**
 * 压缩包预览文档模型。
 * 模型必须是可结构化克隆的纯数据对象（Worker → 主线程）。
 */

/** 压缩包内节点（文件或目录），目录自带 children 树 */
export interface ArchiveNode {
  /** 节点显示名称（路径末段） */
  name: string;
  /** 规范化后的包内路径（以 / 分隔，目录不带结尾 /） */
  path: string;
  /** 在压缩包中的原始条目路径（按条目解压时用于精确查找）；目录与单文件 GZ 可省略 */
  raw?: string;
  isDir: boolean;
  /** 解压后大小（字节） */
  size: number;
  /** 压缩后大小（字节；格式不提供时省略） */
  compressedSize?: number;
  /** 该条目已加密（无法直接预览） */
  encrypted?: boolean;
  /** 子节点（仅目录有） */
  children?: ArchiveNode[];
}

export interface ArchiveDoc {
  /** 实际识别的压缩格式：zip / rar / tar / gz / tgz / 7z */
  format: string;
  /** 顶层节点（目录在前，同级按名称排序） */
  entries: ArchiveNode[];
  /** 文件条目总数（不含目录） */
  fileCount: number;
  /** 目录条目总数（含隐式目录） */
  dirCount: number;
  /** 全部文件解压后大小合计（字节） */
  totalSize: number;
  /** 格式暂不支持预览时的说明（如 7z）；存在时 entries 为空 */
  unsupported?: string;
}
