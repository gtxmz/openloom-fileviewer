import { afterEach, describe, expect, it, vi } from "vitest";
import { isPict, parsePict, renderPictToCanvas } from "./index";
import type { PictInfo } from "./index";
import { decodeBase64 } from "./util";

/** 大端字节写入器（QuickDraw / PICT 数据采用大端） */
class BeBytes {
  private buf: number[] = [];
  get length(): number {
    return this.buf.length;
  }
  u8(v: number): this {
    this.buf.push(v & 0xff);
    return this;
  }
  i8(v: number): this {
    return this.u8(v & 0xff);
  }
  u16(v: number): this {
    const u = v & 0xffff;
    this.buf.push((u >>> 8) & 0xff, u & 0xff);
    return this;
  }
  i16(v: number): this {
    return this.u16(v & 0xffff);
  }
  u32(v: number): this {
    const u = v >>> 0;
    this.buf.push((u >>> 24) & 0xff, (u >>> 16) & 0xff, (u >>> 8) & 0xff, u & 0xff);
    return this;
  }
  raw(arr: ArrayLike<number>): this {
    for (let i = 0; i < arr.length; i++) this.buf.push(arr[i] & 0xff);
    return this;
  }
  ascii(s: string): this {
    for (let i = 0; i < s.length; i++) this.u8(s.charCodeAt(i));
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

/** PICT v2 头（raw 偏移 0）：u16 图像大小 + frame(0,0,100,80) + 零填充 + 0x11 0x02 0xFF，opcode 从偏移 14 起 */
function pictV2Header(): BeBytes {
  const b = new BeBytes();
  b.u16(0); // picture size 占位
  b.i16(0).i16(0).i16(80).i16(100); // top, left, bottom, right → 100×80
  b.u8(0); // 填充
  b.u8(0x11).u8(0x02).u8(0xff); // 版本标记
  return b;
}

/** v2 opcode 写入：opcode 必须落在偶数文件偏移上（参数为奇数长度时补 0 对齐） */
function op2(b: BeBytes, code: number, fn: (x: BeBytes) => void): void {
  if (b.length % 2 !== 0) b.u8(0);
  b.u16(code);
  fn(b);
}

/** 8-bit 索引色 PixMap（PackBits 行压缩）：8×8，索引 0=红、1=绿；首行全索引 0，其余行全索引 1 */
function writeIndexedPixmap(x: BeBytes): void {
  x.u16(0x8000 | 8); // rowBytes：PixMap 标志 | 8
  x.i16(0).i16(0).i16(8).i16(8); // bounds：8 行 × 8 列
  // PixMap 结构 36 字节
  x.u16(0).u16(0).u32(0); // pmVersion, packType, packSize
  x.u32(0x00480000).u32(0x00480000); // hRes, vRes = 72dpi（Fixed）
  x.u16(0).u16(8).u16(1).u16(8); // pixelType=0, pixelSize=8, cmpCount=1, cmpSize=8
  x.u32(0).u32(0).u32(0); // planeBytes, pmTable, pmReserved
  // ColorTable：2 项（0=红、1=绿）
  x.u32(0).u16(0).u16(1); // ctSeed, ctFlags, ctSize=1 → entries=2
  x.u16(0).u16(0xffff).u16(0).u16(0);
  x.u16(1).u16(0).u16(0xffff).u16(0);
  // srcRect、dstRect、mode
  x.i16(0).i16(0).i16(8).i16(8);
  x.i16(10).i16(20).i16(50).i16(60); // dst：left=20, top=10, right=60, bottom=50（40×40）
  x.u16(0); // mode
  // 8 行 PackBits 行压缩：lineBytes=8（8..250 区间）→ 每行 1 字节长度前缀 + 压缩数据
  for (let y = 0; y < 8; y++) {
    const idx = y === 0 ? 0 : 1;
    x.u8(9); // 压缩后长度
    x.u8(7); // PackBits 字面量：复制 8 字节
    for (let k = 0; k < 8; k++) x.u8(idx);
  }
}

/**
 * 综合 v2 PICT 样本（raw，无 512 字节头）：
 * Clip + RGBFgCol(红) + TxFont/TxFace/TxSize + PenSize + OvSize
 * + FrameRect/PaintRect/PaintSameRect + PaintOval + FrameRoundRect + FrameArc + FramePoly
 * + PaintRgn + LongText("Hi") + ShortComment/LongComment + PackBitsRect(8-bit 索引色) + NOP + EndPic
 */
function buildPictV2(): Uint8Array {
  const b = pictV2Header();
  // Clip：region（size=10 + bbox）
  op2(b, 0x0001, (x) => {
    x.u16(10).i16(0).i16(0).i16(50).i16(50);
  });
  // RGBFgCol：红
  op2(b, 0x001a, (x) => {
    x.u16(0xffff).u16(0).u16(0);
  });
  // TxFont：Times(4)
  op2(b, 0x0003, (x) => {
    x.u16(4);
  });
  // TxFace：bold
  op2(b, 0x0004, (x) => {
    x.u8(1);
  });
  // TxSize：18
  op2(b, 0x000d, (x) => {
    x.u16(18);
  });
  // PenSize：(h=3, v=3)
  op2(b, 0x0007, (x) => {
    x.i16(3).i16(3);
  });
  // OvSize：(h=8, v=8) → 圆角半径 4
  op2(b, 0x000b, (x) => {
    x.i16(8).i16(8);
  });
  // FrameRect：top=10,left=10,bottom=50,right=90
  op2(b, 0x0030, (x) => {
    x.i16(10).i16(10).i16(50).i16(90);
  });
  // PaintRect：top=15,left=15,bottom=45,right=85
  op2(b, 0x0031, (x) => {
    x.i16(15).i16(15).i16(45).i16(85);
  });
  // 0x0039 PaintSameRect：复用上一条矩形
  op2(b, 0x0039, () => {});
  // PaintOval：top=20,left=40,bottom=60,right=80
  op2(b, 0x0051, (x) => {
    x.i16(20).i16(40).i16(60).i16(80);
  });
  // FrameRoundRect：top=5,left=5,bottom=35,right=65
  op2(b, 0x0040, (x) => {
    x.i16(5).i16(5).i16(35).i16(65);
  });
  // FrameArc：top=10,left=10,bottom=60,right=70，startAngle=0，arcAngle=90
  op2(b, 0x0060, (x) => {
    x.i16(10).i16(10).i16(60).i16(70).i16(0).i16(90);
  });
  // FramePoly：3 点 (v,h) = (10,10)、(10,90)、(70,50)；size=10+3×4=22
  op2(b, 0x0070, (x) => {
    x.u16(22);
    x.i16(10).i16(10).i16(70).i16(90); // bbox（解析跳过）
    x.i16(10).i16(10).i16(10).i16(90).i16(70).i16(50);
  });
  // PaintRgn：region（size=10 + bbox top=2,left=2,bottom=40,right=40）
  op2(b, 0x0081, (x) => {
    x.u16(10).i16(2).i16(2).i16(40).i16(40);
  });
  // LongText：(v=70, h=10) + Pascal "Hi"
  op2(b, 0x0028, (x) => {
    x.i16(70).i16(10).u8(2).ascii("Hi");
  });
  // ShortComment(kind=1)
  op2(b, 0x00a0, (x) => {
    x.u16(1);
  });
  // LongComment(kind=2, len=4, 4 字节数据)
  op2(b, 0x00a1, (x) => {
    x.u16(2).u16(4).raw([1, 2, 3, 4]);
  });
  // PackBitsRect：8-bit 索引色 PixMap
  op2(b, 0x0098, (x) => {
    writeIndexedPixmap(x);
  });
  // NOP
  op2(b, 0x0000, () => {});
  // EndPic
  op2(b, 0x00ff, () => {});
  return b.bytes();
}

/** 1-bit BitMap（BitsRect 非压缩）：16×2，rowBytes=2（<8 → 行数据无 PackBits 前缀） */
function buildPictBits1(): Uint8Array {
  const b = pictV2Header();
  op2(b, 0x0090, (x) => {
    x.u16(2); // rowBytes=2（非 PixMap）
    x.i16(0).i16(0).i16(2).i16(16); // bounds：2 行 × 16 列
    x.i16(0).i16(0).i16(2).i16(16); // srcRect
    x.i16(0).i16(0).i16(20).i16(30); // dstRect（30×20）
    x.u16(0); // mode
    // 未压缩像素数据：2 行 × 2 字节
    x.u8(0xff).u8(0x00); // 行 0：前 8 像素黑、后 8 像素白
    x.u8(0x00).u8(0xff); // 行 1：前 8 像素白、后 8 像素黑
  });
  op2(b, 0x00ff, () => {});
  return b.bytes();
}

/** v1 样本（raw）：frame(0,0,40,60)，单字节 opcode */
function buildPictV1(): Uint8Array {
  const b = new BeBytes();
  b.u16(0); // picture size 占位
  b.i16(0).i16(0).i16(40).i16(60); // frame → 60×40
  b.u8(0x11).u8(0x01); // v1 头标记，opcode 从偏移 12 起
  b.u8(0x0e).u32(0x000000ff); // FgColor：0x00RRGGBB 蓝
  b.u8(0x30).i16(5).i16(5).i16(35).i16(55); // FrameRect
  b.u8(0x28).i16(20).i16(5).u8(1).ascii("A"); // LongText (v=20, h=5) "A"
  b.u8(0xff); // EndPic
  return b.bytes();
}

/** 含未知 opcode 的样本：FrameRect 后出现 0x0012（PnPixPat），解析应安全停止并保留已解析命令 */
function buildPictUnknown(): Uint8Array {
  const b = pictV2Header();
  op2(b, 0x0030, (x) => {
    x.i16(10).i16(10).i16(50).i16(90);
  });
  // 未知 / 不支持 opcode：0x0012（彩色图案）→ 安全停止
  op2(b, 0x0012, () => {});
  // 以下内容不应被解析
  op2(b, 0x0030, (x) => {
    x.i16(0).i16(0).i16(5).i16(5);
  });
  op2(b, 0x00ff, () => {});
  return b.bytes();
}

type Call = { name: string; args: unknown[] };

/** 构造 mock canvas 与记录调用的 2D 上下文（含 createImageData / putImageData 以支持位图回放） */
function fakeCanvas(): { canvas: HTMLCanvasElement; calls: Call[]; style: Record<string, string> } {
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
    get(target, prop) {
      const key = String(prop);
      if (key in target) return target[key];
      if (key === "createImageData") {
        const fn = (w: number, h: number): { data: Uint8ClampedArray; width: number; height: number } => {
          calls.push({ name: "createImageData", args: [w, h] });
          return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h };
        };
        target[key] = fn;
        return fn;
      }
      if (key === "putImageData") {
        const fn = (...args: unknown[]): void => {
          calls.push({ name: "putImageData", args });
        };
        target[key] = fn;
        return fn;
      }
      if (methods.has(key)) {
        const fn = (...args: unknown[]): void => {
          calls.push({ name: key, args });
        };
        target[key] = fn;
        return fn;
      }
      return undefined;
    },
    set(target, prop, value) {
      const key = String(prop);
      target[key] = value;
      calls.push({ name: `set:${key}`, args: [value] });
      return true;
    }
  });
  const style: Record<string, string> = {};
  const canvas = {
    width: 0,
    height: 0,
    style,
    getContext: (type: string) => (type === "2d" ? ctx : null)
  } as unknown as HTMLCanvasElement;
  return { canvas, calls, style };
}

