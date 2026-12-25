import {
  OpenLoomFileViewerError,
  resolveLimits,
  toOpenLoomFileViewerError,
  type Limits
} from "@open-loom.com/fileviewer-core";
import { exactArrayBuffer, extractRarEntry, listRarEntries, openRarArchive, type RarExtractor } from "./rar";
import { SevenZipArchive } from "./sevenzip";

export interface ArchiveHelloMessage {
  kind: "archive-hello";
  jobId: number;
}

export interface ArchiveInitMessage {
  kind: "archive-init";
  jobId: number;
  format: string;
  limits: Limits;
  source: ArrayBuffer;
}

export interface ArchiveExtractMessage {
  kind: "archive-extract";
  jobId: number;
  rawName: string;
}

export interface ArchiveCancelMessage {
  kind: "archive-cancel";
  jobId: number;
}

export type ArchiveHostToWorkerMessage =
  | ArchiveHelloMessage
  | ArchiveInitMessage
  | ArchiveExtractMessage
  | ArchiveCancelMessage;

export interface ArchiveReadyMessage {
  kind: "archive-ready";
  jobId: number;
}

export interface ArchiveExtractedMessage {
  kind: "archive-extracted";
  jobId: number;
  data: ArrayBuffer;
}

export interface ArchiveErrorMessage {
  kind: "archive-error";
  jobId: number;
  code: string;
  message: string;
}

export type ArchiveWorkerToHostMessage = ArchiveReadyMessage | ArchiveExtractedMessage | ArchiveErrorMessage;

export type ArchivePost = (message: ArchiveWorkerToHostMessage, transfer?: Transferable[]) => void;

export interface ArchiveExtractHandler {
  handle(message: ArchiveHostToWorkerMessage): void;
}

interface ExtractTask {
  jobId: number;
  rawName: string;
  cancelled: boolean;
}

/**
 * 解压 Worker 内的消息处理器：每个 Worker 仅服务一个压缩包（init 一次），
 * 抽取任务串行执行；archive-cancel 只能跳过尚未开始的任务（队列中移除标记），
 * 正在同步解码的任务无法被打断。
 */
export function createExtractHandler(post: ArchivePost): ArchiveExtractHandler {
  let source: Uint8Array | null = null;
  let format = "";
  let limits: Limits = resolveLimits();
  let archivePromise: Promise<SevenZipArchive> | null = null;
  let rarExtractorPromise: Promise<RarExtractor> | null = null;
  let rarSizesPromise: Promise<Map<string, number>> | null = null;
  let rarState = { total: 0 };

  const queue: ExtractTask[] = [];
  let running = false;
  let scheduled = false;

  function safePost(message: ArchiveWorkerToHostMessage, transfer?: Transferable[]): void {
    try {
      post(message, transfer);
    } catch {
      /* 主线程已断开 */
    }
  }

  function rarLimits(): { maxEntries: number; maxEntryBytes: number; maxTotalBytes: number } {
    return {
      maxEntries: limits.maxZipEntries,
      maxEntryBytes: limits.maxZipEntryBytes,
      maxTotalBytes: limits.maxZipTotalBytes
    };
  }

  async function extractOne(rawName: string): Promise<Uint8Array> {
    if (source === null) {
      throw new OpenLoomFileViewerError("PARSE_FAILED", "解压 Worker 尚未初始化");
    }
    if (format === "rar") {
      if (!rarExtractorPromise) rarExtractorPromise = openRarArchive(exactArrayBuffer(source));
      const extractor = await rarExtractorPromise;
      if (!rarSizesPromise) {
        rarSizesPromise = Promise.resolve().then(() => {
          const sizes = new Map<string, number>();
          for (const e of listRarEntries(extractor, rarLimits())) {
            if (!e.isDir && !sizes.has(e.name)) sizes.set(e.name, e.size);
          }
          return sizes;
        });
      }
      let sizes: Map<string, number>;
      try {
        sizes = await rarSizesPromise;
      } catch (err) {
        rarSizesPromise = null;
        throw toOpenLoomFileViewerError(err, "CORRUPT");
      }
      const declared = sizes.get(rawName);
      if (declared !== undefined && declared > limits.maxZipEntryBytes) {
        throw new OpenLoomFileViewerError(
          "LIMIT_EXCEEDED",
          `RAR 条目 ${rawName} 大小超过上限（${limits.maxZipEntryBytes}）`
        );
      }
      return extractRarEntry(extractor, rawName, rarLimits(), rarState);
    }
    if (format === "7z") {
      if (!archivePromise) archivePromise = SevenZipArchive.parse(source, limits);
      const archive = await archivePromise;
      return archive.extract(rawName);
    }
    throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", `暂不支持在压缩包内抽取格式：${format || "未知"}`);
  }

  async function runTask(task: ExtractTask): Promise<void> {
    try {
      const data = await extractOne(task.rawName);
      const copy = data.slice();
      safePost(
        { kind: "archive-extracted", jobId: task.jobId, data: copy.buffer as ArrayBuffer },
        [copy.buffer as ArrayBuffer]
      );
    } catch (err) {
      const e = toOpenLoomFileViewerError(err, "PARSE_FAILED");
      safePost({ kind: "archive-error", jobId: task.jobId, code: e.code, message: e.message });
    }
  }

  function schedulePump(): void {
    if (scheduled || running) return;
    scheduled = true;
    const timer = setTimeout(() => {
      scheduled = false;
      pump();
    }, 0);
    // 允许测试环境或宿主在无 timer 情况下不阻塞退出
    const maybeUnref = timer as unknown as { unref?: () => void };
    maybeUnref.unref?.();
  }

  function pump(): void {
    if (running) return;
    let task: ExtractTask | undefined;
    while (queue.length > 0) {
      const next = queue.shift()!;
      if (next.cancelled) continue;
      task = next;
      break;
    }
    if (!task) return;
    running = true;
    void runTask(task).then(() => {
      running = false;
      if (queue.length > 0) schedulePump();
    });
  }

  return {
    handle(message: ArchiveHostToWorkerMessage): void {
      if (!message || typeof message !== "object") return;
      switch (message.kind) {
        case "archive-hello":
          safePost({ kind: "archive-ready", jobId: message.jobId });
          return;
        case "archive-init":
          source = new Uint8Array(message.source);
          format = message.format;
          limits = resolveLimits(message.limits);
          archivePromise = null;
          rarExtractorPromise = null;
          rarSizesPromise = null;
          rarState = { total: 0 };
          return;
        case "archive-cancel": {
          const queued = queue.find(t => t.jobId === message.jobId);
          if (queued) queued.cancelled = true;
          return;
        }
        case "archive-extract":
          queue.push({ jobId: message.jobId, rawName: message.rawName, cancelled: false });
          schedulePump();
          return;
      }
    }
  };
}

/** 测试/调试辅助：协议消息类型守卫 */
export function isArchiveExtractMessage(data: unknown): data is ArchiveHostToWorkerMessage {
  if (!data || typeof data !== "object") return false;
  const kind = (data as { kind?: unknown }).kind;
  return (
    kind === "archive-hello" ||
    kind === "archive-init" ||
    kind === "archive-extract" ||
    kind === "archive-cancel"
  );
}
