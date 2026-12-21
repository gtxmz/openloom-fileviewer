/**
 * 测试辅助：构造最小可用的 OLE2 复合文档（MS-CFB v3，512 字节扇区）。
 * 支持 < 4096 字节的流（走 mini stream）与 >= 4096 字节的流（走常规扇区链）。
 * 仅用于生成测试样本，不进入任何发布包。
 */
export interface CfbStreamInput {
  name: string;
  data: Uint8Array;
}

export function buildCfb(streams: CfbStreamInput[]): Uint8Array {
  const SECTOR = 512;
  const MINI = 64;
  const ENDOFCHAIN = 0xfffffffe;
  const FREESECT = 0xffffffff;
  const FATSECT = 0xfffffffd;
  const dirEntryCount = streams.length + 1;
  const dirSectorCount = Math.ceil(dirEntryCount / 4);

  const miniStreams = streams.filter(s => s.data.length > 0 && s.data.length < 4096);
  const bigStreams = streams.filter(s => s.data.length >= 4096);

  // mini stream 分配（64 字节 mini 扇区，连续编号）
  let miniSectorNext = 0;
  const miniFat: number[] = [];
  const miniChains = new Map<string, { start: number; count: number }>();
  for (const s of miniStreams) {
    const count = Math.ceil(s.data.length / MINI);
    const start = miniSectorNext;
    for (let i = 0; i < count; i++) {
      miniFat[start + i] = i === count - 1 ? ENDOFCHAIN : start + i + 1;
    }
    miniChains.set(s.name, { start, count });
    miniSectorNext += count;
  }
  const miniContainerSize = miniSectorNext * MINI;
  const miniContainerSectorCount = Math.ceil(miniContainerSize / SECTOR);
  const miniFatSectorCount = miniFat.length > 0 ? Math.ceil((miniFat.length * 4) / SECTOR) : 0;

  const dirStart = 1;
  const miniFatStart = dirStart + dirSectorCount;
  const containerStart = miniFatStart + miniFatSectorCount;
  let nextSector = containerStart + miniContainerSectorCount;

  const bigChains = new Map<string, { start: number; count: number }>();
  for (const s of bigStreams) {
    const count = Math.ceil(s.data.length / SECTOR);
    bigChains.set(s.name, { start: nextSector, count });
    nextSector += count;
  }
  const totalSectors = nextSector;
  if (totalSectors > 128) throw new Error("buildCfb: 测试样本过大（最多 127 个扇区）");

  const sectors: Uint8Array[] = [];
  for (let i = 0; i < totalSectors; i++) sectors.push(new Uint8Array(SECTOR));

  // FAT（扇区 0）
  const fat = new Uint32Array(128).fill(FREESECT);
  fat[0] = FATSECT;
  for (let i = 0; i < dirSectorCount; i++) {
    fat[dirStart + i] = i === dirSectorCount - 1 ? ENDOFCHAIN : dirStart + i + 1;
  }
  for (let i = 0; i < miniFatSectorCount; i++) {
    fat[miniFatStart + i] = i === miniFatSectorCount - 1 ? ENDOFCHAIN : miniFatStart + i + 1;
  }
  for (let i = 0; i < miniContainerSectorCount; i++) {
    fat[containerStart + i] = i === miniContainerSectorCount - 1 ? ENDOFCHAIN : containerStart + i + 1;
  }
  for (const chain of bigChains.values()) {
    for (let i = 0; i < chain.count; i++) {
      fat[chain.start + i] = i === chain.count - 1 ? ENDOFCHAIN : chain.start + i + 1;
    }
  }
  const fatView = new DataView(sectors[0].buffer);
  for (let i = 0; i < 128; i++) fatView.setUint32(i * 4, fat[i], true);

  // 目录
  const dirBytes = new Uint8Array(dirSectorCount * SECTOR);
  const dirView = new DataView(dirBytes.buffer);
  const writeEntry = (index: number, name: string, type: number, startSector: number, size: number): void => {
    const off = index * 128;
    for (let i = 0; i < name.length; i++) dirView.setUint16(off + i * 2, name.charCodeAt(i), true);
    dirView.setUint16(off + 64, (name.length + 1) * 2, true);
    dirBytes[off + 66] = type;
    dirBytes[off + 67] = 1;
    dirView.setUint32(off + 68, 0xffffffff, true);
    dirView.setUint32(off + 72, 0xffffffff, true);
    dirView.setUint32(off + 76, 0xffffffff, true);
    dirView.setUint32(off + 116, startSector, true);
    dirView.setUint32(off + 120, size, true);
    dirView.setUint32(off + 124, 0, true);
  };
  writeEntry(0, "Root Entry", 5, miniContainerSectorCount > 0 ? containerStart : ENDOFCHAIN, miniContainerSize);
  streams.forEach((s, i) => {
    const chain = bigChains.get(s.name) ?? miniChains.get(s.name);
    writeEntry(i + 1, s.name, 2, chain ? chain.start : ENDOFCHAIN, s.data.length);
  });
  for (let i = 0; i < dirSectorCount; i++) {
    sectors[dirStart + i].set(dirBytes.subarray(i * SECTOR, (i + 1) * SECTOR));
  }

  // MiniFAT
  if (miniFatSectorCount > 0) {
    for (let i = 0; i < miniFatSectorCount; i++) {
      const view = new DataView(sectors[miniFatStart + i].buffer);
      for (let k = 0; k < 128; k++) {
        const idx = i * 128 + k;
        view.setUint32(k * 4, idx < miniFat.length ? miniFat[idx] : FREESECT, true);
      }
    }
  }

  // mini stream 容器
  if (miniContainerSectorCount > 0) {
    for (const s of miniStreams) {
      const chain = miniChains.get(s.name)!;
      for (let i = 0; i < chain.count; i++) {
        const byteOff = (chain.start + i) * MINI;
        const sectorIdx = containerStart + Math.floor(byteOff / SECTOR);
        const inSector = byteOff % SECTOR;
        const chunk = s.data.subarray(i * MINI, Math.min(s.data.length, (i + 1) * MINI));
        sectors[sectorIdx].set(chunk, inSector);
      }
    }
  }

  // 常规流
  for (const s of bigStreams) {
    const chain = bigChains.get(s.name)!;
    for (let i = 0; i < chain.count; i++) {
      const chunk = s.data.subarray(i * SECTOR, Math.min(s.data.length, (i + 1) * SECTOR));
      sectors[chain.start + i].set(chunk);
    }
  }

  // Header
  const header = new Uint8Array(512);
  const hv = new DataView(header.buffer);
  header.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  hv.setUint16(0x18, 0x003e, true);
  hv.setUint16(0x1a, 0x0003, true);
  hv.setUint16(0x1c, 0xfffe, true);
  hv.setUint16(0x1e, 9, true);
  hv.setUint16(0x20, 6, true);
  hv.setUint32(0x28, 0, true);
  hv.setUint32(0x2c, 1, true);
  hv.setUint32(0x30, dirStart, true);
  hv.setUint32(0x38, 4096, true);
  hv.setUint32(0x3c, miniFatSectorCount > 0 ? miniFatStart : ENDOFCHAIN, true);
  hv.setUint32(0x40, miniFatSectorCount, true);
  hv.setUint32(0x44, ENDOFCHAIN, true);
  hv.setUint32(0x48, 0, true);
  for (let i = 0; i < 109; i++) hv.setUint32(0x4c + i * 4, i === 0 ? 0 : FREESECT, true);

  const out = new Uint8Array(512 + totalSectors * SECTOR);
  out.set(header, 0);
  for (let i = 0; i < totalSectors; i++) out.set(sectors[i], 512 + i * SECTOR);
  return out;
}
