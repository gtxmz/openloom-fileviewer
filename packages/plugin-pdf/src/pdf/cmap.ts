/** PDF CMap 解析与查询：ToUnicode 映射、编码 CMap 的 codespace / CID 映射 */
import { PdfLexer, type PdfToken } from "./lexer";

export interface CodeSpaceRange {
  len: number;
  lo: number;
  hi: number;
}

interface BfRange {
  len: number;
  lo: number;
  hi: number;
  /** 目标为单个起始串（按 code 偏移递增） */
  dstStart: Uint8Array | null;
  /** 目标为数组（逐 code 对应） */
  dstList: string[] | null;
}

interface CidRange {
  len: number;
  lo: number;
  hi: number;
  start: number;
}

function bytesToInt(b: Uint8Array): number {
  let v = 0;
  for (let i = 0; i < b.length; i++) v = v * 256 + b[i];
  return v;
}

/** UTF-16BE 字节解码为字符串（支持代理对；奇数尾字节忽略；单字节按 Latin-1 兼容处理） */
export function decodeUtf16Be(b: Uint8Array, start = 0, end = b.length): string {
  const len = Math.max(0, end - start);
  if (len === 0) return "";
  if (len === 1) return String.fromCharCode(b[start]);
  let s = "";
  for (let i = start; i + 1 < end; i += 2) {
    s += String.fromCharCode((b[i] << 8) | b[i + 1]);
  }
  if ((len & 1) === 1) s += String.fromCharCode(b[end - 1]);
  return s;
}

/** 将 UTF-16BE 目标串按 offset 递增（用于 bfrange） */
function incrementDst(start: Uint8Array, offset: number): string {
  if (offset === 0) return decodeUtf16Be(start);
  const out = new Uint8Array(start);
  if (out.length >= 2) {
    // 以最后一个 16 位码元为单位递增
    let carry = offset;
    for (let i = out.length - 2; i >= 0 && carry > 0; i -= 2) {
      const unit = (out[i] << 8) | out[i + 1];
      const next = (unit + carry) & 0xffff;
      out[i] = next >> 8;
      out[i + 1] = next & 0xff;
      carry = Math.floor((unit + carry) / 65536);
    }
  } else {
    out[0] = (out[0] + offset) & 0xff;
  }
  return decodeUtf16Be(out);
}

export class CMapTable {
  readonly codespace: CodeSpaceRange[] = [];
  private readonly bfMaps = new Map<number, Map<number, string>>();
  private readonly bfRanges: BfRange[] = [];
  private readonly cidMaps = new Map<number, Map<number, number>>();
  private readonly cidRanges: CidRange[] = [];

  addCodeSpace(lo: Uint8Array, hi: Uint8Array): void {
    const len = Math.max(lo.length, hi.length);
    if (len <= 0 || len > 4) return;
    this.codespace.push({ len, lo: bytesToInt(lo), hi: bytesToInt(hi) });
  }

  addBfChar(src: Uint8Array, dst: Uint8Array): void {
    const len = src.length;
    if (len <= 0 || len > 4) return;
    let m = this.bfMaps.get(len);
    if (!m) {
      m = new Map();
      this.bfMaps.set(len, m);
    }
    m.set(bytesToInt(src), decodeUtf16Be(dst));
  }

  addBfRange(lo: Uint8Array, hi: Uint8Array, dstStart: Uint8Array | null, dstList: string[] | null): void {
    const len = lo.length;
    if (len <= 0 || len > 4) return;
    this.bfRanges.push({ len, lo: bytesToInt(lo), hi: bytesToInt(hi), dstStart, dstList });
  }

  addCidChar(src: Uint8Array, cid: number): void {
    const len = src.length;
    if (len <= 0 || len > 4) return;
    let m = this.cidMaps.get(len);
    if (!m) {
      m = new Map();
      this.cidMaps.set(len, m);
    }
    m.set(bytesToInt(src), cid);
  }

  addCidRange(lo: Uint8Array, hi: Uint8Array, cidStart: number): void {
    const len = lo.length;
    if (len <= 0 || len > 4) return;
    this.cidRanges.push({ len, lo: bytesToInt(lo), hi: bytesToInt(hi), start: cidStart });
  }

  lookupUnicode(code: number, len: number): string | null {
    const m = this.bfMaps.get(len);
    if (m) {
      const v = m.get(code);
      if (v !== undefined) return v;
    }
    for (const r of this.bfRanges) {
      if (r.len !== len || code < r.lo || code > r.hi) continue;
      const offset = code - r.lo;
      if (r.dstList) return offset < r.dstList.length ? r.dstList[offset] : null;
      if (r.dstStart) return incrementDst(r.dstStart, offset);
      return null;
    }
    return null;
  }

