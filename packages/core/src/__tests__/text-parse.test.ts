import { describe, expect, it } from "vitest";
import {
  OpenLoomFileViewerError,
  TEXT_JSON_PRETTY_MAX_CHARS,
  getTextLine,
  parseText,
  resolveLimits,
  type Limits,
  type ParseContext,
  type Warning
} from "../index";

function toBuf(bytes: Uint8Array | number[]): ArrayBuffer {
  const arr = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
  return arr.buffer.slice(arr.byteOffset, arr.byteOffset + arr.byteLength) as ArrayBuffer;
}

function textBuf(text: string): ArrayBuffer {
  return toBuf(new TextEncoder().encode(text));
}

function makeCtx(opts: { name?: string; format?: string; limits?: Partial<Limits> } = {}): {
  ctx: ParseContext;
  warnings: Warning[];
} {
  const warnings: Warning[] = [];
  const ctx: ParseContext = {
    name: opts.name,
    format: opts.format,
    limits: resolveLimits(opts.limits),
    warn: (code, message, detail) => warnings.push({ code, message, detail }),
    progress: () => undefined,
    isAborted: () => false,
    throwIfAborted: () => undefined
  };
  return { ctx, warnings };
}

describe("文本解析与 JSON 美化", () => {
  it("合法 JSON 解析后以 2 空格缩进美化并重建行索引", () => {
    const { ctx, warnings } = makeCtx({ name: "data.json" });
    const doc = parseText(textBuf('{"a":1,"b":[true,null]}'), ctx);
    expect(doc.format).toBe("text");
    expect(doc.language).toBe("json");
    expect(doc.prettified).toBe(true);
    expect(doc.jsonError).toBeUndefined();
    expect(doc.truncated).toBe(false);
    const parsed = JSON.parse(doc.text);
    expect(parsed).toEqual({ a: 1, b: [true, null] });
    expect(doc.text).toBe(JSON.stringify(parsed, null, 2));
    expect(doc.lineCount).toBe(doc.text.split("\n").length);
    expect(getTextLine(doc.text, doc.lineStarts, 0)).toBe("{");
    expect(getTextLine(doc.text, doc.lineStarts, 1)).toBe('  "a": 1,');
    expect(getTextLine(doc.text, doc.lineStarts, doc.lineCount - 1)).toBe("}");
    expect(warnings).toEqual([]);
  });

  it("非法 JSON 保留原文并上报 text.json 告警", () => {
    const { ctx, warnings } = makeCtx({ name: "bad.json" });
    const raw = '{"a": }';
    const doc = parseText(textBuf(raw), ctx);
    expect(doc.language).toBe("json");
    expect(doc.prettified).toBe(false);
    expect(doc.jsonError).toBeTruthy();
    expect(doc.text).toBe(raw);
    const codes = warnings.map(w => w.code);
    expect(codes).toContain("text.json");
  });

  it("空 JSON 文件不报错也不美化", () => {
    const { ctx, warnings } = makeCtx({ name: "empty.json" });
    const doc = parseText(textBuf("   "), ctx);
    expect(doc.prettified).toBe(false);
    expect(doc.jsonError).toBeUndefined();
    expect(warnings).toEqual([]);
  });

  it("超长 JSON 跳过美化并上报 text.json 告警", () => {
    const { ctx, warnings } = makeCtx({ name: "huge.json" });
    const raw = `"${"a".repeat(TEXT_JSON_PRETTY_MAX_CHARS + 10)}"`;
    const doc = parseText(textBuf(raw), ctx);
    expect(doc.truncated).toBe(false);
    expect(doc.prettified).toBe(false);
    expect(doc.jsonError).toBeUndefined();
    expect(doc.text.length).toBe(raw.length);
    expect(warnings.map(w => w.code)).toContain("text.json");
  });
});

