/**
 * XPS / OpenXPS 插件：内容嗅探与文档解析（OPC/ZIP → 关系与固定文档树 → FixedPage 路径/文本图元）。
 * 解析在 Worker 中执行，只使用纯 JS 与 core 的 ZipArchive/parseXml，绝不触碰 DOM/window/document。
 */
import {
  OpenLoomFileViewerError,
  ZipArchive,
  identityMatrix,
  isZipMagic,
  multiplyMatrix,
  parseXml,
  transformPath,
  transformPoint,
  type DetectHint,
  type Matrix,
  type ParseContext,
  type PathCmd,
  type XmlElement
} from "@open-loom.com/fileviewer-core";
import type { XpsDoc, XpsFormat, XpsGlyphsItem, XpsPage, XpsPathItem } from "./model";

/** 扩展名别名表：键为小写扩展名（不带点） */
const EXT_MAP: Record<string, XpsFormat> = {
  xps: "xps",
  oxps: "oxps"
};

export const XPS_EXTENSIONS = Object.keys(EXT_MAP);
/** 插件的 formats 来源：必须覆盖全部别名扩展名 */
export const PLUGIN_FORMATS = XPS_EXTENSIONS;

const DEFAULT_PAGE_WIDTH = 816;
const DEFAULT_PAGE_HEIGHT = 1056;
const MAX_PAGES = 500;
const MAX_ITEMS_PER_PAGE = 5000;
const MAX_PAGE_VISITS = 20000;
const MAX_ELEMENT_DEPTH = 64;
const MAX_PATH_CMDS = 20000;

/* ───────────────────────── 路径 mini-language 解析 ───────────────────────── */

const PATH_LETTERS = "MmZzLlHhVvCcSsQqTtAaFf";

function isPathLetter(ch: string): boolean {
  return ch.length === 1 && PATH_LETTERS.indexOf(ch) >= 0;
}

/** 端点参数化椭圆弧 → 三次贝塞尔指令（标准 SVG/WPF 弧转换；半径非法时退化为直线） */
function arcToCmds(
  x1: number,
  y1: number,
  rxIn: number,
  ryIn: number,
  angleDeg: number,
  largeArc: boolean,
  sweep: boolean,
  x2: number,
  y2: number
): PathCmd[] {
  if (x1 === x2 && y1 === y2) return [];
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (!(rx > 0) || !(ry > 0)) return [{ c: "L", x: x2, y: y2 }];
  const phi = (angleDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const dx2 = (x1 - x2) / 2;
  const dy2 = (y1 - y2) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const sl = Math.sqrt(lambda);
    rx *= sl;
    ry *= sl;
  }
  const rxSq = rx * rx;
  const rySq = ry * ry;
  const x1pSq = x1p * x1p;
  const y1pSq = y1p * y1p;
  const denom = rxSq * y1pSq + rySq * x1pSq;
  let coef = 0;
  if (denom > 0) {
    const num = rxSq * rySq - rxSq * y1pSq - rySq * x1pSq;
    coef = Math.sqrt(Math.max(0, num / denom));
    if (largeArc === sweep) coef = -coef;
  }
  const cxp = (coef * (rx * y1p)) / ry;
  const cyp = (coef * (-ry * x1p)) / rx;
  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;
  const ux = (x1p - cxp) / rx;
  const uy = (y1p - cyp) / ry;
  const vx = (-x1p - cxp) / rx;
  const vy = (-y1p - cyp) / ry;
  const angleBetween = (ax: number, ay: number, bx: number, by: number): number => {
    const dot = ax * bx + ay * by;
    const len = Math.sqrt((ax * ax + ay * ay) * (bx * bx + by * by));
    let ang = Math.acos(Math.max(-1, Math.min(1, len > 0 ? dot / len : 1)));
    if (ax * by - ay * bx < 0) ang = -ang;
    return ang;
  };
  const theta1 = angleBetween(1, 0, ux, uy);
  let dTheta = angleBetween(ux, uy, vx, vy);
  if (!sweep && dTheta > 0) dTheta -= Math.PI * 2;
  else if (sweep && dTheta < 0) dTheta += Math.PI * 2;
  const segments = Math.max(1, Math.ceil(Math.abs(dTheta) / (Math.PI / 2) - 1e-12));
  const delta = dTheta / segments;
  const k = (4 / 3) * Math.tan(delta / 4);
  const mapX = (px: number, py: number): number => cx + cosPhi * rx * px - sinPhi * ry * py;
  const mapY = (px: number, py: number): number => cy + sinPhi * rx * px + cosPhi * ry * py;
  const out: PathCmd[] = [];
  for (let i = 0; i < segments; i++) {
    const t1 = theta1 + i * delta;
    const t2 = t1 + delta;
    const cos1 = Math.cos(t1);
    const sin1 = Math.sin(t1);
    const cos2 = Math.cos(t2);
    const sin2 = Math.sin(t2);
    const q1x = cos1 - k * sin1;
    const q1y = sin1 + k * cos1;
    const q2x = cos2 + k * sin2;
    const q2y = sin2 - k * cos2;
    const last = i === segments - 1;
    out.push({
      c: "C",
      x1: mapX(q1x, q1y),
      y1: mapY(q1x, q1y),
      x2: mapX(q2x, q2y),
      y2: mapY(q2x, q2y),
      x: last ? x2 : mapX(cos2, sin2),
      y: last ? y2 : mapY(cos2, sin2)
    });
  }
  return out;
}

