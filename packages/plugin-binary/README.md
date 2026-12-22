# @open-loom.com/fileviewer-plugin-binary

## 作用

OpenLoom FileViewer 的二进制插件，导出 `binaryPlugin`：读取可执行文件与字节码的文件头信息（类型、架构、位数、段/节、导入表、版本等），并以浅色卡片键值表格展示。只做静态头信息解析，不执行文件内容；解析在 Worker 中执行，无 Worker 环境自动回退主线程。

## 用法与文档

本包作为 OpenLoom FileViewer 的格式插件使用，既可被 `<openloom-fileviewer>` 按格式自动懒加载，也可在 `OpenLoomFileViewer` 中与 `@open-loom.com/fileviewer-core` 组合使用。

完整的安装、接入示例与支持格式见 GitHub 仓库：

https://github.com/gtxmz/openloom-fileviewer
