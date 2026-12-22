// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenderHost } from "@open-loom.com/fileviewer-core";
import type { MediaDoc } from "../model";
import { createMediaRenderer, formatMediaSize } from "../render";

interface TestHost extends RenderHost {
  container: HTMLElement;
  warnings: string[];
  controller: AbortController;
}

function makeHost(opts: { url?: string | null; name?: string; aborted?: boolean } = {}): TestHost {
  const container = document.createElement("div");
  const controller = new AbortController();
  if (opts.aborted) controller.abort();
  const warnings: string[] = [];
  const url = opts.url === undefined ? "blob:mock-media" : opts.url;
  return {
    container,
    warnings,
    controller,
    name: opts.name,
    assets: {
      resolve: () => url,
      revokeAll: () => {}
    },
    warn: (code: string) => {
      warnings.push(code);
    },
    signal: controller.signal
  };
}

function audioDoc(overrides: Partial<MediaDoc> = {}): MediaDoc {
  return {
    format: "mp3",
    kind: "audio",
    mime: "audio/mpeg",
    size: 131072,
    data: new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0]),
    ...overrides
  };
}

function videoDoc(overrides: Partial<MediaDoc> = {}): MediaDoc {
  return {
    format: "mp4",
    kind: "video",
    mime: "video/mp4",
    size: 2621440,
    data: new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]),
    ...overrides
  };
}

beforeEach(() => {
  // jsdom 未实现 HTMLMediaElement.pause / load，替换为无副作用替身
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  const style = document.getElementById("openloom-fileviewer-media-style");
  if (style && style.parentNode) style.parentNode.removeChild(style);
});

