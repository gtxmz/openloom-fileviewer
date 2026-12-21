/**
 * MS-PPT（OfficeArt）形状样式解析：
 * - OfficeArtFOPT(0xF00B) 属性表：简单属性（opid u16 + value u32）与复杂属性（数据按出现顺序紧跟在属性表之后）
 * - 形状类型（MSOSPT）在 OfficeArtFSP(0xF00A) flags(bit 0x800) 后附带的 u16 中，不在 FOPT 内
 * - 填充 / 渐变 / 线条 / 旋转 / 文本框锚点、换行、内边距均从 FOPT 读取
 *
 * 属性编号依据 Apache POI `EscherPropertyTypes` 枚举（MS-ODRAW 规范）：
 * 填充 type=0x0180、color=0x0181、backColor=0x0183、angle=0x018B、fFilled=0x01BB；
 * 线条 color=0x01C0、width=0x01CB、dashing=0x01CE、noLineDrawDash=0x01FF；
 * 文本 left/top/right/bottom=0x0081..0x0084（EMU，/9525 → px）、wrap=0x0085、anchor=0x0087。
 */

import type { SlideGradient, SlideLine } from "../model";
import { colorRefToCss, u16, u32 } from "./records";

/* ───────────────────────── 属性编号 ───────────────────────── */

export const OPID = {
  ROTATION: 0x0004,
  TEXT_LEFT: 0x0081,
  TEXT_TOP: 0x0082,
  TEXT_RIGHT: 0x0083,
  TEXT_BOTTOM: 0x0084,
  TEXT_WRAP: 0x0085,
  TEXT_ANCHOR: 0x0087,
  PIB: 0x0104,
  FILL_TYPE: 0x0180,
  FILL_COLOR: 0x0181,
  FILL_BACK: 0x0183,
  FILL_ANGLE: 0x018b,
  FILLED: 0x01bb,
  LINE_COLOR: 0x01c0,
  LINE_WIDTH: 0x01cb,
  LINE_DASHING: 0x01ce,
  LINE_NOLINEDRAWDASH: 0x01ff
} as const;

const OPID_COMPLEX = 0x8000;
const OPID_ID_MASK = 0x3fff;

/* ───────────────────────── FOPT 解析 ───────────────────────── */

export interface PptFopt {
  simple: Map<number, number>;
  complex: Map<number, Uint8Array>;
}

type FoptRecordLike = { type?: number; dataStart: number; dataEnd: number; inst: number; ver?: number };

interface FoptScan {
  tableStart: number;
  count: number;
  simple: Map<number, number>;
  complexDefs: { id: number; size: number }[];
  complexTotal: number;
}

function scanFoptTable(bytes: Uint8Array, start: number, count: number, end: number): FoptScan | null {
  const tableBytes = count * 6;
  if (start < 0 || start + tableBytes > end) return null;
  const simple = new Map<number, number>();
  const complexDefs: { id: number; size: number }[] = [];
  let complexTotal = 0;
  let pos = start;
  for (let i = 0; i < count; i++) {
    const opid = u16(bytes, pos);
    const value = u32(bytes, pos + 2);
    pos += 6;
    const id = opid & OPID_ID_MASK;
    if ((opid & OPID_COMPLEX) !== 0) {
      complexDefs.push({ id, size: value });
      complexTotal += value;
    } else {
      simple.set(id, value);
    }
  }
  return { tableStart: start, count, simple, complexDefs, complexTotal };
}

/**
 * 完整解析 OfficeArtFOPT：属性表紧接记录数据（简单属性进 simple，key 为去掉标志位的 opid），
 * 复杂属性按属性出现顺序从属性表末尾连续切片（POI EscherPropertyFactory 规则：无 offset 字段）。
 * 数据总长必须等于 属性数 * 6 + 复杂属性总长；兼容旧夹具中前置 4 字节标志头的写法。
 */
