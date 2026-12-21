import type { SheetMerge } from "../model";

/** 解析单元格引用如 "AB12" → 0-based 行列 */
export function decodeCellRef(ref: string): { r: number; c: number } {
  let c = 0;
  let i = 0;
  for (; i < ref.length; i++) {
    const code = ref.charCodeAt(i);
    if (code >= 65 && code <= 90) c = c * 26 + (code - 64);
    else if (code >= 97 && code <= 122) c = c * 26 + (code - 96);
    else break;
  }
  let r = 0;
  for (; i < ref.length; i++) {
    const code = ref.charCodeAt(i);
    if (code >= 48 && code <= 57) r = r * 10 + (code - 48);
    else break;
  }
  return { r: Math.max(0, r - 1), c: Math.max(0, c - 1) };
}

/** 0-based 列号 → 列字母（0 → "A"，26 → "AA"） */
export function encodeColName(index: number): string {
  let n = index;
  let out = "";
  while (n >= 0) {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  }
  return out;
}

/** "A1:B2" 或 "A1" → SheetMerge (0-based, 含端点)；非法返回 null */
export function parseRangeRef(ref: string | undefined): SheetMerge | null {
  if (!ref) return null;
  const t = ref.trim().replace(/\$/g, "");
  if (!t) return null;
  const parts = t.split(":");
  const p1 = decodeCellRef(parts[0]);
  const p2 = parts.length > 1 ? decodeCellRef(parts[1]) : p1;
  return {
    r1: Math.min(p1.r, p2.r),
    c1: Math.min(p1.c, p2.c),
    r2: Math.max(p1.r, p2.r),
    c2: Math.max(p1.c, p2.c)
  };
}

/** sqref（空格分隔的多个区域，如 "A1:B2 D1"）→ 矩形列表 */
export function parseSqref(sqref: string | undefined): SheetMerge[] {
  if (!sqref) return [];
  const out: SheetMerge[] = [];
  for (const part of sqref.trim().split(/\s+/)) {
    if (!part) continue;
    const m = parseRangeRef(part);
    if (m) out.push(m);
  }
  return out;
}
