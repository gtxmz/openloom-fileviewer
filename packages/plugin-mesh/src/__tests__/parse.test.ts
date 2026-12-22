import { describe, expect, it } from "vitest";
import { OpenLoomFileViewerError, resolveLimits, type Limits, type ParseContext } from "@open-loom.com/fileviewer-core";
import meshDefault, { meshPlugin } from "../index";
import { PLUGIN_FORMATS, detectMesh, parseMesh } from "../parse";

function toBuf(u8: Uint8Array): ArrayBuffer {
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

/** 测试文本均为 ASCII，直接按字节写入 */
function utf8(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

function toBufText(s: string): ArrayBuffer {
  return toBuf(utf8(s));
}

function makeCtx(format?: string, warnings: string[] = [], limits?: Partial<Limits>): ParseContext {
  return {
    format,
    limits: resolveLimits(limits),
    warn: code => {
      warnings.push(code);
    },
    progress: () => {},
    isAborted: () => false,
    throwIfAborted: () => {}
  };
}

function expectError(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(OpenLoomFileViewerError);
    expect((err as OpenLoomFileViewerError).code).toBe(code);
    return;
  }
  throw new Error(`预期抛出 ${code} 错误但未抛出`);
}

const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function toBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64_CHARS.charAt(b0 >> 2);
    out += B64_CHARS.charAt(((b0 & 3) << 4) | (b1 >> 4));
    out += i + 1 < bytes.length ? B64_CHARS.charAt(((b1 & 15) << 2) | (b2 >> 6)) : "=";
    out += i + 2 < bytes.length ? B64_CHARS.charAt(b2 & 63) : "=";
  }
  return out;
}

/* ------------------------------ 样本构造 ------------------------------ */

/** 4 顶点 2 三角面：v/vt 四边形面按扇形三角化 */
const OBJ_QUAD = [
  "# simple quad",
  "v 0 0 0",
  "v 1 0 0",
  "v 1 1 0",
  "v 0 1 0",
  "vt 0 0",
  "vt 1 0",
  "vt 1 1",
  "vt 0 1",
  "usemtl none",
  "f 1/1 2/2 3/3 4/4",
  ""
].join("\r\n");

/** 负索引 + v//vn 形式 */
const OBJ_NEG_INDEX = [
  "o tri",
  "v 0 0 0",
  "v 2 0 0",
  "v 0 2 0",
  "vn 0 0 1",
  "f -3//1 -2//1 -1//1",
  ""
].join("\n");

function asciiStl(): string {
  return [
    "solid sample",
    "  facet normal 0 0 1",
    "    outer loop",
    "      vertex 0 0 0",
    "      vertex 1 0 0",
    "      vertex 0 1 0",
    "    endloop",
    "  endfacet",
    "  facet normal 0 0 1",
    "    outer loop",
    "      vertex 0 0 0",
    "      vertex 0 1 0",
    "      vertex 0 0 1",
    "    endloop",
    "  endfacet",
    "endsolid sample"
  ].join("\n");
}

/** 二进制 STL：84 字节头 + 2 个三角面（每面 50 字节） */
function buildBinaryStl(): Uint8Array {
  const tris: number[][][] = [
    [[0, 0, 0], [2, 0, 0], [0, 3, 0]],
    [[0, 0, 0], [0, 3, 0], [0, 0, 4]]
  ];
  const out = new Uint8Array(84 + 50 * tris.length);
  const dv = new DataView(out.buffer);
  const header = "binary stl sample";
  for (let i = 0; i < header.length; i++) out[i] = header.charCodeAt(i);
  dv.setUint32(80, tris.length, true);
  for (let t = 0; t < tris.length; t++) {
    const base = 84 + t * 50;
    dv.setFloat32(base, 0, true);
    dv.setFloat32(base + 4, 0, true);
    dv.setFloat32(base + 8, 1, true);
    for (let v = 0; v < 3; v++) {
      const off = base + 12 + v * 12;
      dv.setFloat32(off, tris[t][v][0], true);
      dv.setFloat32(off + 4, tris[t][v][1], true);
      dv.setFloat32(off + 8, tris[t][v][2], true);
    }
    // 属性字节保持 0
  }
  return out;
}

/** 3 顶点 + 3 个 uint16 索引的二进制 buffer（共 42 字节） */
function buildTriangleBin(): Uint8Array {
  const bin = new Uint8Array(42);
  const dv = new DataView(bin.buffer);
  const verts = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0]
  ];
  let o = 0;
  for (const v of verts) {
    dv.setFloat32(o, v[0], true);
    dv.setFloat32(o + 4, v[1], true);
    dv.setFloat32(o + 8, v[2], true);
    o += 12;
  }
  dv.setUint16(36, 0, true);
  dv.setUint16(38, 1, true);
  dv.setUint16(40, 2, true);
  return bin;
}

