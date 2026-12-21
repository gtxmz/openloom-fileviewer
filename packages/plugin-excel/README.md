# @open-loom.com/fileviewer-plugin-excel

## 作用

OpenLoom FileViewer 的表格插件，导出 `sheetPlugin`：将电子表格文件解析为工作簿模型，并在主线程通过虚拟滚动表格渲染器完成只读预览。解析在 Worker 中执行，无 Worker 环境自动回退主线程。

## 用法与文档

本包作为 OpenLoom FileViewer 的格式插件使用，既可被 `<openloom-fileviewer>` 按格式自动懒加载，也可在 `OpenLoomFileViewer` 中与 `@open-loom.com/fileviewer-core` 组合使用。

完整的安装、接入示例、支持格式与能力说明见 GitHub 仓库：

https://github.com/gtxmz/openloom-fileviewer

格式支持表以仓库根目录 `README.md` 为准，详细的元素级支持与已知限制见 `docs/support-matrix.md`。
