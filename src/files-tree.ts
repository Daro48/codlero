/** Logik des Ordnerbaums und der Codeansicht, ohne DOM. */

export type DirEntry = { name: string; path: string; isDir: boolean };

/** Eine sichtbare Zeile im Ordnerbaum. */
export type Row = DirEntry & { level: number; expanded: boolean; position: number; siblings: number };

export type KeyAction = { type: "focus" | "expand" | "collapse" | "open"; path: string };

const HEAVY_FOLDERS = new Set(["node_modules", "dist", "build", "target", "vendor", ".venv", "__pycache__"]);

/** Endungen, die highlight.js nicht selbst als Namen einer Sprache kennt. */
const LANGUAGES: Record<string, string> = {
  htm: "xml",
  vue: "xml",
  svelte: "xml",
  jsonl: "json",
  webmanifest: "json",
  hh: "cpp",
  ino: "cpp",
  conf: "ini",
  cfg: "ini",
  properties: "ini",
  env: "ini",
  editorconfig: "ini",
  npmrc: "ini",
};

const FILE_NAMES: Record<string, string> = {
  makefile: "makefile",
  "cargo.lock": "ini",
  gemfile: "ruby",
  rakefile: "ruby",
};

/** Namen für die Infozeile, nach Endung. */
const SHOWN_LANGUAGES: Record<string, string> = {
  ts: "TypeScript",
  mts: "TypeScript",
  cts: "TypeScript",
  tsx: "TypeScript (JSX)",
  js: "JavaScript",
  mjs: "JavaScript",
  cjs: "JavaScript",
  jsx: "JavaScript (JSX)",
  json: "JSON",
  jsonl: "JSON Lines",
  webmanifest: "JSON",
  html: "HTML",
  htm: "HTML",
  xml: "XML",
  svg: "SVG",
  vue: "Vue",
  svelte: "Svelte",
  css: "CSS",
  scss: "SCSS",
  less: "Less",
  md: "Markdown",
  markdown: "Markdown",
  rs: "Rust",
  py: "Python",
  go: "Go",
  java: "Java",
  kt: "Kotlin",
  kts: "Kotlin",
  swift: "Swift",
  c: "C",
  h: "C/C++-Header",
  hh: "C++-Header",
  hpp: "C++-Header",
  cpp: "C++",
  cc: "C++",
  cxx: "C++",
  ino: "Arduino",
  cs: "C#",
  php: "PHP",
  rb: "Ruby",
  lua: "Lua",
  pl: "Perl",
  r: "R",
  sql: "SQL",
  graphql: "GraphQL",
  sh: "Shell",
  bash: "Shell",
  zsh: "Shell",
  ps1: "PowerShell",
  bat: "Batch",
  cmd: "Batch",
  yaml: "YAML",
  yml: "YAML",
  toml: "TOML",
  ini: "INI",
  conf: "Konfiguration",
  cfg: "Konfiguration",
  properties: "Konfiguration",
  editorconfig: "Konfiguration",
  npmrc: "Konfiguration",
  gitignore: "Git-Ausschlussliste",
  diff: "Diff",
  patch: "Diff",
  csv: "CSV",
  txt: "Text",
  log: "Protokoll",
};

const SHOWN_FILE_NAMES: Record<string, string> = {
  makefile: "Makefile",
  dockerfile: "Dockerfile",
  "cargo.lock": "TOML",
  gemfile: "Ruby",
  rakefile: "Ruby",
};

const SIZE_UNITS = ["KB", "MB", "GB", "TB"];

/** Wie `tab-size` in files.css. */
const TAB_SIZE = 4;

export const isHeavy = ({ name, isDir }: DirEntry) => isDir && HEAVY_FOLDERS.has(name.toLowerCase());

export const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/** Alle Zeilen, die beim jetzigen Stand der aufgeklappten Ordner zu sehen sind. */
export function visibleRows(
  folders: ReadonlyMap<string, DirEntry[]>,
  expanded: ReadonlySet<string>,
  parent = "",
  level = 1,
): Row[] {
  const entries = folders.get(parent) ?? [];
  return entries.flatMap((entry, index) => {
    const open = entry.isDir && expanded.has(entry.path);
    const row = { ...entry, level, expanded: open, position: index + 1, siblings: entries.length };
    return open ? [row, ...visibleRows(folders, expanded, entry.path, level + 1)] : [row];
  });
}

/** Die Zeile, die per Tabulator erreichbar ist. Ist sie verschwunden, rückt der nächste sichtbare Ordner nach. */
export function keepActive(rows: Row[], active: string): string {
  const visible = new Set(rows.map(({ path }) => path));
  while (active && !visible.has(active)) active = parentOf(active);
  return active || (rows[0]?.path ?? "");
}

