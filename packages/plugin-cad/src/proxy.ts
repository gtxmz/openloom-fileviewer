/**
 * DWG 代理图形（Proxy Graphics）二进制解码。
 * 格式：8 字节头（total_size、record_count，小端 u32）后接若干记录，
 * 每条记录 8 字节头（size、type，小端 u32）加 payload。坐标按 4×4 变换栈处理。
 */
import type { PathCmd } from "@open-loom.com/fileviewer-core";
import { ellipseArcCmds, polylineCmds, type Point2, type PolyVertex } from "./geometry";

export interface ProxyShapeItem {
  cmds: PathCmd[];
  fill: boolean;
  color: number | null;
  trueColor: number | null;
}

export interface ProxyTextItem {
  x: number;
  y: number;
  height: number;
  rotation: number;
  widthFactor: number;
  text: string;
  color: number | null;
  trueColor: number | null;
}

export interface ProxyDecodeResult {
  shapes: ProxyShapeItem[];
  texts: ProxyTextItem[];
  types: Record<string, number>;
  skipped: number;
  truncated: boolean;
}

const MAX_PRIMITIVES = 50_000;
const MAX_POINTS = 200_000;
const decoderCache = new Map<string, TextDecoder | null>();

function getDecoder(enc: string): TextDecoder | null {
  if (decoderCache.has(enc)) return decoderCache.get(enc) ?? null;
  let dec: TextDecoder | null = null;
  try {
    dec = new TextDecoder(enc, { fatal: true });
  } catch {
    dec = null;
  }
  decoderCache.set(enc, dec);
  return dec;
}

function decodeLegacy(raw: Uint8Array, codepage: number): string {
  if (raw.length === 0) return "";
  let ascii = true;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] >= 0x80) {
      ascii = false;
      break;
    }
  }
  if (ascii) {
    let out = "";
    for (let i = 0; i < raw.length; i += 0x8000) {
      out += String.fromCharCode(...raw.subarray(i, i + 0x8000));
    }
    return out;
  }
  const order =
    codepage === 37
      ? ["shift_jis", "utf-8", "gb18030", "windows-1252"]
      : codepage === 38
        ? ["gb18030", "utf-8", "shift_jis", "windows-1252"]
        : ["utf-8", codepage === 30 ? "windows-1252" : "gb18030", "shift_jis", "windows-1252"];
  for (const enc of order) {
    const dec = getDecoder(enc);
    if (!dec) continue;
    try {
      return dec.decode(raw);
    } catch {
      /* 尝试下一种编码 */
    }
  }
  let out = "";
  for (let i = 0; i < raw.length; i += 0x8000) {
    out += String.fromCharCode(...raw.subarray(i, i + 0x8000));
  }
  return out;
}

class Reader {
  private readonly view: DataView;
  private readonly end: number;
  pos = 0;

  constructor(
    private readonly data: Uint8Array,
    private readonly codepage: number
  ) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    this.end = data.length;
  }

  u32(): number {
    this.need(4);
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }

  i32(): number {
    this.need(4);
    const v = this.view.getInt32(this.pos, true);
    this.pos += 4;
    return v;
  }

  f64(): number {
    this.need(8);
    const v = this.view.getFloat64(this.pos, true);
    this.pos += 8;
    return v;
  }

  u16(): number {
    this.need(2);
    const v = this.view.getUint16(this.pos, true);
    this.pos += 2;
    return v;
  }

  point(): Vec3 {
    return { x: this.f64(), y: this.f64(), z: this.f64() };
  }

  byteString(): string {
    const start = this.pos;
    let end = start;
    while (end < this.end && this.data[end] !== 0) end++;
    const raw = this.data.subarray(start, end);
    this.pos = end < this.end ? end + 1 : end;
    this.align4();
    return decodeLegacy(raw, this.codepage);
  }

  unicodeString(): string {
    const start = this.pos;
    let end = start;
    while (end + 1 < this.end && (this.data[end] !== 0 || this.data[end + 1] !== 0)) end += 2;
    let out = "";
    for (let p = start; p < end; p += 2) {
      const cu = this.data[p] | (this.data[p + 1] << 8);
      out += String.fromCharCode(cu);
    }
    this.pos = end + 1 < this.end ? end + 2 : end;
    this.align4();
    return out;
  }

  private need(n: number): void {
    if (n < 0 || this.pos + n > this.end) throw new RangeError("代理图形读取越界");
  }

  private align4(): void {
    const pad = (4 - (this.pos & 3)) & 3;
    if (pad > 0 && this.pos + pad <= this.end) this.pos += pad;
  }
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

