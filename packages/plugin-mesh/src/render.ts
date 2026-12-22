/** 三维模型预览渲染器：工具栏信息 + 原生 WebGL1 Canvas 交互查看（拖拽旋转 / 滚轮缩放 / 双击复位） */
import type { RenderHost, Renderer } from "@open-loom.com/fileviewer-core";
import type { MeshDoc } from "./model";

const STYLE_ID = "openloom-fileviewer-mesh-style";
/** 深色画布背景 #1b2430 */
const BG_R = 0x1b / 255;
const BG_G = 0x24 / 255;
const BG_B = 0x30 / 255;
/** 透视投影视角（弧度） */
const FOV = Math.PI / 4;
const INITIAL_YAW = 0.6;
const INITIAL_PITCH = 0.4;
const MAX_PITCH = 1.45;
/** 拖拽旋转灵敏度（弧度/像素） */
const ROTATE_SENS = 0.008;
/** 滚轮缩放灵敏度 */
const ZOOM_SENS = 0.0012;
/** 画布像素总量上限（DPR 缩放后） */
const MAX_CANVAS_PIXELS = 16_000_000;
/** 模型主色（偏冷的蓝灰） */
const BASE_R = 0.42;
const BASE_G = 0.66;
const BASE_B = 0.96;

const VERTEX_SHADER = `
attribute vec3 aPosition;
attribute vec3 aNormal;
uniform mat4 uMvp;
uniform mat3 uNormalMat;
varying vec3 vNormal;
void main() {
  vNormal = uNormalMat * aNormal;
  gl_Position = uMvp * vec4(aPosition, 1.0);
}
`;

const FRAGMENT_SHADER = `
precision mediump float;
varying vec3 vNormal;
uniform vec3 uBaseColor;
void main() {
  vec3 n = normalize(vNormal);
  vec3 keyDir = normalize(vec3(0.35, 0.6, 0.75));
  vec3 fillDir = normalize(vec3(-0.5, -0.3, 0.4));
  float diff = max(dot(n, keyDir), 0.0);
  float fill = max(dot(n, fillDir), 0.0) * 0.25;
  vec3 color = uBaseColor * (0.22 + 0.78 * diff) + uBaseColor * fill + vec3(0.03);
  gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}
`;

type Vec3 = [number, number, number];

