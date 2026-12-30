import { parentOf } from "./files-tree.ts";

export type Change = {
  projectPath: string;
  path: string;
  kind: "created" | "modified" | "deleted" | "moved";
  oldPath?: string;
};

export function snapshot() {
  return { expanded: new Set<string>(), selected: new Set<string>(), active: "", anchor: "", openPath: "", top: 0 };
}

export const child = (dir: string, name: string) => dir ? dir + "/" + name : name;
export const inside = (path: string, root: string) => path === root || path.startsWith(root + "/");

export function validName(name: string) {
  return !!name && name.length <= 255 && !/[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(name)
    && !/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(name);
}

export function canMove(path: string, dir: string) {
  return !!path && (!dir || dir.split("/").every(validName))
    && !inside(dir.toLowerCase(), path.toLowerCase()) && parentOf(path).toLowerCase() !== dir.toLowerCase();
}

export function topLevel(paths: Set<string>) {
  return [...paths].filter(path => {
    for (let dir = parentOf(path); dir; dir = parentOf(dir)) if (paths.has(dir)) return false;
    return !!path;
  });
}

export function selection(paths: string[], selected: Set<string>, anchor: string, path: string, ctrl: boolean, shift: boolean) {
  const next = new Set(ctrl ? selected : []);
  const start = paths.indexOf(anchor), end = paths.indexOf(path);
  if (shift && start >= 0 && end >= 0) {
    for (const p of paths.slice(Math.min(start,end), Math.max(start,end)+1)) next.add(p);
  } else if (ctrl && next.has(path)) next.delete(path);
  else next.add(path);
  return next;
}

export function remap(path: string, change: Change) {
  if (change.kind === "deleted" && inside(path, change.path)) return "";
  if (change.kind === "moved" && change.oldPath && inside(path, change.oldPath))
    return change.path + path.slice(change.oldPath.length);
  return path;
}

export function affected(change: Change) {
  if (change.kind === "modified" && change.path) return [];
  const dirs = new Set([parentOf(change.path)]);
  if (change.oldPath) dirs.add(parentOf(change.oldPath));
  return [...dirs];
}
