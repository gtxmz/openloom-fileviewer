import {
  OpenLoomFileViewerError,
  decodeText,
  extFromName,
  type DetectHint,
  type ParseContext
} from "@open-loom.com/fileviewer-core";
import type { MeshBounds, MeshDoc, MeshFormat } from "./model";

/** 扩展名别名表：键为小写扩展名（不带点） */
const EXT_MAP: Record<string, MeshFormat> = {
  obj: "obj",
  stl: "stl",
  gltf: "gltf",
  glb: "glb"
};

export const MESH_EXTENSIONS = Object.keys(EXT_MAP);
/** 插件的 formats 来源：与 README 格式表一致 */
export const PLUGIN_FORMATS = MESH_EXTENSIONS;

/** 几何上限（防止恶意/超大模型耗尽内存） */
export const MAX_VERTICES = 500_000;
export const MAX_TRIANGLES = 1_000_000;

/** detect 阶段最多解码的文本字节数 */
const DETECT_TEXT_BYTES = 4096;
/** 二进制 STL 头部计数上限（detect 启发式） */
const MAX_STL_HEADER_TRIANGLES = 5_000_000;
/** 循环中检查取消/上报进度的间隔 */
const CHECK_INTERVAL = 4096;

function toBytes(buf: ArrayBuffer | Uint8Array): Uint8Array {
  if (buf instanceof Uint8Array) return buf;
  return new Uint8Array(buf as ArrayBuffer);
}

function ascii(data: Uint8Array, offset: number, len: number): string {
  if (offset < 0 || offset + len > data.length) return "";
  let s = "";
  for (let i = 0; i < len; i++) s += String.fromCharCode(data[offset + i]);
  return s;
}

function readU32LE(data: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 4 > data.length) return 0;
  return (data[offset] | (data[offset + 1] << 8) | (data[offset + 2] << 16) | (data[offset + 3] << 24)) >>> 0;
}

function corrupt(message: string): OpenLoomFileViewerError {
  return new OpenLoomFileViewerError("CORRUPT", message);
}

function limitExceeded(message: string): OpenLoomFileViewerError {
  return new OpenLoomFileViewerError("LIMIT_EXCEEDED", message);
}

function decodeHead(data: Uint8Array, maxBytes = DETECT_TEXT_BYTES): string {
  try {
    const end = data.length < maxBytes ? data.length : maxBytes;
    return decodeText(data.subarray(0, end));
  } catch {
    return "";
  }
}

function extToFormat(ext: string | undefined): MeshFormat | null {
  if (!ext) return null;
  const key = ext.replace(/^\./, "").toLowerCase();
  return EXT_MAP[key] ?? null;
}

/* ------------------------------ 格式嗅探 ------------------------------ */

/** GLB 魔数："glTF"（0x67 0x6C 0x54 0x46） */
function isGlbMagic(data: Uint8Array): boolean {
  return (
    data.length >= 4 &&
    data[0] === 0x67 &&
    data[1] === 0x6c &&
    data[2] === 0x54 &&
    data[3] === 0x46
  );
}

/** 二进制 STL 启发式：长度 >= 84，前 80 字节非 "solid" 开头，且 84 + 50 * count 与文件长度一致 */
function isBinaryStl(data: Uint8Array): boolean {
  if (data.length < 84) return false;
  if (ascii(data, 0, 5).toLowerCase() === "solid") return false;
  const count = readU32LE(data, 80);
  if (!(count > 0) || count > MAX_STL_HEADER_TRIANGLES) return false;
  return 84 + 50 * count === data.length;
}

/** ASCII STL：文本以 solid 开头且包含 facet */
function isAsciiStl(text: string): boolean {
  const trimmed = text.replace(/^\s+/, "");
  if (!/^solid(?:\s|$)/i.test(trimmed)) return false;
  return /\bfacet\b/i.test(text);
}

/** glTF：文本以 { 开头且包含 "asset" 与 "meshes" */
function isGltfText(text: string): boolean {
  const trimmed = text.replace(/^\s+/, "");
  if (trimmed.charAt(0) !== "{") return false;
  return text.indexOf("\"asset\"") >= 0 && text.indexOf("\"meshes\"") >= 0;
}

/** OBJ：文本中包含 v 行与 f 行 */
const OBJ_VERTEX_RE = /(?:^|[\r\n])[ \t]*v[ \t]+[-+0-9.]/;
const OBJ_FACE_RE = /(?:^|[\r\n])[ \t]*f[ \t]+[-+0-9]/;
function isObjText(text: string): boolean {
  return OBJ_VERTEX_RE.test(text) && OBJ_FACE_RE.test(text);
}