/** Was eine Taste im Ordnerbaum bewirkt. `null` heißt, dass der Baum sie nicht nutzt. */
export function keyAction(rows: Row[], active: string, key: string): KeyAction | null {
  const index = rows.findIndex(({ path }) => path === active);
  const row = rows[index];
  if (!row) return null;
  const focus = (target: Row | undefined): KeyAction => ({ type: "focus", path: (target ?? row).path });

  switch (key) {
    case "ArrowDown":
      return focus(rows[index + 1]);
    case "ArrowUp":
      return focus(rows[index - 1]);
    case "Home":
      return focus(rows[0]);
    case "End":
      return focus(rows.at(-1));
    case "ArrowRight":
      if (row.isDir && !row.expanded) return { type: "expand", path: row.path };
      return focus(rows[index + 1]?.level > row.level ? rows[index + 1] : row);
    case "ArrowLeft":
      if (row.expanded) return { type: "collapse", path: row.path };
      return focus(rows.find(({ path }) => path === parentOf(row.path)));
    case "Enter":
    case " ":
      if (!row.isDir) return { type: "open", path: row.path };
      return { type: row.expanded ? "collapse" : "expand", path: row.path };
    default:
      return null;
  }
}

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1).toLowerCase();

function endingOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1);
}

/** Name der Sprache für highlight.js. Ob es sie dort gibt, prüft die Codeansicht. */
export function languageFor(path: string): string {
  const name = nameOf(path);
  if (Object.hasOwn(FILE_NAMES, name)) return FILE_NAMES[name];
  if (name.startsWith(".env")) return "ini";
  const ending = endingOf(name);
  return Object.hasOwn(LANGUAGES, ending) ? LANGUAGES[ending] : ending;
}

/** Name der Sprache zum Lesen. Leer, wenn der Dateiname nichts verrät. */
export function languageName(path: string): string {
  const name = nameOf(path);
  if (Object.hasOwn(SHOWN_FILE_NAMES, name)) return SHOWN_FILE_NAMES[name];
  if (name.startsWith(".env")) return "Umgebungsvariablen";
  const ending = endingOf(name);
  if (Object.hasOwn(SHOWN_LANGUAGES, ending)) return SHOWN_LANGUAGES[ending];
  return ending ? `${ending.toUpperCase()}-Datei` : "";
}

/** Dateigröße zum Lesen, gerechnet mit 1024 wie die Grenze im Backend. */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} Byte`;
  let size = bytes / 1024;
  let unit = 0;
  // Gerundet wird vor dem Vergleich, sonst käme kurz vor der Grenze „1.024 KB“ heraus.
  while (Math.round(size * 10) / 10 >= 1024 && unit < SIZE_UNITS.length - 1) {
    size /= 1024;
    unit++;
  }
  return `${size.toLocaleString("de-DE", { maximumFractionDigits: 1 })} ${SIZE_UNITS[unit]}`;
}

export const formatLines = (count: number) => (count === 1 ? "1 Zeile" : `${count.toLocaleString("de-DE")} Zeilen`);

/** Zerlegt einen Text in Zeilen samt ihrem Umbruch. Ein Umbruch am Ende beginnt keine neue Zeile. */
export const splitLines = (text: string): string[] => text.split(/(?<=\n)/);

/**
 * Zerlegt die Ausgabe von highlight.js genauso in Zeilen. Farben, die über einen Umbruch reichen,
 * enden in der einen Zeile und beginnen in der nächsten wieder.
 */
export function splitColored(html: string): string[] {
  const lines: string[] = [];
  const open: string[] = [];
  let line = "";
  for (const [part] of html.matchAll(/<\/span>|<span[^>]*>|\n|[^<\n]+/g)) {
    if (part === "\n") {
      lines.push(`${line}${"</span>".repeat(open.length)}\n`);
      line = open.join("");
      continue;
    }
    if (part === "</span>") open.pop();
    else if (part.startsWith("<")) open.push(part);
    line += part;
  }
  if (!html.endsWith("\n")) lines.push(line);
  return lines;
}

/** An welcher Stelle im Text jede Zeile beginnt. */
export function lineStarts(lines: string[]): number[] {
  let start = 0;
  return lines.map((line) => (start += line.length) - line.length);
}

/** Die Zeile, in der eine Stelle liegt, gezählt ab 0. */
export function lineAt(starts: number[], position: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (starts[middle] <= position) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** Breite der längsten Zeile in Zeichen. Ein Tabulator reicht bis zur nächsten Spalte. */
export function widestLine(lines: string[]): number {
  let widest = 0;
  for (const line of lines) {
    const [first, ...others] = line.replace("\n", "").split("\t");
    let width = first.length;
    for (const part of others) width += TAB_SIZE - (width % TAB_SIZE) + part.length;
    widest = Math.max(widest, width);
  }
  return widest;
}

/** Fasst überlappende Aufrufe zusammen: Während einer Runde wird höchstens eine weitere vorgemerkt. */
export function coalesce(task: () => Promise<void>): () => Promise<void> {
  let running = false;
  let again = false;
  return async () => {
    again = true;
    if (running) return;
    running = true;
    try {
      while (again) {
        again = false;
        await task();
      }
    } finally {
      running = false;
    }
  };
}
