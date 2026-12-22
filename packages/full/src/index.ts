/**
 * OpenLoom FileViewer 聚合包主入口：注册 `<openloom-fileviewer>` 并重导出 element / core 的 API。
 * 不静态引入格式插件对象，Web Component 仍按格式懒加载命中的插件；全量插件对象见 `@open-loom.com/fileviewer-full/all`。
 */
import "@open-loom.com/fileviewer-element";
export * from "@open-loom.com/fileviewer-element";
export * from "@open-loom.com/fileviewer-core";
export { default } from "@open-loom.com/fileviewer-element";