/**
 * 解析 WPF/XPS 路径 mini-language（F0/F1、M/m、L/l、H/h、V/v、C/c、S/s、Q/q、T/t、A/a、Z/z）。
 * 返回 core PathCmd（仅 M/L/C/Q/Z）；语法不合法返回 null。
 */
export function parsePathData(data: string): PathCmd[] | null {
  if (typeof data !== "string" || data.length === 0) return null;
  const src = data;
  const len = src.length;
  let pos = 0;

  const skipSep = (): void => {
    while (pos < len) {
      const c = src.charCodeAt(pos);
      if (c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 44) pos++;
      else break;
    }
  };

  const readNumber = (): number | null => {
    skipSep();
    if (pos >= len) return null;
    const start = pos;
    let c = src.charCodeAt(pos);
    if (c === 43 || c === 45) {
      pos++;
      c = src.charCodeAt(pos);
    }
    let digits = 0;
    while (pos < len) {
      c = src.charCodeAt(pos);
      if (c < 48 || c > 57) break;
      pos++;
      digits++;
    }
    if (pos < len && src.charCodeAt(pos) === 46) {
      pos++;
      while (pos < len) {
        c = src.charCodeAt(pos);
        if (c < 48 || c > 57) break;
        pos++;
        digits++;
      }
    }
    if (digits === 0) {
      pos = start;
      return null;
    }
    if (pos < len) {
      c = src.charCodeAt(pos);
      if (c === 101 || c === 69) {
        const save = pos;
        pos++;
        if (pos < len) {
          c = src.charCodeAt(pos);
          if (c === 43 || c === 45) pos++;
        }
        let expDigits = 0;
        while (pos < len) {
          c = src.charCodeAt(pos);
          if (c < 48 || c > 57) break;
          pos++;
          expDigits++;
        }
        if (expDigits === 0) pos = save;
      }
    }
    const n = parseFloat(src.slice(start, pos));
    if (!isFinite(n)) {
      pos = start;
      return null;
    }
    return n;
  };

  const readFlag = (): number | null => {
    skipSep();
    if (pos >= len) return null;
    const c = src.charCodeAt(pos);
    if (c === 48) {
      pos++;
      return 0;
    }
    if (c === 49) {
      pos++;
      return 1;
    }
    return null;
  };

  const cmds: PathCmd[] = [];
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let prevOp = "";
  let lastCtrlX = 0;
  let lastCtrlY = 0;

  while (true) {
    skipSep();
    if (pos >= len) break;
    const letter = src.charAt(pos);
    if (!isPathLetter(letter)) return null;
    pos++;
    const op = letter.toUpperCase();
    const rel = letter !== op;

    if (op === "Z") {
      cmds.push({ c: "Z" });
      cx = sx;
      cy = sy;
      prevOp = "Z";
      continue;
    }
    if (op === "F") {
      const flag = readFlag();
      if (flag === null) return null;
      prevOp = "F";
      continue;
    }

    let any = false;
    if (op === "M" || op === "L") {
      while (true) {
        const x = readNumber();
        if (x === null) {
          if (!any) return null;
          break;
        }
        const y = readNumber();
        if (y === null) return null;
        const nx = rel ? cx + x : x;
        const ny = rel ? cy + y : y;
        if (op === "M" && !any) {
          cmds.push({ c: "M", x: nx, y: ny });
          sx = nx;
          sy = ny;
          prevOp = "M";
        } else {
          cmds.push({ c: "L", x: nx, y: ny });
          prevOp = "L";
        }
        cx = nx;
        cy = ny;
        any = true;
        if (cmds.length > MAX_PATH_CMDS) return null;
      }
    } else if (op === "H") {
      while (true) {
        const x = readNumber();
        if (x === null) {
          if (!any) return null;
          break;
        }
        const nx = rel ? cx + x : x;
        cmds.push({ c: "L", x: nx, y: cy });
        cx = nx;
        any = true;
        prevOp = "H";
        if (cmds.length > MAX_PATH_CMDS) return null;
      }
    } else if (op === "V") {
      while (true) {
        const y = readNumber();
        if (y === null) {
          if (!any) return null;
          break;
        }
        const ny = rel ? cy + y : y;
        cmds.push({ c: "L", x: cx, y: ny });
        cy = ny;
        any = true;
        prevOp = "V";
        if (cmds.length > MAX_PATH_CMDS) return null;
      }
    } else if (op === "C") {
      while (true) {
        const x1 = readNumber();
        if (x1 === null) {
          if (!any) return null;
          break;
        }
        const y1 = readNumber();
        if (y1 === null) return null;
        const x2 = readNumber();
        if (x2 === null) return null;
        const y2 = readNumber();
        if (y2 === null) return null;
        const x = readNumber();
        if (x === null) return null;
        const y = readNumber();
        if (y === null) return null;
        const ax1 = rel ? cx + x1 : x1;
        const ay1 = rel ? cy + y1 : y1;
        const ax2 = rel ? cx + x2 : x2;
        const ay2 = rel ? cy + y2 : y2;
        const ax = rel ? cx + x : x;
        const ay = rel ? cy + y : y;
        cmds.push({ c: "C", x1: ax1, y1: ay1, x2: ax2, y2: ay2, x: ax, y: ay });
        cx = ax;
        cy = ay;
        lastCtrlX = ax2;
        lastCtrlY = ay2;
        any = true;
        prevOp = "C";
        if (cmds.length > MAX_PATH_CMDS) return null;
      }
    } else if (op === "S") {
      while (true) {
        const x2 = readNumber();
        if (x2 === null) {
          if (!any) return null;
          break;
        }
        const y2 = readNumber();
        if (y2 === null) return null;
        const x = readNumber();
        if (x === null) return null;
        const y = readNumber();
        if (y === null) return null;
        let ax1: number;
        let ay1: number;
        if (prevOp === "C" || prevOp === "S") {
          ax1 = 2 * cx - lastCtrlX;
          ay1 = 2 * cy - lastCtrlY;
        } else {
          ax1 = cx;
          ay1 = cy;
        }
        const ax2 = rel ? cx + x2 : x2;
        const ay2 = rel ? cy + y2 : y2;
        const ax = rel ? cx + x : x;
        const ay = rel ? cy + y : y;
        cmds.push({ c: "C", x1: ax1, y1: ay1, x2: ax2, y2: ay2, x: ax, y: ay });
        cx = ax;
        cy = ay;
        lastCtrlX = ax2;
        lastCtrlY = ay2;
        any = true;
        prevOp = "S";
        if (cmds.length > MAX_PATH_CMDS) return null;
      }
    } else if (op === "Q") {
      while (true) {
        const x1 = readNumber();
        if (x1 === null) {
          if (!any) return null;
          break;
        }
        const y1 = readNumber();
        if (y1 === null) return null;
        const x = readNumber();
        if (x === null) return null;
        const y = readNumber();
        if (y === null) return null;
        const ax1 = rel ? cx + x1 : x1;
        const ay1 = rel ? cy + y1 : y1;
        const ax = rel ? cx + x : x;
        const ay = rel ? cy + y : y;
        cmds.push({ c: "Q", x1: ax1, y1: ay1, x: ax, y: ay });
        cx = ax;
        cy = ay;
        lastCtrlX = ax1;
        lastCtrlY = ay1;
        any = true;
        prevOp = "Q";
        if (cmds.length > MAX_PATH_CMDS) return null;
      }
    } else if (op === "T") {
      while (true) {
        const x = readNumber();
        if (x === null) {
          if (!any) return null;
          break;
        }
        const y = readNumber();
        if (y === null) return null;
        let ax1: number;
        let ay1: number;
        if (prevOp === "Q" || prevOp === "T") {
          ax1 = 2 * cx - lastCtrlX;
          ay1 = 2 * cy - lastCtrlY;
        } else {
          ax1 = cx;
          ay1 = cy;
        }
        const ax = rel ? cx + x : x;
        const ay = rel ? cy + y : y;
        cmds.push({ c: "Q", x1: ax1, y1: ay1, x: ax, y: ay });
        cx = ax;
        cy = ay;
        lastCtrlX = ax1;
        lastCtrlY = ay1;
        any = true;
        prevOp = "T";
        if (cmds.length > MAX_PATH_CMDS) return null;
      }
    } else if (op === "A") {
      while (true) {
        const rx = readNumber();
        if (rx === null) {
          if (!any) return null;
          break;
        }
        const ry = readNumber();
        if (ry === null) return null;
        const rot = readNumber();
        if (rot === null) return null;
        const large = readFlag();
        if (large === null) return null;
        const sweep = readFlag();
        if (sweep === null) return null;
        const x = readNumber();
        if (x === null) return null;
        const y = readNumber();
        if (y === null) return null;
        const ax = rel ? cx + x : x;
        const ay = rel ? cy + y : y;
        const arc = arcToCmds(cx, cy, rx, ry, rot, large === 1, sweep === 1, ax, ay);
        for (const ac of arc) cmds.push(ac);
        cx = ax;
        cy = ay;
        any = true;
        prevOp = "A";
        if (cmds.length > MAX_PATH_CMDS) return null;
      }
    } else {
      return null;
    }
  }

  if (cmds.length === 0) return null;
  return cmds;
}

