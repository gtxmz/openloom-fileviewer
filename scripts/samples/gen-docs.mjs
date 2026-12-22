/**
 * playground 内置文档类样本生成模块：ofd / xps / odt / ods / odp / epub。
 *
 * 所有样本均为脚本合成，不含任何真实个人文档；PNG 由纯 JS 构造（zlib 压缩），
 * 不依赖外部素材，也不硬编码机器路径（输出目录由调用方传入）。
 *
 * 用法（由 scripts/gen-samples.mjs 或临时脚本调用）：
 *   import { generate } from "./samples/gen-docs.mjs";
 *   const { entries, logs } = generate("playground/public/samples");
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { strToU8, zipSync } from "fflate";

/* ───────────────────────── 通用工具 ───────────────────────── */

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8"?>';

/** 纯 JS 生成 32 位 RGBA PNG（真实可解码，供 OFD / EPUB 内嵌图片使用） */
function makePng(w, h, pixel) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < w; x++) {
      const [r, g, b, a = 255] = pixel(x, y, w, h);
      const o = row + 1 + x * 4;
      raw[o] = Math.max(0, Math.min(255, Math.round(r)));
      raw[o + 1] = Math.max(0, Math.min(255, Math.round(g)));
      raw[o + 2] = Math.max(0, Math.min(255, Math.round(b)));
      raw[o + 3] = a;
    }
  }
  const crcTable = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c;
  }
  const crc32 = buf => {
    let c = -1;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0))
  ]);
}

/**
 * 按给定顺序构造 ZIP：条目为 [name, data, store?] 三元组，
 * store 为 true 时使用 level 0（不压缩，用于 ODF / EPUB 的 mimetype 首条目）。
 */
function makeZip(entries) {
  const input = {};
  for (const [name, data, store] of entries) {
    const bytes = typeof data === "string" ? strToU8(data) : data;
    input[name] = store ? [bytes, { level: 0 }] : bytes;
  }
  return zipSync(input);
}

/** 160×100 渐变 PNG（蓝紫渐变 + 对角亮带），OFD / EPUB 样本共用同一图片 */
const SAMPLE_PNG = makePng(160, 100, (x, y, w, h) => {
  const fx = x / (w - 1);
  const fy = y / (h - 1);
  const band = ((x + y) % 32) < 10 ? 24 : 0;
  return [40 + fx * 70 + band, 96 + fy * 110 + band, 210 - fy * 60, 255];
});

/* ═════════════════════════ OFD ═════════════════════════ */

/** 文本 → UTF-16BE 十六进制串（OFD TextCode 编码） */
function hexUtf16be(text) {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    out += text.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return out;
}

const OFD_NS = 'xmlns:ofd="http://www.ofdspec.org/2016"';

