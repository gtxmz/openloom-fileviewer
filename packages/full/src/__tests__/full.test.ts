// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { ALL_PLUGINS, sheetPlugin, textPlugin } from "../all";
import {
  OPEN_LOOM_FILEVIEWER_TAG,
  OpenLoomFileViewer,
  OpenLoomFileViewerElement,
  textPlugin as coreTextPlugin
} from "../index";

const EXPECTED_PLUGIN_NAMES = [
  "sheet", "slide", "word", "pdf", "image", "archive", "email", "notebook",
  "media", "ofd", "xps", "sqlite", "odf", "epub", "binary", "font", "diagram", "mesh", "dicom", "visio", "cad", "text"
];

describe("fileviewer-full 聚合包", () => {
  it("主入口注册 <openloom-fileviewer> 并重导出 element / core API", () => {
    expect(OPEN_LOOM_FILEVIEWER_TAG).toBe("openloom-fileviewer");
    expect(customElements.get("openloom-fileviewer")).toBe(OpenLoomFileViewerElement);
    expect(typeof OpenLoomFileViewer).toBe("function");
    expect(coreTextPlugin.name).toBe("text");
  });

  it("/all 导出全部格式插件与 ALL_PLUGINS（含 core 内置 textPlugin）", () => {
    expect(ALL_PLUGINS).toHaveLength(22);
    expect(ALL_PLUGINS.map(p => p.name)).toEqual(EXPECTED_PLUGIN_NAMES);
    expect(new Set(ALL_PLUGINS.map(p => p.name)).size).toBe(22);
    expect(sheetPlugin.name).toBe("sheet");
    expect(textPlugin).toBe(coreTextPlugin);
    expect(ALL_PLUGINS).toContain(textPlugin);
  });
});
