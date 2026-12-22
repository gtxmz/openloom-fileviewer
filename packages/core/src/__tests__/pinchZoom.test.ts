// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { attachPinchZoom, syncZoomSelect, zoomAroundContent } from "../render/pinchZoom";

function touchEv(
  type: string,
  touches: Array<{ clientX: number; clientY: number }>,
  changedTouches?: Array<{ clientX: number; clientY: number }>
): Event {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, "touches", { value: touches });
  Object.defineProperty(ev, "changedTouches", { value: changedTouches || touches });
  return ev;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("attachPinchZoom", () => {
  it("两指张开/捏合按距离比例回调缩放并阻止默认手势", () => {
    const target = document.createElement("div");
    document.body.appendChild(target);
    const onZoom = vi.fn();
    const detach = attachPinchZoom({
      target,
      getZoom: () => 1,
      minZoom: 0.5,
      maxZoom: 3,
      onZoom
    });

    target.dispatchEvent(touchEv("touchstart", [{ clientX: 100, clientY: 100 }, { clientX: 100, clientY: 200 }]));
    const move = touchEv("touchmove", [{ clientX: 100, clientY: 50 }, { clientX: 100, clientY: 250 }]);
    target.dispatchEvent(move);
    expect(move.defaultPrevented).toBe(true);
    expect(onZoom).toHaveBeenCalledTimes(1);
    const [zoom, info] = onZoom.mock.calls[0];
    expect(zoom).toBe(2);
    expect(info.startZoom).toBe(1);
    expect(info.clientX).toBe(100);
    expect(info.clientY).toBe(150);

    // 超出上限夹取到 maxZoom
    target.dispatchEvent(touchEv("touchmove", [{ clientX: 100, clientY: 0 }, { clientX: 100, clientY: 500 }]));
    expect(onZoom.mock.calls[onZoom.mock.calls.length - 1][0]).toBe(3);
    // 低于下限夹取到 minZoom
    target.dispatchEvent(touchEv("touchmove", [{ clientX: 100, clientY: 95 }, { clientX: 100, clientY: 105 }]));
    expect(onZoom.mock.calls[onZoom.mock.calls.length - 1][0]).toBe(0.5);

    // 松开后不再响应
    const calls = onZoom.mock.calls.length;
    target.dispatchEvent(touchEv("touchend", []));
    target.dispatchEvent(touchEv("touchmove", [{ clientX: 100, clientY: 0 }, { clientX: 100, clientY: 500 }]));
    expect(onZoom.mock.calls.length).toBe(calls);

    detach();
  });

  it("onStart/onEnd：捏合开始一次、结束一次，覆盖两指不足、enabled 关闭与 detach", () => {
    const target = document.createElement("div");
    document.body.appendChild(target);
    const onStart = vi.fn();
    const onEnd = vi.fn();
    const onZoom = vi.fn();
    let enabled = true;
    const detach = attachPinchZoom({
      target,
      enabled: () => enabled,
      getZoom: () => 1.5,
      minZoom: 0.5,
      maxZoom: 3,
      onStart,
      onZoom,
      onEnd
    });

    // 单指触摸不触发开始/结束
    target.dispatchEvent(touchEv("touchstart", [{ clientX: 10, clientY: 10 }]));
    expect(onStart).not.toHaveBeenCalled();
    expect(onEnd).not.toHaveBeenCalled();

    // 两指按下：onStart 一次，携带起始缩放与两指中点
    target.dispatchEvent(touchEv("touchstart", [{ clientX: 100, clientY: 100 }, { clientX: 100, clientY: 200 }]));
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onStart).toHaveBeenCalledWith({ startZoom: 1.5, clientX: 100, clientY: 150 });
    // 移动只触发 onZoom，不重复 onStart
    target.dispatchEvent(touchEv("touchmove", [{ clientX: 100, clientY: 50 }, { clientX: 100, clientY: 250 }]));
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onZoom).toHaveBeenCalledTimes(1);

    // 两指不足：结束一次
    target.dispatchEvent(touchEv("touchmove", [{ clientX: 100, clientY: 150 }]));
    expect(onEnd).toHaveBeenCalledTimes(1);
    // 抬起不重复结束，再次移动不触发缩放
    target.dispatchEvent(touchEv("touchend", []));
    target.dispatchEvent(touchEv("touchmove", [{ clientX: 100, clientY: 50 }, { clientX: 100, clientY: 250 }]));
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onZoom).toHaveBeenCalledTimes(1);

    // enabled 关闭时：开启一次，move 因 disabled 立即结束且不缩放
    enabled = true;
    target.dispatchEvent(touchEv("touchstart", [{ clientX: 100, clientY: 100 }, { clientX: 100, clientY: 200 }]));
    expect(onStart).toHaveBeenCalledTimes(2);
    enabled = false;
    target.dispatchEvent(touchEv("touchmove", [{ clientX: 100, clientY: 50 }, { clientX: 100, clientY: 250 }]));
    expect(onEnd).toHaveBeenCalledTimes(2);
    expect(onZoom).toHaveBeenCalledTimes(1);

    // pinch 进行中 detach：补发一次 onEnd
    enabled = true;
    target.dispatchEvent(touchEv("touchstart", [{ clientX: 100, clientY: 100 }, { clientX: 100, clientY: 200 }]));
    expect(onStart).toHaveBeenCalledTimes(3);
    detach();
    expect(onEnd).toHaveBeenCalledTimes(3);
    // detach 后不再响应
    target.dispatchEvent(touchEv("touchstart", [{ clientX: 100, clientY: 100 }, { clientX: 100, clientY: 200 }]));
    expect(onStart).toHaveBeenCalledTimes(3);
  });

  it("单指触摸不拦截也不触发缩放；enabled 为 false 时不响应", () => {
    const target = document.createElement("div");
    document.body.appendChild(target);
    const onZoom = vi.fn();
    let enabled = true;
    const detach = attachPinchZoom({
      target,
      enabled: () => enabled,
      getZoom: () => 1,
      minZoom: 0.5,
      maxZoom: 3,
      onZoom
    });

    const single = touchEv("touchstart", [{ clientX: 100, clientY: 100 }]);
    target.dispatchEvent(single);
    expect(single.defaultPrevented).toBe(false);
    target.dispatchEvent(touchEv("touchmove", [{ clientX: 100, clientY: 140 }]));
    expect(onZoom).not.toHaveBeenCalled();

    enabled = false;
    const disabledStart = touchEv("touchstart", [{ clientX: 100, clientY: 100 }, { clientX: 100, clientY: 200 }]);
    target.dispatchEvent(disabledStart);
    expect(disabledStart.defaultPrevented).toBe(false);
    target.dispatchEvent(touchEv("touchmove", [{ clientX: 100, clientY: 50 }, { clientX: 100, clientY: 250 }]));
    expect(onZoom).not.toHaveBeenCalled();

    detach();
  });

  it("拦截 Safari 的 gesture 事件；detach 后全部解绑", () => {
    const target = document.createElement("div");
    document.body.appendChild(target);
    const onZoom = vi.fn();
    const detach = attachPinchZoom({ target, getZoom: () => 1, minZoom: 0.5, maxZoom: 3, onZoom });

    const gesture = new Event("gesturestart", { bubbles: true, cancelable: true });
    target.dispatchEvent(gesture);
    expect(gesture.defaultPrevented).toBe(true);

    detach();
    const after = new Event("gesturestart", { bubbles: true, cancelable: true });
    target.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
    target.dispatchEvent(touchEv("touchstart", [{ clientX: 100, clientY: 100 }, { clientX: 100, clientY: 200 }]));
    target.dispatchEvent(touchEv("touchmove", [{ clientX: 100, clientY: 50 }, { clientX: 100, clientY: 250 }]));
    expect(onZoom).not.toHaveBeenCalled();
  });
});

