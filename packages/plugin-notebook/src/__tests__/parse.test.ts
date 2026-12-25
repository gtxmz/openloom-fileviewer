import { describe, expect, it } from "vitest";
import { OpenLoomFileViewerError, resolveLimits, type ParseContext } from "@open-loom.com/fileviewer-core";
import {
  MAX_CELL_OUTPUT_BYTES,
  PLUGIN_FORMATS,
  detectNotebook,
  parseNotebook
} from "../parse";

function toBuf(u8: Uint8Array): ArrayBuffer {
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

function textBuf(s: string): ArrayBuffer {
  return toBuf(new TextEncoder().encode(s));
}

function jsonBuf(v: unknown): ArrayBuffer {
  return textBuf(JSON.stringify(v));
}

function makeCtx(format?: string, warnings: string[] = []): ParseContext {
  return {
    format,
    limits: resolveLimits(),
    warn: code => {
      warnings.push(code);
    },
    progress: () => {},
    isAborted: () => false,
    throwIfAborted: () => {}
  };
}

const PNG_B64 = "iVBORw0KGgo=";

const MINIMAL_NB = {
  nbformat: 4,
  nbformat_minor: 5,
  metadata: {
    language_info: { name: "python" },
    kernelspec: { name: "python3", display_name: "Python 3 (ipykernel)", language: "python" }
  },
  cells: [
    {
      cell_type: "markdown",
      metadata: {},
      source: ["# 标题\n", "\n", "这是 **Markdown** 单元格。"]
    },
    {
      cell_type: "code",
      metadata: {},
      execution_count: 1,
      source: "import os\nprint(\"你好\")",
      outputs: [
        { output_type: "stream", name: "stdout", text: ["你好\n"] },
        { output_type: "display_data", data: { "image/png": PNG_B64, "text/plain": ["<Figure>"] }, metadata: {} },
        { output_type: "execute_result", execution_count: 1, data: { "text/plain": ["42"] }, metadata: {} }
      ]
    },
    {
      cell_type: "code",
      metadata: {},
      execution_count: 2,
      source: "raise ValueError('bad')",
      outputs: [
        {
          output_type: "error",
          ename: "ValueError",
          evalue: "bad",
          traceback: ["Traceback (most recent call last):\n", "ValueError: bad"]
        }
      ]
    },
    {
      cell_type: "raw",
      metadata: {},
      source: "原始文本"
    }
  ]
};

describe("notebook 插件解析", () => {
  it("PLUGIN_FORMATS 覆盖扩展名", () => {
    expect(PLUGIN_FORMATS).toEqual(["ipynb"]);
  });

  it("detect：ipynb 结构返回 100，普通 JSON 返回 0，扩展名兜底返回 1", () => {
    expect(detectNotebook(jsonBuf(MINIMAL_NB))).toBe(100);
    expect(detectNotebook(jsonBuf(MINIMAL_NB), { ext: "ipynb" })).toBe(100);
    // nbformat 位于文件末尾且超出前 64KB 时仍能识别（如 ywbw.ipynb 这类键序）
    const tailNb = textBuf(
      '{"cells":[{"cell_type":"markdown","source":["' +
        "x".repeat(70 * 1024) +
        '"]}],"metadata":{},"nbformat":4,"nbformat_minor":2}'
    );
    expect(detectNotebook(tailNb)).toBe(100);
    // 仅扩展名兜底
    expect(detectNotebook(textBuf("not json at all"), { ext: "ipynb" })).toBe(1);
    expect(detectNotebook(toBuf(new Uint8Array([0, 1, 2, 3])), { ext: "IPYNB" })).toBe(1);
    // 普通 JSON 不命中
    expect(detectNotebook(textBuf('{"name":"demo","version":"1.0"}'))).toBe(0);
    expect(detectNotebook(textBuf('[1, 2, 3]'))).toBe(0);
    // 缺少 cells 或 nbformat 不命中
    expect(detectNotebook(textBuf('{"cells":[]}'))).toBe(0);
    expect(detectNotebook(textBuf('{"nbformat":4}'))).toBe(0);
    expect(detectNotebook(toBuf(new Uint8Array(0)))).toBe(0);
    expect(detectNotebook(textBuf("普通文本"), { ext: "txt" })).toBe(0);
  });

  it("解析最小 ipynb：markdown + code + 图片输出 + 错误输出 + raw", () => {
    const doc = parseNotebook(jsonBuf(MINIMAL_NB), makeCtx("ipynb"));
    expect(doc.format).toBe("ipynb");
    expect(doc.nbformat).toBe(4);
    expect(doc.language).toBe("python");
    expect(doc.kernelName).toBe("python3");
    expect(doc.cellCount).toBe(4);
    expect(doc.cells).toHaveLength(4);

    const md = doc.cells[0];
    expect(md.cellType).toBe("markdown");
    expect(md.source).toBe("# 标题\n\n这是 **Markdown** 单元格。");
    expect(md.outputs).toEqual([]);

    const code = doc.cells[1];
    expect(code.cellType).toBe("code");
    expect(code.executionCount).toBe(1);
    expect(code.source).toBe('import os\nprint("你好")');
    expect(code.outputs).toHaveLength(3);
    expect(code.outputs[0]).toEqual({ kind: "stream", name: "stdout", text: "你好\n" });
    const img = code.outputs[1];
    expect(img.kind).toBe("image");
    expect(img.mime).toBe("image/png");
    expect(img.data).toBeInstanceOf(Uint8Array);
    expect(Array.from(img.data as Uint8Array)).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(code.outputs[2]).toEqual({ kind: "text", mime: "text/plain", text: "42" });

    const errCell = doc.cells[2];
    expect(errCell.executionCount).toBe(2);
    expect(errCell.outputs).toHaveLength(1);
    const err = errCell.outputs[0];
    expect(err.kind).toBe("error");
    expect(err.name).toBe("ValueError");
    expect(err.text).toBe("Traceback (most recent call last):\nValueError: bad");

    const raw = doc.cells[3];
    expect(raw.cellType).toBe("raw");
    expect(raw.source).toBe("原始文本");
  });

  it("display_data 只有 text/html 时降级为文本输出；只有图片时优先图片", () => {
    const nb = {
      nbformat: 4,
      metadata: {},
      cells: [
        {
          cell_type: "code",
          source: "df",
          outputs: [
            { output_type: "execute_result", data: { "text/html": ["<table><tr><td>1</td></tr></table>"] } },
            {
              output_type: "display_data",
              data: { "text/plain": ["<Figure size 640x480>"], "image/jpeg": "/9j/4AAQ" }
            }
          ]
        }
      ]
    };
    const doc = parseNotebook(jsonBuf(nb), makeCtx("ipynb"));
    const outputs = doc.cells[0].outputs;
    expect(outputs).toHaveLength(2);
    expect(outputs[0]).toEqual({
      kind: "text",
      mime: "text/html",
      text: "<table><tr><td>1</td></tr></table>"
    });
    expect(outputs[1].kind).toBe("image");
    expect(outputs[1].mime).toBe("image/jpeg");
    expect(outputs[1].data).toBeInstanceOf(Uint8Array);
  });

  it("未知单元格类型按 raw 展示并告警 notebook.cell", () => {
    const warnings: string[] = [];
    const nb = {
      nbformat: 4,
      metadata: {},
      cells: [
        { cell_type: "unknown-type", source: "内容" },
        "not-an-object",
        { cell_type: "code", source: "x = 1", outputs: [{ output_type: "weird" }] }
      ]
    };
    const doc = parseNotebook(jsonBuf(nb), makeCtx("ipynb", warnings));
    expect(doc.cellCount).toBe(2);
    expect(doc.cells[0].cellType).toBe("raw");
    expect(doc.cells[0].source).toBe("内容");
    expect(doc.cells[1].outputs).toEqual([]);
    expect(warnings).toContain("notebook.cell");
    expect(warnings).toContain("notebook.output");
  });

  it("损坏输入抛 CORRUPT：空文件、非法 JSON、顶层非对象、cells 非数组", () => {
    const badInputs: ArrayBuffer[] = [
      toBuf(new Uint8Array(0)),
      textBuf("{ not valid json "),
      jsonBuf([1, 2, 3]),
      jsonBuf("just a string"),
      jsonBuf({ nbformat: 4, cells: "oops" }),
      jsonBuf({ nbformat: 4 })
    ];
    for (let i = 0; i < badInputs.length; i++) {
      let caught: unknown = null;
      try {
        parseNotebook(badInputs[i], makeCtx("ipynb"));
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(OpenLoomFileViewerError);
      expect((caught as OpenLoomFileViewerError).code).toBe("CORRUPT");
    }
  });

  it("单元格输出超过上限时截断并告警 notebook.limit（仅一次）", () => {
    const big = "x".repeat(MAX_CELL_OUTPUT_BYTES + 1024);
    const nb = {
      nbformat: 4,
      metadata: {},
      cells: [
        {
          cell_type: "code",
          execution_count: 1,
          source: "print('big')",
          outputs: [
            { output_type: "stream", name: "stdout", text: big },
            { output_type: "stream", name: "stdout", text: "second" }
          ]
        }
      ]
    };
    const warnings: string[] = [];
    const doc = parseNotebook(jsonBuf(nb), makeCtx("ipynb", warnings));
    const outputs = doc.cells[0].outputs;
    expect(warnings.filter(code => code === "notebook.limit")).toHaveLength(1);
    expect(outputs[0].text?.length).toBe(MAX_CELL_OUTPUT_BYTES);
    // 单元格预算已用尽，后续输出被截断为空
    expect(outputs[1].text).toBe("");
  });

  it("图片输出 base64 数据无效时忽略并告警 notebook.output", () => {
    const warnings: string[] = [];
    const nb = {
      nbformat: 4,
      metadata: {},
      cells: [
        {
          cell_type: "code",
          source: "img",
          outputs: [{ output_type: "display_data", data: { "image/png": "!!!!" }, metadata: {} }]
        }
      ]
    };
    const doc = parseNotebook(jsonBuf(nb), makeCtx("ipynb", warnings));
    expect(doc.cells[0].outputs).toEqual([]);
    expect(warnings).toContain("notebook.output");
  });
});
