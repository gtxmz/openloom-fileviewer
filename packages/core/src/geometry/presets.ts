/**
 * OOXML 预设形状（presetShapeDefinitions）全量几何表。
 * 每项包含默认调整值（avLst）、引导线公式（gdLst）与路径命令（M/L/C/Q/A/Z，A 为 DrawingML arcTo）。
 * 路径命令坐标可以是数字或 gd 公式字符串；由 resolvePresetGeometry 按实际形状尺寸求值并展开为 PathCmd[]。
 */

import { evalGuideFormula, resolveGuideFormulas, shapeBaseEnv, type GuideEnv, type GuideFormula } from "./guide";
import {
  arcToBeziers,
  pathBounds,
  scaleMatrix,
  transformPath,
  type Bounds,
  type PathCmd
} from "./path";

export type PresetCoord = number | string;

export type PresetPathCommand =
  | { c: "M"; x: PresetCoord; y: PresetCoord }
  | { c: "L"; x: PresetCoord; y: PresetCoord }
  | { c: "C"; x1: PresetCoord; y1: PresetCoord; x2: PresetCoord; y2: PresetCoord; x: PresetCoord; y: PresetCoord }
  | { c: "Q"; x1: PresetCoord; y1: PresetCoord; x: PresetCoord; y: PresetCoord }
  | { c: "A"; wR: PresetCoord; hR: PresetCoord; stAng: PresetCoord; swAng: PresetCoord }
  | { c: "Z" };

export interface PresetPathDef {
  /** 是否填充（缺省 true；fill="none" 时为 false） */
  fill?: boolean;
  /** 是否描边（缺省 true） */
  stroke?: boolean;
  extrusionOk?: boolean;
  cmds: PresetPathCommand[];
}

export interface PresetShapeDef {
  avLst?: GuideFormula[];
  gdLst?: GuideFormula[];
  paths: PresetPathDef[];
  textRect?: { l: PresetCoord; t: PresetCoord; r: PresetCoord; b: PresetCoord };
  /** 线条类形状：仅描边不填充 */
  line?: boolean;
}

/* ───────────────────────── 定义辅助 ───────────────────────── */

const gd = (name: string, fmla: string): GuideFormula => ({ name, fmla });
const av = (name: string, val: number): GuideFormula => ({ name, fmla: `val ${val}` });

const M = (x: PresetCoord, y: PresetCoord): PresetPathCommand => ({ c: "M", x, y });
const L = (x: PresetCoord, y: PresetCoord): PresetPathCommand => ({ c: "L", x, y });
const C = (
  x1: PresetCoord,
  y1: PresetCoord,
  x2: PresetCoord,
  y2: PresetCoord,
  x: PresetCoord,
  y: PresetCoord
): PresetPathCommand => ({ c: "C", x1, y1, x2, y2, x, y });
const Q = (x1: PresetCoord, y1: PresetCoord, x: PresetCoord, y: PresetCoord): PresetPathCommand => ({ c: "Q", x1, y1, x, y });
const A = (wR: PresetCoord, hR: PresetCoord, stAng: PresetCoord, swAng: PresetCoord): PresetPathCommand => ({
  c: "A",
  wR,
  hR,
  stAng,
  swAng
});
const Z: PresetPathCommand = { c: "Z" };

type Pt = [PresetCoord, PresetCoord];

const polyCmds = (pts: Pt[]): PresetPathCommand[] => [M(pts[0][0], pts[0][1]), ...pts.slice(1).map(p => L(p[0], p[1])), Z];
const poly = (pts: Pt[], opts: Omit<PresetPathDef, "cmds"> = {}): PresetPathDef => ({ ...opts, cmds: polyCmds(pts) });
const P = (cmds: PresetPathCommand[], opts: Omit<PresetPathDef, "cmds"> = {}): PresetPathDef => ({ ...opts, cmds });

/** 0..1000 归一化坐标 → 宽度公式字符串（结果 = w * v / 1000） */
const uw = (v: number): string => `*/ w ${v} 1000`;
/** 0..1000 归一化坐标 → 高度公式字符串（结果 = h * v / 1000） */
const uh = (v: number): string => `*/ h ${v} 1000`;

/* ───────────────────────── 基础几何生成器 ───────────────────────── */

function roundRectDef(adjDefault = 16667): PresetShapeDef {
  return {
    avLst: [av("adj", adjDefault)],
    gdLst: [
      gd("a", "pin 0 adj 50000"),
      gd("r", "*/ ss a 100000"),
      gd("x1", "*/ ss a 100000"),
      gd("x2", "+- w 0 r"),
      gd("y1", "*/ ss a 100000"),
      gd("y2", "+- h 0 r")
    ],
    paths: [
      P([
        M("r", 0),
        L("x2", 0),
        A("r", "r", 16200000, 5400000),
        L("w", "r"),
        L("w", "y2"),
        A("r", "r", 0, 5400000),
        L("x2", "h"),
        L("r", "h"),
        A("r", "r", 5400000, 5400000),
        L(0, "y2"),
        L(0, "r"),
        A("r", "r", 10800000, 5400000),
        Z
      ])
    ]
  };
}

/** 正多边形（外接椭圆，顶点朝上；偶数边可选择平顶） */
function regularPolygonDef(n: number, flatTop: boolean): PresetShapeDef {
  const gdLst: GuideFormula[] = [];
  const cmds: PresetPathCommand[] = [];
  for (let k = 0; k < n; k++) {
    const deg = -90 + (360 * k) / n + (flatTop ? 180 / n : 0);
    const rad = (deg * Math.PI) / 180;
    const cosK = Math.round(Math.cos(rad) * 100000);
    const sinK = Math.round(Math.sin(rad) * 100000);
    gdLst.push(gd(`dx${k}`, `*/ w ${cosK} 200000`));
    gdLst.push(gd(`x${k}`, `+- hc dx${k} 0`));
    gdLst.push(gd(`dy${k}`, `*/ h ${sinK} 200000`));
    gdLst.push(gd(`y${k}`, `+- vc dy${k} 0`));
    cmds.push(k === 0 ? M(`x${k}`, `y${k}`) : L(`x${k}`, `y${k}`));
  }
  cmds.push(Z);
  return { gdLst: gdLst, paths: [P(cmds)] };
}

/** n 角星：内半径 = 外半径 * adj / 50000（adj 缺省给出 Office 常见值） */
function starDef(points: number, adjDefault: number): PresetShapeDef {
  const gdLst: GuideFormula[] = [gd("a", `pin 0 adj 50000`)];
  const cmds: PresetPathCommand[] = [];
  const total = points * 2;
  for (let k = 0; k < total; k++) {
    const deg = -90 + (360 * k) / total;
    const rad = (deg * Math.PI) / 180;
    const cosK = Math.round(Math.cos(rad) * 100000);
    const sinK = Math.round(Math.sin(rad) * 100000);
    gdLst.push(gd(`ox${k}`, `*/ w ${cosK} 200000`));
    gdLst.push(gd(`oy${k}`, `*/ h ${sinK} 200000`));
    if (k % 2 === 1) {
      gdLst.push(gd(`ix${k}`, `*/ ox${k} a 50000`));
      gdLst.push(gd(`iy${k}`, `*/ oy${k} a 50000`));
      gdLst.push(gd(`px${k}`, `+- hc ix${k} 0`));
      gdLst.push(gd(`py${k}`, `+- vc iy${k} 0`));
    } else {
      gdLst.push(gd(`px${k}`, `+- hc ox${k} 0`));
      gdLst.push(gd(`py${k}`, `+- vc oy${k} 0`));
    }
    cmds.push(k === 0 ? M(`px${k}`, `py${k}`) : L(`px${k}`, `py${k}`));
  }
  cmds.push(Z);
  return { avLst: [av("adj", adjDefault)], gdLst, paths: [P(cmds)] };
}

/** 右向箭头（adj1=箭杆厚度占高比例，adj2=箭头长度相对短边） */
function rightArrowDef(adj1 = 50000, adj2 = 50000): PresetShapeDef {
  return {
    avLst: [av("adj1", adj1), av("adj2", adj2)],
    gdLst: [
      gd("a1", "pin 0 adj1 100000"),
      gd("a2", "pin 0 adj2 100000"),
      gd("t", "*/ h a1 100000"),
      gd("hl", "*/ ss a2 100000"),
      gd("hx", "+- w 0 hl"),
      gd("y1", "*/ t 1 2"),
      gd("y2", "+- vc y1 0"),
      gd("y3", "+- vc 0 y1")
    ],
    paths: [poly([[0, "y2"], ["hx", "y2"], ["hx", 0], ["w", "vc"], ["hx", "h"], ["hx", "y3"], [0, "y3"]])]
  };
}

function leftArrowDef(adj1 = 50000, adj2 = 50000): PresetShapeDef {
  return {
    avLst: [av("adj1", adj1), av("adj2", adj2)],
    gdLst: [
      gd("a1", "pin 0 adj1 100000"),
      gd("a2", "pin 0 adj2 100000"),
      gd("t", "*/ h a1 100000"),
      gd("hl", "*/ ss a2 100000"),
      gd("hx", "+- 0 hl 0"),
      gd("y1", "*/ t 1 2"),
      gd("y2", "+- vc y1 0"),
      gd("y3", "+- vc 0 y1")
    ],
    paths: [poly([["w", "y2"], ["hx", "y2"], ["hx", 0], [0, "vc"], ["hx", "h"], ["hx", "y3"], ["w", "y3"]])]
  };
}

function upArrowDef(adj1 = 50000, adj2 = 50000): PresetShapeDef {
  return {
    avLst: [av("adj1", adj1), av("adj2", adj2)],
    gdLst: [
      gd("a1", "pin 0 adj1 100000"),
      gd("a2", "pin 0 adj2 100000"),
      gd("t", "*/ w a1 100000"),
      gd("hl", "*/ ss a2 100000"),
      gd("hy", "+- 0 hl 0"),
      gd("x1", "*/ t 1 2"),
      gd("x2", "+- hc x1 0"),
      gd("x3", "+- hc 0 x1")
    ],
    paths: [poly([["x2", "h"], ["x2", "hy"], [0, "hy"], ["hc", 0], ["w", "hy"], ["x3", "hy"], ["x3", "h"]])]
  };
}

function downArrowDef(adj1 = 50000, adj2 = 50000): PresetShapeDef {
  return {
    avLst: [av("adj1", adj1), av("adj2", adj2)],
    gdLst: [
      gd("a1", "pin 0 adj1 100000"),
      gd("a2", "pin 0 adj2 100000"),
      gd("t", "*/ w a1 100000"),
      gd("hl", "*/ ss a2 100000"),
      gd("hy", "+- h 0 hl"),
      gd("x1", "*/ t 1 2"),
      gd("x2", "+- hc x1 0"),
      gd("x3", "+- hc 0 x1")
    ],
    paths: [poly([["x2", 0], ["x2", "hy"], [0, "hy"], ["hc", "h"], ["w", "hy"], ["x3", "hy"], ["x3", 0]])]
  };
}

/* ───────────────────────── 定义表 ───────────────────────── */

const defs: Record<string, PresetShapeDef> = {};

