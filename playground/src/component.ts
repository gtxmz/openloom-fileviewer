import { BUILTIN_FORMATS } from "@open-loom.com/fileviewer-element";
import type { OpenLoomFileViewerElement } from "@open-loom.com/fileviewer-element";
import { TEXT_PLUGIN_FORMATS, type OpenResult, type OpenLoomFileViewerError, type ProgressEvent, type Warning } from "@open-loom.com/fileviewer-core";
import { setChildren } from "./dom";
import { briefFormats, IMAGE_FORMATS, IMAGE_FORMATS_BRIEF, TEXT_FORMATS_BRIEF } from "./formats";
import "./style.css";

interface SampleItem {
  name: string;
  file: string;
  desc?: string;
}

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`缺少元素 #${id}`);
  return el as T;
};

const viewer = $<OpenLoomFileViewerElement>("wc-viewer");
const samplesList = $("wc-samples");
const statusEl = $("wc-status");
const grid = $("wc-grid");
const errorPanel = $("wc-error");
const errorCode = $("wc-error-code");
const errorMessage = $("wc-error-message");
const warningsEl = $("wc-warnings");
const warningsList = $("wc-warnings-list");

$("wc-formats").textContent = briefFormats(BUILTIN_FORMATS, [
  { formats: IMAGE_FORMATS, brief: IMAGE_FORMATS_BRIEF },
  { formats: TEXT_PLUGIN_FORMATS, brief: TEXT_FORMATS_BRIEF }
]).join(" / ");

let warnings: Warning[] = [];

function fmtMs(ms: number): string {
  if (ms < 1) return "<1 ms";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

function renderWarnings(): void {
  if (warnings.length === 0) {
    warningsEl.hidden = true;
    return;
  }
  warningsEl.hidden = false;
  $("wc-warnings-count").textContent = String(warnings.length);
  setChildren(
    warningsList,
    ...warnings.map(w => {
      const li = document.createElement("li");
      const code = document.createElement("code");
      code.textContent = w.code;
      li.appendChild(code);
      li.appendChild(document.createTextNode(" " + w.message));
      return li;
    })
  );
}

viewer.addEventListener("openloom-fileviewer-progress", ev => {
  const p = (ev as CustomEvent<ProgressEvent>).detail;
  const label = p.phase === "read" ? "读取中" : p.phase === "parse" ? "解析中" : "渲染中";
  statusEl.textContent = p.label ? `${label} · ${p.label}` : label;
});

viewer.addEventListener("openloom-fileviewer-warn", ev => {
  warnings.push((ev as CustomEvent<Warning>).detail);
  renderWarnings();
});

viewer.addEventListener("openloom-fileviewer-rendered", ev => {
  const r = (ev as CustomEvent<OpenResult>).detail;
  statusEl.hidden = true;
  grid.hidden = false;
  $("wc-format").textContent = r.format;
  $("wc-plugin").textContent = r.plugin;
  $("wc-read").textContent = fmtMs(r.timings.read);
  $("wc-parse").textContent = fmtMs(r.timings.parse);
  $("wc-render").textContent = fmtMs(r.timings.render);
  $("wc-total").textContent = fmtMs(r.timings.total);
});

viewer.addEventListener("openloom-fileviewer-error", ev => {
  const e = (ev as CustomEvent<OpenLoomFileViewerError>).detail;
  errorPanel.hidden = false;
  errorCode.textContent = e.code;
  errorMessage.textContent = e.message;
  statusEl.hidden = false;
  grid.hidden = true;
});

function openSample(file: string): void {
  errorPanel.hidden = true;
  warnings = [];
  renderWarnings();
  statusEl.hidden = false;
  statusEl.textContent = "加载中…";
  grid.hidden = true;
  // 通过 src 属性驱动：与直接在 HTML 里写 <openloom-fileviewer src="..."> 等价
  viewer.src = new URL(`./samples/${file}`, window.location.href).href;
}

async function loadSamples(): Promise<void> {
  let items: SampleItem[] = [];
  try {
    const res = await fetch("./samples/index.json");
    if (!res.ok) return;
    const data = (await res.json()) as { samples?: SampleItem[] };
    items = Array.isArray(data.samples) ? data.samples : [];
  } catch {
    return;
  }
  setChildren(
    samplesList,
    ...items.map(item => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "sample-btn";
      btn.textContent = item.name;
      if (item.desc) btn.title = item.desc;
      btn.addEventListener("click", () => openSample(item.file));
      return btn;
    })
  );
}

void loadSamples().then(() => {
  const wanted = new URLSearchParams(window.location.search).get("sample") ?? "doc-sample.docx";
  openSample(wanted);
});
