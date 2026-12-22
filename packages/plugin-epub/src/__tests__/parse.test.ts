import { describe, expect, it } from "vitest";
import { OpenLoomFileViewerError, resolveLimits, type ParseContext } from "@open-loom.com/fileviewer-core";
import { buildZip } from "../../../../test-utils/zip-builder";
import type { EpubElementNode, EpubImageNode, EpubNode } from "../model";
import { PLUGIN_FORMATS, detectEpub, parseEpub } from "../parse";

function toBuf(u8: Uint8Array): ArrayBuffer {
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

function makeCtx(format?: string, warnings: string[] = []): ParseContext {
  return {
    format,
    limits: resolveLimits(),
    warn: (code: string) => {
      warnings.push(code);
    },
    progress: () => {},
    isAborted: () => false,
    throwIfAborted: () => {}
  };
}

function expectErrorCode(fn: () => unknown, code: string): void {
  let caught: unknown = null;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(OpenLoomFileViewerError);
  expect((caught as OpenLoomFileViewerError).code).toBe(code);
}

/** 最小 PNG 字节（签名 + IHDR 片段，测试只需非空字节） */
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52
]);

const CONTAINER_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">',
  "  <rootfiles>",
  '    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>',
  "  </rootfiles>",
  "</container>"
].join("\n");

const CONTENT_OPF = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">',
  '  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">',
  '    <dc:identifier id="bookid">urn:uuid:demo-1234</dc:identifier>',
  "    <dc:title>示例电子书</dc:title>",
  "    <dc:creator>测试作者</dc:creator>",
  "    <dc:language>zh-CN</dc:language>",
  "  </metadata>",
  "  <manifest>",
  '    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
  '    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>',
  '    <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>',
  '    <item id="img1" href="img.png" media-type="image/png"/>',
  "  </manifest>",
  "  <spine>",
  '    <itemref idref="ch1"/>',
  '    <itemref idref="ch2"/>',
  "  </spine>",
  "</package>"
].join("\n");

const NAV_XHTML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">',
  "  <head><title>目录</title></head>",
  "  <body>",
  '    <nav epub:type="toc">',
  "      <ol>",
  '        <li><a href="ch1.xhtml">目录里的第一章</a></li>',
  '        <li><a href="ch2.xhtml">目录里的第二章</a></li>',
  "      </ol>",
  "    </nav>",
  "  </body>",
  "</html>"
].join("\n");

const CH1_XHTML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<!DOCTYPE html>",
  '<html xmlns="http://www.w3.org/1999/xhtml">',
  "  <head><title>第一章</title><style>p { color: red; }</style></head>",
  "  <body>",
  "    <section>",
  "      <h1>第一章 起始</h1>",
  '      <p>这是<strong>第一段</strong>，带有<a href="https://example.com/page">外部链接</a>的正文。</p>',
  "      <div>",
  "        <p>嵌套的段落 <em>强调</em> 文本</p>",
  '        <img src="img.png" alt="示例图片"/>',
  '        <img src="https://example.com/remote.png" alt="外链图片"/>',
  '        <img src="https://example.com/remote2.png" alt="外链图片2"/>',
  "      </div>",
  "      <script>window.__evil = 1;</script>",
  "      <style>.x { display: none; }</style>",
  "      <p>结尾文字</p>",
  "    </section>",
  "  </body>",
  "</html>"
].join("\n");

const CH2_XHTML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<html xmlns="http://www.w3.org/1999/xhtml">',
  "  <body>",
  "    <h2>第二章 继续</h2>",
  "    <p>第二章正文内容。</p>",
  "    <ul><li>条目一</li><li>条目二</li></ul>",
  "    <pre>  code line 1\n  code line 2</pre>",
  "  </body>",
  "</html>"
].join("\n");

function buildEpub(overrides: Record<string, string | Uint8Array | null> = {}): Uint8Array {
  const files: Record<string, string | Uint8Array> = {
    mimetype: "application/epub+zip",
    "META-INF/container.xml": CONTAINER_XML,
    "OEBPS/content.opf": CONTENT_OPF,
    "OEBPS/nav.xhtml": NAV_XHTML,
    "OEBPS/ch1.xhtml": CH1_XHTML,
    "OEBPS/ch2.xhtml": CH2_XHTML,
    "OEBPS/img.png": PNG_BYTES
  };
  for (const key of Object.keys(overrides)) {
    const value = overrides[key];
    if (value === null) delete files[key];
    else files[key] = value;
  }
  return buildZip(files);
}

function collectText(nodes: EpubNode[]): string {
  let out = "";
  for (const n of nodes) {
    if (n.type === "text") out += n.text;
    else if (n.type === "element") out += collectText(n.children);
  }
  return out;
}

