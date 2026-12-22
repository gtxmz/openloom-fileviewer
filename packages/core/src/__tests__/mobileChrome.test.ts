// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { MOBILE_TOOLBAR_ATTR, createPageBadge, ensureMobileChromeStyle, setMobileToolbarMode } from "../render/mobileChrome";

afterEach(() => {
  document.head.innerHTML = "";
  document.body.innerHTML = "";
});

describe("mobileChrome", () => {
  it("样式只注入一次，包含移动端隐藏工具栏与页码角标显示规则", () => {
    ensureMobileChromeStyle();
    ensureMobileChromeStyle();
    const styles = document.querySelectorAll("#openloom-fileviewer-mobile-chrome-style");
    expect(styles.length).toBe(1);
    const css = styles[0].textContent || "";
    expect(css).toContain(".openloom-fileviewer-page-badge");
    expect(css).toContain('data-mobile-toolbar="off"');
    expect(css).toContain('[class$="-toolbar"]');
    expect(css).toContain(":not(.openloom-fileviewer-lightbox-toolbar)");
  });

  it("setMobileToolbarMode 在根容器上写入 on/off 标记", () => {
    const root = document.createElement("div");
    setMobileToolbarMode(root, false);
    expect(root.getAttribute(MOBILE_TOOLBAR_ATTR)).toBe("off");
    setMobileToolbarMode(root, true);
    expect(root.getAttribute(MOBILE_TOOLBAR_ATTR)).toBe("on");
  });

  it("createPageBadge 仅在多页时写入页码并标记总数，单页/零页清空", () => {
    const parent = document.createElement("div");
    const badge = createPageBadge(parent);
    expect(badge.el.className).toBe("openloom-fileviewer-page-badge");
    expect(badge.el.getAttribute("data-total")).toBe("0");
    expect(parent.contains(badge.el)).toBe(true);

    badge.update(1, 5);
    expect(badge.el.textContent).toBe("2 / 5");
    expect(badge.el.getAttribute("data-total")).toBe("5");

    badge.update(9, 5);
    expect(badge.el.textContent).toBe("5 / 5");

    badge.update(-1, 5);
    expect(badge.el.textContent).toBe("1 / 5");

    badge.update(0, 1);
    expect(badge.el.textContent).toBe("");
    expect(badge.el.getAttribute("data-total")).toBe("0");

    badge.update(0, 0);
    expect(badge.el.textContent).toBe("");
    expect(badge.el.getAttribute("data-total")).toBe("0");

    badge.destroy();
    expect(parent.contains(badge.el)).toBe(false);
  });
});
