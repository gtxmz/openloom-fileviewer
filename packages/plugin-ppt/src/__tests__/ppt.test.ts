import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, type ParseContext } from "@open-loom.com/fileviewer-core";
import { buildCfb } from "../../../../test-utils/cfb-writer";
import { buildZip } from "../../../../test-utils/zip-builder";
import { detectSlide, parseDeck } from "../parse";
import { pptInternals } from "../ppt/parse";
import type { SlideImage, SlideShape } from "../model";

function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  const out = new ArrayBuffer(u8.byteLength);
  new Uint8Array(out).set(u8);
  return out;
}

function createCtx(warnings: string[] = []): ParseContext {
  return {
    limits: DEFAULT_LIMITS,
    warn: code => warnings.push(code),
    progress: () => {},
    isAborted: () => false,
    throwIfAborted: () => {}
  };
}

const PNG_1X1 = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="),
  c => c.charCodeAt(0)
);

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function le(size: number, write: (dv: DataView) => void): Uint8Array {
  const b = new Uint8Array(size);
  write(new DataView(b.buffer));
  return b;
}

const i16 = (v: number): Uint8Array => le(2, dv => dv.setInt16(0, v, true));
const u16b = (v: number): Uint8Array => le(2, dv => dv.setUint16(0, v, true));
const i32b = (v: number): Uint8Array => le(4, dv => dv.setInt32(0, v, true));
const u32b = (v: number): Uint8Array => le(4, dv => dv.setUint32(0, v, true));

function utf16le(s: string): Uint8Array {
  return le(s.length * 2, dv => {
    for (let i = 0; i < s.length; i++) dv.setUint16(i * 2, s.charCodeAt(i), true);
  });
}

/** PPT 记录：verInst = (inst << 4) | ver，type u16，len u32，随后为负载 */
function rec(type: number, body: Uint8Array, opts: { ver?: number; inst?: number } = {}): Uint8Array {
  const out = new Uint8Array(8 + body.length);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, (((opts.inst ?? 0) << 4) | (opts.ver ?? 0)) & 0xffff, true);
  dv.setUint16(2, type, true);
  dv.setUint32(4, body.length, true);
  out.set(body, 8);
  return out;
}

function prop(opid: number, value: number): Uint8Array {
  return le(6, dv => {
    dv.setUint16(0, opid, true);
    dv.setUint32(2, value, true);
  });
}

/** FontEntityAtom(4023)：UTF-16LE 字体名 + 0 结尾 */
function fontEntity(name: string): Uint8Array {
  return rec(4023, concat(utf16le(name), u16b(0)));
}

interface ShapeSpec {
  spid: number;
  /** ClientAnchor 的单位为 1/576 英寸（1px = 1/96 英寸 → 除以 6） */
  anchor: [number, number, number, number];
  props?: [number, number][];
  /** OfficeArtFSP flags（flipH=0x40、flipV=0x80、HASSHAPETYPE 自动附加） */
  flags?: number;
  /** MSOSPT 形状类型（写入 FSP，自动附带 HASSHAPETYPE 标志） */
  shapeType?: number;
  text?: { type: number; raw: string; extra?: Uint8Array[] };
  /** 仅含 OutlineTextRefAtom(3998) 的文本框，引用 SlideListWithText 中的大纲文本 */
  textRef?: number;
}

function makeSlide(shapes: ShapeSpec[], opts: { hidden?: boolean } = {}): Uint8Array {
  const sps = shapes.map(spec => {
    const fspParts: Uint8Array[] = [u32b(spec.spid)];
    if (spec.flags !== undefined || spec.shapeType !== undefined) {
      let flags = spec.flags ?? 0;
      if (spec.shapeType !== undefined) flags |= 0x800;
      fspParts.push(u32b(flags));
      if (spec.shapeType !== undefined) fspParts.push(u16b(spec.shapeType));
    }
    const parts: Uint8Array[] = [rec(0xf00a, concat(...fspParts))];
    if (spec.props && spec.props.length > 0) {
      parts.push(rec(0xf00b, concat(...spec.props.map(([o, v]) => prop(o, v))), { inst: spec.props.length }));
    }
    const [top, left, right, bottom] = spec.anchor;
    parts.push(rec(0xf010, concat(i16(top), i16(left), i16(right), i16(bottom))));
    if (spec.text) {
      parts.push(
        rec(
          0xf00d,
          concat(
            rec(3999, u32b(spec.text.type)),
            rec(4000, utf16le(spec.text.raw)),
            ...(spec.text.extra ?? [])
          ),
          { ver: 0xf }
        )
      );
    }
    if (spec.textRef !== undefined) {
      parts.push(rec(0xf00d, rec(3998, u32b(spec.textRef)), { ver: 0xf }));
    }
    return rec(0xf004, concat(...parts), { ver: 0xf });
  });
  const spgr = rec(0xf003, concat(...sps), { ver: 0xf });
  const ppdrawing = rec(1036, spgr, { ver: 0xf });
  const parts: Uint8Array[] = [ppdrawing];
  if (opts.hidden) {
    // SSSlideInfoAtom(1017)：16 字节负载，offset 10 处的 effectTransitionFlags 置 HIDDEN_BIT(1 << 2)
    const info = new Uint8Array(16);
    new DataView(info.buffer).setUint16(10, 1 << 2, true);
    parts.push(rec(1017, info));
  }
  return rec(1006, concat(...parts), { ver: 0xf });
}

