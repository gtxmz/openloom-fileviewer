/**
 * BPMN 2.0 工作流图解析：基于 BPMNDI 的 BPMNShape / BPMNEdge 坐标绘制，
 * 无 DI 坐标的模型不做自动布局（告警并跳过）。纯数据处理，不触碰 DOM。
 */
import { OpenLoomFileViewerError, parseXml, type ParseContext, type XmlElement } from "@open-loom.com/fileviewer-core";
import type {
  DiagramDoc,
  DiagramItem,
  DiagramPage,
  EllipseItem,
  DiamondItem,
  LineItem,
  RectItem,
  SymbolItem,
  SymbolName,
  TextItem
} from "./model";

/** 与 parse.ts 的单页元素上限保持一致 */
const MAX_ITEMS = 2000;
const DEFAULT_STROKE = "#111827";
const DEFAULT_FILL = "#ffffff";
const DEFAULT_TEXT = "#111827";
const DEFAULT_FONT = 12;

export interface BpmnWarnState {
  edge: boolean;
  limit: boolean;
  layout: boolean;
}

type ElementKind =
  | "event"
  | "task"
  | "callActivity"
  | "gateway"
  | "subProcess"
  | "textAnnotation"
  | "dataObject"
  | "dataStore"
  | "group"
  | "pool"
  | "lane"
  | "flow";

interface BpmnElement {
  kind: ElementKind;
  local: string;
  name: string;
  /** 事件位置 / 网关与任务类型对应的符号 */
  symbol?: SymbolName;
  eventPosition?: "start" | "intermediate" | "end" | "boundary";
  gateway?: "exclusive" | "parallel" | "inclusive" | "eventBased" | "complex";
  taskMarker?: SymbolName;
  interrupting?: boolean;
  flowType?: string;
  /** 语义元素上的颜色扩展（bpmn.io bioc），BPMNShape / BPMNEdge 上的颜色优先 */
  stroke?: string;
  fill?: string;
  textColor?: string;
}

const EVENT_LOCALS: Record<string, BpmnElement["eventPosition"]> = {
  startEvent: "start",
  endEvent: "end",
  intermediateCatchEvent: "intermediate",
  intermediateThrowEvent: "intermediate",
  boundaryEvent: "boundary"
};

const TASK_LOCALS: Record<string, SymbolName | null> = {
  task: null,
  userTask: "user",
  serviceTask: "service",
  scriptTask: "script",
  sendTask: "send",
  receiveTask: "receive",
  manualTask: "manual",
  businessRuleTask: "businessRule"
};

const GATEWAY_LOCALS: Record<string, BpmnElement["gateway"]> = {
  exclusiveGateway: "exclusive",
  parallelGateway: "parallel",
  inclusiveGateway: "inclusive",
  eventBasedGateway: "eventBased",
  complexGateway: "complex"
};

const EVENT_DEF_SYMBOLS: Record<string, SymbolName> = {
  timerEventDefinition: "timer",
  messageEventDefinition: "message",
  signalEventDefinition: "signal",
  errorEventDefinition: "error",
  escalationEventDefinition: "escalation",
  conditionalEventDefinition: "conditional",
  linkEventDefinition: "link",
  compensateEventDefinition: "compensation",
  cancelEventDefinition: "cancel",
  terminateEventDefinition: "terminate"
};

const FLOW_LOCALS: ReadonlyArray<string> = [
  "sequenceFlow",
  "messageFlow",
  "association",
  "dataInputAssociation",
  "dataOutputAssociation"
];

function corrupt(message: string): OpenLoomFileViewerError {
  return new OpenLoomFileViewerError("CORRUPT", message);
}

/** 仅接受 #rgb / #rrggbb 十六进制颜色 */
function hexColor(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const s = raw.trim();
  if (!/^#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?$/.test(s)) return undefined;
  if (s.length === 4) {
    return ("#" + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]).toLowerCase();
  }
  return s.toLowerCase();
}

