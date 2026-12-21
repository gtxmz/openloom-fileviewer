import { describe, it, expect } from "vitest";
import {
  evalGuideFormula,
  resolveGuideFormulas,
  shapeBaseEnv,
  tokenizeGuideFormula
} from "./guide";
import {
  identityMatrix,
  multiplyMatrix,
  translateMatrix,
  scaleMatrix,
  rotateMatrix,
  rotateAboutMatrix,
  transformPoint,
  transformPath,
  arcToBeziers,
  ellipseCmds,
  pathBounds,
  pathToSvg,
  rectCmds,
  polygonCmds
} from "./path";
import {
  presetShapeDefinitions,
  presetShapeNameList,
  hasPresetShape,
  resolvePresetGeometry,
  resolveCustomGeometry
} from "./presets";

describe("DrawingML gd 公式求值", () => {
  it("基础函数", () => {
    expect(evalGuideFormula("val 123", {})).toBe(123);
    expect(evalGuideFormula("abs -5", {})).toBe(5);
    expect(evalGuideFormula("sqrt 9", {})).toBeCloseTo(3);
    expect(evalGuideFormula("max 3 7", {})).toBe(7);
    expect(evalGuideFormula("min 3 7", {})).toBe(3);
    expect(evalGuideFormula("pin 10 5 20", {})).toBe(10);
    expect(evalGuideFormula("pin 10 15 20", {})).toBe(15);
    expect(evalGuideFormula("pin 10 25 20", {})).toBe(20);
    expect(evalGuideFormula("if 0 2 3", {})).toBe(3);
    expect(evalGuideFormula("if 1 2 3", {})).toBe(2);
    expect(evalGuideFormula("mod 3 4 0", {})).toBeCloseTo(5);
  });

  it("角度函数以 60000 分之一度为单位", () => {
    expect(evalGuideFormula("sin 5400000", {})).toBeCloseTo(1, 6);
    expect(evalGuideFormula("cos 10800000", {})).toBeCloseTo(-1, 6);
    expect(evalGuideFormula("tan 2700000", {})).toBeCloseTo(1, 6);
    const a = evalGuideFormula("at2 1 1", {});
    expect(a).toBeCloseTo(2700000, 3);
    expect(evalGuideFormula("cat2 10 1 0", {})).toBeCloseTo(10, 5);
    expect(evalGuideFormula("sat2 10 1 0", {})).toBeCloseTo(0, 5);
  });

  it("变参运算型前缀函数", () => {
    expect(evalGuideFormula("*/ 20 2 5", {})).toBe(8);
    expect(evalGuideFormula("*/ 1 2 0 4", {})).toBe(0);
    expect(evalGuideFormula("+- 10 2 3", {})).toBe(9);
    expect(evalGuideFormula("+/ 10 20 30 3", {})).toBe(20);
    expect(evalGuideFormula("+/ 10 20 0", {})).toBe(0);
  });

  it("引导线按序求值并可引用先定义的变量", () => {
    const env = resolveGuideFormulas(
      [
        { name: "a", fmla: "*/ w 1 4" },
        { name: "b", fmla: "+- w 0 a" }
      ],
      shapeBaseEnv(200, 100)
    );
    expect(env.a).toBe(50);
    expect(env.b).toBe(150);
    expect(env.ss).toBe(100);
    expect(env.ls).toBe(200);
  });

  it("分词支持负数、小数与未知符号跳过", () => {
    const toks = tokenizeGuideFormula("*/ -1.5 2.25e2");
    expect(toks[0]).toBe("*/");
    expect(toks[1]).toBeCloseTo(-1.5);
    expect(toks[2]).toBeCloseTo(225);
  });
});