function buildOfd() {
  const ofdXml = `${XML_HEADER}
<ofd:OFD ${OFD_NS} Version="1.0" DocType="OFD">
  <ofd:DocBody>
    <ofd:DocRoot>Doc_0/Document.xml</ofd:DocRoot>
  </ofd:DocBody>
</ofd:OFD>`;

  const documentXml = `${XML_HEADER}
<ofd:Document ${OFD_NS}>
  <ofd:CommonData>
    <ofd:PageArea>
      <ofd:PhysicalBox>0 0 210 297</ofd:PhysicalBox>
    </ofd:PageArea>
    <ofd:PublicRes>Doc_0/PublicRes.xml</ofd:PublicRes>
    <ofd:DocumentRes>Doc_0/DocumentRes.xml</ofd:DocumentRes>
  </ofd:CommonData>
  <ofd:Pages>
    <ofd:Page ID="1" BaseLoc="Pages/Page_0/Content.xml"/>
    <ofd:Page ID="2" BaseLoc="Pages/Page_1/Content.xml"/>
  </ofd:Pages>
</ofd:Document>`;

  const publicResXml = `${XML_HEADER}
<ofd:Res ${OFD_NS}>
  <ofd:Fonts>
    <ofd:Font ID="10" FontName="宋体"/>
    <ofd:Font ID="11" FontName="Arial"/>
  </ofd:Fonts>
</ofd:Res>`;

  const documentResXml = `${XML_HEADER}
<ofd:Res ${OFD_NS}>
  <ofd:MultiMedias>
    <ofd:MultiMedia ID="20" Type="Image">
      <ofd:MediaFile>Res/Image_0.png</ofd:MediaFile>
    </ofd:MultiMedia>
  </ofd:MultiMedias>
</ofd:Res>`;

  const page1Xml = `${XML_HEADER}
<ofd:Page ${OFD_NS}>
  <ofd:Content>
    <ofd:Layer ID="1">
      <ofd:PathObject ID="2" Boundary="15 18 180 28" LineWidth="0.3" Stroke="false" Fill="true">
        <ofd:FillColor Value="#1F6FEB"/>
        <ofd:AbbreviatedData>M 0 0 L 180 0 L 180 28 L 0 28 Z</ofd:AbbreviatedData>
      </ofd:PathObject>
      <ofd:TextObject ID="3" Boundary="20 25 160 12" Font="10" Size="6.5" Fill="true">
        <ofd:FillColor Value="#FFFFFF"/>
        <ofd:TextCode X="0" Y="0">${hexUtf16be("OpenLoom OFD 样例")}</ofd:TextCode>
      </ofd:TextObject>
      <ofd:PathObject ID="4" Boundary="15 55 80 45" LineWidth="0.8" Stroke="true" Fill="true">
        <ofd:StrokeColor Value="31 111 235"/>
        <ofd:FillColor Value="#FFF4D6"/>
        <ofd:AbbreviatedData>M 40 0 B 18 0 0 10 0 22.5 B 0 35 18 45 40 45 B 62 45 80 35 80 22.5 B 80 10 62 0 40 0 C</ofd:AbbreviatedData>
      </ofd:PathObject>
      <ofd:PathObject ID="5" Boundary="15 108 80 24" LineWidth="0.6" Stroke="true" Fill="false">
        <ofd:StrokeColor Value="#DC2626"/>
        <ofd:AbbreviatedData>M 0 24 Q 20 0 40 12 Q 60 24 80 0</ofd:AbbreviatedData>
      </ofd:PathObject>
      <ofd:TextObject ID="6" Boundary="15 140 180 8" Font="10" Size="4.2" Fill="true">
        <ofd:FillColor Value="#1F2937"/>
        <ofd:TextCode X="0" Y="0">${hexUtf16be("矢量填充与描边图形 · 中文与英文文本")}</ofd:TextCode>
      </ofd:TextObject>
      <ofd:TextObject ID="7" Boundary="15 151 180 7" Font="11" Size="3.5" Fill="true">
        <ofd:FillColor Value="#4B5563"/>
        <ofd:TextCode X="0" Y="0">${hexUtf16be("OpenLoom FileViewer - OFD vector path, text & image sample")}</ofd:TextCode>
      </ofd:TextObject>
      <ofd:ImageObject ID="8" Boundary="115 55 78 49" ResourceID="20"/>
    </ofd:Layer>
  </ofd:Content>
</ofd:Page>`;

  const page2Xml = `${XML_HEADER}
<ofd:Page ${OFD_NS}>
  <ofd:Content>
    <ofd:Layer ID="10">
      <ofd:TextObject ID="11" Boundary="20 22 160 10" Font="10" Size="5.5" Fill="true">
        <ofd:FillColor Value="#1F2937"/>
        <ofd:TextCode X="0" Y="0">${hexUtf16be("第 2 页：CTM 变换与折线路径")}</ofd:TextCode>
      </ofd:TextObject>
      <ofd:TextObject ID="12" Boundary="20 38 160 7" Font="11" Size="3.5" Fill="true">
        <ofd:FillColor Value="#6B7280"/>
        <ofd:TextCode X="0" Y="0">${hexUtf16be("Page 2 - CTM scaled and translated path")}</ofd:TextCode>
      </ofd:TextObject>
      <ofd:PathObject ID="13" Boundary="0 0 100 50" LineWidth="0.6" CTM="1.2 0 0 1.2 20 60" Stroke="true" Fill="true">
        <ofd:StrokeColor Value="0 122 204"/>
        <ofd:FillColor Value="#E0F2FE"/>
        <ofd:AbbreviatedData>M 50 0 L 100 50 L 0 50 C</ofd:AbbreviatedData>
      </ofd:PathObject>
      <ofd:PathObject ID="14" Boundary="20 130 120 40" LineWidth="0.9" Stroke="true" Fill="false">
        <ofd:StrokeColor Value="220 38 38"/>
        <ofd:AbbreviatedData>M 0 40 Q 30 0 60 20 Q 90 40 120 0</ofd:AbbreviatedData>
      </ofd:PathObject>
      <ofd:PathObject ID="15" Boundary="20 190 180 24" LineWidth="0.5" Stroke="true" Fill="true">
        <ofd:StrokeColor Value="#0F766E"/>
        <ofd:FillColor Value="#CCFBF1"/>
        <ofd:AbbreviatedData>M 0 24 L 34 0 L 62 16 L 96 4 L 128 20 L 180 6 L 180 24 C</ofd:AbbreviatedData>
      </ofd:PathObject>
    </ofd:Layer>
  </ofd:Content>
</ofd:Page>`;

  return makeZip([
    ["OFD.xml", ofdXml],
    ["Doc_0/Document.xml", documentXml],
    ["Doc_0/PublicRes.xml", publicResXml],
    ["Doc_0/DocumentRes.xml", documentResXml],
    ["Doc_0/Pages/Page_0/Content.xml", page1Xml],
    ["Doc_0/Pages/Page_1/Content.xml", page2Xml],
    ["Doc_0/Res/Image_0.png", SAMPLE_PNG]
  ]);
}

