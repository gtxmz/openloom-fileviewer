import {
  OpenLoomFileViewerError,
  ZipArchive,
  decodeText,
  isZipMagic,
  parseXml,
  type DetectHint,
  type ParseContext,
  type XmlElement
} from "@open-loom.com/fileviewer-core";
import { inflateSync, unzlibSync } from "fflate";
import { parseBpmnText } from "./bpmn";
import type { DiagramDoc, DiagramItem, DiagramPage, LineItem, RectItem, TextItem } from "./model";

const DRAWIO_EXTENSIONS = ["drawio", "dio"];
const XMIND_EXTENSIONS = ["xmind"];
const EXCALIDRAW_EXTENSIONS = ["excalidraw"];
const BPMN_EXTENSIONS = ["bpmn"];

export const PLUGIN_FORMATS: readonly string[] = [
  ...DRAWIO_EXTENSIONS,
  ...XMIND_EXTENSIONS,
  ...EXCALIDRAW_EXTENSIONS,
  ...BPMN_EXTENSIONS
];

/** 单页最多保留的元素数（顶点 + 边 / 主题 + 连线等） */
const MAX_ITEMS = 2000;
/** XMind 主题节点数防护上限 */
const MAX_TOPIC_NODES = 1500;
/** XMind 主题树最大深度（防止深层嵌套导致栈溢出） */
const MAX_TREE_DEPTH = 64;
/** 网格自动布局步长 */
const GRID_COL_STEP = 160;
const GRID_ROW_STEP = 60;
/** XMind 横向树图布局参数 */
const TOPIC_W = 180;
const TOPIC_H = 40;
const X_STEP = 220;
const Y_STEP = 60;

interface WarnState {
  edge: boolean;
  layout: boolean;
  limit: boolean;
  ellipse: boolean;
}

function createWarnState(): WarnState {
  return { edge: false, layout: false, limit: false, ellipse: false };
}

function corrupt(message: string): OpenLoomFileViewerError {
  return new OpenLoomFileViewerError("CORRUPT", message);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function finiteNum(v: unknown, fallback: number): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = parseFloat(v);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

function numAttr(el: XmlElement, name: string, fallback: number): number {
  const raw = el.attr(name);
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = parseFloat(raw);
  return Number.isFinite(n) ? n : fallback;
}

// ---------------------------------------------------------------------------
// 探测
// ---------------------------------------------------------------------------

/**
 * 识别图表格式，返回匹配权重：100（ZIP 且含 content.json / content.xml 的 XMind）、
 * 90（文本特征匹配 drawio / excalidraw / bpmn）、1（扩展名兜底）、0（不匹配）。
 * 容错：任何异常都返回 0，不向上抛出。
 */
export function detectDiagram(buf: ArrayBuffer | Uint8Array, hint?: DetectHint): number {
  try {
    if (hint?.entries) {
      if (
        hint.container === "zip" &&
        (hint.entries.includes("content.json") || hint.entries.includes("content.xml"))
      ) {
        return 100;
      }
    } else {
      const data = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
      if (data.length === 0) return 0;

      if (isZipMagic(data)) {
        try {
          const zip = new ZipArchive(data, { maxZipEntries: 4096, maxZipTotalBytes: 8 * 1024 * 1024 });
          if (zip.has("content.json") || zip.has("content.xml")) return 100;
        } catch {
          /* 不是有效的 XMind 压缩包，继续尝试其他判断 */
        }
      } else {
        const head = decodeText(data.subarray(0, Math.min(data.length, 4096)));
        if (/<mxfile[\s/>]/i.test(head) || /<mxGraphModel[\s/>]/i.test(head)) return 90;
        if (head.indexOf('"excalidraw"') >= 0) return 90;
        if (looksLikeBpmn(head)) return 90;
      }
    }

    const ext = (hint?.ext ?? "").toLowerCase();
    if (
      DRAWIO_EXTENSIONS.indexOf(ext) >= 0 ||
      XMIND_EXTENSIONS.indexOf(ext) >= 0 ||
      EXCALIDRAW_EXTENSIONS.indexOf(ext) >= 0 ||
      BPMN_EXTENSIONS.indexOf(ext) >= 0
    ) {
      return 1;
    }
    return 0;
  } catch {
    return 0;
  }
}

/** 判断文本头部是否为 BPMN 2.0（BPMN 命名空间 + definitions 根元素） */
function looksLikeBpmn(head: string): boolean {
  return (
    head.indexOf("http://www.omg.org/spec/BPMN/20100524/MODEL") >= 0 &&
    /<(?:[A-Za-z0-9_]+:)?definitions[\s>]/.test(head)
  );
}

// ---------------------------------------------------------------------------
// 通用解析辅助
// ---------------------------------------------------------------------------

/** 迭代收集所有本地名匹配的后代元素（含 root），保持文档顺序 */
function collectByLocal(root: XmlElement, local: string): XmlElement[] {
  const out: XmlElement[] = [];
  const stack: XmlElement[] = [root];
  while (stack.length > 0) {
    const node = stack.pop() as XmlElement;
    if (node.local === local) out.push(node);
    const children = node.children;
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  return out;
}

/** 收集元素下所有文本节点（含自身与后代），用于读取 diagram 元素的文本内容 */
function gatherText(root: XmlElement): string {
  let out = root.text || "";
  const stack: XmlElement[] = [];
  for (let i = root.children.length - 1; i >= 0; i--) stack.push(root.children[i]);
  while (stack.length > 0) {
    const node = stack.pop() as XmlElement;
    if (node.text) out += node.text;
    for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]);
  }
  return out;
}

