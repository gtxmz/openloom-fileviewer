# @open-loom.com/fileviewer-plugin-odf

## 作用

OpenLoom FileViewer 的 OpenDocument 插件，导出 `odfPlugin`：在 Worker 中解析 OpenDocument 包内的 `content.xml` 等 XML，提取正文块、工作表矩阵与幻灯片页面文本，在主线程以只读 DOM 视图渲染（纸张文档 / 工作表网格 / 幻灯片卡片）。无 Worker 环境自动回退主线程。

## 用法与文档

本包作为 OpenLoom FileViewer 的格式插件使用，既可被 `<openloom-fileviewer>` 按格式自动懒加载，也可在 `OpenLoomFileViewer` 中与 `@open-loom.com/fileviewer-core` 组合使用。

完整的安装、接入示例、支持格式与能力说明见 GitHub 仓库：

https://github.com/gtxmz/openloom-fileviewer

格式支持表以仓库根目录 `README.md` 为准，详细的元素级支持与已知限制见 `docs/support-matrix.md`。