/** 插件 detect：魔数/结构确认返回 60~100，扩展名兜底返回 1，否则 0；绝不抛错 */
export function detectMesh(buf: ArrayBuffer, hint?: DetectHint): number {
  try {
    const data = toBytes(buf);
    if (!data || data.length === 0) return 0;
    if (isGlbMagic(data)) return 100;
    const head = decodeHead(data);
    let score = 0;
    if (isGltfText(head)) score = Math.max(score, 80);
    if (isBinaryStl(data)) score = Math.max(score, 80);
    if (isAsciiStl(head)) score = Math.max(score, 70);
    if (isObjText(head)) score = Math.max(score, 60);
    if (extToFormat(hint?.ext)) score = Math.max(score, 1);
    return score;
  } catch {
    return 0;
  }
}

/** 根据魔数/结构/扩展名判断实际格式；无法判断返回 null */
function resolveFormat(data: Uint8Array, ctx: ParseContext): MeshFormat | null {
  if (isGlbMagic(data)) return "glb";
  const head = decodeHead(data);
  if (isObjText(head)) return "obj";
  if (isAsciiStl(head)) return "stl";
  if (isBinaryStl(data)) return "stl";
  if (isGltfText(head)) return "gltf";
  if (head.replace(/^\s+/, "").charAt(0) === "{") return "gltf";
  const byCtx = extToFormat(ctx.format);
  if (byCtx) return byCtx;
  return extToFormat(ctx.name ? extFromName(ctx.name) : undefined);
}

/* ------------------------------ 统一累积器 ------------------------------ */

interface MeshAccumulator {
  positions: number[];
  indices: number[];
  vertexCount: number;
  triangleCount: number;
}

function createAccumulator(): MeshAccumulator {
  return { positions: [], indices: [], vertexCount: 0, triangleCount: 0 };
}

function pushVertex(acc: MeshAccumulator, x: number, y: number, z: number): number {
  if (acc.vertexCount >= MAX_VERTICES) {
    throw limitExceeded(`模型顶点数超过上限（${MAX_VERTICES}）`);
  }
  acc.positions.push(x, y, z);
  return acc.vertexCount++;
}

function pushTriangle(acc: MeshAccumulator, a: number, b: number, c: number): void {
  if (acc.triangleCount >= MAX_TRIANGLES) {
    throw limitExceeded(`模型三角面数超过上限（${MAX_TRIANGLES}）`);
  }
  acc.indices.push(a, b, c);
  acc.triangleCount++;
}

