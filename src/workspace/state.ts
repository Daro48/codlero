import { rootFor } from "./bridge.ts";
import { validPath } from "../editor-tabs.ts";

export type Session = {version:1; host:string; active:string; roots:string[]; expanded:Record<string,string[]>};

export function restore(raw:string|null): Session {
  const result:Session = {version:1,host:"",active:"",roots:[],expanded:{}};
  try {
    const data = JSON.parse(raw ?? "null");
    if (!data || (data.version !== 1 && data.version !== 0)) return result;
    const paths = data.version === 0 ? [data.projectPath] : data.roots;
    if (!Array.isArray(paths)) return result;
    const ids = new Set<string>();
    for (const path of paths) {
      if (typeof path !== "string") continue;
      let id;
      try { id = rootFor(path).id; } catch { continue; }
      if (ids.has(id)) continue;
      ids.add(id);
      result.roots.push(path);
      const dirs = data.version === 0 ? data.expanded : data.expanded?.[id];
      if (Array.isArray(dirs)) result.expanded[id] = dirs.filter(validPath);
    }
    result.host = typeof data.host === "string" ? data.host : "";
    result.active = ids.has(data.active) ? data.active : "";
  } catch { /* Beschädigte Sitzung ignorieren. */ }
  return result;
}