/* 矩形族 */
defs.rect = { paths: [poly([[0, 0], ["w", 0], ["w", "h"], [0, "h"]])] };
defs.roundRect = roundRectDef(16667);
defs.round1Rect = {
  avLst: [av("adj", 16667)],
  gdLst: [gd("a", "pin 0 adj 50000"), gd("r", "*/ ss a 100000"), gd("x2", "+- w 0 r")],
  paths: [
    P([
      M("r", 0),
      L("w", 0),
      L("w", "h"),
      L(0, "h"),
      L(0, "r"),
      A("r", "r", 10800000, 5400000),
      Z
    ])
  ]
};
defs.round2SameRect = {
  avLst: [av("adj1", 16667), av("adj2", 0)],
  gdLst: [
    gd("a1", "pin 0 adj1 50000"),
    gd("a2", "pin 0 adj2 50000"),
    gd("r1", "*/ ss a1 100000"),
    gd("r2", "*/ ss a2 100000"),
    gd("x2", "+- w 0 r1")
  ],
  paths: [
    P([
      M("r1", 0),
      L("x2", 0),
      A("r1", "r1", 16200000, 5400000),
      L("w", "r1"),
      L("w", "h"),
      L(0, "h"),
      L(0, "r1"),
      A("r1", "r1", 10800000, 5400000),
      Z
    ])
  ]
};
defs.round2DiagRect = {
  avLst: [av("adj1", 16667), av("adj2", 0)],
  gdLst: [
    gd("a1", "pin 0 adj1 50000"),
    gd("a2", "pin 0 adj2 50000"),
    gd("r1", "*/ ss a1 100000"),
    gd("r2", "*/ ss a2 100000"),
    gd("x2", "+- w 0 r1"),
    gd("y2", "+- h 0 r1"),
    gd("x3", "+- w 0 r2"),
    gd("y3", "+- h 0 r2")
  ],
  paths: [
    P([
      M("r1", 0),
      L("x3", 0),
      A("r2", "r2", 16200000, 5400000),
      L("w", "r2"),
      L("w", "y3"),
      A("r1", "r1", 0, 5400000),
      L("x2", "h"),
      L("r1", "h"),
      A("r1", "r1", 5400000, 5400000),
      L(0, "y2"),
      L(0, "r2"),
      A("r2", "r2", 10800000, 5400000),
      Z
    ])
  ]
};
defs.snip1Rect = {
  avLst: [av("adj", 16667)],
  gdLst: [gd("a", "pin 0 adj 50000"), gd("c", "*/ ss a 100000"), gd("x1", "+- w 0 c")],
  paths: [poly([["x1", 0], ["w", "c"], ["w", "h"], [0, "h"], [0, 0]])]
};
defs.snip2SameRect = {
  avLst: [av("adj1", 16667), av("adj2", 0)],
  gdLst: [
    gd("a1", "pin 0 adj1 50000"),
    gd("a2", "pin 0 adj2 50000"),
    gd("c1", "*/ ss a1 100000"),
    gd("c2", "*/ ss a2 100000"),
    gd("x1", "+- w 0 c1"),
    gd("x2", "+- w 0 c2"),
    gd("y1", "+- h 0 c2")
  ],
  paths: [
    poly([
      ["c1", 0],
      ["x1", 0],
      ["w", "c1"],
      ["w", "c2"],
      ["x2", "h"],
      ["c2", "h"],
      [0, "y1"],
      [0, "c2"]
    ])
  ]
};
defs.snip2DiagRect = {
  avLst: [av("adj1", 16667), av("adj2", 0)],
  gdLst: [
    gd("a1", "pin 0 adj1 50000"),
    gd("a2", "pin 0 adj2 50000"),
    gd("c1", "*/ ss a1 100000"),
    gd("c2", "*/ ss a2 100000"),
    gd("x1", "+- w 0 c1"),
    gd("x2", "+- w 0 c2"),
    gd("y1", "+- h 0 c2"),
    gd("y2", "+- h 0 c1")
  ],
  paths: [
    poly([
      ["c1", 0],
      ["x2", 0],
      ["w", "c2"],
      ["w", "y1"],
      ["x1", "h"],
      ["c1", "h"],
      [0, "y2"],
      [0, "c2"]
    ])
  ]
};
defs.snipRoundRect = {
  avLst: [av("adj1", 16667), av("adj2", 16667)],
  gdLst: [
    gd("a1", "pin 0 adj1 50000"),
    gd("a2", "pin 0 adj2 50000"),
    gd("r", "*/ ss a1 100000"),
    gd("c", "*/ ss a2 100000"),
    gd("x1", "+- w 0 c"),
    gd("y1", "+- h 0 c")
  ],
  paths: [
    P([
      M("r", 0),
      L("x1", 0),
      L("w", "c"),
      L("w", "y1"),
      L("x1", "h"),
      L("c", "h"),
      L(0, "y1"),
      L(0, "r"),
      A("r", "r", 10800000, 5400000),
      Z
    ])
  ]
};
defs.plaque = {
  avLst: [av("adj", 16667)],
  gdLst: [gd("a", "pin 0 adj 50000"), gd("c", "*/ ss a 100000"), gd("x1", "+- w 0 c"), gd("y1", "+- h 0 c")],
  paths: [poly([["c", 0], ["x1", 0], ["w", "c"], ["w", "h"], ["c", "h"], [0, "y1"], [0, "c"]])]
};
defs.plaqueTabs = {
  avLst: [av("adj", 16667)],
  gdLst: [
    gd("a", "pin 0 adj 50000"),
    gd("c", "*/ ss a 100000"),
    gd("t", "*/ ss a 50000"),
    gd("x1", "+- w 0 c"),
    gd("y1", "+- h 0 c"),
    gd("yt", "+- h 0 t"),
    gd("xt", "+- w 0 t")
  ],
  paths: [
    poly([
      ["t", "t"],
      ["xt", "t"],
      ["xt", 0],
      ["w", 0],
      ["w", "yt"],
      ["xt", "yt"],
      ["xt", "h"],
      ["t", "h"],
      ["t", "yt"],
      [0, "yt"],
      [0, "t"]
    ])
  ]
};
defs.squareTabs = {
  avLst: [av("adj", 16667)],
  gdLst: [gd("a", "pin 0 adj 50000"), gd("t", "*/ ss a 50000"), gd("yt", "+- h 0 t")],
  paths: [
    poly([
      ["t", "t"],
      ["w", "t"],
      ["w", "yt"],
      ["w", "h"],
      ["0", "h"]
    ])
  ]
};
defs.diagStripe = {
  avLst: [av("adj", 50000)],
  gdLst: [
    gd("a", "pin 0 adj 100000"),
    gd("x1", "*/ w a 100000"),
    gd("x2", "+- w 0 x1"),
    gd("y1", "*/ h a 100000")
  ],
  paths: [poly([["x2", 0], ["w", 0], [0, "h"], [0, "y1"]])]
};
defs.frame = {
  avLst: [av("adj1", 16667)],
  gdLst: [gd("a", "pin 0 adj1 50000"), gd("t", "*/ ss a 100000"), gd("x1", "+- w 0 t"), gd("y1", "+- h 0 t")],
  paths: [
    P([
      M(0, 0),
      L("w", 0),
      L("w", "h"),
      L(0, "h"),
      Z
    ]),
    P([
      M("t", "t"),
      L("t", "y1"),
      L("x1", "y1"),
      L("x1", "t"),
      Z
    ])
  ]
};
defs.halfFrame = {
  avLst: [av("adj1", 16667), av("adj2", 33333)],
  gdLst: [
    gd("a1", "pin 0 adj1 50000"),
    gd("a2", "pin 0 adj2 50000"),
    gd("t", "*/ ss a1 100000"),
    gd("x1", "+- w 0 t"),
    gd("y1", "+- h 0 t")
  ],
  paths: [
    poly([
      [0, 0],
      ["w", 0],
      ["w", "t"],
      ["t", "t"],
      ["t", "y1"],
      ["x1", "y1"],
      ["x1", "h"],
      [0, "h"]
    ])
  ]
};
defs.corner = {
  avLst: [av("adj1", 50000), av("adj2", 50000)],
  gdLst: [
    gd("a1", "pin 0 adj1 50000"),
    gd("a2", "pin 0 adj2 50000"),
    gd("x1", "*/ ss a1 100000"),
    gd("y1", "*/ ss a2 100000")
  ],
  paths: [
    poly([
      [0, 0],
      ["x1", 0],
      ["x1", "y1"],
      ["w", "y1"],
      ["w", "h"],
      [0, "h"]
    ])
  ]
};
defs.cornerTabs = {
  avLst: [av("adj1", 16667), av("adj2", 50000)],
  gdLst: [
    gd("a1", "pin 0 adj1 50000"),
    gd("t", "*/ ss a1 100000"),
    gd("x1", "+- w 0 t"),
    gd("y1", "+- h 0 t")
  ],
  paths: [
    poly([
      [0, 0],
      ["x1", 0],
      ["x1", "t"],
      ["t", "t"],
      ["t", "y1"],
      ["x1", "y1"],
      ["x1", "h"],
      [0, "h"]
    ])
  ]
};

/* 椭圆与多边形 */
defs.ellipse = {
  paths: [P([M("hc", 0), A("hc", "vc", 16200000, 10800000), A("hc", "vc", 5400000, 10800000), Z])]
};
defs.triangle = {
  avLst: [av("adj", 50000)],
  gdLst: [gd("a", "pin 0 adj 100000"), gd("x1", "*/ w a 100000")],
  paths: [poly([["x1", 0], ["w", "h"], [0, "h"]])]
};
defs.rtTriangle = { paths: [poly([[0, 0], ["w", "h"], [0, "h"]])] };
defs.rightTriangle = { paths: [poly([[0, 0], ["w", "h"], [0, "h"]])] };
defs.diamond = {
  avLst: [av("adj", 50000)],
  paths: [poly([["hc", 0], ["w", "vc"], ["hc", "h"], [0, "vc"]])]
};
defs.parallelogram = {
  avLst: [av("adj", 25000)],
  gdLst: [gd("a", "pin 0 adj 100000"), gd("x1", "*/ ss a 100000"), gd("x2", "+- w 0 x1")],
  paths: [poly([["x1", 0], ["w", 0], ["x2", "h"], [0, "h"]])]
};
defs.trapezoid = {
  avLst: [av("adj", 25000)],
  gdLst: [gd("a", "pin 0 adj 50000"), gd("x1", "*/ ss a 100000"), gd("x2", "+- w 0 x1")],
  paths: [poly([["x1", 0], ["x2", 0], ["w", "h"], [0, "h"]])]
};
defs.nonIsoscelesTrapezoid = {
  avLst: [av("adj1", 25000), av("adj2", 25000)],
  gdLst: [
    gd("a1", "pin 0 adj1 50000"),
    gd("a2", "pin 0 adj2 50000"),
    gd("x1", "*/ ss a1 100000"),
    gd("x3", "*/ ss a2 100000"),
    gd("x2", "+- w 0 x3")
  ],
  paths: [poly([["x1", 0], ["x2", 0], ["w", "h"], [0, "h"]])]
};
defs.pentagon = regularPolygonDef(5, false);
defs.hexagon = {
  avLst: [av("adj", 25000)],
  gdLst: [gd("a", "pin 0 adj 50000"), gd("x1", "*/ w a 100000"), gd("x2", "+- w 0 x1")],
  paths: [poly([["x1", 0], ["x2", 0], ["w", "vc"], ["x2", "h"], ["x1", "h"], [0, "vc"]])]
};
defs.heptagon = regularPolygonDef(7, false);
defs.octagon = {
  avLst: [av("adj", 29289)],
  gdLst: [gd("a", "pin 0 adj 50000"), gd("c", "*/ ss a 100000"), gd("x1", "+- w 0 c"), gd("y1", "+- h 0 c")],
  paths: [
    poly([
      ["c", 0],
      ["x1", 0],
      ["w", "c"],
      ["w", "y1"],
      ["x1", "h"],
      ["c", "h"],
      [0, "y1"],
      [0, "c"]
    ])
  ]
};
defs.decagon = regularPolygonDef(10, true);
defs.dodecagon = regularPolygonDef(12, true);
defs.plus = {
  avLst: [av("adj", 25000)],
  gdLst: [
    gd("a", "pin 0 adj 50000"),
    gd("t", "*/ ss a 100000"),
    gd("h1", "*/ t 1 2"),
    gd("xl", "+- hc 0 h1"),
    gd("xr", "+- hc h1 0"),
    gd("yt", "+- vc 0 h1"),
    gd("yb", "+- vc h1 0")
  ],
  paths: [
    poly([
      ["xl", 0],
      ["xr", 0],
      ["xr", "yt"],
      ["w", "yt"],
      ["w", "yb"],
      ["xr", "yb"],
      ["xr", "h"],
      ["xl", "h"],
      ["xl", "yb"],
      [0, "yb"],
      [0, "yt"],
      ["xl", "yt"]
    ])
  ]
};

