/**
 * DXF 只读解析器（ASCII 文本与二进制 DXF，R12 ~ R2018）。
 * 支持常见二维实体：LINE / LWPOLYLINE / POLYLINE / CIRCLE / ARC / ELLIPSE / SPLINE /
 * TEXT / MTEXT / INSERT（含嵌套块与 MINSERT 阵列）/ DIMENSION（展开匿名块）/ HATCH /
 * SOLID / TRACE / 3DFACE / LEADER。
 * 坐标保持 CAD 世界坐标（y 轴向上、角度逆时针），由渲染器统一翻转 y 轴。
 */
import {
  OpenLoomFileViewerError,
  transformPath,
  type DetectHint,
  type Matrix,
  type ParseContext,
  type PathCmd
} from "@open-loom.com/fileviewer-core";
import { aciToRgb } from "./aci";
import {
  applyPoint,
  circleCmds,
  cmdsBBox,
  ellipseArcCmds,
  emptyBounds,
  identity,
  multiply,
  polylineCmds,
  quadFillCmds,
  rotate,
  scale,
  splineCmds,
  translate,
  unionBounds,
  type Point2,
  type PolyVertex
} from "./geometry";
import type { CadDoc, CadLayerInfo, CadNotice, CadShape, CadText } from "./model";

const MAX_SHAPES = 500_000;
const MAX_TEXTS = 30_000;
const MAX_LAYERS = 4_096;
const MAX_BLOCK_DEPTH = 8;
const MAX_DROPPED_TYPES = 8;

export const DXF_FORMAT = "dxf";

/** 把内联圆弧的 OCS（对象坐标系）基向量映射到 WCS 的 XY 平面投影矩阵（AutoCAD 任意轴算法） */
export function ocsMatrix(nx: number, ny: number, nz: number): Matrix {
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-9) return identity();
  nx /= len;
  ny /= len;
  nz /= len;
  if (Math.abs(nx) < 1e-9 && Math.abs(ny) < 1e-9) {
    return nz >= 0 ? identity() : { a: -1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  }
  let ax: number;
  let ay: number;
  let az: number;
  if (Math.abs(nx) < 1 / 64 && Math.abs(ny) < 1 / 64) {
    ax = nz;
    ay = 0;
    az = -nx;
  } else {
    ax = -ny;
    ay = nx;
    az = 0;
  }
  const alen = Math.hypot(ax, ay, az) || 1;
  ax /= alen;
  ay /= alen;
  az /= alen;
  const bx = ny * az - nz * ay;
  const by = nz * ax - nx * az;
  return { a: ax, b: ay, c: bx, d: by, e: 0, f: 0 };
}

interface Rec {
  type: string;
  codes: number[];
  values: string[];
}

function toNum(v: string): number {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
}

class Bag {
  constructor(readonly rec: Rec) {}
  has(code: number): boolean {
    return this.rec.codes.indexOf(code) >= 0;
  }
  idx(code: number): number {
    return this.rec.codes.indexOf(code);
  }
  str(code: number, def = ""): string {
    const i = this.rec.codes.indexOf(code);
    return i >= 0 ? this.rec.values[i] : def;
  }
  num(code: number, def = 0): number {
    const i = this.rec.codes.indexOf(code);
    if (i < 0) return def;
    const n = parseFloat(this.rec.values[i]);
    return Number.isFinite(n) ? n : def;
  }
  nums(code: number): number[] {
    const out: number[] = [];
    for (let i = 0; i < this.rec.codes.length; i++) {
      if (this.rec.codes[i] === code) out.push(toNum(this.rec.values[i]));
    }
    return out;
  }
}

/* ───────────────────────── 文本与几何辅助 ───────────────────────── */

const DEG = Math.PI / 180;

function deg(rad: number): number {
  return rad * DEG;
}

function estimateCharWidth(ch: string, height: number): number {
  const code = ch.codePointAt(0) ?? 0;
  return code > 0x2e80 ? height : height * 0.6;
}

export function cleanAcadText(s: string): string {
  return s
    .replace(/%%[dD]/g, "°")
    .replace(/%%[cC]/g, "⌀")
    .replace(/%%[pP]/g, "±")
    .replace(/%%[uUoOkK]/g, "")
    .replace(/%%%/g, "%")
    .trim();
}

/** 剥离 MTEXT 内联格式码，保留纯文本与 \P 换行 */
export function cleanMText(raw: string): string {
  let out = "";
  let i = 0;
  const n = raw.length;
  while (i < n) {
    const ch = raw[i];
    if (ch === "{" || ch === "}") {
      i++;
      continue;
    }
    if (ch !== "\\") {
      out += ch;
      i++;
      continue;
    }
    const nx = raw[i + 1] ?? "";
    i += 2;
    switch (nx) {
      case "P":
      case "X":
        out += "\n";
        break;
      case "~":
        out += " ";
        break;
      case "\\":
      case "{":
      case "}":
        out += nx;
        break;
      case "N": // \N 为不换行空格
        out += " ";
        break;
      case "U": {
        // \U+XXXX Unicode 转义
        if (raw[i] === "+") {
          const hex = raw.slice(i + 1, i + 5);
          if (/^[0-9a-fA-F]{4}$/.test(hex)) {
            const cp = parseInt(hex, 16);
            if (cp > 0) out += String.fromCharCode(cp);
            i += 5;
          }
        }
        break;
      }
      case "S": {
        // \Sa^b; 堆叠分数
        let j = i;
        let s = "";
        while (j < n && raw[j] !== ";") s += raw[j++];
        i = Math.min(j + 1, n);
        out += s.replace(/\^/g, "/");
        break;
      }
      default: {
        if ("fFHCTQWapc".includes(nx)) {
          // 带参数格式码：跳过直到分号
          let j = i;
          while (j < n && raw[j] !== ";") j++;
          i = Math.min(j + 1, n);
        }
        // \L \l \O \o \K \k 等切换码直接忽略
        break;
      }
    }
  }
  return out.replace(/\r/g, "").trim();
}

export function wrapMText(text: string, width: number, height: number): string {
  if (!(width > 0)) return text;
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    let w = 0;
    for (const ch of para) {
      const cw = estimateCharWidth(ch, height);
      if (w + cw > width && line) {
        out.push(line);
        line = "";
        w = 0;
      }
      line += ch;
      w += cw;
    }
    out.push(line);
  }
  return out.join("\n");
}

