import type { Warning } from "../plugin";
import type { Limits } from "../options";
import type { ZipSparseData } from "../io/zip";

/** 主线程 → Worker 消息 */
export type HostToWorkerMessage =
  | {
      kind: "parse";
      jobId: number;
      buf: ArrayBuffer;
      format?: string;
      name?: string;
      limits: Limits;
      /** 稀疏模式：中央目录与预取元数据已就绪，媒体条目延迟到渲染阶段加载 */
      sparse?: ZipSparseData;
    }
  | { kind: "cancel"; jobId: number };

/** Worker → 主线程消息 */
export type WorkerToHostMessage =
  | { kind: "progress"; jobId: number; ratio?: number; label?: string }
  | { kind: "warn"; jobId: number; warning: Warning }
  | { kind: "result"; jobId: number; doc: unknown }
  | { kind: "error"; jobId: number; code: string; message: string };
