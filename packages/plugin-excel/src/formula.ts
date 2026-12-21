/**
 * 工作簿公式求值接入层：把 core 的 FormulaEngine 挂到 WorkbookDoc 上。
 *
 * - 按需求值 + 结果缓存（memo）；依赖闭包由 getCell 递归自然展开
 * - 循环引用：命中 visiting 时返回 0（迭代一次）并 warn("sheet.formula") 一次
 * - 未覆盖函数 / 解析失败：回退到解析时保存的缓存值；无缓存才显示 #NAME? 并告警
 * - 数组公式：主格求值返回矩阵时按 ref 展开写入区域内单元格
 * - 条件格式 / 数据验证公式：以规则区域左上角为相对基准平移相对引用后求值
 */
import {
  FormulaEngine,
  formulaError,
  isFormulaError,
  isFormulaMatrix,
  parseFormula,
  shiftFormulaAst,
  type CellRangeRef,
  type FormulaHost,
  type FormulaMatrix,
  type FormulaScalar,
  type FormulaValue
} from "@open-loom.com/fileviewer-core";
import { formatCellValue } from "./numfmt";
import type { SheetCell, SheetData, SheetDataValidation, WorkbookDoc } from "./model";
import { parseRangeRef } from "./xlsx/refs";

type WarnFn = (code: string, message: string) => void;

const ERROR_CODES = new Set(["#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#N/A", "#NUM!"]);

interface CellSnapshot {
  v: string;
  type?: SheetCell["type"];
  raw?: number;
}

/** 渲染时复用同一份求值状态（含 memo 与名称解析），避免重复建引擎 */
const stateCache = new WeakMap<WorkbookDoc, WorkbookFormulas>();

function errOf(text: string): FormulaScalar {
  return ERROR_CODES.has(text) ? formulaError(text as Parameters<typeof formulaError>[0]) : formulaError("#VALUE!");
}

/** 去掉可能的前导 `=` 与 xlsx 未来函数前缀 `_xlfn.`（如 `_xlfn.IFS` → `IFS`） */
function normalizeFormula(src: string): string {
  return src.replace(/^=/, "").replace(/_xlfn\./gi, "");
}

export class WorkbookFormulas {
  private readonly doc: WorkbookDoc;
  private readonly warn?: WarnFn;
  private readonly memo = new Map<string, FormulaScalar>();
  private readonly visiting = new Set<string>();
  private readonly warned = new Set<string>();
  private readonly origCache = new Map<SheetCell, CellSnapshot>();
  private readonly engine: FormulaEngine;
  private readonly date1904: boolean;
  private unknownFn: string | null = null;

  constructor(doc: WorkbookDoc, warn?: WarnFn) {
    this.doc = doc;
    this.warn = warn;
    this.date1904 = doc.date1904 === true;
    // 预扫描全部公式单元格的原始缓存值（兜底用），必须在任何覆盖写之前
    for (const sheet of doc.sheets) {
      for (const rk of Object.keys(sheet.rows)) {
        const row = sheet.rows[Number(rk)];
        if (!row) continue;
        for (const ck of Object.keys(row)) {
          const cell = row[Number(ck)];
          if (cell && cell.f !== undefined) {
            const snap: CellSnapshot = { v: cell.v };
            if (cell.type !== undefined) snap.type = cell.type;
            if (cell.raw !== undefined) snap.raw = cell.raw;
            this.origCache.set(cell, snap);
          }
        }
      }
    }
    const host: FormulaHost = {
      date1904: this.date1904,
      sheetNames: () => this.doc.sheets.map(s => s.name),
      getCell: (sheet, r, c) => this.readCell(sheet, r, c),
      usedBounds: sheet => {
        const s = this.sheetOf(sheet);
        return { maxRow: s?.maxRow ?? 0, maxCol: s?.maxCol ?? 0 };
      },
      resolveName: (name, currentSheet) => this.resolveName(name, currentSheet),
      now: () => new Date()
    };
    this.engine = new FormulaEngine(host, {
      onUnknownFunction: name => {
        this.unknownFn = name;
      }
    });
  }

