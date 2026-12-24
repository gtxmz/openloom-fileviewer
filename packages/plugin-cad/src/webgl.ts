/**
 * CAD WebGL2 场景渲染层：填充（三角形批量）、描边（实例化线段）与文字（SDF 字形图集）合一。
 * 全部几何常驻 GPU 顶点缓冲，平移/缩放每帧只更新视图 uniform 并重绘，不做 CPU 重建或光栅化；
 * 填充先画、描边次之、文字最后，保持与 Canvas2D 回退路径一致的层叠顺序。
 */
import type { PathCmd } from "@open-loom.com/fileviewer-core";
import type { CadShape, CadText } from "./model";
import {
  DEFAULT_CURVE_TOLERANCE,
  buildFillVertices,
  flattenCubic,
  flattenQuad,
  normalizeDash,
  type FillGroupInput
} from "./webgl-fill";
import { CAD_FONT_FAMILY, SDF_SHADER_SCALE, buildTextGeometry, type TextGeometry } from "./webgl-text";

export interface GlStrokeGroupInput {
  color: number;
  lwPx: number;
  dash: number[] | null;
  shapes: CadShape[];
}

export interface GlSceneInput {
  strokes: readonly GlStrokeGroupInput[];
  fills: readonly FillGroupInput[];
  texts: readonly CadText[];
}

export interface GlViewportState {
  /** 世界坐标 (bounds.minX, bounds.maxY) 映射到视口的屏幕 CSS 坐标 */
  originX: number;
  originY: number;
  /** 世界单位到屏幕 CSS 像素的比例 */
  scale: number;
  vw: number;
  vh: number;
  dpr: number;
}

export interface GlSceneLayer {
  canvas: HTMLCanvasElement;
  render(view: GlViewportState): void;
  destroy(): void;
}

/** 每实例字节数：pos0(8) + pos1(8) + colorRGBA(4) + lineWidth(4) */
const INSTANCE_BYTES = 24;
/** 填充顶点字节数：pos(8) + colorRGBA(16) */
const FILL_STRIDE = 24;
/** 文字顶点字节数：pos(8) + uv(8) + colorRGB(12) + em(4) */
const TEXT_STRIDE = 32;

