/**
 * CAD 文字 SDF 字形图集与 WebGL 文本几何。
 * 字形一次性用 Canvas2D 在基准字号光栅化并转换为有向距离场，打包进单通道纹理页；
 * 文本几何（世界坐标相对顶点 + 图集 UV + 颜色 + 字号）常驻 VBO，缩放/平移只更新视图 uniform，
 * 任意缩放由 SDF 平滑重建边缘保持清晰；屏幕字号过小由顶点着色器裁剪。
 */
import type { CadText } from "./model";

export const CAD_FONT_FAMILY = `"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Segoe UI", Arial, sans-serif`;

/** 字形图集基准字号（CSS px） */
export const GLYPH_EM = 64;
/** SDF 距离场半径（基准字号像素） */
export const SDF_SPREAD = 6;
/** 着色器边缘宽度换算系数：GLYPH_EM / (2 * SDF_SPREAD) */
export const SDF_SHADER_SCALE = GLYPH_EM / (2 * SDF_SPREAD);
const SDF_PAD = 2;
const PAGE_GAP = 1;
const EDT_INF = 1e8;

/** 一维 Felzenszwalb 精确平方距离变换 */
function dt1d(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array): void {
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const dq = q - v[k];
    d[q] = dq * dq + f[v[k]];
  }
}

/** 每个像素到最近种子像素（mask=1）的欧氏距离 */
function edt(mask: Uint8Array, w: number, h: number): Float64Array {
  const n = Math.max(w, h);
  const f = new Float64Array(n);
  const d = new Float64Array(n);
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  const grid = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) grid[i] = mask[i] ? 0 : EDT_INF;
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = grid[y * w + x];
    dt1d(f, h, d, v, z);
    for (let y = 0; y < h; y++) grid[y * w + x] = d[y];
  }
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) f[x] = grid[row + x];
    dt1d(f, w, d, v, z);
    for (let x = 0; x < w; x++) grid[row + x] = d[x];
  }
  const out = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = Math.sqrt(grid[i]);
  return out;
}

/** 由字形 alpha 位图生成归一化有向距离场（0.5 为轮廓，0..1 映射 [-spread, +spread]） */
export function alphaToSdf(
  alpha: ArrayLike<number>,
  width: number,
  height: number,
  spread = SDF_SPREAD
): Uint8Array {
  const total = width * height;
  const inside = new Uint8Array(total);
  const outside = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    const on = alpha[i] >= 128 ? 1 : 0;
    inside[i] = on;
    outside[i] = on ? 0 : 1;
  }
  const distToInside = edt(inside, width, height);
  const distToOutside = edt(outside, width, height);
  const out = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    const sd = inside[i] ? distToOutside[i] - 0.5 : -(distToInside[i] - 0.5);
    const clamped = Math.max(-spread, Math.min(spread, sd));
    out[i] = Math.round((0.5 + clamped / (2 * spread)) * 255);
  }
  return out;
}

interface GlyphInfo {
  /** 字符前进宽度 / GLYPH_EM */
  adv: number;
  /** 位图边界相对基线的 em 坐标（世界坐标：y 向上） */
  x0: number;
  x1: number;
  yTop: number;
  yBottom: number;
  page: number;
  ax: number;
  ay: number;
  aw: number;
  ah: number;
  hasBitmap: boolean;
}

export interface TextGeometry {
  pages: { width: number; height: number; data: Uint8Array }[];
  /** 每页顶点在 VBO 中的连续区间（start/count 单位为顶点） */
  ranges: { page: number; start: number; count: number }[];
  /** 交错顶点：x,y,u,v,r,g,b,em（相对 bounds 中心的世界坐标） */
  data: Float32Array;
  vertexCount: number;
}

const EMPTY_TEXT_GEOMETRY: TextGeometry = {
  pages: [],
  ranges: [],
  data: new Float32Array(0),
  vertexCount: 0
};

/**
 * 为全部文本生成 SDF 图集与批量绘制顶点。
 * 仅处理传入的文本（调用方已按图层可见性过滤）；单行按 valign 对齐，多行保持 1.35 行距与 0.82 首行基线，
 * rotation 为世界坐标逆时针角，widthFactor 横向缩放，屏幕字号 < 2px 由着色器裁剪。
 */
