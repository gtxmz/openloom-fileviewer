/**
 * 可执行文件 / 二进制头信息预览文档模型。
 * 模型必须是可结构化克隆的纯数据对象（Worker → 主线程）。
 */

export type BinaryKind = "pe" | "elf" | "macho" | "wasm" | "class" | "unknown";

export interface BinaryEntry {
  /** 中文标签（固定宽度列） */
  label: string;
  /** 文本值（全部为字符串，渲染器按纯文本写入 DOM） */
  value: string;
}

export interface BinaryDoc {
  /** 实际格式标识（OpenResult.format 优先取该字段） */
  format: string;
  /** 文件头识别出的二进制类型 */
  kind: BinaryKind;
  /** 标题：优先使用文件名，否则为类型描述 */
  title: string;
  /** 头信息键值对，按展示顺序排列 */
  entries: BinaryEntry[];
}
