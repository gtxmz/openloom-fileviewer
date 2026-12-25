/**
 * Word 97-2003 二进制文档（.doc）解析器：CFB → DocDocument
 *
 * 入口链：WordDocument 流 FIB → 0Table/1Table → CLX/PlcPcd 分片表 →
 * CP 子文档映射（正文/脚注/页眉/尾注…）→ PlcfbteChpx / PlcfbtePapx 的 FKP 页表 →
 * CHPX/PAPX sprm → 样式(STSH)/字体(SttbfFfn)/列表(PlfLst+PlfLfo) 合并 → 段落与 run。
 *
 * 支持：多节页面设置与分栏（PlcfSed + SEPX）、分节页眉页脚（PlcfHdd）、
 * 脚注尾注（PlcffndRef/Txt、PlcfendRef/Txt）、样式表继承、字体表与中西文字体、
 * 9 级列表编号（含 LFOLVL 覆盖）、段落四边框/底纹、表格 TDefTable 完整单元格属性
 * （合并单元格、逐格边框、底纹、对齐、行高）与旧式精简表格兼容、
 * 内嵌图片（Data 流 PICF 精确截取，支持 PNG/JPEG/GIF/BMP/TIFF/EMF/WMF 及裸 DIB）与 OLE 预览图、
 * 域结果文本、手动换行与分页符。EMF/WMF 以完整原始字节写入 assets，由渲染层栅格化展示。
 *
 * 仍按占位/忽略处理：浮动图形、SmartArt/图表/嵌入对象实体（OLE 无预览图时占位）、
 * 真正损坏或无法识别格式的图片数据、批注、修订标记。
 */
import {
  CfbReader,
  OpenLoomFileViewerError,
  eighthPtToPx,
  ptToPx,
  twipToPx,
  sniffImageMime,
  parseMetafile,
  type ParseContext
} from "@open-loom.com/fileviewer-core";
import {
  DEFAULT_PAGE,
  type DocBlock,
  type DocBorder,
  type DocCellBorders,
  type DocColumns,
  type DocDocument,
  type DocHeaderFooter,
  type DocListInfo,
  type DocNote,
  type DocParagraph,
  type DocRun,
  type DocSection,
  type DocTable,
  type DocTableBorders,
  type DocTableCell,
  type DocTableRow
} from "../model";
import { nextListMarker } from "../numbering";
import { i16, slice, u16, u32 } from "./bytes";
import { DocText, parseClx } from "./subdoc";
import { papxUpuGrpprl, parseStsh, styleAt, styleChain, type StshTable } from "./stsh";
import { parseSttbfFfn, type DocFontInfo } from "./fonts";
import { DocListScheme, lfoLevel, parsePlfLfo, parsePlfLst, type DocLists } from "./lists";

const COLOR_INDEX: string[] = [
  "", // 0 = auto
  "#000000",
  "#0000ff",
  "#00ffff",
  "#00ff00",
  "#ff00ff",
  "#ff0000",
  "#ffff00",
  "#ffffff",
  "#000080",
  "#008080",
  "#008000",
  "#800080",
  "#800000",
  "#808000",
  "#808080",
  "#c0c0c0"
];

function colorOf(idx: number | undefined): string | undefined {
  if (idx === undefined || idx <= 0) return undefined;
  return COLOR_INDEX[idx];
}

/* ============================ 内部属性类型 ============================ */

interface BinRunProps {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  sizePt?: number;
  color?: string;
  highlight?: string;
  baseline?: "super" | "sub";
  picLocation?: number;
  ole?: boolean;
  /** 字符样式 istd（CIstd） */
  charStyleId?: number;
  /** 西文字体索引（CRgFtc0） */
  fontFtc?: number;
  /** 东亚字体索引（CRgFtc1） */
  fontCjkFtc?: number;
  /** 复杂文种/备用字体索引（CRgFtc2） */
  fontOtherFtc?: number;
  /** CPlain：清空继承的字符格式 */
  plain?: boolean;
}

interface Lspd {
  dyaLine: number;
  fMultLine: number;
}

/** 完整 TC80 单元格属性（仅解析所需位域） */
interface Tc80Info {
  horzMerge: number;
  vertMerge: number;
  vertAlign: number;
  borders: { top?: DocBorder; left?: DocBorder; bottom?: DocBorder; right?: DocBorder };
}

interface BinTableDef {
  /** 列宽（px） */
  widthsPx: number[];
  /** 完整 TC80 属性；旧式精简 TDefTable 无此字段 */
  cells?: Tc80Info[];
}

interface BinParaProps {
  jc?: DocParagraph["align"];
  dxaLeft?: number;
  dxaRight?: number;
  dxaLeft1?: number;
  dyaBefore?: number;
  dyaAfter?: number;
  lspd?: Lspd;
  pageBreakBefore?: boolean;
  ilvl?: number;
  ilfo?: number;
  inTable?: boolean;
  ttp?: boolean;
  /** null 表示显式清除（应用于合并时删除上层边框） */
  brcTop?: DocBorder | null;
  brcLeft?: DocBorder | null;
  brcBottom?: DocBorder | null;
  brcRight?: DocBorder | null;
  /** null 表示显式清除底纹 */
  shading?: string | null;
  /** 表格各列单元格底纹（按列索引） */
  tblShading?: Array<string | undefined>;
  tblDef?: BinTableDef;
  tableBorders?: DocTableBorders;
  dyaRowHeight?: number;
  /** 表级对齐（sprmTJc90 / sprmTJc）：0 左 1 居中 2 右 */
  tblJc?: number;
  /** 表格定位码（sprmTPc）：高 2 位纵向锚点、其次 2 位横向锚点（3 表示非绝对定位） */
  tblPc?: number;
  /** 表格水平绝对位置（sprmTDxaAbs）：0xFFFC 居中 / 0xFFF8 右对齐 / 其余为相对锚点偏移 */
  tblDxaAbs?: number;
  /** 表格垂直绝对位置（sprmTDyaAbs） */
  tblDyaAbs?: number;
  /** 行默认单元格内边距（sprmTCellPaddingDefault，px） */
  tblCellMar?: { topPx?: number; leftPx?: number; bottomPx?: number; rightPx?: number };
}

/* ============================ sprm 基础 ============================ */

function sprmOperand(grpprl: Uint8Array, pos: number, sprm: number): { op: Uint8Array; next: number } | null {
  const spra = (sprm >> 13) & 0x7;
  if (spra === 6) {
    // spra6 变长：cb(1) + 数据
    if (pos >= grpprl.length) return null;
    const cb = grpprl[pos];
    const end = Math.min(grpprl.length, pos + 1 + cb);
    return { op: grpprl.subarray(pos + 1, end), next: end };
  }
  // spra0/1 → 1 字节；spra2/4/5 → 2 字节；spra3 → 4 字节；spra7 → 3 字节固定
  const len = spra === 0 || spra === 1 ? 1 : spra === 2 || spra === 4 || spra === 5 ? 2 : spra === 3 ? 4 : 3;
  if (pos + len > grpprl.length) return null;
  return { op: grpprl.subarray(pos, pos + len), next: pos + len };
}

/** 校验 istd(2B) + sprms 是否可完整走完（尾部 0 视为填充） */
function sprmsWellFormed(grpprl: Uint8Array): boolean {
  if (grpprl.length < 2) return false;
  let i = 2;
  let guard = 0;
  while (i < grpprl.length && guard++ < 1200) {
    if (i === grpprl.length - 1) return grpprl[i] === 0;
    if (i + 2 > grpprl.length) return false;
    const sprm = u16(grpprl, i);
    if (sprm === 0) return true;
    i += 2;
    const res = sprmOperand(grpprl, i, sprm);
    if (!res) return false;
    i = res.next;
  }
  return i === grpprl.length;
}

function mergeRunProps(dst: BinRunProps, src: BinRunProps | null | undefined): void {
  if (!src) return;
  const drec = dst as unknown as Record<string, unknown>;
  const srec = src as unknown as Record<string, unknown>;
  if (src.plain) {
    for (const k of Object.keys(drec)) delete drec[k];
  }
  for (const k of Object.keys(srec)) {
    if (k === "plain") continue;
    const v = srec[k];
    if (v !== undefined) drec[k] = v;
  }
}

function mergeParaProps(dst: BinParaProps, src: BinParaProps | null | undefined): void {
  if (!src) return;
  const drec = dst as unknown as Record<string, unknown>;
  const srec = src as unknown as Record<string, unknown>;
  for (const k of Object.keys(srec)) {
    const v = srec[k];
    if (v === undefined) continue;
    if (v === null) {
      delete drec[k];
      continue;
    }
    drec[k] = v;
  }
}

function applyChpxSprms(out: BinRunProps, grpprl: Uint8Array): void {
  let i = 0;
  let guard = 0;
  while (i + 2 <= grpprl.length && guard++ < 800) {
    const sprm = u16(grpprl, i);
    if (sprm === 0) break;
    i += 2;
    const res = sprmOperand(grpprl, i, sprm);
    if (!res) break;
    i = res.next;
    const d = res.op;
    if (d.length === 0) continue;
    switch (sprm) {
      case 0x0835: {
        // CFBold（ToggleOperand：0x80 继承/忽略，0x81 反转）
        const v = d[0];
        if (v === 0x80) break;
        out.bold = v === 0x81 ? !out.bold : v !== 0;
        break;
      }
      case 0x0836: {
        // CFItalic
        const v = d[0];
        if (v === 0x80) break;
        out.italic = v === 0x81 ? !out.italic : v !== 0;
        break;
      }
      case 0x0837: {
        // CFStrike
        const v = d[0];
        if (v === 0x80) break;
        out.strike = v === 0x81 ? !out.strike : v !== 0;
        break;
      }
      case 0x2a3e: {
        // CKul
        const v = d[0];
        if (v === 0x80) break;
        out.underline = v === 0x81 ? !out.underline : v !== 0;
        break;
      }
      case 0x2a42: // CIco
        if (d[0] > 0 && d[0] < COLOR_INDEX.length) out.color = COLOR_INDEX[d[0]];
        else if (d[0] === 0) out.color = undefined;
        break;
      case 0x2a0c: // CHighlight
        if (d[0] > 0 && d[0] < COLOR_INDEX.length) out.highlight = COLOR_INDEX[d[0]];
        break;
      case 0x4a43: {
        // CHps（半磅）
        const v = u16(d, 0);
        if (v > 0 && v < 400) out.sizePt = v / 2;
        break;
      }
      case 0x2a48: // CIss
        if (d[0] === 1) out.baseline = "super";
        else if (d[0] === 2) out.baseline = "sub";
        else out.baseline = undefined;
        break;
      case 0x4a30: // CIstd：字符样式
        out.charStyleId = u16(d, 0);
        break;
      case 0x2a33: // CPlain：为 0 时清空继承格式
        out.plain = true;
        break;
      case 0x4a4f: // CRgFtc0：西文字体
        out.fontFtc = u16(d, 0);
        break;
      case 0x4a50: // CRgFtc1：东亚字体
        out.fontCjkFtc = u16(d, 0);
        break;
      case 0x4a51: // CRgFtc2：其它字体
        out.fontOtherFtc = u16(d, 0);
        break;
      case 0x6a03: // CPicLocation
        out.picLocation = u32(d, 0);
        break;
      case 0x080a: // CFOle2
        out.ole = d[0] !== 0;
        break;
      default:
        break;
    }
  }
}

function parseChpxSprms(grpprl: Uint8Array): BinRunProps {
  const out: BinRunProps = {};
  applyChpxSprms(out, grpprl);
  return out;
}

/* ============================ 边框与底纹 ============================ */

