import type { ProjectState } from "./editor-state.ts";

export function visible(state:ProjectState) {
  return new Set(state.selected.slice(0,state.direction === "single" ? 1 : 2).filter(Boolean));
}

export function releasable(buffer:{dirty:boolean; busy:number; issue:string; conflict:boolean}) {
  return !buffer.dirty && !buffer.busy && !buffer.issue && !buffer.conflict;
}

// Count each suffix once per path instead of scanning all tabs per label.
export function titles(paths:string[]) {
  const counts = new Map<string,number>();
  for (const path of paths) {
    for (let i = 0; i >= 0;) {
      const suffix = path.slice(i);
      counts.set(suffix,(counts.get(suffix) ?? 0)+1);
      const slash = path.indexOf("/",i);
      if (slash < 0) break;
      i = slash + 1;
    }
  }
  return paths.map(path=>{
    let end = path.length;
    while (end > 0) {
      const index = path.lastIndexOf("/",end-1);
      if (index < 0) break;
      const suffix = path.slice(index+1);
      if (counts.get(suffix) === 1) return suffix;
      end = index;
    }
    return path;
  });
}
