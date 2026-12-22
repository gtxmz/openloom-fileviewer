/**
 * playground 内置样本生成模块（binary / diagram / mesh / media-WAV）。
 * 由调用方传入输出目录（playground/public/samples），生成逻辑独立于 gen-samples.mjs。
 * 所有样本均为脚本合成，不含任何真实文件。
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { deflateRawSync } from "node:zlib";

/** ZIP 条目固定时间戳，保证重复生成字节级一致 */
const FIXED_MTIME = new Date("2024-01-01T00:00:00Z");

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

function writeU64LE(buf, o, v) {
  const hi = Math.floor(v / 0x100000000);
  const lo = v - hi * 0x100000000;
  writeU32LE(buf, o, lo);
  writeU32LE(buf, o + 4, hi);
}

function writeAscii(buf, o, s) {
  for (let i = 0; i < s.length; i++) buf[o + i] = s.charCodeAt(i) & 0xff;
}

function asciiBytes(s) {
  const out = [];
  for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i) & 0xff);
  return out;
}

/* ───────────────────────── binary：PE32+ 可执行文件 ───────────────────────── */

/**
 * PE32+ x64 可执行文件：MZ 头 + e_lfanew + PE\0\0 + COFF + 可选头（240 字节，16 个数据目录）
 * + 2 个节（.text / .rdata）+ 导入表（KERNEL32.dll、USER32.dll）。
 * 字段取值确保 binary 插件解析无告警（节表完整、导入表 RVA 可映射）。
 */