  /** 按名称（大小写不敏感）取工作表 */
  sheetOf(name: string): SheetData | undefined {
    const lc = name.toLowerCase();
    return this.doc.sheets.find(s => s.name.toLowerCase() === lc);
  }

  private sheetIndexOf(name: string): number {
    const lc = name.toLowerCase();
    return this.doc.sheets.findIndex(s => s.name.toLowerCase() === lc);
  }

  private cellLabel(sheet: string, r: number, c: number): string {
    let n = c + 1;
    let col = "";
    while (n > 0) {
      const rem = (n - 1) % 26;
      col = String.fromCharCode(65 + rem) + col;
      n = Math.floor((n - 1) / 26);
    }
    return `${sheet}!${col}${r + 1}`;
  }

  private warnOnce(key: string, message: string): void {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    this.warn?.("sheet.formula", message);
  }

  /** 单元格当前值转公式标量（区域引用读取用） */
  private scalarOfCell(cell: SheetCell | undefined): FormulaScalar {
    if (!cell) return null;
    if (cell.type === "n") {
      if (typeof cell.raw === "number" && Number.isFinite(cell.raw)) return cell.raw;
      const t = cell.v.trim();
      if (t === "") return null;
      const n = Number(t);
      return Number.isFinite(n) ? n : null;
    }
    if (cell.type === "b") return cell.v === "TRUE" || cell.v.toLowerCase() === "true" || cell.v === "1";
    if (cell.type === "e") return errOf(cell.v);
    if (cell.type === "s" || cell.type === "str") return cell.v;
    if (cell.v === "") return null;
    if (typeof cell.raw === "number" && Number.isFinite(cell.raw)) return cell.raw;
    return cell.v;
  }

  private scalarOfSnapshot(snap: CellSnapshot): FormulaScalar {
    const pseudo: SheetCell = { v: snap.v };
    if (snap.type !== undefined) pseudo.type = snap.type;
    if (snap.raw !== undefined) pseudo.raw = snap.raw;
    return this.scalarOfCell(pseudo);
  }

  /** 公式单元格原始缓存值（解析文件时的 v 缓存）；没有缓存返回 null */
  origCacheOf(cell: SheetCell): FormulaScalar {
    const snap = this.origCache.get(cell);
    if (!snap) return null;
    if (snap.v === "" && snap.raw === undefined && snap.type !== "b" && snap.type !== "e") return null;
    return this.scalarOfSnapshot(snap);
  }

  private keyOf(sheet: string, r: number, c: number): string {
    return `${sheet.toLowerCase()}:${r}:${c}`;
  }

  /** FormulaHost.getCell：普通格直接读值；公式格触发按需求值 */
  private readCell(sheet: string, r: number, c: number): FormulaScalar {
    const s = this.sheetOf(sheet);
    if (!s) return null;
    if (r < 0 || c < 0) return null;
    const cell = s.rows?.[r]?.[c];
    if (!cell) return null;
    if (cell.f === undefined || cell.fType === "dataTable") return this.scalarOfCell(cell);
    const key = this.keyOf(s.name, r, c);
    if (this.memo.has(key)) return this.memo.get(key) as FormulaScalar;
    return this.evaluateCell(s, r, c);
  }