function numAttr(el: XmlElement, name: string, fallback: number): number {
  const raw = el.attr(name);
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = parseFloat(raw);
  return Number.isFinite(n) ? n : fallback;
}

/** 迭代收集本地名匹配的后代元素（含自身，保持文档顺序） */
function collectByLocal(root: XmlElement, local: string): XmlElement[] {
  const out: XmlElement[] = [];
  const stack: XmlElement[] = [root];
  while (stack.length > 0) {
    const node = stack.pop() as XmlElement;
    if (node.local === local) out.push(node);
    const children = node.children;
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  return out;
}

function collectAll(root: XmlElement): XmlElement[] {
  const out: XmlElement[] = [];
  const stack: XmlElement[] = [root];
  while (stack.length > 0) {
    const node = stack.pop() as XmlElement;
    out.push(node);
    const children = node.children;
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  return out;
}

/** 收集 BPMN 语义元素（id → 类型与名称） */
function collectElements(root: XmlElement): Map<string, BpmnElement> {
  const map = new Map<string, BpmnElement>();
  const all = collectAll(root);
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    const id = el.attr("id");
    if (!id) continue;
    const local = el.local;
    const name = (el.attr("name") ?? "").trim();

    if (Object.prototype.hasOwnProperty.call(EVENT_LOCALS, local)) {
      let symbol: SymbolName | undefined;
      for (let c = 0; c < el.children.length; c++) {
        const def = EVENT_DEF_SYMBOLS[el.children[c].local];
        if (def) {
          symbol = def;
          break;
        }
      }
      const info: BpmnElement = { kind: "event", local, name, eventPosition: EVENT_LOCALS[local] };
      if (symbol) info.symbol = symbol;
      if (local === "boundaryEvent") info.interrupting = el.attr("cancelActivity") !== "false";
      map.set(id, info);
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(TASK_LOCALS, local)) {
      const marker = TASK_LOCALS[local];
      const info: BpmnElement = { kind: "task", local, name };
      if (marker) info.taskMarker = marker;
      map.set(id, info);
      continue;
    }
    if (local === "callActivity") {
      map.set(id, { kind: "callActivity", local, name });
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(GATEWAY_LOCALS, local)) {
      map.set(id, { kind: "gateway", local, name, gateway: GATEWAY_LOCALS[local] });
      continue;
    }
    if (local === "subProcess" || local === "transaction" || local === "adHocSubProcess") {
      map.set(id, { kind: "subProcess", local, name });
      continue;
    }
    if (local === "textAnnotation") {
      const text = name || (el.find("text")?.text ?? "").trim();
      map.set(id, { kind: "textAnnotation", local, name: text });
      continue;
    }
    if (local === "dataObject" || local === "dataObjectReference") {
      map.set(id, { kind: "dataObject", local, name });
      continue;
    }
    if (local === "dataStoreReference") {
      map.set(id, { kind: "dataStore", local, name });
      continue;
    }
    if (local === "group") {
      map.set(id, { kind: "group", local, name });
      continue;
    }
    if (local === "participant") {
      map.set(id, { kind: "pool", local, name });
      continue;
    }
    if (local === "lane") {
      map.set(id, { kind: "lane", local, name });
      continue;
    }
    if (FLOW_LOCALS.indexOf(local) >= 0) {
      map.set(id, { kind: "flow", local, name, flowType: local });
    }
  }
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    const id = el.attr("id");
    if (!id) continue;
    const info = map.get(id);
    if (!info) continue;
    const stroke = hexColor(el.attrLocal("stroke") ?? el.attrLocal("border-color"));
    const fill = hexColor(el.attrLocal("fill") ?? el.attrLocal("background-color"));
    const textColor = hexColor(el.attrLocal("color"));
    if (stroke) info.stroke = stroke;
    if (fill) info.fill = fill;
    if (textColor) info.textColor = textColor;
  }
  return map;
}

interface ItemSink {
  items: DiagramItem[];
  truncated: boolean;
}

