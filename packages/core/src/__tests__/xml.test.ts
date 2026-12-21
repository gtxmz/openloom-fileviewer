import { describe, expect, it } from "vitest";
import { decodeText, decodeXmlEntities, parseXml } from "../io/xml";
import { OpenLoomFileViewerError } from "../errors";

describe("XML 解析器", () => {
  it("解析元素、属性与文本", () => {
    const root = parseXml(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document xmlns:w="http://x"><w:body><w:p><w:r><w:t xml:space="preserve"> Hello </w:t></w:r></w:p></w:body></w:document>'
    );
    expect(root.name).toBe("w:document");
    expect(root.local).toBe("document");
    expect(root.prefix).toBe("w");
    expect(root.attr("xmlns:w")).toBe("http://x");
    const p = root.path("body", "p");
    expect(p).toBeDefined();
    const t = p!.path("r", "t");
    expect(t?.text).toBe(" Hello ");
    expect(t?.attr("xml:space")).toBe("preserve");
    expect(t?.attrLocal("space")).toBe("preserve");
  });

  it("解码实体（命名实体与数字实体）", () => {
    const root = parseXml("<a v=\"x &amp; y &lt;z&gt; &quot;q&quot; &apos;s&apos;\">A &amp; B &#x4E2D; &#25991; &unknown;</a>");
    expect(root.attr("v")).toBe("x & y <z> \"q\" 's'");
    expect(root.text).toBe("A & B 中 文 &unknown;");
    expect(decodeXmlEntities("&lt;&gt;&amp;")).toBe("<>&");
  });

  it("处理自闭合、CDATA、注释与 DOCTYPE 跳过", () => {
    const root = parseXml(
      '<!DOCTYPE root [<!ENTITY xxe "bad">]><!-- c --><root><a/><![CDATA[<not> & parsed]]><b x="1" /><!-- <c/> --></root>'
    );
    expect(root.children.length).toBe(2);
    expect(root.find("a")?.children.length).toBe(0);
    expect(root.text).toBe("<not> & parsed");
    expect(root.find("b")?.attr("x")).toBe("1");
  });

  it("find / findAll / findName 只匹配直接子元素", () => {
    const root = parseXml("<r><a:item id='1'/><b:item id='2'/><item id='3'/><wrap><item id='4'/></wrap></r>");
    expect(root.findAll("item").map(e => e.attrLocal("id"))).toEqual(["1", "2", "3"]);
    expect(root.findName("b:item")?.attr("id")).toBe("2");
    expect(root.find("wrap")?.find("item")?.attr("id")).toBe("4");
    expect(root.find("missing")).toBeUndefined();
  });

  it("UTF-8 BOM 与 UTF-16LE 解码", () => {
    const utf8 = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("<a>中</a>")]);
    expect(parseXml(utf8).text).toBe("中");
    const src = "<a>中</a>";
    const buf = new Uint8Array(2 + src.length * 2);
    buf[0] = 0xff;
    buf[1] = 0xfe;
    const view = new DataView(buf.buffer);
    for (let i = 0; i < src.length; i++) view.setUint16(2 + i * 2, src.charCodeAt(i), true);
    expect(decodeText(buf)).toBe(src);
  });

  it("非法 XML 抛 CORRUPT", () => {
    for (const bad of ["<a><b></a>", "<a>", "<a></a><b></b>", "<a", "abcdef"]) {
      try {
        parseXml(bad);
        expect.unreachable(`应当抛错：${bad}`);
      } catch (err) {
        expect(err).toBeInstanceOf(OpenLoomFileViewerError);
        expect((err as OpenLoomFileViewerError).code).toBe("CORRUPT");
      }
    }
  });

  it("深度与体积超限抛 LIMIT_EXCEEDED", () => {
    const deep = "<a>".repeat(10) + "</a>".repeat(10);
    expect(() => parseXml(deep, { maxDepth: 5 })).toThrowError(/嵌套深度/);
    try {
      parseXml("<a>1234567890</a>", { maxBytes: 5 });
      expect.unreachable();
    } catch (err) {
      expect((err as OpenLoomFileViewerError).code).toBe("LIMIT_EXCEEDED");
    }
  });
});
