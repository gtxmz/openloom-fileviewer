import { detectLogHeader } from "./log";
import type { TextLanguage } from "./language";

export type TokenType =
  | "comment"
  | "string"
  | "number"
  | "keyword"
  | "literal"
  | "punct"
  | "section"
  | "key"
  | "meta"
  | "tag"
  | "attr"
  | "heading"
  | "link"
  | "level-error"
  | "level-warn"
  | "level-info"
  | "level-debug";

export interface TextToken {
  start: number;
  end: number;
  type: TokenType;
}

function pushToken(tokens: TextToken[], start: number, end: number, type: TokenType): void {
  if (end > start) tokens.push({ start, end, type });
}

function wordSet(source?: string, caseInsensitive?: boolean): Set<string> {
  const out = new Set<string>();
  if (!source) return out;
  const parts = source.split(/\s+/);
  for (const part of parts) {
    if (!part) continue;
    out.add(caseInsensitive ? part.toLowerCase() : part);
  }
  return out;
}

interface CodeSyntax {
  lineComments?: string[];
  blockComment?: [string, string];
  strings: string[];
  tripleStrings?: boolean;
  keywords: Set<string>;
  literals: Set<string>;
  caseInsensitive?: boolean;
  hashDirective?: boolean;
  batch?: boolean;
  jsx?: boolean;
}

interface CodeSyntaxInput {
  lineComments?: string[];
  blockComment?: [string, string];
  strings?: string[];
  tripleStrings?: boolean;
  keywords?: string;
  literals?: string;
  caseInsensitive?: boolean;
  hashDirective?: boolean;
  batch?: boolean;
  jsx?: boolean;
}

function codeSyntax(opts: CodeSyntaxInput): CodeSyntax {
  const ci = opts.caseInsensitive;
  return {
    lineComments: opts.lineComments,
    blockComment: opts.blockComment,
    strings: opts.strings ?? ['"', "'"],
    tripleStrings: opts.tripleStrings,
    keywords: wordSet(opts.keywords, ci),
    literals: wordSet(opts.literals, ci),
    caseInsensitive: ci,
    hashDirective: opts.hashDirective,
    batch: opts.batch,
    jsx: opts.jsx
  };
}

const JS_KEYWORDS =
  "async await break case catch class const continue debugger default delete do else export extends finally for from function get if import in instanceof let new of return set static super switch this throw try typeof var void while with yield";
const JS_LITERALS = "true false null undefined NaN Infinity";
const TS_KEYWORDS =
  JS_KEYWORDS +
  " abstract as asserts declare enum implements infer interface is keyof module namespace never override private protected public readonly satisfies type unique unknown";
const TS_LITERALS = JS_LITERALS + " any bigint boolean number object string symbol unknown";
const JAVA_KEYWORDS =
  "abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public record return sealed short static strictfp super switch synchronized this throw throws transient try var void volatile while yield permits";
const JAVA_LITERALS = "true false null";
const KOTLIN_KEYWORDS =
  "abstract actual annotation as break by catch class companion const constructor continue crossinline data delegate do dynamic else enum expect external final finally for fun get if import in infix init inline inner interface internal is lateinit noinline object open operator out override package private protected public reified return sealed set super suspend tailrec this throw try typealias typeof val var vararg when where while";
const KOTLIN_LITERALS = "true false null";
const PYTHON_KEYWORDS =
  "and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case";
const PYTHON_LITERALS = "True False None";
const GO_KEYWORDS =
  "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var";
const GO_LITERALS = "true false nil iota";
const RUST_KEYWORDS =
  "as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while";
const RUST_LITERALS = "true false";
const C_KEYWORDS =
  "auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while";
const C_LITERALS = "NULL true false";
const CPP_KEYWORDS =
  C_KEYWORDS +
  " alignas alignof and and_eq bitand bitor bool catch class compl concept consteval constexpr constinit const_cast co_await co_return co_yield decltype delete dynamic_cast explicit export friend mutable namespace new noexcept not not_eq nullptr operator or or_eq private protected public reinterpret_cast requires static_assert static_cast template this thread_local throw try typeid typename using virtual wchar_t xor xor_eq";
const CPP_LITERALS = "true false nullptr NULL";
const CSHARP_KEYWORDS =
  "abstract as base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new operator out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw try typeof uint ulong unchecked unsafe ushort using var virtual void volatile while async await record get set init nameof when";
const CSHARP_LITERALS = "true false null";
const PHP_KEYWORDS =
  "abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile eval exit extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new or print private protected public readonly require require_once return static switch throw trait try unset use var while xor yield";
const PHP_LITERALS = "true false null";
const RUBY_KEYWORDS =
  "alias and begin break case class def defined do else elsif end ensure for if in module next redo rescue retry return super then undef unless until when while yield require require_relative attr_accessor attr_reader attr_writer";
const RUBY_LITERALS = "true false nil self";
const SHELL_KEYWORDS =
  "if then else elif fi for while until do done case esac function in select time coproc return exit break continue local export readonly declare typeset unset shift source alias eval exec trap set test echo printf read";
const SHELL_LITERALS = "true false";
const POWERSHELL_KEYWORDS =
  "begin break catch class continue data define do dynamicparam else elseif end enum exit filter finally for foreach from function if in param process return switch throw trap try until using var while";
const POWERSHELL_LITERALS = "$true $false $null";
const BATCH_KEYWORDS =
  "echo set if else for in do call goto exit rem setlocal endlocal shift pause cls cd copy del move mkdir rmdir type start not defined errorlevel";
const BATCH_LITERALS = "exist defined errorlevel";
const VB_KEYWORDS =
  "dim as const set let sub function end if then else elseif for to step next each in while wend do loop until select case with property get public private shared static class module new byval byref optional";
const VB_LITERALS = "true false nothing null";
const SWIFT_KEYWORDS =
  "associatedtype class deinit enum extension fileprivate func import init inout internal let open operator private protocol public rethrows static struct subscript typealias var break case continue default defer do else fallthrough for guard if in repeat return throw switch where while as is super self Self try catch throws async await";
const SWIFT_LITERALS = "true false nil";
const DART_KEYWORDS =
  "abstract as assert async await break case catch class const continue covariant default deferred do dynamic else enum export extends extension external factory final finally for get hide if implements import in interface is late library mixin new on operator part required rethrow return set show static super switch sync this throw try typedef var void when while with yield";
