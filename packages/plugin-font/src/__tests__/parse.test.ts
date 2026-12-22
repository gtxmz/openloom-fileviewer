import { describe, expect, it } from "vitest";
import { zlibSync } from "fflate";
import { OpenLoomFileViewerError, resolveLimits, type ParseContext } from "@open-loom.com/fileviewer-core";
import { PLUGIN_FORMATS, detectFont, parseFont } from "../parse";

function toBuf(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function makeCtx(format?: string, warnings: string[] = [], aborted = false): ParseContext {
  return {
    format,
    limits: resolveLimits(),
    warn: code => {
      warnings.push(code);
    },
    progress: () => {},
    isAborted: () => aborted,
    throwIfAborted: () => {
      if (aborted) throw new OpenLoomFileViewerError("ABORTED", "已取消");
    }
  };
}

function writeU16(arr: Uint8Array, off: number, v: number): void {
  arr[off] = (v >> 8) & 0xff;
  arr[off + 1] = v & 0xff;
}

function writeI16(arr: Uint8Array, off: number, v: number): void {
  writeU16(arr, off, v & 0xffff);
}

function writeU32(arr: Uint8Array, off: number, v: number): void {
  arr[off] = (v >>> 24) & 0xff;
  arr[off + 1] = (v >>> 16) & 0xff;
  arr[off + 2] = (v >>> 8) & 0xff;
  arr[off + 3] = v & 0xff;
}

function utf16be(s: string): Uint8Array {
  const out = new Uint8Array(s.length * 2);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    out[i * 2] = (c >> 8) & 0xff;
    out[i * 2 + 1] = c & 0xff;
  }
  return out;
}

function buildHead(unitsPerEm = 1000): Uint8Array {
  const t = new Uint8Array(54);
  writeU32(t, 0, 0x00010000);
  writeU32(t, 4, 0x00010000); // fontRevision 1.0
  writeU32(t, 12, 0x5f0f3cf5); // magicNumber
  writeU16(t, 18, unitsPerEm);
  writeI16(t, 36, 0); // xMin
  writeI16(t, 38, -200); // yMin
  writeI16(t, 40, 1000); // xMax
  writeI16(t, 42, 900); // yMax
  return t;
}

function buildMaxp(numGlyphs = 5): Uint8Array {
  const t = new Uint8Array(6);
  writeU32(t, 0, 0x00010000);
  writeU16(t, 4, numGlyphs);
  return t;
}

function buildNameTable(entries: { nameID: number; text: string }[]): Uint8Array {
  const records = entries.map(e => ({ nameID: e.nameID, bytes: utf16be(e.text) }));
  const headerLen = 6 + records.length * 12;
  let strLen = 0;
  for (const r of records) strLen += r.bytes.length;
  const t = new Uint8Array(headerLen + strLen);
  writeU16(t, 0, 0);
  writeU16(t, 2, records.length);
  writeU16(t, 4, headerLen);
  let strOff = 0;
  records.forEach((r, i) => {
    const rec = 6 + i * 12;
    writeU16(t, rec, 3); // platformID: Windows
    writeU16(t, rec + 2, 1); // encodingID: Unicode BMP
    writeU16(t, rec + 4, 0x409); // languageID: English (US)
    writeU16(t, rec + 6, r.nameID);
    writeU16(t, rec + 8, r.bytes.length);
    writeU16(t, rec + 10, strOff);
    t.set(r.bytes, headerLen + strOff);
    strOff += r.bytes.length;
  });
  return t;
}

function buildOs2(weightClass = 700): Uint8Array {
  const t = new Uint8Array(78);
  writeU16(t, 0, 4);
  writeU16(t, 4, weightClass);
  writeI16(t, 68, 800);
  writeI16(t, 70, -200);
  return t;
}

interface Seg4 {
  start: number;
  end: number;
  delta?: number;
  /** 存在时通过 idRangeOffset 查 glyphIdArray */
  glyphs?: number[];
}

