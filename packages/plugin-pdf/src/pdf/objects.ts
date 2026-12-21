/** PDF 间接对象读取：经典 xref 表、xref 流、对象流、/Prev 增量链与损坏文件扫描重建 */
import { OpenLoomFileViewerError } from "@open-loom.com/fileviewer-core";
import {
  PdfLexer,
  PdfObjectParser,
  isArray,
  isDict,
  isName,
  isNum,
  isRef,
  isStream,
  type PdfDict,
  type PdfRef,
  type PdfStream,
  type PdfValue
} from "./lexer";
import { decodeStreamData, type DecodedStream } from "./filters";

interface XrefEntry {
  type: 1 | 2;
  /** type 1：对象偏移；type 2：对象流编号 */
  num1: number;
  num2: number;
  gen: number;
}

type WarnFn = (code: string, message: string) => void;

const MAX_PARSE_DEPTH = 24;

function readAscii(data: Uint8Array, offset: number, len: number): string {
  let s = "";
  for (let i = 0; i < len && offset + i < data.length; i++) s += String.fromCharCode(data[offset + i]);
  return s;
}

function isWs(c: number): boolean {
  return c === 0x00 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d || c === 0x20;
}

function isDelim(c: number): boolean {
  return c === 0x28 || c === 0x29 || c === 0x3c || c === 0x3e || c === 0x5b || c === 0x5d || c === 0x7b || c === 0x7d || c === 0x2f || c === 0x25;
}

function readUIntBE(data: Uint8Array, offset: number, len: number): number {
  let v = 0;
  for (let i = 0; i < len; i++) v = v * 256 + (data[offset + i] ?? 0);
  return v;
}

export class PdfDocumentReader {
  readonly data: Uint8Array;
  version = "1.4";
  readonly xref = new Map<number, XrefEntry>();
  trailer: PdfDict | null = null;
  private readonly cache = new Map<number, PdfValue>();
  private readonly resolving = new Set<number>();
  private readonly objStmCache = new Map<number, Map<number, PdfValue>>();
  private readonly loadingObjStm = new Set<number>();
  private scanOffsets: Map<number, number[]> | null = null;
  private scanStmIndex: Map<number, PdfValue> | null = null;
  private scanStmBuilding = false;
  private readonly warn: WarnFn;

  constructor(data: Uint8Array, warn?: WarnFn) {
    this.data = data;
    this.warn = warn ?? (() => {});
  }

  /** 打开并初始化 xref 与 trailer；加密文档抛出 ENCRYPTED，无法解析抛出 CORRUPT */
  open(): void {
    const head = readAscii(this.data, 0, Math.min(this.data.length, 1024));
    const vm = /%PDF-(\d\.\d)/.exec(head);
    if (!vm) throw new OpenLoomFileViewerError("CORRUPT", "不是有效的 PDF 文件（缺少 %PDF- 文件头）");
    this.version = vm[1];

    let ok = false;
    const startxref = this.findStartXref();
    if (startxref !== null) {
      try {
        this.loadXrefChain(startxref);
        ok = this.xref.size > 0;
      } catch {
        ok = false;
      }
    }
    if (!ok || !this.trailer || !this.trailerRoot()) {
      // xref 损坏或缺失：扫描重建
      this.rebuildByScan();
    }
    if (this.trailer?.map.has("Encrypt")) {
      throw new OpenLoomFileViewerError("ENCRYPTED", "PDF 文件已加密，当前不支持解密预览");
    }
    if (!this.trailerRoot()) {
      throw new OpenLoomFileViewerError("CORRUPT", "PDF 文件结构损坏：未找到文档目录（Catalog）");
    }
  }

  private findStartXref(): number | null {
    const d = this.data;
    const tailStart = Math.max(0, d.length - 2048);
    const tail = readAscii(d, tailStart, d.length - tailStart);
    const idx = tail.lastIndexOf("startxref");
    if (idx < 0) return null;
    const after = tail.slice(idx + 9);
    const m = /^\s*(\d+)/.exec(after);
    if (!m) return null;
    const off = parseInt(m[1], 10);
    return off >= 0 && off < d.length ? off : null;
  }

