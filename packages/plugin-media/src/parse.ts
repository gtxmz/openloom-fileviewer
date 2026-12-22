import {
  OpenLoomFileViewerError,
  type DetectHint,
  type ParseContext
} from "@open-loom.com/fileviewer-core";
import type { MediaDoc, MediaFormat, MediaKind } from "./model";

interface MediaMeta {
  kind: MediaKind;
  mime: string;
}

/** 格式分类表：每种扩展名对应的媒体类别与 MIME 类型 */
const FORMAT_META: Record<MediaFormat, MediaMeta> = {
  mp3: { kind: "audio", mime: "audio/mpeg" },
  wav: { kind: "audio", mime: "audio/wav" },
  ogg: { kind: "audio", mime: "audio/ogg" },
  oga: { kind: "audio", mime: "audio/ogg" },
  opus: { kind: "audio", mime: "audio/ogg" },
  flac: { kind: "audio", mime: "audio/flac" },
  m4a: { kind: "audio", mime: "audio/mp4" },
  aac: { kind: "audio", mime: "audio/aac" },
  weba: { kind: "audio", mime: "audio/webm" },
  mp4: { kind: "video", mime: "video/mp4" },
  m4v: { kind: "video", mime: "video/mp4" },
  webm: { kind: "video", mime: "video/webm" },
  mov: { kind: "video", mime: "video/quicktime" },
  ogv: { kind: "video", mime: "video/ogg" }
};

/** 插件的 formats 来源：与格式分类表保持一致 */
export const PLUGIN_FORMATS: readonly MediaFormat[] = [
  "mp3",
  "wav",
  "ogg",
  "oga",
  "opus",
  "flac",
  "m4a",
  "aac",
  "weba",
  "mp4",
  "m4v",
  "webm",
  "mov",
  "ogv"
];

/** ISO BMFF 家族：ftyp 容器按扩展名细分为 m4a / m4v / mov / mp4 */
const ISO_BMFF_FORMATS: Record<string, MediaFormat> = {
  m4a: "m4a",
  m4v: "m4v",
  mov: "mov",
  mp4: "mp4"
};

function ascii(data: Uint8Array, offset: number, len: number): string {
  if (offset < 0 || offset + len > data.length) return "";
  let s = "";
  for (let i = 0; i < len; i++) s += String.fromCharCode(data[offset + i]);
  return s;
}

function isKnownFormat(key: string): key is MediaFormat {
  return Object.prototype.hasOwnProperty.call(FORMAT_META, key);
}

function sniffByExt(ext: string | undefined): MediaFormat | null {
  if (!ext) return null;
  const key = ext.toLowerCase();
  return isKnownFormat(key) ? key : null;
}

/** ADTS 帧同步：0xFF 后字节为 0xF0 / 0xF1 / 0xF8 / 0xF9（layer 固定为 00） */
function isAdtsFrame(data: Uint8Array): boolean {
  if (data.length < 2 || data[0] !== 0xff) return false;
  return (data[1] & 0xf6) === 0xf0;
}

/** MPEG 音频帧同步：0xFF 且高 3 位全 1，version / layer 不能为保留值，码率与采样率索引需合法 */
function isMpegAudioFrame(data: Uint8Array): boolean {
  if (data.length < 2 || data[0] !== 0xff) return false;
  const b1 = data[1];
  if ((b1 & 0xe0) !== 0xe0) return false;
  const version = (b1 >> 3) & 0x03;
  const layer = (b1 >> 1) & 0x03;
  if (version === 0x01 || layer === 0x00) return false;
  if (data.length >= 3) {
    const b2 = data[2];
    const bitrate = (b2 >> 4) & 0x0f;
    const sampleRate = (b2 >> 2) & 0x03;
    if (bitrate === 0x0f || sampleRate === 0x03) return false;
  }
  return true;
}

function sniffIsoBmff(data: Uint8Array, ext: string): MediaFormat {
  if (Object.prototype.hasOwnProperty.call(ISO_BMFF_FORMATS, ext)) return ISO_BMFF_FORMATS[ext];
  const brand = ascii(data, 8, 4);
  if (brand.indexOf("M4A") === 0) return "m4a";
  if (brand === "qt  ") return "mov";
  return "mp4";
}

/** 魔数嗅探格式；不是受支持的媒体格式返回 null；任何异常都吞掉返回 null */
function sniffMagic(data: Uint8Array, ext?: string): MediaFormat | null {
  try {
    if (!data || data.length < 4) return null;
    const lowerExt = ext ? ext.toLowerCase() : "";
    // RIFF + WAVE
    if (ascii(data, 0, 4) === "RIFF" && ascii(data, 8, 4) === "WAVE") return "wav";
    // Ogg 容器：按扩展名区分 oga / ogv，其余按 ogg
    if (ascii(data, 0, 4) === "OggS") {
      if (lowerExt === "oga") return "oga";
      if (lowerExt === "ogv") return "ogv";
      return "ogg";
    }
    if (ascii(data, 0, 4) === "fLaC") return "flac";
    // ISO BMFF：偏移 4 处为 "ftyp"
    if (data.length >= 12 && ascii(data, 4, 4) === "ftyp") return sniffIsoBmff(data, lowerExt);
    // EBML 容器
    if (data[0] === 0x1a && data[1] === 0x45 && data[2] === 0xdf && data[3] === 0xa3) return "webm";
    // ID3 标签
    if (ascii(data, 0, 3) === "ID3") return "mp3";
    // ADTS（AAC）：layer 字段固定为 00，与 MPEG 音频帧互斥
    if (isAdtsFrame(data)) return "aac";
    // MPEG 帧同步（MP3）
    if (isMpegAudioFrame(data)) return "mp3";
    return null;
  } catch {
    return null;
  }
}

/** 插件 detect：魔数命中返回 100，扩展名兜底返回 1，否则 0；绝不抛错 */
export function detectMedia(buf: ArrayBuffer, hint?: DetectHint): number {
  try {
    const data = new Uint8Array(buf);
    if (sniffMagic(data, hint?.ext)) return 100;
    if (sniffByExt(hint?.ext)) return 1;
    return 0;
  } catch {
    return 0;
  }
}

export function parseMedia(buf: ArrayBuffer, ctx: ParseContext): MediaDoc {
  ctx.throwIfAborted();
  const data = new Uint8Array(buf);
  if (data.byteLength > ctx.limits.maxInputBytes) {
    throw new OpenLoomFileViewerError(
      "LIMIT_EXCEEDED",
      `媒体文件大小 ${data.byteLength} 字节超过上限 ${ctx.limits.maxInputBytes} 字节`
    );
  }
  const format = sniffMagic(data, ctx.format) ?? sniffByExt(ctx.format);
  if (!format) {
    throw new OpenLoomFileViewerError(
      "CORRUPT",
      "媒体文件头无法识别：文件可能已损坏，或不是受支持的音视频格式"
    );
  }
  if (data.byteLength === 0) {
    throw new OpenLoomFileViewerError("CORRUPT", `媒体文件为空，无法读取 ${format.toUpperCase()} 内容`);
  }
  const meta = FORMAT_META[format];
  ctx.throwIfAborted();
  ctx.progress(1, "解析完成");
  return {
    format,
    kind: meta.kind,
    mime: meta.mime,
    size: data.byteLength,
    data
  };
}