function colorRefToHex(cv: number): string {
  const r = cv & 0xff;
  const g = (cv >> 8) & 0xff;
  const b = (cv >> 16) & 0xff;
  return "#" + [r, g, b].map(v => v.toString(16).padStart(2, "0")).join("");
}

function borderWidthPx(dpt: number, brcType: number): number {
  if (brcType >= 0x40) return Math.max(0.5, ptToPx(Math.max(1, dpt)));
  return Math.max(0.5, eighthPtToPx(Math.max(2, dpt)));
}

/** 旧式 Brc80（4 字节：dptLineWidth + brcType + ico + flags） */
function parseBrc80(d: Uint8Array): DocBorder | undefined {
  if (d.length < 4) return undefined;
  if (d[0] === 0xff && d[1] === 0xff && d[2] === 0xff && d[3] === 0xff) return undefined;
  const dpt = d[0];
  const brcType = d[1];
  if (brcType === 0) return undefined;
  const color = colorOf(d[2]) ?? "#000000";
  return { color, widthPx: borderWidthPx(dpt, brcType) };
}

/** 新式 Brc（8 字节：cv(4) + dptLineWidth + brcType + 2 字节标志） */
function parseBrcNew(d: Uint8Array): DocBorder | undefined {
  if (d.length < 8) return undefined;
  if (d[4] === 0xff && d[5] === 0xff && d[6] === 0xff && d[7] === 0xff) return undefined;
  const dpt = d[4];
  const brcType = d[5];
  if (brcType === 0) return undefined;
  const cv = u32(d, 0);
  const color = (cv >>> 24) === 0xff ? "#000000" : colorRefToHex(cv);
  return { color, widthPx: borderWidthPx(dpt, brcType) };
}

function shd80ToColor(v: number): string | undefined {
  const icoBack = (v >> 5) & 0x1f;
  const ipat = (v >> 10) & 0x3f;
  if (ipat === 0 || ipat === 0x3f || icoBack === 0x1f || icoBack === 0) return undefined;
  return COLOR_INDEX[icoBack] || undefined;
}

function shdToColor(d: Uint8Array, off: number): string | undefined {
  const cvBack = u32(d, off + 4);
  const ipat = u16(d, off + 8);
  if (ipat === 0 || (cvBack >>> 24) === 0xff) return undefined;
  return colorRefToHex(cvBack);
}

function parseTableBorders(d: Uint8Array, brc8: boolean): DocTableBorders | undefined {
  const step = brc8 ? 8 : 4;
  const read = (i: number): DocBorder | undefined => {
    const seg = d.subarray(i * step, (i + 1) * step);
    return brc8 ? parseBrcNew(seg) : parseBrc80(seg);
  };
  const out: DocTableBorders = {};
  const top = read(0);
  if (top) out.top = top;
  const left = read(1);
  if (left) out.left = left;
  const bottom = read(2);
  if (bottom) out.bottom = bottom;
  const right = read(3);
  if (right) out.right = right;
  const insideH = read(4);
  if (insideH) out.insideH = insideH;
  const insideV = read(5);
  if (insideV) out.insideV = insideV;
  return Object.keys(out).length ? out : undefined;
}

function parseTDefTable(d: Uint8Array): BinTableDef | undefined {
  if (d.length < 3) return undefined;
  // 完整格式变体：itc(1) + rgdxaCenter(itc+1 个 i16) + rgTc80(itc × 20B)
  // 标准布局 itc 在 d[2]（前置 cb(2)）；WPS 布局 itc 在 d[1]（前置 1 字节）
  const tryFull = (itcOff: number): BinTableDef | undefined => {
    if (d.length <= itcOff) return undefined;
    const itcFull = d[itcOff];
    const fullLen = itcOff + 1 + (itcFull + 1) * 2 + itcFull * 20;
    if (itcFull < 1 || itcFull > 63 || fullLen > d.length) return undefined;
    const base = itcOff + 1;
    const widthsPx: number[] = [];
    for (let i = 0; i < itcFull; i++) {
      const a = i16(d, base + i * 2);
      const b = i16(d, base + (i + 1) * 2);
      const w = twipToPx(Math.abs(b - a));
      widthsPx.push(w > 0 ? w : 60);
    }
    const cells: Tc80Info[] = [];
    const tcBase = base + (itcFull + 1) * 2;
    for (let i = 0; i < itcFull; i++) {
      const t = tcBase + i * 20;
      const grf = u16(d, t);
      const horzMerge = grf & 0x03;
      const vertMerge = (grf >> 5) & 0x03;
      const vertAlign = (grf >> 7) & 0x03;
      const borders: Tc80Info["borders"] = {};
      const top = parseBrc80(d.subarray(t + 4, t + 8));
      const left = parseBrc80(d.subarray(t + 8, t + 12));
      const bottom = parseBrc80(d.subarray(t + 12, t + 16));
      const right = parseBrc80(d.subarray(t + 16, t + 20));
      if (top) borders.top = top;
      if (left) borders.left = left;
      if (bottom) borders.bottom = bottom;
      if (right) borders.right = right;
      cells.push({ horzMerge, vertMerge, vertAlign, borders });
    }
    return { widthsPx, cells };
  };
  const full = tryFull(2) ?? tryFull(1);
  if (full) return full;
  // 旧式精简：itc(1) + 边界 i16(itc+1)
  const itc = d[0];
  if (itc < 1 || itc > 63 || 1 + (itc + 1) * 2 > d.length) return undefined;
  const widthsPx: number[] = [];
  for (let i = 0; i < itc; i++) {
    const a = i16(d, 1 + i * 2);
    const b = i16(d, 1 + (i + 1) * 2);
    const w = twipToPx(Math.abs(b - a));
    widthsPx.push(w > 0 ? w : 60);
  }
  return { widthsPx };
}

function applyPapxSprms(out: BinParaProps, sprms: Uint8Array): void {
  let i = 0;
  let guard = 0;
  while (i + 2 <= sprms.length && guard++ < 1200) {
    const sprm = u16(sprms, i);
    if (sprm === 0) break;
    i += 2;
    const res = sprmOperand(sprms, i, sprm);
    if (!res) break;
    i = res.next;
    const d = res.op;
    if (d.length === 0) continue;
    switch (sprm) {
      case 0x2461: // PJc（新）
      case 0x2403: // PJc（旧）
        out.jc = d[0] === 1 ? "center" : d[0] === 2 ? "right" : d[0] === 3 || d[0] === 4 ? "justify" : "left";
        break;
      case 0x2407: // PFPageBreakBefore
        out.pageBreakBefore = d[0] !== 0;
        break;
      case 0x260a: // PIlvl
        out.ilvl = d[0];
        break;
      case 0x460b: // PIlfo
        out.ilfo = u16(d, 0);
        break;
      case 0x840e: // PDxaRight（旧）
      case 0x845d: // PDxaRight（新）
        out.dxaRight = i16(d, 0);
        break;
      case 0x840f: // PDxaLeft（旧）
      case 0x845e: // PDxaLeft（新）
        out.dxaLeft = i16(d, 0);
        break;
      case 0x8411: // PDxaLeft1（旧，负为悬挂）
      case 0x8460: // PDxaLeft1（新）
        out.dxaLeft1 = i16(d, 0);
        break;
      case 0x6412: // PDyaLine
        out.lspd = { dyaLine: i16(d, 0), fMultLine: u16(d, 2) };
        break;
      case 0xa413: // PDyaBefore
        out.dyaBefore = i16(d, 0);
        break;
      case 0xa414: // PDyaAfter
        out.dyaAfter = i16(d, 0);
        break;
      case 0x2416: // PFInTable
        out.inTable = d[0] !== 0;
        break;
      case 0x2417: // PFTtp
        out.ttp = d[0] !== 0;
        break;
      case 0x6424: // PBrcTop（旧 Brc80）
        out.brcTop = parseBrc80(d) ?? null;
        break;
      case 0x6425: // PBrcLeft（旧）
        out.brcLeft = parseBrc80(d) ?? null;
        break;
      case 0x6426: // PBrcBottom（旧）
        out.brcBottom = parseBrc80(d) ?? null;
        break;
      case 0x6427: // PBrcRight（旧）
        out.brcRight = parseBrc80(d) ?? null;
        break;
      case 0xc64e: // PBrcTop（新 Brc）
        out.brcTop = parseBrcNew(d) ?? null;
        break;
      case 0xc64f: // PBrcLeft（新）
        out.brcLeft = parseBrcNew(d) ?? null;
        break;
      case 0xc650: // PBrcBottom（新）
        out.brcBottom = parseBrcNew(d) ?? null;
        break;
      case 0xc651: // PBrcRight（新）
        out.brcRight = parseBrcNew(d) ?? null;
        break;
      case 0x442d: {
        // PShd80（2 字节位域）
        const v = u16(d, 0);
        const c = shd80ToColor(v);
        out.shading = c ?? null;
        break;
      }
      case 0xc64d: {
        // PShd（10 字节 Shd）
        if (d.length >= 10) out.shading = shdToColor(d, 0) ?? null;
        break;
      }
      case 0xd609: {
        // TDefTableShd80：每格 2 字节
        const arr: Array<string | undefined> = [];
        for (let k = 0; k + 2 <= d.length; k += 2) arr.push(shd80ToColor(u16(d, k)));
        out.tblShading = arr;
        break;
      }
      case 0xd612: {
        // TDefTableShd：每格 10 字节
        const arr: Array<string | undefined> = [];
        for (let k = 0; k + 10 <= d.length; k += 10) arr.push(shdToColor(d, k));
        out.tblShading = arr;
        break;
      }
      case 0xd613: {
        // TTableBorders：6 × Brc(8B)
        if (d.length >= 48) {
          const b = parseTableBorders(d, true);
          if (b) out.tableBorders = b;
        }
        break;
      }
      case 0xd605: {
        // TTableBorders80：6 × Brc80(4B)
        if (d.length >= 24) {
          const b = parseTableBorders(d, false);
          if (b) out.tableBorders = b;
        }
        break;
      }
      case 0xd608: {
        // TDefTable
        const def = parseTDefTable(d);
        if (def) out.tblDef = def;
        break;
      }
      case 0x9407: // TDyaRowHeight
        out.dyaRowHeight = i16(d, 0);
        break;
      case 0x360d: // TPc（表格定位码）
        out.tblPc = d[0];
        break;
      case 0x5400: // TJc90
      case 0x548a: // TJc
        out.tblJc = u16(d, 0);
        break;
      case 0x940e: // TDxaAbs（特殊值：0xFFFC 居中、0xFFF8 右对齐）
        out.tblDxaAbs = i16(d, 0);
        break;
      case 0x940f: // TDyaAbs
        out.tblDyaAbs = i16(d, 0);
        break;
      case 0xd634: {
        // TCellPaddingDefault（CSSAOperand）：itcFirst(1) itcLim(1) grfbrc(1) ftsWidth(1) wWidth(2)
        if (d.length >= 6 && d[0] === 0 && d[1] === 1) {
          const grf = d[2];
          const w = d[3] === 3 ? Math.max(0, twipToPx(u16(d, 4))) : 0;
          const mar = out.tblCellMar ?? (out.tblCellMar = {});
          if (grf & 0x01) mar.topPx = w;
          if (grf & 0x02) mar.leftPx = w;
          if (grf & 0x04) mar.bottomPx = w;
          if (grf & 0x08) mar.rightPx = w;
        }
        break;
      }
      default:
        break;
    }
  }
}

function parsePapxSprms(sprms: Uint8Array): BinParaProps {
  const out: BinParaProps = {};
  applyPapxSprms(out, sprms);
  return out;
}

/* ============================ FKP 页表 ============================ */

class FkpBoard {
  private readonly stream: Uint8Array;
  private readonly afc: number[];
  private readonly apn: number[];

