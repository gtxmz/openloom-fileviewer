import { describe, expect, it } from "vitest";
import { parseChartSpace } from "../chart/parse";
import type { ChartSpec } from "../chart/parse";
import { formatChartNumber, paintChart } from "../chart/paint";
import { paintChartSvg } from "../chart/svg";

const NS = `xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"`;

function wrapChart(chartInner: string): string {
  return `<c:chartSpace ${NS}><c:chart>${chartInner}</c:chart></c:chartSpace>`;
}

const BAR_CHART = wrapChart(`
  <c:title><c:tx><c:rich><a:p><a:r><a:t>季度销售趋势</a:t></a:r></a:p></c:rich></c:tx></c:title>
  <c:plotArea>
    <c:layout/>
    <c:barChart>
      <c:barDir val="col"/>
      <c:grouping val="clustered"/>
      <c:varyColors val="0"/>
      <c:ser>
        <c:idx val="0"/><c:order val="0"/>
        <c:tx><c:strRef><c:f>Sheet1!$B$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>一季度</c:v></c:pt></c:strCache></c:strRef></c:tx>
        <c:spPr><a:solidFill><a:srgbClr val="4472C4"/></a:solidFill></c:spPr>
        <c:cat><c:strRef><c:f>Sheet1!$A$2:$A$4</c:f><c:strCache><c:ptCount val="3"/><c:pt idx="0"><c:v>Q1</c:v></c:pt><c:pt idx="1"><c:v>Q2</c:v></c:pt><c:pt idx="2"><c:v>Q3</c:v></c:pt></c:strCache></c:strRef></c:cat>
        <c:val><c:numRef><c:f>Sheet1!$B$2:$B$4</c:f><c:numCache><c:formatCode>#,##0</c:formatCode><c:ptCount val="3"/><c:pt idx="0"><c:v>120</c:v></c:pt><c:pt idx="1"><c:v>180</c:v></c:pt><c:pt idx="2"><c:v>150</c:v></c:pt></c:numCache></c:numRef></c:val>
      </c:ser>
      <c:ser>
        <c:idx val="1"/><c:order val="1"/>
        <c:tx><c:v>二季度</c:v></c:tx>
        <c:cat><c:strLit><c:ptCount val="3"/><c:pt idx="0"><c:v>Q1</c:v></c:pt><c:pt idx="1"><c:v>Q2</c:v></c:pt><c:pt idx="2"><c:v>Q3</c:v></c:pt></c:strLit></c:cat>
        <c:val><c:numLit><c:ptCount val="3"/><c:pt idx="0"><c:v>90</c:v></c:pt><c:pt idx="1"><c:v>140</c:v></c:pt><c:pt idx="2"><c:v>160</c:v></c:pt></c:numLit></c:val>
      </c:ser>
      <c:axId val="111"/><c:axId val="222"/>
    </c:barChart>
    <c:catAx><c:axId val="111"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/></c:catAx>
    <c:valAx><c:axId val="222"/><c:scaling><c:min val="0"/><c:max val="200"/><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:majorGridlines/><c:numFmt formatCode="0" sourceLinked="1"/><c:majorUnit val="50"/></c:valAx>
  </c:plotArea>
  <c:legend><c:legendPos val="b"/></c:legend>
`);

function recordingCtx(): { ctx: CanvasRenderingContext2D; calls: { name: string; args: unknown[] }[] } {
  const calls: { name: string; args: unknown[] }[] = [];
  const backing: Record<string, unknown> = {};
  const methods = new Set([
    "save",
    "restore",
    "beginPath",
    "moveTo",
    "lineTo",
    "arc",
    "closePath",
    "fill",
    "stroke",
    "fillRect",
    "strokeRect",
    "fillText"
  ]);
  const ctx = new Proxy(backing, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      if (methods.has(prop)) {
        const fn = (...args: unknown[]): void => {
          calls.push({ name: prop, args });
        };
        target[prop] = fn;
        return fn;
      }
      return undefined;
    },
    set(target, prop: string, value) {
      target[prop] = value;
      return true;
    }
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}

