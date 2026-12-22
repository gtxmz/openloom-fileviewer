import { describe, expect, it, vi } from "vitest";
import { OpenLoomFileViewerError, resolveLimits, type ParseContext } from "@open-loom.com/fileviewer-core";
import { PLUGIN_FORMATS, detectImage, parseImage } from "../parse";

// core 的图元文件解析在 node 环境用受控替身，避免依赖完整 EMF/WMF/PICT 二进制；
// 约定首字节为 9 时模拟解析失败。
vi.mock("@open-loom.com/fileviewer-core", async importOriginal => {
  const orig = await importOriginal<typeof import("@open-loom.com/fileviewer-core")>();
  return {
    ...orig,
    parseMetafile: (data: Uint8Array) => {
      if (data[0] === 9) return null;
      const emf = data[0] === 1;
      return {
        kind: emf ? "emf" : "wmf",
        width: emf ? 160 : 144,
        height: emf ? 80 : 72,
        commands: [],
        unknownRecords: 0
      };
    },
    parsePict: (data: Uint8Array) => (data[0] === 9 ? null : { width: 118.5, height: 60.2 })
  };
});

function toBuf(u8: ArrayLike<number> | Uint8Array): ArrayBuffer {
  const arr = u8 instanceof Uint8Array ? u8 : Uint8Array.from(u8);
  return arr.buffer.slice(arr.byteOffset, arr.byteOffset + arr.byteLength) as ArrayBuffer;
}

function makeCtx(format?: string): ParseContext {
  return {
    format,
    limits: resolveLimits(),
    warn: () => {},
    progress: () => {},
    isAborted: () => false,
    throwIfAborted: () => {}
  };
}

function expectError(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(OpenLoomFileViewerError);
    expect((err as OpenLoomFileViewerError).code).toBe(code);
    return;
  }
  throw new Error("预期抛出错误但未抛出");
}

function pngHeader(w: number, h: number): Uint8Array {
  const out = new Uint8Array(33);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const dv = new DataView(out.buffer);
  dv.setUint32(8, 13);
  out.set([0x49, 0x48, 0x44, 0x52], 12);
  dv.setUint32(16, w);
  dv.setUint32(20, h);
  out[24] = 8;
  out[25] = 6;
  return out;
}

function jpegWithSof(w: number, h: number): Uint8Array {
  const app0 = [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00];
  const sof = [0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 0xff, w >> 8, w & 0xff, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01];
  return Uint8Array.from([0xff, 0xd8, ...app0, ...sof, 0xff, 0xd9]);
}

function gifHeader(w: number, h: number): Uint8Array {
  const out = new Uint8Array(13);
  out.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0);
  const dv = new DataView(out.buffer);
  dv.setUint16(6, w, true);
  dv.setUint16(8, h, true);
  return out;
}

function bmpHeader(w: number, h: number, headerSize = 40): Uint8Array {
  const out = new Uint8Array(headerSize === 12 ? 26 : 54);
  out.set([0x42, 0x4d], 0);
  const dv = new DataView(out.buffer);
  dv.setUint32(14, headerSize, true);
  if (headerSize === 12) {
    dv.setUint16(18, w, true);
    dv.setUint16(20, h, true);
  } else {
    dv.setInt32(18, w, true);
    dv.setInt32(22, h, true);
  }
  return out;
}

function webp(fourcc: string, fill: (out: Uint8Array, dv: DataView) => void): Uint8Array {
  const out = new Uint8Array(48);
  out.set([0x52, 0x49, 0x46, 0x46], 0);
  out.set([0x57, 0x45, 0x42, 0x50], 8);
  out.set(Array.from(fourcc, c => c.charCodeAt(0)), 12);
  fill(out, new DataView(out.buffer));
  return out;
}

function tiffLe(w: number, h: number): Uint8Array {
  const out = new Uint8Array(38);
  const dv = new DataView(out.buffer);
  out[0] = 0x49;
  out[1] = 0x49;
  dv.setUint16(2, 42, true);
  dv.setUint32(4, 8, true);
  dv.setUint16(8, 2, true);
  dv.setUint16(10, 256, true);
  dv.setUint16(12, 3, true);
  dv.setUint32(14, 1, true);
  dv.setUint16(18, w, true);
  dv.setUint16(22, 257, true);
  dv.setUint16(24, 3, true);
  dv.setUint32(26, 1, true);
  dv.setUint16(30, h, true);
  return out;
}