/* ═════════════════════════ XPS ═════════════════════════ */

function buildXps() {
  const relsXml = `${XML_HEADER}
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="R1" Type="http://schemas.microsoft.com/xps/2005/06/fixeddocumentsequence" Target="/FixedDocumentSequence.fdseq"/>
</Relationships>`;

  const fdseqXml = `${XML_HEADER}
<FixedDocumentSequence xmlns="http://schemas.microsoft.com/xps/2005/06">
  <FixedDocumentReference Source="/Documents/1/FixedDocument.fdoc"/>
</FixedDocumentSequence>`;

  const fdocXml = `${XML_HEADER}
<FixedDocument xmlns="http://schemas.microsoft.com/xps/2005/06">
  <PageContent Source="Pages/1.fpage"/>
  <PageContent Source="Pages/2.fpage"/>
</FixedDocument>`;

  const page1Xml = `${XML_HEADER}
<FixedPage xmlns="http://schemas.microsoft.com/xps/2005/06" Width="816" Height="1056" xml:lang="zh-CN">
  <Path Data="M 60,80 L 756,80 L 756,180 L 60,180 Z" Fill="#FF1F6FEB" Stroke="#FF0B3B8C" StrokeThickness="2"/>
  <Path Data="M 60,240 C 140,180 260,300 340,240 S 520,180 600,240 A 40 40 0 0 1 680 280 L 680 320 L 60 320 Z" Fill="#FFE8F0FE" Stroke="#FF94A3B8" StrokeThickness="1.5"/>
  <Path Data="M 84,420 L 300,420 L 300,520 L 84,520 Z M 120,450 L 264,450 L 264,490 L 120,490 Z" Fill="#FFFDE68A" Stroke="#FFD97706" StrokeThickness="2"/>
  <Glyphs OriginX="84" OriginY="152" FontRenderingEmSize="40" UnicodeString="OpenLoom XPS 样例" Fill="#FFFFFFFF" FontUri="Resources/Fonts/SimSun.ttf" BBox="0,0,420,48"/>
  <Glyphs OriginX="84" OriginY="292" FontRenderingEmSize="20" UnicodeString="第一页：矢量路径与文字" Fill="#FF1F2937" FontUri="Resources/Fonts/SimSun.ttf" BBox="0,0,260,24"/>
  <Glyphs OriginX="84" OriginY="476" FontRenderingEmSize="18" UnicodeString="Page 1 - Path &amp; Glyphs" Fill="#FF92400E" FontUri="Resources/Fonts/Arial.ttf" BBox="0,0,240,22"/>
</FixedPage>`;

  const page2Xml = `${XML_HEADER}
<FixedPage xmlns="http://schemas.microsoft.com/xps/2005/06" Width="816" Height="1056" xml:lang="zh-CN">
  <Canvas>
    <Canvas.RenderTransform>
      <MatrixTransform Matrix="1.2 0 0 1.2 40 60"/>
    </Canvas.RenderTransform>
    <Path Data="M 0,0 L 300,0 L 300,110 L 0,110 Z" Fill="#FF0EA5E9"/>
    <Path Data="M 20,170 Q 90,110 160,170 T 300,170" Stroke="#FF0F172A" StrokeThickness="3"/>
    <Glyphs OriginX="20" OriginY="76" FontRenderingEmSize="32" UnicodeString="Page 2: Canvas" Fill="#FFFFFFFF" FontUri="Resources/Fonts/Arial.ttf" BBox="0,0,300,38"/>
  </Canvas>
  <Canvas RenderTransform="1,0,0,1,64,320">
    <Path Data="M 0,0 L 560,0 L 560,120 L 0,120 Z" Fill="#FFFEF3C7" Stroke="#FFD97706" StrokeThickness="1.5"/>
    <Path Data="M 30,90 L 130,30 L 210,90 L 310,30 L 390,90 L 490,30 L 530,70" Stroke="#FFDC2626" StrokeThickness="2.5"/>
    <Glyphs OriginX="28" OriginY="80" FontRenderingEmSize="20" UnicodeString="第二页：Canvas 平移与缩放" Fill="#FF0F172A" FontUri="Resources/Fonts/SimSun.ttf" BBox="0,0,320,24"/>
  </Canvas>
</FixedPage>`;

  return makeZip([
    ["_rels/.rels", relsXml],
    ["FixedDocumentSequence.fdseq", fdseqXml],
    ["Documents/1/FixedDocument.fdoc", fdocXml],
    ["Documents/1/Pages/1.fpage", page1Xml],
    ["Documents/1/Pages/2.fpage", page2Xml]
  ]);
}

