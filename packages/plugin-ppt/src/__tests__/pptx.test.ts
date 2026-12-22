import { describe, expect, it } from "vitest";
import {
  DEFAULT_LIMITS,
  ZipArchive,
  type ParseContext
} from "@open-loom.com/fileviewer-core";
import { buildZip } from "../../../../test-utils/zip-builder";
import { detectSlide, parseDeck } from "../parse";
import { parsePptx } from "../pptx/parse";
import type {
  SlideChart,
  SlideDeckDoc,
  SlideDiagram,
  SlideElement,
  SlideImage,
  SlideMedia,
  SlideOle,
  SlideParagraph,
  SlideShape,
  SlideTable,
  SlideTextBody
} from "../model";

function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  const out = new ArrayBuffer(u8.byteLength);
  new Uint8Array(out).set(u8);
  return out;
}

function createCtx(warnings: string[] = []): ParseContext {
  return {
    limits: DEFAULT_LIMITS,
    warn: code => warnings.push(code),
    progress: () => {},
    isAborted: () => false,
    throwIfAborted: () => {}
  };
}

const PNG_1X1 = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="),
  c => c.charCodeAt(0)
);

/** 最小 EMF：EMR_HEADER(88) + EMR_EOF(20) = 108 字节（" EMF" 签名位于偏移 40，nBytes 位于偏移 48） */
function makeEmfBytes(width = 100, height = 80): Uint8Array {
  const total = 108;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 1, true); // iType = EMR_HEADER
  dv.setUint32(4, 88, true); // nSize
  dv.setInt32(16, width - 1, true); // rclBounds.right
  dv.setInt32(20, height - 1, true); // rclBounds.bottom
  dv.setInt32(32, width * 10, true); // rclFrame.right
  dv.setInt32(36, height * 10, true); // rclFrame.bottom
  out.set([0x20, 0x45, 0x4d, 0x46], 40); // dSignature " EMF"
  dv.setUint32(44, 0x00010000, true); // nVersion
  dv.setUint32(48, total, true); // nBytes
  dv.setUint32(52, 1, true); // nRecords
  dv.setUint16(56, 1, true); // nHandles
  dv.setInt32(72, width, true); // szlDevice.cx
  dv.setInt32(76, height, true); // szlDevice.cy
  dv.setInt32(80, width * 264, true); // szlMillimeters.cx
  dv.setInt32(84, height * 264, true); // szlMillimeters.cy
  dv.setUint32(88, 14, true); // EMR_EOF iType
  dv.setUint32(92, 20, true); // EMR_EOF nSize
  return out;
}

/** 最小 WMF：22 字节 placeable 头 + 18 字节标准头 + 6 字节 META_EOF = 46 字节 */
function makeWmfBytes(width = 100, height = 80): Uint8Array {
  const total = 46;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x9ac6cdd7, true); // placeable key
  dv.setUint16(4, 0, true); // hmf
  dv.setInt16(10, width, true); // bbox.right
  dv.setInt16(12, height, true); // bbox.bottom
  dv.setUint16(14, 1440, true); // inch
  dv.setUint32(16, 0, true); // reserved
  let checksum = 0;
  for (let i = 0; i < 10; i++) checksum ^= dv.getUint16(i * 2, true);
  dv.setUint16(20, checksum & 0xffff, true); // checksum
  dv.setUint16(22, 1, true); // type = memory
  dv.setUint16(24, 9, true); // headersize（word 数）
  dv.setUint16(26, 0x0300, true); // version
  dv.setUint32(28, total / 2, true); // size（word 数）
  dv.setUint16(32, 0, true); // numObjects
  dv.setUint16(34, 3, true); // maxRecord（word 数）
  dv.setUint16(36, 0, true); // numParams
  dv.setUint32(40, 3, true); // META_EOF rdSize（word 数）
  dv.setUint16(44, 0, true); // META_EOF rdFunction
  return out;
}

/** 最小 TIFF 头（II*\0 + 首个 IFD 偏移） */
const TIFF_MIN = Uint8Array.from([0x49, 0x49, 0x2a, 0x00, 8, 0x00, 0x00, 0x00]);

const NS =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

const THEME = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme ${NS} name="Test">
  <a:themeElements>
    <a:clrScheme name="Test">
      <a:dk1><a:srgbClr val="000000"/></a:dk1>
      <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="1F3864"/></a:dk2>
      <a:lt2><a:srgbClr val="DCE6F2"/></a:lt2>
      <a:accent1><a:srgbClr val="3366FF"/></a:accent1>
      <a:accent2><a:srgbClr val="FF6600"/></a:accent2>
      <a:accent3><a:srgbClr val="22AA66"/></a:accent3>
      <a:accent4><a:srgbClr val="AA44CC"/></a:accent4>
      <a:accent5><a:srgbClr val="00AACC"/></a:accent5>
      <a:accent6><a:srgbClr val="999999"/></a:accent6>
      <a:hlink><a:srgbClr val="0563C1"/></a:hlink>
      <a:folHlink><a:srgbClr val="954F72"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Test">
      <a:majorFont><a:latin typeface="Test Major"/><a:ea typeface="测试黑体"/></a:majorFont>
      <a:minorFont><a:latin typeface="Test Minor"/><a:ea typeface="测试宋体"/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="Test">
      <a:fillStyleLst>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:gradFill><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"><a:tint val="50000"/></a:schemeClr></a:gs><a:gs pos="100000"><a:schemeClr val="phClr"/></a:gs></a:gsLst><a:lin ang="5400000"/></a:gradFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
      </a:fillStyleLst>
      <a:lnStyleLst>
        <a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>
        <a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="dash"/></a:ln>
        <a:ln w="28575"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>
      </a:lnStyleLst>
      <a:effectStyleLst>
        <a:effectStyle><a:effectLst/></a:effectStyle>
        <a:effectStyle><a:effectLst/></a:effectStyle>
        <a:effectStyle><a:effectLst/></a:effectStyle>
      </a:effectStyleLst>
      <a:bgFillStyleLst>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
      </a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
</a:theme>`;

const MASTER = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster ${NS}>
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="母版装饰"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="0" y="0"/><a:ext cx="12192000" cy="57150"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
          <a:solidFill><a:schemeClr val="accent1"/></a:solidFill>
        </p:spPr>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="标题占位符"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="571500" y="381000"/><a:ext cx="5715000" cy="762000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        <p:txBody><a:bodyPr anchor="b"/><a:lstStyle/><a:p/></p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="4" name="正文占位符"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="571500" y="1428750"/><a:ext cx="4762500" cy="2857500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        <p:txBody><a:bodyPr anchor="t"/><a:lstStyle/><a:p/></p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:txStyles>
    <p:titleStyle>
      <a:lvl1pPr algn="ctr"><a:defRPr sz="3600" b="1"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mj-lt"/></a:defRPr></a:lvl1pPr>
    </p:titleStyle>
    <p:bodyStyle>
      <a:lvl1pPr marL="285750" indent="-285750"><a:buChar char="•"/><a:defRPr sz="2000"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:lvl1pPr>
      <a:lvl2pPr marL="571500" indent="-285750"><a:buChar char="–"/><a:defRPr sz="1600"/></a:lvl2pPr>
    </p:bodyStyle>
    <p:otherStyle>
      <a:lvl1pPr><a:defRPr sz="1400"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:defRPr></a:lvl1pPr>
    </p:otherStyle>
  </p:txStyles>
</p:sldMaster>`;

