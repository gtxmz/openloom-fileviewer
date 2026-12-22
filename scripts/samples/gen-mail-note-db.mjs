/**
 * 生成 email / notebook / sqlite 三类 playground 内置样本。
 * 由 scripts/gen-samples.mjs 复用，也可单独调用：
 *   import { generate } from "./scripts/samples/gen-mail-note-db.mjs";
 *   const { entries, logs } = generate("playground/public/samples");
 *
 * 所有样本均为脚本确定性合成，不引用任何外部文件或机器路径。
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

/* ───────────────────────── 通用工具 ───────────────────────── */

function crlf(s) {
  return String(s).replace(/\r?\n/g, "\r\n");
}

/** 纯 JS 生成 32 位 RGBA PNG（IHDR + deflate IDAT + IEND，CRC32 按标准多项式计算） */
function makePng(w, h, pixel) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < w; x++) {
      const [r, g, b, a = 255] = pixel(x, y, w, h);
      const o = row + 1 + x * 4;
      raw[o] = Math.max(0, Math.min(255, Math.round(r)));
      raw[o + 1] = Math.max(0, Math.min(255, Math.round(g)));
      raw[o + 2] = Math.max(0, Math.min(255, Math.round(b)));
      raw[o + 3] = a;
    }
  }
  const crcTable = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c;
  }
  const crc32 = buf => {
    let c = -1;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0))
  ]);
}

/* ───────────────────────── email ───────────────────────── */

/** RFC 2047 encoded-word（UTF-8 + Base64），主题与显示名使用 */
function encodedWord(text) {
  return `=?UTF-8?B?${Buffer.from(text, "utf8").toString("base64")}?=`;
}

/** RFC 2231 参数值：UTF-8''后接逐字节百分号编码 */
function rfc2231Value(text) {
  let encoded = "";
  for (const b of Buffer.from(text, "utf8")) encoded += "%" + b.toString(16).toUpperCase().padStart(2, "0");
  return `UTF-8''${encoded}`;
}

/** quoted-printable 编码（UTF-8 字节；行宽 ≤ 74，软换行以 = 结尾，行尾空白先行编码） */
function qpEncode(text) {
  const bytes = Buffer.from(String(text).replace(/\r\n?/g, "\n"), "utf8");
  const lines = [];
  let line = "";
  const encodeTrailingWs = s => s.replace(/[ \t]+$/, m => m.split("").map(c => (c === " " ? "=20" : "=09")).join(""));
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 0x0a) {
      lines.push(encodeTrailingWs(line));
      line = "";
      continue;
    }
    const tok = b === 0x3d || b < 0x20 || b > 0x7e ? "=" + b.toString(16).toUpperCase().padStart(2, "0") : String.fromCharCode(b);
    if (line.length + tok.length > 74) {
      lines.push(encodeTrailingWs(line) + "=");
      line = "";
    }
    line += tok;
  }
  if (line.length > 0) lines.push(encodeTrailingWs(line));
  return lines.join("\r\n");
}

/** base64 按 76 列折行（CRLF 分行） */
function wrapBase64(data, width = 76) {
  const s = Buffer.from(data).toString("base64");
  const lines = [];
  for (let i = 0; i < s.length; i += width) lines.push(s.slice(i, i + width));
  return lines.join("\r\n");
}

function mimePart(headers, body) {
  return `${headers.join("\r\n")}\r\n\r\n${body}`;
}

/** 按 boundary 拼接 multipart 正文，末尾必须带 --boundary-- 结束分隔符 */
function wrapMultipart(boundary, parts) {
  let out = "";
  for (const part of parts) out += `--${boundary}\r\n${part}\r\n`;
  return out + `--${boundary}--\r\n`;
}

