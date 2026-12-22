// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenderHost } from "@open-loom.com/fileviewer-core";
import type { MeshDoc } from "../model";
import { createMeshRenderer } from "../render";

function makeDoc(overrides: Partial<MeshDoc> = {}): MeshDoc {
  return {
    format: "obj",
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    vertexCount: 4,
    triangleCount: 2,
    bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    ...overrides
  };
}

function makeHost(
  container: HTMLElement,
  warnings: string[] = []
): { host: RenderHost; controller: AbortController } {
  const controller = new AbortController();
  const host: RenderHost = {
    container,
    assets: { resolve: () => null, revokeAll: () => {} },
    warn: (code: string) => {
      warnings.push(code);
    },
    signal: controller.signal
  };
  return { host, controller };
}

function flush(ms = 60): Promise<void> {
  return new Promise<void>(resolve => setTimeout(resolve, ms));
}

/** 最小 WebGL1 上下文替身，记录绘制与资源释放调用 */
function makeMockWebGL(): {
  gl: WebGLRenderingContext;
  stats: {
    drawCalls: Array<{ mode: number; count: number; type: number }>;
    cleared: number;
    deletedBuffers: number;
    deletedPrograms: number;
    uniformMatrix4: number;
    uniformMatrix3: number;
  };
} {
  const stats = {
    drawCalls: [] as Array<{ mode: number; count: number; type: number }>,
    cleared: 0,
    deletedBuffers: 0,
    deletedPrograms: 0,
    uniformMatrix4: 0,
    uniformMatrix3: 0
  };
  const gl = {
    VERTEX_SHADER: 35633,
    FRAGMENT_SHADER: 35632,
    COMPILE_STATUS: 35713,
    LINK_STATUS: 35714,
    ARRAY_BUFFER: 34962,
    ELEMENT_ARRAY_BUFFER: 34963,
    STATIC_DRAW: 35044,
    FLOAT: 5126,
    UNSIGNED_SHORT: 5123,
    UNSIGNED_INT: 5125,
    TRIANGLES: 4,
    DEPTH_TEST: 2929,
    LEQUAL: 515,
    CULL_FACE: 2884,
    COLOR_BUFFER_BIT: 16384,
    DEPTH_BUFFER_BIT: 256,
    createShader: () => ({}),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    deleteShader: () => {},
    createProgram: () => ({}),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    deleteProgram: () => {
      stats.deletedPrograms++;
    },
    getAttribLocation: (_program: unknown, name: string) => (name === "aPosition" ? 0 : 1),
    getUniformLocation: (_program: unknown, name: string) => ({ name }),
    useProgram: () => {},
    createBuffer: () => ({}),
    bindBuffer: () => {},
    bufferData: () => {},
    deleteBuffer: () => {
      stats.deletedBuffers++;
    },
    enable: () => {},
    disable: () => {},
    depthFunc: () => {},
    clearColor: () => {},
    clearDepth: () => {},
    clear: () => {
      stats.cleared++;
    },
    viewport: () => {},
    uniformMatrix4fv: () => {
      stats.uniformMatrix4++;
    },
    uniformMatrix3fv: () => {
      stats.uniformMatrix3++;
    },
    uniform3f: () => {},
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    drawElements: (mode: number, count: number, type: number) => {
      stats.drawCalls.push({ mode, count, type });
    },
    getExtension: (name: string) => (name === "OES_element_index_uint" ? {} : null)
  };
  return { gl: gl as unknown as WebGLRenderingContext, stats };
}