function buildPeExe() {
  const peOff = 0x40;
  const optSize = 240; // PE32+ 标准 112 + 16 个数据目录 * 8
  const rawText = 0x400;
  const rawRdata = 0x600;
  const buf = new Uint8Array(0x800);

  // DOS 头：仅保留 MZ 与 e_lfanew
  buf[0] = 0x4d;
  buf[1] = 0x5a;
  writeU32LE(buf, 0x3c, peOff);

  // PE 签名
  writeAscii(buf, peOff, "PE");
  buf[peOff + 2] = 0;
  buf[peOff + 3] = 0;

  // COFF 文件头（20 字节）
  const coff = peOff + 4;
  writeU16LE(buf, coff, 0x8664); // Machine = x64
  writeU16LE(buf, coff + 2, 2); // NumberOfSections
  writeU32LE(buf, coff + 4, 1700000000); // TimeDateStamp
  writeU16LE(buf, coff + 16, optSize); // SizeOfOptionalHeader
  writeU16LE(buf, coff + 18, 0x0022); // EXECUTABLE_IMAGE | LARGE_ADDRESS_AWARE

  // 可选头（PE32+）
  const opt = coff + 20;
  writeU16LE(buf, opt, 0x20b); // Magic = PE32+
  writeU32LE(buf, opt + 4, 0x200); // SizeOfCode
  writeU32LE(buf, opt + 8, 0x200); // SizeOfInitializedData
  writeU32LE(buf, opt + 16, 0x1000); // AddressOfEntryPoint
  writeU32LE(buf, opt + 20, 0x1000); // BaseOfCode
  writeU64LE(buf, opt + 24, 0x140000000); // ImageBase
  writeU32LE(buf, opt + 32, 0x1000); // SectionAlignment
  writeU32LE(buf, opt + 36, 0x200); // FileAlignment
  writeU16LE(buf, opt + 40, 6); // MajorOperatingSystemVersion
  writeU16LE(buf, opt + 48, 6); // MajorSubsystemVersion
  writeU32LE(buf, opt + 56, 0x3000); // SizeOfImage
  writeU32LE(buf, opt + 60, 0x400); // SizeOfHeaders
  writeU16LE(buf, opt + 68, 3); // Subsystem = Windows CUI
  writeU64LE(buf, opt + 72, 0x100000); // SizeOfStackReserve
  writeU64LE(buf, opt + 80, 0x1000); // SizeOfStackCommit
  writeU64LE(buf, opt + 88, 0x100000); // SizeOfHeapReserve
  writeU64LE(buf, opt + 96, 0x1000); // SizeOfHeapCommit
  writeU32LE(buf, opt + 108, 16); // NumberOfRvaAndSizes
  // DataDirectory[1] = Import Table（RVA 0x2000 → 文件偏移 0x600）
  writeU32LE(buf, opt + 120, 0x2000);
  writeU32LE(buf, opt + 124, 60); // 2 个导入描述符 + 1 个全 0 终止符

  // 节表（紧跟可选头，每项 40 字节）
  const sec = opt + optSize;
  writeAscii(buf, sec, ".text");
  writeU32LE(buf, sec + 8, 0x200); // VirtualSize
  writeU32LE(buf, sec + 12, 0x1000); // VirtualAddress
  writeU32LE(buf, sec + 16, 0x200); // SizeOfRawData
  writeU32LE(buf, sec + 20, rawText); // PointerToRawData
  writeU32LE(buf, sec + 36, 0x60000020); // CODE | EXECUTE | READ

  const sec2 = sec + 40;
  writeAscii(buf, sec2, ".rdata");
  writeU32LE(buf, sec2 + 8, 0x200);
  writeU32LE(buf, sec2 + 12, 0x2000);
  writeU32LE(buf, sec2 + 16, 0x200);
  writeU32LE(buf, sec2 + 20, rawRdata);
  writeU32LE(buf, sec2 + 36, 0x40000040); // INITIALIZED_DATA | READ

  // .text 入口代码：xor rax, rax; ret
  buf[rawText] = 0x48;
  buf[rawText + 1] = 0x31;
  buf[rawText + 2] = 0xc0;
  buf[rawText + 3] = 0xc3;

  // .rdata：导入描述符（RVA 0x2000 → 0x600）、DLL 名称与 IAT 占位
  const rdata = rawRdata;
  // 描述符 0：KERNEL32.dll
  writeU32LE(buf, rdata, 0x2080); // OriginalFirstThunk
  writeU32LE(buf, rdata + 4, 0); // TimeDateStamp
  writeU32LE(buf, rdata + 8, 0); // ForwarderChain
  writeU32LE(buf, rdata + 12, 0x2040); // Name RVA → 0x640
  writeU32LE(buf, rdata + 16, 0x2080); // FirstThunk
  // 描述符 1：USER32.dll
  writeU32LE(buf, rdata + 20, 0x20a0);
  writeU32LE(buf, rdata + 24, 0);
  writeU32LE(buf, rdata + 28, 0);
  writeU32LE(buf, rdata + 32, 0x2060); // Name RVA → 0x660
  writeU32LE(buf, rdata + 36, 0x20a0);
  // 描述符 2：全 0 终止符（rdata + 40..59 保持 0）

  writeAscii(buf, 0x640, "KERNEL32.dll");
  buf[0x640 + "KERNEL32.dll".length] = 0;
  writeAscii(buf, 0x660, "USER32.dll");
  buf[0x660 + "USER32.dll".length] = 0;
  // IAT 占位（RVA 0x2080 → 0x680，RVA 0x20a0 → 0x6a0）：各一个 Hint/Name RVA + 0 终止
  writeU64LE(buf, 0x680, 0x20c0); // → "ExitProcess"
  writeU64LE(buf, 0x6a0, 0x20d0); // → "MessageBoxW"
  writeU16LE(buf, 0x6c0, 0);
  writeAscii(buf, 0x6c0 + 2, "ExitProcess");
  buf[0x6c0 + 2 + "ExitProcess".length] = 0;
  writeU16LE(buf, 0x6d0, 0);
  writeAscii(buf, 0x6d0 + 2, "MessageBoxW");
  buf[0x6d0 + 2 + "MessageBoxW".length] = 0;

  return buf;
}

/* ───────────────────────── binary：WebAssembly 模块 ───────────────────────── */

function encodeU32Leb(n) {
  const out = [];
  let v = n;
  do {
    let b = v & 0x7f;
    v = Math.floor(v / 128);
    if (v > 0) b |= 0x80;
    out.push(b);
  } while (v > 0);
  return out;
}

/**
 * 合法 WebAssembly 模块（版本 1）：
 * Type / Function / Memory / Export / Code / Data 与 Custom 段。
 * 导出 () -> i32 函数 answer（返回 42）与一页内存，数据段写入 "OpenLoom"。
 */