/* ═════════════════════════ ODF（odt / ods / odp） ═════════════════════════ */

const NS_OFFICE = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"';
const NS_TEXT = 'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
const NS_TABLE = 'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"';
const NS_DRAW = 'xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"';
const NS_PRES = 'xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0"';
const NS_STYLE = 'xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"';
const NS_DC = 'xmlns:dc="http://purl.org/dc/elements/1.1/"';
const NS_META = 'xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0"';

function odfMetaXml(title) {
  return `${XML_HEADER}
<office:document-meta ${NS_OFFICE} ${NS_DC} ${NS_META}>
  <office:meta>
    <dc:title>${title}</dc:title>
    <dc:language>zh-CN</dc:language>
    <meta:generator>OpenLoom FileViewer</meta:generator>
  </office:meta>
</office:document-meta>`;
}

function buildOdt() {
  const mime = "application/vnd.oasis.opendocument.text";
  const contentXml = `${XML_HEADER}
<office:document-content ${NS_OFFICE} ${NS_TEXT} ${NS_TABLE} ${NS_DRAW} office:version="1.3" xml:lang="zh-CN">
  <office:body>
    <office:text>
      <text:h text:outline-level="1">OpenLoom ODT 样例</text:h>
      <text:p>这是一个 OpenDocument 文本文档样本，用于演示标题、段落、列表与表格的预览效果。</text:p>
      <text:p>行内元素：换行在此处<text:line-break/></text:p>
      <text:p>行内元素：尾随空格<text:s text:c="3"/></text:p>
      <text:p><text:span>行内元素：整段样式片段</text:span></text:p>
      <text:h text:outline-level="2">有序列表</text:h>
      <text:list text:list-style-name="LNumber">
        <text:list-item><text:p>第一项：标题与段落</text:p></text:list-item>
        <text:list-item><text:p>第二项：列表与表格</text:p></text:list-item>
        <text:list-item><text:p>第三项：中文排版</text:p></text:list-item>
      </text:list>
      <text:h text:outline-level="2">无序列表</text:h>
      <text:list text:list-style-name="LBullet">
        <text:list-item><text:p>支持 ODT / ODS / ODP 三种格式</text:p></text:list-item>
        <text:list-item><text:p>纯前端解析与渲染</text:p></text:list-item>
      </text:list>
      <text:h text:outline-level="2">表格</text:h>
      <table:table table:name="示例表格">
        <table:table-header-rows>
          <table:table-row>
            <table:table-cell><text:p>项目</text:p></table:table-cell>
            <table:table-cell><text:p>说明</text:p></table:table-cell>
            <table:table-cell><text:p>状态</text:p></table:table-cell>
          </table:table-row>
        </table:table-header-rows>
        <table:table-row>
          <table:table-cell><text:p>文本</text:p></table:table-cell>
          <table:table-cell><text:p>标题 / 段落 / 列表 / 表格</text:p></table:table-cell>
          <table:table-cell><text:p>已支持</text:p></table:table-cell>
        </table:table-row>
        <table:table-row>
          <table:table-cell><text:p>中文</text:p></table:table-cell>
          <table:table-cell><text:p>UTF-8 编码内容</text:p></table:table-cell>
          <table:table-cell><text:p>已支持</text:p></table:table-cell>
        </table:table-row>
      </table:table>
      <text:h text:outline-level="2">引用段落</text:h>
      <text:p>正文结束：以上内容全部由脚本合成，可用于验证 ODF 文本插件的解析与渲染。</text:p>
    </office:text>
  </office:body>
</office:document-content>`;

  const stylesXml = `${XML_HEADER}
<office:document-styles ${NS_OFFICE} ${NS_TEXT} ${NS_STYLE} office:version="1.3">
  <office:styles>
    <text:list-style style:name="LNumber">
      <text:list-level-style-number text:level="1" style:num-format="1"/>
    </text:list-style>
    <text:list-style style:name="LBullet">
      <text:list-level-style-bullet text:level="1" text:bullet-char="•"/>
    </text:list-style>
  </office:styles>
</office:document-styles>`;

  return makeZip([
    ["mimetype", mime, true],
    ["content.xml", contentXml],
    ["styles.xml", stylesXml],
    ["meta.xml", odfMetaXml("OpenLoom ODT 样例")]
  ]);
}

