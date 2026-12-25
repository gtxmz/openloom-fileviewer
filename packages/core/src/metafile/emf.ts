/** EMF（Enhanced Metafile，MS-EMF）解析：把记录流转换为可序列化的 MetafileCommand 列表 */
import type { MetafileCommand, MetafileInfo, MetafilePoint, MetafileRect } from "./types";
import { ETO_CLIPPED, ETO_OPAQUE } from "./types";
import { ByteReader, decodeAnsiBytes, decodeUtf16Le, round2 } from "./util";

/** EMR_HEADER.dSignature：" EMF"（小端 u32） */
const EMF_SIGNATURE = 0x464d4520;

/** 记录类型到多边形命令类型的映射（32 位记录 2-6，16 位记录 85-89） */
const POLY_TYPES: Record<number, "polyBezier" | "polygon" | "polyline" | "polyBezierTo" | "polyLineTo"> = {
  2: "polyBezier",
  3: "polygon",
  4: "polyline",
  5: "polyBezierTo",
  6: "polyLineTo",
  85: "polyBezier",
  86: "polygon",
  87: "polyline",
  88: "polyBezierTo",
  89: "polyLineTo"
};

/** 已知但暂不绘制、不计入 unknownRecords 的 EMF 记录类型 */
function isKnownIgnoredRecord(iType: number): boolean {
  if (iType >= 59 && iType <= 68) return iType === 65 || iType === 66 || iType === 67; // 仅 FLATTENPATH / WIDENPATH / SELECTCLIPPATH 暂不绘制；路径括号与 FILL/STROKE 记录已实现
  if (iType >= 92 && iType <= 94) return true; // POLYDRAW16 / CREATEMONOBRUSH / CREATEDIBPATTERNBRUSHPT
  if (iType >= 98 && iType <= 113) return true; // ICM / OpenGL / ESCAPE 等设置类
  if (iType >= 117 && iType <= 122) return iType !== 118; // 调色板 / 其他扩展设置；118 GRADIENTFILL 已实现
  switch (iType) {
    case 13: // SETBRUSHORGEX
    case 15: // SETPIXELV
    case 16: // SETMAPPERFLAGS
    case 20: // SETROP2
    case 21: // SETSTRETCHBLTMODE
    case 23: // SETCOLORADJUSTMENT
    case 26: // OFFSETCLIPRGN
    case 28: // SETMETARGN
    case 31: // SCALEVIEWPORTEXTEX
    case 32: // SCALEWINDOWEXTEX
    case 41: // ANGLEARC
    case 48: // SELECTPALETTE
    case 49: // CREATEPALETTE
    case 50: // SETPALETTEENTRIES
    case 51: // RESIZEPALETTE
    case 52: // REALIZEPALETTE
    case 53: // EXTFLOODFILL
    case 55: // ARCTO
    case 56: // POLYDRAW
    case 57: // SETARCDIRECTION
    case 58: // SETMITERLIMIT
    case 70: // GDICOMMENT
    case 115: // SETLAYOUT
      return true;
    default:
      return false;
  }
}

/** 判断数据是否为 EMF（EMR_HEADER + 签名 " EMF"） */
export function isEmf(data: Uint8Array): boolean {
  if (!data || data.length < 88) return false;
  const r = new ByteReader(data);
  if (r.u32le(0) !== 1) return false;
  const size = r.u32le(4);
  if (size < 88 || size > data.length) return false;
  return r.u32le(40) === EMF_SIGNATURE;
}