  constructor(stream: Uint8Array, table: Uint8Array, fcPlc: number, lcbPlc: number) {
    this.stream = stream;
    this.afc = [];
    this.apn = [];
    if (lcbPlc < 12 || fcPlc <= 0) return;
    const plc = readPlc(stream, table, fcPlc, lcbPlc);
    if (!plc) return;
    const n = Math.floor((lcbPlc - 4) / 8);
    if (n <= 0) return;
    for (let i = 0; i <= n; i++) this.afc.push(u32(plc, i * 4));
    for (let i = 0; i < n; i++) this.apn.push(u32(plc, (n + 1) * 4 + i * 4));
  }

  pageIndexFor(fc: number): number {
    const { afc } = this;
    if (afc.length < 2) return -1;
    if (fc < afc[0] || fc >= afc[afc.length - 1]) return -1;
    let lo = 0;
    let hi = afc.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (afc[mid] <= fc) lo = mid;
      else hi = mid - 1;
    }
    if (fc < afc[lo] || fc >= afc[lo + 1]) return -1;
    return lo;
  }

  page(pi: number): Uint8Array | null {
    const pn = this.apn[pi];
    if (pn === undefined) return null;
    const off = pn * 512;
    if (off + 512 > this.stream.length) return null;
    return this.stream.subarray(off, off + 512);
  }
}

interface ChpxSpan {
  fcStart: number;
  fcEnd: number;
  props: BinRunProps | null;
}

class ChpxLookup {
  private readonly pages = new Map<number, ChpxSpan[]>();
  private readonly board: FkpBoard;

  constructor(board: FkpBoard) {
    this.board = board;
  }

  private spansOf(pi: number): ChpxSpan[] {
    let spans = this.pages.get(pi);
    if (spans) return spans;
    spans = [];
    const page = this.board.page(pi);
    if (page) {
      const crun = page[511];
      if (crun > 0 && crun <= 101) {
        const rgsz = (crun + 1) * 4;
        if (rgsz + crun <= 511) {
          for (let i = 0; i < crun; i++) {
            const fcStart = u32(page, i * 4);
            const fcEnd = u32(page, (i + 1) * 4);
            const bOff = page[rgsz + i];
            let props: BinRunProps | null = null;
            if (bOff !== 0) {
              const pos = bOff * 2;
              if (pos + 1 <= 511) {
                const cb = page[pos];
                const grpprl = page.subarray(pos + 1, Math.min(511, pos + 1 + cb));
                props = parseChpxSprms(grpprl);
              }
            }
            spans!.push({ fcStart, fcEnd, props });
          }
        }
      }
    }
    this.pages.set(pi, spans);
    return spans;
  }

  lookup(fc: number): BinRunProps | null {
    const pi = this.board.pageIndexFor(fc);
    if (pi < 0) return null;
    const spans = this.spansOf(pi);
    let lo = 0;
    let hi = spans.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const s = spans[mid];
      if (fc < s.fcStart) hi = mid - 1;
      else if (fc >= s.fcEnd) lo = mid + 1;
      else return s.props;
    }
    // 边界容错：取覆盖 fc 的最后一个区间
    for (let i = spans.length - 1; i >= 0; i--) {
      if (spans[i].fcStart <= fc) return spans[i].props;
    }
    return null;
  }
}

interface PapxSpan {
  fcStart: number;
  fcEnd: number;
  istd: number;
  props: BinParaProps;
}

class PapxLookup {
  private readonly pages = new Map<number, PapxSpan[]>();
  private readonly board: FkpBoard;
  private readonly bxSize: number;

  constructor(board: FkpBoard, nFib: number) {
    this.board = board;
    this.bxSize = nFib <= 0xc1 ? 13 : 1;
  }

  private spansOf(pi: number): PapxSpan[] {
    let spans = this.pages.get(pi);
    if (spans) return spans;
    spans = [];
    const page = this.board.page(pi);
    if (page) {
      const crun = page[511];
      if (crun > 0 && crun <= 101) {
        for (const bxSize of this.bxSize === 13 ? [13, 1] : [1, 13]) {
          const headerEnd = (crun + 1) * 4 + crun * bxSize;
          if (headerEnd > 511) continue;
          // 粗略校验：bOffset 指向的 PAPX 位置合法
          let plausible = true;
          for (let i = 0; i < crun; i++) {
            const bOff = page[(crun + 1) * 4 + i * bxSize];
            const pos = bOff * 2;
            if (bOff !== 0 && (pos + 2 > 511 || page[pos] > 64)) {
              plausible = false;
              break;
            }
          }
          if (!plausible) continue;
          for (let i = 0; i < crun; i++) {
            const fcStart = u32(page, i * 4);
            const fcEnd = u32(page, (i + 1) * 4);
            const bOff = page[(crun + 1) * 4 + i * bxSize];
            let istd = 0;
            let sprms: Uint8Array | null = null;
            if (bOff !== 0) {
              const off = bOff * 2;
              if (off + 3 <= 511) {
                const cb = page[off];
                let start: number;
                let len: number;
                if (cb === 0) {
                  // 标准写法：cb=0 后跟 2 字节长度（字节数），正文从 off+3 开始
                  // WPS 写法：cb=0 后跟 1 字节长度（以 2 字节为单位），正文从 off+2 开始
                  const stdStart = off + 3;
                  const stdLen = u16(page, off + 1);
                  const stdOk =
                    stdLen >= 2 && stdStart + stdLen <= 511 && u16(page, stdStart) <= 0x0fff &&
                    sprmsWellFormed(page.subarray(stdStart, stdStart + stdLen));
                  const wpsStart = off + 2;
                  const wpsLen = page[off + 1] * 2;
                  const wpsOk =
                    wpsLen >= 2 && wpsStart + wpsLen <= 511 && u16(page, wpsStart) <= 0x0fff &&
                    sprmsWellFormed(page.subarray(wpsStart, wpsStart + wpsLen));
                  if (stdOk && !wpsOk) {
                    start = stdStart;
                    len = stdLen;
                  } else if (wpsOk) {
                    start = wpsStart;
                    len = wpsLen;
                  } else if (stdStart + stdLen <= 511) {
                    start = stdStart;
                    len = stdLen;
                  } else {
                    start = wpsStart;
                    len = wpsLen;
                  }
                } else {
                  len = cb * 2 - 1;
                  start = off + 1;
                }
                const end = Math.min(511, start + len);
                if (end - start >= 2) {
                  const grpprl = page.subarray(start, end);
                  istd = u16(grpprl, 0);
                  sprms = grpprl.subarray(2);
                }
              }
            }
            const props = sprms ? parsePapxSprms(sprms) : {};
            spans!.push({ fcStart, fcEnd, istd, props });
          }
          break;
        }
      }
    }
    this.pages.set(pi, spans);
    return spans;
  }

  lookup(fc: number): { istd: number; props: BinParaProps } | null {
    const pi = this.board.pageIndexFor(fc);
    if (pi < 0) return null;
    const spans = this.spansOf(pi);
    let lo = 0;
    let hi = spans.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const s = spans[mid];
      if (fc < s.fcStart) hi = mid - 1;
      else if (fc >= s.fcEnd) lo = mid + 1;
      else return { istd: s.istd, props: s.props };
    }
    for (let i = spans.length - 1; i >= 0; i--) {
      if (spans[i].fcStart <= fc) return { istd: spans[i].istd, props: spans[i].props };
    }
    return null;
  }
}

/* ============================ 图片 ============================ */

interface ImageInfo {
  data: Uint8Array;
  mime: string;
  wPx: number;
  hPx: number;
}

function pngSize(b: Uint8Array, off: number): { w: number; h: number } | null {
  if (off + 24 > b.length) return null;
  if (b[off] !== 0x89 || b[off + 1] !== 0x50 || b[off + 2] !== 0x4e || b[off + 3] !== 0x47) return null;
  const w = (b[off + 16] << 24) | (b[off + 17] << 16) | (b[off + 18] << 8) | b[off + 19];
  const h = (b[off + 20] << 24) | (b[off + 21] << 16) | (b[off + 22] << 8) | b[off + 23];
  return w > 0 && h > 0 ? { w, h } : null;
}

function jpegSize(b: Uint8Array, off: number, end: number): { w: number; h: number } | null {
  let p = off + 2;
  while (p + 9 < end) {
    if (b[p] !== 0xff) {
      p++;
      continue;
    }
    const marker = b[p + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      p += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) break;
    const segLen = (b[p + 2] << 8) | b[p + 3];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const h = (b[p + 5] << 8) | b[p + 6];
      const w = (b[p + 7] << 8) | b[p + 8];
      return w > 0 && h > 0 ? { w, h } : null;
    }
    if (segLen < 2) break;
    p += 2 + segLen;
  }
  return null;
}

/** 扫描命中的图片：完整字节 + mime */
interface ImageHit {
  data: Uint8Array;
  mime: string;
}

function i32(b: Uint8Array, o: number): number {
  return u32(b, o) | 0;
}

/** 字节偏移处是否匹配给定魔数 */
function matchBytes(b: Uint8Array, off: number, sig: number[]): boolean {
  if (off < 0 || off + sig.length > b.length) return false;
  for (let i = 0; i < sig.length; i++) if (b[off + i] !== sig[i]) return false;
  return true;
}

const EMF_SIG = [0x20, 0x45, 0x4d, 0x46]; // " EMF"
const WMF_PLACEABLE_KEY = [0xd7, 0xcd, 0xc6, 0x9a];

/** EMF：从 rclFrame（0.01mm，@24 起 4 个 i32）换算逻辑尺寸（px，96dpi） */
function emfFrameSize(b: Uint8Array): { w: number; h: number } | null {
  if (b.length < 88 || !matchBytes(b, 40, EMF_SIG)) return null;
  const left = i32(b, 24);
  const top = i32(b, 28);
  const right = i32(b, 32);
  const bottom = i32(b, 36);
  const fw = Math.abs(right - left);
  const fh = Math.abs(bottom - top);
  if (fw <= 0 || fh <= 0) return null;
  // 0.01mm → px：px = 0.01mm 数 / 2540 * 96
  return { w: (fw * 96) / 2540, h: (fh * 96) / 2540 };
}

/** WMF：placeable 头 bbox 与 inch 换算逻辑尺寸（px）；标准 WMF 头无尺寸信息返回 null */
function wmfPlaceableSize(b: Uint8Array): { w: number; h: number } | null {
  if (b.length < 22 || !matchBytes(b, 0, WMF_PLACEABLE_KEY)) return null;
  const left = i16(b, 6);
  const top = i16(b, 8);
  const right = i16(b, 10);
  const bottom = i16(b, 12);
  const inch = u16(b, 14);
  const bw = Math.abs(right - left);
  const bh = Math.abs(bottom - top);
  if (bw <= 0 || bh <= 0 || inch <= 0) return null;
  return { w: (bw * 96) / inch, h: (bh * 96) / inch };
}

/** WMF 总长（字节）：placeable 头（22 字节）后接标准头，mtSize@+6 以 16 位字为单位；无效返回 -1 */
function wmfTotalBytes(b: Uint8Array, pos: number): number {
  let hdr = pos;
  let prefix = 0;
  if (matchBytes(b, pos, WMF_PLACEABLE_KEY)) {
    hdr = pos + 22;
    prefix = 22;
  }
  if (hdr + 18 > b.length) return -1;
  if ((b[hdr] !== 0x01 && b[hdr] !== 0x02) || b[hdr + 1] !== 0x00 || b[hdr + 2] !== 0x09 || b[hdr + 3] !== 0x00) {
    return -1;
  }
  const words = u32(b, hdr + 6);
  if (words < 9 || words > 16 * 1024 * 1024) return -1;
  const total = prefix + words * 2;
  return pos + total <= b.length ? total : -1;
}

