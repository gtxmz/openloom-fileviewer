/**
 * 三维模型预览文档模型（单个独立模型文件）。
 * 模型必须是可结构化克隆的纯数据对象（Worker → 主线程）：
 * 只包含字符串、数字、布尔、纯数组与 TypedArray，禁止函数、类实例、DOM、Blob。
 */

/** 插件识别的模型格式标识 */
export type MeshFormat = "obj" | "stl" | "gltf" | "glb";

/** 轴对齐包围盒（模型空间） */
export interface MeshBounds {
  min: [number, number, number];
  max: [number, number, number];
}

/**
 * 统一三角网格模型：
 * - positions：每顶点 3 个 float（x, y, z），长度为 vertexCount * 3；
 * - indices：每三角面 3 个 uint32 顶点索引，长度为 triangleCount * 3。
 */
export interface MeshDoc {
  /** 实际格式标识（OpenResult.format 优先取该字段） */
  format: MeshFormat;
  positions: Float32Array;
  indices: Uint32Array;
  vertexCount: number;
  triangleCount: number;
  bounds: MeshBounds;
  /** 解析过程中因超限/容错发生截断时为 true */
  truncated?: boolean;
}
