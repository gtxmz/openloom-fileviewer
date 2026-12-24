import { describe, expect, it } from "vitest";
import {
  detectLogHeader,
  detectTextEncoding,
  detectTextLanguage,
  isProbablyText,
  decodeTextBytes,
  logLevelFromWord,
  looksLikeLogHeader,
  textPlugin
} from "../index";

function toBuf(bytes: Uint8Array | number[]): ArrayBuffer {
  const arr = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
  return arr.buffer.slice(arr.byteOffset, arr.byteOffset + arr.byteLength) as ArrayBuffer;
}

function textBuf(text: string): ArrayBuffer {
  return toBuf(new TextEncoder().encode(text));
}

describe("文本内容识别与编码", () => {
  it("空内容按 UTF-8 文本处理", () => {
    expect(detectTextEncoding(new Uint8Array(0))).toEqual({ isText: true, encoding: "utf-8" });
    expect(isProbablyText(new Uint8Array(0))).toBe(true);
  });

  it("识别常见二进制魔数", () => {
    const samples: number[][] = [
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      [0xff, 0xd8, 0xff, 0xe0],
      [0x50, 0x4b, 0x03, 0x04, 0x00, 0x00],
      [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00],
      [0x1f, 0x8b, 0x08, 0x00],
      [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c],
      [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1],
      [0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]
    ];
    for (const s of samples) {
      expect(isProbablyText(toBuf(s))).toBe(false);
    }
    expect(isProbablyText(textBuf("%PDF-1.7\n1 0 obj"))).toBe(false);
    expect(isProbablyText(textBuf("SQLite format 3\u0000..."))).toBe(false);
    const bmp = new Uint8Array(20);
    bmp[0] = 0x42;
    bmp[1] = 0x4d;
    expect(isProbablyText(toBuf(bmp))).toBe(false);
    expect(isProbablyText(toBuf([0x49, 0x49, 0x2a, 0x00, 0x10, 0x00]))).toBe(false);
  });

  it("通过 NUL 与控制字节比例排除二进制", () => {
    expect(isProbablyText(toBuf([0x61, 0x00, 0x62]))).toBe(false);
    const controls = new Uint8Array(200).fill(0x61);
    controls[10] = 0x01;
    controls[20] = 0x02;
    controls[30] = 0x03;
    expect(isProbablyText(toBuf(controls))).toBe(false);
    // 允许常见空白与换行
    expect(isProbablyText(textBuf("a\tb\nc\r\nd\fe"))).toBe(true);
  });

  it("识别 UTF-8 / GBK / UTF-16 编码并正确解码", () => {
    const utf8 = new Uint8Array([0xef, 0xbb, 0xbf, 0xe4, 0xb8, 0xad, 0x65]);
    expect(detectTextEncoding(utf8)).toEqual({ isText: true, encoding: "utf-8" });
    expect(decodeTextBytes(utf8, "utf-8")).toBe("中e");

    const gbk = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]);
    expect(detectTextEncoding(gbk)).toEqual({ isText: true, encoding: "gbk" });
    expect(decodeTextBytes(gbk, "gbk")).toBe("中文");

    const le = new Uint8Array([0xff, 0xfe, 0x68, 0x00, 0x69, 0x00]);
    expect(detectTextEncoding(le)).toEqual({ isText: true, encoding: "utf-16le" });
    expect(decodeTextBytes(le, "utf-16le")).toBe("hi");

    const be = new Uint8Array([0xfe, 0xff, 0x00, 0x68, 0x00, 0x69]);
    expect(detectTextEncoding(be)).toEqual({ isText: true, encoding: "utf-16be" });
    expect(decodeTextBytes(be, "utf-16be")).toBe("hi");
  });

  it("textPlugin.detect 对文本返回权重、对二进制与 svg 返回 0", () => {
    expect(textPlugin.detect?.(textBuf("hello"), {})).toBe(40);
    expect(textPlugin.detect?.(textBuf("hello"), { ext: "svg" })).toBe(0);
    expect(textPlugin.detect?.(toBuf([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), { ext: "png" })).toBe(0);
  });
});