/* ───────────────────────── 通用 XML / ZIP 辅助 ───────────────────────── */

/** 按属性本地名忽略大小写读取属性值 */
function attrCI(el: XmlElement, local: string): string | undefined {
  const direct = el.attrLocal(local);
  if (direct !== undefined) return direct;
  const lower = local.toLowerCase();
  for (const key in el.attrs) {
    const idx = key.indexOf(":");
    const name = idx >= 0 ? key.slice(idx + 1) : key;
    if (name.toLowerCase() === lower) return el.attrs[key];
  }
  return undefined;
}

function parseFloatAttr(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === null) return fallback;
  const n = parseFloat(String(raw).trim());
  return isFinite(n) ? n : fallback;
}

function extractNumbers(raw: string, maxCount: number): number[] {
  const out: number[] = [];
  const re = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const n = parseFloat(m[0]);
    if (isFinite(n)) out.push(n);
    if (out.length >= maxCount) break;
  }
  return out;
}

/** 解析 WPF 矩阵字符串（6 数：m11 m12 m21 m22 offsetX offsetY，可包在 matrix(...) 中） */
function parseMatrixString(raw: string): Matrix | null {
  if (!raw) return null;
  const nums = extractNumbers(raw, 6);
  if (nums.length < 6) return null;
  const m11 = nums[0];
  const m12 = nums[1];
  const m21 = nums[2];
  const m22 = nums[3];
  const ox = nums[4];
  const oy = nums[5];
  if (!isFinite(m11) || !isFinite(m12) || !isFinite(m21) || !isFinite(m22) || !isFinite(ox) || !isFinite(oy)) {
    return null;
  }
  // WPF Matrix(m11,m12,m21,m22,offsetX,offsetY) 与 Canvas Matrix(a,b,c,d,e,f) 对应：
  // x' = m11*x + m21*y + offsetX，y' = m12*x + m22*y + offsetY
  return { a: m11, b: m12, c: m21, d: m22, e: ox, f: oy };
}

