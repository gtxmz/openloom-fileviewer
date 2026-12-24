/**
 * 聚合包全量插件入口：导出全部格式插件对象与 `ALL_PLUGINS`（21 个格式插件 + core 内置 textPlugin，共 22 个）。
 * 用于编程式全量注册：`new OpenLoomFileViewer({ container, plugins: ALL_PLUGINS })`；
 * 只需 Web Component 时从主入口导入，保持插件按格式懒加载。
 */
import type { OpenLoomFileViewerPlugin } from "@open-loom.com/fileviewer-core";
import { textPlugin } from "@open-loom.com/fileviewer-core";
import { sheetPlugin } from "@open-loom.com/fileviewer-plugin-excel";
import { slidePlugin } from "@open-loom.com/fileviewer-plugin-ppt";
import { wordPlugin } from "@open-loom.com/fileviewer-plugin-word";
import { pdfPlugin } from "@open-loom.com/fileviewer-plugin-pdf";
import { imagePlugin } from "@open-loom.com/fileviewer-plugin-image";
import { archivePlugin } from "@open-loom.com/fileviewer-plugin-archive";
import { emailPlugin } from "@open-loom.com/fileviewer-plugin-email";
import { notebookPlugin } from "@open-loom.com/fileviewer-plugin-notebook";
import { mediaPlugin } from "@open-loom.com/fileviewer-plugin-media";
import { ofdPlugin } from "@open-loom.com/fileviewer-plugin-ofd";
import { xpsPlugin } from "@open-loom.com/fileviewer-plugin-xps";
import { sqlitePlugin } from "@open-loom.com/fileviewer-plugin-sqlite";
import { odfPlugin } from "@open-loom.com/fileviewer-plugin-odf";
import { epubPlugin } from "@open-loom.com/fileviewer-plugin-epub";
import { binaryPlugin } from "@open-loom.com/fileviewer-plugin-binary";
import { fontPlugin } from "@open-loom.com/fileviewer-plugin-font";
import { diagramPlugin } from "@open-loom.com/fileviewer-plugin-diagram";
import { meshPlugin } from "@open-loom.com/fileviewer-plugin-mesh";
import { dicomPlugin } from "@open-loom.com/fileviewer-plugin-dicom";
import { visioPlugin } from "@open-loom.com/fileviewer-plugin-visio";
import { cadPlugin } from "@open-loom.com/fileviewer-plugin-cad";

export * from "@open-loom.com/fileviewer-element";
export * from "@open-loom.com/fileviewer-core";
export {
  sheetPlugin,
  slidePlugin,
  wordPlugin,
  pdfPlugin,
  imagePlugin,
  archivePlugin,
  emailPlugin,
  notebookPlugin,
  mediaPlugin,
  ofdPlugin,
  xpsPlugin,
  sqlitePlugin,
  odfPlugin,
  epubPlugin,
  binaryPlugin,
  fontPlugin,
  diagramPlugin,
  meshPlugin,
  dicomPlugin,
  visioPlugin,
  cadPlugin
};

export const ALL_PLUGINS: OpenLoomFileViewerPlugin<any>[] = [
  sheetPlugin,
  slidePlugin,
  wordPlugin,
  pdfPlugin,
  imagePlugin,
  archivePlugin,
  emailPlugin,
  notebookPlugin,
  mediaPlugin,
  ofdPlugin,
  xpsPlugin,
  sqlitePlugin,
  odfPlugin,
  epubPlugin,
  binaryPlugin,
  fontPlugin,
  diagramPlugin,
  meshPlugin,
  dicomPlugin,
  visioPlugin,
  cadPlugin,
  textPlugin
];
