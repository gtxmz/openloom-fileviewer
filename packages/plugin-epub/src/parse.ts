import {
  OpenLoomFileViewerError,
  ZipArchive,
  decodeText,
  decodeXmlEntities,
  isZipMagic,
  parseXml,
  type DetectHint,
  type LazyAssetRef,
  type ParseContext,
  type XmlElement
} from "@open-loom.com/fileviewer-core";
import type {
  EpubChapter,
  EpubDoc,
  EpubElementNode,
  EpubImageNode,
  EpubNode,
  EpubResource,
  EpubTextNode
} from "./model";

/** 扩展名别名表：键为小写扩展名（不带点） */
const EXT_MAP: Record<string, string> = {
  epub: "epub"
};

export const EPUB_EXTENSIONS = Object.keys(EXT_MAP);
/** 插件的 formats 来源 */
export const PLUGIN_FORMATS = EPUB_EXTENSIONS;

/** EPUB 单张图片大小上限 */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** EPUB 图片资源总量上限 */
const MAX_RESOURCE_BYTES = 30 * 1024 * 1024;
/** 单章节点数上限 */
const MAX_CHAPTER_NODES = 50000;
/** 单章文本字符数上限 */
const MAX_CHAPTER_CHARS = 2 * 1024 * 1024;
/** 章节标题最大长度 */
const MAX_TITLE_CHARS = 120;
/** 链接 href 保留最大长度 */
const MAX_HREF_CHARS = 1000;

const EPUB_MIMETYPE = "application/epub+zip";

/** 允许的块级标签（白名单） */
const BLOCK_TAGS: Record<string, boolean> = {
  p: true,
  h1: true,
  h2: true,
  h3: true,
  h4: true,
  h5: true,
  h6: true,
  div: true,
  blockquote: true,
  pre: true,
  ul: true,
  ol: true,
  li: true,
  hr: true,
  table: true,
  thead: true,
  tbody: true,
  tr: true,
  td: true,
  th: true,
  figure: true,
  figcaption: true,
  section: true,
  article: true,
  header: true,
  footer: true,
  aside: true,
  nav: true
};

/** 允许的行内标签（白名单） */
const INLINE_TAGS: Record<string, boolean> = {
  span: true,
  strong: true,
  b: true,
  em: true,
  i: true,
  u: true,
  s: true,
  small: true,
  sub: true,
  sup: true,
  code: true,
  a: true,
  br: true
};

/** 整棵子树丢弃的标签（脚本/样式/文档头/交互控件/嵌入对象等，不保留其中文本） */
const DROP_TAGS: Record<string, boolean> = {
  head: true,
  title: true,
  meta: true,
  link: true,
  base: true,
  style: true,
  script: true,
  noscript: true,
  template: true,
  iframe: true,
  frame: true,
  frameset: true,
  object: true,
  embed: true,
  applet: true,
  canvas: true,
  audio: true,
  video: true,
  source: true,
  track: true,
  map: true,
  area: true,
  button: true,
  input: true,
  select: true,
  option: true,
  optgroup: true,
  textarea: true,
  svg: true,
  math: true,
  col: true,
  colgroup: true
};

/** 常见 HTML 命名实体（core 的 decodeXmlEntities 只处理 5 个 XML 实体与数字实体） */
const HTML_ENTITIES: Record<string, string> = {
  nbsp: " ",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  shy: "",
  zwnj: "",
  zwj: "",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  ldquo: "“",
  rdquo: "”",
  lsquo: "‘",
  rsquo: "’",
  laquo: "«",
  raquo: "»",
  copy: "©",
  reg: "®",
  trade: "™",
  times: "×",
  divide: "÷",
  middot: "·",
  bull: "•",
  deg: "°",
  plusmn: "±",
  larr: "←",
  rarr: "→",
  harr: "↔"
};

interface XmlOpts {
  maxDepth: number;
  maxBytes: number;
}

interface ZipLookup {
  exact: Map<string, string>;
  lower: Map<string, string>;
}

interface ManifestItem {
  id: string;
  href: string;
  /** 相对 OPF 所在目录解析、规范化后的 ZIP 条目路径 */
  path: string;
  mediaType: string;
  properties: string[];
}

interface RawTextNode {
  type: "text";
  text: string;
}

interface RawElementNode {
  type: "element";
  tag: string;
  attrs: Record<string, string>;
  children: RawChild[];
}

type RawChild = RawTextNode | RawElementNode;

interface ChapterCounters {
  nodes: number;
  chars: number;
  truncated: boolean;
}

interface ChapterParseEnv {
  zip: ZipArchive;
  lookup: ZipLookup;
  byPath: Map<string, ManifestItem>;
  resources: Record<string, EpubResource>;
  state: { resourceBytes: number };
  warnOnce: (code: string, message: string) => void;
  xmlOpts: XmlOpts;
}

// ---------------------------------------------------------------------------
// detect
// ---------------------------------------------------------------------------

