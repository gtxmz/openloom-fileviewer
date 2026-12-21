# @open-loom.com/fileviewer-plugin-archive

## 作用

OpenLoom FileViewer 的压缩包插件，导出 `archivePlugin`：解析压缩包目录结构，并在主线程渲染左侧目录树与右侧预览区，点击包内文件按需解压后交给宿主内嵌预览渲染。解析在 Worker 中执行，无 Worker 环境自动回退主线程。

本包内联了由官方 unRAR 6.1.7 源码编译的 WASM（经 MIT 许可的 `node-unrar-js` 打包），按 unRAR 许可仅用于解压用途。

## 用法与文档

本包作为 OpenLoom FileViewer 的格式插件使用，既可被 `<openloom-fileviewer>` 按格式自动懒加载，也可在 `OpenLoomFileViewer` 中与 `@open-loom.com/fileviewer-core` 组合使用。

完整的安装、接入示例、支持格式与能力说明见 GitHub 仓库：

https://github.com/gtxmz/openloom-fileviewer

格式支持表以仓库根目录 `README.md` 为准，详细的元素级支持与已知限制见 `docs/support-matrix.md`。