  private loadXrefChain(startOffset: number): void {
    const stack: number[] = [startOffset];
    const visited = new Set<number>();
    let firstTrailer: PdfDict | null = null;
    while (stack.length > 0) {
      const offset = stack.pop()!;
      if (visited.has(offset) || offset < 0 || offset >= this.data.length) continue;
      visited.add(offset);
      const res = this.parseXrefSection(offset);
      if (!res) {
        if (!firstTrailer) throw new Error("xref 解析失败");
        continue;
      }
      if (!firstTrailer) firstTrailer = res.dict;
      // 后续增量段只补齐缺失项
      const prev = this.resolveDirect(res.dict.map.get("Prev"));
      const xrefStm = this.resolveDirect(res.dict.map.get("XRefStm"));
      if (isNum(prev)) stack.push(prev);
      if (isNum(xrefStm)) stack.push(xrefStm);
    }
    if (!firstTrailer) throw new Error("xref 解析失败");
    this.trailer = firstTrailer;
  }

  /** 解析 xref 表或 xref 流（仅直接值，供定位自身时使用） */
  private parseXrefSection(offset: number): { dict: PdfDict } | null {
    const d = this.data;
    let p = offset;
    while (p < d.length && isWs(d[p])) p++;
    if (readAscii(d, p, 4) === "xref" && (p + 4 >= d.length || isWs(d[p + 4]))) {
      return this.parseClassicXref(p + 4);
    }
    return this.parseXrefStream(offset);
  }

  private addEntry(num: number, entry: XrefEntry): void {
    if (num < 0 || num > 100_000_000) return;
    if (!this.xref.has(num)) this.xref.set(num, entry);
  }

  private parseClassicXref(pos: number): { dict: PdfDict } | null {
    const lex = new PdfLexer(this.data, pos);
    for (let guard = 0; guard < 100000; guard++) {
      const t = lex.next();
      if (t.t === "kw" && t.v === "trailer") {
        const pd = new PdfObjectParser(lex).parseValue();
        return isDict(pd) ? { dict: pd } : null;
      }
      if (t.t === "num" && Number.isInteger(t.v)) {
        const start = t.v;
        const t2 = lex.next();
        if (t2.t !== "num" || !Number.isInteger(t2.v)) continue;
        const count = t2.v;
        if (count < 0 || count > 10_000_000) return null;
        for (let i = 0; i < count; i++) {
          const a = lex.next();
          const b = lex.next();
          const f = lex.next();
          if (a.t !== "num" || b.t !== "num" || f.t !== "kw") return null;
          if (f.v === "n") {
            const off = a.v;
            const gen = b.v;
            if (off > 0 && off < this.data.length) this.addEntry(start + i, { type: 1, num1: off, num2: 0, gen });
          }
        }
      } else if (t.t === "eof") {
        return null;
      }
    }
    return null;
  }