function looksLikeEpubNames(names: readonly string[]): boolean {
  let hasMimetype = false;
  let hasContainer = false;
  let hasOpf = false;
  for (let i = 0; i < names.length; i++) {
    const low = names[i].toLowerCase();
    if (low === "mimetype") hasMimetype = true;
    if (low === "meta-inf/container.xml") hasContainer = true;
    if (low.endsWith(".opf")) hasOpf = true;
  }
  return (hasMimetype && hasContainer && hasOpf) || (hasContainer && hasOpf);
}

function looksLikeEpubZip(zip: ZipArchive): boolean {
  const names = zip.names();
  let mimetypeName: string | null = null;
  let hasContainer = false;
  let hasOpf = false;
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    const low = name.toLowerCase();
    if (low === "mimetype" && mimetypeName === null) mimetypeName = name;
    if (low === "meta-inf/container.xml") hasContainer = true;
    if (low.endsWith(".opf")) hasOpf = true;
  }
  if (mimetypeName !== null) {
    try {
      const text = zip.text(mimetypeName).replace(/^\uFEFF/, "").trim();
      if (text === EPUB_MIMETYPE) return true;
    } catch {
      /* 读取 mimetype 失败则继续按结构判断 */
    }
  }
  return hasContainer && hasOpf;
}

function sniffMagic(data: Uint8Array): boolean {
  if (!isZipMagic(data)) return false;
  try {
    const zip = new ZipArchive(data);
    return looksLikeEpubZip(zip);
  } catch {
    return false;
  }
}

/** 插件 detect：ZIP 且为 EPUB 结构返回 100，扩展名兜底返回 1，否则 0；绝不抛错 */
export function detectEpub(buf: ArrayBuffer, hint?: DetectHint): number {
  try {
    if (hint?.entries) {
      if (hint.container === "zip" && looksLikeEpubNames(hint.entries)) return 100;
    } else {
      const data = buf ? new Uint8Array(buf) : new Uint8Array(0);
      if (sniffMagic(data)) return 100;
    }
    const ext = hint && hint.ext ? String(hint.ext).toLowerCase() : "";
    if (ext && EXT_MAP[ext] === "epub") return 1;
    return 0;
  } catch {
    return 0;
  }
}

// ---------------------------------------------------------------------------
// 通用工具：路径、实体、XML
// ---------------------------------------------------------------------------

function normalizePath(raw: string): string {
  const s = raw.replace(/\\/g, "/").replace(/^\/+/, "");
  const parts = s.split("/");
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length > 0) out.pop();
      continue;
    }
    out.push(part);
  }
  return out.join("/");
}

function dirOf(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx < 0 ? "" : path.slice(0, idx);
}

function isExternalUri(s: string): boolean {
  if (s.indexOf("//") === 0) return true;
  return /^[a-zA-Z][a-zA-Z0-9+.\-]*:/.test(s);
}

function decodePercent(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function stripFragment(raw: string): string {
  let s = raw.trim();
  const hash = s.indexOf("#");
  if (hash >= 0) s = s.slice(0, hash);
  const q = s.indexOf("?");
  if (q >= 0) s = s.slice(0, q);
  return s;
}

/** 将 href（相对 baseDir）解析为 ZIP 内规范化路径；外链/无效返回 null */
function resolveHref(baseDir: string, rawHref: string): string | null {
  if (!rawHref) return null;
  let href = stripFragment(rawHref);
  if (!href) return null;
  if (isExternalUri(href)) return null;
  href = decodePercent(href);
  href = href.replace(/\\/g, "/");
  if (href.indexOf("\u0000") >= 0) return null;
  const joined = href.charAt(0) === "/" ? href : baseDir ? baseDir + "/" + href : href;
  const norm = normalizePath(joined);
  return norm || null;
}

function decodeEntities(s: string): string {
  if (s.indexOf("&") < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole: string, ent: string) => {
    if (ent.charCodeAt(0) === 35 /* # */) return decodeXmlEntities(whole);
    if (ent === "amp") return "&";
    if (ent === "lt") return "<";
    if (ent === "gt") return ">";
    if (ent === "quot") return '"';
    if (ent === "apos") return "'";
    const mapped = HTML_ENTITIES[ent];
    return mapped !== undefined ? mapped : whole;
  });
}

function collapseWs(s: string): string {
  return s.replace(/[\s\u00a0]+/g, " ").trim();
}

function truncateTitle(s: string): string {
  if (s.length <= MAX_TITLE_CHARS) return s;
  return s.slice(0, MAX_TITLE_CHARS - 1) + "…";
}

function buildLookup(zip: ZipArchive): ZipLookup {
  const exact = new Map<string, string>();
  const lower = new Map<string, string>();
  const names = zip.names();
  for (let i = 0; i < names.length; i++) {
    const raw = names[i];
    if (raw.charAt(raw.length - 1) === "/") continue;
    const norm = normalizePath(raw);
    if (!norm) continue;
    if (!exact.has(norm)) exact.set(norm, raw);
    const low = norm.toLowerCase();
    if (!lower.has(low)) lower.set(low, raw);
  }
  return { exact, lower };
}