function buildWasm() {
  const bytes = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
  const pushSection = (id, content) => {
    bytes.push(id, ...encodeU32Leb(content.length), ...content);
  };
  // Type：1 个类型 () -> i32
  pushSection(1, [1, 0x60, 0, 1, 0x7f]);
  // Function：1 个函数，类型索引 0
  pushSection(3, [1, 0]);
  // Memory：1 个内存，最小 1 页
  pushSection(5, [1, 0, 1]);
  // Export："answer" → 函数 0，"memory" → 内存 0
  pushSection(7, [
    2,
    6,
    ...asciiBytes("answer"),
    0x00,
    0,
    6,
    ...asciiBytes("memory"),
    0x02,
    0
  ]);
  // Code：函数体 i32.const 42; end
  pushSection(10, [1, 4, 0, 0x41, 0x2a, 0x0b]);
  // Data：主动段，内存 0 偏移 0 写入 "OpenLoom"
  pushSection(11, [1, 0, 0x41, 0x00, 0x0b, 8, ...asciiBytes("OpenLoom")]);
  // Custom：名称 "openloom.sample" + 任意负载
  const customName = asciiBytes("openloom.sample");
  pushSection(0, [customName.length, ...customName, ...asciiBytes("generated-by-gen-code-graph")]);
  return Uint8Array.from(bytes);
}

/* ───────────────────────── diagram：drawio ───────────────────────── */

const DRAWIO_PAGE1_MODEL = `<mxGraphModel dx="800" dy="600" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="827" pageHeight="1169" math="0" shadow="0">
  <root>
    <mxCell id="0"/>
    <mxCell id="1" parent="0"/>
    <mxCell id="client" value="浏览器客户端" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#dae8fc;strokeColor=#6c8ebf;" vertex="1" parent="1">
      <mxGeometry x="40" y="80" width="160" height="60" as="geometry"/>
    </mxCell>
    <mxCell id="gateway" value="API 网关" style="rounded=0;whiteSpace=wrap;html=1;fillColor=#d5e8d4;strokeColor=#82b366;" vertex="1" parent="1">
      <mxGeometry x="280" y="80" width="160" height="60" as="geometry"/>
    </mxCell>
    <mxCell id="parser" value="文档解析服务" style="rounded=0;whiteSpace=wrap;html=1;fillColor=#ffe6cc;strokeColor=#d79b00;" vertex="1" parent="1">
      <mxGeometry x="520" y="80" width="160" height="60" as="geometry"/>
    </mxCell>
    <mxCell id="cache" value="缓存 &amp; 队列" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#e1d5e7;strokeColor=#9673a6;" vertex="1" parent="1">
      <mxGeometry x="280" y="220" width="160" height="60" as="geometry"/>
    </mxCell>
    <mxCell id="storage" value="对象存储" style="rounded=0;whiteSpace=wrap;html=1;fillColor=#f8cecc;strokeColor=#b85450;" vertex="1" parent="1">
      <mxGeometry x="520" y="220" width="160" height="80" as="geometry"/>
    </mxCell>
    <mxCell id="edge-client-gateway" value="HTTPS" style="edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;endArrow=classic;strokeColor=#6c8ebf;" edge="1" parent="1" source="client" target="gateway">
      <mxGeometry relative="1" as="geometry"/>
    </mxCell>
    <mxCell id="edge-gateway-parser" value="路由" style="edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;endArrow=classic;strokeColor=#82b366;" edge="1" parent="1" source="gateway" target="parser">
      <mxGeometry relative="1" as="geometry"/>
    </mxCell>
    <mxCell id="edge-gateway-cache" value="读写" style="edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;endArrow=classic;strokeColor=#9673a6;" edge="1" parent="1" source="gateway" target="cache">
      <mxGeometry relative="1" as="geometry"/>
    </mxCell>
    <mxCell id="edge-parser-storage" value="持久化" style="edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;endArrow=classic;strokeColor=#b85450;" edge="1" parent="1" source="parser" target="storage">
      <mxGeometry relative="1" as="geometry"/>
    </mxCell>
  </root>
</mxGraphModel>`;