function pushItem(sink: ItemSink, item: DiagramItem): boolean {
  if (sink.items.length >= MAX_ITEMS) {
    sink.truncated = true;
    return false;
  }
  sink.items.push(item);
  return true;
}

/** 估算文本行数（按字符宽度粗略计算，用于居中定位） */
function estimateLineCount(text: string, maxWidth: number, fontSize: number): number {
  const lines = text.split(/\r\n|\r|\n/);
  let count = 0;
  for (let i = 0; i < lines.length; i++) {
    let width = 0;
    let lineCount = 1;
    for (const ch of lines[i]) {
      const code = ch.codePointAt(0) || 0;
      const w = code >= 0x2e80 ? fontSize : fontSize * 0.58;
      if (width > 0 && width + w > maxWidth) {
        lineCount++;
        width = w;
      } else {
        width += w;
      }
    }
    count += lineCount;
  }
  return Math.max(1, count);
}

/** 解析 BPMNShape 自带的 BPMNLabel 定位框 */
function shapeLabelBounds(shapeEl: XmlElement): { x: number; y: number; w: number } | null {
  const labelEl = shapeEl.find("BPMNLabel");
  const bounds = labelEl ? labelEl.find("Bounds") : undefined;
  if (!bounds) return null;
  const w = numAttr(bounds, "width", 0);
  if (w <= 0) return null;
  return { x: numAttr(bounds, "x", 0), y: numAttr(bounds, "y", 0), w };
}

/** 折线路径中点及所在段走向，用于没有 BPMNLabel 时定位连线标签 */
function polylineMidpoint(points: number[]): { x: number; y: number; horizontal: boolean } {
  const segCount = Math.floor(points.length / 2) - 1;
  let total = 0;
  for (let i = 0; i < segCount; i++) {
    const dx = points[(i + 1) * 2] - points[i * 2];
    const dy = points[(i + 1) * 2 + 1] - points[i * 2 + 1];
    total += Math.sqrt(dx * dx + dy * dy);
  }
  let remain = total / 2;
  for (let i = 0; i < segCount; i++) {
    const x1 = points[i * 2];
    const y1 = points[i * 2 + 1];
    const x2 = points[(i + 1) * 2];
    const y2 = points[(i + 1) * 2 + 1];
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len > 0 && remain <= len) {
      const t = remain / len;
      return { x: x1 + dx * t, y: y1 + dy * t, horizontal: Math.abs(dx) >= Math.abs(dy) };
    }
    remain -= len;
  }
  const last = points.length - 2;
  return { x: points[last], y: points[last + 1], horizontal: true };
}

function centeredText(
  text: string,
  cx: number,
  top: number,
  maxWidth: number,
  fontSize: number,
  color?: string
): TextItem {
  const lines = estimateLineCount(text, maxWidth, fontSize);
  return {
    kind: "text",
    x: cx - maxWidth / 2,
    y: top,
    w: maxWidth,
    h: lines * fontSize * 1.35,
    text,
    size: fontSize,
    color: color || DEFAULT_TEXT,
    align: "center",
    wrap: true
  };
}

/** 任务等形状内居中文本的起始 y */
function centeredTextTop(text: string, h: number, width: number, fontSize: number): number {
  const lines = estimateLineCount(text, width, fontSize);
  return Math.max(2, h / 2 - (lines * fontSize * 1.35) / 2);
}

interface ShapeStyle {
  stroke: string;
  fill: string;
  textColor: string;
}

function pickColor(el: XmlElement, names: string[]): string | undefined {
  for (let i = 0; i < names.length; i++) {
    const c = hexColor(el.attrLocal(names[i]));
    if (c) return c;
  }
  return undefined;
}

function readShapeStyle(el: XmlElement, info?: BpmnElement): ShapeStyle {
  const stroke = pickColor(el, ["stroke", "border-color"]) ?? info?.stroke;
  const fill = pickColor(el, ["fill", "background-color"]) ?? info?.fill;
  const textColor = pickColor(el, ["color"]) ?? info?.textColor;
  return {
    stroke: stroke ?? DEFAULT_STROKE,
    fill: fill ?? DEFAULT_FILL,
    textColor: textColor ?? DEFAULT_TEXT
  };
}

