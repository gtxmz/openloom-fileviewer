import { OpenLoomFileViewerError } from "../errors";
import { resolveLimits, type Limits } from "../options";

const CFB_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;
const MAXREGSECT = 0xfffffffa;

export function isCfb(buf: ArrayBuffer | Uint8Array): boolean {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (bytes.length < 8) return false;
  for (let i = 0; i < 8; i++) if (bytes[i] !== CFB_MAGIC[i]) return false;
  return true;
}

export interface CfbEntry {
  index: number;
  name: string;
  /** 1 = storage, 2 = stream, 5 = root */
  type: number;
  startSector: number;
  size: number;
}

/**
 * OLE2 复合文档（MS-CFB）读取器：
 * 解析 header / DIFAT / FAT / 目录 / MiniFAT，支持按流名读取（含 mini stream），附带大小与链长限额。
 */
export class CfbReader {
  entries: CfbEntry[] = [];
  private readonly data: Uint8Array;
  private readonly view: DataView;
  private readonly limits: Limits;
  private sectorSize = 512;
  private miniSectorSize = 64;
  private miniCutoff = 4096;
  private majorVersion = 3;
  private fat: number[] = [];
  private miniFat: number[] = [];
  private miniStream: Uint8Array | null = null;

  static isCfb = isCfb;

  constructor(input: ArrayBuffer | Uint8Array, limits?: Partial<Limits>) {
    this.limits = resolveLimits(limits);
    this.data = input instanceof Uint8Array ? input : new Uint8Array(input);
    this.view = new DataView(this.data.buffer, this.data.byteOffset, this.data.byteLength);
    this.parse();
  }

  private parse(): void {
    const bytes = this.data;
    const view = this.view;
    if (bytes.byteLength < 512 || !isCfb(bytes)) {
      throw new OpenLoomFileViewerError("CORRUPT", "不是有效的 OLE2 复合文档");
    }
    const sectorShift = view.getUint16(0x1e, true);
    if (sectorShift !== 9 && sectorShift !== 12) {
      throw new OpenLoomFileViewerError("CORRUPT", `不支持的 CFB 扇区大小（shift=${sectorShift}）`);
    }
    this.sectorSize = 1 << sectorShift;
    const miniShift = view.getUint16(0x20, true);
    if (miniShift < 1 || miniShift > sectorShift) throw new OpenLoomFileViewerError("CORRUPT", "CFB mini 扇区大小非法");
    this.miniSectorSize = 1 << miniShift;
    this.majorVersion = view.getUint16(0x1a, true);
    const firstDirSector = view.getUint32(0x30, true);
    this.miniCutoff = view.getUint32(0x38, true) || 4096;
    const firstMiniFatSector = view.getUint32(0x3c, true);
    const numMiniFatSectors = view.getUint32(0x40, true);
    const firstDifatSector = view.getUint32(0x44, true);
    const numDifatSectors = view.getUint32(0x48, true);

    // 1) DIFAT -> FAT 扇区号列表
    const fatSectorIds: number[] = [];
    for (let i = 0; i < 109; i++) {
      const id = view.getUint32(0x4c + i * 4, true);
      if (id <= MAXREGSECT) fatSectorIds.push(id);
    }
    let difat = firstDifatSector;
    const maxDifat = Math.min(numDifatSectors, 4096);
    for (let guard = 0; difat <= MAXREGSECT && guard <= maxDifat; guard++) {
      const off = this.sectorOffset(difat);
      if (off + this.sectorSize > bytes.byteLength) throw new OpenLoomFileViewerError("CORRUPT", "CFB DIFAT 扇区越界");
      const perSector = this.sectorSize / 4;
      for (let i = 0; i < perSector - 1; i++) {
        const id = view.getUint32(off + i * 4, true);
        if (id <= MAXREGSECT) fatSectorIds.push(id);
      }
      difat = view.getUint32(off + (perSector - 1) * 4, true);
    }
    if (fatSectorIds.length > 65536) throw new OpenLoomFileViewerError("CORRUPT", "CFB FAT 扇区数量异常");

    // 2) FAT
    const fat: number[] = [];
    const perSector = this.sectorSize / 4;
    for (const id of fatSectorIds) {
      const off = this.sectorOffset(id);
      if (off + this.sectorSize > bytes.byteLength) throw new OpenLoomFileViewerError("CORRUPT", "CFB FAT 扇区越界");
      for (let i = 0; i < perSector; i++) fat.push(view.getUint32(off + i * 4, true));
    }
    this.fat = fat;

    // 3) 目录
    const dirSectors = this.readChain(firstDirSector, fat, this.limits.maxCfbEntries, "目录");
    const entriesPerSector = this.sectorSize / 128;
    const entries: CfbEntry[] = [];
    for (const sector of dirSectors) {
      const off = this.sectorOffset(sector);
      if (off + this.sectorSize > bytes.byteLength) throw new OpenLoomFileViewerError("CORRUPT", "CFB 目录扇区越界");
      for (let k = 0; k < entriesPerSector; k++) {
        const eoff = off + k * 128;
        const objType = bytes[eoff + 66];
        if (objType !== 1 && objType !== 2 && objType !== 5) continue;
        const nameLen = view.getUint16(eoff + 64, true);
        if (nameLen < 2 || nameLen > 64) continue;
        let name = "";
        for (let c = 0; c < nameLen - 2; c += 2) name += String.fromCharCode(view.getUint16(eoff + c, true));
        const startSector = view.getUint32(eoff + 116, true);
        let size = view.getUint32(eoff + 120, true);
        if (this.majorVersion === 4) size += view.getUint32(eoff + 124, true) * 0x100000000;
        entries.push({ index: entries.length, name, type: objType, startSector, size });
        if (entries.length > this.limits.maxCfbEntries) {
          throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", `CFB 目录条目数超过上限（${this.limits.maxCfbEntries}）`);
        }
      }
    }
    this.entries = entries;

    // 4) MiniFAT
    if (firstMiniFatSector <= MAXREGSECT && numMiniFatSectors > 0) {
      const miniFatSectors = this.readChain(
        firstMiniFatSector,
        fat,
        Math.min(numMiniFatSectors + 1, 65536),
        "MiniFAT"
      );
      const miniFat: number[] = [];
      for (const sector of miniFatSectors) {
        const off = this.sectorOffset(sector);
        if (off + this.sectorSize > bytes.byteLength) throw new OpenLoomFileViewerError("CORRUPT", "CFB MiniFAT 扇区越界");
        for (let i = 0; i < perSector; i++) miniFat.push(view.getUint32(off + i * 4, true));
      }
      this.miniFat = miniFat;
    }
  }