function icoHeader(w: number, h: number, type = 1): Uint8Array {
  const out = new Uint8Array(22);
  const dv = new DataView(out.buffer);
  dv.setUint16(2, type, true);
  dv.setUint16(4, 1, true);
  out[6] = w;
  out[7] = h;
  dv.setUint16(10, 1, true);
  dv.setUint16(12, 32, true);
  dv.setUint32(14, 0, true);
  dv.setUint32(18, 22, true);
  return out;
}

function avif(w: number, h: number): Uint8Array {
  const out = new Uint8Array(80);
  const dv = new DataView(out.buffer);
  out.set([0x66, 0x74, 0x79, 0x70], 4);
  dv.setUint32(0, 20);
  out.set([0x61, 0x76, 0x69, 0x66], 8);
  out.set([0x61, 0x76, 0x69, 0x66], 16);
  out.set([0x69, 0x73, 0x70, 0x65], 24);
  dv.setUint32(20, 20);
  dv.setUint32(32, w);
  dv.setUint32(36, h);
  return out;
}

describe("detectImage", () => {
  it("魔数命中返回 100", () => {
    expect(detectImage(toBuf(pngHeader(3, 2)))).toBe(100);
    expect(detectImage(toBuf(jpegWithSof(3, 2)))).toBe(100);
    expect(detectImage(toBuf(gifHeader(3, 2)))).toBe(100);
    expect(detectImage(toBuf(bmpHeader(3, 2)))).toBe(100);
    expect(detectImage(toBuf(tiffLe(3, 2)))).toBe(100);
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>');
    expect(detectImage(toBuf(svg))).toBe(100);
  });

  it("ICO / AVIF 由插件自行识别（core sniffImageMime 未覆盖）", () => {
    expect(detectImage(toBuf(icoHeader(32, 32)))).toBe(100);
    expect(detectImage(toBuf(avif(64, 48)))).toBe(100);
  });

  it("扩展名兜底返回 1", () => {
    expect(detectImage(toBuf([0, 1, 2, 3]), { ext: "webp" })).toBe(1);
    expect(detectImage(toBuf([0, 1, 2, 3]), { ext: "JPG" })).toBe(1);
  });

  it("不匹配返回 0", () => {
    expect(detectImage(toBuf([0, 1, 2, 3]))).toBe(0);
    expect(detectImage(toBuf([0, 1, 2, 3]), { ext: "bogus" })).toBe(0);
  });
});

