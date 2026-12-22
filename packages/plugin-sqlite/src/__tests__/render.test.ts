// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { RenderHost } from "@open-loom.com/fileviewer-core";
import type { SqliteDoc, SqliteTable } from "../model";
import { createSqliteRenderer } from "../render";

function makeHost(): RenderHost & {
  container: HTMLElement;
  warnings: string[];
  controller: AbortController;
} {
  const container = document.createElement("div");
  const controller = new AbortController();
  const warnings: string[] = [];
  return {
    container,
    warnings,
    controller,
    assets: { resolve: () => null, revokeAll: () => {} },
    warn: (code: string) => {
      warnings.push(code);
    },
    signal: controller.signal
  };
}

function usersTable(): SqliteTable {
  return {
    name: "users",
    columns: ["id", "name", "email"],
    rows: [
      ["1", "Alice", "alice@example.com"],
      ["2", null, ""]
    ],
    rowCount: 2,
    truncated: false
  };
}

function bigLogsTable(): SqliteTable {
  const rows: (string | null)[][] = [];
  for (let i = 1; i <= 500; i++) rows.push([String(i), `log-${i}`]);
  return { name: "big_logs", columns: [], rows, rowCount: 500, truncated: true };
}

function pagedEventsTable(): SqliteTable {
  const rows: (string | null)[][] = [];
  for (let i = 1; i <= 1200; i++) rows.push([String(i), `event-${i}`]);
  return { name: "events", columns: ["id", "event"], rows, rowCount: 1200, truncated: false };
}

function makeDoc(tables: SqliteTable[] = [usersTable(), bigLogsTable()]): SqliteDoc {
  return { format: "sqlite", pageSize: 4096, encoding: "UTF-8", tables };
}

function headerTexts(root: Element): (string | null)[] {
  return Array.from(root.querySelectorAll("thead th")).map(th => th.textContent);
}