describe("parseChartSpace", () => {
  it("解析柱形图：标题、系列、缓存、颜色、轴、图例与引用公式", () => {
    const spec = parseChartSpace(BAR_CHART);
    expect(spec.kind).toBe("bar");
    expect(spec.rawType).toBe("barChart");
    expect(spec.barDir).toBe("col");
    expect(spec.grouping).toBe("clustered");
    expect(spec.title).toBe("季度销售趋势");
    expect(spec.series).toHaveLength(2);
    const s0 = spec.series[0];
    expect(s0.name).toBe("一季度");
    expect(s0.cats).toEqual(["Q1", "Q2", "Q3"]);
    expect(s0.values).toEqual([120, 180, 150]);
    expect(s0.color).toBe("4472C4");
    expect(s0.numFmt).toBe("#,##0");
    expect(s0.ref).toEqual({ nameF: "Sheet1!$B$1", catF: "Sheet1!$A$2:$A$4", valF: "Sheet1!$B$2:$B$4" });
    const s1 = spec.series[1];
    expect(s1.name).toBe("二季度");
    expect(s1.values).toEqual([90, 140, 160]);
    expect(s1.color).toBeUndefined();
    expect(spec.cats).toEqual(["Q1", "Q2", "Q3"]);
    expect(spec.yAxis?.min).toBe(0);
    expect(spec.yAxis?.max).toBe(200);
    expect(spec.yAxis?.majorUnit).toBe(50);
    expect(spec.yAxis?.numFmt).toBe("0");
    expect(spec.yAxis?.gridlines).toBe(true);
    expect(spec.xAxis?.visible).toBe(true);
    expect(spec.legend).toEqual({ position: "b", visible: true });
    expect(spec.palette?.[0]).toBe("4472C4");
    expect(spec.issues).toBeUndefined();
  });

  it("3D 图表降为 2D，支持堆叠/百分比与主题色", () => {
    const xml = wrapChart(`
      <c:plotArea>
        <c:bar3DChart>
          <c:barDir val="bar"/><c:grouping val="percentStacked"/>
          <c:ser><c:tx><c:v>A</c:v></c:tx><c:spPr><a:solidFill><a:schemeClr val="accent2"/></a:solidFill></c:spPr>
            <c:cat><c:strLit><c:ptCount val="2"/><c:pt idx="0"><c:v>甲</c:v></c:pt><c:pt idx="1"><c:v>乙</c:v></c:pt></c:strLit></c:cat>
            <c:val><c:numLit><c:ptCount val="2"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>3</c:v></c:pt></c:numLit></c:val>
            <c:dLbls><c:showVal val="1"/></c:dLbls>
          </c:ser>
        </c:bar3DChart>
      </c:plotArea>
    `);
    const spec = parseChartSpace(xml, { themeColors: { accent2: "00AA00" } });
    expect(spec.kind).toBe("bar");
    expect(spec.is3d).toBe(true);
    expect(spec.barDir).toBe("bar");
    expect(spec.grouping).toBe("percentStacked");
    expect(spec.series[0].color).toBe("00AA00");
    expect(spec.series[0].dataLabels).toBe(true);
    expect(spec.palette?.[1]).toBe("00AA00");
  });

  it("解析折线/面积/饼/圆环/散点（含逐点色与空值）", () => {
    const line = parseChartSpace(
      wrapChart(`
      <c:plotArea><c:lineChart><c:grouping val="standard"/>
        <c:ser><c:tx><c:v>L</c:v></c:tx>
          <c:spPr><a:ln><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:ln></c:spPr>
          <c:cat><c:numLit><c:ptCount val="3"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>2</c:v></c:pt><c:pt idx="2"><c:v>3</c:v></c:pt></c:numLit></c:cat>
          <c:val><c:numLit><c:ptCount val="3"/><c:pt idx="0"><c:v>1.5</c:v></c:pt><c:pt idx="2"><c:v>2.5</c:v></c:pt></c:numLit></c:val>
        </c:ser>
      </c:lineChart></c:plotArea>`)
    );
    expect(line.kind).toBe("line");
    expect(line.series[0].color).toBe("FF0000");
    expect(line.series[0].cats).toEqual(["1", "2", "3"]);
    expect(line.series[0].values).toEqual([1.5, null, 2.5]);

    const pie = parseChartSpace(
      wrapChart(`
      <c:plotArea><c:pieChart>
        <c:ser><c:tx><c:v>P</c:v></c:tx>
          <c:dPt><c:idx val="1"/><c:spPr><a:solidFill><a:srgbClr val="123456"/></a:solidFill></c:spPr></c:dPt>
          <c:cat><c:strLit><c:ptCount val="2"/><c:pt idx="0"><c:v>A</c:v></c:pt><c:pt idx="1"><c:v>B</c:v></c:pt></c:strLit></c:cat>
          <c:val><c:numLit><c:ptCount val="2"/><c:pt idx="0"><c:v>3</c:v></c:pt><c:pt idx="1"><c:v>7</c:v></c:pt></c:numLit></c:val>
        </c:ser>
      </c:pieChart></c:plotArea>`)
    );
    expect(pie.kind).toBe("pie");
    expect(pie.series[0].pointColors?.[1]).toBe("123456");

    const doughnut = parseChartSpace(
      wrapChart(`<c:plotArea><c:doughnutChart><c:holeSize val="60"/><c:ser><c:val><c:numLit><c:ptCount val="1"/><c:pt idx="0"><c:v>5</c:v></c:pt></c:numLit></c:val></c:ser></c:doughnutChart></c:plotArea>`)
    );
    expect(doughnut.kind).toBe("doughnut");
    expect(doughnut.holeSize).toBe(60);

    const scatter = parseChartSpace(
      wrapChart(`
      <c:plotArea><c:scatterChart>
        <c:ser><c:tx><c:v>S</c:v></c:tx>
          <c:xVal><c:numLit><c:ptCount val="2"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>2</c:v></c:pt></c:numLit></c:xVal>
          <c:yVal><c:numLit><c:ptCount val="2"/><c:pt idx="0"><c:v>10</c:v></c:pt><c:pt idx="1"><c:v>20</c:v></c:pt></c:numLit></c:yVal>
        </c:ser>
      </c:scatterChart>
      <c:valAx><c:axPos val="b"/></c:valAx><c:valAx><c:axPos val="l"/></c:valAx>
      </c:plotArea>`)
    );
    expect(scatter.kind).toBe("scatter");
    expect(scatter.series[0].x).toEqual([1, 2]);
    expect(scatter.series[0].values).toEqual([10, 20]);
  });

  it("未知类型与缺数据给出 chart.type / chart.data；仅引用缓存缺失时不误报", () => {
    const radar = parseChartSpace(
      wrapChart(`<c:plotArea><c:radarChart><c:ser><c:val><c:numLit><c:ptCount val="1"/><c:pt idx="0"><c:v>1</c:v></c:pt></c:numLit></c:val></c:ser></c:radarChart></c:plotArea>`)
    );
    expect(radar.kind).toBe("unknown");
    expect(radar.issues?.map(i => i.code)).toContain("chart.type");

    const empty = parseChartSpace(wrapChart(`<c:plotArea><c:barChart><c:barDir val="col"/></c:barChart></c:plotArea>`));
    expect(empty.kind).toBe("bar");
    expect(empty.issues?.map(i => i.code)).toContain("chart.data");

    const refOnly = parseChartSpace(
      wrapChart(`
      <c:plotArea><c:barChart><c:barDir val="col"/>
        <c:ser><c:tx><c:strRef><c:f>Sheet1!$B$1</c:f></c:strRef></c:tx>
          <c:cat><c:strRef><c:f>Sheet1!$A$2:$A$3</c:f></c:strRef></c:cat>
          <c:val><c:numRef><c:f>Sheet1!$B$2:$B$3</c:f></c:numRef></c:val>
        </c:ser>
      </c:barChart></c:plotArea>`)
    );
    expect(refOnly.series[0].values).toEqual([]);
    expect(refOnly.series[0].ref?.valF).toBe("Sheet1!$B$2:$B$3");
    expect(refOnly.issues).toBeUndefined();
  });
});

describe("formatChartNumber", () => {
  it("通用格式与小数/千分位/百分比/科学计数/货币", () => {
    expect(formatChartNumber(1234567)).toBe("1234567");
    expect(formatChartNumber(3.14159)).toBe("3.14159");
    expect(formatChartNumber(0.1 + 0.2)).toBe("0.3");
    expect(formatChartNumber(1234.5, "#,##0.00")).toBe("1,234.50");
    expect(formatChartNumber(1234.5, "#,##0.##")).toBe("1,234.5");
    expect(formatChartNumber(0.256, "0.0%")).toBe("25.6%");
    expect(formatChartNumber(-0.05, "0%")).toBe("-5%");
    expect(formatChartNumber(1500, "0.00E+00")).toBe("1.50E+03");
    expect(formatChartNumber(12.3, '"¥"#,##0.00')).toBe("¥12.30");
    expect(formatChartNumber(1234, "[$€-407]#,##0")).toBe("€1,234");
  });

  it("基础日期格式", () => {
    expect(formatChartNumber(45000, "yyyy-mm-dd")).toBe("2023-03-15");
    expect(formatChartNumber(45000, "m/d/yyyy")).toBe("3/15/2023");
    expect(formatChartNumber(45000.5, "hh:mm")).toBe("12:00");
  });
});

