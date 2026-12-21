/** Office 文档单位换算：渲染基准为 CSS px（96dpi） */
export const EMU_PER_INCH = 914400;
export const EMU_PER_PX = 9525;
export const TWIPS_PER_INCH = 1440;
export const TWIPS_PER_PX = 15;
export const PT_PER_INCH = 72;

export function ptToPx(pt: number): number {
  return (pt * 96) / 72;
}

export function pxToPt(px: number): number {
  return (px * 72) / 96;
}

export function emuToPx(emu: number): number {
  return emu / EMU_PER_PX;
}

/** twip（1/20 磅）→ px */
export function twipToPx(tw: number): number {
  return tw / 15;
}

/** 半磅（w:sz 字号单位）→ px */
export function halfPtToPx(hp: number): number {
  return (hp / 2) * (96 / 72);
}

/** 八分之一磅（边框线宽单位）→ px */
export function eighthPtToPx(ep: number): number {
  return (ep / 8) * (96 / 72);
}

export function inchToPx(inch: number): number {
  return inch * 96;
}

export function cmToPx(cm: number): number {
  return (cm / 2.54) * 96;
}

export function mmToPx(mm: number): number {
  return (mm / 25.4) * 96;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function parseNum(v: string | undefined | null, fallback = 0): number {
  if (v === undefined || v === null || v === "") return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}
