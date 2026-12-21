/**
 * WMF（Windows Metafile，MS-WMF）解析：把记录流转换为可序列化的 MetafileCommand 列表。
 *
 * 关于路径记录：MS-WMF 2.1.1.1 RecordType 枚举中不存在路径括号记录（META_BEGINPATH / META_ENDPATH /
 * META_CLOSEFIGURE / META_FILLPATH / META_STROKEANDFILLPATH / META_STROKEPATH / META_ABORTPATH 等均属
 * EMF/GDI 路径记录，不在 WMF 标准内），故本解析器只按标准 function 值处理；WMF 的路径语义由
 * META_MOVETO / META_LINETO / META_POLYLINE / META_POLYGON 组合表达。未知 function 仍计入 unknownRecords。
 */
import type { MetafileCommand, MetafileInfo, MetafilePoint, MetafileRect } from "./types";
import { ByteReader, decodeAnsiBytes, encodeBase64, round2 } from "./util";

/** 可放置（placeable）WMF 的头部魔数 */
const WMF_PLACEABLE_KEY = 0x9ac6cdd7;

/** 已知但暂不绘制、不计入 unknownRecords 的 WMF 记录（function 字段） */
function isKnownIgnoredFunction(fn: number): boolean {
  switch (fn) {
    case 0x0035: // REALIZEPALETTE
    case 0x0037: // SETPALENTRIES
    case 0x00f7: // CREATEPALETTE
    case 0x0104: // SETROP2
    case 0x0105: // SETRELABS
    case 0x0107: // SETSTRETCHBLTMODE
    case 0x0108: // SETTEXTCHAREXTRA
    case 0x0139: // RESIZEPALETTE
    case 0x0142: // DIBCREATEPATTERNBRUSH
    case 0x0149: // SETLAYOUT
    case 0x01f9: // CREATEPATTERNBRUSH
    case 0x020a: // SETTEXTJUSTIFICATION
    case 0x020f: // OFFSETWINDOWORG
    case 0x0211: // OFFSETVIEWPORTORG
    case 0x0220: // OFFSETCLIPRGN
    case 0x0231: // SETMAPPERFLAGS
    case 0x0234: // SELECTPALETTE
    case 0x0410: // SCALEWINDOWEXT
    case 0x0412: // SCALEVIEWPORTEXT
    case 0x0419: // FLOODFILL
    case 0x041f: // SETPIXEL
    case 0x0436: // ANIMATEPALETTE
    case 0x0548: // EXTFLOODFILL
    case 0x061d: // PATBLT
    case 0x0626: // ESCAPE
      return true;
    default:
      return false;
  }
}

/** 判断数据是否为 WMF（placeable 魔数或标准 WMF 头 01 00 09 00 / 02 00 09 00） */
export function isWmf(data: Uint8Array): boolean {
  if (!data || data.length < 18) return false;
  const r = new ByteReader(data);
  if (data.length >= 22 && r.u32le(0) === WMF_PLACEABLE_KEY) return true;
  const type = r.u16le(0);
  return (type === 1 || type === 2) && r.u16le(2) === 9;
}

