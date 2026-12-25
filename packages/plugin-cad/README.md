# @open-loom.com/fileviewer-plugin-cad

## 作用

OpenLoom FileViewer 的 CAD 插件，导出 `cadPlugin`：使用自研 DXF 文本组码解析器与 DWG（R13–R2018，AC1012–AC1032）二进制只读解析器解析二维图纸，并在主线程通过 Canvas 渲染器完成缩放、拖动平移与只读预览，支持图层颜色 / 线宽 / 虚线 / 可见性、圆弧 / 椭圆弧 / 多段线凸度 / 样条求值、HATCH 边界近似填充、DIMENSION 匿名块展开、POLYLINE 网格（按 M/N 行优先展开网格线）与多面网格（按面记录索引绘制面轮廓）、LEADER 引线与 MLINE 多线（按顶点斜接参数展开）、POINT / RAY / XLINE / TOLERANCE、INSERT 的 ATTRIB 属性文字、MESH、HELIX、MULTILEADER、ACAD_TABLE（优先匿名块，缺块时 DXF 回退网格与单元格文字）与文字近似排版。外部位图底图、ACIS 三维实体、OLE 对象、SHAPE、纸空间 VIEWPORT、WIPEOUT 遮罩与无代理图形自定义实体属于合理不支持范围，跳过并提示。R2004 及以上版本通过 AC18 / AC21 容器解压后读取现代类表、句柄表与字符串流。高于 R2018 的未知版本会先按 R2018 规则兼容尝试解析，失败时仅识别并提示；已加密的 DWG 仅识别并提示，不抛出错误。解析在 Worker 中执行，无 Worker 环境自动回退主线程。

## 用法与文档

本包作为 OpenLoom FileViewer 的格式插件使用，既可被 `<openloom-fileviewer>` 按格式自动懒加载，也可在 `OpenLoomFileViewer` 中与 `@open-loom.com/fileviewer-core` 组合使用。

完整的安装、接入示例、支持格式与能力说明见 GitHub 仓库：

https://github.com/gtxmz/openloom-fileviewer

格式支持表以仓库根目录 `README.md` 为准，详细的元素级支持与已知限制见 `docs/support-matrix.md`。
