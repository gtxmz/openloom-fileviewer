import { createPageBadge } from "@open-loom.com/fileviewer-core";
import type { RenderHost, Renderer } from "@open-loom.com/fileviewer-core";
import type { OdfDoc, OdfSheet, OdfSheetDoc, OdfSlideDoc, OdfTextDoc } from "./model";

const STYLE_ID = "openloom-fileviewer-odf-style";
/** 工作表视图：行号列宽与等宽单元格宽度（px） */
const ROW_HEAD_W = 48;
const CELL_W = 120;

function clearNode(node: Node): void {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function makeEl(tag: string, className?: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function clampInt(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return n < min ? min : n > max ? max : n;
}

/** 列序号（0 起）转表格列字母：0→A、25→Z、26→AA */
function columnName(index: number): string {
  let n = Math.floor(index);
  let out = "";
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

function sheetCols(rows: string[][]): number {
  let max = 0;
  for (const row of rows) {
    if (row && row.length > max) max = row.length;
  }
  return max;
}

function sheetDisplayName(sheet: OdfSheet, index: number): string {
  const name = sheet && typeof sheet.name === "string" ? sheet.name.trim() : "";
  return name || `工作表 ${index + 1}`;
}

function ensureStyle(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.openloom-fileviewer-odf { position:relative; display:flex; flex-direction:column; width:100%; height:100%; min-height:0; background:#e9edf2; font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; color:#1c2430; }
.openloom-fileviewer-odf-toolbar { flex:0 0 auto; display:flex; align-items:center; flex-wrap:wrap; padding:3px 12px 3px 8px; background:#fff; border-bottom:1px solid #dfe3ea; font-size:12px; line-height:1.2; color:#1c2430; -webkit-user-select:none; user-select:none; }
.openloom-fileviewer-odf-toolbar > * { margin:3px 8px 3px 0; }
.openloom-fileviewer-odf-badge { display:inline-block; padding:3px 7px; border-radius:4px; background:#eaf1ff; color:#1a6dff; font-size:11px; font-weight:600; letter-spacing:0.4px; }
.openloom-fileviewer-odf-title { font-size:13px; font-weight:600; color:#1c2430; max-width:40%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.openloom-fileviewer-odf-info { color:#667085; }
.openloom-fileviewer-odf-toolbar button { height:28px; padding:0 12px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; cursor:pointer; -webkit-appearance:none; appearance:none; }
.openloom-fileviewer-odf-toolbar button:hover:not(:disabled) { border-color:#1a6dff; color:#1a6dff; background:#eaf1ff; }
.openloom-fileviewer-odf-toolbar button:disabled { opacity:0.45; cursor:default; }
.openloom-fileviewer-odf-toolbar select { height:28px; padding:0 4px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; max-width:220px; }
.openloom-fileviewer-odf-page { min-width:72px; text-align:center; color:#667085; }
.openloom-fileviewer-odf-body { position:relative; flex:1 1 auto; min-height:0; overflow:auto; padding:16px; box-sizing:border-box; -webkit-overflow-scrolling:touch; overscroll-behavior:contain; touch-action:pan-x pan-y; }
.openloom-fileviewer-odf-body.is-sheet { padding:0; background:#fff; }
.openloom-fileviewer-odf-body.is-slide { padding:24px 16px; }
.openloom-fileviewer-odf-empty { display:flex; align-items:center; justify-content:center; min-height:140px; padding:24px; color:#667085; font-size:13px; text-align:center; }
.openloom-fileviewer-odf-empty-inline { color:#98a2b3; font-size:13px; padding:6px 0; }
.openloom-fileviewer-odf-paper { max-width:820px; margin:0 auto; padding:48px 56px; background:#fff; border-radius:2px; box-shadow:0 1px 3px rgba(16,24,40,0.12), 0 8px 24px rgba(16,24,40,0.08); font-size:15px; line-height:1.75; color:#1c2430; word-break:break-word; box-sizing:border-box; }
.openloom-fileviewer-odf-paper h1, .openloom-fileviewer-odf-paper h2, .openloom-fileviewer-odf-paper h3, .openloom-fileviewer-odf-paper h4, .openloom-fileviewer-odf-paper h5, .openloom-fileviewer-odf-paper h6 { color:#101828; font-weight:600; }
.openloom-fileviewer-odf-paper h1 { font-size:28px; line-height:1.3; margin:0 0 18px; }
.openloom-fileviewer-odf-paper h2 { font-size:23px; line-height:1.35; margin:26px 0 14px; }
.openloom-fileviewer-odf-paper h3 { font-size:19px; line-height:1.4; margin:22px 0 12px; }
.openloom-fileviewer-odf-paper h4 { font-size:17px; line-height:1.45; margin:18px 0 10px; }
.openloom-fileviewer-odf-paper h5 { font-size:15px; line-height:1.5; margin:16px 0 8px; }
.openloom-fileviewer-odf-paper h6 { font-size:14px; line-height:1.5; margin:14px 0 8px; color:#475467; }
.openloom-fileviewer-odf-paper p { margin:0 0 12px; white-space:pre-wrap; }
.openloom-fileviewer-odf-paper ul, .openloom-fileviewer-odf-paper ol { margin:0 0 12px; padding-left:28px; }
.openloom-fileviewer-odf-paper li { margin:0 0 4px; white-space:pre-wrap; }
.openloom-fileviewer-odf-paper p:last-child, .openloom-fileviewer-odf-paper ul:last-child, .openloom-fileviewer-odf-paper ol:last-child { margin-bottom:0; }
.openloom-fileviewer-odf-table-wrap { margin:0 0 16px; overflow-x:auto; }
.openloom-fileviewer-odf-table { border-collapse:collapse; width:100%; font-size:14px; line-height:1.55; }
.openloom-fileviewer-odf-table td { border:1px solid #d0d5dd; padding:6px 10px; vertical-align:top; white-space:pre-wrap; word-break:break-word; }
.openloom-fileviewer-odf-table tbody tr:nth-child(even) td { background:#f8fafc; }
.openloom-fileviewer-odf-grid { border-collapse:separate; border-spacing:0; table-layout:fixed; font-size:13px; color:#1c2430; }
.openloom-fileviewer-odf-grid th, .openloom-fileviewer-odf-grid td { box-sizing:border-box; height:28px; line-height:28px; padding:0 8px; border-right:1px solid #e4e7ec; border-bottom:1px solid #e4e7ec; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.openloom-fileviewer-odf-grid thead th { position:sticky; top:0; z-index:2; background:#f2f4f7; color:#475467; font-weight:600; text-align:center; }
.openloom-fileviewer-odf-grid thead th.openloom-fileviewer-odf-corner { left:0; z-index:3; background:#f2f4f7; }
.openloom-fileviewer-odf-grid th.openloom-fileviewer-odf-rownum { position:sticky; left:0; z-index:1; background:#f8fafc; color:#667085; font-weight:400; text-align:right; border-left:1px solid #e4e7ec; }
.openloom-fileviewer-odf-grid td { background:#fff; }
.openloom-fileviewer-odf-grid tbody tr:nth-child(even) td { background:#fafbfc; }
.openloom-fileviewer-odf-slide { max-width:900px; margin:0 auto 20px; background:#fff; border-radius:8px; box-shadow:0 1px 3px rgba(16,24,40,0.12), 0 8px 22px rgba(16,24,40,0.08); overflow:hidden; }
.openloom-fileviewer-odf-slide:last-child { margin-bottom:0; }
.openloom-fileviewer-odf-slide-head { padding:10px 20px; background:#fbfcfd; border-bottom:1px solid #eef1f5; color:#667085; font-size:12px; font-weight:600; letter-spacing:0.2px; }
.openloom-fileviewer-odf-slide-content { padding:28px 32px 32px; min-height:220px; box-sizing:border-box; }
.openloom-fileviewer-odf-slide-p { margin:0 0 12px; font-size:16px; line-height:1.7; color:#1c2430; white-space:pre-wrap; word-break:break-word; }
.openloom-fileviewer-odf-slide-p:last-child { margin-bottom:0; }
@media (max-width: 640px) {
  .openloom-fileviewer-odf-toolbar { padding:2px 8px 2px 4px; font-size:13px; }
  .openloom-fileviewer-odf-toolbar > * { margin:3px 6px 3px 0; }
  .openloom-fileviewer-odf-toolbar button { height:30px; font-size:13px; }
  .openloom-fileviewer-odf-toolbar select { height:30px; font-size:13px; max-width:150px; }
  .openloom-fileviewer-odf-title { max-width:45%; font-size:12px; }
  .openloom-fileviewer-odf-body { padding:8px; }
  .openloom-fileviewer-odf-body.is-sheet { padding:0; }
  .openloom-fileviewer-odf-body.is-slide { padding:12px 8px; }
  .openloom-fileviewer-odf-paper { padding:20px 16px; }
  .openloom-fileviewer-odf-slide-content { padding:18px 16px 20px; min-height:160px; }
  .openloom-fileviewer-odf-slide-p { font-size:15px; }
}
@media (pointer: coarse) {
  .openloom-fileviewer-odf-toolbar button { min-height:32px; }
  .openloom-fileviewer-odf-toolbar select { min-height:32px; }
}
`;
  document.head.appendChild(style);
}

/** 构建 ODT 表格块（真实表格样式，空表给占位提示） */
function buildTextTable(rows: string[][]): HTMLElement {
  const wrap = makeEl("div", "openloom-fileviewer-odf-table-wrap");
  if (!rows || rows.length === 0) {
    wrap.appendChild(makeEl("div", "openloom-fileviewer-odf-empty-inline", "（空表格）"));
    return wrap;
  }
  const table = document.createElement("table");
  table.className = "openloom-fileviewer-odf-table";
  const tbody = document.createElement("tbody");
  for (const row of rows) {
    const tr = document.createElement("tr");
    if (!row || row.length === 0) {
      tr.appendChild(makeEl("td", undefined, ""));
    } else {
      for (const cell of row) tr.appendChild(makeEl("td", undefined, cell));
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  wrap.appendChild(table);
  return wrap;
}

export function createOdfRenderer(doc: OdfDoc, host: RenderHost): Renderer {
  ensureStyle();
  let destroyed = false;

  const root = document.createElement("div");
  root.className = "openloom-fileviewer-odf";
  const toolbar = document.createElement("div");
  toolbar.className = "openloom-fileviewer-odf-toolbar";
  const body = document.createElement("div");
  body.className = "openloom-fileviewer-odf-body";
  root.appendChild(toolbar);
  root.appendChild(body);
  host.container.appendChild(root);
  const pageBadge = createPageBadge(root);

  let cleanupView: (() => void) | null = null;

  const onHostAbort = (): void => {
    destroyed = true;
  };
  if (host.signal.aborted) destroyed = true;
  else host.signal.addEventListener("abort", onHostAbort, { once: true });

  /** ODT：纸张式文档视图 */
  function buildText(d: OdfTextDoc): void {
    const info = makeEl("span", "openloom-fileviewer-odf-info");
    info.textContent = `${d.blocks.length} 个内容块${d.truncated ? " · 内容已截断" : ""}`;
    toolbar.appendChild(info);
    const paper = makeEl("div", "openloom-fileviewer-odf-paper");
    if (d.lang) paper.setAttribute("lang", d.lang);
    if (d.blocks.length === 0) {
      paper.appendChild(makeEl("div", "openloom-fileviewer-odf-empty", "（文档没有可显示的文本内容）"));
    }
    for (const block of d.blocks) {
      if (block.type === "heading") {
        const level = clampInt(Math.round(block.level), 1, 6);
        paper.appendChild(makeEl("h" + String(level), "openloom-fileviewer-odf-heading", block.text));
      } else if (block.type === "paragraph") {
        paper.appendChild(makeEl("p", "openloom-fileviewer-odf-para", block.text));
      } else if (block.type === "list") {
        if (block.items.length === 0) continue;
        const list = document.createElement(block.ordered ? "ol" : "ul");
        list.className = "openloom-fileviewer-odf-list";
        for (const item of block.items) list.appendChild(makeEl("li", "openloom-fileviewer-odf-li", item));
        paper.appendChild(list);
      } else if (block.type === "table") {
        paper.appendChild(buildTextTable(block.rows));
      }
    }
    body.appendChild(paper);
  }

  /** ODS：工作表网格视图（下拉切换工作表） */
  function buildSheet(d: OdfSheetDoc): void {
    body.className = "openloom-fileviewer-odf-body is-sheet";
    const sheets = d.sheets;
    if (!sheets || sheets.length === 0) {
      toolbar.appendChild(makeEl("span", "openloom-fileviewer-odf-info", "无工作表"));
      body.appendChild(makeEl("div", "openloom-fileviewer-odf-empty", "（工作簿中没有工作表）"));
      return;
    }
    const select = document.createElement("select");
    select.className = "openloom-fileviewer-odf-sheet-select";
    select.setAttribute("aria-label", "工作表");
    for (let i = 0; i < sheets.length; i++) {
      const opt = document.createElement("option");
      opt.value = String(i);
      opt.textContent = sheetDisplayName(sheets[i], i);
      select.appendChild(opt);
    }
    const info = makeEl("span", "openloom-fileviewer-odf-info");
    toolbar.appendChild(select);
    toolbar.appendChild(info);
    let active = 0;

    function renderActive(): void {
      clearNode(body);
      const sheet = sheets[active];
      const rows = sheet.rows || [];
      const cols = sheetCols(rows);
      select.value = String(active);
      const truncated = !!(sheet.truncated || d.truncated);
      info.textContent = `${rows.length} 行 × ${cols} 列${truncated ? " · 内容已截断" : ""}`;
      if (rows.length === 0 || cols === 0) {
        body.appendChild(makeEl("div", "openloom-fileviewer-odf-empty", "此工作表没有内容"));
        return;
      }
      const table = document.createElement("table");
      table.className = "openloom-fileviewer-odf-grid";
      table.style.width = `${ROW_HEAD_W + cols * CELL_W}px`;
      const colgroup = document.createElement("colgroup");
      const headCol = document.createElement("col");
      headCol.style.width = `${ROW_HEAD_W}px`;
      colgroup.appendChild(headCol);
      for (let c = 0; c < cols; c++) {
        const col = document.createElement("col");
        col.style.width = `${CELL_W}px`;
        colgroup.appendChild(col);
      }
      table.appendChild(colgroup);
      const thead = document.createElement("thead");
      const headRow = document.createElement("tr");
      headRow.appendChild(makeEl("th", "openloom-fileviewer-odf-corner", ""));
      for (let c = 0; c < cols; c++) {
        headRow.appendChild(makeEl("th", "openloom-fileviewer-odf-colhead", columnName(c)));
      }
      thead.appendChild(headRow);
      table.appendChild(thead);
      const tbody = document.createElement("tbody");
      for (let r = 0; r < rows.length; r++) {
        const row = rows[r] || [];
        const tr = document.createElement("tr");
        tr.appendChild(makeEl("th", "openloom-fileviewer-odf-rownum", String(r + 1)));
        for (let c = 0; c < cols; c++) {
          const value = c < row.length ? row[c] : "";
          tr.appendChild(makeEl("td", "openloom-fileviewer-odf-cell", value));
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      body.appendChild(table);
    }

    select.addEventListener("change", () => {
      if (destroyed) return;
      const idx = parseInt(select.value, 10);
      active = idx >= 0 && idx < sheets.length ? idx : 0;
      renderActive();
    });
    renderActive();
  }

  /** ODP：卡片式幻灯片连续滚动视图（所有卡片顺序排布 + 下拉定位） */
  function buildSlide(d: OdfSlideDoc): void {
    body.className = "openloom-fileviewer-odf-body is-slide";
    const allSlides = d.slides || [];
    const slides = host.hideHiddenPages === true ? allSlides.filter(s => s.hidden !== true) : allSlides;
    if (slides.length === 0) {
      toolbar.appendChild(makeEl("span", "openloom-fileviewer-odf-info", "无幻灯片"));
      body.appendChild(
        makeEl("div", "openloom-fileviewer-odf-empty", allSlides.length > 0 ? "（没有可显示的幻灯片）" : "（演示文稿没有幻灯片）")
      );
      return;
    }
    let current = 0;
    const total = slides.length;
    const pageLabel = makeEl("span", "openloom-fileviewer-odf-page");
    const select = document.createElement("select");
    select.className = "openloom-fileviewer-odf-slide-select";
    select.setAttribute("aria-label", "幻灯片");
    for (let i = 0; i < total; i++) {
      const opt = document.createElement("option");
      opt.value = String(i);
      const rawName = slides[i] && typeof slides[i].name === "string" ? slides[i].name.trim() : "";
      opt.textContent = rawName ? `第 ${i + 1} 页 · ${rawName}` : `第 ${i + 1} 页`;
      select.appendChild(opt);
    }
    toolbar.appendChild(pageLabel);
    toolbar.appendChild(select);

    const cards: HTMLElement[] = [];
    for (let i = 0; i < total; i++) {
      const slide = slides[i];
      const card = makeEl("article", "openloom-fileviewer-odf-slide");
      card.dataset.page = String(i);
      const name = slide && typeof slide.name === "string" ? slide.name.trim() : "";
      const head = makeEl("div", "openloom-fileviewer-odf-slide-head");
      head.textContent = name ? `第 ${i + 1} 页 · ${name}` : `第 ${i + 1} 页`;
      card.appendChild(head);
      const content = makeEl("div", "openloom-fileviewer-odf-slide-content");
      const paragraphs = (slide && slide.paragraphs) || [];
      if (paragraphs.length === 0) {
        content.appendChild(makeEl("div", "openloom-fileviewer-odf-empty-inline", "（无文本内容）"));
      } else {
        for (const text of paragraphs) content.appendChild(makeEl("p", "openloom-fileviewer-odf-slide-p", text));
      }
      card.appendChild(content);
      cards.push(card);
      body.appendChild(card);
    }

    function updateToolbar(): void {
      pageLabel.textContent = `第 ${current + 1} / ${total} 页`;
      pageBadge.update(current, total);
      select.value = String(current);
    }

    function scrollToPage(index: number): void {
      const card = cards[index];
      if (!card) return;
      body.scrollTop = Math.max(0, card.offsetTop - 24);
      body.scrollLeft = 0;
    }

    function go(index: number): void {
      const next = index < 0 ? 0 : index >= total ? total - 1 : index;
      if (next === current) {
        updateToolbar();
        return;
      }
      current = next;
      updateToolbar();
      scrollToPage(current);
    }

    const updateFromScroll = (): void => {
      if (destroyed || total <= 1) return;
      let hasGeometry = false;
      for (const c of cards) {
        if (c.offsetTop > 0 || c.offsetHeight > 0) {
          hasGeometry = true;
          break;
        }
      }
      if (!hasGeometry) return;
      const probe = body.scrollTop + Math.max(1, body.clientHeight * 0.35);
      let found = 0;
      for (let i = 0; i < total; i++) {
        if (cards[i].offsetTop <= probe) found = i;
        else break;
      }
      if (found !== current) {
        current = found;
        updateToolbar();
      }
    };

    let touchStartX = 0;
    let touchStartY = 0;
    let touchTracking = false;
    const onTouchStart = (e: TouchEvent): void => {
      if (e.touches.length !== 1) {
        touchTracking = false;
        return;
      }
      touchTracking = true;
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
    };
    const onTouchMove = (e: TouchEvent): void => {
      if (!touchTracking || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - touchStartX;
      const dy = e.touches[0].clientY - touchStartY;
      if (Math.abs(dx) < 6 || Math.abs(dx) <= Math.abs(dy)) return;
      const maxLeft = Math.max(0, body.scrollWidth - body.clientWidth);
      if ((dx > 0 && body.scrollLeft <= 1) || (dx < 0 && body.scrollLeft >= maxLeft - 1)) {
        e.preventDefault();
        touchTracking = false;
      }
    };

    const onSelect = (): void => {
      if (destroyed) return;
      const idx = parseInt(select.value, 10);
      go(Number.isFinite(idx) ? idx : 0);
    };

    body.addEventListener("scroll", updateFromScroll, { passive: true });
    body.addEventListener("touchstart", onTouchStart, { passive: true });
    body.addEventListener("touchmove", onTouchMove, { passive: false });
    select.addEventListener("change", onSelect);
    cleanupView = () => {
      body.removeEventListener("scroll", updateFromScroll);
      body.removeEventListener("touchstart", onTouchStart);
      body.removeEventListener("touchmove", onTouchMove);
    };
    updateToolbar();
  }

  function build(): void {
    if (cleanupView) {
      cleanupView();
      cleanupView = null;
    }
    clearNode(toolbar);
    clearNode(body);
    pageBadge.update(0, 0);
    body.className = "openloom-fileviewer-odf-body";
    const formatLabel = doc && typeof doc.format === "string" ? doc.format.toUpperCase() : "ODF";
    toolbar.appendChild(makeEl("span", "openloom-fileviewer-odf-badge", formatLabel));
    if (doc && typeof doc.title === "string" && doc.title) {
      toolbar.appendChild(makeEl("span", "openloom-fileviewer-odf-title", doc.title));
    }
    if (doc && doc.kind === "text") buildText(doc);
    else if (doc && doc.kind === "sheet") buildSheet(doc);
    else if (doc && doc.kind === "slide") buildSlide(doc);
    else {
      const kindText = doc ? String((doc as { kind?: unknown }).kind) : "undefined";
      host.warn("odf.render", `未知的 ODF 视图类型：${kindText}`);
      body.appendChild(makeEl("div", "openloom-fileviewer-odf-empty", "无法渲染该文档：不支持的视图类型"));
    }
  }

  return {
    render(): void {
      if (destroyed) return;
      build();
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      if (cleanupView) {
        cleanupView();
        cleanupView = null;
      }
      host.signal.removeEventListener("abort", onHostAbort);
      clearNode(toolbar);
      clearNode(body);
      pageBadge.destroy();
      if (root.parentNode) root.parentNode.removeChild(root);
    }
  };
}
