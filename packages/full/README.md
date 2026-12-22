# @open-loom.com/fileviewer-full

## 作用

OpenLoom FileViewer 的聚合包：只需安装这一个包，即可使用全部支持格式。它依赖 `@open-loom.com/fileviewer-core`、`@open-loom.com/fileviewer-element` 与全部 20 个格式插件包，本身是薄导出层：

- 主入口 `@open-loom.com/fileviewer-full`：导入即注册 `<openloom-fileviewer>`，并重导出 element / core 的 API；不静态引入插件对象，Web Component 仍按格式懒加载命中的插件。
- 子入口 `@open-loom.com/fileviewer-full/all`：重导出 20 个格式插件对象、core 内置的 `textPlugin` 与 `ALL_PLUGINS` 数组，用于编程式全量注册。

## 安装

```bash
pnpm add @open-loom.com/fileviewer-full
```

## 用法

Web Component（推荐）：

```ts
import "@open-loom.com/fileviewer-full"; // 导入即注册 <openloom-fileviewer>
```

```html
<openloom-fileviewer src="./demo.docx" style="display: block; height: 600px"></openloom-fileviewer>
```

编程式全量插件：

```ts
import { ALL_PLUGINS, OpenLoomFileViewer } from "@open-loom.com/fileviewer-full/all";

const viewer = new OpenLoomFileViewer({
  container: "#viewer",
  plugins: ALL_PLUGINS
});
```

`ALL_PLUGINS` 包含 20 个格式插件与 core 内置 `textPlugin`，共 21 个。

如需只安装部分格式插件包，请使用 `@open-loom.com/fileviewer-element` 并按需安装对应插件包。

## 文档

完整的安装、接入示例、支持格式与能力说明见 GitHub 仓库：

https://github.com/gtxmz/openloom-fileviewer

格式支持表以仓库根目录 `README.md` 为准，详细的元素级支持与已知限制见 `docs/support-matrix.md`。