describe("media 插件渲染", () => {
  it("formatMediaSize 按 B / KB / MB 格式化", () => {
    expect(formatMediaSize(0)).toBe("0 B");
    expect(formatMediaSize(512)).toBe("512 B");
    expect(formatMediaSize(1536)).toBe("1.5 KB");
    expect(formatMediaSize(131072)).toBe("128 KB");
    expect(formatMediaSize(2621440)).toBe("2.5 MB");
  });

  it("挂载音频：深色根节点、工具栏信息、带 controls / controlslist 与 preload 的 audio 标签", () => {
    const host = makeHost({ name: "demo.mp3" });
    const renderer = createMediaRenderer(audioDoc(), host);
    renderer.render();

    const root = host.container.querySelector(".openloom-fileviewer-media");
    expect(root).not.toBeNull();
    const style = document.getElementById("openloom-fileviewer-media-style");
    expect(style).not.toBeNull();
    expect(style?.textContent).toContain("#14181f");

    const info = host.container.querySelector(".openloom-fileviewer-media-info");
    expect(info?.textContent).toBe("AUDIO · MP3 · 128 KB");

    const audio = host.container.querySelector("audio");
    expect(audio).not.toBeNull();
    expect(audio?.hasAttribute("controls")).toBe(true);
    expect(audio?.getAttribute("controlslist")).toBe("nodownload");
    expect(audio?.getAttribute("preload")).toBe("metadata");
    expect(audio?.getAttribute("src")).toBe("blob:mock-media");
    expect(audio?.hasAttribute("autoplay")).toBe(false);
    expect(host.container.querySelector("video")).toBeNull();

    const card = host.container.querySelector(".openloom-fileviewer-media-card");
    expect(card).not.toBeNull();
    expect(card?.querySelector(".openloom-fileviewer-media-card-title")?.textContent).toBe("demo.mp3");
    expect(host.warnings).toEqual([]);

    renderer.destroy?.();
  });

  it("音频无文件名时卡片标题回退为格式名", () => {
    const host = makeHost();
    const renderer = createMediaRenderer(audioDoc(), host);
    renderer.render();
    expect(host.container.querySelector(".openloom-fileviewer-media-card-title")?.textContent).toBe("MP3 音频");
    renderer.destroy?.();
  });

  it("挂载视频：video 标签带 controls / controlslist / playsinline / preload，且无音频卡片", () => {
    const host = makeHost({ name: "clip.mp4" });
    const renderer = createMediaRenderer(videoDoc(), host);
    renderer.render();

    expect(host.container.querySelector(".openloom-fileviewer-media-info")?.textContent).toBe(
      "VIDEO · MP4 · 2.5 MB"
    );
    const video = host.container.querySelector("video");
    expect(video).not.toBeNull();
    expect(video?.hasAttribute("controls")).toBe(true);
    expect(video?.getAttribute("controlslist")).toBe("nodownload");
    expect(video?.hasAttribute("playsinline")).toBe(true);
    expect(video?.getAttribute("preload")).toBe("metadata");
    expect(video?.getAttribute("src")).toBe("blob:mock-media");
    expect(video?.hasAttribute("autoplay")).toBe(false);
    expect(host.container.querySelector("audio")).toBeNull();
    expect(host.container.querySelector(".openloom-fileviewer-media-card")).toBeNull();
    expect(host.warnings).toEqual([]);

    renderer.destroy?.();
  });

  it("媒体 error 事件：host.warn(\"media.decode\") + 可读提示，不提供下载入口", () => {
    const host = makeHost({ name: "clip.mp3" });
    const renderer = createMediaRenderer(audioDoc(), host);
    renderer.render();

    const audio = host.container.querySelector("audio");
    expect(audio).not.toBeNull();
    audio?.dispatchEvent(new Event("error"));

    expect(host.warnings).toContain("media.decode");
    const message = host.container.querySelector(".openloom-fileviewer-media-message");
    expect(message).not.toBeNull();
    expect(message?.textContent).toContain("当前浏览器不支持该媒体编码/容器（MP3）");
    expect(message?.textContent).not.toContain("下载");
    expect(host.container.querySelector("a")).toBeNull();
    // 错误状态下不崩溃，仍可销毁
    renderer.destroy?.();
  });

  it("host.assets.resolve 返回 null 时给出兜底提示且不抛错", () => {
    const host = makeHost({ url: null });
    const renderer = createMediaRenderer(audioDoc(), host);
    renderer.render();

    expect(host.container.querySelector("audio")).toBeNull();
    expect(host.container.querySelector("video")).toBeNull();
    expect(host.warnings).toContain("media.decode");
    const message = host.container.querySelector(".openloom-fileviewer-media-message");
    expect(message).not.toBeNull();
    expect(message?.textContent).toContain("无法创建媒体播放地址");
    expect(host.container.querySelector("a")).toBeNull();

    expect(() => renderer.destroy?.()).not.toThrow();
  });

  it("destroy：pause、清空 src、load、移除监听与根节点，且幂等", () => {
    const host = makeHost();
    const renderer = createMediaRenderer(audioDoc(), host);
    renderer.render();
    const audio = host.container.querySelector("audio");
    expect(audio).not.toBeNull();
    expect(audio?.getAttribute("src")).toBe("blob:mock-media");

    renderer.destroy?.();
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalledTimes(1);
    expect(HTMLMediaElement.prototype.load).toHaveBeenCalledTimes(1);
    expect(audio?.hasAttribute("src")).toBe(false);
    expect(host.container.querySelector(".openloom-fileviewer-media")).toBeNull();

    // 幂等：再次销毁不会重复释放
    renderer.destroy?.();
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalledTimes(1);
    expect(HTMLMediaElement.prototype.load).toHaveBeenCalledTimes(1);

    // 销毁后 error 监听已移除，不再上报告警
    audio?.dispatchEvent(new Event("error"));
    expect(host.warnings).toEqual([]);
  });

  it("host.signal 提前 abort 时不挂载媒体，destroy 仍可安全调用", () => {
    const host = makeHost({ aborted: true });
    const renderer = createMediaRenderer(audioDoc(), host);
    renderer.render();
    expect(host.container.querySelector("audio")).toBeNull();
    expect(() => renderer.destroy?.()).not.toThrow();
  });

  it("host.signal abort 后 destroy 仍完成清理", () => {
    const host = makeHost();
    const renderer = createMediaRenderer(audioDoc(), host);
    renderer.render();
    host.controller.abort();
    renderer.destroy?.();
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalledTimes(1);
    expect(host.container.querySelector(".openloom-fileviewer-media")).toBeNull();
  });

  it("样式注入幂等：多次创建渲染器只注入一份样式", () => {
    const first = makeHost();
    const second = makeHost();
    const r1 = createMediaRenderer(audioDoc(), first);
    const r2 = createMediaRenderer(videoDoc(), second);
    r1.render();
    r2.render();
    expect(document.querySelectorAll("#openloom-fileviewer-media-style").length).toBe(1);
    r1.destroy?.();
    r2.destroy?.();
  });
});