function findEntryName(lookup: ZipLookup, path: string): string | null {
  const norm = normalizePath(path);
  if (!norm) return null;
  const exact = lookup.exact.get(norm);
  if (exact !== undefined) return exact;
  const lower = lookup.lower.get(norm.toLowerCase());
  return lower !== undefined ? lower : null;
}

function findFirstXmlEl(el: XmlElement, local: string, attrName?: string): XmlElement | undefined {
  if (el.local.toLowerCase() === local) {
    if (!attrName) return el;
    const v = el.attr(attrName) ?? el.attrLocal(attrName);
    if (v !== undefined && v !== "") return el;
  }
  for (let i = 0; i < el.children.length; i++) {
    const found = findFirstXmlEl(el.children[i], local, attrName);
    if (found) return found;
  }
  return undefined;
}

function fullTextXml(el: XmlElement): string {
  let out = el.text || "";
  for (let i = 0; i < el.children.length; i++) out += fullTextXml(el.children[i]);
  return out;
}

function makeWarnOnce(ctx: ParseContext): (code: string, message: string) => void {
  const seen: Record<string, boolean> = {};
  return (code: string, message: string): void => {
    if (seen[code]) return;
    seen[code] = true;
    try {
      ctx.warn(code, message);
    } catch {
      /* 忽略宿主告警回调异常 */
    }
  };
}

// ---------------------------------------------------------------------------
// 章节内容解析（保留混合内容顺序的白名单纯数据节点树）
// ---------------------------------------------------------------------------

function localName(tag: string): string {
  const colon = tag.indexOf(":");
  return (colon >= 0 ? tag.slice(colon + 1) : tag).toLowerCase();
}

function isAllowedTag(local: string): boolean {
  return BLOCK_TAGS[local] === true || INLINE_TAGS[local] === true;
}

function getRawAttr(el: RawElementNode, name: string): string {
  const direct = el.attrs[name];
  if (direct !== undefined) return direct;
  const target = name.toLowerCase();
  for (const key in el.attrs) {
    if (!Object.prototype.hasOwnProperty.call(el.attrs, key)) continue;
    const colon = key.indexOf(":");
    const local = colon >= 0 ? key.slice(colon + 1) : key;
    if (local.toLowerCase() === target) return el.attrs[key];
  }
  return "";
}

function findFirstRawEl(el: RawElementNode, local: string): RawElementNode | null {
  if (localName(el.tag) === local) return el;
  for (let i = 0; i < el.children.length; i++) {
    const child = el.children[i];
    if (child.type !== "element") continue;
    const found = findFirstRawEl(child, local);
    if (found) return found;
  }
  return null;
}

/**
 * 顺序保留的严格 XML 解析（仅在 core parseXml 校验通过后调用）：
 * 与 core parseXml 不同，文本节点按出现顺序插入父节点 children，保留行内混合内容顺序。
 */
function parseOrdered(src: string): RawElementNode | null {
  const len = src.length;
  let i = src.charCodeAt(0) === 0xfeff ? 1 : 0;
  const stack: RawElementNode[] = [];
  let root: RawElementNode | null = null;

  const appendText = (raw: string, decode: boolean): void => {
    if (!raw || stack.length === 0) return;
    const text = decode && raw.indexOf("&") >= 0 ? decodeEntities(raw) : raw;
    if (!text) return;
    const parent = stack[stack.length - 1];
    const lastIdx = parent.children.length - 1;
    const last = lastIdx >= 0 ? parent.children[lastIdx] : null;
    if (last && last.type === "text") {
      last.text += text;
    } else {
      parent.children.push({ type: "text", text });
    }
  };

  while (i < len) {
    const lt = src.indexOf("<", i);
    if (lt < 0) {
      appendText(src.slice(i), true);
      break;
    }
    if (lt > i) appendText(src.slice(i, lt), true);
    i = lt;
    const next = src.charCodeAt(i + 1);

    if (next === 0x2f /* / */) {
      const gt = src.indexOf(">", i + 2);
      if (gt < 0) return null;
      stack.pop();
      i = gt + 1;
      continue;
    }
    if (next === 0x21 /* ! */) {
      if (src.startsWith("<!--", i)) {
        const end = src.indexOf("-->", i + 4);
        if (end < 0) return null;
        i = end + 3;
      } else if (src.startsWith("<![CDATA[", i)) {
        const end = src.indexOf("]]>", i + 9);
        if (end < 0) return null;
        appendText(src.slice(i + 9, end), false);
        i = end + 3;
      } else {
        const end = src.indexOf(">", i + 2);
        if (end < 0) return null;
        i = end + 1;
      }
      continue;
    }
    if (next === 0x3f /* ? */) {
      const end = src.indexOf("?>", i + 2);
      if (end < 0) return null;
      i = end + 2;
      continue;
    }

    // 开始标签
    let j = i + 1;
    let nameEnd = j;
    while (nameEnd < len) {
      const c = src.charCodeAt(nameEnd);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x2f || c === 0x3e) break;
      nameEnd++;
    }
    if (nameEnd === j) return null;
    const tag = src.slice(j, nameEnd);
    j = nameEnd;
    const attrs: Record<string, string> = {};
    let selfClosing = false;

    while (j < len) {
      let c = src.charCodeAt(j);
      while (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) {
        j++;
        c = src.charCodeAt(j);
      }
      if (j >= len) return null;
      if (c === 0x3e) {
        j++;
        break;
      }
      if (c === 0x2f) {
        if (src.charCodeAt(j + 1) === 0x3e) {
          selfClosing = true;
          j += 2;
          break;
        }
        return null;
      }
      let an = j;
      while (an < len) {
        const ch = src.charCodeAt(an);
        if (ch === 0x3d || ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d || ch === 0x2f || ch === 0x3e) break;
        an++;
      }
      if (an === j) return null;
      const attrName = src.slice(j, an);
      j = an;
      let ch = src.charCodeAt(j);
      while (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        j++;
        ch = src.charCodeAt(j);
      }
      if (src.charCodeAt(j) !== 0x3d) {
        attrs[attrName] = "";
        continue;
      }
      j++;
      ch = src.charCodeAt(j);
      while (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        j++;
        ch = src.charCodeAt(j);
      }
      const quote = src.charCodeAt(j);
      if (quote !== 0x22 && quote !== 0x27) return null;
      const qEnd = src.indexOf(quote === 0x22 ? '"' : "'", j + 1);
      if (qEnd < 0) return null;
      let val = src.slice(j + 1, qEnd);
      if (val.indexOf("&") >= 0) val = decodeEntities(val);
      attrs[attrName] = val;
      j = qEnd + 1;
    }

    const el: RawElementNode = { type: "element", tag, attrs, children: [] };
    if (stack.length > 0) {
      stack[stack.length - 1].children.push(el);
    } else {
      if (root) return null;
      root = el;
    }
    if (!selfClosing) stack.push(el);
    i = j;
  }
  return root;
}