describe("PICT 头部识别（isPict / parsePict）", () => {
  it("识别 raw v2 并解析尺寸、frame 与常见 opcode 命令序列", () => {
    const bytes = buildPictV2();
    expect(isPict(bytes)).toBe(true);
    const info = parsePict(bytes);
    expect(info).not.toBeNull();
    if (!info) return;
    expect(info.version).toBe(2);
    expect(info.width).toBe(100);
    expect(info.height).toBe(80);
    expect(info.frame).toEqual({ left: 0, top: 0, right: 100, bottom: 80 });
    expect(info.unknownOpcodes).toBe(0);
    expect(info.truncated).toBeUndefined();
    // 位图前 14 条命令精确比对
    expect(info.commands.slice(0, 14)).toEqual([
      { type: "clip", rects: [{ left: 0, top: 0, right: 50, bottom: 50 }] },
      { type: "fgColor", r: 255, g: 0, b: 0 },
      { type: "textFont", font: 4 },
      { type: "textFace", face: 1 },
      { type: "textSize", size: 18 },
      { type: "penSize", width: 3, height: 3 },
      { type: "rect", rect: { left: 10, top: 10, right: 90, bottom: 50 }, verb: "frame" },
      { type: "rect", rect: { left: 15, top: 15, right: 85, bottom: 45 }, verb: "paint" },
      { type: "rect", rect: { left: 15, top: 15, right: 85, bottom: 45 }, verb: "paint" },
      { type: "oval", rect: { left: 40, top: 20, right: 80, bottom: 60 }, verb: "paint" },
      { type: "roundRect", rect: { left: 5, top: 5, right: 65, bottom: 35 }, radius: 4, verb: "frame" },
      { type: "arc", rect: { left: 10, top: 10, right: 70, bottom: 60 }, startAngle: 0, arcAngle: 90, verb: "frame" },
      {
        type: "poly",
        points: [
          { x: 10, y: 10 },
          { x: 90, y: 10 },
          { x: 50, y: 70 }
        ],
        verb: "frame"
      },
      { type: "region", rects: [{ left: 2, top: 2, right: 40, bottom: 40 }], verb: "paint" }
    ]);
    expect(info.commands[14]).toEqual({ type: "text", x: 10, y: 70, text: "Hi" });
    // 注释类 opcode 跳过，不产生命令：因此第 16 条即 bitmap（无多余命令），后续 EndPic 截止
    expect(info.commands.length).toBe(16);
    expect(info.commands[15].type).toBe("bitmap");
  });

  it("8-bit 索引色 PackBitsRect：解码颜色表与 PackBits 行数据", () => {
    const info = parsePict(buildPictV2());
    expect(info).not.toBeNull();
    if (!info) return;
    const bmp = info.commands[15];
    expect(bmp).toBeDefined();
    if (!bmp || bmp.type !== "bitmap") return;
    expect(bmp.width).toBe(8);
    expect(bmp.height).toBe(8);
    expect(bmp.src).toEqual({ left: 0, top: 0, right: 8, bottom: 8 });
    expect(bmp.dst).toEqual({ left: 20, top: 10, right: 60, bottom: 50 });
    const rgba = decodeBase64(bmp.rgba) ?? new Uint8Array(0);
    expect(rgba.length).toBe(8 * 8 * 4);
    // 首行索引 0 → 红；第二行索引 1 → 绿
    expect(Array.from(rgba.subarray(0, 4))).toEqual([255, 0, 0, 255]);
    expect(Array.from(rgba.subarray(8 * 4, 8 * 4 + 4))).toEqual([0, 255, 0, 255]);
  });

  it("1-bit BitMap（BitsRect 非压缩）：黑白像素与 src/dst 映射", () => {
    const info = parsePict(buildPictBits1());
    expect(info).not.toBeNull();
    if (!info) return;
    expect(info.unknownOpcodes).toBe(0);
    const bmp = info.commands.find((c) => c.type === "bitmap");
    expect(bmp).toBeDefined();
    if (!bmp || bmp.type !== "bitmap") return;
    expect(bmp.width).toBe(16);
    expect(bmp.height).toBe(2);
    expect(bmp.src).toEqual({ left: 0, top: 0, right: 16, bottom: 2 });
    expect(bmp.dst).toEqual({ left: 0, top: 0, right: 30, bottom: 20 });
    const rgba = decodeBase64(bmp.rgba) ?? new Uint8Array(0);
    expect(rgba.length).toBe(16 * 2 * 4);
    const px = (x: number, y: number): number[] => {
      const o = (y * 16 + x) * 4;
      return [rgba[o], rgba[o + 1], rgba[o + 2], rgba[o + 3]];
    };
    expect(px(0, 0)).toEqual([0, 0, 0, 255]);
    expect(px(7, 0)).toEqual([0, 0, 0, 255]);
    expect(px(8, 0)).toEqual([255, 255, 255, 255]);
    expect(px(0, 1)).toEqual([255, 255, 255, 255]);
    expect(px(8, 1)).toEqual([0, 0, 0, 255]);
  });

  it("支持 512 字节头、PICT 前缀与 v1 头部", () => {
    const raw = buildPictV2();
    // 512 字节头 + raw v2
    const with512 = concatBytes([new Uint8Array(512), raw]);
    expect(isPict(with512)).toBe(true);
    const info512 = parsePict(with512);
    expect(info512).not.toBeNull();
    if (info512) {
      expect(info512.version).toBe(2);
      expect(info512.width).toBe(100);
      expect(info512.commands.length).toBe(16);
    }
    // "PICT" 前缀 + raw v2（base=4）
    const withPict = concatBytes([new BeBytes().ascii("PICT").bytes(), raw]);
    expect(isPict(withPict)).toBe(true);
    const infoPict = parsePict(withPict);
    expect(infoPict).not.toBeNull();
    if (infoPict) {
      expect(infoPict.version).toBe(2);
      expect(infoPict.width).toBe(100);
      expect(infoPict.commands.length).toBe(16);
    }
    // "PICT" 前缀 + 512 字节头（base=516）
    const pict512 = concatBytes([
      new BeBytes().ascii("PICT").bytes(),
      new Uint8Array(512),
      raw
    ]);
    expect(isPict(pict512)).toBe(true);
    const infoPict512 = parsePict(pict512);
    expect(infoPict512).not.toBeNull();
    if (infoPict512) {
      expect(infoPict512.version).toBe(2);
      expect(infoPict512.commands.length).toBe(16);
    }
    // v1（raw）
    const v1 = buildPictV1();
    expect(isPict(v1)).toBe(true);
    const infoV1 = parsePict(v1);
    expect(infoV1).not.toBeNull();
    if (infoV1) {
      expect(infoV1.version).toBe(1);
      expect(infoV1.width).toBe(60);
      expect(infoV1.height).toBe(40);
      expect(infoV1.frame).toEqual({ left: 0, top: 0, right: 60, bottom: 40 });
      expect(infoV1.unknownOpcodes).toBe(0);
      expect(infoV1.commands).toEqual([
        { type: "fgColor", r: 0, g: 0, b: 255 },
        { type: "rect", rect: { left: 5, top: 5, right: 55, bottom: 35 }, verb: "frame" },
        { type: "text", x: 5, y: 20, text: "A" }
      ]);
    }
  });

  it("未知 opcode 安全停止并保留已解析命令，损坏数据返回 null 不抛异常", () => {
    const info = parsePict(buildPictUnknown());
    expect(info).not.toBeNull();
    if (!info) return;
    expect(info.unknownOpcodes).toBe(1);
    // 仅保留停止前的 FrameRect
    expect(info.commands).toEqual([
      { type: "rect", rect: { left: 10, top: 10, right: 90, bottom: 50 }, verb: "frame" }
    ]);
    // 损坏 / 空数据
    const bad = new Uint8Array([1, 2, 3, 4, 5]);
    expect(isPict(bad)).toBe(false);
    expect(parsePict(bad)).toBeNull();
    expect(parsePict(new Uint8Array(0))).toBeNull();
    expect(isPict(new Uint8Array(0))).toBe(false);
    // 截断样本不抛异常
    const truncated = buildPictV2().slice(0, 40);
    expect(() => parsePict(truncated)).not.toThrow();
    expect(() => renderPictToCanvas(truncated, 100, 80)).not.toThrow();
  });
});