function parseXmlSafe(text: string, ctx: ParseContext): XmlElement {
  try {
    return parseXml(text, { maxDepth: ctx.limits.maxXmlDepth, maxBytes: ctx.limits.maxXmlBytes });
  } catch (err) {
    if (err instanceof OpenLoomFileViewerError) throw err;
    throw corrupt("XML 解析失败");
  }
}

// ---------------------------------------------------------------------------
// HTML 标签与颜色清洗
// ---------------------------------------------------------------------------

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
  hellip: "\u2026",
  mdash: "\u2014",
  ndash: "\u2013",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201c",
  rdquo: "\u201d",
  bull: "\u2022",
  middot: "\u00b7",
  times: "\u00d7",
  divide: "\u00f7"
};

function decodeHtmlEntities(s: string): string {
  if (s.indexOf("&") < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, ent: string) => {
    if (ent.charCodeAt(0) === 35 /* # */) {
      const isHex = ent.charCodeAt(1) === 120 /* x */ || ent.charCodeAt(1) === 88 /* X */;
      const code = isHex ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return "\uFFFD";
      try {
        return String.fromCodePoint(code);
      } catch {
        return "\uFFFD";
      }
    }
    const mapped = NAMED_ENTITIES[ent.toLowerCase()];
    return mapped !== undefined ? mapped : whole;
  });
}

/** drawio 标签值（可以是 HTML）转纯文本：保留换行、去除标签、解码实体 */
function htmlToText(value: string): string {
  if (!value) return "";
  let s = value;
  if (s.indexOf("<") >= 0) {
    s = s.replace(/<br\s*\/?>/gi, "\n");
    s = s.replace(/<\/(?:div|p|li|tr|h[1-6]|ul|ol|table|blockquote|pre|section)\s*>/gi, "\n");
    s = s.replace(/<hr\s*\/?>/gi, "\n");
    s = s.replace(/<[^>]*>/g, "");
  }
  s = decodeHtmlEntities(s);
  s = s.replace(/\r\n?/g, "\n");
  const lines = s.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i].replace(/[ \t\u00a0]+/g, " ").trim());
  }
  while (out.length > 0 && out[0] === "") out.shift();
  while (out.length > 0 && out[out.length - 1] === "") out.pop();
  return out.join("\n");
}

/** 从 drawio 的 style 字符串（k=v;k=v）中读取指定键的值 */
function extractStyleValue(style: string, key: string): string | undefined {
  if (!style) return undefined;
  const parts = style.split(";");
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === key) return part.slice(eq + 1).trim();
  }
  return undefined;
}

