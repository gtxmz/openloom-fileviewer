// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { getScrollContentSize, isMobileViewport, shouldDefaultFit } from "../render/viewport";

function stubMatchMedia(matches: boolean): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false
    }))
  );
}

function stubScrollSize(el: HTMLElement, width: number, height: number): void {
  Object.defineProperty(el, "clientWidth", { value: width, configurable: true });
  Object.defineProperty(el, "clientHeight", { value: height, configurable: true });
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("isMobileViewport", () => {
  it("matchMedia 命中移动端媒体查询时返回 true，否则 false", () => {
    stubMatchMedia(true);
    expect(isMobileViewport()).toBe(true);
    stubMatchMedia(false);
    expect(isMobileViewport()).toBe(false);
  });

  it("matchMedia 不可用时按窗口宽度 <= 640 判定", () => {
    vi.stubGlobal("matchMedia", undefined);
    vi.stubGlobal("innerWidth", 640);
    expect(isMobileViewport()).toBe(true);
    vi.stubGlobal("innerWidth", 641);
    expect(isMobileViewport()).toBe(false);
    vi.stubGlobal("innerWidth", 0);
    expect(isMobileViewport()).toBe(false);
  });
});

describe("shouldDefaultFit", () => {
  it("移动端恒为适应窗口，即使内容远小于渲染区域", () => {
    stubMatchMedia(true);
    expect(shouldDefaultFit({ width: 10, height: 10 }, { width: 1000, height: 1000 })).toBe(true);
    expect(shouldDefaultFit({ width: 100, height: 100 }, { width: 0, height: 0 })).toBe(true);
  });

  it("PC 端仅在内容宽或高超过渲染区域对应尺寸 1.5 倍时适应窗口", () => {
    stubMatchMedia(false);
    const viewport = { width: 200, height: 200 };
    expect(shouldDefaultFit({ width: 300, height: 300 }, viewport)).toBe(false);
    expect(shouldDefaultFit({ width: 301, height: 100 }, viewport)).toBe(true);
    expect(shouldDefaultFit({ width: 100, height: 301 }, viewport)).toBe(true);
    expect(shouldDefaultFit({ width: 299, height: 300 }, viewport)).toBe(false);
  });

  it("内容或渲染区域尺寸未知时保留 100%（返回 false）", () => {
    stubMatchMedia(false);
    expect(shouldDefaultFit({ width: 0, height: 100 }, { width: 200, height: 200 })).toBe(false);
    expect(shouldDefaultFit({ width: 100, height: 100 }, { width: 0, height: 200 })).toBe(false);
    expect(shouldDefaultFit({ width: 100, height: 100 }, { width: 200, height: 0 })).toBe(false);
  });
});

describe("getScrollContentSize", () => {
  it("扣除计算样式内边距并返回可用宽高", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    el.style.padding = "10px 20px";
    stubScrollSize(el, 400, 300);
    const size = getScrollContentSize(el);
    expect(size.width).toBe(360);
    expect(size.height).toBe(280);
  });

  it("无内联或样式表内边距时使用兜底 32px 总内边距", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    stubScrollSize(el, 400, 300);
    expect(getScrollContentSize(el)).toEqual({ width: 368, height: 268 });
  });

  it("隐藏或未布局容器返回 0", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    stubScrollSize(el, 0, 0);
    expect(getScrollContentSize(el)).toEqual({ width: 0, height: 0 });
  });
});
