import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, OpenLoomFileViewerError, type ParseContext } from "@open-loom.com/fileviewer-core";
import { detectCsv, parseCsv } from "../csv/parse";
import { MAX_SHEET_ROWS } from "../model";
import { detectSheet, parseWorkbook } from "../parse";
import { sheetPlugin } from "../index";

function createCtx(warnings: string[] = []): ParseContext {
  return {
    limits: DEFAULT_LIMITS,
    warn: code => warnings.push(code),
    progress: () => {},
    isAborted: () => false,
    throwIfAborted: () => {}
  };
}

function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  const out = new ArrayBuffer(u8.byteLength);
  new Uint8Array(out).set(u8);
  return out;
}

function textBuf(text: string): ArrayBuffer {
  return toArrayBuffer(new TextEncoder().encode(text));
}

describe("CSV 识别", () => {
  it("仅对 csv 扩展名且文本内容返回 60，其它扩展名或二进制返回 0", () => {
    expect(detectCsv(textBuf("a,b\n1,2"), { ext: "csv" })).toBe(60);
    expect(detectCsv(textBuf("a,b\n1,2"), { ext: "CSV" })).toBe(60);
    expect(detectCsv(textBuf("a,b\n1,2"), { ext: "txt" })).toBe(0);
    expect(detectCsv(textBuf("a,b\n1,2"), {})).toBe(0);
    expect(detectCsv(textBuf("a,b\n1,2"))).toBe(0);
    expect(detectCsv(toArrayBuffer(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01])), { ext: "csv" })).toBe(0);
  });

  it("detectSheet 委托 CSV 识别，插件 formats 包含 csv 且注册了逗号分隔内容", () => {
    expect(detectSheet(textBuf("a,b\n1,2"), { ext: "csv" })).toBe(60);
    expect(detectSheet(textBuf("a,b\n1,2"), { ext: "txt" })).toBe(0);
    expect(sheetPlugin.formats).toContain("csv");
    expect(sheetPlugin.detect?.(textBuf("a,b\n1,2"), { ext: "csv" })).toBe(60);
  });
});

