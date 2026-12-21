/**
 * OOXML DrawingML 形状引导线（gd）公式求值。
 * 公式语法为前缀表达式：顶层函数名后跟若干参数（参数为数字、常量或引导线变量）。
 * 角度类函数的单位与 OOXML 一致：1 度 = 60000（21600000 = 360°）。
 */

export type GuideEnv = Record<string, number>;

export interface GuideFormula {
  name: string;
  fmla: string;
}

const ANGLE_UNIT = 60000;
const RAD_TO_ANGLE = ANGLE_UNIT * (180 / Math.PI);
const ANGLE_TO_RAD = Math.PI / (180 * ANGLE_UNIT);

/** 角度制（60000 分之一度）正弦/余弦/正切 */
export function guideSin(angleUnits: number): number {
  return Math.sin(angleUnits * ANGLE_TO_RAD);
}
export function guideCos(angleUnits: number): number {
  return Math.cos(angleUnits * ANGLE_TO_RAD);
}
export function guideTan(angleUnits: number): number {
  return Math.tan(angleUnits * ANGLE_TO_RAD);
}

const ATOM_RE = /^[A-Za-z0-9_.]+$/;

/** 分词：数字 / 标识符 / 运算型函数名（* /、+-、+/） */
export function tokenizeGuideFormula(fmla: string): (number | string)[] {
  const out: (number | string)[] = [];
  let i = 0;
  const s = fmla;
  while (i < s.length) {
    const ch = s[i];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i++;
      continue;
    }
    // 运算型前缀函数名
    if ((ch === "*" && s[i + 1] === "/") || ((ch === "+" || ch === "-") && (s[i + 1] === "-" || s[i + 1] === "/"))) {
      out.push(s.slice(i, i + 2));
      i += 2;
      continue;
    }
    // 数字（可带符号与小数、指数）
    if (ch === "." || (ch >= "0" && ch <= "9") || ((ch === "-" || ch === "+") && (s[i + 1] === "." || (s[i + 1] >= "0" && s[i + 1] <= "9")))) {
      let j = i + 1;
      while (j < s.length && ((s[j] >= "0" && s[j] <= "9") || s[j] === ".")) j++;
      if (s[j] === "e" || s[j] === "E") {
        let k = j + 1;
        if (s[k] === "+" || s[k] === "-") k++;
        if (s[k] >= "0" && s[k] <= "9") {
          while (k < s.length && s[k] >= "0" && s[k] <= "9") k++;
          j = k;
        }
      }
      out.push(Number(s.slice(i, j)));
      i = j;
      continue;
    }
    if (/[A-Za-z0-9_]/.test(ch)) {
      let j = i + 1;
      while (j < s.length && /[A-Za-z0-9_]/.test(s[j])) j++;
      out.push(s.slice(i, j));
      i = j;
      continue;
    }
    // 未知符号跳过
    i++;
  }
  return out;
}