function computeBounds(positions: Float32Array): MeshBounds {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (!isFinite(x) || !isFinite(y) || !isFinite(z)) {
      throw corrupt("模型包含非法的顶点坐标（NaN 或无穷大）");
    }
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (!(minX <= maxX) || !(minY <= maxY) || !(minZ <= maxZ)) {
    throw corrupt("模型不包含有效的顶点");
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

function finalize(format: MeshFormat, acc: MeshAccumulator): MeshDoc {
  if (acc.vertexCount === 0) throw corrupt("模型不包含任何顶点");
  if (acc.triangleCount === 0) throw corrupt("模型不包含任何三角形面");
  const positions = new Float32Array(acc.positions);
  const indices = new Uint32Array(acc.indices);
  const bounds = computeBounds(positions);
  return {
    format,
    positions,
    indices,
    vertexCount: acc.vertexCount,
    triangleCount: acc.triangleCount,
    bounds
  };
}

/* ------------------------------ OBJ ------------------------------ */

/** 解析 OBJ 面元素索引（v、v/vt、v//vn、v/vt/vn；支持负索引相对当前顶点数）；非法返回 -1 */
function parseObjFaceIndex(token: string, vertexCount: number): number {
  const slash = token.indexOf("/");
  const head = slash >= 0 ? token.slice(0, slash) : token;
  if (!head) return -1;
  if (!/^[+-]?\d+$/.test(head)) return -1;
  const raw = parseInt(head, 10);
  if (!isFinite(raw) || raw === 0) return -1;
  const idx = raw > 0 ? raw - 1 : vertexCount + raw;
  if (idx < 0 || idx >= vertexCount) return -1;
  return idx;
}

function parseObj(data: Uint8Array, ctx: ParseContext): MeshDoc {
  const text = decodeText(data);
  const lines = text.split(/\r\n|\r|\n/);
  const acc = createAccumulator();
  const total = lines.length;
  let invalidVertexWarned = false;
  let invalidFaceWarned = false;
  for (let li = 0; li < total; li++) {
    if ((li & 0x3ff) === 0) {
      ctx.throwIfAborted();
      ctx.progress(Math.min(0.95, li / Math.max(1, total)), "解析 OBJ");
    }
    const line = lines[li].trim();
    if (!line || line.charAt(0) === "#") continue;
    const sp = line.search(/[ \t]/);
    const keyword = sp < 0 ? line : line.slice(0, sp);
    if (keyword === "v") {
      const parts = line.split(/[ \t]+/);
      let x = NaN;
      let y = NaN;
      let z = NaN;
      if (parts.length >= 4) {
        x = parseFloat(parts[1]);
        y = parseFloat(parts[2]);
        z = parseFloat(parts[3]);
      }
      if (!isFinite(x) || !isFinite(y) || !isFinite(z)) {
        if (!invalidVertexWarned) {
          invalidVertexWarned = true;
          ctx.warn("mesh.obj", `第 ${li + 1} 行顶点定义无效，已以 (0,0,0) 占位以保持索引对齐`);
        }
        x = 0;
        y = 0;
        z = 0;
      }
      pushVertex(acc, x, y, z);
      continue;
    }
    if (keyword === "f") {
      const parts = line.split(/[ \t]+/);
      const idxs: number[] = [];
      let bad = false;
      for (let k = 1; k < parts.length; k++) {
        const token = parts[k];
        if (!token) continue;
        const idx = parseObjFaceIndex(token, acc.vertexCount);
        if (idx < 0) {
          bad = true;
          break;
        }
        idxs.push(idx);
      }
      if (bad || idxs.length < 3) {
        if (!invalidFaceWarned) {
          invalidFaceWarned = true;
          ctx.warn("mesh.obj", "存在顶点数不足 3 或索引非法的面，已忽略");
        }
        continue;
      }
      // 多边形按扇形三角化
      for (let k = 1; k + 1 < idxs.length; k++) {
        pushTriangle(acc, idxs[0], idxs[k], idxs[k + 1]);
      }
      continue;
    }
    // vt / vn / vp / o / g / s / usemtl / mtllib 等忽略
  }
  if (acc.triangleCount === 0) throw corrupt("OBJ 文件不包含任何可用的面");
  return finalize("obj", acc);
}

/* ------------------------------ STL ------------------------------ */

function parseBinaryStl(data: Uint8Array, ctx: ParseContext, count: number): MeshDoc {
  if (!(count > 0)) throw corrupt("STL 文件不包含任何三角形");
  if (count > MAX_TRIANGLES) throw limitExceeded(`模型三角面数超过上限（${MAX_TRIANGLES}）`);
  if (count * 3 > MAX_VERTICES) throw limitExceeded(`模型顶点数超过上限（${MAX_VERTICES}）`);
  const needed = 84 + 50 * count;
  if (data.length < needed) throw corrupt("STL 三角形数据不完整");
  const acc = createAccumulator();
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let t = 0; t < count; t++) {
    if ((t & 0x3ff) === 0) {
      ctx.throwIfAborted();
      ctx.progress(Math.min(0.95, t / count), "解析 STL");
    }
    // 每个三角面：12 字节法线 + 9 个 float32 顶点 + 2 字节属性
    const base = 84 + t * 50 + 12;
    const i0 = pushVertex(
      acc,
      dv.getFloat32(base, true),
      dv.getFloat32(base + 4, true),
      dv.getFloat32(base + 8, true)
    );
    const i1 = pushVertex(
      acc,
      dv.getFloat32(base + 12, true),
      dv.getFloat32(base + 16, true),
      dv.getFloat32(base + 20, true)
    );
    const i2 = pushVertex(
      acc,
      dv.getFloat32(base + 24, true),
      dv.getFloat32(base + 28, true),
      dv.getFloat32(base + 32, true)
    );
    pushTriangle(acc, i0, i1, i2);
  }
  return finalize("stl", acc);
}

function parseAsciiStl(text: string, ctx: ParseContext): MeshDoc {
  const lines = text.split(/\r\n|\r|\n/);
  const acc = createAccumulator();
  const total = lines.length;
  const pending: number[] = [];
  let incompleteWarned = false;
  for (let li = 0; li < total; li++) {
    if ((li & 0x3ff) === 0) {
      ctx.throwIfAborted();
      ctx.progress(Math.min(0.95, li / Math.max(1, total)), "解析 STL");
    }
    const line = lines[li].trim();
    if (!/^vertex\s/i.test(line)) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 4) throw corrupt(`STL 第 ${li + 1} 行顶点数据不完整`);
    const x = parseFloat(parts[1]);
    const y = parseFloat(parts[2]);
    const z = parseFloat(parts[3]);
    if (!isFinite(x) || !isFinite(y) || !isFinite(z)) {
      throw corrupt(`STL 第 ${li + 1} 行顶点坐标非法`);
    }
    pending.push(x, y, z);
    if (pending.length === 9) {
      const i0 = pushVertex(acc, pending[0], pending[1], pending[2]);
      const i1 = pushVertex(acc, pending[3], pending[4], pending[5]);
      const i2 = pushVertex(acc, pending[6], pending[7], pending[8]);
      pushTriangle(acc, i0, i1, i2);
      pending.length = 0;
    }
  }
  if (pending.length !== 0 && !incompleteWarned) {
    incompleteWarned = true;
    ctx.warn("mesh.stl", "存在顶点数不足 3 的三角面，已忽略尾部残留顶点");
  }
  if (acc.triangleCount === 0) throw corrupt("STL 文件不包含任何三角形");
  return finalize("stl", acc);
}

