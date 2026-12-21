import { OpenLoomFileViewerError } from "../errors";
import { DEFAULT_LIMITS } from "../options";

export interface XmlElement {
  /** 带前缀的限定名（原文），如 w:p */
  name: string;
  /** 去掉前缀的本地名，如 p */
  local: string;
  /** 命名空间前缀，如 w；无前缀为空串 */
  prefix: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  /** 仅本元素的直接文本（已做实体解码） */
  text: string;
  /** 按本地名查找第一个直接子元素 */
  find(local: string): XmlElement | undefined;
  /** 按带前缀的限定名查找第一个直接子元素 */
  findName(name: string): XmlElement | undefined;
  /** 按本地名查找所有直接子元素 */
  findAll(local: string): XmlElement[];
  /** 按属性原名取属性值，如 "r:id" / "w:val" / "val" */
  attr(name: string, fallback?: string): string | undefined;
  /** 按属性本地名取属性值（不区分前缀），如 "val" 可匹配 w:val */
  attrLocal(local: string, fallback?: string): string | undefined;
  /** 按本地名链式向下查找，如 path("pPr", "spacing") */
  path(...locals: string[]): XmlElement | undefined;
}

export interface XmlParseOptions {
  maxDepth?: number;
  maxBytes?: number;
}

const elementProto = {
  find(this: XmlElement, local: string): XmlElement | undefined {
    for (const c of this.children) if (c.local === local) return c;
    return undefined;
  },
  findName(this: XmlElement, name: string): XmlElement | undefined {
    for (const c of this.children) if (c.name === name) return c;
    return undefined;
  },
  findAll(this: XmlElement, local: string): XmlElement[] {
    const out: XmlElement[] = [];
    for (const c of this.children) if (c.local === local) out.push(c);
    return out;
  },
  attr(this: XmlElement, name: string, fallback?: string): string | undefined {
    const v = this.attrs[name];
    return v === undefined ? fallback : v;
  },
  attrLocal(this: XmlElement, local: string, fallback?: string): string | undefined {
    const direct = this.attrs[local];
    if (direct !== undefined) return direct;
    for (const key in this.attrs) {
      const idx = key.indexOf(":");
      if ((idx >= 0 ? key.slice(idx + 1) : key) === local) return this.attrs[key];
    }
    return fallback;
  },
  path(this: XmlElement, ...locals: string[]): XmlElement | undefined {
    let cur: XmlElement | undefined = this;
    for (const local of locals) {
      cur = cur?.find(local);
      if (!cur) return undefined;
    }
    return cur;
  }
};

function createElement(name: string, attrs: Record<string, string>): XmlElement {
  const idx = name.indexOf(":");
  const el: XmlElement = Object.create(elementProto);
  el.name = name;
  el.prefix = idx >= 0 ? name.slice(0, idx) : "";
  el.local = idx >= 0 ? name.slice(idx + 1) : name;
  el.attrs = attrs;
  el.children = [];
  el.text = "";
  return el;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'"
};

export function decodeXmlEntities(s: string): string {
  if (s.indexOf("&") < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, ent: string) => {
    if (ent.charCodeAt(0) === 35 /* # */) {
      const code = ent.charCodeAt(1) === 120 /* x */ ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return "\uFFFD";
      try {
        return String.fromCodePoint(code);
      } catch {
        return "\uFFFD";
      }
    }
    const named = NAMED_ENTITIES[ent];
    return named !== undefined ? named : whole;
  });
}

/** 解码 XML 字节：识别 UTF-8 / UTF-16LE / UTF-16BE 的 BOM，缺省 UTF-8 */
export function decodeText(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  return new TextDecoder("utf-8").decode(bytes);
}

function corrupt(message: string): OpenLoomFileViewerError {
  return new OpenLoomFileViewerError("CORRUPT", `XML 解析失败：${message}`);
}

/**
 * 轻量 XML 解析器：支持元素/属性/文本/CDATA/注释/XML 声明，跳过 DOCTYPE；
 * 不做 DTD 与外部实体解析（天然防 XXE）；带深度与体积上限；Worker 内可用，不依赖 DOMParser。
 */