/** 16 字节 UID 前缀 + 图片负载 */
function makeBlip(type: number, payload?: Uint8Array): Uint8Array {
  const data = new Uint8Array(16 + (payload?.length ?? 0));
  if (payload) data.set(payload, 16);
  return rec(type, data);
}

/** 构造最小 EMF：EMR_HEADER(88) + EMR_EOF(20) = 108 字节（" EMF" 签名位于偏移 40，nBytes 位于偏移 48） */
function makeEmf(width = 100, height = 80): Uint8Array {
  const total = 108;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 1, true); // iType = EMR_HEADER
  dv.setUint32(4, 88, true); // nSize
  dv.setInt32(16, width - 1, true); // rclBounds.right
  dv.setInt32(20, height - 1, true); // rclBounds.bottom
  dv.setInt32(32, width * 10, true); // rclFrame.right（0.01mm 近似）
  dv.setInt32(36, height * 10, true); // rclFrame.bottom
  out.set([0x20, 0x45, 0x4d, 0x46], 40); // dSignature " EMF"
  dv.setUint32(44, 0x00010000, true); // nVersion
  dv.setUint32(48, total, true); // nBytes
  dv.setUint32(52, 1, true); // nRecords
  dv.setUint16(56, 1, true); // nHandles
  dv.setInt32(72, width, true); // szlDevice.cx（像素）
  dv.setInt32(76, height, true); // szlDevice.cy（像素）
  dv.setInt32(80, width * 264, true); // szlMillimeters.cx
  dv.setInt32(84, height * 264, true); // szlMillimeters.cy
  dv.setUint32(88, 14, true); // EMR_EOF iType
  dv.setUint32(92, 20, true); // EMR_EOF nSize
  return out;
}

/** 构造最小 WMF：22 字节 placeable 头 + 18 字节标准头 + 6 字节 META_EOF = 46 字节 */
function makeWmf(width = 100, height = 80): Uint8Array {
  const total = 46;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x9ac6cdd7, true); // placeable key（LE 字节 D7 CD C6 9A）
  dv.setUint16(4, 0, true); // hmf
  dv.setInt16(6, 0, true); // bbox.left
  dv.setInt16(8, 0, true); // bbox.top
  dv.setInt16(10, width, true); // bbox.right
  dv.setInt16(12, height, true); // bbox.bottom
  dv.setUint16(14, 1440, true); // inch
  dv.setUint32(16, 0, true); // reserved
  let checksum = 0;
  for (let i = 0; i < 10; i++) checksum ^= dv.getUint16(i * 2, true);
  dv.setUint16(20, checksum & 0xffff, true); // checksum：前 10 个 word 异或
  // 标准 WMF 头（18 字节）
  dv.setUint16(22, 1, true); // type = memory
  dv.setUint16(24, 9, true); // headersize（word 数）
  dv.setUint16(26, 0x0300, true); // version
  dv.setUint32(28, total / 2, true); // size（总大小，word 数）
  dv.setUint16(32, 0, true); // numObjects
  dv.setUint16(34, 3, true); // maxRecord（word 数）
  dv.setUint16(36, 0, true); // numParams
  dv.setUint32(40, 3, true); // META_EOF：rdSize（word 数）
  dv.setUint16(44, 0, true); // META_EOF：rdFunction
  return out;
}

/** 构造 1x1 24 位裸 DIB（BITMAPINFOHEADER + 像素） */
function makeDib(): Uint8Array {
  const out = new Uint8Array(44);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 40, true); // biSize
  dv.setInt32(4, 1, true); // biWidth
  dv.setInt32(8, 1, true); // biHeight
  dv.setUint16(12, 1, true); // biPlanes
  dv.setUint16(14, 24, true); // biBitCount
  dv.setUint32(16, 0, true); // biCompression = BI_RGB
  dv.setUint32(20, 4, true); // biSizeImage
  out.set([0x00, 0x00, 0xff, 0x00], 40); // 像素（1x1 24bit 行对齐 4 字节）
  return out;
}

/** 最小 TIFF 魔数头（II*\0 + 首个 IFD 偏移） */
const TIFF_MIN = Uint8Array.from([0x49, 0x49, 0x2a, 0x00, 8, 0x00, 0x00, 0x00]);

