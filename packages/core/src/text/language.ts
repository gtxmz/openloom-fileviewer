/** 文本预览支持的语法/高亮语言 */
export type TextLanguage =
  | "plain"
  | "ini"
  | "json"
  | "sql"
  | "log"
  | "javascript"
  | "typescript"
  | "jsx"
  | "tsx"
  | "java"
  | "kotlin"
  | "groovy"
  | "python"
  | "go"
  | "rust"
  | "c"
  | "cpp"
  | "csharp"
  | "php"
  | "ruby"
  | "shell"
  | "powershell"
  | "batch"
  | "vb"
  | "swift"
  | "dart"
  | "scala"
  | "lua"
  | "r"
  | "perl"
  | "css"
  | "markup"
  | "vue"
  | "yaml"
  | "markdown"
  | "dockerfile"
  | "makefile"
  | "cmake"
  | "terraform"
  | "protobuf"
  | "graphql"
  | "nix"
  | "zig"
  | "solidity"
  | "asm";

export const TEXT_LANGUAGE_LABELS: Record<TextLanguage, string> = {
  plain: "纯文本",
  ini: "INI / 配置",
  json: "JSON",
  sql: "SQL",
  log: "日志",
  javascript: "JavaScript",
  typescript: "TypeScript",
  jsx: "JSX",
  tsx: "TSX",
  java: "Java",
  kotlin: "Kotlin",
  groovy: "Groovy",
  python: "Python",
  go: "Go",
  rust: "Rust",
  c: "C",
  cpp: "C++",
  csharp: "C#",
  php: "PHP",
  ruby: "Ruby",
  shell: "Shell",
  powershell: "PowerShell",
  batch: "Batch",
  vb: "Visual Basic",
  swift: "Swift",
  dart: "Dart",
  scala: "Scala",
  lua: "Lua",
  r: "R",
  perl: "Perl",
  css: "CSS",
  markup: "HTML / XML",
  vue: "Vue",
  yaml: "YAML",
  markdown: "Markdown",
  dockerfile: "Dockerfile",
  makefile: "Makefile",
  cmake: "CMake",
  terraform: "Terraform / HCL",
  protobuf: "Protobuf",
  graphql: "GraphQL",
  nix: "Nix",
  zig: "Zig",
  solidity: "Solidity",
  asm: "Assembly"
};

/** 文本后缀 → 语言映射（同时作为 textPlugin.formats 的唯一来源；svg 等由专用插件处理的后缀不在其中） */
export const EXT_LANGUAGE_MAP: Record<string, TextLanguage> = {
  txt: "plain",
  text: "plain",
  tsv: "plain",
  rst: "plain",

  ini: "ini",
  cfg: "ini",
  conf: "ini",
  properties: "ini",
  toml: "ini",
  env: "ini",
  prefs: "ini",
  editorconfig: "ini",

  json: "json",
  jsonc: "json",
  json5: "json",
  geojson: "json",
  webmanifest: "json",
  ndjson: "json",
  jsonl: "json",

  sql: "sql",
  log: "log",

  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  cjs: "javascript",
  ts: "typescript",
  tsx: "tsx",
  mts: "typescript",
  cts: "typescript",

  java: "java",
  kt: "kotlin",
  kts: "kotlin",
  groovy: "groovy",
  gradle: "groovy",

  py: "python",
  pyw: "python",
  pyi: "python",
  go: "go",
  rs: "rust",

  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  hxx: "cpp",
  ino: "cpp",

  cs: "csharp",
  php: "php",
  phtml: "php",
  rb: "ruby",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  ksh: "shell",
  ps1: "powershell",
  psm1: "powershell",
  psd1: "powershell",
  bat: "batch",
  cmd: "batch",
  vb: "vb",
  vbs: "vb",
  bas: "vb",
  swift: "swift",
  dart: "dart",
  scala: "scala",
  sc: "scala",
  lua: "lua",
  r: "r",
  perl: "perl",
  pl: "perl",
  pm: "perl",

  css: "css",
  scss: "css",
  sass: "css",
  less: "css",

  html: "markup",
  htm: "markup",
  xhtml: "markup",
  xml: "markup",
  xsl: "markup",
  xslt: "markup",
  xsd: "markup",
  vue: "vue",
  svelte: "markup",
  xaml: "markup",
  csproj: "markup",
  vbproj: "markup",
  fsproj: "markup",
  props: "markup",
  targets: "markup",
  plist: "markup",

  yaml: "yaml",
  yml: "yaml",
  md: "markdown",
  markdown: "markdown",
  mdx: "markdown",

  dockerfile: "dockerfile",
  mk: "makefile",
  mak: "makefile",
  make: "makefile",

  cmake: "cmake",
  tf: "terraform",
  tfvars: "terraform",
  hcl: "terraform",
  proto: "protobuf",
  graphql: "graphql",
  gql: "graphql",
  nix: "nix",
  zig: "zig",
  sol: "solidity",
  asm: "asm",
  s: "asm",
  nasm: "asm",
  reg: "ini",
  bzl: "python"
};