describe("文本解析、截断与行号", () => {
  it("按 maxTextBytes 截断、裁剪半行并上报 text.truncated", () => {
    const { ctx, warnings } = makeCtx({ name: "note.txt", limits: { maxTextBytes: 10 } });
    const raw = "line1\nline2\nline3";
    const doc = parseText(textBuf(raw), ctx);
    expect(doc.truncated).toBe(true);
    expect(doc.totalBytes).toBe(raw.length);
    expect(doc.previewBytes).toBe(10);
    expect(doc.text).toBe("line1\n");
    expect(doc.lineCount).toBe(1);
    expect(getTextLine(doc.text, doc.lineStarts, 0)).toBe("line1");
    const codes = warnings.map(w => w.code);
    expect(codes).toContain("text.truncated");
    const w = warnings.find(x => x.code === "text.truncated");
    expect(w?.detail).toMatchObject({ totalBytes: raw.length, previewBytes: 10, limit: 10 });
  });

  it("截断后的巨大 JSON 不执行美化并同时告警", () => {
    const { ctx, warnings } = makeCtx({ name: "data.json", limits: { maxTextBytes: 5 } });
    const doc = parseText(textBuf('{"a":1}'), ctx);
    expect(doc.truncated).toBe(true);
    expect(doc.prettified).toBe(false);
    expect(warnings.map(w => w.code)).toEqual(["text.json", "text.truncated"]);
  });

  it("UTF-16 截断按偶数字节且保留 BOM", () => {
    const bytes = new Uint8Array([0xff, 0xfe, 0x68, 0x00, 0x65, 0x00, 0x6c, 0x00, 0x6c, 0x00, 0x6f, 0x00]);
    const { ctx } = makeCtx({ name: "u16.txt", limits: { maxTextBytes: 5 } });
    const doc = parseText(toBuf(bytes), ctx);
    expect(doc.encoding).toBe("utf-16le");
    expect(doc.truncated).toBe(true);
    expect(doc.previewBytes).toBe(4);
    expect(doc.text).toBe("h");
  });

  it("换行归一（CRLF / CR）并去除文件末尾幻影空行", () => {
    const { ctx } = makeCtx({ name: "crlf.txt" });
    const doc = parseText(textBuf("a\r\nb\rc\n"), ctx);
    expect(doc.text).toBe("a\nb\nc\n");
    expect(doc.lineCount).toBe(3);
    expect(getTextLine(doc.text, doc.lineStarts, 0)).toBe("a");
    expect(getTextLine(doc.text, doc.lineStarts, 1)).toBe("b");
    expect(getTextLine(doc.text, doc.lineStarts, 2)).toBe("c");
    expect(getTextLine(doc.text, doc.lineStarts, 3)).toBe("");
  });

  it("空文件行数为 0", () => {
    const { ctx } = makeCtx({ name: "empty.txt" });
    const doc = parseText(toBuf([]), ctx);
    expect(doc.lineCount).toBe(0);
    expect(doc.text).toBe("");
    expect(doc.totalBytes).toBe(0);
    expect(doc.language).toBe("plain");
  });

  it("二进制内容抛 UNSUPPORTED_FORMAT", () => {
    const { ctx } = makeCtx({ name: "a.bin" });
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    expect(() => parseText(toBuf(png), ctx)).toThrowError(OpenLoomFileViewerError);
    try {
      parseText(toBuf(png), ctx);
    } catch (err) {
      expect((err as OpenLoomFileViewerError).code).toBe("UNSUPPORTED_FORMAT");
    }
  });

  it("响应取消：已中止时抛 ABORTED", () => {
    const { ctx } = makeCtx({ name: "a.txt" });
    ctx.throwIfAborted = () => {
      throw new OpenLoomFileViewerError("ABORTED", "操作已取消");
    };
    let code = "";
    try {
      parseText(textBuf("hello"), ctx);
    } catch (err) {
      code = (err as OpenLoomFileViewerError).code;
    }
    expect(code).toBe("ABORTED");
  });

  it("依据 name 扩展名与 format 提示识别语言", () => {
    const byName = parseText(textBuf("port=8080\n"), makeCtx({ name: "server.ini" }).ctx);
    expect(byName.language).toBe("ini");
    const byFormat = parseText(textBuf("select 1"), makeCtx({ name: "x.txt", format: "sql" }).ctx);
    expect(byFormat.language).toBe("sql");
  });
});

describe("日志行级别预计算", () => {
  it("openloom 格式：头行取级别，续行与异常堆栈继承最近级别", () => {
    const raw = [
      "INFO  2026-12-17 00:07:00.334 #1 [main]: start",
      "line two",
      "WARN  2026-12-17 00:07:01.000 #1 [main]: caution",
      "stack frame warn",
      "ERROR 2026-12-17 00:07:02.000 #1 [main]: fail",
      "    at foo (x.ts:1)",
      "plain tail"
    ].join("\n");
    const { ctx } = makeCtx({ name: "openloom.log" });
    const doc = parseText(textBuf(raw), ctx);
    expect(doc.language).toBe("log");
    expect(Array.from(doc.lineLevels)).toEqual([3, 3, 4, 4, 5, 5, 5]);
  });

  it("非日志语言行级别保持为 0", () => {
    const plain = parseText(textBuf("hello\nworld"), makeCtx({ name: "note.txt" }).ctx);
    expect(plain.language).toBe("plain");
    expect(Array.from(plain.lineLevels)).toEqual([0, 0]);
  });
});