export function parseXml(input: string | Uint8Array, opts: XmlParseOptions = {}): XmlElement {
  const maxDepth = opts.maxDepth ?? DEFAULT_LIMITS.maxXmlDepth;
  const maxBytes = opts.maxBytes ?? DEFAULT_LIMITS.maxXmlBytes;
  let src: string;
  if (typeof input === "string") {
    if (input.length > maxBytes) throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", `XML 体积超过上限（${maxBytes}）`);
    src = input;
  } else {
    if (input.byteLength > maxBytes) throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", `XML 体积超过上限（${maxBytes}）`);
    src = decodeText(input);
  }
  const len = src.length;
  let i = src.charCodeAt(0) === 0xfeff ? 1 : 0;
  const stack: XmlElement[] = [];
  let root: XmlElement | null = null;

  while (i < len) {
    const lt = src.indexOf("<", i);
    if (lt < 0) break;
    if (lt > i) {
      const cur = stack.length ? stack[stack.length - 1] : null;
      if (cur) {
        const raw = src.slice(i, lt);
        cur.text += raw.indexOf("&") >= 0 ? decodeXmlEntities(raw) : raw;
      }
    }
    i = lt;
    const next = src.charCodeAt(i + 1);

    if (next === 0x2f /* / */) {
      const gt = src.indexOf(">", i + 2);
      if (gt < 0) throw corrupt("结束标签未闭合");
      const name = src.slice(i + 2, gt).trim();
      const top = stack.pop();
      if (!top) throw corrupt(`多余的结束标签 </${name}>`);
      if (top.name !== name) throw corrupt(`标签不匹配：<${top.name}> 与 </${name}>`);
      i = gt + 1;
      continue;
    }
    if (next === 0x21 /* ! */) {
      if (src.startsWith("<!--", i)) {
        const end = src.indexOf("-->", i + 4);
        if (end < 0) throw corrupt("注释未闭合");
        i = end + 3;
      } else if (src.startsWith("<![CDATA[", i)) {
        const end = src.indexOf("]]>", i + 9);
        if (end < 0) throw corrupt("CDATA 未闭合");
        const cur = stack.length ? stack[stack.length - 1] : null;
        if (cur) cur.text += src.slice(i + 9, end);
        i = end + 3;
      } else {
        // DOCTYPE 等声明：跳过（不解析 DTD，杜绝实体展开）
        const end = src.indexOf(">", i + 2);
        if (end < 0) throw corrupt("声明未闭合");
        i = end + 1;
      }
      continue;
    }
    if (next === 0x3f /* ? */) {
      const end = src.indexOf("?>", i + 2);
      if (end < 0) throw corrupt("处理指令未闭合");
      i = end + 2;
      continue;
    }

    // 开始标签
    i++;
    let nameEnd = i;
    while (nameEnd < len) {
      const c = src.charCodeAt(nameEnd);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x2f || c === 0x3e) break;
      nameEnd++;
    }
    if (nameEnd === i) throw corrupt("标签名为空");
    const name = src.slice(i, nameEnd);
    i = nameEnd;
    const attrs: Record<string, string> = {};
    let selfClosing = false;

    while (i < len) {
      let c = src.charCodeAt(i);
      while (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) {
        i++;
        c = src.charCodeAt(i);
      }
      if (i >= len) throw corrupt(`标签 <${name}> 未闭合`);
      if (c === 0x3e /* > */) {
        i++;
        break;
      }
      if (c === 0x2f /* / */) {
        if (src.charCodeAt(i + 1) === 0x3e) {
          selfClosing = true;
          i += 2;
          break;
        }
        throw corrupt(`标签 <${name}> 中出现非法字符 /`);
      }
      let an = i;
      while (an < len) {
        const ch = src.charCodeAt(an);
        if (ch === 0x3d || ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d || ch === 0x2f || ch === 0x3e) break;
        an++;
      }
      if (an === i) throw corrupt(`标签 <${name}> 属性名为空`);
      const attrName = src.slice(i, an);
      i = an;
      let ch = src.charCodeAt(i);
      while (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        i++;
        ch = src.charCodeAt(i);
      }
      if (src.charCodeAt(i) !== 0x3d /* = */) {
        attrs[attrName] = "";
        continue;
      }
      i++;
      ch = src.charCodeAt(i);
      while (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        i++;
        ch = src.charCodeAt(i);
      }
      const quote = src.charCodeAt(i);
      if (quote !== 0x22 && quote !== 0x27) throw corrupt(`属性 ${attrName} 缺少引号`);
      const qEnd = src.indexOf(quote === 0x22 ? '"' : "'", i + 1);
      if (qEnd < 0) throw corrupt(`属性 ${attrName} 未闭合`);
      let value = src.slice(i + 1, qEnd);
      if (value.indexOf("&") >= 0) value = decodeXmlEntities(value);
      attrs[attrName] = value;
      i = qEnd + 1;
    }

    const el = createElement(name, attrs);
    if (stack.length > 0) {
      stack[stack.length - 1].children.push(el);
    } else {
      if (root) throw corrupt("存在多个根元素");
      root = el;
    }
    if (!selfClosing) {
      stack.push(el);
      if (stack.length > maxDepth) {
        throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", `XML 嵌套深度超过上限（${maxDepth}）`);
      }
    }
  }

  if (stack.length > 0) throw corrupt(`标签 <${stack[stack.length - 1].name}> 未闭合`);
  if (!root) throw corrupt("没有根元素");
  return root;
}