  /** 按需求值某公式单元格（标量），结果写入 memo；失败时按缓存兜底 */
  evaluateCell(sheet: SheetData, r: number, c: number): FormulaScalar {
    const cell = sheet.rows?.[r]?.[c];
    if (!cell) return null;
    if (cell.f === undefined || cell.fType === "dataTable") return this.scalarOfCell(cell);
    const key = this.keyOf(sheet.name, r, c);
    const hit = this.memo.get(key);
    if (hit !== undefined) return hit;
    if (this.visiting.has(key)) {
      this.warnOnce(`cycle:${key}`, `公式存在循环引用，已按 0 迭代一次：${this.cellLabel(sheet.name, r, c)}`);
      return 0;
    }
    this.visiting.add(key);
    this.unknownFn = null;
    let value: FormulaScalar;
    let parseFailed = false;
    try {
      value = this.engine.evaluateScalar(normalizeFormula(cell.f), { sheet: sheet.name, row: r, col: c });
    } catch {
      value = formulaError("#NAME?");
      parseFailed = true;
    }
    const unknown = this.unknownFn;
    this.unknownFn = null;
    this.visiting.delete(key);

    // 未覆盖函数 / 解析失败 / 未知名称 → 回退缓存值；无缓存才显示 #NAME?
    if (isFormulaError(value) && value.error === "#NAME?" && (unknown !== null || parseFailed)) {
      const fallback = this.origCacheOf(cell);
      const label = this.cellLabel(sheet.name, r, c);
      if (fallback !== null) {
        if (unknown !== null) this.warnOnce(`unknown:${unknown}`, `公式函数 ${unknown} 暂不支持，已使用缓存值（${label}）`);
        else if (parseFailed) this.warnOnce(`parse:${key}`, `公式无法解析，已使用缓存值（${label}）`);
        value = fallback;
      } else if (unknown !== null) {
        this.warnOnce(`unknown:${unknown}`, `公式函数 ${unknown} 暂不支持，且无缓存值，显示 #NAME?（${label}）`);
      } else {
        this.warnOnce(`parse:${key}`, `公式无法解析或引用未知名称，且无缓存值，显示 #NAME?（${label}）`);
      }
    }
    this.memo.set(key, value);
    return value;
  }

  /** 原始求值结果（可能为矩阵）：数组公式主格展开用 */
  evaluateValue(sheet: SheetData, r: number, c: number): FormulaValue {
    const cell = sheet.rows?.[r]?.[c];
    if (!cell || cell.f === undefined) return cell ? this.scalarOfCell(cell) : null;
    this.unknownFn = null;
    try {
      return this.engine.evaluate(normalizeFormula(cell.f), { sheet: sheet.name, row: r, col: c });
    } catch {
      return formulaError("#NAME?");
    } finally {
      this.unknownFn = null;
    }
  }

  private fmtOf(cell: SheetCell): string | undefined {
    const fmts = this.doc.formats;
    if (!fmts) return undefined;
    return fmts[cell.s ?? 0];
  }

  /** 将标量结果写入单元格：套用数字格式并更新 type/raw/v */
  applyScalar(cell: SheetCell, value: FormulaScalar): void {
    if (isFormulaError(value)) {
      cell.v = value.error;
      cell.type = "e";
      delete cell.raw;
      return;
    }
    if (value === null) {
      cell.v = "";
      cell.type = "str";
      delete cell.raw;
      return;
    }
    if (typeof value === "number") {
      cell.type = "n";
      cell.raw = value;
      cell.v = formatCellValue(value, this.fmtOf(cell), { date1904: this.date1904 });
      return;
    }
    if (typeof value === "boolean") {
      cell.v = value ? "TRUE" : "FALSE";
      cell.type = "b";
      delete cell.raw;
      return;
    }
    cell.v = value;
    cell.type = "str";
    delete cell.raw;
  }