/** 清洗颜色值：仅接受 hex、rgb()/hsl()、命名色；none/transparent 等返回 undefined */
function sanitizeColor(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const s = raw.trim();
  if (!s) return undefined;
  const lower = s.toLowerCase();
  if (
    lower === "none" ||
    lower === "transparent" ||
    lower === "default" ||
    lower === "inherit" ||
    lower === "initial" ||
    lower === "unset" ||
    lower === "currentcolor"
  ) {
    return undefined;
  }
  if (s.charAt(0) === "#") {
    const hex = s.slice(1);
    if (!/^[0-9a-fA-F]+$/.test(hex)) return undefined;
    if (hex.length === 3 || hex.length === 4) {
      const r = hex.charAt(0);
      const g = hex.charAt(1);
      const b = hex.charAt(2);
      return ("#" + r + r + g + g + b + b).toLowerCase();
    }
    if (hex.length === 6 || hex.length === 8) return ("#" + hex.slice(0, 6)).toLowerCase();
    return undefined;
  }
  if (/^rgba?\(\s*[\d.,%\s/]+\)$/i.test(s)) return s;
  if (/^hsla?\(\s*[\d.,%\s/deg]+\)$/i.test(s)) return s;
  if (/^[a-zA-Z]{3,20}$/.test(s)) return lower;
  return undefined;
}

// ---------------------------------------------------------------------------
// drawio
// ---------------------------------------------------------------------------

const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_LOOKUP: Int16Array = (() => {
  const table = new Int16Array(128);
  for (let i = 0; i < table.length; i++) table[i] = -1;
  for (let i = 0; i < B64_CHARS.length; i++) table[B64_CHARS.charCodeAt(i)] = i;
  table[45 /* - */] = 62; // URL-safe
  table[95 /* _ */] = 63;
  return table;
})();

/** 手写 base64 解码（同时兼容 URL-safe 字母表），非法字符返回 null */
function base64ToBytes(input: string): Uint8Array | null {
  let validLen = 0;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code === 61 /* = */) break;
    if (code === 32 || code === 9 || code === 10 || code === 13) continue;
    if (code >= 128 || B64_LOOKUP[code] < 0) return null;
    validLen++;
  }
  if (validLen === 0) return new Uint8Array(0);
  if (validLen % 4 === 1) return null;
  const outLen = Math.floor((validLen * 3) / 4);
  const out = new Uint8Array(outLen);
  let buffer = 0;
  let bits = 0;
  let oi = 0;
  for (let i = 0; i < input.length && oi < outLen; i++) {
    const code = input.charCodeAt(i);
    if (code === 61 /* = */) break;
    if (code === 32 || code === 9 || code === 10 || code === 13) continue;
    const value = code < 128 ? B64_LOOKUP[code] : -1;
    if (value < 0) break;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[oi++] = (buffer >>> bits) & 0xff;
    }
  }
  return oi === outLen ? out : out.subarray(0, oi);
}

/** 解码 drawio 的压缩 diagram 文本：base64 → inflate(zlib/raw) → 可选 URI 解码 → XML 文本 */
function decodeDrawioDiagram(text: string, ctx: ParseContext): string {
  const bytes = base64ToBytes(text);
  if (!bytes) throw corrupt("drawio 页面内容不是有效的 base64");
  if (bytes.length === 0) throw corrupt("drawio 页面内容为空");
  if (bytes.length > ctx.limits.maxXmlBytes) {
    throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", "drawio 页面内容超过限额");
  }
  // drawio 压缩页可能是 zlib 包装（unzlibSync）或裸 deflate（inflateSync），依次尝试
  let inflated: Uint8Array | null = null;
  try {
    inflated = unzlibSync(bytes);
  } catch {
    try {
      inflated = inflateSync(bytes);
    } catch {
      inflated = null;
    }
  }
  if (!inflated) {
    // 兼容 base64 包裹的明文 XML
    const plain = decodeText(bytes).replace(/^\uFEFF/, "").trim();
    if (plain.charAt(0) === "<") return plain;
    throw corrupt("无法解压 drawio 页面内容");
  }
  if (inflated.length > ctx.limits.maxXmlBytes) {
    throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", "drawio 页面解压后超过限额");
  }
  let xmlText = decodeText(inflated).replace(/^\uFEFF/, "").trim();
  if (xmlText.charAt(0) !== "<" && /%3c/i.test(xmlText)) {
    try {
      xmlText = decodeURIComponent(xmlText).trim();
    } catch {
      throw corrupt("drawio 页面内容的 URI 编码无法解码");
    }
  }
  return xmlText;
}

function findMxGraphModel(root: XmlElement): XmlElement | undefined {
  if (root.local === "mxGraphModel") return root;
  const all = collectByLocal(root, "mxGraphModel");
  return all.length > 0 ? all[0] : undefined;
}

