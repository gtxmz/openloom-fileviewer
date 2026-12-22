/** PDF 插件：内容嗅探与文档解析（页树、内容流解释、图像资产登记） */
import {
  OpenLoomFileViewerError,
  safeExternalUrl,
  type DetectHint,
  type ParseContext
} from "@open-loom.com/fileviewer-core";
import {
  isArray,
  isDict,
  isName,
  isNum,
  isStream,
  isString,
  type PdfDict,
  type PdfStream,
  type PdfValue
} from "./pdf/lexer";
import { PdfDocumentReader } from "./pdf/objects";
import { PdfContentInterpreter } from "./pdf/content";
import { decodeUtf16Be } from "./pdf/cmap";
import { decodePdfStringBytes } from "./pdf/lexer";
import type { ImageDecodeState } from "./pdf/images";
import type { PdfFontRuntime } from "./pdf/fonts";
import type { PdfCommand, PdfDoc, PdfImageAsset, PdfLink, PdfPage, PdfShading } from "./model";

const MAX_PAGES = 1000;
const MAX_PAGE_COMMANDS = 150_000;
const MAX_PAGE_LINKS = 500;
const MAX_CONTENT_BYTES = 32 * 1024 * 1024;
const MAX_PAGE_TREE_DEPTH = 64;

function hasPdfMagic(buf: ArrayBuffer): boolean {
  const head = new Uint8Array(buf, 0, Math.min(buf.byteLength, 1024));
  const magic = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
  outer: for (let i = 0; i + magic.length <= head.length; i++) {
    for (let j = 0; j < magic.length; j++) {
      if (head[i + j] !== magic[j]) continue outer;
    }
    return true;
  }
  return false;
}

/** 插件 detect：%PDF- 魔数命中返回 100，扩展名兜底返回 1 */
export function detectPdf(buf: ArrayBuffer, hint?: DetectHint): number {
  try {
    if (hasPdfMagic(buf)) return 100;
  } catch {
    // 读取失败交给扩展名判断
  }
  if (hint?.ext) {
    const ext = hint.ext.toLowerCase();
    if (ext === "pdf" || ext === "ai") return 1;
  }
  return 0;
}

interface Inherited {
  mediaBox?: PdfValue;
  cropBox?: PdfValue;
  resources?: PdfValue;
  rotate?: PdfValue;
}

interface PageLeaf {
  node: PdfDict;
  inh: Inherited;
}

function collectPages(reader: PdfDocumentReader, rootPages: PdfValue | undefined, warn: (code: string, message: string) => void): PageLeaf[] {
  const out: PageLeaf[] = [];
  const visiting = new Set<PdfDict>();
  const walk = (val: PdfValue | undefined, inherited: Inherited, depth: number): void => {
    if (out.length >= MAX_PAGES) return;
    if (depth > MAX_PAGE_TREE_DEPTH) {
      warn("pdf.truncated", "页面树嵌套过深，已跳过部分页面");
      return;
    }
    const dict = reader.dictOf(val);
    if (!dict) return;
    if (visiting.has(dict)) {
      warn("pdf.repair", "页面树存在循环引用，已跳过");
      return;
    }
    visiting.add(dict);
    const inh: Inherited = { ...inherited };
    const take = (key: keyof Inherited, pdfKey: string): void => {
      const raw = dict.map.get(pdfKey);
      if (raw === undefined) return;
      const r = reader.resolve(raw);
      if (r !== undefined && r !== null) inh[key] = r;
    };
    take("mediaBox", "MediaBox");
    take("cropBox", "CropBox");
    take("resources", "Resources");
    take("rotate", "Rotate");

    const type = reader.resolve(dict.map.get("Type"));
    const typeName = isName(type) ? type.n : "";
    const kidsRaw = dict.map.get("Kids");
    if (typeName === "Pages" || (typeName !== "Page" && kidsRaw !== undefined)) {
      const kids = reader.resolve(kidsRaw);
      if (isArray(kids)) {
        for (const kid of kids) {
          if (out.length >= MAX_PAGES) break;
          walk(reader.resolve(kid), inh, depth + 1);
        }
      }
    } else {
      out.push({ node: dict, inh });
    }
    visiting.delete(dict);
  };
  walk(rootPages, {}, 0);
  return out;
}

