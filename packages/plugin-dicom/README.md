# @open-loom.com/fileviewer-plugin-dicom

## 作用

OpenLoom FileViewer 的医疗影像插件，导出 `dicomPlugin`：解析医疗数位影像（DICOM）文件为统一模型，读取标签元数据并在主线程用 Canvas 以只读方式渲染像素，提供帧切换、窗位/窗宽调整与元数据面板。解析在 Worker 中执行，无 Worker 环境自动回退主线程。

## 用法与文档

本包作为 OpenLoom FileViewer 的格式插件使用，既可被 `<openloom-fileviewer>` 按格式自动懒加载，也可在 `OpenLoomFileViewer` 中与 `@open-loom.com/fileviewer-core` 组合使用。

完整的安装、接入示例、支持格式与能力说明见 GitHub 仓库：

https://github.com/gtxmz/openloom-fileviewer

格式支持表以仓库根目录 `README.md` 为准，详细的元素级支持与已知限制见 `docs/support-matrix.md`。