function buildCmapFormat4(segments: Seg4[]): Uint8Array {
  const segCount = segments.length;
  let glyphTotal = 0;
  for (const s of segments) if (s.glyphs) glyphTotal += s.glyphs.length * 2;
  const subLen = 16 + segCount * 8 + glyphTotal;
  const sub = new Uint8Array(subLen);
  writeU16(sub, 0, 4);
  writeU16(sub, 2, subLen);
  writeU16(sub, 4, 0);
  writeU16(sub, 6, segCount * 2);
  const endArr = 14;
  const startArr = endArr + segCount * 2 + 2;
  const deltaArr = startArr + segCount * 2;
  const rangeArr = deltaArr + segCount * 2;
  const glyphArrStart = rangeArr + segCount * 2;
  let glyphCursor = glyphArrStart;
  segments.forEach((s, i) => {
    writeU16(sub, endArr + i * 2, s.end);
    writeU16(sub, startArr + i * 2, s.start);
    if (s.glyphs) {
      writeU16(sub, deltaArr + i * 2, 0);
      const rangeOffset = glyphCursor - (rangeArr + i * 2);
      writeU16(sub, rangeArr + i * 2, rangeOffset);
      s.glyphs.forEach((g, k) => writeU16(sub, glyphCursor + k * 2, g));
      glyphCursor += s.glyphs.length * 2;
    } else {
      writeU16(sub, deltaArr + i * 2, ((s.delta ?? 0) & 0xffff) >>> 0);
      writeU16(sub, rangeArr + i * 2, 0);
    }
  });
  const table = new Uint8Array(4 + 8 + subLen);
  writeU16(table, 0, 0);
  writeU16(table, 2, 1);
  writeU16(table, 4, 3); // platform 3
  writeU16(table, 6, 1); // encoding 1 (BMP)
  writeU32(table, 8, 12);
  table.set(sub, 12);
  return table;
}

function buildCmapFormat12(groups: { start: number; end: number; startGid: number }[]): Uint8Array {
  const subLen = 16 + groups.length * 12;
  const sub = new Uint8Array(subLen);
  writeU16(sub, 0, 12);
  writeU16(sub, 2, 0);
  writeU32(sub, 4, subLen);
  writeU32(sub, 8, 0);
  writeU32(sub, 12, groups.length);
  groups.forEach((g, i) => {
    const rec = 16 + i * 12;
    writeU32(sub, rec, g.start);
    writeU32(sub, rec + 4, g.end);
    writeU32(sub, rec + 8, g.startGid);
  });
  const table = new Uint8Array(4 + 8 + subLen);
  writeU16(table, 0, 0);
  writeU16(table, 2, 1);
  writeU16(table, 4, 3); // platform 3
  writeU16(table, 6, 10); // encoding 10 (full Unicode)
  writeU32(table, 8, 12);
  table.set(sub, 12);
  return table;
}

function buildSfnt(tables: Record<string, Uint8Array>, version = 0x00010000): Uint8Array {
  const tags = Object.keys(tables).sort();
  const numTables = tags.length;
  const headerSize = 12 + numTables * 16;
  let offset = headerSize;
  const records: { tag: string; offset: number; length: number; bytes: Uint8Array }[] = [];
  for (const tag of tags) {
    const bytes = tables[tag];
    records.push({ tag, offset, length: bytes.length, bytes });
    offset += bytes.length;
    offset = (offset + 3) & ~3;
  }
  const out = new Uint8Array(offset);
  writeU32(out, 0, version);
  writeU16(out, 4, numTables);
  records.forEach((r, i) => {
    const rec = 12 + i * 16;
    for (let k = 0; k < 4; k++) out[rec + k] = r.tag.charCodeAt(k);
    writeU32(out, rec + 4, 0);
    writeU32(out, rec + 8, r.offset);
    writeU32(out, rec + 12, r.length);
    out.set(r.bytes, r.offset);
  });
  return out;
}

function buildWoff(tables: Record<string, Uint8Array>, flavor = 0x00010000): Uint8Array {
  const tags = Object.keys(tables).sort();
  const numTables = tags.length;
  let offset = 44 + numTables * 20;
  const records = tags.map(tag => {
    const orig = tables[tag];
    const compressed = zlibSync(orig);
    const useCompressed = compressed.length < orig.length;
    const stored = useCompressed ? compressed : orig;
    const rec = { tag, offset, stored, compLength: stored.length, origLength: orig.length };
    offset += stored.length;
    offset = (offset + 3) & ~3;
    return rec;
  });
  const out = new Uint8Array(offset);
  out[0] = 0x77; // w
  out[1] = 0x4f; // O
  out[2] = 0x46; // F
  out[3] = 0x46; // F
  writeU32(out, 4, flavor);
  writeU32(out, 8, offset);
  writeU16(out, 12, numTables);
  writeU16(out, 14, 0);
  writeU32(out, 16, 0);
  records.forEach((r, i) => {
    const rec = 44 + i * 20;
    for (let k = 0; k < 4; k++) out[rec + k] = r.tag.charCodeAt(k);
    writeU32(out, rec + 4, r.offset);
    writeU32(out, rec + 8, r.compLength);
    writeU32(out, rec + 12, r.origLength);
    writeU32(out, rec + 16, 0);
    out.set(r.stored, r.offset);
  });
  return out;
}

