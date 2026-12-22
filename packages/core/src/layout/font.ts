/** 常见 Office 字体 → 浏览器字体栈映射 */
const FAMILY_ALIASES: Record<string, string[]> = {
  "宋体": ["SimSun", "宋体", "Songti SC", "STSong", "serif"],
  simsun: ["SimSun", "宋体", "Songti SC", "STSong", "serif"],
  "新宋体": ["NSimSun", "新宋体", "SimSun", "Songti SC", "serif"],
  nsimsun: ["NSimSun", "新宋体", "SimSun", "Songti SC", "serif"],
  "黑体": ["SimHei", "黑体", "Heiti SC", "STHeiti", "sans-serif"],
  simhei: ["SimHei", "黑体", "Heiti SC", "STHeiti", "sans-serif"],
  "微软雅黑": ["Microsoft YaHei", "微软雅黑", "PingFang SC", "Noto Sans CJK SC", "sans-serif"],
  "microsoft yahei": ["Microsoft YaHei", "微软雅黑", "PingFang SC", "Noto Sans CJK SC", "sans-serif"],
  "微软雅黑 light": ["Microsoft YaHei Light", "Microsoft YaHei", "微软雅黑", "PingFang SC", "sans-serif"],
  "microsoft yahei light": ["Microsoft YaHei Light", "Microsoft YaHei", "PingFang SC", "sans-serif"],
  "等线": ["DengXian", "等线", "Microsoft YaHei", "PingFang SC", "sans-serif"],
  dengxian: ["DengXian", "等线", "Microsoft YaHei", "PingFang SC", "sans-serif"],
  "楷体": ["KaiTi", "楷体", "Kaiti SC", "STKaiti", "serif"],
  kaiti: ["KaiTi", "楷体", "Kaiti SC", "STKaiti", "serif"],
  "仿宋": ["FangSong", "仿宋", "STFangsong", "FangSong_GB2312", "serif"],
  fangsong: ["FangSong", "仿宋", "STFangsong", "serif"],
  "隶书": ["LiSu", "隶书", "STLiti", "serif"],
  "华文行楷": ["STXingkai", "华文行楷", "serif"],
  "华文楷体": ["STKaiti", "华文楷体", "serif"],
  "华文中宋": ["STZhongsong", "华文中宋", "serif"],
  "华文细黑": ["STXihei", "华文细黑", "sans-serif"],
  "华文琥珀": ["STHupo", "华文琥珀", "sans-serif"],
  "幼圆": ["YouYuan", "幼圆", "sans-serif"],
  arial: ["Arial", "Helvetica", "Liberation Sans", "sans-serif"],
  "arial black": ["Arial Black", "Arial", "sans-serif"],
  calibri: ["Calibri", "Carlito", "Arial", "sans-serif"],
  "calibri light": ["Calibri Light", "Calibri", "Carlito", "Arial", "sans-serif"],
  cambria: ["Cambria", "Caladea", "Georgia", "serif"],
  "cambria math": ["Cambria Math", "Cambria", "serif"],
  "times new roman": ["Times New Roman", "Liberation Serif", "Times", "serif"],
  "courier new": ["Courier New", "Liberation Mono", "Courier", "monospace"],
  consolas: ["Consolas", "Liberation Mono", "Menlo", "monospace"],
  "segoe ui": ["Segoe UI", "Helvetica Neue", "Arial", "sans-serif"],
  verdana: ["Verdana", "Geneva", "sans-serif"],
  tahoma: ["Tahoma", "Geneva", "sans-serif"],
  georgia: ["Georgia", "Times New Roman", "serif"],
  "trebuchet ms": ["Trebuchet MS", "Helvetica", "sans-serif"],
  "comic sans ms": ["Comic Sans MS", "Comic Sans", "sans-serif"],
  "century gothic": ["Century Gothic", "Arial", "sans-serif"],
  garamond: ["Garamond", "Georgia", "serif"],
  "book antiqua": ["Book Antiqua", "Palatino Linotype", "Georgia", "serif"],
  "palatino linotype": ["Palatino Linotype", "Palatino", "Georgia", "serif"],
  wingdings: ["Wingdings", "sans-serif"],
  symbol: ["Symbol", "serif"],
  "lucida console": ["Lucida Console", "Courier New", "monospace"],
  "ms mincho": ["MS Mincho", "Yu Mincho", "serif"],
  "ms gothic": ["MS Gothic", "Yu Gothic", "sans-serif"],
  "meiryo": ["Meiryo", "Yu Gothic", "sans-serif"],
  "yu gothic": ["Yu Gothic", "Meiryo", "sans-serif"]
};