  private parseXrefStream(offset: number): { dict: PdfDict } | null {
    const obj = this.parseIndirectAt(offset);
    if (!obj || !isStream(obj.value)) return null;
    const stream = obj.value;
    const dict = stream.dict;
    const wv = this.resolveDirect(dict.map.get("W"));
    if (!isArray(wv) || wv.length < 3) return null;
    const w = [0, 1, 2].map(i => {
      const n = this.resolveDirect(wv[i]);
      return isNum(n) ? Math.max(0, Math.min(8, Math.floor(n))) : 0;
    });
    const rowSize = w[0] + w[1] + w[2];
    if (rowSize <= 0) return null;
    const filter = dict.map.get("Filter");
    const parms = dict.map.get("DecodeParms");
    const decoded = decodeStreamData(stream.raw, filter ?? null, parms ?? null, v => (isRef(v) ? null : v ?? null));
    if (!decoded) return null;
    const data = decoded.data;
    const sizeV = this.resolveDirect(dict.map.get("Size"));
    const size = isNum(sizeV) ? Math.floor(sizeV) : 0;
    const indexPath = this.resolveDirect(dict.map.get("Index"));
    const sections: [number, number][] = [];
    if (isArray(indexPath)) {
      for (let i = 0; i + 1 < indexPath.length; i += 2) {
        const a = this.resolveDirect(indexPath[i]);
        const b = this.resolveDirect(indexPath[i + 1]);
        if (isNum(a) && isNum(b)) sections.push([Math.floor(a), Math.floor(b)]);
      }
    } else {
      sections.push([0, size]);
    }
    let row = 0;
    const maxRows = Math.floor(data.length / rowSize);
    for (const [first, count] of sections) {
      for (let i = 0; i < count && row < maxRows; i++, row++) {
        const base = row * rowSize;
        let p = base;
        const typeVal = w[0] > 0 ? readUIntBE(data, p, w[0]) : 1;
        p += w[0];
        const f2 = w[1] > 0 ? readUIntBE(data, p, w[1]) : 0;
        p += w[1];
        const f3 = w[2] > 0 ? readUIntBE(data, p, w[2]) : 0;
        const num = first + i;
        if (typeVal === 0) continue;
        if (typeVal === 1) {
          if (f2 > 0 && f2 < this.data.length) this.addEntry(num, { type: 1, num1: f2, num2: 0, gen: f3 });
        } else if (typeVal === 2) {
          this.addEntry(num, { type: 2, num1: f2, num2: f3, gen: 0 });
        }
      }
    }
    return { dict };
  }

  private rebuildByScan(): void {
    this.warn("pdf.repair", "PDF 交叉引用表缺失或损坏，已通过扫描文件结构重建");
    const offsets = this.ensureScanOffsets();
    this.xref.clear();
    for (const [num, list] of offsets) {
      const off = list[list.length - 1];
      this.xref.set(num, { type: 1, num1: off, num2: 0, gen: 0 });
    }
    // 找到最后一个 trailer 字典
    let trailer: PdfDict | null = null;
    let searchFrom = this.data.length - 7;
    for (let guard = 0; guard < 100; guard++) {
      const idx = this.findLastFrom("trailer", searchFrom);
      if (idx < 0) break;
      try {
        const lex = new PdfLexer(this.data, idx + 7);
        const v = new PdfObjectParser(lex).parseValue();
        if (isDict(v)) {
          trailer = v;
          break;
        }
      } catch {
        /* ignore */
      }
      searchFrom = idx - 1;
    }
    if (trailer) {
      if (trailer.map.has("Encrypt")) {
        this.trailer = trailer;
        return;
      }
      if (trailer.map.has("Root")) {
        this.trailer = trailer;
        return;
      }
    }
    // 没有可用 trailer：查找 /Type /Catalog 对象
    let rootNum = -1;
    const sorted = Array.from(offsets.keys()).sort((a, b) => b - a);
    for (const num of sorted) {
      const obj = this.getFromScan(num);
      if (isDict(obj) && isName(obj.map.get("Type")) && (obj.map.get("Type") as { n: string }).n === "Catalog") {
        rootNum = num;
        break;
      }
    }
    if (rootNum < 0) {
      // 尝试扫描对象流
      this.buildScanStmIndex();
      if (this.scanStmIndex) {
        for (const [num, value] of this.scanStmIndex) {
          if (isDict(value) && isName(value.map.get("Type")) && (value.map.get("Type") as { n: string }).n === "Catalog") {
            rootNum = num;
            this.cache.set(num, value);
            break;
          }
        }
      }
    }
    const map = new Map<string, PdfValue>();
    if (rootNum >= 0) map.set("Root", { k: "ref", num: rootNum, gen: 0 });
    if (trailer) {
      for (const [k, v] of trailer.map) if (!map.has(k)) map.set(k, v);
    }
    this.trailer = { k: "dict", map };
  }

