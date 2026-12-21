/**
 * Word 97 二进制子文档映射：CLX/PlcPcd 分片表与任意 CP 区间文本解码。
 * 覆盖全文 CP（正文、脚注、页眉页脚、尾注等子文档连续编号），
 * 并提供每个 CP 对应的文件字节偏移（FC）供 CHPX/PAPX 查找。
 */
import { slice } from "./bytes";

export interface Piece {
  cpStart: number;
  cpEnd: number;
  fc: number;
  compressed: boolean;
}

/** 解析 CLX（Prc 链 + Pcdt/PlcPcd），返回按 CP 升序的分片 */
export function parseClx(clx: Uint8Array): Piece[] {
  let pos = 0;
  let guard = 0;
  while (pos < clx.length && clx[pos] === 0x01 && guard++ < 10000) {
    if (pos + 3 > clx.length) break;
    const cb = clx[pos + 1] | (clx[pos + 2] << 8);
    pos += 3 + cb;
  }
  if (pos + 5 > clx.length || clx[pos] !== 0x02) return [];
  const lcb =
    (clx[pos + 1] | (clx[pos + 2] << 8) | (clx[pos + 3] << 16) | (clx[pos + 4] << 24)) >>> 0;
  const plcStart = pos + 5;
  const plcEnd = Math.min(clx.length, plcStart + lcb);
  if (plcEnd - plcStart < 16) return [];
  const plc = clx.subarray(plcStart, plcEnd);
  const n = Math.floor((plc.length - 4) / 12);
  if (n <= 0) return [];
  const pieces: Piece[] = [];
  for (let i = 0; i < n; i++) {
    const cpStart =
      (plc[i * 4] | (plc[i * 4 + 1] << 8) | (plc[i * 4 + 2] << 16) | (plc[i * 4 + 3] << 24)) >>> 0;
    const cpEnd =
      (plc[(i + 1) * 4] |
        (plc[(i + 1) * 4 + 1] << 8) |
        (plc[(i + 1) * 4 + 2] << 16) |
        (plc[(i + 1) * 4 + 3] << 24)) >>>
      0;
    const pcdOff = (n + 1) * 4 + i * 8;
    if (pcdOff + 4 > plc.length) break;
    const raw =
      (plc[pcdOff + 2] |
        (plc[pcdOff + 3] << 8) |
        (plc[pcdOff + 4] << 16) |
        (plc[pcdOff + 5] << 24)) >>>
      0;
    const compressed = (raw & 0x40000000) !== 0;
    const fc = raw & 0x3fffffff;
    if (cpEnd > cpStart) pieces.push({ cpStart, cpEnd, fc, compressed });
  }
  return pieces;
}

function decodeAscii(bytes: Uint8Array): string {
  let out = "";
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + chunk)));
  }
  return out;
}

function decodePieceText(stream: Uint8Array, piece: Piece): string {
  const chars = piece.cpEnd - piece.cpStart;
  if (chars <= 0) return "";
  if (piece.compressed) {
    const bytes = slice(stream, Math.floor(piece.fc / 2), chars);
    if (!bytes) return "";
    let ascii = true;
    for (let i = 0; i < bytes.length; i++) {
      if (bytes[i] >= 0x80) {
        ascii = false;
        break;
      }
    }
    if (ascii) return decodeAscii(bytes);
    try {
      return new TextDecoder("gbk", { fatal: true }).decode(bytes);
    } catch {
      try {
        return new TextDecoder("windows-1252").decode(bytes);
      } catch {
        return decodeAscii(bytes);
      }
    }
  }
  const bytes = slice(stream, piece.fc, chars * 2);
  if (!bytes) return "";
  return new TextDecoder("utf-16le").decode(bytes);
}

/**
 * 全文字符流：按需解码各分片，支持任意 CP 区间取文本以及 CP→FC 换算。
 * 分片表覆盖 main + footnote + header + ... 全部子文档的连续 CP 空间。
 */
export class DocText {
  private readonly texts = new Map<number, string>();
  private readonly _length: number;

  constructor(
    private readonly stream: Uint8Array,
    readonly pieces: Piece[]
  ) {
    const last = pieces.length ? pieces[pieces.length - 1].cpEnd : 0;
    this._length = last;
  }

  get length(): number {
    return this._length;
  }

  private pieceIndex(cp: number): number {
    const pcs = this.pieces;
    let lo = 0;
    let hi = pcs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (pcs[mid].cpStart <= cp) lo = mid;
      else hi = mid - 1;
    }
    const pc = pcs[lo];
    if (!pc) return -1;
    if (cp < pc.cpStart || cp >= pc.cpEnd) return -1;
    return lo;
  }

  private textOf(i: number): string {
    let t = this.texts.get(i);
    if (t === undefined) {
      t = decodePieceText(this.stream, this.pieces[i]);
      this.texts.set(i, t);
    }
    return t;
  }

  /** 取全文 CP [cpStart, cpEnd) 的文本；越界部分截断到已有分片 */
  range(cpStart: number, cpEnd: number): string {
    if (cpEnd <= cpStart) return "";
    let out = "";
    for (let i = 0; i < this.pieces.length; i++) {
      const pc = this.pieces[i];
      if (pc.cpEnd <= cpStart) continue;
      if (pc.cpStart >= cpEnd) break;
      if (pc.cpStart >= pc.cpEnd) continue;
      const from = Math.max(cpStart, pc.cpStart);
      const to = Math.min(cpEnd, pc.cpEnd);
      const full = this.textOf(i);
      out += full.slice(from - pc.cpStart, to - pc.cpStart);
    }
    return out;
  }

  /** CP 对应的文件字节偏移（供 CHPX/PAPX FKP 查找） */
  fcAt(cp: number): number {
    const pc = this.pieces[this.pieceIndex(cp)];
    if (!pc) {
      // 边界容错：cp 落在分片末尾（如段落标记之后）
      if (this.pieces.length === 0) return 0;
      const last = this.pieces[this.pieces.length - 1];
      if (cp >= last.cpEnd) {
        const base = last.compressed ? Math.floor(last.fc / 2) : last.fc;
        return base + (last.compressed ? last.cpEnd - last.cpStart : (last.cpEnd - last.cpStart) * 2);
      }
      return 0;
    }
    if (pc.compressed) {
      // 压缩分片：fc 存储值为字节偏移的 2 倍（低位恒 0）
      return Math.floor(pc.fc / 2) + (cp - pc.cpStart);
    }
    return pc.fc + (cp - pc.cpStart) * 2;
  }
}