/** 内联标志 PNG：蓝紫渐变背景 + 白色柱状图图标 */
const LOGO_PNG = makePng(96, 56, (x, y, w, h) => {
  const t = x / (w - 1);
  const r = 26 + (124 - 26) * t;
  const g = 109 + (58 - 109) * t;
  const b = 255 + (237 - 255) * t;
  const bars = [0.42, 0.62, 0.8, 0.55];
  const barW = 8;
  const gap = 4;
  const startX = 20;
  const baseY = h - 12;
  const idx = Math.floor((x - startX) / (barW + gap));
  const inBar = x >= startX && idx >= 0 && idx < bars.length && (x - startX) % (barW + gap) < barW;
  if (inBar && y >= Math.round(baseY - (h - 24) * bars[idx]) && y <= baseY) return [255, 255, 255, 255];
  if (y === baseY + 1 && x >= startX - 4 && x <= startX + bars.length * (barW + gap) + 2) return [255, 255, 255, 255];
  return [r, g, b, 255];
});

function buildEmailSample() {
  const boundary = "alt-boundary-openloom-sample";
  const plainText = [
    "您好，",
    "",
    "这是一封由 OpenLoom FileViewer 合成生成的邮件样例（multipart/alternative），",
    "同一封邮件同时提供纯文本与 HTML 两种正文版本。",
    "",
    "要点：",
    "1. 中文主题使用 RFC 2047 编码（Base64 UTF-8）。",
    "2. 纯文本部分使用 quoted-printable 编码。",
    "3. HTML 部分使用 utf-8 8bit 编码，预览时优先展示富文本。",
    "",
    "本邮件内容为程序合成，不含任何真实个人信息。",
    "",
    "此致",
    "示例发件人"
  ].join("\n");

  const html = `<!DOCTYPE html>
<html>
<body style="margin:0;padding:16px;background:#ffffff;font-family:'Microsoft YaHei','PingFang SC',sans-serif;color:#1c2430;font-size:14px;line-height:1.7;">
  <h2 style="margin:0 0 12px;color:#1a6dff;">邮件样例：纯文本 + HTML 双版本</h2>
  <p style="margin:0 0 12px;">您好，这是一封由 <b>OpenLoom FileViewer</b> 合成生成的邮件样例，用于演示 <code>multipart/alternative</code> 正文。</p>
  <ul style="margin:0 0 12px;padding-left:20px;">
    <li>中文主题使用 RFC 2047 编码（Base64 UTF-8）。</li>
    <li>纯文本部分使用 quoted-printable 编码，可在纯文本视图查看。</li>
    <li>HTML 部分使用 UTF-8 8bit 编码，预览时默认优先展示。</li>
  </ul>
  <table style="border-collapse:collapse;font-size:13px;" border="1" cellpadding="6">
    <tr>
      <th align="left" style="background:#f6f8fa;">部分</th>
      <th align="left" style="background:#f6f8fa;">MIME 类型</th>
      <th align="left" style="background:#f6f8fa;">传输编码</th>
    </tr>
    <tr><td>纯文本</td><td>text/plain</td><td>quoted-printable</td></tr>
    <tr><td>富文本</td><td>text/html</td><td>8bit</td></tr>
  </table>
  <p style="margin:14px 0 0;color:#667085;font-size:12px;">本邮件内容为程序合成，不含任何真实个人信息。</p>
</body>
</html>`;

  const headers = [
    `From: ${encodedWord("示例发件人")} <sender@example.com>`,
    `To: ${encodedWord("收件人甲")} <recipient-a@example.com>, recipient-b@example.com`,
    "Cc: copy@example.com",
    `Subject: ${encodedWord("邮件样例：纯文本与 HTML 双版本")}`,
    "Date: Tue, 22 Dec 2026 10:30:00 +0800",
    "Message-ID: <email-sample-001@example.com>",
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`
  ];

  const body = wrapMultipart(boundary, [
    mimePart(
      ["Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: quoted-printable"],
      qpEncode(plainText)
    ),
    mimePart(["Content-Type: text/html; charset=utf-8", "Content-Transfer-Encoding: 8bit"], crlf(html))
  ]);

  return Buffer.from(`${headers.join("\r\n")}\r\n\r\n${body}`, "utf8");
}

function buildEmailRich() {
  const relBoundary = "rel-boundary-openloom-sample";
  const mixBoundary = "mix-boundary-openloom-sample";
  const attachmentName = "会议纪要.txt";

  const html = `<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:#f4f6fa;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6fa;padding:20px 0;">
    <tr><td align="center">
      <div style="width:560px;max-width:100%;background:#ffffff;border:1px solid #dfe3ea;border-radius:10px;overflow:hidden;font-family:'Microsoft YaHei','PingFang SC',sans-serif;color:#1c2430;">
        <div style="padding:20px 24px;background:linear-gradient(135deg,#1a6dff,#7c3aed);color:#ffffff;">
          <img src="cid:logo@openloom.sample" width="96" height="56" alt="OpenLoom 标志" style="display:block;border-radius:6px;margin-bottom:12px;">
          <div style="font-size:18px;font-weight:600;">图文邮件样例</div>
          <div style="font-size:12px;opacity:0.85;margin-top:4px;">内联 cid 图片 + RFC 2231 中文附件</div>
        </div>
        <div style="padding:20px 24px;font-size:14px;line-height:1.7;">
          <p style="margin:0 0 12px;">您好，这是一封 <code>multipart/mixed</code> 邮件：</p>
          <ul style="margin:0 0 12px;padding-left:20px;">
            <li>正文位于 <code>multipart/related</code> 容器中，上方标志图片通过 <code>cid:logo@openloom.sample</code> 内嵌引用；</li>
            <li>图片为真实可解码的 PNG，渲染时自动转换为 data URL 直接显示；</li>
            <li>附件是一个 UTF-8 文本文件，文件名以 RFC 2231 百分号编码传递。</li>
          </ul>
          <table style="width:100%;border-collapse:collapse;font-size:13px;">
            <tr>
              <th align="left" style="padding:6px 8px;border:1px solid #dfe3ea;background:#f6f8fa;">组成部分</th>
              <th align="left" style="padding:6px 8px;border:1px solid #dfe3ea;background:#f6f8fa;">MIME 类型</th>
            </tr>
            <tr><td style="padding:6px 8px;border:1px solid #dfe3ea;">正文</td><td style="padding:6px 8px;border:1px solid #dfe3ea;">text/html（UTF-8）</td></tr>
            <tr><td style="padding:6px 8px;border:1px solid #dfe3ea;">内联图片</td><td style="padding:6px 8px;border:1px solid #dfe3ea;">image/png（cid）</td></tr>
            <tr><td style="padding:6px 8px;border:1px solid #dfe3ea;">附件</td><td style="padding:6px 8px;border:1px solid #dfe3ea;">text/plain（base64）</td></tr>
          </table>
          <p style="margin:14px 0 0;color:#667085;font-size:12px;">本邮件内容为程序合成，不含任何真实个人信息。</p>
        </div>
      </div>
    </td></tr>
  </table>
</body>
</html>`;

  const noteText = [
    "会议纪要（示例附件）",
    "====================",
    "日期：2026-12-22 14:00",
    "地点：线上会议",
    "参会：示例发件人、收件人甲、收件人乙",
    "",
    "议题与结论：",
    "1. 邮件预览支持 multipart/related 内联图片，cid 引用自动转换为 data URL；",
    "2. 附件名称支持 RFC 2231 百分号解码，中文文件名显示正常；",
    "3. 下次评审时间：2027-01-05。",
    "",
    "（本附件为 OpenLoom FileViewer 合成样例，不含真实会议信息。）",
    ""
  ].join("\r\n");

  const relatedBody = wrapMultipart(relBoundary, [
    mimePart(["Content-Type: text/html; charset=utf-8", "Content-Transfer-Encoding: 8bit"], crlf(html)),
    mimePart(
      [
        'Content-Type: image/png; name="logo.png"',
        "Content-ID: <logo@openloom.sample>",
        'Content-Disposition: inline; filename="logo.png"',
        "Content-Transfer-Encoding: base64"
      ],
      wrapBase64(LOGO_PNG)
    )
  ]);

  const relatedPart = mimePart(
    [`Content-Type: multipart/related; boundary="${relBoundary}"; type="text/html"`],
    relatedBody
  );

  const attachmentPart = mimePart(
    [
      "Content-Type: text/plain; charset=utf-8",
      `Content-Disposition: attachment; filename*=${rfc2231Value(attachmentName)}`,
      "Content-Transfer-Encoding: base64"
    ],
    wrapBase64(Buffer.from(noteText, "utf8"))
  );

  const headers = [
    `From: ${encodedWord("示例发件人")} <designer@example.com>`,
    `To: ${encodedWord("收件人甲")} <recipient-a@example.com>`,
    `Subject: ${encodedWord("图文邮件样例：内联图片与中文附件")}`,
    "Date: Tue, 22 Dec 2026 14:05:00 +0800",
    "Message-ID: <email-rich-001@example.com>",
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${mixBoundary}"`
  ];

  const body = wrapMultipart(mixBoundary, [relatedPart, attachmentPart]);
  return Buffer.from(`${headers.join("\r\n")}\r\n\r\n${body}`, "utf8");
}