  lookupCid(code: number, len: number): number | null {
    const m = this.cidMaps.get(len);
    if (m) {
      const v = m.get(code);
      if (v !== undefined) return v;
    }
    for (const r of this.cidRanges) {
      if (r.len !== len || code < r.lo || code > r.hi) continue;
      return r.start + (code - r.lo);
    }
    return null;
  }

  /** 按 codespace 匹配字节流前缀，返回匹配的码长；无 codespace 时返回 0 */
  matchCode(data: Uint8Array, offset: number): number {
    let best = 0;
    for (const cs of this.codespace) {
      const len = cs.len;
      if (offset + len > data.length) continue;
      let v = 0;
      for (let i = 0; i < len; i++) v = v * 256 + data[offset + i];
      if (v >= cs.lo && v <= cs.hi) {
        if (best === 0 || len < best) best = len;
      }
    }
    return best;
  }
}

function isHexStrTok(t: PdfToken): t is { t: "str"; v: Uint8Array; hex: boolean } {
  return t.t === "str";
}

/** 解析 CMap 流（ToUnicode / 编码 CMap / CID 映射）；无法识别的内容安全跳过 */
export function parseCMap(data: Uint8Array): CMapTable {
  const table = new CMapTable();
  const lex = new PdfLexer(data);
  // 预读 token 序列，逐段解析
  const tokens: PdfToken[] = [];
  const maxTokens = 400000;
  for (let i = 0; i < maxTokens; i++) {
    const t = lex.next();
    if (t.t === "eof") break;
    tokens.push(t);
  }
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i++];
    if (t.t !== "kw") continue;
    const kw = t.v;
    if (kw === "begincodespacerange") {
      while (i < tokens.length) {
        const a = tokens[i++];
        if (a.t === "kw" && a.v === "endcodespacerange") break;
        if (!isHexStrTok(a)) continue;
        const b = tokens[i++];
        if (!b) break;
        if (b.t === "kw" && b.v === "endcodespacerange") break;
        if (isHexStrTok(b)) table.addCodeSpace(a.v, b.v);
      }
    } else if (kw === "beginbfchar") {
      while (i < tokens.length) {
        const a = tokens[i++];
        if (a.t === "kw" && a.v === "endbfchar") break;
        if (!isHexStrTok(a)) continue;
        const b = tokens[i++];
        if (!b) break;
        if (b.t === "kw" && b.v === "endbfchar") break;
        if (isHexStrTok(b)) table.addBfChar(a.v, b.v);
      }
    } else if (kw === "beginbfrange") {
      while (i < tokens.length) {
        const a = tokens[i++];
        if (a.t === "kw" && a.v === "endbfrange") break;
        if (!isHexStrTok(a)) continue;
        const b = tokens[i++];
        if (!b) break;
        if (b.t === "kw" && b.v === "endbfrange") break;
        if (!isHexStrTok(b)) continue;
        const c = tokens[i++];
        if (!c) break;
        if (c.t === "kw" && c.v === "endbfrange") break;
        if (c.t === "arrOpen") {
          const list: string[] = [];
          while (i < tokens.length) {
            const e = tokens[i++];
            if (e.t === "arrClose") break;
            if (isHexStrTok(e)) list.push(decodeUtf16Be(e.v));
            else if (e.t === "kw" && e.v === "endbfrange") {
              i--;
              break;
            }
          }
          table.addBfRange(a.v, b.v, null, list);
        } else if (isHexStrTok(c)) {
          table.addBfRange(a.v, b.v, c.v, null);
        } else if (c.t === "num") {
          // 极少数 CMap 直接写数字 CID
          table.addBfRange(a.v, b.v, new Uint8Array([c.v >> 8, c.v & 0xff]), null);
        }
      }
    } else if (kw === "begincidchar") {
      while (i < tokens.length) {
        const a = tokens[i++];
        if (a.t === "kw" && a.v === "endcidchar") break;
        if (!isHexStrTok(a)) continue;
        const b = tokens[i++];
        if (!b) break;
        if (b.t === "kw" && b.v === "endcidchar") break;
        if (b.t === "num") table.addCidChar(a.v, Math.floor(b.v));
      }
    } else if (kw === "begincidrange") {
      while (i < tokens.length) {
        const a = tokens[i++];
        if (a.t === "kw" && a.v === "endcidrange") break;
        if (!isHexStrTok(a)) continue;
        const b = tokens[i++];
        if (!b) break;
        if (b.t === "kw" && b.v === "endcidrange") break;
        if (!isHexStrTok(b)) continue;
        const c = tokens[i++];
        if (!c) break;
        if (c.t === "kw" && c.v === "endcidrange") break;
        if (c.t === "num") table.addCidRange(a.v, b.v, Math.floor(c.v));
      }
    }
  }
  return table;
}
