/**
 * Word 97 样式表 STSH 解析：LPStshi → STSHI/Stshif → rglpstd(LPStd 数组) → STD。
 * 每个 STD 含 StdfBase（sti/stk/istdBase…）、xstzName 与 grLPUpxSw（UPX 格式属性）。
 * 段落/字符样式可通过 istdBase 链继承，本模块只负责解出每个样式的原始 PAPX/CHPX sprms 序列。
 */
import { i16, u16, u8, utf16le } from "./bytes";

export interface StshStyle {
  istd: number;
  /** 内置样式标识（sti，0..4095） */
  sti: number;
  /** 样式类型：1 段落、2 字符、3 表格、4 列表 */
  stk: number;
  /** 基样式 istd；0x0FFF 表示无 */
  istdBase: number;
  istdNext: number;
  name: string;
  /** 段落属性 UPX（UpxPapx）：istd(2) + grpprl */
  papxUpx?: Uint8Array;
  /** 字符属性 UPX（UpxChpx）：grpprl */
  chpxUpx?: Uint8Array;
}

export interface StshTable {
  styles: StshStyle[];
  /** 默认段落/字符字体索引（ftcAsci / ftcFE / ftcOther） */
  ftcAsci: number;
  ftcFe: number;
  ftcOther: number;
}

function readLpUpx(data: Uint8Array, pos: number): { body: Uint8Array; next: number } | null {
  if (pos + 2 > data.length) return null;
  const cb = u16(data, pos);
  const end = Math.min(data.length, pos + 2 + cb);
  const body = data.subarray(pos + 2, end);
  let next = pos + 2 + cb;
  if (next & 1) next++;
  return { body, next };
}

/**
 * 解析 STSH 流片段（fcStshf/lcbStshf）。
 * 数据损坏时返回 null，由调用方决定是否告警。
 */
export function parseStsh(data: Uint8Array): StshTable | null {
  if (data.length < 8) return null;
  const cbStshi = u16(data, 0);
  if (cbStshi < 18 || 2 + cbStshi > data.length) return null;
  const stshi = data.subarray(2, 2 + cbStshi);
  const ftcAsci = u16(stshi, 12);
  const ftcFe = u16(stshi, 14);
  const ftcOther = u16(stshi, 16);
  const cstd = u16(stshi, 0);
  const cbSTDBase = u16(stshi, 2);
  if (cbSTDBase < 10 || cbSTDBase > 30) return null;
  if (cstd > 0x0fff) return null;
  const styles: StshStyle[] = [];
  let pos = 2 + cbStshi;
  for (let istd = 0; istd < cstd; istd++) {
    if (pos + 2 > data.length) break;
    const cbStd = i16(data, pos);
    pos += 2;
    if (cbStd <= 0) {
      // 空样式占位
      continue;
    }
    if (pos + cbStd > data.length) break;
    const std = data.subarray(pos, pos + cbStd);
    if (std.length >= cbSTDBase) {
      const w0 = u16(std, 0);
      const w1 = u16(std, 2);
      const w2 = u16(std, 4);
      const sti = w0 & 0x0fff;
      const stk = w1 & 0x000f;
      const istdBase = (w1 >> 4) & 0x0fff;
      const cupx = w2 & 0x000f;
      const istdNext = (w2 >> 4) & 0x0fff;
      // xstzName：Xst(cch u16 + cch 个 UTF-16 字符) + NUL(2)
      let p = cbSTDBase;
      let name = "";
      if (p + 2 <= std.length) {
        const cch = u16(std, p);
        p += 2;
        const chars = Math.min(cch, Math.max(0, (std.length - p) >> 1));
        name = utf16le(std, p, chars * 2).replace(/\u0000+$/g, "");
        p += cch * 2 + 2; // 跳过 NUL 终止符
      }
      const style: StshStyle = { istd, sti, stk, istdBase, istdNext, name };
      if (p <= std.length && cupx > 0) {
        if (stk === 1) {
          // StkParaGRLPUPX：lpUpxPapx + lpUpxChpx（+ 可选修订 UPX，忽略）
          const papx = readLpUpx(std, p);
          if (papx) {
            style.papxUpx = papx.body;
            const chpx = readLpUpx(std, papx.next);
            if (chpx) style.chpxUpx = chpx.body;
          }
        } else if (stk === 2) {
          // StkCharGRLPUPX：lpUpxChpx
          const chpx = readLpUpx(std, p);
          if (chpx) style.chpxUpx = chpx.body;
        }
      }
      styles.push(style);
    }
    pos += cbStd;
    if (pos & 1) pos++;
  }
  if (styles.length === 0) return null;
  return { styles, ftcAsci, ftcFe, ftcOther };
}

/** 按 istd 取样式 */
export function styleAt(tbl: StshTable | null | undefined, istd: number): StshStyle | undefined {
  if (!tbl || istd < 0) return undefined;
  for (const s of tbl.styles) if (s.istd === istd) return s;
  return undefined;
}

/** 按内置 sti 取样式 */
export function styleBySti(tbl: StshTable | null | undefined, sti: number): StshStyle | undefined {
  if (!tbl) return undefined;
  for (const s of tbl.styles) if (s.sti === sti) return s;
  return undefined;
}

/**
 * 收集某样式的继承链（自基样式到自身），防止环。
 */
export function styleChain(tbl: StshTable | null | undefined, istd: number): StshStyle[] {
  if (!tbl) return [];
  const out: StshStyle[] = [];
  const seen = new Set<number>();
  let cur: StshStyle | undefined = styleAt(tbl, istd);
  let guard = 0;
  while (cur && guard++ < 32 && !seen.has(cur.istd)) {
    seen.add(cur.istd);
    out.unshift(cur);
    if (cur.istdBase === 0x0fff || cur.istdBase === cur.istd) break;
    cur = styleAt(tbl, cur.istdBase);
  }
  return out;
}

/** 收集某字符样式（按 sprmCIstd 指定 istd）的 CHPX sprms 继承链 */
export function styleChpxSprms(tbl: StshTable | null | undefined, istd: number): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (const s of styleChain(tbl, istd)) {
    // 字符样式 UpxChpx 直接是 grpprl；段落样式的 UpxChpx 也是 grpprl
    if (s.chpxUpx) out.push(s.chpxUpx);
  }
  return out;
}

/** 取 UpxPapx 中的 grpprl（跳过开头 2 字节 istd） */
export function papxUpuGrpprl(upx: Uint8Array | undefined): Uint8Array | undefined {
  if (!upx || upx.length <= 2) return undefined;
  return upx.subarray(2);
}

/** 解析 xstz 字符串（供其它模块复用）：返回文本与下一偏移 */
export function readXstz(data: Uint8Array, pos: number): { text: string; next: number } | null {
  if (pos + 4 > data.length) return null;
  const cch = u16(data, pos);
  const chars = Math.min(cch, Math.max(0, (data.length - pos - 2) >> 1));
  const text = utf16le(data, pos + 2, chars * 2).replace(/\u0000+$/g, "");
  return { text, next: pos + 2 + cch * 2 + 2 };
}

// 保留引用，避免未使用告警（u8 用于未来扩展的位域读取）
void u8;