function emitShape(
  shapeEl: XmlElement,
  info: BpmnElement | undefined,
  sink: ItemSink,
  headerW?: number
): void {
  if (!info || info.kind === "flow") return;
  const bounds = shapeEl.find("Bounds");
  if (!bounds) return;
  const x = numAttr(bounds, "x", 0);
  const y = numAttr(bounds, "y", 0);
  const w = Math.max(1, numAttr(bounds, "width", 0));
  const h = Math.max(1, numAttr(bounds, "height", 0));
  const style = readShapeStyle(shapeEl, info);
  const cx = x + w / 2;
  const cy = y + h / 2;

  if (info.kind === "event") {
    const position = info.eventPosition ?? "intermediate";
    const strokeWidth = position === "end" ? 4 : position === "start" ? 1.5 : 2;
    const ellipse: EllipseItem = {
      kind: "ellipse",
      x,
      y,
      w,
      h,
      fill: style.fill,
      stroke: style.stroke,
      strokeWidth
    };
    if (info.interrupting === false && position === "boundary") ellipse.dash = true;
    pushItem(sink, ellipse);
    if (info.symbol) {
      const marker: SymbolItem = {
        kind: "symbol",
        symbol: info.symbol,
        cx,
        cy,
        size: Math.min(w, h) * 0.46,
        color: style.stroke
      };
      pushItem(sink, marker);
    }
    if (info.name) {
      pushItem(sink, centeredText(info.name, cx, y + h + 4, Math.max(90, w + 60), 11, style.textColor));
    }
    return;
  }

  if (info.kind === "gateway") {
    const diamond: DiamondItem = {
      kind: "diamond",
      x,
      y,
      w,
      h,
      fill: style.fill,
      stroke: style.stroke,
      strokeWidth: 1.5
    };
    pushItem(sink, diamond);
    const gw = info.gateway;
    if (gw) {
      const visible = shapeEl.attr("isMarkerVisible") !== "false";
      const markerName: SymbolName =
        gw === "exclusive" ? "exclusive" : gw === "parallel" ? "parallel" : gw === "inclusive" ? "inclusive" : "eventBased";
      if (gw !== "exclusive" || visible) {
        const symbol: SymbolName = gw === "complex" ? "complex" : markerName;
        const marker: SymbolItem = {
          kind: "symbol",
          symbol,
          cx,
          cy,
          size: Math.min(w, h) * 0.42,
          color: style.stroke
        };
        pushItem(sink, marker);
      }
    }
    if (info.name) {
      const lb = shapeLabelBounds(shapeEl);
      if (lb) {
        pushItem(sink, centeredText(info.name, lb.x + lb.w / 2, lb.y, Math.max(90, lb.w + 40), 11, style.textColor));
      } else {
        pushItem(sink, centeredText(info.name, cx, y + h + 4, Math.max(90, w + 40), 11, style.textColor));
      }
    }
    return;
  }

  if (info.kind === "task" || info.kind === "callActivity") {
    const rect: RectItem = {
      kind: "rect",
      x,
      y,
      w,
      h,
      rx: 8,
      fill: style.fill,
      stroke: style.stroke,
      strokeWidth: info.kind === "callActivity" ? 3.2 : 1.5
    };
    pushItem(sink, rect);
    if (info.taskMarker) {
      const marker: SymbolItem = {
        kind: "symbol",
        symbol: info.taskMarker,
        cx: x + 15,
        cy: y + 15,
        size: 12,
        color: style.stroke
      };
      pushItem(sink, marker);
    }
    if (info.name) {
      const maxWidth = Math.max(24, w - 16);
      const top = y + centeredTextTop(info.name, h, maxWidth, DEFAULT_FONT);
      pushItem(sink, centeredText(info.name, cx, top, maxWidth, DEFAULT_FONT, style.textColor));
    }
    return;
  }

  if (info.kind === "subProcess") {
    const expanded = shapeEl.attr("isExpanded") === "true";
    const rect: RectItem = {
      kind: "rect",
      x,
      y,
      w,
      h,
      rx: expanded ? 4 : 8,
      fill: style.fill,
      stroke: style.stroke,
      strokeWidth: 1.5
    };
    pushItem(sink, rect);
    if (!expanded) {
      const marker: SymbolItem = {
        kind: "symbol",
        symbol: "subProcess",
        cx,
        cy: y + h - 11,
        size: 11,
        color: style.stroke
      };
      pushItem(sink, marker);
      if (info.name) {
        const maxWidth = Math.max(24, w - 16);
        const top = y + centeredTextTop(info.name, h - 12, maxWidth, DEFAULT_FONT);
        pushItem(sink, centeredText(info.name, cx, top, maxWidth, DEFAULT_FONT, style.textColor));
      }
    } else if (info.name) {
      pushItem(sink, {
        kind: "text",
        x: x + 8,
        y: y + 4,
        w: Math.max(24, w - 16),
        h: 18,
        text: info.name,
        size: DEFAULT_FONT,
        color: style.textColor,
        align: "left",
        wrap: true,
        bold: true
      });
    }
    return;
  }

  if (info.kind === "textAnnotation") {
    const bracket: LineItem = {
      kind: "line",
      points: [x + 5, y, x - 5, y, x - 5, y + h, x + 5, y + h],
      color: style.stroke,
      arrow: false,
      width: 1.5
    };
    pushItem(sink, bracket);
    if (info.name) {
      const maxWidth = Math.max(24, w - 14);
      const textH = estimateLineCount(info.name, maxWidth, DEFAULT_FONT) * DEFAULT_FONT * 1.35;
      pushItem(sink, {
        kind: "text",
        x: x + 10,
        y: y + Math.max(4, (h - textH) / 2),
        w: maxWidth,
        h,
        text: info.name,
        size: DEFAULT_FONT,
        color: style.textColor,
        align: "left",
        wrap: true
      });
    }
    return;
  }

  if (info.kind === "dataObject" || info.kind === "dataStore") {
    const rect: RectItem = {
      kind: "rect",
      x,
      y,
      w,
      h,
      rx: info.kind === "dataStore" ? h / 2 : 2,
      fill: style.fill,
      stroke: style.stroke,
      strokeWidth: 1.2
    };
    pushItem(sink, rect);
    if (info.name) {
      pushItem(sink, centeredText(info.name, cx, y + h + 4, Math.max(90, w + 50), 11, style.textColor));
    }
    return;
  }

  if (info.kind === "group") {
    const rect: RectItem = {
      kind: "rect",
      x,
      y,
      w,
      h,
      rx: 8,
      stroke: style.stroke,
      strokeWidth: 1.5,
      dash: true,
      noFill: true,
      behind: true
    };
    pushItem(sink, rect);
    if (info.name) {
      pushItem(sink, {
        kind: "text",
        x: x + 8,
        y: y + 4,
        w: Math.max(24, w - 16),
        h: 18,
        text: info.name,
        size: DEFAULT_FONT,
        color: style.textColor,
        align: "left",
        wrap: true
      });
    }
    return;
  }

  if (info.kind === "pool" || info.kind === "lane") {
    const rect: RectItem = {
      kind: "rect",
      x,
      y,
      w,
      h,
      fill: style.fill,
      stroke: style.stroke,
      strokeWidth: 1.5,
      behind: true
    };
    pushItem(sink, rect);
    if (info.name) {
      if (info.kind === "pool" && headerW !== undefined) {
        // 池头是左侧窄条：名称逐字竖排，避免横排溢出压到泳道名
        const chars = Array.from(info.name);
        const lineHeight = DEFAULT_FONT * 1.35;
        const maxLines = Math.max(1, Math.floor(Math.max(1, h - 8) / lineHeight));
        const shown = chars.slice(0, maxLines);
        if (chars.length > maxLines) shown[shown.length - 1] = "…";
        const totalH = shown.length * lineHeight;
        pushItem(sink, {
          kind: "text",
          x,
          y: y + Math.max(4, (h - totalH) / 2),
          w: headerW,
          h: totalH,
          text: shown.join("\n"),
          size: DEFAULT_FONT,
          color: style.textColor,
          align: "center",
          bold: true
        });
      } else {
        pushItem(sink, {
          kind: "text",
          x: x + 8,
          y: y + 5,
          w: Math.max(24, w - 16),
          h: 18,
          text: info.name,
          size: DEFAULT_FONT,
          color: style.textColor,
          align: "left",
          bold: info.kind === "pool"
        });
      }
    }
  }
}