/** 文字包围盒（世界坐标；y 轴向上，旋转逆时针） */
export function textBBox(
  x: number,
  y: number,
  height: number,
  text: string,
  align: CadText["align"],
  valign: CadText["valign"],
  rotation: number,
  widthFactor: number
): [number, number, number, number] {
  const lines = text.split("\n");
  const lineH = height * 1.35;
  let maxW = 0;
  for (const ln of lines) {
    let w = 0;
    for (const ch of ln) w += estimateCharWidth(ch, height);
    if (w > maxW) maxW = w;
  }
  maxW *= widthFactor || 1;
  const totalH = lines.length === 1 ? height : lines.length * lineH;
  let y0: number;
  let y1: number;
  if (valign === "top") {
    y1 = 0;
    y0 = -totalH;
  } else if (valign === "middle") {
    y1 = totalH / 2;
    y0 = -totalH / 2;
  } else if (valign === "bottom") {
    y0 = 0;
    y1 = totalH;
  } else {
    y0 = -height * 0.25;
    y1 = height * 0.8;
  }
  let x0: number;
  let x1: number;
  if (align === "center") {
    x0 = -maxW / 2;
    x1 = maxW / 2;
  } else if (align === "right") {
    x0 = -maxW;
    x1 = 0;
  } else {
    x0 = 0;
    x1 = maxW;
  }
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [lx, ly] of [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1]
  ]) {
    const wx = x + lx * cos - ly * sin;
    const wy = y + lx * sin + ly * cos;
    if (wx < minX) minX = wx;
    if (wx > maxX) maxX = wx;
    if (wy < minY) minY = wy;
    if (wy > maxY) maxY = wy;
  }
  return [minX, minY, maxX, maxY];
}

/**
 * 按视图扭转角旋转整张图纸，还原 CAD 视口中保存的视图方向。
 * 几何与文字整体绕原点旋转（angle 为逆时针弧度）。
 */
export function applyViewTwist(doc: CadDoc, angle: number): void {
  if (!Number.isFinite(angle)) return;
  let a = angle % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a < -Math.PI) a += Math.PI * 2;
  if (Math.abs(a) < 1e-9) return;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const rotX = (x: number, y: number): number => x * cos - y * sin;
  const rotY = (x: number, y: number): number => x * sin + y * cos;
  let bx0 = Infinity;
  let by0 = Infinity;
  let bx1 = -Infinity;
  let by1 = -Infinity;
  const include = (b: [number, number, number, number]): void => {
    if (b[0] < bx0) bx0 = b[0];
    if (b[1] < by0) by0 = b[1];
    if (b[2] > bx1) bx1 = b[2];
    if (b[3] > by1) by1 = b[3];
  };
  for (const s of doc.shapes) {
    for (const cmd of s.cmds) {
      if (cmd.c === "Z") continue;
      if (cmd.c === "C") {
        const x1 = cmd.x1;
        const y1 = cmd.y1;
        cmd.x1 = rotX(x1, y1);
        cmd.y1 = rotY(x1, y1);
        const x2 = cmd.x2;
        const y2 = cmd.y2;
        cmd.x2 = rotX(x2, y2);
        cmd.y2 = rotY(x2, y2);
      } else if (cmd.c === "Q") {
        const x1 = cmd.x1;
        const y1 = cmd.y1;
        cmd.x1 = rotX(x1, y1);
        cmd.y1 = rotY(x1, y1);
      }
      const x = cmd.x;
      const y = cmd.y;
      cmd.x = rotX(x, y);
      cmd.y = rotY(x, y);
    }
    s.bbox = cmdsBBox(s.cmds);
    include(s.bbox);
  }
  for (const t of doc.texts) {
    const tx = t.x;
    const ty = t.y;
    t.x = rotX(tx, ty);
    t.y = rotY(tx, ty);
    t.rotation += a;
    t.bbox = textBBox(t.x, t.y, t.height, t.text, t.align, t.valign, t.rotation, t.widthFactor ?? 1);
    include(t.bbox);
  }
  if (Number.isFinite(bx0) && bx0 <= bx1 && by0 <= by1) doc.bounds = [bx0, by0, bx1, by1];
}

/* ───────────────────────── 记录读取 ───────────────────────── */

const BINARY_SENTINEL = "AutoCAD Binary DXF\r\n\x1a\0";

function isBinaryDxf(bytes: Uint8Array): boolean {
  if (bytes.length < BINARY_SENTINEL.length) return false;
  for (let i = 0; i < BINARY_SENTINEL.length; i++) {
    if (bytes[i] !== BINARY_SENTINEL.charCodeAt(i)) return false;
  }
  return true;
}