function markTruncated(counters: ChapterCounters, env: ChapterParseEnv): void {
  if (counters.truncated) return;
  counters.truncated = true;
  env.warnOnce("epub.limit", "章节内容超过节点数或文本长度上限，已截断");
}

function appendTextNode(
  out: EpubNode[],
  rawText: string,
  inPre: boolean,
  counters: ChapterCounters,
  env: ChapterParseEnv
): void {
  if (counters.truncated) return;
  const t = inPre ? rawText.replace(/\r\n?/g, "\n") : rawText.replace(/[\s\u00a0]+/g, " ");
  if (t === "") return;
  if (counters.nodes >= MAX_CHAPTER_NODES) {
    markTruncated(counters, env);
    return;
  }
  const remain = MAX_CHAPTER_CHARS - counters.chars;
  if (t.length > remain) {
    const cut = remain > 0 ? t.slice(0, remain) : "";
    if (cut) {
      counters.nodes++;
      counters.chars += cut.length;
      out.push({ type: "text", text: cut });
    }
    markTruncated(counters, env);
    return;
  }
  counters.nodes++;
  counters.chars += t.length;
  out.push({ type: "text", text: t });
}

function makeImageNode(raw: RawElementNode, env: ChapterParseEnv, chapterDir: string): EpubImageNode | null {
  const src = getRawAttr(raw, "src").trim();
  const alt = collapseWs(getRawAttr(raw, "alt")).slice(0, 300);
  if (!src) {
    env.warnOnce("epub.image", "章节图片缺少 src，已忽略");
    return null;
  }
  const target = resolveHref(chapterDir, src);
  if (!target) {
    env.warnOnce("epub.image", `已忽略外部或无效图片地址：${src.slice(0, 80)}`);
    return null;
  }
  const item = env.byPath.get(target.toLowerCase());
  if (!item || item.mediaType.indexOf("image/") !== 0) {
    env.warnOnce("epub.image", `图片未在 manifest 中声明或类型不受支持：${target}`);
    return null;
  }
  const resourceId = item.path;
  if (!env.resources[resourceId]) {
    const entryName = findEntryName(env.lookup, item.path);
    if (!entryName) {
      env.warnOnce("epub.image", `图片文件不存在：${item.path}`);
      return null;
    }
    const info = env.zip.entry(entryName);
    const knownSize = info ? info.size : 0;
    if (knownSize > MAX_IMAGE_BYTES) {
      env.warnOnce("epub.image_limit", `图片超过单张大小上限（5MB），已跳过：${item.path}`);
      return null;
    }
    if (env.state.resourceBytes + knownSize > MAX_RESOURCE_BYTES) {
      env.warnOnce("epub.image_limit", "图片资源总量超过上限（30MB），已跳过其余图片");
      return null;
    }
    let bytes: Uint8Array;
    let lazyRef: LazyAssetRef | undefined;
    try {
      const asset = env.zip.readAsset(entryName);
      if ("lazy" in asset) {
        lazyRef = asset.lazy;
        bytes = new Uint8Array(0);
      } else {
        bytes = asset.data;
      }
    } catch (err) {
      if (err instanceof OpenLoomFileViewerError) {
        if (err.code === "ABORTED" || err.code === "ENCRYPTED" || err.code === "LIMIT_EXCEEDED") throw err;
      }
      env.warnOnce("epub.image", `图片读取失败：${item.path}`);
      return null;
    }
    if (lazyRef) {
      // 稀疏模式延迟媒体条目：解析阶段仅登记引用，渲染阶段按需读取
      env.resources[resourceId] = { mime: item.mediaType, lazy: lazyRef };
      env.state.resourceBytes += knownSize;
    } else {
      if (bytes.byteLength > MAX_IMAGE_BYTES || env.state.resourceBytes + bytes.byteLength > MAX_RESOURCE_BYTES) {
        env.warnOnce("epub.image_limit", `图片资源超过大小上限，已跳过：${item.path}`);
        return null;
      }
      env.resources[resourceId] = { mime: item.mediaType, data: bytes };
      env.state.resourceBytes += bytes.byteLength;
    }
  }
  const node: EpubImageNode = { type: "image", resourceId };
  if (alt) node.alt = alt;
  return node;
}

