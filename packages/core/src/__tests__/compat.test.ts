// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAbortController, readSource } from "../index";

describe("旧浏览器兼容垫片", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("无 AbortController 时 createAbortController 提供最小等价实现", () => {
    vi.stubGlobal("AbortController", undefined);
    const ctrl = createAbortController();
    expect(ctrl.signal.aborted).toBe(false);

    let calls = 0;
    const onAbort = (): void => {
      calls++;
    };
    const removed = (): void => {
      calls += 100;
    };
    ctrl.signal.addEventListener("abort", onAbort, { once: true });
    ctrl.signal.addEventListener("abort", removed);
    ctrl.signal.removeEventListener("abort", removed);

    ctrl.abort();
    ctrl.abort();
    expect(ctrl.signal.aborted).toBe(true);
    expect(calls).toBe(1);
    // 中止后再注册也不会触发
    ctrl.signal.addEventListener("abort", onAbort);
    expect(calls).toBe(1);
  });

  it("Blob 缺少 arrayBuffer() 时 readSource 回退 FileReader", async () => {
    const bytes = new TextEncoder().encode("legacy-blob-read");
    const blob = new Blob([bytes]);
    // 屏蔽原型上的 arrayBuffer，模拟 Safari 13 及更老环境
    Object.defineProperty(blob, "arrayBuffer", { value: undefined });

    const res = await readSource(blob, { name: "legacy.docx" });
    expect(new TextDecoder().decode(res.buf)).toBe("legacy-blob-read");
    expect(res.name).toBe("legacy.docx");
  });
});