function buildOds() {
  const mime = "application/vnd.oasis.opendocument.spreadsheet";
  const contentXml = `${XML_HEADER}
<office:document-content ${NS_OFFICE} ${NS_TABLE} ${NS_TEXT} office:version="1.3" xml:lang="zh-CN">
  <office:body>
    <office:spreadsheet>
      <table:table table:name="销售数据">
        <table:table-row>
          <table:table-cell office:value-type="string"><text:p>产品</text:p></table:table-cell>
          <table:table-cell office:value-type="string"><text:p>一季度</text:p></table:table-cell>
          <table:table-cell office:value-type="string"><text:p>二季度</text:p></table:table-cell>
          <table:table-cell office:value-type="string"><text:p>合计</text:p></table:table-cell>
        </table:table-row>
        <table:table-row>
          <table:table-cell office:value-type="string"><text:p>苹果</text:p></table:table-cell>
          <table:table-cell office:value-type="float" office:value="120"><text:p>120</text:p></table:table-cell>
          <table:table-cell office:value-type="float" office:value="150.5"><text:p>150.5</text:p></table:table-cell>
          <table:table-cell office:value-type="float" office:value="270.5"><text:p>270.5</text:p></table:table-cell>
        </table:table-row>
        <table:table-row table:number-rows-repeated="2">
          <table:table-cell office:value-type="string"><text:p>香蕉</text:p></table:table-cell>
          <table:table-cell office:value-type="float" office:value="80"><text:p>80</text:p></table:table-cell>
          <table:table-cell office:value-type="float" office:value="95"><text:p>95</text:p></table:table-cell>
          <table:table-cell office:value-type="float" office:value="175"><text:p>175</text:p></table:table-cell>
        </table:table-row>
        <table:table-row>
          <table:table-cell office:value-type="string"><text:p>橙子</text:p></table:table-cell>
          <table:table-cell table:number-columns-repeated="2" office:value-type="float" office:value="60"><text:p>60</text:p></table:table-cell>
          <table:table-cell office:value-type="float" office:value="-12.25"><text:p>-12.25</text:p></table:table-cell>
        </table:table-row>
      </table:table>
      <table:table table:name="季度趋势">
        <table:table-row>
          <table:table-cell office:value-type="string"><text:p>季度</text:p></table:table-cell>
          <table:table-cell office:value-type="string"><text:p>销量</text:p></table:table-cell>
          <table:table-cell office:value-type="string"><text:p>环比</text:p></table:table-cell>
        </table:table-row>
        <table:table-row>
          <table:table-cell office:value-type="string"><text:p>Q1</text:p></table:table-cell>
          <table:table-cell office:value-type="float" office:value="200"><text:p>200</text:p></table:table-cell>
          <table:table-cell office:value-type="string"><text:p>-</text:p></table:table-cell>
        </table:table-row>
        <table:table-row>
          <table:table-cell office:value-type="string"><text:p>Q2</text:p></table:table-cell>
          <table:table-cell office:value-type="float" office:value="245.5"><text:p>245.5</text:p></table:table-cell>
          <table:table-cell office:value-type="string"><text:p>+22.75%</text:p></table:table-cell>
        </table:table-row>
        <table:table-row>
          <table:table-cell office:value-type="string"><text:p>Q3</text:p></table:table-cell>
          <table:table-cell office:value-type="float" office:value="320"><text:p>320</text:p></table:table-cell>
          <table:table-cell office:value-type="string"><text:p>+30.35%</text:p></table:table-cell>
        </table:table-row>
      </table:table>
      <table:table table:name="空白模板">
        <table:table-row table:number-rows-repeated="5">
          <table:table-cell office:value-type="string"><text:p>待填写</text:p></table:table-cell>
          <table:table-cell table:number-columns-repeated="3"/>
        </table:table-row>
        <table:table-row table:number-rows-repeated="1000">
          <table:table-cell table:number-columns-repeated="20"/>
        </table:table-row>
      </table:table>
    </office:spreadsheet>
  </office:body>
</office:document-content>`;

  return makeZip([
    ["mimetype", mime, true],
    ["content.xml", contentXml],
    ["meta.xml", odfMetaXml("OpenLoom ODS 样例")]
  ]);
}