describe("路径与矩阵原语", () => {
  it("矩阵复合与点变换", () => {
    const m = multiplyMatrix(translateMatrix(10, 20), scaleMatrix(2, 3));
    expect(transformPoint(m, 4, 5)).toEqual([18, 35]);
    expect(transformPoint(identityMatrix(), 7, 8)).toEqual([7, 8]);
    const r = rotateAboutMatrix(90, 0, 0);
    const [x, y] = transformPoint(r, 1, 0);
    expect(x).toBeCloseTo(0);
    expect(y).toBeCloseTo(1);
    const m2 = multiplyMatrix(translateMatrix(1, 0), rotateMatrix(90));
    const [x2, y2] = transformPoint(m2, 1, 0);
    expect(x2).toBeCloseTo(1);
    expect(y2).toBeCloseTo(1);
  });

  it("路径整体仿射变换", () => {
    const cmds = rectCmds(0, 0, 10, 5);
    const transformed = transformPath(cmds, scaleMatrix(2, 3));
    const b = pathBounds(transformed);
    expect(b.x).toBe(0);
    expect(b.y).toBe(0);
    expect(b.w).toBe(20);
    expect(b.h).toBe(15);
    expect(pathToSvg(transformed)).toContain("M0 0");
  });

  it("arcToBeziers 四分之一弧终点正确", () => {
    const res = arcToBeziers(50, 0, 50, 50, 16200000, 5400000);
    // 圆心 (50, 50)，从上方点 (50, 0) 顺时针扫到右方点 (100, 50)
    expect(res.endX).toBeCloseTo(100, 5);
    expect(res.endY).toBeCloseTo(50, 5);
    expect(res.cmds.length).toBeGreaterThan(0);
    expect(res.cmds[0].c).toBe("C");
  });

  it("ellipseCmds 与 pathBounds 精确包围盒", () => {
    const cmds = ellipseCmds(100, 60, 40, 20);
    const b = pathBounds(cmds);
    expect(b.x).toBeCloseTo(60, 4);
    expect(b.y).toBeCloseTo(40, 4);
    expect(b.w).toBeCloseTo(80, 4);
    expect(b.h).toBeCloseTo(40, 4);
  });

  it("pathBounds 处理贝塞尔极值", () => {
    const b = pathBounds([{ c: "M", x: 0, y: 0 }, { c: "C", x1: 0, y1: 100, x2: 100, y2: 100, x: 100, y: 0 }]);
    expect(b.y).toBeCloseTo(0, 4);
    expect(b.h).toBeCloseTo(75, 4);
  });

  it("polygonCmds 构造闭合多边形", () => {
    const cmds = polygonCmds([
      [0, 0],
      [10, 0],
      [5, 10]
    ]);
    expect(cmds[0].c).toBe("M");
    expect(cmds[cmds.length - 1].c).toBe("Z");
    expect(pathBounds(cmds).h).toBe(10);
  });
});

