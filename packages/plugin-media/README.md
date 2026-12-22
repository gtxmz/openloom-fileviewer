# @open-loom.com/fileviewer-plugin-media

## 作用

OpenLoom FileViewer 的媒体插件，导出 `mediaPlugin`：识别音频与视频文件的容器格式，并在主线程使用浏览器原生媒体元素完成只读播放预览（不自动播放，原生控件隐藏下载按钮；浏览器无法解码时给出可读提示，不提供下载入口）。解析在 Worker 中执行，无 Worker 环境自动回退主线程。

## 用法与文档

本包作为 OpenLoom FileViewer 的格式插件使用，既可被 `<openloom-fileviewer>` 按格式自动懒加载，也可在 `OpenLoomFileViewer` 中与 `@open-loom.com/fileviewer-core` 组合使用。

完整的安装、接入示例与支持格式见 GitHub 仓库：

https://github.com/gtxmz/openloom-fileviewer