  private ensureScanOffsets(): Map<number, number[]> {
    if (this.scanOffsets) return this.scanOffsets;
    const d = this.data;
    const map = new Map<number, number[]>();
    const n = d.length;
    for (let i = 0; i + 3 <= n; i++) {
      if (d[i] !== 0x6f || d[i + 1] !== 0x62 || d[i + 2] !== 0x6a) continue; // "obj"
      const prev = i > 0 ? d[i - 1] : -1;
      if (prev < 0 || !(isWs(prev) || isDelim(prev))) continue;
      const next = i + 3 < n ? d[i + 3] : -1;
      if (next >= 0 && !(isWs(next) || isDelim(next))) continue;
      // 向前解析 gen 与 num
      let p = i - 1;
      while (p >= 0 && isWs(d[p])) p--;
      let genEnd = p;
      while (p >= 0 && d[p] >= 0x30 && d[p] <= 0x39) p--;
      if (p === genEnd) continue;
      const genStr = readAscii(d, p + 1, genEnd - p);
      if (p >= 0 && !(isWs(d[p]) || isDelim(d[p]))) continue;
      while (p >= 0 && isWs(d[p])) p--;
      let numEnd = p;
      while (p >= 0 && d[p] >= 0x30 && d[p] <= 0x39) p--;
      if (p === numEnd) continue;
      if (p >= 0 && !(isWs(d[p]) || isDelim(d[p]))) continue;
      const numStr = readAscii(d, p + 1, numEnd - p);
      const num = parseInt(numStr, 10);
      const gen = parseInt(genStr, 10);
      if (!isFinite(num) || !isFinite(gen)) continue;
      // 起始偏移回到数字开头（跳过前导空白）
      let start = p + 1;
      const arr = map.get(num);
      if (arr) arr.push(start);
      else map.set(num, [start]);
    }
    this.scanOffsets = map;
    return map;
  }

  /** 读取间接对象；缺失或损坏返回 null */
  get(num: number): PdfValue {
    if (num < 0) return null;
    if (this.cache.has(num)) return this.cache.get(num)!;
    if (this.resolving.has(num)) return null;
    this.resolving.add(num);
    try {
      const val = this.loadObject(num);
      this.cache.set(num, val);
      return val;
    } finally {
      this.resolving.delete(num);
    }
  }

  private loadObject(num: number): PdfValue {
    const depth = this.resolving.size;
    if (depth > MAX_PARSE_DEPTH) return null;
    const entry = this.xref.get(num);
    if (entry) {
      if (entry.type === 1) {
        const obj = this.parseIndirectAt(entry.num1);
        if (obj && obj.num === num) return obj.value;
        // xref 偏移失准：尝试该对象的其它候选偏移
        const cands = this.ensureScanOffsets().get(num);
        if (cands) {
          for (let i = cands.length - 1; i >= 0; i--) {
            const alt = this.parseIndirectAt(cands[i]);
            if (alt && alt.num === num) return alt.value;
          }
        }
      } else if (entry.type === 2) {
        const stm = this.loadObjStm(entry.num1);
        if (stm && stm.has(num)) return stm.get(num)!;
      }
    }
    // 对象流（xref 条目缺失时）
    const stmIdx = this.ensureScanStmIndexLazy();
    if (stmIdx && stmIdx.has(num)) return stmIdx.get(num)!;
    // 扫描候选偏移兜底
    const cands = this.ensureScanOffsets().get(num);
    if (cands) {
      for (let i = cands.length - 1; i >= 0; i--) {
        const alt = this.parseIndirectAt(cands[i]);
        if (alt && alt.num === num) {
          if (entry && entry.type === 2) continue;
          return alt.value;
        }
      }
    }
    return null;
  }

  private getFromScan(num: number): PdfValue {
    this.resolving.add(num);
    try {
      const cands = this.ensureScanOffsets().get(num);
      if (!cands) return null;
      for (let i = cands.length - 1; i >= 0; i--) {
        const alt = this.parseIndirectAt(cands[i]);
        if (alt && alt.num === num) return alt.value;
      }
      return null;
    } finally {
      this.resolving.delete(num);
    }
  }

