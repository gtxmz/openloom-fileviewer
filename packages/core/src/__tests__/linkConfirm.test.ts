// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isSafeExternalUrl, openExternalLinkConfirm, safeExternalUrl } from "../render/linkConfirm";

describe("safeExternalUrl", () => {
  it("允许 http / https / mailto，保留原始地址并去除首尾空白", () => {
    expect(safeExternalUrl("https://example.com/a?b=1#c")).toBe("https://example.com/a?b=1#c");
    expect(safeExternalUrl("  http://example.com/  ")).toBe("http://example.com/");
    expect(safeExternalUrl("mailto:someone@example.com")).toBe("mailto:someone@example.com");
    expect(safeExternalUrl("MAILTO:someone@example.com")).toBe("MAILTO:someone@example.com");
    expect(isSafeExternalUrl("https://example.com/")).toBe(true);
  });

  it("拒绝危险协议、相对地址、空值与含控制字符的地址", () => {
    for (const bad of [
      "",
      "   ",
      undefined,
      null,
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "file:///C:/Windows/win.ini",
      "ftp://example.com/file",
      "example.com/page",
      "/docs/a.md",
      "#anchor",
      "//example.com/page",
      "https://",
      "mailto:",
      "https://example.com/\npath",
      "https://example.com/\x00x"
    ]) {
      expect(safeExternalUrl(bad as string | null | undefined)).toBeNull();
      expect(isSafeExternalUrl(bad)).toBe(false);
    }
  });
});

describe("openExternalLinkConfirm", () => {
  let openSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    document.body.innerHTML = "";
    openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
  });

  afterEach(() => {
    openSpy.mockRestore();
    document.body.innerHTML = "";
  });

  function dialog(): HTMLElement | null {
    return document.querySelector<HTMLElement>(".openloom-fileviewer-link-confirm-dialog");
  }
  function buttonByClass(cls: string): HTMLButtonElement {
    return document.querySelector<HTMLButtonElement>(`.openloom-fileviewer-link-confirm-${cls}`)!;
  }

  it("自绘模态展示目标地址与取消/打开按钮，并注入 PC 与移动端样式", () => {
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    trigger.focus();
    const handle = openExternalLinkConfirm({ url: "https://example.com/path?s=1&t=2" });
    const dlg = dialog()!;
    expect(dlg).not.toBeNull();
    expect(dlg.getAttribute("role")).toBe("dialog");
    expect(dlg.getAttribute("aria-modal")).toBe("true");
    expect(dlg.getAttribute("aria-labelledby")).toBeTruthy();
    expect(document.querySelector(".openloom-fileviewer-link-confirm-title")?.textContent).toBe("打开外部链接？");
    expect(document.querySelector(".openloom-fileviewer-link-confirm-url")?.textContent).toBe(
      "https://example.com/path?s=1&t=2"
    );
    expect(buttonByClass("cancel").textContent).toBe("取消");
    expect(buttonByClass("open").textContent).toBe("打开链接");
    // 默认焦点在「取消」上，避免误触确认
    expect(document.activeElement).toBe(buttonByClass("cancel"));
    // 样式包含移动端底部弹层与触控尺寸适配
    const css = document.getElementById("openloom-fileviewer-link-confirm-style")?.textContent ?? "";
    expect(css).toContain("@media (max-width: 640px)");
    expect(css).toContain("flex-direction:column-reverse");
    expect(css).toContain("safe-area-inset-bottom");
    expect(css).toContain("pointer: coarse");
    expect(openSpy).not.toHaveBeenCalled();
    handle.close();
    expect(dialog()).toBeNull();
  });

  it("自定义标题生效；取消 / 遮罩 / Esc 关闭且不打开网页", () => {
    openExternalLinkConfirm({ url: "https://a.example/", title: "继续访问？" });
    expect(document.querySelector(".openloom-fileviewer-link-confirm-title")?.textContent).toBe("继续访问？");
    buttonByClass("cancel").click();
    expect(dialog()).toBeNull();
    expect(openSpy).not.toHaveBeenCalled();

    // 点击遮罩关闭
    openExternalLinkConfirm({ url: "https://a.example/" });
    document.querySelector<HTMLElement>(".openloom-fileviewer-link-confirm")!.click();
    expect(dialog()).toBeNull();
    expect(openSpy).not.toHaveBeenCalled();

    // 点击面板内部不关闭
    openExternalLinkConfirm({ url: "https://a.example/" });
    dialog()!.click();
    expect(dialog()).not.toBeNull();

    // Esc 关闭并阻止事件穿透到宿主 window 监听
    const stopSpy = vi.fn();
    window.addEventListener("keydown", stopSpy);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    window.removeEventListener("keydown", stopSpy);
    expect(dialog()).toBeNull();
    expect(stopSpy).not.toHaveBeenCalled();
    expect(openSpy).not.toHaveBeenCalled();
  });

  it("确认后在新窗口打开目标地址并关闭弹窗，焦点恢复", () => {
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    trigger.focus();
    let closed = false;
    openExternalLinkConfirm({ url: "https://example.com/docs", onClose: () => (closed = true) });
    buttonByClass("open").click();
    expect(openSpy).toHaveBeenCalledWith("https://example.com/docs", "_blank", "noopener,noreferrer");
    expect(dialog()).toBeNull();
    expect(closed).toBe(true);
    expect(document.activeElement).toBe(trigger);
  });

  it("非法协议不弹窗、不打开网页", () => {
    const handle = openExternalLinkConfirm({ url: "javascript:alert(1)" });
    expect(dialog()).toBeNull();
    expect(openSpy).not.toHaveBeenCalled();
    handle.close();
  });

  it("同一时刻只保留一个确认框，Tab 焦点在两个按钮间循环", () => {
    openExternalLinkConfirm({ url: "https://first.example/" });
    openExternalLinkConfirm({ url: "https://second.example/" });
    expect(document.querySelectorAll(".openloom-fileviewer-link-confirm")).toHaveLength(1);
    expect(document.querySelector(".openloom-fileviewer-link-confirm-url")?.textContent).toBe("https://second.example/");

    const cancel = buttonByClass("cancel");
    const open = buttonByClass("open");
    expect(document.activeElement).toBe(cancel);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(open);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(cancel);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(open);
    cancel.click();
  });
});