/** 清理块级容器内的空白文本节点，并 trim 首尾文本节点两端空白（pre 内不改） */
function finalizeChildren(children: EpubNode[], inPre: boolean): void {
  if (inPre || children.length === 0) return;
  const isBlockLike = (n: EpubNode): boolean =>
    n.type === "image" || (n.type === "element" && BLOCK_TAGS[n.tag] === true);
  const result: EpubNode[] = [];
  for (let i = 0; i < children.length; i++) {
    const n = children[i];
    if (n.type === "text") {
      if (n.text === "") continue;
      if (n.text === " ") {
        const prev: EpubNode | null = result.length > 0 ? result[result.length - 1] : null;
        const next: EpubNode | null = i + 1 < children.length ? children[i + 1] : null;
        if (!prev || !next || isBlockLike(prev) || isBlockLike(next)) continue;
        result.push({ type: "text", text: " " });
      } else {
        result.push(n);
      }
    } else {
      result.push(n);
    }
  }
  if (result.length > 0 && result[0].type === "text") {
    const first = result[0] as EpubTextNode;
    const trimmed = first.text.replace(/^ +/, "");
    if (trimmed === "") result.shift();
    else first.text = trimmed;
  }
  if (result.length > 0 && result[result.length - 1].type === "text") {
    const last = result[result.length - 1] as EpubTextNode;
    const trimmed = last.text.replace(/ +$/, "");
    if (trimmed === "") result.pop();
    else last.text = trimmed;
  }
  children.length = 0;
  for (let i = 0; i < result.length; i++) children.push(result[i]);
}

function convertChildren(
  rawChildren: RawChild[],
  out: EpubNode[],
  inPre: boolean,
  env: ChapterParseEnv,
  chapterDir: string,
  counters: ChapterCounters
): void {
  for (let i = 0; i < rawChildren.length; i++) {
    if (counters.truncated) break;
    const child = rawChildren[i];
    if (child.type === "text") {
      appendTextNode(out, child.text, inPre, counters, env);
      continue;
    }
    const local = localName(child.tag);
    if (DROP_TAGS[local]) continue;
    if (local === "img") {
      const image = makeImageNode(child, env, chapterDir);
      if (image) {
        if (counters.nodes >= MAX_CHAPTER_NODES) {
          markTruncated(counters, env);
          break;
        }
        counters.nodes++;
        out.push(image);
      }
      continue;
    }
    if (isAllowedTag(local)) {
      if (counters.nodes >= MAX_CHAPTER_NODES) {
        markTruncated(counters, env);
        break;
      }
      const node: EpubElementNode = { type: "element", tag: local, children: [] };
      if (local === "a") {
        const href = getRawAttr(child, "href").trim();
        if (href) {
          node.attrs = { href: href.length > MAX_HREF_CHARS ? href.slice(0, MAX_HREF_CHARS) : href };
        }
      }
      counters.nodes++;
      out.push(node);
      const childPre = inPre || local === "pre";
      convertChildren(child.children, node.children, childPre, env, chapterDir, counters);
      finalizeChildren(node.children, childPre);
      continue;
    }
    // 不认识的标签：递归展开其子节点（保留文本）
    convertChildren(child.children, out, inPre, env, chapterDir, counters);
  }
}

