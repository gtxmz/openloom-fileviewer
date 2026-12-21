/**
 * Word SmartArt 形状解析：
 * - 优先解析 word/diagrams/drawingN.xml 的预渲染形状树（spTree 下的 dsp:sp / cxnSp）；
 * - drawing 缺失或无可用形状时，回退到 dataN.xml 的节点文本，按图框尺寸生成简易网格块。
 * 输出坐标为相对图框左上角的局部 px；颜色经传入的 resolveColor 按文档主题解析。
 */
import { emuToPx, parseNum, ptToPx, type XmlElement } from "@open-loom.com/fileviewer-core";
import type { DocDiagramShape } from "../model";

type ResolveColor = (name: string) => string | undefined;

function findDeepLocal(el: XmlElement, local: string): XmlElement | undefined {
  if (el.local === local) return el;
  for (const c of el.children) {
    const hit = findDeepLocal(c, local);
    if (hit) return hit;
  }
  return undefined;
}

function collectTexts(el: XmlElement, out: string[], limit: number): void {
  for (const c of el.children) {
    if (out.length >= limit) return;
    if (c.local === "t") {
      const t = (c.text ?? "").trim();
      if (t) out.push(t);
    }
    collectTexts(c, out, limit);
  }
}

function colorOf(fillEl: XmlElement | undefined, resolveColor: ResolveColor): string | undefined {
  if (!fillEl) return undefined;
  const srgb = fillEl.find("srgbClr")?.attrLocal("val");
  if (srgb && /^[0-9a-fA-F]{6}$/.test(srgb)) return "#" + srgb.toLowerCase();
  const scheme = fillEl.find("schemeClr")?.attrLocal("val");
  if (scheme) return resolveColor(scheme);
  return undefined;
}

function parseSp(sp: XmlElement, out: DocDiagramShape[], resolveColor: ResolveColor): void {
  const spPr = sp.children.find(c => c.local === "spPr");
  const xfrm = spPr?.find("xfrm");
  if (!xfrm) return;
  const off = xfrm.find("off");
  const ext = xfrm.find("ext");
  const x = emuToPx(parseNum(off?.attr("x"), 0));
  const y = emuToPx(parseNum(off?.attr("y"), 0));
  const w = emuToPx(parseNum(ext?.attr("cx"), 0));
  const h = emuToPx(parseNum(ext?.attr("cy"), 0));
  if (!(w > 0) || !(h > 0)) return;
  const shape: DocDiagramShape = { x, y, w, h };
  const fill = colorOf(spPr?.find("solidFill"), resolveColor);
  if (fill) shape.fill = fill;
  const ln = spPr?.find("ln");
  if (ln && !ln.find("noFill")) {
    const stroke = colorOf(ln.find("solidFill"), resolveColor);
    if (stroke) shape.stroke = stroke;
  }
  const txBody = sp.children.find(c => c.local === "txBody");
  if (txBody) {
    const texts: string[] = [];
    collectTexts(txBody, texts, 6);
    const text = texts.join(" ").trim();
    if (text) {
      shape.text = text;
      const rPr = findDeepLocal(txBody, "rPr");
      const sz = parseNum(rPr?.attr("sz"), NaN);
      if (Number.isFinite(sz) && sz > 0) shape.fontSizePx = Math.max(8, Math.min(48, ptToPx(sz / 100)));
      const textColor = colorOf(findDeepLocal(txBody, "solidFill"), resolveColor);
      if (textColor) shape.textColor = textColor;
    }
  }
  out.push(shape);
}

function walkShapes(el: XmlElement, out: DocDiagramShape[], resolveColor: ResolveColor): void {
  for (const c of el.children) {
    if (c.local === "sp" || c.local === "cxnSp") parseSp(c, out, resolveColor);
    else if (c.local === "grpSp" || c.local === "choice" || c.local === "fallback" || c.local === "spTree") {
      walkShapes(c, out, resolveColor);
    }
  }
}

const FALLBACK_FILLS = ["#dce6f5", "#e3f0dc", "#fbe9d7", "#ede2f3", "#fdf3d0", "#d9eef2"];

/** 回退：dataModel 节点文本 → 网格布局块（相对图框局部坐标） */
function dataBlocks(dataRoot: XmlElement | undefined, w: number, h: number): DocDiagramShape[] {
  if (!dataRoot) return [];
  const pts: XmlElement[] = [];
  const walk = (el: XmlElement): void => {
    for (const c of el.children) {
      if (c.local === "pt") pts.push(c);
      walk(c);
    }
  };
  walk(dataRoot);
  const seen = new Set<string>();
  const texts: string[] = [];
  for (const pt of pts) {
    const arr: string[] = [];
    collectTexts(pt, arr, 4);
    const text = arr.join(" ").trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    texts.push(text);
    if (texts.length >= 12) break;
  }
  const n = texts.length;
  if (n === 0) return [];
  const aspect = w / Math.max(1, h);
  let cols = Math.max(1, Math.min(n, Math.round(Math.sqrt(n * aspect))));
  if (n <= 3 && aspect >= 1.2) cols = n;
  const rows = Math.ceil(n / cols);
  const gap = Math.min(w / (cols + 1), h / (rows + 1)) * 0.25;
  const bw = Math.max(1, (w - gap * (cols + 1)) / cols);
  const bh = Math.max(1, (h - gap * (rows + 1)) / rows);
  const out: DocDiagramShape[] = [];
  for (let i = 0; i < n; i++) {
    const r = Math.floor(i / cols);
    const col = i % cols;
    out.push({
      x: gap + col * (bw + gap),
      y: gap + r * (bh + gap),
      w: bw,
      h: bh,
      fill: FALLBACK_FILLS[i % FALLBACK_FILLS.length],
      stroke: "#4472c4",
      text: texts[i],
      fontSizePx: Math.max(9, Math.min(14, Math.min(bw, bh) * 0.3)),
      textColor: "#1f2d3d"
    });
  }
  return out;
}

export function parseDocDiagramShapes(
  drawingRoot: XmlElement | undefined,
  dataRoot: XmlElement | undefined,
  w: number,
  h: number,
  resolveColor: ResolveColor
): DocDiagramShape[] {
  const shapes: DocDiagramShape[] = [];
  if (drawingRoot) {
    const spTree = findDeepLocal(drawingRoot, "spTree");
    if (spTree) walkShapes(spTree, shapes, resolveColor);
  }
  if (shapes.length > 0) return shapes;
  return dataBlocks(dataRoot, w, h);
}