export function parseFoptFull(bytes: Uint8Array, rec: FoptRecordLike): PptFopt {
  const simple = new Map<number, number>();
  const complex = new Map<number, Uint8Array>();
  const count = rec.inst;
  if (count <= 0) return { simple, complex };
  const end = rec.dataEnd;
  const len = end - rec.dataStart;
  const tableBytes = count * 6;
  let scan: FoptScan | null = null;
  if (len === tableBytes) scan = scanFoptTable(bytes, rec.dataStart, count, end);
  else if (len === 4 + tableBytes) scan = scanFoptTable(bytes, rec.dataStart + 4, count, end);
  if (!scan) {
    for (const start of [rec.dataStart, rec.dataStart + 4]) {
      const s = scanFoptTable(bytes, start, count, end);
      if (s && start - rec.dataStart + tableBytes + s.complexTotal === len) {
        scan = s;
        break;
      }
    }
  }
  if (!scan) return { simple, complex };
  for (const [k, v] of scan.simple) simple.set(k, v);

  let cpos = scan.tableStart + tableBytes;
  for (const c of scan.complexDefs) {
    const cend = Math.min(end, cpos + c.size);
    if (cend > cpos) complex.set(c.id, bytes.subarray(cpos, cend));
    cpos += c.size;
    if (cpos >= end) break;
  }
  return { simple, complex };
}

/** 仅解析简单属性表（兼容旧调用） */
export function parseFopt(bytes: Uint8Array, rec: FoptRecordLike): Map<number, number> {
  return parseFoptFull(bytes, rec).simple;
}

/* ───────────────────────── 形状类型（MSOSPT）→ OOXML 预设名 ───────────────────────── */

/** 映射依据 POI ShapeType 枚举（nativeId 即 OfficeArt 二进制 MSOSPT 编号），仅收录 core 预设表中存在的名称 */
const MSOSPT_PRESET = new Map<number, string>([
  [2, "roundRect"], [3, "ellipse"], [4, "diamond"], [5, "triangle"], [6, "rtTriangle"],
  [7, "parallelogram"], [8, "trapezoid"], [9, "hexagon"], [10, "octagon"], [11, "plus"],
  [12, "star5"], [13, "rightArrow"], [15, "homePlate"], [16, "cube"], [18, "star16"],
  [19, "arc"], [20, "line"], [21, "plaque"], [22, "can"], [23, "donut"],
  [32, "straightConnector1"], [33, "bentConnector2"], [34, "bentConnector3"], [35, "bentConnector4"], [36, "bentConnector5"],
  [37, "curvedConnector2"], [38, "curvedConnector3"], [39, "curvedConnector4"], [40, "curvedConnector5"], [53, "ribbon"],
  [54, "ribbon2"], [55, "chevron"], [56, "pentagon"], [57, "noSmoking"], [58, "star8"],
  [59, "star16"], [60, "star32"], [61, "wedgeRectCallout"], [62, "wedgeRoundRectCallout"], [63, "wedgeEllipseCallout"],
  [64, "wave"], [65, "foldedCorner"], [66, "leftArrow"], [67, "downArrow"], [68, "upArrow"],
  [69, "leftRightArrow"], [70, "upDownArrow"], [71, "irregularSeal1"], [72, "irregularSeal2"], [73, "lightningBolt"],
  [74, "heart"], [75, "frame"], [76, "quadArrow"], [78, "rightArrowCallout"], [84, "bevel"],
  [85, "leftBracket"], [86, "rightBracket"], [87, "leftBrace"], [88, "rightBrace"], [89, "leftUpArrow"],
  [90, "bentUpArrow"], [91, "bentArrow"], [92, "star24"], [93, "stripedRightArrow"], [94, "notchedRightArrow"],
  [95, "blockArc"], [96, "smileyFace"], [97, "verticalScroll"], [98, "horizontalScroll"], [99, "circularArrow"],
  [101, "uturnArrow"], [102, "curvedRightArrow"], [103, "curvedLeftArrow"], [104, "curvedUpArrow"], [105, "curvedDownArrow"],
  [106, "cloudCallout"], [107, "ellipseRibbon"], [108, "ellipseRibbon2"], [109, "flowChartProcess"], [110, "flowChartDecision"],
  [111, "flowChartInputOutput"], [112, "flowChartPredefinedProcess"], [113, "flowChartInternalStorage"], [114, "flowChartDocument"], [115, "flowChartMultidocument"],
  [116, "flowChartTerminator"], [117, "flowChartPreparation"], [118, "flowChartManualInput"], [119, "flowChartManualOperation"], [120, "flowChartConnector"],
  [121, "flowChartPunchedCard"], [122, "flowChartPunchedTape"], [123, "flowChartSummingJunction"], [124, "flowChartOr"], [125, "flowChartCollate"],
  [126, "flowChartSort"], [127, "flowChartExtract"], [128, "flowChartMerge"], [129, "flowChartOfflineStorage"], [130, "flowChartOnlineStorage"],
  [131, "flowChartMagneticTape"], [132, "flowChartMagneticDisk"], [133, "flowChartMagneticDrum"], [134, "flowChartDisplay"], [135, "flowChartDelay"],
  [176, "flowChartAlternateProcess"], [177, "flowChartOffpageConnector"], [182, "leftRightUpArrow"], [183, "sun"], [184, "moon"],
  [185, "bracketPair"], [186, "bracePair"], [187, "star4"], [188, "doubleWave"], [189, "actionButtonBlank"],
  [190, "actionButtonHome"], [191, "actionButtonHelp"], [192, "actionButtonInformation"], [193, "actionButtonForwardNext"], [194, "actionButtonBackPrevious"],
  [195, "actionButtonEnd"], [196, "actionButtonBeginning"], [197, "actionButtonReturn"], [198, "actionButtonDocument"], [199, "actionButtonSound"],
  [200, "actionButtonMovie"]
]);