/* 饼 / 弧 / 圆环 */
defs.pie = {
  avLst: [av("adj1", 0), av("adj2", 16200000)],
  gdLst: [gd("st", "pin 0 adj1 21599999"), gd("sw", "pin 0 adj2 21599999"), gd("c", "cos st"), gd("s", "sin st"), gd("dx", "*/ hc c 1"), gd("dy", "*/ vc s 1"), gd("x0", "+- hc dx 0"), gd("y0", "+- vc dy 0")],
  paths: [P([M("hc", "vc"), L("x0", "y0"), A("hc", "vc", "st", "sw"), Z])]
};
defs.pieWedge = defs.pie;
defs.chord = {
  avLst: [av("adj1", 0), av("adj2", 16200000)],
  gdLst: [gd("st", "pin 0 adj1 21599999"), gd("sw", "pin 0 adj2 21599999"), gd("c", "cos st"), gd("s", "sin st"), gd("dx", "*/ hc c 1"), gd("dy", "*/ vc s 1"), gd("x0", "+- hc dx 0"), gd("y0", "+- vc dy 0")],
  paths: [P([M("x0", "y0"), A("hc", "vc", "st", "sw"), Z])]
};
defs.arc = {
  avLst: [av("adj1", 16200000), av("adj2", 0)],
  gdLst: [gd("st", "pin 0 adj1 21599999"), gd("sw", "pin 0 adj2 21599999"), gd("c", "cos st"), gd("s", "sin st"), gd("dx", "*/ hc c 1"), gd("dy", "*/ vc s 1"), gd("x0", "+- hc dx 0"), gd("y0", "+- vc dy 0")],
  line: true,
  paths: [P([M("x0", "y0"), A("hc", "vc", "st", "sw")], { fill: false })]
};
defs.blockArc = {
  avLst: [av("adj1", 10800000), av("adj2", 0), av("adj3", 25000)],
  gdLst: [
    gd("st", "pin 0 adj1 21599999"),
    gd("sw", "pin 0 adj2 21599999"),
    gd("th", "pin 0 adj3 50000"),
    gd("t", "*/ ss th 100000"),
    gd("irx", "+- hc 0 t"),
    gd("iry", "+- vc 0 t"),
    gd("c0", "cos st"),
    gd("s0", "sin st"),
    gd("end", "+- st sw 0"),
    gd("c1", "cos end"),
    gd("s1", "sin end"),
    gd("a", "*/ hc c0 1"),
    gd("x0", "+- hc a 0"),
    gd("b", "*/ vc s0 1"),
    gd("y0", "+- vc b 0"),
    gd("d", "*/ irx c1 1"),
    gd("x1", "+- hc d 0"),
    gd("e", "*/ iry s1 1"),
    gd("y1", "+- vc e 0"),
    gd("negsw", "*/ sw -1 1")
  ],
  paths: [P([M("x0", "y0"), A("hc", "vc", "st", "sw"), L("x1", "y1"), A("irx", "iry", "end", "negsw"), Z])]
};
defs.donut = {
  avLst: [av("adj", 25000)],
  gdLst: [gd("a", "pin 0 adj 50000"), gd("t", "*/ ss a 100000"), gd("rx", "+- hc 0 t"), gd("ry", "+- vc 0 t")],
  paths: [
    P([M("hc", 0), A("hc", "vc", 16200000, 10800000), A("hc", "vc", 5400000, 10800000), Z]),
    P([M("hc", "t"), A("rx", "ry", 5400000, 10800000), A("rx", "ry", 16200000, 10800000), Z])
  ]
};
defs.noSmoking = {
  avLst: [av("adj", 18750)],
  gdLst: [
    gd("a", "pin 0 adj 50000"),
    gd("t", "*/ ss a 100000"),
    gd("rx", "+- hc 0 t"),
    gd("ry", "+- vc 0 t"),
    gd("b", "*/ t 70711 100000"),
    gd("bx1", "*/ w 220 1000"),
    gd("by1", "*/ h 220 1000"),
    gd("bx2", "*/ w 780 1000"),
    gd("by2", "*/ h 780 1000"),
    gd("x1", "+- bx1 0 b"),
    gd("y1", "+- by1 b 0"),
    gd("x2", "+- bx1 b 0"),
    gd("y2", "+- by1 0 b"),
    gd("x3", "+- bx2 0 b"),
    gd("y3", "+- by2 b 0"),
    gd("x4", "+- bx2 b 0"),
    gd("y4", "+- by2 0 b")
  ],
  paths: [
    P([M("hc", 0), A("hc", "vc", 16200000, 10800000), A("hc", "vc", 5400000, 10800000), Z]),
    P([M("hc", "t"), A("rx", "ry", 5400000, 10800000), A("rx", "ry", 16200000, 10800000), Z]),
    poly([["x1", "y1"], ["x2", "y2"], ["x4", "y4"], ["x3", "y3"]])
  ]
};

/* 线条与连接线 */
defs.line = { line: true, paths: [P([M(0, 0), L("w", "h")], { fill: false })] };
defs.lineInv = { line: true, paths: [P([M(0, "h"), L("w", 0)], { fill: false })] };
defs.straightConnector1 = defs.line;
defs.bentConnector2 = { line: true, paths: [P([M("w", 0), L("w", "h"), L(0, "h")], { fill: false })] };
defs.bentConnector3 = {
  line: true,
  avLst: [av("adj1", 50000)],
  gdLst: [gd("a", "pin 0 adj1 100000"), gd("x1", "*/ w a 100000")],
  paths: [P([M(0, 0), L("x1", 0), L("x1", "h"), L("w", "h")], { fill: false })]
};
defs.bentConnector4 = {
  line: true,
  avLst: [av("adj1", 50000), av("adj2", 50000)],
  gdLst: [gd("a", "pin 0 adj1 100000"), gd("b", "pin 0 adj2 100000"), gd("x1", "*/ w a 100000"), gd("y1", "*/ h b 100000")],
  paths: [P([M(0, 0), L("x1", 0), L("x1", "y1"), L("w", "y1"), L("w", "h")], { fill: false })]
};
defs.bentConnector5 = {
  line: true,
  avLst: [av("adj1", 50000), av("adj2", 50000), av("adj3", 50000)],
  gdLst: [
    gd("a", "pin 0 adj1 100000"),
    gd("b", "pin 0 adj2 100000"),
    gd("c", "pin 0 adj3 100000"),
    gd("x1", "*/ w a 100000"),
    gd("y1", "*/ h b 100000"),
    gd("x2", "*/ w c 100000")
  ],
  paths: [P([M(0, 0), L("x1", 0), L("x1", "y1"), L("x2", "y1"), L("x2", "h"), L("w", "h")], { fill: false })]
};
defs.curvedConnector2 = { line: true, paths: [P([M("w", 0), C("w", "vc", "hc", "h", 0, "h")], { fill: false })] };
defs.curvedConnector3 = {
  line: true,
  avLst: [av("adj1", 50000)],
  gdLst: [gd("a", "pin 0 adj1 100000"), gd("x1", "*/ w a 100000")],
  paths: [P([M(0, 0), C("x1", 0, "x1", "h", "w", "h")], { fill: false })]
};
defs.curvedConnector4 = {
  line: true,
  avLst: [av("adj1", 50000), av("adj2", 50000)],
  gdLst: [gd("a", "pin 0 adj1 100000"), gd("b", "pin 0 adj2 100000"), gd("x1", "*/ w a 100000"), gd("y1", "*/ h b 100000")],
  paths: [P([M(0, 0), C("x1", 0, "x1", "y1", "w", "y1"), L("w", "h")], { fill: false })]
};
defs.curvedConnector5 = {
  line: true,
  avLst: [av("adj1", 50000), av("adj2", 50000), av("adj3", 50000)],
  gdLst: [gd("a", "pin 0 adj1 100000"), gd("b", "pin 0 adj2 100000"), gd("c", "pin 0 adj3 100000"), gd("x1", "*/ w a 100000"), gd("y1", "*/ h b 100000"), gd("x2", "*/ w c 100000")],
  paths: [P([M(0, 0), C("x1", 0, "x1", "y1", "x2", "y1"), L("x2", "h"), L("w", "h")], { fill: false })]
};