/* ───────────────────────── notebook ───────────────────────── */

/** 笔记本 display_data 内联图表 PNG（正弦叠加波形 + 坐标轴网格） */
const CHART_PNG = makePng(320, 160, (x, y, w, h) => {
  const left = 28;
  const right = w - 12;
  const top = 14;
  const bottom = h - 22;
  const mid = (top + bottom) / 2;
  let r = 255;
  let g = 255;
  let b = 255;
  // 网格线
  const inPlot = x >= left && x <= right && y >= top && y <= bottom;
  if (inPlot && ((x - left) % 24 === 0 || (y - top) % 22 === 0)) {
    r = 232;
    g = 236;
    b = 242;
  }
  // 曲线与半透明填充
  const t = (x - left) / (right - left);
  if (t >= 0 && t <= 1 && y >= top && y <= bottom) {
    const px = t * Math.PI;
    const v = Math.sin(px) * 0.6 + Math.sin(px * 2.3) * 0.25;
    const cy = mid - v * ((bottom - top) / 2 - 4);
    if (y >= cy && y <= mid) {
      r = Math.round(255 - 229 * 0.18);
      g = Math.round(255 - 146 * 0.18);
      b = 255;
    }
    if (Math.abs(y - cy) <= 1.1) {
      r = 26;
      g = 109;
      b = 255;
    }
  }
  // 坐标轴
  if (inPlot && (y === bottom || x === left)) {
    r = 152;
    g = 162;
    b = 179;
  }
  return [r, g, b, 255];
});