function parseMxGraphModel(model: XmlElement, ctx: ParseContext, warn: WarnState): DiagramItem[] {
  const cells = collectByLocal(model, "mxCell");
  const vertices: Array<{ id: string; item: RectItem }> = [];
  let allZeroCoords = true;

  const warnLimit = (): void => {
    if (!warn.limit) {
      warn.limit = true;
      ctx.warn("diagram.limit", `图表元素超过 ${MAX_ITEMS} 个，已截断显示`);
    }
  };

  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    if (cell.attr("vertex") !== "1") continue;
    const geo = cell.find("mxGeometry");
    if (!geo) continue;
    if (vertices.length >= MAX_ITEMS) {
      warnLimit();
      break;
    }
    const x = numAttr(geo, "x", 0);
    const y = numAttr(geo, "y", 0);
    const w = Math.max(0, numAttr(geo, "width", 0));
    const h = Math.max(0, numAttr(geo, "height", 0));
    if (x !== 0 || y !== 0) allZeroCoords = false;
    const item: RectItem = { kind: "rect", x, y, w, h };
    const text = htmlToText(cell.attr("value") ?? "");
    if (text) item.text = text;
    const style = cell.attr("style") ?? "";
    const fill = sanitizeColor(extractStyleValue(style, "fillColor"));
    if (fill) item.fill = fill;
    const stroke = sanitizeColor(extractStyleValue(style, "strokeColor"));
    if (stroke) item.stroke = stroke;
    vertices.push({ id: cell.attr("id") ?? "", item });
  }

  // 所有节点坐标均为 0/缺失且多于一个节点：按 160×60 网格自动布局
  if (vertices.length > 1 && allZeroCoords) {
    const cols = Math.ceil(Math.sqrt(vertices.length));
    for (let i = 0; i < vertices.length; i++) {
      const item = vertices[i].item;
      item.x = (i % cols) * GRID_COL_STEP;
      item.y = Math.floor(i / cols) * GRID_ROW_STEP;
      if (item.w <= 0) item.w = 140;
      if (item.h <= 0) item.h = 40;
    }
    if (!warn.layout) {
      warn.layout = true;
      ctx.warn("diagram.layout", "节点缺少坐标信息，已按网格自动布局");
    }
  }

  const centers = new Map<string, { x: number; y: number }>();
  for (let i = 0; i < vertices.length; i++) {
    const v = vertices[i];
    if (v.id) {
      centers.set(v.id, { x: v.item.x + v.item.w / 2, y: v.item.y + v.item.h / 2 });
    }
  }

  const items: DiagramItem[] = [];
  for (let i = 0; i < vertices.length; i++) items.push(vertices[i].item);

  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    if (cell.attr("edge") !== "1") continue;
    if (items.length >= MAX_ITEMS) {
      warnLimit();
      break;
    }
    const sourceId = cell.attr("source") ?? "";
    const targetId = cell.attr("target") ?? "";
    const from = sourceId ? centers.get(sourceId) : undefined;
    const to = targetId ? centers.get(targetId) : undefined;
    if (!from || !to) {
      if (!warn.edge) {
        warn.edge = true;
        ctx.warn("diagram.edge", "部分连线缺少有效端点，已忽略");
      }
      continue;
    }
    const style = cell.attr("style") ?? "";
    const line: LineItem = {
      kind: "line",
      points: [from.x, from.y, to.x, to.y],
      arrow: true
    };
    const endArrow = extractStyleValue(style, "endArrow");
    if (endArrow === "none" || endArrow === "0") line.arrow = false;
    const color = sanitizeColor(extractStyleValue(style, "strokeColor"));
    if (color) line.color = color;
    items.push(line);
  }

  return items;
}