function atomValue(tok: number | string, env: GuideEnv): number {
  if (typeof tok === "number") return tok;
  if (tok === "pi") return Math.PI;
  const v = env[tok];
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/**
 * 求值单条 gd 公式。
 * 支持：val / abs / sqrt / sin / cos / tan / at2 / max / min / pin / mod / cat2 / sat2 / if / pi
 * 以及变参运算型前缀函数 `* /`（交替乘除）、`+ -`（交替加减）、`+/`（首加余除）。
 */
export function evalGuideFormula(fmla: string, env: GuideEnv): number {
  const tokens = tokenizeGuideFormula(fmla);
  if (tokens.length === 0) return 0;
  const head = tokens[0];
  if (typeof head === "number") return head;
  const args = tokens.slice(1);
  const values = (): number[] => args.map(t => atomValue(t, env));
  const v = values();
  switch (head) {
    case "val":
      return v[0] ?? 0;
    case "abs":
      return Math.abs(v[0] ?? 0);
    case "sqrt":
      return Math.sqrt(Math.max(0, v[0] ?? 0));
    case "sin":
      return guideSin(v[0] ?? 0);
    case "cos":
      return guideCos(v[0] ?? 0);
    case "tan":
      return guideTan(v[0] ?? 0);
    case "at2": {
      // at2 x y → atan2(y, x)，返回角度单位（60000/度）
      const angle = Math.atan2(v[1] ?? 0, v[0] ?? 0);
      return angle * RAD_TO_ANGLE;
    }
    case "cat2": {
      // x * cos(atan2(z, y))
      const x = v[0] ?? 0;
      const y = v[1] ?? 0;
      const z = v[2] ?? 0;
      return x * Math.cos(Math.atan2(z, y));
    }
    case "sat2": {
      const x = v[0] ?? 0;
      const y = v[1] ?? 0;
      const z = v[2] ?? 0;
      return x * Math.sin(Math.atan2(z, y));
    }
    case "max":
      return Math.max(v[0] ?? 0, v[1] ?? 0);
    case "min":
      return Math.min(v[0] ?? 0, v[1] ?? 0);
    case "pin": {
      const lo = v[0] ?? 0;
      const val = v[1] ?? 0;
      const hi = v[2] ?? 0;
      return val < lo ? lo : val > hi ? hi : val;
    }
    case "mod": {
      // 向量模：sqrt(x² + y² + z²)
      const x = v[0] ?? 0;
      const y = v[1] ?? 0;
      const z = v[2] ?? 0;
      return Math.sqrt(x * x + y * y + z * z);
    }
    case "if":
      return (v[0] ?? 0) !== 0 ? (v[1] ?? 0) : (v[2] ?? 0);
    case "*/": {
      // 交替 * /：a * b / c * d ...
      if (v.length === 0) return 0;
      let acc = v[0];
      for (let i = 1; i < v.length; i++) {
        if (i % 2 === 1) acc *= v[i];
        else acc = v[i] === 0 ? 0 : acc / v[i];
      }
      return acc;
    }
    case "+-": {
      // 交替 + -：a + b - c + d ...
      if (v.length === 0) return 0;
      let acc = v[0];
      for (let i = 1; i < v.length; i++) {
        if (i % 2 === 1) acc += v[i];
        else acc -= v[i];
      }
      return acc;
    }
    case "+/": {
      // (a + b + ...) / 最后一个参数
      if (v.length < 3) return v[0] ?? 0;
      const div = v[v.length - 1];
      let sum = 0;
      for (let i = 0; i < v.length - 1; i++) sum += v[i];
      return div === 0 ? 0 : sum / div;
    }
    default:
      // 未知函数名按变量处理
      return atomValue(head, env);
  }
}

/** 依序求值一组引导线公式，后定义的引导线可引用先定义的引导线 */
export function resolveGuideFormulas(formulas: readonly GuideFormula[], base: GuideEnv): GuideEnv {
  const env: GuideEnv = { ...base };
  for (const g of formulas) {
    env[g.name] = evalGuideFormula(g.fmla, env);
  }
  return env;
}

/** 形状几何基础变量：w/h 与 OOXML 规范内置引导线 */
export function shapeBaseEnv(w: number, h: number): GuideEnv {
  const ss = Math.min(w, h);
  const ls = Math.max(w, h);
  return {
    w,
    h,
    l: 0,
    t: 0,
    r: w,
    b: h,
    hc: w / 2,
    vc: h / 2,
    wd2: w / 2,
    hd2: h / 2,
    wd4: w / 4,
    hd4: h / 4,
    wd8: w / 8,
    hd8: h / 8,
    wd16: w / 16,
    hd16: h / 16,
    wd32: w / 32,
    hd32: h / 32,
    ss,
    ls,
    ssd2: ss / 2,
    ssd4: ss / 4,
    ssd6: ss / 6,
    ssd8: ss / 8,
    ssd16: ss / 16,
    ssd32: ss / 32,
    cd2: 10800000,
    cd4: 5400000,
    cd8: 2700000,
    "3cd4": 16200000,
    "3cd8": 8100000,
    "5cd8": 13500000,
    "7cd8": 18900000,
    pi: Math.PI
  };
}

export function isGuideAtomToken(tok: string): boolean {
  return ATOM_RE.test(tok);
}
