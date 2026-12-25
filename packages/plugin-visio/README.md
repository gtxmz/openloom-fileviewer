# @open-loom.com/fileviewer-plugin-visio

## 作用

OpenLoom FileViewer 的 Visio 插件，导出 `visioPlugin`：使用自研 VSDX（OPC + ShapeSheet）解析器解析绘图结构，并在主线程通过 Canvas 渲染器完成多页只读预览，支持母版继承、主题色、文本排版、图片与图元文件、背景页与缩放；打开时按文件保存的初始页、缩放与视口中心定位（读取 `visio/windows.xml` 与 `pages.xml`）。解析在 Worker 中执行，无 Worker 环境自动回退主线程。旧版二进制 `.vsd` 仅做结构识别并提示另存为 `.vsdx`。

## 用法与文档

本包作为 OpenLoom FileViewer 的格式插件使用，既可被 `<openloom-fileviewer>` 按格式自动懒加载，也可在 `OpenLoomFileViewer` 中与 `@open-loom.com/fileviewer-core` 组合使用。

完整的安装、接入示例、支持格式与能力说明见 GitHub 仓库：

https://github.com/gtxmz/openloom-fileviewer

格式支持表以仓库根目录 `README.md` 为准，详细的元素级支持与已知限制见 `docs/support-matrix.md`。