const DRAWIO_PAGE2_MODEL = `<mxGraphModel dx="800" dy="600" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="827" pageHeight="1169" math="0" shadow="0">
  <root>
    <mxCell id="0"/>
    <mxCell id="1" parent="0"/>
    <mxCell id="lb" value="负载均衡 Nginx" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#dae8fc;strokeColor=#6c8ebf;" vertex="1" parent="1">
      <mxGeometry x="60" y="100" width="160" height="60" as="geometry"/>
    </mxCell>
    <mxCell id="nodeA" value="应用节点 A" style="rounded=0;whiteSpace=wrap;html=1;fillColor=#d5e8d4;strokeColor=#82b366;" vertex="1" parent="1">
      <mxGeometry x="300" y="40" width="160" height="60" as="geometry"/>
    </mxCell>
    <mxCell id="nodeB" value="应用节点 B" style="rounded=0;whiteSpace=wrap;html=1;fillColor=#d5e8d4;strokeColor=#82b366;" vertex="1" parent="1">
      <mxGeometry x="300" y="160" width="160" height="60" as="geometry"/>
    </mxCell>
    <mxCell id="db" value="PostgreSQL 主库" style="rounded=0;whiteSpace=wrap;html=1;fillColor=#ffe6cc;strokeColor=#d79b00;" vertex="1" parent="1">
      <mxGeometry x="560" y="100" width="160" height="60" as="geometry"/>
    </mxCell>
    <mxCell id="edge-lb-a" value="" style="edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;endArrow=classic;strokeColor=#6c8ebf;" edge="1" parent="1" source="lb" target="nodeA">
      <mxGeometry relative="1" as="geometry"/>
    </mxCell>
    <mxCell id="edge-lb-b" value="" style="edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;endArrow=classic;strokeColor=#6c8ebf;" edge="1" parent="1" source="lb" target="nodeB">
      <mxGeometry relative="1" as="geometry"/>
    </mxCell>
    <mxCell id="edge-a-db" value="SQL" style="edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;endArrow=classic;strokeColor=#b85450;" edge="1" parent="1" source="nodeA" target="db">
      <mxGeometry relative="1" as="geometry"/>
    </mxCell>
    <mxCell id="edge-b-db" value="SQL" style="edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;endArrow=classic;strokeColor=#b85450;" edge="1" parent="1" source="nodeB" target="db">
      <mxGeometry relative="1" as="geometry"/>
    </mxCell>
  </root>
</mxGraphModel>`;

