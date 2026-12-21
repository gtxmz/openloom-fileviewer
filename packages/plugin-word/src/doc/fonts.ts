/**
 * Word 97 字体表 SttbfFfn 解析：索引 → 字体名。
 * SttbfFfn 是非扩展 STTB：cData(2) + cbExtra(2, 恒 0) + cData 项
 * 每项 = cchData(1) + FFN（总长 cchData）。
 * FFN 布局：ffid(1) + wWeight(2) + chs(1) + ixchSzAlt(1) + panose(10) + fs(24)
 *           + xszFfn（UTF-16LE，NUL 结尾）+ 可选 xszAlt。
 */
import { u16, u8, utf16le } from "./bytes";

export interface DocFontInfo {
  /** 主字体名 */
  name: string;
  /** 别名（xszFfn 中 NUL 之后的备用名，可空） */
  altName?: string;
  weight: number;
  chs: number;
  /** ixchSzAlt：备用名在 xszFfn 中的字符偏移，0 表示无备用名 */
  charsetAlt: number;
}

export function parseSttbfFfn(data: Uint8Array): DocFontInfo[] {
  const out: DocFontInfo[] = [];
  if (data.length < 4) return out;
  const count = u16(data, 0);
  // cbExtra 恒为 0；若不为 0 说明布局异常，仍按 0 尝试
  let pos = 4;
  let guard = 0;
  while (out.length < count && pos < data.length && guard++ < 4096) {
    const cchData = u8(data, pos);
    if (cchData < 39) break;
    const recStart = pos + 1;
    const recEnd = Math.min(data.length, recStart + cchData);
    if (recEnd - recStart < 39) break;
    const weight = u16(data, recStart + 1);
    const chs = u8(data, recStart + 3);
    const ixchSzAlt = u8(data, recStart + 4);
    const nameChars = data.subarray(recStart + 39, recEnd);
    const raw = utf16le(nameChars);
    let name = "";
    let altName: string | undefined;
    const nul = raw.indexOf("\u0000");
    if (nul >= 0) {
      name = raw.slice(0, nul);
      const rest = raw.slice(nul + 1);
      if (ixchSzAlt > 0 && rest.length > 0) {
        const rnul = rest.indexOf("\u0000");
        altName = rnul >= 0 ? rest.slice(0, rnul) : rest;
      }
    } else {
      name = raw;
    }
    out.push({ name: name.trim(), altName, weight, chs, charsetAlt: ixchSzAlt });
    pos = recEnd;
  }
  return out;
}
