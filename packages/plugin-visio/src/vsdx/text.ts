/** Visio 形状文本解析：<Text> 混合内容 → 段落 + 富文本 runs（结合 Character/Paragraph 节与样式继承） */
import { cssFontFamily } from "@open-loom.com/fileviewer-core";
import type { VisioParagraph, VisioTextRun } from "../model";
import { withAlpha } from "./color";
import { decodeEntitiesLite } from "./xml";
import type { SheetRuntime } from "./sheet";

interface RawPiece {
  cpIx: string;
  text: string;
}

interface RawParagraph {
  ix?: string;
  pieces: RawPiece[];
  hasMarker: boolean;
}

function attrOf(attrs: string, name: string): string | undefined {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
  const m = re.exec(attrs);
  if (!m) return undefined;
  return decodeEntitiesLite(m[1] ?? m[2] ?? "");
}

function parseRawParagraphs(content: string): RawParagraph[] {
  const paras: RawParagraph[] = [{ pieces: [], hasMarker: false }];
  let cpIx = "0";
  let pos = 0;
  let sawPp = false;
  const tagRe = /<(pp|cp|tp)\b([^>]*?)(\/?)>/gi;
  let m: RegExpExecArray | null;
  let leading = true;

  const pushText = (txt: string): void => {
    if (!txt) return;
    const cur = paras[paras.length - 1];
    if (leading && !sawPp && cur.pieces.length === 0 && cur.hasMarker === false) {
      if (txt.trim() === "") return;
      leading = false;
    }
    const prev = cur.pieces.length > 0 ? cur.pieces[cur.pieces.length - 1] : undefined;
    if (prev && prev.cpIx === cpIx) {
      prev.text += txt;
    } else {
      cur.pieces.push({ cpIx, text: txt });
    }
  };

  while ((m = tagRe.exec(content))) {
    const before = content.slice(pos, m.index);
    if (before) pushText(decodeEntitiesLite(before));
    const kind = m[1].toLowerCase();
    const attrs = m[2] ?? "";
    const ix = attrOf(attrs, "IX");
    if (kind === "pp") {
      sawPp = true;
      const cur = paras[paras.length - 1];
      if (cur.pieces.length === 0 && !cur.hasMarker && paras.length === 1) {
        // 首个 pp 标记之前的空白已丢弃，直接复用首段
        cur.ix = ix ?? "0";
        cur.hasMarker = true;
      } else {
        paras.push({ ix: ix ?? String(paras.length), pieces: [], hasMarker: true });
      }
      leading = false;
    } else if (kind === "cp") {
      cpIx = ix ?? "0";
    }
    pos = m.index + m[0].length;
  }
  const tail = content.slice(pos);
  if (tail) pushText(decodeEntitiesLite(tail));
  return paras.filter(p => p.hasMarker || p.pieces.length > 0);
}

function resolveCharFace(rt: SheetRuntime, cpIx: string, cellName: string): string | undefined {
  const v = rt.getRowCellValue("Character", cpIx, cellName);
  if (typeof v === "string") {
    const t = v.trim();
    if (!t) return undefined;
    if (/^\d+$/.test(t)) {
      const idx = parseInt(t, 10);
      return rt.doc.faceNames[idx];
    }
    return t;
  }
  if (typeof v === "number" && isFinite(v)) {
    const idx = Math.round(v);
    if (idx >= 0 && idx < rt.doc.faceNames.length) return rt.doc.faceNames[idx];
  }
  return undefined;
}