function quoteFamily(f: string): string {
  if (/^(serif|sans-serif|monospace|cursive|fantasy|system-ui)$/.test(f)) return f;
  if (f.startsWith('"') || f.startsWith("'")) return f;
  return `"${f.replace(/"/g, '\\"')}"`;
}

function genericFor(name: string): string {
  const lower = name.toLowerCase();
  if (/(mono|courier|consolas|menlo|monaco|code)/.test(lower)) return "monospace";
  if (/(times|georgia|garamond|cambria|song|sun|serif|book|楷|仿宋|隶)/.test(lower)) return "serif";
  return "sans-serif";
}

const DEFAULT_FAMILY = '"Calibri", "Arial", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif';

/** 带厂商前缀或字符集后缀的常见中文字体（如「方正仿宋_GBK」「华文中宋」）按关键字回退到标准字体栈 */
const CJK_KEYWORD_ALIASES: Array<[RegExp, string]> = [
  [/仿宋/, "仿宋"],
  [/小标宋/, "华文中宋"],
  [/新宋/, "新宋体"],
  [/宋/, "宋体"],
  [/美黑/, "黑体"],
  [/黑/, "黑体"],
  [/楷/, "楷体"],
  [/隶/, "隶书"],
  [/幼圆/, "幼圆"],
  [/雅黑/, "微软雅黑"],
  [/等线/, "等线"],
  [/行楷/, "华文行楷"],
  [/细黑/, "华文细黑"],
  [/琥珀/, "华文琥珀"],
  [/zhongsong/i, "华文中宋"],
  [/fangsong/i, "仿宋"],
  [/kaiti/i, "楷体"],
  [/simhei|heiti/i, "黑体"],
  [/simsun/i, "宋体"],
  [/yahei/i, "微软雅黑"],
  [/dengxian/i, "等线"],
  [/lisu/i, "隶书"],
  [/youyuan/i, "幼圆"]
];

function heuristicAlias(name: string): string[] | undefined {
  const bare = name.toLowerCase().replace(/[_\s-]*(gbk|gb2312|gb18030|gb|big5)$/i, "").trim();
  const direct = FAMILY_ALIASES[bare];
  if (direct) return direct;
  for (const [re, key] of CJK_KEYWORD_ALIASES) {
    if (re.test(name)) return FAMILY_ALIASES[key];
  }
  return undefined;
}

/** 把 Office 字体名转成带回退的 CSS font-family 字符串 */
export function cssFontFamily(name?: string): string {
  const trimmed = (name ?? "").trim().replace(/^["']|["']$/g, "");
  if (!trimmed) return DEFAULT_FAMILY;
  const alias = FAMILY_ALIASES[trimmed.toLowerCase()];
  if (alias) return alias.map(quoteFamily).join(", ");
  const heur = heuristicAlias(trimmed);
  if (heur) {
    const parts = [quoteFamily(trimmed)];
    for (const f of heur) {
      const q = quoteFamily(f);
      if (!parts.includes(q)) parts.push(q);
    }
    return parts.join(", ");
  }
  const generic = genericFor(trimmed);
  const parts = [quoteFamily(trimmed)];
  if (generic === "serif") {
    parts.push('"Times New Roman"', '"SimSun"', '"Songti SC"', "serif");
  } else if (generic === "monospace") {
    parts.push('"Courier New"', '"Microsoft YaHei"', "monospace");
  } else {
    parts.push('"Arial"', '"Microsoft YaHei"', '"PingFang SC"', '"Noto Sans CJK SC"', "sans-serif");
  }
  return parts.join(", ");
}

export interface FontFaceSpec {
  family?: string;
  sizePx: number;
  bold?: boolean;
  italic?: boolean;
}

/** 生成 Canvas / CSS 可用的字体简写 */
export function cssFont(spec: FontFaceSpec): string {
  return `${spec.italic ? "italic " : ""}${spec.bold ? "bold " : ""}${spec.sizePx}px ${cssFontFamily(spec.family)}`;
}