  private loadObjStm(stmNum: number): Map<number, PdfValue> | null {
    const cached = this.objStmCache.get(stmNum);
    if (cached) return cached;
    if (this.loadingObjStm.has(stmNum)) return null;
    this.loadingObjStm.add(stmNum);
    try {
      const rawObj = this.get(stmNum);
      if (!isStream(rawObj)) return null;
      const decoded = this.decodeStream(rawObj);
      if (!decoded) return null;
      const dict = rawObj.dict;
      const nRaw = this.resolve(dict.map.get("N"));
      const firstRaw = this.resolve(dict.map.get("First"));
      const n = isNum(nRaw) ? Math.floor(nRaw) : 0;
      const first = isNum(firstRaw) ? Math.floor(firstRaw) : 0;
      if (n <= 0 || first <= 0 || first > decoded.data.length) return null;
      const data = decoded.data;
      const headerLex = new PdfLexer(data, 0, first);
      const pairs: [number, number][] = [];
      for (let i = 0; i < n; i++) {
        const t1 = headerLex.next();
        const t2 = headerLex.next();
        if (t1.t !== "num" || t2.t !== "num") break;
        pairs.push([t1.v, t2.v]);
      }
      const map = new Map<number, PdfValue>();
      for (const [objNum, off] of pairs) {
        const abs = first + off;
        if (abs < 0 || abs >= data.length) continue;
        try {
          const lex = new PdfLexer(data, abs);
          const val = new PdfObjectParser(lex).parseValue();
          map.set(objNum, val);
        } catch {
          /* ignore single object failure */
        }
      }
      this.objStmCache.set(stmNum, map);
      return map;
    } catch {
      return null;
    } finally {
      this.loadingObjStm.delete(stmNum);
    }
  }

  private ensureScanStmIndexLazy(): Map<number, PdfValue> | null {
    if (this.scanStmIndex) return this.scanStmIndex;
    if (this.scanStmBuilding) return null;
    // 仅在确实需要兜底时构建，且先检查文件是否包含对象流标记
    const hasObjStm = this.findAscii("ObjStm") >= 0;
    if (!hasObjStm) return null;
    this.buildScanStmIndex();
    return this.scanStmIndex;
  }

  private buildScanStmIndex(): void {
    if (this.scanStmIndex || this.scanStmBuilding) return;
    this.scanStmBuilding = true;
    try {
      const result = new Map<number, PdfValue>();
      const offsets = this.ensureScanOffsets();
      for (const [num, list] of offsets) {
        for (let i = list.length - 1; i >= 0; i--) {
          const obj = this.parseIndirectAt(list[i]);
          if (!obj || obj.num !== num) continue;
          if (isStream(obj.value)) {
            const t = this.resolve(obj.value.dict.map.get("Type"));
            if (isName(t) && t.n === "ObjStm") {
              const inner = this.loadObjStm(num);
              if (inner) {
                for (const [k, v] of inner) if (!result.has(k)) result.set(k, v);
              }
            }
          }
          break;
        }
      }
      this.scanStmIndex = result;
    } finally {
      this.scanStmBuilding = false;
    }
  }

  private findAscii(needle: string): number {
    const d = this.data;
    const first = needle.charCodeAt(0);
    const n = d.length - needle.length;
    outer: for (let i = 0; i <= n; i++) {
      if (d[i] !== first) continue;
      for (let k = 1; k < needle.length; k++) {
        if (d[i + k] !== needle.charCodeAt(k)) continue outer;
      }
      return i;
    }
    return -1;
  }

