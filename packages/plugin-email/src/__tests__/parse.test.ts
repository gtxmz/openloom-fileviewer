import { describe, expect, it } from "vitest";
import { OpenLoomFileViewerError, resolveLimits, type ParseContext } from "@open-loom.com/fileviewer-core";
import {
  MAX_ATTACHMENT_BYTES,
  PLUGIN_FORMATS,
  decodeEncodedWords,
  detectEmail,
  parseEmail
} from "../parse";

function toBuf(u8: Uint8Array): ArrayBuffer {
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

function textBuf(s: string): ArrayBuffer {
  return toBuf(new TextEncoder().encode(s));
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (let i = 0; i < chunks.length; i++) total += chunks[i].length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    out.set(chunks[i], offset);
    offset += chunks[i].length;
  }
  return out;
}

function makeCtx(format?: string, warnings: string[] = []): ParseContext {
  return {
    format,
    limits: resolveLimits(),
    warn: code => {
      warnings.push(code);
    },
    progress: () => {},
    isAborted: () => false,
    throwIfAborted: () => {}
  };
}

const ALTERNATIVE_EML = [
  'From: "张三" <zhangsan@example.com>',
  "To: lisi@example.com, wangwu@example.com",
  "Cc: zhaoliu@example.com",
  "Subject: =?UTF-8?B?5rWL6K+V5Li76aKY?=",
  "Date: Tue, 1 Dec 2026 10:00:00 +0800",
  "MIME-Version: 1.0",
  'Content-Type: multipart/alternative; boundary="b1"',
  "",
  "--b1",
  "Content-Type: text/plain; charset=utf-8",
  "Content-Transfer-Encoding: quoted-printable",
  "",
  "=E4=BD=A0=E5=A5=BD=EF=BC=8C=E8=BF=99=E6=98=AF=E6=B5=8B=E8=AF=95",
  "--b1",
  "Content-Type: text/html; charset=utf-8",
  "Content-Transfer-Encoding: 8bit",
  "",
  "<html><body><p>你好，这是测试</p></body></html>",
  "--b1--",
  ""
].join("\n");

const ATTACHMENT_EML = [
  "From: sender@example.com",
  "To: receiver@example.com",
  "Subject: =?UTF-8?Q?=E9=99=84=E4=BB=B6?=",
  "MIME-Version: 1.0",
  'Content-Type: multipart/mixed; boundary="mix"',
  "",
  "--mix",
  "Content-Type: text/plain; charset=utf-8",
  "",
  "正文内容",
  "--mix",
  'Content-Type: application/pdf; name="=?UTF-8?B?5oql5ZGKLnBkZg==?="',
  'Content-Disposition: attachment; filename="=?UTF-8?B?5oql5ZGKLnBkZg==?="',
  "Content-Transfer-Encoding: base64",
  "",
  "aGVsbG8gd29ybGQ=",
  "--mix--",
  ""
].join("\n");

const RELATED_EML = [
  "From: a@example.com",
  "Subject: related",
  "MIME-Version: 1.0",
  'Content-Type: multipart/related; boundary="rel"; type="text/html"',
  "",
  "--rel",
  "Content-Type: text/html; charset=utf-8",
  "",
  '<html><body><img src="cid:logo@example.com"></body></html>',
  "--rel",
  "Content-Type: image/png",
  "Content-ID: <logo@example.com>",
  'Content-Disposition: inline; filename="logo.png"',
  "Content-Transfer-Encoding: base64",
  "",
  "iVBORw0KGgo=",
  "--rel--",
  ""
].join("\n");

