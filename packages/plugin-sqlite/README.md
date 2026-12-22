# @open-loom.com/fileviewer-plugin-sqlite

## 作用

OpenLoom FileViewer 的 SQLite 插件，导出 `sqlitePlugin`：使用纯 JavaScript 实现的只读 SQLite 文件解析器，在 Worker 中读取数据库文件头、`sqlite_master` 表结构与各用户表的记录（B-tree、记录与溢出页解析），并在主线程以表格形式只读浏览，支持多表切换、每页 500 行分页浏览与截断提示。解析在 Worker 中执行，无 Worker 环境自动回退主线程。

## 用法与文档

本包作为 OpenLoom FileViewer 的格式插件使用，既可被 `<openloom-fileviewer>` 按格式自动懒加载，也可在 `OpenLoomFileViewer` 中与 `@open-loom.com/fileviewer-core` 组合使用。

完整的安装、接入示例、支持格式与能力说明见 GitHub 仓库：

https://github.com/gtxmz/openloom-fileviewer

格式支持表以仓库根目录 `README.md` 为准，详细的元素级支持与已知限制见 `docs/support-matrix.md`。
