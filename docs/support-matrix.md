# 格式支持矩阵与已知限制

> 本文件随实现进度更新。格式矩阵「支持度」列的等级含义先见下节「支持度等级定义」。

## 支持度等级定义

格式矩阵的「支持度」列按保真度分为三级；「—」表示该行不参与分级（渲染方式、容错或边界说明），按「说明」列执行：

| 等级 | 名称 | 判定口径 |
|---|---|---|
| 一级 | 必须正确 | 文档结构、文本样式与语义与 Office 一致，按文档语义正确呈现；出现偏差即视为缺陷（逐像素字距 / 行高、3D 投影等近似边界另见文末「不适用范围与口径边界」） |
| 二级 | 近似 | 保留元素的可辨识外观与位置，允许局部简化（如近似几何、近似阴影），不影响主体内容与版面 |
| 三级 | 占位 + warn | 无法还原的内容以占位框 / 占位图呈现，并通过 `warn` 事件输出对应告警码（见「容错告警码清单」），不中断其余内容渲染 |
| — | 不适用 | 该行是渲染方式、非功能或容错边界说明，无保真度分级 |

当前版本矩阵中所有功能条目均为**一级**（必须正确）：文字与段落样式、表格结构与线框、图片位置与格式、页面/网格/幻灯片尺寸、颜色与填充、数字格式与日期、图表 / SmartArt、EMF/WMF/PICT 图元文件、OLE 预览图、媒体静态外观等均按文档语义正确呈现。二级、三级为保留等级，当前没有功能条目列入；未纳入一级范围、明确属于口径边界的内容统一列在文末「[不适用范围与口径边界](#不适用范围与口径边界)」一节，容错类告警码列在「[容错告警码清单](#容错告警码清单)」一节。

## 总览

| 格式 | 插件 | 解析 | 渲染 | 状态 |
|---|---|---|---|---|
| xlsx | plugin-excel | OOXML（workbook / rels / sharedStrings / styles / theme / sheetN） | DOM 虚拟滚动网格 | ✅ |
| xls | plugin-excel | BIFF8 / BIFF5（CFB `Workbook` / `Book` 流） | DOM 虚拟滚动网格 | ✅ |
| csv | plugin-excel | 纯文本 CSV（自动识别 `,` / `\t` / `;` / `|` 分隔符，RFC 4180 引号字段，按编码判定解码） | DOM 虚拟滚动网格 | ✅ |
| pptx | plugin-ppt | PresentationML（presentation / rels / 母版 / 版式 / 主题 / slideN） | Canvas（虚拟分页 + DPR 适配） | ✅ |
| ppt | plugin-ppt | PowerPoint 97 记录流（CFB `PowerPoint Document` 流） | Canvas（虚拟分页 + DPR 适配） | ✅ |
| docx | plugin-word | WordprocessingML（document / styles / numbering / rels / settings / header / footer / footnotes / endnotes / theme） | 分页 DOM（虚拟页 + 文字可选中） | ✅ |
| doc | plugin-word | Word 97 二进制（FIB → 0Table/1Table 表流 → CHPX/PAPX FKP、STSH、PlfLst/PlfLfo、PlcfFtn/Edn、PlcfSed/SEPX、PlcfHdd、Data 流） | 分页 DOM（虚拟页 + 文字可选中） | ✅ |
| rtf | plugin-word | 纯文本 RTF 控制字解析（字体表 / 颜色表 / 段落与页面设置 / 字符格式 / Unicode 与字节转义 / 基础表格） | 分页 DOM（复用 docx/doc 排版引擎，文字可选中） | ✅ |
| pdf | plugin-pdf | PDF（交叉引用表与对象流、损坏后扫描重建、Flate 等流过滤器、页面树、内容流、字体/图像/着色资源） | Canvas 分页（虚拟页 + DPR 适配、旋转页面） | ✅ |
| 图片（png/jpg/gif/bmp/webp/svg/ico/cur/tiff/emf/wmf/pict/avif） | plugin-image | 魔数与扩展名识别；PNG/JPEG/GIF/BMP/WebP/SVG/ICO/CUR/AVIF 读取尺寸头，TIFF 由 core 解码，EMF/WMF/PICT 由 core 图元引擎解析 | DOM + `<img>`（原生解码）/ `<canvas>`（core 解码与光栅化），缩放与旋转 | ✅ |
| 压缩包（zip/rar/tar/gz/tgz） | plugin-archive | ZIP 中央目录（core `ZipArchive`）、RAR（node-unrar-js 内联 WASM）、TAR 自研解析、GZIP 解压与 TGZ 识别 | 左侧目录树 + 右侧预览区（按条目按需解压后交给宿主内嵌预览，懒加载对应格式插件） | ✅ |
| 文本 / 配置 / 源码 / 日志 | core 内置 `textPlugin` | 内容嗅探与编码判定（魔数 / BOM / 控制字节 / UTF-8 / GBK）、特殊文件名与扩展名映射、内容嗅探语言识别、JSON 美化、日志头级别识别、Markdown 默认渲染与原文切换 | DOM 虚拟滚动行视图 + 按行语法高亮 + 日志 WARN / ERROR 整行分级高亮 + Markdown 安全 DOM 渲染视图 | ✅ |

## xlsx（plugin-excel）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 多工作表与切换 | 一级 | 读取 `workbook.xml` 与关系，标签栏切换 |
| 单元格类型 | 一级 | 共享字符串 / 富文本拼接 / 行内字符串 / 数值 / 布尔 / 错误 / 公式字符串 / ISO 日期 |
| 数字格式 | 一级 | 内置 numFmtId 表 + 自定义格式串：多段（正;负;零;文本）、百分比、千分位、科学计数、尾部逗号缩放、`@` 文本段；日期时间 token（y/m/d/h/s、AM/PM、`[h]` 经过时间）、1900/1904 日期系统与 1900 闰年 bug |
| 字体 | 一级 | 名称/字号/粗体/斜体/下划线/删除线/颜色（RGB、主题色 + tint/shade、索引色） |
| 填充 | 一级 | `patternFill` 全部图案类型（前景/背景色 8×8 平铺绘制）、`gradientFill` 线性（角度）/ 路径（径向）渐变与多色标 |
| 边框 | 一级 | 四边线型与颜色（thin/medium/thick/dashed/dotted/double 等映射到 CSS） |
| 对齐 | 一级 | 水平/垂直、自动换行、缩进；未指定时按 Excel 约定数字右对齐、布尔/错误居中 |
| 文字旋转 | 一级 | `textRotation` 0–180°（大于 90 视为负角度）与竖排堆叠，单元格内按角度渲染 |
| 合并单元格 | 一级 | 只渲染左上角内容，按跨行列尺寸绘制 |
| 列宽 / 行高 | 一级 | 列宽按默认字体 MDW 换算字符数 → px（等线/宋体/雅黑等中文字体 11pt 为 8px、Calibri 11pt 为 7px）、行高 pt → px；未设 `customHeight` 的自动行高行按浏览器实际折行数校正（只增不减），显式行高保持原值 |
| 隐藏行 / 列 | 一级 | 宽高置 0 不渲染 |
| 冻结窗格 | 一级 | 解析 `pane` 冻结行列，固定表头与首列（含拆分别窗格） |
| 条件格式 | 一级 | `cellIs` / `expression` / `containsText` 等与差分样式 `dxf`（字色/粗斜体/下划线/删除线/填充/边框）、`colorScale` 色阶、`dataBar` 数据条、`iconSet` 图标集（20 种图标集以内联 SVG 绘制：箭头/交通灯/旗/符号/星/评级/四分之一圆/符号框等，按等级配色，未知集合回退 `3TrafficLights1`）；公式类规则（`expression` 公式、`cellIs` 公式边界、`cfvo type="formula"`）接入公式求值器，以规则区域左上角为相对基准平移相对引用后逐格求值 |
| 数据验证 | 一级 | `list`（显式列表 / 区域引用）等规则解析与模型保留；区域引用型列表（`listRef`）经公式求值展开，输入提示与错误信息（含可选值）在单元格提示中展示 |
| 批注 | 一级 | `commentsN.xml`（作者 + 富文本拼接），单元格角标 + 悬浮提示 |
| 图片 | 一级 | 工作表绘图 `twoCellAnchor` / `oneCellAnchor` / `absoluteAnchor` 坐标换算、裁剪（`srcRect`）、旋转与翻转浮层；PNG / JPEG / GIF / BMP / WebP / SVG / TIFF / EMF / WMF / PICT 均按原貌绘制（EMF/WMF 由 core metafile 引擎光栅化为 canvas，PICT 由 core PICT 引擎光栅化为 canvas，TIFF 由 core TIFF 解码）；drawing 中 `mc:AlternateContent` 优先取可渲染的 Choice、否则 Fallback；OLE 图形预览图（`graphicFrame` 的 ole/oleObject 或 AlternateContent 内 `pic`）按预览图绘制；未知或损坏的图片数据跳过（不再兜底为 PNG） |
| 公式 | 一级 | 内置公式引擎按需求值并缓存结果，显示计算结果并套用数字格式；支持 `t="shared"` 主从展开、`t="array"` 矩阵按 `ref` 展开、定义名称（`definedNames`）、跨表与整行整列引用、1900/1904 日期序列；未覆盖函数或解析失败时回退解析缓存的 `v`，无缓存显示 `#NAME?` 并以 `sheet.formula` 告警；循环引用迭代一次（按 0）并告警。函数覆盖见下文「公式函数覆盖表」 |
| 图表 | 一级 | `drawing` 的 `graphicFrame` 识别 chart → rel → `xl/charts/chartN.xml`（及其 rels 的 chartStyle / chartColorStyle 回填背景与调色板），`parseChartSpace` 解析 bar / line / pie / doughnut / area / scatter 与 3D 图表（`bar3DChart` / `pie3DChart` / `line3DChart` / `area3DChart` + `c:view3D` 视角参数）、系列与类别缓存、标题、图例、坐标轴、数据标签；3D 图表按 3D 投影绘制（3D 柱/条顶面与侧面明暗、3D 饼图椭圆投影与侧壁、3D 折线/面积深度投影）；按锚点（`twoCellAnchor` / `oneCellAnchor` / `absoluteAnchor`）换算像素并以 canvas 浮层随网格滚动、`paintChart` 绘制；引用型系列由工作表单元格值回填（含跨表 `Sheet!A1`）；缺数据提示 `chart.data`、未知类型提示 `chart.type` |
| 大表 | — | 虚拟滚动（仅渲染可见窗口 + 前后缓冲）；简单网格（无合并/边框/填充/条件格式，含 CSV）按表坐标复用单元格与表头节点，缓冲范围内滚动不重建、跨范围仅增删差量节点；行数上限 200000，CSV 解析只物化前 200000 行，超出提示 `sheet.truncated` |

## xls（plugin-excel）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 全局记录 | 一级 | BOF / CODEPAGE / DATEMODE / BOUNDSHEET / FORMAT / XF / FONT / PALETTE / SST + CONTINUE（跨块字符串）/ MSODRAWINGGROUP（Escher BLIP 表） |
| 单元格记录 | 一级 | NUMBER / RK / MULRK / LABELSST / LABEL / RSTRING / BOOLERR / FORMULA（数值、布尔、错误、字符串结果 + STRING）/ BLANK / MULBLANK（空样式单元格） |
| 布局 | 一级 | MERGEDCELLS / ROW（行高、隐藏）/ COLINFO（列宽、隐藏）/ DEFCOLWIDTH / STANDARDWIDTH / DEFAULTROWHEIGHT |
| 冻结窗格 | 一级 | WINDOW2（`fFrozen`/`fFrozenNoSplit`）+ PANE 冻结行列，固定表头与首列 |
| 字体与对齐 | 一级 | 字体名/字号/粗体/斜体/下划线/删除线/颜色（调色板）、水平/垂直对齐、换行、旋转、缩进 |
| 填充与边框 | 一级 | XF 完整解析：纯色与图案填充（18 种图样、前景/背景色）、四边线型与颜色；单元格 XF 对样式 XF（`parentIdx`）按 apply 位继承 |
| 批注 | 一级 | NOTE + OBJ（ftCmo）+ TXO / CONTINUE 文本；作者 + 角标悬浮提示 |
| 条件格式 | 一级 | CONDFMT / CF：`cellIs` / `expression` 规则与内嵌差分样式（字体/边框/图案）→ 渲染同 xlsx；规则内的 RPN 公式解码为 A1 表达式并接入公式求值（与 xlsx 共用 `evaluateConditionalFormatting`） |
| 数据验证 | 一级 | DVAL / DV：`list` 显式列表与区域引用、提示与错误信息；RPN 公式常量与运算符解码为 A1 表达式，区域引用型列表经公式求值展开（与 xlsx 共用 `resolveDvList`） |
| 公式 | 一级 | FORMULA(0x0006) 的 `rgce`（`ptg*` RPN 令牌）经统一 `ptg` 解码器还原为 A1 表达式（含函数、区域、运算符、跨表 `ptgRef3d`/`ptgArea3d` 经 EXTERNSHEET 映射、`ptgExp` 共享公式按主格偏移展开、`STRING` 字符串结果），由同一公式引擎求值并套用数字格式；未识别令牌/函数回落记录内缓存值 |
| 图片 | 一级 | MSODRAWING（Escher DgContainer → SpContainer）：FOPT `pib` 关联 OfficeArtBStoreContainer 的 BLIP（`pib` 1 基索引精确对应，BLIP 槽位保持对齐）、ClientAnchor 换算为浮层；按 BLIP 类型识别 PNG(0xF01E) / JPEG(0xF01D、0xF02A) / EMF(0xF01A) / WMF(0xF01B) / PICT(0xF01C) / DIB(0xF01F，补齐 BMP 文件头) / TIFF(0xF029)：EMF/WMF/PICT 由 core 图元引擎光栅化为 canvas、TIFF 由 core TIFF 解码；OLE 对象的预览 BLIP 同法绘制 |
| 图表 | 一级 | 图表子流（BOF `dt=0x0020`）内的 `CHART` / `SERIES` / `SERIESTEXT` / `LINEDATA`（`ptgArea3d` / `ptgRef3d` + EXTERNSHEET 表索引）、`LEGEND`、`BAR`、`LINE` / `PIE` / `AREA` / `SCATTER` 类型记录 → `ChartSpec`（柱形/条形方向、分组与百分比堆叠、标题、图例位置、系列名与引用）；系列引用按单元格值回填名称 / 类别 / 数值；内嵌图表经 Escher ClientAnchor 锚定 canvas 浮层（`paintChart`），图表工作表（`BOUNDSHEET.dt=2`）整页适配绘制；缺数据提示 `chart.data`、未知类型提示 `chart.type` |
| 非数据工作表 | 一级 | 宏表（`BOUNDSHEET.dt=1`）按网格展示；图表工作表（`dt=2`）解析 BIFF 图表记录整页绘制；其他未知类型跳过不展示（不告警） |
| BIFF5（`Book` 流） | 一级 | `BOF vers=0x0500` 分支：无 `SST`/`LABELSST`（文本走 `LABEL`/`RSTRING`，2 字节 `cch` + CODEPAGE 字节）、`FONT`/`XF` 16 字节布局、`BOUNDSHEET`/`NOTE` 单字节 `cch`、`FORMAT` 无 Unicode 标志、`STRING` 结果 2 字节 `cch`；BIFF5 下 `BOOLERR`/`RK`/`MULRK`/`BLANK`/`MULBLANK`/`ROW`/`COLINFO`/`MERGEDCELLS`/`WINDOW2`/`PANE` 与 BIFF8 字段一致；`FORMULA` `rgce` 用同一 `ptg` 解码器并求值；编码按 CODEPAGE 解码。差异说明：Excel 5.0/95（BIFF5）格式不存在条件格式 `CONDFMT/CF` 与数据验证 `DVAL/DV` 记录，解析层保守忽略 |
| 加密 | — | 容错：`FILEPASS` 直接抛 `ENCRYPTED` |

## csv（plugin-excel）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 格式识别 | 一级 | 仅对 `csv` 扩展名且内容判定为文本时返回权重 60（高于文本插件），二进制内容返回 0；无 `csv` 扩展名时不抢占 |
| 编码解码 | 一级 | core `detectTextEncoding` + `decodeTextBytes`：UTF-8 BOM、UTF-16LE / UTF-16BE BOM，严格 UTF-8 失败回退 GBK |
| 分隔符识别 | 一级 | 前 10 行在引号外统计 `,` / `\t` / `;` / `|` 出现次数，按一致性优先自动确定分隔符，引号内的分隔符不参与计数 |
| 字段解析 | 一级 | RFC 4180 状态机：引号包裹字段、`""` 转义双引号、字段内分隔符与换行、CRLF / LF / CR、空字段跳过；未闭合引号容错解析并提示 `csv.quote` |
| 单元格类型 | 一级 | 严格数字正则且有限值识别为数值并保留原始文本（`type: "n"`），前导零（如 `001`）保持文本；其余按文本 |
| 布局估算 | 一级 | 单工作表 `Sheet1`；列宽按显示宽度估算（CJK 13px、其他 7px，另加单元格边距，夹取 64~360px），默认列宽 64、行高 20；0 起始 `maxRow` / `maxCol` |
| 渲染 | — | 复用虚拟滚动表格渲染器；空输入为空白工作簿；非文本输入抛 `UNSUPPORTED_FORMAT`；解析响应取消信号；单趟解析直接构建单元格，仅物化前 200000 行（超出部分仍计入 `maxRow` / `maxCol`）；简单网格滚动复用单元格与表头节点 |

## 公式函数覆盖表（xlsx / xls 共用）

公式引擎位于 `@open-loom.com/fileviewer-core` 的 `formula` 模块，表格插件注入单元格读取、名称解析与日期系统。以下函数均区分大小写不敏感、按 Excel 类型转换与错误传播规则求值；未列出的函数或解析失败回退文件内缓存值，无缓存显示 `#NAME?` 并触发 `sheet.formula` 告警。

| 类别 | 支持函数 |
|---|---|
| 数学 / 统计 | SUM、SUMIF、SUMIFS、SUMPRODUCT、AVERAGE、AVERAGEIF、AVERAGEIFS、COUNT、COUNTA、COUNTBLANK、COUNTIF、COUNTIFS、MAX、MIN、MEDIAN、LARGE、SMALL、ROUND、ROUNDUP、ROUNDDOWN、INT、TRUNC、MOD、ABS、SQRT、POWER、EXP、LN、LOG、LOG10、SIGN、CEILING、FLOOR、PRODUCT、RANK |
| 逻辑 | IF、IFS、IFERROR、IFNA、AND、OR、NOT、XOR、CHOOSE |
| 文本 | LEFT、RIGHT、MID、LEN、FIND、SEARCH、SUBSTITUTE、REPLACE、TRIM、UPPER、LOWER、PROPER、CONCAT、CONCATENATE、TEXTJOIN、TEXT、VALUE |
| 查找 / 引用 | VLOOKUP、HLOOKUP、LOOKUP、INDEX、MATCH、ROW、COLUMN、ROWS、COLUMNS、OFFSET |
| 日期 / 时间 | TODAY、NOW、DATE、YEAR、MONTH、DAY、WEEKDAY、EDATE |
| 信息 | ISBLANK、ISNUMBER、ISTEXT、ISERROR、ISERR、ISNA、NA、TRUE、FALSE |

- 运算符：`+ - * / ^ % & = <> < > <= >=`（含一元负号与百分号后缀）、括号、数组常量 `{1,2;3,4}`。
- 条件参数 `criteria` 支持比较符前缀（`">10"`、`"<>甲"`）与通配符（`*` / `?` / `~` 转义）。
- 文本 `TEXT` 支持常见数字格式（如 `0.00`、`#,##0`、`0%`、日期格式），与单元格数字格式共用格式化实现。
- `_xlfn.` 前缀会被忽略（如 `_xlfn.IFS` → `IFS`）。

## pptx（plugin-ppt）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 演示文稿结构 | 一级 | `presentation.xml` 页面尺寸、幻灯片列表与关系、母版 / 版式 / 主题（`clrScheme`、`fontScheme`、颜色映射）；背景按 幻灯片 → 版式 → 母版 继承（纯色 / 渐变 / 图片填充），`showMasterSp` 控制母版与版式形状的显隐 |
| 文本 | 一级 | run 属性继承链（`lstStyle` → 占位符 → run）：字体（`a:latin` 与 `a:ea` 分别保留并按字符归属选区：CJK 字符与含东亚文字段落中的中文通用标点（如 “”‘’—…·）用 ea 字体，西文/数字用 latin 字体，与 PowerPoint 语言规则一致）、字号、粗体/斜体/下划线/删除线、颜色、上/下标、高亮；段落对齐、行距（倍数 / 固定；`lnSpc` < 100% 时行高缩减全部落在基线上方，行顶到基线 = 行高 − 0.2×默认行高，与 PowerPoint 一致）、段前后距（首段段前距不计入，与 PowerPoint 一致）、缩进、项目符号（Wingdings 符号字体字符按字形映射为通用 Unicode 图形，如 n→■、l→●、Ø→➢，符号字形视觉中心对齐首行文字字形视觉中心（兼容 ■ 与汉字重心差异及倍数行距下文字中心低于行盒中线））；占位符样式组：title/ctrTitle 走 `titleStyle`，body/obj/subTitle 等走 `bodyStyle`（副标题由版式 `buNone` 去除项目符号）；`normAutofit` 按 `fontScale` / `lnSpcReduction` 近似缩放；竖排文本 `bodyPr vert`：`vert` / `eaVert` 字符直立逐字自上而下、满列向左换列，`vert270` 整段逆时针旋转 90°（自下而上），保留字号、粗斜体、颜色等 run 样式 |
| 预设几何 | 一级 | `prstGeom` 全部预设（core 几何库约 290 项，含流程图、标注、星形、齿轮及 12 个 `actionButton*` 动作按钮）与 `avLst` 调节值；未知预设按矩形近似并提示 `slide.shape`（仅新未知预设兜底） |
| 自定义几何 | 一级 | `custGeom` 路径命令（`moveTo` / `lnTo` / `cubicBezTo` / `quadBezTo` / `arcTo` / `close`）、多路径、`w`/`h` 坐标空间、路径级 `fill`/`stroke` 覆盖 |
| 填充与边框 | 一级 | 纯色、线性与径向渐变（多色标、透明度、`rotWithShape`、`fillToRect` 焦点）、图案填充、图片填充（`stretch` / `tile` + `srcRect`）；线条颜色、粗细、虚线；形状旋转与翻转 |
| 形状与文字效果 | 一级 | `a:effectLst`：`outerShdw`（`blurRad`/`dist`/`dir`/颜色与 alpha，Canvas 阴影）、`glow`（`rad`/颜色与 alpha，零偏移环绕光晕）、`innerShdw`（填充描边后近似内阴影）；形状（`spPr`）与文本 run（`rPr` / 样式链缺省 run）均生效；3D 立体（`sp3d` / `scene3d`）保留 2D 近似 |
| 图片 | 一级 | `pic`（PNG / JPEG / GIF / BMP / WebP / SVG / TIFF / EMF / WMF / PICT）与图片填充、按形状几何裁剪（`srcRect`）、旋转翻转；EMF/WMF 由 core metafile 引擎、PICT 由 core PICT 引擎光栅化至 canvas 后参与裁剪与填充（未识别记录经 `metafile.record` / `pict.opcode` 一次性告警），TIFF 由 core TIFF 解码；字节损坏或格式未知时占位并提示 `slide.image`（每个 deck 一次） |
| 表格 | 一级 | `tableStyles.xml` 表格样式（首行 / 镶边等条件区域），列宽行高、单元格文本（含段落格式）与填充、四边与对角线边框（`lnL`/`lnR`/`lnT`/`lnB`/`lnTlToBr`/`lnBlToTr` 及样式链式继承）、虚线、单元格边距 |
| 组合 | 一级 | `grpSp` 旋转 / 翻转 / 缩放 / 平移仿射矩阵（围绕中心，含嵌套组合）递归应用；子形状 `a:grpFill` 引用最近一层 `grpSpPr` 组填充（嵌套继承，显式填充优先） |
| 图表 / SmartArt | 一级 | `graphicFrame` 识别 `c:chart` 与 `dgm:relIds`：图表经 rel 读 `ppt/charts/chartN.xml`（及其 rels 的 chartStyle / chartColorStyle 回填背景与调色板），`parseChartSpace` → `SlideChart.spec` 由 `paintChart` 绘制；SmartArt 优先读 `ppt/diagrams/drawingN.xml` 的 `dsp:spTree` 预渲染形状树（复用形状解析：几何 / 填充 / 文本），drawing 缺失时回退 `dataN.xml` 节点文本简易布局块；缺数据提示 `chart.data`、未知类型提示 `chart.type` |
| 嵌入对象与媒体 | 一级 | 解析为 `SlideOle` / `SlideMedia` 元素：OLE 对象（`graphicFrame` 的 `p:oleObj`，兼容 `mc:AlternateContent` 包裹）优先取预览图（`graphicData/p:pic` 或 `oleObj` 内 `p:pic`，EMF/WMF 经 metafile 光栅化）按框裁切绘制，完全无可用预览图时以占位框呈现并提示 `slide.unsupported`（每个 deck 一次）；视频 / 音频（`a:videoFile` / `a:audioFile` / `p14:media` / `p:media`）绘制 poster 封面（按框裁切）并叠加矢量播放三角 / 音符图标，不播放媒体本身；无 poster 时占位框呈现（不告警） |
| 渲染 | — | Canvas 逐页绘制，缩放（默认按视口与内容动态判断：移动端或 PC 下内容宽或高超渲染区域 1.5 倍时默认适应窗口，否则 100%；可选适应窗口 / 固定比例）、翻页与页码输入跳转（输入页码回车或点击跳转，越界夹取）、当前页图片异步加载期间悬浮加载提示、DPR 适配 |

## ppt（plugin-ppt）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 记录流 | 一级 | `PowerPoint Document` 流：`Document` / `Slide` / `PersistDirectory` 定位每页，`SlideListWithText` 顺序与大纲文本、`PPDrawing` 进入 OfficeArt 容器 |
| 文本样式 | 一级 | `StyleTextPropAtom`（字符粗/斜/下划线/删除线/阴影/浮雕/字号/颜色/字体索引，段落对齐/行距/段前后距/缩进/项目符号/制表位）、`TxMasterStyleAtom` 母版样式继承、`TextRulerAtom`、`ColorSchemeAtom` 默认文字色、`FontCollection` 字体名；`TextCharsAtom` / `TextBytesAtom`、`OutlineTextRefAtom` 大纲文本引用；文本阴影与浮雕按 2D 近似绘制（暗色投影 / 左上高光） |
| 形状与填充 | 一级 | `Sp` / `FSP`（MSOSPT 形状类型 → 预设几何、水平/垂直翻转）/ `FOPT` 属性：纯色与线性/径向渐变、线条颜色/粗细/虚线、旋转；`ClientTextBox`：`anchor` / `wrap` / 文本内边距 |
| 组合 | 一级 | `SpgrContainer` + `FSPGR` 子坐标矩形与分组锚点构造仿射矩阵（含嵌套组合） |
| 图片 | 一级 | 按 `OfficeArtBStoreContainer(0xF001)` → `BSE(0xF007)` 顺序枚举 BLIP，`pib` 1 基索引精确对应；按 BLIP 类型精确映射：`0xF01A` EMF、`0xF01B` WMF、`0xF01C` PICT（由 core 图元引擎光栅化为 canvas；`0xF01C` BLIP 从 `00 11 02 FF` 标记定位 PICT 起点）、`0xF01D`/`0xF02A` JPEG、`0xF01E` PNG、`0xF01F` DIB（补齐 BMP 文件头）、`0xF029` TIFF（由 core TIFF 解码）；OLE / 图表 / 媒体对象的预览 BLIP 同法按图片绘制；仅损坏或未知数据占位并提示 `slide.image`（每个 deck 一次） |
| 图表 / OLE / 媒体 | 一级 | 以预览 BLIP 呈现静态外观：图表、OLE 对象、媒体对象的 `pib` 形状按图片绘制（EMF/WMF 预览由 core metafile 光栅化）；不播放音视频 |
| 单页失败 | — | 容错：某页解析异常时跳过该页并提示 `slide.page_failed` |

## docx（plugin-word）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 段落 | 一级 | 对齐（左/中/右/两端对齐；两端对齐除段末行外按行内剩余宽度拉伸：CJK 逐字、拉丁词间隙，行末空白不参与，最后一行保持左对齐）、左右缩进、首行缩进 / 悬挂缩进、段前段后距、行距（倍数 / 固定）、段前分页、底边框、底纹 |
| 字符格式 | 一级 | 粗体、斜体、下划线、删除线、字号、颜色（含主题色 + tint/shade）、高亮、上/下标、西文与东亚字体、超链接（渲染为可点击 `<a>`） |
| 样式继承 | 一级 | `docDefaults` → 段落样式（`basedOn` 继承链）→ 字符样式 → 直接格式 |
| 列表 | 一级 | `numbering.xml` 自动编号与项目符号（含多级） |
| 表格 | 一级 | 列宽（`tblGrid`）、`gridSpan` 水平合并、`vMerge` 垂直合并、单元格底纹、垂直对齐、行高、四边与内部边框、逐格 `tcBorders`（top / bottom / left / right 与对角线 `tl2br` / `tr2bl`）；长表格按整行跨页分页 |
| 图片 | 一级 | `w:drawing`（DrawingML inline）与 `w:pict`（VML `v:imagedata`）图片，按原尺寸/比例排版；PNG / JPEG / GIF / BMP / WebP / SVG / TIFF / EMF / WMF 均按原貌呈现（EMF/WMF 由 core metafile 引擎光栅化为 canvas 图块，TIFF 由 core TIFF 解码）；外链图片（`TargetMode="External"`）直接按 URL 加载，加载失败时占位并提示 `word.image`；数据损坏或格式未知时占位并提示 `word.image` |
| 浮动对象与绕排 | 一级 | `wp:anchor` 图片 / 文本框 / 图形：相对页、页边距、栏、段落定位（`posOffset` 偏移或 `align` 对齐）、四向间距、绕排（`wrapSquare` 与 `wrapTight` / `wrapThrough` 按矩形近似、`wrapTopAndBottom` 上下避开、`wrapNone` 不绕排）、`behindDoc` 衬于文字下方、`relativeHeight` 层叠 |
| 文本框 | 一级 | DrawingML（`wps:wsp` + `txbxContent`，内联与浮动）与 VML（`v:shape` + `v:textbox`）文本框：填充、边框、内边距（`lIns`/`tIns`/`rIns`/`bIns`、VML `inset`）、垂直对齐，框内段落文字递归排版 |
| 分节与页面设置 | 一级 | 每节 `sectPr` 独立纸张尺寸与页边距，按页渲染；分节类型（下一页 / 连续 / 奇数页 / 偶数页）、首页不同 `titlePg`、奇偶页不同（`facingPages` / `settings.xml` 的 `evenAndOddHeaders`） |
| 分栏 | 一级 | `w:cols` 多栏（栏数、栏间距、各栏宽度、分隔线），先填满当前栏再流入下一栏、排满后进入下一页；`w:br w:type="column"` 分栏符 |
| 页眉页脚 | 一级 | 按节关联 default / first / even 页眉与页脚（未声明的类型沿上一节继承），逐页按首页与奇偶规则选择渲染，支持页眉页脚距离（`pgMar` 的 `header` / `footer`） |
| 脚注 / 尾注 | 一级 | `footnotes.xml` / `endnotes.xml` 内容解析与正文上标编号引用；按引用所在页收集并在页底以分隔线 + 编号区渲染（同 id 的脚注与尾注互不干扰）；编号格式（decimal / lowerRoman / upperLetter 等）与起始值取节属性 `footnotePr` / `endnotePr`；内容缺失时以引用编号占位展示 |
| 图表 | 一级 | `w:drawing` 的 chart graphic → rel → `word/charts/chartN.xml`（及其 rels 的 chartStyle / chartColorStyle），`parseChartSpace` 解析为 `DocChart` 按图片块参与排版（inline 或浮动定位），`paintChart` 绘制到 canvas 图块；缺数据提示 `chart.data`、未知类型提示 `chart.type` |
| SmartArt | 一级 | `w:drawing` 的 diagram graphic → `r:dm` → `word/diagrams/drawingN.xml` 预渲染形状树（几何 / 填充 / 文本）绘制到 canvas 图块；drawing 缺失或无可用形状时回退 `dataN.xml` 节点文本简易布局块 |
| 嵌入对象（OLE） | 一级 | `w:object` 优先取 VML `v:imagedata` 预览图（EMF/WMF 由 core metafile 引擎光栅化）；`w:drawing` 的 OLE graphic（含 `mc:AlternateContent` 包裹，Choice 优先、无产出回退 Fallback）优先取 `p:oleObj` / `p:pic` 预览图，按图片参与排版（含浮动定位）；无可用预览图时以 `[嵌入对象]`（可读取 ProgID 时带 ProgID）占位并提示 `word.object` |
| 图片格式 / 缺失 | — | 容错：外链加载失败、数据损坏或格式未知的图片按占位展示并提示 `word.image` |
| 渲染 | — | 分页 DOM，每页固定尺寸容器 + 页面虚拟化（仅填充视口附近页，进入视口的页面填充期间显示页面级加载占位）、当前页页码显示与滚动同步、输入页码跳转（回车或点击跳转，越界夹取）、缩放（默认按视口与内容动态判断：移动端或 PC 下页面宽或高超渲染区域 1.5 倍时默认适应窗口，否则 100%；可选适应窗口 / 固定比例）、文字可选中复制 |

## doc（plugin-word）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 文本提取 | 一级 | FIB → `0Table`/`1Table` CLX → PlcPcd 分片表；压缩 ANSI（按代码页解码）与 UTF-16LE 文本；CP 子文档映射（正文 `ccpText`、脚注、页眉页脚、尾注） |
| 字符格式 | 一级 | CHPX：粗体、斜体、下划线（`CKul` ToggleOperand）、删除线、字号、颜色、高亮、上下标、`CRgFtc0`/`CRgFtc1`/`CRgFtc2` 西文与东亚字体；域结果文本保留 |
| 样式表（STSH） | 一级 | 段落样式（`istdBase` 继承链：对齐、段前段后、缩进、行距等）与字符样式（粗体/斜体/颜色等）；`CPlain` 清空与 ToggleOperand 反转语义；STSH 损坏时提示 `doc.styles` 并继续以直接格式解析 |
| 段落格式 | 一级 | PAPX：对齐（左/中/右/两端对齐，与 docx 共用两端对齐拉伸逻辑）、左右缩进、首行 / 悬挂缩进、段前段后距、行距（倍数 / 固定）、段前分页、四边框（新式 8 字节 `Brc` 与旧式 4 字节 `Brc80`）与底纹（`PShd` / 旧式 `Shd80`） |
| 列表 | 一级 | `PlfLst`（9 级 LSTF/LVL）+ `PlfLfo`（LFO + LFOLVL 覆盖）：起始编号覆盖、独立实例计数、十进制 / 大小写罗马 / 大小写字母 / 项目符号 / 中文数字等 `nfc` 格式、级别缩进与编号后缀 |
| 表格 | 一级 | `TDefTable` + TC80：列宽、`horzMerge` 水平合并、`vertMerge` 垂直合并、`wWidth`、垂直对齐、底纹（`TDefTableShd80`）、逐格四边框（TC80 `Brc80`）、表级四边与内部边框（`TTableBorders80`）、行高（`dyaRowHeight`）与 `inTable` 多段单元格；长表格按整行跨页分页 |
| 图片与嵌入对象 | 一级 | `Data` 流 PICF 精确截取（`lcb` / `cbHeader` / `dxaGoal` / `dyaGoal`）的 PNG / JPEG / GIF / BMP / TIFF / EMF / WMF（裸 DIB 补齐 BMP 文件头），按 `dxaGoal` / `dyaGoal` 尺寸输出；EMF/WMF 由 core metafile 引擎光栅化为 canvas 图块、TIFF 由 core TIFF 解码；`CFOle2` 对象优先取 PICF 预览图（含 EMF/WMF）按图片绘制；损坏图片或无预览图的嵌入对象按占位展示并提示 `doc.image` / `doc.object` |
| 分节与页面设置 | 一级 | `PlcfSed` 逐节独立 SEPX：纸张尺寸与页边距、分节类型（下一页 / 连续 / 奇数页 / 偶数页）；页眉页脚（`PlcfHdd` 每节 6 个 story）按节继承内容，默认 / 首页 / 偶数页选择由本节 story 判定 `titlePg` / `facingPages` |
| 分栏 | 一级 | SEPX `SCcolumns` / `SDxaColumns` / `SFEvenlySpaced` / `SDxaColWidth` / `SDxaColSpacing`：等宽与不等宽多栏，先填满当前栏再流入下一栏、排满后进入下一页 |
| 脚注 / 尾注 | 一级 | `PlcfFnd` / `PlcfEndRef` 引用点与 `PlcfFtn` / `PlcfEdn` 子文档：正文上标编号引用（`\x02`），按引用所在页收集并在页底以分隔线 + 编号区渲染；脚注与尾注编号独立 |
| 换行与分页 | 一级 | 手动换行（`\x0b`）与分页符（`\x0c`） |
| 图表 / SmartArt | 一级 | 二进制 doc 中通常以 OLE 对象存在：优先取 PICF 预览图（含 EMF/WMF，由 core metafile 引擎光栅化）按图片绘制，否则以占位框呈现并提示 `doc.object` |
| EMF/WMF 矢量图 | 一级 | 由 core metafile 引擎解析绘制（MS-EMF / MS-WMF 常用绘图、文本、位图，EMF 路径 BeginPath/EndPath/CloseFigure/FillPath/StrokePath/StrokeAndFillPath/AbortPath、EMF/WMF 区域 FillRgn/FrameRgn/InvertRgn/PaintRgn、EMF 渐变 GradientFill、位图 BitBlt/StretchBlt/AlphaBlend 等记录光栅化到 canvas；未识别记录跳过并经 `metafile.record` 一次性告警），PICF 中按 `dxaGoal` / `dyaGoal` 尺寸排版 |
| 渲染 | — | 与 docx 共用排版引擎与分页 DOM 渲染器（虚拟页、页面级加载占位、滚动同步页码与页码跳转、默认动态缩放、文字可选中） |

## rtf（plugin-word）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 格式识别 | 一级 | 魔数 `{\rtf`（允许 UTF-8 BOM 与前导空白）返回 100；`rtf` 扩展名兜底权重 60；由 word 插件解析并复用分页渲染器 |
| 字体与颜色 | 一级 | `fonttbl` 字体表 `\fN`；`colortbl` 颜色表（开头分号表示自动色索引 0；无前导分号时首个 RGB 按索引 0 处理） |
| 字符格式 | 一级 | 粗体、斜体、下划线、删除线、`\fsN`（半磅）、前景色与高亮色、`\super` / `\sub` / `\nosupersub`、`\plain` 复位、`\v` 隐藏文本 |
| 段落与页面 | 一级 | 对齐（左/中/右/两端）、左右与首行缩进、段前段后距（twip→pt）、行距（`\slN\slmult1` 按 N/240 倍）、页面尺寸与页边距（twip→px）、分页符 |
| 文本编码与转义 | 一级 | `\uN` Unicode 与 `\ucN` 回退字符跳过；`\'hh` 与原始字节按 `\ansicpg` 解码（gbk / big5 / shift_jis / euc-kr / utf-8 / windows-*）；`\\` `\{` `\}` `\~` `\_` `\tab` `\line` `\page`；`\binN` 跳过二进制段 |
| 域与忽略目标 | 一级 | 忽略域指令 `fldinst` 并保留域结果；忽略 `pict` / `object` / `shp` / 样式表 / 文档信息 / 页眉页脚等 destination 与 `{\*...}` 可忽略目标；`\pict` 与 `\object` 各告警一次 `rtf.image` / `rtf.object` |
| 表格 | 一级 | 基础表格 `\trowd` / `\cellx` / `\cell` / `\row` / `\trrh`：列宽边界、合并列宽、行高、单元格内段落；缺省 `\row` 时按新 `\trowd` 隐式收尾上一行 |
| 渲染 | — | 复用 docx / doc 共用排版引擎与分页 DOM 渲染器；空文档至少生成一个空段落；非 RTF 输入抛 `UNSUPPORTED_FORMAT` |

## pdf（plugin-pdf）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 文件结构与交叉引用 | 一级 | 传统 xref 表与 xref 流，沿 `/Prev`、`/XRefStm` 读取增量链；解析对象流 `ObjStm`；xref 缺失或损坏时扫描 `obj` 重建并提示 `pdf.repair` |
| 流过滤器 | 一级 | Flate（含裸 deflate）、LZW、ASCIIHex、ASCII85、RunLength 与 Predictor 解码；DCT 流直接作为 JPEG 图像使用；JPX / CCITT / JBIG2 跳过 |
| 页面树 | 一级 | 最多 64 层嵌套、1000 页（超限提示 `pdf.truncated`）；继承 MediaBox、CropBox、Resources、Rotate；缺少 CropBox 时取 MediaBox；Rotate 按 90° 取整并交换宽高 |
| 图形状态与颜色 | 一级 | `q/Q/cm/w/J/j/M/d/gs`、`g/G/rg/RG/k/K/cs/CS/sc/scn`；灰度、RGB、CMYK；ICC 按分量数近似、Indexed / Separation 近似为灰度（不做色彩管理）；15 种混合模式与 `ca`/`CA` 透明度 |
| 路径与绘制 | 一级 | `m/l/c/v/y/h/re` 路径；`W/W*` 裁剪；`S/s/f/f*/B/B*/b/b*/n` 填充与描边；线宽、端点/连接/斜接、虚线（`d`）；平铺图案填充跳过（`pdf.pattern`）、图案描边按灰色近似（`pdf.pattern`） |
| 渐变 | 一级 | 轴向 / 径向渐变（ShadingType 2 / 3）与函数（Type 0 八位采样 / Type 2 指数 / Type 3 样条）；其他着色类型与函数类型跳过（`pdf.shading`） |
| 图像 | 一级 | JPEG 直通（DCT）；原始图像支持灰度 / RGB / CMYK / Indexed / ICC / ImageMask，BPC 1/2/4/8/16、Decode 与 SMask；内联图像（`BI`）；不支持编码（JPX/CCITT/JBIG2 等）跳过并提示 `pdf.image`；单图超过 16384px 或 3200 万像素、文档图像总量超过 6400 万像素时跳过（`pdf.image`） |
| 表单 XObject | 一级 | `Do` 调用 Form XObject：Matrix、BBox 裁剪、Resources 继承，最多 12 层嵌套（超限 `pdf.truncated`） |
| 字体与文本 | 一级 | Type1 / TrueType / Type3 / MMType1 简单字体经系统字体近似（Type3 提示 `pdf.font`）；WinAnsi / MacRoman / Standard 编码与 Differences、ToUnicode；Type0 支持 Identity、UCS2、UTF16、嵌入 CMap、GBK、Big5、Shift_JIS、EUC-KR；`Tc/Tw/Tz/TL/Ts/Tr/Tf/Td/TD/Tm/T*/Tj/'/"/TJ`；文字渲染模式 3 与 7 不绘制，4–7 不做文字裁剪；不解析嵌入字形轮廓 |
| 渲染与交互 | — | Canvas 单页显示（DPR ≤ 2、画布 ≤ 2400 万像素，ResizeObserver 适配）；工具栏按钮、页码输入跳转（回车或点击跳转，越界夹取）、←/→、PageUp/PageDown、空格、滚轮在滚动边缘翻页、触屏横滑翻页；缩放默认动态判定（移动端或 PC 下页面宽或高超渲染区域 1.5 倍时默认适应窗口，否则 100%，PDF pt 按 96dpi 换算 CSS 像素），可选「适应窗口」与 50%–300% 预设；页面旋转；当前页图片异步加载期间悬浮加载提示；页面解析失败按空白页或提示呈现；`destroy` 释放监听与待处理图像 |
| 加密 | — | 容错：存在 `/Encrypt` 直接抛 `ENCRYPTED` |

## 图片（plugin-image）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 格式识别 | 一级 | 魔数优先（core `sniffImageMime` 覆盖 PNG/JPEG/GIF/BMP/WebP/TIFF/SVG/EMF/WMF/PICT，插件补充 ICO/CUR 的 ICONDIR 与 AVIF 的 `ftyp`），扩展名兜底（魔数命中权重 100、扩展名 1） |
| 尺寸解析 | 一级 | PNG 读 IHDR；GIF 读逻辑屏幕；JPEG 读 SOF；BMP 读文件头；WebP 支持 VP8 / VP8L / VP8X；TIFF / BigTIFF 读首个 IFD；SVG 读 width/height（含单位换算）或 viewBox，默认 300×150；ICO / CUR 取首个目录项（0 表示 256）；AVIF 读 `ispe` box；EMF / WMF / PICT 经 core 解析 |
| 渲染路径 | 一级 | PNG / JPEG / GIF / BMP / WebP / SVG / ICO / CUR / AVIF 经浏览器原生 `<img>` 解码；TIFF 经 core `decodeTiff` + `rasterToCanvas`；EMF / WMF 经 core `renderMetafileToCanvas`；PICT 经 core `renderPictToCanvas`（未识别记录沿用 `metafile.record` / `pict.opcode` 告警） |
| 交互与信息栏 | — | 信息栏显示「格式 · 宽 × 高」；默认缩放动态判定（移动端或 PC 下图片宽或高超渲染区域 1.5 倍时默认适应窗口，否则 100%）；缩放「适应窗口」与 25%–400% 预设；旋转 90°；双击切换适应 / 100%；键盘 `+`/`-`/`0`/`1`/`R`；ResizeObserver 适配；`destroy` 清理 DOM 与监听 |
| 解码失败 | — | 原生解码失败、无可用地址或 core 解码/光栅化失败时显示错误文案并提示 `image.decode` |

## 压缩包（plugin-archive）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 格式识别 | 一级 | 魔数优先（ZIP `PK\x03\x04`、RAR `Rar!\x1a\x07`、GZIP `1f 8b`、TAR ustar 魔数或首块校验和；7z 魔数权重 100 但仅返回不支持占位，原因见「7z」行），含 OOXML 条目的 ZIP 返回 0 交由 Office 插件；扩展名兜底（zip / rar / tar / gz / tgz 权重 1） |
| ZIP | 一级 | core `ZipArchive` 读取中央目录，按条目按需解压 stored / deflate（method 0/8）；文件名支持 UTF-8，未设置 UTF-8 标志位时先严格 UTF-8 再回退 GBK；加密条目在树中标记“加密”且点击提示不支持；ZIP64、其他压缩算法与加密 ZIP 解压不支持 |
| RAR | 一级（解压） | `node-unrar-js`（MIT，内联由官方 unRAR 6.1.7 编译的 WASM，仅用于解压）列出条目并按名称抽取；RAR4 / RAR5 常规压缩包；分卷 RAR 抛 `UNSUPPORTED_FORMAT`，头部加密抛 `ENCRYPTED`，条目加密标记并在点击时提示不支持 |
| TAR | 一级 | 自研解析：支持 ustar prefix（155 字节前缀）、GNU longname（`L`）与 PAX path（`x`）长路径；校验每块 checksum（有符号/无符号两种口径）；链接/设备等特殊条目仅列名不持有数据；校验失败抛 `CORRUPT` |
| GZ / TGZ | 一级 | GZIP 解压后内容为 TAR 时按 TGZ 展示目录树；单文件 GZ 取 GZIP 头 FNAME（支持 GBK 回退）为文件名，缺失时取宿主文件名去掉 `.gz`/`.tgz` 后缀；解压前校验 ISIZE 与压缩比（防压缩炸弹） |
| 目录树 | 一级 | 左侧概要（格式徽标、文件数、文件夹数、总大小）与树形目录：目录优先、同级按名称排序、隐式目录自动补齐、同名冲突保留先出现的条目、路径反斜杠规范化；文件条目按类别显示图标并着色（压缩包、文本 / 配置 / 源码、图片、PDF、Word、Excel / 表格、PPT、音频、视频，同类扩展共用同一图标，未知类型使用通用文件图标）；文件条目显示大小；条目较多（>300 文件）时仅展开顶层目录，其余按需展开并懒构建子节点 DOM；节点为可聚焦按钮，支持键盘操作；移动端窄屏改为上下布局 |
| 包内预览 | 一级 | 点击文件后按条目按需解压（不整包解开），把字节交给宿主内嵌预览服务渲染到右侧；支持懒加载对应格式插件（如包内 PDF / 图片 / Office 文档），子预览继承各自插件的缩放与翻页能力；未被插件认领但内容判定为文本的条目自动回退到 core `textPlugin` 文本预览（INI / JSON / SQL / 日志与源码高亮、JSON 美化、日志级别高亮、Markdown 默认渲染与原文切换、大文本虚拟滚动）；其余未知类型、二进制内容、加密条目显示“不支持预览”，无法解压显示“不支持预览”，解压异常或超限显示“预览失败”；切换文件或销毁时自动销毁上一个子预览；初始显示“点击左侧文件进行预览” |
| 7z | — | 暂不支持：浏览器端解压 7z 需内联体积较大的第三方 WASM 库（且 BCJ2、固实压缩、加密头等 7z 变体兼容与许可维护成本较高），会显著增大插件体积并偏离本库“轻量自研 + 少量依赖”的定位，因此暂未引入。识别到 7z 魔数时仅展示“不支持预览”占位，不列入插件 `formats` |
| 安全限额 | — | 复用 `Limits`：条目数 `maxZipEntries`、单条目 `maxZipEntryBytes`、累计解压 `maxZipTotalBytes`、GZIP 压缩比 `maxZipRatio`；超限抛 `LIMIT_EXCEEDED`。目录浏览不受单条目大小上限影响，仅解析阶段限制条目数；单条目与累计解压限额在抽取/预览时校验 |
| 损坏与加密 | — | 损坏压缩包抛 `CORRUPT`（TAR 校验失败、RAR 目录读取失败、非法 GZIP 头等）；需密码解压的 RAR 抛出 `ENCRYPTED`，渲染阶段映射为“不支持预览” |

## 文本预览（core 内置 textPlugin）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 内容识别与编码 | 一级 | 先按文件头魔数排除二进制（PNG / JPEG / GIF / ZIP / RAR / GZIP / 7z / XZ / OLE2 / ELF / PDF / SQLite / 音频视频等），再按 BOM 识别 UTF-8 / UTF-16LE / UTF-16BE，检查前 1KB 是否含 NUL 或异常控制字节，随后严格 UTF-8 解码、失败回退 GBK；空文件按 UTF-8 文本处理；确认不是文本时抛 `UNSUPPORTED_FORMAT` |
| 语言识别 | 一级 | 特殊文件名（Dockerfile* / Makefile / GNUmakefile / `.bashrc` / `.zshrc` / `.profile` / `.env*` / `.editorconfig` / `.npmrc` / `.gitconfig` / Rakefile / Gemfile / Vagrantfile / Jenkinsfile* 等）优先；其次扩展名映射（ini / cfg / conf / properties / toml、json / jsonc / json5 / geojson、sql、log、txt / tsv 等纯文本，以及常见编程语言、脚本、样式与标记后缀）；未知后缀或纯文本后缀按内容嗅探 shebang、XML/HTML、JSON、日志头与 INI 形态 |
| 语法高亮 | 一级 | 按行分词且 token 不重叠：JavaScript / TypeScript / Java / Kotlin / Groovy / Python / Go / Rust / C / C++ / C# / PHP / Ruby / Shell / PowerShell / Batch / VB / Swift / Dart / Scala / Lua / R / Perl、SQL（大小写不敏感）、INI（节 / 键 / 值 / 行内注释）、JSON（键与字符串值区分）、日志（级别词与时间戳）、CSS、HTML/XML、YAML、Markdown、Dockerfile、Makefile；所有文本以 `textContent` / 文本节点写入 DOM，不解析 HTML；样式通过 `<style id="openloom-fileviewer-text-style">` 幂等注入 |
| JSON 美化 | 一级 | 合法 JSON 在未截断且长度不超过 `TEXT_JSON_PRETTY_MAX_CHARS`（4MB）时以 2 空格缩进美化后高亮展示，工具栏标注“已美化”；超过 4MB、被截断或解析失败时保留原文并触发 `text.json` 告警，解析失败显示“JSON 解析失败”降级横幅；空 JSON 不报错也不美化 |
| 日志级别高亮 | 一级 | 兼容 openloom 日志格式（头行 `LEVEL  YYYY-MM-DD HH:mm:ss.SSS #pid ...`，消息在下一行，ERROR 后接异常堆栈续行）、`[时间戳] [LEVEL]`、`时间戳 LEVEL` 与行首 `LEVEL:` / `LEVEL `；逐行预计算级别，续行与堆栈继承最近一条日志头级别；WARN 行橙色、ERROR 行红色，整行底色 + 左边框 + 文字色与级别词多重区分；内容嗅探要求级别词大写，避免把普通英文句子误判为日志 |
| 大文本渲染 | 一级 | 解析阶段按 `Limits.maxTextBytes`（默认 16MB）截断，UTF-16 保持偶数字节并去末尾不完整字符、尽量对齐行尾，触发 `text.truncated` 告警，工具栏显示语言 / 编码 / 行数 / 已截断与实际、总大小；行偏移用 `Uint32Array`、日志行级别用 `Uint8Array`；行数 > 2000 或字符数 > 200000 时启用虚拟滚动，仅渲染可视区及上下 8 行缓冲，滚动经 rAF / setTimeout 节流，超过最大滚动高度时按比例压缩映射；单行超过 2000 字符时截断渲染并提示总字符数 |
| Markdown 渲染 | 一级 | `.md` / `.markdown` / `.mdx` 默认显示渲染视图并可通过工具栏图标按钮切换原文，两视图各自保留滚动位置，原文大文档仍走虚拟滚动；支持 ATX / Setext 标题、段落与软 / 硬换行、粗体 / 斜体 / 粗斜体 / 删除线、行内代码、围栏代码块（反引号或波浪线围栏，可带语言标签并复用按行高亮，单行超过 2000 字符按纯文本展示）、可嵌套引用、可嵌套有序 / 无序列表、任务列表（只读复选框）、分隔线、GFM 表格（列对齐与转义竖线）、链接与自动链接、图片占位；原始 HTML 按文本显示不解析；链接仅允许 http / https / mailto 与相对地址，外部链接带 `target="_blank"` 与 `rel="noopener noreferrer"`，`javascript:` / `data:` / `vbscript:` 等协议不生成链接；图片不创建 `img` 节点也不自动加载远程资源，仅显示占位与安全地址链接；渲染字符上限 `MARKDOWN_RENDER_MAX_CHARS`（20 万字符），超出时尽量按行边界截断并提示切换原文；渲染全程使用 DOM API 与 `textContent` |
| 渲染与状态 | — | 工具栏显示语言徽标、编码、行数、大小与“已美化 / 已截断”标记，Markdown 额外提供“原文 / 渲染”切换按钮（图标 + 文字与 `aria-label`，窄屏高度 34px、粗指针 ≥38px）；截断、Markdown 渲染裁剪与 JSON 失败显示横幅；空文件显示“空文件”；`destroy` 清理滚动监听、定时器、`ResizeObserver` 与根节点并幂等 |
| 内嵌回退 | — | 压缩包等内嵌预览在插件未命中且内容判定为文本（`isProbablyText`）时自动以 `textPlugin` 创建子预览；已由专用插件声明但未命中的非文本后缀不抢占（如 `.svg`）；core 顶层 `OpenLoomFileViewer.open` 对未注册格式仍按既有契约抛 `UNSUPPORTED_FORMAT`，element 与 playground 已注册 `textPlugin` 可直接打开文本文件 |
| 权限与安全 | — | 解析产物为纯字符串与 TypedArray（可结构化克隆，Worker 中执行）；渲染全程不拼接 HTML，不创建脚本或外部资源节点（Markdown 图片只渲染占位，不创建 `img`，不自动请求远程资源） |

## 不适用范围与口径边界

以下内容明确不在「一级」范围内，属于静态只读预览的口径边界：

- **动画与幻灯片切换**：只呈现幻灯片的静态版面（最终状态），不播放动画时间线与切换效果。
- **音视频播放**：pptx / ppt 的视频与音频只绘制 poster 封面与矢量播放三角 / 音符图标，不播放媒体本体，不显示媒体时长控件。
- **文本字形度量**：文字内容、字号、颜色、对齐、换行、缩进与段落样式按一级保证；逐像素字距与精确行高由浏览器字体度量近似。
- **3D 立体效果（sp3d / scene3d）**：形状的 3D 立体旋转、挤出与材质按 2D 近似绘制，不影响主体几何、填充与文字；阴影 / 光晕 / 内阴影近似已按一级支持。
- **3D 图表投影精度**：3D 柱形 / 条形 / 饼图 / 折线 / 面积按 `view3D` 参数（`rotX` / `rotY` / `perspective` / `gapWidth` / `gapDepth` 等）做斜投影与椭圆投影近似绘制，不追求与 Office 逐像素一致。
- **EMF / WMF 罕用记录**：MS-EMF / MS-WMF 未覆盖的罕用记录（如部分 ICM / 打印 / 元文件嵌入记录）跳过不影响其余记录绘制，并通过 `metafile.record` 一次性告警；PICT 未识别 opcode 安全停止并保留已解析内容，通过 `pict.opcode` 一次性告警。
- **PICT 能力边界**：QuickDraw 记录集无 GSave/GRestore 与文本对齐 opcode，PICT 文本固定左对齐基线绘制；v1/v2 常用绘图、颜色、文本、线/矩形/圆角矩形/椭圆/弧/多边形/区域/裁剪/注释/EndPic 与 1/2/4/8/16/24/32 位 PackBits 位图按记录回放。
- **图表类型与数据**：未知图表类型绘制占位并提示 `chart.type`，缺失数据提示 `chart.data`。
- **加密文档**：xls 的 `FILEPASS` 等加密文件直接抛 `ENCRYPTED` 错误。
- **未知形状预设**：约 290 项 DrawingML 预设之外的新未知预设按矩形近似并提示 `slide.shape`（仅兜底）。
- **加密 PDF**：存在 `/Encrypt` 的 PDF 直接抛 `ENCRYPTED`，不提供解密与密码输入。
- **PDF 字体与字形**：不解析嵌入字体的字形轮廓，简单字体与 Type3 均按系统字体近似（Type3 提示 `pdf.font`）；逐像素字距与精确字形由系统字体度量近似。缺少 ToUnicode 的复合字体文字留空但保留排版占位。
- **PDF 图像编码与颜色管理**：JPX（JPEG 2000）、CCITT、JBIG2 等编码与平铺图案不渲染（跳过并告警）；ICC / Indexed / Separation 颜色空间近似处理，不做色彩管理。
- **独立图片的原生解码**：AVIF / WebP / SVG 等由浏览器原生解码，支持程度取决于浏览器版本；不支持的浏览器显示解码失败文案并提示 `image.decode`。
- **压缩包范围边界**：7z 暂不支持（浏览器端解压需内联体积较大的第三方 WASM 库，变体兼容与许可维护成本高，仅识别魔数并提示不支持）；不支持 ZIP64、非 stored/deflate 的 ZIP 压缩算法、分卷 RAR、加密 ZIP 解压与需密码的 RAR（仅提示不支持）；单文件 GZ 仅保留 GZIP 头部记录的文件名；`tar.gz`/`tgz` 依赖解压后 TAR 识别；包内未被插件认领的文本内容自动回退文本预览，其余不支持类型显示“不支持预览”；压缩包只读浏览，不支持编辑、解压导出或嵌套压缩包的递归展开（包内压缩包可作为普通文件继续预览其目录）。
- **文本预览边界**：超过 `maxTextBytes`（默认 16MB）的文本被截断展示并告警 `text.truncated`，不提供全文分页加载；单行超过 2000 字符截断渲染并提示总字符数；语法高亮按行独立分词，不维护跨行状态（多行块注释 / 三引号字符串内部按普通文本或行内规则近似）；JSON 超过 4MB 或被截断时不美化，仅按原文高亮；GBK 仅在 UTF-8 失败后回退，其他编码（Big5 / Shift_JIS 等）不保证正确解码；日志级别识别依赖常见头行格式，不含级别的续行沿用上一条头行级别；Markdown 渲染覆盖常见 GFM 子集，不解析原始 HTML、不执行内嵌脚本、不自动加载图片，渲染视图超过 20 万字符时仅展示前部并提示切换原文查看完整内容；Markdown 代码块语言标签映射不到已知语言时按纯文本展示。
- **CSV 范围边界**：CSV 仅按单个工作表 `Sheet1` 预览，不解析公式、样式与多表；分隔符自动识别范围为 `,` / `\t` / `;` / `|`，编码支持 UTF-8、UTF-16 BOM 与 GBK 回退；无法识别的二进制内容抛 `UNSUPPORTED_FORMAT`。
- **RTF 范围边界**：RTF 支持常用排版子集（字体 / 颜色 / 段落与页面设置 / 字符格式 / 基础表格），不支持内嵌图片、嵌入对象、自动编号列表、页眉页脚、脚注尾注、完整样式表继承与域计算；`\pict` 与 `\object` 跳过并分别告警 `rtf.image` / `rtf.object`，其余忽略目标（样式表 / 文档信息 / 页眉页脚等）静默跳过。

## 浏览器兼容与移动端

发布产物构建目标为 ES2017，插件 Worker 打包为自包含 IIFE 经典脚本，不依赖 module worker。最低支持版本与兼容措施见 [README 的「浏览器要求」](../README.md#浏览器要求)（Chrome / Edge 64+、Firefox 63+、Safari 11.1+、iOS Safari 11.3+、Android Chrome/WebView 64+）。

移动端适配范围：

| 能力 | excel | ppt | word | pdf | image | archive | text |
|---|---|---|---|---|---|---|---|
| 工具栏自动换行、不横向溢出 | 标签栏独立横滚 | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| 窄屏（≤640px）尺寸收紧 | 标签高度 38px | ✅ | ✅ | ✅ | ✅ | 改为上下布局（目录树占 38% 高度） | ✅ |
| 触控热区（`pointer: coarse` 下 ≥38px） | 标签高度加大 | ✅ | ✅ | ✅ | ✅ | 树节点最小高度 40px | ✅（Markdown 原文 / 渲染切换按钮） |
| 面板惯性滚动（`-webkit-overflow-scrolling`） | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| 触屏左右滑动翻页（横向位移 ≥48px 且明显大于纵向，纵向不误触；放大后横向可滚动时不翻页） | — | ✅ | — | ✅ | — | —（内嵌子预览继承对应插件能力） | — |
| 拦截横向滑动到边缘后的浏览器默认手势（避免 Android Chrome 右滑返回上一页） | ✅ | ✅ | ✅ | ✅ | ✅ | —（内嵌子预览继承对应插件能力） | — |
| 缩放方式 | 原生双向滚动（暂无缩放手势/控件） | 默认动态（移动端或 PC 下内容超渲染区域 1.5 倍时适应窗口，否则 100%）+ 工具栏缩放（适应窗口 / 固定比例） | 默认动态（同上）+ 工具栏缩放（适应窗口 / 固定比例） | 默认动态（同上，96dpi 换算）+ 工具栏缩放（适应窗口 / 50%–300%） | 默认动态（移动端或 PC 下图片超渲染区域 1.5 倍时适应窗口，否则 100%）/ 预设缩放 + 工具栏缩放（25%–400%） | 目录树原生双向滚动（无缩放；内嵌子预览继承对应插件缩放能力） | 原生纵向滚动（行内过长截断，无缩放；Markdown 可在渲染视图与原文间切换） |

playground 在 ≤820px 下改为纵向布局、查看区固定视口高度，≤480px 进一步收紧品牌区与按钮尺寸；playground 生产构建会把各插件已构建的 `dist/worker.js` 输出为 `assets/worker-<插件>.js` 并改写对应引用，因此需先完成 `pnpm build` 再 `pnpm --filter playground build`。已在桌面 Chrome 移动模拟视口（390×844，触控与 DPR 模拟）下实测上述行为，真机与其他内核未逐一实测。`@open-loom.com/fileviewer-element` 因动态 `import()` 懒加载插件，Firefox 最低 67+。压缩包插件窄屏（≤640px）下改为上下布局（左侧目录树占 38% 高度、右侧预览在下），触控粗指针下树节点最小高度 40px。未纳入一级范围：表格触控缩放（pinch-zoom）与缩放控件、移动端真机专项测试。

## 容错告警码清单

告警通过 `warn` 事件 / `warnings` 列表输出 `{ code, message }`（同一 code 在一次解析/渲染内按需去重），均为「资源缺失 / 损坏 / 限额 / 口径边界兜底」类容错：

| 告警码 | 触发条件 |
|---|---|
| `sheet.truncated` | 行数超过 200000 上限被截断 |
| `sheet.missing` | 引用的工作表 / 部件缺失 |
| `xls.sst` | BIFF8 SST 共享字符串表损坏或越界 |
| `sheet.formula` | 未覆盖函数 / 解析失败且无缓存结果（显示 `#NAME?`）或循环引用 |
| `csv.quote` | CSV 存在未闭合引号，已按剩余文本容错解析 |
| `slide.truncated` | 幻灯片数量超过限额被截断 |
| `slide.page_failed` | 某页解析异常，跳过该页 |
| `slide.image` | 图片字节损坏或格式未知（占位），每个 deck 一次；ppt 的 BLIP 损坏/未知同样使用该码 |
| `slide.unsupported` | OLE 对象完全无可用预览图（占位），每个 deck 一次 |
| `slide.shape` | 未知形状预设按矩形近似兜底（仅约 290 项预设之外） |
| `chart.type` / `chart.data` | 图表类型未知 / 缺少系列数据 |
| `word.styles` / `word.numbering` / `word.header` | docx 对应 XML 部件解析异常时的容错 |
| `word.image` | docx 外链图片加载失败、图片数据损坏或格式未知（占位） |
| `word.object` | docx 嵌入对象无可用预览图（占位，可带 ProgID） |
| `doc.styles` | doc 的 STSH 样式表损坏时的容错 |
| `doc.image` / `doc.object` | doc 图片损坏 / 嵌入对象无预览图（占位） |
| `rtf.image` | RTF 内嵌图片（`\pict`）暂不支持，跳过并告警一次 |
| `rtf.object` | RTF 内嵌对象（`\object`）暂不支持，跳过并告警一次 |
| `metafile.record` | EMF / WMF 中的未识别记录被跳过（一次性，不影响其余记录） |
| `pict.opcode` | PICT 遇到未识别 opcode 时安全停止并保留已解析内容绘制（一次性） |
| `pdf.repair` | PDF 交叉引用表缺失或损坏时通过扫描文件结构重建；页面树存在循环引用时跳过 |
| `pdf.truncated` | PDF 页面树嵌套过深、页数 / 内容数据 / 指令数量超过上限，或表单 XObject 嵌套过深时截断跳过 |
| `pdf.page_failed` | PDF 某页内容流解码失败、页面解析失败（按空白页显示）、未找到可解析页面或渲染失败（显示空白页） |
| `pdf.font` | PDF 字体资源缺失或无法解析（文字跳过或近似显示）、Type3 / 垂直排版 / 缺 ToUnicode 映射等近似或留空 |
| `pdf.pattern` | PDF 图案描边按灰色近似，平铺图案填充或缺失/不支持的图案资源被跳过 |
| `pdf.xobject` | PDF 引用的 XObject 资源缺失被跳过 |
| `pdf.shading` | PDF 渐变的着色类型或渐变函数类型不受支持被跳过 |
| `pdf.image` | PDF 图像不支持位深 / 编码 / 颜色空间近似或跳过、尺寸过大或总量超限跳过、解码失败，以及渲染阶段页面图像数据不完整 / 解码失败 / 无法创建地址时跳过 |
| `image.decode` | 独立图片解码失败（原生加载失败、无可用地址或 TIFF / EMF / WMF / PICT 解码失败）时显示错误文案 |
| `text.truncated` | 文本大小超过 `maxTextBytes`（默认 16MB）被截断展示（UTF-16 保持偶数字节并尽量对齐行边界），工具栏标注“已截断” |
| `text.json` | JSON 解析失败（保留原文并显示降级横幅），或超过 4MB / 被截断而跳过美化 |