/** MSOSPT 形状类型 → core 预设几何名；未知类型回退 rect（与 OOXML default 一致） */
export function resolvePresetShape(shapeType: number | undefined): string {
  if (shapeType === undefined) return "rect";
  return MSOSPT_PRESET.get(shapeType) ?? "rect";
}

/* ───────────────────────── 样式读取 ───────────────────────── */

export interface PptShapeStyle {
  fill?: string;
  gradient?: SlideGradient;
  line?: SlideLine;
  rotation?: number;
}

export interface PptTextboxProps {
  anchor?: "top" | "middle" | "bottom";
  wrap?: boolean;
  /** 左 / 上 / 右 / 下 内边距（px） */
  insets?: [number, number, number, number];
}

const EMU_PER_PX = 9525;
const DEFAULT_INSET_LR = 9.6;
const DEFAULT_INSET_TB = 4.8;

function color24(v: number): string {
  return colorRefToCss(v & 0xffffff);
}

/** 线条虚线样式（POI StrokeStyle.LineDash nativeId） */
function dashFromNative(v: number | undefined): SlideLine["dash"] | undefined {
  if (v === undefined) return undefined;
  switch (v & 0xffff) {
    case 2:
    case 7:
    case 8:
      return "dash";
    case 3:
    case 6:
      return "dot";
    case 4:
    case 9:
    case 10:
    case 11:
      return "dashDot";
    default:
      return undefined;
  }
}

