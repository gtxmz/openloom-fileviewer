import { describe, expect, it } from "vitest";
import { OpenLoomFileViewerError } from "@open-loom.com/fileviewer-core";
import {
  BCJ_FILTER_PPC,
  BCJ_FILTER_X86,
  SZ_WASM_ARG,
  SZ_WASM_DATA,
  SZ_WASM_OK,
  SZ_WASM_OUT_LIMIT,
  SZ_WASM_UNSUPPORTED,
  getSevenZipWasm,
  loadSevenZipWasm,
  sevenZipWasmError,
  type SevenZipWasm
} from "../sevenzip-wasm";

const LZMA_SRC =
  "N3ogTFpNQSByYXcgc3RyZWFtIHRlc3QhIDd6IExaTUEgcmF3IHN0cmVhbSB0ZXN0ISA3eiBMWk1BIHJhdyBzdHJlYW0gdGVzdCEgN3ogTFpNQSByYXcgc3RyZWFtIHRlc3QhIDd6IExaTUEgcmF3IHN0cmVhbSB0ZXN0ISA3eiBMWk1BIHJhdyBzdHJlYW0gdGVzdCEgN3ogTFpNQSByYXcgc3RyZWFtIHRlc3QhIDd6IExaTUEgcmF3IHN0cmVhbSB0ZXN0ISAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyAhIiMkJSYnKCkqKywtLi8wMTIzNDU2Nzg5Ojs8PT4/QUJDQUJDQUJDQUJDMDEyMzQ1Njc4OQ==";
const LZMA_PROPS = "XQAAEAA=";
const LZMA_STREAM =
  "ABuegATHyk1dWhV+E+f+fX5gLVsqOLUv64I/IcDJtFgOKI4hmhuwgbNOy3T+tBrhBfMyn2sHuy+ye8SHOUGoKPCANHvLNrg5U7fc3k+i/c4cPB1SU7m/xDozaAkVMff3eIzw///3fQAA";
const LZMA2_PROPS = "EA==";
const LZMA2_STREAM =
  "4AEdAGNdABuegATHyk1dWhV+E+f+fX5gLVsqOLUv64I/IcDJtFgOKI4hmhuwgbNOy3T+tBrhBfMyn2sHuy+ye8SHOUGoKPCANHvLNrg5U7fc3k+i/c4cPB1SU7m/xDozaAkVMff3ZmkJAAA=";

const PPMD_SRC =
  "UFBNZCB0ZXN0IHZlY3RvciBmb3Igc2V2ZW56aXAgd2FzbSBkZWNvZGVyLiBUaGUgcXVpY2sgYnJvd24gZm94IGp1bXBzIG92ZXIgdGhlIGxhenkgZG9nLiAwMTIzNDU2Nzg5IGFiY2RlZmdoaWprbG1ub3BxcnN0dXZ3eHl6IEFCQ0RFRkdISUpLTE1OT1BRUlNUVVZXWFlaLiBQUE1kIHRlc3QgdmVjdG9yIGZvciBzZXZlbnppcCB3YXNtIGRlY29kZXIuIFRoZSBxdWljayBicm93biBmb3gganVtcHMgb3ZlciB0aGUgbGF6eSBkb2cuIDAxMjM0NTY3ODkgYWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXogQUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVouIHJlcGVhdGVkIGNvbnRleHQgY29udGV4dCBjb250ZXh0IGNvbXByZXNzaW9uIHJhdGlvIHJhdGlvIHJhdGlvLiA=";
const PPMD_PROPS = "BgAAIAA=";
const PPMD_STREAM =
  "AFAB4vv1GAsclfJYh6x/EzHcf7V5j2xCd1Q7w7qW+4hwwGyNzHgjB9jnO4oNR1EMJVJfCJfHv2Gb2McgyMO91du5NJomPoT5rRke/YbS+tBz+a6pL7BIYT8CLZ342zHineZ77DN4pk6wCVmi5gJuvrOOgG0uhCGQTn/j+AW9LmHNfGFkLLbCC0RKv7TI3wAAAKUbH/fr1cb4BykPrPhmfTBZDuCSN2SOFrGsufJ9AA==";

