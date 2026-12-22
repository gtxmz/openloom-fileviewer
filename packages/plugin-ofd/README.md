# @open-loom.com/fileviewer-plugin-ofd

## 作用

OpenLoom FileViewer 的 OFD 插件，导出 `ofdPlugin`：解析 OFD 版式文档的容器结构与页面内容，并在主线程通过 Canvas 渲染器完成连续滚动多页只读预览，支持缩放。解析在 Worker 中执行，无 Worker 环境自动回退主线程。

## 用法与文档

本包作为 OpenLoom FileViewer 的格式插件使用，既可被 `<openloom-fileviewer>` 按格式自动懒加载，也可在 `OpenLoomFileViewer` 中与 `@open-loom.com/fileviewer-core` 组合使用。

完整的安装、接入示例与能力说明见 GitHub 仓库：

https://github.com/gtxmz/openloom-fileviewer
