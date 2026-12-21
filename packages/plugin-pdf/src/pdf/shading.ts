/** PDF 渐变（Shading Type 2 轴向 / Type 3 径向）与 Function 求值 */
import { isArray, isDict, isNum, isStream, type PdfValue } from "./lexer";
import type { PdfDocumentReader } from "./objects";
import type { PdfGradientStop, PdfShading } from "../model";

type WarnFn = (code: string, message: string) => void;

function resolveNumbers(doc: PdfDocumentReader, v: PdfValue | undefined): number[] | null {
  const r = doc.resolve(v);
  if (!isArray(r)) return null;
  const out: number[] = [];
  for (const item of r) {
    const n = doc.resolve(item);
    if (isNum(n)) out.push(n);
  }
  return out;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function compsToRgb(comps: number[]): [number, number, number] {
  if (comps.length >= 4) {
    const c = clamp01(comps[0]);
    const m = clamp01(comps[1]);
    const y = clamp01(comps[2]);
    const k = clamp01(comps[3]);
    return [Math.round(255 * (1 - c) * (1 - k)), Math.round(255 * (1 - m) * (1 - k)), Math.round(255 * (1 - y) * (1 - k))];
  }
  if (comps.length === 3) {
    return [Math.round(clamp01(comps[0]) * 255), Math.round(clamp01(comps[1]) * 255), Math.round(clamp01(comps[2]) * 255)];
  }
  const g = Math.round(clamp01(comps[0] ?? 0) * 255);
  return [g, g, g];
}

function rgbCss(rgb: [number, number, number]): string {
  return `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
}

/** 求值 PDF Function（Type 0 采样 / Type 2 指数 / Type 3 拼接） */
export function evalFunction(doc: PdfDocumentReader, fnVal: PdfValue, t: number, depth = 0): number[] | null {
  if (depth > 8) return null;
  const r = doc.resolve(fnVal);
  if (isArray(r)) return r.length > 0 ? evalFunction(doc, r[0], t, depth + 1) : null;
  const dict = isDict(r) ? r : isStream(r) ? r.dict : null;
  if (!dict) return null;
  const type = doc.resolve(dict.map.get("FunctionType"));
  if (!isNum(type)) return null;
  const domain = resolveNumbers(doc, dict.map.get("Domain")) ?? [0, 1];
  const d0 = domain[0] ?? 0;
  const d1 = domain.length > 1 ? domain[1] : 1;
  const tc = t < Math.min(d0, d1) ? Math.min(d0, d1) : t > Math.max(d0, d1) ? Math.max(d0, d1) : t;
  const span = d1 - d0;

  if (type === 2) {
    const c0 = resolveNumbers(doc, dict.map.get("C0")) ?? [0];
    const c1 = resolveNumbers(doc, dict.map.get("C1")) ?? [1];
    const nRaw = doc.resolve(dict.map.get("N"));
    const n = isNum(nRaw) && nRaw > 0 ? nRaw : 1;
    const x = span !== 0 ? (tc - d0) / span : 0;
    const factor = Math.pow(x, n);
    const m = Math.max(c0.length, c1.length, 1);
    const out: number[] = [];
    for (let i = 0; i < m; i++) {
      const a = i < c0.length ? c0[i] : 0;
      const b = i < c1.length ? c1[i] : 1;
      out.push(a + factor * (b - a));
    }
    return out;
  }
  if (type === 3) {
    const fns = doc.resolve(dict.map.get("Functions"));
    if (!isArray(fns) || fns.length === 0) return null;
    const bounds = resolveNumbers(doc, dict.map.get("Bounds")) ?? [];
    const encode = resolveNumbers(doc, dict.map.get("Encode")) ?? [];
    const k = fns.length;
    let idx = k - 1;
    for (let i = 0; i < bounds.length && i < k - 1; i++) {
      if (tc < bounds[i]) {
        idx = i;
        break;
      }
    }
    const lo = idx === 0 ? d0 : bounds[idx - 1] ?? d0;
    const hi = idx === k - 1 ? d1 : bounds[idx] ?? d1;
    const e0 = encode.length > idx * 2 ? encode[idx * 2] : 0;
    const e1 = encode.length > idx * 2 + 1 ? encode[idx * 2 + 1] : 1;
    let subT: number;
    if (hi === lo) subT = e0;
    else {
      const u = Math.max(0, Math.min(1, (tc - lo) / (hi - lo)));
      subT = e0 + u * (e1 - e0);
    }
    return evalFunction(doc, fns[idx], subT, depth + 1);
  }
  if (type === 0) {
    if (!isStream(r)) return null;
    const dec = doc.decodeStream(r);
    if (!dec) return null;
    const size = resolveNumbers(doc, dict.map.get("Size")) ?? [1];
    const bpsRaw = doc.resolve(dict.map.get("BitsPerSample"));
    const bps = isNum(bpsRaw) ? Math.floor(bpsRaw) : 8;
    if (bps !== 8) return null;
    const encode = resolveNumbers(doc, dict.map.get("Encode")) ?? [0, (size[0] ?? 1) - 1];
    const decode = resolveNumbers(doc, dict.map.get("Decode"));
    const outputs = decode ? Math.max(1, Math.floor(decode.length / 2)) : 1;
    const m = Math.max(1, Math.floor(size[0]));
    const u01 = span !== 0 ? (tc - d0) / span : 0;
    const enc = encode[0] + clamp01(u01) * ((encode[1] ?? m - 1) - encode[0]);
    const idx = Math.max(0, Math.min(m - 1, Math.round(enc)));
    const base = idx * outputs;
    const out: number[] = [];
    for (let j = 0; j < outputs; j++) {
      const raw = base + j < dec.data.length ? dec.data[base + j] / 255 : 0;
      if (decode && decode.length >= (j + 1) * 2) {
        const dmin = decode[j * 2];
        const dmax = decode[j * 2 + 1];
        out.push(dmin + raw * (dmax - dmin));
      } else {
        out.push(raw);
      }
    }
    return out;
  }
  return null;
}

/** 解析 Shading 字典为渲染模型；不支持的着色类型返回 null 并告警 */
export function parseShading(doc: PdfDocumentReader, shadingVal: PdfValue, warn: WarnFn): PdfShading | null {
  const dict = doc.dictOf(shadingVal);
  if (!dict) return null;
  const stRaw = doc.resolve(dict.map.get("ShadingType"));
  const st = isNum(stRaw) ? Math.floor(stRaw) : 0;
  if (st !== 2 && st !== 3) {
    warn("pdf.shading", `渐变的着色类型 ${st || "未知"} 暂不支持，已跳过`);
    return null;
  }
  const coords = resolveNumbers(doc, dict.map.get("Coords"));
  if (!coords || coords.length < 4) return null;
  const fnVal = dict.map.get("Function");
  if (fnVal === undefined) return null;
  const domain = resolveNumbers(doc, dict.map.get("Domain")) ?? [0, 1];
  const d0 = domain[0] ?? 0;
  const d1 = domain.length > 1 ? domain[1] : 1;
  const extendRaw = doc.resolve(dict.map.get("Extend"));
  const extend = isArray(extendRaw)
    ? extendRaw.some(v => {
        const r = doc.resolve(v);
        return r === true || (isNum(r) && r !== 0);
      })
    : extendRaw === true;

  const stops: PdfGradientStop[] = [];
  const samples = 33;
  let lastColor = "";
  for (let i = 0; i <= samples; i++) {
    const u = i / samples;
    const t = d0 + (d1 - d0) * u;
    const comps = evalFunction(doc, fnVal, t);
    if (!comps) {
      warn("pdf.shading", "渐变函数类型暂不支持，已跳过该渐变");
      return null;
    }
    const color = rgbCss(compsToRgb(comps));
    if (color === lastColor && i > 0 && i < samples) continue;
    stops.push({ pos: u, color });
    lastColor = color;
  }
  if (stops.length === 0) return null;
  if (stops[0].pos > 0) stops.unshift({ pos: 0, color: stops[0].color });
  if (stops[stops.length - 1].pos < 1) stops.push({ pos: 1, color: stops[stops.length - 1].color });

  if (st === 2) {
    return { kind: "axial", x0: coords[0], y0: coords[1], x1: coords[2], y1: coords[3], extend, stops };
  }
  if (coords.length < 6) return null;
  return {
    kind: "radial",
    x0: coords[0],
    y0: coords[1],
    r0: Math.max(0, coords[2]),
    x1: coords[3],
    y1: coords[4],
    r1: Math.max(0, coords[5]),
    extend,
    stops
  };
}

export const __shadingInternals = { evalFunction };