/** 解析 WMF 数据；非 WMF 或头部非法返回 null */
export function parseWmf(data: Uint8Array): MetafileInfo | null {
  if (!data || data.length < 18) return null;
  const r = new ByteReader(data);
  const end = data.length;

  let pos = 0;
  let placeableBounds: MetafileRect | null = null;
  let inch = 0;
  if (data.length >= 22 && r.u32le(0) === WMF_PLACEABLE_KEY) {
    // META_PLACEABLE：key u32、hmf i16、bbox（left/top/right/bottom 各 i16）、inch u16、reserved u32、checksum u16
    placeableBounds = { left: r.i16le(6), top: r.i16le(8), right: r.i16le(10), bottom: r.i16le(12) };
    inch = r.u16le(14);
    pos = 22;
  }
  if (pos + 18 > end) return null;
  const mtType = r.u16le(pos);
  const headerSize = r.u16le(pos + 2);
  if ((mtType !== 1 && mtType !== 2) || headerSize < 9) return null;
  if (pos + headerSize * 2 > end) return null;
  pos += headerSize * 2;

  const commands: MetafileCommand[] = [];
  let unknownRecords = 0;

  // 对象表（WMF 对象 ID 为 0 基槽位：分配第一个空槽，删除后置空可复用）
  // 说明：MS-WMF RecordType 枚举中没有路径括号记录（META_BEGINPATH 等仅存在于 EMF/GDI 扩展），
  // 因此 WMF 路径由已有的 META_MOVETO / META_LINETO / META_POLYLINE / META_POLYGON 组合描绘，不编造 function 值。
  interface WmfObject {
    kind: "pen" | "brush" | "font" | "region";
    charset: number;
    /** 仅区域对象使用：由 Scan Object 展开后的矩形列表 */
    rects?: MetafileRect[];
  }
  const objects: Array<WmfObject | null> = [];
  const allocSlot = (): number => {
    const i = objects.indexOf(null);
    if (i >= 0) return i;
    if (objects.length >= 65536) return -1;
    objects.push(null);
    return objects.length - 1;
  };
  let currentCharset = 0;

  /**
   * 解析内联的 WMF Region 数据（Windows 3.x/GDI Region 布局）：
   * RegionSize(2)、ScanCount(2)、maxScan(2)、BoundingRectangle(8)、aScans（Scan Object 序列）。
   * Scan Object：Count(2，横向坐标数且必须偶数)、Top(2)、Bottom(2)、ScanLines(Count 个 i16，Left/Right 成对)、Count2(2)。
   * 返回由 [left,right) × [top,bottom) 展开的矩形列表；数据非法时安全返回已解析部分。
   */
  const parseRegionData = (start: number, limit: number): MetafileRect[] => {
    const rects: MetafileRect[] = [];
    if (start < 0 || start + 14 > limit) return rects;
    const scanCount = r.u16le(start + 2);
    if (scanCount > 4096) return rects;
    let cur = start + 14;
    for (let s = 0; s < scanCount && rects.length < 4096; s++) {
      if (cur + 8 > limit) break;
      const cnt = r.u16le(cur);
      const top = r.i16le(cur + 2);
      const bottom = r.i16le(cur + 4);
      if ((cnt & 1) !== 0 || cur + 6 + cnt * 2 + 2 > limit) break;
      const pairs = cnt / 2;
      const rows = bottom - top;
      if (rows > 0 && rows <= 4096) {
        for (let k = 0; k < pairs && rects.length < 4096; k++) {
          const left = r.i16le(cur + 6 + k * 4);
          const right = r.i16le(cur + 6 + k * 4 + 2);
          if (right > left) rects.push({ left, top, right, bottom });
        }
      }
      cur += 6 + cnt * 2 + 2;
    }
    return rects;
  };

  // 无 placeable 头时的兜底包围盒（统计所有出现的坐标）
  let fbMinX = Infinity;
  let fbMinY = Infinity;
  let fbMaxX = -Infinity;
  let fbMaxY = -Infinity;
  const touch = (x: number, y: number): void => {
    if (x < fbMinX) fbMinX = x;
    if (y < fbMinY) fbMinY = y;
    if (x > fbMaxX) fbMaxX = x;
    if (y > fbMaxY) fbMaxY = y;
  };
  const touchRect = (left: number, top: number, right: number, bottom: number): void => {
    touch(left, top);
    touch(right, bottom);
    touch(left, bottom);
    touch(right, top);
  };

  let guard = 0;
  while (pos + 6 <= end && guard++ < 2_000_000) {
    // 记录头：size u32（以 WORD 计，含自身 4 字节与 function 2 字节）+ function u16
    const sizeWords = r.u32le(pos);
    const fn = r.u16le(pos + 4);
    if (sizeWords < 3) break;
    const recEnd = pos + sizeWords * 2;
    if (recEnd > end) break;
    if (fn === 0x0000) break; // META_EOF
    const argBase = pos + 6;
    const argsLen = (sizeWords - 3) * 2;

    // 参数区读取（byteOff 相对参数区起点）
    const a16 = (byteOff: number): number => r.i16le(argBase + byteOff);
    const au16 = (byteOff: number): number => r.u16le(argBase + byteOff);
    const a32 = (byteOff: number): number => r.u32le(argBase + byteOff);
    const has = (byteOff: number, len: number): boolean => byteOff >= 0 && byteOff + len <= argsLen;

    // 把 DIB 位图推成 dibBits 命令（解码推迟到绘制时）
    const pushDib = (
      dx: number,
      dy: number,
      dw: number,
      dh: number,
      sx: number,
      sy: number,
      sw: number,
      sh: number,
      dib: Uint8Array
    ): void => {
      if (dib.length < 40) return;
      const dr = new ByteReader(dib);
      const bw = Math.abs(dr.i32le(4));
      const bh = Math.abs(dr.i32le(8));
      if (!(bw > 0) || !(bh > 0)) return;
      // 目标矩形（负宽高表示翻转，取正值区域）
      let x = dx;
      let y = dy;
      let w = dw;
      let h = dh;
      if (w < 0) {
        x += w;
        w = -w;
      }
      if (h < 0) {
        y += h;
        h = -h;
      }
      if (!(w > 0)) w = sw !== 0 ? Math.abs(sw) : bw;
      if (!(h > 0)) h = sh !== 0 ? Math.abs(sh) : bh;
      if (!(w > 0) || !(h > 0)) return;
      // 源矩形：解码后 DIB 视为 top-down；sh<0 时按 bottom-up 解释（MS-WMF 约定）
      let srcX = sw < 0 ? sx + sw : sx;
      let srcY: number;
      let srcH: number;
      const srcW = Math.abs(sw);
      if (sh < 0) {
        srcY = bh - sy;
        srcH = -sh;
      } else {
        srcY = sy;
        srcH = sh;
      }
      let src: MetafileRect | undefined;
      if (!(srcX === 0 && srcY === 0 && srcW === bw && srcH === bh)) {
        const cx = Math.max(0, Math.min(srcX, bw));
        const cy = Math.max(0, Math.min(srcY, bh));
        const cw = Math.max(0, Math.min(srcW > 0 ? srcW : bw, bw - cx));
        const ch = Math.max(0, Math.min(srcH > 0 ? srcH : bh, bh - cy));
        if (cw > 0 && ch > 0) src = { left: cx, top: cy, right: cx + cw, bottom: cy + ch };
      }
      touch(x, y);
      touch(x + w, y + h);
      commands.push({ type: "dibBits", x, y, width: w, height: h, dib: encodeBase64(dib), src });
    };

    switch (fn) {
      // ---- DC 状态 ----
      case 0x001e: // SAVEDC
        commands.push({ type: "save" });
        break;
      case 0x0127: // RESTOREDC
        if (has(0, 2)) commands.push({ type: "restore", offset: a16(0) });
        break;
      case 0x0102: // SETBKMODE
        if (has(0, 2)) commands.push({ type: "setBkMode", mode: au16(0) });
        break;
      case 0x0103: // SETMAPMODE
        if (has(0, 2)) commands.push({ type: "setMapMode", mode: au16(0) });
        break;
      case 0x0106: // SETPOLYFILLMODE
        if (has(0, 2)) commands.push({ type: "setPolyFillMode", mode: au16(0) });
        break;
      case 0x0201: // SETBKCOLOR
        if (has(0, 4)) commands.push({ type: "setBkColor", color: a32(0) });
        break;
      case 0x0209: // SETTEXTCOLOR
        if (has(0, 4)) commands.push({ type: "setTextColor", color: a32(0) });
        break;
      case 0x012e: // SETTEXTALIGN
        if (has(0, 2)) commands.push({ type: "setTextAlign", align: au16(0) });
        break;

      // ---- 窗口 / 视口映射（参数为 Y 先 X 后）----
      case 0x020b: // SETWINDOWORG
        if (has(0, 4)) commands.push({ type: "setWindowOrg", x: a16(2), y: a16(0) });
        break;
      case 0x020c: // SETWINDOWEXT
        if (has(0, 4)) commands.push({ type: "setWindowExt", cx: a16(2), cy: a16(0) });
        break;
      case 0x020d: // SETVIEWPORTORG
        if (has(0, 4)) commands.push({ type: "setViewportOrg", x: a16(2), y: a16(0) });
        break;
      case 0x020e: // SETVIEWPORTEXT
        if (has(0, 4)) commands.push({ type: "setViewportExt", cx: a16(2), cy: a16(0) });
        break;

      // ---- 单调曲线 / 裁剪 ----
      case 0x0213: // LINETO
        if (has(0, 4)) {
          const x = a16(2);
          const y = a16(0);
          touch(x, y);
          commands.push({ type: "lineTo", x, y });
        }
        break;
      case 0x0214: // MOVETO
        if (has(0, 4)) {
          const x = a16(2);
          const y = a16(0);
          touch(x, y);
          commands.push({ type: "moveTo", x, y });
        }
        break;
      case 0x0415: // EXCLUDECLIPRECT
      case 0x0416: // INTERSECTCLIPRECT
        if (has(0, 8)) {
          const rect = { left: a16(6), top: a16(4), right: a16(2), bottom: a16(0) };
          touchRect(rect.left, rect.top, rect.right, rect.bottom);
          commands.push({ type: fn === 0x0415 ? "excludeClipRect" : "intersectClipRect", ...rect });
        }
        break;

      // ---- 图形 ----
      case 0x0418: // ELLIPSE
        if (has(0, 8)) {
          const rect = { left: a16(6), top: a16(4), right: a16(2), bottom: a16(0) };
          touchRect(rect.left, rect.top, rect.right, rect.bottom);
          commands.push({ type: "ellipse", ...rect });
        }
        break;
      case 0x041b: // RECTANGLE
        if (has(0, 8)) {
          const rect = { left: a16(6), top: a16(4), right: a16(2), bottom: a16(0) };
          touchRect(rect.left, rect.top, rect.right, rect.bottom);
          commands.push({ type: "rectangle", ...rect });
        }
        break;
      case 0x061c: // ROUNDRECT：rh, rw, ey, ex, sy, sx
        if (has(0, 12)) {
          const rh = a16(0);
          const rw = a16(2);
          const rect = { left: a16(10), top: a16(8), right: a16(6), bottom: a16(4) };
          touchRect(rect.left, rect.top, rect.right, rect.bottom);
          commands.push({
            type: "roundRect",
            ...rect,
            cornerW: Math.abs(rw),
            cornerH: Math.abs(rh)
          });
        }
        break;
      case 0x0324: // POLYGON
      case 0x0325: // POLYLINE
      {
        if (!has(0, 2)) break;
        const count = a16(0);
        if (count < 2 || count > 200_000 || !has(2, count * 4)) break;
        const pts: MetafilePoint[] = new Array(count);
        for (let i = 0; i < count; i++) {
          const o = 2 + i * 4;
          const x = a16(o);
          const y = a16(o + 2);
          touch(x, y);
          pts[i] = { x, y };
        }
        commands.push({ type: fn === 0x0324 ? "polygon" : "polyline", points: pts });
        break;
      }
      case 0x0538: // POLYPOLYGON：nPolys，各多边形点数，随后每点 (x,y)
      {
        if (!has(0, 2)) break;
        const nPolys = a16(0);
        if (nPolys < 1 || nPolys > 10_000 || !has(2, nPolys * 2)) break;
        const counts: number[] = new Array(nPolys);
        let total = 0;
        let valid = true;
        for (let i = 0; i < nPolys; i++) {
          const c = a16(2 + i * 2);
          if (c < 0) {
            valid = false;
            break;
          }
          counts[i] = c;
          total += c;
          if (total > 200_000) {
            valid = false;
            break;
          }
        }
        if (!valid) break;
        const ptsStart = 2 + nPolys * 2;
        if (!has(ptsStart, total * 4)) break;
        let idx = 0;
        for (const c of counts) {
          if (c >= 2) {
            const sub: MetafilePoint[] = new Array(c);
            for (let i = 0; i < c; i++) {
              const o = ptsStart + (idx + i) * 4;
              const x = a16(o);
              const y = a16(o + 2);
              touch(x, y);
              sub[i] = { x, y };
            }
            commands.push({ type: "polygon", points: sub });
          }
          idx += c;
        }
        break;
      }
      case 0x0817: // ARC
      case 0x0830: // CHORD
      case 0x081a: // PIE
      {
        if (!has(0, 16)) break;
        const eya = a16(0);
        const exa = a16(2);
        const sya = a16(4);
        const sxa = a16(6);
        const eyr = a16(8);
        const exr = a16(10);
        const syr = a16(12);
        const sxr = a16(14);
        touchRect(sxr, syr, exr, eyr);
        const base = { left: sxr, top: syr, right: exr, bottom: eyr, startX: sxa, startY: sya, endX: exa, endY: eya };
        if (fn === 0x0817) commands.push({ type: "arc", ...base });
        else if (fn === 0x0830) commands.push({ type: "chord", ...base });
        else commands.push({ type: "pie", ...base });
        break;
      }

      // ---- 文本 ----
      case 0x0521: // TEXTOUT：count、文本、[奇数补 1 字节]、y、x
      {
        if (!has(0, 2)) break;
        const count = a16(0);
        if (count < 0 || count > 200_000) break;
        const pad = count & 1;
        if (!has(2, count + pad + 4)) break;
        const textBytes = data.subarray(argBase + 2, argBase + 2 + count);
        const text = decodeAnsiBytes(textBytes, currentCharset);
        const y = a16(2 + count + pad);
        const x = a16(2 + count + pad + 2);
        if (text) {
          touch(x, y);
          commands.push({ type: "text", x, y, text, options: 0 });
        }
        break;
      }
      case 0x0a32: // EXTTEXTOUT：y、x、count、options、[rect]、文本、[dx]
      {
        if (!has(0, 8)) break;
        const y = a16(0);
        const x = a16(2);
        const count = a16(4);
        const options = au16(6);
        let cur = 8;
        let rect: MetafileRect | undefined;
        if ((options & 0x0006) !== 0) {
          if (!has(cur, 8)) break;
          rect = {
            left: a16(cur),
            top: a16(cur + 2),
            right: a16(cur + 4),
            bottom: a16(cur + 6)
          };
          cur += 8;
        }
        if (count < 0 || count > 200_000 || !has(cur, count)) break;
        const text = decodeAnsiBytes(data.subarray(argBase + cur, argBase + cur + count), currentCharset);
        if (!text) break;
        touch(x, y);
        if (rect) {
          touchRect(rect.left, rect.top, rect.right, rect.bottom);
          commands.push({ type: "text", x, y, text, options, rect });
        } else {
          commands.push({ type: "text", x, y, text, options });
        }
        break;
      }

      // ---- 区域对象与区域绘制 ----
      case 0x06ff: { // META_CREATEREGION：参数区为内联 Region Object（可选 6 字节对象头 nextInChain/ObjectType/ObjectCount）
        if (!has(0, 14)) break;
        const withHeader = argsLen >= 20 && r.u16le(argBase + 2) === 0x0006;
        const rects = parseRegionData(argBase + (withHeader ? 8 : 0), argBase + argsLen);
        const slot = allocSlot();
        if (slot < 0) break;
        objects[slot] = { kind: "region", charset: 0, rects };
        for (const rc of rects) touchRect(rc.left, rc.top, rc.right, rc.bottom);
        // 区域对象仅入对象表，不直接产生绘制命令（由 SELECTCLIPREGION / FILLREGION 等引用）
        break;
      }
      case 0x012c: { // META_SELECTCLIPREGION：Region(2) 为对象表索引（RGN_COPY 语义）
        if (!has(0, 2)) break;
        const entry = objects[au16(0)];
        if (entry && entry.kind === "region" && entry.rects && entry.rects.length > 0) {
          commands.push({ type: "extSelectClipRgn", rects: entry.rects, mode: 5 });
        }
        break;
      }
      case 0x0228: { // META_FILLREGION：Region(2)、Brush(2)（均为对象表索引）
        if (!has(0, 4)) break;
        const entry = objects[au16(0)];
        if (entry && entry.kind === "region" && entry.rects && entry.rects.length > 0) {
          commands.push({ type: "fillRgn", rects: entry.rects, index: au16(2) });
        }
        break;
      }
      case 0x0429: { // META_FRAMEREGION：Region(2)、Brush(2)、Height(2, i16)、Width(2, i16)（官方字段顺序）
        if (!has(0, 8)) break;
        const entry = objects[au16(0)];
        if (entry && entry.kind === "region" && entry.rects && entry.rects.length > 0) {
          commands.push({
            type: "frameRgn",
            rects: entry.rects,
            index: au16(2),
            width: Math.abs(a16(6)),
            height: Math.abs(a16(4))
          });
        }
        break;
      }
      case 0x012a: { // META_INVERTREGION：Region(2) 对象表索引
        if (!has(0, 2)) break;
        const entry = objects[au16(0)];
        if (entry && entry.kind === "region" && entry.rects && entry.rects.length > 0) {
          commands.push({ type: "invertRgn", rects: entry.rects });
        }
        break;
      }
      case 0x012b: { // META_PAINTREGION：Region(2) 对象表索引（使用当前画刷）
        if (!has(0, 2)) break;
        const entry = objects[au16(0)];
        if (entry && entry.kind === "region" && entry.rects && entry.rects.length > 0) {
          commands.push({ type: "paintRgn", rects: entry.rects });
        }
        break;
      }

      // ---- 对象创建 / 选择 / 删除 ----
      case 0x02fa: // CREATEPENINDIRECT：style、width、y（保留）、color
      {
        if (!has(0, 10)) break;
        const style = au16(0);
        const width = a16(2);
        const color = a32(6);
        const slot = allocSlot();
        if (slot < 0) break;
        objects[slot] = { kind: "pen", charset: 0 };
        commands.push({ type: "createPen", index: slot, style, width: Math.abs(width), color });
        break;
      }
      case 0x02fc: // CREATEBRUSHINDIRECT：style、color、hatch
      {
        if (!has(0, 8)) break;
        const style = au16(0);
        const color = a32(2);
        const hatch = au16(6);
        const slot = allocSlot();
        if (slot < 0) break;
        objects[slot] = { kind: "brush", charset: 0 };
        commands.push({ type: "createBrush", index: slot, style, color, hatch });
        break;
      }
      case 0x02fb: // CREATEFONTINDIRECT：LOGFONT（18 字节）+ faceName
      {
        if (!has(0, 18)) break;
        const height = a16(0);
        const width = a16(2);
        const escapement = a16(4);
        const orientation = a16(6);
        const weight = a16(8);
        const italic = r.u8(argBase + 10) !== 0;
        const underline = r.u8(argBase + 11) !== 0;
        const strikeOut = r.u8(argBase + 12) !== 0;
        const charset = r.u8(argBase + 13);
        const faceLen = Math.min(32, Math.max(0, argsLen - 18));
        const faceName = decodeAnsiBytes(data.subarray(argBase + 18, argBase + 18 + faceLen), charset);
        const slot = allocSlot();
        if (slot < 0) break;
        objects[slot] = { kind: "font", charset };
        commands.push({
          type: "createFont",
          index: slot,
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
      case 0x012d: // SELECTOBJECT：u16 对象 ID（0 基槽位）
      {
        if (!has(0, 2)) break;
        const objID = au16(0);
        const entry = objects[objID];
        if (entry) {
          if (entry.kind === "font") currentCharset = entry.charset;
          if (entry.kind !== "region") commands.push({ type: "selectObject", index: objID });
        }
        break;
      }
      case 0x01f0: // DELETEOBJECT
      {
        if (!has(0, 2)) break;
        const objID = au16(0);
        if (objID < objects.length && objects[objID]) {
          objects[objID] = null;
          commands.push({ type: "deleteObject", index: objID });
        }
        break;
      }

      // ---- 位图 ----
      case 0x0f43: // STRETCHDIB：rop、usage、sh、sw、sy、sx、dh、dw、dy、dx、DIB
      {
        if (!has(0, 22)) break;
        const sh = a16(6);
        const sw = a16(8);
        const sy = a16(10);
        const sx = a16(12);
        const dh = a16(14);
        const dw = a16(16);
        const dy = a16(18);
        const dx = a16(20);
        const dib = data.subarray(argBase + 22, argBase + argsLen);
        pushDib(dx, dy, dw, dh, sx, sy, sw, sh, dib);
        break;
      }
      case 0x0b41: // DIBSTRETCHBLT：rop、sh、sw、sx、sy、dh、dw、dy、dx、DIB
      {
        if (!has(0, 20)) break;
        const sh = a16(4);
        const sw = a16(6);
        const sx = a16(8);
        const sy = a16(10);
        const dh = a16(12);
        const dw = a16(14);
        const dy = a16(16);
        const dx = a16(18);
        const dib = data.subarray(argBase + 20, argBase + argsLen);
        pushDib(dx, dy, dw, dh, sx, sy, sw, sh, dib);
        break;
      }
      case 0x0940: // DIBBITBLT：rop、sy、sx、height（为 0 表示纯 ROP，无图像）
      {
        if (!has(0, 16)) break;
        const sy = a16(4);
        const sx = a16(6);
        const height = a16(8);
        if (height === 0) break; // 纯 ROP（如 PATCOPY）：忽略
        const width = a16(10);
        const dy = a16(12);
        const dx = a16(14);
        const dib = data.subarray(argBase + 16, argBase + argsLen);
        pushDib(dx, dy, width, height, sx, sy, width, height, dib);
        break;
      }
      case 0x0d33: // SETDIBTODEV：colorUse、scanlines、startscan、sy、sx、dh、dw、dy、dx、DIB
      {
        if (!has(0, 18)) break;
        const sy = a16(6);
        const sx = a16(8);
        const dh = a16(10);
        const dw = a16(12);
        const dy = a16(14);
        const dx = a16(16);
        const dib = data.subarray(argBase + 18, argBase + argsLen);
        pushDib(dx, dy, dw, dh, sx, sy, dw, dh, dib);
        break;
      }

      default:
        if (!isKnownIgnoredFunction(fn)) unknownRecords++;
        break;
    }
    pos = recEnd;
  }

  // 尺寸：placeable bbox 按 inch 换算到 96dpi；无 placeable 时用坐标兜底包围盒
  let bounds: MetafileRect;
  let width: number;
  let height: number;
  if (placeableBounds && placeableBounds.right > placeableBounds.left && placeableBounds.bottom > placeableBounds.top) {
    const bw = placeableBounds.right - placeableBounds.left;
    const bh = placeableBounds.bottom - placeableBounds.top;
    if (inch > 0) {
      width = (bw / inch) * 96;
      height = (bh / inch) * 96;
    } else {
      width = bw;
      height = bh;
    }
    bounds = placeableBounds;
  } else if (Number.isFinite(fbMinX) && fbMaxX > fbMinX && fbMaxY > fbMinY) {
    bounds = { left: fbMinX, top: fbMinY, right: fbMaxX, bottom: fbMaxY };
    width = fbMaxX - fbMinX;
    height = fbMaxY - fbMinY;
  } else {
    return null;
  }
  width = round2(width);
  height = round2(height);
  if (!(width > 0) || !(height > 0)) return null;

  return { kind: "wmf", width, height, commands, unknownRecords, bounds };
}
