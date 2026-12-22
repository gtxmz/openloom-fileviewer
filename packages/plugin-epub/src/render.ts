import { openExternalLinkConfirm, safeExternalUrl, type LazyAssetRef, type RenderHost, type Renderer } from "@open-loom.com/fileviewer-core";
import type { EpubDoc, EpubImageNode, EpubNode, EpubResource } from "./model";

const STYLE_ID = "openloom-fileviewer-epub-style";

/** 与解析端一致的标签白名单；渲染端再次校验，只按白名单 createElement */
const ALLOWED_TAGS: Record<string, boolean> = {
  p: true,
  h1: true,
  h2: true,
  h3: true,
  h4: true,
  h5: true,
  h6: true,
  div: true,
  blockquote: true,
  pre: true,
  ul: true,
  ol: true,
  li: true,
  hr: true,
  table: true,
  thead: true,
  tbody: true,
  tr: true,
  td: true,
  th: true,
  figure: true,
  figcaption: true,
  section: true,
  article: true,
  header: true,
  footer: true,
  aside: true,
  nav: true,
  span: true,
  strong: true,
  b: true,
  em: true,
  i: true,
  u: true,
  s: true,
  small: true,
  sub: true,
  sup: true,
  code: true,
  br: true
};

function ensureStyle(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.openloom-fileviewer-epub { position:relative; display:flex; flex-direction:column; width:100%; height:100%; min-height:0; background:#f2f1ed; font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; color:#1c2430; }
.openloom-fileviewer-epub-toolbar { flex:0 0 auto; display:flex; align-items:center; flex-wrap:wrap; padding:4px 12px; background:#fff; border-bottom:1px solid #dfe3ea; font-size:12px; line-height:1.2; -webkit-user-select:none; user-select:none; }
.openloom-fileviewer-epub-toolbar > * { margin:3px 8px 3px 0; }
.openloom-fileviewer-epub-book-title { flex:0 1 auto; min-width:0; max-width:38%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:13px; font-weight:600; color:#1c2430; }
.openloom-fileviewer-epub-select { flex:0 1 auto; min-width:96px; max-width:220px; height:28px; padding:0 4px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; box-sizing:border-box; }
.openloom-fileviewer-epub-btn { flex:0 0 auto; height:28px; padding:0 12px; border:1px solid #dfe3ea; border-radius:5px; background:#fff; color:#1c2430; font-size:12px; line-height:1; cursor:pointer; -webkit-appearance:none; appearance:none; }
.openloom-fileviewer-epub-btn:hover:not(:disabled) { border-color:#1a6dff; color:#1a6dff; background:#eaf1ff; }
.openloom-fileviewer-epub-btn:disabled { opacity:0.45; cursor:default; }
.openloom-fileviewer-epub-counter { flex:0 0 auto; margin-left:auto; color:#667085; font-size:12px; white-space:nowrap; }
.openloom-fileviewer-epub-viewer { flex:1 1 auto; min-height:0; overflow:auto; padding:24px 16px 40px; box-sizing:border-box; background:#f2f1ed; -webkit-overflow-scrolling:touch; touch-action:pan-x pan-y; }
.openloom-fileviewer-epub-page { max-width:760px; margin:0 auto; padding:44px 52px 56px; box-sizing:border-box; background:#fffdf9; border:1px solid #e6e1d8; border-radius:6px; box-shadow:0 1px 3px rgba(16,24,40,0.08), 0 8px 24px rgba(16,24,40,0.06); font-family:Georgia,"Times New Roman","Songti SC","SimSun","Microsoft YaHei",serif; color:#26221b; font-size:17px; line-height:1.85; word-wrap:break-word; overflow-wrap:break-word; }
.openloom-fileviewer-epub-chapter-title { margin:0 0 22px; padding-bottom:14px; border-bottom:1px solid #e9e3d8; font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; font-size:23px; font-weight:700; line-height:1.4; color:#1f1b16; text-align:center; }
.openloom-fileviewer-epub-content p { margin:0 0 1em; }
.openloom-fileviewer-epub-content h1, .openloom-fileviewer-epub-content h2, .openloom-fileviewer-epub-content h3, .openloom-fileviewer-epub-content h4, .openloom-fileviewer-epub-content h5, .openloom-fileviewer-epub-content h6 { margin:1.5em 0 0.7em; font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif; font-weight:700; line-height:1.4; color:#1f1b16; }
.openloom-fileviewer-epub-content h1 { font-size:1.6em; }
.openloom-fileviewer-epub-content h2 { font-size:1.35em; }
.openloom-fileviewer-epub-content h3 { font-size:1.2em; }
.openloom-fileviewer-epub-content h4 { font-size:1.08em; }
.openloom-fileviewer-epub-content h5 { font-size:1em; }
.openloom-fileviewer-epub-content h6 { font-size:0.95em; color:#5b5346; }
.openloom-fileviewer-epub-content blockquote { margin:0 0 1em; padding:6px 16px; border-left:3px solid #c8beb0; background:#f7f4ee; color:#5b5346; }
.openloom-fileviewer-epub-content pre { margin:0 0 1em; padding:12px 14px; background:#f5f2ec; border:1px solid #e6e1d8; border-radius:4px; overflow:auto; font-family:Consolas,"Courier New",monospace; font-size:13.5px; line-height:1.6; white-space:pre; }
.openloom-fileviewer-epub-content code { font-family:Consolas,"Courier New",monospace; font-size:0.9em; background:#f2efe8; padding:1px 4px; border-radius:3px; }
.openloom-fileviewer-epub-content pre code { background:transparent; padding:0; font-size:inherit; }
.openloom-fileviewer-epub-content ul, .openloom-fileviewer-epub-content ol { margin:0 0 1em; padding-left:1.8em; }
.openloom-fileviewer-epub-content li { margin:0.2em 0; }
.openloom-fileviewer-epub-content hr { margin:1.6em 0; border:0; border-top:1px solid #e1dbd0; }
.openloom-fileviewer-epub-table-wrap { margin:0 0 1em; overflow-x:auto; }
.openloom-fileviewer-epub-content table { width:100%; border-collapse:collapse; font-size:0.94em; }
.openloom-fileviewer-epub-content th, .openloom-fileviewer-epub-content td { border:1px solid #dcd6ca; padding:6px 10px; text-align:left; vertical-align:top; }
.openloom-fileviewer-epub-content th { background:#f5f1e9; font-weight:600; }
.openloom-fileviewer-epub-content figure { margin:0 0 1em; text-align:center; }
.openloom-fileviewer-epub-content figcaption { margin-top:6px; font-size:0.85em; color:#7a7264; text-align:center; }
.openloom-fileviewer-epub-image { display:block; max-width:100%; height:auto; margin:0.8em auto; }
.openloom-fileviewer-epub-image-placeholder { display:inline-block; padding:4px 10px; border:1px dashed #c9c2b4; border-radius:4px; color:#8a8172; font-size:0.9em; }
.openloom-fileviewer-epub-link { color:#2b5fd9; text-decoration:underline; cursor:default; }
.openloom-fileviewer-epub-link-external { cursor:pointer; }
.openloom-fileviewer-epub-link-external:hover { color:#174fb5; }
.openloom-fileviewer-epub-empty { padding:28px 8px; color:#8a8172; font-size:14px; text-align:center; }
@media (max-width: 640px) {
  .openloom-fileviewer-epub-toolbar { padding:2px 8px; font-size:13px; }
  .openloom-fileviewer-epub-toolbar > * { margin:3px 6px 3px 0; }
  .openloom-fileviewer-epub-book-title { max-width:32%; font-size:13px; }
  .openloom-fileviewer-epub-select { max-width:150px; height:30px; font-size:13px; }
  .openloom-fileviewer-epub-btn { height:30px; padding:0 10px; font-size:13px; }
  .openloom-fileviewer-epub-viewer { padding:10px 8px 24px; }
  .openloom-fileviewer-epub-page { padding:22px 16px 30px; font-size:16px; line-height:1.8; border-radius:4px; }
  .openloom-fileviewer-epub-chapter-title { margin-bottom:16px; padding-bottom:10px; font-size:19px; }
}
@media (pointer: coarse) {
  .openloom-fileviewer-epub-btn { min-height:32px; }
  .openloom-fileviewer-epub-select { min-height:32px; }
}
`;
  document.head.appendChild(style);
}

interface PendingImage {
  img: HTMLImageElement;
  data?: Uint8Array;
  mime: string;
  lazy?: LazyAssetRef;
  resource?: EpubResource;
}

export function createEpubRenderer(doc: EpubDoc, host: RenderHost): Renderer {
  ensureStyle();
  let destroyed = false;
  let current = 0;
  let renderToken = 0;
  const chapters = Array.isArray(doc.chapters) ? doc.chapters : [];
  const resources: Record<string, EpubResource> = doc.resources || {};

  const root = document.createElement("div");
  root.className = "openloom-fileviewer-epub";

  const toolbar = document.createElement("div");
  toolbar.className = "openloom-fileviewer-epub-toolbar";

  const bookTitle = document.createElement("div");
  bookTitle.className = "openloom-fileviewer-epub-book-title";
  bookTitle.textContent = doc.title || "未命名电子书";

  const select = document.createElement("select");
  select.className = "openloom-fileviewer-epub-select";
  select.setAttribute("aria-label", "选择章节");
  for (let i = 0; i < chapters.length; i++) {
    const opt = document.createElement("option");
    opt.value = String(i);
    const chapter = chapters[i];
    opt.textContent = (chapter && chapter.title) || `第 ${i + 1} 章`;
    select.appendChild(opt);
  }

  const prevBtn = document.createElement("button");
  prevBtn.type = "button";
  prevBtn.className = "openloom-fileviewer-epub-btn";
  prevBtn.textContent = "上一章";

  const nextBtn = document.createElement("button");
  nextBtn.type = "button";
  nextBtn.className = "openloom-fileviewer-epub-btn";
  nextBtn.textContent = "下一章";

  const counter = document.createElement("span");
  counter.className = "openloom-fileviewer-epub-counter";

  toolbar.appendChild(bookTitle);
  toolbar.appendChild(select);
  toolbar.appendChild(prevBtn);
  toolbar.appendChild(nextBtn);
  toolbar.appendChild(counter);

  const viewer = document.createElement("div");
  viewer.className = "openloom-fileviewer-epub-viewer";

  const page = document.createElement("div");
  page.className = "openloom-fileviewer-epub-page";

  const chapterTitleEl = document.createElement("div");
  chapterTitleEl.className = "openloom-fileviewer-epub-chapter-title";

  const content = document.createElement("div");
  content.className = "openloom-fileviewer-epub-content";

  page.appendChild(chapterTitleEl);
  page.appendChild(content);
  viewer.appendChild(page);
  root.appendChild(toolbar);
  root.appendChild(viewer);
  host.container.appendChild(root);

  /**
   * 按纯数据节点树重建 DOM：白名单标签 createElement + textContent/createTextNode 写入文本，
   * 不使用 innerHTML；外部链接渲染为可点击 a（点击弹确认框），内部/未知链接渲染为不可点击 span 文本，
   * 图片节点收集后异步设置 src。
   */
  function buildNode(node: EpubNode, pending: PendingImage[]): Node | null {
    if (!node) return null;
    if (node.type === "text") return document.createTextNode(node.text);
    if (node.type === "image") {
      const imgNode = node as EpubImageNode;
      const alt = imgNode.alt || "";
      const res = imgNode.resourceId ? resources[imgNode.resourceId] : undefined;
      if (!res || (!res.data && !(res.lazy && typeof host.assets.load === "function"))) {
        const placeholder = document.createElement("span");
        placeholder.className = "openloom-fileviewer-epub-image-placeholder";
        placeholder.textContent = alt || "[图片]";
        return placeholder;
      }
      const img = document.createElement("img");
      img.className = "openloom-fileviewer-epub-image";
      img.alt = alt;
      img.onerror = () => {
        /* 图片加载失败忽略 */
      };
      if (res.data) pending.push({ img, data: res.data, mime: res.mime });
      else pending.push({ img, mime: res.mime, lazy: res.lazy, resource: res });
      return img;
    }
    if (node.type === "element") {
      const tag = typeof node.tag === "string" ? node.tag.toLowerCase() : "";
      const hrefRaw = tag === "a" && node.attrs && node.attrs.href ? String(node.attrs.href).trim() : "";
      const externalUrl = tag === "a" ? safeExternalUrl(hrefRaw) : null;
      let el: HTMLElement;
      if (tag === "a") {
        if (externalUrl) {
          const a = document.createElement("a");
          a.className = "openloom-fileviewer-epub-link openloom-fileviewer-epub-link-external";
          a.setAttribute("href", externalUrl);
          a.setAttribute("rel", "noopener noreferrer");
          a.addEventListener("click", e => {
            e.preventDefault();
            e.stopPropagation();
            openExternalLinkConfirm({ url: externalUrl });
          });
          el = a;
        } else {
          el = document.createElement("span");
          el.className = "openloom-fileviewer-epub-link";
        }
      } else if (ALLOWED_TAGS[tag]) {
        el = document.createElement(tag);
      } else {
        // 非白名单标签（防御）：用 span 兜底，仅渲染其子节点
        el = document.createElement("span");
      }
      const children = Array.isArray(node.children) ? node.children : [];
      for (let i = 0; i < children.length; i++) {
        const childEl = buildNode(children[i], pending);
        if (childEl) el.appendChild(childEl);
      }
      if (tag === "a" && !el.textContent && hrefRaw) {
        el.textContent = hrefRaw;
      }
      if (tag === "table" && el.tagName === "TABLE") {
        const wrap = document.createElement("div");
        wrap.className = "openloom-fileviewer-epub-table-wrap";
        wrap.appendChild(el);
        return wrap;
      }
      return el;
    }
    return null;
  }

  function setImageSrc(item: PendingImage, data: Uint8Array, mime: string): void {
    let url: string | null = null;
    try {
      url = host.assets.resolve(data, mime);
    } catch {
      url = null;
    }
    if (typeof url === "string" && url) item.img.src = url;
  }

  function flushImages(list: PendingImage[], token: number): void {
    if (destroyed || token !== renderToken) return;
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (item.data) {
        setImageSrc(item, item.data, item.mime);
        continue;
      }
      if (!item.lazy || typeof host.assets.load !== "function") continue;
      const lazyRef = item.lazy;
      const resource = item.resource;
      host.assets
        .load(lazyRef)
        .then(bytes => {
          if (destroyed || token !== renderToken) return;
          if (resource) resource.data = bytes;
          setImageSrc(item, bytes, item.mime || lazyRef.mime || "");
        })
        .catch(() => {
          /* 延迟资产读取失败：忽略该图片 */
        });
    }
  }

  function clearContent(): void {
    while (content.firstChild) content.removeChild(content.firstChild);
    while (chapterTitleEl.firstChild) chapterTitleEl.removeChild(chapterTitleEl.firstChild);
  }

  function renderChapter(index: number): void {
    if (destroyed) return;
    renderToken++;
    const token = renderToken;
    clearContent();
    const total = chapters.length;
    if (total === 0) {
      current = 0;
      chapterTitleEl.style.display = "none";
      const empty = document.createElement("div");
      empty.className = "openloom-fileviewer-epub-empty";
      empty.textContent = "这本电子书没有可显示的章节";
      content.appendChild(empty);
      counter.textContent = "0 / 0";
      select.disabled = true;
      prevBtn.disabled = true;
      nextBtn.disabled = true;
      viewer.scrollTop = 0;
      return;
    }
    let idx = Math.floor(index);
    if (!isFinite(idx) || idx < 0) idx = 0;
    if (idx >= total) idx = total - 1;
    current = idx;
    const chapter = chapters[idx] || { id: "", title: "", nodes: [] };
    chapterTitleEl.style.display = "";
    chapterTitleEl.textContent = chapter.title || `第 ${idx + 1} 章`;
    const nodes = Array.isArray(chapter.nodes) ? chapter.nodes : [];
    const pending: PendingImage[] = [];
    for (let i = 0; i < nodes.length; i++) {
      const built = buildNode(nodes[i], pending);
      if (built) content.appendChild(built);
    }
    if (content.childNodes.length === 0) {
      const empty = document.createElement("div");
      empty.className = "openloom-fileviewer-epub-empty";
      empty.textContent = "本章暂无内容";
      content.appendChild(empty);
    }
    select.disabled = false;
    select.value = String(idx);
    prevBtn.disabled = idx <= 0;
    nextBtn.disabled = idx >= total - 1;
    counter.textContent = `${idx + 1} / ${total}`;
    if (viewer.scrollTop !== 0) viewer.scrollTop = 0;
    if (pending.length > 0) {
      const list = pending;
      Promise.resolve().then(() => {
        flushImages(list, token);
      });
    }
  }

  const onPrev = (): void => {
    if (destroyed) return;
    renderChapter(current - 1);
  };
  const onNext = (): void => {
    if (destroyed) return;
    renderChapter(current + 1);
  };
  const onSelect = (): void => {
    if (destroyed) return;
    const v = parseInt(select.value, 10);
    if (!isNaN(v)) renderChapter(v);
  };
  prevBtn.addEventListener("click", onPrev);
  nextBtn.addEventListener("click", onNext);
  select.addEventListener("change", onSelect);

  const onHostAbort = (): void => {
    destroyed = true;
  };
  if (host.signal.aborted) destroyed = true;
  else host.signal.addEventListener("abort", onHostAbort, { once: true });

  return {
    render(): void {
      if (destroyed) return;
      renderChapter(chapters.length > 0 ? current : 0);
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      host.signal.removeEventListener("abort", onHostAbort);
      prevBtn.removeEventListener("click", onPrev);
      nextBtn.removeEventListener("click", onNext);
      select.removeEventListener("change", onSelect);
      clearContent();
      while (toolbar.firstChild) toolbar.removeChild(toolbar.firstChild);
      if (root.parentNode) root.parentNode.removeChild(root);
    }
  };
}