/** 章节 XHTML 解析失败时的降级：去标签后按行拆分为段落 */
function fallbackTextNodes(text: string, env: ChapterParseEnv): EpubNode[] {
  let src = text.replace(/<script\b[\s\S]*?<\/script\s*>/gi, " ");
  src = src.replace(/<style\b[\s\S]*?<\/style\s*>/gi, " ");
  src = src.replace(/<head\b[\s\S]*?<\/head\s*>/gi, " ");
  src = src.replace(
    /<\/?(?:p|div|h[1-6]|li|tr|td|th|blockquote|pre|section|article|header|footer|aside|nav|ul|ol|table|figure|figcaption|hr|br)\b[^>]*>/gi,
    "\n"
  );
  src = src.replace(/<[^>]*>/g, " ");
  src = decodeEntities(src);
  src = src.replace(/\r\n?/g, "\n");
  const lines = src.split("\n");
  const out: EpubNode[] = [];
  const counters: ChapterCounters = { nodes: 0, chars: 0, truncated: false };
  for (let i = 0; i < lines.length; i++) {
    if (counters.truncated) break;
    const line = collapseWs(lines[i]);
    if (!line) continue;
    if (counters.nodes + 2 > MAX_CHAPTER_NODES || counters.chars >= MAX_CHAPTER_CHARS) {
      markTruncated(counters, env);
      break;
    }
    let t = line;
    const remain = MAX_CHAPTER_CHARS - counters.chars;
    if (t.length > remain) {
      t = t.slice(0, remain);
      markTruncated(counters, env);
    }
    if (!t) break;
    counters.chars += t.length;
    counters.nodes += 2;
    out.push({ type: "element", tag: "p", children: [{ type: "text", text: t }] });
  }
  return out;
}

function parseChapterNodes(text: string, chapterDir: string, env: ChapterParseEnv): EpubNode[] {
  let strictOk = false;
  try {
    parseXml(text, env.xmlOpts);
    strictOk = true;
  } catch {
    strictOk = false;
  }
  const root = strictOk ? parseOrdered(text) : null;
  if (!root) {
    env.warnOnce("epub.parse", "章节内容不是严格 XHTML，已按纯文本降级显示");
    return fallbackTextNodes(text, env);
  }
  const body = findFirstRawEl(root, "body");
  const contentEl = body || root;
  const out: EpubNode[] = [];
  const counters: ChapterCounters = { nodes: 0, chars: 0, truncated: false };
  convertChildren(contentEl.children, out, false, env, chapterDir, counters);
  finalizeChildren(out, false);
  return out;
}

function nodeText(nodes: EpubNode[]): string {
  let out = "";
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.type === "text") out += n.text;
    else if (n.type === "element") out += nodeText(n.children);
  }
  return out;
}

/** 取章节第一个 h1-h3 的文本作为标题候选 */
function findChapterHeading(nodes: EpubNode[]): string {
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.type !== "element") continue;
    if (n.tag === "h1" || n.tag === "h2" || n.tag === "h3") {
      const t = collapseWs(nodeText(n.children));
      if (t) return t;
    }
    const nested = findChapterHeading(n.children);
    if (nested) return nested;
  }
  return "";
}

// ---------------------------------------------------------------------------
// 目录标题映射（EPUB3 nav / EPUB2 NCX，可选，失败忽略）
// ---------------------------------------------------------------------------

function addTocTitle(out: Map<string, string>, path: string | null, title: string): void {
  if (!path || !title) return;
  const key = path.toLowerCase();
  if (!out.has(key)) out.set(key, collapseWs(title));
}

function readNavTitles(
  zip: ZipArchive,
  lookup: ZipLookup,
  item: ManifestItem,
  xmlOpts: XmlOpts,
  out: Map<string, string>
): void {
  const entryName = findEntryName(lookup, item.path);
  if (!entryName) return;
  const root = parseXml(zip.read(entryName), xmlOpts);
  const baseDir = dirOf(item.path);

  const navs: XmlElement[] = [];
  const collectNavs = (el: XmlElement): void => {
    if (el.local.toLowerCase() === "nav") navs.push(el);
    for (let i = 0; i < el.children.length; i++) collectNavs(el.children[i]);
  };
  collectNavs(root);
  let target: XmlElement | undefined;
  for (let i = 0; i < navs.length; i++) {
    if ((navs[i].attrLocal("type") ?? "").toLowerCase() === "toc") {
      target = navs[i];
      break;
    }
  }
  if (!target) target = navs.length > 0 ? navs[0] : root;

  const walk = (el: XmlElement): void => {
    if (el.local.toLowerCase() === "a") {
      const href = el.attr("href") ?? el.attrLocal("href") ?? "";
      const title = collapseWs(fullTextXml(el));
      addTocTitle(out, resolveHref(baseDir, href), title);
    }
    for (let i = 0; i < el.children.length; i++) walk(el.children[i]);
  };
  walk(target);
}

