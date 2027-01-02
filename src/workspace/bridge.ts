import { validPath } from "../editor-tabs.ts";
import type { Change } from "../explorer-model.ts";

export type Root = { id: string; path: string; name: string };
export type Location = { rootId: string; path: string; line?: number; column?: number };

export function rootFor(path: string): Root {
  const raw = path.replaceAll("\\", "/");
  const clean = raw.replace(/\/+$/, "") || (raw === "/" ? "/" : "");
  if (clean.split("/").some(part => part === "." || part === "..")) throw Error("Ungültige Projektwurzel");
  if (!/^(?:\/|[a-z]:\/)/i.test(raw) || clean.includes("\0")) throw Error("Absoluter Projektpfad fehlt");
  const id = /^(?:\/\/|[a-z]:)/i.test(clean) ? clean.toLowerCase() : clean;
  return { id, path, name: clean.split("/").at(-1) || clean };
}

export function isOpen(projectPath: string, path: string) {
  const detail = { projectPath, path, checked: false };
  const closed = window.dispatchEvent(new CustomEvent("codlero:editor-is-open", { detail, cancelable: true }));
  return detail.checked ? !closed : undefined;
}

export function bridge(roots: Map<string, Root>, active: () => string | null,
  navigate: (root: Root, location: Location) => void, signal: AbortSignal) {
  function listen<T>(name: string, callback: (detail: T) => void) {
    window.addEventListener("codlero:" + name, e => callback((e as CustomEvent).detail), { signal });
  }
  function emit(name: string, detail: unknown) {
    if (!signal.aborted) window.dispatchEvent(new CustomEvent("codlero:" + name, { detail }));
  }
  function publish() {
    emit("workspace-changed", { version: 1, roots: Array.from(roots.values(), r => ({ ...r })), activeRootId: active() });
  }
  listen("workspace-request", publish);
  listen<Location>("open-location", d => {
    const root = roots.get(d?.rootId);
    if (!root || !validPath(d.path) || ![d.line,d.column].every(n => n === undefined || (Number.isSafeInteger(n) && n > 0))) return;
    navigate(root, { rootId: root.id, path: d.path, line: d.line ?? (d.column ? 1 : undefined), column: d.column });
  });
  let visibleProject = "";
  listen<{projectPath:string;path:string;line:number;column:number}>("editor-active", d => {
    if (!d?.projectPath || !validPath(d.path)) return;
    visibleProject = d.projectPath;
    const root = roots.get(active() ?? "");
    if (root?.path !== visibleProject) return;
    emit("location-changed", { rootId: root.id, path: d.path, line: d.line, column: d.column });
  });
  listen<{rootId:string;paths:string[];respond:(dirty:string[])=>void}>("dirty-query", d => {
    const root = roots.get(d?.rootId);
    if (!root || !Array.isArray(d.paths) || typeof d.respond !== "function") return;
    if (!d.paths.every(validPath)) return;
    let answered = false;
    window.dispatchEvent(new CustomEvent("codlero:editor-dirty", { detail: {
      projectPath: root.path, paths: d.paths, respond(paths:string[]) {
        answered = true;
        d.respond(paths);
      }
    }}));
    if (answered) return;
    const dirty: string[] = [];
    const tabs = new Map(Array.from(document.querySelectorAll<HTMLElement>("#ide-editor .ed-tab[data-path]"),
      tab => [tab.dataset.path, tab]));
    const candidates = new Set(d.paths);
    if (visibleProject === root.path && active() === root.id) {
      for (const tab of tabs.keys()) if (tab && d.paths.some(p => tab.startsWith(p + "/"))) candidates.add(tab);
    }
    for (const path of candidates) {
      if (!validPath(path)) return;
      const open = isOpen(root.path, path);
      if (open === undefined) return;
      if (!open) continue;
      const tab = tabs.get(path);
      if (!tab || visibleProject !== root.path || active() !== root.id) return;
      if (tab.classList.contains("is-dirty")) dirty.push(path);
    }
    d.respond(dirty);
  });
  const pending = new Map<string, Omit<Change,"projectPath"|"kind">[]>();
  let timer = 0;
  signal.addEventListener("abort", () => { clearTimeout(timer); pending.clear(); });
  function files(change: Change) {
    const { projectPath, path, kind, oldPath } = change;
    if (!validPath(path) || (oldPath !== undefined && !validPath(oldPath))) return;
    const rootId = rootFor(projectPath).id;
    const batch = pending.get(rootId) ?? [];
    const item = { path, kind: kind === "moved" ? "renamed" : kind, ...(oldPath ? { oldPath } : {}) };
    batch.push(item);
    pending.set(rootId, batch);
    if (!timer) timer = window.setTimeout(() => {
      timer = 0;
      const batches = [...pending];
      pending.clear();
      for (const [id,changes] of batches) if (roots.has(id)) emit("files-changed", { rootId: id, changes });
    }, 40);
  }
  return { publish, files };
}