function lines(text) {
  const parts = text.split("\n");
  return parts.map((line, i) => (i < parts.length - 1 ? line + "\n" : line));
}

function buildNotebookSample() {
  const cells = [
    {
      cell_type: "markdown",
      metadata: {},
      source: lines(
        [
          "# 示例数据分析笔记本",
          "",
          "这是一个由 **OpenLoom FileViewer** 合成生成的 `nbformat 4.5` 笔记本样例，用于演示代码、Markdown、原始单元格与多种输出类型。",
          "",
          "- 语言内核：Python 3（`python3`）",
          "- 输出类型：`stream` 标准输出、`execute_result` 计算结果、`display_data` 内联 PNG 图表、`error` 异常堆栈",
          "- 数据均为程序构造，不含真实业务信息"
        ].join("\n")
      )
    },
    {
      cell_type: "markdown",
      metadata: {},
      source: lines(
        ["## 1. 载入数据并统计", "", "下面构造一组月度销售数据并计算合计与均值。"].join("\n")
      )
    },
    {
      cell_type: "code",
      metadata: {},
      execution_count: 1,
      source: lines(
        [
          "records = [",
          '    {"month": "1月", "sales": 120},',
          '    {"month": "2月", "sales": 135},',
          '    {"month": "3月", "sales": 160},',
          '    {"month": "4月", "sales": 145},',
          '    {"month": "5月", "sales": 175},',
          '    {"month": "6月", "sales": 195},',
          "]",
          "",
          'total = sum(item["sales"] for item in records)',
          "mean = total / len(records)",
          "",
          'print("月份数:", len(records))',
          'print("总销售额:", total)',
          "mean"
        ].join("\n")
      ),
      outputs: [
        {
          output_type: "stream",
          name: "stdout",
          text: ["月份数: 6\n", "总销售额: 930\n"]
        },
        {
          output_type: "execute_result",
          execution_count: 1,
          data: { "text/plain": ["155.0"] },
          metadata: {}
        }
      ]
    },
    {
      cell_type: "markdown",
      metadata: {},
      source: lines(
        [
          "## 2. 绘制趋势波形",
          "",
          "使用 Matplotlib 绘制示例波形，输出以 `image/png` 内联在 `display_data` 中。"
        ].join("\n")
      )
    },
    {
      cell_type: "code",
      metadata: {},
      execution_count: 2,
      source: lines(
        [
          "import math",
          "import matplotlib.pyplot as plt",
          "",
          "xs = [i / 20 * math.pi for i in range(121)]",
          "ys = [math.sin(x) * 0.6 + math.sin(x * 2.3) * 0.25 for x in xs]",
          "",
          "fig, ax = plt.subplots(figsize=(4.8, 2.4))",
          'ax.plot(xs, ys, color="#1a6dff", linewidth=2)',
          'ax.fill_between(xs, ys, alpha=0.15, color="#1a6dff")',
          'ax.axhline(0, color="#98a2b3", linewidth=0.8)',
          'ax.set_title("示例波形")',
          "plt.show()"
        ].join("\n")
      ),
      outputs: [
        {
          output_type: "display_data",
          data: {
            "image/png": CHART_PNG.toString("base64"),
            "text/plain": ["<Figure size 480x240 with 1 Axes>"]
          },
          metadata: {}
        }
      ]
    },
    {
      cell_type: "code",
      metadata: {},
      execution_count: 3,
      source: lines(
        [
          "def average(values):",
          "    return sum(values) / len(values)",
          "",
          "average([])"
        ].join("\n")
      ),
      outputs: [
        {
          output_type: "error",
          ename: "ZeroDivisionError",
          evalue: "division by zero",
          traceback: [
            "Traceback (most recent call last):\n",
            '  File "<ipython-input-3>", line 4, in <module>\n',
            "    average([])\n",
            '  File "<ipython-input-3>", line 2, in average\n',
            "    return sum(values) / len(values)\n",
            "ZeroDivisionError: division by zero"
          ]
        }
      ]
    },
    {
      cell_type: "raw",
      metadata: {},
      source: lines(
        [
          "nbformat: 4.5",
          "language_info: python",
          "（本单元格为 raw 原始文本示例，不执行也不按 Markdown 渲染）"
        ].join("\n")
      )
    }
  ];

  const nb = {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      kernelspec: {
        display_name: "Python 3 (ipykernel)",
        language: "python",
        name: "python3"
      },
      language_info: {
        name: "python",
        version: "3.12.4",
        mimetype: "text/x-python",
        codemirror_mode: { name: "ipython", version: 3 },
        pygments_lexer: "ipython3",
        nbconvert_exporter: "python",
        file_extension: ".py"
      }
    },
    cells
  };
  return Buffer.from(JSON.stringify(nb, null, 1) + "\n", "utf8");
}