/* 箭头族 */
defs.rightArrow = rightArrowDef();
defs.leftArrow = leftArrowDef();
defs.upArrow = upArrowDef();
defs.downArrow = downArrowDef();
defs.leftRightArrow = {
  avLst: [av("adj1", 50000), av("adj2", 50000)],
  gdLst: [
    gd("a1", "pin 0 adj1 100000"),
    gd("a2", "pin 0 adj2 100000"),
    gd("t", "*/ h a1 100000"),
    gd("hl", "*/ ss a2 100000"),
    gd("x1", "+- 0 hl 0"),
    gd("x2", "+- w 0 hl"),
    gd("y1", "*/ t 1 2"),
    gd("y2", "+- vc y1 0"),
    gd("y3", "+- vc 0 y1")
  ],
  paths: [poly([[0, "vc"], ["x1", 0], ["x1", "y3"], ["x2", "y3"], ["x2", 0], ["w", "vc"], ["x2", "h"], ["x2", "y2"], ["x1", "y2"], ["x1", "h"]])]
};
defs.upDownArrow = {
  avLst: [av("adj1", 50000), av("adj2", 50000)],
  gdLst: [
    gd("a1", "pin 0 adj1 100000"),
    gd("a2", "pin 0 adj2 100000"),
    gd("t", "*/ w a1 100000"),
    gd("hl", "*/ ss a2 100000"),
    gd("y1", "+- 0 hl 0"),
    gd("y2", "+- h 0 hl"),
    gd("x1", "*/ t 1 2"),
    gd("x2", "+- hc x1 0"),
    gd("x3", "+- hc 0 x1")
  ],
  paths: [poly([["hc", 0], ["w", "y1"], ["x2", "y1"], ["x2", "y2"], ["w", "y2"], ["hc", "h"], [0, "y2"], ["x3", "y2"], ["x3", "y1"], [0, "y1"]])]
};
defs.quadArrow = {
  avLst: [av("adj1", 22500), av("adj2", 22500), av("adj3", 22500)],
  gdLst: [
    gd("a1", "pin 0 adj1 50000"),
    gd("a2", "pin 0 adj2 50000"),
    gd("a3", "pin 0 adj3 50000"),
    gd("t", "*/ ss a1 100000"),
    gd("hl", "*/ ss a2 100000"),
    gd("hx", "*/ ss a3 100000"),
    gd("h2", "*/ t 1 2"),
    gd("xl1", "+- hc 0 hx"),
    gd("xl2", "+- hc 0 hl"),
    gd("xl3", "+- xl2 0 h2"),
    gd("xr1", "+- hc hx 0"),
    gd("xr2", "+- hc hl 0"),
    gd("xr3", "+- xr2 h2 0"),
    gd("yt1", "+- vc 0 hx"),
    gd("yt2", "+- vc 0 hl"),
    gd("yt3", "+- yt2 0 h2"),
    gd("yb1", "+- vc hx 0"),
    gd("yb2", "+- vc hl 0"),
    gd("yb3", "+- yb2 h2 0")
  ],
  paths: [
    poly([
      ["xl3", "yt1"],
      ["xl2", "yt1"],
      ["hc", 0],
      ["xr2", "yt1"],
      ["xr3", "yt1"],
      ["xr3", "yt2"],
      ["xr1", "yt2"],
      ["xr1", "yb2"],
      ["xr3", "yb2"],
      ["xr3", "yb1"],
      ["xr2", "yb1"],
      ["hc", "h"],
      ["xl2", "yb1"],
      ["xl3", "yb1"],
      ["xl3", "yb2"],
      ["xl1", "yb2"],
      ["xl1", "yt2"],
      ["xl3", "yt2"]
    ])
  ]
};
defs.leftRightUpArrow = {
  avLst: [av("adj1", 25000), av("adj2", 25000)],
  gdLst: [
    gd("t", "*/ ss adj1 100000"),
    gd("hl", "*/ ss adj2 100000"),
    gd("h2", "*/ t 1 2"),
    gd("x1", "+- 0 0 hl"),
    gd("x2", "+- w 0 hl"),
    gd("y1", "+- vc 0 h2"),
    gd("y2", "+- vc h2 0"),
    gd("xl", "+- hc 0 h2"),
    gd("xr", "+- hc h2 0"),
    gd("yu", "+- 0 0 hl")
  ],
  paths: [
    poly([
      [0, "y1"],
      ["x1", "y1"],
      ["x1", "y2"],
      [0, "y2"],
      ["x1", "y2"],
      ["x1", "h"],
      ["xl", "h"],
      ["xl", "yu"],
      ["hc", 0],
      ["xr", "yu"],
      ["xr", "h"],
      ["x2", "h"],
      ["x2", "y2"],
      ["w", "y2"],
      ["x2", "y2"],
      ["x2", "y1"],
      ["w", "y1"],
      ["x2", "y1"],
      ["x2", 0],
      ["xr", 0],
      ["xr", "yu"],
      ["hc", 0],
      ["xl", "yu"],
      ["xl", 0],
      ["x1", 0]
    ])
  ]
};
defs.leftUpArrow = defs.leftRightUpArrow;
defs.stripedRightArrow = {
  avLst: [av("adj1", 50000), av("adj2", 50000), av("adj3", 50000)],
  gdLst: [
    gd("t", "*/ h adj1 100000"),
    gd("hl", "*/ ss adj2 100000"),
    gd("hx", "+- w 0 hl"),
    gd("y1", "*/ t 1 2"),
    gd("y2", "+- vc y1 0"),
    gd("y3", "+- vc 0 y1"),
    gd("s", "*/ h adj3 1000000"),
    gd("sx1", "+- hx 0 s"),
    gd("sx2", "+- hx 0 0")
  ],
  paths: [
    poly([[0, "y2"], ["sx1", "y2"], ["sx1", "y3"], [0, "y3"]]),
    poly([["hx", "y2"], ["hx", 0], ["w", "vc"], ["hx", "h"], ["hx", "y3"]])
  ]
};
defs.notchedRightArrow = {
  avLst: [av("adj1", 50000), av("adj2", 50000)],
  gdLst: [
    gd("t", "*/ h adj1 100000"),
    gd("hl", "*/ ss adj2 100000"),
    gd("nx", "*/ h adj2 100000"),
    gd("hx", "+- w 0 hl"),
    gd("y1", "*/ t 1 2"),
    gd("y2", "+- vc y1 0"),
    gd("y3", "+- vc 0 y1")
  ],
  paths: [poly([[0, "y2"], ["hx", "y2"], ["hx", 0], ["w", "vc"], ["hx", "h"], ["hx", "y3"], [0, "y3"], ["nx", "vc"]])]
};
defs.chevron = {
  avLst: [av("adj", 50000)],
  gdLst: [gd("a", "pin 0 adj 100000"), gd("ln", "*/ ss a 100000"), gd("x1", "+- w 0 ln"), gd("x2", "+- w 0 0")],
  paths: [poly([["0", 0], ["x1", 0], ["w", "vc"], ["x1", "h"], [0, "h"], ["ln", "vc"]])]
};
defs.homePlate = {
  avLst: [av("adj", 50000)],
  gdLst: [gd("a", "pin 0 adj 100000"), gd("ln", "*/ ss a 100000"), gd("x1", "+- w 0 ln")],
  paths: [poly([[0, 0], ["x1", 0], ["w", "vc"], ["x1", "h"], [0, "h"]])]
};
defs.bentArrow = {
  avLst: [av("adj1", 25000), av("adj2", 25000), av("adj3", 25000), av("adj4", 43750)],
  gdLst: [
    gd("t", "*/ ss adj1 100000"),
    gd("hl", "*/ ss adj2 100000"),
    gd("hy", "*/ h adj4 100000"),
    gd("x1", "+- w 0 hl"),
    gd("y1", "+- hy 0 t")
  ],
  paths: [poly([[0, 0], ["w", 0], ["w", "h"], ["x1", "h"], ["x1", "hy"], [0, "hy"]])]
};
defs.bentUpArrow = {
  avLst: [av("adj1", 25000), av("adj2", 25000), av("adj3", 25000)],
  gdLst: [
    gd("t", "*/ ss adj1 100000"),
    gd("hl", "*/ ss adj2 100000"),
    gd("x1", "+- w 0 hl"),
    gd("x2", "+- w 0 0")
  ],
  paths: [poly([[0, "h"], [0, "hl"], [0, 0], ["w", 0], ["w", "hl"], ["x1", "hl"], ["x1", "h"]])]
};
defs.circularArrow = {
  avLst: [av("adj1", 12500), av("adj2", 1142319), av("adj3", 20457681), av("adj4", 10800000), av("adj5", 12500)],
  gdLst: [gd("t", "*/ ss adj1 100000")],
  paths: [
    P([
      M("hc", 0),
      A("hc", "vc", 16200000, 16200000),
      L("w", "vc"),
      L("hc", "vc"),
      Z
    ])
  ]
};
defs.leftCircularArrow = defs.circularArrow;
defs.leftRightCircularArrow = defs.circularArrow;
defs.uturnArrow = {
  avLst: [av("adj1", 25000), av("adj2", 25000), av("adj3", 25000), av("adj4", 43750), av("adj5", 75000)],
  paths: [
    P([
      M("w", "h"),
      L("hc", "h"),
      C("hc", 0, 0, 0, 0, "vc"),
      L("w", "vc"),
      L("w", 0),
      L("w", "vc"),
      L(0, "vc"),
      Z
    ])
  ]
};
defs.curvedRightArrow = {
  avLst: [av("adj1", 25000), av("adj2", 50000), av("adj3", 35000)],
  paths: [P([M(0, "h"), C("hc", "h", "w", "vc", "w", 0), L("hc", 0), C("hc", "vc", "hc", "h", 0, "h"), Z])]
};
defs.curvedLeftArrow = {
  avLst: [av("adj1", 25000), av("adj2", 50000), av("adj3", 35000)],
  paths: [P([M("w", "h"), C("hc", "h", 0, "vc", 0, 0), L("hc", 0), C("hc", "vc", "hc", "h", "w", "h"), Z])]
};
defs.curvedUpArrow = {
  avLst: [av("adj1", 25000), av("adj2", 50000), av("adj3", 35000)],
  paths: [P([M(0, "h"), C(0, "vc", "vc", 0, "w", 0), L("w", "hc"), C("vc", "hc", "hc", "hc", "hc", "h"), Z])]
};
defs.curvedDownArrow = {
  avLst: [av("adj1", 25000), av("adj2", 50000), av("adj3", 35000)],
  paths: [P([M(0, 0), C(0, "vc", "vc", "h", "w", "h"), L("w", "hc"), C("vc", "hc", "hc", "hc", "hc", 0), Z])]
};
defs.swooshArrow = {
  avLst: [av("adj1", 25000), av("adj2", 50000)],
  paths: [P([M(0, 0), C("hc", "hc", "w", "hc", "w", 0), L("w", "h"), C("hc", "vc", "hc", "vc", 0, "h"), Z])]
};
{
  const arrowCallouts: [string, string, PresetShapeDef][] = [
    ["rightArrowCallout", "right", { avLst: [av("adj1", 25000), av("adj2", 25000), av("adj3", 25000), av("adj4", 25000)], gdLst: [gd("t", "*/ h adj1 100000"), gd("hl", "*/ ss adj2 100000"), gd("hx", "+- w 0 hl"), gd("o1", "*/ h adj4 100000"), gd("y2", "+- vc 0 o1"), gd("y1", "*/ t 1 2"), gd("ya", "+- y2 y1 0"), gd("yb", "+- y2 0 y1"), gd("h2", "*/ h adj3 100000"), gd("h3", "+- h 0 h2"), gd("h4", "*/ h2 1 2"), gd("yc", "+- h2 h4 0")], paths: [poly([[0, "ya"], ["hx", "ya"], ["hx", 0], ["w", "yc"], ["hx", "h2"], ["hx", "yb"], [0, "yb"]])] }],
    ["leftArrowCallout", "left", { avLst: [av("adj1", 25000), av("adj2", 25000), av("adj3", 25000), av("adj4", 25000)], gdLst: [gd("t", "*/ h adj1 100000"), gd("hl", "*/ ss adj2 100000"), gd("hx", "+- 0 0 hl"), gd("o1", "*/ h adj4 100000"), gd("y2", "+- vc 0 o1"), gd("y1", "*/ t 1 2"), gd("ya", "+- y2 y1 0"), gd("yb", "+- y2 0 y1"), gd("h2", "*/ h adj3 100000"), gd("h4", "*/ h2 1 2"), gd("yc", "+- h2 h4 0")], paths: [poly([["w", "ya"], ["hx", "ya"], ["hx", 0], [0, "yc"], ["hx", "h2"], ["hx", "yb"], ["w", "yb"]])] }],
    ["upArrowCallout", "up", { avLst: [av("adj1", 25000), av("adj2", 25000), av("adj3", 25000), av("adj4", 25000)], gdLst: [gd("t", "*/ w adj1 100000"), gd("hl", "*/ ss adj2 100000"), gd("hy", "+- 0 0 hl"), gd("h2", "*/ w adj3 100000"), gd("h3", "*/ h2 1 2"), gd("xc", "+- h2 h3 0"), gd("x1", "+- hc 0 h3"), gd("x2", "+- hc h3 0")], paths: [poly([["x1", "h"], ["x1", "hy"], [0, "hy"], ["xc", 0], ["h2", "hy"], ["x2", "hy"], ["x2", "h"]])] }],
    ["downArrowCallout", "down", { avLst: [av("adj1", 25000), av("adj2", 25000), av("adj3", 25000), av("adj4", 25000)], gdLst: [gd("t", "*/ w adj1 100000"), gd("hl", "*/ ss adj2 100000"), gd("hy", "+- h 0 hl"), gd("h2", "*/ w adj3 100000"), gd("h3", "*/ h2 1 2"), gd("xc", "+- h2 h3 0"), gd("x1", "+- hc 0 h3"), gd("x2", "+- hc h3 0")], paths: [poly([["x1", 0], ["x1", "hy"], [0, "hy"], ["xc", "h"], ["h2", "hy"], ["x2", "hy"], ["x2", 0]])] }],
    ["leftRightArrowCallout", "leftRight", { avLst: [av("adj1", 25000), av("adj2", 25000), av("adj3", 25000), av("adj4", 25000)], gdLst: [gd("t", "*/ h adj1 100000"), gd("hl", "*/ ss adj2 100000"), gd("xl", "+- 0 0 hl"), gd("xr", "+- w 0 hl"), gd("y1", "*/ t 1 2"), gd("y2", "+- vc y1 0"), gd("y3", "+- vc 0 y1")], paths: [poly([[0, "vc"], ["xl", 0], ["xl", "y2"], ["xr", "y2"], ["xr", 0], ["w", "vc"], ["xr", "h"], ["xr", "y3"], ["xl", "y3"], ["xl", "h"]])] }],
    ["upDownArrowCallout", "upDown", { avLst: [av("adj1", 25000), av("adj2", 25000), av("adj3", 25000), av("adj4", 25000)], gdLst: [gd("t", "*/ w adj1 100000"), gd("hl", "*/ ss adj2 100000"), gd("yt", "+- 0 0 hl"), gd("yb", "+- h 0 hl"), gd("x1", "*/ t 1 2"), gd("x2", "+- hc x1 0"), gd("x3", "+- hc 0 x1")], paths: [poly([["hc", 0], ["w", "yt"], ["x3", "yt"], ["x3", "yb"], ["w", "yb"], ["hc", "h"], [0, "yb"], ["x2", "yb"], ["x2", "yt"], [0, "yt"]])] }],
    ["quadArrowCallout", "quad", { avLst: [av("adj1", 15000), av("adj2", 15000), av("adj3", 15000), av("adj4", 15000)], gdLst: [gd("t", "*/ ss adj1 100000"), gd("hl", "*/ ss adj2 100000"), gd("h2", "*/ t 1 2"), gd("xl1", "+- hc 0 h2"), gd("xr1", "+- hc h2 0"), gd("yt1", "+- vc 0 h2"), gd("yb1", "+- vc h2 0")], paths: [poly([["xl1", "yt1"], ["hc", 0], ["xr1", "yt1"], ["xr1", "yb1"], ["w", "vc"], ["xr1", "yb1"], ["hc", "h"], ["xl1", "yb1"], ["xl1", "yt1"], [0, "vc"]])] }]
  ];
  for (const [name, , d] of arrowCallouts) defs[name] = d;
}