const LAYOUT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout ${NS} type="obj" preserve="1">
  <p:cSld name="测试版式">
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="标题"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:spPr/>
        <p:txBody><a:bodyPr anchor="b"/><a:lstStyle><a:lvl1pPr algn="l"><a:defRPr sz="3200"/></a:lvl1pPr></a:lstStyle><a:p/></p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="正文"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr>
        <p:spPr/>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p/></p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>`;

const SLIDE1 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld ${NS}>
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="标题 1"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:spPr/>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN"/><a:t>测试标题</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="正文 2"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr>
        <p:spPr/>
        <p:txBody>
          <a:bodyPr/>
          <a:lstStyle/>
          <a:p><a:r><a:rPr lang="zh-CN"/><a:t>第一点</a:t></a:r></a:p>
          <a:p><a:pPr lvl="1"/><a:r><a:rPr lang="zh-CN"/><a:t>子项</a:t></a:r></a:p>
          <a:p>
            <a:pPr algn="ctr"><a:buNone/></a:pPr>
            <a:r>
              <a:rPr lang="zh-CN" sz="1400" b="1" i="1" u="sng" strike="sngStrike" baseline="30000">
                <a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>
                <a:highlight><a:srgbClr val="FFFF00"/></a:highlight>
                <a:latin typeface="Arial"/>
              </a:rPr>
              <a:t>红字</a:t>
            </a:r>
            <a:r><a:rPr lang="zh-CN" sz="1400"/><a:t>普通</a:t></a:r>
          </a:p>
        </p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="10" name="样式形状"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="952500" y="1905000"/><a:ext cx="1905000" cy="952500"/></a:xfrm>
          <a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom>
        </p:spPr>
        <p:style>
          <a:lnRef idx="2"><a:schemeClr val="accent3"/></a:lnRef>
          <a:fillRef idx="1"><a:schemeClr val="accent2"/></a:fillRef>
          <a:effectRef idx="0"><a:schemeClr val="accent1"/></a:effectRef>
          <a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef>
        </p:style>
        <p:txBody>
          <a:bodyPr anchor="ctr"/><a:lstStyle/>
          <a:p><a:r><a:rPr lang="zh-CN" sz="1800"/><a:t>样式引用</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="11" name="渐变椭圆"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></a:xfrm>
          <a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>
          <a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="112233"/></a:gs><a:gs pos="100000"><a:srgbClr val="445566"/></a:gs></a:gsLst><a:lin ang="5400000" scaled="1"/></a:gradFill>
        </p:spPr>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="12" name="方案色形状"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm rot="600000" flipH="1"><a:off x="100" y="200"/><a:ext cx="952500" cy="476250"/></a:xfrm>
          <a:prstGeom prst="star5"><a:avLst/></a:prstGeom>
          <a:solidFill><a:schemeClr val="accent1"/></a:solidFill>
          <a:ln w="12700"><a:solidFill><a:srgbClr val="000000"/></a:solidFill><a:prstDash val="dot"/></a:ln>
        </p:spPr>
        <p:txBody>
          <a:bodyPr anchor="t" lIns="0" tIns="0" rIns="0" bIns="0" wrap="none"><a:normAutofit fontScale="75000"/></a:bodyPr>
          <a:lstStyle/>
          <a:p><a:r><a:rPr lang="zh-CN" sz="2000"/><a:t>缩放文字</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="13" name="自定义几何"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="100"/></a:xfrm>
          <a:custGeom><a:pathLst><a:path w="100" h="100"><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="100" y="100"/></a:lnTo></a:path></a:pathLst></a:custGeom>
          <a:solidFill><a:srgbClr val="ABCDEF"/></a:solidFill>
        </p:spPr>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="30" name="空占位符"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="5"/></p:nvPr></p:nvSpPr>
        <p:spPr/>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p/></p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="80" name="副标题"/><p:cNvSpPr/><p:nvPr><p:ph type="subTitle"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="571500" y="1905000"/><a:ext cx="5715000" cy="762000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN"/><a:t>副标题文本</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="81" name="空段文本框"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="2857500"/><a:ext cx="2857500" cy="952500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        <p:txBody>
          <a:bodyPr/>
          <a:lstStyle/>
          <a:p><a:r><a:rPr lang="zh-CN" sz="900"/><a:t>段一</a:t></a:r></a:p>
          <a:p><a:endParaRPr lang="en-US" sz="900"/></a:p>
          <a:p><a:r><a:rPr lang="zh-CN" sz="900"/><a:t>段二</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:overrideClrMapping bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent3" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/></p:clrMapOvr>
</p:sld>`;

const SLIDE2 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld ${NS}>
  <p:cSld>
    <p:bg><p:bgPr><a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="102030"/></a:gs><a:gs pos="100000"><a:srgbClr val="405060"/></a:gs></a:gsLst><a:lin ang="5400000" scaled="1"/></a:gradFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="40" name="表格 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="952500" y="1905000"/><a:ext cx="2857500" cy="666750"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
          <a:tbl>
            <a:tblPr firstRow="1"/>
            <a:tblGrid><a:gridCol w="952500"/><a:gridCol w="1905000"/></a:tblGrid>
            <a:tr h="381000">
              <a:tc gridSpan="2"><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" sz="1200" b="1"/><a:t>合并表头</a:t></a:r></a:p></a:txBody><a:tcPr anchor="ctr"/></a:tc>
              <a:tc hMerge="1"><a:txBody><a:bodyPr/><a:lstStyle/><a:p/></a:txBody><a:tcPr/></a:tc>
            </a:tr>
            <a:tr h="285750">
              <a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" sz="1200"/><a:t>A</a:t></a:r></a:p></a:txBody><a:tcPr><a:solidFill><a:srgbClr val="EEEEEE"/></a:solidFill></a:tcPr></a:tc>
              <a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" sz="1200"/><a:t>B</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>
            </a:tr>
          </a:tbl>
        </a:graphicData></a:graphic>
      </p:graphicFrame>
      <p:pic>
        <p:nvPicPr><p:cNvPr id="41" name="图片 1"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rId2"/><a:srcRect l="10000" r="20000"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="476250"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
      </p:pic>
      <p:pic>
        <p:nvPicPr><p:cNvPr id="42" name="图片 2"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rId3"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="476250"/></a:xfrm><a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom></p:spPr>
      </p:pic>
      <p:grpSp>
        <p:nvGrpSpPr><p:cNvPr id="50" name="组合 1"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
        <p:grpSpPr><a:xfrm><a:off x="952500" y="952500"/><a:ext cx="1905000" cy="952500"/><a:chOff x="0" y="0"/><a:chExt cx="3810000" cy="1905000"/></a:xfrm></p:grpSpPr>
        <p:sp>
          <p:nvSpPr><p:cNvPr id="51" name="组内矩形"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
          <p:spPr>
            <a:xfrm><a:off x="952500" y="476250"/><a:ext cx="1905000" cy="952500"/></a:xfrm>
            <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
            <a:solidFill><a:srgbClr val="112233"/></a:solidFill>
          </p:spPr>
        </p:sp>
      </p:grpSp>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="60" name="图表 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="952500" y="952500"/><a:ext cx="1905000" cy="952500"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId9"/></a:graphicData></a:graphic>
      </p:graphicFrame>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="61" name="SmartArt 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="952500" y="952500"/><a:ext cx="1905000" cy="952500"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"><dgm:relIds xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" r:dm="rId10"/></a:graphicData></a:graphic>
      </p:graphicFrame>
      <mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">
        <mc:Choice Requires="a14">
          <p:sp>
            <p:nvSpPr><p:cNvPr id="70" name="Choice 形状"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
            <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="111111"/></a:solidFill></p:spPr>
            <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN"/><a:t>Choice文本</a:t></a:r></a:p></p:txBody>
          </p:sp>
        </mc:Choice>
        <mc:Fallback>
          <p:sp>
            <p:nvSpPr><p:cNvPr id="71" name="Fallback 形状"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
            <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="222222"/></a:solidFill></p:spPr>
            <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN"/><a:t>Fallback文本</a:t></a:r></a:p></p:txBody>
          </p:sp>
        </mc:Fallback>
      </mc:AlternateContent>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;

const SLIDE3 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld ${NS} show="0">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

function rels(items: [string, string, string][]): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${items.map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`).join("\n")}
</Relationships>`;
}

const DIAGRAM_DRAWING = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<dsp:drawing xmlns:dsp="http://schemas.microsoft.com/office/drawing/2008/diagram" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <dsp:spTree>
    <dsp:nvGrpSpPr><dsp:cNvPr id="0" name=""/><dsp:cNvGrpSpPr/></dsp:nvGrpSpPr>
    <dsp:grpSpPr/>
    <dsp:sp>
      <dsp:nvSpPr><dsp:cNvPr id="1" name="节点1"/><dsp:cNvSpPr/></dsp:nvSpPr>
      <dsp:spPr>
        <a:xfrm><a:off x="0" y="0"/><a:ext cx="1905000" cy="476250"/></a:xfrm>
        <a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom>
        <a:solidFill><a:srgbClr val="4472C4"/></a:solidFill>
      </dsp:spPr>
      <dsp:style><a:lnRef idx="0"/><a:fillRef idx="0"/><a:effectRef idx="0"/><a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></dsp:style>
      <dsp:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="zh-CN" sz="1400"/><a:t>收集</a:t></a:r></a:p></dsp:txBody>
    </dsp:sp>
    <dsp:sp>
      <dsp:nvSpPr><dsp:cNvPr id="2" name="节点2"/><dsp:cNvSpPr/></dsp:nvSpPr>
      <dsp:spPr>
        <a:xfrm><a:off x="952500" y="0"/><a:ext cx="952500" cy="476250"/></a:xfrm>
        <a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom>
        <a:solidFill><a:srgbClr val="ED7D31"/></a:solidFill>
      </dsp:spPr>
      <dsp:style><a:lnRef idx="0"/><a:fillRef idx="0"/><a:effectRef idx="0"/><a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></dsp:style>
      <dsp:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="zh-CN" sz="1400"/><a:t>分析</a:t></a:r></a:p></dsp:txBody>
    </dsp:sp>
  </dsp:spTree>
</dsp:drawing>`;

const CHART_STYLE = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cs:chartStyle xmlns:cs="http://schemas.microsoft.com/office/drawing/2012/chartStyle" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <cs:chartArea><cs:spPr><a:solidFill><a:srgbClr val="F5F7FA"/></a:solidFill></cs:spPr></cs:chartArea>
</cs:chartStyle>`;