/* ───────────────────────── sqlite ───────────────────────── */

const SQLITE_MAGIC = [0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66, 0x6f, 0x72, 0x6d, 0x61, 0x74, 0x20, 0x33, 0x00];

function writeU16BE(buf, o, v) {
  buf[o] = (v >> 8) & 0xff;
  buf[o + 1] = v & 0xff;
}

function writeU32BE(buf, o, v) {
  buf[o] = (v >>> 24) & 0xff;
  buf[o + 1] = (v >>> 16) & 0xff;
  buf[o + 2] = (v >>> 8) & 0xff;
  buf[o + 3] = v & 0xff;
}

function u32Bytes(v) {
  return [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
}

function encodeVarint(value) {
  let v = Math.max(0, Math.floor(value));
  if (v <= 0x7f) return [v];
  const groups = [];
  while (v > 0) {
    groups.unshift(v % 128);
    v = Math.floor(v / 128);
  }
  if (groups.length > 8) throw new Error("样本构造：不支持超过 8 字节的 varint");
  for (let i = 0; i < groups.length - 1; i++) groups[i] |= 0x80;
  return groups;
}

function intBytes(v, n) {
  let x = v < 0 ? Math.pow(2, n * 8) + v : v;
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const shift = Math.pow(2, i * 8);
    const byte = Math.floor(x / shift) % 256;
    out.push(byte);
    x -= byte * shift;
  }
  return out;
}

