import { describe, expect, it } from "vitest";
import { isEmf, isWmf, paintMetafile, parseMetafile, renderMetafileToCanvas } from "./index";
import type { MetafileInfo } from "./types";
import { sniffImageMime } from "../render/assets";

/** 小端字节写入器（测试构造样本用） */
class Bytes {
  private buf: number[] = [];
  get length(): number {
    return this.buf.length;
  }
  u8(v: number): this {
    this.buf.push(v & 0xff);
    return this;
  }
  u16(v: number): this {
    const u = v & 0xffff;
    this.buf.push(u & 0xff, (u >>> 8) & 0xff);
    return this;
  }
  i16(v: number): this {
    return this.u16(v & 0xffff);
  }
  u32(v: number): this {
    const u = v >>> 0;
    this.buf.push(u & 0xff, (u >>> 8) & 0xff, (u >>> 16) & 0xff, (u >>> 24) & 0xff);
    return this;
  }
  i32(v: number): this {
    return this.u32(v >>> 0);
  }
  f32(v: number): this {
    const dv = new DataView(new ArrayBuffer(4));
    dv.setFloat32(0, v, true);
    for (let i = 0; i < 4; i++) this.buf.push(dv.getUint8(i));
    return this;
  }
  raw(arr: ArrayLike<number>): this {
    for (let i = 0; i < arr.length; i++) this.buf.push(arr[i] & 0xff);
    return this;
  }
  utf16le(s: string): this {
    for (let i = 0; i < s.length; i++) this.u16(s.charCodeAt(i));
    return this;
  }
  bytes(): Uint8Array {
    return new Uint8Array(this.buf);
  }
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** 构造一条 EMF 记录：iType + nSize + 负载 */
function emfRecord(iType: number, body: Bytes): Uint8Array {
  const nSize = 8 + body.length;
  return new Bytes().u32(iType).u32(nSize).raw(body.bytes()).bytes();
}

/**
 * 最小 EMF 样本：
 * HEADER(200×100) + SETTEXTCOLOR + CREATEPEN(蓝,宽3) + SELECTOBJECT + CREATEBRUSHINDIRECT(绿) + SELECTOBJECT
 * + RECTANGLE + ELLIPSE + SAVEDC + RESTOREDC(-1) + EXTTEXTOUTW("你好AB") + 未知记录(9999) + SETROP2(忽略) + EOF
 */
function buildSampleEmf(): Uint8Array {
  const header = new Bytes();
  header.u32(1).u32(88); // iType=1, nSize=88
  header.i32(0).i32(0).i32(200).i32(100); // rclBounds @8
  header.i32(0).i32(0).i32(5291).i32(2646); // rclFrame @24（0.01mm，约 200×100px）
  header.u32(0x464d4520); // dSignature @40 " EMF"
  header.u32(0x00010000); // dVersion @44
  header.u32(0); // nBytes @48
  header.u32(0); // nRecords @52
  header.u16(0); // nHandles @56
  header.u16(0); // sReserved @58
  header.u32(0); // nDescription @60
  header.u32(0); // offDescription @64
  header.u32(0); // nPalEntries @68
  header.i32(1024).i32(768); // szlDevice @72
  header.i32(320).i32(240); // szlMillimeters @80
  expect(header.length).toBe(88);

  // EXTTEXTOUTW：固定头 36 字节 + EmrText 40 字节 = 76，文本从记录偏移 76 开始
  const exTextBody = new Bytes();
  exTextBody.i32(0).i32(0).i32(100).i32(60); // rclBounds（@8）
  exTextBody.u32(1); // iGraphicsMode（@24）
  exTextBody.f32(1).f32(1); // exScale / eyScale（@28/@32）
  exTextBody.i32(10).i32(50); // ptlReference.x/y（@36/@40）
  exTextBody.u32(4); // nChars（@44）
  exTextBody.u32(76); // offString（@48）
  exTextBody.u32(0); // fOptions（@52）
  exTextBody.i32(0).i32(0).i32(100).i32(60); // rcl（@56..72）
  exTextBody.u32(0); // offDx（@72）
  exTextBody.utf16le("你好AB");
  expect(exTextBody.length).toBe(76); // 文本前 68 字节 + 8 字节 UTF-16LE
  const exText = emfRecord(84, exTextBody);
  expect(exText.length).toBe(84);

  const parts: Uint8Array[] = [
    header.bytes(),
    emfRecord(24, new Bytes().u32(0x000000ff)), // SETTEXTCOLOR 红色
    emfRecord(38, new Bytes().u32(1).u32(0).i32(3).i32(0).u32(0x00ff0000)), // CREATEPEN ih=1 蓝色 宽3
    emfRecord(37, new Bytes().u32(1)), // SELECTOBJECT 1
    emfRecord(39, new Bytes().u32(2).u32(0).u32(0x0000ff00).u32(0)), // CREATEBRUSHINDIRECT ih=2 绿色
    emfRecord(37, new Bytes().u32(2)), // SELECTOBJECT 2
    emfRecord(43, new Bytes().i32(10).i32(10).i32(90).i32(60)), // RECTANGLE
    emfRecord(42, new Bytes().i32(100).i32(10).i32(190).i32(60)), // ELLIPSE
    emfRecord(33, new Bytes()), // SAVEDC
    emfRecord(34, new Bytes().i32(-1)), // RESTOREDC(-1)
    exText,
    emfRecord(9999, new Bytes().u32(0)), // 未识别记录 → unknownRecords+1
    emfRecord(20, new Bytes().u32(1)), // SETROP2：已知忽略，不计未知
    emfRecord(14, new Bytes().u32(0).u32(0).u32(20)) // EOF
  ];
  return concatBytes(parts);
}

/** 构造一条 WMF 记录：size(u32, 以 WORD 计) + function(u16) + 参数字节（偶数长度） */
function wmfRecord(fn: number, args: number[]): Uint8Array {
  const sizeWords = 3 + args.length / 2;
  return new Bytes().u32(sizeWords).u16(fn).raw(args).bytes();
}

/**
 * 最小 WMF 样本（带 placeable 头：bbox 1000×500、inch=1000 → 逻辑尺寸 96×48px）：
 * CREATEPENINDIRECT(红,宽2) + CREATEFONTINDIRECT(Arial,-12) + CREATEBRUSHINDIRECT(绿)
 * + SELECTOBJECT×3 + RECTANGLE + EXTTEXTOUT("Hi") + 未知记录(0x9999) + SETROP2(忽略) + META_EOF
 */
function buildSampleWmf(): Uint8Array {
  // placeable 头 22 字节
  const place = new Bytes();
  place.u32(0x9ac6cdd7); // key
  place.u16(0); // hmf
  place.i16(0).i16(0).i16(1000).i16(500); // bbox left/top/right/bottom
  place.u16(1000); // inch
  place.u32(0); // reserved
  place.u16(0); // checksum
  expect(place.length).toBe(22);

  // 标准头 18 字节
  const std = new Bytes();
  std.u16(1); // type = memory
  std.u16(9); // headerSize = 9 words
  std.u16(0x0300); // version
  std.u32(0); // size（解析不校验）
  std.u16(4); // numObjects
  std.u32(0); // maxRecord
  std.u16(0); // numParams
  expect(std.length).toBe(18);

  const w16 = (v: number): number[] => [v & 0xff, (v >>> 8) & 0xff];
  const w32 = (v: number): number[] => {
    const u = v >>> 0;
    return [u & 0xff, (u >>> 8) & 0xff, (u >>> 16) & 0xff, (u >>> 24) & 0xff];
  };

  // LOGFONT：height=-12, width=0, escapement=0, orientation=0, weight=400, 其余 0，面名 "Arial"
  const logfont = [
    ...w16(-12),
    ...w16(0),
    ...w16(0),
    ...w16(0),
    ...w16(400),
    0,
    0,
    0,
    0, // italic, underline, strikeOut, charset
    0,
    0,
    0,
    0, // outPrecision, clipPrecision, quality, pitchAndFamily
    ...[0x41, 0x72, 0x69, 0x61, 0x6c, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] // faceName[16]
  ];
  expect(logfont.length).toBe(34);

  const parts: Uint8Array[] = [
    place.bytes(),
    std.bytes(),
    // CREATEPENINDIRECT：style=0, width=2, y=0, color=0x000000FF（红）
    wmfRecord(0x02fa, [...w16(0), ...w16(2), ...w16(0), ...w32(0x000000ff)]),
    // CREATEFONTINDIRECT：LOGFONT 18 字节 + 面名
    wmfRecord(0x02fb, logfont),
    // CREATEBRUSHINDIRECT：style=0, color=0x0000FF00（绿）, hatch=0
    wmfRecord(0x02fc, [...w16(0), ...w32(0x0000ff00), ...w16(0)]),
    wmfRecord(0x012d, w16(0)), // SELECTOBJECT 0（pen）
    wmfRecord(0x012d, w16(1)), // SELECTOBJECT 1（font）
    wmfRecord(0x012d, w16(2)), // SELECTOBJECT 2（brush）
    // RECTANGLE：参数顺序 bottom, right, top, left
    wmfRecord(0x041b, [...w16(300), ...w16(800), ...w16(100), ...w16(100)]),
    // EXTTEXTOUT：y, x, count, options, 文本 "Hi"
    wmfRecord(0x0a32, [...w16(200), ...w16(120), ...w16(2), ...w16(0), 0x48, 0x69]),
    wmfRecord(0x9999, w16(0)), // 未识别记录 → unknownRecords+1
    wmfRecord(0x0104, w16(1)), // SETROP2：已知忽略
    wmfRecord(0x0000, []) // META_EOF
  ];
  return concatBytes(parts);
}

type Call = { name: string; args: unknown[] };

/** 记录调用的 mock CanvasRenderingContext2D（jsdom 下 canvas.getContext 不可用，自行构造对象） */
function recordingCtx(): { ctx: CanvasRenderingContext2D; calls: Call[] } {
  const calls: Call[] = [];
  const backing: Record<string, unknown> = {};
  const methods = new Set([
    "save",
    "restore",
    "beginPath",
    "moveTo",
    "lineTo",
    "bezierCurveTo",
    "quadraticCurveTo",
    "arc",
    "ellipse",
    "rect",
    "closePath",
    "fill",
    "stroke",
    "fillRect",
    "strokeRect",
    "fillText",
    "strokeText",
    "clip",
    "translate",
    "scale",
    "setLineDash",
    "drawImage"
  ]);
  const ctx = new Proxy(backing, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      if (methods.has(prop)) {
        const fn = (...args: unknown[]): void => {
          calls.push({ name: prop, args });
        };
        target[prop] = fn;
        return fn;
      }
      return undefined;
    },
    set(target, prop: string, value) {
      target[prop] = value;
      calls.push({ name: `set:${prop}`, args: [value] });
      return true;
    }
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}

function countCalls(calls: Call[], name: string): number {
  return calls.filter((c) => c.name === name).length;
}

describe("EMF 解析（parseMetafile）", () => {
  const bytes = buildSampleEmf();

  it("识别为 EMF 并解析尺寸、命令与未知记录计数", () => {
    expect(isEmf(bytes)).toBe(true);
    expect(isWmf(bytes)).toBe(false);
    const mf = parseMetafile(bytes);
    expect(mf).not.toBeNull();
    if (!mf) return;
    expect(mf.kind).toBe("emf");
    // rclFrame 0.01mm → 96dpi：5291/2540*96 ≈ 199.97、2646/2540*96 ≈ 100.01
    expect(mf.width).toBeCloseTo(200, 1);
    expect(mf.height).toBeCloseTo(100, 1);
    expect(mf.bounds).toEqual({ left: 0, top: 0, right: 200, bottom: 100 });
    expect(mf.unknownRecords).toBe(1);

    // 状态与对象命令
    expect(mf.commands).toContainEqual({ type: "setTextColor", color: 0x000000ff });
    expect(mf.commands).toContainEqual({ type: "createPen", index: 1, style: 0, width: 3, color: 0x00ff0000 });
    expect(mf.commands).toContainEqual({ type: "selectObject", index: 1 });
    expect(mf.commands).toContainEqual({ type: "createBrush", index: 2, style: 0, color: 0x0000ff00, hatch: 0 });
    expect(mf.commands).toContainEqual({ type: "selectObject", index: 2 });
    expect(mf.commands).toContainEqual({ type: "rectangle", left: 10, top: 10, right: 90, bottom: 60 });
    expect(mf.commands).toContainEqual({ type: "ellipse", left: 100, top: 10, right: 190, bottom: 60 });
    expect(mf.commands).toContainEqual({ type: "save" });
    expect(mf.commands).toContainEqual({ type: "restore", offset: -1 });

    // EXTTEXTOUTW：UTF-16LE 文本与参考点
    const text = mf.commands.find((c) => c.type === "text");
    expect(text).toEqual({ type: "text", x: 10, y: 50, text: "你好AB", options: 0 });
  });

  it("记录顺序保持原始顺序（矩形在椭圆之前、EOF 之后不再解析）", () => {
    const mf = parseMetafile(bytes);
    expect(mf).not.toBeNull();
    if (!mf) return;
    const types = mf.commands.map((c) => c.type);
    const rectIdx = types.indexOf("rectangle");
    const ellipseIdx = types.indexOf("ellipse");
    const textIdx = types.indexOf("text");
    expect(rectIdx).toBeGreaterThan(0);
    expect(ellipseIdx).toBeGreaterThan(rectIdx);
    expect(textIdx).toBeGreaterThan(ellipseIdx);
  });

  it("损坏或非图元数据返回 null", () => {
    expect(isEmf(new Uint8Array([1, 2, 3, 4]))).toBe(false);
    expect(parseMetafile(new Uint8Array([1, 2, 3, 4]))).toBeNull();
    expect(parseMetafile(new Uint8Array(0))).toBeNull();
    // 破坏 " EMF" 签名
    const bad = bytes.slice();
    bad[40] = 0;
    expect(isEmf(bad)).toBe(false);
    expect(parseMetafile(bad)).toBeNull();
  });
});

describe("WMF 解析（parseMetafile）", () => {
  const bytes = buildSampleWmf();

  it("识别为 WMF 并按 placeable inch 换算尺寸、解析对象与图形命令", () => {
    expect(isWmf(bytes)).toBe(true);
    expect(isEmf(bytes)).toBe(false);
    const mf = parseMetafile(bytes);
    expect(mf).not.toBeNull();
    if (!mf) return;
    expect(mf.kind).toBe("wmf");
    // bbox 1000×500、inch=1000 → 96×48 px（96dpi）
    expect(mf.width).toBe(96);
    expect(mf.height).toBe(48);
    expect(mf.unknownRecords).toBe(1);

    expect(mf.commands).toContainEqual({ type: "createPen", index: 0, style: 0, width: 2, color: 0x000000ff });
    expect(mf.commands).toContainEqual({
      type: "createFont",
      index: 1,
      height: -12,
      width: 0,
      escapement: 0,
      orientation: 0,
      weight: 400,
      italic: false,
      underline: false,
      strikeOut: false,
      charset: 0,
      faceName: "Arial"
    });
    expect(mf.commands).toContainEqual({ type: "createBrush", index: 2, style: 0, color: 0x0000ff00, hatch: 0 });
    expect(mf.commands).toContainEqual({ type: "selectObject", index: 0 });
    expect(mf.commands).toContainEqual({ type: "selectObject", index: 1 });
    expect(mf.commands).toContainEqual({ type: "selectObject", index: 2 });
    // 参数反序（bottom, right, top, left）
    expect(mf.commands).toContainEqual({ type: "rectangle", left: 100, top: 100, right: 800, bottom: 300 });
    expect(mf.commands).toContainEqual({ type: "text", x: 120, y: 200, text: "Hi", options: 0 });
  });

  it("损坏或非图元数据返回 null", () => {
    expect(parseMetafile(new Uint8Array([9, 9, 9, 9, 9, 9, 9, 9]))).toBeNull();
    // 只有 placeable 魔数、缺少标准头
    const truncated = buildSampleWmf().slice(0, 22);
    expect(isWmf(truncated)).toBe(true);
    expect(parseMetafile(truncated)).toBeNull();
  });
});

describe("paintMetafile（mock ctx）", () => {
  it("EMF：矩形/椭圆/文本均触发预期绘制调用且不破坏 ctx 栈", () => {
    const mf = parseMetafile(buildSampleEmf());
    expect(mf).not.toBeNull();
    if (!mf) return;
    const { ctx, calls } = recordingCtx();
    expect(() => paintMetafile(ctx, mf, 0, 0, mf.width, mf.height)).not.toThrow();

    // 矩形与椭圆：填充用绿色画刷 + 蓝色画笔描边
    const fills = calls.filter((c) => c.name === "fill");
    expect(fills.length).toBeGreaterThanOrEqual(2);
    expect(fills[0].args[0]).toBe("evenodd"); // 默认 ALTERNATE 填充模式
    const fillColors = calls.filter((c) => c.name === "set:fillStyle" && c.args[0] === "rgb(0, 255, 0)");
    expect(fillColors.length).toBeGreaterThanOrEqual(2);
    const strokeColors = calls.filter((c) => c.name === "set:strokeStyle" && c.args[0] === "rgb(0, 0, 255)");
    expect(strokeColors.length).toBeGreaterThanOrEqual(1);
    expect(calls.some((c) => c.name === "set:lineWidth" && (c.args[0] as number) > 2)).toBe(true);

    // 椭圆调用（ellipse 或 arc 路径至少其一被调用）
    expect(calls.some((c) => c.name === "ellipse" || c.name === "arc")).toBe(true);

    // 文本：红色（SETTEXTCOLOR 0x000000ff）、默认 Arial 12px、fillText("你好AB")
    const textCalls = calls.filter((c) => c.name === "fillText");
    expect(textCalls.length).toBe(1);
    expect(textCalls[0].args[0]).toBe("你好AB");
    expect(textCalls[0].args[1] as number).toBeCloseTo(10, 1);
    expect(textCalls[0].args[2] as number).toBeGreaterThan(50);
    const fonts = calls.filter((c) => c.name === "set:font");
    expect(fonts.length).toBe(1);
    const fontStr = String(fonts[0].args[0]);
    expect(fontStr).toContain("Arial");
    expect(fontStr).toContain("px");

    // 内部 save/restore 成对，不破坏外部状态栈
    expect(countCalls(calls, "save")).toBe(countCalls(calls, "restore"));
  });

  it("WMF：画笔/画刷/字体对象生效，文本以 OPAQUE 背景模式绘制", () => {
    const mf = parseMetafile(buildSampleWmf());
    expect(mf).not.toBeNull();
    if (!mf) return;
    const { ctx, calls } = recordingCtx();
    expect(() => paintMetafile(ctx, mf, 0, 0, mf.width, mf.height)).not.toThrow();

    // 矩形：红色画笔描边、绿色画刷填充
    expect(calls.some((c) => c.name === "set:strokeStyle" && c.args[0] === "rgb(255, 0, 0)")).toBe(true);
    expect(calls.some((c) => c.name === "set:fillStyle" && c.args[0] === "rgb(0, 255, 0)")).toBe(true);

    // 文本："Hi"，字体来自 CREATEFONTINDIRECT（Arial），且 bkMode=OPAQUE 时先填背景矩形
    const textCalls = calls.filter((c) => c.name === "fillText");
    expect(textCalls.length).toBe(1);
    expect(textCalls[0].args[0]).toBe("Hi");
    expect(textCalls[0].args[1] as number).toBeCloseTo(120 * (96 / 1000), 2);
    expect(calls.some((c) => c.name === "set:font" && String(c.args[0]).includes("Arial"))).toBe(true);
    expect(calls.some((c) => c.name === "set:fillStyle" && c.args[0] === "rgb(255, 255, 255)")).toBe(true);
    expect(countCalls(calls, "fillRect")).toBeGreaterThanOrEqual(1);
    // 背景填色发生在 fillText 之前
    const fillRectIdx = calls.findIndex((c) => c.name === "fillRect");
    const fillTextIdx = calls.findIndex((c) => c.name === "fillText");
    expect(fillRectIdx).toBeLessThan(fillTextIdx);

    expect(countCalls(calls, "save")).toBe(countCalls(calls, "restore"));
  });

  it("WMF：SETWINDOWEXT 负高度在默认 MM_TEXT 下按 bbox 窗口映射并翻转 Y 轴", () => {
    const w16 = (v: number): number[] => [v & 0xff, (v >>> 8) & 0xff];
    const w32 = (v: number): number[] => {
      const u = v >>> 0;
      return [u & 0xff, (u >>> 8) & 0xff, (u >>> 16) & 0xff, (u >>> 24) & 0xff];
    };
    const build = (withWindow: boolean): Uint8Array => {
      const place = new Bytes();
      // placeable bbox：left=-100、top=-50、right=100、bottom=150；inch=100 → 96dpi 下 192×192px
      place.u32(0x9ac6cdd7).u16(0).i16(-100).i16(-50).i16(100).i16(150).u16(100).u32(0).u16(0);
      const std = new Bytes();
      std.u16(1).u16(9).u16(0x0300).u32(0).u16(1).u32(0).u16(0);
      const parts: Uint8Array[] = [place.bytes(), std.bytes()];
      if (withWindow) {
        parts.push(wmfRecord(0x020b, [...w16(150), ...w16(-100)])); // SETWINDOWORG：y=150、x=-100
        parts.push(wmfRecord(0x020c, [...w16(-200), ...w16(200)])); // SETWINDOWEXT：cy=-200、cx=200（负高度翻转 Y 轴）
      }
      parts.push(wmfRecord(0x02fc, [...w16(0), ...w32(0x00ff0000), ...w16(0)])); // CREATEBRUSHINDIRECT（蓝）→ 对象 0
      parts.push(wmfRecord(0x012d, w16(0))); // SELECTOBJECT 0
      parts.push(wmfRecord(0x041b, [...w16(150), ...w16(100), ...w16(-50), ...w16(-100)])); // RECTANGLE 覆盖 bbox
      parts.push(wmfRecord(0x0000, [])); // META_EOF
      return concatBytes(parts);
    };
    const roundPts = (calls: Call[]): number[][] =>
      calls
        .filter((c) => c.name === "moveTo" || c.name === "lineTo")
        .map((c) => (c.args as number[]).map((v) => Math.round(v * 1000) / 1000));

    const mf = parseMetafile(build(true));
    expect(mf).not.toBeNull();
    if (!mf) return;
    expect(mf.width).toBe(192);
    expect(mf.height).toBe(192);
    expect(mf.bounds).toEqual({ left: -100, top: -50, right: 100, bottom: 150 });
    const { ctx, calls } = recordingCtx();
    expect(() => paintMetafile(ctx, mf, 0, 0, mf.width, mf.height)).not.toThrow();
    // Y 轴翻转：逻辑 y=-50 映射到画布底部 192，y=150 映射到顶部 0
    expect(roundPts(calls)).toEqual([
      [0, 192],
      [192, 192],
      [192, 0],
      [0, 0]
    ]);

    // 无窗口记录时保持按 bbox 平移（不翻转）
    const plain = parseMetafile(build(false));
    expect(plain).not.toBeNull();
    if (!plain) return;
    const r2 = recordingCtx();
    paintMetafile(r2.ctx, plain, 0, 0, plain.width, plain.height);
    expect(roundPts(r2.calls)).toEqual([
      [0, 0],
      [192, 0],
      [192, 192],
      [0, 192]
    ]);
  });

  it("WMF：MM_ANISOTROPIC 下只设 SETWINDOWEXT 时以 placeable bbox 为缺省视口各向异性铺满", () => {
    const w16 = (v: number): number[] => [v & 0xff, (v >>> 8) & 0xff];
    const w32 = (v: number): number[] => {
      const u = v >>> 0;
      return [u & 0xff, (u >>> 8) & 0xff, (u >>> 16) & 0xff, (u >>> 24) & 0xff];
    };
    const place = new Bytes();
    // placeable bbox：200×100，inch=96 → 96dpi 下 200×100px
    place.u32(0x9ac6cdd7).u16(0).i16(0).i16(0).i16(200).i16(100).u16(96).u32(0).u16(0);
    const std = new Bytes();
    std.u16(1).u16(9).u16(0x0300).u32(0).u16(1).u32(0).u16(0);
    const parts: Uint8Array[] = [
      place.bytes(),
      std.bytes(),
      wmfRecord(0x0103, w16(8)), // SETMAPMODE：MM_ANISOTROPIC
      wmfRecord(0x020c, [...w16(400), ...w16(400)]), // SETWINDOWEXT：cx=400、cy=400（无 SETVIEWPORTEXT）
      wmfRecord(0x02fc, [...w16(0), ...w32(0x00ff0000), ...w16(0)]), // CREATEBRUSHINDIRECT
      wmfRecord(0x012d, w16(0)), // SELECTOBJECT 0
      wmfRecord(0x041b, [...w16(400), ...w16(400), ...w16(0), ...w16(0)]), // RECTANGLE 覆盖逻辑窗口
      wmfRecord(0x0000, []) // META_EOF
    ];
    const mf = parseMetafile(concatBytes(parts));
    expect(mf).not.toBeNull();
    if (!mf) return;
    expect(mf.width).toBe(200);
    expect(mf.height).toBe(100);
    const { ctx, calls } = recordingCtx();
    paintMetafile(ctx, mf, 0, 0, mf.width, mf.height);
    const pts = calls
      .filter((c) => c.name === "moveTo" || c.name === "lineTo")
      .map((c) => (c.args as number[]).map((v) => Math.round(v * 1000) / 1000));
    expect(pts).toEqual([
      [0, 0],
      [200, 0],
      [200, 100],
      [0, 100]
    ]);
  });

  it("无真实 canvas 环境时 renderMetafileToCanvas 返回 null", () => {
    const warnings: string[] = [];
    const out = renderMetafileToCanvas(buildSampleEmf(), 100, 100, {
      scale: 2,
      onWarn: (code) => warnings.push(code)
    });
    expect(out).toBeNull();
  });
});

describe("sniffImageMime 图元识别", () => {
  it("识别 EMF、WMF、PICT 与 BMP，互不误判", () => {
    const emf = buildSampleEmf();
    const wmf = buildSampleWmf();
    expect(sniffImageMime(emf)).toBe("image/x-emf");
    expect(sniffImageMime(wmf)).toBe("image/x-wmf");
    // PICT v2 原始头：size(u16) + frame(8) + 0x11 0x02 0xFF + EndPic
    const pict = Uint8Array.from([0, 16, 0, 0, 0, 0, 0, 20, 0, 30, 0x11, 0x02, 0xff, 0, 0x00, 0xff]);
    expect(sniffImageMime(pict)).toBe("image/x-pict");
    // 无 placeable 头的标准 WMF 头：01 00 09 00
    const plain = new Uint8Array(18);
    plain[0] = 1;
    plain[2] = 9;
    expect(sniffImageMime(plain)).toBe("image/x-wmf");
    // 02 00 09 00（磁盘 WMF）
    const disk = new Uint8Array(18);
    disk[0] = 2;
    disk[2] = 9;
    expect(sniffImageMime(disk)).toBe("image/x-wmf");
    // BMP "BM" 不受影响
    expect(sniffImageMime(new Uint8Array([0x42, 0x4d, 0, 0]))).toBe("image/bmp");
    // 普通字节返回 null
    expect(sniffImageMime(new Uint8Array([1, 2, 3, 4, 5]))).toBeNull();
  });
});

/** 88 字节最小 EMF header（200×100，与 buildSampleEmf 一致） */
function emfHeaderBytes(): Uint8Array {
  const header = new Bytes();
  header.u32(1).u32(88); // iType=1, nSize=88
  header.i32(0).i32(0).i32(200).i32(100); // rclBounds
  header.i32(0).i32(0).i32(5291).i32(2646); // rclFrame（约 200×100px）
  header.u32(0x464d4520); // " EMF"
  header.u32(0x00010000);
  header.u32(0).u32(0);
  header.u16(0).u16(0);
  header.u32(0).u32(0).u32(0);
  header.i32(1024).i32(768);
  header.i32(320).i32(240);
  return header.bytes();
}

/** 由 EMF 记录数组拼出完整文件（自动追加 EOF 记录） */
function buildEmfFrom(records: Uint8Array[]): Uint8Array {
  return concatBytes([emfHeaderBytes(), ...records, emfRecord(14, new Bytes().u32(0).u32(0).u32(20))]);
}

/** 构造 EMR 区域数据（RGNDATA 风格）：32 字节头（nCount 位于偏移 8）+ RECTL 数组（16 字节/项） */
function rgnData(rects: Array<[number, number, number, number]>): Uint8Array {
  const b = new Bytes();
  b.u32(0).u32(0).u32(rects.length);
  for (let i = 0; i < 5; i++) b.u32(0); // 偏移 12..32 保留
  for (const rc of rects) b.i32(rc[0]).i32(rc[1]).i32(rc[2]).i32(rc[3]);
  return b.bytes();
}

/** 构造 40 字节 BITMAPINFOHEADER + 1×1 24bpp 像素的 DIB */
function tinyDib(): { bmi: Bytes; bits: Bytes } {
  const bmi = new Bytes();
  bmi.u32(40).i32(1).i32(1).u16(1).u16(24).u32(0).u32(4).i32(0).i32(0).u32(0).u32(0);
  const bits = new Bytes().raw([0xff, 0x00, 0x00, 0x00]); // 1 像素红 + 行填充
  return { bmi, bits };
}

describe("EMF 路径 / 区域 / 渐变 / 位图记录（阶段 G）", () => {
  it("路径括号记录生成 begin/end/close/fill/stroke/abort 命令且不计未知", () => {
    const bounds = (): Bytes => new Bytes().i32(20).i32(20).i32(80).i32(60);
    const emf = buildEmfFrom([
      emfRecord(59, new Bytes()), // BEGINPATH
      emfRecord(27, new Bytes().i32(20).i32(20)), // MOVETOEX
      emfRecord(54, new Bytes().i32(80).i32(20)), // LINETO
      emfRecord(54, new Bytes().i32(80).i32(60)), // LINETO
      emfRecord(61, new Bytes()), // CLOSEFIGURE
      emfRecord(60, new Bytes()), // ENDPATH
      emfRecord(62, bounds()), // FILLPATH
      emfRecord(64, bounds()), // STROKEPATH
      emfRecord(63, bounds()), // STROKEANDFILLPATH
      emfRecord(68, new Bytes()) // ABORTPATH
    ]);
    expect(isEmf(emf)).toBe(true);
    const mf = parseMetafile(emf);
    expect(mf).not.toBeNull();
    if (!mf) return;
    expect(mf.unknownRecords).toBe(0);
    expect(mf.commands).toEqual([
      { type: "beginPath" },
      { type: "moveTo", x: 20, y: 20 },
      { type: "lineTo", x: 80, y: 20 },
      { type: "lineTo", x: 80, y: 60 },
      { type: "closeFigure" },
      { type: "endPath" },
      { type: "fillPath" },
      { type: "strokePath" },
      { type: "strokeAndFillPath" },
      { type: "abortPath" }
    ]);
  });

  it("FILLRGN/FRAMERGN/INVERTRGN/PAINTRGN/EXTSELECTCLIPRGN 展开区域矩形列表", () => {
    const rg = rgnData([
      [10, 20, 60, 80],
      [70, 20, 90, 80]
    ]);
    const rects = [
      { left: 10, top: 20, right: 60, bottom: 80 },
      { left: 70, top: 20, right: 90, bottom: 80 }
    ];
    const bounds = (): Bytes => new Bytes().i32(0).i32(0).i32(100).i32(100);
    // FILLRGN：Bounds@8..24、RgnDataSize@24、ihBrush@28、RgnData@32
    const fill = new Bytes().raw(bounds().bytes()).u32(rg.length).u32(2).raw(rg);
    // FRAMERGN：Bounds@8..24、RgnDataSize@24、ihBrush@28、Width@32、Height@36、RgnData@40
    const frame = new Bytes().raw(bounds().bytes()).u32(rg.length).u32(3).i32(2).i32(4).raw(rg);
    // INVERTRGN / PAINTRGN：Bounds@8..24、RgnDataSize@24、RgnData@28
    const inv = new Bytes().raw(bounds().bytes()).u32(rg.length).raw(rg);
    // EXTSELECTCLIPRGN：RgnDataSize@8、RegionMode@12、RgnData@16
    const clip = new Bytes().u32(rg.length).u32(5).raw(rg);
    const mf = parseMetafile(
      buildEmfFrom([
        emfRecord(71, fill),
        emfRecord(72, frame),
        emfRecord(73, inv),
        emfRecord(74, inv),
        emfRecord(75, clip)
      ])
    );
    expect(mf).not.toBeNull();
    if (!mf) return;
    expect(mf.unknownRecords).toBe(0);
    expect(mf.commands).toContainEqual({ type: "fillRgn", rects, index: 2 });
    expect(mf.commands).toContainEqual({ type: "frameRgn", rects, index: 3, width: 2, height: 4 });
    expect(mf.commands).toContainEqual({ type: "invertRgn", rects });
    expect(mf.commands).toContainEqual({ type: "paintRgn", rects });
    expect(mf.commands).toContainEqual({ type: "extSelectClipRgn", rects, mode: 5 });
  });

  it("GRADIENTFILL 解析 TriVertex 颜色并生成矩形渐变命令（不计未知）", () => {
    const g = new Bytes();
    g.i32(0).i32(0).i32(100).i32(50); // Bounds（记录偏移 8..24）
    g.u32(2).u32(1).u32(0); // nVer=2、nTri=1、ulMode=0（水平矩形渐变）
    // 顶点 0（红）：x/y i32，R/G/B/A u16
    g.i32(0).i32(0).u16(0xff00).u16(0).u16(0).u16(0);
    // 顶点 1（蓝）：x=100
    g.i32(100).i32(0).u16(0).u16(0).u16(0xff00).u16(0);
    // VertexIndexes：GradientRectangle(upperLeft=0, lowerRight=1) + VertexPadding
    g.u32(0).u32(1).u32(0);
    const mf = parseMetafile(buildEmfFrom([emfRecord(118, g)]));
    expect(mf).not.toBeNull();
    if (!mf) return;
    expect(mf.unknownRecords).toBe(0);
    const cmd = mf.commands[0];
    expect(cmd).toBeDefined();
    if (!cmd || cmd.type !== "gradientFill") return;
    expect(cmd.mode).toBe(0);
    // COLORREF 风格 0x00BBGGRR：红=0x0000ff、蓝=0xff0000
    expect(cmd.vertices).toEqual([
      { x: 0, y: 0, color: 0x0000ff },
      { x: 100, y: 0, color: 0xff0000 }
    ]);
    expect(cmd.rects).toEqual([{ upperLeft: 0, lowerRight: 1 }]);
    expect(cmd.bounds).toEqual({ left: 0, top: 0, right: 100, bottom: 50 });
  });

  it("BITBLT 与 ALPHABLEND 读取 DIB 并生成 dibBits 命令（ALPHABLEND 携带 alpha）", () => {
    const { bmi, bits } = tinyDib();
    // BITBLT(76)：固定头 100 字节（含 24 字节 xformSrc），BitmapBuffer 从记录偏移 100 起
    const blt = new Bytes();
    blt.i32(0).i32(0).i32(1).i32(1); // Bounds@8..24
    blt.i32(10).i32(20); // xDest@24、yDest@28
    blt.i32(1).i32(1); // cxDest@32、cyDest@36
    blt.u32(0x00cc0020); // dwRop@40
    blt.i32(0).i32(0); // xSrc@44、ySrc@48
    blt.f32(1).f32(0).f32(0).f32(1).f32(0).f32(0); // xformSrc@52..76（24 字节）
    blt.u32(0); // crBkColorSrc@76
    blt.u32(0); // iUsageSrc@80
    blt.u32(100); // offBmiSrc@84（指向记录偏移 100 的 BitmapBuffer）
    blt.u32(bmi.length); // cbBmiSrc@88
    blt.u32(100 + bmi.length); // offBitsSrc@92
    blt.u32(bits.length); // cbBitsSrc@96
    expect(blt.length).toBe(92); // 记录头 100 − 8 字节公共头
    blt.raw(bmi.bytes()).raw(bits.bytes());

    // ALPHABLEND(114)：BlendFunction@40..44（SrcConstantAlpha=128），固定头 108 字节（另有 cxSrc/cySrc）
    const alpha = new Bytes();
    alpha.i32(0).i32(0).i32(1).i32(1); // Bounds@8..24
    alpha.i32(30).i32(40); // xDest@24、yDest@28
    alpha.i32(1).i32(1); // cxDest@32、cyDest@36
    alpha.u8(0).u8(0).u8(128).u8(0); // BlendOp=0、BlendFlags=0、SrcConstantAlpha=128、AlphaFormat=0
    alpha.i32(0).i32(0); // xSrc@44、ySrc@48
    alpha.f32(1).f32(0).f32(0).f32(1).f32(0).f32(0); // xformSrc@52..76
    alpha.u32(0).u32(0); // crBkColorSrc@76、iUsageSrc@80
    alpha.u32(108); // offBmiSrc@84
    alpha.u32(bmi.length); // cbBmiSrc@88
    alpha.u32(108 + bmi.length); // offBitsSrc@92
    alpha.u32(bits.length); // cbBitsSrc@96
    alpha.i32(1).i32(1); // cxSrc@100、cySrc@104
    expect(alpha.length).toBe(100); // 记录头 108 − 8
    alpha.raw(bmi.bytes()).raw(bits.bytes());

    const mf = parseMetafile(buildEmfFrom([emfRecord(76, blt), emfRecord(114, alpha)]));
    expect(mf).not.toBeNull();
    if (!mf) return;
    expect(mf.unknownRecords).toBe(0);
    const dibs = mf.commands.filter((c) => c.type === "dibBits");
    expect(dibs.length).toBe(2);
    const first = dibs[0];
    expect(first.x).toBe(10);
    expect(first.y).toBe(20);
    expect(first.width).toBe(1);
    expect(first.height).toBe(1);
    expect(first.src).toBeUndefined();
    expect(first.alpha).toBeUndefined();
    // DIB = 40 字节 BMI + 4 字节像素，解析器直接产出原始字节（不再做 base64 编解码）
    expect(first.dib).toBeInstanceOf(Uint8Array);
    expect(first.dib.length).toBe(44);
    const second = dibs[1];
    expect(second.x).toBe(30);
    expect(second.y).toBe(40);
    expect(second.alpha).toBe(128);
    expect(second.alphaFormat).toBe(0);
  });

  it("STRETCHDIBITS 负 cyDest 规范化为有符号目标矩形（兼容负 windowExt 翻转 Y 轴）", () => {
    const { bmi, bits } = tinyDib();
    // STRETCHDIBITS(81)：cxDest@72、cyDest@76，BitmapBuffer 从记录偏移 80 起
    const sd = new Bytes();
    sd.i32(0).i32(0).i32(4).i32(-8); // Bounds@8..24
    sd.i32(0).i32(0); // xDest@24、yDest@28
    sd.i32(0).i32(0); // xSrc@32、ySrc@36
    sd.i32(1).i32(1); // cxSrc@40、cySrc@44
    sd.u32(80); // offBmiSrc@48
    sd.u32(bmi.length); // cbBmiSrc@52
    sd.u32(80 + bmi.length); // offBitsSrc@56
    sd.u32(bits.length); // cbBitsSrc@60
    sd.u32(0).u32(0x00cc0020); // iUsageSrc@64、dwRop@68
    sd.i32(4).i32(-8); // cxDest@72、cyDest@76
    expect(sd.length).toBe(72); // 记录头 80 − 8 字节公共头
    sd.raw(bmi.bytes()).raw(bits.bytes());

    const mf = parseMetafile(buildEmfFrom([emfRecord(81, sd)]));
    expect(mf).not.toBeNull();
    if (!mf) return;
    expect(mf.unknownRecords).toBe(0);
    const cmd = mf.commands.find((c) => c.type === "dibBits");
    expect(cmd).toBeDefined();
    if (!cmd || cmd.type !== "dibBits") return;
    expect(cmd.x).toBe(0);
    expect(cmd.y).toBe(-8);
    expect(cmd.width).toBe(4);
    expect(cmd.height).toBe(8);
  });

  it("SETDIBITSTODEVICE 目标尺寸取 cxSrc/cySrc（BitmapBuffer 起于记录偏移 76）", () => {
    const { bmi, bits } = tinyDib();
    const sd = new Bytes();
    sd.i32(0).i32(0).i32(1).i32(1); // Bounds@8..24
    sd.i32(5).i32(6); // xDest@24、yDest@28
    sd.i32(0).i32(0); // xSrc@32、ySrc@36
    sd.i32(1).i32(1); // cxSrc@40、cySrc@44
    sd.u32(76); // offBmiSrc@48
    sd.u32(bmi.length); // cbBmiSrc@52
    sd.u32(76 + bmi.length); // offBitsSrc@56
    sd.u32(bits.length); // cbBitsSrc@60
    sd.u32(0); // iUsageSrc@64
    sd.u32(0).u32(1); // StartScan@68、cScans@72
    expect(sd.length).toBe(68); // 记录头 76 − 8 字节公共头
    sd.raw(bmi.bytes()).raw(bits.bytes());

    const mf = parseMetafile(buildEmfFrom([emfRecord(80, sd)]));
    expect(mf).not.toBeNull();
    if (!mf) return;
    expect(mf.unknownRecords).toBe(0);
    const cmd = mf.commands.find((c) => c.type === "dibBits");
    expect(cmd).toBeDefined();
    if (!cmd || cmd.type !== "dibBits") return;
    expect(cmd.x).toBe(5);
    expect(cmd.y).toBe(6);
    expect(cmd.width).toBe(1);
    expect(cmd.height).toBe(1);
  });
});

/** WMF Region 数据（Win16/GDI 布局）：14 字节头（ScanCount 位于偏移 2）+ Scan 对象（Count、Top、Bottom、若干 Left/Right 对、Count2） */
function wmfRegionBytes(): Uint8Array {
  const rg = new Bytes();
  rg.u16(30).u16(1).u16(0); // RegionSize、ScanCount=1、MaxScan
  rg.i16(10).i16(20).i16(90).i16(80); // BoundingRectangle（解析不使用）
  // Scan：Count=4（2 对）、Top=20、Bottom=80、[10,60]、[70,90]、Count2=0
  rg.u16(4).i16(20).i16(80).i16(10).i16(60).i16(70).i16(90).u16(0);
  return rg.bytes();
}

/** 带区域记录的 WMF 样本：CREATEREGION + 画刷 + SELECTCLIPREGION / FILLREGION / FRAMEREGION / INVERTREGION / PAINTREGION */
function buildSampleWmfRegions(): Uint8Array {
  const place = new Bytes();
  place.u32(0x9ac6cdd7);
  place.u16(0);
  place.i16(0).i16(0).i16(1000).i16(500);
  place.u16(1000);
  place.u32(0);
  place.u16(0);
  const std = new Bytes();
  std.u16(1).u16(9).u16(0x0300).u32(0).u16(2).u32(0).u16(0);
  const w16 = (v: number): number[] => [v & 0xff, (v >>> 8) & 0xff];
  const w32 = (v: number): number[] => {
    const u = v >>> 0;
    return [u & 0xff, (u >>> 8) & 0xff, (u >>> 16) & 0xff, (u >>> 24) & 0xff];
  };
  const rg = wmfRegionBytes();
  return concatBytes([
    place.bytes(),
    std.bytes(),
    wmfRecord(0x06ff, Array.from(rg)), // CREATEREGION → 对象 0
    wmfRecord(0x02fc, [...w16(0), ...w32(0x000000ff), ...w16(0)]), // CREATEBRUSHINDIRECT（红）→ 对象 1
    wmfRecord(0x012c, w16(0)), // SELECTCLIPREGION(0)
    wmfRecord(0x0228, [...w16(0), ...w16(1)]), // FILLREGION(0, 1)
    wmfRecord(0x0429, [...w16(0), ...w16(1), ...w16(2), ...w16(3)]), // FRAMEREGION(0, 1, Height=2, Width=3)
    wmfRecord(0x012a, w16(0)), // INVERTREGION(0)
    wmfRecord(0x012b, w16(0)), // PAINTREGION(0)
    wmfRecord(0x9999, w16(0)), // MS-WMF 未定义 function（如不存在的路径记录）→ 仍计入 unknownRecords
    wmfRecord(0x0000, []) // META_EOF
  ]);
}

describe("WMF 区域记录（阶段 G）", () => {
  it("CREATEREGION 展开扫描线，区域类记录生成对应命令，未知 function 仍计未知", () => {
    const bytes = buildSampleWmfRegions();
    expect(isWmf(bytes)).toBe(true);
    const mf = parseMetafile(bytes);
    expect(mf).not.toBeNull();
    if (!mf) return;
    expect(mf.kind).toBe("wmf");
    expect(mf.unknownRecords).toBe(1);
    const rects = [
      { left: 10, top: 20, right: 60, bottom: 80 },
      { left: 70, top: 20, right: 90, bottom: 80 }
    ];
    // 区域选择不产生 selectObject（区域对象只用于裁剪/填充）
    expect(mf.commands.filter((c) => c.type === "selectObject").length).toBe(0);
    expect(mf.commands).toContainEqual({ type: "extSelectClipRgn", rects, mode: 5 });
    expect(mf.commands).toContainEqual({ type: "fillRgn", rects, index: 1 });
    expect(mf.commands).toContainEqual({ type: "frameRgn", rects, index: 1, width: 3, height: 2 });
    expect(mf.commands).toContainEqual({ type: "invertRgn", rects });
    expect(mf.commands).toContainEqual({ type: "paintRgn", rects });
  });
});

describe("paintMetafile 回放路径 / 渐变 / 区域（阶段 G）", () => {
  it("路径括号填充、渐变 CanvasGradient、区域填充/描边/反色均触发预期调用", () => {
    const info: MetafileInfo = {
      kind: "emf",
      width: 200,
      height: 100,
      unknownRecords: 0,
      bounds: { left: 0, top: 0, right: 200, bottom: 100 },
      commands: [
        { type: "createBrush", index: 1, style: 0, color: 0x0000ff00, hatch: 0 }, // 绿
        { type: "selectObject", index: 1 },
        { type: "beginPath" },
        { type: "moveTo", x: 10, y: 10 },
        { type: "lineTo", x: 90, y: 10 },
        { type: "lineTo", x: 90, y: 60 },
        { type: "closeFigure" },
        { type: "endPath" },
        { type: "fillPath" },
        {
          type: "gradientFill",
          mode: 0,
          vertices: [
            { x: 0, y: 0, color: 0x0000ff }, // 红
            { x: 100, y: 50, color: 0xff0000 } // 蓝
          ],
          rects: [{ upperLeft: 0, lowerRight: 1 }],
          bounds: { left: 0, top: 0, right: 100, bottom: 50 }
        },
        { type: "fillRgn", rects: [{ left: 20, top: 20, right: 60, bottom: 40 }], index: 1 },
        { type: "frameRgn", rects: [{ left: 20, top: 20, right: 60, bottom: 40 }], index: 1, width: 2, height: 2 },
        { type: "invertRgn", rects: [{ left: 30, top: 30, right: 70, bottom: 50 }] }
      ]
    };
    const { ctx, calls } = recordingCtx();
    // 注入 createLinearGradient（mock ctx 默认无此方法，会走降级路径）
    const gradCalls: unknown[][] = [];
    const stops: unknown[][] = [];
    const gradObj = {
      addColorStop: (t: number, color: string) => {
        stops.push([t, color]);
      }
    };
    (ctx as unknown as Record<string, unknown>).createLinearGradient = (...args: unknown[]) => {
      gradCalls.push(args);
      return gradObj;
    };
    expect(() => paintMetafile(ctx, info, 0, 0, info.width, info.height)).not.toThrow();

    // 路径：EndPath 后 FillPath 回放 moveTo/lineTo/closePath 并 evenodd 填充
    expect(calls).toContainEqual({ name: "moveTo", args: [10, 10] });
    expect(calls).toContainEqual({ name: "lineTo", args: [90, 10] });
    expect(calls).toContainEqual({ name: "lineTo", args: [90, 60] });
    expect(calls).toContainEqual({ name: "closePath", args: [] });
    const fills = calls.filter((c) => c.name === "fill");
    expect(fills.length).toBe(1); // 仅 fillPath（其余形状用 fillRect / strokeRect）
    expect(fills[0].args[0]).toBe("evenodd");
    expect(
      calls.some((c) => c.name === "set:fillStyle" && c.args[0] === "rgb(0, 255, 0)")
    ).toBe(true);

    // 渐变：水平 mode 0 → createLinearGradient(0, 0, 100, 0)，红→蓝两 stop，fillStyle 设为渐变对象
    expect(gradCalls.length).toBe(1);
    expect(gradCalls[0]).toEqual([0, 0, 100, 0]);
    expect(stops).toEqual([
      [0, "rgb(255, 0, 0)"],
      [1, "rgb(0, 0, 255)"]
    ]);
    expect(calls.some((c) => c.name === "set:fillStyle" && c.args[0] === gradObj)).toBe(true);
    expect(calls).toContainEqual({ name: "fillRect", args: [0, 0, 100, 50] });

    // 区域填充：按画刷对象 1 绿色填充矩形
    expect(calls).toContainEqual({ name: "fillRect", args: [20, 20, 40, 20] });

    // 区域描边：strokeRect + 线宽映射（2 × 缩放 1）
    expect(calls).toContainEqual({ name: "strokeRect", args: [20, 20, 40, 20] });
    expect(calls.some((c) => c.name === "set:strokeStyle" && c.args[0] === "rgb(0, 255, 0)")).toBe(true);
    expect(calls.some((c) => c.name === "set:lineWidth" && c.args[0] === 2)).toBe(true);

    // 区域反色：difference + 白色 fillRect，结束后恢复合成模式
    expect(calls.some((c) => c.name === "set:globalCompositeOperation" && c.args[0] === "difference")).toBe(true);
    expect(calls).toContainEqual({ name: "fillRect", args: [30, 30, 40, 20] });
    expect(calls.some((c) => c.name === "set:globalCompositeOperation" && c.args[0] === "source-over")).toBe(true);

    expect(countCalls(calls, "save")).toBe(countCalls(calls, "restore"));
  });
});