function decodeDxfText(bytes: Uint8Array): string {
  const utf8Fatal = new TextDecoder("utf-8", { fatal: true });
  try {
    return utf8Fatal.decode(bytes);
  } catch {
    /* 非 UTF-8：按 $DWGCODEPAGE 回退 */
  }
  let head = "";
  const headLen = Math.min(bytes.length, 4096);
  for (let i = 0; i < headLen; i++) head += String.fromCharCode(bytes[i]);
  const m = /\$DWGCODEPAGE\s*[\r\n]+\s*3\s*[\r\n]+\s*([^\r\n]+)/i.exec(head);
  const cp = (m ? m[1] : "").trim().toUpperCase();
  const enc: Record<string, string> = {
    ANSI_936: "gb18030",
    GB2312: "gb18030",
    GBK: "gb18030",
    ANSI_932: "shift_jis",
    ANSI_949: "euc-kr",
    ANSI_950: "big5",
    ANSI_1251: "windows-1251",
    ANSI_1252: "windows-1252",
    ANSI_1250: "windows-1250",
    UTF8: "utf-8"
  };
  try {
    return new TextDecoder(enc[cp] ?? "windows-1252").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

function splitRecords(text: string): Rec[] {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const recs: Rec[] = [];
  let cur: Rec | null = null;
  let i = 0;
  const n = text.length;
  while (i < n) {
    let j = i;
    while (j < n && text.charCodeAt(j) !== 10) j++;
    const codeLine = text.slice(i, j).trim();
    i = j + 1;
    if (i >= n + 1) break;
    let k = i;
    while (k < n && text.charCodeAt(k) !== 10) k++;
    let value = text.slice(i, k);
    if (value.endsWith("\r")) value = value.slice(0, value.length - 1);
    i = k + 1;
    if (!codeLine) continue;
    const code = parseInt(codeLine, 10);
    if (!Number.isFinite(code)) continue;
    if (code === 0) {
      cur = { type: value.trim(), codes: [], values: [] };
      recs.push(cur);
    } else if (cur) {
      cur.codes.push(code);
      cur.values.push(value);
    }
  }
  return recs;
}

function readCString(bytes: Uint8Array, pos: { i: number }): string {
  let s = "";
  while (pos.i < bytes.length) {
    const c = bytes[pos.i++];
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s;
}

/** 二进制 DXF 解析为记录列表（与 ASCII 共用后续解析逻辑） */
function splitBinaryRecords(bytes: Uint8Array): Rec[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const recs: Rec[] = [];
  let cur: Rec | null = null;
  const pos = { i: BINARY_SENTINEL.length };
  while (pos.i < bytes.length) {
    const start = pos.i;
    let code = bytes[pos.i++];
    if (code === 255) {
      if (pos.i + 1 >= bytes.length) break;
      code = dv.getUint16(pos.i, true);
      pos.i += 2;
    }
    let value: string;
    if (code >= 0 && code <= 9) {
      value = readCString(bytes, pos);
    } else if ((code >= 10 && code <= 59) || (code >= 110 && code <= 149) || (code >= 210 && code <= 239) || (code >= 460 && code <= 469) || (code >= 1010 && code <= 1059)) {
      if (pos.i + 8 > bytes.length) break;
      value = String(dv.getFloat64(pos.i, true));
      pos.i += 8;
    } else if ((code >= 60 && code <= 79) || (code >= 170 && code <= 179) || (code >= 270 && code <= 289) || (code >= 370 && code <= 389) || (code >= 400 && code <= 409) || (code >= 1060 && code <= 1070)) {
      if (pos.i + 2 > bytes.length) break;
      value = String(dv.getInt16(pos.i, true));
      pos.i += 2;
    } else if ((code >= 90 && code <= 99) || (code >= 420 && code <= 429) || (code >= 440 && code <= 459) || code === 1071) {
      if (pos.i + 4 > bytes.length) break;
      value = String(dv.getInt32(pos.i, true));
      pos.i += 4;
    } else if (code >= 290 && code <= 299) {
      if (pos.i + 1 > bytes.length) break;
      value = String(bytes[pos.i++]);
    } else if (code >= 310 && code <= 319) {
      if (pos.i >= bytes.length) break;
      const len = bytes[pos.i++];
      if (pos.i + len > bytes.length) break;
      let hex = "";
      for (let k = 0; k < len; k++) hex += bytes[pos.i + k].toString(16).padStart(2, "0");
      pos.i += len;
      value = hex;
    } else if ((code >= 160 && code <= 169)) {
      if (pos.i + 8 > bytes.length) break;
      value = String(Number(dv.getBigInt64(pos.i, true)));
      pos.i += 8;
    } else {
      // 其余按字符串处理（100/102/105/300-369/390-399/410-419/430-439/470-481/999/1000-1009）
      value = readCString(bytes, pos);
    }
    if (code === 0) {
      cur = { type: value.trim(), codes: [], values: [] };
      recs.push(cur);
    } else if (cur) {
      cur.codes.push(code);
      cur.values.push(value);
    }
    if (pos.i <= start) break;
  }
  return recs;
}

/* ───────────────────────── 解析构建器 ───────────────────────── */

interface Style {
  layer: number;
  color: number;
  lw: number;
  dash: number[] | null;
}

interface EntityCtx {
  m: Matrix;
  layerOverride?: number;
  colorOverride?: number;
  depth: number;
}

interface BlockDef {
  base: Point2;
  records: Rec[];
}

class DxfBuilder {
  layers: CadLayerInfo[] = [];
  private layerLtype: string[] = [];
  private layerIndex = new Map<string, number>();
  blocks = new Map<string, BlockDef>();
  ltypes = new Map<string, number[]>();
  shapes: CadShape[] = [];
  texts: CadText[] = [];
  bounds = emptyBounds();
  entityCount = 0;
  truncated = false;
  dropped = new Map<string, number>();
  version = "";
  ltScale = 1;
  activeVportTwist: number | null = null;
  firstVportTwist: number | null = null;

  constructor(private ctx: ParseContext) {}

  layerIdx(name: string): number {
    const key = name.toUpperCase();
    const existing = this.layerIndex.get(key);
    if (existing !== undefined) return existing;
    if (this.layers.length >= MAX_LAYERS) return 0;
    const idx = this.layers.length;
    this.layers.push({ name, color: 0xffffff, visible: true, lineWeight: 0 });
    this.layerLtype.push("");
    this.layerIndex.set(key, idx);
    return idx;
  }

  private setLayer(name: string, info: CadLayerInfo, ltype: string): void {
    const key = name.toUpperCase();
    const existing = this.layerIndex.get(key);
    if (existing !== undefined) {
      this.layers[existing] = info;
      this.layerLtype[existing] = ltype;
      return;
    }
    if (this.layers.length >= MAX_LAYERS) return;
    const idx = this.layers.length;
    this.layers.push(info);
    this.layerLtype.push(ltype);
    this.layerIndex.set(key, idx);
  }

  private addLayerFromTable(b: Bag): void {
    const name = b.str(2, "0").trim() || "0";
    const flags = b.num(70, 0);
    const rawColor = b.num(62, 7);
    const visible = (flags & 1) === 0 && rawColor >= 0;
    const color = aciToRgb(Math.abs(rawColor) || 7);
    const lineWeight = Math.max(0, b.num(370, 0));
    const ltype = b.str(6, "CONTINUOUS").trim().toUpperCase();
    this.setLayer(name, { name, color, visible, lineWeight }, ltype);
  }

  private addVport(b: Bag): void {
    const name = b.str(2, "").trim().toUpperCase();
    const twist = b.num(51, 0) * (Math.PI / 180);
    if (!Number.isFinite(twist)) return;
    if (name.startsWith("*ACTIVE")) this.activeVportTwist = twist;
    else if (this.firstVportTwist === null) this.firstVportTwist = twist;
  }

  private addLtype(b: Bag): void {
    const name = b.str(2, "").trim().toUpperCase();
    if (!name) return;
    const pattern = b.nums(49);
    if (pattern.length > 0) this.ltypes.set(name, pattern);
  }

  private dashPattern(name: string, entityScale: number): number[] | null {
    if (!name || name === "CONTINUOUS" || name === "BYLAYER" || name === "BYBLOCK") return null;
    const lscale = this.ltScale * (entityScale > 0 ? entityScale : 1);
    let raw = this.ltypes.get(name);
    if (!raw) {
      const u = name.toUpperCase();
      if (u.includes("DASH")) raw = [6, -3];
      else if (u.includes("DOT")) raw = [0.5, -2];
      else if (u.includes("CENTER")) raw = [12, -3, 2, -3];
      else if (u.includes("HIDDEN")) raw = [3, -2];
      else if (u.includes("PHANTOM")) raw = [12, -3, 2, -3, 2, -3];
      else return null;
    }
    if (raw.length < 2) return null;
    const out: number[] = [];
    for (const v of raw) {
      const s = Math.abs(v) * lscale;
      out.push(s > 1e-6 ? s : 0.3 * lscale);
    }
    if (out.length % 2 === 1) out.push(out[out.length - 1]);
    return out;
  }

  private resolveStyle(b: Bag, ec: EntityCtx): Style | null {
    const layerName = b.str(8, "0").trim() || "0";
    let layer = this.layerIdx(layerName);
    if (ec.layerOverride !== undefined && layerName === "0") layer = ec.layerOverride;
    const li = this.layers[layer];
    if (!li || !li.visible) return null;
    const ci = b.num(62, 256);
    if (ci < 0) return null;
    const tc = b.num(420, NaN);
    let color: number;
    if (Number.isFinite(tc)) color = tc & 0xffffff;
    else if (ci === 0) color = ec.colorOverride ?? li.color;
    else if (ci === 256) color = li.color;
    else color = aciToRgb(ci);
    let lw = b.num(370, -1);
    if (lw < 0) lw = li.lineWeight > 0 ? li.lineWeight : 0;
    const lt = b.str(6, "BYLAYER").trim().toUpperCase();
    let ltName = lt;
    if (lt === "BYLAYER") ltName = this.layerLtype[layer] ?? "";
    else if (lt === "BYBLOCK") ltName = "";
    const dash = this.dashPattern(ltName, b.num(48, 1));
    return { layer, color, lw, dash };
  }

  drop(type: string): void {
    this.dropped.set(type, (this.dropped.get(type) ?? 0) + 1);
  }

  addShape(style: Style, cmds: PathCmd[], opts: { fill?: boolean; pattern?: boolean } = {}): void {
    if (cmds.length === 0) return;
    if (this.shapes.length >= MAX_SHAPES) {
      this.truncated = true;
      return;
    }
    const bbox = cmdsBBox(cmds);
    if (!bbox.every(Number.isFinite)) return;
    if (bbox[0] === bbox[2] && bbox[1] === bbox[3]) return;
    const shape: CadShape = {
      layer: style.layer,
      color: style.color,
      fill: !!opts.fill,
      cmds,
      bbox
    };
    if (opts.pattern) shape.pattern = true;
    if (style.lw > 0) shape.lineWeight = style.lw;
    if (style.dash) shape.dash = style.dash;
    this.shapes.push(shape);
    this.bounds = unionBounds(this.bounds, bbox);
  }

  addText(style: Style, t: Omit<CadText, "layer" | "color">): void {
    if (this.texts.length >= MAX_TEXTS) {
      this.truncated = true;
      return;
    }
    const item: CadText = { layer: style.layer, color: style.color, ...t };
    this.texts.push(item);
    this.bounds = unionBounds(this.bounds, item.bbox);
  }

  /** 在变换矩阵 m 下输出文字（位置/旋转/字高统一换算到 WCS） */
  emitText(
    style: Style,
    m: Matrix,
    x: number,
    y: number,
    height: number,
    rotation: number,
    text: string,
    align: CadText["align"],
    valign: CadText["valign"],
    widthFactor: number,
    boxWidth: number
  ): void {
    if (!(height > 0) || !text) return;
    const p = applyPoint(m, x, y);
    const det = Math.abs(m.a * m.d - m.b * m.c);
    const s = Math.sqrt(det);
    if (!(s > 1e-9)) return;
    const dirx = Math.cos(rotation);
    const diry = Math.sin(rotation);
    const tx = m.a * dirx + m.c * diry;
    const ty = m.b * dirx + m.d * diry;
    const rot = Math.atan2(ty, tx);
    const h = height * s;
    const bbox = textBBox(p.x, p.y, h, text, align, valign, rot, widthFactor);
    const item: Omit<CadText, "layer" | "color"> = {
      x: p.x,
      y: p.y,
      height: h,
      rotation: rot,
      text,
      align,
      bbox
    };
    if (valign) item.valign = valign;
    if (widthFactor && Math.abs(widthFactor - 1) > 1e-6) item.widthFactor = widthFactor;
    if (boxWidth > 0) item.boxWidth = boxWidth * s;
    this.addText(style, item);
  }

  /* ───────────────────────── 节区 ───────────────────────── */

  parseHeader(r: Rec): void {
    const { codes, values } = r;
    let varName = "";
    for (let k = 0; k < codes.length; k++) {
      if (codes[k] === 9) varName = values[k].trim().toUpperCase();
      else if (varName === "$ACADVER" && codes[k] === 1) this.version = values[k].trim();
      else if (varName === "$LTSCALE" && codes[k] === 40) {
        const v = parseFloat(values[k]);
        if (v > 0) this.ltScale = v;
      }
    }
  }

  parseTables(recs: Rec[], from: number, to: number): void {
    let i = from;
    while (i < to) {
      const r = recs[i];
      if (r.type === "TABLE") {
        const tableName = new Bag(r).str(2, "").trim().toUpperCase();
        let j = i + 1;
        while (j < to && recs[j].type !== "ENDTAB") {
          const entry = recs[j];
          if (tableName === "LAYER" && entry.type === "LAYER") this.addLayerFromTable(new Bag(entry));
          else if (tableName === "LTYPE" && entry.type === "LTYPE") this.addLtype(new Bag(entry));
          else if (tableName === "VPORT" && entry.type === "VPORT") this.addVport(new Bag(entry));
          j++;
        }
        i = j + 1;
      } else {
        i++;
      }
    }
  }

  parseBlocks(recs: Rec[], from: number, to: number): void {
    let i = from;
    while (i < to) {
      const r = recs[i];
      if (r.type === "BLOCK") {
        const b = new Bag(r);
        const name = b.str(2, "").trim().toUpperCase();
        const base = { x: b.num(10, 0), y: b.num(20, 0) };
        let j = i + 1;
        while (j < to && recs[j].type !== "ENDBLK") j++;
        if (name) this.blocks.set(name, { base, records: recs.slice(i + 1, j) });
        i = Math.min(j + 1, to);
      } else {
        i++;
      }
    }
  }

  /* ───────────────────────── 实体遍历 ───────────────────────── */

  parseEntities(recs: Rec[], from: number, to: number, ec: EntityCtx): void {
    let i = from;
    while (i < to) {
      if (this.truncated) return;
      if ((i & 255) === 0) this.ctx.throwIfAborted();
      const rec = recs[i];
      const type = rec.type;
      if (type === "POLYLINE") {
        let j = i + 1;
        const vertices: Rec[] = [];
        while (j < to && recs[j].type === "VERTEX") {
          vertices.push(recs[j]);
          j++;
        }
        if (j < to && recs[j].type === "SEQEND") j++;
        this.buildPolyline(rec, vertices, ec);
        i = j;
        continue;
      }
      switch (type) {
        case "LINE":
          this.buildLine(rec, ec);
          break;
        case "LWPOLYLINE":
          this.buildLwPolyline(rec, ec);
          break;
        case "CIRCLE":
          this.buildCircle(rec, ec);
          break;
        case "ARC":
          this.buildArc(rec, ec);
          break;
        case "ELLIPSE":
          this.buildEllipse(rec, ec);
          break;
        case "SPLINE":
          this.buildSpline(rec, ec);
          break;
        case "TEXT":
          this.buildText(rec, ec);
          break;
        case "MTEXT":
          this.buildMText(rec, ec);
          break;
        case "INSERT":
          this.buildInsert(rec, ec);
          break;
        case "DIMENSION":
          this.buildDimension(rec, ec);
          break;
        case "HATCH":
          this.buildHatch(rec, ec);
          break;
        case "SOLID":
        case "TRACE":
          this.buildQuad(rec, ec);
          break;
        case "3DFACE":
          this.build3DFace(rec, ec);
          break;
        case "LEADER":
          this.buildLeader(rec, ec);
          break;
        case "POINT":
        case "SEQEND":
        case "ATTRIB":
        case "VERTEX":
        case "ENDBLK":
          break;
        default:
          this.drop(type);
          break;
      }
      i++;
    }
  }

  private isPaperSpace(b: Bag, ec: EntityCtx): boolean {
    return ec.depth === 0 && b.num(67, 0) === 1;
  }

  private buildLine(rec: Rec, ec: EntityCtx): void {
    const b = new Bag(rec);
    if (this.isPaperSpace(b, ec)) return;
    const style = this.resolveStyle(b, ec);
    if (!style) return;
    const p1 = applyPoint(ec.m, b.num(10), b.num(20));
    const p2 = applyPoint(ec.m, b.num(11), b.num(21));
    this.addShape(style, [
      { c: "M", x: p1.x, y: p1.y },
      { c: "L", x: p2.x, y: p2.y }
    ]);
    this.entityCount++;
  }

  private buildCircle(rec: Rec, ec: EntityCtx): void {
    const b = new Bag(rec);
    if (this.isPaperSpace(b, ec)) return;
    const style = this.resolveStyle(b, ec);
    if (!style) return;
    const r = b.num(40);
    if (!(r > 0)) return;
    const m = multiply(ec.m, ocsMatrix(b.num(210, 0), b.num(220, 0), b.num(230, 1)));
    const cmds = transformPath(circleCmds(b.num(10), b.num(20), r), m);
    this.addShape(style, cmds);
    this.entityCount++;
  }

  private buildArc(rec: Rec, ec: EntityCtx): void {
    const b = new Bag(rec);
    if (this.isPaperSpace(b, ec)) return;
    const style = this.resolveStyle(b, ec);
    if (!style) return;
    const r = b.num(40);
    if (!(r > 0)) return;
    const m = multiply(ec.m, ocsMatrix(b.num(210, 0), b.num(220, 0), b.num(230, 1)));
    const cmds = transformPath(ellipseArcCmds(b.num(10), b.num(20), r, 0, 0, r, deg(b.num(50)), deg(b.num(51))), m);
    this.addShape(style, cmds);
    this.entityCount++;
  }

  private buildEllipse(rec: Rec, ec: EntityCtx): void {
    const b = new Bag(rec);
    if (this.isPaperSpace(b, ec)) return;
    const style = this.resolveStyle(b, ec);
    if (!style) return;
    const cx = b.num(10);
    const cy = b.num(20);
    const mx = b.num(11);
    const my = b.num(21);
    if (!(Math.hypot(mx, my) > 0)) return;
    const ratio = b.num(40, 1) || 1;
    const nx = -my * ratio;
    const ny = mx * ratio;
    let t0 = b.num(41, 0);
    let t1 = b.num(42, Math.PI * 2);
    if (Math.abs(t1 - t0) < 1e-9) t1 = t0 + Math.PI * 2;
    const cmds = ellipseArcCmds(cx, cy, mx, my, nx, ny, t0, t1);
    if (Math.abs(Math.abs(t1 - t0) - Math.PI * 2) < 1e-3) cmds.push({ c: "Z" });
    this.addShape(style, transformPath(cmds, ec.m));
    this.entityCount++;
  }

  private buildLwPolyline(rec: Rec, ec: EntityCtx): void {
    const b = new Bag(rec);
    if (this.isPaperSpace(b, ec)) return;
    const style = this.resolveStyle(b, ec);
    if (!style) return;
    const closed = (b.num(70, 0) & 1) !== 0;
    const m = multiply(ec.m, ocsMatrix(b.num(210, 0), b.num(220, 0), b.num(230, 1)));
    const verts: PolyVertex[] = [];
    let cur: PolyVertex | null = null;
    for (let k = 0; k < b.rec.codes.length; k++) {
      const code = b.rec.codes[k];
      if (code === 10) {
        if (cur) verts.push(cur);
        cur = { x: toNum(b.rec.values[k]), y: 0, bulge: 0 };
      } else if (code === 20 && cur) {
        cur.y = toNum(b.rec.values[k]);
      } else if (code === 42 && cur) {
        cur.bulge = toNum(b.rec.values[k]);
      }
    }
    if (cur) verts.push(cur);
    if (verts.length < 2) return;
    this.addShape(style, transformPath(polylineCmds(verts, closed), m));
    this.entityCount++;
  }

  private buildPolyline(rec: Rec, vertexRecs: Rec[], ec: EntityCtx): void {
    const b = new Bag(rec);
    if (this.isPaperSpace(b, ec)) return;
    const style = this.resolveStyle(b, ec);
    if (!style) return;
    const flags = b.num(70, 0);
    if (flags & 16 || flags & 64) {
      this.drop("POLYLINE(网格)");
      return;
    }
    const is3d = (flags & 8) !== 0;
    const closed = (flags & 1) !== 0;
    const m = is3d ? ec.m : multiply(ec.m, ocsMatrix(b.num(210, 0), b.num(220, 0), b.num(230, 1)));
    const verts: PolyVertex[] = [];
    for (const vr of vertexRecs) {
      const vb = new Bag(vr);
      if ((vb.num(70, 0) & 128) !== 0) continue;
      verts.push({ x: vb.num(10), y: vb.num(20), bulge: is3d ? 0 : vb.num(42, 0) });
    }
    if (verts.length < 2) return;
    this.addShape(style, transformPath(polylineCmds(verts, closed), m));
    this.entityCount++;
  }

  private buildSpline(rec: Rec, ec: EntityCtx): void {
    const b = new Bag(rec);
    if (this.isPaperSpace(b, ec)) return;
    const style = this.resolveStyle(b, ec);
    if (!style) return;
    const degree = Math.max(1, Math.min(10, Math.floor(b.num(71, 3))));
    const flags = b.num(70, 0);
    const xs = b.nums(10);
    const ys = b.nums(20);
    const controlPoints: Point2[] = [];
    for (let i = 0; i < Math.min(xs.length, ys.length); i++) controlPoints.push({ x: xs[i], y: ys[i] });
    const fx = b.nums(11);
    const fy = b.nums(21);
    const fitPoints: Point2[] = [];
    for (let i = 0; i < Math.min(fx.length, fy.length); i++) fitPoints.push({ x: fx[i], y: fy[i] });
    const cmds = splineCmds({
      degree,
      knots: b.nums(40),
      controlPoints,
      weights: b.nums(41),
      closed: (flags & 1) !== 0,
      rational: (flags & 4) !== 0,
      periodic: (flags & 2) !== 0,
      fitPoints
    });
    if (cmds.length < 2) return;
    this.addShape(style, transformPath(cmds, ec.m));
    this.entityCount++;
  }

  private buildText(rec: Rec, ec: EntityCtx): void {
    const b = new Bag(rec);
    if (this.isPaperSpace(b, ec)) return;
    const style = this.resolveStyle(b, ec);
    if (!style) return;
    const height = b.num(40, 2.5);
    const text = cleanAcadText(b.str(1, ""));
    if (!text || !(height > 0)) return;
    const halign = b.num(72, 0);
    const valign = b.num(73, 0);
    let align: CadText["align"] = "left";
    let useAlignPoint = false;
    if (halign === 1 || halign === 4) {
      align = "center";
      useAlignPoint = true;
    } else if (halign === 2) {
      align = "right";
      useAlignPoint = true;
    }
    if (valign > 0) useAlignPoint = true;
    const px = useAlignPoint && b.has(11) ? b.num(11) : b.num(10);
    const py = useAlignPoint && b.has(21) ? b.num(21) : b.num(20);
    const val: CadText["valign"] = valign === 3 ? "top" : valign === 2 ? "middle" : valign === 1 ? "bottom" : undefined;
    const wf = b.num(41, 1) || 1;
    const m = multiply(ec.m, ocsMatrix(b.num(210, 0), b.num(220, 0), b.num(230, 1)));
    this.emitText(style, m, px, py, height, deg(b.num(50, 0)), text, align, val, wf, 0);
    this.entityCount++;
  }

  private buildMText(rec: Rec, ec: EntityCtx): void {
    const b = new Bag(rec);
    if (this.isPaperSpace(b, ec)) return;
    const style = this.resolveStyle(b, ec);
    if (!style) return;
    const height = b.num(40, 2.5);
    if (!(height > 0)) return;
    let raw = "";
    for (let k = 0; k < b.rec.codes.length; k++) {
      const c = b.rec.codes[k];
      if (c === 3 || c === 1) raw += b.rec.values[k];
    }
    let text = cleanMText(raw);
    if (!text) return;
    const attach = Math.floor(b.num(71, 1));
    const align: CadText["align"] = attach % 3 === 1 ? "left" : attach % 3 === 2 ? "center" : "right";
    const valign: CadText["valign"] = attach <= 3 ? "top" : attach <= 6 ? "middle" : "bottom";
    let rot = deg(b.num(50, 0));
    if (!b.has(50) && (b.has(11) || b.has(21))) rot = Math.atan2(b.num(21, 0), b.num(11, 0));
    const boxWidth = b.num(41, 0);
    if (boxWidth > 0) text = wrapMText(text, boxWidth, height);
    const m = multiply(ec.m, ocsMatrix(b.num(210, 0), b.num(220, 0), b.num(230, 1)));
    this.emitText(style, m, b.num(10), b.num(20), height, rot, text, align, valign, 1, boxWidth);
    this.entityCount++;
  }

  private buildInsert(rec: Rec, ec: EntityCtx): void {
    const b = new Bag(rec);
    if (this.isPaperSpace(b, ec)) return;
    const style = this.resolveStyle(b, ec);
    if (!style) return;
    if (ec.depth >= MAX_BLOCK_DEPTH) {
      this.truncated = true;
      return;
    }
    const name = b.str(2, "").trim().toUpperCase();
    const block = this.blocks.get(name);
    if (!block) {
      this.drop("INSERT(缺块)");
      return;
    }
    const ins = applyPoint(ocsMatrix(b.num(210, 0), b.num(220, 0), b.num(230, 1)), b.num(10), b.num(20));
    const sx = b.num(41, 1) || 1;
    const sy = b.num(42, 1) || 1;
    const rot = deg(b.num(50, 0));
    const cols = Math.max(1, Math.min(200, Math.floor(b.num(70, 1))));
    const rows = Math.max(1, Math.min(200, Math.floor(b.num(71, 1))));
    const spx = b.num(44, 0);
    const spy = b.num(45, 0);
    const child: EntityCtx = {
      m: ec.m,
      layerOverride: style.layer,
      colorOverride: style.color,
      depth: ec.depth + 1
    };
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (this.truncated || this.shapes.length >= MAX_SHAPES) {
          this.truncated = true;
          return;
        }
        const local = multiply(
          translate(ins.x, ins.y),
          multiply(rotate(rot), multiply(translate(c * spx, r * spy), multiply(scale(sx, sy), translate(-block.base.x, -block.base.y))))
        );
        child.m = multiply(ec.m, local);
        this.parseEntities(block.records, 0, block.records.length, child);
      }
    }
    this.entityCount++;
  }

  private buildDimension(rec: Rec, ec: EntityCtx): void {
    const b = new Bag(rec);
    if (this.isPaperSpace(b, ec)) return;
    const style = this.resolveStyle(b, ec);
    if (!style) return;
    if (ec.depth >= MAX_BLOCK_DEPTH) return;
    const name = b.str(2, "").trim().toUpperCase();
    const block = this.blocks.get(name);
    if (!block) {
      this.drop("DIMENSION(无块)");
      return;
    }
    const child: EntityCtx = {
      m: ec.m,
      layerOverride: style.layer,
      colorOverride: style.color,
      depth: ec.depth + 1
    };
    this.parseEntities(block.records, 0, block.records.length, child);
    this.entityCount++;
  }

  private buildQuad(rec: Rec, ec: EntityCtx): void {
    const b = new Bag(rec);
    if (this.isPaperSpace(b, ec)) return;
    const style = this.resolveStyle(b, ec);
    if (!style) return;
    const m = multiply(ec.m, ocsMatrix(b.num(210, 0), b.num(220, 0), b.num(230, 1)));
    const p0: Point2 = { x: b.num(10), y: b.num(20) };
    const p1: Point2 = { x: b.num(11), y: b.num(21) };
    const p2: Point2 = { x: b.num(12), y: b.num(22) };
    const hasFourth = b.has(13) || b.has(23);
    const p3: Point2 = { x: b.num(13, p2.x), y: b.num(23, p2.y) };
    const cmds = transformPath(quadFillCmds(p0, p1, p2, p3, hasFourth), m);
    this.addShape(style, cmds, { fill: true });
    this.entityCount++;
  }

  private build3DFace(rec: Rec, ec: EntityCtx): void {
    const b = new Bag(rec);
    if (this.isPaperSpace(b, ec)) return;
    const style = this.resolveStyle(b, ec);
    if (!style) return;
    const pts: Point2[] = [
      applyPoint(ec.m, b.num(10), b.num(20)),
      applyPoint(ec.m, b.num(11), b.num(21)),
      applyPoint(ec.m, b.num(12), b.num(22))
    ];
    if (b.has(13) || b.has(23)) pts.push(applyPoint(ec.m, b.num(13), b.num(23)));
    const cmds: PathCmd[] = [{ c: "M", x: pts[0].x, y: pts[0].y }];
    for (let k = 1; k < pts.length; k++) cmds.push({ c: "L", x: pts[k].x, y: pts[k].y });
    cmds.push({ c: "Z" });
    this.addShape(style, cmds);
    this.entityCount++;
  }

  private buildLeader(rec: Rec, ec: EntityCtx): void {
    const b = new Bag(rec);
    if (this.isPaperSpace(b, ec)) return;
    const style = this.resolveStyle(b, ec);
    if (!style) return;
    const xs = b.nums(10);
    const ys = b.nums(20);
    const pts: Point2[] = [];
    for (let k = 0; k < Math.min(xs.length, ys.length); k++) pts.push(applyPoint(ec.m, xs[k], ys[k]));
    if (pts.length < 2) return;
    const cmds: PathCmd[] = [{ c: "M", x: pts[0].x, y: pts[0].y }];
    for (let k = 1; k < pts.length; k++) cmds.push({ c: "L", x: pts[k].x, y: pts[k].y });
    this.addShape(style, cmds);
    this.entityCount++;
  }

  private buildHatch(rec: Rec, ec: EntityCtx): void {
    const b = new Bag(rec);
    if (this.isPaperSpace(b, ec)) return;
    const style = this.resolveStyle(b, ec);
    if (!style) return;
    const codes = b.rec.codes;
    const values = b.rec.values;
    const num = (k: number): number => toNum(values[k]);
    const int = (k: number): number => Math.round(num(k));
    let i = 0;
    while (i < codes.length && codes[i] !== 91) i++;
    if (i >= codes.length) return;
    const pathCount = Math.min(4096, Math.max(0, int(i)));
    i++;
    const m = multiply(ec.m, ocsMatrix(b.num(210, 0), b.num(220, 0), b.num(230, 1)));
    const allCmds: PathCmd[] = [];
    for (let p = 0; p < pathCount && i < codes.length; p++) {
      if (codes[i] !== 92) break;
      const flags = int(i);
      i++;
      if ((flags & 2) !== 0) {
        // 多段线边界路径
        let closed = true;
        let nv = 0;
        while (i < codes.length && codes[i] !== 93) {
          if (codes[i] === 73) closed = int(i) !== 0;
          i++;
        }
        if (i < codes.length && codes[i] === 93) {
          nv = Math.max(0, int(i));
          i++;
        }
        const verts: PolyVertex[] = [];
        let cur: PolyVertex | null = null;
        for (let k = 0; k < nv && i < codes.length; ) {
          if (codes[i] === 10) {
            if (cur) verts.push(cur);
            cur = { x: num(i), y: 0, bulge: 0 };
            i++;
            if (i < codes.length && codes[i] === 20) {
              cur.y = num(i);
              i++;
            }
            if (i < codes.length && codes[i] === 42) {
              cur.bulge = num(i);
              i++;
            }
            k++;
          } else {
            i++;
          }
        }
        if (cur) verts.push(cur);
        if (verts.length >= 2) allCmds.push(...polylineCmds(verts, closed));
      } else {
        let edgeCount = 0;
        if (i < codes.length && codes[i] === 93) {
          edgeCount = Math.max(0, int(i));
          i++;
        }
        for (let e = 0; e < edgeCount && i < codes.length; e++) {
          if (codes[i] !== 72) break;
          const etype = int(i);
          i++;
          const take = (code: number): number => {
            if (i < codes.length && codes[i] === code) {
              const v = num(i);
              i++;
              return v;
            }
            return NaN;
          };
          if (etype === 1) {
            const x1 = take(10);
            const y1 = take(20);
            const x2 = take(11);
            const y2 = take(21);
            if (Number.isFinite(x1) && Number.isFinite(y1) && Number.isFinite(x2) && Number.isFinite(y2)) {
              allCmds.push({ c: "M", x: x1, y: y1 }, { c: "L", x: x2, y: y2 });
            }
          } else if (etype === 2) {
            const cx = take(10);
            const cy = take(20);
            const r = take(40);
            const a0 = take(50);
            const a1 = take(51);
            const ccw = take(73);
            if (Number.isFinite(cx) && Number.isFinite(cy) && r > 0) {
              let arc = ellipseArcCmds(cx, cy, r, 0, 0, r, deg(a0 || 0), deg(a1 || 0));
              if (Number.isFinite(ccw) && ccw === 0) {
                // 顺时针：反转参数方向
                arc = ellipseArcCmds(cx, cy, r, 0, 0, r, deg(a1 || 0), deg(a0 || 0));
              }
              allCmds.push(...arc);
            }
          } else if (etype === 3) {
            const cx = take(10);
            const cy = take(20);
            const mx = take(11);
            const my = take(21);
            const ratio = take(40) || 1;
            const a0 = take(50);
            const a1 = take(51);
            const ccw = take(73);
            if (Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(mx) && Number.isFinite(my)) {
              const nx = -my * ratio;
              const ny = mx * ratio;
              let arc = ellipseArcCmds(cx, cy, mx, my, nx, ny, deg(a0 || 0), deg(a1 || 0));
              if (Number.isFinite(ccw) && ccw === 0) {
                arc = ellipseArcCmds(cx, cy, mx, my, nx, ny, deg(a1 || 0), deg(a0 || 0));
              }
              allCmds.push(...arc);
            }
          } else if (etype === 4) {
            const degree = Math.max(1, Math.min(10, Math.floor(take(94) || 3)));
            take(73);
            take(74);
            const knotsCount = Math.max(0, Math.floor(take(95) || 0));
            const knots: number[] = [];
            for (let k = 0; k < knotsCount; k++) knots.push(take(40));
            const ctrlCount = Math.max(0, Math.floor(take(96) || 0));
            const cps: Point2[] = [];
            for (let k = 0; k < ctrlCount; k++) {
              const x = take(10);
              const y = take(20);
              if (Number.isFinite(x) && Number.isFinite(y)) cps.push({ x, y });
              while (i < codes.length && codes[i] === 42) i++;
            }
            // 跳过拟合点与切向量，直到 97/72/92 结构码
            let fitCount = 0;
            if (i < codes.length && codes[i] === 97) {
              fitCount = Math.max(0, int(i));
              i++;
              for (let k = 0; k < fitCount; k++) {
                take(11);
                take(21);
              }
            }
            take(12);
            take(22);
            take(13);
            take(23);
            const cmds = splineCmds({
              degree,
              knots,
              controlPoints: cps,
              weights: [],
              closed: false,
              rational: false,
              periodic: false,
              fitPoints: []
            });
            allCmds.push(...cmds);
          } else {
            break;
          }
        }
      }
      // 跳过源边界对象句柄（97 + 若干 330）
      if (i < codes.length && codes[i] === 97) {
        const cnt = Math.max(0, int(i));
        i++;
        for (let k = 0; k < cnt && i < codes.length && codes[i] === 330; k++) i++;
      }
    }
    if (allCmds.length === 0) return;
    const solid = b.num(70, 0) === 1;
    this.addShape(style, transformPath(allCmds, m), { fill: true, pattern: !solid });
    this.entityCount++;
  }
}

/* ───────────────────────── 入口 ───────────────────────── */

/** DXF 探测：扩展名或文件头结构确认 */
export function detectDxf(buf: ArrayBuffer, hint: DetectHint = {}): number {
  const bytes = new Uint8Array(buf);
  if (isBinaryDxf(bytes)) return 100;
  const ext = hint.ext?.toLowerCase();
  if (ext === "dxf") return 100;
  const len = Math.min(bytes.length, 512);
  let head = "";
  for (let i = 0; i < len; i++) head += String.fromCharCode(bytes[i]);
  if (/^\s*0\s*[\r\n]+\s*SECTION\s*[\r\n]/i.test(head) && /HEADER|ENTITIES/i.test(head)) return 90;
  return 0;
}

export function parseDxf(buf: ArrayBuffer, ctx: ParseContext): CadDoc {
  const bytes = new Uint8Array(buf);
  if (bytes.length === 0) throw new OpenLoomFileViewerError("CORRUPT", "DXF 文件为空");
  try {
    ctx.progress(0.05, "正在读取 DXF 记录…");
    const recs = isBinaryDxf(bytes) ? splitBinaryRecords(bytes) : splitRecords(decodeDxfText(bytes));
    if (recs.length === 0) throw new OpenLoomFileViewerError("CORRUPT", "未找到有效的 DXF 记录");
    const builder = new DxfBuilder(ctx);
    let foundEntities = false;
    let i = 0;
    while (i < recs.length) {
      const r = recs[i];
      if (r.type === "SECTION") {
        const sectionName = new Bag(r).str(2, "").trim().toUpperCase();
        let end = i + 1;
        while (end < recs.length && recs[end].type !== "ENDSEC") end++;
        if (sectionName === "HEADER") {
          builder.parseHeader(r);
        } else if (sectionName === "TABLES") {
          builder.parseTables(recs, i + 1, end);
        } else if (sectionName === "BLOCKS") {
          builder.parseBlocks(recs, i + 1, end);
        } else if (sectionName === "ENTITIES") {
          foundEntities = true;
          builder.parseEntities(recs, i + 1, end, { m: identity(), depth: 0 });
        }
        i = end + 1;
      } else {
        i++;
      }
    }
    if (!foundEntities && builder.blocks.size === 0) {
      throw new OpenLoomFileViewerError("CORRUPT", "DXF 文件缺少 ENTITIES 节");
    }
    ctx.progress(0.9, "正在整理图纸实体…");
    if (builder.layers.length === 0) builder.layerIdx("0");
    const notices: CadNotice[] = [];
    if (builder.dropped.size > 0) {
      const sorted = [...builder.dropped.entries()].sort((a, b) => b[1] - a[1]);
      const total = sorted.reduce((s, [, c]) => s + c, 0);
      const names = sorted
        .slice(0, MAX_DROPPED_TYPES - 1)
        .map(([t, c]) => `${t}×${c}`)
        .join("、");
      notices.push({ code: "cad.dropped", message: `已跳过 ${total} 个暂不支持的实体（${names}${sorted.length > MAX_DROPPED_TYPES - 1 ? " 等" : ""}）` });
    }
    if (builder.truncated) {
      notices.push({ code: "cad.truncated", message: "图元数量超过上限，已截断部分内容" });
    }
    if (builder.shapes.length === 0 && builder.texts.length === 0) {
      notices.push({ code: "cad.empty", message: "图纸中没有可显示的二维图元" });
    }
    const bounds = builder.bounds.every(Number.isFinite) ? builder.bounds : [0, 0, 0, 0];
    const doc: CadDoc = {
      format: DXF_FORMAT,
      version: builder.version || undefined,
      layers: builder.layers,
      shapes: builder.shapes,
      texts: builder.texts,
      bounds: bounds as [number, number, number, number],
      entityCount: builder.entityCount
    };
    if (notices.length > 0) {
      doc.notices = notices;
      for (const n of notices) ctx.warn(n.code, n.message);
    }
    const twist = builder.activeVportTwist ?? builder.firstVportTwist;
    if (twist !== null) applyViewTwist(doc, twist);
    ctx.progress(1, "DXF 解析完成");
    return doc;
  } catch (err) {
    if (err instanceof OpenLoomFileViewerError) throw err;
    throw new OpenLoomFileViewerError("CORRUPT", `DXF 解析失败：${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
}