const BCJ_X86_SRC = "VYvs6BAAAACDxATp8P///5CQ6AABAABqAOggAAAAw+kAAAAA6P3////M6IAAAADrEOg0EgAAkJDpgP7//zHAww==";
const BCJ_X86_ENC = "VYvs6BgAAACDxATpAAAAAJCQ6BcBAABqAOg+AAAAw+kkAAAA6CYAAADM6K8AAADrEOhqEgAAkJDpvf7//zHAww==";
const BCJ_PPC_SRC = "OGAAAUgAABF8CAKmSBI0JWAAAABOgAAg";
const BCJ_PPC_ENC = "OGAAAUgAABV8CAKmSBI0MWAAAABOgAAg";

const BCJ2_SRC = BCJ_X86_SRC;
const BCJ2_MAIN = "VYvs6IPEBOmQkOhqAOjD6ejM6OsQ6JCQ6THAww==";
const BCJ2_CALL = "AAAAGAAAARcAAAA+AAAAJgAAAK8AABJq";
const BCJ2_JUMP = "AAAAAAAAACT///69";
const BCJ2_RC = "AP9vfAgA";

function bytes(base64: string): Uint8Array {
  return new Uint8Array(Buffer.from(base64, "base64"));
}

function expectBytes(actual: Uint8Array, expected: Uint8Array): void {
  expect(actual.byteLength).toBe(expected.byteLength);
  expect(Buffer.from(actual).equals(Buffer.from(expected))).toBe(true);
}

function decodeRaw(
  w: SevenZipWasm,
  decode: (
    propsPtr: number,
    propsLen: number,
    inPtr: number,
    inLen: number,
    outPtr: number,
    outCap: number
  ) => { status: number; outLen: number },
  props: Uint8Array,
  input: Uint8Array,
  outCap: number
): { status: number; out: Uint8Array; outCap: number } {
  w.reset();
  const propsPtr = w.writeBytes(props);
  const inPtr = w.writeBytes(input);
  const outPtr = w.alloc(outCap);
  const result = decode(propsPtr, props.length, inPtr, input.length, outPtr, outCap);
  return { status: result.status, out: w.readBytes(outPtr, Math.min(result.outLen, outCap)), outCap };
}