/** 从 FOPT 读取形状样式（填充 / 渐变 / 线条 / 旋转） */
export function readShapeStyle(fopt: PptFopt): PptShapeStyle {
  const out: PptShapeStyle = {};
  const s = fopt.simple;

  const rot = s.get(OPID.ROTATION);
  if (rot !== undefined) {
    const deg = rot / 65536;
    if (deg !== 0) out.rotation = deg;
  }

  // 填充：fillType 0=纯色、1=图案、2=纹理、3..8=各类渐变（shade / shadeCenter / shadeShape ...）
  const filled = s.get(OPID.FILLED);
  const fillTypeRaw = s.get(OPID.FILL_TYPE);
  const fillColor = s.get(OPID.FILL_COLOR);
  const fillBack = s.get(OPID.FILL_BACK);
  const isFilled = filled === undefined || filled !== 0;
  if (isFilled) {
    const ft = (fillTypeRaw ?? 0) & 0xffff;
    if (ft >= 3 && ft <= 8 && fillColor !== undefined) {
      const from = color24(fillColor);
      const to = fillBack !== undefined ? color24(fillBack) : from;
      const angle = s.get(OPID.FILL_ANGLE) ?? 0;
      const gradient: SlideGradient = {
        kind: ft === 3 ? "linear" : "radial",
        stops: [
          { pos: 0, color: from },
          { pos: 1, color: to }
        ],
        // OfficeArt fillAngle 单位为 1/60000 度，0° = 从左到右（与 OOXML 一致）；CSS 需 +90
        angleDeg: angle / 60000 + 90,
        from,
        to
      };
      out.gradient = gradient;
    } else if (fillColor !== undefined) {
      out.fill = color24(fillColor);
    }
  }

  // 线条：LINESTYLE__COLOR / LINESTYLE__LINEWIDTH（EMU）；noLineDrawDash bit3 为 0 表示不画线
  const lineColor = s.get(OPID.LINE_COLOR);
  const lineWidth = s.get(OPID.LINE_WIDTH);
  const noLine = s.get(OPID.LINE_NOLINEDRAWDASH);
  const lineHidden = noLine !== undefined && (noLine & 0x8) === 0;
  if (!lineHidden && (lineColor !== undefined || lineWidth !== undefined)) {
    const line: SlideLine = {
      color: lineColor !== undefined ? color24(lineColor) : "#000000",
      widthPx: lineWidth !== undefined && lineWidth > 0 ? Math.max(0.75, lineWidth / EMU_PER_PX) : 1
    };
    const dash = dashFromNative(s.get(OPID.LINE_DASHING));
    if (dash) line.dash = dash;
    out.line = line;
  }
  return out;
}

/** 从 FOPT 读取文本框排版属性（锚点 / 换行 / 内边距） */
export function readTextboxProps(fopt: PptFopt): PptTextboxProps {
  const out: PptTextboxProps = {};
  const s = fopt.simple;

  const anchorVal = s.get(OPID.TEXT_ANCHOR);
  if (anchorVal !== undefined) {
    // POI HSLFTextAnchor：0 top / 1 middle / 2 bottom / 3 topCenter / 4 middleCenter / 5 bottomCenter / 6..9 基线对齐
    const a = anchorVal & 0xffff;
    if (a === 1 || a === 4) out.anchor = "middle";
    else if (a === 2 || a === 5 || a === 7 || a === 9) out.anchor = "bottom";
    else out.anchor = "top";
  }

  const wrapVal = s.get(OPID.TEXT_WRAP);
  if (wrapVal !== undefined) {
    // MSOWRAPMODE：2 = WrapNone，其余（0/1/3/4）均按换行处理
    out.wrap = (wrapVal & 0xffff) !== 2;
  }

  const l = s.get(OPID.TEXT_LEFT);
  const t = s.get(OPID.TEXT_TOP);
  const r = s.get(OPID.TEXT_RIGHT);
  const b = s.get(OPID.TEXT_BOTTOM);
  if (l !== undefined || t !== undefined || r !== undefined || b !== undefined) {
    out.insets = [
      l !== undefined ? l / EMU_PER_PX : DEFAULT_INSET_LR,
      t !== undefined ? t / EMU_PER_PX : DEFAULT_INSET_TB,
      r !== undefined ? r / EMU_PER_PX : DEFAULT_INSET_LR,
      b !== undefined ? b / EMU_PER_PX : DEFAULT_INSET_TB
    ];
  }
  return out;
}
