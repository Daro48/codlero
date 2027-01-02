export type Root = { id: string; path: string; name: string };
export type Place = { rootId: string; path: string; line?: number; column?: number };

export function historyStack(limit = 100) {
  const entries: Place[] = [];
  let index = -1;
  return {
    get current() { return entries[index]; },
    change(rootId: string, path: string, oldPath?: string) {
      const prefix = oldPath ?? path;
      for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i];
        if (entry.rootId !== rootId ||
          (entry.path !== prefix && !entry.path.startsWith(prefix + "/"))) continue;
        if (oldPath) entry.path = path + entry.path.slice(prefix.length);
        else {
          entries.splice(i, 1);
          if (i <= index) index--;
        }
      }
    },
    can(step: number) { return !!entries[index + step]; },
    move(step: -1 | 1) {
      if (entries[index + step]) return entries[index += step];
    },
    record(place: Place, cursor = false) {
      const current = entries[index];
      if (current?.rootId === place.rootId && current.path === place.path &&
          (cursor || ((current.line ?? 1) === (place.line ?? 1) &&
          (current.column ?? 1) === (place.column ?? 1)))) {
        entries[index] = { ...place };
        return;
      }
      entries.splice(index + 1, Infinity, { ...place });
      if (entries.length > limit) entries.shift();
      index = entries.length - 1;
    },
  };
}

export function score(path: string, query: string) {
  const value = path.toLowerCase();
  const needle = query.toLowerCase();
  const base = value.lastIndexOf("/") + 1;
  function rank(start: number) {
    let pos = start, points = -value.length / 10;
    for (const c of needle) {
      const next = value.indexOf(c, pos);
      if (next < 0) return -Infinity;
      if (next === pos) points += 10;
      if (next === 0 || "/.-_ ".includes(value[next - 1])) points += 12;
      if (next >= base) points += 5;
      points -= (next - pos) / 2;
      pos = next + c.length;
    }
    return points;
  }
  return Math.max(rank(0), rank(base)) + (value.slice(base) === needle ? 100 : 0);
}

export function clean(target: EventTarget, rootId: string, path: string) {
  let replies = 0, ok = false;
  target.dispatchEvent(new CustomEvent("codlero:dirty-query", {
    detail: { rootId, paths: [path], respond(paths: string[]) {
      replies++;
      ok = Array.isArray(paths) && paths.length === 0;
    } },
  }));
  return replies === 1 && ok;
}

export function emit(target: EventTarget, event: string, detail: unknown) {
  target.dispatchEvent(new CustomEvent("codlero:" + event, { detail }));
}

export function openPlace(target: EventTarget, place: Place, fallback: boolean) {
  emit(target, "open-location", { ...place });
  if (fallback) emit(target, "open-file", { ...place, projectPath: place.rootId });
}

export function workspaceEvents(target: EventTarget, signal: AbortSignal, handlers: {
  workspace(roots: Root[], active: string | null): void;
  location(place: Place): void;
  files(rootId: string, changes: { kind: string; path: string; oldPath?: string }[]): void;
}) {
  const relative = (path: unknown) => typeof path === "string" && !path.includes("\\") &&
    path.split("/").every(p => p && p !== "." && p !== "..") && !/^[a-z]:/i.test(path);
  const position = (n?: number) => n === undefined || (Number.isSafeInteger(n) && n >= 1);
  target.addEventListener("codlero:workspace-changed", event => {
    const data = (event as CustomEvent).detail;
    if (data?.version !== 1 || !Array.isArray(data.roots)) return;
    const roots: Root[] = data.roots;
    if (!roots.every(r => typeof r?.id === "string" && r.id && typeof r.name === "string" &&
        typeof r.path === "string" && /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(r.path)) ||
        new Set(roots.map(r => r.id)).size !== roots.length) return;
    handlers.workspace(roots.map(({id, name, path}) => ({id, name, path})), data.activeRootId);
  }, { signal });
  target.addEventListener("codlero:location-changed", event => {
    const p = (event as CustomEvent).detail;
    if (relative(p?.path) && position(p.line) && position(p.column)) handlers.location(p);
  }, { signal });
  target.addEventListener("codlero:files-changed", event => {
    const data = (event as CustomEvent).detail;
    if (Array.isArray(data?.changes) && data.changes.every((c: {path:string; oldPath?:string}) =>
      relative(c?.path) && (c.oldPath === undefined || relative(c.oldPath))))
      handlers.files(data.rootId, data.changes);
  }, { signal });
  emit(target, "workspace-request", {});
}