  /** 定义名称解析：先局部名称（当前表）再工作簿级；返回标量或待求值公式 */
  private resolveName(name: string, currentSheet: string): { source: string; sheet?: string } | FormulaScalar | undefined {
    const defs = this.doc.definedNames;
    if (!defs || defs.length === 0) return undefined;
    const lc = name.toLowerCase();
    const idx = this.sheetIndexOf(currentSheet);
    let def = idx >= 0 ? defs.find(d => d.name.toLowerCase() === lc && d.localSheetId === idx) : undefined;
    if (!def) def = defs.find(d => d.name.toLowerCase() === lc && d.localSheetId === undefined);
    if (!def) return undefined;
    const f = def.formula.trim();
    const targetSheet = def.localSheetId !== undefined ? this.doc.sheets[def.localSheetId]?.name : undefined;
    if (f === "") return null;
    if (f.startsWith('"') && f.endsWith('"') && f.length >= 2) return f.slice(1, -1).replace(/""/g, '"');
    if (/^TRUE$/i.test(f)) return true;
    if (/^FALSE$/i.test(f)) return false;
    if (ERROR_CODES.has(f.toUpperCase())) return formulaError(f.toUpperCase() as Parameters<typeof formulaError>[0]);
    const asNum = Number(f);
    if (f !== "" && Number.isFinite(asNum)) return asNum;
    return { source: f, sheet: targetSheet };
  }

  /**
   * 以规则区域左上角 (baseRow, baseCol) 为相对基准，在当前格 (row, col) 求值任意公式。
   * 条件格式 / 数据验证的公式型规则用此入口（相对引用按基准偏移平移）。
   */
  evaluateAt(sheetName: string, formula: string, baseRow: number, baseCol: number, row: number, col: number): FormulaValue {
    const s = this.sheetOf(sheetName);
    const sheet = s?.name ?? sheetName;
    this.unknownFn = null;
    try {
      const ast = parseFormula(normalizeFormula(formula));
      const shifted = baseRow === row && baseCol === col ? ast : shiftFormulaAst(ast, row - baseRow, col - baseCol);
      const value = this.engine.evaluate(shifted, { sheet, row, col });
      return value;
    } catch {
      return formulaError("#NAME?");
    } finally {
      this.unknownFn = null;
    }
  }

  /** 公式求值结果转布尔（条件格式 expression 规则） */
  evaluateBoolAt(sheetName: string, formula: string, baseRow: number, baseCol: number, row: number, col: number): boolean {
    let v = this.evaluateAt(sheetName, formula, baseRow, baseCol, row, col);
    if (isFormulaMatrix(v)) v = v.rows[0]?.[0] ?? null;
    if (isFormulaError(v) || v === null) return false;
    if (typeof v === "boolean") return v;
    if (typeof v === "number") return v !== 0;
    const t = v.trim();
    if (t === "" ) return false;
    if (/^TRUE$/i.test(t)) return true;
    if (/^FALSE$/i.test(t)) return false;
    const n = Number(t);
    return Number.isFinite(n) ? n !== 0 : false;
  }

  /** 公式求值结果转数值（cellIs / cfvo formula 用）；非数值返回 undefined */
  evaluateNumberAt(sheetName: string, formula: string, baseRow: number, baseCol: number, row: number, col: number): number | undefined {
    let v = this.evaluateAt(sheetName, formula, baseRow, baseCol, row, col);
    if (isFormulaMatrix(v)) v = v.rows[0]?.[0] ?? null;
    if (isFormulaError(v) || v === null) return undefined;
    if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
    if (typeof v === "boolean") return v ? 1 : 0;
    const n = Number(v.trim());
    return v.trim() !== "" && Number.isFinite(n) ? n : undefined;
  }
}

function ensureRow(sheet: SheetData, r: number): Record<number, SheetCell> {
  if (!sheet.rows[r]) sheet.rows[r] = {};
  return sheet.rows[r];
}

/**
 * 对工作簿全部公式单元格求值并写回显示结果（数组公式按 ref 展开矩阵结果）。
 * 幂等性：以解析时保存的原始缓存值作为兜底快照，重复调用结果一致。
 */
