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

当前版本矩阵中，Office（xlsx / xlsb / xls / pptx / ppt / docx / doc / rtf / csv）、PDF、图片、压缩包与文本预览的功能条目均为**一级**（必须正确）：文字与段落样式、表格结构与线框、图片位置与格式、页面/网格/幻灯片尺寸、颜色与填充、数字格式与日期、图表 / SmartArt、EMF/WMF/PICT 图元文件、OLE 预览图、媒体静态外观等均按文档语义正确呈现。新增的 eml / ipynb / 音视频 / OFD / XPS / SQLite / OpenDocument / EPUB / 可执行与字节码 / 字体 / 图表（含 BPMN）/ 3D 模型 / 医疗影像 / Visio / CAD 插件按其实现能力在对应章节标注一级、二级（近似）与三级（占位 + warn）；其中结构解析与内容数据为一级，简化 DOM / Canvas 视觉还原为二级（近似）。未纳入一级范围、明确属于口径边界的内容统一列在文末「[不适用范围与口径边界](#不适用范围与口径边界)」一节，容错类告警码列在「[容错告警码清单](#容错告警码清单)」一节。

## 总览

| 格式 | 插件 | 解析 | 渲染 | 状态 |
|---|---|---|---|---|
| xlsx / xlsm / xltx / xltm | plugin-excel | OOXML（workbook / rels / sharedStrings / styles / theme / sheetN）；宏与模板变体与 xlsx 同法解析 | DOM 虚拟滚动网格 | ✅ |
| xlsb | plugin-excel | ZIP 容器内 BIFF12 二进制工作簿（`xl/workbook.bin` 记录流）：自研解析器读取共享字符串、样式、工作表数据、公式（普通 / 共享 / 数组与 ptg 解码）、条件格式、数据验证、批注与布局 | DOM 虚拟滚动网格 | ✅ |
| xls | plugin-excel | BIFF8 / BIFF5（CFB `Workbook` / `Book` 流） | DOM 虚拟滚动网格 | ✅ |
| csv | plugin-excel | 纯文本 CSV（自动识别 `,` / `\t` / `;` / `|` 分隔符，RFC 4180 引号字段，按编码判定解码） | DOM 虚拟滚动网格 | ✅ |
| pptx / pptm / potm / potx / ppsx | plugin-ppt | PresentationML（presentation / rels / 母版 / 版式 / 主题 / slideN）；宏与模板/放映变体同 pptx 解析 | Canvas（虚拟分页 + DPR 适配） | ✅ |
| ppt / pps | plugin-ppt | PowerPoint 97 记录流（CFB `PowerPoint Document` 流） | Canvas（虚拟分页 + DPR 适配） | ✅ |
| docx / docm / dotx / dotm | plugin-word | WordprocessingML（document / styles / numbering / rels / settings / header / footer / footnotes / endnotes / theme）；宏与模板变体同 docx 解析 | 分页 DOM（虚拟页 + 文字可选中） | ✅ |
| doc | plugin-word | Word 97 二进制（FIB → 0Table/1Table 表流 → CHPX/PAPX FKP、STSH、PlfLst/PlfLfo、PlcfFtn/Edn、PlcfSed/SEPX、PlcfHdd、Data 流） | 分页 DOM（虚拟页 + 文字可选中） | ✅ |
| rtf | plugin-word | 纯文本 RTF 控制字解析（字体表 / 颜色表 / 段落与页面设置 / 字符格式 / Unicode 与字节转义 / 基础表格） | 分页 DOM（复用 docx/doc 排版引擎，文字可选中） | ✅ |
| pdf / ai | plugin-pdf | PDF（交叉引用表与对象流、损坏后扫描重建、Flate 等流过滤器、页面树、内容流、字体/图像/着色资源）；PDF 兼容的 `.ai` 按 PDF 解析，非 PDF 兼容的老版 AI 按扩展名兜底进入后报解析失败 | Canvas 分页（虚拟页 + DPR 适配、旋转页面） | ✅ |
| 图片（png/jpg/gif/bmp/webp/svg/ico/cur/tiff/emf/wmf/pict/avif/psd/tga） | plugin-image | 魔数与扩展名识别；PNG/JPEG/GIF/BMP/WebP/SVG/ICO/CUR/AVIF 读取尺寸头，TIFF 由 core 解码，EMF/WMF/PICT 由 core 图元引擎解析；PSD / TGA 读取尺寸头并由插件内解码器解码 | DOM + `<img>`（原生解码）/ `<canvas>`（core 解码与光栅化 / 插件内 PSD、TGA 解码），缩放与旋转 | ✅ |
| 压缩包（zip/rar/tar/gz/tgz/7z） | plugin-archive | ZIP 中央目录（core `ZipArchive`）、RAR（node-unrar-js 内联 WASM）、TAR 自研解析、GZIP 解压与 TGZ 识别、7z 自研容器解析 + 裁剪 WASM 解码内核（公有领域 LZMA SDK 26.06 只读解压子集） | 左侧目录树 + 右侧预览区（按条目按需解压后交给宿主内嵌预览，懒加载对应格式插件；RAR / 7z 条目经专用解压 Worker 抽取，无 Worker 环境回退主线程） | ✅ |
| 文本 / 配置 / 源码 / 日志 | core 内置 `textPlugin` | 内容嗅探与编码判定（魔数 / BOM / 控制字节 / UTF-8 / GBK）、特殊文件名与扩展名映射、内容嗅探语言识别、JSON 美化、日志头级别识别、Markdown 默认渲染与原文切换 | DOM 虚拟滚动行视图 + 按行语法高亮 + 日志 WARN / ERROR 整行分级高亮 + Markdown 安全 DOM 渲染视图 | ✅ |
| eml | plugin-email | MIME 邮件解析（头部解码、multipart、正文、cid 图片、附件） | 只读邮件视图（头部卡片 + 正文 + 附件列表） | ✅ |
| ipynb | plugin-notebook | JSON 笔记本解析（单元格、语言、输出） | 单元格流式只读渲染（Markdown / 高亮代码 / 输出） | ✅ |
| 音视频（mp3/wav/ogg/oga/opus/flac/m4a/aac/weba/mp4/m4v/webm/mov/ogv） | plugin-media | 魔数与扩展名识别（ADTS / MPEG 帧、RIFF、OggS、fLaC、ftyp 等） | 浏览器原生 `<audio>` / `<video>` 播放器（不自动播放） | ✅ |
| ofd | plugin-ofd | OFD 包解析（OFD.xml / Document.xml / 资源 / 页面坐标与路径） | Canvas 连续滚动多页渲染（缩放、Ctrl+滚轮 10% 步进） | ✅ |
| xps / oxps | plugin-xps | XPS / OpenXPS OPC 包解析（fdseq / fdoc / fpage、WPF 路径、矩阵变换） | Canvas 连续滚动多页渲染（缩放 30%–400%、Ctrl+滚轮 10% 步进） | ✅ |
| sqlite / sqlite3 / db / s3db | plugin-sqlite | 纯 JS 只读 B-tree 解析（表、记录、溢出页、编码） | 表切换 + 粘性表头表格视图 | ✅ |
| odt / ods / odp | plugin-odf | OpenDocument 包解析（mimetype / content.xml / meta.xml） | 文字纸质排版 / 表格网格 / 幻灯片卡片（DOM） | ✅ |
| epub | plugin-epub | ZIP / OPF / 白名单章节 XHTML 与内嵌图片解析 | 工具栏 + 纸面阅读视图（DOM） | ✅ |
| exe / dll / so / dylib / wasm / class / sys / ocx / node | plugin-binary | 文件头解析（PE / ELF / Mach-O / WASM 段 / Java Class） | 信息卡片 + 可选节表/段清单（DOM） | ✅ |
| ttf / otf / woff | plugin-font | 字体表解析（name / head / maxp / OS/2 / cmap；WOFF 解压） | 元数据 + 预览文本 + 字符表（DOM + FontFace） | ✅ |
| drawio / dio / xmind / excalidraw / bpmn | plugin-diagram | 各格式图表解析（drawio 压缩/base64、xmind、excalidraw、BPMN 2.0 语义元素 + BPMNDI 坐标） | Canvas 连续滚动多页渲染（缩放） | ✅ |
| dcm / dicom | plugin-dicom | DICOM（128 字节前导 + `DICM`、Explicit/Implicit VR LE/BE、Deflated、RLE Lossless、封装 JPEG Baseline、标签元数据） | Canvas 像素只读渲染（帧切换、窗宽窗位、元数据面板） | ✅ |
| vsdx / vsdm / vssx / vssm / vstx / vstm（旧版 vsd / vss / vst 仅识别并提示另存） | plugin-visio | VSDX 族 OPC 包解析（document / pages / 母版 / 主题 / ShapeSheet 与几何 / 1D 连接线与 glue / 富文本 / 嵌入图片与 OLE 预览图）；旧版 VSD 族 CFB 仅识别并返回另存提示 | Canvas 连续滚动多页渲染（缩放、Ctrl+滚轮、捏合） | ✅ |
| dxf / dwg（DWG 支持 R13–R2018，更高未知版本按 R2018 兼容尝试，加密文件仅识别并提示） | plugin-cad | DXF 文本组码解析（HEADER / LAYER / LTYPE / BLOCKS / ENTITIES、编码回退、常见二维实体）；DWG R13–R2018 二进制解析（文件头 / AC18 与 AC21 容器解压 / 类节 / 句柄页 / 位流对象与公共实体数据 / 字符串流、图层 / 线型 / 块表 / 常用二维实体含 HATCH、DIMENSION、POINT、RAY、XLINE、TOLERANCE、ATTRIB、MESH、HELIX、MULTILEADER、ACAD_TABLE，跳过合理不支持范围并提示） | Canvas 单画布交互渲染（缩放工具栏、滚轮等比缩放、拖动平移、捏合缩放、视口裁剪与样式合批） | ✅ |
| obj / stl / gltf / glb | plugin-mesh | 几何解析（OBJ / STL / glTF data URI / GLB，三角化） | WebGL1 交互渲染（拖拽旋转、缩放、复位） | ✅ |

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
| 列宽 / 行高 | 一级 | 列宽按默认字体 MDW 换算字符数 → px（等线/宋体/雅黑等中文字体 11pt 为 8px、Calibri 11pt 为 7px）、行高 pt → px；未设 `customHeight` 的自动行高行按浏览器实际折行数校正（只增不减），显式行高保持原值；预览界面支持在列标/行号表头边界拖拽实时调整列宽/行高（悬停显示调整光标与引导线，Esc 取消恢复），也可选中整行/整列后右键「设置列宽…」「设置行高…」批量设置（列宽 12–1600px、行高 12–1000px），调整仅作用于当前预览、不写回原文件（xls / xlsb / csv 共用） |
| 隐藏行 / 列 | 一级 | 宽高置 0 不渲染 |
| 冻结窗格 | 一级 | 解析 `pane` 冻结行列，固定表头与首列（含拆分别窗格） |
| 条件格式 | 一级 | `cellIs` / `expression` / `containsText` 等与差分样式 `dxf`（字色/粗斜体/下划线/删除线/填充/边框）、`colorScale` 色阶、`dataBar` 数据条、`iconSet` 图标集（20 种图标集以内联 SVG 绘制：箭头/交通灯/旗/符号/星/评级/四分之一圆/符号框等，按等级配色，未知集合回退 `3TrafficLights1`）；公式类规则（`expression` 公式、`cellIs` 公式边界、`cfvo type="formula"`）接入公式求值器，以规则区域左上角为相对基准平移相对引用后逐格求值 |
| 数据验证 | 一级 | `list`（显式列表 / 区域引用）等规则解析与模型保留；区域引用型列表（`listRef`）经公式求值展开，输入提示与错误信息（含可选值）在单元格提示中展示 |
| 批注 | 一级 | `commentsN.xml`（作者 + 富文本拼接），单元格角标 + 悬浮提示 |
| 图片 | 一级 | 工作表绘图 `twoCellAnchor` / `oneCellAnchor` / `absoluteAnchor` 坐标换算、裁剪（`srcRect`）、旋转与翻转浮层；PNG / JPEG / GIF / BMP / WebP / SVG / TIFF / EMF / WMF / PICT 均按原貌绘制（EMF/WMF 由 core metafile 引擎光栅化为 canvas，PICT 由 core PICT 引擎光栅化为 canvas，TIFF 由 core TIFF 解码）；drawing 中 `mc:AlternateContent` 优先取可渲染的 Choice、否则 Fallback；OLE 图形预览图（`graphicFrame` 的 ole/oleObject 或 AlternateContent 内 `pic`）按预览图绘制；未知或损坏的图片数据跳过（不再兜底为 PNG） |
| 公式 | 一级 | 内置公式引擎按需求值并缓存结果，显示计算结果并套用数字格式；支持 `t="shared"` 主从展开、`t="array"` 矩阵按 `ref` 展开、定义名称（`definedNames`）、跨表与整行整列引用、1900/1904 日期序列；未覆盖函数或解析失败时回退解析缓存的 `v`，无缓存显示 `#NAME?` 并以 `sheet.formula` 告警；循环引用迭代一次（按 0）并告警。函数覆盖见下文「公式函数覆盖表」 |
| 图表 | 一级 | `drawing` 的 `graphicFrame` 识别 chart → rel → `xl/charts/chartN.xml`（及其 rels 的 chartStyle / chartColorStyle 回填背景与调色板），`parseChartSpace` 解析 bar / line / pie / doughnut / area / scatter 与 3D 图表（`bar3DChart` / `pie3DChart` / `line3DChart` / `area3DChart` + `c:view3D` 视角参数）、系列与类别缓存、标题、图例、坐标轴、数据标签；3D 图表按 3D 投影绘制（3D 柱/条顶面与侧面明暗、3D 饼图椭圆投影与侧壁、3D 折线/面积深度投影）；按锚点（`twoCellAnchor` / `oneCellAnchor` / `absoluteAnchor`）换算像素并以 canvas 浮层随网格滚动、`paintChart` 绘制；引用型系列由工作表单元格值回填（含跨表 `Sheet!A1`）；缺数据提示 `chart.data`、未知类型提示 `chart.type` |
| 大表 | — | 虚拟滚动（仅渲染可见窗口 + 前后缓冲）；简单网格（无合并/边框/填充/条件格式，含 CSV）按表坐标复用单元格与表头节点，缓冲范围内滚动不重建、跨范围仅增删差量节点；行数上限 200000，CSV 解析只物化前 200000 行，超出提示 `sheet.truncated` |
| 选区与复制 | 一级 | 单击选中单元格；按住拖动时若指针未离开按下时所在单元格（含合并块），则用原生选区选中划过的文字（Ctrl/Cmd+C 按浏览器原生方式复制该文本，右键菜单「复制」亦复制所选文本），一旦拖出该单元格则切换为多选单元格并清除文本选区；Shift+单击扩展选区（点击合并单元格自动扩展为整块，冻结窗格下选区按冻结边界拆块并随滚动更新；选区为 2px 粗绿色外轮廓框，与原网格线同中心线：原网格线位于边界内侧 1px，粗框覆盖原线并向选区外侧扩 1px；选区底色只填充非活动单元格，活动单元格（选区锚点所在合并块）不画底色，单选无底色，与 Excel 一致；跨冻结分块时内部不重复描边）；选区内右键弹出「复制」菜单，Ctrl/Cmd+C 亦可复制；剪贴板同时写入多格式：`text/plain`（Excel TSV：列 `\t`、行 `\r\n`，含制表符/换行/双引号时双引号包裹并转义 `"` → `""`）、`text/html`（`<table>`，含合并 colspan/rowspan、字体/填充/对齐内联样式、换行转 `<br>`）与 `image/png`（选区 canvas 截图，QQ 等富客户端粘贴为图片；仅纯文本处取 TSV；合并从格为空、选区保留完整矩形并跳过隐藏行列；超过 5000 单元格或 4096 单边/4M 像素时省略图片）；优先 `navigator.clipboard.write` + `ClipboardItem`，拒绝图片时降级文本+HTML，再降级 `writeText`，最终回退隐藏 textarea + `execCommand("copy")`（通过 copy 事件写 text/plain 与 text/html）；xls / xlsb / csv 共用同一渲染器；列标/行号表头支持点击选整列/整行、按住拖动多选、Shift+单击扩展（与单元格选区互斥切换，悬停可点击表头区域显示方向箭头光标——列标向下、行号向右，表头与冻结表头同步高亮；整行/整列选区与多选单元格一致：2px 粗绿色外轮廓框、底色挖掉首个活动单元格（整列为首行单元格、整行为首列单元格），冻结窗格下同样按冻结边界拆块），在表头或已选行/列范围内的单元格右键可打开「设置列宽…」「设置行高…」对话框 |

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

## xlsb（plugin-excel）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 容器与记录流 | 一级 | ZIP 内 `xl/workbook.bin`（BIFF12），自研变长记录头解析（1~2 字节记录类型 + base-128 长度），未知记录与截断字节容错跳过；`xl/_rels/workbook.bin.rels` 解析工作表关系；`BrtBundleSh` 读取工作表列表（跳过 chartsheet / dialogsheet，缺失工作表文件告警 `sheet.missing`）；共享字符串 `xl/sharedStrings.bin`（`BrtSSTItem` 富文本 runs 映射字体，异常告警 `xlsb.sst`）；样式 `xl/styles.bin`（异常告警 `xlsb.styles`） |
| 单元格记录 | 一级 | 数值（`BrtCellRk` / `BrtCellReal`）、布尔、错误、内联字符串（`BrtCellSt`）、共享字符串（`BrtCellIsst`）、空样式单元格（`BrtCellBlank`）及其 Short 变体；样式索引与 XF 应用 |
| 样式 | 一级 | 数字格式（内置 + 自定义 `BrtFmt`）、字体（名称/字号/粗体/斜体/下划线/删除线/颜色：RGB、主题色 + tint、索引色）、纯色/图案/渐变填充、四边边框、对齐（水平/垂直/换行/旋转/缩进）、XF 继承与 apply 位；差分样式 `BrtDxf`（字色/粗斜体/下划线/删除线/填充/边框）供条件格式使用 |
| 公式 | 一级 | `BrtFmlaNum` / `BrtFmlaString` / `BrtFmlaBool` / `BrtFmlaError` 的 `rgce`（ptg* RPN 令牌）经统一解码器还原为 A1 表达式（`PtgInt` / `PtgStr` / `PtgRef` / `PtgArea` / `PtgRefN` / `PtgRef3d` / `PtgName` 与运算符）；共享公式 `BrtShrFmla` 经 `PtgExp` 按主格偏移展开、数组公式 `BrtArrFmla` 矩阵按区域展开；跨表与外部工作簿引用经 `BrtSupBookSrc` / `BrtExternSheet` 与外部链接工作簿的 `BrtSupTabs` 表名映射；定义名称 `BrtName`（含隐藏与工作表局部作用域）、1900/1904 日期系统；由同一公式引擎求值并套用数字格式 |
| 布局 | 一级 | `BrtWsFmtInfo` 默认列宽与行高、`BrtColInfo` 列宽与隐藏列、`BrtRowHdr` 行高与隐藏行及自动行高行、`BrtPane` 冻结窗格、`BrtMergeCell` 合并单元格 |
| 条件格式 | 一级 | `BrtBeginCFRule` 单元格比较（8 种操作符）、表达式、文本（包含 / 不包含 / 开头 / 结尾）、空值 / 错误、时间段、高于低于平均值、重复 / 唯一值、前 N、色阶、数据条、图标集；规则区域与公式类规则接入公式求值器；与 xlsx 共用规则模型与渲染 |
| 数据验证 | 一级 | `BrtDVal` 列表（字面量 / 区域引用）、整数 / 小数 / 日期 / 时间 / 文本长度区间与操作符、输入提示与错误信息；与 xlsx 共用模型与渲染 |
| 批注 | 一级 | `BrtCommentAuthor` 作者表 + `BrtBeginComment` 单元格坐标 + `BrtCommentText` 文本；单元格角标与悬浮提示 |
| 大表 | — | 复用虚拟滚动渲染器与节点池化复用；行数上限同 xlsx |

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

## 公式函数覆盖表（xlsx / xlsb / xls 共用）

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
| 隐藏页 | 一级 | 识别 `p:sld show="0"` 并标记该页隐藏；默认仍显示全部页面，开启 core `hideHiddenPages: true`（element `hide-hidden-pages` 属性）后仅显示未隐藏页，工具栏页数 / 页码 / 跳转与连续滚动定位按过滤后的页面计算，全部隐藏时显示空态提示「没有可显示的幻灯片」 |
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
| 渲染 | — | Canvas 连续滚动多页绘制，缩放（默认按视口与内容动态判断：移动端或 PC 下内容宽或高超渲染区域 1.5 倍时默认适应窗口，否则 100%；可选适应窗口 / 固定比例）、页面下拉与页码输入跳转（输入页码回车或点击跳转，越界夹取）、当前页图片异步加载期间悬浮加载提示、DPR 适配 |

## ppt（plugin-ppt）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 记录流 | 一级 | `PowerPoint Document` 流：`Document` / `Slide` / `PersistDirectory` 定位每页，`SlideListWithText` 顺序与大纲文本、`PPDrawing` 进入 OfficeArt 容器 |
| 文本样式 | 一级 | `StyleTextPropAtom`（字符粗/斜/下划线/删除线/阴影/浮雕/字号/颜色/字体索引，段落对齐/行距/段前后距/缩进/项目符号/制表位）、`TxMasterStyleAtom` 母版样式继承、`TextRulerAtom`、`ColorSchemeAtom` 默认文字色、`FontCollection` 字体名；`TextCharsAtom` / `TextBytesAtom`、`OutlineTextRefAtom` 大纲文本引用；文本阴影与浮雕按 2D 近似绘制（暗色投影 / 左上高光） |
| 形状与填充 | 一级 | `Sp` / `FSP`（MSOSPT 形状类型 → 预设几何、水平/垂直翻转）/ `FOPT` 属性：纯色与线性/径向渐变、线条颜色/粗细/虚线、旋转；`ClientTextBox`：`anchor` / `wrap` / 文本内边距 |
| 组合 | 一级 | `SpgrContainer` + `FSPGR` 子坐标矩形与分组锚点构造仿射矩阵（含嵌套组合） |
| 图片 | 一级 | 按 `OfficeArtBStoreContainer(0xF001)` → `BSE(0xF007)` 顺序枚举 BLIP，`pib` 1 基索引精确对应；按 BLIP 类型精确映射：`0xF01A` EMF、`0xF01B` WMF、`0xF01C` PICT（由 core 图元引擎光栅化为 canvas；`0xF01C` BLIP 从 `00 11 02 FF` 标记定位 PICT 起点）、`0xF01D`/`0xF02A` JPEG、`0xF01E` PNG、`0xF01F` DIB（补齐 BMP 文件头）、`0xF029` TIFF（由 core TIFF 解码）；OLE / 图表 / 媒体对象的预览 BLIP 同法按图片绘制；仅损坏或未知数据占位并提示 `slide.image`（每个 deck 一次） |
| 图表 / OLE / 媒体 | 一级 | 以预览 BLIP 呈现静态外观：图表、OLE 对象、媒体对象的 `pib` 形状按图片绘制（EMF/WMF 预览由 core metafile 光栅化）；不播放音视频 |
| 隐藏页 | 一级 | 识别 Slide 容器内 `SSSlideInfoAtom`（记录类型 1017）`effectTransitionFlags` 的隐藏位（bit2）并标记该页隐藏；默认仍显示全部页面，开启 core `hideHiddenPages: true`（element `hide-hidden-pages` 属性）后仅显示未隐藏页，页数 / 页码 / 跳转与滚动定位按过滤后的页面计算，全部隐藏时显示空态提示 |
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
| 渲染 | — | 分页 DOM，每页固定尺寸容器 + 页面虚拟化（仅填充视口附近页，进入视口的页面填充期间显示页面级加载占位）、当前页页码显示与滚动同步、输入页码跳转（回车或点击跳转，越界夹取）、缩放（默认按视口与内容动态判断：移动端或 PC 下页面宽或高超渲染区域 1.5 倍时默认适应窗口，否则 100%；可选适应窗口 / 固定比例）、文字可选中复制；支持双击页间间隙隐藏 / 显示页边距空白（裁剪至每页正文区，间隙光标为上下相向双箭头，随缩放同步） |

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
| 渲染 | — | 与 docx 共用排版引擎与分页 DOM 渲染器（虚拟页、页面级加载占位、滚动同步页码与页码跳转、默认动态缩放、文字可选中；支持双击页间间隙隐藏 / 显示页边距空白） |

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
| 渲染 | — | 复用 docx / doc 共用排版引擎与分页 DOM 渲染器；空文档至少生成一个空段落；非 RTF 输入抛 `UNSUPPORTED_FORMAT`；支持双击页间间隙隐藏 / 显示页边距空白 |

## pdf / ai（plugin-pdf）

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
| 渲染与交互 | — | Canvas 连续滚动多页显示（每页独立画布、进入视口附近按需渲染，DPR ≤ 2、画布 ≤ 2400 万像素，ResizeObserver 适配）；页码输入跳转（回车或点击跳转，越界夹取）、←/→、PageUp/PageDown、空格、纵向原生滚动翻页；缩放默认动态判定（移动端或 PC 下页面宽或高超渲染区域 1.5 倍时默认适应窗口，否则 100%，PDF pt 按 96dpi 换算 CSS 像素），可选「适应窗口」与 50%–300% 预设；页面旋转；当前页图片异步加载期间悬浮加载提示；页面解析失败按空白页或提示呈现；`destroy` 释放监听与待处理图像 |
| AI 兼容说明 | — | `.ai` 仅在底层为 PDF 兼容格式（带 PDF 头与结构）时正常预览；老版非 PDF 兼容 AI（PostScript 等）因无对应图像内容而报解析失败 |
| 加密 | — | 容错：存在 `/Encrypt` 直接抛 `ENCRYPTED` |

## 图片（plugin-image）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 格式识别 | 一级 | 魔数优先（core `sniffImageMime` 覆盖 PNG/JPEG/GIF/BMP/WebP/TIFF/SVG/EMF/WMF/PICT，插件补充 ICO/CUR 的 ICONDIR、AVIF 的 `ftyp` 与 PSD 的 `8BPS` 魔数），扩展名兜底（魔数命中权重 100、扩展名 1） |
| 尺寸解析 | 一级 | PNG 读 IHDR；GIF 读逻辑屏幕；JPEG 读 SOF；BMP 读文件头；WebP 支持 VP8 / VP8L / VP8X；TIFF / BigTIFF 读首个 IFD；SVG 读 width/height（含单位换算）或 viewBox，默认 300×150；ICO / CUR 取首个目录项（0 表示 256）；AVIF 读 `ispe` box；PSD 读 26 字节文件头；TGA 读 18 字节文件头；EMF / WMF / PICT 经 core 解析 |
| 渲染路径 | 一级 | PNG / JPEG / GIF / BMP / WebP / SVG / ICO / CUR / AVIF 经浏览器原生 `<img>` 解码；TIFF 经 core `decodeTiff` + `rasterToCanvas`；PSD / TGA 经插件内解码器 + `rasterToCanvas`；EMF / WMF 经 core `renderMetafileToCanvas`；PICT 经 core `renderPictToCanvas`（未识别记录沿用 `metafile.record` / `pict.opcode` 告警） |
| PSD 解码 | 二级（近似） | 仅解码合成图（合并图层），不解析图层与图层效果；支持 8/16 位（16 位取高字节）、RGB / 灰度 / CMYK（CMYK 按 `(255-c)*(255-k)/255` 近似转 RGB）、无压缩、RLE（PackBits）与 ZIP 压缩（压缩方式 2/3，含/不含行预测，经 fflate 解压）；损坏或无法解压时显示错误文案并告警 `image.decode`；像素总量上限 64×1024×1024 |
| TGA 解码 | 一级 | 支持未压缩与 RLE 的真彩（15/16/24/32 位）、灰度（8/16 位）、颜色表（8 位索引，15/16/24/32 位表项）图像；按文件头 descriptor 处理上下 / 左右原点翻转；像素总量上限 64×1024×1024；损坏或截断数据返回失败并告警 `image.decode` |
| 交互与信息栏 | — | 信息栏显示「格式 · 宽 × 高」；默认缩放动态判定（移动端或 PC 下图片宽或高超渲染区域 1.5 倍时默认适应窗口，否则 100%）；缩放「适应窗口」与 25%–400% 预设；旋转 90°；双击切换适应 / 100%；键盘 `+`/`-`/`0`/`1`/`R`；ResizeObserver 适配；`destroy` 清理 DOM 与监听 |
| 解码失败 | — | 原生解码失败、无可用地址或 core 解码/光栅化失败时显示错误文案并提示 `image.decode` |

## 压缩包（plugin-archive）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 格式识别 | 一级 | 魔数优先（ZIP `PK\x03\x04`、RAR `Rar!\x1a\x07`、GZIP `1f 8b`、TAR ustar 魔数或首块校验和、7z `37 7A BC AF 27 1C` 权重 100），含 OOXML 条目的 ZIP（含 `xl/workbook.xml` 或 `xl/workbook.bin`）返回 0 交由 Office 插件；ZIP 魔数权重 90（低于 epub / ofd / odf / xps / xmind 等 ZIP 容器专用格式的 100，确保专用插件按内部结构优先胜出）；扩展名兜底（zip / rar / tar / gz / tgz / 7z 权重 1） |
| ZIP | 一级 | core `ZipArchive` 读取中央目录，按条目按需解压 stored / deflate（method 0/8）；文件名支持 UTF-8，未设置 UTF-8 标志位时先严格 UTF-8 再回退 GBK；加密条目在树中标记“加密”且点击提示不支持；ZIP64、其他压缩算法与加密 ZIP 解压不支持 |
| RAR | 一级（解压） | `node-unrar-js`（MIT，内联由官方 unRAR 6.1.7 编译的 WASM，仅用于解压）列出条目并按名称抽取；RAR4 / RAR5 常规压缩包；分卷 RAR 抛 `UNSUPPORTED_FORMAT`，头部加密抛 `ENCRYPTED`，条目加密标记并在点击时提示不支持 |
| TAR | 一级 | 自研解析：支持 ustar prefix（155 字节前缀）、GNU longname（`L`）与 PAX path（`x`）长路径；校验每块 checksum（有符号/无符号两种口径）；链接/设备等特殊条目仅列名不持有数据；校验失败抛 `CORRUPT` |
| GZ / TGZ | 一级 | GZIP 解压后内容为 TAR 时按 TGZ 展示目录树；单文件 GZ 取 GZIP 头 FNAME（支持 GBK 回退）为文件名，缺失时取宿主文件名去掉 `.gz`/`.tgz` 后缀；解压前校验 ISIZE 与压缩比（防压缩炸弹） |
| 目录树 | 一级 | 左侧概要（格式徽标、文件数、文件夹数、总大小）与树形目录：目录优先、同级按名称排序、隐式目录自动补齐、同名冲突保留先出现的条目、路径反斜杠规范化；文件条目按类别显示图标并着色（压缩包、文本 / 配置 / 源码、图片、PDF、Word、Excel / 表格、PPT、音频、视频，同类扩展共用同一图标，未知类型使用通用文件图标）；文件条目显示大小；条目较多（>300 文件）时仅展开顶层目录，其余按需展开并懒构建子节点 DOM；节点为可聚焦按钮，支持键盘操作；移动端窄屏改为上下布局 |
| 包内预览 | 一级 | 点击文件后按条目按需解压（不整包解开），把字节交给宿主内嵌预览服务渲染到右侧；支持懒加载对应格式插件（如包内 PDF / 图片 / Office 文档），子预览继承各自插件的缩放与翻页能力；RAR 与 7z 条目抽取经专用解压 Worker 执行（整包 source 经握手后零拷贝移交、结果 transfer 回主线程，串行排队并丢弃过期结果，切换文件或销毁时取消未开始任务与终止 Worker，无 Worker 环境回退主线程抽取）；未被插件认领但内容判定为文本的条目自动回退到 core `textPlugin` 文本预览（INI / JSON / SQL / 日志与源码高亮、JSON 美化、日志级别高亮、Markdown 默认渲染与原文切换、大文本虚拟滚动）；其余未知类型、二进制内容、加密条目显示“不支持预览”，无法解压显示“不支持预览”，解压异常或超限显示“预览失败”；切换文件或销毁时自动销毁上一个子预览；初始显示“点击左侧文件进行预览” |
| 7z | 一级（只读） | 自研 TS 容器解析 + 裁剪 WASM 解码内核（只读解压子集取自公有领域 LZMA SDK 26.06，未压缩约 26.5 KB，不引入第三方 7z npm 包）：签名头校验与 CRC，普通文件头与 EncodedHeader，folder / coder / BCJ2 多流绑定，文件表与 UTF-16LE 中文文件名，隐式目录补齐，固实归档切片缓存；编码支持 Copy、LZMA、LZMA2、PPMd、Deflate、Delta、BCJ（x86 / PPC / IA64 / ARM / ARMT / SPARC）与 BCJ2；复用 `Limits` 条目数 / 单条目 / 累计解压 / 压缩比限额；加密头抛 `ENCRYPTED`，加密条目标记“加密”且点击提示不支持，BZip2 等未知编码器提示编码器名，分卷 `.7z.001` 抛 `UNSUPPORTED_FORMAT`；首版不做 7z 稀疏容器（按整包读取），只读不导出 |
| 安全限额 | — | 复用 `Limits`：条目数 `maxZipEntries`、单条目 `maxZipEntryBytes`、累计解压 `maxZipTotalBytes`、ZIP / GZIP / 7z 压缩比 `maxZipRatio`；超限抛 `LIMIT_EXCEEDED`。目录浏览不受单条目大小上限影响，仅解析阶段限制条目数；单条目与累计解压限额在抽取/预览时校验（7z 固实块按目标条目所需的解码前缀校验解压上限，前缀超过 `maxZipTotalBytes` 时拒绝并提示需解码至的大小；条目数 / 单条目 / 累计与压缩比口径一致） |
| 损坏与加密 | — | 损坏压缩包抛 `CORRUPT`（TAR 校验失败、RAR 目录读取失败、非法 GZIP 头、7z 签名头 CRC 失败 / 截断 / 非法结构等）；需密码解压的 RAR 与 7z 加密头抛出 `ENCRYPTED`，渲染阶段映射为“不支持预览”；7z 加密条目标记“加密”后在点击时提示不支持 |

## 文本预览（core 内置 textPlugin）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 内容识别与编码 | 一级 | 先按文件头魔数排除二进制（PNG / JPEG / GIF / ZIP / RAR / GZIP / 7z / XZ / OLE2 / ELF / PDF / SQLite / 音频视频等），再按 BOM 识别 UTF-8 / UTF-16LE / UTF-16BE，检查前 1KB 是否含 NUL 或异常控制字节，随后严格 UTF-8 解码、失败回退 GBK；空文件按 UTF-8 文本处理；确认不是文本时抛 `UNSUPPORTED_FORMAT` |
| 语言识别 | 一级 | 特殊文件名（Dockerfile* / Makefile / GNUmakefile / CMakeLists.txt / `.gitignore` / `.dockerignore` / `.npmignore` / `.eslintignore` / `.prettierignore` / `.bashrc` / `.zshrc` / `.profile` / `.env*` / `.editorconfig` / `.npmrc` / `.gitconfig` / Rakefile / Gemfile / Vagrantfile / Jenkinsfile* 等）优先；其次扩展名映射（ini / cfg / conf / properties / toml / reg、json / jsonc / json5 / geojson、sql、log、txt / tsv 等纯文本，以及常见编程语言、脚本、样式与标记后缀，含 cmake / terraform(tf/tfvars/hcl) / protobuf(proto) / graphql(graphql/gql) / nix / zig / solidity(sol) / asm(asm/s/nasm) / bzl）；未知后缀或纯文本后缀按内容嗅探 shebang、XML/HTML、JSON、日志头与 INI 形态 |
| 语法高亮 | 一级 | 按行分词且 token 不重叠：JavaScript / TypeScript / JSX / TSX（在 JS/TS 按行分词基础上混合识别 JSX 标签、属性与 `{...}` 属性表达式，行首状态由解析阶段预计算以支持跨行标签属性）、Java / Kotlin / Groovy / Python / Go / Rust / C / C++ / C# / PHP / Ruby / Shell（命令名、子命令、选项、路径 / 文件、`$VAR` 变量、管道与重定向、注释） / PowerShell / Batch / VB / Swift / Dart / Scala / Lua / R / Perl / CMake / Terraform (HCL) / Protobuf / GraphQL / Nix / Zig / Solidity / Assembly、SQL（大小写不敏感）、INI（节 / 键 / 值 / 行内注释）、JSON（键与字符串值区分）、日志（级别词与时间戳）、CSS、HTML/XML、Vue 单文件组件（`<template>` 标记、`<script>` JS/TS、`<style>` CSS 按顶层块分别分词）、YAML、Markdown、Dockerfile、Makefile；所有文本以 `textContent` / 文本节点写入 DOM，不解析 HTML；样式通过 `<style id="openloom-fileviewer-text-style">` 幂等注入 |
| JSON 美化 | 一级 | 合法 JSON 在未截断且长度不超过 `TEXT_JSON_PRETTY_MAX_CHARS`（4MB）时以 2 空格缩进美化后高亮展示，工具栏标注“已美化”；超过 4MB、被截断或解析失败时保留原文并触发 `text.json` 告警，解析失败显示“JSON 解析失败”降级横幅；空 JSON 不报错也不美化 |
| 日志级别高亮 | 一级 | 兼容 openloom 日志格式（头行 `LEVEL  YYYY-MM-DD HH:mm:ss.SSS #pid ...`，消息在下一行，ERROR 后接异常堆栈续行）、`[时间戳] [LEVEL]`、`时间戳 LEVEL` 与行首 `LEVEL:` / `LEVEL `；逐行预计算级别，续行与堆栈继承最近一条日志头级别；WARN 行橙色、ERROR 行红色，整行底色 + 左边框 + 文字色与级别词多重区分；内容嗅探要求级别词大写，避免把普通英文句子误判为日志 |
| 大文本渲染 | 一级 | 解析阶段按 `Limits.maxTextBytes`（默认 16MB）截断，UTF-16 保持偶数字节并去末尾不完整字符、尽量对齐行尾，触发 `text.truncated` 告警，工具栏显示语言 / 编码 / 行数 / 已截断与实际、总大小；行偏移用 `Uint32Array`、日志行级别用 `Uint8Array`；行数 > 2000 或字符数 > 200000 时启用虚拟滚动，仅渲染可视区及上下 8 行缓冲，滚动经 rAF / setTimeout 节流，超过最大滚动高度时按比例压缩映射；单行超过 2000 字符时截断渲染并提示总字符数 |
| Markdown 渲染 | 一级 | `.md` / `.markdown` / `.mdx` 默认显示渲染视图并可通过工具栏图标按钮切换原文，两视图各自保留滚动位置，原文大文档仍走虚拟滚动；支持 ATX / Setext 标题、段落与软 / 硬换行、粗体 / 斜体 / 粗斜体 / 删除线、行内代码、围栏代码块（反引号或波浪线围栏，可带语言标签并复用按行高亮，单行超过 2000 字符按纯文本展示）、可嵌套引用、可嵌套有序 / 无序列表、任务列表（只读复选框）、分隔线、GFM 表格（列对齐与转义竖线）、链接与自动链接、图片占位；原始 HTML 按文本显示不解析；链接仅允许 http / https / mailto 与相对地址，外部链接带 `target="_blank"` 与 `rel="noopener noreferrer"`，`javascript:` / `data:` / `vbscript:` 等协议不生成链接；图片不创建 `img` 节点也不自动加载远程资源，仅显示占位与安全地址链接；渲染字符上限 `MARKDOWN_RENDER_MAX_CHARS`（20 万字符），超出时尽量按行边界截断并提示切换原文；渲染全程使用 DOM API 与 `textContent` |
| 渲染与状态 | — | 工具栏显示语言徽标、编码、行数、大小与“已美化 / 已截断”标记，Markdown 额外提供“原文 / 渲染”切换按钮（图标 + 文字与 `aria-label`，窄屏高度 34px、粗指针 ≥38px）；截断、Markdown 渲染裁剪与 JSON 失败显示横幅；空文件显示“空文件”；`destroy` 清理滚动监听、定时器、`ResizeObserver` 与根节点并幂等 |
| 内嵌回退 | — | 压缩包等内嵌预览在插件未命中且内容判定为文本（`isProbablyText`）时自动以 `textPlugin` 创建子预览；已由专用插件声明但未命中的非文本后缀不抢占（如 `.svg`）；core 顶层 `OpenLoomFileViewer.open` 对未注册格式仍按既有契约抛 `UNSUPPORTED_FORMAT`，element 与 playground 已注册 `textPlugin` 可直接打开文本文件 |
| 权限与安全 | — | 解析产物为纯字符串与 TypedArray（可结构化克隆，Worker 中执行）；渲染全程不拼接 HTML，不创建脚本或外部资源节点（Markdown 图片只渲染占位，不创建 `img`，不自动请求远程资源） |

## 邮件（plugin-email）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 格式识别 | 一级 | 头部特征嗅探（`From:` / `To:` / `Subject:` / `MIME-Version:` / `Content-Type:` 等）权重 80，`eml` 扩展名兜底权重 1 |
| MIME 解析 | 一级 | 头部折行展开与 RFC 2047 编码字解码；multipart 递归（嵌套超限提示 `email.mime_depth`，缺少 boundary 或结束分隔符等异常提示 `email.mime`）；base64 / quoted-printable 传输编码解码（异常提示 `email.transfer_encoding`）；字符集解码依赖 `TextDecoder` |
| 信头与正文 | 一级 | 信头卡片展示实际存在的发件人 / 收件人 / 抄送 / 密送 / 主题 / 日期；HTML 正文放入禁用脚本与外部资源的沙箱 iframe（`default-src 'none'; img-src data:; style-src 'unsafe-inline'`）展示，纯文本正文按文本渲染；`cid:` 内嵌图片转为 data URL（单图 ≤ 2MB）；正文超限提示 `email.body_limit` |
| 附件 | 一级 | 附件列表展示文件名、类型与大小并提供下载入口；单附件 ≤ 20MB、合计 ≤ 50MB，超限提示 `email.attachment_limit`；内嵌 `cid:` 图片引用缺失或无法转换时提示 `email.asset` |
| 交互与状态 | — | 只读邮件视图，无回复 / 编辑；解析产物为纯数据模型（Worker 可执行）；`destroy` 清理 DOM 与监听 |

## 笔记本（plugin-notebook）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 格式识别 | 一级 | JSON 内容校验为 notebook 结构（`cells` 数组等）权重 100，`ipynb` 扩展名兜底权重 1 |
| 单元格 | 一级 | 按顺序展示 Markdown / 代码 / 原始单元格；Markdown 复用 core `renderMarkdownToElement`；代码按语言标签复用 core 按行高亮（未支持的语言回退纯文本）；非对象单元格跳过、未知类型按原始内容展示，提示 `notebook.cell` |
| 输出 | 一级 | 支持 stream / execute_result / display_data / error 输出：文本输出按纯文本展示，`image/png` / `image/jpeg` 经 `host.assets` 懒加载，`text/html` 降级为纯文本；单输出与总输出 20MB 上限，单输出文本最多 20 万字符、最多 5000 行、单行最多 2000 字符，超限提示 `notebook.output`；单元格 / 输出总数超限提示 `notebook.limit` |
| 资源与交互 | — | 图片输出缺少数据或无法生成地址时显示占位并提示 `notebook.asset`；只读展示，不支持编辑与执行；`destroy` 清理 DOM 与监听 |

## 音视频（plugin-media）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 格式识别 | 一级 | 魔数与容器嗅探（MPEG 帧同步、ADTS、RIFF、OggS、fLaC、`ftyp`、EBML 等）权重 100，扩展名兜底权重 1 |
| 播放 | — | 浏览器原生 `<audio>` / `<video>` 播放器（带原生控件，设置 `controlslist="nodownload"` 隐藏下载按钮，不自动播放）；容器与编码的解码能力取决于浏览器与系统；无法解码或加载失败时显示可读提示并告警 `media.decode`（不提供下载入口）；对象 URL 经 `host.assets` 管理并在销毁时释放 |

## OFD（plugin-ofd）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 格式识别 | 一级 | ZIP 容器内存在 `OFD.xml`（含子目录）权重 100，`ofd` 扩展名兜底权重 1 |
| 包结构解析 | 一级 | OFD.xml / Document.xml / 资源（字体、多介质、颜色空间）/ 页面区域与对象（Path / Text / Image）解析；页面尺寸、坐标、线宽、字号以毫米为单位按 96dpi（1mm = 96 / 25.4 px）换算；结构异常提示 `ofd.structure` |
| 路径与变换 | 二级（近似） | CTM / 边界矩阵变换近似（无法解析提示 `ofd.transform`）；无法解析的路径数据跳过并提示 `ofd.path`；嵌入字体不还原、按系统字体近似（`ofd.font`）；模板页不展开（`ofd.template`） |
| 图片 | 一级 | 内嵌图片按 MIME 解码后以 Canvas 绘制；缺失 / 损坏 / 超过 20MB 上限跳过并提示 `ofd.image` |
| 分页与限额 | — | 最多 500 页、每页最多 5000 个对象，超出截断并提示 `ofd.limit`；Canvas 连续滚动多页，单页物理像素超 2400 万时降低绘制精度（`ofd.canvas`）；单页渲染异常显示空白页并提示 `ofd.page`；工具栏缩放（25%–400%、Ctrl+滚轮 10% 步进） |

## XPS / OpenXPS（plugin-xps）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 格式识别 | 一级 | OPC 签名（`_rels/.rels` 且有 `.fdseq` / `.fpage`，或存在 `FixedDocumentSequence.fdseq` / `.fpage`）权重 100，`xps` / `oxps` 扩展名兜底权重 1 |
| 包结构解析 | 一级 | FixedDocumentSequence → FixedDocument → FixedPage 导航，解析 WPF 路径、画刷颜色、矩阵变换与 Glyphs 文本；OPC / 文档结构异常提示 `xps.structure` |
| 路径与文本 | 二级（近似） | Canvas 单页绘制路径与文本图元；文本按系统字体近似、不使用嵌入字形（提示 `xps.glyphs`）；无法解析的路径数据跳过（`xps.path`）；未支持的 XPS 特性（图像、资源引用、裁剪、复杂变换等）跳过并提示 `xps.unsupported` |
| 限额与渲染 | — | 最多 500 页、每页最多 5000 个元素、嵌套深度受限，超出截断提示 `xps.limit`；画布像素超限降低渲染分辨率（`xps.canvas_limit`）；无法创建画布或渲染异常显示占位 / 空白页并提示 `xps.render_failed`；连续滚动多页、工具栏页码跳转与缩放 30%–400%（Ctrl+滚轮 10% 步进） |

## SQLite（plugin-sqlite）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 格式识别 | 一级 | 文件头魔数 `SQLite format 3\0` 权重 100，`sqlite` / `sqlite3` / `db` / `s3db` 扩展名兜底权重 1 |
| 结构解析 | 一级 | 纯 JS 只读解析：读取数据库头（页大小、文本编码）、`sqlite_master` 表结构（最多 100 张表、master 最多 5000 行），解析用户表 B-tree 记录与溢出页；UTF-8 / UTF-16 编码解码；列定义无法解析时按记录列数显示列名（`sqlite.schema`）；缺少有效根页（如虚拟表）跳过并提示 `sqlite.table` |
| 表数据浏览 | 一级 | 表切换 + 粘性表头表格视图；每页 500 行分页浏览（上一页 / 下一页 / 页码，只渲染当前页，切换表回到第 1 页，单页表隐藏分页控件）；每表最多读取 5000 行（超出提示 `sqlite.truncated`）、单元格最多 2000 字符；全库最多 20000 行、累计读取页数与单条记录负载受限，超出提示 `sqlite.limit` 并停止 / 跳过；`WITHOUT ROWID` 表跳过 |
| 边界 | — | 仅只读展示表数据，不展示视图 / 索引 / 触发器，不执行 SQL，不支持写操作；`destroy` 清理 DOM 与监听 |

## OpenDocument（plugin-odf）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 格式识别 | 一级 | `mimetype` 条目前缀 `application/vnd.oasis.opendocument.` 权重 100（按子类型区分 ods / odp / odt），`odt` / `ods` / `odp` 扩展名兜底权重 1 |
| 内容解析 | 一级 | 解析 `content.xml`：ODT 正文块（标题、段落、列表、表格、图片等基础结构）；ODS 工作表矩阵（多工作表、重复行列展开）；ODP 幻灯片页面文本与元素；结构异常提示 `odf.structure` |
| 隐藏页（ODP） | 一级 | 从 `content.xml` 与 `styles.xml` 的 drawing-page 样式收集 `presentation:visibility="hidden"`（`style:drawing-page-properties`），按页面 `draw:style-name` 引用标记隐藏页；默认显示全部页面，开启 core `hideHiddenPages: true`（element `hide-hidden-pages` 属性）后仅显示未隐藏页，页码 / 下拉 / 角标按过滤后的页面计算，全部隐藏时显示「（没有可显示的幻灯片）」 |
| 渲染 | 二级（近似） | ODT 纸张式 DOM 排版 / ODS 网格表格 / ODP 连续滚动幻灯片卡片（页面下拉定位）；复杂样式继承、页眉页脚、批注、嵌入对象等简化或跳过；渲染异常提示 `odf.render` |
| 限额 | — | 文本段 20 万字符、文本块 5000、列表条目 1000、表格 1000×200、工作表 64 张 / 每表 2000×200 且总单元格 50 万、幻灯片 200 页等上限，超出截断并提示 `odf.limit` |

## EPUB（plugin-epub）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 格式识别 | 一级 | `application/epub+zip` mimetype 或 OPF 结构（`META-INF/container.xml` + `.opf`）权重 100，`epub` 扩展名兜底权重 1 |
| 元数据与目录 | 一级 | 读取 OPF metadata（标题 / 作者 / 语言等）、manifest 与 spine；章节下拉切换与“上一章 / 下一章”导航；spine 引用的 manifest 项缺失提示 `epub.spine`，章节文件不存在提示 `epub.chapter` |
| 章节渲染 | 二级（近似） | XHTML 章节按标签白名单（标题 / 段落 / 列表 / 引用 / 代码块等）转为 DOM 节点，禁用脚本与事件属性；非严格 XHTML 解析失败时降级为纯文本并提示 `epub.parse`；章节解析失败跳过并提示 `epub.parse`；样式与复杂排版简化 |
| 图片与限额 | — | 内嵌图片经 `host.assets` 懒加载；单张 ≤ 5MB、总量 ≤ 30MB，超出跳过并提示 `epub.image_limit`；图片缺失 / 损坏 / 解码失败提示 `epub.image`；章节节点数或文本长度超限截断并提示 `epub.limit` |

## 可执行与字节码（plugin-binary）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 格式识别 | 一级 | 魔数嗅探（PE 的 `MZ` + `PE\0\0`、ELF、Mach-O、WASM 的 `\0asm`、Java Class 的 `CAFEBABE`）权重 100；`exe` / `dll` / `so` / `dylib` / `wasm` / `class` / `sys` / `ocx` / `node` 扩展名兜底权重 1 |
| 头信息解析 | 一级 | 解析文件类型、架构、位数、大小、入口点等基本信息，PE / ELF / Mach-O 的段 / 节清单，PE 导入表（最多 50 个 DLL）、节表（最多 20 节）与版本信息，WASM 段统计与 Class 基础结构信息；PE / WASM 头或结构异常提示 `binary.pe` / `binary.wasm` 并降级展示可读部分 |
| 渲染与边界 | — | 浅色卡片键值表格 + 可选节表 / 段清单；仅静态头信息解析，不执行文件内容、不反汇编；`destroy` 清理 DOM 与监听 |

## 字体（plugin-font）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 格式识别 | 一级 | SFNT / WOFF 魔数与表目录嗅探（TTF `00010000` / `true`、OTF `OTTO`、WOFF `wOFF`）权重 100，`ttf` / `otf` / `woff` 扩展名兜底权重 1；解析也支持 TTC 首字体 |
| 表解析 | 一级 | 读取 name / head / maxp / OS/2 / cmap 表；WOFF 表数据经 fflate 解压；提取字体名称、版本、字重、unitsPerEm、字形数与 Unicode 字符覆盖（最多 5000 码点）；`name` 表缺失或异常提示 `font.name`，`cmap` 解析异常或超限提示 `font.cmap` |
| 渲染与降级 | — | 元数据卡片 + 可编辑预览文本 + 字符表网格（前 256 字符）；通过 FontFace API 加载预览字体，不支持或加载失败时降级为系统字体并提示 `font.load`；`destroy` 清理字体与监听 |

## 图表（plugin-diagram）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 格式识别 | 一级 | XMind ZIP 容器（`content.json` / `content.xml`）权重 100；drawio XML（`mxfile` / `mxGraphModel`）、Excalidraw JSON（`"excalidraw"`）与 BPMN 2.0 XML（BPMN MODEL 命名空间 + `definitions` 根元素）权重 90；`drawio` / `dio` / `xmind` / `excalidraw` / `bpmn` 扩展名兜底权重 1 |
| 格式解析 | 一级 | drawio（支持压缩 / base64 内容解压）、XMind（节点树布局）、Excalidraw（元素 JSON）统一为页面模型（矩形、椭圆、连线、文字）；节点缺少坐标按网格自动布局（`diagram.layout`），连线缺少有效端点忽略（`diagram.edge`） |
| BPMN 2.0 | 一级 | 基于 BPMNDI 的 `BPMNShape`（`dc:Bounds`）与 `BPMNEdge`（`di:waypoint`）坐标绘制：池 / 泳道（底层矩形）、开始/中间/结束/边界事件（椭圆 + 事件符号）、任务（用户/服务/脚本/发送/接收/人工/业务规则标记）、调用活动、网关（排他/并行/包容/事件/复杂）、折叠与展开子流程、文本注释（括号线 + 文本）、数据对象 / 数据存储、分组、序列流（实心箭头）/ 消息流（虚线线形箭头）/ 关联（虚线无箭头）；标签优先取 `BPMNLabel` 的 `Bounds`，缺失时取连线中点上方；支持 bpmn.io `bioc` 颜色扩展（BPMNShape 优先，语义元素兜底）；缺少 `BPMNDiagram` 或坐标时跳过绘制并提示 `diagram.layout` |
| 渲染 | 二级（近似） | Canvas 连续滚动多页绘制（纵向原生滚动）；椭圆按外接矩形近似并提示 `diagram.ellipse`（BPMN 事件直接按椭圆绘制）；工具栏页面下拉定位、缩放（10%–800%，步进 1.25，Ctrl+滚轮 10% 步进）与适应窗口；渲染异常提示 `diagram.render` |
| 限额 | — | 单页最多 2000 个元素、XMind 主题最多 1500 个节点，超出截断并提示 `diagram.limit`（BPMN 同样受单页 2000 元素上限约束） |

## 3D 模型（plugin-mesh）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 格式识别 | 一级 | GLB（glTF 魔数）权重 100；glTF JSON / 二进制 STL 权重 80；ASCII STL 权重 70；OBJ 权重 60；`obj` / `stl` / `gltf` / `glb` 扩展名兜底权重 1 |
| 几何解析 | 一级 | OBJ（v / vt / vn / f，多边形三角化，异常语句提示 `mesh.obj`）；STL（二进制 / ASCII，尾部残留顶点提示 `mesh.stl`）；glTF / GLB 仅内嵌 data URI 或 GLB BIN 缓冲（外链资源跳过并提示 `mesh.external`），仅 `TRIANGLES` 图元（其他模式跳过提示 `mesh.mode`），节点变换不应用（提示 `mesh.transform`），图元 / accessor / 索引异常分别提示 `mesh.primitive` / `mesh.accessor` / `mesh.index` |
| 限额与渲染 | — | 顶点上限 500000、三角面上限 1000000，超出截断并提示 `mesh.data`；主线程原生 WebGL1 交互预览（拖拽旋转、滚轮缩放、双击复位）；无 WebGL 或无法创建上下文时降级为占位提示并告警 `mesh.webgl` |

## 医疗影像（plugin-dicom）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 格式识别 | 一级 | 偏移 128 处 `DICM` 魔数权重 100；`dcm` / `dicom` 扩展名兜底权重 1；空 / 超短数据不抛错 |
| 元数据 | 一级 | 128 字节前导 + 文件元信息（0002 组始终 Explicit VR Little Endian，读取 0002,0010 传输语法）；内置常用标签字典（中文标签名 + VR，覆盖 0002 / 0008 / 0010 / 0018 / 0020 / 0028 / 7FE0 组），最多展示 300 条，超出截断并提示 `dicom.limit`；字符集（0008,0005）支持 UTF-8 / GBK / GB18030 / Latin-1 / Shift_JIS |
| 传输语法 | 一级 | 1.2.840.10008.1.2（Implicit VR Little Endian）、.1.2.1（Explicit VR Little Endian）、.1.2.2（Explicit VR Big Endian，16 位像素统一转为小端输出）、.1.2.1.99（Deflated，经 fflate 解压后按 Explicit VR LE 解析）、.1.2.5（RLE Lossless，64 字节段头 + PackBits 段解码，16 位高/低字节平面合并）、.1.2.4.50（封装 JPEG Baseline 8 位）；JPEG Extended / JPEG Lossless / JPEG-LS / JPEG 2000 / HTJ2K / MPEG2 等其余传输语法仅保留元数据展示并告警 `dicom.transfer` |
| 像素渲染 | 二级（近似） | 主线程 Canvas 只读绘制（DPR 上限 2、最长边物理尺寸 ≤4096 缩放）：8/16 位灰度按窗位/窗宽映射（支持 `RescaleSlope` / `RescaleIntercept` 与 MONOCHROME1 反相）、RGB / YBR_FULL 彩色（16 位取高字节近似）、调色板与其他光度解释按首样本灰度近似；封装 JPEG 经 `host.assets` + `<img>` 异步解码，按 `loadSeq` 防止快速切换帧竞态；无可用像素时显示占位提示 |
| 交互 | — | 多帧图像提供帧下拉切换（最多 256 帧）；灰度原始像素提供窗位 / 窗宽滑块（范围按像素统计动态计算）与「重置窗位」按钮；元数据面板可展开查看标签表（标签号 / 名称 / VR / 值）；工具栏随窄屏收紧 |
| 降级 | — | 不支持传输语法、缺少像素数据、位深非 8/16、像素数据长度不足或 RLE 解码失败告警 `dicom.transfer` / `dicom.pixel`；帧数、尺寸或体积超限截断告警 `dicom.limit`；数据元素长度越界告警 `dicom.corrupt`；JPEG 解码或画布创建失败告警 `dicom.render` |

## Visio 绘图文档（plugin-visio）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 格式识别 | 一级 | ZIP 容器含 `visio/document.xml`（或 `visio/` 部件）权重 100；CFB 容器含 `VisioDocument` 流权重 100（旧版 VSD 族）；扩展名兜底权重 1；加密与损坏输入分别抛 `ENCRYPTED` / `CORRUPT` |
| 旧版二进制 | 三级（占位 + 提示） | `.vsd` / `.vss` / `.vst` 族仅识别 CFB 结构并返回占位模型，渲染器展示「请在 Visio 中另存为 .vsdx」提示 |
| 文档结构 | 一级 | 读取 `visio/document.xml`（Colors / StyleSheets / DocumentSettings / FaceNames / DocumentSheet）、`pages.xml` 与页面部件、母版（`masters.xml` 与 MasterContents）、主题（`theme*.xml` DrawingML 配色）、`windows.xml` 与 `pages.xml` 中的保存视图（活动页、ViewScale、ViewCenterX/Y，用于初始页签、缩放与视口定位，回退 TopPage）、`docProps/core.xml` 标题与作者 |
| ShapeSheet 与样式 | 一级 | 形状本地单元格 + 样式表继承链（LineStyle / FillStyle / TextStyle 及其父链）+ 文档默认样式；内置公式求值器覆盖数值单位、字符串、比较、逻辑、算术、数学 / 文本 / 类型判断 / 格式化（TEXT / FIXED）/ 颜色（RGB）/ 几何辅助（POLYLINE / NURBS）/ SETATREF · GETVAL 等函数与 THEMEVAL，未覆盖函数回退缓存值 V |
| 几何 | 一级 | 支持 MoveTo / LineTo / RelMoveTo / RelLineTo / ArcTo / EllipticalArcTo / Ellipse / CubBezTo / QuadBezTo / RelCubBezTo / RelQuadBezTo；PolylineTo 按点列精确输出，NURBSTo 按节点 / 控制点 / 权重 de Boor 求值采样，SplineStart / SplineKnot / SplineEnd 按 Catmull-Rom 经过点生成贝塞尔段；1D 连接线按 Begin / End 端点与角度变换定位，支持页面 `Connects` glue（连接点 `Connections.Xn` 解算，两轮迭代处理级联粘附） |
| 母版与分组 | 一级 | 实例形状合并母版根与子形状（按 MasterShape / ID 匹配），递归组合变换与翻转，实例缩放与局部坐标系重映射 |
| 文本 | 一级 | 解析 `<Text>` 内 pp / cp 富文本标记：字体 / 字号 / 颜色与透明度 / 粗斜体 / 下划线 / 删除线 / 上下标、对齐、缩进、段前段后、行距、项目符号、文本块背景色与透明度（TextBkgnd / TextBkgndTrans）；Canvas 自动换行排版，支持文本框位置 / 角度与垂直对齐 |
| 填充与描边 | 一级 | 标准色板 + 自定义 Colors + 主题色；纯色与线形 / 径向渐变、透明度；线宽 / 虚线 / 端点与连接样式 / 起止箭头（按箭头类别绘制实心三角、开放、内凹、菱形、椭圆、方块、双 V、竖线等）；形状阴影（偏移 / 模糊） |
| 图片与 OLE | 一级 | ForeignData 相对关系统定位嵌入图片：PNG / JPEG / GIF / WebP / SVG 经浏览器解码，EMF / WMF / PICT / TIFF / BMP 经 core 解码与光栅化；图片位置 / 尺寸按 ImgWidth / ImgHeight / Offset 与形状变换矩阵绘制；OLE 嵌入对象解析 CFB 流，优先提取 EMF / WMF / 位图预览图渲染，无预览图时告警 `visio.ole` 并跳过 |
| 背景页与图层 | 一级 | `Background="1"` 页面作为背景页不单独展示，前景页通过 `BackPage` 叠加背景页指令；`LayerMember` 结合 PageSheet Layer 节 Visible 判断图层可见性 |
| 渲染与交互 | — | Canvas 连续滚动多页（按需懒渲染 + DPR 上限 2 + 画布像素总量上限），工具栏页码 / 跳转 / 缩放（适应窗口与 50%–300%）、Ctrl+滚轮 10% 步进、捏合缩放、键盘 ←/→/PageUp/PageDown/空格翻页、双击图片查看大图、移动端工具栏折叠与页码角标 |
| 降级 | — | 主题解析失败 `visio.theme`；母版缺失 `visio.master`；几何中未支持行类型 / 损坏行回退 `visio.geometry`；图片缺失 / 解码失败 `visio.image`；OLE 对象缺少预览图 `visio.ole`；页面解析异常 `visio.page`；页面渲染异常 `visio.render` |

## CAD 图纸（plugin-cad）

| 元素 | 支持度 | 说明 |
|---|---|---|
| 格式识别 | 一级 | DXF：扩展名 `dxf` 或文本组码特征（`SECTION` / `ENTITIES` / `EOF` 等）；DWG：文件头 `AC10xx` 魔数（支持 AC1012 / AC1014 / AC1015 / AC1018 / AC1021 / AC1024 / AC1027 / AC1032），扩展名 `dwg` 兜底；空文件或损坏 / 非 CAD 输入抛 `CORRUPT` |
| DXF 解析 | 一级 | 自研文本组码解析：ASCII / UTF-8 / GBK 等编码回退与 `\U+XXXX` 转义还原；HEADER（`$ACADVER` / `$LTSCALE`）、TABLES（LAYER / LTYPE）、BLOCKS 与 INSERT 展开（含 ATTRIB 属性文字，跳过不可见属性）、ENTITIES 常见二维实体（LINE / LWPOLYLINE / POLYLINE（含 3D 多边形网格与多面网格）/ CIRCLE / ARC / ELLIPSE / SPLINE / TEXT / MTEXT / INSERT / DIMENSION / HATCH / SOLID / TRACE / 3DFACE / LEADER（引线折线）/ MLINE（按顶点斜接参数展开多条平行线）/ POINT（按图元边界绘制十字点标记）/ RAY / XLINE（按图纸边界裁剪）/ TOLERANCE（定位文字）/ MESH（顶点、面与边列表）/ HELIX（内部样条）/ MULTILEADER（引线折线、狗腿与多行文字）/ ACAD_TABLE（优先绘制匿名块内容，缺块时回退绘制网格与单元格文字）等）；纸空间实体忽略，未支持实体跳过并汇总 `cad.dropped` |
| DWG 解析 | 一级（限定版本） | AC1012（R13）/ AC1014（R14）/ AC1015（R2000）/ AC1018（R2004）/ AC1021（R2007）/ AC1024（R2010）/ AC1027（R2013）/ AC1032（R2018）只读二进制解析：文件头与版本识别；R13–R2000 旧式节定位，R2004+ AC18 容器（XOR 文件头、系统页 / 数据页、页映射、节映射、LZ77 AC18），R2007 AC21 容器（Reed-Solomon 解交织、LZ77 AC21、页映射）；现代类表（R2004+）、句柄表分页解析（umc/mc 记录）、对象头（R2010+ UMC 句柄尺寸）与 EED 跳过、各版本实体公共数据及公共句柄流、R2007+ 字符串流、R2004+ TrueColor / CMColor、图层 / 线型 / 块表记录、块递归（深度上限 8、环检测、MINSERT 512 副本与 200 行列上限）；实体覆盖与 DXF 对等（LINE / CIRCLE / ARC / ELLIPSE / LWPOLYLINE / POLYLINE_2D / POLYLINE_3D / POLYLINE_MESH（R2000+ 多边形网格，按 M/N 行优先展开网格线）/ POLYLINE_PFACE（多面网格，按面记录顶点索引绘制面轮廓）/ TEXT / MTEXT / INSERT / MINSERT / SOLID / TRACE / 3DFACE / HATCH（R2000+，边界路径含多段线、直线、圆 / 椭圆弧、样条边，实心与图案近似填充）/ DIMENSION 各子类（展开匿名几何块还原线条、箭头与文字）/ LEADER（R2000+ 引线折线）/ MLINE（R2000+，按顶点斜接参数展开多条平行线，扫描 MLINESTYLE 样式补全颜色与缺省偏移）/ MLINESTYLE（样式表扫描）/ POINT / RAY / XLINE（按图元边界裁剪）/ TOLERANCE / ATTRIB（INSERT 属性文字，跳过不可见属性）/ MESH（类对象，按顶点、面索引与边列表）/ HELIX（类对象，按内部样条）/ MULTILEADER（类对象，引线折线、狗腿、多行文字或块内容）/ ACAD_TABLE（类对象，优先绘制匿名块内容，缺块时回退不可用代理提示））；高于 R2018 的未知版本（AC1033+）先按 R2018 规则兼容尝试解析并提示 `cad.compat_version`，失败及低于 R13 的版本返回带 `cad.unsupported_version` 与 `cad.empty` 的空文档；加密文件返回 `cad.encrypted` 与 `cad.empty`，均不抛错；AutoCAD 2019 及以后默认仍保存为 AC1032（R2018）格式 |
| 几何与文字 | 一级 | CAD 世界坐标（y 轴向上，渲染时翻转），按 VPORT 视图扭转角旋转图形与文字还原图纸方向；圆弧 / 椭圆弧转三次贝塞尔、凸度（bulge）多段线展开、B-spline / NURBS de Boor 采样（仅拟合点时降级 Catmull-Rom）、OCS 任意轴变换；TEXT 控制码清洗与 MTEXT 换行 / 宽度折行；ACI 颜色近似映射（1–255）、ByLayer / 实体色、线宽档位、虚线模式与图层可见性 / 冻结（隐藏图层不绘制） |
| 渲染与交互 | — | 单画布连续视图（WebGL 绘制并带 Canvas2D 回退）：打开时按 VPORT（*ACTIVE）保存的视口中心与视图高度还原初始位置和缩放比例（保存视口与图纸不相交或数据非法时回退适应窗口）、缩放工具栏（适应窗口 / 50%–800% 预设）、滚轮 50% 等比步进（无缩放上限）、拖动平移、双指捏合、视口裁剪、按颜色 + 线宽 + 虚线合批绘制、系统字体近似文字；空图、超出支持范围或加密的 DWG 展示提示（有内嵌预览缩略图时优先展示） |
| 降级 | — | `cad.dropped` 不支持的实体类型汇总跳过；`cad.proxy_empty` 第三方自定义实体未保存代理图形无法显示；`cad.truncated` 图元 / 文字数量超过上限截断；`cad.empty` 没有可显示二维图元；`cad.unsupported_version` DWG 版本低于 R13 或高于 R2018 且兼容解析失败；`cad.compat_version` 高于 R2018 的未知版本按 R2018 规则兼容解析；`cad.encrypted` DWG 文件已加密 |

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
- **压缩包范围边界**：7z 只读预览采用自研 TS 容器解析与裁剪 WASM 解码内核，支持 Copy / LZMA / LZMA2 / PPMd / Deflate / Delta / BCJ（x86 / PPC / IA64 / ARM / ARMT / SPARC）/ BCJ2、EncodedHeader、固实归档切片与中文文件名；不支持 7z 加密头（抛 `ENCRYPTED`）、加密条目与 BZip2 等未知编码器（提示不支持）、分卷 `.7z.001` 与 7z 稀疏容器（首版按整包读取）；不支持 ZIP64、非 stored/deflate 的 ZIP 压缩算法、分卷 RAR、加密 ZIP 解压与需密码的 RAR（仅提示不支持）；单文件 GZ 仅保留 GZIP 头部记录的文件名；`tar.gz`/`tgz` 依赖解压后 TAR 识别；包内未被插件认领的文本内容自动回退文本预览，其余不支持类型显示“不支持预览”；压缩包只读浏览，不支持编辑、解压导出或嵌套压缩包的递归展开（包内压缩包可作为普通文件继续预览其目录）。
- **文本预览边界**：超过 `maxTextBytes`（默认 16MB）的文本被截断展示并告警 `text.truncated`，不提供全文分页加载；单行超过 2000 字符截断渲染并提示总字符数；语法高亮按行独立分词，不维护跨行状态（多行块注释 / 三引号字符串内部按普通文本或行内规则近似；Vue 单文件组件仅维护 template / script / style 顶层块的行级状态，块内仍按行分词；JSX / TSX 维护跨行标签属性与属性表达式花括号状态，标签内嵌套多行表达式会退化为行内识别）；JSON 超过 4MB 或被截断时不美化，仅按原文高亮；GBK 仅在 UTF-8 失败后回退，其他编码（Big5 / Shift_JIS 等）不保证正确解码；日志级别识别依赖常见头行格式，不含级别的续行沿用上一条头行级别；Markdown 渲染覆盖常见 GFM 子集，不解析原始 HTML、不执行内嵌脚本、不自动加载图片，渲染视图超过 20 万字符时仅展示前部并提示切换原文查看完整内容；Markdown 代码块语言标签映射不到已知语言时按纯文本展示。
- **CSV 范围边界**：CSV 仅按单个工作表 `Sheet1` 预览，不解析公式、样式与多表；分隔符自动识别范围为 `,` / `\t` / `;` / `|`，编码支持 UTF-8、UTF-16 BOM 与 GBK 回退；无法识别的二进制内容抛 `UNSUPPORTED_FORMAT`。
- **xlsb 范围边界**：仅解析单元格、样式、公式、布局、条件格式、数据验证与批注，不解析 `xl/drawings` / `xl/charts` / `xl/media`（xlsb 的图片、图表与 OLE 绘图部件不渲染）；外部工作簿仅读取外部链接的工作表名称用于公式显示，不读取外部工作簿单元格数据；不提供加密 xlsb 解密；公式令牌未覆盖时回退公式缓存值（无缓存显示 `#NAME?` 并告警 `sheet.formula`）；富文本仅映射共享字符串与样式字体，不解析批注富文本格式。
- **PSD / TGA 解码边界**：PSD 仅解码合并后的合成图，不解析图层、蒙版与图层效果；支持 8/16 位 RGB / 灰度 / CMYK（CMYK 近似转 RGB）的无压缩、RLE 与 ZIP（压缩方式 2/3，含/不含行预测）合成图；TGA 支持未压缩与 RLE 的真彩 / 灰度 / 颜色表图像，颜色表的首项索引偏移不参与索引换算，损坏或截断数据按解码失败处理。
- **RTF 范围边界**：RTF 支持常用排版子集（字体 / 颜色 / 段落与页面设置 / 字符格式 / 基础表格），不支持内嵌图片、嵌入对象、自动编号列表、页眉页脚、脚注尾注、完整样式表继承与域计算；`\pict` 与 `\object` 跳过并分别告警 `rtf.image` / `rtf.object`，其余忽略目标（样式表 / 文档信息 / 页眉页脚等）静默跳过。
- **邮件边界**：HTML 正文在沙箱 iframe 中展示（CSP `default-src 'none'; img-src data:; style-src 'unsafe-inline'`），禁用脚本、表单提交与外部资源加载，仅在 `cid:` 引用内嵌图片转为 data URL；字符集解码依赖浏览器 `TextDecoder`；MIME 嵌套、结构异常与正文 / 附件超限按告警码降级；附件仅提供下载入口，不内嵌预览。
- **笔记本边界**：仅展示单元格 Markdown / 代码 / 输出，不执行代码、不支持编辑；只保留 stream / text / error / image 输出，`text/html` 降级为纯文本，其他输出类型忽略；单输出与总输出 20MB、20 万字符 / 5000 行 / 单行 2000 字符及总数限额；代码高亮按 core 已支持语言，未覆盖语言回退纯文本。
- **音视频边界**：使用浏览器原生 `<audio>` / `<video>` 播放控件（`controlslist="nodownload"` 隐藏下载按钮），容器与编码是否可播取决于浏览器与系统编解码器；不提供转码、波形 / 缩略图、字幕解析或播放列表；不自动播放。
- **OFD 范围边界**：CTM / 边界矩阵、嵌入字体、路径与模板页按近似或跳过处理（`ofd.transform` / `ofd.font` / `ofd.path` / `ofd.template`）；渐变、裁剪等复杂效果简化；最多 500 页、每页 5000 个对象、单图 20MB 上限。
- **XPS 范围边界**：仅解析路径、文本与基础画刷，文本按系统字体近似（不还原嵌入字形）；图像、ResourceDictionary、裁剪与部分变换等未支持特性跳过并提示 `xps.unsupported`；不支持 ZIP64 与加密包；最多 500 页、每页 5000 个元素。
- **SQLite 范围边界**：仅只读展示表数据，不展示视图 / 索引 / 触发器，不执行 SQL；`WITHOUT ROWID` 表跳过；每表最多读取 5000 行并按每页 500 行分页展示（只渲染当前页）、单元格 2000 字符、最多 100 张表、master 5000 行、全库 20000 行与累计读取页数限额；非 SQLite / 损坏文件按错误码抛出（`UNSUPPORTED_FORMAT` / `CORRUPT`）。
- **OpenDocument 范围边界**：按 `mimetype` 识别文档类型、缺失时按扩展名兜底；仅解析 `content.xml` 的正文块 / 工作表矩阵 / 幻灯片文本与基础结构，不还原完整样式继承、页眉页脚、批注与嵌入对象；ODP 隐藏页仅识别 drawing-page 样式的 `presentation:visibility="hidden"`（含 `styles.xml` 中的样式定义），其余显示属性简化忽略；各项数量超限截断并告警。
- **隐藏页范围边界**：页面级隐藏仅适用于 PPTX（含 pptm / potm / potx / ppsx）、二进制 PPT（含 pps）与 ODP 演示文稿；Excel 仅支持隐藏行 / 隐藏列（非页面隐藏）、EPUB 暂未处理 `spine linear="no"`、PDF / OFD / XPS / Word / RTF 等无页面级隐藏语义，均不受 `hideHiddenPages` 影响。默认显示全部页面（含隐藏页），仅当显式传入 `hideHiddenPages: true` / `hide-hidden-pages` 属性或勾选 playground「仅显示未隐藏页面」开关后才过滤隐藏页。
- **EPUB 范围边界**：仅渲染 spine 指向的白名单章节，XHTML 按标签白名单简化（不加载脚本、外部样式与远程资源）；内嵌图片单张 5MB / 总量 30MB 上限；不解析 DRM 加密书籍与复杂媒体叠层。
- **可执行与字节码范围边界**：仅静态解析文件头、节 / 段、导入表与基础信息，不执行、不反汇编、不解析调试符号；节表最多 20 节、PE 导入 DLL 最多 50 个；PE / WASM 异常按告警码降级展示可读部分。
- **字体范围边界**：仅解析基础表（name / head / maxp / OS/2 / cmap），WOFF 表数据经 fflate 解压；码点上限 5000、字符表展示前 256 字符；预览字体依赖 FontFace API，不支持或加载失败时降级系统字体并告警。
- **图表范围边界**：覆盖 drawio / XMind / Excalidraw 的矩形、椭圆、连线与文字等基础元素；椭圆按外接矩形近似、未识别的样式 / 图标 / 图片元素跳过；BPMN 2.0 仅按 BPMNDI 坐标还原，不自动布局（缺少 DI 坐标时跳过并告警 `diagram.layout`），不支持附件、消息、数据关联的图标样式与 BPMNLabel 的自动避让，仅解析常见事件 / 任务 / 网关 / 子流程 / 注释 / 数据对象 / 分组 / 池与泳道；单页 2000 元素、XMind 主题 1500 节点上限。
- **DICOM 范围边界**：仅只读预览标签元数据与单帧/多帧图像，不解析序列嵌套（SQ）、私有标签、结构化报告（SR）、波形（ECG）与 DICOMDIR 目录；JPEG Extended / JPEG Lossless / JPEG-LS / JPEG 2000 / HTJ2K / MPEG 等压缩像素不渲染，仅展示元数据并告警 `dicom.transfer`；不支持多窗口预设切换（仅取首个 WindowCenter/WindowWidth）、测量标注、缩放平移与三维重建；图像尺寸单边 16384、像素总量 4096×4096、帧数 256 与像素数据 256MB 上限。
- **Visio 范围边界**：仅支持 VSDX 族（vsdx / vsdm / vssx / vssm / vstx / vstm）的只读预览，旧版二进制（vsd / vss / vst 等）仅识别并提示另存为 .vsdx；ShapeSheet 公式覆盖常用数学 / 文本 / 类型判断 / 格式化 / 几何辅助函数，未覆盖的罕用函数回退缓存值 V；NURBS 按 de Boor 求值、Spline 按 Catmull-Rom 经过点生成，椭圆弧按三次贝塞尔近似（标准几何表示）；1D 连接线支持端点与 Connects glue（连接点 `Connections.Xn`），未粘附连接点或连接点缺失时回退形状中心；箭头按 BeginArrow / EndArrow 编号近似归类绘制（微软未公开逐编号完整形状表）；文本按系统字体排版，不内嵌字体，且不做复杂双向文本与竖排；OLE 嵌入对象仅提取 CFB 流内 EMF / WMF / 位图预览图渲染，无预览图时告警 `visio.ole` 并跳过，不渲染 OLE 活跃内容；外部链接图片不渲染；图片解码失败或缺失跳过并告警 `visio.image`；渲染使用 Canvas 连续滚动多页，单画布像素总量 2400 万上限（超限按比例降低 DPR），母版嵌套与形状组合深度超限递归中止并告警；不还原 Visio 的交互式控件、超链接热区与数据绑定；容器按整包读取（不支持 ZIP64）。
- **3D 模型范围边界**：glTF 仅支持 data URI 或 GLB 内嵌二进制缓冲，不加载外部资源；仅渲染 `TRIANGLES` 图元，不应用节点变换、不解析材质 / 贴图 / 动画；WebGL1 不可用时降级占位提示；顶点 50 万 / 三角面 100 万上限。
- **CAD 范围边界**：仅支持 DXF 文本与 DWG R13–R2018（AC1012 / AC1014 / AC1015 / AC1018 / AC1021 / AC1024 / AC1027 / AC1032）的只读二维预览；高于 R2018 的未知版本（AC1033+）先按 R2018 规则兼容尝试解析并提示 `cad.compat_version`，失败及低于 R13 的版本返回空文档提示 `cad.unsupported_version`，加密 DWG 返回 `cad.encrypted`；HATCH 按边界路径近似填充（不逐线还原图案定义），DIMENSION 展开匿名几何块还原（不重新排版标注样式），MULTILEADER 按引线根、狗腿与文本 / 块内容绘制（不还原完整多引线样式），ACAD_TABLE 优先绘制匿名块内容（DXF 缺块时回退网格与单元格文字，DWG 缺块时提示不可用，不还原单元格合并、公式与表格样式），高版本 DWG 仍为低保真二维解析；合理不支持范围：IMAGE / PDF / DWF / DGN UNDERLAY 等外部位图底图、OLEFRAME / OLE2FRAME 嵌入对象、REGION / 3DSOLID / BODY 等 ACIS 三维实体、依赖 SHX 字体的 SHAPE、VIEWPORT 图纸空间实体、WIPEOUT 遮罩（跳过），以及未保存代理图形的第三方自定义实体（跳过并汇总 `cad.dropped` / `cad.proxy_empty`）；未实现 ACIS 实体、三维实体 / 曲面、材质渲染、动态块求值与代理对象（跳过并汇总 `cad.dropped`）；DXF 仅解析常用二维实体与基础表，不解析三维建模与渲染数据，外部参照不加载、动态块不展开；文字按系统字体近似，不解析 SHX / TrueType 字形，不还原布局 / 打印样式与完整标注样式；图元上限 500000、文字 30000、图层 4096（超限 `cad.truncated`）。
- **大文件按需读取边界**：超过 `rangeThresholdBytes`（默认 10MB，传 `0` 关闭）的 Blob/File 与 GET URL 输入，在插件声明 `sparseContainers: ["zip"]` 时仅读取 ZIP 中央目录与元数据 XML，媒体等大条目在渲染或交互时再按需拉取（pptx / docx / xlsx / odf / ofd / xps / epub / 图表压缩包、压缩包插件按点击条目按需解压；7z 首版按整包读取，不参与稀疏模式）；CFB 容器（ppt / doc / xls）、PDF、`Request` 对象、非 GET 请求、ArrayBuffer/Uint8Array 输入及服务端不支持 `Range`（返回 200）时回退整包读取；稀疏模式不改变各格式本身的尺寸与数量限额，按需拉取的延迟条目仍受单条目与总量限额约束。

## 浏览器兼容与移动端

发布产物构建目标为 ES2017，插件 Worker 打包为自包含 IIFE 经典脚本，不依赖 module worker。最低支持版本与兼容措施见 [README 的「浏览器要求」](../README.md#浏览器要求)（Chrome / Edge 64+、Firefox 63+、Safari 11.1+、iOS Safari 11.3+、Android Chrome/WebView 64+）。

移动端适配范围：

| 能力 | excel | ppt | word | pdf | image | archive | text |
|---|---|---|---|---|---|---|---|
| 移动端默认隐藏工具栏（`mobileToolbar: true` / element `mobile-toolbar` 属性可开启） | —（无工具栏） | ✅ | ✅ | ✅ | ✅ | —（无工具栏） | ✅ |
| 工具栏隐藏时多页文件左下角页码角标（仅多页显示，单页隐藏） | — | ✅ | ✅ | ✅ | — | —（内嵌子预览继承） | — |
| 双指捏合缩放预览内容（阻止整页缩放） | — | ✅ | ✅ | ✅ | ✅ | — | — |
| 工具栏自动换行、不横向溢出 | 标签栏独立横滚 | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| 窄屏（≤640px）尺寸收紧 | 标签高度 38px | ✅ | ✅ | ✅ | ✅ | 改为上下布局（目录树占 38% 高度） | ✅ |
| 触控热区（`pointer: coarse` 下 ≥38px） | 标签高度加大 | ✅ | ✅ | ✅ | ✅ | 树节点最小高度 40px | ✅（Markdown 原文 / 渲染切换按钮） |
| 面板惯性滚动（`-webkit-overflow-scrolling`） | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| 多页文档连续纵向滚动浏览（Word 式连续滚动，纵向滑动即原生滚动翻页；`overscroll-behavior: contain` 防止滚动穿透；PDF / PPT / OFD / XPS / ODP / 多页图表与 Word 一致） | —（表格原生双向滚动） | ✅ | ✅ | ✅ | — | —（内嵌子预览继承对应插件能力） | — |
| 拦截横向滑动到边缘后的浏览器默认手势（避免 Android Chrome 右滑返回上一页） | ✅ | ✅ | ✅ | ✅ | ✅ | —（内嵌子预览继承对应插件能力） | — |
| 缩放方式 | 原生双向滚动（暂无缩放手势/控件） | 默认动态（移动端或 PC 下内容超渲染区域 1.5 倍时适应窗口，否则 100%）+ 工具栏缩放（适应窗口 / 固定比例）+ Ctrl+滚轮 10% 步进 | 默认动态（同上）+ 工具栏缩放（适应窗口 / 固定比例）+ Ctrl+滚轮 10% 步进 | 默认动态（同上，96dpi 换算）+ 工具栏缩放（适应窗口 / 50%–300%）+ Ctrl+滚轮 10% 步进 | 默认动态（移动端或 PC 下图片超渲染区域 1.5 倍时适应窗口，否则 100%）/ 预设缩放 + 工具栏缩放（25%–400%）+ Ctrl+滚轮 10% 步进 | 目录树原生双向滚动（无缩放；内嵌子预览继承对应插件缩放能力） | 原生纵向滚动（行内过长截断，无缩放；Markdown 可在渲染视图与原文间切换） |

playground 在 ≤820px 下改为纵向布局、查看区固定视口高度，≤480px 进一步收紧品牌区与按钮尺寸；两个演示页顶栏均提供「仅显示未隐藏页面」开关（默认关闭，切换后按当前文件与最新设置重新打开；内置 pptx / ppt / odp 样本各含一个隐藏页，分别位于第 2 / 4 / 2 页）；playground 生产构建会把各插件已构建的 `dist/worker.js` 输出为 `assets/worker-<插件>.js` 并改写对应引用，因此需先完成 `pnpm build` 再 `pnpm --filter playground build`。已在桌面 Chrome 移动模拟视口（390×844，触控与 DPR 模拟）下实测上述行为，真机与其他内核未逐一实测。`@open-loom.com/fileviewer-element` 因动态 `import()` 懒加载插件，Firefox 最低 67+。压缩包插件窄屏（≤640px）下改为上下布局（左侧目录树占 38% 高度、右侧预览在下），触控粗指针下树节点最小高度 40px。新增的 13 个插件（email / notebook / media / ofd / xps / sqlite / odf / epub / binary / font / diagram / mesh / dicom）均提供窄屏（≤640px）样式收紧与面板惯性滚动（`-webkit-overflow-scrolling: touch`），多数带 `pointer: coarse` 触控热区放大规则（binary / mesh 除外）；dicom 提供帧下拉、窗位/窗宽滑块与可展开元数据面板，窄屏下工具栏自动换行；ofd / xps 提供 Canvas 连续滚动多页与缩放工具栏，diagram 提供连续滚动多页与缩放工具栏，mesh 提供拖拽旋转、滚轮缩放与双击复位。窄屏 / 触控设备下默认隐藏各插件工具栏（`-toolbar` 类名统一由 core 样式隐藏，图片灯箱工具栏除外），PDF / Word / PPT / OFD / XPS / ODF 演示文稿 / 多页图表在预览区左下角显示半透明页码角标（仅多页时出现、单页隐藏）；需要工具栏时传 core 选项 `mobileToolbar: true` 或给 `<openloom-fileviewer>` 加 `mobile-toolbar` 属性即可恢复显示。PDF / PPT / Word / OFD / XPS / 图片 / 图表支持双指捏合缩放预览内容（`touch-action` 阻止整页缩放）。未纳入一级范围：表格触控缩放（pinch-zoom）与缩放控件、移动端真机专项测试。

## 容错告警码清单

告警通过 `warn` 事件 / `warnings` 列表输出 `{ code, message }`（同一 code 在一次解析/渲染内按需去重），均为「资源缺失 / 损坏 / 限额 / 口径边界兜底」类容错：

| 告警码 | 触发条件 |
|---|---|
| `sheet.truncated` | 行数超过 200000 上限被截断 |
| `sheet.missing` | 引用的工作表 / 部件缺失 |
| `xls.sst` | BIFF8 SST 共享字符串表损坏或越界 |
| `xlsb.styles` / `xlsb.sst` | xlsb 样式表 / 共享字符串表解析异常时的容错回退 |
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
| `image.decode` | 独立图片解码失败（原生加载失败、无可用地址或 TIFF / EMF / WMF / PICT / PSD / TGA 解码失败）时显示错误文案 |
| `text.truncated` | 文本大小超过 `maxTextBytes`（默认 16MB）被截断展示（UTF-16 保持偶数字节并尽量对齐行边界），工具栏标注“已截断” |
| `text.json` | JSON 解析失败（保留原文并显示降级横幅），或超过 4MB / 被截断而跳过美化 |
| `email.mime_depth` | MIME multipart 嵌套超过深度上限，忽略后续内容 |
| `email.mime` | multipart 缺少 boundary 或结束分隔符等结构异常，按纯文本 / 现有内容容错解析 |
| `email.transfer_encoding` | base64 / quoted-printable 传输编码解码异常，按容错结果展示 |
| `email.body_limit` | 邮件正文超过大小上限被截断 |
| `email.attachment_limit` | 单个附件超过 20MB 或附件合计超过 50MB 被忽略 |
| `email.asset` | 内嵌 `cid:` 图片引用缺失、超过单图 2MB 上限或无法转为 data URL |
| `notebook.output` | 输出结构异常，或输出文本超过 20MB / 20 万字符 / 5000 行 / 单行 2000 字符被截断或跳过 |
| `notebook.cell` | 非对象单元格被忽略，或未知单元格类型按原始内容展示 |
| `notebook.limit` | 单元格 / 输出总数超过上限被截断 |
| `notebook.asset` | 图片输出缺少数据或无法通过 `host.assets` 生成地址 |
| `media.decode` | 浏览器无法解码或加载媒体文件，显示可读提示 |
| `ofd.structure` | OFD 包 / XML 结构异常，跳过异常部分 |
| `ofd.transform` | 对象变换矩阵无法解析，按默认变换近似处理 |
| `ofd.path` | 路径数据无法解析，跳过该路径 |
| `ofd.font` | 嵌入字体不可用，按系统字体近似 |
| `ofd.template` | 模板页绘制不支持，忽略模板页引用 |
| `ofd.image` | 图片缺失 / 损坏 / 超过 20MB 上限或解码失败，跳过并占位 |
| `ofd.limit` | 超过 500 页或每页 5000 个对象上限被截断 |
| `ofd.canvas` | Canvas 单页物理像素超过 2400 万上限，降低绘制精度 |
| `ofd.page` | 某页渲染异常，显示空白页 |
| `xps.unsupported` | 不支持的 XPS 元素 / 特性（图像、资源引用、裁剪、复杂变换等）被跳过 |
| `xps.path` | WPF 路径数据无法解析，跳过该路径 |
| `xps.glyphs` | Glyphs 文本按系统字体近似绘制，未使用嵌入字体字形 |
| `xps.limit` | 超过 500 页、每页 5000 个元素或页面元素嵌套过深被截断 |
| `xps.structure` | OPC / FixedDocument 结构异常 |
| `xps.canvas_limit` | 页面尺寸较大导致画布像素超限，降低渲染分辨率 |
| `xps.render_failed` | 当前环境无法创建画布或页面渲染异常，显示占位 / 空白页 |
| `sqlite.limit` | 表数量（100 张）、master 行数（5000 行）、全库行数（20000 行）、累计读取页数超限，或单条记录负载过大跳过、单元格超过 2000 字符 |
| `sqlite.truncated` | 单表超过 5000 行上限，仅显示前 5000 行（分页浏览每页 500 行） |
| `sqlite.table` | 表缺少有效根页（如虚拟表）或表解析失败被跳过 |
| `sqlite.schema` | 表列定义无法解析，按记录列数显示列名 |
| `odf.limit` | 文本段 / 文本块 / 列表条目 / 表格行列 / 单元格总数 / 工作表数量 / 幻灯片页数等超过上限被截断 |
| `odf.structure` | OpenDocument 包或 `content.xml` 结构异常 |
| `odf.render` | 渲染阶段异常，降级展示 |
| `epub.limit` | 章节节点数或文本长度超过上限被截断 |
| `epub.image` | 内嵌图片缺失、损坏或解码失败 |
| `epub.image_limit` | 内嵌图片单张超过 5MB 或总量超过 30MB 被跳过 |
| `epub.parse` | 章节内容非严格 XHTML 降级纯文本，或章节解析失败被跳过 |
| `epub.spine` | spine 引用的 manifest 项不存在被跳过 |
| `epub.chapter` | 章节文件在压缩包中不存在被跳过 |
| `binary.pe` | PE 头 / 节表 / 导入表等解析异常，降级展示可读部分 |
| `binary.wasm` | WASM 段解析异常，降级展示可读部分 |
| `font.name` | `name` 表缺失或解析异常 |
| `font.cmap` | `cmap` 表解析异常，或码点数量超过 5000 上限被截断 |
| `font.load` | FontFace API 不支持或预览字体加载失败，降级为系统字体 |
| `diagram.limit` | 单页超过 2000 个元素或 XMind 主题超过 1500 个节点被截断 |
| `diagram.layout` | 节点缺少坐标信息，按网格自动布局；BPMN 缺少 BPMNDiagram 坐标信息时跳过绘制 |
| `diagram.edge` | 部分连线缺少有效端点被忽略 |
| `diagram.ellipse` | 椭圆按外接矩形近似绘制 |
| `diagram.render` | 图表渲染异常或画布超限 |
| `mesh.obj` | OBJ 顶点 / 面语句异常被跳过 |
| `mesh.stl` | STL 存在顶点数不足 3 的三角面，忽略尾部残留顶点 |
| `mesh.data` | 顶点 / 三角面超过上限被截断，或 buffer 的 data URI 无法解码 |
| `mesh.external` | glTF 引用外部资源（非 data URI / GLB 内嵌 BIN）被跳过 |
| `mesh.transform` | glTF 节点变换（平移 / 旋转 / 缩放 / 矩阵）被忽略，仅显示原始几何 |
| `mesh.mode` | glTF 存在非 `TRIANGLES`（mode 非 4）图元被跳过 |
| `mesh.primitive` | glTF 图元缺少 POSITION 属性被跳过，或索引 / 顶点数量不是 3 的倍数忽略尾部 |
| `mesh.accessor` | glTF accessor / bufferView 解析异常被跳过 |
| `mesh.index` | glTF 索引数据异常或越界被跳过 |
| `mesh.webgl` | WebGL 不可用、无法创建上下文或顶点数超过上限，降级为占位提示 |
| `dicom.transfer` | 传输语法不在支持范围内（如 JPEG 2000 / JPEG Lossless / JPEG-LS / HTJ2K / MPEG），仅展示元数据 |
| `dicom.pixel` | 缺少像素数据、缺少尺寸信息、位深非 8/16、像素数据长度不足、RLE 解码失败或封装片段无法还原帧结构 |
| `dicom.limit` | 标签超过 300 条、帧数超过 256、图像尺寸或像素数据体积超限被截断 |
| `dicom.corrupt` | 数据元素长度越界或结构异常，截断解析保留可读部分 |
| `dicom.render` | 主线程渲染失败（JPEG 解码失败、画布创建失败或像素格式不支持） |
| `visio.theme` | 主题配色解析失败，已使用默认配色 |
| `visio.master` | 母版定义或母版内容缺失 / 解析失败 |
| `visio.geometry` | 几何行类型未支持或损坏时按折线 / 直线回退（未知行） |
| `visio.image` | 嵌入图片缺失、类型不支持或解码失败被跳过 |
| `visio.ole` | OLE 嵌入对象缺少可渲染的预览图 |
| `visio.page` | 页面部件缺失或解析失败被跳过 |
| `visio.render` | 主线程页面渲染失败，显示空白页 |
| `cad.dropped` | CAD 中暂不支持的实体 / 对象类型被跳过（汇总提示） |
| `cad.truncated` | CAD 图元或文字数量超过上限被截断 |
| `cad.empty` | CAD 图纸中没有可显示的二维图元（含不支持版本或加密的 DWG） |
| `cad.unsupported_version` | DWG 版本低于 R13 或高于 R2018 且按 R2018 兼容解析失败，仅返回空文档提示 |
| `cad.compat_version` | DWG 标记为高于 R2018 的未知版本，已按 R2018（AC1032）规则兼容解析 |
| `cad.encrypted` | DWG 文件已加密，暂不支持预览 |