const STROKE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aP0;
layout(location = 1) in vec2 aP1;
layout(location = 2) in vec4 aColor;
layout(location = 3) in float aLineWidth;
uniform vec2 uOrigin;
uniform float uScale;
uniform vec2 uHalf;
uniform float uDpr;
uniform vec2 uResolution;
out vec3 vColor;
out float vDist;
out float vCoreHW;
void main() {
  vec2 p0 = vec2(uOrigin.x + (aP0.x + uHalf.x) * uScale, uOrigin.y + (uHalf.y - aP0.y) * uScale) * uDpr;
  vec2 p1 = vec2(uOrigin.x + (aP1.x + uHalf.x) * uScale, uOrigin.y + (uHalf.y - aP1.y) * uScale) * uDpr;
  vColor = aColor.rgb;
  vDist = 0.0;
  vCoreHW = 0.0;
  // 整体位于视口外的线段直接退化为裁剪空间外顶点，避免无谓光栅化
  if (max(p0.x, p1.x) < -8.0 || min(p0.x, p1.x) > uResolution.x + 8.0 ||
      max(p0.y, p1.y) < -8.0 || min(p0.y, p1.y) > uResolution.y + 8.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec2 d = p1 - p0;
  float len = length(d);
  vec2 n = len > 1e-6 ? vec2(-d.y, d.x) / len : vec2(0.0, 1.0);
  float coreHW = max(aLineWidth * uDpr, 1.0) * 0.5;
  // 四边形向两侧各扩 0.5px 作为抗锯齿羽化带
  float hw = coreHW + 0.5;
  bool isEnd = gl_VertexID >= 2;
  float side = (gl_VertexID == 0 || gl_VertexID == 2) ? -1.0 : 1.0;
  vec2 base = isEnd ? p1 : p0;
  vec2 pos = base + n * side * hw;
  gl_Position = vec4(pos.x / uResolution.x * 2.0 - 1.0, 1.0 - pos.y / uResolution.y * 2.0, 0.0, 1.0);
  vDist = side * hw;
  vCoreHW = coreHW;
}
`;

const STROKE_FS = `#version 300 es
precision mediump float;
in vec3 vColor;
in float vDist;
in float vCoreHW;
out vec4 outColor;
void main() {
  float a = clamp(vCoreHW - abs(vDist) + 0.5, 0.0, 1.0);
  if (a <= 0.002) discard;
  outColor = vec4(vColor, a);
}
`;

const FILL_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aPos;
layout(location = 1) in vec4 aColor;
uniform vec2 uOrigin;
uniform float uScale;
uniform vec2 uHalf;
uniform float uDpr;
uniform vec2 uResolution;
out vec4 vColor;
void main() {
  vec2 pos = vec2(uOrigin.x + (aPos.x + uHalf.x) * uScale, uOrigin.y + (uHalf.y - aPos.y) * uScale) * uDpr;
  gl_Position = vec4(pos.x / uResolution.x * 2.0 - 1.0, 1.0 - pos.y / uResolution.y * 2.0, 0.0, 1.0);
  vColor = aColor;
}
`;

const FILL_FS = `#version 300 es
precision mediump float;
in vec4 vColor;
out vec4 outColor;
void main() {
  outColor = vColor;
}
`;

const TEXT_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aPos;
layout(location = 1) in vec2 aUv;
layout(location = 2) in vec3 aColor;
layout(location = 3) in float aEm;
uniform vec2 uOrigin;
uniform float uScale;
uniform vec2 uHalf;
uniform float uDpr;
uniform vec2 uResolution;
out vec2 vUv;
out vec3 vColor;
out float vEmPx;
void main() {
  float emCss = aEm * uScale;
  vec2 pos = vec2(uOrigin.x + (aPos.x + uHalf.x) * uScale, uOrigin.y + (uHalf.y - aPos.y) * uScale) * uDpr;
  gl_Position = vec4(pos.x / uResolution.x * 2.0 - 1.0, 1.0 - pos.y / uResolution.y * 2.0, 0.0, 1.0);
  if (emCss < 2.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vUv = aUv;
  vColor = aColor;
  vEmPx = emCss * uDpr;
}
`;

const TEXT_FS = `#version 300 es
precision mediump float;
uniform sampler2D uAtlas;
uniform float uSdfScale;
in vec2 vUv;
in vec3 vColor;
in float vEmPx;
out vec4 outColor;
void main() {
  float d = texture(uAtlas, vUv).r;
  float w = clamp(0.5 * uSdfScale / max(vEmPx, 1.0), 0.001, 0.5);
  float a = smoothstep(0.5 - w, 0.5 + w, d);
  if (a <= 0.002) discard;
  outColor = vec4(vColor, a);
}
`;

/** 单条路径虚线切分上限：超过则回退为实线，避免超小线型被切成海量线段 */
const MAX_DASH_SEGMENTS = 512;

/**
 * 把路径指令流离散为原始线段（世界坐标），曲线按 curveTol 自适应细分。
 * 每个子路径首个有效线段带 reset 标记，供虚线状态重置。
 */
function flattenPathSegments(
  cmds: readonly PathCmd[],
  curveTol: number,
  emit: (x0: number, y0: number, x1: number, y1: number, reset: boolean) => void
): void {
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let hasSub = false;
  let pendingReset = false;

  const emitSegment = (x0: number, y0: number, x1: number, y1: number): void => {
    if (!(Math.hypot(x1 - x0, y1 - y0) > 1e-9)) return;
    emit(x0, y0, x1, y1, pendingReset);
    pendingReset = false;
  };

  for (const cmd of cmds) {
    switch (cmd.c) {
      case "M":
        cx = sx = cmd.x;
        cy = sy = cmd.y;
        hasSub = true;
        pendingReset = true;
        break;
      case "L":
        if (!hasSub) {
          cx = sx = cmd.x;
          cy = sy = cmd.y;
          hasSub = true;
          pendingReset = true;
          break;
        }
        emitSegment(cx, cy, cmd.x, cmd.y);
        cx = cmd.x;
        cy = cmd.y;
        break;
      case "C": {
        if (!hasSub) {
          cx = sx = cmd.x1;
          cy = sy = cmd.y1;
          hasSub = true;
          pendingReset = true;
        }
        flattenCubic(cx, cy, cmd.x1, cmd.y1, cmd.x2, cmd.y2, cmd.x, cmd.y, curveTol, 0, emitSegment);
        cx = cmd.x;
        cy = cmd.y;
        break;
      }
      case "Q": {
        if (!hasSub) {
          cx = sx = cmd.x1;
          cy = sy = cmd.y1;
          hasSub = true;
          pendingReset = true;
        }
        flattenQuad(cx, cy, cmd.x1, cmd.y1, cmd.x, cmd.y, curveTol, 0, emitSegment);
        cx = cmd.x;
        cy = cmd.y;
        break;
      }
      case "Z":
        if (hasSub) {
          emitSegment(cx, cy, sx, sy);
          cx = sx;
          cy = sy;
        }
        break;
    }
  }
}

/**
 * 把一条路径指令流离散为线段，坐标换算为相对参考点的值后通过 emit 输出。
 * dash 为世界单位的虚线模式（与 Canvas2D setLineDash 语义一致）：虚线段在此预先切分；
 * 若切分估算超过上限（线型相对路径过小，屏幕上与实线无异），整条路径按实线输出。
 */
export function flattenShapeSegments(
  cmds: readonly PathCmd[],
  dash: readonly number[] | null,
  refX: number,
  refY: number,
  emit: (x0: number, y0: number, x1: number, y1: number) => void,
  curveTol = DEFAULT_CURVE_TOLERANCE
): void {
  const pattern = normalizeDash(dash);
  // 先收集原始线段并合并同子路径内共线的连续段（几何视觉不变，显著减少实例数），再按需切分虚线
  const raw: number[] = [];
  let totalLen = 0;
  flattenPathSegments(cmds, curveTol, (x0, y0, x1, y1, reset) => {
    if (!reset && raw.length > 0) {
      const i = raw.length - 5;
      const px1 = raw[i + 2];
      const py1 = raw[i + 3];
      if (Math.abs(x0 - px1) <= 1e-6 && Math.abs(y0 - py1) <= 1e-6) {
        const dx1 = px1 - raw[i];
        const dy1 = py1 - raw[i + 1];
        const l1 = Math.hypot(dx1, dy1);
        const dx2 = x1 - x0;
        const dy2 = y1 - y0;
        const l2 = Math.hypot(dx2, dy2);
        const cross = dx1 * dy2 - dy1 * dx2;
        const dot = dx1 * dx2 + dy1 * dy2;
        if (dot > 0 && Math.abs(cross) <= 0.01 * l1 * l2) {
          raw[i + 2] = x1;
          raw[i + 3] = y1;
          totalLen += l2;
          return;
        }
      }
    }
    raw.push(x0, y0, x1, y1, reset ? 1 : 0);
    totalLen += Math.hypot(x1 - x0, y1 - y0);
  });
  if (raw.length === 0) return;

  const emitRawSolid = (): void => {
    for (let i = 0; i < raw.length; i += 5) {
      emit(raw[i] - refX, raw[i + 1] - refY, raw[i + 2] - refX, raw[i + 3] - refY);
    }
  };
  if (!pattern) {
    emitRawSolid();
    return;
  }

  let cycle = 0;
  for (const v of pattern) cycle += v;
  // 每个周期内落在奇数位的划段都会单独输出，估算时计入该倍数
  const dashFactor = Math.ceil(pattern.length / 2);
  if (
    !(cycle > 0) ||
    !Number.isFinite(cycle) ||
    raw.length / 5 + (totalLen / cycle) * dashFactor > MAX_DASH_SEGMENTS
  ) {
    emitRawSolid();
    return;
  }

  let dashIndex = 0;
  let dashRemain = pattern[0];
  for (let i = 0; i < raw.length; i += 5) {
    if (raw[i + 4]) {
      dashIndex = 0;
      dashRemain = pattern[0];
    }
    const x0 = raw[i];
    const y0 = raw[i + 1];
    const x1 = raw[i + 2];
    const y1 = raw[i + 3];
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    let pos = 0;
    while (pos < len - 1e-9) {
      while (dashRemain <= 1e-9) {
        dashIndex = (dashIndex + 1) % pattern.length;
        dashRemain = pattern[dashIndex];
      }
      const step = Math.min(dashRemain, len - pos);
      if (dashIndex % 2 === 0) {
        const a = pos / len;
        const b = (pos + step) / len;
        emit(x0 + dx * a - refX, y0 + dy * a - refY, x0 + dx * b - refX, y0 + dy * b - refY);
      }
      pos += step;
      dashRemain -= step;
    }
  }
}

/** 视口覆盖的网格索引范围（含像素边距换算）；与网格无交集时返回 null */
export function visibleTileRange(
  view: GlViewportState,
  bounds: readonly [number, number, number, number],
  gridN: number,
  padPx = 4
): { ix0: number; ix1: number; iy0: number; iy1: number } | null {
  const [minX, minY, maxX, maxY] = bounds;
  const tileW = (maxX - minX) / gridN;
  const tileH = (maxY - minY) / gridN;
  if (!(view.scale > 0) || !(tileW > 0) || !(tileH > 0) || gridN <= 0) return null;
  const pad = padPx / view.scale;
  const left = minX + (0 - view.originX) / view.scale - pad;
  const right = minX + (view.vw - view.originX) / view.scale + pad;
  const top = maxY - (0 - view.originY) / view.scale + pad;
  const bottom = maxY - (view.vh - view.originY) / view.scale - pad;
  if (![left, right, top, bottom].every(Number.isFinite)) return null;
  const gx0 = Math.floor((left - minX) / tileW);
  const gx1 = Math.floor((right - minX) / tileW);
  const gy0 = Math.floor((bottom - minY) / tileH);
  const gy1 = Math.floor((top - minY) / tileH);
  if (gx1 < 0 || gx0 >= gridN || gy1 < 0 || gy0 >= gridN) return null;
  return {
    ix0: Math.max(0, gx0),
    ix1: Math.min(gridN - 1, gx1),
    iy0: Math.max(0, gy0),
    iy1: Math.min(gridN - 1, gy1)
  };
}

/** Liang-Barsky：把线段裁剪到矩形内，无交集返回 null */
function clipSegmentToRect(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  rx0: number,
  ry0: number,
  rx1: number,
  ry1: number
): [number, number, number, number] | null {
  const dx = x1 - x0;
  const dy = y1 - y0;
  let t0 = 0;
  let t1 = 1;
  const p = [-dx, dx, -dy, dy];
  const q = [x0 - rx0, rx1 - x0, y0 - ry0, ry1 - y0];
  for (let i = 0; i < 4; i++) {
    const pi = p[i];
    const qi = q[i];
    if (Math.abs(pi) < 1e-12) {
      if (qi < 0) return null;
      continue;
    }
    const r = qi / pi;
    if (pi < 0) {
      if (r > t1) return null;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return null;
      if (r < t1) t1 = r;
    }
  }
  if (t0 > t1) return null;
  return [x0 + dx * t0, y0 + dy * t0, x0 + dx * t1, y0 + dy * t1];
}

/** 临时实例缓存：每条实例 6 个 float（相对坐标 4 个 + 颜色整数 + 线宽） */
class InstanceBuffer {
  data: Float32Array;
  count = 0;

  constructor(initial = 64) {
    this.data = new Float32Array(initial * 6);
  }

  push(x0: number, y0: number, x1: number, y1: number, color: number, lwPx: number): void {
    if ((this.count + 1) * 6 > this.data.length) {
      const next = new Float32Array(Math.max(64, this.count * 2) * 6);
      next.set(this.data.subarray(0, this.count * 6));
      this.data = next;
    }
    const base = this.count * 6;
    this.data[base] = x0;
    this.data[base + 1] = y0;
    this.data[base + 2] = x1;
    this.data[base + 3] = y1;
    this.data[base + 4] = color;
    this.data[base + 5] = lwPx;
    this.count++;
  }
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createProgram(gl: WebGL2RenderingContext, vsSource: string, fsSource: string): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
  if (!vs) return null;
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
  if (!fs) {
    gl.deleteShader(vs);
    return null;
  }
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

interface ViewUniforms {
  origin: WebGLUniformLocation | null;
  scale: WebGLUniformLocation | null;
  half: WebGLUniformLocation | null;
  dpr: WebGLUniformLocation | null;
  resolution: WebGLUniformLocation | null;
}

function viewUniforms(gl: WebGL2RenderingContext, program: WebGLProgram): ViewUniforms {
  return {
    origin: gl.getUniformLocation(program, "uOrigin"),
    scale: gl.getUniformLocation(program, "uScale"),
    half: gl.getUniformLocation(program, "uHalf"),
    dpr: gl.getUniformLocation(program, "uDpr"),
    resolution: gl.getUniformLocation(program, "uResolution")
  };
}

export function createGlLayer(
  input: GlSceneInput,
  bounds: readonly [number, number, number, number]
): GlSceneLayer | null {
  if (typeof document === "undefined") return null;
  const [minX, minY, maxX, maxY] = bounds;
  const worldW = maxX - minX;
  const worldH = maxY - minY;
  if (!(worldW > 0) || !(worldH > 0)) return null;

  const canvas = document.createElement("canvas");
  canvas.className = "openloom-fileviewer-cad-canvas";
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    depth: false,
    stencil: false,
    antialias: false,
    powerPreference: "high-performance"
  });
  if (!gl) return null;

  const programs: WebGLProgram[] = [];
  const buffers: WebGLBuffer[] = [];
  const vaos: WebGLVertexArrayObject[] = [];
  const textures: WebGLTexture[] = [];
  const cleanup = (): void => {
    for (const t of textures) gl.deleteTexture(t);
    for (const b of buffers) gl.deleteBuffer(b);
    for (const v of vaos) gl.deleteVertexArray(v);
    for (const p of programs) gl.deleteProgram(p);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
  };

  const strokeProg = createProgram(gl, STROKE_VS, STROKE_FS);
  const fillProg = createProgram(gl, FILL_VS, FILL_FS);
  const textProg = createProgram(gl, TEXT_VS, TEXT_FS);
  if (!strokeProg || !fillProg || !textProg) {
    if (strokeProg) programs.push(strokeProg);
    if (fillProg) programs.push(fillProg);
    if (textProg) programs.push(textProg);
    cleanup();
    return null;
  }
  programs.push(strokeProg, fillProg, textProg);

  const strokeView = viewUniforms(gl, strokeProg);
  const fillView = viewUniforms(gl, fillProg);
  const textView = viewUniforms(gl, textProg);
  const uAtlas = gl.getUniformLocation(textProg, "uAtlas");
  const uSdfScale = gl.getUniformLocation(textProg, "uSdfScale");

  const refX = (minX + maxX) / 2;
  const refY = (minY + maxY) / 2;
  const halfW = worldW / 2;
  const halfH = worldH / 2;
  // 估算适应窗口缩放，把曲线离散误差限制在 200% 缩放下约 0.25px
  const fitGuess = Math.min(800 / worldW, 600 / worldH);
  const curveTol = fitGuess > 1e-9 ? 0.125 / fitGuess : DEFAULT_CURVE_TOLERANCE;

  // ---------- 描边实例 ----------
  let shapeCount = 0;
  for (const group of input.strokes) shapeCount += group.shapes.length;
  const segments = new InstanceBuffer(Math.max(64, shapeCount * 2));
  for (const group of input.strokes) {
    const color = group.color;
    const lwPx = group.lwPx;
    const emit = (rx0: number, ry0: number, rx1: number, ry1: number): void => {
      const wx0 = rx0 + refX;
      const wy0 = ry0 + refY;
      const wx1 = rx1 + refX;
      const wy1 = ry1 + refY;
      if (!Number.isFinite(wx0 + wy0 + wx1 + wy1)) return;
      const clipped = clipSegmentToRect(wx0, wy0, wx1, wy1, minX, minY, maxX, maxY);
      if (!clipped) return;
      const [ax, ay, bx, by] = clipped;
      if (Math.hypot(bx - ax, by - ay) <= 1e-9) return;
      segments.push(ax - refX, ay - refY, bx - refX, by - refY, color, lwPx);
    };
    for (const shape of group.shapes) {
      if (shape.fill) continue;
      flattenShapeSegments(shape.cmds, group.dash, refX, refY, emit, curveTol);
    }
  }

  // 空间网格分块：实例按瓦片（行主序）连续存放，每帧只提交与视口相交的瓦片区间
  const segmentCount = segments.count;
  const gridN =
    segmentCount > 0 ? Math.max(1, Math.min(64, Math.round(Math.sqrt(segmentCount / 512)))) : 1;
  const tileW = worldW / gridN;
  const tileH = worldH / gridN;
  const tileBuffers: (InstanceBuffer | null)[] = new Array<InstanceBuffer | null>(gridN * gridN).fill(null);
  const pushToTile = (tile: number, x0: number, y0: number, x1: number, y1: number, color: number, lwPx: number): void => {
    let buf = tileBuffers[tile];
    if (!buf) {
      buf = new InstanceBuffer(16);
      tileBuffers[tile] = buf;
    }
    buf.push(x0, y0, x1, y1, color, lwPx);
  };
  if (segmentCount > 0) {
    const sd = segments.data;
    for (let i = 0; i < segmentCount; i++) {
      const s = i * 6;
      const x0 = sd[s] + refX;
      const y0 = sd[s + 1] + refY;
      const x1 = sd[s + 2] + refX;
      const y1 = sd[s + 3] + refY;
      const color = sd[s + 4];
      const lwPx = sd[s + 5];
      const clampTile = (v: number): number => Math.max(0, Math.min(gridN - 1, v));
      const ix0 = clampTile(Math.floor((Math.min(x0, x1) - minX) / tileW));
      const ix1 = clampTile(Math.floor((Math.max(x0, x1) - minX) / tileW));
      const iy0 = clampTile(Math.floor((Math.min(y0, y1) - minY) / tileH));
      const iy1 = clampTile(Math.floor((Math.max(y0, y1) - minY) / tileH));
      if (ix0 === ix1 && iy0 === iy1) {
        pushToTile(iy0 * gridN + ix0, x0 - refX, y0 - refY, x1 - refX, y1 - refY, color, lwPx);
        continue;
      }
      // 跨瓦片线段按瓦片矩形裁剪后分别存入，保证只绘制与视口相交瓦片内的部分
      for (let iy = iy0; iy <= iy1; iy++) {
        const ty0 = minY + iy * tileH;
        for (let ix = ix0; ix <= ix1; ix++) {
          const tx0 = minX + ix * tileW;
          const clipped = clipSegmentToRect(x0, y0, x1, y1, tx0, ty0, tx0 + tileW, ty0 + tileH);
          if (!clipped) continue;
          const [ax, ay, bx, by] = clipped;
          if (Math.hypot(bx - ax, by - ay) <= 1e-9) continue;
          pushToTile(iy * gridN + ix, ax - refX, ay - refY, bx - refX, by - refY, color, lwPx);
        }
      }
    }
  }

  const tileStart = new Int32Array(gridN * gridN);
  const tileCount = new Int32Array(gridN * gridN);
  let totalInstances = 0;
  for (let t = 0; t < gridN * gridN; t++) {
    const buf = tileBuffers[t];
    if (buf && buf.count > 0) {
      tileStart[t] = totalInstances;
      tileCount[t] = buf.count;
      totalInstances += buf.count;
    }
  }
  const outBuffer = new ArrayBuffer(totalInstances * INSTANCE_BYTES);
  const outF32 = new Float32Array(outBuffer);
  const outU8 = new Uint8Array(outBuffer);
  let writeIndex = 0;
  for (let t = 0; t < gridN * gridN; t++) {
    const buf = tileBuffers[t];
    if (!buf || buf.count === 0) continue;
    const src = buf.data;
    for (let i = 0; i < buf.count; i++, writeIndex++) {
      const s = i * 6;
      const d = writeIndex * 6;
      outF32[d] = src[s];
      outF32[d + 1] = src[s + 1];
      outF32[d + 2] = src[s + 2];
      outF32[d + 3] = src[s + 3];
      const byte = writeIndex * INSTANCE_BYTES;
      const color = src[s + 4] | 0;
      outU8[byte + 16] = (color >> 16) & 255;
      outU8[byte + 17] = (color >> 8) & 255;
      outU8[byte + 18] = color & 255;
      outU8[byte + 19] = 255;
      outF32[d + 5] = src[s + 5];
    }
    tileBuffers[t] = null;
  }
  segments.data = new Float32Array(0);

  const strokeVao = gl.createVertexArray();
  const strokeVbo = gl.createBuffer();
  if (!strokeVao || !strokeVbo) {
    if (strokeVao) vaos.push(strokeVao);
    if (strokeVbo) buffers.push(strokeVbo);
    cleanup();
    return null;
  }
  vaos.push(strokeVao);
  buffers.push(strokeVbo);
  gl.bindVertexArray(strokeVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, strokeVbo);
  gl.bufferData(gl.ARRAY_BUFFER, outF32, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.enableVertexAttribArray(1);
  gl.enableVertexAttribArray(2);
  gl.enableVertexAttribArray(3);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, INSTANCE_BYTES, 0);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, INSTANCE_BYTES, 8);
  gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, INSTANCE_BYTES, 16);
  gl.vertexAttribPointer(3, 1, gl.FLOAT, false, INSTANCE_BYTES, 20);
  gl.vertexAttribDivisor(0, 1);
  gl.vertexAttribDivisor(1, 1);
  gl.vertexAttribDivisor(2, 1);
  gl.vertexAttribDivisor(3, 1);
  gl.bindVertexArray(null);

  // ---------- 填充三角形 ----------
  const fillGeom = buildFillVertices(input.fills, bounds, curveTol);
  const fillVao = gl.createVertexArray();
  const fillVbo = gl.createBuffer();
  if (!fillVao || !fillVbo) {
    if (fillVao) vaos.push(fillVao);
    if (fillVbo) buffers.push(fillVbo);
    cleanup();
    return null;
  }
  vaos.push(fillVao);
  buffers.push(fillVbo);
  gl.bindVertexArray(fillVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, fillVbo);
  gl.bufferData(gl.ARRAY_BUFFER, fillGeom.data, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, FILL_STRIDE, 0);
  gl.vertexAttribPointer(1, 4, gl.FLOAT, false, FILL_STRIDE, 8);
  gl.bindVertexArray(null);

  // ---------- 文字 SDF 图集 ----------
  let textGeom: TextGeometry;
  try {
    const maxTex = Math.max(256, Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 2048);
    textGeom = buildTextGeometry(input.texts, bounds, CAD_FONT_FAMILY, maxTex);
  } catch {
    cleanup();
    return null;
  }
  const textVao = gl.createVertexArray();
  const textVbo = gl.createBuffer();
  if (!textVao || !textVbo) {
    if (textVao) vaos.push(textVao);
    if (textVbo) buffers.push(textVbo);
    cleanup();
    return null;
  }
  vaos.push(textVao);
  buffers.push(textVbo);
  gl.bindVertexArray(textVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, textVbo);
  gl.bufferData(gl.ARRAY_BUFFER, textGeom.data, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.enableVertexAttribArray(1);
  gl.enableVertexAttribArray(2);
  gl.enableVertexAttribArray(3);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, TEXT_STRIDE, 0);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, TEXT_STRIDE, 8);
  gl.vertexAttribPointer(2, 3, gl.FLOAT, false, TEXT_STRIDE, 16);
  gl.vertexAttribPointer(3, 1, gl.FLOAT, false, TEXT_STRIDE, 28);
  gl.bindVertexArray(null);

  if (textGeom.vertexCount > 0) {
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    for (const page of textGeom.pages) {
      const tex = gl.createTexture();
      if (!tex) {
        cleanup();
        return null;
      }
      textures.push(tex);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, page.width, page.height, 0, gl.RED, gl.UNSIGNED_BYTE, page.data);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  const render = (view: GlViewportState): void => {
    const pw = Math.max(1, Math.round(view.vw * view.dpr));
    const ph = Math.max(1, Math.round(view.vh * view.dpr));
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
      canvas.style.width = `${view.vw}px`;
      canvas.style.height = `${view.vh}px`;
    }
    gl.viewport(0, 0, pw, ph);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    const setView = (program: WebGLProgram, u: ViewUniforms): void => {
      gl.useProgram(program);
      gl.uniform2f(u.origin, view.originX, view.originY);
      gl.uniform1f(u.scale, view.scale);
      gl.uniform2f(u.half, halfW, halfH);
      gl.uniform1f(u.dpr, view.dpr);
      gl.uniform2f(u.resolution, pw, ph);
    };

    if (fillGeom.vertexCount > 0) {
      gl.enable(gl.BLEND);
      setView(fillProg, fillView);
      gl.bindVertexArray(fillVao);
      gl.drawArrays(gl.TRIANGLES, 0, fillGeom.vertexCount);
    }

    if (totalInstances > 0) {
      const range = visibleTileRange(view, bounds, gridN, 16);
      if (range) {
        gl.enable(gl.BLEND);
        setView(strokeProg, strokeView);
        gl.bindBuffer(gl.ARRAY_BUFFER, strokeVbo);
        gl.bindVertexArray(strokeVao);
        for (let ty = range.iy0; ty <= range.iy1; ty++) {
          const row = ty * gridN;
          let first = -1;
          let last = -1;
          for (let tx = range.ix0; tx <= range.ix1; tx++) {
            if (tileCount[row + tx] > 0) {
              if (first < 0) first = tx;
              last = tx;
            }
          }
          if (first < 0) continue;
          const start = tileStart[row + first];
          const end = tileStart[row + last] + tileCount[row + last];
          const count = end - start;
          if (count <= 0) continue;
          const base = start * INSTANCE_BYTES;
          gl.vertexAttribPointer(0, 2, gl.FLOAT, false, INSTANCE_BYTES, base);
          gl.vertexAttribPointer(1, 2, gl.FLOAT, false, INSTANCE_BYTES, base + 8);
          gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, INSTANCE_BYTES, base + 16);
          gl.vertexAttribPointer(3, 1, gl.FLOAT, false, INSTANCE_BYTES, base + 20);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
        }
      }
    }

    if (textGeom.vertexCount > 0 && textGeom.ranges.length > 0) {
      gl.enable(gl.BLEND);
      setView(textProg, textView);
      gl.bindVertexArray(textVao);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(uAtlas, 0);
      gl.uniform1f(uSdfScale, SDF_SHADER_SCALE);
      for (const r of textGeom.ranges) {
        const tex = textures[r.page];
        if (!tex) continue;
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.drawArrays(gl.TRIANGLES, r.start, r.count);
      }
    }

    gl.bindVertexArray(null);
  };

  const destroy = (): void => {
    cleanup();
  };

  return { canvas, render, destroy };
}
