export type Scope = { projectPath: string; requestId: string };
export type Hit = {
  id: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  preview: string;
  offset: number;
  length: number;
  replacement: string | null;
};
export type Group = { path: string; version: string; matches: Hit[] };
export type Report = { files: Group[]; changed: string[]; errors: string[] };
export type Update = Scope & {
  kind: "results" | "done" | "limited" | "error" | "cancelled";
  files: Group[];
  skipped: number;
  message: string | null;
};

export function current(active: Scope | null, event: Scope, project: string) {
  return (
    active?.requestId === event.requestId &&
    active.projectPath === event.projectPath &&
    project === event.projectPath
  );
}

export function patterns(value: string) {
  const parts: string[] = [];
  let depth = 0,
    start = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "{") depth++;
    if (value[i] === "}") depth--;
    if (value[i] === "," && !depth) {
      parts.push(value.slice(start, i));
      start = i + 1;
    }
  }
  return [...parts, value.slice(start)].map((p) => p.trim()).filter(Boolean);
}

export function selections(groups: Group[]) {
  return groups.map(({ path, version, matches }) => ({
    path,
    version,
    matchIds: matches.map((m) => m.id),
  }));
}

export function safeToWrite(
  target: EventTarget,
  projectPath: string,
  path: string,
  models: Iterable<string>,
) {
  const normalize = (s: string) =>
    s.replaceAll("\\", "/").normalize().toLowerCase();
  const file =
    normalize(projectPath).replace(/\/+$/, "") + "/" + normalize(path);
  for (const name of models) if (normalize(name) === file) return false;
  const detail = { projectPath, path, checked: false };
  return (
    target.dispatchEvent(
      new CustomEvent("codlero:editor-is-open", { detail, cancelable: true }),
    ) && detail.checked === true
  );
}