describe("预设形状表", () => {
  const samples = [
    "rect",
    "roundRect",
    "ellipse",
    "line",
    "triangle",
    "diamond",
    "chevron",
    "rightArrow",
    "star5",
    "flowChartDecision",
    "wedgeRectCallout",
    "can",
    "heart",
    "gear6",
    "cloud",
    "smileyFace"
  ];

  it("典型预设存在且路径可解析出有限坐标", () => {
    for (const name of samples) {
      expect(hasPresetShape(name), name).toBe(true);
      const geo = resolvePresetGeometry(name, 200, 120);
      expect(geo, name).toBeTruthy();
      const paths = geo!.paths;
      expect(paths.length, name).toBeGreaterThan(0);
      let cmdCount = 0;
      for (const p of paths) {
        cmdCount += p.cmds.length;
        for (const c of p.cmds) {
          if (c.c === "M" || c.c === "L") {
            expect(Number.isFinite(c.x), name).toBe(true);
            expect(Number.isFinite(c.y), name).toBe(true);
          } else if (c.c === "Z") {
            // ok
          } else {
            expect(Number.isFinite(c.x), name).toBe(true);
            expect(Number.isFinite(c.y), name).toBe(true);
          }
        }
      }
      expect(cmdCount, name).toBeGreaterThan(1);
    }
  });

  it("全表所有预设均可在两种尺寸下解析且不产生 NaN", () => {
    for (const name of presetShapeNameList) {
      for (const [w, h] of [
        [160, 90],
        [90, 160]
      ] as const) {
        const geo = resolvePresetGeometry(name, w, h);
        expect(geo, name).toBeTruthy();
        for (const p of geo!.paths) {
          for (const c of p.cmds) {
            if (c.c === "Z") continue;
            if (c.c === "M" || c.c === "L") {
              expect(Number.isFinite(c.x), `${name} x`).toBe(true);
              expect(Number.isFinite(c.y), `${name} y`).toBe(true);
            } else if (c.c === "C") {
              expect(Number.isFinite(c.x1) && Number.isFinite(c.y1) && Number.isFinite(c.x2) && Number.isFinite(c.y2) && Number.isFinite(c.x) && Number.isFinite(c.y), name).toBe(true);
            } else if (c.c === "Q") {
              expect(Number.isFinite(c.x1) && Number.isFinite(c.y1) && Number.isFinite(c.x) && Number.isFinite(c.y), name).toBe(true);
            }
          }
        }
        const b = pathBounds(geo!.paths[0]?.cmds ?? []);
        expect(Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.w) && Number.isFinite(b.h), name).toBe(true);
      }
    }
  });

  it("rect/ellipse/roundRect 包围盒贴合形状框", () => {
    const rect = resolvePresetGeometry("rect", 200, 100)!;
    expect(rect.bounds).toEqual({ x: 0, y: 0, w: 200, h: 100 });
    const ellipse = resolvePresetGeometry("ellipse", 200, 100)!;
    expect(ellipse.bounds.x).toBeCloseTo(0, 3);
    expect(ellipse.bounds.y).toBeCloseTo(0, 3);
    expect(ellipse.bounds.w).toBeCloseTo(200, 2);
    expect(ellipse.bounds.h).toBeCloseTo(100, 2);
    const rr = resolvePresetGeometry("roundRect", 200, 100)!;
    expect(rr.bounds.x).toBeCloseTo(0, 3);
    expect(rr.bounds.w).toBeCloseTo(200, 3);
    expect(rr.bounds.h).toBeCloseTo(100, 3);
  });

  it("调整值 adj 影响预设解析结果", () => {
    const r1 = resolvePresetGeometry("roundRect", 200, 100, { adj: 0 })!;
    const r2 = resolvePresetGeometry("roundRect", 200, 100, { adj: 50000 })!;
    expect(r2.paths[0].cmds.length).toBeGreaterThan(r1.paths[0].cmds.length);
    expect(pathBounds(r1.paths[0].cmds)).toEqual({ x: 0, y: 0, w: 200, h: 100 });
  });

  it("gear6/gear9 引导线公式求值后顶点落在形状框内且内孔为反向环绕", () => {
    for (const [name, teeth] of [
      ["gear6", 6],
      ["gear9", 9]
    ] as const) {
      const geo = resolvePresetGeometry(name, 110, 110)!;
      const cmds = geo.paths[0].cmds;
      const outerPts = cmds
        .slice(0, teeth * 4)
        .filter(c => c.c === "M" || c.c === "L") as Array<{ x: number; y: number }>;
      expect(outerPts.length, name).toBe(teeth * 4);
      const xs = outerPts.map(p => p.x);
      const ys = outerPts.map(p => p.y);
      expect(Math.min(...xs), name).toBeGreaterThanOrEqual(-0.01);
      expect(Math.max(...xs), name).toBeLessThanOrEqual(110.01);
      // 齿顶半径达到形状框的一半：水平方向应触达左右边界
      expect(Math.min(...xs), name).toBeLessThan(1);
      expect(Math.max(...xs), name).toBeGreaterThan(109);
      expect(Math.min(...ys), name).toBeGreaterThanOrEqual(0);
      expect(Math.max(...ys), name).toBeLessThanOrEqual(110);
      // 外轮廓与内孔都参与描边，所有顶点（含弧）均不越界
      const b = pathBounds(cmds);
      expect(b.x, name).toBeGreaterThanOrEqual(-0.01);
      expect(b.y, name).toBeGreaterThanOrEqual(-0.01);
      expect(b.x + b.w, name).toBeLessThanOrEqual(110.01);
      expect(b.y + b.h, name).toBeLessThanOrEqual(110.01);
      // 内孔顶点应在中心 0.5h 附近（半径 0.3h）
      const inner = cmds.slice(teeth * 4 + 1).filter(c => c.c === "C") as Array<{ x: number; y: number }>;
      expect(inner.length, name).toBeGreaterThan(0);
      const iy = inner.map(c => c.y);
      expect(Math.min(...iy), name).toBeGreaterThanOrEqual(55 - 33 - 0.01);
      expect(Math.max(...iy), name).toBeLessThanOrEqual(55 + 33 + 0.01);
    }
  });

  it("accentCallout1 按官方定义：框体仅填充不描边、竖条与引线由 adj 定位", () => {
    const w = 321.87;
    const h = 54.67;
    const adj = { adj1: 21949, adj2: -3343, adj3: 178963, adj4: -36560 };
    const geo = resolvePresetGeometry("accentCallout1", w, h, adj)!;
    expect(geo.paths).toHaveLength(3);
    const [frame, bar, line] = geo.paths;
    expect(frame.fill).toBe(true);
    expect(frame.stroke).toBe(false);
    expect(frame.cmds[0]).toEqual({ c: "M", x: 0, y: 0 });
    expect(frame.cmds[2]).toEqual({ c: "L", x: w, y: h });
    // 竖条：x1 = w*adj2/1e5，贯穿框高
    const x1 = (w * adj.adj2) / 100000;
    const y1 = (h * adj.adj1) / 100000;
    const x2 = (w * adj.adj4) / 100000;
    const y2 = (h * adj.adj3) / 100000;
    expect(bar.fill).toBe(false);
    expect(bar.stroke).toBe(true);
    const barPts = bar.cmds as Array<{ c: string; x: number; y: number }>;
    expect(barPts).toHaveLength(2);
    expect(barPts[0].x).toBeCloseTo(x1, 6);
    expect(barPts[0].y).toBeCloseTo(0, 6);
    expect(barPts[1].x).toBeCloseTo(x1, 6);
    expect(barPts[1].y).toBeCloseTo(h, 6);
    expect(x1).toBeCloseTo(-10.76, 2);
    // 引线：(x1,y1) → (x2,y2)
    expect(line.fill).toBe(false);
    expect(line.stroke).toBe(true);
    const linePts = line.cmds as Array<{ c: string; x: number; y: number }>;
    expect(linePts).toHaveLength(2);
    expect(linePts[0].x).toBeCloseTo(x1, 6);
    expect(linePts[0].y).toBeCloseTo(y1, 6);
    expect(linePts[1].x).toBeCloseTo(x2, 6);
    expect(linePts[1].y).toBeCloseTo(y2, 6);
    expect(y1).toBeCloseTo(12.0, 2);
    expect(x2).toBeCloseTo(-117.676, 2);
    expect(y2).toBeCloseTo(97.84, 2);
  });

  it("callout2 / callout3 折点数量与默认调整值符合官方定义", () => {
    const w = 200;
    const h = 100;
    const pts = (cmds: Array<{ c: string; x?: number; y?: number }>) =>
      cmds.map(p => [p.x ?? NaN, p.y ?? NaN] as const);

    expect(resolvePresetGeometry("callout1", w, h)!.paths).toHaveLength(2);
    expect(resolvePresetGeometry("borderCallout1", w, h)!.paths[0].stroke).toBe(true);
    expect(resolvePresetGeometry("callout1", w, h)!.paths[0].stroke).toBe(false);
    expect(resolvePresetGeometry("accentBorderCallout1", w, h)!.paths).toHaveLength(3);

    const c2 = resolvePresetGeometry("accentCallout2", w, h)!;
    expect(c2.paths).toHaveLength(3);
    const l2 = pts(c2.paths[2].cmds as Array<{ c: string; x?: number; y?: number }>);
    expect(l2).toHaveLength(3);
    const want2 = [
      [-16.666, 18.75],
      [-33.334, 18.75],
      [-93.334, 112.5]
    ];
    want2.forEach(([x, y], i) => {
      expect(l2[i][0]).toBeCloseTo(x, 2);
      expect(l2[i][1]).toBeCloseTo(y, 2);
    });

    const c3 = resolvePresetGeometry("accentCallout3", w, h)!;
    expect(c3.paths).toHaveLength(3);
    const l3 = pts(c3.paths[2].cmds as Array<{ c: string; x?: number; y?: number }>);
    expect(l3).toHaveLength(4);
    const want3 = [
      [-16.666, 18.75],
      [-33.334, 18.75],
      [-33.334, 100],
      [-16.666, 112.963]
    ];
    want3.forEach(([x, y], i) => {
      expect(l3[i][0]).toBeCloseTo(x, 2);
      expect(l3[i][1]).toBeCloseTo(y, 2);
    });
  });

  it("基础箭头（right/left/up/down/leftRight/upDown）方向正确且顶点落在形状框内", () => {
    type Pt = { x: number; y: number };
    const ptsOf = (name: string, w: number, h: number, adj?: Record<string, number>): Pt[] =>
      resolvePresetGeometry(name, w, h, adj)!.paths[0].cmds
        .filter(c => c.c === "M" || c.c === "L")
        .map(c => ({ x: Number((c as unknown as Pt).x), y: Number((c as unknown as Pt).y) }));
    const assertInBox = (pts: Pt[], w: number, h: number, name: string) => {
      for (const p of pts) {
        expect(p.x, `${name} x`).toBeGreaterThanOrEqual(-0.01);
        expect(p.x, `${name} x`).toBeLessThanOrEqual(w + 0.01);
        expect(p.y, `${name} y`).toBeGreaterThanOrEqual(-0.01);
        expect(p.y, `${name} y`).toBeLessThanOrEqual(h + 0.01);
      }
    };

    // rightArrow 200×120：ss=120、hl=60 → 箭杆右端 hx=140，尖端 (200,60)
    const right = ptsOf("rightArrow", 200, 120);
    assertInBox(right, 200, 120, "rightArrow");
    expect(right).toContainEqual({ x: 200, y: 60 });
    expect(right.every(p => p.x <= 140.01 || (p.x === 200 && p.y === 60))).toBe(true);
    expect(right.some(p => Math.abs(p.y - 90) < 0.01 && p.x === 0)).toBe(true);

    // leftArrow：箭杆左端 hx=60，尖端 (0,60)
    const left = ptsOf("leftArrow", 200, 120);
    assertInBox(left, 200, 120, "leftArrow");
    expect(left).toContainEqual({ x: 0, y: 60 });
    expect(left.every(p => p.x >= 60 - 0.01 || (p.x === 0 && p.y === 60))).toBe(true);

    // upArrow：箭头底边 hy=60，尖端 (100,0)；箭杆宽 100 → 左右边 50/150
    const up = ptsOf("upArrow", 200, 120);
    assertInBox(up, 200, 120, "upArrow");
    expect(up).toContainEqual({ x: 100, y: 0 });
    expect(up.every(p => p.y >= 60 - 0.01 || (p.y === 0 && p.x === 100))).toBe(true);
    expect(up.some(p => p.x === 150 && p.y === 120)).toBe(true);
    expect(up.some(p => p.x === 50 && p.y === 120)).toBe(true);

    // downArrow：箭头底边 hy=60，尖端 (100,120)
    const down = ptsOf("downArrow", 200, 120);
    assertInBox(down, 200, 120, "downArrow");
    expect(down).toContainEqual({ x: 100, y: 120 });
    expect(down.every(p => p.y <= 60 + 0.01 || (p.y === 120 && p.x === 100))).toBe(true);

    // leftRightArrow：两端尖 (0,60)/(200,60)，箭头底边 x=60/140，箭杆上下边 y=30/90
    const lr = ptsOf("leftRightArrow", 200, 120);
    assertInBox(lr, 200, 120, "leftRightArrow");
    expect(lr).toContainEqual({ x: 0, y: 60 });
    expect(lr).toContainEqual({ x: 200, y: 60 });
    expect(lr).toContainEqual({ x: 60, y: 30 });
    expect(lr).toContainEqual({ x: 140, y: 90 });

    // upDownArrow：adj2=30000 → hl=48，两端尖 (100,0)/(100,160)，箭杆左右边 x=50/150
    const ud = ptsOf("upDownArrow", 200, 160, { adj2: 30000 });
    assertInBox(ud, 200, 160, "upDownArrow");
    expect(ud).toContainEqual({ x: 100, y: 0 });
    expect(ud).toContainEqual({ x: 100, y: 160 });
    expect(ud).toContainEqual({ x: 150, y: 48 });
    expect(ud).toContainEqual({ x: 50, y: 112 });
  });

  it("未知预设返回 undefined", () => {
    expect(resolvePresetGeometry("definitelyNotAShape", 100, 100)).toBeUndefined();
    expect(hasPresetShape("definitelyNotAShape")).toBe(false);
  });

  it("预设表规模不缺失常见形状", () => {
    expect(presetShapeNameList.length).toBeGreaterThanOrEqual(150);
    expect(Object.keys(presetShapeDefinitions).length).toBe(presetShapeNameList.length);
    expect(presetShapeNameList).toContain("foldCorner");
    expect(presetShapeNameList).toContain("rtTriangle");
    expect(presetShapeNameList).toContain("actionButtonBlank");
  });

  it("custGeom 路径按目标尺寸缩放", () => {
    const paths = resolveCustomGeometry(
      [
        {
          w: 100,
          h: 100,
          cmds: [
            { c: "M", x: 0, y: 0 },
            { c: "L", x: "w", y: 0 },
            { c: "L", x: "w", y: "h" },
            { c: "L", x: 0, y: "h" },
            { c: "Z" }
          ]
        }
      ],
      300,
      150
    );
    expect(paths).toHaveLength(1);
    const b = pathBounds(paths[0].cmds);
    expect(b).toEqual({ x: 0, y: 0, w: 300, h: 150 });
  });
});

