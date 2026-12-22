import type { DecodedRaster } from "@open-loom.com/fileviewer-core";

const MAX_PIXELS = 64 * 1024 * 1024;

const IMAGE_TYPES = new Set([1, 2, 3, 9, 10, 11]);
const PIXEL_DEPTHS = new Set([8, 15, 16, 24, 32]);

interface TgaHeader {
  idLength: number;
  colorMapType: number;
  imageType: number;
  colorMapFirst: number;
  colorMapLength: number;
  colorMapDepth: number;
  width: number;
  height: number;
  pixelDepth: number;
  descriptor: number;
}

function u16(d: Uint8Array, o: number): number {
  return d[o] | (d[o + 1] << 8);
}

function parseHeader(d: Uint8Array): TgaHeader | null {
  if (!d || d.length < 18) return null;
  const h: TgaHeader = {
    idLength: d[0],
    colorMapType: d[1],
    imageType: d[2],
    colorMapFirst: u16(d, 3),
    colorMapLength: u16(d, 5),
    colorMapDepth: d[7],
    width: u16(d, 12),
    height: u16(d, 14),
    pixelDepth: d[16],
    descriptor: d[17]
  };
  if (h.colorMapType !== 0 && h.colorMapType !== 1) return null;
  if (!IMAGE_TYPES.has(h.imageType)) return null;
  if (!(h.width > 0) || !(h.height > 0)) return null;
  if (!PIXEL_DEPTHS.has(h.pixelDepth)) return null;
  return h;
}

export function parseTgaSize(d: Uint8Array): [number, number] | null {
  const h = parseHeader(d);
  if (!h) return null;
  return [h.width, h.height];
}

function scale5(v: number): number {
  return (v << 3) | (v >> 2);
}

function expandMapEntry(d: Uint8Array, off: number, depth: number): [number, number, number, number] {
  if (depth === 15 || depth === 16) {
    const v = u16(d, off);
    const b = scale5(v & 0x1f);
    const g = scale5((v >> 5) & 0x1f);
    const r = scale5((v >> 10) & 0x1f);
    const a = depth === 16 && (v & 0x8000) === 0 ? 0 : 255;
    return [r, g, b, a];
  }
  if (depth === 24) {
    if (off + 2 >= d.length) return [0, 0, 0, 255];
    return [d[off + 2], d[off + 1], d[off], 255];
  }
  if (depth === 32) {
    if (off + 3 >= d.length) return [0, 0, 0, 0];
    return [d[off + 2], d[off + 1], d[off], d[off + 3]];
  }
  return [0, 0, 0, 255];
}

export function decodeTga(d: Uint8Array): DecodedRaster | null {
  const h = parseHeader(d);
  if (!h) return null;
  const total = h.width * h.height;
  if (total > MAX_PIXELS) return null;

  let pos = 18 + h.idLength;
  if (pos > d.length) return null;

  // 颜色表
  let colorMap: Uint8Array | null = null;
  if (h.colorMapType === 1) {
    const entryBytes = Math.ceil(h.colorMapDepth / 8);
    const tableBytes = h.colorMapLength * entryBytes;
    if (pos + tableBytes > d.length) return null;
    colorMap = new Uint8Array(h.colorMapLength * 4);
    for (let i = 0; i < h.colorMapLength; i++) {
      const [r, g, b, a] = expandMapEntry(d, pos + i * entryBytes, h.colorMapDepth);
      colorMap[i * 4] = r;
      colorMap[i * 4 + 1] = g;
      colorMap[i * 4 + 2] = b;
      colorMap[i * 4 + 3] = a;
    }
    pos += tableBytes;
  }

  const bpp = Math.ceil(h.pixelDepth / 8);
  const pixels = new Uint8Array(total * 4);
  const readPixel = (p: number, out: Uint8Array, at: number): void => {
    if (p + bpp > d.length) return;
    if (h.imageType === 1 || h.imageType === 9) {
      const index = h.pixelDepth === 8 ? d[p] : u16(d, p);
      if (!colorMap || index * 4 + 3 >= colorMap.length) {
        out[at] = 0;
        out[at + 1] = 0;
        out[at + 2] = 0;
        out[at + 3] = 255;
        return;
      }
      out[at] = colorMap[index * 4];
      out[at + 1] = colorMap[index * 4 + 1];
      out[at + 2] = colorMap[index * 4 + 2];
      out[at + 3] = colorMap[index * 4 + 3];
      return;
    }
    if (h.imageType === 3 || h.imageType === 11) {
      if (h.pixelDepth === 16) {
        const g = d[p];
        out[at] = g;
        out[at + 1] = g;
        out[at + 2] = g;
        out[at + 3] = d[p + 1];
      } else {
        const g = d[p];
        out[at] = g;
        out[at + 1] = g;
        out[at + 2] = g;
        out[at + 3] = 255;
      }
      return;
    }
    // true-color
    if (h.pixelDepth === 15 || h.pixelDepth === 16) {
      const v = u16(d, p);
      out[at] = scale5((v >> 10) & 0x1f);
      out[at + 1] = scale5((v >> 5) & 0x1f);
      out[at + 2] = scale5(v & 0x1f);
      out[at + 3] = (h.descriptor & 0x0f) !== 0 && (v & 0x8000) === 0 ? 0 : 255;
    } else if (h.pixelDepth === 24) {
      out[at] = d[p + 2];
      out[at + 1] = d[p + 1];
      out[at + 2] = d[p];
      out[at + 3] = 255;
    } else {
      out[at] = d[p + 2];
      out[at + 1] = d[p + 1];
      out[at + 2] = d[p];
      out[at + 3] = d[p + 3];
    }
  };

  const isRle = h.imageType >= 9;
  if (!isRle) {
    for (let i = 0; i < total; i++) {
      const p = pos + i * bpp;
      if (p + bpp > d.length) return null;
      readPixel(p, pixels, i * 4);
    }
  } else {
    let written = 0;
    while (written < total) {
      if (pos >= d.length) return null;
      const header = d[pos++];
      const count = (header & 0x7f) + 1;
      if (header & 0x80) {
        if (pos + bpp > d.length) return null;
        const px = new Uint8Array(4);
        readPixel(pos, px, 0);
        pos += bpp;
        for (let i = 0; i < count && written < total; i++, written++) {
          const at = written * 4;
          pixels[at] = px[0];
          pixels[at + 1] = px[1];
          pixels[at + 2] = px[2];
          pixels[at + 3] = px[3];
        }
      } else {
        for (let i = 0; i < count && written < total; i++, written++) {
          if (pos + bpp > d.length) return null;
          readPixel(pos, pixels, written * 4);
          pos += bpp;
        }
      }
    }
  }

  const topOrigin = (h.descriptor & 0x20) !== 0;
  const rightOrigin = (h.descriptor & 0x10) !== 0;
  const data = new Uint8ClampedArray(total * 4);
  for (let row = 0; row < h.height; row++) {
    const dstRow = topOrigin ? row : h.height - 1 - row;
    for (let col = 0; col < h.width; col++) {
      const dstCol = rightOrigin ? h.width - 1 - col : col;
      const src = (row * h.width + col) * 4;
      const dst = (dstRow * h.width + dstCol) * 4;
      data[dst] = pixels[src];
      data[dst + 1] = pixels[src + 1];
      data[dst + 2] = pixels[src + 2];
      data[dst + 3] = pixels[src + 3];
    }
  }
  return { width: h.width, height: h.height, data };
}
