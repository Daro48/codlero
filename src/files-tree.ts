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

/** Name der Sprache für highlight.js. Ob es sie dort gibt, prüft die Codeansicht. */
export function languageFor(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  if (name in FILE_NAMES) return FILE_NAMES[name];
  if (name.startsWith(".env")) return "ini";
  const dot = name.lastIndexOf(".");
  const ending = dot < 0 ? "" : name.slice(dot + 1);
  return LANGUAGES[ending] ?? ending;
}

/** Zeilennummern untereinander. Ein Umbruch am Ende beginnt keine neue Zeile. */
export function lineNumbers(text: string): string {
  const count = text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
  return Array.from({ length: count }, (_, index) => index + 1).join("\n");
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