describe("paintChart", () => {
  it("柱形/折线/面积/饼/圆环/散点/条形均能绘制且不抛错", () => {
    const spec = parseChartSpace(BAR_CHART);
    const { ctx, calls } = recordingCtx();
    paintChart(ctx, spec, 400, 260);
    expect(calls.some(c => c.name === "fillText" && c.args[0] === "季度销售趋势")).toBe(true);
    expect(calls.some(c => c.name === "fillRect")).toBe(true);
    // 轴刻度标签 0 / 50 / ... / 200
    expect(calls.some(c => c.name === "fillText" && c.args[0] === "200")).toBe(true);

    const variants: ChartSpec[] = [
      { ...spec, kind: "line", grouping: "standard" },
      { ...spec, kind: "area", grouping: "stacked" },
      { ...spec, kind: "bar", barDir: "bar", grouping: "stacked" },
      { ...spec, kind: "bar", grouping: "percentStacked", dataLabels: true },
      {
        kind: "pie",
        title: "占比",
        series: [{ name: "P", cats: ["甲", "乙", "丙"], values: [30, 50, 20], pointColors: { 1: "ED7D31" } }],
        legend: { position: "r", visible: true },
        dataLabels: true
      },
      {
        kind: "doughnut",
        holeSize: 55,
        series: [{ name: "D", cats: ["甲", "乙"], values: [40, 60] }]
      },
      {
        kind: "scatter",
        series: [{ name: "S", x: [1, 2, 3], values: [2, 4, 3], smooth: true }],
        xAxis: { title: "X" },
        yAxis: { title: "Y", numFmt: "0.0" }
      }
    ];
    for (const v of variants) {
      const rec = recordingCtx();
      expect(() => paintChart(rec.ctx, v, 360, 240)).not.toThrow();
      expect(rec.calls.length).toBeGreaterThan(5);
    }
  });

  it("未知类型与空数据绘制占位且不抛错", () => {
    const rec = recordingCtx();
    paintChart(rec.ctx, { kind: "unknown", series: [] }, 200, 120);
    expect(rec.calls.some(c => c.name === "fillText" && String(c.args[0]).includes("不支持"))).toBe(true);
    const rec2 = recordingCtx();
    paintChart(rec2.ctx, { kind: "bar", series: [{ values: [null, null] }] }, 200, 120);
    expect(rec2.calls.some(c => c.name === "fillText" && String(c.args[0]).includes("暂无数据"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 3D 图表（阶段 G）：解析与绘制
// ---------------------------------------------------------------------------

const VIEW3D_DEFAULT = {
  rotX: 15,
  rotY: 20,
  depthPercent: 100,
  gapDepth: 150,
  perspective: 30,
  hPercent: 100,
  gapWidth: 150
};

function countCalls(calls: { name: string }[], name: string): number {
  return calls.filter(c => c.name === name).length;
}

describe("parseChartSpace 3D 图表", () => {
  it("解析 bar3DChart：方向/分组/view3D 字段、系列数据与无 chart.type 告警", () => {
    const xml = wrapChart(`
      <c:view3D>
        <c:rotX val="35"/><c:rotY val="40"/><c:depthPercent val="120"/>
        <c:perspective val="45"/><c:hPercent val="80"/>
      </c:view3D>
      <c:title><c:tx><c:rich><a:p><a:r><a:t>三维销量</a:t></a:r></a:p></c:rich></c:tx></c:title>
      <c:plotArea>
        <c:bar3DChart>
          <c:barDir val="col"/><c:grouping val="stacked"/>
          <c:gapWidth val="180"/><c:gapDepth val="200"/>
          <c:ser>
            <c:tx><c:v>甲系列</c:v></c:tx>
            <c:spPr><a:solidFill><a:srgbClr val="4472C4"/></a:solidFill></c:spPr>
            <c:cat><c:strLit><c:ptCount val="3"/><c:pt idx="0"><c:v>A</c:v></c:pt><c:pt idx="1"><c:v>B</c:v></c:pt><c:pt idx="2"><c:v>C</c:v></c:pt></c:strLit></c:cat>
            <c:val><c:numLit><c:ptCount val="3"/><c:pt idx="0"><c:v>10</c:v></c:pt><c:pt idx="1"><c:v>20</c:v></c:pt><c:pt idx="2"><c:v>30</c:v></c:pt></c:numLit></c:val>
          </c:ser>
          <c:ser>
            <c:tx><c:v>乙系列</c:v></c:tx>
            <c:cat><c:strLit><c:ptCount val="3"/><c:pt idx="0"><c:v>A</c:v></c:pt><c:pt idx="1"><c:v>B</c:v></c:pt><c:pt idx="2"><c:v>C</c:v></c:pt></c:strLit></c:cat>
            <c:val><c:numLit><c:ptCount val="3"/><c:pt idx="0"><c:v>5</c:v></c:pt><c:pt idx="1"><c:v>15</c:v></c:pt><c:pt idx="2"><c:v>25</c:v></c:pt></c:numLit></c:val>
          </c:ser>
        </c:bar3DChart>
        <c:catAx><c:axId val="1"/><c:axPos val="b"/></c:catAx>
        <c:valAx><c:axId val="2"/><c:axPos val="l"/><c:majorGridlines/></c:valAx>
      </c:plotArea>
      <c:legend><c:legendPos val="b"/></c:legend>
    `);
    const spec = parseChartSpace(xml);
    expect(spec.kind).toBe("bar");
    expect(spec.rawType).toBe("bar3DChart");
    expect(spec.is3d).toBe(true);
    expect(spec.barDir).toBe("col");
    expect(spec.grouping).toBe("stacked");
    expect(spec.title).toBe("三维销量");
    expect(spec.series).toHaveLength(2);
    expect(spec.series[0].name).toBe("甲系列");
    expect(spec.series[0].cats).toEqual(["A", "B", "C"]);
    expect(spec.series[0].values).toEqual([10, 20, 30]);
    expect(spec.series[1].values).toEqual([5, 15, 25]);
    expect(spec.cats).toEqual(["A", "B", "C"]);
    // view3D：rotX/rotY 为角度（度），gapDepth/gapWidth 来自 bar3DChart
    expect(spec.view3D).toEqual({
      rotX: 35,
      rotY: 40,
      depthPercent: 120,
      gapDepth: 200,
      perspective: 45,
      hPercent: 80,
      gapWidth: 180
    });
    expect(spec.issues?.map(i => i.code) ?? []).not.toContain("chart.type");
  });

  it("3D 缺省 view3D 取 Excel 默认值；bar3D 的 percentStacked/barDir=bar 与 2D 无 3D 字段", () => {
    const xml = wrapChart(`
      <c:plotArea>
        <c:bar3DChart>
          <c:barDir val="bar"/><c:grouping val="percentStacked"/>
          <c:ser><c:tx><c:v>A</c:v></c:tx>
            <c:cat><c:strLit><c:ptCount val="2"/><c:pt idx="0"><c:v>甲</c:v></c:pt><c:pt idx="1"><c:v>乙</c:v></c:pt></c:strLit></c:cat>
            <c:val><c:numLit><c:ptCount val="2"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>3</c:v></c:pt></c:numLit></c:val>
          </c:ser>
        </c:bar3DChart>
      </c:plotArea>
    `);
    const spec = parseChartSpace(xml);
    expect(spec.kind).toBe("bar");
    expect(spec.is3d).toBe(true);
    expect(spec.barDir).toBe("bar");
    expect(spec.grouping).toBe("percentStacked");
    expect(spec.view3D).toEqual(VIEW3D_DEFAULT);
    expect(spec.series[0].values).toEqual([1, 3]);
    expect(spec.issues?.map(i => i.code) ?? []).not.toContain("chart.type");

    // 2D 图表不产生新字段
    const bar2d = parseChartSpace(BAR_CHART);
    expect(bar2d.is3d).toBeUndefined();
    expect(bar2d.view3D).toBeUndefined();
    expect(bar2d.firstSliceAng).toBeUndefined();
  });

  it("解析 pie3DChart / line3DChart / area3DChart：3D 标记、view3D、firstSliceAng 与 series 数据", () => {
    const pieXml = wrapChart(`
      <c:view3D><c:rotX val="30"/><c:rotY val="0"/><c:depthPercent val="110"/></c:view3D>
      <c:plotArea>
        <c:pie3DChart>
          <c:varyColors val="1"/>
          <c:ser><c:tx><c:v>占比</c:v></c:tx>
            <c:cat><c:strLit><c:ptCount val="3"/><c:pt idx="0"><c:v>甲</c:v></c:pt><c:pt idx="1"><c:v>乙</c:v></c:pt><c:pt idx="2"><c:v>丙</c:v></c:pt></c:strLit></c:cat>
            <c:val><c:numLit><c:ptCount val="3"/><c:pt idx="0"><c:v>40</c:v></c:pt><c:pt idx="1"><c:v>35</c:v></c:pt><c:pt idx="2"><c:v>25</c:v></c:pt></c:numLit></c:val>
          </c:ser>
          <c:firstSliceAng val="30"/>
        </c:pie3DChart>
      </c:plotArea>
    `);
    const pie = parseChartSpace(pieXml);
    expect(pie.kind).toBe("pie");
    expect(pie.rawType).toBe("pie3DChart");
    expect(pie.is3d).toBe(true);
    expect(pie.firstSliceAng).toBe(30);
    expect(pie.view3D?.rotX).toBe(30);
    expect(pie.view3D?.rotY).toBe(0);
    expect(pie.view3D?.depthPercent).toBe(110);
    expect(pie.series[0].cats).toEqual(["甲", "乙", "丙"]);
    expect(pie.series[0].values).toEqual([40, 35, 25]);
    expect(pie.issues?.map(i => i.code) ?? []).not.toContain("chart.type");

    const line = parseChartSpace(
      wrapChart(`
      <c:plotArea><c:line3DChart><c:grouping val="standard"/>
        <c:ser><c:tx><c:v>三维折线</c:v></c:tx>
          <c:cat><c:numLit><c:ptCount val="2"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>2</c:v></c:pt></c:numLit></c:cat>
          <c:val><c:numLit><c:ptCount val="2"/><c:pt idx="0"><c:v>3</c:v></c:pt><c:pt idx="1"><c:v>6</c:v></c:pt></c:numLit></c:val>
        </c:ser>
      </c:line3DChart></c:plotArea>`)
    );
    expect(line.kind).toBe("line");
    expect(line.rawType).toBe("line3DChart");
    expect(line.is3d).toBe(true);
    expect(line.grouping).toBe("standard");
    expect(line.view3D).toEqual(VIEW3D_DEFAULT);
    expect(line.series[0].values).toEqual([3, 6]);
    expect(line.issues?.map(i => i.code) ?? []).not.toContain("chart.type");

    const area = parseChartSpace(
      wrapChart(`
      <c:plotArea><c:area3DChart>
        <c:ser><c:tx><c:v>三维面积</c:v></c:tx>
          <c:cat><c:strLit><c:ptCount val="2"/><c:pt idx="0"><c:v>Q1</c:v></c:pt><c:pt idx="1"><c:v>Q2</c:v></c:pt></c:strLit></c:cat>
          <c:val><c:numLit><c:ptCount val="2"/><c:pt idx="0"><c:v>4</c:v></c:pt><c:pt idx="1"><c:v>8</c:v></c:pt></c:numLit></c:val>
        </c:ser>
      </c:area3DChart></c:plotArea>`)
    );
    expect(area.kind).toBe("area");
    expect(area.rawType).toBe("area3DChart");
    expect(area.is3d).toBe(true);
    expect(area.cats).toEqual(["Q1", "Q2"]);
    expect(area.series[0].values).toEqual([4, 8]);
    expect(area.issues?.map(i => i.code) ?? []).not.toContain("chart.type");
  });
});

describe("paintChart 3D 图表", () => {
  const VIEW3D = { rotX: 20, rotY: 25, depthPercent: 110, gapDepth: 150, perspective: 30, hPercent: 100 };

  const bar3dSpec: ChartSpec = {
    kind: "bar",
    rawType: "bar3DChart",
    is3d: true,
    barDir: "col",
    grouping: "clustered",
    view3D: { ...VIEW3D },
    series: [
      { name: "甲", cats: ["Q1", "Q2", "Q3"], values: [120, 180, 150] },
      { name: "乙", cats: ["Q1", "Q2", "Q3"], values: [90, 140, 160] }
    ],
    xAxis: { visible: true },
    yAxis: { gridlines: true, visible: true },
    legend: { position: "b", visible: true }
  };

  it("3D 簇状柱形：产生顶面/侧面多边形填充，与 2D 路径可区分", () => {
    const rec3d = recordingCtx();
    expect(() => paintChart(rec3d.ctx, bar3dSpec, 400, 280)).not.toThrow();
    // 2 系列 × 3 类别 = 6 个柱体，每个柱体有侧面 + 顶面两个多边形填充
    const fills3d = countCalls(rec3d.calls, "fill");
    expect(fills3d).toBeGreaterThanOrEqual(12);
    expect(countCalls(rec3d.calls, "fillRect")).toBeGreaterThanOrEqual(6);
    // 正面矩形 + 多边形路径同时存在
    expect(rec3d.calls.some(c => c.name === "lineTo")).toBe(true);
    expect(rec3d.calls.some(c => c.name === "closePath")).toBe(true);
    expect(rec3d.calls.some(c => c.name === "fillText" && c.args[0] === "Q1")).toBe(true);

    // 同数据 2D 对照：簇状柱形只用 fillRect，不产生多边形 fill
    const spec2d: ChartSpec = { ...bar3dSpec, is3d: undefined, view3D: undefined };
    const rec2d = recordingCtx();
    paintChart(rec2d.ctx, spec2d, 400, 280);
    const fills2d = countCalls(rec2d.calls, "fill");
    expect(fills2d).toBe(0);
    expect(fills3d).toBeGreaterThan(fills2d);
    expect(countCalls(rec2d.calls, "fillRect")).toBeGreaterThanOrEqual(6);
  });

  it("3D 堆积/百分比堆积/水平条形/标签/负值与零值/单点/NaN 均能绘制且不抛错", () => {
    const variants: ChartSpec[] = [
      { ...bar3dSpec, grouping: "stacked" },
      { ...bar3dSpec, grouping: "percentStacked", dataLabels: true },
      { ...bar3dSpec, barDir: "bar", grouping: "clustered" },
      { ...bar3dSpec, barDir: "bar", grouping: "stacked", dataLabels: true },
      { ...bar3dSpec, series: [{ name: "负值", cats: ["A", "B", "C"], values: [-10, 0, 20], dataLabels: true }] },
      { ...bar3dSpec, series: [{ name: "单点", cats: ["仅"], values: [5] }] },
      { ...bar3dSpec, series: [{ name: "空值", cats: ["A", "B", "C"], values: [null, NaN, 12] }] },
      // 缺省 view3D 字段也按默认 3D 视角绘制
      { ...bar3dSpec, view3D: undefined }
    ];
    for (const v of variants) {
      const rec = recordingCtx();
      expect(() => paintChart(rec.ctx, v, 360, 260)).not.toThrow();
      expect(countCalls(rec.calls, "fill")).toBeGreaterThan(0);
      expect(rec.calls.length).toBeGreaterThan(10);
    }
  });

  it("3D 饼图：椭圆投影扇区 + 厚度侧壁，fill 次数多于 2D 并支持标签", () => {
    const pie3d: ChartSpec = {
      kind: "pie",
      rawType: "pie3DChart",
      is3d: true,
      firstSliceAng: 30,
      dataLabels: true,
      view3D: { rotX: 30, rotY: 40, depthPercent: 110, gapDepth: 150, perspective: 30, hPercent: 100 },
      series: [{ name: "占比", cats: ["甲", "乙", "丙"], values: [40, 35, 25] }],
      legend: { position: "r", visible: true }
    };
    const rec3d = recordingCtx();
    expect(() => paintChart(rec3d.ctx, pie3d, 380, 280)).not.toThrow();
    const fills3d = countCalls(rec3d.calls, "fill");
    // 3 个扇区顶面 + 若干侧壁段
    expect(fills3d).toBeGreaterThanOrEqual(10);
    expect(rec3d.calls.some(c => c.name === "lineTo")).toBe(true);
    // 数据标签与图例
    expect(rec3d.calls.some(c => c.name === "fillText" && c.args[0] === "40")).toBe(true);
    expect(rec3d.calls.some(c => c.name === "fillText" && c.args[0] === "乙")).toBe(true);

    // 2D 饼图对照：仅 3 个扇区 fill
    const pie2d: ChartSpec = { ...pie3d, is3d: undefined, view3D: undefined, firstSliceAng: undefined };
    const rec2d = recordingCtx();
    paintChart(rec2d.ctx, pie2d, 380, 280);
    expect(countCalls(rec2d.calls, "fill")).toBe(3);
    expect(fills3d).toBeGreaterThan(3);

    // 单数据点、含 0/负值/NaN
    const pieOdd: ChartSpec[] = [
      { ...pie3d, series: [{ name: "单点", cats: ["仅"], values: [5] }] },
      { ...pie3d, series: [{ name: "含非正", cats: ["甲", "乙", "丙"], values: [0, -5, 10] }] },
      { ...pie3d, series: [{ name: "含NaN", cats: ["甲", "乙"], values: [NaN, 8] }] },
      { ...pie3d, view3D: undefined, firstSliceAng: undefined }
    ];
    for (const v of pieOdd) {
      const rec = recordingCtx();
      expect(() => paintChart(rec.ctx, v, 320, 240)).not.toThrow();
      expect(countCalls(rec.calls, "fill")).toBeGreaterThanOrEqual(2);
    }
  });

  it("3D 折线 / 面积：深度偏移带状投影与堆叠均不抛错", () => {
    const line3d: ChartSpec = {
      kind: "line",
      rawType: "line3DChart",
      is3d: true,
      grouping: "standard",
      view3D: { ...VIEW3D },
      series: [
        { name: "甲", cats: ["Q1", "Q2", "Q3"], values: [2, 5, 3] },
        { name: "乙", cats: ["Q1", "Q2", "Q3"], values: [4, 2, 6] }
      ],
      xAxis: { visible: true },
      yAxis: { gridlines: true, visible: true },
      legend: { position: "b", visible: true }
    };
    const recLine = recordingCtx();
    expect(() => paintChart(recLine.ctx, line3d, 380, 260)).not.toThrow();
    // 每条折线 1 个深度带填充；未显式指定 marker 时不绘制数据标记（与 2D 折线一致）
    expect(countCalls(recLine.calls, "fill")).toBeGreaterThanOrEqual(2);
    expect(recLine.calls.some(c => c.name === "stroke")).toBe(true);
    expect(recLine.calls.some(c => c.name === "fillText" && c.args[0] === "Q1")).toBe(true);

    const area3d: ChartSpec = {
      kind: "area",
      rawType: "area3DChart",
      is3d: true,
      grouping: "stacked",
      dataLabels: true,
      view3D: { ...VIEW3D },
      series: [
        { name: "甲", cats: ["Q1", "Q2", "Q3"], values: [3, 4, 2] },
        { name: "乙", cats: ["Q1", "Q2", "Q3"], values: [1, 2, 5] }
      ],
      xAxis: { visible: true },
      yAxis: { gridlines: true, visible: true }
    };
    const recArea = recordingCtx();
    expect(() => paintChart(recArea.ctx, area3d, 380, 260)).not.toThrow();
    // 2 系列 × 3 面（后壁 + 顶面带 + 前壁）
    expect(countCalls(recArea.calls, "fill")).toBeGreaterThanOrEqual(6);

    // 单点 / 空值 / 百分比堆叠折线
    const odd: ChartSpec[] = [
      { ...line3d, series: [{ name: "单点", cats: ["仅"], values: [7] }] },
      { ...line3d, series: [{ name: "空值", cats: ["A", "B", "C"], values: [null, 3, null] }] },
      { ...line3d, grouping: "percentStacked", dataLabels: true },
      { ...area3d, grouping: "percentStacked" },
      { ...area3d, series: [{ name: "空值", cats: ["A", "B", "C"], values: [null, 2, null] }] },
      { ...area3d, grouping: "clustered", view3D: undefined }
    ];
    for (const v of odd) {
      const rec = recordingCtx();
      expect(() => paintChart(rec.ctx, v, 320, 240)).not.toThrow();
      expect(rec.calls.length).toBeGreaterThan(10);
    }
  });

  it("3D 空数据与未知 3D 类型绘制占位且不抛错", () => {
    const recEmpty = recordingCtx();
    paintChart(recEmpty.ctx, { kind: "bar", is3d: true, view3D: { ...VIEW3D }, series: [] }, 200, 120);
    expect(recEmpty.calls.some(c => c.name === "fillText" && String(c.args[0]).includes("暂无数据"))).toBe(true);

    const recPieZero = recordingCtx();
    paintChart(
      recPieZero.ctx,
      { kind: "pie", is3d: true, series: [{ values: [0, 0] }] },
      200,
      120
    );
    expect(recPieZero.calls.some(c => c.name === "fillText" && String(c.args[0]).includes("暂无数据"))).toBe(true);

    const recUnknown = recordingCtx();
    paintChart(
      recUnknown.ctx,
      { kind: "unknown", rawType: "surface3DChart", is3d: true, series: [{ values: [1, 2] }] },
      200,
      120
    );
    expect(recUnknown.calls.some(c => c.name === "fillText" && String(c.args[0]).includes("不支持"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 语义标签 / 图表区外框 / 矢量 SVG（阶段 H）
// ---------------------------------------------------------------------------

const PIE_RICH_XML = `<c:chartSpace ${NS}>
  <c:spPr>
    <a:solidFill><a:schemeClr val="bg1"/></a:solidFill>
    <a:ln w="9525"><a:solidFill><a:schemeClr val="tx1"><a:lumMod val="15000"/><a:lumOff val="85000"/></a:schemeClr></a:solidFill></a:ln>
  </c:spPr>
  <c:chart>
    <c:plotArea>
      <c:layout><c:manualLayout><c:layoutTarget val="inner"/><c:x val="0.05"/><c:y val="0.08"/><c:w val="0.9"/><c:h val="0.9"/></c:manualLayout></c:layout>
      <c:pieChart>
        <c:firstSliceAng val="90"/>
        <c:ser>
          <c:dLbls>
            <c:dLbl><c:idx val="0"/><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:rPr sz="600"/><a:t>甲, 3, 60%</a:t></a:r></a:p></c:rich></c:tx><c:dLblPos val="bestFit"/></c:dLbl>
            <c:dLbl><c:idx val="1"/><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:rPr sz="600" b="1"/><a:t>乙, 2, 40%</a:t></a:r></a:p></c:rich></c:tx></c:dLbl>
            <c:showVal val="0"/><c:showCatName val="0"/><c:showPercent val="0"/><c:showLeaderLines val="true"/>
            <c:dLblPos val="bestFit"/>
            <c:txPr><a:bodyPr/><a:p><a:pPr><a:defRPr sz="600"><a:solidFill><a:schemeClr val="tx1"><a:lumMod val="75000"/><a:lumOff val="25000"/></a:schemeClr></a:solidFill></a:defRPr></a:pPr></a:p></c:txPr>
            <c:extLst><c:ext uri="leader"><c15:leaderLines xmlns:c15="http://schemas.microsoft.com/office/drawing/2012/chart"><c:spPr><a:ln w="9525"><a:solidFill><a:schemeClr val="tx1"><a:lumMod val="35000"/><a:lumOff val="65000"/></a:schemeClr></a:solidFill></a:ln></c:spPr></c15:leaderLines></c:ext></c:extLst>
          </c:dLbls>
          <c:cat><c:strLit><c:ptCount val="2"/><c:pt idx="0"><c:v>甲</c:v></c:pt><c:pt idx="1"><c:v>乙</c:v></c:pt></c:strLit></c:cat>
          <c:val><c:numLit><c:ptCount val="2"/><c:pt idx="0"><c:v>3</c:v></c:pt><c:pt idx="1"><c:v>2</c:v></c:pt></c:numLit></c:val>
        </c:ser>
      </c:pieChart>
    </c:plotArea>
    <c:legend>
      <c:legendPos val="t"/>
      <c:txPr><a:bodyPr/><a:p><a:pPr><a:defRPr sz="600"><a:solidFill><a:schemeClr val="tx1"><a:lumMod val="65000"/><a:lumOff val="35000"/></a:schemeClr></a:solidFill></a:defRPr></a:pPr></a:p></c:txPr>
    </c:legend>
  </c:chart>
</c:chartSpace>`;

describe("parseChartSpace 语义标签与图表区样式", () => {
  it("解析逐点富文本标签、标签样式/引导线色、图例样式、manualLayout、背景与边框", () => {
    const spec = parseChartSpace(PIE_RICH_XML);
    expect(spec.kind).toBe("pie");
    expect(spec.firstSliceAng).toBe(90);
    expect(spec.background).toBe("#ffffff");
    expect(spec.border).toEqual({ color: "D9D9D9", widthPx: 1 });
    expect(spec.plotLayout).toEqual({ x: 0.05, y: 0.08, w: 0.9, h: 0.9 });
    expect(spec.legend).toEqual({ position: "t", visible: true, sizePt: 6, color: "595959" });

    const ser = spec.series[0];
    expect(ser.pointLabels?.[0]).toEqual({ text: "甲, 3, 60%", sizePt: 6, position: "bestFit" });
    expect(ser.pointLabels?.[1]?.text).toBe("乙, 2, 40%");
    expect(ser.pointLabels?.[1]?.bold).toBe(true);
    expect(ser.labelOpts).toEqual({
      showVal: false,
      showCatName: false,
      showPercent: false,
      showLeaderLines: true,
      position: "bestFit",
      sizePt: 6,
      color: "404040",
      leaderLineColor: "A6A6A6"
    });
    expect(ser.dataLabels).toBe(true);
  });

  it("plotChart 绘制语义标签与引导线，SVG 输出矢量元素", () => {
    const base = parseChartSpace(PIE_RICH_XML);
    const ser = base.series[0];
    // 加入极小扇区（2%）使其标签落到扇区外并绘制引导线
    const spec = {
      ...base,
      series: [
        {
          ...ser,
          cats: ["甲", "乙", "丙"],
          values: [60, 38, 2],
          pointLabels: { ...ser.pointLabels, 2: { text: "丙, 0.1, 2%", sizePt: 6 } }
        }
      ]
    };
    const rec = recordingCtx();
    paintChart(rec.ctx, spec, 400, 300);
    const texts = rec.calls.filter(c => c.name === "fillText").map(c => String(c.args[0])).join(" ");
    expect(texts).toContain("甲");
    expect(texts).toContain("乙");
    expect(countCalls(rec.calls, "stroke")).toBeGreaterThanOrEqual(4);

    const svg = paintChartSvg(spec, 400, 300);
    expect(svg.startsWith("<svg ")).toBe(true);
    expect(svg).toContain('width="400"');
    expect(svg).toContain('height="300"');
    expect(svg).toContain("<path ");
    expect(svg).toMatch(/A[\d.]+ [\d.]+ /);
    expect(svg).toContain('fill="#4472C4"');
    expect(svg).toContain('stroke="#D9D9D9"');
    expect(svg).toContain('stroke="#A6A6A6"');
    expect(svg).toContain('fill="#595959"');
    expect(svg).toContain('fill="#404040"');
    expect(svg).toContain(">甲");
  });

  it("show* 开关合成语义标签文本（无逐点自定义文本时）", () => {
    const rec = recordingCtx();
    paintChart(
      rec.ctx,
      {
        kind: "pie",
        series: [
          {
            name: "P",
            cats: ["甲", "乙"],
            values: [3, 7],
            labelOpts: { showCatName: true, showVal: true, showPercent: true, sizePt: 8 }
          }
        ]
      },
      360,
      240
    );
    const texts = rec.calls.filter(c => c.name === "fillText").map(c => String(c.args[0])).join(" ");
    expect(texts).toContain("乙");
    expect(texts).toContain("70%");
  });
});

// ---------------------------------------------------------------------------
// 折线图数据标记（c:marker）
// ---------------------------------------------------------------------------

const LINE_MARKER_XML = (marker: string): string => `<c:chartSpace ${NS}>
  <c:chart>
    <c:plotArea>
      <c:lineChart>
        <c:grouping val="standard"/>
        <c:ser>
          <c:idx val="0"/><c:order val="0"/>
          <c:spPr><a:ln w="28575"><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></a:ln></c:spPr>
          ${marker}
          <c:cat><c:strLit><c:ptCount val="3"/><c:pt idx="0"><c:v>1号</c:v></c:pt><c:pt idx="1"><c:v>2号</c:v></c:pt><c:pt idx="2"><c:v>3号</c:v></c:pt></c:strLit></c:cat>
          <c:val><c:numLit><c:ptCount val="3"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>3</c:v></c:pt><c:pt idx="2"><c:v>2</c:v></c:pt></c:numLit></c:val>
          <c:smooth val="0"/>
        </c:ser>
      </c:lineChart>
      <c:catAx><c:axId val="1"/><c:axPos val="b"/><c:delete val="0"/></c:catAx>
      <c:valAx><c:axId val="2"/><c:axPos val="l"/><c:delete val="0"/></c:valAx>
    </c:plotArea>
  </c:chart>
</c:chartSpace>`;

describe("折线图数据标记（c:marker）", () => {
  it("symbol=none 或未指定 marker 时不绘制数据点，折线仍正常绘制", () => {
    for (const markerXml of [`<c:marker><c:symbol val="none"/></c:marker>`, ""]) {
      const spec = parseChartSpace(LINE_MARKER_XML(markerXml));
      const rec = recordingCtx();
      paintChart(rec.ctx, spec, 360, 240);
      expect(countCalls(rec.calls, "arc")).toBe(0);
      expect(countCalls(rec.calls, "lineTo")).toBeGreaterThan(0);
    }
    const noneSpec = parseChartSpace(LINE_MARKER_XML('<c:marker><c:symbol val="none"/></c:marker>'));
    expect(noneSpec.series[0].marker).toBe("none");
  });

  it("显式 symbol 非 none 时按 c:size 绘制数据点", () => {
    const spec = parseChartSpace(LINE_MARKER_XML('<c:marker><c:symbol val="circle"/><c:size val="8"/></c:marker>'));
    expect(spec.series[0].marker).toBe("circle");
    expect(spec.series[0].markerSize).toBe(8);
    const rec = recordingCtx();
    paintChart(rec.ctx, spec, 360, 240);
    const arcs = rec.calls.filter(c => c.name === "arc");
    expect(arcs).toHaveLength(3);
    // c:size 为直径 pt → 半径 px = 8 * 96 / 72 / 2 ≈ 5.33
    expect(Number(arcs[0].args[2])).toBeCloseTo((8 * 96) / 72 / 2, 1);
  });
});

const LINE_STYLE_XML = `<c:chartSpace ${NS}>
  <c:chart>
    <c:plotArea>
      <c:lineChart>
        <c:grouping val="standard"/>
        <c:ser>
          <c:idx val="0"/><c:order val="0"/>
          <c:tx><c:v>运行速度</c:v></c:tx>
          <c:spPr><a:ln w="28575"><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></a:ln></c:spPr>
          <c:cat><c:strLit><c:ptCount val="2"/><c:pt idx="0"><c:v>甲</c:v></c:pt><c:pt idx="1"><c:v>乙</c:v></c:pt></c:strLit></c:cat>
          <c:val><c:numLit><c:ptCount val="2"/><c:pt idx="0"><c:v>1.5</c:v></c:pt><c:pt idx="1"><c:v>3.7</c:v></c:pt></c:numLit></c:val>
          <c:dLbls><c:delete val="1"/></c:dLbls>
          <c:smooth val="0"/>
        </c:ser>
        <c:dLbls><c:showVal val="0"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showLegendKey val="0"/></c:dLbls>
      </c:lineChart>
      <c:catAx><c:axId val="1"/><c:axPos val="b"/><c:delete val="0"/></c:catAx>
      <c:valAx><c:axId val="2"/><c:axPos val="l"/><c:delete val="0"/></c:valAx>
    </c:plotArea>
    <c:legend><c:legendPos val="b"/></c:legend>
  </c:chart>
</c:chartSpace>`;

describe("折线图样式（数据标签开关 / 线宽 / 图例符号）", () => {
  it("系列 dLbls delete=1 时不绘制数据标签，开启时正常绘制", () => {
    const spec = parseChartSpace(LINE_STYLE_XML);
    expect(spec.series[0].dataLabels).toBe(false);
    expect(spec.dataLabels).toBe(false);
    const rec = recordingCtx();
    paintChart(rec.ctx, spec, 360, 240);
    const texts = rec.calls.filter(c => c.name === "fillText").map(c => String(c.args[0]));
    expect(texts).not.toContain("3.7");

    const onSpec = parseChartSpace(
      LINE_STYLE_XML.replace('<c:dLbls><c:delete val="1"/></c:dLbls>', "").replace(
        '<c:showVal val="0"/>',
        '<c:showVal val="1"/>'
      )
    );
    const recOn = recordingCtx();
    paintChart(recOn.ctx, onSpec, 360, 240);
    const textsOn = recOn.calls.filter(c => c.name === "fillText").map(c => String(c.args[0]));
    expect(textsOn).toContain("3.7");
  });

  it("解析 spPr/ln 线宽（EMU/9525）并用于折线描边", () => {
    const spec = parseChartSpace(LINE_STYLE_XML);
    expect(spec.series[0].lineWidthPx).toBe(3);
    expect(paintChartSvg(spec, 360, 240)).toContain('stroke="#4472C4" stroke-width="3"');
  });

  it("折线图图例绘制线段，柱形图图例保持方块", () => {
    const lineSpec = parseChartSpace(LINE_STYLE_XML);
    const recLine = recordingCtx();
    paintChart(recLine.ctx, lineSpec, 360, 240);
    // 折线图图例不再使用 fillRect 方块
    expect(countCalls(recLine.calls, "fillRect")).toBe(0);
    const svg = paintChartSvg(lineSpec, 360, 240);
    expect(svg).toContain('stroke="#4472C4" stroke-width="2.5"');

    const barSpec = parseChartSpace(BAR_CHART);
    const recBar = recordingCtx();
    paintChart(recBar.ctx, barSpec, 360, 240);
    expect(countCalls(recBar.calls, "fillRect")).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// 折线图自动刻度 / 轴样式 / 类别标签折行（对照 1.docx chart2 的 Word 样式）
// ---------------------------------------------------------------------------

const LINE_WORD_AXIS_XML = ((): string => {
  const catPts = Array.from({ length: 32 }, (_, i) =>
    i % 2 === 0 ? `<c:pt idx="${i}"><c:v>${i + 1}号</c:v></c:pt>` : `<c:pt idx="${i}"/>`
  ).join("");
  const valPts = Array.from({ length: 32 }, (_, i) => `<c:pt idx="${i}"><c:v>${i === 13 ? "58" : "0"}</c:v></c:pt>`).join("");
  const axisTxPr = `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="900" b="0"><a:solidFill><a:schemeClr val="tx1"><a:lumMod val="65000"/><a:lumOff val="35000"/></a:schemeClr></a:solidFill></a:defRPr></a:pPr></a:p></c:txPr>`;
  return `<c:chartSpace ${NS}>
    <c:spPr>
      <a:solidFill><a:schemeClr val="bg1"/></a:solidFill>
      <a:ln w="9525"><a:solidFill><a:schemeClr val="tx1"><a:lumMod val="15000"/><a:lumOff val="85000"/></a:schemeClr></a:solidFill></a:ln>
    </c:spPr>
    <c:chart>
      <c:plotArea>
        <c:lineChart>
          <c:grouping val="standard"/>
          <c:ser>
            <c:idx val="0"/><c:order val="0"/>
            <c:tx><c:v>交通运行速度（公里/小时）</c:v></c:tx>
            <c:spPr><a:ln w="28575" cap="rnd"><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></a:ln></c:spPr>
            <c:marker><c:symbol val="none"/></c:marker>
            <c:dLbls><c:delete val="1"/></c:dLbls>
            <c:cat><c:strLit><c:ptCount val="32"/>${catPts}</c:strLit></c:cat>
            <c:val><c:numLit><c:ptCount val="32"/>${valPts}</c:numLit></c:val>
            <c:smooth val="0"/>
          </c:ser>
          <c:axId val="1"/><c:axId val="2"/>
        </c:lineChart>
        <c:catAx>
          <c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/>
          <c:spPr><a:noFill/><a:ln w="9525"><a:solidFill><a:schemeClr val="tx1"><a:lumMod val="15000"/><a:lumOff val="85000"/></a:schemeClr></a:solidFill></a:ln></c:spPr>
          ${axisTxPr}
          <c:crossAx val="2"/><c:auto val="true"/>
        </c:catAx>
        <c:valAx>
          <c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/>
          <c:majorGridlines><c:spPr><a:ln w="9525"><a:solidFill><a:schemeClr val="lt1"><a:lumMod val="90200"/></a:schemeClr></a:solidFill></a:ln></c:spPr></c:majorGridlines>
          <c:numFmt formatCode="General" sourceLinked="1"/>
          <c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>
          ${axisTxPr}
          <c:crossAx val="1"/>
        </c:valAx>
      </c:plotArea>
      <c:legend><c:legendPos val="b"/>${axisTxPr}</c:legend>
    </c:chart>
  </c:chartSpace>`;
})();

describe("折线图自动刻度与轴样式（Word/WPS chart2）", () => {
  it("解析轴文字样式、valAx 隐藏轴线、catAx 轴线与网格线颜色、图例样式", () => {
    const spec = parseChartSpace(LINE_WORD_AXIS_XML);
    expect(spec.yAxis?.noLine).toBe(true);
    expect(spec.yAxis?.lineColor).toBeUndefined();
    expect(spec.xAxis?.noLine).toBeUndefined();
    expect(spec.xAxis?.lineColor).toBe("D9D9D9");
    expect(spec.xAxis?.style).toEqual({ sizePt: 9, color: "595959", bold: false });
    expect(spec.yAxis?.style).toEqual({ sizePt: 9, color: "595959", bold: false });
    expect(spec.yAxis?.gridColor).toBe("E6E6E6");
    expect(spec.legend).toEqual({ position: "b", visible: true, sizePt: 9, color: "595959" });
  });

  it("自动 Y 轴 0..58 取上限 70、步长 10；X 轴标签两行并跳过空类目；数据标签关闭", () => {
    const spec = parseChartSpace(LINE_WORD_AXIS_XML);
    const rec = recordingCtx();
    paintChart(rec.ctx, spec, 600, 360);
    const texts = rec.calls.filter(c => c.name === "fillText").map(c => String(c.args[0]));
    for (const t of ["0", "10", "20", "30", "40", "50", "60", "70"]) expect(texts).toContain(t);
    expect(texts).not.toContain("80");
    expect(texts).not.toContain("58");
    // "1号" 在窄槽内折为两行（"1" / "号"），空类目不生成序号标签
    expect(texts).toContain("1");
    expect(texts).toContain("号");
    expect(texts).toContain("31");
    expect(texts).not.toContain("1号");
    expect(texts).not.toContain("2号");
    expect(texts).not.toContain("2");
  });

  it("SVG 输出应用 9pt 灰色文字、隐藏的 valAx 轴线与可见的 catAx/网格线颜色", () => {
    const spec = parseChartSpace(LINE_WORD_AXIS_XML);
    const svg = paintChartSvg(spec, 600, 360);
    expect(svg).toContain('stroke="#4472C4" stroke-width="3"');
    expect(svg).toContain('stroke="#D9D9D9"');
    expect(svg).toContain('stroke="#E6E6E6"');
    expect(svg).toContain('fill="#595959"');
    expect(svg).toContain('fill="#ffffff"');
    expect(svg).toContain('font-size="12"');
    expect(svg).toContain(">交通运行速度（公里/小时）</text>");
  });
});
