import { parseNum, type XmlElement } from "@open-loom.com/fileviewer-core";
import type { SheetCfRule, SheetCfRuleType, SheetConditionalFormatting } from "../model";
import { parseSqref } from "./refs";

type ColorOf = (el: XmlElement | undefined | null) => string | undefined;

const VALID_TYPES = new Set<string>([
  "cellIs",
  "expression",
  "colorScale",
  "dataBar",
  "iconSet",
  "top10",
  "aboveAverage",
  "duplicateValues",
  "uniqueValues",
  "containsText",
  "notContainsText",
  "beginsWith",
  "endsWith",
  "containsBlanks",
  "notContainsBlanks",
  "containsErrors",
  "notContainsErrors",
  "timePeriod"
]);

function boolAttr(el: XmlElement, name: string): boolean | undefined {
  const v = el.attr(name);
  if (v === undefined) return undefined;
  return v === "1" || v === "true";
}

function parseRule(el: XmlElement, colorOf: ColorOf): SheetCfRule | null {
  const type = el.attr("type") ?? "";
  if (!VALID_TYPES.has(type)) return null;
  const rule: SheetCfRule = {
    type: type as SheetCfRuleType,
    priority: parseNum(el.attr("priority"), 0)
  };
  const op = el.attr("operator");
  if (op) rule.operator = op;
  const dxfId = el.attr("dxfId");
  if (dxfId !== undefined) rule.dxfId = parseNum(dxfId, -1);
  const stop = el.attr("stopIfTrue");
  if (stop === "1" || stop === "true") rule.stopIfTrue = true;
  const formulas = el.findAll("formula").map(f => f.text);
  if (formulas.length > 0) rule.formulas = formulas;
  const text = el.attr("text");
  if (text !== undefined) rule.text = text;
  const rank = el.attr("rank");
  if (rank !== undefined) rule.rank = parseNum(rank, 10);
  const percent = boolAttr(el, "percent");
  if (percent !== undefined) rule.percent = percent;
  const bottom = boolAttr(el, "bottom");
  if (bottom !== undefined) rule.bottom = bottom;
  const above = boolAttr(el, "aboveAverage");
  if (above !== undefined) rule.aboveAverage = above;
  const eqAvg = boolAttr(el, "equalAverage");
  if (eqAvg !== undefined) rule.equalAverage = eqAvg;
  const stdDev = el.attr("stdDev");
  if (stdDev !== undefined) rule.stdDev = parseNum(stdDev, 0);
  const timePeriod = el.attr("timePeriod");
  if (timePeriod) rule.timePeriod = timePeriod;

  // OOXML 中 colorScale / dataBar / iconSet 的 cfvo 与颜色位于同名子元素内
  const scope = el.find("colorScale") ?? el.find("dataBar") ?? el.find("iconSet") ?? el;
  const cfvos = scope.findAll("cfvo").map(v => {
    const o: { type: string; val?: string } = { type: v.attr("type") ?? "min" };
    const val = v.attr("val");
    if (val !== undefined) o.val = val;
    return o;
  });
  if (cfvos.length > 0) rule.cfvo = cfvos;

  if (type === "colorScale") {
    rule.colors = scope
      .findAll("color")
      .map(c => colorOf(c))
      .filter((c): c is string => Boolean(c));
  } else if (type === "dataBar") {
    const c = scope.find("color");
    const color = c ? colorOf(c) : undefined;
    if (color) rule.barColor = color;
  } else if (type === "iconSet") {
    rule.iconSet = scope.attr("iconSet") ?? el.attr("iconSet") ?? "3TrafficLights1";
    const showVal = boolAttr(scope, "showValue");
    if (showVal !== undefined) rule.showValue = showVal;
  }
  return rule;
}

/** 解析工作表里的全部 <conditionalFormatting> 节点 */
export function parseConditionalFormatting(
  root: XmlElement,
  colorOf: ColorOf
): SheetConditionalFormatting[] {
  const out: SheetConditionalFormatting[] = [];
  for (const cfEl of root.findAll("conditionalFormatting")) {
    const ranges = parseSqref(cfEl.attr("sqref"));
    if (ranges.length === 0) continue;
    const rules: SheetCfRule[] = [];
    for (const rEl of cfEl.findAll("cfRule")) {
      const r = parseRule(rEl, colorOf);
      if (r) rules.push(r);
    }
    if (rules.length > 0) out.push({ ranges, rules });
  }
  return out;
}
