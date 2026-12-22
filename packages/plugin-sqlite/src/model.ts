/**
 * SQLite 数据库预览文档模型（只读浏览）。
 * 模型必须是可结构化克隆的纯数据对象（Worker → 主线程），不允许 BigInt、类实例、函数或 DOM。
 */

/** 单元格值：文本化后的字符串，或 null（SQL NULL；渲染时显示为灰色斜体 NULL） */
export type SqliteCell = string | null;

export interface SqliteTable {
  /** 表名 */
  name: string;
  /** 列名列表（CREATE TABLE 解析失败时为空数组，渲染时按记录列数显示“列1…列N”） */
  columns: string[];
  /** 数据行（已读取的前若干行，单元格两两为 string | null；渲染端按每页 500 行分页） */
  rows: SqliteCell[][];
  /** 实际读取到的行数（等于 rows.length） */
  rowCount: number;
  /** 表中还有更多行未读取（超过单表行数上限 5000 行或读取预算被截断） */
  truncated: boolean;
}

export interface SqliteDoc {
  /** 实际格式标识（OpenResult.format 优先取该字段） */
  format: "sqlite";
  /** 数据库页大小（字节） */
  pageSize: number;
  /** 文本编码（UTF-8 / UTF-16le / UTF-16be） */
  encoding: string;
  /** 用户表列表（不含 sqlite_ 开头的系统表） */
  tables: SqliteTable[];
}
