import {
  OpenLoomFileViewerError,
  TEXT_PLUGIN_FORMATS,
  ZipArchive,
  resolveLimits,
  type EmbeddedPreviewHandle,
  type RenderHost,
  type Renderer
} from "@open-loom.com/fileviewer-core";
import type { ArchiveDoc, ArchiveNode } from "./model";
import { gunzipWithLimits } from "./parse";
import { createExtractClient, type ExtractFn } from "./extract-client";
import { exactArrayBuffer, extractRarEntry, listRarEntries, openRarArchive, type RarExtractor } from "./rar";
import { SevenZipArchive } from "./sevenzip";
import { parseTarEntries, type TarEntry } from "./tar";

const STYLE_ID = "openloom-fileviewer-archive-style";
const SVG_NS = "http://www.w3.org/2000/svg";
const DEFAULT_SIDE_WIDTH = 280;
const MIN_SIDE_WIDTH = 160;
const MIN_MAIN_WIDTH = 220;
const MAX_FALLBACK_SIDE_WIDTH = 1200;

function clearChildren(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function ensureStyle(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.openloom-fileviewer-archive { position:relative; display:flex; width:100%; height:100%; min-height:0; background:#fff; color:#1c2430; font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; font-size:13px; line-height:1.4; box-sizing:border-box; overflow:hidden; }
.openloom-fileviewer-archive-side { flex:0 0 var(--archive-side-width, 280px); width:var(--archive-side-width, 280px); min-width:0; display:flex; flex-direction:column; min-height:0; border-right:1px solid #dfe3ea; background:#f8fafc; box-sizing:border-box; }
.openloom-fileviewer-archive-resizer { position:relative; flex:0 0 6px; width:6px; cursor:col-resize; background:transparent; touch-action:none; -webkit-user-select:none; user-select:none; z-index:2; }
.openloom-fileviewer-archive-resizer::before { content:""; position:absolute; left:2px; top:0; bottom:0; width:2px; border-radius:1px; background:transparent; transition:background-color 0.12s ease; }
.openloom-fileviewer-archive-resizer:hover::before, .openloom-fileviewer-archive-resizer:focus-visible::before, .openloom-fileviewer-archive.is-resizing .openloom-fileviewer-archive-resizer::before { background:#1a6dff; }
.openloom-fileviewer-archive-resizer:focus-visible { outline:none; }
.openloom-fileviewer-archive.is-resizing { cursor:col-resize; -webkit-user-select:none; user-select:none; }
.openloom-fileviewer-archive-summary { flex:0 0 auto; display:flex; align-items:center; flex-wrap:wrap; padding:10px 12px; border-bottom:1px solid #e6eaf0; font-size:12px; color:#667085; line-height:1.3; }
.openloom-fileviewer-archive-format { display:inline-block; margin-right:8px; padding:1px 6px; border-radius:4px; background:#eaf1ff; color:#1a6dff; font-size:11px; font-weight:600; letter-spacing:0.02em; }
.openloom-fileviewer-archive-stat { margin-right:10px; white-space:nowrap; }
.openloom-fileviewer-archive-tree { flex:1 1 auto; min-height:0; overflow:auto; padding:6px 0; -webkit-overflow-scrolling:touch; touch-action:pan-x pan-y; }
.openloom-fileviewer-archive-tree::-webkit-scrollbar { width:10px; height:10px; }
.openloom-fileviewer-archive-tree::-webkit-scrollbar-track { background:transparent; }
.openloom-fileviewer-archive-tree::-webkit-scrollbar-thumb { background:#cbd5e1; border:2px solid #f8fafc; border-radius:6px; }
.openloom-fileviewer-archive-tree::-webkit-scrollbar-thumb:hover { background:#94a3b8; }
.openloom-fileviewer-archive-tree::-webkit-scrollbar-corner { background:transparent; }
.openloom-fileviewer-archive-node { display:flex; align-items:center; width:max-content; min-width:100%; box-sizing:border-box; height:30px; padding:0 12px 0 0; border:0; background:transparent; color:#1c2430; font:inherit; font-size:13px; text-align:left; cursor:pointer; -webkit-appearance:none; appearance:none; white-space:nowrap; }
.openloom-fileviewer-archive-node:hover { background:#eef2f7; }
.openloom-fileviewer-archive-node:focus-visible { outline:2px solid #1a6dff; outline-offset:-2px; }
.openloom-fileviewer-archive-node.is-active { background:#e4eeff; color:#0f4fd1; }
.openloom-fileviewer-archive-node.is-dir { font-weight:500; }
.openloom-fileviewer-archive-chevron { flex:0 0 auto; width:14px; height:14px; margin-right:4px; color:#98a2b3; transition:transform 0.12s ease; }
.openloom-fileviewer-archive-node.is-expanded > .openloom-fileviewer-archive-chevron { transform:rotate(90deg); }
.openloom-fileviewer-archive-chevron.is-placeholder { visibility:hidden; }
.openloom-fileviewer-archive-icon { flex:0 0 auto; width:15px; height:15px; margin-right:6px; }
.openloom-fileviewer-archive-node.is-dir .openloom-fileviewer-archive-icon { color:#d99a26; }
.openloom-fileviewer-archive-icon.is-archive { color:#7c5cd6; }
.openloom-fileviewer-archive-icon.is-text { color:#6b7a90; }
.openloom-fileviewer-archive-icon.is-image { color:#0d9488; }
.openloom-fileviewer-archive-icon.is-pdf { color:#e5484d; }
.openloom-fileviewer-archive-icon.is-word { color:#2b6ff6; }
.openloom-fileviewer-archive-icon.is-excel { color:#1f9d55; }
.openloom-fileviewer-archive-icon.is-ppt { color:#d97706; }
.openloom-fileviewer-archive-icon.is-audio { color:#d6418f; }
.openloom-fileviewer-archive-icon.is-video { color:#0891c2; }
.openloom-fileviewer-archive-icon.is-file { color:#7a8699; }
.openloom-fileviewer-archive-name { flex:0 0 auto; }
.openloom-fileviewer-archive-lock { flex:0 0 auto; margin-left:6px; padding:0 5px; border-radius:3px; background:#fef3c7; color:#92400e; font-size:10px; line-height:16px; }
.openloom-fileviewer-archive-size { flex:0 0 auto; margin-left:8px; font-size:11px; color:#98a2b3; }
.openloom-fileviewer-archive-children { display:block; }
.openloom-fileviewer-archive-children[hidden] { display:none; }
.openloom-fileviewer-archive-main { flex:1 1 auto; min-width:0; min-height:0; display:flex; flex-direction:column; background:#fff; }
.openloom-fileviewer-archive-header { flex:0 0 auto; display:flex; align-items:center; min-height:36px; padding:0 14px; border-bottom:1px solid #e6eaf0; font-size:12px; color:#475467; box-sizing:border-box; }
.openloom-fileviewer-archive-title { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:#1c2430; }
.openloom-fileviewer-archive-meta { flex:0 0 auto; margin-left:12px; color:#98a2b3; font-size:11px; }
.openloom-fileviewer-archive-preview { position:relative; flex:1 1 auto; min-height:0; overflow:hidden; background:#fff; }
.openloom-fileviewer-archive-preview-host { position:absolute; left:0; top:0; right:0; bottom:0; overflow:hidden; }
.openloom-fileviewer-archive-embedded { position:relative; width:100%; height:100%; min-height:0; box-sizing:border-box; }
.openloom-fileviewer-archive-message { position:absolute; left:0; top:0; right:0; bottom:0; display:flex; flex-direction:column; align-items:center; justify-content:center; padding:24px; box-sizing:border-box; background:#fff; text-align:center; color:#667085; }
.openloom-fileviewer-archive-message[hidden] { display:none; }
.openloom-fileviewer-archive-message-title { font-size:15px; font-weight:600; color:#344054; }
.openloom-fileviewer-archive-message-detail { margin-top:6px; max-width:380px; font-size:12px; color:#98a2b3; word-break:break-word; }
.openloom-fileviewer-archive-message.is-error .openloom-fileviewer-archive-message-title { color:#b42318; }
.openloom-fileviewer-archive-spinner { width:20px; height:20px; margin-bottom:10px; border:2px solid #d0d5dd; border-top-color:#1a6dff; border-radius:50%; animation:openloom-fileviewer-archive-spin 0.8s linear infinite; }
@keyframes openloom-fileviewer-archive-spin { to { transform:rotate(360deg); } }
.openloom-fileviewer-archive-unsupported { display:flex; flex-direction:column; align-items:center; justify-content:center; width:100%; height:100%; padding:24px; box-sizing:border-box; text-align:center; background:#fff; color:#667085; }
@media (max-width: 640px) {
  .openloom-fileviewer-archive { flex-direction:column; }
  .openloom-fileviewer-archive-side { flex:0 0 38%; width:100%; border-right:0; border-bottom:1px solid #dfe3ea; }
  .openloom-fileviewer-archive-resizer { display:none; }
  .openloom-fileviewer-archive-tree { padding:4px 0; }
  .openloom-fileviewer-archive-node { height:36px; font-size:14px; }
  .openloom-fileviewer-archive-summary { padding:8px 10px; }
  .openloom-fileviewer-archive-header { min-height:34px; padding:0 10px; }
}
@media (pointer: coarse) {
  .openloom-fileviewer-archive-node { min-height:40px; }
}
`;
  document.head.appendChild(style);
}

const UNITS = ["B", "KB", "MB", "GB", "TB"];

export function formatArchiveSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  if (unit === 0) return `${Math.round(value)} B`;
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${UNITS[unit]}`;
}

function stripGzipSuffix(name?: string): string {
  if (!name) return "";
  const base = name.split(/[\\/]/).pop() ?? "";
  const stripped = base.replace(/\.(tgz|gz)$/i, "");
  return stripped || base;
}

export type ArchiveFileIconCategory =
  | "archive"
  | "text"
  | "image"
  | "pdf"
  | "word"
  | "excel"
  | "ppt"
  | "audio"
  | "video"
  | "file";

type IconKind = "chevron" | "folder" | ArchiveFileIconCategory;

const ICON_PATHS: Record<IconKind, string[]> = {
  chevron: ["M6 3.2 10.8 8 6 12.8"],
  folder: [
    "M1.8 4.2c0-.6.45-1.05 1.05-1.05h3.1l1.35 1.4h5.85c.6 0 1.05.45 1.05 1.05v5.95c0 .6-.45 1.05-1.05 1.05H2.85c-.6 0-1.05-.45-1.05-1.05V4.2Z"
  ],
  file: ["M4.2 1.8h4.9l2.7 2.7v9.7H4.2V1.8Z", "M9 1.8v2.9h2.8"],
  archive: [
    "M4.2 1.8h4.9l2.7 2.7v9.7H4.2V1.8Z",
    "M9 1.8v2.9h2.8",
    "M8 6.4v1",
    "M8 8.5v1",
    "M8 10.6v1.4"
  ],
  text: [
    "M4.2 1.8h4.9l2.7 2.7v9.7H4.2V1.8Z",
    "M9 1.8v2.9h2.8",
    "M6 7h4",
    "M6 9.2h4",
    "M6 11.4h2.6"
  ],
  image: [
    "M2.2 3.4h11.6v9.2H2.2V3.4Z",
    "M2.6 11.4l3.2-3.2 2 2 2.2-2.4 3.4 3.6",
    "M6.4 6.1a1.1 1.1 0 1 1-2.2 0 1.1 1.1 0 0 1 2.2 0Z"
  ],
  pdf: [
    "M4.2 1.8h4.9l2.7 2.7v9.7H4.2V1.8Z",
    "M9 1.8v2.9h2.8",
    "M6.4 11.8V7h1.5a1.45 1.45 0 0 1 0 2.9H6.4"
  ],
  word: [
    "M4.2 1.8h4.9l2.7 2.7v9.7H4.2V1.8Z",
    "M9 1.8v2.9h2.8",
    "M5.8 7.3 7 11.3l1.2-2.6 1.2 2.6 1.2-4"
  ],
  excel: [
    "M4.2 1.8h4.9l2.7 2.7v9.7H4.2V1.8Z",
    "M9 1.8v2.9h2.8",
    "M6 7.2h4.1v4H6v-4Z",
    "M6 9.2h4.1",
    "M8.05 7.2v4"
  ],
  ppt: [
    "M2.4 3.2h11.2v7.6H2.4V3.2Z",
    "M8 10.8v2.3",
    "M5.8 13.5h4.4",
    "M6.9 5.5v3.2l2.9-1.6-2.9-1.6Z"
  ],
  audio: [
    "M5.5 11.4V4.4l5.5-1.2v7",
    "M3.9 11.4a1.6 1.4 0 1 0 3.2 0 1.6 1.4 0 1 0-3.2 0Z",
    "M9.4 10.2a1.6 1.4 0 1 0 3.2 0 1.6 1.4 0 1 0-3.2 0Z"
  ],
  video: ["M2.2 4.2h11.6v7.6H2.2V4.2Z", "M6.7 6.2v3.6l3.2-1.8-3.2-1.8Z"]
};

const ARCHIVE_ICON_EXTS = new Set([
  "zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "tbz2", "xz", "txz", "z", "zst", "lz", "lzma",
  "cab", "iso", "jar", "war", "ear", "apk", "ipa", "crx", "xpi"
]);
const WORD_ICON_EXTS = new Set(["doc", "docx", "docm", "dot", "dotx", "rtf", "odt", "wps"]);
const EXCEL_ICON_EXTS = new Set(["xls", "xlsx", "xlsm", "xlsb", "xlt", "xltx", "ods", "csv", "tsv", "et"]);
const PPT_ICON_EXTS = new Set(["ppt", "pptx", "pptm", "pps", "ppsx", "pot", "potx", "odp", "dps"]);
const IMAGE_ICON_EXTS = new Set([
  "png", "jpg", "jpeg", "jpe", "jfif", "gif", "bmp", "webp", "svg", "ico", "cur", "tif", "tiff",
  "emf", "wmf", "pict", "pct", "avif", "heic", "heif", "psd"
]);
const AUDIO_ICON_EXTS = new Set(["mp3", "wav", "flac", "aac", "ogg", "oga", "m4a", "wma", "opus", "mid", "midi", "aiff", "ape"]);
const VIDEO_ICON_EXTS = new Set(["mp4", "m4v", "avi", "mkv", "mov", "wmv", "flv", "webm", "mpg", "mpeg", "3gp", "rmvb"]);
const TEXT_ICON_EXTS = new Set(TEXT_PLUGIN_FORMATS);

function isTextSpecialBaseName(base: string): boolean {
  return (
    base === "dockerfile" ||
    base.indexOf("dockerfile.") === 0 ||
    base === "makefile" ||
    base === "gnumakefile" ||
    base === "bsdmakefile" ||
    base === "rakefile" ||
    base === "gemfile" ||
    base === "vagrantfile" ||
    base.indexOf("jenkinsfile") === 0 ||
    base === ".env" ||
    base.indexOf(".env.") === 0 ||
    base === ".editorconfig" ||
    base === ".npmrc" ||
    base === ".yarnrc" ||
    base === ".gitconfig" ||
    base === ".pypirc" ||
    base === ".htaccess" ||
    base === ".bashrc" ||
    base === ".zshrc" ||
    base === ".profile" ||
    base === ".bash_profile" ||
    base === ".zprofile"
  );
}

/** 按文件名归类压缩包文件树图标：同类扩展共用一个图标，未知类型归入通用文件 */
export function classifyArchiveFileIcon(name: string): ArchiveFileIconCategory {
  const base = (name.replace(/\\/g, "/").split("/").pop() ?? "").toLowerCase();
  if (!base) return "file";
  if (isTextSpecialBaseName(base)) return "text";
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot >= base.length - 1) return "file";
  const ext = base.slice(dot + 1);
  if (ARCHIVE_ICON_EXTS.has(ext)) return "archive";
  if (ext === "pdf") return "pdf";
  if (WORD_ICON_EXTS.has(ext)) return "word";
  if (EXCEL_ICON_EXTS.has(ext)) return "excel";
  if (PPT_ICON_EXTS.has(ext)) return "ppt";
  if (IMAGE_ICON_EXTS.has(ext)) return "image";
  if (AUDIO_ICON_EXTS.has(ext)) return "audio";
  if (VIDEO_ICON_EXTS.has(ext)) return "video";
  if (TEXT_ICON_EXTS.has(ext)) return "text";
  return "file";
}

function createIcon(kind: IconKind, className: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.4");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("class", className);
  for (const d of ICON_PATHS[kind]) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

function normalizeExtractError(err: unknown): OpenLoomFileViewerError {
  if (err instanceof OpenLoomFileViewerError) return err;
  return new OpenLoomFileViewerError("PARSE_FAILED", err instanceof Error && err.message ? err.message : "解压失败", { cause: err });
}

type EntryExtractor = (rawName: string) => Promise<Uint8Array> | Uint8Array;

interface EntryExtraction {
  extract: EntryExtractor;
  dispose: () => void;
}

function checkTarEntryLimit(
  name: string,
  size: number,
  maxEntryBytes: number,
  maxTotalBytes: number,
  state: { total: number }
): void {
  if (size > maxEntryBytes) {
    throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", `压缩包条目 ${name} 大小超过上限（${maxEntryBytes}）`);
  }
  state.total += size;
  if (state.total > maxTotalBytes) {
    throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", "压缩包累计解压大小超过上限");
  }
}

/** 按压缩格式创建按需抽取器：只解压被点击的那一条，并复用解析缓存 */
function createEntryExtractor(doc: ArchiveDoc, host: RenderHost): EntryExtraction {
  const limits = resolveLimits(host.limits);
  const source = host.source;
  const maxEntries = limits.maxZipEntries;
  const maxEntryBytes = limits.maxZipEntryBytes;
  const maxTotalBytes = limits.maxZipTotalBytes;
  const noopDispose = (): void => {};

  if (doc.format === "zip") {
    if (source && source.byteLength > 0) {
      let zip: ZipArchive | null = null;
      const getZip = (): ZipArchive => {
        if (!zip) zip = new ZipArchive(source, limits);
        return zip;
      };
      return {
        extract: (rawName: string) => {
          try {
            return getZip().read(rawName);
          } catch (err) {
            throw normalizeExtractError(err);
          }
        },
        dispose: noopDispose
      };
    }
    // 稀疏模式没有整包字节：点击条目时经宿主延迟资产加载器按需读取并解压
    const load = host.assets.load;
    if (load) {
      return {
        extract: async (rawName: string) => {
          try {
            return await load({ lazy: true, container: "zip", entry: rawName });
          } catch (err) {
            throw normalizeExtractError(err);
          }
        },
        dispose: noopDispose
      };
    }
  }

  if (!source || source.byteLength === 0) {
    return {
      extract: () => {
        throw new OpenLoomFileViewerError("CORRUPT", "缺少压缩包原始数据，无法解压条目");
      },
      dispose: noopDispose
    };
  }

  if (doc.format === "rar") {
    let extractorPromise: Promise<RarExtractor> | null = null;
    let sizesPromise: Promise<Map<string, number>> | null = null;
    const rarLimits = { maxEntries, maxEntryBytes, maxTotalBytes };
    const state = { total: 0 };
    const getSizes = (): Promise<Map<string, number>> => {
      if (!sizesPromise) {
        sizesPromise = extractorPromise!.then(extractor => {
          const sizes = new Map<string, number>();
          for (const e of listRarEntries(extractor, rarLimits)) {
            if (!e.isDir && !sizes.has(e.name)) sizes.set(e.name, e.size);
          }
          return sizes;
        });
      }
      return sizesPromise;
    };
    const localExtractor: ExtractFn = async (rawName: string) => {
      try {
        if (!extractorPromise) extractorPromise = openRarArchive(exactArrayBuffer(source));
        const extractor = await extractorPromise;
        const declared = (await getSizes()).get(rawName);
        if (declared !== undefined && declared > maxEntryBytes) {
          throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", `RAR 条目 ${rawName} 大小超过上限（${maxEntryBytes}）`);
        }
        return extractRarEntry(extractor, rawName, rarLimits, state);
      } catch (err) {
        throw normalizeExtractError(err);
      }
    };
    const client = createExtractClient("rar", host, localExtractor);
    return {
      extract: rawName => client.extract(rawName),
      dispose: () => client.dispose()
    };
  }

  if (doc.format === "7z") {
    let archivePromise: Promise<SevenZipArchive> | null = null;
    const localExtractor: ExtractFn = async (rawName: string) => {
      try {
        if (!archivePromise) archivePromise = SevenZipArchive.parse(source, limits);
        const archive = await archivePromise;
        return await archive.extract(rawName);
      } catch (err) {
        throw normalizeExtractError(err);
      }
    };
    const client = createExtractClient("7z", host, localExtractor);
    return {
      extract: rawName => client.extract(rawName),
      dispose: () => client.dispose()
    };
  }

  if (doc.format === "tar") {
    let index: Map<string, TarEntry> | null = null;
    const state = { total: 0 };
    const getIndex = (): Map<string, TarEntry> => {
      if (!index) {
        index = new Map();
        const entries = parseTarEntries(source, { maxEntries });
        for (const e of entries) {
          if (!e.isDir && !index.has(e.name)) index.set(e.name, e);
        }
      }
      return index;
    };
    return {
      extract: (rawName: string) => {
        const e = getIndex().get(rawName);
        if (!e) throw new OpenLoomFileViewerError("CORRUPT", `压缩包中缺少条目：${rawName}`);
        checkTarEntryLimit(rawName, e.size, maxEntryBytes, maxTotalBytes, state);
        return source.subarray(e.dataOffset, e.dataOffset + e.size);
      },
      dispose: noopDispose
    };
  }

  if (doc.format === "tgz") {
    let inflated: Uint8Array | null = null;
    let index: Map<string, TarEntry> | null = null;
    const state = { total: 0 };
    const getInflated = (): Uint8Array => {
      if (!inflated) inflated = gunzipWithLimits(source, limits);
      return inflated;
    };
    const getIndex = (): Map<string, TarEntry> => {
      if (!index) {
        index = new Map();
        const entries = parseTarEntries(getInflated(), { maxEntries });
        for (const e of entries) {
          if (!e.isDir && !index.has(e.name)) index.set(e.name, e);
        }
      }
      return index;
    };
    return {
      extract: (rawName: string) => {
        const e = getIndex().get(rawName);
        if (!e) throw new OpenLoomFileViewerError("CORRUPT", `压缩包中缺少条目：${rawName}`);
        checkTarEntryLimit(rawName, e.size, maxEntryBytes, maxTotalBytes, state);
        return getInflated().subarray(e.dataOffset, e.dataOffset + e.size);
      },
      dispose: noopDispose
    };
  }

  if (doc.format === "gz") {
    let inflated: Uint8Array | null = null;
    return {
      extract: () => {
        if (!inflated) inflated = gunzipWithLimits(source, limits);
        return inflated;
      },
      dispose: noopDispose
    };
  }

  return {
    extract: () => {
      throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "该压缩格式暂不支持预览");
    },
    dispose: noopDispose
  };
}

function resolveNodeName(doc: ArchiveDoc, node: ArchiveNode, hostName?: string): string {
  if (doc.format === "gz" && !node.isDir && !node.name) {
    return stripGzipSuffix(hostName) || "解压内容";
  }
  return node.name;
}

interface MessageOptions {
  kind: "idle" | "loading" | "error";
  title: string;
  detail?: string;
}

export function createArchiveRenderer(doc: ArchiveDoc, host: RenderHost): Renderer {
  ensureStyle();
  let destroyed = false;
  let previewSeq = 0;
  let currentHandle: EmbeddedPreviewHandle | null = null;
  let selectedButton: HTMLButtonElement | null = null;

  const root = document.createElement("div");
  root.className = "openloom-fileviewer-archive";

  if (doc.unsupported) {
    const box = document.createElement("div");
    box.className = "openloom-fileviewer-archive-unsupported";
    const title = document.createElement("div");
    title.className = "openloom-fileviewer-archive-message-title";
    title.textContent = "不支持预览";
    const detail = document.createElement("div");
    detail.className = "openloom-fileviewer-archive-message-detail";
    detail.textContent = doc.unsupported;
    box.appendChild(title);
    box.appendChild(detail);
    root.appendChild(box);
    return {
      render() {
        host.container.appendChild(root);
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        try {
          root.remove();
        } catch {
          /* ignore */
        }
      }
    };
  }

  // 左侧：概要 + 目录树
  const side = document.createElement("aside");
  side.className = "openloom-fileviewer-archive-side";

  const summary = document.createElement("div");
  summary.className = "openloom-fileviewer-archive-summary";
  const formatBadge = document.createElement("span");
  formatBadge.className = "openloom-fileviewer-archive-format";
  formatBadge.textContent = doc.format.toUpperCase();
  summary.appendChild(formatBadge);
  const statFiles = document.createElement("span");
  statFiles.className = "openloom-fileviewer-archive-stat";
  statFiles.textContent = `${doc.fileCount} 个文件`;
  summary.appendChild(statFiles);
  if (doc.dirCount > 0) {
    const statDirs = document.createElement("span");
    statDirs.className = "openloom-fileviewer-archive-stat";
    statDirs.textContent = `${doc.dirCount} 个文件夹`;
    summary.appendChild(statDirs);
  }
  const statSize = document.createElement("span");
  statSize.className = "openloom-fileviewer-archive-stat";
  statSize.textContent = `共 ${formatArchiveSize(doc.totalSize)}`;
  summary.appendChild(statSize);
  side.appendChild(summary);

  const tree = document.createElement("div");
  tree.className = "openloom-fileviewer-archive-tree";
  tree.setAttribute("role", "tree");
  tree.setAttribute("aria-label", "压缩包目录");
  side.appendChild(tree);

  // 右侧：选中信息 + 预览区
  const main = document.createElement("section");
  main.className = "openloom-fileviewer-archive-main";

  const header = document.createElement("div");
  header.className = "openloom-fileviewer-archive-header";
  const headerTitle = document.createElement("span");
  headerTitle.className = "openloom-fileviewer-archive-title";
  headerTitle.textContent = "压缩包内容";
  const headerMeta = document.createElement("span");
  headerMeta.className = "openloom-fileviewer-archive-meta";
  header.appendChild(headerTitle);
  header.appendChild(headerMeta);
  main.appendChild(header);

  const preview = document.createElement("div");
  preview.className = "openloom-fileviewer-archive-preview";
  const previewHost = document.createElement("div");
  previewHost.className = "openloom-fileviewer-archive-preview-host";
  const message = document.createElement("div");
  message.className = "openloom-fileviewer-archive-message";
  preview.appendChild(previewHost);
  preview.appendChild(message);
  main.appendChild(preview);

  const resizer = document.createElement("div");
  resizer.className = "openloom-fileviewer-archive-resizer";
  resizer.setAttribute("role", "separator");
  resizer.setAttribute("aria-orientation", "vertical");
  resizer.setAttribute("aria-label", "调整目录树宽度");
  resizer.setAttribute("aria-valuemin", String(MIN_SIDE_WIDTH));
  resizer.setAttribute("aria-valuenow", String(DEFAULT_SIDE_WIDTH));
  resizer.tabIndex = 0;

  root.appendChild(side);
  root.appendChild(resizer);
  root.appendChild(main);

  let sideWidth = DEFAULT_SIDE_WIDTH;
  let dragState: { startX: number; startWidth: number } | null = null;

  function isVerticalLayout(): boolean {
    if (typeof getComputedStyle !== "function") return false;
    try {
      return getComputedStyle(root).flexDirection === "column";
    } catch {
      return false;
    }
  }

  function maxSideWidth(): number {
    const total = root.clientWidth || root.getBoundingClientRect().width;
    if (!(total > 0)) return MAX_FALLBACK_SIDE_WIDTH;
    return Math.max(MIN_SIDE_WIDTH, Math.min(Math.round(total * 0.7), Math.round(total - MIN_MAIN_WIDTH)));
  }

  function applySideWidth(next: number): void {
    const max = maxSideWidth();
    const width = Math.min(max, Math.max(MIN_SIDE_WIDTH, Math.round(next)));
    sideWidth = width;
    root.style.setProperty("--archive-side-width", `${width}px`);
    resizer.setAttribute("aria-valuenow", String(width));
    resizer.setAttribute("aria-valuemax", String(max));
  }

  function updateDrag(clientX: number): void {
    if (!dragState) return;
    applySideWidth(dragState.startWidth + (clientX - dragState.startX));
  }

  const onDragMouseMove = (e: MouseEvent): void => updateDrag(e.clientX);
  const onDragTouchMove = (e: TouchEvent): void => {
    if (!dragState || e.touches.length === 0) return;
    if (e.cancelable) e.preventDefault();
    updateDrag(e.touches[0].clientX);
  };
  const onDragEnd = (): void => endDrag();

  function beginDrag(startX: number): void {
    dragState = { startX, startWidth: sideWidth };
    root.classList.add("is-resizing");
    document.addEventListener("mousemove", onDragMouseMove);
    document.addEventListener("mouseup", onDragEnd);
    document.addEventListener("touchmove", onDragTouchMove, { passive: false });
    document.addEventListener("touchend", onDragEnd);
    document.addEventListener("touchcancel", onDragEnd);
  }

  function endDrag(): void {
    if (!dragState) return;
    dragState = null;
    root.classList.remove("is-resizing");
    document.removeEventListener("mousemove", onDragMouseMove);
    document.removeEventListener("mouseup", onDragEnd);
    document.removeEventListener("touchmove", onDragTouchMove);
    document.removeEventListener("touchend", onDragEnd);
    document.removeEventListener("touchcancel", onDragEnd);
  }

  const onResizerMouseDown = (e: MouseEvent): void => {
    if (destroyed || e.button !== 0 || isVerticalLayout()) return;
    e.preventDefault();
    beginDrag(e.clientX);
  };
  const onResizerTouchStart = (e: TouchEvent): void => {
    if (destroyed || isVerticalLayout() || e.touches.length !== 1) return;
    if (e.cancelable) e.preventDefault();
    beginDrag(e.touches[0].clientX);
  };
  const onResizerKeyDown = (e: KeyboardEvent): void => {
    if (destroyed || isVerticalLayout()) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const step = e.shiftKey ? 48 : 16;
      applySideWidth(sideWidth + (e.key === "ArrowRight" ? step : -step));
    } else if (e.key === "Home") {
      e.preventDefault();
      applySideWidth(MIN_SIDE_WIDTH);
    } else if (e.key === "End") {
      e.preventDefault();
      applySideWidth(maxSideWidth());
    }
  };
  resizer.addEventListener("mousedown", onResizerMouseDown);
  resizer.addEventListener("touchstart", onResizerTouchStart, { passive: false });
  resizer.addEventListener("keydown", onResizerKeyDown);

  function showMessage(options: MessageOptions): void {
    message.hidden = false;
    message.classList.toggle("is-error", options.kind === "error");
    clearChildren(message);
    if (options.kind === "loading") {
      const spinner = document.createElement("div");
      spinner.className = "openloom-fileviewer-archive-spinner";
      spinner.setAttribute("aria-hidden", "true");
      message.appendChild(spinner);
    }
    const title = document.createElement("div");
    title.className = "openloom-fileviewer-archive-message-title";
    title.textContent = options.title;
    message.appendChild(title);
    if (options.detail) {
      const detail = document.createElement("div");
      detail.className = "openloom-fileviewer-archive-message-detail";
      detail.textContent = options.detail;
      message.appendChild(detail);
    }
  }

  function hideMessage(): void {
    message.hidden = true;
  }

  function showPreviewError(err: unknown): void {
    const e = normalizeExtractError(err);
    if (e.code === "ABORTED") return;
    if (e.code === "UNSUPPORTED_FORMAT") {
      showMessage({
        kind: "error",
        title: "不支持预览",
        detail: doc.format === "7z" ? e.message || "该文件类型暂不支持在压缩包内预览" : "该文件类型暂不支持在压缩包内预览"
      });
    } else if (e.code === "ENCRYPTED") {
      showMessage({ kind: "error", title: "不支持预览", detail: "该文件已加密，暂不支持预览" });
    } else if (e.code === "LIMIT_EXCEEDED") {
      showMessage({ kind: "error", title: "预览失败", detail: e.message || "文件超出安全限额" });
    } else {
      showMessage({ kind: "error", title: "预览失败", detail: e.message || "文件内容无法预览" });
    }
  }

  const extraction = createEntryExtractor(doc, host);
  const extract = extraction.extract;
  const limits = resolveLimits(host.limits);

  async function previewNode(node: ArchiveNode, displayName: string): Promise<void> {
    const seq = ++previewSeq;
    if (currentHandle) {
      const old = currentHandle;
      currentHandle = null;
      try {
        old.destroy();
      } catch {
        /* ignore */
      }
    }
    clearChildren(previewHost);

    if (node.encrypted) {
      showMessage({ kind: "error", title: "不支持预览", detail: "该文件已加密，需要密码才能解压" });
      return;
    }
    if (!node.isDir && node.size > limits.maxZipEntryBytes) {
      showMessage({
        kind: "error",
        title: "预览失败",
        detail: `文件大小（${formatArchiveSize(node.size)}）超过单文件预览上限（${formatArchiveSize(limits.maxZipEntryBytes)}）`
      });
      return;
    }
    if (!host.embedded) {
      showMessage({ kind: "error", title: "不支持预览", detail: "当前环境不支持预览压缩包内的文件" });
      return;
    }

    showMessage({ kind: "loading", title: "正在解压并预览…" });
    // 让加载态先绘制，再进行同步解压
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    if (destroyed || seq !== previewSeq) return;

    let data: Uint8Array;
    try {
      data = await extract(node.raw ?? node.path);
    } catch (err) {
      if (destroyed || seq !== previewSeq) return;
      showPreviewError(err);
      return;
    }
    if (destroyed || seq !== previewSeq) return;

    const embeddedHost = document.createElement("div");
    embeddedHost.className = "openloom-fileviewer-archive-embedded";
    previewHost.appendChild(embeddedHost);

    let handle: EmbeddedPreviewHandle;
    try {
      handle = host.embedded.preview({ container: embeddedHost, data, name: displayName });
    } catch (err) {
      if (destroyed || seq !== previewSeq) return;
      try {
        embeddedHost.remove();
      } catch {
        /* ignore */
      }
      showPreviewError(err);
      return;
    }
    currentHandle = handle;

    try {
      await handle.result;
    } catch (err) {
      if (destroyed || seq !== previewSeq) return;
      if (currentHandle === handle) currentHandle = null;
      try {
        handle.destroy();
      } catch {
        /* ignore */
      }
      clearChildren(previewHost);
      showPreviewError(err);
      return;
    }
    if (destroyed || seq !== previewSeq) return;
    hideMessage();
  }

  async function selectFile(node: ArchiveNode, button: HTMLButtonElement, displayName: string): Promise<void> {
    if (destroyed) return;
    if (selectedButton && selectedButton !== button) {
      selectedButton.classList.remove("is-active");
      selectedButton.setAttribute("aria-selected", "false");
    }
    selectedButton = button;
    button.classList.add("is-active");
    button.setAttribute("aria-selected", "true");
    headerTitle.textContent = displayName;
    headerMeta.textContent = formatArchiveSize(node.size);
    await previewNode(node, displayName);
  }

  function createNodeButton(node: ArchiveNode, depth: number, displayName: string): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "openloom-fileviewer-archive-node";
    btn.setAttribute("role", "treeitem");
    btn.setAttribute("aria-level", String(depth + 1));
    btn.style.paddingLeft = `${10 + depth * 16}px`;
    if (node.isDir) {
      btn.classList.add("is-dir");
      btn.appendChild(createIcon("chevron", "openloom-fileviewer-archive-chevron"));
      btn.appendChild(createIcon("folder", "openloom-fileviewer-archive-icon"));
    } else {
      const category = classifyArchiveFileIcon(displayName);
      btn.appendChild(createIcon("chevron", "openloom-fileviewer-archive-chevron is-placeholder"));
      btn.appendChild(createIcon(category, `openloom-fileviewer-archive-icon is-${category}`));
      btn.setAttribute("aria-selected", "false");
    }
    const nameEl = document.createElement("span");
    nameEl.className = "openloom-fileviewer-archive-name";
    nameEl.textContent = displayName;
    btn.appendChild(nameEl);
    if (!node.isDir && node.encrypted) {
      const lock = document.createElement("span");
      lock.className = "openloom-fileviewer-archive-lock";
      lock.textContent = "加密";
      btn.appendChild(lock);
    }
    if (!node.isDir) {
      const sizeEl = document.createElement("span");
      sizeEl.className = "openloom-fileviewer-archive-size";
      sizeEl.textContent = formatArchiveSize(node.size);
      btn.appendChild(sizeEl);
    }
    return btn;
  }

  function buildTree(): void {
    // 小压缩包默认全展开；条目较多时仅展开顶层目录，其余按需展开以控制初始 DOM 数量
    const autoExpandAll = doc.fileCount <= 300;
    const addNodes = (nodes: ArchiveNode[], depth: number, container: HTMLElement): void => {
      for (const node of nodes) {
        const displayName = resolveNodeName(doc, node, host.name);
        const btn = createNodeButton(node, depth, displayName);
        container.appendChild(btn);
        if (!node.isDir) {
          btn.addEventListener("click", () => {
            void selectFile(node, btn, displayName);
          });
          continue;
        }
        const childrenEl = document.createElement("div");
        childrenEl.className = "openloom-fileviewer-archive-children";
        childrenEl.setAttribute("role", "group");
        container.appendChild(childrenEl);
        let built = false;
        const setExpanded = (value: boolean): void => {
          btn.classList.toggle("is-expanded", value);
          btn.setAttribute("aria-expanded", value ? "true" : "false");
          if (value) {
            if (!built) {
              built = true;
              addNodes(node.children ?? [], depth + 1, childrenEl);
            }
            childrenEl.hidden = false;
          } else {
            childrenEl.hidden = true;
          }
        };
        setExpanded(autoExpandAll || depth === 0);
        btn.addEventListener("click", () => {
          setExpanded(!btn.classList.contains("is-expanded"));
        });
      }
    };
    addNodes(doc.entries, 0, tree);
  }

  buildTree();
  showMessage({ kind: "idle", title: "点击左侧文件进行预览", detail: "暂不支持的文件类型会显示提示" });

  return {
    render() {
      host.container.appendChild(root);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      previewSeq++;
      try {
        extraction.dispose();
      } catch {
        /* ignore */
      }
      endDrag();
      resizer.removeEventListener("mousedown", onResizerMouseDown);
      resizer.removeEventListener("touchstart", onResizerTouchStart);
      resizer.removeEventListener("keydown", onResizerKeyDown);
      if (currentHandle) {
        const h = currentHandle;
        currentHandle = null;
        try {
          h.destroy();
        } catch {
          /* ignore */
        }
      }
      try {
        root.remove();
      } catch {
        /* ignore */
      }
    }
  };
}