export const TEXT_EXTENSIONS: readonly string[] = Object.keys(EXT_LANGUAGE_MAP);

function baseName(name: string | undefined): string {
  if (!name) return "";
  const normalized = name.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  return (idx >= 0 ? normalized.slice(idx + 1) : normalized).toLowerCase();
}

function leadingWhitespaceLength(line: string): number {
  let i = 0;
  while (i < line.length && (line.charCodeAt(i) === 32 || line.charCodeAt(i) === 9)) i++;
  return i;
}

function looksLikeJsonContent(text: string): boolean {
  let i = 0;
  while (i < text.length && /\s/.test(text.charAt(i))) i++;
  if (i >= text.length) return false;
  const first = text.charAt(i);
  if (first !== "{" && first !== "[") return false;
  // 跳过开口符后的空白，确认后续字符符合 JSON 常见起始形态，避免把 `[WARN]` 等日志当成 JSON
  let j = i + 1;
  while (j < text.length && /\s/.test(text.charAt(j))) j++;
  if (j >= text.length) return true;
  const next = text.charAt(j);
  if (first === "{") return next === '"' || next === "}";
  return next === '"' || next === "[" || next === "]" || next === "{" || next === "-" || (next >= "0" && next <= "9") || next === "t" || next === "f" || next === "n";
}

function looksLikeLogContent(text: string): boolean {
  const sample = text.length > 4000 ? text.slice(0, 4000) : text;
  const lines = sample.split("\n");
  let checked = 0;
  let hits = 0;
  for (let i = 0; i < lines.length && checked < 12; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    checked++;
    if (detectLogLine(line)) hits++;
  }
  return hits >= 1;
}

// 与 log.ts 的日志头口径保持一致，但内容嗅探要求级别词大写，避免把普通英文句子误判为日志
const LOG_LINE_RE = new RegExp(
  "^(?:\\s*(?:TRACE|DEBUG|INFO|NOTICE|WARN|WARNING|ERROR|FATAL|SEVERE|CRITICAL)(?=\\s|:|-|$)|" +
    "\\s*(?:\\[[^\\]]*\\]\\s*)*\\[(?:TRACE|DEBUG|INFO|NOTICE|WARN|WARNING|ERROR|FATAL|SEVERE|CRITICAL)\\]|" +
    "\\s*\\[?\\d{4}[-/]\\d{1,2}[-/]\\d{1,2}[T ]\\d{2}:\\d{2}(?::\\d{2})?[^\\]]*\\]?\\s+(?:\\[)?(?:TRACE|DEBUG|INFO|NOTICE|WARN|WARNING|ERROR|FATAL|SEVERE|CRITICAL)(?=\\s|\\]|:|-|$))"
);

function detectLogLine(line: string): boolean {
  return LOG_LINE_RE.test(line.length > 220 ? line.slice(0, 220) : line);
}

function looksLikeMarkupContent(text: string): boolean {
  let i = 0;
  while (i < text.length && /\s/.test(text.charAt(i))) i++;
  if (i >= text.length || text.charAt(i) !== "<") return false;
  const head = text.slice(i, i + 64).toLowerCase();
  return (
    head.indexOf("<?xml") === 0 ||
    head.indexOf("<!doctype html") === 0 ||
    head.indexOf("<html") === 0 ||
    head.indexOf("<svg") === 0 ||
    head.indexOf("<!doctype ") === 0
  );
}