function findAllElements(nodes: EpubNode[], tag: string): EpubElementNode[] {
  const out: EpubElementNode[] = [];
  const walk = (list: EpubNode[]): void => {
    for (const n of list) {
      if (n.type === "element") {
        if (n.tag === tag) out.push(n);
        walk(n.children);
      }
    }
  };
  walk(nodes);
  return out;
}

function collectTags(nodes: EpubNode[]): string[] {
  const out: string[] = [];
  for (const n of nodes) {
    if (n.type === "element") {
      out.push(n.tag);
      out.push(...collectTags(n.children));
    }
  }
  return out;
}

function findImages(nodes: EpubNode[]): EpubImageNode[] {
  const out: EpubImageNode[] = [];
  const walk = (list: EpubNode[]): void => {
    for (const n of list) {
      if (n.type === "image") out.push(n);
      else if (n.type === "element") walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

describe("epub 插件解析", () => {
  it("PLUGIN_FORMATS 为 epub", () => {
    expect(PLUGIN_FORMATS).toEqual(["epub"]);
  });

  it("detect：ZIP + EPUB 结构返回 100，扩展名兜底返回 1，无关输入返回 0", () => {
    const sample = toBuf(buildEpub());
    expect(detectEpub(sample, { ext: "epub" })).toBe(100);
    expect(detectEpub(sample)).toBe(100);

    // 缺少 mimetype，但同时有 META-INF/container.xml 与 .opf → 100
    const noMimetype = toBuf(buildEpub({ mimetype: null }));
    expect(detectEpub(noMimetype)).toBe(100);

    // 仅 mimetype 条目声明 application/epub+zip → 100
    const onlyMimetype = toBuf(buildZip({ mimetype: "application/epub+zip", "a.txt": "hi" }));
    expect(detectEpub(onlyMimetype, { ext: "zip" })).toBe(100);

    // 普通 ZIP 无 EPUB 特征 → 0
    const plainZip = toBuf(buildZip({ "a.txt": "hello" }));
    expect(detectEpub(plainZip, { ext: "zip" })).toBe(0);

    // 扩展名兜底 → 1（大小写不敏感）
    expect(detectEpub(toBuf(new Uint8Array([1, 2, 3, 4])), { ext: "EPUB" })).toBe(1);
    // 无关内容与空输入 → 0 且不抛错
    expect(detectEpub(toBuf(new Uint8Array([1, 2, 3, 4])), { ext: "bin" })).toBe(0);
    expect(detectEpub(toBuf(new Uint8Array(0)))).toBe(0);
  });

  it("解析元数据、章节节点树与内嵌图片资源", () => {
    const warnings: string[] = [];
    const doc = parseEpub(toBuf(buildEpub()), makeCtx("epub", warnings));

    expect(doc.format).toBe("epub");
    expect(doc.title).toBe("示例电子书");
    expect(doc.author).toBe("测试作者");
    expect(doc.language).toBe("zh-CN");
    expect(doc.identifier).toBe("urn:uuid:demo-1234");

    expect(doc.chapters).toHaveLength(2);
    expect(doc.chapters[0].id).toBe("ch1");
    expect(doc.chapters[0].title).toBe("第一章 起始");
    expect(doc.chapters[1].id).toBe("ch2");
    expect(doc.chapters[1].title).toBe("第二章 继续");

    // 第一章节点树
    const ch1 = doc.chapters[0].nodes;
    expect(ch1).toHaveLength(1);
    const first = ch1[0];
    expect(first.type).toBe("element");
    if (first.type !== "element") throw new Error("章节顶层应为 section 元素");
    expect(first.tag).toBe("section");

    const h1s = findAllElements(ch1, "h1");
    expect(h1s).toHaveLength(1);
    expect(collectText(h1s[0].children)).toBe("第一章 起始");

    const strongs = findAllElements(ch1, "strong");
    expect(strongs).toHaveLength(1);
    expect(collectText(strongs[0].children)).toBe("第一段");

    const links = findAllElements(ch1, "a");
    expect(links).toHaveLength(1);
    expect(links[0].attrs).toEqual({ href: "https://example.com/page" });
    expect(collectText(links[0].children)).toBe("外部链接");

    const paragraphs = findAllElements(ch1, "p").map(p => collectText(p.children));
    expect(paragraphs).toContain("这是第一段，带有外部链接的正文。");
    expect(paragraphs).toContain("嵌套的段落 强调 文本");
    expect(paragraphs).toContain("结尾文字");

    // 白名单过滤：script / style / head 整棵不保留
    const allText = collectText(ch1);
    expect(allText).not.toContain("window.__evil");
    expect(allText).not.toContain("color: red");
    expect(allText).not.toContain("display: none");
    const tags = collectTags(ch1);
    expect(tags).not.toContain("script");
    expect(tags).not.toContain("style");
    expect(tags).not.toContain("head");
    expect(tags).not.toContain("html");
    expect(tags).not.toContain("body");
    // 属性仅保留安全属性：a 仅 href，无 on* / style / class
    expect(Object.keys(links[0].attrs ?? {})).toEqual(["href"]);

    // 图片节点与资源
    const images = findImages(ch1);
    expect(images).toHaveLength(1);
    expect(images[0].resourceId).toBe("OEBPS/img.png");
    expect(images[0].alt).toBe("示例图片");
    expect(doc.resources["OEBPS/img.png"]).toBeTruthy();
    expect(doc.resources["OEBPS/img.png"].mime).toBe("image/png");
    expect(Array.from(doc.resources["OEBPS/img.png"].data!)).toEqual(Array.from(PNG_BYTES));

    // 两张外链图片被忽略，且 epub.image 只告警一次
    expect(warnings).toEqual(["epub.image"]);

    // 第二章：标题、段落、列表、pre 保留空白
    const ch2 = doc.chapters[1].nodes;
    const ch2Texts = findAllElements(ch2, "p").map(p => collectText(p.children));
    expect(ch2Texts).toContain("第二章正文内容。");
    const items = findAllElements(ch2, "li").map(li => collectText(li.children));
    expect(items).toEqual(["条目一", "条目二"]);
    const pres = findAllElements(ch2, "pre");
    expect(pres).toHaveLength(1);
    expect(collectText(pres[0].children).replace(/\r\n/g, "\n")).toBe("  code line 1\n  code line 2");
  });

  it("缺少 META-INF/container.xml 抛 CORRUPT", () => {
    expectErrorCode(
      () => parseEpub(toBuf(buildEpub({ "META-INF/container.xml": null })), makeCtx("epub")),
      "CORRUPT"
    );
  });

  it("非 ZIP / 损坏 ZIP 抛 CORRUPT", () => {
    expectErrorCode(() => parseEpub(toBuf(new Uint8Array([1, 2, 3, 4])), makeCtx("epub")), "CORRUPT");
    // 以 ZIP 魔数开头但不完整的数据
    const fakeZip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0, 0, 0]);
    expectErrorCode(() => parseEpub(toBuf(fakeZip), makeCtx("epub")), "CORRUPT");
    // 截断的合法 ZIP
    const sample = buildEpub();
    const truncated = sample.slice(0, Math.max(32, Math.floor(sample.length / 2)));
    expectErrorCode(() => parseEpub(toBuf(truncated), makeCtx("epub")), "CORRUPT");
  });

  it("章节 XHTML 解析失败时降级为纯文本段落并告警 epub.parse，标题回退到导航目录", () => {
    const broken = buildEpub({
      "OEBPS/ch2.xhtml": "<html><body><p>坏掉的<b>章节正文</body></html>"
    });
    const warnings: string[] = [];
    const doc = parseEpub(toBuf(broken), makeCtx("epub", warnings));
    expect(warnings).toContain("epub.parse");
    expect(doc.chapters).toHaveLength(2);
    // 第二章无 h1-h3，标题取 nav 目录映射
    expect(doc.chapters[1].title).toBe("目录里的第二章");
    const text = collectText(doc.chapters[1].nodes);
    expect(text).toContain("坏掉的");
    expect(text).toContain("章节正文");
  });

  it("章节内容超过文本长度上限时截断并告警 epub.limit", () => {
    // 用高熵伪随机字符填充，避免触发 ZIP 压缩比限额（maxZipRatio）而走不到章节截断逻辑
    const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    const blocks: string[] = [];
    let seed = 987654321;
    let remaining = 2 * 1024 * 1024 + 100;
    while (remaining > 0) {
      const size = Math.min(4096, remaining);
      let block = "";
      for (let i = 0; i < size; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        block += alphabet.charAt((seed >>> 16) % alphabet.length);
      }
      blocks.push(block);
      remaining -= size;
    }
    const big = blocks.join("");
    const huge = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>',
      big,
      "</p></body></html>"
    ].join("");
    const warnings: string[] = [];
    const doc = parseEpub(toBuf(buildEpub({ "OEBPS/ch1.xhtml": huge })), makeCtx("epub", warnings));
    expect(warnings).toContain("epub.limit");
    const total = collectText(doc.chapters[0].nodes).length;
    expect(total).toBeGreaterThan(0);
    expect(total).toBeLessThanOrEqual(2 * 1024 * 1024);
  });
});