describe("zoomAroundContent", () => {
  it("缩放后修正滚动偏移，使锚点在内容上的相对位置保持不变", () => {
    const scroll = document.createElement("div");
    const content = document.createElement("div");
    scroll.appendChild(content);
    document.body.appendChild(scroll);
    let width = 100;
    const rect = (): DOMRect =>
      ({ left: 10, top: 20, width, height: width, right: 10 + width, bottom: 20 + width, x: 10, y: 20, toJSON: () => ({}) }) as DOMRect;
    content.getBoundingClientRect = rect;

    zoomAroundContent(scroll, content, 30, 40, () => {
      width = 200;
    });
    // 缩放前 rx=0.2, ry=0.2；缩放后锚点应仍在视口 (30,40)：10 + 0.2*200 = 50 → scrollLeft += 20
    expect(scroll.scrollLeft).toBe(20);
    expect(scroll.scrollTop).toBe(20);
  });

  it("内容尺寸为 0 时仍执行 apply 但不改滚动", () => {
    const scroll = document.createElement("div");
    const content = document.createElement("div");
    scroll.appendChild(content);
    const apply = vi.fn();
    zoomAroundContent(scroll, content, 30, 40, apply);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(scroll.scrollLeft).toBe(0);
    expect(scroll.scrollTop).toBe(0);
  });
});

describe("syncZoomSelect", () => {
  function makeSelect(): HTMLSelectElement {
    const select = document.createElement("select");
    for (const [label, value] of [["适应宽度", "fit"], ["100%", "1"], ["150%", "1.5"]]) {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = label;
      select.appendChild(opt);
    }
    document.body.appendChild(select);
    return select;
  }

  it("匹配预设选项，非预设值动态增加百分比项，恢复时移除", () => {
    const select = makeSelect();
    syncZoomSelect(select, "fit");
    expect(select.value).toBe("fit");
    expect(select.options).toHaveLength(3);

    syncZoomSelect(select, 1.5);
    expect(select.value).toBe("1.5");
    expect(select.options).toHaveLength(3);

    syncZoomSelect(select, 1.234);
    expect(select.value).toBe("__custom__");
    expect(select.options).toHaveLength(4);
    expect(select.options[3].textContent).toBe("123%");

    // 同一非预设值复用自定义项
    syncZoomSelect(select, 1.2345);
    expect(select.options).toHaveLength(4);

    syncZoomSelect(select, 1);
    expect(select.value).toBe("1");
    expect(select.options).toHaveLength(3);

    syncZoomSelect(select, 2.345);
    expect(select.options).toHaveLength(4);
    syncZoomSelect(select, "fit");
    expect(select.value).toBe("fit");
    expect(select.options).toHaveLength(3);
  });
});
