import { describe, expect, it } from "vitest";
import { OpenLoomFileViewerError, resolveLimits, type ParseContext } from "@open-loom.com/fileviewer-core";
import type { MediaDoc } from "../model";
import { PLUGIN_FORMATS, detectMedia, parseMedia } from "../parse";

function strBytes(s: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
  return out;
}

/** 把若干 number[] / 字符串 / Uint8Array 片段拼成独立的 ArrayBuffer */
function toBuf(...parts: Array<number[] | string | Uint8Array>): ArrayBuffer {
  const all: number[] = [];
  for (const part of parts) {
    if (typeof part === "string") {
      const bytes = strBytes(part);
      for (const b of bytes) all.push(b);
    } else if (part instanceof Uint8Array) {
      for (let i = 0; i < part.length; i++) all.push(part[i]);
    } else {
      for (const b of part) all.push(b);
    }
  }
  const u8 = new Uint8Array(all);
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

function makeCtx(format?: string, warnings: string[] = [], limits = resolveLimits()): ParseContext {
  return {
    format,
    limits,
    warn: (code: string) => {
      warnings.push(code);
    },
    progress: () => {},
    isAborted: () => false,
    throwIfAborted: () => {}
  };
}

function expectCorrupt(fn: () => unknown): void {
  expect(fn).toThrow(OpenLoomFileViewerError);
  try {
    fn();
  } catch (err) {
    expect((err as OpenLoomFileViewerError).code).toBe("CORRUPT");
  }
}

/** 与任务约定完全一致的格式列表（顺序一致） */
const EXPECTED_FORMATS = [
  "mp3",
  "wav",
  "ogg",
  "oga",
  "opus",
  "flac",
  "m4a",
  "aac",
  "weba",
  "mp4",
  "m4v",
  "webm",
  "mov",
  "ogv"
];

const JUNK = toBuf([1, 2, 3, 4]);
const ID3 = toBuf("ID3", [4, 0, 0, 0, 0, 0, 0, 0]);
const MP3_FRAME = toBuf([0xff, 0xfb, 0x90, 0x00]);
const WAV = toBuf("RIFF", [36, 0, 0, 0], "WAVE", [0, 0, 0, 0]);
const OGG = toBuf("OggS", [0, 2, 0, 0, 0, 0, 0, 0]);
const FLAC = toBuf("fLaC", [0, 0, 0, 34]);
const M4A = toBuf([0, 0, 0, 24], "ftyp", "M4A ", [0, 0, 0, 0]);
const MOV = toBuf([0, 0, 0, 20], "ftyp", "qt  ", [0, 0, 0, 0]);
const ISOM = toBuf([0, 0, 0, 24], "ftyp", "isom", [0, 0, 0, 0]);
const MP42 = toBuf([0, 0, 0, 24], "ftyp", "mp42", [0, 0, 0, 0]);
const WEBM = toBuf([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]);
const ADTS_F1 = toBuf([0xff, 0xf1, 0x50, 0x80, 0, 0]);
const ADTS_F9 = toBuf([0xff, 0xf9, 0x50, 0x80, 0, 0]);
const RIFF_AVI = toBuf("RIFF", [0, 0, 0, 0], "AVI ", [0, 0, 0, 0]);

describe("media 插件解析", () => {
  it("PLUGIN_FORMATS 覆盖全部音视频扩展名", () => {
    expect(PLUGIN_FORMATS).toEqual(EXPECTED_FORMATS);
  });

  it("detect：魔数命中返回 100（音频）", () => {
    expect(detectMedia(ID3)).toBe(100);
    expect(detectMedia(MP3_FRAME)).toBe(100);
    expect(detectMedia(WAV)).toBe(100);
    expect(detectMedia(OGG)).toBe(100);
    expect(detectMedia(OGG, { ext: "oga" })).toBe(100);
    expect(detectMedia(OGG, { ext: "ogv" })).toBe(100);
    expect(detectMedia(FLAC)).toBe(100);
    expect(detectMedia(M4A)).toBe(100);
    expect(detectMedia(ADTS_F1)).toBe(100);
    expect(detectMedia(ADTS_F9)).toBe(100);
  });

  it("detect：魔数命中返回 100（视频）", () => {
    expect(detectMedia(ISOM)).toBe(100);
    expect(detectMedia(MP42)).toBe(100);
    expect(detectMedia(MOV)).toBe(100);
    expect(detectMedia(WEBM)).toBe(100);
  });

  it("detect：扩展名兜底返回 1，大写扩展名同样生效", () => {
    expect(detectMedia(JUNK, { ext: "mp3" })).toBe(1);
    expect(detectMedia(JUNK, { ext: "MP4" })).toBe(1);
    expect(detectMedia(JUNK, { ext: "opus" })).toBe(1);
    expect(detectMedia(JUNK, { ext: "ogv" })).toBe(1);
  });

  it("detect：未知、空输入与保留同步字返回 0 且不抛错", () => {
    expect(detectMedia(JUNK)).toBe(0);
    expect(detectMedia(JUNK, { ext: "txt" })).toBe(0);
    expect(detectMedia(toBuf())).toBe(0);
    expect(detectMedia(toBuf([0xff]))).toBe(0);
    // 0xFF 同步但 layer 为保留值 00，既不是 MP3 也不是 ADTS
    expect(detectMedia(toBuf([0xff, 0xe0, 0x00, 0x00]))).toBe(0);
    // 码率索引 0xF 非法
    expect(detectMedia(toBuf([0xff, 0xff, 0xff, 0xff]))).toBe(0);
    // RIFF 但不是 WAVE
    expect(detectMedia(RIFF_AVI)).toBe(0);
    // MZ 不是媒体格式
    expect(detectMedia(toBuf([0x4d, 0x5a]))).toBe(0);
  });

  it("parse：音频格式分类与 MIME 正确", () => {
    const cases: Array<{ buf: ArrayBuffer; format?: string; expectedFormat: string; mime: string }> = [
      { buf: ID3, expectedFormat: "mp3", mime: "audio/mpeg" },
      { buf: MP3_FRAME, expectedFormat: "mp3", mime: "audio/mpeg" },
      { buf: WAV, expectedFormat: "wav", mime: "audio/wav" },
      { buf: OGG, expectedFormat: "ogg", mime: "audio/ogg" },
      { buf: OGG, format: "oga", expectedFormat: "oga", mime: "audio/ogg" },
      { buf: FLAC, expectedFormat: "flac", mime: "audio/flac" },
      { buf: M4A, expectedFormat: "m4a", mime: "audio/mp4" },
      { buf: ADTS_F1, expectedFormat: "aac", mime: "audio/aac" },
      { buf: ADTS_F9, expectedFormat: "aac", mime: "audio/aac" }
    ];
    for (const c of cases) {
      const doc = parseMedia(c.buf, makeCtx(c.format));
      expect(doc.format).toBe(c.expectedFormat);
      expect(doc.kind).toBe("audio");
      expect(doc.mime).toBe(c.mime);
    }
  });

  it("parse：视频格式分类与 MIME 正确", () => {
    const oggVideo = parseMedia(OGG, makeCtx("ogv"));
    expect(oggVideo.format).toBe("ogv");
    expect(oggVideo.kind).toBe("video");
    expect(oggVideo.mime).toBe("video/ogg");

    const cases: Array<{ buf: ArrayBuffer; format?: string; expectedFormat: string; mime: string }> = [
      { buf: ISOM, expectedFormat: "mp4", mime: "video/mp4" },
      { buf: MP42, expectedFormat: "mp4", mime: "video/mp4" },
      { buf: MOV, expectedFormat: "mov", mime: "video/quicktime" },
      { buf: WEBM, expectedFormat: "webm", mime: "video/webm" },
      // ISO BMFF 家族内按扩展名细分
      { buf: MP42, format: "m4v", expectedFormat: "m4v", mime: "video/mp4" },
      { buf: ISOM, format: "mov", expectedFormat: "mov", mime: "video/quicktime" },
      { buf: M4A, format: "mp4", expectedFormat: "mp4", mime: "video/mp4" }
    ];
    for (const c of cases) {
      const doc = parseMedia(c.buf, makeCtx(c.format));
      expect(doc.format).toBe(c.expectedFormat);
      expect(doc.kind).toBe("video");
      expect(doc.mime).toBe(c.mime);
    }
  });

  it("parse：扩展名兜底（无魔数时按扩展名分类）", () => {
    const cases: Array<{ ext: string; format: string; kind: "audio" | "video"; mime: string }> = [
      { ext: "mp3", format: "mp3", kind: "audio", mime: "audio/mpeg" },
      { ext: "opus", format: "opus", kind: "audio", mime: "audio/ogg" },
      { ext: "weba", format: "weba", kind: "audio", mime: "audio/webm" },
      { ext: "aac", format: "aac", kind: "audio", mime: "audio/aac" },
      { ext: "m4a", format: "m4a", kind: "audio", mime: "audio/mp4" },
      { ext: "m4v", format: "m4v", kind: "video", mime: "video/mp4" },
      { ext: "ogv", format: "ogv", kind: "video", mime: "video/ogg" }
    ];
    for (const c of cases) {
      const doc = parseMedia(JUNK, makeCtx(c.ext));
      expect(doc.format).toBe(c.format);
      expect(doc.kind).toBe(c.kind);
      expect(doc.mime).toBe(c.mime);
    }
  });

  it("parse：返回模型字段完整且可结构化克隆", () => {
    const doc: MediaDoc = parseMedia(ID3, makeCtx());
    expect(doc.format).toBe("mp3");
    expect(doc.kind).toBe("audio");
    expect(doc.mime).toBe("audio/mpeg");
    expect(doc.size).toBe(11);
    expect(doc.data instanceof Uint8Array).toBe(true);
    expect(doc.data.byteLength).toBe(11);
    expect(doc.data[0]).toBe(0x49);
    const cloned = structuredClone(doc);
    expect(cloned.format).toBe("mp3");
    expect(cloned.data.byteLength).toBe(11);
  });

  it("parse：无法识别或损坏输入抛 CORRUPT", () => {
    expectCorrupt(() => parseMedia(JUNK, makeCtx()));
    expectCorrupt(() => parseMedia(JUNK, makeCtx("bin")));
    expectCorrupt(() => parseMedia(RIFF_AVI, makeCtx("avi")));
    expectCorrupt(() => parseMedia(toBuf(), makeCtx()));
    // 空文件即使带合法扩展名也视为损坏
    expectCorrupt(() => parseMedia(toBuf(), makeCtx("mp3")));
  });

  it("parse：超过 input 上限抛 LIMIT_EXCEEDED", () => {
    const limits = { ...resolveLimits(), maxInputBytes: 2 };
    const ctx = makeCtx("mp3", [], limits);
    expect(() => parseMedia(JUNK, ctx)).toThrow(OpenLoomFileViewerError);
    try {
      parseMedia(JUNK, ctx);
    } catch (err) {
      expect((err as OpenLoomFileViewerError).code).toBe("LIMIT_EXCEEDED");
    }
  });
});