function baseGltfJson(binUri: string | null, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const buffers: Array<Record<string, unknown>> = [{ byteLength: 42 }];
  if (binUri !== null) buffers[0].uri = binUri;
  return {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers,
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 6 }
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" }
    ],
    ...extra
  };
}

/** 最小 GLB：12 字节头 + JSON chunk + BIN chunk */
function buildGlb(json?: Record<string, unknown>): Uint8Array {
  const bin = buildTriangleBin();
  const jsonBytes = utf8(JSON.stringify(json ?? baseGltfJson(null)));
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const jsonLen = jsonBytes.length + jsonPad;
  const binLen = bin.length + ((4 - (bin.length % 4)) % 4);
  const total = 12 + 8 + jsonLen + 8 + binLen;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  out.set([0x67, 0x6c, 0x54, 0x46], 0); // "glTF"
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  // JSON chunk
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  for (let i = 0; i < jsonPad; i++) out[20 + jsonBytes.length + i] = 0x20;
  // BIN chunk
  const binHeader = 20 + jsonLen;
  dv.setUint32(binHeader, binLen, true);
  dv.setUint32(binHeader + 4, 0x004e4942, true);
  out.set(bin, binHeader + 8);
  return out;
}

function buildGltfDataUri(): string {
  const bin = buildTriangleBin();
  const uri = "data:application/octet-stream;base64," + toBase64(bin);
  return JSON.stringify(baseGltfJson(uri));
}

/* ------------------------------ 测试 ------------------------------ */

describe("mesh 插件导出与 detect", () => {
  it("PLUGIN_FORMATS 与插件元信息一致", () => {
    expect(PLUGIN_FORMATS).toEqual(["obj", "stl", "gltf", "glb"]);
    expect(meshPlugin.name).toBe("mesh");
    expect(meshPlugin.formats).toBe(PLUGIN_FORMATS);
    expect(meshDefault).toBe(meshPlugin);
    expect(typeof meshPlugin.createWorker).toBe("function");
  });

  it("detect：GLB 魔数返回 100", () => {
    const glb = toBuf(buildGlb());
    expect(detectMesh(glb)).toBe(100);
    expect(detectMesh(glb, { ext: "obj" })).toBe(100);
  });

  it("detect：glTF 文本返回 80", () => {
    const text = toBufText(buildGltfDataUri());
    expect(detectMesh(text)).toBe(80);
    expect(detectMesh(text, { ext: "gltf" })).toBe(80);
  });

  it("detect：二进制 STL 返回 80，ASCII STL 返回 70", () => {
    const binary = toBuf(buildBinaryStl());
    expect(detectMesh(binary)).toBe(80);
    expect(detectMesh(binary, { ext: "stl" })).toBe(80);
    const ascii = toBufText(asciiStl());
    expect(detectMesh(ascii)).toBe(70);
    expect(detectMesh(ascii, { ext: "stl" })).toBe(70);
  });

  it("detect：OBJ 文本返回 60，与扩展名无关", () => {
    const obj = toBufText(OBJ_QUAD);
    expect(detectMesh(obj)).toBe(60);
    expect(detectMesh(obj, { ext: "obj" })).toBe(60);
    expect(detectMesh(obj, { ext: "stl" })).toBe(60);
  });

  it("detect：扩展名兜底返回 1，无关输入返回 0 且不抛错", () => {
    const random = toBuf(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]));
    expect(detectMesh(random, { ext: "obj" })).toBe(1);
    expect(detectMesh(random, { ext: "STL" })).toBe(1);
    expect(detectMesh(random, { ext: "glb" })).toBe(1);
    expect(detectMesh(random, { ext: "bin" })).toBe(0);
    expect(detectMesh(random)).toBe(0);
    expect(detectMesh(new ArrayBuffer(0), { ext: "obj" })).toBe(0);
    expect(() => detectMesh(toBuf(new Uint8Array(200)), { ext: "stl" })).not.toThrow();
  });
});

