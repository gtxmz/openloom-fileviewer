# OpenLoom FileViewer

浏览器端多格式文件**只读预览**库：支持 Office 文档（xlsx / xlsb / xls / csv / pptx / ppt / docx / doc / rtf 及其宏/模板/放映变体）、OpenDocument（odt / ods / odp）、PDF / PDF 兼容 AI、OFD / XPS / EPUB、常见图片格式（含 PSD / TGA）、常见压缩包、邮件（eml）、笔记本（ipynb）、音视频、SQLite 数据库、可执行与字节码头信息、字体、图表/流程图与思维导图（含 BPMN）、3D 模型（obj / stl / gltf / glb）、DICOM 医疗影像（dcm / dicom）、Visio 绘图文档（vsdx / vsdm / vssx / vssm / vstx / vstm，旧版 vsd 仅识别并提示另存）、CAD 图纸（dxf / dwg，DWG 支持 R13–R2018，更高未知版本按 R2018 兼容尝试，加密文件仅识别并提示），以及文本/配置/源码/日志文件的识别、高亮与预览，采用一个主库 + 若干格式插件的架构。解析在 Web Worker 中完成，渲染在主线程，支持主流现代浏览器。

在线文档：<https://fileviewer.open-loom.com/>

在线预览：<https://fileviewer.open-loom.com/preview/>

