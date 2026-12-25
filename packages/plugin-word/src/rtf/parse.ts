import { OpenLoomFileViewerError, twipToPx, type ParseContext } from "@open-loom.com/fileviewer-core";
import {
  DEFAULT_PAGE,
  type DocBlock,
  type DocBorder,
  type DocDocument,
  type DocParagraph,
  type DocRun,
  type DocTableBorders,
  type DocTableCell,
  type DocTableRow
} from "../model";

const DEFAULT_SIZE_PT = 10.5;
const DEFAULT_COLOR = "#000000";
const DEFAULT_CODEPAGE = 1252;

const IGNORED_DESTINATIONS = new Set([
  "stylesheet",
  "info",
  "pict",
  "object",
  "objdata",
  "header",
  "headerl",
  "headerr",
  "headerf",
  "footer",
  "footerl",
  "footerr",
  "footerf",
  "footnote",
  "annotation",
  "listtable",
  "listoverridetable",
  "listnames",
  "revtbl",
  "rsidtbl",
  "generator",
  "themedata",
  "colorschememapping",
  "latentstyles",
  "datastore",
  "xmlnstbl",
  "shpinst",
  "shprslt",
  "shp",
  "nonshppict",
  "shppict",
  "mmathPr",
  "pgdsctbl",
  "filetbl",
  "fldinst",
  "bkmkstart",
  "bkmkend"
]);

const UNDERLINE_VARIANTS = new Set([
  "ul",
  "uldb",
  "uld",
  "uldash",
  "uldashd",
  "uldashdd",
  "ulth",
  "ulw",
  "ulwave",
  "ulhwave",
  "ulhair",
  "ulh",
  "ulnone"
]);

