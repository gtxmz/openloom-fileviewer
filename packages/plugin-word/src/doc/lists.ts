/**
 * Word 97 列表解析：PlfLst（LSTF + LVL）与 PlfLfo（LFO + LFOData/LFOLVL）。
 * 把 nfc 编号格式映射为共享 numbering.ts 的格式名，并把 LVL 的 xst 占位符
 * （由 rgbxchNums 指定的位置）转为 `%1..%9` 模板，复用 nextListMarker 计数。
 */
import { u16, u32, u8, utf16le } from "./bytes";
import type { NumLevelDef, NumScheme } from "../numbering";

export interface DocListLevel {
  start: number;
  numFmt: string;
  lvlText: string;
  leftTwips?: number;
  hangingTwips?: number;
  firstLineTwips?: number;
  jc: number;
  papxSprms: Uint8Array;
  chpxSprms: Uint8Array;
  /** 仅在 LFOLVL 覆盖时有效：覆盖起始编号 */
  overrideStart?: boolean;
}

export interface DocLstf {
  lsid: number;
  simple: boolean;
  levels: DocListLevel[];
}

export interface DocLfo {
  lsid: number;
  hasFormatting: boolean;
  overrides: Map<number, DocListLevel>;
}

export interface DocLists {
  lstfs: Map<number, DocLstf>;
  /** 按 iLfo-1 索引 */
  lfos: DocLfo[];
}

const NFC_MAP: Record<number, string> = {
  0: "decimal",
  1: "upperRoman",
  2: "lowerRoman",
  3: "upperLetter",
  4: "lowerLetter",
  10: "ideographDigital",
  14: "decimal",
  18: "ideographDigital",
  23: "bullet",
  31: "ideographTraditional",
  38: "chineseCounting",
  39: "chineseLegalSimplified",
  40: "chineseCountingThousand",
  255: "none"
};

function nfcToFmt(nfc: number): string {
  return NFC_MAP[nfc] ?? "decimal";
}

/** 极简 sprm 迭代：仅用于取列表级 PAPX 的缩进（PDxaLeft / PDxaLeft1） */
function indentOfPapxSprms(sprms: Uint8Array): {
  leftTwips?: number;
  hangingTwips?: number;
  firstLineTwips?: number;
} {
  const out: { leftTwips?: number; hangingTwips?: number; firstLineTwips?: number } = {};
  let i = 0;
  let guard = 0;
  while (i + 2 <= sprms.length && guard++ < 400) {
    const sprm = u16(sprms, i);
    if (sprm === 0) break;
    i += 2;
    const spra = (sprm >> 13) & 0x7;
    let len: number;
    if (spra === 6) {
      if (i >= sprms.length) break;
      len = sprms[i] + 1;
    } else {
      len = spra === 0 || spra === 1 ? 1 : spra === 2 || spra === 4 || spra === 5 ? 2 : spra === 3 ? 4 : 3;
    }
    if (i + len > sprms.length) break;
    const op = sprms.subarray(i, i + len);
    i += len;
    const s16 = (o: Uint8Array): number => ((o[0] | (o[1] << 8)) << 16) >> 16;
    switch (sprm) {
      case 0x840f:
      case 0x845e: // PDxaLeft(80)
        out.leftTwips = s16(op);
        break;
      case 0x8411:
      case 0x8460: {
        // PDxaLeft1(80) 首行缩进（负为悬挂）
        const v = s16(op);
        if (v < 0) {
          out.hangingTwips = -v;
          out.firstLineTwips = undefined;
        } else {
          out.firstLineTwips = v;
          out.hangingTwips = undefined;
        }
        break;
      }
      default:
        break;
    }
  }
  return out;
}

