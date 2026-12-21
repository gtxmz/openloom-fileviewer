/** 解析与渲染的安全限额 */
export interface Limits {
  /** 输入文件最大字节数 */
  maxInputBytes: number;
  /** ZIP 条目数上限 */
  maxZipEntries: number;
  /** 单个 ZIP 条目解压后大小上限 */
  maxZipEntryBytes: number;
  /** ZIP 累计解压字节上限 */
  maxZipTotalBytes: number;
  /** 单条目压缩比上限（解压后 / 压缩后） */
  maxZipRatio: number;
  /** XML 嵌套深度上限 */
  maxXmlDepth: number;
  /** 单个 XML 文本字节数上限 */
  maxXmlBytes: number;
  /** CFB 目录条目上限 */
  maxCfbEntries: number;
  /** 单个 CFB 流大小上限 */
  maxCfbStreamBytes: number;
  /** 单次解析超时（毫秒） */
  parseTimeoutMs: number;
  /** 文本预览最大解码字节数（超出时截断并提示） */
  maxTextBytes: number;
}

export const DEFAULT_LIMITS: Limits = {
  maxInputBytes: 200 * 1024 * 1024,
  maxZipEntries: 20_000,
  maxZipEntryBytes: 512 * 1024 * 1024,
  maxZipTotalBytes: 512 * 1024 * 1024,
  maxZipRatio: 300,
  maxXmlDepth: 200,
  maxXmlBytes: 96 * 1024 * 1024,
  maxCfbEntries: 8_192,
  maxCfbStreamBytes: 200 * 1024 * 1024,
  parseTimeoutMs: 120_000,
  maxTextBytes: 16 * 1024 * 1024
};

export function resolveLimits(partial?: Partial<Limits>): Limits {
  if (!partial) return { ...DEFAULT_LIMITS };
  const out: Limits = { ...DEFAULT_LIMITS };
  for (const key of Object.keys(DEFAULT_LIMITS) as (keyof Limits)[]) {
    const value = partial[key];
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      out[key] = value;
    }
  }
  return out;
}