describe("CSV 解析", () => {
  it("解析基础表格：数值识别、保留前导零文本、跳过空单元格并计算范围", () => {
    const buf = textBuf("name,age,code,score\nAlice,30,001,95.5\nBob,-2,0,1e3\n");
    const doc = parseWorkbook(buf, createCtx());
    expect(doc.format).toBe("csv");
    expect(doc.sheets).toHaveLength(1);
    const sheet = doc.sheets[0];
    expect(sheet.name).toBe("Sheet1");
    expect(sheet.maxRow).toBe(2);
    expect(sheet.maxCol).toBe(3);
    expect(sheet.rows[0][0]).toMatchObject({ v: "name", type: "s" });
    expect(sheet.rows[1][0]).toMatchObject({ v: "Alice", type: "s" });
    expect(sheet.rows[1][1]).toMatchObject({ v: "30", type: "n", raw: 30 });
    expect(sheet.rows[1][2]).toMatchObject({ v: "001", type: "s" });
    expect(sheet.rows[1][3]).toMatchObject({ v: "95.5", type: "n", raw: 95.5 });
    expect(sheet.rows[2][1]).toMatchObject({ v: "-2", type: "n", raw: -2 });
    expect(sheet.rows[2][2]).toMatchObject({ v: "0", type: "n", raw: 0 });
    expect(sheet.rows[2][3]).toMatchObject({ v: "1e3", type: "n", raw: 1000 });
    expect(sheet.rows[1][4]).toBeUndefined();
    expect(sheet.defaultColWidthPx).toBe(64);
    expect(sheet.defaultRowHeightPx).toBe(20);
    expect(sheet.colWidths).toBeDefined();
    expect(sheet.colWidths![0]).toBeGreaterThanOrEqual(64);
  });

  it("支持引号字段：字段内分隔符、换行、双引号转义与空字段", () => {
    const text = 'id,desc,note\n1,"hello, world","line1\nline2"\n2,"say ""hi""",,\n3,plain,\n';
    const sheet = parseCsv(textBuf(text), createCtx()).sheets[0];
    expect(sheet.rows[1][1].v).toBe("hello, world");
    expect(sheet.rows[1][2].v).toBe("line1\nline2");
    expect(sheet.rows[2][1].v).toBe('say "hi"');
    // 第三列为空串被跳过
    expect(sheet.rows[2][2]).toBeUndefined();
    expect(sheet.rows[3][0].v).toBe("3");
    expect(sheet.rows[3][1].v).toBe("plain");
    expect(sheet.rows[3][2]).toBeUndefined();
    expect(sheet.maxRow).toBe(3);
  });

  it("未闭合引号容错解析并上报 csv.quote 告警", () => {
    const warnings: string[] = [];
    const sheet = parseCsv(textBuf('a,b\n1,"unterminated'), createCtx(warnings)).sheets[0];
    expect(warnings).toEqual(["csv.quote"]);
    expect(sheet.rows[1][0].v).toBe("1");
    expect(sheet.rows[1][1].v).toBe("unterminated");
  });

  it("自动识别制表符、分号与竖线分隔", () => {
    expect(parseCsv(textBuf("a\tb\tc\n1\t2\t3"), createCtx()).sheets[0].rows[1][2].v).toBe("3");
    const semi = parseCsv(textBuf("name;city\nTom;Paris;extra"), createCtx()).sheets[0];
    expect(semi.rows[1][1].v).toBe("Paris");
    expect(semi.rows[1][2].v).toBe("extra");
    const pipe = parseCsv(textBuf("a|b\n1|2"), createCtx()).sheets[0];
    expect(pipe.rows[0][1].v).toBe("b");
    expect(pipe.rows[1][1].v).toBe("2");
    // 引号内的分隔符不参与计数
    const quoted = parseCsv(textBuf('a;b\n"x;y;z";2'), createCtx()).sheets[0];
    expect(quoted.rows[1][0].v).toBe("x;y;z");
    expect(quoted.rows[1][1].v).toBe("2");
  });

  it("支持 UTF-8 BOM、UTF-16LE 与 GBK 编码", () => {
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("名称,数量\n苹果,3\n")]);
    const bomDoc = parseWorkbook(toArrayBuffer(bom), createCtx());
    expect(bomDoc.sheets[0].rows[0][0].v).toBe("名称");
    expect(bomDoc.sheets[0].rows[1][1].raw).toBe(3);

    const utf16 = [0xff, 0xfe];
    const plain = "a,b\nhi,2";
    for (let i = 0; i < plain.length; i++) {
      utf16.push(plain.charCodeAt(i) & 0xff, plain.charCodeAt(i) >> 8);
    }
    const utf16Doc = parseWorkbook(toArrayBuffer(Uint8Array.from(utf16)), createCtx());
    expect(utf16Doc.sheets[0].rows[1][0].v).toBe("hi");
    expect(utf16Doc.sheets[0].rows[1][1].raw).toBe(2);

    // GBK "中文,1"：\xd6\xd0\xce\xc4 为中文
    const gbk = Uint8Array.from([0xd6, 0xd0, 0xce, 0xc4, 0x2c, 0x31, 0x0a, 0x61, 0x2c, 0x32]);
    const gbkDoc = parseWorkbook(toArrayBuffer(gbk), createCtx());
    expect(gbkDoc.sheets[0].rows[0][0].v).toBe("中文");
    expect(gbkDoc.sheets[0].rows[0][1].raw).toBe(1);
    expect(gbkDoc.sheets[0].rows[1][0].v).toBe("a");
  });

  it("列宽按内容估算并在 64~360 像素之间夹取", () => {
    const shortLen = parseCsv(textBuf("ab\n"), createCtx()).sheets[0].colWidths![0];
    expect(shortLen).toBe(64);
    const long = "x".repeat(200);
    const longLen = parseCsv(textBuf(`${long}\n`), createCtx()).sheets[0].colWidths![0];
    expect(longLen).toBe(360);
    const cjk = "中文内容";
    const cjkLen = parseCsv(textBuf(`${cjk}\n`), createCtx()).sheets[0].colWidths![0];
    // 4 个汉字：13×4 + 14 = 66
    expect(cjkLen).toBe(66);
  });

  it("空输入解析为空白工作簿", () => {
    const doc = parseCsv(new ArrayBuffer(0), createCtx());
    expect(doc.format).toBe("csv");
    expect(doc.sheets[0].rows).toEqual({});
    expect(doc.sheets[0].maxRow).toBe(0);
    expect(doc.sheets[0].maxCol).toBe(0);
  });

  it("非文本二进制输入抛出 UNSUPPORTED_FORMAT", () => {
    const bin = toArrayBuffer(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]));
    expect(() => parseWorkbook(bin, createCtx())).toThrowError(OpenLoomFileViewerError);
    try {
      parseWorkbook(bin, createCtx());
      throw new Error("should fail");
    } catch (err) {
      expect((err as OpenLoomFileViewerError).code).toBe("UNSUPPORTED_FORMAT");
    }
    expect(() => parseCsv(bin, createCtx())).toThrowError(OpenLoomFileViewerError);
  });

  it("超过预览行数上限时只物化前 200000 行，并保留完整 maxRow/maxCol 计数", () => {
    const text = "a,b\n1,2\n" + "\n".repeat(MAX_SHEET_ROWS) + "late,9,extra\n";
    const sheet = parseCsv(textBuf(text), createCtx()).sheets[0];
    expect(sheet.rows[0][0].v).toBe("a");
    expect(sheet.rows[1][1]).toMatchObject({ v: "2", type: "n", raw: 2 });
    expect(sheet.maxRow).toBe(MAX_SHEET_ROWS + 2);
    expect(sheet.maxCol).toBe(2);
    expect(sheet.rows[MAX_SHEET_ROWS - 1]).toBeUndefined();
    expect(sheet.rows[MAX_SHEET_ROWS + 2]).toBeUndefined();
  });

  it("解析过程响应取消信号", () => {
    const ctx: ParseContext = {
      ...createCtx(),
      throwIfAborted: () => {
        throw new OpenLoomFileViewerError("ABORTED", "已取消");
      }
    };
    expect(() => parseCsv(textBuf("a,b\n1,2"), ctx)).toThrowError(OpenLoomFileViewerError);
  });
});