- 许可证：Apache-2.0
- **依赖极少、核心全自研**：运行时依赖仅 2 个解压库——[`fflate`](https://github.com/101arrowz/fflate)（ZIP/GZIP 解压；图表与字体插件的压缩内容解压）与 [`node-unrar-js`](https://github.com/YuJianrong/node-unrar.js)（RAR 解压，仅压缩包插件使用，内联编译自官方 unRAR 6.1.7 的 WASM；7z 解码内核同为内联 WASM，取自公有领域 LZMA SDK 26.06 的只读解压子集，未压缩约 26.5 KB，未引入 7z npm 包）；未引入 pdf.js、SheetJS、JSZip、mammoth、sql.js 等第三方解析库。CFB（OLE2）读取、XML 解析、TAR 解析、7z 容器解析、PDF、Office（xlsx / xlsb / xls / pptx / ppt / docx / doc / rtf）、OFD / XPS / EPUB、Visio VSDX、CAD（DXF / DWG R13–R2018）、DICOM、SQLite、TIFF / EMF / WMF / PICT、PSD / TGA、字体、图表 / BPMN / 思维导图、3D 模型等解析器，以及排版、分页与各格式渲染器全部自研（PNG / JPEG / GIF / BMP / WebP / SVG / AVIF 等常见图片与音视频使用浏览器原生解码 / 播放）
- **性能优势**：解析在 Web Worker 中完成、渲染在主线程，不阻塞页面；按格式动态导入插件包与对应 Worker；表格虚拟滚动并复用单元格节点，文本超过 2000 行或 20 万字符启用虚拟滚动（行偏移用 `Uint32Array` 紧凑存储），多页文档统一连续滚动并按视口按需创建 DOM / Canvas（空闲时按「前 2 后 1」预渲染相邻页）；CAD 采用单画布 WebGL 绘制，视口裁剪 + 按颜色 / 线宽 / 虚线合批；EMF / WMF 大位图直接传递原始字节、PPT 位图经 `createImageBitmap` 异步解码并在超限时降采样；解析前先做魔数与限额校验，超大或异常文件快速失败；core 直接打开大文件容器文档可自动启用稀疏模式（见下条）
- **大文件按需区间读取（稀疏模式）**：core 直接打开超过 10MB 的 GET URL 或本地 File / Blob 的 ZIP 容器文档时，先读取 64KB 头部、ZIP 中央目录与 XML 元数据，图片 / 音视频等大媒体条目延迟到渲染时再按需拉取，不必等整包下载即可开始解析与渲染；本地大文件通过 Blob 分片读取，无需后端配合；远端接口只需支持标准 HTTP Range（`206` + `Content-Range` + 强 `ETag`），Spring Boot / Solon 后端示例见下文「[大文件按需区间读取（稀疏模式）](#大文件按需区间读取稀疏模式)」
- 设计目标：只渲染不编辑；首屏快、大文件不卡顿；未覆盖/损坏元素占位并通过 `warn` 事件可观测
- 加载与翻页：打开文件从读取数据开始显示旋转加载遮罩直至渲染完成（core `loading: false` 可关闭）；分页渲染时按需显示页面级加载提示；多页文档（Word / PDF / PPT / OFD / XPS / ODP / 多页图表）统一采用连续滚动视图，纵向原生滚动翻页；PDF / Word / PPT / OFD / XPS 工具栏支持输入页码跳转到指定页
- Word 页间空白：鼠标移到两页之间双击（或聚焦间隙条后按 Enter / 空格）可隐藏 / 显示页面上下页边距空白，隐藏时每页只保留正文区并以 4px 细线分隔、随缩放同步裁剪；间隙处光标为上下相向双箭头（Word 隐藏空白光标样式）
- 移动端工具栏：窄屏 / 触控设备默认隐藏各预览工具栏以扩大内容区，多页文件在预览区左下角显示半透明页码角标（1 / 3 形式）；需要工具栏时传 core 选项 `mobileToolbar: true` 或给 `<openloom-fileviewer>` 加 `mobile-toolbar` 属性即可恢复显示（工具栏内页码同步可见，角标随之隐藏）
- 隐藏页控制：PPTX / PPT / ODP 默认显示全部页面（含文档中设置为隐藏的页面）；传 core 选项 `hideHiddenPages: true`（`open()` 选项可单次覆盖）或给 `<openloom-fileviewer>` 加 `hide-hidden-pages` 属性后，仅显示未设置为隐藏的页面（页数、页码、下拉与滚动定位同步按过滤后的页面计算，全部隐藏时显示空态提示）；隐藏页识别来源：pptx `p:sld show="0"`、ppt Slide 容器内 `SSSlideInfoAtom` 隐藏位、odp drawing-page 样式 `presentation:visibility="hidden"`；playground 顶栏提供「仅显示未隐藏页面」开关（默认关闭）
- 默认缩放：PDF / PPT / Word / 图片按视口与内容动态决定初始缩放——移动端默认适应窗口；PC 端内容在 100% 下宽或高超过渲染区域对应尺寸的 1.5 倍时默认适应窗口，否则保持 100%，用户手动调整后不再自动覆盖
- PC 端 Ctrl+滚轮缩放：PDF / Word / PPT / OFD / XPS / 图表 / 图片与图片灯箱按住 Ctrl 滚动鼠标滚轮时缩放预览内容并阻止浏览器整页缩放，每次滚动按 10 个百分点步进（如 80% → 90%），以光标位置为锚点；未按 Ctrl 时保留原有滚动或缩放行为；CAD 图纸直接响应滚轮，按 50% 等比步进缩放且不设缩放上限

## 格式支持

| 格式 | 插件包 | 状态 |
|---|---|---|
| xlsx / xlsm / xltx / xltm | `@open-loom.com/fileviewer-plugin-excel` | ✅ 已实现（工作簿模型 + 公式引擎求值 + 虚拟滚动表格渲染；图片支持 PNG/JPEG/GIF/BMP/WebP/SVG/TIFF/EMF/WMF/PICT，含 `mc:AlternateContent` 与 OLE 预览图；条件格式图标集为内联 SVG、标准 8×8 图案填充、3D 柱形/饼图/折线/面积图表；支持单元格选区（单击 / 拖动 / Shift / 合并区域，冻结窗格下按边界拆块）、TSV / HTML / PNG 多格式复制（逐级降级）与列宽行高调整（表头边界拖拽实时调整、Esc 取消、右键批量设置）；宏与模板变体在含宏/模板时仅影响保存能力，预览同 xlsx） |
| xls（BIFF8 / BIFF5） | `@open-loom.com/fileviewer-plugin-excel` | ✅ 已实现（公式求值、共享公式、条件格式、数据验证、批注、图片与 OLE 预览（BLIP 类型精确映射，含 EMF/WMF/PICT/DIB/TIFF）、图表） |
| xlsb | `@open-loom.com/fileviewer-plugin-excel` | ✅ 已实现（自研 BIFF12 二进制记录流解析：共享字符串与富文本、样式（数字格式/字体/纯色与图案/渐变填充/边框/对齐）、公式（普通/共享/数组、ptg 解码、跨表与外部表引用、定义名称、1904 日期系统，共用公式引擎求值）、布局（行高列宽/隐藏行列/冻结窗格/合并单元格）、条件格式（8 种比较/表达式/文本/空值/错误/时间段/均值/重复唯一/前 N/色阶/数据条/图标集）与差分样式、数据验证（列表/区间/操作符/提示与错误）、批注；不解析内嵌图片/图表/OLE 绘图、不解密加密文件） |
| csv | `@open-loom.com/fileviewer-plugin-excel` | ✅ 已实现（自动识别逗号 / 制表符 / 分号 / 竖线分隔符，RFC 4180 引号字段与字段内换行，UTF-8 BOM / UTF-16 / GBK 解码，数值识别保留原文，单趟解析仅物化前 200000 行，接入虚拟滚动表格渲染器并复用单元格节点） |
| pptx / pptm / potm / potx / ppsx | `@open-loom.com/fileviewer-plugin-ppt` | ✅ 已实现（画布渲染，连续滚动多页、缩放，文本/全量几何与渐变/图片/表格/组合变换；竖排文本 vert/vert270、形状与文字外阴影/内阴影/光晕、12 个动作按钮精确路径；图表与 SmartArt 真实绘制；OLE 预览图、视频/音频 poster 静态封面与图标；识别隐藏页 `p:sld show="0"`，支持 `hideHiddenPages` 过滤） |
| ppt（PowerPoint 97 二进制） / pps | `@open-loom.com/fileviewer-plugin-ppt` | ✅ 已实现（记录流、文字样式与母版继承、预设几何/渐变/虚线、组合变换、文本阴影与浮雕 2D 近似、BSE 图片映射（EMF/WMF/PICT/DIB/TIFF/OLE 预览）；识别 `SSSlideInfoAtom` 隐藏页标记，支持 `hideHiddenPages` 过滤） |
| docx / docm / dotx / dotm | `@open-loom.com/fileviewer-plugin-word` | ✅ 已实现（样式继承/列表/表格合并与逐格边框/两端对齐拉伸/图片与浮动绕排/文本框/多节与分栏/页眉页脚/脚注尾注/图表与 SmartArt，分页 DOM 渲染（支持双击页间间隙隐藏 / 显示页边距空白；已填充页面灰度抗锯齿消除 Windows ClearType 文字边缘彩边）；修订最终视图（过滤 `w:del` 与已删除表格行、合并被删除段落标记的段落）、段落四边框、表格单元格上下边距、`docGrid` 文档网格对齐与单元格内锚定浮动图片 / 文本框；EMF/WMF/TIFF/SVG 图片与 `w:object`/drawing OLE 预览图） |
| doc（Word 97 二进制） | `@open-loom.com/fileviewer-plugin-word` | ✅ 已实现（样式与字体表/9 级列表/合并与逐格边框表格/段落四边框与底纹/两端对齐拉伸/图片与 OLE 预览/脚注尾注/页眉页脚/多节与分栏，分页 DOM 渲染（支持双击页间间隙隐藏 / 显示页边距空白）；PICF 支持 PNG/JPEG/GIF/BMP/TIFF/EMF/WMF） |
| rtf | `@open-loom.com/fileviewer-plugin-word` | ✅ 已实现（字体表 / 颜色表 / 段落格式与页面设置 / 字符格式与 Unicode 转义 / 基础表格，按 ansicpg 与 `\'hh` 字节解码；内嵌图片与对象跳过并告警，复用分页 DOM 渲染器并支持双击页间间隙隐藏 / 显示页边距空白） |
| pdf / ai | `@open-loom.com/fileviewer-plugin-pdf` | ✅ 已实现（自研 PDF 解析器 + Canvas 渲染器：交叉引用修复、对象流、内容流指令、矢量路径与填充描边、裁剪、轴向/径向渐变、图像 XObject / SMask / 内联图像、表单 XObject、字体与 ToUnicode 文本；连续滚动多页 / 缩放，旋转页面与透明混合；`.ai` 仅支持 PDF 兼容格式，老版非 PDF 兼容 AI 会报解析失败） |
| png / jpg / gif / bmp / webp / svg / ico / cur / tiff / emf / wmf / pict / avif / psd / tga | `@open-loom.com/fileviewer-plugin-image` | ✅ 已实现（PNG/JPEG/GIF/BMP/WebP/SVG/ICO/CUR/AVIF 经浏览器原生解码，TIFF 由 core 解码，EMF/WMF/PICT 由 core 图元引擎光栅化；PSD / TGA 由插件自带解码器解码，PSD 支持 8/16 位 RGB / 灰度 / CMYK 合成图（未压缩、PackBits 与 ZIP 含/不含预测压缩），TGA 支持未压缩与 RLE 的真彩 / 灰度 / 颜色表；缩放预设、旋转 90°、键盘 +/-/0/1/R 与双击切换） |
| zip / rar / tar / gz / tgz / 7z | `@open-loom.com/fileviewer-plugin-archive` | ✅ 已实现（左侧目录树 + 右侧预览区，目录树按文件类别显示图标；点击包内文件按需解压并交给宿主匹配插件渲染；未知类型的文本内容自动回退文本预览，其余不支持的文件显示“不支持预览”；ZIP/TAR/TGZ/GZ 与 7z 容器自研解析，RAR 经 node-unrar-js 内联 unRAR WASM 解压，7z 经自研裁剪 WASM 解码内核解压（支持 Copy / LZMA / LZMA2 / PPMd / Deflate / Delta / BCJ 系列 / BCJ2、EncodedHeader、固实归档切片缓存与中文文件名；加密头 / 加密条目、BZip2 等未知编码器与分卷 `.7z.001` 不支持）；RAR 与 7z 条目抽取在专用解压 Worker 中执行，无 Worker 环境回退主线程） |
| 文本 / 配置 / 源码 / 日志 | core 内置 `textPlugin` | ✅ 已实现（按内容嗅探判定文本与编码，支持 INI/JSON/SQL/日志与常见编程语言后缀及内容识别高亮；Markdown 默认渲染并可一键切换原文；JSON 自动美化后展示；日志 WARN / ERROR 不同颜色整行高亮并继承续行/堆栈级别；超大文本按限额截断 + 虚拟滚动） |
| eml | `@open-loom.com/fileviewer-plugin-email` | ✅ 已实现（MIME 解析、主题/收发件人/时间展示、纯文本与 HTML 正文（禁用脚本与外链，内嵌 cid 图片 ≤2MB 转 data URL）、附件列表（单件 >20MB 或合计 >50MB 丢弃数据并告警）、RFC 2047 编码词解码） |
| ipynb | `@open-loom.com/fileviewer-plugin-notebook` | ✅ 已实现（单元格 Markdown / 代码 / 原始内容渲染、按文档语言高亮（最多 5000 行）、stream / text / error / image 输出（text/html 降级纯文本）、单 cell 与总输出 20MB 限额） |
| mp3 / wav / ogg / oga / opus / flac / m4a / aac / weba / mp4 / m4v / webm / mov / ogv | `@open-loom.com/fileviewer-plugin-media` | ✅ 已实现（浏览器原生 `<audio>` / `<video>` 播放器，不自动播放，隐藏下载按钮（`controlslist="nodownload"`）；编码是否可播放取决于浏览器原生支持，失败告警 `media.decode` 并显示可读提示） |
| ofd | `@open-loom.com/fileviewer-plugin-ofd` | ✅ 已实现（自研 OFD 解析与 Canvas 渲染：页面/文本/矢量路径/图片，按文档物理尺寸自适应 mm/pt/px 坐标单位，兼容 WPS 等生成器的页级 PhysicalBox、DrawParam 默认填充描边、TextCode 直接文本与 UTF-16BE 十六进制、文本 Boundary 页面坐标与图片整页 Boundary + CTM 写法；连续滚动多页、缩放与 Ctrl+滚轮；CTM 近似平移缩放并告警，不支持模板页/嵌入字体/渐变/裁剪） |
| xps / oxps | `@open-loom.com/fileviewer-plugin-xps` | ✅ 已实现（自研 XPS / OpenXPS 解析与 Canvas 渲染：WPF 路径 mini-language、MatrixTransform、文本按系统字体近似；连续滚动多页、缩放 30%–400%；忽略图像与复杂变换并告警） |
| sqlite / sqlite3 / db / s3db | `@open-loom.com/fileviewer-plugin-sqlite` | ✅ 已实现（纯 JS 只读解析：表列表与数据浏览，UTF-8 / UTF-16 文本、溢出页、INTEGER PRIMARY KEY 补值；每页 500 行分页浏览、每表最多读取 5000 行、单元格超 2000 字符截断；不支持视图/索引/触发器，WITHOUT ROWID 表跳过并告警） |
| odt / ods / odp | `@open-loom.com/fileviewer-plugin-odf` | ✅ 已实现（自研解析 content.xml / meta.xml：文字文档纸质排版、电子表格网格、演示文稿幻灯片卡片；按 mimetype 识别，缺失时按扩展名推断并告警；ODP 识别 drawing-page 样式 `presentation:visibility="hidden"` 隐藏页，支持 `hideHiddenPages` 过滤） |
| epub | `@open-loom.com/fileviewer-plugin-epub` | ✅ 已实现（ZIP / OPF 解析、白名单章节 XHTML 排版与内嵌图片（单张 5MB / 总量 30MB）、章节导航与纸面阅读视图） |
| exe / dll / so / dylib / wasm / class / sys / ocx / node | `@open-loom.com/fileviewer-plugin-binary` | ✅ 已实现（仅文件头与元信息只读查看，不执行：PE（COFF/可选头、节表最多 20 个、导入 DLL 最多 50 个）、ELF、Mach-O、WebAssembly 段、Java Class 版本与类名；未知魔数按扩展名回退为 unknown 文档） |
| ttf / otf / woff | `@open-loom.com/fileviewer-plugin-font` | ✅ 已实现（解析 name / head / maxp / OS/2 / cmap（format 4 / 12，最多 5000 码点），展示元数据、预览文本与前 256 字符表；FontFace 加载失败降级系统字体并告警） |
| drawio / dio / xmind / excalidraw / bpmn | `@open-loom.com/fileviewer-plugin-diagram` | ✅ 已实现（drawio 含压缩与 base64、xmind（content.json / content.xml）、excalidraw 与 BPMN 2.0 解析 + Canvas 绘制，连续滚动多页与缩放；BPMN 基于 BPMNDI 坐标绘制池/泳道、事件/任务/网关/子流程/注释/数据对象/分组与连线，无 DI 坐标时告警跳过；单页 2000 元素截断，椭圆矩形近似并告警） |
| obj / stl / gltf / glb | `@open-loom.com/fileviewer-plugin-mesh` | ✅ 已实现（OBJ / 二进制与 ASCII STL / glTF（data URI）/ GLB 几何解析 + WebGL1 交互渲染：拖拽旋转、缩放、双击复位；不支持外链缓冲与节点变换并告警，顶点超 65535 无 32 位索引扩展时降级提示） |
| dcm / dicom | `@open-loom.com/fileviewer-plugin-dicom` | ✅ 已实现（DICOM 标签元数据与像素只读预览：Explicit/Implicit VR LE/BE、Deflated 解压、RLE Lossless 与封装 JPEG Baseline 8 位像素，Canvas 灰度/彩色渲染、帧切换与窗宽窗位调节；JPEG 2000 等未支持传输语法仅保留元数据并经 `dicom.transfer` 告警，最多 256 帧） |
| vsdx / vsdm / vssx / vssm / vstx / vstm（旧版 vsd / vss / vst 仅识别并提示另存） | `@open-loom.com/fileviewer-plugin-visio` | ✅ 已实现（自研 VSDX 解析与 Canvas 渲染：ShapeSheet 公式求值与样式表继承、母版/实例继承与缩放、几何节全部行类型（直线/弧线/椭圆/椭圆弧/贝塞尔/Polyline/NURBS 求值/样条）、1D 连接线与 Connects glue、富文本排版与文本块背景色、主题色、渐变/虚线/箭头样式/阴影、嵌入图片（含 EMF/WMF/PICT/TIFF/BMP）与 OLE 预览图提取、背景页与图层可见性；连接线保留标准 1D 变换并按 Connections.Xn 解算粘附点、子形状按实例 XML 顺序层叠，按 windows.xml / pages.xml 保存的活动页、缩放与视口中心定位初始视图；旧版二进制 .vsd 族仅识别并提示另存为 .vsdx） |
| dxf / dwg | `@open-loom.com/fileviewer-plugin-cad` | ✅ 已实现（自研 CAD 只读解析 + 单画布 WebGL 渲染并带 Canvas2D 回退：DXF 文本组码解析含图层/线型/块与 INSERT 展开、常见二维实体（LINE / LWPOLYLINE / POLYLINE（含 3D 多边形网格与多面网格）/ CIRCLE / ARC / ELLIPSE / SPLINE / TEXT / MTEXT / INSERT / DIMENSION / HATCH / SOLID / TRACE / 3DFACE / LEADER / MLINE 等）、编码回退与 `\U+XXXX` 转义；DWG 支持 R13–R2018（AC1012 / AC1014 / AC1015 / AC1018 / AC1021 / AC1024 / AC1027 / AC1032）文件头、AC18 / AC21 容器解压、类节、句柄页、位流对象与公共实体数据、字符串流、图层/线型/块表及常用二维实体（含 HATCH / DIMENSION / POLYLINE_MESH 多边形网格 / POLYLINE_PFACE 多面网格 / LEADER / MLINE 与 MLINESTYLE 样式），按 VPORT 视图扭转角旋转图形与文字还原图纸方向；支持缩放工具栏（适应窗口 / 50%–800% 预设）、滚轮 50% 等比步进且无缩放上限、拖动平移、双指捏合、视口裁剪与按颜色/线宽/虚线合批绘制、图层颜色/线宽/虚线/可见性；图元上限 500000；更高未知版本按 R2018 兼容尝试，失败或加密的 DWG 返回空文档并提示） |

图片格式统一支持 PNG / JPEG / GIF / BMP / WebP / SVG / TIFF（core 内置基线解码）、EMF / WMF（core 内置 MS-EMF / MS-WMF 解析与 Canvas 光栅化，含路径/区域/渐变/位图记录，未识别记录跳过并经 `metafile.record` 告警一次）与 PICT（core 内置 QuickDraw v1/v2 解析与 Canvas 光栅化，未识别 opcode 安全停止并经 `pict.opcode` 告警一次）；独立图片文件预览（`plugin-image`）额外支持 ICO / CUR / AVIF 与插件内解码的 PSD / TGA；Office 内嵌图片与独立图片文件预览共用 core 的这套解码与光栅化能力。

压缩包插件按条目按需解压（不整包解开），包内文件由宿主预览服务按格式匹配已加载或懒加载的插件渲染（如压缩包内的图片、PDF、Office 文档）；未被任何插件认领但内容判定为文本的条目（如 ini / json / sql / log 与源码文件）自动回退到文本预览渲染；其余无法识别的类型、加密条目显示“不支持预览”。TAR/TGZ 支持 ustar 前缀、GNU longname 与 PAX path 长路径；未标记 UTF-8 的旧 ZIP 文件名按 GBK 回退解码。7z 支持范围与不支持项见下文「文本预览与 7z 说明」，RAR 与 7z 条目抽取均在专用解压 Worker 中执行（无 Worker 环境回退主线程）。分卷 RAR、加密 RAR（头部或条目加密）、ZIP64 与加密 ZIP 条目暂不支持。

### 文本预览与 7z 说明

- **文本预览**：core 内置 `textPlugin`（element 与 playground 已注册，可直接打开文本文件），压缩包等内嵌预览遇到未匹配插件的内容时也会自动回退到它。
  - **内容识别与编码**：先检查文件头魔数（PNG / JPEG / GIF / ZIP / RAR / GZIP / 7z / XZ / OLE2 / ELF / PDF / SQLite / 音频视频等）排除二进制，再检查 BOM / UTF-16、前 1KB 是否含 NUL 或异常控制字节，随后严格 UTF-8 → GBK 回退解码；空文件按 UTF-8 文本处理。确认不是文本时仍抛 `UNSUPPORTED_FORMAT`。
  - **语言与高亮**：按特殊文件名（Dockerfile / Makefile / CMakeLists.txt / `.gitignore` / `.dockerignore` / `.env*` / `.bashrc` 等）、suffix（ini / cfg / conf / properties / toml、json / jsonc / json5、sql、log、txt / tsv 等纯文本，以及 JS / TS / JSX / TSX（JSX 标签、属性与嵌套表达式按标记高亮，支持跨行标签属性续行）/ Java / Kotlin / Groovy / Python / Go / Rust / C / C++ / C# / PHP / Ruby / Shell（命令名、子命令、选项、路径、变量、管道重定向与注释）/ PowerShell / Batch / VB / Swift / Dart / Scala / Lua / R / Perl / CMake / Terraform (HCL) / Protobuf / GraphQL / Nix / Zig / Solidity / Assembly / CSS / HTML / XML / Vue（SFC 按 template / script / style 块分别高亮） / YAML / Markdown 等）识别语言，未知后缀按内容嗅探（shebang、XML/HTML、JSON、日志、INI）；`txt` 等纯文本后缀仍会对明确的 JSON / 日志 / 标记内容做识别。高亮按行分词，所有内容仅以文本节点写入 DOM，不解析 HTML。
  - **JSON 美化**：合法的 JSON（含 `.json` / `.jsonc` / `.json5` 等）以 2 空格缩进美化后高亮展示，工具栏标注“已美化”；截断、超过 4MB 或解析失败时保留原文并触发 `text.json` 告警，非法 JSON 显示降级横幅。
  - **日志分级高亮**：参考 openloom 日志格式（头行 `LEVEL  YYYY-MM-DD HH:mm:ss.SSS #pid ...`，消息在下一行，ERROR 后接异常堆栈续行）并兼容 `[时间戳] [LEVEL]`、`时间戳 LEVEL`、行首 `LEVEL:` / `LEVEL ` 等常见格式；WARN 行橙色、ERROR 行红色，整行底色 + 左边框 + 级别词多重区分，消息续行与异常堆栈继承最近一条日志头的级别。
  - **大文本渲染算法**：解析阶段按 `Limits.maxTextBytes`（默认 16MB，可调整）截断，UTF-16 保持偶数字节并尽量对齐行尾，触发 `text.truncated` 告警并在工具栏显示“已截断”与实际/总大小；行偏移用 `Uint32Array`、日志行级别用 `Uint8Array` 紧凑存储。行数超过 2000 或字符数超过 20 万时启用虚拟滚动，仅渲染可视区及上下 8 行缓冲，滚动经 rAF/setTimeout 节流并支持超长总高度压缩映射；单行超过 2000 字符时截断渲染并提示总字符数。
  - **Markdown 渲染与切换**：`.md` / `.markdown` / `.mdx` 默认以渲染视图展示（标题、段落与换行、粗体 / 斜体 / 粗斜体 / 删除线、行内代码、围栏代码块（语言标签复用按行高亮，右上角小复制图标按钮一键复制代码文本）、可嵌套引用、可嵌套有序 / 无序列表、任务列表（只读复选框）、分隔线、GFM 表格、安全链接与自动链接、图片占位）；工具栏提供“原文 / 渲染”图标按钮随时切回带行号与语法高亮的原文视图，两视图各自保留滚动位置，原文大文档仍走虚拟滚动。安全边界：原始 HTML 按文本显示不执行；链接仅允许 http / https / mailto 与相对地址（拦截 `javascript:` / `data:` / `vbscript:` 等协议），外部链接带 `target="_blank"` 与 `rel="noopener noreferrer"`；图片不自动加载、仅显示占位与安全地址链接；渲染视图超过 `MARKDOWN_RENDER_MAX_CHARS`（20 万字符）时截断并提示，切换原文可查看完整内容。
  - **作用范围**：core 顶层 `OpenLoomFileViewer.open` 对未注册格式仍按既有契约抛 `UNSUPPORTED_FORMAT`（不在 core 中隐式吞掉未知格式）；回退仅在宿主内嵌预览（压缩包内条目）与显式注册 `textPlugin` 的 element / playground 中生效。
- **7z 支持范围与实现**：TS 容器层自研解析 + 裁剪 WASM 解码内核（只读解压子集取自公有领域 LZMA SDK 26.06，内核未压缩约 26.5 KB，不引入第三方 7z npm 包）。支持签名头 CRC 校验、普通文件头与 EncodedHeader、固实与非固实归档切片缓存、UTF-16LE 中文文件名与隐式目录补齐；编码支持 Copy、LZMA、LZMA2、PPMd、Deflate、Delta、BCJ（x86 / PPC / IA64 / ARM / ARMT / SPARC）与 BCJ2 多流绑定。复用 `Limits` 的条目数、单条目、累计解压与压缩比限额；固实归档按目标条目所需的解码前缀校验解压上限（前缀超过 `maxZipTotalBytes` 时提示需解码至的大小，可调大限额以读取更靠后的条目）。不支持项：加密头抛 `ENCRYPTED` 并提示；加密条目在树中标记“加密”、点击提示不支持；BZip2 等未知编码器按 `UNSUPPORTED_FORMAT` 提示编码器名；分卷 `.7z.001` 不支持；首版不做 7z 稀疏容器（大文件按整包读取），仅只读预览、不提供解压导出。7z 与 RAR 条目抽取经专用解压 Worker 执行（整包 source 零拷贝移交、结果 transfer 回主线程，无 Worker 环境回退本地主线程抽取）。WASM 内核重建：`pnpm --filter @open-loom.com/fileviewer-plugin-archive build:wasm`（或 `node packages/plugin-archive/wasm/build-7z-wasm.mjs`，需 zig / clang / emcc）；测试夹具重建：`node packages/plugin-archive/wasm/gen-fixtures.mjs`（需 7zr 与 Python，安装 `py7zr`、`pyppmd`）；裁剪清单与许可见 `packages/plugin-archive/wasm/vendor/lzma-sdk/README.md`。

详细的元素级支持度与已知限制见 [docs/support-matrix.md](docs/support-matrix.md)。

## 包结构

| 包 | 说明 |
|---|---|
| `@open-loom.com/fileviewer-core` | 主库：输入源读取、格式嗅探、ZIP/CFB 解包、XML 解析、公式引擎、图表引擎（2D/3D）、图元文件引擎（EMF/WMF/PICT 解析与 Canvas 绘制，导出 `isPict` / `parsePict` / `renderPictToCanvas`）、位图解码（TIFF 基线 / BMP / DIB）、文本预览（内容嗅探、语言识别、语法高亮、Markdown 默认渲染与原文切换、JSON 美化、日志级别与虚拟滚动，内置 `textPlugin`）、Worker 调度、插件注册、单位/颜色/文本测量/Canvas/DOM 渲染原语 |
| `@open-loom.com/fileviewer-plugin-excel` | 表格插件：xlsx / xlsm / xltx / xltm / xlsb / xls / csv 解析 + 虚拟滚动表格渲染器 |
| `@open-loom.com/fileviewer-plugin-ppt` | 幻灯片插件：pptx / pptm / potm / potx / ppsx / ppt / pps 解析 + Canvas 渲染器 |
| `@open-loom.com/fileviewer-plugin-word` | 文字处理插件：docx / docm / dotx / dotm / doc / rtf 解析 + 排版引擎 + 分页 DOM 渲染器 |
| `@open-loom.com/fileviewer-plugin-pdf` | PDF 插件：PDF / PDF 兼容 AI 解析（交叉引用/对象流/过滤器/页面树/字体/图像/着色） + Canvas 分页渲染器 |
| `@open-loom.com/fileviewer-plugin-image` | 图片插件：独立图片文件（png/jpg/gif/bmp/webp/svg/ico/cur/tiff/emf/wmf/pict/avif/psd/tga）尺寸解析与预览渲染器 |
| `@open-loom.com/fileviewer-plugin-archive` | 压缩包插件：压缩包目录树解析（zip/rar/tar/gz/tgz/7z，7z 容器解析 + 自研裁剪 WASM 解码内核，RAR 与 7z 条目抽取经专用解压 Worker）与左侧目录树 + 右侧内嵌预览渲染器 |
| `@open-loom.com/fileviewer-plugin-email` | 邮件插件：EML 邮件解析（MIME / 正文 / 内嵌图片 / 附件）与只读渲染器 |
| `@open-loom.com/fileviewer-plugin-notebook` | 笔记本插件：IPYNB 笔记本解析（Markdown / 代码单元格 / 输出）与渲染器 |
| `@open-loom.com/fileviewer-plugin-media` | 媒体插件：音频与视频文件解析与浏览器原生播放器渲染 |
| `@open-loom.com/fileviewer-plugin-ofd` | OFD 插件：OFD 版式文档解析与 Canvas 分页渲染器 |
| `@open-loom.com/fileviewer-plugin-xps` | XPS 插件：XPS / OpenXPS 版式文档解析与 Canvas 分页渲染器 |
| `@open-loom.com/fileviewer-plugin-sqlite` | SQLite 插件：SQLite 数据库文件只读解析与表格浏览渲染器 |
| `@open-loom.com/fileviewer-plugin-odf` | OpenDocument 插件：odt / ods / odp 解析与文字/表格/幻灯片渲染器 |
| `@open-loom.com/fileviewer-plugin-epub` | 电子书插件：EPUB 解析与章节阅读渲染器 |
| `@open-loom.com/fileviewer-plugin-binary` | 二进制插件：可执行文件与字节码头信息只读解析与展示渲染器 |
| `@open-loom.com/fileviewer-plugin-font` | 字体插件：字体文件元数据与字符覆盖解析、预览渲染器 |
| `@open-loom.com/fileviewer-plugin-diagram` | 图表插件：drawio / xmind / excalidraw / bpmn 解析与 Canvas 渲染器 |
| `@open-loom.com/fileviewer-plugin-mesh` | 3D 模型插件：OBJ / STL / glTF / GLB 几何解析与 WebGL 交互渲染器 |
| `@open-loom.com/fileviewer-plugin-dicom` | 医疗影像插件：DICOM 标签元数据与像素解析 + Canvas 只读渲染器（帧切换、窗宽窗位、元数据面板） |
| `@open-loom.com/fileviewer-plugin-visio` | Visio 插件：VSDX 族绘图文档（ShapeSheet / 几何 / 母版 / 文本 / 图片）解析 + Canvas 多页渲染器，旧版 VSD 仅识别并提示另存 |
| `@open-loom.com/fileviewer-plugin-cad` | CAD 插件：DXF 文本与 DWG（R13–R2018，更高未知版本按 R2018 兼容尝试）二进制只读解析 + 单画布渲染器（WebGL 绘制并带 Canvas2D 回退、VPORT 扭转角还原图纸方向、滚轮 50% 等比缩放无上限、视口裁剪与样式合批），支持 POINT / RAY / XLINE / TOLERANCE / ATTRIB / MESH / HELIX / MULTILEADER / ACAD_TABLE 等常见二维实体；外部位图底图、ACIS 三维实体、OLE 对象、SHAPE 与无代理图形自定义实体等合理不支持范围跳过并提示 |
| `@open-loom.com/fileviewer-element` | 推荐入口：`<openloom-fileviewer>` Web Component，按格式懒加载对应插件包（文本预览使用 core 内置 `textPlugin`，无需额外插件包） |
| `@open-loom.com/fileviewer-full` | 聚合包：一次安装即含 `core`、`element` 与全部 21 个格式插件包；主入口注册 `<openloom-fileviewer>`（保持按格式懒加载），`/all` 子入口导出全部插件对象与 `ALL_PLUGINS` |

非发布目录：`playground/`（Vite 调试与演示站）、`scripts/`（打包、交付与样本生成脚本）、`test-utils/`（合成 zip/cfb 样本的测试辅助）、`docs/`。

## 使用方式

推荐使用 Web Component `<openloom-fileviewer>`：按扩展名或容器结构自动懒加载命中的插件包，无需手动挑选插件；需要完全编程式控制时可直接使用 core + 插件。

### 只安装一个包（聚合包 `@open-loom.com/fileviewer-full`）

不想逐个安装插件包时，安装聚合包即可一次带入 `core`、`element` 与全部 21 个格式插件包（`@open-loom.com/fileviewer-full` 依赖全部子包，本身是薄导出层）：

```ts
import "@open-loom.com/fileviewer-full"; // 导入即注册 <openloom-fileviewer>，元素用法与 element 完全相同
```

```ts
// 编程式全量插件：从 /all 子入口导入全部插件对象与 ALL_PLUGINS
import { ALL_PLUGINS, OpenLoomFileViewer } from "@open-loom.com/fileviewer-full/all";

const viewer = new OpenLoomFileViewer({ container: "#viewer", plugins: ALL_PLUGINS });
```

主入口不静态引入插件对象，Web Component 仍按格式懒加载命中的插件；只需部分格式时仍可按需安装 `@open-loom.com/fileviewer-element` + 对应插件包（见下节）。

### 推荐方式：按格式自动懒加载（Web Component `<openloom-fileviewer>`）

```ts
import "@open-loom.com/fileviewer-element"; // 导入即注册 <openloom-fileviewer> 自定义元素
```

```html
<!-- 高度由使用方 CSS 决定；按 src 扩展名或容器结构只加载命中的插件包 -->
<openloom-fileviewer src="./demo.docx" style="display: block; height: 600px"></openloom-fileviewer>
```

```ts
const el = document.querySelector("openloom-fileviewer")!;
// 也可以 JS 方式打开任意输入源（File / Blob / ArrayBuffer / URL / Request）；此时标签不要写 src，两者二选一
const result = await el.open(file, { name: "report.pptx" });
el.addEventListener("openloom-fileviewer-rendered", e => console.log(e.detail.timings));
el.addEventListener("openloom-fileviewer-warn", e => console.log(e.detail.code, e.detail.message));
el.addEventListener("openloom-fileviewer-error", e => console.log(e.detail.code, e.detail.message));
```

- 属性：`src`（设置/变更自动打开）、`name`（文件名提示）、`format`（显式格式提示）、`no-worker`（关闭 Worker 解析）、`mobile-toolbar`（移动端显示工具栏，默认隐藏；隐藏时多页文件在左下角显示页码）、`hide-hidden-pages`（隐藏演示文稿中的隐藏页，默认显示全部页面；切换属性会重建查看器，需要重新打开文件或重新设置 `src`）。
- 文件大小限制：通过 JS 属性 `el.limits = { maxInputBytes: ... }` 配置（不是 HTML 属性），未设置时使用 `DEFAULT_LIMITS.maxInputBytes` 默认值；详见下方「配置安全限额」。
- 懒加载：按扩展名或容器结构只动态导入命中的插件包——ZIP 条目（Office / ODF / EPUB / OFD / XPS）、CFB 流名、RAR / GZIP / TAR 魔数与 SQLite 魔数；其余插件不下载；文本扩展名与未知后缀的文本内容直接使用 core 内置 `textPlugin`，无需额外插件包；压缩包内被点击的文件也会按格式懒加载对应插件；插件包声明为可选 `peerDependencies`，用到哪个装哪个（完整插件包清单见上方「包结构」）。命中的插件包未安装或加载失败时不回退其他插件，`open()` 以 `UNSUPPORTED_FORMAT` 拒绝并触发 `openloom-fileviewer-error`，错误消息提示「未安装或无法加载 .xxx 格式的预览插件」。
- 自定义插件：`el.plugins = [myPlugin]`，或 `[{ formats: ["docx"], load: async () => myPlugin }]`（带格式声明的懒加载器优先于内置加载器），也支持无格式信息的加载函数作为兜底。
- 事件（`CustomEvent`，均冒泡）：`openloom-fileviewer-progress` / `openloom-fileviewer-warn` / `openloom-fileviewer-rendered` / `openloom-fileviewer-error`。
- 方法：`open(source, opts?)`、`destroy()`。

### 配置安全限额（文件大小限制）

默认输入文件大小上限由 `Limits.maxInputBytes` 控制（未设置时使用 `DEFAULT_LIMITS.maxInputBytes`，当前为 500MB），通过 `limits` 选项覆盖即可；只传需要修改的字段，其余限额保持默认，超过上限时抛出 `LIMIT_EXCEEDED`。所有安全限额（输入大小、ZIP 条目与解压大小、XML 深度、文本解码字节数、解析超时等）共用同一套 `Limits`。

Web Component 通过 JS 属性 `limits` 配置（需在打开前设置；修改后会重建底层查看器，需要重新调用 `open()`）：

```ts
const el = document.querySelector("openloom-fileviewer")!;
el.limits = { maxInputBytes: 500 * 1024 * 1024 };
await el.open(file, { name: "report.pdf" });
```

core 编程式通过构造参数 `limits` 配置：

```ts
import { OpenLoomFileViewer } from "@open-loom.com/fileviewer-core";
import { pdfPlugin } from "@open-loom.com/fileviewer-plugin-pdf";

const viewer = new OpenLoomFileViewer({
  container: "#viewer",
  plugins: [pdfPlugin],
  limits: {
    maxInputBytes: 500 * 1024 * 1024, // 主输入文件大小上限
    maxTextBytes: 32 * 1024 * 1024    // 文本预览解码字节上限（可选）
  }
});
```

- 未设置 `limits`，或某项传入非正数 / 非有限值时，自动使用 `DEFAULT_LIMITS` 中的默认值。
- 其他常用限额：`maxZipEntryBytes`（单个 ZIP 条目解压上限）、`maxZipTotalBytes`（ZIP 累计解压上限）、`maxXmlBytes`（单个 XML 文本上限）、`parseTimeoutMs`（单次解析超时毫秒数）。

### 直接使用 core + 插件（编程式）

```ts
import { OpenLoomFileViewer } from "@open-loom.com/fileviewer-core";
import { sheetPlugin } from "@open-loom.com/fileviewer-plugin-excel";

const viewer = new OpenLoomFileViewer({
  container: "#viewer", // 挂载容器：CSS 选择器或 HTMLElement，预览渲染在该元素内
  plugins: [sheetPlugin]
});

viewer.on("progress", p => {
  // p.phase: "read" | "parse" | "render"，p.ratio: 0..1
});
viewer.on("warn", w => {
  // 告警提示（资源缺失 / 损坏 / 限额）：{ code, message, detail? }
});

const result = await viewer.open(fileOrBlobOrUrlOrArrayBuffer, { name: "demo.xlsx" });
// result: { format, plugin, timings: { read, parse, render, total }, warnings }
```

- 输入源支持 `File | Blob | ArrayBuffer | ArrayBufferView | Request | string`（`string` 为 URL），支持传入 `AbortSignal` 取消。
- 安全限额：通过构造参数 `limits` 覆盖，如 `limits: { maxInputBytes: 500 * 1024 * 1024 }`；未设置时使用默认值（详见上方「配置安全限额」）。
- 移动端工具栏：默认在窄屏 / 触控设备隐藏各插件工具栏，多页文件（PDF / Word / PPT / OFD / XPS / ODF 演示文稿 / 多页图表）在预览区左下角显示页码角标；传入 `mobileToolbar: true` 恢复工具栏显示（element 对应 `mobile-toolbar` 属性）。
- 隐藏页设置：`hideHiddenPages`（默认 `false`，构造选项与 `open()` 选项均支持，单次 `open()` 选项优先；内嵌预览继承当前设置）。开启后 PPTX / PPT / ODP 仅显示未设置为隐藏的页面；其他格式无页面级隐藏语义，不受影响。
- 需要文本预览时把 core 导出的 `textPlugin` 加入 `plugins` 即可（未注册时，未命中任何插件的格式仍按既有契约抛 `UNSUPPORTED_FORMAT`）：`new OpenLoomFileViewer({ container, plugins: [textPlugin] })`。
- 每个插件提供 `dist/index.js` 与 `dist/worker.js` 两个入口：`createWorker()` 以 `new URL("./worker.js", import.meta.url)` 定位与 `index.js` 同目录的 `worker.js` 启动解析 Worker（源码直连调试时按 module worker 加载）；无 Worker 环境（如 jsdom/单测）或 Worker 加载失败时自动回退主线程解析。
- 错误码：`UNSUPPORTED_FORMAT` / `ENCRYPTED` / `CORRUPT` / `LIMIT_EXCEEDED` / `ABORTED` / `PARSE_FAILED`。

### 远程 URL / 接口作为输入源

`open()`、`el.open()` 与 `src` 属性都接受远程 URL 字符串，内部通过浏览器 `fetch` 读取（默认 `GET`、跟随重定向）。通过 `open(url, { request })` 可以传入与 `fetch` 一致的 `RequestInit`（`method`、`headers`、`credentials`、`body` 等），也可以直接传入标准 `Request` 对象。下面分别给出懒加载方式（`<openloom-fileviewer>`，元素本身即容器）与 core + 插件方式（以页面中的 `<div id="viewer"></div>` 为挂载容器）的写法。

#### 懒加载方式（`<openloom-fileviewer>`）

`src` 属性方式（只能表达 URL、固定 `GET`、挂载后自动打开）见上文「推荐方式：按格式自动懒加载（Web Component `<openloom-fileviewer>`）」。下面给出脚本方式 `el.open()` 的远程 URL / 接口用法。

使用 `el.open()` 时标签上**不要写 `src`**，两者**二选一**：标签写了 `src` 会在挂载时先按 `GET` 自动打开一次，随后被 `el.open()` 取消并覆盖，多出一次不必要的请求（同一元素最终只显示后打开的文件）。`el.open()` 用于自定义请求方式、请求头、凭据或请求体，以及打开本地 `File` / `Blob` / 标准 `Request`，选项与 core 的 `open()` 一致（`name` / `ext` / `request` / `signal`）。注意懒加载方式会先将文件整包读入内存再交给 core 渲染，不参与大文件稀疏模式。

```html
<!-- 标签上不要写 src，由 el.open() 决定请求方式与打开的文件 -->
<openloom-fileviewer style="display: block; height: 600px"></openloom-fileviewer>
```

```ts
import "@open-loom.com/fileviewer-full"; // 导入即注册 <openloom-fileviewer>，按格式懒加载插件

const viewer = document.querySelector("openloom-fileviewer")!;
const token = "your-access-token"; // 后端下发的鉴权令牌

// 默认 GET；接口地址无扩展名时，传入文件名或格式提示
await viewer.open("/api/attachment?id=123", { name: "report.pdf" });

// 自定义请求方式 / 请求头 / credentials / 请求体
await viewer.open("/api/attachment/123", {
  name: "report.pdf",
  request: {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ version: 1 })
  }
});

// 标准 Request 对象（请求配置都封装在 Request 上）
const request = new Request("/api/attachment/123", {
  method: "POST",
  headers: { Authorization: `Bearer ${token}` },
  credentials: "include",
  body: JSON.stringify({ version: 1 })
});
await viewer.open(request, { name: "report.pdf" });
```

#### Core + 插件方式（编程式）

需要自定义 `plugins`、`limits`、`rangeThresholdBytes` 等完整控制，或需要大文件稀疏读取时使用 core：

```ts
import { OpenLoomFileViewer } from "@open-loom.com/fileviewer-core";
import { pdfPlugin } from "@open-loom.com/fileviewer-plugin-pdf";

// 创建查看器：container 为挂载容器（CSS 选择器或 HTMLElement），plugins 按需传入
const viewer = new OpenLoomFileViewer({
  container: "#viewer",
  plugins: [pdfPlugin]
});
const token = "your-access-token"; // 后端下发的鉴权令牌

// 默认 GET
await viewer.open("/attachments/2026/report.pdf");
// 接口地址无扩展名时，传入文件名或格式提示
await viewer.open("/api/attachment?id=123", { name: "report.pdf" });

// 自定义请求方式 / 请求头 / credentials / 请求体
await viewer.open("/api/attachment/123", {
  name: "report.pdf",
  request: {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ version: 1 })
  }
});

// 标准 Request 对象（请求配置都封装在 Request 上）
const request = new Request("/api/attachment/123", {
  method: "POST",
  headers: { Authorization: `Bearer ${token}` },
  credentials: "include",
  body: JSON.stringify({ version: 1 })
});
await viewer.open(request, { name: "report.pdf" });
```

请求方式说明：

- `request` 选项仅对 URL 字符串输入生效，字段与 `fetch` 的 `RequestInit` 一致，常用于 `method`、`headers`、`credentials`、`body`；`src` 属性始终为 `GET`。
- `Request` 对象的 body 是一次性的（流），同一个 `Request` 实例需要重复打开时请先调用 `request.clone()`。
- `fetch` 非 2xx 响应抛出 `PARSE_FAILED`（消息含 `HTTP <status>`），无内置重试与 token 刷新。
- 大文件按需读取（稀疏模式）：core 编程式直接传入超过 10MB 的 GET URL 或 Blob/File 时，在 ZIP 容器且插件声明支持时启用 HTTP Range / Blob 分片按需读取（`<openloom-fileviewer>` 懒加载方式会先整包读取再交给 core，不参与稀疏模式）；完整流程、覆盖插件、配置方式与后端要求见下文「[大文件按需区间读取（稀疏模式）](#大文件按需区间读取稀疏模式)」。
- 默认输入上限 500MB（可通过 core 构造参数 `limits.maxInputBytes` 或 Web Component 的 `el.limits.maxInputBytes` 调整，未设置时使用默认值），超限抛出 `LIMIT_EXCEEDED`；配置示例见「配置安全限额」。
- 取消由 `opts.signal`、`request.signal` 与 `Request.signal` 合并控制（任一中止即取消）；重复调用 `open()` 也会取消进行中的请求（`ABORTED`）。

对接口与部署的要求：

- **跨域接口需支持 CORS**：浏览器需能读取响应（如返回 `Access-Control-Allow-Origin` 等响应头），否则 `fetch` 失败并报 `PARSE_FAILED`。同源接口不受影响；使用 `credentials: "include"` 时服务端还需返回 `Access-Control-Allow-Credentials` 且不能使用 `*` 源。
- **大文件按需读取建议支持 HTTP Range**：服务端响应 `Range: bytes=start-end` 时返回 `206 Partial Content`、`Content-Range: bytes start-end/total`，并建议返回强 `ETag` 以支持 `If-Range` 校验；跨域时需通过 `Access-Control-Expose-Headers` 暴露 `Content-Range`、`ETag`、`Accept-Ranges`、`Content-Length`，并允许 `Range`、`If-Range` 请求头（含 `OPTIONS` 预检）。服务端忽略 Range 返回 `200` 时自动降级为整包读取。完整要求与 Spring Boot / Solon 示例见下文「[大文件按需区间读取（稀疏模式）](#大文件按需区间读取稀疏模式)」。
- **不要求** `Content-Disposition` 或特定 `Content-Type`：格式识别依据文件内容（魔数）与文件名扩展名，不使用响应头。
- **文件名与扩展名**：默认取 URL 路径最后一段（去掉 `?` 与 `#` 后）作为文件名来推断扩展名；若接口 URL 没有扩展名，建议通过 `name`（或 `ext`）传入，Web Component 使用 `name` / `format` 属性。PDF 与图片可凭文件头识别，Office 格式建议始终提供文件名。
- **页面 CSP**：若启用严格 CSP，需允许请求目标源；独立图片渲染会创建 blob URL，需允许 `img-src blob:`。

如果接口需要业务级别的 token 刷新、签名重试或流式拼装，也可以由业务代码自行 `fetch` 后以 `Blob` / `File` / `ArrayBuffer` 传给查看器：

```ts
// 创建查看器：container 为挂载容器；预览 PDF 用 pdfPlugin，其他格式换对应插件
const viewer = new OpenLoomFileViewer({
  container: "#viewer",
  plugins: [pdfPlugin]
});
const token = "your-access-token"; // 后端下发的鉴权令牌

const res = await fetch("/api/attachment/123", {
  headers: { Authorization: `Bearer ${token}` }
});
if (!res.ok) throw new Error(`HTTP ${res.status}`);
const blob = await res.blob();

await viewer.open(blob, { name: fileName ?? "attachment.pdf" });
// 懒加载方式同理（标签不写 src）：await el.open(blob, { name: fileName ?? "attachment.pdf" })
```

## 大文件按需区间读取（稀疏模式）

面向几十 MB 甚至上百 MB 的容器文档（pptx / docx / xlsx / odp / odf / ofd / xps / epub / zip / 图表等），查看器不会等整包下载完成后再解析，而是只读取需要的字节：先拿 ZIP 中央目录与 XML 元数据，图片 / 音视频等大媒体条目延迟到渲染或交互时再按需拉取，实现「边下边解析、首屏更快、内存占用更低」。

### 工作方式

1. **触发条件**：通过 core 直接传入 GET URL 或本地 `File` / `Blob`（`<openloom-fileviewer>` 懒加载方式会先整包读取再交给 core，不参与稀疏模式），文件大小超过阈值 `rangeThresholdBytes`（默认 10MB，传 `0` 关闭），且文件是 ZIP 容器、命中声明了 `sparseContainers: ["zip"]` 的插件。
2. **探测**：首次请求携带 `Range: bytes=0-65535`（64KB），服务端返回 `206` 与 `Content-Range: bytes 0-65535/<total>`；拿到文件总大小后立即用 `limits.maxInputBytes`（默认 500MB）校验，超限直接抛 `LIMIT_EXCEEDED`，不会把整包下载下来。若服务端忽略 Range 返回 `200`，自动降级整包读取。
3. **只取索引与元数据**：依据 ZIP 尾部 EOCD 与中央目录建立稀疏索引，仅预取 XML / rels / 关系文件等元数据条目；相邻读取区间会合并（间隔 ≤ 64KB、单次 ≤ 2MB），同一源最多 6 个并发 Range 请求。
4. **媒体延迟加载**：图片、音视频、字体等媒体资源以及 ≥2MB 的非文本二进制条目不在解析阶段下载，渲染或交互时再按需 Range 拉取并缓存；压缩包插件只取条目索引（`sparsePrefetch: "none"`），点击包内文件时才读取对应条目。
5. **校验与降级**：每次响应都会校验 `Content-Range` 的总大小、起点与返回长度；服务端返回强 `ETag` 时后续请求附带 `If-Range: <etag>`，文件被替换（ETag 或长度变化）会报 `CORRUPT` 并提示重新打开。`Request` 对象、非 GET 请求（如 `POST`）、`data:` / `blob:` URL、非 ZIP 容器（CFB 的 ppt / doc / xls、PDF 等）或不支持 Range 的服务端，均自动降级整包读取。
6. **本地大文件同样受益**：`File` / `Blob` 超过阈值时通过 `Blob.slice` 分片按需读取，不把整包读入内存，无需任何后端配合。

当前支持稀疏模式的插件（均为 ZIP 容器）：`plugin-word`（docx 等）、`plugin-excel`（xlsx 等）、`plugin-ppt`（pptx 等）、`plugin-odf`、`plugin-ofd`、`plugin-xps`、`plugin-epub`、`plugin-archive`（zip / tar / tgz / gz；7z 首版整包读取，不参与稀疏模式）、`plugin-diagram`（含 zip 的图表）；CFB 容器与 PDF 等非容器格式暂按整包读取。

配置方式：

```ts
import { OpenLoomFileViewer } from "@open-loom.com/fileviewer-core";
import { wordPlugin } from "@open-loom.com/fileviewer-plugin-word";

// 全局阈值（默认 10MB；传 0 关闭稀疏模式）
const viewer = new OpenLoomFileViewer({
  container: "#viewer", // 挂载容器：CSS 选择器或 HTMLElement
  plugins: [wordPlugin],
  rangeThresholdBytes: 10 * 1024 * 1024
});

// 单次打开覆盖阈值（传 0 关闭这一次的稀疏模式）
await viewer.open("/api/files/report.docx", { name: "report.docx", rangeThresholdBytes: 0 });
```

稀疏模式仅在 core 编程式直接 `viewer.open()` 传入 URL 字符串（GET）或本地 `File` / `Blob` 时启用，阈值通过 core 构造参数 `rangeThresholdBytes` 或 `open()` 单次选项调整；`<openloom-fileviewer>` 懒加载方式会先将文件整包读入内存再交给 core 渲染，不参与稀疏模式（`rangeThresholdBytes` 不适用，仍受 `el.limits.maxInputBytes` 限制）。

### 对后端接口的要求

下载接口只需满足以下条件即可启用稀疏模式；不满足也能正常预览，只是自动退回整包下载。

- **支持单段 HTTP Range**：`GET` 请求携带 `Range: bytes=start-end` 时，返回 `206 Partial Content`，响应体精确为请求区间字节，并带 `Content-Range: bytes start-end/total`（`total` 必须是文件真实字节数，不能是 `*`，否则无法随机定位）与 `Content-Length`（区间长度）。
- **首次探测需满足 64KB 区间**：查看器第一次请求为 `Range: bytes=0-65535`；文件小于 64KB 时按实际大小返回 `0-(total-1)`；空文件返回 `416` 且 `Content-Range: bytes */0`；非法或越界区间同样返回 `416` + `Content-Range: bytes */<total>`。
- **返回强 ETag 并支持 If-Range（建议）**：`ETag` 不要带 `W/` 弱标记（可用 `"<长度十六进制>-<mtime 十六进制>"` 或内容版本号），并在 `If-Range` 与当前 ETag 不一致时忽略 `Range`、返回 `200` 整包；前端据此识别文件已变化并提示重新打开。
- **不要压缩二进制响应**：下载接口不要启用 `gzip` / `br` 等内容编码，否则 Range 字节偏移与 `Content-Length` 会失效；建议返回 `Cache-Control: no-transform`，避免代理或 CDN 二次压缩。Nginx / CDN 需透传 `Range` 与 `206`（静态文件默认支持）。
- **GET 幂等**：预览期间会发起多次 Range 请求（最多 6 个并发），同一 URL 应对应同一文件版本；`POST`、`Request` 对象与 `data:` / `blob:` URL 不会启用稀疏模式。
- **跨域 CORS**：除 `Access-Control-Allow-Origin` 外（使用 `credentials: "include"` 时需 `Access-Control-Allow-Credentials: true` 且源不能为 `*`），还需：
  - `Access-Control-Allow-Headers` 允许 `Range`、`If-Range` 及业务鉴权头（如 `Authorization`）；
  - `Access-Control-Expose-Headers` 暴露 `Content-Range, ETag, Accept-Ranges, Content-Length`，否则前端读不到总大小与 ETag；
  - `OPTIONS` 预检返回 `204`，允许 `GET` 方法并按 `Access-Control-Request-Headers` 回显允许的请求头。
- **鉴权与限额**：Range 请求复用 `open()` 传入的 `headers` / `credentials`，token 有效期应覆盖整个预览交互；总大小仍受 `limits.maxInputBytes`（默认 500MB）限制，ZIP 解压总量默认 512MB、解析超时默认 120s。

### Spring Boot 接口示例

```java
package com.example.file;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.List;

import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.core.io.support.ResourceRegion;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpRange;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/files")
public class FileRangeController {

    private final Path root = Paths.get("/data/attachments").toAbsolutePath().normalize();

    @GetMapping("/{name}")
    public ResponseEntity<?> open(
            @PathVariable String name,
            @RequestHeader(value = HttpHeaders.RANGE, required = false) String rangeHeader,
            @RequestHeader(value = HttpHeaders.IF_RANGE, required = false) String ifRange) throws IOException {

        Path file = root.resolve(name).normalize();
        if (!file.startsWith(root) || !Files.isRegularFile(file)) {
            return ResponseEntity.notFound().build();
        }

        long total = Files.size(file);
        // 强 ETag：文件替换或长度变化后必然变化（生产可改为内容哈希 / 文件版本号）
        String etag = "\"" + Long.toHexString(total) + "-"
                + Long.toHexString(Files.getLastModifiedTime(file).toMillis()) + "\"";

        HttpHeaders headers = new HttpHeaders();
        headers.setETag(etag);
        headers.set(HttpHeaders.ACCEPT_RANGES, "bytes");
        headers.setCacheControl("private, no-transform");
        headers.setContentType(MediaType.APPLICATION_OCTET_STREAM);

        // If-Range 与当前强 ETag 不一致：文件已变化，忽略 Range 返回 200 整包
        if (ifRange != null && !ifRange.equals(etag)) {
            rangeHeader = null;
        }

        Resource resource = new FileSystemResource(file);
        if (rangeHeader == null || rangeHeader.isBlank()) {
            return ResponseEntity.ok().headers(headers).body(resource);
        }

        List<HttpRange> ranges;
        try {
            ranges = HttpRange.parseRanges(rangeHeader);
        } catch (IllegalArgumentException ex) {
            ranges = List.of();
        }
        if (ranges.isEmpty()) {
            return rangeNotSatisfiable(headers, total);
        }

        HttpRange range = ranges.get(0); // 查看器只发单段 Range
        long start = range.getRangeStart(total);
        long end = range.getRangeEnd(total);
        if (start < 0 || start >= total || end < start) {
            return rangeNotSatisfiable(headers, total);
        }

        // Spring 的 ResourceRegionHttpMessageConverter 会自动写入 Content-Range 与 Content-Length
        ResourceRegion region = new ResourceRegion(resource, start, end - start + 1);
        return ResponseEntity.status(HttpStatus.PARTIAL_CONTENT).headers(headers).body(region);
    }

    private static ResponseEntity<?> rangeNotSatisfiable(HttpHeaders headers, long total) {
        return ResponseEntity.status(HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                .headers(headers)
                .header(HttpHeaders.CONTENT_RANGE, "bytes */" + total)
                .build();
    }
}
```

跨域时补充 CORS 配置（Spring Boot 2.4+ / 3.x）：

```java
import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.CorsRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

@Configuration
public class CorsConfig implements WebMvcConfigurer {
    @Override
    public void addCorsMappings(CorsRegistry registry) {
        registry.addMapping("/api/files/**")
                .allowedOriginPatterns("https://your-frontend.example.com") // 仅同源访问可省略整个配置
                .allowedMethods("GET", "HEAD", "OPTIONS")
                .allowedHeaders("Range", "If-Range", "Authorization", "Content-Type")
                .exposedHeaders("Content-Range", "ETag", "Accept-Ranges", "Content-Length")
                .allowCredentials(true);
    }
}
```

### Solon 接口示例（4.x）

```java
package com.example.file;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.annotation.Path;
import org.noear.solon.core.handle.Context;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardOpenOption;

@Controller
public class FileRangeController {

    private static final Path ROOT = Paths.get("/data/attachments").toAbsolutePath().normalize();

    @Mapping("/api/files/{name}")
    public void open(@Path("name") String name, Context ctx) throws IOException {
        // 跨域时回显 Origin；生产环境请改为校验白名单，带凭据时不能使用 *
        String origin = ctx.header("Origin");
        if (origin != null && !origin.isBlank()) {
            ctx.headerSet("Access-Control-Allow-Origin", origin);
            ctx.headerSet("Access-Control-Allow-Credentials", "true");
            ctx.headerAdd("Vary", "Origin");
            ctx.headerSet("Access-Control-Expose-Headers",
                    "Content-Range, Content-Length, Accept-Ranges, ETag");
        }
        if ("OPTIONS".equalsIgnoreCase(ctx.method())) {
            ctx.headerSet("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
            ctx.headerSet("Access-Control-Allow-Headers",
                    "Range, If-Range, Authorization, Content-Type");
            ctx.status(204);
            ctx.setHandled(true);
            return;
        }

        Path file = ROOT.resolve(name).normalize();
        if (!file.startsWith(ROOT) || !Files.isRegularFile(file)) {
            ctx.status(404);
            ctx.setHandled(true);
            return;
        }

        long total = Files.size(file);
        String etag = "\"" + Long.toHexString(total) + "-"
                + Long.toHexString(Files.getLastModifiedTime(file).toMillis()) + "\"";
        ctx.headerSet("Accept-Ranges", "bytes");
        ctx.headerSet("ETag", etag);
        ctx.headerSet("Cache-Control", "private, no-transform");
        ctx.contentType("application/octet-stream");

        boolean headOnly = "HEAD".equalsIgnoreCase(ctx.method());
        String rangeHeader = ctx.header("Range");
        String ifRange = ctx.header("If-Range");
        // 只有未带 If-Range 或 If-Range 与当前强 ETag 一致时才应用 Range
        boolean rangeAllowed = ifRange == null || ifRange.isBlank() || ifRange.equals(etag);

        if (rangeHeader != null && !rangeHeader.isBlank() && rangeAllowed) {
            long[] range = parseSingleRange(rangeHeader, total);
            if (range == null) {
                ctx.status(416);
                ctx.headerSet("Content-Range", "bytes */" + total);
                ctx.headerSet("Content-Length", "0");
                ctx.setHandled(true);
                return;
            }
            long start = range[0];
            long length = range[1] - start + 1;
            ctx.status(206);
            ctx.headerSet("Content-Range", "bytes " + start + "-" + range[1] + "/" + total);
            ctx.headerSet("Content-Length", String.valueOf(length));
            if (!headOnly) writeRange(file, start, length, ctx.outputStream());
            ctx.setHandled(true);
            return;
        }

        // 无 Range、If-Range 失配或非 GET/HEAD：整包返回
        ctx.status(200);
        ctx.headerSet("Content-Length", String.valueOf(total));
        if (!headOnly) writeRange(file, 0, total, ctx.outputStream());
        ctx.setHandled(true);
    }

    /** 仅解析单段 Range：bytes=start-end / bytes=start- / bytes=-suffix；非法或越界返回 null */
    private static long[] parseSingleRange(String header, long total) {
        String h = header.trim();
        if (!h.startsWith("bytes=")) return null;
        String spec = h.substring("bytes=".length());
        if (spec.indexOf(',') >= 0) return null; // 查看器只发单段
        int dash = spec.indexOf('-');
        if (dash < 0) return null;
        String left = spec.substring(0, dash).trim();
        String right = spec.substring(dash + 1).trim();
        try {
            long start;
            long end;
            if (left.isEmpty()) {
                long suffix = Long.parseLong(right);
                if (suffix <= 0) return null;
                start = Math.max(0, total - suffix);
                end = total - 1;
            } else {
                start = Long.parseLong(left);
                end = right.isEmpty() ? total - 1 : Math.min(Long.parseLong(right), total - 1);
            }
            if (start < 0 || start >= total || end < start) return null;
            return new long[]{start, end};
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static void writeRange(Path file, long start, long length, OutputStream out) throws IOException {
        if (length <= 0) return;
        try (FileChannel channel = FileChannel.open(file, StandardOpenOption.READ)) {
            long position = start;
            long remaining = length;
            ByteBuffer buffer = ByteBuffer.allocate(64 * 1024);
            while (remaining > 0) {
                buffer.clear();
                if (remaining < buffer.capacity()) buffer.limit((int) remaining);
                int read = channel.read(buffer, position);
                if (read <= 0) break;
                out.write(buffer.array(), 0, read);
                position += read;
                remaining -= read;
            }
            out.flush();
        }
    }
}
```

> 以上示例仅返回文件字节；业务系统可在此基础上接入鉴权与权限校验，并保持同一 URL 下的文件版本稳定（文件替换时 ETag 与长度变化，前端会提示重新打开）。

### 前端调用

后端支持 Range 后，用 core 直接打开 URL 即可自动启用稀疏模式，无需额外代码（`<openloom-fileviewer>` 懒加载方式会整包读取，不参与稀疏模式）：

```ts
import { OpenLoomFileViewer } from "@open-loom.com/fileviewer-core";
import { wordPlugin } from "@open-loom.com/fileviewer-plugin-word";

// container 为挂载容器（CSS 选择器或 HTMLElement）
const viewer = new OpenLoomFileViewer({ container: "#viewer", plugins: [wordPlugin] });
await viewer.open("/api/files/report.docx", { name: "report.docx" });
```

## 框架集成（Vue 3 / React）

推荐直接使用 `<openloom-fileviewer>`（`@open-loom.com/fileviewer-element`）：按格式自动懒加载对应插件包，接入最省事；需要完全编程式控制时再使用 core + 插件（见下方「进阶」）。

通用要点：

- 查看器需要一个有明确高度的容器（如 `height: 600px` 或 `height: 100%` 的父级），否则渲染区域为 0 不可见。
- 组件卸载时销毁实例：`<openloom-fileviewer>` 调用 `el.destroy()`，直接使用 core 时调用 `viewer.destroy()`；`open()` 重复调用会自动中止上一次未完成的操作，取消会产生 `ABORTED` 错误，示例中已忽略。
- 本库依赖浏览器 DOM 与 Worker，仅能在客户端运行：Next.js 在组件顶部加 `"use client"`，Nuxt 使用 `<ClientOnly>` / `*.client.vue` 或在 `onMounted` 中动态加载。
- 插件按需加载：推荐方式下 element 按格式动态导入命中的插件包，只需安装用到的插件包（如仅预览 PDF 与图片时安装 `plugin-pdf`、`plugin-image`）；直接使用 core 时则手动 `import` 所需插件。
- 聚合包：不想手动挑选插件包时安装 `@open-loom.com/fileviewer-full` 即可（自动带入 core、element 与全部 21 个插件包），导入主入口即注册 `<openloom-fileviewer>`，用法与 element 完全相同；编程式全量插件从 `@open-loom.com/fileviewer-full/all` 导入 `ALL_PLUGINS`。
- Worker 无需额外配置：插件包内的 `dist/worker.js` 与 `dist/index.js` 同目录，打包时保留插件包完整 `dist` 即可；Worker 创建或加载失败会自动回退主线程解析，也可显式传 `useWorker: false`（core）或加 `no-worker` 属性（element）强制主线程解析。

### 推荐方式：按格式自动懒加载（`@open-loom.com/fileviewer-element`）

`<openloom-fileviewer>` 按 `src` 扩展名或 ZIP/CFB 容器结构只动态导入命中的插件包，无需手动引入与拼接插件；只需安装用到的插件包（用到哪个装哪个）。Vue 3 / React 接入示例如下。

Vue 3：在 Vite 配置中把 `openloom-fileviewer` 标记为自定义元素，避免模板编译器发出未知组件警告。

```ts
// vite.config.ts
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    vue({
      template: {
        compilerOptions: {
          isCustomElement: tag => tag === "openloom-fileviewer"
        }
      }
    })
  ]
});
```

```vue
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import "@open-loom.com/fileviewer-element";
import type { OpenLoomFileViewerElement } from "@open-loom.com/fileviewer-element";

const viewerRef = ref<OpenLoomFileViewerElement | null>(null);

onMounted(() => {
  const el = viewerRef.value;
  if (!el) return;
  el.addEventListener("openloom-fileviewer-warn", e => {
    const w = (e as CustomEvent).detail;
    console.log(w.code, w.message);
  });
  el.addEventListener("openloom-fileviewer-error", e => {
    console.error((e as CustomEvent).detail.message);
  });
});

onBeforeUnmount(() => {
  viewerRef.value?.destroy();
});
</script>

<template>
  <openloom-fileviewer
    ref="viewerRef"
    src="./demo.pdf"
    style="display: block; width: 100%; height: 600px"
  />
</template>
```

React：自定义元素事件通过 `ref` + `addEventListener` 监听最稳妥（不受 React 版本对 CustomEvent 支持差异影响）。

```tsx
import { useEffect, useRef } from "react";
import "@open-loom.com/fileviewer-element";
import type { OpenLoomFileViewerElement } from "@open-loom.com/fileviewer-element";

export function OpenLoomElementPreview() {
  const viewerRef = useRef<OpenLoomFileViewerElement>(null);

  useEffect(() => {
    const el = viewerRef.current;
    if (!el) return;
    const onRendered = (e: Event) => console.log("渲染完成", (e as CustomEvent).detail.timings);
    const onWarn = (e: Event) => console.warn((e as CustomEvent).detail.code);
    el.addEventListener("openloom-fileviewer-rendered", onRendered);
    el.addEventListener("openloom-fileviewer-warn", onWarn);
    return () => {
      el.removeEventListener("openloom-fileviewer-rendered", onRendered);
      el.removeEventListener("openloom-fileviewer-warn", onWarn);
      el.destroy();
    };
  }, []);

  return (
    <openloom-fileviewer
      ref={viewerRef}
      src="/demo.pdf"
      style={{ display: "block", width: "100%", height: 600 }}
    />
  );
}
```

TypeScript 的 React 项目若提示未知 JSX 标签，为自定义元素补充声明：

```ts
// src/openloom-fileviewer.d.ts
import type * as React from "react";
import type { OpenLoomFileViewerElement } from "@open-loom.com/fileviewer-element";

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "openloom-fileviewer": React.DetailedHTMLProps<
        React.HTMLAttributes<OpenLoomFileViewerElement>,
        OpenLoomFileViewerElement
      > & { src?: string; name?: string; format?: string; "no-worker"?: string; "mobile-toolbar"?: string; "hide-hidden-pages"?: string };
    }
  }
}
```

打开本地 `File`（如 `<input type="file">` 选择结果）时，可在 Vue / React 中通过 `ref` 拿到元素后调用 `el.open(file, { name: file.name })`；`src` 属性方式仅支持 URL。

### 进阶：直接使用 core + 插件（编程式）

需要完全编程式控制（自行管理实例、手动注册所需插件；只预览 PDF 与图片时仅导入 `pdfPlugin`、`imagePlugin` 即可）时使用以下方式。

#### Vue 3（组合式 API）

```vue
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { OpenLoomFileViewer, type DocumentSource } from "@open-loom.com/fileviewer-core";
import { pdfPlugin } from "@open-loom.com/fileviewer-plugin-pdf";
import { imagePlugin } from "@open-loom.com/fileviewer-plugin-image";
// 需要 Office 格式时按需追加：
// import { sheetPlugin } from "@open-loom.com/fileviewer-plugin-excel";
// import { slidePlugin } from "@open-loom.com/fileviewer-plugin-ppt";
// import { wordPlugin } from "@open-loom.com/fileviewer-plugin-word";

const props = defineProps<{ source: DocumentSource; name?: string }>();

const containerRef = ref<HTMLDivElement | null>(null);
const warnings = ref<string[]>([]);
const error = ref<string | null>(null);
let viewer: OpenLoomFileViewer | null = null;

function open() {
  if (!viewer) return;
  warnings.value = [];
  error.value = null;
  viewer.open(props.source, { name: props.name }).catch((err: { code?: string; message?: string }) => {
    if (err?.code === "ABORTED") return;
    error.value = err?.message ?? String(err);
  });
}

onMounted(() => {
  if (!containerRef.value) return;
  viewer = new OpenLoomFileViewer({
    container: containerRef.value,
    plugins: [pdfPlugin, imagePlugin]
  });
  viewer.on("warn", w => warnings.value.push(`${w.code}: ${w.message}`));
  viewer.on("rendered", r => console.log("渲染完成", r.timings, r.warnings));
  open();
});

watch(() => [props.source, props.name], open);

onBeforeUnmount(() => {
  viewer?.destroy();
  viewer = null;
});
</script>

<template>
  <div>
    <p v-if="error" role="alert">{{ error }}</p>
    <div ref="containerRef" style="width: 100%; height: 600px" />
    <ul v-if="warnings.length">
      <li v-for="(w, i) in warnings" :key="i">{{ w }}</li>
    </ul>
  </div>
</template>
```

#### React（函数组件）

```tsx
import { useEffect, useRef, useState } from "react";
import { OpenLoomFileViewer, type DocumentSource } from "@open-loom.com/fileviewer-core";
import { sheetPlugin } from "@open-loom.com/fileviewer-plugin-excel";
import { slidePlugin } from "@open-loom.com/fileviewer-plugin-ppt";
import { wordPlugin } from "@open-loom.com/fileviewer-plugin-word";
import { pdfPlugin } from "@open-loom.com/fileviewer-plugin-pdf";
import { imagePlugin } from "@open-loom.com/fileviewer-plugin-image";

const plugins = [sheetPlugin, slidePlugin, wordPlugin, pdfPlugin, imagePlugin];

export function OpenLoomPreview({ source, name }: { source: DocumentSource; name?: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const viewer = new OpenLoomFileViewer({ container, plugins });
    let cancelled = false;

    setWarnings([]);
    setError(null);
    viewer.on("warn", w => {
      if (!cancelled) setWarnings(prev => [...prev, `${w.code}: ${w.message}`]);
    });
    viewer.open(source, { name }).catch((err: { code?: string; message?: string }) => {
      if (cancelled || err?.code === "ABORTED") return;
      setError(err?.message ?? String(err));
    });

    return () => {
      cancelled = true;
      viewer.destroy();
    };
  }, [source, name]);

  return (
    <div>
      {error && <p role="alert">{error}</p>}
      <div ref={containerRef} style={{ width: "100%", height: 600 }} />
      {warnings.length > 0 && (
        <ul>
          {warnings.map((w, i) => (
            <li key={i}>{w}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
```

## 开发

要求 Node.js >= 20、pnpm 12。

```bash
pnpm install            # 安装依赖
pnpm dev                # 启动 playground（Vite，alias 直连各包 src，无需先 build）
                        #   /                 JS API 演示（拖拽/样本/耗时与告警提示面板）
                        #   /component.html   Web Component 演示（<openloom-fileviewer> 懒加载）
pnpm test               # 运行全部单测（Vitest + jsdom）
pnpm type:check         # 全仓类型检查
pnpm build              # 按拓扑序构建 packages/*（vite lib + worker + d.ts）
pnpm --filter playground build   # 构建 playground 静态站点
node scripts/gen-samples.mjs     # 重新合成 playground/public/samples 内置样本（覆盖 Office、PDF、图片、压缩包（含 7z）、邮件、笔记、音视频、OFD/XPS、SQLite、ODF、EPUB、二进制、字体、图表/BPMN、3D 模型、DICOM 与 CAD 的 DXF/R2000 DWG 等样本，含公式求值、xlsb BIFF12 与 BIFF5 旧格式、EMF/WMF/PICT/SVG/TIFF 图片、3D 图表、图标集与图案填充、竖排文本与阴影发光、媒体 poster、OLE 预览与隐藏页；纯脚本合成，无外部工具依赖）
node packages/plugin-archive/wasm/gen-fixtures.mjs   # 重新生成 7z 单测夹具（需 7zr 与 Python + py7zr + pyppmd）
pnpm --filter @open-loom.com/fileviewer-plugin-archive build:wasm   # 从 vendor LZMA SDK 重建 7z 裁剪 WASM 内核（需 zig / clang / emcc），产物写入 src/sevenzip-code.ts
```

### 打包与交付

```bash
pnpm pack:all           # 拓扑序构建并打包全部发布包 → release/*.tgz（含字节数与 sha1，仅本地不上传）
pnpm publish:tgz        # 只上传：把 release/*.tgz 按依赖拓扑序发布到各包 publishConfig.registry，不重新打包
pnpm publish:tgz -- release/open-loom.com-fileviewer-core-0.0.1.tgz   # 仅上传指定产物（也可传包名）
pnpm delivery:status    # 逐包核验本地 tgz 与 registry 上传状态（sha1 比对）
pnpm release            # pack-all + delivery-status；--publish 需显式 FILEVIEWER_ALLOW_PUBLISH=1
```

- `pnpm pack:all` 打包前会把所有子包 `package.json` 的 `version` 同步为根 `package.json` 的 `version`；升级版本只需改根 `package.json` 一处，再执行 `pnpm pack:all`。
- `pnpm publish:tgz` 不重新构建，包名与版本以 tgz 内 `package/package.json` 为准；凭据由 npm 从 `~/.npmrc` 中与 registry 匹配的 `_authToken` / `_auth` 读取，脚本本身不保存任何账号信息。
- 上传失败即停止并保留全部产物；若 registry 已存在同版本，按提示先升版本、重新 `pnpm pack:all` 后再上传。

## 架构概览

```
readSource → sniffContainer（ZIP / OLE2 / 加密检测）→ PluginRegistry.resolve（结构嗅探权重优先，扩展名兜底）
          → runParse（Worker 优先，回退主线程）→ plugin.createRenderer(doc, host) → render
```

- 主库不含任何格式知识；格式识别通过插件的 `detect(buf, hint)` 返回权重（结构确认 100，扩展名兜底 1）。
- 解析产物为纯数据对象（可结构化克隆），渲染器在主线程按虚拟视口/分页按需创建 DOM 或 Canvas 元素。
- 安全限额（输入文件大小 `maxInputBytes`、条目数、单条目与总解压大小、压缩比、XML 深度、文本预览解码大小 `maxTextBytes` 等）统一由 `Limits` 控制，可通过 `limits` 覆盖部分字段（未设置时使用默认值，配置方式见「配置安全限额」），超限报 `LIMIT_EXCEEDED`（文本超限按设计截断并告警 `text.truncated`）；压缩包目录浏览不受单条目解压大小上限影响，读取/预览超限条目时才报错。

## 浏览器要求

发布产物语法降级到 **ES2017**，插件 Worker 单独构建为自包含的经典脚本（IIFE，`new Worker(url)` 加载，不依赖 module worker），最低支持：

| 浏览器 | 最低版本 |
|---|---|
| Chrome / Edge（Chromium 内核） | 64+（2018-01） |
| Firefox | 63+（2018-10） |
| Safari（macOS） | 11.1+ |
| iOS Safari | 11.3+ |
| Android Chrome / WebView | 64+ |

兼容性措施：

- 不依赖 `replaceChildren`、`toggleAttribute`、`trimEnd`、`globalThis`、`Blob.arrayBuffer()` 等较新 API；`AbortController` 缺失时使用内置最小等价实现，`Blob.arrayBuffer()` 缺失时回退 `FileReader`，`ResizeObserver` 缺失时退化为窗口尺寸监听。
- 不支持 Web Worker 或 Worker 创建失败时自动退回主线程解析（大文件可能短暂卡顿）。
- 以上为发布产物的运行时要求；在仓库内用 Vite 开发服务器直连源码调试时，Worker 以 ESM 提供，需要支持 module worker 的浏览器（Chrome 80+ / Firefox 114+ / Safari 15+），该限制不影响发布产物。
- `@open-loom.com/fileviewer-element` 使用动态 `import()` 懒加载插件，Firefox 需 67+；不经 element、直接使用 core + 插件包时 Firefox 63+ 即可（聚合包 `@open-loom.com/fileviewer-full` 主入口基于 element，Firefox 同样需 67+）。
- PDF 与独立图片预览不依赖浏览器内置 PDF 查看器：PDF 解析/渲染及 TIFF / EMF / WMF / PICT 解码由插件与 core 自研实现；PNG / JPEG / GIF / BMP / WebP / SVG / ICO / CUR / AVIF 使用浏览器原生图片解码，AVIF 等较新格式需浏览器自身支持（如 Chrome 85+ / Firefox 93+ / Safari 16.1+），不支持时显示解码失败文案并触发 `image.decode`。

移动端：已适配窄屏与触控交互——**默认隐藏工具栏**以扩大预览区域，多页文件在预览区左下角显示半透明页码角标（仅多页时出现、单页隐藏，`mobileToolbar: true` / `mobile-toolbar` 属性可恢复工具栏）；开启工具栏时自动换行与触控热区放大、窄屏下隐藏键盘快捷键提示、面板惯性滚动；支持双指捏合缩放预览内容（阻止整页缩放；捏合期间只更新画布显示尺寸、手势结束后重绘恢复清晰，缩放跟手）；多页文档（Word / PDF / PPT / OFD / XPS / ODP / 多页图表）统一采用连续纵向滚动浏览（纵向滑动即原生滚动上下翻页，`overscroll-behavior: contain` 防止滚动穿透外层页面）、PDF 与图片提供工具栏缩放/旋转控件、表格采用原生双向滚动、playground 响应式布局。各查看区会拦截横向滑动到达边缘后的浏览器默认手势，避免 Android Chrome 上「右滑返回上一页」被误触。已在桌面 Chrome 的移动设备模拟视口（390×844，触控/DPR 模拟）下实测；PDF 与图片插件沿用同一套移动端样式规范，尚未单独做移动模拟视口实测；其他浏览器内核与真机尚未逐一实测，遇到问题可按上述兼容措施定位。

## 版本日志

### 0.0.5 · 2026-12-25（当前版本）

**新增功能**

- 压缩包插件新增 7z 只读预览：自研 TS 容器解析（签名头 CRC 校验、普通文件头与 EncodedHeader、folder / coder / BCJ2 多流绑定、文件表与 UTF-16LE 中文文件名、隐式目录补齐、固实归档切片缓存）+ 裁剪 WASM 解码内核（自公有领域 LZMA SDK 26.06 抽取的只读解压子集，未压缩约 26.5 KB，不引入 7z npm 依赖），支持 Copy / LZMA / LZMA2 / PPMd / Deflate / Delta / BCJ（x86 / PPC / IA64 / ARM / ARMT / SPARC）/ BCJ2；复用 `Limits` 限额；加密头抛 `ENCRYPTED`，加密条目、BZip2 等未知编码器与分卷 `.7z.001` 给出不支持提示；playground 新增 `archive-sample.7z` 样例。
- 压缩包插件新增专用解压 Worker：RAR 与 7z 条目抽取迁出主线程，整包 source 经握手后零拷贝移交、结果 transfer 回主线程，串行排队并丢弃过期结果，切换文件或销毁时取消未开始任务与终止 Worker，无 Worker 环境回退主线程抽取。
- 文本预览新增 Vue / JSX / TSX 语法高亮（JSX 标签、属性与嵌套表达式按标记高亮，支持跨行标签属性续行；Vue SFC 按 template / script / style 块分别高亮）；Markdown 围栏代码块支持语言标签与右上角复制按钮一键复制代码文本。
- 表格插件新增单元格交互：单击 / 拖动多选、合并区域扩展、Shift 扩展（冻结窗格下按边界拆块）；选中区域右键或 Ctrl+C 复制为 TSV / HTML / PNG 多格式剪贴板（逐级降级）；列标 / 行号选择整行整列；表头边界拖拽实时调整列宽行高（Esc 取消），右键可批量设置。
- CAD 插件扩展二维实体与保存视口：DXF / DWG 新增 POLYLINE 网格与多面网格、LEADER、MLINE（含 MLINESTYLE 样式）、POINT / RAY / XLINE / TOLERANCE、ATTRIB、MESH、HELIX、MULTILEADER、ACAD_TABLE（优先匿名块，缺块回退网格或提示）等实体；DWG 读取 VPORT（*ACTIVE）保存的视口中心与视图高度，打开时还原初始位置与缩放（数据非法或范围不相交时回退适应窗口）；外部位图底图、ACIS、OLE、SHAPE、纸空间 VIEWPORT、WIPEOUT 与无代理图形自定义实体等合理不支持范围跳过并汇总 `cad.proxy_empty`。
- 多页文档滚动预渲染：PDF / Word / PPT / OFD / XPS / 图表 6 个按需渲染器新增 `createPagePrewarm`，空闲时按「前 2 后 1」预渲染相邻未填充页，翻页、滚动与缩放结束后刷新调度。

**修复与改进**

- Word 兼容 WPS 与 Word 排版差异：修订最终视图（过滤 `w:del`、保留 `w:ins`，合并段落标记被删除的段落，跳过被删除表格行与整表）；段落 `w:pBdr` 解析 top / left / right / bottom 四边并修正边框颜色属性取值；表格单元格上下边距默认 0 并解析 `tblCellMar`；行高按 `docGrid` 网格行距对齐（支持 `snapToGrid=false`、固定行距优先与微软雅黑等大字号取自然行高）；绘制表格单元格内锚定浮动图片 / 文本框（封面 LOGO 等）且不撑高行高；列表悬挂编号按 Word 跟随制表位规则定位；`w:hyperlink` 容器不再自动套用 Hyperlink 样式；支持 `beforeAutospacing` / `afterAutospacing` 自动段间距、段落级孤行 / 寡行控制（`w:widowControl`）与 `keepNext` / `keepLines`；软换行终止行不参与两端对齐；显式表宽超出版心时保留原宽居中溢出；补齐 WPS doc 的 PAPX / 表格解析、日式编号格式、页脚页码与文本框自适应。
- Visio 插件修复连接线定向与子形状层叠：连接线保留带符号宽高的标准 1D 变换并按 `Connections.Xn` 解算粘附点、修正连接点索引，恢复连线方向与标签角度；子形状按实例 XML 顺序层叠绘制；公式求值补充日期与 `ATAN2` 等函数；读取 `windows.xml` / `pages.xml` 保存的活动页、缩放与视口中心定位初始视图。
- PDF 修复缩放文本矩阵下文本定位平移：`Td` / `TD` / `T*` / `'` / `"` 与行进位移均在当前文本矩阵坐标系内右乘，缩放文本矩阵（0.05 等）下平移量按文本空间缩放计算，不再叠加到页面坐标。
- OFD 兼容 WPS 等生成器：页级 `PhysicalBox` 覆盖默认尺寸并按文档物理尺寸自适应 mm / pt / px 坐标单位；解析资源 `DrawParam` 默认填充、描边与线宽（对象内联颜色优先）；`TextCode` 自适应直接文本与 UTF-16BE 十六进制，媒体路径支持 `Res` BaseLoc；文本 `Boundary` 直接作为页面坐标并按框宽压缩适配；图片显示框兼容整页 `Boundary` + CTM 的旧生成器写法。
- core 修复 EMF / WMF 图元文件显示空白与内容缺失：修正 `SETDIBITSTODEVICE` / `STRETCHDIBITS` 头部偏移并规范化负目标矩形；WMF 在 `MM_TEXT` / `MM_ANISOTROPIC` 下按 `SETWINDOWEXT` / 窗口原点映射到内容边界，未设视口时以 placeable bbox 为默认视口，负 windowExt 翻转坐标轴。
- core 兼容 CFB 尾扇区未补零的合法文件（WPS 等工具写出）：按流有效字节校验扇区边界，避免误报扇区越界。
- core 性能优化：EMF / WMF 的 `dibBits` 直接传递原始字节（去除大位图 base64 编解码，15MB 内嵌 DIB 单页解析由约 3s 降至数十毫秒）；32bpp 无掩码 DIB 解码改为直接字节拷贝；PPT 普通位图改经 `createImageBitmap` 异步解码，超过 2560 边长按比例降采样并在销毁时释放。
- 其他修复：DICOM 未定义长度序列内嵌未定义长度 item 时区分序列定界符与 item 定界符，避免后续数据集被吞导致像素漏读；ipynb 检测改为整体扫描 `cells` 与 `nbformat` 键，不再受前 64KB 嗅探范围限制；eml 内联附件不再显示在附件列表（正文 cid 图片替换不受影响）。
- 默认输入文件大小上限由 200MB 提升至 500MB（`DEFAULT_LIMITS.maxInputBytes`）。

**工程与文档**

- playground 新增 BPMN / DICOM / 7z 样本与格式分组调整、隐藏页开关、URL 打开与样式调整；新增 xlsb、CAD（DXF / R2000 DWG）与 7z 合成样本及生成脚本，样本生成脚本覆盖范围同步更新；7z 单测夹具可通过 `wasm/gen-fixtures.mjs` 重建。
- 新增 7z 容器、WASM 内核与解压 Worker 回归用例、测试夹具及构建 / 夹具脚本；新增 Excel 选区 / 复制 / 调尺寸、Word 修订 / 边框 / 网格 / 浮动图片、CAD 新实体与保存视口、多页预渲染等回归用例。
- README 全面完善：补充依赖说明、性能优势、稀疏模式章节（工作流程、后端要求与 Spring Boot / Solon 示例）与在线预览站地址；远程 URL 示例拆分为懒加载方式（`el.open`）与 Core + 插件方式，明确 `src` 与 `el.open()` 二选一且 `<openloom-fileviewer>` 不参与稀疏模式；同步 7z 支持范围、CAD 扩展实体、OFD / Visio / Word 等能力说明。
- `docs/support-matrix.md` 与各插件 README 同步 7z 支持范围与解压 Worker、CAD 扩展实体、Excel 交互、Word 修订 / 网格等说明；7z 裁剪 WASM 内核源码取自公有领域（Public Domain）LZMA SDK 26.06（未修改源码，PPMd 基于公有领域 PPMd var.H），裁剪清单见 `packages/plugin-archive/wasm/vendor/lzma-sdk/README.md`。

### 0.0.4 · 2026-12-24

**新增功能**

- 新增 Visio 插件 `plugin-visio`：vsdx / vsdm / vssx / vssm / vstx / vstm 绘图文档解析 + Canvas 多页渲染，支持 ShapeSheet 公式求值与样式表继承、母版 / 实例继承与缩放、几何节全部行类型（直线 / 弧线 / 椭圆 / 椭圆弧 / 贝塞尔 / Polyline / NURBS / 样条）、1D 连接线与 Connects glue、富文本排版与文本块背景色、主题色、渐变 / 虚线 / 箭头 / 阴影、嵌入图片（含 EMF / WMF / PICT / TIFF / BMP）与 OLE 预览图提取、背景页与图层可见性；旧版二进制 vsd / vss / vst 族仅识别并提示另存为 .vsdx。
- 新增 CAD 插件 `plugin-cad`：dxf / dwg 二维图纸只读预览，自研 DXF 文本组码解析（图层 / 线型 / 块与 INSERT 展开、常见二维实体、编码回退与 `\U+XXXX` 转义）与 DWG R13–R2018 二进制解析（AC18 / AC21 容器解压、类节、句柄页、位流对象、字符串流、图层 / 线型 / 块表与常用二维实体含 HATCH / DIMENSION；更高未知版本按 R2018 兼容尝试，失败或加密返回空文档并提示）；按 VPORT 视图扭转角还原图纸方向；单画布 WebGL 绘制并带 Canvas2D 回退，支持视口裁剪、按颜色 / 线宽 / 虚线合批、缩放工具栏（适应窗口 / 50%–800% 预设）、滚轮 50% 等比步进且无缩放上限、拖动平移与双指捏合；图元上限 500000。
- 新增 DICOM 插件 `plugin-dicom`：dcm / dicom 医疗影像标签与像素只读预览，解析 DICOM 标签元数据与像素（Explicit / Implicit VR、Deflated、RLE、封装 JPEG Baseline 8 位），Canvas 灰度 / 彩色渲染，支持帧切换、窗宽窗位调节与元数据面板。
- xlsb 自研解析：在表格插件中从零实现 BIFF12（Excel 二进制工作簿）解析器，不引入第三方重型库；支持共享字符串与富文本、样式、公式（普通 / 共享 / 数组、ptg 解码、跨表与外部表引用、定义名称、1904 日期系统，共用公式引擎求值）、布局、条件格式与差分样式、数据验证、批注，接入虚拟滚动表格渲染器。
- 图片插件新增 PSD ZIP 压缩合成图解码：解压 zlib 流并还原行预测（无预测 / 行内 / 行间 / 混合预测）。
- 图表插件新增 BPMN 2.0 流程图支持：BPMNDI 布局、池 / 泳道、事件、任务、网关、子流程、注释、数据对象与连线；模型新增椭圆 / 菱形 / 符号图元及标签样式渲染。
- 新增文档超链接安全确认：点击文档内超链接先弹出自绘确认框，确认后再打开，拦截不安全协议。
- 新增演示文稿隐藏页控制：PPTX / PPT / ODP 默认显示全部页面（含隐藏页），支持 core 选项 `hideHiddenPages: true`（`open()` 可单次覆盖）与 element `hide-hidden-pages` 属性按需隐藏；pptx 识别 `p:sld show="0"`、ppt 识别 `SSSlideInfoAtom` 隐藏位、odp 识别 drawing-page 样式 `presentation:visibility="hidden"`；playground 两个演示页顶栏提供「仅显示未隐藏页面」开关，内置样本同步加入隐藏页。
- 大文件按需区间读取（稀疏模式）：core 新增 HTTP Range / Blob 分片随机访问源、ZIP 稀疏索引与资产按需加载（`AssetStore.load`），viewer / worker / 各插件接入稀疏上下文，按需读取媒体条目并延迟加载图片资源。
- PC 端 Ctrl+滚轮缩放统一：PDF / Word / PPT / OFD / XPS / 图表 / 图片与图片灯箱支持按住 Ctrl + 滚轮缩放预览内容（阻止浏览器整页缩放），每次滚动按 10 个百分点步进（如 80% → 90%）并以光标位置为锚点；OFD 原 Ctrl+滚轮预设档位跳转同步改为 10% 步进，图片与灯箱普通滚轮仍保持原有平滑缩放。
- 幻灯片音视频播放与延迟资源加载：pptx 解析登记音视频资产及 MIME，渲染器新增原生播放器覆盖层（隐藏下载入口、逐页加载提示、缩放变换同步），图片与媒体资产支持延迟按需加载。
- Word 图表矢量输出与样式还原：core 新增 `paintChartSvg` 矢量输出，完善图表样式解析与绘制（数据标签、图例符号、渐变线条、Y 轴刻度与上限、饼图与散点等），Word 渲染器改用 SVG 绘制内嵌图表并重构图片节点渲染，docx 解析支持图表色彩变换与调色板变体。

**修复与改进**

- Word 渲染与交互改进：修正单倍行高系数（1.2 → 1.3）解决分页位置偏差；已填充页面启用 `filter: opacity(0.999)` 灰度抗锯齿，消除 Windows ClearType 亚像素文字边缘彩边；新增双击页间间隙隐藏 / 显示页边距空白（隐藏时只保留正文区并以 4px 细线分隔、随缩放同步裁剪，支持聚焦后按 Enter / 空格，间隙光标为上下相向双箭头）；表格跨页按单元格内容行带确定切分位置，避免整行粗暴拆断；表格内首段段前距计入行高，修正行高计算与公文样式排版。
- Word 文档排版与公文样式修复：支持字符缩放、字间距、垂直偏移、制表位、PAGE 域、VML 线条、beforeLines / afterLines 等段落格式；修正 DOC 的 FKP 表位置与 PICF 尺寸偏移，完善 Word 默认样式与超链接样式回退，优化分页、段间距折叠与页眉页脚页码替换。
- Visio 插件完善 VSDX 解析与渲染：支持母版继承 Del 行删除、THEMEVAL 占位与缓存值回退，修正 1D 形状定位与渐变启用判定，文本按中英文字体栈与 Strikethru 判定渲染，优化箭头、路径与页面渲染；支持矩阵升级为一级。
- PPT 修复幻灯片表格边框、项目符号颜色与渐变渲染样式：无样式表格不再注入默认网格线与表头底色；支持段落项目符号颜色（`a:buClr`），修正 Wingdings 项目符号映射；渐变线条与渐变文本按有效色标取色。
- core 滚轮缩放工具新增等比步进模式 `stepMode: "multiplicative"`（放大乘、缩小除，默认 additive 10% 步进保持不变），供 CAD 等需要各缩放倍数下步感一致的插件使用。
- 多页文档统一为 Word 式连续滚动视图：PDF / PPT / OFD / XPS / ODP / 多页图表改为多页连续排布、纵向原生滚动翻页；双指缩放期间只更新画布显示尺寸不重绘，手势结束后重绘恢复清晰，大幅提升移动端缩放跟手度；纵向滑动不再触发翻页或被外层页面接管，横向边缘手势仍被拦截避免误触返回。PDF / PPT / OFD / XPS / ODP 工具栏去掉上一页 / 下一页按钮（PC 与移动端一致），改由连续滚动、键盘、页码输入与缩放下拉操作，窄屏工具栏收紧为单行。
- 移动端预览体验优化：默认隐藏各预览工具栏（core `mobileToolbar: true` / element `mobile-toolbar` 属性可开启），隐藏时多页文件在预览区左下角显示页码角标；移动端控件尺寸缩小（窄屏按钮高度 34px → 30px、粗指针 38px → 32px，滚动容器补充 `touch-action: pan-x pan-y`）；支持双指捏合缩放预览内容而不缩放整页；修复 PDF / PPT 移动端横向滑动翻页失效（放大后横向拖动平移内容不翻页）。
- 调整 `.xlsb` 识别：element 容器探测识别 `xl/workbook.bin` 并返回 `xlsb`，压缩包插件对 xlsb 让位，由表格插件自研 BIFF12 解析器接管预览。
- 字体预览字号调整为 32px，对齐 8px 像素网格，使常见缩放比例下保持整数设备像素清晰显示。
- DICOM / Visio / CAD 插件接入 element 与聚合包：element 增加 `mobile-toolbar` 属性与 BPMN 格式声明并按格式懒加载新插件，`@open-loom.com/fileviewer-full` 由 18 个扩展为全部 21 个格式插件包。
- 移除 13 个新增格式插件 `vite.worker.config.ts` 中多余的 `inlineDynamicImports` 配置，worker 产物构建方式与其余插件保持一致。

**工程与文档**

- playground 新增 BPMN / DICOM 样本与格式分组调整、隐藏页开关、URL 打开与样式调整；新增 xlsb 与 CAD（DXF / R2000 DWG）合成样本及生成脚本，样本生成脚本覆盖范围同步更新。
- README、`docs/support-matrix.md` 与各插件 README 同步 Visio / CAD / DICOM、移动端交互、稀疏读取与文件大小限额等说明。

### 0.0.3 · 2026-12-22

**新增功能**

- 新增 12 个格式插件包：`plugin-email`（eml 邮件：MIME、正文安全展示与 cid 内嵌图片、附件列表）、`plugin-notebook`（ipynb 笔记本：Markdown / 代码高亮单元格与输出）、`plugin-media`（mp3 / wav / ogg / opus / flac / m4a / aac / weba / mp4 / m4v / webm / mov / ogv 音视频播放）、`plugin-ofd`（OFD 版式文档）、`plugin-xps`（xps / oxps）、`plugin-sqlite`（sqlite / sqlite3 / db / s3db 纯 JS 只读表浏览）、`plugin-odf`（odt / ods / odp）、`plugin-epub`（epub 电子书）、`plugin-binary`（exe / dll / so / dylib / wasm / class 等可执行与字节码头信息，只读不执行）、`plugin-font`（ttf / otf / woff 元数据与字符预览）、`plugin-diagram`（drawio / dio / xmind / excalidraw 多页 Canvas 渲染）、`plugin-mesh`（obj / stl / gltf / glb WebGL 交互渲染）。
- 新增聚合包 `@open-loom.com/fileviewer-full`：一次安装即含 core、element 与全部 18 个格式插件包；主入口导入即注册 `<openloom-fileviewer>` 并保持按格式懒加载，`/all` 子入口导出全部插件对象与 `ALL_PLUGINS`。
- 图片插件新增 PSD 与 TGA 解码（PSD 支持 8/16 位 RGB / 灰度 / CMYK 合成图，TGA 支持未压缩与 RLE 真彩 / 灰度 / 颜色表）。
- Office 文档新增宏 / 模板 / 放映变体支持：xlsm / xltx / xltm、pptm / potm / potx / ppsx / pps、docm / dotx / dotm；PDF 插件支持 PDF 兼容的 `.ai`。
- 文本预览新增 CMake、Terraform (HCL)、Protobuf、GraphQL、Nix、Zig、Solidity、Assembly 语法高亮及对应 Markdown 代码块语言别名；`.gitignore` / `.dockerignore` 等忽略文件按 INI 高亮。
- 新增根目录静态使用文档页 `index.html`。

**修复与改进**

- 修正 `.xlsb` 识别：不再由表格插件解析，改由压缩包插件按 ZIP 目录树浏览并提示暂不支持直接预览。
- 调整压缩包插件格式探测权重（ZIP 容器 90），ODF / EPUB / OFD / XPS 等专用 ZIP 容器格式优先由对应插件接管。
- element 容器探测新增 ZIP 容器细类识别（ODF / EPUB / OFD / XPS），并接入 12 个新增插件与 Office 变体扩展名。
- `pnpm pack:all` 打包前自动将所有子包 `package.json` 的版本号同步为根 `package.json` 的版本（升级版本只需改根一处）。

**工程与文档**

- playground 适配全部新增格式与内置样本，改为顶栏 + 样本下拉 + 格式弹层布局；新增 12 个格式的样本生成脚本。
- README、`docs/support-matrix.md`（新增插件支持矩阵与移动端适配表）及各插件 README 同步更新。

### 0.0.2 · 2026-12-21

**新增功能**

- 新增压缩包预览插件 `plugin-archive`（zip / rar / tar / gz / tgz）：左侧目录树（按文件类别显示图标）+ 右侧内嵌预览，条目按需解压后交给匹配插件渲染，未知类型文本条目自动回退文本预览；RAR 通过内联 unRAR WASM 解压。
- core 内置文本预览插件 `textPlugin`：内容嗅探与编码判定、语法高亮、Markdown 默认渲染与原文切换、JSON 美化、日志 WARN / ERROR 分级高亮、超大文本按限额截断 + 虚拟滚动。
- 表格插件新增 CSV 预览；文字插件新增 RTF 预览。
- core 新增图片灯箱查看器与四边形命中工具，Office / PDF 内嵌图片支持双击打开灯箱；图片预览支持鼠标滚轮与移动端双指缩放。
- 新增通用加载遮罩与页面级加载提示：打开文件从读取起显示加载遮罩（`loading: false` 可关闭），分页预览按需显示页面级加载提示；PDF / Word / PPT 工具栏支持输入页码跳转；读取前前置校验输入上限。
- element 接通 csv / rtf 扩展名路由；README 补充在线预览地址。

**修复与优化**

- 修复 PDF 100% 缩放偏小：PDF pt 按 96dpi 换算为 CSS px；统一 PDF / PPT / Word / 图片默认缩放策略（移动端适应窗口；PC 端内容超渲染区域 1.5 倍时适应窗口，否则 100%）。
- 修复 Excel 切换工作表后原页签仍残留高亮下划线的问题。
- Excel 大表虚拟滚动复用节点并原地更新文本，简单网格滚动同样复用节点。
- 补充各格式插件 README 与支持矩阵的移动端适配说明。

### 0.0.1 · 2026-12-21

- 首个版本：主库 `@open-loom.com/fileviewer-core` + `<openloom-fileviewer>` Web Component，以及 `plugin-excel`（xlsx / xls）、`plugin-ppt`（pptx / ppt）、`plugin-word`（docx / doc）、`plugin-pdf`（pdf）、`plugin-image`（png / jpg / gif / bmp / webp / svg / ico / cur / tiff / emf / wmf / pict / avif）五个格式插件。
- 核心能力：Web Worker 解析与主线程渲染、插件注册与格式嗅探、ZIP / CFB 解包与 XML 解析、公式引擎、2D / 3D 图表引擎、EMF / WMF / PICT 图元文件引擎、TIFF 位图解码、安全限额与 `warn` 容错告警；配套 playground 调试站与 `docs/support-matrix.md` 格式支持矩阵。

## 许可证

[Apache-2.0](LICENSE)

压缩包插件（`@open-loom.com/fileviewer-plugin-archive`）使用 MIT 许可的 `node-unrar-js`，其内联的 `unrar.wasm` 由官方 unRAR 6.1.7 源码编译而成；按 unRAR 许可，该组件仅可用于解压用途，不得用于开发 RAR 兼容压缩工具。

同一插件内含 7z 裁剪 WASM 解码内核，取自公有领域（Public Domain）的 LZMA SDK 26.06 只读解压子集（LzmaDec / Lzma2Dec / Ppmd7 / Ppmd7Dec / Bra / Bra86 / BraIA64 / Bcj2 / Delta 及公共头，未修改源码，PPMd 基于公有领域 PPMd var.H），裁剪清单见 `packages/plugin-archive/wasm/vendor/lzma-sdk/README.md`。
