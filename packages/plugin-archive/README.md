# @open-loom.com/fileviewer-plugin-archive

## 作用

OpenLoom FileViewer 的压缩包插件，导出 `archivePlugin`：解析压缩包目录结构，并在主线程渲染左侧目录树与右侧预览区，点击包内文件按需解压后交给宿主内嵌预览渲染；未被插件认领但内容为文本的条目由宿主自动回退到 core 内置文本预览。解析在 Worker 中执行，无 Worker 环境自动回退主线程。

本包内联两套 WASM 解码内核：

- **RAR**：由官方 unRAR 6.1.7 源码编译的 WASM（经 MIT 许可的 `node-unrar-js` 打包），按 unRAR 许可仅用于解压用途。
- **7z**：自公有领域（Public Domain）LZMA SDK 26.06 抽取的只读解压子集（LzmaDec / Lzma2Dec / Ppmd7 / Ppmd7Dec / Bra / Bra86 / BraIA64 / Bcj2 / Delta 及公共头，未修改源码），由 `wasm/build-7z-wasm.mjs` 编译并内联进 `src/sevenzip-code.ts`，未压缩约 26.5 KB（base64 约 35.3 KB），未引入第三方 7z npm 包。裁剪清单与许可见 `wasm/vendor/lzma-sdk/README.md`。

7z 能力范围：自研 TS 容器解析（签名头校验、普通文件头与 EncodedHeader、folder / coder / BCJ2 多流绑定、文件表与 UTF-16LE 中文文件名、隐式目录补齐、固实归档切片缓存）+ 裁剪 WASM 解码内核，支持 Copy、LZMA、LZMA2、PPMd、Deflate、Delta、BCJ（x86 / PPC / IA64 / ARM / ARMT / SPARC）与 BCJ2，复用 core `Limits` 的条目数 / 单条目 / 累计解压 / 压缩比限额；固实归档按目标条目所需的解码前缀校验解压上限（前缀超过 `maxZipTotalBytes` 时提示需解码至的大小）。不支持项：7z 加密头（抛 `ENCRYPTED`）、加密条目（树中标记“加密”、点击提示不支持）、BZip2 等未知编码器（按 `UNSUPPORTED_FORMAT` 提示编码器名）、分卷 `.7z.001`；首版不做 7z 稀疏容器（大文件按整包读取），仅只读预览、不提供解压导出。

RAR 与 7z 条目抽取经插件专用解压 Worker 执行（与解析共用 `worker.js`：整包 source 经握手后零拷贝移交、结果 transfer 回主线程，串行排队并丢弃过期结果，切换文件或销毁时取消未开始任务与终止 Worker；无 Worker 环境回退主线程同步抽取）。

构建体积参考（`pnpm build` 产物）：`dist/index.js` 约 373.6 KB（gzip 约 147.5 KB），`dist/worker.js` 约 463.3 KB（gzip 约 173.7 KB）；`@open-loom.com/fileviewer-element` 的 `dist/index.js` 约 15.0 KB（gzip 约 5.1 KB）。

重建 WASM 内核（开发期，需 zig / clang / emcc）：`pnpm --filter @open-loom.com/fileviewer-plugin-archive build:wasm`（等价于 `node packages/plugin-archive/wasm/build-7z-wasm.mjs`）。重建 7z 单测夹具（需 7zr 与 Python，安装 `py7zr`、`pyppmd`）：`node packages/plugin-archive/wasm/gen-fixtures.mjs`。

## 用法与文档

本包作为 OpenLoom FileViewer 的格式插件使用，既可被 `<openloom-fileviewer>` 按格式自动懒加载，也可在 `OpenLoomFileViewer` 中与 `@open-loom.com/fileviewer-core` 组合使用。

完整的安装、接入示例、支持格式与能力说明见 GitHub 仓库：

https://github.com/gtxmz/openloom-fileviewer

格式支持表以仓库根目录 `README.md` 为准，详细的元素级支持与已知限制见 `docs/support-matrix.md`。