function emitEdge(
  edgeEl: XmlElement,
  info: BpmnElement | undefined,
  sink: ItemSink,
  ctx: ParseContext,
  warn: BpmnWarnState
): void {
  const waypoints = edgeEl.findAll("waypoint");
  const points: number[] = [];
  for (let i = 0; i < waypoints.length; i++) {
    const wx = numAttr(waypoints[i], "x", 0);
    const wy = numAttr(waypoints[i], "y", 0);
    points.push(wx, wy);
  }
  if (points.length < 4) {
    if (!warn.edge) {
      warn.edge = true;
      ctx.warn("diagram.edge", "部分连线缺少有效端点，已忽略");
    }
    return;
  }
  const style = readShapeStyle(edgeEl, info);
  const flowType = info?.flowType ?? "sequenceFlow";
  const line: LineItem = {
    kind: "line",
    points,
    color: style.stroke,
    width: flowType === "sequenceFlow" ? 1.6 : 1.4
  };
  if (flowType === "sequenceFlow") {
    line.arrow = true;
    line.arrowStyle = "filled";
  } else if (flowType === "messageFlow") {
    line.arrow = true;
    line.arrowStyle = "open";
    line.dash = true;
  } else if (flowType === "dataInputAssociation" || flowType === "dataOutputAssociation") {
    line.arrow = true;
    line.arrowStyle = "open";
    line.dash = true;
  } else {
    line.arrow = false;
    line.dash = true;
  }
  pushItem(sink, line);

  if (!info || !info.name) return;
  const labelEl = edgeEl.find("BPMNLabel");
  const labelBounds = labelEl ? labelEl.find("Bounds") : undefined;
  let tx: number;
  let ty: number;
  let labelW = 120;
  let labelAlign: "center" | "left" = "center";
  if (labelBounds) {
    tx = numAttr(labelBounds, "x", 0);
    ty = numAttr(labelBounds, "y", 0);
    const lw = numAttr(labelBounds, "width", 0);
    if (lw > 0) labelW = Math.min(240, lw);
  } else {
    const anchor = polylineMidpoint(points);
    if (anchor.horizontal) {
      tx = anchor.x - labelW / 2;
      ty = anchor.y - 18;
    } else {
      tx = anchor.x + 8;
      ty = anchor.y - 6;
      labelAlign = "left";
    }
  }
  pushItem(sink, {
    kind: "text",
    x: tx,
    y: ty,
    w: labelW,
    h: 16,
    text: info.name,
    size: 11,
    color: style.textColor,
    align: labelAlign,
    wrap: true
  });
}