/** 解析 EMF 数据；非 EMF 或头部非法返回 null */
export function parseEmf(data: Uint8Array): MetafileInfo | null {
  if (!isEmf(data)) return null;
  const r = new ByteReader(data);
  const end = data.length;

  // EMR_HEADER：rclBounds@8（设备单位）、rclFrame@24（0.01mm）
  const bL = r.i32le(8);
  const bT = r.i32le(12);
  const bR = r.i32le(16);
  const bB = r.i32le(20);
  const fL = r.i32le(24);
  const fT = r.i32le(28);
  const fR = r.i32le(32);
  const fB = r.i32le(36);
  const boundsW = bR - bL;
  const boundsH = bB - bT;
  const frameW = ((fR - fL) / 2540) * 96;
  const frameH = ((fB - fT) / 2540) * 96;
  const rawWidth = frameW > 0 ? frameW : boundsW > 0 ? boundsW : 0;
  const rawHeight = frameH > 0 ? frameH : boundsH > 0 ? boundsH : 0;
  if (!(rawWidth > 0) || !(rawHeight > 0)) return null;
  const width = round2(rawWidth);
  const height = round2(rawHeight);
  const bounds: MetafileRect =
    boundsW > 0 && boundsH > 0
      ? { left: bL, top: bT, right: bR, bottom: bB }
      : { left: 0, top: 0, right: width, bottom: height };

  const commands: MetafileCommand[] = [];
  let unknownRecords = 0;

  // 对象表与当前字体字符集（仅用于 EXTTEXTOUTA 的 ANSI 字节解码）
  const objects = new Map<number, { kind: "pen" | "brush" | "font"; charset: number }>();
  let currentCharset = 0;

  let off = Math.max(88, r.u32le(4));
  let guard = 0;
  while (off + 8 <= end && guard++ < 2_000_000) {
    const iType = r.u32le(off);
    const nSize = r.u32le(off + 4);
    if (nSize < 8 || off + nSize > end) break;
    const recEnd = off + nSize;

    // 记录内相对偏移读取（rel 相对于整条记录起点）
    const U = (rel: number): number => r.u32le(off + rel);
    const I = (rel: number): number => r.i32le(off + rel);
    const F = (rel: number): number => r.f32le(off + rel);
    const fits = (rel: number, len: number): boolean => rel >= 0 && rel + len <= nSize;

    const readPoints32 = (count: number, start: number): MetafilePoint[] | null => {
      if (count > 500_000 || !fits(start, count * 8)) return null;
      const pts: MetafilePoint[] = new Array(count);
      for (let i = 0; i < count; i++) {
        const o = off + start + i * 8;
        pts[i] = { x: r.i32le(o), y: r.i32le(o + 4) };
      }
      return pts;
    };
    const readPoints16 = (count: number, start: number): MetafilePoint[] | null => {
      if (count > 500_000 || !fits(start, count * 4)) return null;
      const pts: MetafilePoint[] = new Array(count);
      for (let i = 0; i < count; i++) {
        const o = off + start + i * 4;
        pts[i] = { x: r.i16le(o), y: r.i16le(o + 2) };
      }
      return pts;
    };
    /** 解析 RGNDATA 头后的 RECTL 列表（RGNDATA：32 字节头 + CountRects×RECTL 16 字节） */
    const readRgnRects = (rgnStart: number, cbRgnData: number): MetafileRect[] => {
      if (cbRgnData < 32 || !fits(rgnStart, 32)) return [];
      const available = Math.min(cbRgnData, nSize - rgnStart);
      const nCount = r.u32le(off + rgnStart + 8);
      const maxBySize = Math.floor((available - 32) / 16);
      const n = Math.min(nCount, maxBySize, 1024);
      if (!(n > 0)) return [];
      const rects: MetafileRect[] = [];
      for (let i = 0; i < n; i++) {
        const o = off + rgnStart + 32 + i * 16;
        rects.push({ left: r.i32le(o), top: r.i32le(o + 4), right: r.i32le(o + 8), bottom: r.i32le(o + 12) });
      }
      return rects;
    };
    /**
     * 读取 EMR_BITBLT / EMR_STRETCHBLT / EMR_ALPHABLEND 的 DIB（BMI + 像素）并推成 dibBits 命令。
     * 无像素数据（cbBitsSrc 为 0 或偏移越界）时直接跳过。
     */
    const pushEmfDib = (
      x: number,
      y: number,
      w: number,
      h: number,
      xSrc: number,
      ySrc: number,
      sw: number,
      sh: number,
      offBmiSrc: number,
      cbBmiSrc: number,
      offBitsSrc: number,
      cbBitsSrc: number,
      extra?: { alpha?: number; alphaFormat?: number }
    ): void => {
      if (cbBmiSrc < 40 || !fits(offBmiSrc, cbBmiSrc)) return;
      const bmi = r.slice(off + offBmiSrc, cbBmiSrc);
      if (bmi.length < 40) return;
      const bmiReader = new ByteReader(bmi);
      const bw = Math.abs(bmiReader.i32le(4));
      const bh = Math.abs(bmiReader.i32le(8));
      if (!(bw > 0) || !(bh > 0)) return;
      if (offBitsSrc <= 0 || cbBitsSrc <= 0 || !fits(offBitsSrc, cbBitsSrc)) return;
      const bits = r.slice(off + offBitsSrc, cbBitsSrc);
      if (bits.length === 0) return;
      const combined = new Uint8Array(bmi.length + bits.length);
      combined.set(bmi, 0);
      combined.set(bits, bmi.length);
      // 目标矩形（负宽高表示翻转，归一为正宽高）
      let dx = x;
      let dy = y;
      let dw = w;
      let dh = h;
      if (dw < 0) {
        dx += dw;
        dw = -dw;
      }
      if (dh < 0) {
        dy += dh;
        dh = -dh;
      }
      if (!(dw > 0)) dw = Math.abs(sw) > 0 ? Math.abs(sw) : bw;
      if (!(dh > 0)) dh = Math.abs(sh) > 0 ? Math.abs(sh) : bh;
      if (!(dw > 0) || !(dh > 0)) return;
      let src: MetafileRect | undefined;
      const aw = Math.abs(sw);
      const ah = Math.abs(sh);
      if (aw > 0 && ah > 0) {
        let sx = sw < 0 ? xSrc + sw : xSrc;
        let sy = sh < 0 ? ySrc + sh : ySrc;
        sx = Math.max(0, Math.min(sx, bw));
        sy = Math.max(0, Math.min(sy, bh));
        const cw = Math.max(0, Math.min(aw, bw - sx));
        const ch = Math.max(0, Math.min(ah, bh - sy));
        if (cw > 0 && ch > 0 && !(sx === 0 && sy === 0 && cw === bw && ch === bh)) {
          src = { left: sx, top: sy, right: sx + cw, bottom: sy + ch };
        }
      }
      const cmd: Extract<MetafileCommand, { type: "dibBits" }> = {
        type: "dibBits",
        x: dx,
        y: dy,
        width: dw,
        height: dh,
        dib: combined,
        src
      };
      if (extra && extra.alpha !== undefined) cmd.alpha = extra.alpha;
      if (extra && extra.alphaFormat !== undefined) cmd.alphaFormat = extra.alphaFormat;
      commands.push(cmd);
    };

    switch (iType) {
      // ---- 32 位点序列：POLYBEZIER / POLYGON / POLYLINE / POLYBEZIERTO / POLYLINETO ----
      case 2:
      case 3:
      case 4:
      case 5:
      case 6: {
        if (!fits(28, 0)) break;
        const pts = readPoints32(U(24), 28);
        if (pts) commands.push({ type: POLY_TYPES[iType], points: pts } as MetafileCommand);
        break;
      }
      // ---- POLYPOLYLINE(7) / POLYPOLYGON(8)（32 位计数）----
      case 7:
      case 8: {
        if (!fits(32, 0)) break;
        const nPolys = U(24);
        if (nPolys < 1 || nPolys > 10_000 || !fits(32, nPolys * 4)) break;
        const counts: number[] = new Array(nPolys);
        let total = 0;
        for (let i = 0; i < nPolys; i++) {
          const c = U(32 + i * 4);
          if (c > 500_000) {
            total = 500_001;
            break;
          }
          counts[i] = c;
          total += c;
          if (total > 500_000) break;
        }
        if (total > 500_000) break;
        const pts = readPoints32(total, 32 + nPolys * 4);
        if (!pts) break;
        let idx = 0;
        for (const c of counts) {
          const sub = pts.slice(idx, idx + c);
          idx += c;
          if (sub.length >= 2) {
            commands.push({ type: iType === 7 ? "polyline" : "polygon", points: sub });
          }
        }
        break;
      }
      // ---- 16 位 POINTS 序列：POLYBEZIER16(85) / POLYGON16(86) / POLYLINE16(87) / POLYBEZIERTO16(88) / POLYLINETO16(89) ----
      case 85:
      case 86:
      case 87:
      case 88:
      case 89: {
        if (!fits(28, 0)) break;
        const pts = readPoints16(U(24), 28);
        if (pts) commands.push({ type: POLY_TYPES[iType], points: pts } as MetafileCommand);
        break;
      }
      // ---- POLYPOLYLINE16(90) / POLYPOLYGON16(91)：counts 可能是 u32 或 u16（含 4 字节对齐变体）----
      case 90:
      case 91: {
        if (!fits(32, 0)) break;
        const nPolys = U(24);
        const nPts = U(28);
        if (nPolys < 1 || nPolys > 10_000 || nPts > 500_000) break;
        const counts: number[] = new Array(nPolys);
        let ptsStart = -1;
        if (32 + nPolys * 4 + nPts * 4 <= nSize) {
          ptsStart = 32 + nPolys * 4;
          for (let i = 0; i < nPolys; i++) counts[i] = U(32 + i * 4);
        } else if (32 + nPolys * 2 + nPts * 4 <= nSize) {
          ptsStart = 32 + nPolys * 2;
          for (let i = 0; i < nPolys; i++) counts[i] = r.u16le(off + 32 + i * 2);
        } else {
          const aligned = 32 + ((nPolys * 2 + 3) & ~3);
          if (aligned + nPts * 4 > nSize) break;
          ptsStart = aligned;
          for (let i = 0; i < nPolys; i++) counts[i] = r.u16le(off + 32 + i * 2);
        }
        let total = 0;
        for (const c of counts) {
          if (c > 500_000) {
            total = 500_001;
            break;
          }
          total += c;
          if (total > 500_000) break;
        }
        if (total > 500_000) break;
        const pts = readPoints16(Math.min(total, nPts), ptsStart);
        if (!pts) break;
        let idx = 0;
        for (const c of counts) {
          const sub = pts.slice(idx, idx + c);
          idx += c;
          if (sub.length >= 2) {
            commands.push({ type: iType === 90 ? "polyline" : "polygon", points: sub });
          }
        }
        break;
      }

      // ---- 窗口 / 视口映射 ----
      case 9:
        commands.push({ type: "setWindowExt", cx: I(8), cy: I(12) });
        break;
      case 10:
        commands.push({ type: "setWindowOrg", x: I(8), y: I(12) });
        break;
      case 11:
        commands.push({ type: "setViewportExt", cx: I(8), cy: I(12) });
        break;
      case 12:
        commands.push({ type: "setViewportOrg", x: I(8), y: I(12) });
        break;
      case 17:
        commands.push({ type: "setMapMode", mode: U(8) });
        break;
      case 18:
        commands.push({ type: "setBkMode", mode: U(8) });
        break;
      case 19:
        commands.push({ type: "setPolyFillMode", mode: U(8) });
        break;
      case 22:
        commands.push({ type: "setTextAlign", align: U(8) });
        break;
      case 24:
        commands.push({ type: "setTextColor", color: U(8) });
        break;
      case 25:
        commands.push({ type: "setBkColor", color: U(8) });
        break;
      case 27:
        commands.push({ type: "moveTo", x: I(8), y: I(12) });
        break;
      case 29:
        commands.push({ type: "excludeClipRect", left: I(8), top: I(12), right: I(16), bottom: I(20) });
        break;
      case 30:
        commands.push({ type: "intersectClipRect", left: I(8), top: I(12), right: I(16), bottom: I(20) });
        break;
      case 33:
        commands.push({ type: "save" });
        break;
      case 34:
        commands.push({ type: "restore", offset: I(8) });
        break;
      case 35:
        commands.push({
          type: "setWorldTransform",
          m11: F(8),
          m12: F(12),
          m21: F(16),
          m22: F(20),
          dx: F(24),
          dy: F(28)
        });
        break;
      case 36:
        commands.push({
          type: "modifyWorldTransform",
          m11: F(8),
          m12: F(12),
          m21: F(16),
          m22: F(20),
          dx: F(24),
          dy: F(28),
          mode: U(32)
        });
        break;

      // ---- 对象表 ----
      case 37: {
        // SELECTOBJECT：0x80000000 位表示系统保留对象（忽略）
        const ih = U(8);
        if ((ih & 0x80000000) === 0) {
          const entry = objects.get(ih);
          if (entry) {
            if (entry.kind === "font") currentCharset = entry.charset;
            commands.push({ type: "selectObject", index: ih });
          }
        }
        break;
      }
      case 38: {
        // CREATEPEN：ih@8、lopnStyle@12、lopnWidth.x@16、lopnColor@24
        const ih = U(8);
        objects.set(ih, { kind: "pen", charset: 0 });
        commands.push({ type: "createPen", index: ih, style: U(12), width: Math.abs(I(16)), color: U(24) });
        break;
      }
      case 39: {
        // CREATEBRUSHINDIRECT：ih@8、lbStyle@12、lbColor@16、lbHatch@20
        const ih = U(8);
        objects.set(ih, { kind: "brush", charset: 0 });
        commands.push({ type: "createBrush", index: ih, style: U(12), color: U(16), hatch: U(20) });
        break;
      }
      case 40: {
        const ih = U(8);
        if ((ih & 0x80000000) === 0) {
          objects.delete(ih);
          commands.push({ type: "deleteObject", index: ih });
        }
        break;
      }
      case 95: {
        // EXTCREATEPEN：ih@8、EXTLOGPEN.elpPenStyle@28、elpWidth@32、elpColor@40
        const ih = U(8);
        objects.set(ih, { kind: "pen", charset: 0 });
        commands.push({ type: "createPen", index: ih, style: U(28), width: Math.abs(I(32)), color: U(40) });
        break;
      }

      // ---- 图形 ----
      case 42:
        commands.push({ type: "ellipse", left: I(8), top: I(12), right: I(16), bottom: I(20) });
        break;
      case 43:
        commands.push({ type: "rectangle", left: I(8), top: I(12), right: I(16), bottom: I(20) });
        break;
      case 44:
        commands.push({
          type: "roundRect",
          left: I(8),
          top: I(12),
          right: I(16),
          bottom: I(20),
          cornerW: Math.abs(I(24)),
          cornerH: Math.abs(I(28))
        });
        break;
      case 45:
      case 46:
      case 47: {
        const rect = { left: I(8), top: I(12), right: I(16), bottom: I(20) };
        const startX = I(24);
        const startY = I(28);
        const endX = I(32);
        const endY = I(36);
        if (iType === 45) commands.push({ type: "arc", ...rect, startX, startY, endX, endY });
        else if (iType === 46) commands.push({ type: "chord", ...rect, startX, startY, endX, endY });
        else commands.push({ type: "pie", ...rect, startX, startY, endX, endY });
        break;
      }
      case 54:
        commands.push({ type: "lineTo", x: I(8), y: I(12) });
        break;

      // ---- 路径括号与路径填充（MS-EMF 2.3.10，均无参数，仅 Type+Size）----
      case 59: // EMR_BEGINPATH
        commands.push({ type: "beginPath" });
        break;
      case 60: // EMR_ENDPATH
        commands.push({ type: "endPath" });
        break;
      case 61: // EMR_CLOSEFIGURE
        commands.push({ type: "closeFigure" });
        break;
      case 62: // EMR_FILLPATH
        commands.push({ type: "fillPath" });
        break;
      case 63: // EMR_STROKEANDFILLPATH
        commands.push({ type: "strokeAndFillPath" });
        break;
      case 64: // EMR_STROKEPATH
        commands.push({ type: "strokePath" });
        break;
      case 68: // EMR_ABORTPATH
        commands.push({ type: "abortPath" });
        break;

      // ---- 区域绘制（RgnData 为 RGNDATA：32 字节头 + CountRects×RECTL）----
      case 71: { // EMR_FILLRGN：Bounds@8..24、RgnDataSize@24、ihBrush@28、RgnData@32
        if (!fits(32, 0)) break;
        const rects = readRgnRects(32, U(24));
        if (rects.length > 0) commands.push({ type: "fillRgn", rects, index: U(28) });
        break;
      }
      case 72: { // EMR_FRAMERGN：Bounds@8..24、RgnDataSize@24、ihBrush@28、Width@32、Height@36、RgnData@40
        if (!fits(40, 0)) break;
        const rects = readRgnRects(40, U(24));
        if (rects.length > 0) {
          commands.push({ type: "frameRgn", rects, index: U(28), width: Math.abs(I(32)), height: Math.abs(I(36)) });
        }
        break;
      }
      case 73: // EMR_INVERTRGN：Bounds@8..24、RgnDataSize@24、RgnData@28
      case 74: { // EMR_PAINTRGN：Bounds@8..24、RgnDataSize@24、RgnData@28
        if (!fits(28, 0)) break;
        const rects = readRgnRects(28, U(24));
        if (rects.length > 0) {
          if (iType === 73) commands.push({ type: "invertRgn", rects });
          else commands.push({ type: "paintRgn", rects });
        }
        break;
      }

      // ---- 渐变填充：EMR_GRADIENTFILL(118)：Bounds@8..24、nVer@24、nTri@28、ulMode@32、TriVertex[]@36 ----
      case 118: {
        if (!fits(36, 0)) break;
        const nVer = U(24);
        const nTri = U(28);
        const ulMode = U(32);
        if (nVer > 10_000 || nTri > 10_000 || !fits(36, nVer * 16)) break;
        const rawV: Array<{ x: number; y: number; r: number; g: number; b: number }> = new Array(nVer);
        let maxComp = 0;
        for (let i = 0; i < nVer; i++) {
          const o = 36 + i * 16;
          const rv = r.u16le(off + o + 8);
          const gv = r.u16le(off + o + 10);
          const bv = r.u16le(off + o + 12);
          rawV[i] = { x: I(o), y: I(o + 4), r: rv, g: gv, b: bv };
          if (rv > maxComp) maxComp = rv;
          if (gv > maxComp) maxComp = gv;
          if (bv > maxComp) maxComp = bv;
        }
        // TriVertex 颜色为 Color16（0x0000..0xFF00）；兼容 0..255 写法：任一分量 >255 时统一除以 256
        const scale16 = maxComp > 255;
        const vertices = rawV.map((v) => {
          const cr = scale16 ? Math.min(255, Math.round(v.r / 256)) : Math.min(255, v.r);
          const cg = scale16 ? Math.min(255, Math.round(v.g / 256)) : Math.min(255, v.g);
          const cb = scale16 ? Math.min(255, Math.round(v.b / 256)) : Math.min(255, v.b);
          return { x: v.x, y: v.y, color: cr | (cg << 8) | (cb << 16) };
        });
        // VertexIndexes 紧随 TriVertex 之后；Alpha 字段忽略
        const idxStart = 36 + nVer * 16;
        let rects: Array<{ upperLeft: number; lowerRight: number }> | undefined;
        let triangles: Array<{ v1: number; v2: number; v3: number }> | undefined;
        if (ulMode === 2) {
          // TRIANGLE：nTri × GradientTriangle（12 字节：Vertex1/2/3 u32）
          if (nTri > 0 && fits(idxStart, nTri * 12)) {
            triangles = new Array(nTri);
            for (let i = 0; i < nTri; i++) {
              const o = idxStart + i * 12;
              triangles[i] = { v1: U(o), v2: U(o + 4), v3: U(o + 8) };
            }
          }
        } else if (ulMode === 0 || ulMode === 1) {
          // RECT_H / RECT_V：nTri × GradientRectangle（8 字节：upperLeft/lowerRight u32），随后 nTri×4 字节 VertexPadding 忽略
          if (nTri > 0 && fits(idxStart, nTri * 8)) {
            rects = new Array(nTri);
            for (let i = 0; i < nTri; i++) {
              const o = idxStart + i * 8;
              rects[i] = { upperLeft: U(o), lowerRight: U(o + 4) };
            }
          }
        }
        commands.push({
          type: "gradientFill",
          mode: ulMode,
          vertices,
          rects,
          triangles,
          bounds: { left: I(8), top: I(12), right: I(16), bottom: I(20) }
        });
        break;
      }

      // ---- 文本 ----
      case 82: {
        // EXTCREATEFONTINDIRECTW：ih@8，LOGFONTW@12（faceName 在记录偏移 40，WCHAR[32]）
        const ih = U(8);
        const height = I(12);
        const width = I(16);
        const escapement = I(20);
        const orientation = I(24);
        const weight = I(28);
        const italic = r.u8(off + 32) !== 0;
        const underline = r.u8(off + 33) !== 0;
        const strikeOut = r.u8(off + 34) !== 0;
        const charset = r.u8(off + 35);
        let faceName = "";
        const maxBytes = Math.min(64, nSize - 40);
        const wcharCount = Math.floor(Math.max(0, maxBytes) / 2);
        for (let i = 0; i < wcharCount; i++) {
          const c = r.u16le(off + 40 + i * 2);
          if (c === 0) break;
          faceName += String.fromCharCode(c);
        }
        objects.set(ih, { kind: "font", charset });
        commands.push({
          type: "createFont",
          index: ih,
          height,
          width,
          escapement,
          orientation,
          weight,
          italic,
          underline,
          strikeOut,
          charset,
          faceName
        });
        break;
      }
      case 83:
      case 84: {
        // EXTTEXTOUTA(83) / EXTTEXTOUTW(84)：EmrText 起点 36（ptlReference、nChars、offString、fOptions、rcl、offDx）
        if (!fits(36, 40)) break;
        const x = r.i32le(off + 36);
        const y = r.i32le(off + 40);
        const nChars = U(44);
        const offString = U(48);
        const fOptions = U(52);
        if (nChars === 0 || nChars > 1_000_000) break;
        const rect: MetafileRect = { left: I(56), top: I(60), right: I(64), bottom: I(68) };
        let text = "";
        if (iType === 84) {
          if (offString + nChars * 2 > nSize) break;
          text = decodeUtf16Le(data, off + offString, Math.min(nChars, 100_000));
        } else {
          if (offString + nChars > nSize) break;
          text = decodeAnsiBytes(data.subarray(off + offString, off + offString + Math.min(nChars, 100_000)), currentCharset);
        }
        if (!text) break;
        if ((fOptions & (ETO_OPAQUE | ETO_CLIPPED)) !== 0) {
          commands.push({ type: "text", x, y, text, options: fOptions, rect });
        } else {
          commands.push({ type: "text", x, y, text, options: fOptions });
        }
        break;
      }
      case 96:
      case 97: {
        // POLYTEXTOUTA(96) / POLYTEXTOUTW(97)：cStrings@36，aEmrText@40 起每项 40 字节
        if (!fits(40, 0)) break;
        const cStrings = U(36);
        if (cStrings === 0 || cStrings > 1000) break;
        for (let i = 0; i < cStrings; i++) {
          const b = 40 + i * 40;
          if (!fits(b, 40)) break;
          const x = r.i32le(off + b);
          const y = r.i32le(off + b + 4);
          const nChars = r.u32le(off + b + 8);
          const offStr = r.u32le(off + b + 12);
          const opts = r.u32le(off + b + 16);
          const rect: MetafileRect = {
            left: r.i32le(off + b + 20),
            top: r.i32le(off + b + 24),
            right: r.i32le(off + b + 28),
            bottom: r.i32le(off + b + 32)
          };
          if (nChars === 0 || nChars > 100_000) continue;
          let text = "";
          if (iType === 97) {
            if (offStr + nChars * 2 > nSize) continue;
            text = decodeUtf16Le(data, off + offStr, nChars);
          } else {
            if (offStr + nChars > nSize) continue;
            text = decodeAnsiBytes(data.subarray(off + offStr, off + offStr + nChars), currentCharset);
          }
          if (!text) continue;
          if ((opts & (ETO_OPAQUE | ETO_CLIPPED)) !== 0) commands.push({ type: "text", x, y, text, options: opts, rect });
          else commands.push({ type: "text", x, y, text, options: opts });
        }
        break;
      }

      // ---- 裁剪区域 ----
      case 75: {
        // EXTSELECTCLIPRGN：RgnDataSize@8、RegionMode@12、RgnData@16（RGNDATA：32 字节头 + 若干 RECTL）
        const cbRgnData = U(8);
        const mode = U(12);
        const rects = readRgnRects(16, cbRgnData);
        if (rects.length > 0) commands.push({ type: "extSelectClipRgn", rects, mode });
        break;
      }

      // ---- 位图：SETDIBITSTODEVICE(80) / STRETCHDIBITS(81) ----
      // 80 无目标尺寸字段（目标尺寸取 cxSrc/cySrc，BitmapBuffer 起于记录偏移 76）；
      // 81 有 cxDest@72、cyDest@76（BitmapBuffer 起于记录偏移 80）。
      case 80:
      case 81: {
        const headerLen = iType === 80 ? 76 : 80;
        if (!fits(24, headerLen - 24)) break;
        const xDest = I(24);
        const yDest = I(28);
        const xSrc = I(32);
        const ySrc = I(36);
        const cxSrc = I(40);
        const cySrc = I(44);
        const offBmiSrc = U(48);
        const cbBmiSrc = U(52);
        const offBitsSrc = U(56);
        const cbBitsSrc = U(60);
        const cxDest = iType === 80 ? cxSrc : I(72);
        const cyDest = iType === 80 ? cySrc : I(76);
        if (cbBmiSrc < 40 || offBmiSrc + cbBmiSrc > nSize) break;
        const bmi = r.slice(off + offBmiSrc, cbBmiSrc);
        if (bmi.length < 40) break;
        const bmiReader = new ByteReader(bmi);
        const bw = bmiReader.i32le(4);
        const bh = Math.abs(bmiReader.i32le(8));
        if (!(bw > 0) || !(bh > 0)) break;
        // 位图数据：cbBitsSrc 优先；未给出时取记录剩余部分
        const maxBits = nSize - offBitsSrc;
        const bitsLen = cbBitsSrc > 0 ? Math.min(cbBitsSrc, maxBits) : maxBits;
        let bits: Uint8Array = new Uint8Array(0);
        if (offBitsSrc > 0 && bitsLen > 0 && offBitsSrc + bitsLen <= nSize) {
          bits = r.slice(off + offBitsSrc, bitsLen);
        }
        const combined = new Uint8Array(bmi.length + bits.length);
        combined.set(bmi, 0);
        combined.set(bits, bmi.length);
        // 目标矩形宽高带符号：负值表示从 (xDest, yDest) 向反方向延伸（Office 打印 EMF 用负 cyDest 配合负 windowExt 实现 Y 轴翻转）
        let dx = xDest;
        let dy = yDest;
        let tw = cxDest !== 0 ? Math.abs(cxDest) : Math.abs(cxSrc);
        let th = cyDest !== 0 ? Math.abs(cyDest) : Math.abs(cySrc);
        if (cxDest < 0) dx += cxDest;
        if (cyDest < 0) dy += cyDest;
        if (!(tw > 0)) tw = bw;
        if (!(th > 0)) th = bh;
        let src: MetafileRect | undefined;
        const sw = Math.abs(cxSrc);
        const sh = Math.abs(cySrc);
        if (sw > 0 && sh > 0 && (xSrc !== 0 || ySrc !== 0 || sw !== bw || sh !== bh)) {
          let sx = xSrc;
          let sy = ySrc;
          if (cxSrc < 0) sx = xSrc + cxSrc;
          if (cySrc < 0) sy = ySrc + cySrc;
          sx = Math.max(0, Math.min(sx, bw));
          sy = Math.max(0, Math.min(sy, bh));
          const cw = Math.max(0, Math.min(sw, bw - sx));
          const ch = Math.max(0, Math.min(sh, bh - sy));
          if (cw > 0 && ch > 0) src = { left: sx, top: sy, right: sx + cw, bottom: sy + ch };
        }
        commands.push({
          type: "dibBits",
          x: dx,
          y: dy,
          width: tw,
          height: th,
          dib: combined,
          src
        });
        break;
      }

      // ---- 位图位块传输：BITBLT(76) / STRETCHBLT(77) / ALPHABLEND(114) ----
      case 76:
      case 77: {
        // 共同字段：xDest@24、yDest@28、cxDest@32、cyDest@36、xSrc@44、ySrc@48、offBmiSrc@84、cbBmiSrc@88、offBitsSrc@92、cbBitsSrc@96
        // BITBLT 固定头 100 字节（无 cxSrc/cySrc，源区域与目标同尺寸）；STRETCHBLT 固定头 108 字节（cxSrc@100、cySrc@104）
        if (iType === 76 ? !fits(100, 0) : !fits(108, 0)) break;
        const xDest = I(24);
        const yDest = I(28);
        const cxDest = I(32);
        const cyDest = I(36);
        const xSrc = I(44);
        const ySrc = I(48);
        const offBmiSrc = U(84);
        const cbBmiSrc = U(88);
        const offBitsSrc = U(92);
        const cbBitsSrc = U(96);
        const cxSrc = iType === 77 ? I(100) : cxDest;
        const cySrc = iType === 77 ? I(104) : cyDest;
        pushEmfDib(xDest, yDest, cxDest, cyDest, xSrc, ySrc, cxSrc, cySrc, offBmiSrc, cbBmiSrc, offBitsSrc, cbBitsSrc);
        break;
      }
      case 114: {
        // EMR_ALPHABLEND：xDest@24、yDest@28、cxDest@32、cyDest@36、
        // BlendFunction@40（BlendOp u8@40、BlendFlags u8@41、SrcConstantAlpha u8@42、AlphaFormat u8@43）、
        // xSrc@44、ySrc@48、XformSrc@52..76、BkColorSrc@76、UsageSrc@80、
        // offBmiSrc@84、cbBmiSrc@88、offBitsSrc@92、cbBitsSrc@96、cxSrc@100、cySrc@104、BitmapBuffer@108
        if (!fits(108, 0)) break;
        const xDest = I(24);
        const yDest = I(28);
        const cxDest = I(32);
        const cyDest = I(36);
        const srcConstantAlpha = r.u8(off + 42);
        const alphaFormat = r.u8(off + 43);
        const xSrc = I(44);
        const ySrc = I(48);
        const offBmiSrc = U(84);
        const cbBmiSrc = U(88);
        const offBitsSrc = U(92);
        const cbBitsSrc = U(96);
        const cxSrc = I(100);
        const cySrc = I(104);
        // SrcConstantAlpha 为 0 时按 GDI 常见约定视为不透明（255）
        pushEmfDib(xDest, yDest, cxDest, cyDest, xSrc, ySrc, cxSrc, cySrc, offBmiSrc, cbBmiSrc, offBitsSrc, cbBitsSrc, {
          alpha: srcConstantAlpha === 0 ? 255 : srcConstantAlpha,
          alphaFormat
        });
        break;
      }

      case 14:
        // EOF：记录遍历结束后统一退出（见循环末尾判断）
        break;

      default:
        if (!isKnownIgnoredRecord(iType)) unknownRecords++;
        break;
    }
    if (iType === 14) break;
    off = recEnd;
  }

  return { kind: "emf", width, height, commands, unknownRecords, bounds };
}