const DART_LITERALS = "true false null";
const SCALA_KEYWORDS =
  "abstract case catch class def do else extends final finally for forSome if implicit import lazy match new object override package private protected return sealed super this throw trait try type val var while with yield";
const SCALA_LITERALS = "true false null";
const LUA_KEYWORDS =
  "and break do else elseif end for function goto if in local not or repeat return then until while";
const LUA_LITERALS = "true false nil";
const R_KEYWORDS =
  "if else repeat while function for in next break return library require";
const R_LITERALS = "TRUE FALSE NULL Inf NaN NA";
const PERL_KEYWORDS =
  "my our local sub if elsif else unless while until for foreach do last next redo return package use require no print say die warn eval length chomp chop split join grep map sort";
const PERL_LITERALS = "undef";
const SQL_KEYWORDS =
  "select from where join left right inner outer full on group by order having limit offset insert into values update set delete create alter drop table index view database schema primary key foreign references unique not default and or in is like between exists case when then else end as distinct union all asc desc count sum avg min max with truncate begin commit rollback transaction int integer bigint smallint tinyint varchar char text date datetime timestamp boolean decimal float double real blob add column constraint check grant revoke rename";
const SQL_LITERALS = "true false null";
const DOCKER_KEYWORDS =
  "FROM RUN CMD LABEL MAINTAINER EXPOSE ENV ADD COPY ENTRYPOINT VOLUME USER WORKDIR ARG ONBUILD STOPSIGNAL HEALTHCHECK SHELL AS";
const MAKEFILE_KEYWORDS =
  "ifeq ifneq ifdef ifndef else endif include define endef export override PHONY";
const CMAKE_KEYWORDS =
  "cmake_minimum_required project set unset option add_executable add_library add_subdirectory add_custom_command add_custom_target target_link_libraries target_include_directories target_compile_options target_compile_definitions find_package find_library find_program if elseif else endif foreach endforeach while endwhile function endfunction macro endmacro include install message configure_file file string list math get_filename_component mark_as_advanced";
const TERRAFORM_KEYWORDS =
  "resource data variable output locals module provider terraform backend required_providers for_each depends_on count dynamic lifecycle provisioner connection moved import";
const PROTOBUF_KEYWORDS =
  "syntax package import option message enum service rpc returns stream oneof map repeated optional required reserved extend extensions to max public weak group";
const GRAPHQL_KEYWORDS =
  "query mutation subscription fragment on schema scalar type interface union enum input directive extend implements repeatable";
const NIX_KEYWORDS =
  "let in with rec inherit if then else assert or import builtins derivation";
const ZIG_KEYWORDS =
  "const var fn pub struct enum union error if else while for switch break continue return defer try catch orelse and or comptime inline export extern test usingnamespace anytype asm async await suspend resume nosuspend naked callconv linksection align allowzero volatile packed";
const SOLIDITY_KEYWORDS =
  "pragma solidity contract interface library function modifier event error struct enum mapping import memory storage calldata public private internal external pure view payable returns return if else for while do break continue new emit revert require assert constructor fallback receive override virtual abstract is using unchecked immutable indexed";
const ASM_KEYWORDS =
  "mov movzx movsx add adc sub sbb mul imul div idiv inc dec neg not and or xor shl shr sar rol ror cmp test lea jmp je jne jz jnz jg jge jl jle ja jae jb jbe call ret push pop pusha popa nop int syscall sysenter leave section global extern public db dw dd dq dt resb resw resd proc endp end start byte word dword qword ptr offset";

