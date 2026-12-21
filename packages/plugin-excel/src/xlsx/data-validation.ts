import type { XmlElement } from "@open-loom.com/fileviewer-core";
import type { SheetDataValidation, SheetDvType } from "../model";
import { parseSqref } from "./refs";

const DV_TYPES = new Set<string>(["whole", "decimal", "list", "date", "time", "textLength", "custom", "none"]);

function boolAttr(el: XmlElement, name: string): boolean | undefined {
  const v = el.attr(name);
  if (v === undefined) return undefined;
  return v === "1" || v === "true";
}

/** 解析工作表里的全部 <dataValidation> 节点 */
export function parseDataValidations(root: XmlElement): SheetDataValidation[] {
  const out: SheetDataValidation[] = [];
  const container = root.find("dataValidations");
  const els = container ? container.findAll("dataValidation") : root.findAll("dataValidation");
  for (const el of els) {
    const ranges = parseSqref(el.attr("sqref"));
    if (ranges.length === 0) continue;
    const rawType = el.attr("type") ?? "none";
    const type = (DV_TYPES.has(rawType) ? rawType : "none") as SheetDvType;
    const dv: SheetDataValidation = { ranges, type };
    const op = el.attr("operator");
    if (op) dv.operator = op;
    const f1 = el.find("formula1")?.text;
    const f2 = el.find("formula2")?.text;
    if (f1 !== undefined && f1 !== "") {
      if (type === "list") {
        const t = f1.trim();
        if (t.startsWith('"') && t.endsWith('"') && t.length >= 2) {
          dv.listItems = t
            .slice(1, -1)
            .split(",")
            .map(s => s.trim());
        } else {
          dv.listRef = f1;
        }
      } else {
        dv.formula1 = f1;
      }
    }
    if (f2 !== undefined && f2 !== "") dv.formula2 = f2;
    const allowBlank = boolAttr(el, "allowBlank");
    if (allowBlank !== undefined) dv.allowBlank = allowBlank;
    const showDropDown = boolAttr(el, "showDropDown");
    if (showDropDown !== undefined) dv.showDropDown = showDropDown;
    const showInputMessage = boolAttr(el, "showInputMessage");
    if (showInputMessage !== undefined) dv.showInputMessage = showInputMessage;
    const promptTitle = el.attr("promptTitle");
    if (promptTitle !== undefined) dv.promptTitle = promptTitle;
    const prompt = el.attr("prompt");
    if (prompt !== undefined) dv.prompt = prompt;
    const error = el.attr("error");
    if (error !== undefined) dv.error = error;
    out.push(dv);
  }
  return out;
}