function matrixScale(m: Matrix): number {
  const det = Math.abs(m.a * m.d - m.b * m.c);
  const s = Math.sqrt(det);
  return isFinite(s) && s > 0 ? s : 1;
}

/** 读取元素的 RenderTransform（属性形式或 <*.RenderTransform><MatrixTransform Matrix="..."/> 子元素形式） */
function readElementTransform(el: XmlElement): Matrix | null {
  const attr = attrCI(el, "RenderTransform");
  if (attr) {
    const m = parseMatrixString(attr);
    if (m) return m;
  }
  for (const child of el.children) {
    const local = child.local.toLowerCase();
    if (local === "rendertransform" || local.slice(-16) === ".rendertransform") {
      for (const inner of child.children) {
        if (inner.local.toLowerCase() === "matrixtransform") {
          const m = parseMatrixString(attrCI(inner, "Matrix") ?? "");
          if (m) return m;
        }
      }
    } else if (local === "matrixtransform") {
      const m = parseMatrixString(attrCI(child, "Matrix") ?? "");
      if (m) return m;
    }
  }
  return null;
}

function applyElementTransform(el: XmlElement, parent: Matrix): Matrix {
  const own = readElementTransform(el);
  return own ? multiplyMatrix(parent, own) : parent;
}

function normalizeZipPath(p: string): string {
  const s = p.replace(/\\/g, "/");
  const parts = s.split("/");
  const out: string[] = [];
  for (const seg of parts) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (out.length > 0) out.pop();
      continue;
    }
    out.push(seg);
  }
  return out.join("/");
}

function stripLeadingSlash(p: string): string {
  let s = p.replace(/\\/g, "/").trim();
  while (s.charAt(0) === "/") s = s.slice(1);
  return s;
}

function dirOf(name: string): string {
  const norm = name.replace(/\\/g, "/");
  const idx = norm.lastIndexOf("/");
  return idx >= 0 ? norm.slice(0, idx) : "";
}

interface ZipIndex {
  names: string[];
  exact: Map<string, string>;
  lower: Map<string, string>;
  baseName: Map<string, string>;
  baseCount: Map<string, number>;
}

function buildZipIndex(zip: ZipArchive): ZipIndex {
  const names = zip.names();
  const exact = new Map<string, string>();
  const lower = new Map<string, string>();
  const baseName = new Map<string, string>();
  const baseCount = new Map<string, number>();
  for (const raw of names) {
    if (raw.slice(-1) === "/") continue;
    const norm = normalizeZipPath(raw);
    if (!norm) continue;
    if (!exact.has(norm)) exact.set(norm, raw);
    const low = norm.toLowerCase();
    if (!lower.has(low)) lower.set(low, raw);
    const base = low.slice(low.lastIndexOf("/") + 1);
    const prev = baseCount.get(base) ?? 0;
    baseCount.set(base, prev + 1);
    if (prev === 0) baseName.set(base, raw);
  }
  return { names, exact, lower, baseName, baseCount };
}

/** 大小写不敏感查找条目（返回 ZIP 中的实际条目名）；唯一同名文件作为最后兜底 */
function lookupEntry(index: ZipIndex, path: string): string | null {
  const norm = normalizeZipPath(path);
  if (!norm) return null;
  const exact = index.exact.get(norm);
  if (exact) return exact;
  const low = norm.toLowerCase();
  const hit = index.lower.get(low);
  if (hit) return hit;
  const base = low.slice(low.lastIndexOf("/") + 1);
  if (base && index.baseCount.get(base) === 1) {
    return index.baseName.get(base) ?? null;
  }
  return null;
}

function locate(index: ZipIndex, candidates: string[]): string | null {
  for (const c of candidates) {
    const hit = lookupEntry(index, c);
    if (hit) return hit;
  }
  return null;
}

/** 按包根解析（支持前导 /），找不到时再按条目所在目录兜底 */
function resolveFromRootOrDir(pkgPrefix: string, entryDir: string, raw: string): string[] {
  const cleaned = raw.replace(/\\/g, "/").trim();
  if (!cleaned) return [];
  const isAbs = cleaned.charAt(0) === "/";
  const base = stripLeadingSlash(cleaned);
  const list: string[] = [];
  if (isAbs) {
    list.push(normalizeZipPath(pkgPrefix + base));
    list.push(normalizeZipPath(base));
  } else {
    list.push(normalizeZipPath(pkgPrefix + base));
    if (entryDir) list.push(normalizeZipPath(entryDir + "/" + base));
    list.push(normalizeZipPath(base));
  }
  return list;
}

/** 按条目所在目录解析（相对 fdoc 所在目录），找不到时再按包根兜底 */
function resolveFromDirOrRoot(pkgPrefix: string, entryDir: string, raw: string): string[] {
  const cleaned = raw.replace(/\\/g, "/").trim();
  if (!cleaned) return [];
  const isAbs = cleaned.charAt(0) === "/";
  const base = stripLeadingSlash(cleaned);
  const list: string[] = [];
  if (isAbs) {
    list.push(normalizeZipPath(pkgPrefix + base));
    list.push(normalizeZipPath(base));
  } else {
    if (entryDir) list.push(normalizeZipPath(entryDir + "/" + base));
    list.push(normalizeZipPath(pkgPrefix + base));
    list.push(normalizeZipPath(base));
  }
  return list;
}

function findRootRels(index: ZipIndex): string | null {
  let best: string | null = null;
  for (const name of index.names) {
    const low = name.replace(/\\/g, "/").toLowerCase();
    if (low === "_rels/.rels" || low.slice(-12) === "/_rels/.rels") {
      if (best === null || name.length < best.length) best = name;
    }
  }
  return best;
}