describe("mesh 渲染器：基本挂载", () => {
  let container: HTMLElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    container.remove();
  });

  it("挂载根节点，工具栏显示格式、统计与操作提示", async () => {
    // jsdom 无 WebGL：返回 null 走降级分支
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      (() => null) as unknown as HTMLCanvasElement["getContext"]
    );
    const warnings: string[] = [];
    const { host } = makeHost(container, warnings);
    const renderer = createMeshRenderer(makeDoc(), host);
    await renderer.render();

    const root = container.querySelector(".openloom-fileviewer-mesh");
    expect(root).not.toBeNull();
    const toolbar = root!.querySelector(".openloom-fileviewer-mesh-toolbar");
    expect(toolbar).not.toBeNull();
    const toolbarText = toolbar!.textContent || "";
    expect(toolbarText).toContain("OBJ");
    expect(toolbarText).toContain("4");
    expect(toolbarText).toContain("2");
    expect(toolbarText).toContain("拖拽旋转 · 滚轮缩放 · 双击复位");
    const info = root!.querySelector(".openloom-fileviewer-mesh-info");
    expect(info!.textContent).toContain("顶点 4");
    expect(info!.textContent).toContain("三角面 2");

    // 样式已注入且幂等
    const styles = document.querySelectorAll("#openloom-fileviewer-mesh-style");
    expect(styles.length).toBe(1);

    renderer.destroy?.();
  });

  it("WebGL 不可用时展示占位提示并告警 mesh.webgl，重复 render 不重复告警", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      (() => null) as unknown as HTMLCanvasElement["getContext"]
    );
    const warnings: string[] = [];
    const { host } = makeHost(container, warnings);
    const renderer = createMeshRenderer(makeDoc({ format: "stl", vertexCount: 6, triangleCount: 2 }), host);
    await renderer.render();
    await renderer.render();

    const root = container.querySelector(".openloom-fileviewer-mesh")!;
    const placeholder = root.querySelector(".openloom-fileviewer-mesh-placeholder");
    expect(placeholder).not.toBeNull();
    expect(placeholder!.textContent).toContain("WebGL");
    const canvas = root.querySelector(".openloom-fileviewer-mesh-canvas") as HTMLCanvasElement;
    expect(canvas.style.display).toBe("none");
    expect(warnings.filter(w => w === "mesh.webgl").length).toBe(1);
    expect((root.querySelector(".openloom-fileviewer-mesh-info") as HTMLElement).textContent).toContain("STL");

    renderer.destroy?.();
  });

  it("getContext 抛错时同样降级，不向外抛异常", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => {
      throw new Error("webgl disabled");
    }) as unknown as HTMLCanvasElement["getContext"]);
    const warnings: string[] = [];
    const { host } = makeHost(container, warnings);
    const renderer = createMeshRenderer(makeDoc(), host);
    await renderer.render();

    const placeholder = container.querySelector(".openloom-fileviewer-mesh-placeholder");
    expect(placeholder).not.toBeNull();
    expect(warnings).toContain("mesh.webgl");
    renderer.destroy?.();
  });

  it("destroy 清理节点与监听器且可重复调用", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      (() => null) as unknown as HTMLCanvasElement["getContext"]
    );
    const removeSpy = vi.spyOn(window, "removeEventListener");
    const warnings: string[] = [];
    const { host } = makeHost(container, warnings);
    const renderer = createMeshRenderer(makeDoc(), host);
    await renderer.render();
    expect(container.querySelector(".openloom-fileviewer-mesh")).not.toBeNull();

    renderer.destroy?.();
    expect(container.querySelector(".openloom-fileviewer-mesh")).toBeNull();
    expect(removeSpy).toHaveBeenCalledWith("resize", expect.any(Function));
    expect(() => renderer.destroy?.()).not.toThrow();
  });

  it("host.signal abort 时自动清理", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      (() => null) as unknown as HTMLCanvasElement["getContext"]
    );
    const warnings: string[] = [];
    const { host, controller } = makeHost(container, warnings);
    const renderer = createMeshRenderer(makeDoc(), host);
    await renderer.render();
    expect(container.querySelector(".openloom-fileviewer-mesh")).not.toBeNull();
    controller.abort();
    expect(container.querySelector(".openloom-fileviewer-mesh")).toBeNull();
    renderer.destroy?.();
  });
});