interface ShapeBox {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 计算每个池左侧头部宽度（池内泳道的最左 x 与池左边界之差），用于竖排池名 */
function collectPoolHeaders(children: XmlElement[], elements: Map<string, BpmnElement>): Map<string, number> {
  const pools: ShapeBox[] = [];
  const lanes: ShapeBox[] = [];
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child.local !== "BPMNShape") continue;
    const refId = child.attr("bpmnElement") ?? child.attrLocal("bpmnElement") ?? "";
    const info = elements.get(refId);
    if (!info || (info.kind !== "pool" && info.kind !== "lane")) continue;
    const bounds = child.find("Bounds");
    if (!bounds) continue;
    const box: ShapeBox = {
      id: refId,
      x: numAttr(bounds, "x", 0),
      y: numAttr(bounds, "y", 0),
      w: Math.max(1, numAttr(bounds, "width", 0)),
      h: Math.max(1, numAttr(bounds, "height", 0))
    };
    if (info.kind === "pool") pools.push(box);
    else lanes.push(box);
  }
  const headers = new Map<string, number>();
  for (let i = 0; i < pools.length; i++) {
    const pool = pools[i];
    let minX = Infinity;
    for (let j = 0; j < lanes.length; j++) {
      const lane = lanes[j];
      if (lane.x <= pool.x) continue;
      if (lane.y < pool.y - 1 || lane.y + lane.h > pool.y + pool.h + 1) continue;
      if (lane.x < minX) minX = lane.x;
    }
    if (isFinite(minX) && minX - pool.x >= 16) headers.set(pool.id, minX - pool.x);
  }
  return headers;
}