function parseDrawioText(text: string, ctx: ParseContext, warn: WarnState): DiagramDoc {
  const trimmed = text.replace(/^\uFEFF/, "").trim();
  if (!trimmed) throw corrupt("drawio 文件内容为空");
  const root = parseXmlSafe(trimmed, ctx);

  const pages: DiagramPage[] = [];
  let diagramEls: XmlElement[] = [];
  if (root.local === "mxfile") {
    diagramEls = root.findAll("diagram");
  } else if (root.local === "diagram") {
    diagramEls = [root];
  } else if (root.local === "mxGraphModel") {
    diagramEls = [];
  } else {
    // 未知根元素：尝试查找内嵌 mxGraphModel
    if (!findMxGraphModel(root)) throw corrupt("drawio 文件中未找到图表模型");
    diagramEls = [];
  }

  if (diagramEls.length === 0) {
    const model = findMxGraphModel(root);
    if (!model) throw corrupt("drawio 文件中未找到图表模型");
    pages.push({ name: `第 1 页`, items: parseMxGraphModel(model, ctx, warn) });
  } else {
    for (let i = 0; i < diagramEls.length; i++) {
      ctx.throwIfAborted();
      const diagram = diagramEls[i];
      const nameAttr = (diagram.attr("name") ?? "").trim();
      const name = nameAttr || `第 ${i + 1} 页`;
      const childModel = diagram.find("mxGraphModel");
      let items: DiagramItem[];
      if (childModel) {
        items = parseMxGraphModel(childModel, ctx, warn);
      } else {
        const payload = gatherText(diagram).trim();
        if (!payload) {
          items = [];
        } else if (payload.charAt(0) === "<") {
          const payloadRoot = parseXmlSafe(payload, ctx);
          const model = findMxGraphModel(payloadRoot);
          if (!model) throw corrupt("drawio 页面中未找到 mxGraphModel");
          items = parseMxGraphModel(model, ctx, warn);
        } else {
          const xmlText = decodeDrawioDiagram(payload, ctx);
          const payloadRoot = parseXmlSafe(xmlText, ctx);
          const model = findMxGraphModel(payloadRoot);
          if (!model) throw corrupt("drawio 页面中未找到 mxGraphModel");
          items = parseMxGraphModel(model, ctx, warn);
        }
      }
      pages.push({ name, items });
      ctx.progress(0.2 + (0.7 * (i + 1)) / diagramEls.length, "解析图表页面");
    }
  }

  return { format: "drawio", kind: "figure", pages };
}

// ---------------------------------------------------------------------------
// XMind
// ---------------------------------------------------------------------------

interface TopicNode {
  title: string;
  depth: number;
  x: number;
  y: number;
  children: TopicNode[];
}

interface TopicBudget {
  count: number;
  capped: boolean;
}

function capTopics(budget: TopicBudget, ctx: ParseContext, warn: WarnState): boolean {
  if (budget.count >= MAX_TOPIC_NODES) {
    budget.capped = true;
    if (!warn.limit) {
      warn.limit = true;
      ctx.warn("diagram.limit", `主题数量超过 ${MAX_TOPIC_NODES} 个，已截断显示`);
    }
    return false;
  }
  budget.count++;
  return true;
}

function readJsonTopic(
  raw: unknown,
  depth: number,
  budget: TopicBudget,
  seen: Set<unknown>,
  ctx: ParseContext,
  warn: WarnState
): TopicNode | null {
  if (depth > MAX_TREE_DEPTH) return null;
  if (!isRecord(raw)) return null;
  if (seen.has(raw)) return null;
  seen.add(raw);
  if (!capTopics(budget, ctx, warn)) return null;
  const title = typeof raw.title === "string" ? raw.title : "";
  const node: TopicNode = { title, depth, x: 0, y: 0, children: [] };
  const children = raw.children;
  if (isRecord(children) && Array.isArray(children.attached)) {
    const attached = children.attached as unknown[];
    for (let i = 0; i < attached.length; i++) {
      const child = readJsonTopic(attached[i], depth + 1, budget, seen, ctx, warn);
      if (child) node.children.push(child);
    }
  }
  return node;
}

function readXmlTopicTitle(el: XmlElement): string {
  const direct = el.attr("title");
  if (direct !== undefined) return direct;
  const local = el.attrLocal("title");
  if (local !== undefined) return local;
  const titleEl = el.find("title");
  return titleEl ? titleEl.text : "";
}