const CHART_COLORS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cs:colorStyle xmlns:cs="http://schemas.microsoft.com/office/drawing/2012/chartStyle" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <a:schemeClr val="accent1"/>
  <a:schemeClr val="accent3"/>
</cs:colorStyle>`;

interface BuildPptxOpts {
  drawing?: boolean;
  /** 追加到第 2 页 spTree 末尾的 XML（用于媒体 / OLE / EMF 等扩展用例） */
  slide2Extra?: string;
  /** 追加到 slide2.xml.rels 的关系项 */
  slide2RelsExtra?: [string, string, string][];
  /** 覆盖默认 slide1 / 版式 / 母版 XML 及其 rels 追加项（背景图、showMasterSp 等用例） */
  slide1Xml?: string;
  slide1RelsExtra?: [string, string, string][];
  layoutXml?: string;
  layoutRelsExtra?: [string, string, string][];
  masterXml?: string;
  masterRelsExtra?: [string, string, string][];
  /** 追加到包内的文件（字符串按 UTF-8） */
  extraFiles?: Record<string, Uint8Array | string>;
}

function buildMinimalPptx(opts: BuildPptxOpts = {}): Uint8Array {
  const pres = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation ${NS}>
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst>
    <p:sldId id="256" r:id="rId2"/>
    <p:sldId id="257" r:id="rId3"/>
    <p:sldId id="258" r:id="rId4"/>
  </p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
  <p:defaultTextStyle>
    <a:lvl1pPr algn="l"><a:defRPr sz="1600"><a:solidFill><a:srgbClr val="333333"/></a:solidFill></a:defRPr></a:lvl1pPr>
  </p:defaultTextStyle>
</p:presentation>`;
  return buildZip({
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`,
    "_rels/.rels": rels([["rId1", "officeDocument", "ppt/presentation.xml"]]),
    "ppt/presentation.xml": pres,
    "ppt/_rels/presentation.xml.rels": rels([
      ["rId1", "slideMaster", "slideMasters/slideMaster1.xml"],
      ["rId2", "slide", "slides/slide1.xml"],
      ["rId3", "slide", "slides/slide2.xml"],
      ["rId4", "slide", "slides/slide3.xml"]
    ]),
    "ppt/theme/theme1.xml": THEME,
    "ppt/slideMasters/slideMaster1.xml": opts.masterXml ?? MASTER,
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": rels([
      ["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"],
      ["rId2", "theme", "../theme/theme1.xml"],
      ...(opts.masterRelsExtra ?? [])
    ]),
    "ppt/slideLayouts/slideLayout1.xml": opts.layoutXml ?? LAYOUT,
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels": rels([
      ["rId1", "slideMaster", "../slideMasters/slideMaster1.xml"],
      ...(opts.layoutRelsExtra ?? [])
    ]),
    "ppt/slides/slide1.xml": opts.slide1Xml ?? SLIDE1,
    "ppt/slides/_rels/slide1.xml.rels": rels([
      ["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"],
      ...(opts.slide1RelsExtra ?? [])
    ]),
    "ppt/slides/slide2.xml": opts.slide2Extra ? SLIDE2.replace("</p:spTree>", `${opts.slide2Extra}\n    </p:spTree>`) : SLIDE2,
    "ppt/slides/_rels/slide2.xml.rels": rels([
      ["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"],
      ["rId2", "image", "../media/img.png"],
      ["rId3", "image", "../media/foo.emf"],
      ["rId9", "chart", "../charts/chart1.xml"],
      ["rId10", "diagramData", "../diagrams/data1.xml"],
      ...(opts.drawing ? ([["rId11", "diagramDrawing", "../diagrams/drawing1.xml"]] as [string, string, string][]) : []),
      ...(opts.slide2RelsExtra ?? [])
    ]),
    "ppt/charts/chart1.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:chart>
    <c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>销售</a:t></a:r><a:r><a:t>趋势</a:t></a:r></a:p></c:rich></c:tx></c:title>
    <c:plotArea>
      <c:barChart>
        <c:ser><c:tx><c:strRef><c:f>Sheet1!$B$1</c:f><c:strCache><c:pt idx="0"><c:v>一季度</c:v></c:pt></c:strCache></c:strRef></c:tx></c:ser>
        <c:ser><c:tx><c:strRef><c:f>Sheet1!$C$1</c:f><c:strCache><c:pt idx="0"><c:v>二季度</c:v></c:pt></c:strCache></c:strRef></c:tx></c:ser>
      </c:barChart>
    </c:plotArea>
  </c:chart>
</c:chartSpace>`,
    "ppt/diagrams/data1.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <dgm:ptLst>
    <dgm:pt modelId="0" type="doc"><dgm:t><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>收集</a:t></a:r></a:p></dgm:t></dgm:pt>
    <dgm:pt modelId="1"><dgm:t><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>分析</a:t></a:r></a:p></dgm:t></dgm:pt>
  </dgm:ptLst>
</dgm:dataModel>`,
    ...(opts.drawing
      ? {
          "ppt/diagrams/drawing1.xml": DIAGRAM_DRAWING,
          "ppt/charts/_rels/chart1.xml.rels": rels([
            ["rId1", "chartStyle", "style1.xml"],
            ["rId2", "chartColorStyle", "colors1.xml"]
          ]),
          "ppt/charts/style1.xml": CHART_STYLE,
          "ppt/charts/colors1.xml": CHART_COLORS
        }
      : {}),
    "ppt/slides/slide3.xml": SLIDE3,
    "ppt/slides/_rels/slide3.xml.rels": rels([["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"]]),
    "ppt/media/img.png": PNG_1X1,
    "ppt/media/foo.emf": new Uint8Array([1, 2, 3, 4]),
    ...(opts.extraFiles ?? {})
  });
}

function parseSample(opts: BuildPptxOpts = {}): { doc: SlideDeckDoc; warnings: string[] } {
  const warnings: string[] = [];
  const src = buildMinimalPptx(opts);
  const doc = parsePptx(new ZipArchive(toArrayBuffer(src)), createCtx(warnings));
  return { doc, warnings };
}

function allText(body: SlideTextBody | undefined): string {
  return body ? body.paragraphs.map(p => p.runs.map(r => r.text).join("")).join("\n") : "";
}

function findById(page: SlideDeckDoc["pages"][number], id: string): SlideElement | undefined {
  return page.elements.find(e => e.id === id);
}

describe("pptx 解析（parsePptx）", () => {
  it("检测 ZIP 内 ppt/presentation.xml 并返回插件优先级 100", () => {
    expect(detectSlide(toArrayBuffer(buildMinimalPptx()))).toBe(100);
    const otherZip = buildZip({ "xl/workbook.xml": "<workbook/>" });
    expect(detectSlide(toArrayBuffer(otherZip))).toBe(0);
    expect(detectSlide(new ArrayBuffer(8))).toBe(0);
  });

  it("解析页面尺寸、页面数量与隐藏页标记", () => {
    const { doc } = parseSample();
    expect(doc.format).toBe("pptx");
    expect(doc.width).toBe(1280);
    expect(doc.height).toBe(720);
    expect(doc.pages).toHaveLength(3);
    expect(doc.pages[0].width).toBe(1280);
    expect(doc.pages[2].hidden).toBe(true);
    expect(doc.pages[0].hidden).toBeUndefined();
  });

  it("占位符几何与文本样式从母版/版式/主题继承", () => {
    const { doc } = parseSample();
    const page = doc.pages[0];
    // 母版非占位装饰形状出现在每页，schemeClr accent1 解析为 #3366FF
    const deco = findById(page, "2");
    expect(deco?.kind).toBe("shape");
    expect((deco as SlideShape).fill).toBe("#3366FF");
    expect((deco as SlideShape).h).toBeCloseTo(6, 5);

    // 标题占位符：几何继承母版，字号/对齐被版式覆盖，粗体、主题主字体、tx1 黑色
    const titleShape = page.elements.find(e => e.kind === "shape" && allText(e.text) === "测试标题") as SlideShape | undefined;
    expect(titleShape).toBeTruthy();
    expect(titleShape!.x).toBeCloseTo(60, 5);
    expect(titleShape!.y).toBeCloseTo(40, 5);
    expect(titleShape!.w).toBeCloseTo(600, 5);
    expect(titleShape!.h).toBeCloseTo(80, 5);
    expect(titleShape!.text?.anchor).toBe("bottom");
    const tp: SlideParagraph = titleShape!.text!.paragraphs[0];
    expect(tp.align).toBe("left"); // 版式 lstStyle 覆盖母版 titleStyle 的对齐为左
    expect(tp.runs[0].text).toBe("测试标题");
    expect(tp.runs[0].sizePt).toBe(32); // 版式 lstStyle 覆盖 36pt
    expect(tp.runs[0].bold).toBe(true);
    expect(tp.runs[0].color).toBe("#000000");
    expect(tp.runs[0].font).toBe("Test Major");
  });

  it("正文占位符多级项目符号与 run 级样式覆盖", () => {
    const { doc } = parseSample();
    const page = doc.pages[0];
    const bodyShape = page.elements.find(e => e.kind === "shape" && allText(e.text).includes("第一点")) as SlideShape | undefined;
    expect(bodyShape).toBeTruthy();
    expect(bodyShape!.x).toBeCloseTo(60, 5);
    expect(bodyShape!.y).toBeCloseTo(150, 5);
    const paras = bodyShape!.text!.paragraphs;
    expect(paras).toHaveLength(3);
    // 第一段继承母版 bodyStyle lvl1：20pt、项目符号 •、左缩进 / 悬挂
    expect(paras[0].runs[0].sizePt).toBe(20);
    expect(paras[0].runs[0].color).toBe("#000000");
    expect(paras[0].runs[0].font).toBe("Test Minor");
    expect(paras[0].bullet).toBe(true);
    expect(paras[0].bulletChar).toBe("•");
    expect(paras[0].marginLeftPx).toBeCloseTo(30, 3);
    expect(paras[0].indentPx).toBeCloseTo(-30, 3);
    // 第二段 lvl=1：16pt、符号 –
    expect(paras[1].runs[0].sizePt).toBe(16);
    expect(paras[1].bulletChar).toBe("–");
    // 第三段：buNone + 居中对齐 + run 覆盖
    expect(paras[2].bullet).toBeUndefined();
    expect(paras[2].align).toBe("center");
    expect(paras[2].runs).toHaveLength(2);
    const rich = paras[2].runs[0];
    expect(rich.text).toBe("红字");
    expect(rich.sizePt).toBe(14);
    expect(rich.bold).toBe(true);
    expect(rich.italic).toBe(true);
    expect(rich.underline).toBe(true);
    expect(rich.strike).toBe(true);
    expect(rich.baseline).toBe(30);
    expect(rich.color).toBe("#FF0000");
    expect(rich.highlight).toBe("#FFFF00");
    expect(rich.font).toBe("Arial");
    expect(paras[2].runs[1].text).toBe("普通");
  });

  it("subTitle 占位符跟随 bodyStyle 继承（20pt 与项目符号），不回落 otherStyle", () => {
    const { doc } = parseSample();
    const page = doc.pages[0];
    const sub = page.elements.find(e => e.kind === "shape" && allText(e.text) === "副标题文本") as SlideShape | undefined;
    expect(sub).toBeTruthy();
    const para = sub!.text!.paragraphs[0];
    // 母版 bodyStyle lvl1：20pt、•；otherStyle 的 14pt 不生效；合成版式未声明 subTitle 占位符故无 buNone 覆盖
    expect(para.runs[0].sizePt).toBe(20);
    expect(para.runs[0].color).toBe("#000000");
    expect(para.bullet).toBe(true);
    expect(para.bulletChar).toBe("•");
  });

  it("subTitle 占位符：版式 buNone 覆盖 bodyStyle 项目符号，lnSpc 90% 与 spcBef 10pt 仍从 bodyStyle 继承", () => {
    const layoutWithSub = LAYOUT.replace(
      "</p:spTree>",
      `<p:sp>
        <p:nvSpPr><p:cNvPr id="9" name="副标题"/><p:cNvSpPr/><p:nvPr><p:ph type="subTitle"/></p:nvPr></p:nvSpPr>
        <p:spPr/>
        <p:txBody><a:bodyPr/><a:lstStyle><a:lvl1pPr><a:buNone/></a:lvl1pPr></a:lstStyle><a:p/></p:txBody>
      </p:sp>
    </p:spTree>`
    );
    const masterWithSpacing = MASTER.replace(
      '<p:bodyStyle>\n      <a:lvl1pPr marL="285750" indent="-285750"><a:buChar char="•"/>',
      '<p:bodyStyle>\n      <a:lvl1pPr marL="285750" indent="-285750"><a:lnSpc><a:spcPct val="90000"/></a:lnSpc><a:spcBef><a:spcPts val="1000"/></a:spcBef><a:buChar char="•"/>'
    );
    expect(layoutWithSub).not.toBe(LAYOUT);
    expect(masterWithSpacing).not.toBe(MASTER);
    const { doc } = parseSample({ layoutXml: layoutWithSub, masterXml: masterWithSpacing });
    const sub = doc.pages[0].elements.find(e => e.kind === "shape" && allText(e.text) === "副标题文本") as SlideShape | undefined;
    expect(sub).toBeTruthy();
    const para = sub!.text!.paragraphs[0];
    expect(para.runs[0].sizePt).toBe(20);
    expect(para.lineSpacing).toBeCloseTo(0.9, 5);
    expect(para.spaceBeforePt).toBeCloseTo(10, 5);
    expect(para.bullet).toBeUndefined();
  });

  it("空段落行高取 a:endParaRPr 字号而非默认 18pt", () => {
    const { doc } = parseSample();
    const page = doc.pages[0];
    const shape = page.elements.find(e => e.kind === "shape" && allText(e.text).includes("段二")) as SlideShape | undefined;
    expect(shape).toBeTruthy();
    const paras = shape!.text!.paragraphs;
    expect(paras).toHaveLength(3);
    expect(paras[1].runs).toHaveLength(1);
    expect(paras[1].runs[0].text).toBe("");
    // endParaRPr sz="900" → 9pt；缺省 18pt 会把空行行高放大一倍，导致后续段落整体下移
    expect(paras[1].runs[0].sizePt).toBe(9);
    expect(paras[0].runs[0].sizePt).toBe(9);
    expect(paras[2].runs[0].sizePt).toBe(9);
  });

  it("p:style 引用（fillRef/lnRef/fontRef）与 clrMap 覆盖生效", () => {
    const { doc } = parseSample();
    const page = doc.pages[0];
    const styled = findById(page, "10") as SlideShape;
    expect(styled.kind).toBe("shape");
    expect(styled.preset).toBe("roundRect");
    // fillRef idx=1 + schemeClr accent2 → #FF6600；lnRef idx=2 → 2px 虚线 accent3
    expect(styled.fill).toBe("#FF6600");
    expect(styled.line?.color).toBe("#22AA66");
    expect(styled.line?.widthPx).toBeCloseTo(2, 5);
    expect(styled.line?.dash).toBe("dash");
    // fontRef 使用 lt1 → 白色
    expect(styled.text?.paragraphs[0].runs[0].color).toBe("#FFFFFF");
    expect(styled.text?.anchor).toBe("middle");

    // 渐变椭圆
    const grad = findById(page, "11") as SlideShape;
    expect(grad.gradient).toEqual({
      kind: "linear",
      stops: [
        { pos: 0, color: "#112233" },
        { pos: 1, color: "#445566" }
      ],
      angleDeg: 180,
      from: "#112233",
      to: "#445566"
    });

    // clrMapOvr 将 accent1 映射到 accent3：schemeClr accent1 → #22AA66
    const scheme = findById(page, "12") as SlideShape;
    expect(scheme.fill).toBe("#22AA66");
    expect(scheme.preset).toBe("star5");
    expect(scheme.rotation).toBeCloseTo(10, 5);
    expect(scheme.flipH).toBe(true);
    expect(scheme.line?.color).toBe("#000000");
    expect(scheme.line?.widthPx).toBeCloseTo(4 / 3, 4);
    expect(scheme.line?.dash).toBe("dot");
    // bodyPr：insets / wrap / autofit fontScale
    expect(scheme.text?.wrap).toBe(false);
    expect(scheme.text?.insets).toEqual([0, 0, 0, 0]);
    expect(scheme.text?.autofit).toBe("norm");
    expect(scheme.text?.paragraphs[0].runs[0].sizePt).toBe(15);
  });

  it("custGeom 解析为自定义路径几何且不告警；空占位符不渲染", () => {
    const { doc, warnings } = parseSample();
    const page = doc.pages[0];
    const custom = findById(page, "13") as SlideShape;
    expect(custom.preset).toBe("custom");
    expect(custom.geometry?.kind).toBe("cust");
    const paths = custom.geometry?.kind === "cust" ? custom.geometry.paths : [];
    expect(paths).toHaveLength(1);
    expect(paths[0].w).toBe(100);
    expect(paths[0].h).toBe(100);
    expect(paths[0].cmds.map(c => c.c)).toEqual(["M", "L"]);
    expect(custom.fill).toBe("#ABCDEF");
    expect(warnings).not.toContain("slide.custgeom");
    expect(findById(page, "30")).toBeUndefined();
  });

  it("表格：列宽、行高、合并单元格、无样式表格不注入默认底色与单元格文本", () => {
    const { doc } = parseSample();
    const page = doc.pages[1];
    const table = page.elements.find(e => e.kind === "table") as SlideTable | undefined;
    expect(table).toBeTruthy();
    expect(table!.x).toBeCloseTo(100, 5);
    expect(table!.y).toBeCloseTo(200, 5);
    expect(table!.colWidths[0]).toBeCloseTo(100, 5);
    expect(table!.colWidths[1]).toBeCloseTo(200, 5);
    expect(table!.rows).toHaveLength(2);
    expect(table!.rows[0].height).toBeCloseTo(40, 5);
    expect(table!.rows[1].height).toBeCloseTo(30, 5);
    const first = table!.rows[0].cells;
    expect(first).toHaveLength(2);
    expect(first[0].colSpan).toBe(2);
    expect(first[1].covered).toBe(true);
    expect(first[1].fill).toBeUndefined();
    // 无 tableStyleId 且未显式指定填充：保持透明，不注入表头底色
    expect(first[0].fill).toBeUndefined();
    expect(first[0].anchor).toBe("middle");
    expect(allText(first[0].text)).toBe("合并表头");
    expect(first[0].text!.paragraphs[0].runs[0].sizePt).toBe(12);
    expect(first[0].text!.paragraphs[0].runs[0].bold).toBe(true);
    // 第二行显式填充
    expect(table!.rows[1].cells[0].fill).toBe("#EEEEEE");
    expect(allText(table!.rows[1].cells[0].text)).toBe("A");
    expect(allText(table!.rows[1].cells[1].text)).toBe("B");
  });

  it("图片：rels 引用进入 assets 表并保留裁剪比例；损坏图片降级为占位并告警一次", () => {
    const { doc, warnings } = parseSample();
    const page = doc.pages[1];
    const img = findById(page, "41") as SlideImage;
    expect(img.kind).toBe("image");
    expect(img.asset).toBe("img1");
    expect(img.w).toBeCloseTo(100, 5);
    expect(img.h).toBeCloseTo(50, 5);
    expect(img.crop).toEqual({ l: 0.1, t: 0, r: 0.2, b: 0 });
    expect(doc.assets["img1"].mime).toBe("image/png");
    expect(doc.assets["img1"].data).toEqual(PNG_1X1);

    // rId3 指向的 foo.emf 为损坏字节（非有效 EMF/WMF 魔数）：降级占位并告警一次
    const bad = findById(page, "42")!;
    expect(bad.kind).toBe("placeholder");
    expect(bad.kind === "placeholder" ? bad.label : "").toBe("[图片暂不支持预览]");
    expect(warnings).toContain("slide.image");
    expect(warnings).not.toContain("ppt.image");
  });

  it("EMF / WMF / TIFF 图片经 rels 进入 assets 表且不产生额外 slide.image 告警", () => {
    const emfBytes = makeEmfBytes();
    const wmfBytes = makeWmfBytes();
    const picXml = (id: number, rid: string, name: string) => `
      <p:pic>
        <p:nvPicPr><p:cNvPr id="${id}" name="${name}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="476250"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
      </p:pic>`;
    const { doc, warnings } = parseSample({
      slide2Extra: picXml(101, "rId31", "EMF") + picXml(102, "rId32", "WMF") + picXml(103, "rId33", "TIFF"),
      slide2RelsExtra: [
        ["rId31", "image", "../media/pic.emf"],
        ["rId32", "image", "../media/pic.wmf"],
        ["rId33", "image", "../media/pic.tiff"]
      ],
      extraFiles: {
        "ppt/media/pic.emf": emfBytes,
        "ppt/media/pic.wmf": wmfBytes,
        "ppt/media/pic.tiff": TIFF_MIN
      }
    });
    const page = doc.pages[1];
    const emf = findById(page, "101") as SlideImage;
    expect(emf.kind).toBe("image");
    expect(doc.assets[emf.asset].mime).toBe("image/x-emf");
    expect(doc.assets[emf.asset].data).toEqual(emfBytes);
    const wmf = findById(page, "102") as SlideImage;
    expect(wmf.kind).toBe("image");
    expect(doc.assets[wmf.asset].mime).toBe("image/x-wmf");
    expect(doc.assets[wmf.asset].data).toEqual(wmfBytes);
    const tiff = findById(page, "103") as SlideImage;
    expect(tiff.kind).toBe("image");
    expect(doc.assets[tiff.asset].mime).toBe("image/tiff");
    // 唯一一次 slide.image 来自 slide2 既有坏图 rId3（foo.emf）；EMF / WMF / TIFF 均不告警
    expect(warnings.filter(w => w === "slide.image")).toHaveLength(1);
  });

  it("媒体 pic：a:videoFile / a:audioFile 解析为 SlideMedia（媒体类型、海报、几何与裁剪）", () => {
    const mediaXml = `
      <p:pic>
        <p:nvPicPr><p:cNvPr id="95" name="视频 1"/><p:cNvPicPr/><p:nvPr><a:videoFile r:link="rId21"/></p:nvPr></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rId22"/><a:srcRect l="10000" t="20000"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
        <p:spPr><a:xfrm><a:off x="952500" y="1905000"/><a:ext cx="2857500" cy="1600200"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
      </p:pic>
      <p:pic>
        <p:nvPicPr><p:cNvPr id="96" name="音频 1"/><p:cNvPicPr/><p:nvPr><a:audioFile r:link="rId23"/></p:nvPr></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rId24"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="476250"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
      </p:pic>`;
    const { doc, warnings } = parseSample({
      slide2Extra: mediaXml,
      slide2RelsExtra: [
        ["rId21", "video", "../media/video1.mp4"],
        ["rId22", "image", "../media/poster.png"],
        ["rId23", "audio", "../media/audio1.mp3"],
        ["rId24", "image", "../media/poster2.png"]
      ],
      extraFiles: {
        "ppt/media/video1.mp4": new Uint8Array([0, 0, 0, 1]),
        "ppt/media/audio1.mp3": new Uint8Array([0, 0, 0, 2]),
        "ppt/media/poster.png": PNG_1X1,
        "ppt/media/poster2.png": PNG_1X1
      }
    });
    const page = doc.pages[1];
    const video = findById(page, "95") as SlideMedia;
    expect(video.kind).toBe("media");
    expect(video.mediaKind).toBe("video");
    expect(video.name).toBe("视频 1");
    expect(video.x).toBeCloseTo(100, 5);
    expect(video.y).toBeCloseTo(200, 5);
    expect(video.w).toBeCloseTo(300, 5);
    expect(video.h).toBeCloseTo(168, 5);
    expect(video.poster).toBeTruthy();
    expect(doc.assets[video.poster!].mime).toBe("image/png");
    expect(video.crop).toEqual({ l: 0.1, t: 0.2, r: 0, b: 0 });
    expect(video.media).toBeTruthy();
    expect(doc.assets[video.media!].mime).toBe("video/mp4");
    expect(doc.assets[video.media!].data).toEqual(new Uint8Array([0, 0, 0, 1]));
    // 同一 p:pic 不再额外产出普通图片（避免海报重复绘制）
    expect(page.elements.filter(e => e.id === "95")).toHaveLength(1);
    expect(page.elements.some(e => e.kind === "image" && e.id === "95")).toBe(false);
    const audio = findById(page, "96") as SlideMedia;
    expect(audio.kind).toBe("media");
    expect(audio.mediaKind).toBe("audio");
    expect(audio.poster).toBeTruthy();
    expect(doc.assets[audio.poster!].mime).toBe("image/png");
    expect(audio.media).toBeTruthy();
    expect(doc.assets[audio.media!].mime).toBe("audio/mpeg");
    expect(doc.assets[audio.media!].data).toEqual(new Uint8Array([0, 0, 0, 2]));
    // slide2 既有坏图 rId3（foo.emf）产生 1 次 slide.image；媒体海报不额外告警
    expect(warnings.filter(w => w === "slide.image")).toHaveLength(1);
  });

  it("p14:media 标记的 pic 按关系目标扩展名判定为视频", () => {
    const mediaXml = `
      <p:pic>
        <p:nvPicPr><p:cNvPr id="97" name="媒体 1"/><p:cNvPicPr/><p:nvPr>
          <p:extLst><p:ext uri="{DAA4B4D4-6D71-4841-9C94-3DE7FCFB9230}"><p14:media xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" r:embed="rId25"/></p:ext></p:extLst>
        </p:nvPr></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rId22"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="476250"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
      </p:pic>`;
    const { doc, warnings } = parseSample({
      slide2Extra: mediaXml,
      slide2RelsExtra: [
        ["rId22", "image", "../media/poster.png"],
        ["rId25", "media", "../media/clip.mov"]
      ],
      extraFiles: { "ppt/media/poster.png": PNG_1X1, "ppt/media/clip.mov": new Uint8Array([0]) }
    });
    const media = findById(doc.pages[1], "97") as SlideMedia;
    expect(media.kind).toBe("media");
    expect(media.mediaKind).toBe("video");
    expect(media.poster).toBeTruthy();
    expect(doc.assets[media.poster!].mime).toBe("image/png");
    expect(media.media).toBeTruthy();
    expect(doc.assets[media.media!].mime).toBe("video/quicktime");
    expect(warnings.filter(w => w === "slide.image")).toHaveLength(1);
  });

  it("OLE：graphicFrame 的 oleObj 带 p:pic 预览图（EMF）时解析为 SlideOle 且不告警 unsupported", () => {
    const emfBytes = makeEmfBytes();
    const oleXml = `
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="110" name="对象 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="952500" y="1905000"/><a:ext cx="1905000" cy="952500"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/presentationml/2006/ole">
          <p:oleObj spid="_x0000_s1025" name="Sheet" progId="Excel.Sheet.12">
            <p:embed/>
            <p:pic>
              <p:nvPicPr><p:cNvPr id="111" name="预览"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
              <p:blipFill><a:blip r:embed="rId41"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
              <p:spPr><a:xfrm><a:off x="952500" y="1905000"/><a:ext cx="1905000" cy="952500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
            </p:pic>
          </p:oleObj>
        </a:graphicData></a:graphic>
      </p:graphicFrame>`;
    const { doc, warnings } = parseSample({
      slide2Extra: oleXml,
      slide2RelsExtra: [["rId41", "image", "../media/preview.emf"]],
      extraFiles: { "ppt/media/preview.emf": emfBytes }
    });
    const ole = findById(doc.pages[1], "110") as SlideOle;
    expect(ole.kind).toBe("ole");
    expect(ole.progId).toBe("Excel.Sheet.12");
    expect(ole.name).toBe("对象 1");
    expect(ole.asset).toBeTruthy();
    expect(doc.assets[ole.asset!].mime).toBe("image/x-emf");
    expect(doc.assets[ole.asset!].data).toEqual(emfBytes);
    expect(ole.x).toBeCloseTo(100, 5);
    expect(ole.y).toBeCloseTo(200, 5);
    expect(ole.w).toBeCloseTo(200, 5);
    expect(ole.h).toBeCloseTo(100, 5);
    expect(warnings).not.toContain("slide.unsupported");
    expect(warnings.filter(w => w === "slide.image")).toHaveLength(1);
  });

  it("OLE：mc:AlternateContent 包裹 graphicFrame 与 oleObj 内 AlternateContent 预览均可取到；无预览时 slide.unsupported 一次", () => {
    const emfBytes = makeEmfBytes();
    const oleFrame = (id: number, rid: string) => `
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="${id}" name="对象 ${id}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/presentationml/2006/ole">
          <p:oleObj progId="Word.Document.12">
            <p:embed/>
            <p:pic>
              <p:nvPicPr><p:cNvPr id="${id + 1}" name="预览"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
              <p:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
              <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
            </p:pic>
          </p:oleObj>
        </a:graphicData></a:graphic>
      </p:graphicFrame>`;
    const xml = `
      <mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">
        <mc:Choice Requires="v"><p:sp>
          <p:nvSpPr><p:cNvPr id="118" name="Choice 占位"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="111111"/></a:solidFill></p:spPr>
        </p:sp></mc:Choice>
        <mc:Fallback>${oleFrame(112, "rId42")}</mc:Fallback>
      </mc:AlternateContent>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="114" name="对象 114"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/presentationml/2006/ole">
          <p:oleObj progId="Excel.Sheet.12">
            <p:embed/>
            <mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">
              <mc:Choice Requires="v">
                <p:pic>
                  <p:nvPicPr><p:cNvPr id="115" name="预览"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
                  <p:blipFill><a:blip r:embed="rId43"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
                  <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
                </p:pic>
              </mc:Choice>
              <mc:Fallback/>
            </mc:AlternateContent>
          </p:oleObj>
        </a:graphicData></a:graphic>
      </p:graphicFrame>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="113" name="对象 113"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/presentationml/2006/ole">
          <p:oleObj progId="Package"><p:embed/></p:oleObj>
        </a:graphicData></a:graphic>
      </p:graphicFrame>`;
    const { doc, warnings } = parseSample({
      slide2Extra: xml,
      slide2RelsExtra: [
        ["rId42", "image", "../media/preview.emf"],
        ["rId43", "image", "../media/preview2.emf"]
      ],
      extraFiles: {
        "ppt/media/preview.emf": emfBytes,
        "ppt/media/preview2.emf": emfBytes
      }
    });
    const page = doc.pages[1];
    const oleAc = findById(page, "112") as SlideOle;
    expect(oleAc.kind).toBe("ole");
    expect(oleAc.asset).toBeTruthy();
    expect(doc.assets[oleAc.asset!].mime).toBe("image/x-emf");
    const oleInner = findById(page, "114") as SlideOle;
    expect(oleInner.kind).toBe("ole");
    expect(oleInner.asset).toBeTruthy();
    expect(doc.assets[oleInner.asset!].mime).toBe("image/x-emf");
    // 完全无预览图的 OLE：保持 SlideOle（asset 缺省）并告警 slide.unsupported 一次
    const oleNone = findById(page, "113") as SlideOle;
    expect(oleNone.kind).toBe("ole");
    expect(oleNone.asset).toBeUndefined();
    expect(warnings.filter(w => w === "slide.unsupported")).toHaveLength(1);
  });

  it("组合形状：子元素保留组合内坐标并附带 groupTransform", () => {
    const { doc } = parseSample();
    const page = doc.pages[1];
    const child = findById(page, "51") as SlideShape;
    expect(child).toBeTruthy();
    // 子元素保留 chOff 坐标系内的原始位置/尺寸
    expect(child.x).toBeCloseTo(100, 5);
    expect(child.y).toBeCloseTo(50, 5);
    expect(child.w).toBeCloseTo(200, 5);
    expect(child.h).toBeCloseTo(100, 5);
    // 组变换：off(100,100) + chOff(0,0)，ext 200x100 / chExt 400x200 → 缩放 0.5
    expect(child.groupTransform).toEqual({ a: 0.5, b: 0, c: 0, d: 0.5, e: 100, f: 100 });
    expect(child.fill).toBe("#112233");
  });

  it("图表 / SmartArt 解析为对应元素（不再降级为占位框）", () => {
    const { doc, warnings } = parseSample();
    const page = doc.pages[1];
    const chart = findById(page, "60")!;
    expect(chart.kind).toBe("chart");
    expect(chart.x).toBeCloseTo(100, 5);
    expect(chart.w).toBeCloseTo(200, 5);
    // 标题与系列名位于 chartSpace 深层缓存（c:title/c:tx/c:rich/a:p/a:r/a:t 与 c:ser/c:tx/c:strRef/c:strCache/c:pt/c:v）
    expect((chart as { chartType?: string }).chartType).toBe("barChart");
    expect((chart as { title?: string }).title).toBe("销售趋势");
    expect((chart as { seriesSummary?: string[] }).seriesSummary).toEqual(["一季度", "二季度"]);
    const dgm = findById(page, "61")!;
    expect(dgm.kind).toBe("diagram");
    // SmartArt 文本位于 dgm:ptLst/dgm:pt/dgm:t/a:p/a:r/a:t，需递归收集
    expect((dgm as { label?: string }).label).toBe("收集 分析");
    expect(warnings).not.toContain("slide.chart");
    expect(warnings).not.toContain("slide.smartart");
  });

  it("图表规格与 SmartArt 文本回退：spec 解析、引用不误报、blocks 布局", () => {
    const { doc, warnings } = parseSample();
    const page = doc.pages[1];
    const chart = findById(page, "60") as SlideChart;
    expect(chart.spec?.kind).toBe("bar");
    expect(chart.spec?.rawType).toBe("barChart");
    expect(chart.spec?.title).toBe("销售趋势");
    expect(chart.spec?.series.map(s => s.name)).toEqual(["一季度", "二季度"]);
    expect(chart.spec?.series[0].ref?.nameF).toBe("Sheet1!$B$1");
    // 只有名称引用、无数值缓存：存在引用公式时不误报 chart.data；旧的 slide.chart 不再出现
    expect(warnings).not.toContain("chart.data");
    expect(warnings).not.toContain("slide.chart");
    const dgm = findById(page, "61") as SlideDiagram;
    expect(dgm.elements).toBeUndefined();
    expect(dgm.blocks?.map(b => b.text)).toEqual(["收集", "分析"]);
    expect(warnings).not.toContain("slide.smartart");
  });

  it("SmartArt drawing part 解析为形状；图表 rels（style/colors）回填背景与调色板", () => {
    const { doc } = parseSample({ drawing: true });
    const page = doc.pages[1];
    const dgm = findById(page, "61") as SlideDiagram;
    expect(dgm.elements?.length).toBe(2);
    expect(dgm.elements?.map(e => e.kind)).toEqual(["shape", "shape"]);
    expect(dgm.elements?.map(e => e.name)).toEqual(["节点1", "节点2"]);
    const chart = findById(page, "60") as SlideChart;
    expect(chart.spec?.background).toBe("#F5F7FA");
    expect(chart.spec?.palette?.slice(0, 2)).toEqual(["3366FF", "22AA66"]);
  });

  it("AlternateContent 取 Fallback 分支；渐变背景解析为 backgroundGradient", () => {
    const { doc } = parseSample();
    const page = doc.pages[1];
    const texts = page.elements.filter(e => e.kind === "shape").map(e => allText((e as SlideShape).text));
    expect(texts).toContain("Fallback文本");
    expect(texts).not.toContain("Choice文本");
    expect(page.backgroundGradient).toEqual({
      kind: "linear",
      stops: [
        { pos: 0, color: "#102030" },
        { pos: 1, color: "#405060" }
      ],
      angleDeg: 180,
      from: "#102030",
      to: "#405060"
    });
  });

  it("effectLst：形状 spPr 与 run rPr 的 outerShdw / glow / innerShdw 进入模型（主题色、alpha、EMU→px）", () => {
    const fxXml = `
      <p:sp>
        <p:nvSpPr><p:cNvPr id="111" name="阴影形状"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="476250"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
          <a:solidFill><a:srgbClr val="336699"/></a:solidFill>
          <a:effectLst>
            <a:outerShdw blurRad="76200" dist="38100" dir="2700000" algn="tl" rotWithShape="1"><a:schemeClr val="accent1"><a:alpha val="50000"/></a:schemeClr></a:outerShdw>
            <a:innerShdw blurRad="25400" dist="12700" dir="5400000"><a:srgbClr val="000000"><a:alpha val="40000"/></a:srgbClr></a:innerShdw>
            <a:glow rad="127000"><a:srgbClr val="FFAA00"><a:alpha val="75000"/></a:srgbClr></a:glow>
          </a:effectLst>
        </p:spPr>
        <p:txBody>
          <a:bodyPr/><a:lstStyle/>
          <a:p><a:r>
            <a:rPr lang="zh-CN" sz="1600">
              <a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>
              <a:effectLst>
                <a:outerShdw blurRad="38100" dist="19050" dir="0"><a:schemeClr val="accent2"><a:alpha val="60000"/></a:schemeClr></a:outerShdw>
              </a:effectLst>
            </a:rPr>
            <a:t>发光字</a:t>
          </a:r></a:p>
        </p:txBody>
      </p:sp>`;
    const { doc, warnings } = parseSample({ slide2Extra: fxXml });
    const shape = findById(doc.pages[1], "111") as SlideShape;
    expect(shape.kind).toBe("shape");
    // 形状 effects：主题色 accent1 = #3366FF、accent2 = #FF6600；EMU 换算 1px = 9525 EMU；dir 单位 1/60000 度
    const fx = shape.effects!;
    expect(fx.outerShdw).toBeTruthy();
    expect(fx.outerShdw!.blurPx).toBeCloseTo(8, 5);
    expect(fx.outerShdw!.distPx).toBeCloseTo(4, 5);
    expect(fx.outerShdw!.dirDeg).toBeCloseTo(45, 5);
    expect(fx.outerShdw!.color).toBe("#3366FF");
    expect(fx.outerShdw!.alpha).toBeCloseTo(0.5, 5);
    expect(fx.innerShdw).toBeTruthy();
    expect(fx.innerShdw!.blurPx).toBeCloseTo(25400 / 9525, 5);
    expect(fx.innerShdw!.distPx).toBeCloseTo(12700 / 9525, 5);
    expect(fx.innerShdw!.dirDeg).toBeCloseTo(90, 5);
    expect(fx.innerShdw!.color).toBe("#000000");
    expect(fx.innerShdw!.alpha).toBeCloseTo(0.4, 5);
    expect(fx.glow).toBeTruthy();
    expect(fx.glow!.radPx).toBeCloseTo(127000 / 9525, 5);
    expect(fx.glow!.color).toBe("#FFAA00");
    expect(fx.glow!.alpha).toBeCloseTo(0.75, 5);
    // run effects：rPr 下 effectLst 进入 run 模型（主题色 accent2 与 alpha）
    const run = shape.text!.paragraphs[0].runs[0];
    expect(run.text).toBe("发光字");
    expect(run.effects?.outerShdw).toBeTruthy();
    expect(run.effects!.outerShdw!.blurPx).toBeCloseTo(4, 5);
    expect(run.effects!.outerShdw!.distPx).toBeCloseTo(2, 5);
    expect(run.effects!.outerShdw!.dirDeg).toBeCloseTo(0, 5);
    expect(run.effects!.outerShdw!.color).toBe("#FF6600");
    expect(run.effects!.outerShdw!.alpha).toBeCloseTo(0.6, 5);
    // 全部 run 效果一致时同时提升为文本体级缺省效果
    expect(shape.text!.effects?.outerShdw?.color).toBe("#FF6600");
    expect(warnings.filter(w => w === "slide.image")).toHaveLength(1); // 仅既有坏图 rId3
  });

  it("parseDeck 按容器分发；非幻灯片容器抛 UNSUPPORTED_FORMAT；缺少 presentation.xml 抛 CORRUPT", () => {
    const warnings: string[] = [];
    const doc = parseDeck(toArrayBuffer(buildMinimalPptx()), createCtx(warnings));
    expect(doc.pages).toHaveLength(3);
    expect(() => parseDeck(toArrayBuffer(buildZip({ "readme.txt": "x" })), createCtx())).toThrowError(
      expect.objectContaining({ code: "UNSUPPORTED_FORMAT" })
    );
    expect(() =>
      parsePptx(new ZipArchive(toArrayBuffer(buildZip({ "ppt/other.xml": "<x/>" }))), createCtx())
    ).toThrowError(expect.objectContaining({ code: "CORRUPT" }));
  });

  it("p:bg 的图片填充解析为 backgroundImage；母版背景图作为回退且不覆盖幻灯片自身背景", () => {
    const bgImageXml = `<p:bg><p:bgPr><a:blipFill dpi="0" rotWithShape="1"><a:blip r:embed="rIdBg"><a:lum/></a:blip><a:srcRect/><a:stretch><a:fillRect/></a:stretch></a:blipFill><a:effectLst/></p:bgPr></p:bg>`;
    const slide1WithBg = SLIDE1.replace("<p:cSld>", `<p:cSld>${bgImageXml}`);
    const { doc } = parseSample({
      slide1Xml: slide1WithBg,
      slide1RelsExtra: [["rIdBg", "image", "../media/bg-slide.png"]],
      extraFiles: { "ppt/media/bg-slide.png": PNG_1X1 }
    });
    const page0 = doc.pages[0];
    expect(page0.backgroundImage).toEqual({ asset: expect.any(String), mode: "stretch" });
    expect(doc.assets[page0.backgroundImage!.asset].mime).toBe("image/png");

    // 仅母版带图片背景：无自身背景的页继承母版背景图，带渐变背景的页仍用自身背景
    const masterWithBg = MASTER.replace("<p:cSld>", `<p:cSld>${bgImageXml}`);
    const masterRes = parseSample({
      masterXml: masterWithBg,
      masterRelsExtra: [["rIdBg", "image", "../media/bg-master.png"]],
      extraFiles: { "ppt/media/bg-master.png": PNG_1X1 }
    });
    expect(masterRes.doc.pages[0].backgroundImage).toEqual({ asset: expect.any(String), mode: "stretch" });
    expect(masterRes.doc.assets[masterRes.doc.pages[0].backgroundImage!.asset].mime).toBe("image/png");
    expect(masterRes.doc.pages[1].backgroundImage).toBeUndefined();
    expect(masterRes.doc.pages[1].backgroundGradient).toBeTruthy();
  });

  it("showMasterSp：版式 0 不显示母版形状但保留版式形状；幻灯片 0 同时隐藏版式与母版形状", () => {
    const layoutDecor = `<p:sp>
        <p:nvSpPr><p:cNvPr id="90" name="版式装饰"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="457200"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="00FF00"/></a:solidFill></p:spPr>
      </p:sp>`;
    const layoutNoMaster = LAYOUT.replace('preserve="1"', 'preserve="1" showMasterSp="0"').replace("</p:spTree>", `${layoutDecor}</p:spTree>`);
    const names = (page: { elements: SlideElement[] }) => page.elements.filter(e => e.kind === "shape").map(e => (e as SlideShape).name);

    const layoutRes = parseSample({ layoutXml: layoutNoMaster });
    expect(names(layoutRes.doc.pages[0])).toContain("版式装饰");
    expect(names(layoutRes.doc.pages[0])).not.toContain("母版装饰");

    const slideNoMaster = SLIDE1.replace(`<p:sld ${NS}>`, `<p:sld ${NS} showMasterSp="0">`);
    const slideRes = parseSample({ layoutXml: layoutNoMaster, slide1Xml: slideNoMaster });
    expect(names(slideRes.doc.pages[0])).not.toContain("版式装饰");
    expect(names(slideRes.doc.pages[0])).not.toContain("母版装饰");

    // 默认（未声明 showMasterSp）仍显示母版装饰
    expect(names(parseSample().doc.pages[0])).toContain("母版装饰");
  });

  it("a:grpFill 引用最近一层组的 grpSpPr 填充（嵌套继承），显式填充优先", () => {
    const grpXml = `
      <p:grpSp>
        <p:nvGrpSpPr><p:cNvPr id="130" name="箭头组"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
        <p:grpSpPr>
          <a:xfrm><a:off x="523874" y="394421"/><a:ext cx="344486" cy="320676"/><a:chOff x="523874" y="394421"/><a:chExt cx="344486" cy="320676"/></a:xfrm>
          <a:solidFill><a:schemeClr val="bg1"/></a:solidFill>
        </p:grpSpPr>
        <p:sp>
          <p:nvSpPr><p:cNvPr id="131" name="燕尾 1"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="523874" y="394423"/><a:ext cx="172243" cy="320675"/></a:xfrm><a:prstGeom prst="chevron"><a:avLst/></a:prstGeom><a:grpFill/></p:spPr>
          <p:style><a:lnRef idx="2"><a:schemeClr val="accent1"/></a:lnRef><a:fillRef idx="1"><a:schemeClr val="accent1"/></a:fillRef><a:effectRef idx="0"><a:schemeClr val="accent1"/></a:effectRef><a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></p:style>
        </p:sp>
        <p:sp>
          <p:nvSpPr><p:cNvPr id="132" name="燕尾 2"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="696117" y="394422"/><a:ext cx="172243" cy="320675"/></a:xfrm><a:prstGeom prst="chevron"><a:avLst/></a:prstGeom><a:grpFill/></p:spPr>
        </p:sp>
        <p:sp>
          <p:nvSpPr><p:cNvPr id="133" name="自填色"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="700000" y="394422"/><a:ext cx="100000" cy="320675"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></p:spPr>
        </p:sp>
        <p:grpSp>
          <p:nvGrpSpPr><p:cNvPr id="140" name="内层组"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
          <p:grpSpPr><a:xfrm><a:off x="523874" y="394422"/><a:ext cx="172243" cy="320675"/><a:chOff x="523874" y="394422"/><a:chExt cx="172243" cy="320675"/></a:xfrm></p:grpSpPr>
          <p:sp>
            <p:nvSpPr><p:cNvPr id="141" name="内层燕尾"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
            <p:spPr><a:xfrm><a:off x="523874" y="394423"/><a:ext cx="172243" cy="320675"/></a:xfrm><a:prstGeom prst="chevron"><a:avLst/></a:prstGeom><a:grpFill/></p:spPr>
          </p:sp>
        </p:grpSp>
      </p:grpSp>`;
    const { doc } = parseSample({ slide2Extra: grpXml });
    const page = doc.pages[1];
    // bg1 → lt1 = FFFFFF（主题白），而不是 p:style 的 accent1(#3366FF)
    expect((findById(page, "131") as SlideShape).fill).toBe("#FFFFFF");
    expect((findById(page, "132") as SlideShape).fill).toBe("#FFFFFF");
    expect((findById(page, "133") as SlideShape).fill).toBe("#FF0000");
    expect((findById(page, "141") as SlideShape).fill).toBe("#FFFFFF");
  });

  it("Wingdings 项目符号字符映射为通用 Unicode 符号（n→■、l→●、u→◆、Ø→➢），普通字体保留原字符", () => {
    const bulletXml = `
      <p:sp>
        <p:nvSpPr><p:cNvPr id="150" name="符号项目符号"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        <p:txBody>
          <a:bodyPr/>
          <a:lstStyle/>
          <a:p><a:pPr><a:buFont typeface="Wingdings"/><a:buChar char="n"/></a:pPr><a:r><a:t>方块</a:t></a:r></a:p>
          <a:p><a:pPr><a:buFont typeface="Wingdings"/><a:buChar char="l"/></a:pPr><a:r><a:t>圆点</a:t></a:r></a:p>
          <a:p><a:pPr><a:buFont typeface="Wingdings"/><a:buChar char="u"/></a:pPr><a:r><a:t>菱形</a:t></a:r></a:p>
          <a:p><a:pPr><a:buFont typeface="Wingdings"/><a:buChar char="Ø"/></a:pPr><a:r><a:t>箭头</a:t></a:r></a:p>
          <a:p><a:pPr><a:buFont typeface="Arial"/><a:buChar char="•"/></a:pPr><a:r><a:t>普通圆点</a:t></a:r></a:p>
          <a:p><a:pPr><a:buFont typeface="Wingdings"/><a:buChar char="a"/></a:pPr><a:r><a:t>未映射</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>`;
    const { doc } = parseSample({ slide2Extra: bulletXml });
    const shape = findById(doc.pages[1], "150") as SlideShape;
    const chars = shape.text!.paragraphs.map(p => p.bulletChar);
    expect(chars).toEqual(["■", "●", "◆", "➢", "•", "•"]);
  });

  it("项目符号颜色 buClr、Wingdings p→■、文字渐变首色标与渐变线条取最不透明端", () => {
    const colorXml = `
      <p:sp>
        <p:nvSpPr><p:cNvPr id="151" name="彩色符号与渐变文字"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        <p:txBody>
          <a:bodyPr/>
          <a:lstStyle/>
          <a:p>
            <a:pPr>
              <a:buClr><a:srgbClr val="C00000"/></a:buClr>
              <a:buFont typeface="Wingdings"/>
              <a:buChar char="p"/>
            </a:pPr>
            <a:r>
              <a:rPr lang="zh-CN" sz="1600" b="1">
                <a:gradFill>
                  <a:gsLst>
                    <a:gs pos="49000"><a:srgbClr val="FFFFFF"/></a:gs>
                    <a:gs pos="100000"><a:srgbClr val="A6A6A6"/></a:gs>
                  </a:gsLst>
                  <a:lin ang="5400000" scaled="1"/>
                </a:gradFill>
              </a:rPr>
              <a:t>成功案例</a:t>
            </a:r>
          </a:p>
        </p:txBody>
      </p:sp>
      <p:cxnSp>
        <p:nvCxnSpPr><p:cNvPr id="152" name="渐变虚线"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr>
        <p:spPr>
          <a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="1"/></a:xfrm>
          <a:prstGeom prst="line"><a:avLst/></a:prstGeom>
          <a:ln>
            <a:gradFill>
              <a:gsLst>
                <a:gs pos="100000"><a:schemeClr val="bg1"><a:alpha val="44000"/></a:schemeClr></a:gs>
                <a:gs pos="0"><a:schemeClr val="bg1"><a:alpha val="0"/></a:schemeClr></a:gs>
              </a:gsLst>
              <a:lin ang="10800000" scaled="0"/>
            </a:gradFill>
            <a:prstDash val="dash"/>
          </a:ln>
        </p:spPr>
      </p:cxnSp>`;
    const { doc } = parseSample({ slide2Extra: colorXml });
    const shape = findById(doc.pages[1], "151") as SlideShape;
    const para = shape.text!.paragraphs[0];
    expect(para.bullet).toBe(true);
    expect(para.bulletChar).toBe("■");
    expect(para.bulletColor).toBe("#C00000");
    expect(para.runs[0].color).toBe("#FFFFFF");
    const line = findById(doc.pages[1], "152") as SlideShape;
    expect(line.line?.color).toBe("rgba(255, 255, 255, 0.44)");
    expect(line.line?.dash).toBe("dash");
  });

  it("run 同时声明 latin 与 ea 字体（含主题引用）：run.font 取 latin、run.fontEa 取 ea", () => {
    const fontXml = `
      <p:sp>
        <p:nvSpPr><p:cNvPr id="160" name="中西文字体"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="9144000" cy="685800"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        <p:txBody>
          <a:bodyPr/>
          <a:lstStyle/>
          <a:p>
            <a:r>
              <a:rPr lang="zh-CN" sz="2800" b="1"><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/></a:rPr>
              <a:t>迫切需要“新”方法</a:t>
            </a:r>
          </a:p>
          <a:p>
            <a:r>
              <a:rPr lang="zh-CN" sz="1800"><a:latin typeface="Arial"/><a:ea typeface="Microsoft YaHei"/></a:rPr>
              <a:t>显式字体</a:t>
            </a:r>
          </a:p>
        </p:txBody>
      </p:sp>`;
    const { doc } = parseSample({ slide2Extra: fontXml });
    const shape = findById(doc.pages[1], "160") as SlideShape;
    const runs = shape.text!.paragraphs.map(p => p.runs[0]);
    // 主题 minorFont：latin = Test Minor、ea = 测试宋体
    expect(runs[0].font).toBe("Test Minor");
    expect(runs[0].fontEa).toBe("测试宋体");
    expect(runs[1].font).toBe("Arial");
    expect(runs[1].fontEa).toBe("Microsoft YaHei");
  });
});