describe("mesh 解析：OBJ", () => {
  it("解析 v/vt 四边形面并扇形三角化", () => {
    const doc = parseMesh(toBufText(OBJ_QUAD), makeCtx("obj"));
    expect(doc.format).toBe("obj");
    expect(doc.vertexCount).toBe(4);
    expect(doc.triangleCount).toBe(2);
    expect(Array.from(doc.indices)).toEqual([0, 1, 2, 0, 2, 3]);
    expect(Array.from(doc.positions)).toEqual([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
    expect(doc.bounds.min).toEqual([0, 0, 0]);
    expect(doc.bounds.max).toEqual([1, 1, 0]);
  });

  it("支持负索引与 v//vn 形式，且不依赖格式提示", () => {
    const doc = parseMesh(toBufText(OBJ_NEG_INDEX), makeCtx());
    expect(doc.format).toBe("obj");
    expect(doc.vertexCount).toBe(3);
    expect(doc.triangleCount).toBe(1);
    expect(Array.from(doc.indices)).toEqual([0, 1, 2]);
    expect(doc.bounds.max).toEqual([2, 2, 0]);
  });

  it("无面或索引越界抛 CORRUPT", () => {
    expectError(
      () => parseMesh(toBufText("v 0 0 0\nv 1 0 0\nv 0 1 0\n"), makeCtx("obj")),
      "CORRUPT"
    );
    expectError(
      () => parseMesh(toBufText("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 9\n"), makeCtx("obj")),
      "CORRUPT"
    );
  });

  it("非法顶点告警并占位保持索引对齐", () => {
    const warnings: string[] = [];
    const doc = parseMesh(
      toBufText("v 0 0 0\nv a b c\nv 0 1 0\nf 1 2 3\n"),
      makeCtx("obj", warnings)
    );
    expect(warnings).toContain("mesh.obj");
    expect(doc.vertexCount).toBe(3);
    expect(doc.triangleCount).toBe(1);
    expect(Array.from(doc.positions)).toEqual([0, 0, 0, 0, 0, 0, 0, 1, 0]);
  });

  it("超过输入上限抛 LIMIT_EXCEEDED", () => {
    expectError(
      () => parseMesh(toBufText(OBJ_QUAD), makeCtx("obj", [], { maxInputBytes: 16 })),
      "LIMIT_EXCEEDED"
    );
  });
});

describe("mesh 解析：STL", () => {
  it("解析 ASCII STL", () => {
    const doc = parseMesh(toBufText(asciiStl()), makeCtx("stl"));
    expect(doc.format).toBe("stl");
    expect(doc.vertexCount).toBe(6);
    expect(doc.triangleCount).toBe(2);
    expect(Array.from(doc.indices)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(doc.bounds.min).toEqual([0, 0, 0]);
    expect(doc.bounds.max).toEqual([1, 1, 1]);
  });

  it("解析二进制 STL（无格式提示）", () => {
    const doc = parseMesh(toBuf(buildBinaryStl()), makeCtx());
    expect(doc.format).toBe("stl");
    expect(doc.vertexCount).toBe(6);
    expect(doc.triangleCount).toBe(2);
    expect(Array.from(doc.indices)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(Array.from(doc.positions.slice(0, 9))).toEqual([0, 0, 0, 2, 0, 0, 0, 3, 0]);
    expect(doc.bounds.min).toEqual([0, 0, 0]);
    expect(doc.bounds.max).toEqual([2, 3, 4]);
  });

  it("损坏 STL 抛 CORRUPT", () => {
    expectError(() => parseMesh(toBufText("solid bad\nendsolid bad\n"), makeCtx("stl")), "CORRUPT");
    expectError(
      () => parseMesh(toBufText("solid bad\nfacet normal 0 0 1\nvertex 0 0\nendfacet\n"), makeCtx("stl")),
      "CORRUPT"
    );
    const broken = new Uint8Array(120);
    broken.set([0x42, 0x53, 0x54, 0x4c], 0);
    expectError(() => parseMesh(toBuf(broken), makeCtx("stl")), "CORRUPT");
  });
});

describe("mesh 解析：glTF / GLB", () => {
  it("解析最小 GLB（JSON chunk + BIN chunk）", () => {
    const doc = parseMesh(toBuf(buildGlb()), makeCtx("glb"));
    expect(doc.format).toBe("glb");
    expect(doc.vertexCount).toBe(3);
    expect(doc.triangleCount).toBe(1);
    expect(Array.from(doc.indices)).toEqual([0, 1, 2]);
    expect(doc.bounds.min).toEqual([0, 0, 0]);
    expect(doc.bounds.max).toEqual([1, 1, 0]);
  });

  it("解析最小 glTF（base64 data URI）", () => {
    const text = buildGltfDataUri();
    const doc = parseMesh(toBufText(text), makeCtx("gltf"));
    expect(doc.format).toBe("gltf");
    expect(doc.vertexCount).toBe(3);
    expect(doc.triangleCount).toBe(1);
    expect(Array.from(doc.indices)).toEqual([0, 1, 2]);
    expect(doc.bounds.max).toEqual([1, 1, 0]);
  });

  it("无 indices 时按顺序生成三角形", () => {
    const json = baseGltfJson("data:application/octet-stream;base64," + toBase64(buildTriangleBin()));
    (json.meshes as Array<{ primitives: Array<Record<string, unknown>> }>)[0].primitives[0] = {
      attributes: { POSITION: 0 }
    };
    const doc = parseMesh(toBufText(JSON.stringify(json)), makeCtx("gltf"));
    expect(doc.vertexCount).toBe(3);
    expect(doc.triangleCount).toBe(1);
    expect(Array.from(doc.indices)).toEqual([0, 1, 2]);
  });

  it("外链 buffer 告警 mesh.external 且无可用图元时抛 CORRUPT", () => {
    const warnings: string[] = [];
    const json = baseGltfJson("model.bin");
    expectError(() => parseMesh(toBufText(JSON.stringify(json)), makeCtx("gltf", warnings)), "CORRUPT");
    expect(warnings).toContain("mesh.external");
  });

  it("节点含变换时告警 mesh.transform 一次", () => {
    const warnings: string[] = [];
    const json = baseGltfJson("data:application/octet-stream;base64," + toBase64(buildTriangleBin()), {
      nodes: [{ mesh: 0, translation: [1, 2, 3] }]
    });
    const doc = parseMesh(toBufText(JSON.stringify(json)), makeCtx("gltf", warnings));
    expect(doc.triangleCount).toBe(1);
    expect(warnings.filter(w => w === "mesh.transform").length).toBe(1);
  });

  it("非三角形 mode 告警 mesh.mode 并跳过", () => {
    const warnings: string[] = [];
    const bin = buildTriangleBin();
    const json = baseGltfJson("data:application/octet-stream;base64," + toBase64(bin));
    (json.meshes as Array<{ primitives: Array<Record<string, unknown>> }>)[0].primitives = [
      { attributes: { POSITION: 0 }, indices: 1, mode: 1 },
      { attributes: { POSITION: 0 }, indices: 1, mode: 4 }
    ];
    const doc = parseMesh(toBufText(JSON.stringify(json)), makeCtx("gltf", warnings));
    expect(doc.triangleCount).toBe(1);
    expect(warnings).toContain("mesh.mode");
  });

  it("多 primitive 合并时索引偏移累加", () => {
    const json = baseGltfJson("data:application/octet-stream;base64," + toBase64(buildTriangleBin()));
    (json.meshes as Array<{ primitives: Array<Record<string, unknown>> }>)[0].primitives = [
      { attributes: { POSITION: 0 }, indices: 1 },
      { attributes: { POSITION: 0 }, indices: 1 }
    ];
    const doc = parseMesh(toBufText(JSON.stringify(json)), makeCtx("gltf"));
    expect(doc.vertexCount).toBe(6);
    expect(doc.triangleCount).toBe(2);
    expect(Array.from(doc.indices)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("截断/损坏的 GLB 与非法 JSON 抛 CORRUPT，版本不符抛 UNSUPPORTED_FORMAT", () => {
    const glb = buildGlb();
    const truncated = glb.slice(0, glb.length - 5);
    expectError(() => parseMesh(toBuf(truncated), makeCtx("glb")), "CORRUPT");
    const badJson = utf8('{"asset":{"version":"2.0"},"meshes":[');
    const glbBad = buildGlb({ asset: { version: "2.0" }, meshes: "oops" });
    expectError(() => parseMesh(toBuf(glbBad), makeCtx("glb")), "CORRUPT");
    expectError(() => parseMesh(toBufText('{"asset":{"version":"2.0"},"meshes":['), makeCtx("gltf")), "CORRUPT");
    expectError(() => parseMesh(toBuf(badJson), makeCtx("gltf")), "CORRUPT");
    const v1 = buildGlb();
    new DataView(v1.buffer).setUint32(4, 1, true);
    expectError(() => parseMesh(toBuf(v1), makeCtx("glb")), "UNSUPPORTED_FORMAT");
  });
});

describe("mesh 解析：通用错误处理", () => {
  it("空输入或无格式提示的随机数据抛 CORRUPT", () => {
    expectError(() => parseMesh(new ArrayBuffer(0), makeCtx("obj")), "CORRUPT");
    expectError(() => parseMesh(toBuf(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8])), makeCtx()), "CORRUPT");
    expectError(() => parseMesh(toBuf(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8])), makeCtx("glb")), "CORRUPT");
    expectError(() => parseMesh(toBuf(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8])), makeCtx("gltf")), "CORRUPT");
  });

  it("OBJ 含非法坐标且仅占位顶点时仍可正常解析或抛 CORRUPT", () => {
    // 仅有顶点没有面 -> CORRUPT
    expectError(() => parseMesh(toBufText("v 1 2 3\n"), makeCtx("obj")), "CORRUPT");
  });
});