function readXmlTopic(
  el: XmlElement,
  depth: number,
  budget: TopicBudget,
  ctx: ParseContext,
  warn: WarnState
): TopicNode | null {
  if (depth > MAX_TREE_DEPTH) return null;
  if (!capTopics(budget, ctx, warn)) return null;
  const node: TopicNode = { title: readXmlTopicTitle(el), depth, x: 0, y: 0, children: [] };
  const childrenBlocks = el.findAll("children");
  for (let i = 0; i < childrenBlocks.length; i++) {
    const groups = childrenBlocks[i].findAll("topics");
    for (let j = 0; j < groups.length; j++) {
      const group = groups[j];
      const groupType = (group.attrLocal("type") ?? "").trim();
      if (groupType && groupType !== "attached") continue;
      const topicEls = group.findAll("topic");
      for (let k = 0; k < topicEls.length; k++) {
        const child = readXmlTopic(topicEls[k], depth + 1, budget, ctx, warn);
        if (child) node.children.push(child);
      }
    }
  }
  return node;
}

/** 横向树图布局并生成 rect + line 元素 */
function buildMindmapItems(root: TopicNode | null, ctx: ParseContext, warn: WarnState): DiagramItem[] {
  const items: DiagramItem[] = [];
  if (!root) return items;

  // 后序分配 y：叶子按出现顺序占一行，父节点取首末子节点中点
  let leafRow = 0;
  const layout = (node: TopicNode): number => {
    node.x = node.depth * X_STEP;
    if (node.children.length === 0) {
      node.y = leafRow * Y_STEP;
      leafRow++;
      return node.y;
    }
    let first = 0;
    let last = 0;
    for (let i = 0; i < node.children.length; i++) {
      const y = layout(node.children[i]);
      if (i === 0) first = y;
      last = y;
    }
    node.y = (first + last) / 2;
    return node.y;
  };
  layout(root);

  let truncated = false;
  const push = (item: DiagramItem): boolean => {
    if (items.length >= MAX_ITEMS) {
      truncated = true;
      return false;
    }
    items.push(item);
    return true;
  };
  const emit = (node: TopicNode): void => {
    if (!push({ kind: "rect", x: node.x, y: node.y, w: TOPIC_W, h: TOPIC_H, text: node.title })) return;
    for (let i = 0; i < node.children.length; i++) {
      const child = node.children[i];
      push({
        kind: "line",
        points: [node.x + TOPIC_W, node.y + TOPIC_H / 2, child.x, child.y + TOPIC_H / 2],
        arrow: false
      });
    }
    for (let i = 0; i < node.children.length; i++) emit(node.children[i]);
  };
  emit(root);

  if (truncated && !warn.limit) {
    warn.limit = true;
    ctx.warn("diagram.limit", `图表元素超过 ${MAX_ITEMS} 个，已截断显示`);
  }
  return items;
}

function buildXmindJson(parsed: unknown, ctx: ParseContext, warn: WarnState): DiagramDoc {
  let sheets: unknown[] | null = null;
  if (Array.isArray(parsed)) {
    sheets = parsed;
  } else if (isRecord(parsed) && Array.isArray(parsed.sheets)) {
    sheets = parsed.sheets as unknown[];
  }
  if (!sheets) throw corrupt("XMind content.json 结构无法识别");
  if (sheets.length === 0) throw corrupt("XMind 文件不包含任何工作表");

  const pages: DiagramPage[] = [];
  const budget: TopicBudget = { count: 0, capped: false };
  for (let i = 0; i < sheets.length; i++) {
    ctx.throwIfAborted();
    const rawSheet = sheets[i];
    const sheet = isRecord(rawSheet) ? rawSheet : {};
    const title = typeof sheet.title === "string" ? sheet.title.trim() : "";
    const name = title || `第 ${i + 1} 页`;
    const seen = new Set<unknown>();
    const root = readJsonTopic(sheet.rootTopic, 0, budget, seen, ctx, warn);
    const items = buildMindmapItems(root, ctx, warn);
    pages.push({ name, items });
    ctx.progress(0.2 + (0.7 * (i + 1)) / sheets.length, "解析思维导图");
  }
  return { format: "xmind", kind: "mindmap", pages };
}