/** 构造最小 PICT v2：512 字节文件头（偏移 2..9 为 frame 矩形，偏移 10 为 VersionOp 0x0011 + 0x02FF）+ 8 字节数据 */
function makePict(width = 100, height = 80): Uint8Array {
  const out = new Uint8Array(520);
  const dv = new DataView(out.buffer);
  dv.setInt16(2, 0, false); // frame.top
  dv.setInt16(4, 0, false); // frame.left
  dv.setInt16(6, height, false); // frame.bottom
  dv.setInt16(8, width, false); // frame.right
  out.set([0x00, 0x11, 0x02, 0xff], 10); // VersionOp 0x0011 + 0x02FF
  out.set([0x0c, 0x00], 14); // HeaderOp
  return out;
}

interface StreamSpec {
  slides: Uint8Array[];
  /** SlideListWithText 中 SlidePersistAtom 的顺序（默认 1..n） */
  order?: number[];
  size?: [number, number];
  blips?: Uint8Array[];
  /** 追加到 Document(1000) 容器内的文档级记录（FontCollection / ColorSchemeAtom / TxMasterStyleAtom 等） */
  docExtras?: Uint8Array[];
  /** SlideListWithText 中的大纲文本（按 persistId 归属） */
  outline?: { persistId: number; textType: number; raw: string }[];
}

function makePptStream(spec: StreamSpec): Uint8Array {
  const [cx, cy] = spec.size ?? [4320, 3240];
  const docRec = rec(
    1000,
    concat(rec(1001, concat(u32b(cx), u32b(cy), new Uint8Array(16))), ...(spec.docExtras ?? [])),
    { ver: 0xf }
  );
  const order = spec.order ?? spec.slides.map((_, i) => i + 1);
  const outlineByPid = new Map<number, { textType: number; raw: string }>();
  for (const o of spec.outline ?? []) outlineByPid.set(o.persistId, { textType: o.textType, raw: o.raw });
  const slwtBody = concat(
    ...order.map(id => {
      const ot = outlineByPid.get(id);
      if (!ot) return rec(1011, u32b(id));
      return concat(rec(1011, u32b(id)), rec(3999, u32b(ot.textType)), rec(4000, utf16le(ot.raw)));
    })
  );
  const slwtRec = rec(4080, slwtBody, { inst: 0, ver: 0xf });
  const pdLen = 8 + spec.slides.length * 4;
  let offset = docRec.length + pdLen + slwtRec.length;
  const offsets: number[] = [];
  for (const s of spec.slides) {
    offsets.push(offset);
    offset += s.length;
  }
  const pdRec = rec(6001, concat(...offsets.map(off => u32b(off))), { inst: 0, ver: 0 });
  return concat(docRec, pdRec, slwtRec, ...spec.slides, ...(spec.blips ?? []));
}

function makePptCfb(spec: StreamSpec, extras: { name: string; data: Uint8Array }[] = []): Uint8Array {
  return buildCfb([{ name: "PowerPoint Document", data: makePptStream(spec) }, ...extras]);
}

function errCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return (e as { code?: string }).code;
  }
  return undefined;
}

const FILL_BLUE = 0x00ff6d1a; // R=1A G=6D B=FF → #1A6DFF

function mainStream(): StreamSpec {
  return {
    slides: [
      makeSlide([
        {
          spid: 2,
          anchor: [180, 360, 3960, 480],
          text: { type: 0, raw: "标题\r正文" }
        },
        {
          spid: 3,
          anchor: [600, 120, 1320, 720],
          props: [
            [0x01bb, 1], // fFilled
            [0x0181, FILL_BLUE], // fillColor
            [0x01c0, 0x000000], // lineColor 黑
            [0x01cb, 19050], // lineWidth → 2px
            [0x0004, 90 * 65536] // rotation 90°
          ]
        },
        {
          spid: 4,
          anchor: [30, 60, 360, 360],
          props: [[0x0104, 1]] // pib = 1
        }
      ])
    ],
    blips: [makeBlip(0xf01e, PNG_1X1)]
  };
}

