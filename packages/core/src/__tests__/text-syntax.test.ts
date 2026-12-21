import { describe, expect, it } from "vitest";
import { tokenizeTextLine, type TextToken } from "../index";

function tokensOf(line: string, language: Parameters<typeof tokenizeTextLine>[1]): TextToken[] {
  return tokenizeTextLine(line, language);
}

function spans(line: string, tokens: TextToken[], type: string): string[] {
  return tokens.filter(t => t.type === type).map(t => line.slice(t.start, t.end));
}

function expectNonOverlapping(line: string, tokens: TextToken[]): void {
  let pos = 0;
  for (const t of tokens) {
    expect(t.start).toBeGreaterThanOrEqual(pos);
    expect(t.end).toBeGreaterThan(t.start);
    expect(t.end).toBeLessThanOrEqual(line.length);
    pos = t.end;
  }
}

describe("按行语法高亮分词", () => {
  it("plain 返回空 token", () => {
    expect(tokensOf("hello", "plain")).toEqual([]);
  });

  it("JavaScript/TypeScript 高亮关键字、字符串、数字、注释并用 tab/模板字符串", () => {
    const line = "const n = 42; // 注释";
    const tokens = tokensOf(line, "javascript");
    expectNonOverlapping(line, tokens);
    expect(spans(line, tokens, "keyword")).toEqual(["const"]);
    expect(spans(line, tokens, "number")).toEqual(["42"]);
    expect(spans(line, tokens, "comment")).toEqual(["// 注释"]);

    const strLine = 'let s = "a\\"b"; let t = `x${1}`';
    const strTokens = tokensOf(strLine, "typescript");
    expectNonOverlapping(strLine, strTokens);
    expect(spans(strLine, strTokens, "string")).toEqual(['"a\\"b"', "`x${1}`"]);
    const tsLine = "interface Foo { type: string }";
    expect(spans(tsLine, tokensOf(tsLine, "typescript"), "keyword")).toEqual(["interface", "type"]);
    expect(spans(tsLine, tokensOf(tsLine, "typescript"), "literal")).toEqual(["string"]);

    const block = "/* block */ let x = true;";
    const blockTokens = tokensOf(block, "javascript");
    expectNonOverlapping(block, blockTokens);
    expect(spans(block, blockTokens, "comment")).toEqual(["/* block */"]);
    expect(spans(block, blockTokens, "literal")).toEqual(["true"]);
  });

  it("JSON 区分键与字符串值及字面量", () => {
    const line = '  "name": "demo", "count": 12, "ok": true, "nil": null';
    const tokens = tokensOf(line, "json");
    expectNonOverlapping(line, tokens);
    expect(spans(line, tokens, "key")).toEqual(['"name"', '"count"', '"ok"', '"nil"']);
    expect(spans(line, tokens, "string")).toEqual(['"demo"']);
    expect(spans(line, tokens, "number")).toEqual(["12"]);
    expect(spans(line, tokens, "literal")).toEqual(["true", "null"]);
    expect(spans(line, tokens, "punct")).toEqual([":", ",", ":", ",", ":", ",", ":"]);
  });

  it("INI 高亮节、键、值、字符串、数字、布尔与行内注释", () => {
    const section = "[server]";
    expect(spans(section, tokensOf(section, "ini"), "section")).toEqual(["[server]"]);
    const line = "port = 8080 ; comment";
    const tokens = tokensOf(line, "ini");
    expectNonOverlapping(line, tokens);
    expect(spans(line, tokens, "key")).toEqual(["port"]);
    expect(spans(line, tokens, "punct")).toEqual(["="]);
    expect(spans(line, tokens, "number")).toEqual(["8080"]);
    expect(spans(line, tokens, "comment")).toEqual(["; comment"]);

    const str = 'name = "demo"';
    expect(spans(str, tokensOf(str, "ini"), "string")).toEqual(['"demo"']);
    const bool = "enabled = true";
    expect(spans(bool, tokensOf(bool, "ini"), "literal")).toEqual(["true"]);
    const hash = "# 注释";
    expect(spans(hash, tokensOf(hash, "ini"), "comment")).toEqual(["# 注释"]);
    const color = "color=#fff";
    expect(spans(color, tokensOf(color, "ini"), "comment")).toEqual([]);
  });

  it("SQL 大小写不敏感高亮关键字、数字、字符串与注释", () => {
    const line = "SELECT * FROM users WHERE id = 1 -- find";
    const tokens = tokensOf(line, "sql");
    expectNonOverlapping(line, tokens);
    expect(spans(line, tokens, "keyword")).toEqual(["SELECT", "FROM", "WHERE"]);
    expect(spans(line, tokens, "number")).toEqual(["1"]);
    expect(spans(line, tokens, "comment")).toEqual(["-- find"]);
    const lower = "select 'x' from t where id is null";
    const lt = tokensOf(lower, "sql");
    expect(spans(lower, lt, "keyword").map(s => s.toLowerCase())).toEqual(["select", "from", "where", "is"]);
    expect(spans(lower, lt, "string")).toEqual(["'x'"]);
    expect(spans(lower, lt, "literal")).toEqual(["null"]);
  });

  it("日志行高亮级别词与时间戳", () => {
    const warn = "WARN  2026-12-17 00:07:00.334 #1234 [main]: caution";
    const wt = tokensOf(warn, "log");
    expectNonOverlapping(warn, wt);
    expect(spans(warn, wt, "level-warn")).toEqual(["WARN"]);
    expect(spans(warn, wt, "meta")).toEqual(["2026-12-17 00:07:00.334"]);

    const err = "[2026-01-01 12:00:00] [ERROR] boom";
    const et = tokensOf(err, "log");
    expectNonOverlapping(err, et);
    expect(spans(err, et, "level-error")).toEqual(["ERROR"]);
    expect(spans(err, et, "meta")).toEqual(["2026-01-01 12:00:00"]);

    expect(tokensOf("  plain continuation line", "log")).toEqual([]);
  });

  it("Python/Rust/Go/C/C++/Shell/PowerShell/Batch 等源码语言", () => {
    const py = 'def f(): return "x" # c';
    expect(spans(py, tokensOf(py, "python"), "keyword")).toEqual(["def", "return"]);
    expect(spans(py, tokensOf(py, "python"), "string")).toEqual(['"x"']);
    expect(spans(py, tokensOf(py, "python"), "comment")).toEqual(["# c"]);

    const triple = 's = """hello';
    const tt = tokensOf(triple, "python");
    expectNonOverlapping(triple, tt);
    expect(spans(triple, tt, "string")).toEqual(['"""hello']);

    const rs = "fn main() { let x = 10; }";
    const rt = tokensOf(rs, "rust");
    expect(spans(rs, rt, "keyword")).toEqual(["fn", "let"]);
    expect(spans(rs, rt, "number")).toEqual(["10"]);

    const go = "func main() { x := true }";
    const gt = tokensOf(go, "go");
    expect(spans(go, gt, "keyword")).toEqual(["func"]);
    expect(spans(go, gt, "literal")).toEqual(["true"]);

    const cpp = "#include <stdio.h> // hdr";
    const ct = tokensOf(cpp, "cpp");
    expectNonOverlapping(cpp, ct);
    expect(spans(cpp, ct, "keyword")).toEqual(["#include"]);
    expect(spans(cpp, ct, "comment")).toEqual(["// hdr"]);

    const sh = 'if [ -f x ]; then echo "ok"; fi # end';
    const st = tokensOf(sh, "shell");
    expect(spans(sh, st, "keyword")).toEqual(["if", "then", "echo", "fi"]);
    expect(spans(sh, st, "string")).toEqual(['"ok"']);
    expect(spans(sh, st, "comment")).toEqual(["# end"]);

    const ps = "if ($true) { Write-Host \"hi\" } # ps";
    const pt = tokensOf(ps, "powershell");
    expect(spans(ps, pt, "keyword")).toEqual(["if"]);
    expect(spans(ps, pt, "literal")).toEqual(["$true"]);
    expect(spans(ps, pt, "comment")).toEqual(["# ps"]);

    const bat = "@echo off";
    expect(spans(bat, tokensOf("@echo off", "batch"), "keyword")).toEqual(["echo"]);
    const batRem = "REM 注释";
    expect(spans(batRem, tokensOf(batRem, "batch"), "comment")).toEqual(["REM 注释"]);
    const batLine = "if exist file.txt echo ok";
    const bt = tokensOf(batLine, "batch");
    expect(spans(batLine, bt, "keyword")).toEqual(["if", "echo"]);
    expect(spans(batLine, bt, "literal")).toEqual(["exist"]);

    const vb = "If x Then ' comment";
    const vt = tokensOf(vb, "vb");
    expectNonOverlapping(vb, vt);
    expect(spans(vb, vt, "keyword")).toEqual(["If", "Then"]);
    expect(spans(vb, vt, "comment")).toEqual(["' comment"]);
  });

  it("Markup / CSS / YAML / Markdown 高亮", () => {
    const html = '<div class="a">x</div><!-- c -->';
    const ht = tokensOf(html, "markup");
    expectNonOverlapping(html, ht);
    expect(spans(html, ht, "tag")).toEqual(["div", "div"]);
    expect(spans(html, ht, "attr")).toEqual(["class"]);
    expect(spans(html, ht, "string")).toEqual(['"a"']);
    expect(spans(html, ht, "comment")).toEqual(["<!-- c -->"]);

    const css = ".btn:hover { color: #fff; width: 10px; }";
    const ct = tokensOf(css, "css");
    expectNonOverlapping(css, ct);
    expect(spans(css, ct, "key")).toEqual(["color", "width"]);
    expect(spans(css, ct, "number")).toEqual(["#fff", "10px"]);

    const yaml = "server:";
    expect(spans(yaml, tokensOf(yaml, "yaml"), "key")).toEqual(["server"]);
    const yamlVal = "  enabled: true # note";
    const yt = tokensOf(yamlVal, "yaml");
    expectNonOverlapping(yamlVal, yt);
    expect(spans(yamlVal, yt, "key")).toEqual(["enabled"]);
    expect(spans(yamlVal, yt, "literal")).toEqual(["true"]);
    expect(spans(yamlVal, yt, "comment")).toEqual(["# note"]);

    const md = "## Title";
    expect(spans(md, tokensOf(md, "markdown"), "heading")).toEqual(["## Title"]);
    const mdInline = "**bold** and `code` [x](http://a)";
    const mt = tokensOf(mdInline, "markdown");
    expectNonOverlapping(mdInline, mt);
    expect(spans(mdInline, mt, "keyword")).toEqual(["**bold**"]);
    expect(spans(mdInline, mt, "string")).toEqual(["`code`"]);
    expect(spans(mdInline, mt, "link")).toEqual(["[x](http://a)"]);
  });
});