/** RTF 魔数判定：允许 UTF-8 BOM 与开头空白，要求以 `{\rtf` 起始 */
export function isRtf(buf: ArrayBuffer): boolean {
  try {
    const bytes = new Uint8Array(buf, 0, Math.min(buf.byteLength, 64));
    let i = 0;
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) i = 3;
    while (i < bytes.length && (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0a || bytes[i] === 0x0d)) i++;
    const sig = "{\\rtf";
    if (i + sig.length > bytes.length) return false;
    for (let j = 0; j < sig.length; j++) {
      if (bytes[i + j] !== sig.charCodeAt(j)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

interface CharState {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  sizeHalfPt: number;
  colorIndex: number;
  highlightIndex: number;
  fontIndex: number;
  baseline: "super" | "sub" | null;
  hidden: boolean;
}

interface ParaState {
  align?: "left" | "center" | "right" | "justify";
  marginLeftTw?: number;
  marginRightTw?: number;
  firstLineTw?: number;
  spaceBeforeTw?: number;
  spaceAfterTw?: number;
  slVal?: number;
  slMult?: number;
  pageBreakBefore?: boolean;
}

type Destination = "body" | "fonttbl" | "colortbl" | "ignored";

interface GroupState {
  char: CharState;
  para: ParaState;
  ucSkip: number;
  pendingSkip: number;
  destination: Destination;
  starPending: boolean;
}

interface RunStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  sizePt?: number;
  color?: string;
  highlight?: string;
  font?: string;
  baseline?: "super" | "sub";
}

function defaultChar(): CharState {
  return {
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    sizeHalfPt: Math.round(DEFAULT_SIZE_PT * 2),
    colorIndex: 0,
    highlightIndex: 0,
    fontIndex: -1,
    baseline: null,
    hidden: false
  };
}

function cloneChar(c: CharState): CharState {
  return { ...c };
}

function clonePara(p: ParaState): ParaState {
  return { ...p };
}

function styleKey(s: RunStyle): string {
  return [
    s.bold ? "1" : "0",
    s.italic ? "1" : "0",
    s.underline ? "1" : "0",
    s.strike ? "1" : "0",
    s.sizePt ?? "",
    s.color ?? "",
    s.highlight ?? "",
    s.font ?? "",
    s.baseline ?? ""
  ].join("|");
}

function rgbHex(r: number, g: number, b: number): string {
  const to2 = (n: number): string => {
    const v = Math.max(0, Math.min(255, Math.round(n)));
    return (v < 16 ? "0" : "") + v.toString(16);
  };
  return `#${to2(r)}${to2(g)}${to2(b)}`;
}

function labelForCodepage(cp: number): string {
  switch (cp) {
    case 936:
      return "gbk";
    case 950:
      return "big5";
    case 932:
      return "shift_jis";
    case 949:
      return "euc-kr";
    case 65001:
      return "utf-8";
    case 10000:
      return "macintosh";
    case 874:
      return "windows-874";
    case 1250:
      return "windows-1250";
    case 1251:
      return "windows-1251";
    case 1253:
      return "windows-1253";
    case 1254:
      return "windows-1254";
    case 1255:
      return "windows-1255";
    case 1256:
      return "windows-1256";
    case 1257:
      return "windows-1257";
    case 1258:
      return "windows-1258";
    default:
      return "windows-1252";
  }
}

/** RTF 字体 \fcharset 到 Windows 代码页的映射 */
function charsetToCodepage(charset: number): number | null {
  switch (charset) {
    case 77:
      return 10000;
    case 128:
      return 932;
    case 129:
      return 949;
    case 134:
      return 936;
    case 136:
      return 950;
    case 161:
      return 1253;
    case 162:
      return 1254;
    case 163:
      return 1258;
    case 177:
      return 1255;
    case 178:
      return 1256;
    case 186:
      return 1257;
    case 204:
      return 1251;
    case 222:
      return 874;
    case 238:
      return 1250;
    default:
      return null;
  }
}

function createDecoder(cp: number): TextDecoder | null {
  const labels = [labelForCodepage(cp), "windows-1252", "utf-8"];
  for (const label of labels) {
    try {
      return new TextDecoder(label);
    } catch {
      /* 尝试下一个可用的解码器 */
    }
  }
  return null;
}

function makeTableBorders(): DocTableBorders {
  const border = (): DocBorder => ({ color: "#bfbfbf", widthPx: 1 });
  return {
    top: border(),
    bottom: border(),
    left: border(),
    right: border(),
    insideH: border(),
    insideV: border()
  };
}

/** 解析 RTF 文本为统一 DocDocument（纯数据，不依赖 DOM，可在 Worker 中运行） */
export function parseRtf(buf: ArrayBuffer, ctx: ParseContext): DocDocument {
  ctx.throwIfAborted();
  const bytes = new Uint8Array(buf);
  if (!isRtf(buf)) {
    throw new OpenLoomFileViewerError("UNSUPPORTED_FORMAT", "不是受支持的 RTF 文档");
  }
  ctx.progress(0, "解析 RTF");

  let codepage = DEFAULT_CODEPAGE;
  let codepageExplicit = false;
  let defaultFontIndex = 0;
  const decoderCache = new Map<number, TextDecoder | null>();

  let pageWidthPx = DEFAULT_PAGE.widthPx;
  let pageHeightPx = DEFAULT_PAGE.heightPx;
  let marginTopPx = DEFAULT_PAGE.marginPx;
  let marginRightPx = DEFAULT_PAGE.marginPx;
  let marginBottomPx = DEFAULT_PAGE.marginPx;
  let marginLeftPx = DEFAULT_PAGE.marginPx;

  const colors: (string | undefined)[] = [undefined];
  let colorEntriesParsed = 0;
  let colR = 0;
  let colG = 0;
  let colB = 0;
  let colSeen = false;

  const fonts: ({ name: string; charset: number } | undefined)[] = [];
  let fontIndex = -1;
  let fontText = "";
  let fontCharset = 0;

  const blocks: DocBlock[] = [];
  let runs: DocRun[] = [];
  let lastRunStyleKey: string | null = null;
  let pendingBytes: number[] = [];

  let tableActive = false;
  let buildingRow = false;
  let tableRows: DocTableRow[] = [];
  let rowCells: DocTableCell[] = [];
  let cellBlocks: DocBlock[] = [];
  let cellBoundaries: number[] = [];
  let rowHeightTw: number | null = null;

  let warnedPict = false;
  let warnedObject = false;

  const stack: GroupState[] = [
    {
      char: defaultChar(),
      para: {},
      ucSkip: 1,
      pendingSkip: 0,
      destination: "body",
      starPending: false
    }
  ];

  const current = (): GroupState => stack[stack.length - 1];

  function getDecoder(cp: number): TextDecoder | null {
    if (decoderCache.has(cp)) return decoderCache.get(cp) ?? null;
    const dec = createDecoder(cp);
    decoderCache.set(cp, dec);
    return dec;
  }

  function textCodepage(): number {
    const st = current();
    if (st.destination === "fonttbl") {
      if (fontIndex >= 0) {
        const cp = charsetToCodepage(fontCharset);
        if (cp !== null) return cp;
      }
      return codepage;
    }
    const fi = st.char.fontIndex >= 0 ? st.char.fontIndex : defaultFontIndex;
    const font = fi >= 0 ? fonts[fi] : undefined;
    if (font) {
      const cp = charsetToCodepage(font.charset);
      if (cp !== null) return cp;
      // \fcharset0/1 表示 ANSI 字符集：东亚文档里 Word 仍按单字节西文（如 \"93 为左引号）处理
      if (font.charset === 0 || font.charset === 1) return 1252;
    }
    return codepage;
  }

  function decodeBytes(list: number[]): string {
    if (list.length === 0) return "";
    const u8 = new Uint8Array(list.length);
    for (let i = 0; i < list.length; i++) u8[i] = list[i];
    const dec = getDecoder(textCodepage());
    if (!dec) return new TextDecoder("utf-8").decode(u8);
    try {
      return dec.decode(u8);
    } catch {
      return "";
    }
  }

  function resetColorState(): void {
    colR = 0;
    colG = 0;
    colB = 0;
    colSeen = false;
  }

  function finalizeColorEntry(): void {
    // 颜色表开头紧随 \colortbl 的分号表示自动色（索引 0）；若首个条目直接是 RGB 则按索引 0 处理
    if (!colSeen && colors.length === 1 && colorEntriesParsed === 0) {
      colorEntriesParsed++;
      colors[0] = undefined;
      resetColorState();
      return;
    }
    if (colors.length === 1 && colorEntriesParsed === 0) {
      colorEntriesParsed++;
      colors[0] = rgbHex(colR, colG, colB);
      resetColorState();
      return;
    }
    colors.push(colSeen ? rgbHex(colR, colG, colB) : undefined);
    colorEntriesParsed++;
    resetColorState();
  }

  function finalizeFontEntry(): void {
    if (fontIndex >= 0) {
      fonts[fontIndex] = { name: fontText.trim(), charset: fontCharset };
      fontIndex = -1;
      fontText = "";
      fontCharset = 0;
    }
  }

  function runStyle(c: CharState): RunStyle {
    const style: RunStyle = { sizePt: c.sizeHalfPt / 2 };
    if (c.bold) style.bold = true;
    if (c.italic) style.italic = true;
    if (c.underline) style.underline = true;
    if (c.strike) style.strike = true;
    const color = c.colorIndex >= 0 ? colors[c.colorIndex] : undefined;
    if (color) style.color = color;
    const highlight = c.highlightIndex > 0 ? colors[c.highlightIndex] : undefined;
    if (highlight) style.highlight = highlight;
    const fi = c.fontIndex >= 0 ? c.fontIndex : defaultFontIndex;
    const font = fi >= 0 ? fonts[fi]?.name : undefined;
    if (font) style.font = font;
    if (c.baseline) style.baseline = c.baseline;
    return style;
  }

  function appendBodyRun(text: string): void {
    if (!text) return;
    const style = runStyle(current().char);
    const key = styleKey(style);
    if (runs.length > 0 && lastRunStyleKey === key) {
      runs[runs.length - 1].text += text;
    } else {
      runs.push({ text, ...style });
      lastRunStyleKey = key;
    }
  }

  function appendDecodedText(text: string): void {
    if (!text) return;
    const st = current();
    if (st.destination === "body") {
      if (st.char.hidden) return;
      appendBodyRun(text);
    } else if (st.destination === "fonttbl") {
      fontText += text;
    }
  }

  function flushPendingText(): void {
    if (pendingBytes.length === 0) return;
    const list = pendingBytes;
    pendingBytes = [];
    appendDecodedText(decodeBytes(list));
  }

  function pushTextByte(b: number): void {
    const st = current();
    if (st.destination === "ignored") return;
    if (st.pendingSkip > 0) {
      st.pendingSkip--;
      return;
    }
    pendingBytes.push(b);
  }

  function appendControlText(text: string): void {
    const st = current();
    if (st.pendingSkip > 0) {
      st.pendingSkip--;
      return;
    }
    appendDecodedText(text);
  }

  function resetParagraphRuns(): void {
    runs = [];
    lastRunStyleKey = null;
  }

  function makeParagraph(list: DocRun[]): DocParagraph {
    const p: DocParagraph = {
      kind: "paragraph",
      runs: list,
      defaultSizePt: DEFAULT_SIZE_PT,
      defaultColor: DEFAULT_COLOR
    };
    const ps = current().para;
    if (ps.align) p.align = ps.align;
    if (ps.marginLeftTw !== undefined) p.marginLeftPx = twipToPx(ps.marginLeftTw);
    if (ps.marginRightTw !== undefined) p.marginRightPx = twipToPx(ps.marginRightTw);
    if (ps.firstLineTw !== undefined) p.firstLinePx = twipToPx(ps.firstLineTw);
    if (ps.spaceBeforeTw !== undefined) p.spaceBeforePt = ps.spaceBeforeTw / 20;
    if (ps.spaceAfterTw !== undefined) p.spaceAfterPt = ps.spaceAfterTw / 20;
    if (ps.slVal !== undefined) {
      if (ps.slMult === 1) {
        p.lineSpacing = Math.abs(ps.slVal) / 240 || 1;
      } else {
        p.lineSpacingPt = Math.abs(ps.slVal) / 20;
      }
    }
    if (ps.pageBreakBefore) p.pageBreakBefore = true;
    return p;
  }

  function finishTable(): void {
    if (!tableActive) return;
    tableActive = false;
    buildingRow = false;
    if (tableRows.length > 0) {
      const colWidthsPx: number[] = [];
      for (const row of tableRows) {
        for (let i = 0; i < row.cells.length; i++) {
          const w = row.cells[i].widthPx;
          colWidthsPx[i] = Math.max(colWidthsPx[i] ?? 0, w);
        }
      }
      for (const row of tableRows) {
        for (let i = 0; i < row.cells.length; i++) {
          if (colWidthsPx[i] > 0) row.cells[i].widthPx = colWidthsPx[i];
        }
      }
      blocks.push({
        kind: "table",
        colWidthsPx,
        rows: tableRows,
        cellMarginPx: 6,
        cellMarginTopPx: 6,
        cellMarginBottomPx: 6,
        borders: makeTableBorders()
      });
    }
    tableRows = [];
    rowCells = [];
    cellBlocks = [];
    cellBoundaries = [];
    rowHeightTw = null;
  }

  function emitBlock(block: DocBlock): void {
    if (tableActive) {
      if (buildingRow) {
        cellBlocks.push(block);
        return;
      }
      finishTable();
    }
    blocks.push(block);
  }

  function flushParagraph(force: boolean): void {
    flushPendingText();
    if (!force && runs.length === 0) return;
    const paragraph = makeParagraph(runs);
    resetParagraphRuns();
    emitBlock(paragraph);
  }

  function cellWidthAt(index: number): number {
    if (cellBoundaries.length === 0) return twipToPx(1440);
    const right = cellBoundaries[Math.min(index, cellBoundaries.length - 1)] ?? 0;
    const left = index > 0 ? cellBoundaries[index - 1] ?? 0 : 0;
    const width = twipToPx(Math.max(0, right - left));
    return width > 0 ? width : twipToPx(1440);
  }

  function closeCell(): void {
    flushPendingText();
    if (runs.length > 0) flushParagraph(true);
    if (cellBlocks.length === 0) cellBlocks.push(makeParagraph([]));
    rowCells.push({
      colSpan: 1,
      rowSpan: 1,
      widthPx: cellWidthAt(rowCells.length),
      blocks: cellBlocks
    });
    cellBlocks = [];
  }

  function closeRow(): void {
    if (buildingRow && (runs.length > 0 || cellBlocks.length > 0 || rowCells.length === 0)) {
      if (rowCells.length > 0 || runs.length > 0 || cellBlocks.length > 0) closeCell();
    }
    if (rowCells.length > 0) {
      const row: DocTableRow = { cells: rowCells };
      if (rowHeightTw !== null && rowHeightTw !== 0) row.heightPx = twipToPx(Math.abs(rowHeightTw));
      tableRows.push(row);
    }
    buildingRow = false;
    rowCells = [];
    cellBlocks = [];
    cellBoundaries = [];
    rowHeightTw = null;
  }

  function ensureTableRow(): void {
    if (!tableActive) {
      tableActive = true;
      tableRows = [];
    }
    if (!buildingRow) {
      buildingRow = true;
      rowCells = [];
      cellBlocks = [];
      cellBoundaries = [];
      rowHeightTw = null;
    }
  }

  function handleBodyControl(name: string, param: number | null, st: GroupState): void {
    switch (name) {
      case "plain":
        st.char = defaultChar();
        return;
      case "b":
        st.char.bold = param === null || param !== 0;
        return;
      case "i":
        st.char.italic = param === null || param !== 0;
        return;
      case "strike":
      case "striked":
        st.char.strike = param === null || param !== 0;
        return;
      case "ul":
      case "uldb":
      case "uld":
      case "uldash":
      case "uldashd":
      case "uldashdd":
      case "ulth":
      case "ulw":
      case "ulwave":
      case "ulhwave":
      case "ulhair":
      case "ulh":
        st.char.underline = param === null || param !== 0;
        return;
      case "ulnone":
        st.char.underline = false;
        return;
      case "fs":
        if (param !== null && param > 0) st.char.sizeHalfPt = param;
        return;
      case "cf":
        if (param !== null) st.char.colorIndex = Math.max(0, param);
        return;
      case "highlight":
        if (param !== null) st.char.highlightIndex = Math.max(0, param);
        return;
      case "f":
        st.char.fontIndex = param === null ? 0 : param;
        return;
      case "super":
        st.char.baseline = "super";
        return;
      case "sub":
        st.char.baseline = "sub";
        return;
      case "nosupersub":
        st.char.baseline = null;
        return;
      case "v":
        st.char.hidden = param === null || param !== 0;
        return;
      case "pard":
        st.para = {};
        return;
      case "ql":
        st.para.align = "left";
        return;
      case "qc":
        st.para.align = "center";
        return;
      case "qr":
        st.para.align = "right";
        return;
      case "qj":
        st.para.align = "justify";
        return;
      case "li":
        st.para.marginLeftTw = param ?? 0;
        return;
      case "ri":
        st.para.marginRightTw = param ?? 0;
        return;
      case "fi":
        st.para.firstLineTw = param ?? 0;
        return;
      case "sb":
        st.para.spaceBeforeTw = param ?? 0;
        return;
      case "sa":
        st.para.spaceAfterTw = param ?? 0;
        return;
      case "sl":
        st.para.slVal = param ?? 0;
        return;
      case "slmult":
        st.para.slMult = param ?? 0;
        return;
      case "pagebb":
        st.para.pageBreakBefore = param === null || param !== 0;
        return;
      case "par":
        flushParagraph(true);
        return;
      case "line":
        appendControlText("\n");
        return;
      case "tab":
        appendControlText("\t");
        return;
      case "page":
        if (runs.length > 0) flushParagraph(true);
        emitBlock({ kind: "pageBreak" });
        return;
      case "trowd":
        if (tableActive && buildingRow && (rowCells.length > 0 || runs.length > 0 || cellBlocks.length > 0)) {
          closeRow();
        }
        ensureTableRow();
        return;
      case "cellx":
        if (tableActive) cellBoundaries.push(param ?? 0);
        return;
      case "trrh":
        if (tableActive) rowHeightTw = param ?? 0;
        return;
      case "cell":
        if (tableActive && buildingRow) closeCell();
        return;
      case "row":
        if (tableActive && buildingRow) closeRow();
        return;
      case "u":
        if (param !== null) {
          const code = param < 0 ? param + 65536 : param;
          appendDecodedText(String.fromCharCode(code & 0xffff));
          st.pendingSkip = st.ucSkip;
        }
        return;
      case "paperw":
        if (param !== null && param > 0) pageWidthPx = twipToPx(param);
        return;
      case "paperh":
        if (param !== null && param > 0) pageHeightPx = twipToPx(param);
        return;
      case "margl":
        if (param !== null) marginLeftPx = Math.max(0, twipToPx(param));
        return;
      case "margr":
        if (param !== null) marginRightPx = Math.max(0, twipToPx(param));
        return;
      case "margt":
        if (param !== null) marginTopPx = Math.max(0, twipToPx(param));
        return;
      case "margb":
        if (param !== null) marginBottomPx = Math.max(0, twipToPx(param));
        return;
      case "ansicpg":
        if (param !== null && param > 0) {
          codepage = param;
          codepageExplicit = true;
        }
        return;
      case "ansi":
        if (!codepageExplicit) codepage = DEFAULT_CODEPAGE;
        return;
      case "mac":
        if (!codepageExplicit) codepage = 10000;
        return;
      case "pc":
        if (!codepageExplicit) codepage = 437;
        return;
      case "deff":
        defaultFontIndex = param === null ? 0 : param;
        return;
      case "uc":
        st.ucSkip = Math.max(0, param ?? 1);
        return;
      case "sect":
      case "sectd":
      case "intbl":
      case "itap":
      case "nestcell":
      case "nestrow":
      case "pard2":
      case "field":
      case "fldrslt":
      case "viewkind":
      case "deflang":
      case "deflangfe":
      case "adeflang":
      case "lang":
      case "langfe":
      case "rtlpar":
      case "ltrpar":
        return;
      default:
        return;
    }
  }

  function warnIgnoredDestination(name: string): void {
    if ((name === "pict" || name === "nonshppict" || name === "shppict") && !warnedPict) {
      warnedPict = true;
      ctx.warn("rtf.image", "暂不支持 RTF 内嵌图片，已跳过");
    } else if ((name === "object" || name === "objdata") && !warnedObject) {
      warnedObject = true;
      ctx.warn("rtf.object", "暂不支持 RTF 内嵌对象，已跳过");
    }
  }

  function handleControlWord(rawName: string, param: number | null): void {
    const name = rawName.toLowerCase();
    const st = current();
    if (st.starPending) {
      st.starPending = false;
      if (IGNORED_DESTINATIONS.has(name)) warnIgnoredDestination(name);
      st.destination = "ignored";
      return;
    }
    if (name === "fonttbl") {
      st.destination = "fonttbl";
      fontIndex = -1;
      fontText = "";
      fontCharset = 0;
      return;
    }
    if (name === "colortbl") {
      st.destination = "colortbl";
      colorEntriesParsed = 0;
      resetColorState();
      return;
    }
    if (IGNORED_DESTINATIONS.has(name)) {
      st.destination = "ignored";
      warnIgnoredDestination(name);
      return;
    }
    if (st.destination === "ignored") return;
    if (st.destination === "fonttbl") {
      if (name === "f") {
        finalizeFontEntry();
        fontIndex = param === null ? 0 : param;
        fontText = "";
        fontCharset = 0;
      } else if (name === "fcharset") {
        fontCharset = param ?? 0;
      }
      return;
    }
    if (st.destination === "colortbl") {
      if (name === "red") {
        colR = param ?? 0;
        colSeen = true;
      } else if (name === "green") {
        colG = param ?? 0;
        colSeen = true;
      } else if (name === "blue") {
        colB = param ?? 0;
        colSeen = true;
      }
      return;
    }
    handleBodyControl(name, param, st);
  }

  function isAlphaByte(b: number): boolean {
    return (b >= 65 && b <= 90) || (b >= 97 && b <= 122);
  }

  function hexVal(b: number): number {
    if (b >= 48 && b <= 57) return b - 48;
    if (b >= 65 && b <= 70) return b - 55;
    if (b >= 97 && b <= 102) return b - 87;
    return -1;
  }

  const n = bytes.length;
  let i = 0;
  // 跳过 isRtf 允许的 UTF-8 BOM 与前导空白，避免被当作正文输出
  if (n >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) i = 3;
  while (i < n && (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0a || bytes[i] === 0x0d)) i++;
  let nextProgress = 0;
  while (i < n) {
    if (i >= nextProgress) {
      ctx.throwIfAborted();
      if (n > 0) ctx.progress(Math.min(0.98, i / n) * 0.95, "解析 RTF");
      nextProgress = i + 8192;
    }
    const b = bytes[i];

    if (b === 0x7b) {
      // {
      flushPendingText();
      const st = current();
      st.pendingSkip = 0;
      stack.push({
        char: cloneChar(st.char),
        para: clonePara(st.para),
        ucSkip: st.ucSkip,
        pendingSkip: 0,
        destination: st.destination,
        starPending: false
      });
      i++;
      continue;
    }
    if (b === 0x7d) {
      // }
      flushPendingText();
      if (stack.length > 1) {
        const closing = current();
        if (closing.destination === "fonttbl") finalizeFontEntry();
        stack.pop();
      }
      i++;
      continue;
    }
    if (b === 0x5c) {
      // 反斜杠
      i++;
      if (i >= n) break;
      const c = bytes[i];
      if (isAlphaByte(c)) {
        flushPendingText();
        let name = "";
        while (i < n && isAlphaByte(bytes[i])) {
          name += String.fromCharCode(bytes[i]);
          i++;
        }
        let sign = 1;
        if (i < n && bytes[i] === 0x2d) {
          sign = -1;
          i++;
        }
        let value = 0;
        let hasDigits = false;
        while (i < n && bytes[i] >= 48 && bytes[i] <= 57) {
          hasDigits = true;
          value = value * 10 + (bytes[i] - 48);
          i++;
        }
        if (i < n && bytes[i] === 0x20) i++;
        const param = hasDigits ? sign * value : null;
        if (name.toLowerCase() === "bin") {
          i += Math.max(0, param ?? 0);
          continue;
        }
        const st = current();
        st.pendingSkip = 0;
        handleControlWord(name, param);
        continue;
      }
      i++;
      if (c === 0x27) {
        // \'hh
        if (i + 1 < n) {
          const h1 = hexVal(bytes[i]);
          const h2 = hexVal(bytes[i + 1]);
          if (h1 >= 0 && h2 >= 0) {
            i += 2;
            pushTextByte(h1 * 16 + h2);
            continue;
          }
        }
        if (i < n && hexVal(bytes[i]) >= 0) i++;
        continue;
      }
      if (c === 0x0d && i < n && bytes[i] === 0x0a) i++;
      flushPendingText();
      const st = current();
      if (c === 0x5c) {
        appendControlText("\\");
      } else if (c === 0x7b) {
        appendControlText("{");
      } else if (c === 0x7d) {
        appendControlText("}");
      } else if (c === 0x7e) {
        appendControlText("\u00a0");
      } else if (c === 0x5f) {
        appendControlText("\u2011");
      } else if (c === 0x2d) {
        if (st.pendingSkip > 0) st.pendingSkip--;
      } else if (c === 0x2a) {
        st.starPending = true;
      } else if (c === 0x20) {
        appendControlText(" ");
      }
      continue;
    }
    if (b === 0x0d || b === 0x0a) {
      i++;
      continue;
    }
    const st = current();
    if (b === 0x3b && st.destination === "colortbl") {
      flushPendingText();
      finalizeColorEntry();
      i++;
      continue;
    }
    if (b === 0x3b && st.destination === "fonttbl") {
      flushPendingText();
      finalizeFontEntry();
      i++;
      continue;
    }
    if (st.destination === "ignored") {
      i++;
      continue;
    }
    pushTextByte(b);
    i++;
  }

  flushPendingText();
  if (runs.length > 0) flushParagraph(true);
  if (tableActive) finishTable();
  if (blocks.length === 0) {
    blocks.push(makeParagraph([]));
  }

  ctx.progress(1, "解析完成");
  return {
    format: "rtf",
    pageWidthPx,
    pageHeightPx,
    marginTopPx,
    marginRightPx,
    marginBottomPx,
    marginLeftPx,
    blocks,
    assets: {}
  };
}
