import { gunzipSync } from "fflate";
import {
  OpenLoomFileViewerError,
  ZipArchive,
  isZipMagic,
  type DetectHint,
  type Limits,
  type ParseContext
} from "@open-loom.com/fileviewer-core";
import type { ArchiveDoc, ArchiveNode } from "./model";
import { listRarEntries, openRarArchive } from "./rar";
import { looksLikeTar, parseTarEntries } from "./tar";
import { decodeEntryName } from "./text";

export const PLUGIN_FORMATS = ["zip", "rar", "tar", "gz", "tgz"] as const;

/** 不支持 7z（占位展示“不支持预览”，不引入 7z 解压库），也不列入 formats */
const SEVEN_Z_MAGIC = [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c];

function isRarMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 7 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x61 &&
    bytes[2] === 0x72 &&
    bytes[3] === 0x21 &&
    bytes[4] === 0x1a &&
    bytes[5] === 0x07
  );
}

function isGzipMagic(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

function is7zMagic(bytes: Uint8Array): boolean {
  if (bytes.length < SEVEN_Z_MAGIC.length) return false;
  for (let i = 0; i < SEVEN_Z_MAGIC.length; i++) {
    if (bytes[i] !== SEVEN_Z_MAGIC[i]) return false;
  }
  return true;
}

function looksLikeOfficePackageNames(names: readonly string[]): boolean {
  const lower = names.map(n => n.toLowerCase());
  if (lower.includes("word/document.xml") || lower.includes("xl/workbook.xml") || lower.includes("ppt/presentation.xml")) {
    return true;
  }
  // xlsb（二进制工作簿）无解析器，按压缩包浏览其内部结构
  if (lower.includes("xl/workbook.bin")) return false;
  return lower.some(n => n.startsWith("word/") || n.startsWith("xl/") || n.startsWith("ppt/"));
}

function looksLikeOfficePackage(zip: ZipArchive): boolean {
  return looksLikeOfficePackageNames(zip.names());
}

/** 扩展名兜底权重 */
const EXT_FALLBACK_SCORE = 1;
/**
 * ZIP 容器权重：低于专用容器格式（epub / odf / ofd / xps / xmind 等权重 100），
 * 这些格式同以 ZIP 为外层容器，只靠 ZIP 魔数无法区分，需由专用插件按内部结构确认后胜出
 */
const ZIP_CONTAINER_SCORE = 90;

/** 格式探测：魔数确认返回 100（ZIP 容器 90），扩展名兜底返回 1；OOXML（docx/xlsx/pptx）返回 0 交给对应 Office 插件 */
export function detectArchive(buf: ArrayBuffer, hint: DetectHint = {}): number {
  try {
    if (hint.entries) {
      // 稀疏模式只拿到容器条目名：按 ZIP 目录结构判断，避免整包字节缺失时误判
      if (hint.container === "zip") {
        return looksLikeOfficePackageNames(hint.entries) ? 0 : ZIP_CONTAINER_SCORE;
      }
    } else {
      const bytes = new Uint8Array(buf);
      if (is7zMagic(bytes)) return 100;
      if (isRarMagic(bytes)) return 100;
      if (isZipMagic(bytes)) {
        try {
          const zip = new ZipArchive(buf);
          return looksLikeOfficePackage(zip) ? 0 : ZIP_CONTAINER_SCORE;
        } catch {
          // 损坏的 ZIP 仍由压缩包插件接管并给出明确错误
          return ZIP_CONTAINER_SCORE;
        }
      }
      if (isGzipMagic(bytes)) return 100;
      if (looksLikeTar(bytes)) return 100;
    }
    const ext = hint.ext?.toLowerCase();
    if (ext && (PLUGIN_FORMATS as readonly string[]).includes(ext)) return EXT_FALLBACK_SCORE;
    return 0;
  } catch {
    return 0;
  }
}

interface RawArchiveEntry {
  name: string;
  isDir: boolean;
  size: number;
  compressedSize?: number;
  encrypted?: boolean;
}

function normalizePath(raw: string): string {
  const parts = raw.replace(/\\/g, "/").split("/").filter(p => p !== "" && p !== ".");
  return parts.join("/");
}

interface TreeNode {
  name: string;
  path: string;
  raw?: string;
  isDir: boolean;
  size: number;
  compressedSize?: number;
  encrypted?: boolean;
  children?: Map<string, TreeNode>;
}

function makeDir(name: string, path: string): TreeNode {
  return { name, path, isDir: true, size: 0, children: new Map() };
}

function compareNodes(a: TreeNode, b: TreeNode): number {
  if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
  return a.name.localeCompare(b.name);
}

function toArchiveNodes(map: Map<string, TreeNode>): ArchiveNode[] {
  const sorted = Array.from(map.values()).sort(compareNodes);
  const out: ArchiveNode[] = [];
  for (const node of sorted) {
    if (node.isDir) {
      const children = node.children ? toArchiveNodes(node.children) : [];
      out.push({ name: node.name, path: node.path, isDir: true, size: 0, children });
    } else {
      const item: ArchiveNode = { name: node.name, path: node.path, isDir: false, size: node.size };
      if (node.raw !== undefined) item.raw = node.raw;
      if (node.compressedSize !== undefined) item.compressedSize = node.compressedSize;
      if (node.encrypted) item.encrypted = true;
      out.push(item);
    }
  }
  return out;
}

/** 由原始条目列表构建目录树并统计文件数/总大小（隐式目录自动补齐） */
export function buildArchiveDoc(format: string, rawEntries: RawArchiveEntry[]): ArchiveDoc {
  const roots = new Map<string, TreeNode>();
  let fileCount = 0;
  let dirCount = 0;
  let totalSize = 0;

  for (const entry of rawEntries) {
    const normalized = normalizePath(entry.name);
    if (!normalized) continue;
    const parts = normalized.split("/");
    let map = roots;
    let acc = "";
    let conflict = false;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i];
      const nextPath = acc ? `${acc}/${seg}` : seg;
      let dir = map.get(seg);
      if (!dir) {
        dir = makeDir(seg, nextPath);
        map.set(seg, dir);
        dirCount++;
      } else if (!dir.isDir) {
        conflict = true;
        break;
      }
      map = dir.children!;
      acc = nextPath;
    }
    if (conflict) continue;

    const leaf = parts[parts.length - 1];
    const leafPath = acc ? `${acc}/${leaf}` : leaf;
    if (entry.isDir) {
      if (!map.has(leaf)) {
        map.set(leaf, makeDir(leaf, leafPath));
        dirCount++;
      }
      continue;
    }
    const existing = map.get(leaf);
    if (existing) continue; // 同名文件或与目录冲突：保留先出现的条目
    const size = Number.isFinite(entry.size) && entry.size > 0 ? entry.size : 0;
    const node: TreeNode = {
      name: leaf,
      path: leafPath,
      raw: entry.name,
      isDir: false,
      size
    };
    if (entry.compressedSize !== undefined) node.compressedSize = entry.compressedSize;
    if (entry.encrypted) node.encrypted = true;
    map.set(leaf, node);
    fileCount++;
    totalSize += size;
  }

  return {
    format,
    entries: toArchiveNodes(roots),
    fileCount,
    dirCount,
    totalSize
  };
}