  /** 在指定偏移解析 `N G obj ... endobj`（含流数据截取） */
  parseIndirectAt(offset: number): { num: number; gen: number; value: PdfValue } | null {
    try {
      if (offset < 0 || offset >= this.data.length) return null;
      const lex = new PdfLexer(this.data, offset);
      const t1 = lex.next();
      const t2 = lex.next();
      const t3 = lex.next();
      if (t1.t !== "num" || t2.t !== "num" || t3.t !== "kw" || t3.v !== "obj") return null;
      const parser = new PdfObjectParser(lex);
      let value = parser.parseValue();
      const after = lex.next();
      if (after.t === "kw" && after.v === "stream" && isDict(value)) {
        const dict = value;
        // 流数据起始：stream 后接 CRLF / LF / CR
        let start = lex.pos;
        const d = this.data;
        if (d[start] === 0x0d) {
          start++;
          if (d[start] === 0x0a) start++;
        } else if (d[start] === 0x0a) {
          start++;
        }
        let dataEnd: number;
        const lenV = this.resolve(dict.map.get("Length"));
        let usedLength = false;
        if (isNum(lenV) && lenV >= 0 && start + lenV <= d.length) {
          const end = start + lenV;
          // 校验 end 之后（跳过少量空白）为 endstream
          let p = end;
          let skipped = 0;
          while (p < d.length && isWs(d[p]) && skipped < 4) {
            p++;
            skipped++;
          }
          if (readAscii(d, p, 9) === "endstream") {
            dataEnd = end;
            usedLength = true;
            lex.pos = p + 9;
          } else {
            dataEnd = -1;
          }
        } else {
          dataEnd = -1;
        }
        if (!usedLength) {
          const idx = this.findFrom("endstream", start);
          if (idx < 0) {
            dataEnd = d.length;
            lex.pos = d.length;
          } else {
            let e = idx;
            // 去掉 endstream 前的一个行结束符
            if (e > start && d[e - 1] === 0x0a) e--;
            if (e > start && d[e - 1] === 0x0d) e--;
            dataEnd = Math.max(start, e);
            lex.pos = idx + 9;
          }
        }
        const raw = this.data.subarray(start, Math.max(start, dataEnd));
        value = { k: "stream", dict, raw };
      }
      return { num: t1.v, gen: t2.v, value };
    } catch {
      return null;
    }
  }

  private findFrom(needle: string, from: number): number {
    const d = this.data;
    const first = needle.charCodeAt(0);
    const n = d.length - needle.length;
    outer: for (let i = Math.max(0, from); i <= n; i++) {
      if (d[i] !== first) continue;
      for (let k = 1; k < needle.length; k++) {
        if (d[i + k] !== needle.charCodeAt(k)) continue outer;
      }
      return i;
    }
    return -1;
  }

  private findLastFrom(needle: string, from: number): number {
    const d = this.data;
    const first = needle.charCodeAt(0);
    outer: for (let i = Math.min(from, d.length - needle.length); i >= 0; i--) {
      if (d[i] !== first) continue;
      for (let k = 1; k < needle.length; k++) {
        if (d[i + k] !== needle.charCodeAt(k)) continue outer;
      }
      return i;
    }
    return -1;
  }

  /** 直接解析值（不追引用） */
  resolveDirect(v: PdfValue | undefined): PdfValue {
    return v === undefined ? null : v;
  }

  /** 解引用（循环保护） */
  resolve(v: PdfValue | undefined, maxDepth = 16): PdfValue {
    let cur: PdfValue | undefined = v;
    let depth = 0;
    while (isRef(cur) && depth < maxDepth) {
      cur = this.get(cur.num);
      depth++;
    }
    if (cur === undefined) return null;
    if (isRef(cur)) return null;
    return cur;
  }

  /** 解析为字典（流也返回其字典）；失败返回 null */
  dictOf(v: PdfValue | undefined): PdfDict | null {
    const r = this.resolve(v);
    if (isDict(r)) return r;
    if (isStream(r)) return r.dict;
    return null;
  }

  /** 解码流对象（解析 Filter / DecodeParms） */
  decodeStream(v: PdfValue | undefined): DecodedStream | null {
    const r = this.resolve(v);
    if (!isStream(r)) {
      if (isDict(r)) return { data: new Uint8Array(0) };
      return null;
    }
    const filter = r.dict.map.get("Filter");
    const parms = r.dict.map.get("DecodeParms");
    return decodeStreamData(r.raw, filter ?? null, parms ?? null, x => this.resolve(x));
  }

  private trailerRoot(): PdfDict | null {
    if (!this.trailer) return null;
    const root = this.resolve(this.trailer.map.get("Root"));
    return isDict(root) ? root : null;
  }

  catalog(): PdfDict | null {
    return this.trailerRoot();
  }

  infoDict(): PdfDict | null {
    if (!this.trailer) return null;
    return this.dictOf(this.trailer.map.get("Info"));
  }
}
