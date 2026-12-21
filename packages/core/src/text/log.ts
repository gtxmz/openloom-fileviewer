/** 日志级别数值（越大越严重）；0 表示无级别 */
export const LOG_LEVEL_NONE = 0;
export const LOG_LEVEL_TRACE = 1;
export const LOG_LEVEL_DEBUG = 2;
export const LOG_LEVEL_INFO = 3;
export const LOG_LEVEL_WARN = 4;
export const LOG_LEVEL_ERROR = 5;

export type LogLevel = 0 | 1 | 2 | 3 | 4 | 5;

export interface LogHeaderMatch {
  level: LogLevel;
  /** 级别词在本行中的起止下标（用于高亮级别词） */
  wordStart: number;
  wordEnd: number;
}

const LEVEL_WORDS = "TRACE|DEBUG|INFO|NOTICE|WARN|WARNING|ERROR|FATAL|SEVERE|CRITICAL";

// openloom（Solon）风格：`WARN  2026-12-17 00:07:00.334 #pid ...`
const OPENLOOM_HEADER = new RegExp(`^(\\s*)(${LEVEL_WORDS})\\s+\\d{4}[-/]\\d{1,2}[-/]\\d{1,2}`, "i");
// 方括号风格：`[2026-01-01 12:00:00] [WARN] msg` 或 `[ERROR] msg`
const BRACKET_HEADER = new RegExp(`^\\s*(?:\\[[^\\]]*\\]\\s*)*\\[(${LEVEL_WORDS})\\]`, "i");
// 时间戳 + 级别风格：`2026-01-01 12:00:00.123 WARN msg`（时间戳可带方括号）
const TIMESTAMP_HEADER = new RegExp(
  `^\\s*\\[?\\d{4}[-/]\\d{1,2}[-/]\\d{1,2}[T ]\\d{2}:\\d{2}(?::\\d{2})?(?:[.,]\\d+)?(?:Z|[+-]\\d{2}:?\\d{2})?\\]?\\s+(?:\\[)?(${LEVEL_WORDS})(?:\\])?(?=\\s|:|-|$)`,
  "i"
);
// 行首级别 + 分隔符或空格：`WARN: msg` / `ERROR msg`
const LEADING_HEADER = new RegExp(`^(\\s*)(${LEVEL_WORDS})(?=\\s|:|-|$)`, "i");

export function logLevelFromWord(word: string): LogLevel {
  const w = word.toUpperCase();
  if (w === "TRACE") return LOG_LEVEL_TRACE;
  if (w === "DEBUG") return LOG_LEVEL_DEBUG;
  if (w === "INFO" || w === "NOTICE") return LOG_LEVEL_INFO;
  if (w === "WARN" || w === "WARNING") return LOG_LEVEL_WARN;
  if (w === "ERROR" || w === "FATAL" || w === "SEVERE" || w === "CRITICAL") return LOG_LEVEL_ERROR;
  return LOG_LEVEL_NONE;
}

/**
 * 识别日志头行（返回级别与级别词位置）；不是日志头行返回 null。
 * 支持 openloom 格式（级别 + 时间戳开头，消息在下一行）、方括号级别、时间戳 + 级别与行首级别。
 */
export function detectLogHeader(line: string): LogHeaderMatch | null {
  if (!line) return null;
  const probe = line.length > 220 ? line.slice(0, 220) : line;

  let m = OPENLOOM_HEADER.exec(probe);
  if (m) {
    const wordStart = m[1].length;
    return { level: logLevelFromWord(m[2]), wordStart, wordEnd: wordStart + m[2].length };
  }

  m = BRACKET_HEADER.exec(probe);
  if (m) {
    const wordEnd = m[0].length - 1;
    const wordStart = wordEnd - m[1].length;
    return { level: logLevelFromWord(m[1]), wordStart, wordEnd };
  }

  m = TIMESTAMP_HEADER.exec(probe);
  if (m) {
    const word = m[1];
    const wordStart = m[0].lastIndexOf(word);
    if (wordStart >= 0) {
      return { level: logLevelFromWord(word), wordStart, wordEnd: wordStart + word.length };
    }
  }

  m = LEADING_HEADER.exec(probe);
  if (m) {
    const wordStart = m[1].length;
    return { level: logLevelFromWord(m[2]), wordStart, wordEnd: wordStart + m[2].length };
  }

  return null;
}

/** 当前行是否为日志头行（供语言内容识别使用） */
export function looksLikeLogHeader(line: string): boolean {
  return detectLogHeader(line) !== null;
}