function readNcxTitles(
  zip: ZipArchive,
  lookup: ZipLookup,
  item: ManifestItem,
  xmlOpts: XmlOpts,
  out: Map<string, string>
): void {
  const entryName = findEntryName(lookup, item.path);
  if (!entryName) return;
  const root = parseXml(zip.read(entryName), xmlOpts);
  const baseDir = dirOf(item.path);
  const navMap = findFirstXmlEl(root, "navmap");

  const walkPoints = (el: XmlElement): void => {
    for (let i = 0; i < el.children.length; i++) {
      const child = el.children[i];
      if (child.local.toLowerCase() !== "navpoint") {
        walkPoints(child);
        continue;
      }
      const labelEl = child.find("navLabel") ?? findFirstXmlEl(child, "navlabel");
      const textEl = labelEl ? labelEl.find("text") ?? findFirstXmlEl(labelEl, "text") : undefined;
      const title = textEl ? collapseWs(fullTextXml(textEl)) : "";
      const contentEl = child.find("content") ?? findFirstXmlEl(child, "content");
      const src = contentEl ? contentEl.attr("src") ?? contentEl.attrLocal("src") ?? "" : "";
      addTocTitle(out, resolveHref(baseDir, src), title);
      walkPoints(child);
    }
  };
  walkPoints(navMap ?? root);
}

// ---------------------------------------------------------------------------
// parse
// ---------------------------------------------------------------------------

function findOpfEntryName(lookup: ZipLookup, zip: ZipArchive, opfRaw: string): string | null {
  const candidates: string[] = [];
  const decoded = normalizePath(decodePercent(opfRaw));
  const plain = normalizePath(opfRaw);
  if (decoded) candidates.push(decoded);
  if (plain && plain !== decoded) candidates.push(plain);
  for (let i = 0; i < candidates.length; i++) {
    const exact = lookup.exact.get(candidates[i]);
    if (exact !== undefined) return exact;
    const lower = lookup.lower.get(candidates[i].toLowerCase());
    if (lower !== undefined) return lower;
  }
  // 回退：ZIP 内唯一的 .opf 文件
  const names = zip.names();
  const opfs: string[] = [];
  for (let i = 0; i < names.length; i++) {
    if (names[i].toLowerCase().endsWith(".opf")) opfs.push(names[i]);
  }
  if (opfs.length === 1) return opfs[0];
  return null;
}

