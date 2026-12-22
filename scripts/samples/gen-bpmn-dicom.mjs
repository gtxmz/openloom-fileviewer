/**
 * playground 内置样本生成模块（BPMN 2.0 / DICOM）。
 * 由调用方传入输出目录（playground/public/samples），生成逻辑独立于 gen-samples.mjs。
 * 所有样本均为脚本合成，不含任何真实文件或真实个人数据。
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";

/* ───────────────────────── 字节读写辅助 ───────────────────────── */

function writeU16LE(buf, o, v) {
  buf[o] = v & 0xff;
  buf[o + 1] = (v >>> 8) & 0xff;
}

function writeU32LE(buf, o, v) {
  buf[o] = v & 0xff;
  buf[o + 1] = (v >>> 8) & 0xff;
  buf[o + 2] = (v >>> 16) & 0xff;
  buf[o + 3] = (v >>> 24) & 0xff;
}

function asciiBytes(s) {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

function concatBytes(parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

/* ───────────────────────── BPMN 2.0 ───────────────────────── */

function buildBpmn() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
  xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
  xmlns:dc="http://www.omg.org/spec/DD/20100524/DC"
  xmlns:di="http://www.omg.org/spec/DD/20100524/DI"
  xmlns:bioc="http://bpmn.io/schema/bpmn/biocolor/1.0"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  id="Definitions_Order" targetNamespace="http://openloom.example/bpmn/order">
  <bpmn:collaboration id="Collaboration_Order">
    <bpmn:participant id="Participant_Shop" name="订单处理" processRef="Process_Order" />
  </bpmn:collaboration>
  <bpmn:process id="Process_Order" name="订单处理流程" isExecutable="false">
    <bpmn:laneSet id="LaneSet_Order">
      <bpmn:lane id="Lane_Sales" name="销售">
        <bpmn:flowNodeRef>StartEvent_Order</bpmn:flowNodeRef>
        <bpmn:flowNodeRef>UserTask_Review</bpmn:flowNodeRef>
      </bpmn:lane>
      <bpmn:lane id="Lane_Warehouse" name="仓储">
        <bpmn:flowNodeRef>Gateway_Stock</bpmn:flowNodeRef>
        <bpmn:flowNodeRef>ServiceTask_Reserve</bpmn:flowNodeRef>
        <bpmn:flowNodeRef>UserTask_Restock</bpmn:flowNodeRef>
        <bpmn:flowNodeRef>SubProcess_Check</bpmn:flowNodeRef>
        <bpmn:flowNodeRef>EndEvent_Done</bpmn:flowNodeRef>
      </bpmn:lane>
    </bpmn:laneSet>
    <bpmn:startEvent id="StartEvent_Order" name="收到订单">
      <bpmn:messageEventDefinition id="MessageEventDef_1" />
    </bpmn:startEvent>
    <bpmn:userTask id="UserTask_Review" name="审核订单" bioc:stroke="#2563eb" bioc:fill="#eff6ff" />
    <bpmn:exclusiveGateway id="Gateway_Stock" name="有库存？" />
    <bpmn:serviceTask id="ServiceTask_Reserve" name="锁定库存" bioc:stroke="#059669" bioc:fill="#ecfdf5" />
    <bpmn:userTask id="UserTask_Restock" name="人工补货" />
    <bpmn:subProcess id="SubProcess_Check" name="质检子流程" />
    <bpmn:endEvent id="EndEvent_Done" name="处理完成">
      <bpmn:terminateEventDefinition id="TerminateEventDef_1" />
    </bpmn:endEvent>
    <bpmn:textAnnotation id="TextAnnotation_Note">
      <bpmn:text>库存不足时
转人工补货</bpmn:text>
    </bpmn:textAnnotation>
    <bpmn:dataObjectReference id="DataObject_Order" name="订单数据" />
    <bpmn:group id="Group_Flow" categoryValueRef="CategoryValue_1" />
    <bpmn:sequenceFlow id="Flow_1" name="提交" sourceRef="StartEvent_Order" targetRef="UserTask_Review" />
    <bpmn:sequenceFlow id="Flow_2" name="通过" sourceRef="UserTask_Review" targetRef="Gateway_Stock" />
    <bpmn:sequenceFlow id="Flow_3" name="是" sourceRef="Gateway_Stock" targetRef="ServiceTask_Reserve" />
    <bpmn:sequenceFlow id="Flow_4" name="否" sourceRef="Gateway_Stock" targetRef="UserTask_Restock" />
    <bpmn:sequenceFlow id="Flow_5" sourceRef="ServiceTask_Reserve" targetRef="SubProcess_Check" />
    <bpmn:sequenceFlow id="Flow_6" sourceRef="UserTask_Restock" targetRef="SubProcess_Check" />
    <bpmn:sequenceFlow id="Flow_7" sourceRef="SubProcess_Check" targetRef="EndEvent_Done" />
    <bpmn:association id="Association_Note" sourceRef="TextAnnotation_Note" targetRef="Gateway_Stock" />
  </bpmn:process>
  <bpmndi:BPMNDiagram id="BPMNDiagram_Order" name="订单处理流程">
    <bpmndi:BPMNPlane id="BPMNPlane_Order" bpmnElement="Collaboration_Order">
      <bpmndi:BPMNShape id="Participant_Shop_di" bpmnElement="Participant_Shop" isHorizontal="true">
        <dc:Bounds x="40" y="40" width="960" height="470" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="Lane_Sales_di" bpmnElement="Lane_Sales" isHorizontal="true">
        <dc:Bounds x="70" y="40" width="930" height="220" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="Lane_Warehouse_di" bpmnElement="Lane_Warehouse" isHorizontal="true">
        <dc:Bounds x="70" y="260" width="930" height="250" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="Group_Flow_di" bpmnElement="Group_Flow">
        <dc:Bounds x="890" y="270" width="105" height="130" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="StartEvent_Order_di" bpmnElement="StartEvent_Order">
        <dc:Bounds x="110" y="132" width="36" height="36" />
        <bpmndi:BPMNLabel>
          <dc:Bounds x="102" y="174" width="52" height="14" />
        </bpmndi:BPMNLabel>
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="UserTask_Review_di" bpmnElement="UserTask_Review">
        <dc:Bounds x="230" y="110" width="120" height="80" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="Gateway_Stock_di" bpmnElement="Gateway_Stock" isMarkerVisible="true">
        <dc:Bounds x="430" y="295" width="50" height="50" />
        <bpmndi:BPMNLabel>
          <dc:Bounds x="370" y="352" width="68" height="14" />
        </bpmndi:BPMNLabel>
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="ServiceTask_Reserve_di" bpmnElement="ServiceTask_Reserve">
        <dc:Bounds x="550" y="280" width="120" height="80" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="UserTask_Restock_di" bpmnElement="UserTask_Restock">
        <dc:Bounds x="550" y="410" width="120" height="80" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="SubProcess_Check_di" bpmnElement="SubProcess_Check" isExpanded="false">
        <dc:Bounds x="750" y="280" width="130" height="80" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="EndEvent_Done_di" bpmnElement="EndEvent_Done">
        <dc:Bounds x="925" y="302" width="36" height="36" />
        <bpmndi:BPMNLabel>
          <dc:Bounds x="917" y="344" width="52" height="14" />
        </bpmndi:BPMNLabel>
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="TextAnnotation_Note_di" bpmnElement="TextAnnotation_Note">
        <dc:Bounds x="150" y="298" width="96" height="44" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="DataObject_Order_di" bpmnElement="DataObject_Order">
        <dc:Bounds x="120" y="400" width="36" height="50" />
        <bpmndi:BPMNLabel>
          <dc:Bounds x="107" y="454" width="62" height="14" />
        </bpmndi:BPMNLabel>
      </bpmndi:BPMNShape>
      <bpmndi:BPMNEdge id="Flow_1_di" bpmnElement="Flow_1">
        <di:waypoint x="146" y="150" />
        <di:waypoint x="230" y="150" />
        <bpmndi:BPMNLabel>
          <dc:Bounds x="176" y="132" width="24" height="14" />
        </bpmndi:BPMNLabel>
      </bpmndi:BPMNEdge>
      <bpmndi:BPMNEdge id="Flow_2_di" bpmnElement="Flow_2">
        <di:waypoint x="350" y="150" />
        <di:waypoint x="455" y="150" />
        <di:waypoint x="455" y="295" />
        <bpmndi:BPMNLabel>
          <dc:Bounds x="390" y="132" width="24" height="14" />
        </bpmndi:BPMNLabel>
      </bpmndi:BPMNEdge>
      <bpmndi:BPMNEdge id="Flow_3_di" bpmnElement="Flow_3">
        <di:waypoint x="480" y="320" />
        <di:waypoint x="550" y="320" />
      </bpmndi:BPMNEdge>
      <bpmndi:BPMNEdge id="Flow_4_di" bpmnElement="Flow_4">
        <di:waypoint x="455" y="345" />
        <di:waypoint x="455" y="450" />
        <di:waypoint x="550" y="450" />
        <bpmndi:BPMNLabel>
          <dc:Bounds x="462" y="410" width="24" height="14" />
        </bpmndi:BPMNLabel>
      </bpmndi:BPMNEdge>
      <bpmndi:BPMNEdge id="Flow_5_di" bpmnElement="Flow_5">
        <di:waypoint x="670" y="320" />
        <di:waypoint x="750" y="320" />
      </bpmndi:BPMNEdge>
      <bpmndi:BPMNEdge id="Flow_6_di" bpmnElement="Flow_6">
        <di:waypoint x="670" y="450" />
        <di:waypoint x="815" y="450" />
        <di:waypoint x="815" y="360" />
      </bpmndi:BPMNEdge>
      <bpmndi:BPMNEdge id="Flow_7_di" bpmnElement="Flow_7">
        <di:waypoint x="880" y="320" />
        <di:waypoint x="925" y="320" />
      </bpmndi:BPMNEdge>
      <bpmndi:BPMNEdge id="Association_Note_di" bpmnElement="Association_Note">
        <di:waypoint x="246" y="320" />
        <di:waypoint x="430" y="320" />
      </bpmndi:BPMNEdge>
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
</bpmn:definitions>
`;
}

/* ───────────────────────── DICOM ───────────────────────── */

const LONG_VRS = { OB: true, OD: true, OF: true, OL: true, OW: true, SQ: true, UC: true, UN: true, UR: true, UT: true };

function padEven(bytes, padByte) {
  if (bytes.length % 2 === 0) return bytes;
  const out = new Uint8Array(bytes.length + 1);
  out.set(bytes, 0);
  out[bytes.length] = padByte;
  return out;
}

function dicomElem(group, element, vr, data) {
  const out = new Uint8Array(8 + data.length);
  writeU16LE(out, 0, group);
  writeU16LE(out, 2, element);
  out[4] = vr.charCodeAt(0);
  out[5] = vr.charCodeAt(1);
  if (LONG_VRS[vr]) {
    const long = new Uint8Array(12 + data.length);
    long.set(out.subarray(0, 8), 0);
    writeU32LE(long, 8, data.length);
    long.set(data, 12);
    return long;
  }
  writeU16LE(out, 6, data.length);
  out.set(data, 8);
  return out;
}

function strElem(group, element, vr, text) {
  const padByte = vr === "UI" ? 0 : 0x20;
  return dicomElem(group, element, vr, padEven(asciiBytes(text), padByte));
}

function utf8Elem(group, element, vr, text) {
  return dicomElem(group, element, vr, padEven(new TextEncoder().encode(text), 0x20));
}

function usElem(group, element, n) {
  const b = new Uint8Array(2);
  writeU16LE(b, 0, n);
  return dicomElem(group, element, "US", b);
}

function ulElem(group, element, n) {
  const b = new Uint8Array(4);
  writeU32LE(b, 0, n);
  return dicomElem(group, element, "UL", b);
}

/** 合成 256×256 8 位 CT 阅片风格灰度图：圆形主体 + 高密度结节 + 背景渐变 */
function buildDicomPixels(size) {
  const out = new Uint8Array(size * size);
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const radius = size * 0.42;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const d = Math.sqrt(dx * dx + dy * dy);
      let v = 12 + Math.round((y / size) * 30);
      if (d <= radius) {
        const edge = Math.min(1, (radius - d) / (radius * 0.08));
        const body = 96 + Math.round(Math.sin(x * 0.11) * 10 + Math.cos(y * 0.07) * 8);
        v = Math.round(v * (1 - edge) + body * edge);
        // 高密度结节（模拟病灶高亮）
        const nd = Math.sqrt((x - size * 0.38) ** 2 + (y - size * 0.42) ** 2);
        if (nd < size * 0.08) {
          const core = 1 - nd / (size * 0.08);
          v = Math.min(255, v + Math.round(core * 120));
        }
        // 低密度区
        const ld = Math.sqrt((x - size * 0.62) ** 2 + (y - size * 0.58) ** 2);
        if (ld < size * 0.07) {
          const core = 1 - ld / (size * 0.07);
          v = Math.max(0, v - Math.round(core * 60));
        }
      }
      out[y * size + x] = v;
    }
  }
  return out;
}

function buildDicom() {
  const size = 256;
  const pixels = buildDicomPixels(size);
  const metaItems = [
    dicomElem(0x0002, 0x0001, "OB", Uint8Array.from([0x00, 0x01])),
    strElem(0x0002, 0x0002, "UI", "1.2.840.10008.5.1.4.1.1.2"),
    strElem(0x0002, 0x0003, "UI", "1.2.826.0.1.3680043.8.498.1.1"),
    strElem(0x0002, 0x0010, "UI", "1.2.840.10008.1.2.1"),
    strElem(0x0002, 0x0012, "UI", "1.2.826.0.1.3680043.8.498.1")
  ];
  let metaBodyLen = 0;
  for (const it of metaItems) metaBodyLen += it.length;
  const meta = concatBytes([ulElem(0x0002, 0x0000, metaBodyLen), ...metaItems]);

  const datasetItems = [
    strElem(0x0008, 0x0005, "CS", "ISO_IR 192"),
    strElem(0x0008, 0x0016, "UI", "1.2.840.10008.5.1.4.1.1.2"),
    strElem(0x0008, 0x0018, "UI", "1.2.826.0.1.3680043.8.498.1.1"),
    strElem(0x0008, 0x0020, "DA", "20260101"),
    strElem(0x0008, 0x0030, "TM", "093000"),
    strElem(0x0008, 0x0060, "CS", "CT"),
    strElem(0x0008, 0x0070, "LO", "OpenLoom Synthetic"),
    utf8Elem(0x0010, 0x0010, "PN", "模拟患者^演示"),
    strElem(0x0010, 0x0020, "LO", "SYN-0001"),
    strElem(0x0010, 0x0040, "CS", "O"),
    strElem(0x0018, 0x0050, "DS", "2.0"),
    strElem(0x0020, 0x000D, "UI", "1.2.826.0.1.3680043.8.498.1.10"),
    strElem(0x0020, 0x000E, "UI", "1.2.826.0.1.3680043.8.498.1.11"),
    strElem(0x0020, 0x0013, "IS", "1"),
    usElem(0x0028, 0x0002, 1),
    strElem(0x0028, 0x0004, "CS", "MONOCHROME2"),
    usElem(0x0028, 0x0010, size),
    usElem(0x0028, 0x0011, size),
    strElem(0x0028, 0x0030, "DS", "0.5\\0.5"),
    usElem(0x0028, 0x0100, 8),
    usElem(0x0028, 0x0101, 8),
    usElem(0x0028, 0x0102, 7),
    usElem(0x0028, 0x0103, 0),
    strElem(0x0028, 0x1050, "DS", "128"),
    strElem(0x0028, 0x1051, "DS", "256"),
    strElem(0x0028, 0x1052, "DS", "0"),
    strElem(0x0028, 0x1053, "DS", "1"),
    dicomElem(0x7fe0, 0x0010, "OW", pixels)
  ];
  const preamble = new Uint8Array(128);
  return concatBytes([preamble, asciiBytes("DICM"), meta, ...datasetItems]);
}

/* ───────────────────────── 入口 ───────────────────────── */

export function generate(outDir) {
  const entries = [];
  const logs = [];
  const emit = (fileName, data, name, desc) => {
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
    writeFileSync(join(outDir, fileName), bytes);
    logs.push([fileName, bytes.length]);
    entries.push({ name, file: fileName, desc });
  };

  emit(
    "bpmn-sample.bpmn",
    buildBpmn(),
    "BPMN 工作流（bpmn）",
    "订单处理流程：池与双泳道、消息开始事件、用户任务（审核订单/人工补货）、排他网关、服务任务、折叠子流程、终止结束事件、文本注释、数据对象与分组，带 BPMNDI 坐标"
  );
  emit(
    "dicom-sample.dcm",
    buildDicom(),
    "DICOM 医疗影像（dcm）",
    "256×256 8 位 CT 风格合成灰度图（Explicit VR Little Endian）：患者/模态/窗宽窗位等标签，可调窗位与窗宽"
  );

  return { entries, logs };
}