function buildOdp() {
  const mime = "application/vnd.oasis.opendocument.presentation";
  const contentXml = `${XML_HEADER}
<office:document-content ${NS_OFFICE} ${NS_DRAW} ${NS_TEXT} ${NS_TABLE} ${NS_PRES} ${NS_STYLE} office:version="1.3" xml:lang="zh-CN">
  <office:automatic-styles>
    <style:style style:name="dpHidden" style:family="drawing-page">
      <style:drawing-page-properties presentation:visibility="hidden"/>
    </style:style>
  </office:automatic-styles>
  <office:body>
    <office:presentation>
      <draw:page draw:name="封面">
        <draw:frame presentation:class="title">
          <draw:text-box><text:p>OpenLoom ODP 演示样例</text:p></draw:text-box>
        </draw:frame>
        <draw:frame presentation:class="subtitle">
          <draw:text-box><text:p>两页幻灯片：标题页与隐藏页（默认显示，开启「仅显示未隐藏页面」后过滤）</text:p></draw:text-box>
        </draw:frame>
      </draw:page>
      <draw:page draw:name="内容页（隐藏页）" draw:style-name="dpHidden">
        <draw:frame presentation:class="title">
          <draw:text-box><text:p>特性要点</text:p></draw:text-box>
        </draw:frame>
        <draw:frame presentation:class="outline">
          <draw:text-box>
            <text:list text:list-style-name="L1">
              <text:list-item><text:p>标题与多级段落</text:p></text:list-item>
              <text:list-item><text:p>列表与表格文本</text:p></text:list-item>
              <text:list-item><text:p>备注内容不展示</text:p></text:list-item>
            </text:list>
          </draw:text-box>
        </draw:frame>
        <draw:frame>
          <draw:text-box><text:p>普通文本框：第二页正文段落。</text:p></draw:text-box>
        </draw:frame>
        <draw:notes>
          <draw:text-box><text:p>演讲者备注：这一段不应出现在幻灯片正文中。</text:p></draw:text-box>
        </draw:notes>
      </draw:page>
    </office:presentation>
  </office:body>
</office:document-content>`;

  return makeZip([
    ["mimetype", mime, true],
    ["content.xml", contentXml],
    ["meta.xml", odfMetaXml("OpenLoom ODP 样例")]
  ]);
}

