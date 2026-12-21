/** OpenLoom FileViewer 统一错误码 */
export type OpenLoomFileViewerErrorCode =
  | "UNSUPPORTED_FORMAT"
  | "ENCRYPTED"
  | "CORRUPT"
  | "LIMIT_EXCEEDED"
  | "ABORTED"
  | "PARSE_FAILED";

const VALID_CODES: ReadonlySet<string> = new Set([
  "UNSUPPORTED_FORMAT",
  "ENCRYPTED",
  "CORRUPT",
  "LIMIT_EXCEEDED",
  "ABORTED",
  "PARSE_FAILED"
]);

export class OpenLoomFileViewerError extends Error {
  readonly code: OpenLoomFileViewerErrorCode;

  constructor(code: OpenLoomFileViewerErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "OpenLoomFileViewerError";
    this.code = code;
  }
}

export function isOpenLoomFileViewerError(err: unknown): err is OpenLoomFileViewerError {
  return err instanceof OpenLoomFileViewerError;
}

export function normalizeErrorCode(code: string | undefined): OpenLoomFileViewerErrorCode {
  return code && VALID_CODES.has(code) ? (code as OpenLoomFileViewerErrorCode) : "PARSE_FAILED";
}

export function toOpenLoomFileViewerError(err: unknown, fallbackCode: OpenLoomFileViewerErrorCode = "PARSE_FAILED"): OpenLoomFileViewerError {
  if (err instanceof OpenLoomFileViewerError) return err;
  if (err && typeof err === "object" && (err as { name?: string }).name === "AbortError") {
    return new OpenLoomFileViewerError("ABORTED", "操作已取消", { cause: err });
  }
  const message = err instanceof Error ? err.message : String(err);
  return new OpenLoomFileViewerError(fallbackCode, message || "解析失败", { cause: err });
}
