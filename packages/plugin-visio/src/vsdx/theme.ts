/** Visio 主题解析：读取 theme*.xml 中的 DrawingML 配色方案 */
import type { XmlElement } from "@open-loom.com/fileviewer-core";
import { DEFAULT_THEME_COLORS, type ThemeColors } from "./color";

function colorValue(el: XmlElement | undefined): string | undefined {
  if (!el) return undefined;
  const srgb = el.find("srgbClr") ?? el.findAll("srgbClr")[0];
  if (srgb) {
    const v = (srgb.attr("val") ?? "").trim();
    if (/^[0-9a-fA-F]{6}$/.test(v)) return "#" + v.toUpperCase();
  }
  const sys = el.find("sysClr") ?? el.findAll("sysClr")[0];
  if (sys) {
    const v = (sys.attr("lastClr") ?? "").trim();
    if (/^[0-9a-fA-F]{6}$/.test(v)) return "#" + v.toUpperCase();
    const name = (sys.attr("val") ?? "").toLowerCase();
    if (name === "windowtext") return "#000000";
    if (name === "window") return "#FFFFFF";
  }
  return undefined;
}

function schemeSlot(scheme: XmlElement, name: string): string | undefined {
  const slot = scheme.find(name);
  if (slot) return colorValue(slot);
  // 兼容带前缀的写法
  const all = scheme.findAll(name);
  return colorValue(all[0]);
}

/** 解析主题根节点（a:theme / a:themeElements/a:clrScheme 等）；失败返回 undefined */
export function parseThemeXml(root: XmlElement | undefined): ThemeColors | undefined {
  if (!root) return undefined;
  const findDeep = (el: XmlElement, local: string): XmlElement | undefined => {
    for (const c of el.children) {
      if (c.local === local) return c;
      const inner = findDeep(c, local);
      if (inner) return inner;
    }
    return undefined;
  };
  const scheme = findDeep(root, "clrScheme");
  if (!scheme) return undefined;
  const dk1 = schemeSlot(scheme, "dk1");
  const lt1 = schemeSlot(scheme, "lt1");
  const dk2 = schemeSlot(scheme, "dk2");
  const lt2 = schemeSlot(scheme, "lt2");
  const accents: string[] = [];
  for (let i = 1; i <= 6; i++) {
    const c = schemeSlot(scheme, "accent" + i);
    accents.push(c ?? DEFAULT_THEME_COLORS.accent[i - 1]);
  }
  const hlink = schemeSlot(scheme, "hlink") ?? DEFAULT_THEME_COLORS.hlink;
  const folHlink = schemeSlot(scheme, "folHlink") ?? DEFAULT_THEME_COLORS.folHlink;
  if (!dk1 && !lt1 && !dk2 && !lt2 && accents.every((a, i) => a === DEFAULT_THEME_COLORS.accent[i])) {
    return undefined;
  }
  return {
    dk1: dk1 ?? DEFAULT_THEME_COLORS.dk1,
    lt1: lt1 ?? DEFAULT_THEME_COLORS.lt1,
    dk2: dk2 ?? DEFAULT_THEME_COLORS.dk2,
    lt2: lt2 ?? DEFAULT_THEME_COLORS.lt2,
    accent: accents,
    hlink,
    folHlink
  };
}