function buildXmindXml(xmlText: string, ctx: ParseContext, warn: WarnState): DiagramDoc {
  const root = parseXmlSafe(xmlText, ctx);
  const sheets = collectByLocal(root, "sheet");
  if (sheets.length === 0) throw corrupt("XMind content.xml 中未找到工作表");

  const pages: DiagramPage[] = [];
  const budget: TopicBudget = { count: 0, capped: false };
  for (let i = 0; i < sheets.length; i++) {
    ctx.throwIfAborted();
    const sheet = sheets[i];
    let title = (sheet.attrLocal("title") ?? "").trim();
    if (!title) {
      const titleEl = sheet.find("title");
      title = titleEl ? titleEl.text.trim() : "";
    }
    const name = title || `第 ${i + 1} 页`;
    let topicEl = sheet.find("topic");
    if (!topicEl) {
      const topics = collectByLocal(sheet, "topic");
      topicEl = topics.length > 0 ? topics[0] : undefined;
    }
    const tree = topicEl ? readXmlTopic(topicEl, 0, budget, ctx, warn) : null;
    const items = buildMindmapItems(tree, ctx, warn);
    pages.push({ name, items });
    ctx.progress(0.2 + (0.7 * (i + 1)) / sheets.length, "解析思维导图");
  }
  return { format: "xmind", kind: "mindmap", pages };
}

function parseXmindZip(zip: ZipArchive, ctx: ParseContext, warn: WarnState): DiagramDoc {
  if (zip.has("content.json")) {
    const raw = zip.text("content.json");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw corrupt("XMind content.json 不是有效的 JSON");
    }
    return buildXmindJson(parsed, ctx, warn);
  }
  if (zip.has("content.xml")) {
    const raw = zip.text("content.xml");
    return buildXmindXml(raw, ctx, warn);
  }
  throw corrupt("XMind 压缩包中缺少 content.json / content.xml");
}

// ---------------------------------------------------------------------------
// Excalidraw
// ---------------------------------------------------------------------------

function parseExcalidrawText(text: string, ctx: ParseContext, warn: WarnState): DiagramDoc {
  const trimmed = text.replace(/^\uFEFF/, "").trim();
  if (!trimmed) throw corrupt("Excalidraw 文件内容为空");
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw corrupt("Excalidraw 文件不是有效的 JSON");
  }
  if (!isRecord(parsed)) throw corrupt("Excalidraw 文件结构无法识别");
  if (parsed.type !== "excalidraw") throw corrupt("不是有效的 Excalidraw 文件");
  if (!Array.isArray(parsed.elements)) throw corrupt("Excalidraw 文件缺少 elements 数组");

  const elements = parsed.elements as unknown[];
  const items: DiagramItem[] = [];
  let truncated = false;

  for (let i = 0; i < elements.length; i++) {
    if (items.length >= MAX_ITEMS) {
      truncated = true;
      break;
    }
    const raw = elements[i];
    if (!isRecord(raw)) continue;
    if (raw.deleted === true || raw.isDeleted === true) continue;
    const type = typeof raw.type === "string" ? raw.type : "";
    const x = finiteNum(raw.x, 0);
    const y = finiteNum(raw.y, 0);
    const stroke = sanitizeColor(typeof raw.strokeColor === "string" ? raw.strokeColor : undefined);

    if (type === "rectangle" || type === "ellipse") {
      const w = Math.max(0, finiteNum(raw.width, 0));
      const h = Math.max(0, finiteNum(raw.height, 0));
      const fill = sanitizeColor(typeof raw.backgroundColor === "string" ? raw.backgroundColor : undefined);
      const item: RectItem = { kind: "rect", x, y, w, h };
      if (fill) item.fill = fill;
      if (stroke) item.stroke = stroke;
      items.push(item);
      if (type === "ellipse" && !warn.ellipse) {
        warn.ellipse = true;
        ctx.warn("diagram.ellipse", "椭圆已按外接矩形近似绘制");
      }
      continue;
    }

    if (type === "text") {
      const rawText = typeof raw.text === "string" ? raw.text : "";
      if (!rawText.trim()) continue;
      const rawSize = finiteNum(raw.fontSize, 20);
      const fontSize = rawSize > 0 ? rawSize : 20;
      const lines = rawText.split(/\r\n|\r|\n/);
      let maxLen = 1;
      for (let li = 0; li < lines.length; li++) {
        if (lines[li].length > maxLen) maxLen = lines[li].length;
      }
      const item: TextItem = {
        kind: "text",
        x,
        y,
        w: Math.round(fontSize * maxLen * 0.6),
        h: Math.round(fontSize * 1.4 * lines.length),
        text: rawText,
        size: fontSize
      };
      if (stroke) item.color = stroke;
      items.push(item);
      continue;
    }

    if (type === "line" || type === "arrow") {
      const rawPoints = Array.isArray(raw.points) ? (raw.points as unknown[]) : [];
      const points: number[] = [];
      let pending: number | null = null;
      for (let pi = 0; pi < rawPoints.length; pi++) {
        const entry = rawPoints[pi];
        if (Array.isArray(entry) && entry.length >= 2) {
          if (pending !== null) {
            pending = null;
          }
          points.push(x + finiteNum(entry[0], 0), y + finiteNum(entry[1], 0));
        } else {
          const n = finiteNum(entry, NaN);
          if (!Number.isFinite(n)) continue;
          if (pending === null) {
            pending = n;
          } else {
            points.push(x + pending, y + n);
            pending = null;
          }
        }
      }
      if (points.length < 4) continue;
      const item: LineItem = { kind: "line", points, arrow: type === "arrow" };
      if (stroke) item.color = stroke;
      items.push(item);
      continue;
    }
    // 其他元素类型（frame / freedraw / image / diamond 等）忽略
  }

  if (truncated && !warn.limit) {
    warn.limit = true;
    ctx.warn("diagram.limit", `图表元素超过 ${MAX_ITEMS} 个，已截断显示`);
  }
  return { format: "excalidraw", kind: "figure", pages: [{ name: "第 1 页", items }] };
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

