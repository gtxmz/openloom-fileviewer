# OpenLoom FileViewer

浏览器端多格式文件**只读预览**库：支持 Office 文档（xlsx / xls / csv / pptx / ppt / docx / doc / rtf）、PDF、常见图片格式、常见压缩包，以及文本/配置/源码/日志文件的识别、高亮与预览，采用一个主库 + 若干格式插件的架构。解析在 Web Worker 中完成，渲染在主线程，支持主流现代浏览器。

在线预览：<https://fileviewer.open-loom.com/>

- 许可证：Apache-2.0
- 运行时依赖：仅 [`fflate`](https://github.com/101arrowz/fflate)（ZIP/GZIP 解压）与 [`node-unrar-js`](https://github.com/YuJianrong/node-unrar.js)（RAR 解压，仅压缩包插件使用，内联编译自官方 unRAR 6.1.7 的 WASM）；CFB（OLE2）读取、XML 解析、TAR 解析、各格式解析器、排版与渲染全部自研
- 设计目标：只渲染不编辑；首屏快、大文件不卡顿；未覆盖/损坏元素占位并通过 `warn` 事件可观测
- 加载与翻页：打开文件从读取数据开始显示旋转加载遮罩直至渲染完成（core `loading: false` 可关闭）；分页渲染时按需显示页面级加载提示；PDF / Word / PPT 工具栏支持输入页码跳转到指定页
- 默认缩放：PDF / PPT / Word / 图片按视口与内容动态决定初始缩放——移动端默认适应窗口；PC 端内容在 100% 下宽或高超过渲染区域对应尺寸的 1.5 倍时默认适应窗口，否则保持 100%，用户手动调整后不再自动覆盖

## 格式支持

| 格式 | 插件包 | 状态 |
|---|---|---|
| xlsx | `@open-loom.com/fileviewer-plugin-excel` | ✅ 已实现（工作簿模型 + 公式引擎求值 + 虚拟滚动表格渲染；图片支持 PNG/JPEG/GIF/BMP/WebP/SVG/TIFF/EMF/WMF/PICT，含 `mc:AlternateContent` 与 OLE 预览图；条件格式图标集为内联 SVG、标准 8×8 图案填充、3D 柱形/饼图/折线/面积图表） |
| xls（BIFF8 / BIFF5） | `@open-loom.com/fileviewer-plugin-excel` | ✅ 已实现（公式求值、共享公式、条件格式、数据验证、批注、图片与 OLE 预览（BLIP 类型精确映射，含 EMF/WMF/PICT/DIB/TIFF）、图表） |
| csv | `@open-loom.com/fileviewer-plugin-excel` | ✅ 已实现（自动识别逗号 / 制表符 / 分号 / 竖线分隔符，RFC 4180 引号字段与字段内换行，UTF-8 BOM / UTF-16 / GBK 解码，数值识别保留原文，单趟解析仅物化前 200000 行，接入虚拟滚动表格渲染器并复用单元格节点） |
| pptx | `@open-loom.com/fileviewer-plugin-ppt` | ✅ 已实现（画布渲染，缩放/翻页，文本/全量几何与渐变/图片/表格/组合变换；竖排文本 vert/vert270、形状与文字外阴影/内阴影/光晕、12 个动作按钮精确路径；图表与 SmartArt 真实绘制；OLE 预览图、视频/音频 poster 静态封面与图标） |
| ppt（PowerPoint 97 二进制） | `@open-loom.com/fileviewer-plugin-ppt` | ✅ 已实现（记录流、文字样式与母版继承、预设几何/渐变/虚线、组合变换、文本阴影与浮雕 2D 近似、BSE 图片映射（EMF/WMF/PICT/DIB/TIFF/OLE 预览）） |
| docx | `@open-loom.com/fileviewer-plugin-word` | ✅ 已实现（样式继承/列表/表格合并与逐格边框/两端对齐拉伸/图片与浮动绕排/文本框/多节与分栏/页眉页脚/脚注尾注/图表与 SmartArt，分页 DOM 渲染；EMF/WMF/TIFF/SVG 图片与 `w:object`/drawing OLE 预览图） |
| doc（Word 97 二进制） | `@open-loom.com/fileviewer-plugin-word` | ✅ 已实现（样式与字体表/9 级列表/合并与逐格边框表格/段落四边框与底纹/两端对齐拉伸/图片与 OLE 预览/脚注尾注/页眉页脚/多节与分栏，分页 DOM 渲染；PICF 支持 PNG/JPEG/GIF/BMP/TIFF/EMF/WMF） |
| rtf | `@open-loom.com/fileviewer-plugin-word` | ✅ 已实现（字体表 / 颜色表 / 段落格式与页面设置 / 字符格式与 Unicode 转义 / 基础表格，按 ansicpg 与 `\'hh` 字节解码；内嵌图片与对象跳过并告警，复用分页 DOM 渲染器） |
| pdf | `@open-loom.com/fileviewer-plugin-pdf` | ✅ 已实现（自研 PDF 解析器 + Canvas 渲染器：交叉引用修复、对象流、内容流指令、矢量路径与填充描边、裁剪、轴向/径向渐变、图像 XObject / SMask / 内联图像、表单 XObject、字体与 ToUnicode 文本；翻页/缩放，旋转页面与透明混合） |
| png / jpg / gif / bmp / webp / svg / ico / cur / tiff / emf / wmf / pict / avif | `@open-loom.com/fileviewer-plugin-image` | ✅ 已实现（PNG/JPEG/GIF/BMP/WebP/SVG/ICO/CUR/AVIF 经浏览器原生解码，TIFF 由 core 解码，EMF/WMF/PICT 由 core 图元引擎光栅化；缩放预设、旋转 90°、键盘 +/-/0/1/R 与双击切换） |
| zip / rar / tar / gz / tgz | `@open-loom.com/fileviewer-plugin-archive` | ✅ 已实现（左侧目录树 + 右侧预览区，目录树按文件类别显示图标；点击包内文件按需解压并交给宿主匹配插件渲染；未知类型的文本内容自动回退文本预览，其余不支持的文件显示“不支持预览”；ZIP/TAR/TGZ/GZ 自研解析，RAR 经 node-unrar-js 内联 unRAR WASM 解压；7z 暂不支持，仅显示提示） |
| 文本 / 配置 / 源码 / 日志 | core 内置 `textPlugin` | ✅ 已实现（按内容嗅探判定文本与编码，支持 INI/JSON/SQL/日志与常见编程语言后缀及内容识别高亮；Markdown 默认渲染并可一键切换原文；JSON 自动美化后展示；日志 WARN / ERROR 不同颜色整行高亮并继承续行/堆栈级别；超大文本按限额截断 + 虚拟滚动） |

图片格式统一支持 PNG / JPEG / GIF / BMP / WebP / SVG / TIFF（core 内置基线解码）、EMF / WMF（core 内置 MS-EMF / MS-WMF 解析与 Canvas 光栅化，含路径/区域/渐变/位图记录，未识别记录跳过并经 `metafile.record` 告警一次）与 PICT（core 内置 QuickDraw v1/v2 解析与 Canvas 光栅化，未识别 opcode 安全停止并经 `pict.opcode` 告警一次）；Office 内嵌图片与独立图片文件预览（`plugin-image`，额外含 ICO / CUR / AVIF）共用这套解码与光栅化能力。

压缩包插件按条目按需解压（不整包解开），包内文件由宿主预览服务按格式匹配已加载或懒加载的插件渲染（如压缩包内的图片、PDF、Office 文档）；未被任何插件认领但内容判定为文本的条目（如 ini / json / sql / log 与源码文件）自动回退到文本预览渲染；其余无法识别的类型、加密条目显示“不支持预览”。TAR/TGZ 支持 ustar 前缀、GNU longname 与 PAX path 长路径；未标记 UTF-8 的旧 ZIP 文件名按 GBK 回退解码。7z 暂不支持的原因见下文「文本预览与 7z 说明」。分卷 RAR、加密 RAR（头部或条目加密）、ZIP64 与加密 ZIP 条目暂不支持。

### 文本预览与 7z 说明

- **文本预览**：core 内置 `textPlugin`（element 与 playground 已注册，可直接打开文本文件），压缩包等内嵌预览遇到未匹配插件的内容时也会自动回退到它。
  - **内容识别与编码**：先检查文件头魔数（PNG / JPEG / GIF / ZIP / RAR / GZIP / 7z / XZ / OLE2 / ELF / PDF / SQLite / 音频视频等）排除二进制，再检查 BOM / UTF-16、前 1KB 是否含 NUL 或异常控制字节，随后严格 UTF-8 → GBK 回退解码；空文件按 UTF-8 文本处理。确认不是文本时仍抛 `UNSUPPORTED_FORMAT`。
  - **语言与高亮**：按特殊文件名（Dockerfile / Makefile / `.env*` / `.bashrc` 等）、suffix（ini / cfg / conf / properties / toml、json / jsonc / json5、sql、log、txt / tsv 等纯文本，以及 JS / TS / Java / Kotlin / Groovy / Python / Go / Rust / C / C++ / C# / PHP / Ruby / Shell / PowerShell / Batch / VB / Swift / Dart / Scala / Lua / R / Perl / CSS / HTML / XML / YAML / Markdown 等）识别语言，未知后缀按内容嗅探（shebang、XML/HTML、JSON、日志、INI）；`txt` 等纯文本后缀仍会对明确的 JSON / 日志 / 标记内容做识别。高亮按行分词，所有内容仅以文本节点写入 DOM，不解析 HTML。
  - **JSON 美化**：合法的 JSON（含 `.json` / `.jsonc` / `.json5` 等）以 2 空格缩进美化后高亮展示，工具栏标注“已美化”；截断、超过 4MB 或解析失败时保留原文并触发 `text.json` 告警，非法 JSON 显示降级横幅。
  - **日志分级高亮**：参考 openloom 日志格式（头行 `LEVEL  YYYY-MM-DD HH:mm:ss.SSS #pid ...`，消息在下一行，ERROR 后接异常堆栈续行）并兼容 `[时间戳] [LEVEL]`、`时间戳 LEVEL`、行首 `LEVEL:` / `LEVEL ` 等常见格式；WARN 行橙色、ERROR 行红色，整行底色 + 左边框 + 级别词多重区分，消息续行与异常堆栈继承最近一条日志头的级别。
  - **大文本渲染算法**：解析阶段按 `Limits.maxTextBytes`（默认 16MB，可调整）截断，UTF-16 保持偶数字节并尽量对齐行尾，触发 `text.truncated` 告警并在工具栏显示“已截断”与实际/总大小；行偏移用 `Uint32Array`、日志行级别用 `Uint8Array` 紧凑存储。行数超过 2000 或字符数超过 20 万时启用虚拟滚动，仅渲染可视区及上下 8 行缓冲，滚动经 rAF/setTimeout 节流并支持超长总高度压缩映射；单行超过 2000 字符时截断渲染并提示总字符数。
  - **Markdown 渲染与切换**：`.md` / `.markdown` / `.mdx` 默认以渲染视图展示（标题、段落与换行、粗体 / 斜体 / 粗斜体 / 删除线、行内代码、围栏代码块（语言标签复用按行高亮）、可嵌套引用、可嵌套有序 / 无序列表、任务列表（只读复选框）、分隔线、GFM 表格、安全链接与自动链接、图片占位）；工具栏提供“原文 / 渲染”图标按钮随时切回带行号与语法高亮的原文视图，两视图各自保留滚动位置，原文大文档仍走虚拟滚动。安全边界：原始 HTML 按文本显示不执行；链接仅允许 http / https / mailto 与相对地址（拦截 `javascript:` / `data:` / `vbscript:` 等协议），外部链接带 `target="_blank"` 与 `rel="noopener noreferrer"`；图片不自动加载、仅显示占位与安全地址链接；渲染视图超过 `MARKDOWN_RENDER_MAX_CHARS`（20 万字符）时截断并提示，切换原文可查看完整内容。
  - **作用范围**：core 顶层 `OpenLoomFileViewer.open` 对未注册格式仍按既有契约抛 `UNSUPPORTED_FORMAT`（不在 core 中隐式吞掉未知格式）；回退仅在宿主内嵌预览（压缩包内条目）与显式注册 `textPlugin` 的 element / playground 中生效。
- **7z 暂不支持的原因**：浏览器端解压 7z 需要内联体积较大的第三方 WASM 解压库（且 7z 的 BCJ2、固实压缩、加密头等变体兼容与许可维护成本较高），会显著增大压缩包插件体积并偏离本库“轻量自研 + 少量依赖”的定位，因此暂未引入。当前仅识别 7z 魔数并显示“不支持预览”占位提示，不列入压缩包插件 `formats`；后续如引入合适的轻量解压实现再行支持。

详细的元素级支持度与已知限制见 [docs/support-matrix.md](docs/support-matrix.md)。

## 包结构

| 包 | 说明 |
|---|---|
| `@open-loom.com/fileviewer-core` | 主库：输入源读取、格式嗅探、ZIP/CFB 解包、XML 解析、公式引擎、图表引擎（2D/3D）、图元文件引擎（EMF/WMF/PICT 解析与 Canvas 绘制，导出 `isPict` / `parsePict` / `renderPictToCanvas`）、位图解码（TIFF 基线 / BMP / DIB）、文本预览（内容嗅探、语言识别、语法高亮、Markdown 默认渲染与原文切换、JSON 美化、日志级别与虚拟滚动，内置 `textPlugin`）、Worker 调度、插件注册、单位/颜色/文本测量/Canvas/DOM 渲染原语 |
| `@open-loom.com/fileviewer-plugin-excel` | 表格插件：xlsx / xls / csv 解析 + 虚拟滚动表格渲染器 |
| `@open-loom.com/fileviewer-plugin-ppt` | 幻灯片插件：pptx / ppt 解析 + Canvas 渲染器 |
| `@open-loom.com/fileviewer-plugin-word` | 文字处理插件：docx / doc / rtf 解析 + 排版引擎 + 分页 DOM 渲染器 |
| `@open-loom.com/fileviewer-plugin-pdf` | PDF 插件：PDF 解析（交叉引用/对象流/过滤器/页面树/字体/图像/着色） + Canvas 分页渲染器 |
| `@open-loom.com/fileviewer-plugin-image` | 图片插件：独立图片文件（png/jpg/gif/bmp/webp/svg/ico/cur/tiff/emf/wmf/pict/avif）尺寸解析与预览渲染器 |
| `@open-loom.com/fileviewer-plugin-archive` | 压缩包插件：压缩包目录树解析（zip/rar/tar/gz/tgz）与左侧目录树 + 右侧内嵌预览渲染器 |
| `@open-loom.com/fileviewer-element` | 推荐入口：`<openloom-fileviewer>` Web Component，按格式懒加载对应插件包（文本预览使用 core 内置 `textPlugin`，无需额外插件包） |

非发布目录：`playground/`（Vite 调试与演示站）、`scripts/`（打包、交付与样本生成脚本）、`test-utils/`（合成 zip/cfb 样本的测试辅助）、`docs/`。

## 使用方式

推荐使用 Web Component `<openloom-fileviewer>`：按扩展名或容器结构自动懒加载命中的插件包，无需手动挑选插件；需要完全编程式控制时可直接使用 core + 插件。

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
// 也可以 JS 方式打开任意输入源（File / Blob / ArrayBuffer / URL / Request）
const result = await el.open(file, { name: "report.pptx" });
el.addEventListener("openloom-fileviewer-rendered", e => console.log(e.detail.timings));
el.addEventListener("openloom-fileviewer-warn", e => console.log(e.detail.code, e.detail.message));
el.addEventListener("openloom-fileviewer-error", e => console.log(e.detail.code, e.detail.message));
```

- 属性：`src`（设置/变更自动打开）、`name`（文件名提示）、`format`（显式格式提示）、`no-worker`（关闭 Worker 解析）。
- 懒加载：按扩展名或 ZIP/CFB 条目结构（及 RAR / GZIP / TAR 魔数）只动态导入命中的插件包（`@open-loom.com/fileviewer-plugin-excel` / `plugin-ppt` / `plugin-word` / `plugin-pdf` / `plugin-image` / `plugin-archive`），其余插件不下载；文本扩展名与未知后缀的文本内容直接使用 core 内置 `textPlugin`，无需额外插件包；压缩包内被点击的文件也会按格式懒加载对应插件；插件包声明为可选 `peerDependencies`，用到哪个装哪个。
- 自定义插件：`el.plugins = [myPlugin]`，或 `[{ formats: ["docx"], load: async () => myPlugin }]`（带格式声明的懒加载器优先于内置加载器），也支持无格式信息的加载函数作为兜底。
- 事件（`CustomEvent`，均冒泡）：`openloom-fileviewer-progress` / `openloom-fileviewer-warn` / `openloom-fileviewer-rendered` / `openloom-fileviewer-error`。
- 方法：`open(source, opts?)`、`destroy()`。

### 直接使用 core + 插件（编程式）

```ts
import { OpenLoomFileViewer } from "@open-loom.com/fileviewer-core";
import { sheetPlugin } from "@open-loom.com/fileviewer-plugin-excel";

const viewer = new OpenLoomFileViewer({
  container: "#viewer",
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
- 需要文本预览时把 core 导出的 `textPlugin` 加入 `plugins` 即可（未注册时，未命中任何插件的格式仍按既有契约抛 `UNSUPPORTED_FORMAT`）：`new OpenLoomFileViewer({ container, plugins: [textPlugin] })`。
- 每个插件提供 `dist/index.js` 与 `dist/worker.js` 两个入口：`createWorker()` 以 `new URL("./worker.js", import.meta.url)` 定位与 `index.js` 同目录的 `worker.js` 启动解析 Worker（源码直连调试时按 module worker 加载）；无 Worker 环境（如 jsdom/单测）或 Worker 加载失败时自动回退主线程解析。
- 错误码：`UNSUPPORTED_FORMAT` / `ENCRYPTED` / `CORRUPT` / `LIMIT_EXCEEDED` / `ABORTED` / `PARSE_FAILED`。

### 远程 URL / 接口作为输入源

`open()`、`el.open()` 与 `src` 属性都接受远程 URL 字符串，内部通过浏览器 `fetch` 读取（默认 `GET`、跟随重定向）。通过 `open(url, { request })` 可以传入与 `fetch` 一致的 `RequestInit`（`method`、`headers`、`credentials`、`body` 等），也可以直接传入标准 `Request` 对象：

```ts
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

```html
<!-- src 属性只能表达 URL，固定按 GET 读取；自定义请求请改用 el.open(url, { request }) 或 el.open(request) -->
<openloom-fileviewer src="/api/attachment?id=123" name="report.pdf" style="display: block; height: 600px"></openloom-fileviewer>
```

请求方式说明：

- `request` 选项仅对 URL 字符串输入生效，字段与 `fetch` 的 `RequestInit` 一致，常用于 `method`、`headers`、`credentials`、`body`；`src` 属性始终为 `GET`。
- `Request` 对象的 body 是一次性的（流），同一个 `Request` 实例需要重复打开时请先调用 `request.clone()`。
- `fetch` 非 2xx 响应抛出 `PARSE_FAILED`（消息含 `HTTP <status>`），无内置重试与 token 刷新。
- 不支持 `Range` / 分片流式读取：整个响应一次性读入内存；默认输入上限 200MB（`limits.maxInputBytes`，可通过构造参数 `limits` 调整），超限抛出 `LIMIT_EXCEEDED`。
- 取消由 `opts.signal`、`request.signal` 与 `Request.signal` 合并控制（任一中止即取消）；重复调用 `open()` 也会取消进行中的请求（`ABORTED`）。

对接口与部署的要求：

- **跨域接口需支持 CORS**：浏览器需能读取响应（如返回 `Access-Control-Allow-Origin` 等响应头），否则 `fetch` 失败并报 `PARSE_FAILED`。同源接口不受影响；使用 `credentials: "include"` 时服务端还需返回 `Access-Control-Allow-Credentials` 且不能使用 `*` 源。
- **不要求** `Range`、`Content-Disposition` 或特定 `Content-Type`：格式识别依据文件内容（魔数）与文件名扩展名，不使用响应头。
- **文件名与扩展名**：默认取 URL 路径最后一段（去掉 `?` 与 `#` 后）作为文件名来推断扩展名；若接口 URL 没有扩展名，建议通过 `name`（或 `ext`）传入，Web Component 使用 `name` / `format` 属性。PDF 与图片可凭文件头识别，Office 格式建议始终提供文件名。
- **页面 CSP**：若启用严格 CSP，需允许请求目标源；独立图片渲染会创建 blob URL，需允许 `img-src blob:`。

如果接口需要业务级别的 token 刷新、签名重试或流式拼装，也可以由业务代码自行 `fetch` 后以 `Blob` / `File` / `ArrayBuffer` 传给查看器：

```ts
const res = await fetch("/api/attachment/123", {
  headers: { Authorization: `Bearer ${token}` }
});
if (!res.ok) throw new Error(`HTTP ${res.status}`);
const blob = await res.blob();

await viewer.open(blob, { name: fileName ?? "attachment.pdf" });
```

## 框架集成（Vue 3 / React）

推荐直接使用 `<openloom-fileviewer>`（`@open-loom.com/fileviewer-element`）：按格式自动懒加载对应插件包，接入最省事；需要完全编程式控制时再使用 core + 插件（见下方「进阶」）。

通用要点：

- 查看器需要一个有明确高度的容器（如 `height: 600px` 或 `height: 100%` 的父级），否则渲染区域为 0 不可见。
- 组件卸载时销毁实例：`<openloom-fileviewer>` 调用 `el.destroy()`，直接使用 core 时调用 `viewer.destroy()`；`open()` 重复调用会自动中止上一次未完成的操作，取消会产生 `ABORTED` 错误，示例中已忽略。
- 本库依赖浏览器 DOM 与 Worker，仅能在客户端运行：Next.js 在组件顶部加 `"use client"`，Nuxt 使用 `<ClientOnly>` / `*.client.vue` 或在 `onMounted` 中动态加载。
- 插件按需加载：推荐方式下 element 按格式动态导入命中的插件包，只需安装用到的插件包（如仅预览 PDF 与图片时安装 `plugin-pdf`、`plugin-image`）；直接使用 core 时则手动 `import` 所需插件。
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
      > & { src?: string; name?: string; format?: string; "no-worker"?: string };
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
node scripts/gen-samples.mjs     # 重新合成 playground/public/samples 内置样本（xlsx/xls/pptx/ppt/docx/doc/pdf 与 png/svg/bmp/tiff/emf/wmf/pict/ico 图片，含公式求值、BIFF5 旧格式、EMF/WMF/PICT/SVG/TIFF 图片、3D 图表、图标集与图案填充、竖排文本与阴影发光、媒体 poster 与 OLE 预览；纯脚本合成，无外部工具依赖）
```

### 打包与交付

```bash
pnpm pack:all           # 拓扑序构建并打包全部发布包 → release/*.tgz（含字节数与 sha1，仅本地不上传）
pnpm publish:tgz        # 只上传：把 release/*.tgz 按依赖拓扑序发布到各包 publishConfig.registry，不重新打包
pnpm publish:tgz -- release/open-loom.com-fileviewer-core-0.0.1.tgz   # 仅上传指定产物（也可传包名）
pnpm delivery:status    # 逐包核验本地 tgz 与 registry 上传状态（sha1 比对）
pnpm release            # pack-all + delivery-status；--publish 需显式 FILEVIEWER_ALLOW_PUBLISH=1
```

- `pnpm publish:tgz` 不重新构建，包名与版本以 tgz 内 `package/package.json` 为准；凭据由 npm 从 `~/.npmrc` 中与 registry 匹配的 `_authToken` / `_auth` 读取，脚本本身不保存任何账号信息。
- 上传失败即停止并保留全部产物；若 registry 已存在同版本，按提示先升版本、重新 `pnpm pack:all` 后再上传。

## 架构概览

```
readSource → sniffContainer（ZIP / OLE2 / 加密检测）→ PluginRegistry.resolve（结构嗅探权重优先，扩展名兜底）
          → runParse（Worker 优先，回退主线程）→ plugin.createRenderer(doc, host) → render
```

- 主库不含任何格式知识；格式识别通过插件的 `detect(buf, hint)` 返回权重（结构确认 100，扩展名兜底 1）。
- 解析产物为纯数据对象（可结构化克隆），渲染器在主线程按虚拟视口/分页按需创建 DOM 或 Canvas 元素。
- 安全限额（条目数、单条目与总解压大小、压缩比、XML 深度、文本预览解码大小 `maxTextBytes` 等）统一由 `Limits` 控制，超限报 `LIMIT_EXCEEDED`（文本超限按设计截断并告警 `text.truncated`）；压缩包目录浏览不受单条目解压大小上限影响，读取/预览超限条目时才报错。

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
- `@open-loom.com/fileviewer-element` 使用动态 `import()` 懒加载插件，Firefox 需 67+；不经 element、直接使用 core + 插件包时 Firefox 63+ 即可。
- PDF 与独立图片预览不依赖浏览器内置 PDF 查看器：PDF 解析/渲染及 TIFF / EMF / WMF / PICT 解码由插件与 core 自研实现；PNG / JPEG / GIF / BMP / WebP / SVG / ICO / CUR / AVIF 使用浏览器原生图片解码，AVIF 等较新格式需浏览器自身支持（如 Chrome 85+ / Firefox 93+ / Safari 16.1+），不支持时显示解码失败文案并触发 `image.decode`。

移动端：已适配窄屏与触控交互——工具栏自动换行与触控热区放大、窄屏下隐藏键盘快捷键提示、面板惯性滚动、幻灯片与 PDF 支持左右滑动翻页（纵向滑动不误触；放大后横向拖动用于滚动内容、不触发翻页）、PDF 与图片提供工具栏缩放/旋转控件、表格采用原生双向滚动、playground 响应式布局。各查看区会拦截横向滑动到达边缘后的浏览器默认手势，避免 Android Chrome 上「右滑返回上一页」被误触。已在桌面 Chrome 的移动设备模拟视口（390×844，触控/DPR 模拟）下实测；PDF 与图片插件沿用同一套移动端样式规范，尚未单独做移动模拟视口实测；其他浏览器内核与真机尚未逐一实测，遇到问题可按上述兼容措施定位。

## 许可证

[Apache-2.0](LICENSE)

压缩包插件（`@open-loom.com/fileviewer-plugin-archive`）使用 MIT 许可的 `node-unrar-js`，其内联的 `unrar.wasm` 由官方 unRAR 6.1.7 源码编译而成；按 unRAR 许可，该组件仅可用于解压用途，不得用于开发 RAR 兼容压缩工具。