function boxFrom(v: PdfValue | undefined, reader: PdfDocumentReader): [number, number, number, number] | null {
  const r = reader.resolve(v);
  if (!isArray(r) || r.length < 4) return null;
  const nums: number[] = [];
  for (let i = 0; i < 4; i++) {
    const n = reader.resolve(r[i]);
    if (!isNum(n)) return null;
    nums.push(n);
  }
  const x0 = Math.min(nums[0], nums[2]);
  const y0 = Math.min(nums[1], nums[3]);
  const x1 = Math.max(nums[0], nums[2]);
  const y1 = Math.max(nums[1], nums[3]);
  if (!(x1 > x0) || !(y1 > y0)) return null;
  return [x0, y0, x1, y1];
}

function concatContentStreams(
  reader: PdfDocumentReader,
  pageDict: PdfDict,
  warn: (code: string, message: string) => void
): Uint8Array | null {
  const contentsVal = reader.resolve(pageDict.map.get("Contents"));
  if (contentsVal === undefined || contentsVal === null) return null;
  const streams: PdfStream[] = [];
  if (isStream(contentsVal)) streams.push(contentsVal);
  else if (isArray(contentsVal)) {
    for (const item of contentsVal) {
      const r = reader.resolve(item);
      if (isStream(r)) streams.push(r);
    }
  }
  if (streams.length === 0) return null;
  const parts: Uint8Array[] = [];
  let total = 0;
  for (const st of streams) {
    const dec = reader.decodeStream(st);
    if (!dec || dec.imageCodec) {
      warn("pdf.page_failed", "页面内容流解码失败，已跳过该内容流");
      continue;
    }
    if (total + dec.data.length > MAX_CONTENT_BYTES) {
      warn("pdf.truncated", "页面内容数据过大，后续内容流已跳过");
      break;
    }
    total += dec.data.length;
    parts.push(dec.data);
  }
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(total + parts.length - 1);
  let off = 0;
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) out[off++] = 0x0a;
    out.set(parts[i], off);
    off += parts[i].length;
  }
  return out;
}

function decodeTextValue(v: PdfValue | undefined, reader: PdfDocumentReader): string | undefined {  const r = reader.resolve(v);
  if (!isString(r)) return undefined;
  const b = r.b;
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return decodeUtf16Be(b, 2).replace(/\0+$/g, "");
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) {
    // UTF-16LE
    const swapped = new Uint8Array(b.length - 2);
    for (let i = 2; i + 1 < b.length; i += 2) {
      swapped[i - 2] = b[i + 1];
      swapped[i - 1] = b[i];
    }
    if (b.length % 2 === 1) swapped[swapped.length - 1] = b[b.length - 1];
    return decodeUtf16Be(swapped).replace(/\0+$/g, "");
  }
  return decodePdfStringBytes(b);
}

function linkUriFromAnnot(reader: PdfDocumentReader, annot: PdfDict): string | undefined {
  const action = reader.resolve(annot.map.get("A"));
  if (isDict(action)) {
    const s = reader.resolve(action.map.get("S"));
    if (!isName(s) || s.n !== "URI") return undefined;
    return decodeTextValue(action.map.get("URI"), reader);
  }
  if (isArray(action)) {
    // 动作数组：取第一个 URI 动作
    for (const sub of action) {
      const dict = reader.dictOf(sub);
      if (!dict) continue;
      const s = reader.resolve(dict.map.get("S"));
      if (isName(s) && s.n === "URI") return decodeTextValue(dict.map.get("URI"), reader);
    }
    return undefined;
  }
  if (action === undefined || action === null) {
    // 老式写法：/URI 直接放在链接注释字典上
    return decodeTextValue(annot.map.get("URI"), reader);
  }
  return undefined;
}

/** 收集页面内 Link 注释的 URI 超链接区域（/Dest 页内跳转不处理） */
function collectPageLinks(
  reader: PdfDocumentReader,
  pageDict: PdfDict,
  warn: (code: string, message: string) => void
): PdfLink[] {
  const annots = reader.resolve(pageDict.map.get("Annots"));
  if (!isArray(annots)) return [];
  const links: PdfLink[] = [];
  let overflow = false;
  for (const item of annots) {
    try {
      const annot = reader.dictOf(item);
      if (!annot) continue;
      const subtype = reader.resolve(annot.map.get("Subtype"));
      if (!isName(subtype) || subtype.n !== "Link") continue;
      const rect = boxFrom(annot.map.get("Rect"), reader);
      if (!rect) continue;
      const rawUri = linkUriFromAnnot(reader, annot);
      if (!rawUri) continue;
      const url = safeExternalUrl(rawUri.replace(/\0+$/g, ""));
      if (!url) continue;
      if (links.length >= MAX_PAGE_LINKS) {
        overflow = true;
        break;
      }
      links.push({ rect, url });
    } catch {
      // 单个链接注释损坏不影响整页解析
    }
  }
  if (overflow) warn("pdf.truncated", `页面链接数量超过上限，仅保留前 ${MAX_PAGE_LINKS} 个`);
  return links;
}