describe("PICT 光栅化（renderPictToCanvas）", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("无 document 环境返回 null", () => {
    expect(typeof document).toBe("undefined");
    expect(renderPictToCanvas(buildPictV2(), 100, 80)).toBeNull();
  });

  it("按 dpr 上限 2 × scale 创建 canvas 并回放文本/形状/位图", () => {
    const main = fakeCanvas();
    const temp = fakeCanvas();
    let created = 0;
    vi.stubGlobal("window", { devicePixelRatio: 3 });
    vi.stubGlobal("document", {
      createElement: (tag: string) => {
        expect(tag).toBe("canvas");
        const f = created++ === 0 ? main : temp;
        return f.canvas;
      }
    });
    const warnings: Array<{ code: string; message: string }> = [];
    const canvas = renderPictToCanvas(buildPictV2(), 200, 160, {
      scale: 2,
      onWarn: (code, message) => warnings.push({ code, message })
    });
    expect(canvas).toBe(main.canvas);
    // dpr = min(3, 2) = 2；pixelRatio = 2 × 2 = 4
    expect(main.canvas.width).toBe(800);
    expect(main.canvas.height).toBe(640);
    expect(main.style.width).toBe("200px");
    expect(main.style.height).toBe("160px");
    expect(main.style.display).toBe("block");
    expect(warnings.length).toBe(0);
    // 像素比缩放与白底
    expect(main.calls).toContainEqual({ name: "scale", args: [4, 4] });
    expect(main.calls.some((c) => c.name === "set:fillStyle" && c.args[0] === "#ffffff")).toBe(true);
    expect(main.calls).toContainEqual({ name: "fillRect", args: [0, 0, 200, 160] });
    // 目标尺寸与 frame 的映射：200/100 = 2、160/80 = 2
    expect(main.calls).toContainEqual({ name: "scale", args: [2, 2] });
    // frame 平移到原点（left/top 为 0 时 translate 参数为 -0，用数值相等判断）
    expect(main.calls.some((c) => c.name === "translate" && c.args[0] === 0 && c.args[1] === 0)).toBe(true);
    // 文本：LongText "Hi" @ (10,70)，加粗 18px Times
    expect(main.calls).toContainEqual({ name: "fillText", args: ["Hi", 10, 70] });
    expect(main.calls.some((c) => c.name === "set:font" && /bold 18px/.test(String(c.args[0])))).toBe(true);
    // 形状回放：圆角矩形、椭圆、弧、多边形、区域
    expect(main.calls).toContainEqual({ name: "ellipse", args: [60, 40, 20, 20, 0, 0, Math.PI * 2] });
    expect(main.calls.some((c) => c.name === "quadraticCurveTo")).toBe(true);
    expect(main.calls).toContainEqual({ name: "clip", args: [] });
    // 位图：临时 canvas 8×8 写入像素（putImageData），主 ctx.drawImage 到 dst
    expect(temp.calls.some((c) => c.name === "putImageData")).toBe(true);
    expect(main.calls).toContainEqual({
      name: "drawImage",
      args: [temp.canvas, 0, 0, 8, 8, 20, 10, 40, 40]
    });
    // save / restore 平衡
    expect(main.calls.filter((c) => c.name === "save").length).toBe(
      main.calls.filter((c) => c.name === "restore").length
    );
    expect(created).toBe(2);
  });

  it("未知 opcode 触发一次 pict.opcode 告警并绘制已解析部分；尺寸为 0 时用 frame 尺寸", () => {
    const main = fakeCanvas();
    vi.stubGlobal("document", { createElement: () => main.canvas });
    const warnings: Array<{ code: string; message: string }> = [];
    const canvas = renderPictToCanvas(buildPictUnknown(), 0, 0, {
      onWarn: (code, message) => warnings.push({ code, message })
    });
    expect(canvas).toBe(main.canvas);
    // 缺省 scale=1、无 window → dpr=1；尺寸取 frame 100×80
    expect(main.canvas.width).toBe(100);
    expect(main.canvas.height).toBe(80);
    expect(main.style.width).toBe("100px");
    expect(main.style.height).toBe("80px");
    expect(warnings.length).toBe(1);
    expect(warnings[0].code).toBe("pict.opcode");
    // 仅解析出 1 个 FrameRect → stroke 一次；未知之后的命令未执行
    expect(main.calls.filter((c) => c.name === "stroke").length).toBe(1);
    expect(main.calls.filter((c) => c.name === "fill").length).toBe(0);
  });

  it("解析失败（损坏数据）返回 null 且不抛异常", () => {
    const main = fakeCanvas();
    vi.stubGlobal("document", { createElement: () => main.canvas });
    const bad = new Uint8Array([9, 8, 7, 6, 5, 4, 3, 2, 1, 0]);
    expect(renderPictToCanvas(bad, 100, 100)).toBeNull();
    expect(renderPictToCanvas(new Uint8Array(0), 100, 100)).toBeNull();
    // getContext 返回 null 时安全返回 null
    const noCtx = {
      width: 0,
      height: 0,
      style: {} as Record<string, string>,
      getContext: () => null
    } as unknown as HTMLCanvasElement;
    vi.stubGlobal("document", { createElement: () => noCtx });
    expect(renderPictToCanvas(buildPictV2(), 100, 80)).toBeNull();
  });
});

/** 仅用于确保 PictInfo 类型与实现导出兼容（编译期检查，运行期无断言） */
const _pictInfoTypeCheck: PictInfo | null = null;
void _pictInfoTypeCheck;