const SYNTAX: Partial<Record<TextLanguage, CodeSyntax>> = {
  javascript: codeSyntax({
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    strings: ['"', "'", "`"],
    keywords: JS_KEYWORDS,
    literals: JS_LITERALS
  }),
  typescript: codeSyntax({
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    strings: ['"', "'", "`"],
    keywords: TS_KEYWORDS,
    literals: TS_LITERALS
  }),
  jsx: codeSyntax({
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    strings: ['"', "'", "`"],
    keywords: JS_KEYWORDS,
    literals: JS_LITERALS,
    jsx: true
  }),
  tsx: codeSyntax({
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    strings: ['"', "'", "`"],
    keywords: TS_KEYWORDS,
    literals: TS_LITERALS,
    jsx: true
  }),
  java: codeSyntax({
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    keywords: JAVA_KEYWORDS,
    literals: JAVA_LITERALS
  }),
  kotlin: codeSyntax({
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    keywords: KOTLIN_KEYWORDS,
    literals: KOTLIN_LITERALS
  }),
  groovy: codeSyntax({
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    keywords: JAVA_KEYWORDS + " def as in trait",
    literals: JAVA_LITERALS
  }),
  python: codeSyntax({
    lineComments: ["#"],
    strings: ['"', "'"],
    tripleStrings: true,
    keywords: PYTHON_KEYWORDS,
    literals: PYTHON_LITERALS
  }),
  go: codeSyntax({
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    strings: ['"', "'", "`"],
    keywords: GO_KEYWORDS,
    literals: GO_LITERALS
  }),
  rust: codeSyntax({
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    strings: ['"'],
    keywords: RUST_KEYWORDS,
    literals: RUST_LITERALS
  }),
  c: codeSyntax({
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    hashDirective: true,
    keywords: C_KEYWORDS,
    literals: C_LITERALS
  }),
  cpp: codeSyntax({
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    hashDirective: true,
    keywords: CPP_KEYWORDS,
    literals: CPP_LITERALS
  }),
  csharp: codeSyntax({
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    keywords: CSHARP_KEYWORDS,
    literals: CSHARP_LITERALS
  }),
  php: codeSyntax({
    lineComments: ["//", "#"],
    blockComment: ["/*", "*/"],
    keywords: PHP_KEYWORDS,
    literals: PHP_LITERALS
  }),
  ruby: codeSyntax({
    lineComments: ["#"],
    keywords: RUBY_KEYWORDS,
    literals: RUBY_LITERALS
  }),
  powershell: codeSyntax({
    lineComments: ["#"],
    blockComment: ["<#", "#>"],
    keywords: POWERSHELL_KEYWORDS,
    literals: POWERSHELL_LITERALS,
    caseInsensitive: true
  }),
  batch: codeSyntax({
    lineComments: ["::"],
    strings: ['"'],
    keywords: BATCH_KEYWORDS,
    literals: BATCH_LITERALS,
    caseInsensitive: true,
    batch: true
  }),
  vb: codeSyntax({
    lineComments: ["'"],
    strings: ['"'],
    keywords: VB_KEYWORDS,
    literals: VB_LITERALS,
    caseInsensitive: true
  }),
  swift: codeSyntax({
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    strings: ['"'],
    keywords: SWIFT_KEYWORDS,
    literals: SWIFT_LITERALS
  }),
  dart: codeSyntax({
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    keywords: DART_KEYWORDS,
    literals: DART_LITERALS
  }),
  scala: codeSyntax({
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    keywords: SCALA_KEYWORDS,
    literals: SCALA_LITERALS
  }),
  lua: codeSyntax({
    lineComments: ["--"],
    blockComment: ["--[[", "]]"],
    keywords: LUA_KEYWORDS,
    literals: LUA_LITERALS
  }),
  r: codeSyntax({
    lineComments: ["#"],
    keywords: R_KEYWORDS,
    literals: R_LITERALS
  }),
  perl: codeSyntax({
    lineComments: ["#"],
    keywords: PERL_KEYWORDS,
    literals: PERL_LITERALS
  }),
  sql: codeSyntax({
    lineComments: ["--", "#"],
    blockComment: ["/*", "*/"],
    strings: ['"', "'", "`"],
    keywords: SQL_KEYWORDS,
    literals: SQL_LITERALS,
    caseInsensitive: true
  }),
  dockerfile: codeSyntax({
    lineComments: ["#"],
    keywords: DOCKER_KEYWORDS,
    literals: "true false"
  }),
  makefile: codeSyntax({
    lineComments: ["#"],
    keywords: MAKEFILE_KEYWORDS,
    literals: "true false"
  }),
  cmake: codeSyntax({
    lineComments: ["#"],
    strings: ['"'],
    keywords: CMAKE_KEYWORDS,
    literals: "ON OFF TRUE FALSE YES NO NOTFOUND",
    caseInsensitive: true
  }),
  terraform: codeSyntax({
    lineComments: ["#", "//"],
    blockComment: ["/*", "*/"],
    strings: ['"'],
    keywords: TERRAFORM_KEYWORDS,
    literals: "true false null"
  }),
  protobuf: codeSyntax({
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    keywords: PROTOBUF_KEYWORDS,
    literals: "true false"
  }),
  graphql: codeSyntax({
    lineComments: ["#"],
    keywords: GRAPHQL_KEYWORDS,
    literals: "true false null"
  }),
  nix: codeSyntax({
    lineComments: ["#"],
    blockComment: ["/*", "*/"],
    strings: ['"'],
    keywords: NIX_KEYWORDS,
    literals: "true false null"
  }),
  zig: codeSyntax({
    lineComments: ["//"],
    keywords: ZIG_KEYWORDS,
    literals: "true false null undefined"
  }),
  solidity: codeSyntax({
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    keywords: SOLIDITY_KEYWORDS,
    literals: "true false"
  }),
  asm: codeSyntax({
    lineComments: [";", "#"],
    strings: ['"', "'"],
    keywords: ASM_KEYWORDS,
    caseInsensitive: true
  })
};

const NUMBER_RE = /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?|\.\d[\d_]*(?:[eE][+-]?\d+)?)(?:[uUlLfFdDnN]+)?/;

function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

function isIdentStart(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
}

function isIdentPart(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return (
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    (c >= 48 && c <= 57) ||
    c === 95 ||
    c === 36
  );
}

/** JSX / TSX 逐行分词时的跨行状态（是否位于开始标签属性内及属性表达式花括号深度） */
export interface JsxScanState {
  inTag: boolean;
  exprDepth: number;
}

export function createJsxScanState(): JsxScanState {
  return { inTag: false, exprDepth: 0 };
}

/** 行首状态编码（每行一个字节）：0 顶层、1 标签属性内、2+ 属性表达式内（花括号深度） */
export function encodeJsxState(state: JsxScanState): number {
  if (state.inTag && state.exprDepth > 0) return Math.min(255, 1 + state.exprDepth);
  return state.inTag ? 1 : 0;
}

export function decodeJsxState(mode: number): JsxScanState {
  if (mode >= 2) return { inTag: true, exprDepth: Math.min(254, mode - 1) };
  return { inTag: mode === 1, exprDepth: 0 };
}

const JSX_NAME_CHAR_RE = /[A-Za-z0-9_$:.\-]/;

interface JsxHead {
  /** 标签名起点（`<` 或 `</` 之后的位置） */
  nameStart: number;
  nameEnd: number;
}

interface JsxOpenFrame {
  inTag: boolean;
  exprDepth: number;
}

/** 排除泛型 `Array<T>` 与比较式 `a < b`：`<` 前紧邻非关键字标识符时不算 JSX 标签 */
function jsxPrevAllows(line: string, start: number, cfg: CodeSyntax): boolean {
  let p = start - 1;
  while (p >= 0 && (line.charAt(p) === " " || line.charAt(p) === "\t")) p--;
  if (p < 0) return true;
  if (!isIdentPart(line.charAt(p))) return true;
  let s = p;
  while (s > 0 && isIdentPart(line.charAt(s - 1))) s--;
  const word = line.slice(s, p + 1);
  return cfg.keywords.has(word) || cfg.literals.has(word);
}

function parseJsxHead(line: string, start: number, cfg: CodeSyntax): JsxHead | null {
  const len = line.length;
  const isClose = line.charAt(start + 1) === "/";
  if (!isClose && !jsxPrevAllows(line, start, cfg)) return null;
  const nameStart = start + (isClose ? 2 : 1);
  if (nameStart >= len) return null;
  if (line.charAt(nameStart) === ">") return { nameStart, nameEnd: nameStart };
  if (!isIdentStart(line.charAt(nameStart))) return null;
  let j = nameStart + 1;
  while (j < len && JSX_NAME_CHAR_RE.test(line.charAt(j))) j++;
  if (j < len) {
    const c = line.charAt(j);
    if (c !== ">" && c !== "/" && c !== " " && c !== "\t") return null;
  }
  return { nameStart, nameEnd: j };
}