function packagePrefixOfRels(relsName: string): string {
  const norm = relsName.replace(/\\/g, "/");
  const idx = norm.toLowerCase().lastIndexOf("_rels/.rels");
  return idx > 0 ? norm.slice(0, idx) : "";
}

function findAllBySuffix(index: ZipIndex, suffix: string): string[] {
  const found: { name: string; norm: string }[] = [];
  for (const name of index.names) {
    if (name.slice(-1) === "/") continue;
    const norm = normalizeZipPath(name);
    if (norm.toLowerCase().slice(-suffix.length) === suffix) {
      found.push({ name, norm });
    }
  }
  found.sort((a, b) => (a.norm < b.norm ? -1 : a.norm > b.norm ? 1 : 0));
  return found.map(v => v.name);
}

function findFirstBySuffix(index: ZipIndex, suffix: string): string | null {
  const list = findAllBySuffix(index, suffix);
  return list.length > 0 ? list[0] : null;
}

function parseEntryXml(zip: ZipArchive, name: string, ctx: ParseContext): XmlElement {
  try {
    const bytes = zip.read(name);
    return parseXml(bytes, {
      maxDepth: ctx.limits.maxXmlDepth,
      maxBytes: ctx.limits.maxXmlBytes
    });
  } catch (err) {
    if (err instanceof OpenLoomFileViewerError) throw err;
    throw new OpenLoomFileViewerError(
      "CORRUPT",
      `XPS 条目 ${name} 解析失败：${err instanceof Error ? err.message : String(err)}`
    );
  }
}

function walkAll(el: XmlElement, visit: (child: XmlElement) => void): void {
  const children = el.children;
  for (let i = 0; i < children.length; i++) {
    const c = children[i];
    visit(c);
    walkAll(c, visit);
  }
}

/* ───────────────────────── 颜色与属性归一化 ───────────────────────── */

const NAMED_COLORS: Record<string, string> = {
  black: "#000000",
  white: "#FFFFFF",
  red: "#FF0000",
  green: "#008000",
  blue: "#0000FF",
  yellow: "#FFFF00",
  cyan: "#00FFFF",
  aqua: "#00FFFF",
  magenta: "#FF00FF",
  fuchsia: "#FF00FF",
  gray: "#808080",
  grey: "#808080",
  silver: "#C0C0C0",
  maroon: "#800000",
  navy: "#000080",
  olive: "#808000",
  lime: "#00FF00",
  teal: "#008080",
  purple: "#800080",
  orange: "#FFA500",
  pink: "#FFC0CB",
  brown: "#A52A2A",
  gold: "#FFD700",
  transparent: "#00000000"
};

function hex2(n: number): string {
  const v = Math.max(0, Math.min(255, Math.round(n)));
  return (v < 16 ? "0" : "") + v.toString(16).toUpperCase();
}

/**
 * 归一化 XPS 颜色为模型约定：
 * - #RGB → #RRGGBB
 * - #RRGGBB → #RRGGBB
 * - #AARRGGBB（XPS/WPF 的 ARGB）→ #RRGGBBAA
 * - 命名色 → #RRGGBB
 * - sc#r,g,b / sc#a,r,g,b → #RRGGBB(AA)
 * - rgba(...) 透传
 * 无法识别返回 null。
 */
