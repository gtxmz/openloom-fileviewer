// ChartSpec → 矢量 SVG：录制 paintChart 使用的 Canvas 2D 子集（路径/弧/矩形/文本/状态栈）并输出 <svg> 文本

import type { ChartSpec } from "./parse";
import { paintChart } from "./paint";

interface SvgState {
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  font: string;
  textAlign: CanvasTextAlign;
  textBaseline: CanvasTextBaseline;
}

interface ParsedFont {
  bold: boolean;
  sizePx: number;
  family: string;
}

function num(v: number): string {
  if (!Number.isFinite(v)) return "0";
  return String(Math.round(v * 100) / 100);
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function parseFont(font: string): ParsedFont {
  const m = /(\d+(?:\.\d+)?)px/.exec(font);
  if (!m) return { bold: false, sizePx: 12, family: "sans-serif" };
  const sizeIdx = m.index;
  const sizePx = parseFloat(m[1]);
  const before = font.slice(0, sizeIdx);
  const bold = /\bbold\b/.test(before);
  const family = font.slice(sizeIdx + m[0].length).trim() || "sans-serif";
  return { bold, sizePx, family };
}

class SvgContext {
  private state: SvgState = {
    fillStyle: "#000000",
    strokeStyle: "#000000",
    lineWidth: 1,
    font: "10px sans-serif",
    textAlign: "start",
    textBaseline: "alphabetic"
  };
  private stack: SvgState[] = [];
  private out: string[] = [];
  private d: string[] = [];
  private curX: number | null = null;
  private curY: number | null = null;

  get fillStyle(): string {
    return this.state.fillStyle;
  }
  set fillStyle(v: string) {
    this.state.fillStyle = v;
  }
  get strokeStyle(): string {
    return this.state.strokeStyle;
  }
  set strokeStyle(v: string) {
    this.state.strokeStyle = v;
  }
  get lineWidth(): number {
    return this.state.lineWidth;
  }
  set lineWidth(v: number) {
    this.state.lineWidth = v;
  }
  get font(): string {
    return this.state.font;
  }
  set font(v: string) {
    this.state.font = v;
  }
  get textAlign(): CanvasTextAlign {
    return this.state.textAlign;
  }
  set textAlign(v: CanvasTextAlign) {
    this.state.textAlign = v;
  }
  get textBaseline(): CanvasTextBaseline {
    return this.state.textBaseline;
  }
  set textBaseline(v: CanvasTextBaseline) {
    this.state.textBaseline = v;
  }

  save(): void {
    this.stack.push({ ...this.state });
  }

  restore(): void {
    const s = this.stack.pop();
    if (s) this.state = s;
  }

  beginPath(): void {
    this.d = [];
    this.curX = null;
    this.curY = null;
  }

  closePath(): void {
    if (this.d.length > 0) this.d.push("Z");
  }

  moveTo(x: number, y: number): void {
    this.d.push(`M${num(x)} ${num(y)}`);
    this.curX = x;
    this.curY = y;
  }

  lineTo(x: number, y: number): void {
    if (this.d.length === 0) this.d.push(`M${num(x)} ${num(y)}`);
    else this.d.push(`L${num(x)} ${num(y)}`);
    this.curX = x;
    this.curY = y;
  }

  arc(x: number, y: number, r: number, start: number, end: number, anticlockwise = false): void {
    this.ellipseArc(x, y, r, r, 0, start, end, anticlockwise);
  }

  ellipse(
    x: number,
    y: number,
    rx: number,
    ry: number,
    rotation: number,
    start: number,
    end: number,
    anticlockwise = false
  ): void {
    this.ellipseArc(x, y, rx, ry, rotation, start, end, anticlockwise);
  }

  private ellipseArc(
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    rotRad: number,
    start: number,
    end: number,
    anticlockwise: boolean
  ): void {
    if (!(rx > 0) || !(ry > 0)) return;
    const TAU = Math.PI * 2;
    let diff = end - start;
    let full = false;
    if (!anticlockwise) {
      if (diff >= TAU) full = true;
      else {
        while (diff < 0) diff += TAU;
        if (diff >= TAU) full = true;
      }
    } else {
      if (diff <= -TAU) full = true;
      else {
        while (diff > 0) diff -= TAU;
        if (diff <= -TAU) full = true;
      }
    }
    const cosR = Math.cos(rotRad);
    const sinR = Math.sin(rotRad);
    const ptAt = (a: number): [number, number] => {
      const px = rx * Math.cos(a);
      const py = ry * Math.sin(a);
      return [cx + px * cosR - py * sinR, cy + px * sinR + py * cosR];
    };
    const [sx, sy] = ptAt(start);
    this.connectTo(sx, sy);
    if (full) {
      const total = anticlockwise ? -TAU : TAU;
      this.emitArcSegments(cx, cy, rx, ry, cosR, sinR, start, start + total);
      return;
    }
    this.emitArcSegments(cx, cy, rx, ry, cosR, sinR, start, start + diff);
  }

  private connectTo(px: number, py: number): void {
    if (this.d.length === 0) {
      this.d.push(`M${num(px)} ${num(py)}`);
    } else if (this.curX === null || Math.hypot(this.curX - px, (this.curY ?? 0) - py) > 1e-6) {
      this.d.push(`L${num(px)} ${num(py)}`);
    }
    this.curX = px;
    this.curY = py;
  }

  /** 把椭圆弧按 ≤90° 分段输出 SVG A 命令（large-arc 恒为 0） */
  private emitArcSegments(
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    cosR: number,
    sinR: number,
    a0: number,
    a1: number
  ): void {
    const sweep = a1 - a0;
    if (Math.abs(sweep) < 1e-9) return;
    const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2)));
    const step = sweep / n;
    const rotDeg = (Math.atan2(sinR, cosR) * 180) / Math.PI;
    const sweepFlag = sweep > 0 ? 1 : 0;
    for (let k = 1; k <= n; k++) {
      const a = a0 + step * k;
      const px = rx * Math.cos(a);
      const py = ry * Math.sin(a);
      const ex = cx + px * cosR - py * sinR;
      const ey = cy + px * sinR + py * cosR;
      this.d.push(`A${num(rx)} ${num(ry)} ${num(rotDeg)} 0 ${sweepFlag} ${num(ex)} ${num(ey)}`);
    }
    const lastA = a0 + sweep;
    const lx = rx * Math.cos(lastA);
    const ly = ry * Math.sin(lastA);
    this.curX = cx + lx * cosR - ly * sinR;
    this.curY = cy + lx * sinR + ly * cosR;
  }

  fill(): void {
    if (this.d.length === 0) return;
    this.out.push(`<path d="${this.d.join(" ")}" fill="${esc(this.state.fillStyle)}" stroke="none"/>`);
  }

  stroke(): void {
    if (this.d.length === 0) return;
    this.out.push(
      `<path d="${this.d.join(" ")}" fill="none" stroke="${esc(this.state.strokeStyle)}" stroke-width="${num(this.state.lineWidth)}"/>`
    );
  }

  fillRect(x: number, y: number, w: number, h: number): void {
    this.out.push(
      `<rect x="${num(x)}" y="${num(y)}" width="${num(Math.max(0, w))}" height="${num(Math.max(0, h))}" fill="${esc(this.state.fillStyle)}" stroke="none"/>`
    );
  }

  strokeRect(x: number, y: number, w: number, h: number): void {
    this.out.push(
      `<rect x="${num(x)}" y="${num(y)}" width="${num(Math.max(0, w))}" height="${num(Math.max(0, h))}" fill="none" stroke="${esc(this.state.strokeStyle)}" stroke-width="${num(this.state.lineWidth)}"/>`
    );
  }

  fillText(text: string, x: number, y: number): void {
    if (!text) return;
    const { bold, sizePx, family } = parseFont(this.state.font);
    const align = this.state.textAlign;
    let dy = 0;
    const bl = this.state.textBaseline;
    if (bl === "middle") dy = sizePx * 0.36;
    else if (bl === "bottom" || bl === "ideographic") dy = -sizePx * 0.14;
    else if (bl === "top" || bl === "hanging") dy = sizePx * 0.82;
    const attrs = [
      `x="${num(x)}"`,
      `y="${num(y + dy)}"`,
      `fill="${esc(this.state.fillStyle)}"`,
      `font-family="${esc(family.replace(/"/g, "'"))}"`,
      `font-size="${num(sizePx)}"`
    ];
    if (bold) attrs.push(`font-weight="bold"`);
    const anchor = align === "center" ? "middle" : align === "right" || align === "end" ? "end" : "";
    if (anchor) attrs.push(`text-anchor="${anchor}"`);
    this.out.push(`<text ${attrs.join(" ")}>${esc(text)}</text>`);
  }

  toSvgBody(): string {
    return this.out.join("");
  }
}

/**
 * 把 ChartSpec 绘制为矢量 SVG 字符串（width × height 为 CSS 像素坐标系）。
 * 供需要任意缩放不失真的场景（如 Word 分页 DOM 渲染器）使用；绘制逻辑与 paintChart 完全一致。
 */
export function paintChartSvg(spec: ChartSpec | undefined | null, width: number, height: number): string {
  const w = Math.max(0, width);
  const h = Math.max(0, height);
  if (!spec || !(w > 0) || !(h > 0)) return "";
  const ctx = new SvgContext();
  try {
    paintChart(ctx as unknown as CanvasRenderingContext2D, spec, w, h);
  } catch {
    return "";
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${num(w)}" height="${num(h)}" viewBox="0 0 ${num(w)} ${num(h)}" preserveAspectRatio="xMidYMid meet">${ctx.toSvgBody()}</svg>`;
}
