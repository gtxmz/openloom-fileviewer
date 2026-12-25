// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RenderHost } from "@open-loom.com/fileviewer-core";
import type { EmailDoc } from "../model";
import { createEmailRenderer } from "../render";

const emailLinkMock = vi.hoisted(() => vi.fn());
vi.mock("@open-loom.com/fileviewer-core", async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, openExternalLinkConfirm: emailLinkMock };
});

afterEach(() => {
  emailLinkMock.mockClear();
  document.body.innerHTML = "";
});

interface HostBundle {
  host: RenderHost;
  container: HTMLElement;
  warnings: string[];
  resolved: Array<{ mime?: string; size: number }>;
  abort: () => void;
}

function makeHost(resolveUrl: string | null = "blob:test/email-attachment"): HostBundle {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const controller = new AbortController();
  const warnings: string[] = [];
  const resolved: Array<{ mime?: string; size: number }> = [];
  const host: RenderHost = {
    container,
    assets: {
      resolve: (data: Uint8Array, mime?: string) => {
        resolved.push({ mime, size: data.length });
        return resolveUrl;
      },
      revokeAll: () => {}
    },
    warn: (code: string) => {
      warnings.push(code);
    },
    signal: controller.signal
  };
  return { host, container, warnings, resolved, abort: () => controller.abort() };
}