function parseStl(data: Uint8Array, ctx: ParseContext): MeshDoc {
  // 1) 严格二进制 STL（84 + 50 * count 与文件长度一致）
  if (isBinaryStl(data)) {
    return parseBinaryStl(data, ctx, readU32LE(data, 80));
  }
  // 2) ASCII STL：先看头部（decodeText 会按 BOM 解码，避免 BOM/前导空白导致误判二进制）
  const head = decodeHead(data);
  if (isAsciiStl(head)) {
    return parseAsciiStl(decodeText(data), ctx);
  }
  // 3) 宽松二进制启发式：非 solid 开头且数据足以容纳头部声明的三角形（允许尾部附加数据）
  if (data.length >= 84 && ascii(data, 0, 5).toLowerCase() !== "solid") {
    const count = readU32LE(data, 80);
    if (count > 0 && count <= MAX_STL_HEADER_TRIANGLES && 84 + 50 * count <= data.length) {
      return parseBinaryStl(data, ctx, count);
    }
  }
  // 4) 兜底：全文按文本再判断一次（例如 facet 出现在 4KB 之后）
  const text = decodeText(data);
  if (isAsciiStl(text)) return parseAsciiStl(text, ctx);
  throw corrupt("STL 文件结构无法识别");
}

/* ------------------------------ glTF / GLB ------------------------------ */

interface GltfBuffer {
  byteLength?: number;
  uri?: string;
}

interface GltfBufferView {
  buffer?: number;
  byteOffset?: number;
  byteLength?: number;
  byteStride?: number;
}

interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType?: number;
  count?: number;
  type?: string;
}

interface GltfPrimitive {
  attributes?: Record<string, number>;
  indices?: number;
  mode?: number;
}

interface GltfMesh {
  primitives?: GltfPrimitive[];
}

interface GltfNode {
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
}

interface GltfJson {
  asset?: { version?: string };
  buffers?: GltfBuffer[];
  bufferViews?: GltfBufferView[];
  accessors?: GltfAccessor[];
  meshes?: GltfMesh[];
  nodes?: GltfNode[];
}

function hexVal(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return -1;
}

/** 纯 JS base64 解码（不依赖 atob，避免 Worker / 旧环境差异）；非法字符返回 null */
function decodeBase64(input: string): Uint8Array | null {
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code === 61 /* = */) break;
    if (code === 32 || code === 9 || code === 10 || code === 13) continue;
    let v: number;
    if (code >= 65 && code <= 90) v = code - 65;
    else if (code >= 97 && code <= 122) v = code - 71;
    else if (code >= 48 && code <= 57) v = code + 4;
    else if (code === 43 /* + */) v = 62;
    else if (code === 47 /* / */) v = 63;
    else return null;
    buffer = ((buffer << 6) | v) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}