function defaultTables(): Record<string, Uint8Array> {
  return {
    head: buildHead(1000),
    maxp: buildMaxp(5),
    name: buildNameTable([
      { nameID: 0, text: "Copyright Test" },
      { nameID: 1, text: "TestFont" },
      { nameID: 2, text: "Regular" },
      { nameID: 4, text: "TestFont Regular" },
      { nameID: 5, text: "Version 1.0" },
      { nameID: 9, text: "Test Designer" },
      { nameID: 13, text: "Apache-2.0" }
    ]),
    "OS/2": buildOs2(700),
    cmap: buildCmapFormat4([
      { start: 0x41, end: 0x43, delta: (1 - 0x41) & 0xffff },
      { start: 0x4e2d, end: 0x4e2d, delta: (2 - 0x4e2d) & 0xffff },
      { start: 0x61, end: 0x63, glyphs: [4, 0, 5] },
      { start: 0xffff, end: 0xffff, delta: 1 }
    ])
  };
}

function expectCorrupt(fn: () => unknown): void {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(OpenLoomFileViewerError);
    expect((err as OpenLoomFileViewerError).code).toBe("CORRUPT");
    return;
  }
  throw new Error("预期抛出 CORRUPT 错误但未抛出");
}

describe("font 插件解析", () => {
  it("PLUGIN_FORMATS 覆盖全部字体扩展名", () => {
    expect(PLUGIN_FORMATS).toEqual(["ttf", "otf", "woff"]);
  });

  it("detect：魔数命中返回 100，扩展名兜底返回 1，无关输入返回 0", () => {
    const ttf = buildSfnt(defaultTables());
    expect(detectFont(toBuf(ttf))).toBe(100);
    expect(detectFont(toBuf(ttf), { ext: "ttf" })).toBe(100);
    expect(detectFont(toBuf(new Uint8Array([0x4f, 0x54, 0x54, 0x4f, 1, 2])))).toBe(100); // OTTO
    expect(detectFont(toBuf(new Uint8Array([0x77, 0x4f, 0x46, 0x46, 0, 0])))).toBe(100); // wOFF
    expect(detectFont(toBuf(new Uint8Array([0x74, 0x72, 0x75, 0x65, 0, 0])))).toBe(100); // true
    expect(detectFont(toBuf(new Uint8Array([0x74, 0x74, 0x63, 0x66, 0, 0])))).toBe(100); // ttcf

    const junk = toBuf(new Uint8Array([1, 2, 3, 4]));
    expect(detectFont(junk, { ext: "ttf" })).toBe(1);
    expect(detectFont(junk, { ext: "OTF" })).toBe(1);
    expect(detectFont(junk, { ext: "woff" })).toBe(1);
    expect(detectFont(junk, { ext: "bin" })).toBe(0);
    expect(detectFont(junk)).toBe(0);
    expect(detectFont(new ArrayBuffer(0), { ext: "ttf" })).toBe(1);
    expect(detectFont(new ArrayBuffer(0))).toBe(0);
  });

  it("解析最小 TTF：元数据、字重、码点覆盖（含 idRangeOffset 与 glyph 0 过滤）", () => {
    const warnings: string[] = [];
    const ttf = buildSfnt(defaultTables());
    const doc = parseFont(toBuf(ttf), makeCtx(undefined, warnings));

    expect(doc.format).toBe("ttf");
    expect(doc.family).toBe("TestFont");
    expect(doc.subfamily).toBe("Regular");
    expect(doc.fullName).toBe("TestFont Regular");
    expect(doc.version).toBe("Version 1.0");
    expect(doc.copyright).toBe("Copyright Test");
    expect(doc.designer).toBe("Test Designer");
    expect(doc.license).toBe("Apache-2.0");
    expect(doc.weightClass).toBe(700);
    expect(doc.weightLabel).toBe("Bold");
    expect(doc.unitsPerEm).toBe(1000);
    expect(doc.numGlyphs).toBe(5);
    expect(doc.fontRevision).toBe("1");
    expect(doc.xMin).toBe(0);
    expect(doc.yMin).toBe(-200);
    expect(doc.xMax).toBe(1000);
    expect(doc.yMax).toBe(900);
    expect(doc.ascender).toBe(800);
    expect(doc.descender).toBe(-200);
    // 映射码点：0x41-0x43 通过 delta；0x4E2D 通过 delta；0x61/0x63 通过 glyphIdArray（0x62 glyph=0 不计）；
    // 哨兵段 0xFFFF 计算得 glyph=0 不计
    expect(doc.codepoints).toEqual([0x41, 0x42, 0x43, 0x61, 0x63, 0x4e2d]);
    expect(doc.codepointCount).toBe(6);
    expect(doc.truncated).toBe(false);
    expect(doc.hasCjk).toBe(true);
    expect(doc.data.length).toBe(ttf.length);
    expect(warnings).toEqual([]);
  });

  it("OTTO 版本识别为 otf 格式", () => {
    const tables = defaultTables();
    const otf = buildSfnt(tables, 0x4f54544f);
    const doc = parseFont(toBuf(otf), makeCtx("otf"));
    expect(doc.format).toBe("otf");
    expect(doc.family).toBe("TestFont");
  });

  it("缺失 name / cmap 表时告警但可正常解析", () => {
    const warnings: string[] = [];
    const tables: Record<string, Uint8Array> = { head: buildHead(2048), maxp: buildMaxp(3) };
    const doc = parseFont(toBuf(buildSfnt(tables)), makeCtx(undefined, warnings));
    expect(doc.unitsPerEm).toBe(2048);
    expect(doc.numGlyphs).toBe(3);
    expect(doc.family).toBe("");
    expect(doc.codepoints).toEqual([]);
    expect(doc.codepointCount).toBe(0);
    expect(doc.truncated).toBe(false);
    expect(doc.hasCjk).toBe(false);
    expect(warnings).toContain("font.name");
    expect(warnings).toContain("font.cmap");
  });

  it("解析 WOFF：zlib 压缩表按需解压", () => {
    const tables = defaultTables();
    const woff = buildWoff(tables);
    expect(String.fromCharCode(woff[0], woff[1], woff[2], woff[3])).toBe("wOFF");
    const doc = parseFont(toBuf(woff), makeCtx("woff"));
    expect(doc.format).toBe("woff");
    expect(doc.family).toBe("TestFont");
    expect(doc.subfamily).toBe("Regular");
    expect(doc.unitsPerEm).toBe(1000);
    expect(doc.numGlyphs).toBe(5);
    expect(doc.weightLabel).toBe("Bold");
    expect(doc.codepoints).toEqual([0x41, 0x42, 0x43, 0x61, 0x63, 0x4e2d]);
    expect(doc.codepointCount).toBe(6);
    expect(doc.hasCjk).toBe(true);
    expect(doc.data.length).toBe(woff.length);
  });

  it("cmap format 12：范围展开并识别 CJK", () => {
    const tables = defaultTables();
    tables.cmap = buildCmapFormat12([
      { start: 0x41, end: 0x43, startGid: 1 },
      { start: 0x4e00, end: 0x4e05, startGid: 10 }
    ]);
    const doc = parseFont(toBuf(buildSfnt(tables)), makeCtx());
    expect(doc.codepoints).toEqual([0x41, 0x42, 0x43, 0x4e00, 0x4e01, 0x4e02, 0x4e03, 0x4e04, 0x4e05]);
    expect(doc.codepointCount).toBe(9);
    expect(doc.truncated).toBe(false);
    expect(doc.hasCjk).toBe(true);
  });

  it("cmap format 12：超过 5000 个码点时截断并估算计数", () => {
    const tables = defaultTables();
    tables.cmap = buildCmapFormat12([{ start: 0x20, end: 0x20 + 6000 - 1, startGid: 1 }]);
    const doc = parseFont(toBuf(buildSfnt(tables)), makeCtx());
    expect(doc.codepoints.length).toBe(5000);
    expect(doc.codepoints[0]).toBe(0x20);
    expect(doc.codepoints[4999]).toBe(0x20 + 4999);
    expect(doc.truncated).toBe(true);
    expect(doc.codepointCount).toBe(6000);
  });

  it("损坏输入抛出 CORRUPT", () => {
    expectCorrupt(() => parseFont(toBuf(new Uint8Array([1, 2, 3, 4])), makeCtx("ttf")));
    expectCorrupt(() => parseFont(toBuf(new Uint8Array([0x77, 0x4f, 0x46, 0x46])), makeCtx("woff")));
    const tables = defaultTables();
    delete tables.head;
    expectCorrupt(() => parseFont(toBuf(buildSfnt(tables)), makeCtx()));
    const noMaxp = defaultTables();
    delete noMaxp.maxp;
    expectCorrupt(() => parseFont(toBuf(buildSfnt(noMaxp)), makeCtx()));
  });

  it("表格数据越界抛出 CORRUPT", () => {
    const ttf = buildSfnt(defaultTables());
    // 截断文件尾部，导致表数据越界
    const truncated = ttf.subarray(0, ttf.length - 40);
    expectCorrupt(() => parseFont(toBuf(truncated), makeCtx("ttf")));
  });

  it("响应取消信号", () => {
    const ttf = buildSfnt(defaultTables());
    try {
      parseFont(toBuf(ttf), makeCtx(undefined, [], true));
    } catch (err) {
      expect(err).toBeInstanceOf(OpenLoomFileViewerError);
      expect((err as OpenLoomFileViewerError).code).toBe("ABORTED");
      return;
    }
    throw new Error("预期抛出 ABORTED 错误但未抛出");
  });
});
