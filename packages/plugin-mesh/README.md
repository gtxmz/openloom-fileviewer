# @open-loom.com/fileviewer-plugin-mesh

## 作用

OpenLoom FileViewer 的三维模型插件，导出 `meshPlugin`：在 Worker 中解析模型几何（顶点坐标与三角面索引），在主线程通过原生 WebGL 完成只读交互预览，支持拖拽旋转、滚轮缩放与双击复位。无 WebGL 环境会降级为占位提示，不抛错。

## 用法与文档

本包作为 OpenLoom FileViewer 的格式插件使用，既可被 `<openloom-fileviewer>` 按格式自动懒加载，也可在 `OpenLoomFileViewer` 中与 `@open-loom.com/fileviewer-core` 组合使用。

完整的安装、接入示例、支持格式与能力说明见 GitHub 仓库：

https://github.com/gtxmz/openloom-fileviewer

格式支持表以仓库根目录 `README.md` 为准，详细的元素级支持与已知限制见 `docs/support-matrix.md`。
