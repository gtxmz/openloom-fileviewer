import {
  openExternalLinkConfirm,
  safeExternalUrl,
  type RenderHost,
  type Renderer
} from "@open-loom.com/fileviewer-core";
import type { EmailAttachment, EmailDoc } from "./model";

const STYLE_ID = "openloom-fileviewer-email-style";
/** 内嵌 cid 图片转为 data URL 的单图上限 */
const MAX_INLINE_CID_BYTES = 2 * 1024 * 1024;

const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const CID_REF_RE = /cid:([^"'\s)<>]+)/gi;

const SRCDOC_HEAD =
  "<!DOCTYPE html><html><head><meta charset=\"utf-8\">" +
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-__NONCE__'\">" +
  "<style>" +
  "html,body{margin:0;padding:0;}" +
  "body{padding:16px;box-sizing:border-box;background:#fff;color:#1c2430;font-family:\"Segoe UI\",\"Microsoft YaHei\",system-ui,sans-serif;font-size:14px;line-height:1.6;word-break:break-word;overflow-wrap:anywhere;}" +
  "img{max-width:100%;height:auto;}" +
  "a{color:#1a6dff;cursor:pointer;}" +
  "table{max-width:100%;border-collapse:collapse;}" +
  "pre{white-space:pre-wrap;word-break:break-word;}" +
  "blockquote{margin:0 0 12px;padding:4px 12px;border-left:3px solid #d0d7de;color:#57606a;}" +
  "</style></head><body>";
const SRCDOC_TAIL = "</body></html>";

function hasOwn(obj: Record<string, string>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function clearChildren(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function ensureStyle(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.openloom-fileviewer-email { position:relative; display:flex; flex-direction:column; width:100%; height:100%; min-height:0; background:#e9edf2; color:#1c2430; font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; }
.openloom-fileviewer-email-toolbar { flex:0 0 auto; display:flex; flex-direction:column; gap:2px; min-width:0; padding:8px 14px; background:#fff; border-bottom:1px solid #dfe3ea; font-size:12px; line-height:1.4; }
.openloom-fileviewer-email-subject { font-size:15px; font-weight:600; line-height:1.4; color:#1c2430; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.openloom-fileviewer-email-meta { display:flex; flex-wrap:wrap; gap:0 14px; min-width:0; color:#667085; }
.openloom-fileviewer-email-meta-item { display:inline-flex; align-items:baseline; min-width:0; max-width:100%; }
.openloom-fileviewer-email-meta-label { flex:0 0 auto; color:#98a2b3; }
.openloom-fileviewer-email-meta-value { min-width:0; max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.openloom-fileviewer-email-body { flex:1 1 auto; min-height:0; overflow:auto; display:flex; flex-direction:column; gap:12px; padding:16px; box-sizing:border-box; -webkit-overflow-scrolling:touch; touch-action:pan-x pan-y; }
.openloom-fileviewer-email-content { width:100%; max-width:820px; margin:0 auto; box-sizing:border-box; background:#fff; border:1px solid #dfe3ea; border-radius:8px; box-shadow:0 1px 2px rgba(16,24,40,0.05); overflow:hidden; }
.openloom-fileviewer-email-pre { margin:0; padding:20px 24px; color:#1c2430; font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace; font-size:13px; line-height:1.65; white-space:pre-wrap; word-break:break-word; overflow-wrap:anywhere; }
.openloom-fileviewer-email-html { flex:1 1 auto; min-height:420px; display:flex; flex-direction:column; }
.openloom-fileviewer-email-frame { display:block; flex:1 1 auto; width:100%; height:100%; min-height:420px; border:0; background:#fff; }
.openloom-fileviewer-email-placeholder { display:flex; align-items:center; justify-content:center; flex:1 1 auto; min-height:160px; padding:16px; box-sizing:border-box; color:#98a2b3; font-size:13px; text-align:center; }
.openloom-fileviewer-email-attachments { width:100%; max-width:820px; margin:0 auto; box-sizing:border-box; padding:10px 12px; background:#fff; border:1px solid #dfe3ea; border-radius:8px; }
.openloom-fileviewer-email-attachments-title { margin:0 0 4px; font-size:12px; font-weight:600; color:#475467; }
.openloom-fileviewer-email-attachment { display:flex; align-items:center; flex-wrap:wrap; gap:4px 10px; min-height:36px; padding:4px 0; border-top:1px solid #eef0f3; font-size:12px; }
.openloom-fileviewer-email-attachment-name { min-width:0; max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight:500; color:#1c2430; }
.openloom-fileviewer-email-attachment-meta { flex:0 0 auto; color:#98a2b3; font-size:11px; white-space:nowrap; }
.openloom-fileviewer-email-attachment-tag { flex:0 0 auto; padding:0 5px; border-radius:3px; background:#eaf1ff; color:#1a6dff; font-size:10px; line-height:16px; }
.openloom-fileviewer-email-attachment-download { display:inline-flex; align-items:center; height:28px; margin-left:auto; padding:0 12px; box-sizing:border-box; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; line-height:1; text-decoration:none; cursor:pointer; }
.openloom-fileviewer-email-attachment-download:hover { border-color:#1a6dff; color:#1a6dff; background:#eaf1ff; }
.openloom-fileviewer-email-attachment-nodata { flex:0 0 auto; margin-left:auto; color:#98a2b3; font-size:11px; }
@media (max-width: 640px) {
  .openloom-fileviewer-email-toolbar { padding:6px 10px; font-size:13px; }
  .openloom-fileviewer-email-subject { font-size:14px; }
  .openloom-fileviewer-email-body { padding:8px; gap:8px; }
  .openloom-fileviewer-email-pre { padding:12px 14px; font-size:12px; }
  .openloom-fileviewer-email-html, .openloom-fileviewer-email-frame { min-height:320px; }
  .openloom-fileviewer-email-attachment-download { height:30px; padding:0 10px; font-size:13px; }
}
@media (pointer: coarse) {
  .openloom-fileviewer-email-attachment-download { min-height:32px; }
}
`;
  document.head.appendChild(style);
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** 手写 base64 编码（分块处理大数组，避免栈溢出） */
function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  const CHUNK = 3 * 4096;
  for (let start = 0; start < bytes.length; start += CHUNK) {
    const end = Math.min(bytes.length, start + CHUNK);
    let s = "";
    let i = start;
    for (; i + 2 < end; i += 3) {
      const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
      s +=
        B64_CHARS.charAt((n >> 18) & 63) +
        B64_CHARS.charAt((n >> 12) & 63) +
        B64_CHARS.charAt((n >> 6) & 63) +
        B64_CHARS.charAt(n & 63);
    }
    const rem = end - i;
    if (rem === 1) {
      const n = bytes[i] << 16;
      s += B64_CHARS.charAt((n >> 18) & 63) + B64_CHARS.charAt((n >> 12) & 63) + "==";
    } else if (rem === 2) {
      const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
      s +=
        B64_CHARS.charAt((n >> 18) & 63) +
        B64_CHARS.charAt((n >> 12) & 63) +
        B64_CHARS.charAt((n >> 6) & 63) +
        "=";
    }
    chunks.push(s);
  }
  return chunks.join("");
}

/** 构造 inline cid → data URL 映射：仅 image/* 且不超过 2MB 的附件 */
function buildCidMap(attachments: EmailAttachment[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (let i = 0; i < attachments.length; i++) {
    const att = attachments[i];
    if (!att.inline || !att.cid || !att.data) continue;
    if (!/^image\//i.test(att.mime)) continue;
    if (att.data.length === 0 || att.data.length > MAX_INLINE_CID_BYTES) continue;
    map[att.cid] = `data:${att.mime};base64,${bytesToBase64(att.data)}`;
  }
  return map;
}

/** 把 HTML 中的 cid:xxx 引用替换为 data URL；无法解析的引用直接移除（返回空串） */
function replaceCidRefs(html: string, cidMap: Record<string, string>): string {
  return html.replace(CID_REF_RE, (_match: string, rawId: string) => {
    let decoded = rawId;
    try {
      decoded = decodeURIComponent(rawId);
    } catch {
      /* 保留原值 */
    }
    if (hasOwn(cidMap, decoded)) return cidMap[decoded];
    if (hasOwn(cidMap, rawId)) return cidMap[rawId];
    return "";
  });
}

function createNonce(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      let out = "";
      for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
      return out;
    }
  } catch {
    /* ignore */
  }
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

/** 在 iframe 内拦截全部链接点击，并把目标地址转交宿主弹出确认框（脚本仅凭 CSP nonce 放行） */
function buildLinkBridgeScript(nonce: string): string {
  return (
    `<script nonce="${nonce}">` +
    "(function(){document.addEventListener('click',function(e){var t=e.target;while(t&&t!==document){if(t.tagName&&t.tagName.toLowerCase()==='a'&&t.getAttribute('href')){e.preventDefault();try{parent.postMessage({type:'openloom-fileviewer-email-link',url:t.getAttribute('href')},'*');}catch(_){}return;}t=t.parentNode;}},true);})();" +
    "</script>"
  );
}

function buildSrcdoc(html: string, cidMap: Record<string, string>): string {
  const nonce = createNonce();
  const head = SRCDOC_HEAD.replace("__NONCE__", nonce) + buildLinkBridgeScript(nonce);
  return head + replaceCidRefs(html, cidMap) + SRCDOC_TAIL;
}

export function createEmailRenderer(doc: EmailDoc, host: RenderHost): Renderer {
  ensureStyle();
  let destroyed = false;
  let cleaned = false;
  let linkListener: ((e: MessageEvent) => void) | null = null;

  function detachLinkListener(): void {
    if (linkListener) window.removeEventListener("message", linkListener);
    linkListener = null;
  }

  const root = document.createElement("div");
  root.className = "openloom-fileviewer-email";

  const toolbar = document.createElement("div");
  toolbar.className = "openloom-fileviewer-email-toolbar";

  const subjectEl = document.createElement("div");
  subjectEl.className = "openloom-fileviewer-email-subject";
  const subjectText = doc.subject && doc.subject.trim().length > 0 ? doc.subject : "（无主题）";
  subjectEl.textContent = subjectText;
  toolbar.appendChild(subjectEl);

  const meta = document.createElement("div");
  meta.className = "openloom-fileviewer-email-meta";
  const addMeta = (label: string, value: string): void => {
    if (!value) return;
    const item = document.createElement("span");
    item.className = "openloom-fileviewer-email-meta-item";
    const labelEl = document.createElement("span");
    labelEl.className = "openloom-fileviewer-email-meta-label";
    labelEl.textContent = label + "：";
    const valueEl = document.createElement("span");
    valueEl.className = "openloom-fileviewer-email-meta-value";
    valueEl.textContent = value;
    item.appendChild(labelEl);
    item.appendChild(valueEl);
    meta.appendChild(item);
  };
  addMeta("发件人", doc.from);
  addMeta("收件人", doc.to.join(", "));
  addMeta("抄送", doc.cc.join(", "));
  addMeta("日期", doc.date);
  if (meta.firstChild) toolbar.appendChild(meta);

  const body = document.createElement("div");
  body.className = "openloom-fileviewer-email-body";

  root.appendChild(toolbar);
  root.appendChild(body);
  host.container.appendChild(root);

  function cleanup(): void {
    if (cleaned) return;
    cleaned = true;
    detachLinkListener();
    clearChildren(body);
    clearChildren(toolbar);
    if (root.parentNode) root.parentNode.removeChild(root);
  }

  const onHostAbort = (): void => {
    destroyed = true;
    cleanup();
  };
  if (host.signal.aborted) {
    destroyed = true;
  } else {
    host.signal.addEventListener("abort", onHostAbort, { once: true });
  }

  function renderBody(): void {
    const hasHtml =
      doc.bodyKind === "html" &&
      typeof doc.bodyHtml === "string" &&
      doc.bodyHtml.trim().length > 0;
    const hasText = doc.bodyText.trim().length > 0;
    if (hasHtml) {
      const cidMap = buildCidMap(doc.attachments);
      const wrap = document.createElement("div");
      wrap.className = "openloom-fileviewer-email-content openloom-fileviewer-email-html";
      const iframe = document.createElement("iframe");
      iframe.className = "openloom-fileviewer-email-frame";
      // sandbox 仅放行脚本以运行宿主注入的链接桥接；无 allow-same-origin / popups / top-navigation。
      // srcdoc 内另有 CSP：仅带 nonce 的桥接脚本可执行，邮件正文自带脚本与外部资源均被拦截。
      iframe.setAttribute("sandbox", "allow-scripts");
      iframe.setAttribute("referrerpolicy", "no-referrer");
      iframe.setAttribute("srcdoc", buildSrcdoc(doc.bodyHtml as string, cidMap));
      wrap.appendChild(iframe);
      body.appendChild(wrap);
      detachLinkListener();
      linkListener = (e: MessageEvent) => {
        if (destroyed || !e.source || e.source !== iframe.contentWindow) return;
        const data = e.data as { type?: unknown; url?: unknown } | null;
        if (!data || typeof data !== "object" || data.type !== "openloom-fileviewer-email-link") return;
        if (typeof data.url !== "string") return;
        const url = safeExternalUrl(data.url);
        if (!url) return;
        openExternalLinkConfirm({ url });
      };
      window.addEventListener("message", linkListener);
      return;
    }
    if (hasText) {
      const wrap = document.createElement("div");
      wrap.className = "openloom-fileviewer-email-content";
      const pre = document.createElement("pre");
      pre.className = "openloom-fileviewer-email-pre";
      pre.textContent = doc.bodyText;
      wrap.appendChild(pre);
      body.appendChild(wrap);
      return;
    }
    const placeholder = document.createElement("div");
    placeholder.className = "openloom-fileviewer-email-placeholder";
    placeholder.textContent = "（无正文内容）";
    body.appendChild(placeholder);
  }

  function renderAttachments(): void {
    if (doc.attachments.length === 0) return;
    const section = document.createElement("div");
    section.className = "openloom-fileviewer-email-attachments";
    const title = document.createElement("div");
    title.className = "openloom-fileviewer-email-attachments-title";
    title.textContent = `附件（${doc.attachments.length}）`;
    section.appendChild(title);
    for (let i = 0; i < doc.attachments.length; i++) {
      const att = doc.attachments[i];
      const row = document.createElement("div");
      row.className = "openloom-fileviewer-email-attachment";

      const nameEl = document.createElement("span");
      nameEl.className = "openloom-fileviewer-email-attachment-name";
      nameEl.textContent = att.name;
      row.appendChild(nameEl);

      if (att.inline) {
        const tag = document.createElement("span");
        tag.className = "openloom-fileviewer-email-attachment-tag";
        tag.textContent = "内嵌";
        row.appendChild(tag);
      }

      const metaEl = document.createElement("span");
      metaEl.className = "openloom-fileviewer-email-attachment-meta";
      metaEl.textContent = `${att.mime} · ${formatSize(att.size)}`;
      row.appendChild(metaEl);

      const data = att.data;
      if (data && data.length > 0) {
        const url = host.assets.resolve(data, att.mime);
        if (url) {
          const link = document.createElement("a");
          link.className = "openloom-fileviewer-email-attachment-download";
          link.setAttribute("href", url);
          link.setAttribute("download", att.name);
          link.textContent = "下载";
          row.appendChild(link);
        } else {
          host.warn("email.asset", `无法为附件生成下载链接：${att.name}`);
          const nodata = document.createElement("span");
          nodata.className = "openloom-fileviewer-email-attachment-nodata";
          nodata.textContent = "暂不可下载";
          row.appendChild(nodata);
        }
      } else {
        const nodata = document.createElement("span");
        nodata.className = "openloom-fileviewer-email-attachment-nodata";
        nodata.textContent = "无数据";
        row.appendChild(nodata);
      }
      section.appendChild(row);
    }
    body.appendChild(section);
  }

  return {
    render(): void | Promise<void> {
      if (destroyed) return;
      detachLinkListener();
      clearChildren(body);
      renderBody();
      renderAttachments();
    },
    destroy(): void {
      host.signal.removeEventListener("abort", onHostAbort);
      destroyed = true;
      cleanup();
    }
  };
}
