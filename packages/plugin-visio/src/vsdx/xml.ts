/** VSDX 容器与 XML 读取辅助（无 DOM，Worker 可用） */
import { decodeText, parseXml, type XmlElement, type ZipArchive } from "@open-loom.com/fileviewer-core";

export function normalizePartPath(p: string): string {
  const parts = p.replace(/\\/g, "/").split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      out.pop();
      continue;
    }
    out.push(part);
  }
  return out.join("/");
}

/** 解析相对某部件（如 visio/pages/pages.xml）的目标路径；basePart 为空表示包根 */
export function resolveTarget(basePart: string, target: string): string {
  const t = target.replace(/\\/g, "/");
  if (t.startsWith("/")) return normalizePartPath(t);
  const idx = basePart.lastIndexOf("/");
  const dir = idx >= 0 ? basePart.slice(0, idx) : "";
  return normalizePartPath((dir ? dir + "/" : "") + t);
}

export function relsPathFor(part: string): string {
  const idx = part.lastIndexOf("/");
  const dir = idx >= 0 ? part.slice(0, idx + 1) : "";
  const file = idx >= 0 ? part.slice(idx + 1) : part;
  return `${dir}_rels/${file}.rels`;
}

export interface Relationship {
  id: string;
  type: string;
  target: string;
  targetMode?: string;
}

/** 在 ZIP 中按大小写不敏感方式查找条目 */
export function findZipEntry(zip: ZipArchive, part: string): string | undefined {
  const lower = part.replace(/\\/g, "/").toLowerCase();
  const names = zip.names();
  for (const n of names) {
    if (n.replace(/\\/g, "/").toLowerCase() === lower) return n;
  }
  return undefined;
}

export function zipHas(zip: ZipArchive, part: string): boolean {
  return findZipEntry(zip, part) !== undefined;
}

export function readZipBytes(zip: ZipArchive, part: string): Uint8Array | undefined {
  const entry = findZipEntry(zip, part);
  if (!entry) return undefined;
  return zip.read(entry);
}

export function readZipText(zip: ZipArchive, part: string): string | undefined {
  const bytes = readZipBytes(zip, part);
  if (!bytes) return undefined;
  return decodeText(bytes).replace(/^\uFEFF/, "");
}

export function parseRelsText(xmlText: string, sourcePart: string): Relationship[] {
  const out: Relationship[] = [];
  try {
    const root = parseXml(new TextEncoder().encode(xmlText));
    const rels = root.findAll("Relationship");
    for (const rel of rels) {
      const id = rel.attr("Id");
      const type = rel.attr("Type") ?? "";
      const target = rel.attr("Target");
      if (!id || !target) continue;
      const targetMode = rel.attr("TargetMode");
      out.push({
        id,
        type,
        target: targetMode === "External" ? target : resolveTarget(sourcePart, target),
        targetMode
      });
    }
  } catch {
    /* 关系文件损坏时返回空 */
  }
  return out;
}

export function readRels(
  zip: ZipArchive,
  part: string,
  limits?: { maxXmlDepth?: number; maxXmlBytes?: number }
): Map<string, Relationship> {
  const map = new Map<string, Relationship>();
  const text = readZipText(zip, relsPathFor(part));
  if (!text) return map;
  try {
    const root = parseXml(new TextEncoder().encode(text), {
      maxDepth: limits?.maxXmlDepth,
      maxBytes: limits?.maxXmlBytes
    });
    for (const rel of root.findAll("Relationship")) {
      const id = rel.attr("Id");
      const target = rel.attr("Target");
      if (!id || !target) continue;
      const targetMode = rel.attr("TargetMode");
      map.set(id, {
        id,
        type: rel.attr("Type") ?? "",
        target: targetMode === "External" ? target : resolveTarget(part, target),
        targetMode
      });
    }
  } catch {
    /* ignore */
  }
  return map;
}

export function relsByType(rels: Map<string, Relationship>, suffix: string): Relationship | undefined {
  const lower = suffix.toLowerCase();
  for (const rel of rels.values()) {
    if (rel.type.toLowerCase().endsWith(lower)) return rel;
  }
  return undefined;
}

/** 读取并解析 XML 文件 */
export function readXmlPart(
  zip: ZipArchive,
  part: string,
  limits: { maxXmlDepth: number; maxXmlBytes: number }
): XmlElement | undefined {
  const text = readZipText(zip, part);
  if (!text) return undefined;
  return parseXml(new TextEncoder().encode(text), {
    maxDepth: limits.maxXmlDepth,
    maxBytes: limits.maxXmlBytes
  });
}

function decodeEntitiesLite(s: string): string {
  if (s.indexOf("&") < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, ent: string) => {
    if (ent.charCodeAt(0) === 35) {
      const code = ent.charCodeAt(1) === 120 ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      if (!isFinite(code) || code < 0 || code > 0x10ffff) return "\uFFFD";
      try {
        return String.fromCodePoint(code);
      } catch {
        return "\uFFFD";
      }
    }
    switch (ent) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      default:
        return whole;
    }
  });
}

function attrFromTag(attrs: string, name: string): string | undefined {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
  const m = re.exec(attrs);
  if (!m) return undefined;
  return decodeEntitiesLite(m[1] ?? m[2] ?? "");
}

/**
 * 从页面/母版 XML 原文中按形状提取 <Text> 原始内容（保留 cp / pp 标记顺序）。
 * 返回 Map<形状 ID, Text 内部原始 XML 文本>。
 */
export function extractShapeTexts(xml: string): Map<string, string> {
  const out = new Map<string, string>();
  const stack: string[] = [];
  const tagRe = /<(\/?)([A-Za-z_][\w:.-]*)([^<>]*?)(\/?)>/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(xml))) {
    const closing = m[1] === "/";
    const name = m[2];
    const local = name.indexOf(":") >= 0 ? name.slice(name.indexOf(":") + 1) : name;
    const attrs = m[3] ?? "";
    const selfClosing = m[4] === "/";
    if (local === "Shape") {
      if (closing) {
        stack.pop();
      } else if (!selfClosing) {
        const id = attrFromTag(attrs, "ID");
        stack.push(id ?? "");
      }
      continue;
    }
    if (local === "Text" && !closing && !selfClosing) {
      const start = tagRe.lastIndex;
      const endIdx = xml.indexOf("</", start);
      if (endIdx < 0) break;
      // 找到对应的 </Text...>（允许前缀）
      const closeRe = /<\/(?:[A-Za-z_][\w.-]*:)?Text\s*>/g;
      closeRe.lastIndex = start;
      const cm = closeRe.exec(xml);
      if (!cm) break;
      const content = xml.slice(start, cm.index);
      const owner = stack.length > 0 ? stack[stack.length - 1] : "";
      if (owner) {
        const prev = out.get(owner);
        out.set(owner, prev ? prev + content : content);
      }
      tagRe.lastIndex = cm.index + cm[0].length;
    }
  }
  return out;
}

export { decodeEntitiesLite };