function normalizeColor(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;
  if (s.charAt(0) === "#") {
    const hex = s.slice(1);
    if (/^[0-9a-fA-F]{3}$/.test(hex)) {
      const out = "#" + hex.charAt(0) + hex.charAt(0) + hex.charAt(1) + hex.charAt(1) + hex.charAt(2) + hex.charAt(2);
      return out.toUpperCase();
    }
    if (/^[0-9a-fA-F]{6}$/.test(hex)) return ("#" + hex).toUpperCase();
    if (/^[0-9a-fA-F]{8}$/.test(hex)) {
      const alpha = hex.slice(0, 2);
      const rgbPart = "#" + hex.slice(2);
      // ARGB → RRGGBBAA；不透明 alpha（FF）省略为 RRGGBB
      if (alpha.toUpperCase() === "FF") return rgbPart.toUpperCase();
      return (rgbPart + alpha).toUpperCase();
    }
    return null;
  }
  const named = NAMED_COLORS[s.toLowerCase()];
  if (named) return named;
  if (/^sc#/i.test(s)) {
    const nums = s.slice(3).split(",");
    if (nums.length !== 3 && nums.length !== 4) return null;
    const vals = nums.map(v => parseFloat(v));
    for (const v of vals) if (!isFinite(v)) return null;
    let r: number;
    let g: number;
    let b: number;
    let a = 1;
    if (vals.length === 4) {
      a = vals[0];
      r = vals[1];
      g = vals[2];
      b = vals[3];
    } else {
      r = vals[0];
      g = vals[1];
      b = vals[2];
    }
    const alphaHex = a >= 0.999 ? "" : hex2(Math.max(0, Math.min(1, a)) * 255);
    return "#" + hex2(Math.max(0, Math.min(1, r)) * 255) + hex2(Math.max(0, Math.min(1, g)) * 255) + hex2(Math.max(0, Math.min(1, b)) * 255) + alphaHex;
  }
  if (/^rgba?\(/i.test(s)) return s;
  return null;
}

/** 从 FontUri 推断近似字体名（文件名去扩展名；明显非字体名如 GUID 返回空串） */
function familyFromFontUri(uri: string | undefined): string {
  if (!uri) return "";
  const clean = uri.split("?")[0].split("#")[0];
  const segs = clean.split(/[\\/]/);
  const file = segs.length > 0 ? segs[segs.length - 1] : "";
  const dot = file.lastIndexOf(".");
  let name = dot > 0 ? file.slice(0, dot) : file;
  try {
    name = decodeURIComponent(name);
  } catch {
    /* 保留原值 */
  }
  name = name.trim();
  if (!name) return "";
  // 打包字体的 odttf 文件名常为 GUID，无参考意义
  if (/^[0-9a-fA-F]{8}-[0-9a-fA-F-]{8,}$/.test(name)) return "";
  return name.slice(0, 64);
}

/* ───────────────────────── FixedPage 元素解析 ───────────────────────── */

interface PageState {
  page: XpsPage;
  warnOnce: (code: string, message: string) => void;
  throwIfAborted: () => void;
  visited: number;
  stopped: boolean;
}

function parsePathElement(el: XmlElement, matrix: Matrix, state: PageState): void {
  const dataAttr = attrCI(el, "Data");
  if (!dataAttr) {
    // Data 可能放在 PathGeometry 子元素等复杂结构中，暂不支持
    state.warnOnce("xps.unsupported", "已忽略非字符串 Data 的路径定义");
    return;
  }
  const cmds = parsePathData(dataAttr);
  if (!cmds || cmds.length === 0) {
    state.warnOnce("xps.path", "部分路径数据无法解析，已跳过");
    return;
  }
  const fillRaw = attrCI(el, "Fill");
  const strokeRaw = attrCI(el, "Stroke");
  const fill = normalizeColor(fillRaw);
  const stroke = normalizeColor(strokeRaw);
  if (!fill && !stroke) {
    if ((fillRaw && !fill) || (strokeRaw && !stroke)) {
      state.warnOnce("xps.unsupported", "已忽略画刷/资源引用形式的填充或描边");
    }
    return;
  }
  const scale = matrixScale(matrix);
  const thicknessAttr = parseFloatAttr(attrCI(el, "StrokeThickness"), 1);
  const strokeThickness = (thicknessAttr > 0 ? thicknessAttr : 1) * scale;
  const item: XpsPathItem = {
    kind: "path",
    cmds: transformPath(cmds, matrix),
    fill,
    stroke,
    strokeThickness
  };
  state.page.items.push(item);
}

function parseGlyphsElement(el: XmlElement, matrix: Matrix, state: PageState): void {
  const text = attrCI(el, "UnicodeString");
  if (!text) return;
  state.warnOnce("xps.glyphs", "文本按系统字体近似绘制，未使用嵌入字体字形");
  const ox = parseFloatAttr(attrCI(el, "OriginX"), 0);
  const oy = parseFloatAttr(attrCI(el, "OriginY"), 0);
  const emRaw = parseFloatAttr(attrCI(el, "FontRenderingEmSize"), 12);
  const em = emRaw > 0 ? emRaw : 12;
  const scale = matrixScale(matrix);
  const origin = transformPoint(matrix, ox, oy);
  const fillRaw = attrCI(el, "Fill");
  const normalizedFill = normalizeColor(fillRaw);
  if (fillRaw && !normalizedFill) {
    state.warnOnce("xps.unsupported", "已忽略画刷/资源引用形式的填充或描边");
  }
  let layoutWidth = 0;
  const bboxRaw = attrCI(el, "BBox");
  if (bboxRaw) {
    const nums = extractNumbers(bboxRaw, 4);
    if (nums.length >= 4 && nums[2] > 0) layoutWidth = nums[2] * scale;
  }
  const item: XpsGlyphsItem = {
    kind: "glyphs",
    text,
    originX: origin[0],
    originY: origin[1],
    fontSize: em * scale,
    fill: normalizedFill ?? "#000000",
    family: familyFromFontUri(attrCI(el, "FontUri")),
    layoutWidth
  };
  state.page.items.push(item);
}

function handleElement(el: XmlElement, parentMatrix: Matrix, state: PageState, depth: number): void {
  const local = el.local.toLowerCase();

  // 资源/变换/裁剪等辅助结构：不直接绘制
  if (local === "resources" || local.slice(-10) === ".resources" || local === "resource" || local === "resourcedictionary") {
    state.warnOnce("xps.unsupported", "已忽略图像/画刷/字体等资源定义");
    return;
  }
  if (local === "rendertransform" || local.slice(-16) === ".rendertransform") return;
  if (local === "clip" || local.slice(-5) === ".clip") {
    state.warnOnce("xps.unsupported", "已忽略裁剪区域定义");
    return;
  }

  if (local === "canvas") {
    const matrix = applyElementTransform(el, parentMatrix);
    walkChildren(el, matrix, state, depth + 1);
    return;
  }
  if (local === "path") {
    parsePathElement(el, applyElementTransform(el, parentMatrix), state);
    return;
  }
  if (local === "glyphs") {
    parseGlyphsElement(el, applyElementTransform(el, parentMatrix), state);
    return;
  }
  if (local.slice(-5) === "brush" || local === "grid" || local === "imagebrush") {
    state.warnOnce("xps.unsupported", "已忽略图像/画刷等复杂资源");
    return;
  }
  state.warnOnce("xps.unsupported", `已忽略不支持的 XPS 元素：${el.local}`);
}

function walkChildren(parent: XmlElement, matrix: Matrix, state: PageState, depth: number): void {
  if (state.stopped) return;
  if (depth > MAX_ELEMENT_DEPTH) {
    state.warnOnce("xps.limit", "页面元素嵌套过深，已跳过部分内容");
    return;
  }
  const children = parent.children;
  for (let i = 0; i < children.length; i++) {
    if (state.stopped) return;
    if ((state.visited & 255) === 0) state.throwIfAborted();
    state.visited++;
    if (state.visited > MAX_PAGE_VISITS || state.page.items.length >= MAX_ITEMS_PER_PAGE) {
      state.stopped = true;
      state.warnOnce("xps.limit", `单页元素数量超过上限（${MAX_ITEMS_PER_PAGE}），已截断`);
      return;
    }
    handleElement(children[i], matrix, state, depth);
  }
}

function parseFixedPage(root: XmlElement, ctx: ParseContext, warnOnce: (code: string, message: string) => void): XpsPage {
  let width = parseFloatAttr(attrCI(root, "Width"), DEFAULT_PAGE_WIDTH);
  let height = parseFloatAttr(attrCI(root, "Height"), DEFAULT_PAGE_HEIGHT);
  if (!isFinite(width) || !(width > 0)) width = DEFAULT_PAGE_WIDTH;
  if (!isFinite(height) || !(height > 0)) height = DEFAULT_PAGE_HEIGHT;
  const page: XpsPage = { width, height, items: [] };
  const state: PageState = {
    page,
    warnOnce,
    throwIfAborted: () => ctx.throwIfAborted(),
    visited: 0,
    stopped: false
  };
  const baseMatrix = readElementTransform(root) ?? identityMatrix();
  walkChildren(root, baseMatrix, state, 0);
  return page;
}

/* ───────────────────────── 文档结构解析 ───────────────────────── */

function parseFixedDocumentSequence(
  root: XmlElement,
  fdseqName: string,
  index: ZipIndex,
  pkgPrefix: string,
  warnOnce: (code: string, message: string) => void
): string[] {
  const fdocPaths: string[] = [];
  const seen = new Set<string>();
  walkAll(root, el => {
    const local = el.local.toLowerCase();
    if (local !== "fixeddocumentreference" && local !== "documentreference") return;
    const source = attrCI(el, "Source");
    if (!source) return;
    const candidates = resolveFromRootOrDir(pkgPrefix, dirOf(fdseqName), source);
    const hit = locate(index, candidates);
    if (!hit) {
      warnOnce("xps.structure", `未找到固定文档：${source}`);
      return;
    }
    if (!seen.has(hit)) {
      seen.add(hit);
      fdocPaths.push(hit);
    }
  });
  return fdocPaths;
}

function collectPagePathsFromFdoc(
  root: XmlElement,
  fdocName: string,
  index: ZipIndex,
  pkgPrefix: string,
  warnOnce: (code: string, message: string) => void
): string[] {
  const pages: string[] = [];
  const dir = dirOf(fdocName);
  walkAll(root, el => {
    if (el.local.toLowerCase() !== "pagecontent") return;
    const source = attrCI(el, "Source");
    if (!source) return;
    const candidates = resolveFromDirOrRoot(pkgPrefix, dir, source);
    const hit = locate(index, candidates);
    if (!hit) {
      warnOnce("xps.structure", `未找到页面内容：${source}`);
      return;
    }
    pages.push(hit);
  });
  return pages;
}

/** 判断条目名列表是否具备 OPC/XPS 特征（条目名不区分大小写，允许目录前缀） */
function hasXpsOpcSignatureNames(names: readonly string[]): boolean {
  let hasRels = false;
  let hasFdseq = false;
  let hasFpage = false;
  let hasNamedFdseq = false;
  for (const raw of names) {
    const n = raw.replace(/\\/g, "/").toLowerCase();
    if (n === "_rels/.rels" || n.slice(-12) === "/_rels/.rels") hasRels = true;
    if (n.slice(-6) === ".fdseq") hasFdseq = true;
    if (n.slice(-6) === ".fpage") hasFpage = true;
    if (n === "fixeddocumentsequence.fdseq" || n.slice(-28) === "/fixeddocumentsequence.fdseq") {
      hasNamedFdseq = true;
    }
    if (hasRels && hasFdseq && hasFpage && hasNamedFdseq) break;
  }
  return (hasRels && (hasFdseq || hasFpage)) || hasNamedFdseq || hasFpage;
}

function hasXpsOpcSignature(zip: ZipArchive): boolean {
  return hasXpsOpcSignatureNames(zip.names());
}

/** 插件 detect：OPC/XPS 结构命中返回 100，扩展名兜底返回 1，否则 0；绝不抛错 */
export function detectXps(buf: ArrayBuffer, hint?: DetectHint): number {
  try {
    if (hint?.entries) {
      if (hint.container === "zip" && hasXpsOpcSignatureNames(hint.entries)) return 100;
    } else if (buf && buf.byteLength >= 4 && isZipMagic(buf)) {
      const zip = new ZipArchive(buf);
      if (hasXpsOpcSignature(zip)) return 100;
    }
  } catch {
    // 损坏或不支持的 ZIP 交给扩展名兜底
  }
  if (hint && hint.ext) {
    const ext = String(hint.ext).toLowerCase();
    if (Object.prototype.hasOwnProperty.call(EXT_MAP, ext)) return 1;
  }
  return 0;
}

export function parseXps(buf: ArrayBuffer, ctx: ParseContext): XpsDoc {
  ctx.throwIfAborted();
  try {
    let zip: ZipArchive;
    if (ctx.zip) {
      zip = ctx.zip;
    } else {
      if (!buf || buf.byteLength < 4 || !isZipMagic(buf)) {
        throw new OpenLoomFileViewerError("CORRUPT", "XPS 文件头无法识别（不是有效的 OPC/ZIP 包）");
      }
      zip = new ZipArchive(buf, ctx.limits);
    }
    const index = buildZipIndex(zip);
    const format: XpsFormat = ctx.format && ctx.format.toLowerCase() === "oxps" ? "oxps" : "xps";

    const warned = new Set<string>();
    const warnOnce = (code: string, message: string): void => {
      if (warned.has(code)) return;
      warned.add(code);
      ctx.warn(code, message);
    };

    // 1. 定位 FixedDocumentSequence：优先 _rels/.rels 的 fixeddocumentsequence 关系，缺失时按 .fdseq 兜底
    const relsName = findRootRels(index);
    const pkgPrefix = relsName ? packagePrefixOfRels(relsName) : "";
    let fdseqName: string | null = null;

    if (relsName) {
      const relsRoot = parseEntryXml(zip, relsName, ctx);
      let target: string | null = null;
      walkAll(relsRoot, el => {
        if (target !== null) return;
        if (el.local.toLowerCase() !== "relationship") return;
        const type = (attrCI(el, "Type") ?? "").trim().toLowerCase().replace(/\/+$/, "");
        if (!type || type.slice(-22) !== "/fixeddocumentsequence") return;
        const mode = (attrCI(el, "TargetMode") ?? "").trim().toLowerCase();
        if (mode === "external") return;
        const rawTarget = attrCI(el, "Target");
        if (!rawTarget) return;
        target = rawTarget;
      });
      if (target) {
        const hit = locate(index, resolveFromRootOrDir(pkgPrefix, dirOf(relsName), target));
        if (hit) {
          fdseqName = hit;
        } else {
          warnOnce("xps.structure", "关系中的固定文档序列条目不存在，已按 .fdseq 兜底");
        }
      } else {
        warnOnce("xps.structure", "_rels/.rels 中没有固定文档序列关系，已按 .fdseq 兜底");
      }
    } else {
      warnOnce("xps.structure", "缺少 _rels/.rels，已按 .fdseq 兜底");
    }

    if (!fdseqName) {
      fdseqName = findFirstBySuffix(index, ".fdseq");
    }

    ctx.progress(0.05, "解析文档结构");

    // 2/3. 解析 fdseq 的 FixedDocumentReference 与 fdoc 的 PageContent，得到页面条目列表
    let pageEntries: string[] = [];
    if (fdseqName) {
      const fdseqRoot = parseEntryXml(zip, fdseqName, ctx);
      const fdocNames = parseFixedDocumentSequence(fdseqRoot, fdseqName, index, pkgPrefix, warnOnce);
      if (fdocNames.length === 0) {
        const fallbackFdoc = findFirstBySuffix(index, ".fdoc");
        if (fallbackFdoc) {
          warnOnce("xps.structure", "固定文档序列中没有文档引用，已按 .fdoc 兜底");
          fdocNames.push(fallbackFdoc);
        }
      }
      for (let i = 0; i < fdocNames.length; i++) {
        ctx.throwIfAborted();
        const fdocName = fdocNames[i];
        const fdocRoot = parseEntryXml(zip, fdocName, ctx);
        const fromDoc = collectPagePathsFromFdoc(fdocRoot, fdocName, index, pkgPrefix, warnOnce);
        for (let j = 0; j < fromDoc.length; j++) pageEntries.push(fromDoc[j]);
        if (pageEntries.length >= MAX_PAGES) {
          warnOnce("xps.limit", `页面数量超过上限（${MAX_PAGES}），已截断`);
          break;
        }
      }
    } else {
      const fallbackFdoc = findFirstBySuffix(index, ".fdoc");
      if (fallbackFdoc) {
        warnOnce("xps.structure", "未找到固定文档序列，已按 .fdoc 兜底");
        const fdocRoot = parseEntryXml(zip, fallbackFdoc, ctx);
        pageEntries = collectPagePathsFromFdoc(fdocRoot, fallbackFdoc, index, pkgPrefix, warnOnce);
      }
    }

    if (pageEntries.length === 0) {
      const fpages = findAllBySuffix(index, ".fpage");
      if (fpages.length > 0) {
        warnOnce("xps.structure", "未通过文档结构找到页面，已按 .fpage 条目兜底");
        pageEntries = fpages;
      }
    }

    if (pageEntries.length === 0) {
      throw new OpenLoomFileViewerError("CORRUPT", "未在 OPC 包中找到 XPS 页面内容");
    }

    if (pageEntries.length > MAX_PAGES) {
      warnOnce("xps.limit", `页面数量超过上限（${MAX_PAGES}），已截断`);
      pageEntries = pageEntries.slice(0, MAX_PAGES);
    }

    // 4. 逐页解析 FixedPage
    const pages: XpsPage[] = [];
    for (let i = 0; i < pageEntries.length; i++) {
      ctx.throwIfAborted();
      ctx.progress(0.1 + (0.9 * i) / pageEntries.length, `解析页面 ${i + 1}/${pageEntries.length}`);
      const pageRoot = parseEntryXml(zip, pageEntries[i], ctx);
      pages.push(parseFixedPage(pageRoot, ctx, warnOnce));
    }

    ctx.throwIfAborted();
    ctx.progress(1, "完成");
    return { format, pages };
  } catch (err) {
    if (err instanceof OpenLoomFileViewerError) throw err;
    throw new OpenLoomFileViewerError(
      "CORRUPT",
      `XPS 解析失败：${err instanceof Error ? err.message : String(err)}`
    );
  }
}