/** 解析单个 LVL，返回级别定义与下一偏移 */
export function parseLvl(data: Uint8Array, pos: number): { level: DocListLevel; next: number } | null {
  if (pos + 28 > data.length) return null;
  const ilvlStart = u32(data, pos);
  const nfc = u8(data, pos + 4);
  const flags = u8(data, pos + 5);
  const rgbxch = data.subarray(pos + 6, pos + 15);
  const cbChpx = u8(data, pos + 24);
  const cbPapx = u8(data, pos + 25);
  let p = pos + 28;
  const papxEnd = Math.min(data.length, p + cbPapx);
  const papxSprms = data.subarray(p, papxEnd);
  p = papxEnd;
  const chpxEnd = Math.min(data.length, p + cbChpx);
  const chpxSprms = data.subarray(p, chpxEnd);
  p = chpxEnd;
  if (p + 2 > data.length) return null;
  const cch = u16(data, p);
  const chars = utf16le(data, p + 2, cch * 2);
  const next = p + 2 + cch * 2;
  const numFmt = nfcToFmt(nfc);
  let lvlText = "";
  if (numFmt === "bullet") {
    // Symbol 字体编码（0xF0xx）需去掉高 12 位；Unicode 符号（如 0x2022）保持原值
    const raw = chars.length ? chars.charCodeAt(0) : 0x2022;
    const firstCode = (raw & 0xf000) === 0xf000 ? raw & 0x0fff : raw;
    lvlText = String.fromCharCode(firstCode || 0x2022);
  } else {
    // xst 中位置 rgbxch[j]-1 的字符是第 j 级占位符
    for (let k = 0; k < chars.length; k++) {
      let placeholder = 0;
      for (let j = 0; j < 9; j++) {
        if (rgbxch[j] === k + 1) {
          placeholder = j + 1;
          break;
        }
      }
      if (placeholder > 0) lvlText += `%${placeholder}`;
      else {
        const code = chars.charCodeAt(k);
        if (code >= 0x20 || code === 0x09) lvlText += chars[k];
      }
    }
    if (!lvlText) lvlText = "%" + (Math.min(8, ilvlOf(pos, rgbxch)) + 1) + ".";
  }
  const ind = indentOfPapxSprms(papxSprms);
  const level: DocListLevel = {
    start: ilvlStart > 0 ? ilvlStart : 1,
    numFmt,
    lvlText,
    jc: flags & 0x03,
    papxSprms,
    chpxSprms
  };
  if (ind.leftTwips !== undefined) level.leftTwips = ind.leftTwips;
  if (ind.hangingTwips !== undefined) level.hangingTwips = ind.hangingTwips;
  if (ind.firstLineTwips !== undefined) level.firstLineTwips = ind.firstLineTwips;
  return { level, next };
}

function ilvlOf(pos: number, rgbxch: Uint8Array): number {
  // 非占位模板下无法得知级号，返回 0；占位符存在时会走上面的逐字符分支
  void pos;
  void rgbxch;
  return 0;
}

/** 解析 PlfLst 操作数（fcPlfLst/lcbPlfLst 指向的数据） */
export function parsePlfLst(data: Uint8Array): Map<number, DocLstf> {
  const out = new Map<number, DocLstf>();
  if (data.length < 2) return out;
  const cLst = u16(data, 0);
  if (cLst === 0 || 2 + cLst * 28 > data.length) return out;
  const lstfs: DocLstf[] = [];
  for (let i = 0; i < cLst; i++) {
    const off = 2 + i * 28;
    const lsid = u32(data, off);
    const flags = u8(data, off + 26);
    lstfs.push({ lsid, simple: (flags & 0x01) !== 0, levels: [] });
  }
  let pos = 2 + cLst * 28;
  for (const lstf of lstfs) {
    const count = lstf.simple ? 1 : 9;
    for (let lv = 0; lv < count; lv++) {
      const res = parseLvl(data, pos);
      if (!res) break;
      lstf.levels.push(res.level);
      pos = res.next;
    }
  }
  for (const l of lstfs) out.set(l.lsid, l);
  return out;
}