export function evaluateWorkbookFormulas(doc: WorkbookDoc, warn?: WarnFn): WorkbookFormulas {
  const state = new WorkbookFormulas(doc, warn);

  // 收集公式单元格（先快照列表，避免数组展开时边遍历边新增）
  const targets: Array<{ sheet: SheetData; r: number; c: number; cell: SheetCell }> = [];
  for (const sheet of doc.sheets) {
    for (const rk of Object.keys(sheet.rows)) {
      const r = Number(rk);
      const row = sheet.rows[r];
      if (!row) continue;
      for (const ck of Object.keys(row)) {
        const c = Number(ck);
        const cell = row[c];
        if (cell && cell.f !== undefined && cell.f !== "") targets.push({ sheet, r, c, cell });
      }
    }
  }

  for (const { sheet, r, c, cell } of targets) {
    if (cell.fType === "dataTable") continue;
    const range = cell.fType === "array" && cell.fRef ? parseRangeRef(cell.fRef) : null;
    if (range && (range.r1 !== range.r2 || range.c1 !== range.c2)) {
      // 多单元格数组公式：主格求值可能返回矩阵，按 ref 区域展开
      const value = state.evaluateValue(sheet, r, c);
      if (isFormulaMatrix(value)) {
        const m: FormulaMatrix = value;
        const rows = range.r2 - range.r1 + 1;
        const cols = range.c2 - range.c1 + 1;
        for (let i = 0; i < rows; i++) {
          for (let j = 0; j < cols; j++) {
            const rr = range.r1 + i;
            const cc = range.c1 + j;
            const target = rr === r && cc === c ? cell : ensureTargetCell(sheet, rr, cc, cell);
            const scalar = m.rows[i]?.[j] ?? null;
            state.applyScalar(target, scalar);
          }
        }
        continue;
      }
      const scalar = state.evaluateCell(sheet, r, c);
      state.applyScalar(cell, scalar);
      continue;
    }
    const scalar = state.evaluateCell(sheet, r, c);
    state.applyScalar(cell, scalar);
  }
  stateCache.set(doc, state);
  return state;
}

function ensureTargetCell(sheet: SheetData, r: number, c: number, master: SheetCell): SheetCell {
  let cell = sheet.rows[r]?.[c];
  if (!cell) {
    cell = { v: "" };
    if (master.s !== undefined) cell.s = master.s;
    ensureRow(sheet, r)[c] = cell;
  }
  return cell;
}

/** 取工作簿公式状态（渲染阶段复用；未求值时新建一个按需求值的状态） */
export function getWorkbookFormulas(doc: WorkbookDoc, warn?: WarnFn): WorkbookFormulas {
  const hit = stateCache.get(doc);
  if (hit) return hit;
  const state = new WorkbookFormulas(doc, warn);
  stateCache.set(doc, state);
  return state;
}

function pushText(v: FormulaValue, out: string[]): void {
  if (isFormulaMatrix(v)) {
    for (const row of v.rows) {
      for (const item of row) pushScalarText(item, out);
    }
    return;
  }
  pushScalarText(v, out);
}

function pushScalarText(v: FormulaScalar, out: string[]): void {
  if (v === null || isFormulaError(v)) return;
  if (typeof v === "number") {
    out.push(formatCellValue(v, undefined));
    return;
  }
  if (typeof v === "boolean") {
    out.push(v ? "TRUE" : "FALSE");
    return;
  }
  if (v !== "") out.push(v);
}

/** 解析数据验证的可选列表（显式 listItems 直接返回；listRef 区域引用/公式经求值展开为文本数组） */
export function resolveDvList(doc: WorkbookDoc, sheet: SheetData, dv: SheetDataValidation): string[] | undefined {
  if (dv.listItems && dv.listItems.length > 0) return dv.listItems;
  if (!dv.listRef) return undefined;
  const state = getWorkbookFormulas(doc);
  const value = state.evaluateAt(sheet.name, dv.listRef, 0, 0, 0, 0);
  const out: string[] = [];
  pushText(value, out);
  return out.length > 0 ? out : undefined;
}

/** 将区域引用转为字符串标签（调试/告警用） */
export function rangeLabel(ref: CellRangeRef): string {
  return `${ref.sheet}!R${ref.r1 + 1}C${ref.c1 + 1}:R${ref.r2 + 1}C${ref.c2 + 1}`;
}