type Mat4 = number[];

function identity4(): Mat4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

function mul4(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16);
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      out[r * 4 + c] =
        a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + a[r * 4 + 3] * b[12 + c];
    }
  }
  return out;
}

function applyMat(m: Mat4, p: Vec3): Vec3 {
  return {
    x: m[0] * p.x + m[1] * p.y + m[2] * p.z + m[3],
    y: m[4] * p.x + m[5] * p.y + m[6] * p.z + m[7],
    z: m[8] * p.x + m[9] * p.y + m[10] * p.z + m[11]
  };
}

function applyDir(m: Mat4, p: Vec3): Vec3 {
  return {
    x: m[0] * p.x + m[1] * p.y + m[2] * p.z,
    y: m[4] * p.x + m[5] * p.y + m[6] * p.z,
    z: m[8] * p.x + m[9] * p.y + m[10] * p.z
  };
}

function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z);
  if (!(len > 1e-12)) return { x: 0, y: 0, z: 1 };
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x
  };
}

function scaleVec(v: Vec3, s: number): Vec3 {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

function basisForNormal(normal: Vec3): { u: Vec3; v: Vec3 } {
  const n = normalize(normal);
  const ref: Vec3 = Math.abs(n.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  const u = normalize(cross(n, ref));
  const v = cross(n, u);
  return { u, v };
}

function circleFrom3Points(
  a: Point2,
  b: Point2,
  c: Point2
): { cx: number; cy: number; r: number; a1: number; a2: number; a3: number } | null {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < 1e-12) return null;
  const aa = a.x * a.x + a.y * a.y;
  const bb = b.x * b.x + b.y * b.y;
  const cc = c.x * c.x + c.y * c.y;
  const cx = (aa * (b.y - c.y) + bb * (c.y - a.y) + cc * (a.y - b.y)) / d;
  const cy = (aa * (c.x - b.x) + bb * (a.x - c.x) + cc * (b.x - a.x)) / d;
  const r = Math.hypot(a.x - cx, a.y - cy);
  if (!(r > 1e-12)) return null;
  const a1 = Math.atan2(a.y - cy, a.x - cx);
  const a2 = Math.atan2(b.y - cy, b.x - cx);
  const a3 = Math.atan2(c.y - cy, c.x - cx);
  return { cx, cy, r, a1, a2, a3 };
}

function mod2pi(a: number): number {
  let v = a % (Math.PI * 2);
  if (v < 0) v += Math.PI * 2;
  return v;
}

/** 由三点生成圆弧路径（经过中点 b），方向无关紧要 */
function arcThrough3Points(a: Point2, b: Point2, c: Point2): PathCmd[] {
  const circle = circleFrom3Points(a, b, c);
  if (!circle) return [];
  const { cx, cy, r, a1, a2, a3 } = circle;
  const ccw13 = mod2pi(a3 - a1);
  const ccw12 = mod2pi(a2 - a1);
  let t0: number;
  let t1: number;
  if (ccw12 <= ccw13 + 1e-9) {
    t0 = a1;
    t1 = a1 + ccw13;
  } else {
    // 顺时针弧 = 从 c 逆时针回到 a
    t0 = a3;
    t1 = a3 + mod2pi(a1 - a3);
  }
  if (Math.abs(t1 - t0) < 1e-9) return [];
  return ellipseArcCmds(cx, cy, r, 0, 0, r, t0, t1);
}

export function decodeProxyGraphics(data: Uint8Array | null, codepage: number): ProxyDecodeResult | null {
  if (!data || data.length < 8) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const total = view.getUint32(0, true);
  const recordCount = view.getUint32(4, true);
  if (total < 8 || recordCount <= 0 || recordCount > 1_000_000) return null;
  const limit = Math.min(total, data.length);
  if (limit < 8) return null;

  const result: ProxyDecodeResult = { shapes: [], texts: [], types: {}, skipped: 0, truncated: false };
  let fill = false;
  let color: number | null = null;
  let trueColor: number | null = null;
  const stack: Mat4[] = [identity4()];

  const cur = (): Mat4 => stack[stack.length - 1];

  const pushShape = (cmds: PathCmd[], filled: boolean): void => {
    if (cmds.length === 0) return;
    if (result.shapes.length >= MAX_PRIMITIVES) {
      result.truncated = true;
      return;
    }
    result.shapes.push({ cmds, fill: filled, color, trueColor });
  };

  const pushText = (height: number, wf: number, text: string, pos: Vec3, dir: Vec3): void => {
    if (result.texts.length >= MAX_PRIMITIVES) {
      result.truncated = true;
      return;
    }
    if (!(height > 0) || !text) return;
    const m = cur();
    const p = applyMat(m, pos);
    const d = applyDir(m, dir);
    const rotation = Number.isFinite(d.x) && Number.isFinite(d.y) && (Math.abs(d.x) > 1e-12 || Math.abs(d.y) > 1e-12) ? Math.atan2(d.y, d.x) : 0;
    const sx = Math.hypot(m[0], m[4], m[8]);
    const sy = Math.hypot(m[1], m[5], m[9]);
    const s = (sx + sy) / 2;
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
    result.texts.push({
      x: p.x,
      y: p.y,
      height: height * (s > 1e-9 ? s : 1),
      rotation,
      widthFactor: wf > 0 && Number.isFinite(wf) ? wf : 1,
      text,
      color,
      trueColor
    });
  };

  const transform2 = (p: Vec3): Point2 => {
    const q = applyMat(cur(), p);
    return { x: q.x, y: q.y };
  };

  const addCircle = (center: Vec3, radius: number, normal: Vec3): void => {
    if (!(radius > 0)) return;
    const { u, v } = basisForNormal(normal);
    const m = cur();
    const c = applyMat(m, center);
    const uu = applyDir(m, scaleVec(u, radius));
    const vv = applyDir(m, scaleVec(v, radius));
    const cmds = ellipseArcCmds(c.x, c.y, uu.x, uu.y, vv.x, vv.y, 0, Math.PI * 2);
    cmds.push({ c: "Z" });
    pushShape(cmds, false);
  };

  const addArc = (center: Vec3, radius: number, normal: Vec3, startDir: Vec3, sweep: number): void => {
    if (!(radius > 0) || !Number.isFinite(sweep) || Math.abs(sweep) < 1e-9) return;
    let sdLen = Math.hypot(startDir.x, startDir.y, startDir.z);
    if (!(sdLen > 1e-12)) sdLen = 1;
    const sd: Vec3 = { x: startDir.x / sdLen, y: startDir.y / sdLen, z: startDir.z / sdLen };
    const n = normalize(normal);
    const v = cross(n, sd);
    const m = cur();
    const c = applyMat(m, center);
    const uu = applyDir(m, scaleVec(sd, radius));
    const vv = applyDir(m, scaleVec(v, radius));
    const t0 = sweep >= 0 ? 0 : sweep;
    const t1 = sweep >= 0 ? sweep : 0;
    pushShape(ellipseArcCmds(c.x, c.y, uu.x, uu.y, vv.x, vv.y, t0, t1), false);
  };

  const addPolylinePoints = (pts: Point2[], closed: boolean, filled: boolean): void => {
    if (pts.length < 2) return;
    const verts: PolyVertex[] = pts.map((p) => ({ x: p.x, y: p.y }));
    pushShape(polylineCmds(verts, closed), filled);
  };

  const handleRecord = (type: number, payload: Uint8Array): void => {
    const r = new Reader(payload, codepage);
    switch (type) {
      case 1: // Extents
        return;
      case 2: {
        const center = r.point();
        const radius = r.f64();
        const normal = r.point();
        addCircle(center, radius, normal);
        return;
      }
      case 3: {
        const a = r.point();
        const b = r.point();
        const c = r.point();
        const circle = circleFrom3Points(transform2(a), transform2(b), transform2(c));
        if (!circle) return;
        pushShape(ellipseArcCmds(circle.cx, circle.cy, circle.r, 0, 0, circle.r, 0, Math.PI * 2), false);
        return;
      }
      case 4: {
        const center = r.point();
        const radius = r.f64();
        const normal = r.point();
        const startDir = r.point();
        const sweep = r.f64();
        r.u32(); // arc_type
        addArc(center, radius, normal, startDir, sweep);
        return;
      }
      case 5: {
        const a = r.point();
        const b = r.point();
        const c = r.point();
        r.u32(); // arc_type
        pushShape(arcThrough3Points(transform2(a), transform2(b), transform2(c)), false);
        return;
      }
      case 6: {
        const count = r.u32();
        if (count > MAX_POINTS) throw new RangeError("代理多段线顶点过多");
        const pts: Point2[] = [];
        for (let i = 0; i < count; i++) pts.push(transform2(r.point()));
        addPolylinePoints(pts, false, false);
        return;
      }
      case 7: {
        const count = r.u32();
        if (count > MAX_POINTS) throw new RangeError("代理多边形顶点过多");
        const pts: Point2[] = [];
        for (let i = 0; i < count; i++) pts.push(transform2(r.point()));
        addPolylinePoints(pts, true, fill);
        return;
      }
      case 32: {
        const count = r.u32();
        if (count > MAX_POINTS) throw new RangeError("代理多段线顶点过多");
        const pts: Point2[] = [];
        for (let i = 0; i < count; i++) pts.push(transform2(r.point()));
        r.point(); // normal
        addPolylinePoints(pts, false, false);
        return;
      }
      case 8: {
        const rows = r.u32();
        const cols = r.u32();
        if (rows === 0 || cols === 0 || rows * cols > MAX_POINTS) throw new RangeError("代理网格过大");
        const grid: Point2[][] = [];
        for (let i = 0; i < rows; i++) {
          const row: Point2[] = [];
          for (let j = 0; j < cols; j++) row.push(transform2(r.point()));
          grid.push(row);
        }
        const cmds: PathCmd[] = [];
        for (let i = 0; i < rows; i++) {
          if (cols > 1) {
            cmds.push({ c: "M", x: grid[i][0].x, y: grid[i][0].y });
            for (let j = 1; j < cols; j++) cmds.push({ c: "L", x: grid[i][j].x, y: grid[i][j].y });
          }
        }
        for (let j = 0; j < cols; j++) {
          if (rows > 1) {
            cmds.push({ c: "M", x: grid[0][j].x, y: grid[0][j].y });
            for (let i = 1; i < rows; i++) cmds.push({ c: "L", x: grid[i][j].x, y: grid[i][j].y });
          }
        }
        pushShape(cmds, false);
        return;
      }
      case 9: {
        const vcount = r.u32();
        if (vcount > MAX_POINTS) throw new RangeError("代理壳体顶点过多");
        const verts: Vec3[] = [];
        for (let i = 0; i < vcount; i++) verts.push(r.point());
        const fcount = r.u32();
        if (fcount > MAX_POINTS * 4) throw new RangeError("代理壳体面过多");
        const faces: number[] = [];
        for (let i = 0; i < fcount; i++) faces.push(r.i32());
        const cmds: PathCmd[] = [];
        let face: number[] = [];
        const flushFace = (): void => {
          if (face.length >= 2) {
            for (let i = 0; i < face.length; i++) {
              const a = verts[face[i]];
              const b = verts[face[(i + 1) % face.length]];
              if (!a || !b) continue;
              const pa = transform2(a);
              const pb = transform2(b);
              cmds.push({ c: "M", x: pa.x, y: pa.y });
              cmds.push({ c: "L", x: pb.x, y: pb.y });
            }
          }
          face = [];
        };
        for (const idx of faces) {
          if (idx < 0) {
            flushFace();
            continue;
          }
          face.push(idx);
          if (face.length > 64) flushFace();
        }
        flushFace();
        pushShape(cmds, false);
        return;
      }
      case 10: {
        const pos = r.point();
        r.point(); // normal
        const dir = r.point();
        const height = r.f64();
        const wf = r.f64();
        r.f64(); // oblique
        const text = r.byteString();
        pushText(height, wf, text, pos, dir);
        return;
      }
      case 11: {
        const pos = r.point();
        r.point(); // normal
        const dir = r.point();
        const text = r.byteString();
        r.i32(); // declared length
        r.i32(); // processing mode
        const height = r.f64();
        const wf = r.f64();
        r.f64(); // oblique
        r.f64(); // tracking
        for (let i = 0; i < 5; i++) r.u32();
        r.byteString(); // font
        r.byteString(); // bigfont
        pushText(height, wf, text, pos, dir);
        return;
      }
      case 14: {
        const idx = r.u32();
        if (idx <= 256) {
          color = idx === 0 ? null : idx;
          trueColor = null;
        }
        return;
      }
      case 16:
        r.u32(); // layer index
        return;
      case 18:
      case 19:
      case 23:
      case 24:
      case 25:
      case 26:
      case 27:
      case 28:
      case 51:
        return;
      case 20: {
        const v = r.u32();
        fill = v === 1 || v === 0xffffffff;
        return;
      }
      case 21:
        fill = false;
        return;
      case 22: {
        const v = r.u32();
        const kind = (v >>> 24) & 0xff;
        const val = v & 0xffffff;
        if (kind === 0xc2) {
          trueColor = val;
          color = null;
        } else if (kind === 0xc3) {
          color = v & 0xff;
          trueColor = null;
        } else if (kind === 0xc0 || kind === 0xc1 || kind === 0xc8) {
          color = null;
          trueColor = null;
        } else {
          color = val || null;
          trueColor = null;
        }
        return;
      }
      case 29:
      case 30: {
        const needBytes = 128;
        if (payload.length >= needBytes) {
          const vals: number[] = [];
          for (let i = 0; i < 16; i++) vals.push(r.f64());
          // 若平移位于 12..14 且 3/7/11 为零，视为列主序并转置
          const rowTrans = Math.abs(vals[3]) + Math.abs(vals[7]) + Math.abs(vals[11]);
          const colTrans = Math.abs(vals[12]) + Math.abs(vals[13]) + Math.abs(vals[14]);
          let mat: Mat4 = vals;
          if (colTrans > 1e-12 && rowTrans < 1e-12) {
            mat = new Array<number>(16);
            for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) mat[i * 4 + j] = vals[j * 4 + i];
          }
          stack.push(mul4(cur(), mat));
        } else {
          stack.push(cur().slice());
        }
        return;
      }
      case 31:
        if (stack.length > 1) stack.pop();
        return;
      case 36: {
        const pos = r.point();
        r.point(); // normal
        const dir = r.point();
        const height = r.f64();
        const wf = r.f64();
        r.f64(); // oblique
        const text = r.unicodeString();
        pushText(height, wf, text, pos, dir);
        return;
      }
      case 38: {
        const pos = r.point();
        r.point(); // normal
        const dir = r.point();
        const text = r.unicodeString();
        r.i32(); // declared length
        r.i32(); // processing mode
        const height = r.f64();
        const wf = r.f64();
        r.f64(); // oblique
        r.f64(); // tracking
        for (let i = 0; i < 5; i++) r.u32();
        r.u32();
        r.u32();
        r.u32();
        r.u32();
        r.unicodeString(); // family
        r.unicodeString(); // font
        r.unicodeString(); // bigfont
        pushText(height, wf, text, pos, dir);
        return;
      }
      default:
        result.skipped++;
        result.types[`u${type}`] = (result.types[`u${type}`] ?? 0) + 1;
        return;
    }
  };

  let off = 8;
  let count = 0;
  while (count < recordCount && off + 8 <= limit) {
    const recSize = view.getUint32(off, true);
    const recType = view.getUint32(off + 4, true);
    if (recSize < 8 || off + recSize > limit) break;
    result.types[String(recType)] = (result.types[String(recType)] ?? 0) + 1;
    const payload = data.subarray(off + 8, off + recSize);
    try {
      handleRecord(recType, payload);
    } catch {
      result.skipped++;
    }
    off += recSize;
    count++;
  }
  return result;
}