function pushUtf8CodePoint(out: number[], cp: number): void {
  if (cp < 0x80) {
    out.push(cp);
  } else if (cp < 0x800) {
    out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
  } else if (cp < 0x10000) {
    out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  } else {
    out.push(
      0xf0 | (cp >> 18),
      0x80 | ((cp >> 12) & 0x3f),
      0x80 | ((cp >> 6) & 0x3f),
      0x80 | (cp & 0x3f)
    );
  }
}

/** 非 base64 的 data URI：百分号解码为字节（非 ASCII 字符按 UTF-8 编码） */
function percentDecode(s: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 37 /* % */ && i + 2 < s.length) {
      const hi = hexVal(s.charCodeAt(i + 1));
      const lo = hexVal(s.charCodeAt(i + 2));
      if (hi >= 0 && lo >= 0) {
        out.push((hi << 4) | lo);
        i += 2;
        continue;
      }
    }
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const low = s.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        const cp = 0x10000 + ((c - 0xd800) << 10) + (low - 0xdc00);
        pushUtf8CodePoint(out, cp);
        i++;
        continue;
      }
    }
    pushUtf8CodePoint(out, c);
  }
  return Uint8Array.from(out);
}

/** 解析 data URI 为二进制字节；格式非法返回 null */
function decodeDataUri(uri: string): Uint8Array | null {
  if (uri.slice(0, 5) !== "data:") return null;
  const comma = uri.indexOf(",");
  if (comma < 0) return null;
  const header = uri.slice(5, comma);
  const payload = uri.slice(comma + 1);
  if (header.toLowerCase().indexOf(";base64") >= 0) return decodeBase64(payload);
  return percentDecode(payload);
}

function resolveBuffer(
  b: GltfBuffer | undefined,
  index: number,
  glbBin: Uint8Array | null,
  ctx: ParseContext
): Uint8Array | null {
  if (!b || typeof b !== "object") return null;
  const uri = b.uri;
  if (typeof uri === "string" && uri.length > 0) {
    if (uri.slice(0, 5) === "data:") {
      const bytes = decodeDataUri(uri);
      if (!bytes) {
        ctx.warn("mesh.data", `buffer ${index} 的 data URI 无法解码，已跳过相关图元`);
        return null;
      }
      return bytes;
    }
    ctx.warn("mesh.external", `不支持外链 buffer（${index}），已跳过相关图元`);
    return null;
  }
  // GLB 中 buffer 0 省略 uri，指向 BIN 数据块
  if (index === 0 && glbBin) return glbBin;
  ctx.warn("mesh.external", `缺少 buffer ${index} 的数据，已跳过相关图元`);
  return null;
}

function nodeHasTransform(n: GltfNode): boolean {
  if (Array.isArray(n.matrix) && n.matrix.length === 16) {
    for (let i = 0; i < 16; i++) {
      const expected = i % 5 === 0 ? 1 : 0;
      if (n.matrix[i] !== expected) return true;
    }
  }
  if (Array.isArray(n.translation) && n.translation.length === 3) {
    if (n.translation[0] !== 0 || n.translation[1] !== 0 || n.translation[2] !== 0) return true;
  }
  if (Array.isArray(n.rotation) && n.rotation.length === 4) {
    if (n.rotation[0] !== 0 || n.rotation[1] !== 0 || n.rotation[2] !== 0 || n.rotation[3] !== 1) return true;
  }
  if (Array.isArray(n.scale) && n.scale.length === 3) {
    if (n.scale[0] !== 1 || n.scale[1] !== 1 || n.scale[2] !== 1) return true;
  }
  return false;
}

interface AccessorView {
  dv: DataView;
  offset: number;
  stride: number;
  count: number;
  componentType: number;
  componentSize: number;
}

type AccessorResult =
  | { ok: true; view: AccessorView }
  | { ok: false; reason: "external" | "invalid" };

function componentByteSize(componentType: number): number {
  if (componentType === 5121) return 1; // UNSIGNED_BYTE
  if (componentType === 5123) return 2; // UNSIGNED_SHORT
  if (componentType === 5125) return 4; // UNSIGNED_INT
  if (componentType === 5126) return 4; // FLOAT
  return 0;
}

function typeElementCount(type: string): number {
  if (type === "SCALAR") return 1;
  if (type === "VEC2") return 2;
  if (type === "VEC3") return 3;
  if (type === "VEC4") return 4;
  if (type === "MAT2") return 4;
  if (type === "MAT3") return 9;
  if (type === "MAT4") return 16;
  return 0;
}

