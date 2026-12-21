/** 图元文件模块入口：统一导出解析、绘制与类型 */
import { isEmf, parseEmf } from "./emf";
import { isWmf, parseWmf } from "./wmf";
import type { MetafileInfo } from "./types";

export { isEmf, parseEmf } from "./emf";
export { isWmf, parseWmf } from "./wmf";
export { paintMetafile, renderMetafileToCanvas } from "./paint";
export { isPict, parsePict, paintPict, renderPictToCanvas } from "./pict";
export type { PictVerb, PictCommand, PictBitmapCommand, PictInfo } from "./pict";
export type {
  MetafileKind,
  MetafilePoint,
  MetafileRect,
  MetafileTransform,
  MetafileStateCommand,
  MetafileObjectCommand,
  MetafileShapeCommand,
  MetafileTextCommand,
  MetafileBitmapCommand,
  MetafilePathCommand,
  MetafileRegionCommand,
  MetafileGradientVertex,
  MetafileGradientRect,
  MetafileGradientTriangle,
  MetafileGradientCommand,
  MetafileCommand,
  MetafileInfo,
  RenderMetafileOptions
} from "./types";

/** 解析 EMF/WMF 图元文件；数据损坏或不支持的格式返回 null */
export function parseMetafile(data: Uint8Array): MetafileInfo | null {
  if (!data || data.length === 0) return null;
  try {
    if (isEmf(data)) return parseEmf(data);
    if (isWmf(data)) return parseWmf(data);
  } catch {
    return null;
  }
  return null;
}