/** 裸 DIB（BITMAPINFOHEADER 起头的像素数据）：补 14 字节 BMP 文件头，返回完整 BMP 字节 */
function dibToBmp(b: Uint8Array, off: number, limit: number): ImageHit | null {
  if (off + 40 > limit) return null;
  const hdrSize = u32(b, off);
  if (hdrSize !== 40 && hdrSize !== 108 && hdrSize !== 124) return null;
  if (off + hdrSize > limit) return null;
  const w = i32(b, off + 4);
  const hRaw = i32(b, off + 8);
  const planes = u16(b, off + 12);
  const bpp = u16(b, off + 14);
  const compression = u32(b, off + 16);
  if (planes !== 1) return null;
  if (w <= 0 || w > 10000 || hRaw === 0 || Math.abs(hRaw) > 10000) return null;
  if (bpp !== 1 && bpp !== 4 && bpp !== 8 && bpp !== 16 && bpp !== 24 && bpp !== 32) return null;
  if (compression !== 0 && compression !== 3) return null; // BI_RGB / BI_BITFIELDS
  let palette = 0;
  if (bpp <= 8) palette = (1 << bpp) * 4;
  else if (compression === 3) palette = 12;
  const stride = ((w * bpp + 31) >>> 5) << 2;
  const pixelBytes = stride * Math.abs(hRaw);
  const payload = hdrSize + palette + pixelBytes;
  if (off + payload > limit) return null; // 数据不完整，不按裸 DIB 处理
  const out = new Uint8Array(14 + payload);
  const dv = new DataView(out.buffer);
  out[0] = 0x42; // "BM"
  out[1] = 0x4d;
  dv.setUint32(2, out.length, true); // bfSize
  dv.setUint32(10, 14 + hdrSize + palette, true); // bfOffBits
  out.set(b.subarray(off, off + payload), 14);
  return { data: out, mime: "image/bmp" };
}

/**
 * 在字节区间内定位图片并截取为完整字节：
 * PNG/JPEG 按块/标记截断，GIF/TIFF 取到区间尾，BMP 取到 bfSize，
 * EMF 由 " EMF" 签名回退 40 字节取头并按 nBytes 截断，WMF 按 placeable/标准头与 mtSize 截断，
 * 裸 DIB 由 BITMAPINFOHEADER 校验后补 14 字节 BMP 头。
 */
function findImageInRange(b: Uint8Array, start: number, end: number): ImageHit | null {
  const limit = Math.min(b.length, end);
  const from = Math.max(0, start);
  for (let i = from; i + 8 <= limit; i++) {
    // PNG
    if (b[i] === 0x89 && b[i + 1] === 0x50 && b[i + 2] === 0x4e && b[i + 3] === 0x47) {
      let imgEnd = limit;
      let p = i + 8;
      while (p + 12 <= limit) {
        const len = ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0;
        const type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
        const next = p + 12 + len;
        if (next > limit) break;
        if (type === "IEND") {
          imgEnd = next;
          break;
        }
        p = next;
      }
      return { data: b.subarray(i, imgEnd), mime: "image/png" };
    }
    // JPEG
    if (b[i] === 0xff && b[i + 1] === 0xd8 && b[i + 2] === 0xff) {
      let imgEnd = limit;
      let p = i + 2;
      while (p + 1 < limit) {
        if (b[p] === 0xff && b[p + 1] === 0xd9) {
          imgEnd = p + 2;
          break;
        }
        p++;
      }
      return { data: b.subarray(i, imgEnd), mime: "image/jpeg" };
    }
    // GIF
    if (b[i] === 0x47 && b[i + 1] === 0x49 && b[i + 2] === 0x46 && b[i + 3] === 0x38) {
      return { data: b.subarray(i, limit), mime: "image/gif" };
    }
    // BMP（bfSize@2 为文件总长）
    if (b[i] === 0x42 && b[i + 1] === 0x4d) {
      const bfSize = u32(b, i + 2);
      const imgEnd = bfSize >= 26 && i + bfSize <= limit ? i + bfSize : limit;
      return { data: b.subarray(i, imgEnd), mime: "image/bmp" };
    }
    // TIFF（II*\0 / MM\0*），结束位置需解析 IFD，保守取到区间尾
    if (
      (b[i] === 0x49 && b[i + 1] === 0x49 && b[i + 2] === 0x2a && b[i + 3] === 0x00) ||
      (b[i] === 0x4d && b[i + 1] === 0x4d && b[i + 2] === 0x00 && b[i + 3] === 0x2a)
    ) {
      return { data: b.subarray(i, limit), mime: "image/tiff" };
    }
    // EMF：签名 " EMF" 位于头偏移 40
    if (b[i] === 0x20 && b[i + 1] === 0x45 && b[i + 2] === 0x4d && b[i + 3] === 0x46 && i - 40 >= from) {
      const pos = i - 40;
      const nBytes = u32(b, pos + 48);
      const imgEnd = nBytes >= 88 && pos + nBytes <= limit ? pos + nBytes : limit;
      return { data: b.subarray(pos, imgEnd), mime: "image/x-emf" };
    }
    // WMF：placeable 魔数（D7 CD C6 9A）或标准 WMF 头（01/02 00 09 00 + 版本 0x0300）
    if (
      matchBytes(b, i, WMF_PLACEABLE_KEY) ||
      ((b[i] === 0x01 || b[i] === 0x02) &&
        b[i + 1] === 0x00 &&
        b[i + 2] === 0x09 &&
        b[i + 3] === 0x00 &&
        b[i + 4] === 0x00 &&
        b[i + 5] === 0x03)
    ) {
      const total = wmfTotalBytes(b, i);
      const imgEnd = total > 0 && i + total <= limit ? i + total : limit;
      return { data: b.subarray(i, imgEnd), mime: "image/x-wmf" };
    }
    // 裸 DIB：BITMAPINFOHEADER（28 00 00 00）起头，补 BMP 文件头
    if (b[i] === 0x28 && b[i + 1] === 0x00 && b[i + 2] === 0x00 && b[i + 3] === 0x00) {
      const dib = dibToBmp(b, i, limit);
      if (dib) return dib;
    }
  }
  return null;
}

function gifSize(b: Uint8Array, off: number): { w: number; h: number } | null {
  if (off + 10 > b.length) return null;
  if (b[off] !== 0x47 || b[off + 1] !== 0x49 || b[off + 2] !== 0x46) return null;
  const w = b[off + 6] | (b[off + 7] << 8);
  const h = b[off + 8] | (b[off + 9] << 8);
  return w > 0 && h > 0 ? { w, h } : null;
}

/**
 * 读取 PICF：lcb@0（PICF+图片总长）、cbHeader@4（PICF 头长）、mfp.mm@6、
 * 显示尺寸 dxaGoal@28 / dyaGoal@30（twips，裁剪前绝对宽高）乘以用户缩放
 * mx@32 / my@34（单位 0.1%，1000 = 100%）；图片数据位于 [offset+cbHeader, offset+lcb)。
 * 头部不完整时退化为在 [offset+4, offset+lcb) 内嗅探图片签名（兼容旧式精简数据）。
 */
function loadPictImage(dataStream: Uint8Array | undefined, offset: number): ImageInfo | null {
  if (!dataStream || offset < 0 || offset + 8 >= dataStream.length) return null;
  const lcb = u32(dataStream, offset);
  const cbHeader = u16(dataStream, offset + 4);
  let dataStart = offset + cbHeader;
  let dataEnd = offset + lcb;
  const exact = lcb >= 16 && cbHeader >= 0x20 && dataStart < dataEnd && dataEnd <= dataStream.length;
  if (!exact) {
    dataStart = offset + 4;
    dataEnd = Math.min(dataStream.length, offset + 4 + (lcb > 0 && lcb < 64 * 1024 * 1024 ? lcb : 0));
    if (dataEnd <= offset + 8) dataEnd = Math.min(dataStream.length, offset + 4096 + 1024);
  }
  const hit = findImageInRange(dataStream, dataStart, dataEnd);
  if (!hit) return null;
  const data = hit.data;
  const sniffed = sniffImageMime(data) ?? hit.mime;
  // 显示尺寸：PICF 的 dxaGoal@28 / dyaGoal@30（twips）乘以用户缩放 mx@32 / my@34（0.1% 单位）
  let goalW = 0;
  let goalH = 0;
  if (offset + 36 <= dataStream.length) {
    const dxaGoal = u16(dataStream, offset + 28);
    const dyaGoal = u16(dataStream, offset + 30);
    if (dxaGoal > 60 && dxaGoal < 60000 && dyaGoal > 60 && dyaGoal < 60000) {
      const mx = u16(dataStream, offset + 32) || 1000;
      const my = u16(dataStream, offset + 34) || 1000;
      goalW = (twipToPx(dxaGoal) * mx) / 1000;
      goalH = (twipToPx(dyaGoal) * my) / 1000;
    }
  }
  let wPx = 0;
  let hPx = 0;
  if (sniffed === "image/x-emf" || sniffed === "image/x-wmf") {
    // 元文件尺寸优先取自身逻辑尺寸：parseMetafile，其次 EMF rclFrame / WMF placeable bbox
    let metaW = 0;
    let metaH = 0;
    try {
      const meta = parseMetafile(data);
      if (meta && meta.width > 0 && meta.height > 0) {
        metaW = meta.width;
        metaH = meta.height;
      }
    } catch {
      metaW = 0;
      metaH = 0;
    }
    if (metaW <= 0 || metaH <= 0) {
      const own = sniffed === "image/x-emf" ? emfFrameSize(data) : wmfPlaceableSize(data);
      if (own) {
        metaW = own.w;
        metaH = own.h;
      }
    }
    if (metaW > 0 && metaH > 0) {
      wPx = metaW;
      hPx = metaH;
    }
  }
  if (wPx <= 0 || hPx <= 0) {
    if (goalW > 0 && goalH > 0) {
      wPx = goalW;
      hPx = goalH;
    } else {
      const size =
        sniffed === "image/png"
          ? pngSize(data, 0) ?? jpegSize(data, 0, data.length)
          : sniffed === "image/gif"
            ? gifSize(data, 0)
            : jpegSize(data, 0, data.length);
      if (size) {
        wPx = size.w;
        hPx = size.h;
      } else if (sniffed === "image/bmp") {
        // BMP 像素尺寸：宽 @18、高 @22（负高表示自上而下）
        const bw = i32(data, 18);
        const bh = i32(data, 22);
        if (bw > 0 && bh !== 0) {
          wPx = bw;
          hPx = Math.abs(bh);
        } else {
          wPx = 200;
          hPx = 150;
        }
      } else {
        wPx = 200;
        hPx = 150;
      }
    }
  }
  return { data, mime: sniffed, wPx, hPx };
}

/* ============================ 段落属性映射 ============================ */

function mapParaprops(p: BinParaProps): Partial<DocParagraph> {
  const out: Partial<DocParagraph> = {};
  if (p.jc) out.align = p.jc;
  if (p.dxaLeft !== undefined) out.marginLeftPx = Math.max(0, twipToPx(p.dxaLeft));
  if (p.dxaRight !== undefined) out.marginRightPx = Math.max(0, twipToPx(p.dxaRight));
  if (p.dxaLeft1 !== undefined) out.firstLinePx = twipToPx(p.dxaLeft1);
  if (p.dyaBefore !== undefined && p.dyaBefore > 0) out.spaceBeforePt = p.dyaBefore / 20;
  if (p.dyaAfter !== undefined && p.dyaAfter > 0) out.spaceAfterPt = p.dyaAfter / 20;
  if (p.lspd) {
    if (p.lspd.fMultLine === 1) {
      if (p.lspd.dyaLine > 0) out.lineSpacing = p.lspd.dyaLine / 240;
    } else if (p.lspd.dyaLine !== 0) {
      out.lineSpacingPt = Math.abs(p.lspd.dyaLine) / 20;
    }
  }
  if (p.pageBreakBefore) out.pageBreakBefore = true;
  if (p.brcTop) out.borderTop = p.brcTop;
  if (p.brcBottom) out.borderBottom = p.brcBottom;
  if (p.brcLeft) out.borderLeft = p.brcLeft;
  if (p.brcRight) out.borderRight = p.brcRight;
  if (p.shading) out.shading = p.shading;
  return out;
}