function encodeInt(v) {
  if (v === 0) return { serial: 8, bytes: [] };
  if (v === 1) return { serial: 9, bytes: [] };
  if (v >= -128 && v <= 127) return { serial: 1, bytes: intBytes(v, 1) };
  if (v >= -32768 && v <= 32767) return { serial: 2, bytes: intBytes(v, 2) };
  if (v >= -8388608 && v <= 8388607) return { serial: 3, bytes: intBytes(v, 3) };
  if (v >= -2147483648 && v <= 2147483647) return { serial: 4, bytes: intBytes(v, 4) };
  if (v >= -140737488355328 && v <= 140737488355327) return { serial: 5, bytes: intBytes(v, 6) };
  return { serial: 6, bytes: intBytes(v, 8) };
}

/** 记录编码（UTF-8 文本）：header（header_size varint + serial types）+ body */
function encodeRecord(values) {
  const serials = [];
  const body = [];
  for (const v of values) {
    if (v === null) {
      serials.push(0);
    } else if (typeof v === "number") {
      const info = encodeInt(v);
      serials.push(info.serial);
      for (const byte of info.bytes) body.push(byte);
    } else if (typeof v === "string") {
      const bytes = Buffer.from(v, "utf8");
      serials.push(13 + 2 * bytes.length);
      for (const byte of bytes) body.push(byte);
    } else if ("real" in v) {
      serials.push(7);
      const dv = new DataView(new ArrayBuffer(8));
      dv.setFloat64(0, v.real, false);
      for (let k = 0; k < 8; k++) body.push(dv.getUint8(k));
    } else {
      serials.push(12 + 2 * v.blob.length);
      for (const byte of v.blob) body.push(byte);
    }
  }
  const serialBytes = [];
  for (const st of serials) {
    for (const byte of encodeVarint(st)) serialBytes.push(byte);
  }
  let headerSize = serialBytes.length + 1;
  let headerVar = encodeVarint(headerSize);
  while (headerVar.length + serialBytes.length !== headerSize) {
    headerSize = serialBytes.length + headerVar.length;
    headerVar = encodeVarint(headerSize);
  }
  return [...headerVar, ...serialBytes, ...body];
}

function writeDbHeader(buf, opts) {
  buf.set(SQLITE_MAGIC, 0);
  writeU16BE(buf, 16, opts.pageSize === 65536 ? 1 : opts.pageSize);
  buf[18] = 1; // 写版本
  buf[19] = 1; // 读版本
  buf[20] = 0; // 页保留字节
  buf[21] = 64;
  buf[22] = 32;
  buf[23] = 32;
  writeU32BE(buf, 24, 1); // 文件变更计数
  writeU32BE(buf, 28, opts.pageCount);
  writeU32BE(buf, 40, 1); // schema cookie
  writeU32BE(buf, 44, 4); // schema 格式号
  writeU32BE(buf, 56, 1); // 文本编码：UTF-8
  writeU32BE(buf, 92, 1); // version-valid-for
  writeU32BE(buf, 96, 3045000); // SQLite 版本号
}

/** 最小 SQLite 文件构造器：文件头 + sqlite_master 叶子页 + 各表叶子页（行均不超过页内本地负载） */
class SqliteBuilder {
  constructor(pageSize = 4096) {
    this.pageSize = pageSize;
    this.pages = new Map();
    this.nextPage = 1;
  }

  setPage(n, bytes) {
    if (n >= this.nextPage) this.nextPage = n + 1;
    this.pages.set(n, bytes);
  }

  /** 表叶子页 cell：varint payload_size + varint rowid + 记录负载 */
  leafCell(rowid, payload) {
    const p = Uint8Array.from(payload);
    if (p.length > this.pageSize - 35) throw new Error("样本构造：单行超出页内本地负载上限");
    return [...encodeVarint(p.length), ...encodeVarint(rowid), ...p];
  }