/* ═════════════════════════ EPUB ═════════════════════════ */

function buildEpub() {
  const containerXml = `${XML_HEADER}
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const opfXml = `${XML_HEADER}
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="zh-CN">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:openloom-epub-sample-0001</dc:identifier>
    <dc:title>OpenLoom EPUB 样例</dc:title>
    <dc:creator>OpenLoom FileViewer</dc:creator>
    <dc:language>zh-CN</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="css" href="styles/book.css" media-type="text/css"/>
    <item id="cover-img" href="images/cover.png" media-type="image/png"/>
    <item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>`;

  const navXml = `${XML_HEADER}
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN">
  <head><title>目录</title></head>
  <body>
    <nav epub:type="toc" id="toc">
      <ol>
        <li><a href="text/ch1.xhtml">第一章 格式预览</a></li>
        <li><a href="text/ch2.xhtml">第二章 内容结构</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const ncxXml = `${XML_HEADER}
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="urn:uuid:openloom-epub-sample-0001"/>
    <meta name="dtb:depth" content="1"/>
  </head>
  <docTitle><text>OpenLoom EPUB 样例</text></docTitle>
  <navMap>
    <navPoint id="np-1" playOrder="1">
      <navLabel><text>第一章 格式预览</text></navLabel>
      <content src="text/ch1.xhtml"/>
    </navPoint>
    <navPoint id="np-2" playOrder="2">
      <navLabel><text>第二章 内容结构</text></navLabel>
      <content src="text/ch2.xhtml"/>
    </navPoint>
  </navMap>
</ncx>`;

  const ch1Xml = `${XML_HEADER}
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN">
  <head>
    <title>第一章 格式预览</title>
    <link rel="stylesheet" type="text/css" href="../styles/book.css"/>
  </head>
  <body>
    <h1>第一章 格式预览</h1>
    <p>这是一个 <strong>EPUB 3</strong> 电子书样例，用于演示标题、段落、<em>强调</em>、链接与列表等基础排版。</p>
    <p>访问 <a href="https://example.com/openloom">OpenLoom 示例链接</a> 查看外部链接的呈现效果。</p>
    <h2>列表</h2>
    <ul>
      <li>无序列表项一</li>
      <li>无序列表项二</li>
    </ul>
    <ol>
      <li>有序列表项一</li>
      <li>有序列表项二</li>
    </ol>
    <h2>代码片段</h2>
    <pre><code>const sample = "EPUB";
console.log(sample);</code></pre>
    <h2>表格</h2>
    <table>
      <thead>
        <tr><th>格式</th><th>插件</th></tr>
      </thead>
      <tbody>
        <tr><td>EPUB</td><td>plugin-epub</td></tr>
        <tr><td>OFD</td><td>plugin-ofd</td></tr>
      </tbody>
    </table>
    <figure>
      <img src="../images/cover.png" alt="渐变封面图片"/>
      <figcaption>图 1：内嵌 PNG 图片</figcaption>
    </figure>
  </body>
</html>`;

  const ch2Xml = `${XML_HEADER}
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN">
  <head><title>第二章 内容结构</title></head>
  <body>
    <h1>第二章 内容结构</h1>
    <p>本章展示引用、分隔线与嵌套容器等结构。</p>
    <blockquote>
      <p>阅读器应当忠实呈现电子书的章节结构与语义标签。</p>
    </blockquote>
    <section>
      <h2>小节</h2>
      <p>行内代码 <code>parseEpub()</code>、上标 x<sup>2</sup> 与下标 H<sub>2</sub>O。</p>
      <hr/>
      <p>第二章完。</p>
    </section>
  </body>
</html>`;

  const css = "body { margin: 0 auto; max-width: 720px; padding: 24px; line-height: 1.7; }\n";

  return makeZip([
    ["mimetype", "application/epub+zip", true],
    ["META-INF/container.xml", containerXml],
    ["OEBPS/content.opf", opfXml],
    ["OEBPS/nav.xhtml", navXml],
    ["OEBPS/toc.ncx", ncxXml],
    ["OEBPS/styles/book.css", css],
    ["OEBPS/images/cover.png", SAMPLE_PNG],
    ["OEBPS/text/ch1.xhtml", ch1Xml],
    ["OEBPS/text/ch2.xhtml", ch2Xml]
  ]);
}