function readU32LE(bytes: Uint8Array, off: number): number {
  return (bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24)) >>> 0;
}

function readU16LE(bytes: Uint8Array, off: number): number {
  return bytes[off] | (bytes[off + 1] << 8);
}

/** 读取 GZIP 头中的原始文件名（FNAME），没有则返回 undefined */
function parseGzipOriginalName(bytes: Uint8Array): string | undefined {
  if (bytes.length < 10) return undefined;
  const flg = bytes[3];
  let pos = 10;
  if ((flg & 0x04) !== 0) {
    if (pos + 2 > bytes.length) return undefined;
    const xlen = readU16LE(bytes, pos);
    pos += 2 + xlen;
  }
  if ((flg & 0x08) !== 0) {
    const start = pos;
    while (pos < bytes.length && bytes[pos] !== 0) pos++;
    if (pos > start && pos < bytes.length) {
      return decodeEntryName(bytes.subarray(start, pos));
    }
    return undefined;
  }
  return undefined;
}

/** 校验 GZIP 解压后大小与压缩比，并执行解压（防止压缩炸弹） */
export function gunzipWithLimits(bytes: Uint8Array, limits: Limits): Uint8Array {
  if (bytes.length < 18 || bytes[2] !== 8) {
    throw new OpenLoomFileViewerError("CORRUPT", "不是有效的 GZIP 数据");
  }
  const isize = readU32LE(bytes, bytes.length - 4);
  if (isize > limits.maxZipTotalBytes) {
    throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", "GZIP 解压后大小超过上限");
  }
  if (bytes.length > 0 && isize > 1024 * 1024 && isize / bytes.length > limits.maxZipRatio) {
    throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", "GZIP 压缩比异常（疑似压缩炸弹）");
  }
  let out: Uint8Array;
  try {
    out = gunzipSync(bytes);
  } catch (err) {
    throw new OpenLoomFileViewerError("CORRUPT", "GZIP 解压失败，压缩包可能已损坏", { cause: err });
  }
  if (out.byteLength > limits.maxZipTotalBytes) {
    throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", "GZIP 解压后大小超过上限");
  }
  return out;
}