/** 校验 accessor → bufferView → buffer，并返回可安全读取的视图；不实际读取数据 */
function resolveAccessorView(
  accessorIndex: unknown,
  accessors: GltfAccessor[],
  bufferViews: GltfBufferView[],
  buffers: Array<Uint8Array | null>,
  requiredType: string,
  allowedComponents: number[]
): AccessorResult {
  if (typeof accessorIndex !== "number" || accessorIndex < 0 || accessorIndex >= accessors.length) {
    return { ok: false, reason: "invalid" };
  }
  const acc = accessors[accessorIndex];
  if (!acc || typeof acc !== "object") return { ok: false, reason: "invalid" };
  if (acc.type !== requiredType) return { ok: false, reason: "invalid" };
  const ct = acc.componentType;
  if (typeof ct !== "number" || allowedComponents.indexOf(ct) < 0) return { ok: false, reason: "invalid" };
  const compSize = componentByteSize(ct);
  const elemCount = typeElementCount(requiredType);
  if (!(compSize > 0) || !(elemCount > 0)) return { ok: false, reason: "invalid" };
  const elemSize = compSize * elemCount;
  const rawCount = acc.count;
  if (typeof rawCount !== "number" || !isFinite(rawCount) || rawCount <= 0) {
    return { ok: false, reason: "invalid" };
  }
  const count = Math.floor(rawCount);
  const bvIndex = acc.bufferView;
  if (typeof bvIndex !== "number" || bvIndex < 0 || bvIndex >= bufferViews.length) {
    return { ok: false, reason: "invalid" };
  }
  const bv = bufferViews[bvIndex];
  if (!bv || typeof bv !== "object") return { ok: false, reason: "invalid" };
  const bufIndex = bv.buffer;
  if (typeof bufIndex !== "number" || bufIndex < 0 || bufIndex >= buffers.length) {
    return { ok: false, reason: "invalid" };
  }
  const bytes = buffers[bufIndex];
  if (!bytes) return { ok: false, reason: "external" };
  const bvOffset =
    typeof bv.byteOffset === "number" && isFinite(bv.byteOffset) && bv.byteOffset >= 0
      ? Math.floor(bv.byteOffset)
      : 0;
  const accOffset =
    typeof acc.byteOffset === "number" && isFinite(acc.byteOffset) && acc.byteOffset >= 0
      ? Math.floor(acc.byteOffset)
      : 0;
  const offset = bvOffset + accOffset;
  let stride =
    typeof bv.byteStride === "number" && isFinite(bv.byteStride) && bv.byteStride > 0
      ? Math.floor(bv.byteStride)
      : elemSize;
  if (stride < elemSize) return { ok: false, reason: "invalid" };
  // 范围校验：最后一个元素必须完整落在 buffer 内
  const lastByte = offset + stride * (count - 1) + elemSize;
  if (offset < 0 || lastByte > bytes.length) return { ok: false, reason: "invalid" };
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    ok: true,
    view: { dv, offset, stride, count, componentType: ct, componentSize: compSize }
  };
}

function readIndexValue(dv: DataView, offset: number, componentType: number): number {
  if (componentType === 5121) return dv.getUint8(offset);
  if (componentType === 5123) return dv.getUint16(offset, true);
  return dv.getUint32(offset, true);
}