function tokenizeCodeLine(line: string, cfg: CodeSyntax, jsxState?: JsxScanState): TextToken[] {
  const tokens: TextToken[] = [];
  const len = line.length;
  let i = 0;

  if (cfg.batch) {
    let s = 0;
    while (s < len && (line.charAt(s) === " " || line.charAt(s) === "\t")) s++;
    const tail = line.slice(s);
    if (tail.indexOf("::") === 0 || /^rem(?:\s|$)/i.test(tail)) {
      pushToken(tokens, s, len, "comment");
      return tokens;
    }
  }

  if (cfg.hashDirective) {
    const m = /^(\s*)(#[ \t]*[A-Za-z_][A-Za-z0-9_]*)/.exec(line);
    if (m) {
      pushToken(tokens, m[1].length, m[0].length, "keyword");
      i = m[0].length;
    }
  }

  const quoteSet = new Set(cfg.strings);
  const state = cfg.jsx ? jsxState ?? createJsxScanState() : null;
  const frames: JsxOpenFrame[] = [];
  const closeTag = (): void => {
    if (!state) return;
    const frame = frames.pop();
    if (frame) {
      state.inTag = frame.inTag;
      state.exprDepth = frame.exprDepth;
    } else {
      state.inTag = false;
      state.exprDepth = 0;
    }
  };

  while (i < len) {
    const ch = line.charAt(i);

    if (state && state.inTag && state.exprDepth === 0) {
      if (ch === " " || ch === "\t" || ch === "\r") {
        i++;
        continue;
      }
      if (ch === ">") {
        pushToken(tokens, i, i + 1, "punct");
        i++;
        closeTag();
        continue;
      }
      if (ch === "/" && line.charAt(i + 1) === ">") {
        pushToken(tokens, i, i + 2, "punct");
        i += 2;
        closeTag();
        continue;
      }
      if (ch === '"' || ch === "'") {
        let j = i + 1;
        while (j < len && line.charAt(j) !== ch) j++;
        if (j < len) j++;
        pushToken(tokens, i, j, "string");
        i = j;
        continue;
      }
      if (ch === "{") {
        pushToken(tokens, i, i + 1, "punct");
        i++;
        state.exprDepth = 1;
        continue;
      }
      if (ch === "=" || ch === "/" || ch === "<") {
        i++;
        continue;
      }
      if (isIdentStart(ch) || ch === "-") {
        let j = i + 1;
        while (
          j < len &&
          (isIdentPart(line.charAt(j)) || line.charAt(j) === "-" || line.charAt(j) === ":" || line.charAt(j) === ".")
        ) {
          j++;
        }
        pushToken(tokens, i, j, "attr");
        i = j;
        continue;
      }
      i++;
      continue;
    }

    if (cfg.lineComments) {
      for (let c = 0; c < cfg.lineComments.length; c++) {
        const prefix = cfg.lineComments[c];
        if (line.indexOf(prefix, i) === i) {
          pushToken(tokens, i, len, "comment");
          return tokens;
        }
      }
    }

    if (cfg.blockComment) {
      const open = cfg.blockComment[0];
      const close = cfg.blockComment[1];
      if (line.indexOf(open, i) === i) {
        const closeIdx = line.indexOf(close, i + open.length);
        const end = closeIdx >= 0 ? closeIdx + close.length : len;
        pushToken(tokens, i, end, "comment");
        i = end;
        continue;
      }
    }

    if (cfg.tripleStrings && (line.indexOf('"""', i) === i || line.indexOf("'''", i) === i)) {
      const quote3 = line.slice(i, i + 3);
      const closeIdx = line.indexOf(quote3, i + 3);
      const end = closeIdx >= 0 ? closeIdx + 3 : len;
      pushToken(tokens, i, end, "string");
      i = end;
      continue;
    }

    if (quoteSet.has(ch)) {
      let j = i + 1;
      let escaped = false;
      while (j < len) {
        const c = line.charAt(j);
        if (escaped) {
          escaped = false;
          j++;
          continue;
        }
        if (c === "\\") {
          escaped = true;
          j++;
          continue;
        }
        if (c === ch) {
          j++;
          break;
        }
        j++;
      }
      pushToken(tokens, i, j, "string");
      i = j;
      continue;
    }

    if (state && state.inTag) {
      if (ch === "{") {
        pushToken(tokens, i, i + 1, "punct");
        i++;
        state.exprDepth++;
        continue;
      }
      if (ch === "}") {
        pushToken(tokens, i, i + 1, "punct");
        i++;
        state.exprDepth = state.exprDepth > 1 ? state.exprDepth - 1 : 0;
        continue;
      }
    }

    if (state && ch === "<") {
      const head = parseJsxHead(line, i, cfg);
      if (head) {
        pushToken(tokens, i, head.nameStart, "punct");
        if (head.nameEnd > head.nameStart) pushToken(tokens, head.nameStart, head.nameEnd, "tag");
        const next = line.charAt(head.nameEnd);
        if (next === ">") {
          pushToken(tokens, head.nameEnd, head.nameEnd + 1, "punct");
          i = head.nameEnd + 1;
          continue;
        }
        if (next === "/" && line.charAt(head.nameEnd + 1) === ">") {
          pushToken(tokens, head.nameEnd, head.nameEnd + 2, "punct");
          i = head.nameEnd + 2;
          continue;
        }
        frames.push({ inTag: state.inTag, exprDepth: state.exprDepth });
        state.inTag = true;
        state.exprDepth = 0;
        i = head.nameEnd;
        continue;
      }
    }

    if (isDigit(ch) || (ch === "." && isDigit(line.charAt(i + 1)))) {
      const m = NUMBER_RE.exec(line.slice(i));
      if (m && m[0].length > 0) {
        pushToken(tokens, i, i + m[0].length, "number");
        i += m[0].length;
        continue;
      }
    }

    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < len && isIdentPart(line.charAt(j))) j++;
      const word = line.slice(i, j);
      const key = cfg.caseInsensitive ? word.toLowerCase() : word;
      if (cfg.keywords.has(key)) pushToken(tokens, i, j, "keyword");
      else if (cfg.literals.has(key)) pushToken(tokens, i, j, "literal");
      i = j;
      continue;
    }

    i++;
  }
  return tokens;
}

const SHELL_KEYWORD_SET = wordSet(SHELL_KEYWORDS);
const SHELL_LITERAL_SET = wordSet(SHELL_LITERALS);
/** 这些关键字之后仍期待命令（`if [ ... ]; then echo` 等） */
const SHELL_CMD_PREFIX_RE = /^(?:if|then|else|elif|while|until|do|time|coproc)$/;

