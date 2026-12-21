import { zipSync, strToU8 } from "fflate";

/** 测试辅助：用 fflate 构造 ZIP（用于合成 OOXML 样本） */
export function buildZip(files: Record<string, string | Uint8Array>): Uint8Array {
  const input: Record<string, Uint8Array> = {};
  for (const [name, content] of Object.entries(files)) {
    input[name] = typeof content === "string" ? strToU8(content) : content;
  }
  return zipSync(input);
}