function buildGltfDoc(
  json: unknown,
  glbBin: Uint8Array | null,
  ctx: ParseContext,
  format: MeshFormat
): MeshDoc {
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    throw corrupt("glTF 根节点不是 JSON 对象");
  }
  const root = json as GltfJson;
  const meshes = root.meshes;
  if (!Array.isArray(meshes) || meshes.length === 0) {
    throw corrupt("glTF 不包含任何网格");
  }

  // 节点变换：不应用，只提示一次
  if (Array.isArray(root.nodes)) {
    for (let i = 0; i < root.nodes.length; i++) {
      const node = root.nodes[i];
      if (node && typeof node === "object" && nodeHasTransform(node)) {
        ctx.warn("mesh.transform", "忽略节点变换（平移/旋转/缩放/矩阵），仅显示原始几何");
        break;
      }
    }
  }

  const rawBuffers = Array.isArray(root.buffers) ? root.buffers : [];
  const buffers: Array<Uint8Array | null> = [];
  for (let i = 0; i < rawBuffers.length; i++) {
    buffers.push(resolveBuffer(rawBuffers[i], i, glbBin, ctx));
  }
  const bufferViews: GltfBufferView[] = Array.isArray(root.bufferViews) ? root.bufferViews : [];
  const accessors: GltfAccessor[] = Array.isArray(root.accessors) ? root.accessors : [];

  const acc = createAccumulator();
  let modeWarned = false;
  let primitiveWarned = false;
  let accessorWarned = false;
  let indexWarned = false;
  let remainderWarned = false;

  for (let mi = 0; mi < meshes.length; mi++) {
    ctx.throwIfAborted();
    ctx.progress(Math.min(0.95, mi / meshes.length), "解析 glTF");
    const mesh = meshes[mi];
    if (!mesh || typeof mesh !== "object" || !Array.isArray(mesh.primitives)) continue;
    for (let pi = 0; pi < mesh.primitives.length; pi++) {
      const prim = mesh.primitives[pi];
      if (!prim || typeof prim !== "object") continue;
      const mode = typeof prim.mode === "number" ? prim.mode : 4;
      if (mode !== 4) {
        if (!modeWarned) {
          modeWarned = true;
          ctx.warn("mesh.mode", "存在非三角形图元（mode 非 4），已跳过");
        }
        continue;
      }
      const attrs = prim.attributes;
      const posIndex = attrs && typeof attrs === "object" ? attrs.POSITION : undefined;
      if (typeof posIndex !== "number") {
        if (!primitiveWarned) {
          primitiveWarned = true;
          ctx.warn("mesh.primitive", "图元缺少 POSITION 属性，已跳过");
        }
        continue;
      }
      const posRes = resolveAccessorView(posIndex, accessors, bufferViews, buffers, "VEC3", [5126]);
      if (!posRes.ok) {
        if (posRes.reason === "invalid" && !accessorWarned) {
          accessorWarned = true;
          ctx.warn("mesh.accessor", "存在无法读取的顶点访问器，已跳过相关图元");
        }
        continue;
      }
      const posView = posRes.view;

      // 先校验索引访问器，避免跳过图元时仍写入未引用顶点
      let idxView: AccessorView | null = null;
      if (prim.indices !== undefined && prim.indices !== null) {
        const idxRes = resolveAccessorView(
          prim.indices,
          accessors,
          bufferViews,
          buffers,
          "SCALAR",
          [5121, 5123, 5125]
        );
        if (!idxRes.ok) {
          if (idxRes.reason === "invalid" && !accessorWarned) {
            accessorWarned = true;
            ctx.warn("mesh.accessor", "存在无法读取的索引访问器，已跳过相关图元");
          }
          continue;
        }
        idxView = idxRes.view;
      }

      if (acc.vertexCount + posView.count > MAX_VERTICES) {
        throw limitExceeded(`模型顶点数超过上限（${MAX_VERTICES}）`);
      }
      const base = acc.vertexCount;
      for (let k = 0; k < posView.count; k++) {
        if ((k & 0xffff) === 0) ctx.throwIfAborted();
        const o = posView.offset + k * posView.stride;
        pushVertex(
          acc,
          posView.dv.getFloat32(o, true),
          posView.dv.getFloat32(o + 4, true),
          posView.dv.getFloat32(o + 8, true)
        );
      }

      if (idxView) {
        const icount = idxView.count;
        const full = icount - (icount % 3);
        if (full < icount && !remainderWarned) {
          remainderWarned = true;
          ctx.warn("mesh.primitive", "图元索引数量不是 3 的倍数，已忽略尾部索引");
        }
        for (let k = 0; k < full; k += 3) {
          if ((k & 0xffff) === 0) ctx.throwIfAborted();
          const o0 = idxView.offset + k * idxView.stride;
          const o1 = idxView.offset + (k + 1) * idxView.stride;
          const o2 = idxView.offset + (k + 2) * idxView.stride;
          const a = readIndexValue(idxView.dv, o0, idxView.componentType);
          const b = readIndexValue(idxView.dv, o1, idxView.componentType);
          const c = readIndexValue(idxView.dv, o2, idxView.componentType);
          if (a >= posView.count || b >= posView.count || c >= posView.count) {
            if (!indexWarned) {
              indexWarned = true;
              ctx.warn("mesh.index", "存在越界的顶点索引，已跳过对应三角形");
            }
            continue;
          }
          pushTriangle(acc, base + a, base + b, base + c);
        }
      } else {
        const count = posView.count;
        const full = count - (count % 3);
        if (full < count && !remainderWarned) {
          remainderWarned = true;
          ctx.warn("mesh.primitive", "图元顶点数量不是 3 的倍数，已忽略尾部顶点");
        }
        for (let k = 0; k < full; k += 3) {
          pushTriangle(acc, base + k, base + k + 1, base + k + 2);
        }
      }
    }
  }
  if (acc.triangleCount === 0) throw corrupt("glTF 不包含任何可解析的三角形图元");
  return finalize(format, acc);
}

