# @open-loom.com/fileviewer-plugin-font

## 作用

OpenLoom FileViewer 的字体插件，导出 `fontPlugin`：解析字体文件（TTF / OTF / WOFF）的表目录与元数据（字体名称、版本、字重、unitsPerEm、字形数、Unicode 字符覆盖），并在主线程展示元数据卡片、可编辑文本预览与字符表网格。解析在 Worker 中执行，无 Worker 环境自动回退主线程；预览字体通过 FontFace API 加载，不支持时降级为系统字体并告警 `font.load`。

## 用法与文档

本包作为 OpenLoom FileViewer 的格式插件使用，既可被 `<openloom-fileviewer>` 按格式自动懒加载，也可在 `OpenLoomFileViewer` 中与 `@open-loom.com/fileviewer-core` 组合使用。

完整的安装、接入示例、支持格式与能力说明见 GitHub 仓库：

https://github.com/gtxmz/openloom-fileviewer

格式支持表以仓库根目录 `README.md` 为准，详细的元素级支持与已知限制见 `docs/support-matrix.md`。