describe("文本语言识别", () => {
  it("按扩展名与特殊文件名识别语言", () => {
    expect(detectTextLanguage({ name: "app.log" })).toBe("log");
    expect(detectTextLanguage({ name: "settings.ini" })).toBe("ini");
    expect(detectTextLanguage({ name: ".env" })).toBe("ini");
    expect(detectTextLanguage({ name: ".env.local" })).toBe("ini");
    expect(detectTextLanguage({ name: "data.json" })).toBe("json");
    expect(detectTextLanguage({ name: "query.sql" })).toBe("sql");
    expect(detectTextLanguage({ name: "main.ts" })).toBe("typescript");
    expect(detectTextLanguage({ name: "App.tsx" })).toBe("tsx");
    expect(detectTextLanguage({ name: "App.jsx" })).toBe("jsx");
    expect(detectTextLanguage({ name: "Main.java" })).toBe("java");
    expect(detectTextLanguage({ name: "app.yml" })).toBe("yaml");
    expect(detectTextLanguage({ name: "index.vue" })).toBe("vue");
    expect(detectTextLanguage({ name: "pom.xml" })).toBe("markup");
    expect(detectTextLanguage({ name: "app.scss" })).toBe("css");
    expect(detectTextLanguage({ name: "README.md" })).toBe("markdown");
    expect(detectTextLanguage({ name: "Dockerfile" })).toBe("dockerfile");
    expect(detectTextLanguage({ name: "Makefile" })).toBe("makefile");
    expect(detectTextLanguage({ name: ".bashrc" })).toBe("shell");
    expect(detectTextLanguage({ name: "run.sh" })).toBe("shell");
    expect(detectTextLanguage({ name: "deploy.ps1" })).toBe("powershell");
    expect(detectTextLanguage({ name: "build.bat" })).toBe("batch");
    expect(detectTextLanguage({ name: "Main.kt" })).toBe("kotlin");
    expect(detectTextLanguage({ name: "lib.rs" })).toBe("rust");
    expect(detectTextLanguage({ name: "note.txt" })).toBe("plain");
  });

  it("未知后缀按内容嗅探 shebang / markup / log / json / ini", () => {
    expect(detectTextLanguage({ name: "script", text: "#!/usr/bin/env python3\nprint(1)" })).toBe("python");
    expect(detectTextLanguage({ name: "script", text: "#!/bin/bash\necho hi" })).toBe("shell");
    expect(detectTextLanguage({ name: "data.unknown", text: '<?xml version="1.0"?><a/>' })).toBe("markup");
    expect(detectTextLanguage({ name: "data.unknown", text: '{"a": 1}' })).toBe("json");
    expect(detectTextLanguage({ name: "data.unknown", text: "[2026-01-01 10:00:00] [WARN] hello" })).toBe("log");
    expect(detectTextLanguage({ name: "data.unknown", text: "WARN  2026-01-01 10:00:00.000 #1 message" })).toBe("log");
    expect(detectTextLanguage({ name: "data.unknown", text: "[server]\nport=8080\n" })).toBe("ini");
  });

  it("普通 txt 中的自然语句不被误判为日志，JSON 形态仍按 JSON 高亮", () => {
    expect(detectTextLanguage({ name: "note.txt", text: "Warn me when the build finishes." })).toBe("plain");
    expect(detectTextLanguage({ name: "note.txt", text: " \n{ \"a\": 1 }" })).toBe("json");
    expect(detectTextLanguage({ name: "note.txt", text: "a=1\nb=2\n" })).toBe("plain");
  });
});

describe("日志头与级别识别", () => {
  it("识别 openloom 格式与常见日志头格式", () => {
    const openloom = "WARN  2026-12-17 00:07:00.334 #1234 [main][*][@TRACE_ID:1][com.foo.Bar]: msg";
    const h1 = detectLogHeader(openloom);
    expect(h1).not.toBeNull();
    expect(h1?.level).toBe(4);
    expect(openloom.slice(h1!.wordStart, h1!.wordEnd)).toBe("WARN");

    const indented = "  ERROR 2026-12-17 00:07:00.334 #1234 [main]: boom";
    const h2 = detectLogHeader(indented);
    expect(h2).toMatchObject({ level: 5, wordStart: 2, wordEnd: 7 });

    const bracket = "[2026-01-01 12:00:00] [ERROR] boom";
    const h3 = detectLogHeader(bracket);
    expect(h3?.level).toBe(5);
    expect(bracket.slice(h3!.wordStart, h3!.wordEnd)).toBe("ERROR");

    const ts = "2026-01-01 12:00:00.123 WARN msg";
    const h4 = detectLogHeader(ts);
    expect(h4?.level).toBe(4);
    expect(ts.slice(h4!.wordStart, h4!.wordEnd)).toBe("WARN");

    const leading = "WARN: something";
    expect(detectLogHeader(leading)).toMatchObject({ level: 4, wordStart: 0, wordEnd: 4 });

    expect(detectLogHeader("normal line")).toBeNull();
    expect(looksLikeLogHeader("INFO  2026-01-01 00:00:00.000 #1 start")).toBe(true);
    expect(looksLikeLogHeader("just a message")).toBe(false);
  });

  it("级别词大小写不敏感并归并级别", () => {
    expect(logLevelFromWord("trace")).toBe(1);
    expect(logLevelFromWord("DEBUG")).toBe(2);
    expect(logLevelFromWord("info")).toBe(3);
    expect(logLevelFromWord("NOTICE")).toBe(3);
    expect(logLevelFromWord("warning")).toBe(4);
    expect(logLevelFromWord("fatal")).toBe(5);
    expect(logLevelFromWord("CRITICAL")).toBe(5);
    expect(logLevelFromWord("unknown")).toBe(0);
  });
});
