import { parseXml, type XmlElement, type ZipArchive } from "@open-loom.com/fileviewer-core";
import type { SheetComment } from "../model";
import { decodeCellRef } from "./refs";

function collectText(el: XmlElement): string {
  let s = "";
  for (const child of el.children) {
    if (child.local === "t") s += child.text;
    else s += collectText(child);
  }
  return s;
}

/** 解析 xl/comments*.xml 为批注列表 */
export function parseComments(zip: ZipArchive, path: string): SheetComment[] {
  const root = parseXml(zip.read(path));
  const authors = root.find("authors")?.findAll("author").map(a => a.text) ?? [];
  const out: SheetComment[] = [];
  for (const c of root.find("commentList")?.findAll("comment") ?? []) {
    const ref = c.attr("ref");
    if (!ref) continue;
    const pos = decodeCellRef(ref);
    const authorId = Number(c.attr("authorId") ?? 0);
    const textEl = c.find("text");
    const text = textEl ? collectText(textEl) : "";
    out.push({ r: pos.r, c: pos.c, author: authors[authorId] ?? "", text });
  }
  return out;
}