function quoteFace(name: string): string {
  const t = name.trim().replace(/^["']|["']$/g, "");
  return /^[A-Za-z0-9_-]+$/.test(t) ? t : `"${t.replace(/"/g, "")}"`;
}

function faceStack(text: string, latin: string | undefined, asian: string | undefined): string {
  const hasCjk = /[\u2E80-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]/.test(text);
  const primary = hasCjk ? asian ?? latin : latin ?? asian;
  const secondary = hasCjk ? latin : asian;
  if (!primary) return cssFontFamily("Calibri");
  if (!secondary || secondary.toLowerCase() === primary.toLowerCase()) return cssFontFamily(primary);
  return `${quoteFace(primary)}, ${cssFontFamily(secondary)}`;
}

function buildRun(rt: SheetRuntime, text: string, cpIx: string): VisioTextRun {
  const sizeIn = rt.rowNum("Character", cpIx, "Size", 0.1667);
  const fontSize = Math.max(1, sizeIn * 96);
  const style = rt.rowNum("Character", cpIx, "Style", 0);
  const colorRaw = rt.rowColor("Character", cpIx, "Color", rt.color("Color", "text", "#000000")) ?? "#000000";
  const colorTransCell = rt.getRowCellValue("Character", cpIx, "ColorTrans");
  let trans = 0;
  if (typeof colorTransCell === "number") {
    trans = colorTransCell > 1 ? Math.min(1, colorTransCell / 100) : Math.max(0, Math.min(1, colorTransCell));
  }
  const latinFace = resolveCharFace(rt, cpIx, "Font");
  const asianFace = resolveCharFace(rt, cpIx, "AsianFont");
  const run: VisioTextRun = {
    text,
    fontFamily: faceStack(text, latinFace, asianFace),
    fontSize,
    color: withAlpha(colorRaw, 1 - trans)
  };
  if (style & 1) run.bold = true;
  if (style & 2) run.italic = true;
  if (style & 4) run.underline = true;
  // 删除线由 Character 行的 Strikethru 单元格表示（如常见模板 Style=17 仅为加粗+样式位，
  // 并不表示删除线）；只在 Strikethru 非零时启用。
  if (rt.rowNum("Character", cpIx, "Strikethru", 0) !== 0) run.strike = true;
  const pos = Math.round(rt.rowNum("Character", cpIx, "Pos", 0));
  if (pos === 1) run.baseline = "super";
  else if (pos === 2) run.baseline = "sub";
  return run;
}

/** 将形状原始 <Text> XML 转为段落模型；无可见文本返回 undefined */
export function parseShapeText(rt: SheetRuntime, rawXml: string): VisioParagraph[] | undefined {
  if (!rawXml) return undefined;
  if (rt.bool("HideText", false)) return undefined;
  const rawParas = parseRawParagraphs(rawXml);
  if (rawParas.length === 0) return undefined;
  let hasAnyText = false;
  for (const p of rawParas) {
    for (const piece of p.pieces) {
      if (piece.text.length > 0) hasAnyText = true;
    }
  }
  if (!hasAnyText) return undefined;

  const paragraphs: VisioParagraph[] = [];
  for (let i = 0; i < rawParas.length; i++) {
    const rp = rawParas[i];
    const rowIx = rp.ix ?? String(i);
    const runs: VisioTextRun[] = [];
    if (rp.pieces.length === 0) {
      runs.push(buildRun(rt, "", "0"));
    } else {
      for (const piece of rp.pieces) {
        runs.push(buildRun(rt, piece.text, piece.cpIx));
      }
    }
    if (runs.length === 0) runs.push(buildRun(rt, "", "0"));

    const alignRaw = Math.round(rt.rowNum("Paragraph", rowIx, "HorzAlign", 0));
    const align: VisioParagraph["align"] =
      alignRaw === 1 ? "center" : alignRaw === 2 ? "right" : alignRaw >= 3 ? "justify" : "left";
    const indLeft = rt.rowNum("Paragraph", rowIx, "IndLeft", 0) * 96;
    const indFirst = rt.rowNum("Paragraph", rowIx, "IndFirst", 0) * 96;
    const indRight = rt.rowNum("Paragraph", rowIx, "IndRight", 0) * 96;
    const spaceBefore = rt.rowNum("Paragraph", rowIx, "SpBefore", 0) * 96;
    const spaceAfter = rt.rowNum("Paragraph", rowIx, "SpAfter", 0) * 96;
    const spLine = rt.rowNum("Paragraph", rowIx, "SpLine", -1);
    let lineHeight = 1;
    const baseSize = runs[0]?.fontSize ?? 16;
    if (spLine < 0) {
      lineHeight = -spLine > 0.05 ? -spLine : 1;
    } else if (spLine > 0) {
      lineHeight = (spLine * 96) / (baseSize * 1.2);
    }
    if (!isFinite(lineHeight) || lineHeight <= 0.1) lineHeight = 1;
    lineHeight = Math.max(0.5, Math.min(5, lineHeight));

    let bullet = false;
    const bulletCell = rt.getRowCellValue("Paragraph", rowIx, "Bullet");
    if (typeof bulletCell === "number" && bulletCell !== 0) bullet = true;
    else if (typeof bulletCell === "string") {
      const t = bulletCell.trim().toUpperCase();
      if (t === "TRUE" || t === "1") bullet = true;
    }
    const bulletStr = rt.rowStr("Paragraph", rowIx, "BulletStr", "");
    if (bulletStr && bulletStr.trim().length > 0) bullet = true;

    paragraphs.push({
      runs,
      align,
      bullet: bullet || undefined,
      indLeft,
      indFirst,
      indRight,
      spaceBefore,
      spaceAfter,
      lineHeight
    });
  }
  return paragraphs;
}
