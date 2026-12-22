# @open-loom.com/fileviewer-plugin-notebook

## 作用

OpenLoom FileViewer 的交互式笔记本插件，导出 `notebookPlugin`、`PLUGIN_FORMATS`、`detectNotebook`、`parseNotebook`、`createNotebookRenderer` 与模型类型 `NotebookDoc`。解析阶段在 Worker 中对笔记本 JSON 做校验与归一化（合并多行源码、解析 stream / text / error / image 输出、按限额截断并告警），输出可结构化克隆的纯数据模型；渲染阶段在主线程按单元格顺序展示 Markdown 内容（复用 core 的 `renderMarkdownToElement`）、带语法高亮的代码块与各类输出（图片经 `host.assets.resolve` 懒加载）。无 Worker 环境自动回退主线程。

## 用法与文档

本包作为 OpenLoom FileViewer 的格式插件使用，既可被 `<openloom-fileviewer>` 按格式自动懒加载，也可在 `OpenLoomFileViewer` 中与 `@open-loom.com/fileviewer-core` 组合使用。

完整的安装、接入示例、支持格式与能力说明见 GitHub 仓库：

https://github.com/gtxmz/openloom-fileviewer

格式支持表以仓库根目录 `README.md` 为准，详细的元素级支持与已知限制见 `docs/support-matrix.md`。