  /** 表叶子页（0x0d）；headerOffset=100 用于 page 1（前 100 字节为文件头），cell 指针相对页首 */
  leafPage(cells, headerOffset = 0) {
    const len = this.pageSize;
    const buf = new Uint8Array(len);
    let total = 0;
    for (const cell of cells) total += cell.length;
    const contentStart = len - total;
    if (contentStart < headerOffset + 8 + cells.length * 2) throw new Error("样本构造：页容量不足");
    buf[headerOffset] = 0x0d;
    writeU16BE(buf, headerOffset + 3, cells.length);
    writeU16BE(buf, headerOffset + 5, contentStart);
    let cursor = contentStart;
    for (let i = 0; i < cells.length; i++) {
      writeU16BE(buf, headerOffset + 8 + i * 2, cursor);
      buf.set(cells[i], cursor);
      cursor += cells[i].length;
    }
    return buf;
  }

  /** 表内部页（0x05）：cell = 4 字节 left_child + varint key；页头 offset 8 为 right_child */
  interiorPage(cells, right) {
    const buf = new Uint8Array(this.pageSize);
    const rows = cells.map(c => [...u32Bytes(c.left), ...encodeVarint(c.key)]);
    let total = 0;
    for (const row of rows) total += row.length;
    const contentStart = this.pageSize - total;
    buf[0] = 0x05;
    writeU16BE(buf, 3, rows.length);
    writeU16BE(buf, 5, contentStart);
    writeU32BE(buf, 8, right);
    let cursor = contentStart;
    for (let i = 0; i < rows.length; i++) {
      writeU16BE(buf, 12 + i * 2, cursor);
      buf.set(rows[i], cursor);
      cursor += rows[i].length;
    }
    return buf;
  }

  /** 写 page 1：100 字节文件头 + sqlite_master 叶子页记录（type, name, tbl_name, rootpage, sql） */
  setMaster(defs) {
    const cells = defs.map((d, i) =>
      this.leafCell(i + 1, encodeRecord(["table", d.name, d.name, d.rootpage, d.sql]))
    );
    const page = this.leafPage(cells, 100);
    writeDbHeader(page, { pageSize: this.pageSize, pageCount: 0 });
    this.setPage(1, page);
  }

  toBytes() {
    const count = Math.max(this.nextPage - 1, 1);
    const out = new Uint8Array(count * this.pageSize);
    for (const [n, buf] of this.pages) out.set(buf, (n - 1) * this.pageSize);
    writeDbHeader(out, { pageSize: this.pageSize, pageCount: count });
    return out;
  }
}

const USERS_SQL = "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, age INTEGER, score REAL, note TEXT)";
const PRODUCTS_SQL =
  "CREATE TABLE products (id INTEGER PRIMARY KEY, sku TEXT, title TEXT, price REAL, stock INTEGER, description TEXT)";
const EVENTS_SQL =
  "CREATE TABLE events (id INTEGER PRIMARY KEY, level TEXT, message TEXT, timestamp INTEGER)";
const EVENTS_PAGE_SIZE = 4096;
const EVENTS_ROW_COUNT = 1200;