/* 流程图形状 */
defs.flowChartProcess = defs.rect;
defs.flowChartAlternateProcess = roundRectDef(16667);
defs.flowChartDecision = defs.diamond;
defs.flowChartInputOutput = defs.parallelogram;
defs.flowChartPredefinedProcess = {
  paths: [
    P([M(0, 0), L("w", 0), L("w", "h"), L(0, "h"), Z]),
    P([M(uw(125), 0), L(uw(125), "h"), M(uw(875), 0), L(uw(875), "h")], { fill: false })
  ]
};
defs.flowChartInternalStorage = {
  paths: [
    poly([[0, 0], ["w", 0], ["w", "h"], [0, "h"]]),
    P([M(0, "*/ h 1 8"), L("w", "*/ h 1 8"), M("*/ w 1 8", 0), L("*/ w 1 8", "h")], { fill: false })
  ]
};
defs.flowChartDocument = {
  paths: [
    P([
      M(0, 0),
      L("w", 0),
      L("w", uw(850)),
      C(uw(750), uh(1000), uw(250), uh(750), 0, uh(850)),
      Z
    ])
  ]
};
defs.flowChartMultidocument = {
  paths: [
    P([M(uw(60), uh(140)), L(uw(940), uh(140)), L(uw(940), uh(860)), L(uw(60), uh(860)), Z]),
    P([M(uw(30), uh(70)), L(uw(940), uh(70)), L(uw(940), uh(800)), L(uw(910), uh(800)), L(uw(910), uh(880)), L(uw(30), uh(880)), Z]),
    P([M(0, 0), L(uw(910), 0), L(uw(910), uh(800)), C(uw(720), uh(940), uw(200), uh(680), 0, uh(780)), Z])
  ]
};
defs.flowChartTerminator = roundRectDef(50000);
defs.flowChartPreparation = {
  paths: [poly([[uw(140), 0], ["w", 0], [uw(860), "h"], [0, "h"]])]
};
defs.flowChartManualInput = {
  paths: [poly([[0, uh(180)], ["w", 0], ["w", "h"], [0, "h"]])]
};
defs.flowChartManualOperation = {
  paths: [poly([["w", 0], [0, 0], [uw(120), "h"], [uw(880), "h"]])]
};
defs.flowChartConnector = {
  paths: [P([M("hc", 0), A("hc", "vc", 16200000, 10800000), A("hc", "vc", 5400000, 10800000), Z])]
};
defs.flowChartPunchedCard = {
  paths: [poly([[uw(180), 0], ["w", 0], ["w", "h"], [0, "h"], [0, uh(180)]])]
};
defs.flowChartPunchedTape = {
  paths: [
    P([
      M(0, uh(100)),
      C(uw(250), uh(-100), uw(750), uh(300), "w", uh(100)),
      L("w", uh(900)),
      C(uw(750), uh(1100), uw(250), uh(700), 0, uh(900)),
      Z
    ])
  ]
};
defs.flowChartSummingJunction = defs.flowChartConnector;
defs.flowChartOr = {
  paths: [
    P([M("hc", 0), A("hc", "vc", 16200000, 10800000), A("hc", "vc", 5400000, 10800000), Z]),
    P([M("*/ w 1 2", 0), L("*/ w 1 2", "h"), M(0, "vc"), L("w", "vc")], { fill: false })
  ]
};
defs.flowChartCollate = {
  paths: [poly([[0, 0], ["w", 0], ["hc", "vc"], ["w", "h"], [0, "h"], ["hc", "vc"]])]
};
defs.flowChartSort = {
  paths: [poly([["hc", 0], ["w", "vc"], ["hc", "h"], [0, "vc"]])]
};
defs.flowChartExtract = { paths: [poly([["hc", 0], ["w", "h"], [0, "h"]])] };
defs.flowChartMerge = { paths: [poly([[0, 0], ["w", 0], ["hc", "h"]])] };
defs.flowChartOfflineStorage = {
  paths: [
    P([M(0, 0), L("w", 0), L("w", "h"), L(0, "h"), Z]),
    P([M("hc", 0), L("hc", "h")], { fill: false })
  ]
};
defs.flowChartOnlineStorage = {
  gdLst: [gd("x1", "+- w 0 vc")],
  paths: [
    P([
      M(0, 0),
      L("x1", 0),
      A("vc", "vc", 16200000, 10800000),
      L(0, "h"),
      Z
    ])
  ]
};
defs.flowChartMagneticTape = defs.flowChartConnector;
defs.flowChartMagneticDisk = {
  paths: [
    P([M(0, uh(150)), L("w", uh(150)), L("w", uh(900)), A("hc", uh(100), 0, 10800000), A("hc", uh(100), 10800000, 10800000), L(0, uh(150)), Z]),
    P([M(0, uh(150)), A("hc", uh(100), 10800000, 10800000), A("hc", uh(100), 5400000, 10800000), L("w", uh(150))], { fill: false })
  ]
};
defs.flowChartMagneticDrum = {
  paths: [
    P([M(uw(150), 0), L(uw(850), 0), A(uw(150), "vc", 0, 10800000), L(uw(150), "h"), A(uw(150), "vc", 10800000, 10800000), Z]),
    P([M(uw(850), 0), A(uw(150), "vc", 10800000, 10800000), A(uw(150), "vc", 5400000, 10800000)], { fill: false })
  ]
};
defs.flowChartDisplay = {
  paths: [P([M(uw(120), 0), L(uw(880), 0), L("w", "vc"), L(uw(880), "h"), L(uw(120), "h"), L(0, "vc"), Z])]
};
defs.flowChartDelay = {
  paths: [
    P([M(0, 0), L("hc", 0), A("hc", "vc", 16200000, 10800000), L(0, "h"), Z])
  ]
};
defs.flowChartOffpageConnector = {
  paths: [poly([[0, 0], ["w", 0], ["w", uh(800)], ["hc", "h"], [0, uh(800)]])]
};

/* 星形与爆炸 */
defs.star4 = starDef(4, 12500);
defs.star5 = starDef(5, 19098);
defs.star6 = starDef(6, 28868);
defs.star7 = starDef(7, 34601);
defs.star8 = starDef(8, 37500);
defs.star10 = starDef(10, 42533);
defs.star12 = starDef(12, 46282);
defs.star16 = starDef(16, 48692);
defs.star24 = starDef(24, 49748);
defs.star32 = starDef(32, 49922);
defs.irregularSeal1 = {
  paths: [poly([["*/ w 250 1000", 0], ["*/ w 480 1000", "*/ h 180 1000"], ["*/ w 650 1000", "*/ h 60 1000"], ["*/ w 760 1000", "*/ h 250 1000"], ["w", "*/ h 400 1000"], ["*/ w 830 1000", "*/ h 560 1000"], ["*/ w 980 1000", "*/ h 720 1000"], ["*/ w 740 1000", "*/ h 740 1000"], ["*/ w 760 1000", "*/ h 950 1000"], ["*/ w 520 1000", "*/ h 800 1000"], ["*/ w 420 1000", "*/ h 980 1000"], ["*/ w 300 1000", "*/ h 780 1000"], ["*/ w 80 1000", "*/ h 880 1000"], ["*/ w 170 1000", "*/ h 620 1000"], [0, "*/ h 500 1000"], ["*/ w 190 1000", "*/ h 330 1000"]])]
};
defs.irregularSeal2 = {
  paths: [poly([["*/ w 300 1000", 0], ["*/ w 480 1000", "*/ h 200 1000"], ["*/ w 720 1000", "*/ h 100 1000"], [uw(900), uh(380)], [uw(800), uh(560)], ["w", uh(780)], [uw(820), "h"], [uw(560), uh(860)], [uw(440), "h"], [uw(320), uh(820)], [uw(70), uh(900)], [uw(120), uh(620)], [0, "vc"], [uw(140), uh(300)]])]
};
defs.explosion1 = {
  paths: [poly([["*/ w 380 1000", 0], ["*/ w 470 1000", "*/ h 260 1000"], ["*/ w 650 1000", "*/ h 90 1000"], [uw(690), uh(340)], [uw(940), uh(260)], [uw(800), uh(540)], ["w", "vc"], [uw(840), uh(800)], [uw(580), uh(700)], [uw(520), "h"], [uw(400), uh(760)], [uw(280), uh(830)], [uw(320), uh(650)], [0, uh(440)], [uw(220), uh(300)], [uw(240), uh(120)]])]
};
defs.explosion2 = defs.explosion1;

/* 标注（callout） */
const wedgeCalloutBody = (kind: "rect" | "round" | "ellipse"): PresetShapeDef => {
  const gdLst: GuideFormula[] = [
    gd("dx", "*/ w adj1 100000"),
    gd("dy", "*/ h adj2 100000"),
    gd("tx", "+- hc dx 0"),
    gd("ty", "+- vc dy 0"),
    // 楔形尾巴的底线两端（位于形状边缘内侧固定位置）
    gd("bx1", "*/ w 250 1000"),
    gd("bx2", "*/ w 450 1000"),
    gd("by1", "*/ h 550 1000"),
    gd("by2", "*/ h 300 1000")
  ];
  const body: PresetPathCommand[] =
    kind === "ellipse"
      ? [M("hc", 0), A("hc", "vc", 16200000, 10800000), A("hc", "vc", 5400000, 10800000), Z]
      : kind === "round"
        ? [
            M("*/ ss 16667 100000", 0),
            L("*/ w 900 1000", 0),
            A("*/ ss 16667 100000", "*/ ss 16667 100000", 16200000, 5400000),
            L("w", "vc"),
            L("w", "h"),
            L(0, "h"),
            L(0, "vc"),
            A("*/ ss 16667 100000", "*/ ss 16667 100000", 10800000, 5400000),
            Z
          ]
        : [M(0, 0), L("w", 0), L("w", "h"), L(0, "h"), Z];
  return {
    avLst: [av("adj1", -20833), av("adj2", 62500)],
    gdLst,
    paths: [P(body), poly([["bx1", "by1"], ["tx", "ty"], ["bx2", "by2"]])]
  };
};
defs.wedgeRectCallout = wedgeCalloutBody("rect");
defs.wedgeRoundRectCallout = wedgeCalloutBody("round");
defs.wedgeEllipseCallout = wedgeCalloutBody("ellipse");
{
  /**
   * 线性标注（callout1/2/3 系）：按 ECMA-376 presetShapeDefinitions 实现。
   * 奇数 adj 为 y 比例、偶数 adj 为 x 比例：adj1/adj2 是引线起点 (x1,y1)，之后每对 adj 是一个折点/终点。
   */
  const lineCallout = (points: [number, number][], accent: boolean, border: boolean): PresetShapeDef => {
    const avLst: GuideFormula[] = [];
    const gdLst: GuideFormula[] = [];
    const lineCmds: PresetPathCommand[] = [];
    points.forEach(([adjY, adjX], i) => {
      const yName = `y${i + 1}`;
      const xName = `x${i + 1}`;
      avLst.push(av(`adj${i * 2 + 1}`, adjY), av(`adj${i * 2 + 2}`, adjX));
      gdLst.push(gd(yName, `*/ h adj${i * 2 + 1} 100000`), gd(xName, `*/ w adj${i * 2 + 2} 100000`));
      lineCmds.push(i === 0 ? M(xName, yName) : L(xName, yName));
    });
    const paths: PresetPathDef[] = [
      // 框体：callout 系仅填充不描边（stroke="false"），border 系描边
      P([M(0, 0), L("w", 0), L("w", "h"), L(0, "h"), Z], { stroke: border })
    ];
    if (accent) {
      // 强调竖条：位于引线起点 x 坐标处，贯穿框体全高
      paths.push(P([M("x1", 0), L("x1", "h")], { fill: false }));
    }
    paths.push(P(lineCmds, { fill: false }));
    return { avLst, gdLst, paths };
  };
  const lineCalloutPoints: Record<number, [number, number][]> = {
    1: [
      [18750, -8333],
      [112500, -38333]
    ],
    2: [
      [18750, -8333],
      [18750, -16667],
      [112500, -46667]
    ],
    3: [
      [18750, -8333],
      [18750, -16667],
      [100000, -16667],
      [112963, -8333]
    ]
  };
  for (const name of ["callout1", "callout2", "callout3", "borderCallout1", "borderCallout2", "borderCallout3", "accentCallout1", "accentCallout2", "accentCallout3", "accentBorderCallout1", "accentBorderCallout2", "accentBorderCallout3"]) {
    const accent = name.startsWith("accent");
    const border = /border/i.test(name);
    const count = Number(/(\d+)$/.exec(name)![1]);
    defs[name] = lineCallout(lineCalloutPoints[count], accent, border);
  }
  const wedgeLine = (): PresetShapeDef => ({
    avLst: [av("adj1", -20833), av("adj2", 62500)],
    gdLst: [gd("dx", "*/ w adj1 100000"), gd("dy", "*/ h adj2 100000"), gd("tx", "+- hc dx 0"), gd("ty", "+- vc dy 0"), gd("bar", "*/ h 1 6")],
    line: true,
    paths: [P([M("*/ w 250 1000", "*/ h 250 1000"), L("tx", "ty")], { fill: false })]
  });
  for (const name of ["wedgeLineCallout1", "wedgeLineCallout2", "wedgeLineCallout3", "wedgeLineCallout1AccentBar", "wedgeLineCallout2AccentBar", "wedgeLineCallout3AccentBar", "wedgeLineCallout1BorderAndAccentBar", "wedgeLineCallout2BorderAndAccentBar", "wedgeLineCallout3BorderAndAccentBar"]) {
    const d = wedgeLine();
    if (/AccentBar/.test(name)) {
      d.paths.unshift(poly([[0, 0], ["bar", 0], ["bar", "h"], [0, "h"]]));
    }
    if (/BorderAndAccentBar/.test(name)) {
      d.paths.unshift(poly([[0, 0], ["w", 0], ["w", "h"], [0, "h"]]));
    }
    defs[name] = d;
  }
}
defs.cloudCallout = {
  avLst: [av("adj1", -20833), av("adj2", 62500)],
  gdLst: [gd("dx", "*/ w adj1 100000"), gd("dy", "*/ h adj2 100000"), gd("tx", "+- hc dx 0"), gd("ty", "+- vc dy 0")],
  paths: [
    P([
      M(uw(250), uh(800)),
      C(uw(60), uh(800), uw(40), uh(600), uw(180), uh(500)),
      C(uw(100), uh(280), uw(280), uh(140), uw(420), uh(260)),
      C(uw(480), uh(60), uw(740), uh(60), uw(800), uh(280)),
      C(uw(980), uh(280), uw(1000), uh(580), uw(850), uh(680)),
      C(uw(920), uh(900), uw(620), uh(940), uw(520), uh(760)),
      C(uw(420), uh(900), uw(260), uh(900), uw(250), uh(800)),
      Z
    ]),
    poly([["*/ w 400 1000", "*/ h 760 1000"], ["tx", "ty"], ["*/ w 520 1000", "*/ h 760 1000"]])
  ]
};
defs.cloud = defs.cloudCallout;