function looksLikeIniContent(text: string): boolean {
  const sample = text.length > 4000 ? text.slice(0, 4000) : text;
  const lines = sample.split("\n");
  let sections = 0;
  let assignments = 0;
  let examined = 0;
  for (let i = 0; i < lines.length && examined < 60; i++) {
    const raw = lines[i];
    const trimmed = raw.slice(leadingWhitespaceLength(raw));
    if (!trimmed || trimmed.charAt(0) === "#" || trimmed.charAt(0) === ";") continue;
    examined++;
    if (/^\[[^\]]+\]\s*$/.test(trimmed)) {
      sections++;
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_.\-]*\s*[:=]\s*[^=]/.test(trimmed) && trimmed.indexOf("{") < 0 && trimmed.indexOf(";") !== trimmed.length - 1) {
      assignments++;
    }
  }
  return sections >= 1 || assignments >= 2;
}

function sniffContent(text: string, allowIni: boolean): TextLanguage {
  const trimmed = text.replace(/^\ufeff/, "");
  const head = trimmed.slice(0, 200);
  if (head.indexOf("#!") === 0) {
    const shebang = head.split("\n")[0].toLowerCase();
    if (/\bnode\b/.test(shebang)) return "javascript";
    if (/\bpython[0-9.]*/.test(shebang)) return "python";
    if (/\b(ba|z|k)?sh\b/.test(shebang)) return "shell";
    if (/\bruby\b/.test(shebang)) return "ruby";
    if (/\bperl\b/.test(shebang)) return "perl";
    if (/\bphp\b/.test(shebang)) return "php";
    if (/\bpwsh\b/.test(shebang)) return "powershell";
  }
  if (looksLikeMarkupContent(trimmed)) return "markup";
  if (looksLikeLogContent(trimmed)) return "log";
  if (looksLikeJsonContent(trimmed)) return "json";
  if (allowIni && looksLikeIniContent(trimmed)) return "ini";
  return "plain";
}

function languageByBaseName(base: string): TextLanguage | undefined {
  if (!base) return undefined;
  if (base === "dockerfile" || base.indexOf("dockerfile.") === 0 || base.slice(-11) === ".dockerfile") return "dockerfile";
  if (base === "makefile" || base === "gnumakefile" || base === "bsdmakefile") return "makefile";
  if (base === ".bashrc" || base === ".zshrc" || base === ".profile" || base === ".bash_profile" || base === ".zprofile") return "shell";
  if (base === "rakefile" || base === "gemfile" || base === "vagrantfile") return "ruby";
  if (base === ".env" || base.indexOf(".env.") === 0) return "ini";
  if (base === ".editorconfig" || base === ".npmrc" || base === ".yarnrc" || base === ".gitconfig" || base === ".pypirc" || base === ".htaccess" || base === ".gitignore" || base === ".dockerignore" || base === ".npmignore" || base === ".eslintignore" || base === ".prettierignore") return "ini";
  if (base === "cmakelists.txt") return "cmake";
  if (base.indexOf("jenkinsfile") === 0) return "groovy";
  return undefined;
}

function extensionOfBase(base: string): string | undefined {
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot >= base.length - 1) return undefined;
  return base.slice(dot + 1);
}

/** 根据文件名、扩展名与内容识别文本语言；未知后缀或纯文本后缀会按内容进一步嗅探 */
export function detectTextLanguage(opts: { name?: string; ext?: string; text?: string }): TextLanguage {
  const base = baseName(opts.name);
  const byBase = languageByBaseName(base);
  if (byBase) return byBase;

  let ext = (opts.ext ?? "").toLowerCase();
  if (ext.charAt(0) === ".") ext = ext.slice(1);
  if (!ext) ext = extensionOfBase(base) ?? "";

  const mapped = ext ? EXT_LANGUAGE_MAP[ext] : undefined;
  if (mapped && mapped !== "plain") return mapped;

  const text = opts.text ?? "";
  const sample = text.length > 8000 ? text.slice(0, 8000) : text;
  if (!mapped) return sniffContent(sample, true);
  // 映射为 plain 的后缀（txt / tsv 等）：仍对明确的内容特征做一次识别
  return sniffContent(sample, false);
}
