/** CAD 插件解析入口：按文件头结构分发 DXF / DWG 解析器 */
import type { DetectHint, ParseContext } from "@open-loom.com/fileviewer-core";
import { detectDxf, parseDxf } from "./dxf";
import { detectDwg, parseDwg } from "./dwg";
import type { CadDoc } from "./model";

export const PLUGIN_FORMATS: readonly string[] = ["dxf", "dwg"];

/** 合计探测权重（DXF 与 DWG 不会同时命中） */
export function detectCad(buf: ArrayBuffer, hint: DetectHint = {}): number {
  return Math.max(detectDwg(buf, hint), detectDxf(buf, hint));
}

export function parseCad(buf: ArrayBuffer, ctx: ParseContext): CadDoc {
  const bytes = new Uint8Array(buf, 0, Math.min(buf.byteLength, 16));
  let head = "";
  for (let i = 0; i < bytes.length; i++) head += String.fromCharCode(bytes[i]);
  if (/^AC10\d\d/.test(head) || (ctx.format || "").toLowerCase() === "dwg") {
    return parseDwg(buf, ctx);
  }
  return parseDxf(buf, ctx);
}