describe("sevenzip-wasm 原语解码", () => {
  it("loadSevenZipWasm 与 getSevenZipWasm 返回同一单例", async () => {
    const loaded = await loadSevenZipWasm();
    expect(getSevenZipWasm()).toBe(loaded);
  });

  it("LZMA 完整解码", async () => {
    const w = await loadSevenZipWasm();
    const src = bytes(LZMA_SRC);
    const r = decodeRaw(w, (...a) => w.lzmaDecode(...a), bytes(LZMA_PROPS), bytes(LZMA_STREAM), src.length);
    expect([SZ_WASM_OK, SZ_WASM_OUT_LIMIT]).toContain(r.status);
    expectBytes(r.out, src);
  });

  it("LZMA2 完整解码", async () => {
    const w = await loadSevenZipWasm();
    const src = bytes(LZMA_SRC);
    const r = decodeRaw(w, (...a) => w.lzma2Decode(...a), bytes(LZMA2_PROPS), bytes(LZMA2_STREAM), src.length);
    expect([SZ_WASM_OK, SZ_WASM_OUT_LIMIT]).toContain(r.status);
    expectBytes(r.out, src);
  });

  it("PPMd 完整解码", async () => {
    const w = await loadSevenZipWasm();
    const src = bytes(PPMD_SRC);
    const r = decodeRaw(w, (...a) => w.ppmdDecode(...a), bytes(PPMD_PROPS), bytes(PPMD_STREAM), src.length);
    expect([SZ_WASM_OK, SZ_WASM_OUT_LIMIT]).toContain(r.status);
    expectBytes(r.out, src);
  });

  it("LZMA 输出 cap 截断返回 OUT_LIMIT 且前缀正确", async () => {
    const w = await loadSevenZipWasm();
    const src = bytes(LZMA_SRC);
    const r = decodeRaw(w, (...a) => w.lzmaDecode(...a), bytes(LZMA_PROPS), bytes(LZMA_STREAM), 100);
    expect(r.status).toBe(SZ_WASM_OUT_LIMIT);
    expectBytes(r.out, src.slice(0, 100));
  });

  it("LZMA2 输出 cap 截断返回 OUT_LIMIT 且前缀正确", async () => {
    const w = await loadSevenZipWasm();
    const src = bytes(LZMA_SRC);
    const r = decodeRaw(w, (...a) => w.lzma2Decode(...a), bytes(LZMA2_PROPS), bytes(LZMA2_STREAM), 100);
    expect(r.status).toBe(SZ_WASM_OUT_LIMIT);
    expectBytes(r.out, src.slice(0, 100));
  });

  it("PPMd 输出 cap 截断返回 OUT_LIMIT 且前缀正确", async () => {
    const w = await loadSevenZipWasm();
    const src = bytes(PPMD_SRC);
    const r = decodeRaw(w, (...a) => w.ppmdDecode(...a), bytes(PPMD_PROPS), bytes(PPMD_STREAM), 100);
    expect(r.status).toBe(SZ_WASM_OUT_LIMIT);
    expectBytes(r.out, src.slice(0, 100));
  });

  it("BCJ x86 解码还原原始数据", async () => {
    const w = await loadSevenZipWasm();
    w.reset();
    const enc = bytes(BCJ_X86_ENC);
    const ptr = w.writeBytes(enc);
    w.bcjFilter(BCJ_FILTER_X86, ptr, enc.length, 0);
    expectBytes(w.readBytes(ptr, enc.length), bytes(BCJ_X86_SRC));
  });

  it("BCJ PPC 解码还原原始数据", async () => {
    const w = await loadSevenZipWasm();
    w.reset();
    const enc = bytes(BCJ_PPC_ENC);
    const ptr = w.writeBytes(enc);
    w.bcjFilter(BCJ_FILTER_PPC, ptr, enc.length, 0);
    expectBytes(w.readBytes(ptr, enc.length), bytes(BCJ_PPC_SRC));
  });

  it("BCJ 未知 kind 与越界参数不崩溃且不修改数据", async () => {
    const w = await loadSevenZipWasm();
    w.reset();
    const enc = bytes(BCJ_X86_ENC);
    const ptr = w.writeBytes(enc);
    w.bcjFilter(99, ptr, enc.length, 0);
    expectBytes(w.readBytes(ptr, enc.length), enc);
    w.bcjFilter(BCJ_FILTER_X86, 0xfffffff0, 64, 0);
    w.bcjFilter(BCJ_FILTER_X86, ptr, 0, 0);
    expectBytes(w.readBytes(ptr, enc.length), enc);
  });

  it("BCJ2 合并四流还原原始数据", async () => {
    const w = await loadSevenZipWasm();
    w.reset();
    const main = bytes(BCJ2_MAIN);
    const call = bytes(BCJ2_CALL);
    const jump = bytes(BCJ2_JUMP);
    const rc = bytes(BCJ2_RC);
    const mainPtr = w.writeBytes(main);
    const callPtr = w.writeBytes(call);
    const jumpPtr = w.writeBytes(jump);
    const rcPtr = w.writeBytes(rc);
    const outPtr = w.alloc(64);
    const r = w.bcj2Merge(
      mainPtr,
      main.length,
      callPtr,
      call.length,
      jumpPtr,
      jump.length,
      rcPtr,
      rc.length,
      outPtr,
      64
    );
    expect([SZ_WASM_OK, SZ_WASM_OUT_LIMIT]).toContain(r.status);
    expectBytes(w.readBytes(outPtr, r.outLen), bytes(BCJ2_SRC));
  });

  it("BCJ2 输出 cap 截断返回 OUT_LIMIT 且前缀正确", async () => {
    const w = await loadSevenZipWasm();
    w.reset();
    const main = bytes(BCJ2_MAIN);
    const call = bytes(BCJ2_CALL);
    const jump = bytes(BCJ2_JUMP);
    const rc = bytes(BCJ2_RC);
    const mainPtr = w.writeBytes(main);
    const callPtr = w.writeBytes(call);
    const jumpPtr = w.writeBytes(jump);
    const rcPtr = w.writeBytes(rc);
    const outPtr = w.alloc(40);
    const r = w.bcj2Merge(
      mainPtr,
      main.length,
      callPtr,
      call.length,
      jumpPtr,
      jump.length,
      rcPtr,
      rc.length,
      outPtr,
      40
    );
    expect(r.status).toBe(SZ_WASM_OUT_LIMIT);
    expectBytes(w.readBytes(outPtr, r.outLen), bytes(BCJ2_SRC).slice(0, 40));
  });

  it("Delta 解码还原原始数据，非法 dist 不改动数据", async () => {
    const w = await loadSevenZipWasm();
    const src = new Uint8Array(128);
    for (let i = 0; i < src.length; i++) src[i] = (i * 7 + (i % 5) * 13 + 3) & 0xff;
    const dist = 5;
    const enc = new Uint8Array(src.length);
    for (let i = 0; i < src.length; i++) {
      enc[i] = (src[i] - (i >= dist ? src[i - dist] : 0)) & 0xff;
    }
    w.reset();
    const ptr = w.writeBytes(enc);
    w.deltaDecode(dist, ptr, enc.length);
    expectBytes(w.readBytes(ptr, enc.length), src);

    w.reset();
    const ptr2 = w.writeBytes(enc);
    w.deltaDecode(0, ptr2, enc.length);
    w.deltaDecode(257, ptr2, enc.length);
    expectBytes(w.readBytes(ptr2, enc.length), enc);
  });

  it("损坏输入返回错误码而不崩溃", async () => {
    const w = await loadSevenZipWasm();
    const src = bytes(LZMA_SRC);

    const lzmaTruncated = decodeRaw(
      w,
      (...a) => w.lzmaDecode(...a),
      bytes(LZMA_PROPS),
      bytes(LZMA_STREAM).slice(0, 10),
      src.length
    );
    expect(lzmaTruncated.status).toBe(SZ_WASM_DATA);

    const lzmaBadProps = decodeRaw(w, (...a) => w.lzmaDecode(...a), bytes(LZMA_PROPS).slice(0, 4), bytes(LZMA_STREAM), src.length);
    expect([SZ_WASM_DATA, SZ_WASM_UNSUPPORTED]).toContain(lzmaBadProps.status);

    const lzma2BadPropsLen = decodeRaw(w, (...a) => w.lzma2Decode(...a), new Uint8Array([16, 16]), bytes(LZMA2_STREAM), src.length);
    expect(lzma2BadPropsLen.status).toBe(SZ_WASM_DATA);

    const lzma2BadProps = decodeRaw(w, (...a) => w.lzma2Decode(...a), new Uint8Array([41]), bytes(LZMA2_STREAM), src.length);
    expect(lzma2BadProps.status).toBe(SZ_WASM_UNSUPPORTED);

    const lzma2Garbage = decodeRaw(w, (...a) => w.lzma2Decode(...a), bytes(LZMA2_PROPS), new Uint8Array([0xff, 0xff, 0xff, 0xff]), src.length);
    expect(lzma2Garbage.status).toBe(SZ_WASM_DATA);

    const ppmdEmpty = decodeRaw(w, (...a) => w.ppmdDecode(...a), bytes(PPMD_PROPS), new Uint8Array(0), 64);
    expect(ppmdEmpty.status).toBe(SZ_WASM_DATA);

    const ppmdBadPropsLen = decodeRaw(w, (...a) => w.ppmdDecode(...a), bytes(PPMD_PROPS).slice(0, 4), bytes(PPMD_STREAM), 64);
    expect(ppmdBadPropsLen.status).toBe(SZ_WASM_UNSUPPORTED);

    const ppmdBadOrder = decodeRaw(w, (...a) => w.ppmdDecode(...a), new Uint8Array([1, 0, 0, 32, 0]), bytes(PPMD_STREAM), 64);
    expect(ppmdBadOrder.status).toBe(SZ_WASM_UNSUPPORTED);

    const ppmdGarbage = decodeRaw(w, (...a) => w.ppmdDecode(...a), bytes(PPMD_PROPS), new Uint8Array([0xff, 0xff, 0xff, 0xff]), 64);
    expect([SZ_WASM_DATA, SZ_WASM_OK]).toContain(ppmdGarbage.status);

    w.reset();
    const bcj2Main = bytes(BCJ2_MAIN);
    const bcj2Call = bytes(BCJ2_CALL);
    const bcj2Jump = bytes(BCJ2_JUMP);
    const bcj2Rc = bytes(BCJ2_RC);
    const mainPtr = w.writeBytes(bcj2Main);
    const callPtr = w.writeBytes(bcj2Call);
    const jumpPtr = w.writeBytes(bcj2Jump);
    const rcPtr = w.writeBytes(bcj2Rc);
    const outPtr = w.alloc(64);
    const badCall = w.bcj2Merge(
      mainPtr,
      bcj2Main.length,
      callPtr,
      3,
      jumpPtr,
      bcj2Jump.length,
      rcPtr,
      bcj2Rc.length,
      outPtr,
      64
    );
    expect(badCall.status).toBe(SZ_WASM_DATA);
    const badRcPtr = w.writeBytes(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff, 0xff]));
    const badRc = w.bcj2Merge(
      mainPtr,
      bcj2Main.length,
      callPtr,
      bcj2Call.length,
      jumpPtr,
      bcj2Jump.length,
      badRcPtr,
      6,
      outPtr,
      64
    );
    expect(badRc.status).toBe(SZ_WASM_DATA);
  });

  it("越界指针参数返回 ARG 而不崩溃", async () => {
    const w = await loadSevenZipWasm();
    w.reset();
    const inPtr = w.writeBytes(new Uint8Array([1, 2, 3]));
    const outPtr = w.alloc(16);
    const r = w.lzmaDecode(0xfffffff0, 5, inPtr, 3, outPtr, 16);
    expect(r.status).toBe(SZ_WASM_ARG);
    const r2 = w.lzmaDecode(0, 5, inPtr, 3, outPtr, 16);
    expect(r2.status).toBe(SZ_WASM_ARG);
  });

  it("alloc 超限抛 LIMIT_EXCEEDED，reset 后地址复用且多次解码结果一致", async () => {
    const w = await loadSevenZipWasm();
    w.reset();
    const first = w.alloc(64);
    w.reset();
    const again = w.alloc(64);
    expect(again).toBe(first);

    const src = bytes(LZMA_SRC);
    for (let i = 0; i < 3; i++) {
      const r = decodeRaw(w, (...a) => w.lzmaDecode(...a), bytes(LZMA_PROPS), bytes(LZMA_STREAM), src.length);
      expectBytes(r.out, src);
    }

    expect(() => w.alloc(0x80000000)).toThrow(OpenLoomFileViewerError);
    try {
      w.alloc(0x80000000);
    } catch (err) {
      expect((err as OpenLoomFileViewerError).code).toBe("LIMIT_EXCEEDED");
    }
  });

  it("sevenZipWasmError 映射到插件错误码", () => {
    expect(sevenZipWasmError(SZ_WASM_DATA, "x").code).toBe("CORRUPT");
    expect(sevenZipWasmError(SZ_WASM_UNSUPPORTED, "x").code).toBe("UNSUPPORTED_FORMAT");
    expect(sevenZipWasmError(SZ_WASM_OUT_LIMIT, "x").code).toBe("LIMIT_EXCEEDED");
    expect(sevenZipWasmError(SZ_WASM_ARG, "x").code).toBe("LIMIT_EXCEEDED");
  });
});