/** 解析 BPMN 2.0 XML 为统一图表模型（Worker 可执行） */
export function parseBpmnText(
  text: string,
  ctx: ParseContext,
  warn: BpmnWarnState
): DiagramDoc {
  const trimmed = text.replace(/^\uFEFF/, "").trim();
  if (!trimmed) throw corrupt("BPMN 文件内容为空");
  let root: XmlElement;
  try {
    root = parseXml(trimmed, { maxDepth: ctx.limits.maxXmlDepth, maxBytes: ctx.limits.maxXmlBytes });
  } catch (err) {
    if (err instanceof OpenLoomFileViewerError) throw err;
    throw corrupt("BPMN XML 解析失败");
  }
  if (root.local !== "definitions") {
    throw corrupt("不是有效的 BPMN 文件（缺少 definitions 根元素）");
  }

  const elements = collectElements(root);
  const diagrams = collectByLocal(root, "BPMNDiagram");
  const pages: DiagramPage[] = [];
  let totalShapes = 0;

  for (let i = 0; i < diagrams.length; i++) {
    ctx.throwIfAborted();
    const diagram = diagrams[i];
    const plane = collectByLocal(diagram, "BPMNPlane")[0];
    if (!plane) continue;
    const sink: ItemSink = { items: [], truncated: false };
    const children = plane.children;
    const poolHeader = collectPoolHeaders(children, elements);
    for (let j = 0; j < children.length; j++) {
      const child = children[j];
      if (child.local === "BPMNShape") {
        totalShapes++;
        const refId = child.attr("bpmnElement") ?? child.attrLocal("bpmnElement") ?? "";
        emitShape(child, elements.get(refId), sink, poolHeader.get(refId));
      } else if (child.local === "BPMNEdge") {
        totalShapes++;
        const refId = child.attr("bpmnElement") ?? child.attrLocal("bpmnElement") ?? "";
        emitEdge(child, elements.get(refId), sink, ctx, warn);
      }
      if (sink.truncated && !warn.limit) {
        warn.limit = true;
        ctx.warn("diagram.limit", `图表元素超过 ${MAX_ITEMS} 个，已截断显示`);
      }
      if (sink.truncated) break;
    }
    const name = (diagram.attr("name") ?? "").trim() || `第 ${i + 1} 页`;
    pages.push({ name, items: sink.items });
    ctx.progress(0.2 + (0.7 * (i + 1)) / diagrams.length, "解析工作流图");
  }

  if (pages.length === 0 || totalShapes === 0) {
    if (!warn.layout) {
      warn.layout = true;
      ctx.warn("diagram.layout", "BPMN 文件缺少图形坐标信息（BPMNDiagram），无法还原布局");
    }
    if (pages.length === 0) {
      pages.push({ name: "第 1 页", items: [] });
    }
  }

  return { format: "bpmn", kind: "figure", pages };
}
