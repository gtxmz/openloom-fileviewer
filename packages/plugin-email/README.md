# @open-loom.com/fileviewer-plugin-email

## 作用

OpenLoom FileViewer 的邮件插件，导出 `emailPlugin`、`PLUGIN_FORMATS`、`detectEmail`、`parseEmail`、`createEmailRenderer` 与模型类型 `EmailDoc`。解析阶段在 Worker 中自行实现 MIME 解析（头部折行与 RFC 2047 编码字解码、multipart 递归、base64 / quoted-printable 传输编码、多字符集解码），输出可结构化克隆的纯数据模型；渲染阶段在主线程展示信头、正文（HTML 正文放入禁用脚本与外部资源的沙箱 iframe，内嵌 `cid:` 图片转为 data URL）以及附件下载列表。无 Worker 环境自动回退主线程。

## 用法与文档

本包作为 OpenLoom FileViewer 的格式插件使用，既可被 `<openloom-fileviewer>` 按格式自动懒加载，也可在 `OpenLoomFileViewer` 中与 `@open-loom.com/fileviewer-core` 组合使用。

完整的安装、接入示例、支持格式与能力说明见 GitHub 仓库：

https://github.com/gtxmz/openloom-fileviewer

格式支持表以仓库根目录 `README.md` 为准，详细的元素级支持与已知限制见 `docs/support-matrix.md`。