function wrapUnexpected(err: unknown, message: string): never {
  if (err instanceof OpenLoomFileViewerError) throw err;
  throw corrupt(message);
}

/**
 * 解析图表文件为统一模型（在 Worker 中执行，纯数据处理，不触碰 DOM）。
 * 损坏或无法识别的输入抛出 CORRUPT。
 */
export function parseDiagram(buf: ArrayBuffer | Uint8Array, ctx: ParseContext): DiagramDoc {
  ctx.throwIfAborted();
  const data = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (!ctx.zip && data.length === 0) throw corrupt("图表文件为空");
  const warn = createWarnState();
  ctx.progress(0.05, "识别图表格式");

  const formatHint = (ctx.format ?? "").toLowerCase();

  // XMind：ZIP 容器（稀疏模式由宿主提供已读目录的 ctx.zip，不含整包字节）
  if (ctx.zip || isZipMagic(data)) {
    let zip: ZipArchive;
    if (ctx.zip) {
      zip = ctx.zip;
    } else {
      try {
        zip = new ZipArchive(data, ctx.limits);
      } catch (err) {
        wrapUnexpected(err, "无法解析图表压缩包");
      }
    }
    if (zip.has("content.json") || zip.has("content.xml")) {
      const doc = parseXmindZip(zip, ctx, warn);
      ctx.progress(1, "完成");
      return doc;
    }
    if (XMIND_EXTENSIONS.indexOf(formatHint) >= 0) {
      throw corrupt("XMind 压缩包中缺少 content.json / content.xml");
    }
    throw corrupt("无法识别的图表压缩包");
  }

  const head = decodeText(data.subarray(0, Math.min(data.length, 4096)));
  const looksDrawio = /<mxfile[\s/>]/i.test(head) || /<mxGraphModel[\s/>]/i.test(head);
  const looksExcalidraw = head.indexOf('"excalidraw"') >= 0;
  const looksBpmn = looksLikeBpmn(head);

  let doc: DiagramDoc;
  if (looksDrawio || formatHint === "drawio" || formatHint === "dio") {
    if (data.length > ctx.limits.maxXmlBytes) {
      throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", "图表文件超过解析限额");
    }
    doc = parseDrawioText(decodeText(data), ctx, warn);
  } else if (looksBpmn || formatHint === "bpmn") {
    if (data.length > ctx.limits.maxXmlBytes) {
      throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", "工作流图文件超过解析限额");
    }
    doc = parseBpmnText(decodeText(data), ctx, warn);
  } else if (looksExcalidraw || formatHint === "excalidraw") {
    if (data.length > ctx.limits.maxTextBytes) {
      throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", "图表文件超过解析限额");
    }
    doc = parseExcalidrawText(decodeText(data), ctx, warn);
  } else if (XMIND_EXTENSIONS.indexOf(formatHint) >= 0) {
    throw corrupt("XMind 文件应为 ZIP 容器");
  } else {
    throw corrupt("无法识别的图表文件");
  }

  ctx.throwIfAborted();
  ctx.progress(1, "完成");
  return doc;
}
