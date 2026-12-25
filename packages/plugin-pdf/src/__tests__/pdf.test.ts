import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { OpenLoomFileViewerError, resolveLimits, type ParseContext } from "@open-loom.com/fileviewer-core";
import { detectPdf, parsePdf } from "../parse";
import type { PdfCommand, PdfDoc } from "../model";

function bufOf(input: string | Uint8Array): ArrayBuffer {
  const b = typeof input === "string" ? Buffer.from(input, "latin1") : Buffer.from(input);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

function streamObj(dict: string, data: string | Uint8Array, flate = false): Uint8Array {
  const raw = typeof data === "string" ? Buffer.from(data, "latin1") : Buffer.from(data);
  const body = flate ? deflateSync(raw) : raw;
  const parts = [dict.trim(), flate ? "/Filter /FlateDecode" : "", `/Length ${body.length}`].filter(Boolean).join(" ");
  return Buffer.concat([Buffer.from(`<< ${parts} >>\nstream\n`, "latin1"), body, Buffer.from("\nendstream", "latin1")]);
}

interface BuildOpts {
  noXref?: boolean;
  root?: string | null;
  trailerExtra?: string;
}

function buildPdf(entries: (string | Uint8Array)[], opts: BuildOpts = {}): ArrayBuffer {
  const parts: Buffer[] = [Buffer.from("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n", "latin1")];
  let len = parts[0].length;
  const offsets: number[] = [];
  entries.forEach((entry, i) => {
    offsets[i] = len;
    const head = Buffer.from(`${i + 1} 0 obj\n`, "latin1");
    const body = typeof entry === "string" ? Buffer.from(entry, "latin1") : Buffer.from(entry);
    const tail = Buffer.from("\nendobj\n", "latin1");
    parts.push(head, body, tail);
    len += head.length + body.length + tail.length;
  });
  const root = opts.root === undefined ? " /Root 1 0 R" : opts.root === null ? "" : ` /Root ${opts.root}`;
  if (opts.noXref) {
    if (root || opts.trailerExtra) {
      parts.push(Buffer.from(`trailer\n<< /Size ${entries.length + 1}${root}${opts.trailerExtra ?? ""} >>\n`, "latin1"));
    }
  } else {
    const xrefOffset = len;
    let xref = `xref\n0 ${entries.length + 1}\n0000000000 65535 f \n`;
    for (let i = 0; i < entries.length; i++) xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
    xref += `trailer\n<< /Size ${entries.length + 1}${root}${opts.trailerExtra ?? ""} >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
    parts.push(Buffer.from(xref, "latin1"));
  }
  const buf = Buffer.concat(parts);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

function makeCtx(): { ctx: ParseContext; warns: { code: string; message: string }[] } {
  const warns: { code: string; message: string }[] = [];
  const ctx: ParseContext = {
    limits: resolveLimits(),
    warn: (code, message) => warns.push({ code, message }),
    progress: () => {},
    isAborted: () => false,
    throwIfAborted: () => {}
  };
  return { ctx, warns };
}

function parse(pdf: ArrayBuffer): { doc: PdfDoc; warns: { code: string; message: string }[] } {
  const { ctx, warns } = makeCtx();
  const doc = parsePdf(pdf, ctx);
  return { doc, warns };
}

function expectError(fn: () => unknown, code: string): OpenLoomFileViewerError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(OpenLoomFileViewerError);
    expect((err as OpenLoomFileViewerError).code).toBe(code);
    return err as OpenLoomFileViewerError;
  }
  throw new Error("预期抛出错误但未抛出");
}

function cmdsOf<T extends PdfCommand["op"]>(doc: PdfDoc, page: number, op: T): Extract<PdfCommand, { op: T }>[] {
  return doc.pages[page].commands.filter((c): c is Extract<PdfCommand, { op: T }> => c.op === op);
}

describe("detectPdf", () => {
  it("魔数命中返回 100，扩展名兜底返回 1，不匹配返回 0", () => {
    expect(detectPdf(bufOf("%PDF-1.7\n"))).toBe(100);
    expect(detectPdf(bufOf("hello world"), { ext: "pdf" })).toBe(1);
    expect(detectPdf(bufOf("hello world"), { ext: "PDF" })).toBe(1);
    expect(detectPdf(bufOf("hello world"))).toBe(0);
    expect(detectPdf(bufOf("hello world"), { ext: "txt" })).toBe(0);
  });
});

describe("parsePdf 结构", () => {
  it("解析多页文档：继承 MediaBox / Resources、页旋转交换宽高、CropBox、Flate 内容流、Info 元数据", () => {
    const pdf = buildPdf(
      [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 200 300] /Resources << /Font << /F1 6 0 R >> >> >>",
        "<< /Type /Page /Parent 2 0 R /Contents 5 0 R /Rotate 90 >>",
        "<< /Type /Page /Parent 2 0 R /Contents 7 0 R /MediaBox [0 0 400 500] /CropBox [10 20 110 120] >>",
        streamObj("", "0 0 1 rg 10 20 30 40 re f", true),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
        streamObj("", "BT /F1 12 Tf 5 6 Td (Hi) Tj ET"),
        "<< /Title (OpenLoom Test) /Author (Tester) >>"
      ],
      { trailerExtra: " /Info 8 0 R" }
    );
    const { doc, warns } = parse(pdf);
    expect(warns).toEqual([]);
    expect(doc.format).toBe("pdf");
    expect(doc.version).toBe("1.7");
    expect(doc.pageCount).toBe(2);
    expect(doc.title).toBe("OpenLoom Test");
    expect(doc.author).toBe("Tester");

    const p0 = doc.pages[0];
    expect(p0.rotation).toBe(90);
    expect(p0.box).toEqual([0, 0, 200, 300]);
    expect(p0.width).toBe(300);
    expect(p0.height).toBe(200);
    const paints = cmdsOf(doc, 0, "paint");
    expect(paints).toHaveLength(1);
    expect(paints[0].fill).toBe("rgb(0,0,255)");
    expect(paints[0].stroke).toBeUndefined();
    expect(paints[0].path[0]).toEqual(["m", 10, 20]);
    expect(paints[0].path[paints[0].path.length - 1]).toEqual(["h"]);

    const p1 = doc.pages[1];
    expect(p1.rotation).toBe(0);
    expect(p1.box).toEqual([10, 20, 110, 120]);
    expect(p1.width).toBe(100);
    expect(p1.height).toBe(100);
    const texts = cmdsOf(doc, 1, "text");
    expect(texts).toHaveLength(1);
    expect(texts[0].glyphs.map(g => g.text).join("")).toBe("Hi");
    expect(texts[0].fontSize).toBe(12);
    expect(texts[0].matrix).toEqual([1, 0, 0, 1, 5, 6]);

    // 解析产物必须可结构化克隆（Worker → 主线程）
    expect(() => structuredClone(doc)).not.toThrow();
  });

  it("内容流为数组时按顺序拼接", () => {
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 100 100] >>",
      "<< /Type /Page /Parent 2 0 R /Contents [4 0 R 5 0 R] >>",
      streamObj("", "0 0 0 rg 1 1 5 5 re f", true),
      streamObj("", "1 0 0 rg 10 10 5 5 re f", true)
    ]);
    const { doc } = parse(pdf);
    const paints = cmdsOf(doc, 0, "paint");
    expect(paints.map(p => p.fill)).toEqual(["rgb(0,0,0)", "rgb(255,0,0)"]);
  });

  it("xref 损坏或缺失时通过扫描重建并告警 pdf.repair", () => {
    const pdf = buildPdf(
      [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 50 50] >>",
        "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>",
        streamObj("", "0 0 0 rg 0 0 10 10 re f")
      ],
      { noXref: true }
    );
    const { doc, warns } = parse(pdf);
    expect(doc.pageCount).toBe(1);
    expect(cmdsOf(doc, 0, "paint")).toHaveLength(1);
    expect(warns.some(w => w.code === "pdf.repair")).toBe(true);
  });

  it("空页与无 Contents 页输出空指令且不报错", () => {
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 80 60] >>",
      "<< /Type /Page /Parent 2 0 R >>"
    ]);
    const { doc, warns } = parse(pdf);
    expect(warns).toEqual([]);
    expect(doc.pages[0].commands).toEqual([]);
    expect(doc.pages[0].width).toBe(80);
    expect(doc.pages[0].height).toBe(60);
  });

  it("页面树循环引用被检测并去重告警", () => {
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [2 0 R 2 0 R 3 0 R] /Count 1 /MediaBox [0 0 100 100] >>",
      "<< /Type /Page /Parent 2 0 R >>"
    ]);
    const { doc, warns } = parse(pdf);
    expect(doc.pageCount).toBe(1);
    expect(warns.filter(w => w.code === "pdf.repair")).toHaveLength(1);
  });
});

describe("parsePdf 链接注释", () => {
  it("解析 Link 注释的 /A /URI 与老式 /URI，过滤非法协议并忽略非 URI 动作", () => {
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 300 400] >>",
      "<< /Type /Page /Parent 2 0 R /Annots [4 0 R 5 0 R 6 0 R 7 0 R 8 0 R 9 0 R] >>",
      "<< /Type /Annot /Subtype /Link /Rect [10 20 110 60] /A << /S /URI /URI (https://example.com/a) >> >>",
      "<< /Type /Annot /Subtype /Link /Rect [50 90 30 40] /A << /S /URI /URI (mailto:a@b.com) >> >>",
      "<< /Type /Annot /Subtype /Link /Rect [0 0 50 50] /A << /S /URI /URI (javascript:alert(1)) >> >>",
      "<< /Type /Annot /Subtype /Link /Rect [0 50 50 100] /A << /S /GoTo /D [3 0 R /Fit] >> >>",
      "<< /Type /Annot /Subtype /Link /Rect [60 10 160 30] /URI (http://legacy.example/x) >>",
      "<< /Type /Annot /Subtype /Text /Rect [0 0 10 10] /Contents (note) >>"
    ]);
    const { doc, warns } = parse(pdf);
    expect(warns).toEqual([]);
    expect(doc.pages[0].links).toEqual([
      { rect: [10, 20, 110, 60], url: "https://example.com/a" },
      { rect: [30, 40, 50, 90], url: "mailto:a@b.com" },
      { rect: [60, 10, 160, 30], url: "http://legacy.example/x" }
    ]);
    expect(() => structuredClone(doc)).not.toThrow();
  });

  it("无链接或注释损坏时页面省略 links 字段且不告警", () => {
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 100 100] >>",
      "<< /Type /Page /Parent 2 0 R /Annots [4 0 R 5 0 R] >>",
      "<< /Type /Annot /Subtype /Link /Rect [10 10] /A << /S /URI /URI (https://bad-rect.example/) >> >>",
      "<< /Type /Annot /Subtype /Link /Rect [0 0 20 20] /A << /S /URI /URI (data:text/html,x) >> >>"
    ]);
    const { doc, warns } = parse(pdf);
    expect(warns).toEqual([]);
    expect(doc.pages[0].links).toBeUndefined();
  });
});

describe("parsePdf 错误分支", () => {
  it("空数据 / 太短抛 CORRUPT", () => {
    expectError(() => parse(bufOf("")), "CORRUPT");
    expectError(() => parse(bufOf("%PDF-1")), "CORRUPT");
  });

  it("缺少 %PDF- 魔数抛 CORRUPT", () => {
    const err = expectError(() => parse(bufOf("this is not a pdf file at all")), "CORRUPT");
    expect(err.message).toContain("%PDF-");
  });

  it("缺少文档目录（Catalog）抛 CORRUPT", () => {
    const pdf = buildPdf(["<< /Type /Pages /Kids [] /Count 0 >>"], { noXref: true, root: null });
    expectError(() => parse(pdf), "CORRUPT");
  });

  it("加密文档抛 ENCRYPTED", () => {
    const pdf = buildPdf(
      [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 100 100] >>",
        "<< /Type /Page /Parent 2 0 R >>",
        "<< >>"
      ],
      { trailerExtra: " /Encrypt 4 0 R" }
    );
    expectError(() => parse(pdf), "ENCRYPTED");
  });

  it("单页内容流解码失败仅告警，页面保留", () => {
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 100 100] >>",
      "<< /Type /Page /Parent 2 0 R /Contents 5 0 R >>",
      "<< /Type /Page /Parent 2 0 R /Contents 6 0 R >>",
      streamObj("/Filter /FooDecode", "garbage"),
      streamObj("", "0 0 0 rg 0 0 5 5 re f")
    ]);
    const { doc, warns } = parse(pdf);
    expect(doc.pageCount).toBe(2);
    expect(doc.pages[0].commands).toEqual([]);
    expect(cmdsOf(doc, 1, "paint")).toHaveLength(1);
    expect(warns.some(w => w.code === "pdf.page_failed")).toBe(true);
  });
});

describe("parsePdf 内容流操作符", () => {
  it("路径：CTM 变换、贝塞尔、闭合、填充/描边/evenodd、虚线与线宽、灰度与 CMYK", () => {
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 400 400] /Resources << /ExtGState << /GS1 5 0 R >> >> >>",
      "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>",
      streamObj(
        "",
        [
          "q 1 0 0 1 10 20 cm 0.5 g 10 10 m 20 20 l 30 30 40 40 50 50 c h f Q",
          "q 0 1 0 0.5 RG 3 w [2 2] 0 d 0 0 m 5 5 l S Q",
          "0 0 0 rg 100 100 50 40 re 110 110 10 10 re f*",
          "0 0 100 100 re W n 0 0 0 rg 10 10 5 5 re f",
          "/GS1 gs 1 0 0 rg 0 0 5 5 re f",
          "q 0 1 0 0 k 0 0 6 6 re f Q"
        ].join("\n"),
        true
      ),
      "<< /Type /ExtGState /ca 0.5 /BM /Multiply >>"
    ]);
    const { doc } = parse(pdf);
    const paints = cmdsOf(doc, 0, "paint");
    expect(paints).toHaveLength(6);

    // 曲线路径经 CTM 平移后坐标
    const curve = paints[0];
    expect(curve.fill).toBe("rgb(128,128,128)");
    expect(curve.path[0]).toEqual(["m", 20, 30]);
    expect(curve.path[1]).toEqual(["l", 30, 40]);
    expect(curve.path[2]).toEqual(["c", 40, 50, 50, 60, 60, 70]);
    expect(curve.path[3]).toEqual(["h"]);

    // 描边：绿、线宽 3、虚线
    const stroke = paints[1];
    expect(stroke.fill).toBeUndefined();
    expect(stroke.stroke?.color).toBe("rgb(0,255,0)");
    expect(stroke.stroke?.width).toBe(3);
    expect(stroke.stroke?.dash).toEqual([2, 2]);
    expect(stroke.stroke?.phase).toBe(0);
    expect(stroke.path).toEqual([
      ["m", 0, 0],
      ["l", 5, 5]
    ]);

    // evenodd 双矩形
    const ring = paints[2];
    expect(ring.evenOdd).toBe(true);
    expect(ring.path.filter(p => p[0] === "h")).toHaveLength(2);
    expect(ring.path[0]).toEqual(["m", 100, 100]);

    // W n 裁剪 + 填充
    const clips = cmdsOf(doc, 0, "clip");
    expect(clips).toHaveLength(1);
    expect(clips[0].evenOdd).toBe(false);
    expect(paints[3].fill).toBe("rgb(0,0,0)");

    // ExtGState：ca + Multiply 混合
    const gsPaint = paints[4];
    expect(gsPaint.fill).toBe("rgba(255,0,0,0.5)");
    expect(gsPaint.blend).toBe("multiply");

    // CMYK：品红（仍继承 GS1 的 ca 0.5 与 Multiply，图形状态不会因 q/Q 回退到 GS 之前）
    expect(paints[5].fill).toBe("rgba(255,0,255,0.5)");
    expect(paints[5].blend).toBe("multiply");
  });

  it("文本：Tm / Td / TJ 字距 / 渲染模式 / 水平缩放 / 上标", () => {
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 400 400] /Resources << /Font << /F1 5 0 R >> >> >>",
      "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>",
      streamObj(
        "",
        [
          "BT /F1 10 Tf 1 0 0 rg 2 0 0 1 100 200 Tm (AB) Tj 0 0 Td [(C) -200 (D)] TJ ET",
          "BT /F1 12 Tf 2 Tr 0 1 0 RG 2 w 10 320 Td (XY) Tj ET",
          "BT /F1 10 Tf 150 Tz 5 Ts 0 400 Td (H) Tj ET"
        ].join("\n")
      ),
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
    ]);
    const { doc } = parse(pdf);
    const texts = cmdsOf(doc, 0, "text");
    expect(texts).toHaveLength(4);

    // 第一段：Tj 显示 AB，第二段：TJ 数组显示 C、D（每次文本显示操作生成独立命令）
    const first = texts[0];
    expect(first.matrix).toEqual([2, 0, 0, 1, 100, 200]);
    expect(first.color).toBe("rgb(255,0,0)");
    expect(first.glyphs.map(g => g.text)).toEqual(["A", "B"]);
    // Helvetica A 宽 667 → B 的推进量 = 0.667 × 10 = 6.67
    expect(first.glyphs[1].x).toBeCloseTo(6.67, 2);

    // TJ 数值 -200 在 10pt 字号下产生 +2 的水平位移
    const tj = texts[1];
    expect(tj.glyphs.map(g => g.text)).toEqual(["C", "D"]);
    expect(tj.glyphs[1].x - tj.glyphs[0].x).toBeCloseTo(0.722 * 10 + 2, 2);

    // 描边渲染模式沿用上一文本对象遗留的红色填充（颜色是图形状态，不随 ET 重置）
    const outlined = texts[2];
    expect(outlined.renderMode).toBe(2);
    expect(outlined.color).toBe("rgb(255,0,0)");
    expect(outlined.strokeColor).toBe("rgb(0,255,0)");
    expect(outlined.strokeWidth).toBe(2);
    expect(outlined.matrix).toEqual([1, 0, 0, 1, 10, 320]);

    const scaled = texts[3];
    expect(scaled.hScale).toBe(1.5);
    expect(scaled.rise).toBe(5);
    expect(scaled.matrix).toEqual([1, 0, 0, 1, 0, 400]);
  });

  it("缩放文本矩阵下 TD / T* 的平移按文本空间缩放", () => {
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 400 400] /Resources << /Font << /F1 5 0 R >> >> >>",
      "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>",
      streamObj("", "BT /F1 480 Tf 0.05 0 0 0.05 86 348 Tm (s) Tj 240 0 TD (u) Tj 500 TL T* (p) Tj ET"),
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
    ]);
    const { doc } = parse(pdf);
    const texts = cmdsOf(doc, 0, "text");
    expect(texts).toHaveLength(3);
    // TD 240 在 0.05 缩放后位移 12
    expect(texts[1].matrix[4]).toBeCloseTo(98, 2);
    expect(texts[1].matrix[5]).toBeCloseTo(348, 2);
    // T* 按 leading 500 在缩放后下移 25
    expect(texts[2].matrix[4]).toBeCloseTo(98, 2);
    expect(texts[2].matrix[5]).toBeCloseTo(323, 2);
  });

  it("不可见渲染模式（Tr 3/7）不产生文字绘制", () => {
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 100 100] /Resources << /Font << /F1 5 0 R >> >> >>",
      "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>",
      streamObj("", "BT /F1 10 Tf 3 Tr 0 0 Td (Hidden) Tj 7 Tr (Hidden2) Tj ET"),
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
    ]);
    const { doc } = parse(pdf);
    expect(cmdsOf(doc, 0, "text")).toHaveLength(0);
  });

  it("Type0 复合字体通过 ToUnicode（bfrange）还原中文", () => {
    const cmap = [
      "/CIDInit /ProcSet findresource begin",
      "12 dict begin",
      "begincmap",
      "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
      "/CMapName /Adobe-Identity-UCS def",
      "/CMapType 2 def",
      "1 begincodespacerange",
      "<0000> <FFFF>",
      "endcodespacerange",
      "1 beginbfrange",
      "<4E00> <9FFF> <4E00>",
      "endbfrange",
      "endcmap",
      "CMapName currentdict /CMap defineresource pop",
      "end",
      "end"
    ].join("\n");
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 400 400] /Resources << /Font << /T1 5 0 R >> >> >>",
      "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>",
      streamObj("", "BT /T1 12 Tf 50 700 Td <4E2D6587> Tj ET"),
      "<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 7 0 R >>",
      "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 1000 >>",
      streamObj("", cmap)
    ]);
    const { doc, warns } = parse(pdf);
    expect(warns.filter(w => w.code === "pdf.font")).toEqual([]);
    const texts = cmdsOf(doc, 0, "text");
    expect(texts).toHaveLength(1);
    expect(texts[0].glyphs.map(g => g.text)).toEqual(["中", "文"]);
    expect(texts[0].glyphs[0].x).toBe(0);
    expect(texts[0].glyphs[1].x).toBeCloseTo(12, 3);
  });

  it("缺失字体资源时告警 pdf.font 并跳过文字", () => {
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 100 100] >>",
      "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>",
      streamObj("", "BT /Missing 12 Tf 0 0 Td (Hi) Tj ET")
    ]);
    const { doc, warns } = parse(pdf);
    expect(cmdsOf(doc, 0, "text")).toHaveLength(0);
    expect(warns.some(w => w.code === "pdf.font")).toBe(true);
  });
});

describe("parsePdf 图像", () => {
  it("原始 RGB / 索引色 / SMask / JPEG 直通 / 重复引用共享资产 / 缺失 XObject 告警", () => {
    const jpegBytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 400 400] /Resources << /XObject << /Im1 5 0 R /Jp 6 0 R /Idx 7 0 R /Sm 8 0 R >> >> >>",
      "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>",
      streamObj(
        "",
        [
          "q 2 0 0 1 0 0 cm /Im1 Do Q",
          "q 2 0 0 1 0 10 cm /Im1 Do Q",
          "q 4 0 0 3 0 20 cm /Jp Do Q",
          "q 2 0 0 1 0 30 cm /Idx Do Q",
          "q 2 0 0 1 0 40 cm /Sm Do Q",
          "/Missing Do"
        ].join("\n")
      ),
      streamObj(
        "/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8",
        Uint8Array.from([255, 0, 0, 0, 255, 0])
      ),
      streamObj(
        "/Type /XObject /Subtype /Image /Width 4 /Height 3 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode",
        jpegBytes
      ),
      streamObj(
        "/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace [/Indexed /DeviceRGB 1 <FF00000000FF>] /BitsPerComponent 8",
        Uint8Array.from([0, 1])
      ),
      streamObj(
        "/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask 9 0 R",
        Uint8Array.from([10, 20, 30, 40, 50, 60])
      ),
      // 9: SMask（灰度 2×1）
      streamObj("/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8", Uint8Array.from([128, 255]))
    ]);
    const { doc, warns } = parse(pdf);
    const images = cmdsOf(doc, 0, "image");
    expect(images).toHaveLength(5);
    expect(images[0].asset).toBe(images[1].asset);
    expect(images[0].matrix).toEqual([2, 0, 0, 1, 0, 0]);
    expect(images[1].matrix).toEqual([2, 0, 0, 1, 0, 10]);
    expect(images[2].matrix).toEqual([4, 0, 0, 3, 0, 20]);

    const ids = Object.keys(doc.images);
    expect(ids).toHaveLength(4);
    const raw = doc.images[images[0].asset];
    expect(raw.kind).toBe("raw");
    if (raw.kind === "raw") {
      expect([raw.width, raw.height]).toEqual([2, 1]);
      expect(Array.from(raw.rgba)).toEqual([255, 0, 0, 255, 0, 255, 0, 255]);
    }

    const jpeg = doc.images[images[2].asset];
    expect(jpeg.kind).toBe("jpeg");
    if (jpeg.kind === "jpeg") {
      expect(Array.from(jpeg.data)).toEqual(Array.from(jpegBytes));
      expect([jpeg.width, jpeg.height]).toEqual([4, 3]);
    }

    const indexed = doc.images[images[3].asset];
    expect(indexed.kind).toBe("raw");
    if (indexed.kind === "raw") {
      expect(Array.from(indexed.rgba)).toEqual([255, 0, 0, 255, 0, 0, 255, 255]);
    }

    const masked = doc.images[images[4].asset];
    expect(masked.kind).toBe("raw");
    if (masked.kind === "raw") {
      expect(Array.from(masked.rgba)).toEqual([10, 20, 30, 128, 40, 50, 60, 255]);
    }

    expect(warns.some(w => w.code === "pdf.xobject")).toBe(true);
  });

  it("JPEG 带 SMask 时资产附带软蒙版", () => {
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 100 100] /Resources << /XObject << /Jp 5 0 R >> >> >>",
      "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>",
      streamObj("", "q 4 0 0 3 0 0 cm /Jp Do Q"),
      streamObj(
        "/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /SMask 6 0 R",
        Uint8Array.from([0xff, 0xd8, 0xff, 0xd9])
      ),
      streamObj("/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8", Uint8Array.from([64, 200]))
    ]);
    const { doc } = parse(pdf);
    const image = cmdsOf(doc, 0, "image")[0];
    const asset = doc.images[image.asset];
    expect(asset.kind).toBe("jpeg");
    if (asset.kind === "jpeg") {
      expect(Array.from(asset.smask ?? [])).toEqual([64, 200]);
    }
  });

  it("内联图像 BI / ID / EI 解析为图像资产", () => {
    const content = Buffer.concat([
      Buffer.from("q 2 0 0 1 0 0 cm BI /W 2 /H 1 /CS /DeviceGray /BPC 8 ID ", "latin1"),
      Buffer.from([0x80, 0xff]),
      Buffer.from(" EI Q", "latin1")
    ]);
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 100 100] >>",
      "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>",
      streamObj("", content)
    ]);
    const { doc } = parse(pdf);
    const images = cmdsOf(doc, 0, "image");
    expect(images).toHaveLength(1);
    expect(images[0].matrix).toEqual([2, 0, 0, 1, 0, 0]);
    const asset = doc.images[images[0].asset];
    expect(asset.kind).toBe("raw");
    if (asset.kind === "raw") {
      expect(Array.from(asset.rgba)).toEqual([128, 128, 128, 255, 255, 255, 255, 255]);
    }
  });
});

describe("parsePdf 渐变与表单", () => {
  it("轴向渐变（Pattern 带 Matrix）、径向渐变（sh 操作符）", () => {
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 200 200] /Resources << /Pattern << /P1 6 0 R >> /Shading << /S2 7 0 R >> >> >>",
      "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>",
      streamObj("", "/Pattern cs /P1 scn 0 0 100 50 re f\nq 0 0 50 50 re W n /S2 sh Q"),
      "<< /FunctionType 2 /Domain [0 1] /C0 [0 0 0] /C1 [1 1 1] /N 1 >>",
      "<< /Type /Pattern /PatternType 2 /Shading 8 0 R /Matrix [1 0 0 1 10 20] >>",
      "<< /ShadingType 3 /ColorSpace /DeviceRGB /Coords [0 0 0 0 0 50] /Function 5 0 R /Extend [true true] >>",
      "<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 100 0] /Function 5 0 R /Extend [true true] >>"
    ]);
    const { doc, warns } = parse(pdf);
    expect(warns).toEqual([]);

    const fills = cmdsOf(doc, 0, "fillShading");
    expect(fills).toHaveLength(1);
    expect(fills[0].shading.kind).toBe("axial");
    if (fills[0].shading.kind === "axial") {
      expect(fills[0].shading.x0).toBe(0);
      expect(fills[0].shading.y0).toBe(0);
      expect(fills[0].shading.x1).toBe(100);
      expect(fills[0].shading.y1).toBe(0);
    }
    expect(fills[0].matrix).toEqual([1, 0, 0, 1, 10, 20]);
    const stops = fills[0].shading.stops;
    expect(stops[0].pos).toBe(0);
    expect(stops[0].color).toBe("rgb(0,0,0)");
    expect(stops[stops.length - 1].pos).toBe(1);
    expect(stops[stops.length - 1].color).toBe("rgb(255,255,255)");

    const clips = cmdsOf(doc, 0, "clip");
    expect(clips).toHaveLength(1);
    const shadings = cmdsOf(doc, 0, "shading");
    expect(shadings).toHaveLength(1);
    expect(shadings[0].shading.kind).toBe("radial");
    if (shadings[0].shading.kind === "radial") {
      expect(shadings[0].shading.r1).toBe(50);
    }
    expect(shadings[0].matrix).toEqual([1, 0, 0, 1, 0, 0]);
  });

  it("Form XObject：矩阵合成、BBox 裁剪、自身资源隔离、save/restore 平衡", () => {
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 300 300] /Resources << /XObject << /Fm 4 0 R >> >> >>",
      "<< /Type /Page /Parent 2 0 R /Contents 5 0 R >>",
      streamObj(
        "/Type /XObject /Subtype /Form /BBox [0 0 100 50] /Matrix [2 0 0 2 5 5] /Resources << /Font << /F1 6 0 R >> >>",
        "0 1 0 rg 0 0 10 10 re f BT /F1 10 Tf (FM) Tj ET"
      ),
      streamObj("", "q 1 0 0 1 100 100 cm /Fm Do Q"),
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
    ]);
    const { doc } = parse(pdf);
    const cmds = doc.pages[0].commands;
    const saveCount = cmds.filter(c => c.op === "save").length;
    const restoreCount = cmds.filter(c => c.op === "restore").length;
    expect(saveCount).toBe(2);
    expect(restoreCount).toBe(2);

    const clips = cmdsOf(doc, 0, "clip");
    expect(clips).toHaveLength(1);
    // BBox 经表单矩阵与外层 CTM 合成：(0,0)→(105,105)，(100,50)→(205,155)
    expect(clips[0].path[0]).toEqual(["m", 105, 105]);

    const paints = cmdsOf(doc, 0, "paint");
    expect(paints).toHaveLength(1);
    expect(paints[0].fill).toBe("rgb(0,255,0)");
    const xs = paints[0].path.flatMap(p => (p[0] === "m" || p[0] === "l" ? [p[1], p[2]] : []));
    expect(Math.min(...xs)).toBe(105);
    expect(Math.max(...xs)).toBe(125);

    const texts = cmdsOf(doc, 0, "text");
    expect(texts).toHaveLength(1);
    expect(texts[0].matrix).toEqual([2, 0, 0,2, 105, 105]);
    expect(texts[0].glyphs.map(g => g.text)).toEqual(["F", "M"]);
  });
});
