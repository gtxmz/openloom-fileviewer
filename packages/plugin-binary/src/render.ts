import type { RenderHost, Renderer } from "@open-loom.com/fileviewer-core";
import type { BinaryDoc, BinaryKind } from "./model";

const STYLE_ID = "openloom-fileviewer-binary-style";

const KIND_LABELS: Record<BinaryKind, string> = {
  pe: "PE",
  elf: "ELF",
  macho: "Mach-O",
  wasm: "WASM",
  class: "CLASS",
  unknown: "UNKNOWN"
};

function clearChildren(target: Element): void {
  while (target.firstChild) target.removeChild(target.firstChild);
}

function kindLabel(kind: BinaryKind): string {
  if (Object.prototype.hasOwnProperty.call(KIND_LABELS, kind)) return KIND_LABELS[kind];
  return String(kind).toUpperCase();
}

function ensureStyle(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.openloom-fileviewer-binary { position:relative; display:flex; flex-direction:column; width:100%; height:100%; min-height:0; background:#e9edf2; color:#1c2430; font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; box-sizing:border-box; }
.openloom-fileviewer-binary-body { flex:1 1 auto; min-height:0; overflow:auto; padding:20px; box-sizing:border-box; -webkit-overflow-scrolling:touch; touch-action:pan-x pan-y; }
.openloom-fileviewer-binary-card { max-width:760px; margin:0 auto; background:#fff; border:1px solid #dfe3ea; border-radius:10px; box-shadow:0 1px 3px rgba(16,24,40,0.08), 0 6px 18px rgba(16,24,40,0.06); overflow:hidden; }
.openloom-fileviewer-binary-header { display:flex; align-items:center; flex-wrap:wrap; padding:14px 18px; background:#f8fafc; border-bottom:1px solid #e6eaf0; }
.openloom-fileviewer-binary-kind { flex:0 0 auto; margin-right:10px; padding:2px 8px; border-radius:4px; background:#1c2430; color:#fff; font-size:11px; font-weight:600; line-height:1.5; letter-spacing:0.04em; }
.openloom-fileviewer-binary-title { flex:1 1 auto; min-width:0; font-size:15px; font-weight:600; color:#1c2430; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.openloom-fileviewer-binary-table { width:100%; border-collapse:collapse; table-layout:fixed; font-size:13px; line-height:1.5; }
.openloom-fileviewer-binary-table th, .openloom-fileviewer-binary-table td { padding:9px 18px; border-bottom:1px solid #eef2f7; vertical-align:top; text-align:left; box-sizing:border-box; }
.openloom-fileviewer-binary-table tr:last-child th, .openloom-fileviewer-binary-table tr:last-child td { border-bottom:0; }
.openloom-fileviewer-binary-label { width:120px; color:#667085; font-weight:500; -webkit-user-select:none; user-select:none; word-break:break-word; overflow-wrap:break-word; }
.openloom-fileviewer-binary-value { color:#1c2430; font-family:"Cascadia Mono","Consolas","SFMono-Regular",Menlo,monospace,"Microsoft YaHei",sans-serif; font-size:12.5px; word-break:break-word; overflow-wrap:break-word; -webkit-user-select:text; user-select:text; }
.openloom-fileviewer-binary-empty { padding:20px 18px; text-align:center; color:#98a2b3; }
@media (max-width: 640px) {
  .openloom-fileviewer-binary-body { padding:10px; }
  .openloom-fileviewer-binary-header { padding:10px 12px; }
  .openloom-fileviewer-binary-title { font-size:14px; }
  .openloom-fileviewer-binary-table th, .openloom-fileviewer-binary-table td { padding:8px 12px; }
  .openloom-fileviewer-binary-label { width:88px; }
  .openloom-fileviewer-binary-value { font-size:12px; }
}
`;
  document.head.appendChild(style);
}

export function createBinaryRenderer(doc: BinaryDoc, host: RenderHost): Renderer {
  ensureStyle();
  let destroyed = false;
  let disposed = false;
  let built = false;

  const root = document.createElement("div");
  root.className = "openloom-fileviewer-binary";
  const body = document.createElement("div");
  body.className = "openloom-fileviewer-binary-body";
  root.appendChild(body);
  host.container.appendChild(root);

  const onHostAbort = (): void => {
    destroyed = true;
  };
  if (host.signal.aborted) destroyed = true;
  else host.signal.addEventListener("abort", onHostAbort, { once: true });

  function build(): void {
    if (built) return;
    built = true;

    const card = document.createElement("div");
    card.className = "openloom-fileviewer-binary-card";

    const header = document.createElement("div");
    header.className = "openloom-fileviewer-binary-header";
    const kindEl = document.createElement("span");
    kindEl.className = "openloom-fileviewer-binary-kind";
    kindEl.textContent = kindLabel(doc.kind);
    const titleEl = document.createElement("span");
    titleEl.className = "openloom-fileviewer-binary-title";
    titleEl.textContent = doc.title || kindLabel(doc.kind);
    header.appendChild(kindEl);
    header.appendChild(titleEl);

    const table = document.createElement("table");
    table.className = "openloom-fileviewer-binary-table";
    const tbody = document.createElement("tbody");
    const entries = doc.entries || [];
    if (entries.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.className = "openloom-fileviewer-binary-empty";
      td.setAttribute("colspan", "2");
      td.textContent = "无可用信息";
      tr.appendChild(td);
      tbody.appendChild(tr);
    } else {
      for (const entry of entries) {
        const tr = document.createElement("tr");
        tr.className = "openloom-fileviewer-binary-row";
        const th = document.createElement("th");
        th.className = "openloom-fileviewer-binary-label";
        th.setAttribute("scope", "row");
        th.textContent = entry.label;
        const td = document.createElement("td");
        td.className = "openloom-fileviewer-binary-value";
        td.textContent = entry.value;
        tr.appendChild(th);
        tr.appendChild(td);
        tbody.appendChild(tr);
      }
    }
    table.appendChild(tbody);
    card.appendChild(header);
    card.appendChild(table);
    body.appendChild(card);
  }

  return {
    render(): void {
      if (destroyed || disposed) return;
      build();
    },
    destroy(): void {
      if (disposed) return;
      disposed = true;
      destroyed = true;
      host.signal.removeEventListener("abort", onHostAbort);
      clearChildren(body);
      root.remove();
    }
  };
}