/* ============================ 流/表读取辅助 ============================ */

/** 从 Table 流（优先）或 WordDocument 流读取 FIB 指向的 PLC/表数据（兼容旧式布局） */
function readPlc(stream: Uint8Array, table: Uint8Array, fc: number, lcb: number): Uint8Array | null {
  if (fc < 0 || lcb <= 0) return null;
  const fromTable = slice(table, fc, lcb);
  if (fromTable) return fromTable;
  return fc > 0 ? slice(stream, fc, lcb) : null;
}

/** 纯 CP 数组 PLC：每 4 字节一个 CP */
function parseCpArray(plc: Uint8Array | null): number[] {
  if (!plc || plc.length < 4) return [];
  const count = Math.floor(plc.length / 4);
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(u32(plc, i * 4));
  return out;
}

/** PlcffndRef / PlcfendRef：aCP(n+1 个 u32) + aFtnIdx(n 个 u16)，n = (lcb-4)/6 */
function parseNoteRefs(plc: Uint8Array | null): Array<{ cp: number; idx: number }> {
  if (!plc || plc.length < 10) return [];
  const n = Math.floor((plc.length - 4) / 6);
  if (n <= 0) return [];
  const dataOff = (n + 1) * 4;
  if (dataOff + n * 2 > plc.length) return [];
  const out: Array<{ cp: number; idx: number }> = [];
  for (let i = 0; i < n; i++) out.push({ cp: u32(plc, i * 4), idx: u16(plc, dataOff + i * 2) });
  return out;
}

/* ============================ 解析状态 ============================ */

interface NoteRefHit {
  kind: "footnote" | "endnote";
  id: string;
  label: string;
}

interface ParseState {
  ctx: ParseContext;
  stream: Uint8Array;
  table: Uint8Array;
  docText: DocText;
  ccpText: number;
  /** 正文文本（CP 0..ccpText） */
  mainText: string;
  chpx: ChpxLookup;
  papx: PapxLookup;
  assets: Record<string, { data: Uint8Array; mime: string }>;
  imgCounter: number;
  dataStream?: Uint8Array;
  warnOnce: (code: string, message: string) => void;
  stsh: StshTable | null;
  /** istd → 合并后的样式链 CHPX 属性缓存 */
  paraChpCache: Map<number, BinRunProps>;
  fonts: DocFontInfo[];
  lists?: DocLists;
  listScheme: DocListScheme;
  numState: Map<string, (number | undefined)[]>;
  noteRefs: Map<number, NoteRefHit>;
}

/* ============================ 样式/字体辅助 ============================ */

function baseRunFtc(st: ParseState): BinRunProps {
  const out: BinRunProps = {};
  if (!st.stsh) return out;
  out.fontFtc = st.stsh.ftcAsci;
  out.fontCjkFtc = st.stsh.ftcFe;
  out.fontOtherFtc = st.stsh.ftcOther;
  return out;
}

/** 解析某样式（段落样式或字符样式）继承链上的 CHPX sprms，结果按 istd 缓存 */
function styleChpChainProps(st: ParseState, istd: number): BinRunProps {
  const hit = st.paraChpCache.get(istd);
  if (hit) return hit;
  const out: BinRunProps = {};
  if (st.stsh) {
    for (const s of styleChain(st.stsh, istd)) {
      if (s.chpxUpx && s.chpxUpx.length > 0) applyChpxSprms(out, s.chpxUpx);
    }
  }
  st.paraChpCache.set(istd, out);
  return out;
}

function fontNameOf(st: ParseState, ftc: number | undefined): string | undefined {
  if (ftc === undefined || ftc < 0) return undefined;
  const f = st.fonts[ftc];
  const name = (f?.name || f?.altName || "").trim();
  return name || undefined;
}

function makeRun(text: string, rp: BinRunProps | null, st: ParseState): DocRun {
  const run: DocRun = { text, sizePt: rp?.sizePt ?? 10.5, color: rp?.color ?? "#000000" };
  if (rp?.bold) run.bold = true;
  if (rp?.italic) run.italic = true;
  if (rp?.underline) run.underline = true;
  if (rp?.strike) run.strike = true;
  if (rp?.highlight) run.highlight = rp.highlight;
  if (rp?.baseline) run.baseline = rp.baseline;
  const ascii = fontNameOf(st, rp?.fontFtc) ?? fontNameOf(st, rp?.fontOtherFtc);
  const cjk = fontNameOf(st, rp?.fontCjkFtc) ?? fontNameOf(st, rp?.fontOtherFtc);
  if (ascii) run.font = ascii;
  if (cjk) run.fontCjk = cjk;
  return run;
}

function propsKey(rp: BinRunProps | null): string {
  if (!rp) return "";
  return [
    rp.bold ? 1 : 0,
    rp.italic ? 1 : 0,
    rp.underline ? 1 : 0,
    rp.strike ? 1 : 0,
    rp.sizePt ?? "",
    rp.color ?? "",
    rp.highlight ?? "",
    rp.baseline ?? "",
    rp.fontFtc ?? "",
    rp.fontCjkFtc ?? "",
    rp.fontOtherFtc ?? ""
  ].join("|");
}

/* ============================ 段落构建 ============================ */

/** 将 [startCp, endCp) 范围文本转为 DocParagraph（不含段落标记） */
function buildParagraph(
  st: ParseState,
  startCp: number,
  endCp: number,
  hit: { istd: number; props: BinParaProps } | null
): DocParagraph {
  const istd = hit?.istd ?? 0;
  const direct = hit?.props;

  // 样式链 PAPX（基样式 → 自身）
  const styleProps: BinParaProps = {};
  if (st.stsh) {
    for (const s of styleChain(st.stsh, istd)) {
      const g = papxUpuGrpprl(s.papxUpx);
      if (g && g.length > 0) applyPapxSprms(styleProps, g);
    }
  }
  const preProps: BinParaProps = {};
  mergeParaProps(preProps, styleProps);
  mergeParaProps(preProps, direct);

  // 列表：lfo 级别属性（样式后、直接格式前）+ 编号推进
  let listProps: BinParaProps | null = null;
  let listInfo: DocListInfo | undefined;
  const ilfo = preProps.ilfo ?? 0;
  if (ilfo > 0 && st.lists) {
    const ilvl = Math.max(0, Math.min(8, preProps.ilvl ?? 0));
    const lv = lfoLevel(st.lists, ilfo, ilvl);
    if (lv) {
      listProps = {};
      if (lv.papxSprms.length > 0) applyPapxSprms(listProps, lv.papxSprms);
      if (lv.leftTwips !== undefined && listProps.dxaLeft === undefined) listProps.dxaLeft = lv.leftTwips;
      if (lv.hangingTwips !== undefined && listProps.dxaLeft1 === undefined) listProps.dxaLeft1 = -lv.hangingTwips;
      else if (lv.firstLineTwips !== undefined && listProps.dxaLeft1 === undefined) listProps.dxaLeft1 = lv.firstLineTwips;
      listInfo = nextListMarker(st.listScheme, String(ilfo), ilvl, st.numState);
      if (listInfo && listInfo.number === "") listInfo = undefined;
    }
  }

  // 最终有效段落属性：样式 → 列表级 → 直接格式
  const effective: BinParaProps = {};
  mergeParaProps(effective, styleProps);
  if (listProps) mergeParaProps(effective, listProps);
  mergeParaProps(effective, direct);

  const out: DocParagraph = { kind: "paragraph", runs: [] };
  const mapped = mapParaprops(effective);
  Object.assign(out, mapped);
  if (st.stsh && istd > 0) {
    const style = styleAt(st.stsh, istd);
    if (style?.name) out.styleId = style.name;
  }
  if (listInfo) out.list = listInfo;
  out.defaultSizePt = 10.5;
  out.defaultColor = "#000000";

  // 段落样式链 CHPX（作为 run 的继承基底）
  const paraChp = styleChpChainProps(st, istd);
  const ftcBase = baseRunFtc(st);

  const fieldStack: number[] = [];
  let runText = "";
  let curKey = "";
  let curProps: BinRunProps | null = null;

  const flush = (): void => {
    if (runText !== "") {
      out.runs.push(makeRun(runText, curProps, st));
      runText = "";
    }
  };

  let lastRaw: BinRunProps | null | undefined = undefined;
  let lastRp: BinRunProps | null = null;
  const runPropsAt = (cp: number): BinRunProps => {
    const raw = st.chpx.lookup(st.docText.fcAt(cp));
    if (raw === lastRaw && lastRp) return lastRp;
    const rp: BinRunProps = { ...ftcBase };
    mergeRunProps(rp, paraChp);
    if (raw) {
      if (raw.charStyleId !== undefined) mergeRunProps(rp, styleChpChainProps(st, raw.charStyleId));
      mergeRunProps(rp, raw);
    }
    lastRaw = raw;
    lastRp = rp;
    return rp;
  };

  const text = st.docText.range(startCp, endCp);
  for (let idx = 0; idx < text.length; idx++) {
    const cp = startCp + idx;
    let ch = text[idx];
    const code = ch.charCodeAt(0);
    if (code === 0x13) {
      fieldStack.push(1);
      continue;
    }
    if (code === 0x14) {
      if (fieldStack.length) fieldStack[fieldStack.length - 1] = 2;
      continue;
    }
    if (code === 0x15) {
      fieldStack.pop();
      continue;
    }
    if (fieldStack.length && fieldStack[fieldStack.length - 1] === 1) continue; // 域指令部分

    if (code === 0x01) {
      // 内嵌图片 / 嵌入对象
      const rp = runPropsAt(cp);
      flush();
      if (rp.picLocation !== undefined) {
        const img = loadPictImage(st.dataStream, rp.picLocation);
        if (img) {
          const key = `img${++st.imgCounter}`;
          st.assets[key] = { data: img.data, mime: img.mime };
          out.runs.push({ text: "", image: { asset: key, w: img.wPx, h: img.hPx } });
          continue;
        }
      }
      if (rp.ole) {
        st.warnOnce("doc.object", "文档中的嵌入对象暂不支持预览，已按占位展示");
        out.runs.push({ text: "", image: { w: 160, h: 32, label: "[嵌入对象]" } });
      } else if (rp.picLocation !== undefined) {
        // EMF/WMF/TIFF/BMP 等已由 loadPictImage 识别入库，走到这里说明图片数据损坏或格式未知
        st.warnOnce("doc.image", "文档中的部分图片数据损坏或格式未知，暂不支持预览，已按占位展示");
        out.runs.push({ text: "", image: { w: 160, h: 32, label: "[图片暂不支持预览]" } });
      }
      continue;
    }
    if (code === 0x02) {
      // 脚注/尾注引用标记
      flush();
      const note = st.noteRefs.get(cp);
      if (note) {
        const rpN = runPropsAt(cp);
        const baseSize = rpN.sizePt ?? 10.5;
        out.runs.push({
          text: note.label,
          sizePt: Math.max(7, baseSize * 0.7),
          color: rpN.color ?? "#000000",
          baseline: "super",
          note: { kind: note.kind, id: note.id }
        });
      }
      continue;
    }
    if (code === 0x05 || code === 0x08 || code === 0x00) continue;
    if (code === 0x0b || code === 0x0e) {
      // 手动换行 / 分栏
      flush();
      out.runs.push(makeRun("\n", curProps, st));
      continue;
    }
    if (code === 0x0c) {
      // 分页符 / 分节符
      flush();
      out.runs.push(makeRun("\f", curProps, st));
      continue;
    }
    if (code === 0x1e) ch = "-";
    else if (code === 0x1f) continue;
    else if (code < 0x20 && code !== 0x09) continue;

    const rp = runPropsAt(cp);
    const key = propsKey(rp);
    if (key !== curKey) {
      flush();
      curKey = key;
      curProps = rp;
    }
    runText += ch;
  }
  flush();
  return out;
}

