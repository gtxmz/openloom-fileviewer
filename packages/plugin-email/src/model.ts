/**
 * 邮件预览文档模型。
 * 模型必须是可结构化克隆的纯数据对象（Worker → 主线程），无函数、类实例、DOM、Blob。
 */

export interface EmailAttachment {
  /** 附件显示名 */
  name: string;
  /** MIME 类型，如 application/pdf */
  mime: string;
  /** 附件原始字节数（超限丢弃 data 时仍保留估算大小） */
  size: number;
  /** 是否为内嵌资源（inline 或带 Content-ID 的资源） */
  inline: boolean;
  /** Content-ID（已去掉尖括号），内嵌图片通过 cid:xxx 引用 */
  cid?: string;
  /** 附件字节；超限或缺失时为空 */
  data?: Uint8Array;
}

export interface EmailDoc {
  /** 实际格式标识（OpenResult.format 优先取该字段） */
  format: "eml";
  /** 主题（已解码 RFC 2047 encoded-word） */
  subject: string;
  /** 发件人 */
  from: string;
  /** 收件人列表 */
  to: string[];
  /** 抄送列表 */
  cc: string[];
  /** 日期头原始值 */
  date: string;
  /** 正文类型：html 优先于 text */
  bodyKind: "html" | "text";
  /** 纯文本正文（html 正文时保留同名纯文本回退，可能为空） */
  bodyText: string;
  /** HTML 正文（仅 bodyKind 为 html 时提供） */
  bodyHtml?: string;
  /** 附件与内嵌资源列表（按出现顺序） */
  attachments: EmailAttachment[];
}