describe("sqlite 插件渲染", () => {
  it("挂载根节点、工具栏表下拉与信息文本", async () => {
    const host = makeHost();
    const renderer = createSqliteRenderer(makeDoc(), host);
    await renderer.render();

    const root = host.container.querySelector(".openloom-fileviewer-sqlite");
    expect(root).not.toBeNull();
    const toolbar = root!.querySelector(".openloom-fileviewer-sqlite-toolbar");
    expect(toolbar).not.toBeNull();
    expect(toolbar!.textContent).toContain("表");

    const select = root!.querySelector("select") as HTMLSelectElement;
    expect(select).not.toBeNull();
    const options = Array.from(select.querySelectorAll("option"));
    expect(options).toHaveLength(2);
    expect(options[0].textContent).toContain("users");
    expect(options[0].textContent).toContain("2 行");
    expect(options[1].textContent).toContain("big_logs");
    expect(options[1].textContent).toContain("500 行");
    expect(options[1].textContent).toContain("已截断");

    expect(root!.querySelector(".openloom-fileviewer-sqlite-info")!.textContent).toBe("2 张表 · 页大小 4 KB");
    expect(root!.querySelector(".openloom-fileviewer-sqlite-tableinfo")!.textContent).toBe("3 列 · 2 行");
    expect((root!.querySelector(".openloom-fileviewer-sqlite-pager") as HTMLElement).hidden).toBe(true);
    renderer.destroy?.();
  });

  it("默认展示首张表：表头、行号列、NULL 标记与空单元格", async () => {
    const host = makeHost();
    const renderer = createSqliteRenderer(makeDoc(), host);
    await renderer.render();

    const root = host.container.querySelector(".openloom-fileviewer-sqlite")!;
    expect(headerTexts(root)).toEqual(["#", "id", "name", "email"]);

    const rows = Array.from(root.querySelectorAll("tbody tr"));
    expect(rows).toHaveLength(2);

    const firstCells = Array.from(rows[0].querySelectorAll("td")).map(td => td.textContent);
    expect(firstCells).toEqual(["1", "1", "Alice", "alice@example.com"]);

    const secondCells = Array.from(rows[1].querySelectorAll("td"));
    expect(secondCells[0].textContent).toBe("2");
    expect(secondCells[1].textContent).toBe("2");
    const nullCell = secondCells[2];
    expect(nullCell.textContent).toBe("NULL");
    expect(nullCell.className).toContain("openloom-fileviewer-sqlite-cell-null");
    expect(secondCells[3].textContent).toBe("");

    expect(root.querySelector(".openloom-fileviewer-sqlite-notice")).toBeNull();
    renderer.destroy?.();
  });

  it("切换表时重建表格：列名回退为“列N”并显示截断提示条", async () => {
    const host = makeHost();
    const renderer = createSqliteRenderer(makeDoc(), host);
    await renderer.render();

    const root = host.container.querySelector(".openloom-fileviewer-sqlite")!;
    const select = root.querySelector("select") as HTMLSelectElement;
    select.value = "1";
    select.dispatchEvent(new Event("change"));

    expect(headerTexts(root)).toEqual(["#", "列1", "列2"]);
    const rows = root.querySelectorAll("tbody tr");
    expect(rows).toHaveLength(500);
    const firstRowCells = Array.from(rows[0].querySelectorAll("td")).map(td => td.textContent);
    expect(firstRowCells).toEqual(["1", "1", "log-1"]);

    const notice = root.querySelector(".openloom-fileviewer-sqlite-notice");
    expect(notice).not.toBeNull();
    expect(notice!.textContent).toBe("仅显示前 500 行");
    expect(root.querySelector(".openloom-fileviewer-sqlite-tableinfo")!.textContent).toBe("2 列 · 500 行");
    // 500 行恰好一页，不显示分页控件
    expect((root.querySelector(".openloom-fileviewer-sqlite-pager") as HTMLElement).hidden).toBe(true);

    // 切回第一张表后提示条消失
    select.value = "0";
    select.dispatchEvent(new Event("change"));
    expect(headerTexts(root)).toEqual(["#", "id", "name", "email"]);
    expect(root.querySelector(".openloom-fileviewer-sqlite-notice")).toBeNull();
    expect(root.querySelector(".openloom-fileviewer-sqlite-tableinfo")!.textContent).toBe("3 列 · 2 行");
    renderer.destroy?.();
  });

  it("多页表每页只渲染 500 行：翻页更新行号与按钮状态，末页不越界", async () => {
    const host = makeHost();
    const renderer = createSqliteRenderer(makeDoc([pagedEventsTable()]), host);
    await renderer.render();

    const root = host.container.querySelector(".openloom-fileviewer-sqlite")!;
    const pager = root.querySelector(".openloom-fileviewer-sqlite-pager") as HTMLElement;
    const prevBtn = root.querySelector('button[aria-label="上一页"]') as HTMLButtonElement;
    const nextBtn = root.querySelector('button[aria-label="下一页"]') as HTMLButtonElement;
    const pageInfo = root.querySelector(".openloom-fileviewer-sqlite-pageinfo")!;

    expect(pager.hidden).toBe(false);
    expect(pageInfo.textContent).toBe("第 1 / 3 页");
    expect(prevBtn.disabled).toBe(true);
    expect(nextBtn.disabled).toBe(false);
    expect(root.querySelectorAll("tbody tr")).toHaveLength(500);
    expect(
      Array.from(root.querySelectorAll("tbody tr")[0].querySelectorAll("td")).map(td => td.textContent)
    ).toEqual(["1", "1", "event-1"]);
    expect(root.querySelectorAll("tbody tr")[499].querySelector("td")!.textContent).toBe("500");

    nextBtn.click();
    expect(pageInfo.textContent).toBe("第 2 / 3 页");
    expect(prevBtn.disabled).toBe(false);
    expect(nextBtn.disabled).toBe(false);
    let rows = root.querySelectorAll("tbody tr");
    expect(rows).toHaveLength(500);
    expect(
      Array.from(rows[0].querySelectorAll("td")).map(td => td.textContent)
    ).toEqual(["501", "501", "event-501"]);
    expect(rows[499].querySelector("td")!.textContent).toBe("1000");

    nextBtn.click();
    expect(pageInfo.textContent).toBe("第 3 / 3 页");
    expect(prevBtn.disabled).toBe(false);
    expect(nextBtn.disabled).toBe(true);
    rows = root.querySelectorAll("tbody tr");
    expect(rows).toHaveLength(200);
    expect(rows[0].querySelector("td")!.textContent).toBe("1001");
    expect(rows[199].querySelector("td")!.textContent).toBe("1200");

    // 禁用态下点击下一页不越界
    nextBtn.dispatchEvent(new MouseEvent("click"));
    expect(pageInfo.textContent).toBe("第 3 / 3 页");

    prevBtn.click();
    expect(pageInfo.textContent).toBe("第 2 / 3 页");
    expect(root.querySelectorAll("tbody tr")[0].querySelector("td")!.textContent).toBe("501");
    renderer.destroy?.();
  });

  it("切换表时分页重置到第 1 页，单页表隐藏分页控件", async () => {
    const host = makeHost();
    const renderer = createSqliteRenderer(makeDoc([pagedEventsTable(), usersTable()]), host);
    await renderer.render();

    const root = host.container.querySelector(".openloom-fileviewer-sqlite")!;
    const pager = root.querySelector(".openloom-fileviewer-sqlite-pager") as HTMLElement;
    const nextBtn = root.querySelector('button[aria-label="下一页"]') as HTMLButtonElement;
    const select = root.querySelector("select") as HTMLSelectElement;

    nextBtn.click();
    expect(root.querySelector(".openloom-fileviewer-sqlite-pageinfo")!.textContent).toBe("第 2 / 3 页");

    select.value = "1";
    select.dispatchEvent(new Event("change"));
    expect(pager.hidden).toBe(true);
    expect(root.querySelectorAll("tbody tr")).toHaveLength(2);

    select.value = "0";
    select.dispatchEvent(new Event("change"));
    expect(pager.hidden).toBe(false);
    expect(root.querySelector(".openloom-fileviewer-sqlite-pageinfo")!.textContent).toBe("第 1 / 3 页");
    expect(root.querySelectorAll("tbody tr")[0].querySelector("td")!.textContent).toBe("1");
    renderer.destroy?.();
  });

  it("空库显示占位提示并禁用表下拉", async () => {
    const host = makeHost();
    const renderer = createSqliteRenderer(makeDoc([]), host);
    await renderer.render();

    const root = host.container.querySelector(".openloom-fileviewer-sqlite")!;
    expect(root.textContent).toContain("数据库中未找到用户表");
    const select = root.querySelector("select") as HTMLSelectElement;
    expect(select.disabled).toBe(true);
    expect(root.querySelector(".openloom-fileviewer-sqlite-info")!.textContent).toBe("0 张表 · 页大小 4 KB");
    expect(root.querySelector(".openloom-fileviewer-sqlite-tableinfo")!.textContent).toBe("");
    renderer.destroy?.();
  });

  it("destroy 清理监听器与内容并移除根节点，重复调用幂等", async () => {
    const host = makeHost();
    const renderer = createSqliteRenderer(makeDoc(), host);
    await renderer.render();

    const select = host.container.querySelector("select") as HTMLSelectElement;
    expect(host.container.querySelector(".openloom-fileviewer-sqlite-table")).not.toBeNull();

    renderer.destroy?.();
    expect(host.container.querySelector(".openloom-fileviewer-sqlite")).toBeNull();
    expect(host.container.childNodes.length).toBe(0);

    expect(() => renderer.destroy?.()).not.toThrow();

    // 销毁后切换表不再重建内容
    select.value = "1";
    select.dispatchEvent(new Event("change"));
    expect(host.container.querySelector(".openloom-fileviewer-sqlite-table")).toBeNull();
    expect(host.container.childNodes.length).toBe(0);
  });

  it("样式幂等注入且宿主 signal 被 abort 后不再渲染", async () => {
    const host = makeHost();
    const renderer = createSqliteRenderer(makeDoc(), host);
    renderer.destroy?.();
    host.controller.abort();

    const renderer2 = createSqliteRenderer(makeDoc(), host);
    await renderer2.render();
    const styles = document.querySelectorAll("#openloom-fileviewer-sqlite-style");
    expect(styles.length).toBeLessThanOrEqual(1);
    expect(document.getElementById("openloom-fileviewer-sqlite-style")).not.toBeNull();

    const root = host.container.querySelector(".openloom-fileviewer-sqlite");
    expect(root).not.toBeNull();
    expect(root!.querySelector(".openloom-fileviewer-sqlite-table")).toBeNull();
    renderer2.destroy?.();
  });
});