function isShellPath(word: string): boolean {
  if (word.indexOf("/") >= 0 || word.indexOf("*") >= 0 || word.indexOf("?") >= 0) return true;
  if (word === "." || word === ".." || word === "~" || word.indexOf("~/") === 0) return true;
  return /^[A-Za-z0-9_@.-]*[A-Za-z0-9_@-]\.[A-Za-z][A-Za-z0-9]*$/.test(word);
}

function tokenizeShellLine(line: string): TextToken[] {
  const tokens: TextToken[] = [];
  const len = line.length;
  let i = 0;
  let expectCommand = true;
  let expectSubcommand = false;

  while (i < len) {
    const ch = line.charAt(i);

    if (ch === " " || ch === "\t" || ch === "\r") {
      i++;
      continue;
    }

    if (ch === "#") {
      pushToken(tokens, i, len, "comment");
      break;
    }

    if (ch === '"' || ch === "'" || ch === "`") {
      let j = i + 1;
      while (j < len) {
        const c = line.charAt(j);
        if (c === "\\" && ch !== "'") {
          j += 2;
          continue;
        }
        if (c === ch) {
          j++;
          break;
        }
        j++;
      }
      if (j > len) j = len;
      pushToken(tokens, i, j, "string");
      i = j;
      expectCommand = false;
      expectSubcommand = false;
      continue;
    }

    if (ch === "$") {
      if (line.charAt(i + 1) === "(") {
        let depth = 1;
        let j = i + 2;
        while (j < len && depth > 0) {
          const c = line.charAt(j);
          if (c === "(") depth++;
          else if (c === ")") depth--;
          j++;
        }
        pushToken(tokens, i, j, "meta");
        i = j;
        expectCommand = false;
        expectSubcommand = false;
        continue;
      }
      const m = /^\$(?:\{[^}]*\}|[A-Za-z_][A-Za-z0-9_]*|[0-9@#?$!*-])/.exec(line.slice(i));
      if (m && m[0].length > 0) {
        pushToken(tokens, i, i + m[0].length, "literal");
        i += m[0].length;
        expectCommand = false;
        expectSubcommand = false;
        continue;
      }
    }

    if ((ch === "|" && line.charAt(i + 1) === "|") || (ch === "&" && line.charAt(i + 1) === "&")) {
      pushToken(tokens, i, i + 2, "punct");
      i += 2;
      expectCommand = true;
      expectSubcommand = false;
      continue;
    }

    if (ch === "|" || ch === ";" || ch === "&") {
      pushToken(tokens, i, i + 1, "punct");
      i++;
      expectCommand = true;
      expectSubcommand = false;
      continue;
    }

    if (ch === ">" || ch === "<") {
      let j = i + 1;
      while (j < len && line.charAt(j) === ch) j++;
      if (ch === ">" && line.charAt(j) === "&") {
        j++;
        while (j < len && /[0-9-]/.test(line.charAt(j))) j++;
      }
      pushToken(tokens, i, j, "punct");
      i = j;
      continue;
    }

    let j = i;
    while (j < len) {
      const c = line.charAt(j);
      if (
        c === " " ||
        c === "\t" ||
        c === "\r" ||
        c === '"' ||
        c === "'" ||
        c === "`" ||
        c === "$" ||
        c === "|" ||
        c === ";" ||
        c === "&" ||
        c === ">" ||
        c === "<" ||
        c === "(" ||
        c === ")"
      ) {
        break;
      }
      j++;
    }

    if (j === i) {
      pushToken(tokens, i, i + 1, "punct");
      i++;
      continue;
    }

    const word = line.slice(i, j);
    const wordStart = i;
    i = j;

    const eq = word.indexOf("=");
    if (eq > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(word.slice(0, eq))) {
      pushToken(tokens, wordStart, wordStart + eq, "attr");
      pushToken(tokens, wordStart + eq, wordStart + eq + 1, "punct");
      const val = word.slice(eq + 1);
      if (/^\d+(?:\.\d+)?$/.test(val)) pushToken(tokens, wordStart + eq + 1, i, "number");
      else if (val.length > 0) pushToken(tokens, wordStart + eq + 1, i, "string");
      expectSubcommand = false;
      continue;
    }

    if (word === "{" || word === "}" || word === "[" || word === "[[" || word === "]" || word === "]]") {
      pushToken(tokens, wordStart, i, "punct");
      if (word === "}" || word === "]" || word === "]]") {
        expectCommand = false;
        expectSubcommand = false;
      } else if (word === "[" || word === "[[") {
        expectCommand = false;
        expectSubcommand = false;
      }
      continue;
    }

    if (SHELL_LITERAL_SET.has(word)) {
      pushToken(tokens, wordStart, i, "literal");
      expectCommand = false;
      expectSubcommand = false;
      continue;
    }

    if (SHELL_KEYWORD_SET.has(word)) {
      pushToken(tokens, wordStart, i, "keyword");
      if (SHELL_CMD_PREFIX_RE.test(word)) {
        expectCommand = true;
        expectSubcommand = false;
      } else {
        expectCommand = false;
        expectSubcommand = false;
      }
      continue;
    }

    if (word.length > 1 && word.charAt(0) === "-") {
      pushToken(tokens, wordStart, i, "attr");
      continue;
    }

    if (expectCommand) {
      pushToken(tokens, wordStart, i, "keyword");
      expectCommand = false;
      expectSubcommand = true;
      continue;
    }

    if (expectSubcommand) {
      if (/^[A-Za-z][A-Za-z0-9:_-]*$/.test(word)) pushToken(tokens, wordStart, i, "attr");
      else if (isShellPath(word)) pushToken(tokens, wordStart, i, "string");
      expectSubcommand = false;
      continue;
    }

    if (isShellPath(word)) {
      pushToken(tokens, wordStart, i, "string");
      continue;
    }

    if (/^\d+(?:\.\d+)?$/.test(word)) {
      pushToken(tokens, wordStart, i, "number");
      continue;
    }
  }
  return tokens;
}

function tokenizeJsonLine(line: string): TextToken[] {
  const tokens: TextToken[] = [];
  const len = line.length;
  let i = 0;
  const punctChars = "{}[],:";
  while (i < len) {
    const ch = line.charAt(i);
    if (ch === '"') {
      let j = i + 1;
      let escaped = false;
      while (j < len) {
        const c = line.charAt(j);
        if (escaped) {
          escaped = false;
          j++;
          continue;
        }
        if (c === "\\") {
          escaped = true;
          j++;
          continue;
        }
        if (c === '"') {
          j++;
          break;
        }
        j++;
      }
      let k = j;
      while (k < len && (line.charAt(k) === " " || line.charAt(k) === "\t" || line.charAt(k) === "\r")) k++;
      pushToken(tokens, i, j, line.charAt(k) === ":" ? "key" : "string");
      i = j;
      continue;
    }
    if (ch === "-" || isDigit(ch)) {
      const m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(line.slice(i));
      if (m && m[0].length > 0) {
        pushToken(tokens, i, i + m[0].length, "number");
        i += m[0].length;
        continue;
      }
    }
    if (
      (line.indexOf("true", i) === i || line.indexOf("false", i) === i || line.indexOf("null", i) === i) &&
      !isIdentPart(line.charAt(i + 4)) &&
      !isIdentPart(line.charAt(i + 5))
    ) {
      const word = line.indexOf("true", i) === i ? "true" : line.indexOf("false", i) === i ? "false" : "null";
      pushToken(tokens, i, i + word.length, "literal");
      i += word.length;
      continue;
    }
    if (punctChars.indexOf(ch) >= 0) {
      pushToken(tokens, i, i + 1, "punct");
      i++;
      continue;
    }
    i++;
  }
  return tokens;
}

function tokenizeIniLine(line: string): TextToken[] {
  const tokens: TextToken[] = [];
  const len = line.length;
  let start = 0;
  while (start < len && (line.charAt(start) === " " || line.charAt(start) === "\t")) start++;
  if (start >= len) return tokens;
  const first = line.charAt(start);
  if (first === ";" || first === "#") {
    pushToken(tokens, start, len, "comment");
    return tokens;
  }
  if (first === "[") {
    const close = line.indexOf("]", start + 1);
    if (close >= 0) {
      pushToken(tokens, start, close + 1, "section");
      return tokens;
    }
  }
  let sep = -1;
  let quote = "";
  for (let i = start; i < len; i++) {
    const c = line.charAt(i);
    if (quote) {
      if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      continue;
    }
    if (c === "=" || c === ":") {
      sep = i;
      break;
    }
  }
  if (sep < 0) return tokens;
  let keyEnd = sep;
  while (keyEnd > start && (line.charAt(keyEnd - 1) === " " || line.charAt(keyEnd - 1) === "\t")) keyEnd--;
  pushToken(tokens, start, keyEnd, "key");
  pushToken(tokens, sep, sep + 1, "punct");

  let i = sep + 1;
  while (i < len) {
    const c = line.charAt(i);
    if ((c === ";" || c === "#") && i > sep + 1) {
      const prev = line.charAt(i - 1);
      if (prev === " " || prev === "\t") {
        pushToken(tokens, i, len, "comment");
        break;
      }
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      let escaped = false;
      while (j < len) {
        const d = line.charAt(j);
        if (escaped) {
          escaped = false;
          j++;
          continue;
        }
        if (d === "\\") {
          escaped = true;
          j++;
          continue;
        }
        if (d === c) {
          j++;
          break;
        }
        j++;
      }
      pushToken(tokens, i, j, "string");
      i = j;
      continue;
    }
    if (isDigit(c) || ((c === "-" || c === ".") && isDigit(line.charAt(i + 1)))) {
      const prev = i > 0 ? line.charAt(i - 1) : " ";
      if (!isIdentPart(prev) && prev !== ".") {
        const m = /^-?(?:\d+(?:\.\d+)?|\.\d+)/.exec(line.slice(i));
        if (m && m[0].length > 0) {
          pushToken(tokens, i, i + m[0].length, "number");
          i += m[0].length;
          continue;
        }
      }
    }
    if (isIdentStart(c)) {
      let j = i + 1;
      while (j < len && isIdentPart(line.charAt(j))) j++;
      const lower = line.slice(i, j).toLowerCase();
      if (
        lower === "true" ||
        lower === "false" ||
        lower === "yes" ||
        lower === "no" ||
        lower === "on" ||
        lower === "off" ||
        lower === "null" ||
        lower === "none"
      ) {
        pushToken(tokens, i, j, "literal");
      }
      i = j;
      continue;
    }
    i++;
  }
  return tokens;
}

function tokenizeYamlLine(line: string): TextToken[] {
  const tokens: TextToken[] = [];
  const len = line.length;
  let i = 0;
  while (i < len && (line.charAt(i) === " " || line.charAt(i) === "\t")) i++;
  if (i >= len) return tokens;
  if (line.charAt(i) === "#") {
    pushToken(tokens, i, len, "comment");
    return tokens;
  }
  const rest = line.slice(i);
  if (rest.indexOf("---") === 0 || rest.indexOf("...") === 0) {
    pushToken(tokens, i, i + 3, "meta");
    return tokens;
  }
  if (line.charAt(i) === "-" && (i + 1 >= len || line.charAt(i + 1) === " " || line.charAt(i + 1) === "\t")) {
    pushToken(tokens, i, i + 1, "punct");
    i++;
    while (i < len && (line.charAt(i) === " " || line.charAt(i) === "\t")) i++;
  }
  const keyMatch = /^([^:#\n][^:#\n]*?)(\s*:)(?=\s|$)/.exec(line.slice(i));
  if (keyMatch) {
    const keyText = keyMatch[1];
    const rawKey = keyText.replace(/\s+$/, "");
    if (rawKey.length > 0 && rawKey.indexOf("?") !== 0) {
      const keyStart = i + keyText.length - rawKey.length;
      pushToken(tokens, keyStart, keyStart + rawKey.length, "key");
      const colonPos = i + keyMatch[0].length - 1;
      pushToken(tokens, colonPos, colonPos + 1, "punct");
      i = colonPos + 1;
    }
  }
  // 值区域：注释、字符串、数字、布尔/null 与锚点/标签
  while (i < len) {
    const c = line.charAt(i);
    if (c === "#" && (i === 0 || /\s/.test(line.charAt(i - 1)))) {
      pushToken(tokens, i, len, "comment");
      break;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      let escaped = false;
      while (j < len) {
        const d = line.charAt(j);
        if (escaped) {
          escaped = false;
          j++;
          continue;
        }
        if (d === "\\") {
          escaped = true;
          j++;
          continue;
        }
        if (d === c) {
          j++;
          break;
        }
        j++;
      }
      pushToken(tokens, i, j, "string");
      i = j;
      continue;
    }
    if (c === "&" || c === "*" || c === "!") {
      let j = i + 1;
      while (j < len && !/\s/.test(line.charAt(j))) j++;
      pushToken(tokens, i, j, "keyword");
      i = j;
      continue;
    }
    if (isDigit(c) || (c === "-" && isDigit(line.charAt(i + 1)))) {
      const prev = i > 0 ? line.charAt(i - 1) : " ";
      if (!isIdentPart(prev)) {
        const m = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(line.slice(i));
        if (m && m[0].length > 0) {
          pushToken(tokens, i, i + m[0].length, "number");
          i += m[0].length;
          continue;
        }
      }
    }
    if (isIdentStart(c)) {
      let j = i + 1;
      while (j < len && isIdentPart(line.charAt(j))) j++;
      const lower = line.slice(i, j).toLowerCase();
      if (
        lower === "true" ||
        lower === "false" ||
        lower === "null" ||
        lower === "yes" ||
        lower === "no" ||
        lower === "on" ||
        lower === "off" ||
        lower === "~"
      ) {
        pushToken(tokens, i, j, "literal");
      }
      i = j;
      continue;
    }
    i++;
  }
  return tokens;
}

function tokenizeLogLine(line: string): TextToken[] {
  const tokens: TextToken[] = [];
  const header = detectLogHeader(line);
  if (!header) return tokens;
  let type: TokenType = "level-debug";
  if (header.level === 5) type = "level-error";
  else if (header.level === 4) type = "level-warn";
  else if (header.level === 3) type = "level-info";
  pushToken(tokens, header.wordStart, header.wordEnd, type);
  const ts = /\d{4}[-/]\d{1,2}[-/]\d{1,2}[ T]\d{2}:\d{2}(?::\d{2})?(?:[.,]\d+)?/.exec(line);
  if (ts) pushToken(tokens, ts.index, ts.index + ts[0].length, "meta");
  tokens.sort((a, b) => a.start - b.start);
  return tokens;
}

function tokenizeCssLine(line: string): TextToken[] {
  const tokens: TextToken[] = [];
  const len = line.length;
  let i = 0;
  while (i < len) {
    const ch = line.charAt(i);
    if (line.indexOf("/*", i) === i) {
      const close = line.indexOf("*/", i + 2);
      const end = close >= 0 ? close + 2 : len;
      pushToken(tokens, i, end, "comment");
      i = end;
      continue;
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      let escaped = false;
      while (j < len) {
        const c = line.charAt(j);
        if (escaped) {
          escaped = false;
          j++;
          continue;
        }
        if (c === "\\") {
          escaped = true;
          j++;
          continue;
        }
        if (c === ch) {
          j++;
          break;
        }
        j++;
      }
      pushToken(tokens, i, j, "string");
      i = j;
      continue;
    }
    if (ch === "@") {
      const m = /^@[A-Za-z-]+/.exec(line.slice(i));
      if (m) {
        pushToken(tokens, i, i + m[0].length, "keyword");
        i += m[0].length;
        continue;
      }
    }
    if (ch === "!" && /^!important\b/i.test(line.slice(i))) {
      pushToken(tokens, i, i + 10, "keyword");
      i += 10;
      continue;
    }
    if (ch === "#") {
      const m = /^#[0-9a-fA-F]{3,8}\b/.exec(line.slice(i));
      if (m) {
        pushToken(tokens, i, i + m[0].length, "number");
        i += m[0].length;
        continue;
      }
    }
    if (isDigit(ch) || (ch === "." && isDigit(line.charAt(i + 1)))) {
      const prev = i > 0 ? line.charAt(i - 1) : " ";
      if (!isIdentPart(prev)) {
        const m = /^(?:\d+(?:\.\d+)?|\.\d+)(?:px|em|rem|%|vh|vw|vmin|vmax|s|ms|deg|turn|fr|pt|cm|mm|in)?/.exec(line.slice(i));
        if (m && m[0].length > 0) {
          pushToken(tokens, i, i + m[0].length, "number");
          i += m[0].length;
          continue;
        }
      }
    }
    if (isIdentStart(ch) || (ch === "-" && line.charAt(i + 1) === "-")) {
      let j = i + 1;
      if (ch === "-") {
        j = i + 2;
        while (j < len && (isIdentPart(line.charAt(j)) || line.charAt(j) === "-")) j++;
      } else {
        while (j < len && (isIdentPart(line.charAt(j)) || line.charAt(j) === "-")) j++;
      }
      let k = j;
      while (k < len && (line.charAt(k) === " " || line.charAt(k) === "\t")) k++;
      if (line.charAt(k) === ":" && line.charAt(k + 1) !== ":") {
        let p = i - 1;
        while (p >= 0 && (line.charAt(p) === " " || line.charAt(p) === "\t")) p--;
        if (p < 0 || line.charAt(p) === "{" || line.charAt(p) === ";") {
          pushToken(tokens, i, j, "key");
        }
      }
      i = j;
      continue;
    }
    i++;
  }
  return tokens;
}

function tokenizeMarkupLine(line: string): TextToken[] {
  const tokens: TextToken[] = [];
  const len = line.length;
  let i = 0;
  while (i < len) {
    const ch = line.charAt(i);
    if (line.indexOf("<!--", i) === i) {
      const close = line.indexOf("-->", i + 4);
      const end = close >= 0 ? close + 3 : len;
      pushToken(tokens, i, end, "comment");
      i = end;
      continue;
    }
    if (ch === "<") {
      let j = i + 1;
      if (line.charAt(j) === "/") j++;
      const nameStart = j;
      if (line.charAt(j) === "!" || line.charAt(j) === "?") {
        const close = line.indexOf(">", j);
        const end = close >= 0 ? close + 1 : len;
        pushToken(tokens, i, end, "meta");
        i = end;
        continue;
      }
      while (j < len && /[A-Za-z0-9_:.\-]/.test(line.charAt(j))) j++;
      if (j === nameStart) {
        i++;
        continue;
      }
      pushToken(tokens, i, nameStart, "punct");
      pushToken(tokens, nameStart, j, "tag");
      while (j < len) {
        const c = line.charAt(j);
        if (c === "/" && line.charAt(j + 1) === ">") {
          pushToken(tokens, j, j + 2, "punct");
          j += 2;
          break;
        }
        if (c === ">") {
          pushToken(tokens, j, j + 1, "punct");
          j++;
          break;
        }
        if (c === '"' || c === "'") {
          let k = j + 1;
          while (k < len) {
            const d = line.charAt(k);
            if (d === c) {
              k++;
              break;
            }
            k++;
          }
          pushToken(tokens, j, k, "string");
          j = k;
          continue;
        }
        if (/[A-Za-z_:@\-]/.test(c)) {
          let k = j + 1;
          while (k < len && /[A-Za-z0-9_:.\-]/.test(line.charAt(k))) k++;
          pushToken(tokens, j, k, "attr");
          j = k;
          continue;
        }
        j++;
      }
      i = j;
      continue;
    }
    if (ch === "&") {
      const m = /^&(?:[A-Za-z][A-Za-z0-9]*|#\d+|#x[0-9A-Fa-f]+);/.exec(line.slice(i));
      if (m) {
        pushToken(tokens, i, i + m[0].length, "literal");
        i += m[0].length;
        continue;
      }
    }
    i++;
  }
  return tokens;
}

function tokenizeMarkdownLine(line: string): TextToken[] {
  const tokens: TextToken[] = [];
  const len = line.length;
  let start = 0;
  while (start < len && line.charAt(start) === " ") start++;
  const trimmed = line.slice(start);
  if (trimmed.indexOf("```") === 0 || trimmed.indexOf("~~~") === 0) {
    pushToken(tokens, start, len, "meta");
    return tokens;
  }
  if (/^#{1,6}(?:\s|$)/.test(trimmed)) {
    pushToken(tokens, start, len, "heading");
    return tokens;
  }
  if (trimmed.charAt(0) === ">") {
    pushToken(tokens, start, start + 1, "meta");
  } else {
    const list = /^(?:[-*+]|\d+\.)\s+/.exec(trimmed);
    if (list) pushToken(tokens, start, start + list[0].length - 1, "keyword");
  }
  const inline = /`[^`]*`|\*\*[^*]+\*\*|__[^_]+__|\[[^\]]*\]\([^)]*\)/g;
  let m: RegExpExecArray | null;
  while ((m = inline.exec(line)) !== null) {
    const text = m[0];
    let type: TokenType = "keyword";
    if (text.charAt(0) === "`") type = "string";
    else if (text.charAt(0) === "[") type = "link";
    pushToken(tokens, m.index, m.index + text.length, type);
  }
  return tokens;
}

/** Vue SFC 行分词使用的语言与块状态 */
export type VueBlockLanguage = "markup" | "javascript" | "typescript" | "css";

export interface VueBlockState {
  block: "template" | "script" | "style";
  scriptTs: boolean;
}

const VUE_OPEN_RE = /^<(script|style)\b([^>]*)>/i;
const VUE_LANG_ATTR_RE = /\blang\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
const VUE_SCRIPT_CLOSE_RE = /<\/script\s*>/i;
const VUE_STYLE_CLOSE_RE = /<\/style\s*>/i;

export function createVueBlockState(): VueBlockState {
  return { block: "template", scriptTs: false };
}

/** 按行推进 Vue SFC 顶层块状态，返回该行应使用的行内分词语言 */
export function advanceVueBlock(line: string, state: VueBlockState): VueBlockLanguage {
  if (state.block !== "template") {
    const closeRe = state.block === "script" ? VUE_SCRIPT_CLOSE_RE : VUE_STYLE_CLOSE_RE;
    if (closeRe.test(line)) {
      state.block = "template";
      state.scriptTs = false;
      return "markup";
    }
    if (state.block === "script") return state.scriptTs ? "typescript" : "javascript";
    return "css";
  }
  const head = line.replace(/^\s+/, "");
  const open = VUE_OPEN_RE.exec(head);
  if (open) {
    const kind = open[1].toLowerCase() as "script" | "style";
    const closeRe = kind === "script" ? VUE_SCRIPT_CLOSE_RE : VUE_STYLE_CLOSE_RE;
    // 同行闭合的块整行按标记分词，不进入块内状态
    if (closeRe.test(line)) return "markup";
    state.block = kind;
    state.scriptTs = false;
    if (kind === "script") {
      const m = VUE_LANG_ATTR_RE.exec(open[2]);
      const raw = m ? m[1] ?? m[2] ?? m[3] ?? "" : "";
      state.scriptTs = /^(?:ts|tsx|typescript)$/i.test(raw.trim());
    }
  }
  return "markup";
}

export function vueBlockMode(language: VueBlockLanguage): number {
  if (language === "javascript") return 1;
  if (language === "typescript") return 2;
  if (language === "css") return 3;
  return 0;
}

export function vueBlockLanguage(mode: number): "markup" | "javascript" | "typescript" | "css" {
  if (mode === 1) return "javascript";
  if (mode === 2) return "typescript";
  if (mode === 3) return "css";
  return "markup";
}

/** 按行做轻量语法/日志高亮分词；返回的 token 互不重叠并按起始位置升序 */
export function tokenizeTextLine(line: string, language: TextLanguage, jsxState?: JsxScanState): TextToken[] {
  if (!line || language === "plain" || language === "ini" || language === "json") {
    if (!line) return [];
    if (language === "ini") return tokenizeIniLine(line);
    if (language === "json") return tokenizeJsonLine(line);
    return [];
  }
  if (language === "log") return tokenizeLogLine(line);
  if (language === "shell") return tokenizeShellLine(line);
  if (language === "sql" || language === "dockerfile" || language === "makefile") {
    const cfg = SYNTAX[language];
    return cfg ? tokenizeCodeLine(line, cfg) : [];
  }
  if (language === "css") return tokenizeCssLine(line);
  if (language === "markup" || language === "vue") return tokenizeMarkupLine(line);
  if (language === "yaml") return tokenizeYamlLine(line);
  if (language === "markdown") return tokenizeMarkdownLine(line);
  const cfg = SYNTAX[language];
  return cfg ? tokenizeCodeLine(line, cfg, jsxState) : [];
}
