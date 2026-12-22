import { describe, expect, it } from "vitest";
import { strToU8 } from "fflate";
import { OpenLoomFileViewerError, resolveLimits, type ParseContext } from "@open-loom.com/fileviewer-core";
import { parseDiagram } from "../parse";
import type {
  DiamondItem,
  DiagramDoc,
  DiagramItem,
  EllipseItem,
  LineItem,
  RectItem,
  SymbolItem,
  TextItem
} from "../model";

function toBuf(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function makeCtx(format?: string, warnings: string[] = []): ParseContext {
  return {
    format,
    limits: resolveLimits(),
    warn: code => {
      warnings.push(code);
    },
    progress: () => {},
    isAborted: () => false,
    throwIfAborted: () => {}
  };
}

function parseXmlText(xml: string, format: string | undefined = "bpmn", warnings: string[] = []): DiagramDoc {
  return parseDiagram(toBuf(strToU8(xml)), makeCtx(format, warnings));
}

/** 泳道 + 开始事件 + 用户任务 + 排他网关 + 服务任务 + 结束事件 + 子流程 + 注释 + 数据对象 */
function sampleBpmn(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
  xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
  xmlns:dc="http://www.omg.org/spec/DD/20100524/DC"
  xmlns:di="http://www.omg.org/spec/DD/20100524/DI"
  xmlns:bioc="http://bpmn.io/schema/bpmn/biocolor/1.0"
  id="Definitions_1" targetNamespace="http://bpmn.io/schema/bpmn">
  <bpmn:collaboration id="Collaboration_1">
    <bpmn:participant id="Participant_1" name="审批流程" processRef="Process_1" />
  </bpmn:collaboration>
  <bpmn:process id="Process_1" isExecutable="true">
    <bpmn:laneSet id="LaneSet_1">
      <bpmn:lane id="Lane_1" name="申请人">
        <bpmn:flowNodeRef>StartEvent_1</bpmn:flowNodeRef>
      </bpmn:lane>
    </bpmn:laneSet>
    <bpmn:startEvent id="StartEvent_1" name="提交">
      <bpmn:messageEventDefinition id="MessageEventDefinition_1" />
    </bpmn:startEvent>
    <bpmn:userTask id="UserTask_1" name="填写申请" bioc:stroke="#2563eb" bioc:fill="#dbeafe" />
    <bpmn:exclusiveGateway id="Gateway_1" name="是否通过" />
    <bpmn:serviceTask id="ServiceTask_1" name="通知系统" />
    <bpmn:subProcess id="SubProcess_1" name="复核子流程" />
    <bpmn:callActivity id="CallActivity_1" name="外部流程" />
    <bpmn:endEvent id="EndEvent_1" name="结束">
      <bpmn:terminateEventDefinition id="TerminateEventDefinition_1" />
    </bpmn:endEvent>
    <bpmn:textAnnotation id="TextAnnotation_1">
      <bpmn:text>备注说明</bpmn:text>
    </bpmn:textAnnotation>
    <bpmn:dataObjectReference id="DataObjectReference_1" name="申请表" />
    <bpmn:group id="Group_1" />
    <bpmn:sequenceFlow id="Flow_1" name="通过" sourceRef="StartEvent_1" targetRef="UserTask_1" />
    <bpmn:sequenceFlow id="Flow_2" sourceRef="UserTask_1" targetRef="Gateway_1" />
    <bpmn:messageFlow id="Flow_3" name="外部消息" sourceRef="ServiceTask_1" targetRef="EndEvent_1" />
    <bpmn:association id="Flow_4" sourceRef="TextAnnotation_1" targetRef="UserTask_1" />
  </bpmn:process>
  <bpmndi:BPMNDiagram id="BPMNDiagram_1" name="主流程">
    <bpmndi:BPMNPlane id="BPMNPlane_1" bpmnElement="Collaboration_1">
      <bpmndi:BPMNShape id="Participant_1_di" bpmnElement="Participant_1">
        <dc:Bounds x="100" y="50" width="900" height="320" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="Lane_1_di" bpmnElement="Lane_1">
        <dc:Bounds x="130" y="50" width="870" height="160" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="StartEvent_1_di" bpmnElement="StartEvent_1">
        <dc:Bounds x="180" y="100" width="36" height="36" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="UserTask_1_di" bpmnElement="UserTask_1">
        <dc:Bounds x="270" y="78" width="100" height="80" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="Gateway_1_di" bpmnElement="Gateway_1" isMarkerVisible="true">
        <dc:Bounds x="420" y="93" width="50" height="50" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="ServiceTask_1_di" bpmnElement="ServiceTask_1">
        <dc:Bounds x="520" y="78" width="100" height="80" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="SubProcess_1_di" bpmnElement="SubProcess_1" isExpanded="false">
        <dc:Bounds x="520" y="180" width="100" height="80" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="CallActivity_1_di" bpmnElement="CallActivity_1">
        <dc:Bounds x="660" y="78" width="100" height="80" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="EndEvent_1_di" bpmnElement="EndEvent_1">
        <dc:Bounds x="800" y="100" width="36" height="36" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="TextAnnotation_1_di" bpmnElement="TextAnnotation_1">
        <dc:Bounds x="270" y="180" width="100" height="40" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="DataObjectReference_1_di" bpmnElement="DataObjectReference_1">
        <dc:Bounds x="300" y="260" width="36" height="50" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="Group_1_di" bpmnElement="Group_1">
        <dc:Bounds x="150" y="240" width="200" height="100" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNEdge id="Flow_1_di" bpmnElement="Flow_1">
        <di:waypoint x="216" y="118" />
        <di:waypoint x="270" y="118" />
        <bpmndi:BPMNLabel>
          <dc:Bounds x="220" y="90" width="40" height="14" />
        </bpmndi:BPMNLabel>
      </bpmndi:BPMNEdge>
      <bpmndi:BPMNEdge id="Flow_2_di" bpmnElement="Flow_2">
        <di:waypoint x="370" y="118" />
        <di:waypoint x="420" y="118" />
      </bpmndi:BPMNEdge>
      <bpmndi:BPMNEdge id="Flow_3_di" bpmnElement="Flow_3">
        <di:waypoint x="570" y="158" />
        <di:waypoint x="818" y="100" />
      </bpmndi:BPMNEdge>
      <bpmndi:BPMNEdge id="Flow_4_di" bpmnElement="Flow_4">
        <di:waypoint x="320" y="180" />
        <di:waypoint x="320" y="158" />
      </bpmndi:BPMNEdge>
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
</bpmn:definitions>`;
}

function itemsOf(doc: DiagramDoc, pageIdx = 0): DiagramItem[] {
  return doc.pages[pageIdx].items;
}

describe("BPMN 解析", () => {
  it("解析基本结构与元素", () => {
    const warnings: string[] = [];
    const doc = parseXmlText(sampleBpmn(), "bpmn", warnings);
    expect(doc.format).toBe("bpmn");
    expect(doc.kind).toBe("figure");
    expect(doc.pages).toHaveLength(1);
    expect(doc.pages[0].name).toBe("主流程");
    expect(warnings).toHaveLength(0);
    const items = itemsOf(doc);

    // 泳道/池：behind 矩形
    const rects = items.filter((it): it is RectItem => it.kind === "rect");
    const pool = rects.find(r => r.behind && r.x === 100 && r.y === 50);
    expect(pool).toBeTruthy();
    const lane = rects.find(r => r.behind && r.y === 50 && r.h === 160);
    expect(lane).toBeTruthy();

    // 池名竖排在池头窄条内，不压到泳道名
    const texts = items.filter((it): it is TextItem => it.kind === "text");
    const poolLabel = texts.find(t => t.text === "审\n批\n流\n程");
    expect(poolLabel).toBeTruthy();
    expect(poolLabel!.x + poolLabel!.w).toBeLessThanOrEqual(130);
    const laneLabel = texts.find(t => t.text === "申请人");
    expect(laneLabel).toBeTruthy();
    expect(laneLabel!.x).toBe(138);

    // 开始事件：椭圆 + message 符号 + 标签
    const ellipses = items.filter((it): it is EllipseItem => it.kind === "ellipse");
    const start = ellipses.find(e => e.x === 180 && e.y === 100);
    expect(start).toBeTruthy();
    expect(start!.strokeWidth).toBe(1.5);
    const symbols = items.filter((it): it is SymbolItem => it.kind === "symbol");
    expect(symbols.some(s => s.symbol === "message" && s.cx === 198 && s.cy === 118)).toBe(true);

    // 结束事件：粗描边 + terminate 符号
    const end = ellipses.find(e => e.x === 800)!;
    expect(end.strokeWidth).toBe(4);
    expect(symbols.some(s => s.symbol === "terminate" && s.cx === 818 && s.cy === 118)).toBe(true);

    // 用户任务：圆角矩形 + 颜色扩展 + user 符号
    const userTask = rects.find(r => r.x === 270 && r.y === 78)!;
    expect(userTask.rx).toBe(8);
    expect(userTask.fill).toBe("#dbeafe");
    expect(userTask.stroke).toBe("#2563eb");
    expect(symbols.some(s => s.symbol === "user" && s.cx === 285 && s.cy === 93)).toBe(true);
    expect(texts.some(t => t.text === "填写申请" && t.align === "center" && t.wrap)).toBe(true);

    // 网关：菱形 + exclusive 符号
    const diamonds = items.filter((it): it is DiamondItem => it.kind === "diamond");
    expect(diamonds).toHaveLength(1);
    expect(diamonds[0].x).toBe(420);
    expect(symbols.some(s => s.symbol === "exclusive")).toBe(true);

    // 子流程折叠：矩形 + 底部 subProcess 符号
    expect(symbols.some(s => s.symbol === "subProcess")).toBe(true);

    // 调用活动：粗描边矩形
    const callActivity = rects.find(r => r.x === 660 && r.y === 78)!;
    expect(callActivity.strokeWidth).toBe(3.2);

    // 文本注释：括号线 + 左对齐文本
    const bracket = items.find(
      (it): it is LineItem => it.kind === "line" && it.points.length === 8 && it.points[0] === 275 && it.points[1] === 180
    );
    expect(bracket).toBeTruthy();
    expect(bracket!.arrow).toBe(false);
    expect(texts.some(t => t.text === "备注说明" && t.align === "left")).toBe(true);

    // 数据对象：下方标签
    const dataObject = rects.find(r => r.x === 300 && r.y === 260)!;
    expect(dataObject.rx).toBe(2);
    expect(texts.some(t => t.text === "申请表")).toBe(true);

    // 分组：behind 虚线无填充
    const group = rects.find(r => r.x === 150 && r.y === 240)!;
    expect(group.behind).toBe(true);
    expect(group.dash).toBe(true);
    expect(group.noFill).toBe(true);

    // 连线：sequenceFlow 实心箭头 + 标签优先取 BPMNLabel
    const lines = items.filter((it): it is LineItem => it.kind === "line");
    const flow1 = lines.find(l => l.points[0] === 216 && l.points[1] === 118)!;
    expect(flow1.arrow).toBe(true);
    expect(flow1.arrowStyle).toBe("filled");
    expect(flow1.dash).toBeUndefined();
    const label = texts.find(t => t.text === "通过")!;
    expect(label.x).toBe(220);
    expect(label.y).toBe(90);

    // 连线：messageFlow 虚线线形箭头 + 无 BPMNLabel 时取中点上方
    const flow3 = lines.find(l => l.points[0] === 570 && l.points[1] === 158)!;
    expect(flow3.arrow).toBe(true);
    expect(flow3.arrowStyle).toBe("open");
    expect(flow3.dash).toBe(true);
    const msgLabel = texts.find(t => t.text === "外部消息")!;
    expect(msgLabel).toBeTruthy();

    // 连线：association 虚线无箭头
    const flow4 = lines.find(l => l.points[0] === 320 && l.points[1] === 180)!;
    expect(flow4.arrow).toBe(false);
    expect(flow4.dash).toBe(true);
  });

  it("扩展名兜底分支可按 bpmn 解析", () => {
    const doc = parseXmlText(sampleBpmn(), "bpmn");
    expect(doc.pages[0].items.length).toBeGreaterThan(0);
    const noHint = parseXmlText(sampleBpmn(), undefined);
    expect(noHint.format).toBe("bpmn");
  });

  it("无 BPMNDiagram 时告警 diagram.layout 并返回空页", () => {
    const warnings: string[] = [];
    const xml = `<?xml version="1.0"?><definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL" id="d">
      <process id="p"><startEvent id="s" name="开始" /></process>
    </definitions>`;
    const doc = parseXmlText(xml, "bpmn", warnings);
    expect(doc.pages).toHaveLength(1);
    expect(doc.pages[0].items).toHaveLength(0);
    expect(warnings).toContain("diagram.layout");
  });

  it("元素超过上限时截断并告警 diagram.limit", () => {
    const warnings: string[] = [];
    const shapes: string[] = [];
    for (let i = 0; i < 2100; i++) {
      shapes.push(
        `<bpmndi:BPMNShape id="s${i}" bpmnElement="t${i}"><dc:Bounds x="${i * 5}" y="0" width="40" height="40" /></bpmndi:BPMNShape>`
      );
    }
    const tasks: string[] = [];
    for (let i = 0; i < 2100; i++) {
      tasks.push(`<task id="t${i}" name="任务${i}" />`);
    }
    const xml = `<?xml version="1.0"?><definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL"
      xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
      xmlns:dc="http://www.omg.org/spec/DD/20100524/DC">
      <process id="p">${tasks.join("")}</process>
      <bpmndi:BPMNDiagram id="d1"><bpmndi:BPMNPlane id="pl1">${shapes.join("")}</bpmndi:BPMNPlane></bpmndi:BPMNDiagram>
    </definitions>`;
    const doc = parseXmlText(xml, "bpmn", warnings);
    expect(doc.pages[0].items).toHaveLength(2000);
    expect(warnings).toContain("diagram.limit");
  });

  it("连线缺少有效端点时告警 diagram.edge", () => {
    const warnings: string[] = [];
    const xml = `<?xml version="1.0"?><definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL"
      xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
      xmlns:di="http://www.omg.org/spec/DD/20100524/DI">
      <process id="p"><sequenceFlow id="f1" /></process>
      <bpmndi:BPMNDiagram id="d1"><bpmndi:BPMNPlane id="pl1">
        <bpmndi:BPMNEdge id="f1_di" bpmnElement="f1"><di:waypoint x="0" y="0" /></bpmndi:BPMNEdge>
      </bpmndi:BPMNPlane></bpmndi:BPMNDiagram>
    </definitions>`;
    parseXmlText(xml, "bpmn", warnings);
    expect(warnings).toContain("diagram.edge");
  });

  it("无 BPMNLabel 的连线按折线路径中点定位标签", () => {
    const xml = `<?xml version="1.0"?><definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL"
      xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
      xmlns:di="http://www.omg.org/spec/DD/20100524/DI">
      <process id="p">
        <sequenceFlow id="F_h" name="水平" sourceRef="a" targetRef="b" />
        <sequenceFlow id="F_v" name="垂直" sourceRef="b" targetRef="c" />
        <sequenceFlow id="F_l" name="折线" sourceRef="c" targetRef="d" />
      </process>
      <bpmndi:BPMNDiagram id="d1"><bpmndi:BPMNPlane id="pl1">
        <bpmndi:BPMNEdge id="F_h_di" bpmnElement="F_h">
          <di:waypoint x="100" y="100" /><di:waypoint x="200" y="100" />
        </bpmndi:BPMNEdge>
        <bpmndi:BPMNEdge id="F_v_di" bpmnElement="F_v">
          <di:waypoint x="300" y="100" /><di:waypoint x="300" y="200" />
        </bpmndi:BPMNEdge>
        <bpmndi:BPMNEdge id="F_l_di" bpmnElement="F_l">
          <di:waypoint x="400" y="100" /><di:waypoint x="460" y="100" /><di:waypoint x="460" y="200" />
        </bpmndi:BPMNEdge>
      </bpmndi:BPMNPlane></bpmndi:BPMNDiagram>
    </definitions>`;
    const doc = parseXmlText(xml, "bpmn");
    const texts = itemsOf(doc).filter((it): it is TextItem => it.kind === "text");

    // 两点水平边：标签在中点上方居中，而不是贴到终点
    const horizontal = texts.find(t => t.text === "水平")!;
    expect(horizontal).toBeTruthy();
    expect(horizontal.x).toBe(90);
    expect(horizontal.y).toBe(82);
    expect(horizontal.align).toBe("center");

    // 垂直边：标签放在线右侧并左对齐，避免压线
    const vertical = texts.find(t => t.text === "垂直")!;
    expect(vertical).toBeTruthy();
    expect(vertical.x).toBe(308);
    expect(vertical.y).toBe(144);
    expect(vertical.align).toBe("left");

    // 折线边：按累计长度取中点（落在竖段 y=120），而不是拐角 (460,100)
    const folded = texts.find(t => t.text === "折线")!;
    expect(folded).toBeTruthy();
    expect(folded.x).toBe(468);
    expect(folded.y).toBe(114);
    expect(folded.align).toBe("left");
  });

  it("网关标签优先使用 BPMNShape 自带的 BPMNLabel 坐标", () => {
    const xml = `<?xml version="1.0"?><definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL"
      xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
      xmlns:dc="http://www.omg.org/spec/DD/20100524/DC">
      <process id="p"><exclusiveGateway id="g1" name="有库存？" /></process>
      <bpmndi:BPMNDiagram id="d1"><bpmndi:BPMNPlane id="pl1">
        <bpmndi:BPMNShape id="g1_di" bpmnElement="g1">
          <dc:Bounds x="430" y="295" width="50" height="50" />
          <bpmndi:BPMNLabel><dc:Bounds x="370" y="352" width="68" height="14" /></bpmndi:BPMNLabel>
        </bpmndi:BPMNShape>
      </bpmndi:BPMNPlane></bpmndi:BPMNDiagram>
    </definitions>`;
    const doc = parseXmlText(xml, "bpmn");
    const label = itemsOf(doc).find((it): it is TextItem => it.kind === "text" && it.text === "有库存？")!;
    expect(label).toBeTruthy();
    expect(label.y).toBe(352);
    expect(label.x + label.w / 2).toBe(370 + 68 / 2);
  });

  it("根元素不是 definitions 或空内容抛 CORRUPT", () => {
    expect(() => parseXmlText("", "bpmn")).toThrowError(OpenLoomFileViewerError);
    expect(() => parseXmlText("<root></root>", "bpmn")).toThrowError(OpenLoomFileViewerError);
    expect(() => parseXmlText("<definitions", "bpmn")).toThrowError(OpenLoomFileViewerError);
  });
});