/* ═════════════════════════ 导出入口 ═════════════════════════ */

export function generate(outDir) {
  const files = [
    {
      name: "OFD 样例（ofd）",
      file: "ofd-sample.ofd",
      desc: "2 页：矢量填充/描边路径（含 CTM 变换与二次/三次曲线）、中文与英文文本、内嵌 PNG 图片（MultiMedia 资源映射）",
      data: buildOfd()
    },
    {
      name: "XPS 样例（xps）",
      file: "xps-sample.xps",
      desc: "2 页：Path 矢量图形（贝塞尔/圆弧/虚线路径）、Glyphs 中文与英文文本、Canvas 平移缩放变换",
      data: buildXps()
    },
    {
      name: "文本文档（odt）",
      file: "odt-sample.odt",
      desc: "标题、段落（含空格/换行/样式片段）、有序与无序列表、带表头表格与中文内容",
      data: buildOdt()
    },
    {
      name: "电子表格（ods）",
      file: "ods-sample.ods",
      desc: "3 个工作表：重复行/重复列展开、整数/小数/负数、空模板行与尾随空行",
      data: buildOds()
    },
    {
      name: "演示文稿（odp）",
      file: "odp-sample.odp",
      desc: "2 页幻灯片（第 2 页为隐藏页，默认显示，开启「仅显示未隐藏页面」后过滤）：标题页与内容页（要点列表、文本框，忽略演讲者备注）",
      data: buildOdp()
    },
    {
      name: "EPUB 样例（epub）",
      file: "epub-sample.epub",
      desc: "2 章 XHTML：标题/段落/强调/链接/列表/代码块/表格与内嵌 PNG 图片，含 EPUB3 nav 与 EPUB2 NCX 目录",
      data: buildEpub()
    }
  ];

  const entries = [];
  const logs = [];
  for (const item of files) {
    writeFileSync(join(outDir, item.file), item.data);
    entries.push({ name: item.name, file: item.file, desc: item.desc });
    logs.push([item.file, item.data.length]);
  }
  return { entries, logs };
}