/* 图标与装饰形 */
defs.can = {
  avLst: [av("adj", 25000)],
  gdLst: [gd("a", "pin 0 adj 50000"), gd("ry", "*/ ss a 50000"), gd("yb", "+- h 0 ry"), gd("yr", "+- ry 0 0")],
  paths: [
    P([
      M(0, "ry"),
      A("hc", "ry", 10800000, 10800000),
      L("w", "yb"),
      A("hc", "ry", 0, 10800000),
      L(0, "ry"),
      Z
    ]),
    P([M(0, "ry"), A("hc", "ry", 10800000, 10800000), A("hc", "ry", 0, 10800000), Z])
  ]
};
defs.cube = {
  avLst: [av("adj", 25000)],
  gdLst: [gd("a", "pin 0 adj 100000"), gd("d", "*/ ss a 100000"), gd("x1", "+- w 0 d"), gd("y1", "+- h 0 d")],
  paths: [
    poly([[0, "d"], ["x1", "d"], ["x1", "h"], [0, "h"]]),
    poly([[0, "d"], ["d", 0], ["w", 0], ["x1", "d"]]),
    poly([["x1", "d"], ["w", 0], ["w", "y1"], ["x1", "h"]])
  ]
};
defs.bevel = {
  avLst: [av("adj", 12500)],
  gdLst: [gd("a", "pin 0 adj 50000"), gd("b", "*/ ss a 100000"), gd("x1", "+- w 0 b"), gd("y1", "+- h 0 b")],
  paths: [
    poly([[0, 0], ["w", 0], ["x1", "b"], ["b", "b"], ["b", "y1"], ["x1", "h"], [0, "h"]]),
    P([M(0, 0), L("b", "b"), L("x1", "b"), L("w", 0), M("b", "b"), L("b", "y1"), M("b", "y1"), L("x1", "h")], { fill: false })
  ]
};
defs.foldCorner = defs.foldedCorner = {
  avLst: [av("adj", 16667)],
  gdLst: [gd("a", "pin 0 adj 50000"), gd("c", "*/ ss a 100000"), gd("x1", "+- w 0 c")],
  paths: [
    poly([[0, 0], ["x1", 0], ["w", "c"], ["w", "h"], [0, "h"]]),
    P([M("x1", 0), L("x1", "c"), L("w", "c")], { fill: false })
  ]
};
defs.smileyFace = {
  paths: [
    P([M("hc", 0), A("hc", "vc", 16200000, 10800000), A("hc", "vc", 5400000, 10800000), Z]),
    P([
      M("*/ w 340 1000", "*/ h 320 1000"),
      A("*/ ss 35 1000", "*/ ss 35 1000", 0, 10800000),
      A("*/ ss 35 1000", "*/ ss 35 1000", 10800000, 10800000),
      Z,
      M("*/ w 660 1000", "*/ h 320 1000"),
      A("*/ ss 35 1000", "*/ ss 35 1000", 0, 10800000),
      A("*/ ss 35 1000", "*/ ss 35 1000", 10800000, 10800000),
      Z
    ]),
    P([M("*/ w 250 1000", "*/ h 600 1000"), C("*/ w 360 1000", "*/ h 800 1000", "*/ w 640 1000", "*/ h 800 1000", "*/ w 750 1000", "*/ h 600 1000")], { fill: false })
  ]
};
defs.heart = {
  paths: [
    P([
      M("hc", "h"),
      C(uw(80), uh(560), 0, uh(420), uw(120), uh(240)),
      C(uw(200), uh(110), uw(420), uh(140), "hc", uh(320)),
      C(uw(580), uh(140), uw(800), uh(110), uw(880), uh(240)),
      C("w", uh(420), uw(920), uh(560), "hc", "h"),
      Z
    ])
  ]
};
defs.lightningBolt = {
  paths: [poly([[uw(560), 0], [uw(240), uw(520)], [uw(470), uw(520)], [uw(400), "h"], [uw(800), uw(420)], [uw(540), uw(420)]])]
};
defs.sun = {
  paths: [
    P([M(uw(500), uh(280)), A(uw(220), uh(220), 0, 10800000), A(uw(220), uh(220), 10800000, 10800000), Z]),
    poly([[uw(470), 0], [uw(530), 0], [uw(510), uh(150)], [uw(490), uh(150)]]),
    poly([[uw(470), "h"], [uw(530), "h"], [uw(510), uh(850)], [uw(490), uh(850)]]),
    poly([[0, uh(470)], [uw(150), uh(490)], [uw(150), uh(510)], [0, uh(530)]]),
    poly([["w", uh(470)], [uw(850), uh(490)], [uw(850), uh(510)], ["w", uh(530)]]),
    poly([[uw(150), uh(150)], [uw(230), uh(80)], [uw(320), uh(170)], [uw(250), uh(230)]]),
    poly([[uw(850), uh(150)], [uw(770), uh(80)], [uw(680), uh(170)], [uw(750), uh(230)]]),
    poly([[uw(150), uh(850)], [uw(230), uh(920)], [uw(320), uh(830)], [uw(250), uh(770)]]),
    poly([[uw(850), uh(850)], [uw(770), uh(920)], [uw(680), uh(830)], [uw(750), uh(770)]])
  ]
};
defs.moon = {
  paths: [
    P([
      M(uw(500), 0),
      A(uw(300), uh(500), 16200000, 10800000),
      A(uw(350), uh(400), 0, 10800000),
      A(uw(500), uh(500), 16200000, 10800000),
      Z
    ])
  ]
};
defs.tear = {
  paths: [
    P([
      M(uw(500), 0),
      A("hc", "h", 16200000, 10800000),
      A("hc", "h", 5400000, 10800000),
      Z
    ])
  ]
};
defs.mathPlus = defs.plus;
defs.mathMinus = {
  avLst: [av("adj", 23520)],
  gdLst: [gd("t", "*/ ss adj 100000"), gd("h1", "*/ t 1 2"), gd("y1", "+- vc 0 h1"), gd("y2", "+- vc h1 0")],
  paths: [poly([[0, "y1"], ["w", "y1"], ["w", "y2"], [0, "y2"]])]
};
defs.mathMultiply = {
  avLst: [av("adj", 23520)],
  gdLst: [
    gd("t", "*/ ss adj 100000"),
    gd("h1", "*/ t 1 2"),
    gd("a", "*/ h1 141421 100000"),
    gd("wa", "+- w 0 a"),
    gd("ha", "+- h 0 a")
  ],
  paths: [
    poly([[0, 0], ["a", 0], ["wa", "ha"], ["w", "h"], ["wa", "h"], [0, "a"]]),
    poly([["w", 0], ["w", "a"], ["a", "h"], [0, "h"], [0, "ha"], ["wa", 0]])
  ]
};
defs.mathDivide = {
  avLst: [av("adj", 23520)],
  gdLst: [gd("t", "*/ ss adj 100000"), gd("h1", "*/ t 1 2"), gd("d", "*/ t 50000"), gd("y1", "+- vc 0 h1"), gd("y2", "+- vc h1 0"), gd("yd1", "+- y1 0 t"), gd("yd2", "+- y2 t 0")],
  paths: [
    poly([[0, "y1"], ["w", "y1"], ["w", "y2"], [0, "y2"]]),
    P([M("hc", "yd1"), A("d", "d", 0, 10800000), A("d", "d", 10800000, 10800000), Z]),
    P([M("hc", "yd2"), A("d", "d", 0, 10800000), A("d", "d", 10800000, 10800000), Z])
  ]
};
defs.mathEqual = {
  avLst: [av("adj", 23520)],
  gdLst: [gd("t", "*/ ss adj 100000"), gd("h1", "*/ t 1 2"), gd("y1", "+- vc 0 h1"), gd("y2", "+- y1 0 t"), gd("y3", "+- vc h1 0"), gd("y4", "+- y3 t 0")],
  paths: [
    poly([[0, "y2"], ["w", "y2"], ["w", "y1"], [0, "y1"]]),
    poly([[0, "y4"], ["w", "y4"], ["w", "y3"], [0, "y3"]])
  ]
};
defs.mathNotEqual = {
  avLst: [av("adj", 23520)],
  gdLst: [gd("t", "*/ ss adj 100000"), gd("h1", "*/ t 1 2"), gd("y1", "+- vc 0 h1"), gd("y2", "+- y1 0 t"), gd("y3", "+- vc h1 0"), gd("y4", "+- y3 t 0")],
  paths: [
    poly([[0, "y2"], ["w", "y2"], ["w", "y1"], [0, "y1"]]),
    poly([[0, "y4"], ["w", "y4"], ["w", "y3"], [0, "y3"]]),
    P([M(uw(560), 0), L(uw(680), 0), L(uw(440), "h"), L(uw(320), "h"), Z])
  ]
};
defs.leftBrace = {
  paths: [
    P([
      M("w", 0),
      C("hc", 0, "hc", uh(120), "hc", uh(500)),
      C("hc", uh(500), "hc", "h", "w", "h")
    ], { fill: false })
  ]
};
defs.rightBrace = {
  paths: [
    P([
      M(0, 0),
      C("hc", 0, "hc", uh(120), "hc", uh(500)),
      C("hc", uh(500), "hc", "h", 0, "h")
    ], { fill: false })
  ]
};
defs.leftBracket = { line: true, paths: [P([M("w", 0), L(0, 0), L(0, "h"), L("w", "h")], { fill: false })] };
defs.rightBracket = { line: true, paths: [P([M(0, 0), L("w", 0), L("w", "h"), L(0, "h")], { fill: false })] };
defs.bracePair = {
  paths: [
    P([M(uw(250), 0), C("hc", 0, "hc", uh(120), "hc", uh(500)), C("hc", uh(500), "hc", "h", uw(250), "h")], { fill: false }),
    P([M(uw(750), 0), C("hc", 0, "hc", uh(120), "hc", uh(500)), C("hc", uh(500), "hc", "h", uw(750), "h")], { fill: false })
  ]
};
defs.bracketPair = {
  paths: [
    P([M(uw(300), 0), L(0, 0), L(0, "h"), L(uw(300), "h")], { fill: false }),
    P([M(uw(700), 0), L("w", 0), L("w", "h"), L(uw(700), "h")], { fill: false })
  ]
};
defs.wave = {
  paths: [P([M(0, uh(500)), C(uw(250), uh(150), uw(500), uh(850), uw(750), uh(500)), C(uw(850), uh(380), uw(950), uh(380), "w", uh(500)), L("w", "h"), C(uw(750), "h", uw(500), uh(800), uw(250), "h"), C(uw(150), "h", uw(50), "h", 0, "h"), Z])]
};
defs.doubleWave = {
  paths: [
    P([M(0, uh(420)), C(uw(200), uh(80), uw(400), uh(760), uw(600), uh(420)), C(uw(740), uh(220), uw(880), uh(220), "w", uh(420)), L("w", uh(640)), C(uw(880), uh(440), uw(740), uh(440), uw(600), uh(640)), C(uw(400), uh(980), uw(200), uh(300), 0, uh(640)), Z])
  ]
};
defs.verticalScroll = {
  paths: [
    P([
      M(0, uh(200)),
      L(uw(200), 0),
      L("w", 0),
      L("w", uh(850)),
      C(uw(750), "h", uw(200), "h", uw(200), uh(850)),
      L(0, uh(850)),
      Z
    ]),
    P([
      M(0, uh(200)),
      C(uw(80), uh(100), uw(120), uh(100), uw(200), uh(200)),
      C(uw(120), uh(300), uw(80), uh(300), 0, uh(200)),
      Z
    ])
  ]
};
defs.horizontalScroll = {
  paths: [
    P([
      M(uw(200), 0),
      L("w", 0),
      L("w", uh(800)),
      L(uw(200), uh(800)),
      C(uw(100), uh(800), 0, uh(800), 0, uh(600)),
      L(0, uh(200)),
      Z
    ]),
    P([
      M(uw(200), 0),
      C(uw(120), uh(80), uw(120), uh(120), uw(200), uh(200)),
      C(uw(280), uh(120), uw(280), uh(80), uw(200), 0),
      Z
    ])
  ]
};
defs.funnel = {
  avLst: [av("adj", 25000)],
  gdLst: [gd("a", "pin 0 adj 50000"), gd("y1", "*/ h a 100000"), gd("xt", "*/ w a 100000"), gd("x1", "+- hc 0 xt"), gd("x2", "+- hc xt 0")],
  paths: [poly([[0, 0], ["w", 0], ["x2", "y1"], ["x2", "h"], ["x1", "h"], ["x1", "y1"]])]
};
function gearDef(teeth: number): PresetShapeDef {
  const gdLst: GuideFormula[] = [];
  const cmds: PresetPathCommand[] = [];
  const total = teeth * 4;
  for (let k = 0; k < total; k++) {
    const deg = -90 + (360 * k) / total;
    const rad = (deg * Math.PI) / 180;
    const phase = k % 4;
    const r = phase === 0 || phase === 3 ? 0.75 : 1;
    const cosK = Math.round(Math.cos(rad) * 100000 * r);
    const sinK = Math.round(Math.sin(rad) * 100000 * r);
    gdLst.push(gd(`dx${k}`, `*/ w ${cosK} 200000`));
    gdLst.push(gd(`x${k}`, `+- hc dx${k} 0`));
    gdLst.push(gd(`dy${k}`, `*/ h ${sinK} 200000`));
    gdLst.push(gd(`y${k}`, `+- vc dy${k} 0`));
    cmds.push(k === 0 ? M(`x${k}`, `y${k}`) : L(`x${k}`, `y${k}`));
  }
  cmds.push(Z);
  gdLst.push(gd("rx", "*/ w 300 1000"), gd("ry", "*/ h 300 1000"));
  // 内孔圆心 (hc, vc)、半径 (0.3w, 0.3h)；起点取孔底 (hc, 0.8h)，逆时针扫两段 180° 与外轮廓相反以挖孔
  cmds.push(M("hc", "*/ h 800 1000"), A("rx", "ry", 5400000, -10800000), A("rx", "ry", 16200000, -10800000), Z);
  return { gdLst, paths: [P(cmds)] };
}
defs.gear6 = gearDef(6);
defs.gear9 = gearDef(9);
defs.chartPlus = defs.plus;
defs.chartStar = defs.star5;
defs.chartX = {
  paths: [
    poly([[uw(100), 0], [uw(300), 0], ["hc", uh(350)], [uw(700), 0], [uw(900), 0], [uw(620), uh(500)], [uw(900), "h"], [uw(700), "h"], ["hc", uh(650)], [uw(300), "h"], [uw(100), "h"], [uw(380), uh(500)]])
  ]
};
defs.ribbon = {
  paths: [
    P([M(0, 0), L("w", 0), L("w", uh(750)), L(0, uh(750)), Z]),
    poly([[0, uh(600)], [uw(250), uh(600)], [uw(250), "h"], [0, "h"], [uw(150), uh(800)]]),
    poly([["w", uh(600)], [uw(750), uh(600)], [uw(750), "h"], ["w", "h"], [uw(850), uh(800)]])
  ]
};
defs.ribbon2 = {
  paths: [
    P([M(0, 0), L("w", 0), L("w", uh(400)), L(0, uh(400)), Z]),
    poly([[0, uh(300)], [uw(250), uh(300)], [uw(250), "h"], [uw(150), uh(850)]]),
    poly([["w", uh(300)], [uw(750), uh(300)], [uw(750), "h"], [uw(850), uh(850)]])
  ]
};
defs.ellipseRibbon = {
  paths: [
    P([M(uw(200), uh(100)), A(uw(300), uh(400), 16200000, 10800000), A(uw(300), uh(400), 5400000, 10800000), Z]),
    poly([[uw(200), uh(600)], [uw(150), "h"], [0, "h"], [uw(100), uh(750)]])
  ]
};
defs.ellipseRibbon2 = defs.ellipseRibbon;
defs.leftRightRibbon = defs.ribbon;
defs.foldedCorner = defs.foldCorner;
defs.rightTriangle = defs.rtTriangle;
defs.actionButtonBlank = roundRectDef(16667);