function buildDrawio() {
  // 压缩页：drawio 惯用 base64(deflateRaw(encodeURIComponent(xml)))
  const compressed = Buffer.from(
    deflateRawSync(strToU8(encodeURIComponent(DRAWIO_PAGE2_MODEL)))
  ).toString("base64");
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<mxfile host="app.diagrams.net" agent="OpenLoom FileViewer" version="24.0.0">
  <diagram id="page-overview" name="架构总览">
${DRAWIO_PAGE1_MODEL}
  </diagram>
  <diagram id="page-deploy" name="部署拓扑">${compressed}</diagram>
</mxfile>
`;
  return strToU8(xml);
}

/* ───────────────────────── diagram：XMind ───────────────────────── */

function buildXmind() {
  const content = [
    {
      id: "sheet-plan",
      class: "sheet",
      title: "产品规划",
      rootTopic: {
        id: "topic-root",
        class: "topic",
        title: "OpenLoom FileViewer",
        structureClass: "org.xmind.ui.logic.right",
        children: {
          attached: [
            {
              id: "topic-core",
              title: "核心能力",
              children: {
                attached: [
                  { id: "topic-parse", title: "多格式解析" },
                  { id: "topic-render", title: "Canvas 渲染" },
                  { id: "topic-lazy", title: "按需懒加载" }
                ]
              }
            },
            {
              id: "topic-plugins",
              title: "格式插件",
              children: {
                attached: [
                  {
                    id: "topic-doc",
                    title: "文档类",
                    children: {
                      attached: [
                        { id: "topic-word", title: "Word" },
                        { id: "topic-pdf", title: "PDF" },
                        { id: "topic-epub", title: "EPUB" }
                      ]
                    }
                  },
                  {
                    id: "topic-data",
                    title: "数据类",
                    children: {
                      attached: [
                        { id: "topic-excel", title: "Excel" },
                        { id: "topic-csv", title: "CSV" }
                      ]
                    }
                  },
                  {
                    id: "topic-graphic",
                    title: "图形类",
                    children: {
                      attached: [
                        { id: "topic-image", title: "图片" },
                        { id: "topic-diagram", title: "图表" },
                        { id: "topic-mesh", title: "三维模型" }
                      ]
                    }
                  }
                ]
              }
            },
            {
              id: "topic-plan",
              title: "发布计划",
              children: {
                attached: [
                  { id: "topic-alpha", title: "0.0.1 内测" },
                  { id: "topic-beta", title: "0.0.2 公测" }
                ]
              }
            }
          ]
        }
      }
    },
    {
      id: "sheet-tech",
      class: "sheet",
      title: "技术架构",
      rootTopic: {
        id: "topic-tech-root",
        class: "topic",
        title: "技术架构",
        structureClass: "org.xmind.ui.logic.right",
        children: {
          attached: [
            {
              id: "topic-core-pkg",
              title: "core 核心包",
              children: {
                attached: [
                  { id: "topic-errors", title: "错误与限额" },
                  { id: "topic-container", title: "ZIP / XML / CFB" },
                  { id: "topic-layout", title: "排版与几何" }
                ]
              }
            },
            { id: "topic-worker", title: "Worker 解析" },
            { id: "topic-main-render", title: "主线程渲染" }
          ]
        }
      }
    }
  ];
  const metadata = {
    creator: { name: "OpenLoom FileViewer", version: "0.0.2" },
    activeSheetId: "sheet-plan"
  };
  const manifest = {
    "file-entries": { "content.json": {}, "metadata.json": {} }
  };
  const zipEntry = data => [data, { mtime: FIXED_MTIME, level: 6 }];
  return zipSync({
    "content.json": zipEntry(strToU8(JSON.stringify(content, null, 2))),
    "metadata.json": zipEntry(strToU8(JSON.stringify(metadata, null, 2))),
    "manifest.json": zipEntry(strToU8(JSON.stringify(manifest, null, 2)))
  });
}

/* ───────────────────────── diagram：Excalidraw ───────────────────────── */

function buildExcalidraw() {
  const base = {
    angle: 0,
    strokeWidth: 2,
    roughness: 1,
    opacity: 100,
    seed: 1,
    version: 1,
    versionNonce: 1,
    isDeleted: false,
    boundElements: [],
    updated: 1,
    link: null,
    locked: false
  };
  const elements = [
    {
      ...base,
      id: "title-rect",
      type: "rectangle",
      x: 100,
      y: 60,
      width: 460,
      height: 64,
      strokeColor: "#1971c2",
      backgroundColor: "#d0ebff",
      fillStyle: "solid",
      roundness: { type: 3 },
      seed: 11,
      versionNonce: 11
    },
    {
      ...base,
      id: "title-text",
      type: "text",
      x: 150,
      y: 78,
      width: 360,
      height: 30,
      text: "OpenLoom FileViewer 架构示意",
      fontSize: 24,
      fontFamily: 1,
      textAlign: "left",
      verticalAlign: "top",
      containerId: "title-rect",
      originalText: "OpenLoom FileViewer 架构示意",
      lineHeight: 1.25,
      strokeColor: "#1e1e1e",
      backgroundColor: "transparent",
      fillStyle: "solid",
      seed: 12,
      versionNonce: 12
    },
    {
      ...base,
      id: "line-title-core",
      type: "line",
      x: 330,
      y: 124,
      width: 10,
      height: 56,
      points: [
        [0, 0],
        [0, 56]
      ],
      strokeColor: "#868e96",
      backgroundColor: "transparent",
      fillStyle: "solid",
      strokeStyle: "dashed",
      seed: 13,
      versionNonce: 13
    },
    {
      ...base,
      id: "rect-core",
      type: "rectangle",
      x: 100,
      y: 180,
      width: 200,
      height: 80,
      strokeColor: "#1971c2",
      backgroundColor: "#a5d8ff",
      fillStyle: "solid",
      roundness: { type: 3 },
      seed: 21,
      versionNonce: 21
    },
    {
      ...base,
      id: "text-core",
      type: "text",
      x: 140,
      y: 205,
      width: 120,
      height: 25,
      text: "core 解析",
      fontSize: 20,
      fontFamily: 1,
      textAlign: "left",
      verticalAlign: "top",
      containerId: "rect-core",
      originalText: "core 解析",
      lineHeight: 1.25,
      strokeColor: "#1e1e1e",
      backgroundColor: "transparent",
      fillStyle: "solid",
      seed: 22,
      versionNonce: 22
    },
    {
      ...base,
      id: "rect-view",
      type: "rectangle",
      x: 380,
      y: 180,
      width: 200,
      height: 80,
      strokeColor: "#2f9e44",
      backgroundColor: "#b2f2bb",
      fillStyle: "solid",
      roundness: { type: 3 },
      seed: 31,
      versionNonce: 31
    },
    {
      ...base,
      id: "text-view",
      type: "text",
      x: 420,
      y: 205,
      width: 120,
      height: 25,
      text: "Canvas 渲染",
      fontSize: 20,
      fontFamily: 1,
      textAlign: "left",
      verticalAlign: "top",
      containerId: "rect-view",
      originalText: "Canvas 渲染",
      lineHeight: 1.25,
      strokeColor: "#1e1e1e",
      backgroundColor: "transparent",
      fillStyle: "solid",
      seed: 32,
      versionNonce: 32
    },
    {
      ...base,
      id: "arrow-core-view",
      type: "arrow",
      x: 300,
      y: 220,
      width: 80,
      height: 4,
      points: [
        [0, 0],
        [80, 0]
      ],
      strokeColor: "#1e1e1e",
      backgroundColor: "transparent",
      fillStyle: "solid",
      startBinding: { elementId: "rect-core", focus: 0, gap: 4 },
      endBinding: { elementId: "rect-view", focus: 0, gap: 4 },
      startArrowhead: null,
      endArrowhead: "arrow",
      seed: 41,
      versionNonce: 41
    },
    {
      ...base,
      id: "ellipse-plugins",
      type: "ellipse",
      x: 300,
      y: 330,
      width: 140,
      height: 80,
      strokeColor: "#f08c00",
      backgroundColor: "#ffec99",
      fillStyle: "solid",
      seed: 51,
      versionNonce: 51
    },
    {
      ...base,
      id: "text-plugins",
      type: "text",
      x: 330,
      y: 357,
      width: 100,
      height: 25,
      text: "插件懒加载",
      fontSize: 20,
      fontFamily: 1,
      textAlign: "left",
      verticalAlign: "top",
      originalText: "插件懒加载",
      lineHeight: 1.25,
      strokeColor: "#1e1e1e",
      backgroundColor: "transparent",
      fillStyle: "solid",
      seed: 52,
      versionNonce: 52
    },
    {
      ...base,
      id: "arrow-view-plugins",
      type: "arrow",
      x: 480,
      y: 260,
      width: 90,
      height: 78,
      points: [
        [0, 0],
        [-90, 78]
      ],
      strokeColor: "#2f9e44",
      backgroundColor: "transparent",
      fillStyle: "solid",
      startBinding: { elementId: "rect-view", focus: 0, gap: 4 },
      endBinding: { elementId: "ellipse-plugins", focus: 0, gap: 4 },
      startArrowhead: null,
      endArrowhead: "arrow",
      seed: 61,
      versionNonce: 61
    }
  ];
  const doc = {
    type: "excalidraw",
    version: 2,
    source: "https://excalidraw.com",
    elements,
    appState: { viewBackgroundColor: "#ffffff", gridSize: null },
    files: {}
  };
  return strToU8(JSON.stringify(doc, null, 2));
}

/* ───────────────────────── mesh：立方体共享几何 ───────────────────────── */

/** 单位立方体 6 个面：外法线 + CCW 四边形顶点（坐标 ±1） */
const CUBE_FACES = [
  { normal: [0, 0, -1], verts: [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1]] },
  { normal: [0, 0, 1], verts: [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]] },
  { normal: [-1, 0, 0], verts: [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1]] },
  { normal: [1, 0, 0], verts: [[1, -1, -1], [1, 1, -1], [1, 1, 1], [1, -1, 1]] },
  { normal: [0, -1, 0], verts: [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]] },
  { normal: [0, 1, 0], verts: [[-1, 1, -1], [-1, 1, 1], [1, 1, 1], [1, 1, -1]] }
];

/* ───────────────────────── mesh：OBJ ───────────────────────── */

function buildObj() {
  const lines = [
    "# OpenLoom FileViewer OBJ sample",
    "# 单位立方体：8 顶点，6 个四边形面（扇形三角化为 12 个三角面）",
    "o Cube",
    "v -1 -1 -1",
    "v 1 -1 -1",
    "v 1 1 -1",
    "v -1 1 -1",
    "v -1 -1 1",
    "v 1 -1 1",
    "v 1 1 1",
    "v -1 1 1",
    "vt 0 0",
    "vt 1 0",
    "vt 1 1",
    "vt 0 1",
    "vn 0 0 -1",
    "vn 0 0 1",
    "vn -1 0 0",
    "vn 1 0 0",
    "vn 0 -1 0",
    "vn 0 1 0",
    "usemtl sample",
    "s off",
    "f 1/1/1 2/2/1 3/3/1 4/4/1",
    "f 5/1/2 6/2/2 7/3/2 8/4/2",
    "f 1/1/3 5/2/3 8/3/3 4/4/3",
    "f 2/1/4 3/2/4 7/3/4 6/4/4",
    "f 1/1/5 2/2/5 6/3/5 5/4/5",
    "f 4/1/6 8/2/6 7/3/6 3/4/6",
    ""
  ];
  return strToU8(lines.join("\n"));
}

/* ───────────────────────── mesh：ASCII STL ───────────────────────── */

function buildStl() {
  const lines = ["solid openloom_cube"];
  for (const face of CUBE_FACES) {
    const [a, b, c, d] = face.verts;
    const n = face.normal.join(" ");
    const tris = [
      [a, b, c],
      [a, c, d]
    ];
    for (const tri of tris) {
      lines.push(`  facet normal ${n}`);
      lines.push("    outer loop");
      for (const v of tri) lines.push(`      vertex ${v[0]} ${v[1]} ${v[2]}`);
      lines.push("    endloop");
      lines.push("  endfacet");
    }
  }
  lines.push("endsolid openloom_cube");
  lines.push("");
  return strToU8(lines.join("\n"));
}

/* ───────────────────────── mesh：GLB 2.0 ───────────────────────── */

function buildGlb() {
  // 每个面独立 4 个顶点（24 顶点，36 个 uint16 索引），渲染时呈硬边效果
  const positions = [];
  const indices = [];
  for (const face of CUBE_FACES) {
    const base = positions.length / 3;
    for (const v of face.verts) positions.push(v[0], v[1], v[2]);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const vertexCount = positions.length / 3;
  const posBytes = vertexCount * 12;
  const idxBytes = indices.length * 2;
  const bin = new Uint8Array(posBytes + idxBytes);
  const bdv = new DataView(bin.buffer);
  for (let i = 0; i < positions.length; i++) bdv.setFloat32(i * 4, positions[i], true);
  for (let i = 0; i < indices.length; i++) bdv.setUint16(posBytes + i * 2, indices[i], true);

  const gltf = {
    asset: { version: "2.0", generator: "OpenLoom FileViewer gen-code-graph" },
    scene: 0,
    scenes: [{ name: "Scene", nodes: [0] }],
    nodes: [{ name: "Cube", mesh: 0 }],
    meshes: [{ name: "Cube", primitives: [{ attributes: { POSITION: 0 }, indices: 1, mode: 4 }] }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes, target: 34962 },
      { buffer: 0, byteOffset: posBytes, byteLength: idxBytes, target: 34963 }
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: vertexCount,
        type: "VEC3",
        min: [-1, -1, -1],
        max: [1, 1, 1]
      },
      { bufferView: 1, componentType: 5123, count: indices.length, type: "SCALAR" }
    ]
  };

  const jsonBytes = strToU8(JSON.stringify(gltf));
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const jsonLen = jsonBytes.length + jsonPad;
  const binPad = (4 - (bin.length % 4)) % 4;
  const binLen = bin.length + binPad;
  const total = 12 + 8 + jsonLen + 8 + binLen;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  out.set([0x67, 0x6c, 0x54, 0x46], 0); // "glTF"
  dv.setUint32(4, 2, true); // version 2
  dv.setUint32(8, total, true); // total length
  // JSON 块：不足 4 字节用空格（0x20）填充
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true); // "JSON"
  out.set(jsonBytes, 20);
  for (let i = 0; i < jsonPad; i++) out[20 + jsonBytes.length + i] = 0x20;
  // BIN 块：不足 4 字节用 0 填充
  const binHeader = 20 + jsonLen;
  dv.setUint32(binHeader, binLen, true);
  dv.setUint32(binHeader + 4, 0x004e4942, true); // "BIN\0"
  out.set(bin, binHeader + 8);
  return out;
}

/* ───────────────────────── media：WAV ───────────────────────── */

/** RIFF/WAVE PCM：单声道 8000Hz 16bit，1 秒 440Hz 正弦波（data 16000 字节） */
function buildWav() {
  const sampleRate = 8000;
  const channels = 1;
  const bitsPerSample = 16;
  const blockAlign = channels * (bitsPerSample / 8);
  const byteRate = sampleRate * blockAlign;
  const sampleCount = sampleRate; // 1 秒
  const dataSize = sampleCount * blockAlign;
  const buf = new Uint8Array(44 + dataSize);
  const dv = new DataView(buf.buffer);
  writeAscii(buf, 0, "RIFF");
  writeU32LE(buf, 4, 36 + dataSize);
  writeAscii(buf, 8, "WAVE");
  writeAscii(buf, 12, "fmt ");
  writeU32LE(buf, 16, 16); // fmt 块长度
  writeU16LE(buf, 20, 1); // PCM
  writeU16LE(buf, 22, channels);
  writeU32LE(buf, 24, sampleRate);
  writeU32LE(buf, 28, byteRate);
  writeU16LE(buf, 32, blockAlign);
  writeU16LE(buf, 34, bitsPerSample);
  writeAscii(buf, 36, "data");
  writeU32LE(buf, 40, dataSize);
  const freq = 440;
  const amp = 0.35 * 32767;
  for (let i = 0; i < sampleCount; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * freq * i) / sampleRate) * amp);
    dv.setInt16(44 + i * 2, v, true);
  }
  return buf;
}

/* ───────────────────────── 入口 ───────────────────────── */

export function generate(outDir) {
  const entries = [];
  const logs = [];

  /** 写入单个样本并登记条目 */
  const emit = (fileName, data, name, desc) => {
    writeFileSync(join(outDir, fileName), data);
    logs.push([fileName, data.length]);
    entries.push({ name, file: fileName, desc });
    return true;
  };

  emit(
    "binary-sample.exe",
    buildPeExe(),
    "PE 可执行文件（exe）",
    "PE32+ x64 可执行文件：MZ/PE 头、可选头、.text/.rdata 节表与 KERNEL32.dll、USER32.dll 导入表"
  );
  emit(
    "binary-sample.wasm",
    buildWasm(),
    "WebAssembly 模块（wasm）",
    "合法 WASM 模块：Type/Function/Memory/Export/Code/Data 与 Custom 段，导出 answer 函数与内存"
  );
  emit(
    "diagram-sample.drawio",
    buildDrawio(),
    "Draw.io 图表（drawio）",
    "2 页：明文 mxGraphModel 与 base64+deflate 压缩页，含带文本颜色的矩形与箭头连线"
  );
  emit(
    "xmind-sample.xmind",
    buildXmind(),
    "XMind 思维导图（xmind）",
    "ZIP 容器：content.json 含 2 个工作表与多层 attached 主题树"
  );
  emit(
    "diagram-sample.excalidraw",
    buildExcalidraw(),
    "Excalidraw 画板（excalidraw）",
    "矩形、椭圆、文本、直线与箭头；椭圆按外接矩形近似（预期 diagram.ellipse 告警）"
  );
  emit(
    "mesh-sample.obj",
    buildObj(),
    "OBJ 三维模型（obj）",
    "立方体：v/vt/vn 与 6 个四边形面索引（扇形三角化为 12 个三角面）"
  );
  emit(
    "mesh-sample.stl",
    buildStl(),
    "STL 三维模型（stl）",
    "ASCII STL 立方体：12 个带法线的三角面"
  );
  emit(
    "mesh-sample.glb",
    buildGlb(),
    "GLB 三维模型（glb）",
    "GLB 2.0：JSON 块 4 字节空格对齐 + BIN 块，POSITION 与 uint16 indices 三角形网格"
  );
  emit(
    "media-sample.wav",
    buildWav(),
    "WAV 音频（wav）",
    "RIFF/WAVE PCM 单声道 8000Hz 16bit，约 1 秒 440Hz 正弦波"
  );

  return { entries, logs };
}