function tarParseOptions(limits: Limits, ctx?: Pick<ParseContext, "throwIfAborted" | "progress">) {
  return {
    maxEntries: limits.maxZipEntries,
    ctx
  };
}

function zipEntriesToRaw(entries: ZipArchive["entries"]): RawArchiveEntry[] {
  return entries.map(e => ({
    name: e.name,
    isDir: /[\\/]$/.test(e.name),
    size: e.size,
    compressedSize: e.compressedSize,
    encrypted: e.encrypted
  }));
}

/** 解析压缩包：识别格式、读取目录结构并生成可预览的树模型（不整包解压内容） */
export async function parseArchive(buf: ArrayBuffer, ctx: ParseContext): Promise<ArchiveDoc> {
  ctx.throwIfAborted();
  if (ctx.zip) {
    // 稀疏模式：目录取自稀疏 ZIP 容器，条目内容留待渲染阶段按需读取
    ctx.progress(0.05, "解析压缩包目录");
    ctx.throwIfAborted();
    ctx.progress(0.9, "构建目录树");
    return buildArchiveDoc("zip", zipEntriesToRaw(ctx.zip.entries));
  }
  const bytes = new Uint8Array(buf);
  if (bytes.length === 0) {
    throw new OpenLoomFileViewerError("CORRUPT", "压缩包内容为空");
  }

  if (is7zMagic(bytes)) {
    return {
      format: "7z",
      entries: [],
      fileCount: 0,
      dirCount: 0,
      totalSize: 0,
      unsupported: "暂不支持预览 7z 压缩包"
    };
  }

  ctx.progress(0.05, "解析压缩包目录");

  if (isZipMagic(bytes)) {
    const zip = new ZipArchive(buf, ctx.limits);
    ctx.throwIfAborted();
    ctx.progress(0.9, "构建目录树");
    return buildArchiveDoc("zip", zipEntriesToRaw(zip.entries));
  }

  if (isRarMagic(bytes)) {
    const extractor = await openRarArchive(buf);
    ctx.throwIfAborted();
    const entries = listRarEntries(
      extractor,
      {
        maxEntries: ctx.limits.maxZipEntries,
        maxEntryBytes: ctx.limits.maxZipEntryBytes,
        maxTotalBytes: ctx.limits.maxZipTotalBytes
      },
      ctx
    );
    ctx.throwIfAborted();
    ctx.progress(0.9, "构建目录树");
    return buildArchiveDoc(
      "rar",
      entries.map(e => ({
        name: e.name,
        isDir: e.isDir,
        size: e.size,
        compressedSize: e.compressedSize,
        encrypted: e.encrypted
      }))
    );
  }

  if (isGzipMagic(bytes)) {
    const gzName = parseGzipOriginalName(bytes) ?? "";
    const inflated = gunzipWithLimits(bytes, ctx.limits);
    ctx.throwIfAborted();
    if (looksLikeTar(inflated)) {
      const tarEntries = parseTarEntries(inflated, tarParseOptions(ctx.limits, ctx));
      return buildArchiveDoc(
        "tgz",
        tarEntries.map(e => ({ name: e.name, isDir: e.isDir, size: e.size }))
      );
    }
    if (inflated.byteLength > ctx.limits.maxZipEntryBytes) {
      throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", "GZIP 解压后文件大小超过上限");
    }
    const base = gzName.split(/[\\/]/).pop() ?? "";
    return {
      format: "gz",
      entries: [{ name: base, path: base, isDir: false, size: inflated.byteLength, compressedSize: bytes.length }],
      fileCount: 1,
      dirCount: 0,
      totalSize: inflated.byteLength
    };
  }

  if (looksLikeTar(bytes)) {
    const tarEntries = parseTarEntries(bytes, tarParseOptions(ctx.limits, ctx));
    return buildArchiveDoc(
      "tar",
      tarEntries.map(e => ({ name: e.name, isDir: e.isDir, size: e.size }))
    );
  }

  throw new OpenLoomFileViewerError("CORRUPT", "无法识别的压缩包格式或压缩包已损坏");
}