/*
 * 动作按钮：圆角矩形外壳（roundRect adj=16667）+ 内部角标。
 * 内部角标按 ECMA-376 Part 1 PresetShapeDefinitions.xml（MS-ODRAW 官方公式）改写：
 * 保留官方 gdLst 引导线（dx2/g9/g10/g11/g12 等以 hc/vc/ss 为中心表达式），
 * 主填充路径取官方第一段符号路径，描边路径取官方 fill="none" 符号轮廓
 *（省略 darken/lighten 立体分层路径，避免依赖主题填充色变换）。
 */
{
  const baseGs: GuideFormula[] = [
    gd("dx2", "*/ ss 3 8"),
    gd("g9", "+- vc 0 dx2"),
    gd("g10", "+- vc dx2 0"),
    gd("g11", "+- hc 0 dx2"),
    gd("g12", "+- hc dx2 0")
  ];
  const btn = (extra: GuideFormula[], fill: PresetPathCommand[], outline: PresetPathCommand[]): PresetShapeDef => {
    const r = roundRectDef(16667);
    return {
      avLst: r.avLst,
      gdLst: [...(r.gdLst ?? []), ...baseGs, ...extra],
      paths: [
        ...r.paths,
        P(fill, { fill: true, stroke: false }),
        P(outline, { fill: false, stroke: true })
      ]
    };
  };
  // 尺寸基准：g13 = 3/4 ss，各按钮以 g13 的分数比例定位符号
  const g13 = gd("g13", "*/ ss 3 4");
  defs.actionButtonBackPrevious = btn(
    [],
    [M("g11", "vc"), L("g12", "g9"), L("g12", "g10"), Z],
    [M("g11", "vc"), L("g12", "g9"), L("g12", "g10"), Z]
  );
  defs.actionButtonForwardNext = btn(
    [],
    [M("g12", "vc"), L("g11", "g9"), L("g11", "g10"), Z],
    [M("g12", "vc"), L("g11", "g10"), L("g11", "g9"), Z]
  );
  defs.actionButtonBeginning = btn(
    [
      g13,
      gd("g14", "*/ g13 1 8"),
      gd("g15", "*/ g13 1 4"),
      gd("g16", "+- g11 g14 0"),
      gd("g17", "+- g11 g15 0")
    ],
    [M("g17", "vc"), L("g12", "g9"), L("g12", "g10"), Z, M("g16", "g9"), L("g11", "g9"), L("g11", "g10"), L("g16", "g10"), Z],
    [M("g17", "vc"), L("g12", "g9"), L("g12", "g10"), Z, M("g16", "g9"), L("g16", "g10"), L("g11", "g10"), L("g11", "g9"), Z]
  );
  defs.actionButtonEnd = btn(
    [
      g13,
      gd("g14", "*/ g13 3 4"),
      gd("g15", "*/ g13 7 8"),
      gd("g16", "+- g11 g14 0"),
      gd("g17", "+- g11 g15 0")
    ],
    [M("g16", "vc"), L("g11", "g9"), L("g11", "g10"), Z, M("g17", "g9"), L("g12", "g9"), L("g12", "g10"), L("g17", "g10"), Z],
    [M("g16", "vc"), L("g11", "g10"), L("g11", "g9"), Z, M("g17", "g9"), L("g12", "g9"), L("g12", "g10"), L("g17", "g10"), Z]
  );
  defs.actionButtonHome = btn(
    [
      g13,
      gd("g14", "*/ g13 1 16"),
      gd("g15", "*/ g13 1 8"),
      gd("g16", "*/ g13 3 16"),
      gd("g17", "*/ g13 5 16"),
      gd("g18", "*/ g13 7 16"),
      gd("g19", "*/ g13 9 16"),
      gd("g20", "*/ g13 11 16"),
      gd("g21", "*/ g13 3 4"),
      gd("g22", "*/ g13 13 16"),
      gd("g23", "*/ g13 7 8"),
      gd("g24", "+- g9 g14 0"),
      gd("g25", "+- g9 g16 0"),
      gd("g26", "+- g9 g17 0"),
      gd("g27", "+- g9 g21 0"),
      gd("g28", "+- g11 g15 0"),
      gd("g29", "+- g11 g18 0"),
      gd("g30", "+- g11 g19 0"),
      gd("g31", "+- g11 g20 0"),
      gd("g32", "+- g11 g22 0"),
      gd("g33", "+- g11 g23 0")
    ],
    [
      M("hc", "g9"),
      L("g11", "vc"),
      L("g28", "vc"),
      L("g28", "g10"),
      L("g33", "g10"),
      L("g33", "vc"),
      L("g12", "vc"),
      L("g32", "g26"),
      L("g32", "g24"),
      L("g31", "g24"),
      L("g31", "g25"),
      Z
    ],
    [
      M("hc", "g9"),
      L("g31", "g25"),
      L("g31", "g24"),
      L("g32", "g24"),
      L("g32", "g26"),
      L("g12", "vc"),
      L("g33", "vc"),
      L("g33", "g10"),
      L("g28", "g10"),
      L("g28", "vc"),
      L("g11", "vc"),
      Z,
      M("g31", "g25"),
      L("g32", "g26"),
      M("g33", "vc"),
      L("g28", "vc"),
      M("g29", "g10"),
      L("g29", "g27"),
      L("g30", "g27"),
      L("g30", "g10")
    ]
  );
  defs.actionButtonReturn = btn(
    [
      g13,
      gd("g14", "*/ g13 7 8"),
      gd("g15", "*/ g13 3 4"),
      gd("g16", "*/ g13 5 8"),
      gd("g17", "*/ g13 3 8"),
      gd("g18", "*/ g13 1 4"),
      gd("g19", "+- g9 g15 0"),
      gd("g20", "+- g9 g16 0"),
      gd("g21", "+- g9 g18 0"),
      gd("g22", "+- g11 g14 0"),
      gd("g23", "+- g11 g15 0"),
      gd("g24", "+- g11 g16 0"),
      gd("g25", "+- g11 g17 0"),
      gd("g26", "+- g11 g18 0"),
      gd("g27", "*/ g13 1 8")
    ],
    [
      M("g12", "g21"),
      L("g23", "g9"),
      L("hc", "g21"),
      L("g24", "g21"),
      L("g24", "g20"),
      A("g27", "g27", 0, 5400000),
      L("g25", "g19"),
      A("g27", "g27", 5400000, 5400000),
      L("g26", "g21"),
      L("g11", "g21"),
      L("g11", "g20"),
      A("g17", "g17", 10800000, -5400000),
      L("hc", "g10"),
      A("g17", "g17", 5400000, -5400000),
      L("g22", "g21"),
      Z
    ],
    [
      M("g12", "g21"),
      L("g22", "g21"),
      L("g22", "g20"),
      A("g17", "g17", 0, 5400000),
      L("g25", "g10"),
      A("g17", "g17", 5400000, 5400000),
      L("g11", "g21"),
      L("g26", "g21"),
      L("g26", "g20"),
      A("g27", "g27", 10800000, -5400000),
      L("hc", "g19"),
      A("g27", "g27", 5400000, -5400000),
      L("g24", "g21"),
      L("hc", "g21"),
      L("g23", "g9"),
      Z
    ]
  );
  defs.actionButtonDocument = btn(
    [
      // 文档图标以 dx1 重新定义 g11/g12（覆盖基础引导线）
      gd("dx1", "*/ ss 9 32"),
      gd("g11", "+- hc 0 dx1"),
      gd("g12", "+- hc dx1 0"),
      gd("g13", "*/ ss 3 16"),
      gd("g14", "+- g12 0 g13"),
      gd("g15", "+- g9 g13 0")
    ],
    [M("g11", "g9"), L("g14", "g9"), L("g12", "g15"), L("g12", "g10"), L("g11", "g10"), Z],
    [M("g11", "g9"), L("g14", "g9"), L("g12", "g15"), L("g12", "g10"), L("g11", "g10"), Z, M("g12", "g15"), L("g14", "g15"), L("g14", "g9")]
  );
  defs.actionButtonInformation = btn(
    [
      g13,
      gd("g14", "*/ g13 1 32"),
      gd("g17", "*/ g13 5 16"),
      gd("g18", "*/ g13 3 8"),
      gd("g19", "*/ g13 13 32"),
      gd("g20", "*/ g13 19 32"),
      gd("g22", "*/ g13 11 16"),
      gd("g23", "*/ g13 13 16"),
      gd("g24", "*/ g13 7 8"),
      gd("g25", "+- g9 g14 0"),
      gd("g28", "+- g9 g17 0"),
      gd("g29", "+- g9 g18 0"),
      gd("g30", "+- g9 g23 0"),
      gd("g31", "+- g9 g24 0"),
      gd("g32", "+- g11 g17 0"),
      gd("g34", "+- g11 g19 0"),
      gd("g35", "+- g11 g20 0"),
      gd("g37", "+- g11 g22 0"),
      gd("g38", "*/ g13 3 32")
    ],
    [M("hc", "g9"), A("dx2", "dx2", 16200000, 21600000), Z],
    [
      M("hc", "g9"),
      A("dx2", "dx2", 16200000, 21600000),
      Z,
      M("hc", "g25"),
      A("g38", "g38", 16200000, 21600000),
      M("g32", "g28"),
      L("g35", "g28"),
      L("g35", "g30"),
      L("g37", "g30"),
      L("g37", "g31"),
      L("g32", "g31"),
      L("g32", "g30"),
      L("g34", "g30"),
      L("g34", "g29"),
      L("g32", "g29"),
      Z
    ]
  );
  defs.actionButtonHelp = btn(
    [
      g13,
      gd("g14", "*/ g13 1 7"),
      gd("g15", "*/ g13 3 14"),
      gd("g16", "*/ g13 2 7"),
      gd("g19", "*/ g13 3 7"),
      gd("g20", "*/ g13 4 7"),
      gd("g21", "*/ g13 17 28"),
      gd("g23", "*/ g13 21 28"),
      gd("g24", "*/ g13 11 14"),
      gd("g27", "+- g9 g16 0"),
      gd("g29", "+- g9 g21 0"),
      gd("g30", "+- g9 g23 0"),
      gd("g31", "+- g9 g24 0"),
      gd("g33", "+- g11 g15 0"),
      gd("g36", "+- g11 g19 0"),
      gd("g37", "+- g11 g20 0"),
      gd("g41", "*/ g13 1 14"),
      gd("g42", "*/ g13 3 28")
    ],
    [
      M("g33", "g27"),
      A("g16", "g16", 10800000, 10800000),
      A("g14", "g15", 0, 5400000),
      A("g41", "g42", 16200000, -5400000),
      L("g37", "g30"),
      L("g36", "g30"),
      L("g36", "g29"),
      A("g14", "g15", 10800000, 5400000),
      A("g41", "g42", 5400000, -5400000),
      A("g14", "g14", 0, -10800000),
      Z,
      M("hc", "g31"),
      A("g42", "g42", 16200000, 21600000),
      Z
    ],
    [
      M("g33", "g27"),
      A("g16", "g16", 10800000, 10800000),
      A("g14", "g15", 0, 5400000),
      A("g41", "g42", 16200000, -5400000),
      L("g37", "g30"),
      L("g36", "g30"),
      L("g36", "g29"),
      A("g14", "g15", 10800000, 5400000),
      A("g41", "g42", 5400000, -5400000),
      A("g14", "g14", 0, -10800000),
      Z,
      M("hc", "g31"),
      A("g42", "g42", 16200000, 21600000),
      Z
    ]
  );
  defs.actionButtonSound = btn(
    [
      g13,
      gd("g14", "*/ g13 1 8"),
      gd("g15", "*/ g13 5 16"),
      gd("g16", "*/ g13 5 8"),
      gd("g17", "*/ g13 11 16"),
      gd("g18", "*/ g13 3 4"),
      gd("g19", "*/ g13 7 8"),
      gd("g20", "+- g9 g14 0"),
      gd("g21", "+- g9 g15 0"),
      gd("g22", "+- g9 g17 0"),
      gd("g23", "+- g9 g19 0"),
      gd("g24", "+- g11 g15 0"),
      gd("g25", "+- g11 g16 0"),
      gd("g26", "+- g11 g18 0")
    ],
    [M("g11", "g21"), L("g11", "g22"), L("g24", "g22"), L("g25", "g10"), L("g25", "g9"), L("g24", "g21"), Z],
    [
      M("g11", "g21"),
      L("g24", "g21"),
      L("g25", "g9"),
      L("g25", "g10"),
      L("g24", "g22"),
      L("g11", "g22"),
      Z,
      M("g26", "g21"),
      L("g12", "g20"),
      M("g26", "vc"),
      L("g12", "vc"),
      M("g26", "g22"),
      L("g12", "g23")
    ]
  );
  defs.actionButtonMovie = btn(
    [
      g13,
      gd("g14", "*/ g13 1455 21600"),
      gd("g15", "*/ g13 1905 21600"),
      gd("g16", "*/ g13 2325 21600"),
      gd("g17", "*/ g13 16155 21600"),
      gd("g18", "*/ g13 17010 21600"),
      gd("g19", "*/ g13 19335 21600"),
      gd("g20", "*/ g13 19725 21600"),
      gd("g21", "*/ g13 20595 21600"),
      gd("g22", "*/ g13 5280 21600"),
      gd("g23", "*/ g13 5730 21600"),
      gd("g24", "*/ g13 6630 21600"),
      gd("g25", "*/ g13 7492 21600"),
      gd("g26", "*/ g13 9067 21600"),
      gd("g27", "*/ g13 9555 21600"),
      gd("g28", "*/ g13 13342 21600"),
      gd("g29", "*/ g13 14580 21600"),
      gd("g30", "*/ g13 15592 21600"),
      gd("g31", "+- g11 g14 0"),
      gd("g32", "+- g11 g15 0"),
      gd("g33", "+- g11 g16 0"),
      gd("g34", "+- g11 g17 0"),
      gd("g35", "+- g11 g18 0"),
      gd("g36", "+- g11 g19 0"),
      gd("g37", "+- g11 g20 0"),
      gd("g38", "+- g11 g21 0"),
      gd("g39", "+- g9 g22 0"),
      gd("g40", "+- g9 g23 0"),
      gd("g41", "+- g9 g24 0"),
      gd("g42", "+- g9 g25 0"),
      gd("g43", "+- g9 g26 0"),
      gd("g44", "+- g9 g27 0"),
      gd("g45", "+- g9 g28 0"),
      gd("g46", "+- g9 g29 0"),
      gd("g47", "+- g9 g30 0"),
      gd("g48", "+- g9 g31 0")
    ],
    [
      M("g11", "g39"),
      L("g11", "g44"),
      L("g31", "g44"),
      L("g32", "g43"),
      L("g33", "g43"),
      L("g33", "g47"),
      L("g35", "g47"),
      L("g35", "g45"),
      L("g36", "g45"),
      L("g38", "g46"),
      L("g12", "g46"),
      L("g12", "g41"),
      L("g38", "g41"),
      L("g37", "g42"),
      L("g35", "g42"),
      L("g35", "g41"),
      L("g34", "g40"),
      L("g32", "g40"),
      L("g31", "g39"),
      Z
    ],
    [
      M("g11", "g39"),
      L("g31", "g39"),
      L("g32", "g40"),
      L("g34", "g40"),
      L("g35", "g41"),
      L("g35", "g42"),
      L("g37", "g42"),
      L("g38", "g41"),
      L("g12", "g41"),
      L("g12", "g46"),
      L("g38", "g46"),
      L("g36", "g45"),
      L("g35", "g45"),
      L("g35", "g47"),
      L("g33", "g47"),
      L("g33", "g43"),
      L("g32", "g43"),
      L("g31", "g44"),
      L("g11", "g44"),
      Z
    ]
  );
}