/** 解析 PlfLfo 数据（fcPlfLfo/lcbPlfLfo 指向的数据） */
export function parsePlfLfo(data: Uint8Array, lstfs: Map<number, DocLstf>): DocLfo[] {
  const out: DocLfo[] = [];
  if (data.length < 4) return out;
  const lfoMac = u32(data, 0);
  if (lfoMac === 0 || lfoMac > 0x7fe || 4 + lfoMac * 16 > data.length) return out;
  const lfos: Array<{ lsid: number; clfolvl: number; overrides: Map<number, DocListLevel> }> = [];
  for (let i = 0; i < lfoMac; i++) {
    const off = 4 + i * 16;
    lfos.push({ lsid: u32(data, off), clfolvl: u8(data, off + 12), overrides: new Map() });
  }
  // LFOData 数组紧随 LFO 数组
  let pos = 4 + lfoMac * 16;
  for (let i = 0; i < lfoMac; i++) {
    const lfo = lfos[i];
    if (pos + 4 > data.length) break;
    pos += 4; // cp
    for (let k = 0; k < lfo.clfolvl; k++) {
      if (pos + 8 > data.length) break;
      const startAt = u32(data, pos);
      const bits = u32(data, pos + 4);
      pos += 8;
      const iLvl = bits & 0x0f;
      const fStartAt = (bits & 0x10) !== 0;
      const fFormatting = (bits & 0x20) !== 0;
      if (!fFormatting) {
        // 仅覆盖起始编号：延后到取级时处理（暂记录为特殊项）
        const dummy = levelForLstf(lstfs.get(lfo.lsid), iLvl);
        if (dummy) {
          const copy: DocListLevel = { ...dummy, papxSprms: dummy.papxSprms, chpxSprms: dummy.chpxSprms };
          if (fStartAt && startAt > 0) {
            copy.start = startAt;
            copy.overrideStart = true;
          }
          lfo.overrides.set(iLvl, copy);
        }
        continue;
      }
      const res = parseLvl(data, pos);
      if (!res) break;
      pos = res.next;
      const lv = res.level;
      if (fStartAt && startAt > 0) {
        lv.start = startAt;
        lv.overrideStart = true;
      }
      lfo.overrides.set(iLvl, lv);
    }
  }
  for (const l of lfos) out.push({ lsid: l.lsid, hasFormatting: l.overrides.size > 0, overrides: l.overrides });
  return out;
}

function levelForLstf(lstf: DocLstf | undefined, ilvl: number): DocListLevel | undefined {
  if (!lstf || lstf.levels.length === 0) return undefined;
  return lstf.levels[ilvl] ?? lstf.levels[0];
}

/** 查某 lfo（iLfo-1 索引）第 ilvl 级定义 */
export function lfoLevel(lists: DocLists | undefined, ilfo: number, ilvl: number): DocListLevel | undefined {
  if (!lists || ilfo <= 0) return undefined;
  const lfo = lists.lfos[ilfo - 1];
  if (!lfo) return undefined;
  const ov = lfo.overrides.get(ilvl);
  if (ov) return ov;
  const lstf = lists.lstfs.get(lfo.lsid);
  return levelForLstf(lstf, ilvl);
}

/** NumScheme 适配：numId 为 iLfo 的十进制字符串 */
export class DocListScheme implements NumScheme {
  constructor(private readonly lists: DocLists | undefined) {}
  level(numId: string, ilvl: number): NumLevelDef | undefined {
    const ilfo = Number(numId);
    if (!Number.isFinite(ilfo) || ilfo <= 0) return undefined;
    const lv = lfoLevel(this.lists, ilfo, ilvl);
    if (!lv) return undefined;
    return {
      numFmt: lv.numFmt,
      lvlText: lv.lvlText,
      start: lv.start,
      leftTwips: lv.leftTwips,
      hangingTwips: lv.hangingTwips,
      firstLineTwips: lv.firstLineTwips
    };
  }
}