function parseGltf(data: Uint8Array, ctx: ParseContext): MeshDoc {
  let text: string;
  try {
    text = decodeText(data);
  } catch {
    throw corrupt("glTF 文本解码失败");
  }
  text = text.replace(/^\uFEFF/, "").replace(/\u0000+$/, "");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw corrupt("glTF JSON 解析失败");
  }
  return buildGltfDoc(json, null, ctx, "gltf");
}

const GLB_MAGIC = 0x46546c67; // "glTF" 小端读取
const GLB_CHUNK_JSON = 0x4e4f534a;
const GLB_CHUNK_BIN = 0x004e4942;

function parseGlb(data: Uint8Array, ctx: ParseContext): MeshDoc {
  if (data.length < 12) throw corrupt("GLB 文件头不完整");
  if (readU32LE(data, 0) !== GLB_MAGIC) throw corrupt("GLB 魔数不正确");
  const version = readU32LE(data, 4);
  if (version !== 2) {
    throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", `仅支持 glTF 2.0 的 GLB（当前版本 ${version}）`);
  }
  const declaredLength = readU32LE(data, 8);
  if (declaredLength < 12) throw corrupt("GLB 长度字段非法");
  if (declaredLength > data.length) throw corrupt("GLB 文件数据被截断");
  const end = declaredLength;
  let offset = 12;
  let jsonBytes: Uint8Array | null = null;
  let binChunk: Uint8Array | null = null;
  while (offset + 8 <= end) {
    const chunkLength = readU32LE(data, offset);
    const chunkType = readU32LE(data, offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkLength;
    if (dataEnd > end) throw corrupt("GLB 数据块长度越界");
    if (chunkType === GLB_CHUNK_JSON && !jsonBytes) {
      jsonBytes = data.subarray(dataStart, dataEnd);
    } else if (chunkType === GLB_CHUNK_BIN && !binChunk) {
      binChunk = data.subarray(dataStart, dataEnd);
    }
    offset = dataEnd;
    if (offset % 4 !== 0) offset += 4 - (offset % 4);
  }
  if (!jsonBytes) throw corrupt("GLB 缺少 JSON 数据块");
  let text: string;
  try {
    text = decodeText(jsonBytes);
  } catch {
    throw corrupt("GLB 的 JSON 文本解码失败");
  }
  text = text.replace(/^\uFEFF/, "").replace(/\u0000+$/, "");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw corrupt("GLB 内 JSON 解析失败");
  }
  return buildGltfDoc(json, binChunk, ctx, "glb");
}

/* ------------------------------ 入口 ------------------------------ */

/**
 * 解析三维模型为统一的三角网格模型（在 Worker 中执行，不触碰 DOM）。
 * 损坏输入抛 CORRUPT，超限抛 LIMIT_EXCEEDED；降级通过 ctx.warn("mesh.<area>") 上报。
 */
export function parseMesh(buf: ArrayBuffer, ctx: ParseContext): MeshDoc {
  ctx.throwIfAborted();
  const data = toBytes(buf);
  if (!data || data.length === 0) throw corrupt("模型文件为空");
  if (data.length > ctx.limits.maxInputBytes) {
    throw limitExceeded(`模型文件大小超过上限（${ctx.limits.maxInputBytes} 字节）`);
  }
  const format = resolveFormat(data, ctx);
  if (!format) throw corrupt("无法识别的三维模型格式");
  ctx.progress(0, "解析模型几何");
  let doc: MeshDoc;
  try {
    if (format === "obj") doc = parseObj(data, ctx);
    else if (format === "stl") doc = parseStl(data, ctx);
    else if (format === "gltf") doc = parseGltf(data, ctx);
    else doc = parseGlb(data, ctx);
  } catch (err) {
    if (err instanceof OpenLoomFileViewerError) throw err;
    throw corrupt(`模型解析失败：${err instanceof Error ? err.message : String(err)}`);
  }
  ctx.throwIfAborted();
  ctx.progress(1, "解析完成");
  return doc;
}