export function buildTextGeometry(
  texts: readonly CadText[],
  bounds: readonly [number, number, number, number],
  fontFamily = CAD_FONT_FAMILY,
  maxTextureSize = 4096
): TextGeometry {
  const chars = new Set<string>();
  for (const t of texts) {
    for (const ch of Array.from(t.text)) {
      if (ch !== "\n" && ch !== "\r") chars.add(ch);
    }
  }
  if (chars.size === 0) return EMPTY_TEXT_GEOMETRY;

  const tmp = document.createElement("canvas");
  const ctx = tmp.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("2D context unavailable");
  const font = `${GLYPH_EM}px ${fontFamily}`;
  ctx.font = font;
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#fff";
  const fm = ctx.measureText("Mg国");
  const fontAsc = (fm.fontBoundingBoxAscent ?? GLYPH_EM * 0.8) / GLYPH_EM;
  const fontDesc = (fm.fontBoundingBoxDescent ?? GLYPH_EM * 0.2) / GLYPH_EM;

  const glyphs = new Map<string, GlyphInfo>();
  const pending: { info: GlyphInfo; sdf: Uint8Array; w: number; h: number }[] = [];
  for (const ch of chars) {
    const m = ctx.measureText(ch);
    const advance = m.width;
    const left = m.actualBoundingBoxLeft ?? 0;
    const right = m.actualBoundingBoxRight ?? 0;
    const asc = m.actualBoundingBoxAscent ?? 0;
    const desc = m.actualBoundingBoxDescent ?? 0;
    const bw = left + right;
    const bh = asc + desc;
    const w = Math.max(1, Math.ceil(bw) + SDF_PAD * 2);
    const h = Math.max(1, Math.ceil(bh) + SDF_PAD * 2);
    const info: GlyphInfo = {
      adv: advance / GLYPH_EM,
      x0: -(left + SDF_PAD) / GLYPH_EM,
      x1: (right + SDF_PAD) / GLYPH_EM,
      yTop: (asc + SDF_PAD) / GLYPH_EM,
      yBottom: -(desc + SDF_PAD) / GLYPH_EM,
      page: -1,
      ax: 0,
      ay: 0,
      aw: 0,
      ah: 0,
      hasBitmap: bw > 0.01 && bh > 0.01
    };
    glyphs.set(ch, info);
    if (!info.hasBitmap) continue;
    tmp.width = w;
    tmp.height = h;
    ctx.font = font;
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "#fff";
    ctx.clearRect(0, 0, w, h);
    ctx.fillText(ch, SDF_PAD + left, SDF_PAD + asc);
    const img = ctx.getImageData(0, 0, w, h).data;
    const alpha = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) alpha[i] = img[i * 4 + 3];
    pending.push({ info, sdf: alphaToSdf(alpha, w, h), w, h });
  }

  let area = 0;
  for (const p of pending) area += (p.w + PAGE_GAP) * (p.h + PAGE_GAP);
  const maxPage = Math.max(256, Math.min(4096, Math.floor(maxTextureSize) || 4096));
  let pageSize = 256;
  while (pageSize < maxPage && pageSize * pageSize * 0.62 < area) pageSize *= 2;

  const pages: { width: number; height: number; data: Uint8Array }[] = [];
  const packing = { page: -1, x: 0, y: 0, rowH: 0, data: null as Uint8Array | null };
  const newPage = (): void => {
    const data = new Uint8Array(pageSize * pageSize);
    pages.push({ width: pageSize, height: pageSize, data });
    packing.page = pages.length - 1;
    packing.x = 0;
    packing.y = 0;
    packing.rowH = 0;
    packing.data = data;
  };
  for (const p of pending) {
    if (p.w > pageSize || p.h > pageSize) {
      p.info.hasBitmap = false;
      continue;
    }
    if (!packing.data) newPage();
    if (packing.x + p.w > pageSize) {
      packing.x = 0;
      packing.y += packing.rowH + PAGE_GAP;
      packing.rowH = 0;
    }
    if (packing.y + p.h > pageSize) newPage();
    const ax = packing.x;
    const ay = packing.y;
    for (let y = 0; y < p.h; y++) {
      packing.data!.set(p.sdf.subarray(y * p.w, (y + 1) * p.w), (ay + y) * pageSize + ax);
    }
    p.info.page = packing.page;
    p.info.ax = ax;
    p.info.ay = ay;
    p.info.aw = p.w;
    p.info.ah = p.h;
    packing.x += p.w + PAGE_GAP;
    packing.rowH = Math.max(packing.rowH, p.h);
  }

  const refX = (bounds[0] + bounds[2]) / 2;
  const refY = (bounds[1] + bounds[3]) / 2;
  const buckets: (number[] | null)[] = pages.map(() => null);
  const pushVertex = (bucket: number[], x: number, y: number, u: number, v: number, r: number, g: number, b: number, em: number): void => {
    bucket.push(x, y, u, v, r, g, b, em);
  };

  for (const t of texts) {
    if (!(t.height > 0)) continue;
    const em = t.height;
    const wf = t.widthFactor && t.widthFactor > 0 ? t.widthFactor : 1;
    const lines = t.text.split("\n");
    const rot = t.rotation || 0;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const r = ((t.color >> 16) & 255) / 255;
    const g = ((t.color >> 8) & 255) / 255;
    const b = (t.color & 255) / 255;
    const lineH = 1.35 * em;
    const totalH = lines.length * lineH;
    const topScreen = t.valign === "top" ? 0 : t.valign === "middle" ? -totalH / 2 : -totalH;

    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      if (!line) continue;
      let baseY: number;
      if (lines.length === 1) {
        const va = t.valign;
        if (va === "top") baseY = -fontAsc * em;
        else if (va === "middle") baseY = -((fontAsc - fontDesc) / 2) * em;
        else if (va === "bottom") baseY = fontDesc * em;
        else baseY = 0;
      } else {
        baseY = -(topScreen + li * lineH + 0.82 * em);
      }
      const cps = Array.from(line);
      let lineW = 0;
      for (const ch of cps) {
        const gi = glyphs.get(ch);
        if (gi) lineW += gi.adv * em * wf;
      }
      let penX = t.align === "center" ? -lineW / 2 : t.align === "right" ? -lineW : 0;
      for (const ch of cps) {
        const gi = glyphs.get(ch);
        if (!gi) continue;
        if (gi.hasBitmap && gi.page >= 0) {
          const bucket = buckets[gi.page] ?? (buckets[gi.page] = []);
          const page = pages[gi.page];
          const qx0 = penX + gi.x0 * em * wf;
          const qx1 = penX + gi.x1 * em * wf;
          const qyTop = baseY + gi.yTop * em;
          const qyBot = baseY + gi.yBottom * em;
          const u0 = gi.ax / page.width;
          const u1 = (gi.ax + gi.aw) / page.width;
          const v0 = gi.ay / page.height;
          const v1 = (gi.ay + gi.ah) / page.height;
          // 世界坐标绕锚点旋转（逆时针），再相对 bounds 中心平移
          const corners: [number, number, number, number][] = [
            [qx0, qyTop, u0, v0],
            [qx1, qyTop, u1, v0],
            [qx1, qyBot, u1, v1],
            [qx0, qyBot, u0, v1]
          ];
          const rel: number[] = [];
          for (const [lx, ly, u, v] of corners) {
            const rx = lx * cos - ly * sin;
            const ry = lx * sin + ly * cos;
            rel.push(t.x + rx - refX, t.y + ry - refY, u, v);
          }
          const idx = [0, 1, 2, 0, 2, 3];
          for (const k of idx) {
            pushVertex(bucket, rel[k * 4], rel[k * 4 + 1], rel[k * 4 + 2], rel[k * 4 + 3], r, g, b, em);
          }
        }
        penX += gi.adv * em * wf;
      }
    }
  }

  let totalFloats = 0;
  for (const bucket of buckets) if (bucket) totalFloats += bucket.length;
  const data = new Float32Array(totalFloats);
  const ranges: { page: number; start: number; count: number }[] = [];
  let floatOffset = 0;
  let vertexStart = 0;
  for (let p = 0; p < buckets.length; p++) {
    const bucket = buckets[p];
    if (!bucket || bucket.length === 0) continue;
    data.set(bucket, floatOffset);
    ranges.push({ page: p, start: vertexStart, count: bucket.length / 8 });
    floatOffset += bucket.length;
    vertexStart += bucket.length / 8;
  }
  return { pages, ranges, data, vertexCount: vertexStart };
}
