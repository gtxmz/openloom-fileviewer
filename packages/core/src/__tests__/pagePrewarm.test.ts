// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPagePrewarm } from "../render/pagePrewarm";

const PAGE_STRIDE = 1016;
const VIEWPORT_HEIGHT = 800;

function createScene(pageCount: number): { scroll: HTMLDivElement; pages: HTMLDivElement[] } {
  const scroll = document.createElement("div");
  Object.defineProperty(scroll, "clientHeight", { value: VIEWPORT_HEIGHT, configurable: true });
  const pages: HTMLDivElement[] = [];
  for (let i = 0; i < pageCount; i++) {
    const el = document.createElement("div");
    Object.defineProperty(el, "offsetTop", { value: i * PAGE_STRIDE, configurable: true });
    Object.defineProperty(el, "offsetHeight", { value: 1000, configurable: true });
    pages.push(el);
  }
  return { scroll, pages };
}

/** 滚动到使 index 页成为当前页的位置（探针为视口高度的 35%） */
function scrollToPage(scroll: HTMLElement, index: number): void {
  scroll.scrollTop = index * PAGE_STRIDE;
}

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("createPagePrewarm", () => {
  it("按由近及远顺序在空闲时段预渲染当前页之后的页，再预渲染之前的页", async () => {
    vi.useFakeTimers();
    const { scroll, pages } = createScene(6);
    const rendered: number[] = [];
    const filled = new Set<number>([0, 2]);
    const prewarm = createPagePrewarm({
      scroll,
      count: () => pages.length,
      elementAt: i => pages[i],
      isFilled: i => filled.has(i),
      render: i => {
        rendered.push(i);
        filled.add(i);
      }
    });
    scrollToPage(scroll, 2);
    prewarm.notify();

    await vi.advanceTimersByTimeAsync(16);
    expect(rendered).toEqual([3]);
    await vi.advanceTimersByTimeAsync(16);
    expect(rendered).toEqual([3, 4]);
    await vi.advanceTimersByTimeAsync(16);
    expect(rendered).toEqual([3, 4, 1]);
    // 队列已清空，不再继续渲染
    await vi.advanceTimersByTimeAsync(64);
    expect(rendered).toEqual([3, 4, 1]);
    prewarm.destroy();
  });

  it("跳过已填充的页，不重复渲染", async () => {
    vi.useFakeTimers();
    const { scroll, pages } = createScene(6);
    const rendered: number[] = [];
    const filled = new Set<number>([0, 1, 2, 3]);
    const prewarm = createPagePrewarm({
      scroll,
      count: () => pages.length,
      elementAt: i => pages[i],
      isFilled: i => filled.has(i),
      render: i => {
        rendered.push(i);
        filled.add(i);
      }
    });
    scrollToPage(scroll, 2);
    prewarm.notify();
    await vi.advanceTimersByTimeAsync(100);
    expect(rendered).toEqual([4]);
    prewarm.destroy();
  });

  it("paused 期间不预渲染，恢复后 notify 重新开始", async () => {
    vi.useFakeTimers();
    const { scroll, pages } = createScene(5);
    const rendered: number[] = [];
    let paused = true;
    const prewarm = createPagePrewarm({
      scroll,
      count: () => pages.length,
      elementAt: i => pages[i],
      isFilled: i => rendered.indexOf(i) >= 0,
      render: i => {
        rendered.push(i);
      },
      paused: () => paused
    });
    scrollToPage(scroll, 0);
    prewarm.notify();
    await vi.advanceTimersByTimeAsync(100);
    expect(rendered).toEqual([]);

    paused = false;
    prewarm.notify();
    await vi.advanceTimersByTimeAsync(16);
    expect(rendered).toEqual([1]);
    prewarm.destroy();
  });

  it("reset 清空队列与已安排的调度，destroy 后不再调度", async () => {
    vi.useFakeTimers();
    const { scroll, pages } = createScene(5);
    const rendered: number[] = [];
    const prewarm = createPagePrewarm({
      scroll,
      count: () => pages.length,
      elementAt: i => pages[i],
      isFilled: i => rendered.indexOf(i) >= 0,
      render: i => {
        rendered.push(i);
      }
    });
    scrollToPage(scroll, 0);
    prewarm.notify();
    prewarm.reset();
    await vi.advanceTimersByTimeAsync(100);
    expect(rendered).toEqual([]);

    prewarm.notify();
    prewarm.destroy();
    prewarm.notify();
    await vi.advanceTimersByTimeAsync(100);
    expect(rendered).toEqual([]);
  });

  it("requestIdleCallback 可用时按空闲片调度，剩余时间不足时让出本帧", async () => {
    const { scroll, pages } = createScene(4);
    const rendered: number[] = [];
    const idleQueue: Array<(deadline: { didTimeout: boolean; timeRemaining: () => number }) => void> = [];
    const g = globalThis as unknown as Record<string, unknown>;
    g.requestIdleCallback = (cb: (deadline: { didTimeout: boolean; timeRemaining: () => number }) => void): number => {
      idleQueue.push(cb);
      return idleQueue.length;
    };
    g.cancelIdleCallback = (): void => {};
    try {
      const prewarm = createPagePrewarm({
        scroll,
        count: () => pages.length,
        elementAt: i => pages[i],
        isFilled: i => rendered.indexOf(i) >= 0,
        render: i => {
          rendered.push(i);
        }
      });
      scrollToPage(scroll, 0);
      prewarm.notify();
      expect(idleQueue.length).toBe(1);

      // 空闲剩余时间不足：让出当前帧并重新调度
      idleQueue.shift()!({ didTimeout: false, timeRemaining: () => 2 });
      expect(rendered).toEqual([]);
      expect(idleQueue.length).toBe(1);

      // 正常空闲片：渲染一页并继续调度
      idleQueue.shift()!({ didTimeout: false, timeRemaining: () => 40 });
      expect(rendered).toEqual([1]);
      expect(idleQueue.length).toBe(1);

      // 超时兜底：即使剩余时间不足也执行一页
      idleQueue.shift()!({ didTimeout: true, timeRemaining: () => 0 });
      expect(rendered).toEqual([1, 2]);
      expect(idleQueue.length).toBe(0);
      prewarm.destroy();
    } finally {
      delete g.requestIdleCallback;
      delete g.cancelIdleCallback;
    }
  });

  it("单页渲染抛错不阻断后续页，页面无几何信息时不调度", async () => {
    vi.useFakeTimers();
    const { scroll, pages } = createScene(4);
    const rendered: number[] = [];
    const prewarm = createPagePrewarm({
      scroll,
      count: () => pages.length,
      elementAt: i => pages[i],
      isFilled: i => rendered.indexOf(i) >= 0,
      render: i => {
        rendered.push(i);
        if (i === 1) throw new Error("boom");
      }
    });
    scrollToPage(scroll, 0);
    prewarm.notify();
    await vi.advanceTimersByTimeAsync(48);
    expect(rendered).toEqual([1, 2]);
    prewarm.destroy();

    // 所有页面几何信息为 0（如未布局完成）时不排队列
    const flat = createScene(4);
    for (const el of flat.pages) {
      Object.defineProperty(el, "offsetTop", { value: 0, configurable: true });
      Object.defineProperty(el, "offsetHeight", { value: 0, configurable: true });
    }
    const renderedFlat: number[] = [];
    const prewarmFlat = createPagePrewarm({
      scroll: flat.scroll,
      count: () => flat.pages.length,
      elementAt: i => flat.pages[i],
      isFilled: () => false,
      render: i => {
        renderedFlat.push(i);
      }
    });
    prewarmFlat.notify();
    await vi.advanceTimersByTimeAsync(100);
    expect(renderedFlat).toEqual([]);
    prewarmFlat.destroy();
  });
});