describe("email 插件解析", () => {
  it("PLUGIN_FORMATS 覆盖扩展名", () => {
    expect(PLUGIN_FORMATS).toEqual(["eml"]);
  });

  it("detect：邮件头特征返回 80，扩展名兜底返回 1，无关输入返回 0", () => {
    expect(detectEmail(textBuf(ALTERNATIVE_EML))).toBe(80);
    expect(detectEmail(textBuf(ALTERNATIVE_EML), { ext: "eml" })).toBe(80);
    expect(detectEmail(toBuf(new Uint8Array([1, 2, 3, 4])), { ext: "eml" })).toBe(1);
    expect(detectEmail(toBuf(new Uint8Array(0)), { ext: "eml" })).toBe(1);
    expect(detectEmail(textBuf("这是一段普通文本，没有邮件头。"), { ext: "txt" })).toBe(0);
    expect(detectEmail(textBuf("{\"cells\":[],\"nbformat\":4}"), {})).toBe(0);
    expect(detectEmail(toBuf(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7])), { ext: "bin" })).toBe(0);
  });

  it("RFC 2047 encoded-word：相邻 Q/B 编码合并与空白折叠", () => {
    expect(decodeEncodedWords("=?UTF-8?Q?=E4=BD=A0=E5=A5=BD?= =?UTF-8?B?5LiW55WM?=")).toBe("你好世界");
    expect(decodeEncodedWords("前缀 =?utf-8?B?5rWL6K+V5Li76aKY?= 后缀")).toBe("前缀 测试主题 后缀");
    expect(decodeEncodedWords("纯文本无编码")).toBe("纯文本无编码");
  });

  it("解析 multipart/alternative：优先 HTML，保留纯文本回退与解码后的头", () => {
    const doc = parseEmail(textBuf(ALTERNATIVE_EML), makeCtx("eml"));
    expect(doc.format).toBe("eml");
    expect(doc.subject).toBe("测试主题");
    expect(doc.from).toBe('"张三" <zhangsan@example.com>');
    expect(doc.to).toEqual(["lisi@example.com", "wangwu@example.com"]);
    expect(doc.cc).toEqual(["zhaoliu@example.com"]);
    expect(doc.date).toBe("Tue, 1 Dec 2026 10:00:00 +0800");
    expect(doc.bodyKind).toBe("html");
    expect(doc.bodyHtml).toContain("<p>你好，这是测试</p>");
    expect(doc.bodyText).toBe("你好，这是测试");
    expect(doc.attachments).toEqual([]);
  });

  it("解析 multipart/mixed：正文 + base64 附件（RFC 2047 附件名）", () => {
    const doc = parseEmail(textBuf(ATTACHMENT_EML), makeCtx("eml"));
    expect(doc.subject).toBe("附件");
    expect(doc.bodyKind).toBe("text");
    expect(doc.bodyText).toBe("正文内容");
    expect(doc.attachments).toHaveLength(1);
    const att = doc.attachments[0];
    expect(att.name).toBe("报告.pdf");
    expect(att.mime).toBe("application/pdf");
    expect(att.inline).toBe(false);
    expect(att.size).toBe(11);
    expect(att.data).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder("utf-8").decode(att.data as Uint8Array)).toBe("hello world");
  });

  it("解析字节流：GBK 正文按 charset 解码", () => {
    const head = new TextEncoder().encode(
      [
        "From: test@example.com",
        "Subject: gbk",
        "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=gbk",
        "Content-Transfer-Encoding: 8bit",
        "",
        ""
      ].join("\n")
    );
    // GBK 编码的“你好”
    const body = new Uint8Array([0xc4, 0xe3, 0xba, 0xc3]);
    const doc = parseEmail(toBuf(concatBytes(head, body)), makeCtx());
    expect(doc.bodyKind).toBe("text");
    expect(doc.bodyText).toBe("你好");
  });

  it("解析 multipart/related：inline cid 图片记录 cid 与数据", () => {
    const doc = parseEmail(textBuf(RELATED_EML), makeCtx("eml"));
    expect(doc.bodyKind).toBe("html");
    expect(doc.bodyHtml).toContain("cid:logo@example.com");
    expect(doc.attachments).toHaveLength(1);
    const att = doc.attachments[0];
    expect(att.name).toBe("logo.png");
    expect(att.mime).toBe("image/png");
    expect(att.inline).toBe(true);
    expect(att.cid).toBe("logo@example.com");
    expect(att.size).toBe(8);
    expect(Array.from(att.data as Uint8Array)).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  });

  it("RFC 2231 附件名与折行头", () => {
    const eml = [
      "From: a@example.com",
      "Subject: 折叠",
      " 续行主题",
      "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="m2"',
      "",
      "--m2",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "hi",
      "--m2",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Disposition: attachment; filename*=UTF-8''%E6%8A%A5%E5%91%8A.txt",
      "",
      "data",
      "--m2--",
      ""
    ].join("\n");
    const doc = parseEmail(textBuf(eml), makeCtx("eml"));
    expect(doc.subject).toBe("折叠 续行主题");
    expect(doc.bodyText).toBe("hi");
    expect(doc.attachments).toHaveLength(1);
    expect(doc.attachments[0].name).toBe("报告.txt");
    expect(doc.attachments[0].mime).toBe("text/plain");
    expect(doc.attachments[0].inline).toBe(false);
  });

  it("只有邮件头没有正文时返回空正文", () => {
    const eml = ["From: a@example.com", "Subject: empty", "MIME-Version: 1.0", "", ""].join("\n");
    const doc = parseEmail(textBuf(eml), makeCtx("eml"));
    expect(doc.subject).toBe("empty");
    expect(doc.bodyKind).toBe("text");
    expect(doc.bodyText).toBe("");
    expect(doc.attachments).toEqual([]);
  });

  it("缺少可识别邮件头或内容为空时抛 CORRUPT", () => {
    const badInputs: ArrayBuffer[] = [
      textBuf("hello world"),
      textBuf("just some plain text\nwithout any headers"),
      toBuf(new Uint8Array([0, 1, 2, 3, 4])),
      toBuf(new Uint8Array(0))
    ];
    for (let i = 0; i < badInputs.length; i++) {
      let caught: unknown = null;
      try {
        parseEmail(badInputs[i], makeCtx("eml"));
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(OpenLoomFileViewerError);
      expect((caught as OpenLoomFileViewerError).code).toBe("CORRUPT");
    }
  });

  it("附件超过单附件上限时丢弃 data 并告警 email.attachment_limit", () => {
    // 28MB base64 字符约解码为 21MB，超过 20MB 单附件上限
    const big = "A".repeat(28 * 1024 * 1024);
    const eml =
      [
        "From: a@example.com",
        "Subject: big",
        "MIME-Version: 1.0",
        "Content-Type: application/octet-stream",
        'Content-Disposition: attachment; filename="big.bin"',
        "Content-Transfer-Encoding: base64",
        "",
        ""
      ].join("\n") + big;
    const warnings: string[] = [];
    const doc = parseEmail(textBuf(eml), makeCtx("eml", warnings));
    expect(warnings).toContain("email.attachment_limit");
    expect(doc.attachments).toHaveLength(1);
    expect(doc.attachments[0].name).toBe("big.bin");
    expect(doc.attachments[0].data).toBeUndefined();
    expect(doc.attachments[0].size).toBeGreaterThan(MAX_ATTACHMENT_BYTES);
  });
});
