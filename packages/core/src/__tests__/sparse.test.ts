// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { buildZip } from "../../../../test-utils/zip-builder";
import {
  BlobRangeSource,
  DEFAULT_LIMITS,
  DEFAULT_RANGE_THRESHOLD_BYTES,
  OpenLoomFileViewer,
  RangeUnsupportedError,
  UrlRangeSource,
  ZipArchive,
  createAssetStore,
  createSparseAssetLoader,
  openSource,
  parseContentRange,
  prepareSparseZip,
  probeUrlRange,
  readSparseIndex,
  shouldDeferZipEntry,
  type LazyAssetRef,
  type OpenLoomFileViewerPlugin,
  type RandomAccessSource
} from "../index";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

function memSource(bytes: Uint8Array): { source: RandomAccessSource; reads: Array<[number, number]> } {
  const reads: Array<[number, number]> = [];
  const source: RandomAccessSource = {
    size: bytes.byteLength,
    async read(offset: number, length: number) {
      reads.push([offset, length]);
      const start = Math.max(0, Math.min(bytes.byteLength, offset));
      const end = Math.max(start, Math.min(bytes.byteLength, start + length));
      return bytes.slice(start, end);
    }
  };
  return { source, reads };
}

describe("HTTP Range 工具", () => {
  it("parseContentRange 解析区间与通配总量，非法返回 null", () => {
    expect(parseContentRange("bytes 0-99/1000")).toEqual({ start: 0, end: 99, total: 1000 });
    expect(parseContentRange("bytes */1000")).toBeNull();
    expect(parseContentRange("bytes */0")).toBeNull();
    expect(parseContentRange("items 0-1/2")).toBeNull();
    expect(parseContentRange(null)).toBeNull();
  });

  it("probeUrlRange 探测 206 返回随机源与首段字节，并携带 Range / If-Range", async () => {
    const zip = buildZip({ "a.txt": "hello", "b.txt": "world".repeat(200) });
    const requests: Array<{ range: string | null; ifRange: string | null }> = [];
    vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const range = headers.get("range");
      requests.push({ range, ifRange: headers.get("if-range") });
      const m = /^bytes=(\d+)-(\d+)$/.exec(range ?? "");
      if (!m) return new Response("ignored", { status: 200 });
      const start = Number(m[1]);
      const end = Math.min(zip.byteLength - 1, Number(m[2]));
      const body = zip.slice(start, end + 1);
      return new Response(body, {
        status: 206,
        headers: {
          "Content-Range": `bytes ${start}-${end}/${zip.byteLength}`,
          ETag: '"v1"'
        }
      });
    });
    try {
      const probe = await probeUrlRange("https://example.com/files/big.zip?x=1", { maxBytes: 1e9 });
      expect(probe.size).toBe(zip.byteLength);
      expect(probe.name).toBe("big.zip");
      expect(probe.source).toBeTruthy();
      expect(probe.head).toEqual(zip.slice(0, Math.min(zip.byteLength, 64 * 1024)));
      expect(requests[0].range).toBe("bytes=0-65535");
      const part = await probe.source!.read(0, 4);
      expect(new TextDecoder().decode(part)).toBe("PK\u0003\u0004");
      expect(requests[1]).toEqual({ range: "bytes=0-3", ifRange: '"v1"' });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("服务端忽略 Range 返回 200 时探测降级为整包数据", async () => {
    const data = new TextEncoder().encode("not-a-zip");
    vi.stubGlobal("fetch", async () => new Response(data, { status: 200 }));
    try {
      const probe = await probeUrlRange("https://example.com/files/a.bin");
      expect(probe.source).toBeUndefined();
      expect(Array.from(new Uint8Array(probe.full!))).toEqual(Array.from(data));
      expect(probe.size).toBe(data.byteLength);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("UrlRangeSource 遇 200 抛 RangeUnsupportedError，遇 206 总量变化抛 CORRUPT", async () => {
    vi.stubGlobal("fetch", async () => new Response("whole", { status: 200 }));
    try {
      const source = new UrlRangeSource("https://example.com/a.zip", 100);
      await expect(source.read(0, 10)).rejects.toBeInstanceOf(RangeUnsupportedError);
    } finally {
      vi.unstubAllGlobals();
    }
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(new Uint8Array(10), {
          status: 206,
          headers: { "Content-Range": "bytes 0-9/200" }
        })
    );
    try {
      const source = new UrlRangeSource("https://example.com/a.zip", 100);
      await expect(source.read(0, 10)).rejects.toMatchObject({ code: "CORRUPT" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("openSource 对超过阈值的 Blob 返回随机源，小文件或禁用阈值时返回整包", async () => {
    const bytes = new Uint8Array(2000).fill(7);
    const blob = new Blob([bytes]);
    const ranged = await openSource(blob, { rangeThresholdBytes: 100 });
    expect(ranged.range).toBeInstanceOf(BlobRangeSource);
    expect(ranged.buf).toBeUndefined();
    expect(ranged.size).toBe(2000);
    expect(await ranged.range!.read(10, 5)).toEqual(new Uint8Array(5).fill(7));

    const full = await openSource(blob, { rangeThresholdBytes: DEFAULT_RANGE_THRESHOLD_BYTES });
    expect(full.buf?.byteLength).toBe(2000);
    expect(full.range).toBeUndefined();

    const disabled = await openSource(blob, { rangeThresholdBytes: 0 });
    expect(disabled.buf?.byteLength).toBe(2000);
  });
});

describe("稀疏 ZIP 索引与按需读取", () => {
  it("shouldDeferZipEntry 延迟媒体与媒体目录资源，不延迟元数据文本", () => {
    const entry = (name: string, size = 100) => ({ name, method: 8, compressedSize: size, size, localHeaderOffset: 0 });
    expect(shouldDeferZipEntry(entry("ppt/media/image1.png"))).toBe(true);
    expect(shouldDeferZipEntry(entry("word/media/image1.emf"))).toBe(true);
    expect(shouldDeferZipEntry(entry("xl/embeddings/oleObject1.bin"))).toBe(true);
    expect(shouldDeferZipEntry(entry("blob.bin", 3 * 1024 * 1024))).toBe(true);
    expect(shouldDeferZipEntry(entry("word/document.xml", 3 * 1024 * 1024))).toBe(false);
    expect(shouldDeferZipEntry(entry("docProps/core.xml"))).toBe(false);
    expect(shouldDeferZipEntry(entry("mimetype", 20))).toBe(false);
    expect(shouldDeferZipEntry(entry("FixedDocumentSequence.fdseq", 3 * 1024 * 1024))).toBe(false);
  });

  it("readSparseIndex 只读尾部与中央目录，非 ZIP 返回 null", async () => {
    const zip = buildZip({ "meta.xml": "<x/>", "media/pic.png": PNG, "data.txt": "hello" });
    const { source, reads } = memSource(zip);
    const index = await readSparseIndex(source, zip.subarray(0, 64), DEFAULT_LIMITS);
    expect(index?.container).toBe("zip");
    expect(index?.entries.map(e => e.name).sort()).toEqual(["data.txt", "media/pic.png", "meta.xml"]);
    expect(reads.length).toBe(2);
    expect(reads.every(([off, len]) => off + len > zip.byteLength - 1024 || off + len > zip.byteLength - 22)).toBe(true);

    const plain = new Uint8Array(100).fill(1);
    expect(await readSparseIndex(memSource(plain).source, plain, DEFAULT_LIMITS)).toBeNull();
  });

  it("prepareSparseZip（meta）预取元数据、延迟媒体并嗅探 MIME；ZipArchive 延迟条目 read 报错、readAsset 返回引用", async () => {
    const zip = buildZip({
      "meta.xml": "<x/>",
      "media/pic.png": PNG,
      "data.txt": "hello"
    });
    const { source } = memSource(zip);
    const index = await readSparseIndex(source, zip.subarray(0, 64), DEFAULT_LIMITS);
    const sparse = await prepareSparseZip(source, index!.entries, DEFAULT_LIMITS, { mode: "meta" });
    expect(new TextDecoder().decode(sparse.loaded["meta.xml"])).toBe("<x/>");
    expect(new TextDecoder().decode(sparse.loaded["data.txt"])).toBe("hello");
    expect(sparse.deferred?.["media/pic.png"]).toBe("image/png");

    const archive = new ZipArchive(null, DEFAULT_LIMITS, sparse);
    expect(archive.isDeferred("media/pic.png")).toBe(true);
    expect(archive.isDeferred("meta.xml")).toBe(false);
    expect(archive.text("meta.xml")).toBe("<x/>");
    expect(() => archive.read("media/pic.png")).toThrowError(/延迟/);
    expect(archive.readAsset("media/pic.png")).toEqual({
      lazy: { lazy: true, container: "zip", entry: "media/pic.png", mime: "image/png" }
    });
    expect("data" in archive.readAsset("meta.xml")).toBe(true);

    // 经稀疏资产加载器按需读取并解压媒体条目
    const load = createSparseAssetLoader(source, sparse, DEFAULT_LIMITS);
    const loaded = await load({ lazy: true, container: "zip", entry: "media/pic.png" });
    expect(Array.from(loaded)).toEqual(Array.from(PNG));
    const ref: LazyAssetRef = { lazy: true, container: "zip", entry: "media/pic.png" };
    expect(await load(ref)).toBe(loaded);

    // 资产存储层：缓存并暴露 load
    const store = createAssetStore({ load });
    expect(store.load).toBeTruthy();
    expect(Array.from(await store.load!(ref))).toEqual(Array.from(PNG));
    store.revokeAll();
  });

  it("prepareSparseZip 合并相邻元数据的 Range 请求，图片按扩展名推断 MIME 不再逐条发起嗅探请求", async () => {
    const files: Record<string, string | Uint8Array> = {
      "ppt/media/a.png": PNG,
      "ppt/media/b.jpg": Uint8Array.from([0xff, 0xd8, 0xff, 1, 2, 3]),
      "ppt/media/c.wdp": Uint8Array.from([0, 1, 2, 3]),
      "ppt/media/movie.mp4": Uint8Array.from([0, 0, 0, 1]),
      "ppt/media/sound.mp3": Uint8Array.from([0, 0, 0, 2])
    };
    for (let i = 0; i < 12; i++) files[`ppt/slides/slide${i + 1}.xml`] = `<sld id="${i}"/>`;
    const zip = buildZip(files);
    const { source, reads } = memSource(zip);
    const index = await readSparseIndex(source, zip.subarray(0, 64), DEFAULT_LIMITS);
    reads.length = 0;
    const sparse = await prepareSparseZip(source, index!.entries, DEFAULT_LIMITS, { mode: "meta" });
    expect(new TextDecoder().decode(sparse.loaded["ppt/slides/slide1.xml"])).toBe('<sld id="0"/>');
    expect(sparse.deferred?.["ppt/media/a.png"]).toBe("image/png");
    expect(sparse.deferred?.["ppt/media/b.jpg"]).toBe("image/jpeg");
    expect(sparse.deferred?.["ppt/media/c.wdp"]).toBe("");
    expect(sparse.deferred?.["ppt/media/movie.mp4"]).toBe("video/mp4");
    expect(sparse.deferred?.["ppt/media/sound.mp3"]).toBe("audio/mpeg");
    expect(reads).toHaveLength(1);
  });

  it("prepareSparseZip（indexOnly）不预取任何条目，供压缩包浏览器按需解压", async () => {
    const zip = buildZip({ "a.txt": "hello", "dir/b.png": PNG });
    const { source } = memSource(zip);
    const index = await readSparseIndex(source, zip.subarray(0, 64), DEFAULT_LIMITS);
    const sparse = await prepareSparseZip(source, index!.entries, DEFAULT_LIMITS, { mode: "indexOnly" });
    expect(Object.keys(sparse.loaded)).toHaveLength(0);
    expect(sparse.deferred).toEqual({ "a.txt": "", "dir/b.png": "" });
    const load = createSparseAssetLoader(source, sparse, DEFAULT_LIMITS);
    expect(new TextDecoder().decode(await load({ lazy: true, container: "zip", entry: "a.txt" }))).toBe("hello");
  });
});

describe("OpenLoomFileViewer 稀疏模式集成", () => {
  interface SparseDemoDoc {
    format: string;
    meta: string;
    lazy?: LazyAssetRef;
    data?: Uint8Array;
    fullLength: number;
  }

  function createSparsePlugin(declareSparse = true): OpenLoomFileViewerPlugin<SparseDemoDoc> {
    return {
      name: "sparse-demo",
      formats: ["sdemo"],
      ...(declareSparse ? { sparseContainers: ["zip"] as const } : {}),
      detect(buf, hint) {
        if (hint.entries) return hint.container === "zip" && hint.entries.includes("meta.xml") ? 100 : 0;
        if (hint.ext === "sdemo") return 100;
        return buf.byteLength >= 4 ? 0 : 0;
      },
      parse(buf, ctx) {
        const zip = ctx.zip ?? new ZipArchive(buf);
        const meta = zip.text("meta.xml");
        const asset = zip.readAsset("media/pic.png");
        if ("lazy" in asset) return { format: "sdemo", meta, lazy: asset.lazy, fullLength: buf.byteLength };
        return { format: "sdemo", meta, data: asset.data, fullLength: buf.byteLength };
      },
      createRenderer(doc, host) {
        return {
          async render() {
            const metaEl = document.createElement("div");
            metaEl.className = "sparse-meta";
            metaEl.textContent = doc.meta;
            const sourceEl = document.createElement("div");
            sourceEl.className = "sparse-source";
            sourceEl.textContent = host.source ? "source" : "no-source";
            host.container.appendChild(metaEl);
            host.container.appendChild(sourceEl);
            if (doc.lazy && host.assets.load) {
              const bytes = await host.assets.load(doc.lazy);
              const loadedEl = document.createElement("div");
              loadedEl.className = "sparse-loaded";
              loadedEl.textContent = `${bytes.byteLength}:${bytes[0]}`;
              host.container.appendChild(loadedEl);
            } else if (doc.data) {
              const el = document.createElement("div");
              el.className = "sparse-data";
              el.textContent = `${doc.data.byteLength}:${doc.data[0]}`;
              host.container.appendChild(el);
            }
          }
        };
      }
    };
  }

  function setup(plugin: OpenLoomFileViewerPlugin<SparseDemoDoc>, rangeThresholdBytes: number) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const viewer = new OpenLoomFileViewer({ container, plugins: [plugin], useWorker: false, rangeThresholdBytes });
    return { container, viewer };
  }

  const zipBytes = buildZip({ "meta.xml": "<root/>", "media/pic.png": PNG });

  it("超过阈值时经稀疏 ZIP 解析：parse 收到空 buf + ctx.zip，渲染期按需加载延迟资产", async () => {
    const { container, viewer } = setup(createSparsePlugin(), 1);
    try {
      const blob = new Blob([zipBytes.slice()]);
      await viewer.open(blob, { name: "big.sdemo" });
      expect(container.querySelector(".sparse-meta")?.textContent).toBe("<root/>");
      expect(container.querySelector(".sparse-source")?.textContent).toBe("no-source");
      expect(container.querySelector(".sparse-loaded")?.textContent).toBe(`${PNG.byteLength}:${PNG[0]}`);
      expect(container.querySelector(".sparse-data")).toBeNull();
    } finally {
      viewer.destroy();
      container.remove();
    }
  });

  it("稀疏模式把 entries/container 提示传给 detect，压缩包插件不抢占专用格式插件", async () => {
    const archiveLike: OpenLoomFileViewerPlugin = {
      name: "archive-like",
      formats: ["zip"],
      detect(_buf, hint) {
        return hint.entries ? 0 : 90;
      },
      parse() {
        throw new Error("不应由压缩包插件解析");
      },
      createRenderer() {
        return { render() {} };
      }
    };
    const specific: OpenLoomFileViewerPlugin<SparseDemoDoc> = {
      ...createSparsePlugin(),
      name: "sparse-specific",
      detect(_buf, hint) {
        return hint.entries && hint.container === "zip" && hint.entries.includes("meta.xml") ? 100 : 0;
      }
    };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const viewer = new OpenLoomFileViewer({
      container,
      plugins: [archiveLike, specific],
      useWorker: false,
      rangeThresholdBytes: 1
    });
    try {
      await viewer.open(new Blob([zipBytes.slice()]), { name: "big.sdemo" });
      expect(container.querySelector(".sparse-meta")?.textContent).toBe("<root/>");
      expect(container.querySelector(".sparse-loaded")?.textContent).toBe(`${PNG.byteLength}:${PNG[0]}`);
    } finally {
      viewer.destroy();
      container.remove();
    }
  });

  it("低于阈值时走整包:parse 收到完整字节，host.source 可用且 readAsset 直接返回数据", async () => {
    const { container, viewer } = setup(createSparsePlugin(), DEFAULT_RANGE_THRESHOLD_BYTES);
    try {
      const blob = new Blob([zipBytes.slice()]);
      await viewer.open(blob, { name: "small.sdemo" });
      expect(container.querySelector(".sparse-meta")?.textContent).toBe("<root/>");
      expect(container.querySelector(".sparse-source")?.textContent).toBe("source");
      expect(container.querySelector(".sparse-data")?.textContent).toBe(`${PNG.byteLength}:${PNG[0]}`);
      expect(container.querySelector(".sparse-loaded")).toBeNull();
    } finally {
      viewer.destroy();
      container.remove();
    }
  });

  it("插件未声明 sparseContainers 时大文件自动降级整包读取", async () => {
    const { container, viewer } = setup(createSparsePlugin(false), 1);
    try {
      const blob = new Blob([zipBytes.slice()]);
      await viewer.open(blob, { name: "big.sdemo" });
      expect(container.querySelector(".sparse-meta")?.textContent).toBe("<root/>");
      expect(container.querySelector(".sparse-source")?.textContent).toBe("source");
      expect(container.querySelector(".sparse-data")?.textContent).toBe(`${PNG.byteLength}:${PNG[0]}`);
    } finally {
      viewer.destroy();
      container.remove();
    }
  });
});