/* ============================ 段落扫描 ============================ */

interface BinPara {
  startCp: number;
  endCp: number; // 段落标记所在 cp（不含该标记内容）
  markerCp: number;
  props: BinParaProps;
  istd: number;
}

function lookupPara(st: ParseState, markerCp: number): { istd: number; props: BinParaProps } {
  const vfc = st.docText.fcAt(Math.max(0, markerCp));
  const hit = st.papx.lookup(vfc);
  return hit ?? { istd: 0, props: {} };
}

function scanParagraphs(st: ParseState): BinPara[] {
  const paras: BinPara[] = [];
  const text = st.mainText;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    // 0x0D 普通段落标记；0x07 表格的 cell / row 结束标记（同时是所在段落的段落标记）
    if (code === 0x0d || code === 0x07) {
      const hit = lookupPara(st, i);
      paras.push({ startCp: start, endCp: i, markerCp: i, props: hit.props, istd: hit.istd });
      start = i + 1;
    }
  }
  if (start < text.length) {
    const hit = lookupPara(st, text.length - 1);
    paras.push({ startCp: start, endCp: text.length, markerCp: text.length - 1, props: hit.props, istd: hit.istd });
  }
  return paras;
}

/** 子文档/页眉/脚注等 CP 区间按 0x0D 切段（0x07 视为普通字符） */
function scanRangeParagraphs(st: ParseState, startCp: number, endCp: number): BinPara[] {
  const text = st.docText.range(startCp, endCp);
  const paras: BinPara[] = [];
  let start = startCp;
  for (let idx = 0; idx < text.length; idx++) {
    if (text.charCodeAt(idx) === 0x0d) {
      const cp = startCp + idx;
      const hit = lookupPara(st, cp);
      paras.push({ startCp: start, endCp: cp, markerCp: cp, props: hit.props, istd: hit.istd });
      start = cp + 1;
    }
  }
  if (start < endCp) {
    const hit = lookupPara(st, Math.max(start, endCp - 1));
    paras.push({ startCp: start, endCp, markerCp: Math.max(start, endCp - 1), props: hit.props, istd: hit.istd });
  }
  return paras;
}

function buildStoryBlocks(st: ParseState, startCp: number, endCp: number): DocBlock[] {
  const blocks: DocBlock[] = [];
  for (const p of scanRangeParagraphs(st, startCp, endCp)) {
    blocks.push(buildParagraph(st, p.startCp, p.endCp, { istd: p.istd, props: p.props }));
  }
  return blocks;
}

/* ============================ 表格 ============================ */

function emptyCellBlocks(): DocBlock[] {
  return [{ kind: "paragraph", runs: [] }];
}

function buildCellBlocks(st: ParseState, start: number, end: number, markerCp?: number): DocBlock[] {
  const blocks: DocBlock[] = [];
  const main = st.mainText;
  const limit = Math.min(end, main.length);
  let segStart = start;
  for (let cp = start; cp < limit; cp++) {
    if (main.charCodeAt(cp) === 0x0d) {
      const hit = lookupPara(st, cp);
      blocks.push(buildParagraph(st, segStart, cp, hit));
      segStart = cp + 1;
    }
  }
  if (segStart < limit) {
    const mcp = markerCp !== undefined ? markerCp : Math.max(segStart, limit - 1);
    const hit = lookupPara(st, mcp);
    blocks.push(buildParagraph(st, segStart, limit, hit));
  }
  if (blocks.length === 0) return emptyCellBlocks();
  return blocks;
}

function buildTable(st: ParseState, group: BinPara[]): DocTable {
  const rowsRaw: BinPara[][] = [];
  let cur: BinPara[] = [];
  for (const para of group) {
    cur.push(para);
    if (para.props.ttp) {
      rowsRaw.push(cur);
      cur = [];
    }
  }
  if (cur.length) rowsRaw.push(cur);

  interface RawRow {
    rowProps: BinParaProps;
    rawCells: DocBlock[][];
  }
  const rawRows: RawRow[] = [];
  for (const rowParas of rowsRaw) {
    const first = rowParas[0];
    const lastP = rowParas[rowParas.length - 1];
    let rowProps: BinParaProps = lastP.props;
    for (let k = rowParas.length - 1; k >= 0; k--) {
      if (rowParas[k].props.ttp) {
        rowProps = rowParas[k].props;
        break;
      }
    }
    const rangeStart = first.startCp;
    const rangeEnd = lastP.endCp; // 行结束标记（row mark）所在 cp
    const ttpOnly = !!lastP.props.ttp && lastP.startCp === lastP.endCp;
    const scanEnd = ttpOnly ? rangeEnd - 1 : rangeEnd;
    const rawCells: DocBlock[][] = [];
    let cellStart = rangeStart;
    for (let cp = rangeStart; cp <= scanEnd && cp < st.mainText.length; cp++) {
      if (st.mainText.charCodeAt(cp) !== 0x07) continue;
      rawCells.push(buildCellBlocks(st, cellStart, cp, cp));
      cellStart = cp + 1;
    }
    if (cellStart <= scanEnd && !ttpOnly) {
      rawCells.push(buildCellBlocks(st, cellStart, scanEnd + 1, Math.min(scanEnd, Math.max(0, st.mainText.length - 1))));
    }
    if (rawCells.length === 0) rawCells.push(emptyCellBlocks());
    rawRows.push({ rowProps, rawCells });
  }
  if (rawRows.length === 0) return { kind: "table", colWidthsPx: [96], rows: [] };

  // 表级定位/对齐（表级 sprms 记录在行标记段落）
  let tableAlign: DocTable["align"];
  let tablePositioned = false;
  let tablePcVert = -1;
  let tableDyaAbs: number | undefined;
  for (const rr of rawRows) {
    const p = rr.rowProps;
    if (p.tblPc !== undefined) {
      const pcVert = (p.tblPc >> 4) & 0x03;
      const pcHorz = (p.tblPc >> 6) & 0x03;
      if (pcVert !== 3 && pcHorz !== 3) {
        tablePositioned = true;
        tablePcVert = pcVert;
      }
    }
    if (p.tblDxaAbs !== undefined && p.tblDxaAbs !== 0) tablePositioned = true;
    if (tableDyaAbs === undefined && p.tblDyaAbs !== undefined) tableDyaAbs = p.tblDyaAbs;
    if (tableAlign === undefined && p.tblJc !== undefined) {
      tableAlign = p.tblJc === 1 ? "center" : p.tblJc === 2 ? "right" : "left";
    }
  }
  if (tableAlign === undefined) {
    for (const rr of rawRows) {
      const dxa = rr.rowProps.tblDxaAbs;
      if (dxa === -4) tableAlign = "center";
      else if (dxa === -8) tableAlign = "right";
      else if (dxa === 0) tableAlign = "left";
      if (tableAlign !== undefined) break;
    }
  }

  // 网格列数与列宽：取各行 TDefTable 中最宽者
  let cols: number[] = [];
  let nCols = 0;
  let fallbackTcs: Tc80Info[] = [];
  for (const rr of rawRows) {
    const def = rr.rowProps.tblDef;
    if (def?.widthsPx && def.widthsPx.length > cols.length) cols = def.widthsPx.slice();
    if (def?.cells && fallbackTcs.length === 0) fallbackTcs = def.cells;
    nCols = Math.max(nCols, def?.widthsPx?.length ?? 0, def?.cells?.length ?? 0, rr.rawCells.length);
  }
  if (nCols === 0) nCols = 1;
  if (cols.length < nCols) {
    const base = cols.length ? cols.reduce((a, b) => a + b, 0) / cols.length : 96;
    while (cols.length < nCols) cols.push(base);
  }
  cols = cols.slice(0, nCols);

  // 表级边框：优先 TTableBorders/TTableBorders80，其次旧式 Ttp 段落四边框
  let tableBorders: DocTableBorders | undefined;
  for (const rr of rawRows) {
    if (rr.rowProps.tableBorders) {
      tableBorders = rr.rowProps.tableBorders;
      break;
    }
  }
  if (!tableBorders) {
    for (const p of group) {
      if (!p.props.ttp) continue;
      const b: DocTableBorders = {};
      if (p.props.brcTop) b.top = p.props.brcTop;
      if (p.props.brcBottom) b.bottom = p.props.brcBottom;
      if (p.props.brcLeft) b.left = p.props.brcLeft;
      if (p.props.brcRight) b.right = p.props.brcRight;
      if (Object.keys(b).length) {
        tableBorders = b;
        break;
      }
    }
  }

  interface VActive {
    cell: DocTableCell;
    primary: boolean;
  }
  const activeV: Array<VActive | undefined> = new Array(nCols).fill(undefined);
  const rows: DocTableRow[] = [];

  for (const rr of rawRows) {
    const tcList = rr.rowProps.tblDef?.cells ?? fallbackTcs;
    const shadingArr = rr.rowProps.tblShading ?? [];
    const row: DocTableRow = { cells: [] };
    if (rr.rowProps.dyaRowHeight && rr.rowProps.dyaRowHeight !== 0) {
      row.heightPx = twipToPx(Math.abs(rr.rowProps.dyaRowHeight));
    }
    let rc = 0;
    let lastReal: DocTableCell | undefined;
    let hContCols = 0;
    for (let j = 0; j < nCols; j++) {
      const tc = tcList[j];
      if (tc && (tc.horzMerge === 2 || tc.horzMerge === 3)) hContCols++;
    }
    // 启发式：若 raw cell 数等于网格列数（含水平合并延续列），延续列也消耗一个 raw cell
    const consumeHCont = hContCols > 0 && rr.rawCells.length === nCols;
    const takeRaw = (): DocBlock[] => (rc < rr.rawCells.length ? rr.rawCells[rc++] : emptyCellBlocks());

    for (let j = 0; j < nCols; j++) {
      const tc = tcList[j];
      const hMerge = tc?.horzMerge ?? 0;
      const vMerge = tc?.vertMerge ?? 0;

      if (hMerge === 2 || hMerge === 3) {
        // 水平合并延续列：吸收到左侧 owner
        if (consumeHCont && rc < rr.rawCells.length) rc++;
        if (lastReal) {
          lastReal.colSpan += 1;
          lastReal.widthPx += cols[j];
          const prevAct = j > 0 ? activeV[j - 1] : undefined;
          if (prevAct && prevAct.cell === lastReal) {
            activeV[j] = { cell: lastReal, primary: prevAct.primary };
          }
        } else {
          row.cells.push({ colSpan: 1, rowSpan: 1, covered: true, widthPx: cols[j], blocks: [] });
        }
        continue;
      }

      // 垂直合并延续格（fvmMerge）：本行该列被上一行 restart 格覆盖
      if (vMerge === 1 && activeV[j]) {
        if (rc < rr.rawCells.length) rc++;
        const act = activeV[j]!;
        if (act.primary) act.cell.rowSpan += 1;
        row.cells.push({ colSpan: 1, rowSpan: 1, covered: true, widthPx: cols[j], blocks: [] });
        continue;
      }

      if (vMerge !== 3) activeV[j] = undefined;

      const cell: DocTableCell = { colSpan: 1, rowSpan: 1, widthPx: cols[j], blocks: takeRaw() };
      const cellMar = rr.rowProps.tblCellMar;
      if (cellMar) {
        if (cellMar.topPx !== undefined) cell.marginTopPx = cellMar.topPx;
        if (cellMar.rightPx !== undefined) cell.marginRightPx = cellMar.rightPx;
        if (cellMar.bottomPx !== undefined) cell.marginBottomPx = cellMar.bottomPx;
        if (cellMar.leftPx !== undefined) cell.marginLeftPx = cellMar.leftPx;
      }
      const fill = shadingArr[j];
      if (fill) cell.fill = fill;
      if (tc) {
        if (tc.vertAlign === 1) cell.vAlign = "center";
        else if (tc.vertAlign === 2) cell.vAlign = "bottom";
        const cb: DocCellBorders = {};
        if (tc.borders.top) cb.top = tc.borders.top;
        if (tc.borders.left) cb.left = tc.borders.left;
        if (tc.borders.bottom) cb.bottom = tc.borders.bottom;
        if (tc.borders.right) cb.right = tc.borders.right;
        if (Object.keys(cb).length) cell.borders = cb;
      }
      row.cells.push(cell);
      lastReal = cell;
      if (vMerge === 3) activeV[j] = { cell, primary: true };
    }

    if (row.cells.length === 0) {
      row.cells.push({ colSpan: 1, rowSpan: 1, widthPx: cols[0] ?? 96, blocks: emptyCellBlocks() });
    }
    rows.push(row);
  }

  const table: DocTable = { kind: "table", colWidthsPx: cols, rows };
  if (tableBorders) table.borders = tableBorders;
  if (tableAlign) table.align = tableAlign;
  // 绝对定位表格保留 TDefTable 原列宽（可溢出页边距），不按版心宽度缩放
  if (tablePositioned) table.fixedLayout = true;
  // 纵向相对前段底部定位时保留表前间距，避免紧贴上一段
  if (tablePositioned && tablePcVert === 2 && tableDyaAbs !== undefined && tableDyaAbs > 0) {
    table.spaceBeforePx = twipToPx(tableDyaAbs);
  }
  return table;
}

