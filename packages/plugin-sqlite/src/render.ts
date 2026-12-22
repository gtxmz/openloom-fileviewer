import type { RenderHost, Renderer } from "@open-loom.com/fileviewer-core";
import type { SqliteDoc, SqliteTable } from "./model";

const STYLE_ID = "openloom-fileviewer-sqlite-style";
/** 每页渲染的数据行数（仅渲染当前页，避免大表一次性铺满 DOM） */
const PAGE_SIZE = 500;

function clearChildren(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function ensureStyle(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.openloom-fileviewer-sqlite { position:relative; display:flex; flex-direction:column; width:100%; height:100%; min-height:0; background:#e9edf2; font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; }
.openloom-fileviewer-sqlite-toolbar { flex:0 0 auto; display:flex; align-items:center; flex-wrap:wrap; padding:3px 12px 3px 8px; background:#fff; border-bottom:1px solid #dfe3ea; font-size:12px; line-height:1.2; color:#1c2430; -webkit-user-select:none; user-select:none; }
.openloom-fileviewer-sqlite-toolbar > * { margin:3px 8px 3px 0; }
.openloom-fileviewer-sqlite-label { color:#667085; }
.openloom-fileviewer-sqlite-select { height:28px; max-width:260px; padding:0 4px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; }
.openloom-fileviewer-sqlite-select:disabled { opacity:0.55; }
.openloom-fileviewer-sqlite-info { margin-left:auto; color:#667085; white-space:nowrap; }
.openloom-fileviewer-sqlite-tableinfo { margin-left:12px; color:#667085; white-space:nowrap; }
.openloom-fileviewer-sqlite-pager { display:flex; align-items:center; }
.openloom-fileviewer-sqlite-pager[hidden] { display:none; }
.openloom-fileviewer-sqlite-pagebtn { height:28px; padding:0 10px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; line-height:1; cursor:pointer; }
.openloom-fileviewer-sqlite-pagebtn:hover:not(:disabled) { border-color:#1a6dff; color:#1a6dff; }
.openloom-fileviewer-sqlite-pagebtn:disabled { opacity:0.45; cursor:default; }
.openloom-fileviewer-sqlite-pageinfo { padding:0 8px; color:#667085; white-space:nowrap; }
.openloom-fileviewer-sqlite-body { flex:1 1 auto; min-height:0; display:flex; flex-direction:column; overflow:hidden; }
.openloom-fileviewer-sqlite-wrap { flex:1 1 auto; min-height:0; overflow:auto; background:#fff; -webkit-overflow-scrolling:touch; touch-action:pan-x pan-y; }
.openloom-fileviewer-sqlite-table { border-collapse:separate; border-spacing:0; font-family:"SFMono-Regular",Consolas,"Liberation Mono",Menlo,"Courier New",monospace; font-size:12px; color:#1c2430; white-space:pre; }
.openloom-fileviewer-sqlite-table th, .openloom-fileviewer-sqlite-table td { padding:4px 10px; border-bottom:1px solid #eef1f5; border-right:1px solid #eef1f5; text-align:left; vertical-align:top; }
.openloom-fileviewer-sqlite-table th { position:sticky; top:0; z-index:1; background:#f5f7fa; font-weight:600; border-bottom:1px solid #dfe3ea; }
.openloom-fileviewer-sqlite-table .openloom-fileviewer-sqlite-cell-rownum { background:#fafbfc; color:#98a2b3; text-align:right; -webkit-user-select:none; user-select:none; }
.openloom-fileviewer-sqlite-table th.openloom-fileviewer-sqlite-cell-rownum { background:#f5f7fa; }
.openloom-fileviewer-sqlite-table .openloom-fileviewer-sqlite-cell-null { color:#98a2b3; font-style:italic; }
.openloom-fileviewer-sqlite-table .openloom-fileviewer-sqlite-nodata { color:#98a2b3; font-style:italic; text-align:center; padding:14px 12px; border-right:none; }
.openloom-fileviewer-sqlite-notice { position:sticky; left:0; padding:8px 12px; color:#667085; font-size:12px; font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; border-top:1px solid #eef1f5; background:#fff; }
.openloom-fileviewer-sqlite-empty { flex:1 1 auto; display:flex; align-items:center; justify-content:center; width:100%; min-height:160px; padding:16px 24px; box-sizing:border-box; color:#667085; font-size:13px; text-align:center; background:#fff; }
@media (max-width: 640px) {
  .openloom-fileviewer-sqlite-toolbar { padding:2px 8px 2px 4px; font-size:13px; }
  .openloom-fileviewer-sqlite-toolbar > * { margin:3px 6px 3px 0; }
  .openloom-fileviewer-sqlite-select { height:30px; font-size:13px; max-width:180px; }
  .openloom-fileviewer-sqlite-info { margin-left:0; }
  .openloom-fileviewer-sqlite-tableinfo { margin-left:0; }
  .openloom-fileviewer-sqlite-pagebtn { height:30px; font-size:13px; }
  .openloom-fileviewer-sqlite-table th, .openloom-fileviewer-sqlite-table td { padding:4px 8px; }
}
@media (pointer: coarse) {
  .openloom-fileviewer-sqlite-select { min-height:32px; }
  .openloom-fileviewer-sqlite-pagebtn { min-height:32px; }
}
`;
  document.head.appendChild(style);
}

function formatPageSize(pageSize: number): string {
  const safe = pageSize > 0 ? pageSize : 0;
  const kb = safe / 1024;
  const kbText = kb === Math.floor(kb) ? String(kb) : String(Math.round(kb * 100) / 100);
  return `${kbText} KB`;
}

function tableOptionLabel(table: SqliteTable): string {
  const suffix = table.truncated ? "，已截断" : "";
  return `${table.name}（${table.rowCount} 行${suffix}）`;
}

export function createSqliteRenderer(doc: SqliteDoc, host: RenderHost): Renderer {
  ensureStyle();
  let destroyed = false;
  let currentIndex = 0;
  let currentPage = 0;
  const tables: SqliteTable[] = doc.tables || [];

  const root = document.createElement("div");
  root.className = "openloom-fileviewer-sqlite";
  root.style.cssText =
    "position:relative;display:flex;flex-direction:column;width:100%;height:100%;min-height:0;background:#e9edf2;";

  const toolbar = document.createElement("div");
  toolbar.className = "openloom-fileviewer-sqlite-toolbar";

  const label = document.createElement("span");
  label.className = "openloom-fileviewer-sqlite-label";
  label.textContent = "表";

  const select = document.createElement("select");
  select.className = "openloom-fileviewer-sqlite-select";
  select.setAttribute("aria-label", "选择数据表");
  for (let i = 0; i < tables.length; i++) {
    const opt = document.createElement("option");
    opt.value = String(i);
    opt.textContent = tableOptionLabel(tables[i]);
    select.appendChild(opt);
  }
  if (tables.length === 0) select.disabled = true;

  const info = document.createElement("span");
  info.className = "openloom-fileviewer-sqlite-info";
  info.textContent = `${tables.length} 张表 · 页大小 ${formatPageSize(doc.pageSize)}`;

  const tableInfo = document.createElement("span");
  tableInfo.className = "openloom-fileviewer-sqlite-tableinfo";

  const pager = document.createElement("div");
  pager.className = "openloom-fileviewer-sqlite-pager";
  pager.hidden = true;
  const prevBtn = document.createElement("button");
  prevBtn.type = "button";
  prevBtn.className = "openloom-fileviewer-sqlite-pagebtn";
  prevBtn.setAttribute("aria-label", "上一页");
  prevBtn.textContent = "上一页";
  const pageInfo = document.createElement("span");
  pageInfo.className = "openloom-fileviewer-sqlite-pageinfo";
  const nextBtn = document.createElement("button");
  nextBtn.type = "button";
  nextBtn.className = "openloom-fileviewer-sqlite-pagebtn";
  nextBtn.setAttribute("aria-label", "下一页");
  nextBtn.textContent = "下一页";
  pager.append(prevBtn, pageInfo, nextBtn);

  toolbar.append(label, select, tableInfo, info, pager);

  const body = document.createElement("div");
  body.className = "openloom-fileviewer-sqlite-body";

  root.append(toolbar, body);
  host.container.appendChild(root);

  function showTable(index: number): void {
    if (destroyed) return;
    clearChildren(body);
    if (tables.length === 0) {
      tableInfo.textContent = "";
      pager.hidden = true;
      const empty = document.createElement("div");
      empty.className = "openloom-fileviewer-sqlite-empty";
      empty.textContent = "数据库中未找到用户表";
      body.appendChild(empty);
      return;
    }
    const table = tables[index] || tables[0];
    if (!table) return;

    const totalPages = Math.max(1, Math.ceil(table.rows.length / PAGE_SIZE));
    if (currentPage >= totalPages) currentPage = totalPages - 1;
    if (currentPage < 0) currentPage = 0;
    const start = currentPage * PAGE_SIZE;
    const end = Math.min(start + PAGE_SIZE, table.rows.length);

    // 列数：优先列定义，解析失败（columns 为空或偏少）时按最宽记录补齐
    let colCount = table.columns.length;
    for (let r = 0; r < table.rows.length; r++) {
      if (table.rows[r].length > colCount) colCount = table.rows[r].length;
    }
    tableInfo.textContent = `${colCount} 列 · ${table.rowCount} 行`;

    if (totalPages > 1) {
      pager.hidden = false;
      prevBtn.disabled = currentPage === 0;
      nextBtn.disabled = currentPage >= totalPages - 1;
      pageInfo.textContent = `第 ${currentPage + 1} / ${totalPages} 页`;
    } else {
      pager.hidden = true;
    }

    const wrap = document.createElement("div");
    wrap.className = "openloom-fileviewer-sqlite-wrap";

    const tableEl = document.createElement("table");
    tableEl.className = "openloom-fileviewer-sqlite-table";

    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    const corner = document.createElement("th");
    corner.className = "openloom-fileviewer-sqlite-cell-rownum";
    corner.textContent = "#";
    headRow.appendChild(corner);
    for (let c = 0; c < colCount; c++) {
      const th = document.createElement("th");
      th.textContent = table.columns[c] || `列${c + 1}`;
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);
    tableEl.appendChild(thead);

    const tbody = document.createElement("tbody");
    if (table.rows.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.className = "openloom-fileviewer-sqlite-nodata";
      td.setAttribute("colspan", String(colCount + 1));
      td.textContent = "该表暂无数据";
      tr.appendChild(td);
      tbody.appendChild(tr);
    } else {
      for (let r = start; r < end; r++) {
        const row = table.rows[r];
        const tr = document.createElement("tr");
        const rn = document.createElement("td");
        rn.className = "openloom-fileviewer-sqlite-cell-rownum";
        rn.textContent = String(r + 1);
        tr.appendChild(rn);
        for (let c = 0; c < colCount; c++) {
          const td = document.createElement("td");
          const val = row[c];
          if (val === null || val === undefined) {
            td.className = "openloom-fileviewer-sqlite-cell-null";
            td.textContent = "NULL";
          } else {
            td.textContent = val;
          }
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
    }
    tableEl.appendChild(tbody);
    wrap.appendChild(tableEl);

    if (table.truncated) {
      const notice = document.createElement("div");
      notice.className = "openloom-fileviewer-sqlite-notice";
      notice.textContent = table.rowCount > 0 ? `仅显示前 ${table.rowCount} 行` : "部分数据未能读取";
      wrap.appendChild(notice);
    }

    body.appendChild(wrap);
  }

  const onSelectChange = (): void => {
    if (destroyed) return;
    const idx = parseInt(select.value, 10);
    if (!(idx >= 0 && idx < tables.length)) return;
    currentIndex = idx;
    currentPage = 0;
    showTable(currentIndex);
  };
  const onPrevClick = (): void => {
    if (destroyed || currentPage <= 0) return;
    currentPage--;
    showTable(currentIndex);
  };
  const onNextClick = (): void => {
    if (destroyed) return;
    const table = tables[currentIndex];
    if (!table) return;
    const totalPages = Math.max(1, Math.ceil(table.rows.length / PAGE_SIZE));
    if (currentPage >= totalPages - 1) return;
    currentPage++;
    showTable(currentIndex);
  };
  select.addEventListener("change", onSelectChange);
  prevBtn.addEventListener("click", onPrevClick);
  nextBtn.addEventListener("click", onNextClick);

  const onHostAbort = (): void => {
    destroyed = true;
    select.removeEventListener("change", onSelectChange);
    prevBtn.removeEventListener("click", onPrevClick);
    nextBtn.removeEventListener("click", onNextClick);
  };
  if (host.signal.aborted) destroyed = true;
  else host.signal.addEventListener("abort", onHostAbort, { once: true });

  return {
    render(): void {
      if (destroyed) return;
      showTable(currentIndex);
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      select.removeEventListener("change", onSelectChange);
      prevBtn.removeEventListener("click", onPrevClick);
      nextBtn.removeEventListener("click", onNextClick);
      host.signal.removeEventListener("abort", onHostAbort);
      clearChildren(body);
      root.remove();
    }
  };
}
