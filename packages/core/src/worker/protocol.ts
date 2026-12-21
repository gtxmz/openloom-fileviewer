import type { Warning } from "../plugin";
import type { Limits } from "../options";

/** 主线程 → Worker 消息 */
export type HostToWorkerMessage =
  | { kind: "parse"; jobId: number; buf: ArrayBuffer; format?: string; name?: string; limits: Limits }
  | { kind: "cancel"; jobId: number };

/** Worker → 主线程消息 */
export type WorkerToHostMessage =
  | { kind: "progress"; jobId: number; ratio?: number; label?: string }
  | { kind: "warn"; jobId: number; warning: Warning }
  | { kind: "result"; jobId: number; doc: unknown }
  | { kind: "error"; jobId: number; code: string; message: string };