function baseDoc(overrides: Partial<EmailDoc> = {}): EmailDoc {
  return {
    format: "eml",
    subject: "测试主题",
    from: "张三 <zhangsan@example.com>",
    to: ["lisi@example.com"],
    cc: ["zhaoliu@example.com"],
    date: "Tue, 1 Dec 2026 10:00:00 +0800",
    bodyKind: "text",
    bodyText: "纯文本正文",
    attachments: [],
    ...overrides
  };
}

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe("email 插件渲染", () => {
  it("挂载根节点，工具栏显示主题与收发件人/日期", async () => {
    const { host, container } = makeHost();
    const renderer = createEmailRenderer(baseDoc(), host);
    await renderer.render();
    const root = container.querySelector(".openloom-fileviewer-email");
    expect(root).not.toBeNull();
    expect(container.querySelector(".openloom-fileviewer-email-subject")?.textContent).toBe("测试主题");
    const toolbarText = container.querySelector(".openloom-fileviewer-email-toolbar")?.textContent ?? "";
    expect(toolbarText).toContain("张三 <zhangsan@example.com>");
    expect(toolbarText).toContain("lisi@example.com");
    expect(toolbarText).toContain("Tue, 1 Dec 2026 10:00:00 +0800");
    const pre = container.querySelector("pre.openloom-fileviewer-email-pre");
    expect(pre?.textContent).toBe("纯文本正文");
    expect(container.querySelector("iframe")).toBeNull();
    expect(document.getElementById("openloom-fileviewer-email-style")).not.toBeNull();
  });

  it("HTML 正文放入 sandbox iframe：加 CSP、内嵌 cid 转 data URL、缺失 cid 移除", async () => {
    const { host, container } = makeHost();
    const doc = baseDoc({
      bodyKind: "html",
      bodyText: "纯文本回退",
      bodyHtml:
        '<p>你好</p><img src="cid:logo@example.com"><img src="cid:missing@example.com">',
      attachments: [
        { name: "logo.png", mime: "image/png", size: 8, inline: true, cid: "logo@example.com", data: PNG_BYTES }
      ]
    });
    const renderer = createEmailRenderer(doc, host);
    await renderer.render();
    const iframe = container.querySelector("iframe.openloom-fileviewer-email-frame");
    expect(iframe).not.toBeNull();
    expect(iframe?.hasAttribute("sandbox")).toBe(true);
    expect(iframe?.getAttribute("sandbox")).toBe("allow-scripts");
    const srcdoc = iframe?.getAttribute("srcdoc") ?? "";
    expect(srcdoc).toContain("Content-Security-Policy");
    expect(srcdoc).toContain("default-src 'none'");
    expect(srcdoc).toContain("img-src data:");
    expect(srcdoc).toContain("style-src 'unsafe-inline'");
    expect(srcdoc).toContain("script-src 'nonce-");
    expect(srcdoc).toContain("openloom-fileviewer-email-link");
    expect(srcdoc).toContain("<p>你好</p>");
    expect(srcdoc).toContain("data:image/png;base64,iVBORw0KGgo=");
    expect(srcdoc).not.toContain("cid:logo@example.com");
    expect(srcdoc).not.toContain("cid:missing@example.com");
    expect(srcdoc).not.toContain("http:");
    expect(srcdoc).not.toContain("https:");
    expect(container.querySelector("pre.openloom-fileviewer-email-pre")).toBeNull();
    // 内嵌资源仅在正文中替换，不进入附件列表（无其他附件时附件区不渲染）
    expect(container.querySelector(".openloom-fileviewer-email-attachments")).toBeNull();
  });

  it("HTML 正文链接消息经来源与协议校验后弹出确认框，销毁后不再响应", async () => {
    const { host, container } = makeHost();
    const renderer = createEmailRenderer(
      baseDoc({ bodyKind: "html", bodyHtml: '<a href="https://example.com/mail-link">访问</a>' }),
      host
    );
    await renderer.render();
    const iframe = container.querySelector<HTMLIFrameElement>("iframe.openloom-fileviewer-email-frame");
    expect(iframe).not.toBeNull();
    const frameWindow = iframe?.contentWindow;
    expect(frameWindow).not.toBeNull();
    const send = (source: MessageEventSource | null, data: unknown): void => {
      window.dispatchEvent(new MessageEvent("message", { data, source } as MessageEventInit));
    };
    // 非 iframe 来源被忽略
    send(window, { type: "openloom-fileviewer-email-link", url: "https://example.com/forged" });
    // 类型不符被忽略
    send(frameWindow ?? null, { type: "other", url: "https://example.com/mail-link" });
    // 非法协议被忽略
    send(frameWindow ?? null, { type: "openloom-fileviewer-email-link", url: "javascript:alert(1)" });
    expect(emailLinkMock).not.toHaveBeenCalled();

    send(frameWindow ?? null, { type: "openloom-fileviewer-email-link", url: "https://example.com/mail-link" });
    expect(emailLinkMock).toHaveBeenCalledTimes(1);
    expect(emailLinkMock).toHaveBeenCalledWith({ url: "https://example.com/mail-link" });

    renderer.destroy?.();
    send(frameWindow ?? null, { type: "openloom-fileviewer-email-link", url: "https://example.com/mail-link" });
    expect(emailLinkMock).toHaveBeenCalledTimes(1);
  });

  it("附件区列出附件并提供下载链接，内联附件不显示，resolve 失败时告警", async () => {
    const { host, container, resolved, warnings } = makeHost();
    const doc = baseDoc({
      attachments: [
        { name: "报告.pdf", mime: "application/pdf", size: 2048, inline: false, data: new Uint8Array([1, 2, 3]) },
        { name: "无数据.bin", mime: "application/octet-stream", size: 100, inline: false },
        { name: "logo.png", mime: "image/png", size: 8, inline: true, cid: "logo@example.com", data: PNG_BYTES }
      ]
    });
    const renderer = createEmailRenderer(doc, host);
    await renderer.render();
    const section = container.querySelector(".openloom-fileviewer-email-attachments");
    expect(section).not.toBeNull();
    expect(section?.textContent).toContain("附件（2）");
    expect(section?.textContent).toContain("报告.pdf");
    expect(section?.textContent).not.toContain("logo.png");
    expect(section?.textContent).not.toContain("内嵌");
    expect(section?.textContent).toContain("application/pdf");
    expect(section?.textContent).toContain("2.0 KB");
    expect(section?.textContent).toContain("无数据");
    const links = container.querySelectorAll("a.openloom-fileviewer-email-attachment-download");
    expect(links).toHaveLength(1);
    const link = links[0] as HTMLAnchorElement;
    expect(link.getAttribute("download")).toBe("报告.pdf");
    expect(link.getAttribute("href")).toBe("blob:test/email-attachment");
    expect(link.textContent).toBe("下载");
    expect(resolved).toEqual([{ mime: "application/pdf", size: 3 }]);
    expect(warnings).toEqual([]);

    const failing = makeHost(null);
    const renderer2 = createEmailRenderer(doc, failing.host);
    await renderer2.render();
    expect(failing.warnings).toContain("email.asset");
    expect(failing.container.querySelectorAll("a.openloom-fileviewer-email-attachment-download")).toHaveLength(0);
  });

  it("空正文显示占位提示，无主题时显示占位主题", async () => {
    const { host, container } = makeHost();
    const renderer = createEmailRenderer(baseDoc({ subject: "", from: "", bodyText: "" }), host);
    await renderer.render();
    expect(container.querySelector(".openloom-fileviewer-email-subject")?.textContent).toBe("（无主题）");
    expect(container.querySelector(".openloom-fileviewer-email-placeholder")?.textContent).toContain("无正文内容");
  });

  it("destroy 清理挂载内容且幂等，宿主 abort 同样清理", async () => {
    const { host, container } = makeHost();
    const renderer = createEmailRenderer(baseDoc(), host);
    await renderer.render();
    expect(container.querySelector(".openloom-fileviewer-email")).not.toBeNull();
    renderer.destroy?.();
    expect(container.querySelector(".openloom-fileviewer-email")).toBeNull();
    expect(() => renderer.destroy?.()).not.toThrow();
    // 销毁后再次 render 不应挂载内容
    await renderer.render();
    expect(container.querySelector(".openloom-fileviewer-email")).toBeNull();

    // 宿主 abort 触发清理
    const second = makeHost();
    const renderer2 = createEmailRenderer(baseDoc(), second.host);
    await renderer2.render();
    expect(second.container.querySelector(".openloom-fileviewer-email")).not.toBeNull();
    second.abort();
    expect(second.container.querySelector(".openloom-fileviewer-email")).toBeNull();
    renderer2.destroy?.();
  });
});
