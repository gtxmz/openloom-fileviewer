import { TEXT_PLUGIN_FORMATS } from "@open-loom.com/fileviewer-core";

/** 页面顶部按类别简述支持的格式（完整扩展名列表以各插件 formats 为准） */
export const OFFICE_FORMATS_BRIEF = "Office 文档类（Word / Excel / PowerPoint / OpenDocument / CSV / RTF）";
export const PDF_FORMATS_BRIEF = "PDF 文档类（PDF / AI）";
export const ARCHIVE_FORMATS_BRIEF = "压缩包类（ZIP / RAR / 7Z / TAR / GZ / TGZ）";
export const EMAIL_NOTEBOOK_FORMATS_BRIEF = "邮件与笔记本（EML / IPYNB）";
export const MEDIA_FORMATS_BRIEF = "音视频类（MP3 / WAV / OGG / FLAC / M4A / AAC / MP4 / WebM / MOV 等）";
export const FIXED_DOC_FORMATS_BRIEF = "版式文档类（OFD / XPS）";
export const DATABASE_FORMATS_BRIEF = "数据库类（SQLite）";
export const EPUB_FORMATS_BRIEF = "电子书类（EPUB）";
export const BINARY_FORMATS_BRIEF = "可执行与字节码类（EXE / DLL / SO / WASM / CLASS 等）";
export const FONT_FORMATS_BRIEF = "字体类（TTF / OTF / WOFF）";
export const DIAGRAM_FORMATS_BRIEF = "图表类（drawio / XMind / Excalidraw / BPMN）";
export const DICOM_FORMATS_BRIEF = "医疗影像类（DICOM）";
export const MESH_FORMATS_BRIEF = "3D 模型类（OBJ / STL / glTF / GLB）";
export const VISIO_FORMATS_BRIEF = "Visio 绘图类（VSDX / VSSX / VSTX 等）";
export const CAD_FORMATS_BRIEF = "CAD 图纸类（DXF / DWG）";
export const TEXT_FORMATS_BRIEF = "文本类（TXT / JSON / 配置 / SQL / 日志 / Markdown / 源码等）";
export const IMAGE_FORMATS_BRIEF = "图片类（PNG / JPEG / GIF / BMP / WebP / SVG / ICO / TIFF / PSD / TGA / 图元文件等）";

/** imagePlugin 的格式扩展名（element 包未导出，此处与插件格式保持同步；main.ts 直接取 imagePlugin.formats） */
export const IMAGE_FORMATS: readonly string[] = [
  "png", "jpg", "jpeg", "jpe", "jfif", "gif", "bmp", "webp", "svg", "ico", "cur",
  "tif", "tiff", "emf", "wmf", "pict", "pct", "avif", "psd", "tga"
];

export interface BriefGroup {
  formats: readonly string[];
  brief: string;
}

/** 全部分类简述分组（需与 element 内置懒加载规格保持同步） */
export const FORMAT_BRIEF_GROUPS: readonly BriefGroup[] = [
  {
    formats: [
      "xlsx", "xlsb", "xls", "csv", "xlsm", "xltx", "xltm",
      "pptx", "ppt", "pptm", "potm", "potx", "ppsx", "pps",
      "docx", "doc", "rtf", "docm", "dotx", "dotm",
      "odt", "ods", "odp"
    ],
    brief: OFFICE_FORMATS_BRIEF
  },
  { formats: ["pdf", "ai"], brief: PDF_FORMATS_BRIEF },
  { formats: IMAGE_FORMATS, brief: IMAGE_FORMATS_BRIEF },
  { formats: ["zip", "rar", "7z", "tar", "gz", "tgz"], brief: ARCHIVE_FORMATS_BRIEF },
  { formats: ["eml", "ipynb"], brief: EMAIL_NOTEBOOK_FORMATS_BRIEF },
  {
    formats: ["mp3", "wav", "ogg", "oga", "opus", "flac", "m4a", "aac", "weba", "mp4", "m4v", "webm", "mov", "ogv"],
    brief: MEDIA_FORMATS_BRIEF
  },
  { formats: ["ofd", "xps", "oxps"], brief: FIXED_DOC_FORMATS_BRIEF },
  { formats: ["sqlite", "sqlite3", "db", "s3db"], brief: DATABASE_FORMATS_BRIEF },
  { formats: ["epub"], brief: EPUB_FORMATS_BRIEF },
  { formats: ["exe", "dll", "so", "dylib", "wasm", "class", "sys", "ocx", "node"], brief: BINARY_FORMATS_BRIEF },
  { formats: ["ttf", "otf", "woff"], brief: FONT_FORMATS_BRIEF },
  { formats: ["drawio", "dio", "xmind", "excalidraw", "bpmn"], brief: DIAGRAM_FORMATS_BRIEF },
  { formats: ["dcm", "dicom"], brief: DICOM_FORMATS_BRIEF },
  { formats: ["vsdx", "vsdm", "vssx", "vssm", "vstx", "vstm"], brief: VISIO_FORMATS_BRIEF },
  { formats: ["dxf", "dwg"], brief: CAD_FORMATS_BRIEF },
  { formats: ["obj", "stl", "gltf", "glb"], brief: MESH_FORMATS_BRIEF },
  { formats: TEXT_PLUGIN_FORMATS, brief: TEXT_FORMATS_BRIEF }
];

/** 将一组格式替换为类别简述（首项出现处就地替换，保持原有展示顺序） */
export function briefFormats(formats: readonly string[], groups: readonly BriefGroup[]): string[] {
  const briefByFormat = new Map<string, string>();
  for (const group of groups) {
    for (const ext of group.formats) briefByFormat.set(ext, group.brief);
  }
  const out: string[] = [];
  const emitted = new Set<string>();
  for (const ext of formats) {
    const brief = briefByFormat.get(ext);
    if (!brief) {
      out.push(ext);
      continue;
    }
    if (emitted.has(brief)) continue;
    emitted.add(brief);
    out.push(brief);
  }
  return out;
}
