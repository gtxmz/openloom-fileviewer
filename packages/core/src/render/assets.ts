import type { AssetStore } from "../plugin";
import { isPict } from "../metafile/pict";

export type { AssetStore };

function match(bytes: Uint8Array, sig: number[], offset = 0): boolean {
  if (bytes.length < offset + sig.length) return false;
  for (let i = 0; i < sig.length; i++) if (bytes[offset + i] !== sig[i]) return false;
  return true;
}

/** 通过魔数识别图片 MIME（识别不了的返回 null；EMF/WMF 返回 image/x-emf、image/x-wmf，由调用方决定栅格化或降级） */
export function sniffImageMime(data: Uint8Array): string | null {
  if (match(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (match(data, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (match(data, [0x47, 0x49, 0x46, 0x38])) return "image/gif";
  if (match(data, [0x42, 0x4d])) return "image/bmp";
  if (match(data, [0x52, 0x49, 0x46, 0x46]) && match(data, [0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  if (match(data, [0x49, 0x49, 0x2a, 0x00]) || match(data, [0x4d, 0x4d, 0x00, 0x2a])) return "image/tiff";
  // EMF：EMR_HEADER 的 iType=1 且偏移 40 处为签名 " EMF"（0x464D4520）
  if (data.length >= 44 && match(data, [0x01, 0x00, 0x00, 0x00]) && match(data, [0x20, 0x45, 0x4d, 0x46], 40)) {
    return "image/x-emf";
  }
  // WMF：placeable 头魔数 0x9AC6CDD7（小端 D7 CD C6 9A），或标准头 type=1/2 + headerSize=9（01 00 09 00 / 02 00 09 00）
  if (data.length >= 22 && match(data, [0xd7, 0xcd, 0xc6, 0x9a])) return "image/x-wmf";
  if (data.length >= 18 && (match(data, [0x01, 0x00, 0x09, 0x00]) || match(data, [0x02, 0x00, 0x09, 0x00]))) {
    return "image/x-wmf";
  }
  // PICT：QuickDraw 图元文件（raw / 512 字节头 / "PICT" 前缀，v1/v2 由 isPict 统一判定）
  if (isPict(data)) return "image/x-pict";
  const head = new TextDecoder("utf-8").decode(data.subarray(0, Math.min(data.length, 512))).toLowerCase();
  if (head.includes("<svg")) return "image/svg+xml";
  return null;
}

/** 创建图片资源的 Blob URL 缓存（同一份数据只创建一个 URL；destroy 时统一释放） */
export function createAssetStore(): AssetStore {
  const urls = new Map<Uint8Array, string | null>();
  const created: string[] = [];
  const canObjectUrl =
    typeof URL !== "undefined" && typeof URL.createObjectURL === "function" && typeof Blob !== "undefined";
  return {
    resolve(data: Uint8Array, mime?: string): string | null {
      const existing = urls.get(data);
      if (existing !== undefined) return existing;
      const type = mime ?? sniffImageMime(data);
      if (!type || !canObjectUrl) {
        urls.set(data, null);
        return null;
      }
      let url: string;
      try {
        url = URL.createObjectURL(new Blob([data as unknown as BlobPart], { type }));
      } catch {
        urls.set(data, null);
        return null;
      }
      urls.set(data, url);
      created.push(url);
      return url;
    },
    revokeAll(): void {
      for (const url of created) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          /* ignore */
        }
      }
      created.length = 0;
      urls.clear();
    }
  };
}