function clearChildren(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function ensureStyle(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.openloom-fileviewer-mesh { position:relative; display:flex; flex-direction:column; width:100%; height:100%; min-height:0; background:#1b2430; font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; }
.openloom-fileviewer-mesh-toolbar { flex:0 0 auto; display:flex; align-items:center; flex-wrap:wrap; padding:3px 12px 3px 8px; background:#fff; border-bottom:1px solid #dfe3ea; font-size:12px; line-height:1.2; color:#1c2430; -webkit-user-select:none; user-select:none; }
.openloom-fileviewer-mesh-toolbar > * { margin:3px 8px 3px 0; }
.openloom-fileviewer-mesh-info { color:#1c2430; }
.openloom-fileviewer-mesh-hint { margin-left:auto; color:#98a2b3; font-size:11px; }
.openloom-fileviewer-mesh-stage { position:relative; flex:1 1 auto; min-height:0; overflow:hidden; background:#1b2430; }
.openloom-fileviewer-mesh-canvas { display:block; width:100%; height:100%; background:#1b2430; touch-action:none; cursor:grab; }
.openloom-fileviewer-mesh-canvas:active { cursor:grabbing; }
.openloom-fileviewer-mesh-placeholder { position:absolute; left:0; top:0; right:0; bottom:0; display:flex; align-items:center; justify-content:center; padding:16px 24px; box-sizing:border-box; background:#1b2430; color:#cbd5e1; font-size:13px; text-align:center; }
@media (max-width: 640px) {
  .openloom-fileviewer-mesh-toolbar { padding:2px 8px 2px 4px; font-size:13px; }
  .openloom-fileviewer-mesh-toolbar > * { margin:3px 6px 3px 0; }
  .openloom-fileviewer-mesh-hint { font-size:11px; }
}
`;
  document.head.appendChild(style);
}

/* ------------------------------ 矩阵工具 ------------------------------ */

function perspective(fovy: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan(fovy / 2);
  const nf = 1 / (near - far);
  const out = new Float32Array(16);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = (far + near) * nf;
  out[11] = -1;
  out[14] = 2 * far * near * nf;
  return out;
}

/** 右手坐标系 lookAt（列主序） */
function lookAt(eye: Vec3, center: Vec3, up: Vec3): Float32Array {
  let zx = eye[0] - center[0];
  let zy = eye[1] - center[1];
  let zz = eye[2] - center[2];
  let len = Math.sqrt(zx * zx + zy * zy + zz * zz);
  if (!(len > 1e-9)) {
    zx = 0;
    zy = 0;
    zz = 1;
    len = 1;
  }
  zx /= len;
  zy /= len;
  zz /= len;
  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  len = Math.sqrt(xx * xx + xy * xy + xz * xz);
  if (!(len > 1e-9)) {
    xx = 1;
    xy = 0;
    xz = 0;
  } else {
    xx /= len;
    xy /= len;
    xz /= len;
  }
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;
  const out = new Float32Array(16);
  out[0] = xx;
  out[1] = yx;
  out[2] = zx;
  out[3] = 0;
  out[4] = xy;
  out[5] = yy;
  out[6] = zy;
  out[7] = 0;
  out[8] = xz;
  out[9] = yz;
  out[10] = zz;
  out[11] = 0;
  out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
  out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
  out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  out[15] = 1;
  return out;
}

/** 列主序 4x4 矩阵乘法 a * b */
function multiply(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    const b0 = b[c * 4];
    const b1 = b[c * 4 + 1];
    const b2 = b[c * 4 + 2];
    const b3 = b[c * 4 + 3];
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] = a[r] * b0 + a[4 + r] * b1 + a[8 + r] * b2 + a[12 + r] * b3;
    }
  }
  return out;
}

/** 按三角面累加顶点法线（平均法线），零长度兜底为 (0, 1, 0) */
function computeNormals(positions: Float32Array, indices: Uint32Array, vertexCount: number): Float32Array {
  const normals = new Float32Array(vertexCount * 3);
  const triCount = Math.floor(indices.length / 3);
  for (let t = 0; t < triCount; t++) {
    const ia = indices[t * 3];
    const ib = indices[t * 3 + 1];
    const ic = indices[t * 3 + 2];
    if (ia >= vertexCount || ib >= vertexCount || ic >= vertexCount) continue;
    const a = ia * 3;
    const b = ib * 3;
    const c = ic * 3;
    const ax = positions[a];
    const ay = positions[a + 1];
    const az = positions[a + 2];
    const e1x = positions[b] - ax;
    const e1y = positions[b + 1] - ay;
    const e1z = positions[b + 2] - az;
    const e2x = positions[c] - ax;
    const e2y = positions[c + 1] - ay;
    const e2z = positions[c + 2] - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    if (!isFinite(nx) || !isFinite(ny) || !isFinite(nz)) continue;
    normals[a] += nx;
    normals[a + 1] += ny;
    normals[a + 2] += nz;
    normals[b] += nx;
    normals[b + 1] += ny;
    normals[b + 2] += nz;
    normals[c] += nx;
    normals[c + 1] += ny;
    normals[c + 2] += nz;
  }
  for (let i = 0; i < vertexCount; i++) {
    const o = i * 3;
    const x = normals[o];
    const y = normals[o + 1];
    const z = normals[o + 2];
    const len = Math.sqrt(x * x + y * y + z * z);
    if (len > 1e-12 && isFinite(len)) {
      normals[o] = x / len;
      normals[o + 1] = y / len;
      normals[o + 2] = z / len;
    } else {
      normals[o] = 0;
      normals[o + 1] = 1;
      normals[o + 2] = 0;
    }
  }
  return normals;
}

function compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  let ok = false;
  try {
    ok = !!gl.getShaderParameter(shader, gl.COMPILE_STATUS);
  } catch {
    ok = false;
  }
  if (!ok) {
    try {
      gl.deleteShader(shader);
    } catch {
      /* ignore */
    }
    return null;
  }
  return shader;
}

export function createMeshRenderer(doc: MeshDoc, host: RenderHost): Renderer {
  ensureStyle();
  let destroyed = false;

  const root = document.createElement("div");
  root.className = "openloom-fileviewer-mesh";
  root.style.cssText =
    "position:relative;display:flex;flex-direction:column;width:100%;height:100%;min-height:0;background:#1b2430;";

  const toolbar = document.createElement("div");
  toolbar.className = "openloom-fileviewer-mesh-toolbar";

  const infoLabel = document.createElement("span");
  infoLabel.className = "openloom-fileviewer-mesh-info";
  infoLabel.textContent =
    doc.format.toUpperCase() +
    " · 顶点 " +
    doc.vertexCount +
    " · 三角面 " +
    doc.triangleCount +
    (doc.truncated ? " · 已截断" : "");

  const hint = document.createElement("span");
  hint.className = "openloom-fileviewer-mesh-hint";
  hint.textContent = "拖拽旋转 · 滚轮缩放 · 双击复位";

  toolbar.append(infoLabel, hint);

  const stage = document.createElement("div");
  stage.className = "openloom-fileviewer-mesh-stage";
  stage.style.cssText = "position:relative;flex:1 1 auto;min-height:0;overflow:hidden;background:#1b2430;";

  const canvas = document.createElement("canvas");
  canvas.className = "openloom-fileviewer-mesh-canvas";
  canvas.style.cssText = "display:block;width:100%;height:100%;background:#1b2430;touch-action:none;";
  stage.appendChild(canvas);

  root.append(toolbar, stage);
  host.container.appendChild(root);

  let placeholderEl: HTMLDivElement | null = null;

  /* 模型包围信息 */
  const bounds = doc.bounds;
  const centerX = (bounds.min[0] + bounds.max[0]) / 2;
  const centerY = (bounds.min[1] + bounds.max[1]) / 2;
  const centerZ = (bounds.min[2] + bounds.max[2]) / 2;
  const spanX = bounds.max[0] - bounds.min[0];
  const spanY = bounds.max[1] - bounds.min[1];
  const spanZ = bounds.max[2] - bounds.min[2];
  let radius = 0.5 * Math.sqrt(spanX * spanX + spanY * spanY + spanZ * spanZ);
  if (!isFinite(radius) || radius <= 0) radius = 1;

  /* 相机状态 */
  let yaw = INITIAL_YAW;
  let pitch = INITIAL_PITCH;
  let distance = radius * 3;
  let userZoomed = false;
  let aspect = 1;
  let cameraReady = false;

  /* WebGL 状态 */
  let gl: WebGLRenderingContext | null = null;
  let ready = false;
  let initTried = false;
  let program: WebGLProgram | null = null;
  let posBuffer: WebGLBuffer | null = null;
  let normalBuffer: WebGLBuffer | null = null;
  let indexBuffer: WebGLBuffer | null = null;
  let indexType = 0;
  let indexCount = 0;
  let aPositionLoc = -1;
  let aNormalLoc = -1;
  let uMvpLoc: WebGLUniformLocation | null = null;
  let uNormalMatLoc: WebGLUniformLocation | null = null;
  let uBaseColorLoc: WebGLUniformLocation | null = null;

  let rafId = 0;
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  let resizeObserver: ResizeObserver | null = null;

  function showPlaceholder(message: string): void {
    if (destroyed) return;
    canvas.style.display = "none";
    if (!placeholderEl) {
      const box = document.createElement("div");
      box.className = "openloom-fileviewer-mesh-placeholder";
      stage.appendChild(box);
      placeholderEl = box;
    }
    placeholderEl.textContent = message;
  }

  function failWebGL(message: string): void {
    if (destroyed) return;
    ready = false;
    host.warn("mesh.webgl", message);
    showPlaceholder(message);
  }

  function computeHomeDistance(a: number): number {
    const safeAspect = a > 0 && isFinite(a) ? a : 1;
    const fovY = FOV;
    const fovX = 2 * Math.atan(Math.tan(fovY / 2) * safeAspect);
    const distY = radius / Math.sin(fovY / 2);
    const distX = radius / Math.sin(fovX / 2);
    const d = Math.max(distY, distX) * 1.1;
    return isFinite(d) && d > 0 ? d : radius * 3;
  }

  function minDistance(): number {
    return Math.max(radius * 0.25, 1e-4);
  }

  function maxDistance(): number {
    return Math.max(radius * 100, 1);
  }

  function clampDistance(d: number): number {
    const min = minDistance();
    const max = maxDistance();
    if (!isFinite(d)) return computeHomeDistance(aspect);
    return Math.min(max, Math.max(min, d));
  }

  function syncCanvasSize(fallbackW?: number, fallbackH?: number): void {
    let cssW = stage.clientWidth;
    let cssH = stage.clientHeight;
    if (!(cssW > 0)) {
      cssW =
        typeof fallbackW === "number" && fallbackW > 0
          ? fallbackW
          : canvas.clientWidth > 0
            ? canvas.clientWidth
            : 640;
    }
    if (!(cssH > 0)) {
      cssH =
        typeof fallbackH === "number" && fallbackH > 0
          ? fallbackH
          : canvas.clientHeight > 0
            ? canvas.clientHeight
            : 480;
    }
    let scale = 1;
    if (typeof window !== "undefined" && window.devicePixelRatio) {
      scale = Math.min(Math.max(window.devicePixelRatio, 1), 2);
    }
    const pxW = cssW * scale;
    const pxH = cssH * scale;
    if (pxW * pxH > MAX_CANVAS_PIXELS) {
      scale *= Math.sqrt(MAX_CANVAS_PIXELS / (pxW * pxH));
    }
    const w = Math.max(1, Math.round(cssW * scale));
    const h = Math.max(1, Math.round(cssH * scale));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    aspect = w / h;
  }

  function cleanupGpu(): void {
    const g = gl;
    if (g) {
      try {
        if (posBuffer) g.deleteBuffer(posBuffer);
      } catch {
        /* ignore */
      }
      try {
        if (normalBuffer) g.deleteBuffer(normalBuffer);
      } catch {
        /* ignore */
      }
      try {
        if (indexBuffer) g.deleteBuffer(indexBuffer);
      } catch {
        /* ignore */
      }
      try {
        if (program) g.deleteProgram(program);
      } catch {
        /* ignore */
      }
    }
    posBuffer = null;
    normalBuffer = null;
    indexBuffer = null;
    program = null;
    ready = false;
  }

  function draw(fallbackW?: number, fallbackH?: number): void {
    if (destroyed || !ready || !gl || !program) return;
    const g = gl;
    syncCanvasSize(fallbackW, fallbackH);
    if (!cameraReady || !userZoomed) {
      distance = clampDistance(computeHomeDistance(aspect));
      cameraReady = true;
    }
    g.viewport(0, 0, canvas.width, canvas.height);
    g.clearColor(BG_R, BG_G, BG_B, 1);
    g.clearDepth(1);
    g.enable(g.DEPTH_TEST);
    g.depthFunc(g.LEQUAL);
    g.disable(g.CULL_FACE);
    g.clear(g.COLOR_BUFFER_BIT | g.DEPTH_BUFFER_BIT);

    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const eye: Vec3 = [
      centerX + distance * cp * sy,
      centerY + distance * sp,
      centerZ + distance * cp * cy
    ];
    const view = lookAt(eye, [centerX, centerY, centerZ], [0, 1, 0]);
    const near = Math.max(distance * 0.02, radius * 0.002, 0.0001);
    const far = distance + radius * 4 + 1;
    const proj = perspective(FOV, aspect, near, far);
    const mvp = multiply(proj, view);

    g.useProgram(program);
    if (uMvpLoc) g.uniformMatrix4fv(uMvpLoc, false, mvp);
    if (uNormalMatLoc) {
      const nm = new Float32Array([
        view[0], view[1], view[2],
        view[4], view[5], view[6],
        view[8], view[9], view[10]
      ]);
      g.uniformMatrix3fv(uNormalMatLoc, false, nm);
    }
    if (uBaseColorLoc) g.uniform3f(uBaseColorLoc, BASE_R, BASE_G, BASE_B);

    if (aPositionLoc >= 0 && posBuffer) {
      g.bindBuffer(g.ARRAY_BUFFER, posBuffer);
      g.enableVertexAttribArray(aPositionLoc);
      g.vertexAttribPointer(aPositionLoc, 3, g.FLOAT, false, 0, 0);
    }
    if (aNormalLoc >= 0 && normalBuffer) {
      g.bindBuffer(g.ARRAY_BUFFER, normalBuffer);
      g.enableVertexAttribArray(aNormalLoc);
      g.vertexAttribPointer(aNormalLoc, 3, g.FLOAT, false, 0, 0);
    }
    if (indexBuffer && indexCount > 0) {
      g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, indexBuffer);
      g.drawElements(g.TRIANGLES, indexCount, indexType, 0);
    }
  }

  function requestDraw(): void {
    if (destroyed || !ready) return;
    if (typeof requestAnimationFrame === "function") {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        draw();
      });
    } else {
      draw();
    }
  }

  function applyDrag(dx: number, dy: number): void {
    yaw -= dx * ROTATE_SENS;
    pitch += dy * ROTATE_SENS;
    if (pitch > MAX_PITCH) pitch = MAX_PITCH;
    if (pitch < -MAX_PITCH) pitch = -MAX_PITCH;
    requestDraw();
  }

  function onMouseDown(e: MouseEvent): void {
    if (destroyed || !ready) return;
    if (typeof e.button === "number" && e.button !== 0) return;
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    if (e.preventDefault) e.preventDefault();
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  }

  function onMouseMove(e: MouseEvent): void {
    if (!dragging || destroyed) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    applyDrag(dx, dy);
  }

  function onMouseUp(): void {
    dragging = false;
    window.removeEventListener("mousemove", onMouseMove);
    window.removeEventListener("mouseup", onMouseUp);
  }

  function onTouchStart(e: TouchEvent): void {
    if (destroyed || !ready) return;
    if (!e.touches || e.touches.length !== 1) {
      dragging = false;
      return;
    }
    dragging = true;
    lastX = e.touches[0].clientX;
    lastY = e.touches[0].clientY;
    if (e.cancelable && e.preventDefault) e.preventDefault();
  }

  function onTouchMove(e: TouchEvent): void {
    if (!dragging || destroyed) return;
    if (!e.touches || e.touches.length !== 1) {
      dragging = false;
      return;
    }
    const dx = e.touches[0].clientX - lastX;
    const dy = e.touches[0].clientY - lastY;
    lastX = e.touches[0].clientX;
    lastY = e.touches[0].clientY;
    if (e.cancelable && e.preventDefault) e.preventDefault();
    applyDrag(dx, dy);
  }

  function onTouchEnd(e: TouchEvent): void {
    if (!e.touches || e.touches.length === 0) dragging = false;
  }

  function onWheel(e: WheelEvent): void {
    if (destroyed || !ready) return;
    const raw = typeof e.deltaY === "number" ? e.deltaY : 0;
    if (raw === 0) return;
    if (e.cancelable && e.preventDefault) e.preventDefault();
    const factor = Math.min(2, Math.max(0.5, Math.exp(raw * ZOOM_SENS)));
    distance = clampDistance(distance * factor);
    userZoomed = true;
    requestDraw();
  }

  function onDblClick(): void {
    if (destroyed || !ready) return;
    yaw = INITIAL_YAW;
    pitch = INITIAL_PITCH;
    userZoomed = false;
    distance = clampDistance(computeHomeDistance(aspect));
    requestDraw();
  }

  function onWindowResize(): void {
    if (destroyed) return;
    requestDraw();
  }

  function initWebGL(): void {
    if (initTried || destroyed) return;
    initTried = true;
    let context: WebGLRenderingContext | null = null;
    try {
      const rawGet = canvas.getContext as unknown as (id: string) => RenderingContext | null;
      context =
        (rawGet.call(canvas, "webgl") as WebGLRenderingContext | null) ||
        (rawGet.call(canvas, "experimental-webgl") as WebGLRenderingContext | null);
    } catch {
      context = null;
    }
    if (!context) {
      failWebGL("当前环境不支持 WebGL，无法显示 3D 模型");
      return;
    }
    const g = context;
    gl = g;
    try {
      const vs = compileShader(g, g.VERTEX_SHADER, VERTEX_SHADER);
      const fs = compileShader(g, g.FRAGMENT_SHADER, FRAGMENT_SHADER);
      if (!vs || !fs) {
        if (vs) {
          try {
            g.deleteShader(vs);
          } catch {
            /* ignore */
          }
        }
        if (fs) {
          try {
            g.deleteShader(fs);
          } catch {
            /* ignore */
          }
        }
        gl = null;
        failWebGL("WebGL 着色器编译失败，无法显示 3D 模型");
        return;
      }
      const prog = g.createProgram();
      if (!prog) {
        try {
          g.deleteShader(vs);
        } catch {
          /* ignore */
        }
        try {
          g.deleteShader(fs);
        } catch {
          /* ignore */
        }
        gl = null;
        failWebGL("WebGL 程序创建失败，无法显示 3D 模型");
        return;
      }
      g.attachShader(prog, vs);
      g.attachShader(prog, fs);
      g.linkProgram(prog);
      let linked = false;
      try {
        linked = !!g.getProgramParameter(prog, g.LINK_STATUS);
      } catch {
        linked = false;
      }
      try {
        g.deleteShader(vs);
      } catch {
        /* ignore */
      }
      try {
        g.deleteShader(fs);
      } catch {
        /* ignore */
      }
      if (!linked) {
        try {
          g.deleteProgram(prog);
        } catch {
          /* ignore */
        }
        gl = null;
        failWebGL("WebGL 程序链接失败，无法显示 3D 模型");
        return;
      }
      program = prog;

      if (
        doc.vertexCount <= 0 ||
        doc.triangleCount <= 0 ||
        doc.positions.length < doc.vertexCount * 3 ||
        doc.indices.length < doc.triangleCount * 3
      ) {
        cleanupGpu();
        gl = null;
        failWebGL("模型顶点或索引数据不完整，无法渲染");
        return;
      }

      // WebGL1 的 32 位索引依赖 OES_element_index_uint 扩展；不支持时退化为 16 位索引
      let uintOk = false;
      if (typeof g.getExtension === "function") {
        try {
          uintOk = !!g.getExtension("OES_element_index_uint");
        } catch {
          uintOk = false;
        }
      }
      let indexData: Uint32Array | Uint16Array;
      if (uintOk) {
        indexData = doc.indices;
        indexType = g.UNSIGNED_INT;
      } else if (doc.vertexCount <= 65535) {
        indexData = new Uint16Array(doc.indices);
        indexType = g.UNSIGNED_SHORT;
      } else {
        cleanupGpu();
        gl = null;
        failWebGL("当前环境不支持 32 位顶点索引，无法显示大型模型");
        return;
      }
      indexCount = indexData.length;

      const normals = computeNormals(doc.positions, doc.indices, doc.vertexCount);

      const pb = g.createBuffer();
      if (!pb) throw new Error("缓冲区创建失败");
      posBuffer = pb;
      g.bindBuffer(g.ARRAY_BUFFER, posBuffer);
      g.bufferData(g.ARRAY_BUFFER, doc.positions, g.STATIC_DRAW);

      const nb = g.createBuffer();
      if (!nb) throw new Error("缓冲区创建失败");
      normalBuffer = nb;
      g.bindBuffer(g.ARRAY_BUFFER, normalBuffer);
      g.bufferData(g.ARRAY_BUFFER, normals, g.STATIC_DRAW);

      const ib = g.createBuffer();
      if (!ib) throw new Error("缓冲区创建失败");
      indexBuffer = ib;
      g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, indexBuffer);
      g.bufferData(g.ELEMENT_ARRAY_BUFFER, indexData, g.STATIC_DRAW);

      aPositionLoc = g.getAttribLocation(program, "aPosition");
      aNormalLoc = g.getAttribLocation(program, "aNormal");
      uMvpLoc = g.getUniformLocation(program, "uMvp");
      uNormalMatLoc = g.getUniformLocation(program, "uNormalMat");
      uBaseColorLoc = g.getUniformLocation(program, "uBaseColor");
      ready = true;
    } catch (err) {
      cleanupGpu();
      gl = null;
      failWebGL(`WebGL 初始化失败：${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    draw();
  }

  const onHostAbort = (): void => {
    cleanup();
  };

  function cleanup(): void {
    if (destroyed) return;
    destroyed = true;
    if (rafId) {
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
      rafId = 0;
    }
    host.signal.removeEventListener("abort", onHostAbort);
    canvas.removeEventListener("mousedown", onMouseDown);
    canvas.removeEventListener("wheel", onWheel);
    canvas.removeEventListener("dblclick", onDblClick);
    canvas.removeEventListener("touchstart", onTouchStart);
    canvas.removeEventListener("touchmove", onTouchMove);
    canvas.removeEventListener("touchend", onTouchEnd);
    canvas.removeEventListener("touchcancel", onTouchEnd);
    if (typeof window !== "undefined") {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      window.removeEventListener("resize", onWindowResize);
    }
    if (resizeObserver) {
      try {
        resizeObserver.disconnect();
      } catch {
        /* ignore */
      }
      resizeObserver = null;
    }
    cleanupGpu();
    gl = null;
    clearChildren(stage);
    clearChildren(root);
    root.remove();
  }

  canvas.addEventListener("mousedown", onMouseDown);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  canvas.addEventListener("dblclick", onDblClick);
  canvas.addEventListener("touchstart", onTouchStart, { passive: false });
  canvas.addEventListener("touchmove", onTouchMove, { passive: false });
  canvas.addEventListener("touchend", onTouchEnd, { passive: true });
  canvas.addEventListener("touchcancel", onTouchEnd, { passive: true });
  if (typeof window !== "undefined") {
    window.addEventListener("resize", onWindowResize);
  }
  if (typeof ResizeObserver !== "undefined") {
    try {
      resizeObserver = new ResizeObserver(() => {
        if (destroyed) return;
        requestDraw();
      });
      resizeObserver.observe(stage);
    } catch {
      resizeObserver = null;
    }
  }

  if (host.signal.aborted) {
    cleanup();
  } else {
    host.signal.addEventListener("abort", onHostAbort, { once: true });
  }

  initWebGL();

  return {
    render(): void {
      if (destroyed) return;
      if (!initTried) {
        initWebGL();
        return;
      }
      draw();
    },
    resize(width: number, height: number): void {
      if (destroyed || !ready) return;
      draw(width, height);
    },
    destroy(): void {
      cleanup();
    }
  };
}