/* ============================ 分节与分栏（PlcfSed + SEPX） ============================ */

interface SectionSetup {
  pageWidthPx: number;
  pageHeightPx: number;
  marginTopPx: number;
  marginRightPx: number;
  marginBottomPx: number;
  marginLeftPx: number;
  type?: DocSection["type"];
  columns?: DocColumns;
}

function defaultSectionSetup(): SectionSetup {
  return {
    pageWidthPx: DEFAULT_PAGE.widthPx,
    pageHeightPx: DEFAULT_PAGE.heightPx,
    marginTopPx: DEFAULT_PAGE.marginPx,
    marginRightPx: DEFAULT_PAGE.marginPx,
    marginBottomPx: DEFAULT_PAGE.marginPx,
    marginLeftPx: DEFAULT_PAGE.marginPx
  };
}

function cloneSetup(s: SectionSetup): SectionSetup {
  return {
    ...s,
    columns: s.columns ? { ...s.columns, widthsPx: s.columns.widthsPx ? s.columns.widthsPx.slice() : undefined } : undefined
  };
}

function applySepx(base: SectionSetup, grpprl: Uint8Array): SectionSetup {
  const out = cloneSetup(base);
  const colWidths = new Map<number, number>();
  const colSpacings = new Map<number, number>();
  let colNum: number | undefined;
  let colSpaceTw: number | undefined;
  let evenly: boolean | undefined;

  let i = 0;
  let guard = 0;
  while (i + 2 <= grpprl.length && guard++ < 2000) {
    const sprm = u16(grpprl, i);
    if (sprm === 0) break;
    i += 2;
    const res = sprmOperand(grpprl, i, sprm);
    if (!res) break;
    i = res.next;
    const d = res.op;
    if (d.length === 0) continue;
    const setPage = (which: "pageWidthPx" | "pageHeightPx", v: number): void => {
      const px = twipToPx(v);
      if (px >= 100 && px <= 3000) out[which] = px;
    };
    const setMargin = (
      key: "marginTopPx" | "marginRightPx" | "marginBottomPx" | "marginLeftPx",
      v: number
    ): void => {
      const px = twipToPx(Math.abs(v));
      if (px <= 600) out[key] = px;
    };
    switch (sprm) {
      case 0xb01f: // SXaPage
        setPage("pageWidthPx", u16(d, 0));
        break;
      case 0xb020: // SYaPage
        setPage("pageHeightPx", u16(d, 0));
        break;
      case 0xb021: // SDxaLeft
        setMargin("marginLeftPx", i16(d, 0));
        break;
      case 0xb022: // SDxaRight
        setMargin("marginRightPx", i16(d, 0));
        break;
      case 0x9023:
      case 0xb023: // SDyaTop
        setMargin("marginTopPx", i16(d, 0));
        break;
      case 0x9024:
      case 0xb024: // SDyaBottom
        setMargin("marginBottomPx", i16(d, 0));
        break;
      case 0x3009: {
        // SBkc：0/1 连续、2 新页、3 偶数页、4 奇数页
        const b = d[0];
        out.type = b === 0 || b === 1 ? "continuous" : b === 3 ? "evenPage" : b === 4 ? "oddPage" : "nextPage";
        break;
      }
      case 0x500b: // SCcolumns（列数 - 1）
        colNum = u16(d, 0) + 1;
        break;
      case 0x900c: // SDxaColumns（栏间距 twips）
        colSpaceTw = u16(d, 0);
        break;
      case 0x3005: // SFEvenlySpaced
        evenly = d[0] !== 0;
        break;
      case 0xf203: // SDxaColWidth（spra7：iCol + dxaCol）
        if (d.length >= 3) colWidths.set(d[0], i16(d, 1));
        break;
      case 0xf204: // SDxaColSpacing（spra7）
        if (d.length >= 3) colSpacings.set(d[0], i16(d, 1));
        break;
      default:
        break;
    }
  }

  const num = colNum ?? base.columns?.num ?? 1;
  if (num > 1) {
    const cols: DocColumns = { num: Math.min(12, num) };
    let spacePx: number | undefined;
    if (colSpaceTw !== undefined && colSpaceTw > 0) spacePx = twipToPx(colSpaceTw);
    else if (colSpacings.size > 0) {
      const first = colSpacings.get(0) ?? colSpacings.values().next().value;
      if (first !== undefined && first > 0) spacePx = twipToPx(first);
    }
    if (spacePx !== undefined) cols.spacePx = spacePx;
    if (evenly === false && colWidths.size >= num) {
      const ws: number[] = [];
      for (let k = 0; k < num; k++) {
        const tw = colWidths.get(k);
        ws.push(tw && tw > 0 ? twipToPx(tw) : 0);
      }
      if (ws.every(w => w > 0)) cols.widthsPx = ws;
    }
    out.columns = cols;
  } else if (colNum !== undefined && colNum <= 1) {
    out.columns = undefined;
  }
  return out;
}

interface SedEntry {
  cpStart: number;
  cpEnd: number;
  sepGrpprl: Uint8Array | null;
}

function parsePlcfSed(stream: Uint8Array, table: Uint8Array): SedEntry[] {
  const fc = u32(stream, 0xca);
  const lcb = u32(stream, 0xce);
  if (fc <= 0 || lcb < 20) return [];
  const plc = readPlc(stream, table, fc, lcb);
  if (!plc) return [];
  const n = Math.floor((lcb - 4) / 16);
  if (n <= 0) return [];
  const sedBase = (n + 1) * 4;
  const validFc = (v: number): boolean => {
    if (v < 0x200 || v === 0xffffffff || v + 2 > stream.length) return false;
    const cb = u16(stream, v);
    return cb >= 2 && cb <= 0x8000 && v + 2 + cb <= stream.length;
  };
  const out: SedEntry[] = [];
  for (let i = 0; i < n; i++) {
    const cpStart = u32(plc, i * 4);
    const cpEnd = u32(plc, (i + 1) * 4);
    const sOff = sedBase + i * 12;
    // 规范：SED = fn(2) + fcSepx(4) + fnMpr(2) + fcMpr(4)
    let fcSepx = u32(plc, sOff + 2);
    const normValid = fcSepx !== 0xffffffff && validFc(fcSepx);
    if (!normValid) fcSepx = u32(plc, sOff); // 兼容旧式简化布局
    let sepGrpprl: Uint8Array | null = null;
    if (validFc(fcSepx)) {
      const cb = u16(stream, fcSepx);
      sepGrpprl = stream.subarray(fcSepx + 2, fcSepx + 2 + cb);
    }
    out.push({ cpStart, cpEnd, sepGrpprl });
  }
  return out;
}

function parseSectionSetups(stream: Uint8Array, table: Uint8Array): { setups: SectionSetup[]; seds: SedEntry[] } {
  const seds = parsePlcfSed(stream, table);
  const setups: SectionSetup[] = [];
  let base = defaultSectionSetup();
  if (seds.length === 0) {
    setups.push(base);
    return { setups, seds };
  }
  for (const sed of seds) {
    base = sed.sepGrpprl ? applySepx(base, sed.sepGrpprl) : cloneSetup(base);
    setups.push(base);
  }
  return { setups, seds };
}

function sectionIndexOf(seds: SedEntry[], cp: number): number {
  if (seds.length <= 1) return 0;
  for (let i = 0; i < seds.length; i++) {
    if (cp >= seds[i].cpStart && cp < seds[i].cpEnd) return i;
  }
  return seds.length - 1;
}

/* ============================ 页眉页脚与脚注尾注 ============================ */

/** 解析 CP 区间 [from,to)（含子文档相对/绝对 CP 换算、去 guard 段落标记、跳过前导 0x02） */
function resolveStoryRange(
  st: ParseState,
  fromCp: number,
  toCp: number,
  base: number
): { start: number; end: number } | null {
  let a = fromCp;
  let b = toCp;
  if (base > 0 && a < base) {
    a += base;
    b += base;
  }
  const len = st.docText.length;
  if (a < 0) a = 0;
  if (b > len) b = len;
  if (b <= a) return null;
  if (st.docText.range(b - 1, b) === "\r") b -= 1;
  if (b <= a) return null;
  if (st.docText.range(a, a + 1) === "\u0002") a += 1;
  if (b <= a) return null;
  return { start: a, end: b };
}

/** 读取页眉/页脚 story：空或仅控制字符时返回 null（表示沿用上一节） */
function parseHeaderFooterStory(
  st: ParseState,
  fromCp: number,
  toCp: number,
  base: number
): DocBlock[] | null {
  const r = resolveStoryRange(st, fromCp, toCp, base);
  if (!r) return null;
  const raw = st.docText.range(r.start, r.end);
  const clean = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim();
  if (clean.length === 0 && !raw.includes("\u0001")) return null;
  const blocks = buildStoryBlocks(st, r.start, r.end);
  return blocks.length > 0 ? blocks : null;
}

interface BuildSectionsInput {
  setups: SectionSetup[];
  hddCps: number[];
  ccpText: number;
  ccpFtn: number;
}

