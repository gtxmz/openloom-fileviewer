import { OpenLoomFileViewer, textPlugin, type OpenResult, type OpenLoomFileViewerError, type ProgressEvent, type Warning } from "@open-loom.com/fileviewer-core";
import { sheetPlugin } from "@open-loom.com/fileviewer-plugin-excel";
import { slidePlugin } from "@open-loom.com/fileviewer-plugin-ppt";
import { wordPlugin } from "@open-loom.com/fileviewer-plugin-word";
import { pdfPlugin } from "@open-loom.com/fileviewer-plugin-pdf";
import { imagePlugin } from "@open-loom.com/fileviewer-plugin-image";
import { archivePlugin } from "@open-loom.com/fileviewer-plugin-archive";
import { emailPlugin } from "@open-loom.com/fileviewer-plugin-email";
import { notebookPlugin } from "@open-loom.com/fileviewer-plugin-notebook";
import { mediaPlugin } from "@open-loom.com/fileviewer-plugin-media";
import { ofdPlugin } from "@open-loom.com/fileviewer-plugin-ofd";
import { xpsPlugin } from "@open-loom.com/fileviewer-plugin-xps";
import { sqlitePlugin } from "@open-loom.com/fileviewer-plugin-sqlite";
import { odfPlugin } from "@open-loom.com/fileviewer-plugin-odf";
import { epubPlugin } from "@open-loom.com/fileviewer-plugin-epub";
import { binaryPlugin } from "@open-loom.com/fileviewer-plugin-binary";
import { fontPlugin } from "@open-loom.com/fileviewer-plugin-font";
import { diagramPlugin } from "@open-loom.com/fileviewer-plugin-diagram";
import { meshPlugin } from "@open-loom.com/fileviewer-plugin-mesh";
import { dicomPlugin } from "@open-loom.com/fileviewer-plugin-dicom";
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

const viewerShell = $("viewer-shell");
const dropHint = $("drop-hint");
const errorPanel = $("error-panel");
const errorCode = $("error-code");
const errorMessage = $("error-message");
const fileInput = $<HTMLInputElement>("file-input");
const sampleSelect = $<HTMLSelectElement>("sample-select");
const infoEmpty = $("info-empty");
const infoGrid = $("info-grid");
const progressEl = $("progress");
const progressBar = $("progress-bar");
const progressLabel = $("progress-label");
const warningsEl = $("warnings");
const warningsCount = $("warnings-count");
const warningsList = $("warnings-list");

const plugins = [
  sheetPlugin, slidePlugin, wordPlugin, pdfPlugin, imagePlugin, archivePlugin,
  emailPlugin, notebookPlugin, mediaPlugin, ofdPlugin, xpsPlugin, sqlitePlugin,
  odfPlugin, epubPlugin, binaryPlugin, fontPlugin, diagramPlugin, meshPlugin, dicomPlugin, textPlugin
];
const supportedFormats = [...new Set(plugins.flatMap(p => p.formats))];
fileInput.accept = supportedFormats.map(f => `.${f}`).join(",");
const formatsText = briefFormats(supportedFormats, FORMAT_BRIEF_GROUPS).join(" / ");
$("supported-formats").textContent = formatsText;
$("drop-formats").textContent = formatsText;

const office = new OpenLoomFileViewer({ container: "#viewer", plugins });

let currentWarnings: Warning[] = [];