describe("mesh 渲染器：WebGL 正常路径", () => {
  let container: HTMLElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    container.remove();
  });

  it("初始化 WebGL、绘制三角形、响应交互并在销毁时释放资源", async () => {
    const { gl, stats } = makeMockWebGL();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() =>
      gl) as unknown as HTMLCanvasElement["getContext"]);
    const removeSpy = vi.spyOn(window, "removeEventListener");
    const warnings: string[] = [];
    const { host } = makeHost(container, warnings);
    const renderer = createMeshRenderer(makeDoc(), host);
    await renderer.render();

    const root = container.querySelector(".openloom-fileviewer-mesh");
    expect(root).not.toBeNull();
    expect(root!.querySelector(".openloom-fileviewer-mesh-placeholder")).toBeNull();
    expect(warnings).toEqual([]);
    expect(stats.cleared).toBeGreaterThan(0);
    expect(stats.uniformMatrix4).toBeGreaterThan(0);
    expect(stats.uniformMatrix3).toBeGreaterThan(0);
    expect(stats.drawCalls.length).toBeGreaterThan(0);
    expect(stats.drawCalls[0].mode).toBe(gl.TRIANGLES);
    expect(stats.drawCalls[0].count).toBe(6);
    expect(stats.drawCalls[0].type).toBe(gl.UNSIGNED_INT);

    const canvas = root!.querySelector(".openloom-fileviewer-mesh-canvas") as HTMLCanvasElement;
    expect(canvas.width).toBeGreaterThan(0);
    expect(canvas.height).toBeGreaterThan(0);

    // 鼠标拖拽旋转
    const before = stats.drawCalls.length;
    canvas.dispatchEvent(new MouseEvent("mousedown", { clientX: 10, clientY: 10, button: 0, bubbles: true }));
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 30, clientY: 25, bubbles: true }));
    window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    await flush();
    const afterDrag = stats.drawCalls.length;
    expect(afterDrag).toBeGreaterThan(before);
    expect(removeSpy).toHaveBeenCalledWith("mousemove", expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith("mouseup", expect.any(Function));

    // 滚轮缩放
    canvas.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true, cancelable: true }));
    await flush();
    const afterWheel = stats.drawCalls.length;
    expect(afterWheel).toBeGreaterThan(afterDrag);

    // 双击复位
    canvas.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await flush();
    expect(stats.drawCalls.length).toBeGreaterThan(afterWheel);

    // 触屏单指旋转
    const beforeTouch = stats.drawCalls.length;
    const touchStart = new Event("touchstart", { bubbles: true, cancelable: true }) as unknown as TouchEvent;
    Object.defineProperty(touchStart, "touches", { value: [{ clientX: 5, clientY: 5 }] });
    const touchMove = new Event("touchmove", { bubbles: true, cancelable: true }) as unknown as TouchEvent;
    Object.defineProperty(touchMove, "touches", { value: [{ clientX: 25, clientY: 15 }] });
    const touchEnd = new Event("touchend", { bubbles: true }) as unknown as TouchEvent;
    Object.defineProperty(touchEnd, "touches", { value: [] });
    canvas.dispatchEvent(touchStart);
    canvas.dispatchEvent(touchMove);
    canvas.dispatchEvent(touchEnd);
    await flush();
    expect(stats.drawCalls.length).toBeGreaterThan(beforeTouch);

    // resize 直接重绘
    const beforeResize = stats.drawCalls.length;
    renderer.resize?.(800, 600);
    expect(stats.drawCalls.length).toBeGreaterThan(beforeResize);

    // 销毁：释放 WebGL 资源、移除节点；重复调用安全
    renderer.destroy?.();
    expect(stats.deletedBuffers).toBe(3);
    expect(stats.deletedPrograms).toBe(1);
    expect(container.querySelector(".openloom-fileviewer-mesh")).toBeNull();
    expect(() => renderer.destroy?.()).not.toThrow();

    // 销毁后交互不再触发绘制
    const afterDestroy = stats.drawCalls.length;
    canvas.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    canvas.dispatchEvent(new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true }));
    renderer.resize?.(400, 300);
    await flush();
    expect(stats.drawCalls.length).toBe(afterDestroy);
  });

  it("无 32 位索引扩展时退化为 UNSIGNED_SHORT（小模型）", async () => {
    const { gl, stats } = makeMockWebGL();
    (gl as unknown as { getExtension: (name: string) => unknown }).getExtension = () => null;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() =>
      gl) as unknown as HTMLCanvasElement["getContext"]);
    const warnings: string[] = [];
    const { host } = makeHost(container, warnings);
    const renderer = createMeshRenderer(makeDoc(), host);
    await renderer.render();
    expect(warnings).toEqual([]);
    expect(stats.drawCalls.length).toBeGreaterThan(0);
    expect(stats.drawCalls[0].type).toBe(gl.UNSIGNED_SHORT);
    expect(stats.drawCalls[0].count).toBe(6);
    renderer.destroy?.();
  });

  it("着色器编译失败时提示并告警 mesh.webgl", async () => {
    const { gl } = makeMockWebGL();
    (gl as unknown as { getShaderParameter: () => boolean }).getShaderParameter = () => false;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() =>
      gl) as unknown as HTMLCanvasElement["getContext"]);
    const warnings: string[] = [];
    const { host } = makeHost(container, warnings);
    const renderer = createMeshRenderer(makeDoc(), host);
    await renderer.render();
    expect(warnings).toContain("mesh.webgl");
    expect(container.querySelector(".openloom-fileviewer-mesh-placeholder")).not.toBeNull();
    renderer.destroy?.();
  });

  it("索引数据不完整时降级提示并告警", async () => {
    const { gl } = makeMockWebGL();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() =>
      gl) as unknown as HTMLCanvasElement["getContext"]);
    const warnings: string[] = [];
    const { host } = makeHost(container, warnings);
    const bad = makeDoc({ indices: new Uint32Array([0, 1]), triangleCount: 2 });
    const renderer = createMeshRenderer(bad, host);
    await renderer.render();
    expect(warnings).toContain("mesh.webgl");
    expect(container.querySelector(".openloom-fileviewer-mesh-placeholder")).not.toBeNull();
    renderer.destroy?.();
  });
});