  private sectorOffset(sector: number): number {
    return (sector + 1) * this.sectorSize;
  }

  private readChain(start: number, fat: number[], maxLen: number, what: string): number[] {
    const chain: number[] = [];
    const seen = new Set<number>();
    let cur = start;
    while (cur !== ENDOFCHAIN && cur !== FREESECT) {
      if (cur > MAXREGSECT) throw new OpenLoomFileViewerError("CORRUPT", `${what}链损坏（扇区号非法：${cur}）`);
      if (seen.has(cur)) throw new OpenLoomFileViewerError("CORRUPT", `${what}链存在循环`);
      seen.add(cur);
      chain.push(cur);
      if (chain.length > maxLen) throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", `${what}链长度超过上限（${maxLen}）`);
      const next = fat[cur];
      if (next === undefined) throw new OpenLoomFileViewerError("CORRUPT", `${what}链指向 FAT 之外`);
      cur = next;
    }
    return chain;
  }

  /** 所有目录条目名（含 storage 与 stream） */
  streamNames(): string[] {
    return this.entries.map(e => e.name);
  }

  has(name: string): boolean {
    return this.findStream(name) !== undefined;
  }

  /** 按名查找流（大小写不敏感，与 CFB 目录名称比较规则一致） */
  findStream(name: string): CfbEntry | undefined {
    const lower = name.toLowerCase();
    return this.entries.find(e => e.type === 2 && e.name.toLowerCase() === lower);
  }

  bytes(name: string): Uint8Array {
    const entry = this.findStream(name);
    if (!entry) throw new OpenLoomFileViewerError("CORRUPT", `CFB 中缺少流：${name}`);
    return this.readEntry(entry);
  }

  readEntry(entry: CfbEntry): Uint8Array {
    const size = entry.size;
    if (size <= 0) return new Uint8Array(0);
    if (size > this.limits.maxCfbStreamBytes) {
      throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", `CFB 流 ${entry.name} 大小超过上限（${this.limits.maxCfbStreamBytes}）`);
    }
    if (entry.type === 5) return this.readRegular(entry, size);
    if (size < this.miniCutoff) {
      const mini = this.readMiniStreamContainer();
      const chain = this.readChain(
        entry.startSector,
        this.miniFat,
        Math.ceil(size / this.miniSectorSize) + 1,
        `流 ${entry.name}`
      );
      const out = new Uint8Array(size);
      let written = 0;
      for (const ms of chain) {
        const off = ms * this.miniSectorSize;
        if (off >= mini.byteLength) throw new OpenLoomFileViewerError("CORRUPT", `CFB 流 ${entry.name} 的 mini 扇区越界`);
        const take = Math.min(this.miniSectorSize, size - written, mini.byteLength - off);
        out.set(mini.subarray(off, off + take), written);
        written += take;
        if (written >= size) break;
      }
      if (written < size) throw new OpenLoomFileViewerError("CORRUPT", `CFB 流 ${entry.name} 数据不完整`);
      return out;
    }
    return this.readRegular(entry, size);
  }

  private readRegular(entry: CfbEntry, size: number): Uint8Array {
    const chain = this.readChain(
      entry.startSector,
      this.fat,
      Math.ceil(size / this.sectorSize) + 1,
      `流 ${entry.name}`
    );
    const out = new Uint8Array(size);
    let written = 0;
    for (const sector of chain) {
      const off = this.sectorOffset(sector);
      const take = Math.min(this.sectorSize, size - written);
      // 部分工具（如 WPS）写出的文件末尾未补零到整扇区，按流有效字节数校验即可
      if (off + take > this.data.byteLength) {
        throw new OpenLoomFileViewerError("CORRUPT", `CFB 流 ${entry.name} 扇区越界`);
      }
      out.set(this.data.subarray(off, off + take), written);
      written += take;
      if (written >= size) break;
    }
    if (written < size) throw new OpenLoomFileViewerError("CORRUPT", `CFB 流 ${entry.name} 数据不完整`);
    return out;
  }

  private readMiniStreamContainer(): Uint8Array {
    if (this.miniStream) return this.miniStream;
    const root = this.entries.find(e => e.type === 5);
    if (!root || root.size === 0) {
      this.miniStream = new Uint8Array(0);
      return this.miniStream;
    }
    if (root.size > this.limits.maxCfbStreamBytes) {
      throw new OpenLoomFileViewerError("LIMIT_EXCEEDED", "CFB mini stream 容器大小超过上限");
    }
    this.miniStream = this.readRegular(root, root.size);
    return this.miniStream;
  }
}