describe("parseImage", () => {
  it("PNG 读取 IHDR 尺寸", () => {
    const doc = parseImage(toBuf(pngHeader(320, 200)), makeCtx("png"));
    expect(doc.format).toBe("png");
    expect(doc.mime).toBe("image/png");
    expect(doc.width).toBe(320);
    expect(doc.height).toBe(200);
    expect(doc.data.length).toBe(33);
  });

  it("PNG 缺少 IHDR / 尺寸为 0 抛 CORRUPT", () => {
    const bad = pngHeader(3, 2);
    bad.set([0x00, 0x00, 0x00, 0x00], 12);
    expectError(() => parseImage(toBuf(bad), makeCtx("png")), "CORRUPT");
    expectError(() => parseImage(toBuf(pngHeader(0, 2)), makeCtx("png")), "CORRUPT");
  });

  it("JPEG 跳过 APP0 读取 SOF 尺寸", () => {
    const doc = parseImage(toBuf(jpegWithSof(640, 480)), makeCtx("jpg"));
    expect(doc.format).toBe("jpeg");
    expect(doc.mime).toBe("image/jpeg");
    expect(doc.width).toBe(640);
    expect(doc.height).toBe(480);
  });

  it("JPEG 无 SOF 抛 CORRUPT", () => {
    expectError(() => parseImage(toBuf([0xff, 0xd8, 0xff, 0xd9]), makeCtx("jpeg")), "CORRUPT");
  });

  it("GIF 读取逻辑屏幕尺寸", () => {
    const doc = parseImage(toBuf(gifHeader(128, 64)), makeCtx("gif"));
    expect(doc.format).toBe("gif");
    expect(doc.width).toBe(128);
    expect(doc.height).toBe(64);
  });

  it("BMP 支持 BITMAPINFOHEADER 与 OS/2 12 字节头", () => {
    const v3 = parseImage(toBuf(bmpHeader(120, 80)), makeCtx("bmp"));
    expect(v3.format).toBe("bmp");
    expect(v3.mime).toBe("image/bmp");
    expect(v3.width).toBe(120);
    expect(v3.height).toBe(80);

    const v2 = parseImage(toBuf(bmpHeader(33, 44, 12)), makeCtx("bmp"));
    expect(v2.width).toBe(33);
    expect(v2.height).toBe(44);
  });

  it("BMP 自顶向下（负高度）取绝对值", () => {
    const doc = parseImage(toBuf(bmpHeader(16, -9)), makeCtx("bmp"));
    expect(doc.width).toBe(16);
    expect(doc.height).toBe(9);
  });

  it("WebP 支持 VP8 / VP8L / VP8X 三种块", () => {
    const lossy = parseImage(
      toBuf(
        webp("VP8 ", (out, dv) => {
          out[23] = 0x9d;
          out[24] = 0x01;
          out[25] = 0x2a;
          dv.setUint16(26, 320, true);
          dv.setUint16(28, 180, true);
        })
      ),
      makeCtx("webp")
    );
    expect(lossy.format).toBe("webp");
    expect(lossy.width).toBe(320);
    expect(lossy.height).toBe(180);

    const lossless = parseImage(
      toBuf(
        webp("VP8L", (out, dv) => {
          out[20] = 0x2f;
          dv.setUint32(21, (63 - 1) | ((31 - 1) << 14), true);
        })
      ),
      makeCtx("webp")
    );
    expect(lossless.width).toBe(63);
    expect(lossless.height).toBe(31);

    const extended = parseImage(
      toBuf(
        webp("VP8X", (out, dv) => {
          const w = 500 - 1;
          const h = 400 - 1;
          out[24] = w & 0xff;
          out[25] = (w >> 8) & 0xff;
          out[26] = (w >> 16) & 0xff;
          out[27] = h & 0xff;
          out[28] = (h >> 8) & 0xff;
          out[29] = (h >> 16) & 0xff;
          dv.setUint32(4, 40, true);
        })
      ),
      makeCtx("webp")
    );
    expect(extended.width).toBe(500);
    expect(extended.height).toBe(400);
  });

  it("TIFF 读取首个 IFD 的 ImageWidth / ImageLength", () => {
    const doc = parseImage(toBuf(tiffLe(77, 55)), makeCtx("tiff"));
    expect(doc.format).toBe("tiff");
    expect(doc.mime).toBe("image/tiff");
    expect(doc.width).toBe(77);
    expect(doc.height).toBe(55);
  });

  it("SVG 尺寸：显式 px / 单位换算 / viewBox 回退 / 默认值", () => {
    const caseOf = (svg: string): [number, number] => {
      const doc = parseImage(toBuf(new TextEncoder().encode(svg)), makeCtx("svg"));
      expect(doc.format).toBe("svg");
      expect(doc.mime).toBe("image/svg+xml");
      return [doc.width, doc.height];
    };
    expect(caseOf('<svg width="120" height="60"></svg>')).toEqual([120, 60]);
    expect(caseOf('<svg width="2in" height="1in"></svg>')).toEqual([192, 96]);
    expect(caseOf('<svg width="10mm" height="10mm"></svg>')).toEqual([38, 38]);
    expect(caseOf('<svg viewBox="0 0 64 32"></svg>')).toEqual([64, 32]);
    expect(caseOf('<svg width="80" viewBox="0 0 64 32"></svg>')).toEqual([80, 32]);
    expect(caseOf("<svg></svg>")).toEqual([300, 150]);
  });

  it("SVG 缺少 <svg> 标签抛 CORRUPT", () => {
    expectError(() => parseImage(toBuf(new TextEncoder().encode("<html><svgx></svgx></html>")), makeCtx("svg")), "CORRUPT");
  });

  it("ICO 取首个目录项尺寸，0 表示 256", () => {
    const small = parseImage(toBuf(icoHeader(32, 32)), makeCtx("ico"));
    expect(small.format).toBe("ico");
    expect(small.mime).toBe("image/x-icon");
    expect(small.width).toBe(32);
    expect(small.height).toBe(32);

    const big = parseImage(toBuf(icoHeader(0, 0, 2)), makeCtx("cur"));
    expect(big.format).toBe("cur");
    expect(big.width).toBe(256);
    expect(big.height).toBe(256);
  });

  it("AVIF 扫描 ispe box 读取尺寸", () => {
    const doc = parseImage(toBuf(avif(96, 64)), makeCtx("avif"));
    expect(doc.format).toBe("avif");
    expect(doc.mime).toBe("image/avif");
    expect(doc.width).toBe(96);
    expect(doc.height).toBe(64);
  });

  it("PSD 读取文件头尺寸（RGB 8 位）", () => {
    const out = new Uint8Array(26);
    out.set([0x38, 0x42, 0x50, 0x53], 0);
    const dv = new DataView(out.buffer);
    dv.setUint16(4, 1);
    dv.setUint16(12, 3);
    dv.setUint32(14, 48);
    dv.setUint32(18, 64);
    dv.setUint16(22, 8);
    dv.setUint16(24, 3);
    const doc = parseImage(toBuf(out), makeCtx("psd"));
    expect(doc.format).toBe("psd");
    expect(doc.mime).toBe("image/vnd.adobe.photoshop");
    expect(doc.width).toBe(64);
    expect(doc.height).toBe(48);
    expect(detectImage(toBuf(out))).toBe(100);
  });

  it("PSD 头部不合法抛 CORRUPT", () => {
    const bad = new Uint8Array(26);
    bad.set([0x38, 0x42, 0x50, 0x53], 0);
    expectError(() => parseImage(toBuf(bad), makeCtx("psd")), "CORRUPT");
  });

  it("TGA 读取 18 字节文件头尺寸（按扩展名识别）", () => {
    const out = new Uint8Array(18);
    out[2] = 2;
    const dv = new DataView(out.buffer);
    dv.setUint16(12, 40, true);
    dv.setUint16(14, 30, true);
    out[16] = 24;
    out[17] = 0x20;
    const doc = parseImage(toBuf(out), makeCtx("tga"));
    expect(doc.format).toBe("tga");
    expect(doc.mime).toBe("image/x-tga");
    expect(doc.width).toBe(40);
    expect(doc.height).toBe(30);
    expect(detectImage(toBuf(out), { ext: "tga" })).toBe(1);
  });

  it("TGA 文件头不合法抛 CORRUPT", () => {
    expectError(() => parseImage(toBuf(new Uint8Array(20)), makeCtx("tga")), "CORRUPT");
  });

  it("EMF / WMF 经由 parseMetafile 获取尺寸", () => {
    const emf = parseImage(toBuf([1, 0, 0, 0, 0, 0, 0, 0]), makeCtx("emf"));
    expect(emf.format).toBe("emf");
    expect(emf.mime).toBe("image/x-emf");
    expect(emf.width).toBe(160);
    expect(emf.height).toBe(80);

    const wmf = parseImage(toBuf([2, 0, 0, 0, 0, 0, 0, 0]), makeCtx("wmf"));
    expect(wmf.format).toBe("wmf");
    expect(wmf.mime).toBe("image/x-wmf");
    expect(wmf.width).toBe(144);
    expect(wmf.height).toBe(72);
  });

  it("PICT 经由 parsePict 获取尺寸并向上取整", () => {
    const pict = parseImage(toBuf([3, 0, 0, 0, 0, 0, 0, 0]), makeCtx("pict"));
    expect(pict.format).toBe("pict");
    expect(pict.mime).toBe("image/x-pict");
    expect(pict.width).toBe(119);
    expect(pict.height).toBe(61);
  });

  it("图元文件解析失败抛 CORRUPT", () => {
    expectError(() => parseImage(toBuf([9, 0, 0, 0, 0, 0, 0, 0]), makeCtx("emf")), "CORRUPT");
    expectError(() => parseImage(toBuf([9, 0, 0, 0, 0, 0, 0, 0]), makeCtx("wmf")), "CORRUPT");
    expectError(() => parseImage(toBuf([9, 0, 0, 0, 0, 0, 0, 0]), makeCtx("pict")), "CORRUPT");
  });

  it("未知格式抛 UNSUPPORTED_FORMAT，过短数据抛 CORRUPT", () => {
    expectError(() => parseImage(toBuf([0x11, 0x22, 0x33, 0x44, 0x55]), makeCtx()), "UNSUPPORTED_FORMAT");
    expectError(() => parseImage(toBuf([0x89, 0x50]), makeCtx("png")), "CORRUPT");
  });

  it("PLUGIN_FORMATS 覆盖全部图片格式", () => {
    for (const f of ["png", "jpeg", "gif", "bmp", "webp", "svg", "ico", "cur", "tiff", "emf", "wmf", "pict", "avif", "psd", "tga"]) {
      expect(PLUGIN_FORMATS).toContain(f);
    }
  });
});