/* 兼容别名：部分导出实现中使用的别名 */
defs.rightArrowCallout = defs.rightArrowCallout ?? rightArrowDef(25000, 25000);

/** 别名映射（不同工具/规范版本使用的大小写或别名） */
const PRESET_ALIASES: Record<string, string> = {
  foldedCorner: "foldCorner",
  rightTriangle: "rtTriangle",
  pluse: "plus"
};

/** 全量预设形状定义表 */
export const presetShapeDefinitions: Record<string, PresetShapeDef> = defs;

export const presetShapeNameList: string[] = Object.keys(defs).sort();

export function hasPresetShape(name: string): boolean {
  return !!(defs[name] ?? defs[PRESET_ALIASES[name] ?? ""]);
}

export function getPresetShapeDef(name: string): PresetShapeDef | undefined {
  return defs[name] ?? defs[PRESET_ALIASES[name] ?? ""];
}

/* ───────────────────────── 求值解析 ───────────────────────── */

export interface ResolvedPresetPath {
  cmds: PathCmd[];
  fill: boolean;
  stroke: boolean;
}

export interface ResolvedPresetGeometry {
  paths: ResolvedPresetPath[];
  bounds: Bounds;
  /** 文本区域（相对形状左上角，填充命令坐标系） */
  textBounds: Bounds;
}

function evalCoord(v: PresetCoord, env: GuideEnv): number {
  return typeof v === "number" ? v : evalGuideFormula(v, env);
}

/** 展开预设路径定义（含 arcTo → 贝塞尔） */
export function resolvePresetCommands(
  cmds: readonly PresetPathCommand[],
  env: GuideEnv
): PathCmd[] {
  const out: PathCmd[] = [];
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  for (const cmd of cmds) {
    switch (cmd.c) {
      case "M": {
        cx = sx = evalCoord(cmd.x, env);
        cy = sy = evalCoord(cmd.y, env);
        out.push({ c: "M", x: cx, y: cy });
        break;
      }
      case "L": {
        cx = evalCoord(cmd.x, env);
        cy = evalCoord(cmd.y, env);
        out.push({ c: "L", x: cx, y: cy });
        break;
      }
      case "C": {
        const x1 = evalCoord(cmd.x1, env);
        const y1 = evalCoord(cmd.y1, env);
        const x2 = evalCoord(cmd.x2, env);
        const y2 = evalCoord(cmd.y2, env);
        cx = evalCoord(cmd.x, env);
        cy = evalCoord(cmd.y, env);
        out.push({ c: "C", x1, y1, x2, y2, x: cx, y: cy });
        break;
      }
      case "Q": {
        const x1 = evalCoord(cmd.x1, env);
        const y1 = evalCoord(cmd.y1, env);
        cx = evalCoord(cmd.x, env);
        cy = evalCoord(cmd.y, env);
        out.push({ c: "Q", x1, y1, x: cx, y: cy });
        break;
      }
      case "A": {
        const wR = evalCoord(cmd.wR, env);
        const hR = evalCoord(cmd.hR, env);
        const stAng = evalCoord(cmd.stAng, env);
        const swAng = evalCoord(cmd.swAng, env);
        const res = arcToBeziers(cx, cy, wR, hR, stAng, swAng);
        out.push(...res.cmds);
        cx = res.endX;
        cy = res.endY;
        break;
      }
      case "Z":
        out.push({ c: "Z" });
        cx = sx;
        cy = sy;
        break;
    }
  }
  return out;
}

/** 解析预设形状为实际坐标路径（坐标单位为 px，与传入的 w/h 一致） */
export function resolvePresetGeometry(
  preset: string,
  w: number,
  h: number,
  adj?: Record<string, number>
): ResolvedPresetGeometry | undefined {
  const def = getPresetShapeDef(preset);
  if (!def) return undefined;
  const base = shapeBaseEnv(w, h);
  const avFormulas: GuideFormula[] = (def.avLst ?? []).map(a => ({
    name: a.name,
    fmla: adj && adj[a.name] !== undefined ? `val ${adj[a.name]}` : a.fmla
  }));
  const env = resolveGuideFormulas(avFormulas, base);
  for (const g of def.gdLst ?? []) env[g.name] = evalGuideFormula(g.fmla, env);
  const paths: ResolvedPresetPath[] = def.paths.map(p => ({
    cmds: resolvePresetCommands(p.cmds, env),
    fill: p.fill !== false && !def.line,
    stroke: p.stroke !== false
  }));
  const bounds = pathBounds(paths.length > 0 ? paths[0].cmds : []);
  let textBounds: Bounds = { x: 0, y: 0, w, h };
  if (def.textRect) {
    const x = evalCoord(def.textRect.l, env);
    const y = evalCoord(def.textRect.t, env);
    const r = evalCoord(def.textRect.r, env);
    const b = evalCoord(def.textRect.b, env);
    textBounds = { x, y, w: Math.max(0, r - x), h: Math.max(0, b - y) };
  }
  return { paths, bounds, textBounds };
}

/** 自定义几何路径定义（custGeom） */
export interface CustomPathInput {
  /** 路径坐标系宽高（a:path@w/@h）；缺省按目标宽高 */
  w?: number;
  h?: number;
  fill?: boolean;
  stroke?: boolean;
  cmds: PresetPathCommand[];
}

/** 将 custGeom 路径按目标宽高缩放解析为实际坐标 */
export function resolveCustomGeometry(
  paths: readonly CustomPathInput[],
  targetW: number,
  targetH: number,
  adj?: Record<string, number>
): ResolvedPresetPath[] {
  const out: ResolvedPresetPath[] = [];
  for (const p of paths) {
    const pw = p.w && p.w > 0 ? p.w : Math.max(1, targetW);
    const ph = p.h && p.h > 0 ? p.h : Math.max(1, targetH);
    const env: GuideEnv = { ...shapeBaseEnv(pw, ph), ...(adj ?? {}) };
    let cmds = resolvePresetCommands(p.cmds, env);
    if (pw !== targetW || ph !== targetH) {
      cmds = transformPath(cmds, scaleMatrix(targetW / pw, targetH / ph));
    }
    out.push({ cmds, fill: p.fill !== false, stroke: p.stroke !== false });
  }
  return out;
}