function buildSqliteSample() {
  const b = new SqliteBuilder(4096);
  b.setMaster([
    { name: "users", rootpage: 2, sql: USERS_SQL },
    { name: "products", rootpage: 3, sql: PRODUCTS_SQL },
    { name: "events", rootpage: 4, sql: EVENTS_SQL }
  ]);

  // id 为 INTEGER PRIMARY KEY（rowid 别名）：记录中存 NULL、实际值取自 rowid，与真实 SQLite 存法一致
  const userRows = [
    [1, "张三", 28, 92.5, "管理员"],
    [2, "李四", 35, 78.25, null],
    [3, "王五", 41, 88.0, ""],
    [4, "陈六", 30, -12.75, "临时账号"],
    [5, "赵七", 26, 100.0, "测试数据"]
  ];
  const userCells = userRows.map(row =>
    b.leafCell(row[0], encodeRecord([null, row[1], row[2], { real: row[3] }, row[4]]))
  );
  b.setPage(2, b.leafPage(userCells));

  const productRows = [
    [1, "SKU-1001", "机械键盘 K87", 329, 120, "87 键热插拔机械键盘"],
    [2, "SKU-1002", "无线鼠标 M2", 99.5, 260, "静音微动，支持双模连接"],
    [3, "SKU-1003", "27 英寸显示器", 1599, 35, "2K 分辨率 IPS 面板"],
    [4, "SKU-1004", "USB-C 扩展坞", 189, 0, "八合一扩展坞"],
    [5, "SKU-1005", "降噪耳机 Pro", 899, 58, null],
    [6, "SKU-1006", "桌面音箱 Mini", 249, 3, "双声道桌面小音箱"],
    [7, "SKU-1007", "人体工学椅", 1299, 12, "网布靠背，扶手可调"],
    [8, "SKU-1008", "便携固态硬盘 1TB", 599, 1, "USB 3.2 接口，顺序读取 1050MB/s"]
  ];
  const productCells = productRows.map(row =>
    b.leafCell(row[0], encodeRecord([null, row[1], row[2], { real: row[3] }, row[4], row[5]]))
  );
  b.setPage(3, b.leafPage(productCells));

  // events 表：1200 行多页 B-tree（根页 4 为内部页，叶子页从 5 起按页容量自动切分），用于演示分页浏览
  b.setPage(4, new Uint8Array(EVENTS_PAGE_SIZE));
  const eventLevels = ["INFO", "WARN", "ERROR", "DEBUG"];
  const leafGroups = [];
  let cells = [];
  let total = 0;
  const capacity = EVENTS_PAGE_SIZE - 8;
  for (let i = 1; i <= EVENTS_ROW_COUNT; i++) {
    const level = eventLevels[(i - 1) % eventLevels.length];
    const message = `事件 ${String(i).padStart(4, "0")} · 状态更新`;
    const timestamp = 1735000000 + i * 7;
    const cell = b.leafCell(i, encodeRecord([null, level, message, timestamp]));
    const nextCount = cells.length + 1;
    if (cells.length > 0 && total + cell.length + nextCount * 2 > capacity) {
      leafGroups.push({ cells, maxRowId: i - 1 });
      cells = [];
      total = 0;
    }
    cells.push(cell);
    total += cell.length;
  }
  if (cells.length > 0) leafGroups.push({ cells, maxRowId: EVENTS_ROW_COUNT });
  const leafPages = leafGroups.map(({ cells: pageCells }) => {
    const pg = b.nextPage++;
    b.setPage(pg, b.leafPage(pageCells));
    return pg;
  });
  const rootCells = leafGroups
    .slice(0, -1)
    .map(({ maxRowId }, idx) => ({ left: leafPages[idx], key: maxRowId }));
  b.setPage(4, b.interiorPage(rootCells, leafPages[leafPages.length - 1]));

  return b.toBytes();
}

/* ───────────────────────── 对外入口 ───────────────────────── */

export function generate(outDir) {
  const files = [
    {
      file: "email-sample.eml",
      data: buildEmailSample(),
      entry: {
        name: "邮件样例（eml）",
        file: "email-sample.eml",
        desc: "multipart/alternative：RFC 2047 中文主题、quoted-printable 纯文本与 HTML 双版本正文"
      }
    },
    {
      file: "email-rich.eml",
      data: buildEmailRich(),
      entry: {
        name: "图文邮件（eml）",
        file: "email-rich.eml",
        desc: "multipart/mixed 嵌套 multipart/related：cid 内联 PNG 图片与 RFC 2231 中文附件，附件可下载"
      }
    },
    {
      file: "notebook-sample.ipynb",
      data: buildNotebookSample(),
      entry: {
        name: "数据分析笔记本（ipynb）",
        file: "notebook-sample.ipynb",
        desc: "nbformat 4.5：Markdown、代码、原始单元格，含标准输出、计算结果、内联 PNG 图表与异常堆栈"
      }
    },
    {
      file: "sqlite-sample.sqlite",
      data: buildSqliteSample(),
      entry: {
        name: "示例数据库（sqlite）",
        file: "sqlite-sample.sqlite",
        desc: "users、products 与 events 三张表：整数主键、中文文本、浮点与 NULL 值；events 含 1200 行、跨多页 B-tree，用于演示每页 500 行的分页浏览"
      }
    }
  ];

  const entries = [];
  const logs = [];
  for (const item of files) {
    writeFileSync(join(outDir, item.file), item.data);
    entries.push(item.entry);
    logs.push([item.file, item.data.length]);
  }
  return { entries, logs };
}
