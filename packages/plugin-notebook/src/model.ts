/**
 * 笔记本预览文档模型。
 * 模型必须是可结构化克隆的纯数据对象（Worker → 主线程），无函数、类实例、DOM、Blob。
 */

export interface NotebookOutput {
  /** 输出类型：stream（stdout/stderr 流）、text（富文本结果）、error（异常回溯）、image（位图） */
  kind: "stream" | "text" | "error" | "image";
  /** stream 的输出流名（stdout/stderr）或 error 的异常名 */
  name?: string;
  /** 文本类输出内容 */
  text?: string;
  /** 文本类输出的 MIME（如 text/plain、text/html）或图片输出的 MIME（image/png、image/jpeg） */
  mime?: string;
  /** 图片输出的二进制数据（渲染时经 host.assets.resolve 生成 URL） */
  data?: Uint8Array;
}

export interface NotebookCell {
  /** 单元格类型 */
  cellType: "markdown" | "code" | "raw";
  /** 源内容（数组形式的各行已合并） */
  source: string;
  /** 代码单元格的执行序号（未执行时缺省） */
  executionCount?: number;
  /** 代码单元格的输出列表 */
  outputs: NotebookOutput[];
}

export interface NotebookDoc {
  /** 实际格式标识（OpenResult.format 优先取该字段） */
  format: "ipynb";
  /** 笔记本格式主版本号 */
  nbformat: number;
  /** 内核语言（metadata.language_info.name / kernelspec.language） */
  language?: string;
  /** 内核名（metadata.kernelspec.name / display_name） */
  kernelName?: string;
  /** 单元格总数（与 cells.length 一致） */
  cellCount: number;
  /** 按顺序排列的单元格 */
  cells: NotebookCell[];
}