describe("ppt 二进制解析", () => {
  it("detectSlide 识别 OLE2 中的 PowerPoint Document 流", () => {
    const cfb = makePptCfb(mainStream());
    expect(detectSlide(toArrayBuffer(cfb))).toBe(100);
    // 含 PowerPoint Document 但不是 zip 演示文稿 → 0
    expect(detectSlide(toArrayBuffer(buildZip({ "readme.txt": "x" })))).toBe(0);
    // 任意字节 → 0
    expect(detectSlide(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer)).toBe(0);
  });

  it("解析 SSSlideInfoAtom 隐藏位为 SlidePage.hidden，普通页不带 hidden 字段", () => {
    const cfb = makePptCfb({
      slides: [
        makeSlide([{ spid: 2, anchor: [60, 60, 600, 180], text: { type: 0, raw: "可见页" } }]),
        makeSlide([{ spid: 2, anchor: [60, 60, 600, 180], text: { type: 0, raw: "隐藏页" } }], { hidden: true }),
        makeSlide([{ spid: 2, anchor: [60, 60, 600, 180], text: { type: 0, raw: "可见页 3" } }])
      ]
    });
    const doc = parseDeck(toArrayBuffer(cfb), createCtx());
    expect(doc.pages).toHaveLength(3);
    expect(doc.pages[0].hidden).toBeUndefined();
    expect(doc.pages[1].hidden).toBe(true);
    expect(doc.pages[2].hidden).toBeUndefined();
    expect(JSON.parse(JSON.stringify(doc.pages[1])).hidden).toBe(true);
  });

  it("解析幻灯片尺寸、文本框、填充/线条/旋转形状与图片", () => {
    const cfb = makePptCfb(mainStream());
    const warnings: string[] = [];
    const doc = parseDeck(toArrayBuffer(cfb), createCtx(warnings));

    expect(doc.format).toBe("ppt");
    expect(doc.width).toBe(720);
    expect(doc.height).toBe(540);
    expect(doc.pages).toHaveLength(1);
    const page = doc.pages[0];
    expect(page.width).toBe(720);
    expect(page.height).toBe(540);
    expect(page.background).toBe("#FFFFFF");
    expect(page.elements).toHaveLength(3);

    // 1) 标题文本框（textType=0 → 32pt 粗体居中）
    const title = page.elements[0] as SlideShape;
    expect(title.kind).toBe("shape");
    expect(title.id).toBe("sp2");
    expect(title.preset).toBe("rect");
    expect(title.x).toBeCloseTo(60, 5);
    expect(title.y).toBeCloseTo(30, 5);
    expect(title.w).toBeCloseTo(600, 5);
    expect(title.h).toBeCloseTo(50, 5);
    expect(title.fill).toBeUndefined();
    expect(title.line).toBeUndefined();
    expect(title.text?.anchor).toBe("top");
    expect(title.text?.wrap).toBe(true);
    expect(title.text?.defaultSizePt).toBe(32);
    expect(title.text?.paragraphs).toHaveLength(2);
    const p0 = title.text!.paragraphs[0];
    expect(p0.runs[0]).toMatchObject({ text: "标题", sizePt: 32, bold: true, color: "#000000" });
    expect(p0.align).toBe("center");
    const p1 = title.text!.paragraphs[1];
    // 同一文本框共享一个 textType：第二段同样是标题样式（32pt 粗体居中）
    expect(p1.runs[0]).toMatchObject({ text: "正文", sizePt: 32, bold: true, color: "#000000" });
    expect(p1.align).toBe("center");

    // 2) 填充 + 描边 + 旋转形状
    const rect = page.elements[1] as SlideShape;
    expect(rect.kind).toBe("shape");
    expect(rect.id).toBe("sp3");
    expect(rect.x).toBeCloseTo(20, 5);
    expect(rect.y).toBeCloseTo(100, 5);
    expect(rect.w).toBeCloseTo(200, 5);
    expect(rect.h).toBeCloseTo(20, 5);
    expect(rect.fill).toBe("#1A6DFF");
    expect(rect.line).toEqual({ color: "#000000", widthPx: 2 });
    expect(rect.rotation).toBeCloseTo(90, 5);

    // 3) 图片（BLIP 索引从 1 开始）
    const img = page.elements[2] as SlideImage;
    expect(img.kind).toBe("image");
    expect(img.id).toBe("sp4");
    expect(img.x).toBeCloseTo(10, 5);
    expect(img.y).toBeCloseTo(5, 5);
    expect(img.w).toBeCloseTo(50, 5);
    expect(img.h).toBeCloseTo(55, 5);
    expect(img.asset).toBe("img0");
    const asset = doc.assets.img0;
    expect(asset.mime).toBe("image/png");
    expect(Array.from(asset.data!)).toEqual(Array.from(PNG_1X1));
    expect(warnings).toHaveLength(0);
  });

  it("按 SlidePersistAtom 顺序排列多页幻灯片", () => {
    const slideA = makeSlide([{ spid: 2, anchor: [0, 0, 600, 600], text: { type: 4, raw: "第一张" } }]);
    const slideB = makeSlide([{ spid: 2, anchor: [0, 0, 600, 600], text: { type: 4, raw: "第二张" } }]);
    // 持久目录 [A, B]，但 SlideListWithText 指定顺序 [2, 1]
    const stream = makePptStream({ slides: [slideA, slideB], order: [2, 1], size: [6000, 4000] });
    const doc = parseDeck(toArrayBuffer(buildCfb([{ name: "PowerPoint Document", data: stream }])), createCtx());

    expect(doc.width).toBe(1000);
    expect(doc.height).toBe(4000 / 6);
    expect(doc.pages).toHaveLength(2);
    const texts = doc.pages.map(p => (p.elements[0] as SlideShape).text?.paragraphs[0].runs[0].text);
    expect(texts).toEqual(["第二张", "第一张"]);
  });

  it("EMF/WMF/PICT 解析为可渲染图片资源（PICT 为 image/x-pict）", () => {
    const emf = makeEmf();
    const wmf = makeWmf();
    const pict = makePict();
    const stream: StreamSpec = {
      slides: [
        makeSlide([
          { spid: 2, anchor: [0, 0, 600, 600], props: [[0x0104, 1]] },
          { spid: 3, anchor: [0, 0, 600, 600], props: [[0x0104, 2]] },
          { spid: 4, anchor: [0, 0, 600, 600], props: [[0x0104, 3]] },
          { spid: 5, anchor: [0, 0, 600, 600], props: [[0x0104, 4]] }
        ])
      ],
      blips: [makeBlip(0xf01e, PNG_1X1), makeBlip(0xf01a, emf), makeBlip(0xf01b, wmf), makeBlip(0xf01c, pict)]
    };
    const warnings: string[] = [];
    const doc = parseDeck(toArrayBuffer(makePptCfb(stream)), createCtx(warnings));
    const page = doc.pages[0];
    expect(page.elements).toHaveLength(4);
    expect(page.elements[0].kind).toBe("image");
    const emfImg = page.elements[1] as SlideImage;
    expect(emfImg.kind).toBe("image");
    expect(doc.assets[emfImg.asset].mime).toBe("image/x-emf");
    expect(Array.from(doc.assets[emfImg.asset].data!)).toEqual(Array.from(emf));
    const wmfImg = page.elements[2] as SlideImage;
    expect(wmfImg.kind).toBe("image");
    expect(doc.assets[wmfImg.asset].mime).toBe("image/x-wmf");
    expect(Array.from(doc.assets[wmfImg.asset].data!)).toEqual(Array.from(wmf));
    const pictImg = page.elements[3] as SlideImage;
    expect(pictImg.kind).toBe("image");
    expect(pictImg.x).toBe(0);
    expect(pictImg.w).toBe(100);
    expect(doc.assets[pictImg.asset].mime).toBe("image/x-pict");
    expect(Array.from(doc.assets[pictImg.asset].data!)).toEqual(Array.from(pict));
    expect(warnings).toHaveLength(0);
    expect(warnings).not.toContain("ppt.image");
  });

  it("PICT 负载带 tag 或 34 字节 metafileHeader 前缀时仍从 512 字节文件头起点切片", () => {
    const pict = makePict();
    // 1 字节 tag + 34 字节 OfficeArtMetafileHeader + PICT 字节
    const prefixed = concat(Uint8Array.of(0xff), new Uint8Array(34), pict);
    const stream: StreamSpec = {
      slides: [makeSlide([{ spid: 2, anchor: [0, 0, 600, 600], props: [[0x0104, 1]] }])],
      blips: [makeBlip(0xf01c, prefixed)]
    };
    const warnings: string[] = [];
    const doc = parseDeck(toArrayBuffer(makePptCfb(stream)), createCtx(warnings));
    const img = doc.pages[0].elements[0] as SlideImage;
    expect(img.kind).toBe("image");
    expect(doc.assets[img.asset].mime).toBe("image/x-pict");
    expect(Array.from(doc.assets[img.asset].data!)).toEqual(Array.from(pict));
    expect(warnings).toHaveLength(0);
  });

  it("EMF 负载带 tag 或 34 字节 metafileHeader 前缀时按 nBytes 截取完整 EMF；DIB/TIFF 入 assets", () => {
    const emf = makeEmf();
    const dib = makeDib();
    // 模拟 OfficeArtBlipEMF：1 字节 tag + 34 字节 OfficeArtMetafileHeader + 原始 EMF 字节
    const prefixedEmf = concat(Uint8Array.of(0xff), new Uint8Array(34), emf);
    const stream: StreamSpec = {
      slides: [
        makeSlide([
          { spid: 2, anchor: [0, 0, 600, 600], props: [[0x0104, 1]] },
          { spid: 3, anchor: [0, 0, 600, 600], props: [[0x0104, 2]] },
          { spid: 4, anchor: [0, 0, 600, 600], props: [[0x0104, 3]] }
        ])
      ],
      blips: [makeBlip(0xf01a, prefixedEmf), makeBlip(0xf01f, dib), makeBlip(0xf029, TIFF_MIN)]
    };
    const warnings: string[] = [];
    const doc = parseDeck(toArrayBuffer(makePptCfb(stream)), createCtx(warnings));
    const els = doc.pages[0].elements;
    expect(els).toHaveLength(3);
    const emfImg = els[0] as SlideImage;
    expect(emfImg.kind).toBe("image");
    expect(doc.assets[emfImg.asset].mime).toBe("image/x-emf");
    // nBytes 有效：截断回 108 字节的完整 EMF，去除前缀
    expect(Array.from(doc.assets[emfImg.asset].data!)).toEqual(Array.from(emf));
    // 裸 DIB 包装 14 字节 BMP 文件头后以 image/bmp 存储
    const dibImg = els[1] as SlideImage;
    expect(dibImg.kind).toBe("image");
    expect(doc.assets[dibImg.asset].mime).toBe("image/bmp");
    const bmp = doc.assets[dibImg.asset].data!;
    expect(bmp[0]).toBe(0x42);
    expect(bmp[1]).toBe(0x4d);
    expect(bmp.length).toBe(14 + dib.length);
    // TIFF 以 image/tiff 存储（渲染侧 decodeTiff 解码）
    const tiffImg = els[2] as SlideImage;
    expect(tiffImg.kind).toBe("image");
    expect(doc.assets[tiffImg.asset].mime).toBe("image/tiff");
    expect(warnings).toHaveLength(0);
  });

  it("损坏或未知格式的图片（含损坏 PICT）降级为占位并告警一次", () => {
    const stream: StreamSpec = {
      slides: [
        makeSlide([
          { spid: 2, anchor: [0, 0, 600, 600], props: [[0x0104, 1]] },
          { spid: 3, anchor: [0, 0, 600, 600], props: [[0x0104, 2]] }
        ])
      ],
      // 1：无负载 PNG；2：损坏 PICT（无 PICT v2 头标记）
      blips: [makeBlip(0xf01e), makeBlip(0xf01c, Uint8Array.from([1, 2, 3, 4]))]
    };
    const warnings: string[] = [];
    const doc = parseDeck(toArrayBuffer(makePptCfb(stream)), createCtx(warnings));
    const els = doc.pages[0].elements;
    expect(els).toHaveLength(2);
    expect(els[0].kind).toBe("placeholder");
    expect(els[1].kind).toBe("placeholder");
    expect((els[0] as { label: string }).label).toBe("[图片暂不支持预览]");
    expect((els[1] as { label: string }).label).toBe("[图片暂不支持预览]");
    expect(warnings.filter(w => w === "slide.image")).toHaveLength(1);
    expect(warnings).not.toContain("ppt.image");
  });

  it("空形状（无文本无填充无线条）不产生元素", () => {
    const stream: StreamSpec = {
      slides: [makeSlide([{ spid: 2, anchor: [0, 0, 600, 600] }])]
    };
    const doc = parseDeck(toArrayBuffer(makePptCfb(stream)), createCtx());
    expect(doc.pages[0].elements).toHaveLength(0);
  });

  it("解析 StyleTextPropAtom / FontCollection / ColorScheme / TxMasterStyle 文字样式", () => {
    // 段落区：段1 "红字粗体\r"（5 字符，居中）；段2 "第二段"+结尾（4 字符，右对齐、项目符号、行距/间距/缩进）
    const para1 = concat(i32b(5), i16(0), u32b(0x0800), u16b(1));
    const para2 = concat(
      i32b(4),
      i16(0),
      u32b(0x7d81),
      u16b(1), // paraFlags：bullet
      u16b(0x2022), // bulletChar "•"
      u16b(2), // align right
      u16b(1500), // lineSpacing 1.5 倍
      u16b(160), // spaceBefore 20pt
      u16b(80), // spaceAfter 10pt
      u16b(120), // textOffset 20px
      i16(-60) // bulletOffset -10px
    );
    // 字符区：seg1 "红字"（粗体 24pt Arial 红色）；seg2 "粗体"（斜体/下划线/删除线/阴影/浮雕，其余继承母版）；seg3 其余（继承母版）
    const char1 = concat(i32b(2), u32b(0x70001), u16b(1), u16b(1), u16b(2400), u32b(0x000000ff));
    const char2 = concat(i32b(2), u32b(0xfffe), u16b(0x0316));
    const char3 = concat(i32b(5), u32b(0));
    const styleAtom = rec(4001, concat(para1, para2, char1, char2, char3));

    const scheme = new Uint8Array(32);
    new DataView(scheme.buffer).setUint32(4, 0x00332211, true); // index1 → #112233
    const docExtras = [
      rec(2005, concat(fontEntity("Calibri"), fontEntity("Arial")), { ver: 0xf }),
      rec(2032, scheme),
      // body 文本母版：1 级，段落居中，字符粗体 20pt
      rec(4003, concat(u16b(1), u32b(0x0800), u16b(1), u32b(0x20001), u16b(1), u16b(2000)), { inst: 4 })
    ];
    const stream: StreamSpec = {
      slides: [
        makeSlide([
          { spid: 2, anchor: [0, 0, 600, 600], text: { type: 4, raw: "红字粗体\r第二段", extra: [styleAtom] } }
        ])
      ],
      docExtras
    };
    const warnings: string[] = [];
    const doc = parseDeck(toArrayBuffer(makePptCfb(stream)), createCtx(warnings));
    const shape = doc.pages[0].elements[0] as SlideShape;
    const ps = shape.text!.paragraphs;
    expect(ps).toHaveLength(2);

    expect(ps[0].align).toBe("center");
    expect(ps[0].runs).toHaveLength(2);
    expect(ps[0].runs[0]).toMatchObject({ text: "红字", sizePt: 24, bold: true, font: "Arial", color: "#FF0000" });
    expect(ps[0].runs[1]).toMatchObject({
      text: "粗体",
      sizePt: 20,
      bold: true,
      italic: true,
      underline: true,
      strike: true,
      shadow: true,
      emboss: true,
      color: "#112233"
    });
    expect(ps[0].runs[1].font).toBeUndefined();

    expect(ps[1].align).toBe("right");
    expect(ps[1].bullet).toBe(true);
    expect(ps[1].bulletChar).toBe("•");
    expect(ps[1].lineSpacing).toBeCloseTo(1.5, 5);
    expect(ps[1].spaceBeforePt).toBeCloseTo(20, 5);
    expect(ps[1].spaceAfterPt).toBeCloseTo(10, 5);
    expect(ps[1].marginLeftPx).toBeCloseTo(20, 5);
    expect(ps[1].indentPx).toBeCloseTo(-10, 5);
    expect(ps[1].runs).toHaveLength(1);
    expect(ps[1].runs[0]).toMatchObject({ text: "第二段", sizePt: 20, bold: true, color: "#112233" });
    expect(warnings).toHaveLength(0);
  });

  it("解析形状类型、渐变、虚线、翻转与文本框锚点/换行/内边距", () => {
    const stream: StreamSpec = {
      slides: [
        makeSlide([
          {
            spid: 10,
            anchor: [0, 0, 600, 600],
            shapeType: 9, // hexagon
            props: [
              [0x01bb, 1],
              [0x0180, 3], // 线性渐变
              [0x0181, 0x00112233], // → #332211
              [0x0183, 0x00445566], // → #665544
              [0x018b, 5400000] // 90° → angleDeg 180
            ]
          },
          {
            spid: 11,
            anchor: [0, 0, 600, 600],
            shapeType: 3, // ellipse
            flags: 0x40, // flipH
            props: [
              [0x01c0, 0x000000ff], // 红
              [0x01cb, 9525], // 1px
              [0x01ce, 7] // dash
            ]
          },
          {
            spid: 12,
            anchor: [0, 0, 600, 600],
            flags: 0x80, // flipV
            text: { type: 4, raw: "样式框" },
            props: [
              [0x0087, 1], // anchor middle
              [0x0085, 2], // wrap none
              [0x0081, 95250], // 10px
              [0x0082, 38100], // 4px
              [0x0083, 114300], // 12px
              [0x0084, 28575] // 3px
            ]
          },
          {
            spid: 13,
            anchor: [0, 0, 600, 600],
            shapeType: 2, // roundRect
            props: [
              [0x01bb, 1],
              [0x0180, 4], // 径向渐变
              [0x0181, 0x000000ff]
            ]
          }
        ])
      ]
    };
    const warnings: string[] = [];
    const doc = parseDeck(toArrayBuffer(makePptCfb(stream)), createCtx(warnings));
    const els = doc.pages[0].elements as SlideShape[];
    expect(els).toHaveLength(4);

    const hex = els[0];
    expect(hex.preset).toBe("hexagon");
    expect(hex.gradient).toEqual({
      kind: "linear",
      stops: [
        { pos: 0, color: "#332211" },
        { pos: 1, color: "#665544" }
      ],
      angleDeg: 180,
      from: "#332211",
      to: "#665544"
    });
    expect(hex.fill).toBeUndefined();
    expect(hex.line).toBeUndefined();

    const ell = els[1];
    expect(ell.preset).toBe("ellipse");
    expect(ell.line).toEqual({ color: "#FF0000", widthPx: 1, dash: "dash" });
    expect(ell.fill).toBeUndefined();
    expect(ell.flipH).toBe(true);
    expect(ell.flipV).toBeUndefined();

    const box = els[2];
    expect(box.preset).toBe("rect");
    expect(box.flipV).toBe(true);
    expect(box.flipH).toBeUndefined();
    expect(box.text?.anchor).toBe("middle");
    expect(box.text?.wrap).toBe(false);
    expect(box.text?.insets).toEqual([10, 4, 12, 3]);
    expect(box.text?.paragraphs[0].runs[0].text).toBe("样式框");

    const round = els[3];
    expect(round.preset).toBe("roundRect");
    expect(round.gradient).toEqual({
      kind: "radial",
      stops: [
        { pos: 0, color: "#FF0000" },
        { pos: 1, color: "#FF0000" }
      ],
      angleDeg: 90,
      from: "#FF0000",
      to: "#FF0000"
    });
    expect(warnings).toHaveLength(0);
  });

  it("按 OfficeArtBStoreContainer（BSE）顺序枚举 BLIP，pib 为 1-based 索引", () => {
    const bseHeader = new Uint8Array(36);
    const bse = (blip: Uint8Array): Uint8Array => rec(0xf007, concat(bseHeader, blip), { ver: 2 });
    const bstore = rec(
      0xf001,
      concat(
        bse(makeBlip(0xf01c)), // 1：空负载 PICT（按损坏处理，占位并告警去重）
        bse(makeBlip(0xf01e, PNG_1X1)), // 2：PNG
        bse(makeBlip(0xf01e)) // 3：损坏/未知
      ),
      { ver: 0xf }
    );
    const stream: StreamSpec = {
      slides: [
        makeSlide([
          { spid: 2, anchor: [0, 0, 600, 600], props: [[0x0104, 1]] },
          { spid: 3, anchor: [0, 0, 600, 600], props: [[0x0104, 2]] },
          { spid: 4, anchor: [0, 0, 600, 600], props: [[0x0104, 3]] }
        ])
      ],
      // 顶层游离的 BLIP 不应干扰 BStore 的 pib 索引
      blips: [makeBlip(0xf01e, PNG_1X1), bstore]
    };
    const warnings: string[] = [];
    const doc = parseDeck(toArrayBuffer(makePptCfb(stream)), createCtx(warnings));
    const els = doc.pages[0].elements;
    expect(els).toHaveLength(3);
    expect(els[0].kind).toBe("placeholder");
    expect(els[1].kind).toBe("image");
    expect((els[1] as SlideImage).asset).toBe("img0");
    expect(doc.assets.img0.mime).toBe("image/png");
    expect(els[2].kind).toBe("placeholder");
    expect(warnings.filter(w => w === "slide.image")).toHaveLength(1);
    expect(warnings).not.toContain("ppt.image");
  });

  it("文本框经 OutlineTextRefAtom 引用 SlideListWithText 中的大纲文本", () => {
    const stream: StreamSpec = {
      slides: [makeSlide([{ spid: 2, anchor: [0, 0, 600, 600], textRef: 0 }])],
      outline: [{ persistId: 1, textType: 0, raw: "大纲标题" }]
    };
    const warnings: string[] = [];
    const doc = parseDeck(toArrayBuffer(makePptCfb(stream)), createCtx(warnings));
    const el = doc.pages[0].elements[0] as SlideShape;
    expect(el.kind).toBe("shape");
    expect(el.text?.paragraphs).toHaveLength(1);
    expect(el.text!.paragraphs[0].runs[0]).toMatchObject({
      text: "大纲标题",
      sizePt: 32,
      bold: true,
      color: "#000000"
    });
    expect(el.text!.paragraphs[0].align).toBe("center");
    expect(warnings).toHaveLength(0);
  });

  it("加密文件抛出 ENCRYPTED，缺少 PowerPoint Document 流抛出 UNSUPPORTED_FORMAT", () => {
    const cfb = makePptCfb(mainStream(), [
      { name: "EncryptedSummary", data: new Uint8Array(32) }
    ]);
    expect(errCode(() => parseDeck(toArrayBuffer(cfb), createCtx()))).toBe("ENCRYPTED");

    const encryptedInfo = makePptCfb(mainStream(), [{ name: "EncryptionInfo", data: new Uint8Array(8) }]);
    expect(errCode(() => parseDeck(toArrayBuffer(encryptedInfo), createCtx()))).toBe("ENCRYPTED");

    const word = buildCfb([{ name: "WordDocument", data: new Uint8Array(64) }]);
    expect(errCode(() => parseDeck(toArrayBuffer(word), createCtx()))).toBe("UNSUPPORTED_FORMAT");
  });

  it("parseFopt 支持直接属性表与带 4 字节标志头两种布局", () => {
    const table = concat(
      prop(0x01bb, 1),
      prop(0x0181, FILL_BLUE)
    );
    const direct = concat(table);
    const props1 = pptInternals.parseFopt(direct, {
      ver: 0,
      inst: 2,
      type: 0xf00b,
      dataStart: 0,
      dataEnd: direct.length
    });
    expect(props1.get(0x01bb)).toBe(1);
    expect(props1.get(0x0181)).toBe(FILL_BLUE);

    const withHeader = concat(new Uint8Array([0, 0, 0, 0]), table);
    const props2 = pptInternals.parseFopt(withHeader, {
      ver: 0,
      inst: 2,
      type: 0xf00b,
      dataStart: 0,
      dataEnd: withHeader.length
    });
    expect(props2.get(0x0181)).toBe(FILL_BLUE);
    // 长度不匹配时返回空表
    const bad = pptInternals.parseFopt(withHeader, {
      ver: 0,
      inst: 1,
      type: 0xf00b,
      dataStart: 0,
      dataEnd: withHeader.length
    });
    expect(bad.size).toBe(0);
  });
});
