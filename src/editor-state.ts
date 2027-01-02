import { Tabs, validPath } from "./editor-tabs.ts";
import type { editor } from "monaco-editor";

export type Position = {line:number; column:number; top:number; left:number; view?:editor.ICodeEditorViewState|null};
export type Direction = "vertical" | "horizontal" | "single";
export class ProjectState {
  tabs = new Tabs();
  active = 0;
  selected = ["", ""];
  positions = [new Map<string,Position>(), new Map<string,Position>()];
  direction: Direction = "single";
  ratio = 50;

  snapshot() {
    return JSON.stringify({
      paths:this.tabs.paths, pinned:[...this.tabs.pinned], active:this.active,
      selected:this.selected, direction:this.direction, ratio:this.ratio,
      positions:this.positions.map(map => this.tabs.paths.map(path => {
        const pos = map.get(path);
        if (!pos) return null;
        const {line,column,top,left} = pos;
        return {path,line,column,top,left};
      }).filter(Boolean))
    });
  }

  static restore(raw:string|null) {
    const state = new ProjectState();
    if (!raw) return state;
    try {
      const data = JSON.parse(raw);
      if (!Array.isArray(data.paths) || !Array.isArray(data.pinned)) return state;
      const pins = new Set(data.pinned);
      const paths = [...new Set<string>(data.paths.filter(validPath))];
      state.tabs.pinned = new Set(paths.filter(path=>pins.has(path)));
      state.tabs.paths = [...state.tabs.pinned,...paths.filter(path=>!pins.has(path))];
      if (["horizontal","vertical"].includes(data.direction)) state.direction = data.direction;
      if (state.direction !== "single" && data.active === 1) state.active = 1;
      if (Number.isFinite(data.ratio)) state.ratio = Math.min(85, Math.max(15,data.ratio));
      state.positions.forEach((map,i) => {
        const path = data.selected[i];
        state.selected[i] = state.tabs.paths.includes(path) ? path : state.tabs.paths[0] || "";
        for (const pos of data.positions[i]) {
          const {path,line,column,top,left} = pos;
          if (validPath(path) && [line,column,top,left].every(Number.isFinite))
            map.set(path,{line,column,top,left});
        }
      });
      return state;
    } catch { return new ProjectState(); }
  }
}

export function projectCache<T>(create:(key:string)=>T) {
  const projects = new Map<string,T>();
  return {
    all:projects,
    get(key:string) {
      if (!projects.has(key)) projects.set(key,create(key));
      return projects.get(key)!;
    }
  };
}
