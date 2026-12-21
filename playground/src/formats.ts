/** 文本 / 图片扩展名过多，页面顶部只简述类别（完整列表以各插件 formats 为准） */
export const TEXT_FORMATS_BRIEF = "文本类（TXT / JSON / 配置 / SQL / 日志 / Markdown / 源码等）";
export const IMAGE_FORMATS_BRIEF = "图片类（PNG / JPEG / GIF / BMP / WebP / SVG / ICO / TIFF / 图元文件等）";

/** imagePlugin 的格式扩展名（element 包未导出，此处与插件格式保持同步；main.ts 直接取 imagePlugin.formats） */
export const IMAGE_FORMATS: readonly string[] = [
  "png", "jpg", "jpeg", "jpe", "jfif", "gif", "bmp", "webp", "svg", "ico", "cur",
  "tif", "tiff", "emf", "wmf", "pict", "pct", "avif"
];

export interface BriefGroup {
  formats: readonly string[];
  brief: string;
}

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