function buildSections(st: ParseState, input: BuildSectionsInput): DocSection[] {
  const { setups, hddCps, ccpText, ccpFtn } = input;
  const secCount = Math.max(1, setups.length);
  const base = ccpText + ccpFtn;
  const totalStories = Math.max(0, hddCps.length - 2);
  const storyAt = (idx: number): DocBlock[] | null => {
    if (idx < 0 || idx >= totalStories) return null;
    return parseHeaderFooterStory(st, hddCps[idx], hddCps[idx + 1], base);
  };

  let hEven: DocHeaderFooter | undefined;
  let hDef: DocHeaderFooter | undefined;
  let hFirst: DocHeaderFooter | undefined;
  let fEven: DocHeaderFooter | undefined;
  let fDef: DocHeaderFooter | undefined;
  let fFirst: DocHeaderFooter | undefined;

  const out: DocSection[] = [];
  for (let s = 0; s < secCount; s++) {
    const setup = setups[s] ?? setups[setups.length - 1] ?? defaultSectionSetup();
    const storyBase = 6 + s * 6;
    // 顺序：0 EvenHeader、1 OddHeader(默认)、2 EvenFooter、3 OddFooter(默认)、4 FirstHeader、5 FirstFooter
    const b0 = storyAt(storyBase + 0);
    if (b0) hEven = { blocks: b0 };
    const b1 = storyAt(storyBase + 1);
    if (b1) hDef = { blocks: b1 };
    const b2 = storyAt(storyBase + 2);
    if (b2) fEven = { blocks: b2 };
    const b3 = storyAt(storyBase + 3);
    if (b3) fDef = { blocks: b3 };
    const b4 = storyAt(storyBase + 4);
    if (b4) hFirst = { blocks: b4 };
    const b5 = storyAt(storyBase + 5);
    if (b5) fFirst = { blocks: b5 };

    const sec: DocSection = {
      pageWidthPx: setup.pageWidthPx,
      pageHeightPx: setup.pageHeightPx,
      marginTopPx: setup.marginTopPx,
      marginRightPx: setup.marginRightPx,
      marginBottomPx: setup.marginBottomPx,
      marginLeftPx: setup.marginLeftPx
    };
    if (setup.type) sec.type = setup.type;
    if (setup.columns) sec.columns = setup.columns;
    if (hDef) sec.headerDefault = hDef;
    if (hEven) sec.headerEven = hEven;
    if (hFirst) sec.headerFirst = hFirst;
    if (fDef) sec.footerDefault = fDef;
    if (fEven) sec.footerEven = fEven;
    if (fFirst) sec.footerFirst = fFirst;
    // 首页/偶数页页眉页脚按本节自己的 story 判定是否启用；story 内容本身跨节继承
    if (b4 || b5) sec.titlePg = true;
    if (b0 || b2) sec.facingPages = true;
    out.push(sec);
  }
  return out;
}

function parseNoteStories(
  st: ParseState,
  refs: Array<{ cp: number; idx: number }>,
  txtCps: number[],
  base: number
): Record<string, DocNote> {
  const out: Record<string, DocNote> = {};
  if (refs.length === 0 || txtCps.length < 2) return out;
  const storyCount = Math.min(refs.length, txtCps.length - 2);
  for (let i = 0; i < storyCount; i++) {
    const r = resolveStoryRange(st, txtCps[i], txtCps[i + 1], base);
    let blocks: DocBlock[] = r ? buildStoryBlocks(st, r.start, r.end) : [];
    if (blocks.length === 0) blocks = emptyCellBlocks();
    out[String(i + 1)] = { blocks };
  }
  return out;
}

/* ============================ 入口 ============================ */

export function parseDoc(buf: ArrayBuffer | Uint8Array, ctx: ParseContext): DocDocument {
  ctx.progress(0.05, "读取 CFB 容器");
  const cfb = new CfbReader(buf, ctx.limits);
  if (cfb.has("EncryptedPackage") || cfb.has("EncryptionInfo")) {
    throw new OpenLoomFileViewerError("ENCRYPTED", "文档已加密，无法预览");
  }
  if (!cfb.has("WordDocument")) {
    throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "缺少 WordDocument 流，不是有效的 Word 97-2003 文档");
  }
  const stream = cfb.bytes("WordDocument");
  if (stream.length < 0x200) throw new OpenLoomFileViewerError("CORRUPT", "WordDocument 流过短");
  const wIdent = u16(stream, 0);
  if (wIdent === 0xa5dc) throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "暂不支持 Word 6.0/95 格式的 .doc 文档");
  if (wIdent !== 0xa5ec) throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "不是有效的 Word 97-2003 .doc 文档");
  const nFib = u16(stream, 2);
  const flags = u16(stream, 0x0a);
  if (flags & 0x0100) throw new OpenLoomFileViewerError("ENCRYPTED", "文档已加密，无法预览");
  const tableName = flags & 0x0200 ? "1Table" : "0Table";
  if (!cfb.has(tableName)) throw new OpenLoomFileViewerError("CORRUPT", `缺少 ${tableName} 流`);
  const table = cfb.bytes(tableName);
  const ccpText = u32(stream, 0x4c);
  const ccpFtn = u32(stream, 0x50);
  const ccpHdd = u32(stream, 0x54);
  const ccpMcr = u32(stream, 0x58);
  const ccpAtn = u32(stream, 0x5c);
  if (ccpText <= 0) throw new OpenLoomFileViewerError("CORRUPT", "文档正文字符数为 0");

  ctx.throwIfAborted();
  ctx.progress(0.15, "解析分片表");
  const fcClx = u32(stream, 0x1a2);
  const lcbClx = u32(stream, 0x1a6);
  const clx = readPlc(stream, table, fcClx, lcbClx);
  if (!clx) throw new OpenLoomFileViewerError("CORRUPT", "CLX 分片表越界");
  const pieces = parseClx(clx);
  if (pieces.length === 0) throw new OpenLoomFileViewerError("CORRUPT", "无法解析文档分片表（CLX）");

  const docText = new DocText(stream, pieces);
  const mainText = docText.range(0, ccpText);
  if (mainText.length === 0) throw new OpenLoomFileViewerError("CORRUPT", "无法解码文档正文文本");

  const chpxBoard = new FkpBoard(stream, table, u32(stream, 0xfa), u32(stream, 0xfe));
  const papxBoard = new FkpBoard(stream, table, u32(stream, 0x102), u32(stream, 0x106));
  const chpx = new ChpxLookup(chpxBoard);
  const papx = new PapxLookup(papxBoard, nFib);
  const dataStream = cfb.has("Data") ? cfb.bytes("Data") : undefined;

  const warned = new Set<string>();
  const warnOnce = (code: string, message: string): void => {
    if (warned.has(code)) return;
    warned.add(code);
    ctx.warn(code, message);
  };

  ctx.throwIfAborted();
  ctx.progress(0.28, "读取样式、字体与列表");

  // 样式表 STSH
  const stshData = readPlc(stream, table, u32(stream, 0xa2), u32(stream, 0xa6));
  let stsh: StshTable | null = null;
  if (stshData && stshData.length > 0) {
    stsh = parseStsh(stshData);
    if (!stsh) warnOnce("doc.styles", "文档样式表（STSH）损坏，标题等样式已按直接格式近似展示");
  }

  // 字体表 SttbfFfn
  const fonts = parseSttbfFfn(readPlc(stream, table, u32(stream, 0x112), u32(stream, 0x116)) ?? new Uint8Array());

  // 列表 PlfLst / PlfLfo
  let lists: DocLists | undefined;
  try {
    const lstData = readPlc(stream, table, u32(stream, 0x2e2), u32(stream, 0x2e6));
    const lfoData = readPlc(stream, table, u32(stream, 0x2ea), u32(stream, 0x2ee));
    if (lstData && lfoData) {
      const lstfs = parsePlfLst(lstData);
      const lfos = parsePlfLfo(lfoData, lstfs);
      if (lfos.length > 0) lists = { lstfs, lfos };
    }
  } catch {
    lists = undefined;
  }

  // 脚注/尾注引用：PlcffndRef / PlcfendRef
  const fnRefs = parseNoteRefs(readPlc(stream, table, u32(stream, 0xaa), u32(stream, 0xae)));
  const enRefs = parseNoteRefs(readPlc(stream, table, u32(stream, 0x20a), u32(stream, 0x20e)));
  const noteRefs = new Map<number, NoteRefHit>();
  fnRefs.forEach((r, i) => {
    if (r.cp < ccpText) {
      noteRefs.set(r.cp, {
        kind: "footnote",
        id: String(i + 1),
        label: r.idx > 0 ? String(r.idx) : String(i + 1)
      });
    }
  });
  enRefs.forEach((r, i) => {
    if (r.cp < ccpText && !noteRefs.has(r.cp)) {
      noteRefs.set(r.cp, {
        kind: "endnote",
        id: String(i + 1),
        label: r.idx > 0 ? String(r.idx) : String(i + 1)
      });
    }
  });

  const st: ParseState = {
    ctx,
    stream,
    table,
    docText,
    ccpText,
    mainText,
    chpx,
    papx,
    assets: {},
    imgCounter: 0,
    dataStream,
    warnOnce,
    stsh,
    paraChpCache: new Map(),
    fonts,
    lists,
    listScheme: new DocListScheme(lists),
    numState: new Map(),
    noteRefs
  };

  ctx.throwIfAborted();
  ctx.progress(0.4, "解析段落与表格");
  const { setups, seds } = parseSectionSetups(stream, table);
  const paras = scanParagraphs(st);
  const blocks: DocBlock[] = [];
  let i = 0;
  while (i < paras.length) {
    const p = paras[i];
    const si = sectionIndexOf(seds, p.startCp);
    if (p.props.inTable) {
      let j = i;
      while (j < paras.length && paras[j].props.inTable) j++;
      const tableBlock = buildTable(st, paras.slice(i, j));
      if (si > 0) tableBlock.sectionIndex = si;
      blocks.push(tableBlock);
      i = j;
      continue;
    }
    const para = buildParagraph(st, p.startCp, p.endCp, { istd: p.istd, props: p.props });
    if (si > 0) para.sectionIndex = si;
    blocks.push(para);
    i++;
  }

  ctx.throwIfAborted();
  ctx.progress(0.6, "解析分节与分栏");

  ctx.throwIfAborted();
  ctx.progress(0.72, "解析脚注与尾注");
  const savedNumState = st.numState;
  st.numState = new Map();
  const fnTxtCps = parseCpArray(readPlc(stream, table, u32(stream, 0xb2), u32(stream, 0xb6)));
  const enTxtCps = parseCpArray(readPlc(stream, table, u32(stream, 0x212), u32(stream, 0x216)));
  const footnotes = parseNoteStories(st, fnRefs, fnTxtCps, ccpText);
  const ednBase = ccpText + ccpFtn + ccpHdd + ccpMcr + ccpAtn;
  const endnotes = parseNoteStories(st, enRefs, enTxtCps, ednBase);
  st.numState = savedNumState;

  ctx.throwIfAborted();
  ctx.progress(0.85, "解析页眉页脚与页面设置");
  const hddCps = parseCpArray(readPlc(stream, table, u32(stream, 0xf2), u32(stream, 0xf6)));
  st.numState = new Map();
  const sections = buildSections(st, { setups, hddCps, ccpText, ccpFtn });
  st.numState = savedNumState;

  const first: DocSection = sections[0] ?? defaultSectionSetup();
  ctx.progress(1, "文档解析完成");
  return {
    format: "doc",
    pageWidthPx: first.pageWidthPx,
    pageHeightPx: first.pageHeightPx,
    marginTopPx: first.marginTopPx,
    marginRightPx: first.marginRightPx,
    marginBottomPx: first.marginBottomPx,
    marginLeftPx: first.marginLeftPx,
    blocks,
    header: first.headerDefault,
    footer: first.footerDefault,
    sections,
    footnotes,
    endnotes,
    assets: st.assets
  };
}