function parseZipEpub(buf: ArrayBuffer, ctx: ParseContext): EpubDoc {
  const zip = ctx.zip ?? new ZipArchive(buf, ctx.limits);
  const xmlOpts: XmlOpts = {
    maxDepth: ctx.limits.maxXmlDepth,
    maxBytes: ctx.limits.maxXmlBytes
  };
  const lookup = buildLookup(zip);
  const warnOnce = makeWarnOnce(ctx);
  ctx.progress(0.02, "读取容器");

  // 1. META-INF/container.xml → rootfile → OPF 路径
  const containerName = findEntryName(lookup, "META-INF/container.xml");
  if (!containerName) {
    throw new OpenLoomFileViewerError("CORRUPT", "EPUB 缺少 META-INF/container.xml");
  }
  ctx.throwIfAborted();
  const containerXml = parseXml(zip.read(containerName), xmlOpts);
  const rootfile = findFirstXmlEl(containerXml, "rootfile", "full-path");
  const opfRaw = rootfile ? (rootfile.attr("full-path") ?? rootfile.attrLocal("full-path") ?? "").trim() : "";
  if (!opfRaw) {
    throw new OpenLoomFileViewerError("CORRUPT", "EPUB container.xml 缺少 rootfile 的 full-path");
  }
  const opfEntryName = findOpfEntryName(lookup, zip, opfRaw);
  if (!opfEntryName) {
    throw new OpenLoomFileViewerError("CORRUPT", "EPUB 找不到 OPF 包描述文件");
  }
  const opfPath = normalizePath(opfEntryName);
  const opfDir = dirOf(opfPath);

  // 2. OPF：metadata / manifest / spine
  ctx.throwIfAborted();
  const opfRoot = parseXml(zip.read(opfEntryName), xmlOpts);
  const pkg = opfRoot.local.toLowerCase() === "package" ? opfRoot : findFirstXmlEl(opfRoot, "package") ?? opfRoot;

  const metadataEl = pkg.find("metadata") ?? findFirstXmlEl(pkg, "metadata");
  const metaText = (local: string): string => {
    if (!metadataEl) return "";
    const el = metadataEl.find(local) ?? findFirstXmlEl(metadataEl, local);
    return el ? collapseWs(fullTextXml(el)) : "";
  };
  const title = metaText("title");
  const author = metaText("creator");
  const language = metaText("language");
  const identifier = metaText("identifier");

  const manifestItems: ManifestItem[] = [];
  const byId = new Map<string, ManifestItem>();
  const byPath = new Map<string, ManifestItem>();
  const manifestEl = pkg.find("manifest") ?? findFirstXmlEl(pkg, "manifest");
  if (manifestEl) {
    const itemEls = manifestEl.findAll("item");
    for (let i = 0; i < itemEls.length; i++) {
      const itemEl = itemEls[i];
      const id = (itemEl.attr("id") ?? "").trim();
      const href = (itemEl.attr("href") ?? "").trim();
      if (!id || !href) continue;
      const rawHref = stripFragment(href);
      if (!rawHref || isExternalUri(rawHref)) continue;
      const path = resolveHref(opfDir, href);
      if (!path) continue;
      const mediaType = (itemEl.attr("media-type") ?? "").trim().toLowerCase();
      const propsRaw = (itemEl.attr("properties") ?? "").trim();
      const properties = propsRaw ? propsRaw.split(/\s+/) : [];
      const item: ManifestItem = { id, href, path, mediaType, properties };
      manifestItems.push(item);
      if (!byId.has(id)) byId.set(id, item);
      const lowPath = path.toLowerCase();
      if (!byPath.has(lowPath)) byPath.set(lowPath, item);
    }
  }

  const spineEl = pkg.find("spine") ?? findFirstXmlEl(pkg, "spine");
  const spineItems: ManifestItem[] = [];
  if (spineEl) {
    const refEls = spineEl.findAll("itemref");
    for (let i = 0; i < refEls.length; i++) {
      const refEl = refEls[i];
      const linear = (refEl.attr("linear") ?? "").trim().toLowerCase();
      if (linear === "no") continue;
      const idref = (refEl.attr("idref") ?? "").trim();
      if (!idref) continue;
      const item = byId.get(idref);
      if (!item) {
        warnOnce("epub.spine", `spine 引用了不存在的 manifest 项：${idref}`);
        continue;
      }
      spineItems.push(item);
    }
  }

  // 3. 目录标题映射（可选，失败忽略）
  ctx.progress(0.05, "解析目录");
  const tocTitles = new Map<string, string>();
  const navItem = manifestItems.find(it => it.properties.indexOf("nav") >= 0);
  if (navItem) {
    try {
      readNavTitles(zip, lookup, navItem, xmlOpts, tocTitles);
    } catch {
      /* 导航文档解析失败不影响主体阅读 */
    }
  }
  let ncxItem: ManifestItem | undefined;
  if (spineEl) {
    const tocId = (spineEl.attr("toc") ?? "").trim();
    if (tocId && byId.has(tocId)) ncxItem = byId.get(tocId);
  }
  if (!ncxItem) ncxItem = manifestItems.find(it => it.mediaType === "application/x-dtbncx+xml");
  if (ncxItem) {
    try {
      readNcxTitles(zip, lookup, ncxItem, xmlOpts, tocTitles);
    } catch {
      /* NCX 解析失败忽略 */
    }
  }

  // 4. 逐章解析
  const resources: Record<string, EpubResource> = {};
  const env: ChapterParseEnv = {
    zip,
    lookup,
    byPath,
    resources,
    state: { resourceBytes: 0 },
    warnOnce,
    xmlOpts
  };
  const chapters: EpubChapter[] = [];
  const total = spineItems.length;
  for (let ci = 0; ci < total; ci++) {
    ctx.throwIfAborted();
    ctx.progress(total > 0 ? 0.05 + (ci / total) * 0.9 : 0.5, `解析章节 ${ci + 1}/${total}`);
    const item = spineItems[ci];
    const chapterDir = dirOf(item.path);
    let nodes: EpubNode[] = [];
    const entryName = findEntryName(lookup, item.path);
    if (!entryName) {
      warnOnce("epub.chapter", `章节文件不存在：${item.path}`);
    } else {
      try {
        const bytes = zip.read(entryName);
        const text = decodeText(bytes);
        nodes = parseChapterNodes(text, chapterDir, env);
      } catch (err) {
        if (err instanceof OpenLoomFileViewerError) {
          if (err.code === "ABORTED" || err.code === "ENCRYPTED" || err.code === "LIMIT_EXCEEDED") throw err;
        }
        warnOnce("epub.parse", `章节解析失败，已跳过内容：${item.path}`);
        nodes = [];
      }
    }
    const tocTitle = tocTitles.get(item.path.toLowerCase()) ?? "";
    const heading = findChapterHeading(nodes);
    const chapterTitle = truncateTitle(collapseWs(heading || tocTitle || `第 ${ci + 1} 章`));
    const id = item.id || `chapter-${ci + 1}`;
    chapters.push({ id, title: chapterTitle, nodes });
  }
  ctx.progress(1, "完成");
  ctx.throwIfAborted();

  const doc: EpubDoc = {
    format: "epub",
    title,
    author,
    language,
    chapters,
    resources
  };
  if (identifier) doc.identifier = identifier;
  return doc;
}

/** 解析 EPUB 电子书：Worker 内纯 JS 执行，产物为可结构化克隆的纯数据模型 */
export function parseEpub(buf: ArrayBuffer, ctx: ParseContext): EpubDoc {
  ctx.throwIfAborted();
  if (!ctx.zip) {
    const data = new Uint8Array(buf);
    if (!isZipMagic(data)) {
      throw new OpenLoomFileViewerError("CORRUPT", "EPUB 解析失败：不是有效的 ZIP 容器");
    }
  }
  try {
    return parseZipEpub(buf, ctx);
  } catch (err) {
    if (err instanceof OpenLoomFileViewerError) throw err;
    throw new OpenLoomFileViewerError(
      "CORRUPT",
      `EPUB 解析失败：${err instanceof Error ? err.message : String(err)}`
    );
  }
}
