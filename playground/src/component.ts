import { BUILTIN_FORMATS } from "@open-loom.com/fileviewer-element";
import type { OpenLoomFileViewerElement } from "@open-loom.com/fileviewer-element";
import { type OpenResult, type OpenLoomFileViewerError, type ProgressEvent, type Warning } from "@open-loom.com/fileviewer-core";
import { setChildren } from "./dom";
import { briefFormats, FORMAT_BRIEF_GROUPS } from "./formats";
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
const sampleSelect = $<HTMLSelectElement>("wc-sample-select");
const statusEl = $("wc-status");
const grid = $("wc-grid");
const errorPanel = $("wc-error");
const errorCode = $("wc-error-code");
const errorMessage = $("wc-error-message");
const warningsEl = $("wc-warnings");
const warningsList = $("wc-warnings-list");
const fileInput = $<HTMLInputElement>("wc-file-input");
const hideHiddenPagesInput = $<HTMLInputElement>("wc-hide-hidden-pages");

$("wc-formats").textContent = briefFormats(BUILTIN_FORMATS, FORMAT_BRIEF_GROUPS).join(" / ");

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

function resetForOpen(): void {
  errorPanel.hidden = true;
  warnings = [];
  renderWarnings();
  statusEl.hidden = false;
  statusEl.textContent = "加载中…";
  grid.hidden = true;
}

let activeSample: string | null = null;
let activeFile: File | null = null;

function openSample(file: string): void {
  resetForOpen();
  activeSample = file;
  activeFile = null;
  // 通过 src 属性驱动：与直接在 HTML 里写 <openloom-fileviewer src="..."> 等价
  const url = new URL(`./samples/${file}`, window.location.href).href;
  // src 值未变化时不会触发重新打开（例如切换隐藏页设置后重建了查看器），先清空再赋值
  if (viewer.src === url) viewer.src = null;
  viewer.src = url;
}

async function openFile(file: File): Promise<void> {
  resetForOpen();
  activeSample = null;
  activeFile = file;
  sampleSelect.value = "";
  // 清空 src 属性，避免残留的样本 URL 与拖入文件的打开状态互相干扰
  viewer.src = null;
  try {
    await viewer.open(file, { name: file.name });
  } catch {
    // 失败时元素已转发 openloom-fileviewer-error 事件，错误面板由事件监听更新
  }
}

viewer.hideHiddenPages = hideHiddenPagesInput.checked;
hideHiddenPagesInput.addEventListener("change", () => {
  const hide = hideHiddenPagesInput.checked;
  if (viewer.hideHiddenPages === hide) return;
  // 属性变更会重建底层查看器并清空已渲染内容，需按当前源重新打开
  viewer.hideHiddenPages = hide;
  if (activeSample) openSample(activeSample);
  else if (activeFile) void openFile(activeFile);
});

const viewerShell = viewer.parentElement;
if (!viewerShell) throw new Error("缺少 .viewer-shell 容器");
let dragDepth = 0;
viewerShell.addEventListener("dragenter", ev => {
  if (!ev.dataTransfer?.types.includes("Files")) return;
  ev.preventDefault();
  dragDepth++;
  viewerShell.classList.add("dragging");
});
viewerShell.addEventListener("dragover", ev => {
  if (!ev.dataTransfer?.types.includes("Files")) return;
  ev.preventDefault();
  ev.dataTransfer.dropEffect = "copy";
});
viewerShell.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) viewerShell.classList.remove("dragging");
});
viewerShell.addEventListener("drop", ev => {
  ev.preventDefault();
  dragDepth = 0;
  viewerShell.classList.remove("dragging");
  const file = ev.dataTransfer?.files?.[0];
  if (file) void openFile(file);
});

fileInput.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  if (file) void openFile(file);
  fileInput.value = "";
});

async function loadSamples(): Promise<SampleItem[]> {
  try {
    const res = await fetch("./samples/index.json");
    if (!res.ok) return [];
    const data = (await res.json()) as { samples?: SampleItem[] };
    return Array.isArray(data.samples) ? data.samples : [];
  } catch {
    return [];
  }
}

sampleSelect.addEventListener("change", () => {
  if (sampleSelect.value) openSample(sampleSelect.value);
});

const formatHelp = document.querySelector<HTMLDetailsElement>(".format-help");
if (formatHelp) {
  document.addEventListener("click", ev => {
    if (formatHelp.open && !formatHelp.contains(ev.target as Node)) formatHelp.open = false;
  });
  document.addEventListener("keydown", ev => {
    if (ev.key === "Escape" && formatHelp.open) {
      formatHelp.open = false;
      formatHelp.querySelector("summary")?.focus();
    }
  });
}

void loadSamples().then(items => {
  const placeholder = sampleSelect.querySelector("option");
  setChildren(
    sampleSelect,
    ...(placeholder ? [placeholder] : []),
    ...items.map(item => {
      const option = document.createElement("option");
      option.value = item.file;
      option.textContent = item.name;
      if (item.desc) option.title = item.desc;
      return option;
    })
  );
  const wanted = new URLSearchParams(window.location.search).get("sample") ?? "doc-sample.docx";
  if (items.length > 0) {
    sampleSelect.disabled = false;
    if (placeholder) placeholder.textContent = "选择内置样本…";
    if (items.some(item => item.file === wanted)) sampleSelect.value = wanted;
  } else if (placeholder) {
    placeholder.textContent = "无内置样本";
  }
  openSample(wanted);
});