function fmtMs(ms: number): string {
  if (ms < 1) return "<1 ms";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

function setText(id: string, text: string): void {
  $(id).textContent = text;
}

function renderWarnings(): void {
  if (currentWarnings.length === 0) {
    warningsEl.hidden = true;
    return;
  }
  warningsEl.hidden = false;
  warningsCount.textContent = String(currentWarnings.length);
  setChildren(
    warningsList,
    ...currentWarnings.map(w => {
      const li = document.createElement("li");
      const code = document.createElement("code");
      code.textContent = w.code;
      li.appendChild(code);
      li.appendChild(document.createTextNode(" " + w.message));
      return li;
    })
  );
}

function showError(err: OpenLoomFileViewerError): void {
  errorPanel.hidden = false;
  errorCode.textContent = err.code;
  errorMessage.textContent = err.message;
}

function clearError(): void {
  errorPanel.hidden = true;
  errorCode.textContent = "";
  errorMessage.textContent = "";
}

function showProgress(p: ProgressEvent): void {
  const phaseLabel = p.phase === "read" ? "读取中" : p.phase === "parse" ? "解析中" : "渲染中";
  progressEl.hidden = false;
  if (typeof p.ratio === "number") {
    progressBar.style.width = `${Math.max(0, Math.min(1, p.ratio)) * 100}%`;
  }
  progressLabel.textContent = p.label ? `${phaseLabel} · ${p.label}` : phaseLabel;
}

function hideProgress(): void {
  progressEl.hidden = true;
  progressBar.style.width = "0%";
  progressLabel.textContent = "";
}

function showResult(fileName: string, result: OpenResult): void {
  infoEmpty.hidden = true;
  infoGrid.hidden = false;
  setText("info-name", fileName);
  setText("info-format", result.format);
  setText("info-plugin", result.plugin);
  setText("info-read", fmtMs(result.timings.read));
  setText("info-parse", fmtMs(result.timings.parse));
  setText("info-render", fmtMs(result.timings.render));
  setText("info-total", fmtMs(result.timings.total));
}

office.on("progress", p => {
  if (p.phase === "render" && p.ratio === 1) return;
  showProgress(p);
});
office.on("warn", w => {
  currentWarnings.push(w);
  renderWarnings();
});

async function openSource(source: File | Blob | string, name: string): Promise<void> {
  clearError();
  currentWarnings = [];
  renderWarnings();
  dropHint.hidden = true;
  infoEmpty.hidden = false;
  infoGrid.hidden = true;
  let ok = false;
  try {
    const result = await office.open(source, { name });
    showResult(name, result);
    ok = true;
  } catch (err) {
    const e = err as OpenLoomFileViewerError;
    if (e && e.code === "ABORTED") return;
    showError(e && e.code ? e : ({ code: "PARSE_FAILED", message: String(err) } as OpenLoomFileViewerError));
  } finally {
    hideProgress();
    if (!ok) dropHint.hidden = false;
  }
}

async function openFile(file: File): Promise<void> {
  sampleSelect.value = "";
  await openSource(file, file.name);
}

fileInput.addEventListener("change", () => {
  const files = Array.from(fileInput.files ?? []);
  if (files.length > 0) {
    void (async () => {
      for (const f of files) await openFile(f);
    })();
  }
  fileInput.value = "";
});

let dragDepth = 0;
viewerShell.addEventListener("dragenter", e => {
  e.preventDefault();
  dragDepth++;
  viewerShell.classList.add("dragging");
});
viewerShell.addEventListener("dragover", e => {
  e.preventDefault();
});
viewerShell.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) viewerShell.classList.remove("dragging");
});
viewerShell.addEventListener("drop", e => {
  e.preventDefault();
  dragDepth = 0;
  viewerShell.classList.remove("dragging");
  const file = e.dataTransfer?.files?.[0];
  if (file) void openFile(file);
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
  const file = sampleSelect.value;
  if (!file) return;
  void openSource(new URL(`./samples/${file}`, window.location.href).href, file);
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
  if (items.length === 0) {
    sampleSelect.disabled = true;
    if (placeholder) placeholder.textContent = "无内置样本";
    return;
  }
  sampleSelect.disabled = false;
  if (placeholder) placeholder.textContent = "选择内置样本…";
  // 支持 ?sample=<文件名> 直接打开内置样本（便于分享链接与自动化验收）
  const wanted = new URLSearchParams(window.location.search).get("sample");
  if (wanted) {
    if (items.some(item => item.file === wanted)) sampleSelect.value = wanted;
    void openSource(new URL(`./samples/${wanted}`, window.location.href).href, wanted);
  }
});
