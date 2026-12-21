/** 图表引用回填：按 ref 公式（如 Sheet1!$B$2:$B$4 / 'Sheet 1'!$A$1）从工作表单元格取值（xlsx / xls 共用） */
import { clearChartIssue, type ChartSpec } from "@open-loom.com/fileviewer-core";
import type { SheetCell, SheetData } from "./model";
import { decodeCellRef } from "./xlsx/refs";

interface ParsedChartRef {
  sheet?: string;
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

/** 解析图表引用公式（如 Sheet1!$B$2:$B$4 / 'Sheet 1'!$A$1）为区域 */
function parseChartRef(ref: string | undefined): ParsedChartRef | undefined {
  if (!ref) return undefined;
  let text = ref.trim();
  let sheet: string | undefined;
  const bang = text.lastIndexOf("!");
  if (bang >= 0) {
    sheet = text.slice(0, bang).trim();
    text = text.slice(bang + 1).trim();
    if (sheet.startsWith("'") && sheet.endsWith("'") && sheet.length >= 2) {
      sheet = sheet.slice(1, -1).replace(/''/g, "'");
    }
    if (!sheet) sheet = undefined;
  }
  text = text.replace(/\$/g, "");
  if (!/^[A-Za-z]+\d+(:[A-Za-z]+\d+)?$/.test(text)) return undefined;
  const parts = text.split(":");
  const a = decodeCellRef(parts[0]);
  const b = parts.length > 1 ? decodeCellRef(parts[1]) : a;
  return {
    sheet,
    r1: Math.min(a.r, b.r),
    c1: Math.min(a.c, b.c),
    r2: Math.max(a.r, b.r),
    c2: Math.max(a.c, b.c)
  };
}

/** 按区域读取单元格（行优先展开；缺失格为 undefined；上限 maxCells 防整列引用） */
function readRefCells(
  byName: Map<string, SheetData>,
  owner: SheetData,
  ref: string | undefined,
  maxCells = 1024
): (SheetCell | undefined)[] | undefined {
  const p = parseChartRef(ref);
  if (!p) return undefined;
  const sheet = p.sheet ? byName.get(p.sheet.toLowerCase()) : owner;
  if (!sheet) return undefined;
  const colsSpan = p.c2 - p.c1 + 1;
  if (colsSpan > maxCells) return undefined;
  const maxRows = Math.max(1, Math.floor(maxCells / colsSpan));
  const rEnd = Math.min(p.r2, p.r1 + maxRows - 1);
  const out: (SheetCell | undefined)[] = [];
  for (let r = p.r1; r <= rEnd; r++) {
    const row = sheet.rows[r];
    for (let c = p.c1; c <= p.c2; c++) out.push(row?.[c]);
  }
  return out;
}

function cellNumber(c: SheetCell | undefined): number | null {
  if (!c) return null;
  if (typeof c.raw === "number" && Number.isFinite(c.raw)) return c.raw;
  if (c.type === "b") return c.v === "TRUE" || c.v === "true" || c.v === "1" ? 1 : 0;
  if (c.type === "e" || c.type === "str" || c.type === "s") {
    const n = Number(c.v);
    return c.v.trim() !== "" && Number.isFinite(n) && c.type === "str" ? n : null;
  }
  const n = Number(c.v);
  return c.v.trim() !== "" && Number.isFinite(n) ? n : null;
}

function fillSeriesNumbers(
  ser: { values: (number | null)[] },
  ref: string | undefined,
  byName: Map<string, SheetData>,
  owner: SheetData
): boolean {
  if (ser.values.some(v => v !== null && Number.isFinite(v))) return false;
  const cells = readRefCells(byName, owner, ref);
  if (!cells || !cells.some(c => c !== undefined)) return false;
  const values = cells.map(cellNumber);
  if (!values.some(v => v !== null)) return false;
  ser.values = values;
  return true;
}

function fillOneChart(spec: ChartSpec, byName: Map<string, SheetData>, owner: SheetData): void {
  let changed = false;
  for (const ser of spec.series) {
    const r = ser.ref;
    if (!r) continue;
    if (!ser.name && r.nameF) {
      const cells = readRefCells(byName, owner, r.nameF, 1);
      const v = cells?.[0]?.v;
      if (v !== undefined && v !== "") {
        ser.name = v;
        changed = true;
      }
    }
    if (r.valF && fillSeriesNumbers(ser, r.valF, byName, owner)) changed = true;
    if (r.xF) {
      if (!ser.x || !ser.x.some(v => v !== null && Number.isFinite(v))) {
        const cells = readRefCells(byName, owner, r.xF);
        if (cells && cells.some(c => c !== undefined)) {
          const xs = cells.map(cellNumber);
          if (xs.some(v => v !== null)) {
            ser.x = xs;
            changed = true;
          }
        }
      }
    }
    if (r.catF && (!ser.cats || !ser.cats.some(v => v !== null && v !== undefined))) {
      const cells = readRefCells(byName, owner, r.catF);
      if (cells && cells.some(c => c !== undefined)) {
        const cats = cells.map(c => (c && c.v !== "" ? c.v : null));
        if (cats.some(v => v !== null)) {
          ser.cats = cats;
          changed = true;
        }
      }
    }
  }
  if (!spec.cats) {
    const firstCats = spec.series.find(s => s.cats && s.cats.length > 0)?.cats;
    if (firstCats) spec.cats = firstCats;
  }
  if (changed) {
    const allHaveData =
      spec.series.length > 0 &&
      spec.series.every(s => s.values.some(v => v !== null && Number.isFinite(v)));
    if (allHaveData) clearChartIssue(spec, "chart.data");
  }
}

/** 对全部工作表上的浮动图表（以及整页图表工作表）做引用回填（缓存缺失时按 ref 从单元格补数据） */
export function fillChartRefData(sheets: SheetData[]): void {
  const byName = new Map<string, SheetData>();
  for (const s of sheets) byName.set(s.name.toLowerCase(), s);
  for (const owner of sheets) {
    for (const chart of owner.charts ?? []) fillOneChart(chart.spec, byName, owner);
    if (owner.chartSheet) fillOneChart(owner.chartSheet, byName, owner);
  }
}