describe("动作按钮预设（官方 gd 公式）", () => {
  const buttonNames = [
    "actionButtonBackPrevious",
    "actionButtonForwardNext",
    "actionButtonBeginning",
    "actionButtonEnd",
    "actionButtonHome",
    "actionButtonReturn",
    "actionButtonDocument",
    "actionButtonInformation",
    "actionButtonHelp",
    "actionButtonSound",
    "actionButtonMovie"
  ];

  it("角标按钮含外框/角标填充/角标描边三条路径，轮廓非空且落在形状框内", () => {
    for (const name of buttonNames) {
      expect(hasPresetShape(name), name).toBe(true);
      for (const [w, h] of [
        [160, 160],
        [120, 80],
        [80, 120]
      ] as const) {
        const geo = resolvePresetGeometry(name, w, h);
        expect(geo, `${name} ${w}x${h}`).toBeTruthy();
        expect(geo!.paths.length, name).toBe(3);
        // 外框：圆角矩形贴合形状框
        const box = pathBounds(geo!.paths[0].cmds);
        expect(box.x, name).toBeCloseTo(0, 2);
        expect(box.y, name).toBeCloseTo(0, 2);
        expect(box.w, name).toBeCloseTo(w, 2);
        expect(box.h, name).toBeCloseTo(h, 2);
        // 角标填充路径
        expect(geo!.paths[1].fill, name).toBe(true);
        expect(geo!.paths[1].stroke, name).toBe(false);
        expect(geo!.paths[1].cmds.length, name).toBeGreaterThan(3);
        // 角标描边路径
        expect(geo!.paths[2].fill, name).toBe(false);
        expect(geo!.paths[2].stroke, name).toBe(true);
        expect(geo!.paths[2].cmds.length, name).toBeGreaterThan(2);
        // 角标路径全部坐标有限且不越出形状框
        for (const p of [geo!.paths[1], geo!.paths[2]]) {
          for (const c of p.cmds) {
            if (c.c === "Z") continue;
            expect(Number.isFinite(c.x) && Number.isFinite(c.y), name).toBe(true);
          }
        }
        const gb = pathBounds(geo!.paths[1].cmds);
        expect(gb.x, `${name} 角标左`).toBeGreaterThanOrEqual(-0.5);
        expect(gb.y, `${name} 角标上`).toBeGreaterThanOrEqual(-0.5);
        expect(gb.x + gb.w, `${name} 角标右`).toBeLessThanOrEqual(w + 0.5);
        expect(gb.y + gb.h, `${name} 角标下`).toBeLessThanOrEqual(h + 0.5);
      }
    }
  });

  it("actionButtonBlank 为单路径圆角矩形（无角标）", () => {
    const geo = resolvePresetGeometry("actionButtonBlank", 120, 80)!;
    expect(geo.paths).toHaveLength(1);
    const b = pathBounds(geo.paths[0].cmds);
    expect(b.x).toBeCloseTo(0, 2);
    expect(b.w).toBeCloseTo(120, 2);
    expect(b.h).toBeCloseTo(80, 2);
  });

  it("关键角标按 hc/vc/ss 官方公式定位（Back/Forward/Home/Information）", () => {
    // 160x160 时 ss=160、hc=vc=80、dx2=3/8 ss=60
    const back = resolvePresetGeometry("actionButtonBackPrevious", 160, 160)!;
    expect(back.paths[1].cmds[0]).toEqual({ c: "M", x: 20, y: 80 });
    expect(back.paths[1].cmds[1]).toEqual({ c: "L", x: 140, y: 20 });
    expect(back.paths[1].cmds[2]).toEqual({ c: "L", x: 140, y: 140 });

    const fwd = resolvePresetGeometry("actionButtonForwardNext", 160, 160)!;
    expect(fwd.paths[1].cmds[0]).toEqual({ c: "M", x: 140, y: 80 });
    expect(fwd.paths[1].cmds[1]).toEqual({ c: "L", x: 20, y: 20 });
    expect(fwd.paths[1].cmds[2]).toEqual({ c: "L", x: 20, y: 140 });

    // Home 屋顶尖位于顶部中点（hc, vc - dx2）
    const home = resolvePresetGeometry("actionButtonHome", 160, 160)!;
    expect(home.paths[1].cmds[0]).toEqual({ c: "M", x: 80, y: 20 });

    // Information 圆盘以 (hc, vc) 为圆心、dx2 为半径
    const info = resolvePresetGeometry("actionButtonInformation", 160, 160)!;
    const ib = pathBounds(info.paths[1].cmds);
    expect(ib.x).toBeCloseTo(20, 0);
    expect(ib.y).toBeCloseTo(20, 0);
    expect(ib.w).toBeCloseTo(120, 0);
    expect(ib.h).toBeCloseTo(120, 0);
  });
});
