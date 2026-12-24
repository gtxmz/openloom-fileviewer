// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { attachCtrlWheelZoom, stepWheelZoom, WHEEL_ZOOM_STEP } from "../render/wheelZoom";

function wheelEv(deltaY: number, init: Partial<WheelEventInit> = {}): WheelEvent {
  return new WheelEvent("wheel", {
    deltaY,
    clientX: 120,
    clientY: 80,
    bubbles: true,
    cancelable: true,
    ...init
  });
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("stepWheelZoom", () => {
  it("按 10 个百分点固定步进并处理浮点误差", () => {
    expect(WHEEL_ZOOM_STEP).toBe(0.1);
    expect(stepWheelZoom(0.8, 1, 0.1, 4)).toBe(0.9);
    expect(stepWheelZoom(0.8, -1, 0.1, 4)).toBe(0.7);
    expect(stepWheelZoom(0.9, 1, 0.1, 4)).toBe(1);
    expect(stepWheelZoom(1, -1, 0.1, 4)).toBe(0.9);
    expect(stepWheelZoom(0.633, 1, 0.1, 4)).toBe(0.73);
  });

  it("等比步进在高倍率下仍保持 50% 倍率且缩放互逆", () => {
    expect(stepWheelZoom(1, 1, 0.1, 64, 0.5, "multiplicative")).toBe(1.5);
    expect(stepWheelZoom(20, 1, 0.1, 64, 0.5, "multiplicative")).toBe(30);
    expect(stepWheelZoom(30, -1, 0.1, 64, 0.5, "multiplicative")).toBe(20);
    expect(stepWheelZoom(0.1, -1, 0.1, 64, 0.5, "multiplicative")).toBe(0.1);
    expect(stepWheelZoom(64, 1, 0.1, 64, 0.5, "multiplicative")).toBe(64);
  });

  it("夹取到最小与最大缩放比例", () => {
    expect(stepWheelZoom(0.15, -1, 0.1, 4)).toBe(0.1);
    expect(stepWheelZoom(3.95, 1, 0.1, 4)).toBe(4);
    expect(stepWheelZoom(2, 1, 0.3, 2)).toBe(2);
  });
});

describe("attachCtrlWheelZoom", () => {
  it("Ctrl+滚轮向上放大 10%、向下缩小 10%，阻止整页缩放并带光标坐标", () => {
    const target = document.createElement("div");
    document.body.appendChild(target);
    let zoom = 0.8;
    const onZoom = vi.fn();
    const detach = attachCtrlWheelZoom({
      target,
      getZoom: () => zoom,
      minZoom: 0.1,
      maxZoom: 4,
      onZoom
    });

    const up = wheelEv(-100, { ctrlKey: true });
    target.dispatchEvent(up);
    expect(up.defaultPrevented).toBe(true);
    expect(onZoom).toHaveBeenCalledTimes(1);
    expect(onZoom.mock.calls[0][0]).toEqual({
      zoom: 0.9,
      direction: 1,
      clientX: 120,
      clientY: 80
    });

    zoom = 0.9;
    const down = wheelEv(100, { ctrlKey: true });
    target.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    expect(onZoom.mock.calls[1][0]).toMatchObject({ zoom: 0.8, direction: -1 });

    detach();
    target.dispatchEvent(wheelEv(-100, { ctrlKey: true }));
    expect(onZoom).toHaveBeenCalledTimes(2);
  });

  it("未按 Ctrl 时不拦截、不缩放，保留原生滚动", () => {
    const target = document.createElement("div");
    document.body.appendChild(target);
    const onZoom = vi.fn();
    const detach = attachCtrlWheelZoom({
      target,
      getZoom: () => 1,
      minZoom: 0.1,
      maxZoom: 4,
      onZoom
    });

    const plain = wheelEv(-100);
    target.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(false);
    expect(onZoom).not.toHaveBeenCalled();

    const zero = wheelEv(0, { ctrlKey: true });
    target.dispatchEvent(zero);
    expect(zero.defaultPrevented).toBe(false);
    expect(onZoom).not.toHaveBeenCalled();

    detach();
  });

  it("requireCtrl 为 false 时直接响应普通滚轮并阻止页面滚动", () => {
    const target = document.createElement("div");
    document.body.appendChild(target);
    const onZoom = vi.fn();
    const detach = attachCtrlWheelZoom({
      target,
      requireCtrl: false,
      getZoom: () => 1,
      minZoom: 0.1,
      maxZoom: 4,
      step: 0.5,
      onZoom
    });

    const up = wheelEv(-100);
    target.dispatchEvent(up);
    expect(up.defaultPrevented).toBe(true);
    expect(onZoom).toHaveBeenCalledTimes(1);
    expect(onZoom.mock.calls[0][0]).toMatchObject({ zoom: 1.5, direction: 1 });

    const down = wheelEv(100, { ctrlKey: true });
    target.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    expect(onZoom.mock.calls[1][0]).toMatchObject({ zoom: 0.5, direction: -1 });

    detach();
  });

  it("stepMode 为 multiplicative 时按倍率缩放", () => {
    const target = document.createElement("div");
    document.body.appendChild(target);
    const onZoom = vi.fn();
    const detach = attachCtrlWheelZoom({
      target,
      requireCtrl: false,
      getZoom: () => 2,
      minZoom: 0.1,
      maxZoom: 64,
      step: 0.5,
      stepMode: "multiplicative",
      onZoom
    });
    target.dispatchEvent(wheelEv(-100));
    expect(onZoom.mock.calls[0][0]).toMatchObject({ zoom: 3, direction: 1 });
    detach();
  });

  it("到达缩放边界时仍阻止整页缩放但不回调；enabled 关闭时不拦截", () => {
    const target = document.createElement("div");
    document.body.appendChild(target);
    const onZoom = vi.fn();
    let enabled = true;
    const detach = attachCtrlWheelZoom({
      target,
      enabled: () => enabled,
      getZoom: () => 1,
      minZoom: 1,
      maxZoom: 1,
      onZoom
    });

    const atLimit = wheelEv(-100, { ctrlKey: true });
    target.dispatchEvent(atLimit);
    expect(atLimit.defaultPrevented).toBe(true);
    expect(onZoom).not.toHaveBeenCalled();

    enabled = false;
    const disabled = wheelEv(-100, { ctrlKey: true });
    target.dispatchEvent(disabled);
    expect(disabled.defaultPrevented).toBe(false);
    expect(onZoom).not.toHaveBeenCalled();

    detach();
  });
});