/** 解析 PDF 文档：解析结构、页面树与每页绘制指令，并登记图像资产 */
export function parsePdf(buf: ArrayBuffer, ctx: ParseContext): PdfDoc {
  ctx.throwIfAborted();
  const data = new Uint8Array(buf);
  if (data.length < 8) {
    throw new OpenLoomFileViewerError("CORRUPT", "PDF 文件为空或不完整");
  }
  if (!hasPdfMagic(buf)) {
    throw new OpenLoomFileViewerError("CORRUPT", "不是有效的 PDF 文件（缺少 %PDF- 文件头）");
  }
  ctx.progress(0.02, "读取 PDF 结构");

  const seen = new Set<string>();
  const warn = (code: string, message: string): void => {
    const key = `${code}|${message}`;
    if (seen.has(key)) return;
    seen.add(key);
    ctx.warn(code, message);
  };

  const reader = new PdfDocumentReader(data, warn);
  reader.open();

  const catalog = reader.catalog();
  if (!catalog) throw new OpenLoomFileViewerError("CORRUPT", "PDF 缺少文档目录（Catalog）");
  const pagesRoot = catalog.map.get("Pages");
  const leaves = collectPages(reader, pagesRoot, warn);
  if (leaves.length === 0) {
    warn("pdf.page_failed", "未找到可解析的页面");
  }
  if (leaves.length >= MAX_PAGES) {
    warn("pdf.truncated", `页数超过上限，仅解析前 ${MAX_PAGES} 页`);
  }

  const images: Record<string, PdfImageAsset> = {};
  const imageSeq = { n: 0 };
  const imageState: ImageDecodeState = { totalPixels: 0 };
  const imageCache = new Map<PdfStream, string | null>();
  const fontCache = new Map<PdfDict, PdfFontRuntime | null>();
  const shadingCache = new Map<PdfDict, PdfShading | null>();

  const pages: PdfPage[] = [];
  const total = leaves.length;
  for (let i = 0; i < total; i++) {
    ctx.throwIfAborted();
    const { node, inh } = leaves[i];
    const mediaBox = boxFrom(inh.mediaBox, reader) ?? [0, 0, 612, 792];
    const box = boxFrom(inh.cropBox, reader) ?? mediaBox;
    const rotRaw = reader.resolve(inh.rotate);
    const rotNum = isNum(rotRaw) ? Math.round(rotRaw / 90) : 0;
    const rotation = (((rotNum % 4) + 4) % 4) * 90;
    const bw = box[2] - box[0];
    const bh = box[3] - box[1];
    const width = rotation === 90 || rotation === 270 ? bh : bw;
    const height = rotation === 90 || rotation === 270 ? bw : bh;

    const commands: PdfCommand[] = [];
    try {
      const resources = reader.dictOf(inh.resources);
      const content = concatContentStreams(reader, node, warn);
      if (content && content.length > 0) {
        const interpreter = new PdfContentInterpreter({
          doc: reader,
          warn,
          images,
          imageSeq,
          imageState,
          imageCache,
          fontCache,
          shadingCache,
          commands,
          maxCommands: MAX_PAGE_COMMANDS
        });
        interpreter.execute(content, resources);
      }
    } catch (err) {
      if (err instanceof OpenLoomFileViewerError && err.code === "ABORTED") throw err;
      warn("pdf.page_failed", `第 ${i + 1} 页解析失败，已按空白页显示`);
    }

    const links = collectPageLinks(reader, node, warn);
    const page: PdfPage = {
      box,
      width: Math.max(1, width),
      height: Math.max(1, height),
      rotation,
      commands
    };
    if (links.length > 0) page.links = links;
    pages.push(page);
    ctx.progress(0.08 + (0.9 * (i + 1)) / Math.max(1, total), `解析第 ${i + 1}/${total} 页`);
  }

  let title: string | undefined;
  let author: string | undefined;
  const info = reader.infoDict();
  if (info) {
    title = decodeTextValue(info.map.get("Title"), reader);
    author = decodeTextValue(info.map.get("Author"), reader);
  }

  ctx.progress(1, "解析 PDF 完成");
  const doc: PdfDoc = {
    format: ctx.format?.toLowerCase() === "ai" ? "ai" : "pdf",
    version: reader.version,
    pageCount: pages.length,
    pages,
    images
  };
  if (title) doc.title = title;
  if (author) doc.author = author;
  return doc;
}
